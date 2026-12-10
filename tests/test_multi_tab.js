/**
 * test_multi_tab.js
 *
 * Black-Box Acceptance & Regression Suite for Multi-Tab Workspace (v3.1.0):
 * - Wave A:
 *   1. src/tabManager.ts pure state model, monotonic LRU timestamps, eviction, grid capturer & sync
 *   2. less/tabBar.less standalone LESS compilation, 32px layout, theme tokens & zero blue focus rings
 *   3. src/components/TabBar.tsx runtime ReactDOM rendering, KeyBadge mode, clicks, middle-click,
 *      context menu, horizontal wheel scroll & drag-and-drop reordering
 *   4. Compliance checks (CommandAction::NewWindow preserved, zero Vietnamese diacritics)
 * - Wave B (to be expanded once Wave B lands):
 *   5. Tab lifecycle actions (src/actions.ts & src/AppState.ts)
 *   6. PivotRequester race isolation, zero-refetch switching & LRU re-hydration
 *   7. MultipleLoadingManager per-tab progress & completion routing
 *   8. AppPane / DataGrid / FilterEditor / Projects integration & keyboard shortcuts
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

const React = require("react");
const ReactDOMClient = require("react-dom/client");
// Load @blueprintjs/core before any DOM shim is attached so dom4 skips browser-only select polyfills.
require("@blueprintjs/core");
const Immutable = require("immutable");
const less = require("less");
const oneref = require("oneref");
const arrow = require("@apache-arrow/es2015-cjs");
const reltab = require("reltab");

const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
const { PagedDataView } = require(path.resolve(WORKSPACE_ROOT, "src/PagedDataView.ts"));
const { QueryView } = require(path.resolve(WORKSPACE_ROOT, "src/QueryView.ts"));
const { Timer } = require(path.resolve(WORKSPACE_ROOT, "src/Timer.ts"));
const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
const { PivotRequester } = require(path.resolve(WORKSPACE_ROOT, "src/PivotRequester.ts"));
const {
  MultipleLoadingManager,
  getCanonicalPathFromDSPath,
} = require(path.resolve(WORKSPACE_ROOT, "src/MultipleLoadingManager.ts"));
const tabManager = require(path.resolve(WORKSPACE_ROOT, "src/tabManager.ts"));
const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));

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

function makeDSPath(resourceId, subPath = ["."], providerName = "localfs") {
  return {
    sourceId: { providerName, resourceId },
    path: subPath,
  };
}

function makeFakeDataView(length = 5, currentPage = 1, pageSize = 500, schema = makeMockSchema(["id", "msg"])) {
  const rows = Array.from({ length }, (_, idx) => ({ id: idx + 1, msg: `row-${idx + 1}` }));
  return new PagedDataView(schema, length, 0, rows, currentPage, pageSize, false);
}

function makeTestViewState({
  dsPath = makeDSPath("C:\\logs\\sample.csv"),
  withDataView = true,
  dirty = false,
  currentPage = 1,
  pageSize = 500,
  queryError = null,
  baseSchema = null,
  dbc = null,
  baseQuery = reltab.tableQuery("tbl_sample"),
  queryView = new QueryView({
    baseQuery,
    query: baseQuery,
    fullRowQuery: baseQuery,
    baseRowCount: 10,
    filterRowCount: 10,
    rowCount: 10,
  }),
} = {}) {
  const initialVp = new ViewParams({ showHiddenCols: false });
  const vp = dirty ? initialVp.set("showHiddenCols", true) : initialVp;
  return new ViewState({
    dbc,
    dsPath,
    baseQuery,
    baseSchema,
    viewParams: vp,
    initialViewParams: initialVp,
    queryView,
    dataView: withDataView ? makeFakeDataView(10, currentPage, pageSize, baseSchema || makeMockSchema(["id", "msg"])) : null,
    currentPage,
    pageSize,
    queryError,
  });
}

function makeMockSchema(cols = ["id", "msg"]) {
  const meta = {};
  for (const c of cols) {
    meta[c] = {
      displayName: c,
      columnType:
        c === "Rec" || c === "id"
          ? reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName
          : reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName,
    };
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

function makeViewPageIpc(schema, rows, metaOverrides = {}) {
  const cols = {};
  for (const col of schema.columns) {
    const vals = rows.map((r) => r[col]);
    const isInt = col === "id" || col === "Rec";
    cols[col] = isInt
      ? arrow.makeVector(new Int32Array(vals.map((v) => Number(v ?? 0))))
      : arrow.vectorFromArray(
          vals.map((v) => (v == null ? "" : String(v))),
          new arrow.Utf8()
        );
  }
  const meta = {
    baseRowCount: rows.length,
    filterRowCount: rows.length,
    totalRowCount: rows.length,
    effectiveSortKey: [],
    projectedCols: schema.columns,
    offset: 0,
    limit: rows.length,
    currentPage: 1,
    pageSize: 500,
    isPartialCache: false,
    ...metaOverrides,
  };
  return makeArrowStream(cols, [
    ["toadSchema", JSON.stringify(schema.toJSON())],
    ["pulexViewMeta", JSON.stringify(meta)],
  ]);
}

function makeOpenTableIpc(tableName, schema, rows, metaOverrides = {}) {
  const cols = {};
  for (const col of schema.columns) {
    const vals = rows.map((r) => r[col]);
    const isInt = col === "id" || col === "Rec";
    cols[col] = isInt
      ? arrow.makeVector(new Int32Array(vals.map((v) => Number(v ?? 0))))
      : arrow.vectorFromArray(
          vals.map((v) => (v == null ? "" : String(v))),
          new arrow.Utf8()
        );
  }
  const viewMeta = {
    baseRowCount: rows.length,
    filterRowCount: rows.length,
    totalRowCount: rows.length,
    effectiveSortKey: [],
    projectedCols: schema.columns,
    offset: 0,
    limit: rows.length,
    currentPage: 1,
    pageSize: 500,
    isPartialCache: false,
    ...metaOverrides,
  };
  const openMeta = {
    isContainer: false,
    tableName,
    baseSchema: schema.toJSON(),
    displayColumns: schema.columns,
  };
  return makeArrowStream(cols, [
    ["toadSchema", JSON.stringify(schema.toJSON())],
    ["pulexViewMeta", JSON.stringify(viewMeta)],
    ["pulexOpenMeta", JSON.stringify(openMeta)],
  ]);
}

function makeMockRtcAndDbc(tableByPath = new Map(), overrides = {}) {
  const evalCalls = [];
  const rowCountCalls = [];
  const makeDbc = (resourceId) => ({
    sourceId: { providerName: "localfs", resourceId },
    getRootNode: async () => ({
      id: ".",
      displayName: resourceId.split(/[/\\]/).pop() || "dataset",
      isContainer: false,
    }),
    getChildren: async () => [],
    getTableName: async (dsPath) => {
      const rid = dsPath?.sourceId?.resourceId || resourceId;
      return tableByPath.get(rid) || `tbl_${rid.split(/[/\\]/).pop().replace(/\W+/g, "_")}`;
    },
    getTableSchema: async () => overrides.schema || makeMockSchema(["id", "msg"]),
    rowCount: async (q) => {
      rowCountCalls.push({ resourceId, q });
      return overrides.rowCount ?? 3;
    },
    evalQuery: async (q, offset, limit) => {
      evalCalls.push({ resourceId, q, offset, limit });
      if (overrides.evalQuery) {
        return overrides.evalQuery(q, offset, limit, resourceId);
      }
      const schema = overrides.schema || makeMockSchema(["id", "msg"]);
      return new reltab.TableRep(schema, [
        { id: 1, msg: `row1-${resourceId}` },
        { id: 2, msg: `row2-${resourceId}` },
        { id: 3, msg: `row3-${resourceId}` },
      ]);
    },
  });
  return {
    evalCalls,
    rowCountCalls,
    rtc: {
      connect: async (sourceId) => makeDbc(sourceId?.resourceId || "unknown"),
    },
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

function makeKeyEvent(overrides = {}) {
  const evt = {
    key: "",
    code: "",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    target: null,
    defaultPrevented: false,
    preventDefaultCalled: false,
    stopPropagationCalled: false,
    stopImmediatePropagationCalled: false,
    preventDefault() {
      evt.preventDefaultCalled = true;
      evt.defaultPrevented = true;
    },
    stopPropagation() {
      evt.stopPropagationCalled = true;
      evt._stopped = true;
    },
    stopImmediatePropagation() {
      evt.stopImmediatePropagationCalled = true;
      evt._immediateStopped = true;
      evt._stopped = true;
    },
    ...overrides,
  };
  return evt;
}

// Supports both Wave A AppState (without tabs/activeTabId fields yet) and Wave B AppState
const baseAppProps = new AppState().toObject();
const CompatAppState = Object.prototype.hasOwnProperty.call(baseAppProps, "tabs")
  ? AppState
  : Immutable.Record({
      ...baseAppProps,
      tabs: Immutable.List(),
      activeTabId: null,
    });

function makeTabAppState(overrides = {}) {
  return new CompatAppState({
    tabs: Immutable.List(),
    activeTabId: null,
    ...overrides,
  });
}

function extractFocusBlocks(source) {
  const blocks = [];
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      !/:focus(-visible|-within)?\b|\.is-focused\b/.test(line) ||
      line.trim().startsWith("//") ||
      line.trim().startsWith("/*") ||
      line.trim().startsWith("*")
    ) {
      continue;
    }

    let braceIdx = -1;
    let cursorLine = i;
    let headerText = "";
    while (cursorLine < lines.length) {
      headerText += (cursorLine > i ? "\n" : "") + lines[cursorLine];
      const openPos = lines[cursorLine].indexOf("{");
      if (openPos !== -1) {
        braceIdx = openPos;
        break;
      }
      if (lines[cursorLine].includes(";")) {
        break;
      }
      cursorLine++;
    }
    if (braceIdx === -1) continue;

    let depth = 0;
    let body = "";
    let endLine = cursorLine;
    for (let l = cursorLine; l < lines.length; l++) {
      const txt = lines[l];
      const startCol = l === cursorLine ? braceIdx : 0;
      for (let c = startCol; c < txt.length; c++) {
        const ch = txt[c];
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            body += txt.slice(startCol, c + 1);
            endLine = l;
            l = lines.length;
            break;
          }
        }
      }
      if (depth > 0) {
        body += txt.slice(startCol) + "\n";
      }
    }
    blocks.push({ line: i + 1, header: headerText.trim(), body });
    i = endLine;
  }
  return blocks;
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
      this.disabled = false;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this.scrollLeft = 0;
      this.scrollTop = 0;
      this.scrollWidth = 0;
      this.clientWidth = 0;
      this._rect = { top: 0, left: 0, width: 140, height: 32, right: 140, bottom: 32 };
      this._scrollIntoViewCalls = [];
      this.classList = {
        add: (...cls) => {
          const set = new Set((this.className || "").split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = Array.from(set).join(" ");
        },
        remove: (...cls) => {
          const set = new Set((this.className || "").split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = Array.from(set).join(" ");
        },
        contains: (c) => (this.className || "").split(/\s+/).includes(c),
      };
    }

    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }

    get value() {
      if (this.tagName === "SELECT") {
        const selOpt = this.options.find((o) => o.selected);
        return selOpt ? selOpt.value : this.options[0]?.value ?? "";
      }
      return this._value !== undefined ? this._value : this.attributes.value ?? "";
    }

    set value(v) {
      this._value = v === undefined || v === null ? "" : String(v);
    }

    get options() {
      return this.querySelectorAll("option");
    }

    get selected() {
      return Boolean(this._selected);
    }

    set selected(v) {
      this._selected = Boolean(v);
    }

    getBoundingClientRect() {
      return this._rect;
    }

    closest(sel) {
      const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (selectors.some((s) => (this.className !== undefined && cur.querySelectorAll) && matchesSimple(cur, s))) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }

    blur() {
      if (docRef && docRef.activeElement === this) {
        docRef.activeElement = docRef.body;
      }
    }

    select() {}

    scrollIntoView(opts) {
      this._scrollIntoViewCalls.push(opts);
    }

    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
      if (k === "disabled") this.disabled = v !== "false";
      if (k === "value") this._value = String(v);
      if (k === "checked") this.checked = v !== "false";
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = String(v);
      }
    }

    getAttribute(k) {
      if (k === "class") return this.className || null;
      return Object.prototype.hasOwnProperty.call(this.attributes, k)
        ? this.attributes[k]
        : null;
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
      if (!ev.preventDefault) {
        ev.preventDefault = () => {
          ev.defaultPrevented = true;
        };
      }
      if (!ev.stopPropagation) {
        ev.stopPropagation = () => {
          ev._stopped = true;
        };
      }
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
      if (docRef) {
        docRef.activeElement = this;
      }
    }

    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
    }

    querySelectorAll(sel) {
      const selectors = sel
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const out = [];
      const seen = new Set();
      const matchesSingle = (el, compound) => {
        let rest = compound;
        const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
        if (tagMatch) {
          if (el.tagName !== tagMatch[0].toUpperCase()) return false;
          rest = rest.slice(tagMatch[0].length);
        }
        while (rest.length > 0) {
          if (rest[0] === ".") {
            const m = rest.slice(1).match(/^[^.\[#\s]+/);
            if (!m) return false;
            if (!(el.className || "").split(/\s+/).includes(m[0])) return false;
            rest = rest.slice(1 + m[0].length);
          } else if (rest[0] === "#") {
            const m = rest.slice(1).match(/^[^.\[#\s]+/);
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
      };
      const matchesChain = (el, parts) => {
        if (parts.length === 1) return matchesSingle(el, parts[0]);
        if (!matchesSingle(el, parts[parts.length - 1])) return false;
        let idx = parts.length - 2;
        let cur = el.parentNode;
        while (cur && idx >= 0) {
          if (cur.nodeType === 1 && matchesSingle(cur, parts[idx])) {
            idx--;
          }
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
        ? this.children
            .map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent) ?? "")
            .join("")
        : this._text || "";
    }

    get firstChild() {
      return this.children[0] || null;
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return this.parentNode.children[i + 1] || null;
    }
  }

  function matchesSimple(el, compound) {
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

  class FakeHTMLIFrameElement extends FakeNode {}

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
    get textContent() {
      return this.nodeValue;
    },
    set textContent(v) {
      this.nodeValue = String(v);
    },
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

  return { doc, FakeNode, FakeHTMLIFrameElement };
}

async function withDomShim(fn) {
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

  const { doc, FakeNode, FakeHTMLIFrameElement } = createDomShim();
  const winCaptureListeners = {};
  const winBubbleListeners = {};
  const storageMap = new Map();
  const localStorageShim = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
  };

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
  globalThis.HTMLIFrameElement = FakeHTMLIFrameElement;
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
  globalThis.MouseEvent = class MouseEvent extends globalThis.Event {
    constructor(type, opts = {}) {
      super(type, opts);
    }
  };
  globalThis.addEventListener = (t, fn, opts) => {
    const capture = opts === true || Boolean(opts && opts.capture);
    const map = capture ? winCaptureListeners : winBubbleListeners;
    if (!map[t]) map[t] = [];
    map[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn, opts) => {
    const capture = opts === true || Boolean(opts && opts.capture);
    const map = capture ? winCaptureListeners : winBubbleListeners;
    if (map[t]) {
      map[t] = map[t].filter((f) => f !== fn);
    }
  };
  globalThis.dispatchEvent = (ev) => {
    if (!ev.preventDefault) {
      ev.preventDefault = () => {
        ev.defaultPrevented = true;
      };
    }
    if (!ev.stopPropagation) {
      ev.stopPropagation = () => {
        ev._stopped = true;
      };
    }
    if (!ev.stopImmediatePropagation) {
      ev.stopImmediatePropagation = () => {
        ev._immediateStopped = true;
        ev._stopped = true;
      };
    }
    for (const fn of [...(winCaptureListeners[ev.type] || [])]) {
      fn(ev);
      if (ev._immediateStopped) break;
    }
    if (!ev._stopped) {
      for (const fn of [...(winBubbleListeners[ev.type] || [])]) {
        fn(ev);
        if (ev._immediateStopped) break;
      }
    }
    return !ev.defaultPrevented;
  };
  const activeTimers = new Set();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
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
    root,
    localStorage: localStorageShim,
    render(el) {
      React.act(() => {
        root.render(el);
      });
    },
    dispatchDomEvent(el, type, extra = {}) {
      assert.ok(el, `Expected DOM element for event ${type}`);
      const ev = {
        type,
        bubbles: true,
        cancelable: true,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this._stopped = true;
        },
        stopImmediatePropagation() {
          this._immediateStopped = true;
          this._stopped = true;
        },
        ...extra,
      };
      React.act(() => {
        el.dispatchEvent(ev);
      });
      return ev;
    },
    click(el, extra = {}) {
      return helpers.dispatchDomEvent(el, "click", extra);
    },
    mouseDown(el, extra = {}) {
      return helpers.dispatchDomEvent(el, "mousedown", { clientX: 0, clientY: 0, ...extra });
    },
    contextMenu(el, extra = {}) {
      return helpers.dispatchDomEvent(el, "contextmenu", { clientX: 120, clientY: 20, ...extra });
    },
    dispatchWindowEvent(type, extra = {}) {
      const ev = new globalThis.Event(type, extra);
      React.act(() => {
        globalThis.dispatchEvent(ev);
      });
      return ev;
    },
  };

  try {
    return await fn(helpers);
  } finally {
    try {
      React.act(() => {
        root.unmount();
      });
    } catch {
      // Ignore unmount cleanup errors
    }
    for (const id of activeTimers) {
      origClearTimeout(id);
    }
    activeTimers.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    for (const k of keys) {
      if (prev[k]) {
        Object.defineProperty(globalThis, k, prev[k]);
      } else {
        delete globalThis[k];
      }
    }
  }
}

async function withStubbedTabActions(stubs, fn) {
  const actionsMod = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
  const prevDescriptors = {};
  for (const key of Object.keys(stubs)) {
    prevDescriptors[key] = Object.getOwnPropertyDescriptor(actionsMod, key);
    Object.defineProperty(actionsMod, key, {
      configurable: true,
      writable: true,
      enumerable: true,
      value: stubs[key],
    });
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(stubs)) {
      if (prevDescriptors[key]) {
        Object.defineProperty(actionsMod, key, prevDescriptors[key]);
      } else {
        delete actionsMod[key];
      }
    }
  }
}

async function runMultiTabTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}           PULEX MULTI-TAB WORKSPACE VERIFICATION SUITE               ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // -------------------------------------------------------------------------
  // SECTION 1: src/tabManager.ts Pure State Model, LRU Eviction & Sync
  // -------------------------------------------------------------------------
  console.log(`${BOLD}${YELLOW}--- SECTION 1: src/tabManager.ts State Model & LRU Eviction ---${RESET}`);

  test("1.1 MAX_HOT_TAB_DATAVIEWS === 4 and createDefaultTabUiState defaults & overrides", () => {
    assert.strictEqual(tabManager.MAX_HOT_TAB_DATAVIEWS, 4);

    const defaults = tabManager.createDefaultTabUiState();
    assert.deepStrictEqual(defaults, {
      filterOpen: false,
      filterDraftSql: "",
      expandedEvent: null,
      regexDialogOpen: false,
      parseTargetCol: null,
      scrollTop: 0,
      scrollLeft: 0,
      activeRow: null,
      activeCol: null,
    });

    const overridden = tabManager.createDefaultTabUiState({
      filterOpen: true,
      filterDraftSql: "level == 'ERROR'",
      scrollTop: 240,
      scrollLeft: 32,
      activeRow: 12,
      activeCol: 3,
      regexDialogOpen: true,
      parseTargetCol: "msg",
    });
    assert.strictEqual(overridden.filterOpen, true);
    assert.strictEqual(overridden.filterDraftSql, "level == 'ERROR'");
    assert.strictEqual(overridden.scrollTop, 240);
    assert.strictEqual(overridden.scrollLeft, 32);
    assert.strictEqual(overridden.activeRow, 12);
    assert.strictEqual(overridden.activeCol, 3);
    assert.strictEqual(overridden.regexDialogOpen, true);
    assert.strictEqual(overridden.parseTargetCol, "msg");
    assert.strictEqual(overridden.expandedEvent, null);
  });

  test("1.2 getTabTitleFromDSPath handles null, path basename, resourceId fallback & dataset fallback", () => {
    assert.strictEqual(tabManager.getTabTitleFromDSPath(null), "New Tab");

    assert.strictEqual(
      tabManager.getTabTitleFromDSPath(makeDSPath("C:\\root", [".", "sub", "security.evtx"])),
      "security.evtx"
    );
    assert.strictEqual(
      tabManager.getTabTitleFromDSPath(makeDSPath("D:/data/auth_events.jsonl", ["."])),
      "auth_events.jsonl"
    );
    assert.strictEqual(
      tabManager.getTabTitleFromDSPath({ sourceId: { providerName: "duckdb", resourceId: "" }, path: [] }),
      "dataset"
    );
  });

  test("1.3 createTabEntry generates unique IDs, derives title & canonicalPath, and calculates isDirty", () => {
    const emptyTab1 = tabManager.createTabEntry();
    const emptyTab2 = tabManager.createTabEntry();
    assert.notStrictEqual(emptyTab1.tabId, emptyTab2.tabId);
    assert.strictEqual(emptyTab1.title, "New Tab");
    assert.strictEqual(emptyTab1.canonicalPath, null);
    assert.strictEqual(emptyTab1.isDirty, false);

    const dsPath = makeDSPath("C:\\Logs\\Network", [".", "traffic.parquet"]);
    const cleanVs = makeTestViewState({ dsPath, dirty: false });
    const cleanTab = tabManager.createTabEntry({ dsPath, viewState: cleanVs });
    assert.strictEqual(cleanTab.title, "traffic.parquet");
    assert.strictEqual(cleanTab.canonicalPath, "c:\\logs\\network\\traffic.parquet");
    assert.strictEqual(cleanTab.isDirty, false);

    const dirtyVs = makeTestViewState({ dsPath, dirty: true });
    const dirtyTab = tabManager.createTabEntry({ dsPath, viewState: dirtyVs });
    assert.strictEqual(dirtyTab.isDirty, true);
  });

  test("1.4 findTabByCanonicalPath matches case-insensitively with slash normalization", () => {
    const t1 = tabManager.createTabEntry({
      dsPath: makeDSPath("C:\\Case01\\SubDir\\events.csv"),
    });
    const t2 = tabManager.createTabEntry({
      dsPath: makeDSPath("D:/Archive/audit.jsonl"),
    });
    const tabs = Immutable.List([t1, t2]);

    assert.strictEqual(
      tabManager.findTabByCanonicalPath(tabs, "c:/case01//subdir/EVENTS.CSV")?.tabId,
      t1.tabId
    );
    assert.strictEqual(
      tabManager.findTabByCanonicalPath(tabs, "d:\\archive\\audit.jsonl")?.tabId,
      t2.tabId
    );
    assert.strictEqual(tabManager.findTabByCanonicalPath(tabs, "c:\\missing.csv"), undefined);
    assert.strictEqual(tabManager.findTabByCanonicalPath(tabs, ""), undefined);
  });

  test("1.5 computeNextActiveTabAfterClose resolves last, middle, rightmost, and inactive close cases", () => {
    const t1 = tabManager.createTabEntry({ tabId: "t1", title: "One" });
    const t2 = tabManager.createTabEntry({ tabId: "t2", title: "Two" });
    const t3 = tabManager.createTabEntry({ tabId: "t3", title: "Three" });

    assert.strictEqual(tabManager.computeNextActiveTabAfterClose(Immutable.List([t1]), "t1", "t1"), null);

    const threeTabs = Immutable.List([t1, t2, t3]);
    // Closing active middle tab selects right neighbor
    assert.strictEqual(tabManager.computeNextActiveTabAfterClose(threeTabs, "t2", "t2"), "t3");
    // Closing active leftmost tab selects right neighbor
    assert.strictEqual(tabManager.computeNextActiveTabAfterClose(threeTabs, "t1", "t1"), "t2");
    // Closing active rightmost tab selects left neighbor
    assert.strictEqual(tabManager.computeNextActiveTabAfterClose(threeTabs, "t3", "t3"), "t2");
    // Closing inactive tab keeps current active tab
    assert.strictEqual(tabManager.computeNextActiveTabAfterClose(threeTabs, "t1", "t3"), "t3");
    // Unknown closing tab keeps current active tab
    assert.strictEqual(tabManager.computeNextActiveTabAfterClose(threeTabs, "nope", "t2"), "t2");
  });

  test("1.6 nextActivationTimestamp preserves strict monotonic ordering within the same millisecond", () => {
    const futureAnchor = Date.now() + 60000;
    const t1 = tabManager.createTabEntry({ tabId: "t1", lastActivatedAt: futureAnchor });
    const t2 = tabManager.createTabEntry({ tabId: "t2", lastActivatedAt: futureAnchor + 1 });
    let tabs = Immutable.List([t1, t2]);

    const tsA = tabManager.nextActivationTimestamp(tabs);
    assert.strictEqual(tsA, futureAnchor + 2);
    tabs = tabs.push(tabManager.createTabEntry({ tabId: "t3", lastActivatedAt: tsA }));

    const tsB = tabManager.nextActivationTimestamp(tabs);
    assert.ok(tsB > tsA, "Sequential same-ms activation timestamps must strictly increase");
    assert.strictEqual(tsB, tsA + 1);
  });

  test("1.7 evictColdTabDataViews keeps MAX_HOT_TAB_DATAVIEWS (4) hot incl. activeTabId and preserves non-dataView state", () => {
    const expanded = {
      rowData: { Rec: 42, msg: "expanded payload" },
      rowIndex: 41,
      isLoadingFullRow: false,
      fullRowError: null,
    };
    const makeHotTab = (id, ts, extra = {}) =>
      tabManager.createTabEntry({
        tabId: id,
        dsPath: makeDSPath(`C:\\logs\\${id}.csv`),
        viewState: makeTestViewState({
          dsPath: makeDSPath(`C:\\logs\\${id}.csv`),
          dirty: true,
          currentPage: 3,
          pageSize: 250,
          withDataView: true,
        }),
        uiState: {
          filterOpen: true,
          filterDraftSql: `src == '${id}'`,
          expandedEvent: expanded,
          scrollTop: 512,
          scrollLeft: 64,
          activeRow: 7,
          activeCol: 2,
        },
        lastActivatedAt: ts,
        createdAt: ts,
        ...extra,
      });

    // tActive is oldest timestamp (100), yet MUST stay hot because it is activeTabId!
    // Among inactive tabs [t2(200), t3(300), t4(400), t5(500), t6(600)],
    // t2 and t3 are oldest inactive and must be evicted so total hot = 4 (tActive, t4, t5, t6).
    const tActive = makeHotTab("tActive", 100);
    const t2 = makeHotTab("t2", 200);
    const t3 = makeHotTab("t3", 300);
    const t4 = makeHotTab("t4", 400);
    const t5 = makeHotTab("t5", 500);
    const t6 = makeHotTab("t6", 600);

    const tabs = Immutable.List([tActive, t2, t3, t4, t5, t6]);
    const evicted = tabManager.evictColdTabDataViews(tabs, "tActive");

    const byId = new Map(evicted.map((t) => [t.tabId, t]));
    assert.notStrictEqual(byId.get("tActive").viewState.dataView, null, "Active tab must remain hot");
    assert.strictEqual(byId.get("t2").viewState.dataView, null, "Oldest inactive tab t2 must be evicted");
    assert.strictEqual(byId.get("t3").viewState.dataView, null, "2nd oldest inactive tab t3 must be evicted");
    assert.notStrictEqual(byId.get("t4").viewState.dataView, null, "t4 must stay hot");
    assert.notStrictEqual(byId.get("t5").viewState.dataView, null, "t5 must stay hot");
    assert.notStrictEqual(byId.get("t6").viewState.dataView, null, "t6 must stay hot");

    // Verify all non-dataView fields and UI state on evicted tabs are preserved intact
    const ev2 = byId.get("t2");
    assert.strictEqual(ev2.viewState.viewParams, t2.viewState.viewParams);
    assert.strictEqual(ev2.viewState.queryView, t2.viewState.queryView);
    assert.strictEqual(ev2.viewState.currentPage, 3);
    assert.strictEqual(ev2.viewState.pageSize, 250);
    assert.strictEqual(ev2.isDirty, true);
    assert.deepStrictEqual(ev2.uiState, {
      filterOpen: true,
      filterDraftSql: "src == 't2'",
      expandedEvent: expanded,
      regexDialogOpen: false,
      parseTargetCol: null,
      scrollTop: 512,
      scrollLeft: 64,
      activeRow: 7,
      activeCol: 2,
    });
  });

  test("1.8 registerActiveGridCapturer & captureActiveGridState capture synchronously and dispose safely", () => {
    let calls = 0;
    const dispose = tabManager.registerActiveGridCapturer(() => {
      calls++;
    });
    tabManager.captureActiveGridState();
    assert.strictEqual(calls, 1);
    dispose();
    tabManager.captureActiveGridState();
    assert.strictEqual(calls, 1, "Disposed capturer must no longer run");

    // Throwing capturer must not propagate out of captureActiveGridState
    const disposeThrowing = tabManager.registerActiveGridCapturer(() => {
      throw new Error("headless test failure");
    });
    assert.doesNotThrow(() => tabManager.captureActiveGridState());
    disposeThrowing();
  });

  test("1.9 syncActiveTabToAppState & applyTabViewStateUpdate preserve legacy mode, project active tab, isolate background tabs & discard closed tabs", () => {
    // Legacy mode (activeTabId === null && tabs.isEmpty())
    const legacyVs = makeTestViewState({ dirty: false });
    const legacyState = makeTabAppState({
      activeTabId: null,
      tabs: Immutable.List(),
      viewState: legacyVs,
      windowTitle: "sample.csv",
    });
    assert.strictEqual(
      tabManager.syncActiveTabToAppState(legacyState),
      legacyState,
      "Legacy state without tabs must remain untouched"
    );
    const updatedLegacy = tabManager.applyTabViewStateUpdate(legacyState, null, (vs) =>
      vs.set("currentPage", 4)
    );
    assert.strictEqual(updatedLegacy.viewState.currentPage, 4);

    // Multi-tab mode
    const vsA = makeTestViewState({ dsPath: makeDSPath("C:\\logs\\alpha.csv"), dirty: false });
    const vsB = makeTestViewState({ dsPath: makeDSPath("C:\\logs\\beta.csv"), dirty: false });
    const tabA = tabManager.createTabEntry({
      tabId: "tabA",
      dsPath: vsA.dsPath,
      viewState: vsA,
      uiState: { regexDialogOpen: true, parseTargetCol: "msg" },
    });
    const tabB = tabManager.createTabEntry({
      tabId: "tabB",
      dsPath: vsB.dsPath,
      viewState: vsB,
      loadingState: {
        isLoading: true,
        fileName: "beta.csv",
        dsPath: vsB.dsPath,
        percent: 55,
      },
    });

    const multiState = makeTabAppState({
      tabs: Immutable.List([tabA, tabB]),
      activeTabId: "tabA",
      activity: "None",
    });

    const syncedA = tabManager.syncActiveTabToAppState(multiState);
    assert.strictEqual(syncedA.viewState, vsA);
    assert.strictEqual(syncedA.windowTitle, "alpha.csv - Pulex");
    assert.strictEqual(syncedA.regexDialogOpen, true);
    assert.strictEqual(syncedA.parseTargetCol, "msg");
    assert.strictEqual(syncedA.activity, "Parse");

    // Background update targeting tabB must update tabB in tabs without clobbering active tabA's viewState
    const afterBgUpdate = tabManager.applyTabViewStateUpdate(syncedA, "tabB", (vs) =>
      vs.set("viewParams", vs.viewParams.set("showHiddenCols", true)).set("currentPage", 2)
    );
    assert.strictEqual(afterBgUpdate.viewState, vsA, "Active viewState must stay tabA's viewState");
    const updatedTabB = afterBgUpdate.tabs.find((t) => t.tabId === "tabB");
    assert.strictEqual(updatedTabB.viewState.currentPage, 2);
    assert.strictEqual(updatedTabB.isDirty, true);

    // Active update targeting tabA projects immediately
    const afterActiveUpdate = tabManager.applyTabViewStateUpdate(afterBgUpdate, "tabA", (vs) =>
      vs.set("currentPage", 9)
    );
    assert.strictEqual(afterActiveUpdate.viewState.currentPage, 9);

    // Closed tab update is cleanly discarded
    const afterClosedUpdate = tabManager.applyTabViewStateUpdate(afterActiveUpdate, "closed-id", (vs) =>
      vs.set("currentPage", 99)
    );
    assert.strictEqual(afterClosedUpdate, afterActiveUpdate);

    // Non-empty activeTabId when tabs is empty resets cleanly
    const staleEmpty = makeTabAppState({
      tabs: Immutable.List(),
      activeTabId: "ghost",
      viewState: vsA,
    });
    const resetEmpty = tabManager.syncActiveTabToAppState(staleEmpty);
    assert.strictEqual(resetEmpty.activeTabId, null);
    assert.strictEqual(resetEmpty.viewState, null);
    assert.strictEqual(resetEmpty.windowTitle, "Pulex");
  });

  // -------------------------------------------------------------------------
  // SECTION 2: less/tabBar.less Standalone Compilation & Theme/Focus Rules
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: less/tabBar.less Compilation, Theme & Zero Blue Focus Rings ---${RESET}`);

  await asyncTest("2.1 less/tabBar.less compiles standalone, avoids clipped 32px height, uses --pulex-group-data, dark theme & semantic :focus-visible rings", async () => {
    const tabBarLessPath = path.resolve(WORKSPACE_ROOT, "less/tabBar.less");
    const tabBarLess = fs.readFileSync(tabBarLessPath, "utf8");
    const compiled = (await less.render(tabBarLess)).css;
    assert.ok(compiled.length > 0, "less/tabBar.less must compile standalone cleanly");

    // Reflow-safe min-height: 32px; height: auto (no max-height: 32px / overflow: hidden clipping)
    assert.ok(
      /\.pulex-tab-bar\s*\{[^}]*min-height:\s*32px;/i.test(compiled) &&
        /\.pulex-tab-bar\s*\{[^}]*height:\s*auto;/i.test(compiled),
      ".pulex-tab-bar must define min-height: 32px and height: auto"
    );
    assert.strictEqual(
      /\.pulex-tab-bar\s*\{[^}]*max-height:\s*32px;/i.test(compiled),
      false,
      ".pulex-tab-bar must NOT lock max-height: 32px"
    );

    // --pulex-group-data active accent & .bp4-dark / .toad-dark support
    assert.ok(
      compiled.includes("--pulex-group-data"),
      "Compiled tabBar CSS must use --pulex-group-data accent token"
    );
    assert.ok(
      compiled.includes(".bp4-dark .pulex-tab-bar") && compiled.includes(".toad-dark .pulex-tab-bar"),
      "Compiled tabBar CSS must support both .bp4-dark and .toad-dark themes"
    );

    // Zero blue focus rings across all focus blocks & semantic :focus-visible replacement
    const focusBlocks = extractFocusBlocks(tabBarLess);
    assert.ok(focusBlocks.length > 0, "less/tabBar.less must explicitly define focus rules");
    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;
    let hasFocusVisibleRing = false;
    for (const blk of focusBlocks) {
      assert.strictEqual(
        blueFocusPattern.test(blk.body),
        false,
        `less/tabBar.less:${blk.line} focus block must not contain blue color or --md-sys-color-primary`
      );
      if (/:focus-visible\b/.test(blk.header)) {
        assert.strictEqual(
          /outline:\s*none\s*!important/i.test(blk.body) && !/var\(--pulex-focus-ring/.test(blk.body),
          false,
          `less/tabBar.less:${blk.line} :focus-visible must not strip outline without --pulex-focus-ring replacement`
        );
        if (/var\(--pulex-focus-ring/.test(blk.body)) {
          hasFocusVisibleRing = true;
        }
      }
    }
    assert.ok(hasFocusVisibleRing, "less/tabBar.less must define :focus-visible indicator using var(--pulex-focus-ring)");
  });

  // -------------------------------------------------------------------------
  // SECTION 3: src/components/TabBar.tsx ReactDOM Rendering & Interactions
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: src/components/TabBar.tsx ReactDOM Rendering & Interactions ---${RESET}`);

  await asyncTest("3.1 TabBar renders status icons, dirty dot, tooltip, close button, + button, and KeyBadge mode visibility", async () => {
    const { TabBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/TabBar.tsx"));

    await withDomShim(async ({ container, render }) => {
      const dsCsv = makeDSPath("C:\\Evidence\\Case01\\access.csv");
      const dsJson = makeDSPath("C:\\Evidence\\Case01\\errors.jsonl");
      const dsParquet = makeDSPath("C:\\Evidence\\Case01\\metrics.parquet");

      const tLoading = tabManager.createTabEntry({
        tabId: "t-loading",
        dsPath: dsCsv,
        loadingState: { isLoading: true, fileName: "access.csv", dsPath: dsCsv, percent: 40 },
      });
      const tError = tabManager.createTabEntry({
        tabId: "t-error",
        dsPath: dsJson,
        loadingState: {
          isLoading: false,
          fileName: "errors.jsonl",
          dsPath: dsJson,
          percent: 0,
          error: "Corrupt JSON line",
        },
      });
      const tDirty = tabManager.createTabEntry({
        tabId: "t-dirty",
        dsPath: dsParquet,
        viewState: makeTestViewState({ dsPath: dsParquet, dirty: true }),
      });
      const tEmpty = tabManager.createTabEntry({
        tabId: "t-empty",
      });

      const appState = makeTabAppState({
        tabs: Immutable.List([tLoading, tError, tDirty, tEmpty]),
        activeTabId: "t-dirty",
      });
      const stateRef = oneref.mkRef(appState);

      // Default KeyBadge mode = "hidden"
      keyboardNav.setKeyBadgeMode("hidden");
      render(React.createElement(TabBar, { appState, stateRef }));

      const rootEl = container.querySelector(".pulex-tab-bar");
      assert.ok(rootEl, "TabBar must render .pulex-tab-bar");
      assert.strictEqual(rootEl.getAttribute("data-pulex-group"), "data");

      const wrappers = container.querySelectorAll(".pulex-tab-wrapper");
      const items = container.querySelectorAll(".pulex-tab-item");
      assert.strictEqual(items.length, 4, "Must render 4 tab items");
      assert.strictEqual(wrappers.length, 4, "Must render 4 .pulex-tab-wrapper shells");
      for (let i = 0; i < items.length; i++) {
        assert.strictEqual(items[i].getAttribute("role"), "tab");
        assert.strictEqual(items[i].querySelector(".pulex-tab-close-btn") === null, true, "Close button must NOT be nested inside role='tab'");
      }

      // Active state & aria-selected
      assert.strictEqual(items[2].classList.contains("is-active"), true);
      assert.strictEqual(items[2].getAttribute("aria-selected"), "true");
      assert.strictEqual(items[0].classList.contains("is-active"), false);
      assert.strictEqual(items[0].getAttribute("aria-selected"), "false");

      // Status icons: loading spinner, error icon, dataset icon, empty document icon
      assert.ok(items[0].querySelector(".pulex-tab-spinner"), "Loading tab must render .pulex-tab-spinner");
      assert.ok(items[1].querySelector(".pulex-tab-error-icon"), "Error tab must render .pulex-tab-error-icon");
      assert.ok(items[2].querySelector(".bp4-icon"), "Dataset tab must render format icon");
      assert.ok(items[3].querySelector(".pulex-tab-empty-icon"), "Empty tab must render .pulex-tab-empty-icon");

      // Title + full path tooltip
      const dirtyTitleEl = items[2].querySelector(".pulex-tab-title");
      assert.strictEqual(dirtyTitleEl.textContent, "metrics.parquet");
      assert.strictEqual(dirtyTitleEl.getAttribute("title"), "C:\\Evidence\\Case01\\metrics.parquet");

      // Dirty dot rendered ONLY on dirty tab
      assert.ok(items[2].querySelector(".pulex-tab-dirty-dot"), "Dirty tab must render .pulex-tab-dirty-dot");
      assert.strictEqual(items[2].querySelector(".pulex-tab-dirty-dot").textContent, "•");
      assert.strictEqual(items[0].querySelector(".pulex-tab-dirty-dot"), null);

      // Sibling Close & + buttons
      assert.strictEqual(container.querySelectorAll(".pulex-tab-close-btn").length, 4);
      assert.ok(container.querySelector(".pulex-tab-new-btn"), "TabBar must render + New Tab button");

      // KeyBadge hidden when mode === "hidden"
      assert.strictEqual(
        container.querySelectorAll(".pulex-key-badge").length,
        0,
        "KeyBadges must be hidden when keyBadgeMode === 'hidden'"
      );

      // Toggle KeyBadge mode -> "smart"
      React.act(() => {
        keyboardNav.setKeyBadgeMode("smart");
      });
      const badges = container.querySelectorAll(".pulex-key-badge");
      assert.strictEqual(badges.length, 5, "Must render 4 tab number badges + Ctrl+T badge when mode === 'smart'");
      assert.deepStrictEqual(
        badges.map((b) => b.textContent),
        ["1", "2", "3", "4", "Ctrl+T"]
      );
      React.act(() => {
        keyboardNav.setKeyBadgeMode("hidden");
      });
    });
  });

  await asyncTest("3.2 TabBar click, close button, middle-click close, + New Tab, context menu, wheel scroll & drag-and-drop", async () => {
    const { TabBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/TabBar.tsx"));
    const calls = [];
    let beforeSwitchCalls = 0;

    await withStubbedTabActions(
      {
        switchTab: async (tabId) => {
          calls.push(["switchTab", tabId]);
        },
        closeTab: async (tabId) => {
          calls.push(["closeTab", tabId]);
        },
        openEmptyTab: async () => {
          calls.push(["openEmptyTab"]);
          return "t-new";
        },
        duplicateTab: async (tabId) => {
          calls.push(["duplicateTab", tabId]);
          return "t-dup";
        },
        reopenCurrentView: async (_sr, tabId) => {
          calls.push(["reopenCurrentView", tabId]);
        },
        closeOtherTabs: async (tabId) => {
          calls.push(["closeOtherTabs", tabId]);
        },
        closeTabsToRight: async (tabId) => {
          calls.push(["closeTabsToRight", tabId]);
        },
        reorderTab: (fromIdx, toIdx) => {
          calls.push(["reorderTab", fromIdx, toIdx]);
        },
      },
      async () => {
        await withDomShim(async ({ container, render, click, mouseDown, contextMenu, dispatchDomEvent, dispatchWindowEvent }) => {
          const ds1 = makeDSPath("C:\\logs\\one.csv");
          const ds2 = makeDSPath("C:\\logs\\two.csv");
          const t1 = tabManager.createTabEntry({ tabId: "tab-1", dsPath: ds1, viewState: makeTestViewState({ dsPath: ds1 }) });
          const t2 = tabManager.createTabEntry({ tabId: "tab-2", dsPath: ds2, viewState: makeTestViewState({ dsPath: ds2 }) });
          const t3 = tabManager.createTabEntry({ tabId: "tab-3" }); // empty tab (no dsPath)

          const appState = makeTabAppState({
            tabs: Immutable.List([t1, t2, t3]),
            activeTabId: "tab-1",
          });
          const stateRef = oneref.mkRef(appState);

          render(
            React.createElement(TabBar, {
              appState,
              stateRef,
              onBeforeTabSwitch: () => {
                beforeSwitchCalls++;
              },
            })
          );

          const items = container.querySelectorAll(".pulex-tab-item");
          const closeBtns = container.querySelectorAll(".pulex-tab-close-btn");
          assert.strictEqual(items.length, 3);
          assert.strictEqual(closeBtns.length, 3);

          // 1. Click tab-2 -> onBeforeTabSwitch + switchTab("tab-2")
          click(items[1]);
          assert.strictEqual(beforeSwitchCalls, 1);
          assert.deepStrictEqual(calls.pop(), ["switchTab", "tab-2"]);

          // 2. Sibling close button on tab-2 -> closeTab("tab-2") without bubbling switchTab
          click(closeBtns[1]);
          assert.deepStrictEqual(calls.pop(), ["closeTab", "tab-2"]);
          assert.strictEqual(beforeSwitchCalls, 1, "Close button must not trigger onBeforeTabSwitch");

          // 3. Middle-click mousedown (button: 1) on tab-1 -> closeTab("tab-1")
          mouseDown(items[0], { button: 1 });
          assert.deepStrictEqual(calls.pop(), ["closeTab", "tab-1"]);

          // 4. + New Tab button -> onBeforeTabSwitch + openEmptyTab
          click(container.querySelector(".pulex-tab-new-btn"));
          assert.strictEqual(beforeSwitchCalls, 2);
          assert.deepStrictEqual(calls.pop(), ["openEmptyTab"]);

          // 5. Right-click context menu (TuiContextMenuShell) on tab-3 (rightmost empty tab)
          contextMenu(items[2], { clientX: 400, clientY: 16 });
          let menu = container.querySelector('.pulex-context-menu.pulex-tab-context-menu[role="menu"]');
          assert.ok(menu, "Context menu (TuiContextMenuShell .pulex-context-menu[role='menu']) must open on right-click");
          const getMenuItems = () =>
            container.querySelectorAll('.pulex-context-menu[role="menu"] [role="menuitem"]');
          const menuItemsRightmost = getMenuItems();
          const labelsRightmost = menuItemsRightmost.map((el) => el.textContent.trim());
          for (const expectedLabel of [
            "Duplicate tab",
            "Reload file",
            "Move tab left",
            "Move tab right",
            "Close tab",
            "Close other tabs",
            "Close tabs to the right",
            "Reopen closed tab",
          ]) {
            assert.ok(
              labelsRightmost.some((l) => l.includes(expectedLabel)),
              `Tab context menu must include Sentence-case '${expectedLabel}' (got: ${labelsRightmost.join(", ")})`
            );
          }
          const findCtxItem = (lbl) =>
            getMenuItems().find((el) => el.textContent.trim().toLowerCase().includes(lbl.toLowerCase()));
          const isDisabled = (el) =>
            el.getAttribute("aria-disabled") === "true" ||
            el.disabled === true ||
            el.classList.contains("bp4-disabled");
          // Reload file disabled for empty tab; Move tab right & Close tabs to the right disabled on rightmost tab
          assert.strictEqual(isDisabled(findCtxItem("Reload file")), true);
          assert.strictEqual(isDisabled(findCtxItem("Move tab right")), true);
          assert.strictEqual(isDisabled(findCtxItem("Close tabs to the right")), true);

          // Escape closes context menu
          dispatchWindowEvent("keydown", { key: "Escape" });
          assert.strictEqual(container.querySelector('[role="menu"]') === null, true);

          // Right-click context menu on middle tab-2 -> Duplicate tab, Reload file, Move left/right, Close tab, Close other tabs, Close to right
          contextMenu(items[1], { clientX: 250, clientY: 16 });
          menu = container.querySelector('.pulex-context-menu.pulex-tab-context-menu[role="menu"]');
          assert.ok(menu);
          assert.strictEqual(isDisabled(findCtxItem("Reload file")), false);
          assert.strictEqual(isDisabled(findCtxItem("Close tabs to the right")), false);

          click(findCtxItem("Duplicate tab"));
          assert.deepStrictEqual(calls.pop(), ["duplicateTab", "tab-2"]);
          assert.strictEqual(beforeSwitchCalls, 3);
          assert.strictEqual(container.querySelector('[role="menu"]') === null, true);

          // Test Move tab left / Move tab right single-click alternatives (WCAG 2.5.7)
          contextMenu(items[1], { clientX: 250, clientY: 16 });
          click(findCtxItem("Move tab left"));
          assert.deepStrictEqual(calls.pop(), ["reorderTab", 1, 0]);

          contextMenu(items[1], { clientX: 250, clientY: 16 });
          click(findCtxItem("Move tab right"));
          assert.deepStrictEqual(calls.pop(), ["reorderTab", 1, 2]);

          // Re-open context menu and test Reload file, Close tab, Close other tabs, Close tabs to the right
          contextMenu(items[0], { clientX: 100, clientY: 16 });
          click(findCtxItem("Reload file"));
          assert.deepStrictEqual(calls.pop(), ["reopenCurrentView", "tab-1"]);

          contextMenu(items[0], { clientX: 100, clientY: 16 });
          click(findCtxItem("Close tab"));
          assert.deepStrictEqual(calls.pop(), ["closeTab", "tab-1"]);

          contextMenu(items[0], { clientX: 100, clientY: 16 });
          click(findCtxItem("Close other tabs"));
          assert.deepStrictEqual(calls.pop(), ["closeOtherTabs", "tab-1"]);

          contextMenu(items[0], { clientX: 100, clientY: 16 });
          click(findCtxItem("Close tabs to the right"));
          assert.deepStrictEqual(calls.pop(), ["closeTabsToRight", "tab-1"]);

          // Roving ArrowLeft/ArrowRight/Home/End focus & Ctrl+Shift+PageUp/PageDown reorder
          dispatchDomEvent(items[0], "keydown", { key: "ArrowRight" });
          dispatchDomEvent(items[1], "keydown", { key: "PageDown", ctrlKey: true, shiftKey: true });
          dispatchDomEvent(items[1], "keydown", { key: "ArrowLeft", altKey: true, shiftKey: true });
          assert.ok(
            calls.some((c) => c[0] === "reorderTab"),
            "Keyboard reorder (Ctrl+Shift+PageDown / Alt+Shift+Arrow) must invoke reorderTab"
          );

          // 6. Horizontal wheel scroll on .pulex-tab-list
          const tabList = container.querySelector(".pulex-tab-list");
          tabList.scrollWidth = 900;
          tabList.clientWidth = 300;
          tabList.scrollLeft = 10;
          dispatchDomEvent(tabList, "wheel", { deltaY: 45 });
          assert.strictEqual(tabList.scrollLeft, 55, "Wheel deltaY must scroll .pulex-tab-list horizontally");

          // 7. Drag-and-drop reordering using application/pulex-tab-id
          const dragStore = new Map();
          const dataTransfer = {
            effectAllowed: "all",
            dropEffect: "none",
            get types() {
              return Array.from(dragStore.keys());
            },
            setData(k, v) {
              dragStore.set(k, String(v));
            },
            getData(k) {
              return dragStore.get(k) || "";
            },
          };

          dispatchDomEvent(items[0], "dragstart", { dataTransfer });
          assert.strictEqual(dragStore.get("application/pulex-tab-id"), "tab-1");

          // Drop tab-1 after tab-3 (clientX > left + width / 2)
          items[2]._rect = { left: 200, width: 100, top: 0, height: 32, right: 300, bottom: 32 };
          const overEv = dispatchDomEvent(items[2], "dragover", { dataTransfer, clientX: 280 });
          assert.strictEqual(overEv.defaultPrevented, true, "dragover with tab MIME must call preventDefault()");
          const dropEv = dispatchDomEvent(items[2], "drop", { dataTransfer, clientX: 280 });
          assert.strictEqual(dropEv.defaultPrevented, true, "drop with tab MIME must call preventDefault()");
          assert.deepStrictEqual(calls.pop(), ["reorderTab", 0, 2]);
          dispatchDomEvent(items[0], "dragend", { dataTransfer });
        });
      }
    );
  });

  // -------------------------------------------------------------------------
  // SECTION 4: Compliance & Legacy IPC Preservation Checks
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: Compliance & Legacy IPC Preservation Checks ---${RESET}`);

  test("4.1 src-tauri/src/commands/mod.rs preserves CommandAction::NewWindow untouched", () => {
    const modRs = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src-tauri/src/commands/mod.rs"),
      "utf8"
    );
    assert.ok(
      modRs.includes("NewWindow,") &&
        modRs.includes('"toad:new_window" | "newWindowFromDSPath" | "new_window" => CommandAction::NewWindow'),
      "src-tauri/src/commands/mod.rs must keep CommandAction::NewWindow and its command routing untouched"
    );
  });

  test("4.2 Zero Vietnamese diacritical characters in Multi-Tab Wave A files and test_multi_tab.js", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const waveAFiles = [
      "src/tabManager.ts",
      "src/components/TabBar.tsx",
      "less/tabBar.less",
      "tests/test_multi_tab.js",
    ];
    for (const rel of waveAFiles) {
      const content = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      assert.strictEqual(vnRegex.test(content), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  // -------------------------------------------------------------------------
  // SECTION 5: Tab Lifecycle Actions & AppState (src/actions.ts & src/AppState.ts)
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: Tab Lifecycle Actions & AppState ---${RESET}`);

  test("5.1 AppState exposes tabs/activeTabId defaults and removes ViewConfirmDialog state & actions", () => {
    const st = new AppState();
    assert.strictEqual(Immutable.List.isList(st.tabs), true);
    assert.strictEqual(st.tabs.size, 0);
    assert.strictEqual(st.activeTabId, null);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(st.toObject(), "viewConfirmDialogOpen"), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(st.toObject(), "viewConfirmSourcePath"), false);
    assert.strictEqual(typeof actions.setViewConfirmDialogOpen, "undefined");
  });

  await asyncTest("5.2 openEmptyTab, openTabForDataSource (reuse, focus-existing, forceDuplicate & MLM non-ready prioritize)", async () => {
    const { rtc } = makeMockRtcAndDbc();
    const stateRef = oneref.mkRef(new AppState({ initialized: true, rtc }));
    const mgr = MultipleLoadingManager.getInstance();

    // Pre-warm RAM cache for two paths so openDataSourcePathInternal completes synchronously via ramCache
    const ds1 = makeDSPath("C:\\MultiTabQA\\Case1\\alpha.csv");
    const ds1AltCase = makeDSPath("c:/MultiTabQA/case1//ALPHA.CSV");
    const ds2 = makeDSPath("C:\\MultiTabQA\\Case1\\beta.parquet");
    const dsPending = makeDSPath("C:\\MultiTabQA\\Case1\\pending_big.evtx");
    const canon1 = getCanonicalPathFromDSPath(ds1);
    const canon2 = getCanonicalPathFromDSPath(ds2);
    const canonPending = getCanonicalPathFromDSPath(dsPending);
    const schema = makeMockSchema(["id", "msg"]);
    const rep1 = new reltab.TableRep(schema, [{ id: 1, msg: "alpha" }]);
    const rep2 = new reltab.TableRep(schema, [{ id: 1, msg: "beta" }]);

    mgr.setFirstPageCache(canon1, {
      tableName: "tbl_alpha",
      schema,
      fullSchema: schema,
      tableRep: rep1,
      totalRowCount: 1,
      pageSize: 500,
      bufferPages: 1,
      cachedAt: Date.now(),
    });
    mgr.setFirstPageCache(canon2, {
      tableName: "tbl_beta",
      schema,
      fullSchema: schema,
      tableRep: rep2,
      totalRowCount: 1,
      pageSize: 500,
      bufferPages: 1,
      cachedAt: Date.now(),
    });

    try {
      // 1) openEmptyTab creates "New Tab"
      const emptyId = await actions.openEmptyTab(stateRef);
      assert.ok(emptyId);
      let st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 1);
      assert.strictEqual(st.activeTabId, emptyId);
      assert.strictEqual(st.tabs.get(0).title, "New Tab");
      assert.strictEqual(st.windowTitle, "New Tab - Pulex");

      // 2) openTabForDataSource reuses active empty tab
      const tab1Id = await actions.openTabForDataSource(ds1, stateRef);
      assert.strictEqual(tab1Id, emptyId, "Active empty tab must be reused when opening dataset");
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 1);
      assert.strictEqual(st.tabs.get(0).title, "alpha.csv");
      assert.strictEqual(st.windowTitle, "alpha.csv - Pulex");
      assert.notStrictEqual(st.viewState?.dataView, null);

      // 3) Opening ds2 creates a second tab
      const tab2Id = await actions.openTabForDataSource(ds2, stateRef);
      assert.notStrictEqual(tab2Id, tab1Id);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 2);
      assert.strictEqual(st.activeTabId, tab2Id);
      assert.strictEqual(st.windowTitle, "beta.parquet - Pulex");

      // 4) Re-clicking ds1 (even with different case/slashes) focuses existing tab1 without creating a duplicate
      const focusedId = await actions.openTabForDataSource(ds1AltCase, stateRef);
      assert.strictEqual(focusedId, tab1Id);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 2);
      assert.strictEqual(st.activeTabId, tab1Id);

      // 5) forceDuplicate creates a sibling tab right after tab1
      const dupTabId = await actions.openTabForDataSource(ds1, stateRef, { forceDuplicate: true });
      assert.notStrictEqual(dupTabId, tab1Id);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 3);
      assert.strictEqual(st.tabs.get(1).tabId, dupTabId, "Duplicate tab must be inserted immediately after source tab");
      assert.strictEqual(st.activeTabId, dupTabId);

      // 6) Non-ready MLM item without RAM cache sets loadingState and calls manager.prioritize(key, stateRef, targetTabId)
      const pendingKey = JSON.stringify(dsPending);
      mgr.files.set(pendingKey, {
        key: pendingKey,
        canonicalPath: canonPending,
        dsPath: dsPending,
        dsc: { getTableName: async () => "tbl_pending" },
        fileName: "pending_big.evtx",
        status: "processing",
        percent: 33,
        priority: 1,
        addedTime: Date.now(),
        version: 1,
      });
      const origPrioritize = mgr.prioritize.bind(mgr);
      const prioCalls = [];
      mgr.prioritize = (k, sr, tid) => {
        prioCalls.push({ k, tid });
        mgr.registerPendingTabOpen(tid, dsPending);
      };
      try {
        const pendingTabId = await actions.openTabForDataSource(dsPending, stateRef);
        st = oneref.mutableGet(stateRef);
        assert.strictEqual(st.activeTabId, pendingTabId);
        assert.deepStrictEqual(prioCalls, [{ k: pendingKey, tid: pendingTabId }]);
        const pTab = st.tabs.find((t) => t.tabId === pendingTabId);
        assert.strictEqual(pTab.loadingState?.isLoading, true);
        assert.strictEqual(pTab.loadingState?.percent, 33);
        mgr.unregisterPendingTabOpen(pendingTabId);
      } finally {
        mgr.prioritize = origPrioritize;
        mgr.files.delete(pendingKey);
      }
    } finally {
      mgr.firstPageCache.delete(canon1);
      mgr.firstPageCache.delete(canon2);
      mgr.files.delete(JSON.stringify(ds1));
      mgr.files.delete(JSON.stringify(ds2));
    }
  });

  await asyncTest("5.3 switchTab, closeTab (last/middle/right), closeOtherTabs, closeTabsToRight, duplicateTab & reorderTab", async () => {
    const ds1 = makeDSPath("C:\\MultiTabQA\\t1.csv");
    const ds2 = makeDSPath("C:\\MultiTabQA\\t2.csv");
    const ds3 = makeDSPath("C:\\MultiTabQA\\t3.csv");
    const vs1 = makeTestViewState({ dsPath: ds1, currentPage: 2 });
    const vs2 = makeTestViewState({ dsPath: ds2, currentPage: 4 });
    const vs3 = makeTestViewState({ dsPath: ds3, currentPage: 1 });

    const t1 = tabManager.createTabEntry({
      tabId: "t1",
      dsPath: ds1,
      viewState: vs1,
      uiState: { scrollTop: 180, scrollLeft: 24, activeRow: 5, activeCol: 1, filterOpen: true, filterDraftSql: "x=1" },
      lastActivatedAt: 100,
    });
    const t2 = tabManager.createTabEntry({ tabId: "t2", dsPath: ds2, viewState: vs2, lastActivatedAt: 200 });
    const t3 = tabManager.createTabEntry({ tabId: "t3", dsPath: ds3, viewState: vs3, lastActivatedAt: 300 });

    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([t1, t2, t3]),
          activeTabId: "t3",
        })
      )
    );

    // switchTab -> t1
    await actions.switchTab("t1", stateRef);
    let st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activeTabId, "t1");
    assert.strictEqual(st.viewState.currentPage, 2);

    // duplicateTab(t1) inserts after t1, clones ViewParams & scroll, clears expandedEvent/regexDialogOpen
    const dupId = await actions.duplicateTab("t1", stateRef);
    assert.ok(dupId);
    st = oneref.mutableGet(stateRef);
    assert.deepStrictEqual(st.tabs.map((t) => t.tabId).toArray(), ["t1", dupId, "t2", "t3"]);
    assert.strictEqual(st.activeTabId, dupId);
    const dupTab = st.tabs.get(1);
    assert.strictEqual(dupTab.uiState.scrollTop, 180);
    assert.strictEqual(dupTab.uiState.activeRow, 5);
    assert.strictEqual(dupTab.uiState.filterOpen, true);
    assert.strictEqual(dupTab.uiState.filterDraftSql, "x=1");
    assert.strictEqual(dupTab.uiState.expandedEvent, null);
    assert.strictEqual(dupTab.uiState.regexDialogOpen, false);

    // Mutating ViewParams in dupTab does NOT mutate t1
    actions.setShowHiddenCols(true, stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.tabs.find((t) => t.tabId === dupId).viewState.viewParams.showHiddenCols, true);
    assert.strictEqual(st.tabs.find((t) => t.tabId === dupId).isDirty, true);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "t1").viewState.viewParams.showHiddenCols, false);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "t1").isDirty, false);

    // reorderTab(0, 3) moves t1 to end without changing activeTabId (dupId)
    actions.reorderTab(0, 3, stateRef);
    st = oneref.mutableGet(stateRef);
    assert.deepStrictEqual(st.tabs.map((t) => t.tabId).toArray(), [dupId, "t2", "t3", "t1"]);
    assert.strictEqual(st.activeTabId, dupId);

    // Out-of-bounds reorder is a no-op
    actions.reorderTab(-1, 2, stateRef);
    actions.reorderTab(0, 99, stateRef);
    assert.deepStrictEqual(oneref.mutableGet(stateRef).tabs.map((t) => t.tabId).toArray(), [dupId, "t2", "t3", "t1"]);

    // closeTabsToRight("t2") removes "t3" and "t1"
    await actions.closeTabsToRight("t2", stateRef);
    st = oneref.mutableGet(stateRef);
    assert.deepStrictEqual(st.tabs.map((t) => t.tabId).toArray(), [dupId, "t2"]);
    assert.strictEqual(st.activeTabId, dupId);

    // closeOtherTabs("t2") keeps only "t2" and activates it
    await actions.closeOtherTabs("t2", stateRef);
    st = oneref.mutableGet(stateRef);
    assert.deepStrictEqual(st.tabs.map((t) => t.tabId).toArray(), ["t2"]);
    assert.strictEqual(st.activeTabId, "t2");

    // closeTab("t2") closes last tab -> clean empty workspace + pushes to recentlyClosedTabs (Ctrl+Shift+T)
    await actions.closeTab("t2", stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.tabs.size, 0);
    assert.strictEqual(st.activeTabId, null);
    assert.strictEqual(st.viewState, null);
    assert.strictEqual(st.activeLoadingFile, null);
    assert.strictEqual(st.windowTitle, "Pulex");

    // Reopen closed tab via Ctrl+Shift+T / reopenLastClosedTab
    const { getRecentlyClosedTabs, reopenLastClosedTab, clearClosedTabHistory } = require(
      path.resolve(WORKSPACE_ROOT, "src/actions/tabHistory.ts")
    );
    assert.ok(getRecentlyClosedTabs().length >= 1, "Closed tab must be recorded in tabHistory");
    const reopenedId = await reopenLastClosedTab(stateRef);
    assert.strictEqual(reopenedId, "t2", "reopenLastClosedTab must restore t2");
    assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 1);
    clearClosedTabHistory();
    await actions.closeTab("t2", stateRef);
    clearClosedTabHistory();
  });

  await asyncTest("5.4 Per-tab UI/Parse state & applyColumnExtraction race isolation", async () => {
    const schema = makeMockSchema(["id", "msg"]);
    const derivedSchema = makeMockSchema(["id", "msg", "extracted_ip"]);
    const dsA = makeDSPath("C:\\MultiTabQA\\parseA.csv");
    const dsB = makeDSPath("C:\\MultiTabQA\\parseB.csv");
    const { rtc } = makeMockRtcAndDbc(new Map(), { schema });
    const dbcA = await rtc.connect(dsA.sourceId);
    const dbcB = await rtc.connect(dsB.sourceId);
    const vsA = makeTestViewState({ dsPath: dsA, baseSchema: schema, dbc: dbcA });
    const vsB = makeTestViewState({ dsPath: dsB, baseSchema: schema, dbc: dbcB });

    const tabA = tabManager.createTabEntry({ tabId: "tabA", dsPath: dsA, viewState: vsA });
    const tabB = tabManager.createTabEntry({ tabId: "tabB", dsPath: dsB, viewState: vsB });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          rtc,
          tabs: Immutable.List([tabA, tabB]),
          activeTabId: "tabA",
        })
      )
    );

    actions.setRegexDialogOpen(true, stateRef, "msg");
    let st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.regexDialogOpen, true);
    assert.strictEqual(st.parseTargetCol, "msg");
    assert.strictEqual(st.activity, "Parse");

    // Switch to tabB -> Parse panel state clears on projected AppState, preserved on tabA
    await actions.switchTab("tabB", stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.regexDialogOpen, false);
    assert.strictEqual(st.parseTargetCol, null);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "tabA").uiState.regexDialogOpen, true);

    // Switch back to tabA, trigger applyColumnExtraction, and switch to tabB while IPC is in flight
    await actions.switchTab("tabA", stateRef);
    let resolveExtract;
    const extractGate = new Promise((r) => {
      resolveExtract = r;
    });
    await withMockTauri(
      async (cmd) => {
        if (cmd === "pulex:create_derived_view") {
          await extractGate;
          return {
            viewName: "tbl_parseA_rx1",
            schema: derivedSchema.toJSON(),
            newColumns: ["extracted_ip"],
          };
        }
        return {};
      },
      async () => {
        const pExtract = actions.applyColumnExtraction(
          {
            targetCol: "msg",
            mode: "advanced",
            regexPattern: "(?<extracted_ip>\\d+)",
            fieldMappings: [
              {
                sourceKeyOrIdx: "extracted_ip",
                outputColName: "extracted_ip",
                colType: "VARCHAR",
                enabled: true,
              },
            ],
          },
          stateRef
        );
        await new Promise((r) => setTimeout(r, 10));
        await actions.switchTab("tabB", stateRef);
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, "tabB");

        resolveExtract();
        await pExtract;

        st = oneref.mutableGet(stateRef);
        assert.strictEqual(st.activeTabId, "tabB", "Extraction completion must NOT switch away from tabB");
        const tabBView = st.tabs.find((t) => t.tabId === "tabB").viewState;
        const tabAView = st.tabs.find((t) => t.tabId === "tabA").viewState;
        assert.strictEqual(tabBView.baseSchema.columns.includes("extracted_ip"), false, "tabB must NOT receive tabA derived columns");
        assert.strictEqual(tabAView.baseSchema.columns.includes("extracted_ip"), true, "tabA must receive derived schema");
      }
    );
  });

  await asyncTest("5.5 closeTabsForCanonicalPaths closes single & duplicate tabs and handles legacy mode", async () => {
    const ds1 = makeDSPath("C:\\Cases\\CaseA\\del.csv");
    const ds2 = makeDSPath("C:\\Cases\\CaseA\\keep.csv");
    const t1 = tabManager.createTabEntry({ tabId: "t1", dsPath: ds1, viewState: makeTestViewState({ dsPath: ds1 }) });
    const t1Dup = tabManager.createTabEntry({ tabId: "t1d", dsPath: ds1, viewState: makeTestViewState({ dsPath: ds1 }) });
    const t2 = tabManager.createTabEntry({ tabId: "t2", dsPath: ds2, viewState: makeTestViewState({ dsPath: ds2 }) });

    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([t1, t1Dup, t2]),
          activeTabId: "t1d",
        })
      )
    );

    await actions.closeTabsForCanonicalPaths(["c:/cases/casea//DEL.CSV"], stateRef);
    let st = oneref.mutableGet(stateRef);
    assert.deepStrictEqual(st.tabs.map((t) => t.tabId).toArray(), ["t2"]);
    assert.strictEqual(st.activeTabId, "t2");
    assert.strictEqual(st.windowTitle, "keep.csv - Pulex");

    await actions.closeTabsForCanonicalPaths(["c:\\cases\\casea\\keep.csv"], stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.tabs.size, 0);
    assert.strictEqual(st.activeTabId, null);
    assert.strictEqual(st.windowTitle, "Pulex");

    // Legacy fallback mode
    const legacyRef = oneref.mkRef(
      new AppState({
        initialized: true,
        tabs: Immutable.List(),
        activeTabId: null,
        viewState: makeTestViewState({ dsPath: ds1 }),
      })
    );
    await actions.closeTabsForCanonicalPaths([getCanonicalPathFromDSPath(ds1)], legacyRef);
    assert.strictEqual(oneref.mutableGet(legacyRef).viewState, null);
  });

  // -------------------------------------------------------------------------
  // SECTION 6: PivotRequester Race Isolation, Zero-Refetch & LRU Re-Hydration
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 6: PivotRequester Race Isolation, Zero-Refetch & LRU Re-Hydration ---${RESET}`);

  await asyncTest("6.1 Hot tab switch emits 0 pulex:fetch_view_page IPCs and adopts existing QueryView/DataView", async () => {
    const schema = makeMockSchema(["id", "msg"]);
    let fetchCount = 0;
    const dbc = { sourceId: { providerName: "localfs", resourceId: "hot.csv" }, tconn: {} };
    const ds1 = makeDSPath("C:\\MultiTabQA\\hot1.csv");
    const ds2 = makeDSPath("C:\\MultiTabQA\\hot2.csv");
    const q1 = reltab.tableQuery("tbl_hot1");
    const q2 = reltab.tableQuery("tbl_hot2");
    const qv1 = new QueryView({ baseQuery: q1, query: q1, fullRowQuery: q1, baseRowCount: 10, filterRowCount: 10, rowCount: 10 });
    const qv2 = new QueryView({ baseQuery: q2, query: q2, fullRowQuery: q2, baseRowCount: 25, filterRowCount: 25, rowCount: 25 });

    const vs1 = makeTestViewState({ dsPath: ds1, dbc, baseQuery: q1, baseSchema: schema, queryView: qv1, withDataView: true });
    const vs2 = makeTestViewState({ dsPath: ds2, dbc, baseQuery: q2, baseSchema: schema, queryView: qv2, withDataView: true, currentPage: 2 });

    const t1 = tabManager.createTabEntry({ tabId: "hot1", dsPath: ds1, viewState: vs1, lastActivatedAt: 100 });
    const t2 = tabManager.createTabEntry({ tabId: "hot2", dsPath: ds2, viewState: vs2, lastActivatedAt: 200 });

    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([t1, t2]),
          activeTabId: "hot1",
        })
      )
    );

    const rowCountsSeen = [];
    await withMockTauri(
      async (cmd) => {
        if (cmd === "pulex:fetch_view_page") {
          fetchCount++;
        }
        return makeViewPageIpc(schema, [{ id: 1, msg: "row" }]);
      },
      async () => {
        const pr = new PivotRequester(
          stateRef,
          () => {},
          () => {},
          () => {},
          () => {},
          (q, count, kind) => rowCountsSeen.push({ count, kind })
        );

        assert.strictEqual(fetchCount, 0, "Initial hot tab must adopt with 0 pulex:fetch_view_page calls");
        await actions.switchTab("hot2", stateRef);
        assert.strictEqual(fetchCount, 0, "Switching to hot tab2 must emit 0 pulex:fetch_view_page calls");
        assert.strictEqual(pr.currentQueryView, qv2);
        assert.strictEqual(pr.pendingPage, 2);
        assert.ok(rowCountsSeen.some((r) => r.count === 25 && r.kind === "unfiltered"));

        await actions.switchTab("hot1", stateRef);
        assert.strictEqual(fetchCount, 0, "Switching back to hot tab1 must emit 0 pulex:fetch_view_page calls");
        assert.strictEqual(pr.currentQueryView, qv1);
      }
    );
  });

  await asyncTest("6.2 Race isolation: background pulex:fetch_view_page routes to originating tab without clobbering active tab; stale gen & closed tab discarded", async () => {
    const schema = makeMockSchema(["id", "msg"]);
    const dsA = makeDSPath("C:\\MultiTabQA\\raceA.csv");
    const dsB = makeDSPath("C:\\MultiTabQA\\raceB.csv");
    const dsC = makeDSPath("C:\\MultiTabQA\\closedC.csv");
    const qA = reltab.tableQuery("tbl_raceA");
    const qB = reltab.tableQuery("tbl_raceB");
    const qC = reltab.tableQuery("tbl_closedC");

    let resolveTabAGen1;
    let resolveTabAGen2;
    let resolveClosed;
    let callIdxA = 0;

    const ipcGen1 = makeViewPageIpc(schema, [{ id: 1, msg: "from-A-gen1-STALE" }], { baseRowCount: 10, filterRowCount: 10, totalRowCount: 10 });
    const ipcGen2 = makeViewPageIpc(schema, [{ id: 2, msg: "from-A-gen2-LATEST" }], { baseRowCount: 10, filterRowCount: 10, totalRowCount: 10 });
    const ipcB = makeViewPageIpc(schema, [{ id: 99, msg: "from-B" }], { baseRowCount: 5, filterRowCount: 5, totalRowCount: 5 });
    const ipcClosed = makeViewPageIpc(schema, [{ id: 7, msg: "closed-tab-row" }], { baseRowCount: 1, filterRowCount: 1, totalRowCount: 1 });

    const dbcA = { sourceId: dsA.sourceId, tconn: {} };
    const dbcB = { sourceId: dsB.sourceId, tconn: {} };
    const dbcClosed = { sourceId: dsC.sourceId, tconn: {} };

    const qvA = new QueryView({ baseQuery: qA, query: qA, fullRowQuery: qA, baseRowCount: 10, filterRowCount: 10, rowCount: 10 });
    const qvB = new QueryView({ baseQuery: qB, query: qB, fullRowQuery: qB, baseRowCount: 5, filterRowCount: 5, rowCount: 5 });
    const qvC = new QueryView({ baseQuery: qC, query: qC, fullRowQuery: qC, baseRowCount: 1, filterRowCount: 1, rowCount: 1 });

    // tabA starts evicted (dataView: null, queryView: qvA) so activating triggers pulex:fetch_view_page for tbl_raceA
    const vsA = makeTestViewState({ dsPath: dsA, dbc: dbcA, baseQuery: qA, baseSchema: schema, queryView: qvA, withDataView: false });
    const vsB = makeTestViewState({ dsPath: dsB, dbc: dbcB, baseQuery: qB, baseSchema: schema, queryView: qvB, withDataView: true });

    const tabA = tabManager.createTabEntry({ tabId: "raceA", dsPath: dsA, viewState: vsA, lastActivatedAt: 100 });
    const tabB = tabManager.createTabEntry({ tabId: "raceB", dsPath: dsB, viewState: vsB, lastActivatedAt: 200 });

    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([tabA, tabB]),
          activeTabId: "raceA",
        })
      )
    );

    await withMockTauri(
      async (cmd, args) => {
        if (cmd === "pulex:fetch_view_page") {
          const tableName = args?.baseQuery?._rep?.tableName || args?.baseQuery?.tableName || "";
          if (tableName === "tbl_raceA") {
            callIdxA++;
            const currentCall = callIdxA;
            if (currentCall === 1) {
              await new Promise((r) => {
                resolveTabAGen1 = r;
              });
              return ipcGen1;
            }
            await new Promise((r) => {
              resolveTabAGen2 = r;
            });
            return ipcGen2;
          }
          if (tableName === "tbl_closedC") {
            await new Promise((r) => {
              resolveClosed = r;
            });
            return ipcClosed;
          }
          return ipcB;
        }
        return {};
      },
      async () => {
        const pr = new PivotRequester(stateRef, () => {}, () => {}, () => {});
        // Gen 1 on raceA is now in-flight (`resolveTabAGen1`)
        assert.strictEqual(typeof resolveTabAGen1, "function", "Tab A gen1 pulex:fetch_view_page must be in-flight");

        // Issue Gen 2 on raceA before Gen 1 settles
        const pGen2 = pr.sendDataRequest(stateRef, qvA, "raceA");
        assert.strictEqual(typeof resolveTabAGen2, "function");

        // Switch active tab to raceB while both Gen 1 and Gen 2 for raceA are still in-flight
        await actions.switchTab("raceB", stateRef);
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, "raceB");
        const tabBDvBefore = oneref.mutableGet(stateRef).viewState.dataView;

        // Resolve Gen 2 first -> must update tabs[raceA] without touching active raceB!
        resolveTabAGen2();
        await pGen2;
        await new Promise((r) => setTimeout(r, 10));

        let st = oneref.mutableGet(stateRef);
        assert.strictEqual(st.activeTabId, "raceB");
        assert.strictEqual(st.viewState.dataView, tabBDvBefore, "Background raceA result must NOT clobber active raceB");
        assert.strictEqual(
          st.tabs.find((t) => t.tabId === "raceA").viewState.dataView.getItem(0).msg,
          "from-A-gen2-LATEST"
        );

        // Now resolve stale Gen 1 -> must be discarded cleanly!
        resolveTabAGen1();
        await new Promise((r) => setTimeout(r, 10));
        st = oneref.mutableGet(stateRef);
        assert.strictEqual(
          st.tabs.find((t) => t.tabId === "raceA").viewState.dataView.getItem(0).msg,
          "from-A-gen2-LATEST",
          "Stale Gen 1 response must be discarded and never overwrite Gen 2"
        );

        // Closed tab discard test
        const tabC = tabManager.createTabEntry({
          tabId: "closedC",
          dsPath: dsC,
          viewState: makeTestViewState({ dsPath: dsC, dbc: dbcClosed, baseQuery: qC, baseSchema: schema, queryView: qvC, withDataView: false }),
          lastActivatedAt: 50,
        });
        oneref.update(stateRef, (s) => s.set("tabs", s.tabs.push(tabC)));
        const pClosed = pr.sendDataRequest(stateRef, qvC, "closedC");
        await actions.closeTab("closedC", stateRef);
        resolveClosed();
        await pClosed;
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.some((t) => t.tabId === "closedC"), false);
      }
    );
  });

  await asyncTest("6.3 LRU eviction at MAX_HOT_TAB_DATAVIEWS = 4 & automatic cold re-hydration via pulex:fetch_view_page on re-activation", async () => {
    const schema = makeMockSchema(["id", "msg"]);
    const rehydrateCalls = [];
    const makeTab = (idx) => {
      const ds = makeDSPath(`C:\\MultiTabQA\\lru_${idx}.csv`);
      const q = reltab.tableQuery(`tbl_lru_${idx}`);
      const qv = new QueryView({ baseQuery: q, query: q, fullRowQuery: q, baseRowCount: 1500, filterRowCount: 1500, rowCount: 1500 });
      const dbc = { sourceId: ds.sourceId, tconn: {} };
      const vs = makeTestViewState({
        dsPath: ds,
        dbc,
        baseQuery: q,
        baseSchema: schema,
        queryView: qv,
        withDataView: true,
        dirty: idx === 1,
        currentPage: idx === 1 ? 3 : 1,
        pageSize: 500,
      });
      return tabManager.createTabEntry({
        tabId: `lru${idx}`,
        dsPath: ds,
        viewState: vs,
        uiState: { scrollTop: idx * 100, activeRow: idx, filterOpen: idx === 1, filterDraftSql: `col = ${idx}` },
        lastActivatedAt: idx * 100,
        createdAt: idx * 100,
      });
    };

    // Start with 4 hot tabs (1..4) + open 2 more (5, 6) via switchTab / eviction
    const initialTabs = Immutable.List([1, 2, 3, 4, 5, 6].map(makeTab));
    const evictedTabs = tabManager.evictColdTabDataViews(initialTabs, "lru6", tabManager.MAX_HOT_TAB_DATAVIEWS);
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: evictedTabs,
          activeTabId: "lru6",
        })
      )
    );

    let st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "lru1").viewState.dataView, null);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "lru2").viewState.dataView, null);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "lru1").viewState.currentPage, 3);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "lru1").uiState.scrollTop, 100);
    assert.strictEqual(st.tabs.find((t) => t.tabId === "lru1").uiState.filterDraftSql, "col = 1");

    await withMockTauri(
      async (cmd, args) => {
        if (cmd === "pulex:fetch_view_page") {
          rehydrateCalls.push({
            currentPage: args.currentPage,
            pageSize: args.pageSize,
          });
          return makeViewPageIpc(schema, [{ id: 1, msg: "rehydrated-1" }], {
            baseRowCount: 1500,
            filterRowCount: 1500,
            totalRowCount: 1500,
            offset: 1000,
            limit: 500,
            currentPage: args.currentPage || 3,
            pageSize: args.pageSize || 500,
          });
        }
        return {};
      },
      async () => {
        const pr = new PivotRequester(stateRef, () => {}, () => {}, () => {});
        assert.strictEqual(rehydrateCalls.length, 0);

        // Re-activating cold evicted lru1 triggers automatic pulex:fetch_view_page re-hydration for page 3
        await actions.switchTab("lru1", stateRef);
        await new Promise((r) => setTimeout(r, 25));

        st = oneref.mutableGet(stateRef);
        assert.strictEqual(rehydrateCalls.length, 1, "Cold evicted tab re-activation must trigger 1 pulex:fetch_view_page query");
        assert.strictEqual(rehydrateCalls[0].currentPage, 3);
        const rehydrated1 = st.tabs.find((t) => t.tabId === "lru1");
        assert.notStrictEqual(rehydrated1.viewState.dataView, null, "lru1 dataView must be re-hydrated");
        assert.strictEqual(rehydrated1.viewState.currentPage, 3);
        assert.strictEqual(rehydrated1.uiState.scrollTop, 100);
        assert.strictEqual(rehydrated1.uiState.filterOpen, true);
        assert.strictEqual(rehydrated1.uiState.filterDraftSql, "col = 1");
        assert.strictEqual(pr.pendingTabId, "lru1");
      }
    );
  });

  // -------------------------------------------------------------------------
  // SECTION 7: MultipleLoadingManager Per-Tab Routing
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 7: MultipleLoadingManager Per-Tab Progress, Completion & Error Routing ---${RESET}`);

  await asyncTest("7.1 MultipleLoadingManager routes progress, READY completion, FAILED & CANCELLED to matching tab without clobbering active tab", async () => {
    const mgr = MultipleLoadingManager.getInstance();
    const dsA = makeDSPath("C:\\MultiTabQA\\mlmA.csv");
    const dsB = makeDSPath("C:\\MultiTabQA\\mlmB.csv");
    const keyA = JSON.stringify(dsA);
    const keyB = JSON.stringify(dsB);
    const canonA = getCanonicalPathFromDSPath(dsA);
    const schema = makeMockSchema(["id", "msg"]);

    const { rtc } = makeMockRtcAndDbc(new Map([["C:\\MultiTabQA\\mlmA.csv", "tbl_mlmA"]]), { schema });

    const tabA = tabManager.createTabEntry({
      tabId: "mlm-tabA",
      dsPath: dsA,
      loadingState: {
        isLoading: true,
        fileName: "mlmA.csv",
        dsPath: dsA,
        percent: 5,
      },
    });
    const vsB = makeTestViewState({ dsPath: dsB, baseSchema: schema });
    const tabB = tabManager.createTabEntry({
      tabId: "mlm-tabB",
      dsPath: dsB,
      viewState: vsB,
    });

    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          rtc,
          tabs: Immutable.List([tabA, tabB]),
          activeTabId: "mlm-tabB",
        })
      )
    );

    const fakeDscA = Object.create(reltab.RemoteDataSourceConnection.prototype);
    fakeDscA.sourceId = dsA.sourceId;
    fakeDscA.tconn = {};

    mgr.files.set(keyA, {
      key: keyA,
      canonicalPath: canonA,
      dsPath: dsA,
      dsc: fakeDscA,
      fileName: "mlmA.csv",
      status: "processing",
      percent: 5,
      priority: 1,
      addedTime: Date.now(),
      version: 1,
      jobId: "job-mlm-a",
    });
    mgr.registerPendingTabOpen("mlm-tabA", dsA);

    const openIpcA = makeOpenTableIpc("tbl_mlmA", schema, [{ id: 1, msg: "mlmA-row" }]);
    const prevMock = globalThis.__tauriMockInvoke;
    const prevWindow = globalThis.window;
    try {
      // Non-Tauri path during progress -> verifies updateTabsLoadingStateByCanon without triggering Tauri queue
      mgr.handleIngestProgress(
        {
          jobId: "job-mlm-a",
          filePath: "C:\\MultiTabQA\\mlmA.csv",
          percent: 45,
          speedMBs: 120.5,
          etaSec: 2,
          statusText: "Ingesting chunks...",
        },
        stateRef
      );

      let st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.activeTabId, "mlm-tabB");
      assert.strictEqual(st.activeLoadingFile, null, "Active tabB must NOT be clobbered by background tabA progress");
      const updA = st.tabs.find((t) => t.tabId === "mlm-tabA");
      assert.strictEqual(updA.loadingState.percent, 45);
      assert.strictEqual(updA.loadingState.statusText, "Ingesting chunks...");

      // Error routing on background tabA
      mgr.handleIngestProgress(
        {
          jobId: "job-mlm-a",
          filePath: "C:\\MultiTabQA\\mlmA.csv",
          status: "FAILED",
          errorMessage: "Disk full",
        },
        stateRef
      );
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.activeLoadingFile, null);
      assert.strictEqual(st.tabs.find((t) => t.tabId === "mlm-tabA").loadingState.error, "Disk full");
      assert.strictEqual(st.tabs.find((t) => t.tabId === "mlm-tabA").loadingState.isLoading, false);

      // Re-arm and test CANCELLED routing
      oneref.update(stateRef, (s) => {
        const idx = s.tabs.findIndex((t) => t.tabId === "mlm-tabA");
        return s.set(
          "tabs",
          s.tabs.set(idx, s.tabs.get(idx).set("loadingState", { isLoading: true, fileName: "mlmA.csv", dsPath: dsA, percent: 10 }))
        );
      });
      mgr.files.set(keyA, { ...mgr.files.get(keyA), status: "processing", jobId: "job-mlm-a2" });
      mgr.registerPendingTabOpen("mlm-tabA", dsA);
      mgr.handleIngestProgress(
        {
          jobId: "job-mlm-a2",
          filePath: "C:\\MultiTabQA\\mlmA.csv",
          status: "CANCELLED",
        },
        stateRef
      );
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.find((t) => t.tabId === "mlm-tabA").loadingState, null);

      // Re-arm with Tauri runtime mock so READY triggers finishReadyItem -> pulex:open_table_view -> openDataSourcePath({ targetTabId: "mlm-tabA" })
      globalThis.__tauriMockInvoke = async (cmd) => {
        if (cmd === "pulex:open_table_view") return openIpcA;
        return {};
      };
      globalThis.window = { __TAURI__: { core: { invoke: async (cmd, args) => globalThis.__tauriMockInvoke(cmd, args) } } };
      oneref.update(stateRef, (s) => {
        const idx = s.tabs.findIndex((t) => t.tabId === "mlm-tabA");
        return s.set(
          "tabs",
          s.tabs.set(idx, s.tabs.get(idx).set("loadingState", { isLoading: true, fileName: "mlmA.csv", dsPath: dsA, percent: 80 }))
        );
      });
      mgr.files.set(keyA, { ...mgr.files.get(keyA), status: "processing", jobId: "job-mlm-a3" });
      mgr.registerPendingTabOpen("mlm-tabA", dsA);

      mgr.handleIngestProgress(
        {
          jobId: "job-mlm-a3",
          filePath: "C:\\MultiTabQA\\mlmA.csv",
          status: "READY",
          percent: 100,
        },
        stateRef
      );
      await new Promise((r) => setTimeout(r, 80));

      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.activeTabId, "mlm-tabB", "READY completion for background tabA must NOT switch away from active tabB");
      const readyTabA = st.tabs.find((t) => t.tabId === "mlm-tabA");
      assert.strictEqual(readyTabA.loadingState, null);
      assert.notStrictEqual(readyTabA.viewState?.dataView, null, "Background tabA must be hydrated with DataView");
    } finally {
      globalThis.__tauriMockInvoke = prevMock;
      globalThis.window = prevWindow;
      mgr.unregisterPendingTabOpen("mlm-tabA");
      mgr.files.delete(keyA);
      mgr.files.delete(keyB);
      mgr.firstPageCache.delete(canonA);
      mgr.firstPageCache.delete(keyA);
    }
  });

  // -------------------------------------------------------------------------
  // SECTION 8: Per-Tab UI Isolation, Projects, Shortcuts & Compliance
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 8: Per-Tab UI Isolation, Projects, Shortcuts & Compliance ---${RESET}`);

  await asyncTest("8.1 <Footer> + <FilterEditor key={activeTabId}> isolates filterOpen & filterDraftSql per tab", async () => {
    const { Footer } = require(path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"));
    const schema = makeMockSchema(["id", "msg"]);
    const dsA = makeDSPath("C:\\MultiTabQA\\fltA.csv");
    const dsB = makeDSPath("C:\\MultiTabQA\\fltB.csv");

    const tA = tabManager.createTabEntry({
      tabId: "flt-A",
      dsPath: dsA,
      viewState: makeTestViewState({ dsPath: dsA, baseSchema: schema }),
      uiState: { filterOpen: false, filterDraftSql: "" },
    });
    const tB = tabManager.createTabEntry({
      tabId: "flt-B",
      dsPath: dsB,
      viewState: makeTestViewState({ dsPath: dsB, baseSchema: schema }),
      uiState: { filterOpen: false, filterDraftSql: "" },
    });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([tA, tB]),
          activeTabId: "flt-A",
        })
      )
    );

    await withDomShim(async ({ container, render, click }) => {
      let footerCtrl = null;
      const renderFooter = () => {
        const st = oneref.mutableGet(stateRef);
        render(
          React.createElement(Footer, {
            key: st.activeTabId || "legacy",
            appState: st,
            stateRef,
            registerFooterControl: (c) => {
              footerCtrl = c;
            },
          })
        );
      };

      renderFooter();
      assert.strictEqual(footerCtrl.isExpanded(), false);

      // Open raw SQL in Tab A & simulate draft SQL update
      React.act(() => {
        footerCtrl.openRawSql();
      });
      renderFooter();
      assert.strictEqual(oneref.mutableGet(stateRef).tabs.find((t) => t.tabId === "flt-A").uiState.filterOpen, true);
      const rawTextareaA = container.querySelector(".filter-raw-sql-textarea");
      assert.ok(rawTextareaA, "Tab A must render .filter-raw-sql-textarea");

      // Persist Tab A draft SQL via updateTabUiState (same path onDraftSqlChange calls) and verify restoration on remount
      React.act(() => {
        actions.updateTabUiState("flt-A", { filterDraftSql: "msg LIKE '%ERR%'" }, stateRef);
      });

      // Switch to Tab B -> Footer remounts collapsed without Tab A's filterOpen or draft
      await actions.switchTab("flt-B", stateRef);
      renderFooter();
      assert.strictEqual(footerCtrl.isExpanded(), false, "Tab B filterOpen must stay false");
      assert.strictEqual(container.querySelector(".filter-raw-sql-textarea"), null);
      assert.strictEqual(oneref.mutableGet(stateRef).tabs.find((t) => t.tabId === "flt-B").uiState.filterDraftSql, "");

      // Switch back to Tab A -> Footer remounts expanded with Tab A's restored initialDraftSql!
      await actions.switchTab("flt-A", stateRef);
      renderFooter();
      assert.strictEqual(footerCtrl.isExpanded(), true, "Tab A filterOpen must be restored");
      const restoredTextarea = container.querySelector(".filter-raw-sql-textarea");
      assert.ok(restoredTextarea, "Tab A must remount in raw SQL mode when initialDraftSql is non-empty");
      assert.strictEqual(restoredTextarea.value, "msg LIKE '%ERR%'");
    });
  });

  await asyncTest("8.2 Grid scroll/cell capture & AppPane per-tab isolation contracts", async () => {
    const ds1 = makeDSPath("C:\\MultiTabQA\\scroll1.csv");
    const ds2 = makeDSPath("C:\\MultiTabQA\\scroll2.csv");
    const t1 = tabManager.createTabEntry({ tabId: "sc1", dsPath: ds1, viewState: makeTestViewState({ dsPath: ds1 }) });
    const t2 = tabManager.createTabEntry({ tabId: "sc2", dsPath: ds2, viewState: makeTestViewState({ dsPath: ds2 }) });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([t1, t2]),
          activeTabId: "sc1",
        })
      )
    );

    let capturedScroll = { scrollTop: 340, scrollLeft: 48, row: 14, col: 2 };
    const dispose = tabManager.registerActiveGridCapturer(() => {
      const curId = oneref.mutableGet(stateRef).activeTabId;
      if (curId === "sc1") {
        actions.updateTabUiState(
          curId,
          {
            scrollTop: capturedScroll.scrollTop,
            scrollLeft: capturedScroll.scrollLeft,
            activeRow: capturedScroll.row,
            activeCol: capturedScroll.col,
          },
          stateRef
        );
      }
    });
    try {
      await actions.switchTab("sc2", stateRef);
      const st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.activeTabId, "sc2");
      const sc1 = st.tabs.find((t) => t.tabId === "sc1");
      assert.strictEqual(sc1.uiState.scrollTop, 340);
      assert.strictEqual(sc1.uiState.scrollLeft, 48);
      assert.strictEqual(sc1.uiState.activeRow, 14);
      assert.strictEqual(sc1.uiState.activeCol, 2);
    } finally {
      dispose();
    }

    // Verify AppPane, DataGrid, GridPane & TadViewerPane structural wiring
    const appPaneSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx"), "utf8");
    assert.ok(appPaneSrc.includes("<TabBar"), "AppPane must mount <TabBar />");
    assert.ok(
      /className=\{?["'`]center-app-pane/.test(appPaneSrc),
      "AppPane must wrap center content in .center-app-pane"
    );
    assert.ok(appPaneSrc.includes("expandRequestIdMapRef"), "AppPane must track per-tab expandRequestIdMapRef");
    assert.ok(appPaneSrc.includes("`${canonPath}::rec:${String(rawRecordId)}`"));
    assert.ok(appPaneSrc.includes("`${scopeKey}::idx:${globalRowIndex0Based}`"));
    assert.ok(
      appPaneSrc.includes('key={activeTabId || "legacy"}') || appPaneSrc.includes("<BottomHintsBar"),
      "FilterDrawer/Footer must be keyed by activeTabId and BottomHintsBar mounted"
    );
    assert.strictEqual(appPaneSrc.includes("ViewConfirmDialog"), false, "AppPane must remove ViewConfirmDialog");

    const dataGridSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/DataGrid.tsx"), "utf8");
    assert.ok(dataGridSrc.includes("getViewportScroll") && dataGridSrc.includes("restoreViewportScroll"));
    assert.ok(dataGridSrc.includes("getActiveCell") && dataGridSrc.includes("restoreActiveCell"));

    const tadPaneSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/TadViewerPane.tsx"), "utf8");
    assert.strictEqual(tadPaneSrc.includes("newWindowFromDSPath"), false, "TadViewerPane must remove newWindowFromDSPath");
  });

  await asyncTest("8.3 <ProjectFilesTable> row click & right-click 'Open in New Tab (Duplicate)', plus DataSourceSidebar deletion cleanup", async () => {
    const bpCore = require("@blueprintjs/core");
    const origMount = bpCore.ResizeSensor.prototype.componentDidMount;
    const origUpdate = bpCore.ResizeSensor.prototype.componentDidUpdate;
    const origUnmount = bpCore.ResizeSensor.prototype.componentWillUnmount;
    bpCore.ResizeSensor.prototype.componentDidMount = function () {};
    bpCore.ResizeSensor.prototype.componentDidUpdate = function () {};
    bpCore.ResizeSensor.prototype.componentWillUnmount = function () {};

    try {
      const { ProjectFilesTable } = require(path.resolve(WORKSPACE_ROOT, "src/components/ProjectFilesTable.tsx"));

      await withDomShim(async ({ container, render, click, contextMenu }) => {
        const opened = [];
        const duplicated = [];
        const files = [
          {
            projectId: "p1",
            filePath: "C:\\Evidence\\sysmon.evtx",
            fileName: "sysmon.evtx",
            fileSizeBytes: 2048,
            status: "READY",
            rowCount: 100,
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files,
            onOpenFile: (f) => opened.push(f.filePath),
            onDuplicateFile: (f) => duplicated.push(f.filePath),
          })
        );

        const row = container.querySelector(".file-table-row");
        assert.ok(row, "ProjectFilesTable must render .file-table-row");
        click(row);
        assert.deepStrictEqual(opened, ["C:\\Evidence\\sysmon.evtx"]);

        contextMenu(row, { clientX: 100, clientY: 100 });
        const ctxMenu = container.querySelector(".pulex-file-row-context-menu");
        assert.ok(ctxMenu, "Right-click on file row must open .pulex-file-row-context-menu");
        const items = ctxMenu.querySelectorAll(".bp4-menu-item");
        assert.strictEqual(items.length, 2);
        assert.ok(items[0].textContent.includes("Open / Focus Tab"));
        assert.ok(items[1].textContent.includes("Open in New Tab (Duplicate)"));

        click(items[1]);
        assert.deepStrictEqual(duplicated, ["C:\\Evidence\\sysmon.evtx"]);
      });

      const sidebarSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx"), "utf8");
      assert.ok(sidebarSrc.includes("openTabForDataSource") && sidebarSrc.includes("forceDuplicate"));
      assert.ok(sidebarSrc.includes("closeTabsForCanonicalPaths"), "DataSourceSidebar must close tabs when projects/files are deleted");
    } finally {
      bpCore.ResizeSensor.prototype.componentDidMount = origMount;
      bpCore.ResizeSensor.prototype.componentDidUpdate = origUpdate;
      bpCore.ResizeSensor.prototype.componentWillUnmount = origUnmount;
    }
  });

  await asyncTest("8.4 <SettingsMenu> File tab, appCommands 10-tab Ctrl+1..9/Tab/T/W/Zoom, and keyboardNav gt/gT/gx chords", async () => {
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));

    await withMockTauri(
      async (_cmd, args) => ({ zoom: args?.factor ?? 1.0, percent: Math.round((args?.factor ?? 1.0) * 100), success: true }),
      async () => {
        await withDomShim(async ({ doc, container, render, click }) => {
          // 1) SettingsMenu File tab with active tab enabled vs empty disabled
          const t1 = tabManager.createTabEntry({ tabId: "s-1", title: "one.csv" });
          const stateRef = oneref.mkRef(
            tabManager.syncActiveTabToAppState(
              new AppState({
                initialized: true,
                activity: "Settings",
                tabs: Immutable.List([t1]),
                activeTabId: "s-1",
              })
            )
          );

          render(
            React.createElement(SettingsMenu, {
              expanded: true,
              activity: "Settings",
              appState: oneref.mutableGet(stateRef),
              stateRef,
            })
          );
          const findItem = (txt) =>
            container.querySelectorAll(".bp4-menu-item").find((el) => el.textContent.includes(txt));
          assert.strictEqual(findItem("New tab").classList.contains("bp4-disabled"), false);
          assert.strictEqual(findItem("Duplicate active tab").classList.contains("bp4-disabled"), false);
          assert.strictEqual(findItem("Close active tab").classList.contains("bp4-disabled"), false);

          click(findItem("Close active tab"));
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 0);

          render(
            React.createElement(SettingsMenu, {
              expanded: true,
              activity: "Settings",
              appState: oneref.mutableGet(stateRef),
              stateRef,
            })
          );
          assert.strictEqual(findItem("Duplicate active tab").classList.contains("bp4-disabled"), true);
          assert.strictEqual(findItem("Close active tab").classList.contains("bp4-disabled"), true);

          // 2) Create 10 tabs and verify Ctrl+1..9 (Ctrl+9 -> 10th/last tab), Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+0 zoomReset, gt/gT/gx
          for (let i = 0; i < 10; i++) {
            await appCommands.newTab(stateRef);
          }
          let st = oneref.mutableGet(stateRef);
          assert.strictEqual(st.tabs.size, 10);
          assert.strictEqual(st.activeTabId, st.tabs.get(9).tabId);

          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "1", code: "Digit1", ctrlKey: true }), stateRef);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, oneref.mutableGet(stateRef).tabs.get(0).tabId);

          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "5", code: "Digit5", ctrlKey: true }), stateRef);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, oneref.mutableGet(stateRef).tabs.get(4).tabId);

          // Ctrl+9 with 10 tabs jumps to last tab (index 9)
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "9", code: "Digit9", ctrlKey: true }), stateRef);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, oneref.mutableGet(stateRef).tabs.get(9).tabId);

          // Ctrl+0 resets zoom (does not switch tabs)
          await appCommands.setZoomFactor(1.4);
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "0", code: "Digit0", ctrlKey: true }), stateRef);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(appCommands.getZoomFactor(), 1.0);
          assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, oneref.mutableGet(stateRef).tabs.get(9).tabId);

          // gt (next tab -> wraps from index 9 to index 0)
          keyboardNav.setFocusZone("grid");
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef), true);
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t" }), stateRef), true);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, oneref.mutableGet(stateRef).tabs.get(0).tabId);

          // gT (prev tab -> wraps from index 0 to index 9)
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef), true);
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "T", shiftKey: true }), stateRef), true);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, oneref.mutableGet(stateRef).tabs.get(9).tabId);

          // gx (close active tab -> 9 tabs remain), then Ctrl+Shift+T reopens it (10 tabs) and Ctrl+Shift+D duplicates it (11 tabs)
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef), true);
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "x" }), stateRef), true);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 9);

          const ctrlShiftT = makeKeyEvent({ key: "T", ctrlKey: true, shiftKey: true });
          assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftT, stateRef), true);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 10, "Ctrl+Shift+T must reopen closed tab");

          const ctrlShiftD = makeKeyEvent({ key: "D", ctrlKey: true, shiftKey: true });
          assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftD, stateRef), true);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 11, "Ctrl+Shift+D must duplicate active tab");

          // g-chord inside <input> is ignored
          const inp = doc.createElement("input");
          doc.body.appendChild(inp);
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g", target: inp }), stateRef), false);
          assert.strictEqual(keyboardNav.getPendingChord(), null);
        });
      }
    );
  });

  await asyncTest("8.5 Final compliance: tadviewer.less center flex layout, zero blue focus rings, zero ViewConfirmDialog & zero Vietnamese diacritics", async () => {
    const tadLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tadviewer.less"), "utf8");
    assert.ok(
      /\.center-loading-pane\s*,\s*[\r\n]+\.center-empty-pane\s*,\s*[\r\n]+\.center-error-pane\s*\{[\s\S]*?flex:\s*1\s+1\s+auto;[\s\S]*?min-height:\s*0;/i.test(
        tadLess
      ),
      "less/tadviewer.less must size .center-loading-pane/.center-empty-pane/.center-error-pane with flex: 1 1 auto; min-height: 0"
    );

    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;
    for (const rel of ["less/tabBar.less", "less/tadviewer.less"]) {
      const src = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      for (const blk of extractFocusBlocks(src)) {
        assert.strictEqual(blueFocusPattern.test(blk.body), false, `${rel}:${blk.line} must not contain blue focus color`);
        if (/:focus-visible\b/.test(blk.header)) {
          assert.strictEqual(
            /outline:\s*none\s*!important/i.test(blk.body) && !/var\(--pulex-focus-ring/.test(blk.body),
            false,
            `${rel}:${blk.line} :focus-visible must not strip outline without --pulex-focus-ring replacement`
          );
        }
      }
    }

    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const touchedFiles = [
      "src/tabManager.ts",
      "src/AppState.ts",
      "src/actions.ts",
      "src/MultipleLoadingManager.ts",
      "src/PivotRequester.ts",
      "src/appCommands.ts",
      "src/keyboardNav.ts",
      "src/components/TabBar.tsx",
      "src/components/AppPane.tsx",
      "src/components/DataGrid.tsx",
      "src/components/GridPane.tsx",
      "src/components/Footer.tsx",
      "src/components/FilterEditor.tsx",
      "src/components/DataSourceSidebar.tsx",
      "src/components/ProjectFilesTable.tsx",
      "src/components/SettingsMenu.tsx",
      "src/components/KeymapOverlay.tsx",
      "src/components/TadViewerPane.tsx",
      "less/tabBar.less",
      "less/tadviewer.less",
      "tests/test_multi_tab.js",
      "tests/test_settings_menu.js",
      "tests/test_tui_keyboard_theme.js",
      "tests/run_all_tests.js",
    ];
    for (const rel of touchedFiles) {
      const content = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      assert.strictEqual(vnRegex.test(content), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  // -------------------------------------------------------------------------
  // SECTION 9: Gate 2 Regression Tests (actions, MultipleLoadingManager & PivotRequester)
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 9: Gate 2 Regressions ---${RESET}`);

  await asyncTest("9.1 applyColumnExtraction resets stale queryView=null & PivotRequester Fast Path 3 guards queryView.baseQuery === viewState.baseQuery", async () => {
    const schema = makeMockSchema(["id", "msg"]);
    const derivedSchema = makeMockSchema(["id", "msg", "tag"]);
    const ds = makeDSPath("C:\\MultiTabQA\\g2_extract.csv");
    const oldBaseQ = reltab.tableQuery("tbl_g2_old");
    const newBaseQ = reltab.tableQuery("tbl_g2_new");
    const oldQv = new QueryView({
      baseQuery: oldBaseQ,
      query: oldBaseQ,
      fullRowQuery: oldBaseQ,
      baseRowCount: 5,
      filterRowCount: 5,
      rowCount: 5,
    });

    let fetchCount = 0;
    const dbc = { sourceId: ds.sourceId, tconn: {} };

    const vs = makeTestViewState({
      dsPath: ds,
      dbc,
      baseQuery: oldBaseQ,
      baseSchema: schema,
      queryView: oldQv,
      withDataView: true,
    });
    const tab = tabManager.createTabEntry({ tabId: "g2-ext", dsPath: ds, viewState: vs });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([tab]),
          activeTabId: "g2-ext",
        })
      )
    );

    await withMockTauri(
      async (cmd) => {
        if (cmd === "pulex:create_derived_view") {
          return {
            viewName: "tbl_g2_new",
            schema: derivedSchema.toJSON(),
            newColumns: ["tag"],
          };
        }
        return {};
      },
      async () => {
        await actions.applyColumnExtraction(
          {
            targetCol: "msg",
            mode: "advanced",
            regexPattern: "(?<tag>\\w+)",
            fieldMappings: [
              { sourceKeyOrIdx: "tag", outputColName: "tag", colType: "VARCHAR", enabled: true },
            ],
          },
          stateRef
        );
      }
    );

    const afterExt = oneref.mutableGet(stateRef).tabs.find((t) => t.tabId === "g2-ext").viewState;
    assert.strictEqual(afterExt.queryView, null, "applyColumnExtraction must reset stale queryView to null");
    assert.strictEqual(afterExt.dataView, null, "applyColumnExtraction must reset dataView to null");

    // Fast Path 3 guard: mismatched queryView.baseQuery !== viewState.baseQuery must NOT trigger sendDataRequest
    const mismatchedVs = new ViewState({
      dbc,
      dsPath: ds,
      baseQuery: newBaseQ,
      baseSchema: derivedSchema,
      viewParams: afterExt.viewParams,
      initialViewParams: afterExt.initialViewParams,
      queryView: oldQv, // intentionally mismatched baseQuery (oldBaseQ !== newBaseQ)
      dataView: null,
      currentPage: 1,
      pageSize: 500,
    });
    const mmTab = tabManager.createTabEntry({ tabId: "g2-mm", dsPath: ds, viewState: mismatchedVs });
    const mmRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([mmTab]),
          activeTabId: "g2-mm",
        })
      )
    );

    await withMockTauri(
      async (cmd) => {
        if (cmd === "pulex:fetch_view_page") {
          fetchCount++;
          return makeViewPageIpc(derivedSchema, [{ id: 1, msg: "ok", tag: "t" }], {
            baseRowCount: 5,
            filterRowCount: 5,
            totalRowCount: 5,
          });
        }
        return {};
      },
      async () => {
        fetchCount = 0;
        const pr = new PivotRequester(mmRef, () => {}, () => {}, () => {});
        const origSendData = pr.sendDataRequest.bind(pr);
        let fastPath3Called = false;
        pr.sendDataRequest = (...args) => {
          if (args[1] === oldQv) {
            fastPath3Called = true;
          }
          return origSendData(...args);
        };
        // Trigger onStateChange by bumping viewParams
        actions.setShowHiddenCols(true, mmRef);
        await new Promise((r) => setTimeout(r, 30));
        assert.strictEqual(fastPath3Called, false, "Fast Path 3 must NOT fire when queryView.baseQuery !== viewState.baseQuery");
        assert.ok(fetchCount >= 1, "PivotRequester must run fresh pulex:fetch_view_page against new baseQuery");
      }
    );
  });

  await asyncTest("9.2 openTabForDataSource prioritizes via item.key even when dsPath key order differs", async () => {
    const mgr = MultipleLoadingManager.getInstance();
    const dsStoredOrder = {
      sourceId: { providerName: "localfs", resourceId: "C:\\MultiTabQA\\keyorder.csv" },
      path: ["."],
    };
    const dsReversedOrder = {
      path: ["."],
      sourceId: { resourceId: "C:\\MultiTabQA\\keyorder.csv", providerName: "localfs" },
    };
    const origKey = JSON.stringify(dsStoredOrder);
    const revKey = JSON.stringify(dsReversedOrder);
    assert.notStrictEqual(origKey, revKey, "Test precondition: JSON keys must differ");

    const canon = getCanonicalPathFromDSPath(dsStoredOrder);
    const schema = makeMockSchema(["id", "msg"]);
    const { rtc } = makeMockRtcAndDbc(new Map(), { schema });
    const stateRef = oneref.mkRef(new AppState({ initialized: true, rtc }));

    mgr.files.set(origKey, {
      key: origKey,
      canonicalPath: canon,
      dsPath: dsStoredOrder,
      dsc: { sourceId: dsStoredOrder.sourceId, tconn: {} },
      fileName: "keyorder.csv",
      status: "processing",
      percent: 25,
      priority: 1,
      addedTime: Date.now(),
      version: 1,
    });
    mgr.canonicalMap.set(canon, new Set([origKey]));

    const origPrioritize = mgr.prioritize.bind(mgr);
    const prioCalls = [];
    mgr.prioritize = (keyOrCanon, sr, tid) => {
      prioCalls.push({ keyOrCanon, tid });
      return origPrioritize(keyOrCanon, sr, tid);
    };

    try {
      await withMockTauri(
        async () => ({ ok: true }),
        async () => {
          const tid = await actions.openTabForDataSource(dsReversedOrder, stateRef);
          assert.strictEqual(prioCalls.length, 1);
          assert.strictEqual(prioCalls[0].keyOrCanon, origKey, "Must pass stored item.key to manager.prioritize");
          assert.strictEqual(prioCalls[0].tid, tid);
          assert.strictEqual(mgr.pendingTabOpens.has(tid), true, "prioritize must register pendingTabOpens for tid");
          assert.ok(mgr.files.get(origKey).priority > 1, "prioritize must boost priority of matched item");
        }
      );
    } finally {
      mgr.prioritize = origPrioritize;
      mgr.unregisterPendingTabOpen(oneref.mutableGet(stateRef).activeTabId || "");
      mgr.pendingTabOpens.clear();
      mgr.files.delete(origKey);
      mgr.canonicalMap.delete(canon);
      mgr.firstPageCache.delete(canon);
      mgr.firstPageCache.delete(origKey);
    }
  });

  await asyncTest("9.3 closeTab, closeOtherTabs, closeTabsToRight & closeTabsForCanonicalPaths stop running loadingTimer", async () => {
    const prevWindow = globalThis.window;
    const clearedIds = new Set();
    let seqId = 9000;
    const activeTimers = new Set();
    globalThis.window = {
      setInterval: (_cb, _ms) => {
        const id = ++seqId;
        activeTimers.add(id);
        return id;
      },
      clearInterval: (id) => {
        clearedIds.add(id);
        activeTimers.delete(id);
      },
    };

    try {
      const mkRunningTab = (id, pathStr) => {
        const ds = makeDSPath(pathStr);
        const timer = new Timer().run(200, () => {});
        assert.strictEqual(timer.running, true);
        const vs = makeTestViewState({ dsPath: ds }).set("loadingTimer", timer);
        return { tab: tabManager.createTabEntry({ tabId: id, dsPath: ds, viewState: vs }), timerId: timer.timerId };
      };

      // 1) closeTab
      const a = mkRunningTab("lt-a", "C:\\MultiTabQA\\lt_a.csv");
      const b = mkRunningTab("lt-b", "C:\\MultiTabQA\\lt_b.csv");
      const c = mkRunningTab("lt-c", "C:\\MultiTabQA\\lt_c.csv");
      const d = mkRunningTab("lt-d", "C:\\MultiTabQA\\lt_d.csv");
      const e = mkRunningTab("lt-e", "C:\\MultiTabQA\\lt_e.csv");

      const stateRef = oneref.mkRef(
        tabManager.syncActiveTabToAppState(
          new AppState({
            initialized: true,
            tabs: Immutable.List([a.tab, b.tab, c.tab, d.tab, e.tab]),
            activeTabId: "lt-b",
          })
        )
      );

      await actions.closeTab("lt-a", stateRef);
      assert.strictEqual(clearedIds.has(a.timerId), true, "closeTab must stop loadingTimer");

      // 2) closeTabsToRight("lt-c") -> stops d and e
      await actions.closeTabsToRight("lt-c", stateRef);
      assert.strictEqual(clearedIds.has(d.timerId), true, "closeTabsToRight must stop d loadingTimer");
      assert.strictEqual(clearedIds.has(e.timerId), true, "closeTabsToRight must stop e loadingTimer");

      // 3) closeOtherTabs("lt-c") -> stops b
      await actions.closeOtherTabs("lt-c", stateRef);
      assert.strictEqual(clearedIds.has(b.timerId), true, "closeOtherTabs must stop b loadingTimer");

      // 4) closeTabsForCanonicalPaths -> stops c
      await actions.closeTabsForCanonicalPaths(["c:\\multitabqa\\lt_c.csv"], stateRef);
      assert.strictEqual(clearedIds.has(c.timerId), true, "closeTabsForCanonicalPaths must stop c loadingTimer");
      assert.strictEqual(activeTimers.size, 0, "Zero intervals may remain leaked after tab closes");
    } finally {
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
    }
  });

  await asyncTest("9.4 Closed-tab openDataSourcePathInternal / waitForDataView fast abort (Probe 2C)", async () => {
    const mgr = MultipleLoadingManager.getInstance();
    const ds = makeDSPath("C:\\MultiTabQA\\probe2c.csv");
    const canon = getCanonicalPathFromDSPath(ds);
    const schema = makeMockSchema(["id", "msg"]);
    const openIpc = makeOpenTableIpc("tbl_probe2c", schema, [{ id: 1, msg: "cached-probe2c" }]);

    let resolveOpenTable;
    const rtc = {
      connect: async () => ({
        sourceId: ds.sourceId,
        tconn: {},
        getRootNode: async () => ({ id: ".", displayName: "probe2c.csv", isContainer: false }),
      }),
    };

    const stateRef = oneref.mkRef(new AppState({ initialized: true, rtc }));

    try {
      await withMockTauri(
        async (cmd) => {
          if (cmd === "pulex:open_table_view") {
            return await new Promise((resolve) => {
              resolveOpenTable = () => resolve(openIpc);
            });
          }
          return {};
        },
        async () => {
          const startMs = Date.now();
          const openPromise = actions.openTabForDataSource(ds, stateRef);
          await new Promise((r) => setTimeout(r, 15));

          const pendingTabId = oneref.mutableGet(stateRef).activeTabId;
          assert.ok(pendingTabId, "Tab must exist while pulex:open_table_view is deferred");
          assert.strictEqual(typeof resolveOpenTable, "function", "pulex:open_table_view must be in-flight");

          // Close tab BEFORE pulex:open_table_view resolves
          await actions.closeTab(pendingTabId, stateRef);
          assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 0);

          // Resolve deferred pulex:open_table_view -> openPromise must settle fast (< 500ms) and not resurrect tab
          resolveOpenTable();
          await openPromise;
          const elapsedMs = Date.now() - startMs;

          assert.ok(elapsedMs < 500, `Closed-tab open must abort in < 500ms, took ${elapsedMs}ms`);
          assert.strictEqual(mgr.isPaused, false, "MultipleLoadingManager must be resumed after closed-tab abort");
          assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 0, "Closed tab must NOT be resurrected");
        }
      );
    } finally {
      mgr.firstPageCache.delete(canon);
      mgr.files.delete(JSON.stringify(ds));
    }
  });

  await asyncTest("9.5 sendDataRequest updates pending* & sets isInternalStateUpdate before applyTabUpdate commit", async () => {
    const schema = makeMockSchema(["id", "msg"]);
    const ds = makeDSPath("C:\\MultiTabQA\\send_data_order.csv");
    const q = reltab.tableQuery("tbl_send_order");
    const qv = new QueryView({
      baseQuery: q,
      query: q,
      fullRowQuery: q,
      baseRowCount: 1200,
      filterRowCount: 1200,
      rowCount: 1200,
    });

    let fetchCalls = 0;
    const dbc = { sourceId: ds.sourceId, tconn: {} };

    const vs = makeTestViewState({
      dsPath: ds,
      dbc,
      baseQuery: q,
      baseSchema: schema,
      queryView: qv,
      withDataView: false,
      currentPage: 2,
      pageSize: 500,
    });
    const tab = tabManager.createTabEntry({ tabId: "sd-1", dsPath: ds, viewState: vs });
    const stateRef = oneref.mkRef(
      tabManager.syncActiveTabToAppState(
        new AppState({
          initialized: true,
          tabs: Immutable.List([tab]),
          activeTabId: "sd-1",
        })
      )
    );

    const snapshotsAtCommit = [];
    let listenerId = null;

    await withMockTauri(
      async (cmd, args) => {
        if (cmd === "pulex:fetch_view_page") {
          fetchCalls++;
          return makeViewPageIpc(schema, [{ id: 1, msg: `page-${args.currentPage}` }], {
            baseRowCount: 1200,
            filterRowCount: 1200,
            totalRowCount: 1200,
            offset: 0,
            limit: 1200,
            currentPage: args.currentPage || 2,
            pageSize: args.pageSize || 500,
          });
        }
        return {};
      },
      async () => {
        const pr = new PivotRequester(stateRef, () => {}, () => {}, () => {});
        listenerId = oneref.addStateChangeListener(stateRef, (st) => {
          if (st.viewState?.dataView) {
            snapshotsAtCommit.push({
              pendingOffset: pr.pendingOffset,
              pendingLimit: pr.pendingLimit,
              pendingPage: pr.pendingPage,
              pendingIsPartialCache: pr.pendingIsPartialCache,
              pageSize: pr.pageSize,
              isInternalStateUpdate: pr.isInternalStateUpdate,
            });
          }
        });

        try {
          await new Promise((r) => setTimeout(r, 25));
          assert.strictEqual(fetchCalls, 1, "sendDataRequest commit must NOT re-trigger a redundant pulex:fetch_view_page");
          assert.strictEqual(snapshotsAtCommit.length, 1);
          assert.strictEqual(snapshotsAtCommit[0].pendingPage, 2);
          assert.strictEqual(snapshotsAtCommit[0].pageSize, 500);
          assert.strictEqual(snapshotsAtCommit[0].pendingOffset, 0);
          assert.strictEqual(snapshotsAtCommit[0].pendingLimit, 1200);
          assert.strictEqual(snapshotsAtCommit[0].pendingIsPartialCache, false);
          assert.strictEqual(
            snapshotsAtCommit[0].isInternalStateUpdate,
            true,
            "isInternalStateUpdate must be true during applyTabUpdate commit"
          );
          assert.strictEqual(pr.isInternalStateUpdate, false);
        } finally {
          oneref.removeStateChangeListener(stateRef, listenerId);
        }
      }
    );
  });

  await asyncTest("6.4 Quick Start Guide first-class tab lifecycle, singleton activation, data-open preservation & TabBar rendering", async () => {
    const { TabBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/TabBar.tsx"));
    const {
      reopenClosedTab,
      clearClosedTabHistory,
    } = require(path.resolve(WORKSPACE_ROOT, "src/actions/tabHistory.ts"));
    const { rtc } = makeMockRtcAndDbc();
    const mgr = MultipleLoadingManager.getInstance();
    const ds1 = makeDSPath("C:\\MultiTabQA\\QuickStart\\events.csv");
    const canon1 = getCanonicalPathFromDSPath(ds1);
    const schema = makeMockSchema(["id", "msg"]);
    const rep1 = new reltab.TableRep(schema, [{ id: 1, msg: "ok" }]);

    mgr.setFirstPageCache(canon1, {
      tableName: "tbl_qs_events",
      schema,
      fullSchema: schema,
      tableRep: rep1,
      totalRowCount: 1,
      pageSize: 500,
      bufferPages: 1,
      cachedAt: Date.now(),
    });

    clearClosedTabHistory();
    try {
      const stateRef = oneref.mkRef(new AppState({ initialized: true, rtc }));

      // 1. openQuickStartTab creates a "Quick start guide" tab, activates it, and updates windowTitle
      const qsTabId = await actions.openQuickStartTab(stateRef);
      assert.ok(qsTabId, "openQuickStartTab must return a tabId");
      let st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 1);
      assert.strictEqual(st.activeTabId, qsTabId);
      assert.strictEqual(st.windowTitle, "Quick start guide - Pulex");
      const qsTab = st.tabs.get(0);
      assert.strictEqual(qsTab.kind, "quick-start");
      assert.strictEqual(qsTab.title, "Quick start guide");
      assert.strictEqual(qsTab.dsPath, null);
      assert.strictEqual(qsTab.isDirty, false);

      // 2. Opening a dataset while Quick Start Guide is active creates a separate dataset tab (does NOT overwrite Quick Start tab)
      const dsTabId = await actions.openTabForDataSource(ds1, stateRef);
      assert.notStrictEqual(dsTabId, qsTabId, "Dataset open must NOT overwrite the active Quick Start Guide tab");
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 2);
      assert.strictEqual(st.activeTabId, dsTabId);
      assert.strictEqual(st.tabs.get(0).kind, "quick-start");
      assert.strictEqual(st.tabs.get(1).title, "events.csv");

      // 3. Re-calling openQuickStartTab switches back to existing Quick Start tab without duplicating
      const qsAgain = await actions.openQuickStartTab(stateRef);
      assert.strictEqual(qsAgain, qsTabId);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 2);
      assert.strictEqual(st.activeTabId, qsTabId);

      // 4. duplicateTab refuses to duplicate quick-start tab
      const dupResult = await actions.duplicateTab(qsTabId, stateRef);
      assert.strictEqual(dupResult, null, "duplicateTab must return null for quick-start tab");
      assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 2);

      // 5. closeTab removes Quick Start tab, activates adjacent dataset tab, and reopenClosedTab restores it as quick-start
      await actions.closeTab(qsTabId, stateRef);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 1);
      assert.strictEqual(st.activeTabId, dsTabId);
      assert.strictEqual(st.windowTitle, "events.csv - Pulex");

      const reopenedId = await reopenClosedTab(stateRef);
      assert.strictEqual(reopenedId, qsTabId);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.size, 2);
      assert.strictEqual(st.activeTabId, qsTabId);
      assert.strictEqual(
        st.tabs.find((t) => t.tabId === qsTabId)?.kind,
        "quick-start"
      );

      // If a Quick Start tab is already open and another quick-start snapshot is reopened, focus existing without duplicating
      const { pushClosedTabSnapshot } = require(
        path.resolve(WORKSPACE_ROOT, "src/actions/tabHistory.ts")
      );
      pushClosedTabSnapshot({
        tabId: "qs-dup-snapshot",
        kind: "quick-start",
        dsPath: null,
        canonicalPath: null,
        label: "Quick start guide",
        viewParams: null,
        uiState: tabManager.createDefaultTabUiState(),
        closedAtMs: Date.now(),
      });
      await actions.switchTab(dsTabId, stateRef);
      const dedupReopened = await reopenClosedTab(stateRef);
      assert.strictEqual(dedupReopened, qsTabId);
      st = oneref.mutableGet(stateRef);
      assert.strictEqual(st.tabs.filter((t) => t.kind === "quick-start").size, 1);
      assert.strictEqual(st.activeTabId, qsTabId);

      // 6. <TabBar> renders data-tab-kind="quick-start", .pulex-tab-guide-icon, and disables Duplicate tab & Reload file in context menu
      await withDomShim(async ({ container, render, contextMenu }) => {
        const curSt = oneref.mutableGet(stateRef);
        render(
          React.createElement(TabBar, {
            appState: curSt,
            stateRef,
          })
        );
        const qsTabEl = container.querySelector(`.pulex-tab-item[data-tab-id="${qsTabId}"]`);
        assert.ok(qsTabEl, "TabBar must render Quick Start tab item");
        assert.strictEqual(qsTabEl.getAttribute("data-tab-kind"), "quick-start");
        assert.ok(
          qsTabEl.querySelector(".pulex-tab-guide-icon"),
          "TabBar must render .pulex-tab-guide-icon for Quick Start tab"
        );

        contextMenu(qsTabEl, { clientX: 80, clientY: 18 });
        const menuItems = container.querySelectorAll('.pulex-context-menu[role="menu"] [role="menuitem"]');
        const findCtxItem = (lbl) =>
          menuItems.find((el) => el.textContent.trim().toLowerCase().includes(lbl.toLowerCase()));
        const isDisabled = (el) =>
          el.getAttribute("aria-disabled") === "true" ||
          el.disabled === true ||
          el.classList.contains("bp4-disabled");
        assert.strictEqual(
          isDisabled(findCtxItem("Duplicate tab")),
          true,
          "Duplicate tab must be disabled for Quick Start tab"
        );
        assert.strictEqual(
          isDisabled(findCtxItem("Reload file")),
          true,
          "Reload file must be disabled for Quick Start tab"
        );
      });
    } finally {
      clearClosedTabHistory();
      mgr.firstPageCache.delete(canon1);
      mgr.files.delete(JSON.stringify(ds1));
    }
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Multi-Tab Workspace Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runMultiTabTests().catch((err) => {
    console.error("Fatal error in Multi-Tab Workspace QA suite:", err);
    process.exit(1);
  });
}

module.exports = { runMultiTabTests };
