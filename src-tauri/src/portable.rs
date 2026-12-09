//! portable.rs
//!
//! Portable Environment & Config Manager for Toad Desktop (Tauri v2)
//! - Resolves executable directory and `toadAppData_[5chars]` folder adjacent to the executable.
//! - Creates standard subdirectories: `temp/`, `logs/`.
//! - Manages and validates `config.ini` with auto-healing to standard defaults.
//! - Implements startup and shutdown cleanup of temporary parquet files (`clean_temp_dir`).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Configuration for general application behavior
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToadGeneralConfig {
    pub viewer: String,
    pub language: String,
    pub page_size: u64,
    pub max_concurrent_files: u32,
    pub max_concurrent_gb: f64,
    pub auto_restore_last_directory: bool,
    pub last_directory: String,
    /// Maximum row count eligible for automatic `ORDER BY timeCol DESC` on dataset open.
    /// Default: 500000. Set 0 to disable auto-sort completely, or -1 to always auto-sort.
    pub auto_sort_max_rows: i64,
}

impl Default for ToadGeneralConfig {
    fn default() -> Self {
        Self {
            viewer: "pulex".to_string(),
            language: "en".to_string(),
            page_size: 1000,
            max_concurrent_files: 4,
            max_concurrent_gb: 1.0,
            auto_restore_last_directory: true,
            last_directory: String::new(),
            auto_sort_max_rows: 500_000,
        }
    }
}

/// Configuration for runtime engine
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToadRuntimeConfig {
    pub engine: String,
    pub auto_fallback: bool,
}

impl Default for ToadRuntimeConfig {
    fn default() -> Self {
        Self {
            engine: "tauri".to_string(),
            auto_fallback: false,
        }
    }
}

/// Configuration for DuckDB engine
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToadDuckDbConfig {
    pub max_memory: String,
    pub threads: u32,
    pub background_threads: String,
    /// Parallel CSV reader policy: "auto" (parallel=true with fallback to false), "true", or "false".
    pub csv_parallel: String,
    pub add_raw_event: bool,
}

impl Default for ToadDuckDbConfig {
    fn default() -> Self {
        Self {
            max_memory: "auto".to_string(),
            threads: 0,
            background_threads: "auto".to_string(),
            csv_parallel: "auto".to_string(),
            add_raw_event: false,
        }
    }
}

/// Configuration for Parquet storage & cache
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToadParquetConfig {
    pub compression: String,
    pub row_group_size: u64,
}

impl Default for ToadParquetConfig {
    fn default() -> Self {
        Self {
            compression: "snappy".to_string(),
            row_group_size: 25000,
        }
    }
}

fn default_max_cache_gb() -> f64 {
    10.0
}

/// Configuration for system policies and logging
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToadSystemConfig {
    pub temp_cleanup: bool,
    #[serde(default = "default_max_cache_gb")]
    pub max_cache_gb: f64,
    pub binary_guard: bool,
    pub log_level: String,
}

impl Default for ToadSystemConfig {
    fn default() -> Self {
        Self {
            temp_cleanup: false,
            max_cache_gb: default_max_cache_gb(),
            binary_guard: true,
            log_level: "info".to_string(),
        }
    }
}

/// Consolidated Toad Configuration matching config.ini
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct ToadConfig {
    pub general: ToadGeneralConfig,
    pub runtime: ToadRuntimeConfig,
    pub duckdb: ToadDuckDbConfig,
    pub parquet: ToadParquetConfig,
    pub system: ToadSystemConfig,
}

/// Paths bundle for the portable environment
#[derive(Debug, Clone)]
pub struct PortablePaths {
    pub base_dir: PathBuf,
    pub app_data_dir: PathBuf,
    pub temp_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub config_path: PathBuf,
    pub ledger_path: PathBuf,
}

/// Resolve the directory of the running executable
pub fn get_executable_dir() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            return parent.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Generate a pseudo-random 5-character lowercase alphanumeric suffix
pub fn generate_portable_suffix() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let pid = std::process::id() as u128;
    let seed = (now ^ (pid << 32) ^ 0x9E3779B97F4A7C15) as u64;

    const CHARSET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut suffix = String::with_capacity(5);
    let mut val = seed;
    for _ in 0..5 {
        let idx = (val % CHARSET.len() as u64) as usize;
        suffix.push(CHARSET[idx] as char);
        val /= CHARSET.len() as u64;
        val ^= (val << 13) | 0x5a5a5a5a;
    }
    suffix
}

/// Detect an existing `pulexAppData_[5chars]` (or legacy `toadAppData_[5chars]`) directory,
/// or create a new `pulexAppData_[5chars]` directory.
pub fn detect_or_create_app_data_dir(base_dir: &Path) -> std::io::Result<PathBuf> {
    let mut legacy_match: Option<PathBuf> = None;
    if let Ok(entries) = fs::read_dir(base_dir) {
        for entry in entries.flatten() {
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with("pulexAppData_") && name.len() == 18 {
                        let suffix = &name[13..];
                        if suffix.chars().all(|c| c.is_ascii_alphanumeric()) {
                            return Ok(entry.path());
                        }
                    } else if name.starts_with("toadAppData_") && name.len() == 17 {
                        let suffix = &name[12..];
                        if suffix.chars().all(|c| c.is_ascii_alphanumeric()) {
                            legacy_match = Some(entry.path());
                        }
                    }
                }
            }
        }
    }

    if let Some(legacy) = legacy_match {
        return Ok(legacy);
    }

    let new_name = format!("pulexAppData_{}", generate_portable_suffix());
    let new_path = base_dir.join(new_name);
    fs::create_dir_all(&new_path)?;
    Ok(new_path)
}

/// Initialize portable directory structure and return paths bundle
pub fn resolve_portable_dir(base_dir: Option<&Path>) -> std::io::Result<PortablePaths> {
    let base = match base_dir {
        Some(p) => p.to_path_buf(),
        None => get_executable_dir(),
    };

    let app_data_dir = detect_or_create_app_data_dir(&base)?;
    let temp_dir = app_data_dir.join("temp");
    let logs_dir = app_data_dir.join("logs");
    let config_path = app_data_dir.join("config.ini");
    let ledger_path = app_data_dir.join("toad_ledger.parquet");

    fs::create_dir_all(&temp_dir)?;
    fs::create_dir_all(&logs_dir)?;

    Ok(PortablePaths {
        base_dir: base,
        app_data_dir,
        temp_dir,
        logs_dir,
        config_path,
        ledger_path,
    })
}

/// Parse INI content into a section-to-key-value hash map
pub fn parse_ini(content: &str) -> HashMap<String, HashMap<String, String>> {
    let mut map: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut current_section = "general".to_string();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            current_section = trimmed[1..trimmed.len() - 1].trim().to_lowercase();
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim().to_lowercase();
            let comment_idx = v.find('#').into_iter().chain(v.find(';')).min();
            let raw_val = match comment_idx {
                Some(idx) => &v[..idx],
                None => v,
            };
            let val = raw_val.trim().to_string();
            map.entry(current_section.clone())
                .or_default()
                .insert(key, val);
        }
    }
    map
}

/// Serialize ToadConfig into clean INI format
pub fn serialize_ini(cfg: &ToadConfig) -> String {
    format!(
        r#"# ==============================================================================
#                      PULEX SYSTEM CONFIGURATION (CONFIG.INI)
# ==============================================================================
# This file is automatically validated and read by Pulex Desktop (Tauri v2).
# You can modify values directly and save at any time.

[general]
viewer = {viewer}
language = {language}
page_size = {page_size}
max_concurrent_files = {max_concurrent_files}
max_concurrent_gb = {max_concurrent_gb}
auto_restore_last_directory = {auto_restore_last_directory}
last_directory = {last_directory}
auto_sort_max_rows = {auto_sort_max_rows}

[runtime]
engine = {engine}
auto_fallback = {auto_fallback}

[duckdb]
max_memory = {max_memory}
threads = {threads}
background_threads = {background_threads}
csv_parallel = {csv_parallel}
add_raw_event = {add_raw_event}

[parquet]
compression = {compression}
row_group_size = {row_group_size}

[system]
temp_cleanup = {temp_cleanup}
max_cache_gb = {max_cache_gb}
binary_guard = {binary_guard}
log_level = {log_level}
"#,
        viewer = cfg.general.viewer,
        language = cfg.general.language,
        page_size = cfg.general.page_size,
        max_concurrent_files = cfg.general.max_concurrent_files,
        max_concurrent_gb = cfg.general.max_concurrent_gb,
        auto_restore_last_directory = cfg.general.auto_restore_last_directory,
        last_directory = cfg.general.last_directory,
        auto_sort_max_rows = cfg.general.auto_sort_max_rows,
        engine = cfg.runtime.engine,
        auto_fallback = cfg.runtime.auto_fallback,
        max_memory = cfg.duckdb.max_memory,
        threads = cfg.duckdb.threads,
        background_threads = cfg.duckdb.background_threads,
        csv_parallel = cfg.duckdb.csv_parallel,
        add_raw_event = cfg.duckdb.add_raw_event,
        compression = cfg.parquet.compression,
        row_group_size = cfg.parquet.row_group_size,
        temp_cleanup = cfg.system.temp_cleanup,
        max_cache_gb = cfg.system.max_cache_gb,
        binary_guard = cfg.system.binary_guard,
        log_level = cfg.system.log_level,
    )
}

/// Load and parse config.ini; create default and save if absent
pub fn load_or_create_config(config_path: &Path) -> std::io::Result<ToadConfig> {
    if !config_path.exists() {
        let default_cfg = ToadConfig::default();
        let content = serialize_ini(&default_cfg);
        fs::write(config_path, content)?;
        return Ok(default_cfg);
    }

    let mut content = String::new();
    if let Ok(mut f) = File::open(config_path) {
        let _ = f.read_to_string(&mut content);
    }

    let parsed = parse_ini(&content);
    let mut cfg = ToadConfig::default();
    let mut need_rewrite = false;

    // [general]
    if let Some(sec) = parsed.get("general") {
        if let Some(v) = sec.get("viewer") {
            cfg.general.viewer = v.clone();
        } else {
            need_rewrite = true;
        }
        if let Some(l) = sec.get("language") {
            cfg.general.language = l.clone();
        } else {
            need_rewrite = true;
        }
        if let Some(p) = sec.get("page_size") {
            if let Ok(sz) = p.parse::<u64>() {
                if sz > 0 {
                    cfg.general.page_size = sz;
                }
            }
        }
        if let Some(m) = sec.get("max_concurrent_files") {
            if let Ok(val) = m.parse::<u32>() {
                cfg.general.max_concurrent_files = val;
            }
        }
        if let Some(g) = sec.get("max_concurrent_gb") {
            if let Ok(val) = g.parse::<f64>() {
                cfg.general.max_concurrent_gb = val;
            }
        }
        if let Some(a) = sec.get("auto_restore_last_directory") {
            cfg.general.auto_restore_last_directory = a.eq_ignore_ascii_case("true");
        }
        if let Some(d) = sec.get("last_directory") {
            cfg.general.last_directory = d.clone();
        }
        if let Some(as_max) = sec.get("auto_sort_max_rows") {
            if let Ok(val) = as_max.parse::<i64>() {
                cfg.general.auto_sort_max_rows = val;
            }
        } else {
            need_rewrite = true;
        }
    } else {
        need_rewrite = true;
    }

    // [runtime]
    if let Some(sec) = parsed.get("runtime") {
        if let Some(e) = sec.get("engine") {
            cfg.runtime.engine = e.clone();
        }
        if let Some(a) = sec.get("auto_fallback") {
            cfg.runtime.auto_fallback = a.eq_ignore_ascii_case("true");
        }
    }

    // [duckdb]
    if let Some(sec) = parsed.get("duckdb") {
        if let Some(m) = sec.get("max_memory") {
            cfg.duckdb.max_memory = m.clone();
        } else {
            need_rewrite = true;
        }
        if let Some(t) = sec.get("threads") {
            if let Ok(num) = t.parse::<u32>() {
                cfg.duckdb.threads = num;
            } else {
                need_rewrite = true;
            }
        }
        if let Some(bg) = sec.get("background_threads") {
            cfg.duckdb.background_threads = bg.clone();
        }
        if let Some(cp) = sec.get("csv_parallel") {
            let norm = cp.trim().to_ascii_lowercase();
            if matches!(norm.as_str(), "auto" | "true" | "false") {
                cfg.duckdb.csv_parallel = norm;
            } else {
                need_rewrite = true;
            }
        } else {
            need_rewrite = true;
        }
        if let Some(r) = sec.get("add_raw_event") {
            cfg.duckdb.add_raw_event = r.eq_ignore_ascii_case("true");
        }
    } else {
        need_rewrite = true;
    }

    // [parquet]
    if let Some(sec) = parsed.get("parquet") {
        if let Some(c) = sec.get("compression") {
            cfg.parquet.compression = c.clone();
        }
        if let Some(r) = sec.get("row_group_size") {
            if let Ok(val) = r.parse::<u64>() {
                cfg.parquet.row_group_size = val;
            }
        }
    }

    // [system]
    if let Some(sec) = parsed.get("system") {
        if let Some(t) = sec.get("temp_cleanup") {
            cfg.system.temp_cleanup = t.eq_ignore_ascii_case("true");
        }
        if let Some(m) = sec.get("max_cache_gb") {
            if let Ok(val) = m.parse::<f64>() {
                if val > 0.0 && val.is_finite() {
                    cfg.system.max_cache_gb = val;
                } else {
                    tracing::warn!(
                        "Invalid [system].max_cache_gb '{}'; falling back to default 10.0",
                        m
                    );
                    need_rewrite = true;
                }
            } else {
                tracing::warn!(
                    "Unparseable [system].max_cache_gb '{}'; falling back to default 10.0",
                    m
                );
                need_rewrite = true;
            }
        } else {
            need_rewrite = true;
        }
        if let Some(b) = sec.get("binary_guard") {
            cfg.system.binary_guard = b.eq_ignore_ascii_case("true");
        }
        if let Some(lvl) = sec.get("log_level") {
            cfg.system.log_level = lvl.clone();
        }
    } else {
        need_rewrite = true;
    }

    if need_rewrite {
        let _ = save_config(config_path, &cfg);
    }

    Ok(cfg)
}

/// Save ToadConfig to config.ini
pub fn save_config(config_path: &Path, config: &ToadConfig) -> std::io::Result<()> {
    let content = serialize_ini(config);
    let mut file = File::create(config_path)?;
    file.write_all(content.as_bytes())?;
    file.flush()?;
    Ok(())
}

/// Clean up dangling temporary parquet and cache files in `temp/` on startup or shutdown.
/// Strictly preserves `toad_ledger.parquet` and `*_ledger.parquet`.
pub fn clean_temp_dir(temp_dir: &Path) -> std::io::Result<usize> {
    if !temp_dir.exists() {
        return Ok(0);
    }
    let mut cleaned = 0;
    if let Ok(entries) = fs::read_dir(temp_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_lowercase();

            // Strictly preserve the state ledger
            if file_name == "toad_ledger.parquet"
                || file_name.ends_with("_ledger.parquet")
                || file_name.ends_with(".lock")
            {
                continue;
            }

            // Retry up to 3 times to handle potential Windows EBUSY / sharing locks
            for attempt in 0..3 {
                let res = if path.is_dir() {
                    fs::remove_dir_all(&path)
                } else {
                    fs::remove_file(&path)
                };
                if res.is_ok() {
                    cleaned += 1;
                    break;
                }
                if attempt < 2 {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
            }
        }
    }
    Ok(cleaned)
}

fn collect_cached_parquet_entries(
    dir: &Path,
    out: &mut Vec<(PathBuf, u64, SystemTime)>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let Ok(meta) = entry.metadata() else {
            continue;
        };

        if meta.is_dir() {
            if file_name.starts_with(".trash")
                || file_name == "duckdb_spill"
                || file_name == "duckdb_worker_spill"
            {
                continue;
            }
            collect_cached_parquet_entries(&path, out);
        } else if meta.is_file() {
            if file_name.starts_with("toad_ledger.parquet")
                || file_name.ends_with("_ledger.parquet")
                || file_name.ends_with(".lock")
                || file_name.starts_with(".trash")
                || file_name.starts_with(".corrupt")
            {
                continue;
            }
            let is_parquet = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("parquet"))
                .unwrap_or(false);
            if !is_parquet {
                continue;
            }
            let size = meta.len();
            let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
            out.push((path, size, mtime));
        }
    }
}

/// Enforce an LRU disk cache cap across cached `.parquet` files inside `temp_dir`.
/// Evicts the oldest modified `.parquet` files until total cached size is `<= max_cache_gb`.
/// Strictly preserves `toad_ledger.parquet*`, `*_ledger.parquet`, and `.lock` files.
pub fn enforce_cache_lru_cap(temp_dir: &Path, max_cache_gb: f64) -> std::io::Result<usize> {
    if !temp_dir.exists() || !max_cache_gb.is_finite() || max_cache_gb <= 0.0 {
        return Ok(0);
    }

    let cap_bytes = (max_cache_gb * 1024.0 * 1024.0 * 1024.0) as u64;
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    collect_cached_parquet_entries(temp_dir, &mut entries);

    let mut total_bytes: u64 = entries.iter().map(|(_, sz, _)| *sz).sum();
    if total_bytes <= cap_bytes {
        return Ok(0);
    }

    // Oldest modified first; deterministic path tiebreaker
    entries.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));

    let mut evicted = 0usize;
    for (path, size, _) in entries {
        if total_bytes <= cap_bytes {
            break;
        }
        match fs::remove_file(&path) {
            Ok(()) => {
                total_bytes = total_bytes.saturating_sub(size);
                evicted += 1;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                total_bytes = total_bytes.saturating_sub(size);
            }
            Err(_) => {}
        }
    }

    Ok(evicted)
}

/// Remove temporary DuckDB spill directories (`duckdb_spill`, `duckdb_worker_spill`)
/// and stray `*.duckdb.tmp` / `*.duckdb.wal` files inside `temp_dir`.
pub fn cleanup_spill_artifacts(temp_dir: &Path) -> std::io::Result<usize> {
    if !temp_dir.exists() {
        return Ok(0);
    }
    let mut cleaned = 0usize;

    for spill_dir_name in ["duckdb_spill", "duckdb_worker_spill"] {
        let spill_dir = temp_dir.join(spill_dir_name);
        if spill_dir.exists() && fs::remove_dir_all(&spill_dir).is_ok() {
            cleaned += 1;
        }
    }

    if let Ok(entries) = fs::read_dir(temp_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let lower = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if lower.ends_with(".duckdb.tmp") || lower.ends_with(".duckdb.wal") {
                if fs::remove_file(&path).is_ok() {
                    cleaned += 1;
                }
            }
        }
    }

    Ok(cleaned)
}

/// Ensure portable environment and load config
pub fn ensure_portable_environment(
    base_dir: Option<&Path>,
) -> std::io::Result<(PortablePaths, ToadConfig)> {
    let paths = resolve_portable_dir(base_dir)?;
    let config = load_or_create_config(&paths.config_path)?;

    // Clean temp dir if policy is enabled
    if config.system.temp_cleanup {
        let _ = clean_temp_dir(&paths.temp_dir);
    }

    Ok((paths, config))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_suffix_generation() {
        let s1 = generate_portable_suffix();
        assert_eq!(s1.len(), 5);
        assert!(s1.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn test_ini_parse_and_serialize() {
        let mut cfg = ToadConfig::default();
        cfg.general.page_size = 5000;
        cfg.duckdb.threads = 8;
        cfg.duckdb.max_memory = "4GB".to_string();

        let ini_text = serialize_ini(&cfg);
        let parsed = parse_ini(&ini_text);

        assert_eq!(parsed["general"]["page_size"], "5000");
        assert_eq!(parsed["duckdb"]["threads"], "8");
        assert_eq!(parsed["duckdb"]["max_memory"], "4GB");
    }

    #[test]
    fn test_clean_temp_preserves_ledger() {
        let temp_dir = std::env::temp_dir().join(format!("toad_test_temp_{}", generate_portable_suffix()));
        fs::create_dir_all(&temp_dir).unwrap();

        let junk_file = temp_dir.join("test_cache_123.parquet");
        let ledger_file = temp_dir.join("toad_ledger.parquet");
        let another_file = temp_dir.join("scratch.tmp");

        fs::write(&junk_file, b"junk").unwrap();
        fs::write(&ledger_file, b"ledger").unwrap();
        fs::write(&another_file, b"tmp").unwrap();

        let cleaned = clean_temp_dir(&temp_dir).unwrap();
        assert_eq!(cleaned, 2);

        assert!(!junk_file.exists());
        assert!(!another_file.exists());
        assert!(ledger_file.exists());

        let _ = fs::remove_file(ledger_file);
        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_system_config_defaults_and_max_cache_gb_validation() {
        let cfg = ToadSystemConfig::default();
        assert!(!cfg.temp_cleanup, "temp_cleanup must default to false");
        assert_eq!(cfg.max_cache_gb, 10.0);

        let dir = std::env::temp_dir().join(format!("pulex_cfg_cache_{}", generate_portable_suffix()));
        fs::create_dir_all(&dir).unwrap();
        let cfg_path = dir.join("config.ini");

        // Valid custom max_cache_gb persists
        let mut custom = ToadConfig::default();
        custom.system.max_cache_gb = 4.5;
        save_config(&cfg_path, &custom).unwrap();
        let loaded = load_or_create_config(&cfg_path).unwrap();
        assert_eq!(loaded.system.max_cache_gb, 4.5);
        assert!(!loaded.system.temp_cleanup);

        // Invalid values (NaN, <= 0, inf) fall back to 10.0
        for bad in ["NaN", "-5.0", "0", "inf", "not_a_float"] {
            fs::write(
                &cfg_path,
                format!("[system]\ntemp_cleanup = false\nmax_cache_gb = {}\n", bad),
            )
            .unwrap();
            let healed = load_or_create_config(&cfg_path).unwrap();
            assert_eq!(
                healed.system.max_cache_gb, 10.0,
                "Invalid max_cache_gb '{}' must fallback to 10.0",
                bad
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_enforce_cache_lru_cap_evicts_oldest_and_preserves_ledger() {
        let temp_dir = std::env::temp_dir().join(format!("pulex_lru_cap_{}", generate_portable_suffix()));
        let proj_dir = temp_dir.join("proj1");
        fs::create_dir_all(&proj_dir).unwrap();

        let ledger = temp_dir.join("toad_ledger.parquet");
        let ledger_bak = temp_dir.join("toad_ledger.parquet.bak");
        let lock_file = temp_dir.join("engine.lock");
        fs::write(&ledger, vec![b'L'; 1024]).unwrap();
        fs::write(&ledger_bak, vec![b'B'; 1024]).unwrap();
        fs::write(&lock_file, vec![b'K'; 512]).unwrap();

        let p_oldest = proj_dir.join("oldest.parquet");
        let p_mid = proj_dir.join("middle.parquet");
        let p_newest = proj_dir.join("newest.parquet");

        fs::write(&p_oldest, vec![b'1'; 1000]).unwrap();
        fs::write(&p_mid, vec![b'2'; 1000]).unwrap();
        fs::write(&p_newest, vec![b'3'; 1000]).unwrap();

        let now = SystemTime::now();
        File::options()
            .write(true)
            .open(&p_oldest)
            .unwrap()
            .set_modified(now - std::time::Duration::from_secs(300))
            .unwrap();
        File::options()
            .write(true)
            .open(&p_mid)
            .unwrap()
            .set_modified(now - std::time::Duration::from_secs(150))
            .unwrap();
        File::options()
            .write(true)
            .open(&p_newest)
            .unwrap()
            .set_modified(now - std::time::Duration::from_secs(10))
            .unwrap();

        // Cap at ~1500 bytes (1500 / 1024^3 GB): total cached parquets = 3000 bytes -> must evict oldest & middle (2000 bytes), keeping newest (1000 bytes <= 1500)
        let cap_gb = 1500.0 / (1024.0 * 1024.0 * 1024.0);
        let evicted = enforce_cache_lru_cap(&temp_dir, cap_gb).unwrap();
        assert_eq!(evicted, 2);
        assert!(!p_oldest.exists(), "Oldest cached parquet must be evicted");
        assert!(!p_mid.exists(), "Second-oldest cached parquet must be evicted");
        assert!(p_newest.exists(), "Newest cached parquet must be preserved");
        assert!(ledger.exists(), "toad_ledger.parquet must never be evicted");
        assert!(ledger_bak.exists(), "toad_ledger.parquet.bak must never be evicted");
        assert!(lock_file.exists(), "lock files must never be evicted");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_cleanup_spill_artifacts_removes_spill_and_wal_only() {
        let temp_dir = std::env::temp_dir().join(format!("pulex_spill_{}", generate_portable_suffix()));
        let spill_a = temp_dir.join("duckdb_spill");
        let spill_b = temp_dir.join("duckdb_worker_spill");
        fs::create_dir_all(&spill_a).unwrap();
        fs::create_dir_all(&spill_b).unwrap();
        fs::write(spill_a.join("chunk.tmp"), b"spill").unwrap();
        fs::write(spill_b.join("worker.tmp"), b"spill").unwrap();

        let wal_file = temp_dir.join("session.duckdb.wal");
        let tmp_file = temp_dir.join("session.duckdb.tmp");
        let keep_pq = temp_dir.join("cached.parquet");
        fs::write(&wal_file, b"wal").unwrap();
        fs::write(&tmp_file, b"tmp").unwrap();
        fs::write(&keep_pq, b"keep").unwrap();

        let cleaned = cleanup_spill_artifacts(&temp_dir).unwrap();
        assert_eq!(cleaned, 4);
        assert!(!spill_a.exists());
        assert!(!spill_b.exists());
        assert!(!wal_file.exists());
        assert!(!tmp_file.exists());
        assert!(keep_pq.exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
