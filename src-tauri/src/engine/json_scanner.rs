//! json_scanner.rs
//!
//! Native Rust JSON Schema Scanner (`pulex:scan_json_schema`).
//! Samples up to 1,000 non-empty JSON rows with a 50,000-row sparse-column outer guard,
//! recursively flattens nested JSON objects/arrays, infers DuckDB types (with BIGINT -> DOUBLE
//! promotion and ISO-8601 TIMESTAMP detection), and merges user customizations.

use crate::commands::query::ensure_table_or_derived_chain_exists;
use crate::state::AppState;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;

const SPARSE_OUTER_PROBE_LIMIT: usize = 50_000;
const MAX_SAMPLE_VALUE_CHARS: usize = 512;

fn default_sample_limit() -> usize {
    100
}

fn default_max_depth() -> usize {
    50
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanJsonSchemaRequest {
    #[serde(alias = "table_name")]
    pub table_name: String,
    #[serde(alias = "column_name")]
    pub column_name: String,
    #[serde(default = "default_sample_limit", alias = "sample_limit")]
    pub sample_limit: usize,
    #[serde(default, alias = "flatten_arrays")]
    pub flatten_arrays: bool,
    #[serde(default = "default_max_depth", alias = "max_depth")]
    pub max_depth: usize,
    #[serde(default, alias = "existing_fields")]
    pub existing_fields: Vec<DiscoveredLeafFieldDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLeafFieldDto {
    #[serde(alias = "path_segments")]
    pub path_segments: Vec<String>,
    #[serde(alias = "dot_path")]
    pub dot_path: String,
    #[serde(default, alias = "custom_col_name")]
    pub custom_col_name: String,
    #[serde(default, alias = "json_path_expr")]
    pub json_path_expr: String,
    #[serde(default, alias = "sample_value")]
    pub sample_value: String,
    #[serde(default, alias = "inferred_type")]
    pub inferred_type: String,
    #[serde(default, alias = "fill_rate")]
    pub fill_rate: f64,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScanJsonSchemaResponse {
    pub fields: Vec<DiscoveredLeafFieldDto>,
    pub total_scanned: usize,
    pub valid_row_count: usize,
    pub new_fields_count: usize,
}

fn iso_8601_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$")
            .expect("valid ISO-8601 regex")
    })
}

/// Escape characters inside a DuckDB quoted dot JSONPath segment: `\` -> `\\`, `"` -> `\"`.
pub fn escape_json_path_segment(segment: &str) -> String {
    segment.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Construct DuckDB quoted dot JSONPath expression: `$."seg1"."seg2"`.
pub fn build_safe_duckdb_json_path(segments: &[String]) -> String {
    if segments.is_empty() {
        return "$".to_string();
    }
    let mut out = String::from("$");
    for seg in segments {
        out.push_str(".\"");
        out.push_str(&escape_json_path_segment(seg));
        out.push('"');
    }
    out
}

/// Infer DuckDB type from a `serde_json::Value`.
pub fn infer_json_value_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "VARCHAR",
        Value::Bool(_) => "BOOLEAN",
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                "BIGINT"
            } else {
                "DOUBLE"
            }
        }
        Value::Array(_) | Value::Object(_) => "VARCHAR",
        Value::String(s) => {
            let trimmed = s.trim();
            if iso_8601_regex().is_match(trimmed) {
                "TIMESTAMP"
            } else {
                "VARCHAR"
            }
        }
    }
}

/// Truncate sample string to at most 512 chars on a valid UTF-8 char boundary,
/// appending `"..."` if truncated so total length stays `<= 512`.
pub fn truncate_sample_value(raw: &str) -> String {
    let char_count = raw.chars().count();
    if char_count <= MAX_SAMPLE_VALUE_CHARS {
        return raw.to_string();
    }
    let prefix: String = raw.chars().take(MAX_SAMPLE_VALUE_CHARS - 3).collect();
    format!("{}...", prefix)
}

fn format_sample_value(val: &Value) -> String {
    let raw = match val {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        Value::Array(_) | Value::Object(_) => {
            serde_json::to_string(val).unwrap_or_else(|_| "{}".to_string())
        }
    };
    truncate_sample_value(&raw)
}

#[derive(Debug, Clone)]
struct FieldAccumulator {
    path_segments: Vec<String>,
    dot_path: String,
    sample_value: String,
    inferred_type: String,
    occurrences: usize,
    has_non_null: bool,
}

fn record_leaf(
    value: &Value,
    segments: &[String],
    results: &mut HashMap<String, FieldAccumulator>,
) {
    if segments.is_empty() {
        return;
    }
    let dot_path = segments.join(".");
    let sample_str = format_sample_value(value);
    let inferred = infer_json_value_type(value);
    let is_non_null = !value.is_null();

    match results.get_mut(&dot_path) {
        None => {
            results.insert(
                dot_path.clone(),
                FieldAccumulator {
                    path_segments: segments.to_vec(),
                    dot_path,
                    sample_value: sample_str,
                    inferred_type: inferred.to_string(),
                    occurrences: 1,
                    has_non_null: is_non_null,
                },
            );
        }
        Some(existing) => {
            existing.occurrences += 1;
            if !existing.has_non_null && is_non_null {
                existing.sample_value = sample_str;
                existing.inferred_type = inferred.to_string();
                existing.has_non_null = true;
            } else if existing.has_non_null && is_non_null {
                if existing.inferred_type == "BIGINT" && inferred == "DOUBLE" {
                    existing.inferred_type = "DOUBLE".to_string();
                }
            }
        }
    }
}

fn traverse_recursive(
    current: &Value,
    current_segments: &mut Vec<String>,
    depth: usize,
    max_depth: usize,
    flatten_arrays: bool,
    results: &mut HashMap<String, FieldAccumulator>,
) {
    if depth > max_depth {
        record_leaf(current, current_segments, results);
        return;
    }

    match current {
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {
            record_leaf(current, current_segments, results);
        }
        Value::Array(arr) => {
            if flatten_arrays {
                for (i, item) in arr.iter().enumerate() {
                    current_segments.push(i.to_string());
                    traverse_recursive(
                        item,
                        current_segments,
                        depth + 1,
                        max_depth,
                        flatten_arrays,
                        results,
                    );
                    current_segments.pop();
                }
            } else {
                record_leaf(current, current_segments, results);
            }
        }
        Value::Object(map) => {
            if map.is_empty() {
                record_leaf(current, current_segments, results);
                return;
            }
            for (k, v) in map {
                current_segments.push(k.clone());
                traverse_recursive(
                    v,
                    current_segments,
                    depth + 1,
                    max_depth,
                    flatten_arrays,
                    results,
                );
                current_segments.pop();
            }
        }
    }
}

/// Pure-Rust JSON sample scanner over fetched JSON strings.
pub fn scan_json_rows(
    rows: &[String],
    flatten_arrays: bool,
    max_depth: usize,
    existing_fields: &[DiscoveredLeafFieldDto],
) -> ScanJsonSchemaResponse {
    let clamped_depth = max_depth.clamp(1, 100);
    let mut existing_map: HashMap<&str, &DiscoveredLeafFieldDto> = HashMap::new();
    for f in existing_fields {
        existing_map.insert(f.dot_path.as_str(), f);
    }

    let mut master: HashMap<String, FieldAccumulator> = HashMap::new();
    let mut valid_row_count: usize = 0;

    for raw in rows {
        let parsed: Value = match serde_json::from_str(raw.trim()) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let is_scannable = match &parsed {
            Value::Object(_) => true,
            Value::Array(_) => flatten_arrays,
            _ => false,
        };
        if !is_scannable {
            continue;
        }

        valid_row_count += 1;
        let mut row_map: HashMap<String, FieldAccumulator> = HashMap::new();
        let mut segments = Vec::new();
        traverse_recursive(
            &parsed,
            &mut segments,
            0,
            clamped_depth,
            flatten_arrays,
            &mut row_map,
        );

        for (dot_path, row_acc) in row_map {
            match master.get_mut(&dot_path) {
                None => {
                    master.insert(
                        dot_path,
                        FieldAccumulator {
                            path_segments: row_acc.path_segments,
                            dot_path: row_acc.dot_path,
                            sample_value: row_acc.sample_value,
                            inferred_type: row_acc.inferred_type,
                            occurrences: 1,
                            has_non_null: row_acc.has_non_null,
                        },
                    );
                }
                Some(existing) => {
                    existing.occurrences += 1;
                    if !existing.has_non_null && row_acc.has_non_null {
                        existing.sample_value = row_acc.sample_value;
                        existing.inferred_type = row_acc.inferred_type;
                        existing.has_non_null = true;
                    } else if existing.has_non_null && row_acc.has_non_null {
                        if existing.inferred_type == "BIGINT"
                            && row_acc.inferred_type == "DOUBLE"
                        {
                            existing.inferred_type = "DOUBLE".to_string();
                        }
                    }
                }
            }
        }
    }

    let denominator = valid_row_count.max(1) as f64;
    let mut fields = Vec::with_capacity(master.len());
    let mut new_fields_count: usize = 0;

    for acc in master.into_values() {
        let fill_rate = ((acc.occurrences as f64 / denominator) * 10_000.0).round() / 10_000.0;
        let json_path_expr = build_safe_duckdb_json_path(&acc.path_segments);

        if let Some(prior) = existing_map.get(acc.dot_path.as_str()) {
            let custom_col_name = if prior.custom_col_name.trim().is_empty() {
                acc.dot_path.clone()
            } else {
                prior.custom_col_name.clone()
            };
            let inferred_type = if prior.inferred_type.trim().is_empty() {
                acc.inferred_type
            } else {
                prior.inferred_type.clone()
            };
            let sample_value = if acc.has_non_null {
                acc.sample_value
            } else {
                prior.sample_value.clone()
            };
            fields.push(DiscoveredLeafFieldDto {
                path_segments: acc.path_segments,
                dot_path: acc.dot_path,
                custom_col_name,
                json_path_expr,
                sample_value,
                inferred_type,
                fill_rate,
                enabled: prior.enabled,
            });
        } else {
            new_fields_count += 1;
            fields.push(DiscoveredLeafFieldDto {
                path_segments: acc.path_segments,
                dot_path: acc.dot_path.clone(),
                custom_col_name: acc.dot_path,
                json_path_expr,
                sample_value: acc.sample_value,
                inferred_type: acc.inferred_type,
                fill_rate,
                enabled: true,
            });
        }
    }

    fields.sort_by(|a, b| a.dot_path.cmp(&b.dot_path));

    ScanJsonSchemaResponse {
        fields,
        total_scanned: rows.len(),
        valid_row_count,
        new_fields_count,
    }
}

fn is_complex_duckdb_json_type(sql_type: &str) -> bool {
    let up = sql_type.trim().to_ascii_uppercase();
    up == "JSON"
        || up.starts_with("STRUCT")
        || up.starts_with("MAP")
        || up.starts_with("LIST")
        || up.ends_with("[]")
}

/// Fetch bounded JSON sample rows from DuckDB using the 40 GB sparse-column guard and scan schema.
pub async fn scan_json_schema_with_state(
    state: &AppState,
    req: ScanJsonSchemaRequest,
) -> Result<ScanJsonSchemaResponse, String> {
    if req.table_name.trim().is_empty() {
        return Err("Missing required 'tableName' in scan_json_schema".to_string());
    }
    if req.column_name.trim().is_empty() {
        return Err("Missing required 'columnName' in scan_json_schema".to_string());
    }

    ensure_table_or_derived_chain_exists(state, &req.table_name).await?;

    let clamped_limit = req.sample_limit.clamp(1, 1000);
    let clamped_depth = req.max_depth.clamp(1, 100);
    let quoted_table = format!("\"{}\"", req.table_name.replace('"', "\"\""));
    let quoted_col = format!("\"{}\"", req.column_name.replace('"', "\"\""));
    let col_name_target = req.column_name.clone();

    let pool = state.get_duckdb_pool().await;
    let sample_rows = pool
        .eval_ui_conn(move |conn| {
            let desc_sql = format!("DESCRIBE {};", quoted_table);
            let mut stmt = conn
                .prepare(&desc_sql)
                .map_err(|e| format!("Failed to inspect schema for {}: {}", quoted_table, e))?;
            let mut desc_rows = stmt
                .query([])
                .map_err(|e| format!("Failed to describe {}: {}", quoted_table, e))?;

            let mut matched_type: Option<String> = None;
            while let Some(row) = desc_rows.next().map_err(|e| e.to_string())? {
                let cname: String = row.get(0).unwrap_or_default();
                let ctype: String = row.get(1).unwrap_or_else(|_| "VARCHAR".to_string());
                if cname == col_name_target {
                    matched_type = Some(ctype);
                    break;
                }
            }

            let col_type = matched_type.ok_or_else(|| {
                format!(
                    "Column '{}' not found in table '{}'",
                    col_name_target, quoted_table
                )
            })?;

            let col_expr = if is_complex_duckdb_json_type(&col_type) {
                format!("to_json({})::VARCHAR", quoted_col)
            } else {
                format!("CAST({} AS VARCHAR)", quoted_col)
            };

            let sample_sql = format!(
                "SELECT s FROM (\
                    SELECT {expr} AS s \
                    FROM (SELECT {col} FROM {tbl} LIMIT {outer_lim}) _outer \
                    WHERE {col} IS NOT NULL\
                ) _nn \
                WHERE s IS NOT NULL AND TRIM(s) <> '' \
                LIMIT {lim}",
                expr = col_expr,
                col = quoted_col,
                tbl = quoted_table,
                outer_lim = SPARSE_OUTER_PROBE_LIMIT,
                lim = clamped_limit,
            );

            let mut qstmt = conn
                .prepare(&sample_sql)
                .map_err(|e| format!("JSON sample prepare error: {}", e))?;
            let mut qrows = qstmt
                .query([])
                .map_err(|e| format!("JSON sample query error: {}", e))?;

            let mut out = Vec::new();
            while let Some(row) = qrows.next().map_err(|e| e.to_string())? {
                if let Ok(Some(s)) = row.get::<_, Option<String>>(0) {
                    out.push(s);
                }
            }
            Ok(out)
        })
        .await?;

    Ok(scan_json_rows(
        &sample_rows,
        req.flatten_arrays,
        clamped_depth,
        &req.existing_fields,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable::ToadConfig;
    use serde_json::json;

    #[test]
    fn test_special_keys_jsonpath_escaping_and_type_promotion() {
        let rows = vec![
            json!({
                "Event": {
                    "System": {
                        "EventID": { "#text": 4624 },
                        "Provider": { "#attributes": { "Name": "Microsoft-Windows", "@xmlns": "http://schemas.microsoft.com" } },
                        "TimeCreated": "2026-12-09T06:03:00.123Z"
                    },
                    "Metrics": {
                        "Score": 10,
                        "Active": true,
                        "Path.With.Dot": "C:\\Windows\\System32",
                        "Quote\"Key": "val"
                    },
                    "EmptyObj": {}
                }
            })
            .to_string(),
            json!({
                "Event": {
                    "Metrics": {
                        "Score": 12.5
                    }
                }
            })
            .to_string(),
            "not-valid-json".to_string(),
            "42".to_string(),
        ];

        let res = scan_json_rows(&rows, false, 50, &[]);
        assert_eq!(res.total_scanned, 4);
        assert_eq!(res.valid_row_count, 2);

        let by_path: HashMap<&str, &DiscoveredLeafFieldDto> = res
            .fields
            .iter()
            .map(|f| (f.dot_path.as_str(), f))
            .collect();

        // Alphabetical sorting check
        for w in res.fields.windows(2) {
            assert!(w[0].dot_path <= w[1].dot_path);
        }

        // BIGINT -> DOUBLE promotion
        assert_eq!(by_path["Event.Metrics.Score"].inferred_type, "DOUBLE");
        assert_eq!(by_path["Event.Metrics.Score"].fill_rate, 1.0);

        // Types & fill rate
        assert_eq!(by_path["Event.System.EventID.#text"].inferred_type, "BIGINT");
        assert_eq!(by_path["Event.System.EventID.#text"].fill_rate, 0.5);
        assert_eq!(
            by_path["Event.System.TimeCreated"].inferred_type,
            "TIMESTAMP"
        );
        assert_eq!(by_path["Event.Metrics.Active"].inferred_type, "BOOLEAN");
        assert_eq!(by_path["Event.EmptyObj"].sample_value, "{}");

        // Special key JSONPath escaping
        assert_eq!(
            by_path["Event.System.Provider.#attributes.@xmlns"].json_path_expr,
            "$."
                .to_string()
                + "\"Event\".\"System\".\"Provider\".\"#attributes\".\"@xmlns\""
        );
        assert_eq!(
            by_path["Event.Metrics.Quote\"Key"].json_path_expr,
            "$."
                .to_string()
                + "\"Event\".\"Metrics\".\"Quote\\\"Key\""
        );
    }

    #[test]
    fn test_flatten_arrays_truncation_and_existing_fields_merge() {
        let long_str = "x".repeat(600);
        let rows = vec![json!({
            "items": ["a", "b"],
            "blob": long_str,
            "count": 5
        })
        .to_string()];

        let existing = vec![DiscoveredLeafFieldDto {
            path_segments: vec!["count".to_string()],
            dot_path: "count".to_string(),
            custom_col_name: "total_items".to_string(),
            json_path_expr: "$." .to_string() + "\"count\"",
            sample_value: "5".to_string(),
            inferred_type: "VARCHAR".to_string(), // user override
            fill_rate: 1.0,
            enabled: false,
        }];

        let res = scan_json_rows(&rows, true, 50, &existing);
        let by_path: HashMap<&str, &DiscoveredLeafFieldDto> = res
            .fields
            .iter()
            .map(|f| (f.dot_path.as_str(), f))
            .collect();

        assert_eq!(by_path["items.0"].sample_value, "a");
        assert_eq!(by_path["items.1"].sample_value, "b");
        assert_eq!(by_path["blob"].sample_value.chars().count(), 512);
        assert!(by_path["blob"].sample_value.ends_with("..."));

        // Preserves customColName, enabled, and user-overridden inferredType
        assert_eq!(by_path["count"].custom_col_name, "total_items");
        assert_eq!(by_path["count"].enabled, false);
        assert_eq!(by_path["count"].inferred_type, "VARCHAR");
        assert_eq!(res.new_fields_count, 3); // items.0, items.1, blob
    }

    #[tokio::test]
    async fn test_scan_json_schema_with_state_struct_column_and_clamping() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_json_scan_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let state = AppState::new(tmp_dir.clone(), ToadConfig::default());
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_struct\" AS \
                 SELECT {'host': 'web01', 'port': 443} AS \"meta\", NULL::VARCHAR AS \"payload\" \
                 UNION ALL \
                 SELECT {'host': 'web02', 'port': 8443} AS \"meta\", '{\"ok\": true}' AS \"payload\";",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed struct table");

        // Scan STRUCT column via to_json(...)
        let res = scan_json_schema_with_state(
            &state,
            ScanJsonSchemaRequest {
                table_name: "tbl_struct".to_string(),
                column_name: "meta".to_string(),
                sample_limit: 9999, // must clamp to 1000 cleanly
                flatten_arrays: false,
                max_depth: 200, // must clamp to 100
                existing_fields: Vec::new(),
            },
        )
        .await
        .expect("scan struct column");

        assert_eq!(res.valid_row_count, 2);
        assert_eq!(res.fields.len(), 2);
        assert_eq!(res.fields[0].dot_path, "host");
        assert_eq!(res.fields[1].dot_path, "port");
        assert_eq!(res.fields[1].inferred_type, "BIGINT");

        // Scan sparse VARCHAR column (NULL rows skipped cleanly)
        let sparse_res = scan_json_schema_with_state(
            &state,
            ScanJsonSchemaRequest {
                table_name: "tbl_struct".to_string(),
                column_name: "payload".to_string(),
                sample_limit: 100,
                flatten_arrays: false,
                max_depth: 50,
                existing_fields: Vec::new(),
            },
        )
        .await
        .expect("scan sparse varchar column");
        assert_eq!(sparse_res.valid_row_count, 1);
        assert_eq!(sparse_res.fields[0].dot_path, "ok");
        assert_eq!(sparse_res.fields[0].inferred_type, "BOOLEAN");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_serde_snake_and_camel_tolerance_and_utf8_truncation() {
        let camel: ScanJsonSchemaRequest = serde_json::from_value(json!({
            "tableName": "tbl_1",
            "columnName": "raw",
            "sampleLimit": 200,
            "flattenArrays": true,
            "maxDepth": 10
        }))
        .expect("camelCase request");
        assert_eq!(camel.table_name, "tbl_1");
        assert_eq!(camel.sample_limit, 200);
        assert!(camel.flatten_arrays);

        let snake: ScanJsonSchemaRequest = serde_json::from_value(json!({
            "table_name": "tbl_2",
            "column_name": "payload",
            "sample_limit": 300,
            "flatten_arrays": false,
            "max_depth": 25
        }))
        .expect("snake_case request");
        assert_eq!(snake.table_name, "tbl_2");
        assert_eq!(snake.column_name, "payload");
        assert_eq!(snake.sample_limit, 300);

        let utf8_long = "\u{1F680}".repeat(600);
        let trunc = truncate_sample_value(&utf8_long);
        assert_eq!(trunc.chars().count(), 512);
        assert!(trunc.ends_with("..."));
    }
}
