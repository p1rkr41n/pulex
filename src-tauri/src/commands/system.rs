//! system.rs
//!
//! System & Environment Command Handlers for Pulex Desktop (Tauri v2)
//! - init_main: Reports environment readiness and setup metadata.
//! - get_config / save_config: Provides and updates AppConfigDTO matching config.ini.
//! - get_startup_args: Returns CLI launch arguments & working directory.
//! - open_file_dialog / browse_export_path: Native OS file & save pickers via `tauri-plugin-dialog`.
//! - export_file: Vectorized DuckDB `COPY (...) TO` exporter (CSV, Parquet, JSONL).
//! - save_workspace / load_workspace: `.pulex` / `.tad` JSON workspace snapshot persistence.
//! - write_clipboard: Writes text to system clipboard via `tauri-plugin-clipboard-manager`.
//! - open_url: Opens safe `http://` / `https://` URLs via `tauri-plugin-opener` (blocks arbitrary protocol RCE).
//! - new_window: Spawns an isolated secondary WebviewWindow via `WebviewWindowBuilder`.
//! - set_zoom: Clamps and applies webview zoom factor on the invoking window.
//! - quit_app: Cleanly terminates the Tauri application runtime.

use crate::engine::query_compiler::QueryExpCompiler;
use crate::ingest::scheduler::CancellationToken;
use crate::ledger::parquet_ledger::{current_time_ms, generate_project_id};
use crate::portable::ToadConfig;
use crate::state::{AppState, ExportCancelHandle};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Validate external URL scheme to strictly allow `http://` and `https://`
pub fn assert_safe_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        if trimmed.chars().any(|c| c.is_control()) {
            return Err("Rejected external URL containing control characters".to_string());
        }
        Ok(())
    } else {
        Err(format!(
            "Security policy blocked non-HTTP(S) external URL scheme: {}",
            trimmed
        ))
    }
}

/// Handle toad:init_main
pub async fn handle_init_main<R: Runtime>(
    _app: AppHandle<R>,
    state: &AppState,
) -> Result<Value, String> {
    let cfg = state.get_config().await;
    tracing::info!(
        "toad:init_main invoked - Pulex Core v{} ready",
        env!("CARGO_PKG_VERSION")
    );

    Ok(json!({
        "status": "ready",
        "product": "Pulex",
        "version": env!("CARGO_PKG_VERSION"),
        "portableDir": state.portable_dir.to_string_lossy(),
        "config": cfg,
    }))
}

/// Handle toad:get_config
pub async fn handle_get_config(state: &AppState) -> Result<ToadConfig, String> {
    Ok(state.get_config().await)
}

/// Handle toad:get_startup_args
pub fn handle_get_startup_args() -> Value {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    json!({
        "args": args,
        "cwd": cwd
    })
}

/// Handle toad:open_file_dialog / dialog:showOpenDialog
pub async fn handle_open_file_dialog<R: Runtime>(
    app: AppHandle<R>,
    state: &AppState,
    payload: Option<Value>,
) -> Result<Value, String> {
    let mut builder = app.dialog().file();

    if let Some(win) = app.get_webview_window("main") {
        builder = builder.set_parent(&win);
    }

    let cfg = state.get_config().await;
    let mut multiple = false;
    let mut directory = false;
    let mut has_explicit_dir = false;
    let mut has_explicit_filters = false;

    if let Some(p) = &payload {
        if let Some(title) = p.get("title").and_then(|v| v.as_str()) {
            builder = builder.set_title(title);
        }
        if let Some(dir) = p
            .get("defaultPath")
            .or_else(|| p.get("default_path"))
            .and_then(|v| v.as_str())
        {
            if !dir.trim().is_empty() && Path::new(dir).exists() {
                builder = builder.set_directory(dir);
                has_explicit_dir = true;
            }
        }
        if let Some(filters) = p.get("filters").and_then(|v| v.as_array()) {
            for f in filters {
                let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("Files");
                if let Some(exts) = f.get("extensions").and_then(|v| v.as_array()) {
                    let ext_strs: Vec<&str> = exts.iter().filter_map(|e| e.as_str()).collect();
                    if !ext_strs.is_empty() {
                        builder = builder.add_filter(name, &ext_strs);
                        has_explicit_filters = true;
                    }
                }
            }
        }
        multiple = p
            .get("multiple")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        directory = p
            .get("directory")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
    }

    if !directory && !has_explicit_filters {
        builder = builder
            .add_filter(
                "All Supported Data Files",
                &[
                    "csv", "tsv", "tab", "txt", "log", "parquet", "json", "jsonl", "ndjson",
                    "evtx", "gz", "sqlite", "sqlite3", "db", "duckdb", "pulex", "toad", "tad",
                ],
            )
            .add_filter("All Files", &["*"]);
    }

    if !has_explicit_dir
        && cfg.general.auto_restore_last_directory
        && !cfg.general.last_directory.is_empty()
        && Path::new(&cfg.general.last_directory).exists()
    {
        builder = builder.set_directory(&cfg.general.last_directory);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();

    if directory {
        if multiple {
            builder.pick_folders(move |res| {
                let _ = tx.send(res.map(|list| {
                    list.into_iter()
                        .filter_map(|fp| fp.into_path().ok().map(|p| p.to_string_lossy().to_string()))
                        .collect::<Vec<_>>()
                }));
            });
        } else {
            builder.pick_folder(move |res| {
                let _ = tx.send(res.map(|fp| {
                    fp.into_path()
                        .ok()
                        .map(|p| vec![p.to_string_lossy().to_string()])
                        .unwrap_or_default()
                }));
            });
        }
    } else if multiple {
        builder.pick_files(move |res| {
            let _ = tx.send(res.map(|list| {
                list.into_iter()
                    .filter_map(|fp| fp.into_path().ok().map(|p| p.to_string_lossy().to_string()))
                    .collect::<Vec<_>>()
            }));
        });
    } else {
        builder.pick_file(move |res| {
            let _ = tx.send(res.map(|fp| {
                fp.into_path()
                    .ok()
                    .map(|p| vec![p.to_string_lossy().to_string()])
                    .unwrap_or_default()
            }));
        });
    }

    match rx.await {
        Ok(Some(paths)) => {
            if let Some(first) = paths.first() {
                let p = Path::new(first);
                let dir_to_save = if p.is_dir() {
                    Some(p.to_string_lossy().to_string())
                } else {
                    p.parent().map(|par| par.to_string_lossy().to_string())
                };
                if let Some(last_dir) = dir_to_save {
                    let _ = state
                        .update_config(move |c| {
                            c.general.last_directory = last_dir;
                        })
                        .await;
                }
            }
            Ok(json!(paths))
        }
        Ok(None) => Ok(json!([])),
        Err(e) => Err(format!("Dialog execution channel error: {}", e)),
    }
}

/// Handle toad:browse_export_path / dialog:showSaveDialog
pub async fn handle_browse_export_path<R: Runtime>(
    app: AppHandle<R>,
    state: &AppState,
    payload: Option<Value>,
) -> Result<Value, String> {
    let mut builder = app.dialog().file();
    if let Some(win) = app.get_webview_window("main") {
        builder = builder.set_parent(&win);
    }

    let cfg = state.get_config().await;
    if !cfg.general.last_directory.is_empty() && Path::new(&cfg.general.last_directory).exists() {
        builder = builder.set_directory(&cfg.general.last_directory);
    }

    let mut has_explicit_filters = false;
    let mut preferred_format: Option<String> = None;

    if let Some(p) = &payload {
        if let Some(title) = p.get("title").and_then(|v| v.as_str()) {
            builder = builder.set_title(title);
        }
        if let Some(default_name) = p
            .get("defaultName")
            .or_else(|| p.get("defaultFileName"))
            .or_else(|| p.get("defaultPath"))
            .and_then(|v| v.as_str())
        {
            let fname = Path::new(default_name)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(default_name);
            builder = builder.set_file_name(fname);
        }
        preferred_format = p
            .get("exportFormat")
            .or_else(|| p.get("format"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_ascii_lowercase());
        if let Some(filters) = p.get("filters").and_then(|v| v.as_array()) {
            for f in filters {
                let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("Export");
                if let Some(exts) = f.get("extensions").and_then(|v| v.as_array()) {
                    let ext_strs: Vec<&str> = exts.iter().filter_map(|e| e.as_str()).collect();
                    if !ext_strs.is_empty() {
                        builder = builder.add_filter(name, &ext_strs);
                        has_explicit_filters = true;
                    }
                }
            }
        }
    }

    if !has_explicit_filters {
        match preferred_format.as_deref() {
            Some("parquet") => {
                builder = builder
                    .add_filter("Parquet", &["parquet"])
                    .add_filter("CSV", &["csv"])
                    .add_filter("JSON Lines", &["jsonl"]);
            }
            Some("jsonl") | Some("json") | Some("ndjson") => {
                builder = builder
                    .add_filter("JSON Lines", &["jsonl"])
                    .add_filter("CSV", &["csv"])
                    .add_filter("Parquet", &["parquet"]);
            }
            _ => {
                builder = builder
                    .add_filter("CSV", &["csv"])
                    .add_filter("Parquet", &["parquet"])
                    .add_filter("JSON Lines", &["jsonl"]);
            }
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.save_file(move |res| {
        let _ = tx.send(
            res.and_then(|fp| fp.into_path().ok())
                .map(|p| p.to_string_lossy().to_string()),
        );
    });

    match rx.await {
        Ok(Some(path_str)) => Ok(json!({ "filePath": path_str, "canceled": false })),
        Ok(None) => Ok(json!({ "filePath": Value::Null, "canceled": true })),
        Err(e) => Err(format!("Save dialog channel error: {}", e)),
    }
}

/// Structured camelCase payload emitted on `export:started`, `export:progress`,
/// `export:completed`, `export:failed`, and `export:cancelled`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportJobEventPayload {
    pub job_id: String,
    pub file_path: String,
    pub file_name: String,
    pub format: String,
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_written: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn sanitize_job_id_for_filename(job_id: &str) -> String {
    let cleaned: String = job_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "job".to_string()
    } else {
        cleaned
    }
}

fn emit_export_event<R: Runtime>(
    app: Option<&AppHandle<R>>,
    event_name: &str,
    payload: &ExportJobEventPayload,
) {
    if let Some(handle) = app {
        let _ = handle.emit(event_name, payload);
    }
}

struct InFlightExportGuard(Arc<AtomicBool>);

impl Drop for InFlightExportGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct ExportTickerGuard(Option<tokio::task::JoinHandle<()>>);

impl Drop for ExportTickerGuard {
    fn drop(&mut self) {
        if let Some(h) = self.0.take() {
            h.abort();
        }
    }
}

/// Remove any leftover `.pulex_export_*.tmp` scratch files directly inside `dir` (non-recursive).
pub fn cleanup_stray_export_tmp_files_in_dir(dir: &Path) -> usize {
    if !dir.exists() {
        return 0;
    }
    let mut removed = 0usize;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.contains(".pulex_export_") && name.ends_with(".tmp") {
                    if std::fs::remove_file(&path).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    removed
}

/// Remove any leftover `.pulex_export_*.tmp` scratch files in `dir` (and immediate subdirectories).
pub fn cleanup_stray_export_tmp_files(dir: &Path) -> usize {
    if !dir.exists() {
        return 0;
    }
    let mut removed = 0usize;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if let Ok(sub_entries) = std::fs::read_dir(&path) {
                    for sub in sub_entries.flatten() {
                        let sp = sub.path();
                        if sp.is_file() {
                            let name = sp.file_name().and_then(|n| n.to_str()).unwrap_or("");
                            if name.contains(".pulex_export_") && name.ends_with(".tmp") {
                                if std::fs::remove_file(&sp).is_ok() {
                                    removed += 1;
                                }
                            }
                        }
                    }
                }
            } else if path.is_file() {
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.contains(".pulex_export_") && name.ends_with(".tmp") {
                    if std::fs::remove_file(&path).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    removed
}

/// Strip Windows extended-length UNC prefix (`\\?\` or `\\?\UNC\`) from canonicalized paths
/// so native OS utilities like `explorer.exe` accept them cleanly.
pub fn strip_unc_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(target_os = "windows")]
    {
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{}", rest);
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    raw.into_owned()
}

/// Validate that `raw_path` is non-empty and exists on disk, then canonicalize it and strip any
/// Windows extended-length UNC prefix.
pub fn validate_and_canonicalize_reveal_path(raw_path: &str) -> Result<String, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Missing filePath in reveal_in_folder".to_string());
    }
    let candidate = Path::new(trimmed);
    if !candidate.exists() {
        return Err(format!("Cannot reveal missing path: {}", trimmed));
    }
    let canonical = std::fs::canonicalize(candidate)
        .map_err(|e| format!("Failed to canonicalize path '{}': {}", trimmed, e))?;
    Ok(strip_unc_prefix(&canonical))
}

/// Handle toad:export_file (exports current table or QueryExp to CSV, Parquet, or JSONL via DuckDB COPY)
/// using atomic `.tmp` staging, cooperative cancellation, and real-time `export:*` events.
pub async fn handle_export_file(state: &AppState, payload: Value) -> Result<Value, String> {
    handle_export_file_with_app::<tauri::Wry>(None, state, payload).await
}

/// AppHandle-aware `toad:export_file` handler emitting real-time `export:*` lifecycle events.
pub async fn handle_export_file_with_app<R: Runtime>(
    app: Option<&AppHandle<R>>,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let target_path_str = payload
        .get("exportPath")
        .or_else(|| payload.get("filePath"))
        .or_else(|| payload.get("targetPath"))
        .or_else(|| payload.get("path"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing filePath/exportPath in toad:export_file".to_string())?
        .to_string();

    let job_id = payload
        .get("jobId")
        .or_else(|| payload.get("job_id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("exp_{}", generate_project_id()));

    let format_str = payload
        .get("exportFormat")
        .or_else(|| payload.get("format"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .unwrap_or_else(|| {
            Path::new(&target_path_str)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("csv")
                .to_lowercase()
        });

    let target_path = PathBuf::from(&target_path_str);
    let file_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(&target_path_str)
        .to_string();

    let tmp_path_str = format!(
        "{}.pulex_export_{}_{}.tmp",
        target_path_str,
        std::process::id(),
        sanitize_job_id_for_filename(&job_id)
    );
    let tmp_path = PathBuf::from(&tmp_path_str);

    let source_sql = if let Some(vr_val) = payload.get("viewRequest").filter(|v| !v.is_null()) {
        let vr: crate::engine::view_planner::FetchViewPageRequest =
            serde_json::from_value(vr_val.clone())
                .map_err(|e| format!("Invalid viewRequest in toad:export_file: {}", e))?;
        crate::engine::view_planner::compile_export_sql_from_view_request(state, vr).await?
    } else if let Some(qval) = payload.get("queryExp").or_else(|| payload.get("query")) {
        let qrep = QueryExpCompiler::parse_query_exp(qval)?;
        let schema_cols = crate::commands::query::resolve_query_schema_col_types(&state, &qrep).await;
        QueryExpCompiler::compile_with_schema(&qrep, schema_cols.as_ref(), None, None)?
    } else if let Some(sql) = payload.get("sql").and_then(|v| v.as_str()) {
        sql.trim().trim_end_matches(';').to_string()
    } else if let Some(tbl) = payload.get("tableName").and_then(|v| v.as_str()) {
        format!("SELECT * FROM \"{}\"", tbl.replace('"', "\"\""))
    } else {
        "SELECT * FROM \"main_table\"".to_string()
    };

    if let Some(parent) = target_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let safe_tmp_dst = tmp_path_str.replace('\\', "/").replace('\'', "''");
    let parquet_compression = payload
        .get("parquetExportOptions")
        .and_then(|o| o.get("compression"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_uppercase())
        .and_then(|c| match c.as_str() {
            "SNAPPY" | "ZSTD" | "GZIP" | "UNCOMPRESSED" => Some(c),
            _ => None,
        })
        .unwrap_or_else(|| "SNAPPY".to_string());

    let copy_opts = match format_str.as_str() {
        "parquet" => format!("(FORMAT PARQUET, COMPRESSION {})", parquet_compression),
        "json" | "jsonl" | "ndjson" => "(FORMAT JSON)".to_string(),
        "tsv" => "(FORMAT CSV, HEADER true, DELIMITER '\\t')".to_string(),
        _ => "(FORMAT CSV, HEADER true)".to_string(),
    };

    let copy_sql = format!("COPY ({}) TO '{}' {};", source_sql, safe_tmp_dst, copy_opts);
    let timeout_ms = payload
        .get("timeoutMs")
        .or_else(|| payload.get("timeout_ms"))
        .and_then(|v| v.as_u64())
        .filter(|&t| t > 0)
        .unwrap_or(600_000);

    let pool = state.get_duckdb_pool().await;
    let cancel_token = CancellationToken::new();
    let in_flight = Arc::new(AtomicBool::new(false));
    let event_emitted = Arc::new(AtomicBool::new(false));
    let started_at = std::time::Instant::now();
    let started_at_ms = current_time_ms().max(0) as u64;

    let cancel_handle = ExportCancelHandle {
        job_id: job_id.clone(),
        token: cancel_token.clone(),
        interrupt: pool.ui_interrupt_handle(),
        in_flight: in_flight.clone(),
        event_emitted: event_emitted.clone(),
        tmp_path: tmp_path.clone(),
        target_path: target_path.clone(),
        file_name: file_name.clone(),
        format: format_str.clone(),
        started_at_ms,
    };
    state.register_export_handle(cancel_handle).await;

    emit_export_event(
        app,
        "export:started",
        &ExportJobEventPayload {
            job_id: job_id.clone(),
            file_path: target_path_str.clone(),
            file_name: file_name.clone(),
            format: format_str.clone(),
            stage: "started".to_string(),
            percent: Some(0),
            bytes_written: Some(0),
            elapsed_ms: Some(0),
            error: None,
        },
    );

    let ticker_guard = if let Some(app_handle) = app.cloned() {
        let tk_token = cancel_token.clone();
        let tk_tmp = tmp_path.clone();
        let tk_job_id = job_id.clone();
        let tk_target = target_path_str.clone();
        let tk_fname = file_name.clone();
        let tk_fmt = format_str.clone();
        let tk_started = started_at;
        ExportTickerGuard(Some(tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                if tk_token.is_cancelled() {
                    break;
                }
                let bytes = std::fs::metadata(&tk_tmp).map(|m| m.len()).unwrap_or(0);
                let elapsed = tk_started.elapsed().as_millis() as u64;
                let _ = app_handle.emit(
                    "export:progress",
                    &ExportJobEventPayload {
                        job_id: tk_job_id.clone(),
                        file_path: tk_target.clone(),
                        file_name: tk_fname.clone(),
                        format: tk_fmt.clone(),
                        stage: "writing".to_string(),
                        percent: None,
                        bytes_written: Some(bytes),
                        elapsed_ms: Some(elapsed),
                        error: None,
                    },
                );
            }
        })))
    } else {
        ExportTickerGuard(None)
    };

    let exec_in_flight = in_flight.clone();
    let exec_res = pool
        .eval_ui_conn_cancellable_with_token(timeout_ms, cancel_token.clone(), move |con| {
            exec_in_flight.store(true, Ordering::SeqCst);
            let _guard = InFlightExportGuard(exec_in_flight);
            crate::engine::duckdb_pool::execute_batch_ffi(con, &copy_sql)
        })
        .await;

    drop(ticker_guard);
    state.unregister_export_handle(&job_id).await;
    let elapsed_ms = started_at.elapsed().as_millis() as u64;

    if let Err(e) = exec_res {
        let _ = std::fs::remove_file(&tmp_path);
        if cancel_token.is_cancelled() {
            if !event_emitted.swap(true, Ordering::SeqCst) {
                emit_export_event(
                    app,
                    "export:cancelled",
                    &ExportJobEventPayload {
                        job_id: job_id.clone(),
                        file_path: target_path_str.clone(),
                        file_name,
                        format: format_str,
                        stage: "cancelled".to_string(),
                        percent: None,
                        bytes_written: None,
                        elapsed_ms: Some(elapsed_ms),
                        error: None,
                    },
                );
            }
            return Err("Export cancelled by user.".to_string());
        }
        if !event_emitted.swap(true, Ordering::SeqCst) {
            emit_export_event(
                app,
                "export:failed",
                &ExportJobEventPayload {
                    job_id: job_id.clone(),
                    file_path: target_path_str.clone(),
                    file_name,
                    format: format_str,
                    stage: "failed".to_string(),
                    percent: None,
                    bytes_written: None,
                    elapsed_ms: Some(elapsed_ms),
                    error: Some(e.clone()),
                },
            );
        }
        return Err(e);
    }

    if cancel_token.is_cancelled() {
        let _ = std::fs::remove_file(&tmp_path);
        if !event_emitted.swap(true, Ordering::SeqCst) {
            emit_export_event(
                app,
                "export:cancelled",
                &ExportJobEventPayload {
                    job_id: job_id.clone(),
                    file_path: target_path_str.clone(),
                    file_name,
                    format: format_str,
                    stage: "cancelled".to_string(),
                    percent: None,
                    bytes_written: None,
                    elapsed_ms: Some(elapsed_ms),
                    error: None,
                },
            );
        }
        return Err("Export cancelled by user.".to_string());
    }

    if let Err(rename_err) = std::fs::rename(&tmp_path, &target_path) {
        let _ = std::fs::remove_file(&tmp_path);
        let msg = format!("Failed to finalize export file: {}", rename_err);
        if !event_emitted.swap(true, Ordering::SeqCst) {
            emit_export_event(
                app,
                "export:failed",
                &ExportJobEventPayload {
                    job_id: job_id.clone(),
                    file_path: target_path_str.clone(),
                    file_name,
                    format: format_str,
                    stage: "failed".to_string(),
                    percent: None,
                    bytes_written: None,
                    elapsed_ms: Some(elapsed_ms),
                    error: Some(msg.clone()),
                },
            );
        }
        return Err(msg);
    }

    let bytes = std::fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0);
    if !event_emitted.swap(true, Ordering::SeqCst) {
        emit_export_event(
            app,
            "export:completed",
            &ExportJobEventPayload {
                job_id: job_id.clone(),
                file_path: target_path_str.clone(),
                file_name,
                format: format_str.clone(),
                stage: "completed".to_string(),
                percent: Some(100),
                bytes_written: Some(bytes),
                elapsed_ms: Some(elapsed_ms),
                error: None,
            },
        );
    }

    Ok(json!({
        "success": true,
        "jobId": job_id,
        "filePath": target_path_str,
        "bytesWritten": bytes,
        "format": format_str
    }))
}

/// Handle toad:export_cancel / pulex:export_cancel (without AppHandle, suitable for headless tests).
pub async fn handle_export_cancel(state: &AppState, payload: Value) -> Result<Value, String> {
    handle_export_cancel_with_app::<tauri::Wry>(None, state, payload).await
}

/// Handle toad:export_cancel / pulex:export_cancel: cancels matching `jobId`, or all active jobs if omitted.
pub async fn handle_export_cancel_with_app<R: Runtime>(
    app: Option<&AppHandle<R>>,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let target_job_id = payload
        .get("jobId")
        .or_else(|| payload.get("job_id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let handles = state.get_matching_export_handles(target_job_id).await;
    let mut cancelled_job_ids = Vec::with_capacity(handles.len());
    let now_ms = current_time_ms().max(0) as u64;

    for handle in handles {
        handle.cancel();
        let _ = std::fs::remove_file(&handle.tmp_path);
        if !handle.event_emitted.swap(true, Ordering::SeqCst) {
            emit_export_event(
                app,
                "export:cancelled",
                &ExportJobEventPayload {
                    job_id: handle.job_id.clone(),
                    file_path: handle.target_path.to_string_lossy().to_string(),
                    file_name: handle.file_name.clone(),
                    format: handle.format.clone(),
                    stage: "cancelled".to_string(),
                    percent: None,
                    bytes_written: None,
                    elapsed_ms: Some(now_ms.saturating_sub(handle.started_at_ms)),
                    error: None,
                },
            );
        }
        cancelled_job_ids.push(handle.job_id);
    }

    Ok(json!({
        "cancelled": !cancelled_job_ids.is_empty(),
        "cancelledJobIds": cancelled_job_ids
    }))
}

/// Handle toad:reveal_in_folder / pulex:reveal_in_folder: validates & canonicalizes the target
/// path, then invokes the native OS file manager directly without shell interpolation.
pub async fn handle_reveal_in_folder(payload: Value) -> Result<Value, String> {
    let raw_path = payload
        .get("filePath")
        .or_else(|| payload.get("path"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let canonical_str = validate_and_canonicalize_reveal_path(raw_path)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if canonical_str.contains('"') || canonical_str.chars().any(|c| c.is_control()) {
            return Err("Rejected path containing invalid characters".to_string());
        }
        const SELECT_FLAG: &str = "/select,";
        let mut cmd = std::process::Command::new("explorer");
        cmd.raw_arg(format!("{}\"{}\"", SELECT_FLAG, canonical_str));
        cmd.spawn()
            .map_err(|e| format!("Failed to open Windows Explorer: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&canonical_str)
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let canonical_path = Path::new(&canonical_str);
        let dir_to_open = if canonical_path.is_dir() {
            canonical_path
        } else {
            canonical_path.parent().unwrap_or(canonical_path)
        };
        std::process::Command::new("xdg-open")
            .arg(dir_to_open)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {}", e))?;
    }

    Ok(json!({
        "revealed": true,
        "filePath": canonical_str
    }))
}

/// Handle toad:save_workspace (writes Toad-v2-compatible `.pulex` / `.toad` / `.tad` workspace JSON to disk)
pub async fn handle_save_workspace<R: Runtime>(
    app: AppHandle<R>,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let explicit_path = payload
        .get("filePath")
        .or_else(|| payload.get("path"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string());

    let target_path = match explicit_path {
        Some(p) => p,
        None => {
            let mut builder = app.dialog().file();
            if let Some(win) = app
                .webview_windows()
                .into_values()
                .find(|w| w.is_focused().unwrap_or(false))
                .or_else(|| app.get_webview_window("main"))
            {
                builder = builder.set_parent(&win);
            }
            let cfg = state.get_config().await;
            if !cfg.general.last_directory.is_empty()
                && Path::new(&cfg.general.last_directory).exists()
            {
                builder = builder.set_directory(&cfg.general.last_directory);
            }
            let default_name = payload
                .get("defaultFileName")
                .or_else(|| payload.get("defaultName"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("workspace.pulex");
            builder = builder
                .set_title("Save Pulex Workspace")
                .set_file_name(default_name)
                .add_filter("Pulex/Toad Workspace", &["pulex", "toad", "tad"])
                .add_filter("All Files", &["*"]);

            let (tx, rx) = tokio::sync::oneshot::channel();
            builder.save_file(move |res| {
                let _ = tx.send(
                    res.and_then(|fp| fp.into_path().ok())
                        .map(|p| p.to_string_lossy().to_string()),
                );
            });

            match rx.await {
                Ok(Some(chosen)) => chosen,
                Ok(None) => {
                    return Ok(json!({
                        "canceled": true,
                        "filePath": Value::Null
                    }));
                }
                Err(e) => return Err(format!("Save workspace dialog channel error: {}", e)),
            }
        }
    };

    let effective = payload.get("workspaceData").unwrap_or(&payload);
    let contents = if let Some(c) = effective.get("contents") {
        c.clone()
    } else if effective.get("dsPath").is_some() || effective.get("viewParams").is_some() {
        json!({
            "dsPath": effective.get("dsPath").cloned().unwrap_or(Value::Null),
            "viewParams": effective.get("viewParams").cloned().unwrap_or(Value::Null),
        })
    } else {
        effective
            .get("workspace")
            .or_else(|| effective.get("viewState"))
            .cloned()
            .unwrap_or_else(|| effective.clone())
    };

    if let Some(parent) = Path::new(&target_path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let doc = if let Some(s) = contents.as_str() {
        s.to_string()
    } else {
        let (active_pid, projects) = {
            let ledger = state.parquet_ledger.read().await;
            ledger.get_workspace().await
        };
        let enriched = json!({
            "tadFileFormatVersion": 2,
            "application": "Pulex",
            "version": env!("CARGO_PKG_VERSION"),
            "savedAtMs": crate::ledger::parquet_ledger::current_time_ms(),
            "contents": contents,
            "activeProjectId": active_pid,
            "projects": projects,
        });
        serde_json::to_string_pretty(&enriched).map_err(|e| e.to_string())?
    };

    std::fs::write(&target_path, doc.as_bytes())
        .map_err(|e| format!("Save workspace error: {}", e))?;

    if let Some(parent_str) = Path::new(&target_path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
    {
        let _ = state
            .update_config(move |c| {
                c.general.last_directory = parent_str;
            })
            .await;
    }

    Ok(json!({
        "canceled": false,
        "success": true,
        "filePath": target_path
    }))
}

/// Handle toad:open_example (generates a built-in sample forensic dataset in temp_dir and returns its path)
pub async fn handle_open_example(state: &AppState) -> Result<Value, String> {
    let sample_dir = state.portable_dir.join("examples");
    std::fs::create_dir_all(&sample_dir).map_err(|e| e.to_string())?;
    let sample_file = sample_dir.join("pulex_forensics_sample.csv");
    if !sample_file.exists() {
        let sample_csv = concat!(
            "TimeCreated,EventID,Level,Provider,Computer,UserId,ProcessName,CommandLine\n",
            "2026-11-16T08:00:01.120Z,4624,Information,Microsoft-Windows-Security-Auditing,DC01.secops.local,S-1-5-18,lsass.exe,C:\\Windows\\System32\\lsass.exe\n",
            "2026-11-16T08:01:14.450Z,4688,Information,Microsoft-Windows-Security-Auditing,WS-ANALYST01,S-1-5-21-1001,powershell.exe,powershell.exe -NoProfile -ExecutionPolicy Bypass\n",
            "2026-11-16T08:02:39.890Z,7045,Warning,Service Control Manager,DC01.secops.local,S-1-5-18,services.exe,C:\\ProgramData\\updater\\svc_helper.exe --service\n",
            "2026-11-16T08:04:02.005Z,4625,Error,Microsoft-Windows-Security-Auditing,VPN-GW01,S-1-0-0,svchost.exe,Failed logon from 198.51.100.42\n",
            "2026-11-16T08:05:55.310Z,1102,Critical,Microsoft-Windows-Eventlog,WS-ANALYST01,S-1-5-21-1001,wevtutil.exe,wevtutil cl Security\n"
        );
        std::fs::write(&sample_file, sample_csv).map_err(|e| e.to_string())?;
    }
    let path_str = sample_file.to_string_lossy().to_string();
    Ok(json!({
        "success": true,
        "filePath": path_str,
        "path": path_str
    }))
}

/// Handle toad:write_clipboard / clipboard:writeText
pub async fn handle_write_clipboard<R: Runtime>(
    app: AppHandle<R>,
    text: String,
) -> Result<Value, String> {
    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("Clipboard error: {}", e))?;
    Ok(json!({ "success": true }))
}

/// Handle toad:open_url / shell:openExternal (strictly HTTP/HTTPS allowlisted)
pub async fn handle_open_url<R: Runtime>(
    app: AppHandle<R>,
    url: String,
) -> Result<Value, String> {
    assert_safe_external_url(&url)?;
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("Opener error: {}", e))?;
    Ok(json!({ "success": true }))
}

/// Extract a file/resource path string from either a plain string payload,
/// `{ dsPath: "..." }`, `{ filePath: "..." }`, `{ path: "..." }`, or an object-shaped
/// Toad `DataSourcePath` (`{ dsPath: { sourceId: { resourceId: "..." }, path: [...] } }`
/// or `{ sourceId: { resourceId: "..." } }`).
pub fn extract_ds_path_str(payload: Option<&Value>) -> Option<String> {
    let p = payload?;
    if let Some(s) = p.as_str() {
        let trimmed = s.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }

    if let Some(ds) = p.get("dsPath") {
        if let Some(s) = ds.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        } else if let Some(res_id) = ds
            .get("sourceId")
            .and_then(|sid| sid.get("resourceId"))
            .and_then(|v| v.as_str())
        {
            let trimmed = res_id.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    if let Some(res_id) = p
        .get("sourceId")
        .and_then(|sid| sid.get("resourceId"))
        .and_then(|v| v.as_str())
    {
        let trimmed = res_id.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    p.get("filePath")
        .or_else(|| p.get("path"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

/// Handle toad:new_window — spawns a real secondary Tauri WebviewWindow
pub async fn handle_new_window<R: Runtime>(
    app: AppHandle<R>,
    payload: Option<Value>,
) -> Result<Value, String> {
    let ds_path = extract_ds_path_str(payload.as_ref());

    let win_label = format!("pulex_{}", generate_project_id());
    let url_target = if let Some(ref p) = ds_path {
        let encoded: String = p
            .bytes()
            .flat_map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    vec![b as char]
                }
                _ => format!("%{:02X}", b).chars().collect(),
            })
            .collect();
        format!("index.html?openFile={}", encoded)
    } else {
        "index.html".to_string()
    };

    let title = match &ds_path {
        Some(p) => {
            let fname = Path::new(p)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(p);
            format!("{} - Pulex", fname)
        }
        None => "Pulex".to_string(),
    };

    let existing_count = app.webview_windows().len().max(1);
    let cascade_offset = ((existing_count % 10) as f64) * 30.0;

    let mut win_builder =
        WebviewWindowBuilder::new(&app, &win_label, WebviewUrl::App(url_target.into()))
            .title(&title)
            .inner_size(1280.0, 980.0)
            .min_inner_size(960.0, 600.0);

    if let Some(base_win) = app.get_webview_window("main") {
        if let (Ok(pos), Ok(scale)) = (base_win.outer_position(), base_win.scale_factor()) {
            let logical_x = (pos.x as f64 / scale) + cascade_offset;
            let logical_y = (pos.y as f64 / scale) + cascade_offset;
            win_builder = win_builder.position(logical_x, logical_y);
        }
    } else {
        win_builder = win_builder.position(100.0 + cascade_offset, 80.0 + cascade_offset);
    }

    win_builder
        .build()
        .map_err(|e| format!("Failed to create new Pulex window: {}", e))?;

    Ok(json!({
        "success": true,
        "windowLabel": win_label,
        "dsPath": ds_path
    }))
}

/// Clamp and round a webview zoom factor to `[0.5, 2.5]` with 1-decimal precision.
/// Non-finite inputs (`NaN`, `Infinity`, `-Infinity`) fall back to `1.0`.
pub fn clamp_zoom_factor(factor: f64) -> f64 {
    if !factor.is_finite() {
        return 1.0;
    }
    (factor.clamp(0.5, 2.5) * 10.0).round() / 10.0
}

/// Extract and clamp the requested zoom factor from a `toad:set_zoom` JSON payload.
pub fn parse_zoom_factor_payload(payload: &Value) -> f64 {
    let raw = payload
        .get("factor")
        .or_else(|| payload.get("zoom"))
        .or_else(|| payload.get("scaleFactor"))
        .and_then(|v| v.as_f64())
        .unwrap_or(1.0);
    clamp_zoom_factor(raw)
}

/// Handle toad:set_zoom / pulex:set_zoom — applies zoom specifically to the invoking webview
pub async fn handle_set_zoom<R: Runtime>(
    webview: tauri::Webview<R>,
    payload: Value,
) -> Result<Value, String> {
    let clamped = parse_zoom_factor_payload(&payload);
    webview
        .set_zoom(clamped)
        .map_err(|e| format!("Failed to set webview zoom: {}", e))?;
    let percent = (clamped * 100.0).round() as u32;
    Ok(json!({
        "zoom": clamped,
        "percent": percent
    }))
}

/// Handle toad:quit_app / pulex:quit_app — cleanly exits the application
pub fn handle_quit_app<R: Runtime>(app: &AppHandle<R>) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_config_handler() {
        let temp_dir = std::env::temp_dir().join("pulex_test_sys");
        let _ = std::fs::create_dir_all(&temp_dir);
        let cfg = ToadConfig::default();
        let state = AppState::new(temp_dir.clone(), cfg);

        let res = handle_get_config(&state).await.unwrap();
        assert_eq!(res.general.viewer, "pulex");
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_url_scheme_guard_blocks_dangerous_schemes() {
        assert!(assert_safe_external_url("https://github.com/morluto/rea").is_ok());
        assert!(assert_safe_external_url("http://localhost:8080/docs").is_ok());
        assert!(assert_safe_external_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(assert_safe_external_url("ms-msdt:/id PCWDiagnostic").is_err());
        assert!(assert_safe_external_url("javascript:alert(1)").is_err());
        assert!(assert_safe_external_url("\\\\attacker.local\\share\\payload.exe").is_err());
    }

    #[tokio::test]
    async fn test_export_file_accepts_export_path_and_format() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_export_{}",
            generate_project_id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);
        let state = AppState::new(temp_dir.clone(), ToadConfig::default());

        let csv_path = temp_dir.join("out.csv");
        let csv_res = handle_export_file(
            &state,
            json!({
                "exportPath": csv_path.to_string_lossy(),
                "exportFormat": "csv",
                "sql": "SELECT 42 AS id, 'alice' AS analyst"
            }),
        )
        .await
        .expect("CSV export via exportPath/exportFormat should succeed");
        assert_eq!(csv_res["success"], true);
        assert_eq!(csv_res["format"], "csv");
        let csv_text = std::fs::read_to_string(&csv_path).unwrap();
        assert!(csv_text.contains("alice"));

        let pq_path = temp_dir.join("out.parquet");
        let pq_res = handle_export_file(
            &state,
            json!({
                "exportPath": pq_path.to_string_lossy(),
                "exportFormat": "parquet",
                "sql": "SELECT 42 AS id, 'alice' AS analyst",
                "parquetExportOptions": { "compression": "ZSTD" }
            }),
        )
        .await
        .expect("Parquet export with ZSTD compression should succeed");
        assert_eq!(pq_res["success"], true);
        assert_eq!(pq_res["format"], "parquet");
        assert!(pq_res["bytesWritten"].as_u64().unwrap_or(0) > 0);
        assert!(pq_path.exists());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_open_example_returns_both_filepath_and_path() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_example_{}",
            generate_project_id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);
        let state = AppState::new(temp_dir.clone(), ToadConfig::default());

        let res = handle_open_example(&state).await.unwrap();
        assert_eq!(res["success"], true);
        let fp = res["filePath"].as_str().expect("filePath key must exist");
        let p = res["path"].as_str().expect("path key must exist");
        assert_eq!(fp, p);
        assert!(Path::new(fp).exists());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_extract_ds_path_str_handles_strings_and_object_dspath() {
        assert_eq!(extract_ds_path_str(None), None);

        let plain = json!("C:\\data\\logs.csv");
        assert_eq!(
            extract_ds_path_str(Some(&plain)).as_deref(),
            Some("C:\\data\\logs.csv")
        );

        let wrapped_str = json!({ "dsPath": "D:\\events.parquet" });
        assert_eq!(
            extract_ds_path_str(Some(&wrapped_str)).as_deref(),
            Some("D:\\events.parquet")
        );

        let object_ds = json!({
            "dsPath": {
                "sourceId": {
                    "providerName": "localfs",
                    "resourceId": "D:\\cases\\case01\\security.evtx"
                },
                "path": ["security.evtx"]
            }
        });
        assert_eq!(
            extract_ds_path_str(Some(&object_ds)).as_deref(),
            Some("D:\\cases\\case01\\security.evtx")
        );

        let direct_object = json!({
            "sourceId": {
                "providerName": "localfs",
                "resourceId": "E:\\forensics\\timeline.ndjson"
            },
            "path": ["timeline.ndjson"]
        });
        assert_eq!(
            extract_ds_path_str(Some(&direct_object)).as_deref(),
            Some("E:\\forensics\\timeline.ndjson")
        );

        let legacy = json!({ "filePath": "F:\\export.jsonl" });
        assert_eq!(
            extract_ds_path_str(Some(&legacy)).as_deref(),
            Some("F:\\export.jsonl")
        );
    }

    #[test]
    fn test_clamp_zoom_factor_bounds_rounding_and_non_finite() {
        assert_eq!(clamp_zoom_factor(1.0), 1.0);
        assert_eq!(clamp_zoom_factor(0.5), 0.5);
        assert_eq!(clamp_zoom_factor(2.5), 2.5);
        assert_eq!(clamp_zoom_factor(0.1), 0.5);
        assert_eq!(clamp_zoom_factor(-3.0), 0.5);
        assert_eq!(clamp_zoom_factor(3.9), 2.5);
        assert_eq!(clamp_zoom_factor(1.14), 1.1);
        assert_eq!(clamp_zoom_factor(1.16), 1.2);
        assert_eq!(clamp_zoom_factor(f64::NAN), 1.0);
        assert_eq!(clamp_zoom_factor(f64::INFINITY), 1.0);
        assert_eq!(clamp_zoom_factor(f64::NEG_INFINITY), 1.0);
    }

    #[test]
    fn test_parse_zoom_factor_payload_variants_and_fallbacks() {
        assert_eq!(parse_zoom_factor_payload(&json!({ "factor": 1.3 })), 1.3);
        assert_eq!(parse_zoom_factor_payload(&json!({ "zoom": 0.8 })), 0.8);
        assert_eq!(
            parse_zoom_factor_payload(&json!({ "scaleFactor": 1.24 })),
            1.2
        );
        assert_eq!(parse_zoom_factor_payload(&json!({ "factor": 5.0 })), 2.5);
        assert_eq!(parse_zoom_factor_payload(&json!({ "zoom": 0.2 })), 0.5);
        assert_eq!(parse_zoom_factor_payload(&json!({})), 1.0);
        assert_eq!(parse_zoom_factor_payload(&Value::Null), 1.0);
        assert_eq!(
            parse_zoom_factor_payload(&json!({ "factor": "invalid" })),
            1.0
        );
        assert_eq!(parse_zoom_factor_payload(&json!({ "factor": null })), 1.0);
    }

    #[tokio::test]
    async fn test_export_file_prioritizes_view_request_and_ignores_null_view_request() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_export_vr_{}",
            generate_project_id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);
        let state = AppState::new(temp_dir.clone(), ToadConfig::default());
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"exp_vr\" (id INTEGER, msg VARCHAR, hidden_tag VARCHAR);
                 INSERT INTO \"exp_vr\" VALUES
                   (1, 'alpha', 'keep'),
                   (2, 'beta', 'drop'),
                   (3, 'gamma', 'keep');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed exp_vr");

        // 1. viewRequest present -> exports filtered/projected view even when query is also passed
        let vr_csv = temp_dir.join("vr.csv");
        let vr_res = handle_export_file(
            &state,
            json!({
                "exportPath": vr_csv.to_string_lossy(),
                "exportFormat": "csv",
                "query": { "operator": "table", "tableName": "exp_vr" },
                "viewRequest": {
                    "baseQuery": { "operator": "table", "tableName": "exp_vr" },
                    "displayColumns": ["id", "msg"],
                    "filterExp": {
                        "expType": "FilterExp",
                        "op": "AND",
                        "opArgs": [{
                            "expType": "BinRelExp",
                            "op": "EQ",
                            "lhs": { "expType": "ColRef", "colName": "hidden_tag" },
                            "rhs": { "expType": "ConstVal", "val": "keep" }
                        }]
                    },
                    "sortKey": [["id", false]],
                    "showRecordCount": false
                }
            }),
        )
        .await
        .expect("viewRequest export should succeed");
        assert_eq!(vr_res["success"], true);
        let vr_text = std::fs::read_to_string(&vr_csv).unwrap();
        assert!(vr_text.contains("gamma"));
        assert!(vr_text.contains("alpha"));
        assert!(!vr_text.contains("beta"));
        assert!(!vr_text.contains("hidden_tag"));

        // 2. viewRequest: null -> falls back to sql/query branch cleanly
        let null_csv = temp_dir.join("null_vr.csv");
        let null_res = handle_export_file(
            &state,
            json!({
                "exportPath": null_csv.to_string_lossy(),
                "exportFormat": "csv",
                "viewRequest": null,
                "sql": "SELECT 77 AS code"
            }),
        )
        .await
        .expect("null viewRequest should fall back to sql");
        assert_eq!(null_res["success"], true);
        let null_text = std::fs::read_to_string(&null_csv).unwrap();
        assert!(null_text.contains("77"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_export_file_timeout_cleans_up_tmp_and_preserves_existing_target() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_export_timeout_{}",
            generate_project_id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);
        let state = AppState::new(temp_dir.clone(), ToadConfig::default());

        let out_path = temp_dir.join("aborted_export.csv");
        // Seed a pre-existing file to verify timeout cleans up `.tmp` without touching existing target
        std::fs::write(&out_path, "existing-intact").unwrap();

        let res = handle_export_file(
            &state,
            json!({
                "jobId": "job_timeout_1",
                "exportPath": out_path.to_string_lossy(),
                "exportFormat": "csv",
                "timeoutMs": 150,
                "sql": "SELECT (a.range + b.range) AS v FROM range(10000000) a, range(1000) b"
            }),
        )
        .await;

        assert!(res.is_err(), "Expected slow export to time out at 150ms");
        let err = res.unwrap_err();
        assert!(err.contains("timed out"), "Expected timeout error, got: {}", err);
        assert_eq!(
            std::fs::read_to_string(&out_path).unwrap(),
            "existing-intact",
            "Pre-existing target file must remain untouched on timeout"
        );
        let stray_tmps: Vec<_> = std::fs::read_dir(&temp_dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".pulex_export_"))
            .collect();
        assert!(
            stray_tmps.is_empty(),
            "All .pulex_export_*.tmp files must be removed on timeout"
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_export_cancel_cleans_tmp_and_preserves_existing_target() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_export_cancel_{}",
            generate_project_id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);
        let state = Arc::new(AppState::new(temp_dir.clone(), ToadConfig::default()));

        let out_path = temp_dir.join("cancelled_export.csv");
        std::fs::write(&out_path, "keep-original").unwrap();

        let state_bg = state.clone();
        let out_str = out_path.to_string_lossy().to_string();
        let export_task = tokio::spawn(async move {
            handle_export_file(
                &state_bg,
                json!({
                    "jobId": "exp_cancel_test_1",
                    "exportPath": out_str,
                    "exportFormat": "csv",
                    "timeoutMs": 30_000,
                    "sql": "SELECT (a.range + b.range) AS v FROM range(10000000) a, range(1000) b"
                }),
            )
            .await
        });

        // Wait until the export registers in active_export_tokens
        for _ in 0..100 {
            if !state
                .get_matching_export_handles(Some("exp_cancel_test_1"))
                .await
                .is_empty()
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;

        let cancel_res = handle_export_cancel(&state, json!({ "jobId": "exp_cancel_test_1" }))
            .await
            .expect("export_cancel should succeed");
        assert_eq!(cancel_res["cancelled"], true);
        assert_eq!(cancel_res["cancelledJobIds"], json!(["exp_cancel_test_1"]));

        let export_res = export_task.await.expect("export task should join");
        assert!(export_res.is_err(), "Cancelled export must return Err");
        assert!(
            export_res
                .unwrap_err()
                .to_ascii_lowercase()
                .contains("cancelled"),
            "Cancelled export must report cancellation"
        );
        assert_eq!(
            std::fs::read_to_string(&out_path).unwrap(),
            "keep-original",
            "Pre-existing target file must remain untouched on cancellation"
        );
        let stray_tmps: Vec<_> = std::fs::read_dir(&temp_dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".pulex_export_"))
            .collect();
        assert!(
            stray_tmps.is_empty(),
            "All .pulex_export_*.tmp files must be removed on cancellation"
        );
        assert!(
            state.get_matching_export_handles(None).await.is_empty(),
            "active_export_tokens must be cleared after cancellation"
        );

        let miss_res = handle_export_cancel(&state, json!({ "jobId": "non_existent" }))
            .await
            .unwrap();
        assert_eq!(miss_res["cancelled"], false);
        assert_eq!(miss_res["cancelledJobIds"], json!([]));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_reveal_in_folder_canonicalizes_and_rejects_missing_paths() {
        let temp_dir = std::env::temp_dir().join(format!(
            "pulex_test_reveal_{}",
            generate_project_id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);
        let sample_file = temp_dir.join("report.csv");
        std::fs::write(&sample_file, "a,b\n1,2\n").unwrap();

        // Reject empty and non-existent paths before attempting to spawn OS explorer
        assert!(handle_reveal_in_folder(json!({})).await.is_err());
        assert!(handle_reveal_in_folder(json!({ "filePath": "   " })).await.is_err());
        let missing = temp_dir.join("does_not_exist_12345.csv");
        let missing_err = handle_reveal_in_folder(json!({ "filePath": missing.to_string_lossy() }))
            .await
            .expect_err("Missing path must be rejected cleanly");
        assert!(missing_err.contains("missing path"));

        // Verify canonicalize + UNC prefix stripping on existing file without spawning GUI explorer
        let rel_probe = temp_dir.join(".").join("report.csv");
        let canonical = validate_and_canonicalize_reveal_path(&rel_probe.to_string_lossy())
            .expect("Existing file path should canonicalize");
        assert!(canonical.ends_with("report.csv"));
        assert!(!canonical.contains("\\.\\") && !canonical.contains("/./"));
        #[cfg(target_os = "windows")]
        {
            assert!(
                !canonical.starts_with(r"\\?\"),
                "Windows UNC extended prefix must be stripped, got: {}",
                canonical
            );
            assert_eq!(
                strip_unc_prefix(Path::new(r"\\?\C:\Cases\out.csv")),
                r"C:\Cases\out.csv"
            );
            assert_eq!(
                strip_unc_prefix(Path::new(r"\\?\UNC\fileserver\share\out.csv")),
                r"\\fileserver\share\out.csv"
            );
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
