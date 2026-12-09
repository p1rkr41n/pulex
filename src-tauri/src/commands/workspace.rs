//! commands/workspace.rs
//!
//! Workspace CRUD Command Handlers (Milestone M4 / F17)
//! Implements all 14 `project:*` IPC command handlers for ProjectWorkspaceManager.ts and TauriHostAdapter.ts:
//! - project:get_workspace
//! - project:get_files
//! - project:add_files
//! - project:add_folder
//! - project:delete
//! - project:rename
//! - project:create
//! - project:set_active
//! - project:reconcile
//! - project:delete_all
//! - project:get_cache_size
//! - project:purge_cache
//! - project:remove_file
//! - project:move_orphan_files

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ledger::{
    ProjectWorkspaceFileDto, ProjectWorkspaceProjectDto, StartupReconciler,
};
use crate::logger::ErrorResponse;
use crate::state::AppState;

// -----------------------------------------------------------------------------
// DTOs for Workspace Commands
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceResponse {
    pub active_project_id: String,
    pub projects: Vec<ProjectWorkspaceProjectDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetFilesResponse {
    pub project_id: String,
    pub files: Vec<ProjectWorkspaceFileDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddFilesResponse {
    pub added_files: Vec<ProjectWorkspaceFileDto>,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddFolderResponse {
    pub added_files: Vec<ProjectWorkspaceFileDto>,
    pub count: usize,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteProjectResponse {
    pub success: bool,
    pub deleted_files: usize,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAllProjectsResponse {
    pub success: bool,
    pub freed_bytes: u64,
    pub deleted_projects: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameProjectResponse {
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectResponse {
    pub project_id: String,
    pub name: String,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetActiveProjectResponse {
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheSizeResponse {
    pub file_count: usize,
    pub total_bytes: u64,
    pub formatted_size: String,
    // Aliases for legacy stubs
    pub cache_size_bytes: u64,
    pub formatted: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeCacheResponse {
    pub purged_files: usize,
    pub freed_bytes: u64,
    // Aliases for legacy stubs
    pub purged_bytes: u64,
    pub files_removed: usize,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveFileResponse {
    pub freed_bytes: u64,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveOrphanFilesResponse {
    pub moved_count: usize,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileResponse {
    pub success: bool,
    pub reconciled_files: usize,
    pub scenario: String,
    pub warnings: Vec<String>,
}

// -----------------------------------------------------------------------------
// Input Extraction Helpers (CamelCase & snake_case support)
// -----------------------------------------------------------------------------

fn get_str_param<'a>(val: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    val.get(camel).or_else(|| val.get(snake)).and_then(|v| v.as_str())
}

fn get_str_vec(val: &Value, camel: &str, snake: &str) -> Vec<String> {
    val.get(camel)
        .or_else(|| val.get(snake))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

// -----------------------------------------------------------------------------
// Command Handlers
// -----------------------------------------------------------------------------

/// GET WORKSPACE: Returns active project ID and project catalog
pub async fn handle_get_workspace(
    state: &AppState,
    _payload: Value,
) -> Result<WorkspaceResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let (active_id, projects) = ledger.get_workspace().await;

    Ok(WorkspaceResponse {
        active_project_id: active_id,
        projects,
    })
}

/// GET FILES: Returns files belonging to requested project
pub async fn handle_get_files(
    state: &AppState,
    payload: Value,
) -> Result<GetFilesResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let project_id = match get_str_param(&payload, "projectId", "project_id") {
        Some(s) => s.to_string(),
        None => ledger.get_active_project_id().await,
    };

    let files = ledger.get_project_files(&project_id).await;

    Ok(GetFilesResponse {
        project_id,
        files,
    })
}

/// ADD FILES: Adds one or more source files to project catalog
pub async fn handle_add_files(
    state: &AppState,
    payload: Value,
) -> Result<AddFilesResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let project_id = match get_str_param(&payload, "projectId", "project_id") {
        Some(s) => s.to_string(),
        None => ledger.get_active_project_id().await,
    };

    let file_paths = get_str_vec(&payload, "filePaths", "file_paths");
    if file_paths.is_empty() {
        return Err(ErrorResponse::invalid_argument("filePaths array cannot be empty"));
    }

    let added_files = ledger
        .add_files_to_project(&project_id, file_paths)
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to add files: {}", e)))?;

    Ok(AddFilesResponse {
        added_files,
        success: true,
    })
}

/// ADD FOLDER: Recursively scans and registers supported files in directory
pub async fn handle_add_folder(
    state: &AppState,
    payload: Value,
) -> Result<AddFolderResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let project_id = match get_str_param(&payload, "projectId", "project_id") {
        Some(s) => s.to_string(),
        None => ledger.get_active_project_id().await,
    };

    let folder_path = get_str_param(&payload, "folderPath", "folder_path")
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing folderPath parameter"))?;

    let added_files = ledger
        .add_folder_to_project(&project_id, folder_path)
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to add folder: {}", e)))?;

    let count = added_files.len();

    Ok(AddFolderResponse {
        added_files,
        count,
        success: true,
    })
}

/// Drop stale DuckDB views on the UI connection so subsequent queries never read deleted Parquet paths.
/// When `view_names` is `None`, drops `"main_table"` and every non-internal view currently registered.
async fn drop_stale_duckdb_views(state: &AppState, view_names: Option<Vec<String>>) {
    let pool = state.get_duckdb_pool().await;
    let _ = pool
        .eval_ui_conn(move |conn| {
            let targets: Vec<String> = match view_names {
                Some(mut list) => {
                    if !list.iter().any(|v| v == "main_table") {
                        list.push("main_table".to_string());
                    }
                    list
                }
                None => {
                    let mut list = vec!["main_table".to_string()];
                    if let Ok(mut stmt) = conn.prepare(
                        "SELECT view_name FROM duckdb_views() WHERE internal = false",
                    ) {
                        if let Ok(mut rows) = stmt.query([]) {
                            while let Ok(Some(row)) = rows.next() {
                                if let Ok(vname) = row.get::<_, String>(0) {
                                    if !list.iter().any(|existing| existing == &vname) {
                                        list.push(vname);
                                    }
                                }
                            }
                        }
                    }
                    list
                }
            };

            for v in targets {
                let escaped = v.replace('"', "\"\"");
                let _ = conn.execute_batch(&format!("DROP VIEW IF EXISTS \"{}\";", escaped));
            }
            Ok(())
        })
        .await;
}

/// DELETE PROJECT: Cascade deletes project metadata and cache
pub async fn handle_delete_project(
    state: &AppState,
    payload: Value,
) -> Result<DeleteProjectResponse, ErrorResponse> {
    let project_id = get_str_param(&payload, "projectId", "project_id")
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing projectId parameter"))?;

    let (deleted_files, freed_bytes, project_temp_dir) = {
        let ledger = state.parquet_ledger.read().await;
        let p_dir = ledger.temp_dir.join(project_id);
        let (df, fb) = ledger
            .delete_project(project_id)
            .await
            .map_err(|e| ErrorResponse::internal_error(format!("Failed to delete project: {}", e)))?;
        ledger.emit_cache_invalidate(None);
        (df, fb, p_dir)
    };

    let mut stale_views = state
        .remove_view_parquet_paths_for_project(&project_temp_dir)
        .await;
    let removed_derived = state
        .remove_derived_views_for_project(project_id)
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to prune derived views: {}", e)))?;
    for v in removed_derived {
        if !stale_views.contains(&v) {
            stale_views.push(v);
        }
    }

    {
        let pool = state.get_duckdb_pool().await;
        for v in &stale_views {
            pool.stats_cache().invalidate_table(v).await;
        }
        pool.stats_cache().invalidate_table("main_table").await;
    }
    drop_stale_duckdb_views(state, Some(stale_views)).await;

    Ok(DeleteProjectResponse {
        success: true,
        deleted_files,
        freed_bytes,
    })
}

/// DELETE ALL PROJECTS: Purges all workspace projects and resets ledger
pub async fn handle_delete_all_projects(
    state: &AppState,
    _payload: Value,
) -> Result<DeleteAllProjectsResponse, ErrorResponse> {
    let (deleted_projects, freed_bytes) = {
        let ledger = state.parquet_ledger.read().await;
        let res = ledger
            .delete_all_projects()
            .await
            .map_err(|e| ErrorResponse::internal_error(format!("Failed to delete all projects: {}", e)))?;
        ledger.emit_cache_invalidate(None);
        res
    };

    state.clear_all_view_parquet_paths().await;
    state
        .clear_all_derived_views()
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to clear derived views: {}", e)))?;
    {
        let pool = state.get_duckdb_pool().await;
        pool.stats_cache().clear().await;
    }
    drop_stale_duckdb_views(state, None).await;

    Ok(DeleteAllProjectsResponse {
        success: true,
        freed_bytes,
        deleted_projects,
    })
}

/// RENAME PROJECT: Zero-cost in-place metadata rename
pub async fn handle_rename_project(
    state: &AppState,
    payload: Value,
) -> Result<RenameProjectResponse, ErrorResponse> {
    let project_id = get_str_param(&payload, "projectId", "project_id")
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing projectId parameter"))?;
    let new_name = get_str_param(&payload, "newName", "new_name")
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing newName parameter"))?;

    let ledger = state.parquet_ledger.read().await;
    ledger
        .rename_project(project_id, new_name)
        .await
        .map_err(|e| ErrorResponse::invalid_argument(format!("Failed to rename project: {}", e)))?;

    Ok(RenameProjectResponse { success: true })
}

/// CREATE PROJECT: Creates a project with 5-char ID
pub async fn handle_create_project(
    state: &AppState,
    payload: Value,
) -> Result<CreateProjectResponse, ErrorResponse> {
    let project_name = get_str_param(&payload, "projectName", "project_name")
        .or_else(|| get_str_param(&payload, "name", "name"))
        .unwrap_or("Untitled-1");
    let custom_id = get_str_param(&payload, "projectId", "project_id").map(|s| s.to_string());

    let ledger = state.parquet_ledger.read().await;
    let project_id = ledger
        .create_project(project_name, custom_id)
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to create project: {}", e)))?;

    Ok(CreateProjectResponse {
        project_id,
        name: project_name.to_string(),
        success: true,
    })
}

/// SET ACTIVE PROJECT
pub async fn handle_set_active_project(
    state: &AppState,
    payload: Value,
) -> Result<SetActiveProjectResponse, ErrorResponse> {
    let project_id = get_str_param(&payload, "projectId", "project_id")
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing projectId parameter"))?;

    let ledger = state.parquet_ledger.read().await;
    ledger
        .set_active_project(project_id)
        .await
        .map_err(|e| ErrorResponse::invalid_argument(format!("Failed to set active project: {}", e)))?;

    Ok(SetActiveProjectResponse { success: true })
}

/// GET CACHE SIZE
pub async fn handle_get_cache_size(
    state: &AppState,
    payload: Value,
) -> Result<CacheSizeResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let project_id = match get_str_param(&payload, "projectId", "project_id") {
        Some(s) => s.to_string(),
        None => ledger.get_active_project_id().await,
    };

    let (file_count, total_bytes, formatted_size) = ledger.get_cache_size(&project_id).await;

    Ok(CacheSizeResponse {
        file_count,
        total_bytes,
        formatted_size: formatted_size.clone(),
        cache_size_bytes: total_bytes,
        formatted: formatted_size,
    })
}

/// PURGE CACHE
pub async fn handle_purge_cache(
    state: &AppState,
    payload: Value,
) -> Result<PurgeCacheResponse, ErrorResponse> {
    let (purged_files, freed_bytes, project_temp_dir) = {
        let ledger = state.parquet_ledger.read().await;
        let project_id = match get_str_param(&payload, "projectId", "project_id") {
            Some(s) => s.to_string(),
            None => ledger.get_active_project_id().await,
        };
        let p_dir = ledger.temp_dir.join(&project_id);
        let (pf, fb) = ledger
            .purge_cache(&project_id)
            .await
            .map_err(|e| ErrorResponse::internal_error(format!("Failed to purge cache: {}", e)))?;
        ledger.emit_cache_invalidate(None);
        (pf, fb, p_dir)
    };

    let stale_views = state
        .remove_view_parquet_paths_for_project(&project_temp_dir)
        .await;
    {
        let pool = state.get_duckdb_pool().await;
        for v in &stale_views {
            pool.stats_cache().invalidate_table(v).await;
        }
        pool.stats_cache().invalidate_table("main_table").await;
    }
    drop_stale_duckdb_views(state, Some(stale_views)).await;

    Ok(PurgeCacheResponse {
        purged_files,
        freed_bytes,
        purged_bytes: freed_bytes,
        files_removed: purged_files,
        success: true,
    })
}

/// REMOVE FILE
pub async fn handle_remove_file(
    state: &AppState,
    payload: Value,
) -> Result<RemoveFileResponse, ErrorResponse> {
    let file_path = get_str_param(&payload, "filePath", "file_path")
        .ok_or_else(|| ErrorResponse::invalid_argument("Missing filePath parameter"))?;

    let (freed_bytes, removed_parquet) = {
        let ledger = state.parquet_ledger.read().await;
        let project_id = match get_str_param(&payload, "projectId", "project_id") {
            Some(s) => s.to_string(),
            None => ledger.get_active_project_id().await,
        };
        let norm = crate::ledger::parquet_ledger::normalize_path(file_path);
        let pq_path = {
            let st = ledger.state.read().await;
            st.files
                .get(&norm)
                .map(|f| std::path::PathBuf::from(&f.parquet_path))
                .filter(|p| !p.as_os_str().is_empty())
        };
        let fb = ledger
            .remove_file_from_project(&project_id, file_path)
            .await
            .map_err(|e| ErrorResponse::internal_error(format!("Failed to remove file: {}", e)))?;
        ledger.emit_cache_invalidate(Some(file_path));
        (fb, pq_path)
    };

    if let Some(pq) = removed_parquet {
        let stale_views = state.remove_view_parquet_paths_for_file(&pq).await;
        if !stale_views.is_empty() {
            {
                let pool = state.get_duckdb_pool().await;
                for v in &stale_views {
                    pool.stats_cache().invalidate_table(v).await;
                }
                pool.stats_cache().invalidate_table("main_table").await;
            }
            drop_stale_duckdb_views(state, Some(stale_views)).await;
        }
    }

    Ok(RemoveFileResponse {
        freed_bytes,
        success: true,
    })
}

/// MOVE ORPHAN FILES
pub async fn handle_move_orphan_files(
    state: &AppState,
    payload: Value,
) -> Result<MoveOrphanFilesResponse, ErrorResponse> {
    let target_id = get_str_param(&payload, "targetProjectId", "target_project_id")
        .map(|s| s.to_string());

    let ledger = state.parquet_ledger.read().await;
    let moved_count = ledger
        .move_orphan_files(target_id)
        .await
        .map_err(|e| ErrorResponse::internal_error(format!("Failed to move orphan files: {}", e)))?;

    Ok(MoveOrphanFilesResponse {
        moved_count,
        success: true,
    })
}

/// RECONCILE WORKSPACE
pub async fn handle_reconcile(
    state: &AppState,
    _payload: Value,
) -> Result<ReconcileResponse, ErrorResponse> {
    let ledger = state.parquet_ledger.read().await;
    let _write_guard = ledger.write_lock.lock().await;
    let mut snapshot = { ledger.state.read().await.clone() };

    let ledger_path = ledger.ledger_path.clone();
    let backup_path = ledger.backup_path.clone();
    let temp_dir = ledger.temp_dir.clone();
    let logs_dir = ledger.logs_dir.clone();

    let (updated_snapshot, report) = tokio::task::spawn_blocking(move || {
        let reconciler = StartupReconciler::new(
            &ledger_path,
            &backup_path,
            &temp_dir,
            &logs_dir,
            true,
        );
        let report = reconciler.reconcile(&mut snapshot)?;
        Ok::<(crate::ledger::LedgerState, crate::ledger::ReconciliationReport), String>((
            snapshot, report,
        ))
    })
    .await
    .map_err(|e| ErrorResponse::internal_error(format!("Reconciliation join error: {}", e)))?
    .map_err(|e| ErrorResponse::internal_error(format!("Reconciliation error: {}", e)))?;

    {
        let mut st = ledger.state.write().await;
        *st = updated_snapshot;
    }

    Ok(ReconcileResponse {
        success: true,
        reconciled_files: report.active_files,
        scenario: format!("{:?}", report.scenario),
        warnings: report.warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable::ToadConfig;
    use crate::state::DerivedViewSpec;
    use serde_json::json;

    #[tokio::test]
    async fn test_delete_project_and_delete_all_prune_derived_views_and_duckdb_views() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_ws_derived_prune_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        let state = AppState::new(temp_dir.clone(), ToadConfig::default());
        let p1 = handle_create_project(&state, json!({ "name": "Alpha" }))
            .await
            .expect("create p1")
            .project_id;
        let p2 = handle_create_project(&state, json!({ "name": "Beta" }))
            .await
            .expect("create p2")
            .project_id;

        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE OR REPLACE VIEW \"v_p1\" AS SELECT 1 AS id;
                 CREATE OR REPLACE VIEW \"v_p1_rx1\" AS SELECT * FROM \"v_p1\";
                 CREATE OR REPLACE VIEW \"v_p2\" AS SELECT 2 AS id;
                 CREATE OR REPLACE VIEW \"custom_other\" AS SELECT 3 AS id;",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed views");

        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_p1".to_string(),
                base_table: "tbl_p1".to_string(),
                sql_ddl: "CREATE OR REPLACE VIEW \"v_p1\" AS SELECT 1 AS id;".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 1,
                project_id: Some(p1.clone()),
            })
            .await
            .unwrap();
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_p1_rx1".to_string(),
                base_table: "v_p1".to_string(),
                sql_ddl: "CREATE OR REPLACE VIEW \"v_p1_rx1\" AS SELECT * FROM \"v_p1\";".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 2,
                project_id: None,
            })
            .await
            .unwrap();
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "v_p2".to_string(),
                base_table: "tbl_p2".to_string(),
                sql_ddl: "CREATE OR REPLACE VIEW \"v_p2\" AS SELECT 2 AS id;".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 3,
                project_id: Some(p2.clone()),
            })
            .await
            .unwrap();

        // Delete p1 -> prunes v_p1 and chained v_p1_rx1, leaves v_p2 intact
        handle_delete_project(&state, json!({ "projectId": p1 }))
            .await
            .expect("delete p1");
        assert!(state.get_derived_view("v_p1").await.is_none());
        assert!(state.get_derived_view("v_p1_rx1").await.is_none());
        assert!(state.get_derived_view("v_p2").await.is_some());

        let remaining_views: Vec<String> = pool
            .eval_ui_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT view_name FROM duckdb_views() WHERE internal = false ORDER BY view_name")
                    .map_err(|e| e.to_string())?;
                let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                while let Some(r) = rows.next().map_err(|e| e.to_string())? {
                    out.push(r.get::<_, String>(0).unwrap_or_default());
                }
                Ok(out)
            })
            .await
            .unwrap();
        assert!(!remaining_views.contains(&"v_p1".to_string()));
        assert!(!remaining_views.contains(&"v_p1_rx1".to_string()));
        assert!(remaining_views.contains(&"v_p2".to_string()));

        // Delete all projects -> clears all derived views and drops all non-internal views
        handle_delete_all_projects(&state, json!({}))
            .await
            .expect("delete all");
        assert!(state.get_derived_view("v_p2").await.is_none());

        let after_all_views: Vec<String> = pool
            .eval_ui_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT view_name FROM duckdb_views() WHERE internal = false")
                    .map_err(|e| e.to_string())?;
                let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                while let Some(r) = rows.next().map_err(|e| e.to_string())? {
                    out.push(r.get::<_, String>(0).unwrap_or_default());
                }
                Ok(out)
            })
            .await
            .unwrap();
        assert!(after_all_views.is_empty(), "Expected all non-internal views dropped, got {:?}", after_all_views);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
