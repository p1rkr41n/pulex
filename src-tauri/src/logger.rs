//! logger.rs
//!
//! Structured Tracing, File Logging, and Panic Guard for Toad Desktop
//! - Configures dual-target logging (stdout + toadAppData/logs/toad.log).
//! - Custom panic hook to trap fatal crashes into structured logs.
//! - Standardized ErrorResponse DTOs for IPC error reporting.

use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tracing_subscriber::filter::{LevelFilter, Targets};
use tracing_subscriber::fmt;
use tracing_subscriber::prelude::*;

/// Standard structured error response DTO returned over Tauri IPC
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ErrorResponse {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

impl ErrorResponse {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(
        code: impl Into<String>,
        message: impl Into<String>,
        details: serde_json::Value,
    ) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: Some(details),
        }
    }

    pub fn not_implemented(feature: impl Into<String>) -> Self {
        Self::new(
            "ERR_NOT_IMPLEMENTED",
            format!("Feature not yet hooked: {}", feature.into()),
        )
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new("ERR_INVALID_ARGUMENT", message)
    }

    pub fn io_error(err: &std::io::Error) -> Self {
        Self::new("ERR_IO", err.to_string())
    }

    pub fn internal_error(message: impl Into<String>) -> Self {
        Self::new("ERR_INTERNAL", message)
    }
}

impl std::fmt::Display for ErrorResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "[{}] {}",
            self.code,
            self.message
        )
    }
}

impl std::error::Error for ErrorResponse {}

const MAX_LOG_SIZE_BYTES: u64 = 20 * 1024 * 1024; // 20 MB per file
const MAX_LOG_ROTATIONS: usize = 5; // Up to 5 rotated files (100 MB cap)

fn rotate_log_files(logs_dir: &Path, base_name: &str, max_rotations: usize) {
    let active_path = logs_dir.join(base_name);
    if max_rotations == 0 {
        let _ = fs::remove_file(&active_path);
        return;
    }

    let oldest = logs_dir.join(format!("{}.{}", base_name, max_rotations));
    let _ = fs::remove_file(&oldest);

    for idx in (1..max_rotations).rev() {
        let src = logs_dir.join(format!("{}.{}", base_name, idx));
        let dst = logs_dir.join(format!("{}.{}", base_name, idx + 1));
        if src.exists() {
            let _ = fs::rename(&src, &dst);
        }
    }

    let first_rot = logs_dir.join(format!("{}.1", base_name));
    if active_path.exists() {
        let _ = fs::rename(&active_path, &first_rot);
    }
}

fn rotate_logs_if_needed(
    logs_dir: &Path,
    base_name: &str,
    max_size_bytes: u64,
    max_rotations: usize,
) {
    let active_path = logs_dir.join(base_name);
    let needs_rotate = fs::metadata(&active_path)
        .map(|m| m.len() >= max_size_bytes)
        .unwrap_or(false);
    if !needs_rotate {
        return;
    }
    rotate_log_files(logs_dir, base_name, max_rotations);
}

/// Thread-safe runtime rotating file writer enforcing `max_size_bytes` x `max_rotations`.
pub struct RotatingFileWriter {
    logs_dir: PathBuf,
    base_name: String,
    max_size_bytes: u64,
    max_rotations: usize,
    file: Option<File>,
    current_size: u64,
}

impl RotatingFileWriter {
    pub fn new(
        logs_dir: &Path,
        base_name: &str,
        max_size_bytes: u64,
        max_rotations: usize,
    ) -> std::io::Result<Self> {
        fs::create_dir_all(logs_dir)?;
        if max_rotations > 0 {
            rotate_logs_if_needed(logs_dir, base_name, max_size_bytes, max_rotations);
        } else {
            let active_path = logs_dir.join(base_name);
            let needs_truncate = fs::metadata(&active_path)
                .map(|m| m.len() >= max_size_bytes)
                .unwrap_or(false);
            if needs_truncate {
                let _ = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(&active_path)?;
            }
        }

        let active_path = logs_dir.join(base_name);
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&active_path)?;
        let current_size = file.metadata().map(|m| m.len()).unwrap_or(0);

        Ok(Self {
            logs_dir: logs_dir.to_path_buf(),
            base_name: base_name.to_string(),
            max_size_bytes,
            max_rotations,
            file: Some(file),
            current_size,
        })
    }

    fn rotate_active(&mut self) -> std::io::Result<()> {
        // Flush and close the open file handle before renaming (Windows ERROR_SHARING_VIOLATION guard).
        if let Some(mut f) = self.file.take() {
            let _ = f.flush();
        }

        if self.max_rotations > 0 {
            rotate_log_files(&self.logs_dir, &self.base_name, self.max_rotations);
        }

        let active_path = self.logs_dir.join(&self.base_name);
        let new_file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&active_path)?;
        self.file = Some(new_file);
        self.current_size = 0;
        Ok(())
    }
}

impl Write for RotatingFileWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.current_size > 0
            && self.current_size.saturating_add(buf.len() as u64) > self.max_size_bytes
        {
            self.rotate_active()?;
        }

        let file = self
            .file
            .as_mut()
            .ok_or_else(|| std::io::Error::other("Log file handle is closed"))?;
        let n = file.write(buf)?;
        self.current_size = self.current_size.saturating_add(n as u64);
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if let Some(ref mut f) = self.file {
            f.flush()
        } else {
            Ok(())
        }
    }
}

/// Initialize structured tracing to both stdout and pulex.log (with 20MB x 5 rotation)
pub fn init_logger(logs_dir: &Path, log_level: &str) -> Result<(), Box<dyn std::error::Error>> {
    fs::create_dir_all(logs_dir)?;
    let log_file_path = logs_dir.join("pulex.log");
    let writer = RotatingFileWriter::new(
        logs_dir,
        "pulex.log",
        MAX_LOG_SIZE_BYTES,
        MAX_LOG_ROTATIONS,
    )?;

    let level_filter = match log_level.to_lowercase().as_str() {
        "trace" => LevelFilter::TRACE,
        "debug" => LevelFilter::DEBUG,
        "info" => LevelFilter::INFO,
        "warn" => LevelFilter::WARN,
        "error" => LevelFilter::ERROR,
        _ => LevelFilter::INFO,
    };

    let stdout_filter = Targets::new()
        .with_default(level_filter)
        .with_target("evtx", LevelFilter::WARN);

    let file_filter = Targets::new()
        .with_default(level_filter)
        .with_target("evtx", LevelFilter::WARN);

    let stdout_layer = fmt::layer()
        .with_ansi(true)
        .with_target(true)
        .with_filter(stdout_filter);

    let file_layer = fmt::layer()
        .with_ansi(false)
        .with_target(true)
        .with_writer(Mutex::new(writer))
        .with_filter(file_filter);

    let subscriber = tracing_subscriber::registry()
        .with(stdout_layer)
        .with(file_layer);

    // Using try_init so re-calling in tests won't panic
    let _ = subscriber.try_init();

    setup_panic_hook(logs_dir);

    tracing::info!(
        log_level = %log_level,
        log_path = %log_file_path.display(),
        "Pulex logger initialized successfully"
    );

    Ok(())
}

/// Install global panic hook to log panics into panic.log and toad.log
pub fn setup_panic_hook(logs_dir: &Path) {
    let panic_log_path = logs_dir.join("panic.log");

    std::panic::set_hook(Box::new(move |panic_info| {
        let payload = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "Unknown panic payload".to_string()
        };

        let location = panic_info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown location".to_string());

        let msg = format!(
            "FATAL PANIC: payload='{}' at {}\nBacktrace:\n{:?}",
            payload,
            location,
            std::backtrace::Backtrace::capture()
        );

        tracing::error!("{}", msg);
        eprintln!("{}", msg);

        if let Ok(mut f) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&panic_log_path)
        {
            use std::io::Write;
            let timestamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let _ = writeln!(f, "[{}] {}", timestamp, msg);
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_error_response_serialization() {
        let err = ErrorResponse::new("ERR_TEST", "Test error message");
        let json = serde_json::to_string(&err).unwrap();
        assert!(json.contains("ERR_TEST"));
        assert!(json.contains("Test error message"));
        assert!(!json.contains("details"));

        let err_with_details = ErrorResponse::with_details(
            "ERR_WITH_DETAILS",
            "Detailed error",
            serde_json::json!({ "file": "data.csv", "line": 42 }),
        );
        let json2 = serde_json::to_string(&err_with_details).unwrap();
        assert!(json2.contains("data.csv"));
    }

    #[test]
    fn test_logger_initialization() {
        let temp_logs = std::env::temp_dir().join(format!("toad_test_logs_{}", std::process::id()));
        let res = init_logger(&temp_logs, "debug");
        assert!(res.is_ok());
        let _ = fs::remove_dir_all(&temp_logs);
    }

    #[test]
    fn test_rotating_file_writer_runtime_rotation_and_cap() {
        let temp_logs = std::env::temp_dir().join(format!(
            "pulex_test_rot_runtime_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_logs);
        fs::create_dir_all(&temp_logs).unwrap();

        let mut writer = RotatingFileWriter::new(&temp_logs, "pulex.log", 256, 3).unwrap();
        let line_a = "A".repeat(150);
        let line_b = "B".repeat(150);
        let line_c = "C".repeat(150);
        let line_d = "D".repeat(150);
        let line_e = "E".repeat(150);

        writer.write_all(line_a.as_bytes()).unwrap();
        writer.write_all(line_b.as_bytes()).unwrap(); // rotates A -> .1, writes B
        writer.write_all(line_c.as_bytes()).unwrap(); // rotates B -> .1, A -> .2, writes C
        writer.write_all(line_d.as_bytes()).unwrap(); // rotates C -> .1, B -> .2, A -> .3, writes D
        writer.write_all(line_e.as_bytes()).unwrap(); // drops .3 (A), shifts .1->.2 (C), .2->.3 (B), D->.1, writes E
        writer.flush().unwrap();

        assert_eq!(fs::read_to_string(temp_logs.join("pulex.log")).unwrap(), line_e);
        assert_eq!(fs::read_to_string(temp_logs.join("pulex.log.1")).unwrap(), line_d);
        assert_eq!(fs::read_to_string(temp_logs.join("pulex.log.2")).unwrap(), line_c);
        assert_eq!(fs::read_to_string(temp_logs.join("pulex.log.3")).unwrap(), line_b);
        assert!(!temp_logs.join("pulex.log.4").exists());
        assert!(!temp_logs.join("pulex.log.0").exists());

        let _ = fs::remove_dir_all(&temp_logs);
    }

    #[test]
    fn test_rotating_file_writer_zero_rotations_never_creates_dot_zero() {
        let temp_logs = std::env::temp_dir().join(format!(
            "pulex_test_rot_zero_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_logs);
        fs::create_dir_all(&temp_logs).unwrap();

        let mut writer = RotatingFileWriter::new(&temp_logs, "pulex.log", 128, 0).unwrap();
        writer.write_all(&[b'X'; 100]).unwrap();
        writer.write_all(&[b'Y'; 100]).unwrap();
        writer.flush().unwrap();

        let active = fs::read_to_string(temp_logs.join("pulex.log")).unwrap();
        assert_eq!(active, "Y".repeat(100));
        assert!(!temp_logs.join("pulex.log.0").exists());
        assert!(!temp_logs.join("pulex.log.1").exists());

        let _ = fs::remove_dir_all(&temp_logs);
    }
}
