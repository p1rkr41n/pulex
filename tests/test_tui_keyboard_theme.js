/**
 * test_tui_keyboard_theme.js
 *
 * Comprehensive Black-Box QA Acceptance & Regression Suite for:
 * 1. Centralized 3-Group Semantic Color Tokens (Light & Dark), 2px Active-Zone Line,
 *    Zero Blue Focus Rings & Standalone LESS Compilation
 * 2. SettingsMenu English TUI Trigger Guide (.pulex-settings-tui-guide) & Bottom Anchor
 * 3. Two-Tier Keyboard Navigation Engine (src/keyboardNav.ts) & appCommands Integration
 *    (isEditableTarget, classifyElementGroup, generateHintCodes prefix-free invariant N=0..200,
 *     Alt+..., Ctrl+Enter, Normal-mode single keys, 8-step Esc chain, zero Ctrl+.../F5 collision)
 * 4. Runtime React/DOM Tests for KeyHintOverlay, KeymapOverlay, ActivityBar & Footer Zone Pill
 * 5. Strict English-Only & Pure-Frontend Scope Hygiene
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
// Load @blueprintjs/core before any DOM shim is attached so dom4 skips browser-only select polyfills.
require("@blueprintjs/core");
const less = require("less");
const oneref = require("oneref");
const reltab = require("reltab");

const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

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

function makeMockStateRef({
  dsPath = null,
  dataView = null,
  queryView = null,
  baseSchema = null,
  withViewState = false,
  activity = "None",
  regexDialogOpen = false,
  showHiddenCols = false,
  currentPage = 1,
  pageSize = 1000,
  activeLoadingFile = null,
  initialized = false,
} = {}) {
  const vp = new ViewParams({ showHiddenCols });
  const vs = withViewState
    ? new ViewState({
        dsPath,
        dataView,
        queryView,
        baseSchema,
        viewParams: vp,
        initialViewParams: vp,
        currentPage,
        pageSize,
      })
    : null;
  const st = new AppState({
    initialized,
    activity,
    regexDialogOpen,
    activeLoadingFile,
    viewState: vs,
  });
  return oneref.mkRef(st);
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

function matchesSingle(el, compound) {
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
    } else if (rest.startsWith(":not(")) {
      const closeIdx = rest.indexOf(")");
      if (closeIdx === -1) return false;
      const innerSel = rest.slice(5, closeIdx);
      if (matchesSingle(el, innerSel)) return false;
      rest = rest.slice(closeIdx + 1);
    } else {
      return false;
    }
  }
  return true;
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
      this._rect = { top: 24, left: 24, width: 96, height: 24, right: 120, bottom: 48 };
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

    getBoundingClientRect() {
      return this._rect;
    }

    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
      if (k === "tabindex") this.tabIndex = Number(v);
      if (k === "disabled") this.disabled = v !== "false";
      if (k === "value") this._value = String(v);
      if (k === "checked") this._checked = v !== "false";
      if (k === "contenteditable") {
        this.isContentEditable = v === "" || v === "true" || v === "plaintext-only";
      }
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
      if (k === "contenteditable") this.isContentEditable = false;
    }

    get type() {
      return this.attributes.type || "";
    }

    set type(v) {
      this.attributes.type = String(v);
    }

    get checked() {
      return Boolean(this._checked);
    }

    set checked(v) {
      this._checked = Boolean(v);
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
      if (this.tagName === "SELECT") {
        for (const opt of this.options) {
          opt._selected = opt.value === this._value;
        }
      }
    }

    get options() {
      return this.querySelectorAll("option");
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

    appendChild(c) {
      if (c.parentNode) {
        c.parentNode.removeChild(c);
      }
      c.parentNode = this;
      this.children.push(c);
      return c;
    }

    insertBefore(c, ref) {
      if (c.parentNode) {
        c.parentNode.removeChild(c);
      }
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

    click() {
      this._clickCount = (this._clickCount || 0) + 1;
      this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
    }

    focus() {
      this._focusCount = (this._focusCount || 0) + 1;
      if (docRef) {
        docRef.activeElement = this;
      }
    }

    blur() {
      this._blurCount = (this._blurCount || 0) + 1;
      if (docRef && docRef.activeElement === this) {
        docRef.activeElement = docRef.body;
      }
    }

    select() {
      this._selectCount = (this._selectCount || 0) + 1;
    }

    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
    }

    closest(sel) {
      const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (selectors.some((s) => matchesSingle(cur, s))) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(sel) {
      const selectors = sel
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const out = [];
      const seen = new Set();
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
      const splitChain = (s) => {
        const parts = [];
        let cur = "";
        let bracketDepth = 0;
        for (let i = 0; i < s.length; i++) {
          const ch = s[i];
          if (ch === "[") bracketDepth++;
          else if (ch === "]" && bracketDepth > 0) bracketDepth--;
          if (/\s/.test(ch) && bracketDepth === 0) {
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
      };
      const parsedChains = selectors.map(splitChain);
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
    "getSelection",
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
  globalThis.getSelection = () => ({
    rangeCount: 0,
    anchorNode: null,
    focusNode: null,
    removeAllRanges: () => {},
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
    click(el) {
      assert.ok(el, "Expected DOM element to click");
      React.act(() => {
        el.dispatchEvent({
          type: "click",
          bubbles: true,
          cancelable: true,
        });
      });
    },
    toggleCheckbox(el) {
      assert.ok(el, "Expected checkbox element");
      React.act(() => {
        el._checked = !el.checked;
        el.dispatchEvent({
          type: "click",
          bubbles: true,
          cancelable: true,
        });
      });
    },
    selectRadio(el) {
      assert.ok(el, "Expected radio element");
      React.act(() => {
        el._checked = true;
        el.dispatchEvent({
          type: "click",
          bubbles: true,
          cancelable: true,
        });
      });
    },
    setInputValue(el, nextVal) {
      assert.ok(el, "Expected input element");
      React.act(() => {
        el.dispatchEvent({
          type: "focusin",
          bubbles: true,
          cancelable: true,
        });
        el._value = nextVal === undefined || nextVal === null ? "" : String(nextVal);
        el.dispatchEvent({
          type: "input",
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent({
          type: "keyup",
          bubbles: true,
          cancelable: true,
        });
      });
    },
    changeSelect(el, nextVal) {
      assert.ok(el, "Expected select element");
      React.act(() => {
        const strVal = nextVal === undefined || nextVal === null ? "" : String(nextVal);
        el._value = strVal;
        for (const opt of el.options) {
          opt._selected = opt.value === strVal;
        }
        el.dispatchEvent({
          type: "change",
          bubbles: true,
          cancelable: true,
        });
      });
    },
    dispatchElKey(el, key, extra = {}) {
      assert.ok(el, "Expected element for keydown");
      const evt = makeKeyEvent({
        type: "keydown",
        key,
        code: extra.code || key,
        bubbles: true,
        cancelable: true,
        ...extra,
      });
      React.act(() => {
        el.dispatchEvent(evt);
      });
      return evt;
    },
    async flushRaf(ms = 20) {
      await React.act(async () => {
        await new Promise((r) => origSetTimeout(r, ms));
      });
    },
    dispatchWindowKey(key, extra = {}) {
      const evt = makeKeyEvent({ type: "keydown", key, code: extra.code || key, ...extra });
      React.act(() => {
        globalThis.dispatchEvent(evt);
      });
      return evt;
    },
    dispatchWindowMouse(type, extra = {}) {
      React.act(() => {
        globalThis.dispatchEvent(new globalThis.MouseEvent(type, extra));
      });
    },
  };

  try {
    return await fn(helpers);
  } finally {
    for (const id of activeTimers) {
      origClearTimeout(id);
    }
    activeTimers.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    try {
      React.act(() => {
        root.unmount();
      });
    } catch {
      // Ignore unmount cleanup errors
    }
    for (const k of keys) {
      if (prev[k]) {
        Object.defineProperty(globalThis, k, prev[k]);
      } else {
        delete globalThis[k];
      }
    }
  }
}

async function runTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX TUI KEYBOARD, SEMANTIC THEME & OVERLAYS VERIFICATION SUITE   ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // =========================================================================
  // SECTION 1: Centralized 3-Group CSS Tokens, 2px Zone Line & LESS Gates
  // =========================================================================
  console.log(`${BOLD}${YELLOW}--- SECTION 1: Centralized 3-Group CSS Tokens, 2px Zone Line & LESS Gates ---${RESET}`);

  await asyncTest("1.1 less/tuiTokens.less defines all Light & Dark 3-group semantic + AAA text tokens (0.08 soft alpha) and compiles standalone", async () => {
    const tokensLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tuiTokens.less"), "utf8");
    const compiled = (await less.render(tokensLess)).css;

    const parseVarMap = (blockText) => {
      const map = new Map();
      const re = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
      let m;
      while ((m = re.exec(blockText)) !== null) {
        map.set(m[1], m[2].trim());
      }
      return map;
    };
    const resolveVarValue = (map, name, depth = 0) => {
      assert.ok(depth < 8, `Cyclic CSS var reference for ${name}`);
      const raw = map.get(name);
      if (!raw) return null;
      const m = raw.match(/^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
      if (m) {
        if (map.has(m[1])) return resolveVarValue(map, m[1], depth + 1);
        if (m[2]) return m[2].trim();
      }
      return raw;
    };

    const rootMatch = compiled.match(/:root\s*\{([\s\S]*?)\}/);
    assert.ok(rootMatch, "tuiTokens.less must compile a :root block");
    const lightMap = parseVarMap(rootMatch[1]);

    const darkMatch = compiled.match(/(?:html|body)?\.bp4-dark[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(darkMatch, "tuiTokens.less must compile a .bp4-dark block");
    const darkMap = parseVarMap(darkMatch[1]);

    const lightChecks = [
      ["--pulex-group-data", "#007aff"],
      ["--pulex-group-data-text", "#004494"],
      ["--pulex-group-data-soft", "rgba(0, 122, 255, 0.08)"],
      ["--pulex-group-data-on-solid", "#ffffff"],
      ["--pulex-group-transform", "#c96a00"],
      ["--pulex-group-transform-text", "#7a3b00"],
      ["--pulex-group-transform-solid", "#f5a623"],
      ["--pulex-group-transform-soft", "rgba(201, 106, 0, 0.08)"],
      ["--pulex-group-transform-on-solid", "#1c1c1e"],
      ["--pulex-group-system", "#6e6e73"],
      ["--pulex-group-system-text", "#2c2c2e"],
      ["--pulex-group-system-soft", "rgba(110, 110, 115, 0.08)"],
      ["--pulex-group-system-on-solid", "#ffffff"],
      ["--pulex-status-ok-text", "#0b5b2c"],
      ["--pulex-status-danger-text", "#9b111e"],
      ["--pulex-muted-text", "#3c3c43"],
      ["--pulex-control-border", "#6e6e73"],
      ["--pulex-focus-ring", "#004494"],
      ["--pulex-zone-focus-line", "#c7c7cc"],
      ["--pulex-trigger-line", "#c7c7cc"],
      ["--pulex-trigger-line-active", "#aeaeb2"],
    ];
    for (const [token, expected] of lightChecks) {
      const actual = resolveVarValue(lightMap, token);
      assert.strictEqual(
        actual,
        expected,
        `Light :root ${token} must resolve to ${expected} (got ${actual})`
      );
    }

    const darkChecks = [
      ["--pulex-group-data", "#66b8ff"],
      ["--pulex-group-data-text", "#99d5ff"],
      ["--pulex-group-data-soft", "rgba(102, 184, 255, 0.08)"],
      ["--pulex-group-transform", "#ff9f0a"],
      ["--pulex-group-transform-text", "#ffd452"],
      ["--pulex-group-transform-soft", "rgba(255, 159, 10, 0.08)"],
      ["--pulex-group-system", "#aeaeb2"],
      ["--pulex-group-system-text", "#e5e5ea"],
      ["--pulex-group-system-soft", "rgba(174, 174, 178, 0.08)"],
      ["--pulex-status-ok-text", "#6ce89c"],
      ["--pulex-status-danger-text", "#ffbfb8"],
      ["--pulex-muted-text", "#d1d1d6"],
      ["--pulex-control-border", "#8e8e93"],
      ["--pulex-focus-ring", "#99d5ff"],
      ["--pulex-zone-focus-line", "#48484a"],
      ["--pulex-trigger-line", "#48484a"],
      ["--pulex-trigger-line-active", "#636366"],
    ];
    assert.ok(
      compiled.includes(".bp4-dark") && compiled.includes(".toad-dark"),
      "tuiTokens.less must scope dark tokens under .bp4-dark and .toad-dark"
    );
    for (const [token, expected] of darkChecks) {
      const actual = resolveVarValue(darkMap, token);
      assert.strictEqual(
        actual,
        expected,
        `Dark theme ${token} must resolve to ${expected} (got ${actual})`
      );
    }
  });

  await asyncTest("1.2 1px light-gray [data-pulex-zone].is-zone-focused::before (z-index: 35) and standalone LESS compilation", async () => {
    const tokensLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tuiTokens.less"), "utf8");
    const tokensCss = (await less.render(tokensLess)).css;

    assert.ok(
      /\[data-pulex-zone\]\.is-zone-focused::before\s*\{[^}]*height:\s*1px[^}]*background-color:\s*var\(--pulex-zone-focus-line[^}]*pointer-events:\s*none[^}]*z-index:\s*35/s.test(
        tokensCss
      ) ||
        (/\[data-pulex-zone\]\.is-zone-focused::before\s*\{[^}]*height:\s*1px/s.test(tokensCss) &&
          /\[data-pulex-zone\]\.is-zone-focused::before\s*\{[^}]*var\(--pulex-zone-focus-line/s.test(tokensCss) &&
          /\[data-pulex-zone\]\.is-zone-focused::before\s*\{[^}]*z-index:\s*35/s.test(tokensCss)),
      "[data-pulex-zone].is-zone-focused::before must define 1px height, var(--pulex-zone-focus-line), pointer-events: none, and z-index: 35"
    );
    assert.strictEqual(
      /\[data-pulex-zone="projects"\]\.is-zone-focused::before/.test(tokensCss) ||
        /\[data-pulex-zone="pivot"\]\.is-zone-focused::before/.test(tokensCss) ||
        /\[data-pulex-zone="settings"\]\.is-zone-focused::before/.test(tokensCss),
      false,
      "Active-zone focus lines must NOT override --pulex-zone-focus-line with per-zone colored lines"
    );

    const tabBarLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tabBar.less"), "utf8");
    const tabBarCss = (await less.render(tabBarLess)).css;
    assert.ok(
      /\.pulex-tab-wrapper\.is-active::before\s*\{[^}]*bottom:\s*0/s.test(tabBarCss),
      "tabBar.less active tab accent line must sit at bottom: 0 so the 1px zone focus line remains clear above the tab bar"
    );

    const standaloneFiles = [
      "less/tuiTokens.less",
      "less/tabBar.less",
      "less/activityBar.less",
      "less/sidebar.less",
      "less/footer.less",
      "less/columnSelector.less",
      "less/filterEditor.less",
      "less/eventDetailSidebar.less",
      "less/nested-dialog.less",
      "src/components/DataGrid.less",
    ];
    for (const rel of standaloneFiles) {
      const src = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      const out = await less.render(src);
      assert.ok(out.css.length > 0, `${rel} must compile standalone cleanly`);
      if (rel === "less/columnSelector.less") {
        const baseBadgeMatch = out.css.match(/\.col-type-badge\s*\{([^}]*)\}/);
        assert.ok(baseBadgeMatch, ".col-type-badge base rule must exist in compiled CSS");
        const baseBody = baseBadgeMatch[1];
        assert.match(baseBody, /border\s*:\s*none\s*;/, ".col-type-badge must set border: none;");
        assert.match(baseBody, /background-color\s*:\s*transparent\s*;/, ".col-type-badge must set background-color: transparent;");
        assert.match(baseBody, /padding\s*:\s*0\s*;/, ".col-type-badge must set padding: 0;");

        const variantBlocks = [...out.css.matchAll(/\.col-type-badge\.is-[a-z]+\s*\{([^}]*)\}/g)];
        assert.ok(variantBlocks.length >= 5, "All .col-type-badge.is-* variant rules must be present");
        for (const [, body] of variantBlocks) {
          assert.strictEqual(
            /border-color\s*:/i.test(body),
            false,
            ".col-type-badge.is-* must not set border-color"
          );
          const bgMatches = [...body.matchAll(/background-color\s*:\s*([^;]+);/gi)];
          for (const [, bgVal] of bgMatches) {
            assert.strictEqual(
              bgVal.trim().toLowerCase(),
              "transparent",
              `.col-type-badge.is-* must not use non-transparent background-color (found ${bgVal})`
            );
          }
        }
      }
    }

    // Compile less/tadviewer.less resolving ~pkg/... imports to node_modules/pkg/...
    const tadSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tadviewer.less"), "utf8");
    assert.ok(tadSrc.includes('@import "./tuiTokens.less"'), "tadviewer.less must import ./tuiTokens.less");
    const tildePlugin = {
      install(lessInstance, pluginManager) {
        class TildeFileManager extends lessInstance.FileManager {
          supports(filename) {
            return filename.startsWith("~");
          }
          loadFile(filename, currentDirectory, options, environment) {
            const resolved = path.resolve(WORKSPACE_ROOT, "node_modules", filename.slice(1));
            return super.loadFile(resolved, currentDirectory, options, environment);
          }
        }
        pluginManager.addFileManager(new TildeFileManager());
      },
    };
    const tadOut = await less.render(tadSrc, {
      filename: path.resolve(WORKSPACE_ROOT, "less/tadviewer.less"),
      plugins: [tildePlugin],
    });
    assert.ok(tadOut.css.includes("--pulex-group-data"), "Compiled tadviewer.less must include tuiTokens CSS vars");
  });

  test("1.3 Zero blue focus rings across all modified LESS stylesheets & Parse panel colors unified", () => {
    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;

    const styleFiles = [
      "less/tuiTokens.less",
      "less/tabBar.less",
      "less/tadviewer.less",
      "less/activityBar.less",
      "less/sidebar.less",
      "less/footer.less",
      "less/columnSelector.less",
      "less/filterEditor.less",
      "less/eventDetailSidebar.less",
      "less/nested-dialog.less",
      "src/components/DataGrid.less",
    ];
    for (const rel of styleFiles) {
      const src = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      for (const blk of extractFocusBlocks(src)) {
        assert.strictEqual(
          blueFocusPattern.test(blk.body),
          false,
          `${rel}:${blk.line} focus block must not contain blue color or --md-sys-color-primary`
        );
      }
    }

    const parseFiles = [
      "src/components/RegexDialog.tsx",
      "src/components/parse/SimpleParsePanel.tsx",
      "src/components/parse/NestedJsonPanel.tsx",
      "src/components/parse/AdvancedRegexPanel.tsx",
    ];
    for (const rel of parseFiles) {
      const src = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      assert.strictEqual(
        /#0284c7|#0369a1|#4338ca|#0f9960/i.test(src),
        false,
        `${rel} must replace legacy hardcoded #0284c7/#0369a1/#4338ca/#0f9960 with semantic tokens`
      );
      assert.ok(
        src.includes("--pulex-group-transform"),
        `${rel} must use var(--pulex-group-transform)`
      );
    }
  });

  // =========================================================================
  // SECTION 2: SettingsMenu TUI Guide, Bottom Anchor & ActivityBar Groups
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: SettingsMenu TUI Guide, Bottom Anchor & ActivityBar Groups ---${RESET}`);

  await asyncTest("2.1 <SettingsMenu> keeps bottom-anchored controls without inline TUI guide, while <QuickStartGuidePane> renders Quick Start + 3-section TUI guide in main pane", async () => {
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));
    const { QuickStartGuidePane } = require(path.resolve(WORKSPACE_ROOT, "src/components/QuickStartGuidePane.tsx"));
    const { TUI_KEYMAP_SECTIONS } = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));

    const activityBarLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/activityBar.less"), "utf8");
    const css = (await less.render(activityBarLess)).css;
    assert.strictEqual(
      css.includes(".pulex-settings-tui-guide"),
      false,
      "activityBar.less must move TUI guide out of Settings sidebar"
    );
    assert.ok(
      /\.pulex-settings-content\s*\{[^}]*flex:\s*1\s+1\s+auto[^}]*justify-content:\s*safe\s+flex-end/s.test(
        css
      ),
      "activityBar.less .pulex-settings-content must fill available space and preserve justify-content: safe flex-end"
    );
    assert.ok(
      /\.pulex-settings-menu\s*\{[^}]*margin-top:\s*auto/s.test(css) &&
        /\.pulex-settings-bottom\s*\{[^}]*margin-top:\s*auto/s.test(css),
      "activityBar.less must preserve margin-top: auto on .pulex-settings-menu and .pulex-settings-bottom"
    );

    await withDomShim(async ({ container, render }) => {
      const stateRef = makeMockStateRef({ activity: "Settings" });
      render(
        React.createElement(SettingsMenu, {
          expanded: true,
          activity: "Settings",
          stateRef,
        })
      );

      const panel = container.querySelector(".pulex-settings-panel");
      assert.ok(panel, "SettingsMenu must render .pulex-settings-panel");
      const childClasses = panel.children.map((c) => c.className);
      assert.deepStrictEqual(
        childClasses,
        [
          "pulex-settings-header",
          "pulex-settings-content",
          "pulex-settings-bottom",
        ],
        "Settings panel children order must place .pulex-settings-content between header and bottom bar without .pulex-settings-tui-guide"
      );
      assert.strictEqual(
        container.querySelector(".pulex-settings-tui-guide"),
        null,
        "SettingsMenu must not render .pulex-settings-tui-guide inline"
      );

      const menu = container.querySelector(".pulex-settings-content .pulex-settings-menu");
      assert.ok(menu, ".pulex-settings-menu must remain inside .pulex-settings-content");
      const tabs = container.querySelectorAll(".pulex-settings-bottom [role='tab']");
      assert.deepStrictEqual(
        tabs.map((t) => t.getAttribute("data-settings-tab")),
        ["file", "view", "help"]
      );
      assert.ok(container.querySelector(".pulex-settings-theme-btn"));
      assert.ok(container.querySelector(".pulex-settings-quit-btn"));

      render(
        React.createElement(QuickStartGuidePane, {
          stateRef,
          tabId: "tab_qs_test",
        })
      );

      const pane = container.querySelector(".pulex-quick-start-pane");
      assert.ok(pane, "QuickStartGuidePane must render .pulex-quick-start-pane");
      assert.strictEqual(
        pane.getAttribute("role"),
        "tabpanel",
        "QuickStartGuidePane must expose role=tabpanel when rendered for a tab"
      );
      assert.strictEqual(
        pane.getAttribute("id"),
        "pulex-tabpanel-tab_qs_test",
        "QuickStartGuidePane must bind id to pulex-tabpanel-<tabId>"
      );
      assert.strictEqual(
        pane.getAttribute("aria-labelledby"),
        "pulex-tab-tab_qs_test",
        "QuickStartGuidePane must bind aria-labelledby to pulex-tab-<tabId>"
      );
      assert.ok(pane.textContent.includes("Quick start guide"));
      assert.ok(pane.textContent.includes("Getting started"));
      assert.strictEqual(
        pane.querySelectorAll(".pulex-quick-start-step").length,
        4,
        "QuickStartGuidePane must render 4 Getting Started steps"
      );

      const guide = container.querySelector(".pulex-quick-start-tui-guide");
      assert.ok(guide, "QuickStartGuidePane must render .pulex-quick-start-tui-guide");
      assert.strictEqual(guide.getAttribute("role"), "region");
      assert.strictEqual(guide.getAttribute("aria-label"), "TUI keyboard triggers");
      assert.ok(guide.textContent.includes("TUI Keyboard Triggers"));
      assert.ok(guide.textContent.includes("Normal mode & Alt shortcuts"));

      const sections = guide.querySelectorAll(".pulex-tui-guide-section");
      assert.strictEqual(sections.length, 3);
      assert.ok(sections[0].classList.contains("pulex-tui-guide-group-data"));
      assert.ok(sections[1].classList.contains("pulex-tui-guide-group-transform"));
      assert.ok(sections[2].classList.contains("pulex-tui-guide-group-system"));

      const titles = sections.map(
        (s) => s.querySelector(".pulex-tui-guide-section-title")?.textContent.trim()
      );
      assert.deepStrictEqual(titles, ["Data & Grid", "Transform & Filter", "System & Spatial Hints"]);

      for (const sec of TUI_KEYMAP_SECTIONS) {
        for (const item of sec.items) {
          assert.ok(guide.textContent.includes(item.keys), `Guide must show key ${item.keys}`);
          assert.ok(
            guide.textContent.includes(item.description),
            `Guide must show description "${item.description}"`
          );
        }
      }

      assert.strictEqual(
        pane.querySelector(".pulex-quick-start-close-btn"),
        null,
        "QuickStartGuidePane must NOT render Back to workspace / Close button"
      );
      assert.strictEqual(
        pane.querySelector(".pulex-quick-start-esc-kbd"),
        null,
        "QuickStartGuidePane must NOT render Esc keycap"
      );
      assert.strictEqual(
        pane.textContent.includes("Back to workspace"),
        false,
        "QuickStartGuidePane must NOT display 'Back to workspace' copy"
      );

      const qsTabId = await appCommands.openQuickStart(stateRef);
      assert.ok(qsTabId, "openQuickStart must return created Quick Start tabId");
      assert.strictEqual(
        appCommands.isQuickStartOpen(stateRef),
        true,
        "openQuickStart must activate Quick Start Guide tab"
      );
      const qsState = oneref.mutableGet(stateRef);
      const qsTab = qsState.tabs.find((t) => t.tabId === qsTabId);
      assert.ok(qsTab, "Quick Start tab must exist in state.tabs");
      assert.strictEqual(qsTab.kind, "quick-start");
      assert.strictEqual(qsTab.title, "Quick start guide");

      const qsTabIdAgain = await appCommands.openQuickStart(stateRef);
      assert.strictEqual(
        qsTabIdAgain,
        qsTabId,
        "Calling openQuickStart again must focus existing Quick Start tab without duplicating"
      );
      assert.strictEqual(
        oneref.mutableGet(stateRef).tabs.filter((t) => t.kind === "quick-start").size,
        1
      );

      await appCommands.closeQuickStart(stateRef);
      assert.strictEqual(
        appCommands.isQuickStartOpen(stateRef),
        false,
        "closeQuickStart must close Quick Start Guide tab"
      );

      const appPaneSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx"), "utf8");
      assert.ok(
        /className=\{`center-app-pane\$\{focusZone === "grid" \? " is-zone-focused" : ""\}`\}/.test(appPaneSrc),
        "AppPane <main className='center-app-pane'> must host is-zone-focused so the 1px focus line sits above TabBar"
      );
      assert.strictEqual(
        /center-(?:loading|error|empty)-pane\$\{focusZone === "grid"/.test(appPaneSrc),
        false,
        "Inner center panes below TabBar must not duplicate is-zone-focused"
      );
      const gridExpandSrc = fs.readFileSync(
        path.resolve(WORKSPACE_ROOT, "src/components/grid/useGridCellExpand.ts"),
        "utf8"
      );
      assert.strictEqual(
        gridExpandSrc.includes('classList.toggle("is-zone-focused"'),
        false,
        "useGridCellExpand must not draw a duplicate focus line below TabBar"
      );
    });
  });

  await asyncTest("2.2 <ActivityBar> exposes 3-group classes, quick-key tooltips, and syncs focusZone on click", async () => {
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));

    await withDomShim(async ({ container, render, click }) => {
      keyboardNav.setFocusZone("grid");
      const stateRef = makeMockStateRef({ activity: "None", withViewState: true });
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );

      const dataBtn = container.querySelector(".pulex-activity-data");
      const transformBtns = container.querySelectorAll(".pulex-activity-transform");
      const sysBtn = container.querySelector(".pulex-activity-system");

      assert.ok(dataBtn, "Projects button must have .pulex-activity-data");
      assert.strictEqual(dataBtn.getAttribute("title"), "Projects (1)");
      assert.strictEqual(transformBtns.length, 3, "Pivot, Parse & Filter must have .pulex-activity-transform");
      assert.strictEqual(transformBtns[0].getAttribute("title"), "Pivot & Columns (2)");
      assert.strictEqual(transformBtns[1].getAttribute("title"), "Parse Columns (3)");
      assert.strictEqual(transformBtns[2].getAttribute("title"), "Filter (/ or Ctrl+F)");
      assert.strictEqual(transformBtns[2].classList.contains("filter-activity-btn"), true);
      assert.ok(sysBtn, "Settings button must have .pulex-activity-system");
      assert.strictEqual(sysBtn.getAttribute("title"), "Settings (4)");

      click(dataBtn);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(keyboardNav.getFocusZone(), "projects");

      click(transformBtns[0]);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(keyboardNav.getFocusZone(), "pivot");

      click(transformBtns[1]);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(keyboardNav.getFocusZone(), "parse");

      click(sysBtn);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(keyboardNav.getFocusZone(), "settings");

      // Re-render active Settings & click again -> collapses to None and restores focusZone to grid
      render(
        React.createElement(ActivityBar, {
          activity: "Settings",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      click(container.querySelector(".pulex-activity-system"));
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");
    });
  });

  // =========================================================================
  // SECTION 3: keyboardNav.ts & appCommands.ts Routing, Utilities & Hints
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: keyboardNav.ts & appCommands.ts Routing, Utilities & Hints ---${RESET}`);

  await asyncTest("3.1 isEditableTarget & classifyElementGroup handle DOM hierarchy and fallbacks", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));

    await withDomShim(async ({ doc }) => {
      const input = doc.createElement("input");
      const textarea = doc.createElement("textarea");
      const select = doc.createElement("select");
      const ceDiv = doc.createElement("div");
      ceDiv.setAttribute("contenteditable", "true");
      const ceChild = doc.createElement("span");
      ceDiv.appendChild(ceChild);
      const plainBtn = doc.createElement("button");

      assert.strictEqual(keyboardNav.isEditableTarget(null), false);
      assert.strictEqual(keyboardNav.isEditableTarget(plainBtn), false);
      assert.strictEqual(keyboardNav.isEditableTarget(input), true);
      assert.strictEqual(keyboardNav.isEditableTarget(textarea), true);
      assert.strictEqual(keyboardNav.isEditableTarget(select), true);
      assert.strictEqual(keyboardNav.isEditableTarget(ceDiv), true);
      assert.strictEqual(keyboardNav.isEditableTarget(ceChild), true);

      const zoneExpected = [
        ["projects", "data"],
        ["grid", "data"],
        ["detail", "data"],
        ["pivot", "transform"],
        ["parse", "transform"],
        ["filter", "transform"],
        ["settings", "system"],
      ];
      for (const [zone, expectedGroup] of zoneExpected) {
        const wrapper = doc.createElement("div");
        wrapper.setAttribute("data-pulex-zone", zone);
        const btn = doc.createElement("button");
        wrapper.appendChild(btn);
        assert.strictEqual(
          keyboardNav.classifyElementGroup(btn),
          expectedGroup,
          `zone=${zone} child must classify as ${expectedGroup}`
        );
      }

      const actTrans = doc.createElement("button");
      actTrans.classList.add("pulex-activity-transform");
      assert.strictEqual(keyboardNav.classifyElementGroup(actTrans), "transform");

      const actSys = doc.createElement("button");
      actSys.classList.add("pulex-activity-system");
      assert.strictEqual(keyboardNav.classifyElementGroup(actSys), "system");

      assert.strictEqual(keyboardNav.classifyElementGroup(plainBtn), "data");
      assert.strictEqual(keyboardNav.classifyElementGroup(null), "data");
    });
  });

  test("3.2 generateHintCodes produces strictly prefix-free, unique codes for N = 0..200", () => {
    const { generateHintCodes } = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));

    assert.deepStrictEqual(generateHintCodes(0), []);
    assert.deepStrictEqual(generateHintCodes(-5), []);
    assert.deepStrictEqual(generateHintCodes(Number.NaN), []);

    for (let n = 1; n <= 200; n++) {
      const codes = generateHintCodes(n);
      assert.strictEqual(codes.length, n, `Expected ${n} hint codes`);
      const unique = new Set(codes);
      assert.strictEqual(unique.size, n, `Hint codes for N=${n} must be 100% unique`);

      // Strict prefix-free invariant: no code is a prefix of any other code
      const sorted = codes.slice().sort();
      for (let i = 0; i < sorted.length - 1; i++) {
        assert.strictEqual(
          sorted[i + 1].startsWith(sorted[i]),
          false,
          `Prefix collision at N=${n}: "${sorted[i]}" is prefix of "${sorted[i + 1]}"`
        );
      }
    }

    // Home-row-first ordering for small N
    const small = generateHintCodes(5);
    assert.deepStrictEqual(small, ["a", "s", "d", "f", "g"]);
  });

  await asyncTest("3.3 Alt+1..4/0///d/f/? (with Alt+? vs Alt+/ precedence & AltGr safety) and Ctrl+Enter routing", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));

    await withDomShim(async ({ doc }) => {
      keyboardNav.closeHintOverlay();
      keyboardNav.closeKeymapOverlay();
      keyboardNav.setFocusZone("grid");

      const stateRef = makeMockStateRef({ activity: "None", withViewState: true });
      const inputEl = doc.createElement("input");
      doc.body.appendChild(inputEl);

      let filterOpened = 0;
      let filterFocused = 0;
      let detailToggled = 0;
      let parseApplied = 0;
      let filterApplied = 0;
      let gridFocused = 0;

      const unregGrid = keyboardNav.registerGridNavController({
        moveCell: () => true,
        openActiveRowDetail: () => true,
        copyActiveCell: () => true,
        copyActiveRowJson: () => true,
        focusGrid: () => {
          gridFocused++;
          return true;
        },
        getActiveRowIndex: () => 0,
      });
      const unregParse = keyboardNav.registerParseApplyHandler(() => {
        parseApplied++;
      });

      const callbacks = {
        openFilterPanel: () => {
          filterOpened++;
        },
        focusFilterInput: () => {
          filterFocused++;
        },
        toggleDetailForActiveRow: () => {
          detailToggled++;
        },
        applyActiveFilter: () => {
          filterApplied++;
        },
        isFilterOpen: () => true,
      };

      try {
        // Alt+1..4 work even from inside editable <input>
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "1", code: "Digit1", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "projects");
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "DataSource");

        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "2", code: "Digit2", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "pivot");
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "Pivot");

        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "3", code: "Digit3", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "parse");
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "Parse");

        // Ctrl+Enter from inside input while zone="parse" triggers Parse Apply (not Filter)
        const ctrlEnterParse = makeKeyEvent({
          key: "Enter",
          code: "Enter",
          ctrlKey: true,
          target: inputEl,
        });
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(ctrlEnterParse, stateRef, callbacks),
          true
        );
        assert.strictEqual(ctrlEnterParse.preventDefaultCalled, true);
        assert.strictEqual(parseApplied, 1);
        assert.strictEqual(filterApplied, 0);

        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "4", code: "Digit4", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "settings");
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "Settings");

        // Alt+? (including Shift+Slash) opens KeymapOverlay, NOT Filter!
        const altQuestion = makeKeyEvent({
          key: "?",
          code: "Slash",
          altKey: true,
          shiftKey: true,
          target: inputEl,
        });
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(altQuestion, stateRef, callbacks),
          true
        );
        assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), true);
        assert.strictEqual(filterOpened, 0, "Alt+? must not open Filter");
        keyboardNav.closeKeymapOverlay();

        // Alt+/ opens & focuses Filter
        const altSlash = makeKeyEvent({
          key: "/",
          code: "Slash",
          altKey: true,
          target: inputEl,
        });
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(altSlash, stateRef, callbacks),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "filter");
        assert.strictEqual(filterOpened, 1);
        assert.strictEqual(filterFocused, 1);

        // Ctrl+Enter while zone="filter" triggers Filter Apply
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "Enter", code: "Enter", ctrlKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(filterApplied, 1);

        // Alt+D & Alt+F & Alt+0
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "d", code: "KeyD", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(detailToggled, 1);

        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "f", code: "KeyF", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(keyboardNav.isHintOverlayOpen(), true);
        keyboardNav.closeHintOverlay();

        assert.strictEqual(
          appCommands.handleGlobalKeyDown(
            makeKeyEvent({ key: "0", code: "Digit0", altKey: true, target: inputEl }),
            stateRef,
            callbacks
          ),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "grid");
        assert.strictEqual(gridFocused, 1);

        // AltGr (ctrlKey + altKey) must NOT trigger Alt+... TUI shortcuts
        const altGrEvent = makeKeyEvent({
          key: "2",
          code: "Digit2",
          ctrlKey: true,
          altKey: true,
          target: inputEl,
        });
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(altGrEvent, stateRef, callbacks),
          false
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "grid");
      } finally {
        unregGrid();
        unregParse();
        keyboardNav.closeHintOverlay();
        keyboardNav.closeKeymapOverlay();
        keyboardNav.setFocusZone("grid");
      }
    });
  });

  await asyncTest("3.4 Normal-mode single keys, grid/sidebar navigation, 't' gating, 8-step Esc chain, and zero Ctrl/F5 collision", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));

    await withDomShim(async ({ doc }) => {
      keyboardNav.closeHintOverlay();
      keyboardNav.closeKeymapOverlay();
      keyboardNav.setFocusZone("grid");

      const stateRef = makeMockStateRef({ activity: "None", withViewState: true });
      const gridMoves = [];
      let detailOpened = 0;
      let cellCopied = 0;
      let rowCopied = 0;
      let gridFocused = 0;
      let prevPaged = 0;
      let nextPaged = 0;
      let detailToggled = 0;
      let detailClosed = 0;
      let filterClosed = 0;
      let themeToggled = 0;
      let detailOpen = false;
      let filterOpen = false;
      let modalOpen = false;

      // Build sidebar DOM zones for j/k/h/l/Enter/Space tests
      const settingsZone = doc.createElement("div");
      settingsZone.setAttribute("data-pulex-zone", "settings");
      const tablist = doc.createElement("div");
      tablist.setAttribute("role", "tablist");
      const tab1 = doc.createElement("button");
      tab1.setAttribute("role", "tab");
      tab1.setAttribute("aria-selected", "true");
      const tab2 = doc.createElement("button");
      tab2.setAttribute("role", "tab");
      tab2.setAttribute("aria-selected", "false");
      tablist.appendChild(tab1);
      tablist.appendChild(tab2);
      const settingsBtn = doc.createElement("button");
      settingsZone.appendChild(tablist);
      settingsZone.appendChild(settingsBtn);
      doc.body.appendChild(settingsZone);

      const pivotZone = doc.createElement("div");
      pivotZone.setAttribute("data-pulex-zone", "pivot");
      const rowDiv = doc.createElement("div");
      rowDiv.className = "file-table-row";
      rowDiv.setAttribute("tabindex", "0");
      const rowCb = doc.createElement("input");
      rowCb.setAttribute("type", "checkbox");
      rowDiv.appendChild(rowCb);
      pivotZone.appendChild(rowDiv);
      doc.body.appendChild(pivotZone);

      const inputEl = doc.createElement("input");
      doc.body.appendChild(inputEl);

      const unregGrid = keyboardNav.registerGridNavController({
        moveCell: (dr, dc) => {
          gridMoves.push([dr, dc]);
          return true;
        },
        openActiveRowDetail: () => {
          detailOpened++;
          return true;
        },
        copyActiveCell: () => {
          cellCopied++;
          return true;
        },
        copyActiveRowJson: () => {
          rowCopied++;
          return true;
        },
        focusGrid: () => {
          gridFocused++;
          return true;
        },
        getActiveRowIndex: () => 0,
      });

      const callbacks = {
        openFilterPanel: () => {
          filterOpen = true;
        },
        closeFilterPanel: () => {
          filterOpen = false;
          filterClosed++;
        },
        isFilterOpen: () => filterOpen,
        isDetailOpen: () => detailOpen,
        toggleDetailForActiveRow: () => {
          detailOpen = !detailOpen;
          detailToggled++;
        },
        closeDetailPanel: () => {
          detailOpen = false;
          detailClosed++;
        },
        prevPage: () => {
          prevPaged++;
        },
        nextPage: () => {
          nextPaged++;
        },
        toggleTheme: () => {
          themeToggled++;
        },
        isModalOpen: () => modalOpen,
      };

      try {
        // Normal mode ignored inside editable input
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "j", target: inputEl }), stateRef, callbacks),
          false
        );
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "1", target: inputEl }), stateRef, callbacks),
          false
        );

        // Grid navigation j/k/h/l, Enter, [, ], y, Y, d
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "j" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "k" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "h" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "l" }), stateRef, callbacks);
        assert.deepStrictEqual(gridMoves, [[1, 0], [-1, 0], [0, -1], [0, 1]]);

        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Enter" }), stateRef, callbacks);
        assert.strictEqual(detailOpened, 1);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "[" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "]" }), stateRef, callbacks);
        assert.strictEqual(prevPaged, 1);
        assert.strictEqual(nextPaged, 1);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "y" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Y", shiftKey: true }), stateRef, callbacks);
        assert.strictEqual(cellCopied, 1);
        assert.strictEqual(rowCopied, 1);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "d" }), stateRef, callbacks);
        assert.strictEqual(detailToggled, 1);
        assert.strictEqual(detailOpen, true);

        // Space in grid defers to useGridCellExpand (returns false)
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: " " }), stateRef, callbacks),
          false
        );

        // 't' outside settings zone must do nothing and return false
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t" }), stateRef, callbacks),
          false
        );
        assert.strictEqual(themeToggled, 0);

        // Switch to settings zone -> 't' toggles theme, j/k/h/l step focus & tabs
        keyboardNav.setFocusZone("settings");
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(themeToggled, 1);

        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "j" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(doc.activeElement, tab1);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "l" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(doc.activeElement, tab2);
        assert.strictEqual(tab2._clickCount, 1);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "h" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(doc.activeElement, tab1);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "k" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(doc.activeElement, settingsBtn);

        // Enter on native <button> in sidebar must NOT double-fire click()
        const clicksBefore = settingsBtn._clickCount || 0;
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Enter" }), stateRef, callbacks),
          false
        );
        assert.strictEqual(settingsBtn._clickCount || 0, clicksBefore);

        // In pivot zone, non-native .file-table-row responds to Enter (clicks row) and Space (clicks nested checkbox)
        keyboardNav.setFocusZone("pivot");
        rowDiv.focus();
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Enter" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(rowDiv._clickCount, 1);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: " " }), stateRef, callbacks),
          true
        );
        assert.strictEqual(rowCb._clickCount, 1);

        // 8-step Esc priority chain
        keyboardNav.openHintOverlay();
        keyboardNav.openKeymapOverlay(); // Note: opening keymap closes hint; open both states carefully
        keyboardNav.openHintOverlay();
        assert.strictEqual(keyboardNav.isHintOverlayOpen(), true);
        // Step 1: Close Hint Overlay
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(keyboardNav.isHintOverlayOpen(), false);

        // Step 2: Close Keymap Overlay (even if modalOpen is true, overlay takes precedence)
        keyboardNav.openKeymapOverlay();
        modalOpen = true;
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), false);

        // Step 3: Modal open -> return false for Blueprint Dialog
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          false
        );
        modalOpen = false;

        // Step 4: Blur active editable input
        inputEl.focus();
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape", target: inputEl }), stateRef, callbacks),
          true
        );
        assert.strictEqual(inputEl._blurCount, 1);

        // Step 5: Close EventDetail
        detailOpen = true;
        filterOpen = true;
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(detailClosed, 1);
        assert.strictEqual(detailOpen, false);
        assert.strictEqual(keyboardNav.getFocusZone(), "grid");

        // Step 6: Close Filter drawer
        keyboardNav.setFocusZone("filter");
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(filterClosed, 1);
        assert.strictEqual(filterOpen, false);
        assert.strictEqual(keyboardNav.getFocusZone(), "grid");

        // Step 7: Non-grid zone returns to grid + focusGrid()
        keyboardNav.setFocusZone("projects");
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          true
        );
        assert.strictEqual(keyboardNav.getFocusZone(), "grid");
        assert.strictEqual(gridFocused, 1);

        // Step 8: Already on grid with nothing open -> returns false for Grid row collapse
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks),
          false
        );

        // Zero collision with Ctrl+F / F5 / Ctrl+X,C,V,A,Z
        let ctrlFToggled = 0;
        const ctrlF = makeKeyEvent({ key: "f", ctrlKey: true });
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(ctrlF, stateRef, {
            ...callbacks,
            toggleFilterPanel: () => {
              ctrlFToggled++;
            },
          }),
          true
        );
        assert.strictEqual(ctrlFToggled, 1);
        assert.strictEqual(keyboardNav.isHintOverlayOpen(), false);

        const f5 = makeKeyEvent({ key: "F5", code: "F5" });
        assert.strictEqual(appCommands.handleGlobalKeyDown(f5, stateRef, callbacks), true);
        assert.strictEqual(f5.preventDefaultCalled, true);

        for (const k of ["x", "c", "v", "a", "z"]) {
          const ev = makeKeyEvent({ key: k, ctrlKey: true });
          assert.strictEqual(appCommands.handleGlobalKeyDown(ev, stateRef, callbacks), false);
          assert.strictEqual(ev.preventDefaultCalled, false);
        }
      } finally {
        unregGrid();
        keyboardNav.closeHintOverlay();
        keyboardNav.closeKeymapOverlay();
        keyboardNav.setFocusZone("grid");
      }
    });
  });

  // =========================================================================
  // SECTION 4: KeyHintOverlay, KeymapOverlay & Footer Zone Pill
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: Runtime React/DOM KeyHintOverlay, KeymapOverlay & Footer Zone Pill ---${RESET}`);

  await asyncTest("4.1 <KeyHintOverlay> returns null when closed, assigns group-colored badges, filters live (including 'f'), Backspace, activates target + syncs zone, and Esc cancels", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { KeyHintOverlay } = require(path.resolve(WORKSPACE_ROOT, "src/components/KeyHintOverlay.tsx"));

    await withDomShim(async ({ doc, container, render, dispatchWindowKey, dispatchWindowMouse }) => {
      keyboardNav.closeHintOverlay();
      keyboardNav.setFocusZone("grid");

      // Create 20 visible controls across zones (so 2-char codes starting with 'f' exist for prefix filtering)
      // plus 2 hidden/disabled controls that must be skipped
      const pivotZone = doc.createElement("div");
      pivotZone.setAttribute("data-pulex-zone", "pivot");
      const pivotBtn = doc.createElement("button");
      pivotBtn.textContent = "PivotAction";
      pivotZone.appendChild(pivotBtn);
      doc.body.appendChild(pivotZone);

      const settingsZone = doc.createElement("div");
      settingsZone.setAttribute("data-pulex-zone", "settings");
      const settingsInput = doc.createElement("input");
      settingsInput.setAttribute("type", "text");
      settingsZone.appendChild(settingsInput);
      doc.body.appendChild(settingsZone);

      const projectsZone = doc.createElement("div");
      projectsZone.setAttribute("data-pulex-zone", "projects");
      const projButtons = [];
      for (let i = 0; i < 19; i++) {
        const b = doc.createElement("button");
        b.textContent = `Proj${i}`;
        projectsZone.appendChild(b);
        projButtons.push(b);
      }
      const disabledBtn = doc.createElement("button");
      disabledBtn.disabled = true;
      projectsZone.appendChild(disabledBtn);

      const hiddenBtn = doc.createElement("button");
      hiddenBtn.style.display = "none";
      projectsZone.appendChild(hiddenBtn);
      doc.body.appendChild(projectsZone);

      // Closed -> returns null
      render(React.createElement(KeyHintOverlay));
      assert.strictEqual(container.querySelector(".pulex-hint-overlay"), null);

      // Open -> renders 21 visible hint badges (1 pivot + 1 settings + 19 projects, skipping disabled & display:none)
      React.act(() => {
        keyboardNav.openHintOverlay();
      });
      let badges = container.querySelectorAll(".pulex-hint-badge");
      assert.strictEqual(badges.length, 21, "KeyHintOverlay must skip disabled/hidden controls");
      assert.ok(badges[0].classList.contains("pulex-hint-group-transform"), "Pivot badge must use transform group");
      assert.ok(badges[1].classList.contains("pulex-hint-group-system"), "Settings badge must use system group");
      assert.ok(badges[2].classList.contains("pulex-hint-group-data"), "Projects badge must use data group");
      assert.ok(
        container.querySelector(".pulex-hint-bar")?.textContent.includes("HINTS:  · Esc cancel")
      );

      // Find a 2-char badge starting with 'f' or 'b' to test live prefix filtering + Backspace
      const twoCharBadge = badges.find((b) => b.textContent.trim().length >= 2);
      assert.ok(twoCharBadge, "With 21 targets, at least one 2-char hint code must exist");
      const fullCode = twoCharBadge.textContent.trim();
      const firstChar = fullCode[0];

      // Type firstChar -> filters down to matching prefix and highlights matched span
      const ev1 = dispatchWindowKey(firstChar);
      assert.strictEqual(ev1.defaultPrevented, true);
      assert.strictEqual(keyboardNav.isHintOverlayOpen(), true);
      const filteredBadges = container.querySelectorAll(".pulex-hint-badge");
      assert.ok(filteredBadges.length >= 1 && filteredBadges.length < 21);
      assert.strictEqual(
        filteredBadges[0].querySelector(".pulex-hint-matched")?.textContent,
        firstChar
      );
      assert.ok(
        container.querySelector(".pulex-hint-bar")?.textContent.includes(`HINTS: ${firstChar}`)
      );

      // Backspace restores all 21 badges
      dispatchWindowKey("Backspace");
      assert.strictEqual(container.querySelectorAll(".pulex-hint-badge").length, 21);

      // Plain 'f' works as a hint character when 'f' is a prefix or exact 1-char code!
      // Let's also verify activating the settingsInput (index 1 -> code "s" if 1-char, or exact code of settingsInput)
      const settingsCode = badges[1].textContent.trim();
      for (const ch of settingsCode) {
        dispatchWindowKey(ch);
      }
      assert.strictEqual(keyboardNav.isHintOverlayOpen(), false, "Exact match must close KeyHintOverlay");
      assert.strictEqual(doc.activeElement, settingsInput, "Exact match on text input must focus it");
      assert.strictEqual(settingsInput._selectCount, 1, "Exact match on text input must select() it");
      assert.strictEqual(keyboardNav.getFocusZone(), "settings", "Activating target must sync focusZone");

      // Re-open and test plain 'f' when N <= 18 (code "f" is assigned to 4th control)
      for (let i = 4; i < projButtons.length; i++) {
        projButtons[i].style.display = "none";
      }
      keyboardNav.setFocusZone("grid");
      React.act(() => {
        keyboardNav.openHintOverlay();
      });
      const smallBadges = container.querySelectorAll(".pulex-hint-badge");
      assert.strictEqual(smallBadges.length, 6);
      assert.strictEqual(smallBadges[3].textContent.trim(), "f");
      const fEv = dispatchWindowKey("f");
      assert.strictEqual(fEv.defaultPrevented, true);
      assert.strictEqual(keyboardNav.isHintOverlayOpen(), false, "Typing 'f' must trigger hint 'f' and close");
      assert.strictEqual(projButtons[1]._clickCount, 1);
      assert.strictEqual(keyboardNav.getFocusZone(), "projects");

      // Re-open and verify Esc closes cleanly, then outside mousedown closes cleanly
      React.act(() => {
        keyboardNav.openHintOverlay();
      });
      assert.strictEqual(keyboardNav.isHintOverlayOpen(), true);
      dispatchWindowKey("Escape");
      assert.strictEqual(keyboardNav.isHintOverlayOpen(), false);

      React.act(() => {
        keyboardNav.openHintOverlay();
      });
      await new Promise((r) => setTimeout(r, 15));
      dispatchWindowMouse("mousedown");
      assert.strictEqual(keyboardNav.isHintOverlayOpen(), false);
    });
  });

  await asyncTest("4.2 <KeymapOverlay> renders 3 sections + Global strip and closes on Esc, ?, Alt+?, and backdrop click", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { KeymapOverlay } = require(path.resolve(WORKSPACE_ROOT, "src/components/KeymapOverlay.tsx"));

    await withDomShim(async ({ container, render, click, dispatchWindowKey }) => {
      keyboardNav.closeKeymapOverlay();
      render(React.createElement(KeymapOverlay));
      assert.strictEqual(container.querySelector(".pulex-keymap-overlay"), null);

      React.act(() => {
        keyboardNav.openKeymapOverlay();
      });
      const overlay = container.querySelector(".pulex-keymap-overlay");
      assert.ok(overlay, "KeymapOverlay must render when open");
      assert.strictEqual(overlay.getAttribute("role"), "dialog");
      assert.strictEqual(overlay.getAttribute("aria-modal"), "true");

      const sections = overlay.querySelectorAll(".pulex-keymap-section");
      assert.strictEqual(sections.length, 3);
      assert.ok(sections[0].classList.contains("pulex-keymap-group-data"));
      assert.ok(sections[1].classList.contains("pulex-keymap-group-transform"));
      assert.ok(sections[2].classList.contains("pulex-keymap-group-system"));

      const footerText = overlay.querySelector(".pulex-keymap-footer")?.textContent || "";
      assert.ok(footerText.includes("Global:"));
      assert.ok(footerText.includes("Ctrl+F") && footerText.includes("F5"));

      // Close on Esc
      dispatchWindowKey("Escape");
      assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), false);

      // Close on ?
      React.act(() => {
        keyboardNav.openKeymapOverlay();
      });
      dispatchWindowKey("?");
      assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), false);

      // Close on Alt+?
      React.act(() => {
        keyboardNav.openKeymapOverlay();
      });
      dispatchWindowKey("?", { altKey: true, shiftKey: true, code: "Slash" });
      assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), false);

      // Close on backdrop click
      React.act(() => {
        keyboardNav.openKeymapOverlay();
      });
      click(container.querySelector(".pulex-keymap-backdrop"));
      assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), false);
    });
  });

  await asyncTest("4.3 <BottomHintsBar> hides .pulex-footer-zone-pill by default ('hidden'), shows it in 'smart' mode, triggers overlays, updates zone class, and uses reflow-safe min-height: 32px; height: auto", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));

    const footerLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/footer.less"), "utf8");
    const compiledFooter = (await less.render(footerLess)).css;
    assert.ok(
      /min-height:\s*32px/.test(compiledFooter) && /height:\s*auto/.test(compiledFooter),
      "less/footer.less BottomHintsBar must define min-height: 32px; height: auto (no clipped max-height: 32px)"
    );
    assert.strictEqual(
      /\.pulex-bottom-hints-bar\s*\{[^}]*max-height:\s*32px/.test(compiledFooter),
      false,
      "less/footer.less .pulex-bottom-hints-bar must NOT lock max-height: 32px"
    );

    await withDomShim(async ({ container, render, click, localStorage }) => {
      localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
      keyboardNav.closeHintOverlay();
      keyboardNav.closeKeymapOverlay();
      keyboardNav.setFocusZone("grid");

      try {
        assert.strictEqual(
          keyboardNav.getKeyBadgeMode(),
          "hidden",
          "Fresh default KeyBadgeMode with empty localStorage must be 'hidden'"
        );

        const stateRef = makeMockStateRef({ activity: "None", withViewState: true });

        render(
          React.createElement(BottomHintsBar, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
          })
        );

        const hintsEl = container.querySelector('.pulex-bottom-hints-bar, [data-zone="hints"]');
        assert.ok(hintsEl, "BottomHintsBar must render .pulex-bottom-hints-bar / data-zone='hints'");
        assert.strictEqual(hintsEl.getAttribute("role"), "contentinfo");

        // Under fresh default ('hidden'), .pulex-footer-zone-pill must NOT be rendered
        assert.strictEqual(
          container.querySelector(".pulex-footer-zone-pill") === null,
          true,
          "BottomHintsBar must NOT render .pulex-footer-zone-pill when badgeMode === 'hidden'"
        );
        assert.strictEqual(
          container.querySelectorAll("kbd.pulex-key-badge").length,
          0,
          "BottomHintsBar must NOT render any <KeyBadge> when badgeMode === 'hidden'"
        );

        // Toggle visibility -> "smart": .pulex-footer-zone-pill renders inside BottomHintsBar
        React.act(() => {
          assert.strictEqual(keyboardNav.toggleKeyBadgeVisibility(), "smart");
        });

        let pill = container.querySelector(".pulex-footer-zone-pill");
        assert.ok(pill, "BottomHintsBar must render .pulex-footer-zone-pill when badgeMode === 'smart'");
        assert.strictEqual(pill.classList.contains("is-group-data"), true);
        assert.strictEqual(
          pill.querySelector(".pulex-footer-zone-badge")?.textContent.trim(),
          "[GRID]"
        );

        // Zone change updates pill badge & group class
        React.act(() => {
          keyboardNav.setFocusZone("filter");
        });
        pill = container.querySelector(".pulex-footer-zone-pill");
        assert.strictEqual(pill.classList.contains("is-group-transform"), true);
        assert.strictEqual(
          pill.querySelector(".pulex-footer-zone-badge")?.textContent.trim(),
          "[FILTER]"
        );

        React.act(() => {
          keyboardNav.setFocusZone("settings");
        });
        pill = container.querySelector(".pulex-footer-zone-pill");
        assert.strictEqual(pill.classList.contains("is-group-system"), true);
        assert.strictEqual(
          pill.querySelector(".pulex-footer-zone-badge")?.textContent.trim(),
          "[SETTINGS]"
        );

        // Clicking "f hints" and "? keys" opens overlays
        const triggers = pill.querySelectorAll(".pulex-footer-hint-trigger");
        assert.strictEqual(triggers.length, 2);
        assert.strictEqual(triggers[0].textContent.trim(), "f hints");
        assert.strictEqual(triggers[1].textContent.trim(), "? keys");

        click(triggers[0]);
        assert.strictEqual(keyboardNav.isHintOverlayOpen(), true);
        click(triggers[1]);
        assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), true);
        assert.strictEqual(keyboardNav.isHintOverlayOpen(), false);
        keyboardNav.closeKeymapOverlay();

        // Toggling back to 'hidden' unmounts .pulex-footer-zone-pill cleanly
        React.act(() => {
          assert.strictEqual(keyboardNav.toggleKeyBadgeVisibility(), "hidden");
        });
        assert.strictEqual(
          container.querySelector(".pulex-footer-zone-pill") === null,
          true,
          "BottomHintsBar must unmount .pulex-footer-zone-pill when toggled back to 'hidden'"
        );
      } finally {
        localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
        keyboardNav.closeHintOverlay();
        keyboardNav.closeKeymapOverlay();
        React.act(() => {
          keyboardNav.setKeyBadgeMode("hidden");
          keyboardNav.setFocusZone("grid");
        });
      }
    });
  });

  await asyncTest("4.4 Projects sidebar .file-table-row and .project-accordion-header are HTML5-focusable during j/k stepping and Enter/h/l activation", async () => {
    await withDomShim(async () => {
      const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
      const { ProjectFilesTable } = require(path.resolve(WORKSPACE_ROOT, "src/components/ProjectFilesTable.tsx"));
      const bpCore = require("@blueprintjs/core");

      const origMount = bpCore.ResizeSensor.prototype.componentDidMount;
      const origUpdate = bpCore.ResizeSensor.prototype.componentDidUpdate;
      const origUnmount = bpCore.ResizeSensor.prototype.componentWillUnmount;
      bpCore.ResizeSensor.prototype.componentDidMount = function () {};
      bpCore.ResizeSensor.prototype.componentDidUpdate = function () {};
      bpCore.ResizeSensor.prototype.componentWillUnmount = function () {};

      const zoneEl = document.createElement("div");
      zoneEl.setAttribute("data-pulex-zone", "projects");
      document.body.appendChild(zoneEl);

      const headerBtn = document.createElement("button");
      zoneEl.appendChild(headerBtn);

      // Check real-browser HTML5 focusability on rendered .file-table-row and .project-accordion-header
      const dsSource = fs.readFileSync(
        path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx"),
        "utf8"
      );
      const accordionMatch = dsSource.match(/className="project-accordion-header"[\s\S]{0,160}>/);
      const accordionHasTabIndex = Boolean(accordionMatch && /\btabIndex\s*=/.test(accordionMatch[0]));

      const accordionDiv = document.createElement("div");
      accordionDiv.className = "project-accordion-header";
      if (accordionHasTabIndex) {
        accordionDiv.setAttribute("tabindex", "0");
      }
      let accordionClicked = 0;
      accordionDiv.addEventListener("click", () => {
        accordionClicked++;
      });
      zoneEl.appendChild(accordionDiv);

      const tableHost = document.createElement("div");
      zoneEl.appendChild(tableHost);
      const root = ReactDOMClient.createRoot(tableHost);

      const openedFiles = [];
      try {
        React.act(() => {
          root.render(
            React.createElement(ProjectFilesTable, {
              files: [
                { filePath: "C:\\logs\\alpha.csv", fileName: "alpha.csv", addedAt: 1, fileSizeBytes: 128 },
                { filePath: "C:\\logs\\beta.csv", fileName: "beta.csv", addedAt: 2, fileSizeBytes: 256 },
              ],
              onOpenFile: (f) => openedFiles.push(f.filePath),
            })
          );
        });

        const rows = zoneEl.querySelectorAll(".file-table-row");
        assert.strictEqual(rows.length, 2, "Expected 2 rendered .file-table-row elements");

        // Enforce HTML5 focusability semantics: non-native elements (div, tr) only accept .focus() if tabindex is present
        const nativeFocusable = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA"]);
        const proto = Object.getPrototypeOf(headerBtn);
        const origFocus = proto.focus;
        proto.focus = function html5Focus() {
          const tag = String(this.tagName || "").toUpperCase();
          const hasTabIndex = this.getAttribute("tabindex") !== null;
          const isFocusable =
            nativeFocusable.has(tag) ||
            hasTabIndex ||
            (tag === "A" && this.getAttribute("href") !== null);
          if (!isFocusable || this.disabled) {
            return;
          }
          return origFocus.call(this);
        };

        try {
          const stateRef = makeMockStateRef();
          keyboardNav.setFocusZone("projects");
          headerBtn.focus();

          // Step down with 'j' until we reach accordionDiv and .file-table-row
          let reachedAccordion = false;
          let reachedFirstRow = false;
          for (let step = 0; step < 15; step++) {
            keyboardNav.handleTuiKeyDown(makeKeyEvent({ key: "j" }), stateRef, {});
            if (document.activeElement === accordionDiv) {
              reachedAccordion = true;
            }
            if (document.activeElement === rows[0]) {
              reachedFirstRow = true;
              break;
            }
          }

          assert.strictEqual(
            reachedAccordion,
            true,
            ".project-accordion-header must be focusable (via tabindex) so j/k stepping can focus it in Chromium/WebView2"
          );
          assert.strictEqual(
            reachedFirstRow,
            true,
            ".file-table-row must be focusable (via tabindex) so j/k stepping can reach it in Chromium/WebView2"
          );

          // Enter on focused .file-table-row must activate row click / onOpenFile
          const enterEvt = makeKeyEvent({ key: "Enter" });
          const handledEnter = keyboardNav.handleTuiKeyDown(enterEvt, stateRef, {});
          assert.strictEqual(handledEnter, true);
          assert.strictEqual(openedFiles.length, 1);
          assert.strictEqual(openedFiles[0], "C:\\logs\\alpha.csv");

          // Focus accordionDiv and activate with Enter
          accordionDiv.focus();
          assert.strictEqual(document.activeElement, accordionDiv);
          keyboardNav.handleTuiKeyDown(makeKeyEvent({ key: "Enter" }), stateRef, {});
          assert.strictEqual(accordionClicked, 1);
        } finally {
          proto.focus = origFocus;
        }
      } finally {
        React.act(() => {
          root.unmount();
        });
        bpCore.ResizeSensor.prototype.componentDidMount = origMount;
        bpCore.ResizeSensor.prototype.componentDidUpdate = origUpdate;
        bpCore.ResizeSensor.prototype.componentWillUnmount = origUnmount;
        keyboardNav.setFocusZone("grid");
      }
    });
  });

  // =========================================================================
  // SECTION 5: Strict English-Only & Pure-Frontend Scope Hygiene
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: Strict English-Only & Pure-Frontend Scope Hygiene ---${RESET}`);

  test("5.1 Zero Vietnamese diacritical characters across all new & modified files in src/, less/, tests/", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );

    const scanDirs = ["src", "less", "tests"];
    const exts = new Set([".ts", ".tsx", ".js", ".cjs", ".less", ".scss", ".css"]);
    const violations = [];

    function walk(dir) {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (exts.has(path.extname(entry.name))) {
          const content = fs.readFileSync(full, "utf8");
          if (vnRegex.test(content)) {
            violations.push(path.relative(WORKSPACE_ROOT, full));
          }
        }
      }
    }

    for (const d of scanDirs) {
      walk(path.resolve(WORKSPACE_ROOT, d));
    }

    assert.deepStrictEqual(
      violations,
      [],
      `Found non-English (Vietnamese) characters in: ${violations.join(", ")}`
    );
  });

  // =========================================================================
  // SECTION 6: Smart TUI KeyBadge, 7-Zone Actions, Chords & Active-Zone Hints
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 6: Smart TUI KeyBadge, 7-Zone Actions, Chords & Active-Zone Hints ---${RESET}`);

  await asyncTest("6.1 <KeyBadge> defaults to 'hidden', toggles hidden <-> smart via Settings triggers button / [b], removes .pulex-badge-mode-btn, and keeps shortcuts active", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));
    const { KeyBadge } = require(path.resolve(WORKSPACE_ROOT, "src/components/KeyBadge.tsx"));
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));

    const tokensLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tuiTokens.less"), "utf8");
    const tokensCss = (await less.render(tokensLess)).css;
    assert.ok(tokensCss.includes(".pulex-key-badge"), "tuiTokens.less must define .pulex-key-badge");
    assert.ok(tokensCss.includes(".pulex-key-badge--corner"), "tuiTokens.less must define .pulex-key-badge--corner");
    assert.ok(tokensCss.includes(".pulex-key-badge.is-dimmed"), "tuiTokens.less must define .is-dimmed");
    assert.ok(tokensCss.includes(".pulex-key-badge.is-active-zone"), "tuiTokens.less must define .is-active-zone");
    assert.ok(tokensCss.includes(".pulex-hint-badge.is-active-zone-hint"), "tuiTokens.less must define .is-active-zone-hint");

    // Verify TUI_KEYMAP_SECTIONS "system" has explicit 'b' entry
    const systemSec = keyboardNav.TUI_KEYMAP_SECTIONS.find((s) => s.id === "system");
    assert.ok(systemSec, "TUI_KEYMAP_SECTIONS must include 'system' section");
    assert.ok(
      systemSec.items.some(
        (it) => it.keys === "b" && it.description === "Show / hide TUI trigger labels (in Settings)"
      ),
      "TUI_KEYMAP_SECTIONS 'system' must include explicit 'b' entry: 'Show / hide TUI trigger labels (in Settings)'"
    );
    assert.ok(
      systemSec.items.some(
        (it) => it.keys === "t" && it.description === "Toggle Light / Dark theme (in Settings)"
      ),
      "TUI_KEYMAP_SECTIONS 'system' must include explicit 't' entry"
    );

    await withDomShim(async ({ container, render, click, localStorage }) => {
      assert.strictEqual(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY, "pulex-key-badges-mode");
      assert.strictEqual(
        typeof keyboardNav.toggleKeyBadgeVisibility,
        "function",
        "keyboardNav.ts must export toggleKeyBadgeVisibility()"
      );

      // 1) Fresh default (empty or invalid localStorage) -> "hidden"
      localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
      keyboardNav.setFocusZone("grid");
      assert.strictEqual(keyboardNav.getKeyBadgeMode(), "hidden", "Fresh default must be 'hidden'");

      localStorage.setItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY, "not-a-valid-mode");
      assert.strictEqual(keyboardNav.getKeyBadgeMode(), "hidden", "Invalid localStorage value must default to 'hidden'");
      localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);

      // Render landmark, local-active, local-dimmed, and corner KeyBadges under default "hidden"
      render(
        React.createElement(
          "div",
          null,
          React.createElement(KeyBadge, { keys: "1", group: "data", scope: "landmark", corner: true }),
          React.createElement(KeyBadge, { keys: "n", zone: "projects" }),
          React.createElement(KeyBadge, { keys: "v", zone: "filter" })
        )
      );

      assert.strictEqual(
        container.querySelectorAll("kbd.pulex-key-badge").length,
        0,
        "All <KeyBadge> elements must be hidden (0 rendered) by default"
      );

      // 2) toggleKeyBadgeVisibility() and cycleKeyBadgeMode() toggle directly hidden <-> smart
      React.act(() => {
        assert.strictEqual(keyboardNav.toggleKeyBadgeVisibility(), "smart");
      });
      assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "smart");

      let kbds = container.querySelectorAll("kbd.pulex-key-badge");
      assert.strictEqual(kbds.length, 3);
      assert.strictEqual(kbds[0].getAttribute("aria-hidden"), "true");
      assert.ok(kbds[0].classList.contains("is-group-data"));
      assert.ok(kbds[0].classList.contains("pulex-key-badge--landmark"));
      assert.ok(kbds[0].classList.contains("pulex-key-badge--corner"));
      assert.strictEqual(kbds[0].classList.contains("is-dimmed"), false);

      // In smart mode while grid is focused, projects & filter local badges are dimmed
      assert.ok(kbds[1].classList.contains("is-group-data"));
      assert.ok(kbds[1].classList.contains("pulex-key-badge--local"));
      assert.ok(kbds[1].classList.contains("is-dimmed"));
      assert.ok(kbds[2].classList.contains("is-group-transform"));
      assert.ok(kbds[2].classList.contains("is-dimmed"));

      // Switching focusZone to projects highlights projects badge only
      React.act(() => {
        keyboardNav.setFocusZone("projects");
      });
      kbds = container.querySelectorAll("kbd.pulex-key-badge");
      assert.ok(kbds[1].classList.contains("is-active-zone"));
      assert.strictEqual(kbds[1].classList.contains("is-dimmed"), false);
      assert.ok(kbds[2].classList.contains("is-dimmed"));

      // cycleKeyBadgeMode() toggles directly smart -> hidden -> smart
      React.act(() => {
        assert.strictEqual(keyboardNav.cycleKeyBadgeMode(), "hidden");
      });
      assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "hidden");
      assert.strictEqual(container.querySelectorAll("kbd.pulex-key-badge").length, 0);

      React.act(() => {
        assert.strictEqual(keyboardNav.cycleKeyBadgeMode(), "smart");
      });
      assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "smart");
      assert.strictEqual(container.querySelectorAll("kbd.pulex-key-badge").length, 3);

      // setKeyBadgeMode("always") remains functional for backward compatibility, and cycling/toggling returns to "hidden"
      React.act(() => {
        keyboardNav.setKeyBadgeMode("always");
      });
      assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "always");
      kbds = container.querySelectorAll("kbd.pulex-key-badge");
      assert.strictEqual(kbds.length, 3);
      assert.ok(kbds[1].classList.contains("is-active-zone"));
      assert.ok(kbds[2].classList.contains("is-active-zone"));

      React.act(() => {
        assert.strictEqual(keyboardNav.cycleKeyBadgeMode(), "hidden");
      });
      assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "hidden");
      assert.strictEqual(container.querySelectorAll("kbd.pulex-key-badge").length, 0);

      // 3) Mount SettingsMenu + Footer under fresh default ("hidden") and verify triggers button, guide, [b]/[q], and shortcuts
      localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
      const prevMock = globalThis.__tauriMockInvoke;
      let quitCalls = 0;
      globalThis.__tauriMockInvoke = async (cmd) => {
        if (cmd === "toad:quit_app") quitCalls++;
        return { ok: true };
      };
      try {
        const stateRef = makeMockStateRef({ activity: "Settings", withViewState: true });
        keyboardNav.setFocusZone("grid");
        render(
          React.createElement(
            "div",
            null,
            React.createElement(SettingsMenu, {
              expanded: true,
              activity: "Settings",
              stateRef,
            }),
            React.createElement(BottomHintsBar, {
              appState: oneref.mutableGet(stateRef),
              stateRef,
            })
          )
        );

        // .pulex-badge-mode-btn ("Badges: Smart") must be removed and inline guide moved out of Settings
        assert.strictEqual(
          container.querySelector(".pulex-badge-mode-btn") === null,
          true,
          "SettingsMenu must remove .pulex-badge-mode-btn from .pulex-tui-guide-header"
        );
        assert.strictEqual(
          container.querySelector(".pulex-settings-tui-guide") === null,
          true,
          "SettingsMenu must no longer embed .pulex-settings-tui-guide"
        );
        const guideEntryDesc = keyboardNav.TUI_KEYMAP_SECTIONS.find((s) => s.id === "system")?.items.find(
          (item) => item.keys === "b"
        )?.description;
        assert.strictEqual(
          guideEntryDesc,
          "Show / hide TUI trigger labels (in Settings)",
          "TUI_KEYMAP_SECTIONS must display explicit 'b' entry description"
        );

        // .pulex-settings-triggers-btn sits inside .pulex-settings-actions .pulex-settings-actions-left next to Theme
        const leftCluster = container.querySelector(".pulex-settings-actions .pulex-settings-actions-left");
        assert.ok(leftCluster, ".pulex-settings-actions must contain .pulex-settings-actions-left");
        const leftBtns = leftCluster.querySelectorAll(".pulex-settings-action-btn");
        assert.strictEqual(leftBtns.length, 2, "Left cluster must contain Theme and Triggers buttons");
        assert.ok(leftBtns[0].classList.contains("pulex-settings-theme-btn"));
        assert.ok(leftBtns[1].classList.contains("pulex-settings-triggers-btn"));

        const getTriggersBtn = () => container.querySelector(".pulex-settings-triggers-btn");
        const triggersBtn = getTriggersBtn();
        assert.strictEqual(triggersBtn.textContent.trim(), "", "Triggers button must be icon-only");
        assert.strictEqual(triggersBtn.getAttribute("aria-pressed"), "false");
        assert.strictEqual(triggersBtn.getAttribute("aria-label"), "Show TUI Triggers (b)");
        assert.strictEqual(triggersBtn.getAttribute("title"), "Show TUI Triggers (b)");
        assert.ok(
          triggersBtn.querySelector(".bp4-icon-eye-off"),
          "Hidden state must render eye-off icon (.bp4-icon-eye-off)"
        );
        assert.strictEqual(triggersBtn.querySelector(".bp4-icon-eye-open") === null, true);

        // All KeyBadges & Footer zone pill hidden initially
        assert.strictEqual(container.querySelectorAll("kbd.pulex-key-badge").length, 0);
        assert.strictEqual(container.querySelector(".pulex-footer-zone-pill") === null, true);

        // Verify q and b do NOT fire when focusZone !== settings!
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "q" }), stateRef, {}),
          false,
          "'q' must NOT quit when grid is focused"
        );
        assert.strictEqual(quitCalls, 0);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "b" }), stateRef, {}),
          false,
          "'b' must NOT toggle badges when grid is focused"
        );
        assert.strictEqual(keyboardNav.getKeyBadgeMode(), "hidden");

        // Verify TUI keyboard shortcuts remain 100% functional while badgeMode === "hidden"
        let filterOpened = 0;
        let parsedCols = [];
        let rowJumps = [];
        const unregGrid = keyboardNav.registerGridNavController({
          moveCell: () => true,
          openActiveRowDetail: () => true,
          copyActiveCell: () => true,
          copyActiveRowJson: () => true,
          focusGrid: () => true,
          getActiveRowIndex: () => 2,
          moveToRow: (r) => {
            rowJumps.push(r);
            return true;
          },
          getActiveColumnId: () => "Message",
        });
        const hiddenCallbacks = {
          openFilterPanel: () => {
            filterOpened++;
          },
          parseActiveColumn: (col) => parsedCols.push(col),
        };
        try {
          // 1..4 switch zones/activities, 0 returns to grid, /, f, ?, p, gg work while hidden
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "1" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.getFocusZone(), "projects");
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "2" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.getFocusZone(), "pivot");
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "3" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.getFocusZone(), "parse");
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "4" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.getFocusZone(), "settings");
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "0" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.getFocusZone(), "grid");

          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "p" }), stateRef, hiddenCallbacks), true);
          assert.deepStrictEqual(parsedCols, ["Message"]);

          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, hiddenCallbacks), true);
          assert.deepStrictEqual(rowJumps, [0]);

          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "f" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.isHintOverlayOpen(), true);
          keyboardNav.closeHintOverlay();

          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "?" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(keyboardNav.isKeymapOverlayOpen(), true);
          keyboardNav.closeKeymapOverlay();

          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "/" }), stateRef, hiddenCallbacks), true);
          assert.strictEqual(filterOpened, 1);
          assert.strictEqual(keyboardNav.getFocusZone(), "filter");
        } finally {
          unregGrid();
          keyboardNav.closeHintOverlay();
          keyboardNav.closeKeymapOverlay();
        }

        // Focus settings zone -> pressing 'b' toggles hidden -> smart, reveals KeyBadge + Footer zone pill
        React.act(() => {
          keyboardNav.setFocusZone("settings");
        });

        let themeToggles = 0;
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t" }), stateRef, {
            toggleTheme: () => {
              themeToggles++;
            },
          }),
          true
        );
        assert.strictEqual(themeToggles, 1);

        React.act(() => {
          assert.strictEqual(
            appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "b" }), stateRef, {}),
            true
          );
        });
        assert.strictEqual(keyboardNav.getKeyBadgeMode(), "smart");
        assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "smart");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-pressed"), "true");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-label"), "Hide TUI Triggers (b)");
        assert.strictEqual(getTriggersBtn().getAttribute("title"), "Hide TUI Triggers (b)");
        assert.ok(getTriggersBtn().querySelector(".bp4-icon-eye-open"));
        assert.strictEqual(getTriggersBtn().querySelector(".bp4-icon-eye-off") === null, true);
        assert.ok(container.querySelectorAll("kbd.pulex-key-badge").length > 0, "Smart mode must reveal <KeyBadge> elements");
        assert.ok(container.querySelector(".pulex-footer-zone-pill"), "Smart mode must reveal Footer zone pill");

        // Second 'b' press hides them again
        React.act(() => {
          assert.strictEqual(
            appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "b" }), stateRef, {}),
            true
          );
        });
        assert.strictEqual(keyboardNav.getKeyBadgeMode(), "hidden");
        assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "hidden");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-pressed"), "false");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-label"), "Show TUI Triggers (b)");
        assert.strictEqual(getTriggersBtn().getAttribute("title"), "Show TUI Triggers (b)");
        assert.ok(getTriggersBtn().querySelector(".bp4-icon-eye-off"));
        assert.strictEqual(container.querySelectorAll("kbd.pulex-key-badge").length, 0);
        assert.strictEqual(container.querySelector(".pulex-footer-zone-pill") === null, true);

        // Clicking .pulex-settings-triggers-btn toggles hidden -> smart -> hidden
        click(getTriggersBtn());
        assert.strictEqual(keyboardNav.getKeyBadgeMode(), "smart");
        assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "smart");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-pressed"), "true");
        assert.ok(getTriggersBtn().querySelector(".bp4-icon-eye-open"));
        assert.ok(container.querySelectorAll("kbd.pulex-key-badge").length > 0);
        assert.ok(container.querySelector(".pulex-footer-zone-pill"));

        click(getTriggersBtn());
        assert.strictEqual(keyboardNav.getKeyBadgeMode(), "hidden");
        assert.strictEqual(localStorage.getItem("pulex-key-badges-mode"), "hidden");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-pressed"), "false");
        assert.ok(getTriggersBtn().querySelector(".bp4-icon-eye-off"));
        assert.strictEqual(container.querySelectorAll("kbd.pulex-key-badge").length, 0);
        assert.strictEqual(container.querySelector(".pulex-footer-zone-pill") === null, true);

        // ArrowRight / ArrowLeft cycle File -> View -> Help -> File
        const activeTabId = () =>
          container.querySelector('.pulex-settings-tab[aria-selected="true"]')?.getAttribute("data-settings-tab");
        assert.strictEqual(activeTabId(), "file");
        React.act(() => {
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "ArrowRight" }), stateRef, {});
        });
        assert.strictEqual(activeTabId(), "view");
        React.act(() => {
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "ArrowLeft" }), stateRef, {});
        });
        assert.strictEqual(activeTabId(), "file");

        // 'q' fires quitApp ONLY when settings is focused
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "q" }), stateRef, {}),
          true
        );
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(quitCalls, 1, "'q' in settings zone must invoke quitApp");
      } finally {
        if (prevMock === undefined) delete globalThis.__tauriMockInvoke;
        else globalThis.__tauriMockInvoke = prevMock;
        localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
        React.act(() => {
          keyboardNav.setKeyBadgeMode("hidden");
          keyboardNav.setFocusZone("grid");
        });
      }
    });
  });

  await asyncTest("6.1b KeyBadgeMode falls back to in-memory cache when localStorage.setItem throws despite stale stored value", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));

    await withDomShim(async ({ container, render, click, localStorage }) => {
      const origSetItem = localStorage.setItem;
      localStorage.setItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY, "hidden");
      keyboardNav.setKeyBadgeMode("hidden");
      keyboardNav.setFocusZone("settings");

      const stateRef = makeMockStateRef({ activity: "Settings", withViewState: true });
      render(
        React.createElement(
          "div",
          null,
          React.createElement(SettingsMenu, {
            expanded: true,
            activity: "Settings",
            stateRef,
          }),
          React.createElement(BottomHintsBar, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
          })
        )
      );

      // Simulate QuotaExceededError / read-only storage while getItem still returns stale "hidden"
      localStorage.setItem = () => {
        throw new Error("QuotaExceededError");
      };

      try {
        const getTriggersBtn = () => container.querySelector(".pulex-settings-triggers-btn");

        click(getTriggersBtn());
        assert.strictEqual(
          keyboardNav.getKeyBadgeMode(),
          "smart",
          "getKeyBadgeMode() must return fallback 'smart' when setItem fails, not stale localStorage value"
        );
        assert.strictEqual(getTriggersBtn().getAttribute("aria-pressed"), "true");
        assert.ok(container.querySelector(".pulex-footer-zone-pill"));

        // Second click must toggle back from 'smart' -> 'hidden' instead of staying stuck on 'smart'
        click(getTriggersBtn());
        assert.strictEqual(keyboardNav.getKeyBadgeMode(), "hidden");
        assert.strictEqual(getTriggersBtn().getAttribute("aria-pressed"), "false");
        assert.strictEqual(container.querySelector(".pulex-footer-zone-pill") === null, true);
      } finally {
        localStorage.setItem = origSetItem;
        localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
        React.act(() => {
          keyboardNav.setKeyBadgeMode("hidden");
          keyboardNav.setFocusZone("grid");
        });
      }
    });
  });

  await asyncTest("6.2 Grid chords (gg, G, p, {, }, gp, gf, gd, gs, gt, gT, gx) & useGridCellExpand controller methods", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));

    await withDomShim(async ({ doc }) => {
      keyboardNav.setFocusZone("grid");
      const stateRef = makeMockStateRef({ activity: "None", withViewState: true });
      const rowJumps = [];
      let lastRowJumps = 0;
      const parsedCols = [];
      let rawSqlOpens = 0;
      let firstPages = 0;
      let lastPages = 0;
      let nextTabCalls = 0;
      let prevTabCalls = 0;
      let closeTabCalls = 0;
      const chordEvents = [];

      const unsubChord = keyboardNav.subscribePendingChord((c) => chordEvents.push(c));
      const unregGrid = keyboardNav.registerGridNavController({
        moveCell: () => true,
        openActiveRowDetail: () => true,
        copyActiveCell: () => true,
        copyActiveRowJson: () => true,
        focusGrid: () => true,
        getActiveRowIndex: () => 5,
        moveToRow: (idx) => {
          rowJumps.push(idx);
          return true;
        },
        moveToLastRow: () => {
          lastRowJumps++;
          return true;
        },
        getActiveColumnId: () => "CommandLine",
      });

      const callbacks = {
        parseActiveColumn: (col) => parsedCols.push(col),
        openFilterRawSql: () => {
          rawSqlOpens++;
        },
        firstPage: () => {
          firstPages++;
        },
        lastPage: () => {
          lastPages++;
        },
        nextTab: () => {
          nextTabCalls++;
        },
        prevTab: () => {
          prevTabCalls++;
        },
        closeActiveTab: () => {
          closeTabCalls++;
        },
      };

      try {
        // g -> sets pending chord "g", then g -> moveToRow(0) and clears chord
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks), true);
        assert.strictEqual(keyboardNav.getPendingChord(), "g");
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks), true);
        assert.strictEqual(keyboardNav.getPendingChord(), null);
        assert.deepStrictEqual(rowJumps, [0]);

        // Shift+G -> moveToLastRow
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "G", shiftKey: true }), stateRef, callbacks),
          true
        );
        assert.strictEqual(lastRowJumps, 1);

        // p -> parseActiveColumn("CommandLine")
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "p" }), stateRef, callbacks), true);
        assert.deepStrictEqual(parsedCols, ["CommandLine"]);

        // { and } -> firstPage and lastPage
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "{", shiftKey: true }), stateRef, callbacks),
          true
        );
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "}", shiftKey: true }), stateRef, callbacks),
          true
        );
        assert.strictEqual(firstPages, 1);
        assert.strictEqual(lastPages, 1);

        // g p -> parseActiveColumn
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "p" }), stateRef, callbacks);
        assert.deepStrictEqual(parsedCols, ["CommandLine", "CommandLine"]);

        // g f -> openFilterRawSql
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "f" }), stateRef, callbacks);
        assert.strictEqual(rawSqlOpens, 1);

        // g d -> open & focus projects
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "d" }), stateRef, callbacks);
        assert.strictEqual(keyboardNav.getFocusZone(), "projects");
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "DataSource");

        // g s -> open & focus settings
        keyboardNav.setFocusZone("grid");
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks);
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "s" }), stateRef, callbacks);
        assert.strictEqual(keyboardNav.getFocusZone(), "settings");
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "Settings");

        // g t / g T / g x -> nextTab / prevTab / closeActiveTab
        keyboardNav.setFocusZone("grid");
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks), true);
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t" }), stateRef, callbacks), true);
        assert.strictEqual(nextTabCalls, 1);

        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks), true);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "T", shiftKey: true }), stateRef, callbacks),
          true
        );
        assert.strictEqual(prevTabCalls, 1);

        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks), true);
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "x" }), stateRef, callbacks), true);
        assert.strictEqual(closeTabCalls, 1);

        // g-chord must be ignored inside editable <input>
        const inputEl = doc.createElement("input");
        doc.body.appendChild(inputEl);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g", target: inputEl }), stateRef, callbacks),
          false
        );
        assert.strictEqual(keyboardNav.getPendingChord(), null);
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t", target: inputEl }), stateRef, callbacks),
          false
        );
        assert.strictEqual(nextTabCalls, 1);

        // Esc cancels pending chord before closing panels
        keyboardNav.setFocusZone("grid");
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks);
        assert.strictEqual(keyboardNav.getPendingChord(), "g");
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, callbacks), true);
        assert.strictEqual(keyboardNav.getPendingChord(), null);

        // Unrelated key cancels pending chord cleanly
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, callbacks);
        assert.strictEqual(keyboardNav.getPendingChord(), "g");
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "z" }), stateRef, callbacks);
        assert.strictEqual(keyboardNav.getPendingChord(), null);
        assert.ok(chordEvents.includes("g") && chordEvents.includes(null));
      } finally {
        unsubChord();
        unregGrid();
        keyboardNav.setFocusZone("grid");
      }
    });

    // Verify useGridCellExpand.ts source exposes moveToRow, moveToLastRow, getActiveColumnId skipping _expand
    const expandSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/grid/useGridCellExpand.ts"),
      "utf8"
    );
    assert.ok(expandSrc.includes("moveToRow:") && expandSrc.includes("moveToLastRow:") && expandSrc.includes("getActiveColumnId:"));
    assert.ok(expandSrc.includes('colDef.id !== "_expand"'), "getActiveColumnId must skip frozen _expand column");
  });

  await asyncTest("6.3 registerZoneActions & inline badges across Projects, Pivot, Parse, Filter, and Detail zones", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));
    const { PivotSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/PivotSidebar.tsx"));
    const { ParseSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx"));
    const { FilterEditor } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"));
    const { EventDetailSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/EventDetailSidebar.tsx"));

    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["msg", "host", "empty_col"], {
      msg: { displayName: "msg", columnType: strType },
      host: { displayName: "host", columnType: strType },
      empty_col: { displayName: "empty_col", columnType: strType },
    });

    // 1) Projects zone: badges 1, n, r, s and zone actions n, r, s, /
    await withDomShim(async ({ doc, container, render }) => {
      const bpCore = require("@blueprintjs/core");
      const origMount = bpCore.ResizeSensor.prototype.componentDidMount;
      const origUpdate = bpCore.ResizeSensor.prototype.componentDidUpdate;
      const origUnmount = bpCore.ResizeSensor.prototype.componentWillUnmount;
      bpCore.ResizeSensor.prototype.componentDidMount = function () {};
      bpCore.ResizeSensor.prototype.componentDidUpdate = function () {};
      bpCore.ResizeSensor.prototype.componentWillUnmount = function () {};

      const toadviewerPath = path.resolve(WORKSPACE_ROOT, "src/toadviewer.ts");
      const prevToadviewer = require.cache[toadviewerPath];
      require.cache[toadviewerPath] = {
        id: toadviewerPath,
        filename: toadviewerPath,
        loaded: true,
        exports: { actions: require(path.resolve(WORKSPACE_ROOT, "src/actions.ts")) },
      };
      try {
        const { DataSourceSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx"));
        keyboardNav.setKeyBadgeMode("smart");
        keyboardNav.setFocusZone("projects");
        const stateRef = makeMockStateRef({ activity: "DataSource" });
        render(React.createElement(DataSourceSidebar, { expanded: true, stateRef }));

        const badgeKeys = container.querySelectorAll("kbd.pulex-key-badge").map((el) => el.textContent.trim());
        for (const expected of ["1", "n", "s"]) {
          assert.ok(badgeKeys.includes(expected), `Projects sidebar must render <KeyBadge keys="${expected}">`);
        }

        // 's' focuses project search input
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "s" }), stateRef, {}), true);
        const searchInput = container.querySelector(".project-search-input input");
        assert.strictEqual(doc.activeElement, searchInput, "'s' in projects zone must focus search input");

        // 'r' triggers workspace refresh cleanly
        doc.activeElement = doc.body;
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "r" }), stateRef, {}), true);

        // 'n' opens New Project dialog
        React.act(() => {
          assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "n" }), stateRef, {}), true);
        });
        React.act(() => {
          keyboardNav.setFocusZone("grid");
        });
      } finally {
        bpCore.ResizeSensor.prototype.componentDidMount = origMount;
        bpCore.ResizeSensor.prototype.componentDidUpdate = origUpdate;
        bpCore.ResizeSensor.prototype.componentWillUnmount = origUnmount;
        if (prevToadviewer) require.cache[toadviewerPath] = prevToadviewer;
        else delete require.cache[toadviewerPath];
        keyboardNav.setKeyBadgeMode("hidden");
        keyboardNav.setFocusZone("grid");
      }
    });

    // 2) Pivot zone: unified Columns panel (<= 3 tabs, zero Additional properties / Displayed columns) & full control coverage
    await withDomShim(async ({
      doc,
      container,
      render,
      click,
      toggleCheckbox,
      setInputValue,
      dispatchElKey,
      dispatchWindowMouse,
      flushRaf,
      localStorage,
    }) => {
      localStorage.removeItem("pulex:colSelectorWidths:v1");
      keyboardNav.setKeyBadgeMode("smart");
      keyboardNav.setFocusZone("pivot");
      const intType = reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName;
      const pivotSchema = new reltab.Schema(reltab.DuckDBDialect, ["msg", "host", "bytes"], {
        msg: { displayName: "msg", columnType: strType },
        host: { displayName: "host", columnType: strType },
        bytes: { displayName: "bytes", columnType: intType },
      });
      const vp = new ViewParams({
        displayColumns: ["msg"],
        showColumnHistograms: false,
        showRoot: false,
      });
      const vs = new ViewState({
        baseSchema: pivotSchema,
        viewParams: vp,
        initialViewParams: vp,
      });
      const stateRef = oneref.mkRef(new AppState({ activity: "Pivot", viewState: vs }));
      const { DndProvider } = require("react-dnd");
      const { HTML5Backend } = require("react-dnd-html5-backend");
      const { createDragDropManager } = require("dnd-core");
      const dndManager = createDragDropManager(HTML5Backend);

      function PivotHarness({ targetSchema, targetStateRef }) {
        const [appState, setAppState] = React.useState(() => oneref.mutableGet(targetStateRef));
        React.useEffect(() => {
          setAppState(oneref.mutableGet(targetStateRef));
          const listenerId = oneref.addStateChangeListener(targetStateRef, () => {
            setAppState(oneref.mutableGet(targetStateRef));
          });
          return () => {
            oneref.removeStateChangeListener(targetStateRef, listenerId);
          };
        }, [targetStateRef]);
        const curVp = appState.viewState?.viewParams || vp;
        return React.createElement(
          DndProvider,
          { manager: dndManager },
          React.createElement(PivotSidebar, {
            expanded: true,
            schema: targetSchema,
            viewParams: curVp,
            delayedCalcMode: false,
            embedded: false,
            stateRef: targetStateRef,
          })
        );
      }

      render(React.createElement(PivotHarness, { targetSchema: pivotSchema, targetStateRef: stateRef }));

      // Structural assertions: unified Columns panel, zero Additional properties / Displayed columns, <= 3 tabs
      assert.ok(container.querySelector(".pulex-columns-panel"), "PivotSidebar must render unified .pulex-columns-panel");
      assert.strictEqual(container.querySelector(".addl-col-props"), null, "Separate .addl-col-props section must be removed");
      assert.strictEqual(container.querySelector("#ColumnPropTabs"), null, "Legacy #ColumnPropTabs must be removed");
      assert.strictEqual(/additional properties/i.test(container.textContent), false, "Additional properties text must be absent");
      assert.strictEqual(/displayed columns/i.test(container.textContent), false, "Displayed columns text must be absent");
      assert.strictEqual(container.querySelector(".pulex-columns-options-strip"), null, "Removed .pulex-columns-options-strip must be absent");
      assert.strictEqual(/column histograms/i.test(container.textContent), false, "Column histograms text must be absent");
      assert.strictEqual(/global totals row/i.test(container.textContent), false, "Global totals row text must be absent");

      assert.strictEqual(container.querySelector("#ColumnsPanelTabs"), null, "#ColumnsPanelTabs must be removed");
      assert.strictEqual(container.querySelectorAll('[role="tab"]').length, 0, "Unified Columns panel must render zero tabs");
      assert.strictEqual(/pivot & sort/i.test(container.textContent), false, "Pivot & Sort text must be absent");
      assert.strictEqual(/agg & format/i.test(container.textContent), false, "Agg & Format text must be absent");
      assert.strictEqual(/pivot columns/i.test(container.textContent), false, "Pivot columns text must be absent");
      assert.strictEqual(/sort columns/i.test(container.textContent), false, "Sort columns text must be absent");
      assert.strictEqual(/aggregation functions/i.test(container.textContent), false, "Aggregation functions text must be absent");
      assert.strictEqual(/format properties/i.test(container.textContent), false, "Format properties text must be absent");

      const badgeKeys = container.querySelectorAll("kbd.pulex-key-badge").map((el) => el.textContent.trim());
      for (const expected of ["s", "a", "u"]) {
        assert.ok(badgeKeys.includes(expected), `Pivot sidebar must render <KeyBadge keys="${expected}">`);
      }
      assert.strictEqual(badgeKeys.includes("h"), false, "Removed 'h' badge must be absent");
      assert.strictEqual(badgeKeys.includes("g"), false, "Removed 'g' badge must be absent");
      assert.strictEqual(badgeKeys.includes("←/→"), false, "Removed '←/→' badge must be absent");

      const getVp = () => oneref.mutableGet(stateRef).viewState.viewParams;
      const getRowIds = () =>
        container.querySelectorAll(".column-selector-body tbody tr").map((tr) => tr.getAttribute("id"));

      // Enterprise Live mode ON by default + crisp Type badges + unified sticky-header table
      const rtBtn = container.querySelector('button[aria-label="Realtime sync"]');
      assert.ok(rtBtn, "Realtime sync toggle button must render");
      assert.strictEqual(rtBtn.getAttribute("aria-pressed"), "true", "Live mode must be enabled by default");
      assert.ok(rtBtn.textContent.includes("Live"), "Live toggle button must display Live label");
      assert.strictEqual(container.querySelectorAll(".column-selector-table").length, 1, "Single unified table must be rendered");
      assert.strictEqual(container.querySelector("#col-row-msg .col-type-badge").textContent.trim(), "STR");
      assert.strictEqual(container.querySelector("#col-row-bytes .col-type-badge").textContent.trim(), "INT");

      // Removed 'h' and 'g' options must NOT toggle showColumnHistograms or showRoot
      React.act(() => {
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "h" }), stateRef, {});
      });
      assert.strictEqual(getVp().showColumnHistograms, false);
      assert.strictEqual(getVp().showRoot, false);

      // Column search/jump ('s' shortcut + typing + Enter cycle + Escape clear)
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "s" }), stateRef, {}), true);
      });
      const searchInput = container.querySelector("#pulex-col-selector-search");
      assert.strictEqual(doc.activeElement, searchInput);
      setInputValue(searchInput, "s");
      assert.strictEqual(container.querySelector(".col-search-count").textContent.trim(), "1/3");
      assert.ok(container.querySelector("#col-row-msg").classList.contains("is-search-target"));
      dispatchElKey(searchInput, "Enter");
      assert.strictEqual(container.querySelector(".col-search-count").textContent.trim(), "2/3");
      assert.ok(container.querySelector("#col-row-host").classList.contains("is-search-target"));
      dispatchElKey(searchInput, "Escape");
      assert.strictEqual(searchInput.value, "");
      assert.strictEqual(container.querySelector(".is-search-target"), null);
      doc.activeElement = doc.body;

      // 'a' selects all, 'u' selects none immediately in Live mode, and 's' focuses search
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "a" }), stateRef, {}), true);
      });
      assert.ok(container.querySelector(".column-selector-bulk-count").textContent.includes("3/3"));
      assert.deepStrictEqual(getVp().displayColumns, ["msg", "host", "bytes"]);

      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "u" }), stateRef, {}), true);
      });
      assert.ok(container.querySelector(".column-selector-bulk-count").textContent.includes("0/3"));
      assert.deepStrictEqual(getVp().displayColumns, []);

      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "s" }), stateRef, {}), true);
      });
      assert.strictEqual(doc.activeElement, searchInput);
      doc.activeElement = doc.body;

      // All / None buttons + All columns header checkbox immediately update main grid in Live mode
      click(container.querySelector('button[aria-label="Show all columns"]'));
      assert.ok(container.querySelector(".column-selector-bulk-count").textContent.includes("3/3"));
      assert.deepStrictEqual(getVp().displayColumns, ["msg", "host", "bytes"]);

      const allColsCheckbox = container.querySelector('input[aria-label="Show or hide all columns"]');
      toggleCheckbox(allColsCheckbox);
      assert.ok(container.querySelector(".column-selector-bulk-count").textContent.includes("0/3"));
      assert.deepStrictEqual(getVp().displayColumns, []);
      toggleCheckbox(allColsCheckbox);
      assert.ok(container.querySelector(".column-selector-bulk-count").textContent.includes("3/3"));
      assert.deepStrictEqual(getVp().displayColumns, ["msg", "host", "bytes"]);

      // Live inline Move down / Move up / Top + keyed <tr> DOM reordering + boundary focus preservation
      assert.deepStrictEqual(getRowIds(), ["col-row-msg", "col-row-host", "col-row-bytes"]);
      click(container.querySelector('button[aria-label="Move down: msg"]'));
      assert.deepStrictEqual(getVp().displayColumns, ["host", "msg", "bytes"]);
      assert.deepStrictEqual(getRowIds(), ["col-row-host", "col-row-msg", "col-row-bytes"]);
      assert.ok(
        container.querySelector('[role="status"]').textContent.includes("Moved column msg to position 2 of 3")
      );

      click(container.querySelector('button[aria-label="Move up: msg"]'));
      assert.deepStrictEqual(getVp().displayColumns, ["msg", "host", "bytes"]);
      assert.deepStrictEqual(getRowIds(), ["col-row-msg", "col-row-host", "col-row-bytes"]);
      await flushRaf();
      assert.strictEqual(
        doc.activeElement,
        container.querySelector('button[aria-label="Move down: msg"]'),
        "Moving to position 1 must shift focus to Move down button when Move up/Top disable"
      );

      // Uncheck Show on bytes updates immediately, then Top on unshown bytes checks Show and puts it first immediately
      toggleCheckbox(container.querySelector('input[aria-label="Show column bytes"]'));
      assert.deepStrictEqual(getVp().displayColumns, ["msg", "host"]);
      click(container.querySelector('button[aria-label="Move to top: bytes"]'));
      assert.deepStrictEqual(getVp().displayColumns, ["bytes", "msg", "host"]);
      assert.deepStrictEqual(getRowIds(), ["col-row-bytes", "col-row-msg", "col-row-host"]);

      // Toggle Pivot & 3-state Sort button (= -> ↑ -> ↓ -> =) immediately update main viewParams
      toggleCheckbox(container.querySelector('input[aria-label="Pivot by column msg"]'));
      toggleCheckbox(container.querySelector('input[aria-label="Pivot by column host"]'));
      assert.deepStrictEqual(getVp().vpivots, ["msg", "host"]);

      const getSortBtn = (cid) => container.querySelector(`#col-row-${cid} .colSel-sort-btn`);
      const msgSortBtn = getSortBtn("msg");
      const bytesSortBtn = getSortBtn("bytes");
      assert.ok(msgSortBtn && bytesSortBtn, "3-state Sort buttons must render for columns");
      assert.strictEqual(msgSortBtn.textContent.trim(), "=");
      assert.strictEqual(msgSortBtn.getAttribute("data-sort-state"), "none");
      assert.strictEqual(
        container.querySelector('input[aria-label="Sort by column msg"]'),
        null,
        "Legacy sort checkbox must be replaced by unified 3-state sort button"
      );

      click(msgSortBtn);
      click(bytesSortBtn);
      assert.deepStrictEqual(getVp().sortKey, [["msg", true], ["bytes", true]]);
      assert.strictEqual(getSortBtn("msg").textContent.trim(), "↑");
      assert.strictEqual(getSortBtn("msg").getAttribute("data-sort-state"), "asc");

      click(getSortBtn("msg"));
      assert.deepStrictEqual(getVp().sortKey, [["msg", false], ["bytes", true]]);
      assert.strictEqual(getSortBtn("msg").textContent.trim(), "↓");
      assert.strictEqual(getSortBtn("msg").getAttribute("data-sort-state"), "desc");

      click(getSortBtn("msg"));
      assert.deepStrictEqual(getVp().sortKey, [["bytes", true]]);
      assert.strictEqual(getSortBtn("msg").textContent.trim(), "=");
      assert.strictEqual(getSortBtn("msg").getAttribute("data-sort-state"), "none");

      click(getSortBtn("bytes"));
      click(getSortBtn("bytes"));
      assert.deepStrictEqual(getVp().sortKey, []);
      assert.strictEqual(getSortBtn("bytes").textContent.trim(), "=");

      // Adjustable column widths via mouse drag, keyboard arrows, and Reset widths button
      const typeCol = container.querySelector('col[data-col-key="colType"]');
      const typeResizeHandle = container.querySelector('[aria-label="Resize Type column"]');
      assert.ok(typeCol && typeResizeHandle, "Resizable <col> and handle must exist");
      assert.strictEqual(typeCol.style.width, "56px");
      React.act(() => {
        typeResizeHandle.dispatchEvent(
          new globalThis.MouseEvent("mousedown", { clientX: 100, bubbles: true, cancelable: true })
        );
      });
      dispatchWindowMouse("mousemove", { clientX: 140 });
      dispatchWindowMouse("mouseup", { clientX: 140 });
      assert.strictEqual(typeCol.style.width, "96px", "Dragging resize handle must widen Type column");

      const nameCol = container.querySelector('col[data-col-key="colName"]');
      const nameResizeHandle = container.querySelector('[aria-label="Resize Column column"]');
      dispatchElKey(nameResizeHandle, "ArrowRight", { shiftKey: true });
      assert.strictEqual(nameCol.style.width, "164px", "Shift+ArrowRight must widen Column width by 24px");
      dispatchElKey(nameResizeHandle, "Home");
      assert.strictEqual(nameCol.style.width, "auto", "Home must reset Column width back to auto");

      const resetWidthsBtn = container.querySelector('button[aria-label="Reset column widths"]');
      assert.ok(resetWidthsBtn, "Reset column widths button must appear when custom widths exist");
      click(resetWidthsBtn);
      assert.strictEqual(typeCol.style.width, "56px", "Reset widths must restore default column widths");

      // Optional Staged mode when toggling Live OFF
      click(rtBtn);
      assert.strictEqual(rtBtn.getAttribute("aria-pressed"), "false");
      assert.ok(rtBtn.textContent.includes("Staged"));
      click(container.querySelector('button[aria-label="Hide all columns"]'));
      assert.deepStrictEqual(getVp().displayColumns, ["bytes", "msg", "host"], "Staged mode must defer applying until Apply");
      assert.ok(container.textContent.includes("Staged changes pending. Apply or Revert."));
      click(container.querySelector('button[aria-label="Revert staged column changes"]'));
      assert.ok(container.querySelector(".column-selector-bulk-count").textContent.includes("3/3"));
      click(container.querySelector('button[aria-label="Hide all columns"]'));
      click(container.querySelector('button[aria-label="Apply staged column changes"]'));
      assert.deepStrictEqual(getVp().displayColumns, []);

      // Empty-schema safety check in unified ColumnSelector
      const emptySchema = new reltab.Schema(reltab.DuckDBDialect, [], {});
      const emptyVp = new ViewParams();
      const emptyVs = new ViewState({
        baseSchema: emptySchema,
        viewParams: emptyVp,
        initialViewParams: emptyVp,
      });
      const emptyStateRef = oneref.mkRef(new AppState({ activity: "Pivot", viewState: emptyVs }));
      render(React.createElement(PivotHarness, { targetSchema: emptySchema, targetStateRef: emptyStateRef }));
      assert.strictEqual(container.querySelectorAll('[role="tab"]').length, 0);
      assert.ok(container.textContent.includes("No columns available in the current dataset."));

      keyboardNav.setFocusZone("grid");
    });

    // 3) Parse zone: badges v, g, Esc, u, s, ,, ., t, r, Ctrl+↵ and zone actions (g -> Regex without chord, v -> Visual, u -> Rules, ,/. -> samples, t -> test, r -> reset)
    await withDomShim(async ({ doc, container, render }) => {
      keyboardNav.setKeyBadgeMode("smart");
      keyboardNav.setFocusZone("parse");
      const mockDataView = {
        schema,
        rawData: [
          { msg: "user=alice action=login", host: "srv1", empty_col: null },
          { msg: "user=bob action=logout", host: "srv2", empty_col: null },
        ],
        getLength: () => 2,
        getItemCount: () => 2,
        getItem: (i) =>
          i === 0
            ? { msg: "user=alice action=login", host: "srv1", empty_col: null }
            : { msg: "user=bob action=logout", host: "srv2", empty_col: null },
      };
      const vp = new ViewParams({ displayColumns: ["msg", "host"] });
      const vs = new ViewState({
        baseSchema: schema,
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

      const badgeKeys = container.querySelectorAll("kbd.pulex-key-badge").map((el) => el.textContent.trim());
      for (const expected of ["v", "g", "Esc", "u", "s", ",", ".", "t", "r", "Ctrl+↵"]) {
        assert.ok(badgeKeys.includes(expected), `Parse sidebar must render <KeyBadge keys="${expected}">`);
      }

      // 'u' toggles Rules popover
      assert.strictEqual(container.querySelector("#minimalRulesPopover"), null);
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "u" }), stateRef, {}), true);
      });
      assert.ok(container.querySelector("#minimalRulesPopover"), "'u' in parse zone must open Rules popover");
      React.act(() => {
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "u" }), stateRef, {});
      });

      // '.' and ',' step sample index
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "." }), stateRef, {}), true);
      });
      assert.ok(container.textContent.includes("Row 2 of 2"));
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "," }), stateRef, {}), true);
      });
      assert.ok(container.textContent.includes("Row 1 of 2"));

      // 'g' switches to Regex mode WITHOUT starting a g-chord, 'v' returns to Visual mode
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, {}), true);
      });
      assert.strictEqual(keyboardNav.getPendingChord(), null, "'g' in parse must not start g-chord");
      assert.strictEqual(container.querySelector("#ntab-adv").classList.contains("is-active"), true);
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "v" }), stateRef, {}), true);
      });
      assert.strictEqual(container.querySelector("#ntab-simple").classList.contains("is-active"), true);

      // 's' (deep scan), 't' (test), 'r' (reset) execute cleanly
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "s" }), stateRef, {}), true);
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "t" }), stateRef, {}), true);
      });
      await new Promise((r) => setTimeout(r, 70));
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "r" }), stateRef, {}), true);
      });
      keyboardNav.setFocusZone("grid");
    });

    // 4) Filter zone: badges v, s, a, c, l, Ctrl+↵ and zone actions v, s, a, c, l, m
    await withDomShim(async ({ doc, container, render }) => {
      keyboardNav.setKeyBadgeMode("smart");
      keyboardNav.setFocusZone("filter");
      const vp = new ViewParams();
      const vs = new ViewState({
        baseSchema: schema,
        queryView: { rowCount: 10, baseRowCount: 10, filterRowCount: 10 },
        viewParams: vp,
        initialViewParams: vp,
      });
      const stateRef = oneref.mkRef(new AppState({ activity: "None", viewState: vs }));
      let liveStates = [];
      let maximizeCalls = 0;
      let queryChanges = 0;

      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema,
          filterExp: new reltab.FilterExp(),
          liveUpdate: false,
          onToggleLiveUpdate: (val) => liveStates.push(val),
          onToggleMaximize: () => {
            maximizeCalls++;
          },
          onQueryChange: () => {
            queryChanges++;
          },
          onCancel: () => {},
          onApply: () => {},
          onDone: () => {},
        })
      );

      const badgeKeys = container.querySelectorAll("kbd.pulex-key-badge").map((el) => el.textContent.trim());
      for (const expected of ["v", "s", "a", "c", "l", "Ctrl+↵"]) {
        assert.ok(badgeKeys.includes(expected), `FilterEditor must render <KeyBadge keys="${expected}">`);
      }

      // 'a' adds root rule, 'l' toggles live update, 'm' toggles maximize, 'c' clears, 's' switches to Raw SQL, 'v' back to Tree View
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "a" }), stateRef, {}), true);
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "l" }), stateRef, {}), true);
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "m" }), stateRef, {}), true);
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "c" }), stateRef, {}), true);
      });
      assert.ok(queryChanges >= 2, "'a' and 'c' must emit filter query updates");
      assert.deepStrictEqual(liveStates, [true]);
      assert.strictEqual(maximizeCalls, 1);

      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "s" }), stateRef, {}), true);
      });
      assert.ok(container.querySelector(".filter-raw-sql-textarea"), "'s' in filter zone must switch to Raw SQL");
      doc.activeElement = doc.body;
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "v" }), stateRef, {}), true);
      });
      assert.strictEqual(container.querySelector(".filter-raw-sql-textarea"), null, "'v' in filter zone must switch to Tree View");
      keyboardNav.setFocusZone("grid");
    });

    // 5) Detail zone: badges /, y, e, Esc and zone actions /, y, e
    await withDomShim(async ({ doc, container, render }) => {
      keyboardNav.setKeyBadgeMode("smart");
      const copiedPayloads = [];
      const stateRef = makeMockStateRef({ activity: "None" });
      render(
        React.createElement(EventDetailSidebar, {
          schema,
          rowData: { msg: "hello", host: "srv1", empty_col: null },
          rowIndex: 0,
          onClose: () => {},
          clipboard: { writeText: (txt) => copiedPayloads.push(txt) },
        })
      );

      assert.strictEqual(keyboardNav.getFocusZone(), "detail");
      const badgeKeys = container.querySelectorAll("kbd.pulex-key-badge").map((el) => el.textContent.trim());
      for (const expected of ["/", "y", "e", "Esc"]) {
        assert.ok(badgeKeys.includes(expected), `EventDetailSidebar must render <KeyBadge keys="${expected}">`);
      }

      // 'e' toggles hideEmptyFields (3/3 -> 2/3)
      assert.strictEqual(container.querySelector(".event-detail-count-badge").textContent.trim(), "3 / 3");
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "e" }), stateRef, {}), true);
      });
      assert.strictEqual(container.querySelector(".event-detail-count-badge").textContent.trim(), "2 / 3");

      // 'y' copies all fields as JSON
      React.act(() => {
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "y" }), stateRef, {}), true);
      });
      assert.strictEqual(copiedPayloads.length, 1);
      assert.ok(copiedPayloads[0].includes('"msg": "hello"'));

      // '/' focuses EventDetail search input (and does NOT open Filter!)
      let filterOpened = 0;
      React.act(() => {
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "/" }), stateRef, {
            openFilterPanel: () => {
              filterOpened++;
            },
          }),
          true
        );
      });
      assert.strictEqual(filterOpened, 0, "'/' in detail zone must focus detail search, not Filter");
      assert.strictEqual(container.querySelector(".event-detail-search-input input"), doc.activeElement);
      keyboardNav.setKeyBadgeMode("hidden");
      keyboardNav.setFocusZone("grid");
    });
  });

  await asyncTest("6.4 <KeyHintOverlay> prioritizes active-zone targets with 1-char home-row codes & maintains strict prefix-free invariant", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { KeyHintOverlay } = require(path.resolve(WORKSPACE_ROOT, "src/components/KeyHintOverlay.tsx"));

    await withDomShim(async ({ doc, container, render }) => {
      keyboardNav.closeHintOverlay();
      keyboardNav.setFocusZone("pivot");

      // Place 18 background controls BEFORE 4 active-zone (pivot) controls in DOM order
      const bgZone = doc.createElement("div");
      bgZone.setAttribute("data-pulex-zone", "projects");
      for (let i = 0; i < 18; i++) {
        const b = doc.createElement("button");
        b.textContent = `Bg${i}`;
        bgZone.appendChild(b);
      }
      doc.body.appendChild(bgZone);

      const pivotZone = doc.createElement("div");
      pivotZone.setAttribute("data-pulex-zone", "pivot");
      for (let i = 0; i < 4; i++) {
        const b = doc.createElement("button");
        b.textContent = `Pivot${i}`;
        pivotZone.appendChild(b);
      }
      doc.body.appendChild(pivotZone);

      render(React.createElement(KeyHintOverlay));
      React.act(() => {
        keyboardNav.openHintOverlay();
      });

      const badges = container.querySelectorAll(".pulex-hint-badge");
      assert.strictEqual(badges.length, 22);

      // First 4 badges MUST belong to active zone (pivot) with .is-active-zone-hint and 1-char home-row codes
      const activeBadges = badges.slice(0, 4);
      const activeCodes = activeBadges.map((b) => b.textContent.trim());
      assert.deepStrictEqual(activeCodes, ["a", "s", "d", "f"], "Active-zone targets must receive home-row 1-char codes first");
      for (const b of activeBadges) {
        assert.ok(b.classList.contains("is-active-zone-hint"), "Active-zone hint badge must have .is-active-zone-hint");
        assert.ok(b.classList.contains("pulex-hint-group-transform"));
      }
      for (const b of badges.slice(4)) {
        assert.strictEqual(b.classList.contains("is-active-zone-hint"), false, "Background hint badge must not have .is-active-zone-hint");
      }

      // All 22 codes must remain strictly unique and prefix-free
      const allCodes = badges.map((b) => b.textContent.trim());
      assert.strictEqual(new Set(allCodes).size, 22);
      const sorted = allCodes.slice().sort();
      for (let i = 0; i < sorted.length - 1; i++) {
        assert.strictEqual(
          sorted[i + 1].startsWith(sorted[i]),
          false,
          `Prefix collision in KeyHintOverlay: "${sorted[i]}" vs "${sorted[i + 1]}"`
        );
      }

      keyboardNav.closeHintOverlay();
      keyboardNav.setFocusZone("grid");
    });
  });

  await asyncTest("6.5 <BottomHintsBar> & <Footer> landmark badges (/, [, ]), dynamic ZONE_CONTEXT_HINTS, pending g… chord, and <ActivityBar> corner badges", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));
    const { Footer } = require(path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"));
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));

    await withDomShim(async ({ container, render }) => {
      keyboardNav.setKeyBadgeMode("smart");
      keyboardNav.setFocusZone("grid");

      // Check ActivityBar corner landmark badges 1, 2, 3, /, 4
      const stateRef = makeMockStateRef({
        activity: "None",
        withViewState: true,
        queryView: { rowCount: 2500, baseRowCount: 2500, filterRowCount: 2500 },
        currentPage: 2,
        pageSize: 1000,
      });

      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      const cornerBadges = container.querySelectorAll("kbd.pulex-key-badge--corner.pulex-key-badge--landmark");
      assert.deepStrictEqual(
        cornerBadges.map((b) => b.textContent.trim()),
        ["1", "2", "3", "/", "4"],
        "ActivityBar must render corner landmark badges 1, 2, 3, /, 4"
      );

      // Render Footer (FilterDrawer) + BottomHintsBar
      let footerCtrl = null;
      render(
        React.createElement(
          "div",
          null,
          React.createElement(Footer, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
            registerFooterControl: (ctrl) => {
              footerCtrl = ctrl;
            },
          }),
          React.createElement(BottomHintsBar, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
          })
        )
      );

      const landmarkKeys = container
        .querySelectorAll(".pulex-bottom-hints-bar kbd.pulex-key-badge--landmark")
        .map((b) => b.textContent.trim());
      for (const expected of ["/", "[", "]"]) {
        assert.ok(landmarkKeys.includes(expected), `BottomHintsBar must render landmark KeyBadge "${expected}"`);
      }
      assert.strictEqual(typeof footerCtrl?.openRawSql, "function", "FooterControl must expose openRawSql");

      // Verify ZONE_CONTEXT_HINTS across all 7 zones
      const zones = ["grid", "projects", "pivot", "parse", "settings", "filter", "detail"];
      for (const z of zones) {
        React.act(() => {
          keyboardNav.setFocusZone(z);
        });
        const hintEl = container.querySelector(".pulex-footer-zone-hint");
        assert.ok(hintEl, `BottomHintsBar must render .pulex-footer-zone-hint for zone=${z}`);
        assert.strictEqual(hintEl.textContent.trim(), keyboardNav.ZONE_CONTEXT_HINTS[z]);
      }

      // Pending 'g' chord switches hint text to .pulex-footer-chord-badge ("g…") and Esc clears it
      React.act(() => {
        keyboardNav.setFocusZone("grid");
      });
      React.act(() => {
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "g" }), stateRef, {});
      });
      const chordBadge = container.querySelector(".pulex-footer-chord-badge");
      assert.ok(chordBadge, "BottomHintsBar must show .pulex-footer-chord-badge while chord is pending");
      assert.strictEqual(chordBadge.textContent.trim(), "g…");
      assert.strictEqual(container.querySelector(".pulex-footer-zone-hint") === null, true);

      React.act(() => {
        appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "Escape" }), stateRef, {});
      });
      assert.strictEqual(container.querySelector(".pulex-footer-chord-badge") === null, true);
      assert.ok(container.querySelector(".pulex-footer-zone-hint"));
      React.act(() => {
        keyboardNav.setKeyBadgeMode("hidden");
        keyboardNav.setFocusZone("grid");
      });
    });
  });

  // =========================================================================
  // SECTION 7: Vertical ActivityBar Filter Quick-Toggle, Footer Sync & LESS
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 7: Vertical ActivityBar Filter Quick-Toggle, Footer Sync & LESS ---${RESET}`);

  await asyncTest("7.1 <ActivityBar> renders .filter-activity-btn below Parse with icon='filter', KeyBadge '/', .bp4-active sync, and no activity mutation", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));

    await withDomShim(async ({ container, render, click, localStorage }) => {
      localStorage.removeItem(keyboardNav.KEY_BADGE_MODE_STORAGE_KEY);
      keyboardNav.setKeyBadgeMode("hidden");

      const mockDataView = { getLength: () => 1, getItem: () => ({ msg: "ok" }) };
      const stateRef = makeMockStateRef({
        activity: "Pivot",
        withViewState: true,
        dataView: mockDataView,
      });

      let toggleCalls = 0;
      const onToggleFilter = () => {
        toggleCalls++;
      };

      render(
        React.createElement(ActivityBar, {
          activity: "Pivot",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
          filterOpen: false,
          onToggleFilter,
        })
      );

      const bar = container.querySelector(".activityBar");
      assert.ok(bar, "ActivityBar must render .activityBar");

      // Placement: direct child right below .parse-activity-btn and before bottom Settings wrapper
      const barChildren = bar.children;
      assert.strictEqual(barChildren.length, 5, "ActivityBar must have 4 top buttons + bottom Settings wrapper");
      assert.ok(barChildren[0].classList.contains("pulex-activity-data"));
      assert.ok(barChildren[1].classList.contains("pulex-activity-transform"));
      assert.ok(barChildren[2].classList.contains("parse-activity-btn"));
      assert.ok(barChildren[3].classList.contains("filter-activity-btn"));
      assert.ok(barChildren[4].querySelector(".settings-activity-btn"));

      const filterBtn = container.querySelector(".filter-activity-btn");
      assert.ok(filterBtn, "ActivityBar must render .filter-activity-btn");
      assert.ok(filterBtn.classList.contains("pulex-activity-transform"));
      assert.ok(filterBtn.classList.contains("bp4-minimal"));
      assert.strictEqual(filterBtn.getAttribute("aria-label"), "Filter");
      assert.strictEqual(filterBtn.getAttribute("title"), "Filter (/ or Ctrl+F)");
      assert.ok(
        filterBtn.querySelector('.bp4-icon-filter, [data-icon="filter"]'),
        "Filter button must render Blueprint icon='filter'"
      );
      assert.strictEqual(filterBtn.classList.contains("bp4-active"), false);

      // Hidden by default ("hidden" badgeMode)
      assert.strictEqual(
        filterBtn.querySelector("kbd.pulex-key-badge"),
        null,
        "Filter corner KeyBadge must be hidden when badgeMode === 'hidden'"
      );

      // Smart mode reveals corner KeyBadge "/" with group="transform", scope="landmark", corner
      React.act(() => {
        keyboardNav.setKeyBadgeMode("smart");
      });
      const cornerBadge = filterBtn.querySelector("kbd.pulex-key-badge");
      assert.ok(cornerBadge, "Filter button must render corner KeyBadge when badgeMode === 'smart'");
      assert.strictEqual(cornerBadge.textContent.trim(), "/");
      assert.strictEqual(cornerBadge.getAttribute("aria-hidden"), "true");
      assert.ok(cornerBadge.classList.contains("is-group-transform"));
      assert.ok(cornerBadge.classList.contains("pulex-key-badge--landmark"));
      assert.ok(cornerBadge.classList.contains("pulex-key-badge--corner"));

      // filterOpen={true} sets .bp4-active
      render(
        React.createElement(ActivityBar, {
          activity: "Pivot",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
          filterOpen: true,
          onToggleFilter,
        })
      );
      assert.strictEqual(
        container.querySelector(".filter-activity-btn").classList.contains("bp4-active"),
        true,
        "filterOpen={true} must set .bp4-active on .filter-activity-btn"
      );

      // Clicking .filter-activity-btn invokes onToggleFilter without mutating activity across all sidebars
      for (const act of ["None", "DataSource", "Pivot", "Parse", "Settings"]) {
        oneref.update(stateRef, (st) => st.set("activity", act));
        render(
          React.createElement(ActivityBar, {
            activity: act,
            showDataSources: true,
            appState: oneref.mutableGet(stateRef),
            stateRef,
            filterOpen: false,
            onToggleFilter,
          })
        );
        const beforeCount = toggleCalls;
        click(container.querySelector(".filter-activity-btn"));
        assert.strictEqual(toggleCalls, beforeCount + 1, `Clicking Filter with activity=${act} must invoke onToggleFilter`);
        assert.strictEqual(
          oneref.mutableGet(stateRef).activity,
          act,
          `Clicking Filter must NOT mutate activity=${act}`
        );
      }

      React.act(() => {
        keyboardNav.setKeyBadgeMode("hidden");
      });
    });
  });

  await asyncTest("7.2 <ActivityBar> .filter-activity-btn disabled/enabled gating across dataView, activeLoadingFile, and omitted appState", async () => {
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));

    await withDomShim(async ({ container, render, click }) => {
      const mockDataView = { getLength: () => 1, getItem: () => ({ msg: "ok" }) };
      let toggleCalls = 0;
      const onToggleFilter = () => {
        toggleCalls++;
      };

      const assertDisabledState = (label, expectedDisabled) => {
        const btn = container.querySelector(".filter-activity-btn");
        assert.ok(btn, `${label}: .filter-activity-btn must exist`);
        const isDisabled = Boolean(btn.disabled) || btn.getAttribute("aria-disabled") === "true";
        assert.strictEqual(isDisabled, expectedDisabled, `${label}: disabled/aria-disabled mismatch`);
        const before = toggleCalls;
        click(btn);
        assert.strictEqual(
          toggleCalls,
          expectedDisabled ? before : before + 1,
          `${label}: click invocation mismatch`
        );
      };

      // 1. appState with viewState: null -> disabled & click blocked
      const noVsRef = makeMockStateRef({ activity: "None", withViewState: false });
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(noVsRef),
          stateRef: noVsRef,
          onToggleFilter,
        })
      );
      assertDisabledState("appState viewState=null", true);

      // 2. appState with viewState.dataView == null -> disabled & click blocked
      const nullDvRef = makeMockStateRef({ activity: "None", withViewState: true, dataView: null });
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(nullDvRef),
          stateRef: nullDvRef,
          onToggleFilter,
        })
      );
      assertDisabledState("appState dataView=null", true);

      // 3. appState with viewState.dataView truthy + activeLoadingFile.isLoading=true -> disabled & click blocked
      const loadingRef = makeMockStateRef({
        activity: "None",
        withViewState: true,
        dataView: mockDataView,
        activeLoadingFile: {
          isLoading: true,
          fileName: "events.csv",
          dsPath: null,
          percent: 40,
        },
      });
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(loadingRef),
          stateRef: loadingRef,
          onToggleFilter,
        })
      );
      assertDisabledState("activeLoadingFile.isLoading=true", true);

      // 4. appState with viewState.dataView truthy + activeLoadingFile.error truthy -> disabled & click blocked
      const errorRef = makeMockStateRef({
        activity: "None",
        withViewState: true,
        dataView: mockDataView,
        activeLoadingFile: {
          isLoading: false,
          fileName: "events.csv",
          dsPath: null,
          percent: 0,
          error: "Corrupt file",
        },
      });
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(errorRef),
          stateRef: errorRef,
          onToggleFilter,
        })
      );
      assertDisabledState("activeLoadingFile.error truthy", true);

      // 5. appState with viewState.dataView truthy + no active loading/error -> enabled
      const readyRef = makeMockStateRef({
        activity: "None",
        withViewState: true,
        dataView: mockDataView,
        activeLoadingFile: {
          isLoading: false,
          fileName: "",
          dsPath: null,
          percent: 0,
          error: "",
        },
      });
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(readyRef),
          stateRef: readyRef,
          onToggleFilter,
        })
      );
      assertDisabledState("dataView truthy without loading/error", false);

      // 6. appState omitted + onToggleFilter provided -> enabled
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          stateRef: readyRef,
          onToggleFilter,
        })
      );
      assertDisabledState("appState omitted + onToggleFilter provided", false);

      // 7. appState omitted + onToggleFilter omitted -> disabled
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          stateRef: readyRef,
        })
      );
      assertDisabledState("appState omitted + onToggleFilter omitted", true);
    });
  });

  await asyncTest("7.3 <Footer> (FilterDrawer) + <BottomHintsBar> split: onExpandedChange(true/false), synchronous FooterControl.isExpanded(), focusZone sync, and <ActivityBar> sync harness", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));
    const { Footer } = require(path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"));
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));

    const footerLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/footer.less"), "utf8");
    const compiledFooterLess = (await less.render(footerLess)).css;
    assert.ok(
      /min-height:\s*32px/.test(compiledFooterLess) && /height:\s*auto/.test(compiledFooterLess),
      "less/footer.less must define min-height: 32px; height: auto"
    );
    assert.strictEqual(
      /transition:\s*height/i.test(footerLess),
      false,
      "less/footer.less must NOT animate layout height (transition: height)"
    );

    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["msg", "host"], {
      msg: { displayName: "msg", columnType: strType },
      host: { displayName: "host", columnType: strType },
    });

    await withDomShim(async ({ container, render, click, dispatchWindowKey }) => {
      keyboardNav.setKeyBadgeMode("hidden");
      keyboardNav.setFocusZone("grid");

      const mockDataView = { getLength: () => 2, getItem: () => ({ msg: "ok", host: "h1" }), totalRowCount: 2 };
      const stateRef = makeMockStateRef({
        initialized: true,
        activity: "Pivot",
        withViewState: true,
        dataView: mockDataView,
        baseSchema: schema,
        queryView: { rowCount: 2, baseRowCount: 2, filterRowCount: 2 },
      });

      const expandedHistory = [];
      let footerCtrl = null;

      function TestHarness() {
        const [filterPanelOpen, setFilterPanelOpen] = React.useState(false);
        const ctrlRef = React.useRef(null);
        const handleRegister = React.useCallback((ctrl) => {
          ctrlRef.current = ctrl;
          footerCtrl = ctrl;
        }, []);
        const handleExpandedChange = React.useCallback((next) => {
          expandedHistory.push(next);
          setFilterPanelOpen(next);
        }, []);
        return React.createElement(
          "div",
          null,
          React.createElement(ActivityBar, {
            activity: oneref.mutableGet(stateRef).activity,
            showDataSources: true,
            appState: oneref.mutableGet(stateRef),
            stateRef,
            filterOpen: filterPanelOpen,
            onToggleFilter: () => ctrlRef.current?.toggleExpanded?.(),
          }),
          React.createElement(Footer, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
            registerFooterControl: handleRegister,
            onExpandedChange: handleExpandedChange,
          }),
          React.createElement(BottomHintsBar, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
            onToggleFilter: () => ctrlRef.current?.toggleExpanded?.(),
          })
        );
      }

      render(React.createElement(TestHarness));

      const getActivityFilterBtn = () => container.querySelector(".filter-activity-btn");
      const getFooterEl = () => container.querySelector(".pulex-filter-drawer, .footer");
      const getFooterFilterBtn = () => container.querySelector(".pulex-bottom-hints-bar .filter-toggle-btn, .footer .filter-toggle-btn");

      // Initial collapsed state
      assert.deepStrictEqual(expandedHistory, [false]);
      assert.strictEqual(footerCtrl.isExpanded(), false);
      assert.ok(
        getFooterEl()?.classList.contains("footer-collapsed") ||
          container.querySelector(".filter-editor") === null
      );
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");

      // 1. Click ActivityBar Filter button -> opens Footer, syncs active & focusZone="filter", preserves activity="Pivot"
      click(getActivityFilterBtn());
      assert.strictEqual(footerCtrl.isExpanded(), true, "FooterControl.isExpanded() must return true synchronously");
      assert.strictEqual(expandedHistory[expandedHistory.length - 1], true);
      assert.ok(
        getFooterEl()?.classList.contains("footer-expanded") ||
          container.querySelector(".filter-editor") !== null
      );
      assert.ok(container.querySelector(".filter-editor"), "FilterEditor must mount inside Footer/FilterDrawer");
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), true);
      assert.strictEqual(keyboardNav.getFocusZone(), "filter");
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "Pivot");

      // 2. Click ActivityBar Filter button again -> closes Footer, syncs active=false & focusZone="grid"
      click(getActivityFilterBtn());
      assert.strictEqual(footerCtrl.isExpanded(), false, "FooterControl.isExpanded() must return false synchronously");
      assert.strictEqual(expandedHistory[expandedHistory.length - 1], false);
      assert.ok(
        getFooterEl()?.classList.contains("footer-collapsed") ||
          container.querySelector(".filter-editor") === null
      );
      assert.strictEqual(container.querySelector(".filter-editor") === null, true);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "Pivot");

      // 3. Click Footer's own .filter-toggle-btn -> opens & syncs ActivityBar .bp4-active + focusZone="filter"
      click(getFooterFilterBtn());
      assert.strictEqual(footerCtrl.isExpanded(), true);
      assert.strictEqual(expandedHistory[expandedHistory.length - 1], true);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), true);
      assert.strictEqual(keyboardNav.getFocusZone(), "filter");

      // Click Footer's own .filter-toggle-btn again -> closes & syncs focusZone="grid"
      click(getFooterFilterBtn());
      assert.strictEqual(footerCtrl.isExpanded(), false);
      assert.strictEqual(expandedHistory[expandedHistory.length - 1], false);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");

      // 4. FooterControl.setExpanded(true) / setExpanded(false)
      React.act(() => {
        footerCtrl.setExpanded(true);
      });
      assert.strictEqual(footerCtrl.isExpanded(), true);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), true);
      assert.strictEqual(keyboardNav.getFocusZone(), "filter");

      React.act(() => {
        footerCtrl.setExpanded(false);
      });
      assert.strictEqual(footerCtrl.isExpanded(), false);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");

      // 5. Open via ActivityBar, close via FilterEditor Done button (.filter-btn-close)
      click(getActivityFilterBtn());
      assert.strictEqual(footerCtrl.isExpanded(), true);
      const closeBtn = container.querySelector(".filter-editor .filter-btn-close");
      assert.ok(closeBtn, "FilterEditor must render .filter-btn-close");
      click(closeBtn);
      assert.strictEqual(footerCtrl.isExpanded(), false);
      assert.strictEqual(expandedHistory[expandedHistory.length - 1], false);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");

      // 6. Open via ActivityBar, close via FilterEditor onCancel (delete rule so selectedId clears, then Escape)
      click(getActivityFilterBtn());
      assert.strictEqual(footerCtrl.isExpanded(), true);
      const delRuleBtn = container.querySelector(".filter-editor .filter-btn-delete");
      assert.ok(delRuleBtn, "FilterEditorRow must render .filter-btn-delete");
      click(delRuleBtn);
      dispatchWindowKey("Escape");
      assert.strictEqual(footerCtrl.isExpanded(), false);
      assert.strictEqual(expandedHistory[expandedHistory.length - 1], false);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");

      // 7. focusFilter() and openRawSql() open from collapsed state synchronously & sync focusZone="filter"
      React.act(() => {
        footerCtrl.focusFilter();
      });
      assert.strictEqual(footerCtrl.isExpanded(), true);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), true);
      assert.strictEqual(keyboardNav.getFocusZone(), "filter");

      React.act(() => {
        footerCtrl.setExpanded(false);
      });
      assert.strictEqual(footerCtrl.isExpanded(), false);
      assert.strictEqual(keyboardNav.getFocusZone(), "grid");

      React.act(() => {
        footerCtrl.openRawSql();
      });
      assert.strictEqual(footerCtrl.isExpanded(), true);
      assert.strictEqual(getActivityFilterBtn().classList.contains("bp4-active"), true);
      assert.strictEqual(keyboardNav.getFocusZone(), "filter");
      assert.ok(container.querySelector(".filter-raw-sql-textarea"));

      React.act(() => {
        footerCtrl.setExpanded(false);
        keyboardNav.setFocusZone("grid");
      });
    });
  });

  await asyncTest("7.4 less/activityBar.less disabled hardening (Light & Dark), zero blue focus rings, and AppPane wiring contract", async () => {
    const activityBarLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/activityBar.less"), "utf8");
    const compiledCss = (await less.render(activityBarLess)).css;
    assert.ok(compiledCss.length > 0, "less/activityBar.less must compile standalone cleanly");

    // Disabled guard on hover/active selectors (Light & Dark)
    assert.ok(
      compiledCss.includes(".activityBar .bp4-button.pulex-activity-transform:hover:not(.bp4-disabled):not(:disabled)") &&
        compiledCss.includes(".activityBar .bp4-button.pulex-activity-transform.bp4-active:not(.bp4-disabled):not(:disabled)"),
      "Light theme .pulex-activity-transform hover/active must be guarded with :not(.bp4-disabled):not(:disabled)"
    );
    assert.ok(
      compiledCss.includes(".bp4-dark .activityBar .bp4-button:hover:not(.bp4-disabled):not(:disabled)") &&
        compiledCss.includes(".toad-dark .activityBar .bp4-button:hover:not(.bp4-disabled):not(:disabled)"),
      "Dark theme .activityBar .bp4-button:hover must be guarded with :not(.bp4-disabled):not(:disabled)"
    );
    assert.ok(
      compiledCss.includes(".bp4-dark .activityBar .bp4-button.pulex-activity-transform:hover:not(.bp4-disabled):not(:disabled)") &&
        compiledCss.includes(".toad-dark .activityBar .bp4-button.pulex-activity-transform:hover:not(.bp4-disabled):not(:disabled)"),
      "Dark theme .pulex-activity-transform:hover must be guarded with :not(.bp4-disabled):not(:disabled)"
    );

    // Explicit disabled styling in Light & Dark
    assert.ok(
      /\.activityBar \.bp4-button\.bp4-disabled:hover[\s\S]*cursor:\s*not-allowed[\s\S]*background-color:\s*transparent\s*!important/i.test(
        compiledCss
      ) ||
        /\.activityBar \.bp4-button\.bp4-disabled[\s\S]*opacity:\s*0\.42[\s\S]*cursor:\s*not-allowed/i.test(
          compiledCss
        ),
      "Light theme must define explicit disabled rules on .activityBar .bp4-button"
    );
    assert.ok(
      /\.bp4-dark \.activityBar \.bp4-button\.bp4-disabled[\s\S]*opacity:\s*0\.38[\s\S]*cursor:\s*not-allowed[\s\S]*background-color:\s*transparent\s*!important/i.test(
        compiledCss
      ),
      "Dark theme must define explicit disabled rules on .activityBar .bp4-button"
    );

    // Semantic focus ring (zero blueFocusPattern, no outline: none !important without replacement in :focus-visible)
    assert.ok(
      compiledCss.includes(":focus-visible"),
      "activityBar.less must define :focus-visible rules"
    );
    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;
    for (const blk of extractFocusBlocks(activityBarLess)) {
      assert.strictEqual(
        blueFocusPattern.test(blk.body),
        false,
        `less/activityBar.less:${blk.line} focus block must not contain blue color`
      );
      if (/:focus-visible\b/.test(blk.header)) {
        assert.strictEqual(
          /outline:\s*none\s*!important/i.test(blk.body) && !/var\(--pulex-focus-ring/.test(blk.body),
          false,
          `less/activityBar.less:${blk.line} :focus-visible must not strip outline without --pulex-focus-ring replacement`
        );
      }
    }
    assert.ok(
      activityBarLess.includes("--pulex-focus-ring"),
      "less/activityBar.less must use var(--pulex-focus-ring) for :focus-visible"
    );

    // AppPane.tsx & Footer.tsx contract verification
    const appPaneSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx"), "utf8");
    assert.ok(
      /const\s+filterPanelOpen\s*=\s*activeTab\s*\?\s*Boolean\(activeTab\.uiState\.filterOpen\)\s*:\s*legacyFilterPanelOpen/.test(
        appPaneSrc
      ),
      "AppPane.tsx must derive per-tab filterPanelOpen from activeTab.uiState.filterOpen with legacy fallback"
    );
    assert.ok(
      appPaneSrc.includes("isFooterMounted") &&
        appPaneSrc.includes("setLegacyFilterPanelOpen(false)") &&
        appPaneSrc.includes("footerControlRef.current = null"),
      "AppPane.tsx must reset legacyFilterPanelOpen and clear footerControlRef.current when !isFooterMounted"
    );
    assert.ok(
      appPaneSrc.includes("onExpandedChange={handleFooterExpandedChange}") &&
        appPaneSrc.includes("filterOpen={filterPanelOpen}") &&
        /onToggleFilter=\{\(\)\s*=>\s*footerControlRef\.current\?\.toggleExpanded\?\.\(\)\}/.test(appPaneSrc),
      "AppPane.tsx must wire onExpandedChange, filterOpen, and onToggleFilter cleanly"
    );
  });

  await asyncTest("7.5 Pastel light-gray trigger lines across all bars/tables and seamless Columns panel merge", async () => {
    const sidebarLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/sidebar.less"), "utf8");
    const sidebarCss = (await less.render(sidebarLess)).css;
    assert.ok(
      sidebarCss.includes("var(--pulex-trigger-line, #cbd5e1)") &&
        sidebarCss.includes("var(--pulex-trigger-line-active, #b6c2d1)"),
      "sidebar.less must use pastel light-gray --pulex-trigger-line tokens on resizers"
    );
    assert.strictEqual(
      /\[data-pulex-zone="projects"\]\s+\.sidebar-resizer/.test(sidebarCss) ||
        /\[data-pulex-zone="pivot"\]\s+\.sidebar-resizer/.test(sidebarCss) ||
        /\[data-pulex-zone="parse"\]\s+\.sidebar-resizer/.test(sidebarCss) ||
        /\[data-pulex-zone="queries"\]\s+\.sidebar-resizer/.test(sidebarCss),
      false,
      "sidebar.less must NOT override .sidebar-resizer with per-zone colored lines"
    );
    assert.ok(
      sidebarCss.includes(".pulex-columns-sidebar-shell") &&
        /\.pulex-columns-panel\s*\{[^}]*margin:\s*0/s.test(sidebarCss),
      "sidebar.less must define flush .pulex-columns-sidebar-shell and zero-margin .pulex-columns-panel"
    );

    const footerLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/footer.less"), "utf8");
    const footerCss = (await less.render(footerLess)).css;
    assert.ok(
      footerCss.includes("var(--pulex-trigger-line, #cbd5e1)") &&
        footerCss.includes("var(--pulex-trigger-line-active, #b6c2d1)"),
      "footer.less must use pastel light-gray --pulex-trigger-line tokens on .footer-resizer-bar"
    );
    assert.strictEqual(
      /\.footer-resizer-bar[^{]*\{[^}]*--pulex-group-transform/s.test(footerCss),
      false,
      "footer-resizer-bar must NOT flash amber --pulex-group-transform on hover/drag"
    );

    const detailLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/eventDetailSidebar.less"), "utf8");
    const detailCss = (await less.render(detailLess)).css;
    assert.ok(
      detailCss.includes("var(--pulex-trigger-line, #cbd5e1)") &&
        detailCss.includes("var(--pulex-trigger-line-active, #b6c2d1)"),
      "eventDetailSidebar.less must use pastel light-gray --pulex-trigger-line tokens on .event-detail-resizer"
    );

    const nestedLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/nested-dialog.less"), "utf8");
    const nestedCss = (await less.render(nestedLess)).css;
    assert.ok(
      nestedCss.includes("var(--pulex-trigger-line, #cbd5e1)") &&
        nestedCss.includes("var(--pulex-trigger-line-active, #b6c2d1)"),
      "nested-dialog.less must use pastel light-gray --pulex-trigger-line tokens on .col-resizer-handle"
    );

    const slickgridScss = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/slickgrid.scss"), "utf8");
    assert.ok(
      slickgridScss.includes("var(--pulex-trigger-line, #cbd5e1)") &&
        slickgridScss.includes("var(--pulex-trigger-line, #565f70)"),
      "src/slickgrid.scss must use pastel light-gray --pulex-trigger-line for .slick-resizable-handle"
    );

    const colSelLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/columnSelector.less"), "utf8");
    const colSelCss = (await less.render(colSelLess)).css;
    assert.ok(
      colSelCss.includes("var(--pulex-trigger-line, #cbd5e1)") &&
        colSelCss.includes("var(--pulex-trigger-line-active, #b6c2d1)"),
      "columnSelector.less must use pastel light-gray --pulex-trigger-line tokens on .col-resize-handle"
    );
    assert.ok(
      /\.column-selector-toolbar\s*\{[^}]*border:\s*none[^}]*border-radius:\s*0/s.test(colSelCss) &&
        /\.column-selector-bulk-bar\s*\{[^}]*border:\s*none/s.test(colSelCss) &&
        /\.column-selector\s*\{[^}]*border:\s*none[^}]*border-radius:\s*0/s.test(colSelCss),
      "columnSelector.less must remove nested card borders and radii so Columns panel merges seamlessly"
    );
    assert.strictEqual(
      /\.column-selector-body\s*\{[^}]*max-height:\s*calc\(100vh\s*-\s*205px\)/s.test(colSelCss),
      false,
      ".column-selector-body must NOT cap height at calc(100vh - 205px)"
    );

    const pivotSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/PivotSidebar.tsx"), "utf8");
    assert.ok(
      pivotSrc.includes('className="pulex-columns-sidebar-shell"'),
      "PivotSidebar.tsx must apply .pulex-columns-sidebar-shell on <Sidebar>"
    );
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}TUI Keyboard, Semantic Theme & Overlays Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests().catch((err) => {
    console.error("Fatal error in TUI Keyboard & Theme QA suite:", err);
    process.exit(1);
  });
}

module.exports = { runTests };
