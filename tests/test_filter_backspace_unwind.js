/**
 * test_filter_backspace_unwind.js
 *
 * Regression suite for progressive 4-step Backspace unwinding, react-select
 * Operator upgrade, key-repeat protection, forward auto-advance, Escape
 * isolation, and post-delete focus restoration in FilterEditor / FilterEditorRow.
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
      this._value = "";
      this.selectedIndex = -1;
      this.selectionStart = 0;
      this.selectionEnd = 0;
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
      this._value = v == null ? "" : String(v);
    }
    get checked() {
      return Boolean(this._checked);
    }
    set checked(v) {
      this._checked = Boolean(v);
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
      if (k === "tabindex") this.tabIndex = Number(v);
      if (k === "disabled") this.disabled = v !== "false";
      if (k === "value") this._value = String(v);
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
      if (docRef) {
        docRef.activeElement = this;
        this.dispatchEvent({ type: "focus", bubbles: false });
      }
    }
    blur() {
      if (docRef && docRef.activeElement === this) {
        docRef.activeElement = docRef.body;
        this.dispatchEvent({ type: "blur", bubbles: false });
      }
    }
    select() {}
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 120, bottom: 28, width: 120, height: 28 };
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
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.startsWith(".") && cur.classList?.contains(sel.slice(1))) {
          return cur;
        }
        cur = cur.parentNode;
      }
      return null;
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
    "KeyboardEvent",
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
  globalThis.navigator = { userAgent: "node" };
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
  globalThis.KeyboardEvent = class KeyboardEvent extends globalThis.Event {};
  globalThis.addEventListener = (t, fn) => {
    if (!winListeners[t]) winListeners[t] = [];
    winListeners[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn) => {
    if (winListeners[t]) winListeners[t] = winListeners[t].filter((f) => f !== fn);
  };
  globalThis.dispatchEvent = (ev) => {
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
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
      async flushFrames() {
        await React.act(async () => {
          await new Promise((r) => setTimeout(r, 25));
        });
      },
      setInputValue(el, nextValue) {
        assert.ok(el, "Expected input element");
        React.act(() => {
          el.dispatchEvent({ type: "focusin", bubbles: true, cancelable: true, target: el });
          el._value = nextValue == null ? "" : String(nextValue);
          el.dispatchEvent({ type: "input", bubbles: true, cancelable: true, target: el });
          el.dispatchEvent({ type: "keyup", bubbles: true, cancelable: true, target: el });
        });
      },
      keyDown(el, key, opts = {}) {
        assert.ok(el, `Expected element for keyDown(${key})`);
        React.act(() => {
          el.dispatchEvent({
            type: "keydown",
            key,
            code: key,
            repeat: Boolean(opts.repeat),
            ctrlKey: Boolean(opts.ctrlKey),
            metaKey: Boolean(opts.metaKey),
            altKey: Boolean(opts.altKey),
            shiftKey: Boolean(opts.shiftKey),
            bubbles: true,
            cancelable: true,
            target: el,
          });
        });
      },
      mouseDown(el) {
        assert.ok(el, "Expected element for mouseDown");
        React.act(() => {
          el.dispatchEvent({ type: "mousedown", bubbles: true, cancelable: true, target: el });
        });
      },
      click(el) {
        assert.ok(el, "Expected clickable element");
        React.act(() => {
          el.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: el });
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

async function runTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX FILTER EDITOR BACKSPACE UNWIND & OPERATOR SELECT SUITE      ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  const { FilterEditor } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"));
  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

  const testSchema = new reltab.Schema(
    reltab.DuckDBDialect,
    ["OSPath", "EventID", "Channel"],
    {
      OSPath: { displayName: "OSPath", columnType: "VARCHAR" },
      EventID: { displayName: "EventID", columnType: "BIGINT" },
      Channel: { displayName: "Channel", columnType: "VARCHAR" },
    }
  );

  function buildEditorSetup(initialFE) {
    const vp = new ViewParams({ displayColumns: ["OSPath", "EventID", "Channel"], filterExp: initialFE });
    const vs = new ViewState({
      dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\Security.evtx" }, path: ["."] },
      baseSchema: testSchema,
      viewParams: vp,
      initialViewParams: vp,
    });
    const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
    const queryChanges = [];
    let cancelCalls = 0;

    const Wrapper = () => {
      const [fe, setFe] = React.useState(initialFE);
      return React.createElement(FilterEditor, {
        appState: oneref.mutableGet(stateRef),
        stateRef,
        schema: testSchema,
        filterExp: fe,
        liveUpdate: false,
        onToggleLiveUpdate: () => {},
        onQueryChange: (nextFE) => {
          queryChanges.push(nextFE);
          setFe(nextFE);
        },
        onCancel: () => {
          cancelCalls += 1;
        },
        onApply: () => {},
        onDone: () => {},
      });
    };

    return {
      Wrapper,
      queryChanges,
      getCancelCalls: () => cancelCalls,
    };
  }

  console.log(`${BOLD}${YELLOW}--- SECTION 1: 4-Step Progressive Backspace Unwinding ---${RESET}`);

  await asyncTest("1.1 Deleting 'z' preserves OSPath and ends with, then 3 Backspaces reset Op -> reset Field -> delete last block & focus +", async () => {
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("ENDS", reltab.col("OSPath"), reltab.constVal("z")),
    ]);
    const setup = buildEditorSetup(initialFE);

    await withDomShim(async ({ doc, container, render, setInputValue, keyDown, flushFrames }) => {
      render(React.createElement(setup.Wrapper));

      const getRow = () => container.querySelector(".filter-editor-row");
      const getColWrap = () => getRow()?.querySelector(".filter-row-col-select");
      const getOpWrap = () => getRow()?.querySelector(".filter-row-op-select");
      const getColInput = () => getRow()?.querySelector(".filter-col-search__input");
      const getOpInput = () => getRow()?.querySelector(".filter-op-search__input");
      const getValInput = () => getRow()?.querySelector(".filter-editor-value");

      assert.ok(getRow(), "Initial row should exist");
      assert.ok(getColWrap().textContent.includes("OSPath"), "Initial field should be OSPath");
      assert.ok(getOpWrap().textContent.includes("ends with"), "Initial operator should be ends with");
      assert.strictEqual(getValInput().value, "z", "Initial value should be z");

      // Step 1: Delete 'z' -> Field & Operator MUST stay intact
      getValInput().focus();
      setInputValue(getValInput(), "");
      assert.ok(getRow(), "Row must remain after deleting 'z'");
      assert.ok(getColWrap().textContent.includes("OSPath"), "Field OSPath must stay after deleting 'z'");
      assert.ok(getOpWrap().textContent.includes("ends with"), "Operator ends with must stay after deleting 'z'");
      assert.strictEqual(getValInput().value, "", "Value input must now be empty");
      const latestSqlAfterClear = setup.queryChanges[setup.queryChanges.length - 1].toSqlWhere(reltab.DuckDBDialect, testSchema);
      assert.strictEqual(latestSqlAfterClear, "", "Draft row must emit empty SQL while keeping Field and Operator UI");

      // Step 2: Backspace on empty Value -> Operator resets, Operator menu opens, focus moves to Operator
      keyDown(getValInput(), "Backspace");
      await flushFrames();
      assert.ok(getColWrap().textContent.includes("OSPath"), "Field OSPath must still remain on Step 2");
      assert.ok(getOpWrap().textContent.includes("Operator..."), "Operator must reset to placeholder");
      assert.ok(getOpWrap().querySelector(".filter-op-search__menu"), "Operator dropdown menu must auto-open");
      assert.strictEqual(doc.activeElement, getOpInput(), "Focus must move to Operator input");

      // Step 3: Backspace on empty Operator -> Field resets, Field menu opens, focus moves to Field
      keyDown(getOpInput(), "Backspace");
      await flushFrames();
      assert.ok(getColWrap().textContent.includes("Search column..."), "Field must reset to placeholder");
      assert.ok(getColWrap().querySelector(".filter-col-search__menu"), "Field dropdown menu must auto-open");
      assert.strictEqual(getOpInput().disabled, true, "Operator must become disabled when Field is empty");
      assert.strictEqual(doc.activeElement, getColInput(), "Focus must move to Field input");

      // Step 4: Backspace on empty Field -> Delete block and focus group '+' button
      keyDown(getColInput(), "Backspace");
      await flushFrames();
      assert.strictEqual(getRow(), null, "Rule block must be deleted on 4th Backspace");
      assert.ok(container.querySelector(".filter-group-empty-dropzone"), "Empty group dropzone should render");
      const addBtn = container.querySelector(".filter-btn-header-add");
      assert.strictEqual(doc.activeElement, addBtn, "Focus must move to group '+' Add condition button");
    });
  });

  await asyncTest("1.2 Deleting 2nd block via 4 Backspaces transfers focus to 1st block's active Value input", async () => {
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("EventID"), reltab.constVal(4688)),
      new reltab.BinRelExp("ENDS", reltab.col("OSPath"), reltab.constVal("z")),
    ]);
    const setup = buildEditorSetup(initialFE);

    await withDomShim(async ({ doc, container, render, click, setInputValue, keyDown, flushFrames }) => {
      render(React.createElement(setup.Wrapper));
      const getRows = () => container.querySelectorAll(".filter-editor-row");
      assert.strictEqual(getRows().length, 2);

      const row2 = getRows()[1];
      click(row2);
      await flushFrames();
      const row2Val = getRows()[1].querySelector(".filter-editor-value");
      row2Val.focus();
      setInputValue(row2Val, "");

      keyDown(row2.querySelector(".filter-editor-value"), "Backspace");
      await flushFrames();
      keyDown(getRows()[1].querySelector(".filter-op-search__input"), "Backspace");
      await flushFrames();
      keyDown(getRows()[1].querySelector(".filter-col-search__input"), "Backspace");
      await flushFrames();

      assert.strictEqual(getRows().length, 1, "Second block must be deleted");
      const row1NumInput = getRows()[0].querySelector(".filter-editor-value input") || getRows()[0].querySelector(".filter-editor-value");
      assert.strictEqual(doc.activeElement, row1NumInput, "Focus must move to previous block's active value input");
    });
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: Key-Repeat Guard, All Input Types, Forward Auto-Advance & Escape ---${RESET}`);

  await asyncTest("2.1 Key-repeat (e.repeat = true) does NOT step backwards across Value / Operator / Field", async () => {
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("ENDS", reltab.col("OSPath"), reltab.constVal("")),
    ]);
    const setup = buildEditorSetup(initialFE);

    await withDomShim(async ({ container, render, setInputValue, keyDown, flushFrames }) => {
      render(React.createElement(setup.Wrapper));
      // Build full valid state first, then clear value
      const setup2 = buildEditorSetup(
        new reltab.FilterExp("AND", [
          new reltab.BinRelExp("ENDS", reltab.col("OSPath"), reltab.constVal("z")),
        ])
      );
      render(React.createElement(setup2.Wrapper));

      const row = container.querySelector(".filter-editor-row");
      const valInput = row.querySelector(".filter-editor-value");
      valInput.focus();
      setInputValue(valInput, "");

      // Repeat Backspace must be ignored on Value
      keyDown(valInput, "Backspace", { repeat: true });
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("ends with"), "Repeat Backspace must NOT reset Operator");

      // Discrete Backspace steps to Operator
      keyDown(valInput, "Backspace", { repeat: false });
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("Operator..."));

      // Repeat Backspace must be ignored on Operator
      keyDown(row.querySelector(".filter-op-search__input"), "Backspace", { repeat: true });
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-col-select").textContent.includes("OSPath"), "Repeat Backspace must NOT reset Field");

      // Discrete Backspace steps to Field
      keyDown(row.querySelector(".filter-op-search__input"), "Backspace", { repeat: false });
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-col-select").textContent.includes("Search column..."));

      // Repeat Backspace must be ignored on Field
      keyDown(row.querySelector(".filter-col-search__input"), "Backspace", { repeat: true });
      await flushFrames();
      assert.ok(container.querySelector(".filter-editor-row"), "Repeat Backspace must NOT delete row");
    });
  });

  await asyncTest("2.2 NumericInput, MultiTagPillInput (IN), and Unary (ISNULL) unwind consistently", async () => {
    // NumericInput
    const numSetup = buildEditorSetup(
      new reltab.FilterExp("AND", [
        new reltab.BinRelExp("EQ", reltab.col("EventID"), reltab.constVal(5)),
      ])
    );
    await withDomShim(async ({ doc, container, render, setInputValue, keyDown, flushFrames }) => {
      render(React.createElement(numSetup.Wrapper));
      const row = container.querySelector(".filter-editor-row");
      const numEl = row.querySelector(".filter-editor-value input");
      assert.ok(numEl, "NumericInput inner input should render");
      setInputValue(numEl, "");
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("="), "NumericInput clearing must keep '='");
      keyDown(numEl, "Backspace");
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("Operator..."), "NumericInput Backspace on empty resets Operator");
      assert.strictEqual(doc.activeElement, row.querySelector(".filter-op-search__input"));
    });

    // MultiTagPillInput (IN)
    const inSetup = buildEditorSetup(
      new reltab.FilterExp("AND", [
        new reltab.BinRelExp("IN", reltab.col("Channel"), reltab.constVal(["Security"])),
      ])
    );
    await withDomShim(async ({ doc, container, render, keyDown, flushFrames }) => {
      render(React.createElement(inSetup.Wrapper));
      const row = container.querySelector(".filter-editor-row");
      const pillInput = row.querySelector(".filter-pill-inline-input");
      assert.strictEqual(row.querySelectorAll(".filter-pill-tag").length, 1);

      // 1st Backspace removes pill while preserving Channel + in...
      keyDown(pillInput, "Backspace");
      await flushFrames();
      assert.strictEqual(row.querySelectorAll(".filter-pill-tag").length, 0);
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("in..."), "Removing last pill must preserve 'in...'");

      // 2nd Backspace on empty pills resets & opens Operator
      keyDown(row.querySelector(".filter-pill-inline-input"), "Backspace");
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("Operator..."), "Backspace with 0 pills must reset Operator");
      assert.strictEqual(doc.activeElement, row.querySelector(".filter-op-search__input"));
    });

    // Unary (ISNULL)
    const unarySetup = buildEditorSetup(
      new reltab.FilterExp("AND", [
        new reltab.UnaryRelExp("ISNULL", reltab.col("OSPath")),
      ])
    );
    await withDomShim(async ({ container, render, keyDown, flushFrames }) => {
      render(React.createElement(unarySetup.Wrapper));
      const row = container.querySelector(".filter-editor-row");
      const opInput = row.querySelector(".filter-op-search__input");
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("is null"));
      keyDown(opInput, "Backspace");
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-op-select").textContent.includes("Operator..."));
      keyDown(row.querySelector(".filter-op-search__input"), "Backspace");
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-col-select").textContent.includes("Search column..."));
      keyDown(row.querySelector(".filter-col-search__input"), "Backspace");
      await flushFrames();
      assert.strictEqual(container.querySelector(".filter-editor-row"), null);
    });
  });

  await asyncTest("2.3 Forward auto-advance, search-text Backspace guard, and Escape isolation", async () => {
    const emptySetup = buildEditorSetup(new reltab.FilterExp());
    await withDomShim(async ({ doc, container, render, setInputValue, keyDown, mouseDown, click, flushFrames }) => {
      render(React.createElement(emptySetup.Wrapper));
      const row = container.querySelector(".filter-editor-row");
      const colInput = row.querySelector(".filter-col-search__input");

      // Open Field dropdown & select OSPath via ArrowDown + Enter
      colInput.focus();
      keyDown(colInput, "ArrowDown");
      const colMenuOptions = () => row.querySelectorAll(".filter-col-search__option");
      assert.ok(colMenuOptions().length > 0, "Field menu options must open");
      const osPathOpt = Array.from(colMenuOptions()).find((el) => el.textContent.includes("OSPath"));
      assert.ok(osPathOpt, "OSPath option should be present");
      mouseDown(osPathOpt);
      click(osPathOpt);
      await flushFrames();

      // Forward auto-advance: Operator should now be focused and open
      const opInput = row.querySelector(".filter-op-search__input");
      assert.ok(row.querySelector(".filter-op-search__menu"), "Selecting Field must auto-open Operator menu");
      assert.strictEqual(doc.activeElement, opInput, "Selecting Field must auto-focus Operator");

      // Typing search text into Operator and pressing Backspace must NOT step back to Field
      setInputValue(opInput, "en");
      keyDown(opInput, "Backspace");
      await flushFrames();
      assert.ok(row.querySelector(".filter-row-col-select").textContent.includes("OSPath"), "Backspace while search text exists must NOT reset Field");

      // Pressing Escape while Operator menu is open closes menu without cancelling FilterEditor
      setInputValue(opInput, "");
      keyDown(opInput, "Escape");
      await flushFrames();
      assert.strictEqual(row.querySelector(".filter-op-search__menu"), null, "Escape must close open Operator menu");
      assert.strictEqual(emptySetup.getCancelCalls(), 0, "Escape closing dropdown must NOT cancel FilterEditor");

      // Re-open Operator menu and choose 'ends with' -> auto-focuses Value input
      keyDown(opInput, "ArrowDown");
      const endsOpt = Array.from(row.querySelectorAll(".filter-op-search__option")).find((el) =>
        el.textContent.includes("ends with")
      );
      assert.ok(endsOpt, "ends with option should appear");
      mouseDown(endsOpt);
      click(endsOpt);
      await flushFrames();

      assert.strictEqual(doc.activeElement, row.querySelector(".filter-editor-value"), "Selecting binary Operator must auto-focus Value input");
    });
  });

  console.log(`\n${BOLD}Summary: ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
