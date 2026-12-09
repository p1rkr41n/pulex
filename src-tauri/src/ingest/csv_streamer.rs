//! csv_streamer.rs
//!
//! RFC-4180 CSV/TSV Delimiter Sniffer & Streaming Ingest Engine (Milestone M5 / F18)
//! - Transparently stream-transcodes UTF-16LE, UTF-16BE, UTF-8 BOM, and `.gz` compressed logs to UTF-8.
//! - Delimiter sniffer across `[',', '\t', ';', '|']` using line consistency scoring.
//! - DuckDB 3-tier fallback matrix with `all_varchar = true`, `null_padding = true`,
//!   `sample_size = 100000`, and `parallel = false` to prevent C++ vector assertion crashes.
//! - Streams into compressed Parquet (`_cached_<hash>.parquet`) in `temp/<project_id>/`.
//! - Graceful fallback to `dirty_log` if malformed or unstructured.

use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::Instant;

use duckdb::Connection;
use flate2::read::MultiGzDecoder;

use crate::engine::fast_count::FastCounter;
use crate::ingest::dirty_log::ingest_dirty_log;
use crate::ingest::progress::ProgressDispatcher;
use crate::ingest::scheduler::CancellationToken;
use crate::ingest::transcode::{detect_text_encoding, read_up_to, transcode_to_utf8, DetectedEncoding};

#[derive(Debug, Clone)]
pub struct CsvIngestOptions {
    /// "auto" (parallel=true with fallback to false), "true", or "false"
    pub csv_parallel: String,
    /// Parquet compression codec: "snappy", "zstd", "gzip", or "uncompressed"
    pub compression: String,
    /// Parquet output row group size (default 25000 for optimal DuckDB 1.2.2 parallel writer throughput)
    pub row_group_size: u64,
}

impl Default for CsvIngestOptions {
    fn default() -> Self {
        Self {
            csv_parallel: "auto".to_string(),
            compression: "snappy".to_string(),
            row_group_size: 25_000,
        }
    }
}

/// Normalize Parquet compression codec name into a safe DuckDB SQL keyword.
pub fn sanitize_parquet_compression(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "zstd" => "ZSTD",
        "gzip" => "GZIP",
        "uncompressed" | "none" => "UNCOMPRESSED",
        _ => "SNAPPY",
    }
}

#[derive(Debug, Clone, Default)]
pub struct CsvIngestResult {
    pub row_count: i64,
    pub parquet_size: i64,
    pub delimiter_used: char,
    pub tier_used: u8,
    pub duration_ms: i64,
}

const CANDIDATE_DELIMITERS: [char; 4] = [',', '\t', ';', '|'];

/// Extract the effective inner extension when a file is `.gz` compressed (e.g. `foo.tsv.gz` -> `"tsv"`).
pub fn effective_extension(file_path: &Path) -> String {
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext == "gz" {
        if let Some(stem) = file_path.file_stem() {
            if let Some(inner) = Path::new(stem).extension().and_then(|e| e.to_str()) {
                return inner.to_lowercase();
            }
        }
    }
    ext
}

fn sniff_delimiter_from_reader<R: BufRead>(reader: R, extension_hint: char) -> char {
    let mut line_counts: [Vec<usize>; 4] = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    let mut sampled_lines = 0usize;

    for line_res in reader.lines().take(50) {
        if let Ok(line) = line_res {
            if line.trim().is_empty() {
                continue;
            }
            sampled_lines += 1;
            let counts = count_delimiters_in_line(&line);
            for i in 0..4 {
                line_counts[i].push(counts[i]);
            }
        }
    }

    if sampled_lines == 0 {
        return extension_hint;
    }

    let mut best_delimiter = extension_hint;
    let mut best_score = -1.0f64;

    for (idx, &delim) in CANDIDATE_DELIMITERS.iter().enumerate() {
        let counts = &line_counts[idx];
        let total: usize = counts.iter().sum();
        if total == 0 {
            continue;
        }

        let mean = total as f64 / sampled_lines as f64;
        let variance: f64 = counts
            .iter()
            .map(|&c| {
                let diff = c as f64 - mean;
                diff * diff
            })
            .sum::<f64>()
            / sampled_lines as f64;

        let consistency_bonus = if variance < 0.1 && mean >= 1.0 {
            50.0
        } else if variance < 1.0 && mean >= 1.0 {
            20.0
        } else if mean >= 1.0 {
            5.0
        } else {
            0.1
        };

        let ext_bonus = if delim == extension_hint { 10.0 } else { 0.0 };
        let score = (mean * consistency_bonus) + ext_bonus;

        if score > best_score {
            best_score = score;
            best_delimiter = delim;
        }
    }

    best_delimiter
}

/// Sniff the most likely delimiter from the first 50 lines of a delimited UTF-8 or `.gz` file.
/// Applies RFC-4180 quote escaping rules and line consistency scoring.
pub fn sniff_delimiter(file_path: &Path) -> char {
    let ext = effective_extension(file_path);

    let extension_hint = match ext.as_str() {
        "tsv" | "tab" => '\t',
        "csv" => ',',
        _ => ',',
    };

    let file = match File::open(file_path) {
        Ok(f) => f,
        Err(_) => return extension_hint,
    };

    if file_path
        .extension()
        .and_then(|e| e.to_str())
        .map_or(false, |e| e.eq_ignore_ascii_case("gz"))
    {
        let gz_reader = BufReader::new(MultiGzDecoder::new(file));
        return sniff_delimiter_from_reader(gz_reader, extension_hint);
    }

    sniff_delimiter_from_reader(BufReader::new(file), extension_hint)
}

/// Estimate column count from the first non-empty header line (supports plain UTF-8 and `.gz`).
fn estimate_header_column_count(file_path: &Path, delim: char) -> usize {
    let file = match File::open(file_path) {
        Ok(f) => f,
        Err(_) => return 0,
    };
    let delim_idx = CANDIDATE_DELIMITERS
        .iter()
        .position(|&c| c == delim)
        .unwrap_or(0);
    let read_first_count = |mut reader: Box<dyn BufRead>| -> usize {
        let mut line = String::new();
        for _ in 0..5 {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) if !line.trim().is_empty() => {
                    return count_delimiters_in_line(&line)[delim_idx] + 1;
                }
                Ok(_) => continue,
                Err(_) => break,
            }
        }
        0
    };
    if file_path
        .extension()
        .and_then(|e| e.to_str())
        .map_or(false, |e| e.eq_ignore_ascii_case("gz"))
    {
        read_first_count(Box::new(BufReader::new(MultiGzDecoder::new(file))))
    } else {
        read_first_count(Box::new(BufReader::new(file)))
    }
}

/// Inspect the first 2 decompressed bytes of a `.gz` stream to determine whether inner text is UTF-16.
fn is_gzip_inner_utf16(source_path: &Path) -> bool {
    let file = match File::open(source_path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let mut decoder = MultiGzDecoder::new(file);
    let mut hdr = [0u8; 2];
    match decoder.read(&mut hdr) {
        Ok(n) if n >= 2 => (hdr[0] == 0xFF && hdr[1] == 0xFE) || (hdr[0] == 0xFE && hdr[1] == 0xFF),
        _ => false,
    }
}

fn count_delimiters_in_line(line: &str) -> [usize; 4] {
    let mut counts = [0usize; 4];
    let mut in_quotes = false;
    let chars: Vec<char> = line.chars().collect();
    let len = chars.len();
    let mut i = 0;

    while i < len {
        let c = chars[i];
        if c == '"' {
            if in_quotes && i + 1 < len && chars[i + 1] == '"' {
                i += 1;
            } else {
                in_quotes = !in_quotes;
            }
        } else if !in_quotes {
            for (idx, &cand) in CANDIDATE_DELIMITERS.iter().enumerate() {
                if c == cand {
                    counts[idx] += 1;
                }
            }
        }
        i += 1;
    }

    counts
}

fn is_gzip_magic(path: &Path) -> bool {
    let mut f = match File::open(path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let mut magic = [0u8; 3];
    matches!(
        f.read(&mut magic),
        Ok(n) if n >= 3 && magic[0] == 0x1F && magic[1] == 0x8B && magic[2] == 0x08
    )
}

/// Compute adaptive `(row_group_size, sample_size)` parameters for wide CSV ingestion.
/// - `> 1000` columns: `(base_rg_size.min(5_000), 5_000)`
/// - `>= 200` columns: `(base_rg_size.min(10_000), 5_000)`
/// - `< 200` columns: `(base_rg_size, 100_000)`
pub fn compute_wide_csv_params(est_cols: usize, base_rg_size: u64) -> (u64, usize) {
    if est_cols > 1000 {
        (base_rg_size.min(5_000), 5_000)
    } else if est_cols >= 200 {
        (base_rg_size.min(10_000), 5_000)
    } else {
        (base_rg_size, 100_000)
    }
}

/// Inspect up to `max_bytes` of a plain or `.gz` CSV file for `\n` or `\r` inside RFC-4180 `"..."` quotes.
pub fn has_quoted_multiline_in_sample(path: &Path, max_bytes: usize) -> bool {
    if max_bytes == 0 {
        return false;
    }
    let file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let is_gz = path
        .extension()
        .and_then(|e| e.to_str())
        .map_or(false, |e| e.eq_ignore_ascii_case("gz"))
        || is_gzip_magic(path);

    let mut buf = vec![0u8; max_bytes];
    let n = if is_gz {
        let mut gz = MultiGzDecoder::new(BufReader::new(file));
        match read_up_to(&mut gz, &mut buf) {
            Ok(read) => read,
            Err(_) => return false,
        }
    } else {
        let mut reader = BufReader::new(file);
        match read_up_to(&mut reader, &mut buf) {
            Ok(read) => read,
            Err(_) => return false,
        }
    };

    let mut in_quotes = false;
    let mut i = 0;
    while i < n {
        let b = buf[i];
        if b == b'"' {
            if in_quotes && i + 1 < n && buf[i + 1] == b'"' {
                i += 2;
                continue;
            }
            in_quotes = !in_quotes;
        } else if in_quotes && (b == b'\n' || b == b'\r') {
            return true;
        }
        i += 1;
    }
    false
}

/// Parse RFC-4180 header column names from the first non-empty line of a UTF-8 or `.gz` CSV file.
fn parse_header_columns(file_path: &Path, delim: char) -> Vec<String> {
    let file = match File::open(file_path) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };
    let is_gz = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map_or(false, |e| e.eq_ignore_ascii_case("gz"))
        || is_gzip_magic(file_path);

    let mut reader: Box<dyn BufRead> = if is_gz {
        Box::new(BufReader::new(MultiGzDecoder::new(file)))
    } else {
        Box::new(BufReader::new(file))
    };

    let mut line = String::new();
    let mut found = false;
    for _ in 0..5 {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) if !line.trim().is_empty() => {
                found = true;
                break;
            }
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    if !found {
        return Vec::new();
    }

    let trimmed = line.trim_end_matches(['\r', '\n']);
    let clean = trimmed.strip_prefix('\u{FEFF}').unwrap_or(trimmed);

    let mut raw_cols = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let chars: Vec<char> = clean.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '"' {
            if in_quotes && i + 1 < chars.len() && chars[i + 1] == '"' {
                cur.push('"');
                i += 2;
                continue;
            }
            in_quotes = !in_quotes;
        } else if c == delim && !in_quotes {
            raw_cols.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
        i += 1;
    }
    raw_cols.push(cur);

    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut cols = Vec::with_capacity(raw_cols.len());
    for (idx, raw) in raw_cols.into_iter().enumerate() {
        let base = if raw.is_empty() {
            format!("column{}", idx)
        } else {
            raw
        };
        let key = base.to_lowercase();
        let count = seen.entry(key).or_insert(0);
        if *count == 0 {
            *count = 1;
            cols.push(base);
        } else {
            let dedup = format!("{}_{}", base, *count);
            *count += 1;
            cols.push(dedup);
        }
    }
    cols
}

struct TempFileCleanup(Option<PathBuf>);
impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        if let Some(ref p) = self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Ingest a CSV/TSV (including `.gz` and UTF-16LE/BE) file using default high-speed options.
pub fn ingest_csv_file(
    file_id: &str,
    source_path: &Path,
    target_parquet_path: &Path,
    conn: &Connection,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
) -> Result<CsvIngestResult, String> {
    ingest_csv_file_with_options(
        file_id,
        source_path,
        target_parquet_path,
        conn,
        &CsvIngestOptions::default(),
        cancellation_token,
        dispatcher,
    )
}

/// Ingest a CSV/TSV (including `.gz` and UTF-16LE/BE) file using configurable DuckDB 3-tier fallback matrix.
pub fn ingest_csv_file_with_options(
    file_id: &str,
    source_path: &Path,
    target_parquet_path: &Path,
    conn: &Connection,
    opts: &CsvIngestOptions,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
) -> Result<CsvIngestResult, String> {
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

    // Native DuckDB fast paths:
    // - UTF-8 / UTF-8 BOM: read directly (zero disk copy).
    // - UTF-8 .gz: read natively via DuckDB `compression = 'gzip'` (zero disk copy, 2.28x faster).
    // - UTF-16LE/BE (plain or inside .gz): stream-transcode to UTF-8 temp file.
    let mut transcoded_guard = TempFileCleanup(None);
    let mut is_native_gzip = false;
    let working_source: PathBuf = match detect_text_encoding(source_path) {
        Ok(DetectedEncoding::GzipUtf8) => {
            is_native_gzip = true;
            source_path.to_path_buf()
        }
        Ok(enc) if enc.needs_utf8_transcode() && enc != DetectedEncoding::Utf8Bom => {
            let inner_ext = effective_extension(source_path);
            let transcode_ext = if inner_ext.is_empty() { "csv" } else { inner_ext.as_str() };
            let utf8_tmp = target_parquet_path.with_extension(format!("utf8_tmp.{}", transcode_ext));
            let _transcode_ticker = dispatcher.map(|disp| {
                disp.spawn_copy_progress_ticker(file_id, source_path, source_path, &utf8_tmp, 1.0)
            });
            transcode_to_utf8(source_path, &utf8_tmp)
                .map_err(|e| format!("Encoding transcode error for {:?}: {}", source_path, e))?;
            drop(_transcode_ticker);
            transcoded_guard.0 = Some(utf8_tmp.clone());
            utf8_tmp
        }
        _ => source_path.to_path_buf(),
    };

    let delim = sniff_delimiter(&working_source);
    let delim_str = match delim {
        '\t' => "\\t".to_string(),
        '\'' => "\\'".to_string(),
        _ => delim.to_string(),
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

    let compression_sql = sanitize_parquet_compression(&opts.compression);
    let est_cols = estimate_header_column_count(&working_source, delim);
    let base_rg_size = if opts.row_group_size >= 1000 {
        opts.row_group_size
    } else {
        25_000
    };
    // Adapt Parquet row group size and sniffer sample size for wide CSVs (>=200 / >1000 cols)
    // to prevent worker memory spikes during COPY while maintaining high throughput.
    let (rg_size, sample_size) = compute_wide_csv_params(est_cols, base_rg_size);
    let gzip_clause = if is_native_gzip {
        ", compression = 'gzip'"
    } else {
        ""
    };

    let try_parallel = !opts.csv_parallel.eq_ignore_ascii_case("false");
    let allow_serial_fallback = !opts.csv_parallel.eq_ignore_ascii_case("true");
    let quoted_multiline = has_quoted_multiline_in_sample(&working_source, 65_536);

    // Spawn real-time I/O & Parquet growth progress ticker during blocking DuckDB COPY
    let _progress_ticker = dispatcher.map(|disp| {
        disp.spawn_copy_progress_ticker(file_id, source_path, &working_source, &temp_out, 0.22)
    });

    let mut tier_used = 0u8;
    let mut exec_result: Result<(), String> = if quoted_multiline && allow_serial_fallback {
        tracing::info!(
            "Detected RFC-4180 quoted multiline fields in sample of {:?}; skipping Tier 0 parallel and starting at Tier 1 serial",
            source_path
        );
        tier_used = 1;
        Err("Skipped Tier 0 due to quoted multiline sample".to_string())
    } else {
        // Tier 0: Strict RFC-4180 auto_detect with all_varchar guard and config-driven Parquet output
        let tier0_sql = format!(
            "COPY (SELECT * FROM read_csv('{src}', delim = '{delim}', auto_detect = true, sample_size = {sample}, strict_mode = true, ignore_errors = false, null_padding = true, all_varchar = true, parallel = {par}{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
            src = safe_src,
            delim = delim_str,
            sample = sample_size,
            par = try_parallel,
            gz = gzip_clause,
            dst = safe_dst,
            comp = compression_sql,
            rg = rg_size
        );
        conn.execute_batch(&tier0_sql).map_err(|e| e.to_string())
    };

    // Tier 1: Serial RFC-4180 quoted mode (strict_mode = false, ignore_errors = false)
    if exec_result.is_err() && allow_serial_fallback && !cancellation_token.is_cancelled() {
        if tier_used == 0 {
            tracing::warn!(
                "CSV Tier 0 (parallel={}) failed ({:?}); attempting Tier 1 serial RFC-4180 quoted mode",
                try_parallel,
                exec_result.as_ref().err()
            );
        }
        let _ = std::fs::remove_file(&temp_out);

        let mut use_explicit_rfc4180 = false;
        if quoted_multiline {
            let sniff_sql = format!(
                "SELECT COALESCE(Quote, '') FROM sniff_csv('{src}', delim = '{delim}', sample_size = {sample}{gz}) LIMIT 1",
                src = safe_src,
                delim = delim_str,
                sample = sample_size,
                gz = gzip_clause
            );
            let detected_quote = conn.query_row(&sniff_sql, [], |r| r.get::<_, String>(0)).ok();
            if matches!(detected_quote.as_deref(), None | Some("")) {
                use_explicit_rfc4180 = true;
            }
        }

        let explicit_cols = if use_explicit_rfc4180 {
            parse_header_columns(&working_source, delim)
        } else {
            Vec::new()
        };

        let tier1_sql = if !explicit_cols.is_empty() {
            let cols_map = explicit_cols
                .iter()
                .map(|c| format!("'{}': 'VARCHAR'", c.replace('\'', "''")))
                .collect::<Vec<_>>()
                .join(", ");
            tracing::info!(
                "DuckDB sniff_csv fell back to empty quote on quoted-multiline CSV {:?}; using explicit RFC-4180 columns ({} cols)",
                source_path,
                explicit_cols.len()
            );
            format!(
                "COPY (SELECT * FROM read_csv('{src}', delim = '{delim}', quote = '\"', escape = '\"', header = true, auto_detect = false, columns = {{{cols}}}, strict_mode = false, ignore_errors = false, null_padding = true, parallel = false{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
                src = safe_src,
                delim = delim_str,
                cols = cols_map,
                gz = gzip_clause,
                dst = safe_dst,
                comp = compression_sql,
                rg = rg_size
            )
        } else {
            format!(
                "COPY (SELECT * FROM read_csv('{src}', delim = '{delim}', auto_detect = true, sample_size = {sample}, strict_mode = false, ignore_errors = false, null_padding = true, all_varchar = true, parallel = false{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
                src = safe_src,
                delim = delim_str,
                sample = sample_size,
                gz = gzip_clause,
                dst = safe_dst,
                comp = compression_sql,
                rg = rg_size
            )
        };
        tier_used = 1;
        exec_result = conn.execute_batch(&tier1_sql).map_err(|e| e.to_string());
    }

    // Tier 2: Loose serial unquoted fallback (quote='', strict_mode=false) for malformed unquoted logs
    if exec_result.is_err() && allow_serial_fallback && !cancellation_token.is_cancelled() {
        tracing::warn!(
            "CSV Tier 1 (serial RFC-4180) failed ({:?}); attempting Tier 2 loose unquoted serial mode",
            exec_result.as_ref().err()
        );
        let _ = std::fs::remove_file(&temp_out);
        let tier2_sql = format!(
            "COPY (SELECT * FROM read_csv('{src}', delim = '{delim}', auto_detect = true, sample_size = {sample}, header = true, quote = '', strict_mode = false, ignore_errors = true, null_padding = true, all_varchar = true, parallel = false{gz})) TO '{dst}' (FORMAT PARQUET, COMPRESSION {comp}, ROW_GROUP_SIZE {rg});",
            src = safe_src,
            delim = delim_str,
            sample = sample_size,
            gz = gzip_clause,
            dst = safe_dst,
            comp = compression_sql,
            rg = rg_size
        );
        tier_used = 2;
        exec_result = conn.execute_batch(&tier2_sql).map_err(|e| e.to_string());
    }

    drop(_progress_ticker);

    if cancellation_token.is_cancelled() {
        let _ = std::fs::remove_file(&temp_out);
        return Err("Ingestion cancelled by user".to_string());
    }

    // Tier 3: Dirty log fallback if Tiers 0, 1, and 2 all fail
    if exec_result.is_err() {
        tracing::warn!("CSV Tier 2 failed ({:?}); falling back to Tier 3 (dirty_log)", exec_result.as_ref().err());
        let _ = std::fs::remove_file(&temp_out);
        tier_used = 3;
        let dirty_res = ingest_dirty_log(
            file_id,
            &working_source,
            target_parquet_path,
            cancellation_token,
            dispatcher,
        )?;
        return Ok(CsvIngestResult {
            row_count: dirty_res.row_count,
            parquet_size: dirty_res.parquet_size,
            delimiter_used: delim,
            tier_used,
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
        .map_err(|e| format!("Atomic rename error for CSV parquet: {}", e))?;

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

    Ok(CsvIngestResult {
        row_count,
        parquet_size,
        delimiter_used: delim,
        tier_used,
        duration_ms: t0.elapsed().as_millis() as i64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_utf8_bom_csv_zero_copy_native_duckdb() {
        let tmp_dir = std::env::temp_dir().join("pulex_utf8_bom_csv_test");
        let _ = std::fs::create_dir_all(&tmp_dir);
        let src = tmp_dir.join("bom_sample.csv");
        let dst = tmp_dir.join("bom_sample.parquet");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"Timestamp,Host,Level\n2026-01-01T00:00:00Z,SRV01,High\n2026-01-01T00:01:00Z,SRV02,Low\n");
        std::fs::write(&src, &bytes).expect("write bom csv");

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let res = ingest_csv_file("f_bom", &src, &dst, &conn, &ct, None).expect("ingest bom csv");
        assert_eq!(res.row_count, 2);
        assert_eq!(res.tier_used, 0);

        // Verify DuckDB cleanly stripped the UTF-8 BOM from column 0 header
        let safe_dst = dst.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let first_col: String = conn
            .query_row(
                &format!("SELECT column_name FROM (DESCRIBE SELECT * FROM read_parquet('{}')) LIMIT 1", safe_dst),
                [],
                |r| r.get(0),
            )
            .expect("describe parquet");
        assert_eq!(first_col, "Timestamp", "UTF-8 BOM should be stripped cleanly by DuckDB read_csv");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_native_gzip_csv_zero_temp_transcode_and_zstd_config() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let tmp_dir = std::env::temp_dir().join(format!("pulex_native_gz_csv_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let src_gz = tmp_dir.join("logs.csv.gz");
        let dst_pq = tmp_dir.join("logs.parquet");

        {
            let f = File::create(&src_gz).expect("create gz");
            let mut enc = GzEncoder::new(f, Compression::fast());
            enc.write_all(b"Timestamp,Host,Action\n2026-01-01T00:00:00Z,WS01,ALLOW\n2026-01-01T00:00:05Z,WS02,BLOCK\n")
                .expect("write gz");
            enc.finish().expect("finish gz");
        }

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let opts = CsvIngestOptions {
            csv_parallel: "auto".to_string(),
            compression: "zstd".to_string(),
            row_group_size: 25_000,
        };
        let res = ingest_csv_file_with_options("f_gz", &src_gz, &dst_pq, &conn, &opts, &ct, None)
            .expect("native gzip CSV ingest should succeed");
        assert_eq!(res.row_count, 2);
        assert_eq!(res.tier_used, 0);
        assert!(dst_pq.exists());
        assert!(
            !dst_pq.with_extension("utf8_tmp.csv").exists(),
            "Native gzip CSV must not create intermediate utf8_tmp.csv file"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_csv_quoted_newlines_with_null_padding_uses_serial_rfc4180_tier1() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_quoted_newline_csv_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let src = tmp_dir.join("summary_quoted.csv");
        let dst = tmp_dir.join("summary_quoted.parquet");

        // UTF-8 BOM + quoted XML fields containing embedded CRLF newlines and commas
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(
            b"__lp_rule,__lp_record_id,raw_log,parse_status\r\n\
              native__evtx,r1,\"<Event>\r\n  <Data>hello, world</Data>\r\n</Event>\",parsed\r\n\
              native__evtx,r2,\"<Event>\r\n  <Data>second, line</Data>\r\n</Event>\",parsed\r\n",
        );
        std::fs::write(&src, &bytes).expect("write quoted newline csv");

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let res = ingest_csv_file("f_qn", &src, &dst, &conn, &ct, None)
            .expect("quoted-newline CSV must ingest cleanly without falling back to raw_event");
        assert_eq!(res.row_count, 2);
        assert!(
            res.tier_used <= 1,
            "Must succeed on Tier 0 or Tier 1 RFC-4180, got tier {}",
            res.tier_used
        );

        let safe_dst = dst.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let col_count: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM (DESCRIBE SELECT * FROM read_parquet('{}'))",
                    safe_dst
                ),
                [],
                |r| r.get(0),
            )
            .expect("count cols");
        assert_eq!(col_count, 4, "All 4 CSV columns must be preserved");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_compute_wide_csv_params_thresholds() {
        assert_eq!(compute_wide_csv_params(50, 100_000), (100_000, 100_000));
        assert_eq!(compute_wide_csv_params(199, 25_000), (25_000, 100_000));
        assert_eq!(compute_wide_csv_params(200, 100_000), (10_000, 5_000));
        assert_eq!(compute_wide_csv_params(200, 25_000), (10_000, 5_000));
        assert_eq!(compute_wide_csv_params(200, 4_000), (4_000, 5_000));
        assert_eq!(compute_wide_csv_params(1000, 100_000), (10_000, 5_000));
        assert_eq!(compute_wide_csv_params(1001, 100_000), (5_000, 5_000));
        assert_eq!(compute_wide_csv_params(1200, 25_000), (5_000, 5_000));
    }

    #[test]
    fn test_has_quoted_multiline_in_sample_plain_and_gz() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_quoted_multiline_detect_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        // 1. Plain single-line CSV with escaped "" quotes -> false
        let plain_single = tmp_dir.join("single.csv");
        std::fs::write(
            &plain_single,
            "id,payload\n1,\"hello \"\"world\"\"\"\n2,\"ok\"\n",
        )
        .expect("write single");
        assert!(!has_quoted_multiline_in_sample(&plain_single, 65_536));

        // 2. Plain CSV with escaped "" followed by quoted \n -> true
        let plain_multi = tmp_dir.join("multi.csv");
        std::fs::write(
            &plain_multi,
            "id,payload\n1,\"{\"\"k\"\": \"\"v\"\",\n\"\"n\"\": 2}\"\n",
        )
        .expect("write multi");
        assert!(has_quoted_multiline_in_sample(&plain_multi, 65_536));

        // 3. Plain CSV with quoted \r -> true
        let plain_cr = tmp_dir.join("multi_cr.csv");
        std::fs::write(&plain_cr, "id,payload\n1,\"line1\rline2\"\n").expect("write cr");
        assert!(has_quoted_multiline_in_sample(&plain_cr, 65_536));

        // 4. Gzipped .csv.gz with quoted multiline -> true
        let gz_multi = tmp_dir.join("multi.csv.gz");
        {
            let f = File::create(&gz_multi).expect("create gz multi");
            let mut enc = GzEncoder::new(f, Compression::fast());
            enc.write_all(b"id,payload\n1,\"line1\nline2\"\n")
                .expect("write gz multi");
            enc.finish().expect("finish gz multi");
        }
        assert!(has_quoted_multiline_in_sample(&gz_multi, 65_536));

        // 5. Gzipped .csv.gz single-line -> false
        let gz_single = tmp_dir.join("single.csv.gz");
        {
            let f = File::create(&gz_single).expect("create gz single");
            let mut enc = GzEncoder::new(f, Compression::fast());
            enc.write_all(b"id,payload\n1,\"line1\"\n2,\"line2\"\n")
                .expect("write gz single");
            enc.finish().expect("finish gz single");
        }
        assert!(!has_quoted_multiline_in_sample(&gz_single, 65_536));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_clean_rfc4180_multiline_csv_and_gz_ingest_exact_rows() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_clean_multiline_ingest_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");

        let payload = b"id,name,meta\r\n\
            1,alpha,\"{\"\"a\"\": 1,\r\n\"\"b\"\": \"\"x\"\"}\"\r\n\
            2,beta,\"line1\nline2\nline3\"\r\n\
            3,gamma,\"single\"\r\n";

        let plain_src = tmp_dir.join("clean_multi.csv");
        let plain_dst = tmp_dir.join("clean_multi.parquet");
        std::fs::write(&plain_src, payload).expect("write plain");

        let gz_src = tmp_dir.join("clean_multi.csv.gz");
        let gz_dst = tmp_dir.join("clean_multi_gz.parquet");
        {
            let f = File::create(&gz_src).expect("create gz");
            let mut enc = GzEncoder::new(f, Compression::fast());
            enc.write_all(payload).expect("write gz");
            enc.finish().expect("finish gz");
        }

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();

        let plain_res = ingest_csv_file("f_cm_plain", &plain_src, &plain_dst, &conn, &ct, None)
            .expect("plain multiline ingest");
        assert_eq!(plain_res.row_count, 3);
        assert_eq!(plain_res.tier_used, 1);

        let gz_res = ingest_csv_file("f_cm_gz", &gz_src, &gz_dst, &conn, &ct, None)
            .expect("gz multiline ingest");
        assert_eq!(gz_res.row_count, 3);
        assert_eq!(gz_res.tier_used, 1);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_output_1000_csv_ingests_13_valid_records_not_999_broken_rows() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("data_sample")
            .join("output_1000.csv");
        assert!(src.exists(), "data_sample/output_1000.csv must exist");

        let tmp_dir = std::env::temp_dir().join(format!(
            "pulex_output_1000_csv_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("mkdir");
        let dst = tmp_dir.join("output_1000.parquet");

        let conn = Connection::open_in_memory().expect("open duckdb");
        let ct = CancellationToken::new();
        let res = ingest_csv_file("f_out1000", &src, &dst, &conn, &ct, None)
            .expect("output_1000.csv must ingest via Tier 1 serial RFC-4180");

        // data_sample/output_1000.csv contains 12 complete RFC-4180 records (EntryNumber 0..10 incl. 8:$Bad)
        // plus 1 EOF-truncated 10:$Info record = 13 valid 25-column rows instead of 999 shredded rows.
        assert_eq!(res.row_count, 13);
        assert_eq!(res.tier_used, 1);

        let safe_dst = dst.to_string_lossy().replace('\\', "/").replace('\'', "''");
        let col_count: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM (DESCRIBE SELECT * FROM read_parquet('{}'))",
                    safe_dst
                ),
                [],
                |r| r.get(0),
            )
            .expect("count cols");
        assert_eq!(col_count, 25, "All 25 CSV columns must be preserved");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
