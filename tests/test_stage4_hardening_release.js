/**
 * test_stage4_hardening_release.js
 *
 * Black-Box Acceptance & Regression Suite for Pulex v3.1.0 Stage 4 Hardening & Release:
 * 1. Manifest & Version Consistency (3.1.0 across Cargo.toml, package.json, tauri.conf.json,
 *    package_pulex.ps1, AboutDialog.tsx, appCommands.ts; removal of tauri-plugin-window-state).
 * 2. build.rs & package_pulex.ps1 Contracts (MSVC /GUARD:CF, ASLR/NX, /DELAYLOAD, .res sentinel vs GNU,
 *    dynamic CARGO_PKG_VERSION, SHA-256 embedded_dll_meta.rs, toolchain & footprint gates).
 * 3. Portable window-state.json Isolation, SHA-256 Runtime DLL Verification & lib.rs Lifecycle Ordering.
 * 4. Runtime 100 MB Log Rotation (logger.rs), Atomic Project-Scoped derived_views.json,
 *    and DuckDB SQL / Export Watchdog Timeouts & Partial Cleanup.
 * 5. Multi-Window cwd Resolution (functional tests on src/main.tsx resolveSingleInstanceArgs),
 *    .txt Folder Scan, Multi-Member .gz Dirty Log Support, and Clippy/Dead-Code Fixes.
 * 6. Release Notes (releases/RELEASE_NOTES.md) & Strict English-Only Hygiene.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const WORKSPACE_ROOT = path.resolve(__dirname, "..");

const ALIAS_MAP = {
  reltab: path.resolve(WORKSPACE_ROOT, "packages/reltab/dist/reltab.js"),
  aggtree: path.resolve(WORKSPACE_ROOT, "packages/aggtree/dist/aggtree.js"),
  "host-bridge": path.resolve(WORKSPACE_ROOT, "packages/host-bridge/src/index.ts"),
};

const origResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (Object.prototype.hasOwnProperty.call(ALIAS_MAP, request)) {
    return ALIAS_MAP[request];
  }
  return origResolveFilename.call(this, request, parent, isMain, options);
};

const ts = require(path.resolve(WORKSPACE_ROOT, "node_modules/typescript"));
const compileTs = (module, filename) => {
  const content = fs.readFileSync(filename, "utf8");
  const result = ts.transpileModule(content, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
    },
    fileName: filename,
  });
  module._compile(result.outputText, filename);
};
require.extensions[".ts"] = compileTs;
require.extensions[".tsx"] = compileTs;
require.extensions[".css"] = () => {};
require.extensions[".less"] = () => {};
require.extensions[".scss"] = () => {};

const ReactDOMClient = require("react-dom/client");
require("@blueprintjs/core");

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ${GREEN}\u2714 [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}\u2716 [FAIL]${RESET} ${name}`);
    console.error(`     ${err.stack || err.message}`);
    failCount++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}\u2714 [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}\u2716 [FAIL]${RESET} ${name}`);
    console.error(`     ${err.stack || err.message}`);
    failCount++;
  }
}

function readRel(relPath) {
  return fs.readFileSync(path.resolve(WORKSPACE_ROOT, relPath), "utf8");
}

function existsRel(relPath) {
  return fs.existsSync(path.resolve(WORKSPACE_ROOT, relPath));
}

async function withResolveSingleInstanceArgs(fn) {
  const mainPath = path.resolve(WORKSPACE_ROOT, "src/main.tsx");
  const toadviewerPath = path.resolve(WORKSPACE_ROOT, "src/toadviewer.ts");
  const appToasterPath = path.resolve(WORKSPACE_ROOT, "src/appToaster.ts");
  const appCommandsPath = path.resolve(WORKSPACE_ROOT, "src/appCommands.ts");
  const hostBridgePath = path.resolve(WORKSPACE_ROOT, "packages/host-bridge/src/index.ts");

  const prevCache = new Map([
    [mainPath, require.cache[mainPath]],
    [toadviewerPath, require.cache[toadviewerPath]],
    [appToasterPath, require.cache[appToasterPath]],
    [appCommandsPath, require.cache[appCommandsPath]],
    [hostBridgePath, require.cache[hostBridgePath]],
  ]);
  const prevCreateRoot = ReactDOMClient.createRoot;
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, "document");
  const prevDocument = globalThis.document;
  const prevConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };

  try {
    if (!hadDocument) {
      globalThis.document = { getElementById: () => null };
    }
    require.cache[toadviewerPath] = {
      id: "stub-toadviewer-stage4",
      filename: toadviewerPath,
      loaded: true,
      exports: {
        AppPane: () => null,
        MultipleLoadingManager: {
          getInstance: () => ({
            setConfig: () => {},
            handleIngestProgress: () => {},
            clearFirstPageCache: () => {},
          }),
        },
        ProjectWorkspaceManager: {
          getInstance: () => ({ notify: () => {} }),
        },
        PivotRequester: function MockPivotRequester() {},
        setAutoSortMaxRows: () => {},
        AppState: function MockAppState() {},
        actions: {
          setDefaultPageSize: () => {},
          setExportPath: () => {},
          setExportProgress: () => {},
          setExportProgressDialogOpen: () => {},
        },
        initAppState: async () => {},
      },
    };
    require.cache[appToasterPath] = {
      id: "stub-apptoaster-stage4",
      filename: appToasterPath,
      loaded: true,
      exports: { getAppToaster: () => ({ show: () => {} }) },
    };
    require.cache[appCommandsPath] = {
      id: "stub-appcommands-stage4",
      filename: appCommandsPath,
      loaded: true,
      exports: {
        getBaseFileName: (p) => String(p).split(/[\\/]/).pop() || String(p),
        ingestAndOpenPaths: async () => {},
        openFirstDataset: async () => {},
      },
    };
    require.cache[hostBridgePath] = {
      id: "stub-hostbridge-stage4",
      filename: hostBridgePath,
      loaded: true,
      exports: {
        getHostBridge: () => ({
          invoke: async () => ({}),
          getConfig: async () => ({}),
          onEvent: () => () => {},
          copyToClipboard: async () => {},
          openNewWindow: async () => {},
        }),
        setHostBridge: () => {},
        TauriHostAdapter: function MockTauriHostAdapter() {},
      },
    };
    ReactDOMClient.createRoot = () => ({ render() {}, unmount() {} });
    delete require.cache[mainPath];

    const mainMod = require(mainPath);
    await new Promise((r) => setTimeout(r, 15));
    return await fn(mainMod.resolveSingleInstanceArgs);
  } finally {
    if (!hadDocument) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
    console.log = prevConsole.log;
    console.info = prevConsole.info;
    console.warn = prevConsole.warn;
    console.error = prevConsole.error;
    console.debug = prevConsole.debug;
    ReactDOMClient.createRoot = prevCreateRoot;

    for (const [modPath, cached] of prevCache.entries()) {
      if (cached) require.cache[modPath] = cached;
      else delete require.cache[modPath];
    }
  }
}

async function runStage4Tests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}       PULEX v3.1.0 STAGE 4 HARDENING & RELEASE ACCEPTANCE SUITE      ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // =========================================================================
  // SECTION 1: Manifest, Version Consistency & Window-State Plugin Removal
  // =========================================================================
  console.log(`${BOLD}${YELLOW}--- SECTION 1: Manifests, Version 3.1.0 & Window-State Plugin Removal ---${RESET}`);

  test("1.1 Version 3.1.0 is consistent across Cargo.toml, package.json, tauri.conf.json, package_pulex.ps1, AboutDialog.tsx & appCommands.ts", () => {
    const cargoToml = readRel("src-tauri/Cargo.toml");
    assert.ok(/^version\s*=\s*"3\.1\.0"/m.test(cargoToml), 'src-tauri/Cargo.toml must set version = "3.1.0"');
    assert.ok(
      cargoToml.includes('authors = ["HelloKittyXamKinLung <p1rkr41n@users.noreply.github.com>"]'),
      "src-tauri/Cargo.toml must enforce HelloKittyXamKinLung author identity"
    );

    const pkgJson = JSON.parse(readRel("package.json"));
    assert.strictEqual(pkgJson.version, "3.1.0", 'package.json version must be "3.1.0"');

    const tauriConf = JSON.parse(readRel("src-tauri/tauri.conf.json"));
    assert.strictEqual(tauriConf.version, "3.1.0", 'src-tauri/tauri.conf.json version must be "3.1.0"');
    assert.strictEqual(tauriConf.bundle?.publisher, "HelloKittyXamKinLung");

    const pkgPs1 = readRel("tools/package_pulex.ps1");
    assert.ok(
      /\[string\]\$Version\s*=\s*"3\.1\.0"/.test(pkgPs1),
      'tools/package_pulex.ps1 must default $Version = "3.1.0"'
    );

    const aboutTsx = readRel("src/components/AboutDialog.tsx");
    assert.ok(
      aboutTsx.includes('FALLBACK_VERSION = "3.1.0"'),
      'AboutDialog.tsx must set FALLBACK_VERSION = "3.1.0"'
    );
    assert.strictEqual(aboutTsx.includes("3.0.4"), false, "AboutDialog.tsx must not retain 3.0.4");

    const appCmds = readRel("src/appCommands.ts");
    assert.ok(/version:\s*"3\.1\.0"/.test(appCmds), 'appCommands.ts saveWorkspaceAs must emit version: "3.1.0"');
    assert.strictEqual(appCmds.includes("3.0.4"), false, "appCommands.ts must not retain 3.0.4");
  });

  test("1.2 Non-portable tauri-plugin-window-state is completely removed from Cargo.toml, lib.rs & capabilities/default.json", () => {
    const cargoToml = readRel("src-tauri/Cargo.toml");
    assert.strictEqual(
      cargoToml.includes("tauri-plugin-window-state"),
      false,
      "src-tauri/Cargo.toml must remove tauri-plugin-window-state"
    );
    assert.ok(
      /\[build-dependencies\][\s\S]*sha2\s*=\s*"0\.10"/.test(cargoToml),
      'src-tauri/Cargo.toml [build-dependencies] must include sha2 = "0.10"'
    );

    const libRs = readRel("src-tauri/src/lib.rs");
    assert.strictEqual(
      libRs.includes("tauri_plugin_window_state"),
      false,
      "src-tauri/src/lib.rs must not reference tauri_plugin_window_state"
    );

    const capJson = JSON.parse(readRel("src-tauri/capabilities/default.json"));
    assert.ok(Array.isArray(capJson.permissions), "capabilities/default.json must declare permissions array");
    assert.strictEqual(
      capJson.permissions.includes("window-state:default"),
      false,
      'capabilities/default.json must remove "window-state:default"'
    );
  });

  // =========================================================================
  // SECTION 2: build.rs Toolchain Branching, Dynamic PE Metadata & Packaging
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: build.rs Toolchain Hardening, Dynamic PE & Packaging ---${RESET}`);

  test("2.1 src-tauri/build.rs branches MSVC vs GNU linker flags and writes valid Win32 .res stream without LNK1123", () => {
    const buildRs = readRel("src-tauri/build.rs");

    // MSVC flags
    assert.ok(buildRs.includes('target_env == "msvc"'), "build.rs must branch on target_env == \"msvc\"");
    for (const flag of [
      "cargo:rustc-link-arg=/DELAYLOAD:comctl32.dll",
      "cargo:rustc-link-arg=/DELAYLOAD:duckdb.dll",
      "cargo:rustc-link-arg=/DELAYLOAD:WebView2Loader.dll",
      "cargo:rustc-link-lib=delayimp",
      "cargo:rustc-link-arg=/GUARD:CF",
      "cargo:rustc-link-arg=/DYNAMICBASE",
      "cargo:rustc-link-arg=/HIGHENTROPYVA",
      "cargo:rustc-link-arg=/NXCOMPAT",
    ]) {
      assert.ok(buildRs.includes(flag), `build.rs MSVC branch must emit ${flag}`);
    }

    // GNU compatibility flags
    for (const gnuFlag of [
      "cargo:rustc-link-arg=--delayload=comctl32.dll",
      "cargo:rustc-link-arg=--delayload=duckdb.dll",
      "cargo:rustc-link-arg=--delayload=WebView2Loader.dll",
    ]) {
      assert.ok(buildRs.includes(gnuFlag), `build.rs GNU branch must retain ${gnuFlag}`);
    }

    // PE resource linking: .res into resource.lib on MSVC vs COFF libresource.a on GNU
    assert.ok(buildRs.includes("fn generate_resource_res"), "build.rs must define generate_resource_res");
    assert.ok(buildRs.includes('out_dir.join("resource.lib")'), "build.rs MSVC must write .res to OUT_DIR/resource.lib");
    assert.ok(buildRs.includes("fn generate_resource_coff"), "build.rs must retain generate_resource_coff for GNU");
    assert.ok(buildRs.includes('out_dir.join("libresource.a")'), "build.rs GNU must copy to OUT_DIR/libresource.a");
    assert.ok(
      buildRs.includes("0x00, 0x00, 0x00, 0x00") && buildRs.includes("0x20, 0x00, 0x00, 0x00"),
      "generate_resource_res must emit standard 32-byte Win32 .res empty-header sentinel"
    );
  });

  test("2.2 src-tauri/build.rs uses dynamic CARGO_PKG_VERSION and emits SHA-256 DLL metadata", () => {
    const buildRs = readRel("src-tauri/build.rs");

    assert.strictEqual(buildRs.includes("3.0.4"), false, "build.rs must not hardcode 3.0.4");
    assert.ok(buildRs.includes("fn parse_pkg_version"), "build.rs must parse CARGO_PKG_VERSION dynamically");
    assert.ok(buildRs.includes('env::var("CARGO_PKG_VERSION")'), "parse_pkg_version must read CARGO_PKG_VERSION");
    assert.ok(buildRs.includes('("CompanyName", "HelloKittyXamKinLung")'), "build.rs VersionInfo must set CompanyName");
    assert.ok(buildRs.includes('("FileDescription", "Pulex Data Analyzer")'), "build.rs VersionInfo must set FileDescription");
    assert.ok(buildRs.includes("build_manifest_xml"), "build.rs must emit RT_MANIFEST XML");
    assert.ok(buildRs.includes("__PULEX_VERSION__"), "build_manifest_xml must template dynamic version quad");

    // SHA-256 build-time embedding
    assert.ok(buildRs.includes("use sha2::{Digest, Sha256};"), "build.rs must use sha2::Sha256");
    assert.ok(buildRs.includes('format!("{}:{}", src_len, src_sha256)'), "build.rs gzip cache marker must include len and sha256");
    assert.ok(buildRs.includes("DUCKDB_DLL_LEN"), "build.rs must emit DUCKDB_DLL_LEN");
    assert.ok(buildRs.includes("DUCKDB_DLL_SHA256"), "build.rs must emit DUCKDB_DLL_SHA256");
    assert.ok(buildRs.includes("WEBVIEW2_DLL_LEN"), "build.rs must emit WEBVIEW2_DLL_LEN");
    assert.ok(buildRs.includes("WEBVIEW2_DLL_SHA256"), "build.rs must emit WEBVIEW2_DLL_SHA256");
    assert.ok(buildRs.includes("embedded_dll_meta.rs"), "build.rs must write embedded_dll_meta.rs");
  });

  test("2.3 tools/package_pulex.ps1 defaults to MSVC toolchain, --release --locked & zero-duplicate policy", () => {
    const pkgPs1 = readRel("tools/package_pulex.ps1");
    assert.ok(
      /\[string\]\$Toolchain\s*=\s*"stable-x86_64-pc-windows-msvc"/.test(pkgPs1),
      "package_pulex.ps1 must default $Toolchain to stable-x86_64-pc-windows-msvc"
    );
    assert.ok(
      pkgPs1.includes('"+$Toolchain", "build", "--release", "--locked"'),
      "package_pulex.ps1 must invoke cargo +$Toolchain build --release --locked"
    );
    assert.ok(pkgPs1.includes("55.0"), "package_pulex.ps1 must enforce < 55.0 MB footprint gate");
    assert.ok(pkgPs1.includes("SHA256SUMS.txt"), "package_pulex.ps1 must generate SHA256SUMS.txt");
    assert.ok(pkgPs1.includes("$Publisher.Pulex.yaml"), "package_pulex.ps1 must generate HelloKittyXamKinLung.Pulex.yaml");
  });

  // =========================================================================
  // SECTION 3: Portable window-state.json, SHA-256 DLL Verification & lib.rs
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: Portable window_state.rs, runtime_dlls.rs & lib.rs ---${RESET}`);

  test("3.1 src-tauri/src/window_state.rs implements portable atomic persistence, clamping & mutex guards", () => {
    assert.ok(existsRel("src-tauri/src/window_state.rs"), "src-tauri/src/window_state.rs must exist");
    const ws = readRel("src-tauri/src/window_state.rs");

    assert.strictEqual(/APPDATA/i.test(ws), false, "window_state.rs must never touch APPDATA");
    assert.ok(ws.includes('"window-state.json"'), "window_state.rs must store state in window-state.json");
    assert.ok(ws.includes("static WINDOW_STATE_LOCK: Mutex<()>"), "window_state.rs must guard load->modify->save with static Mutex");
    assert.ok(ws.includes("file.sync_all()"), "save_window_states must call sync_all()");
    assert.ok(ws.includes("fs::rename(&tmp_path, &target_path)"), "save_window_states must atomically rename .tmp.<pid>");
    assert.ok(ws.includes("pub fn clamp_entry_to_monitors"), "window_state.rs must export clamp_entry_to_monitors");
    assert.ok(ws.includes("if monitors.is_empty()"), "clamp_entry_to_monitors must guard empty monitors slice");
    assert.ok(ws.includes("is_minimized().unwrap_or(false)"), "capture_and_save_window_state must ignore minimized windows");
    assert.ok(ws.includes("size.width == 0 || size.height == 0"), "capture_and_save_window_state must ignore zero-sized destroyed HWNDs");
    assert.ok(ws.includes("fn test_empty_monitors_guard_clamps_min_size_without_panicking"));
    assert.ok(ws.includes("fn test_offscreen_negative_and_positive_clamping"));
    assert.ok(ws.includes("fn test_valid_secondary_monitor_position_preserved"));
  });

  test("3.2 src-tauri/src/runtime_dlls.rs verifies length + streaming SHA-256 and replaces tampered DLLs", () => {
    const dlls = readRel("src-tauri/src/runtime_dlls.rs");

    assert.ok(dlls.includes("pub fn verify_file_sha256"), "runtime_dlls.rs must define verify_file_sha256");
    assert.ok(dlls.includes("eq_ignore_ascii_case"), "verify_file_sha256 must compare digests case-insensitively");
    assert.ok(dlls.includes("expected_sha256: &str"), "extract_dll_if_needed must accept expected_sha256");
    assert.ok(
      dlls.includes("meta.len() == expected_len") && dlls.includes("verify_file_sha256(&target_path, expected_sha256)"),
      "extract_dll_if_needed fast path must require BOTH length and SHA-256 match"
    );
    assert.ok(dlls.includes("DUCKDB_DLL_SHA256") && dlls.includes("WEBVIEW2_DLL_SHA256"));
    assert.ok(
      dlls.includes("fn test_tampered_same_length_dll_detected_and_replaced"),
      "runtime_dlls.rs must include tamper detection/replacement unit test"
    );
  });

  test("3.3 src-tauri/src/lib.rs wires window_state lifecycle and initializes logger before startup tracing", () => {
    const libRs = readRel("src-tauri/src/lib.rs");

    assert.ok(libRs.includes("pub mod window_state;"), "lib.rs must declare pub mod window_state");

    const initLoggerIdx = libRs.indexOf("logger::init_logger");
    const startupLogIdx = libRs.indexOf("Starting Pulex Desktop v{} Core Runtime...");
    assert.ok(initLoggerIdx !== -1 && startupLogIdx !== -1, "lib.rs must invoke init_logger and startup tracing::info!");
    assert.ok(
      startupLogIdx > initLoggerIdx,
      "Startup tracing::info! must execute AFTER logger::init_logger so it is captured in pulex.log"
    );

    assert.ok(libRs.includes("window_state::restore_window_state"), "lib.rs setup must restore window state");
    assert.ok(libRs.includes(".on_window_event"), "lib.rs must wire .on_window_event");
    assert.ok(
      libRs.includes("WindowEvent::CloseRequested") && libRs.includes("WindowEvent::Destroyed"),
      "lib.rs must persist window state on CloseRequested and Destroyed"
    );
    assert.ok(
      libRs.includes("RunEvent::ExitRequested") && libRs.includes("RunEvent::Exit") && libRs.includes("window_state::persist_all_open_windows"),
      "lib.rs app.run must persist all open windows on ExitRequested and Exit"
    );
  });

  // =========================================================================
  // SECTION 4: Log Rotation, Atomic derived_views.json & Watchdogs
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: Log Rotation (100 MB), Atomic derived_views & Watchdogs ---${RESET}`);

  test("4.1 src-tauri/src/logger.rs implements runtime RotatingFileWriter (20 MB x 5 = 100 MB cap)", () => {
    const loggerRs = readRel("src-tauri/src/logger.rs");

    assert.ok(loggerRs.includes("pub struct RotatingFileWriter"), "logger.rs must define RotatingFileWriter");
    assert.ok(loggerRs.includes("20 * 1024 * 1024"), "MAX_LOG_SIZE_BYTES must be 20 MB");
    assert.ok(loggerRs.includes("MAX_LOG_ROTATIONS: usize = 5"), "MAX_LOG_ROTATIONS must be 5");
    assert.ok(
      loggerRs.includes("if let Some(mut f) = self.file.take()"),
      "rotate_active must flush and drop open File handle before Windows rename"
    );
    assert.ok(
      loggerRs.includes("if max_rotations == 0"),
      "rotate_log_files must guard max_rotations == 0 so .0 is never created"
    );
    assert.ok(
      loggerRs.includes(".with_writer(Mutex::new(writer))"),
      "init_logger must wire Mutex::new(RotatingFileWriter)"
    );
    assert.ok(loggerRs.includes("fn test_rotating_file_writer_runtime_rotation_and_cap"));
    assert.ok(loggerRs.includes("fn test_rotating_file_writer_zero_rotations_never_creates_dot_zero"));
  });

  test("4.2 state.rs, view_builder.rs, query.rs & workspace.rs enforce atomic project-scoped derived_views.json & transitive pruning", () => {
    const stateRs = readRel("src-tauri/src/state.rs");
    const vbRs = readRel("src-tauri/src/engine/view_builder.rs");
    const queryRs = readRel("src-tauri/src/commands/query.rs");
    const wsRs = readRel("src-tauri/src/commands/workspace.rs");

    assert.ok(
      /#\[serde\(default\)\]\s*pub project_id:\s*Option<String>/.test(stateRs),
      "DerivedViewSpec must define #[serde(default)] pub project_id: Option<String>"
    );
    assert.ok(stateRs.includes("pub fn persist_derived_views_atomic"));
    assert.ok(stateRs.includes("derived_views.json.tmp."));
    assert.ok(stateRs.includes("file.sync_all()"));
    assert.ok(stateRs.includes("pub async fn remove_derived_views_for_project"));
    assert.ok(stateRs.includes("to_remove.contains(&spec.base_table)"), "remove_derived_views_for_project must prune chained dependents");
    assert.ok(stateRs.includes("pub async fn clear_all_derived_views"));
    assert.ok(stateRs.includes("fn test_remove_derived_views_for_project_transitive_and_clear_all"));

    assert.ok(vbRs.includes("project_id"), "view_builder.rs must populate project_id on DerivedViewSpec");
    assert.ok(
      queryRs.includes("handle_register_derived_view") && queryRs.includes("get_active_project_id"),
      "query.rs handle_register_derived_view must resolve project_id"
    );

    assert.ok(
      wsRs.includes("remove_derived_views_for_project(project_id)") &&
        wsRs.includes("clear_all_derived_views()") &&
        wsRs.includes("SELECT view_name FROM duckdb_views() WHERE internal = false"),
      "workspace.rs must prune project/all derived views and drop stale DuckDB views"
    );
    assert.ok(wsRs.includes("fn test_delete_project_and_delete_all_prune_derived_views_and_duckdb_views"));
  });

  test("4.3 duckdb_pool.rs, query.rs & system.rs wire eval_ui_conn_cancellable, WatchdogAbortGuard & partial export cleanup", () => {
    const poolRs = readRel("src-tauri/src/engine/duckdb_pool.rs");
    const queryRs = readRel("src-tauri/src/commands/query.rs");
    const sysRs = readRel("src-tauri/src/commands/system.rs");

    assert.ok(poolRs.includes("struct WatchdogAbortGuard"), "duckdb_pool.rs must share WatchdogAbortGuard");
    assert.ok(poolRs.includes("pub async fn eval_ui_conn_cancellable"), "duckdb_pool.rs must expose eval_ui_conn_cancellable");
    assert.ok(poolRs.includes("pub fn execute_batch_ffi"), "duckdb_pool.rs must expose execute_batch_ffi");
    assert.ok(poolRs.includes("ffi::duckdb_query"), "execute_batch_ffi must use ffi::duckdb_query for multi-statement batches");
    assert.ok(poolRs.includes("ffi::duckdb_destroy_result"), "FfiQueryResult must destroy duckdb_result on Drop");
    assert.ok(poolRs.includes("pub fn query_arrow_batches_ffi"), "duckdb_pool.rs must expose query_arrow_batches_ffi");
    assert.ok(poolRs.includes("fn test_eval_ui_conn_cancellable_timeout_150ms"));

    // Verify supersede isolation: eval_ui_conn_cancellable passes None for active_flag
    const fnStart = poolRs.indexOf("pub async fn eval_ui_conn_cancellable");
    const fnSlice = poolRs.slice(fnStart, fnStart + 1800);
    assert.ok(
      fnSlice.includes("ActiveQueryGuard::new(self.active_queries.clone(), None)"),
      "eval_ui_conn_cancellable must not bind ui_query_active so concurrent UI queries cannot abort exports"
    );

    // Query & System watchdog wiring + atomic .tmp export lifecycle
    assert.ok(queryRs.includes("extract_timeout_ms(&payload, 30_000)"), "query.rs must default SQL watchdog to 30_000 ms");
    assert.ok(
      queryRs.includes("pool.eval_ui_conn_cancellable(timeout_ms"),
      "handle_run_sql must execute via eval_ui_conn_cancellable"
    );
    assert.ok(
      sysRs.includes(".unwrap_or(600_000)") &&
        sysRs.includes("eval_ui_conn_cancellable_with_token") &&
        sysRs.includes(".pulex_export_") &&
        sysRs.includes("std::fs::remove_file(&tmp_path)") &&
        sysRs.includes("std::fs::rename(&tmp_path, &target_path)"),
      "system.rs handle_export_file must default to 600_000 ms, stream to .tmp, clean up .tmp on cancel/error, and atomically rename to target_path on success"
    );
    assert.strictEqual(sysRs.includes("3.0.4"), false, "system.rs must use dynamic CARGO_PKG_VERSION instead of 3.0.4");
    assert.ok(sysRs.includes('env!("CARGO_PKG_VERSION")'), "system.rs must reference env!(\"CARGO_PKG_VERSION\")");
  });

  // =========================================================================
  // SECTION 5: Multi-Window cwd, .txt Scan, .gz Dirty Logs & Clippy Fixes
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: Multi-Window cwd, .txt Scan, .gz Dirty Logs & Clippy Fixes ---${RESET}`);

  await asyncTest("5.1 src/main.tsx resolveSingleInstanceArgs resolves Windows/POSIX relative paths, strips ./ and .\\, preserves absolute/UNC, and filters flags", async () => {
    await withResolveSingleInstanceArgs(async (resolveArgs) => {
      assert.strictEqual(typeof resolveArgs, "function", "src/main.tsx must export resolveSingleInstanceArgs");

      // Windows cwd with relative paths, ./, .\, flags, and absolute paths
      assert.deepStrictEqual(
        resolveArgs(
          [
            "C:\\Program Files\\Pulex\\pulex.exe",
            "logs\\app.log",
            ".\\events.csv",
            "./nested/sec.evtx",
            "--minimized",
            "-v",
            "",
            "D:\\absolute\\data.parquet",
            "\\\\fileserver\\share\\capture.jsonl",
          ],
          "C:\\Cases\\Incident42\\"
        ),
        [
          "C:\\Cases\\Incident42\\logs\\app.log",
          "C:\\Cases\\Incident42\\events.csv",
          "C:\\Cases\\Incident42\\nested/sec.evtx",
          "D:\\absolute\\data.parquet",
          "\\\\fileserver\\share\\capture.jsonl",
        ]
      );

      // Windows drive-root cwd (C:\) must not produce double backslash
      assert.deepStrictEqual(
        resolveArgs(["pulex.exe", "sample.txt"], "C:\\"),
        ["C:\\sample.txt"]
      );

      // POSIX cwd
      assert.deepStrictEqual(
        resolveArgs(["pulex", "./var/syslog.gz", "/etc/hosts", "--help"], "/home/analyst/case1/"),
        ["/home/analyst/case1/var/syslog.gz", "/etc/hosts"]
      );
      assert.deepStrictEqual(
        resolveArgs(["pulex", "trace.log"], "/"),
        ["/trace.log"]
      );

      // Missing/empty cwd falls back to raw relative paths
      assert.deepStrictEqual(
        resolveArgs(["pulex.exe", "rel.csv", "--flag"], ""),
        ["rel.csv"]
      );
      assert.deepStrictEqual(resolveArgs(null, "C:\\cwd"), []);
    });

    const mainTsx = readRel("src/main.tsx");
    assert.ok(
      mainTsx.includes("resolveSingleInstanceArgs(argList, payload?.cwd)"),
      "toad:single-instance-open listener must resolve payload.args against payload?.cwd"
    );
  });

  test("5.2 parquet_ledger.rs scans .txt files and dirty_log.rs supports multi-member .gz & magic bytes", () => {
    const ledgerRs = readRel("src-tauri/src/ledger/parquet_ledger.rs");
    const folderFnIdx = ledgerRs.indexOf("pub async fn add_folder_to_project");
    assert.ok(folderFnIdx !== -1);
    const folderSlice = ledgerRs.slice(folderFnIdx, folderFnIdx + 1200);
    assert.ok(folderSlice.includes('"txt"'), 'add_folder_to_project supported_exts must include "txt"');

    const dirtyRs = readRel("src-tauri/src/ingest/dirty_log.rs");
    assert.ok(dirtyRs.includes("pub fn is_gzip_source"), "dirty_log.rs must define is_gzip_source");
    assert.ok(
      dirtyRs.includes("0x1F") && dirtyRs.includes("0x8B") && dirtyRs.includes("0x08"),
      "is_gzip_source must detect gzip magic [0x1F, 0x8B, 0x08]"
    );
    assert.ok(dirtyRs.includes("MultiGzDecoder::new"), "ingest_dirty_log must use MultiGzDecoder");
    assert.ok(
      dirtyRs.includes("compression = 'gzip'") && dirtyRs.includes("parallel = {par}"),
      "ingest_dirty_log_duckdb must pass compression = 'gzip' and parallel = false for gzip"
    );
  });

  test("5.3 adversarial_ipc_stress_tests.rs advances IPC offset loop & csv_streamer.rs removes dead is_gzip_inner_utf16", () => {
    const advRs = readRel("src-tauri/tests/adversarial_ipc_stress_tests.rs");
    assert.ok(advRs.includes("let mut offset = 0;"), "adversarial_ipc_stress_tests.rs must track mutable offset");
    assert.ok(advRs.includes("root_as_message"), "adversarial_ipc_stress_tests.rs must parse Arrow IPC Flatbuffer message");
    assert.ok(advRs.includes("offset = next_offset;"), "adversarial_ipc_stress_tests.rs must advance offset across all IPC messages");
    assert.ok(advRs.includes("assert_eq!(\n        message_count, 2,"), "adversarial_ipc_stress_tests.rs must assert 2 messages (Schema + RecordBatch)");

    const csvRs = readRel("src-tauri/src/ingest/csv_streamer.rs");
    assert.strictEqual(
      csvRs.includes("is_gzip_inner_utf16"),
      false,
      "csv_streamer.rs must remove dead function is_gzip_inner_utf16"
    );
  });

  // =========================================================================
  // SECTION 6: Release Notes & Strict English-Only Hygiene
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 6: Release Notes & English-Only Hygiene ---${RESET}`);

  test("6.1 releases/RELEASE_NOTES.md exists with v3.1.0 summary, HelloKittyXamKinLung identity, SHA-256 & SmartScreen guidance", () => {
    assert.ok(existsRel("releases/RELEASE_NOTES.md"), "releases/RELEASE_NOTES.md must exist");
    const notes = readRel("releases/RELEASE_NOTES.md");

    assert.ok(notes.includes("3.1.0"), "RELEASE_NOTES.md must mention 3.1.0");
    assert.ok(notes.includes("HelloKittyXamKinLung"), "RELEASE_NOTES.md must include HelloKittyXamKinLung");
    assert.ok(notes.includes("SHA256SUMS.txt") && notes.includes("Get-FileHash"), "RELEASE_NOTES.md must document SHA-256 verification");
    assert.ok(notes.includes("SmartScreen") && notes.includes("Unblock-File"), "RELEASE_NOTES.md must document SmartScreen / Unblock-File");
  });

  test("6.2 Zero Vietnamese diacritics across all Stage 4 files, tests & releases/RELEASE_NOTES.md", () => {
    const vietnameseRegex =
      /[\u00C0-\u00C3\u00C8-\u00CA\u00CC-\u00CD\u00D2-\u00D5\u00D9-\u00DA\u00DD\u00E0-\u00E3\u00E8-\u00EA\u00EC-\u00ED\u00F2-\u00F5\u00F9-\u00FA\u00FD\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9]/;

    const filesToCheck = [
      "package.json",
      "src-tauri/Cargo.toml",
      "src-tauri/tauri.conf.json",
      "src-tauri/capabilities/default.json",
      "src-tauri/build.rs",
      "src-tauri/src/window_state.rs",
      "src-tauri/src/runtime_dlls.rs",
      "src-tauri/src/lib.rs",
      "src-tauri/src/logger.rs",
      "src-tauri/src/state.rs",
      "src-tauri/src/engine/view_builder.rs",
      "src-tauri/src/engine/duckdb_pool.rs",
      "src-tauri/src/commands/workspace.rs",
      "src-tauri/src/commands/query.rs",
      "src-tauri/src/commands/system.rs",
      "src-tauri/src/ledger/parquet_ledger.rs",
      "src-tauri/src/ingest/dirty_log.rs",
      "src-tauri/src/ingest/csv_streamer.rs",
      "src-tauri/tests/adversarial_ipc_stress_tests.rs",
      "src/main.tsx",
      "src/components/AboutDialog.tsx",
      "src/appCommands.ts",
      "tools/package_pulex.ps1",
      "releases/RELEASE_NOTES.md",
      "tests/test_settings_menu.js",
      "tests/test_stage4_hardening_release.js",
      "tests/run_all_tests.js",
    ];

    for (const rel of filesToCheck) {
      const content = readRel(rel);
      const m = content.match(vietnameseRegex);
      assert.strictEqual(
        m,
        null,
        `Non-English Vietnamese character '${m ? m[0] : ""}' found in ${rel}`
      );
    }
  });

  // =========================================================================
  // SUMMARY
  // =========================================================================
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   STAGE 4 HARDENING & RELEASE SUITE SUMMARY                          ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`  Passed: ${GREEN}${passCount}${RESET}`);
  console.log(`  Failed: ${failCount === 0 ? GREEN : RED}${failCount}${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

runStage4Tests().catch((err) => {
  console.error(err);
  process.exit(1);
});
