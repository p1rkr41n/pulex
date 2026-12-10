/**
 * test_filter_clear_and_grid_sync.js
 *
 * Regression Suite for Filter Clear, Row Delete, Raw SQL Sync & Grid Quick-Filter State:
 * 1. Exact bug scenario: Drop invalid Saved Query Block -> Apply -> Query Error -> Clear All (liveUpdate=false)
 *    -> Grid quick-filter ("Filter for this value (=)") does NOT resurrect the cleared invalid block.
 * 2. Delete invalid row without Clear All (liveUpdate=false) -> Grid quick-filter (=, <>, time bracket)
 *    builds on active FilterEditor draft (without resurrecting deleted invalid block).
 * 3. Delete invalid row after queryError -> Apply fast-path does NOT skip clearing viewParams.filterExp.
 * 4. Duplicate grid quick-filter click deduplication in actions.appendFilterRuleWithOpToExp & addRuleFromGrid.
 * 5. Raw SQL mode Clear (with Undo re-apply) & Footer.setExpanded(true) draft preservation when already open.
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
      this.style = {
        setProperty: () => {},
        removeProperty: () => {},
      };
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
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get offsetParent() {
      return this.parentElement;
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
  doc.styleSheets = [];
  doc.createElement = (tag) => {
    const n = new FakeNode(tag);
    n.ownerDocument = doc;
    if (String(tag).toLowerCase() === "style") {
      const sheet = {
        cssRules: [],
        insertRule: (rule, idx = 0) => {
          sheet.cssRules.splice(idx, 0, { cssText: rule });
          return idx;
        },
        deleteRule: (idx = 0) => {
          sheet.cssRules.splice(idx, 1);
        },
      };
      n.sheet = sheet;
    }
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

  try {
    root = ReactDOMClient.createRoot(container);
    return await fn({
      doc,
      container,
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
      makeDataTransfer() {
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

function makeTabHarnessState(schema, initialFE = null, queryError = null) {
  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
  const tabManager = require(path.resolve(WORKSPACE_ROOT, "src/tabManager.ts"));

  const fe = initialFE || new reltab.FilterExp();
  const vp = new ViewParams({ filterExp: fe });
  const vs = new ViewState({
    dsPath: { sourceId: { resourceId: "output_1000.csv" }, path: ["."] },
    baseSchema: schema,
    dataView: { getLength: () => 13, getItem: () => ({ EntryNumber: 0, ParentEntryNumber: 5 }), totalRowCount: 13 },
    queryView: { rowCount: 13, baseRowCount: 13, filterRowCount: 13 },
    viewParams: vp,
    initialViewParams: vp,
    queryError,
    currentPage: 1,
    pageSize: 1000,
  });

  const tab = tabManager.createTabEntry({
    tabId: "tab-mft",
    dsPath: vs.dsPath,
    viewState: vs,
    uiState: { filterOpen: true, filterDraftSql: "" },
  });

  const st = tabManager.syncActiveTabToAppState(
    new AppState({
      initialized: true,
      activity: "Query",
      tabs: Immutable.List([tab]),
      activeTabId: "tab-mft",
    })
  );
  return oneref.mkRef(st);
}

function renderControlledFooter(render, stateRef, onCtrl) {
  const { Footer } = require(path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"));
  const { BackgroundJobStack } = require(path.resolve(WORKSPACE_ROOT, "src/components/BackgroundJobStack.tsx"));

  function Harness() {
    const [st, setSt] = React.useState(() => oneref.mutableGet(stateRef));
    React.useEffect(() => {
      const lid = oneref.addStateChangeListener(stateRef, (next) => setSt(next));
      return () => oneref.removeStateChangeListener(stateRef, lid);
    }, []);
    return React.createElement(
      "div",
      null,
      React.createElement(Footer, {
        key: st.activeTabId || "legacy",
        appState: st,
        stateRef,
        registerFooterControl: onCtrl,
      }),
      React.createElement(BackgroundJobStack, {
        appState: st,
        stateRef,
      })
    );
  }

  render(React.createElement(Harness));
}

async function main() {
  console.log(`\n${BOLD}${CYAN}=== Pulex Filter Clear & Grid Quick-Filter Sync Suite ===${RESET}`);

  const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
  const schema = new reltab.Schema(reltab.DuckDBDialect, ["EntryNumber", "ParentEntryNumber", "FileName"], {
    EntryNumber: { displayName: "EntryNumber", columnType: strType },
    ParentEntryNumber: { displayName: "ParentEntryNumber", columnType: strType },
    FileName: { displayName: "FileName", columnType: strType },
  });
  const invalidSql = '"EventID" = 10 AND "TargetImage" ILIKE \'%lsass%\'';
  const invalidPreset = {
    id: "builtin-lsass",
    name: "LSASS process access (Sysmon)",
    sql: invalidSql,
  };

  await asyncTest("1.1 Clear All commits empty filterExp & clears queryError so Grid quick-filter (=) does not resurrect invalid block", async () => {
    const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
    const presetsMod = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterPresets.ts"));
    const stateRef = makeTabHarnessState(schema);

    await withDomShim(async ({ container, render, click, dispatchDrag, makeDataTransfer }) => {
      let footerCtrl = null;
      renderControlledFooter(render, stateRef, (c) => { footerCtrl = c; });

      // Drop invalid LSASS block into Tree View and click Apply
      const dt = makeDataTransfer();
      dt.setData(presetsMod.QUERY_BLOCK_DRAG_MIME, presetsMod.serializeQueryBlockDragPayload(invalidPreset));
      presetsMod.setActiveDraggedQueryBlock(invalidPreset);
      dispatchDrag(container.querySelector(".filter-editor-scroll-pane"), "drop", dt);
      assert.ok(container.querySelector(".filter-editor-row--query-block"), "Invalid block row should render");

      click(container.querySelector(".filter-btn-apply"));
      assert.strictEqual(oneref.mutableGet(stateRef).viewState.viewParams.filterExp.opArgs.length, 1);

      // Simulate DuckDB query error arriving for the invalid column
      const tabManager = require(path.resolve(WORKSPACE_ROOT, "src/tabManager.ts"));
      React.act(() => {
        oneref.update(stateRef, (st) =>
          tabManager.applyTabViewStateUpdate(st, "tab-mft", (vs) =>
            vs.set("queryError", 'Column "EventID" was not found in this dataset.')
          )
        );
        window.dispatchEvent(
          new window.CustomEvent("toad-query-error", {
            detail: { message: 'Column "EventID" was not found in this dataset.' },
          })
        );
      });
      assert.ok(container.querySelector(".filter-editor-error-banner"), "FilterEditor error banner should show");

      // User clicks Clear All (.filter-btn-clear) with liveUpdate=false
      click(container.querySelector(".filter-btn-clear"));

      const afterClearSt = oneref.mutableGet(stateRef);
      assert.strictEqual(
        afterClearSt.viewState.viewParams.filterExp.opArgs.length,
        0,
        "Clear All must immediately clear committed viewParams.filterExp"
      );
      assert.strictEqual(container.querySelector(".filter-editor-row--query-block"), null, "Invalid block row must be gone");
      assert.strictEqual(container.querySelector(".filter-editor-error-banner"), null, "Query error banner must clear on Clear All");

      // Now right-click Grid cell ParentEntryNumber=5 -> "Filter for this value (=)"
      React.act(() => {
        footerCtrl.addRuleFromGrid("ParentEntryNumber", "EQ", 5);
      });

      const finalFE = oneref.mutableGet(stateRef).viewState.viewParams.filterExp;
      assert.strictEqual(finalFE.opArgs.length, 1, "Only ParentEntryNumber = 5 should exist after Clear All");
      assert.strictEqual(finalFE.toSqlWhere(reltab.DuckDBDialect, schema), '"ParentEntryNumber"=5');
      assert.strictEqual(container.querySelector(".filter-editor-row--query-block"), null, "Cleared invalid block must stay gone");
    });
  });

  await asyncTest("1.2 Deleting invalid block row manually (liveUpdate=false) + Grid quick-filter (=, <>, time) preserves draft & never resurrects deleted block", async () => {
    const invalidFE = new reltab.FilterExp("AND", [
      new reltab.RawSqlRelExp(invalidSql, invalidPreset.name, invalidPreset.id),
    ]);
    const stateRef = makeTabHarnessState(schema, invalidFE, 'Column "EventID" was not found in this dataset.');

    await withDomShim(async ({ container, render, click }) => {
      let footerCtrl = null;
      renderControlledFooter(render, stateRef, (c) => { footerCtrl = c; });

      assert.ok(container.querySelector(".filter-editor-row--query-block"));
      assert.ok(container.querySelector(".filter-editor-error-banner"));

      // Delete the invalid block row using the row delete X button (NOT Clear All)
      const deleteBtn = container.querySelector('.filter-editor-row--query-block .filter-btn-delete');
      click(deleteBtn);
      assert.strictEqual(container.querySelector(".filter-editor-row--query-block"), null);

      // Right-click Grid quick-filter (=) while Filter is open with empty draft
      React.act(() => {
        footerCtrl.addRuleFromGrid("ParentEntryNumber", "EQ", 5);
      });

      let fe = oneref.mutableGet(stateRef).viewState.viewParams.filterExp;
      assert.strictEqual(fe.opArgs.length, 1, "Deleted invalid block must NOT return on Grid Filter (=)");
      assert.strictEqual(fe.toSqlWhere(reltab.DuckDBDialect, schema), '"ParentEntryNumber"=5');

      // Also verify Exclude (<>) appends cleanly on top of active draft
      React.act(() => {
        footerCtrl.addRuleFromGrid("FileName", "NEQ", "$MFT");
      });
      fe = oneref.mutableGet(stateRef).viewState.viewParams.filterExp;
      assert.strictEqual(fe.opArgs.length, 2);
      assert.strictEqual(fe.toSqlWhere(reltab.DuckDBDialect, schema), '"ParentEntryNumber"=5 AND "FileName"<>\'$MFT\'');

      // Also verify Time Bracket appends cleanly
      React.act(() => {
        footerCtrl.addTimeBracketFromGrid("EntryNumber", "2024-01-01 00:00:00", "2024-01-01 00:10:00");
      });
      fe = oneref.mutableGet(stateRef).viewState.viewParams.filterExp;
      assert.strictEqual(fe.opArgs.length, 4);
    });
  });

  await asyncTest("1.3 Deleting invalid row after queryError + clicking Apply does not hit stale fast-path", async () => {
    const invalidFE = new reltab.FilterExp("AND", [
      new reltab.RawSqlRelExp(invalidSql, invalidPreset.name, invalidPreset.id),
    ]);
    const stateRef = makeTabHarnessState(schema, invalidFE, 'Column "EventID" was not found in this dataset.');

    await withDomShim(async ({ container, render, click }) => {
      renderControlledFooter(render, stateRef, () => {});
      click(container.querySelector('.filter-editor-row--query-block .filter-btn-delete'));
      click(container.querySelector(".filter-btn-apply"));

      const committedFE = oneref.mutableGet(stateRef).viewState.viewParams.filterExp;
      assert.strictEqual(
        committedFE.opArgs.length,
        0,
        "Apply after deleting invalid block row must commit empty FilterExp instead of skipping via fast-path"
      );
    });
  });

  test("1.4 actions.appendFilterRuleWithOpToExp deduplicates identical top-level AND rules", () => {
    const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
    const fe1 = actions.appendFilterRuleWithOpToExp(new reltab.FilterExp(), "ParentEntryNumber", "EQ", 5);
    assert.strictEqual(fe1.opArgs.length, 1);
    const fe2 = actions.appendFilterRuleWithOpToExp(fe1, "ParentEntryNumber", "EQ", 5);
    assert.strictEqual(fe2, fe1, "Duplicate EQ rule should return identical FilterExp without stacking");
    assert.strictEqual(fe2.opArgs.length, 1);

    const fe3 = actions.appendFilterRuleWithOpToExp(fe2, "ParentEntryNumber", "NEQ", 5);
    assert.strictEqual(fe3.opArgs.length, 2, "Different operator on same column/value must still append");

    const feNull1 = actions.appendFilterRuleWithOpToExp(fe3, "FileName", "EQ", null);
    assert.strictEqual(feNull1.opArgs.length, 3);
    const feNull2 = actions.appendFilterRuleWithOpToExp(feNull1, "FileName", "EQ", null);
    assert.strictEqual(feNull2, feNull1, "Duplicate ISNULL unary rule must deduplicate");
  });

  await asyncTest("1.5 Raw SQL Clear commits empty filterExp, Undo restores & re-applies, and setExpanded(true) preserves open draft", async () => {
    const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
    const rawFE = new reltab.FilterExp("AND", [new reltab.RawSqlRelExp('"EventID" = 999')]);
    const stateRef = makeTabHarnessState(schema, rawFE, 'Column "EventID" was not found');

    await withDomShim(async ({ container, render, click, setInputValue }) => {
      let footerCtrl = null;
      renderControlledFooter(render, stateRef, (c) => { footerCtrl = c; });

      // Switch to SQL mode & edit
      const sqlBtn = container.querySelectorAll(".filter-btn-mode")[1];
      click(sqlBtn);
      const textarea = container.querySelector(".filter-raw-sql-textarea");
      assert.ok(textarea, "Textarea should mount in SQL mode");
      setInputValue(textarea, '"EventID" = 404');

      // Calling setExpanded(true) while already open must NOT clobber draft SQL/activeFE
      React.act(() => {
        footerCtrl.setExpanded(true);
      });
      assert.strictEqual(container.querySelector(".filter-raw-sql-textarea").value, '"EventID" = 404');

      // Clear All in Raw SQL mode
      click(container.querySelector(".filter-btn-clear"));
      assert.strictEqual(container.querySelector(".filter-raw-sql-textarea").value, "");
      assert.strictEqual(oneref.mutableGet(stateRef).viewState.viewParams.filterExp.opArgs.length, 0);
      assert.strictEqual(oneref.mutableGet(stateRef).tabs.get(0).uiState.filterDraftSql, "");

      // Undo Clear restores Raw SQL and re-applies since clear committed over an active filter
      click(container.querySelector(".pulex-undo-clear-btn"));
      assert.strictEqual(container.querySelector(".filter-raw-sql-textarea").value, '"EventID" = 404');
      assert.strictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.filterExp.toSqlWhere(reltab.DuckDBDialect, schema),
        '"EventID" = 404'
      );

      // Clear again, then add Grid rule -> no resurrected SQL
      click(container.querySelector(".filter-btn-clear"));
      React.act(() => {
        footerCtrl.addRuleFromGrid("ParentEntryNumber", "EQ", 5);
      });
      assert.strictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.filterExp.toSqlWhere(reltab.DuckDBDialect, schema),
        '"ParentEntryNumber"=5'
      );
      void actions;
    });
  });

  // Strict English-only gate on edited files
  test("1.6 Modified filter/grid files remain strictly English-only", () => {
    const vnRegex = /[\u00C0-\u024F\u1E00-\u1EFF]/;
    const files = [
      "src/actions.ts",
      "src/components/FilterEditor.tsx",
      "src/components/Footer.tsx",
      "src/components/GridPane.tsx",
      "src/components/AppPane.tsx",
      "tests/test_filter_clear_and_grid_sync.js",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      assert.strictEqual(vnRegex.test(content), false, `${rel} must not contain non-English diacritics`);
    }
  });

  console.log(`\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
