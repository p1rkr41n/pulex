/**
 * test_stage1_stage2_hardening.js
 *
 * Black-Box & Regression Gate Suite for Pulex v3.0.4 Stage 1 & Stage 2 Hardening:
 * - CellLineCalculator: MAX_MEASURE_CHARS=4000, MAX_MEASURE_LINES=22, <10ms on 100KB single-line token
 * - ForensicDecoder: thin IPC wrapper (MAX_DECODE_INPUT_CHARS=4096, MAX_DECODE_TOKENS=20) & Rust forensic_decoder.rs
 * - 200-Column Hard Cap (actions.ts, ColumnSelector.tsx, view_planner.rs) & >120-row virtualization
 * - FilterEditorRow.tsx memoization, lazy distinct loading, >80-option virtualization & neutral styles
 * - PivotSidebar.tsx collapsed short-circuit & Footer.tsx 180ms filter debounce + flush + unmount cleanup
 * - TauriHostAdapter.openExternal routing exclusively via toad:open_url & offline config defaults
 * - Stage 2 dead code removal (legacy dialects, toSql.ts, MessagePortTransport, encodeTableRepArrow, new Function)
 * - English-only public language policy (zero Vietnamese diacritics)
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const WORKSPACE_ROOT = path.resolve(__dirname, "..");

const ALIAS_MAP = {
  reltab: path.resolve(WORKSPACE_ROOT, "packages/reltab/dist/reltab.js"),
  aggtree: path.resolve(WORKSPACE_ROOT, "packages/aggtree/src/aggtree.ts"),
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

const React = require("react");
const ReactDOMServer = require("react-dom/server");
const { DndProvider } = require("react-dnd");
const { HTML5Backend } = require("react-dnd-html5-backend");
const oneref = require("oneref");
const reltab = require("reltab");

const {
  calculateLineCount,
  MAX_MEASURE_CHARS,
  MAX_MEASURE_LINES,
} = require(path.resolve(WORKSPACE_ROOT, "src/utils/CellLineCalculator.ts"));
const {
  MAX_DECODE_INPUT_CHARS,
  MAX_DECODE_TOKENS,
  hasTauriIpc,
  decodeForensicValue,
  decodeBase64Utf16LE,
  decodeBase64Utf8,
  decodeUrl,
  defangIoC,
  scanForensicCapabilitiesBatch,
  detectForensicCapabilities,
} = require(path.resolve(WORKSPACE_ROOT, "src/utils/ForensicDecoder.ts"));
const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
const { PivotSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/PivotSidebar.tsx"));
const { TauriHostAdapter } = require(path.resolve(
  WORKSPACE_ROOT,
  "packages/host-bridge/src/TauriHostAdapter.ts"
));
const environ = require(path.resolve(WORKSPACE_ROOT, "packages/reltab/src/util/environ.ts"));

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

function makeWideSchema(colCount) {
  const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
  const cols = [];
  const meta = {};
  for (let i = 0; i < colCount; i++) {
    const c = `col_${String(i).padStart(3, "0")}`;
    cols.push(c);
    meta[c] = { displayName: `Col ${i}`, columnType: strType };
  }
  return new reltab.Schema(reltab.DuckDBDialect, cols, meta);
}

function makeStateRefWithCols(colCount, initialVisibleCount) {
  const baseSchema = makeWideSchema(colCount);
  const displayColumns = baseSchema.columns.slice(0, initialVisibleCount);
  const viewParams = new ViewParams({ displayColumns });
  const baseQuery = reltab.tableQuery("tbl_wide");
  const viewState = new ViewState({
    dbc: null,
    baseSchema,
    baseQuery,
    viewParams,
    initialViewParams: viewParams,
    pageSize: 1000,
  });
  const appState = new AppState({ viewState });
  const stateRef = oneref.mkRef(appState);
  return { stateRef, baseSchema };
}

async function runStage1Stage2HardeningTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX v3.0.4 STAGE 1 & STAGE 2 HARDENING VERIFICATION GATE SUITE   ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  console.log(`${BOLD}${YELLOW}--- SECTION 1: CellLineCalculator Bounded Measurement & Speed ---${RESET}`);

  test("1.1 CellLineCalculator exports MAX_MEASURE_CHARS=4000 and MAX_MEASURE_LINES=22", () => {
    assert.strictEqual(MAX_MEASURE_CHARS, 4000);
    assert.strictEqual(MAX_MEASURE_LINES, 22);
  });

  test("1.2 CellLineCalculator 100KB single-line token finishes in < 10ms and caps at 22 lines", () => {
    const hugeSingleLine = "X".repeat(100 * 1024);
    const t0 = performance.now();
    const lines = calculateLineCount(hugeSingleLine, 120);
    const elapsedMs = performance.now() - t0;

    assert.strictEqual(lines, MAX_MEASURE_LINES, "100KB single-line token must cap at MAX_MEASURE_LINES (22)");
    assert.ok(elapsedMs < 10, `100KB calculation took ${elapsedMs.toFixed(2)}ms (expected < 10ms)`);

    const manyNewlines = Array(60).fill("row_line").join("\n");
    assert.strictEqual(calculateLineCount(manyNewlines, 200), MAX_MEASURE_LINES);
    assert.strictEqual(calculateLineCount("short text", 200), 1);
    assert.strictEqual(calculateLineCount("a\nb\nc", 200), 3);

    const calcSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/utils/CellLineCalculator.ts"),
      "utf8"
    );
    assert.ok(
      !calcSrc.includes("ctx.measureText(word[i])"),
      "CellLineCalculator must not run per-character ctx.measureText(word[i]) loops"
    );
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: ForensicDecoder Thin IPC Wrapper & Rust Offload ---${RESET}`);

  test("2.1 ForensicDecoder.ts retains thin TS contracts/IPC wrappers and removes heavy JS decoder logic", () => {
    assert.strictEqual(MAX_DECODE_INPUT_CHARS, 4096);
    assert.strictEqual(MAX_DECODE_TOKENS, 20);
    assert.strictEqual(detectForensicCapabilities, undefined, "detectForensicCapabilities must be removed from ForensicDecoder.ts");
    assert.strictEqual(typeof hasTauriIpc, "function");
    assert.strictEqual(typeof decodeForensicValue, "function");
    assert.strictEqual(typeof decodeBase64Utf16LE, "function");
    assert.strictEqual(typeof decodeBase64Utf8, "function");
    assert.strictEqual(typeof decodeUrl, "function");
    assert.strictEqual(typeof defangIoC, "function");
    assert.strictEqual(typeof scanForensicCapabilitiesBatch, "function");

    const decoderSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/utils/ForensicDecoder.ts"),
      "utf8"
    );
    const forbiddenPatterns = [
      "new TextDecoder(",
      "UTF16LE_DECODER",
      "UTF8_DECODER",
      "Buffer.from(",
      "atob(",
      "decodeURIComponent(",
      "detectForensicCapabilities",
    ];
    for (const pat of forbiddenPatterns) {
      assert.strictEqual(
        decoderSrc.includes(pat),
        false,
        `ForensicDecoder.ts must not contain heavy JS logic '${pat}'`
      );
    }
    assert.ok(decoderSrc.includes('"pulex:forensic_decode"'), "Must invoke pulex:forensic_decode");
    assert.ok(decoderSrc.includes('"pulex:forensic_scan_batch"'), "Must invoke pulex:forensic_scan_batch");
  });

  await asyncTest("2.2 ForensicDecoder thin IPC wrappers route decode & batch capability scan via __tauriMockInvoke", async () => {
    const prevMock = globalThis.__tauriMockInvoke;
    const calls = [];
    try {
      delete globalThis.__tauriMockInvoke;
      if (typeof window === "undefined") {
        assert.strictEqual(hasTauriIpc(), false);
      }

      globalThis.__tauriMockInvoke = async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "pulex:forensic_decode") {
          const map = {
            b64_utf16le: {
              success: true,
              type: "b64_utf16le",
              original: args.text,
              result: "powershell -NoP -NonI",
              label: "PowerShell UTF-16LE",
            },
            b64_utf8: {
              success: true,
              type: "b64_utf8",
              original: args.text,
              result: "Invoke-Mimikatz -DumpCreds",
              label: "Base64 (UTF-8)",
            },
            url: {
              success: true,
              type: "url",
              original: args.text,
              result: "https://evil.com/test",
              label: "URL Decoded",
            },
            defang: {
              success: true,
              type: "defang",
              original: args.text,
              result: "hxxps://evil[.]com/test",
              label: "Defanged IoC",
            },
          };
          return map[args.decodeType];
        }
        if (cmd === "pulex:forensic_scan_batch") {
          if (args.row && args.row.emptyFallback) {
            return {};
          }
          return {
            capabilities: {
              cmd: {
                canDecodeUtf16LE: true,
                canDecodeUtf8: false,
                canDecodeUrl: false,
                canDefang: false,
                detectedBase64Token: "cABvAHcAZQByAHMAaABlAGwAbAA=",
              },
              url: {
                canDecodeUtf16LE: false,
                canDecodeUtf8: false,
                canDecodeUrl: false,
                canDefang: true,
              },
            },
          };
        }
        throw new Error(`Unexpected IPC command: ${cmd}`);
      };

      assert.strictEqual(hasTauriIpc(), true);

      const r16 = await decodeBase64Utf16LE("cABvAHcAZQByAHMAaABlAGwAbAAgAC0ATgBvAFAAIAAtAE4AbwBuAEkA");
      assert.strictEqual(calls[0].cmd, "pulex:forensic_decode");
      assert.strictEqual(calls[0].args.decodeType, "b64_utf16le");
      assert.strictEqual(r16.success, true);
      assert.strictEqual(r16.result, "powershell -NoP -NonI");

      const r8 = await decodeBase64Utf8("SW52b2tlLU1pbWlrYXR6IC1EdW1wQ3JlZHM=");
      assert.strictEqual(calls[1].cmd, "pulex:forensic_decode");
      assert.strictEqual(calls[1].args.decodeType, "b64_utf8");
      assert.strictEqual(r8.success, true);
      assert.strictEqual(r8.result, "Invoke-Mimikatz -DumpCreds");

      const rUrl = await decodeUrl("https%3A%2F%2Fevil.com%2Ftest");
      assert.strictEqual(calls[2].cmd, "pulex:forensic_decode");
      assert.strictEqual(calls[2].args.decodeType, "url");
      assert.strictEqual(rUrl.result, "https://evil.com/test");

      const rDefang = await defangIoC("https://evil.com/test");
      assert.strictEqual(calls[3].cmd, "pulex:forensic_decode");
      assert.strictEqual(calls[3].args.decodeType, "defang");
      assert.strictEqual(rDefang.result, "hxxps://evil[.]com/test");

      const rowCaps = await scanForensicCapabilitiesBatch({
        cmd: "powershell -enc cABvAHcAZQByAHMAaABlAGwAbAA=",
        url: "https://evil.com/test",
        _internal: "ignored",
      });
      assert.strictEqual(calls[4].cmd, "pulex:forensic_scan_batch");
      assert.strictEqual(calls[4].args.row.url, "https://evil.com/test");
      assert.strictEqual(rowCaps.cmd.canDecodeUtf16LE, true);
      assert.strictEqual(rowCaps.url.canDefang, true);

      const emptyCaps = await scanForensicCapabilitiesBatch({ emptyFallback: true });
      assert.deepStrictEqual(emptyCaps, {});
    } finally {
      if (prevMock === undefined) {
        delete globalThis.__tauriMockInvoke;
      } else {
        globalThis.__tauriMockInvoke = prevMock;
      }
    }
  });

  test("2.3 EventDetailSidebar.tsx, forensic_decoder.rs & view_planner.rs enforce 1-batch-per-event IPC and _forensicCaps", () => {
    const sidebarSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/EventDetailSidebar.tsx"),
      "utf8"
    );
    assert.strictEqual(
      sidebarSrc.includes("detectForensicCapabilities("),
      false,
      "EventDetailSidebar.tsx must not run synchronous per-column detectForensicCapabilities()"
    );
    assert.ok(sidebarSrc.includes("_forensicCaps"), "EventDetailSidebar.tsx must consume precomputed _forensicCaps");
    assert.ok(sidebarSrc.includes("if (isLoadingFullRow)"), "EventDetailSidebar.tsx must guard batch scan on !isLoadingFullRow");
    assert.ok(sidebarSrc.includes("scanForensicCapabilitiesBatch("), "EventDetailSidebar.tsx must call scanForensicCapabilitiesBatch once per row");
    assert.ok(sidebarSrc.includes("decodeForensicValue("), "EventDetailSidebar.tsx must call async decodeForensicValue on click");
    assert.ok(
      sidebarSrc.includes("setCapsByCid({})") && sidebarSrc.includes("setActiveDecoded({})"),
      "EventDetailSidebar.tsx must clear capsByCid and activeDecoded on row switch"
    );

    const rustDecoderPath = path.resolve(WORKSPACE_ROOT, "src-tauri/src/engine/forensic_decoder.rs");
    assert.ok(fs.existsSync(rustDecoderPath), "src-tauri/src/engine/forensic_decoder.rs must exist");
    const rustDecoderSrc = fs.readFileSync(rustDecoderPath, "utf8");
    assert.ok(rustDecoderSrc.includes("pub fn scan_row_capabilities("));
    assert.ok(rustDecoderSrc.includes("pub fn detect_forensic_capabilities("));
    assert.ok(rustDecoderSrc.includes("pub fn decode_by_type("));
    assert.ok(rustDecoderSrc.includes("test_forensic_decoder_bounds_and_token_caps_migrated"));

    const viewPlannerSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src-tauri/src/engine/view_planner.rs"),
      "utf8"
    );
    assert.ok(
      viewPlannerSrc.includes("attach_forensic_caps") &&
        viewPlannerSrc.includes('"_forensicCaps"') &&
        viewPlannerSrc.includes("forensic_decoder::scan_row_capabilities"),
      "view_planner.rs must attach _forensicCaps using forensic_decoder::scan_row_capabilities"
    );
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: 200-Column Hard Cap & Virtualization ---${RESET}`);

  test("3.1 src/actions.ts exports DEFAULT_VISIBLE_COLS=100, MAX_VISIBLE_DISPLAY_COLS=200 & enforces cap", () => {
    assert.strictEqual(actions.DEFAULT_VISIBLE_COLS, 100);
    assert.strictEqual(actions.MAX_VISIBLE_DISPLAY_COLS, 200);
    assert.strictEqual(typeof actions.setDisplayColumns, "function");
    assert.strictEqual(typeof actions.showAllColumns, "function");

    const { stateRef, baseSchema } = makeStateRefWithCols(250, 100);
    const all250 = baseSchema.columns;

    // 1. setDisplayColumns clamps >200 to 200
    actions.setDisplayColumns(all250, stateRef);
    assert.strictEqual(oneref.mutableGet(stateRef).viewState.viewParams.displayColumns.length, 200);
    assert.strictEqual(oneref.mutableGet(stateRef).viewState.viewParams.displayColumns[199], "col_199");

    // 2. toggleShown blocks adding column #201 when 200 are shown
    actions.toggleShown("col_200", stateRef);
    let curCols = oneref.mutableGet(stateRef).viewState.viewParams.displayColumns;
    assert.strictEqual(curCols.length, 200, "Must block adding 201st column");
    assert.strictEqual(curCols.includes("col_200"), false);

    // 3. toggleShown allows unchecking an existing column when at 200
    actions.toggleShown("col_000", stateRef);
    curCols = oneref.mutableGet(stateRef).viewState.viewParams.displayColumns;
    assert.strictEqual(curCols.length, 199, "Unchecking at 200 must succeed");
    assert.strictEqual(curCols.includes("col_000"), false);

    // 4. showAllColumns selects first 200 on 250-col schema
    actions.showAllColumns(all250, stateRef);
    curCols = oneref.mutableGet(stateRef).viewState.viewParams.displayColumns;
    assert.strictEqual(curCols.length, 200);

    // 5. toggleAllShown on >200-col schema when 200 are shown toggles ALL OFF (fixes >200 toggle-off bug)
    actions.toggleAllShown(stateRef);
    curCols = oneref.mutableGet(stateRef).viewState.viewParams.displayColumns;
    assert.strictEqual(curCols.length, 0, "toggleAllShown when 200/250 shown must clear to 0");

    // Calling toggleAllShown when 0 are shown selects 200
    actions.toggleAllShown(stateRef);
    curCols = oneref.mutableGet(stateRef).viewState.viewParams.displayColumns;
    assert.strictEqual(curCols.length, 200);

    // 6. applyColumnsChanges and setColumnOrder clamp >200 to 200
    actions.applyColumnsChanges(all250, [], [], stateRef);
    assert.strictEqual(oneref.mutableGet(stateRef).viewState.viewParams.displayColumns.length, 200);

    actions.setColumnOrder([...all250].reverse(), stateRef);
    curCols = oneref.mutableGet(stateRef).viewState.viewParams.displayColumns;
    assert.strictEqual(curCols.length, 200);
    assert.strictEqual(curCols[0], "col_249");
  });

  test("3.2 ColumnSelector.tsx enforces 200-col cap, O(1) Set lookups & >120-row inline virtualization", () => {
    const colSelSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/ColumnSelector.tsx"),
      "utf8"
    );
    assert.ok(colSelSrc.includes("MAX_VISIBLE_DISPLAY_COLS"), "ColumnSelector must import MAX_VISIBLE_DISPLAY_COLS");
    assert.ok(colSelSrc.includes("new Set<string>"), "ColumnSelector must use O(1) Set<string> lookups");
    assert.ok(colSelSrc.includes("disabled={showDisabled}"), "ColumnSelector must disable unchecked checkboxes at >=200");
    assert.ok(colSelSrc.includes("const VIRTUALIZE_THRESHOLD = 120;"), "ColumnSelector must virtualize when > 120 rows");
    assert.ok(colSelSrc.includes("const ROW_HEIGHT_PX = 28;"), "ColumnSelector must use ROW_HEIGHT_PX = 28");
    assert.ok(colSelSrc.includes("overflowY: \"auto\"") || colSelSrc.includes("overflowY: 'auto'"), "ColumnSelector virtualization must use inline overflowY style");
    assert.ok(colSelSrc.includes("col-row-"), "ColumnSelector must preserve search-jump row IDs");
  });

  test("3.3 view_planner.rs defines MAX_VISIBLE_DISPLAY_COLS = 200 and clamps display_columns", () => {
    const plannerSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src-tauri/src/engine/view_planner.rs"),
      "utf8"
    );
    assert.ok(
      plannerSrc.includes("pub const MAX_VISIBLE_DISPLAY_COLS: usize = 200;"),
      "view_planner.rs must define MAX_VISIBLE_DISPLAY_COLS = 200"
    );
    assert.ok(
      plannerSrc.includes("display_columns.len() > MAX_VISIBLE_DISPLAY_COLS") &&
        plannerSrc.includes("&display_columns[..MAX_VISIBLE_DISPLAY_COLS]"),
      "view_planner.rs must truncate display_columns > MAX_VISIBLE_DISPLAY_COLS"
    );
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: FilterEditorRow, PivotSidebar & Footer Guards ---${RESET}`);

  test("4.1 FilterEditorRow.tsx uses React.memo, useMemo(colOptions), lazy distinct loading, virtualized MenuList (>80) & neutral styles", () => {
    const src = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/FilterEditorRow.tsx"),
      "utf8"
    );
    assert.ok(
      /React\.memo\(/.test(src) || /memo\(/.test(src),
      "FilterEditorRow must be wrapped in React.memo"
    );
    assert.ok(
      /const colOptions[\s\S]{0,80}useMemo\(/.test(src),
      "FilterEditorRow must memoize colOptions with useMemo"
    );
    assert.strictEqual(
      /useEffect\(\(\)\s*=>\s*\{[\s\S]{0,400}getOrLoadDistinctValues/.test(src),
      false,
      "FilterEditorRow must NOT eagerly call getOrLoadDistinctValues inside mount useEffect"
    );
    assert.ok(
      src.includes("getOrLoadDistinctValues") && (src.includes("onFocus") || src.includes("onMenuOpen")),
      "FilterEditorRow must lazy-load distinct values on focus/open"
    );
    assert.ok(
      src.includes("MenuList") && /80/.test(src),
      "FilterEditorRow must virtualize Select MenuList when options exceed 80"
    );

    const stylesIdx = src.indexOf("const colSelectStyles");
    assert.ok(stylesIdx !== -1, "FilterEditorRow must define colSelectStyles");
    const controlSlice = src.slice(stylesIdx, stylesIdx + 900);
    assert.ok(controlSlice.includes("--md-sys-color-"), "FilterEditorRow must preserve M3 CSS vars");
    assert.strictEqual(
      /#137cbd/i.test(controlSlice),
      false,
      "FilterEditorRow colSelectStyles control focus/hover slice must contain zero #137cbd blue"
    );
    const menuListIdx = src.indexOf("VirtualizedMenuList");
    if (menuListIdx !== -1) {
      assert.strictEqual(
        /#137cbd/i.test(src.slice(menuListIdx, menuListIdx + 1800)),
        false,
        "FilterEditorRow VirtualizedMenuList must contain zero #137cbd blue"
      );
    }
  });

  test("4.2 PivotSidebar.tsx short-circuits collapsed render and renders unified Columns panel (<= 3 tabs, no Additional properties / Displayed columns)", () => {
    const schema = makeWideSchema(5);
    const vp = new ViewParams({ displayColumns: schema.columns });
    const { stateRef } = makeStateRefWithCols(5, 5);

    const collapsedHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(PivotSidebar, {
        expanded: false,
        schema,
        viewParams: vp,
        delayedCalcMode: false,
        embedded: false,
        stateRef,
      })
    );
    assert.ok(collapsedHtml.includes("sidebar"), "Collapsed PivotSidebar must render Sidebar shell");
    assert.strictEqual(collapsedHtml.includes("column-selector-wrapper"), false, "Collapsed PivotSidebar must NOT mount ColumnSelector");
    assert.strictEqual(collapsedHtml.includes("pulex-columns-panel"), false, "Collapsed PivotSidebar must NOT mount unified Columns panel");
    assert.strictEqual(collapsedHtml.includes("ColumnsPanelTabs"), false, "Collapsed PivotSidebar must NOT mount ColumnsPanelTabs");
    assert.strictEqual(/additional properties/i.test(collapsedHtml), false, "Collapsed PivotSidebar must NOT contain Additional properties");
    assert.strictEqual(/displayed columns/i.test(collapsedHtml), false, "Collapsed PivotSidebar must NOT contain Displayed columns");

    const expandedHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(
        DndProvider,
        { backend: HTML5Backend },
        React.createElement(PivotSidebar, {
          expanded: true,
          schema,
          viewParams: vp,
          delayedCalcMode: false,
          embedded: false,
          stateRef,
        })
      )
    );
    assert.ok(expandedHtml.includes("pulex-columns-panel"), "Expanded PivotSidebar must mount unified .pulex-columns-panel");
    assert.ok(expandedHtml.includes("column-selector-wrapper"), "Expanded PivotSidebar must mount ColumnSelector");
    assert.strictEqual(expandedHtml.includes("Column histograms"), false, "Expanded PivotSidebar must NOT render Column histograms");
    assert.strictEqual(expandedHtml.includes("Global totals row"), false, "Expanded PivotSidebar must NOT render Global totals row");
    assert.strictEqual(expandedHtml.includes("pulex-columns-options-strip"), false, "Expanded PivotSidebar must NOT render .pulex-columns-options-strip");
    assert.strictEqual(/additional properties/i.test(expandedHtml), false, "Expanded PivotSidebar must NOT render Additional properties");
    assert.strictEqual(expandedHtml.includes("Displayed columns"), false, "Expanded PivotSidebar must NOT render Displayed columns");

    assert.strictEqual(expandedHtml.includes("ColumnsPanelTabs"), false, "Expanded PivotSidebar must NOT render ColumnsPanelTabs");
    assert.strictEqual(expandedHtml.includes("Pivot &amp; Sort"), false, "Expanded PivotSidebar must NOT render Pivot & Sort tab");
    assert.strictEqual(expandedHtml.includes("Agg &amp; Format"), false, "Expanded PivotSidebar must NOT render Agg & Format tab");
    assert.strictEqual(expandedHtml.includes("Pivot columns"), false, "Expanded PivotSidebar must NOT render Pivot columns panel");
    assert.strictEqual(expandedHtml.includes("Sort columns"), false, "Expanded PivotSidebar must NOT render Sort columns panel");
    assert.strictEqual(expandedHtml.includes("Aggregation functions"), false, "Expanded PivotSidebar must NOT render Aggregation functions panel");
    assert.strictEqual(expandedHtml.includes("Format properties"), false, "Expanded PivotSidebar must NOT render Format properties panel");
    const roleTabMatches = expandedHtml.match(/role="tab"/g) || [];
    assert.strictEqual(roleTabMatches.length, 0, "Expanded PivotSidebar must render zero tabs (single unified Columns panel)");
  });

  test("4.3 FilterEditor/FilterDrawer enforces 180ms live-filter debounce, immediate flush on Apply, and unmount cleanup", () => {
    const footerSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"),
      "utf8"
    );
    const filterEditorSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"),
      "utf8"
    );
    const debounceHostSrc = footerSrc.includes("FILTER_DEBOUNCE_MS = 180")
      ? footerSrc
      : filterEditorSrc;
    assert.ok(
      debounceHostSrc.includes("FILTER_DEBOUNCE_MS = 180"),
      "Footer.tsx or FilterEditor.tsx must define 180ms filter debounce (FILTER_DEBOUNCE_MS = 180)"
    );
    assert.ok(
      debounceHostSrc.includes("clearPendingDebounce"),
      "FilterDrawer/FilterEditor must clear pending debounce timer"
    );
    assert.ok(
      /handleFilterApply[\s\S]{0,200}clearPendingDebounce\(\)/.test(debounceHostSrc),
      "handleFilterApply must flush immediately and clear pending debounce"
    );
    assert.ok(
      /useEffect\(\(\)\s*=>\s*\{\s*return\s*\(\)\s*=>\s*\{\s*clearPendingDebounce\(\)/.test(debounceHostSrc),
      "FilterDrawer/FilterEditor must clear debounce timer on unmount"
    );
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: TauriHostAdapter Security & Config Defaults ---${RESET}`);

  await asyncTest("5.1 TauriHostAdapter.openExternal routes exclusively via toad:open_url and offline config defaults temp_cleanup=false, max_cache_gb=10.0", async () => {
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/host-bridge/src/TauriHostAdapter.ts"),
      "utf8"
    );
    assert.strictEqual(
      adapterSrc.includes("plugin:opener|open_url"),
      false,
      "TauriHostAdapter must NOT bypass backend URL guard via plugin:opener|open_url"
    );
    assert.strictEqual(
      adapterSrc.includes("window.open("),
      false,
      "TauriHostAdapter must NOT fall back to window.open"
    );

    const adapter = new TauriHostAdapter();
    const calls = [];
    const prevMock = globalThis.__tauriMockInvoke;
    globalThis.__tauriMockInvoke = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "toad:get_config") {
        throw new Error("offline fallback");
      }
      return null;
    };

    try {
      await adapter.openExternal("https://example.com/docs");
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].cmd, "toad:open_url");
      assert.deepStrictEqual(calls[0].args, { url: "https://example.com/docs" });

      const fallbackCfg = await adapter.getConfig();
      assert.strictEqual(fallbackCfg.system.temp_cleanup, false);
      assert.strictEqual(fallbackCfg.system.max_cache_gb, 10.0);
    } finally {
      if (prevMock === undefined) {
        delete globalThis.__tauriMockInvoke;
      } else {
        globalThis.__tauriMockInvoke = prevMock;
      }
    }
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 6: Stage 2 Dead Code Cleanup & CSP-Safe Environ ---${RESET}`);

  test("6.1 Deleted Stage 2 files are absent and zero imports remain across src/, packages/, tests/", () => {
    const deletedPaths = [
      "packages/reltab/src/dialects/BigQueryDialect.ts",
      "packages/reltab/src/dialects/PrestoDialect.ts",
      "packages/reltab/src/dialects/SnowflakeDialect.ts",
      "packages/reltab/src/dialects/SQLiteDialect.ts",
      "packages/reltab/src/toSql.ts",
    ];
    for (const rel of deletedPaths) {
      assert.strictEqual(
        fs.existsSync(path.resolve(WORKSPACE_ROOT, rel)),
        false,
        `Stage 2 deleted file must not exist: ${rel}`
      );
    }

    const forbiddenRefRegex =
      /\b(BigQueryDialect|PrestoDialect|SnowflakeDialect|SQLiteDialect)\b|from\s+["']\.\/toSql["']|require\(["']\.\/toSql["']\)/;
    const scanDirs = ["src", "packages", "tests"];
    const exts = new Set([".ts", ".tsx", ".js", ".cjs"]);
    const hits = [];

    function walk(dir) {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (
          exts.has(path.extname(entry.name)) &&
          entry.name !== "test_stage1_stage2_hardening.js"
        ) {
          const content = fs.readFileSync(full, "utf8");
          if (forbiddenRefRegex.test(content)) {
            hits.push(path.relative(WORKSPACE_ROOT, full));
          }
        }
      }
    }

    for (const d of scanDirs) {
      walk(path.resolve(WORKSPACE_ROOT, d));
    }
    assert.deepStrictEqual(hits, [], `Found stale Stage 2 dialect/toSql references in: ${hits.join(", ")}`);
  });

  test("6.2 environ.ts is CSP-safe (zero new Function) and Stage 2 protocol/server cleanup is intact", () => {
    const environSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/reltab/src/util/environ.ts"),
      "utf8"
    );
    assert.strictEqual(environSrc.includes("new Function("), false, "environ.ts must have zero new Function(");
    assert.strictEqual(environ.isNode(), true);
    assert.strictEqual(environ.isBrowser(), false);
    assert.strictEqual(environ.isElectron(), false);
    assert.strictEqual(environ.isJsDom(), false);

    const toadviewerSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/toadviewer.ts"), "utf8");
    const hybridSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/reltab/src/remote/hybridProtocol.ts"),
      "utf8"
    );
    const connSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/reltab/src/remote/Connection.ts"),
      "utf8"
    );
    const serverSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/reltab/src/remote/server.ts"),
      "utf8"
    );

    assert.strictEqual(toadviewerSrc.includes("encodeTableRepArrow"), false, "toadviewer.ts must not export encodeTableRepArrow");
    assert.strictEqual(hybridSrc.includes("encodeTableRepArrow"), false, "hybridProtocol.ts must not contain encodeTableRepArrow");
    assert.strictEqual(connSrc.includes("MessagePortTransport"), false, "Connection.ts must not contain MessagePortTransport");
    assert.strictEqual(serverSrc.includes("dispatchEngineCommand"), false, "server.ts must not contain dispatchEngineCommand");
    assert.strictEqual(typeof reltab.LocalReltabConnection, "function");
    assert.strictEqual(typeof reltab.getConnection, "function");
    assert.strictEqual(typeof reltab.getDataSources, "function");
    assert.strictEqual(reltab.getDefaultDialect(), reltab.DuckDBDialect);
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 7: English-Only Policy ---${RESET}`);

  test("7.1 Zero Vietnamese diacritics in all Stage 1 / Stage 2 files and tests", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const filesToCheck = [
      "src/actions.ts",
      "src/components/ColumnSelector.tsx",
      "src/components/FilterEditorRow.tsx",
      "src/components/PivotSidebar.tsx",
      "src/components/Footer.tsx",
      "src/utils/CellLineCalculator.ts",
      "src/utils/ForensicDecoder.ts",
      "src/components/EventDetailSidebar.tsx",
      "src-tauri/src/engine/forensic_decoder.rs",
      "src-tauri/src/engine/view_planner.rs",
      "src/toadviewer.ts",
      "packages/host-bridge/src/IHostBridge.ts",
      "packages/host-bridge/src/TauriHostAdapter.ts",
      "packages/reltab/src/defs.ts",
      "packages/reltab/src/dialectRegistry.ts",
      "packages/reltab/src/util/environ.ts",
      "packages/reltab/src/remote/Connection.ts",
      "packages/reltab/src/remote/hybridProtocol.ts",
      "packages/reltab/src/remote/server.ts",
      "tests/test_wide_table_protection.js",
      "src-tauri/tests/adversarial_m4_stress_tests.rs",
      "src-tauri/tests/workspace_commands_tests.rs",
      "src-tauri/tests/adversarial_m2_tests.rs",
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      assert.strictEqual(vnRegex.test(content), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Stage 1 & 2 Hardening Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runStage1Stage2HardeningTests();
}

module.exports = { runStage1Stage2HardeningTests };
