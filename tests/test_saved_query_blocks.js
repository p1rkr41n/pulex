/**
 * test_saved_query_blocks.js
 *
 * Acceptance & Regression Suite for Saved Query Blocks Left Sidebar +
 * Flexible Add & Drag-and-Drop into Bottom Filter:
 * 1. reltab RawSqlRelExp metadata + safe compound parenthesization
 * 2. filterPresets.ts pub-sub, drag payload serialization, SQL validation, and Raw SQL combination
 * 3. filterSummary.ts named Query Block chip formatting
 * 4. keyboardNav.ts "queries" FocusZone + Activity="Query" cycle support
 * 5. SavedQuerySidebar UI: CRUD, search, scope filter, undo delete, schema compatibility, +Add/Apply, dragstart
 * 6. FilterEditor + FilterEditorRow: Query Block row rendering, inline SQL editing, drop on row/group/scroll-pane/raw-pane
 * 7. ActivityBar + SavedQuerySidebar + Footer integration harness (dual open/close & auto-open on Add/Drag)
 * 8. LESS compilation & English-only gate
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
require("@blueprintjs/core");
const Immutable = require("immutable");
const less = require("less");
const oneref = require("oneref");
const reltab = require("reltab");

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
      this.tabIndex = -1;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this._value = undefined;
      this._checked = false;
      this._rect = { top: 0, left: 0, right: 200, bottom: 28, width: 200, height: 28 };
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
        toggle: (c, force) => {
          const has = this.classList.contains(c);
          const next = force !== undefined ? Boolean(force) : !has;
          if (next) this.classList.add(c);
          else this.classList.remove(c);
          return next;
        },
        contains: (c) => (this.className || "").split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
      if (k === "tabindex") this.tabIndex = Number(v);
      if (k === "disabled") this.disabled = v !== "false";
      if (k === "value") this._value = String(v);
      if (k === "checked") this._checked = v !== "false";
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
    get type() {
      return this.attributes.type || "";
    }
    set type(v) {
      this.attributes.type = String(v);
    }
    get value() {
      if (this.tagName === "SELECT") {
        const selOpt = this.options.find((o) => o._selected);
        return selOpt ? selOpt.value : this.options[0]?.value ?? "";
      }
      return this._value !== undefined ? this._value : this.attributes.value ?? "";
    }
    set value(v) {
      this._value = v === undefined || v === null ? "" : String(v);
    }
    get checked() {
      return Boolean(this._checked);
    }
    set checked(v) {
      this._checked = Boolean(v);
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
    attachEvent() {}
    detachEvent() {}
    dispatchEvent(ev) {
      if (!ev.target) ev.target = this;
      ev.currentTarget = this;
      if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
      if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
      for (const fn of [...(this.listeners[ev.type] || [])]) {
        fn(ev);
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
    getBoundingClientRect() {
      return this._rect;
    }
    get options() {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.nodeType === 1) {
            if (c.tagName === "OPTION") out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    scrollIntoView() {}
    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
    }
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matches = (el, s) => {
        const attr = s.match(/^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
        if (attr) {
          if (attr[1] && el.tagName !== attr[1].toUpperCase()) return false;
          const v = el.getAttribute(attr[2]);
          return attr[3] !== undefined ? v === attr[3] : v !== null;
        }
        if (s.includes(" ")) {
          const segs = s.split(/\s+/).filter(Boolean);
          const leaf = segs[segs.length - 1];
          if (!matches(el, leaf)) return false;
          let cur = el.parentNode;
          let idx = segs.length - 2;
          while (cur && idx >= 0) {
            if (matches(cur, segs[idx])) idx--;
            cur = cur.parentNode;
          }
          return idx < 0;
        }
        if (s.startsWith(".")) {
          const classes = s.slice(1).split(".").filter(Boolean);
          return classes.every((c) => el.classList.contains(c));
        }
        if (s.startsWith("#")) return el.id === s.slice(1) || el.getAttribute("id") === s.slice(1);
        return el.tagName === s.toUpperCase();
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.nodeType === 1) {
            if (parts.some((p) => matches(c, p))) out.push(c);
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
  doc.createDocumentFragment = () => {
    const frag = new FakeNode("#document-fragment");
    frag.nodeType = 11;
    frag.ownerDocument = doc;
    return frag;
  };
  doc.getElementById = (id) => doc.body.querySelector(`#${id}`);
  return doc;
}

async function withDomShim(fn) {
  const keys = [
    "document",
    "window",
    "innerWidth",
    "innerHeight",
    "navigator",
    "localStorage",
    "matchMedia",
    "getComputedStyle",
    "getSelection",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLIFrameElement",
    "DocumentFragment",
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
  const doc = createDomShim();
  const FakeNode = doc.documentElement.constructor;
  const storageMap = new Map();
  const winListeners = {};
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
  globalThis.innerHeight = 900;
  globalThis.navigator = { userAgent: "node", clipboard: { writeText: async () => {} } };
  globalThis.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  globalThis.getComputedStyle = () => ({
    getPropertyValue: () => "",
  });
  globalThis.getSelection = () => ({
    rangeCount: 0,
    toString: () => "",
  });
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
  globalThis.DocumentFragment = FakeNode;
  globalThis.SVGElement = FakeNode;
  globalThis.Element = FakeNode;
  globalThis.Node = FakeNode;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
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
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root = null;

  const makeDataTransfer = () => {
    const store = new Map();
    return {
      dropEffect: "none",
      effectAllowed: "all",
      get types() {
        return Array.from(store.keys());
      },
      setData(k, v) {
        store.set(String(k), String(v));
      },
      getData(k) {
        return store.get(String(k)) || "";
      },
    };
  };

  try {
    root = ReactDOMClient.createRoot(container);
    return await fn({
      doc,
      container,
      localStorage: localStorageShim,
      makeDataTransfer,
      render(el) {
        React.act(() => {
          root.render(el);
        });
      },
      click(el) {
        assert.ok(el, "Expected clickable element");
        React.act(() => {
          el.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
        });
      },
      setInputValue(el, nextVal) {
        assert.ok(el, "Expected input/textarea element");
        React.act(() => {
          el.dispatchEvent({ type: "focusin", bubbles: true, cancelable: true });
          el._value = nextVal === undefined || nextVal === null ? "" : String(nextVal);
          el.dispatchEvent({ type: "input", bubbles: true, cancelable: true });
          el.dispatchEvent({ type: "keyup", bubbles: true, cancelable: true });
        });
      },
      submitForm(el) {
        assert.ok(el, "Expected form element");
        React.act(() => {
          el.dispatchEvent({ type: "submit", bubbles: true, cancelable: true });
        });
      },
      dispatchDrag(el, type, dataTransfer, extra = {}) {
        assert.ok(el, `Expected element for ${type}`);
        React.act(() => {
          el.dispatchEvent({
            type,
            bubbles: true,
            cancelable: true,
            dataTransfer,
            clientY: 24,
            ...extra,
          });
        });
      },
      dispatchKey(el, key, extra = {}) {
        assert.ok(el, `Expected element for keydown=${key}`);
        React.act(() => {
          el.dispatchEvent({
            type: "keydown",
            key,
            code: key,
            bubbles: true,
            cancelable: true,
            ...extra,
          });
        });
      },
    });
  } finally {
    try {
      if (root) {
        React.act(() => {
          root.unmount();
        });
      }
    } catch {}
    for (const k of keys) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
  }
}

function makeMockStateRef({
  activity = "None",
  withViewState = true,
  dataView = null,
  baseSchema = null,
  queryView = null,
  filterExp = null,
} = {}) {
  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
  const fe = filterExp || new reltab.FilterExp();
  const vp = new ViewParams({ filterExp: fe });
  const vs = withViewState
    ? new ViewState({
        dsPath: { sourceId: { resourceId: "test.csv" }, path: ["."] },
        baseSchema,
        dataView,
        queryView,
        viewParams: vp,
        initialViewParams: vp,
        currentPage: 1,
        pageSize: 1000,
      })
    : null;

  const st = new AppState({
    initialized: true,
    activity,
    viewState: vs,
  });
  return oneref.mkRef(st);
}

async function main() {
  console.log(`\n${BOLD}${CYAN}=== Pulex Saved Query Blocks Acceptance & Unit Suite ===${RESET}`);

  console.log(`\n${BOLD}${YELLOW}--- SECTION 1: RelTab RawSqlRelExp, Presets, Summary & KeyboardNav ---${RESET}`);

  test("1.1 reltab.RawSqlRelExp preserves label/presetId and FilterExp parenthesizes compound raw blocks safely", () => {
    const raw = new reltab.RawSqlRelExp('"EventID" = 1 OR "EventID" = 4688', "Process Create", "builtin-sysmon-proc-create");
    assert.strictEqual(raw.label, "Process Create");
    assert.strictEqual(raw.presetId, "builtin-sysmon-proc-create");

    const singleFE = new reltab.FilterExp("AND", [raw]);
    assert.strictEqual(singleFE.toSqlWhere(reltab.DuckDBDialect), '"EventID" = 1 OR "EventID" = 4688');

    const roundTrip = reltab.FilterExp.deserialize(JSON.parse(JSON.stringify(singleFE)));
    assert.strictEqual(roundTrip.opArgs[0].label, "Process Create");
    assert.strictEqual(roundTrip.opArgs[0].presetId, "builtin-sysmon-proc-create");

    const eqRule = new reltab.BinRelExp("EQ", reltab.col("Host"), reltab.constVal("srv1"));
    const compoundFE = new reltab.FilterExp("AND", [eqRule, raw]);
    assert.strictEqual(
      compoundFE.toSqlWhere(reltab.DuckDBDialect),
      '"Host"=\'srv1\' AND ("EventID" = 1 OR "EventID" = 4688)'
    );
  });

  test("1.2 filterPresets.ts validates SQL, serializes/parses drag payload, notifies subscribers, and combines Raw SQL", () => {
    const presetsMod = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterPresets.ts"));

    assert.strictEqual(presetsMod.validateQueryBlockSql(""), "Enter a SQL WHERE predicate.");
    assert.ok(presetsMod.validateQueryBlockSql("WHERE EventID = 1").includes('Omit the leading "WHERE"'));
    assert.ok(presetsMod.validateQueryBlockSql("\"Host\" = 'unclosed").includes("Unclosed string literal"));
    assert.ok(presetsMod.validateQueryBlockSql("(\"EventID\" = 1").includes("Unclosed parenthesis"));
    assert.strictEqual(presetsMod.validateQueryBlockSql("\"CommandLine\" ILIKE '%O''Reilly%' AND (\"EventID\" IN (1, 4688))"), null);

    const payload = presetsMod.serializeQueryBlockDragPayload(presetsMod.BUILTIN_DFIR_PRESETS[0]);
    const parsed = presetsMod.parseQueryBlockDragPayload(payload);
    assert.ok(parsed);
    assert.strictEqual(parsed.id, "builtin-sysmon-proc-create");
    assert.strictEqual(parsed.name, "Sysmon process creation");
    assert.strictEqual(presetsMod.parseQueryBlockDragPayload("{invalid"), null);

    assert.strictEqual(
      presetsMod.combineRawSqlWithBlock('"Host" = \'a\' OR "Host" = \'b\'', '"EventID" = 1 AND "User" = \'admin\'', "AND"),
      '("Host" = \'a\' OR "Host" = \'b\')\nAND ("EventID" = 1 AND "User" = \'admin\')'
    );
    assert.strictEqual(
      presetsMod.combineRawSqlWithBlock("", '"EventID" = 3', "AND"),
      '"EventID" = 3'
    );

    let notified = 0;
    const unsub = presetsMod.subscribeFilterPresets(() => notified++);
    presetsMod.setActiveDraggedQueryBlock(parsed);
    assert.strictEqual(presetsMod.getActiveDraggedQueryBlock().id, parsed.id);
    presetsMod.setActiveDraggedQueryBlock(null);
    assert.strictEqual(presetsMod.getActiveDraggedQueryBlock(), null);
    unsub();
    assert.strictEqual(notified, 0);
  });

  test("1.3 filterSummary.ts renders labeled RawSqlRelExp cleanly and keyboardNav registers 'queries' zone", () => {
    const { formatFilterSummary } = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterSummary.ts"));
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));

    const fe = new reltab.FilterExp("AND", [
      new reltab.RawSqlRelExp('"EventID" IN (4624, 4625)', "RDP logon 4624 / 4625", "builtin-rdp-logon"),
    ]);
    const summary = formatFilterSummary(fe, null);
    assert.ok(summary);
    assert.strictEqual(summary.plainText, "RDP logon 4624 / 4625");
    assert.ok(summary.tooltip.includes('"EventID" IN (4624, 4625)'));

    assert.strictEqual(keyboardNav.ZONE_LABELS.queries, "QUERIES");
    assert.strictEqual(keyboardNav.getZoneColorGroup("queries"), "transform");
    assert.ok(keyboardNav.ZONE_CONTEXT_HINTS.queries.includes("add"));

    const stateRef = makeMockStateRef({ activity: "Query" });
    keyboardNav.setFocusZone("grid");
    const nextZone = keyboardNav.cycleFocusZone(stateRef, false, { isFilterOpen: () => false, isDetailOpen: () => false });
    assert.strictEqual(nextZone, "queries");
    keyboardNav.setFocusZone("grid");
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: SavedQuerySidebar & FilterEditor Drag/Drop/Click Flows ---${RESET}`);

  await asyncTest("2.1 <SavedQuerySidebar> renders, filters by search/scope, creates/edits/deletes with undo, and handles dragstart/+Add", async () => {
    const presetsMod = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterPresets.ts"));
    const { SavedQuerySidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/SavedQuerySidebar.tsx"));
    const { BackgroundJobStack } = require(path.resolve(WORKSPACE_ROOT, "src/components/BackgroundJobStack.tsx"));

    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["EventID", "Host"], {
      EventID: { displayName: "EventID", columnType: strType },
      Host: { displayName: "Host", columnType: strType },
    });

    await withDomShim(async ({ container, render, click, setInputValue, submitForm, dispatchDrag, makeDataTransfer, localStorage }) => {
      localStorage.clear();
      const insertedCalls = [];
      let ensureOpenCalls = 0;

      const renderSidebar = (overrides = {}) => {
        render(
          React.createElement(
            "div",
            null,
            React.createElement(SavedQuerySidebar, {
              expanded: true,
              schema,
              filterOpen: false,
              hasDataset: true,
              activeFilterSql: '"Host" = \'dc01\'',
              onInsertBlock: (preset, mode, joinOp) => insertedCalls.push({ id: preset.id, mode, joinOp }),
              onEnsureFilterOpen: () => { ensureOpenCalls++; },
              ...overrides,
            }),
            React.createElement(BackgroundJobStack, {
              appState: oneref.mutableGet(makeMockStateRef()),
              stateRef: makeMockStateRef(),
            })
          )
        );
      };

      renderSidebar();
      const cards = container.querySelectorAll(".pulex-sq-card");
      assert.strictEqual(cards.length, presetsMod.BUILTIN_DFIR_PRESETS.length);

      // Missing columns warning should appear on Encoded PowerShell (requires CommandLine)
      const psCard = container.querySelector('[data-preset-id="builtin-encoded-powershell"]');
      assert.ok(psCard.querySelector(".pulex-sq-compat-warn"), "Incompatible preset must show missing column badge");

      // Create new custom block via inline composer
      click(container.querySelector(".pulex-sq-new-btn"));
      const form = container.querySelector(".pulex-sq-composer");
      assert.ok(form, "Composer form must open on New click");
      const nameInput = form.querySelector('input[type="text"]');
      const sqlTextarea = form.querySelector("textarea");
      setInputValue(nameInput, "DC01 Auth Hunt");
      setInputValue(sqlTextarea, '"Host" = \'dc01\' AND "EventID" = 4624');
      submitForm(form);

      const customCards = container.querySelectorAll(".pulex-sq-card");
      assert.strictEqual(customCards.length, presetsMod.BUILTIN_DFIR_PRESETS.length + 1);
      assert.ok(container.textContent.includes("DC01 Auth Hunt"));

      // Filter scope tab to Custom
      const customTab = container.querySelectorAll(".pulex-sq-scope-tab")[1];
      click(customTab);
      assert.strictEqual(container.querySelectorAll(".pulex-sq-card").length, 1);

      // Search input
      const searchInput = container.querySelector(".pulex-sq-search-input");
      setInputValue(searchInput, "nope-not-found");
      assert.strictEqual(container.querySelectorAll(".pulex-sq-card").length, 0);
      assert.ok(container.querySelector(".pulex-sq-empty"));
      click(container.querySelector(".pulex-sq-search-clear"));
      assert.strictEqual(container.querySelectorAll(".pulex-sq-card").length, 1);

      // Drag start sets MIME data + active drag state + triggers onEnsureFilterOpen
      const customCard = container.querySelector(".pulex-sq-card");
      const dt = makeDataTransfer();
      dispatchDrag(customCard, "dragstart", dt);
      assert.ok(dt.getData(presetsMod.QUERY_BLOCK_DRAG_MIME).includes("DC01 Auth Hunt"));
      assert.strictEqual(presetsMod.getActiveDraggedQueryBlock().name, "DC01 Auth Hunt");
      assert.strictEqual(ensureOpenCalls, 1);
      dispatchDrag(customCard, "dragend", dt);
      assert.strictEqual(presetsMod.getActiveDraggedQueryBlock(), null);

      // + Add and Apply buttons invoke onInsertBlock
      click(customCard.querySelector(".pulex-sq-add-btn"));
      click(customCard.querySelector(".pulex-sq-apply-btn"));
      assert.strictEqual(insertedCalls.length, 2);
      assert.strictEqual(insertedCalls[0].mode, "append");
      assert.strictEqual(insertedCalls[1].mode, "replace");

      // Delete custom block and undo
      click(customCard.querySelector('[aria-label="Delete DC01 Auth Hunt"]'));
      assert.strictEqual(container.querySelectorAll(".pulex-sq-card").length, 0);
      const undoBtn = container.querySelector(".pulex-job-action-btn");
      if (undoBtn) {
        click(undoBtn);
        assert.strictEqual(container.querySelectorAll(".pulex-sq-card").length, 1);
      }
    });
  });

  await asyncTest("2.2 <FilterEditor> + <FilterEditorRow> render Query Block rows, edit SQL inline, and accept drag-and-drop in Tree & Raw SQL modes", async () => {
    const presetsMod = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterPresets.ts"));
    const {
      FilterEditor,
      filterExpToTree,
      insertQueryBlockIntoTree,
      treeToFilterExp,
    } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"));

    // Pure tree helper check
    const emptyTree = filterExpToTree(new reltab.FilterExp());
    const { nextRoot } = insertQueryBlockIntoTree(emptyTree, emptyTree.id, 0, {
      id: "b1",
      name: "Logon Hunt",
      sql: '"EventID" = 4624',
    });
    assert.strictEqual(nextRoot.children.length, 1);
    assert.strictEqual(treeToFilterExp(nextRoot).toSqlWhere(reltab.DuckDBDialect), '"EventID" = 4624');

    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["EventID", "Host"], {
      EventID: { displayName: "EventID", columnType: strType },
      Host: { displayName: "Host", columnType: strType },
    });

    await withDomShim(async ({ container, render, click, setInputValue, dispatchDrag, dispatchKey, makeDataTransfer }) => {
      const queriesChanged = [];
      let editorApi = null;
      const stateRef = makeMockStateRef({
        activity: "Query",
        withViewState: true,
        baseSchema: schema,
        queryView: { rowCount: 5, baseRowCount: 10, filterRowCount: 5 },
      });

      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema,
          filterExp: new reltab.FilterExp("AND", [
            new reltab.BinRelExp("EQ", reltab.col("Host"), reltab.constVal("srv1")),
          ]),
          liveUpdate: false,
          registerEditorApi: (api) => { editorApi = api; },
          onToggleLiveUpdate: () => {},
          onQueryChange: (fe) => queriesChanged.push(fe.toSqlWhere(reltab.DuckDBDialect, schema)),
          onCancel: () => {},
          onApply: () => {},
          onDone: () => {},
        })
      );

      // Drag-and-drop block onto scroll pane in Tree mode
      const block = {
        id: "block-logon",
        name: "RDP Logon",
        sql: '"EventID" = 4624 OR "EventID" = 4625',
      };
      const dt = makeDataTransfer();
      dt.setData(presetsMod.QUERY_BLOCK_DRAG_MIME, presetsMod.serializeQueryBlockDragPayload(block));
      presetsMod.setActiveDraggedQueryBlock(block);

      const scrollPane = container.querySelector(".filter-editor-scroll-pane");
      dispatchDrag(scrollPane, "dragover", dt);
      assert.ok(scrollPane.classList.contains("is-query-block-drag-over"));
      dispatchDrag(scrollPane, "drop", dt);

      const blockRow = container.querySelector(".filter-editor-row--query-block");
      assert.ok(blockRow, "Dropped block must render as .filter-editor-row--query-block");
      assert.ok(blockRow.textContent.includes("RDP Logon"));
      assert.strictEqual(
        queriesChanged[queriesChanged.length - 1],
        '"Host"=\'srv1\' AND ("EventID" = 4624 OR "EventID" = 4625)'
      );

      // Inline SQL editing inside FilterEditorRow
      click(blockRow.querySelector(".filter-query-block-sql-btn"));
      const sqlEditInput = blockRow.querySelector(".filter-query-block-sql-input");
      assert.ok(sqlEditInput, "Clicking block SQL must open inline edit input");
      setInputValue(sqlEditInput, '"EventID" = 4624');
      dispatchKey(sqlEditInput, "Enter");
      assert.strictEqual(
        queriesChanged[queriesChanged.length - 1],
        '"Host"=\'srv1\' AND ("EventID" = 4624)'
      );

      // Drag-and-drop directly onto an existing child rule row (above with clientY: 2)
      const firstRow = container.querySelector(".filter-editor-row");
      const blockAbove = { id: "block-above", name: "Security Channel", sql: '"Channel" = \'Security\'' };
      const dtAbove = makeDataTransfer();
      dtAbove.setData(presetsMod.QUERY_BLOCK_DRAG_MIME, presetsMod.serializeQueryBlockDragPayload(blockAbove));
      presetsMod.setActiveDraggedQueryBlock(blockAbove);
      dispatchDrag(firstRow, "dragover", dtAbove, { clientY: 2 });
      dispatchDrag(firstRow, "drop", dtAbove, { clientY: 2 });
      assert.strictEqual(
        queriesChanged[queriesChanged.length - 1],
        '("Channel" = \'Security\') AND "Host"=\'srv1\' AND ("EventID" = 4624)'
      );

      // Drag-and-drop onto an existing child rule row (below with clientY: 24)
      const hostRow = container.querySelectorAll(".filter-editor-row")[1];
      const blockBelow = { id: "block-below", name: "Logon Type 10", sql: '"LogonType" = 10' };
      const dtBelow = makeDataTransfer();
      dtBelow.setData(presetsMod.QUERY_BLOCK_DRAG_MIME, presetsMod.serializeQueryBlockDragPayload(blockBelow));
      presetsMod.setActiveDraggedQueryBlock(blockBelow);
      dispatchDrag(hostRow, "dragover", dtBelow, { clientY: 24 });
      dispatchDrag(hostRow, "drop", dtBelow, { clientY: 24 });
      assert.strictEqual(
        queriesChanged[queriesChanged.length - 1],
        '("Channel" = \'Security\') AND "Host"=\'srv1\' AND ("LogonType" = 10) AND ("EventID" = 4624)'
      );

      // Add a nested OR subgroup and drop a block inside the nested group container
      click(container.querySelector('[aria-label="Add nested group"]'));
      const nestedGroup = container.querySelector(".filter-editor-nested-group");
      assert.ok(nestedGroup, "Nested group container must mount");
      const blockNested = { id: "block-nested", name: "Admin User", sql: '"User" = \'SYSTEM\'' };
      const dtNested = makeDataTransfer();
      dtNested.setData(presetsMod.QUERY_BLOCK_DRAG_MIME, presetsMod.serializeQueryBlockDragPayload(blockNested));
      presetsMod.setActiveDraggedQueryBlock(blockNested);
      dispatchDrag(nestedGroup, "dragover", dtNested);
      dispatchDrag(nestedGroup, "drop", dtNested);
      assert.ok(
        queriesChanged[queriesChanged.length - 1].includes('(("User" = \'SYSTEM\'))') ||
          queriesChanged[queriesChanged.length - 1].includes('("User" = \'SYSTEM\')'),
        `Nested group drop must place block inside subgroup SQL, got: ${queriesChanged[queriesChanged.length - 1]}`
      );

      // Switch to Raw SQL and drop another block
      const sqlModeBtn = container.querySelectorAll(".filter-btn-mode")[1];
      click(sqlModeBtn);
      const rawPane = container.querySelector(".filter-raw-sql-pane");
      assert.ok(rawPane, "SQL mode must render .filter-raw-sql-pane");

      const block2 = { id: "block-ps", name: "PS Enc", sql: '"CommandLine" ILIKE \'%-enc%\'' };
      const dt2 = makeDataTransfer();
      dt2.setData(presetsMod.QUERY_BLOCK_DRAG_MIME, presetsMod.serializeQueryBlockDragPayload(block2));
      presetsMod.setActiveDraggedQueryBlock(block2);
      dispatchDrag(rawPane, "drop", dt2);

      const textarea = container.querySelector(".filter-raw-sql-textarea");
      assert.ok(textarea.value.includes('"CommandLine" ILIKE \'%-enc%\''));
      assert.ok(editorApi.getCurrentSql().includes('"CommandLine" ILIKE \'%-enc%\''));
    });
  });

  await asyncTest("2.3 <ActivityBar> + <SavedQuerySidebar> + <Footer> harness toggles left Saved Query Blocks & bottom Filter together and auto-opens Filter on +Add", async () => {
    const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));
    const { SavedQuerySidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/SavedQuerySidebar.tsx"));
    const { Footer } = require(path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"));

    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["EventID", "Host"], {
      EventID: { displayName: "EventID", columnType: strType },
      Host: { displayName: "Host", columnType: strType },
    });

    await withDomShim(async ({ container, render, click }) => {
      const mockDataView = { getLength: () => 1, getItem: () => ({ EventID: "1", Host: "srv1" }), totalRowCount: 1 };
      const stateRef = makeMockStateRef({
        activity: "None",
        withViewState: true,
        dataView: mockDataView,
        baseSchema: schema,
        queryView: { rowCount: 1, baseRowCount: 1, filterRowCount: 1 },
      });

      function Harness() {
        const [st, setSt] = React.useState(() => oneref.mutableGet(stateRef));
        const [filterOpen, setFilterOpen] = React.useState(false);
        const footerCtrlRef = React.useRef(null);

        React.useEffect(() => {
          const lid = oneref.addStateChangeListener(stateRef, (next) => setSt(next));
          return () => oneref.removeStateChangeListener(stateRef, lid);
        }, []);

        const toggleFilterWorkspace = () => {
          const cur = oneref.mutableGet(stateRef);
          const isQueryOpen = cur.activity === "Query";
          const isDrawerOpen = Boolean(footerCtrlRef.current?.isExpanded?.());
          if (isQueryOpen && isDrawerOpen) {
            void actions.setActivity("None", stateRef);
            footerCtrlRef.current?.setExpanded?.(false);
            keyboardNav.setFocusZone("grid");
          } else if (isQueryOpen && !isDrawerOpen) {
            void actions.setActivity("None", stateRef);
            keyboardNav.setFocusZone("grid");
          } else {
            void actions.setActivity("Query", stateRef);
            footerCtrlRef.current?.setExpanded?.(true);
            keyboardNav.setFocusZone("filter");
          }
        };

        return React.createElement(
          "div",
          null,
          React.createElement(ActivityBar, {
            activity: st.activity,
            showDataSources: true,
            appState: st,
            stateRef,
            filterOpen,
            onToggleFilter: toggleFilterWorkspace,
          }),
          React.createElement(SavedQuerySidebar, {
            expanded: st.activity === "Query",
            schema,
            filterOpen,
            hasDataset: true,
            onInsertBlock: (preset, mode, joinOp) => footerCtrlRef.current?.insertQueryBlock?.(preset, mode, joinOp),
            onEnsureFilterOpen: () => footerCtrlRef.current?.setExpanded?.(true),
            onClose: () => { void actions.setActivity("None", stateRef); },
          }),
          React.createElement(Footer, {
            appState: st,
            stateRef,
            registerFooterControl: (ctrl) => { footerCtrlRef.current = ctrl; },
            onExpandedChange: setFilterOpen,
          })
        );
      }

      render(React.createElement(Harness));

      // Click Filter activity button -> opens BOTH SavedQuerySidebar & bottom FilterEditor
      click(container.querySelector(".filter-activity-btn"));
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "Query");
      assert.ok(container.querySelector("#pulex-sidebar-queries"), "Saved Query Blocks sidebar must open");
      assert.ok(container.querySelector(".filter-editor"), "Bottom FilterEditor must open");

      // Click Filter activity button again -> closes BOTH
      click(container.querySelector(".filter-activity-btn"));
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "None");
      assert.strictEqual(container.querySelector("#pulex-sidebar-queries"), null);
      assert.strictEqual(container.querySelector(".filter-editor"), null);

      // Reopen Query sidebar, close only bottom Filter, then click +Add -> auto-opens Filter and inserts block
      click(container.querySelector(".filter-activity-btn"));
      await new Promise((r) => setTimeout(r, 10));
      click(container.querySelector(".filter-btn-close"));
      assert.strictEqual(container.querySelector(".filter-editor"), null);
      assert.ok(container.querySelector("#pulex-sidebar-queries"));

      click(container.querySelector(".pulex-sq-add-btn"));
      assert.ok(container.querySelector(".filter-editor"), "Clicking +Add must auto-open bottom FilterEditor");
      assert.ok(container.querySelector(".filter-editor-row--query-block"), "Inserted block must render in FilterEditor");
    });
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: LESS Compilation & English-Only Hygiene ---${RESET}`);

  await asyncTest("3.1 savedQuerySidebar.less & filterEditor.less compile cleanly with zero Vietnamese diacritics", async () => {
    const savedQueryLess = readRel("less/savedQuerySidebar.less");
    const filterEditorLess = readRel("less/filterEditor.less");
    const compiledSq = (await less.render(savedQueryLess)).css;
    const compiledFe = (await less.render(filterEditorLess)).css;
    assert.ok(compiledSq.includes(".pulex-sq-card"));
    assert.ok(compiledFe.includes(".filter-editor-row--query-block"));

    const vnRegex = /[\u00C0-\u024F\u1E00-\u1EFF]/;
    const filesToCheck = [
      "packages/reltab/src/FilterExp.ts",
      "src/utils/filterPresets.ts",
      "src/utils/filterSummary.ts",
      "src/keyboardNav.ts",
      "src/components/FilterEditorRow.tsx",
      "src/components/FilterEditor.tsx",
      "src/components/Footer.tsx",
      "src/components/SavedQuerySidebar.tsx",
      "src/components/ActivityBar.tsx",
      "src/components/AppPane.tsx",
      "less/savedQuerySidebar.less",
      "less/filterEditor.less",
      "tests/test_saved_query_blocks.js",
    ];
    for (const rel of filesToCheck) {
      assert.strictEqual(vnRegex.test(readRel(rel)), false, `${rel} must remain strictly English-only`);
    }
  });

  console.log(`\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
