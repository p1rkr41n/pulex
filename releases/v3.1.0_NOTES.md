# Pulex v3.1.0 Release Notes

**Publisher**: `HelloKittyXamKinLung`  
**Architecture**: Windows x64 Single-File Portable (`Tauri v2` + `Rust` + `DuckDB 1.2.2` + `Apache Arrow IPC`)

---

## Highlights in v3.1.0 (from v3.0.4)

### 1. Apple HIG Redesign & Multi-Tab Workspace
- **Inset-Grouped HIG Surfaces & Semantic Contrast**: Refreshed sidebar rails, Safari-style pill tabs, Spotlight-style Command Palette, inset-grouped panels, `3`-state sorting, column autofit, and WCAG 2.2 AAA Light/Dark contrast tokens (`--hig-*` + `--pulex-*`).
- **Multi-Tab Workspace & Quick Start Guide**: Independent tab workspaces sharing the single-file DuckDB pool cleanly, paired with a quick-start guide and 1-click sample workflows.
- **WebView2-Safe Column Reorder**: Replaced HTML5 drag-and-drop in `ColumnSelector` with pointer/mouse drag reordering, visual insertion markers, floating drag ghost, and `Escape` mid-drag cancellation.

### 2. ArcSight ESM x iOS HIG Filter Editor & Saved Query Blocks
- **Single-Click Inline Hybrid Condition Tree**: Compact `24px` scannable plain-text leaves (`green dot` + bold field + operator + tabular value) expand into a unified inline predicate strip on single click and collapse cleanly on `Done` / `Escape`.
- **Full-Stack Boolean `NOT` Operator & Summary View**: Extended `reltab` and the Rust `QueryExpCompiler` with `AND` (`&`), `OR` (`||`), and `NOT` (`!`) groups, collapsible branches, right-click node context menus, `MatchesFilter(...)` block pills, and an ArcSight `Summary` tab with one-click copy.
- **Reusable Saved Query Blocks & WebView2-Safe Drag-and-Drop**: Built the left Saved Query Blocks sidebar (`+ Add`, `Apply`, JSON import/export, schema compatibility badges) and upgraded filter rule, group, and block drag-and-drop to WebView2-safe mouse pointer tracking with zero-shift insertion lines, auto-scroll, and `Escape`/`blur` cancellation.

### 3. Native Rust Core Offload & Parsing Hardening
- **Stage 3 & Group B Rust Pipelines**: Offloaded histograms, query planning, derived view construction, filtered pagination, `.jsonl.gz` streaming, `.txt` folder discovery, and forensic decoders to Rust.
- **JSON & Malformed-Row Resilience**: Hardened malformed JSON error surfacing and nested JSON extraction paths inside both the ingest engine and filter editor.

### 4. MSVC PE Hardening, Portable Isolation & Watchdogs
- **Control Flow Guard & Exploit Mitigations (`build.rs`, `package_pulex.ps1`)**: Built with the MSVC release toolchain (`stable-x86_64-pc-windows-msvc`, `lto = true`, `codegen-units = 1`) emitting Control Flow Guard (`/GUARD:CF`), `/DYNAMICBASE` (ASLR), `/HIGHENTROPYVA`, `/NXCOMPAT`, and delay-loaded `duckdb.dll` verified by streaming SHA-256 checks before loading.
- **Zero-`%APPDATA%` Isolation & Watchdogs**: Stores `window-state.json` and `derived_views.json` atomically next to the executable, rotates runtime logs at `20 MB x 5` (`100 MB` cap), and enforces DuckDB SQL (`30s`) and export (`600s`) watchdogs with partial file cleanup.

---

## Release Artifacts & SHA-256 Verification

| File | Description | SHA-256 |
| :--- | :--- | :--- |
| `Pulex-3.1.0-x64-portable.exe` | Standalone Windows x64 portable executable (`36.91 MB`) | `78b573ce7685f1a29b83693f995e8e1a9accec5edbe9f91018d8a37de1c2998e` |
| `Pulex-3.1.0-x64-portable.zip` | Recommended compressed archive containing the `.exe` (`18.82 MB`) | `965657a78503b7348b452ae1355080b8fa7ba5866fd3e57370d907879ca601da` |
| `SHA256SUMS.txt` | Cryptographic SHA-256 checksums for all binaries | - |
| `HelloKittyXamKinLung.Pulex.yaml` | Windows Package Manager (`winget` v1.6.0) manifest | - |

Verify integrity in PowerShell:
```powershell
Get-Content .\SHA256SUMS.txt
Get-FileHash .\Pulex-3.1.0-x64-portable.exe, .\Pulex-3.1.0-x64-portable.zip -Algorithm SHA256
```

### Windows SmartScreen Guidance
Because this indie release is published at zero cost without a commercial EV code-signing certificate:
1. **Recommended**: Download `Pulex-3.1.0-x64-portable.zip` (avoids raw `.exe` Edge download friction) and extract `Pulex-3.1.0-x64-portable.exe`.
2. **SmartScreen prompt**: Click **More info** -> **Run anyway**.
3. **Unblock via PowerShell**:
   ```powershell
   Unblock-File .\Pulex-3.1.0-x64-portable.exe
   ```
