//! jsonl_streamer.rs
//!
//! JSONL / NDJSON Streaming Ingestion & Dynamic Schema Unnesting Engine (Milestone M5 / F20)
//! - Native DuckDB reading for UTF-8 and `.gz` UTF-8 JSON/JSONL streams (`compression = 'gzip'`);
//!   transparently stream-transcodes UTF-8 BOM (stripping BOM) and UTF-16LE/BE (plain or `.gz`) streams to UTF-8.
//! - 2-phase schema introspection via DuckDB `read_json_auto` and `DESCRIBE`.
//! - Recursively unnests nested DuckDB `STRUCT` columns into flat dot-notated columnar fields
//!   (e.g. `"Event"."System"."EventID" AS "Event.System.EventID"`).
//! - Streams directly into compressed Parquet (`_cached_<hash>.parquet`) with Snappy compression.
//! - Fallback to `dirty_log` if input contains non-JSON or severely damaged lines.

use std::path::{Path, PathBuf};
use std::time::Instant;

use duckdb::Connection;

use crate::engine::fast_count::FastCounter;
use crate::ingest::csv_streamer::sanitize_parquet_compression;
use crate::ingest::dirty_log::ingest_dirty_log;
use crate::ingest::progress::ProgressDispatcher;
use crate::ingest::scheduler::CancellationToken;
use crate::ingest::transcode::{detect_text_encoding, transcode_to_utf8, DetectedEncoding};

#[derive(Debug, Clone, Default)]
pub struct JsonlIngestResult {
    pub row_count: i64,
    pub parquet_size: i64,
    pub unnested_columns_count: usize,
    pub duration_ms: i64,
}

struct TempFileCleanup(Option<PathBuf>);
impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        if let Some(ref p) = self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Split a top-level `STRUCT(...)` body into individual `name TYPE` entries,
/// respecting double-quoted identifiers (including `""` escapes), single-quoted literals,
/// parentheses `(...)`, and brackets `[...]`.
fn split_top_level_struct_fields(inner: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_double_quotes = false;
    let mut in_single_quotes = false;
    let mut paren_depth: usize = 0;
    let mut bracket_depth: usize = 0;

    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        if in_double_quotes {
            current.push(c);
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    if let Some(next_c) = chars.next() {
                        current.push(next_c);
                    }
                } else {
                    in_double_quotes = false;
                }
            }
            continue;
        }
        if in_single_quotes {
            current.push(c);
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    if let Some(next_c) = chars.next() {
                        current.push(next_c);
                    }
                } else {
                    in_single_quotes = false;
                }
            }
            continue;
        }

        match c {
            '"' => {
                in_double_quotes = true;
                current.push(c);
            }
            '\'' => {
                in_single_quotes = true;
                current.push(c);
            }
            '(' => {
                paren_depth += 1;
                current.push(c);
            }
            ')' => {
                paren_depth = paren_depth.saturating_sub(1);
                current.push(c);
            }
            '[' => {
                bracket_depth += 1;
                current.push(c);
            }
            ']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
                current.push(c);
            }
            ',' if paren_depth == 0 && bracket_depth == 0 => {
                let trimmed = current.trim().to_string();
                if !trimmed.is_empty() {
                    fields.push(trimmed);
                }
                current.clear();
            }
            _ => current.push(c),
        }
    }

    let trimmed = current.trim().to_string();
    if !trimmed.is_empty() {
        fields.push(trimmed);
    }
    fields
}

/// Split a single `name TYPE` struct field entry at the first whitespace outside quotes.
/// Strips outer double quotes and unescapes `""` -> `"` for quoted field names.
fn split_struct_field_name_and_type(field: &str) -> Option<(String, &str)> {
    let trimmed = field.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Some(after_open) = trimmed.strip_prefix('"') {
        let mut unescaped = String::new();
        let mut chars = after_open.char_indices().peekable();
        while let Some((idx, c)) = chars.next() {
            if c == '"' {
                if let Some(&(_, '"')) = chars.peek() {
                    unescaped.push('"');
                    chars.next();
                    continue;
                }
                let rest = after_open[idx + c.len_utf8()..].trim();
                return Some((unescaped, rest));
            }
            unescaped.push(c);
        }
        return Some((unescaped, ""));
    }

    match trimmed.find(char::is_whitespace) {
        Some(pos) => {
            let name = trimmed[..pos].trim().to_string();
            let rest = trimmed[pos..].trim();
            Some((name, rest))
        }
        None => Some((trimmed.to_string(), "")),
    }
}

/// Recursively parses a DuckDB `STRUCT(...)` signature into segment-preserving leaf field paths.
/// Preserves literal dots, spaces, commas, and unescaped quotes inside field names,
/// and does not recurse into `STRUCT(...)[]` array-of-struct types.
pub fn parse_struct_field_paths(struct_type_str: &str) -> Vec<Vec<String>> {
    let s = struct_type_str.trim();
    if !s.starts_with("STRUCT(") || !s.ends_with(')') {
        return Vec::new();
    }

    let inner = s[7..s.len() - 1].trim();
    let fields = split_top_level_struct_fields(inner);
    let mut result = Vec::new();

    for f in fields {
        let Some((field_name, field_type)) = split_struct_field_name_and_type(&f) else {
            continue;
        };
        if field_type.starts_with("STRUCT(") && field_type.ends_with(')') {
            let sub_paths = parse_struct_field_paths(field_type);
            if sub_paths.is_empty() {
                result.push(vec![field_name]);
            } else {
                for mut sub in sub_paths {
                    let mut full = Vec::with_capacity(1 + sub.len());
                    full.push(field_name.clone());
                    full.append(&mut sub);
                    result.push(full);
                }
            }
        } else {
            result.push(vec![field_name]);
        }
    }

    result
}

/// Recursively parses DuckDB STRUCT signature into dot-joined leaf path projections.
pub fn parse_struct_fields(struct_type_str: &str) -> Vec<String> {
    parse_struct_field_paths(struct_type_str)
        .into_iter()
        .map(|segments| segments.join("."))
        .collect()
}

/// Build a quoted DuckDB column projection expression from a root column and unnested leaf segments
/// without splitting segments on `'.'`.
pub fn build_projection_for_leaf(root_col: &str, leaf_segments: &[String]) -> String {
    let mut segments: Vec<&str> = Vec::with_capacity(1 + leaf_segments.len());
    segments.push(root_col);
    for seg in leaf_segments {
        segments.push(seg.as_str());
    }
    let quoted_chain: Vec<String> = segments
        .iter()
        .map(|seg| format!("\"{}\"", seg.replace('"', "\"\"")))
        .collect();
    let expr = quoted_chain.join(".");
    let alias = segments.join(".");
    format!("{} AS \"{}\"", expr, alias.replace('"', "\"\""))
}

/// Determine `(needs_transcode, is_native_gzip, compression_clause)` from detected file encoding.
fn resolve_encoding_mode(enc: Option<DetectedEncoding>) -> (bool, bool, &'static str) {
    match enc {
        Some(DetectedEncoding::GzipUtf8) => (false, true, ", compression = 'gzip'"),
        Some(e) if e.needs_utf8_transcode() && e != DetectedEncoding::GzipUtf8 => (true, false, ""),
        _ => (false, false, ""),
    }
}

/// Ingest a JSON / JSONL / NDJSON (including `.gz` and UTF-16LE/BE) file into compressed Parquet.
pub fn ingest_jsonl_file(
    file_id: &str,
    source_path: &Path,
    target_parquet_path: &Path,
    conn: &Connection,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
) -> Result<JsonlIngestResult, String> {
    ingest_jsonl_file_with_options(
        file_id,
        source_path,
        target_parquet_path,
        conn,
        "snappy",
        25_000,
        cancellation_token,
        dispatcher,
    )
}

/// Ingest a JSON / JSONL / NDJSON file with configurable Parquet compression and row group size.
pub fn ingest_jsonl_file_with_options(
    file_id: &str,
    source_path: &Path,
    target_parquet_path: &Path,
    conn: &Connection,
    compression: &str,
    row_group_size: u64,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
) -> Result<JsonlIngestResult, String> {
    let t0 = Instant::now();

    if let Some(disp) = dispatcher {
        disp.emit_stage_sniffing(
            file_id,
            &source_path.to_string_lossy(),
            t0.elapsed().as_millis() as u64,
        );
    }

    let temp_out = target_parquet_path.with_extension("parquet.tmp");
    if let Some(parent) = temp_out.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if temp_out.exists() {
        let _ = std::fs::remove_file(&temp_out);
    }

    let mut transcoded_guard = TempFileCleanup(None);
    let detected = detect_text_encoding(source_path).ok();
    let (needs_transcode, _is_native_gzip, compression_clause) = resolve_encoding_mode(detected);
    let working_source: PathBuf = if needs_transcode {
        let utf8_tmp = target_parquet_path.with_extension("utf8_tmp.jsonl");
        let _transcode_ticker = dispatcher.map(|disp| {
            disp.spawn_copy_progress_ticker(file_id, source_path, source_path, &utf8_tmp, 1.0)
        });
        transcode_to_utf8(source_path, &utf8_tmp)
            .map_err(|e| format!("Encoding transcode error for {:?}: {}", source_path, e))?;
        drop(_transcode_ticker);
        transcoded_guard.0 = Some(utf8_tmp.clone());
        utf8_tmp
    } else {
        source_path.to_path_buf()
    };

    let safe_src = working_source
        .to_string_lossy()
        .replace('\\', "/")
        .replace('\'', "''");
    let safe_dst = temp_out
        .to_string_lossy()
        .replace('\\', "/")
        .replace('\'', "''");

    if cancellation_token.is_cancelled() {
        let _ = std::fs::remove_file(&temp_out);
        return Err("Ingestion cancelled by user".to_string());
    }

    // Phase 1: Introspect schema using DESCRIBE
    let describe_sql = format!(
        "DESCRIBE SELECT * FROM read_json_auto('{src}', sample_size = 2048, ignore_errors = true, maximum_object_size = 67108864{gz}) LIMIT 0;",
        src = safe_src,
        gz = compression_clause
    );

    let mut projections: Vec<String> = Vec::new();
    let mut has_structs = false;

    if let Ok(mut stmt) = conn.prepare(&describe_sql) {
        if let Ok(mut rows) = stmt.query([]) {
            while let Ok(Some(row)) = rows.next() {
                let col_name: String = row.get(0).unwrap_or_default();
                let col_type: String = row.get(1).unwrap_or_default();
                let col_type_trimmed = col_type.trim();

                if col_type_trimmed.starts_with("STRUCT(") && col_type_trimmed.ends_with(')') {
                    has_structs = true;
                    let leaves = parse_struct_field_paths(col_type_trimmed);
                    if leaves.is_empty() {
                        projections.push(format!("\"{}\"", col_name.replace('"', "\"\"")));
                    } else {
                        for leaf in leaves {
                            projections.push(build_projection_for_leaf(&col_name, &leaf));
                        }
                    }
                } else {
                    projections.push(format!("\"{}\"", col_name.replace('"', "\"\"")));
                }
            }
        }
    }

    if cancellation_token.is_cancelled() {
        let _ = std::fs::remove_file(&temp_out);
        return Err("Ingestion cancelled by user".to_string());
    }

    // Spawn real-time I/O & Parquet growth progress ticker during blocking DuckDB COPY
    let _progress_ticker = dispatcher.map(|disp| {
        disp.spawn_copy_progress_ticker(file_id, source_path, &working_source, &temp_out, 0.25)
    });

    let comp_sql = sanitize_parquet_compression(compression);
    let rg_size = if row_group_size >= 1000 { row_group_size } else { 25_000 };

    let unnested_count = projections.len();
    let copy_sql = if has_structs && !projections.is_empty() {
        format!(
            "COPY (SELECT {projections} FROM read_json_auto('{src}', sample_size = 2048, ignore_errors = true, maximum_object_size = 67108864{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
            projections = projections.join(", "),
            src = safe_src,
            gz = compression_clause,
            dst = safe_dst,
            comp = comp_sql,
            rg = rg_size
        )
    } else {
        format!(
            "COPY (SELECT * FROM read_json_auto('{src}', sample_size = 2048, ignore_errors = true, maximum_object_size = 67108864{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
            src = safe_src,
            gz = compression_clause,
            dst = safe_dst,
            comp = comp_sql,
            rg = rg_size
        )
    };

    let mut exec_result = conn.execute_batch(&copy_sql);

    if exec_result.is_err() && has_structs && !cancellation_token.is_cancelled() {
        tracing::warn!("Unnested JSON projection failed; falling back to flat read_json_auto");
        let _ = std::fs::remove_file(&temp_out);
        let fallback_sql = format!(
            "COPY (SELECT * FROM read_json_auto('{src}', sample_size = 2048, ignore_errors = true, maximum_object_size = 67108864{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
            src = safe_src,
            gz = compression_clause,
            dst = safe_dst,
            comp = comp_sql,
            rg = rg_size
        );
        exec_result = conn.execute_batch(&fallback_sql);
    }

    drop(_progress_ticker);

    if cancellation_token.is_cancelled() {
        let _ = std::fs::remove_file(&temp_out);
        return Err("Ingestion cancelled by user".to_string());
    }

    if exec_result.is_err() {
        tracing::warn!("JSON read_json_auto failed; falling back to dirty_log");
        let _ = std::fs::remove_file(&temp_out);
        let dirty_res = ingest_dirty_log(
            file_id,
            &working_source,
            target_parquet_path,
            cancellation_token,
            dispatcher,
        )?;
        return Ok(JsonlIngestResult {
            row_count: dirty_res.row_count,
            parquet_size: dirty_res.parquet_size,
            unnested_columns_count: 3,
            duration_ms: t0.elapsed().as_millis() as i64,
        });
    }

    if let Some(disp) = dispatcher {
        disp.emit_stage_writing(
            file_id,
            &source_path.to_string_lossy(),
            0,
            t0.elapsed().as_millis() as u64,
        );
    }

    if target_parquet_path.exists() {
        let _ = std::fs::remove_file(target_parquet_path);
    }
    std::fs::rename(&temp_out, target_parquet_path)
        .map_err(|e| format!("Atomic rename error for JSONL parquet: {}", e))?;

    let row_count = FastCounter::count_parquet_rows(target_parquet_path).unwrap_or(0);
    let parquet_size = std::fs::metadata(target_parquet_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);

    if let Some(disp) = dispatcher {
        disp.emit_stage_ready(
            file_id,
            &source_path.to_string_lossy(),
            row_count as u64,
            t0.elapsed().as_millis() as u64,
        );
    }

    drop(transcoded_guard);

    Ok(JsonlIngestResult {
        row_count,
        parquet_size,
        unnested_columns_count: unnested_count,
        duration_ms: t0.elapsed().as_millis() as i64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_utf8_bom_jsonl_transcodes_cleanly() {
        let tmp_dir = std::env::temp_dir().join("pulex_utf8_bom_jsonl_test");
        let _ = std::fs::create_dir_all(&tmp_dir);
        let src = tmp_dir.join("bom_sample.jsonl");
        let dst = tmp_dir.join("bom_sample.parquet");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"{\"host\":\"SRV01\",\"level\":\"High\"}\n{\"host\":\"SRV02\",\"level\":\"Low\"}\n");
        std::fs::write(&src, &bytes).expect("write bom jsonl");

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let res = ingest_jsonl_file("f_jbom", &src, &dst, &conn, &ct, None).expect("ingest bom jsonl");
        assert_eq!(res.row_count, 2);

        let safe_dst = dst.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let first_col: String = conn
            .query_row(
                &format!("SELECT column_name FROM (DESCRIBE SELECT * FROM read_parquet('{}')) LIMIT 1", safe_dst),
                [],
                |r| r.get(0),
            )
            .expect("describe parquet");
        assert_eq!(first_col, "host", "UTF-8 BOM should be handled cleanly by DuckDB read_json_auto");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_resolve_encoding_mode_exempts_gzip_utf8() {
        assert_eq!(
            resolve_encoding_mode(Some(DetectedEncoding::GzipUtf8)),
            (false, true, ", compression = 'gzip'")
        );
        assert_eq!(
            resolve_encoding_mode(Some(DetectedEncoding::Utf8Bom)),
            (true, false, "")
        );
        assert_eq!(
            resolve_encoding_mode(Some(DetectedEncoding::Utf8)),
            (false, false, "")
        );
        assert_eq!(
            resolve_encoding_mode(Some(DetectedEncoding::Utf16Le)),
            (true, false, "")
        );
        assert_eq!(
            resolve_encoding_mode(Some(DetectedEncoding::GzipUtf16Be)),
            (true, false, "")
        );
    }

    #[test]
    fn test_native_gzip_jsonl_zero_temp_transcode() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::fs::File;
        use std::io::Write;

        let tmp_dir = std::env::temp_dir().join(format!("pulex_native_gz_jsonl_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let src_gz = tmp_dir.join("events.jsonl.gz");
        let dst_pq = tmp_dir.join("events.parquet");

        {
            let f = File::create(&src_gz).expect("create gz");
            let mut enc = GzEncoder::new(f, Compression::fast());
            enc.write_all(
                b"{\"host\":\"WS01\",\"meta\":{\"code\":200}}\n{\"host\":\"WS02\",\"meta\":{\"code\":404}}\n",
            )
            .expect("write gz jsonl");
            enc.finish().expect("finish gz");
        }

        assert_eq!(
            detect_text_encoding(&src_gz).expect("detect gz encoding"),
            DetectedEncoding::GzipUtf8
        );

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let res = ingest_jsonl_file("f_jgz", &src_gz, &dst_pq, &conn, &ct, None)
            .expect("native gzip JSONL ingest should succeed");
        assert_eq!(res.row_count, 2);
        assert!(dst_pq.exists());
        assert!(
            !dst_pq.with_extension("utf8_tmp.jsonl").exists(),
            "Native gzip JSONL must not create intermediate utf8_tmp.jsonl file"
        );

        let safe_dst = dst_pq.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let cols: Vec<String> = conn
            .prepare(&format!(
                "SELECT column_name FROM (DESCRIBE SELECT * FROM read_parquet('{}'))",
                safe_dst
            ))
            .expect("prepare describe")
            .query_map([], |r| r.get(0))
            .expect("query describe")
            .filter_map(|r| r.ok())
            .collect();
        assert_eq!(cols, vec!["host", "meta.code"]);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_parse_struct_field_paths_quoted_keys_arrays_and_nested_types() {
        let sig = r#"STRUCT("user name" VARCHAR, "a, b" INT, "sub.key" STRUCT("inner.dot" VARCHAR, "say ""hi""" BIGINT), items STRUCT(id INT, label VARCHAR)[], attrs MAP(VARCHAR, STRUCT(k INT, v DECIMAL(10, 2))), price DECIMAL(10, 2))"#;
        let paths = parse_struct_field_paths(sig);
        assert_eq!(
            paths,
            vec![
                vec!["user name".to_string()],
                vec!["a, b".to_string()],
                vec!["sub.key".to_string(), "inner.dot".to_string()],
                vec!["sub.key".to_string(), "say \"hi\"".to_string()],
                vec!["items".to_string()],
                vec!["attrs".to_string()],
                vec!["price".to_string()],
            ]
        );

        assert_eq!(
            build_projection_for_leaf("root", &["seg.with.dot".to_string()]),
            "\"root\".\"seg.with.dot\" AS \"root.seg.with.dot\""
        );
        assert_eq!(
            build_projection_for_leaf("root", &["sub.key".to_string(), "say \"hi\"".to_string()]),
            "\"root\".\"sub.key\".\"say \"\"hi\"\"\" AS \"root.sub.key.say \"\"hi\"\"\""
        );
        assert_eq!(
            parse_struct_fields("STRUCT(id BIGINT, name VARCHAR, info STRUCT(ip VARCHAR, port INT), tags VARCHAR[])"),
            vec!["id", "name", "info.ip", "info.port", "tags"]
        );
    }

    #[test]
    fn test_jsonl_ingest_quoted_dots_commas_and_array_of_struct() {
        let tmp_dir = std::env::temp_dir().join(format!("pulex_jsonl_complex_struct_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let src = tmp_dir.join("complex.jsonl");
        let dst = tmp_dir.join("complex.parquet");
        std::fs::write(
            &src,
            concat!(
                r#"{"root":{"seg.with.dot":"v1","a, b":10,"say \"hi\"":"ok"},"items":[{"id":1,"label":"x"}]}"#,
                "\n",
                r#"{"root":{"seg.with.dot":"v2","a, b":20,"say \"hi\"":"yes"},"items":[{"id":2,"label":"y"}]}"#,
                "\n"
            ),
        )
        .expect("write complex jsonl");

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let res = ingest_jsonl_file("f_jcomplex", &src, &dst, &conn, &ct, None)
            .expect("ingest complex jsonl");
        assert_eq!(res.row_count, 2);

        let safe_dst = dst.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let schema: Vec<(String, String)> = conn
            .prepare(&format!(
                "SELECT column_name, column_type FROM (DESCRIBE SELECT * FROM read_parquet('{}'))",
                safe_dst
            ))
            .expect("prepare describe")
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .expect("query describe")
            .filter_map(|r| r.ok())
            .collect();

        let col_names: Vec<String> = schema.iter().map(|(n, _)| n.clone()).collect();
        assert!(col_names.contains(&"root.seg.with.dot".to_string()), "got {:?}", col_names);
        assert!(col_names.contains(&"root.a, b".to_string()), "got {:?}", col_names);
        assert!(col_names.contains(&"root.say \"hi\"".to_string()), "got {:?}", col_names);
        assert!(col_names.contains(&"items".to_string()), "got {:?}", col_names);

        let items_type = schema
            .iter()
            .find(|(n, _)| n == "items")
            .map(|(_, t)| t.as_str())
            .unwrap_or("");
        assert!(
            items_type.starts_with("STRUCT(") && items_type.ends_with("[]"),
            "Array-of-struct column should remain an array type, got: {}",
            items_type
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
