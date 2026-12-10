//! mod.rs
//!
//! Tauri Command Router & Aliases Dispatcher for Toad Desktop
//! - Classifies and normalizes namespaced commands (`toad:*`, `project:*`, `engine:*`) and legacy aliases (`evalQuery`, etc.).
//! - Passes all native Tauri plugin commands (`plugin:*`) through to Tauri's registered plugins (`return false`).
//! - Routes system requests to `commands::system` handlers with genuine plugin extension traits.
//! - Provides clean typed DTO stubs for Query (M3), Ledger (M4), and Forensics (M5).

pub mod ingest;
pub mod query;
pub mod system;
pub mod workspace;

use crate::state::AppState;
use serde_json::{json, Value};
use tauri::ipc::{Invoke, InvokeBody};
use tauri::Manager;

/// Discrete actions supported by the Toad command dispatcher
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandAction {
    // System Commands
    InitMain,
    GetConfig,
    GetStartupArgs,
    OpenFileDialog,
    BrowseExportPath,
    ExportFile,
    ExportCancel,
    RevealInFolder,
    SaveWorkspace,
    LoadWorkspaceFile,
    StatPath,
    WriteClipboard,
    OpenUrl,
    NewWindow,
    GetSetupInfo,
    OpenExample,
    SetZoom,
    QuitApp,
    Log,

    // Query, Engine & Derived Views (Milestone M3)
    EvalQuery,
    RowCount,
    Schema,
    RunSqlArrow,
    GetTableName,
    GetRootNode,
    GetChildren,
    GetColumnStatsMap,
    GetColumnHistograms,
    RunSql,
    GetDataSources,
    RegisterDerivedView,
    GetDerivedView,
    ScanJsonSchema,
    ParseScanSample,
    ParseValidateBatch,
    CreateDerivedView,
    GetDistinctValues,
    FetchViewPage,
    FetchFullRow,
    OpenTableView,
    ForensicDecode,
    ForensicScanBatch,

    // Project Workspace CRUD Stubs (Milestone M4)
    ProjectGetWorkspace,
    ProjectGetFiles,
    ProjectAddFiles,
    ProjectAddFolder,
    ProjectDelete,
    ProjectRename,
    ProjectCreate,
    ProjectSetActive,
    ProjectReconcile,
    ProjectDeleteAll,
    ProjectGetCacheSize,
    ProjectPurgeCache,
    ProjectRemoveFile,
    ProjectMoveOrphanFiles,

    // Forensics & Ingestion Commands (Milestone M5)
    IngestFile,
    IngestBatch,
    IngestCancel,
    IngestVip,
    IngestPause,
    IngestResume,
    IngestGetQueue,

    // Engine Control Stubs
    EngineGetStatus,
    EngineDoRestart,

    /// Native Tauri plugin commands (or unhandled commands) bypassed to the plugin pipeline
    PluginPassthrough,
}

/// Classify an incoming IPC command string into a `CommandAction`.
/// Canonical Tauri plugin command strings (`plugin:*`) MUST NOT be matched here,
/// ensuring they resolve to `CommandAction::PluginPassthrough`.
pub fn route_command(cmd: &str) -> CommandAction {
    match cmd {
        // ================================================================
        // Core Toad System Commands
        // ================================================================
        "toad:init_main" | "initMain" | "init_main" => CommandAction::InitMain,
        "toad:get_config" | "getToadConfig" | "get_config" => CommandAction::GetConfig,
        "toad:get_startup_args" | "getStartupArgs" | "get_startup_args" => {
            CommandAction::GetStartupArgs
        }
        "toad:open_file_dialog" | "dialog:showOpenDialog" => CommandAction::OpenFileDialog,
        "toad:browse_export_path" | "dialog:showSaveDialog" | "browseExportPath" => {
            CommandAction::BrowseExportPath
        }
        "toad:export_file" | "pulex:export_file" | "exportFile" | "export_file" => {
            CommandAction::ExportFile
        }
        "toad:export_cancel" | "pulex:export_cancel" | "exportCancel" | "export_cancel" => {
            CommandAction::ExportCancel
        }
        "toad:reveal_in_folder"
        | "pulex:reveal_in_folder"
        | "revealInFolder"
        | "reveal_in_folder" => CommandAction::RevealInFolder,
        "toad:save_workspace" | "saveWorkspace" | "save_workspace" => CommandAction::SaveWorkspace,
        "toad:load_workspace_file" | "loadWorkspaceFile" | "load_workspace_file" => {
            CommandAction::LoadWorkspaceFile
        }
        "toad:stat_path" | "statPath" | "stat_path" => CommandAction::StatPath,
        "toad:write_clipboard" | "clipboard:writeText" => CommandAction::WriteClipboard,
        "toad:open_url" | "shell:openExternal" => CommandAction::OpenUrl,
        "toad:new_window" | "newWindowFromDSPath" | "new_window" => CommandAction::NewWindow,
        "toad:get_setup_info" | "getSetupInfo" | "get_setup_info" => CommandAction::GetSetupInfo,
        "toad:open_example" | "openExample" | "open_example" => CommandAction::OpenExample,
        "toad:set_zoom" | "pulex:set_zoom" | "setZoom" | "set_zoom" => CommandAction::SetZoom,
        "toad:quit_app" | "pulex:quit_app" | "quitApp" | "quit_app" => CommandAction::QuitApp,
        "toad:log" | "log" => CommandAction::Log,

        // ================================================================
        // Query & Engine Stubs (Milestone M3)
        // ================================================================
        "toad:eval_query"
        | "DataSourceConnection.evalQuery"
        | "evalQuery"
        | "toad:query"
        | "eval_query" => CommandAction::EvalQuery,

        "toad:row_count"
        | "DataSourceConnection.rowCount"
        | "rowCount"
        | "row_count" => CommandAction::RowCount,

        "toad:schema"
        | "toad:get_table_schema"
        | "pulex:get_table_schema"
        | "DataSourceConnection.getTableSchema"
        | "schema"
        | "getTableSchema"
        | "get_table_schema" => CommandAction::Schema,

        "toad:run_sql_arrow"
        | "DataSourceConnection.runSqlQueryArrow"
        | "run_sql_arrow" => CommandAction::RunSqlArrow,

        "toad:get_table_name"
        | "DataSourceConnection.getTableName"
        | "getTableName"
        | "get_table_name" => CommandAction::GetTableName,

        "toad:get_root_node"
        | "DataSourceConnection.getRootNode"
        | "getRootNode"
        | "get_root_node" => CommandAction::GetRootNode,

        "toad:get_children"
        | "DataSourceConnection.getChildren"
        | "getChildren"
        | "get_children" => CommandAction::GetChildren,

        "toad:get_column_stats_map"
        | "DataSourceConnection.getColumnStatsMap"
        | "getColumnStatsMap"
        | "get_column_stats_map" => CommandAction::GetColumnStatsMap,

        "pulex:get_column_histograms"
        | "get_column_histograms"
        | "getColumnHistograms" => CommandAction::GetColumnHistograms,

        "toad:run_sql"
        | "DataSourceConnection.runSqlQuery"
        | "runSqlQuery"
        | "run_sql" => CommandAction::RunSql,

        "toad:get_data_sources"
        | "getDataSources"
        | "get_data_sources" => CommandAction::GetDataSources,

        "view:register_derived"
        | "view:registerDerived"
        | "registerDerivedView"
        | "register_derived_view" => CommandAction::RegisterDerivedView,
        "view:get_derived"
        | "view:getDerived"
        | "getDerivedView"
        | "get_derived_view" => CommandAction::GetDerivedView,

        "pulex:scan_json_schema"
        | "scan_json_schema"
        | "scanJsonSchema" => CommandAction::ScanJsonSchema,

        "pulex:parse_scan_sample"
        | "parse_scan_sample"
        | "parseScanSample" => CommandAction::ParseScanSample,

        "pulex:parse_validate_batch"
        | "parse_validate_batch"
        | "parseValidateBatch" => CommandAction::ParseValidateBatch,

        "pulex:create_derived_view"
        | "create_derived_view"
        | "createDerivedView" => CommandAction::CreateDerivedView,

        "pulex:get_distinct_values"
        | "get_distinct_values"
        | "getDistinctValues" => CommandAction::GetDistinctValues,

        "pulex:fetch_view_page"
        | "fetch_view_page"
        | "fetchViewPage" => CommandAction::FetchViewPage,

        "pulex:fetch_full_row"
        | "fetch_full_row"
        | "fetchFullRow" => CommandAction::FetchFullRow,

        "pulex:open_table_view"
        | "open_table_view"
        | "openTableView" => CommandAction::OpenTableView,

        "pulex:forensic_decode"
        | "forensic_decode"
        | "forensicDecode" => CommandAction::ForensicDecode,

        "pulex:forensic_scan_batch"
        | "forensic_scan_batch"
        | "forensicScanBatch" => CommandAction::ForensicScanBatch,

        // ================================================================
        // Project Workspace CRUD Stubs (Milestone M4)
        // ================================================================
        "project:get_workspace" | "project:getWorkspace" | "get_workspace" => {
            CommandAction::ProjectGetWorkspace
        }
        "project:get_files" | "project:getFiles" | "get_files" => {
            CommandAction::ProjectGetFiles
        }
        "project:add_files" | "project:addFiles" | "add_files" => {
            CommandAction::ProjectAddFiles
        }
        "project:add_folder" | "project:addFolder" | "add_folder" => {
            CommandAction::ProjectAddFolder
        }
        "project:delete" | "delete_project" => CommandAction::ProjectDelete,
        "project:rename" | "rename_project" => CommandAction::ProjectRename,
        "project:create" | "create_project" => CommandAction::ProjectCreate,
        "project:set_active" | "project:setActive" | "set_active" => {
            CommandAction::ProjectSetActive
        }
        "project:reconcile" | "reconcile_project" => CommandAction::ProjectReconcile,
        "project:delete_all" | "project:deleteAll" | "delete_all" => {
            CommandAction::ProjectDeleteAll
        }
        "project:get_cache_size" | "project:getCacheSize" | "get_cache_size" => {
            CommandAction::ProjectGetCacheSize
        }
        "project:purge_cache" | "project:purgeCache" | "purge_cache" => {
            CommandAction::ProjectPurgeCache
        }
        "project:remove_file" | "project:removeFile" | "remove_file" => {
            CommandAction::ProjectRemoveFile
        }
        "project:move_orphan_files" | "project:moveOrphanFiles" | "move_orphan_files" => {
            CommandAction::ProjectMoveOrphanFiles
        }

        // ================================================================
        // Forensics & Ingestion Commands (Milestone M5)
        // ================================================================
        "toad:ingest_file" | "pulex:ingest_file" | "ingestFile" | "ingest_file" => {
            CommandAction::IngestFile
        }
        "toad:ingest_batch" | "pulex:ingest_batch" | "ingestBatch" | "ingest_batch" => {
            CommandAction::IngestBatch
        }
        "toad:ingest_cancel"
        | "pulex:ingest_cancel"
        | "cancelIngest"
        | "ingestCancel"
        | "ingest_cancel" => CommandAction::IngestCancel,
        "toad:ingest_vip"
        | "pulex:ingest_vip"
        | "prioritizeIngest"
        | "ingestVip"
        | "ingest_vip" => CommandAction::IngestVip,
        "toad:ingest_pause" | "pulex:ingest_pause" | "ingestPause" | "ingest_pause" => {
            CommandAction::IngestPause
        }
        "toad:ingest_resume" | "pulex:ingest_resume" | "ingestResume" | "ingest_resume" => {
            CommandAction::IngestResume
        }
        "toad:get_ingest_queue"
        | "pulex:get_ingest_queue"
        | "getIngestQueue"
        | "get_ingest_queue" => CommandAction::IngestGetQueue,

        // ================================================================
        // Engine Control Stubs
        // ================================================================
        "engine:get_status" | "engine:status" | "engine_status" => {
            CommandAction::EngineGetStatus
        }
        "engine:do_restart" | "engine:restart" | "engine_restart" => {
            CommandAction::EngineDoRestart
        }

        // Any other command (including canonical `plugin:*`) falls through
        _ => CommandAction::PluginPassthrough,
    }
}

/// Build the custom invoke handler closure for Tauri Builder
pub fn dispatch_invoke() -> impl Fn(Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    move |invoke: Invoke<tauri::Wry>| {
        let cmd = invoke.message.command().to_string();
        let webview = invoke.message.webview().clone();
        let app = webview.app_handle().clone();

        let payload: Value = match invoke.message.payload() {
            InvokeBody::Json(val) => val.clone(),
            InvokeBody::Raw(_) => Value::Null,
        };

        tracing::trace!(cmd = %cmd, payload = ?payload, "Tauri IPC Command Received");

        match route_command(cmd.as_str()) {
            CommandAction::PluginPassthrough => {
                tracing::debug!("Bypassing unintercepted/plugin command to Tauri plugin pipeline: {}", cmd);
                false
            }

            CommandAction::InitMain => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_init_main(app.clone(), &state).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetConfig => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_get_config(&state).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetStartupArgs => {
                invoke.resolver.resolve(system::handle_get_startup_args());
                true
            }

            CommandAction::OpenFileDialog => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_open_file_dialog(app.clone(), &state, Some(payload)).await
                    {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::BrowseExportPath => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_browse_export_path(app.clone(), &state, Some(payload))
                        .await
                    {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ExportFile => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_export_file_with_app(Some(&app), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ExportCancel => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_export_cancel_with_app(Some(&app), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::RevealInFolder => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match system::handle_reveal_in_folder(payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::SaveWorkspace => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_save_workspace(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::LoadWorkspaceFile => {
                let resolver = invoke.resolver;
                let file_path = payload
                    .get("filePath")
                    .or_else(|| payload.get("workspacePath"))
                    .or_else(|| payload.get("path"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match std::fs::read_to_string(&file_path) {
                    Ok(contents) => resolver.resolve(json!({
                        "success": true,
                        "filePath": file_path,
                        "contents": contents
                    })),
                    Err(e) => resolver.reject(format!("Failed to read workspace file '{}': {}", file_path, e)),
                }
                true
            }

            CommandAction::StatPath => {
                let resolver = invoke.resolver;
                if let Some(paths_arr) = payload.get("paths").and_then(|v| v.as_array()) {
                    let mut results = Vec::with_capacity(paths_arr.len());
                    for item in paths_arr {
                        if let Some(p_str) = item.as_str() {
                            let p = std::path::Path::new(p_str);
                            let meta = std::fs::metadata(p).ok();
                            results.push(json!({
                                "path": p_str,
                                "exists": meta.is_some(),
                                "isDirectory": meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
                                "isFile": meta.as_ref().map(|m| m.is_file()).unwrap_or(false),
                                "sizeBytes": meta.as_ref().map(|m| m.len()).unwrap_or(0)
                            }));
                        }
                    }
                    resolver.resolve(json!(results));
                } else {
                    let p_str = payload
                        .get("path")
                        .or_else(|| payload.get("filePath"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let p = std::path::Path::new(p_str);
                    let meta = std::fs::metadata(p).ok();
                    resolver.resolve(json!({
                        "path": p_str,
                        "exists": meta.is_some(),
                        "isDirectory": meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
                        "isFile": meta.as_ref().map(|m| m.is_file()).unwrap_or(false),
                        "sizeBytes": meta.as_ref().map(|m| m.len()).unwrap_or(0)
                    }));
                }
                true
            }

            CommandAction::Log => {
                let resolver = invoke.resolver;
                if let Some(entries) = payload.get("entries").and_then(|v| v.as_array()) {
                    for entry in entries {
                        let level = entry
                            .get("level")
                            .and_then(|v| v.as_str())
                            .unwrap_or("info");
                        let message = entry
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let details = entry.get("details");
                        match level.to_lowercase().as_str() {
                            "trace" => tracing::trace!(details = ?details, "[FRONTEND] {}", message),
                            "debug" => tracing::debug!(details = ?details, "[FRONTEND] {}", message),
                            "warn" => tracing::warn!(details = ?details, "[FRONTEND] {}", message),
                            "error" => tracing::error!(details = ?details, "[FRONTEND] {}", message),
                            _ => tracing::info!(details = ?details, "[FRONTEND] {}", message),
                        }
                    }
                } else {
                    let level = payload
                        .get("level")
                        .and_then(|v| v.as_str())
                        .unwrap_or("info");
                    let message = payload
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let details = payload.get("details");
                    match level.to_lowercase().as_str() {
                        "trace" => tracing::trace!(details = ?details, "[FRONTEND] {}", message),
                        "debug" => tracing::debug!(details = ?details, "[FRONTEND] {}", message),
                        "warn" => tracing::warn!(details = ?details, "[FRONTEND] {}", message),
                        "error" => tracing::error!(details = ?details, "[FRONTEND] {}", message),
                        _ => tracing::info!(details = ?details, "[FRONTEND] {}", message),
                    }
                }
                resolver.resolve(serde_json::json!({ "success": true }));
                true
            }

            CommandAction::WriteClipboard => {
                let text = payload
                    .get("text")
                    .and_then(|t| t.as_str())
                    .unwrap_or("")
                    .to_string();
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match system::handle_write_clipboard(app.clone(), text).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::OpenUrl => {
                let url = payload
                    .get("url")
                    .and_then(|u| u.as_str())
                    .unwrap_or("")
                    .to_string();
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match system::handle_open_url(app.clone(), url).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::NewWindow => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match system::handle_new_window(app.clone(), Some(payload)).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetSetupInfo => {
                invoke.resolver.resolve(json!({
                    "appName": "Pulex",
                    "version": env!("CARGO_PKG_VERSION"),
                    "engine": "tauri",
                    "platform": "win32"
                }));
                true
            }

            CommandAction::OpenExample => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match system::handle_open_example(&state).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::SetZoom => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match system::handle_set_zoom(webview, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::QuitApp => {
                invoke.resolver.resolve(json!({ "success": true }));
                system::handle_quit_app(&app);
                true
            }

            CommandAction::EvalQuery => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_eval_query(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::RowCount => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_row_count(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::Schema => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_schema(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::RunSqlArrow => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_run_sql_arrow(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetTableName => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_table_name(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetRootNode => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_root_node(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetChildren => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_children(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetColumnStatsMap => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_column_stats_map(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetColumnHistograms => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_column_histograms(state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::RunSql => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_run_sql(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetDataSources => {
                let resolver = invoke.resolver;
                resolver.resolve(serde_json::json!([
                    {
                        "providerName": "localfs",
                        "resourceId": "",
                        "displayName": "Local Filesystem"
                    },
                    {
                        "providerName": "duckdb",
                        "resourceId": "",
                        "displayName": "DuckDB"
                    }
                ]));
                true
            }

            CommandAction::RegisterDerivedView => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_register_derived_view(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetDerivedView => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_derived_view(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ScanJsonSchema => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_scan_json_schema(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ParseScanSample => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_parse_scan_sample(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ParseValidateBatch => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_parse_validate_batch(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::CreateDerivedView => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_create_derived_view(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::GetDistinctValues => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_get_distinct_values(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::FetchViewPage => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_fetch_view_page(app.clone(), &state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::FetchFullRow => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_fetch_full_row(state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::OpenTableView => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match query::handle_open_table_view(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ForensicDecode => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match query::handle_forensic_decode(payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ForensicScanBatch => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    match query::handle_forensic_scan_batch(payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectGetWorkspace => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_get_workspace(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectGetFiles => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_get_files(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectAddFiles => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_add_files(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectAddFolder => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_add_folder(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectDelete => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_delete_project(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectRename => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_rename_project(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectCreate => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_create_project(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectSetActive => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_set_active_project(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectReconcile => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_reconcile(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectDeleteAll => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_delete_all_projects(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectGetCacheSize => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_get_cache_size(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectPurgeCache => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_purge_cache(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectRemoveFile => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_remove_file(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::ProjectMoveOrphanFiles => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match workspace::handle_move_orphan_files(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestFile => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_ingest_file(&state, payload).await {
                        Ok(res) => {
                            ingest::emit_ingest_queue_snapshot(&app, &state).await;
                            resolver.resolve(res);
                        }
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestBatch => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_ingest_batch(&state, payload).await {
                        Ok(res) => {
                            ingest::emit_ingest_queue_snapshot(&app, &state).await;
                            resolver.resolve(res);
                        }
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestCancel => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_ingest_cancel(&state, payload).await {
                        Ok(res) => {
                            ingest::emit_ingest_queue_snapshot(&app, &state).await;
                            resolver.resolve(res);
                        }
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestVip => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_ingest_vip(&state, payload).await {
                        Ok(res) => {
                            ingest::emit_ingest_queue_snapshot(&app, &state).await;
                            resolver.resolve(res);
                        }
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestPause => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_ingest_pause(&state, payload).await {
                        Ok(res) => {
                            ingest::emit_ingest_queue_snapshot(&app, &state).await;
                            resolver.resolve(res);
                        }
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestResume => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_ingest_resume(&state, payload).await {
                        Ok(res) => {
                            ingest::emit_ingest_queue_snapshot(&app, &state).await;
                            resolver.resolve(res);
                        }
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::IngestGetQueue => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match ingest::handle_get_ingest_queue(&state, payload).await {
                        Ok(res) => resolver.resolve(res),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }

            CommandAction::EngineGetStatus => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    let pool = state.get_duckdb_pool().await;
                    resolver.resolve(json!({
                        "engine": "duckdb-1.2.2",
                        "status": "READY",
                        "activeConnections": pool.active_connections()
                    }));
                });
                true
            }

            CommandAction::EngineDoRestart => {
                let resolver = invoke.resolver;
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    let pool = state.get_duckdb_pool().await;
                    match pool.restart().await {
                        Ok(()) => resolver.resolve(json!({ "restarted": true, "engine": "duckdb-1.2.2" })),
                        Err(e) => resolver.reject(e),
                    }
                });
                true
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_route_command_phase3_and_legacy_aliases() {
        assert_eq!(route_command("pulex:scan_json_schema"), CommandAction::ScanJsonSchema);
        assert_eq!(route_command("scan_json_schema"), CommandAction::ScanJsonSchema);
        assert_eq!(route_command("scanJsonSchema"), CommandAction::ScanJsonSchema);

        assert_eq!(route_command("pulex:parse_scan_sample"), CommandAction::ParseScanSample);
        assert_eq!(route_command("parse_scan_sample"), CommandAction::ParseScanSample);
        assert_eq!(route_command("parseScanSample"), CommandAction::ParseScanSample);

        assert_eq!(route_command("pulex:parse_validate_batch"), CommandAction::ParseValidateBatch);
        assert_eq!(route_command("parse_validate_batch"), CommandAction::ParseValidateBatch);
        assert_eq!(route_command("parseValidateBatch"), CommandAction::ParseValidateBatch);

        assert_eq!(route_command("pulex:create_derived_view"), CommandAction::CreateDerivedView);
        assert_eq!(route_command("create_derived_view"), CommandAction::CreateDerivedView);
        assert_eq!(route_command("createDerivedView"), CommandAction::CreateDerivedView);

        assert_eq!(route_command("pulex:get_distinct_values"), CommandAction::GetDistinctValues);
        assert_eq!(route_command("get_distinct_values"), CommandAction::GetDistinctValues);
        assert_eq!(route_command("getDistinctValues"), CommandAction::GetDistinctValues);

        assert_eq!(route_command("pulex:fetch_view_page"), CommandAction::FetchViewPage);
        assert_eq!(route_command("fetch_view_page"), CommandAction::FetchViewPage);
        assert_eq!(route_command("fetchViewPage"), CommandAction::FetchViewPage);

        assert_eq!(
            route_command("pulex:get_column_histograms"),
            CommandAction::GetColumnHistograms
        );
        assert_eq!(
            route_command("get_column_histograms"),
            CommandAction::GetColumnHistograms
        );
        assert_eq!(
            route_command("getColumnHistograms"),
            CommandAction::GetColumnHistograms
        );

        assert_eq!(route_command("pulex:fetch_full_row"), CommandAction::FetchFullRow);
        assert_eq!(route_command("fetch_full_row"), CommandAction::FetchFullRow);
        assert_eq!(route_command("fetchFullRow"), CommandAction::FetchFullRow);

        assert_eq!(route_command("pulex:open_table_view"), CommandAction::OpenTableView);
        assert_eq!(route_command("open_table_view"), CommandAction::OpenTableView);
        assert_eq!(route_command("openTableView"), CommandAction::OpenTableView);

        assert_eq!(route_command("pulex:forensic_decode"), CommandAction::ForensicDecode);
        assert_eq!(route_command("forensic_decode"), CommandAction::ForensicDecode);
        assert_eq!(route_command("forensicDecode"), CommandAction::ForensicDecode);

        assert_eq!(
            route_command("pulex:forensic_scan_batch"),
            CommandAction::ForensicScanBatch
        );
        assert_eq!(route_command("forensic_scan_batch"), CommandAction::ForensicScanBatch);
        assert_eq!(route_command("forensicScanBatch"), CommandAction::ForensicScanBatch);

        // Preserve existing aliases
        assert_eq!(route_command("toad:eval_query"), CommandAction::EvalQuery);
        assert_eq!(route_command("DataSourceConnection.evalQuery"), CommandAction::EvalQuery);
        assert_eq!(route_command("view:register_derived"), CommandAction::RegisterDerivedView);
        assert_eq!(route_command("plugin:dialog|open"), CommandAction::PluginPassthrough);
    }

    #[test]
    fn test_route_command_settings_menu_zoom_quit_and_setup_info() {
        assert_eq!(route_command("toad:set_zoom"), CommandAction::SetZoom);
        assert_eq!(route_command("pulex:set_zoom"), CommandAction::SetZoom);
        assert_eq!(route_command("setZoom"), CommandAction::SetZoom);
        assert_eq!(route_command("set_zoom"), CommandAction::SetZoom);

        assert_eq!(route_command("toad:quit_app"), CommandAction::QuitApp);
        assert_eq!(route_command("pulex:quit_app"), CommandAction::QuitApp);
        assert_eq!(route_command("quitApp"), CommandAction::QuitApp);
        assert_eq!(route_command("quit_app"), CommandAction::QuitApp);

        assert_eq!(
            route_command("toad:get_setup_info"),
            CommandAction::GetSetupInfo
        );
    }

    #[test]
    fn test_route_command_ingest_pause_resume_and_aliases() {
        assert_eq!(route_command("toad:ingest_pause"), CommandAction::IngestPause);
        assert_eq!(route_command("pulex:ingest_pause"), CommandAction::IngestPause);
        assert_eq!(route_command("ingestPause"), CommandAction::IngestPause);
        assert_eq!(route_command("ingest_pause"), CommandAction::IngestPause);

        assert_eq!(route_command("toad:ingest_resume"), CommandAction::IngestResume);
        assert_eq!(route_command("pulex:ingest_resume"), CommandAction::IngestResume);
        assert_eq!(route_command("ingestResume"), CommandAction::IngestResume);
        assert_eq!(route_command("ingest_resume"), CommandAction::IngestResume);

        assert_eq!(route_command("toad:get_ingest_queue"), CommandAction::IngestGetQueue);
        assert_eq!(route_command("pulex:get_ingest_queue"), CommandAction::IngestGetQueue);
        assert_eq!(route_command("getIngestQueue"), CommandAction::IngestGetQueue);
        assert_eq!(route_command("get_ingest_queue"), CommandAction::IngestGetQueue);

        assert_eq!(route_command("toad:ingest_batch"), CommandAction::IngestBatch);
        assert_eq!(route_command("pulex:ingest_batch"), CommandAction::IngestBatch);
        assert_eq!(route_command("ingestBatch"), CommandAction::IngestBatch);
    }

    #[test]
    fn test_route_command_export_cancel_reveal_and_get_table_schema() {
        assert_eq!(route_command("toad:export_file"), CommandAction::ExportFile);
        assert_eq!(route_command("pulex:export_file"), CommandAction::ExportFile);

        assert_eq!(route_command("toad:export_cancel"), CommandAction::ExportCancel);
        assert_eq!(route_command("pulex:export_cancel"), CommandAction::ExportCancel);
        assert_eq!(route_command("exportCancel"), CommandAction::ExportCancel);
        assert_eq!(route_command("export_cancel"), CommandAction::ExportCancel);

        assert_eq!(
            route_command("toad:reveal_in_folder"),
            CommandAction::RevealInFolder
        );
        assert_eq!(
            route_command("pulex:reveal_in_folder"),
            CommandAction::RevealInFolder
        );
        assert_eq!(route_command("revealInFolder"), CommandAction::RevealInFolder);
        assert_eq!(route_command("reveal_in_folder"), CommandAction::RevealInFolder);

        assert_eq!(route_command("toad:get_table_schema"), CommandAction::Schema);
        assert_eq!(route_command("pulex:get_table_schema"), CommandAction::Schema);
    }
}
