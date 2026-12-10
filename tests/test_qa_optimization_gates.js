/**
 * test_qa_optimization_gates.js
 *
 * Phase 1-6 Post-Edit Optimization Gates & Invariant Verification Suite
 *
 * Enforces:
 * 1. Phase 5 Lazy Columnar Arrow Decoding & Memory Gates:
 *    - 5,000-row x 20-col Arrow IPC decode via `arrowIPCToTableRep` retains `.arrowTable` &
 *      `.arrowByteLength`, exposes `Array.isArray(rep.rowData) === true` and
 *      `util.types.isProxy(rep.rowData) === true` with `rep.rowData.length === 5000`.
 *    - Rejects legacy `'TOAD'` v1 magic bytes (`isHybridBinary === false`, `decodeTableRepBinary` throws).
 *    - `MultipleLoadingManager.estimateTableRepBytes` matches `arrowByteLength`, and enforces
 *      12-entry / 48 MB total / 16 MB single-entry caps.
 *    - `PagedDataView` LRU caps at `<= 256` cached rows across 600 sequential reads, and
 *      `withSchema` & `withPage` preserve Arrow backing.
 * 2. Phase 1 Cleanup & Host-Bridge Gates:
 *    - `tad-master/` and `tauri/project/` absent.
 *    - Deleted host adapters (`ElectronHostAdapter.ts`, `V8HostAdapter.ts`, `HeadlessNodeAdapter.ts`)
 *      and deleted JS workers/builders (`SampleScanWorker.ts`, `NestedJsonTraverser.ts`,
 *      `DuckDbJsonSqlBuilder.ts`) absent.
 *    - `ProjectWorkspaceManager.ts` contains zero `getReltabDuckDB` / `ToadParquetLedger` references.
 *    - `getHostBridge()` / `TauriHostAdapter` routes invoke & invokeBinary cleanly via `__tauriMockInvoke`.
 * 3. Phase 5 Vite Bundle & Asset Gates:
 *    - `dist/` total size strictly < baseline `3,892,875` bytes.
 *    - `dist/assets/` has 0 `.eot`, `.ttf`, or `.woff` files (only `.woff2`).
 *    - `react-*.js` chunk size > 10,000 bytes.
 * 4. English-Only Public Language Policy across all QA, new, and modified Phase 1-6 files.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const util = require("util");
const Module = require("module");

const WORKSPACE_ROOT = path.resolve(__dirname, "..");
const BASELINE_DIST_BYTES = 3892875;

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
require.extensions[".css"] = () => {};
require.extensions[".less"] = () => {};
require.extensions[".scss"] = () => {};

const React = require("react");
const ReactDOMClient = require("react-dom/client");
require("@blueprintjs/core");
const arrow = require("@apache-arrow/es2015-cjs");
const reltab = require("reltab");
const oneref = require("oneref");
const { PagedDataView, MAX_ROW_CACHE } = require(path.resolve(
  WORKSPACE_ROOT,
  "src/PagedDataView.ts"
));
const { PivotRequester } = require(path.resolve(
  WORKSPACE_ROOT,
  "src/PivotRequester.ts"
));
const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
const { QueryView } = require(path.resolve(WORKSPACE_ROOT, "src/QueryView.ts"));
const {
  MultipleLoadingManager,
  MAX_FIRST_PAGE_CACHE_BYTES,
  MAX_SINGLE_CACHE_ENTRY_BYTES,
  MAX_FIRST_PAGE_CACHE_ENTRIES,
  estimateTableRepBytes,
} = require(path.resolve(WORKSPACE_ROOT, "src/MultipleLoadingManager.ts"));
const { TauriHostAdapter } = require(path.resolve(
  WORKSPACE_ROOT,
  "packages/host-bridge/src/TauriHostAdapter.ts"
));
const { getHostBridge } = require(path.resolve(
  WORKSPACE_ROOT,
  "packages/host-bridge/src/index.ts"
));
const parseTypes = require(path.resolve(
  WORKSPACE_ROOT,
  "src/components/parse/types.ts"
));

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
    console.log(`  ${GREEN}✔ [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✖ [FAIL]${RESET} ${name}`);
    console.error(`     ${err.stack || err.message}`);
    failCount++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✔ [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✖ [FAIL]${RESET} ${name}`);
    console.error(`     ${err.stack || err.message}`);
    failCount++;
  }
}

function makeSchema(colNames) {
  const intType = reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName;
  const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
  const meta = {};
  for (const c of colNames) {
    meta[c] = {
      displayName: c,
      columnType: c === "Rec" || c === "id" ? intType : strType,
    };
  }
  return new reltab.Schema(reltab.DuckDBDialect, colNames, meta);
}

function makeTableRep(colNames, rowCount, charsPerCell) {
  const schema = makeSchema(colNames);
  const payload = "a".repeat(charsPerCell);
  const rows = new Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    const r = {};
    for (const c of colNames) {
      r[c] = payload;
    }
    rows[i] = r;
  }
  return new reltab.TableRep(schema, rows);
}

function matchesSimpleSel(el, compound) {
  let rest = compound;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest[0] === ".") {
      const m = rest.slice(1).match(/^[^.\[#:\s]+/);
      if (!m) return false;
      if (!(el.className || "").split(/\s+/).includes(m[0])) return false;
      rest = rest.slice(1 + m[0].length);
    } else if (rest[0] === "#") {
      const m = rest.slice(1).match(/^[^.\[#:\s]+/);
      if (!m) return false;
      if (el.id !== m[0] && el.getAttribute("id") !== m[0]) return false;
      rest = rest.slice(1 + m[0].length);
    } else if (rest[0] === "[") {
      const closeIdx = rest.indexOf("]");
      if (closeIdx === -1) return false;
      const inner = rest.slice(1, closeIdx);
      const eq = inner.indexOf("=");
      if (eq === -1) {
        if (el.getAttribute(inner) === null) return false;
      } else {
        const k = inner.slice(0, eq);
        const v = inner.slice(eq + 1).replace(/^['"]|['"]$/g, "");
        if (el.getAttribute(k) !== v) return false;
      }
      rest = rest.slice(closeIdx + 1);
    } else {
      return false;
    }
  }
  return true;
}

async function withParseDomShim(fn) {
  const keys = [
    "document",
    "window",
    "innerWidth",
    "innerHeight",
    "getComputedStyle",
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
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  const prev = {};
  for (const k of keys) {
    prev[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }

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
      this.disabled = false;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this.classList = {
        add: (...cls) => {
          const s = new Set((this.className || "").split(/\s+/).filter(Boolean));
          for (const c of cls) s.add(c);
          this.className = Array.from(s).join(" ");
        },
        remove: (...cls) => {
          const s = new Set((this.className || "").split(/\s+/).filter(Boolean));
          for (const c of cls) s.delete(c);
          this.className = Array.from(s).join(" ");
        },
        contains: (c) => (this.className || "").split(/\s+/).includes(c),
      };
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get type() {
      if (this.attributes.type) return this.attributes.type;
      if (this.tagName === "TEXTAREA") return "textarea";
      if (this.tagName === "SELECT") return this.multiple ? "select-multiple" : "select-one";
      return "text";
    }
    getBoundingClientRect() {
      return { top: 24, left: 24, width: 120, height: 24, right: 144, bottom: 48 };
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
      if (k === "disabled") this.disabled = v !== "false";
      if (k === "value") this._value = String(v);
      if (k === "checked") this.checked = v !== "false";
    }
    getAttribute(k) {
      if (k === "class") return this.className || null;
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    }
    hasAttribute(k) {
      if (k === "class") return Boolean(this.className);
      return Object.prototype.hasOwnProperty.call(this.attributes, k);
    }
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === "disabled") this.disabled = false;
      if (k === "class") this.className = "";
    }
    get options() {
      return this.querySelectorAll("option");
    }
    get selectedOptions() {
      return this.options.filter((o) => o.selected);
    }
    get selected() {
      return Boolean(this._selected);
    }
    set selected(v) {
      this._selected = Boolean(v);
      if (
        this._selected &&
        this.tagName === "OPTION" &&
        this.parentNode &&
        this.parentNode.tagName === "SELECT" &&
        !this.parentNode.multiple
      ) {
        for (const sib of this.parentNode.options) {
          if (sib !== this) sib._selected = false;
        }
      }
    }
    get value() {
      if (this.tagName === "SELECT") {
        const selOpt = this.options.find((o) => o.selected);
        return selOpt ? selOpt.value : this._value ?? this.options[0]?.value ?? "";
      }
      return this._value !== undefined ? this._value : this.attributes.value ?? "";
    }
    set value(v) {
      this._assignedValues = this._assignedValues || [];
      this._assignedValues.push(v);
      this._value = v === undefined || v === null ? "" : String(v);
      if (this.tagName === "SELECT") {
        for (const opt of this.options) {
          opt._selected = opt.value === this._value;
        }
      }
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
      if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
      if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
      if (!ev.stopImmediatePropagation) {
        ev.stopImmediatePropagation = () => {
          ev._immediateStopped = true;
          ev._stopped = true;
        };
      }
      for (const fn of [...(this.listeners[ev.type] || [])]) {
        fn(ev);
        if (ev._immediateStopped) break;
      }
      if (this.parentNode && ev.bubbles !== false && !ev._stopped) {
        this.parentNode.dispatchEvent(ev);
      }
      return !ev.defaultPrevented;
    }
    focus() {
      if (docRef) docRef.activeElement = this;
    }
    blur() {
      if (docRef && docRef.activeElement === this) docRef.activeElement = docRef.body;
    }
    select() {}
    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
    }
    querySelectorAll(sel) {
      const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const seen = new Set();
      const matchesChain = (el, parts) => {
        if (parts.length === 1) return matchesSimpleSel(el, parts[0]);
        if (!matchesSimpleSel(el, parts[parts.length - 1])) return false;
        let idx = parts.length - 2;
        let cur = el.parentNode;
        while (cur && idx >= 0) {
          if (cur.nodeType === 1 && matchesSimpleSel(cur, parts[idx])) idx--;
          cur = cur.parentNode;
        }
        return idx < 0;
      };
      const parsedChains = selectors.map((s) => s.split(/\s+/));
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.nodeType === 1) {
            if (parsedChains.some((parts) => matchesChain(c, parts)) && !seen.has(c)) {
              seen.add(c);
              out.push(c);
            }
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    set textContent(v) {
      this._text = String(v);
      this.children = [];
    }
    get textContent() {
      return this.children.length
        ? this.children.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent) ?? "").join("")
        : this._text || "";
    }
  }

  const doc = new FakeNode("#document");
  docRef = doc;
  doc.nodeType = 9;
  doc.documentElement = new FakeNode("html");
  doc.body = new FakeNode("body");
  doc.head = new FakeNode("head");
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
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
    get textContent() { return this.nodeValue; },
    set textContent(v) { this.nodeValue = String(v); },
    ownerDocument: doc,
    parentNode: null,
  });
  doc.createComment = (txt) => ({
    nodeType: 8,
    nodeValue: String(txt),
    ownerDocument: doc,
    parentNode: null,
  });
  doc.getElementById = (id) => doc.body.querySelector(`[id="${id}"]`);

  const storageMap = new Map();
  const localStorageShim = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };
  const winListeners = {};
  const activeTimers = new Set();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;

  doc.defaultView = globalThis;
  globalThis.document = doc;
  globalThis.window = globalThis;
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.getComputedStyle = (el) => ({
    display: el?.style?.display || "block",
    visibility: el?.style?.visibility || "visible",
    opacity: el?.style?.opacity || "1",
  });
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
  globalThis.addEventListener = (t, fn) => {
    if (!winListeners[t]) winListeners[t] = [];
    winListeners[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn) => {
    if (winListeners[t]) winListeners[t] = winListeners[t].filter((f) => f !== fn);
  };
  globalThis.dispatchEvent = (ev) => {
    for (const fn of [...(winListeners[ev.type] || [])]) fn(ev);
    return true;
  };
  globalThis.setTimeout = (cb, ms, ...args) => {
    const id = origSetTimeout(() => {
      activeTimers.delete(id);
      cb(...args);
    }, ms);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    return origClearTimeout(id);
  };
  globalThis.requestAnimationFrame = (cb) => globalThis.setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => globalThis.clearTimeout(id);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);

  const helpers = {
    doc,
    container,
    render(el) {
      React.act(() => {
        root.render(el);
      });
    },
    async flush(ms = 15) {
      await React.act(async () => {
        await new Promise((r) => origSetTimeout(r, ms));
      });
    },
    changeSelect(selectEl, nextVal) {
      assert.ok(selectEl, "Expected <select> element");
      React.act(() => {
        selectEl.value = nextVal;
        selectEl.dispatchEvent({ type: "change", bubbles: true, cancelable: true });
      });
    },
    click(el) {
      assert.ok(el, "Expected clickable DOM element");
      React.act(() => {
        el.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
      });
    },
  };

  try {
    return await fn(helpers);
  } finally {
    for (const id of activeTimers) origClearTimeout(id);
    activeTimers.clear();
    try {
      React.act(() => {
        root.unmount();
      });
    } catch {}
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    for (const k of keys) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
  }
}

async function runOptimizationGateTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}         PULEX QA OPTIMIZATION GATES & POST-EDIT INVARIANTS          ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // -------------------------------------------------------------------------
  // SECTION 1: Phase 1 Legacy Pruning & Host-Bridge Gates
  // -------------------------------------------------------------------------
  console.log(`${BOLD}${YELLOW}--- SECTION 1: Phase 1 Legacy Pruning & Host-Bridge Gates ---${RESET}`);

  test("1.1 Ghost directories (tad-master/, tauri/project/) and pruned adapters/workers are absent", () => {
    const mustBeAbsent = [
      "tad-master",
      "tauri/project",
      "packages/host-bridge/src/ElectronHostAdapter.ts",
      "packages/host-bridge/src/V8HostAdapter.ts",
      "packages/host-bridge/src/HeadlessNodeAdapter.ts",
      "src/workers/SampleScanWorker.ts",
      "src/utils/NestedJsonTraverser.ts",
      "src/utils/DuckDbJsonSqlBuilder.ts",
    ];
    for (const rel of mustBeAbsent) {
      const full = path.resolve(WORKSPACE_ROOT, rel);
      assert.strictEqual(fs.existsSync(full), false, `Expected pruned path to be absent: ${rel}`);
    }

    const pwmContent = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/ProjectWorkspaceManager.ts"),
      "utf8"
    );
    assert.strictEqual(
      pwmContent.includes("getReltabDuckDB"),
      false,
      "ProjectWorkspaceManager.ts must not reference getReltabDuckDB"
    );
    assert.strictEqual(
      pwmContent.includes("ToadParquetLedger"),
      false,
      "ProjectWorkspaceManager.ts must not reference ToadParquetLedger"
    );
  });

  await asyncTest("1.2 getHostBridge() & TauriHostAdapter route invoke / invokeBinary via __tauriMockInvoke", async () => {
    const prevMock = globalThis.__tauriMockInvoke;
    const seenCalls = [];
    try {
      globalThis.__tauriMockInvoke = async (cmd, args) => {
        seenCalls.push({ cmd, args });
        if (cmd === "toad:eval_query" || cmd === "pulex:fetch_view_page") {
          const tbl = arrow.tableFromArrays({ id: new Int32Array([7, 8]) });
          return arrow.tableToIPC(tbl, "stream");
        }
        return { ok: true, echoedCmd: cmd, table: args.tableName };
      };

      const singletonBridge = getHostBridge();
      assert.strictEqual(singletonBridge.engineName, "tauri");

      const adapter = new TauriHostAdapter();
      assert.strictEqual(adapter.engineName, "tauri");

      const jsonRes = await adapter.invoke("DataSourceConnection.rowCount", {
        req: { tableName: "qa_events" },
      });
      assert.strictEqual(jsonRes.ok, true);
      assert.strictEqual(jsonRes.echoedCmd, "toad:row_count");
      assert.strictEqual(jsonRes.table, "qa_events");

      const binRes = await adapter.invokeBinary("DataSourceConnection.evalQuery", {
        tableName: "qa_events",
      });
      assert.ok(binRes instanceof Uint8Array);
      assert.strictEqual(reltab.isArrowIPC(binRes), true);
      const rep = reltab.arrowIPCToTableRep(binRes);
      assert.strictEqual(rep.rowData.length, 2);
      assert.strictEqual(rep.getRow(0).id, 7);
      assert.strictEqual(seenCalls[1].cmd, "toad:eval_query");

      const vpBin = await adapter.invokeBinary("pulex:fetch_view_page", {
        baseQuery: { operator: "table", tableName: "qa_events" },
      });
      assert.strictEqual(reltab.isArrowIPC(vpBin), true);
      assert.strictEqual(seenCalls[2].cmd, "pulex:fetch_view_page");
    } finally {
      if (prevMock === undefined) {
        delete globalThis.__tauriMockInvoke;
      } else {
        globalThis.__tauriMockInvoke = prevMock;
      }
    }
  });

  // -------------------------------------------------------------------------
  // SECTION 2: Phase 5 Lazy Columnar Arrow Decoding & Legacy Codec Removal
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: Phase 5 Lazy Columnar Arrow Decoding & Legacy Codec Removal ---${RESET}`);

  test("2.1 arrowIPCToTableRep decodes BigInt > 2^53-1, null, Date, Decimal, and Utf8 accurately", () => {
    const bigSafe = 9007199254740991n;
    const bigOverflow = 9007199254740995n;

    const idVec = arrow.makeVector(new BigInt64Array([bigSafe, bigOverflow, -42n]));
    const dateVec = arrow.vectorFromArray(
      [new Date("2026-12-09T00:00:00.000Z"), null, new Date("2026-01-15T12:30:00.000Z")],
      new arrow.DateMillisecond()
    );
    const msgVec = arrow.vectorFromArray(
      ["ok", null, 'line1\nline2 "quoted"'],
      new arrow.Utf8()
    );

    const decimalBuilder = arrow.makeBuilder({
      type: new arrow.Decimal(2, 10, 128),
      nullValues: [null],
    });
    decimalBuilder.append(new Uint32Array([12345, 0, 0, 0]));
    decimalBuilder.append(null);
    decimalBuilder.append(new Uint32Array([0xffffffce, 0xffffffff, 0xffffffff, 0xffffffff]));
    const decVec = decimalBuilder.finish().toVector();

    const arrowTable = new arrow.Table({
      big_id: idVec,
      evt_date: dateVec,
      amount: decVec,
      msg: msgVec,
    });

    const ipcBytes = arrow.tableToIPC(arrowTable, "stream");
    const rep = reltab.arrowIPCToTableRep(ipcBytes);

    assert.strictEqual(rep.rowData.length, 3);
    assert.deepStrictEqual(rep.schema.columns, ["big_id", "evt_date", "amount", "msg"]);

    const r0 = rep.getRow(0);
    const r1 = rep.getRow(1);
    const r2 = rep.getRow(2);

    assert.strictEqual(r0.big_id, 9007199254740991);
    assert.strictEqual(r1.big_id, "9007199254740995");
    assert.strictEqual(r2.big_id, -42);

    assert.strictEqual(new Date(r0.evt_date).toISOString(), "2026-12-09T00:00:00.000Z");
    assert.strictEqual(r1.evt_date, null);
    assert.strictEqual(new Date(r2.evt_date).toISOString(), "2026-01-15T12:30:00.000Z");

    assert.strictEqual(r0.amount, 123.45);
    assert.strictEqual(r1.amount, null);
    assert.strictEqual(r2.amount, -0.5);

    assert.strictEqual(r0.msg, "ok");
    assert.strictEqual(r1.msg, null);
    assert.strictEqual(r2.msg, 'line1\nline2 "quoted"');
  });

  test("2.2 5,000x20 Arrow IPC decode uses lazy Proxy rowData, rejects legacy TOAD v1 magic, and matches arrowByteLength", () => {
    const N_ROWS = 5000;
    const N_COLS = 20;
    const columns = {};
    const ids = new Int32Array(N_ROWS);
    for (let i = 0; i < N_ROWS; i++) {
      ids[i] = i;
    }
    columns.id = arrow.makeVector(ids);
    for (let c = 1; c < N_COLS; c++) {
      const vals = new Array(N_ROWS);
      for (let i = 0; i < N_ROWS; i++) {
        vals[i] = `c${c}_r${i}`;
      }
      columns[`col_${c}`] = arrow.vectorFromArray(vals, new arrow.Utf8());
    }

    const tbl = new arrow.Table(columns);
    const ipcBytes = arrow.tableToIPC(tbl, "stream");
    const rep = reltab.arrowIPCToTableRep(ipcBytes);

    assert.ok(rep.arrowTable, "rep.arrowTable must be retained");
    assert.strictEqual(rep.arrowByteLength, ipcBytes.byteLength);
    assert.strictEqual(Array.isArray(rep.rowData), true, "Array.isArray(rep.rowData) must be true");
    assert.strictEqual(util.types.isProxy(rep.rowData), true, "rep.rowData must be a lazy Proxy");
    assert.strictEqual(rep.rowData.length, N_ROWS);
    assert.strictEqual(rep.getLength(), N_ROWS);
    assert.strictEqual(rep.rowData[0].id, 0);
    assert.strictEqual(rep.rowData[4999].col_19, "c19_r4999");

    // MultipleLoadingManager.estimateTableRepBytes must match arrowByteLength
    assert.strictEqual(estimateTableRepBytes(rep), ipcBytes.byteLength);

    // Reject legacy 'TOAD' v1 binary magic bytes
    const legacyToadBytes = new Uint8Array([0x54, 0x4f, 0x41, 0x44, 1, 0, 0, 0, 16, 0, 0, 0]);
    assert.strictEqual(reltab.isHybridBinary(legacyToadBytes), false);
    assert.throws(
      () => reltab.decodeTableRepBinary(legacyToadBytes),
      /invalid magic bytes|Arrow IPC/i
    );
  });

  // -------------------------------------------------------------------------
  // SECTION 3: MultipleLoadingManager & PagedDataView 256-Row LRU Gates
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: MultipleLoadingManager & PagedDataView LRU Gates ---${RESET}`);

  const mgr = MultipleLoadingManager.getInstance();
  try {
    test("3.1 MultipleLoadingManager enforces 12-entry cap, 48 MB total cap, and 16 MB single-entry guard", () => {
      assert.strictEqual(MAX_FIRST_PAGE_CACHE_ENTRIES, 12);
      assert.strictEqual(MAX_FIRST_PAGE_CACHE_BYTES, 48 * 1024 * 1024);
      assert.strictEqual(MAX_SINGLE_CACHE_ENTRY_BYTES, 16 * 1024 * 1024);

      mgr.clearFirstPageCache();

      const tinyRep = makeTableRep(["c0"], 10, 16);
      assert.ok(estimateTableRepBytes(tinyRep) > 0);
      assert.strictEqual(estimateTableRepBytes(makeTableRep(["c0"], 0, 16)), 0);

      for (let i = 1; i <= 14; i++) {
        mgr.setFirstPageCache(`C:\\qa\\tiny_${i}.csv`, {
          tableName: `tbl_${i}`,
          schema: tinyRep.schema,
          fullSchema: tinyRep.schema,
          tableRep: tinyRep,
          totalRowCount: 10,
          pageSize: 1000,
          bufferPages: 1,
          cachedAt: i * 100,
        });
      }
      assert.strictEqual(mgr.hasFirstPageCache("C:\\qa\\tiny_1.csv"), false);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\qa\\tiny_2.csv"), false);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\qa\\tiny_3.csv"), true);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\qa\\tiny_14.csv"), true);

      mgr.clearFirstPageCache();
      const rep10MB = makeTableRep(["c0", "c1"], 1000, 2500);
      for (let i = 1; i <= 5; i++) {
        mgr.setFirstPageCache(`C:\\qa\\big_${i}.csv`, {
          tableName: `big_${i}`,
          schema: rep10MB.schema,
          fullSchema: rep10MB.schema,
          tableRep: rep10MB,
          totalRowCount: 1000,
          pageSize: 1000,
          bufferPages: 1,
          cachedAt: i * 1000,
        });
      }
      assert.strictEqual(mgr.hasFirstPageCache("C:\\qa\\big_1.csv"), false);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\qa\\big_5.csv"), true);
    });
  } finally {
    mgr.clearFirstPageCache();
    mgr.stopPollingLoop();
  }

  test("3.2 PagedDataView caps rowCache at <= 256 across 600 reads and withSchema/withPage preserve Arrow backing", () => {
    assert.strictEqual(MAX_ROW_CACHE, 256);

    const N_ROWS = 5000;
    const idVec = arrow.makeVector(Int32Array.from({ length: N_ROWS }, (_, i) => 2000 + i));
    const msgVec = arrow.vectorFromArray(
      Array.from({ length: N_ROWS }, (_, i) => `row_${2000 + i}`),
      new arrow.Utf8()
    );
    const arrowTbl = new arrow.Table({ id: idVec, msg: msgVec });
    const ipcBytes = arrow.tableToIPC(arrowTbl, "stream");
    const rep = reltab.arrowIPCToTableRep(ipcBytes);

    // 5-page sliding window centered at page 5 (offset 2000..6999 out of 25,000 rows)
    const pdvPage5 = new PagedDataView(rep.schema, 25000, 2000, rep, 5, 1000, false, {
      nPivots: 0,
      showRoot: false,
    });
    assert.strictEqual(pdvPage5.getOffset(), 4000);
    assert.strictEqual(pdvPage5.getLength(), 1000);
    assert.strictEqual(pdvPage5.getGlobalIndex(0), 4000);

    // Read 600 distinct rows on page 5 -> rowCache must stay <= 256
    for (let i = 0; i < 600; i++) {
      const row = pdvPage5.getItem(i);
      assert.strictEqual(row.id, 4000 + i);
      assert.strictEqual(row._isLeaf, true);
      assert.strictEqual(row._depth, 0);
    }
    assert.ok(
      pdvPage5.getRowCacheSize() <= 256,
      `Expected PagedDataView rowCache <= 256, got ${pdvPage5.getRowCacheSize()}`
    );
    assert.strictEqual(pdvPage5.getRowCacheSize(), 256);
    assert.strictEqual(pdvPage5.getItem(999).id, 4999);
    assert.strictEqual(pdvPage5.getItem(1000), null);
    assert.strictEqual(pdvPage5.getItem(-1), null);

    // withPage preserves Arrow backing
    const pdvPage3 = pdvPage5.withPage(3);
    assert.strictEqual(pdvPage3.getOffset(), 2000);
    assert.ok(pdvPage3.tableRep && pdvPage3.tableRep.arrowTable, "withPage must preserve arrowTable");
    assert.strictEqual(pdvPage3.tableRep.arrowByteLength, ipcBytes.byteLength);
    assert.strictEqual(pdvPage3.getItem(0).id, 2000);

    const pdvPage7 = pdvPage5.withPage(7);
    assert.strictEqual(pdvPage7.getOffset(), 6000);
    assert.strictEqual(pdvPage7.getItem(999).id, 6999);

    // withSchema preserves Arrow backing without copying rows
    const renamedSchema = new reltab.Schema(
      rep.schema.dialect,
      rep.schema.columns,
      {
        ...rep.schema.columnMetadata,
        msg: { ...rep.schema.columnMetadata.msg, displayName: "Message" },
      }
    );
    const pdvRenamed = pdvPage5.withSchema(renamedSchema);
    assert.ok(pdvRenamed.tableRep && pdvRenamed.tableRep.arrowTable, "withSchema must preserve arrowTable");
    assert.strictEqual(pdvRenamed.tableRep.arrowByteLength, ipcBytes.byteLength);
    assert.strictEqual(pdvRenamed.schema.displayName("msg"), "Message");
    assert.strictEqual(pdvRenamed.getItem(0).id, 4000);

    // Out-of-buffer page 8 returns null cleanly
    const pdvPage8 = pdvPage5.withPage(8);
    assert.strictEqual(pdvPage8.getLength(), 1000);
    assert.strictEqual(pdvPage8.getItem(0), null);
  });

  await asyncTest(
    "3.3 PivotRequester.propagateDisplayNames & sendDataRequest preserve Arrow backing and row values on displayName !== cid & reorder",
    async () => {
      const prevMock = globalThis.__tauriMockInvoke;
      const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
      const prevWindow = globalThis.window;
      let stateRef = null;
      try {
        globalThis.window = {
          setInterval,
          clearInterval,
          setTimeout,
          clearTimeout,
          dispatchEvent: () => {},
        };
        const baseSchema = makeSchema(["col_a", "col_b"]).withDisplayName(
          "col_a",
          "Renamed Column A"
        );
        const arrowTbl = new arrow.Table({
          col_a: arrow.vectorFromArray(["alpha", "beta"], new arrow.Utf8()),
          col_b: arrow.makeVector(new Int32Array([42, 99])),
        });
        const metaMap = new Map([
          ["toadSchema", JSON.stringify(makeSchema(["col_a", "col_b"]).toJSON())],
          [
            "pulexViewMeta",
            JSON.stringify({
              baseRowCount: 2,
              filterRowCount: 2,
              totalRowCount: 2,
              effectiveSortKey: [],
              projectedCols: ["col_a", "col_b"],
              offset: 0,
              limit: 2,
              currentPage: 1,
              pageSize: 1000,
              isPartialCache: false,
            }),
          ],
        ]);
        const schemaWithMeta = new arrow.Schema(arrowTbl.schema.fields, metaMap);
        const tblWithMeta = new arrow.Table(schemaWithMeta, arrowTbl.batches);
        const ipcBytes = arrow.tableToIPC(tblWithMeta, "stream");

        let evalQueryCalls = 0;
        const mockDbc = Object.create(reltab.RemoteDataSourceConnection.prototype);
        mockDbc.sourceId = { providerName: "localfs", resourceId: "qa.csv" };
        mockDbc.tconn = {};
        mockDbc.evalQuery = async () => {
          evalQueryCalls++;
          return reltab.arrowIPCToTableRep(ipcBytes);
        };
        mockDbc.rowCount = async () => 2;
        mockDbc.getColumnStatsMap = async () => ({});

        const baseQuery = reltab.tableQuery("qa_tbl");
        const vp = new ViewParams({ displayColumns: ["col_a", "col_b"] });
        const initState = new AppState({
          viewState: new ViewState({
            dbc: mockDbc,
            dsPath: { sourceId: { providerName: "localfs", resourceId: "qa.csv" }, path: ["."] },
            baseQuery,
            baseSchema,
            viewParams: vp,
            initialViewParams: vp,
            currentPage: 1,
            pageSize: 1000,
          }),
        });
        stateRef = oneref.mkRef(initState);

        // Path A: 1-shot fetchViewPageViaTauri -> propagateDisplayNames
        globalThis.__tauriMockInvoke = async (cmd) => {
          if (cmd === "pulex:fetch_view_page") {
            return ipcBytes;
          }
          return {};
        };

        const pr = new PivotRequester(stateRef);
        await pr.pendingQueryRequest;

        const dv1 = oneref.mutableGet(stateRef).viewState.dataView;
        assert.ok(dv1 && dv1.tableRep, "Path A dataView.tableRep must exist");
        assert.ok(dv1.tableRep.arrowTable, "Path A must preserve dv.tableRep.arrowTable");
        assert.strictEqual(dv1.tableRep.arrowByteLength, ipcBytes.byteLength);
        assert.strictEqual(dv1.schema.displayName("col_a"), "Renamed Column A");
        assert.deepStrictEqual(dv1.tableRep.getRow(0), { col_a: "alpha", col_b: 42 });
        assert.strictEqual(dv1.getItem(0).col_a, "alpha");
        assert.strictEqual(dv1.getItem(0).col_b, 42);

        // Path B: sendDataRequest fallback with Arrow-backed TableRep & displayName !== cid
        delete globalThis.__tauriMockInvoke;
        const qv = new QueryView({
          baseQuery,
          query: baseQuery.project(["col_a", "col_b"]),
          fullRowQuery: baseQuery,
          histoMap: null,
          baseRowCount: 2,
          filterRowCount: 2,
          rowCount: 2,
        });
        await pr.sendDataRequest(stateRef, qv);
        await new Promise((r) => setTimeout(r, 0));

        const dv2 = oneref.mutableGet(stateRef).viewState.dataView;
        assert.strictEqual(evalQueryCalls, 1);
        assert.ok(dv2 && dv2.tableRep, "Path B dataView.tableRep must exist");
        assert.ok(dv2.tableRep.arrowTable, "Path B must preserve dv.tableRep.arrowTable");
        assert.strictEqual(dv2.tableRep.arrowByteLength, ipcBytes.byteLength);
        assert.strictEqual(dv2.schema.displayName("col_a"), "Renamed Column A");
        assert.deepStrictEqual(dv2.tableRep.getRow(0), { col_a: "alpha", col_b: 42 });
        assert.strictEqual(dv2.getItem(0).col_a, "alpha");
        assert.strictEqual(dv2.getItem(0).col_b, 42);

        // Path C: isOnlyDisplayOrderChange fast path skips re-query & preserves Arrow backing
        oneref.update(stateRef, (st) =>
          st.update("viewState", (vs) =>
            vs.set("viewParams", vs.viewParams.set("displayColumns", ["col_b", "col_a"]))
          )
        );
        const dv3 = oneref.mutableGet(stateRef).viewState.dataView;
        assert.strictEqual(evalQueryCalls, 1, "isOnlyDisplayOrderChange must not trigger evalQuery");
        assert.ok(dv3.tableRep.arrowTable, "isOnlyDisplayOrderChange must preserve arrowTable");
        assert.strictEqual(dv3.getItem(0).col_b, 42);
      } finally {
        if (stateRef) {
          const vs = oneref.mutableGet(stateRef)?.viewState;
          if (vs?.loadingTimer?.running) {
            vs.loadingTimer.stop();
          }
        }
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
  );

  // -------------------------------------------------------------------------
  // SECTION 4: Phase 5 Vite Bundle & Asset Gates
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: Phase 5 dist/ Bundle & Font Gates ---${RESET}`);

  test("4.1 dist/ total size < baseline 3,892,875 bytes, 0 legacy .eot/.ttf/.woff fonts, and react chunk > 10 KB", () => {
    const distDir = path.resolve(WORKSPACE_ROOT, "dist");
    const indexHtml = path.join(distDir, "index.html");
    assert.ok(fs.existsSync(indexHtml), "dist/index.html must exist (run npm run build first)");

    let totalBytes = 0;
    const files = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else {
          const stat = fs.statSync(full);
          totalBytes += stat.size;
          files.push({ rel: path.relative(distDir, full), size: stat.size });
        }
      }
    }
    walk(distDir);

    const reactChunks = files.filter((f) => /assets[\\/]react-.*\.js$/.test(f.rel));
    const legacyFonts = files.filter((f) => /\.(eot|ttf|woff)$/.test(f.rel));
    const woff2Fonts = files.filter((f) => /\.woff2$/.test(f.rel));

    console.log(
      `     (Post-edit dist/: ${totalBytes} bytes across ${files.length} files vs baseline ${BASELINE_DIST_BYTES}B; ` +
        `react chunk(s): ${reactChunks.map((c) => `${c.rel}=${c.size}B`).join(", ") || "none"}; ` +
        `legacy fonts (.eot/.ttf/.woff): ${legacyFonts.length}; .woff2 fonts: ${woff2Fonts.length})`
    );

    assert.ok(
      totalBytes > 0 && totalBytes < BASELINE_DIST_BYTES,
      `Expected dist/ totalBytes (${totalBytes}) < baseline (${BASELINE_DIST_BYTES})`
    );
    assert.strictEqual(
      legacyFonts.length,
      0,
      `Expected 0 legacy .eot/.ttf/.woff files in dist/assets/, found: ${legacyFonts.map((f) => f.rel).join(", ")}`
    );
    assert.ok(woff2Fonts.length >= 2, "Expected .woff2 Blueprint icon fonts to remain present");
    assert.ok(reactChunks.length >= 1, "Expected at least one react-*.js chunk in dist/assets/");
    for (const rc of reactChunks) {
      assert.ok(
        rc.size > 10000,
        `Expected react chunk ${rc.rel} size (${rc.size}B) > 10,000 bytes`
      );
    }
  });

  // -------------------------------------------------------------------------
  // SECTION 5: English-Only Policy Check on All QA, New, and Modified Files
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: English-Only Policy Check on All QA, New & Modified Files ---${RESET}`);

  test("5.1 All QA, new, and modified Phase 1-6 files contain zero Vietnamese diacritical characters", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const targets = [
      "tests/test_qa_optimization_gates.js",
      "tests/run_all_tests.js",
      "src-tauri/tests/qa_pipeline_regression_tests.rs",
      "src-tauri/src/engine/json_scanner.rs",
      "src-tauri/src/engine/view_builder.rs",
      "src-tauri/src/engine/view_planner.rs",
      "src-tauri/src/engine/stats_cache.rs",
      "src-tauri/src/engine/arrow_encoder.rs",
      "src-tauri/src/engine/parse_scanner.rs",
      "src-tauri/src/ingest/evtx_parser.rs",
      "src-tauri/src/commands/mod.rs",
      "src-tauri/src/commands/query.rs",
      "packages/host-bridge/src/index.ts",
      "packages/reltab/src/TableRep.ts",
      "packages/reltab/src/remote/hybridProtocol.ts",
      "packages/reltab/src/remote/server.ts",
      "src/ProjectWorkspaceManager.ts",
      "src/PagedDataView.ts",
      "src/MultipleLoadingManager.ts",
      "src/PivotRequester.ts",
      "src/distinctCache.ts",
      "src/actions.ts",
      "src/components/RegexDialog.tsx",
      "src/components/DataGrid.tsx",
      "src/components/parse/types.ts",
      "src/components/parse/useJsonSchemaScan.ts",
      "src/components/parse/SimpleParsePanel.tsx",
      "src/components/parse/NestedJsonPanel.tsx",
      "src/components/parse/AdvancedRegexPanel.tsx",
      "src/components/grid/useGridCellExpand.ts",
      "src/components/grid/useGridClipboard.ts",
      "src/components/grid/useGridColumnLayout.ts",
      "src/components/grid/useGridContextMenu.tsx",
      "vite.config.ts",
    ];
    for (const rel of targets) {
      const full = path.resolve(WORKSPACE_ROOT, rel);
      assert.ok(fs.existsSync(full), `Expected file to exist: ${rel}`);
      const content = fs.readFileSync(full, "utf8");
      assert.strictEqual(vnRegex.test(content), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  // -------------------------------------------------------------------------
  // SECTION 6: Wave 1 Parse Deep-Scan & Batch Validation Rust-Offload Gates
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 6: Wave 1 Parse Deep-Scan & Batch Validation Gates ---${RESET}`);

  test("6.1 src/components/parse/types.ts removes heavy JS engines and exposes thin IPC wrappers", () => {
    const typesPath = path.resolve(WORKSPACE_ROOT, "src/components/parse/types.ts");
    assert.ok(fs.existsSync(typesPath), "src/components/parse/types.ts must exist");
    const typesSrc = fs.readFileSync(typesPath, "utf8");

    const forbiddenSymbols = [
      "traverseJsonLeaves",
      "detectFormatFromText",
      "evaluateLineMatch",
      "runBatchValidation",
      "collectSampleEvents",
      "discoverSimpleCandidates",
    ];
    for (const sym of forbiddenSymbols) {
      assert.strictEqual(
        typesSrc.includes(sym),
        false,
        `types.ts must not contain heavy JS symbol '${sym}'`
      );
    }
    assert.strictEqual(
      /export\s+function\s+inferType\b/.test(typesSrc),
      false,
      "types.ts must not define heavy JS inferType()"
    );

    assert.strictEqual(typeof parseTypes.scanParseSampleViaIpc, "function");
    assert.strictEqual(typeof parseTypes.validateParseBatchViaIpc, "function");
    assert.strictEqual(typeof parseTypes.hasTauriIpc, "function");
    assert.strictEqual(typeof parseTypes.buildDuckDbJsonPath, "function");
  });

  test("6.2 RegexDialog.tsx & SimpleParsePanel.tsx remove 1,000-row JS sample pulls and setTimeout(..., 50)", () => {
    const regexDialogPath = path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx");
    assert.ok(fs.existsSync(regexDialogPath), "src/components/RegexDialog.tsx must exist");
    const regexSrc = fs.readFileSync(regexDialogPath, "utf8");

    assert.ok(
      regexSrc.includes("export const RegexDialog") &&
        regexSrc.includes("export const ParseDialog") &&
        regexSrc.includes("export const ParseSidebar"),
      "RegexDialog.tsx must preserve ParseSidebar, RegexDialog, and ParseDialog exports"
    );
    assert.strictEqual(
      regexSrc.includes("collectSampleEvents"),
      false,
      "RegexDialog.tsx must not use collectSampleEvents(..., 1000) JS sample pulls"
    );
    assert.strictEqual(
      regexSrc.includes("runBatchValidation"),
      false,
      "RegexDialog.tsx must not use JS runBatchValidation"
    );
    assert.strictEqual(
      /setTimeout\s*\([^,]+,\s*50\s*\)/.test(regexSrc),
      false,
      "RegexDialog.tsx must not wrap batch validation in setTimeout(..., 50)"
    );
    assert.ok(
      regexSrc.includes("scanParseSampleViaIpc") && regexSrc.includes("validateParseBatchViaIpc"),
      "RegexDialog.tsx must route deep scan and batch validation via Rust IPC wrappers"
    );
    assert.ok(
      regexSrc.includes("Math.min(50,"),
      "RegexDialog.tsx preview fallback must stay bounded to <= 50 rows"
    );

    const simplePanelPath = path.resolve(
      WORKSPACE_ROOT,
      "src/components/parse/SimpleParsePanel.tsx"
    );
    const simpleSrc = fs.readFileSync(simplePanelPath, "utf8");
    assert.strictEqual(
      simpleSrc.includes("traverseJsonLeaves"),
      false,
      "SimpleParsePanel.tsx must not call JS traverseJsonLeaves"
    );
    assert.strictEqual(
      simpleSrc.includes("discoverSimpleCandidates"),
      false,
      "SimpleParsePanel.tsx must not embed heavy discoverSimpleCandidates loops"
    );
    assert.ok(
      simpleSrc.includes("discoveredCandidates"),
      "SimpleParsePanel.tsx must consume Rust-discovered candidates"
    );
  });

  await asyncTest(
    "6.3 scanParseSampleViaIpc & validateParseBatchViaIpc route pulex:parse_scan_sample & pulex:parse_validate_batch via __tauriMockInvoke",
    async () => {
      const prevMock = globalThis.__tauriMockInvoke;
      const calls = [];
      try {
        delete globalThis.__tauriMockInvoke;
        if (typeof window === "undefined") {
          assert.strictEqual(parseTypes.hasTauriIpc(), false);
        }

        globalThis.__tauriMockInvoke = async (cmd, args) => {
          calls.push({ cmd, args });
          if (cmd === "pulex:parse_scan_sample") {
            return {
              samples: ['src=10.0.0.5 dst=8.8.8.8 proto=TCP bytes=1420'],
              scannedCount: 1000,
              detectedFormat: { formatType: "kv", delimiter: " ", kvAssign: "=" },
              candidates: [
                {
                  id: "kv_src",
                  sourceKeyOrIdx: "src",
                  outputColName: "src",
                  sampleVal: "10.0.0.5",
                  colType: "VARCHAR",
                  fillRate: 100,
                  enabled: true,
                },
                {
                  id: "kv_bytes",
                  sourceKeyOrIdx: "bytes",
                  outputColName: "bytes",
                  sampleVal: "1420",
                  colType: "BIGINT",
                  fillRate: 100,
                  enabled: true,
                },
              ],
            };
          }
          if (cmd === "pulex:parse_validate_batch") {
            return {
              totalEvaluated: 1000,
              unmatchedCount: 2,
              matchPct: 99.8,
              unmatchedLines: [
                { rowIdx: 41, line: "malformed_line_a" },
                { rowIdx: 88, line: "(empty / null)" },
              ],
            };
          }
          throw new Error(`Unexpected IPC command: ${cmd}`);
        };

        assert.strictEqual(parseTypes.hasTauriIpc(), true);

        const scanRes = await parseTypes.scanParseSampleViaIpc({
          tableName: "qa_logs",
          columnName: "raw_msg",
          sampleLimit: 1000,
          previewLimit: 50,
          autoDetectFormat: true,
          formatType: "kv",
          delimiter: " ",
          kvAssign: "=",
          schemaCols: ["raw_msg"],
        });

        assert.strictEqual(calls[0].cmd, "pulex:parse_scan_sample");
        assert.strictEqual(calls[0].args.tableName, "qa_logs");
        assert.strictEqual(calls[0].args.columnName, "raw_msg");
        assert.strictEqual(calls[0].args.sampleLimit, 1000);
        assert.strictEqual(calls[0].args.previewLimit, 50);
        assert.strictEqual(calls[0].args.autoDetectFormat, true);
        assert.strictEqual(scanRes.scannedCount, 1000);
        assert.strictEqual(scanRes.samples.length, 1);
        assert.strictEqual(scanRes.detectedFormat.formatType, "kv");
        assert.strictEqual(scanRes.candidates.length, 2);
        assert.strictEqual(scanRes.candidates[1].colType, "BIGINT");

        const batchRes = await parseTypes.validateParseBatchViaIpc({
          tableName: "qa_logs",
          columnName: "raw_msg",
          limit: 1000,
          mode: "simple",
          formatType: "kv",
          delimiter: " ",
          kvAssign: "=",
          hasHeader: false,
          headerSep: ": ",
          regexPattern: "",
        });

        assert.strictEqual(calls[1].cmd, "pulex:parse_validate_batch");
        assert.strictEqual(calls[1].args.tableName, "qa_logs");
        assert.strictEqual(calls[1].args.columnName, "raw_msg");
        assert.strictEqual(calls[1].args.limit, 1000);
        assert.strictEqual(calls[1].args.mode, "simple");
        assert.strictEqual(calls[1].args.formatType, "kv");
        assert.strictEqual(batchRes.totalEvaluated, 1000);
        assert.strictEqual(batchRes.unmatchedCount, 2);
        assert.strictEqual(batchRes.matchPct, 99.8);
        assert.strictEqual(batchRes.unmatchedLines.length, 2);
        assert.strictEqual(batchRes.unmatchedLines[1].line, "(empty / null)");
      } finally {
        if (prevMock === undefined) {
          delete globalThis.__tauriMockInvoke;
        } else {
          globalThis.__tauriMockInvoke = prevMock;
        }
      }
    }
  );

  await asyncTest(
    "6.4 ParseSidebar format change after same-rule auto-detect and after Reset triggers pulex:parse_scan_sample (no stale rule suppression)",
    async () => {
      const { ParseSidebar } = require(path.resolve(
        WORKSPACE_ROOT,
        "src/components/RegexDialog.tsx"
      ));
      const prevMock = globalThis.__tauriMockInvoke;
      const scanCalls = [];

      try {
        await withParseDomShim(async ({ container, render, flush, changeSelect, click }) => {
          globalThis.__tauriMockInvoke = async (cmd, args) => {
            if (cmd === "pulex:parse_scan_sample") {
              scanCalls.push(args);
              return {
                samples: ["src=10.0.0.1 dst=8.8.8.8"],
                scannedCount: 1,
                detectedFormat: { formatType: "kv", delimiter: " ", kvAssign: "=" },
                candidates: [],
              };
            }
            return {};
          };

          const baseSchema = makeSchema(["msg", "host"]);
          const vp = new ViewParams({ displayColumns: ["msg", "host"] });
          const mockDataView = {
            schema: baseSchema,
            rawData: [{ msg: "src=10.0.0.1 dst=8.8.8.8", host: "srv1" }],
            getLength: () => 1,
            getItemCount: () => 1,
            getItem: () => ({ msg: "src=10.0.0.1 dst=8.8.8.8", host: "srv1" }),
          };
          const vs = new ViewState({
            baseSchema,
            baseQuery: reltab.tableQuery("tbl_parse_gate_64"),
            dataView: mockDataView,
            viewParams: vp,
            initialViewParams: vp,
          });
          const stateRef = oneref.mkRef(
            new AppState({
              activity: "Parse",
              regexDialogOpen: true,
              parseTargetCol: "msg",
              viewState: vs,
            })
          );

          render(
            React.createElement(ParseSidebar, {
              appState: oneref.mutableGet(stateRef),
              stateRef,
            })
          );
          await flush();

          assert.strictEqual(scanCalls.length, 1, "Initial mount must fire 1 auto-detect scan");
          assert.strictEqual(scanCalls[0].autoDetectFormat, true);

          const formatSelect = container.querySelector("#minFormatSelect");
          assert.ok(formatSelect, "#minFormatSelect must render");
          assert.strictEqual(formatSelect.value, "kv");

          // Immediately change #minFormatSelect to "csv" -> must NOT be swallowed by stale suppression
          changeSelect(formatSelect, "csv");
          await flush();

          assert.strictEqual(
            scanCalls.length,
            2,
            "Changing #minFormatSelect from kv->csv after matching auto-detect must invoke pulex:parse_scan_sample"
          );
          assert.strictEqual(scanCalls[1].formatType, "csv");
          assert.strictEqual(scanCalls[1].autoDetectFormat, false);

          // Click Reset -> returns to kv and runs auto-detect scan
          const resetBtn = container.querySelector(".pulex-parse-reset-btn");
          assert.ok(resetBtn, "Reset button (.pulex-parse-reset-btn) must render");
          click(resetBtn);
          await flush();

          assert.strictEqual(scanCalls.length, 3, "Reset must trigger auto-detect scan");
          assert.strictEqual(scanCalls[2].autoDetectFormat, true);
          assert.strictEqual(scanCalls[2].formatType, "kv");
          assert.strictEqual(container.querySelector("#minFormatSelect").value, "kv");

          // Immediately change #minFormatSelect to "csv" again after Reset -> must invoke pulex:parse_scan_sample
          changeSelect(container.querySelector("#minFormatSelect"), "csv");
          await flush();

          assert.strictEqual(
            scanCalls.length,
            4,
            "Changing #minFormatSelect after Reset must invoke pulex:parse_scan_sample"
          );
          assert.strictEqual(scanCalls[3].formatType, "csv");
          assert.strictEqual(scanCalls[3].autoDetectFormat, false);
        });
      } finally {
        if (prevMock === undefined) delete globalThis.__tauriMockInvoke;
        else globalThis.__tauriMockInvoke = prevMock;
      }
    }
  );

  await asyncTest(
    "6.5 ParseSidebar guards malformed { samples: [null], detectedFormat: {} } without setting undefined format or null textarea value",
    async () => {
      const { ParseSidebar } = require(path.resolve(
        WORKSPACE_ROOT,
        "src/components/RegexDialog.tsx"
      ));
      const prevMock = globalThis.__tauriMockInvoke;

      try {
        await withParseDomShim(async ({ container, render, flush }) => {
          globalThis.__tauriMockInvoke = async (cmd) => {
            if (cmd === "pulex:parse_scan_sample") {
              return {
                samples: [null],
                scannedCount: 1,
                detectedFormat: {},
                candidates: [],
              };
            }
            return {};
          };

          const baseSchema = makeSchema(["msg", "host"]);
          const vp = new ViewParams({ displayColumns: ["msg", "host"] });
          const mockDataView = {
            schema: baseSchema,
            rawData: [{ msg: "src=10.0.0.1", host: "srv1" }],
            getLength: () => 1,
            getItemCount: () => 1,
            getItem: () => ({ msg: "src=10.0.0.1", host: "srv1" }),
          };
          const vs = new ViewState({
            baseSchema,
            baseQuery: reltab.tableQuery("tbl_parse_gate_65"),
            dataView: mockDataView,
            viewParams: vp,
            initialViewParams: vp,
          });
          const stateRef = oneref.mkRef(
            new AppState({
              activity: "Parse",
              regexDialogOpen: true,
              parseTargetCol: "msg",
              viewState: vs,
            })
          );

          render(
            React.createElement(ParseSidebar, {
              appState: oneref.mutableGet(stateRef),
              stateRef,
            })
          );
          await flush();

          const formatSelect = container.querySelector("#minFormatSelect");
          assert.ok(formatSelect, "#minFormatSelect must render");
          assert.strictEqual(formatSelect.value, "kv", "#minFormatSelect must remain valid default 'kv'");
          assert.notStrictEqual(formatSelect.value, "undefined");
          assert.ok(
            !(formatSelect._assignedValues || []).some((v) => v === undefined || v === "undefined"),
            "#minFormatSelect must never be assigned undefined"
          );

          const textarea = container.querySelector("textarea");
          assert.ok(textarea, "SampleEventBox <textarea> must render");
          assert.strictEqual(typeof textarea.value, "string");
          assert.ok(textarea.value.length > 0, "<textarea> must fall back to non-empty sample string");
          assert.notStrictEqual(textarea.value, "null");
          assert.ok(
            !(textarea._assignedValues || []).some((v) => v === null || v === undefined),
            "<textarea> must never receive null or undefined"
          );
        });
      } finally {
        if (prevMock === undefined) delete globalThis.__tauriMockInvoke;
        else globalThis.__tauriMockInvoke = prevMock;
      }
    }
  );

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}QA Optimization Gates Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runOptimizationGateTests().catch((err) => {
    console.error("Fatal error in QA Optimization Gates suite:", err);
    process.exit(1);
  });
}

module.exports = { runOptimizationGateTests };
