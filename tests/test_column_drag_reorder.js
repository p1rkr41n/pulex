/**
 * test_column_drag_reorder.js
 *
 * Regression & Verification Suite for ColumnSelector Pointer/Mouse Drag Reordering:
 * 1. computeReorderTargetIndex unit tests (up/down/before/after/bounds/no-ops)
 * 2. WebView2-safe mouse drag via .col-drag-grip (Live mode up/down & clamping)
 * 3. Visual drag classes (.is-reordering, .is-dragging, .is-drag-over-before/after, .col-drag-ghost)
 * 4. Staged mode drag reorder, Revert, and Apply
 * 5. .col-colName text drag threshold (>= 5px) vs short click onColumnClick
 * 6. Escape key mid-drag cancellation (does not dirty Staged mode or change order)
 * 7. Hidden columns, All columns row, and Alphabetical sort mode do not expose drag handles
 * 8. Compiled less/columnSelector.less gate (styles, cursors, reduced motion, flat badges, zero blue rings)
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
for (const ext of [".css", ".less", ".scss"]) {
  require.extensions[ext] = () => {};
}

const React = require("react");
const ReactDOMClient = require("react-dom/client");
require("@blueprintjs/core");
const less = require("less");
const reltab = require("reltab");
const oneref = require("oneref");

let passedCount = 0;
let failedCount = 0;

function test(name, fn) {
  try {
    fn();
    passedCount++;
    console.log(`  \x1b[32m✔ [PASS]\x1b[0m ${name}`);
  } catch (err) {
    failedCount++;
    console.error(`  \x1b[31m✖ [FAIL]\x1b[0m ${name}`);
    console.error("   ", err && err.stack ? err.stack : err);
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    passedCount++;
    console.log(`  \x1b[32m✔ [PASS]\x1b[0m ${name}`);
  } catch (err) {
    failedCount++;
    console.error(`  \x1b[31m✖ [FAIL]\x1b[0m ${name}`);
    console.error("   ", err && err.stack ? err.stack : err);
  }
}

function createDomShim() {
  function splitSelectorParts(sel) {
    const parts = [];
    let cur = "";
    let bracketDepth = 0;
    let quote = null;
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i];
      if (quote) {
        cur += ch;
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === "[") {
        bracketDepth++;
        cur += ch;
      } else if (ch === "]" && bracketDepth > 0) {
        bracketDepth--;
        cur += ch;
      } else if (/\s/.test(ch) && bracketDepth === 0) {
        if (cur) {
          parts.push(cur);
          cur = "";
        }
      } else {
        cur += ch;
      }
    }
    if (cur) parts.push(cur);
    return parts;
  }

  function matchesSimple(el, part) {
    if (!el || el.nodeType !== 1) return false;
    let remaining = part;
    const tagMatch = remaining.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
      remaining = remaining.slice(tagMatch[1].length);
    }
    const idMatch = remaining.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch) {
      if (el.id !== idMatch[1]) return false;
      remaining = remaining.replace(idMatch[0], "");
    }
    const attrMatches = [...remaining.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    for (const m of attrMatches) {
      const attrVal = el.getAttribute(m[1]);
      if (m[2] !== undefined) {
        if (attrVal !== m[2]) return false;
      } else if (attrVal == null) {
        return false;
      }
      remaining = remaining.replace(m[0], "");
    }
    const classMatches = [...remaining.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of classMatches) {
      if (!el.classList.contains(m[1])) return false;
    }
    return true;
  }

  function matchesSelector(el, selector) {
    return selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .some((branch) => {
        const parts = splitSelectorParts(branch);
        if (parts.length === 0) return false;
        if (!matchesSimple(el, parts[parts.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !matchesSimple(cur, parts[i])) {
            cur = cur.parentElement;
          }
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      });
  }

  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromAttr(val) {
      this._set = new Set(String(val || "").split(/\s+/).filter(Boolean));
    }
    _syncToAttr() {
      this._el._attrs.class = Array.from(this._set).join(" ");
    }
    add(...tokens) {
      for (const t of tokens) if (t) this._set.add(t);
      this._syncToAttr();
    }
    remove(...tokens) {
      for (const t of tokens) this._set.delete(t);
      this._syncToAttr();
    }
    contains(token) {
      return this._set.has(token);
    }
    toggle(token, force) {
      if (force === true) this._set.add(token);
      else if (force === false) this._set.delete(token);
      else if (this._set.has(token)) this._set.delete(token);
      else this._set.add(token);
      this._syncToAttr();
      return this._set.has(token);
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = String(tagName || "DIV").toUpperCase();
      this.nodeName = this.tagName;
      this.namespaceURI = "http://www.w3.org/1999/xhtml";
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.parentElement = null;
      this.childNodes = [];
      this._attrs = {};
      this.style = {};
      this.classList = new FakeClassList(this);
      this._captureListeners = {};
      this._bubbleListeners = {};
      this._textContent = "";
      this.clientWidth = 420;
      this.clientHeight = 360;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.disabled = false;
      this.checked = false;
      this.value = "";
      this.type = "";
      this._rect = { top: 0, left: 0, right: 320, bottom: 28, width: 320, height: 28 };
      const el = this;
      this.dataset = new Proxy(
        {},
        {
          get(_t, prop) {
            const attrName = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
            return el._attrs[attrName];
          },
          set(_t, prop, val) {
            const attrName = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
            el._attrs[attrName] = String(val);
            return true;
          },
        }
      );
    }
    get id() {
      return this._attrs.id || "";
    }
    set id(v) {
      this._attrs.id = String(v);
    }
    get className() {
      return this._attrs.class || "";
    }
    set className(v) {
      this._attrs.class = String(v || "");
      this.classList._syncFromAttr(this._attrs.class);
    }
    get title() {
      return this._attrs.title || "";
    }
    set title(v) {
      this._attrs.title = String(v || "");
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._textContent;
      return this.childNodes.map((c) => c.textContent || "").join("");
    }
    set textContent(v) {
      this.childNodes = [];
      this._textContent = v == null ? "" : String(v);
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    getBoundingClientRect() {
      return this._rect;
    }
    scrollIntoView() {}
    setAttribute(name, value) {
      if (name === "class") {
        this.className = value;
        return;
      }
      this._attrs[name] = String(value);
      if (name === "value") this.value = String(value);
    }
    getAttribute(name) {
      if (name === "class") return this.className;
      return Object.prototype.hasOwnProperty.call(this._attrs, name)
        ? this._attrs[name]
        : null;
    }
    hasAttribute(name) {
      if (name === "class") return Boolean(this.className);
      return Object.prototype.hasOwnProperty.call(this._attrs, name);
    }
    removeAttribute(name) {
      delete this._attrs[name];
      if (name === "class") this.classList._syncFromAttr("");
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const sub of child.childNodes.slice()) {
          this.appendChild(sub);
        }
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, refChild) {
      if (!refChild) return this.appendChild(child);
      if (child.nodeType === 11) {
        for (const sub of child.childNodes.slice()) {
          this.insertBefore(sub, refChild);
        }
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(refChild);
      child.parentNode = this;
      child.parentElement = this;
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (matchesSelector(child, selector)) results.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return results;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    addEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts && opts.capture);
      const map = capture ? this._captureListeners : this._bubbleListeners;
      if (!map[type]) map[type] = [];
      map[type].push(fn);
    }
    removeEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts && opts.capture);
      const map = capture ? this._captureListeners : this._bubbleListeners;
      if (!map[type]) return;
      map[type] = map[type].filter((f) => f !== fn);
    }
    dispatchEvent(event) {
      event.target = this;
      const pathNodes = [];
      let cur = this;
      while (cur) {
        pathNodes.push(cur);
        cur = cur.parentElement;
      }
      for (let i = pathNodes.length - 1; i >= 0; i--) {
        if (event._stopped) break;
        const node = pathNodes[i];
        event.currentTarget = node;
        for (const fn of (node._captureListeners[event.type] || []).slice()) {
          fn.call(node, event);
          if (event._immediateStopped) break;
        }
      }
      if (!event._stopped && event.bubbles !== false) {
        for (let i = 0; i < pathNodes.length; i++) {
          if (event._stopped) break;
          const node = pathNodes[i];
          event.currentTarget = node;
          for (const fn of (node._bubbleListeners[event.type] || []).slice()) {
            fn.call(node, event);
            if (event._immediateStopped) break;
          }
        }
      }
      return !event.defaultPrevented;
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  class FakeTextNode {
    constructor(text, ownerDocument) {
      this.nodeType = 3;
      this.nodeValue = String(text || "");
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.parentElement = null;
    }
    get textContent() {
      return this.nodeValue;
    }
    set textContent(v) {
      this.nodeValue = String(v || "");
    }
  }

  class FakeDocumentFragment {
    constructor(ownerDocument) {
      this.nodeType = 11;
      this.ownerDocument = ownerDocument;
      this.childNodes = [];
    }
    appendChild(child) {
      this.childNodes.push(child);
      return child;
    }
  }

  const doc = {
    nodeType: 9,
    documentElement: null,
    head: null,
    body: null,
    activeElement: null,
    _listeners: {},
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(tag, doc);
    },
    createTextNode(text) {
      return new FakeTextNode(text, doc);
    },
    createDocumentFragment() {
      return new FakeDocumentFragment(doc);
    },
    createComment() {
      return { nodeType: 8, parentNode: null, remove() {} };
    },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    addEventListener(type, fn) {
      if (!doc._listeners[type]) doc._listeners[type] = [];
      doc._listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!doc._listeners[type]) return;
      doc._listeners[type] = doc._listeners[type].filter((f) => f !== fn);
    },
  };
  doc.documentElement = new FakeElement("html", doc);
  doc.head = new FakeElement("head", doc);
  doc.body = new FakeElement("body", doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;
  return { doc, FakeElement };
}

async function withDomShim(fn) {
  const keys = [
    "document",
    "window",
    "navigator",
    "localStorage",
    "getComputedStyle",
    "getSelection",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLIFrameElement",
    "SVGElement",
    "Element",
    "Node",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "CustomEvent",
    "ResizeObserver",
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

  const { doc, FakeElement } = createDomShim();
  const container = doc.createElement("div");
  container.clientWidth = 480;
  container.clientHeight = 520;
  doc.body.appendChild(container);

  const storageMap = new Map();
  globalThis.document = doc;
  globalThis.window = globalThis;
  globalThis.navigator = { userAgent: "node" };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
      clear: () => storageMap.clear(),
    },
  });
  globalThis.getComputedStyle = (el) => ({
    display: el?.style?.display || "block",
    visibility: el?.style?.visibility || "visible",
    opacity: el?.style?.opacity || "1",
  });
  globalThis.getSelection = () => ({
    rangeCount: 0,
    anchorNode: null,
    focusNode: null,
    removeAllRanges: () => {},
  });
  globalThis.HTMLElement = FakeElement;
  globalThis.HTMLButtonElement = FakeElement;
  globalThis.HTMLInputElement = FakeElement;
  globalThis.HTMLTextAreaElement = FakeElement;
  globalThis.HTMLSelectElement = FakeElement;
  globalThis.HTMLIFrameElement = class FakeHTMLIFrameElement extends FakeElement {};
  globalThis.SVGElement = FakeElement;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeElement;
  globalThis.Event = class Event {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = opts.bubbles !== false;
      this.cancelable = opts.cancelable !== false;
      this.defaultPrevented = false;
      this._stopped = false;
      this._immediateStopped = false;
      Object.assign(this, opts);
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
    stopPropagation() {
      this._stopped = true;
    }
    stopImmediatePropagation() {
      this._immediateStopped = true;
      this._stopped = true;
    }
  };
  globalThis.MouseEvent = class MouseEvent extends globalThis.Event {
    constructor(type, opts = {}) {
      super(type, opts);
      this.button = opts.button ?? 0;
      this.clientX = opts.clientX ?? 0;
      this.clientY = opts.clientY ?? 0;
      this.shiftKey = Boolean(opts.shiftKey);
      this.ctrlKey = Boolean(opts.ctrlKey);
      this.metaKey = Boolean(opts.metaKey);
    }
  };
  globalThis.KeyboardEvent = class KeyboardEvent extends globalThis.Event {
    constructor(type, opts = {}) {
      super(type, opts);
      this.key = opts.key || "";
      this.code = opts.code || opts.key || "";
      this.altKey = Boolean(opts.altKey);
      this.shiftKey = Boolean(opts.shiftKey);
      this.ctrlKey = Boolean(opts.ctrlKey);
      this.metaKey = Boolean(opts.metaKey);
    }
  };
  globalThis.CustomEvent = class CustomEvent extends globalThis.Event {
    constructor(type, opts = {}) {
      super(type, opts);
      this.detail = opts.detail;
    }
  };
  const winListeners = {};
  globalThis.addEventListener = (t, fn) => {
    if (!winListeners[t]) winListeners[t] = [];
    winListeners[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn) => {
    if (winListeners[t]) winListeners[t] = winListeners[t].filter((f) => f !== fn);
  };
  globalThis.dispatchEvent = (ev) => {
    for (const fn of [...(winListeners[ev.type] || [])]) {
      fn(ev);
    }
    return !ev.defaultPrevented;
  };
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Deliberately do not execute auto-scroll RAF ticks automatically during sync tests
  let rafId = 1;
  globalThis.requestAnimationFrame = () => rafId++;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  let root = null;
  const render = (element) => {
    if (!root) root = ReactDOMClient.createRoot(container);
    React.act(() => {
      root.render(element);
    });
  };
  const click = (el, opts = {}) => {
    assert.ok(el, "Expected element to exist before clicking");
    React.act(() => {
      el.dispatchEvent(new globalThis.MouseEvent("click", { bubbles: true, cancelable: true, ...opts }));
    });
  };
  const mouseDown = (el, opts = {}) => {
    assert.ok(el, "Expected element to exist before mousedown");
    React.act(() => {
      el.dispatchEvent(new globalThis.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...opts }));
    });
  };
  const winMouseMove = (opts = {}) => {
    React.act(() => {
      globalThis.dispatchEvent(new globalThis.MouseEvent("mousemove", { bubbles: true, cancelable: true, ...opts }));
    });
  };
  const winMouseUp = (opts = {}) => {
    React.act(() => {
      globalThis.dispatchEvent(new globalThis.MouseEvent("mouseup", { bubbles: true, cancelable: true, ...opts }));
    });
  };
  const winKeyDown = (key, opts = {}) => {
    React.act(() => {
      globalThis.dispatchEvent(new globalThis.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts }));
    });
  };

  try {
    return await fn({
      doc,
      container,
      render,
      click,
      mouseDown,
      winMouseMove,
      winMouseUp,
      winKeyDown,
    });
  } finally {
    if (root) {
      try {
        React.act(() => {
          root.unmount();
        });
      } catch {
        // Ignore unmount error on failed test
      }
    }
    for (const k of keys) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
  }
}

async function main() {
  console.log("\n======================================================================");
  console.log("   PULEX COLUMN SELECTOR DRAG-AND-DROP REORDER VERIFICATION SUITE");
  console.log("======================================================================\n");

  const {
    ColumnSelector,
    computeReorderTargetIndex,
  } = require(path.resolve(WORKSPACE_ROOT, "src/components/ColumnSelector.tsx"));
  const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));

  console.log("--- SECTION 1: Insertion Index Math ---");

  test("1.1 computeReorderTargetIndex resolves before/after insertion slots across upward, downward, and edge moves", () => {
    // Array length 4: [A(0), B(1), C(2), D(3)]
    // Dragging A(0) down
    assert.strictEqual(computeReorderTargetIndex(0, 0, "before", 4), 0);
    assert.strictEqual(computeReorderTargetIndex(0, 0, "after", 4), 0);
    assert.strictEqual(computeReorderTargetIndex(0, 1, "before", 4), 0); // already right before B
    assert.strictEqual(computeReorderTargetIndex(0, 1, "after", 4), 1);  // [B, A, C, D]
    assert.strictEqual(computeReorderTargetIndex(0, 2, "before", 4), 1); // [B, A, C, D]
    assert.strictEqual(computeReorderTargetIndex(0, 2, "after", 4), 2);  // [B, C, A, D]
    assert.strictEqual(computeReorderTargetIndex(0, 3, "after", 4), 3);  // [B, C, D, A]

    // Dragging D(3) up
    assert.strictEqual(computeReorderTargetIndex(3, 3, "after", 4), 3);
    assert.strictEqual(computeReorderTargetIndex(3, 3, "before", 4), 3);
    assert.strictEqual(computeReorderTargetIndex(3, 2, "after", 4), 3);  // already right after C
    assert.strictEqual(computeReorderTargetIndex(3, 2, "before", 4), 2); // [A, B, D, C]
    assert.strictEqual(computeReorderTargetIndex(3, 0, "before", 4), 0); // [D, A, B, C]
    assert.strictEqual(computeReorderTargetIndex(3, 0, "after", 4), 1);  // [A, D, B, C]

    // Out-of-bounds / singleton guards
    assert.strictEqual(computeReorderTargetIndex(0, 0, "after", 1), 0);
    assert.strictEqual(computeReorderTargetIndex(-1, 1, "after", 4), -1);
    assert.strictEqual(computeReorderTargetIndex(1, 5, "after", 4), 1);
  });

  console.log("\n--- SECTION 2: ColumnSelector Mouse/Pointer Drag Reordering (Live & Staged) ---");

  function setupHarness({ container, render, initialDisplay, onColumnClick }) {
    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(
      reltab.DuckDBDialect,
      ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber", "HiddenCol"],
      {
        ParentEntryNumber: { displayName: "ParentEntryNumber", columnType: strType },
        OSPath: { displayName: "OSPath", columnType: strType },
        InUse: { displayName: "InUse", columnType: strType },
        EntryNumber: { displayName: "EntryNumber", columnType: strType },
        HiddenCol: { displayName: "HiddenCol", columnType: strType },
      }
    );
    const initialVp = new ViewParams({ displayColumns: initialDisplay, sortKey: [] });
    const vs = new ViewState({
      baseSchema: schema,
      viewParams: initialVp,
      initialViewParams: initialVp,
    });
    const stateRef = oneref.mkRef(new AppState({ activity: "Pivot", viewState: vs }));

    const Harness = () => {
      const [appState, setAppState] = React.useState(() => oneref.mutableGet(stateRef));
      React.useEffect(() => {
        const listenerId = oneref.addStateChangeListener(stateRef, () => {
          setAppState(oneref.mutableGet(stateRef));
        });
        return () => oneref.removeStateChangeListener(stateRef, listenerId);
      }, []);
      return React.createElement(ColumnSelector, {
        schema,
        viewParams: appState.viewState.viewParams,
        stateRef,
        onColumnClick,
      });
    };

    const syncGeometry = () => {
      const body = container.querySelector(".column-selector-body");
      if (body) {
        body._rect = { top: 100, left: 0, right: 420, bottom: 420, width: 420, height: 320 };
      }
      const rows = container.querySelectorAll("tbody tr");
      rows.forEach((row, idx) => {
        row._rect = {
          top: 100 + idx * 28,
          left: 0,
          right: 420,
          bottom: 128 + idx * 28,
          width: 420,
          height: 28,
        };
      });
    };

    render(React.createElement(Harness));
    syncGeometry();

    const getRowIds = () =>
      container
        .querySelectorAll("tbody tr")
        .map((r) => (r.id || "").replace(/^col-row-/, ""));

    return { stateRef, syncGeometry, getRowIds };
  }

  await asyncTest("2.1 Dragging .col-drag-grip down and up reorders columns immediately in Live mode with WebView2-safe listeners", async () => {
    await withDomShim(async ({ container, render, mouseDown, winMouseMove, winMouseUp }) => {
      const clickedCols = [];
      const { stateRef, syncGeometry, getRowIds } = setupHarness({
        container,
        render,
        initialDisplay: ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber"],
        onColumnClick: (cid) => clickedCols.push(cid),
      });

      // Must NOT rely on HTML5 draggable="true" (which WebView2 native file drop blocks)
      const firstRow = container.querySelector("#col-row-ParentEntryNumber");
      assert.strictEqual(firstRow.hasAttribute("draggable"), false, "Rows must not use HTML5 draggable attribute");

      // Grabbing ParentEntryNumber (idx 0, top=100..128) and dragging to bottom half of InUse (idx 2, top=156..184 -> y=178)
      const grip0 = container.querySelector('[data-drag-handle="ParentEntryNumber"]');
      assert.ok(grip0, "Shown column must render drag grip handle");
      mouseDown(grip0, { clientX: 14, clientY: 114 });
      winMouseMove({ clientX: 14, clientY: 178 });

      const selBox = container.querySelector(".column-selector");
      assert.strictEqual(selBox.classList.contains("is-reordering"), true, ".column-selector must set .is-reordering during drag");
      assert.strictEqual(container.querySelector("#col-row-ParentEntryNumber").classList.contains("is-dragging"), true, "Source row must set .is-dragging");
      assert.strictEqual(container.querySelector("#col-row-InUse").classList.contains("is-drag-over-after"), true, "Target row must show bottom insertion line");
      const ghost = container.querySelector(".col-drag-ghost");
      assert.ok(ghost && ghost.textContent.includes("ParentEntryNumber"), "Floating drag ghost must show dragged column name");

      winMouseUp();
      syncGeometry();

      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["OSPath", "InUse", "ParentEntryNumber", "EntryNumber"]
      );
      assert.strictEqual(container.querySelector(".column-selector").classList.contains("is-reordering"), false);
      assert.strictEqual(container.querySelector(".col-drag-ghost"), null);
      assert.strictEqual(clickedCols.length, 0, "Dragging grip must not trigger onColumnClick");

      // Now drag EntryNumber (idx 3, top=184..212) UP to top half of OSPath (idx 0, top=100..128 -> y=104)
      const gripLast = container.querySelector('[data-drag-handle="EntryNumber"]');
      mouseDown(gripLast, { clientX: 14, clientY: 198 });
      winMouseMove({ clientX: 14, clientY: 104 });
      assert.strictEqual(container.querySelector("#col-row-OSPath").classList.contains("is-drag-over-before"), true, "Top half drop target must show top insertion line");
      winMouseUp();
      syncGeometry();

      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["EntryNumber", "OSPath", "InUse", "ParentEntryNumber"]
      );

      // Drag EntryNumber (idx 0) past bottom of shown list (past HiddenCol at idx 4, y=260) -> clamps to end of shown columns (idx 3)
      mouseDown(container.querySelector('[data-drag-handle="EntryNumber"]'), { clientX: 14, clientY: 114 });
      winMouseMove({ clientX: 14, clientY: 260 });
      assert.strictEqual(container.querySelector("#col-row-ParentEntryNumber").classList.contains("is-drag-over-after"), true, "Dragging below shown list must target after last shown row");
      winMouseUp();
      syncGeometry();

      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["OSPath", "InUse", "ParentEntryNumber", "EntryNumber"]
      );
      assert.deepStrictEqual(getRowIds(), ["OSPath", "InUse", "ParentEntryNumber", "EntryNumber", "HiddenCol"]);
    });
  });

  await asyncTest("2.2 Dragging in Staged mode previews order immediately, supports Revert, and commits on Apply", async () => {
    await withDomShim(async ({ container, render, click, mouseDown, winMouseMove, winMouseUp, winKeyDown }) => {
      const { stateRef, syncGeometry, getRowIds } = setupHarness({
        container,
        render,
        initialDisplay: ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber"],
      });

      const rtBtn = container.querySelector('button[aria-label="Realtime sync"]');
      click(rtBtn);
      assert.strictEqual(rtBtn.getAttribute("aria-pressed"), "false");

      // Drag ParentEntryNumber below OSPath (y=150 -> bottom half of OSPath at idx 1 [128..156])
      mouseDown(container.querySelector('[data-drag-handle="ParentEntryNumber"]'), { clientX: 14, clientY: 114 });
      winMouseMove({ clientX: 14, clientY: 150 });
      winMouseUp();
      syncGeometry();

      // ViewParams stays untouched in Staged mode while DOM row order updates and banner appears
      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber"]
      );
      assert.deepStrictEqual(getRowIds(), ["OSPath", "ParentEntryNumber", "InUse", "EntryNumber", "HiddenCol"]);
      assert.ok(container.querySelector(".col-staged-banner"), "Staged banner must appear after staged drag reorder");

      // Revert restores original staged order
      click(container.querySelector('button[aria-label="Revert staged column changes"]'));
      syncGeometry();
      assert.deepStrictEqual(getRowIds(), ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber", "HiddenCol"]);
      assert.strictEqual(container.querySelector(".col-staged-banner"), null);

      // Start a drag and cancel with Escape -> must not dirty Staged state or move rows
      mouseDown(container.querySelector('[data-drag-handle="ParentEntryNumber"]'), { clientX: 14, clientY: 114 });
      winMouseMove({ clientX: 14, clientY: 178 });
      assert.ok(container.querySelector(".col-drag-ghost"), "Drag ghost must be visible before Escape");
      winKeyDown("Escape");
      syncGeometry();
      assert.strictEqual(container.querySelector(".col-drag-ghost"), null, "Escape must clear drag ghost");
      assert.strictEqual(container.querySelector(".col-staged-banner"), null, "Escape cancel must not dirty Staged mode");
      assert.deepStrictEqual(getRowIds(), ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber", "HiddenCol"]);

      // Drag again and Apply commits to ViewParams
      mouseDown(container.querySelector('[data-drag-handle="InUse"]'), { clientX: 14, clientY: 170 });
      winMouseMove({ clientX: 14, clientY: 104 }); // before ParentEntryNumber
      winMouseUp();
      click(container.querySelector('button[aria-label="Apply staged column changes"]'));

      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["InUse", "ParentEntryNumber", "OSPath", "EntryNumber"]
      );
    });
  });

  await asyncTest("2.3 Column name cell supports >= 5px drag reorder while preserving short-click selection and omitting handles when Alphabetical/Hidden", async () => {
    await withDomShim(async ({ container, render, click, mouseDown, winMouseMove, winMouseUp }) => {
      const clickedCols = [];
      const { stateRef, syncGeometry } = setupHarness({
        container,
        render,
        initialDisplay: ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber"],
        onColumnClick: (cid) => clickedCols.push(cid),
      });

      // Hidden row and All columns row must NOT expose a drag handle
      assert.strictEqual(container.querySelector(".all-row [data-drag-handle]"), null, "All columns row must never have drag handle");
      assert.strictEqual(container.querySelector('#col-row-HiddenCol [data-drag-handle]'), null, "Hidden column row must not have drag handle");

      // Short click on column name text (< 5px movement) selects the column normally
      const textEl = container.querySelector('#col-row-OSPath .col-colName-text');
      const tdEl = container.querySelector('#col-row-OSPath td.col-colName');
      mouseDown(tdEl, { clientX: 50, clientY: 142 });
      winMouseMove({ clientX: 50, clientY: 144 });
      winMouseUp();
      click(textEl);
      assert.deepStrictEqual(clickedCols, ["OSPath"]);
      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["ParentEntryNumber", "OSPath", "InUse", "EntryNumber"]
      );

      // Vertical drag from .col-colName cell (>= 5px) reorders and suppresses click
      mouseDown(container.querySelector('#col-row-OSPath td.col-colName'), { clientX: 50, clientY: 142 });
      winMouseMove({ clientX: 50, clientY: 104 });
      winMouseUp();
      click(container.querySelector('#col-row-OSPath .col-colName-text'));
      syncGeometry();

      assert.deepStrictEqual(clickedCols, ["OSPath"], "Drag release click must be suppressed");
      assert.deepStrictEqual(
        oneref.mutableGet(stateRef).viewState.viewParams.displayColumns,
        ["OSPath", "ParentEntryNumber", "InUse", "EntryNumber"]
      );

      // Switching header to Alphabetical order disables row drag grips cleanly
      click(container.querySelector(".col-header-sort-btn"));
      assert.strictEqual(container.querySelectorAll("[data-drag-handle]").length, 0, "Alphabetical sort mode must hide drag handles");
    });
  });

  console.log("\n--- SECTION 3: Compiled LESS Contract & Accessibility Gate ---");

  await asyncTest("3.1 columnSelector.less compiles cleanly with grab/grabbing cursors, insertion indicators, reduced motion, flat badges & zero blue focus rings", async () => {
    const lessPath = path.resolve(WORKSPACE_ROOT, "less/columnSelector.less");
    const lessSrc = fs.readFileSync(lessPath, "utf8");
    const out = await less.render(lessSrc, { filename: lessPath });
    const css = out.css;

    assert.ok(css.includes(".column-selector.is-reordering"), "Must include .column-selector.is-reordering rule");
    assert.ok(css.includes("cursor: grabbing"), "Must apply cursor: grabbing while reordering");
    assert.ok(css.includes(".col-colName.is-reorderable"), "Must style .col-colName.is-reorderable with cursor: grab");
    assert.ok(css.includes(".col-drag-grip"), "Must include .col-drag-grip styling");
    assert.ok(css.includes("tr.is-dragging"), "Must style dragged row .is-dragging");
    assert.ok(css.includes("tr.is-drag-over-before"), "Must style top insertion indicator .is-drag-over-before");
    assert.ok(css.includes("tr.is-drag-over-after"), "Must style bottom insertion indicator .is-drag-over-after");
    assert.ok(css.includes(".col-drag-ghost"), "Must style .col-drag-ghost indicator");
    assert.match(css, /prefers-reduced-motion:\s*reduce[\s\S]*\.col-drag-grip[\s\S]*\.col-drag-ghost/i, "Must disable transitions on drag controls in reduced-motion");

    // Verify flat type badge remains preserved
    assert.match(css, /\.col-type-badge\s*\{[^}]*border\s*:\s*none[^}]*background-color\s*:\s*transparent/is);

    // Zero blue focus ring hex codes
    const forbiddenBlueRe = /#(?:0284c7|38bdf8|2b95d6|8ab4f8|1a73e8|137cbd)/i;
    assert.strictEqual(forbiddenBlueRe.test(lessSrc), false, "columnSelector.less must not contain legacy blue focus rings");

    // English-only gate on edited files
    const tsxSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/ColumnSelector.tsx"), "utf8");
    const vietnameseRe = /[\u00C0-\u00FF\u0102-\u01B0\u1EA0-\u1EF9]/;
    assert.strictEqual(vietnameseRe.test(lessSrc), false, "columnSelector.less must be strictly English-only");
    assert.strictEqual(vietnameseRe.test(tsxSrc), false, "ColumnSelector.tsx must be strictly English-only");
  });

  console.log("\n----------------------------------------------------------------------");
  console.log(`Column Drag Reorder Suite: ${passedCount} Passed, ${failedCount} Failed`);
  console.log("======================================================================\n");
  process.exit(failedCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Unhandled suite error:", err);
  process.exit(1);
});
