//! commands/ingest.rs
//!
//! Forensics & Ingestion IPC Command Handlers (Milestone M5 / F18-F22)
//!
//! Implements:
//! - `toad:ingest_file` / `pulex:ingest_file` / `ingestFile`: Enqueue file into SJF scheduler
//! - `toad:ingest_batch` / `pulex:ingest_batch` / `ingestBatch`: Enqueue multiple files into SJF scheduler
//! - `toad:ingest_cancel` / `pulex:ingest_cancel` / `cancelIngest`: Cancel pending or active ingestion
//! - `toad:ingest_vip` / `pulex:ingest_vip` / `prioritizeIngest`: Promote file to VIP Burst Lane
//! - `toad:ingest_pause` / `pulex:ingest_pause` / `ingestPause`: Pause scheduler dispatch
//! - `toad:ingest_resume` / `pulex:ingest_resume` / `ingestResume`: Resume scheduler dispatch
//! - `toad:get_ingest_queue` / `pulex:get_ingest_queue` / `getIngestQueue`: Snapshot of active/pending ingestion jobs

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Runtime};

use crate::ingest::scheduler::{IngestPriority, IngestQueueSnapshot, IngestStatus};
use crate::logger::ErrorResponse;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestFileResponse {
    pub job_id: String,
    pub file_id: String,
    pub status: String,
    pub queue_position: usize,
    pub target_parquet_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestCancelResponse {
    pub success: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestVipResponse {
    pub success: bool,
    pub new_queue_position: usize,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestPauseResponse {
    pub paused: bool,
    pub is_paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestBatchError {
    pub file_path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestBatchResponse {
    pub jobs: Vec<IngestFileResponse>,
    pub errors: Vec<IngestBatchError>,
    pub snapshot: IngestQueueSnapshot,
}

pub async fn emit_ingest_queue_snapshot<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    let scheduler = state.get_ingest_scheduler().await;
    let snap = scheduler.get_queue_snapshot().await;
    let _ = app.emit("toad:ingest_queue", &snap);
}

fn get_str_param<'a>(payload: &'a Value, primary: &str, alias: &str) -> Option<&'a str> {
    payload
        .get(primary)
        .and_then(|v| v.as_str())
        .or_else(|| payload.get(alias).and_then(|v| v.as_str()))
}

/// INGEST FILE: Enqueue file for background forensic ingestion
pub async fn handle_ingest_file(
    state: &AppState,
    payload: Value,
) -> Result<IngestFileResponse, ErrorResponse> {
    let file_path = get_str_param(&payload, "filePath", "file_path")
        .or_else(|| payload.get("path").and_then(|v| v.as_str()))
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing filePath parameter"))?;

    let ledger = state.parquet_ledger.read().await;
    let project_id = match get_str_param(&payload, "projectId", "project_id") {
        Some(s) => s.to_string(),
        None => ledger.get_active_project_id().await,
    };
    drop(ledger);

    let is_vip = payload
        .get("priority")
        .and_then(|v| v.as_str())
        .map(|s| s.eq_ignore_ascii_case("vip") || s.eq_ignore_ascii_case("high"))
        .or_else(|| payload.get("isVip").and_then(|v| v.as_bool()))
        .unwrap_or(false);

    let priority = if is_vip {
        IngestPriority::Vip
    } else {
        IngestPriority::Normal
    };

    let scheduler = state.get_ingest_scheduler().await;
    let job = scheduler
        .enqueue_file(&project_id, file_path, priority)
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to enqueue file: {}", e)))?;

    let snap = scheduler.get_queue_snapshot().await;
    let queue_position = if job.status == IngestStatus::Ready {
        0
    } else {
        snap.pending_jobs
            .iter()
            .position(|j| j.job_id == job.job_id)
            .unwrap_or(0)
    };

    let status_str = match job.status {
        IngestStatus::Pending => "QUEUED",
        IngestStatus::Running => "RUNNING",
        IngestStatus::Ready => "READY",
        IngestStatus::Failed => "FAILED",
        IngestStatus::Cancelled => "CANCELLED",
    };

    Ok(IngestFileResponse {
        job_id: job.job_id,
        file_id: job.file_id,
        status: status_str.to_string(),
        queue_position,
        target_parquet_path: job.target_parquet_path,
        row_count: job.row_count,
    })
}

fn extract_cancel_target(payload: &Value) -> Option<String> {
    if let Some(s) = get_str_param(payload, "jobId", "job_id")
        .or_else(|| get_str_param(payload, "fileId", "file_id"))
        .or_else(|| get_str_param(payload, "id", "targetId"))
        .or_else(|| get_str_param(payload, "filePath", "file_path"))
        .or_else(|| payload.get("path").and_then(|v| v.as_str()))
    {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    if let Some(ds_path) = payload.get("dsPath").or_else(|| payload.get("ds_path")) {
        if let Some(resource_id) = ds_path
            .get("sourceId")
            .and_then(|s| s.get("resourceId"))
            .and_then(|v| v.as_str())
        {
            let base = resource_id.trim();
            if !base.is_empty() {
                let sub_segments: Vec<&str> = ds_path
                    .get("path")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.as_str())
                            .filter(|seg| !seg.is_empty() && *seg != ".")
                            .collect()
                    })
                    .unwrap_or_default();
                let lower = base.to_ascii_lowercase();
                let is_db = lower.ends_with(".duckdb")
                    || lower.ends_with(".sqlite")
                    || lower.ends_with(".sqlite3")
                    || lower.ends_with(".db");
                if !sub_segments.is_empty() && !is_db {
                    let mut p = std::path::PathBuf::from(base);
                    for seg in sub_segments {
                        p.push(seg);
                    }
                    return Some(p.to_string_lossy().to_string());
                }
                return Some(base.to_string());
            }
        }
    }

    if let Some(file_name) = get_str_param(payload, "fileName", "file_name") {
        let trimmed = file_name.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    None
}

/// CANCEL INGEST: Cancel pending, active, or foreground ingestion job
pub async fn handle_ingest_cancel(
    state: &AppState,
    payload: Value,
) -> Result<IngestCancelResponse, ErrorResponse> {
    let target_id = extract_cancel_target(&payload)
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing jobId, fileId, or filePath parameter"))?;

    let scheduler = state.get_ingest_scheduler().await;
    let success = scheduler
        .cancel_job(&target_id)
        .await
        .map_err(|e| ErrorResponse::new("ERR_NOT_FOUND", e))?;

    Ok(IngestCancelResponse {
        success,
        message: format!("Job '{}' cancelled successfully", target_id),
    })
}

/// VIP PREEMPTION: Prioritize job to the front of the queue
pub async fn handle_ingest_vip(
    state: &AppState,
    payload: Value,
) -> Result<IngestVipResponse, ErrorResponse> {
    let target_id = get_str_param(&payload, "fileId", "file_id")
        .or_else(|| get_str_param(&payload, "filePath", "file_path"))
        .or_else(|| get_str_param(&payload, "jobId", "job_id"))
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing fileId or filePath parameter"))?;

    let scheduler = state.get_ingest_scheduler().await;
    let job = scheduler
        .promote_to_vip(target_id)
        .await
        .map_err(|e| ErrorResponse::new("ERR_NOT_FOUND", e))?;

    let snap = scheduler.get_queue_snapshot().await;
    let new_pos = snap
        .pending_jobs
        .iter()
        .position(|j| j.job_id == job.job_id)
        .unwrap_or(0);

    let status_str = match job.status {
        IngestStatus::Pending => "PENDING",
        IngestStatus::Running => "RUNNING",
        IngestStatus::Ready => "READY",
        IngestStatus::Failed => "FAILED",
        IngestStatus::Cancelled => "CANCELLED",
    };

    Ok(IngestVipResponse {
        success: true,
        new_queue_position: new_pos,
        status: status_str.to_string(),
    })
}

/// GET INGEST QUEUE: Snapshot of active and pending queues
pub async fn handle_get_ingest_queue(
    state: &AppState,
    _payload: Value,
) -> Result<IngestQueueSnapshot, ErrorResponse> {
    let scheduler = state.get_ingest_scheduler().await;
    Ok(scheduler.get_queue_snapshot().await)
}

/// PAUSE INGEST: Pause scheduler dispatch without dropping queued jobs
pub async fn handle_ingest_pause(
    state: &AppState,
    _payload: Value,
) -> Result<IngestPauseResponse, ErrorResponse> {
    let scheduler = state.get_ingest_scheduler().await;
    scheduler.pause();
    let paused = scheduler.is_paused();
    Ok(IngestPauseResponse {
        paused,
        is_paused: paused,
    })
}

/// RESUME INGEST: Resume scheduler dispatch and wake loop immediately
pub async fn handle_ingest_resume(
    state: &AppState,
    _payload: Value,
) -> Result<IngestPauseResponse, ErrorResponse> {
    let scheduler = state.get_ingest_scheduler().await;
    scheduler.resume();
    let paused = scheduler.is_paused();
    Ok(IngestPauseResponse {
        paused,
        is_paused: paused,
    })
}

/// INGEST BATCH: Enqueue multiple files into the SJF scheduler in one IPC call
pub async fn handle_ingest_batch(
    state: &AppState,
    payload: Value,
) -> Result<IngestBatchResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let default_project_id = match get_str_param(&payload, "projectId", "project_id") {
        Some(s) => s.to_string(),
        None => ledger.get_active_project_id().await,
    };
    drop(ledger);

    let default_vip = payload
        .get("priority")
        .and_then(|v| v.as_str())
        .map(|s| s.eq_ignore_ascii_case("vip") || s.eq_ignore_ascii_case("high"))
        .or_else(|| payload.get("isVip").and_then(|v| v.as_bool()))
        .unwrap_or(false);

    let mut entries: Vec<(String, String, IngestPriority)> = Vec::new();
    if let Some(files_arr) = payload.get("files").and_then(|v| v.as_array()) {
        for item in files_arr {
            if let Some(fp) = item.as_str() {
                entries.push((
                    default_project_id.clone(),
                    fp.to_string(),
                    if default_vip {
                        IngestPriority::Vip
                    } else {
                        IngestPriority::Normal
                    },
                ));
            } else if let Some(fp) = get_str_param(item, "filePath", "file_path")
                .or_else(|| item.get("path").and_then(|v| v.as_str()))
            {
                let pid = get_str_param(item, "projectId", "project_id")
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| default_project_id.clone());
                let is_vip = item
                    .get("priority")
                    .and_then(|v| v.as_str())
                    .map(|s| s.eq_ignore_ascii_case("vip") || s.eq_ignore_ascii_case("high"))
                    .or_else(|| item.get("isVip").and_then(|v| v.as_bool()))
                    .unwrap_or(default_vip);
                entries.push((
                    pid,
                    fp.to_string(),
                    if is_vip {
                        IngestPriority::Vip
                    } else {
                        IngestPriority::Normal
                    },
                ));
            }
        }
    } else if let Some(paths_arr) = payload
        .get("filePaths")
        .or_else(|| payload.get("file_paths"))
        .and_then(|v| v.as_array())
    {
        for item in paths_arr {
            if let Some(fp) = item.as_str() {
                entries.push((
                    default_project_id.clone(),
                    fp.to_string(),
                    if default_vip {
                        IngestPriority::Vip
                    } else {
                        IngestPriority::Normal
                    },
                ));
            }
        }
    } else {
        return Err(ErrorResponse::invalid_argument(
            "Missing files or filePaths array parameter",
        ));
    }

    let scheduler = state.get_ingest_scheduler().await;
    let mut jobs = Vec::with_capacity(entries.len());
    let mut errors = Vec::new();

    for (pid, fp, prio) in entries {
        match scheduler.enqueue_file(&pid, &fp, prio).await {
            Ok(job) => {
                let status_str = match job.status {
                    IngestStatus::Pending => "QUEUED",
                    IngestStatus::Running => "RUNNING",
                    IngestStatus::Ready => "READY",
                    IngestStatus::Failed => "FAILED",
                    IngestStatus::Cancelled => "CANCELLED",
                };
                jobs.push(IngestFileResponse {
                    job_id: job.job_id,
                    file_id: job.file_id,
                    status: status_str.to_string(),
                    queue_position: 0,
                    target_parquet_path: job.target_parquet_path,
                    row_count: job.row_count,
                });
            }
            Err(err) => {
                errors.push(IngestBatchError {
                    file_path: fp,
                    error: err,
                });
            }
        }
    }

    let snapshot = scheduler.get_queue_snapshot().await;
    for item in &mut jobs {
        if item.status == "QUEUED" {
            item.queue_position = snapshot
                .pending_jobs
                .iter()
                .position(|j| j.job_id == item.job_id)
                .unwrap_or(0);
        }
    }

    Ok(IngestBatchResponse {
        jobs,
        errors,
        snapshot,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest::scheduler::{CancellationToken, IngestPriority};
    use crate::portable::ToadConfig;
    use serde_json::json;

    #[tokio::test]
    async fn test_handle_ingest_cancel_accepts_file_path_and_dspath() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_cmd_ingest_cancel_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let txt_path = tmp_dir.join("dump.txt");
        let md_path = tmp_dir.join("report.md");
        std::fs::write(&txt_path, "row1\nrow2\n").expect("write txt");
        std::fs::write(&md_path, "# heading\nbody\n").expect("write md");

        let state = AppState::new(tmp_dir.clone(), ToadConfig::default());
        let sched = state.get_ingest_scheduler().await;
        sched.pause();

        sched
            .enqueue_file("default", &txt_path.to_string_lossy(), IngestPriority::Normal)
            .await
            .expect("enqueue txt");

        // 1. Cancel using filePath
        let res1 = handle_ingest_cancel(
            &state,
            json!({ "filePath": txt_path.to_string_lossy().to_string() }),
        )
        .await
        .expect("cancel by filePath");
        assert!(res1.success);

        // 2. Cancel foreground token using dsPath.sourceId.resourceId (matching AppPane.tsx Cancel button)
        let fg_tok = CancellationToken::new();
        sched
            .register_foreground_token(&md_path.to_string_lossy(), fg_tok.clone())
            .await;
        let res2 = handle_ingest_cancel(
            &state,
            json!({
                "fileName": "report.md",
                "dsPath": {
                    "sourceId": {
                        "providerName": "localfs",
                        "resourceId": md_path.to_string_lossy().to_string()
                    },
                    "path": ["."]
                }
            }),
        )
        .await
        .expect("cancel foreground by dsPath");
        assert!(res2.success);
        assert!(fg_tok.is_cancelled());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
