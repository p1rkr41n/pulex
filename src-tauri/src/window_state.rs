//! window_state.rs
//!
//! Pure-Rust portable window state manager for Pulex Desktop.
//! Stores per-window geometry and maximized state strictly inside
//! `<portable_dir>/window-state.json` using atomic temp-file writes,
//! multi-monitor bounds validation, and a process-wide mutex guard.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use tauri::{Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

const WINDOW_STATE_FILENAME: &str = "window-state.json";
const MIN_WINDOW_WIDTH: u32 = 320;
const MIN_WINDOW_HEIGHT: u32 = 240;

static WINDOW_STATE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowStateEntry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

pub type WindowStateMap = HashMap<String, WindowStateEntry>;

/// Load saved window states from `<portable_dir>/window-state.json`.
/// Returns an empty map if the file is missing or contains invalid JSON.
pub fn load_window_states(portable_dir: &Path) -> WindowStateMap {
    let path = portable_dir.join(WINDOW_STATE_FILENAME);
    if !path.is_file() {
        return HashMap::new();
    }
    match fs::read_to_string(&path) {
        Ok(contents) => match serde_json::from_str::<WindowStateMap>(&contents) {
            Ok(map) => map,
            Err(e) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %e,
                    "Corrupted window-state.json; falling back to default window layout"
                );
                HashMap::new()
            }
        },
        Err(e) => {
            tracing::warn!(
                path = %path.display(),
                error = %e,
                "Failed to read window-state.json; falling back to default window layout"
            );
            HashMap::new()
        }
    }
}

/// Atomically persist window states to `<portable_dir>/window-state.json`
/// via a PID-scoped temporary file, `sync_all()`, and rename.
pub fn save_window_states(portable_dir: &Path, states: &WindowStateMap) -> std::io::Result<()> {
    fs::create_dir_all(portable_dir)?;
    let target_path = portable_dir.join(WINDOW_STATE_FILENAME);
    let tmp_path = portable_dir.join(format!(
        "{}.tmp.{}",
        WINDOW_STATE_FILENAME,
        std::process::id()
    ));

    let serialized = serde_json::to_string_pretty(states)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(serialized.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    if let Err(e) = fs::rename(&tmp_path, &target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    Ok(())
}

/// Validate and clamp a saved window entry against the currently available monitors
/// `(x, y, width, height)`.
pub fn clamp_entry_to_monitors(
    entry: &WindowStateEntry,
    monitors: &[(i32, i32, u32, u32)],
) -> WindowStateEntry {
    let width = entry.width.max(MIN_WINDOW_WIDTH);
    let height = entry.height.max(MIN_WINDOW_HEIGHT);

    if monitors.is_empty() {
        return WindowStateEntry {
            x: entry.x,
            y: entry.y,
            width,
            height,
            maximized: entry.maximized,
        };
    }

    let win_left = entry.x as i64;
    let win_top = entry.y as i64;
    let win_right = win_left + width as i64;
    let win_bottom = win_top + height as i64;

    for &(mx, my, mw, mh) in monitors {
        if mw == 0 || mh == 0 {
            continue;
        }
        let mon_left = mx as i64;
        let mon_top = my as i64;
        let mon_right = mon_left + mw as i64;
        let mon_bottom = mon_top + mh as i64;

        let overlap_w = (win_right.min(mon_right) - win_left.max(mon_left)).max(0);
        let overlap_h = (win_bottom.min(mon_bottom) - win_top.max(mon_top)).max(0);

        if overlap_w >= 100
            && overlap_h >= 50
            && entry.y >= my - 16
            && entry.y < my + mh as i32 - 32
        {
            return WindowStateEntry {
                x: entry.x,
                y: entry.y,
                width,
                height,
                maximized: entry.maximized,
            };
        }
    }

    let (mx, my, mw, mh) = monitors[0];
    let clamped_w = if mw > 0 { width.min(mw) } else { width };
    let clamped_h = if mh > 0 { height.min(mh) } else { height };
    let max_x = (mx as i64 + mw as i64 - clamped_w as i64).max(mx as i64) as i32;
    let max_y = (my as i64 + mh as i64 - clamped_h as i64).max(my as i64) as i32;

    WindowStateEntry {
        x: entry.x.clamp(mx, max_x),
        y: entry.y.clamp(my, max_y),
        width: clamped_w,
        height: clamped_h,
        maximized: entry.maximized,
    }
}

/// Restore position, size, and maximized state for a Tauri window if present in
/// `<portable_dir>/window-state.json`.
pub fn restore_window_state<R: Runtime>(window: &WebviewWindow<R>, portable_dir: &Path) {
    let states = load_window_states(portable_dir);
    let Some(entry) = states.get(window.label()) else {
        return;
    };

    let monitors: Vec<(i32, i32, u32, u32)> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            (pos.x, pos.y, size.width, size.height)
        })
        .collect();

    let clamped = clamp_entry_to_monitors(entry, &monitors);

    if let Err(e) = window.set_position(PhysicalPosition::new(clamped.x, clamped.y)) {
        tracing::warn!(label = window.label(), error = %e, "Failed to restore window position");
    }
    if let Err(e) = window.set_size(PhysicalSize::new(clamped.width, clamped.height)) {
        tracing::warn!(label = window.label(), error = %e, "Failed to restore window size");
    }
    if clamped.maximized {
        if let Err(e) = window.maximize() {
            tracing::warn!(label = window.label(), error = %e, "Failed to restore maximized state");
        }
    }
}

/// Capture current geometry for a Tauri window and persist it atomically under
/// the process-wide window state mutex.
pub fn capture_and_save_window_state<R: Runtime>(window: &WebviewWindow<R>, portable_dir: &Path) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }

    let Ok(pos) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.inner_size() else {
        return;
    };
    if size.width == 0 || size.height == 0 {
        return;
    }

    let is_maximized = window.is_maximized().unwrap_or(false);
    let label = window.label().to_string();

    let _guard = WINDOW_STATE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let mut states = load_window_states(portable_dir);
    let updated = if is_maximized {
        if let Some(prev) = states.get(&label) {
            WindowStateEntry {
                x: prev.x,
                y: prev.y,
                width: prev.width,
                height: prev.height,
                maximized: true,
            }
        } else {
            WindowStateEntry {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: true,
            }
        }
    } else {
        WindowStateEntry {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        }
    };

    states.insert(label, updated);
    if let Err(e) = save_window_states(portable_dir, &states) {
        tracing::warn!(error = %e, "Failed to save portable window state");
    }
}

/// Persist state for all open primary (`main`) and secondary (`pulex_*`) windows.
pub fn persist_all_open_windows<R: Runtime>(app_handle: &tauri::AppHandle<R>, portable_dir: &Path) {
    for (label, win) in app_handle.webview_windows() {
        if label == "main" || label.starts_with("pulex_") {
            capture_and_save_window_state(&win, portable_dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_test_dir(suffix: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pulex_window_state_test_{}_{}",
            suffix,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_atomic_save_and_load_round_trip() {
        let dir = temp_test_dir("roundtrip");
        let mut states = WindowStateMap::new();
        states.insert(
            "main".to_string(),
            WindowStateEntry {
                x: 120,
                y: 80,
                width: 1280,
                height: 980,
                maximized: false,
            },
        );
        states.insert(
            "pulex_sec1".to_string(),
            WindowStateEntry {
                x: 2000,
                y: 100,
                width: 1400,
                height: 900,
                maximized: true,
            },
        );

        save_window_states(&dir, &states).unwrap();
        assert!(dir.join(WINDOW_STATE_FILENAME).is_file());

        // Ensure no leftover temporary files remain after atomic rename
        for entry in fs::read_dir(&dir).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().to_string();
            assert!(!name.contains(".tmp."), "Leftover temp file found: {}", name);
        }

        let loaded = load_window_states(&dir);
        assert_eq!(loaded, states);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_corrupted_json_fallback_returns_empty() {
        let dir = temp_test_dir("corrupt");
        fs::write(dir.join(WINDOW_STATE_FILENAME), "{ not valid json :::").unwrap();

        let loaded = load_window_states(&dir);
        assert!(loaded.is_empty());

        let missing_dir = temp_test_dir("missing");
        assert!(load_window_states(&missing_dir).is_empty());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&missing_dir);
    }

    #[test]
    fn test_empty_monitors_guard_clamps_min_size_without_panicking() {
        let tiny = WindowStateEntry {
            x: -50,
            y: 40,
            width: 100,
            height: 80,
            maximized: true,
        };
        let clamped = clamp_entry_to_monitors(&tiny, &[]);
        assert_eq!(
            clamped,
            WindowStateEntry {
                x: -50,
                y: 40,
                width: 320,
                height: 240,
                maximized: true,
            }
        );
    }

    #[test]
    fn test_offscreen_negative_and_positive_clamping() {
        let monitors = [(0, 0, 1920, 1080)];

        // Negative off-screen sentinel (e.g., minimized Win32 coordinates)
        let neg = WindowStateEntry {
            x: -32000,
            y: -32000,
            width: 1280,
            height: 980,
            maximized: false,
        };
        assert_eq!(
            clamp_entry_to_monitors(&neg, &monitors),
            WindowStateEntry {
                x: 0,
                y: 0,
                width: 1280,
                height: 980,
                maximized: false,
            }
        );

        // Positive off-screen overflow (e.g., disconnected secondary monitor)
        let pos = WindowStateEntry {
            x: 5000,
            y: 3000,
            width: 1280,
            height: 980,
            maximized: false,
        };
        assert_eq!(
            clamp_entry_to_monitors(&pos, &monitors),
            WindowStateEntry {
                x: 1920 - 1280,
                y: 1080 - 980,
                width: 1280,
                height: 980,
                maximized: false,
            }
        );
    }

    #[test]
    fn test_oversized_window_clamped_to_primary_monitor() {
        let monitors = [(100, 50, 1920, 1080)];
        let oversized = WindowStateEntry {
            x: 50,
            y: 10,
            width: 4000,
            height: 3000,
            maximized: false,
        };
        let clamped = clamp_entry_to_monitors(&oversized, &monitors);
        assert_eq!(
            clamped,
            WindowStateEntry {
                x: 100,
                y: 50,
                width: 1920,
                height: 1080,
                maximized: false,
            }
        );
    }

    #[test]
    fn test_valid_secondary_monitor_position_preserved() {
        let monitors = [(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        let secondary = WindowStateEntry {
            x: 2100,
            y: 120,
            width: 1280,
            height: 980,
            maximized: false,
        };
        let clamped = clamp_entry_to_monitors(&secondary, &monitors);
        assert_eq!(clamped, secondary);
    }
}
