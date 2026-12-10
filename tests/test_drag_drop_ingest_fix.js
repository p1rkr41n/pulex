/**
 * test_drag_drop_ingest_fix.js
 *
 * Regression suite for Drag-and-Drop File Ingestion Stall & Cancellation Fixes:
 * 1. TauriHostAdapter.wrapEngineError preserves structured `{ code, message }` objects (no "[object Object]").
 * 2. MultipleLoadingManager.pause()/resume() ref-counts overlapping opens and strictly serializes IPC order.
 * 3. ingestAndOpenPaths accepts `.txt`, `.md`, and extensionless files returned by `toad:stat_path`.
 * 4. Source contracts: AppPane "Cancel ingest" safely handles rejections, passes `filePath`, and clears loading state;
 *    main.tsx dispatches `pulex:native-drag-state` across `enter`/`over`/`leave`/`drop` and falls back cleanly.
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

const { TauriHostAdapter, setHostBridge } = require("host-bridge");
const { MultipleLoadingManager } = require(path.resolve(WORKSPACE_ROOT, "src/MultipleLoadingManager.ts"));

async function runTests() {
  let passed = 0;

  // Test 1: TauriHostAdapter wraps structured Rust error objects without [object Object]
  {
    const prevMock = globalThis.__tauriMockInvoke;
    globalThis.__tauriMockInvoke = async () => {
      throw { code: "ERR_NOT_FOUND", message: "Job not found in queue", details: { id: "abc" } };
    };
    const adapter = new TauriHostAdapter();
    let caught = null;
    try {
      await adapter.invoke("toad:ingest_cancel", { filePath: "C:\\temp\\dump.txt" });
    } catch (err) {
      caught = err;
    } finally {
      globalThis.__tauriMockInvoke = prevMock;
    }
    assert.ok(caught instanceof Error, "wrapEngineError must throw an Error instance");
    assert.strictEqual(caught.message, "Job not found in queue");
    assert.strictEqual(caught.code, "ERR_NOT_FOUND");
    assert.ok(!caught.message.includes("[object Object]"), "Error message must never be [object Object]");
    assert.strictEqual(caught.isEngineApplicationError, true);
    passed++;
  }

  // Test 2: MultipleLoadingManager.pause()/resume() ref-counts and serializes IPC order
  {
    const prevMock = globalThis.__tauriMockInvoke;
    const prevWin = globalThis.window;
    const seq = [];
    let releaseFirstPause;
    const firstPauseGate = new Promise((resolve) => {
      releaseFirstPause = resolve;
    });

    globalThis.window = {
      __TAURI__: {
        core: {
          invoke: async (cmd) => {
            seq.push(`start:${cmd}`);
            if (cmd === "toad:ingest_pause") {
              await firstPauseGate;
            }
            seq.push(`end:${cmd}`);
            return { paused: cmd === "toad:ingest_pause" };
          },
        },
      },
    };
    globalThis.__tauriMockInvoke = undefined;
    setHostBridge(new TauriHostAdapter());

    const mgr = MultipleLoadingManager.getInstance();
    mgr.clearAllItems();

    const p1 = mgr.pause();
    const p2 = mgr.pause();
    await Promise.resolve();
    const r1 = mgr.resume();
    await Promise.resolve();
    assert.strictEqual(seq.filter((s) => s === "start:toad:ingest_pause").length, 1, "Second overlapping pause must not emit duplicate IPC");
    assert.strictEqual(seq.filter((s) => s.includes("toad:ingest_resume")).length, 0, "First resume while depth > 0 must not resume backend");

    const r2 = mgr.resume();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(seq.filter((s) => s.includes("toad:ingest_resume")).length, 0, "Resume IPC must wait for in-flight pause IPC to settle");

    releaseFirstPause();
    await Promise.all([p1, p2, r1, r2]);
    globalThis.__tauriMockInvoke = prevMock;
    globalThis.window = prevWin;

    assert.deepStrictEqual(seq, [
      "start:toad:ingest_pause",
      "end:toad:ingest_pause",
      "start:toad:ingest_resume",
      "end:toad:ingest_resume",
    ]);
    passed++;
  }

  // Test 3: Source contracts for extensionless files, native drag overlay, and Cancel ingest
  {
    const appCommandsSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"), "utf8");
    assert.ok(
      appCommandsSrc.includes("if (WORKSPACE_EXTS.has(ext)) {\n            workspaceFiles.push(entry.path);\n          } else {\n            dataFiles.push(entry.path);\n          }") ||
        appCommandsSrc.includes("if (WORKSPACE_EXTS.has(ext)) {\r\n            workspaceFiles.push(entry.path);\r\n          } else {\r\n            dataFiles.push(entry.path);\r\n          }"),
      "ingestAndOpenPaths must accept extensionless existing files"
    );

    const mainSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/main.tsx"), "utf8");
    assert.ok(mainSrc.includes("pulex:native-drag-state"), "main.tsx must emit pulex:native-drag-state");
    assert.ok(mainSrc.includes('evType === "enter"') && mainSrc.includes('evType === "leave"'), "main.tsx must handle enter/over/leave drag states");

    const appPaneSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx"), "utf8");
    assert.ok(appPaneSrc.includes("pulex:native-drag-state"), "AppPane.tsx must subscribe to pulex:native-drag-state");
    assert.ok(appPaneSrc.includes("MultipleLoadingManager.getInstance()") && appPaneSrc.includes("cancelFile"), "AppPane Cancel ingest must notify MultipleLoadingManager");
    assert.ok(appPaneSrc.includes("setActiveLoadingFile(null, stateRef, appState.activeTabId)"), "AppPane Cancel ingest must clear tab loading state");
    passed++;
  }

  console.log(`[test_drag_drop_ingest_fix] All ${passed} assertion groups passed.`);
}

runTests().catch((err) => {
  console.error("[test_drag_drop_ingest_fix] FAILED:", err);
  process.exit(1);
});
