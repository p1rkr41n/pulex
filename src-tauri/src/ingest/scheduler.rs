//! scheduler.rs
//!
//! Shortest-Job-First (SJF) Ingestion Scheduler & Concurrency Throttle (Milestone M5 / F21)
//! - Shortest-Job-First priority queue ordering: `VIP (true > false) -> file_size (ascending) -> added_time_ms (FIFO)`.
//! - Dual-bound concurrency throttling: `max_concurrent_files` (4) and `max_concurrent_bytes` (1.0 GB),
//!   with Exclusive Big File Mode for files > 1.0 GB when idle.
//! - VIP preemption with Burst Lane (+1 permit) for instant click responsiveness.
//! - Cooperative cancellation via `CancellationToken` cleaning up scratch `.tmp` files.
//! - Commits Parquet State Ledger WAL updates upon completion.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{Notify, RwLock};

use crate::engine::duckdb_pool::DuckDbEnginePool;
use crate::engine::fast_count::FastCounter;
use crate::ingest::binary_guard::{inspect_file, FileFormatCategory};
use crate::ingest::csv_streamer::{
    effective_extension, ingest_csv_file_with_options, CsvIngestOptions,
};
use crate::ingest::dirty_log::{ingest_dirty_log, ingest_dirty_log_duckdb};
use crate::ingest::evtx_parser::ingest_evtx_file_with_options;
use crate::ingest::io_monitor::get_system_memory_status;
use crate::ingest::jsonl_streamer::ingest_jsonl_file_with_options;
use crate::ingest::progress::ProgressDispatcher;
use crate::ledger::parquet_ledger::{
    build_cache_parquet_name, generate_uuid_v4, normalize_path, LedgerEvent, ParquetLedger,
};
use crate::portable::ToadConfig;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum IngestPriority {
    Normal = 0,
    Vip = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum IngestStatus {
    Pending,
    Running,
    Ready,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestJob {
    pub job_id: String,
    pub file_id: String,
    pub project_id: String,
    pub file_path: String,
    pub file_name: String,
    pub file_size: u64,
    pub priority: IngestPriority,
    pub status: IngestStatus,
    pub added_time_ms: u64,
    pub target_parquet_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_count: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
}

impl IngestJob {
    /// Strict Shortest-Job-First (SJF) comparator:
    /// 1. VIP jobs strictly precede Normal jobs.
    /// 2. Smaller file size precedes larger file size (SJF).
    /// 3. Earlier added_time precedes later added_time (FIFO tie-breaker).
    /// 4. Lexicographical comparison on job_id for total ordering.
    pub fn cmp_sjf(&self, other: &Self) -> Ordering {
        if self.priority != other.priority {
            return other.priority.cmp(&self.priority);
        }
        if self.file_size != other.file_size {
            return self.file_size.cmp(&other.file_size);
        }
        if self.added_time_ms != other.added_time_ms {
            return self.added_time_ms.cmp(&other.added_time_ms);
        }
        self.job_id.cmp(&other.job_id)
    }
}

/// Cooperative cancellation token
#[derive(Clone, Debug)]
pub struct CancellationToken {
    cancelled: Arc<AtomicBool>,
}

impl CancellationToken {
    pub fn new() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, AtomicOrdering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(AtomicOrdering::SeqCst)
    }
}

impl Default for CancellationToken {
    fn default() -> Self {
        Self::new()
    }
}

pub struct ActiveJobHandle {
    pub job: IngestJob,
    pub cancellation_token: CancellationToken,
    pub start_time: Instant,
}

#[derive(Default)]
pub struct IngestionSchedulerState {
    pub pending: Vec<IngestJob>,
    pub active: HashMap<String, ActiveJobHandle>, // Key: job_id
    pub completed: HashMap<String, IngestJob>,
    pub foreground_tokens: HashMap<String, CancellationToken>, // Key: normalize_path(file_path)
    pub max_concurrent_files: usize,
    pub max_concurrent_bytes: u64,
    pub burst_lane_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestQueueSnapshot {
    pub active_jobs: Vec<IngestJob>,
    pub pending_jobs: Vec<IngestJob>,
    pub queued_jobs: Vec<IngestJob>,
    pub active_count: usize,
    pub pending_count: usize,
    pub queued_count: usize,
    pub total_count: usize,
    pub is_paused: bool,
    pub in_flight_bytes: u64,
    pub max_concurrent_files: usize,
    pub max_concurrent_bytes: u64,
    pub max_concurrent_gb: f64,
}

#[derive(Clone)]
pub struct IngestionScheduler {
    pub state: Arc<RwLock<IngestionSchedulerState>>,
    pub notify: Arc<Notify>,
    pub paused: Arc<AtomicBool>,
    pub pause_notify: Arc<Notify>,
    pub dispatcher: Arc<ProgressDispatcher>,
    pub ledger: Option<Arc<RwLock<ParquetLedger>>>,
    pub duckdb_pool: Option<Arc<DuckDbEnginePool>>,
    pub config: Option<Arc<RwLock<ToadConfig>>>,
    pub temp_dir: PathBuf,
    loop_started: Arc<AtomicBool>,
}

impl Default for IngestionScheduler {
    fn default() -> Self {
        let temp_dir = std::env::temp_dir().join("toad_default_ingest");
        Self::new(
            temp_dir,
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            4,
            1_073_741_824, // 1.0 GB
        )
    }
}

impl IngestionScheduler {
    pub fn new(
        temp_dir: PathBuf,
        ledger: Option<Arc<RwLock<ParquetLedger>>>,
        duckdb_pool: Option<Arc<DuckDbEnginePool>>,
        dispatcher: Arc<ProgressDispatcher>,
        max_concurrent_files: usize,
        max_concurrent_bytes: u64,
    ) -> Self {
        let _ = std::fs::create_dir_all(&temp_dir);
        let state = IngestionSchedulerState {
            pending: Vec::new(),
            active: HashMap::new(),
            completed: HashMap::new(),
            foreground_tokens: HashMap::new(),
            max_concurrent_files: max_concurrent_files.max(1),
            max_concurrent_bytes: if max_concurrent_bytes == 0 {
                1_073_741_824
            } else {
                max_concurrent_bytes
            },
            burst_lane_active: false,
        };

        Self {
            state: Arc::new(RwLock::new(state)),
            notify: Arc::new(Notify::new()),
            paused: Arc::new(AtomicBool::new(false)),
            pause_notify: Arc::new(Notify::new()),
            dispatcher,
            ledger,
            duckdb_pool,
            config: None,
            temp_dir,
            loop_started: Arc::new(AtomicBool::new(false)),
        }
    }

    fn normalize_limits(max_files: usize, max_gb: f64) -> (usize, u64) {
        let clamped_files = max_files.clamp(1, 32);
        let bytes = if max_gb.is_finite() && max_gb > 0.0 {
            ((max_gb * 1_073_741_824.0).round() as u64).max(1_048_576)
        } else {
            1_073_741_824
        };
        (clamped_files, bytes)
    }

    /// Attach live shared `ToadConfig` so ingestion workers honor `config.ini` settings dynamically
    pub fn set_config(&mut self, cfg: Arc<RwLock<ToadConfig>>) {
        if let Ok(c) = cfg.try_read() {
            let (files, bytes) = Self::normalize_limits(
                c.general.max_concurrent_files as usize,
                c.general.max_concurrent_gb,
            );
            if let Ok(mut st) = self.state.try_write() {
                st.max_concurrent_files = files;
                st.max_concurrent_bytes = bytes;
            }
        }
        self.config = Some(cfg);
    }

    /// Synchronize concurrency limits (`max_concurrent_files`, `max_concurrent_bytes`) from live `AppState.config`.
    pub async fn sync_limits_from_config(&self) {
        let Some(ref cfg_rw) = self.config else {
            return;
        };
        let (raw_files, raw_gb) = {
            let cfg = cfg_rw.read().await;
            (
                cfg.general.max_concurrent_files as usize,
                cfg.general.max_concurrent_gb,
            )
        };
        let (files, bytes) = Self::normalize_limits(raw_files, raw_gb);
        let mut st = self.state.write().await;
        st.max_concurrent_files = files;
        st.max_concurrent_bytes = bytes;
    }

    /// Pause queue dispatching. Active jobs continue cleanly; pending jobs remain queued without dropping.
    pub fn pause(&self) {
        self.paused.store(true, AtomicOrdering::SeqCst);
    }

    /// Resume queue dispatching and wake the dispatch loop immediately.
    pub fn resume(&self) {
        self.paused.store(false, AtomicOrdering::SeqCst);
        self.pause_notify.notify_one();
        self.notify.notify_one();
    }

    /// Returns whether the scheduler is currently paused.
    pub fn is_paused(&self) -> bool {
        self.paused.load(AtomicOrdering::SeqCst)
    }

    /// Register a cancellation token for a foreground table-open conversion keyed by normalized path.
    pub async fn register_foreground_token(&self, file_path: &str, token: CancellationToken) {
        let norm = normalize_path(file_path);
        if norm.is_empty() {
            return;
        }
        let mut st = self.state.write().await;
        st.foreground_tokens.insert(norm, token);
    }

    /// Unregister a foreground conversion cancellation token once conversion finishes.
    pub async fn unregister_foreground_token(&self, file_path: &str) {
        let norm = normalize_path(file_path);
        if norm.is_empty() {
            return;
        }
        let mut st = self.state.write().await;
        st.foreground_tokens.remove(&norm);
    }

    /// Commit a `READY` ledger WAL update for either a background worker or foreground conversion.
    pub async fn record_foreground_ready(
        &self,
        project_id: &str,
        file_path: &str,
        parquet_path: &Path,
        row_count: i64,
        elapsed_ms: i64,
    ) {
        let Some(ref ledger_rw) = self.ledger else {
            return;
        };
        let src_path = PathBuf::from(file_path);
        let ext = effective_extension(&src_path);
        let parquet_size = std::fs::metadata(parquet_path)
            .map(|m| m.len() as i64)
            .unwrap_or(0);
        let file_size = std::fs::metadata(&src_path)
            .map(|m| m.len() as i64)
            .unwrap_or(0);
        let src_mtime = std::fs::metadata(&src_path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;

        let norm = normalize_path(file_path);
        let ledger = ledger_rw.read().await;
        let (existing_id, existing_meta_json, existing_mtime, resolved_pid, resolved_size) = {
            let st = ledger.state.read().await;
            if let Some(ex) = st.files.get(&norm) {
                let meta_str = if ex.folder_root.is_some() {
                    serde_json::json!({
                        "folderRoot": ex.folder_root,
                        "folderName": ex.folder_name,
                        "relPath": ex.rel_path
                    })
                    .to_string()
                } else {
                    "{}".to_string()
                };
                (
                    Some(ex.file_id.clone()),
                    meta_str,
                    Some(ex.source_mtime),
                    if project_id.is_empty() {
                        ex.project_id.clone()
                    } else {
                        project_id.to_string()
                    },
                    if file_size > 0 { file_size } else { ex.file_size },
                )
            } else {
                (
                    None,
                    "{}".to_string(),
                    None,
                    project_id.to_string(),
                    file_size,
                )
            }
        };

        let ev = LedgerEvent {
            event_id: generate_uuid_v4(),
            event_type: "FILE_MODIFIED".to_string(),
            timestamp: now_ms,
            project_id: resolved_pid,
            project_name: None,
            file_id: Some(existing_id.unwrap_or_else(generate_uuid_v4)),
            file_path: Some(file_path.to_string()),
            file_size: Some(resolved_size),
            file_type: Some(ext),
            source_mtime: src_mtime.or(existing_mtime),
            parquet_path: Some(parquet_path.to_string_lossy().to_string()),
            parquet_size: Some(parquet_size),
            row_count: Some(row_count),
            status: Some("READY".to_string()),
            duration_ms: Some(elapsed_ms),
            metadata_json: Some(existing_meta_json),
        };

        let _ = ledger.append_events(&[ev.clone()]).await;
        let mut st = ledger.state.write().await;
        crate::ledger::parquet_ledger::apply_events_to_state(&[ev], &mut st);
    }

    /// Spawns the background dispatcher worker loop if not already running
    pub fn ensure_dispatch_loop_started(self: &Arc<Self>) {
        if self
            .loop_started
            .compare_exchange(false, true, AtomicOrdering::SeqCst, AtomicOrdering::SeqCst)
            .is_ok()
        {
            let scheduler_arc = self.clone();
            tokio::spawn(async move {
                scheduler_arc.run_dispatch_loop().await;
            });
        }
    }

    /// Enqueue a file for ingestion. Performs Double-Valid Parquet cache inspection first.
    pub async fn enqueue_file(
        self: &Arc<Self>,
        project_id: &str,
        file_path: &str,
        priority: IngestPriority,
    ) -> Result<IngestJob, String> {
        self.sync_limits_from_config().await;
        self.ensure_dispatch_loop_started();

        let path = Path::new(file_path);
        let meta = std::fs::metadata(path)
            .map_err(|e| format!("Cannot read metadata for file {:?}: {}", path, e))?;

        let size = meta.len();
        let mtime = meta
            .modified()
            .unwrap_or(SystemTime::UNIX_EPOCH)
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;

        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();

        let binary_guard_enabled = match &self.config {
            Some(c) => c.read().await.system.binary_guard,
            None => true,
        };
        if binary_guard_enabled && ext != "evtx" && ext != "parquet" {
            let inspect_path = path.to_path_buf();
            let category = tokio::task::spawn_blocking(move || inspect_file(&inspect_path))
                .await
                .map_err(|e| format!("Binary guard task error: {}", e))?
                .map_err(|e| e.to_string())?;
            if category == FileFormatCategory::ForbiddenBinary {
                return Err(format!(
                    "[Binary Guard] File \"{}\" is a forbidden binary format.",
                    file_path
                ));
            }
        }

        let cache_name = build_cache_parquet_name(path, file_path, size, mtime);
        let target_parquet = self.temp_dir.join(project_id).join(&cache_name);
        let target_parquet_str = target_parquet.to_string_lossy().to_string();

        // Preserve existing file_id if file is already registered in ParquetLedger
        let file_id = if let Some(ref ledger_rw) = self.ledger {
            let norm = normalize_path(file_path);
            let ledger = ledger_rw.read().await;
            let st = ledger.state.read().await;
            st.files
                .get(&norm)
                .map(|f| f.file_id.clone())
                .unwrap_or_else(generate_uuid_v4)
        } else {
            generate_uuid_v4()
        };
        let job_id = generate_uuid_v4();
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        // Check if Parquet cache already exists and is non-empty (Double-Valid Parquet cache hit)
        if target_parquet.exists() {
            if let Ok(rows) = FastCounter::count_parquet_rows(&target_parquet) {
                if rows >= 0 {
                    let job = IngestJob {
                        job_id,
                        file_id: file_id.clone(),
                        project_id: project_id.to_string(),
                        file_path: file_path.to_string(),
                        file_name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
                        file_size: size,
                        priority,
                        status: IngestStatus::Ready,
                        added_time_ms: now_ms,
                        target_parquet_path: target_parquet_str.clone(),
                        error_message: None,
                        row_count: Some(rows),
                        duration_ms: Some(1),
                    };

                    // Record completed and emit 100%
                    self.dispatcher.emit_stage_ready(&file_id, file_path, rows as u64, 1);
                    let mut st = self.state.write().await;
                    st.completed.insert(job.job_id.clone(), job.clone());
                    return Ok(job);
                }
            }
        }

        // If source file is already a .parquet file, we can point directly to it
        if ext == "parquet" {
            let rows = FastCounter::count_parquet_rows(path).unwrap_or(0);
            let job = IngestJob {
                job_id,
                file_id: file_id.clone(),
                project_id: project_id.to_string(),
                file_path: file_path.to_string(),
                file_name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
                file_size: size,
                priority,
                status: IngestStatus::Ready,
                added_time_ms: now_ms,
                target_parquet_path: file_path.to_string(),
                error_message: None,
                row_count: Some(rows),
                duration_ms: Some(1),
            };

            self.dispatcher.emit_stage_ready(&file_id, file_path, rows as u64, 1);
            let mut st = self.state.write().await;
            st.completed.insert(job.job_id.clone(), job.clone());
            return Ok(job);
        }

        let job = IngestJob {
            job_id,
            file_id,
            project_id: project_id.to_string(),
            file_path: file_path.to_string(),
            file_name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
            file_size: size,
            priority,
            status: IngestStatus::Pending,
            added_time_ms: now_ms,
            target_parquet_path: target_parquet_str,
            error_message: None,
            row_count: None,
            duration_ms: None,
        };

        let target_norm = normalize_path(file_path);
        let mut notify_needed = false;
        {
            let mut st = self.state.write().await;
            if let Some((_, handle)) = st
                .active
                .iter()
                .find(|(_, h)| normalize_path(&h.job.file_path) == target_norm)
            {
                return Ok(handle.job.clone());
            }
            if let Some(pos) = st
                .pending
                .iter()
                .position(|j| normalize_path(&j.file_path) == target_norm)
            {
                if priority == IngestPriority::Vip && st.pending[pos].priority != IngestPriority::Vip {
                    st.pending[pos].priority = IngestPriority::Vip;
                    st.burst_lane_active = true;
                    st.pending.sort_by(|a, b| a.cmp_sjf(b));
                    notify_needed = true;
                }
                let existing = st.pending.iter()
                    .find(|j| normalize_path(&j.file_path) == target_norm)
                    .cloned();
                if let Some(existing_job) = existing {
                    drop(st);
                    if notify_needed {
                        self.notify.notify_one();
                    }
                    return Ok(existing_job);
                }
            }

            if priority == IngestPriority::Vip {
                st.burst_lane_active = true;
            }
            st.pending.push(job.clone());
            st.pending.sort_by(|a, b| a.cmp_sjf(b));
        }

        // Notify dispatcher loop
        self.notify.notify_one();
        Ok(job)
    }

    /// Promote an existing pending job to VIP (jumping it to the front of the queue).
    /// Activates the Burst Lane (+1 concurrency limit) if all slots are occupied.
    pub async fn promote_to_vip(&self, file_id_or_path: &str) -> Result<IngestJob, String> {
        self.sync_limits_from_config().await;
        let mut st = self.state.write().await;
        if let Some(pos) = st.pending.iter().position(|j| j.job_id == file_id_or_path || j.file_id == file_id_or_path || j.file_path == file_id_or_path) {
            st.pending[pos].priority = IngestPriority::Vip;
            let job = st.pending[pos].clone();
            st.pending.sort_by(|a, b| a.cmp_sjf(b));
            st.burst_lane_active = true;
            drop(st);
            self.notify.notify_one();
            return Ok(job);
        }

        // Check if already active
        for handle in st.active.values() {
            if handle.job.job_id == file_id_or_path || handle.job.file_id == file_id_or_path || handle.job.file_path == file_id_or_path {
                return Ok(handle.job.clone());
            }
        }

        // Check completed
        for job in st.completed.values() {
            if job.job_id == file_id_or_path || job.file_id == file_id_or_path || job.file_path == file_id_or_path {
                return Ok(job.clone());
            }
        }

        Err(format!("File '{}' not found in ingestion queue", file_id_or_path))
    }

    /// Cancel an ingestion job (pending, active, or foreground). If running, triggers cooperative cancellation and purges `.tmp` files.
    pub async fn cancel_job(&self, job_or_file_id: &str) -> Result<bool, String> {
        self.sync_limits_from_config().await;
        let target_norm = normalize_path(job_or_file_id);
        let mut st = self.state.write().await;

        let mut fg_cancelled = false;
        if !target_norm.is_empty() {
            if let Some(fg_tok) = st.foreground_tokens.remove(&target_norm) {
                fg_tok.cancel();
                fg_cancelled = true;
            }
        }

        // Check pending
        if let Some(pos) = st.pending.iter().position(|j| {
            j.job_id == job_or_file_id
                || j.file_id == job_or_file_id
                || (!target_norm.is_empty() && normalize_path(&j.file_path) == target_norm)
        }) {
            let mut job = st.pending.remove(pos);
            let job_norm = normalize_path(&job.file_path);
            if let Some(fg_tok) = st.foreground_tokens.remove(&job_norm) {
                fg_tok.cancel();
            }
            if job.priority == IngestPriority::Vip
                && !st.pending.iter().any(|j| j.priority == IngestPriority::Vip)
            {
                st.burst_lane_active = false;
            }
            job.status = IngestStatus::Cancelled;
            self.dispatcher.emit_cancelled(&job.file_id, &job.file_path, 0);
            st.completed.insert(job.job_id.clone(), job);
            return Ok(true);
        }

        // Check active
        let mut target_job_id = None;
        for (jid, handle) in st.active.iter() {
            if jid == job_or_file_id
                || handle.job.file_id == job_or_file_id
                || (!target_norm.is_empty()
                    && normalize_path(&handle.job.file_path) == target_norm)
            {
                handle.cancellation_token.cancel();
                target_job_id = Some(jid.clone());
                break;
            }
        }

        if let Some(jid) = target_job_id {
            if let Some(mut handle) = st.active.remove(&jid) {
                let job_norm = normalize_path(&handle.job.file_path);
                if let Some(fg_tok) = st.foreground_tokens.remove(&job_norm) {
                    fg_tok.cancel();
                }
                handle.job.status = IngestStatus::Cancelled;
                let tmp_file = PathBuf::from(&handle.job.target_parquet_path).with_extension("parquet.tmp");
                let _ = std::fs::remove_file(&tmp_file);
                self.dispatcher.emit_cancelled(&handle.job.file_id, &handle.job.file_path, handle.start_time.elapsed().as_millis() as u64);
                st.completed.insert(jid, handle.job);
                return Ok(true);
            }
        }

        if fg_cancelled {
            self.dispatcher.emit_cancelled(job_or_file_id, job_or_file_id, 0);
            return Ok(true);
        }

        Err(format!("Job '{}' not found in active or pending queue", job_or_file_id))
    }

    /// If `file_path` is currently pending or running in the scheduler, promote it to VIP
    /// and wait for completion instead of starting a duplicate conversion in `handle_get_table_name`.
    /// When the scheduler is paused, un-queued pending entries for `file_path` are dequeued and
    /// `Ok(None)` is returned immediately so foreground `open_table_view` never deadlocks.
    pub async fn wait_if_in_flight(&self, file_path: &str) -> Result<Option<PathBuf>, String> {
        let target_norm = normalize_path(file_path);

        let tracked_job_id: Option<String> = {
            let mut st = self.state.write().await;
            if let Some((jid, _)) = st
                .active
                .iter()
                .find(|(_, h)| normalize_path(&h.job.file_path) == target_norm)
            {
                Some(jid.clone())
            } else if let Some(pos) = st
                .pending
                .iter()
                .position(|j| normalize_path(&j.file_path) == target_norm)
            {
                if self.is_paused() {
                    st.pending.retain(|j| normalize_path(&j.file_path) != target_norm);
                    st.burst_lane_active = st.pending.iter().any(|j| j.priority == IngestPriority::Vip);
                    return Ok(None);
                }
                st.pending[pos].priority = IngestPriority::Vip;
                let jid = st.pending[pos].job_id.clone();
                st.pending.sort_by(|a, b| a.cmp_sjf(b));
                st.burst_lane_active = true;
                self.notify.notify_one();
                Some(jid)
            } else {
                None
            }
        };

        let job_id = match tracked_job_id {
            Some(id) => id,
            None => return Ok(None),
        };

        loop {
            let pending_while_paused = {
                let st = self.state.read().await;
                if let Some(done) = st.completed.get(&job_id) {
                    return match done.status {
                        IngestStatus::Ready => {
                            let pq = PathBuf::from(&done.target_parquet_path);
                            if pq.exists() {
                                Ok(Some(pq))
                            } else {
                                Ok(None)
                            }
                        }
                        IngestStatus::Failed => Err(done
                            .error_message
                            .clone()
                            .unwrap_or_else(|| "Background ingestion failed".to_string())),
                        IngestStatus::Cancelled => Err("Ingestion cancelled by user".to_string()),
                        _ => Ok(None),
                    };
                }
                if st.active.contains_key(&job_id) {
                    false
                } else if st.pending.iter().any(|j| j.job_id == job_id) {
                    self.is_paused()
                } else {
                    return Ok(None);
                }
            };

            if pending_while_paused {
                let mut st = self.state.write().await;
                if let Some(done) = st.completed.get(&job_id) {
                    return match done.status {
                        IngestStatus::Ready => {
                            let pq = PathBuf::from(&done.target_parquet_path);
                            if pq.exists() {
                                Ok(Some(pq))
                            } else {
                                Ok(None)
                            }
                        }
                        IngestStatus::Failed => Err(done
                            .error_message
                            .clone()
                            .unwrap_or_else(|| "Background ingestion failed".to_string())),
                        IngestStatus::Cancelled => Err("Ingestion cancelled by user".to_string()),
                        _ => Ok(None),
                    };
                }
                if !st.active.contains_key(&job_id) && self.is_paused() {
                    st.pending.retain(|j| normalize_path(&j.file_path) != target_norm);
                    st.burst_lane_active = st.pending.iter().any(|j| j.priority == IngestPriority::Vip);
                    return Ok(None);
                }
            }

            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    /// Snapshot of the current scheduler state for UI / IPC inspection
    pub async fn get_queue_snapshot(&self) -> IngestQueueSnapshot {
        self.sync_limits_from_config().await;
        let st = self.state.read().await;
        let mut active_jobs: Vec<IngestJob> = st.active.values().map(|h| h.job.clone()).collect();
        active_jobs.sort_by(|a, b| a.cmp_sjf(b));

        let pending_jobs = st.pending.clone();
        let queued_jobs = pending_jobs.clone();
        let active_count = st.active.len();
        let pending_count = st.pending.len();
        let in_flight_bytes: u64 = active_jobs.iter().map(|j| j.file_size).sum();

        IngestQueueSnapshot {
            active_jobs,
            pending_jobs,
            queued_jobs,
            active_count,
            pending_count,
            queued_count: pending_count,
            total_count: active_count + pending_count,
            is_paused: self.is_paused(),
            in_flight_bytes,
            max_concurrent_files: st.max_concurrent_files,
            max_concurrent_bytes: st.max_concurrent_bytes,
            max_concurrent_gb: (st.max_concurrent_bytes as f64) / 1_073_741_824.0,
        }
    }

    /// Core scheduler dispatch loop
    async fn run_dispatch_loop(self: Arc<Self>) {
        loop {
            while self.is_paused() {
                self.pause_notify.notified().await;
            }

            self.sync_limits_from_config().await;

            // Find next job to dispatch based on dual bounds and SJF
            let candidate = {
                let mut st = self.state.write().await;
                if st.pending.is_empty() {
                    None
                } else {
                    let current_in_flight_bytes: u64 = st.active.values().map(|h| h.job.file_size).sum();
                    let active_count = st.active.len();

                    // Maximum allowed slots: +1 permit if VIP burst lane is active
                    let max_slots = if st.burst_lane_active {
                        st.max_concurrent_files + 1
                    } else {
                        st.max_concurrent_files
                    };

                    if active_count == 0 {
                        // Exclusive Big File Mode: run pending[0] regardless of size
                        let job = st.pending.remove(0);
                        if job.priority == IngestPriority::Vip
                            && !st.pending.iter().any(|j| j.priority == IngestPriority::Vip)
                        {
                            st.burst_lane_active = false;
                        }
                        Some(job)
                    } else if active_count < max_slots {
                        // Live RAM pressure admission control: defer extra concurrent workers
                        // when host memory load >= 85% or available RAM < 1.5 GB.
                        let ram_pressure_high = if let Some(mem) = get_system_memory_status() {
                            const MIN_AVAIL_BYTES: u64 = 1_536 * 1024 * 1024;
                            if mem.memory_load_pct >= 85 || mem.avail_bytes < MIN_AVAIL_BYTES {
                                tracing::warn!(
                                    memory_load_pct = mem.memory_load_pct,
                                    avail_mb = mem.avail_bytes / (1024 * 1024),
                                    active_count = active_count,
                                    "RAM pressure throttle active: deferring additional concurrent ingestion worker"
                                );
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        };

                        if ram_pressure_high {
                            None
                        } else {
                            // Look for the first job that fits under max_concurrent_bytes, or VIP job
                            let mut selected_idx = None;
                            for (idx, job) in st.pending.iter().enumerate() {
                                if job.priority == IngestPriority::Vip
                                    || current_in_flight_bytes + job.file_size <= st.max_concurrent_bytes
                                {
                                    selected_idx = Some(idx);
                                    break;
                                }
                            }

                            if let Some(idx) = selected_idx {
                                let removed = st.pending.remove(idx);
                                if removed.priority == IngestPriority::Vip
                                    && !st.pending.iter().any(|j| j.priority == IngestPriority::Vip)
                                {
                                    st.burst_lane_active = false;
                                }
                                Some(removed)
                            } else {
                                None
                            }
                        }
                    } else {
                        None
                    }
                }
            };

            if let Some(mut job) = candidate {
                job.status = IngestStatus::Running;
                let cancellation_token = CancellationToken::new();
                let job_id = job.job_id.clone();
                let handle = ActiveJobHandle {
                    job: job.clone(),
                    cancellation_token: cancellation_token.clone(),
                    start_time: Instant::now(),
                };

                {
                    let mut st = self.state.write().await;
                    st.active.insert(job_id.clone(), handle);
                }

                // Spawn task execution
                let scheduler_clone = self.clone();
                tokio::spawn(async move {
                    scheduler_clone.execute_job(job, cancellation_token).await;
                });
            } else {
                // Wait for next notification
                self.notify.notified().await;
            }
        }
    }

    /// Execute a single ingestion job across format streamers
    async fn execute_job(self: Arc<Self>, mut job: IngestJob, cancellation_token: CancellationToken) {
        let t0 = Instant::now();
        let src_path = PathBuf::from(&job.file_path);
        let dst_parquet = PathBuf::from(&job.target_parquet_path);
        let ext = effective_extension(&src_path);
        let job_norm = normalize_path(&job.file_path);

        let fg_active = {
            let st = self.state.read().await;
            st.foreground_tokens.contains_key(&job_norm)
        };
        if !cancellation_token.is_cancelled()
            && !fg_active
            && ext != "parquet"
            && !matches!(ext.as_str(), "sqlite" | "sqlite3" | "db" | "duckdb")
            && dst_parquet.exists()
        {
            if let Ok(rows) = FastCounter::count_parquet_rows(&dst_parquet) {
                if rows >= 0 {
                    let elapsed_ms = t0.elapsed().as_millis() as i64;
                    self.dispatcher.emit_stage_ready(
                        &job.file_id,
                        &job.file_path,
                        rows as u64,
                        elapsed_ms.max(1) as u64,
                    );
                    job.status = IngestStatus::Ready;
                    job.row_count = Some(rows);
                    job.duration_ms = Some(elapsed_ms);
                    job.error_message = None;
                    self.record_foreground_ready(
                        &job.project_id,
                        &job.file_path,
                        &dst_parquet,
                        rows,
                        elapsed_ms,
                    )
                    .await;
                    {
                        let mut st = self.state.write().await;
                        st.active.remove(&job.job_id);
                        st.completed.insert(job.job_id.clone(), job);
                    }
                    self.notify.notify_one();
                    return;
                }
            }
        }

        let active_count = {
            let st = self.state.read().await;
            st.active.len().max(1)
        };
        let cfg_snapshot = match &self.config {
            Some(c) => c.read().await.clone(),
            None => ToadConfig::default(),
        };
        let csv_opts = CsvIngestOptions {
            csv_parallel: cfg_snapshot.duckdb.csv_parallel.clone(),
            compression: cfg_snapshot.parquet.compression.clone(),
            row_group_size: cfg_snapshot.parquet.row_group_size,
        };
        let evtx_threads = self
            .duckdb_pool
            .as_ref()
            .map(|p| p.resolve_worker_threads(active_count))
            .unwrap_or(4);

        let raw_ext = src_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        let guard_res: Result<(), String> = if cfg_snapshot.system.binary_guard
            && !raw_ext.eq_ignore_ascii_case("evtx")
            && !raw_ext.eq_ignore_ascii_case("parquet")
        {
            let inspect_path = src_path.clone();
            match tokio::task::spawn_blocking(move || inspect_file(&inspect_path)).await {
                Ok(Ok(FileFormatCategory::ForbiddenBinary)) => Err(format!(
                    "[Binary Guard] File \"{}\" is a forbidden binary format.",
                    job.file_path
                )),
                Ok(Ok(_)) => Ok(()),
                Ok(Err(e)) => Err(e.to_string()),
                Err(e) => Err(format!("Binary guard task error: {}", e)),
            }
        } else {
            Ok(())
        };

        let result: Result<i64, String> = match guard_res {
            Err(e) => Err(e),
            Ok(()) => match ext.as_str() {
                "parquet" => {
                    let rows = FastCounter::count_parquet_rows(&src_path).unwrap_or(0);
                    self.dispatcher
                        .emit_stage_ready(&job.file_id, &job.file_path, rows as u64, 1);
                    Ok(rows)
                }
                "sqlite" | "sqlite3" | "db" | "duckdb" => {
                    self.dispatcher
                        .emit_stage_ready(&job.file_id, &job.file_path, 0, 1);
                    Ok(0)
                }
                "evtx" => {
                    let permit_res = if let Some(ref pool) = self.duckdb_pool {
                        pool.acquire_worker_permit().await.map(Some)
                    } else {
                        Ok(None)
                    };
                    match permit_res {
                        Ok(_permit) => {
                            let disp = self.dispatcher.clone();
                            let fid = job.file_id.clone();
                            let ct = cancellation_token.clone();
                            let src = src_path.clone();
                            let dst = dst_parquet.clone();
                            let add_raw_event = cfg_snapshot.duckdb.add_raw_event;
                            tokio::task::spawn_blocking(move || {
                                let res = ingest_evtx_file_with_options(
                                    &fid,
                                    &src,
                                    &dst,
                                    evtx_threads,
                                    &ct,
                                    Some(&disp),
                                    add_raw_event,
                                )?;
                                Ok(res.row_count)
                            })
                            .await
                            .map_err(|e| format!("Join error: {}", e))
                            .and_then(|r| r)
                        }
                        Err(e) => Err(e),
                    }
                }
            "csv" | "tsv" | "tab" | "txt" => {
                if let Some(ref pool) = self.duckdb_pool {
                    let fid = job.file_id.clone();
                    let disp = self.dispatcher.clone();
                    let ct = cancellation_token.clone();
                    let src = src_path.clone();
                    let dst = dst_parquet.clone();
                    let opts = csv_opts.clone();
                    pool.run_ingest_task_with_budget(active_count, move |conn| {
                        let res = ingest_csv_file_with_options(
                            &fid,
                            &src,
                            &dst,
                            &conn,
                            &opts,
                            &ct,
                            Some(&disp),
                        )?;
                        Ok(res.row_count)
                    })
                    .await
                } else {
                    let disp = self.dispatcher.clone();
                    let ct = cancellation_token.clone();
                    let src = src_path.clone();
                    let dst = dst_parquet.clone();
                    let fid = job.file_id.clone();
                    tokio::task::spawn_blocking(move || {
                        let res = ingest_dirty_log(&fid, &src, &dst, &ct, Some(&disp))?;
                        Ok(res.row_count)
                    })
                    .await
                    .map_err(|e| format!("Join error: {}", e))
                    .and_then(|r| r)
                }
            }
            "json" | "jsonl" | "ndjson" => {
                if let Some(ref pool) = self.duckdb_pool {
                    let fid = job.file_id.clone();
                    let disp = self.dispatcher.clone();
                    let ct = cancellation_token.clone();
                    let src = src_path.clone();
                    let dst = dst_parquet.clone();
                    let comp = csv_opts.compression.clone();
                    let rg = csv_opts.row_group_size;
                    pool.run_ingest_task_with_budget(active_count, move |conn| {
                        let res = ingest_jsonl_file_with_options(
                            &fid,
                            &src,
                            &dst,
                            &conn,
                            &comp,
                            rg,
                            &ct,
                            Some(&disp),
                        )?;
                        Ok(res.row_count)
                    })
                    .await
                } else {
                    let disp = self.dispatcher.clone();
                    let ct = cancellation_token.clone();
                    let src = src_path.clone();
                    let dst = dst_parquet.clone();
                    let fid = job.file_id.clone();
                    tokio::task::spawn_blocking(move || {
                        let res = ingest_dirty_log(&fid, &src, &dst, &ct, Some(&disp))?;
                        Ok(res.row_count)
                    })
                    .await
                    .map_err(|e| format!("Join error: {}", e))
                    .and_then(|r| r)
                }
            }
            _ => {
                // High-speed parallel DuckDB dirty_log when pool is available; Rust line reader fallback
                if let Some(ref pool) = self.duckdb_pool {
                    let disp = self.dispatcher.clone();
                    let ct = cancellation_token.clone();
                    let src = src_path.clone();
                    let dst = dst_parquet.clone();
                    let fid = job.file_id.clone();
                    let comp = csv_opts.compression.clone();
                    let rg = csv_opts.row_group_size;
                    pool.run_ingest_task_with_budget(active_count, move |conn| {
                        let res = ingest_dirty_log_duckdb(
                            &fid,
                            &src,
                            &dst,
                            &conn,
                            &comp,
                            rg,
                            &ct,
                            Some(&disp),
                        )?;
                        Ok(res.row_count)
                    })
                    .await
                } else {
                    let disp = self.dispatcher.clone();
                    let ct = cancellation_token.clone();
                    let src = src_path.clone();
                    let dst = dst_parquet.clone();
                    let fid = job.file_id.clone();
                    tokio::task::spawn_blocking(move || {
                        let res = ingest_dirty_log(&fid, &src, &dst, &ct, Some(&disp))?;
                        Ok(res.row_count)
                    })
                    .await
                    .map_err(|e| format!("Join error: {}", e))
                    .and_then(|r| r)
                }
            }
            }
        };

        let (row_count, final_status, err_msg) = match result {
            Ok(rc) => (rc, IngestStatus::Ready, None),
            Err(e) => {
                if cancellation_token.is_cancelled() {
                    (0, IngestStatus::Cancelled, None)
                } else {
                    self.dispatcher.emit_failed(&job.file_id, &job.file_path, &e, t0.elapsed().as_millis() as u64);
                    (0, IngestStatus::Failed, Some(e))
                }
            }
        };

        let elapsed_ms = t0.elapsed().as_millis() as i64;
        job.status = final_status;
        job.row_count = Some(row_count);
        job.duration_ms = Some(elapsed_ms);
        job.error_message = err_msg;

        // If Ready, commit WAL Ledger event preserving existing folder metadata & mtime
        if final_status == IngestStatus::Ready {
            self.record_foreground_ready(
                &job.project_id,
                &job.file_path,
                &dst_parquet,
                row_count,
                elapsed_ms,
            )
            .await;
        }

        // Update state: remove from active, insert into completed
        {
            let mut st = self.state.write().await;
            st.active.remove(&job.job_id);
            st.completed.insert(job.job_id.clone(), job);
        }

        // Trigger dispatcher to process next pending jobs
        self.notify.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_scheduler_binary_guard_blocks_disguised_pe_and_allows_when_disabled() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_binary_guard_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let fake_csv = tmp_dir.join("disguised.csv");
        std::fs::write(&fake_csv, b"MZ\x90\x00\x03\x00\x00\x00FakePEExecutable").expect("write pe");

        // 1. Default config (binary_guard = true): enqueue_file must reject disguised PE
        let scheduler_guarded = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp_guarded"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            1,
            100_000_000,
        ));
        let err = scheduler_guarded
            .enqueue_file("p1", &fake_csv.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect_err("Binary guard must block disguised PE executable in enqueue_file");
        assert!(err.contains("Binary Guard"), "Unexpected error: {}", err);

        // 2. When binary_guard = false in config, enqueue_file does not reject at guard stage
        let mut cfg = ToadConfig::default();
        cfg.system.binary_guard = false;
        let mut scheduler_unguarded = IngestionScheduler::new(
            tmp_dir.join("temp_unguarded"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            1,
            100_000_000,
        );
        scheduler_unguarded.set_config(Arc::new(RwLock::new(cfg)));
        let scheduler_unguarded = Arc::new(scheduler_unguarded);
        let job = scheduler_unguarded
            .enqueue_file("p1", &fake_csv.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue_file should succeed when binary_guard=false");
        let _ = scheduler_unguarded.cancel_job(&job.job_id).await;

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_scheduler_pause_resume_state_transitions() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_pause_state_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let scheduler = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            4,
            2_147_483_648, // 2.0 GB
        ));

        assert!(!scheduler.is_paused());
        let snap0 = scheduler.get_queue_snapshot().await;
        assert!(!snap0.is_paused);
        assert_eq!(snap0.max_concurrent_files, 4);
        assert!((snap0.max_concurrent_gb - 2.0).abs() < 1e-6);
        assert_eq!(snap0.total_count, 0);

        scheduler.pause();
        assert!(scheduler.is_paused());
        let snap_paused = scheduler.get_queue_snapshot().await;
        assert!(snap_paused.is_paused);

        scheduler.pause();
        assert!(scheduler.is_paused());

        scheduler.resume();
        assert!(!scheduler.is_paused());
        let snap_resumed = scheduler.get_queue_snapshot().await;
        assert!(!snap_resumed.is_paused);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_scheduler_pause_holds_queued_jobs_and_resumes_immediately() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_pause_hold_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let log_a = tmp_dir.join("a.log");
        let log_b = tmp_dir.join("b.log");
        std::fs::write(&log_a, "2026-12-10 08:00:00 [INFO] line a1\n2026-12-10 08:00:01 [INFO] line a2\n").expect("write a");
        std::fs::write(&log_b, "2026-12-10 08:00:02 [INFO] line b1\n").expect("write b");

        let scheduler = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            2,
            1_073_741_824,
        ));

        // Pause before enqueueing so the dispatch loop must hold queued jobs without dropping them
        scheduler.pause();
        assert!(scheduler.is_paused());

        let job_a = scheduler
            .enqueue_file("proj_pause", &log_a.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue a");
        let job_b = scheduler
            .enqueue_file("proj_pause", &log_b.to_string_lossy(), IngestPriority::Vip)
            .await
            .expect("enqueue b");

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;

        let snap_held = scheduler.get_queue_snapshot().await;
        assert!(snap_held.is_paused);
        assert_eq!(snap_held.active_count, 0, "No jobs may start while paused");
        assert_eq!(snap_held.pending_count, 2, "Both queued jobs must be retained while paused");
        assert_eq!(snap_held.queued_count, 2);
        assert_eq!(snap_held.total_count, 2);
        assert_eq!(snap_held.queued_jobs[0].job_id, job_b.job_id, "VIP job should remain first in queue");
        assert_eq!(snap_held.queued_jobs[1].job_id, job_a.job_id);
        {
            let st = scheduler.state.read().await;
            assert!(st.completed.is_empty(), "No queued job should be dropped or completed while paused");
        }

        // Resume and verify immediate wakeup + completion of all held jobs
        scheduler.resume();
        assert!(!scheduler.is_paused());

        let mut finished = false;
        let deadline = Instant::now() + std::time::Duration::from_secs(5);
        while Instant::now() < deadline {
            let snap = scheduler.get_queue_snapshot().await;
            if snap.active_count == 0 && snap.pending_count == 0 {
                finished = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(finished, "Scheduler must wake immediately on resume and complete all queued jobs");

        let st = scheduler.state.read().await;
        assert_eq!(st.completed.get(&job_a.job_id).map(|j| j.status), Some(IngestStatus::Ready));
        assert_eq!(st.completed.get(&job_b.job_id).map(|j| j.status), Some(IngestStatus::Ready));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_scheduler_syncs_limits_from_config() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_cfg_sync_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let mut cfg = ToadConfig::default();
        cfg.general.max_concurrent_files = 6;
        cfg.general.max_concurrent_gb = 2.5;
        let cfg_arc = Arc::new(RwLock::new(cfg));

        let mut scheduler = IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            1,
            1_000,
        );
        scheduler.set_config(cfg_arc.clone());
        let scheduler = Arc::new(scheduler);

        let snap_init = scheduler.get_queue_snapshot().await;
        assert_eq!(snap_init.max_concurrent_files, 6);
        assert!((snap_init.max_concurrent_gb - 2.5).abs() < 1e-6);

        {
            let mut w = cfg_arc.write().await;
            w.general.max_concurrent_files = 3;
            w.general.max_concurrent_gb = 1.5;
        }

        let snap_updated = scheduler.get_queue_snapshot().await;
        assert_eq!(snap_updated.max_concurrent_files, 3);
        assert!((snap_updated.max_concurrent_gb - 1.5).abs() < 1e-6);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_wait_if_in_flight_does_not_deadlock_when_scheduler_paused() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_wait_paused_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let dump_txt = tmp_dir.join("dump.txt");
        std::fs::write(&dump_txt, "line1\nline2\nline3\n").expect("write txt");

        let scheduler = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            2,
            1_073_741_824,
        ));

        scheduler.pause();
        let _job = scheduler
            .enqueue_file("proj_dd", &dump_txt.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue dump.txt");

        let res = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            scheduler.wait_if_in_flight(&dump_txt.to_string_lossy()),
        )
        .await
        .expect("wait_if_in_flight must never deadlock while paused")
        .expect("wait_if_in_flight should return Ok");

        assert!(
            res.is_none(),
            "Pending job under paused scheduler must be dequeued and return Ok(None)"
        );
        let snap = scheduler.get_queue_snapshot().await;
        assert_eq!(snap.pending_count, 0);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_wait_if_in_flight_unblocks_when_paused_mid_wait() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_wait_mid_pause_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let other_txt = tmp_dir.join("other.txt");
        let target_txt = tmp_dir.join("target.txt");
        std::fs::write(&other_txt, "blocker\n").expect("write other");
        std::fs::write(&target_txt, "target1\ntarget2\n").expect("write target");

        let scheduler = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            1,
            1_073_741_824,
        ));

        // Enqueue target while paused after a brief delay to simulate race where pause hits mid-wait
        scheduler.pause();
        let _job = scheduler
            .enqueue_file("proj_mid", &target_txt.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue target");
        // Temporarily unpause briefly, wait in task, and immediately pause
        scheduler.resume();
        let sched_clone = scheduler.clone();
        let target_str = target_txt.to_string_lossy().to_string();
        let wait_fut = tokio::spawn(async move { sched_clone.wait_if_in_flight(&target_str).await });
        scheduler.pause();

        let join_res = tokio::time::timeout(std::time::Duration::from_secs(3), wait_fut)
            .await
            .expect("wait_if_in_flight task must finish without deadlock")
            .expect("join ok")
            .expect("wait ok");

        // Either background worker already picked it up and completed, or paused unblock returned None
        if let Some(pq) = join_res {
            assert!(pq.exists());
        } else {
            let snap = scheduler.get_queue_snapshot().await;
            assert_eq!(snap.pending_count, 0);
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_cancel_job_matches_file_path_and_foreground_token() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_cancel_path_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let log_file = tmp_dir.join("cancel_me.txt");
        std::fs::write(&log_file, "a\nb\n").expect("write");

        let scheduler = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            1,
            1_073_741_824,
        ));

        scheduler.pause();
        let _job = scheduler
            .enqueue_file("proj_c", &log_file.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue");

        // Cancel by raw filePath (with mixed slashes / case normalization)
        let ok_pending = scheduler
            .cancel_job(&log_file.to_string_lossy().replace('\\', "/"))
            .await
            .expect("cancel pending by path must succeed");
        assert!(ok_pending);

        // Foreground token cancel
        let fg_path = tmp_dir.join("fg_only.log");
        let fg_tok = CancellationToken::new();
        scheduler
            .register_foreground_token(&fg_path.to_string_lossy(), fg_tok.clone())
            .await;
        assert!(!fg_tok.is_cancelled());

        let ok_fg = scheduler
            .cancel_job(&fg_path.to_string_lossy())
            .await
            .expect("cancel foreground token by path must succeed");
        assert!(ok_fg);
        assert!(fg_tok.is_cancelled());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_enqueue_file_deduplicates_in_flight_path() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_scheduler_dedup_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let f_path = tmp_dir.join("dup.txt");
        std::fs::write(&f_path, "x\ny\n").expect("write");

        let scheduler = Arc::new(IngestionScheduler::new(
            tmp_dir.join("temp"),
            None,
            None,
            Arc::new(ProgressDispatcher::default()),
            2,
            1_073_741_824,
        ));

        scheduler.pause();
        let j1 = scheduler
            .enqueue_file("proj_dup", &f_path.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue 1");
        let j2 = scheduler
            .enqueue_file(
                "proj_dup",
                &f_path.to_string_lossy().replace('\\', "/"),
                IngestPriority::Vip,
            )
            .await
            .expect("enqueue 2");

        assert_eq!(j1.job_id, j2.job_id, "Duplicate pending enqueue must reuse existing job_id");
        assert_eq!(j2.priority, IngestPriority::Vip, "VIP re-enqueue must upgrade priority");
        let snap = scheduler.get_queue_snapshot().await;
        assert_eq!(snap.pending_count, 1, "Pending queue must not accumulate duplicate path entries");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
