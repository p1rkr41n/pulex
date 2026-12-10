//! query.rs
//!
//! Query and Engine Command Handlers for Pulex Desktop (Tauri v2)
//! Bridges frontend Reltab and Viewer IPC commands to the native DuckDB engine,
//! Binary Guard, Streaming Transcoder, Derived View Registry, and Arrow IPC streamer.

use crate::engine::duckdb_pool::{execute_batch_ffi, query_arrow_batches_ffi};
use crate::engine::fast_count::FastCounter;
use crate::engine::forensic_decoder::{
    decode_by_type, scan_row_capabilities, ForensicDecodeRequest, ForensicScanBatchRequest,
    ForensicScanBatchResponse,
};
use crate::engine::histogram::{
    assemble_histograms, build_histogram_union_sql, plan_histogram_columns, HistogramBinRow,
    NumericColumnHistogramDto,
};
use crate::engine::json_scanner::{scan_json_schema_with_state, ScanJsonSchemaRequest};
use crate::engine::parse_scanner::{
    scan_sample_with_state, validate_batch_with_state, ParseScanSampleRequest,
    ParseValidateBatchRequest,
};
use crate::engine::query_compiler::{QueryExpCompiler, QueryRep};
use crate::engine::stats_cache::{
    query_distinct_values_on_conn, ColumnStatsDto, ColumnStatsMap, GetDistinctValuesRequest,
    GetDistinctValuesResponse, DISTINCT_DEFAULT_LIMIT, DISTINCT_MAX_LIMIT,
};
use crate::engine::view_builder::{create_derived_view_with_state, DerivedViewRequest};
use crate::engine::view_planner::{
    fetch_full_row_with_state, fetch_view_page_with_state, open_table_view_with_state,
    schema_dto_to_col_types, FetchFullRowRequest, FetchViewPageRequest, OpenTableViewRequest,
};
use crate::ingest::binary_guard::{inspect_file, FileFormatCategory};
use crate::ingest::csv_streamer::{
    effective_extension, ingest_csv_file_with_options, CsvIngestOptions,
};
use crate::ingest::dirty_log::ingest_dirty_log_duckdb;
use crate::ingest::evtx_parser::ingest_evtx_file_with_options;
use crate::ingest::jsonl_streamer::ingest_jsonl_file_with_options;
use crate::ingest::scheduler::CancellationToken;
use crate::ledger::parquet_ledger::{build_cache_parquet_name, compute_cache_hash};
use crate::state::{AppState, DerivedViewSpec};
use duckdb::arrow::array::{
    Array, BinaryArray, BooleanArray, Date32Array, Date64Array, Decimal128Array, Decimal256Array,
    FixedSizeBinaryArray, Float16Array, Float32Array, Float64Array, Int16Array, Int32Array,
    Int64Array, Int8Array, LargeBinaryArray, LargeStringArray, StringArray, StringViewArray,
    Time32MillisecondArray, Time32SecondArray, Time64MicrosecondArray, Time64NanosecondArray,
    TimestampMicrosecondArray, TimestampMillisecondArray, TimestampNanosecondArray,
    TimestampSecondArray, UInt16Array, UInt32Array, UInt64Array, UInt8Array,
};
use duckdb::arrow::datatypes::{DataType, TimeUnit};
use duckdb::arrow::record_batch::RecordBatch;
use duckdb::types::ValueRef;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::ipc::Response;
use tauri::{AppHandle, State};

fn query_has_filter_or_extend(rep: &QueryRep) -> bool {
    match rep {
        QueryRep::Filter { .. } | QueryRep::Extend { .. } => true,
        QueryRep::Project { from, .. }
        | QueryRep::GroupBy { from, .. }
        | QueryRep::Sort { from, .. }
        | QueryRep::MapColumns { from, .. }
        | QueryRep::MapColumnsByIndex { from, .. } => query_has_filter_or_extend(from),
        QueryRep::Join { lhs, rhs, .. } => {
            query_has_filter_or_extend(lhs) || query_has_filter_or_extend(rhs)
        }
        QueryRep::Concat { from, target } => {
            query_has_filter_or_extend(from) || query_has_filter_or_extend(target)
        }
        QueryRep::Table { .. } | QueryRep::Sql { .. } => false,
    }
}

fn find_innermost_base_target(rep: &QueryRep) -> Option<String> {
    match rep {
        QueryRep::Table { table_name } => Some(table_name.clone()),
        QueryRep::Sql { .. } => QueryExpCompiler::compile(rep, None, Some(0)).ok(),
        QueryRep::Project { from, .. }
        | QueryRep::Filter { from, .. }
        | QueryRep::GroupBy { from, .. }
        | QueryRep::Sort { from, .. }
        | QueryRep::Extend { from, .. }
        | QueryRep::MapColumns { from, .. }
        | QueryRep::MapColumnsByIndex { from, .. }
        | QueryRep::Concat { from, .. } => find_innermost_base_target(from),
        QueryRep::Join { lhs, .. } => find_innermost_base_target(lhs),
    }
}

/// Resolve base column SQL types when `query_rep` contains a Filter or Extend so virtual
/// dotted JSON sub-paths compile cleanly in DuckDB across direct IPC paths.
pub async fn resolve_query_schema_col_types(
    state: &AppState,
    query_rep: &QueryRep,
) -> Option<HashMap<String, String>> {
    if !query_has_filter_or_extend(query_rep) {
        return None;
    }
    let schema_target = find_innermost_base_target(query_rep)?;
    let pool = state.get_duckdb_pool().await;
    let schema_dto = pool.eval_schema(schema_target).await.ok()?;
    let col_types = schema_dto_to_col_types(&schema_dto);
    if col_types.is_empty() {
        None
    } else {
        Some(col_types)
    }
}

/// Evaluates a QueryExp AST and streams the results as an Apache Arrow IPC Stream (0xFFFFFFFF marker)
pub async fn handle_eval_query(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Response, String> {
    let (query_rep, offset, limit) = extract_query_and_pagination(&payload)?;
    ensure_referenced_view_exists(state, &query_rep).await;

    let schema_cols = resolve_query_schema_col_types(state, &query_rep).await;
    let sql = QueryExpCompiler::compile_with_schema(&query_rep, schema_cols.as_ref(), offset, limit)
        .map_err(|e| format!("QueryExp AST compilation error: {}", e))?;

    tracing::debug!("Compiled DuckDB SQL: {}", sql);

    let pool = state.get_duckdb_pool().await;
    pool.eval_query_arrow_cancellable(sql, 30_000).await
}

/// Computes the exact row count for a QueryExp or table
pub async fn handle_row_count(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    row_count_with_state(state, payload).await
}

/// Locate a live cached Parquet file in `portable_dir/temp/**` matching `tbl_<8hex>` suffix.
fn find_live_parquet_for_view(state: &AppState, table_name: &str) -> Option<PathBuf> {
    let hash_suffix = table_name.strip_prefix("tbl_")?;
    if hash_suffix.len() != 8 || !hash_suffix.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let expected_ending = format!("_cached_{}.parquet", hash_suffix.to_ascii_lowercase());
    let temp_dir = state.portable_dir.join("temp");
    if !temp_dir.exists() {
        return None;
    }
    if let Ok(entries) = std::fs::read_dir(&temp_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir()
                && !p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .starts_with(".trash")
            {
                if let Ok(sub_entries) = std::fs::read_dir(&p) {
                    for sub in sub_entries.flatten() {
                        let sp = sub.path();
                        if sp.is_file() {
                            let fname = sp
                                .file_name()
                                .unwrap_or_default()
                                .to_string_lossy()
                                .to_ascii_lowercase();
                            if fname.ends_with(&expected_ending)
                                && sp.metadata().map(|m| m.len() > 0).unwrap_or(false)
                            {
                                return Some(sp);
                            }
                        }
                    }
                }
            } else if p.is_file() {
                let fname = p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                if fname.ends_with(&expected_ending)
                    && p.metadata().map(|m| m.len() > 0).unwrap_or(false)
                {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// Re-bind a stale DuckDB `tbl_<hash>` view to a live Parquet cache file on disk if found.
pub(crate) async fn try_rebind_stale_table_view(state: &AppState, table_name: &str) -> Option<PathBuf> {
    let live_pq = find_live_parquet_for_view(state, table_name)?;
    let safe_pq = live_pq
        .to_string_lossy()
        .replace('\\', "/")
        .replace('\'', "''");
    let pool = state.get_duckdb_pool().await;
    let is_evtx = pool
        .eval_ui_conn({
            let sp = safe_pq.clone();
            move |conn| Ok(is_evtx_parquet_schema(conn, &sp))
        })
        .await
        .unwrap_or(false);
    let source_expr = if is_evtx {
        build_evtx_parquet_projection(&safe_pq)
    } else {
        format!("read_parquet('{}')", safe_pq)
    };
    let escaped_v = table_name.replace('"', "\"\"");
    let ddl = format!(
        "CREATE OR REPLACE VIEW \"{v}\" AS SELECT * FROM {src};",
        v = escaped_v,
        src = source_expr
    );
    if pool
        .eval_ui_conn(move |conn| conn.execute_batch(&ddl).map_err(|e| e.to_string()))
        .await
        .is_ok()
    {
        state
            .register_view_parquet_path(table_name.to_string(), live_pq.clone())
            .await;
        Some(live_pq)
    } else {
        None
    }
}

/// Core row count implementation testable without `AppHandle`.
pub async fn row_count_with_state(state: &AppState, payload: Value) -> Result<Value, String> {
    let (query_rep, _, _) = extract_query_and_pagination(&payload)?;
    ensure_referenced_view_exists(state, &query_rep).await;

    let source_hint = match &query_rep {
        QueryRep::Table { table_name } => {
            if let Some(pq_path) = state.get_view_parquet_path(table_name).await {
                if pq_path.exists() {
                    Some(pq_path.to_string_lossy().to_string())
                } else {
                    state.remove_view_parquet_path(table_name).await;
                    try_rebind_stale_table_view(state, table_name)
                        .await
                        .map(|p| p.to_string_lossy().to_string())
                        .or_else(|| Some(table_name.clone()))
                }
            } else {
                Some(table_name.clone())
            }
        }
        _ => None,
    };

    let schema_cols = resolve_query_schema_col_types(state, &query_rep).await;
    let count_sql = QueryExpCompiler::compile_count_with_schema(&query_rep, schema_cols.as_ref())
        .map_err(|e| format!("QueryExp count compilation error: {}", e))?;

    let pool = state.get_duckdb_pool().await;
    match pool.eval_row_count(count_sql.clone(), source_hint).await {
        Ok(count) => Ok(json!({ "rowCount": count })),
        Err(err) => {
            // Auto-heal stale DuckDB view pointing to a purged project's temp directory
            if err.contains("No files found that match the pattern") {
                if let QueryRep::Table { ref table_name } = query_rep {
                    if let Some(live_pq) = try_rebind_stale_table_view(state, table_name).await {
                        let healed = pool
                            .eval_row_count(
                                count_sql,
                                Some(live_pq.to_string_lossy().to_string()),
                            )
                            .await?;
                        return Ok(json!({ "rowCount": healed }));
                    }
                }
            }
            Err(err)
        }
    }
}

/// Retrieves the reltab.Schema DTO for a table or query
pub async fn handle_schema(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let target = if let Some(tbl) = payload
        .get("tableName")
        .or_else(|| payload.get("table_name"))
        .and_then(|v| v.as_str())
    {
        let _ = ensure_table_or_derived_chain_exists(state, tbl).await;
        tbl.to_string()
    } else if let Some(sql) = payload
        .get("sql")
        .or_else(|| payload.get("sqlQuery"))
        .and_then(|v| v.as_str())
    {
        sql.to_string()
    } else if let Ok((query_rep, _, _)) = extract_query_and_pagination(&payload) {
        ensure_referenced_view_exists(state, &query_rep).await;
        QueryExpCompiler::compile(&query_rep, None, Some(0))
            .unwrap_or_else(|_| "main_table".to_string())
    } else {
        "main_table".to_string()
    };

    let pool = state.get_duckdb_pool().await;
    let schema_dto = pool.eval_schema(target).await?;
    serde_json::to_value(&schema_dto).map_err(|e| format!("Schema serialization error: {}", e))
}

fn extract_timeout_ms(payload: &Value, default_ms: u64) -> u64 {
    payload
        .get("timeoutMs")
        .or_else(|| payload.get("timeout_ms"))
        .and_then(|v| v.as_u64())
        .filter(|&t| t > 0)
        .unwrap_or(default_ms)
}

/// Executes arbitrary SQL and streams Arrow IPC
pub async fn handle_run_sql_arrow(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Response, String> {
    let sql = payload
        .get("sql")
        .or_else(|| payload.get("sqlQuery"))
        .or_else(|| payload.get("query"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing required 'sql' or 'sqlQuery' field in payload".to_string())?;
    let timeout_ms = extract_timeout_ms(&payload, 30_000);

    tracing::debug!("Executing arbitrary SQL Arrow query: {}", sql);
    let pool = state.get_duckdb_pool().await;
    pool.eval_query_arrow_cancellable(sql.to_string(), timeout_ms)
        .await
}

/// Inspect a cached Parquet file for single-column corruption (`raw_event`, `column0`, unsplit CSV header)
fn is_corrupted_single_column_cache(conn: &duckdb::Connection, parquet_path: &Path, is_delimited: bool) -> bool {
    let pq_str = parquet_path
        .to_string_lossy()
        .replace('\\', "/")
        .replace('\'', "''");
    let sql = format!("DESCRIBE SELECT * FROM read_parquet('{}') LIMIT 0;", pq_str);
    if let Ok(mut stmt) = conn.prepare(&sql) {
        if let Ok(mut rows) = stmt.query([]) {
            let mut cols = Vec::new();
            while let Ok(Some(row)) = rows.next() {
                if let Ok(name) = row.get::<_, String>(0) {
                    cols.push(name);
                }
            }
            if cols.len() == 1 && is_delimited {
                let c0 = cols[0].trim();
                if c0.eq_ignore_ascii_case("column0")
                    || c0.eq_ignore_ascii_case("column00")
                    || c0.contains(',')
                    || c0.contains('\t')
                {
                    return true;
                }
            }
        }
    }
    false
}

/// Build an EVTX projection expression that preserves both Toad DFIR PascalCase aliases
/// and Pulex snake_case columns. All identifiers are double-quoted so DuckDB reserved
/// keywords like `binary` are never misparsed as SQL data types.
fn build_evtx_parquet_projection(sanitized_parquet_path: &str) -> String {
    format!(
        "(SELECT \
            \"record_id\" AS \"RecordID\", \
            \"time_created\" AS \"TimeCreated\", \
            \"event_id\" AS \"EventID\", \
            COALESCE(\"level_name\", CAST(\"level\" AS VARCHAR)) AS \"Level\", \
            \"provider_name\" AS \"Provider\", \
            \"channel\" AS \"Channel\", \
            \"computer\" AS \"Computer\", \
            \"user_id\" AS \"UserId\", \
            \"param1\", \
            \"param2\", \
            \"param3\", \
            \"binary\" AS \"Binary\", \
            COALESCE(\"event_data\", \"payload_json\") AS \"EventData\", \
            \"record_id\", \
            \"time_created\", \
            \"event_id\", \
            \"provider_name\", \
            \"level\", \
            \"channel\", \
            \"computer\", \
            \"user_id\", \
            \"payload_json\" \
         FROM read_parquet('{}'))",
        sanitized_parquet_path
    )
}

/// Retrieves the active main table name, dynamically binding the target file to DuckDB views
pub async fn handle_get_table_name(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    get_table_name_with_state(state, payload).await
}

/// Core table-name binding implementation testable without `AppHandle`.
pub async fn get_table_name_with_state(state: &AppState, payload: Value) -> Result<Value, String> {
    let raw_target = payload
        .get("resourceId")
        .or_else(|| payload.get("filePath"))
        .or_else(|| payload.get("file_path"))
        .or_else(|| {
            payload
                .get("path")
                .and_then(|p| p.get("sourceId"))
                .and_then(|s| s.get("resourceId"))
        })
        .or_else(|| {
            payload
                .get("dsPath")
                .or_else(|| payload.get("ds_path"))
                .and_then(|p| p.get("sourceId"))
                .and_then(|s| s.get("resourceId"))
        })
        .or_else(|| {
            payload
                .get("dsPath")
                .or_else(|| payload.get("ds_path"))
                .filter(|v| v.is_string())
        })
        .or_else(|| {
            payload
                .get("req")
                .and_then(|r| r.get("path"))
                .and_then(|p| p.get("sourceId"))
                .and_then(|s| s.get("resourceId"))
        })
        .or_else(|| payload.get("engine").and_then(|e| e.get("resourceId")))
        .and_then(|v| v.as_str());

    // Optional explicit table/child node inside a multi-table .duckdb or .sqlite file
    let requested_subtable = payload
        .get("tableName")
        .or_else(|| {
            payload
                .get("path")
                .and_then(|p| p.get("path"))
                .and_then(|arr| arr.as_array())
                .and_then(|arr| arr.last())
        })
        .or_else(|| {
            payload
                .get("dsPath")
                .or_else(|| payload.get("ds_path"))
                .and_then(|p| p.get("path"))
                .and_then(|arr| arr.as_array())
                .and_then(|arr| arr.last())
        })
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty() && *s != ".")
        .map(|s| s.to_string());

    let file_path = match raw_target {
        Some(p) if !p.trim().is_empty() => p.trim(),
        _ => return Ok(json!("main_table")),
    };

    // Check if raw_target is actually a registered derived view name
    if let Some(derived) = state.get_derived_view(file_path).await {
        let vname = derived.view_name.clone();
        ensure_table_or_derived_chain_exists(state, &vname).await?;
        let pool = state.get_duckdb_pool().await;
        pool.stats_cache().invalidate_table(&vname).await;
        state.remove_view_parquet_path(&vname).await;
        return Ok(json!(vname));
    }

    let path_obj = Path::new(file_path);
    if !path_obj.exists() {
        // Offline cache check in ParquetLedger before giving up
        let ledger = state.parquet_ledger.read().await;
        let norm = crate::ledger::parquet_ledger::normalize_path(file_path);
        let st = ledger.state.read().await;
        if let Some(f) = st.files.get(&norm) {
            let pq = Path::new(&f.parquet_path);
            if !f.parquet_path.is_empty() && pq.exists() {
                let hash = compute_cache_hash(file_path, f.file_size.max(0) as u64, f.source_mtime);
                let view_name = format!("tbl_{:08x}", hash);
                let safe_pq = pq.to_string_lossy().replace('\\', "/").replace('\'', "''");
                let ddl = format!(
                    "CREATE OR REPLACE VIEW \"{v}\" AS SELECT * FROM read_parquet('{p}');\nCREATE OR REPLACE VIEW \"main_table\" AS SELECT * FROM \"{v}\";",
                    v = view_name,
                    p = safe_pq
                );
                let pool = state.get_duckdb_pool().await;
                pool.eval_ui_conn(move |conn| conn.execute_batch(&ddl).map_err(|e| e.to_string()))
                    .await?;
                pool.stats_cache().invalidate_table(&view_name).await;
                pool.stats_cache().invalidate_table("main_table").await;
                state
                    .register_view_parquet_path(view_name.clone(), pq.to_path_buf())
                    .await;
                state
                    .register_view_parquet_path("main_table".to_string(), pq.to_path_buf())
                    .await;
                return Ok(json!(view_name));
            }
        }
        return Err(format!("Target file does not exist on disk: {}", file_path));
    }

    // 1. Binary Guard inspection when enabled in config.ini
    let cfg = state.get_config().await;
    let format_cat = if cfg.system.binary_guard {
        inspect_file(path_obj).map_err(|e| e.to_string())?
    } else {
        inspect_file(path_obj).unwrap_or(FileFormatCategory::DelimitedText)
    };

    let (size, mtime_ms) = if let Ok(meta) = std::fs::metadata(path_obj) {
        let size = meta.len();
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        (size, mtime_ms)
    } else {
        (0, 0)
    };

    let path_hash = compute_cache_hash(file_path, size, mtime_ms);
    let view_name = format!("tbl_{:08x}", path_hash);
    let cache_name = build_cache_parquet_name(path_obj, file_path, size, mtime_ms);
    let temp_dir = state.portable_dir.join("temp");
    let _ = std::fs::create_dir_all(&temp_dir);

    let ext = effective_extension(path_obj);
    let pool = state.get_duckdb_pool().await;

    // 2. Native multi-table DuckDB / SQLite database container handling
    if format_cat == FileFormatCategory::DuckDb || ext == "duckdb" {
        let alias = format!("db_{:08x}", path_hash);
        let safe_db = file_path.replace('\\', "/").replace('\'', "''");
        let vname = view_name.clone();
        let sub = requested_subtable.clone();
        pool.eval_ui_conn(move |conn| {
            let _ = conn.execute_batch(&format!("ATTACH IF NOT EXISTS '{}' AS \"{}\" (READ_ONLY);", safe_db, alias));
            let target_tbl = if let Some(t) = sub {
                t
            } else {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT table_name FROM information_schema.tables WHERE table_catalog = '{}' AND table_type IN ('BASE TABLE', 'VIEW') ORDER BY table_name LIMIT 1;",
                        alias
                    ))
                    .map_err(|e| e.to_string())?;
                stmt.query_row([], |r| r.get::<_, String>(0))
                    .map_err(|_| "DuckDB database contains no tables".to_string())?
            };
            let q_tbl = target_tbl.replace('"', "\"\"");
            let ddl = format!(
                "CREATE OR REPLACE VIEW \"{v}\" AS SELECT * FROM \"{a}\".\"{t}\";\nCREATE OR REPLACE VIEW \"main_table\" AS SELECT * FROM \"{v}\";",
                v = vname,
                a = alias,
                t = q_tbl
            );
            conn.execute_batch(&ddl).map_err(|e| e.to_string())
        })
        .await?;
        pool.stats_cache().invalidate_table(&view_name).await;
        pool.stats_cache().invalidate_table("main_table").await;
        state.remove_view_parquet_path(&view_name).await;
        state.remove_view_parquet_path("main_table").await;
        return Ok(json!(view_name));
    }

    if format_cat == FileFormatCategory::Sqlite || matches!(ext.as_str(), "sqlite" | "sqlite3" | "db") {
        let alias = format!("sq_{:08x}", path_hash);
        let safe_db = file_path.replace('\\', "/").replace('\'', "''");
        let vname = view_name.clone();
        let sub = requested_subtable.clone();
        pool.eval_ui_conn(move |conn| {
            let _ = conn.execute_batch("INSTALL sqlite; LOAD sqlite;");
            conn.execute_batch(&format!(
                "ATTACH IF NOT EXISTS '{}' AS \"{}\" (TYPE SQLITE, READ_ONLY);",
                safe_db, alias
            ))
            .map_err(|e| format!("SQLite attach error (ensure DuckDB sqlite extension is available): {}", e))?;
            let target_tbl = if let Some(t) = sub {
                t
            } else {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT table_name FROM information_schema.tables WHERE table_catalog = '{}' ORDER BY table_name LIMIT 1;",
                        alias
                    ))
                    .map_err(|e| e.to_string())?;
                stmt.query_row([], |r| r.get::<_, String>(0))
                    .map_err(|_| "SQLite database contains no tables".to_string())?
            };
            let q_tbl = target_tbl.replace('"', "\"\"");
            let ddl = format!(
                "CREATE OR REPLACE VIEW \"{v}\" AS SELECT * FROM \"{a}\".\"{t}\";\nCREATE OR REPLACE VIEW \"main_table\" AS SELECT * FROM \"{v}\";",
                v = vname,
                a = alias,
                t = q_tbl
            );
            conn.execute_batch(&ddl).map_err(|e| e.to_string())
        })
        .await?;
        pool.stats_cache().invalidate_table(&view_name).await;
        pool.stats_cache().invalidate_table("main_table").await;
        state.remove_view_parquet_path(&view_name).await;
        state.remove_view_parquet_path("main_table").await;
        return Ok(json!(view_name));
    }

    // 3. Locate existing Parquet cache across temp_dir and project subdirectories
    let force_reopen = payload
        .get("forceReopen")
        .or_else(|| payload.get("force_reopen"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if force_reopen {
        pool.stats_cache().invalidate_table(&view_name).await;
        pool.stats_cache().invalidate_table("main_table").await;
    }

    let mut cached_parquet_path: Option<PathBuf> = None;
    if temp_dir.exists() {
        if let Ok(entries) = std::fs::read_dir(&temp_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() && !p.file_name().unwrap_or_default().to_string_lossy().starts_with(".trash") {
                    let candidate = p.join(&cache_name);
                    if candidate.exists() && candidate.metadata().map(|m| m.len() > 0).unwrap_or(false) {
                        if force_reopen {
                            let _ = std::fs::remove_file(&candidate);
                        } else {
                            cached_parquet_path = Some(candidate);
                        }
                        break;
                    }
                } else if p.is_file() && p.file_name().map(|n| n == cache_name.as_str()).unwrap_or(false) {
                    if p.metadata().map(|m| m.len() > 0).unwrap_or(false) {
                        if force_reopen {
                            let _ = std::fs::remove_file(&p);
                        } else {
                            cached_parquet_path = Some(p);
                        }
                        break;
                    }
                }
            }
        }
    }

    let is_delimited = matches!(ext.as_str(), "csv" | "tsv" | "tab" | "psv");
    if let Some(ref pq_path) = cached_parquet_path {
        let pq_clone = pq_path.clone();
        let corrupt = pool
            .eval_ui_conn(move |conn| Ok(is_corrupted_single_column_cache(conn, &pq_clone, is_delimited)))
            .await
            .unwrap_or(false);
        if corrupt {
            tracing::warn!("Evicting corrupted single-column Parquet cache {:?}", pq_path);
            let _ = std::fs::remove_file(pq_path);
            cached_parquet_path = None;
        }
    }

    // 4. Foreground conversion to Parquet cache when needed (EVTX, Gzip, UTF-16, Delimited, JSONL, Dirty Log)
    if cached_parquet_path.is_none() && format_cat != FileFormatCategory::Parquet && ext != "parquet" {
        let sched = state.get_ingest_scheduler().await;
        if let Some(in_flight_pq) = sched.wait_if_in_flight(file_path).await? {
            cached_parquet_path = Some(in_flight_pq);
        }
    }

    if cached_parquet_path.is_none() && format_cat != FileFormatCategory::Parquet && ext != "parquet" {
        let sched = state.get_ingest_scheduler().await;
        let dispatcher = sched.dispatcher.clone();
        let active_pid = {
            let ledger = state.parquet_ledger.read().await;
            let (pid, _) = ledger.get_workspace().await;
            if pid.is_empty() {
                "default".to_string()
            } else {
                pid
            }
        };
        let target_dir = temp_dir.join(&active_pid);
        let _ = std::fs::create_dir_all(&target_dir);
        let target_pq = target_dir.join(&cache_name);
        let fid = format!("fg_{:08x}", path_hash);
        let ct = CancellationToken::new();
        let src_buf = path_obj.to_path_buf();
        let dst_buf = target_pq.clone();

        let csv_opts = CsvIngestOptions {
            csv_parallel: cfg.duckdb.csv_parallel.clone(),
            compression: cfg.parquet.compression.clone(),
            row_group_size: cfg.parquet.row_group_size,
        };
        let active_workers = sched
            .get_queue_snapshot()
            .await
            .active_jobs
            .len()
            .max(1);
        let evtx_threads = pool.resolve_worker_threads(active_workers);

        let fg_start = std::time::Instant::now();
        sched.register_foreground_token(file_path, ct.clone()).await;

        let fg_res: Result<PathBuf, String> = if format_cat == FileFormatCategory::Evtx || ext == "evtx" {
            match pool.acquire_worker_permit().await {
                Ok(_permit) => {
                    let disp_bg = dispatcher.clone();
                    let add_raw_event = cfg.duckdb.add_raw_event;
                    match tokio::task::spawn_blocking(move || {
                        ingest_evtx_file_with_options(
                            &fid,
                            &src_buf,
                            &dst_buf,
                            evtx_threads,
                            &ct,
                            Some(&disp_bg),
                            add_raw_event,
                        )
                    })
                    .await
                    {
                        Ok(Ok(_)) => Ok(target_pq),
                        Ok(Err(e)) => Err(e),
                        Err(e) => Err(e.to_string()),
                    }
                }
                Err(e) => Err(e),
            }
        } else if format_cat == FileFormatCategory::JsonText
            || matches!(ext.as_str(), "json" | "jsonl" | "ndjson")
        {
            let disp_bg = dispatcher.clone();
            let comp = csv_opts.compression.clone();
            let rg = csv_opts.row_group_size;
            pool.run_ingest_task_with_budget(active_workers, move |conn| {
                ingest_jsonl_file_with_options(
                    &fid,
                    &src_buf,
                    &dst_buf,
                    &conn,
                    &comp,
                    rg,
                    &ct,
                    Some(&disp_bg),
                )
                .map(|_| ())
            })
            .await
            .map(|_| target_pq)
        } else if ext == "log"
            && format_cat != FileFormatCategory::GzipText
            && format_cat != FileFormatCategory::Utf16Text
        {
            let disp_bg = dispatcher.clone();
            let comp = csv_opts.compression.clone();
            let rg = csv_opts.row_group_size;
            pool.run_ingest_task_with_budget(active_workers, move |conn| {
                ingest_dirty_log_duckdb(
                    &fid,
                    &src_buf,
                    &dst_buf,
                    &conn,
                    &comp,
                    rg,
                    &ct,
                    Some(&disp_bg),
                )
                .map(|_| ())
            })
            .await
            .map(|_| target_pq)
        } else {
            // CSV / TSV / TXT / GzipText / Utf16Text -> Parallel-first 3-tier fallback + native .gz
            let disp_bg = dispatcher.clone();
            let opts = csv_opts.clone();
            pool.run_ingest_task_with_budget(active_workers, move |conn| {
                ingest_csv_file_with_options(
                    &fid,
                    &src_buf,
                    &dst_buf,
                    &conn,
                    &opts,
                    &ct,
                    Some(&disp_bg),
                )
                .map(|_| ())
            })
            .await
            .map(|_| target_pq)
        };

        sched.unregister_foreground_token(file_path).await;
        let ready_pq = fg_res?;
        let row_count = FastCounter::count_parquet_rows(&ready_pq).unwrap_or(0);
        sched
            .record_foreground_ready(
                &active_pid,
                file_path,
                &ready_pq,
                row_count,
                fg_start.elapsed().as_millis() as i64,
            )
            .await;
        cached_parquet_path = Some(ready_pq);
    }

    let sanitized_target = if let Some(ref pq) = cached_parquet_path {
        pq.to_string_lossy().replace('\\', "/").replace('\'', "''")
    } else {
        file_path.replace('\\', "/").replace('\'', "''")
    };

    let source_expr = if format_cat == FileFormatCategory::Evtx || ext == "evtx" {
        build_evtx_parquet_projection(&sanitized_target)
    } else {
        format!("read_parquet('{}')", sanitized_target)
    };

    let ddl = format!(
        "CREATE OR REPLACE VIEW \"{v}\" AS SELECT * FROM {src};\nCREATE OR REPLACE VIEW \"main_table\" AS SELECT * FROM \"{v}\";",
        v = view_name,
        src = source_expr
    );

    pool.eval_ui_conn(move |conn| {
        conn.execute_batch(&ddl)
            .map_err(|e| format!("Failed to create DuckDB view for file: {}", e))
    })
    .await?;

    pool.stats_cache().invalidate_table(&view_name).await;
    pool.stats_cache().invalidate_table("main_table").await;

    let backing_pq = cached_parquet_path.clone().or_else(|| {
        if format_cat == FileFormatCategory::Parquet || ext == "parquet" {
            Some(path_obj.to_path_buf())
        } else {
            None
        }
    });
    if let Some(pq) = backing_pq {
        state
            .register_view_parquet_path(view_name.clone(), pq.clone())
            .await;
        state
            .register_view_parquet_path("main_table".to_string(), pq)
            .await;
    } else {
        state.remove_view_parquet_path(&view_name).await;
        state.remove_view_parquet_path("main_table").await;
    }

    Ok(json!(view_name))
}

fn ensure_table_or_derived_chain_exists_rec<'a>(
    state: &'a AppState,
    name: &'a str,
    visited: &'a mut std::collections::HashSet<String>,
    visiting: &'a mut std::collections::HashSet<String>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        if visited.contains(name) {
            return Ok(());
        }
        if !visiting.insert(name.to_string()) {
            return Err(format!("Cycle detected in derived view chain at '{}'", name));
        }

        let res = if let Some(derived) = state.get_derived_view(name).await {
            ensure_table_or_derived_chain_exists_rec(
                state,
                &derived.base_table,
                visited,
                visiting,
            )
            .await?;
            let pool = state.get_duckdb_pool().await;
            let ddl = derived.sql_ddl;
            pool.eval_ui_conn(move |conn| conn.execute_batch(&ddl).map_err(|e| e.to_string()))
                .await
        } else {
            let pool = state.get_duckdb_pool().await;
            let check_name = name.to_string();
            let exists_in_db = pool
                .eval_ui_conn(move |conn| {
                    let mut stmt = conn
                        .prepare("SELECT 1 FROM information_schema.tables WHERE table_name = ? LIMIT 1")
                        .map_err(|e| e.to_string())?;
                    Ok(stmt.exists([check_name]).unwrap_or(false))
                })
                .await
                .unwrap_or(false);

            if let Some(pq_path) = state.get_view_parquet_path(name).await {
                if pq_path.exists() {
                    if !exists_in_db {
                        let safe_pq = pq_path
                            .to_string_lossy()
                            .replace('\\', "/")
                            .replace('\'', "''");
                        let is_evtx = pool
                            .eval_ui_conn({
                                let sp = safe_pq.clone();
                                move |conn| Ok(is_evtx_parquet_schema(conn, &sp))
                            })
                            .await
                            .unwrap_or(false);
                        let source_expr = if is_evtx {
                            build_evtx_parquet_projection(&safe_pq)
                        } else {
                            format!("read_parquet('{}')", safe_pq)
                        };
                        let ddl = format!(
                            "CREATE OR REPLACE VIEW \"{v}\" AS SELECT * FROM {src};",
                            v = name.replace('"', "\"\""),
                            src = source_expr
                        );
                        pool.eval_ui_conn(move |conn| {
                            conn.execute_batch(&ddl).map_err(|e| e.to_string())
                        })
                        .await?;
                    }
                } else {
                    state.remove_view_parquet_path(name).await;
                    let _ = try_rebind_stale_table_view(state, name).await;
                }
            } else if !exists_in_db {
                let _ = try_rebind_stale_table_view(state, name).await;
            }
            Ok(())
        };

        visiting.remove(name);
        if res.is_ok() {
            visited.insert(name.to_string());
        }
        res
    })
}

/// Recursively materialize `name` and any ancestor `derived_views` / stale Parquet rebind
/// on the UI DuckDB connection, with cycle detection.
pub async fn ensure_table_or_derived_chain_exists(
    state: &AppState,
    name: &str,
) -> Result<(), String> {
    let mut visited = std::collections::HashSet::new();
    let mut visiting = std::collections::HashSet::new();
    ensure_table_or_derived_chain_exists_rec(state, name, &mut visited, &mut visiting).await
}

/// Re-materialize any persisted derived view chain referenced by a QueryRep before compilation/execution
async fn ensure_referenced_view_exists(state: &AppState, rep: &QueryRep) {
    let mut tables = Vec::new();
    collect_referenced_tables(rep, &mut tables);
    for tbl in tables {
        let _ = ensure_table_or_derived_chain_exists(state, &tbl).await;
    }
}

/// Native Rust JSON schema scanner handler (`pulex:scan_json_schema`)
pub async fn handle_scan_json_schema(state: &AppState, payload: Value) -> Result<Value, String> {
    let req: ScanJsonSchemaRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid scan_json_schema payload: {}", e))?;
    let resp = scan_json_schema_with_state(state, req).await?;
    serde_json::to_value(&resp).map_err(|e| format!("Response serialization error: {}", e))
}

/// Native Rust parse sample scanner handler (`pulex:parse_scan_sample`)
pub async fn handle_parse_scan_sample(state: &AppState, payload: Value) -> Result<Value, String> {
    let req: ParseScanSampleRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid parse_scan_sample payload: {}", e))?;
    let resp = scan_sample_with_state(state, req).await?;
    serde_json::to_value(&resp).map_err(|e| format!("Response serialization error: {}", e))
}

/// Native Rust parse batch validation handler (`pulex:parse_validate_batch`)
pub async fn handle_parse_validate_batch(state: &AppState, payload: Value) -> Result<Value, String> {
    let req: ParseValidateBatchRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid parse_validate_batch payload: {}", e))?;
    let resp = validate_batch_with_state(state, req).await?;
    serde_json::to_value(&resp).map_err(|e| format!("Response serialization error: {}", e))
}

/// Native Rust forensic decode handler (`pulex:forensic_decode`)
pub async fn handle_forensic_decode(payload: Value) -> Result<Value, String> {
    let req: ForensicDecodeRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid forensic_decode payload: {}", e))?;
    let res = decode_by_type(&req.decode_type, &req.text)?;
    serde_json::to_value(&res).map_err(|e| format!("Response serialization error: {}", e))
}

/// Native Rust forensic batch capability scanner (`pulex:forensic_scan_batch`)
pub async fn handle_forensic_scan_batch(payload: Value) -> Result<Value, String> {
    let req: ForensicScanBatchRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid forensic_scan_batch payload: {}", e))?;
    let capabilities = match req.row {
        Some(ref row_map) => scan_row_capabilities(row_map),
        None => serde_json::Map::new(),
    };
    serde_json::to_value(&ForensicScanBatchResponse { capabilities })
        .map_err(|e| format!("Response serialization error: {}", e))
}

/// Native Rust derived view builder handler (`pulex:create_derived_view`)
pub async fn handle_create_derived_view(state: &AppState, payload: Value) -> Result<Value, String> {
    let req: DerivedViewRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid create_derived_view payload: {}", e))?;
    let resp = create_derived_view_with_state(state, req).await?;
    serde_json::to_value(&resp).map_err(|e| format!("Response serialization error: {}", e))
}

/// Native Rust 1-shot Query & Pivot Planner handler (`pulex:fetch_view_page`)
pub async fn handle_fetch_view_page(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Response, String> {
    let req: FetchViewPageRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid fetch_view_page payload: {}", e))?;
    fetch_view_page_with_state(state, req).await
}

fn parse_fetch_full_row_request(payload: Value) -> Result<FetchFullRowRequest, String> {
    let inner = if payload.get("viewRequest").is_none()
        && payload.get("view_request").is_none()
        && payload.get("req").is_some()
    {
        payload.get("req").cloned().unwrap_or(payload)
    } else {
        payload
    };
    serde_json::from_value(inner).map_err(|e| format!("Invalid fetch_full_row payload: {}", e))
}

/// Core full-row fetch implementation testable without `tauri::State`.
pub async fn fetch_full_row_payload_with_state(
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let req = parse_fetch_full_row_request(payload)?;
    fetch_full_row_with_state(state, req).await
}

/// Full unprojected row fetch handler (`pulex:fetch_full_row`) for `EventDetailSidebar`.
pub async fn handle_fetch_full_row(
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    let req = parse_fetch_full_row_request(payload)?;
    fetch_full_row_with_state(&state, req).await
}

fn parse_open_table_view_request(payload: Value) -> Result<OpenTableViewRequest, String> {
    let inner = if payload.get("dsPath").is_none()
        && payload.get("ds_path").is_none()
        && payload.get("req").is_some()
    {
        payload.get("req").cloned().unwrap_or(payload)
    } else {
        payload
    };
    serde_json::from_value(inner).map_err(|e| format!("Invalid open_table_view payload: {}", e))
}

/// Consolidated cold-open handler (`pulex:open_table_view`) returning binary Arrow IPC.
pub async fn handle_open_table_view(
    state: &AppState,
    payload: Value,
) -> Result<Response, String> {
    let req = parse_open_table_view_request(payload)?;
    open_table_view_with_state(state, req).await
}

/// Bounded distinct-values handler (`pulex:get_distinct_values`)
pub async fn handle_get_distinct_values(state: &AppState, payload: Value) -> Result<Value, String> {
    let resp = get_distinct_values_with_state(state, payload).await?;
    serde_json::to_value(&resp).map_err(|e| format!("Response serialization error: {}", e))
}

/// Core distinct-values implementation testable without `AppHandle`.
pub async fn get_distinct_values_with_state(
    state: &AppState,
    payload: Value,
) -> Result<GetDistinctValuesResponse, String> {
    let req: GetDistinctValuesRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid get_distinct_values payload: {}", e))?;
    if req.table_name.trim().is_empty() {
        return Err("Missing required 'tableName' in get_distinct_values".to_string());
    }
    if req.column_id.trim().is_empty() {
        return Err("Missing required 'columnId' in get_distinct_values".to_string());
    }

    let out_limit = req
        .limit
        .unwrap_or(DISTINCT_DEFAULT_LIMIT)
        .clamp(1, DISTINCT_MAX_LIMIT);

    ensure_table_or_derived_chain_exists(state, &req.table_name).await?;

    let pool = state.get_duckdb_pool().await;
    if let Some((cached_vals, cached_complete)) = pool
        .stats_cache()
        .get_distinct(&req.table_name, &req.column_id)
        .await
    {
        if cached_complete || cached_vals.len() >= out_limit {
            let sliced: Vec<String> = cached_vals.iter().take(out_limit).cloned().collect();
            let is_complete = cached_complete && cached_vals.len() <= out_limit;
            return Ok(GetDistinctValuesResponse {
                values: sliced,
                is_complete,
                from_cache: true,
            });
        }
    }

    let tbl = req.table_name.clone();
    let col = req.column_id.clone();
    let (values, is_complete) = pool
        .eval_ui_conn(move |conn| query_distinct_values_on_conn(conn, &tbl, &col, out_limit))
        .await?;

    pool.stats_cache()
        .insert_distinct(&req.table_name, &req.column_id, values.clone(), is_complete)
        .await;

    Ok(GetDistinctValuesResponse {
        values,
        is_complete,
        from_cache: false,
    })
}

/// Register a derived SQL view (e.g. Regex Column Split `_rx1`) in memory, disk, and live DuckDB session
pub async fn handle_register_derived_view(
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let view_name = payload
        .get("viewName")
        .or_else(|| payload.get("view_name"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing viewName in view:register_derived".to_string())?
        .to_string();
    let base_table = payload
        .get("baseTable")
        .or_else(|| payload.get("base_table"))
        .or_else(|| payload.get("parentTable"))
        .or_else(|| payload.get("parent_table"))
        .and_then(|v| v.as_str())
        .unwrap_or("main_table")
        .to_string();
    let sql_ddl = payload
        .get("sqlDdl")
        .or_else(|| payload.get("sql_ddl"))
        .or_else(|| payload.get("sql"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing sqlDdl in view:register_derived".to_string())?
        .to_string();
    let source_column = payload
        .get("sourceColumn")
        .or_else(|| payload.get("source_column"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let regex_pattern = payload
        .get("regexPattern")
        .or_else(|| payload.get("regex_pattern"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let pool = state.get_duckdb_pool().await;
    let ddl_exec = sql_ddl.clone();
    pool.eval_ui_conn(move |conn| conn.execute_batch(&ddl_exec).map_err(|e| e.to_string()))
        .await?;

    let project_id = if let Some(parent_pid) = state
        .get_derived_view(&base_table)
        .await
        .and_then(|parent| parent.project_id)
    {
        Some(parent_pid)
    } else {
        let ledger = state.parquet_ledger.read().await;
        let pid = ledger.get_active_project_id().await;
        if pid.is_empty() {
            None
        } else {
            Some(pid)
        }
    };

    let spec = DerivedViewSpec {
        view_name: view_name.clone(),
        base_table,
        sql_ddl,
        source_column,
        regex_pattern,
        created_at_ms: crate::ledger::parquet_ledger::current_time_ms(),
        project_id,
    };
    state.register_derived_view(spec.clone()).await?;

    Ok(json!({
        "success": true,
        "viewName": view_name,
        "spec": spec
    }))
}

/// Retrieve metadata for a registered derived view (or list all registered derived views)
pub async fn handle_get_derived_view(state: &AppState, payload: Value) -> Result<Value, String> {
    if let Some(view_name) = payload
        .get("viewName")
        .or_else(|| payload.get("view_name"))
        .and_then(|v| v.as_str())
    {
        if let Some(spec) = state.get_derived_view(view_name).await {
            return serde_json::to_value(&spec).map_err(|e| e.to_string());
        }
        return Ok(Value::Null);
    }
    let map = state.derived_views.read().await;
    serde_json::to_value(&*map).map_err(|e| e.to_string())
}

fn extract_query_and_pagination(
    payload: &Value,
) -> Result<(QueryRep, Option<i64>, Option<i64>), String> {
    let offset = payload.get("offset").and_then(|v| v.as_i64());
    let limit = payload.get("limit").and_then(|v| v.as_i64());

    let query_val = payload
        .get("queryExp")
        .filter(|v| !v.is_null())
        .or_else(|| payload.get("query").filter(|v| !v.is_null()))
        .or_else(|| payload.get("queryStr").filter(|v| !v.is_null()))
        .or_else(|| payload.get("baseQuery").filter(|v| !v.is_null()))
        .or_else(|| payload.get("base_query").filter(|v| !v.is_null()))
        .or_else(|| payload.get("req").filter(|v| !v.is_null()))
        .unwrap_or(payload);

    let query_rep = QueryExpCompiler::parse_query_exp(query_val)?;
    Ok((query_rep, offset, limit))
}

/// Retrieves the root node metadata for a data source connection
pub async fn handle_get_root_node(
    _app: AppHandle,
    _state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let resource_id = payload
        .get("resourceId")
        .or_else(|| payload.get("filePath"))
        .or_else(|| payload.get("file_path"))
        .or_else(|| {
            payload
                .get("path")
                .and_then(|p| p.get("sourceId"))
                .and_then(|s| s.get("resourceId"))
        })
        .or_else(|| {
            payload
                .get("req")
                .and_then(|r| r.get("path"))
                .and_then(|p| p.get("sourceId"))
                .and_then(|s| s.get("resourceId"))
        })
        .or_else(|| payload.get("engine").and_then(|e| e.get("resourceId")))
        .and_then(|v| v.as_str())
        .unwrap_or(".");

    let path = Path::new(resource_id);
    let display_name = path
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| resource_id.to_string());

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let is_db_container = matches!(ext.as_str(), "duckdb" | "sqlite" | "sqlite3" | "db");
    let is_dir = path.is_dir() || is_db_container;
    let kind = if path.is_dir() {
        "Directory"
    } else if is_db_container {
        "Database"
    } else {
        "File"
    };
    let size = path.metadata().ok().map(|m| m.len());

    Ok(json!({
        "id": ".",
        "kind": kind,
        "displayName": display_name,
        "isContainer": is_dir,
        "fileSizeBytes": size
    }))
}

/// Retrieves child nodes for a directory or multi-table database container (.duckdb / .sqlite)
pub async fn handle_get_children(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let resource_id = payload
        .get("resourceId")
        .or_else(|| payload.get("filePath"))
        .or_else(|| payload.get("file_path"))
        .or_else(|| {
            payload
                .get("path")
                .and_then(|p| p.get("sourceId"))
                .and_then(|s| s.get("resourceId"))
        })
        .or_else(|| payload.get("engine").and_then(|e| e.get("resourceId")))
        .and_then(|v| v.as_str())
        .unwrap_or(".");

    let path = Path::new(resource_id);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    if path.is_file() && matches!(ext.as_str(), "duckdb" | "sqlite" | "sqlite3" | "db") {
        let pool = state.get_duckdb_pool().await;
        let safe_db = resource_id.replace('\\', "/").replace('\'', "''");
        let is_sqlite = ext != "duckdb";
        let hash = compute_cache_hash(resource_id, 0, 0);
        let alias = format!("cat_{:08x}", hash);
        let tables = pool
            .eval_ui_conn(move |conn| {
                if is_sqlite {
                    let _ = conn.execute_batch("INSTALL sqlite; LOAD sqlite;");
                    let _ = conn.execute_batch(&format!(
                        "ATTACH IF NOT EXISTS '{}' AS \"{}\" (TYPE SQLITE, READ_ONLY);",
                        safe_db, alias
                    ));
                } else {
                    let _ = conn.execute_batch(&format!(
                        "ATTACH IF NOT EXISTS '{}' AS \"{}\" (READ_ONLY);",
                        safe_db, alias
                    ));
                }
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT table_name FROM information_schema.tables WHERE table_catalog = '{}' ORDER BY table_name;",
                        alias
                    ))
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                while let Ok(Some(r)) = rows.next() {
                    if let Ok(name) = r.get::<_, String>(0) {
                        out.push(json!({
                            "id": name,
                            "kind": "Table",
                            "displayName": name,
                            "isContainer": false
                        }));
                    }
                }
                Ok(out)
            })
            .await
            .unwrap_or_default();
        return Ok(json!(tables));
    }

    if path.is_dir() {
        let mut children = Vec::new();
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                let p = entry.path();
                let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
                let is_entry_dir = p.is_dir();
                let kind = if is_entry_dir { "Directory" } else { "File" };
                let size = entry.metadata().ok().map(|m| m.len());
                children.push(json!({
                    "id": name,
                    "kind": kind,
                    "displayName": name,
                    "isContainer": is_entry_dir,
                    "fileSizeBytes": size
                }));
            }
        }
        Ok(json!(children))
    } else {
        Ok(json!([]))
    }
}

const MAX_SUMMARIZE_COLUMNS: usize = 100;

#[derive(Clone)]
pub(crate) enum WorkerViewSource {
    Parquet {
        view_name: String,
        parquet_path: PathBuf,
    },
    DerivedDdl {
        sql_ddl: String,
    },
}

pub(crate) fn collect_referenced_tables(rep: &QueryRep, out: &mut Vec<String>) {
    match rep {
        QueryRep::Table { table_name } => {
            if !out.contains(table_name) {
                out.push(table_name.clone());
            }
        }
        QueryRep::Sql { .. } => {}
        QueryRep::Project { from, .. }
        | QueryRep::Filter { from, .. }
        | QueryRep::GroupBy { from, .. }
        | QueryRep::Sort { from, .. }
        | QueryRep::Extend { from, .. }
        | QueryRep::MapColumns { from, .. }
        | QueryRep::MapColumnsByIndex { from, .. } => {
            collect_referenced_tables(from, out);
        }
        QueryRep::Join { lhs, rhs, .. } => {
            collect_referenced_tables(lhs, out);
            collect_referenced_tables(rhs, out);
        }
        QueryRep::Concat { from, target } => {
            collect_referenced_tables(from, out);
            collect_referenced_tables(target, out);
        }
    }
}

fn resolve_worker_view_source_rec<'a>(
    state: &'a AppState,
    name: &'a str,
    visited: &'a mut std::collections::HashSet<String>,
    visiting: &'a mut std::collections::HashSet<String>,
    ordered: &'a mut Vec<WorkerViewSource>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send + 'a>> {
    Box::pin(async move {
        if visited.contains(name) {
            return true;
        }
        if !visiting.insert(name.to_string()) {
            return false;
        }

        let ok = if let Some(derived) = state.get_derived_view(name).await {
            let base_ok = resolve_worker_view_source_rec(
                state,
                &derived.base_table,
                visited,
                visiting,
                ordered,
            )
            .await;
            if base_ok {
                ordered.push(WorkerViewSource::DerivedDdl {
                    sql_ddl: derived.sql_ddl,
                });
                true
            } else {
                false
            }
        } else if let Some(pq_path) = state.get_view_parquet_path(name).await {
            if pq_path.exists() {
                ordered.push(WorkerViewSource::Parquet {
                    view_name: name.to_string(),
                    parquet_path: pq_path,
                });
                true
            } else {
                false
            }
        } else {
            false
        };

        visiting.remove(name);
        if ok {
            visited.insert(name.to_string());
        }
        ok
    })
}

pub(crate) async fn resolve_worker_view_sources(
    state: &AppState,
    tables: &[String],
) -> Option<Vec<WorkerViewSource>> {
    if tables.is_empty() {
        return None;
    }

    let mut visited = std::collections::HashSet::new();
    let mut visiting = std::collections::HashSet::new();
    let mut ordered = Vec::new();

    for tbl in tables {
        if !resolve_worker_view_source_rec(state, tbl, &mut visited, &mut visiting, &mut ordered)
            .await
        {
            return None;
        }
    }

    Some(ordered)
}

pub(crate) fn apply_worker_view_sources_on_conn(
    conn: &duckdb::Connection,
    sources: Vec<WorkerViewSource>,
) -> Result<(), String> {
    for src in sources {
        match src {
            WorkerViewSource::Parquet {
                view_name,
                parquet_path,
            } => {
                let safe_pq = parquet_path
                    .to_string_lossy()
                    .replace('\\', "/")
                    .replace('\'', "''");
                let src_expr = if is_evtx_parquet_schema(conn, &safe_pq) {
                    build_evtx_parquet_projection(&safe_pq)
                } else {
                    format!("read_parquet('{}')", safe_pq)
                };
                let ddl = format!(
                    "CREATE OR REPLACE VIEW {} AS SELECT * FROM {};",
                    QueryExpCompiler::quote_ident(&view_name),
                    src_expr
                );
                conn.execute_batch(&ddl).map_err(|e| e.to_string())?;
            }
            WorkerViewSource::DerivedDdl { sql_ddl } => {
                conn.execute_batch(&sql_ddl).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

fn is_evtx_parquet_schema(conn: &duckdb::Connection, safe_pq: &str) -> bool {
    let sql = format!("DESCRIBE SELECT * FROM read_parquet('{}') LIMIT 0;", safe_pq);
    let mut cols = std::collections::HashSet::new();
    if let Ok(mut stmt) = conn.prepare(&sql) {
        if let Ok(mut rows) = stmt.query([]) {
            while let Ok(Some(row)) = rows.next() {
                if let Ok(name) = row.get::<_, String>(0) {
                    cols.insert(name);
                }
            }
        }
    }
    cols.contains("record_id")
        && cols.contains("level_name")
        && cols.contains("event_data")
        && cols.contains("binary")
}

fn execute_summarize_on_conn(
    conn: &duckdb::Connection,
    sum_sql: &str,
) -> Result<(ColumnStatsMap, Option<i64>), String> {
    let mut stmt = conn.prepare(sum_sql).map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut stats_map = ColumnStatsMap::new();
    let mut row_count_opt: Option<i64> = None;

    while let Ok(Some(row)) = rows.next() {
        let col_name: String = row.get(0).unwrap_or_default();
        let col_type: String =
            row.get::<usize, String>(1).unwrap_or_default().to_uppercase();
        let min_s: Option<String> = row.get(2).ok();
        let max_s: Option<String> = row.get(3).ok();
        let approx_unique: Option<i64> = row.get(4).ok();
        let count: i64 = row.get(9).unwrap_or(0);
        let null_pct_raw: Option<f64> = row
            .get::<_, f64>(10)
            .ok()
            .or_else(|| {
                row.get::<_, String>(10)
                    .ok()
                    .and_then(|s| s.trim_end_matches('%').parse::<f64>().ok())
            });

        if row_count_opt.is_none() {
            row_count_opt = Some(count);
        }
        let pct_null = null_pct_raw.map(|p| p / 100.0);
        let min_num = min_s.as_deref().and_then(|s| s.parse::<f64>().ok());
        let max_num = max_s.as_deref().and_then(|s| s.parse::<f64>().ok());

        let is_num = col_type.contains("INT")
            || col_type.contains("DOUBLE")
            || col_type.contains("FLOAT")
            || col_type.contains("DECIMAL")
            || col_type.contains("REAL");

        let dto = if is_num {
            ColumnStatsDto::Numeric {
                min: min_num,
                max: max_num,
                approx_unique,
                count,
                pct_null,
            }
        } else {
            ColumnStatsDto::Text {
                min: min_num,
                max: max_num,
                approx_unique,
                count,
                pct_null,
            }
        };
        stats_map.insert(col_name, dto);
    }
    Ok((stats_map, row_count_opt))
}

/// Computes and caches column statistics using DuckDB `SUMMARIZE` when `StatsCache` misses.
/// Isolates `SUMMARIZE` onto a worker connection for parquet-backed views and caps wide tables
/// to at most `MAX_SUMMARIZE_COLUMNS` (100) columns unless explicit `columns` are requested.
pub async fn handle_get_column_stats_map(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    get_column_stats_map_with_state(state, payload).await
}

/// Core column stats implementation testable without `AppHandle`.
pub async fn get_column_stats_map_with_state(
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let pool = state.get_duckdb_pool().await;
    if let Ok((query_rep, _, _)) = extract_query_and_pagination(&payload) {
        ensure_referenced_view_exists(state, &query_rep).await;

        let requested_columns: Option<Vec<String>> = payload
            .get("columns")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.as_str().map(|s| s.to_string()))
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<String>>()
            })
            .filter(|cols| !cols.is_empty());

        let schema_cols = resolve_query_schema_col_types(state, &query_rep).await;
        let base_cache_key = match &query_rep {
            QueryRep::Table { table_name } => table_name.clone(),
            other => QueryExpCompiler::compile_with_schema(other, schema_cols.as_ref(), None, None)
                .unwrap_or_default(),
        };

        if !base_cache_key.is_empty() {
            let cache_key = if let Some(ref cols) = requested_columns {
                let cols_json = serde_json::to_string(cols).unwrap_or_default();
                format!("{}::cols:{}", base_cache_key, cols_json)
            } else {
                base_cache_key
            };

            if let Some(stats) = pool.stats_cache().get(&cache_key).await {
                return serde_json::to_value(&stats).map_err(|e| e.to_string());
            }

            if let Ok(base_sql) =
                QueryExpCompiler::compile_with_schema(&query_rep, schema_cols.as_ref(), None, None)
            {
                let schema_target = match &query_rep {
                    QueryRep::Table { table_name } => table_name.clone(),
                    _ => base_sql.clone(),
                };
                let schema_dto = pool.eval_schema(schema_target).await.unwrap_or_else(|_| {
                    crate::engine::schema_mapper::SchemaDto {
                        dialect: "duckdb".to_string(),
                        columns: Vec::new(),
                        column_metadata: std::collections::HashMap::new(),
                        column_types: std::collections::HashMap::new(),
                    }
                });

                let target_cols: Vec<String> = if let Some(ref explicit) = requested_columns {
                    if schema_dto.columns.is_empty() {
                        explicit.clone()
                    } else {
                        let valid: std::collections::HashSet<&str> =
                            schema_dto.columns.iter().map(|s| s.as_str()).collect();
                        explicit
                            .iter()
                            .filter(|c| valid.contains(c.as_str()))
                            .cloned()
                            .collect()
                    }
                } else if schema_dto.columns.len() > MAX_SUMMARIZE_COLUMNS {
                    schema_dto.columns[..MAX_SUMMARIZE_COLUMNS].to_vec()
                } else {
                    schema_dto.columns.clone()
                };

                if requested_columns.is_some()
                    && !schema_dto.columns.is_empty()
                    && target_cols.is_empty()
                {
                    return Ok(json!({}));
                }

                let select_cols = if target_cols.is_empty() {
                    "*".to_string()
                } else {
                    target_cols
                        .iter()
                        .map(|c| QueryExpCompiler::quote_ident(c))
                        .collect::<Vec<_>>()
                        .join(", ")
                };

                let sum_sql =
                    format!("SUMMARIZE SELECT {} FROM ({}) AS _sum_src;", select_cols, base_sql);

                let mut referenced_tables = Vec::new();
                collect_referenced_tables(&query_rep, &mut referenced_tables);
                let worker_sources = resolve_worker_view_sources(state, &referenced_tables).await;

                let computed_res = if let Some(sources) = worker_sources {
                    let sum_sql_worker = sum_sql.clone();
                    pool.run_read_worker_task(move |conn| {
                        apply_worker_view_sources_on_conn(conn, sources)?;
                        execute_summarize_on_conn(conn, &sum_sql_worker)
                    })
                    .await
                } else {
                    // Fallback to ui_conn only for attached .duckdb / .sqlite or raw SQL without parquet backing
                    pool.eval_ui_conn(move |conn| execute_summarize_on_conn(conn, &sum_sql))
                        .await
                };

                if let Ok((stats_map, rc)) = computed_res {
                    pool.stats_cache()
                        .insert(cache_key, stats_map.clone(), rc)
                        .await;
                    return serde_json::to_value(&stats_map).map_err(|e| e.to_string());
                }
            }
        }
    }
    Ok(json!({}))
}

fn find_numeric_cols_needing_finite_bounds(
    schema: &crate::engine::schema_mapper::SchemaDto,
    stats_map: &ColumnStatsMap,
    requested_columns: Option<&[String]>,
) -> Vec<String> {
    let requested_set: Option<std::collections::HashSet<&str>> =
        requested_columns.map(|cols| cols.iter().map(|s| s.as_str()).collect());
    let candidate_cols: &[String] = if requested_columns.is_none()
        && schema.columns.len() > MAX_SUMMARIZE_COLUMNS
    {
        &schema.columns[..MAX_SUMMARIZE_COLUMNS]
    } else {
        &schema.columns
    };

    let mut cols = Vec::new();
    for col_id in candidate_cols {
        if let Some(ref filter) = requested_set {
            if !filter.contains(col_id.as_str()) {
                continue;
            }
        }
        let is_numeric = schema
            .column_types
            .get(col_id)
            .map(|kind| kind == "integer" || kind == "real")
            .unwrap_or(true);
        if !is_numeric {
            continue;
        }
        match stats_map.get(col_id) {
            None => {
                // SUMMARIZE may fail when a DOUBLE column contains NaN/Infinity; recover bounds directly.
                cols.push(col_id.clone());
            }
            Some(ColumnStatsDto::Numeric {
                min,
                max,
                count,
                pct_null,
                ..
            }) => {
                let all_null = pct_null.map(|p| p >= 1.0).unwrap_or(false);
                let needs_bounds = *count > 0
                    && !all_null
                    && (min.map(|v| !v.is_finite()).unwrap_or(true)
                        || max.map(|v| !v.is_finite()).unwrap_or(true));
                if needs_bounds {
                    cols.push(col_id.clone());
                }
            }
            Some(ColumnStatsDto::Text { .. }) => {}
        }
    }
    cols
}

fn execute_finite_bounds_on_conn(
    conn: &duckdb::Connection,
    base_sql: &str,
    cols: &[String],
) -> Result<(i64, Vec<(String, Option<f64>, Option<f64>, Option<f64>)>), String> {
    let clean_base = base_sql.trim().trim_end_matches(';');
    let mut select_exprs = Vec::with_capacity(1 + cols.len() * 3);
    select_exprs.push("COUNT(*)::BIGINT".to_string());
    for c in cols {
        let q = QueryExpCompiler::quote_ident(c);
        select_exprs.push(format!(
            "MIN(CASE WHEN {q} IS NOT NULL AND ISFINITE(CAST({q} AS DOUBLE)) THEN CAST({q} AS DOUBLE) END)",
            q = q
        ));
        select_exprs.push(format!(
            "MAX(CASE WHEN {q} IS NOT NULL AND ISFINITE(CAST({q} AS DOUBLE)) THEN CAST({q} AS DOUBLE) END)",
            q = q
        ));
        select_exprs.push(format!("COUNT(CASE WHEN {q} IS NULL THEN 1 END)::BIGINT", q = q));
    }
    let sql = format!("SELECT {} FROM ({}) AS _hb", select_exprs.join(", "), clean_base);
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(cols.len());
    let mut total_count = 0_i64;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        total_count = row.get::<_, i64>(0).unwrap_or(0);
        for (idx, col_id) in cols.iter().enumerate() {
            let base_i = 1 + idx * 3;
            let min_val = row
                .get::<_, Option<f64>>(base_i)
                .ok()
                .flatten()
                .filter(|v| v.is_finite());
            let max_val = row
                .get::<_, Option<f64>>(base_i + 1)
                .ok()
                .flatten()
                .filter(|v| v.is_finite());
            let null_count = row.get::<_, i64>(base_i + 2).unwrap_or(0);
            let pct_null = if total_count > 0 {
                Some(null_count as f64 / total_count as f64)
            } else {
                Some(0.0)
            };
            out.push((col_id.clone(), min_val, max_val, pct_null));
        }
    }
    Ok((total_count, out))
}

fn execute_histogram_union_on_conn(
    conn: &duckdb::Connection,
    sql: &str,
) -> Result<Vec<HistogramBinRow>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows_iter = stmt.query([]).map_err(|e| e.to_string())?;
    let mut collected = Vec::new();
    while let Some(row) = rows_iter.next().map_err(|e| e.to_string())? {
        let col_name: String = row.get(0).map_err(|e| e.to_string())?;
        let bin: Option<f64> = match row.get_ref(1) {
            Ok(ValueRef::Null) | Err(_) => None,
            Ok(ValueRef::TinyInt(v)) => Some(v as f64),
            Ok(ValueRef::SmallInt(v)) => Some(v as f64),
            Ok(ValueRef::Int(v)) => Some(v as f64),
            Ok(ValueRef::BigInt(v)) => Some(v as f64),
            Ok(ValueRef::HugeInt(v)) => Some(v as f64),
            Ok(ValueRef::UTinyInt(v)) => Some(v as f64),
            Ok(ValueRef::USmallInt(v)) => Some(v as f64),
            Ok(ValueRef::UInt(v)) => Some(v as f64),
            Ok(ValueRef::UBigInt(v)) => Some(v as f64),
            Ok(ValueRef::Float(v)) => Some(v as f64),
            Ok(ValueRef::Double(v)) => Some(v),
            Ok(_) => row.get::<_, Option<i64>>(1).ok().flatten().map(|b| b as f64),
        };
        let bin_count: i64 = row.get(2).unwrap_or(0);
        collected.push(HistogramBinRow::new(col_name, bin, bin_count));
    }
    Ok(collected)
}

/// Core numeric column histogram implementation testable without `tauri::State`.
pub async fn get_column_histograms_with_state(
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let (query_rep, _, _) = extract_query_and_pagination(&payload)?;
    ensure_referenced_view_exists(state, &query_rep).await;

    let requested_columns: Option<Vec<String>> = payload
        .get("columns")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.to_string()))
                .filter(|s| !s.is_empty())
                .collect::<Vec<String>>()
        })
        .filter(|cols| !cols.is_empty());

    let mut referenced_tables = Vec::new();
    collect_referenced_tables(&query_rep, &mut referenced_tables);

    let schema_cols = resolve_query_schema_col_types(state, &query_rep).await;
    let base_cache_key = match &query_rep {
        QueryRep::Table { table_name } => table_name.clone(),
        other => QueryExpCompiler::compile_with_schema(other, schema_cols.as_ref(), None, None)
            .unwrap_or_default(),
    };

    let cache_key = if !base_cache_key.is_empty() {
        if let Some(ref cols) = requested_columns {
            let cols_json = serde_json::to_string(cols).unwrap_or_default();
            Some(format!("{}::cols:{}", base_cache_key, cols_json))
        } else {
            Some(base_cache_key)
        }
    } else {
        None
    };

    let pool = state.get_duckdb_pool().await;
    if let Some(ref key) = cache_key {
        if let Some(cached) = pool.stats_cache().get_histogram(key).await {
            return serde_json::to_value(&cached)
                .map_err(|e| format!("Histogram serialization error: {}", e));
        }
    }

    let stats_val = get_column_stats_map_with_state(state, payload).await?;
    let mut stats_map: ColumnStatsMap = serde_json::from_value(stats_val)
        .map_err(|e| format!("Failed to parse column stats map: {}", e))?;

    let base_sql =
        QueryExpCompiler::compile_with_schema(&query_rep, schema_cols.as_ref(), None, None)?;
    let schema_target = match &query_rep {
        QueryRep::Table { table_name } => table_name.clone(),
        _ => base_sql.clone(),
    };
    let schema_dto = pool.eval_schema(schema_target).await?;

    let worker_sources = resolve_worker_view_sources(state, &referenced_tables).await;

    // Recover finite [min, max] bounds if DuckDB SUMMARIZE failed or produced NaN/Infinity
    let needs_bounds_cols =
        find_numeric_cols_needing_finite_bounds(&schema_dto, &stats_map, requested_columns.as_deref());
    if !needs_bounds_cols.is_empty() {
        let (total_count, recovered) = if let Some(sources) = worker_sources.clone() {
            let base_sql_worker = base_sql.clone();
            let cols_worker = needs_bounds_cols.clone();
            pool.run_read_worker_task(move |conn| {
                apply_worker_view_sources_on_conn(conn, sources)?;
                execute_finite_bounds_on_conn(conn, &base_sql_worker, &cols_worker)
            })
            .await?
        } else {
            let base_sql_ui = base_sql.clone();
            let cols_ui = needs_bounds_cols.clone();
            pool.eval_ui_conn(move |conn| execute_finite_bounds_on_conn(conn, &base_sql_ui, &cols_ui))
                .await?
        };
        for (col_id, finite_min, finite_max, fallback_pct_null) in recovered {
            match stats_map.get_mut(&col_id) {
                Some(ColumnStatsDto::Numeric { min, max, .. }) => {
                    *min = finite_min;
                    *max = finite_max;
                }
                _ => {
                    stats_map.insert(
                        col_id,
                        ColumnStatsDto::Numeric {
                            min: finite_min,
                            max: finite_max,
                            approx_unique: None,
                            count: total_count,
                            pct_null: fallback_pct_null,
                        },
                    );
                }
            }
        }
    }

    let plans = plan_histogram_columns(&schema_dto, &stats_map, requested_columns.as_deref());
    let Some(union_sql) = build_histogram_union_sql(&base_sql, &plans) else {
        let empty: HashMap<String, NumericColumnHistogramDto> = HashMap::new();
        if let Some(key) = cache_key {
            pool.stats_cache()
                .insert_histogram(key, empty.clone(), referenced_tables)
                .await;
        }
        return serde_json::to_value(&empty)
            .map_err(|e| format!("Histogram serialization error: {}", e));
    };

    let rows = if let Some(sources) = worker_sources {
        let sql_worker = union_sql.clone();
        pool.run_read_worker_task(move |conn| {
            apply_worker_view_sources_on_conn(conn, sources)?;
            execute_histogram_union_on_conn(conn, &sql_worker)
        })
        .await?
    } else {
        // Fallback to ui_conn for attached .duckdb / .sqlite or raw SQL without parquet backing
        pool.eval_ui_conn(move |conn| execute_histogram_union_on_conn(conn, &union_sql))
            .await?
    };

    let histograms = assemble_histograms(&plans, &rows);
    if let Some(key) = cache_key {
        pool.stats_cache()
            .insert_histogram(key, histograms.clone(), referenced_tables)
            .await;
    }

    serde_json::to_value(&histograms)
        .map_err(|e| format!("Histogram serialization error: {}", e))
}

/// Computes and caches numeric column histograms (`pulex:get_column_histograms`) in 1 IPC.
pub async fn handle_get_column_histograms(
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    get_column_histograms_with_state(&state, payload).await
}

#[cfg(test)]
fn duckdb_value_ref_to_json(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Boolean(b) => json!(b),
        ValueRef::TinyInt(n) => json!(n),
        ValueRef::SmallInt(n) => json!(n),
        ValueRef::Int(n) => json!(n),
        ValueRef::BigInt(n) => json!(n),
        ValueRef::HugeInt(n) => json!(n.to_string()),
        ValueRef::UTinyInt(n) => json!(n),
        ValueRef::USmallInt(n) => json!(n),
        ValueRef::UInt(n) => json!(n),
        ValueRef::UBigInt(n) => json!(n),
        ValueRef::Float(f) => json!(f),
        ValueRef::Double(f) => json!(f),
        ValueRef::Decimal(d) => json!(d.to_string()),
        ValueRef::Timestamp(_, micros) => json!(micros),
        ValueRef::Text(bytes) => json!(String::from_utf8_lossy(bytes).to_string()),
        ValueRef::Blob(bytes) => {
            let hex: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();
            json!(format!("0x{}", hex))
        }
        ValueRef::Date32(days) => json!(days),
        ValueRef::Time64(_, t) => json!(t),
        other => json!(format!("{:?}", other)),
    }
}

fn is_ddl_or_command_sql(sql: &str) -> bool {
    let trimmed = sql.trim_start();
    let first_word = trimmed
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    matches!(
        first_word.as_str(),
        "CREATE"
            | "DROP"
            | "ALTER"
            | "ATTACH"
            | "DETACH"
            | "USE"
            | "SET"
            | "RESET"
            | "LOAD"
            | "INSTALL"
            | "COPY"
            | "INSERT"
            | "UPDATE"
            | "DELETE"
            | "TRUNCATE"
            | "BEGIN"
            | "COMMIT"
            | "ROLLBACK"
            | "CHECKPOINT"
    )
}

/// Core synchronous executor for `toad:run_sql` on a DuckDB connection.
/// Executes DDL statements via `execute_batch` and always executes `stmt.query([])`
/// BEFORE inspecting `column_names()` (DuckDB 1.2.2 panics if `column_names()` is called before execution).
#[cfg(test)]
fn execute_run_sql_on_conn(conn: &duckdb::Connection, sql_str: &str) -> Result<Value, String> {
    if is_ddl_or_command_sql(sql_str) {
        conn.execute_batch(sql_str).map_err(|e| e.to_string())?;
        return Ok(Value::Array(Vec::new()));
    }

    let mut stmt = conn.prepare(sql_str).map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let col_names: Vec<String> = rows
        .as_ref()
        .map(|s| {
            let count = s.column_count();
            if count > 0 {
                s.column_names().into_iter().map(|c| c.to_string()).collect()
            } else {
                Vec::new()
            }
        })
        .unwrap_or_default();

    let mut results = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut row_map = serde_json::Map::new();
        for (i, col_name) in col_names.iter().enumerate() {
            let val = match row.get_ref(i) {
                Ok(vref) => duckdb_value_ref_to_json(vref),
                Err(_) => Value::Null,
            };
            row_map.insert(col_name.clone(), val);
        }
        results.push(Value::Object(row_map));
    }
    Ok(Value::Array(results))
}

fn format_decimal_i128(val: i128, scale: i8) -> String {
    if scale <= 0 {
        return if scale == 0 {
            val.to_string()
        } else {
            format!("{}{}", val, "0".repeat((-scale) as usize))
        };
    }
    let s = scale as usize;
    let neg = val < 0;
    let abs = val.unsigned_abs().to_string();
    let body = if abs.len() <= s {
        format!("0.{}{}", "0".repeat(s - abs.len()), abs)
    } else {
        let split = abs.len() - s;
        format!("{}.{}", &abs[..split], &abs[split..])
    };
    if neg {
        format!("-{}", body)
    } else {
        body
    }
}

fn format_decimal_str_with_scale(raw_int: String, scale: i8) -> String {
    if scale <= 0 {
        return if scale == 0 {
            raw_int
        } else {
            format!("{}{}", raw_int, "0".repeat((-scale) as usize))
        };
    }
    let s = scale as usize;
    let (neg, abs) = if let Some(rest) = raw_int.strip_prefix('-') {
        (true, rest)
    } else {
        (false, raw_int.as_str())
    };
    let body = if abs.len() <= s {
        format!("0.{}{}", "0".repeat(s - abs.len()), abs)
    } else {
        let split = abs.len() - s;
        format!("{}.{}", &abs[..split], &abs[split..])
    };
    if neg {
        format!("-{}", body)
    } else {
        body
    }
}

fn bytes_to_hex_json(bytes: &[u8]) -> Value {
    let hex: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();
    json!(format!("0x{}", hex))
}

fn arrow_cell_to_json(col: &dyn Array, row: usize) -> Value {
    if col.is_null(row) {
        return Value::Null;
    }
    match col.data_type() {
        DataType::Null => Value::Null,
        DataType::Boolean => col
            .as_any()
            .downcast_ref::<BooleanArray>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Int8 => col
            .as_any()
            .downcast_ref::<Int8Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Int16 => col
            .as_any()
            .downcast_ref::<Int16Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Int32 => col
            .as_any()
            .downcast_ref::<Int32Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Int64 => col
            .as_any()
            .downcast_ref::<Int64Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::UInt8 => col
            .as_any()
            .downcast_ref::<UInt8Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::UInt16 => col
            .as_any()
            .downcast_ref::<UInt16Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::UInt32 => col
            .as_any()
            .downcast_ref::<UInt32Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::UInt64 => col
            .as_any()
            .downcast_ref::<UInt64Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Float16 => col
            .as_any()
            .downcast_ref::<Float16Array>()
            .map(|a| {
                let f = a.value(row).to_f64();
                if f.is_finite() {
                    json!(f)
                } else {
                    json!(f.to_string())
                }
            })
            .unwrap_or(Value::Null),
        DataType::Float32 => col
            .as_any()
            .downcast_ref::<Float32Array>()
            .map(|a| {
                let f = a.value(row);
                if f.is_finite() {
                    json!(f)
                } else {
                    json!(f.to_string())
                }
            })
            .unwrap_or(Value::Null),
        DataType::Float64 => col
            .as_any()
            .downcast_ref::<Float64Array>()
            .map(|a| {
                let f = a.value(row);
                if f.is_finite() {
                    json!(f)
                } else {
                    json!(f.to_string())
                }
            })
            .unwrap_or(Value::Null),
        DataType::Decimal128(_, scale) => col
            .as_any()
            .downcast_ref::<Decimal128Array>()
            .map(|a| json!(format_decimal_i128(a.value(row), *scale)))
            .unwrap_or(Value::Null),
        DataType::Decimal256(_, scale) => col
            .as_any()
            .downcast_ref::<Decimal256Array>()
            .map(|a| json!(format_decimal_str_with_scale(a.value(row).to_string(), *scale)))
            .unwrap_or(Value::Null),
        DataType::Timestamp(unit, _) => match unit {
            TimeUnit::Second => col
                .as_any()
                .downcast_ref::<TimestampSecondArray>()
                .map(|a| json!(a.value(row).saturating_mul(1_000_000)))
                .unwrap_or(Value::Null),
            TimeUnit::Millisecond => col
                .as_any()
                .downcast_ref::<TimestampMillisecondArray>()
                .map(|a| json!(a.value(row).saturating_mul(1_000)))
                .unwrap_or(Value::Null),
            TimeUnit::Microsecond => col
                .as_any()
                .downcast_ref::<TimestampMicrosecondArray>()
                .map(|a| json!(a.value(row)))
                .unwrap_or(Value::Null),
            TimeUnit::Nanosecond => col
                .as_any()
                .downcast_ref::<TimestampNanosecondArray>()
                .map(|a| json!(a.value(row) / 1_000))
                .unwrap_or(Value::Null),
        },
        DataType::Utf8 => col
            .as_any()
            .downcast_ref::<StringArray>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::LargeUtf8 => col
            .as_any()
            .downcast_ref::<LargeStringArray>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Utf8View => col
            .as_any()
            .downcast_ref::<StringViewArray>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Binary => col
            .as_any()
            .downcast_ref::<BinaryArray>()
            .map(|a| bytes_to_hex_json(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::LargeBinary => col
            .as_any()
            .downcast_ref::<LargeBinaryArray>()
            .map(|a| bytes_to_hex_json(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::FixedSizeBinary(_) => col
            .as_any()
            .downcast_ref::<FixedSizeBinaryArray>()
            .map(|a| bytes_to_hex_json(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Date32 => col
            .as_any()
            .downcast_ref::<Date32Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Date64 => col
            .as_any()
            .downcast_ref::<Date64Array>()
            .map(|a| json!(a.value(row)))
            .unwrap_or(Value::Null),
        DataType::Time32(unit) => match unit {
            TimeUnit::Second => col
                .as_any()
                .downcast_ref::<Time32SecondArray>()
                .map(|a| json!(a.value(row)))
                .unwrap_or(Value::Null),
            TimeUnit::Millisecond => col
                .as_any()
                .downcast_ref::<Time32MillisecondArray>()
                .map(|a| json!(a.value(row)))
                .unwrap_or(Value::Null),
            _ => Value::Null,
        },
        DataType::Time64(unit) => match unit {
            TimeUnit::Microsecond => col
                .as_any()
                .downcast_ref::<Time64MicrosecondArray>()
                .map(|a| json!(a.value(row)))
                .unwrap_or(Value::Null),
            TimeUnit::Nanosecond => col
                .as_any()
                .downcast_ref::<Time64NanosecondArray>()
                .map(|a| json!(a.value(row)))
                .unwrap_or(Value::Null),
            _ => Value::Null,
        },
        other => {
            let s = duckdb::arrow::util::display::array_value_to_string(col, row)
                .unwrap_or_else(|_| format!("{:?}", other));
            json!(s)
        }
    }
}

fn arrow_batches_to_json(batches: &[RecordBatch]) -> Result<Value, String> {
    let mut results = Vec::new();
    for batch in batches {
        let schema = batch.schema();
        let fields = schema.fields();
        let num_rows = batch.num_rows();
        let num_cols = batch.num_columns();
        for row_idx in 0..num_rows {
            let mut row_map = serde_json::Map::with_capacity(num_cols);
            for (col_idx, field) in fields.iter().enumerate() {
                let val = arrow_cell_to_json(batch.column(col_idx).as_ref(), row_idx);
                row_map.insert(field.name().clone(), val);
            }
            results.push(Value::Object(row_map));
        }
    }
    Ok(Value::Array(results))
}

fn execute_run_sql_on_ffi_con(
    con: duckdb::ffi::duckdb_connection,
    sql_str: &str,
) -> Result<Value, String> {
    if is_ddl_or_command_sql(sql_str) {
        execute_batch_ffi(con, sql_str)?;
        return Ok(Value::Array(Vec::new()));
    }
    let batches = query_arrow_batches_ffi(con, sql_str)?;
    arrow_batches_to_json(&batches)
}

/// Executes arbitrary SQL query and returns rows as JSON array of objects (supporting all DuckDB types)
pub async fn handle_run_sql(
    _app: AppHandle,
    state: &AppState,
    payload: Value,
) -> Result<Value, String> {
    let sql = payload
        .get("sql")
        .or_else(|| payload.get("sqlQuery"))
        .or_else(|| payload.get("query"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing required 'sql' or 'sqlQuery' field in payload".to_string())?;
    let timeout_ms = extract_timeout_ms(&payload, 30_000);

    let pool = state.get_duckdb_pool().await;
    let sql_str = sql.to_string();
    pool.eval_ui_conn_cancellable(timeout_ms, move |con| {
        execute_run_sql_on_ffi_con(con, &sql_str)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_evtx_parquet_projection_quotes_reserved_binary_keyword() {
        let tmp_dir = std::env::temp_dir().join(format!("pulex_evtx_proj_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&tmp_dir);
        let pq_path = tmp_dir.join("evtx_sample.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");

        let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
        conn.execute_batch(&format!(
            "COPY (SELECT \
                1::BIGINT AS record_id, \
                TIMESTAMP '2026-11-19 10:00:00' AS time_created, \
                4624::INTEGER AS event_id, \
                'Microsoft-Windows-Security-Auditing'::VARCHAR AS provider_name, \
                4::INTEGER AS level, \
                'Security'::VARCHAR AS channel, \
                'HOST01'::VARCHAR AS computer, \
                'S-1-5-18'::VARCHAR AS user_id, \
                '{{}}'::VARCHAR AS payload_json, \
                'Information'::VARCHAR AS level_name, \
                'p1'::VARCHAR AS param1, \
                'p2'::VARCHAR AS param2, \
                'p3'::VARCHAR AS param3, \
                '00FF'::VARCHAR AS \"binary\", \
                '{{}}'::VARCHAR AS event_data, \
                NULL::VARCHAR AS raw_event\
            ) TO '{}' (FORMAT PARQUET);",
            pq_str
        ))
        .expect("write test evtx parquet");

        let proj = build_evtx_parquet_projection(&pq_str);
        assert!(proj.contains("\"binary\" AS \"Binary\""));

        let ddl = format!("CREATE OR REPLACE VIEW \"tbl_evtx_test\" AS SELECT * FROM {};", proj);
        conn.execute_batch(&ddl)
            .expect("EVTX projection view creation must succeed with quoted binary column");

        let binary_val: String = conn
            .query_row("SELECT \"Binary\" FROM \"tbl_evtx_test\" LIMIT 1", [], |r| r.get(0))
            .expect("query Binary column");
        assert_eq!(binary_val, "00FF");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_execute_run_sql_regex_preflight_and_create_view_no_panic() {
        let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
        conn.execute_batch(
            "CREATE TABLE \"tbl_cert\" (URL VARCHAR); \
             INSERT INTO \"tbl_cert\" VALUES ('https://evil.example/a.exe'), ('no-match');",
        )
        .expect("seed table");

        // 1. Preflight SELECT with regexp_extract (exact pattern sent by applyColumnExtraction)
        let preflight_sql = "SELECT 1 FROM (SELECT *, regexp_extract(\"URL\", 'https?://([^/]+)/(.*)', 1) AS \"host\" FROM \"tbl_cert\") _sub WHERE (\"host\" IS NULL OR \"host\" = '') LIMIT 1";
        let preflight_res = execute_run_sql_on_conn(&conn, preflight_sql)
            .expect("preflight SELECT must succeed without DuckDB panic");
        let arr = preflight_res.as_array().expect("JSON array");
        assert_eq!(arr.len(), 1);

        // 2. DDL CREATE OR REPLACE VIEW
        let create_view_sql = "CREATE OR REPLACE VIEW \"tbl_cert_rx1\" AS SELECT *, regexp_extract(\"URL\", 'https?://([^/]+)/(.*)', 1) AS \"host\", regexp_extract(\"URL\", 'https?://([^/]+)/(.*)', 2) AS \"path\" FROM \"tbl_cert\"";
        let ddl_res = execute_run_sql_on_conn(&conn, create_view_sql)
            .expect("CREATE OR REPLACE VIEW must succeed without panic");
        assert_eq!(ddl_res, Value::Array(Vec::new()));

        // 3. Query newly created derived view
        let query_res = execute_run_sql_on_conn(
            &conn,
            "SELECT \"host\", \"path\" FROM \"tbl_cert_rx1\" WHERE \"host\" != ''",
        )
        .expect("SELECT from derived view must succeed");
        let rows = query_res.as_array().expect("rows array");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["host"], json!("evil.example"));
        assert_eq!(rows[0]["path"], json!("a.exe"));
    }

    #[tokio::test]
    async fn test_fast_counter_via_view_parquet_paths_matches_duckdb_count() {
        let tmp_dir =
            std::env::temp_dir().join(format!("pulex_m2_fastcount_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let pq_path = tmp_dir.join("sample_events.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        {
            let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
            conn.execute_batch(&format!(
                "COPY (SELECT range AS id, 'evt_' || range::VARCHAR AS msg FROM range(125)) TO '{}' (FORMAT PARQUET);",
                pq_str
            ))
            .expect("write sample parquet");
        }

        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let tbl_val = get_table_name_with_state(
            &state,
            json!({ "filePath": pq_path.to_string_lossy().to_string() }),
        )
        .await
        .expect("get_table_name_with_state should succeed");
        let view_name = tbl_val
            .as_str()
            .expect("view name string")
            .to_string();

        assert_eq!(
            state.get_view_parquet_path(&view_name).await,
            Some(pq_path.clone())
        );
        assert_eq!(
            state.get_view_parquet_path("main_table").await,
            Some(pq_path.clone())
        );

        let count_val = row_count_with_state(
            &state,
            json!({
                "query": {
                    "operator": "table",
                    "tableName": view_name
                }
            }),
        )
        .await
        .expect("row_count_with_state should succeed");
        assert_eq!(count_val["rowCount"], json!(125));

        // Prove FastCounter path is used via view_parquet_paths even without a DuckDB view
        state
            .register_view_parquet_path("tbl_fast_only".to_string(), pq_path.clone())
            .await;
        let fast_only_val = row_count_with_state(
            &state,
            json!({
                "query": {
                    "operator": "table",
                    "tableName": "tbl_fast_only"
                }
            }),
        )
        .await
        .expect("FastCounter resolution via view_parquet_paths should succeed without view");
        assert_eq!(fast_only_val["rowCount"], json!(125));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_summarize_caps_wide_table_at_100_columns_and_supports_explicit_columns() {
        let tmp_dir =
            std::env::temp_dir().join(format!("pulex_m2_summarize_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let pq_path = tmp_dir.join("wide_120_cols.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let col_exprs: Vec<String> = (0..120)
            .map(|i| format!("(range + {})::BIGINT AS \"c{}\"", i, i))
            .collect();
        {
            let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
            conn.execute_batch(&format!(
                "COPY (SELECT {} FROM range(10)) TO '{}' (FORMAT PARQUET);",
                col_exprs.join(", "),
                pq_str
            ))
            .expect("write 120-column parquet");
        }

        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let tbl_val = get_table_name_with_state(
            &state,
            json!({ "filePath": pq_path.to_string_lossy().to_string() }),
        )
        .await
        .expect("get_table_name_with_state should succeed");
        let view_name = tbl_val.as_str().expect("view name string").to_string();

        // 1. Default SUMMARIZE without explicit columns caps at 100 columns
        let default_stats = get_column_stats_map_with_state(
            &state,
            json!({
                "query": {
                    "operator": "table",
                    "tableName": view_name
                }
            }),
        )
        .await
        .expect("default SUMMARIZE should succeed");
        let default_obj = default_stats.as_object().expect("stats JSON object");
        assert_eq!(
            default_obj.len(),
            100,
            "Default SUMMARIZE on 120-col table must cap at 100 columns"
        );
        assert!(default_obj.contains_key("c0"));
        assert!(default_obj.contains_key("c99"));
        assert!(!default_obj.contains_key("c100"));

        // 2. Explicit columns request bypasses the first-100 slice and avoids cache collision
        let explicit_stats = get_column_stats_map_with_state(
            &state,
            json!({
                "query": {
                    "operator": "table",
                    "tableName": view_name
                },
                "columns": ["c105", "c119"]
            }),
        )
        .await
        .expect("explicit-columns SUMMARIZE should succeed");
        let explicit_obj = explicit_stats
            .as_object()
            .expect("explicit stats JSON object");
        assert_eq!(explicit_obj.len(), 2);
        assert!(explicit_obj.contains_key("c105"));
        assert!(explicit_obj.contains_key("c119"));

        // 3. Re-querying default still returns the cached 100-column entry
        let cached_default = get_column_stats_map_with_state(
            &state,
            json!({
                "query": {
                    "operator": "table",
                    "tableName": view_name
                }
            }),
        )
        .await
        .expect("cached default SUMMARIZE should succeed");
        assert_eq!(cached_default.as_object().unwrap().len(), 100);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_row_count_auto_heals_stale_view_after_project_cache_move() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_stale_view_heal_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let old_dir = tmp_dir.join("temp").join("rp2i6");
        let new_dir = tmp_dir.join("temp").join("rptme");
        std::fs::create_dir_all(&old_dir).unwrap();
        std::fs::create_dir_all(&new_dir).unwrap();
        let old_pq = old_dir.join("test_all_cached_17f24271.parquet");
        let new_pq = new_dir.join("test_all_cached_17f24271.parquet");

        // Write a valid 7-row Parquet file in the NEW project directory
        let new_pq_str = new_pq.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn({
            let dst = new_pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "COPY (SELECT range AS id FROM range(7)) TO '{}' (FORMAT PARQUET);",
                    dst
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .expect("write live parquet");

        // Seed old_pq so DuckDB allows creating the view, then remove old_dir to simulate project deletion
        std::fs::copy(&new_pq, &old_pq).expect("seed old parquet");
        let old_pq_str = old_pq.to_string_lossy().replace('\\', "/").replace('\'', "''");
        pool.eval_ui_conn(move |conn| {
            conn.execute_batch(&format!(
                "CREATE OR REPLACE VIEW \"tbl_17f24271\" AS SELECT * FROM read_parquet('{}');",
                old_pq_str
            ))
            .map_err(|e| e.to_string())
        })
        .await
        .expect("create stale view");
        state
            .register_view_parquet_path("tbl_17f24271".to_string(), old_pq.clone())
            .await;
        std::fs::remove_dir_all(&old_dir).expect("delete old project cache dir");

        // row_count_with_state must detect the missing old file, auto-rebind to temp/rptme/, and return 7
        let res = row_count_with_state(
            &state,
            json!({
                "query": {
                    "operator": "table",
                    "tableName": "tbl_17f24271"
                }
            }),
        )
        .await
        .expect("row_count_with_state must self-heal stale view");
        assert_eq!(res["rowCount"], json!(7));
        assert_eq!(
            state.get_view_parquet_path("tbl_17f24271").await,
            Some(new_pq)
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_get_distinct_values_caching_and_invalidation_on_rebind() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_distinct_rebind_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let pq_path = tmp_dir.join("events.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        {
            let conn = duckdb::Connection::open_in_memory().unwrap();
            conn.execute_batch(&format!(
                "COPY (SELECT 'err' AS level UNION ALL SELECT 'warn' UNION ALL SELECT NULL) TO '{}' (FORMAT PARQUET);",
                pq_str
            ))
            .unwrap();
        }

        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let tbl_val = get_table_name_with_state(
            &state,
            json!({ "filePath": pq_path.to_string_lossy().to_string() }),
        )
        .await
        .unwrap();
        let view_name = tbl_val.as_str().unwrap().to_string();

        let r1 = get_distinct_values_with_state(
            &state,
            json!({ "table_name": view_name, "column_id": "level" }),
        )
        .await
        .unwrap();
        assert_eq!(r1.values, vec!["err", "warn"]);
        assert!(r1.is_complete);
        assert!(!r1.from_cache);

        let r2 = get_distinct_values_with_state(
            &state,
            json!({ "tableName": view_name, "columnId": "level" }),
        )
        .await
        .unwrap();
        assert!(r2.from_cache);
        assert_eq!(r2.values, vec!["err", "warn"]);

        // Rebinding with forceReopen must invalidate distinct cache for view_name
        let _ = get_table_name_with_state(
            &state,
            json!({ "filePath": pq_path.to_string_lossy().to_string(), "forceReopen": true }),
        )
        .await
        .unwrap();

        let r3 = get_distinct_values_with_state(
            &state,
            json!({ "tableName": view_name, "columnId": "level" }),
        )
        .await
        .unwrap();
        assert!(!r3.from_cache);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_get_column_histograms_base_query_cache_hit_and_invalidation() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_m2b_histograms_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let pq_path = tmp_dir.join("metrics.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        {
            let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
            conn.execute_batch(&format!(
                "COPY ( \
                    SELECT 0.0::DOUBLE AS val, 10::BIGINT AS extra, 'a'::VARCHAR AS tag \
                    UNION ALL SELECT 5.0::DOUBLE, 20::BIGINT, 'b' \
                    UNION ALL SELECT 10.0::DOUBLE, 30::BIGINT, 'c' \
                    UNION ALL SELECT 'NaN'::DOUBLE, 40::BIGINT, 'd' \
                    UNION ALL SELECT 'Infinity'::DOUBLE, 50::BIGINT, 'e' \
                    UNION ALL SELECT NULL::DOUBLE, 60::BIGINT, 'f' \
                ) TO '{}' (FORMAT PARQUET);",
                pq_str
            ))
            .expect("write metrics parquet");
        }

        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let tbl_val = get_table_name_with_state(
            &state,
            json!({ "filePath": pq_path.to_string_lossy().to_string() }),
        )
        .await
        .expect("bind table");
        let view_name = tbl_val.as_str().expect("view name").to_string();

        // 1. Extract via `baseQuery` and handle NaN/Infinity cleanly on worker connection
        let hist_val = get_column_histograms_with_state(
            &state,
            json!({
                "baseQuery": {
                    "operator": "table",
                    "tableName": view_name
                }
            }),
        )
        .await
        .expect("get_column_histograms_with_state should succeed");
        let hist_obj = hist_val.as_object().expect("histogram map object");
        assert!(hist_obj.contains_key("val"));
        assert!(hist_obj.contains_key("extra"));
        assert!(!hist_obj.contains_key("tag"));

        let val_dto: NumericColumnHistogramDto =
            serde_json::from_value(hist_obj["val"].clone()).expect("val dto");
        let val_sum: i64 = val_dto.bin_data.iter().sum();
        assert_eq!(val_sum, 3, "only finite non-null values (0, 5, 10) counted");

        let extra_dto: NumericColumnHistogramDto =
            serde_json::from_value(hist_obj["extra"].clone()).expect("extra dto");
        let extra_sum: i64 = extra_dto.bin_data.iter().sum();
        assert_eq!(extra_sum, 6);

        // 2. Verify StatsCache hit: drop backing parquet temporarily? No, inspect cache directly
        let pool = state.get_duckdb_pool().await;
        assert_eq!(pool.stats_cache().histogram_len().await, 1);
        assert!(pool.stats_cache().get_histogram(&view_name).await.is_some());

        // Second call returns cached value seamlessly
        let cached_val = get_column_histograms_with_state(
            &state,
            json!({
                "baseQuery": {
                    "operator": "table",
                    "tableName": view_name
                }
            }),
        )
        .await
        .expect("cached histogram fetch");
        assert_eq!(cached_val, hist_val);

        // 3. Explicit columns filter uses distinct cache key
        let filtered_val = get_column_histograms_with_state(
            &state,
            json!({
                "baseQuery": {
                    "operator": "table",
                    "tableName": view_name
                },
                "columns": ["extra"]
            }),
        )
        .await
        .expect("filtered histogram fetch");
        let filtered_obj = filtered_val.as_object().expect("filtered obj");
        assert_eq!(filtered_obj.len(), 1);
        assert!(filtered_obj.contains_key("extra"));
        assert_eq!(pool.stats_cache().histogram_len().await, 2);

        // 4. forceReopen invalidates all histogram entries for view_name
        let _ = get_table_name_with_state(
            &state,
            json!({
                "filePath": pq_path.to_string_lossy().to_string(),
                "forceReopen": true
            }),
        )
        .await
        .expect("forceReopen table");
        assert_eq!(pool.stats_cache().histogram_len().await, 0);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_get_column_histograms_attached_duckdb_fallback() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_m2b_hist_attach_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let db_path = tmp_dir.join("attached.duckdb");
        {
            let conn = duckdb::Connection::open(&db_path).expect("create duckdb file");
            conn.execute_batch(
                "CREATE TABLE \"readings\" (\"score\" DOUBLE, \"label\" VARCHAR); \
                 INSERT INTO \"readings\" VALUES \
                    (1.0, 'ok'), (2.5, 'ok'), (9.0, 'hi'), ('NaN'::DOUBLE, 'nan');",
            )
            .expect("seed attached duckdb");
        }

        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let tbl_val = get_table_name_with_state(
            &state,
            json!({
                "dsPath": {
                    "sourceId": { "providerName": "duckdb", "resourceId": db_path.to_string_lossy().to_string() },
                    "path": ["readings"]
                }
            }),
        )
        .await
        .expect("bind attached duckdb table");
        let view_name = tbl_val.as_str().expect("view name").to_string();
        assert!(state.get_view_parquet_path(&view_name).await.is_none());

        let hist_val = get_column_histograms_with_state(
            &state,
            json!({
                "baseQuery": {
                    "operator": "table",
                    "tableName": view_name
                }
            }),
        )
        .await
        .expect("histogram fallback on attached duckdb must succeed");
        let hist_obj = hist_val.as_object().expect("histogram map");
        assert!(hist_obj.contains_key("score"));
        assert!(!hist_obj.contains_key("label"));
        let dto: NumericColumnHistogramDto =
            serde_json::from_value(hist_obj["score"].clone()).expect("score dto");
        assert_eq!(dto.bin_data.iter().sum::<i64>(), 3);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_handle_open_table_view_and_fetch_full_row_payloads() {
        use arrow::ipc::reader::StreamReader;
        use std::io::Cursor;
        use tauri::ipc::{InvokeResponseBody, IpcResponse};

        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_m2b_open_fullrow_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let pq_path = tmp_dir.join("events.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        {
            let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
            conn.execute_batch(&format!(
                "COPY ( \
                    SELECT 101::BIGINT AS __lp_record_id, 'alpha'::VARCHAR AS msg, 'hidden_a'::VARCHAR AS raw_blob \
                    UNION ALL SELECT 102::BIGINT, 'beta'::VARCHAR, 'hidden_b'::VARCHAR \
                ) TO '{}' (FORMAT PARQUET);",
                pq_str
            ))
            .expect("write events parquet");
        }

        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());

        // 1. Directory container payload via nested `{ req: { dsPath, ... } }`
        let dir_resp = handle_open_table_view(
            &state,
            json!({
                "req": {
                    "dsPath": {
                        "sourceId": { "providerName": "localfs", "resourceId": tmp_dir.to_string_lossy().to_string() },
                        "path": ["."]
                    }
                }
            }),
        )
        .await
        .expect("directory open_table_view should succeed");
        let dir_bytes = match dir_resp.body().unwrap() {
            InvokeResponseBody::Raw(b) => b,
            _ => panic!("expected raw Arrow IPC"),
        };
        let dir_reader = StreamReader::try_new(Cursor::new(dir_bytes), None).expect("parse IPC");
        let dir_meta: Value = serde_json::from_str(
            dir_reader.schema().metadata().get("pulexOpenMeta").expect("pulexOpenMeta"),
        )
        .expect("parse pulexOpenMeta");
        assert_eq!(dir_meta["isContainer"], json!(true));

        // 2. Direct `{ dsPath, showRecordCount, pageSize }` on Parquet file
        let file_resp = handle_open_table_view(
            &state,
            json!({
                "dsPath": {
                    "sourceId": { "providerName": "localfs", "resourceId": pq_path.to_string_lossy().to_string() },
                    "path": ["."]
                },
                "showRecordCount": true,
                "pageSize": 50
            }),
        )
        .await
        .expect("file open_table_view should succeed");
        let file_bytes = match file_resp.body().unwrap() {
            InvokeResponseBody::Raw(b) => b,
            _ => panic!("expected raw Arrow IPC"),
        };
        let file_reader = StreamReader::try_new(Cursor::new(file_bytes), None).expect("parse IPC");
        let file_meta: Value = serde_json::from_str(
            file_reader.schema().metadata().get("pulexOpenMeta").expect("pulexOpenMeta"),
        )
        .expect("parse pulexOpenMeta");
        assert_eq!(file_meta["isContainer"], json!(false));
        let table_name = file_meta["tableName"].as_str().unwrap().to_string();
        assert!(!table_name.is_empty());

        // 3. `fetch_full_row_payload_with_state` payload parsing & execution
        let bad_parse = parse_fetch_full_row_request(json!({ "rowIndex": 0 }));
        assert!(bad_parse.is_err());

        let full_row = fetch_full_row_payload_with_state(
            &state,
            json!({
                "viewRequest": {
                    "baseQuery": { "operator": "table", "tableName": table_name },
                    "displayColumns": ["msg"]
                },
                "rowIndex": 0,
                "recordId": 102
            }),
        )
        .await
        .expect("fetch_full_row_payload_with_state should succeed");
        assert_eq!(full_row["msg"], json!("beta"));
        assert_eq!(full_row["raw_blob"], json!("hidden_b"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_execute_run_sql_on_ffi_con_preserves_types_and_ddl() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_m3_run_sql_ffi_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new(tmp_dir.clone(), crate::portable::ToadConfig::default());
        let pool = state.get_duckdb_pool().await;

        let ddl_res = pool
            .eval_ui_conn_cancellable(5_000, |con| {
                execute_run_sql_on_ffi_con(
                    con,
                    "CREATE TABLE ffi_types_t (id INTEGER, big HUGEINT, dec DECIMAL(10, 2), ts TIMESTAMP, raw BLOB, d DATE, f DOUBLE, txt VARCHAR);",
                )?;
                execute_run_sql_on_ffi_con(
                    con,
                    "INSERT INTO ffi_types_t VALUES (1, 123456789012345678901234567890::HUGEINT, 42.75::DECIMAL(10, 2), TIMESTAMP '2026-01-02 03:04:05', from_hex('DEADBEEF'), DATE '2026-01-02', 'NaN'::DOUBLE, NULL);",
                )
            })
            .await
            .expect("DDL/INSERT via FFI");
        assert_eq!(ddl_res, Value::Array(Vec::new()));

        let rows_val = pool
            .eval_ui_conn_cancellable(5_000, |con| {
                execute_run_sql_on_ffi_con(con, "SELECT * FROM ffi_types_t")
            })
            .await
            .expect("SELECT via FFI");
        let rows = rows_val.as_array().expect("rows array");
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row["id"], json!(1));
        assert_eq!(row["big"], json!("123456789012345678901234567890"));
        assert_eq!(row["dec"], json!("42.75"));
        assert!(row["ts"].is_i64());
        assert_eq!(row["raw"], json!("0xdeadbeef"));
        assert!(row["d"].is_i64());
        assert_eq!(row["f"], json!("NaN"));
        assert_eq!(row["txt"], Value::Null);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_handle_forensic_decode_and_scan_batch() {
        let dec = handle_forensic_decode(json!({
            "decodeType": "b64_utf8",
            "text": "SW52b2tlLU1pbWlrYXR6"
        }))
        .await
        .expect("forensic_decode should succeed");
        assert_eq!(dec["success"], json!(true));
        assert_eq!(dec["result"], json!("Invoke-Mimikatz"));

        let dec_alias = handle_forensic_decode(json!({
            "type": "defang",
            "text": "https://evil.com/p"
        }))
        .await
        .expect("forensic_decode type alias should succeed");
        assert_eq!(dec_alias["success"], json!(true));
        assert_eq!(dec_alias["result"], json!("hxxps://evil[.]com/p"));

        let scan = handle_forensic_scan_batch(json!({
            "row": {
                "_internal": "https://ignored.com",
                "cmd": "powershell -enc cABvAHcAZQByAHMAaABlAGwAbAA=",
                "Details": "{\"url\":\"https://evil.com/a\"}"
            }
        }))
        .await
        .expect("forensic_scan_batch should succeed");
        assert!(scan["capabilities"]["_internal"].is_null());
        assert_eq!(scan["capabilities"]["cmd"]["canDecodeUtf16LE"], json!(true));
        assert_eq!(scan["capabilities"]["Details.url"]["canDefang"], json!(true));
    }
}
