//! Pulex Desktop Tauri v2 Core Engine
//!
//! Features:
//! - Portable directory resolution (`pulexAppData_[5chars]`) & `config.ini` management
//! - AppState concurrency, Derived View registry, & panic guard
//! - Native OS plugins (single instance, dialog, opener, clipboard, fs) & portable window state
//! - In-app Settings menu & keyboard shortcut architecture (no native menubar)
//! - Command dispatcher & aliases router

pub mod commands;
pub mod engine;
pub mod ingest;
pub mod ledger;
pub mod logger;
pub mod portable;
pub mod runtime_dlls;
pub mod state;
pub mod window_state;

#[cfg_attr(test, allow(unused_imports))]
use tauri::{Emitter, Manager};

#[cfg(not(test))]
pub fn build_app() -> Result<tauri::Builder<tauri::Wry>, Box<dyn std::error::Error>> {
    let (paths, mut config) = portable::ensure_portable_environment(None)?;
    // Extract embedded duckdb.dll & WebView2Loader.dll into pulexAppData_<id>/bin/ and register
    // DLL search path BEFORE touching DuckDB (AppState::new) or WebView2 (tauri::Builder).
    runtime_dlls::ensure_runtime_dlls_loaded(&paths.app_data_dir)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    // Pin WebView2 user data inside the canonical portable pulexAppData_<5chars> folder
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        let wv2_dir = paths.app_data_dir.join("WebView2");
        let _ = std::fs::create_dir_all(&wv2_dir);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &wv2_dir);
    }
    if let Ok(env_lvl) = std::env::var("PULEX_LOG_LEVEL")
        .or_else(|_| std::env::var("TOAD_LOG_LEVEL"))
        .or_else(|_| std::env::var("RUST_LOG"))
    {
        if !env_lvl.trim().is_empty() {
            config.system.log_level = env_lvl.trim().to_string();
        }
    }
    let _ = logger::init_logger(&paths.logs_dir, &config.system.log_level);
    tracing::info!(
        "Starting Pulex Desktop v{} Core Runtime...",
        env!("CARGO_PKG_VERSION")
    );
    let app_state = state::AppState::new(paths.app_data_dir, config);

    let builder = tauri::Builder::default()
        // MANDATORY: Single instance MUST be the first plugin registered!
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            tracing::info!(
                args = ?args,
                cwd = ?cwd,
                "Single instance triggered; focusing existing window and forwarding args"
            );
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.emit(
                    "toad:single-instance-open",
                    serde_json::json!({
                        "args": args,
                        "cwd": cwd,
                    }),
                );
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        .manage(app_state)
        .setup(|app| {
            let portable_dir = app.state::<state::AppState>().portable_dir.clone();
            if let Some(win) = app.get_webview_window("main") {
                window_state::restore_window_state(&win, &portable_dir);
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let st = handle.state::<state::AppState>();
                st.attach_app_handle(handle.clone()).await;
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                let label = window.label();
                if label == "main" || label.starts_with("pulex_") {
                    let app_handle = window.app_handle();
                    if let Some(win) = app_handle.get_webview_window(label) {
                        let st = app_handle.state::<state::AppState>();
                        window_state::capture_and_save_window_state(&win, &st.portable_dir);
                    }
                }
            }
        })
        .invoke_handler(commands::dispatch_invoke());

    Ok(builder)
}

/// Main application entry point invoked from main.rs
#[cfg(not(test))]
pub fn run() {
    match build_app() {
        Ok(builder) => {
            let app = builder
                .build(tauri::generate_context!())
                .expect("Failed to build Pulex Tauri v2 application");
            app.run(|app_handle, event| match event {
                tauri::RunEvent::ExitRequested { .. } => {
                    let app_state = app_handle.state::<state::AppState>();
                    window_state::persist_all_open_windows(app_handle, &app_state.portable_dir);
                }
                tauri::RunEvent::Exit => {
                    let app_state = app_handle.state::<state::AppState>();
                    // Cancel active_export_tokens, wait for handle release, and collect export dirs
                    let export_dirs = app_state.sweep_active_exports_on_exit();
                    window_state::persist_all_open_windows(app_handle, &app_state.portable_dir);
                    let temp_dir = app_state.portable_dir.join("temp");
                    let _ = commands::system::cleanup_stray_export_tmp_files(&temp_dir);
                    for dir in export_dirs {
                        let _ = commands::system::cleanup_stray_export_tmp_files_in_dir(&dir);
                    }
                    let _ = portable::cleanup_spill_artifacts(&temp_dir);
                    let cfg = app_state.config.blocking_read().clone();
                    let _ = portable::enforce_cache_lru_cap(&temp_dir, cfg.system.max_cache_gb);
                    if cfg.system.temp_cleanup {
                        let _ = portable::clean_temp_dir(&temp_dir);
                    }
                }
                _ => {}
            });
        }
        Err(e) => {
            eprintln!("Fatal error during Pulex initialization: {}", e);
            tracing::error!("Fatal error during Pulex initialization: {}", e);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_portable_paths_and_config() {
        let temp_dir = std::env::temp_dir().join("pulex_test_lib_init");
        let (paths, config) = portable::ensure_portable_environment(Some(&temp_dir)).unwrap();

        assert!(paths.app_data_dir.exists());
        assert!(paths.temp_dir.exists());
        assert!(paths.logs_dir.exists());
        assert!(paths.config_path.exists());
        assert_eq!(config.general.viewer, "pulex");

        let _ = std::fs::remove_dir_all(&paths.app_data_dir);
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
