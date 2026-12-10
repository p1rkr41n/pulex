/**
 * test_3state_sort_autofit.js
 *
 * Comprehensive Regression & Verification Suite for:
 * 1. Shared 3-state sort cycle (= unsorted -> asc -> desc -> = unsorted) in ViewParams
 * 2. Initial column width autofit (including 0-row schema & header + sort button width, capped at 360px)
 *    and double-click autoFitGridColumn behavior
 * 3. Non-overlapping header sort button rendering, aria-sort, suffix-safe lookup & DataGrid click handling
 *    (normal single-column click vs Shift+Click multi-column vs clicking outside sort button)
 * 4. Multi-tab autofit isolation & user-resize preservation across sort updates
 * 5. ColumnSelector 3-state sort button in Staged Apply/Revert mode
 * 6. Compiled SCSS (slickgrid.scss) & LESS (columnSelector.less) layout & zero-blue-focus-ring contracts
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { pathToFileURL } = require("url");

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
const sass = require("sass");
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

/**
 * Minimal synchronous DOM shim supporting capture/bubble listeners, classList, dataset,
 * selectors (#id, .class, descendant .cls, attr=val), and React 18 act().
 */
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
      const joined = Array.from(this._set).join(" ");
      this._el._attrs.class = joined;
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
      this.clientWidth = 800;
      this.clientHeight = 600;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.disabled = false;
      this.checked = false;
      this.value = "";
      this.type = "";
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
    set innerHTML(v) {
      if (v === "") {
        this.childNodes = [];
        this._textContent = "";
      } else {
        this._innerHTMLRaw = String(v);
        this._textContent = String(v).replace(/<[^>]*>/g, "");
      }
    }
    get innerHTML() {
      return this._innerHTMLRaw || "";
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
        ? this.parentNode.childNodes[idx + 1]
        : null;
    }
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
      // Capture phase top-down
      for (let i = pathNodes.length - 1; i >= 0; i--) {
        if (event._stopped) break;
        const node = pathNodes[i];
        event.currentTarget = node;
        const list = (node._captureListeners[event.type] || []).slice();
        for (const fn of list) {
          fn.call(node, event);
          if (event._immediateStopped) break;
        }
      }
      // Bubble phase bottom-up
      if (!event._stopped && event.bubbles !== false) {
        for (let i = 0; i < pathNodes.length; i++) {
          if (event._stopped) break;
          const node = pathNodes[i];
          event.currentTarget = node;
          const list = (node._bubbleListeners[event.type] || []).slice();
          for (const fn of list) {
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
      if (String(tag).toLowerCase() === "canvas") {
        const c = new FakeElement("canvas", doc);
        c.getContext = () => null;
        return c;
      }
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
  container.clientWidth = 960;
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
  globalThis.dispatchEvent = () => true;
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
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

  try {
    return await fn({ doc, container, render, click });
  } finally {
    if (root) {
      try {
        React.act(() => {
          root.unmount();
        });
      } catch {
        // Preserve original test error if React render aborted mid-commit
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
  console.log("   PULEX 3-STATE SORT, HEADER LAYOUT & AUTOFIT VERIFICATION SUITE");
  console.log("======================================================================\n");

  const { ViewParams, computeNextSortKey } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
  const layout = require(path.resolve(WORKSPACE_ROOT, "src/components/grid/useGridColumnLayout.ts"));

  console.log("--- SECTION 1: ViewParams 3-State Sort Cycle ---");

  test("1.1 computeNextSortKey cycles = -> asc -> desc -> = in single-column and multi-column modes", () => {
    // Single-column mode (multi: false)
    let sk = [];
    sk = computeNextSortKey(sk, "colA", { multi: false });
    assert.deepStrictEqual(sk, [["colA", true]]);
    sk = computeNextSortKey(sk, "colA", { multi: false });
    assert.deepStrictEqual(sk, [["colA", false]]);
    sk = computeNextSortKey(sk, "colA", { multi: false });
    assert.deepStrictEqual(sk, []);

    // Single-column click on another column replaces prior sort
    sk = computeNextSortKey([["colA", false]], "colB", { multi: false });
    assert.deepStrictEqual(sk, [["colB", true]]);

    // Multi-column mode (multi: true) preserves other columns & priority order
    let multi = [];
    multi = computeNextSortKey(multi, "colA", { multi: true });
    multi = computeNextSortKey(multi, "colB", { multi: true });
    assert.deepStrictEqual(multi, [["colA", true], ["colB", true]]);

    multi = computeNextSortKey(multi, "colA", { multi: true });
    assert.deepStrictEqual(multi, [["colA", false], ["colB", true]]);

    multi = computeNextSortKey(multi, "colA", { multi: true });
    assert.deepStrictEqual(multi, [["colB", true]]);

    multi = computeNextSortKey(multi, "colB", { multi: true });
    assert.deepStrictEqual(multi, [["colB", false]]);

    multi = computeNextSortKey(multi, "colB", { multi: true });
    assert.deepStrictEqual(multi, []);
  });

  test("1.2 ViewParams.cycleSort returns updated immutable ViewParams instances", () => {
    const vp0 = new ViewParams();
    const vp1 = vp0.cycleSort("Model", false);
    const vp2 = vp1.cycleSort("Rec", true);
    const vp3 = vp2.cycleSort("Model", true);
    const vp4 = vp3.cycleSort("Model", true);

    assert.deepStrictEqual(vp0.sortKey, []);
    assert.deepStrictEqual(vp1.sortKey, [["Model", true]]);
    assert.deepStrictEqual(vp2.sortKey, [["Model", true], ["Rec", true]]);
    assert.deepStrictEqual(vp3.sortKey, [["Model", false], ["Rec", true]]);
    assert.deepStrictEqual(vp4.sortKey, [["Rec", true]]);
  });

  console.log("\n--- SECTION 2: Header Autofit Width & Sort Button Space ---");

  test("2.1 getInitialColWidthsMap sizes columns for header + sort button even when dataView has 0 rows", () => {
    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const intType = reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName;
    const longCol = "Extremely_Long_Column_Header_Name_".repeat(3);
    const schema = new reltab.Schema(
      reltab.DuckDBDialect,
      ["Dau_Vao_Credit_1M", "Dau_Ra_Credit_1M", "Model", "Rec", longCol],
      {
        Dau_Vao_Credit_1M: { displayName: "Dau_Vao_Credit_1M", columnType: intType },
        Dau_Ra_Credit_1M: { displayName: "Dau_Ra_Credit_1M", columnType: intType },
        Model: { displayName: "Model", columnType: strType },
        Rec: { displayName: "Rec", columnType: intType },
        [longCol]: { displayName: longCol, columnType: strType },
      }
    );

    const emptyDv = {
      schema,
      getLength: () => 0,
      getItem: () => null,
    };
    const widthsEmpty = layout.getInitialColWidthsMap(() => () => "", emptyDv);
    assert.ok(Object.keys(widthsEmpty).length >= 5, "Must populate colWidthsMap even with 0 rows");
    assert.ok(
      widthsEmpty.Dau_Vao_Credit_1M >= layout.measureHeaderStringWidth("Dau_Vao_Credit_1M", true),
      `Dau_Vao_Credit_1M width (${widthsEmpty.Dau_Vao_Credit_1M}) must include header + sort button`
    );
    assert.ok(
      widthsEmpty.Dau_Vao_Credit_1M > 140,
      `Dau_Vao_Credit_1M width (${widthsEmpty.Dau_Vao_Credit_1M}) must exceed SlickGrid's 80px default`
    );
    assert.strictEqual(
      widthsEmpty[longCol],
      layout.MAXCOLWIDTH,
      `Very long headers must cap at MAXCOLWIDTH (${layout.MAXCOLWIDTH})`
    );

    // Non-empty rows with short integers still honor header + sort button width
    const populatedDv = {
      schema,
      getLength: () => 2,
      getItem: (idx) => ({
        Dau_Vao_Credit_1M: idx + 12,
        Dau_Ra_Credit_1M: 20,
        Model: "gpt-6.1-sol",
        Rec: 1,
        [longCol]: "x",
      }),
    };
    const widthsPop = layout.getInitialColWidthsMap(() => (v) => String(v), populatedDv);
    assert.ok(widthsPop.Dau_Vao_Credit_1M >= widthsEmpty.Dau_Vao_Credit_1M);
    assert.ok(widthsPop.Model >= layout.measureStringWidth("gpt-6.1-sol"));
    assert.strictEqual(layout.measureHeaderStringWidth("Dau_Vao_Credit_1M", true) > layout.measureHeaderStringWidth("Dau_Vao_Credit_1M", false), true);
  });

  test("2.2 autoFitGridColumn accounts for header + sort button width when cells are short", () => {
    const intType = reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["Dau_Vao_Credit_1M"], {
      Dau_Vao_Credit_1M: { displayName: "Dau_Vao_Credit_1M", columnType: intType },
    });
    const dataView = {
      schema,
      getLength: () => 2,
      getItem: () => ({ Dau_Vao_Credit_1M: 12 }),
    };
    let setColsArg = null;
    const fakeGrid = {
      getData: () => dataView,
      getColumns: () => [
        { id: "Dau_Vao_Credit_1M", name: "Dau_Vao_Credit_1M", width: 80, sortable: true, resizable: true },
      ],
      getViewport: () => ({ top: 0, bottom: 1 }),
      setColumns: (cols) => {
        setColsArg = cols;
      },
      render: () => {},
      _gridState: { colWidthsMap: { Dau_Vao_Credit_1M: 80 }, userResizedCols: new Set() },
    };
    const fitted = layout.autoFitGridColumn(fakeGrid, "Dau_Vao_Credit_1M", { dataView });
    const expectedMin = layout.measureHeaderStringWidth("Dau_Vao_Credit_1M", true);
    assert.ok(fitted >= expectedMin, `autoFitGridColumn (${fitted}) must be >= header+btn (${expectedMin})`);
    assert.strictEqual(setColsArg[0].width, fitted);
    assert.ok(fakeGrid._gridState.userResizedCols.has("Dau_Vao_Credit_1M"));
  });

  console.log("\n--- SECTION 3: Header Sort Button DOM Sync & Suffix Safety ---");

  await asyncTest("3.1 syncHeaderSortButtonElement & resolveHeaderColumnDef prevent suffix collisions and keep = / ▲ / ▼ synced", async () => {
    await withDomShim(async ({ doc, container }) => {
      container.id = "testGridContainer";
      const cols = [
        { id: "_expand", name: "eye", sortable: false },
        { id: "_pivot", name: "Group", sortable: false },
        { id: "id", name: "id", sortable: true },
        { id: "user_id", name: "user_id", sortable: true },
      ];

      const hExpand = doc.createElement("div");
      hExpand.className = "slick-header-column slick-header-expand-col";
      hExpand.id = "sg123_expand";
      const stale = doc.createElement("button");
      stale.className = "toad-header-sort-btn";
      hExpand.appendChild(stale);

      const hPivot = doc.createElement("div");
      hPivot.className = "slick-header-column";
      hPivot.id = "sg123_pivot";

      const hId = doc.createElement("div");
      hId.className = "slick-header-column slick-header-sortable";
      hId.id = "sg123id";

      const hUserId = doc.createElement("div");
      hUserId.className = "slick-header-column slick-header-sortable";
      hUserId.id = "sg123user_id";

      container.appendChild(hExpand);
      container.appendChild(hPivot);
      container.appendChild(hId);
      container.appendChild(hUserId);

      // Longest suffix wins: sg123user_id resolves to "user_id", NOT "id"
      assert.strictEqual(layout.resolveHeaderColumnDef(hUserId, cols).id, "user_id");
      assert.strictEqual(layout.resolveHeaderColumnDef(hId, cols).id, "id");

      let currentSort = [{ columnId: "user_id", sortAsc: true }];
      const mockGrid = {
        getSortColumns: () => currentSort,
        getColumns: () => cols,
      };
      layout.updateHeaderSortButtons("testGridContainer", mockGrid);

      assert.strictEqual(hExpand.querySelector(".toad-header-sort-btn"), null, "_expand must not have sort button");
      assert.strictEqual(hPivot.querySelector(".toad-header-sort-btn"), null, "_pivot must not have sort button");

      const btnId = hId.querySelector(".toad-header-sort-btn");
      const btnUser = hUserId.querySelector(".toad-header-sort-btn");
      assert.ok(btnId && btnUser);
      assert.strictEqual(btnId.textContent, "=");
      assert.strictEqual(btnId.dataset.sortState, "none");
      assert.strictEqual(hId.getAttribute("aria-sort"), "none");
      assert.strictEqual(hId.classList.contains("slick-header-column-sorted"), false);

      assert.strictEqual(btnUser.textContent, "▲");
      assert.strictEqual(btnUser.dataset.sortState, "asc");
      assert.strictEqual(hUserId.getAttribute("aria-sort"), "ascending");
      assert.strictEqual(hUserId.classList.contains("slick-header-column-sorted"), true);

      currentSort = [{ columnId: "user_id", sortAsc: false }];
      layout.updateHeaderSortButtons("testGridContainer", mockGrid);
      assert.strictEqual(btnUser.textContent, "▼");
      assert.strictEqual(btnUser.dataset.sortState, "desc");
      assert.strictEqual(hUserId.getAttribute("aria-sort"), "descending");

      currentSort = [];
      layout.updateHeaderSortButtons("testGridContainer", mockGrid);
      assert.strictEqual(btnUser.textContent, "=");
      assert.strictEqual(btnUser.dataset.sortState, "none");
      assert.strictEqual(hUserId.classList.contains("slick-header-column-sorted"), false);
    });
  });

  console.log("\n--- SECTION 4: DataGrid 3-State Click Handling & Tab Autofit ---");

  await asyncTest("4.1 DataGrid header click uses 3-state single/Shift+Click sort and preserves tab autofit widths", async () => {
    const slickgridPath = require.resolve("slickgrid-es6");
    const prevSlickCache = require.cache[slickgridPath];

    function makeEventEmitter() {
      const subs = [];
      return {
        subscribe: (fn) => subs.push(fn),
        unsubscribe: (fn) => {
          const idx = subs.indexOf(fn);
          if (idx >= 0) subs.splice(idx, 1);
        },
        notify: (args) => subs.forEach((fn) => fn({}, args)),
      };
    }

    let lastMockGrid = null;
    class MockSlickGrid {
      constructor(selector, dataView, columns, options) {
        this._selector = selector;
        this._container = document.querySelector(selector);
        this._data = dataView;
        this._columns = columns || [];
        this._options = options;
        this._sortCols = [];
        this._renderedHeaders = false;
        this.onViewportChanged = makeEventEmitter();
        this.onHeaderRowCellRendered = makeEventEmitter();
        this.onHeaderCellRendered = makeEventEmitter();
        this.onSort = makeEventEmitter();
        this.onColumnsReordered = makeEventEmitter();
        this.onColumnsResized = makeEventEmitter();
        this.onClick = makeEventEmitter();
        this.onKeyDown = makeEventEmitter();
        this.onActiveCellChanged = makeEventEmitter();
        this.onContextMenu = makeEventEmitter();
        this.onScroll = makeEventEmitter();
        lastMockGrid = this;
      }
      init() {
        this._renderHeaders();
      }
      _renderHeaders() {
        if (!this._container) return;
        let headers = this._container.querySelector(".slick-header-columns");
        if (!headers) {
          headers = document.createElement("div");
          headers.className = "slick-header-columns";
          this._container.appendChild(headers);
        }
        headers.innerHTML = "";
        for (const col of this._columns) {
          const node = document.createElement("div");
          node.className = "ui-state-default slick-header-column" + (col.sortable ? " slick-header-sortable" : "");
          node.id = "sg_" + col.id;
          node._columnData = col;
          const labelSpan = document.createElement("span");
          labelSpan.className = "slick-column-name";
          labelSpan.textContent = col.name;
          node.appendChild(labelSpan);
          headers.appendChild(node);
          this.onHeaderCellRendered.notify({ node, column: col, grid: this });
        }
      }
      getCanvasNode() {
        if (!this._canvas) {
          this._canvas = document.createElement("div");
          this._canvas.className = "grid-canvas";
          this._container?.appendChild(this._canvas);
        }
        return this._canvas;
      }
      getActiveCellNode() {
        return null;
      }
      setOptions(opts) {
        this._options = opts;
      }
      setHeaderRowVisibility() {}
      getColumns() {
        return this._columns;
      }
      setColumns(cols) {
        this._columns = cols;
        this._renderHeaders();
      }
      getSortColumns() {
        return this._sortCols;
      }
      setSortColumns(sc) {
        this._sortCols = sc || [];
      }
      setData(dv) {
        this._data = dv;
      }
      getData() {
        return this._data;
      }
      getViewport() {
        return { top: 0, bottom: 20 };
      }
      invalidateAllRows() {}
      updateRowCount() {}
      resizeCanvas() {}
      render() {}
      getContainerNode() {
        return this._container;
      }
      registerPlugin() {}
      setSelectionModel() {}
      getActiveCell() {
        return null;
      }
      destroy() {}
    }

    class MockPlugin {
      init() {}
      destroy() {}
    }
    class MockCellSelectionModel extends MockPlugin {
      constructor() {
        super();
        this.onSelectedRangesChanged = makeEventEmitter();
      }
      getSelectedRanges() {
        return [];
      }
      setSelectedRanges() {}
    }
    class MockCellCopyManager extends MockPlugin {
      constructor() {
        super();
        this.onCopyCells = makeEventEmitter();
        this.onPasteCells = makeEventEmitter();
      }
    }

    require.cache[slickgridPath] = {
      id: slickgridPath,
      filename: slickgridPath,
      loaded: true,
      exports: {
        Slick: {
          Grid: MockSlickGrid,
        },
        Plugins: {
          CellRangeSelector: MockPlugin,
          CellSelectionModel: MockCellSelectionModel,
          CellCopyManager: MockCellCopyManager,
          AutoTooltips: MockPlugin,
        },
      },
    };

    const clipboardHelperPath = path.resolve(WORKSPACE_ROOT, "src/components/grid/useGridClipboard.ts");
    const expandHelperPath = path.resolve(WORKSPACE_ROOT, "src/components/grid/useGridCellExpand.ts");
    const dataGridPath = path.resolve(WORKSPACE_ROOT, "src/components/DataGrid.tsx");
    delete require.cache[clipboardHelperPath];
    delete require.cache[expandHelperPath];
    delete require.cache[dataGridPath];

    try {
      const { DataGrid } = require(dataGridPath);

      await withDomShim(async ({ doc, container, render, click }) => {
        const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
        const intType = reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName;

        const schemaA = new reltab.Schema(reltab.DuckDBDialect, ["msg", "host"], {
          msg: { displayName: "msg", columnType: strType },
          host: { displayName: "host", columnType: strType },
        });
        const dvA = { schema: schemaA, totalRowCount: 1, getLength: () => 1, getItem: () => ({ msg: "ok", host: "srv" }) };

        const schemaB = new reltab.Schema(reltab.DuckDBDialect, ["Dau_Vao_Credit_1M", "Model"], {
          Dau_Vao_Credit_1M: { displayName: "Dau_Vao_Credit_1M", columnType: intType },
          Model: { displayName: "Model", columnType: strType },
        });
        const dvB = {
          schema: schemaB,
          totalRowCount: 1,
          getLength: () => 1,
          getItem: () => ({ Dau_Vao_Credit_1M: 12, Model: "claude-sonnet-5-5" }),
        };

        let sortKeyHistory = [];
        let activeSortKey = [];
        const baseProps = {
          getColumnFormatter: () => (v) => (v == null ? "" : String(v)),
          getColumnCssClassName: () => null,
          showHiddenColumns: false,
          showLoadingModal: false,
          clipboard: { copyTextToClipboard: () => {} },
          openURL: () => {},
          embedded: false,
          onSetSortKey: (sk) => {
            activeSortKey = sk;
            sortKeyHistory.push(sk);
          },
        };

        const renderTabA = () =>
          render(
            React.createElement(DataGrid, {
              ...baseProps,
              activeTabId: "tab-a",
              dataView: dvA,
              displayColumns: ["msg", "host"],
              sortKey: activeSortKey,
            })
          );

        renderTabA();
        assert.ok(lastMockGrid, "MockSlickGrid should be instantiated");

        // Clicking header label outside sort button must NOT sort
        const msgLabel = container.querySelector('.slick-header-column[data-col-id="msg"] .slick-column-name');
        assert.ok(msgLabel);
        click(msgLabel);
        assert.strictEqual(sortKeyHistory.length, 0, "Clicking column name outside sort button must not trigger sort");

        // Normal click cycles: = -> ▲ -> ▼ -> =
        const getHeaderBtn = (cid) => container.querySelector(`.toad-header-sort-btn[data-col-id="${cid}"]`);
        assert.strictEqual(getHeaderBtn("msg").textContent, "=");
        assert.strictEqual(getHeaderBtn("host").textContent, "=");

        click(getHeaderBtn("msg"));
        assert.deepStrictEqual(activeSortKey, [["msg", true]]);
        assert.strictEqual(getHeaderBtn("msg").textContent, "▲");

        renderTabA();
        click(getHeaderBtn("msg"));
        assert.deepStrictEqual(activeSortKey, [["msg", false]]);
        assert.strictEqual(getHeaderBtn("msg").textContent, "▼");

        renderTabA();
        click(getHeaderBtn("msg"));
        assert.deepStrictEqual(activeSortKey, []);
        assert.strictEqual(getHeaderBtn("msg").textContent, "=");

        // Normal click sets single sort, then Shift+Click appends multi-sort
        renderTabA();
        click(getHeaderBtn("msg"));
        assert.deepStrictEqual(activeSortKey, [["msg", true]]);

        renderTabA();
        click(getHeaderBtn("host"), { shiftKey: true });
        assert.deepStrictEqual(activeSortKey, [["msg", true], ["host", true]]);
        assert.strictEqual(getHeaderBtn("msg").textContent, "▲");
        assert.strictEqual(getHeaderBtn("host").textContent, "▲");

        // Normal click on host clears msg (single-column sort takes over)
        renderTabA();
        click(getHeaderBtn("host"));
        assert.deepStrictEqual(activeSortKey, [["host", false]]);

        // Switching to Tab B computes autofit widths for Tab B's columns cleanly
        activeSortKey = [];
        render(
          React.createElement(DataGrid, {
            ...baseProps,
            activeTabId: "tab-b",
            dataView: dvB,
            displayColumns: ["Dau_Vao_Credit_1M", "Model"],
            sortKey: [],
          })
        );
        const tabBCols = lastMockGrid.getColumns();
        const creditCol = tabBCols.find((c) => c.id === "Dau_Vao_Credit_1M");
        const modelCol = tabBCols.find((c) => c.id === "Model");
        assert.ok(creditCol && typeof creditCol.width === "number");
        assert.ok(
          creditCol.width >= layout.measureHeaderStringWidth("Dau_Vao_Credit_1M", true),
          `Tab B Dau_Vao_Credit_1M width (${creditCol.width}) must autofit on tab switch`
        );
        assert.ok(
          modelCol.width >= layout.measureStringWidth("claude-sonnet-5-5"),
          `Tab B Model width (${modelCol.width}) must fit cell text`
        );
      });
    } finally {
      delete require.cache[dataGridPath];
      delete require.cache[clipboardHelperPath];
      delete require.cache[expandHelperPath];
      if (prevSlickCache) require.cache[slickgridPath] = prevSlickCache;
      else delete require.cache[slickgridPath];
    }
  });

  console.log("\n--- SECTION 5: ColumnSelector Staged Mode 3-State Sort ---");

  await asyncTest("5.1 ColumnSelector 3-state sort (= -> ↑ -> ↓ -> =) supports Staged defer, Revert, and Apply", async () => {
    const { ColumnSelector } = require(path.resolve(WORKSPACE_ROOT, "src/components/ColumnSelector.tsx"));

    await withDomShim(async ({ container, render, click }) => {
      const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
      const schema = new reltab.Schema(reltab.DuckDBDialect, ["Model", "Rec"], {
        Model: { displayName: "Model", columnType: strType },
        Rec: { displayName: "Rec", columnType: strType },
      });
      const initialVp = new ViewParams({ displayColumns: ["Model", "Rec"], sortKey: [] });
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
        });
      };

      render(React.createElement(Harness));
      const getSortBtn = (cid) => container.querySelector(`#col-row-${cid} .colSel-sort-btn`);
      const rtBtn = container.querySelector('button[aria-label="Realtime sync"]');
      assert.strictEqual(getSortBtn("Model").textContent.trim(), "=");

      // Both Move to top and Move up buttons at position 1 must be equally disabled with no .is-active highlight
      const firstTopBtn = container.querySelector('#col-row-Model button[aria-label="Move to top: Model"]');
      const firstUpBtn = container.querySelector('#col-row-Model button[aria-label="Move up: Model"]');
      assert.ok(firstTopBtn && firstUpBtn, "Top and Move up buttons must render for position 1 column");
      assert.strictEqual(firstTopBtn.hasAttribute("disabled"), true, "Move to top button at position 1 must be disabled");
      assert.strictEqual(firstUpBtn.hasAttribute("disabled"), true, "Move up button at position 1 must be disabled");
      assert.strictEqual(
        firstTopBtn.classList.contains("is-active"),
        false,
        "Move to top button at position 1 must not carry .is-active highlight"
      );

      // Switch to Staged mode
      click(rtBtn);
      assert.strictEqual(rtBtn.getAttribute("aria-pressed"), "false");

      // Cycle Model: = -> ↑ -> ↓ while viewParams.sortKey remains unchanged
      click(getSortBtn("Model"));
      assert.strictEqual(getSortBtn("Model").textContent.trim(), "↑");
      assert.deepStrictEqual(oneref.mutableGet(stateRef).viewState.viewParams.sortKey, []);

      click(getSortBtn("Model"));
      assert.strictEqual(getSortBtn("Model").textContent.trim(), "↓");
      assert.deepStrictEqual(oneref.mutableGet(stateRef).viewState.viewParams.sortKey, []);

      // Revert returns Model sort button back to "="
      click(container.querySelector('button[aria-label="Revert staged column changes"]'));
      assert.strictEqual(getSortBtn("Model").textContent.trim(), "=");
      assert.deepStrictEqual(oneref.mutableGet(stateRef).viewState.viewParams.sortKey, []);

      // Stage again and Apply commits to ViewParams
      click(getSortBtn("Model"));
      click(getSortBtn("Rec"));
      click(getSortBtn("Rec"));
      click(container.querySelector('button[aria-label="Apply staged column changes"]'));
      assert.deepStrictEqual(oneref.mutableGet(stateRef).viewState.viewParams.sortKey, [
        ["Model", true],
        ["Rec", false],
      ]);
    });
  });

  console.log("\n--- SECTION 6: Compiled SCSS & LESS Header Overlap / Contrast / Focus Gates ---");

  await asyncTest("6.1 slickgrid.scss & columnSelector.less compile cleanly and enforce header clipping + always-visible sort button", async () => {
    const scssPath = path.resolve(WORKSPACE_ROOT, "src/slickgrid.scss");
    const sassRes = sass.compile(scssPath, {
      quietDeps: true,
      silenceDeprecations: ["import", "global-builtin", "color-functions"],
      importers: [
        {
          findFileUrl(url) {
            if (!url.startsWith("~")) return null;
            return pathToFileURL(path.resolve(WORKSPACE_ROOT, "node_modules", url.slice(1)));
          },
        },
      ],
    });
    const slickCss = sassRes.css;
    assert.ok(slickCss.length > 0, "slickgrid.scss must compile");

    // Sortable header column-name clipping prevents text overlapping sort button
    const sortableNameMatch = slickCss.match(/\.slick-header-column\.slick-header-sortable\s+\.slick-column-name\s*\{([^}]*)\}/);
    assert.ok(sortableNameMatch, ".slick-header-column.slick-header-sortable .slick-column-name rule must exist");
    const sortableNameBody = sortableNameMatch[1];
    assert.match(sortableNameBody, /display\s*:\s*block/i);
    assert.match(sortableNameBody, /margin-right\s*:\s*24px/i);
    assert.match(sortableNameBody, /overflow\s*:\s*hidden/i);
    assert.match(sortableNameBody, /text-overflow\s*:\s*ellipsis/i);
    assert.match(sortableNameBody, /white-space\s*:\s*nowrap/i);

    // .toad-header-sort-btn must always be visible (opacity: 1) and upright (font-style: normal)
    const btnMatch = slickCss.match(/\.slick-header-column\s+\.toad-header-sort-btn\s*\{([^}]*)\}/);
    assert.ok(btnMatch, ".slick-header-column .toad-header-sort-btn rule must exist");
    assert.match(btnMatch[1], /opacity\s*:\s*1/i);
    assert.match(btnMatch[1], /font-style\s*:\s*normal/i);

    // columnSelector.less compiles and includes .colSel-sort-btn 3-state variants
    const colSelLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/columnSelector.less"), "utf8");
    const colSelCssOut = await less.render(colSelLess);
    assert.ok(colSelCssOut.css.includes(".colSel-sort-btn.is-none"), "columnSelector.less must style .colSel-sort-btn.is-none");
    assert.ok(colSelCssOut.css.includes(".colSel-sort-btn.is-asc"), "columnSelector.less must style .colSel-sort-btn.is-asc");
    assert.ok(colSelCssOut.css.includes(".colSel-sort-btn.is-desc"), "columnSelector.less must style .colSel-sort-btn.is-desc");
    assert.strictEqual(
      colSelCssOut.css.includes(".colSel-top-btn.is-active"),
      false,
      "columnSelector.less must not style .colSel-top-btn.is-active so disabled top/up buttons dim equally"
    );
    assert.match(
      colSelCssOut.css,
      /\.colSel-top-btn:disabled\s*,\s*\.colSel-order-btn:disabled\s*\{[^}]*opacity\s*:\s*0\.32/i,
      "columnSelector.less must share opacity: 0.32 between disabled top and order buttons"
    );
  });

  await asyncTest("6.2 eventDetailSidebar.less expand-col header overrides SlickGrid content-box!important for 0px header/body alignment", async () => {
    const detailLessPath = path.resolve(WORKSPACE_ROOT, "less/eventDetailSidebar.less");
    const detailLess = fs.readFileSync(detailLessPath, "utf8");
    const detailCssOut = await less.render(detailLess, { filename: detailLessPath });
    const detailCss = detailCssOut.css;
    assert.ok(detailCss.length > 0, "eventDetailSidebar.less must compile");

    const cleanDetailCss = detailCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const cssRules = [];
    const ruleParser = /([^{}]+)\{([^{}]*)\}/g;
    let parsedRule;
    while ((parsedRule = ruleParser.exec(cleanDetailCss)) !== null) {
      cssRules.push({
        selectors: parsedRule[1].split(",").map((s) => s.trim().replace(/\s+/g, " ")),
        body: parsedRule[2],
      });
    }

    // Light theme: higher specificity selector must override SlickGrid's .slickgrid-container .slick-header-column.ui-state-default content-box!important
    const lightRule = cssRules.find((r) =>
      r.selectors.includes(".slickgrid-container .slick-header-column.ui-state-default.slick-header-expand-col")
    );
    assert.ok(
      lightRule,
      "Compiled CSS must include .slickgrid-container .slick-header-column.ui-state-default.slick-header-expand-col"
    );
    assert.match(lightRule.body, /box-sizing\s*:\s*border-box\s*!important/i);
    assert.match(lightRule.body, /width\s*:\s*34px\s*!important/i);
    assert.match(lightRule.body, /padding\s*:\s*0\s*!important/i);
    assert.match(lightRule.body, /border-bottom\s*:\s*0\s*!important/i);

    // Dark theme: both .toad-dark and .bp4-dark must enforce border-box!important and border-bottom: 0!important
    for (const themeSel of [
      ".toad-dark .slickgrid-container .slick-header-column.ui-state-default.slick-header-expand-col",
      ".bp4-dark .slickgrid-container .slick-header-column.ui-state-default.slick-header-expand-col",
    ]) {
      const darkRule = cssRules.find((r) => r.selectors.includes(themeSel));
      assert.ok(darkRule, `Compiled CSS must include ${themeSel}`);
      assert.match(darkRule.body, /box-sizing\s*:\s*border-box\s*!important/i);
      assert.match(darkRule.body, /border-bottom\s*:\s*0\s*!important/i);
    }

    // Body expand cell must match exact 34px outer width with border-box!important
    const bodyCellRule = cssRules.find((r) =>
      r.selectors.includes(".slick-cell.slick-cell-expand-col")
    );
    assert.ok(bodyCellRule, ".slick-cell.slick-cell-expand-col rule must exist");
    assert.match(bodyCellRule.body, /box-sizing\s*:\s*border-box\s*!important/i);
    assert.match(bodyCellRule.body, /width\s*:\s*34px\s*!important/i);
  });

  console.log("\n----------------------------------------------------------------------");
  console.log(`3-State Sort & Autofit Suite: ${passedCount} Passed, ${failedCount} Failed`);
  console.log("======================================================================\n");
  process.exit(failedCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Unhandled suite error:", err);
  process.exit(1);
});
