# Pulex v3.1.0 Release Notes

**Publisher**: `HelloKittyXamKinLung`  
**Architecture**: Windows x64 Single-File Portable (`Tauri v2` + `Rust` + `DuckDB 1.2.2` + `Apache Arrow IPC`)

---

## Highlights in v3.1.0 (from v3.0.4)

### 1. MSVC Release Toolchain & PE Binary Hardening (`build.rs`, `package_pulex.ps1`)
- **Control Flow Guard & Exploit Mitigations**: Built with the MSVC release toolchain (`stable-x86_64-pc-windows-msvc`) emitting a valid `IMAGE_LOAD_CONFIG_DIRECTORY64` with Control Flow Guard (`/GUARD:CF`), `/DYNAMICBASE` (ASLR), `/HIGHENTROPYVA`, and `/NXCOMPAT`.
- **Delay-Loaded Runtime Imports**: Delay-loads `comctl32.dll` and `duckdb.dll` in the MSVC PE `delay_import_directory` (`/DELAYLOAD` + `delayimp`) so integrity checks run before library binding, while `WebView2Loader` is statically linked on MSVC via `WebView2LoaderStatic` (and delay-loaded on GNU toolchains).
- **Dynamic PE Metadata & Manifest**: Embeds `CARGO_PKG_VERSION`-driven `VS_FIXEDFILEINFO`, `StringTable` (`HelloKittyXamKinLung` / `Pulex Data Analyzer` / `3.1.0`), application icon, and Per-Monitor V2 DPI-aware `RT_MANIFEST`.

### 2. 100% Portable `window-state.json` Isolation & SHA-256 Runtime DLL Verification
- **Zero-`%APPDATA%` Window Persistence (`window_state.rs`, `lib.rs`)**: Removes `tauri-plugin-window-state` and stores per-window bounds and maximized state strictly inside `<portable_dir>/window-state.json` using mutex-guarded atomic `.tmp.<pid>` + `sync_all` + rename writes and multi-monitor bounds clamping.
- **Streaming SHA-256 DLL Integrity (`runtime_dlls.rs`, `build.rs`)**: Embeds build-time SHA-256 digests (`DUCKDB_DLL_SHA256`, `WEBVIEW2_DLL_SHA256`) and verifies both file length and streaming SHA-256 on disk before loading `duckdb.dll` and `WebView2Loader.dll`, atomically replacing tampered DLLs from embedded gzip payloads.

### 3. Runtime 100 MB Log Rotation, Atomic `derived_views.json` & SQL/Export Watchdogs
- **Live Runtime Log Rotation (`logger.rs`)**: Replaces the static file handle with `RotatingFileWriter`, enforcing `20 MB x 5` (`100 MB` total cap) dynamically during runtime and initializing startup logs after logger setup.
- **Atomic Project-Scoped Derived Views (`state.rs`, `view_builder.rs`, `query.rs`, `workspace.rs`)**: Adds `project_id` tracking to `DerivedViewSpec`, persists `derived_views.json` atomically via `.tmp.<pid>` + `sync_all` + rename, and prunes project-scoped (and chained dependent) derived views on project deletion or delete-all.
- **DuckDB SQL & Export Watchdogs (`duckdb_pool.rs`, `query.rs`, `system.rs`)**: Adds `eval_ui_conn_cancellable` with `WatchdogAbortGuard` (`duckdb_interrupt`), enforcing `30s` (`30,000 ms`) default timeouts on `run_sql` / `run_sql_arrow` and `600s` (`600,000 ms`) on `export_file` with automatic partial export file cleanup on timeout or cancellation.

### 4. Ingestion, Multi-Window CLI & TUI Keyboard Ergonomics
- **Multi-Window CLI `cwd` Resolution (`main.tsx`)**: Resolves relative file paths passed via `toad:single-instance-open` against `payload.cwd`.
- **`.txt` Folder Discovery (`parquet_ledger.rs`)**: Includes `.txt` datasets during `add_folder_to_project` directory scans.
- **Multi-Member `.gz` Dirty Log Ingestion (`dirty_log.rs`)**: Supports `.gz` extensions and gzip magic headers (`1F 8B 08`) via `flate2::read::MultiGzDecoder` and DuckDB `compression = 'gzip'` (`parallel = false`).
- **Unified 3-Group Semantic TUI Navigation & Theme**: Organizes TUI keyboard navigation and theme tokens cleanly across the three semantic groups.

---

## Release Artifacts & Verification

Canonical release deliverables:
- `Pulex-3.1.0-x64-portable.exe` (standalone Windows x64 portable executable)
- `Pulex-3.1.0-x64-portable.zip` (clean `.zip` archive containing `Pulex-3.1.0-x64-portable.exe`)
- `SHA256SUMS.txt` (cryptographic SHA-256 checksums)
- `HelloKittyXamKinLung.Pulex.yaml` (Windows Package Manager `winget` singleton manifest)

### SHA-256 Verification
Verify the downloaded file against `SHA256SUMS.txt` in PowerShell:
```powershell
Get-Content .\SHA256SUMS.txt
Get-FileHash .\Pulex-3.1.0-x64-portable.exe -Algorithm SHA256
Get-FileHash .\Pulex-3.1.0-x64-portable.zip -Algorithm SHA256
```

### Windows SmartScreen Guidance
Because this indie release is distributed without a commercial EV code-signing certificate:
1. **Recommended**: Download `Pulex-3.1.0-x64-portable.zip` and extract `Pulex-3.1.0-x64-portable.exe`.
2. **SmartScreen prompt**: Click **More info** -> **Run anyway**.
3. **Unblock via PowerShell**:
   ```powershell
   Unblock-File .\Pulex-3.1.0-x64-portable.exe
   ```
