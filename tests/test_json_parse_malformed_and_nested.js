/**
 * test_json_parse_malformed_and_nested.js
 *
 * Regression Suite for Parse Columns JSON Extraction:
 * 1. applyColumnExtraction forwards `jsonPath` in `pulex:create_derived_view`
 *    for `mode: "simple", formatType: "json"` and clears stale `queryError`.
 * 2. extractionReplay replays a `mode: "simple", formatType: "json"` rule as
 *    `kind: "delimiter", formatType: "json"` with `jsonPath` and `colType` preserved
 *    (not misrouted into `nestedJson`).
 * 3. SimpleParsePanel.tsx and NestedJsonPanel.tsx live SQL previews guard
 *    JSON extraction with `json_valid(CAST(... AS VARCHAR))`.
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
for (const ext of [".css", ".less", ".scss"]) {
  require.extensions[ext] = () => {};
}

require("@blueprintjs/core");
const Immutable = require("immutable");
const oneref = require("oneref");
const reltab = require("reltab");

const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
const { Timer } = require(path.resolve(WORKSPACE_ROOT, "src/Timer.ts"));
const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
const tabManager = require(path.resolve(WORKSPACE_ROOT, "src/tabManager.ts"));
const { replayExtractionChain } = require(path.resolve(WORKSPACE_ROOT, "src/actions/extractionReplay.ts"));

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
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

function makeMockSchema(cols) {
  const columnMetadata = {};
  for (const c of cols) {
    columnMetadata[c] = { displayName: c, columnType: "VARCHAR" };
  }
  return new reltab.Schema(reltab.DuckDBDialect, cols, columnMetadata);
}

function makeDSPath(resourceId) {
  return {
    sourceId: { providerName: "localfs", resourceId },
    path: ["."],
  };
}

async function withMockTauri(handler, fn) {
  const prevMock = globalThis.__tauriMockInvoke;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const prevWindow = globalThis.window;
  globalThis.__tauriMockInvoke = handler;
  if (!hadWindow) {
    globalThis.window = {
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    };
  }
  try {
    return await fn();
  } finally {
    if (prevMock === undefined) {
      delete globalThis.__tauriMockInvoke;
    } else {
      globalThis.__tauriMockInvoke = prevMock;
    }
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
}

function readRel(relPath) {
  return fs.readFileSync(path.resolve(WORKSPACE_ROOT, relPath), "utf8");
}

async function run() {
  console.log("\n=== Running JSON Parse Malformed & Nested Path Tests ===");

  await asyncTest("1. applyColumnExtraction forwards jsonPath and clears stale queryError", async () => {
    const baseSchema = makeMockSchema(["Rec", "NtfsMetadata"]);
    const derivedSchema = makeMockSchema(["Rec", "NtfsMetadata", "FullPath", "SI_Times.AccessedTime"]);
    const dsPath = makeDSPath("C:\\Cases\\output_1000.csv");
    const dbc = {
      sourceId: dsPath.sourceId,
      getTableName: async () => "tbl_ntfs_1000",
    };

    const vs = new ViewState({
      dsPath,
      dbc,
      baseQuery: reltab.tableQuery("tbl_ntfs_1000"),
      baseSchema,
      viewParams: new ViewParams({ displayColumns: ["Rec", "NtfsMetadata"] }),
      initialViewParams: new ViewParams({ displayColumns: ["Rec", "NtfsMetadata"] }),
      queryView: null,
      dataView: null,
      queryError: "Invalid Input Error: Malformed JSON at byte 370 of input: unexpected end of data.",
      loadingTimer: new Timer(),
    });

    const tab = tabManager.createTabEntry({ tabId: "tab_ntfs", dsPath, viewState: vs });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([tab]),
          activeTabId: "tab_ntfs",
        })
      )
    );

    const capturedPayloads = [];
    await withMockTauri(
      async (cmd, payload) => {
        if (cmd === "pulex:create_derived_view") {
          capturedPayloads.push(payload);
          return {
            viewName: "tbl_ntfs_1000_rx1",
            baseTable: "tbl_ntfs_1000",
            sqlDdl: "CREATE OR REPLACE VIEW \"tbl_ntfs_1000_rx1\" AS SELECT *",
            newColumns: ["FullPath", "SI_Times.AccessedTime"],
            hasUnmatchedCol: true,
            schema: derivedSchema.toJSON(),
          };
        }
        return {};
      },
      async () => {
        await actions.applyColumnExtraction(
          {
            mode: "simple",
            targetCol: "NtfsMetadata",
            formatType: "json",
            fieldMappings: [
              {
                sourceKeyOrIdx: "FullPath",
                outputColName: "FullPath",
                colType: "VARCHAR",
                enabled: true,
                jsonPath: "$.FullPath",
              },
              {
                sourceKeyOrIdx: "SI_Times.AccessedTime",
                outputColName: "SI_Times.AccessedTime",
                colType: "TIMESTAMP",
                enabled: true,
                jsonPath: "$.SI_Times.AccessedTime",
              },
            ],
          },
          stateRef
        );
      }
    );

    assert.strictEqual(capturedPayloads.length, 1);
    const req = capturedPayloads[0];
    assert.strictEqual(req.mode.kind, "delimiter");
    assert.strictEqual(req.mode.formatType, "json");
    assert.strictEqual(req.mode.mappings.length, 2);
    assert.strictEqual(req.mode.mappings[0].jsonPath, "$.FullPath");
    assert.strictEqual(req.mode.mappings[1].jsonPath, "$.SI_Times.AccessedTime");
    assert.strictEqual(req.mode.mappings[1].colType, "TIMESTAMP");

    const st = oneref.mutableGet(stateRef);
    const updatedTab = st.tabs.find((t) => t.tabId === "tab_ntfs");
    assert.strictEqual(updatedTab.viewState.queryError, null, "applyColumnExtraction must clear stale queryError");
    assert.strictEqual(st.viewState.queryError, null);
    assert.strictEqual(updatedTab.uiState.appliedExtractions.length, 1);
    assert.strictEqual(
      updatedTab.uiState.appliedExtractions[0].extractionParams.fieldMappings[1].jsonPath,
      "$.SI_Times.AccessedTime"
    );
  });

  await asyncTest("2. extractionReplay preserves simple json mode, colType, and jsonPath", async () => {
    const baseSchema = makeMockSchema(["Rec", "NtfsMetadata"]);
    const derivedSchema = makeMockSchema(["Rec", "NtfsMetadata", "SI_Times.AccessedTime"]);
    const dsPath = makeDSPath("C:\\Cases\\output_1000.csv");
    const dbc = {
      sourceId: dsPath.sourceId,
      getTableName: async () => "tbl_ntfs_1000",
    };

    const vs = new ViewState({
      dsPath,
      dbc,
      baseQuery: reltab.tableQuery("tbl_ntfs_1000_rx1"),
      baseSchema: derivedSchema,
      viewParams: new ViewParams({ displayColumns: ["Rec", "NtfsMetadata", "SI_Times.AccessedTime"] }),
      initialViewParams: new ViewParams({ displayColumns: ["Rec", "NtfsMetadata", "SI_Times.AccessedTime"] }),
      queryView: null,
      dataView: null,
      loadingTimer: new Timer(),
    });

    const jsonStep = {
      id: "ext_json_1",
      kind: "json",
      sourceColumn: "NtfsMetadata",
      pattern: "",
      outputColumns: ["SI_Times.AccessedTime"],
      viewName: "tbl_ntfs_1000_rx1",
      parentViewName: "tbl_ntfs_1000",
      createdAtMs: Date.now(),
      extractionParams: {
        mode: "simple",
        targetCol: "NtfsMetadata",
        formatType: "json",
        fieldMappings: [
          {
            sourceKeyOrIdx: "SI_Times.AccessedTime",
            outputColName: "SI_Times.AccessedTime",
            colType: "TIMESTAMP",
            enabled: true,
            jsonPath: "$.SI_Times.AccessedTime",
          },
        ],
      },
    };

    const tab = tabManager.createTabEntry({
      tabId: "tab_replay",
      dsPath,
      viewState: vs,
      uiState: tabManager.createDefaultTabUiState({ appliedExtractions: [jsonStep] }),
    });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([tab]),
          activeTabId: "tab_replay",
        })
      )
    );

    const replayPayloads = [];
    await withMockTauri(
      async (cmd, payload) => {
        if (cmd === "pulex:create_derived_view") {
          replayPayloads.push(payload);
          return {
            viewName: "tbl_ntfs_1000_rx1",
            baseTable: "tbl_ntfs_1000",
            newColumns: ["SI_Times.AccessedTime"],
            schema: derivedSchema.toJSON(),
          };
        }
        if (cmd === "pulex:get_table_schema") {
          return baseSchema.toJSON();
        }
        return {};
      },
      async () => {
        await replayExtractionChain(stateRef, "tab_replay", [jsonStep]);
      }
    );

    assert.strictEqual(replayPayloads.length, 1);
    const payload = replayPayloads[0];
    assert.strictEqual(payload.mode.kind, "delimiter", "simple json step must replay as delimiter, not nestedJson");
    assert.strictEqual(payload.mode.formatType, "json");
    assert.strictEqual(payload.mode.mappings[0].colType, "TIMESTAMP");
    assert.strictEqual(payload.mode.mappings[0].jsonPath, "$.SI_Times.AccessedTime");
  });

  test("3. SimpleParsePanel, NestedJsonPanel, and RegexDialog forward jsonPath and guard SQL previews", () => {
    const simpleSrc = readRel("src/components/parse/SimpleParsePanel.tsx");
    const nestedSrc = readRel("src/components/parse/NestedJsonPanel.tsx");
    const regexSrc = readRel("src/components/RegexDialog.tsx");

    assert.ok(
      simpleSrc.includes("json_valid(") && simpleSrc.includes("CAST(${targetCol} AS VARCHAR)"),
      "SimpleParsePanel.tsx JSON/arr SQL preview must guard with json_valid(CAST(... AS VARCHAR))"
    );
    assert.ok(
      nestedSrc.includes("json_valid(") && nestedSrc.includes("CAST(${safeSrc} AS VARCHAR)"),
      "NestedJsonPanel.tsx SQL preview must guard with json_valid(CAST(... AS VARCHAR))"
    );
    assert.ok(
      regexSrc.includes("jsonPath: r.jsonPath"),
      "RegexDialog.tsx handleApply must forward r.jsonPath"
    );
  });

  console.log(`\nSummary: ${passCount} passed, ${failCount} failed`);
  if (failCount > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
