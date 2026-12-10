/**
 * test_stage3_rust_offload.js
 *
 * Black-Box Acceptance & Regression Suite for Pulex v3.0.4 Stage 3 Rust-Offload (R1-R5):
 * 1. R1: pulex:get_column_histograms 1-IPC path, packages/reltab dead-code cleanup & FilterExp preservation, zero temp rust/ or .node artifacts.
 * 2. R2: VPivotTree/vpivot & requestQueryView/requestDataView retirement, preserved helpers,
 *        QueryView.viewRequest + main.tsx export payload, AppPane handleExpandEvent + !isPivoted + 20-entry LRU.
 * 3. R3: pulex:open_table_view 1-IPC cold open, isContainer guard, PivotRequester zero-refetch adoption
 *        across 1st and 2nd file switches, event-driven MultipleLoadingManager.ts (no setInterval/startPollingLoop,
 *        no-op stopPollingLoop, RAM micro-cache constants, toad:ingest_* + CANCELLED + syncFromBackendQueue).
 * 4. R4: knownFilterRowCount pagination in PivotRequester.sendDataRequest vs null on filter/query change.
 * 5. R5: English-only hygiene (zero Vietnamese diacritics in all Stage 3 files).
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

const React = require("react");
const ReactDOMClient = require("react-dom/client");
require("@blueprintjs/core");
const arrow = require("@apache-arrow/es2015-cjs");
const oneref = require("oneref");
const reltab = require("reltab");
const aggtree = require("aggtree");
const PivotRequesterMod = require(path.resolve(WORKSPACE_ROOT, "src/PivotRequester.ts"));
const {
  PivotRequester,
  setAutoSortMaxRows,
  getAutoSortMaxRows,
} = PivotRequesterMod;
const { QueryView } = require(path.resolve(WORKSPACE_ROOT, "src/QueryView.ts"));
const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
const {
  MultipleLoadingManager,
  MAX_FIRST_PAGE_CACHE_BYTES,
  MAX_SINGLE_CACHE_ENTRY_BYTES,
  MAX_FIRST_PAGE_CACHE_ENTRIES,
  estimateTableRepBytes,
} = require(path.resolve(WORKSPACE_ROOT, "src/MultipleLoadingManager.ts"));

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

function makeSchema(colSpecs) {
  const meta = {};
  const cols = [];
  for (const spec of colSpecs) {
    const cid = typeof spec === "string" ? spec : spec.cid;
    const typeName =
      typeof spec === "string"
        ? cid === "Rec" || cid === "id" || cid === "amount"
          ? reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName
          : reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName
        : spec.typeName;
    const displayName = typeof spec === "string" ? cid : spec.displayName || cid;
    cols.push(cid);
    meta[cid] = { displayName, columnType: typeName };
  }
  return new reltab.Schema(reltab.DuckDBDialect, cols, meta);
}

function makeArrowStream(columnsObj, metadataEntries) {
  const tbl = new arrow.Table(columnsObj);
  const metaMap = new Map(metadataEntries);
  const schemaWithMeta = new arrow.Schema(tbl.schema.fields, metaMap);
  const tblWithMeta = new arrow.Table(schemaWithMeta, tbl.batches);
  return arrow.tableToIPC(tblWithMeta, "stream");
}

function makeRemoteDbc(resourceId = "C:\\data\\events.csv", overrides = {}) {
  const dbc = Object.create(reltab.RemoteDataSourceConnection.prototype);
  dbc.sourceId = { providerName: "localfs", resourceId };
  dbc.tconn = {};
  dbc.evalQuery = overrides.evalQuery || (async () => {
    throw new Error("Unexpected evalQuery call on Tauri binary path");
  });
  dbc.rowCount = overrides.rowCount || (async () => 0);
  dbc.getColumnStatsMap = overrides.getColumnStatsMap || (async () => {
    throw new Error("Unexpected getColumnStatsMap call when pulex:get_column_histograms succeeded");
  });
  dbc.getTableName = overrides.getTableName || (async () => "tbl_mock");
  dbc.getTableSchema = overrides.getTableSchema || (async () => makeSchema(["id", "msg"]));
  return dbc;
}

async function withTauriWindowAndMock(mockInvoke, fn) {
  const prevMock = globalThis.__tauriMockInvoke;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const prevWindow = globalThis.window;
  globalThis.__tauriMockInvoke = mockInvoke;
  globalThis.window = {
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  };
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

function createDomShim() {
  let docRef = null;
  class FakeNode {
    constructor(tag) {
      this.tagName = tag ? tag.toUpperCase() : "";
      this.nodeName = this.tagName;
      this.nodeType = 1;
      this.children = [];
      this.childNodes = this.children;
      this.attributes = {};
      this.style = {};
      this.listeners = {};
      this.className = "";
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this.classList = {
        add: () => {},
        remove: () => {},
        contains: () => false,
      };
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    }
    removeAttribute(k) {
      delete this.attributes[k];
    }
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      c.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i >= 0) this.children.splice(i, 0, c);
      else this.children.push(c);
      return c;
    }
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      c.parentNode = null;
      return c;
    }
    addEventListener(t, fn) {
      if (!this.listeners[t]) this.listeners[t] = [];
      this.listeners[t].push(fn);
    }
    removeEventListener(t, fn) {
      if (this.listeners[t]) {
        this.listeners[t] = this.listeners[t].filter((f) => f !== fn);
      }
    }
    dispatchEvent(ev) {
      if (!ev.target) ev.target = this;
      ev.currentTarget = this;
      for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev);
      return true;
    }
    focus() {}
    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
    }
    querySelectorAll() {
      return [];
    }
    querySelector() {
      return null;
    }
  }

  const doc = new FakeNode("#document");
  docRef = doc;
  doc.nodeType = 9;
  doc.documentElement = new FakeNode("html");
  doc.body = new FakeNode("body");
  doc.head = new FakeNode("head");
  doc.activeElement = doc.body;
  doc.createElement = (tag) => {
    const n = new FakeNode(tag);
    n.ownerDocument = doc;
    return n;
  };
  doc.createElementNS = (_ns, tag) => {
    const n = new FakeNode(tag);
    n.ownerDocument = doc;
    return n;
  };
  doc.createTextNode = (txt) => ({
    nodeType: 3,
    nodeValue: String(txt),
    ownerDocument: doc,
    parentNode: null,
  });
  doc.createComment = (txt) => ({
    nodeType: 8,
    nodeValue: String(txt),
    ownerDocument: doc,
    parentNode: null,
  });
  doc.getElementById = (id) => (id === "app" || id === "root" ? doc.body : null);
  return doc;
}

async function withDomShim(fn) {
  const keys = [
    "document",
    "window",
    "innerWidth",
    "navigator",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLIFrameElement",
    "SVGElement",
    "Element",
    "Node",
    "CustomEvent",
    "Event",
    "MouseEvent",
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  const prev = {};
  for (const k of keys) {
    prev[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  const doc = createDomShim();
  const FakeNode = doc.documentElement.constructor;
  const storageMap = new Map();
  const localStorageShim = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear(),
  };

  doc.defaultView = globalThis;
  globalThis.document = doc;
  globalThis.window = globalThis;
  globalThis.innerWidth = 1440;
  globalThis.navigator = { userAgent: "node" };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: localStorageShim,
  });
  globalThis.HTMLElement = FakeNode;
  globalThis.HTMLInputElement = FakeNode;
  globalThis.HTMLTextAreaElement = FakeNode;
  globalThis.HTMLSelectElement = FakeNode;
  globalThis.HTMLButtonElement = FakeNode;
  globalThis.HTMLIFrameElement = FakeNode;
  globalThis.SVGElement = FakeNode;
  globalThis.Element = FakeNode;
  globalThis.Node = FakeNode;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, opts) {
      this.type = type;
      this.detail = opts?.detail;
    }
  };
  globalThis.Event = class Event {
    constructor(type, opts = {}) {
      this.type = type;
      Object.assign(this, opts);
    }
  };
  globalThis.MouseEvent = class MouseEvent extends globalThis.Event {};
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.dispatchEvent = () => true;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);

  try {
    return await fn({
      doc,
      container,
      render(el) {
        React.act(() => {
          root.render(el);
        });
      },
    });
  } finally {
    try {
      React.act(() => {
        root.unmount();
      });
    } catch {}
    for (const k of keys) {
      if (prev[k]) {
        Object.defineProperty(globalThis, k, prev[k]);
      } else {
        delete globalThis[k];
      }
    }
  }
}

async function runStage3Tests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}         PULEX v3.0.4 STAGE 3 RUST-OFFLOAD ACCEPTANCE SUITE          ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // =========================================================================
  // SECTION 1: R1 — pulex:get_column_histograms & packages/reltab Cleanup
  // =========================================================================
  console.log(`${BOLD}${YELLOW}--- SECTION 1: R1 (pulex:get_column_histograms & reltab Cleanup) ---${RESET}`);

  await asyncTest("1.1 PivotRequester invokes pulex:get_column_histograms in 1 IPC when showColumnHistograms=true", async () => {
    const baseSchema = makeSchema(["id", "msg"]);
    const baseQuery = reltab.tableQuery("tbl_hist_1");
    const ipcBytes = makeArrowStream(
      {
        id: arrow.makeVector(new Int32Array([10, 20, 30])),
        msg: arrow.vectorFromArray(["a", "b", "c"], new arrow.Utf8()),
      },
      [
        ["toadSchema", JSON.stringify(baseSchema.toJSON())],
        [
          "pulexViewMeta",
          JSON.stringify({
            baseRowCount: 3,
            filterRowCount: 3,
            totalRowCount: 3,
            effectiveSortKey: [],
            projectedCols: ["id", "msg"],
            offset: 0,
            limit: 3,
            currentPage: 1,
            pageSize: 1000,
            isPartialCache: false,
          }),
        ],
      ]
    );

    let statsCalls = 0;
    let evalCalls = 0;
    const ipcCalls = [];
    const mockHistoMap = {
      id: {
        colId: "id",
        niceMinVal: 10,
        niceMaxVal: 30,
        binCount: 3,
        binWidth: 10,
        binData: [1, 1, 1],
        brushMinVal: 10,
        brushMaxVal: 40,
      },
    };

    const dbc = makeRemoteDbc("C:\\data\\hist.csv", {
      getColumnStatsMap: async () => {
        statsCalls++;
        return {};
      },
      evalQuery: async () => {
        evalCalls++;
        return reltab.arrowIPCToTableRep(ipcBytes);
      },
    });

    const vp = new ViewParams({
      displayColumns: ["id", "msg"],
      showColumnHistograms: true,
    });
    const stateRef = oneref.mkRef(
      new AppState({
        viewState: new ViewState({
          dbc,
          dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\data\\hist.csv" }, path: ["."] },
          baseQuery,
          baseSchema,
          viewParams: vp,
          initialViewParams: vp,
          currentPage: 1,
          pageSize: 1000,
        }),
      })
    );

    await withTauriWindowAndMock(
      async (cmd, args) => {
        ipcCalls.push({ cmd, args });
        if (cmd === "pulex:fetch_view_page") return ipcBytes;
        if (cmd === "pulex:get_column_histograms") return mockHistoMap;
        return {};
      },
      async () => {
        const pr = new PivotRequester(stateRef);
        await pr.pendingQueryRequest;

        const qv = oneref.mutableGet(stateRef).viewState.queryView;
        assert.ok(qv, "Expected queryView to be resolved");
        assert.deepStrictEqual(qv.histoMap, mockHistoMap);
        assert.strictEqual(statsCalls, 0, "Must not call rt.getColumnStatsMap");
        assert.strictEqual(evalCalls, 0, "Must not call rt.evalQuery for histograms");

        const histIpcCalls = ipcCalls.filter((c) => c.cmd === "pulex:get_column_histograms");
        assert.strictEqual(histIpcCalls.length, 1, "Expected exactly 1 pulex:get_column_histograms IPC");
        assert.deepStrictEqual(histIpcCalls[0].args.baseQuery, {
          _rep: {
            operator: "table",
            tableName: "tbl_hist_1",
          },
          expType: "QueryExp",
        });

        const vs = oneref.mutableGet(stateRef).viewState;
        if (vs?.loadingTimer?.running) vs.loadingTimer.stop();
      }
    );
  });

  test("1.2 packages/reltab deletes dead JS SQL/histogram modules, preserves FilterExp/ColumnStats, and PivotRequester removes fallback", () => {
    const mustBeAbsent = [
      "packages/reltab/src/histogram.ts",
      "packages/reltab/src/d3utils.ts",
      "packages/reltab/src/pp.ts",
      "packages/reltab/src/SQLQuery.ts",
      "packages/reltab/src/getSchema.ts",
      "packages/reltab/dist/histogram.js",
      "packages/reltab/dist/d3utils.js",
      "packages/reltab/dist/pp.js",
      "packages/reltab/dist/SQLQuery.js",
      "packages/reltab/dist/getSchema.js",
    ];
    for (const rel of mustBeAbsent) {
      assert.strictEqual(
        fs.existsSync(path.resolve(WORKSPACE_ROOT, rel)),
        false,
        `Deleted Wave 3 reltab module must be absent: ${rel}`
      );
    }

    assert.strictEqual(reltab.getColumnHistogramMap, undefined, "reltab.getColumnHistogramMap must be removed");
    assert.strictEqual(reltab.DbDataSource, undefined, "reltab.DbDataSource must be removed");
    assert.strictEqual(reltab.ppSQLQuery, undefined, "reltab.ppSQLQuery must be removed");
    assert.strictEqual(reltab.queryGetSchema, undefined, "reltab.queryGetSchema must be removed");
    assert.strictEqual(reltab.queryToSql, undefined, "reltab.queryToSql must be removed");

    assert.strictEqual(typeof reltab.FilterExp, "function");
    assert.strictEqual(typeof reltab.and, "function");
    assert.strictEqual(typeof reltab.or, "function");
    assert.strictEqual(typeof reltab.col, "function");
    assert.strictEqual(typeof reltab.constVal, "function");
    assert.ok(reltab.DuckDBDialect, "reltab.DuckDBDialect must remain exported");

    const filterSql = reltab
      .and()
      .gt(reltab.col("id"), reltab.constVal(10))
      .eq(reltab.col("msg"), reltab.constVal("ok"))
      .toSqlWhere(reltab.DuckDBDialect);
    assert.strictEqual(
      filterSql,
      '"id">10 AND "msg"=\'ok\'',
      `Unexpected synchronous FilterExp.toSqlWhere output: ${filterSql}`
    );
    const orSql = reltab
      .or()
      .eq(reltab.col("id"), reltab.constVal(1))
      .eq(reltab.col("id"), reltab.constVal(2))
      .toSqlWhere(reltab.DuckDBDialect);
    assert.strictEqual(orSql, '"id"=1 OR "id"=2', `Unexpected OR FilterExp.toSqlWhere: ${orSql}`);

    const colStatsSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/reltab/src/ColumnStats.ts"),
      "utf8"
    );
    assert.ok(colStatsSrc.includes("export interface NumericColumnHistogramData"));
    assert.ok(colStatsSrc.includes("export type ColumnHistogramMap"));
    const reltabDts = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/reltab/dist/reltab.d.ts"),
      "utf8"
    );
    assert.ok(reltabDts.includes("./ColumnStats"));
    assert.strictEqual(reltabDts.includes("./histogram"), false);

    const pivotRequesterSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/PivotRequester.ts"),
      "utf8"
    );
    assert.strictEqual(
      pivotRequesterSrc.includes("getColumnHistogramMap"),
      false,
      "src/PivotRequester.ts must contain zero getColumnHistogramMap JS fallback references"
    );

    const histogramRsPath = path.resolve(WORKSPACE_ROOT, "src-tauri/src/engine/histogram.rs");
    const queryCompilerRsPath = path.resolve(
      WORKSPACE_ROOT,
      "src-tauri/src/engine/query_compiler.rs"
    );
    assert.ok(fs.existsSync(histogramRsPath), "src-tauri/src/engine/histogram.rs must exist");
    assert.ok(fs.existsSync(queryCompilerRsPath), "src-tauri/src/engine/query_compiler.rs must exist");
    const histogramRs = fs.readFileSync(histogramRsPath, "utf8");
    const queryCompilerRs = fs.readFileSync(queryCompilerRsPath, "utf8");
    assert.ok(histogramRs.includes("NumericColumnHistogramDto"));
    assert.ok(queryCompilerRs.includes("pub struct QueryExp") || queryCompilerRs.includes("QueryExp"));
  });

  test("1.3 Zero temporary rust/ scaffold crate or stray .node addons outside node_modules/", () => {
    assert.strictEqual(
      fs.existsSync(path.resolve(WORKSPACE_ROOT, "rust")),
      false,
      "Temporary rust/ scaffold crate must be removed"
    );
    const strayNodeFiles = [];
    function scan(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".jj") {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scan(full);
        } else if (entry.name.endsWith(".node")) {
          strayNodeFiles.push(path.relative(WORKSPACE_ROOT, full));
        }
      }
    }
    scan(WORKSPACE_ROOT);
    assert.deepStrictEqual(
      strayNodeFiles,
      [],
      `Found stray .node binary artifacts: ${strayNodeFiles.join(", ")}`
    );
  });

  // =========================================================================
  // SECTION 2: R2 — Retire VPivotTree / requestQueryView, Export & Full-Row
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: R2 (VPivotTree Retirement, Export viewRequest & Full-Row LRU) ---${RESET}`);

  test("2.1 aggtree removes VPivotTree/vpivot/getBaseSchema while preserving PathTree, encodePath, decodePath", () => {
    assert.strictEqual(aggtree.VPivotTree, undefined, "aggtree.VPivotTree must be removed");
    assert.strictEqual(aggtree.vpivot, undefined, "aggtree.vpivot must be removed");
    assert.strictEqual(aggtree.getBaseSchema, undefined, "aggtree.getBaseSchema must be pruned in Group B Wave 3");
    assert.strictEqual(typeof aggtree.PathTree, "function");
    assert.strictEqual(typeof aggtree.encodePath, "function");
    assert.strictEqual(typeof aggtree.decodePath, "function");

    const aggtreeSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "packages/aggtree/src/aggtree.ts"),
      "utf8"
    );
    assert.strictEqual(aggtreeSrc.includes("VPivotTree"), false);
    assert.strictEqual(/\bexport\s+function\s+vpivot\b/.test(aggtreeSrc), false);
    assert.strictEqual(/\bexport\s+async\s+function\s+getBaseSchema\b/.test(aggtreeSrc), false);

    const encoded = aggtree.encodePath(["alpha", "50%", "sub#1"]);
    assert.deepStrictEqual(aggtree.decodePath(encoded), ["alpha", "50%", "sub#1"]);
    const pt = new aggtree.PathTree();
    assert.strictEqual(pt.isOpen(["alpha"]), false);
  });

  await asyncTest("2.2 PivotRequester retires requestQueryView/requestDataView & duplicate planning helpers, delegates to Rust view_planner, and sets viewRequest on pivot", async () => {
    const prModule = PivotRequesterMod;
    assert.strictEqual(prModule.requestQueryView, undefined);
    assert.strictEqual(prModule.requestDataView, undefined);
    assert.strictEqual(typeof PivotRequester.prototype.requestQueryView, "undefined");
    assert.strictEqual(typeof PivotRequester.prototype.requestDataView, "undefined");

    assert.strictEqual(prModule.computeProjectedColumns, undefined, "computeProjectedColumns must be deleted from PivotRequester.ts");
    assert.strictEqual(prModule.buildPrunedSchema, undefined, "buildPrunedSchema must be deleted from PivotRequester.ts");
    assert.strictEqual(prModule.findBestTimeColumn, undefined, "findBestTimeColumn must be deleted from PivotRequester.ts");
    assert.strictEqual(prModule.buildFallbackQueryView, undefined, "buildFallbackQueryView must be deleted from PivotRequester.ts");
    assert.strictEqual(typeof setAutoSortMaxRows, "function");
    assert.strictEqual(typeof getAutoSortMaxRows, "function");

    const prevAutoSort = getAutoSortMaxRows();
    try {
      setAutoSortMaxRows(12345);
      assert.strictEqual(getAutoSortMaxRows(), 12345);
    } finally {
      setAutoSortMaxRows(prevAutoSort);
    }

    const plannerRs = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src-tauri/src/engine/view_planner.rs"),
      "utf8"
    );
    assert.ok(plannerRs.includes("pub fn find_best_time_column("));
    assert.ok(plannerRs.includes("pub fn compute_projected_columns("));
    assert.ok(plannerRs.includes("pub fn build_pruned_schema("));
    assert.ok(plannerRs.includes("pub fn compute_effective_sort_key("));

    const baseSchema = makeSchema(["dept", "timeCreated", "msg"]);
    const vp = new ViewParams({
      displayColumns: ["dept", "msg"],
      vpivots: ["dept"],
    });

    const baseQuery = reltab.tableQuery("tbl_pivot_r2");
    const ipcBytes = makeArrowStream(
      {
        _pivot: arrow.vectorFromArray(["eng"], new arrow.Utf8()),
        _depth: arrow.makeVector(new Int32Array([1])),
        _isRoot: arrow.makeVector(new Uint8Array([0])),
        dept: arrow.vectorFromArray(["eng"], new arrow.Utf8()),
        msg: arrow.vectorFromArray(["ok"], new arrow.Utf8()),
      },
      [
        ["toadSchema", JSON.stringify(makeSchema(["_pivot", "_depth", "_isRoot", "dept", "msg"]).toJSON())],
        [
          "pulexViewMeta",
          JSON.stringify({
            baseRowCount: 5,
            filterRowCount: 5,
            totalRowCount: 1,
            effectiveSortKey: [],
            projectedCols: ["dept", "msg"],
            offset: 0,
            limit: 1,
            currentPage: 1,
            pageSize: 1000,
            isPartialCache: false,
          }),
        ],
      ]
    );

    const dbc = makeRemoteDbc("C:\\data\\piv.csv");
    const stateRef = oneref.mkRef(
      new AppState({
        viewState: new ViewState({
          dbc,
          dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\data\\piv.csv" }, path: ["."] },
          baseQuery,
          baseSchema,
          viewParams: vp,
          initialViewParams: vp,
          currentPage: 1,
          pageSize: 1000,
        }),
      })
    );

    await withTauriWindowAndMock(
      async (cmd) => (cmd === "pulex:fetch_view_page" ? ipcBytes : {}),
      async () => {
        const pr = new PivotRequester(stateRef);
        await pr.pendingQueryRequest;
        const qv = oneref.mutableGet(stateRef).viewState.queryView;
        assert.ok(qv && qv.viewRequest, "QueryView must attach viewRequest even when pivoted");
        assert.deepStrictEqual(qv.viewRequest.vpivots, ["dept"]);
        assert.strictEqual(qv.fullRowQuery, null, "Pivoted QueryView must keep fullRowQuery null");
        const vs = oneref.mutableGet(stateRef).viewState;
        if (vs?.loadingTimer?.running) vs.loadingTimer.stop();
      }
    );
  });

  await asyncTest("2.3 QueryView.viewRequest & main.tsx handleExportFile sends viewRequest to toad:export_file", async () => {
    const baseQuery = reltab.tableQuery("tbl_exp");
    const defaultQv = new QueryView({ baseQuery, query: baseQuery });
    assert.strictEqual(defaultQv.viewRequest, null);

    const customReq = {
      baseQuery: { operator: "table", tableName: "tbl_exp" },
      displayColumns: ["id", "msg"],
      vpivots: [],
      currentPage: 1,
      pageSize: 1000,
    };
    const qvWithReq = new QueryView({
      baseQuery,
      query: baseQuery,
      viewRequest: customReq,
    });
    assert.deepStrictEqual(qvWithReq.viewRequest, customReq);

    // Exercise main.tsx bootstrap -> capture onExportFile prop passed to AppPane -> invoke it
    const mainPath = path.resolve(WORKSPACE_ROOT, "src/main.tsx");
    const toadviewerPath = path.resolve(WORKSPACE_ROOT, "src/toadviewer.ts");
    const dataGridPath = path.resolve(WORKSPACE_ROOT, "src/components/DataGrid.tsx");
    const appToasterPath = path.resolve(WORKSPACE_ROOT, "src/appToaster.ts");

    const prevCreateRoot = ReactDOMClient.createRoot;
    const prevToadviewerCache = require.cache[toadviewerPath];
    const prevDataGridCache = require.cache[dataGridPath];
    const prevAppToasterCache = require.cache[appToasterPath];
    const prevMainCache = require.cache[mainPath];
    const prevConsole = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
    };

    let capturedOnExportFile = null;
    const exportCalls = [];

    await withDomShim(async () => {
      try {
        require.cache[dataGridPath] = {
          id: "stub-datagrid-main",
          filename: dataGridPath,
          loaded: true,
          exports: { DataGrid: () => null },
        };
        require.cache[appToasterPath] = {
          id: "stub-apptoaster-main",
          filename: appToasterPath,
          loaded: true,
          exports: { getAppToaster: () => ({ show: () => {} }) },
        };
        ReactDOMClient.createRoot = () => ({
          render(el) {
            // Unwrap React.StrictMode -> App (oneref refContainer)
            const inner = el?.props?.children;
            if (inner?.props?.onExportFile) {
              capturedOnExportFile = inner.props.onExportFile;
            }
          },
          unmount() {},
        });

        await withTauriWindowAndMock(
          async (cmd, args) => {
            if (cmd === "toad:export_file") {
              exportCalls.push(args);
            }
            if (cmd === "toad:get_config") {
              return { general: { page_size: 1000 } };
            }
            if (cmd === "toad:get_startup_args") {
              return { files: [] };
            }
            return {};
          },
          async () => {
            // Restore document on globalThis.window since withTauriWindowAndMock replaces window
            globalThis.window.document = globalThis.document;
            // Mock window.__TAURI__ so main.tsx uses TauriHostAdapter and bridge.invoke hits our mock
            globalThis.window.__TAURI__ = {
              core: {
                invoke: async (cmd, args) => globalThis.__tauriMockInvoke(cmd, args),
              },
              event: {
                listen: async () => () => {},
                emit: () => {},
              },
            };

            let capturedStateRef = null;
            const origMkRef = oneref.mkRef;
            oneref.mkRef = function (init) {
              const r = origMkRef(init);
              capturedStateRef = r;
              return r;
            };

            try {
              delete require.cache[toadviewerPath];
              delete require.cache[mainPath];
              require(mainPath);
              await new Promise((r) => setTimeout(r, 30));

              assert.strictEqual(typeof capturedOnExportFile, "function", "main.tsx must wire handleExportFile");
              assert.ok(capturedStateRef, "Expected stateRef from main.tsx bootstrap");

              const vs = new ViewState({
                dbc: makeRemoteDbc("C:\\tmp\\src.csv", {
                  rowCount: async () => 1,
                  evalQuery: async () => new reltab.TableRep(makeSchema(["id", "msg"]), [{ id: 1, msg: "a" }]),
                }),
                baseQuery,
                baseSchema: makeSchema(["id", "msg"]),
                queryView: qvWithReq,
                dataView: {
                  schema: makeSchema(["id", "msg"]),
                  totalRowCount: 1,
                  offset: 0,
                  currentPage: 1,
                  pageSize: 1000,
                  isPartialCache: false,
                  getLength: () => 1,
                  getItemCount: () => 1,
                  getItem: () => ({ id: 1, msg: "a" }),
                },
                viewParams: new ViewParams({ displayColumns: ["id", "msg"] }),
              });
              oneref.update(capturedStateRef, (st) => st.set("viewState", vs));

              await capturedOnExportFile("parquet", "C:\\tmp\\out.parquet", {
                compression: "snappy",
              });

              assert.strictEqual(exportCalls.length, 1, "Expected 1 toad:export_file invocation");
              assert.deepStrictEqual(exportCalls[0].viewRequest, customReq);
              assert.strictEqual(exportCalls[0].exportPath, "C:\\tmp\\out.parquet");

              const finalVs = oneref.mutableGet(capturedStateRef)?.viewState;
              if (finalVs?.loadingTimer?.running) finalVs.loadingTimer.stop();
            } finally {
              oneref.mkRef = origMkRef;
            }
          }
        );
      } finally {
        ReactDOMClient.createRoot = prevCreateRoot;
        console.log = prevConsole.log;
        console.info = prevConsole.info;
        console.warn = prevConsole.warn;
        console.error = prevConsole.error;
        console.debug = prevConsole.debug;
        if (prevMainCache) require.cache[mainPath] = prevMainCache;
        else delete require.cache[mainPath];
        if (prevToadviewerCache) require.cache[toadviewerPath] = prevToadviewerCache;
        else delete require.cache[toadviewerPath];
        if (prevDataGridCache) require.cache[dataGridPath] = prevDataGridCache;
        else delete require.cache[dataGridPath];
        if (prevAppToasterCache) require.cache[appToasterPath] = prevAppToasterCache;
        else delete require.cache[appToasterPath];
        // Ensure singleton hostBridge is cleanly reset to default TauriHostAdapter
        const { setHostBridge, TauriHostAdapter } = require("host-bridge");
        setHostBridge(new TauriHostAdapter());
      }
    });
  });

  await asyncTest("2.4 AppPane handleExpandEvent uses pulex:fetch_full_row with recordId, gates on !isPivoted, and enforces 20-entry LRU cleared on filter/omni/sort/query change", async () => {
    const stubTargets = {
      [path.resolve(WORKSPACE_ROOT, "src/components/GridPane.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/EventDetailSidebar.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/PivotSidebar.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/AboutDialog.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/BackgroundJobStack.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/CommandPalette.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/TuiModalShell.tsx")]: null,
      [path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx")]: null,
    };

    let capturedOnExpandEvent = null;
    let capturedExpandedRowIndex = null;
    let latestDetailProps = null;
    const prevCache = {};
    const appPanePath = path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx");
    const prevAppPaneCache = require.cache[appPanePath];

    for (const p of Object.keys(stubTargets)) {
      prevCache[p] = require.cache[p];
    }

    try {
      const makeNoopComp = () => () => null;
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/GridPane.tsx")] = {
        id: "stub-gridpane",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/GridPane.tsx"),
        loaded: true,
        exports: {
          GridPane: (props) => {
            capturedOnExpandEvent = props.onExpandEvent;
            capturedExpandedRowIndex = props.expandedRowIndex;
            return null;
          },
        },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/EventDetailSidebar.tsx")] = {
        id: "stub-detail",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/EventDetailSidebar.tsx"),
        loaded: true,
        exports: {
          EventDetailSidebar: (props) => {
            latestDetailProps = props;
            return null;
          },
        },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx")] = {
        id: "stub-ds",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx"),
        loaded: true,
        exports: { DataSourceSidebar: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/PivotSidebar.tsx")] = {
        id: "stub-ps",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/PivotSidebar.tsx"),
        loaded: true,
        exports: { PivotSidebar: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx")] = {
        id: "stub-sm",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"),
        loaded: true,
        exports: { SettingsMenu: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/AboutDialog.tsx")] = {
        id: "stub-ab",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/AboutDialog.tsx"),
        loaded: true,
        exports: { AboutDialog: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx")] = {
        id: "stub-ft",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"),
        loaded: true,
        exports: { Footer: makeNoopComp(), FilterDrawer: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx")] = {
        id: "stub-bhb",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"),
        loaded: true,
        exports: { BottomHintsBar: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/BackgroundJobStack.tsx")] = {
        id: "stub-bjs",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/BackgroundJobStack.tsx"),
        loaded: true,
        exports: { BackgroundJobStack: makeNoopComp(), pushUndoToast: () => {} },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/CommandPalette.tsx")] = {
        id: "stub-cp",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/CommandPalette.tsx"),
        loaded: true,
        exports: { CommandPalette: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/TuiModalShell.tsx")] = {
        id: "stub-tms",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/TuiModalShell.tsx"),
        loaded: true,
        exports: { TuiModalShell: makeNoopComp() },
      };
      require.cache[path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx")] = {
        id: "stub-rx",
        filename: path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx"),
        loaded: true,
        exports: { ParseSidebar: makeNoopComp() },
      };

      delete require.cache[appPanePath];
      const { AppPane } = require(appPanePath);

      await withDomShim(async ({ render }) => {
        const prevMock = globalThis.__tauriMockInvoke;
        const fullRowCalls = [];
        globalThis.__tauriMockInvoke = async (cmd, args) => {
          if (cmd === "pulex:fetch_full_row") {
            fullRowCalls.push(args);
            const id = args.recordId ?? args.rowIndex;
            return { id, msg: `full_${id}`, hidden_extra: `extra_${id}` };
          }
          return {};
        };

        try {
          // Schema has hidden_extra not present in grid rowData => hasMissingSchemaCols === true
          const baseSchema = makeSchema(["id", "msg", "hidden_extra"]);
          const baseQuery = reltab.tableQuery("tbl_fullrow");
          const vpFlat = new ViewParams({ displayColumns: ["id", "msg"] });
          const viewRequest = {
            baseQuery: { operator: "table", tableName: "tbl_fullrow" },
            displayColumns: ["id", "msg"],
            vpivots: [],
            currentPage: 1,
            pageSize: 1000,
          };
          const qvFlat = new QueryView({
            baseQuery,
            query: baseQuery.project(["id", "msg"]),
            fullRowQuery: baseQuery,
            baseRowCount: 50,
            filterRowCount: 50,
            rowCount: 50,
            viewRequest,
          });
          const mockDataView = {
            schema: makeSchema(["id", "msg"]),
            totalRowCount: 50,
            offset: 0,
            currentPage: 1,
            pageSize: 1000,
            isPartialCache: false,
            getLength: () => 50,
            getItemCount: () => 50,
            getItem: (i) => ({ id: i, msg: `m${i}` }),
          };

          const dsPath = {
            sourceId: { providerName: "localfs", resourceId: "C:\\data\\fullrow.csv" },
            path: ["."],
          };
          const dbc = makeRemoteDbc("C:\\data\\fullrow.csv");
          const stateRef = oneref.mkRef(
            new AppState({
              initialized: true,
              activity: "None",
              viewState: new ViewState({
                dbc,
                dsPath,
                baseQuery,
                baseSchema,
                viewParams: vpFlat,
                initialViewParams: vpFlat,
                queryView: qvFlat,
                dataView: mockDataView,
                currentPage: 1,
                pageSize: 1000,
              }),
            })
          );

          const renderCurrent = () =>
            render(
              React.createElement(AppPane, {
                appState: oneref.mutableGet(stateRef),
                stateRef,
                newWindow: () => {},
                openURL: () => {},
                clipboard: { writeText: () => {} },
                embedded: false,
                showDataSources: false,
              })
            );

          renderCurrent();
          assert.strictEqual(typeof capturedOnExpandEvent, "function");

          // Expand 21 distinct rows with __lp_record_id -> cache cap 20 evicts entry 1
          for (let i = 1; i <= 21; i++) {
            await React.act(async () => {
              capturedOnExpandEvent({ id: i, msg: `row_${i}`, __lp_record_id: `rec_${i}` }, i - 1);
              await new Promise((r) => setTimeout(r, 0));
            });
          }
          assert.strictEqual(fullRowCalls.length, 21);
          assert.strictEqual(fullRowCalls[0].recordId, "rec_1");
          assert.strictEqual(fullRowCalls[0].rowIndex, 0);
          assert.deepStrictEqual(fullRowCalls[0].viewRequest, viewRequest);

          // Re-expand rec_2 -> LRU hit (0 new IPCs)
          await React.act(async () => {
            capturedOnExpandEvent({ id: 2, msg: "row_2", __lp_record_id: "rec_2" }, 1);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(fullRowCalls.length, 21, "rec_2 must hit 20-entry LRU cache");
          assert.strictEqual(latestDetailProps?.rowData?.hidden_extra, "extra_rec_2");

          // Re-expand rec_1 -> was evicted when rec_21 entered (1 new IPC)
          await React.act(async () => {
            capturedOnExpandEvent({ id: 1, msg: "row_1", __lp_record_id: "rec_1" }, 0);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(fullRowCalls.length, 22, "rec_1 should have been evicted by 20-entry LRU");

          // Verify !isPivoted gate: pivoted view must NOT call pulex:fetch_full_row
          const vpPivoted = vpFlat.set("vpivots", ["id"]);
          const qvPivoted = qvFlat.set("fullRowQuery", null);
          oneref.update(stateRef, (st) =>
            st.update("viewState", (vs) =>
              vs.set("viewParams", vpPivoted).set("queryView", qvPivoted)
            )
          );
          renderCurrent();
          await React.act(async () => {
            capturedOnExpandEvent({ id: 99, msg: "piv", __lp_record_id: "rec_99" }, 0);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(fullRowCalls.length, 22, "Pivoted view must not call pulex:fetch_full_row");

          // Restore flat view and trigger filterExp change -> must clear fullRowCacheRef
          const vpFiltered = vpFlat.set(
            "filterExp",
            reltab.and().eq(reltab.col("id"), reltab.constVal(5))
          );
          oneref.update(stateRef, (st) =>
            st.update("viewState", (vs) =>
              vs.set("viewParams", vpFiltered).set("queryView", qvFlat)
            )
          );
          renderCurrent();

          // Re-expanding rec_2 after filterExp change must bypass cleared cache and fetch again
          await React.act(async () => {
            capturedOnExpandEvent({ id: 2, msg: "row_2", __lp_record_id: "rec_2" }, 1);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(fullRowCalls.length, 23, "filterExp change must clear fullRowCacheRef");

          // Verify pulexRowId forwarding, mismatch guard, toggle-close (forceOpen=false), and query-change auto-close
          let nextMockMismatch = false;
          globalThis.__tauriMockInvoke = async (cmd, args) => {
            if (cmd === "pulex:fetch_full_row") {
              fullRowCalls.push(args);
              if (nextMockMismatch) {
                return {
                  id: 999,
                  msg: "wrong_mft_row",
                  hidden_extra: "wrong_extra",
                  __pulex_row_id: 999,
                };
              }
              return {
                id: args.pulexRowId,
                msg: `ok_${args.pulexRowId}`,
                hidden_extra: `extra_${args.pulexRowId}`,
                __pulex_row_id: args.pulexRowId,
              };
            }
            return {};
          };

          // 1) pulexRowId forwarding & parity match
          await React.act(async () => {
            capturedOnExpandEvent({ id: 7, msg: "row_7", __pulex_row_id: 42 }, 6, true);
            await new Promise((r) => setTimeout(r, 0));
          });
          const ridCall = fullRowCalls[fullRowCalls.length - 1];
          assert.strictEqual(ridCall.pulexRowId, 42, "AppPane must forward __pulex_row_id as pulexRowId");
          assert.strictEqual(latestDetailProps?.rowData?.hidden_extra, "extra_42");
          assert.strictEqual(latestDetailProps?.fullRowError, null);

          // 2) Mismatch guard rejects mismatched __pulex_row_id without overwriting visible fields
          nextMockMismatch = true;
          await React.act(async () => {
            capturedOnExpandEvent({ id: 8, msg: "$BadClus:$Bad", __pulex_row_id: 77 }, 7, true);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(latestDetailProps?.rowData?.msg, "$BadClus:$Bad", "Mismatch guard must preserve visible rowData");
          assert.strictEqual(latestDetailProps?.rowData?.hidden_extra, undefined, "Mismatch guard must not merge mismatched row");
          assert.ok(String(latestDetailProps?.fullRowError || "").includes("mismatch"), "Mismatch guard must surface error");
          nextMockMismatch = false;

          // 3) Toggle-close when forceOpen === false on already-expanded row
          await React.act(async () => {
            capturedOnExpandEvent({ id: 8, msg: "$BadClus:$Bad", __pulex_row_id: 77 }, 7, false);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, null, "forceOpen=false on expanded row must close EventDetailSidebar");

          // 4) Re-open row 7, verify displayColumns change keeps EventDetailSidebar open,
          //    then sortKey / omniSearch / filterExp / baseQuery changes auto-close EventDetailSidebar
          await React.act(async () => {
            capturedOnExpandEvent({ id: 7, msg: "row_7", __pulex_row_id: 42 }, 6, true);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, 6, "Sidebar should be open before displayColumns change");

          await React.act(async () => {
            oneref.update(stateRef, (st) =>
              st.update("viewState", (vs) =>
                vs.set("viewParams", vpFiltered.set("displayColumns", ["msg"]))
              )
            );
            renderCurrent();
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, 6, "displayColumns change alone must NOT close EventDetailSidebar");

          await React.act(async () => {
            oneref.update(stateRef, (st) =>
              st.update("viewState", (vs) =>
                vs.set("viewParams", vpFiltered.set("sortKey", [["id", false]]))
              )
            );
            renderCurrent();
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, null, "sortKey change must auto-close EventDetailSidebar");

          // Re-open and test omniSearch change auto-close
          await React.act(async () => {
            capturedOnExpandEvent({ id: 7, msg: "row_7", __pulex_row_id: 42 }, 6, true);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, 6);
          await React.act(async () => {
            oneref.update(stateRef, (st) =>
              st.update("viewState", (vs) =>
                vs.set("viewParams", vpFiltered.set("omniSearch", "abc"))
              )
            );
            renderCurrent();
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, null, "omniSearch change must auto-close EventDetailSidebar");

          // Re-open and test baseQuery change (derived view / parse) auto-close
          await React.act(async () => {
            capturedOnExpandEvent({ id: 7, msg: "row_7", __pulex_row_id: 42 }, 6, true);
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, 6);
          await React.act(async () => {
            oneref.update(stateRef, (st) =>
              st.update("viewState", (vs) =>
                vs.set("baseQuery", reltab.tableQuery("tbl_derived"))
              )
            );
            renderCurrent();
            await new Promise((r) => setTimeout(r, 0));
          });
          assert.strictEqual(capturedExpandedRowIndex, null, "baseQuery change must auto-close EventDetailSidebar");
        } finally {
          if (prevMock === undefined) delete globalThis.__tauriMockInvoke;
          else globalThis.__tauriMockInvoke = prevMock;
        }
      });
    } finally {
      if (prevAppPaneCache) require.cache[appPanePath] = prevAppPaneCache;
      else delete require.cache[appPanePath];
      for (const p of Object.keys(stubTargets)) {
        if (prevCache[p]) require.cache[p] = prevCache[p];
        else delete require.cache[p];
      }
    }
  });

  await asyncTest("2.5 mkSlickColMap hides __pulex_row_id and setupGridCellExpand toggles _expand without double-firing & syncs out-of-sync activeCell clicks", async () => {
    const { mkSlickColMap } = require(path.resolve(
      WORKSPACE_ROOT,
      "src/components/grid/useGridColumnLayout.ts"
    ));
    const { setupGridCellExpand } = require(path.resolve(
      WORKSPACE_ROOT,
      "src/components/grid/useGridCellExpand.ts"
    ));

    const schemaWithInternal = makeSchema(["FileName", "__pulex_row_id"]);
    const colMap = mkSlickColMap(
      schemaWithInternal,
      () => (v) => String(v ?? ""),
      () => "",
      "",
      { FileName: 120 },
      null
    );
    assert.strictEqual(colMap.__pulex_row_id, undefined, "mkSlickColMap must skip __pulex_row_id");
    assert.ok(colMap.FileName, "mkSlickColMap must keep regular columns");

    const makeSub = () => {
      const handlers = [];
      return {
        subscribe: (fn) => handlers.push(fn),
        fire: (e, args) => {
          for (const h of handlers) h(e, args);
        },
      };
    };

    const expandEvents = [];
    const rows = [
      { FileName: "row0", _isLeaf: true },
      { FileName: "row1", _isLeaf: true },
      { FileName: "row2", _isLeaf: true },
    ];
    let activeCell = { row: 0, cell: 1 };
    const gridProps = {
      expandedRowIndex: 0,
      onExpandEvent: (item, row, forceOpen) => {
        expandEvents.push({ name: item.FileName, row, forceOpen });
      },
      onGridClick: () => {},
    };
    const mockGrid = {
      _tadProps: gridProps,
      onActiveCellChanged: makeSub(),
      onScroll: makeSub(),
      onViewportChanged: makeSub(),
      onKeyDown: makeSub(),
      onClick: makeSub(),
      getColumns: () => [{ id: "_expand" }, { id: "FileName" }],
      getDataItem: (r) => rows[r],
      getActiveCell: () => activeCell,
      setActiveCell: (r, c) => {
        const changed = activeCell.row !== r || activeCell.cell !== c;
        activeCell = { row: r, cell: c };
        if (changed) {
          mockGrid.onActiveCellChanged.fire({}, { row: r, cell: c });
        }
      },
      focus: () => {},
      getEditorLock: () => ({ isActive: () => false }),
      getContainerNode: () => null,
      getCellNode: () => null,
      getGridPosition: () => ({ top: 0, left: 0, width: 400, height: 300 }),
    };

    const ctrl = setupGridCellExpand(mockGrid, "mock-grid", gridProps);
    try {
      // 1) Clicking _expand on currently expanded row 0 while activeCell is (0, 1)
      //    must fire onExpandEvent(row0, 0, false) ONCE (not double-fired by onActiveCellChanged)
      mockGrid.onClick.fire({}, { row: 0, cell: 0 });
      assert.strictEqual(expandEvents.length, 1, "Clicking open _expand chevron must fire once");
      assert.deepStrictEqual(expandEvents[0], { name: "row0", row: 0, forceOpen: false });

      // 2) Out-of-sync case: expandedRowIndex is 0, activeCell is ALREADY (2, 1),
      //    clicking (2, 1) must still sync EventDetailSidebar to row 2
      expandEvents.length = 0;
      activeCell = { row: 2, cell: 1 };
      gridProps.expandedRowIndex = 0;
      mockGrid.onClick.fire({}, { row: 2, cell: 1 });
      assert.strictEqual(expandEvents.length, 1, "Out-of-sync activeCell click must sync EventDetailSidebar");
      assert.deepStrictEqual(expandEvents[0], { name: "row2", row: 2, forceOpen: true });
    } finally {
      ctrl.cleanup();
    }
  });

  // =========================================================================
  // SECTION 3: R3 — Cold-Open (pulex:open_table_view) & Event-Driven Queue
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: R3 (pulex:open_table_view & Event-Driven MultipleLoadingManager) ---${RESET}`);

  await asyncTest("3.1 & 3.3 replaceCurrentView uses pulex:open_table_view (1 IPC) and PivotRequester adopts both 1st and 2nd file switches with zero duplicate fetch", async () => {
    const mgr = MultipleLoadingManager.getInstance();
    mgr.clear();
    mgr.clearFirstPageCache();

    const makeOpenIpc = (tableName, rowIds, baseSchema) =>
      makeArrowStream(
        {
          id: arrow.makeVector(new Int32Array(rowIds)),
          msg: arrow.vectorFromArray(
            rowIds.map((id) => `${tableName}_row_${id}`),
            new arrow.Utf8()
          ),
        },
        [
          ["toadSchema", JSON.stringify(baseSchema.toJSON())],
          [
            "pulexViewMeta",
            JSON.stringify({
              baseRowCount: rowIds.length,
              filterRowCount: rowIds.length,
              totalRowCount: rowIds.length,
              effectiveSortKey: [],
              projectedCols: ["id", "msg"],
              offset: 0,
              limit: rowIds.length,
              currentPage: 1,
              pageSize: 1000,
              isPartialCache: false,
            }),
          ],
          [
            "pulexOpenMeta",
            JSON.stringify({
              isContainer: false,
              tableName,
              baseSchema: baseSchema.toJSON(),
              displayColumns: ["id", "msg"],
            }),
          ],
        ]
      );

    const schemaA = makeSchema(["id", "msg"]);
    const schemaB = makeSchema(["id", "msg"]);
    const ipcA = makeOpenIpc("tbl_open_a", [1, 2], schemaA);
    const ipcB = makeOpenIpc("tbl_open_b", [10, 20, 30], schemaB);

    const dsPathA = {
      sourceId: { providerName: "localfs", resourceId: "C:\\data\\fileA.csv" },
      path: ["."],
    };
    const dsPathB = {
      sourceId: { providerName: "localfs", resourceId: "C:\\data\\fileB.csv" },
      path: ["."],
    };

    const dbc = makeRemoteDbc("C:\\data\\fileA.csv");
    const mockRtc = {
      connect: async () => dbc,
    };

    const seenCmds = [];
    const stateRef = oneref.mkRef(
      new AppState({
        initialized: true,
        rtc: mockRtc,
        showRecordCount: true,
      })
    );

    await withTauriWindowAndMock(
      async (cmd, args) => {
        seenCmds.push({ cmd, args });
        if (cmd === "pulex:open_table_view") {
          const resId = args?.dsPath?.sourceId?.resourceId || "";
          return resId.endsWith("fileB.csv") ? ipcB : ipcA;
        }
        if (cmd === "pulex:get_column_histograms") {
          return {
            id: {
              colId: "id",
              niceMinVal: 10,
              niceMaxVal: 30,
              binCount: 2,
              binWidth: 10,
              binData: [1, 2],
              brushMinVal: 10,
              brushMaxVal: 40,
            },
          };
        }
        throw new Error(`Unexpected IPC command during cold-open: ${cmd}`);
      },
      async () => {
        const pr = new PivotRequester(stateRef);

        // First file open
        await actions.replaceCurrentView(dsPathA, stateRef);
        await new Promise((r) => setTimeout(r, 10));

        const vs1 = oneref.mutableGet(stateRef).viewState;
        assert.ok(vs1 && vs1.queryView && vs1.dataView, "File A must hydrate queryView + dataView");
        assert.strictEqual(vs1.dataView.getItem(0).msg, "tbl_open_a_row_1");
        assert.strictEqual(pr.currentQueryView, vs1.queryView, "PivotRequester must adopt File A queryView");
        assert.strictEqual(
          seenCmds.filter((c) => c.cmd === "pulex:fetch_view_page").length,
          0,
          "Must NOT issue duplicate pulex:fetch_view_page on first open"
        );
        assert.strictEqual(
          seenCmds.filter((c) => c.cmd === "toad:get_root_node").length,
          0,
          "Must skip toad:get_root_node on Tauri binary path"
        );

        // Second file switch (currentQueryView is non-null!) with showColumnHistograms=true
        const vpWithHist = new ViewParams({
          displayColumns: ["id", "msg"],
          showColumnHistograms: true,
        });
        await actions.replaceCurrentView(dsPathB, stateRef, vpWithHist);
        await new Promise((r) => setTimeout(r, 10));

        const vs2 = oneref.mutableGet(stateRef).viewState;
        assert.ok(vs2 && vs2.queryView && vs2.dataView, "File B must hydrate queryView + dataView");
        assert.strictEqual(vs2.dataView.getItem(0).msg, "tbl_open_b_row_10");
        assert.ok(vs2.queryView.histoMap && vs2.queryView.histoMap.id, "File B must hydrate histoMap when showColumnHistograms=true");
        assert.strictEqual(pr.currentQueryView, vs2.queryView, "PivotRequester must adopt File B queryView even when currentQueryView was non-null");
        assert.strictEqual(
          seenCmds.filter((c) => c.cmd === "pulex:fetch_view_page").length,
          0,
          "Must NOT issue duplicate pulex:fetch_view_page on subsequent file switch"
        );
        assert.strictEqual(
          seenCmds.filter((c) => c.cmd === "pulex:open_table_view").length,
          2
        );

        if (vs2?.loadingTimer?.running) vs2.loadingTimer.stop();
      }
    );
    mgr.clear();
    mgr.clearFirstPageCache();
  });

  await asyncTest("3.2 replaceCurrentView handles isContainer=true cleanly without recursion", async () => {
    const emptySchema = makeSchema(["id"]);
    const containerIpc = makeArrowStream(
      { id: arrow.makeVector(new Int32Array([])) },
      [
        ["toadSchema", JSON.stringify(emptySchema.toJSON())],
        [
          "pulexOpenMeta",
          JSON.stringify({
            isContainer: true,
            tableName: "",
            baseSchema: null,
            displayColumns: [],
          }),
        ],
      ]
    );

    const dsDir = {
      sourceId: { providerName: "localfs", resourceId: "C:\\data\\folder" },
      path: ["."],
    };
    const stateRef = oneref.mkRef(
      new AppState({
        initialized: true,
        activity: "Pivot",
        rtc: { connect: async () => makeRemoteDbc() },
      })
    );

    let openCalls = 0;
    await withTauriWindowAndMock(
      async (cmd) => {
        if (cmd === "pulex:open_table_view") {
          openCalls++;
          return containerIpc;
        }
        throw new Error(`Unexpected IPC on container: ${cmd}`);
      },
      async () => {
        await actions.replaceCurrentView(dsDir, stateRef);
        assert.strictEqual(openCalls, 1, "Must call pulex:open_table_view exactly once (no recursion)");
        const st = oneref.mutableGet(stateRef);
        assert.strictEqual(st.activity, "DataSource");
        assert.strictEqual(st.viewState, null);
      }
    );
  });

  await asyncTest("3.4 MultipleLoadingManager is event-driven Rust mirror (no setInterval/JS SJF throttling, 1-shot pulex:open_table_view, wires toad:ingest_* + pause/resume + CANCELLED + syncFromBackendQueue)", async () => {
    const mlmSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/MultipleLoadingManager.ts"),
      "utf8"
    );
    assert.strictEqual(mlmSrc.includes("setInterval"), false, "MultipleLoadingManager.ts must not use setInterval");
    assert.strictEqual(mlmSrc.includes("startPollingLoop"), false, "MultipleLoadingManager.ts must not contain startPollingLoop");
    assert.strictEqual(mlmSrc.includes("checkAndProcessQueue"), false, "MultipleLoadingManager.ts must remove duplicate JS SJF checkAndProcessQueue");

    assert.strictEqual(MAX_FIRST_PAGE_CACHE_BYTES, 48 * 1024 * 1024);
    assert.strictEqual(MAX_SINGLE_CACHE_ENTRY_BYTES, 16 * 1024 * 1024);
    assert.strictEqual(MAX_FIRST_PAGE_CACHE_ENTRIES, 12);
    assert.strictEqual(typeof estimateTableRepBytes, "function");

    const mgr = MultipleLoadingManager.getInstance();
    mgr.clear();
    mgr.clearFirstPageCache();
    assert.strictEqual(mgr.startPollingLoop, undefined);
    assert.strictEqual(typeof mgr.stopPollingLoop, "function");
    mgr.stopPollingLoop(); // Must be a safe no-op

    const ds1 = { sourceId: { providerName: "localfs", resourceId: "C:\\Logs\\MixedCase_1.csv" }, path: ["."] };
    const ds2 = { sourceId: { providerName: "localfs", resourceId: "C:\\Logs\\MixedCase_2.csv" }, path: ["."] };
    const ds3 = { sourceId: { providerName: "localfs", resourceId: "C:\\Logs\\MixedCase_3.csv" }, path: ["."] };

    const schema = makeSchema(["id", "msg"]);
    const openIpc1 = makeArrowStream(
      {
        id: arrow.makeVector(new Int32Array([1])),
        msg: arrow.vectorFromArray(["ok"], new arrow.Utf8()),
      },
      [
        ["toadSchema", JSON.stringify(schema.toJSON())],
        [
          "pulexViewMeta",
          JSON.stringify({
            baseRowCount: 1,
            filterRowCount: 1,
            totalRowCount: 1,
            effectiveSortKey: [],
            projectedCols: ["id", "msg"],
            offset: 0,
            limit: 1,
            currentPage: 1,
            pageSize: 1000,
            isPartialCache: false,
          }),
        ],
        [
          "pulexOpenMeta",
          JSON.stringify({
            isContainer: false,
            tableName: "tbl_mlm_1",
            baseSchema: schema.toJSON(),
            displayColumns: ["id", "msg"],
          }),
        ],
      ]
    );

    let openTableViewCount = 0;
    const dbc = makeRemoteDbc("C:\\Logs\\MixedCase_1.csv");

    const calls = [];
    const stateRef = oneref.mkRef(new AppState({ initialized: true }));
    mgr.setStateRef(stateRef);
    mgr.setConfig({ maxConcurrentFiles: 1, maxConcurrentGB: 1 });

    await withTauriWindowAndMock(
      async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "toad:ingest_file") {
          const is1 = String(args.filePath).includes("_1");
          const is2 = String(args.filePath).includes("_2");
          return {
            status: "QUEUED",
            jobId: is1 ? "job_1" : is2 ? "job_2" : "job_3",
            fileId: is1 ? "fid_1" : is2 ? "fid_2" : "fid_3",
          };
        }
        if (cmd === "pulex:open_table_view") {
          openTableViewCount++;
          return openIpc1;
        }
        if (cmd === "toad:ingest_vip") return { ok: true };
        if (cmd === "toad:ingest_cancel") return { cancelled: true };
        if (cmd === "toad:ingest_pause") return { paused: true, isPaused: true };
        if (cmd === "toad:ingest_resume") return { paused: false, isPaused: false };
        if (cmd === "toad:get_ingest_queue") {
          return {
            isPaused: false,
            activeJobs: [
              {
                jobId: "job_2",
                fileId: "fid_2",
                filePath: "C:\\Logs\\MixedCase_2.csv",
                percent: 42,
                priority: "Vip",
              },
            ],
            queuedJobs: [
              {
                jobId: "job_3",
                fileId: "fid_3",
                filePath: "C:\\Logs\\MixedCase_3.csv",
                priority: "Normal",
              },
            ],
          };
        }
        return {};
      },
      async () => {
        // Register 3 files -> delegated to Rust IngestionScheduler via toad:ingest_file
        mgr.registerFiles(
          [
            { dsPath: ds1, dsc: dbc, fileName: "MixedCase_1.csv", fileSizeBytes: 100 },
            { dsPath: ds2, dsc: dbc, fileName: "MixedCase_2.csv", fileSizeBytes: 200 },
            { dsPath: ds3, dsc: dbc, fileName: "MixedCase_3.csv", fileSizeBytes: 300 },
          ],
          stateRef
        );
        await new Promise((r) => setTimeout(r, 20));

        const ingestCalls1 = calls.filter((c) => c.cmd === "toad:ingest_file");
        assert.ok(ingestCalls1.length >= 1, "Must enqueue files to Rust IngestionScheduler via toad:ingest_file");
        assert.strictEqual(ingestCalls1[0].args.filePath, "C:\\Logs\\MixedCase_1.csv");

        const key1 = JSON.stringify(ds1);
        const key2 = JSON.stringify(ds2);
        const key3 = JSON.stringify(ds3);
        const item1 = mgr.getItem(key1);
        assert.strictEqual(item1.jobId, "job_1");
        assert.strictEqual(item1.backendFileId, "fid_1");

        // pause() / resume() delegate to Rust IPC
        await mgr.pause();
        await mgr.resume();
        assert.ok(calls.some((c) => c.cmd === "toad:ingest_pause"), "pause() must invoke toad:ingest_pause");
        assert.ok(calls.some((c) => c.cmd === "toad:ingest_resume"), "resume() must invoke toad:ingest_resume");

        // Prioritize ds2 -> toad:ingest_vip preserves original-case filePath
        mgr.prioritize(key2, stateRef);
        await new Promise((r) => setTimeout(r, 10));
        const vipCall = calls.find((c) => c.cmd === "toad:ingest_vip");
        assert.ok(vipCall, "Expected toad:ingest_vip call");
        assert.strictEqual(vipCall.args.filePath, "C:\\Logs\\MixedCase_2.csv");

        // Send duplicate READY progress events for job_1 -> finishReadyItem must run 1-shot pulex:open_table_view once
        mgr.handleIngestProgress({ jobId: "job_1", fileId: "fid_1", status: "READY", percent: 100 }, stateRef);
        mgr.handleIngestProgress({ jobId: "job_1", fileId: "fid_1", status: "READY", percent: 100 }, stateRef);
        await new Promise((r) => setTimeout(r, 80));

        assert.strictEqual(mgr.getItem(key1).status, "ready");
        assert.strictEqual(openTableViewCount, 1, "Duplicate READY progress must run 1-shot pulex:open_table_view only once");

        // Cancel ds2 via cancelFile -> toad:ingest_cancel + idle
        const cancelled = await mgr.cancelFile(key2);
        assert.strictEqual(cancelled, true);
        const cancelCall = calls.find((c) => c.cmd === "toad:ingest_cancel");
        assert.ok(cancelCall);
        assert.strictEqual(cancelCall.args.jobId, "job_2");
        assert.strictEqual(cancelCall.args.fileId, "fid_2");
        assert.strictEqual(mgr.getItem(key2).status, "idle");

        // handleIngestProgress CANCELLED on job_3 -> resets to idle (never processing)
        mgr.prioritize(key3, stateRef);
        mgr.handleIngestProgress({ jobId: "job_3", fileId: "fid_3", status: "CANCELLED", percent: 0 }, stateRef);
        assert.strictEqual(mgr.getItem(key3).status, "idle");

        // syncFromBackendQueue reconciles activeJobs & queuedJobs
        await mgr.syncFromBackendQueue();
        const queueSyncCall = calls.find((c) => c.cmd === "toad:get_ingest_queue");
        assert.ok(queueSyncCall, "Expected toad:get_ingest_queue invocation");
        assert.strictEqual(mgr.getItem(key2).status, "processing");
        assert.strictEqual(mgr.getItem(key2).percent, 42);
        assert.strictEqual(mgr.getItem(key3).status, "pending");
      }
    );

    mgr.clear();
    mgr.clearFirstPageCache();
  });

  // =========================================================================
  // SECTION 4: R4 — knownFilterRowCount Pagination
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: R4 (knownFilterRowCount Pagination) ---${RESET}`);

  await asyncTest("4.1 PivotRequester.sendDataRequest passes knownFilterRowCount on pagination and resets to null on filter change", async () => {
    const baseSchema = makeSchema(["id", "msg"]);
    const baseQuery = reltab.tableQuery("tbl_flt_pag");
    const makePageIpc = (page, filterRowCount, totalRowCount) =>
      makeArrowStream(
        {
          id: arrow.makeVector(new Int32Array([page * 1000])),
          msg: arrow.vectorFromArray([`p${page}`], new arrow.Utf8()),
        },
        [
          ["toadSchema", JSON.stringify(baseSchema.toJSON())],
          [
            "pulexViewMeta",
            JSON.stringify({
              baseRowCount: 50000,
              filterRowCount,
              totalRowCount,
              effectiveSortKey: [],
              projectedCols: ["id", "msg"],
              offset: (page - 1) * 100,
              limit: 100,
              currentPage: page,
              pageSize: 100,
              isPartialCache: false,
            }),
          ],
        ]
      );

    const fetchArgs = [];
    const dbc = makeRemoteDbc("C:\\data\\flt.csv");
    const vp1 = new ViewParams({
      displayColumns: ["id", "msg"],
      filterExp: reltab.and().gt(reltab.col("id"), reltab.constVal(10)),
    });
    const stateRef = oneref.mkRef(
      new AppState({
        viewState: new ViewState({
          dbc,
          dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\data\\flt.csv" }, path: ["."] },
          baseQuery,
          baseSchema,
          viewParams: vp1,
          initialViewParams: vp1,
          currentPage: 1,
          pageSize: 100,
        }),
      })
    );

    await withTauriWindowAndMock(
      async (cmd, args) => {
        if (cmd === "pulex:fetch_view_page") {
          fetchArgs.push(args);
          return makePageIpc(args.currentPage || 1, 7777, 7777);
        }
        return {};
      },
      async () => {
        const pr = new PivotRequester(stateRef);
        await pr.pendingQueryRequest;

        assert.strictEqual(fetchArgs.length, 1);
        assert.strictEqual(fetchArgs[0].knownFilterRowCount, null, "Initial filter query must send knownFilterRowCount: null");

        // Paginate to page 10 (outside initial page 1 buffer) with unchanged filter
        oneref.update(stateRef, (st) =>
          st.update("viewState", (vs) => vs.set("currentPage", 10))
        );
        await pr.pendingDataRequest;

        assert.strictEqual(fetchArgs.length, 2);
        assert.strictEqual(fetchArgs[1].currentPage, 10);
        assert.strictEqual(
          fetchArgs[1].knownFilterRowCount,
          7777,
          "Pagination with unchanged filter must pass knownFilterRowCount: queryView.filterRowCount"
        );

        // Change filterExp -> onStateChange must send knownFilterRowCount: null
        const vp2 = vp1.set("filterExp", reltab.and().gt(reltab.col("id"), reltab.constVal(50)));
        oneref.update(stateRef, (st) =>
          st.update("viewState", (vs) => vs.set("viewParams", vp2).set("currentPage", 1))
        );
        await pr.pendingQueryRequest;

        assert.strictEqual(fetchArgs.length, 3);
        assert.strictEqual(
          fetchArgs[2].knownFilterRowCount,
          null,
          "Filter change must reset knownFilterRowCount to null"
        );

        const vs = oneref.mutableGet(stateRef).viewState;
        if (vs?.loadingTimer?.running) vs.loadingTimer.stop();
      }
    );
  });

  // =========================================================================
  // SECTION 5: R5 — English-Only Hygiene Check
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: R5 (Zero Vietnamese Diacritics in Stage 3 Files) ---${RESET}`);

  test("5.1 Zero Vietnamese diacritics in all Stage 3 modified & created files", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const stage3Files = [
      "packages/aggtree/src/aggtree.ts",
      "packages/reltab/src/BaseSQLDialect.ts",
      "packages/reltab/src/ColumnStats.ts",
      "packages/reltab/src/DataSource.ts",
      "packages/reltab/src/FilterExp.ts",
      "packages/reltab/src/QueryExp.ts",
      "packages/reltab/src/defs.ts",
      "packages/reltab/src/dialect.ts",
      "packages/reltab/src/reltab.ts",
      "src/MultipleLoadingManager.ts",
      "src/PivotRequester.ts",
      "src/QueryView.ts",
      "src/actions.ts",
      "src/components/AppPane.tsx",
      "src/main.tsx",
      "src-tauri/src/commands/mod.rs",
      "src-tauri/src/commands/query.rs",
      "src-tauri/src/commands/system.rs",
      "src-tauri/src/engine/histogram.rs",
      "src-tauri/src/engine/mod.rs",
      "src-tauri/src/engine/query_compiler.rs",
      "src-tauri/src/engine/stats_cache.rs",
      "src-tauri/src/engine/view_planner.rs",
      "src-tauri/src/ingest/jsonl_streamer.rs",
      "src-tauri/tests/gate2_challenger_regressions.rs",
      "src-tauri/tests/qa_pipeline_regression_tests.rs",
      "tests/test_stage3_rust_offload.js",
      "tests/run_all_tests.js",
    ];
    for (const rel of stage3Files) {
      const full = path.resolve(WORKSPACE_ROOT, rel);
      assert.ok(fs.existsSync(full), `Expected Stage 3 file to exist: ${rel}`);
      const content = fs.readFileSync(full, "utf8");
      assert.strictEqual(
        vnRegex.test(content),
        false,
        `Found Vietnamese diacritics in ${rel}`
      );
    }
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Stage 3 Rust-Offload Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runStage3Tests().catch((err) => {
    console.error("Fatal error in Stage 3 Rust-Offload suite:", err);
    process.exit(1);
  });
}

module.exports = { runStage3Tests };
