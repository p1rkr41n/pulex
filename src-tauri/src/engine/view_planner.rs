//! view_planner.rs
//!
//! Native Rust Query & Pivot Planner (`pulex:fetch_view_page`)
//! Collapses multi-roundtrip frontend planning (`rowCount(base)` + `aggtree.vpivot` +
//! `rowCount(filter)` + `rowCount(tree)` + `evalQuery`) into a single binary Arrow IPC call
//! with embedded `toadSchema`, `application`, and `pulexViewMeta` metadata.

use crate::commands::query::{
    collect_referenced_tables, ensure_table_or_derived_chain_exists, get_table_name_with_state,
    try_rebind_stale_table_view,
};
use crate::engine::arrow_encoder::{
    ArrowIpcEncoder, MAX_INTERACTIVE_IPC_BYTES, MAX_INTERACTIVE_IPC_CELLS,
};
use crate::engine::query_compiler::{
    CompoundFilterExp, FilterExp, OmniSearchRelExp, QueryExpCompiler, QueryRep, SortKey, SubExp,
};
use crate::engine::schema_mapper::{ColumnMetadataDto, SchemaDto};
use crate::state::AppState;
use arrow::datatypes::Schema as ArrowSchema;
use arrow::record_batch::RecordBatch;
use chrono::{DateTime, Duration as ChronoDuration, NaiveDate, SecondsFormat};
use duckdb::types::{TimeUnit, ValueRef};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::ipc::Response;

pub const DEFAULT_AUTO_SORT_MAX_ROWS: i64 = 500_000;
pub const WIDE_TABLE_AUTOSORT_COL_LIMIT: usize = 200;
pub const MAX_VISIBLE_DISPLAY_COLS: usize = 200;
pub const AUTOSORT_MAX_CELL_BUDGET: i64 = 10_000_000;
pub const ADAPTIVE_CELL_BUDGET: usize = 250_000;
pub const DEFAULT_PAGE_SIZE: usize = 1000;
pub const INTERNAL_ROW_ID_COL: &str = "__pulex_row_id";

fn default_true() -> bool {
    true
}

fn default_page() -> usize {
    1
}

fn default_page_size() -> usize {
    DEFAULT_PAGE_SIZE
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchViewPageRequest {
    #[serde(alias = "base_query")]
    pub base_query: Value,
    #[serde(default, alias = "display_columns")]
    pub display_columns: Vec<String>,
    #[serde(default, alias = "filter_exp")]
    pub filter_exp: Option<FilterExp>,
    #[serde(default, alias = "omni_search")]
    pub omni_search: Option<String>,
    #[serde(default, alias = "sort_key")]
    pub sort_key: Vec<SortKey>,
    #[serde(default)]
    pub vpivots: Vec<String>,
    #[serde(default, alias = "pivot_leaf_column")]
    pub pivot_leaf_column: Option<String>,
    #[serde(default, alias = "show_root")]
    pub show_root: bool,
    #[serde(default = "default_true", alias = "show_record_count")]
    pub show_record_count: bool,
    #[serde(default, alias = "open_paths")]
    pub open_paths: Vec<Vec<Option<String>>>,
    #[serde(default, alias = "agg_map")]
    pub agg_map: HashMap<String, String>,
    #[serde(default = "default_page", alias = "current_page")]
    pub current_page: usize,
    #[serde(default = "default_page_size", alias = "page_size")]
    pub page_size: usize,
    #[serde(default, alias = "auto_sort_max_rows")]
    pub auto_sort_max_rows: Option<i64>,
    #[serde(default, alias = "known_filter_row_count")]
    pub known_filter_row_count: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchFullRowRequest {
    #[serde(alias = "view_request")]
    pub view_request: FetchViewPageRequest,
    #[serde(alias = "row_index")]
    pub row_index: usize,
    #[serde(default, alias = "record_id")]
    pub record_id: Option<Value>,
    #[serde(default, alias = "pulex_row_id")]
    pub pulex_row_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTableViewRequest {
    #[serde(alias = "ds_path")]
    pub ds_path: Value,
    #[serde(default, alias = "force_reopen")]
    pub force_reopen: bool,
    #[serde(default = "default_true", alias = "show_record_count")]
    pub show_record_count: bool,
    #[serde(default = "default_page_size", alias = "page_size")]
    pub page_size: usize,
    #[serde(default, alias = "display_columns")]
    pub display_columns: Vec<String>,
    #[serde(default, alias = "filter_exp")]
    pub filter_exp: Option<FilterExp>,
    #[serde(default, alias = "omni_search")]
    pub omni_search: Option<String>,
    #[serde(default, alias = "sort_key")]
    pub sort_key: Vec<SortKey>,
    #[serde(default)]
    pub vpivots: Vec<String>,
    #[serde(default, alias = "pivot_leaf_column")]
    pub pivot_leaf_column: Option<String>,
    #[serde(default, alias = "show_root")]
    pub show_root: bool,
    #[serde(default, alias = "open_paths")]
    pub open_paths: Vec<Vec<Option<String>>>,
    #[serde(default, alias = "agg_map")]
    pub agg_map: HashMap<String, String>,
    #[serde(default, alias = "auto_sort_max_rows")]
    pub auto_sort_max_rows: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PulexViewMeta {
    pub base_row_count: i64,
    pub filter_row_count: i64,
    pub total_row_count: i64,
    pub effective_sort_key: Vec<(String, bool)>,
    pub projected_cols: Vec<String>,
    pub offset: usize,
    pub limit: usize,
    pub current_page: usize,
    pub page_size: usize,
    pub is_partial_cache: bool,
}

#[derive(Debug, Clone)]
pub struct CompiledViewPlan {
    pub filter_sql: String,
    pub page_sql: String,
    pub page_sql_with_row_id: String,
    pub view_count_sql: Option<String>,
    pub effective_sort_key: Vec<(String, bool)>,
    pub projected_cols: Vec<String>,
    pub pruned_schema: SchemaDto,
    pub has_filter: bool,
    pub is_pivoted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdaptiveWindow {
    pub offset: usize,
    pub limit: usize,
    pub current_page: usize,
    pub page_size: usize,
    pub is_partial_cache: bool,
}

fn time_col_regexes() -> &'static Vec<Regex> {
    static RE: OnceLock<Vec<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        [
            r"(?i)^event[_\s]?time$",
            r"(?i)^time[_\s]?created$",
            r"(?i)^timestamp$",
            r"(?i)^utc[_\s]?time$",
            r"(?i)^date[_\s]?time$",
            r"(?i)^time$",
            r"(?i)^date$",
        ]
        .iter()
        .map(|p| Regex::new(p).expect("valid static time regex"))
        .collect()
    })
}

/// Exact Rust equivalent of `findBestTimeColumn` in `src/PivotRequester.ts`.
pub fn find_best_time_column(base_schema: &SchemaDto) -> Option<String> {
    if base_schema.columns.is_empty() {
        return None;
    }
    let cols = &base_schema.columns;

    for re in time_col_regexes() {
        if let Some(found) = cols.iter().find(|c| re.is_match(c)) {
            return Some(found.clone());
        }
    }

    for c in cols {
        let lower = c.to_ascii_lowercase();
        if lower.contains("eventtime")
            || lower.contains("timecreated")
            || lower.contains("timestamp")
            || lower.contains("datetime")
        {
            return Some(c.clone());
        }
    }

    for c in cols {
        if let Some(kind) = base_schema.column_types.get(c) {
            if kind.eq_ignore_ascii_case("timestamp")
                || kind.eq_ignore_ascii_case("date")
                || kind.eq_ignore_ascii_case("datetime")
            {
                return Some(c.clone());
            }
        }
        if let Some(meta) = base_schema.column_metadata.get(c) {
            let sql_up = meta.column_type.to_ascii_uppercase();
            if sql_up.contains("TIMESTAMP") || sql_up.contains("DATE") || sql_up.contains("TIME") {
                return Some(c.clone());
            }
        }
    }

    None
}

/// Exact Rust equivalent of `computeProjectedColumns` in `src/PivotRequester.ts`.
pub fn compute_projected_columns(
    base_schema: &SchemaDto,
    display_columns: &[String],
    vpivots: &[String],
    pivot_leaf_column: Option<&str>,
    effective_sort_key: &[(String, bool)],
) -> Vec<String> {
    let available: HashSet<&str> = base_schema.columns.iter().map(String::as_str).collect();
    let mut wanted: HashSet<&str> = HashSet::new();

    let display_slice: &[String] = if !display_columns.is_empty() {
        if display_columns.len() > MAX_VISIBLE_DISPLAY_COLS {
            tracing::warn!(
                "Display column count {} exceeds MAX_VISIBLE_DISPLAY_COLS ({}); truncating",
                display_columns.len(),
                MAX_VISIBLE_DISPLAY_COLS
            );
            &display_columns[..MAX_VISIBLE_DISPLAY_COLS]
        } else {
            display_columns
        }
    } else {
        let end = base_schema.columns.len().min(100);
        &base_schema.columns[..end]
    };

    for c in display_slice {
        if available.contains(c.as_str()) {
            wanted.insert(c.as_str());
        }
    }
    for c in vpivots {
        if available.contains(c.as_str()) {
            wanted.insert(c.as_str());
        }
    }
    if let Some(leaf_col) = pivot_leaf_column {
        if available.contains(leaf_col) {
            wanted.insert(leaf_col);
        }
    }
    for (sort_col, _) in effective_sort_key {
        if available.contains(sort_col.as_str()) {
            wanted.insert(sort_col.as_str());
        }
    }
    if available.contains("Rec") {
        wanted.insert("Rec");
    }

    let mut seen: HashSet<&str> = HashSet::new();
    let mut out = Vec::with_capacity(wanted.len());
    for c in &base_schema.columns {
        let cs = c.as_str();
        if wanted.contains(cs) && seen.insert(cs) {
            out.push(c.clone());
        }
    }
    out
}

/// Exact Rust equivalent of `buildPrunedSchema` in `src/PivotRequester.ts`.
pub fn build_pruned_schema(base_schema: &SchemaDto, projected_cols: &[String]) -> SchemaDto {
    let mut column_metadata = HashMap::with_capacity(projected_cols.len());
    let mut column_types = HashMap::with_capacity(projected_cols.len());
    for c in projected_cols {
        if let Some(md) = base_schema.column_metadata.get(c) {
            column_metadata.insert(c.clone(), md.clone());
        }
        if let Some(ct) = base_schema.column_types.get(c) {
            column_types.insert(c.clone(), ct.clone());
        }
    }
    SchemaDto {
        dialect: base_schema.dialect.clone(),
        columns: projected_cols.to_vec(),
        column_metadata,
        column_types,
    }
}

/// Compute effective sort key with the wide-table / row-budget auto-sort guard.
pub fn compute_effective_sort_key(
    base_schema: &SchemaDto,
    sort_key: &[SortKey],
    display_columns: &[String],
    base_row_count: i64,
    auto_sort_max_rows: i64,
) -> Vec<(String, bool)> {
    let mut effective: Vec<(String, bool)> = sort_key
        .iter()
        .map(|k| match k {
            SortKey::Tuple(c, asc) => (c.clone(), *asc),
            SortKey::Object { col, asc } => (col.clone(), *asc),
        })
        .collect();

    if effective.is_empty() {
        let projected_count = if display_columns.is_empty() {
            base_schema.columns.len()
        } else {
            display_columns.len()
        }
        .max(1) as i64;

        let allow_auto_sort = base_schema.columns.len() <= WIDE_TABLE_AUTOSORT_COL_LIMIT
            && (auto_sort_max_rows < 0
                || (auto_sort_max_rows > 0 && base_row_count <= auto_sort_max_rows))
            && base_row_count.saturating_mul(projected_count) <= AUTOSORT_MAX_CELL_BUDGET;

        if allow_auto_sort {
            if let Some(time_col) = find_best_time_column(base_schema) {
                effective.push((time_col, false));
            }
        }
    }

    effective
}

/// Compute adaptive sliding-window `offset`, `limit`, and `isPartialCache` matching `PivotRequester.ts`.
pub fn compute_adaptive_window(
    total_row_count: i64,
    current_page: usize,
    page_size: usize,
    projected_col_count: usize,
) -> AdaptiveWindow {
    let p_size = if page_size == 0 {
        DEFAULT_PAGE_SIZE
    } else {
        page_size
    };
    let total_rows = total_row_count.max(0) as usize;
    let total_pages = if total_rows == 0 {
        1
    } else {
        (total_rows + p_size - 1) / p_size
    };
    let safe_page = current_page.max(1).min(total_pages);
    let col_count = projected_col_count.max(1);

    let buffer_radius: usize = if col_count <= 30 {
        2
    } else if col_count <= 80 {
        1
    } else {
        0
    };

    let buf_start_page = safe_page.saturating_sub(buffer_radius).max(1);
    let buf_end_page = (safe_page + buffer_radius).min(total_pages);
    let page_start = (safe_page - 1) * p_size;
    let nominal_page_len = p_size.min(total_rows.saturating_sub(page_start));

    let mut offset = (buf_start_page - 1) * p_size;
    let mut limit = ((buf_end_page - buf_start_page + 1) * p_size)
        .min(total_rows.saturating_sub(offset));

    let max_rows_by_budget = (ADAPTIVE_CELL_BUDGET / col_count).max(100);
    if limit > max_rows_by_budget {
        let needed_active_rows = nominal_page_len.min(max_rows_by_budget);
        if offset + max_rows_by_budget < page_start + needed_active_rows {
            offset = page_start;
            limit = total_rows.saturating_sub(offset).min(max_rows_by_budget);
        } else {
            limit = max_rows_by_budget;
        }
    }

    let active_available = (offset + limit).saturating_sub(page_start);
    let is_partial_cache = active_available < nominal_page_len;

    AdaptiveWindow {
        offset,
        limit,
        current_page: safe_page,
        page_size: p_size,
        is_partial_cache,
    }
}

fn default_agg_for_kind(kind: &str) -> &'static str {
    match kind.to_ascii_lowercase().as_str() {
        "integer" | "real" => "sum",
        "text" | "string" | "boolean" | "date" | "time" | "datetime" | "timestamp" => "uniq",
        _ => "null",
    }
}

fn resolve_agg_fn(
    agg_map: &HashMap<String, String>,
    pruned_schema: &SchemaDto,
    col_id: &str,
) -> String {
    if let Some(explicit) = agg_map.get(col_id) {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_ascii_lowercase();
        }
    }
    if let Some(kind) = pruned_schema.column_types.get(col_id) {
        return default_agg_for_kind(kind).to_string();
    }
    "uniq".to_string()
}

fn compile_agg_expr(fn_name: &str, col_id: &str) -> Result<String, String> {
    let q_col = QueryExpCompiler::quote_ident(col_id);
    match fn_name.trim().to_ascii_lowercase().as_str() {
        "uniq" => Ok(format!(
            "CASE WHEN MIN({col}) = MAX({col}) THEN MIN({col}) ELSE NULL END",
            col = q_col
        )),
        "null" | "nullstr" => Ok("NULL".to_string()),
        "count" => {
            if col_id == "*" {
                Ok("COUNT(*)".to_string())
            } else {
                Ok(format!("COUNT({})", q_col))
            }
        }
        "count_distinct" => Ok(format!("COUNT(DISTINCT {})", q_col)),
        "approx_unique" | "distinct" | "approx_count_distinct" => {
            Ok(format!("APPROX_COUNT_DISTINCT({})", q_col))
        }
        "sum" => Ok(format!("SUM({})", q_col)),
        "avg" => Ok(format!("AVG({})", q_col)),
        "min" => Ok(format!("MIN({})", q_col)),
        "max" => Ok(format!("MAX({})", q_col)),
        "first" => Ok(format!("FIRST({})", q_col)),
        "last" => Ok(format!("LAST({})", q_col)),
        "any_value" => Ok(format!("ANY_VALUE({})", q_col)),
        "median" => Ok(format!("MEDIAN({})", q_col)),
        "stddev" => Ok(format!("STDDEV({})", q_col)),
        "variance" => Ok(format!("VARIANCE({})", q_col)),
        other => Err(format!("Unsupported aggregate function: {}", other)),
    }
}

fn escape_sql_literal(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub fn schema_dto_to_col_types(schema: &SchemaDto) -> HashMap<String, String> {
    let mut map = HashMap::with_capacity(schema.columns.len());
    for col in &schema.columns {
        let sql_type = schema
            .column_metadata
            .get(col)
            .map(|m| m.column_type.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "VARCHAR".to_string());
        map.insert(col.clone(), sql_type);
    }
    map
}

fn build_effective_filter(
    filter_exp: Option<&FilterExp>,
    omni_search: Option<&str>,
    raw_columns: &[String],
    raw_col_types: Option<&HashMap<String, String>>,
) -> Result<Option<FilterExp>, String> {
    let mut args: Vec<SubExp> = Vec::new();

    if let Some(fexp) = filter_exp {
        let compiled = QueryExpCompiler::compile_filter_with_schema(fexp, raw_col_types)?;
        if !compiled.trim().is_empty() {
            match fexp {
                FilterExp::Compound(comp) => {
                    if comp.op.eq_ignore_ascii_case("AND") {
                        args.extend(comp.op_args.clone());
                    } else {
                        args.push(SubExp::NestedFilter(comp.clone()));
                    }
                }
                FilterExp::Single(sub) => {
                    args.push(sub.clone());
                }
            }
        }
    }

    if let Some(term) = omni_search {
        if !term.trim().is_empty() {
            let searchable_cols: Vec<String> = raw_columns
                .iter()
                .filter(|c| c.as_str() != "Rec" && !c.starts_with('_'))
                .cloned()
                .collect();
            if !searchable_cols.is_empty() {
                args.push(SubExp::OmniSearch(OmniSearchRelExp {
                    exp_type: "OmniSearchRelExp".to_string(),
                    search_term: term.to_string(),
                    columns: searchable_cols,
                }));
            }
        }
    }

    if args.is_empty() {
        return Ok(None);
    }

    let combined = FilterExp::Compound(CompoundFilterExp {
        op: "AND".to_string(),
        op_args: args,
    });
    let sql = QueryExpCompiler::compile_filter_with_schema(&combined, raw_col_types)?;
    if sql.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(combined))
    }
}

fn compile_apply_path_branch(
    path: &[Option<String>],
    vpivots: &[String],
    pivot_leaf_column: Option<&str>,
    projected_cols: &[String],
    pruned_schema: &SchemaDto,
    agg_map: &HashMap<String, String>,
) -> Result<String, String> {
    let where_pred = if path.is_empty() {
        String::new()
    } else {
        let clauses: Vec<String> = path
            .iter()
            .enumerate()
            .map(|(i, elem)| {
                let q_col = QueryExpCompiler::quote_ident(&vpivots[i]);
                match elem {
                    None => format!("{} IS NULL", q_col),
                    Some(v) => format!("{} = {}", q_col, escape_sql_literal(v)),
                }
            })
            .collect();
        format!(" WHERE {}", clauses.join(" AND "))
    };

    let depth = path.len() + 1;
    let max_depth = vpivots.len() + 1;

    let mut sort_val_exprs = Vec::with_capacity(max_depth);
    for i in 0..max_depth {
        let val = if depth > i { 1 } else { 0 };
        sort_val_exprs.push(format!(
            "{}::INTEGER AS {}",
            val,
            QueryExpCompiler::quote_ident(&format!("_sortVal_{}", i))
        ));
    }

    let mut path_exprs = Vec::with_capacity(vpivots.len());
    for i in 0..vpivots.len() {
        let expr = if i < path.len() {
            match &path[i] {
                None => "CAST(NULL AS VARCHAR)".to_string(),
                Some(v) => format!("CAST({} AS VARCHAR)", escape_sql_literal(v)),
            }
        } else if i == path.len() {
            "CAST(\"_pivot\" AS VARCHAR)".to_string()
        } else {
            "CAST(NULL AS VARCHAR)".to_string()
        };
        path_exprs.push(format!(
            "{} AS {}",
            expr,
            QueryExpCompiler::quote_ident(&format!("_path{}", i))
        ));
    }

    if path.len() < vpivots.len() {
        let pivot_col = QueryExpCompiler::quote_ident(&vpivots[path.len()]);
        let mut inner_items = Vec::with_capacity(projected_cols.len() + 1);
        inner_items.push(format!("CAST({} AS VARCHAR) AS \"_pivot\"", pivot_col));
        for cid in projected_cols {
            let agg_fn = resolve_agg_fn(agg_map, pruned_schema, cid);
            let agg_sql = compile_agg_expr(&agg_fn, cid)?;
            inner_items.push(format!("{} AS {}", agg_sql, QueryExpCompiler::quote_ident(cid)));
        }

        let inner_sql = format!(
            "SELECT {} FROM _pivot_base{} GROUP BY 1",
            inner_items.join(", "),
            where_pred
        );

        let mut outer_items = Vec::with_capacity(projected_cols.len() + 3 + max_depth + vpivots.len());
        for cid in projected_cols {
            outer_items.push(QueryExpCompiler::quote_ident(cid));
        }
        outer_items.push(format!("{}::INTEGER AS \"_depth\"", depth));
        outer_items.push("\"_pivot\"".to_string());
        outer_items.push("FALSE AS \"_isRoot\"".to_string());
        outer_items.extend(sort_val_exprs);
        outer_items.extend(path_exprs);

        Ok(format!("SELECT {} FROM ({}) AS _pgrp", outer_items.join(", "), inner_sql))
    } else {
        let leaf_pivot_expr = match pivot_leaf_column {
            None => "''::VARCHAR".to_string(),
            Some(c) => format!("CAST({} AS VARCHAR)", QueryExpCompiler::quote_ident(c)),
        };

        let mut leaf_items = Vec::with_capacity(projected_cols.len() + 3 + max_depth + vpivots.len());
        for cid in projected_cols {
            leaf_items.push(QueryExpCompiler::quote_ident(cid));
        }
        leaf_items.push(format!("{}::INTEGER AS \"_depth\"", depth));
        leaf_items.push(format!("{} AS \"_pivot\"", leaf_pivot_expr));
        leaf_items.push("FALSE AS \"_isRoot\"".to_string());
        leaf_items.extend(sort_val_exprs);
        leaf_items.extend(path_exprs);

        Ok(format!("SELECT {} FROM _pivot_base{}", leaf_items.join(", "), where_pred))
    }
}

/// Compile a `FetchViewPageRequest` against a resolved `base_schema` (without `Rec` yet)
/// into `CompiledViewPlan` (filter SQL, view count SQL if pivoted, and unpaged ordered page SQL).
pub fn compile_view_plan(
    req: &FetchViewPageRequest,
    base_query_rep: &QueryRep,
    raw_schema: &SchemaDto,
    base_row_count: i64,
    auto_sort_max_rows: i64,
) -> Result<(SchemaDto, CompiledViewPlan), String> {
    let raw_has_rec = raw_schema.columns.iter().any(|c| c == "Rec");
    let mut base_schema = raw_schema.clone();
    if req.show_record_count && !raw_has_rec {
        base_schema.columns.push("Rec".to_string());
        base_schema.column_metadata.insert(
            "Rec".to_string(),
            ColumnMetadataDto {
                display_name: "Rec".to_string(),
                column_type: "INTEGER".to_string(),
            },
        );
        base_schema
            .column_types
            .insert("Rec".to_string(), "integer".to_string());
    }

    for pcol in &req.vpivots {
        if !base_schema.columns.iter().any(|c| c == pcol) {
            return Err(format!("Pivot column '{}' does not exist in schema", pcol));
        }
    }

    let effective_display_columns: Vec<String> =
        if req.display_columns.len() > MAX_VISIBLE_DISPLAY_COLS {
            tracing::warn!(
                "Display column count {} exceeds MAX_VISIBLE_DISPLAY_COLS ({}); truncating",
                req.display_columns.len(),
                MAX_VISIBLE_DISPLAY_COLS
            );
            req.display_columns[..MAX_VISIBLE_DISPLAY_COLS].to_vec()
        } else {
            req.display_columns.clone()
        };

    let effective_sort_key = compute_effective_sort_key(
        &base_schema,
        &req.sort_key,
        &effective_display_columns,
        base_row_count,
        auto_sort_max_rows,
    );

    let projected_cols = compute_projected_columns(
        &base_schema,
        &effective_display_columns,
        &req.vpivots,
        req.pivot_leaf_column.as_deref(),
        &effective_sort_key,
    );
    let pruned_schema = build_pruned_schema(&base_schema, &projected_cols);

    // Filter + OmniSearch MUST wrap base_query BEFORE Project so hidden-column filters succeed.
    let raw_col_types = schema_dto_to_col_types(raw_schema);
    let effective_filter = build_effective_filter(
        req.filter_exp.as_ref(),
        req.omni_search.as_deref(),
        &raw_schema.columns,
        Some(&raw_col_types),
    )?;
    let has_filter = effective_filter.is_some();

    let filter_sql = if let Some(fexp) = effective_filter {
        let filter_rep = QueryRep::Filter {
            fexp,
            from: Box::new(base_query_rep.clone()),
        };
        QueryExpCompiler::compile_with_schema(&filter_rep, Some(&raw_col_types), None, None)?
    } else {
        QueryExpCompiler::compile_with_schema(base_query_rep, Some(&raw_col_types), None, None)?
    };

    let is_pivoted = !req.vpivots.is_empty() || req.show_root;

    if !is_pivoted {
        let can_attach_row_id = !raw_schema.columns.iter().any(|c| c == INTERNAL_ROW_ID_COL);
        let select_clause = if projected_cols.is_empty() {
            "*".to_string()
        } else {
            projected_cols
                .iter()
                .map(|c| {
                    if c == "Rec" && !raw_has_rec {
                        "1::INTEGER AS \"Rec\"".to_string()
                    } else {
                        QueryExpCompiler::quote_ident(c)
                    }
                })
                .collect::<Vec<_>>()
                .join(", ")
        };

        let outer_select_cols = if projected_cols.is_empty() {
            if can_attach_row_id {
                format!(
                    "* EXCLUDE ({})",
                    QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL)
                )
            } else {
                "*".to_string()
            }
        } else {
            projected_cols
                .iter()
                .map(|c| QueryExpCompiler::quote_ident(c))
                .collect::<Vec<_>>()
                .join(", ")
        };

        let (page_sql, page_sql_with_row_id) = if can_attach_row_id {
            let proj_with_rn_sql = format!(
                "SELECT {}, ROW_NUMBER() OVER () AS {} FROM ({}) AS _proj_src",
                select_clause,
                QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL),
                filter_sql
            );
            if effective_sort_key.is_empty() {
                let clean_sql =
                    format!("SELECT {} FROM ({}) AS _proj_src", select_clause, filter_sql);
                (clean_sql, proj_with_rn_sql)
            } else {
                let mut order_by: Vec<String> = effective_sort_key
                    .iter()
                    .map(|(col, asc)| {
                        let dir = if *asc {
                            "ASC NULLS LAST"
                        } else {
                            "DESC NULLS LAST"
                        };
                        format!("{} {}", QueryExpCompiler::quote_ident(col), dir)
                    })
                    .collect();
                order_by.push(format!(
                    "{} ASC",
                    QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL)
                ));
                let order_clause = order_by.join(", ");
                let with_rid_sql = format!(
                    "SELECT * FROM ({}) AS _srt_src ORDER BY {}",
                    proj_with_rn_sql, order_clause
                );
                let clean_sql = format!(
                    "SELECT {} FROM ({}) AS _srt_src ORDER BY {}",
                    outer_select_cols, proj_with_rn_sql, order_clause
                );
                (clean_sql, with_rid_sql)
            }
        } else {
            let proj_sql = format!("SELECT {} FROM ({}) AS _proj_src", select_clause, filter_sql);
            let sql = if effective_sort_key.is_empty() {
                proj_sql
            } else {
                let order_by: Vec<String> = effective_sort_key
                    .iter()
                    .map(|(col, asc)| {
                        let dir = if *asc {
                            "ASC NULLS LAST"
                        } else {
                            "DESC NULLS LAST"
                        };
                        format!("{} {}", QueryExpCompiler::quote_ident(col), dir)
                    })
                    .collect();
                format!(
                    "SELECT * FROM ({}) AS _srt_src ORDER BY {}",
                    proj_sql,
                    order_by.join(", ")
                )
            };
            (sql.clone(), sql)
        };

        return Ok((
            base_schema,
            CompiledViewPlan {
                filter_sql,
                page_sql,
                page_sql_with_row_id,
                view_count_sql: None,
                effective_sort_key,
                projected_cols,
                pruned_schema,
                has_filter,
                is_pivoted: false,
            },
        ));
    }

    // Pivot tree compilation (`VPivotTree` equivalent)
    let pivot_base_sql = if req.show_record_count && !raw_has_rec {
        format!("SELECT *, 1::INTEGER AS \"Rec\" FROM ({}) AS _rec_src", filter_sql)
    } else {
        filter_sql.clone()
    };

    let max_depth = req.vpivots.len() + 1;
    let mut branches: Vec<String> = Vec::new();

    if req.show_root {
        let mut root_items = Vec::with_capacity(projected_cols.len() + 3 + max_depth + req.vpivots.len());
        for cid in &projected_cols {
            let agg_fn = resolve_agg_fn(&req.agg_map, &pruned_schema, cid);
            let agg_sql = compile_agg_expr(&agg_fn, cid)?;
            root_items.push(format!("{} AS {}", agg_sql, QueryExpCompiler::quote_ident(cid)));
        }
        root_items.push("0::INTEGER AS \"_depth\"".to_string());
        root_items.push("CAST(NULL AS VARCHAR) AS \"_pivot\"".to_string());
        root_items.push("TRUE AS \"_isRoot\"".to_string());
        for i in 0..max_depth {
            root_items.push(format!(
                "0::INTEGER AS {}",
                QueryExpCompiler::quote_ident(&format!("_sortVal_{}", i))
            ));
        }
        for i in 0..req.vpivots.len() {
            root_items.push(format!(
                "CAST(NULL AS VARCHAR) AS {}",
                QueryExpCompiler::quote_ident(&format!("_path{}", i))
            ));
        }
        branches.push(format!("SELECT {} FROM _pivot_base", root_items.join(", ")));
    }

    // Immediate children of root
    branches.push(compile_apply_path_branch(
        &[],
        &req.vpivots,
        req.pivot_leaf_column.as_deref(),
        &projected_cols,
        &pruned_schema,
        &req.agg_map,
    )?);

    // Open paths
    let mut seen_paths: HashSet<Vec<Option<String>>> = HashSet::new();
    for path in &req.open_paths {
        if path.is_empty() || path.len() > req.vpivots.len() {
            continue;
        }
        if !seen_paths.insert(path.clone()) {
            continue;
        }
        branches.push(compile_apply_path_branch(
            path,
            &req.vpivots,
            req.pivot_leaf_column.as_deref(),
            &projected_cols,
            &pruned_schema,
            &req.agg_map,
        )?);
    }

    let tree_union_sql = branches
        .iter()
        .map(|b| format!("({})", b))
        .collect::<Vec<_>>()
        .join(" UNION ALL ");

    let view_count_sql = format!(
        "WITH _pivot_base AS ({}) SELECT COUNT(*) AS \"rowCount\" FROM ({}) AS _tree_cnt",
        pivot_base_sql, tree_union_sql
    );

    // Build CTEs for per-depth sort queries (getSortQuery) when sorting is active
    let mut ctes = vec![format!("_pivot_base AS ({})", pivot_base_sql)];
    let mut join_clauses = Vec::new();
    let mut extra_sort_selects = Vec::new();

    if !effective_sort_key.is_empty() && !req.vpivots.is_empty() {
        for i in 0..req.vpivots.len() {
            let depth = i + 1;
            let cte_name = format!("_sort_d{}", i);
            let mut sq_select = Vec::with_capacity(depth + effective_sort_key.len());
            let mut gb_cols = Vec::with_capacity(depth);
            let mut on_conds = Vec::with_capacity(depth);

            for k in 0..depth {
                let p_col = QueryExpCompiler::quote_ident(&req.vpivots[k]);
                let path_alias = QueryExpCompiler::quote_ident(&format!("_path{}", k));
                sq_select.push(format!("CAST({} AS VARCHAR) AS {}", p_col, path_alias));
                gb_cols.push(p_col);
                on_conds.push(format!(
                    "_tree.{} IS NOT DISTINCT FROM {}.{}",
                    path_alias, cte_name, path_alias
                ));
            }
            on_conds.insert(0, format!("_tree.\"_depth\" >= {}", depth));

            for (j, (sort_col, _)) in effective_sort_key.iter().enumerate() {
                let agg_fn = resolve_agg_fn(&req.agg_map, &pruned_schema, sort_col);
                let agg_sql = compile_agg_expr(&agg_fn, sort_col)?;
                let sv_name = format!("_sortVal_{}_{}", i, j);
                let q_sv = QueryExpCompiler::quote_ident(&sv_name);
                sq_select.push(format!("{} AS {}", agg_sql, q_sv));
                extra_sort_selects.push(format!("{}.{}", cte_name, q_sv));
            }

            ctes.push(format!(
                "{} AS (SELECT {} FROM _pivot_base GROUP BY {})",
                cte_name,
                sq_select.join(", "),
                gb_cols.join(", ")
            ));
            join_clauses.push(format!(
                "LEFT OUTER JOIN {} ON {}",
                cte_name,
                on_conds.join(" AND ")
            ));
        }
    }

    // Build tsortKey matching `VPivotTree.getSortedTreeQuery`
    let mut tsort_keys: Vec<(String, bool)> = Vec::new();
    if req.show_root {
        tsort_keys.push(("_isRoot".to_string(), false));
    }
    if !req.vpivots.is_empty() || !effective_sort_key.is_empty() {
        for i in 0..req.vpivots.len() {
            tsort_keys.push((format!("_sortVal_{}", i), true));
            for (j, (_, asc)) in effective_sort_key.iter().enumerate() {
                tsort_keys.push((format!("_sortVal_{}_{}", i, j), *asc));
            }
            tsort_keys.push((format!("_path{}", i), true));
        }
        tsort_keys.push((format!("_sortVal_{}", req.vpivots.len()), true));
        tsort_keys.extend(effective_sort_key.clone());
    }

    let tree_select = if extra_sort_selects.is_empty() {
        format!("SELECT _tree.* FROM ({}) AS _tree", tree_union_sql)
    } else {
        format!(
            "SELECT _tree.*, {} FROM ({}) AS _tree {}",
            extra_sort_selects.join(", "),
            tree_union_sql,
            join_clauses.join(" ")
        )
    };

    let order_by_clause = if tsort_keys.is_empty() {
        String::new()
    } else {
        let parts: Vec<String> = tsort_keys
            .iter()
            .map(|(col, asc)| {
                let dir = if *asc {
                    "ASC NULLS LAST"
                } else {
                    "DESC NULLS LAST"
                };
                format!("{} {}", QueryExpCompiler::quote_ident(col), dir)
            })
            .collect();
        format!(" ORDER BY {}", parts.join(", "))
    };

    let page_sql = if order_by_clause.is_empty() {
        format!("WITH {} {}", ctes.join(", "), tree_select)
    } else {
        format!(
            "WITH {} SELECT * FROM ({}) AS _vp_out{}",
            ctes.join(", "),
            tree_select,
            order_by_clause
        )
    };

    Ok((
        base_schema,
        CompiledViewPlan {
            filter_sql,
            page_sql: page_sql.clone(),
            page_sql_with_row_id: page_sql,
            view_count_sql: Some(view_count_sql),
            effective_sort_key,
            projected_cols,
            pruned_schema,
            has_filter,
            is_pivoted: true,
        },
    ))
}

async fn resolve_base_row_count(
    state: &AppState,
    base_query_rep: &QueryRep,
) -> Result<i64, String> {
    let source_hint = match base_query_rep {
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

    let count_sql = QueryExpCompiler::compile_count(base_query_rep)
        .map_err(|e| format!("QueryExp count compilation error: {}", e))?;

    let pool = state.get_duckdb_pool().await;
    match pool.eval_row_count(count_sql.clone(), source_hint).await {
        Ok(c) => Ok(c),
        Err(err) => {
            if err.contains("No files found that match the pattern") {
                if let QueryRep::Table { ref table_name } = base_query_rep {
                    if let Some(live_pq) = try_rebind_stale_table_view(state, table_name).await {
                        return pool
                            .eval_row_count(count_sql, Some(live_pq.to_string_lossy().to_string()))
                            .await;
                    }
                }
            }
            Err(err)
        }
    }
}

/// Core 1-shot view planner execution (`pulex:fetch_view_page`).
pub async fn fetch_view_page_with_state(
    state: &AppState,
    req: FetchViewPageRequest,
) -> Result<Response, String> {
    let pool = state.get_duckdb_pool().await;
    let planner_gen = pool.begin_ui_query_gen();
    fetch_view_page_with_gen(state, req, planner_gen).await
}

/// Core 1-shot view planner execution bound to a caller-supplied `planner_gen`
/// so supersede cancellation can be checked deterministically across planning stages.
pub async fn fetch_view_page_with_gen(
    state: &AppState,
    req: FetchViewPageRequest,
    planner_gen: u64,
) -> Result<Response, String> {
    fetch_view_page_internal_with_meta(state, req, planner_gen, Vec::new()).await
}

async fn fetch_view_page_internal_with_meta(
    state: &AppState,
    req: FetchViewPageRequest,
    planner_gen: u64,
    extra_meta_pairs: Vec<(&str, String)>,
) -> Result<Response, String> {
    let pool = state.get_duckdb_pool().await;
    pool.check_ui_query_superseded(planner_gen)?;

    let base_query_rep = QueryExpCompiler::parse_query_exp(&req.base_query)?;

    // 1. Materialize referenced base/derived tables
    let mut ref_tables = Vec::new();
    collect_referenced_tables(&base_query_rep, &mut ref_tables);
    for tbl in &ref_tables {
        ensure_table_or_derived_chain_exists(state, tbl).await?;
    }
    pool.check_ui_query_superseded(planner_gen)?;

    // 2. Resolve raw schema + baseRowCount (FastCounter O(1) for Parquet-backed Table)
    let schema_target = match &base_query_rep {
        QueryRep::Table { table_name } => table_name.clone(),
        other => QueryExpCompiler::compile(other, None, Some(0))?,
    };
    let raw_schema = pool.eval_schema(schema_target).await?;
    pool.check_ui_query_superseded(planner_gen)?;

    let base_row_count = resolve_base_row_count(state, &base_query_rep).await?;
    pool.check_ui_query_superseded(planner_gen)?;

    let auto_sort_max_rows = match req.auto_sort_max_rows {
        Some(v) => v,
        None => state.get_config().await.general.auto_sort_max_rows,
    };

    // 3. Compile full query plan (auto-sort guard, column projection, Filter-Before-Project, VPivotTree)
    let (_base_schema, plan) = compile_view_plan(
        &req,
        &base_query_rep,
        &raw_schema,
        base_row_count,
        auto_sort_max_rows,
    )?;

    // 4. Compute filterRowCount (short-circuit to baseRowCount when unfiltered;
    //    when filtered, prefer validated client knownFilterRowCount -> StatsCache -> COUNT(*))
    let filter_row_count = if !plan.has_filter {
        base_row_count
    } else {
        let filter_count_key = format!("flt_cnt::{}", plan.filter_sql);
        if let Some(known) = req.known_filter_row_count {
            if 0 <= known && known <= base_row_count {
                pool.stats_cache()
                    .insert_filter_count(filter_count_key, known, ref_tables.clone())
                    .await;
                known
            } else if let Some(cached) = pool.stats_cache().get_filter_count(&filter_count_key).await {
                cached
            } else {
                let flt_cnt_sql = format!(
                    "SELECT COUNT(*) AS \"rowCount\" FROM ({}) AS _flt_cnt",
                    plan.filter_sql
                );
                let cnt = pool.eval_row_count(flt_cnt_sql, None).await?;
                pool.stats_cache()
                    .insert_filter_count(filter_count_key, cnt, ref_tables.clone())
                    .await;
                cnt
            }
        } else if let Some(cached) = pool.stats_cache().get_filter_count(&filter_count_key).await {
            cached
        } else {
            let flt_cnt_sql = format!(
                "SELECT COUNT(*) AS \"rowCount\" FROM ({}) AS _flt_cnt",
                plan.filter_sql
            );
            let cnt = pool.eval_row_count(flt_cnt_sql, None).await?;
            pool.stats_cache()
                .insert_filter_count(filter_count_key, cnt, ref_tables.clone())
                .await;
            cnt
        }
    };
    pool.check_ui_query_superseded(planner_gen)?;

    // 5. Compute totalRowCount (short-circuit to filterRowCount when flat; cache pivoted counts)
    let total_row_count = if let Some(ref vc_sql) = plan.view_count_sql {
        let vc_key = format!("view_cnt::{}", vc_sql);
        if let Some(cached) = pool.stats_cache().get_view_count(&vc_key).await {
            cached
        } else {
            let cnt = pool.eval_row_count(vc_sql.clone(), None).await?;
            pool.stats_cache()
                .insert_view_count(vc_key, cnt, ref_tables.clone())
                .await;
            cnt
        }
    } else {
        filter_row_count
    };
    pool.check_ui_query_superseded(planner_gen)?;

    // 6. Compute adaptive sliding-window pagination
    let win = compute_adaptive_window(
        total_row_count,
        req.current_page,
        req.page_size,
        plan.projected_cols.len(),
    );

    let paged_sql = format!(
        "{} LIMIT {} OFFSET {}",
        plan.page_sql_with_row_id, win.limit, win.offset
    );

    let view_meta = PulexViewMeta {
        base_row_count,
        filter_row_count,
        total_row_count,
        effective_sort_key: plan.effective_sort_key.clone(),
        projected_cols: plan.projected_cols.clone(),
        offset: win.offset,
        limit: win.limit,
        current_page: win.current_page,
        page_size: win.page_size,
        is_partial_cache: win.is_partial_cache,
    };
    let meta_json = serde_json::to_string(&view_meta)
        .map_err(|e| format!("Failed to serialize pulexViewMeta: {}", e))?;

    let mut extra_meta = HashMap::new();
    extra_meta.insert("pulexViewMeta".to_string(), meta_json);
    for (k, v) in extra_meta_pairs {
        extra_meta.insert(k.to_string(), v);
    }

    // 7. Execute 1-shot cancellable Arrow IPC query with embedded metadata
    pool.eval_query_arrow_cancellable_with_meta_gen(
        paged_sql,
        30_000,
        None,
        Some(extra_meta),
        Some(planner_gen),
    )
    .await
}

/// Compile unpaginated export SQL from a `FetchViewPageRequest` (exact filtered, projected,
/// sorted, or pivoted view SQL without LIMIT/OFFSET).
pub async fn compile_export_sql_from_view_request(
    state: &AppState,
    req: FetchViewPageRequest,
) -> Result<String, String> {
    let pool = state.get_duckdb_pool().await;
    let base_query_rep = QueryExpCompiler::parse_query_exp(&req.base_query)?;

    let mut ref_tables = Vec::new();
    collect_referenced_tables(&base_query_rep, &mut ref_tables);
    for tbl in &ref_tables {
        ensure_table_or_derived_chain_exists(state, tbl).await?;
    }

    let schema_target = match &base_query_rep {
        QueryRep::Table { table_name } => table_name.clone(),
        other => QueryExpCompiler::compile(other, None, Some(0))?,
    };
    let raw_schema = pool.eval_schema(schema_target).await?;
    let base_row_count = resolve_base_row_count(state, &base_query_rep).await?;
    let auto_sort_max_rows = match req.auto_sort_max_rows {
        Some(v) => v,
        None => state.get_config().await.general.auto_sort_max_rows,
    };

    let (_base_schema, plan) = compile_view_plan(
        &req,
        &base_query_rep,
        &raw_schema,
        base_row_count,
        auto_sort_max_rows,
    )?;

    Ok(plan.page_sql)
}

const JS_MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

/// Format a DuckDB `ValueRef` into JSON matching Arrow-decoded `TableRep.ts` semantics
/// (`formatArrowCell` / `formatArrowTime` / `formatArrowDecimal`).
pub fn duckdb_value_ref_to_arrow_parity_json(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Boolean(b) => json!(b),
        ValueRef::TinyInt(n) => json!(n),
        ValueRef::SmallInt(n) => json!(n),
        ValueRef::Int(n) => json!(n),
        ValueRef::BigInt(n) => {
            if (-JS_MAX_SAFE_INT..=JS_MAX_SAFE_INT).contains(&n) {
                json!(n)
            } else {
                json!(n.to_string())
            }
        }
        ValueRef::HugeInt(n) => {
            if (-(JS_MAX_SAFE_INT as i128)..=(JS_MAX_SAFE_INT as i128)).contains(&n) {
                json!(n as i64)
            } else {
                json!(n.to_string())
            }
        }
        ValueRef::UTinyInt(n) => json!(n),
        ValueRef::USmallInt(n) => json!(n),
        ValueRef::UInt(n) => json!(n),
        ValueRef::UBigInt(n) => {
            if n <= JS_MAX_SAFE_INT as u64 {
                json!(n)
            } else {
                json!(n.to_string())
            }
        }
        ValueRef::Float(f) => {
            if f.is_finite() {
                json!(f)
            } else {
                Value::Null
            }
        }
        ValueRef::Double(f) => {
            if f.is_finite() {
                json!(f)
            } else {
                Value::Null
            }
        }
        ValueRef::Decimal(d) => {
            let scale = d.scale();
            if scale == 0 {
                let m = d.mantissa();
                if (-(JS_MAX_SAFE_INT as i128)..=(JS_MAX_SAFE_INT as i128)).contains(&m) {
                    json!(m as i64)
                } else {
                    json!(d.to_string())
                }
            } else {
                let s = d.to_string();
                let int_part = d.mantissa() / 10_i128.pow(scale);
                if (-(JS_MAX_SAFE_INT as i128)..=(JS_MAX_SAFE_INT as i128)).contains(&int_part) {
                    if let Ok(f) = s.parse::<f64>() {
                        if f.is_finite() {
                            return json!(f);
                        }
                    }
                }
                json!(s)
            }
        }
        ValueRef::Date32(days) => {
            if let Some(epoch) = NaiveDate::from_ymd_opt(1970, 1, 1) {
                if let Some(d) = epoch.checked_add_signed(ChronoDuration::days(days as i64)) {
                    return json!(d.format("%Y-%m-%d").to_string());
                }
            }
            json!(days)
        }
        ValueRef::Time64(unit, raw) => {
            let us = match unit {
                TimeUnit::Second => raw.saturating_mul(1_000_000),
                TimeUnit::Millisecond => raw.saturating_mul(1_000),
                TimeUnit::Microsecond => raw,
                TimeUnit::Nanosecond => raw / 1_000,
            };
            let total_ms = us.div_euclid(1_000);
            let total_sec = total_ms.div_euclid(1_000);
            let hours = total_sec.div_euclid(3600);
            let mins = total_sec.rem_euclid(3600).div_euclid(60);
            let secs = total_sec.rem_euclid(60);
            let ms = total_ms.rem_euclid(1_000);
            if ms > 0 {
                json!(format!("{:02}:{:02}:{:02}.{:03}", hours, mins, secs, ms))
            } else {
                json!(format!("{:02}:{:02}:{:02}", hours, mins, secs))
            }
        }
        ValueRef::Timestamp(unit, raw) => {
            let dt_opt = match unit {
                TimeUnit::Second => DateTime::from_timestamp(raw, 0),
                TimeUnit::Millisecond => DateTime::from_timestamp_millis(raw),
                TimeUnit::Microsecond => DateTime::from_timestamp_micros(raw),
                TimeUnit::Nanosecond => {
                    let secs = raw.div_euclid(1_000_000_000);
                    let nanos = raw.rem_euclid(1_000_000_000) as u32;
                    DateTime::from_timestamp(secs, nanos)
                }
            };
            if let Some(dt) = dt_opt {
                json!(dt.to_rfc3339_opts(SecondsFormat::Millis, true))
            } else {
                json!(raw)
            }
        }
        ValueRef::Text(bytes) => json!(String::from_utf8_lossy(bytes).to_string()),
        ValueRef::Blob(bytes) => {
            let hex: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();
            json!(format!("0x{}", hex))
        }
        other => json!(format!("{:?}", other)),
    }
}

#[derive(Clone)]
enum LocalWorkerViewSource {
    Parquet {
        view_name: String,
        parquet_path: PathBuf,
    },
    DerivedDdl {
        sql_ddl: String,
    },
}

fn is_evtx_parquet_schema_local(conn: &duckdb::Connection, safe_pq: &str) -> bool {
    let sql = format!("DESCRIBE SELECT * FROM read_parquet('{}') LIMIT 0;", safe_pq);
    let mut cols = HashSet::new();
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

fn build_evtx_parquet_projection_local(sanitized_parquet_path: &str) -> String {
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

fn resolve_local_worker_source_rec<'a>(
    state: &'a AppState,
    name: &'a str,
    visited: &'a mut HashSet<String>,
    visiting: &'a mut HashSet<String>,
    ordered: &'a mut Vec<LocalWorkerViewSource>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send + 'a>> {
    Box::pin(async move {
        if visited.contains(name) {
            return true;
        }
        if !visiting.insert(name.to_string()) {
            return false;
        }

        let ok = if let Some(derived) = state.get_derived_view(name).await {
            let base_ok = resolve_local_worker_source_rec(
                state,
                &derived.base_table,
                visited,
                visiting,
                ordered,
            )
            .await;
            if base_ok {
                ordered.push(LocalWorkerViewSource::DerivedDdl {
                    sql_ddl: derived.sql_ddl,
                });
                true
            } else {
                false
            }
        } else if let Some(pq_path) = state.get_view_parquet_path(name).await {
            if pq_path.exists() {
                ordered.push(LocalWorkerViewSource::Parquet {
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

async fn resolve_local_worker_view_sources(
    state: &AppState,
    tables: &[String],
) -> Option<Vec<LocalWorkerViewSource>> {
    if tables.is_empty() {
        return None;
    }

    let mut visited = HashSet::new();
    let mut visiting = HashSet::new();
    let mut ordered = Vec::new();

    for tbl in tables {
        if !resolve_local_worker_source_rec(state, tbl, &mut visited, &mut visiting, &mut ordered)
            .await
        {
            return None;
        }
    }

    Some(ordered)
}

fn execute_single_row_json_on_conn(conn: &duckdb::Connection, sql: &str) -> Result<Value, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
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

    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut row_map = serde_json::Map::new();
        for (i, col_name) in col_names.iter().enumerate() {
            let val = match row.get_ref(i) {
                Ok(vref) => duckdb_value_ref_to_arrow_parity_json(vref),
                Err(_) => Value::Null,
            };
            row_map.insert(col_name.clone(), val);
        }
        Ok(Value::Object(row_map))
    } else {
        Ok(Value::Null)
    }
}

async fn execute_single_row_json_isolated(
    state: &AppState,
    worker_sources: Option<Vec<LocalWorkerViewSource>>,
    sql: String,
) -> Result<Value, String> {
    let pool = state.get_duckdb_pool().await;
    if let Some(sources) = worker_sources {
        pool.run_read_worker_task(move |conn| {
            for src in sources {
                match src {
                    LocalWorkerViewSource::Parquet {
                        view_name,
                        parquet_path,
                    } => {
                        let safe_pq = parquet_path
                            .to_string_lossy()
                            .replace('\\', "/")
                            .replace('\'', "''");
                        let src_expr = if is_evtx_parquet_schema_local(conn, &safe_pq) {
                            build_evtx_parquet_projection_local(&safe_pq)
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
                    LocalWorkerViewSource::DerivedDdl { sql_ddl } => {
                        conn.execute_batch(&sql_ddl).map_err(|e| e.to_string())?;
                    }
                }
            }
            execute_single_row_json_on_conn(conn, &sql)
        })
        .await
    } else {
        pool.eval_ui_conn(move |conn| execute_single_row_json_on_conn(conn, &sql))
            .await
    }
}

fn format_record_id_sql_literal(val: &Value) -> Option<String> {
    match val {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(escape_sql_literal(s)),
        Value::Bool(b) => Some(if *b {
            "TRUE".to_string()
        } else {
            "FALSE".to_string()
        }),
        _ => None,
    }
}

fn attach_forensic_caps(val: Value) -> Value {
    match val {
        Value::Object(mut map) => {
            let caps = crate::engine::forensic_decoder::scan_row_capabilities(&map);
            map.insert("_forensicCaps".to_string(), Value::Object(caps));
            Value::Object(map)
        }
        other => other,
    }
}

/// Fetch a single unprojected row for `EventDetailSidebar` (`pulex:fetch_full_row`).
/// Uses indexed/direct `WHERE "__lp_record_id" = ?` or `"record_id" = ?` fast-path
/// when non-pivoted and `record_id` is provided, transparently falling back to
/// `SELECT * FROM ({filter_sql}) {ORDER BY effective_sort_key} LIMIT 1 OFFSET {row_index}`.
pub async fn fetch_full_row_with_state(
    state: &AppState,
    req: FetchFullRowRequest,
) -> Result<Value, String> {
    let pool = state.get_duckdb_pool().await;
    let base_query_rep = QueryExpCompiler::parse_query_exp(&req.view_request.base_query)?;

    let mut ref_tables = Vec::new();
    collect_referenced_tables(&base_query_rep, &mut ref_tables);
    for tbl in &ref_tables {
        ensure_table_or_derived_chain_exists(state, tbl).await?;
    }

    let schema_target = match &base_query_rep {
        QueryRep::Table { table_name } => table_name.clone(),
        other => QueryExpCompiler::compile(other, None, Some(0))?,
    };
    let raw_schema = pool.eval_schema(schema_target).await?;
    let base_row_count = resolve_base_row_count(state, &base_query_rep).await?;
    let auto_sort_max_rows = match req.view_request.auto_sort_max_rows {
        Some(v) => v,
        None => state.get_config().await.general.auto_sort_max_rows,
    };

    let (_base_schema, plan) = compile_view_plan(
        &req.view_request,
        &base_query_rep,
        &raw_schema,
        base_row_count,
        auto_sort_max_rows,
    )?;

    let worker_sources = resolve_local_worker_view_sources(state, &ref_tables).await;
    let can_attach_row_id = !raw_schema.columns.iter().any(|c| c == INTERNAL_ROW_ID_COL);

    // Priority 1: Direct deterministic __pulex_row_id lookup over unprojected filter_sql (no re-sort needed)
    if !plan.is_pivoted && can_attach_row_id {
        if let Some(pulex_row_id) = req.pulex_row_id.filter(|&id| id >= 1) {
            let rid_sql = format!(
                "SELECT * FROM (SELECT *, ROW_NUMBER() OVER () AS {} FROM ({}) AS _fr_rn) AS _fr WHERE {} = {} LIMIT 1",
                QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL),
                plan.filter_sql,
                QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL),
                pulex_row_id
            );
            let row_val = execute_single_row_json_isolated(state, worker_sources, rid_sql).await?;
            return Ok(attach_forensic_caps(row_val));
        }
    }

    // Priority 2: Direct record_id lookup when unpivoted and record_id column exists
    if !plan.is_pivoted {
        if let Some(ref rec_val) = req.record_id {
            if !rec_val.is_null() {
                let rec_col = raw_schema
                    .columns
                    .iter()
                    .find(|c| c.as_str() == "__lp_record_id")
                    .or_else(|| {
                        raw_schema
                            .columns
                            .iter()
                            .find(|c| c.as_str() == "record_id")
                    });
                if let (Some(col_name), Some(lit)) =
                    (rec_col, format_record_id_sql_literal(rec_val))
                {
                    let fast_sql = format!(
                        "SELECT * FROM ({}) AS _fr WHERE {} = {} LIMIT 1",
                        plan.filter_sql,
                        QueryExpCompiler::quote_ident(col_name),
                        lit
                    );
                    if let Ok(Value::Object(map)) =
                        execute_single_row_json_isolated(state, worker_sources.clone(), fast_sql)
                            .await
                    {
                        return Ok(attach_forensic_caps(Value::Object(map)));
                    }
                }
            }
        }
    }

    // Priority 3: Positional lookup over unprojected filtered+sorted stream (matching tie-breaker)
    let fallback_sql = if plan.effective_sort_key.is_empty() {
        format!(
            "SELECT * FROM ({}) AS _fr LIMIT 1 OFFSET {}",
            plan.filter_sql, req.row_index
        )
    } else {
        let mut order_by: Vec<String> = plan
            .effective_sort_key
            .iter()
            .map(|(col, asc)| {
                let dir = if *asc {
                    "ASC NULLS LAST"
                } else {
                    "DESC NULLS LAST"
                };
                format!("{} {}", QueryExpCompiler::quote_ident(col), dir)
            })
            .collect();
        if can_attach_row_id {
            order_by.push(format!(
                "{} ASC",
                QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL)
            ));
            format!(
                "SELECT * FROM (SELECT *, ROW_NUMBER() OVER () AS {} FROM ({}) AS _fr_rn) AS _fr ORDER BY {} LIMIT 1 OFFSET {}",
                QueryExpCompiler::quote_ident(INTERNAL_ROW_ID_COL),
                plan.filter_sql,
                order_by.join(", "),
                req.row_index
            )
        } else {
            format!(
                "SELECT * FROM ({}) AS _fr ORDER BY {} LIMIT 1 OFFSET {}",
                plan.filter_sql,
                order_by.join(", "),
                req.row_index
            )
        }
    };

    let row_val = execute_single_row_json_isolated(state, worker_sources, fallback_sql).await?;
    Ok(attach_forensic_caps(row_val))
}

fn extract_open_ds_path_parts(ds_path: &Value) -> (String, bool) {
    let resource_id = ds_path
        .get("sourceId")
        .and_then(|s| s.get("resourceId"))
        .or_else(|| ds_path.get("resourceId"))
        .or_else(|| ds_path.get("filePath"))
        .or_else(|| ds_path.get("file_path"))
        .and_then(|v| v.as_str())
        .or_else(|| ds_path.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let has_child_segment = ds_path
        .get("path")
        .and_then(|p| p.as_array())
        .map(|arr| {
            arr.iter().any(|v| {
                v.as_str()
                    .map(|s| {
                        let t = s.trim();
                        !t.is_empty() && t != "."
                    })
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);

    (resource_id, has_child_segment)
}

/// Consolidated cold-open command (`pulex:open_table_view`):
/// detects directory/database containers, binds the DuckDB table/view, resolves `baseSchema`,
/// clamps `displayColumns` (default 100 / max 200), executes Page 1, and embeds both
/// `pulexOpenMeta` and `pulexViewMeta` in a single binary Arrow IPC response.
pub async fn open_table_view_with_state(
    state: &AppState,
    req: OpenTableViewRequest,
) -> Result<Response, String> {
    let (resource_id, has_child_segment) = extract_open_ds_path_parts(&req.ds_path);

    let is_container = if !resource_id.is_empty() {
        let path_obj = Path::new(&resource_id);
        let ext = path_obj
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_db_ext = matches!(ext.as_str(), "duckdb" | "sqlite" | "sqlite3" | "db");
        path_obj.is_dir() || (is_db_ext && !has_child_segment)
    } else {
        false
    };

    if is_container {
        let open_meta_json = json!({
            "isContainer": true,
            "tableName": "",
            "baseSchema": Value::Null,
            "displayColumns": []
        })
        .to_string();
        let mut extra_meta = HashMap::new();
        extra_meta.insert("pulexOpenMeta".to_string(), open_meta_json);
        let empty_schema = Arc::new(ArrowSchema::empty());
        let bytes = ArrowIpcEncoder::encode_iter_to_vec_capped_with_meta(
            std::iter::empty::<RecordBatch>(),
            &empty_schema,
            None,
            MAX_INTERACTIVE_IPC_BYTES,
            MAX_INTERACTIVE_IPC_CELLS,
            Some(extra_meta),
        )?;
        return Ok(Response::new(bytes));
    }

    let tbl_payload = if req.ds_path.is_object() {
        json!({
            "path": req.ds_path,
            "resourceId": resource_id,
            "forceReopen": req.force_reopen,
        })
    } else {
        json!({
            "resourceId": resource_id,
            "forceReopen": req.force_reopen,
        })
    };

    let tbl_val = get_table_name_with_state(state, tbl_payload).await?;
    let table_name = tbl_val
        .as_str()
        .map(|s| s.to_string())
        .ok_or_else(|| format!("Invalid table name from get_table_name: {}", tbl_val))?;

    let pool = state.get_duckdb_pool().await;
    let planner_gen = pool.begin_ui_query_gen();
    let raw_schema = pool.eval_schema(table_name.clone()).await?;
    pool.check_ui_query_superseded(planner_gen)?;

    let mut base_schema_dto = raw_schema.clone();
    let raw_has_rec = base_schema_dto.columns.iter().any(|c| c == "Rec");
    if req.show_record_count && !raw_has_rec {
        base_schema_dto.columns.push("Rec".to_string());
        base_schema_dto.column_metadata.insert(
            "Rec".to_string(),
            ColumnMetadataDto {
                display_name: "Rec".to_string(),
                column_type: "INTEGER".to_string(),
            },
        );
        base_schema_dto
            .column_types
            .insert("Rec".to_string(), "integer".to_string());
    }

    let display_columns: Vec<String> = if !req.display_columns.is_empty() {
        if req.display_columns.len() > MAX_VISIBLE_DISPLAY_COLS {
            req.display_columns[..MAX_VISIBLE_DISPLAY_COLS].to_vec()
        } else {
            req.display_columns.clone()
        }
    } else {
        let end = base_schema_dto.columns.len().min(100);
        base_schema_dto.columns[..end].to_vec()
    };

    let open_meta_json = json!({
        "isContainer": false,
        "tableName": table_name,
        "baseSchema": base_schema_dto,
        "displayColumns": display_columns,
    })
    .to_string();

    let auto_sort_max_rows = match req.auto_sort_max_rows {
        Some(v) => v,
        None => state.get_config().await.general.auto_sort_max_rows,
    };

    let page_req = FetchViewPageRequest {
        base_query: json!({ "operator": "table", "tableName": table_name }),
        display_columns,
        filter_exp: req.filter_exp,
        omni_search: req.omni_search,
        sort_key: req.sort_key,
        vpivots: req.vpivots,
        pivot_leaf_column: req.pivot_leaf_column,
        show_root: req.show_root,
        show_record_count: req.show_record_count,
        open_paths: req.open_paths,
        agg_map: req.agg_map,
        current_page: 1,
        page_size: if req.page_size == 0 {
            DEFAULT_PAGE_SIZE
        } else {
            req.page_size
        },
        auto_sort_max_rows: Some(auto_sort_max_rows),
        known_filter_row_count: None,
    };

    fetch_view_page_internal_with_meta(
        state,
        page_req,
        planner_gen,
        vec![("pulexOpenMeta", open_meta_json)],
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable::ToadConfig;
    use arrow::array::{Array, Int32Array, Int64Array, StringArray};
    use arrow::ipc::reader::StreamReader;
    use arrow::record_batch::RecordBatch;
    use serde_json::json;
    use std::io::Cursor;
    use tauri::ipc::{InvokeResponseBody, IpcResponse};

    fn decode_ipc_response(resp: Response) -> (arrow::datatypes::SchemaRef, Vec<RecordBatch>) {
        let body = resp.body().expect("Response body should unwrap");
        let bytes = match body {
            InvokeResponseBody::Raw(b) => b,
            _ => panic!("Expected raw Arrow IPC response body"),
        };
        assert!(
            bytes.starts_with(&[0xFF, 0xFF, 0xFF, 0xFF]),
            "Arrow IPC stream must begin with 0xFFFFFFFF continuation marker"
        );
        let reader = StreamReader::try_new(Cursor::new(bytes), None).expect("parse Arrow IPC");
        let schema = reader.schema();
        let batches: Vec<RecordBatch> = reader.map(|r| r.expect("valid batch")).collect();
        (schema, batches)
    }

    fn make_temp_state(label: &str) -> (std::path::PathBuf, AppState) {
        let dir = std::env::temp_dir().join(format!(
            "pulex_vp_{}_{}_{}",
            label,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let state = AppState::new(dir.clone(), ToadConfig::default());
        (dir, state)
    }

    #[tokio::test]
    async fn test_flat_projection_filter_before_project_and_omnisearch() {
        let (dir, state) = make_temp_state("flat_filter_omni");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"evt_tbl\" (id INTEGER, time_created TIMESTAMP, msg VARCHAR, secret_tag VARCHAR);
                 INSERT INTO \"evt_tbl\" VALUES
                   (1, TIMESTAMP '2026-01-01 10:00:00', 'alpha login ok', 'keep'),
                   (2, TIMESTAMP '2026-01-01 12:00:00', 'beta error failed', 'drop'),
                   (3, TIMESTAMP '2026-01-01 14:00:00', 'gamma error disk', 'keep'),
                   (4, TIMESTAMP '2026-01-01 16:00:00', 'delta warn', 'keep');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed table");

        // Filter on hidden column `secret_tag = 'keep'` AND omniSearch `'error'`
        // while only displaying `["id", "msg"]` (hidden `secret_tag` is NOT projected).
        let req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "evt_tbl" }),
            display_columns: vec!["id".to_string(), "msg".to_string()],
            filter_exp: Some(serde_json::from_value(json!({
                "expType": "FilterExp",
                "op": "AND",
                "opArgs": [{
                    "expType": "BinRelExp",
                    "op": "EQ",
                    "lhs": { "expType": "ColRef", "colName": "secret_tag" },
                    "rhs": { "expType": "ConstVal", "val": "keep" }
                }]
            })).unwrap()),
            omni_search: Some("error".to_string()),
            sort_key: vec![],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: true,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 1000,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let resp = fetch_view_page_with_state(&state, req)
            .await
            .expect("fetch_view_page must succeed when filtering on hidden column");
        let (schema, batches) = decode_ipc_response(resp);

        assert_eq!(
            schema.metadata().get("application").map(String::as_str),
            Some("Pulex-Tauri-v2")
        );
        assert!(schema.metadata().contains_key("toadSchema"));
        let meta: PulexViewMeta = serde_json::from_str(
            schema.metadata().get("pulexViewMeta").expect("pulexViewMeta"),
        )
        .expect("parse pulexViewMeta");

        assert_eq!(meta.base_row_count, 4);
        assert_eq!(meta.filter_row_count, 1);
        assert_eq!(meta.total_row_count, 1);
        assert_eq!(meta.effective_sort_key, vec![("time_created".to_string(), false)]);
        // Auto-sort time column + displayColumns + Rec preserved in baseSchema order
        assert_eq!(meta.projected_cols, vec!["id", "time_created", "msg", "Rec"]);
        assert!(!meta.is_partial_cache);

        let col_names: Vec<&str> = schema.fields().iter().map(|f| f.name().as_str()).collect();
        assert_eq!(
            col_names,
            vec!["id", "time_created", "msg", "Rec", "__pulex_row_id"]
        );
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].num_rows(), 1);
        let id_col = batches[0].column(0).as_any().downcast_ref::<Int32Array>().unwrap();
        assert_eq!(id_col.value(0), 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_auto_sort_guard_thresholds() {
        let small_schema = SchemaDto {
            dialect: "duckdb".to_string(),
            columns: vec!["id".into(), "TimeCreated".into(), "msg".into()],
            column_metadata: HashMap::new(),
            column_types: HashMap::new(),
        };

        // Under 500k rows and <= 200 cols and <= 10M cells -> auto-sort active
        let sk_ok = compute_effective_sort_key(&small_schema, &[], &[], 500_000, 500_000);
        assert_eq!(sk_ok, vec![("TimeCreated".to_string(), false)]);

        // Over 500k rows -> skipped
        let sk_rows = compute_effective_sort_key(&small_schema, &[], &[], 500_001, 500_000);
        assert!(sk_rows.is_empty());

        // Over 10M cells (400_000 * 30 = 12M > 10M) -> skipped
        let cols_30: Vec<String> = (0..30).map(|i| format!("c{}", i)).collect();
        let mut wide_30 = SchemaDto {
            dialect: "duckdb".to_string(),
            columns: cols_30.clone(),
            column_metadata: HashMap::new(),
            column_types: HashMap::new(),
        };
        wide_30.columns[0] = "timestamp".to_string();
        let sk_cells = compute_effective_sort_key(&wide_30, &[], &wide_30.columns, 400_000, 500_000);
        assert!(sk_cells.is_empty());

        // Over 200 cols -> skipped even with 10 rows
        let mut cols_201: Vec<String> = (0..201).map(|i| format!("c{}", i)).collect();
        cols_201[0] = "event_time".to_string();
        let wide_201 = SchemaDto {
            dialect: "duckdb".to_string(),
            columns: cols_201,
            column_metadata: HashMap::new(),
            column_types: HashMap::new(),
        };
        let sk_wide = compute_effective_sort_key(&wide_201, &[], &[], 10, 500_000);
        assert!(sk_wide.is_empty());

        // Explicit sort_key always wins even above 500k rows
        let explicit = vec![SortKey::Tuple("id".to_string(), true)];
        let sk_exp = compute_effective_sort_key(&wide_201, &explicit, &[], 2_000_000, 500_000);
        assert_eq!(sk_exp, vec![("id".to_string(), true)]);
    }

    #[test]
    fn test_adaptive_sliding_buffer_radius_and_partial_cache() {
        // <= 30 cols -> radius 2 (5 pages)
        let w30 = compute_adaptive_window(50_000, 5, 1000, 20);
        assert_eq!(w30.offset, 2000);
        assert_eq!(w30.limit, 5000);
        assert!(!w30.is_partial_cache);

        // 31..=80 cols -> radius 1 (3 pages)
        let w60 = compute_adaptive_window(50_000, 5, 1000, 60);
        assert_eq!(w60.offset, 3000);
        assert_eq!(w60.limit, 3000);
        assert!(!w60.is_partial_cache);

        // > 80 cols -> radius 0 (1 page) and budget clamp on ultra-wide 3000-col table
        let w3000 = compute_adaptive_window(50_000, 5, 1000, 3000);
        assert_eq!(w3000.offset, 4000);
        assert_eq!(w3000.limit, 100); // max(100, floor(250_000 / 3000)=83) = 100
        assert!(w3000.is_partial_cache);
    }

    #[tokio::test]
    async fn test_vpivot_tree_root_open_paths_and_agg_map() {
        let (dir, state) = make_temp_state("vpivot_tree");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"logs\" (host VARCHAR, level VARCHAR, bytes BIGINT);
                 INSERT INTO \"logs\" VALUES
                   ('h1', 'err', 100),
                   ('h1', 'warn', 50),
                   ('h2', 'err', 300);",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed logs");

        let mut agg_map = HashMap::new();
        agg_map.insert("bytes".to_string(), "sum".to_string());

        // Pivot by ["host", "level"], show_root = true, open_paths = [["h1"]], sort by bytes DESC
        let req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "logs" }),
            display_columns: vec!["host".into(), "level".into(), "bytes".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![SortKey::Tuple("bytes".into(), false)],
            vpivots: vec!["host".into(), "level".into()],
            pivot_leaf_column: None,
            show_root: true,
            show_record_count: true,
            open_paths: vec![vec![Some("h1".to_string())]],
            agg_map,
            current_page: 1,
            page_size: 1000,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let resp = fetch_view_page_with_state(&state, req)
            .await
            .expect("pivot fetch_view_page must succeed");
        let (schema, batches) = decode_ipc_response(resp);
        let meta: PulexViewMeta = serde_json::from_str(
            schema.metadata().get("pulexViewMeta").expect("pulexViewMeta"),
        )
        .unwrap();

        // Expected rows:
        // 0: Root (bytes=450, Rec=3, _depth=0, _isRoot=true)
        // 1: h2 (bytes=300, Rec=1, _depth=1, _pivot='h2')  -- sorted before h1 because bytes DESC (300 > 150)
        // 2: h1 (bytes=150, Rec=2, _depth=1, _pivot='h1')
        // 3:   err under h1 (bytes=100, Rec=1, _depth=2, _pivot='err')
        // 4:   warn under h1 (bytes=50, Rec=1, _depth=2, _pivot='warn')
        assert_eq!(meta.base_row_count, 3);
        assert_eq!(meta.filter_row_count, 3);
        assert_eq!(meta.total_row_count, 5);

        let batch = &batches[0];
        assert_eq!(batch.num_rows(), 5);

        let depth_idx = schema.index_of("_depth").unwrap();
        let pivot_idx = schema.index_of("_pivot").unwrap();
        let depth_col = batch.column(depth_idx).as_any().downcast_ref::<Int32Array>().unwrap();
        let pivot_col = batch.column(pivot_idx).as_any().downcast_ref::<StringArray>().unwrap();

        assert_eq!(depth_col.value(0), 0);
        assert!(pivot_col.is_null(0));

        assert_eq!(depth_col.value(1), 1);
        assert_eq!(pivot_col.value(1), "h2");

        assert_eq!(depth_col.value(2), 1);
        assert_eq!(pivot_col.value(2), "h1");

        assert_eq!(depth_col.value(3), 2);
        assert_eq!(pivot_col.value(3), "err");

        assert_eq!(depth_col.value(4), 2);
        assert_eq!(pivot_col.value(4), "warn");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_fast_counter_parquet_path_and_ui_query_gen_supersede() {
        let (dir, state) = make_temp_state("fast_cancel");
        let pq_path = dir.join("sample.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");

        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn({
            let pq = pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "COPY (SELECT range::BIGINT AS id, 'row_' || range::VARCHAR AS msg FROM range(50)) TO '{}' (FORMAT PARQUET);
                     CREATE OR REPLACE VIEW \"tbl_fast\" AS SELECT * FROM read_parquet('{}');",
                    pq, pq
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .expect("seed parquet");
        state
            .register_view_parquet_path("tbl_fast".to_string(), pq_path)
            .await;

        let req_ok = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "tbl_fast" }),
            display_columns: vec!["id".into(), "msg".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 20,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let resp = fetch_view_page_with_state(&state, req_ok.clone())
            .await
            .expect("parquet fetch_view_page should succeed");
        let (schema, batches) = decode_ipc_response(resp);
        let meta: PulexViewMeta = serde_json::from_str(
            schema.metadata().get("pulexViewMeta").unwrap(),
        )
        .unwrap();
        assert_eq!(meta.base_row_count, 50);
        assert_eq!(meta.total_row_count, 50);
        assert_eq!(meta.limit, 50); // buffer radius 2 -> 3 pages * 20 = 60 clamped to 50
        let total_rows: usize = batches.iter().map(|b| b.num_rows()).sum();
        assert_eq!(total_rows, 50);
        let id_col = batches[0].column(0).as_any().downcast_ref::<Int64Array>().unwrap();
        assert_eq!(id_col.value(0), 0);

        // Supersede check: allocate stale gen, bump gen, verify immediate abort
        let stale_gen = pool.begin_ui_query_gen();
        let _newer_gen = pool.begin_ui_query_gen();
        match fetch_view_page_with_gen(&state, req_ok, stale_gen).await {
            Err(err) => assert!(err.contains("superseded"), "Unexpected error: {}", err),
            Ok(_) => panic!("stale planner generation must abort"),
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_vpivot_null_groups_and_pivot_leaf_column_no_rec() {
        let (dir, state) = make_temp_state("vpivot_null_leaf");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"items\" (cat VARCHAR, item_name VARCHAR, qty INTEGER);
                 INSERT INTO \"items\" VALUES
                   ('A', 'apple', 10),
                   (NULL, 'mystery', 5);",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed items");

        let req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "items" }),
            display_columns: vec!["cat".into(), "item_name".into(), "qty".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![SortKey::Tuple("qty".into(), true)],
            vpivots: vec!["cat".into()],
            pivot_leaf_column: Some("item_name".into()),
            show_root: false,
            show_record_count: false,
            open_paths: vec![vec![None], vec![Some("A".to_string())]],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 1000,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let resp = fetch_view_page_with_state(&state, req)
            .await
            .expect("pivot with NULL group and pivot_leaf_column should succeed");
        let (schema, batches) = decode_ipc_response(resp);
        let meta: PulexViewMeta = serde_json::from_str(
            schema.metadata().get("pulexViewMeta").unwrap(),
        )
        .unwrap();

        assert_eq!(meta.total_row_count, 4); // 2 groups (NULL, A) + 2 leaf rows
        assert!(!meta.projected_cols.contains(&"Rec".to_string()));
        let batch = &batches[0];
        let pivot_idx = schema.index_of("_pivot").unwrap();
        let depth_idx = schema.index_of("_depth").unwrap();
        let pivot_col = batch.column(pivot_idx).as_any().downcast_ref::<StringArray>().unwrap();
        let depth_col = batch.column(depth_idx).as_any().downcast_ref::<Int32Array>().unwrap();
        let mut pairs = Vec::new();
        for i in 0..batch.num_rows() {
            let p = if pivot_col.is_null(i) {
                None
            } else {
                Some(pivot_col.value(i).to_string())
            };
            pairs.push((depth_col.value(i), p));
        }
        assert!(pairs.contains(&(1, None)));
        assert!(pairs.contains(&(1, Some("A".to_string()))));
        assert!(pairs.contains(&(2, Some("mystery".to_string()))));
        assert!(pairs.contains(&(2, Some("apple".to_string()))));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_agg_map_rejects_sql_injection_and_allows_safe_agg_allowlist() {
        let raw_schema = SchemaDto {
            dialect: "duckdb".to_string(),
            columns: vec!["cat".into(), "qty".into()],
            column_metadata: HashMap::new(),
            column_types: HashMap::from([
                ("cat".to_string(), "text".to_string()),
                ("qty".to_string(), "integer".to_string()),
            ]),
        };

        let mut malicious_agg = HashMap::new();
        malicious_agg.insert(
            "qty".to_string(),
            "COUNT(*)) FROM sqlite_master; --".to_string(),
        );
        let req_bad = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "items" }),
            display_columns: vec!["cat".into(), "qty".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![],
            vpivots: vec!["cat".into()],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: malicious_agg,
            current_page: 1,
            page_size: 1000,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };
        let err = compile_view_plan(
            &req_bad,
            &QueryRep::Table {
                table_name: "items".to_string(),
            },
            &raw_schema,
            10,
            500_000,
        )
        .expect_err("injected aggregate function must be rejected");
        assert!(err.contains("Unsupported aggregate function"), "got: {}", err);

        // Verify allowlisted aggregates compile cleanly
        for safe_fn in [
            "count",
            "count_distinct",
            "sum",
            "avg",
            "min",
            "max",
            "first",
            "last",
            "any_value",
            "median",
            "stddev",
            "variance",
            "approx_count_distinct",
        ] {
            assert!(
                compile_agg_expr(safe_fn, "qty").is_ok(),
                "allowlisted agg '{}' should compile",
                safe_fn
            );
        }
    }

    #[test]
    fn test_display_columns_hard_cap_clamps_250_to_200() {
        let cols_300: Vec<String> = (0..300).map(|i| format!("col_{}", i)).collect();
        let display_250: Vec<String> = cols_300[..250].to_vec();

        let raw_schema = SchemaDto {
            dialect: "duckdb".to_string(),
            columns: cols_300,
            column_metadata: HashMap::new(),
            column_types: HashMap::new(),
        };

        // Direct compute_projected_columns clamp
        let projected_direct = compute_projected_columns(&raw_schema, &display_250, &[], None, &[]);
        assert_eq!(projected_direct.len(), MAX_VISIBLE_DISPLAY_COLS);
        assert_eq!(projected_direct.first().map(String::as_str), Some("col_0"));
        assert_eq!(projected_direct.last().map(String::as_str), Some("col_199"));

        // Authoritative compile_view_plan clamp
        let req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "wide_tbl" }),
            display_columns: display_250,
            filter_exp: None,
            omni_search: None,
            sort_key: vec![],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 1000,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let (_base_schema, plan) = compile_view_plan(
            &req,
            &QueryRep::Table {
                table_name: "wide_tbl".to_string(),
            },
            &raw_schema,
            100,
            500_000,
        )
        .expect("compile_view_plan must succeed and clamp display_columns");

        assert_eq!(plan.projected_cols.len(), MAX_VISIBLE_DISPLAY_COLS);
        assert_eq!(plan.pruned_schema.columns.len(), MAX_VISIBLE_DISPLAY_COLS);
        assert_eq!(plan.projected_cols.last().map(String::as_str), Some("col_199"));
    }

    #[tokio::test]
    async fn test_compile_export_sql_from_view_request_honors_hidden_filter_and_sort() {
        let (dir, state) = make_temp_state("export_sql");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"exp_tbl\" (id INTEGER, time_created TIMESTAMP, msg VARCHAR, tag VARCHAR);
                 INSERT INTO \"exp_tbl\" VALUES
                   (1, TIMESTAMP '2026-01-01 08:00:00', 'alpha', 'keep'),
                   (2, TIMESTAMP '2026-01-01 09:00:00', 'beta', 'drop'),
                   (3, TIMESTAMP '2026-01-01 10:00:00', 'gamma', 'keep');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed exp_tbl");

        let req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "exp_tbl" }),
            display_columns: vec!["id".into(), "msg".into()],
            filter_exp: Some(
                serde_json::from_value(json!({
                    "expType": "FilterExp",
                    "op": "AND",
                    "opArgs": [{
                        "expType": "BinRelExp",
                        "op": "EQ",
                        "lhs": { "expType": "ColRef", "colName": "tag" },
                        "rhs": { "expType": "ConstVal", "val": "keep" }
                    }]
                }))
                .unwrap(),
            ),
            omni_search: None,
            sort_key: vec![],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 2,
            page_size: 1,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let export_sql = compile_export_sql_from_view_request(&state, req)
            .await
            .expect("compile_export_sql_from_view_request must succeed");
        assert!(!export_sql.contains("LIMIT"), "export SQL must be unpaginated: {}", export_sql);

        let rows = pool
            .eval_ui_conn(move |conn| {
                let mut stmt = conn.prepare(&export_sql).map_err(|e| e.to_string())?;
                let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                let mut ids = Vec::new();
                while let Some(r) = rows.next().map_err(|e| e.to_string())? {
                    ids.push(r.get::<_, i32>(0).map_err(|e| e.to_string())?);
                }
                Ok(ids)
            })
            .await
            .expect("execute export SQL");
        // Auto-sorted DESC by time_created -> id 3 then id 1 (id 2 filtered out by hidden tag)
        assert_eq!(rows, vec![3, 1]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_fetch_full_row_fast_path_fallback_and_arrow_parity_formatting() {
        let (dir, state) = make_temp_state("full_row");
        let pq_path = dir.join("full_row.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn({
            let pq = pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "COPY (
                        SELECT
                            101::BIGINT AS record_id,
                            9007199254740995::BIGINT AS big_unsafe,
                            42::BIGINT AS big_safe,
                            DATE '2026-03-15' AS dt,
                            TIME '14:05:09.125' AS tm,
                            TIMESTAMP '2026-03-15 14:05:09.125' AS ts,
                            123.45::DECIMAL(10, 2) AS dec_val,
                            'hidden_secret'::VARCHAR AS hidden_col
                        UNION ALL
                        SELECT
                            102::BIGINT AS record_id,
                            10::BIGINT AS big_unsafe,
                            20::BIGINT AS big_safe,
                            DATE '2026-03-16' AS dt,
                            TIME '01:02:03' AS tm,
                            TIMESTAMP '2026-03-16 01:02:03' AS ts,
                            9999999999999999.99::DECIMAL(20, 2) AS dec_val,
                            'second_secret'::VARCHAR AS hidden_col
                    ) TO '{}' (FORMAT PARQUET);
                    CREATE OR REPLACE VIEW \"tbl_full\" AS SELECT * FROM read_parquet('{}');",
                    pq, pq
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .expect("seed full_row parquet");
        state
            .register_view_parquet_path("tbl_full".to_string(), pq_path)
            .await;

        let base_view_req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "tbl_full" }),
            display_columns: vec!["record_id".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![SortKey::Tuple("record_id".into(), true)],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 100,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        // 1. Fast-path by record_id = 101 (row_index intentionally differs to prove record_id lookup)
        let r1 = fetch_full_row_with_state(
            &state,
            FetchFullRowRequest {
                view_request: base_view_req.clone(),
                row_index: 99,
                record_id: Some(json!(101)),
                pulex_row_id: None,
            },
        )
        .await
        .expect("fast-path fetch_full_row must succeed");
        assert_eq!(r1["record_id"], json!(101));
        assert_eq!(r1["hidden_col"], json!("hidden_secret"));
        assert_eq!(r1["big_unsafe"], json!("9007199254740995"));
        assert_eq!(r1["big_safe"], json!(42));
        assert_eq!(r1["dt"], json!("2026-03-15"));
        assert_eq!(r1["tm"], json!("14:05:09.125"));
        assert_eq!(r1["ts"], json!("2026-03-15T14:05:09.125Z"));
        assert_eq!(r1["dec_val"], json!(123.45));

        // 2. Fallback path: nonexistent record_id falls back to OFFSET row_index=1 (record_id 102)
        let r2 = fetch_full_row_with_state(
            &state,
            FetchFullRowRequest {
                view_request: base_view_req.clone(),
                row_index: 1,
                record_id: Some(json!(9999)),
                pulex_row_id: None,
            },
        )
        .await
        .expect("fallback fetch_full_row must succeed");
        assert_eq!(r2["record_id"], json!(102));
        assert_eq!(r2["hidden_col"], json!("second_secret"));
        assert_eq!(r2["tm"], json!("01:02:03"));
        assert_eq!(r2["dec_val"], json!("9999999999999999.99"));

        // 3. Out-of-bounds OFFSET returns Value::Null
        let r_empty = fetch_full_row_with_state(
            &state,
            FetchFullRowRequest {
                view_request: base_view_req,
                row_index: 50,
                record_id: None,
                pulex_row_id: None,
            },
        )
        .await
        .expect("out-of-bounds fetch_full_row should return Null");
        assert_eq!(r_empty, Value::Null);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_fetch_full_row_attaches_forensic_caps_on_both_paths() {
        let (dir, state) = make_temp_state("full_row_caps");
        let pq_path = dir.join("full_row_caps.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn({
            let pq = pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "COPY (
                        SELECT
                            1::BIGINT AS record_id,
                            'https://evil.com/a'::VARCHAR AS url_col
                        UNION ALL
                        SELECT
                            2::BIGINT AS record_id,
                            'cABvAHcAZQByAHMAaABlAGwAbAA='::VARCHAR AS url_col
                    ) TO '{}' (FORMAT PARQUET);
                    CREATE OR REPLACE VIEW \"tbl_caps\" AS SELECT * FROM read_parquet('{}');",
                    pq, pq
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .expect("seed full_row_caps parquet");
        state
            .register_view_parquet_path("tbl_caps".to_string(), pq_path)
            .await;

        let base_view_req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "tbl_caps" }),
            display_columns: vec!["record_id".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![SortKey::Tuple("record_id".into(), true)],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 100,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        // Fast-path
        let r1 = fetch_full_row_with_state(
            &state,
            FetchFullRowRequest {
                view_request: base_view_req.clone(),
                row_index: 99,
                record_id: Some(json!(1)),
                pulex_row_id: None,
            },
        )
        .await
        .expect("fast-path caps");
        assert_eq!(r1["_forensicCaps"]["url_col"]["canDefang"], json!(true));

        // Positional OFFSET fallback
        let r2 = fetch_full_row_with_state(
            &state,
            FetchFullRowRequest {
                view_request: base_view_req,
                row_index: 1,
                record_id: None,
                pulex_row_id: None,
            },
        )
        .await
        .expect("fallback caps");
        assert_eq!(
            r2["_forensicCaps"]["url_col"]["canDecodeUtf16LE"],
            json!(true)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_known_filter_row_count_validation_and_stats_cache() {
        let (dir, state) = make_temp_state("known_flt_cnt");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"flt_tbl\" (id INTEGER, kind VARCHAR);
                 INSERT INTO \"flt_tbl\" VALUES (1, 'a'), (2, 'b'), (3, 'a'), (4, 'c');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed flt_tbl");

        let mut req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "flt_tbl" }),
            display_columns: vec!["id".into(), "kind".into()],
            filter_exp: Some(
                serde_json::from_value(json!({
                    "expType": "FilterExp",
                    "op": "AND",
                    "opArgs": [{
                        "expType": "BinRelExp",
                        "op": "EQ",
                        "lhs": { "expType": "ColRef", "colName": "kind" },
                        "rhs": { "expType": "ConstVal", "val": "a" }
                    }]
                }))
                .unwrap(),
            ),
            omni_search: None,
            sort_key: vec![],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 10,
            auto_sort_max_rows: None,
            known_filter_row_count: Some(2),
        };

        // 1. Valid known_filter_row_count (0 <= 2 <= 4) is trusted and backfilled into StatsCache
        let resp1 = fetch_view_page_with_state(&state, req.clone())
            .await
            .expect("fetch with valid known_filter_row_count");
        let (schema1, _) = decode_ipc_response(resp1);
        let meta1: PulexViewMeta =
            serde_json::from_str(schema1.metadata().get("pulexViewMeta").unwrap()).unwrap();
        assert_eq!(meta1.filter_row_count, 2);
        assert_eq!(pool.stats_cache().filter_count_len().await, 1);

        // 2. Out-of-range known_filter_row_count (negative or > base_row_count) is rejected
        req.known_filter_row_count = Some(999);
        let resp2 = fetch_view_page_with_state(&state, req.clone())
            .await
            .expect("fetch with invalid known_filter_row_count falls back cleanly");
        let (schema2, _) = decode_ipc_response(resp2);
        let meta2: PulexViewMeta =
            serde_json::from_str(schema2.metadata().get("pulexViewMeta").unwrap()).unwrap();
        assert_eq!(meta2.filter_row_count, 2);

        req.known_filter_row_count = Some(-5);
        let resp3 = fetch_view_page_with_state(&state, req)
            .await
            .expect("fetch with negative known_filter_row_count falls back cleanly");
        let (schema3, _) = decode_ipc_response(resp3);
        let meta3: PulexViewMeta =
            serde_json::from_str(schema3.metadata().get("pulexViewMeta").unwrap()).unwrap();
        assert_eq!(meta3.filter_row_count, 2);

        // 3. Invalidate table evicts cached filter count
        pool.stats_cache().invalidate_table("flt_tbl").await;
        assert_eq!(pool.stats_cache().filter_count_len().await, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_open_table_view_container_and_page1_with_pulex_open_meta() {
        let (dir, state) = make_temp_state("open_tbl_view");
        let sub_dir = dir.join("folder");
        std::fs::create_dir_all(&sub_dir).unwrap();

        // 1. Directory returns isContainer: true with 0 rows
        let dir_resp = open_table_view_with_state(
            &state,
            OpenTableViewRequest {
                ds_path: json!({
                    "sourceId": { "providerName": "localfs", "resourceId": sub_dir.to_string_lossy().to_string() },
                    "path": ["."]
                }),
                force_reopen: false,
                show_record_count: true,
                page_size: 100,
                display_columns: vec![],
                filter_exp: None,
                omni_search: None,
                sort_key: vec![],
                vpivots: vec![],
                pivot_leaf_column: None,
                show_root: false,
                open_paths: vec![],
                agg_map: HashMap::new(),
                auto_sort_max_rows: None,
            },
        )
        .await
        .expect("directory open_table_view must succeed");
        let (dir_schema, dir_batches) = decode_ipc_response(dir_resp);
        assert!(dir_batches.is_empty());
        let dir_open_meta: Value = serde_json::from_str(
            dir_schema
                .metadata()
                .get("pulexOpenMeta")
                .expect("pulexOpenMeta on container"),
        )
        .unwrap();
        assert_eq!(dir_open_meta["isContainer"], json!(true));
        assert_eq!(dir_open_meta["tableName"], json!(""));

        // 2. Database container (.duckdb without child segment) returns isContainer: true
        let db_file = dir.join("logs.duckdb");
        std::fs::write(&db_file, b"").unwrap();
        let db_resp = open_table_view_with_state(
            &state,
            OpenTableViewRequest {
                ds_path: json!({
                    "sourceId": { "providerName": "localfs", "resourceId": db_file.to_string_lossy().to_string() },
                    "path": ["."]
                }),
                force_reopen: false,
                show_record_count: true,
                page_size: 100,
                display_columns: vec![],
                filter_exp: None,
                omni_search: None,
                sort_key: vec![],
                vpivots: vec![],
                pivot_leaf_column: None,
                show_root: false,
                open_paths: vec![],
                agg_map: HashMap::new(),
                auto_sort_max_rows: None,
            },
        )
        .await
        .expect("duckdb container open_table_view must succeed");
        let (db_schema, db_batches) = decode_ipc_response(db_resp);
        assert!(db_batches.is_empty());
        let db_open_meta: Value = serde_json::from_str(
            db_schema.metadata().get("pulexOpenMeta").unwrap(),
        )
        .unwrap();
        assert_eq!(db_open_meta["isContainer"], json!(true));

        // 3. Regular Parquet file returns isContainer: false + Page 1 + baseSchema (with Rec) + pulexViewMeta
        let pq_path = dir.join("events.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(move |conn| {
            conn.execute_batch(&format!(
                "COPY (SELECT range::BIGINT AS id, 'evt_' || range::VARCHAR AS msg FROM range(5)) TO '{}' (FORMAT PARQUET);",
                pq_str
            ))
            .map_err(|e| e.to_string())
        })
        .await
        .expect("write events parquet");

        let tbl_resp = open_table_view_with_state(
            &state,
            OpenTableViewRequest {
                ds_path: json!({
                    "sourceId": { "providerName": "localfs", "resourceId": pq_path.to_string_lossy().to_string() },
                    "path": ["."]
                }),
                force_reopen: false,
                show_record_count: true,
                page_size: 100,
                display_columns: vec![],
                filter_exp: None,
                omni_search: None,
                sort_key: vec![],
                vpivots: vec![],
                pivot_leaf_column: None,
                show_root: false,
                open_paths: vec![],
                agg_map: HashMap::new(),
                auto_sort_max_rows: None,
            },
        )
        .await
        .expect("parquet open_table_view must succeed");
        let (tbl_schema, tbl_batches) = decode_ipc_response(tbl_resp);
        assert_eq!(
            tbl_schema.metadata().get("application").map(String::as_str),
            Some("Pulex-Tauri-v2")
        );
        assert!(tbl_schema.metadata().contains_key("toadSchema"));
        let view_meta: PulexViewMeta = serde_json::from_str(
            tbl_schema
                .metadata()
                .get("pulexViewMeta")
                .expect("pulexViewMeta"),
        )
        .unwrap();
        assert_eq!(view_meta.base_row_count, 5);
        assert_eq!(view_meta.total_row_count, 5);

        let open_meta: Value = serde_json::from_str(
            tbl_schema
                .metadata()
                .get("pulexOpenMeta")
                .expect("pulexOpenMeta"),
        )
        .unwrap();
        assert_eq!(open_meta["isContainer"], json!(false));
        assert!(open_meta["tableName"].as_str().unwrap().starts_with("tbl_"));
        assert_eq!(open_meta["baseSchema"]["columns"], json!(["id", "msg", "Rec"]));
        assert_eq!(open_meta["displayColumns"], json!(["id", "msg", "Rec"]));
        assert_eq!(tbl_batches[0].num_rows(), 5);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_build_effective_filter_omnisearch_excludes_rec_and_internal_cols() {
        let raw_cols = vec![
            "id".to_string(),
            "Rec".to_string(),
            "_depth".to_string(),
            "msg".to_string(),
            "_pivot".to_string(),
        ];

        let effective = build_effective_filter(None, Some("powershell"), &raw_cols, None)
            .expect("build_effective_filter")
            .expect("some filter");

        match effective {
            FilterExp::Compound(comp) => {
                assert_eq!(comp.op_args.len(), 1);
                match &comp.op_args[0] {
                    SubExp::OmniSearch(omni) => {
                        assert_eq!(omni.search_term, "powershell");
                        assert_eq!(omni.columns, vec!["id".to_string(), "msg".to_string()]);
                    }
                    other => panic!("Expected OmniSearch, got {:?}", other),
                }
            }
            other => panic!("Expected Compound filter, got {:?}", other),
        }
    }

    #[tokio::test]
    async fn test_open_table_view_uses_config_auto_sort_max_rows_when_none() {
        let (dir, state) = make_temp_state("open_autosort_cfg");
        let pq_path = dir.join("timed_events.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(move |conn| {
            conn.execute_batch(&format!(
                "COPY (SELECT range::BIGINT AS id, TIMESTAMP '2026-01-01 00:00:00' + INTERVAL (range) MINUTE AS time_created FROM range(5)) TO '{}' (FORMAT PARQUET);",
                pq_str
            ))
            .map_err(|e| e.to_string())
        })
        .await
        .expect("write timed parquet");

        // Configure auto_sort_max_rows = 2 (< 5 rows) so None falls back to config and disables auto-sort
        state
            .update_config(|c| {
                c.general.auto_sort_max_rows = 2;
            })
            .await
            .expect("update config");

        let resp_no_sort = open_table_view_with_state(
            &state,
            OpenTableViewRequest {
                ds_path: json!({
                    "sourceId": { "providerName": "localfs", "resourceId": pq_path.to_string_lossy().to_string() },
                    "path": ["."]
                }),
                force_reopen: false,
                show_record_count: true,
                page_size: 100,
                display_columns: vec![],
                filter_exp: None,
                omni_search: None,
                sort_key: vec![],
                vpivots: vec![],
                pivot_leaf_column: None,
                show_root: false,
                open_paths: vec![],
                agg_map: HashMap::new(),
                auto_sort_max_rows: None,
            },
        )
        .await
        .expect("open_table_view with auto_sort_max_rows=2");
        let (schema1, _) = decode_ipc_response(resp_no_sort);
        let meta1: PulexViewMeta =
            serde_json::from_str(schema1.metadata().get("pulexViewMeta").unwrap()).unwrap();
        assert!(
            meta1.effective_sort_key.is_empty(),
            "Expected empty effectiveSortKey when config auto_sort_max_rows=2 < 5 rows"
        );

        // Raise config auto_sort_max_rows = 10 (>= 5 rows) -> auto-sort activates
        state
            .update_config(|c| {
                c.general.auto_sort_max_rows = 10;
            })
            .await
            .expect("update config");

        let resp_sorted = open_table_view_with_state(
            &state,
            OpenTableViewRequest {
                ds_path: json!({
                    "sourceId": { "providerName": "localfs", "resourceId": pq_path.to_string_lossy().to_string() },
                    "path": ["."]
                }),
                force_reopen: false,
                show_record_count: true,
                page_size: 100,
                display_columns: vec![],
                filter_exp: None,
                omni_search: None,
                sort_key: vec![],
                vpivots: vec![],
                pivot_leaf_column: None,
                show_root: false,
                open_paths: vec![],
                agg_map: HashMap::new(),
                auto_sort_max_rows: None,
            },
        )
        .await
        .expect("open_table_view with auto_sort_max_rows=10");
        let (schema2, _) = decode_ipc_response(resp_sorted);
        let meta2: PulexViewMeta =
            serde_json::from_str(schema2.metadata().get("pulexViewMeta").unwrap()).unwrap();
        assert_eq!(
            meta2.effective_sort_key,
            vec![("time_created".to_string(), false)]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_drag_drop_enqueue_pause_open_table_view_no_deadlock() {
        use crate::ingest::scheduler::IngestPriority;

        let (dir, state) = make_temp_state("drag_drop_no_deadlock");
        let dump_txt = dir.join("dump.txt");
        let report_md = dir.join("toad_vs_pulex_comparison_report.md");
        std::fs::write(&dump_txt, "alpha line 1\nbeta line 2\ngamma line 3\n").expect("write txt");
        std::fs::write(
            &report_md,
            "# Comparison\n| Tool | Status |\n| --- | --- |\n| Pulex | Ready |\n",
        )
        .expect("write md");

        let sched = state.get_ingest_scheduler().await;

        // Simulate exact drag-drop sequence:
        // 1. Background enqueue (`toad:ingest_file`)
        // 2. Frontend pauses scheduler (`toad:ingest_pause`) right before opening table view
        // 3. `open_table_view_with_state` runs under pause without deadlocking!
        for file_path in [&dump_txt, &report_md] {
            let fp_str = file_path.to_string_lossy().to_string();
            sched
                .enqueue_file("default", &fp_str, IngestPriority::Normal)
                .await
                .expect("enqueue_file");
            sched.pause();

            let resp = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                open_table_view_with_state(
                    &state,
                    OpenTableViewRequest {
                        ds_path: json!({
                            "sourceId": { "providerName": "localfs", "resourceId": fp_str },
                            "path": ["."]
                        }),
                        force_reopen: false,
                        show_record_count: true,
                        page_size: 100,
                        display_columns: vec![],
                        filter_exp: None,
                        omni_search: None,
                        sort_key: vec![],
                        vpivots: vec![],
                        pivot_leaf_column: None,
                        show_root: false,
                        open_paths: vec![],
                        agg_map: HashMap::new(),
                        auto_sort_max_rows: None,
                    },
                ),
            )
            .await
            .expect("open_table_view must complete without deadlock while scheduler is paused")
            .expect("open_table_view must succeed");

            let (schema, batches) = decode_ipc_response(resp);
            assert!(
                schema.metadata().contains_key("pulexOpenMeta"),
                "Expected pulexOpenMeta in Arrow IPC response"
            );
            let total_rows: usize = batches.iter().map(|b| b.num_rows()).sum();
            assert!(total_rows > 0, "Expected non-empty rows for {:?}", file_path);

            sched.resume();
        }

        let snap = sched.get_queue_snapshot().await;
        assert!(!snap.is_paused);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_compile_view_plan_filters_virtual_json_subkey_on_duckdb() {
        use crate::engine::query_compiler::{BinRelExp, TypedValExp, ValExp};

        let mut col_md = HashMap::new();
        col_md.insert(
            "RecordID".to_string(),
            ColumnMetadataDto {
                display_name: "RecordID".to_string(),
                column_type: "BIGINT".to_string(),
            },
        );
        col_md.insert(
            "payload_json".to_string(),
            ColumnMetadataDto {
                display_name: "payload_json".to_string(),
                column_type: "VARCHAR".to_string(),
            },
        );
        let mut col_types = HashMap::new();
        col_types.insert("RecordID".to_string(), "integer".to_string());
        col_types.insert("payload_json".to_string(), "string".to_string());

        let raw_schema = SchemaDto {
            dialect: "duckdb".to_string(),
            columns: vec!["RecordID".to_string(), "payload_json".to_string()],
            column_metadata: col_md,
            column_types: col_types,
        };

        let base_query_rep = QueryRep::Table {
            table_name: "evtx_tbl".to_string(),
        };
        let req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "evtx_tbl" }),
            display_columns: vec!["RecordID".to_string()],
            filter_exp: Some(FilterExp::Single(SubExp::BinRel(BinRelExp {
                exp_type: "BinRelExp".to_string(),
                op: "EQ".to_string(),
                lhs: ValExp::Typed(TypedValExp::ColRef {
                    col_name: "payload_json.TargetUserSid".to_string(),
                    tbl_alias: None,
                }),
                rhs: ValExp::Typed(TypedValExp::ConstVal {
                    val: json!("S-1-0-0"),
                }),
            }))),
            omni_search: None,
            sort_key: vec![],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: true,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 100,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let (_base_schema, plan) =
            compile_view_plan(&req, &base_query_rep, &raw_schema, 3, 500_000)
                .expect("compile_view_plan must succeed for virtual JSON subkey");

        let conn = duckdb::Connection::open_in_memory().expect("open DuckDB");
        conn.execute_batch(
            "CREATE TABLE evtx_tbl (RecordID BIGINT, payload_json VARCHAR);
             INSERT INTO evtx_tbl VALUES
               (96917, '{\"TargetUserSid\":\"S-1-0-0\"}'),
               (96918, ''),
               (96919, '{\"TargetUserSid\":\"S-1-5-18\"}');",
        )
        .expect("seed table");

        let flt_cnt_sql = format!(
            "SELECT COUNT(*) AS \"rowCount\" FROM ({}) AS _flt_cnt",
            plan.filter_sql
        );
        let flt_cnt: i64 = conn
            .query_row(&flt_cnt_sql, [], |r| r.get(0))
            .expect("filter count SQL must execute without Binder Error");
        assert_eq!(flt_cnt, 1);

        let rec_id: i64 = conn
            .query_row(&plan.page_sql, [], |r| r.get(0))
            .expect("page SQL must execute and return matched RecordID");
        assert_eq!(rec_id, 96917);
    }

    #[tokio::test]
    async fn test_fetch_full_row_tied_timestamps_csv_parquet_parity() {
        let (dir, state) = make_temp_state("tied_ts_parity");
        let pq_path = dir.join("mft_tied.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn({
            let pq = pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "COPY (
                        SELECT * FROM (VALUES
                            (3,  '$Volume',       0::BIGINT,           '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$Volume\"}}',       'note_0'),
                            (1,  '$MFTMirr',      4096::BIGINT,        '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$MFTMirr\"}}',      'note_1'),
                            (4,  '$AttrDef',      2560::BIGINT,        '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$AttrDef\"}}',      'note_2'),
                            (7,  '$Boot',         8192::BIGINT,        '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$Boot\"}}',         'note_3'),
                            (0,  '$MFT',          14248837120::BIGINT, '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$MFT\"}}',          'note_4'),
                            (8,  '$BadClus',      209715195904::BIGINT,'2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$BadClus\"}}',      'note_5'),
                            (8,  '$BadClus:$Bad', 64::BIGINT,          '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$BadClus:$Bad\"}}', 'note_6'),
                            (9,  '$Secure',       0::BIGINT,           '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$Secure\"}}',       'note_7'),
                            (10, '$UpCase',       131072::BIGINT,      '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$UpCase\"}}',       'note_8'),
                            (2,  '$LogFile',      67108864::BIGINT,    '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$LogFile\"}}',      'note_9'),
                            (6,  '$Bitmap',       43698304::BIGINT,    '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$Bitmap\"}}',       'note_10'),
                            (5,  '.',             0::BIGINT,           '2016-07-16T06:04:24.614482Z',  '{{\"FullPath\":\"/.\"}}',             'note_11'),
                            (10, '$UpCase:$Info', 64::BIGINT,          '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$UpCase:$Info\"}}', 'note_12'),
                            (11, '$Extend',       0::BIGINT,           '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$Extend\"}}',       'note_13'),
                            (12, '$ObjId',        0::BIGINT,           '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$ObjId\"}}',        'note_14'),
                            (13, '$Quota',        0::BIGINT,           '2019-12-11T15:51:23.3842006Z', '{{\"FullPath\":\"/$Quota\"}}',        'note_15')
                        ) AS t(\"EntryNumber\", \"FileName\", \"FileSize\", \"Created0x10\", \"NtfsMetadata\", \"HiddenNote\")
                    ) TO '{}' (FORMAT PARQUET);
                    CREATE OR REPLACE VIEW \"tbl_mft_tied\" AS SELECT * FROM read_parquet('{}');",
                    pq, pq
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .expect("seed mft_tied parquet");
        state
            .register_view_parquet_path("tbl_mft_tied".to_string(), pq_path)
            .await;

        let view_req = FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "tbl_mft_tied" }),
            display_columns: vec![
                "EntryNumber".into(),
                "FileName".into(),
                "FileSize".into(),
                "Created0x10".into(),
            ],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![SortKey::Tuple("Created0x10".into(), false)],
            vpivots: vec![],
            pivot_leaf_column: None,
            show_root: false,
            show_record_count: false,
            open_paths: vec![],
            agg_map: HashMap::new(),
            current_page: 1,
            page_size: 100,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        };

        let resp = fetch_view_page_with_state(&state, view_req.clone())
            .await
            .expect("fetch_view_page must succeed");
        let (schema, batches) = decode_ipc_response(resp);
        let meta: PulexViewMeta = serde_json::from_str(
            schema.metadata().get("pulexViewMeta").expect("pulexViewMeta"),
        )
        .expect("parse pulexViewMeta");

        // Export/projected metadata must NOT expose __pulex_row_id
        assert!(!meta.projected_cols.iter().any(|c| c == INTERNAL_ROW_ID_COL));

        // Export SQL must NOT emit __pulex_row_id column
        let export_sql = compile_export_sql_from_view_request(&state, view_req.clone())
            .await
            .expect("compile export sql");
        pool.eval_ui_conn({
            let sql = export_sql.clone();
            move |conn| {
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                let _ = stmt.query([]).map_err(|e| e.to_string())?;
                let col_names = stmt.column_names();
                assert!(
                    !col_names.iter().any(|c| c == INTERNAL_ROW_ID_COL),
                    "Export SQL must exclude internal row id column, got: {:?}",
                    col_names
                );
                Ok(())
            }
        })
        .await
        .expect("export SQL check");

        let batch = &batches[0];
        let fn_idx = schema.index_of("FileName").expect("FileName col");
        let fs_idx = schema.index_of("FileSize").expect("FileSize col");
        let rid_idx = schema
            .index_of(INTERNAL_ROW_ID_COL)
            .expect("Arrow batch must include __pulex_row_id");

        let fn_arr = batch
            .column(fn_idx)
            .as_any()
            .downcast_ref::<StringArray>()
            .expect("FileName StringArray");
        let fs_arr = batch
            .column(fs_idx)
            .as_any()
            .downcast_ref::<Int64Array>()
            .expect("FileSize Int64Array");
        let rid_arr = batch
            .column(rid_idx)
            .as_any()
            .downcast_ref::<Int64Array>()
            .expect("__pulex_row_id Int64Array");

        assert_eq!(batch.num_rows(), 16);
        for row_idx in 0..batch.num_rows() {
            let expected_name = fn_arr.value(row_idx);
            let expected_size = fs_arr.value(row_idx);
            let pulex_rid = rid_arr.value(row_idx);

            // 1. Direct pulex_row_id lookup
            let full_by_rid = fetch_full_row_with_state(
                &state,
                FetchFullRowRequest {
                    view_request: view_req.clone(),
                    row_index: row_idx,
                    record_id: None,
                    pulex_row_id: Some(pulex_rid),
                },
            )
            .await
            .expect("fetch_full_row by pulex_row_id");
            assert_eq!(
                full_by_rid["FileName"],
                json!(expected_name),
                "row {} FileName mismatch on pulex_row_id={}",
                row_idx,
                pulex_rid
            );
            assert_eq!(full_by_rid["FileSize"], json!(expected_size));
            assert_eq!(
                full_by_rid["NtfsMetadata"],
                json!(format!("{{\"FullPath\":\"/{}\"}}", expected_name))
            );

            // 2. Fallback OFFSET lookup with tie-breaker
            let full_by_offset = fetch_full_row_with_state(
                &state,
                FetchFullRowRequest {
                    view_request: view_req.clone(),
                    row_index: row_idx,
                    record_id: None,
                    pulex_row_id: None,
                },
            )
            .await
            .expect("fetch_full_row fallback OFFSET");
            assert_eq!(
                full_by_offset["FileName"],
                json!(expected_name),
                "row {} FileName mismatch on fallback OFFSET",
                row_idx
            );
            assert_eq!(full_by_offset["FileSize"], json!(expected_size));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
