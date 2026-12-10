//! view_builder.rs
//!
//! Native Rust Derived View Builder (`pulex:create_derived_view`).
//! Compiles Delimiter, KeyValue, NestedJson, and RegexCapture extractions into DuckDB views,
//! runs `EXISTS (... LIMIT 1)` unmatched preflight checks, handles `* EXCLUDE (...)` column
//! collisions, persists `DerivedViewSpec` to `derived_views.json`, and returns `SchemaDto`.

use crate::commands::query::ensure_table_or_derived_chain_exists;
use crate::engine::json_scanner::build_safe_duckdb_json_path;
use crate::engine::schema_mapper::SchemaDto;
use crate::ledger::parquet_ledger::current_time_ms;
use crate::state::{AppState, DerivedViewSpec};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

fn default_true() -> bool {
    true
}

fn default_true_opt() -> Option<bool> {
    Some(true)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedViewRequest {
    #[serde(alias = "base_table")]
    pub base_table: String,
    #[serde(alias = "target_column")]
    pub target_column: String,
    #[serde(default, alias = "view_name")]
    pub view_name: Option<String>,
    pub mode: DerivedViewMode,
    #[serde(default)]
    pub header: Option<HeaderSplitSpec>,
    #[serde(default, alias = "first_row_is_header")]
    pub first_row_is_header: Option<bool>,
    #[serde(default, alias = "first_row_header_prefix")]
    pub first_row_header_prefix: Option<String>,
    #[serde(default = "default_true_opt", alias = "show_record_count")]
    pub show_record_count: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderSplitSpec {
    #[serde(default, alias = "has_header")]
    pub has_header: bool,
    #[serde(default, alias = "header_sep")]
    pub header_sep: Option<String>,
    #[serde(default, alias = "header_col_name")]
    pub header_col_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedFieldMapping {
    #[serde(alias = "source_key_or_idx")]
    pub source_key_or_idx: Value,
    #[serde(alias = "output_col_name")]
    pub output_col_name: String,
    #[serde(default, alias = "col_type")]
    pub col_type: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, alias = "token_index")]
    pub token_index: Option<usize>,
    #[serde(default, alias = "json_path")]
    pub json_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NestedJsonFieldMapping {
    #[serde(default, alias = "path_segments")]
    pub path_segments: Vec<String>,
    #[serde(default, alias = "json_path_expr")]
    pub json_path_expr: Option<String>,
    #[serde(alias = "output_col_name", alias = "customColName", alias = "custom_col_name")]
    pub output_col_name: String,
    #[serde(default, alias = "col_type", alias = "inferredType", alias = "inferred_type")]
    pub col_type: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DerivedViewMode {
    #[serde(rename_all = "camelCase")]
    Delimiter {
        #[serde(alias = "format_type")]
        format_type: String,
        #[serde(default)]
        delimiter: Option<String>,
        #[serde(default)]
        trim: Option<bool>,
        #[serde(default, alias = "collapse_delimiters")]
        collapse_delimiters: Option<bool>,
        #[serde(default)]
        mappings: Vec<DerivedFieldMapping>,
    },
    #[serde(rename_all = "camelCase")]
    KeyValue {
        delimiter: String,
        #[serde(alias = "kv_assign")]
        kv_assign: String,
        #[serde(default, alias = "quote_open")]
        quote_open: Option<String>,
        #[serde(default, alias = "quote_close")]
        quote_close: Option<String>,
        #[serde(default)]
        mappings: Vec<DerivedFieldMapping>,
    },
    #[serde(rename_all = "camelCase")]
    NestedJson {
        #[serde(default)]
        fields: Vec<NestedJsonFieldMapping>,
        #[serde(default, alias = "use_arrow_syntax")]
        use_arrow_syntax: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    RegexCapture {
        #[serde(alias = "regex_pattern")]
        regex_pattern: String,
        #[serde(default)]
        mappings: Vec<DerivedFieldMapping>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DerivedViewResponse {
    pub view_name: String,
    pub base_table: String,
    pub sql_ddl: String,
    pub new_columns: Vec<String>,
    pub has_unmatched_col: bool,
    pub schema: SchemaDto,
}

pub fn quote_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

pub fn escape_sql_str(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn escape_regex_meta(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for ch in s.chars() {
        match ch {
            '-' | '/' | '\\' | '^' | '$' | '*' | '+' | '?' | '.' | '(' | ')' | '|' | '[' | ']'
            | '{' | '}' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn normalize_col_type(raw: Option<&str>) -> Result<String, String> {
    let up = raw.unwrap_or("VARCHAR").trim().to_ascii_uppercase();
    if up.is_empty() || up == "VARCHAR" || up == "TEXT" || up == "STRING" {
        return Ok("VARCHAR".to_string());
    }
    match up.as_str() {
        "BIGINT" | "INTEGER" | "INT" | "SMALLINT" | "TINYINT" | "HUGEINT" | "UBIGINT"
        | "UINTEGER" | "DOUBLE" | "FLOAT" | "DECIMAL" | "BOOLEAN" | "BOOL" | "TIMESTAMP"
        | "DATE" | "TIME" => Ok(up),
        _ => Err(format!("Unsupported column cast type: '{}'", up)),
    }
}

fn value_to_source_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

fn parse_str_token_index(s: &str) -> Option<usize> {
    let trimmed = s.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("str_") {
        if let Ok(n) = rest.parse::<usize>() {
            return Some(n.max(1));
        }
    } else if let Some(rest) = lower.strip_prefix("str") {
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(n) = rest.parse::<usize>() {
                return Some(n.max(1));
            }
        }
    }
    if let Ok(n) = trimmed.parse::<usize>() {
        return Some(n);
    }
    None
}

fn is_str_x_token(s: &str) -> bool {
    let lower = s.trim().to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("str_") {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit());
    }
    if let Some(rest) = lower.strip_prefix("str") {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit());
    }
    false
}

fn build_arrow_path_expr(target_col_expr: &str, segments: &[String]) -> String {
    if segments.is_empty() {
        return target_col_expr.to_string();
    }
    let esc_seg = |s: &str| s.replace('\\', "\\\\").replace('\'', "''");
    if segments.len() == 1 {
        return format!("{}->>'{}'", target_col_expr, esc_seg(&segments[0]));
    }
    let mut out = String::from(target_col_expr);
    for seg in &segments[..segments.len() - 1] {
        out.push_str(&format!("->'{}'", esc_seg(seg)));
    }
    out.push_str(&format!("->>'{}'", esc_seg(&segments[segments.len() - 1])));
    out
}

fn wrap_try_cast(expr: String, col_type: &str) -> String {
    if col_type == "VARCHAR" {
        expr
    } else {
        format!("TRY_CAST({} AS {})", expr, col_type)
    }
}

/// Guard JSON extraction against malformed/empty/null rows using `json_valid(CAST(... AS VARCHAR))`,
/// while keeping native STRUCT/MAP/LIST/UNION columns wrapped in `to_json(...)`.
fn wrap_safe_json_extract<F>(
    target_col_expr: &str,
    wrap_target_to_json: bool,
    has_header: bool,
    build_extract: F,
) -> String
where
    F: FnOnce(&str) -> String,
{
    if wrap_target_to_json && !has_header {
        let src = format!("to_json({})", target_col_expr);
        build_extract(&src)
    } else {
        let src = format!("CAST({} AS VARCHAR)", target_col_expr);
        let inner = build_extract(&src);
        format!("CASE WHEN json_valid({src}) THEN {inner} ELSE NULL END")
    }
}

/// Generate a collision-free `<base_table>_rx<N>` view name inspecting both `_rxN` tokens
/// in `base_table` and all keys in `derived_views`.
pub fn allocate_next_rx_view_name(
    base_table: &str,
    derived_views: &HashMap<String, DerivedViewSpec>,
) -> String {
    let mut max_n: usize = 0;

    // Check `_rx<N>` tokens embedded in base_table name
    let mut rest = base_table;
    while let Some(pos) = rest.find("_rx") {
        let after = &rest[pos + 3..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            if let Ok(n) = digits.parse::<usize>() {
                max_n = max_n.max(n);
            }
        }
        rest = &rest[pos + 3..];
    }

    // Check existing derived_views keys matching `<base_table>_rx<N>`
    let prefix = format!("{}_rx", base_table);
    for key in derived_views.keys() {
        if let Some(suffix) = key.strip_prefix(&prefix) {
            if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(n) = suffix.parse::<usize>() {
                    max_n = max_n.max(n);
                }
            }
        }
    }

    format!("{}_rx{}", base_table, max_n + 1)
}

#[derive(Debug, Clone)]
struct BuiltExtractionPlan {
    cte_clause: String,
    from_source_clause: String,
    header_project_clause: String,
    target_col_for_extract: String,
    extract_clauses: Vec<String>,
    new_col_names: Vec<String>,
    extracted_col_names: Vec<String>,
    header_col_name: Option<String>,
    run_unmatched_preflight: bool,
    is_passthrough_only: bool,
}

fn build_extraction_plan(
    req: &DerivedViewRequest,
    wrap_nested_target_to_json: bool,
    base_cols: &[String],
) -> Result<BuiltExtractionPlan, String> {
    let has_header = req.header.as_ref().map(|h| h.has_header).unwrap_or(false);
    let header_sep = req
        .header
        .as_ref()
        .and_then(|h| h.header_sep.as_deref())
        .filter(|s| !s.is_empty())
        .unwrap_or(": ");
    let header_col_name = req
        .header
        .as_ref()
        .and_then(|h| h.header_col_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("log_header")
        .to_string();

    let raw_target_col_escaped = quote_ident(&req.target_column);
    let quoted_base_table = quote_ident(&req.base_table);

    let mut csv_where_clause = String::new();
    if let DerivedViewMode::Delimiter { format_type, .. } = &req.mode {
        if format_type == "csv" && req.first_row_is_header == Some(true) {
            if let Some(ref prefix) = req.first_row_header_prefix {
                if !prefix.is_empty() {
                    let prefix_64: String = prefix.chars().take(64).collect();
                    let escaped_prefix = prefix_64
                        .replace('\\', "\\\\")
                        .replace('\'', "''")
                        .replace('%', "\\%")
                        .replace('_', "\\_");
                    csv_where_clause = format!(
                        " WHERE {} NOT LIKE '{}%' ESCAPE '\\'",
                        raw_target_col_escaped, escaped_prefix
                    );
                }
            }
        }
    }

    let (cte_clause, target_col_for_extract, from_source_clause, header_project_clause) =
        if has_header {
            let sql_sep = escape_sql_str(header_sep);
            let sep_len = header_sep.chars().count();
            let q_hcol = quote_ident(&header_col_name);
            let cte_excl = build_select_exclude(
                base_cols,
                &[header_col_name.clone(), "_body".to_string()],
            );
            let cte = format!(
                "WITH split_log AS (\n  SELECT {excl},\n    split_part({col}, {sep}, 1) AS {hcol},\n    substr({col}, length(split_part({col}, {sep}, 1)) + {offset}) AS _body\n  FROM {base}{where_sql}\n)\n",
                excl = cte_excl,
                col = raw_target_col_escaped,
                sep = sql_sep,
                hcol = q_hcol,
                offset = sep_len + 1,
                base = quoted_base_table,
                where_sql = csv_where_clause,
            );
            (
                cte,
                "_body".to_string(),
                "FROM split_log".to_string(),
                format!("{}, ", q_hcol),
            )
        } else {
            (
                String::new(),
                raw_target_col_escaped.clone(),
                format!("FROM {}{}", quoted_base_table, csv_where_clause),
                String::new(),
            )
        };

    let mut new_col_names: Vec<String> = Vec::new();
    let mut seen_new_cols: HashSet<String> = HashSet::new();
    let mut push_new_col = |name: String| {
        if seen_new_cols.insert(name.clone()) {
            new_col_names.push(name);
        }
    };

    if has_header {
        push_new_col(header_col_name.clone());
    }

    let mut extract_clauses: Vec<String> = Vec::new();
    let mut extracted_col_names: Vec<String> = Vec::new();
    let run_unmatched_preflight;
    let mut is_passthrough_only = false;

    match &req.mode {
        DerivedViewMode::RegexCapture {
            regex_pattern,
            mappings,
        } => {
            if regex_pattern.trim().is_empty() {
                return Err("Regex pattern cannot be empty".to_string());
            }
            Regex::new(regex_pattern)
                .map_err(|e| format!("Invalid regular expression pattern: {}", e))?;

            let active: Vec<&DerivedFieldMapping> = mappings
                .iter()
                .filter(|m| m.enabled && !m.output_col_name.trim().is_empty())
                .collect();
            if active.is_empty() {
                return Err("Please select at least one Capture Group!".to_string());
            }

            let sql_regex = escape_sql_str(regex_pattern);
            for m in active {
                let out_name = m.output_col_name.trim().to_string();
                let col_type = normalize_col_type(m.col_type.as_deref())?;
                let grp_idx = m
                    .source_key_or_idx
                    .as_i64()
                    .or_else(|| value_to_source_string(&m.source_key_or_idx).parse::<i64>().ok())
                    .unwrap_or(1);
                let raw_expr = format!(
                    "regexp_extract({}, {}, {})",
                    target_col_for_extract, sql_regex, grp_idx
                );
                let expr = wrap_try_cast(raw_expr, &col_type);
                extract_clauses.push(format!("{} AS {}", expr, quote_ident(&out_name)));
                push_new_col(out_name.clone());
                if !extracted_col_names.contains(&out_name) {
                    extracted_col_names.push(out_name);
                }
            }
            run_unmatched_preflight = true;
        }

        DerivedViewMode::NestedJson {
            fields,
            use_arrow_syntax,
        } => {
            let active: Vec<&NestedJsonFieldMapping> = fields
                .iter()
                .filter(|f| f.enabled && !f.output_col_name.trim().is_empty())
                .collect();
            if active.is_empty() {
                return Err("Please select at least one nested JSON field to extract!".to_string());
            }

            let use_arrow = use_arrow_syntax.unwrap_or(false);
            for f in active {
                let out_name = f.output_col_name.trim().to_string();
                let col_type = normalize_col_type(f.col_type.as_deref())?;
                let path_expr = f
                    .json_path_expr
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| build_safe_duckdb_json_path(&f.path_segments));
                let raw_expr = wrap_safe_json_extract(
                    &target_col_for_extract,
                    wrap_nested_target_to_json,
                    has_header,
                    |src| {
                        if use_arrow {
                            build_arrow_path_expr(&format!("({})", src), &f.path_segments)
                        } else {
                            format!(
                                "json_extract_string({}, {})",
                                src,
                                escape_sql_str(&path_expr)
                            )
                        }
                    },
                );
                let expr = wrap_try_cast(raw_expr, &col_type);
                extract_clauses.push(format!("{} AS {}", expr, quote_ident(&out_name)));
                push_new_col(out_name);
            }
            run_unmatched_preflight = false;
        }

        DerivedViewMode::KeyValue {
            delimiter,
            kv_assign,
            quote_open,
            quote_close,
            mappings,
        } => {
            let active: Vec<&DerivedFieldMapping> = mappings
                .iter()
                .filter(|m| m.enabled && !m.output_col_name.trim().is_empty())
                .collect();
            if active.is_empty() {
                return Err("Please select at least one column to extract!".to_string());
            }

            let assign = kv_assign.trim();
            let delim = if delimiter.is_empty() { " " } else { delimiter.as_str() };
            let q_open = quote_open.as_deref().unwrap_or("\"");
            let q_close = quote_close.as_deref().unwrap_or("\"");

            let escaped_assign = escape_regex_meta(assign);
            let escaped_delim = if delim == " " {
                "\\s".to_string()
            } else {
                escape_regex_meta(delim)
            };
            let escaped_q_open = escape_regex_meta(q_open);
            let escaped_q_close = escape_regex_meta(q_close);
            let sql_delim = escape_sql_str(delim);

            // Preserve insertion order while grouping duplicate output_col_name for COALESCE
            let mut group_order: Vec<String> = Vec::new();
            let mut groups: HashMap<String, (String, Vec<&DerivedFieldMapping>)> = HashMap::new();
            for m in active {
                let out_name = m.output_col_name.trim().to_string();
                let col_type = normalize_col_type(m.col_type.as_deref())?;
                if !groups.contains_key(&out_name) {
                    group_order.push(out_name.clone());
                    groups.insert(out_name.clone(), (col_type, Vec::new()));
                }
                groups.get_mut(&out_name).unwrap().1.push(m);
            }

            for out_name in group_order {
                let (col_type, grp_mappings) = groups.remove(&out_name).unwrap();
                let mut expr_list: Vec<String> = Vec::new();

                for m in grp_mappings {
                    let key_or_idx = value_to_source_string(&m.source_key_or_idx);
                    let is_positional = m.token_index.is_some()
                        || is_str_x_token(&key_or_idx)
                        || (assign.is_empty()
                            && !key_or_idx.is_empty()
                            && key_or_idx.chars().all(|c| c.is_ascii_digit()));

                    if is_positional {
                        let idx = m
                            .token_index
                            .or_else(|| parse_str_token_index(&key_or_idx))
                            .unwrap_or(1)
                            .max(1);
                        if !assign.is_empty() {
                            let like_pat = format!(
                                "'%{}%'",
                                assign
                                    .replace('\\', "\\\\")
                                    .replace('\'', "''")
                                    .replace('%', "\\%")
                                    .replace('_', "\\_")
                            );
                            expr_list.push(format!(
                                "TRIM(list_extract(list_filter(str_split({}, {}), x -> trim(x) NOT LIKE {} ESCAPE '\\'), {}))",
                                target_col_for_extract, sql_delim, like_pat, idx
                            ));
                        } else {
                            expr_list.push(format!(
                                "TRIM(split_part({}, {}, {}))",
                                target_col_for_extract, sql_delim, idx
                            ));
                        }
                    } else {
                        let escaped_key = escape_regex_meta(&key_or_idx);
                        let expr = if !q_open.is_empty() && !q_close.is_empty() {
                            let pattern = format!(
                                r"(?:^|[\s{delim},;|]){key}\s*{assign}\s*(?:{qo}([^{qc}]*){qc}|([^\s{delim},;\r\n|&]+))",
                                delim = escaped_delim,
                                key = escaped_key,
                                assign = escaped_assign,
                                qo = escaped_q_open,
                                qc = escaped_q_close,
                            );
                            let sql_pat = escape_sql_str(&pattern);
                            format!(
                                "COALESCE(NULLIF(regexp_extract({t}, {p}, 1), ''), regexp_extract({t}, {p}, 2))",
                                t = target_col_for_extract,
                                p = sql_pat,
                            )
                        } else {
                            let pattern = format!(
                                r"(?:^|[\s{delim},;|]){key}\s*{assign}\s*([^\s{delim},;\r\n|&]+)",
                                delim = escaped_delim,
                                key = escaped_key,
                                assign = escaped_assign,
                            );
                            let sql_pat = escape_sql_str(&pattern);
                            format!("regexp_extract({}, {}, 1)", target_col_for_extract, sql_pat)
                        };
                        expr_list.push(expr);
                    }
                }

                let combined = if expr_list.len() == 1 {
                    expr_list.into_iter().next().unwrap()
                } else {
                    let parts: Vec<String> = expr_list
                        .into_iter()
                        .map(|e| format!("NULLIF({}, '')", e))
                        .collect();
                    format!("COALESCE({})", parts.join(", "))
                };

                let final_expr = wrap_try_cast(combined, &col_type);
                extract_clauses.push(format!("{} AS {}", final_expr, quote_ident(&out_name)));
                push_new_col(out_name.clone());
                if !extracted_col_names.contains(&out_name) {
                    extracted_col_names.push(out_name);
                }
            }
            run_unmatched_preflight = true;
        }

        DerivedViewMode::Delimiter {
            format_type,
            delimiter,
            trim,
            collapse_delimiters,
            mappings,
        } => {
            let fmt = format_type.trim().to_ascii_lowercase();
            let active: Vec<&DerivedFieldMapping> = mappings
                .iter()
                .filter(|m| m.enabled && !m.output_col_name.trim().is_empty())
                .collect();

            if fmt == "raw" && active.is_empty() {
                if has_header {
                    extract_clauses.push("_body AS \"payload\"".to_string());
                    push_new_col("payload".to_string());
                }
                is_passthrough_only = true;
                run_unmatched_preflight = false;
            } else {
                if active.is_empty() {
                    return Err("Please select at least one column to extract!".to_string());
                }

                match fmt.as_str() {
                    "json" => {
                        for m in active {
                            let key = value_to_source_string(&m.source_key_or_idx);
                            let out_name = m.output_col_name.trim().to_string();
                            let col_type = normalize_col_type(m.col_type.as_deref())?;
                            let explicit_json_path = m
                                .json_path
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string);
                            let raw_expr = wrap_safe_json_extract(
                                &target_col_for_extract,
                                wrap_nested_target_to_json,
                                has_header,
                                |src| {
                                    if let Some(ref explicit_path) = explicit_json_path {
                                        format!(
                                            "json_extract_string({}, {})",
                                            src,
                                            escape_sql_str(explicit_path)
                                        )
                                    } else if key.starts_with('$') {
                                        format!(
                                            "json_extract_string({}, {})",
                                            src,
                                            escape_sql_str(&key)
                                        )
                                    } else if key.contains('.') {
                                        let segments: Vec<String> =
                                            key.split('.').map(str::to_string).collect();
                                        let nested_path = build_safe_duckdb_json_path(&segments);
                                        let flat_path =
                                            build_safe_duckdb_json_path(&[key.clone()]);
                                        format!(
                                            "COALESCE(json_extract_string({src}, {pn}), json_extract_string({src}, {pf}))",
                                            src = src,
                                            pn = escape_sql_str(&nested_path),
                                            pf = escape_sql_str(&flat_path),
                                        )
                                    } else {
                                        let path = build_safe_duckdb_json_path(&[key.clone()]);
                                        format!(
                                            "json_extract_string({}, {})",
                                            src,
                                            escape_sql_str(&path)
                                        )
                                    }
                                },
                            );
                            let expr = wrap_try_cast(raw_expr, &col_type);
                            extract_clauses.push(format!("{} AS {}", expr, quote_ident(&out_name)));
                            push_new_col(out_name.clone());
                            if !extracted_col_names.contains(&out_name) {
                                extracted_col_names.push(out_name);
                            }
                        }
                    }
                    "json_array" | "arr" => {
                        for m in active {
                            let idx = m
                                .source_key_or_idx
                                .as_i64()
                                .or_else(|| {
                                    value_to_source_string(&m.source_key_or_idx)
                                        .parse::<i64>()
                                        .ok()
                                })
                                .unwrap_or(0)
                                .max(0);
                            let out_name = m.output_col_name.trim().to_string();
                            let col_type = normalize_col_type(m.col_type.as_deref())?;
                            let raw_expr = wrap_safe_json_extract(
                                &target_col_for_extract,
                                wrap_nested_target_to_json,
                                has_header,
                                |src| format!("json_extract_string({}, '$[{}]')", src, idx),
                            );
                            let expr = wrap_try_cast(raw_expr, &col_type);
                            extract_clauses.push(format!("{} AS {}", expr, quote_ident(&out_name)));
                            push_new_col(out_name.clone());
                            if !extracted_col_names.contains(&out_name) {
                                extracted_col_names.push(out_name);
                            }
                        }
                    }
                    "csv" => {
                        let delim = delimiter.as_deref().filter(|s| !s.is_empty()).unwrap_or(",");
                        let sql_delim = escape_sql_str(delim);
                        let regex_delim = escape_regex_meta(delim);
                        let do_trim = trim.unwrap_or(true);
                        let use_fast_split = active.len() > 100;

                        for m in active {
                            let key_str = value_to_source_string(&m.source_key_or_idx);
                            let idx = m
                                .token_index
                                .or_else(|| parse_str_token_index(&key_str))
                                .unwrap_or(1)
                                .max(1);
                            let rep_count = idx.saturating_sub(1);
                            let out_name = m.output_col_name.trim().to_string();
                            let col_type = normalize_col_type(m.col_type.as_deref())?;

                            let mut expr = if use_fast_split || rep_count >= 900 {
                                format!(
                                    "TRIM(list_extract(str_split({}, {}), {}), '\"')",
                                    target_col_for_extract, sql_delim, idx
                                )
                            } else {
                                let pattern = format!(
                                    r#"^(?:(?:"[^"]*"|[^{d}]*){d}){{{rep}}}(?:"([^"]*)"|([^{d}]*))"#,
                                    d = regex_delim,
                                    rep = rep_count,
                                );
                                let sql_pat = escape_sql_str(&pattern);
                                format!(
                                    "COALESCE(NULLIF(regexp_extract({t}, {p}, 1), ''), regexp_extract({t}, {p}, 2))",
                                    t = target_col_for_extract,
                                    p = sql_pat,
                                )
                            };

                            if do_trim {
                                expr = format!("TRIM({})", expr);
                            }
                            let final_expr = wrap_try_cast(expr, &col_type);
                            extract_clauses
                                .push(format!("{} AS {}", final_expr, quote_ident(&out_name)));
                            push_new_col(out_name.clone());
                            if !extracted_col_names.contains(&out_name) {
                                extracted_col_names.push(out_name);
                            }
                        }
                    }
                    _ => {
                        // "space" or "raw" delimited
                        let delim_raw = delimiter.as_deref().unwrap_or(" ");
                        let delim = if delim_raw == "\\t" { "\t" } else { delim_raw };
                        let collapse = collapse_delimiters.unwrap_or(true);

                        for m in active {
                            let key_str = value_to_source_string(&m.source_key_or_idx);
                            let idx = m
                                .token_index
                                .or_else(|| parse_str_token_index(&key_str))
                                .unwrap_or(1)
                                .max(1);
                            let out_name = m.output_col_name.trim().to_string();
                            let col_type = normalize_col_type(m.col_type.as_deref())?;

                            let (split_target, split_delim) = if collapse {
                                if delim == " " || delim == "\t" {
                                    (
                                        format!(
                                            "regexp_replace({}, '\\s+', ' ', 'g')",
                                            target_col_for_extract
                                        ),
                                        " ".to_string(),
                                    )
                                } else {
                                    let esc_rx = escape_regex_meta(delim);
                                    let pat = format!("({})+", esc_rx);
                                    (
                                        format!(
                                            "regexp_replace({}, {}, {}, 'g')",
                                            target_col_for_extract,
                                            escape_sql_str(&pat),
                                            escape_sql_str(delim)
                                        ),
                                        delim.to_string(),
                                    )
                                }
                            } else {
                                (target_col_for_extract.clone(), delim.to_string())
                            };

                            let sql_split_delim = if split_delim == " " {
                                "' '".to_string()
                            } else {
                                escape_sql_str(&split_delim)
                            };

                            let raw_expr = format!(
                                "CASE WHEN contains({st}, {sd}) THEN TRIM(split_part({st}, {sd}, {idx})) ELSE NULL END",
                                st = split_target,
                                sd = sql_split_delim,
                                idx = idx,
                            );
                            let final_expr = wrap_try_cast(raw_expr, &col_type);
                            extract_clauses
                                .push(format!("{} AS {}", final_expr, quote_ident(&out_name)));
                            push_new_col(out_name.clone());
                            if !extracted_col_names.contains(&out_name) {
                                extracted_col_names.push(out_name);
                            }
                        }
                    }
                }
                run_unmatched_preflight = true;
            }
        }
    }

    Ok(BuiltExtractionPlan {
        cte_clause,
        from_source_clause,
        header_project_clause,
        target_col_for_extract,
        extract_clauses,
        new_col_names,
        extracted_col_names,
        header_col_name: if has_header { Some(header_col_name) } else { None },
        run_unmatched_preflight,
        is_passthrough_only,
    })
}

fn build_select_exclude(base_cols: &[String], candidates: &[String]) -> String {
    let mut excluded = Vec::new();
    for c in candidates {
        if base_cols.iter().any(|bc| bc == c) && !excluded.contains(c) {
            excluded.push(c.clone());
        }
    }
    if excluded.is_empty() {
        "*".to_string()
    } else {
        let joined: Vec<String> = excluded.iter().map(|c| quote_ident(c)).collect();
        format!("* EXCLUDE ({})", joined.join(", "))
    }
}

/// Build and execute derived view DDL atomically on `state`'s DuckDB pool,
/// run preflight unmatched check, register `DerivedViewSpec`, and return `SchemaDto`.
pub async fn create_derived_view_with_state(
    state: &AppState,
    req: DerivedViewRequest,
) -> Result<DerivedViewResponse, String> {
    if req.base_table.trim().is_empty() {
        return Err("Missing required 'baseTable' in create_derived_view".to_string());
    }
    if req.target_column.trim().is_empty() {
        return Err("Missing required 'targetColumn' in create_derived_view".to_string());
    }

    // Validate & build initial extraction plan first (catches invalid regex / col_type before DB calls)
    let _ = build_extraction_plan(&req, false, &[])?;

    // Ensure base_table and any ancestor derived views / stale parquet paths are materialized
    ensure_table_or_derived_chain_exists(state, &req.base_table).await?;

    let view_name = match req.view_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(explicit) => explicit.to_string(),
        None => {
            let map = state.derived_views.read().await;
            allocate_next_rx_view_name(&req.base_table, &map)
        }
    };

    let pool = state.get_duckdb_pool().await;
    let base_schema = pool.eval_schema(req.base_table.clone()).await?;
    let base_cols = &base_schema.columns;

    // For JSON extraction modes, inspect native DuckDB SQL type via DESCRIBE so STRUCT/MAP/LIST/UNION/[]
    // columns are wrapped with `to_json(...)` while VARCHAR and JSON columns are guarded with `json_valid(...)`.
    let is_json_extract_mode = match &req.mode {
        DerivedViewMode::NestedJson { .. } => true,
        DerivedViewMode::Delimiter { format_type, .. } => {
            let fmt = format_type.trim().to_ascii_lowercase();
            fmt == "json" || fmt == "json_array" || fmt == "arr"
        }
        _ => false,
    };
    let needs_to_json = if is_json_extract_mode {
        let quoted_base = quote_ident(&req.base_table);
        let target_col = req.target_column.clone();
        let native_type: Option<String> = pool
            .eval_ui_conn(move |conn| {
                let desc_sql = format!("DESCRIBE {};", quoted_base);
                let mut stmt = conn.prepare(&desc_sql).map_err(|e| e.to_string())?;
                let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                    let cname: String = row.get(0).unwrap_or_default();
                    let ctype: String = row.get(1).unwrap_or_default();
                    if cname == target_col {
                        return Ok(Some(ctype));
                    }
                }
                Ok(None)
            })
            .await
            .unwrap_or(None);

        native_type
            .as_deref()
            .map(|t| {
                let up = t.trim().to_ascii_uppercase();
                up.starts_with("STRUCT")
                    || up.starts_with("MAP")
                    || up.starts_with("LIST")
                    || up.starts_with("UNION")
                    || up.ends_with("[]")
            })
            .unwrap_or(false)
    } else {
        false
    };

    let plan = build_extraction_plan(&req, needs_to_json, base_cols)?;
    let has_header = req.header.as_ref().map(|h| h.has_header).unwrap_or(false);

    // When `has_header` is true, `split_log` exposes `base_cols` (minus shadowed hdr/_body)
    // plus `<header_col_name>` and `"_body"`. The outer SELECT must exclude `"_body"` and
    // `<header_col_name>` (since `header_project_clause` projects `<header_col_name>` explicitly),
    // preventing internal `_body` leakage and `<header_col_name>_1` duplication.
    let mut effective_source_cols = base_cols.clone();
    let mut base_exclude_candidates = plan.new_col_names.clone();
    if let Some(ref hcol) = plan.header_col_name {
        if !effective_source_cols.contains(hcol) {
            effective_source_cols.push(hcol.clone());
        }
        if !effective_source_cols.iter().any(|c| c == "_body") {
            effective_source_cols.push("_body".to_string());
        }
        if !base_exclude_candidates.contains(hcol) {
            base_exclude_candidates.push(hcol.clone());
        }
        if !base_exclude_candidates.iter().any(|c| c == "_body") {
            base_exclude_candidates.push("_body".to_string());
        }
    }

    let base_exclude = build_select_exclude(&effective_source_cols, &base_exclude_candidates);

    let unmatched_col_name = format!("unmatched_{}", req.target_column);
    let mut final_new_col_names = plan.new_col_names.clone();
    let mut has_unmatched_col = false;

    let create_view_sql = if plan.run_unmatched_preflight && !plan.extracted_col_names.is_empty() {
        let all_null_cond: String = plan
            .extracted_col_names
            .iter()
            .map(|c| {
                let q = quote_ident(c);
                format!("({q} IS NULL OR CAST({q} AS VARCHAR) = '')")
            })
            .collect::<Vec<_>>()
            .join(" AND ");

        let preflight_select = format!(
            "{cte}SELECT {excl}, {hproj}{extracts} {from}",
            cte = plan.cte_clause,
            excl = base_exclude,
            hproj = plan.header_project_clause,
            extracts = plan.extract_clauses.join(", "),
            from = plan.from_source_clause,
        );
        let preflight_sql = format!(
            "SELECT EXISTS (SELECT 1 FROM ({}) _sub WHERE ({}) LIMIT 1)",
            preflight_select, all_null_cond
        );

        let preflight_res = pool
            .eval_ui_conn(move |conn| {
                let mut stmt = conn.prepare(&preflight_sql).map_err(|e| e.to_string())?;
                stmt.query_row([], |r| r.get::<_, bool>(0))
                    .map_err(|e| e.to_string())
            })
            .await;

        let has_unmatched_rows = match preflight_res {
            Ok(b) => b,
            Err(err) => {
                tracing::warn!(
                    "Derived view preflight check failed for '{}': {}",
                    view_name,
                    err
                );
                true
            }
        };
        if has_unmatched_rows {
            has_unmatched_col = true;
            let mut exclude_with_unmatched = base_exclude_candidates.clone();
            exclude_with_unmatched.push(unmatched_col_name.clone());
            let excl_final = build_select_exclude(&effective_source_cols, &exclude_with_unmatched);

            let (extra_src_select, outer_excl, outer_unmatched_target) = if has_header {
                (
                    format!(", {} AS \"_pulex_unmatched_src\"", plan.target_col_for_extract),
                    "* EXCLUDE (\"_pulex_unmatched_src\")",
                    "\"_pulex_unmatched_src\"".to_string(),
                )
            } else {
                (String::new(), "*", plan.target_col_for_extract.clone())
            };

            let base_extract_sql = format!(
                "{cte}SELECT {excl}, {hproj}{extracts}{extra_src} {from}",
                cte = plan.cte_clause,
                excl = excl_final,
                hproj = plan.header_project_clause,
                extracts = plan.extract_clauses.join(", "),
                extra_src = extra_src_select,
                from = plan.from_source_clause,
            );
            let unmatched_clause = format!(
                "CASE WHEN ({cond}) THEN {target} ELSE NULL END AS {ucol}",
                cond = all_null_cond,
                target = outer_unmatched_target,
                ucol = quote_ident(&unmatched_col_name),
            );
            if !final_new_col_names.contains(&unmatched_col_name) {
                final_new_col_names.push(unmatched_col_name.clone());
            }
            format!(
                "CREATE OR REPLACE VIEW {v} AS SELECT {outer_excl}, {unmatched} FROM ({base}) _sub_extract",
                v = quote_ident(&view_name),
                outer_excl = outer_excl,
                unmatched = unmatched_clause,
                base = base_extract_sql,
            )
        } else {
            format!(
                "CREATE OR REPLACE VIEW {v} AS {sel}",
                v = quote_ident(&view_name),
                sel = preflight_select,
            )
        }
    } else if !plan.extract_clauses.is_empty() {
        let cols_part = format!(
            "{excl}, {hproj}{extracts}",
            excl = base_exclude,
            hproj = plan.header_project_clause,
            extracts = plan.extract_clauses.join(", "),
        );
        format!(
            "CREATE OR REPLACE VIEW {v} AS {cte}SELECT {cols} {from}",
            v = quote_ident(&view_name),
            cte = plan.cte_clause,
            cols = cols_part,
            from = plan.from_source_clause,
        )
    } else if plan.is_passthrough_only && has_header {
        let cols_part = format!(
            "{excl}, {hproj}",
            excl = base_exclude,
            hproj = plan.header_project_clause.trim_end_matches(", "),
        );
        format!(
            "CREATE OR REPLACE VIEW {v} AS {cte}SELECT {cols} {from}",
            v = quote_ident(&view_name),
            cte = plan.cte_clause,
            cols = cols_part,
            from = plan.from_source_clause,
        )
    } else {
        format!(
            "CREATE OR REPLACE VIEW {v} AS {cte}SELECT * {from}",
            v = quote_ident(&view_name),
            cte = plan.cte_clause,
            from = plan.from_source_clause,
        )
    };

    let ddl_exec = create_view_sql.clone();
    pool.eval_ui_conn(move |conn| conn.execute_batch(&ddl_exec).map_err(|e| e.to_string()))
        .await?;

    let show_rec = req.show_record_count.unwrap_or(true);
    let already_has_rec = base_cols.iter().any(|c| c == "Rec")
        || final_new_col_names.iter().any(|c| c == "Rec");
    let schema_target = if show_rec && !already_has_rec {
        format!(
            "SELECT *, 1 AS \"Rec\" FROM {} WHERE 1=0",
            quote_ident(&view_name)
        )
    } else {
        view_name.clone()
    };
    let schema = pool.eval_schema(schema_target).await?;

    let regex_pattern_opt = match &req.mode {
        DerivedViewMode::RegexCapture { regex_pattern, .. } => Some(regex_pattern.clone()),
        _ => None,
    };

    let project_id = if let Some(parent_pid) = state
        .get_derived_view(&req.base_table)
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
        base_table: req.base_table.clone(),
        sql_ddl: create_view_sql.clone(),
        source_column: Some(req.target_column.clone()),
        regex_pattern: regex_pattern_opt,
        created_at_ms: current_time_ms(),
        project_id,
    };
    state.register_derived_view(spec).await?;

    Ok(DerivedViewResponse {
        view_name,
        base_table: req.base_table,
        sql_ddl: create_view_sql,
        new_columns: final_new_col_names,
        has_unmatched_col,
        schema,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable::ToadConfig;
    use serde_json::json;

    fn make_state(label: &str) -> (std::path::PathBuf, AppState) {
        let dir = std::env::temp_dir().join(format!(
            "pulex_view_builder_{}_{}",
            label,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let state = AppState::new(dir.clone(), ToadConfig::default());
        (dir, state)
    }

    #[tokio::test]
    async fn test_delimiter_csv_unmatched_pruning_and_passthrough() {
        let (dir, state) = make_state("delim_csv");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_base\" (\"line\" VARCHAR); \
                 INSERT INTO \"tbl_base\" VALUES \
                   ('hdr: 10,alpha'), \
                   ('hdr: 20,beta');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        // 1. 100% matched CSV with header split -> unmatched_line must be auto-pruned
        let resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_base".to_string(),
                target_column: "line".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "csv".to_string(),
                    delimiter: Some(",".to_string()),
                    trim: Some(true),
                    collapse_delimiters: None,
                    mappings: vec![
                        DerivedFieldMapping {
                            source_key_or_idx: json!("str001"),
                            output_col_name: "num_id".to_string(),
                            col_type: Some("BIGINT".to_string()),
                            enabled: true,
                            token_index: Some(1),
                            json_path: None,
                        },
                        DerivedFieldMapping {
                            source_key_or_idx: json!("str002"),
                            output_col_name: "tag".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                            token_index: Some(2),
                            json_path: None,
                        },
                    ],
                },
                header: Some(HeaderSplitSpec {
                    has_header: true,
                    header_sep: Some(": ".to_string()),
                    header_col_name: Some("prefix".to_string()),
                }),
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("CSV derived view should succeed");

        assert_eq!(resp.view_name, "tbl_base_rx1");
        assert!(!resp.has_unmatched_col);
        assert_eq!(resp.new_columns, vec!["prefix", "num_id", "tag"]);
        assert!(resp.schema.columns.contains(&"Rec".to_string()));
        assert!(resp.schema.columns.contains(&"num_id".to_string()));

        // Verify persisted in derived_views.json
        assert!(dir.join("derived_views.json").exists());
        assert!(state.get_derived_view("tbl_base_rx1").await.is_some());

        // 2. Second view from SAME base_table must allocate _rx2 without colliding with _rx1
        let resp2 = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_base".to_string(),
                target_column: "line".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "raw".to_string(),
                    delimiter: Some(" ".to_string()),
                    trim: Some(true),
                    collapse_delimiters: None,
                    mappings: Vec::new(),
                },
                header: Some(HeaderSplitSpec {
                    has_header: true,
                    header_sep: Some(": ".to_string()),
                    header_col_name: Some("log_header".to_string()),
                }),
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(false),
            },
        )
        .await
        .expect("raw + has_header passthrough should succeed");

        assert_eq!(resp2.view_name, "tbl_base_rx2");
        assert!(resp2.new_columns.contains(&"payload".to_string()));
        assert!(!resp2.schema.columns.contains(&"Rec".to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_kv_coalesce_nested_json_collision_and_regex_unmatched_and_chain_restart() {
        let (dir, state) = make_state("kv_json_regex");
        let pq_path = dir.join("base_events.parquet");
        let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");

        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn({
            let pq_s = pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "COPY (SELECT \
                        'src=10.0.0.1 user=\"O''Reilly\"' AS \"kv_col\", \
                        '{{\"Event\":{{\"#text\":4624,\"key\\\"q\":\"val1\"}}}}' AS \"json_col\", \
                        'https://evil.example/a.exe' AS \"url_col\", \
                        'old_val' AS \"existing_col\", \
                        'old_unmatched' AS \"unmatched_url_col\" \
                     UNION ALL \
                     SELECT \
                        'src_ip=10.0.0.2 user=alice', \
                        '{{\"Event\":{{\"#text\":4625,\"key\\\"q\":\"val2\"}}}}', \
                        'no-match', \
                        'old_val2', \
                        'old_unmatched2') TO '{}' (FORMAT PARQUET);",
                    pq_s
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .unwrap();

        pool.eval_ui_conn({
            let pq_s = pq_str.clone();
            move |conn| {
                conn.execute_batch(&format!(
                    "CREATE OR REPLACE VIEW \"tbl_chain\" AS SELECT * FROM read_parquet('{}');",
                    pq_s
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .unwrap();
        state
            .register_view_parquet_path("tbl_chain".to_string(), pq_path.clone())
            .await;

        // Step 1: KeyValue COALESCE (src + src_ip -> ip)
        let kv_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_chain".to_string(),
                target_column: "kv_col".to_string(),
                view_name: None,
                mode: DerivedViewMode::KeyValue {
                    delimiter: " ".to_string(),
                    kv_assign: "=".to_string(),
                    quote_open: Some("\"".to_string()),
                    quote_close: Some("\"".to_string()),
                    mappings: vec![
                        DerivedFieldMapping {
                            source_key_or_idx: json!("src"),
                            output_col_name: "ip".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: None,
                        },
                        DerivedFieldMapping {
                            source_key_or_idx: json!("src_ip"),
                            output_col_name: "ip".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: None,
                        },
                    ],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("KV coalesce view should succeed");
        assert_eq!(kv_resp.view_name, "tbl_chain_rx1");
        assert!(!kv_resp.has_unmatched_col);

        // Step 2: Chained NestedJson on _rx1 with special keys & colliding column `existing_col`
        let json_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_chain_rx1".to_string(),
                target_column: "json_col".to_string(),
                view_name: None,
                mode: DerivedViewMode::NestedJson {
                    fields: vec![
                        NestedJsonFieldMapping {
                            path_segments: vec!["Event".to_string(), "#text".to_string()],
                            json_path_expr: None,
                            output_col_name: "existing_col".to_string(), // collides with base table
                            col_type: Some("BIGINT".to_string()),
                            enabled: true,
                        },
                        NestedJsonFieldMapping {
                            path_segments: vec!["Event".to_string(), "key\"q".to_string()],
                            json_path_expr: None,
                            output_col_name: "quoted_key".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                        },
                    ],
                    use_arrow_syntax: Some(false),
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("NestedJson view with collision should succeed");
        assert_eq!(json_resp.view_name, "tbl_chain_rx1_rx2");
        assert!(json_resp.sql_ddl.contains("* EXCLUDE (\"existing_col\")"));

        // Step 3: Chained RegexCapture on _rx1_rx2 with unmatched rows AND colliding unmatched_url_col
        let rx_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_chain_rx1_rx2".to_string(),
                target_column: "url_col".to_string(),
                view_name: None,
                mode: DerivedViewMode::RegexCapture {
                    regex_pattern: r"https?://([^/]+)/(.*)".to_string(),
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!(1),
                        output_col_name: "host".to_string(),
                        col_type: Some("VARCHAR".to_string()),
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("RegexCapture with colliding unmatched_url_col should succeed");
        assert!(rx_resp.has_unmatched_col);
        assert!(rx_resp.sql_ddl.contains("\"unmatched_url_col\""));

        // Invalid regex must be rejected cleanly before touching DuckDB
        let bad_rx = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_chain".to_string(),
                target_column: "url_col".to_string(),
                view_name: None,
                mode: DerivedViewMode::RegexCapture {
                    regex_pattern: "([unclosed".to_string(),
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!(1),
                        output_col_name: "host".to_string(),
                        col_type: None,
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await;
        assert!(bad_rx.is_err());

        // Engine restart drops in-memory DuckDB views; recursive ancestor materialization must recover the full chain!
        pool.restart().await.expect("engine restart");
        ensure_table_or_derived_chain_exists(&state, &rx_resp.view_name)
            .await
            .expect("recursive chain recovery after engine restart must succeed");

        let rows: Vec<(String, i64, String, Option<String>)> = pool
            .eval_ui_conn({
                let vname = rx_resp.view_name.clone();
                move |conn| {
                    let mut stmt = conn
                        .prepare(&format!(
                            "SELECT \"ip\", \"existing_col\", \"quoted_key\", \"host\" FROM \"{}\" ORDER BY \"existing_col\"",
                            vname
                        ))
                        .map_err(|e| e.to_string())?;
                    let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                    let mut out = Vec::new();
                    while let Some(r) = q.next().map_err(|e| e.to_string())? {
                        out.push((
                            r.get(0).unwrap_or_default(),
                            r.get(1).unwrap_or(0),
                            r.get(2).unwrap_or_default(),
                            r.get(3).ok(),
                        ));
                    }
                    Ok(out)
                }
            })
            .await
            .expect("query recovered chained derived view");

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "10.0.0.1");
        assert_eq!(rows[0].1, 4624);
        assert_eq!(rows[0].2, "val1");
        assert_eq!(rows[0].3.as_deref(), Some("evil.example"));
        assert_eq!(rows[1].0, "10.0.0.2");
        assert_eq!(rows[1].1, 4625);
        assert_eq!(rows[1].2, "val2");
        assert_eq!(rows[1].3.as_deref(), Some(""));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_wide_csv_injection_guard_serde_and_cycle_detection() {
        let (dir, state) = make_state("wide_csv_sec");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_wide\" (\"csv\" VARCHAR); \
                 INSERT INTO \"tbl_wide\" VALUES ('a,b,c');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        // 1. Wide CSV (> 100 columns or idx >= 900) must use list_extract(str_split(...))
        let wide_mappings: Vec<DerivedFieldMapping> = (1..=105)
            .map(|i| DerivedFieldMapping {
                source_key_or_idx: json!(format!("str{:03}", i)),
                output_col_name: format!("c{}", i),
                col_type: Some("VARCHAR".to_string()),
                enabled: true,
                token_index: Some(i),
                json_path: None,
            })
            .collect();

        let wide_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_wide".to_string(),
                target_column: "csv".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "csv".to_string(),
                    delimiter: Some(",".to_string()),
                    trim: Some(true),
                    collapse_delimiters: None,
                    mappings: wide_mappings,
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("wide CSV view should succeed");
        assert!(wide_resp.sql_ddl.contains("list_extract(str_split("));

        // 2. SQL injection attempt in col_type must be rejected before DuckDB execution
        let bad_type = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_wide".to_string(),
                target_column: "csv".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "csv".to_string(),
                    delimiter: Some(",".to_string()),
                    trim: Some(true),
                    collapse_delimiters: None,
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!(1),
                        output_col_name: "evil".to_string(),
                        col_type: Some("VARCHAR); DROP TABLE tbl_wide; --".to_string()),
                        enabled: true,
                        token_index: Some(1),
                        json_path: None,
                    }],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await;
        assert!(bad_type.is_err());

        // 3. Serde camelCase + snake_case tolerance on DerivedViewRequest
        let snake_req: DerivedViewRequest = serde_json::from_value(json!({
            "base_table": "tbl_wide",
            "target_column": "csv",
            "show_record_count": false,
            "mode": {
                "kind": "regexCapture",
                "regex_pattern": "(a)",
                "mappings": [{
                    "source_key_or_idx": 1,
                    "output_col_name": "g1",
                    "col_type": "VARCHAR",
                    "enabled": true
                }]
            }
        }))
        .expect("snake_case DerivedViewRequest");
        assert_eq!(snake_req.base_table, "tbl_wide");
        assert_eq!(snake_req.show_record_count, Some(false));

        // 4. Cycle guard in ensure_table_or_derived_chain_exists
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "cyc_a".to_string(),
                base_table: "cyc_b".to_string(),
                sql_ddl: "SELECT 1".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 0,
                project_id: None,
            })
            .await
            .unwrap();
        state
            .register_derived_view(DerivedViewSpec {
                view_name: "cyc_b".to_string(),
                base_table: "cyc_a".to_string(),
                sql_ddl: "SELECT 1".to_string(),
                source_column: None,
                regex_pattern: None,
                created_at_ms: 0,
                project_id: None,
            })
            .await
            .unwrap();

        let cyc_res = ensure_table_or_derived_chain_exists(&state, "cyc_a").await;
        assert!(cyc_res.is_err());
        assert!(cyc_res.unwrap_err().contains("Cycle detected"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_derived_view_mode_camel_case_and_snake_case_deserialization_all_modes() {
        // 1. Delimiter mode (camelCase)
        let delim_req: DerivedViewRequest = serde_json::from_value(json!({
            "baseTable": "tbl_1",
            "targetColumn": "msg",
            "showRecordCount": true,
            "mode": {
                "kind": "delimiter",
                "formatType": "csv",
                "delimiter": ",",
                "trim": true,
                "collapseDelimiters": false,
                "mappings": [{
                    "sourceKeyOrIdx": "str001",
                    "outputColName": "c1",
                    "colType": "VARCHAR",
                    "enabled": true,
                    "tokenIndex": 1
                }]
            }
        }))
        .expect("camelCase Delimiter request");
        match delim_req.mode {
            DerivedViewMode::Delimiter {
                format_type,
                collapse_delimiters,
                ..
            } => {
                assert_eq!(format_type, "csv");
                assert_eq!(collapse_delimiters, Some(false));
            }
            _ => panic!("Expected Delimiter mode"),
        }

        // 2. KeyValue mode (camelCase)
        let kv_req: DerivedViewRequest = serde_json::from_value(json!({
            "baseTable": "tbl_1",
            "targetColumn": "msg",
            "mode": {
                "kind": "keyValue",
                "delimiter": " ",
                "kvAssign": "=",
                "quoteOpen": "\"",
                "quoteClose": "\"",
                "mappings": [{
                    "sourceKeyOrIdx": "src",
                    "outputColName": "src_ip",
                    "enabled": true
                }]
            }
        }))
        .expect("camelCase KeyValue request");
        match kv_req.mode {
            DerivedViewMode::KeyValue {
                kv_assign,
                quote_open,
                quote_close,
                ..
            } => {
                assert_eq!(kv_assign, "=");
                assert_eq!(quote_open.as_deref(), Some("\""));
                assert_eq!(quote_close.as_deref(), Some("\""));
            }
            _ => panic!("Expected KeyValue mode"),
        }

        // 3. NestedJson mode (camelCase)
        let nj_req: DerivedViewRequest = serde_json::from_value(json!({
            "baseTable": "tbl_1",
            "targetColumn": "meta",
            "mode": {
                "kind": "nestedJson",
                "useArrowSyntax": true,
                "fields": [{
                    "pathSegments": ["Event", "ID"],
                    "jsonPathExpr": "$.\"Event\".\"ID\"",
                    "outputColName": "event_id",
                    "colType": "BIGINT",
                    "enabled": true
                }]
            }
        }))
        .expect("camelCase NestedJson request");
        match nj_req.mode {
            DerivedViewMode::NestedJson {
                use_arrow_syntax,
                fields,
            } => {
                assert_eq!(use_arrow_syntax, Some(true));
                assert_eq!(fields.len(), 1);
                assert_eq!(fields[0].output_col_name, "event_id");
            }
            _ => panic!("Expected NestedJson mode"),
        }

        // 4. RegexCapture mode (camelCase)
        let rx_req: DerivedViewRequest = serde_json::from_value(json!({
            "baseTable": "tbl_1",
            "targetColumn": "msg",
            "mode": {
                "kind": "regexCapture",
                "regexPattern": "(\\d+)",
                "mappings": [{
                    "sourceKeyOrIdx": 1,
                    "outputColName": "num",
                    "enabled": true
                }]
            }
        }))
        .expect("camelCase RegexCapture request");
        match rx_req.mode {
            DerivedViewMode::RegexCapture { regex_pattern, .. } => {
                assert_eq!(regex_pattern, "(\\d+)");
            }
            _ => panic!("Expected RegexCapture mode"),
        }
    }

    #[tokio::test]
    async fn test_nested_json_struct_column_and_existing_rec_column_no_duplicate() {
        let (dir, state) = make_state("struct_and_rec");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_struct_rec\" AS \
                 SELECT 1::BIGINT AS \"Rec\", \
                        {'host': 'web01', 'port': 443} AS \"meta\", \
                        '{\"k\": \"v\"}' AS \"raw_json\";",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        // 1. NestedJson on STRUCT column must wrap with to_json(...) AND not fail on existing "Rec"
        let struct_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_struct_rec".to_string(),
                target_column: "meta".to_string(),
                view_name: None,
                mode: DerivedViewMode::NestedJson {
                    fields: vec![
                        NestedJsonFieldMapping {
                            path_segments: vec!["host".to_string()],
                            json_path_expr: None,
                            output_col_name: "host".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                        },
                        NestedJsonFieldMapping {
                            path_segments: vec!["port".to_string()],
                            json_path_expr: None,
                            output_col_name: "port".to_string(),
                            col_type: Some("BIGINT".to_string()),
                            enabled: true,
                        },
                    ],
                    use_arrow_syntax: Some(false),
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("NestedJson on STRUCT with existing Rec must succeed");

        assert!(struct_resp.sql_ddl.contains("to_json(\"meta\")"));
        assert_eq!(
            struct_resp.schema.columns.iter().filter(|c| c.as_str() == "Rec").count(),
            1,
            "Schema must contain exactly one Rec column without duplicate"
        );

        let extracted: (String, i64) = pool
            .eval_ui_conn({
                let v = struct_resp.view_name.clone();
                move |conn| {
                    conn.query_row(
                        &format!("SELECT \"host\", \"port\" FROM \"{}\" LIMIT 1", v),
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(|e| e.to_string())
                }
            })
            .await
            .expect("query extracted STRUCT fields");
        assert_eq!(extracted, ("web01".to_string(), 443));

        // 2. NestedJson on VARCHAR column must NOT wrap with to_json(...)
        let varchar_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_struct_rec".to_string(),
                target_column: "raw_json".to_string(),
                view_name: None,
                mode: DerivedViewMode::NestedJson {
                    fields: vec![NestedJsonFieldMapping {
                        path_segments: vec!["k".to_string()],
                        json_path_expr: None,
                        output_col_name: "k_val".to_string(),
                        col_type: Some("VARCHAR".to_string()),
                        enabled: true,
                    }],
                    use_arrow_syntax: Some(false),
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("NestedJson on VARCHAR must succeed");
        assert!(!varchar_resp.sql_ddl.contains("to_json("));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_has_header_excludes_body_and_handles_existing_hdr_and_body_cols() {
        let (dir, state) = make_state("header_chain_no_leak");
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_hdr_base\" (\"line\" VARCHAR, \"hdr\" VARCHAR, \"_body\" VARCHAR); \
                 INSERT INTO \"tbl_hdr_base\" VALUES \
                   ('new_h1: k=1', 'old_h1', 'old_b1'), \
                   ('new_h2: other=2', 'old_h2', 'old_b2');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        let resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_hdr_base".to_string(),
                target_column: "line".to_string(),
                view_name: None,
                mode: DerivedViewMode::KeyValue {
                    delimiter: " ".to_string(),
                    kv_assign: "=".to_string(),
                    quote_open: None,
                    quote_close: None,
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!("k"),
                        output_col_name: "k_val".to_string(),
                        col_type: Some("VARCHAR".to_string()),
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: Some(HeaderSplitSpec {
                    has_header: true,
                    header_sep: Some(": ".to_string()),
                    header_col_name: Some("hdr".to_string()),
                }),
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("has_header with existing hdr and _body must succeed");

        assert!(!resp.schema.columns.contains(&"_body".to_string()));
        assert!(!resp.schema.columns.contains(&"hdr_1".to_string()));
        assert!(!resp.schema.columns.contains(&"_body_1".to_string()));
        assert!(!resp.schema.columns.contains(&"_pulex_unmatched_src".to_string()));
        assert_eq!(
            resp.schema.columns.iter().filter(|c| c.as_str() == "hdr").count(),
            1
        );
        assert!(resp.has_unmatched_col);

        let rows: Vec<(String, String, Option<String>)> = pool
            .eval_ui_conn({
                let v = resp.view_name.clone();
                move |conn| {
                    let mut stmt = conn
                        .prepare(&format!(
                            "SELECT \"hdr\", \"k_val\", \"unmatched_line\" FROM \"{}\" ORDER BY \"hdr\"",
                            v
                        ))
                        .map_err(|e| e.to_string())?;
                    let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                    let mut out = Vec::new();
                    while let Some(r) = q.next().map_err(|e| e.to_string())? {
                        out.push((
                            r.get(0).unwrap_or_default(),
                            r.get(1).unwrap_or_default(),
                            r.get(2).ok(),
                        ));
                    }
                    Ok(out)
                }
            })
            .await
            .unwrap();
        assert_eq!(rows[0], ("new_h1".to_string(), "1".to_string(), None));
        assert_eq!(rows[1], ("new_h2".to_string(), "".to_string(), Some("other=2".to_string())));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_simple_json_malformed_rows_and_nested_dot_path_on_duckdb() {
        let (dir, state) = make_state("simple_json_dirty_nested");
        let pool = state.get_duckdb_pool().await;

        let valid_ntfs = serde_json::json!({
            "FullPath": "/$MFT",
            "MFTID": 0,
            "SI_Times": {
                "AccessedTime": "2019-12-11T15:51:23.3842006Z"
            },
            "Hardlinks": ["$MFT"],
            "OSPath": "\\\\.\\C:\\$MFT"
        })
        .to_string();

        // ~370 byte truncated JSON string simulating mid-record truncation in CSV
        let truncated_370 = format!(
            "{{\"FullPath\":\"/Windows/System32/{}\",\"SI_Times\":{{\"AccessedTime\":\"2019-12-11T15:51",
            "a".repeat(285)
        );
        assert!(truncated_370.len() >= 350);

        pool.eval_ui_conn({
            let valid_s = escape_sql_str(&valid_ntfs);
            let trunc_s = escape_sql_str(&truncated_370);
            move |conn| {
                conn.execute_batch(&format!(
                    "CREATE TABLE \"tbl_ntfs\" (\"row_id\" INTEGER, \"NtfsMetadata\" VARCHAR); \
                     INSERT INTO \"tbl_ntfs\" VALUES \
                       (1, {valid}), \
                       (2, '{{/'), \
                       (3, {trunc}), \
                       (4, ''), \
                       (5, NULL), \
                       (6, 'not json'), \
                       (7, '123');",
                    valid = valid_s,
                    trunc = trunc_s
                ))
                .map_err(|e| e.to_string())
            }
        })
        .await
        .unwrap();

        // 1a. Visual JSON extraction with explicit json_path AND nested dot-path fallback
        let resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_ntfs".to_string(),
                target_column: "NtfsMetadata".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "json".to_string(),
                    delimiter: None,
                    trim: None,
                    collapse_delimiters: None,
                    mappings: vec![
                        DerivedFieldMapping {
                            source_key_or_idx: json!("FullPath"),
                            output_col_name: "FullPath".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: Some("$.FullPath".to_string()),
                        },
                        DerivedFieldMapping {
                            source_key_or_idx: json!("SI_Times.AccessedTime"),
                            output_col_name: "SI_Times.AccessedTime".to_string(),
                            col_type: Some("TIMESTAMP".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: Some("$.SI_Times.AccessedTime".to_string()),
                        },
                        DerivedFieldMapping {
                            source_key_or_idx: json!("SI_Times.AccessedTime"),
                            output_col_name: "AccessedTime_Fallback".to_string(),
                            col_type: Some("TIMESTAMP".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: None,
                        },
                        DerivedFieldMapping {
                            source_key_or_idx: json!("Hardlinks"),
                            output_col_name: "Hardlinks".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: None,
                        },
                    ],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("Simple JSON extraction with malformed rows must succeed");

        assert!(resp.has_unmatched_col);
        assert!(resp.sql_ddl.contains("json_valid"));

        // Query ALL rows + filter + sort on extracted columns (must not throw Malformed JSON)
        let rows: Vec<(i32, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)> = pool
            .eval_ui_conn({
                let v = resp.view_name.clone();
                move |conn| {
                    let mut stmt = conn
                        .prepare(&format!(
                            "SELECT \"row_id\", \"FullPath\", CAST(\"SI_Times.AccessedTime\" AS VARCHAR), \
                             CAST(\"AccessedTime_Fallback\" AS VARCHAR), \"Hardlinks\", \"unmatched_NtfsMetadata\" \
                             FROM \"{}\" ORDER BY \"row_id\" ASC",
                            v
                        ))
                        .map_err(|e| e.to_string())?;
                    let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                    let mut out = Vec::new();
                    while let Some(r) = q.next().map_err(|e| e.to_string())? {
                        out.push((
                            r.get(0).map_err(|e| e.to_string())?,
                            r.get(1).ok(),
                            r.get(2).ok(),
                            r.get(3).ok(),
                            r.get(4).ok(),
                            r.get(5).ok(),
                        ));
                    }
                    Ok(out)
                }
            })
            .await
            .expect("querying all rows of simple JSON view with dirty rows must succeed");

        assert_eq!(rows.len(), 7);
        assert_eq!(rows[0].1.as_deref(), Some("/$MFT"));
        assert!(rows[0].2.as_deref().unwrap_or("").starts_with("2019-12-11"));
        assert!(rows[0].3.as_deref().unwrap_or("").starts_with("2019-12-11"));
        assert_eq!(rows[0].4.as_deref(), Some("[\"$MFT\"]"));
        assert_eq!(rows[0].5, None);

        // Dirty rows (2..=7) must yield NULL for extracted fields and populate unmatched_NtfsMetadata
        for idx in 1..=6 {
            assert_eq!(rows[idx].1, None, "row {} FullPath must be NULL", idx + 1);
            assert_eq!(rows[idx].2, None, "row {} AccessedTime must be NULL", idx + 1);
            assert_eq!(rows[idx].3, None, "row {} fallback AccessedTime must be NULL", idx + 1);
        }
        assert_eq!(rows[1].5.as_deref(), Some("{/"));
        assert_eq!(rows[5].5.as_deref(), Some("not json"));
        assert_eq!(rows[6].5.as_deref(), Some("123"));

        // Filtering & sorting on extracted columns must succeed without Malformed JSON error
        let filtered_count: i64 = pool
            .eval_ui_conn({
                let v = resp.view_name.clone();
                move |conn| {
                    conn.query_row(
                        &format!(
                            "SELECT COUNT(*) FROM (SELECT * FROM \"{}\" WHERE \"FullPath\" = '/$MFT' ORDER BY \"SI_Times.AccessedTime\" DESC)",
                            v
                        ),
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())
                }
            })
            .await
            .expect("filter + sort on extracted JSON columns must succeed");
        assert_eq!(filtered_count, 1);

        // 1b. 100% valid JSON table -> unmatched column must be auto-pruned
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_clean_json\" (\"meta\" VARCHAR); \
                 INSERT INTO \"tbl_clean_json\" VALUES ('{\"a\":1}'), ('{\"a\":2}');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        let clean_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_clean_json".to_string(),
                target_column: "meta".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "json".to_string(),
                    delimiter: None,
                    trim: None,
                    collapse_delimiters: None,
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!("a"),
                        output_col_name: "a".to_string(),
                        col_type: Some("BIGINT".to_string()),
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("100% valid JSON view must succeed");
        assert!(!clean_resp.has_unmatched_col);

        // 1c. has_header = true with malformed _body in Simple JSON mode
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_hdr_json\" (\"line\" VARCHAR); \
                 INSERT INTO \"tbl_hdr_json\" VALUES ('ok: {\"k\":\"v1\"}'), ('bad: {/broken');",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        let hdr_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_hdr_json".to_string(),
                target_column: "line".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "json".to_string(),
                    delimiter: None,
                    trim: None,
                    collapse_delimiters: None,
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!("k"),
                        output_col_name: "k_val".to_string(),
                        col_type: Some("VARCHAR".to_string()),
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: Some(HeaderSplitSpec {
                    has_header: true,
                    header_sep: Some(": ".to_string()),
                    header_col_name: Some("hdr".to_string()),
                }),
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(false),
            },
        )
        .await
        .expect("has_header JSON with malformed _body must succeed");
        assert!(hdr_resp.has_unmatched_col);

        let hdr_rows: Vec<(String, Option<String>, Option<String>)> = pool
            .eval_ui_conn({
                let v = hdr_resp.view_name.clone();
                move |conn| {
                    let mut stmt = conn
                        .prepare(&format!(
                            "SELECT \"hdr\", \"k_val\", \"unmatched_line\" FROM \"{}\" ORDER BY \"hdr\" DESC",
                            v
                        ))
                        .map_err(|e| e.to_string())?;
                    let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                    let mut out = Vec::new();
                    while let Some(r) = q.next().map_err(|e| e.to_string())? {
                        out.push((r.get(0).map_err(|e| e.to_string())?, r.get(1).ok(), r.get(2).ok()));
                    }
                    Ok(out)
                }
            })
            .await
            .unwrap();
        assert_eq!(hdr_rows[0], ("ok".to_string(), Some("v1".to_string()), None));
        assert_eq!(hdr_rows[1], ("bad".to_string(), None, Some("{/broken".to_string())));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_json_array_nested_json_arrow_and_native_struct_list_dirty_rows() {
        let (dir, state) = make_state("json_arr_arrow_struct");
        let pool = state.get_duckdb_pool().await;

        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_arr_dirty\" (\"id\" INTEGER, \"arr_col\" VARCHAR); \
                 INSERT INTO \"tbl_arr_dirty\" VALUES \
                   (1, '[\"alpha\", 42]'), \
                   (2, '[broken'), \
                   (3, NULL); \
                 CREATE TABLE \"tbl_nested_dirty\" (\"id\" INTEGER, \"raw_json\" VARCHAR); \
                 INSERT INTO \"tbl_nested_dirty\" VALUES \
                   (1, '{\"a\":{\"b\":\"hello\"}}'), \
                   (2, '{/'), \
                   (3, ''), \
                   (4, NULL); \
                 CREATE TABLE \"tbl_native_complex\" AS \
                   SELECT {'host': 'web01', 'port': 443} AS \"meta_struct\", \
                          ['first', 'second'] AS \"items_list\";",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .unwrap();

        // 1. Delimiter "arr" with malformed row
        let arr_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_arr_dirty".to_string(),
                target_column: "arr_col".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "arr".to_string(),
                    delimiter: None,
                    trim: None,
                    collapse_delimiters: None,
                    mappings: vec![
                        DerivedFieldMapping {
                            source_key_or_idx: json!(0),
                            output_col_name: "item_0".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: None,
                        },
                        DerivedFieldMapping {
                            source_key_or_idx: json!(1),
                            output_col_name: "item_1".to_string(),
                            col_type: Some("BIGINT".to_string()),
                            enabled: true,
                            token_index: None,
                            json_path: None,
                        },
                    ],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("arr extraction with malformed rows must succeed");
        assert!(arr_resp.has_unmatched_col);

        let arr_rows: Vec<(i32, Option<String>, Option<i64>, Option<String>)> = pool
            .eval_ui_conn({
                let v = arr_resp.view_name.clone();
                move |conn| {
                    let mut stmt = conn
                        .prepare(&format!(
                            "SELECT \"id\", \"item_0\", \"item_1\", \"unmatched_arr_col\" FROM \"{}\" ORDER BY \"id\"",
                            v
                        ))
                        .map_err(|e| e.to_string())?;
                    let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                    let mut out = Vec::new();
                    while let Some(r) = q.next().map_err(|e| e.to_string())? {
                        out.push((r.get(0).map_err(|e| e.to_string())?, r.get(1).ok(), r.get(2).ok(), r.get(3).ok()));
                    }
                    Ok(out)
                }
            })
            .await
            .unwrap();
        assert_eq!(arr_rows[0], (1, Some("alpha".to_string()), Some(42), None));
        assert_eq!(arr_rows[1], (2, None, None, Some("[broken".to_string())));
        assert_eq!(arr_rows[2], (3, None, None, None));

        // 2. NestedJson with use_arrow_syntax = false AND true on dirty VARCHAR column
        for use_arrow in [false, true] {
            let nj_resp = create_derived_view_with_state(
                &state,
                DerivedViewRequest {
                    base_table: "tbl_nested_dirty".to_string(),
                    target_column: "raw_json".to_string(),
                    view_name: None,
                    mode: DerivedViewMode::NestedJson {
                        fields: vec![NestedJsonFieldMapping {
                            path_segments: vec!["a".to_string(), "b".to_string()],
                            json_path_expr: None,
                            output_col_name: "ab_val".to_string(),
                            col_type: Some("VARCHAR".to_string()),
                            enabled: true,
                        }],
                        use_arrow_syntax: Some(use_arrow),
                    },
                    header: None,
                    first_row_is_header: None,
                    first_row_header_prefix: None,
                    show_record_count: Some(true),
                },
            )
            .await
            .expect("NestedJson with dirty rows must succeed");

            let nj_rows: Vec<(i32, Option<String>)> = pool
                .eval_ui_conn({
                    let v = nj_resp.view_name.clone();
                    move |conn| {
                        let mut stmt = conn
                            .prepare(&format!(
                                "SELECT \"id\", \"ab_val\" FROM \"{}\" ORDER BY \"id\"",
                                v
                            ))
                            .map_err(|e| e.to_string())?;
                        let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                        let mut out = Vec::new();
                        while let Some(r) = q.next().map_err(|e| e.to_string())? {
                            out.push((r.get(0).map_err(|e| e.to_string())?, r.get(1).ok()));
                        }
                        Ok(out)
                    }
                })
                .await
                .unwrap();
            assert_eq!(nj_rows[0], (1, Some("hello".to_string())));
            assert_eq!(nj_rows[1], (2, None));
            assert_eq!(nj_rows[2], (3, None));
            assert_eq!(nj_rows[3], (4, None));
        }

        // 3. Delimiter "json" on native STRUCT column & "arr" on native LIST column
        let struct_json_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_native_complex".to_string(),
                target_column: "meta_struct".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "json".to_string(),
                    delimiter: None,
                    trim: None,
                    collapse_delimiters: None,
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!("host"),
                        output_col_name: "host_val".to_string(),
                        col_type: Some("VARCHAR".to_string()),
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("Simple JSON on native STRUCT must succeed");
        assert!(struct_json_resp.sql_ddl.contains("to_json(\"meta_struct\")"));

        let list_arr_resp = create_derived_view_with_state(
            &state,
            DerivedViewRequest {
                base_table: "tbl_native_complex".to_string(),
                target_column: "items_list".to_string(),
                view_name: None,
                mode: DerivedViewMode::Delimiter {
                    format_type: "arr".to_string(),
                    delimiter: None,
                    trim: None,
                    collapse_delimiters: None,
                    mappings: vec![DerivedFieldMapping {
                        source_key_or_idx: json!(0),
                        output_col_name: "first_item".to_string(),
                        col_type: Some("VARCHAR".to_string()),
                        enabled: true,
                        token_index: None,
                        json_path: None,
                    }],
                },
                header: None,
                first_row_is_header: None,
                first_row_header_prefix: None,
                show_record_count: Some(true),
            },
        )
        .await
        .expect("Array extraction on native LIST must succeed");
        assert!(list_arr_resp.sql_ddl.contains("to_json(\"items_list\")"));

        let complex_vals: (String, String) = pool
            .eval_ui_conn({
                let vs = struct_json_resp.view_name.clone();
                let vl = list_arr_resp.view_name.clone();
                move |conn| {
                    let h: String = conn
                        .query_row(&format!("SELECT \"host_val\" FROM \"{}\" LIMIT 1", vs), [], |r| r.get(0))
                        .map_err(|e| e.to_string())?;
                    let f: String = conn
                        .query_row(&format!("SELECT \"first_item\" FROM \"{}\" LIMIT 1", vl), [], |r| r.get(0))
                        .map_err(|e| e.to_string())?;
                    Ok((h, f))
                }
            })
            .await
            .unwrap();
        assert_eq!(complex_vals, ("web01".to_string(), "first".to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
