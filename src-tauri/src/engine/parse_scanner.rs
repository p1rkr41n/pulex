//! parse_scanner.rs
//!
//! Native Rust Parse Deep-Scan & Batch Validation Engine (`pulex:parse_scan_sample`, `pulex:parse_validate_batch`).
//! Offloads sample scanning, format auto-detection, field candidate discovery,
//! and 1,000-row batch validation directly into Rust + DuckDB without pulling raw rows to JS.

use crate::commands::query::ensure_table_or_derived_chain_exists;
use crate::state::AppState;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const SPARSE_OUTER_PROBE_LIMIT: usize = 50_000;
pub const MAX_PREVIEW_SAMPLES: usize = 50;
pub const MAX_SCAN_LIMIT: usize = 1000;
pub const MAX_UNMATCHED_INSPECTOR_LINES: usize = 20;
pub const MAX_UNMATCHED_LINE_UNITS: usize = 200;

fn default_mode_simple() -> String {
    "simple".to_string()
}

fn default_format_kv() -> String {
    "kv".to_string()
}

fn default_space() -> String {
    " ".to_string()
}

fn default_header_sep() -> String {
    ": ".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsonPathSegment {
    Key(String),
    Index(usize),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredJsonLeafDto {
    pub segments: Vec<Value>,
    pub dot_path: String,
    pub json_path: String,
    pub sample_val: String,
    pub inferred_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractionRowDto {
    pub id: String,
    pub source_key_or_idx: Value,
    pub output_col_name: String,
    pub sample_val: String,
    pub col_type: String,
    pub fill_rate: f64,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub json_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UnmatchedSampleLineDto {
    pub row_idx: usize,
    pub line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedFormatConfigDto {
    pub format_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delimiter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kv_assign: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BatchValidationSummaryDto {
    pub total_evaluated: usize,
    pub unmatched_count: usize,
    pub match_pct: f64,
    pub unmatched_lines: Vec<UnmatchedSampleLineDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseScanSampleRequest {
    #[serde(default, alias = "table_name")]
    pub table_name: Option<String>,
    #[serde(default, alias = "column_name")]
    pub column_name: String,
    #[serde(default, alias = "sample_limit")]
    pub sample_limit: Option<usize>,
    #[serde(default, alias = "preview_limit")]
    pub preview_limit: Option<usize>,
    #[serde(default, alias = "inline_samples")]
    pub inline_samples: Option<Vec<String>>,
    #[serde(default, alias = "infer_values")]
    pub infer_values: Option<Vec<String>>,
    #[serde(default, alias = "auto_detect_format")]
    pub auto_detect_format: Option<bool>,
    #[serde(default, alias = "format_type")]
    pub format_type: Option<String>,
    #[serde(default, alias = "has_header")]
    pub has_header: Option<bool>,
    #[serde(default, alias = "header_sep")]
    pub header_sep: Option<String>,
    #[serde(default)]
    pub delimiter: Option<String>,
    #[serde(default, alias = "kv_assign")]
    pub kv_assign: Option<String>,
    #[serde(default, alias = "quote_open")]
    pub quote_open: Option<String>,
    #[serde(default, alias = "quote_close")]
    pub quote_close: Option<String>,
    #[serde(default, alias = "first_row_is_header")]
    pub first_row_is_header: Option<bool>,
    #[serde(default, alias = "schema_cols")]
    pub schema_cols: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParseScanSampleResponse {
    pub samples: Vec<String>,
    pub scanned_count: usize,
    pub detected_format: Option<DetectedFormatConfigDto>,
    pub candidates: Vec<ExtractionRowDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inferred_types: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseValidateBatchRequest {
    #[serde(default, alias = "table_name")]
    pub table_name: Option<String>,
    #[serde(default, alias = "column_name")]
    pub column_name: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default, alias = "inline_samples")]
    pub inline_samples: Option<Vec<String>>,
    #[serde(default = "default_mode_simple")]
    pub mode: String,
    #[serde(default = "default_format_kv", alias = "format_type")]
    pub format_type: String,
    #[serde(default = "default_space")]
    pub delimiter: String,
    #[serde(default, alias = "kv_assign")]
    pub kv_assign: String,
    #[serde(default, alias = "has_header")]
    pub has_header: bool,
    #[serde(default = "default_header_sep", alias = "header_sep")]
    pub header_sep: String,
    #[serde(default, alias = "regex_pattern")]
    pub regex_pattern: String,
}

#[derive(Debug, Clone)]
pub struct ScanDiscoveryOptions {
    pub format_type: String,
    pub has_header: bool,
    pub header_sep: String,
    pub delimiter: String,
    pub kv_assign: String,
    pub quote_open: String,
    pub quote_close: String,
    pub first_row_is_header: bool,
    pub schema_cols: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct BatchValidationParams {
    pub mode: String,
    pub format_type: String,
    pub delimiter: String,
    pub kv_assign: String,
    pub has_header: bool,
    pub header_sep: String,
    pub regex_pattern: String,
}

const JS_WS_CHARS: &str =
    "\t\n\x0B\x0C\r \u{00A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}";

fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\x0B'
            | '\x0C'
            | '\r'
            | ' '
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn js_split_ws(s: &str) -> Vec<&str> {
    if s.is_empty() {
        return vec![""];
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i <= s.len() {
        let rest = &s[i..];
        if let Some((ws_pos, ws_ch)) = rest.char_indices().find(|&(_, c)| is_js_whitespace(c)) {
            out.push(&rest[..ws_pos]);
            let mut next = i + ws_pos + ws_ch.len_utf8();
            while next < s.len() {
                if let Some(c) = s[next..].chars().next() {
                    if is_js_whitespace(c) {
                        next += c.len_utf8();
                        continue;
                    }
                }
                break;
            }
            i = next;
            if i == s.len() {
                out.push("");
                break;
            }
        } else {
            out.push(rest);
            break;
        }
    }
    out
}

fn js_split_sep(s: &str, sep: &str) -> Vec<String> {
    if sep.is_empty() {
        return s.chars().map(|c| c.to_string()).collect();
    }
    s.split(sep).map(|p| p.to_string()).collect()
}

fn js_math_round_pct(num: usize, den: usize) -> f64 {
    if den == 0 {
        return 0.0;
    }
    let x = (num as f64 / den as f64) * 100.0;
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn is_ascii_ident_only(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn is_ascii_int_str(s: &str) -> bool {
    let rest = s.strip_prefix('-').unwrap_or(s);
    !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())
}

fn is_ascii_float_str(s: &str) -> bool {
    let rest = s.strip_prefix('-').unwrap_or(s);
    let Some((int_part, frac_part)) = rest.split_once('.') else {
        return false;
    };
    !int_part.is_empty()
        && !frac_part.is_empty()
        && int_part.bytes().all(|b| b.is_ascii_digit())
        && frac_part.bytes().all(|b| b.is_ascii_digit())
}

fn starts_with_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10
        && b[0].is_ascii_digit()
        && b[1].is_ascii_digit()
        && b[2].is_ascii_digit()
        && b[3].is_ascii_digit()
        && b[4] == b'-'
        && b[5].is_ascii_digit()
        && b[6].is_ascii_digit()
        && b[7] == b'-'
        && b[8].is_ascii_digit()
        && b[9].is_ascii_digit()
}

fn starts_with_iso_datetime(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 19
        && starts_with_iso_date(s)
        && (b[10] == b'T' || b[10] == b' ')
        && b[11].is_ascii_digit()
        && b[12].is_ascii_digit()
        && b[13] == b':'
        && b[14].is_ascii_digit()
        && b[15].is_ascii_digit()
        && b[16] == b':'
        && b[17].is_ascii_digit()
        && b[18].is_ascii_digit()
}

fn format_js_number(f: f64) -> String {
    if f.is_nan() {
        return "NaN".to_string();
    }
    if f.is_infinite() {
        return if f > 0.0 {
            "Infinity".to_string()
        } else {
            "-Infinity".to_string()
        };
    }
    if f == 0.0 {
        return "0".to_string();
    }
    if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
        return (f as i64).to_string();
    }
    let s = f.to_string();
    s.strip_suffix(".0").unwrap_or(&s).to_string()
}

/// Build DuckDB JSONPath string from path segments (`$` + `.key` / `."escaped"` / `[idx]`).
pub fn build_duckdb_json_path(segments: &[JsonPathSegment]) -> String {
    let mut path = String::from("$");
    for seg in segments {
        match seg {
            JsonPathSegment::Index(idx) => {
                path.push('[');
                path.push_str(&idx.to_string());
                path.push(']');
            }
            JsonPathSegment::Key(key) => {
                if is_ascii_ident_only(key) {
                    path.push('.');
                    path.push_str(key);
                } else {
                    path.push_str(".\"");
                    path.push_str(&key.replace('\\', "\\\\").replace('"', "\\\""));
                    path.push('"');
                }
            }
        }
    }
    path
}

fn segments_to_values(segments: &[JsonPathSegment]) -> Vec<Value> {
    segments
        .iter()
        .map(|s| match s {
            JsonPathSegment::Index(i) => Value::from(*i as u64),
            JsonPathSegment::Key(k) => Value::String(k.clone()),
        })
        .collect()
}

fn segments_dot_path(segments: &[JsonPathSegment]) -> String {
    segments
        .iter()
        .map(|s| match s {
            JsonPathSegment::Index(i) => i.to_string(),
            JsonPathSegment::Key(k) => k.clone(),
        })
        .collect::<Vec<_>>()
        .join(".")
}

fn traverse_recursive(
    val: &Value,
    segments: &mut Vec<JsonPathSegment>,
    out: &mut Vec<DiscoveredJsonLeafDto>,
    seen: &mut HashSet<String>,
) {
    match val {
        Value::Null => {}
        Value::Object(map) => {
            if map.is_empty() {
                let dot_path = segments_dot_path(segments);
                if !dot_path.is_empty() && seen.insert(dot_path.clone()) {
                    out.push(DiscoveredJsonLeafDto {
                        segments: segments_to_values(segments),
                        dot_path,
                        json_path: build_duckdb_json_path(segments),
                        sample_val: "{}".to_string(),
                        inferred_type: "VARCHAR".to_string(),
                    });
                }
                return;
            }
            for (k, v) in map {
                segments.push(JsonPathSegment::Key(k.clone()));
                traverse_recursive(v, segments, out, seen);
                segments.pop();
            }
        }
        Value::Array(_) => {
            let dot_path = segments_dot_path(segments);
            if !dot_path.is_empty() && seen.insert(dot_path.clone()) {
                let sample_val = serde_json::to_string(val).unwrap_or_else(|_| "[]".to_string());
                out.push(DiscoveredJsonLeafDto {
                    segments: segments_to_values(segments),
                    dot_path,
                    json_path: build_duckdb_json_path(segments),
                    sample_val,
                    inferred_type: "VARCHAR".to_string(),
                });
            }
        }
        Value::Bool(b) => {
            let dot_path = segments_dot_path(segments);
            if seen.insert(dot_path.clone()) {
                out.push(DiscoveredJsonLeafDto {
                    segments: segments_to_values(segments),
                    dot_path,
                    json_path: build_duckdb_json_path(segments),
                    sample_val: b.to_string(),
                    inferred_type: "BOOLEAN".to_string(),
                });
            }
        }
        Value::Number(n) => {
            let dot_path = segments_dot_path(segments);
            if seen.insert(dot_path.clone()) {
                let is_int = n.is_i64()
                    || n.is_u64()
                    || n.as_f64()
                        .map(|f| f.is_finite() && f.fract() == 0.0)
                        .unwrap_or(false);
                let sample_val = if let Some(i) = n.as_i64() {
                    i.to_string()
                } else if let Some(u) = n.as_u64() {
                    u.to_string()
                } else if let Some(f) = n.as_f64() {
                    format_js_number(f)
                } else {
                    n.to_string()
                };
                out.push(DiscoveredJsonLeafDto {
                    segments: segments_to_values(segments),
                    dot_path,
                    json_path: build_duckdb_json_path(segments),
                    sample_val,
                    inferred_type: if is_int {
                        "BIGINT".to_string()
                    } else {
                        "DOUBLE".to_string()
                    },
                });
            }
        }
        Value::String(s) => {
            let dot_path = segments_dot_path(segments);
            if seen.insert(dot_path.clone()) {
                let str_trim = js_trim(s);
                let inferred_type = if starts_with_iso_datetime(str_trim) {
                    "TIMESTAMP"
                } else if is_ascii_int_str(str_trim) {
                    "BIGINT"
                } else if is_ascii_float_str(str_trim) {
                    "DOUBLE"
                } else if str_trim.eq_ignore_ascii_case("true")
                    || str_trim.eq_ignore_ascii_case("false")
                {
                    "BOOLEAN"
                } else {
                    "VARCHAR"
                };
                out.push(DiscoveredJsonLeafDto {
                    segments: segments_to_values(segments),
                    dot_path,
                    json_path: build_duckdb_json_path(segments),
                    sample_val: s.clone(),
                    inferred_type: inferred_type.to_string(),
                });
            }
        }
    }
}

/// Flatten leaf paths from a parsed `serde_json::Value` preserving discovery order.
pub fn traverse_json_leaves_from_value(val: &Value) -> Vec<DiscoveredJsonLeafDto> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut segments = Vec::new();
    traverse_recursive(val, &mut segments, &mut out, &mut seen);
    out
}

/// Infer default DuckDB column type from a sample string (ASCII-safe).
pub fn infer_type(val: &str) -> &'static str {
    if val.is_empty() {
        return "VARCHAR";
    }
    let trimmed = js_trim(val);
    if is_ascii_int_str(trimmed) {
        return "BIGINT";
    }
    if is_ascii_float_str(trimmed) {
        return "DOUBLE";
    }
    if trimmed.eq_ignore_ascii_case("true") || trimmed.eq_ignore_ascii_case("false") {
        return "BOOLEAN";
    }
    if starts_with_iso_date(trimmed) {
        return "TIMESTAMP";
    }
    "VARCHAR"
}

/// Generate lexicographically sortable `strXXX` column names (`1..999 -> str001..str999`, `>=1000 -> strA001..`).
pub fn format_str_col_name(mut idx: usize) -> String {
    if idx == 0 {
        idx = 1;
    }
    if idx <= 999 {
        return format!("str{:03}", idx);
    }
    let excess = idx - 1000;
    let block_idx = excess / 999;
    let offset = (excess % 999) + 1;
    let letter = char::from_u32(65 + (block_idx % 26) as u32).unwrap_or('A');
    let cycle = block_idx / 26;
    let prefix = if cycle > 0 {
        format!("{}{}", letter, cycle)
    } else {
        letter.to_string()
    };
    format!("str{}{:03}", prefix, offset)
}

/// Parse `strXXX` / `strAXXX` / `str_X` column names back into 1-based index.
pub fn parse_str_col_index(name: &str) -> Option<usize> {
    if name.is_empty() {
        return None;
    }
    let trimmed = js_trim(name);
    let bytes = trimmed.as_bytes();
    if bytes.len() < 4 {
        return None;
    }
    if !bytes[0].eq_ignore_ascii_case(&b's')
        || !bytes[1].eq_ignore_ascii_case(&b't')
        || !bytes[2].eq_ignore_ascii_case(&b'r')
    {
        return None;
    }

    if bytes.len() >= 7
        && bytes[3].is_ascii_alphabetic()
        && bytes[4..].iter().all(|b| b.is_ascii_digit())
    {
        let block = (bytes[3].to_ascii_uppercase() - b'A') as usize;
        if let Ok(offset) = trimmed[4..].parse::<usize>() {
            return Some(1000 + block * 999 + offset.saturating_sub(1));
        }
    }

    let num_start = if bytes[3] == b'_' { 4 } else { 3 };
    if num_start < bytes.len() && bytes[num_start..].iter().all(|b| b.is_ascii_digit()) {
        if let Ok(n) = trimmed[num_start..].parse::<usize>() {
            return Some(n);
        }
    }

    None
}

/// Determine maximum existing `strX` index across schema columns and optional extraction rows.
pub fn get_max_str_index(schema_cols: &[String], rows: &[ExtractionRowDto]) -> usize {
    let mut max_idx = 0usize;
    let mut check = |name: &str| {
        if let Some(n) = parse_str_col_index(name) {
            if n > max_idx {
                max_idx = n;
            }
        }
    };
    for col in schema_cols {
        check(col);
    }
    for r in rows {
        if let Some(s) = r.source_key_or_idx.as_str() {
            check(s);
        } else if let Some(n) = r.source_key_or_idx.as_i64() {
            check(&n.to_string());
        }
        check(&r.output_col_name);
    }
    max_idx
}

fn is_kv_token(tok: &str, assign_char: u8) -> bool {
    let bytes = tok.as_bytes();
    let Some(pos) = bytes.iter().position(|&b| b == assign_char) else {
        return false;
    };
    if pos == 0 {
        return false;
    }
    bytes[..pos]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

fn strip_header_prefix<'a>(body: &'a str, has_header: bool, header_sep: &str) -> &'a str {
    if !has_header || header_sep.is_empty() {
        return body;
    }
    let first_brace = body.find('{');
    let first_bracket = body.find('[');
    let Some(sep_idx) = body.find(header_sep) else {
        return body;
    };
    let brace_ok = first_brace.is_none_or(|b| sep_idx < b);
    let bracket_ok = first_bracket.is_none_or(|b| sep_idx < b);
    if brace_ok && bracket_ok {
        js_trim(&body[sep_idx + header_sep.len()..])
    } else {
        body
    }
}

/// Format auto-detection engine for sample log/event lines.
pub fn detect_format(
    text: &str,
    has_header: bool,
    header_sep: &str,
) -> Option<DetectedFormatConfigDto> {
    if text.is_empty() {
        return None;
    }
    let body = strip_header_prefix(js_trim(text), has_header, header_sep);

    if body.starts_with('{') && body.ends_with('}') && serde_json::from_str::<Value>(body).is_ok() {
        return Some(DetectedFormatConfigDto {
            format_type: "json".to_string(),
            delimiter: None,
            kv_assign: None,
        });
    }
    if body.starts_with('[') && body.ends_with(']') && serde_json::from_str::<Value>(body).is_ok() {
        return Some(DetectedFormatConfigDto {
            format_type: "arr".to_string(),
            delimiter: None,
            kv_assign: None,
        });
    }

    let detected_delim = if body.contains('¦') {
        "¦"
    } else if body.contains('|') {
        "|"
    } else if body.contains(';') {
        ";"
    } else if body.contains('\t') {
        "\t"
    } else {
        " "
    };

    let tokens: Vec<String> = if detected_delim == " " {
        js_split_ws(body)
            .into_iter()
            .map(|t| js_trim(t).to_string())
            .filter(|t| !t.is_empty())
            .collect()
    } else {
        body.split(detected_delim)
            .map(|t| js_trim(t).to_string())
            .filter(|t| !t.is_empty())
            .collect()
    };

    let kv_eq_count = tokens.iter().filter(|t| is_kv_token(t, b'=')).count();
    let kv_colon_count = tokens.iter().filter(|t| is_kv_token(t, b':')).count();
    let min_kv_needed = tokens.len().div_ceil(3);

    if kv_eq_count >= 2 && (kv_eq_count >= min_kv_needed || tokens.len() <= 4) {
        return Some(DetectedFormatConfigDto {
            format_type: "kv".to_string(),
            delimiter: Some(detected_delim.to_string()),
            kv_assign: Some("=".to_string()),
        });
    }
    if kv_colon_count >= 2 && (kv_colon_count >= min_kv_needed || tokens.len() <= 4) {
        return Some(DetectedFormatConfigDto {
            format_type: "kv".to_string(),
            delimiter: Some(detected_delim.to_string()),
            kv_assign: Some(":".to_string()),
        });
    }

    if body.contains("\",\"") || (body.contains(',') && body.bytes().filter(|&b| b == b',').count() >= 2)
    {
        return Some(DetectedFormatConfigDto {
            format_type: "csv".to_string(),
            delimiter: Some(",".to_string()),
            kv_assign: Some(String::new()),
        });
    }

    if detected_delim == " " && tokens.len() >= 2 {
        return Some(DetectedFormatConfigDto {
            format_type: "space".to_string(),
            delimiter: Some(" ".to_string()),
            kv_assign: Some(String::new()),
        });
    }

    Some(DetectedFormatConfigDto {
        format_type: "raw".to_string(),
        delimiter: Some(detected_delim.to_string()),
        kv_assign: Some(String::new()),
    })
}

fn expand_js_ws_chars() -> Vec<char> {
    let mut chars = vec![
        '\t', '\n', '\x0B', '\x0C', '\r', ' ', '\u{00A0}', '\u{1680}', '\u{2028}', '\u{2029}',
        '\u{202F}', '\u{205F}', '\u{3000}', '\u{FEFF}',
    ];
    for cp in 0x2000u32..=0x200Au32 {
        if let Some(c) = char::from_u32(cp) {
            chars.push(c);
        }
    }
    chars
}

fn translate_js_char_class(inner: &[char]) -> String {
    let mut idx = 0;
    let negated = inner.first() == Some(&'^');
    if negated {
        idx = 1;
    }

    let mut normal_parts = String::new();
    let mut has_cap_w = false;
    let mut has_cap_d = false;
    let mut has_cap_s = false;

    while idx < inner.len() {
        let c = inner[idx];
        if c == '\\' && idx + 1 < inner.len() {
            let next = inner[idx + 1];
            match next {
                'w' => normal_parts.push_str("A-Za-z0-9_"),
                'W' => has_cap_w = true,
                'd' => normal_parts.push_str("0-9"),
                'D' => has_cap_d = true,
                's' => normal_parts.push_str(JS_WS_CHARS),
                'S' => has_cap_s = true,
                _ => {
                    normal_parts.push('\\');
                    normal_parts.push(next);
                }
            }
            idx += 2;
        } else {
            normal_parts.push(c);
            idx += 1;
        }
    }

    if !has_cap_w && !has_cap_d && !has_cap_s {
        let mut simple = String::with_capacity(normal_parts.len() + 3);
        simple.push('[');
        if negated {
            simple.push('^');
        }
        simple.push_str(&normal_parts);
        simple.push(']');
        return simple;
    }

    if !negated {
        let mut alts: Vec<String> = Vec::new();
        if !normal_parts.is_empty() {
            alts.push(format!("[{normal_parts}]"));
        }
        if has_cap_w {
            alts.push("[^A-Za-z0-9_]".to_string());
        }
        if has_cap_d {
            alts.push("[^0-9]".to_string());
        }
        if has_cap_s {
            alts.push(format!("[^{JS_WS_CHARS}]"));
        }
        if alts.len() == 1 {
            alts.remove(0)
        } else {
            format!("(?:{})", alts.join("|"))
        }
    } else {
        // Negated class [^... \W / \D / \S ...]: by De Morgan, only chars in the intersection
        // of the negated shorthands' complements and NOT in normal_parts can match.
        let mut candidates: Vec<char> = if has_cap_d {
            ('0'..='9').collect()
        } else if has_cap_w {
            let mut v = Vec::with_capacity(63);
            v.extend('A'..='Z');
            v.extend('a'..='z');
            v.extend('0'..='9');
            v.push('_');
            v
        } else {
            expand_js_ws_chars()
        };

        if has_cap_w {
            candidates.retain(|c| c.is_ascii_alphanumeric() || *c == '_');
        }
        if has_cap_d {
            candidates.retain(|c| c.is_ascii_digit());
        }
        if has_cap_s {
            candidates.retain(|c| is_js_whitespace(*c));
        }
        if !normal_parts.is_empty() {
            if let Ok(excluded_rx) = Regex::new(&format!("[{normal_parts}]")) {
                let mut buf = [0u8; 4];
                candidates.retain(|c| !excluded_rx.is_match(c.encode_utf8(&mut buf)));
            } else {
                // Preserve malformed class so Regex::new fails just like JS RegExp
                return format!("[^{}]", inner[1..].iter().collect::<String>());
            }
        }

        if candidates.is_empty() {
            "[^\\x00-\\u{10FFFF}]".to_string()
        } else {
            let mut class_body = String::with_capacity(candidates.len() * 2 + 2);
            class_body.push('[');
            for c in candidates {
                match c {
                    '\\' | '[' | ']' | '-' | '^' => {
                        class_body.push('\\');
                        class_body.push(c);
                    }
                    _ => class_body.push(c),
                }
            }
            class_body.push(']');
            class_body
        }
    }
}

fn translate_js_regex_ascii(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len() + 16);
    let chars: Vec<char> = pattern.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && i + 1 < chars.len() {
            let next = chars[i + 1];
            match next {
                'w' => out.push_str("[A-Za-z0-9_]"),
                'W' => out.push_str("[^A-Za-z0-9_]"),
                'd' => out.push_str("[0-9]"),
                'D' => out.push_str("[^0-9]"),
                's' => {
                    out.push('[');
                    out.push_str(JS_WS_CHARS);
                    out.push(']');
                }
                'S' => {
                    out.push_str("[^");
                    out.push_str(JS_WS_CHARS);
                    out.push(']');
                }
                'b' => out.push_str("(?-u:\\b)"),
                'B' => out.push_str("(?-u:\\B)"),
                '/' => out.push('/'),
                _ => {
                    out.push('\\');
                    out.push(next);
                }
            }
            i += 2;
            continue;
        }
        if c == '[' {
            let mut j = i + 1;
            if j < chars.len() && chars[j] == '^' {
                j += 1;
            }
            if j < chars.len() && chars[j] == ']' {
                j += 1;
            }
            let mut closed = false;
            while j < chars.len() {
                if chars[j] == '\\' && j + 1 < chars.len() {
                    j += 2;
                    continue;
                }
                if chars[j] == ']' {
                    closed = true;
                    break;
                }
                j += 1;
            }
            if closed {
                out.push_str(&translate_js_char_class(&chars[i + 1..j]));
                i = j + 1;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

/// Evaluate whether a single log line matches the configured parsing rule.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_line_match(
    text: &str,
    target_mode: &str,
    fmt: &str,
    delim: &str,
    assign: &str,
    with_header: bool,
    sep: &str,
    rx_pattern: &str,
) -> bool {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return false;
    }
    let mut body = trimmed;

    if with_header && !sep.is_empty() {
        let Some(pos) = body.find(sep) else {
            return false;
        };
        body = js_trim(&body[pos + sep.len()..]);
        if body.is_empty() {
            return false;
        }
    }

    if target_mode == "advanced" {
        let translated = translate_js_regex_ascii(rx_pattern);
        return Regex::new(&translated)
            .map(|rx| rx.is_match(body))
            .unwrap_or(false);
    }

    match fmt {
        "nested_json" => {
            let is_obj = body.starts_with('{') && body.ends_with('}');
            let is_arr = body.starts_with('[') && body.ends_with(']');
            (is_obj || is_arr) && serde_json::from_str::<Value>(body).is_ok()
        }
        "json" => {
            body.starts_with('{') && body.ends_with('}') && serde_json::from_str::<Value>(body).is_ok()
        }
        "arr" => {
            body.starts_with('[') && body.ends_with(']') && serde_json::from_str::<Value>(body).is_ok()
        }
        "csv" => body.contains(',') || body.contains("\",\""),
        "space" => js_split_ws(body).len() >= 2,
        "kv" => {
            if !body.contains(assign) {
                return false;
            }
            if !delim.is_empty() && delim != " " {
                return body.contains(delim);
            }
            true
        }
        _ => {
            if !delim.is_empty() {
                body.contains(delim)
            } else {
                true
            }
        }
    }
}

/// Evaluate parser rules across a slice of lines, returning summary and up to 20 unmatched samples.
pub fn run_batch_validation_lines(
    lines: &[String],
    params: &BatchValidationParams,
) -> BatchValidationSummaryDto {
    let total = lines.len();
    let mut matched = 0usize;
    let mut unmatched_lines = Vec::new();
    let compiled_rx = if params.mode == "advanced" {
        Regex::new(&translate_js_regex_ascii(&params.regex_pattern)).ok()
    } else {
        None
    };

    for (i, val) in lines.iter().enumerate() {
        let is_match = if params.mode == "advanced" {
            let trimmed = js_trim(val);
            if trimmed.is_empty() {
                false
            } else {
                let mut body = trimmed;
                let header_ok = if params.has_header && !params.header_sep.is_empty() {
                    if let Some(pos) = body.find(&params.header_sep) {
                        body = js_trim(&body[pos + params.header_sep.len()..]);
                        !body.is_empty()
                    } else {
                        false
                    }
                } else {
                    true
                };
                header_ok && compiled_rx.as_ref().is_some_and(|rx| rx.is_match(body))
            }
        } else {
            evaluate_line_match(
                val,
                &params.mode,
                &params.format_type,
                &params.delimiter,
                &params.kv_assign,
                params.has_header,
                &params.header_sep,
                &params.regex_pattern,
            )
        };

        if is_match {
            matched += 1;
        } else if unmatched_lines.len() < MAX_UNMATCHED_INSPECTOR_LINES {
            let line = if val.is_empty() {
                "(empty / null)".to_string()
            } else {
                let units: Vec<u16> = val
                    .encode_utf16()
                    .take(MAX_UNMATCHED_LINE_UNITS)
                    .collect();
                String::from_utf16_lossy(&units)
            };
            unmatched_lines.push(UnmatchedSampleLineDto {
                row_idx: i + 1,
                line,
            });
        }
    }

    let unmatched_count = total - matched;
    let match_pct = if total > 0 {
        (matched as f64 / total as f64) * 100.0
    } else {
        100.0
    };

    BatchValidationSummaryDto {
        total_evaluated: total,
        unmatched_count,
        match_pct,
        unmatched_lines,
    }
}

fn escape_char_class_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for c in s.chars() {
        match c {
            '-' | '\\' | '^' | '[' | ']' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

fn strip_outer_quotes(s: &str) -> &str {
    let bytes = s.as_bytes();
    let start = if matches!(bytes.first(), Some(b'"' | b'\'')) {
        1
    } else {
        0
    };
    let end = if bytes.len() > start && matches!(bytes.last(), Some(b'"' | b'\'')) {
        bytes.len() - 1
    } else {
        bytes.len()
    };
    &s[start..end]
}

/// Multi-row field candidate discovery engine with `strX` fallback.
pub fn discover_simple_candidates(
    samples: &[String],
    opts: &ScanDiscoveryOptions,
) -> Vec<ExtractionRowDto> {
    let fallback_samples;
    let samples_to_scan: &[String] = if samples.is_empty() {
        fallback_samples = [String::new()];
        &fallback_samples
    } else {
        samples
    };

    let mut candidates = Vec::new();
    let base_str_offset = get_max_str_index(&opts.schema_cols, &[]);

    if opts.format_type == "json" {
        let mut leaf_count: HashMap<String, usize> = HashMap::new();
        let mut leaf_order: Vec<String> = Vec::new();
        let mut leaf_details: HashMap<String, DiscoveredJsonLeafDto> = HashMap::new();

        for line in samples_to_scan {
            let mut b = js_trim(line);
            let first_brace = b.find('{');
            let sep_idx = if opts.header_sep.is_empty() {
                None
            } else {
                b.find(&opts.header_sep)
            };
            if opts.has_header {
                if let Some(si) = sep_idx {
                    if first_brace.is_none_or(|fb| si < fb) {
                        b = js_trim(&b[si + opts.header_sep.len()..]);
                    }
                }
            }
            if let Ok(parsed) = serde_json::from_str::<Value>(b) {
                for leaf in traverse_json_leaves_from_value(&parsed) {
                    *leaf_count.entry(leaf.dot_path.clone()).or_insert(0) += 1;
                    if let std::collections::hash_map::Entry::Vacant(e) =
                        leaf_details.entry(leaf.dot_path.clone())
                    {
                        leaf_order.push(leaf.dot_path.clone());
                        e.insert(leaf);
                    }
                }
            }
        }

        for dot_path in leaf_order {
            if let Some(leaf) = leaf_details.get(&dot_path) {
                let count = *leaf_count.get(&dot_path).unwrap_or(&1);
                candidates.push(ExtractionRowDto {
                    id: format!("json_{}", dot_path),
                    source_key_or_idx: Value::String(dot_path.clone()),
                    output_col_name: dot_path,
                    sample_val: leaf.sample_val.clone(),
                    col_type: leaf.inferred_type.clone(),
                    fill_rate: js_math_round_pct(count, samples_to_scan.len()),
                    enabled: true,
                    token_index: None,
                    json_path: Some(leaf.json_path.clone()),
                });
            }
        }
    } else if opts.format_type == "arr" || opts.format_type == "json_array" {
        let mut max_len: usize = 0;
        let mut idx_sample: HashMap<usize, String> = HashMap::new();

        for line in samples_to_scan {
            let mut b = js_trim(line);
            let first_bracket = b.find('[');
            let sep_idx = if opts.header_sep.is_empty() {
                None
            } else {
                b.find(&opts.header_sep)
            };
            if opts.has_header {
                if let Some(si) = sep_idx {
                    if first_bracket.is_none_or(|fb| si < fb) {
                        b = js_trim(&b[si + opts.header_sep.len()..]);
                    }
                }
            }
            if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(b) {
                if arr.len() > max_len {
                    max_len = arr.len();
                }
                for (idx, item) in arr.iter().enumerate() {
                    idx_sample.entry(idx).or_insert_with(|| match item {
                        Value::Null => "null".to_string(),
                        Value::Bool(bl) => bl.to_string(),
                        Value::Number(n) => {
                            if let Some(i) = n.as_i64() {
                                i.to_string()
                            } else if let Some(f) = n.as_f64() {
                                format_js_number(f)
                            } else {
                                n.to_string()
                            }
                        }
                        Value::String(s) => s.clone(),
                        Value::Array(_) | Value::Object(_) => {
                            serde_json::to_string(item).unwrap_or_else(|_| "{}".to_string())
                        }
                    });
                }
            }
        }

        for idx in 0..max_len.max(1) {
            let val = idx_sample.get(&idx).cloned().unwrap_or_default();
            candidates.push(ExtractionRowDto {
                id: format!("arr_{}", idx),
                source_key_or_idx: Value::from(idx as u64),
                output_col_name: format!("item_{}", idx),
                col_type: infer_type(&val).to_string(),
                sample_val: val,
                fill_rate: 100.0,
                enabled: true,
                token_index: None,
                json_path: None,
            });
        }
    } else if opts.format_type == "kv"
        || (opts.format_type == "raw" && !js_trim(&opts.kv_assign).is_empty())
    {
        let assign_char = js_trim(&opts.kv_assign).to_string();
        let delim_char = opts.delimiter.as_str();
        let escaped_assign = if assign_char.is_empty() {
            String::new()
        } else {
            regex::escape(&assign_char)
        };
        let escaped_delim = if delim_char == " " || delim_char.is_empty() {
            JS_WS_CHARS.to_string()
        } else {
            escape_char_class_literal(delim_char)
        };
        let qo_raw = if opts.quote_open.is_empty() {
            "\""
        } else {
            opts.quote_open.as_str()
        };
        let qc_raw = if opts.quote_close.is_empty() {
            "\""
        } else {
            opts.quote_close.as_str()
        };
        let qo_esc = regex::escape(qo_raw);
        let qc_esc = regex::escape(qc_raw);
        let qc_class = escape_char_class_literal(qc_raw);

        let kv_regex = if !escaped_assign.is_empty() {
            let pat = format!(
                "(?:^|[{JS_WS_CHARS}{escaped_delim},;|])([a-zA-Z0-9_\\-\\.]+)[{JS_WS_CHARS}]*{escaped_assign}[{JS_WS_CHARS}]*(?:{qo_esc}([^{qc_class}]*){qc_esc}|([^{JS_WS_CHARS}{escaped_delim},;\\r\\n|&]+))"
            );
            Regex::new(&pat).ok()
        } else {
            None
        };

        let mut key_order: Vec<String> = Vec::new();
        let mut key_count: HashMap<String, usize> = HashMap::new();
        let mut key_sample_val: HashMap<String, String> = HashMap::new();
        let mut unkeyed_count: HashMap<usize, usize> = HashMap::new();
        let mut unkeyed_sample_val: HashMap<usize, String> = HashMap::new();
        let mut max_unkeyed: usize = 0;

        for line in samples_to_scan {
            let mut b = js_trim(line);
            if opts.has_header && !opts.header_sep.is_empty() {
                if let Some(pos) = b.find(&opts.header_sep) {
                    b = js_trim(&b[pos + opts.header_sep.len()..]);
                }
            }

            if let Some(ref rx) = kv_regex {
                let mut seen_in_row: HashSet<String> = HashSet::new();
                for caps in rx.captures_iter(b) {
                    if let Some(km) = caps.get(1) {
                        let k = km.as_str().to_string();
                        if seen_in_row.insert(k.clone()) {
                            *key_count.entry(k.clone()).or_insert(0) += 1;
                            if !key_sample_val.contains_key(&k) {
                                let raw_val = caps
                                    .get(2)
                                    .or_else(|| caps.get(3))
                                    .map(|m| m.as_str())
                                    .unwrap_or("");
                                key_sample_val.insert(k.clone(), js_trim(raw_val).to_string());
                            }
                            if !key_order.contains(&k) {
                                key_order.push(k);
                            }
                        }
                    }
                }
            }

            let split_tokens: Vec<String> = if !js_trim(delim_char).is_empty() {
                js_split_sep(b, delim_char)
                    .into_iter()
                    .map(|t| js_trim(&t).to_string())
                    .filter(|t| !t.is_empty())
                    .collect()
            } else {
                js_split_ws(b)
                    .into_iter()
                    .map(|t| js_trim(t).to_string())
                    .filter(|t| !t.is_empty())
                    .collect()
            };

            let mut row_unkeyed_idx: usize = 0;
            for tok in split_tokens {
                if assign_char.is_empty() || !tok.contains(&assign_char) {
                    row_unkeyed_idx += 1;
                    *unkeyed_count.entry(row_unkeyed_idx).or_insert(0) += 1;
                    unkeyed_sample_val.entry(row_unkeyed_idx).or_insert(tok);
                }
            }
            if row_unkeyed_idx > max_unkeyed {
                max_unkeyed = row_unkeyed_idx;
            }
        }

        let mut discovered_keys: Vec<ExtractionRowDto> = Vec::with_capacity(key_order.len());
        for k in key_order {
            let count = *key_count.get(&k).unwrap_or(&0);
            let val = key_sample_val.get(&k).cloned().unwrap_or_default();
            discovered_keys.push(ExtractionRowDto {
                id: format!("kv_{}", k),
                source_key_or_idx: Value::String(k.clone()),
                output_col_name: k,
                col_type: infer_type(&val).to_string(),
                sample_val: val,
                fill_rate: js_math_round_pct(count, samples_to_scan.len()),
                enabled: true,
                token_index: None,
                json_path: None,
            });
        }
        discovered_keys.sort_by(|a, b| {
            b.fill_rate
                .partial_cmp(&a.fill_rate)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        candidates.extend(discovered_keys);

        for i in 1..=max_unkeyed {
            let val = unkeyed_sample_val.get(&i).cloned().unwrap_or_default();
            let count = *unkeyed_count.get(&i).unwrap_or(&0);
            let col_idx = base_str_offset + i;
            let col_name = format_str_col_name(col_idx);
            candidates.push(ExtractionRowDto {
                id: format!("unkeyed_{}", col_name),
                source_key_or_idx: Value::String(col_name.clone()),
                output_col_name: col_name,
                col_type: infer_type(&val).to_string(),
                sample_val: val,
                fill_rate: js_math_round_pct(count, samples_to_scan.len()),
                enabled: true,
                token_index: Some(i),
                json_path: None,
            });
        }

        if candidates.is_empty() {
            let col_idx = base_str_offset + 1;
            let col_name = format_str_col_name(col_idx);
            candidates.push(ExtractionRowDto {
                id: format!("str_{}", col_name),
                source_key_or_idx: Value::String(col_name.clone()),
                output_col_name: col_name,
                sample_val: "sample_val".to_string(),
                col_type: "VARCHAR".to_string(),
                fill_rate: 100.0,
                enabled: true,
                token_index: Some(1),
                json_path: None,
            });
        }
    } else {
        let mut max_parts: usize = 0;
        let mut part_sample: HashMap<usize, String> = HashMap::new();
        let mut part_count: HashMap<usize, usize> = HashMap::new();
        let delim_char = opts.delimiter.as_str();
        let is_custom_delim = !delim_char.is_empty() && delim_char != " " && delim_char != "\t";

        let mut header_col_names: Vec<String> = Vec::new();
        let use_first_row_header =
            opts.format_type == "csv" && opts.first_row_is_header && !samples_to_scan.is_empty();
        if use_first_row_header {
            let mut first_line = js_trim(&samples_to_scan[0]);
            if opts.has_header && !opts.header_sep.is_empty() {
                if let Some(pos) = first_line.find(&opts.header_sep) {
                    first_line = js_trim(&first_line[pos + opts.header_sep.len()..]);
                }
            }
            header_col_names = first_line
                .split(',')
                .map(|p| strip_outer_quotes(js_trim(p)).to_string())
                .collect();
        }

        let rows_to_scan: &[String] = if use_first_row_header && samples_to_scan.len() > 1 {
            &samples_to_scan[1..]
        } else {
            samples_to_scan
        };

        for line in rows_to_scan {
            let mut b = js_trim(line);
            if opts.has_header && !opts.header_sep.is_empty() {
                if let Some(pos) = b.find(&opts.header_sep) {
                    b = js_trim(&b[pos + opts.header_sep.len()..]);
                }
            }

            let line_matches = if is_custom_delim {
                b.contains(delim_char)
            } else {
                true
            };
            if line_matches {
                let parts: Vec<String> = if opts.format_type == "csv" {
                    b.split(',').map(|p| js_trim(p).to_string()).collect()
                } else if delim_char == " " || delim_char.is_empty() {
                    js_split_ws(b)
                        .into_iter()
                        .map(|p| js_trim(p).to_string())
                        .filter(|p| !p.is_empty())
                        .collect()
                } else {
                    js_split_sep(b, delim_char)
                        .into_iter()
                        .map(|p| js_trim(&p).to_string())
                        .collect()
                };
                if parts.len() > max_parts {
                    max_parts = parts.len();
                }
                for (idx, p) in parts.into_iter().enumerate() {
                    let part_idx = idx + 1;
                    *part_count.entry(part_idx).or_insert(0) += 1;
                    if !p.is_empty() {
                        part_sample.entry(part_idx).or_insert(p);
                    }
                }
            }
        }

        let total_cols = if use_first_row_header {
            header_col_names.len().max(max_parts)
        } else {
            max_parts.max(1)
        };
        for i in 1..=total_cols.max(1) {
            let val = part_sample.get(&i).cloned().unwrap_or_default();
            let count = *part_count.get(&i).unwrap_or(&0);
            let col_idx = base_str_offset + i;
            let fallback_col_name = format_str_col_name(col_idx);
            let final_col_name = if use_first_row_header {
                header_col_names
                    .get(i - 1)
                    .filter(|hc| !hc.is_empty())
                    .cloned()
                    .unwrap_or(fallback_col_name)
            } else {
                fallback_col_name
            };
            candidates.push(ExtractionRowDto {
                id: format!("delim_{}", final_col_name),
                source_key_or_idx: Value::String(final_col_name.clone()),
                output_col_name: final_col_name,
                col_type: infer_type(&val).to_string(),
                sample_val: val,
                fill_rate: js_math_round_pct(count, samples_to_scan.len()),
                enabled: true,
                token_index: Some(i),
                json_path: None,
            });
        }
    }

    candidates
}

fn is_complex_duckdb_json_type(sql_type: &str) -> bool {
    let up = sql_type.trim().to_ascii_uppercase();
    up == "JSON"
        || up.starts_with("STRUCT")
        || up.starts_with("MAP")
        || up.starts_with("LIST")
        || up.ends_with("[]")
}

/// Shared `DESCRIBE` helper that maps complex nested DuckDB types (`JSON`/`STRUCT`/`MAP`/`LIST`/`[]`)
/// to `to_json(col)::VARCHAR` and scalar types to `CAST(col AS VARCHAR)`.
pub fn resolve_column_varchar_expr(
    conn: &duckdb::Connection,
    quoted_table: &str,
    quoted_col: &str,
    col_name: &str,
) -> Result<String, String> {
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
        if cname == col_name {
            matched_type = Some(ctype);
            break;
        }
    }

    let col_type = matched_type.ok_or_else(|| {
        format!(
            "Column '{}' not found in table {}",
            col_name, quoted_table
        )
    })?;

    if is_complex_duckdb_json_type(&col_type) {
        Ok(format!("to_json({})::VARCHAR", quoted_col))
    } else {
        Ok(format!("CAST({} AS VARCHAR)", quoted_col))
    }
}

/// DuckDB-backed sample scanner, format detector, and candidate discoverer (`pulex:parse_scan_sample`).
pub async fn scan_sample_with_state(
    state: &AppState,
    req: ParseScanSampleRequest,
) -> Result<ParseScanSampleResponse, String> {
    if let Some(ref infer_vals) = req.infer_values {
        let inferred_types = infer_vals
            .iter()
            .map(|v| infer_type(v).to_string())
            .collect();
        return Ok(ParseScanSampleResponse {
            samples: Vec::new(),
            scanned_count: 0,
            detected_format: None,
            candidates: Vec::new(),
            inferred_types: Some(inferred_types),
        });
    }

    if req.column_name.trim().is_empty() {
        return Err("Missing required 'columnName' in parse_scan_sample".to_string());
    }

    let sample_limit = req.sample_limit.unwrap_or(MAX_PREVIEW_SAMPLES).clamp(1, MAX_SCAN_LIMIT);
    let preview_limit = req
        .preview_limit
        .unwrap_or(MAX_PREVIEW_SAMPLES)
        .clamp(1, MAX_PREVIEW_SAMPLES);

    let table_name_opt = req
        .table_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let inline_non_empty: Vec<String> = req
        .inline_samples
        .as_ref()
        .map(|v| {
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            for s in v {
                let t = js_trim(s);
                if !t.is_empty() && seen.insert(t.to_string()) {
                    out.push(t.to_string());
                    if out.len() >= sample_limit {
                        break;
                    }
                }
            }
            out
        })
        .unwrap_or_default();

    let distinct_samples = if !inline_non_empty.is_empty() || table_name_opt.is_none() {
        inline_non_empty
    } else {
        let tbl_name = table_name_opt.unwrap_or_default();
        ensure_table_or_derived_chain_exists(state, &tbl_name).await?;

        let quoted_table = format!("\"{}\"", tbl_name.replace('"', "\"\""));
        let quoted_col = format!("\"{}\"", req.column_name.replace('"', "\"\""));
        let col_name_target = req.column_name.clone();

        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(move |conn| {
            let col_expr =
                resolve_column_varchar_expr(conn, &quoted_table, &quoted_col, &col_name_target)?;

            let sample_sql = format!(
                "SELECT s FROM (\
                    SELECT {expr} AS s \
                    FROM (SELECT {col} FROM {tbl} LIMIT {outer_lim}) _outer \
                    WHERE {col} IS NOT NULL\
                ) _nn \
                WHERE s IS NOT NULL AND TRIM(s) <> ''",
                expr = col_expr,
                col = quoted_col,
                tbl = quoted_table,
                outer_lim = SPARSE_OUTER_PROBE_LIMIT,
            );

            let mut stmt = conn
                .prepare(&sample_sql)
                .map_err(|e| format!("Parse scan sample prepare error: {}", e))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| format!("Parse scan sample query error: {}", e))?;

            let mut out = Vec::with_capacity(sample_limit.min(MAX_PREVIEW_SAMPLES));
            let mut seen = HashSet::new();
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                if let Ok(Some(s)) = row.get::<_, Option<String>>(0) {
                    let trimmed = js_trim(&s);
                    if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                        out.push(trimmed.to_string());
                        if out.len() >= sample_limit {
                            break;
                        }
                    }
                }
            }
            Ok(out)
        })
        .await?
    };

    let has_header = req.has_header.unwrap_or(false);
    let header_sep = req.header_sep.unwrap_or_else(default_header_sep);
    let auto_detect = req.auto_detect_format.unwrap_or(false);

    let detected_format = if auto_detect && !distinct_samples.is_empty() {
        detect_format(&distinct_samples[0], has_header, &header_sep)
    } else {
        None
    };

    let effective_format = detected_format
        .as_ref()
        .map(|d| d.format_type.clone())
        .or_else(|| req.format_type.clone())
        .unwrap_or_else(default_format_kv);
    let effective_delim = detected_format
        .as_ref()
        .and_then(|d| d.delimiter.clone())
        .or_else(|| req.delimiter.clone())
        .unwrap_or_else(default_space);
    let effective_kv_assign = detected_format
        .as_ref()
        .and_then(|d| d.kv_assign.clone())
        .or_else(|| req.kv_assign.clone())
        .unwrap_or_else(|| "=".to_string());

    let opts = ScanDiscoveryOptions {
        format_type: effective_format,
        has_header,
        header_sep,
        delimiter: effective_delim,
        kv_assign: effective_kv_assign,
        quote_open: req.quote_open.unwrap_or_else(|| "\"".to_string()),
        quote_close: req.quote_close.unwrap_or_else(|| "\"".to_string()),
        first_row_is_header: req.first_row_is_header.unwrap_or(true),
        schema_cols: req.schema_cols.unwrap_or_default(),
    };

    let scanned_count = distinct_samples.len();
    let candidates = discover_simple_candidates(&distinct_samples, &opts);
    let preview_samples: Vec<String> = distinct_samples.into_iter().take(preview_limit).collect();

    Ok(ParseScanSampleResponse {
        samples: preview_samples,
        scanned_count,
        detected_format,
        candidates,
        inferred_types: None,
    })
}

/// DuckDB-backed 1,000-row batch validation engine (`pulex:parse_validate_batch`).
pub async fn validate_batch_with_state(
    state: &AppState,
    req: ParseValidateBatchRequest,
) -> Result<BatchValidationSummaryDto, String> {
    let clamped_limit = req.limit.unwrap_or(MAX_SCAN_LIMIT).clamp(1, MAX_SCAN_LIMIT);
    let table_name_opt = req
        .table_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let inline_lines = req.inline_samples.unwrap_or_default();
    let lines: Vec<String> = if !inline_lines.is_empty() || table_name_opt.is_none() {
        inline_lines.into_iter().take(clamped_limit).collect()
    } else {
        if req.column_name.trim().is_empty() {
            return Err("Missing required 'columnName' in parse_validate_batch".to_string());
        }
        let tbl_name = table_name_opt.unwrap_or_default();
        ensure_table_or_derived_chain_exists(state, &tbl_name).await?;

        let quoted_table = format!("\"{}\"", tbl_name.replace('"', "\"\""));
        let quoted_col = format!("\"{}\"", req.column_name.replace('"', "\"\""));
        let col_name_target = req.column_name.clone();

        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(move |conn| {
            let col_expr =
                resolve_column_varchar_expr(conn, &quoted_table, &quoted_col, &col_name_target)?;
            let sql = format!(
                "SELECT {expr} FROM {tbl} LIMIT {lim}",
                expr = col_expr,
                tbl = quoted_table,
                lim = clamped_limit,
            );
            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| format!("Parse validate batch prepare error: {}", e))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| format!("Parse validate batch query error: {}", e))?;

            let mut out = Vec::new();
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                let s: Option<String> = row.get(0).unwrap_or(None);
                out.push(s.unwrap_or_default());
            }
            Ok(out)
        })
        .await?
    };

    let params = BatchValidationParams {
        mode: req.mode,
        format_type: req.format_type,
        delimiter: req.delimiter,
        kv_assign: req.kv_assign,
        has_header: req.has_header,
        header_sep: req.header_sep,
        regex_pattern: req.regex_pattern,
    };

    Ok(run_batch_validation_lines(&lines, &params))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable::ToadConfig;
    use serde_json::json;

    #[test]
    fn test_infer_type_str_col_and_json_path() {
        assert_eq!(infer_type("42"), "BIGINT");
        assert_eq!(infer_type("-3.14"), "DOUBLE");
        assert_eq!(infer_type("TRUE"), "BOOLEAN");
        assert_eq!(infer_type("2026-12-09T01:02:03Z"), "TIMESTAMP");
        assert_eq!(infer_type("۱۲۳"), "VARCHAR");
        assert_eq!(infer_type(""), "VARCHAR");

        assert_eq!(format_str_col_name(1), "str001");
        assert_eq!(format_str_col_name(999), "str999");
        assert_eq!(format_str_col_name(1000), "strA001");
        assert_eq!(format_str_col_name(1999), "strB001");
        assert_eq!(parse_str_col_index("str001"), Some(1));
        assert_eq!(parse_str_col_index("str_12"), Some(12));
        assert_eq!(parse_str_col_index("strA001"), Some(1000));
        assert_eq!(parse_str_col_index("message"), None);

        let jp = build_duckdb_json_path(&[
            JsonPathSegment::Key("Event".to_string()),
            JsonPathSegment::Index(0),
            JsonPathSegment::Key("quote\"key".to_string()),
        ]);
        assert_eq!(jp, "$.Event[0].\"quote\\\"key\"");
    }

    #[test]
    fn test_detect_format_and_evaluate_line_match_ascii_regex() {
        let d_json = detect_format("2026-12-09: {\"a\":1}", true, ": ").unwrap();
        assert_eq!(d_json.format_type, "json");

        let d_kv = detect_format("src=10.0.0.1 dst=8.8.8.8 action=\"ALLOW\"", false, ": ").unwrap();
        assert_eq!(d_kv.format_type, "kv");
        assert_eq!(d_kv.kv_assign.as_deref(), Some("="));

        let d_csv = detect_format("a,b,c", false, ": ").unwrap();
        assert_eq!(d_csv.format_type, "csv");

        assert!(evaluate_line_match(
            "2026-12-09 01:02:03 [WARN] ok",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+\[(\w+)\]\s+(.*)",
        ));
        // ASCII-only \w and \d must reject non-ASCII Turkish/Arabic-Indic traps just like JS RegExp without /u
        assert!(!evaluate_line_match(
            "İstanbul ۱۲۳",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^(\w+)\s+(\d+)$",
        ));

        // Character classes containing \W, \D, \S must follow JS ASCII-only rules
        assert!(evaluate_line_match(
            "\u{0130}",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[\W]$",
        ));
        assert!(!evaluate_line_match(
            "a",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[\W]$",
        ));
        assert!(evaluate_line_match(
            "a",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[a\W]$",
        ));
        assert!(!evaluate_line_match(
            "\u{0130}",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[^\W]$",
        ));
        assert!(evaluate_line_match(
            "\u{0661}", // Arabic-Indic digit 1 is non-ASCII, so \D matches it
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[\D]$",
        ));
        assert!(!evaluate_line_match(
            "5",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[\D]$",
        ));
        assert!(evaluate_line_match(
            "\u{0085}", // NEL is not JS \s, so \S matches it
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[\S]$",
        ));
        assert!(!evaluate_line_match(
            " ",
            "advanced",
            "raw",
            " ",
            "=",
            false,
            ": ",
            r"^[\S]$",
        ));
    }

    #[test]
    fn test_discover_simple_candidates_and_batch_validation() {
        let opts = ScanDiscoveryOptions {
            format_type: "kv".to_string(),
            has_header: false,
            header_sep: ": ".to_string(),
            delimiter: " ".to_string(),
            kv_assign: "=".to_string(),
            quote_open: "\"".to_string(),
            quote_close: "\"".to_string(),
            first_row_is_header: true,
            schema_cols: vec!["msg".to_string(), "str003".to_string()],
        };
        let rows = discover_simple_candidates(
            &[
                "INFO src=10.0.0.1 bytes=42 msg=\"hello world\"".to_string(),
                "WARN src=10.0.0.2 bytes=100".to_string(),
            ],
            &opts,
        );
        assert!(rows.iter().any(|r| r.output_col_name == "src" && r.fill_rate == 100.0));
        assert!(rows.iter().any(|r| r.output_col_name == "bytes" && r.col_type == "BIGINT"));
        assert!(rows.iter().any(|r| r.output_col_name == "str004" && r.token_index == Some(1)));

        let long_bad = "x".repeat(250);
        let summary = run_batch_validation_lines(
            &[
                "src=1 dst=2".to_string(),
                String::new(),
                long_bad,
            ],
            &BatchValidationParams {
                mode: "simple".to_string(),
                format_type: "kv".to_string(),
                delimiter: " ".to_string(),
                kv_assign: "=".to_string(),
                has_header: false,
                header_sep: ": ".to_string(),
                regex_pattern: String::new(),
            },
        );
        assert_eq!(summary.total_evaluated, 3);
        assert_eq!(summary.unmatched_count, 2);
        assert_eq!(summary.unmatched_lines[0].line, "(empty / null)");
        assert_eq!(summary.unmatched_lines[1].line.len(), 200);
    }

    #[tokio::test]
    async fn test_scan_sample_and_validate_batch_with_duckdb_state() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_parse_scanner_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

        let state = AppState::new(tmp_dir.clone(), ToadConfig::default());
        let pool = state.get_duckdb_pool().await;
        pool.eval_ui_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE \"tbl_logs\" (\"msg\" VARCHAR, \"meta\" STRUCT(host VARCHAR, port BIGINT)); \
                 INSERT INTO \"tbl_logs\" VALUES \
                    ('src=10.0.0.1 dst=8.8.8.8 port=443', {'host': 'web01', 'port': 443}), \
                    ('src=10.0.0.1 dst=8.8.8.8 port=443', {'host': 'web01', 'port': 443}), \
                    (NULL, {'host': 'web02', 'port': 8443}), \
                    ('malformed_line', {'host': 'web03', 'port': 80});",
            )
            .map_err(|e| e.to_string())
        })
        .await
        .expect("seed tbl_logs");

        // 1. Scan VARCHAR column with deduplication + preview cap + format detection
        let scan_res = scan_sample_with_state(
            &state,
            ParseScanSampleRequest {
                table_name: Some("tbl_logs".to_string()),
                column_name: "msg".to_string(),
                sample_limit: Some(1000),
                preview_limit: Some(50),
                inline_samples: None,
                infer_values: None,
                auto_detect_format: Some(true),
                format_type: None,
                has_header: Some(false),
                header_sep: Some(": ".to_string()),
                delimiter: None,
                kv_assign: None,
                quote_open: None,
                quote_close: None,
                first_row_is_header: Some(true),
                schema_cols: Some(vec!["msg".to_string(), "meta".to_string()]),
            },
        )
        .await
        .expect("scan_sample_with_state msg");

        assert_eq!(scan_res.scanned_count, 2);
        assert_eq!(scan_res.samples.len(), 2);
        assert_eq!(
            scan_res.detected_format.as_ref().map(|d| d.format_type.as_str()),
            Some("kv")
        );
        assert!(scan_res.candidates.iter().any(|c| c.output_col_name == "src"));

        // 2. Scan STRUCT column via to_json(...)
        let struct_scan = scan_sample_with_state(
            &state,
            ParseScanSampleRequest {
                table_name: Some("tbl_logs".to_string()),
                column_name: "meta".to_string(),
                sample_limit: Some(50),
                preview_limit: Some(50),
                inline_samples: None,
                infer_values: None,
                auto_detect_format: Some(true),
                format_type: None,
                has_header: Some(false),
                header_sep: Some(": ".to_string()),
                delimiter: None,
                kv_assign: None,
                quote_open: None,
                quote_close: None,
                first_row_is_header: Some(true),
                schema_cols: None,
            },
        )
        .await
        .expect("scan_sample_with_state struct");
        assert_eq!(
            struct_scan.detected_format.as_ref().map(|d| d.format_type.as_str()),
            Some("json")
        );
        assert!(struct_scan.candidates.iter().any(|c| c.output_col_name == "host"));

        // 3. Validate batch over tbl_logs (4 rows: 2 match KV, 1 NULL, 1 malformed)
        let val_res = validate_batch_with_state(
            &state,
            ParseValidateBatchRequest {
                table_name: Some("tbl_logs".to_string()),
                column_name: "msg".to_string(),
                limit: Some(1000),
                inline_samples: None,
                mode: "simple".to_string(),
                format_type: "kv".to_string(),
                delimiter: " ".to_string(),
                kv_assign: "=".to_string(),
                has_header: false,
                header_sep: ": ".to_string(),
                regex_pattern: String::new(),
            },
        )
        .await
        .expect("validate_batch_with_state");

        assert_eq!(val_res.total_evaluated, 4);
        assert_eq!(val_res.unmatched_count, 2);
        assert_eq!(val_res.match_pct, 50.0);
        assert_eq!(val_res.unmatched_lines[0].row_idx, 3);
        assert_eq!(val_res.unmatched_lines[0].line, "(empty / null)");
        assert_eq!(val_res.unmatched_lines[1].row_idx, 4);
        assert_eq!(val_res.unmatched_lines[1].line, "malformed_line");

        // 4. Lightweight inferValues path skips DuckDB
        let infer_res = scan_sample_with_state(
            &state,
            serde_json::from_value(json!({
                "columnName": "msg",
                "inlineSamples": [],
                "inferValues": ["42", "3.14", "hello", "true"]
            }))
            .expect("inferValues request"),
        )
        .await
        .expect("inferValues response");
        assert_eq!(
            infer_res.inferred_types,
            Some(vec![
                "BIGINT".to_string(),
                "DOUBLE".to_string(),
                "VARCHAR".to_string(),
                "BOOLEAN".to_string()
            ])
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
