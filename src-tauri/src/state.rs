//! state.rs
//!
//! Shared Concurrency AppState for Toad Desktop (Tauri v2)
//! - Thread-safe access via Arc<RwLock<...>> on Tokio async runtime.
//! - Hosts configuration, portable environment paths, and engine stubs ready for M3-M5.

use crate::engine::DuckDbEnginePool;
use crate::portable::{save_config, ToadConfig};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::RwLock;

/// DuckDB engine connection pool state
#[derive(Clone, Default)]
pub struct DuckDbEnginePlaceholder {
    pub initialized: bool,
    pub active_queries: usize,
    pub pool: Option<Arc<DuckDbEnginePool>>,
}

use crate::ledger::ParquetLedger;

use crate::ingest::{IngestionScheduler, ProgressDispatcher};

/// Parquet Double-Valid State Ledger WAL (Milestone M4)
pub type ParquetLedgerPlaceholder = ParquetLedger;

/// Active Ingestion Scheduler & Forensics Queue (Milestone M5 / F21)
pub type IngestionQueuePlaceholder = IngestionScheduler;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedViewSpec {
    pub view_name: String,
    pub base_table: String,
    pub sql_ddl: String,
    pub source_column: Option<String>,
    pub regex_pattern: Option<String>,
    pub created_at_ms: i64,
    #[serde(default)]
    pub project_id: Option<String>,
}

/// Atomically persist the derived views registry to `derived_views.json`
/// via `.tmp.<pid>` + `sync_all` + `rename` (cleaning up `.tmp.<pid>` on failure).
pub fn persist_derived_views_atomic(
    portable_dir: &Path,
    map: &HashMap<String, DerivedViewSpec>,
) -> Result<(), String> {
    std::fs::create_dir_all(portable_dir)
        .map_err(|e| format!("Failed to create portable directory: {}", e))?;
    let json_str = serde_json::to_string_pretty(map)
        .map_err(|e| format!("Failed to serialize derived_views.json: {}", e))?;

    let target_path = portable_dir.join("derived_views.json");
    let tmp_path = portable_dir.join(format!("derived_views.json.tmp.{}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp_path)?;
        file.write_all(json_str.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp_path, &target_path)?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to persist derived_views.json atomically: {}", err));
    }

    Ok(())
}

/// Core thread-safe application state managed by Tauri runtime
pub struct AppState {
    pub portable_dir: PathBuf,
    pub config_path: PathBuf,
    pub config: Arc<RwLock<ToadConfig>>,
    pub duckdb_engine: Arc<RwLock<DuckDbEnginePlaceholder>>,
    pub parquet_ledger: Arc<RwLock<ParquetLedger>>,
    pub ingest_queue: Arc<RwLock<IngestionScheduler>>,
    pub derived_views: Arc<RwLock<HashMap<String, DerivedViewSpec>>>,
    pub view_parquet_paths: Arc<RwLock<HashMap<String, PathBuf>>>,
}

impl AppState {
    /// Construct AppState from portable directory and initial config
    pub fn new(portable_dir: PathBuf, config: ToadConfig) -> Self {
        let config_path = portable_dir.join("config.ini");
        let temp_dir = portable_dir.join("temp");
        let _ = std::fs::create_dir_all(&temp_dir);
        let pool = DuckDbEnginePool::new_with_background_threads(
            temp_dir.clone(),
            config.duckdb.threads,
            config.duckdb.background_threads.clone(),
            config.duckdb.max_memory.clone(),
        )
        .ok()
        .map(Arc::new);

        let placeholder = DuckDbEnginePlaceholder {
            initialized: pool.is_some(),
            active_queries: 0,
            pool: pool.clone(),
        };
        let ledger = ParquetLedger::new(portable_dir.clone());
        let _ = {
            let reconciler = crate::ledger::StartupReconciler::new(
                &ledger.ledger_path,
                &ledger.backup_path,
                &ledger.temp_dir,
                &ledger.logs_dir,
                true,
            );
            if let Ok(mut st) = ledger.state.try_write() {
                let _ = reconciler.reconcile(&mut st);
            }
        };

        let config_arc = Arc::new(RwLock::new(config.clone()));
        let ledger_arc = Arc::new(RwLock::new(ledger));
        let mut scheduler = IngestionScheduler::new(
            temp_dir,
            Some(ledger_arc.clone()),
            pool,
            Arc::new(ProgressDispatcher::default()),
            config.general.max_concurrent_files as usize,
            (config.general.max_concurrent_gb * 1_073_741_824.0) as u64,
        );
        scheduler.set_config(config_arc.clone());

        let derived_path = portable_dir.join("derived_views.json");
        let initial_derived: std::collections::HashMap<String, DerivedViewSpec> =
            if derived_path.exists() {
                std::fs::read_to_string(&derived_path)
                    .ok()
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default()
            } else {
                std::collections::HashMap::new()
            };

        Self {
            portable_dir,
            config_path,
            config: config_arc,
            duckdb_engine: Arc::new(RwLock::new(placeholder)),
            parquet_ledger: ledger_arc,
            ingest_queue: Arc::new(RwLock::new(scheduler)),
            derived_views: Arc::new(RwLock::new(initial_derived)),
            view_parquet_paths: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    /// Inject live Tauri AppHandle into ProgressDispatcher and ParquetLedger
    pub async fn attach_app_handle(&self, handle: tauri::AppHandle) {
        {
            let sched = self.ingest_queue.read().await;
            sched.dispatcher.set_app_handle(handle.clone());
        }
        {
            let ledger = self.parquet_ledger.read().await;
            ledger.set_app_handle(handle);
        }
    }

    /// Atomically persist derived_views registry to `derived_views.json` before committing in memory
    pub async fn register_derived_view(&self, spec: DerivedViewSpec) -> Result<(), String> {
        let mut map = self.derived_views.write().await;
        let mut candidate = map.clone();
        candidate.insert(spec.view_name.clone(), spec);
        persist_derived_views_atomic(&self.portable_dir, &candidate)?;
        *map = candidate;
        Ok(())
    }

    /// Remove all derived views belonging to `project_id` plus any transitive dependent derived views,
    /// persisting atomically before committing in memory. Returns the removed view names.
    pub async fn remove_derived_views_for_project(
        &self,
        project_id: &str,
    ) -> Result<Vec<String>, String> {
        let mut map = self.derived_views.write().await;
        let mut to_remove: HashSet<String> = map
            .iter()
            .filter(|(_, spec)| spec.project_id.as_deref() == Some(project_id))
            .map(|(name, _)| name.clone())
            .collect();

        loop {
            let mut added = false;
            for (name, spec) in map.iter() {
                if !to_remove.contains(name) && to_remove.contains(&spec.base_table) {
                    to_remove.insert(name.clone());
                    added = true;
                }
            }
            if !added {
                break;
            }
        }

        if to_remove.is_empty() {
            return Ok(Vec::new());
        }

        let mut candidate = map.clone();
        for name in &to_remove {
            candidate.remove(name);
        }
        persist_derived_views_atomic(&self.portable_dir, &candidate)?;
        *map = candidate;

        let mut removed: Vec<String> = to_remove.into_iter().collect();
        removed.sort();
        Ok(removed)
    }

    /// Clear all registered derived views, persisting `{}` atomically to `derived_views.json`.
    pub async fn clear_all_derived_views(&self) -> Result<Vec<String>, String> {
        let mut map = self.derived_views.write().await;
        persist_derived_views_atomic(&self.portable_dir, &HashMap::new())?;
        let mut removed: Vec<String> = map.drain().map(|(k, _)| k).collect();
        removed.sort();
        Ok(removed)
    }

    /// Look up a registered derived view by name
    pub async fn get_derived_view(&self, view_name: &str) -> Option<DerivedViewSpec> {
        let map = self.derived_views.read().await;
        map.get(view_name).cloned()
    }

    /// Register a backing Parquet file path for a DuckDB view name (e.g., `tbl_<hash>`, `main_table`)
    pub async fn register_view_parquet_path(&self, view_name: String, parquet_path: PathBuf) {
        let mut map = self.view_parquet_paths.write().await;
        map.insert(view_name, parquet_path);
    }

    /// Look up the backing Parquet file path for a DuckDB view name
    pub async fn get_view_parquet_path(&self, view_name: &str) -> Option<PathBuf> {
        let map = self.view_parquet_paths.read().await;
        map.get(view_name).cloned()
    }

    /// Remove a stale view-to-parquet mapping
    pub async fn remove_view_parquet_path(&self, view_name: &str) {
        let mut map = self.view_parquet_paths.write().await;
        map.remove(view_name);
    }

    /// Clear all view-to-parquet mappings (e.g. after Delete All Projects)
    pub async fn clear_all_view_parquet_paths(&self) {
        let mut map = self.view_parquet_paths.write().await;
        map.clear();
    }

    /// Remove view-to-parquet mappings pointing inside a specific project temp directory.
    /// Returns the list of affected view names (e.g. `tbl_<hash>`, `main_table`).
    pub async fn remove_view_parquet_paths_for_project(
        &self,
        project_temp_dir: &std::path::Path,
    ) -> Vec<String> {
        let mut map = self.view_parquet_paths.write().await;
        let stale_views: Vec<String> = map
            .iter()
            .filter(|(_, pq)| pq.starts_with(project_temp_dir))
            .map(|(k, _)| k.clone())
            .collect();
        for k in &stale_views {
            map.remove(k);
        }
        stale_views
    }

    /// Remove view-to-parquet mappings matching a specific Parquet file path.
    pub async fn remove_view_parquet_paths_for_file(
        &self,
        parquet_path: &std::path::Path,
    ) -> Vec<String> {
        let mut map = self.view_parquet_paths.write().await;
        let target_norm = parquet_path.to_string_lossy().replace('\\', "/").to_lowercase();
        let stale_views: Vec<String> = map
            .iter()
            .filter(|(_, pq)| {
                pq.to_string_lossy().replace('\\', "/").to_lowercase() == target_norm
            })
            .map(|(k, _)| k.clone())
            .collect();
        for k in &stale_views {
            map.remove(k);
        }
        stale_views
    }

    /// Retrieve or lazily initialize the DuckDB Engine Pool
    pub async fn get_duckdb_pool(&self) -> Arc<DuckDbEnginePool> {
        let mut engine = self.duckdb_engine.write().await;
        if let Some(ref pool) = engine.pool {
            return pool.clone();
        }
        let temp_dir = self.portable_dir.join("temp");
        let _ = std::fs::create_dir_all(&temp_dir);
        let cfg = self.config.read().await;
        let pool = Arc::new(
            DuckDbEnginePool::new(temp_dir, cfg.duckdb.threads, cfg.duckdb.max_memory.clone())
                .unwrap_or_else(|_| {
                    DuckDbEnginePool::new(std::env::temp_dir(), 2, "2GB".to_string())
                        .expect("Fatal: cannot create DuckDB in-memory pool")
                }),
        );
        engine.pool = Some(pool.clone());
        engine.initialized = true;
        pool
    }

    /// Read a clone of the current configuration snapshot
    pub async fn get_config(&self) -> ToadConfig {
        self.config.read().await.clone()
    }

    /// Retrieve or lazily initialize the Ingestion Scheduler
    pub async fn get_ingest_scheduler(&self) -> Arc<IngestionScheduler> {
        let sched = self.ingest_queue.read().await.clone();
        Arc::new(sched)
    }

    /// Update configuration in memory and persist to config.ini on disk with atomic rollback safety.
    ///
    /// Evaluates the update on a candidate clone and persists to disk FIRST.
    /// In-memory state is only committed if disk I/O succeeds, preventing memory/disk drift on failure.
    pub async fn update_config<F>(&self, update_fn: F) -> std::io::Result<ToadConfig>
    where
        F: FnOnce(&mut ToadConfig),
    {
        let mut cfg = self.config.write().await;
        let mut candidate = cfg.clone();
        update_fn(&mut candidate);
        save_config(&self.config_path, &candidate)?;
        *cfg = candidate.clone();
        Ok(candidate)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_app_state_concurrency() {
        let temp_dir = std::env::temp_dir().join("toad_test_state");
        let _ = std::fs::create_dir_all(&temp_dir);

        let initial_cfg = ToadConfig::default();
        let state = AppState::new(temp_dir.clone(), initial_cfg);

        // Read snapshot
        let cfg = state.get_config().await;
        assert_eq!(cfg.general.viewer, "pulex");

        // Mutate and persist
        let updated = state
            .update_config(|c| {
                c.general.page_size = 2000;
                c.duckdb.threads = 4;
            })
            .await
            .unwrap();

        assert_eq!(updated.general.page_size, 2000);
        assert_eq!(updated.duckdb.threads, 4);

        let reread = state.get_config().await;
        assert_eq!(reread.general.page_size, 2000);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_view_parquet_path_invalidation_per_project_and_all() {
        let temp_dir = std::env::temp_dir().join(format!("pulex_test_state_inv_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&temp_dir);

        let state = AppState::new(temp_dir.clone(), ToadConfig::default());
        let p1_dir = temp_dir.join("temp").join("rp2i6");
        let p2_dir = temp_dir.join("temp").join("rptme");

        state
            .register_view_parquet_path("tbl_17f24271".to_string(), p1_dir.join("test_all_cached_17f24271.parquet"))
            .await;
        state
            .register_view_parquet_path("tbl_e5609dd9".to_string(), p2_dir.join("output_1000_cached_e5609dd9.parquet"))
            .await;

        let removed = state.remove_view_parquet_paths_for_project(&p1_dir).await;
        assert_eq!(removed, vec!["tbl_17f24271".to_string()]);
        assert!(state.get_view_parquet_path("tbl_17f24271").await.is_none());
        assert!(state.get_view_parquet_path("tbl_e5609dd9").await.is_some());

        state.clear_all_view_parquet_paths().await;
        assert!(state.get_view_parquet_path("tbl_e5609dd9").await.is_none());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_derived_views_atomic_persistence_and_backward_compat_deserialization() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_derived_compat_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        // Legacy derived_views.json without projectId and with explicit projectId: null
        let legacy_json = r#"{
            "legacy_no_pid": {
                "viewName": "legacy_no_pid",
                "baseTable": "tbl_1",
                "sqlDdl": "CREATE VIEW legacy_no_pid AS SELECT 1",
                "sourceColumn": null,
                "regexPattern": null,
                "createdAtMs": 100
            },
            "legacy_null_pid": {
                "viewName": "legacy_null_pid",
                "baseTable": "tbl_2",
                "sqlDdl": "CREATE VIEW legacy_null_pid AS SELECT 2",
                "sourceColumn": null,
                "regexPattern": null,
                "createdAtMs": 101,
                "projectId": null
            }
        }"#;
        std::fs::write(temp_dir.join("derived_views.json"), legacy_json).unwrap();

        let state = AppState::new(temp_dir.clone(), ToadConfig::default());
        assert_eq!(
            state
                .get_derived_view("legacy_no_pid")
                .await
                .unwrap()
                .project_id,
            None
        );
        assert_eq!(
            state
                .get_derived_view("legacy_null_pid")
                .await
                .unwrap()
                .project_id,
            None
        );

        state
            .register_derived_view(DerivedViewSpec {
                view_name: "proj_a_v1".to_string(),
                base_table: "tbl_a".to_string(),
                sql_ddl: "CREATE VIEW proj_a_v1 AS SELECT 3".to_string(),
                source_column: Some("msg".to_string()),
                regex_pattern: None,
                created_at_ms: 200,
                project_id: Some("projA".to_string()),
            })
            .await
            .expect("atomic register_derived_view should succeed");

        assert!(temp_dir.join("derived_views.json").exists());
        assert!(!temp_dir
            .join(format!("derived_views.json.tmp.{}", std::process::id()))
            .exists());

        let persisted: HashMap<String, DerivedViewSpec> = serde_json::from_str(
            &std::fs::read_to_string(temp_dir.join("derived_views.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(persisted["proj_a_v1"].project_id.as_deref(), Some("projA"));
        assert_eq!(persisted.len(), 3);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_remove_derived_views_for_project_transitive_and_clear_all() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_derived_prune_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        let state = AppState::new(temp_dir.clone(), ToadConfig::default());

        // Project A root + transitive chained child (even if child lost project_id)
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_a1".to_string(),
                base_table: "tbl_a".to_string(),
                sql_ddl: "SELECT 1".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 1,
                project_id: Some("projA".to_string()),
            })
            .await
            .unwrap();
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_a2".to_string(),
                base_table: "v_a1".to_string(),
                sql_ddl: "SELECT 2".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 2,
                project_id: None,
            })
            .await
            .unwrap();
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_a3".to_string(),
                base_table: "v_a2".to_string(),
                sql_ddl: "SELECT 3".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 3,
                project_id: Some("projA".to_string()),
            })
            .await
            .unwrap();

        // Project B view must remain untouched
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_b1".to_string(),
                base_table: "tbl_b".to_string(),
                sql_ddl: "SELECT 4".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 4,
                project_id: Some("projB".to_string()),
            })
            .await
            .unwrap();

        let removed = state
            .remove_derived_views_for_project("projA")
            .await
            .expect("prune projA");
        assert_eq!(
            removed,
            vec!["v_a1".to_string(), "v_a2".to_string(), "v_a3".to_string()]
        );
        assert!(state.get_derived_view("v_a1").await.is_none());
        assert!(state.get_derived_view("v_a2").await.is_none());
        assert!(state.get_derived_view("v_a3").await.is_none());
        assert!(state.get_derived_view("v_b1").await.is_some());

        // Reload from disk to verify atomic persistence
        let state_reloaded = AppState::new(temp_dir.clone(), ToadConfig::default());
        assert!(state_reloaded.get_derived_view("v_a1").await.is_none());
        assert!(state_reloaded.get_derived_view("v_b1").await.is_some());

        // Clear all derived views
        let cleared = state.clear_all_derived_views().await.expect("clear all");
        assert_eq!(cleared, vec!["v_b1".to_string()]);
        assert!(state.get_derived_view("v_b1").await.is_none());
        let disk_json = std::fs::read_to_string(temp_dir.join("derived_views.json")).unwrap();
        let disk_map: HashMap<String, DerivedViewSpec> = serde_json::from_str(&disk_json).unwrap();
        assert!(disk_map.is_empty());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
