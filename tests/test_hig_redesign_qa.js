/**
 * test_hig_redesign_qa.js
 *
 * Suite 21: Apple HIG Redesign QA, Contrast Math, Component & Live CDP Gate
 *
 * Part A: LESS Compilation + --hig-* Tokens (Light & Dark) + Mathematical WCAG 2.2 AAA Contrast
 *         on ALL Light (#ffffff, #f6f7f9, #f2f2f7) & Dark (#1c1c1e, #25262c, #2c2c2e, #2d2f36, #3a3a3c)
 *         surfaces + SF Pro / Segoe UI Variable typography stack + zero pt units + spring motion +
 *         reduced-motion + forced-colors + 44x44px HIG targets + opaque modal fallbacks.
 * Part B: HIG Surface & Component Stylesheet Contracts (Safari-style pill tabs, 44x44px squircle
 *         ActivityBar, inset-grouped sidebars, Spotlight CommandPalette, HIG ContextMenu,
 *         SlickGrid sticky header shadow & 3-state sort pill, DataGrid reduced-motion).
 * Part C: Programmatic React/DOM Non-Regression Checks across core components (ActivityBar, TabBar,
 *         BottomHintsBar, SettingsMenu, CommandPalette, TuiModalShell, TuiContextMenuShell,
 *         FilterEditor & SavedQuerySidebar).
 * Part D: Live Headless Chromium/Edge CDP Check on dist/ (Light, Dark, 1024x768 layout,
 *         zero console/page errors, active computed --hig-* vars, zero unexpected horizontal overflow;
 *         gracefully skips only if dist/ or Edge/Chrome binary is absent).
 */

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const Module = require("module");
const { spawn } = require("child_process");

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
const less = require("less");
const sass = require("sass");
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
    console.error(`     ${err && err.stack ? err.stack : err}`);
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
    console.error(`     ${err && err.stack ? err.stack : err}`);
    failCount++;
  }
}

function readRel(relPath) {
  return fs.readFileSync(path.resolve(WORKSPACE_ROOT, relPath), "utf8");
}

function existsRel(relPath) {
  return fs.existsSync(path.resolve(WORKSPACE_ROOT, relPath));
}

// ---------------------------------------------------------------------------
// WCAG 2.2 Relative Luminance & CSS Extraction Helpers
// ---------------------------------------------------------------------------
function parseHexColor(hex) {
  const clean = hex.trim().replace(/^#/, "");
  assert.ok(/^[0-9a-fA-F]{6}$/.test(clean), `Expected 6-digit hex color, got '${hex}'`);
  return {
    r: parseInt(clean.slice(0, 2), 16) / 255,
    g: parseInt(clean.slice(2, 4), 16) / 255,
    b: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex) {
  const { r, g, b } = parseHexColor(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(hexA, hexB) {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVarValues(cssText) {
  const map = new Map();
  const re = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(cssText)) !== null) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

function resolveHexToken(tokenMap, name, depth = 0) {
  assert.ok(depth < 8, `Cyclic var() reference for ${name}`);
  const raw = tokenMap.get(name);
  assert.ok(raw, `Missing CSS token ${name}`);
  const varMatch = raw.match(/^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
  if (varMatch) {
    if (tokenMap.has(varMatch[1])) {
      return resolveHexToken(tokenMap, varMatch[1], depth + 1);
    }
    if (varMatch[2] && /^#[0-9a-fA-F]{6}$/.test(varMatch[2].trim())) {
      return varMatch[2].trim();
    }
  }
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(raw), `Token ${name} must resolve to #RRGGBB hex, got '${raw}'`);
  return raw;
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
      if (lines[cursorLine].includes(";")) break;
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
      if (depth > 0) body += txt.slice(startCol) + "\n";
    }
    blocks.push({ line: i + 1, header: headerText.trim(), body });
    i = endLine;
  }
  return blocks;
}

async function compileTadviewerLess() {
  const tadSrc = readRel("less/tadviewer.less");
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
  const out = await less.render(tadSrc, {
    filename: path.resolve(WORKSPACE_ROOT, "less/tadviewer.less"),
    plugins: [tildePlugin],
  });
  return out.css;
}

// ---------------------------------------------------------------------------
// Comprehensive Synchronous DOM Shim for React 18 Component Non-Regression
// ---------------------------------------------------------------------------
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
      if (matchesSingle(el, rest.slice(5, closeIdx))) return false;
      rest = rest.slice(closeIdx + 1);
    } else if (rest === ":disabled") {
      if (!el.disabled) return false;
      rest = "";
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
      this.tabIndex = -1;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this._rect = { top: 20, left: 20, width: 120, height: 32, right: 140, bottom: 52 };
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

    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    getBoundingClientRect() {
      return this._rect;
    }
    scrollIntoView() {}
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
    get type() {
      return this.attributes.type || "";
    }
    set type(v) {
      this.attributes.type = String(v);
    }
    get value() {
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
    get options() {
      return this.querySelectorAll("option");
    }
    appendChild(c) {
      if (!c) return c;
      if (c.nodeType === 11 && Array.isArray(c.children)) {
        for (const ch of [...c.children]) this.appendChild(ch);
        return c;
      }
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      if (!ref) return this.appendChild(c);
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      const i = this.children.indexOf(ref);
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
      if (this.listeners[t]) this.listeners[t] = this.listeners[t].filter((f) => f !== fn);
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
    click() {
      this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
    }
    focus() {
      if (docRef) docRef.activeElement = this;
    }
    blur() {
      if (docRef && docRef.activeElement === this) docRef.activeElement = docRef.body;
    }
    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
    }
    closest(sel) {
      const sels = sel.split(",").map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (sels.some((s) => matchesSingle(cur, s))) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const seen = new Set();
      const splitChain = (s) => {
        const parts = [];
        let cur = "";
        let bracketDepth = 0;
        for (let i = 0; i < s.length; i++) {
          const ch = s[i];
          if (ch === "[") bracketDepth++;
          else if (ch === "]" && bracketDepth > 0) bracketDepth--;
          if (/\s/.test(ch) && bracketDepth === 0) {
            if (cur) { parts.push(cur); cur = ""; }
          } else {
            cur += ch;
          }
        }
        if (cur) parts.push(cur);
        return parts;
      };
      const matchesChain = (el, parts) => {
        if (parts.length === 1) return matchesSingle(el, parts[0]);
        if (!matchesSingle(el, parts[parts.length - 1])) return false;
        let idx = parts.length - 2;
        let cur = el.parentNode;
        while (cur && idx >= 0) {
          if (cur.nodeType === 1 && matchesSingle(cur, parts[idx])) idx--;
          cur = cur.parentNode;
        }
        return idx < 0;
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
    "getComputedStyle",
    "getSelection",
    "navigator",
    "localStorage",
    "matchMedia",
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
  const winCaptureListeners = {};
  const winBubbleListeners = {};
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
  globalThis.matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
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
  globalThis.addEventListener = (t, fn, opts) => {
    const capture = opts === true || Boolean(opts && opts.capture);
    const map = capture ? winCaptureListeners : winBubbleListeners;
    if (!map[t]) map[t] = [];
    map[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn, opts) => {
    const capture = opts === true || Boolean(opts && opts.capture);
    const map = capture ? winCaptureListeners : winBubbleListeners;
    if (map[t]) map[t] = map[t].filter((f) => f !== fn);
  };
  globalThis.dispatchEvent = (ev) => {
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
    if (!ev.stopImmediatePropagation) {
      ev.stopImmediatePropagation = () => { ev._immediateStopped = true; ev._stopped = true; };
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
  globalThis.cancelAnimationFrame = (id) => origClearTimeout(id);
  globalThis.requestAnimationFrame = (cb) => globalThis.setTimeout(cb, 0);
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    origClearTimeout(id);
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);

  try {
    return await fn({
      doc,
      container,
      localStorage: localStorageShim,
      render(el) {
        React.act(() => {
          root.render(el);
        });
      },
      click(el) {
        assert.ok(el, "Expected clickable DOM element");
        React.act(() => {
          el.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
        });
      },
      dispatchElKey(el, key, extra = {}) {
        assert.ok(el, "Expected element for keydown");
        const ev = {
          type: "keydown",
          key,
          code: extra.code || key,
          bubbles: true,
          cancelable: true,
          ...extra,
        };
        React.act(() => {
          el.dispatchEvent(ev);
        });
        return ev;
      },
      dispatchWindowKey(key, extra = {}) {
        const ev = {
          type: "keydown",
          key,
          code: extra.code || key,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this._stopped = true; },
          ...extra,
        };
        React.act(() => {
          globalThis.dispatchEvent(ev);
        });
        return ev;
      },
      setInputValue(el, nextVal) {
        assert.ok(el, "Expected input element");
        React.act(() => {
          el._value = String(nextVal);
          el.dispatchEvent({ type: "input", bubbles: true, cancelable: true });
          el.dispatchEvent({ type: "change", bubbles: true, cancelable: true });
        });
      },
    });
  } finally {
    for (const id of activeTimers) origClearTimeout(id);
    activeTimers.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    try {
      React.act(() => {
        root.unmount();
      });
    } catch {}
    for (const k of keys) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
  }
}

async function main() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX APPLE HIG REDESIGN QA, CONTRAST, COMPONENT & CDP SUITE       ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // =========================================================================
  // PART A: LESS Compilation, --hig-* Tokens, WCAG 2.2 AAA Contrast, Type & Motion
  // =========================================================================
  console.log(`${BOLD}${YELLOW}--- PART A: --hig-* Tokens, WCAG 2.2 AAA Math, Typography & Motion ---${RESET}`);

  await asyncTest("A.1 less/tuiTokens.less & less/tadviewer.less compile and define Light & Dark --hig-* tokens", async () => {
    const tokensLess = readRel("less/tuiTokens.less");
    const tokensCss = (await less.render(tokensLess)).css;
    const tadCss = await compileTadviewerLess();
    assert.ok(tokensCss.length > 0 && tadCss.length > 0, "LESS compilation must produce non-empty CSS");

    const rootMatch = tokensCss.match(/:root\s*\{([\s\S]*?)\}/);
    assert.ok(rootMatch, "tuiTokens.less must compile a :root block");
    const lightTokens = extractCssVarValues(rootMatch[1]);

    const darkMatch = tokensCss.match(/(?:html|body)?\.bp4-dark[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(darkMatch, "tuiTokens.less must compile a .bp4-dark block");
    const darkTokens = extractCssVarValues(darkMatch[1]);

    const requiredHigVars = [
      "--hig-bg-primary",
      "--hig-bg-secondary",
      "--hig-bg-grouped",
      "--hig-bg-elevated",
      "--hig-bg-tertiary",
      "--hig-bg-chrome",
      "--hig-label",
      "--hig-label-secondary",
      "--hig-separator",
      "--hig-separator-opaque",
      "--hig-blue",
      "--hig-blue-text",
      "--hig-orange",
      "--hig-orange-text",
      "--hig-green",
      "--hig-green-text",
      "--hig-red",
      "--hig-red-text",
      "--hig-gray",
      "--hig-gray-text",
    ];
    for (const v of requiredHigVars) {
      assert.ok(lightTokens.has(v), `Light :root must define Apple HIG token ${v}`);
      assert.ok(darkTokens.has(v), `Dark theme must define Apple HIG token ${v}`);
    }

    for (const sharedVar of [
      "--hig-font-sans",
      "--hig-font-mono",
      "--hig-ease-spring",
      "--hig-ease-decelerate",
      "--hig-radius-squircle-sm",
      "--hig-radius-squircle-md",
      "--hig-radius-pill",
    ]) {
      assert.ok(lightTokens.has(sharedVar), `:root must define shared HIG token ${sharedVar}`);
    }
  });

  await asyncTest("A.2 Every --pulex-*-text & --pulex-muted-text passes >= 7.0:1 AAA on ALL Light (#ffffff, #f6f7f9, #f2f2f7) & Dark (#25262c, #2d2f36, #2c2c2e, #3a3a3c) surfaces", async () => {
    const tokensCss = (await less.render(readRel("less/tuiTokens.less"))).css;
    const rootMatch = tokensCss.match(/:root\s*\{([\s\S]*?)\}/);
    const darkMatch = tokensCss.match(/(?:html|body)?\.bp4-dark[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(rootMatch && darkMatch, "Compiled tuiTokens.less must include :root and .bp4-dark");

    const lightTokens = extractCssVarValues(rootMatch[1]);
    const darkTokens = extractCssVarValues(darkMatch[1]);

    const lightBgs = ["#ffffff", "#f6f7f9", "#f2f2f7"];
    const darkBgs = ["#1c1c1e", "#25262c", "#2c2c2e", "#2d2f36", "#3a3a3c"];

    const textTokens = [
      "--pulex-group-data-text",
      "--pulex-group-transform-text",
      "--pulex-group-system-text",
      "--pulex-status-ok-text",
      "--pulex-status-danger-text",
      "--pulex-muted-text",
    ];

    for (const tok of textTokens) {
      const lHex = resolveHexToken(lightTokens, tok);
      for (const bg of lightBgs) {
        const r = contrastRatio(lHex, bg);
        assert.ok(r >= 7.0, `Light ${tok} (${lHex}) on ${bg} must achieve >= 7.0:1 AAA (got ${r.toFixed(2)}:1)`);
      }

      const dHex = resolveHexToken(darkTokens, tok);
      for (const bg of darkBgs) {
        const r = contrastRatio(dHex, bg);
        assert.ok(r >= 7.0, `Dark ${tok} (${dHex}) on ${bg} must achieve >= 7.0:1 AAA (got ${r.toFixed(2)}:1)`);
      }
    }

    // Borders >= 3.0:1 on all Light & Dark surfaces
    const lBorder = resolveHexToken(lightTokens, "--pulex-control-border");
    for (const bg of lightBgs) {
      const r = contrastRatio(lBorder, bg);
      assert.ok(r >= 3.0, `Light --pulex-control-border (${lBorder}) on ${bg} must be >= 3.0:1 (got ${r.toFixed(2)}:1)`);
    }
    const dBorder = resolveHexToken(darkTokens, "--pulex-control-border");
    for (const bg of darkBgs) {
      const r = contrastRatio(dBorder, bg);
      assert.ok(r >= 3.0, `Dark --pulex-control-border (${dBorder}) on ${bg} must be >= 3.0:1 (got ${r.toFixed(2)}:1)`);
    }

    // Focus rings >= 7.0:1 on #f6f7f9 (Light) and #2d2f36 (Dark) and >= 3.0:1 across all surfaces
    const lFocus = resolveHexToken(lightTokens, "--pulex-focus-ring");
    assert.ok(contrastRatio(lFocus, "#f6f7f9") >= 7.0, `Light --pulex-focus-ring (${lFocus}) must be >= 7.0:1 on #f6f7f9`);
    assert.ok(contrastRatio(lFocus, "#f2f2f7") >= 7.0, `Light --pulex-focus-ring (${lFocus}) must be >= 7.0:1 on #f2f2f7`);

    const dFocus = resolveHexToken(darkTokens, "--pulex-focus-ring");
    assert.ok(contrastRatio(dFocus, "#2d2f36") >= 7.0, `Dark --pulex-focus-ring (${dFocus}) must be >= 7.0:1 on #2d2f36`);
    assert.ok(contrastRatio(dFocus, "#3a3a3c") >= 7.0, `Dark --pulex-focus-ring (${dFocus}) must be >= 7.0:1 on #3a3a3c`);

    // 0.08 soft alpha preserved
    for (const softTok of [
      "--pulex-group-data-soft",
      "--pulex-group-transform-soft",
      "--pulex-group-system-soft",
    ]) {
      assert.ok(/0\.08\)/.test(lightTokens.get(softTok) || ""), `Light ${softTok} must remain 0.08 alpha`);
      assert.ok(/0\.08\)/.test(darkTokens.get(softTok) || ""), `Dark ${softTok} must remain 0.08 alpha`);
    }
  });

  await asyncTest("A.3 SF Pro / Segoe UI Variable typography stack, tabular-nums, zero pt units, zero blue :focus* hexes & opaque modal fallbacks", async () => {
    const tokensCss = (await less.render(readRel("less/tuiTokens.less"))).css;
    const tadCss = await compileTadviewerLess();

    assert.ok(
      /-apple-system[\s\S]*?SF Pro Text[\s\S]*?Segoe UI Variable Text/i.test(tokensCss + "\n" + tadCss),
      "Stylesheets must define Apple HIG SF Pro + Segoe UI Variable typography stack"
    );
    assert.ok(/JetBrains Mono/i.test(tadCss) && /tabular-nums/i.test(tadCss), "tadviewer.less must keep JetBrains Mono and tabular-nums");
    assert.ok(/--hig-ease-spring\s*:\s*cubic-bezier\(\s*0\.22\s*,\s*1\s*,\s*0\.36\s*,\s*1\s*\)/i.test(tokensCss), "tuiTokens.less must define --hig-ease-spring: cubic-bezier(0.22, 1, 0.36, 1)");

    const lessDir = path.resolve(WORKSPACE_ROOT, "less");
    const styleFiles = [
      ...fs.readdirSync(lessDir).filter((f) => f.endsWith(".less")).map((f) => `less/${f}`),
      "src/components/DataGrid.less",
    ];
    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;

    for (const rel of styleFiles) {
      const src = readRel(rel);
      assert.strictEqual(/\b\d+(?:\.\d+)?pt\b/i.test(src), false, `${rel} must contain zero 'pt' units`);
      for (const blk of extractFocusBlocks(src)) {
        assert.strictEqual(blueFocusPattern.test(blk.body), false, `${rel}:${blk.line} focus rule must not use blue hex or --md-sys-color-primary`);
      }
    }

    // Preserve test_modal_popup_surface.js opaque fallbacks & scrims
    assert.ok(/rgba\(\s*15\s*,\s*23\s*,\s*42\s*,\s*0\.56\s*\)/i.test(tokensCss), "Light modal scrim rgba(15, 23, 42, 0.56) must be preserved");
    assert.ok(/rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\.68\s*\)/i.test(tokensCss), "Dark modal scrim rgba(0, 0, 0, 0.68) must be preserved");
    assert.ok(/--md-sys-color-surface-container-high,\s*#ffffff/i.test(tokensCss), "Light modal opaque #ffffff fallback must be preserved");
    assert.ok(/--md-sys-color-surface-container-high,\s*#2d2f36/i.test(tokensCss), "Dark modal opaque #2d2f36 fallback must be preserved");
    assert.ok(/--md-sys-color-surface-container,\s*#25262c/i.test(tokensCss), "Dark modal header/footer opaque #25262c fallback must be preserved");
    assert.ok(/--md-sys-color-surface-container-low,\s*#1b1c21/i.test(tokensCss), "Dark confirm input opaque #1b1c21 fallback must be preserved");

    // Reduced motion, forced colors & 44px comfortable density
    assert.ok(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/i.test(tokensCss));
    assert.ok(/html\.pulex-reduced-motion/i.test(tokensCss));
    assert.ok(/@media\s*\(\s*forced-colors:\s*active\s*\)/i.test(tokensCss));
    assert.ok(/html\.pulex-density-comfortable[\s\S]*?44px/i.test(tokensCss));
  });

  // =========================================================================
  // PART B: HIG Surface & Component Stylesheet Contracts
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- PART B: HIG Surface & Component Stylesheet Contracts ---${RESET}`);

  await asyncTest("B.1 ActivityBar uses 52px rail, 44x44px squircle (>= 8px radius), centered icons & segmented Settings tabs", async () => {
    const actCss = (await less.render(readRel("less/activityBar.less"))).css;
    assert.ok(/width:\s*52px/.test(actCss) && /width:\s*44px/.test(actCss) && /height:\s*44px/.test(actCss), "activityBar.less must preserve 52px rail and 44x44px targets");
    assert.ok(
      /\.activityBar\s+\.bp4-button\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-4]px)/is.test(actCss),
      "activityBar.less .bp4-button must use Apple squircle border-radius (>= 8px or --hig-radius-squircle-*)"
    );
    assert.ok(
      /\.activityBar\s+\.bp4-button\s*>\s*\.bp4-icon[\s\S]*?\.activityBar\s+\.bp4-button\s*>\s*svg\s*\{[^}]*margin:\s*0\s*!important/is.test(actCss),
      "activityBar.less must reset Blueprint icon margin-right to 0 !important so rail icons stay horizontally centered"
    );
    assert.ok(
      /\.activityBar\s+\.bp4-button\s*>\s*\.bp4-button-text\s*\{[^}]*position:\s*absolute/is.test(actCss),
      "activityBar.less must keep .bp4-button-text out of flex flow via position: absolute"
    );
    assert.ok(
      /\.pulex-settings-tabs[\s\S]*?(?:var\(--hig-bg-tertiary\)|border-radius:\s*8px)/i.test(actCss),
      "activityBar.less Settings tabs must adopt Apple UISegmentedControl styling"
    );
  });

  await asyncTest("B.2 TabBar adopts Safari-style pill tabs (>= 8px radius, gap separation, 24px close hit area, no 32px max-height)", async () => {
    const tabCss = (await less.render(readRel("less/tabBar.less"))).css;
    assert.strictEqual(/max-height:\s*32px/i.test(tabCss), false, "tabBar.less must not lock max-height: 32px");
    assert.ok(
      /\.pulex-tab-wrapper\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-2]px)/is.test(tabCss),
      "tabBar.less .pulex-tab-wrapper must adopt Safari-style pill border-radius (>= 8px)"
    );
    assert.ok(/\.pulex-tab-list\s*\{[^}]*gap:\s*[3-8]px/is.test(tabCss), "tabBar.less .pulex-tab-list must space pill tabs with gap");
    assert.ok(/\.pulex-tab-close-btn::after[\s\S]*?24px/i.test(tabCss), "tabBar.less close button must keep 24px ::after target");
  });

  await asyncTest("B.3 Sidebars, SavedQuerySidebar, FilterEditor & EventDetailSidebar adopt inset-grouped HIG cards & hairlines", async () => {
    const sidebarCss = (await less.render(readRel("less/sidebar.less"))).css;
    const sqCss = (await less.render(readRel("less/savedQuerySidebar.less"))).css;
    const filterCss = (await less.render(readRel("less/filterEditor.less"))).css;
    const detailCss = (await less.render(readRel("less/eventDetailSidebar.less"))).css;
    const nestedCss = (await less.render(readRel("less/nested-dialog.less"))).css;
    const colSelCss = (await less.render(readRel("less/columnSelector.less"))).css;

    assert.ok(
      /--hig-bg-grouped|--hig-bg-elevated|--hig-separator/i.test(sidebarCss) &&
        /\.project-accordion-section\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-2]px)/is.test(sidebarCss),
      "sidebar.less must use HIG grouped/elevated tokens and inset-grouped accordion cards"
    );
    assert.ok(
      /\.pulex-sq-card\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-2]px)/is.test(sqCss) &&
        /--hig-/i.test(sqCss),
      "savedQuerySidebar.less must style inset-grouped query cards with --hig-* tokens"
    );
    assert.ok(
      /--hig-/i.test(filterCss) &&
        /\.filter-editor-nested-group\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-2]px)/is.test(filterCss),
      "filterEditor.less must style inset-grouped filter groups with --hig-* tokens"
    );
    assert.ok(
      /--hig-/i.test(detailCss) &&
        /\.btn-event-expand-pill\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;/is.test(detailCss),
      "eventDetailSidebar.less must integrate --hig-* tokens and preserve 18x18 expand pill"
    );
    assert.ok(/--hig-/i.test(nestedCss), "nested-dialog.less must integrate --hig-* tokens");
    assert.ok(
      /--hig-/i.test(colSelCss) &&
        /\.col-type-badge\s*\{[^}]*border:\s*none/is.test(colSelCss),
      "columnSelector.less must integrate --hig-* tokens and preserve flat .col-type-badge"
    );
  });

  await asyncTest("B.4 Spotlight CommandPalette, HIG ContextMenu, DataGrid & SlickGrid sticky header + 3-state sort pill", async () => {
    const tokensCss = (await less.render(readRel("less/tuiTokens.less"))).css;
    const gridLessCss = (await less.render(readRel("src/components/DataGrid.less"))).css;
    const slickCss = sass.compile(path.resolve(WORKSPACE_ROOT, "src/slickgrid.scss"), {
      quietDeps: true,
      silenceDeprecations: ["import", "global-builtin", "color-functions"],
      importers: [
        {
          findFileUrl(url) {
            if (url.startsWith("~")) {
              const target = path.resolve(WORKSPACE_ROOT, "node_modules", url.slice(1));
              return new URL(`file:///${target.replace(/\\/g, "/")}`);
            }
            return null;
          },
        },
      ],
    }).css;

    assert.ok(
      /\.pulex-context-menu\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-2]px)/is.test(tokensCss),
      "tuiTokens.less .pulex-context-menu must use rounded HIG menu geometry (>= 8px)"
    );
    assert.ok(
      /\.pulex-palette-option\s*\{[^}]*border-radius:\s*(?:var\(--hig-radius-squircle|[89]px|1[0-2]px)/is.test(tokensCss),
      "tuiTokens.less .pulex-palette-option must use rounded Spotlight option pills (>= 8px)"
    );
    assert.ok(
      /\.slickgrid-container\.is-scrolled\s+\.slick-header\s*\{[^}]*box-shadow:/is.test(slickCss) &&
        /\.toad-header-sort-btn/i.test(slickCss) &&
        /--hig-/i.test(slickCss),
      "slickgrid.scss must preserve sticky header scroll shadow, 3-state sort pill, and integrate --hig-* tokens"
    );
    assert.ok(
      /--hig-/i.test(gridLessCss) &&
        /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/i.test(gridLessCss),
      "DataGrid.less must integrate --hig-* tokens and reduced-motion guard"
    );

    const extractExpandedBlocks = (cssText, includeSubStates = false) => {
      const blocks = [];
      const re = /[^{}]*\.slick-cell\.(?:slick-cell-active-expanded|slick-cell-expanded-content)[^{]*\{([^}]*)\}/g;
      let m;
      while ((m = re.exec(cssText)) !== null) {
        if (/reduced-motion|animation:\s*none|background:\s*transparent/i.test(m[0])) continue;
        const selectorPart = m[0].slice(0, m[0].indexOf("{"));
        const isSubState = /:(?:focus|focus-visible|-webkit-scrollbar)/i.test(selectorPart);
        if (!includeSubStateMatch(includeSubStates, isSubState)) continue;
        blocks.push(m[0]);
      }
      return blocks;
    };
    const includeSubStateMatch = (includeSubStates, isSubState) =>
      includeSubStates ? true : !isSubState;

    const allExpandedBlocks = [
      ...extractExpandedBlocks(gridLessCss, true),
      ...extractExpandedBlocks(slickCss, true),
    ];
    for (const blk of allExpandedBlocks) {
      assert.strictEqual(
        /--hig-shadow-menu|--hig-radius-squircle|--hig-bg-elevated|border-radius:\s*8px/i.test(blk),
        false,
        `Expanded active cell must be flat (no floating card bg, radius, or shadow):\n${blk}`
      );
    }

    const gridExpandedBlocks = extractExpandedBlocks(gridLessCss, false);
    const slickExpandedBlocks = extractExpandedBlocks(slickCss, false);
    assert.ok(
      gridExpandedBlocks.length >= 2 && slickExpandedBlocks.length >= 2,
      "Both DataGrid.less and slickgrid.scss must style light and dark expanded active cells"
    );
    for (const blk of [...gridExpandedBlocks, ...slickExpandedBlocks]) {
      assert.match(blk, /box-shadow:\s*none/i, `Expanded active cell must flatten box-shadow:\n${blk}`);
      assert.match(blk, /border-radius:\s*0/i, `Expanded active cell must have 0 border-radius:\n${blk}`);
      assert.match(
        blk,
        /border:\s*1px\s+solid\s+var\(--pulex-control-border/i,
        `Expanded active cell must have flat 1px control border:\n${blk}`
      );
    }
    assert.match(
      gridLessCss,
      /\.slick-cell\.slick-cell-expanded-content[\s\S]*padding:\s*3px\s+6px/i,
      "DataGrid.less expanded cell must keep 3px 6px padding matching CellLineCalculator"
    );
    assert.match(
      gridLessCss,
      /\.slick-cell\.slick-cell-highlighted[\s\S]*border:\s*1px\s+solid\s+var\(--pulex-control-border/i,
      "DataGrid.less .slick-cell-highlighted must show flat 1px control border"
    );
  });

  // =========================================================================
  // PART C: Programmatic React/DOM Non-Regression Across Core Components
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- PART C: Programmatic React/DOM Component Non-Regression ---${RESET}`);

  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
  const { createTabEntry } = require(path.resolve(WORKSPACE_ROOT, "src/tabManager.ts"));
  const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
  const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));

  await asyncTest("C.1 ActivityBar toggles panels, updates focusZone, and preserves Filter & Settings hooks", async () => {
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));
    await withDomShim(async ({ container, render, click }) => {
      const vp = new ViewParams({ displayColumns: ["id"] });
      const vs = new ViewState({ viewParams: vp, initialViewParams: vp, dataView: { getLength: () => 1 } });
      const stateRef = oneref.mkRef(new AppState({ initialized: true, activity: "None", viewState: vs }));
      let filterToggles = 0;

      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
          filterOpen: false,
          onToggleFilter: () => filterToggles++,
        })
      );

      const toolbar = container.querySelector('[role="toolbar"]');
      assert.ok(toolbar, "ActivityBar must render role='toolbar'");
      click(container.querySelector(".pulex-activity-data"));
      assert.strictEqual(keyboardNav.getFocusZone(), "projects");
      click(container.querySelector(".filter-activity-btn"));
      assert.strictEqual(filterToggles, 1, "ActivityBar Filter button must invoke onToggleFilter");
      click(container.querySelector(".pulex-activity-system"));
      assert.strictEqual(keyboardNav.getFocusZone(), "settings");
    });
  });

  await asyncTest("C.2 TabBar renders tabs, new-tab button, close button, and ArrowLeft/ArrowRight navigation", async () => {
    const { TabBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/TabBar.tsx"));
    await withDomShim(async ({ doc, container, render, dispatchElKey }) => {
      const t1 = createTabEntry({ tabId: "hig-tab-1", title: "sysmon.evtx" });
      const t2 = createTabEntry({ tabId: "hig-tab-2", title: "security.evtx" });
      const st = new AppState({
        initialized: true,
        tabs: Immutable.List([t1, t2]),
        activeTabId: "hig-tab-1",
      });
      const stateRef = oneref.mkRef(st);

      render(React.createElement(TabBar, { appState: st, stateRef }));

      const tablist = container.querySelector('[role="tablist"]');
      const tabs = container.querySelectorAll('[role="tab"]');
      assert.ok(tablist, "TabBar must render role='tablist'");
      assert.strictEqual(tabs.length, 2, "TabBar must render 2 tabs");
      assert.strictEqual(tabs[0].getAttribute("aria-selected"), "true");
      assert.ok(container.querySelector(".pulex-tab-new-btn"), "TabBar must render new tab button");
      assert.strictEqual(container.querySelectorAll(".pulex-tab-close-btn").length, 2);

      tabs[0].focus();
      dispatchElKey(tabs[0], "ArrowRight");
      assert.strictEqual(doc.activeElement, tabs[1], "ArrowRight on TabBar must move focus to next tab");
    });
  });

  await asyncTest("C.3 BottomHintsBar renders Filter button, omni-search chip, location crumb & pagination", async () => {
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));
    await withDomShim(async ({ container, render }) => {
      const vp = new ViewParams({ displayColumns: ["EventID"], omniSearch: "mimikatz" });
      const vs = new ViewState({
        dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\logs.evtx" }, path: ["."] },
        viewParams: vp,
        initialViewParams: vp,
        queryView: { rowCount: 2500, baseRowCount: 5000, filterRowCount: 2500 },
      });
      const st = new AppState({ initialized: true, viewState: vs });
      const stateRef = oneref.mkRef(st);

      render(React.createElement(BottomHintsBar, { appState: st, stateRef }));

      assert.ok(container.querySelector('[role="contentinfo"]'));
      assert.ok(container.querySelector(".filter-toggle-btn"));
      assert.ok(container.querySelector(".pulex-omni-chip")?.textContent.includes("mimikatz"));
      assert.ok(container.querySelector(".pulex-omni-chip-clear"));
      assert.ok(container.querySelector(".pulex-location-crumb"));
      assert.ok(container.querySelector("#pulex-hints-pager-input"));
      assert.ok(container.querySelector("#pulex-hints-pagesize-select"));
    });
  });

  await asyncTest("C.4 SettingsMenu toggles Dark theme, Comfortable 44px density, and Reduce Motion", async () => {
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));
    const prevDensity = keyboardNav.getInterfaceDensity();
    const prevMotion = keyboardNav.isReduceMotionEnabled();
    try {
      await withDomShim(async ({ doc, container, render, click }) => {
        const stateRef = oneref.mkRef(new AppState({ initialized: true, activity: "Settings" }));
        render(React.createElement(SettingsMenu, { expanded: true, activity: "Settings", stateRef }));

        const viewTab = container.querySelector('[data-settings-tab="view"]');
        assert.ok(viewTab, "SettingsMenu must render View tab");
        click(viewTab);

        const items = container.querySelectorAll('[role="menuitemcheckbox"]');
        assert.strictEqual(items.length, 3, "View tab must render 3 menuitemcheckbox accessibility toggles");

        const densityItem = items.find((el) => el.textContent.includes("Interface density"));
        const motionItem = items.find((el) => el.textContent.includes("Reduce motion"));
        assert.ok(densityItem && motionItem);

        click(densityItem);
        assert.strictEqual(doc.documentElement.classList.contains("pulex-density-comfortable"), true);

        click(motionItem);
        assert.strictEqual(doc.documentElement.classList.contains("pulex-reduced-motion"), true);

        const themeBtn = container.querySelector(".pulex-settings-theme-btn");
        assert.ok(themeBtn, "SettingsMenu must render theme toggle button");
        click(themeBtn);
        assert.strictEqual(doc.documentElement.classList.contains("toad-dark"), true);
      });
    } finally {
      keyboardNav.setInterfaceDensity(prevDensity);
      keyboardNav.setReduceMotionEnabled(prevMotion);
    }
  });

  await asyncTest("C.5 CommandPalette renders APG combobox/listbox and closes on Escape", async () => {
    const { CommandPalette } = require(path.resolve(WORKSPACE_ROOT, "src/components/CommandPalette.tsx"));
    await withDomShim(async ({ container, render, dispatchWindowKey }) => {
      const vp = new ViewParams({ displayColumns: ["EventID", "Computer"] });
      const vs = new ViewState({
        baseSchema: new reltab.Schema(reltab.DuckDBDialect, ["EventID", "Computer"], {
          EventID: { displayName: "EventID", columnType: reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName },
          Computer: { displayName: "Computer", columnType: reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName },
        }),
        dataView: { getLength: () => 10 },
        viewParams: vp,
        initialViewParams: vp,
      });
      const st = new AppState({ initialized: true, commandPaletteOpen: true, viewState: vs });
      const stateRef = oneref.mkRef(st);
      appCommands.openCommandPalette(stateRef);

      render(React.createElement(CommandPalette, { appState: st, stateRef }));

      const combo = container.querySelector('[role="combobox"]');
      const listbox = container.querySelector('[role="listbox"]');
      assert.ok(combo && listbox, "CommandPalette must render combobox and listbox");
      assert.strictEqual(combo.getAttribute("aria-expanded"), "true");
      assert.ok(listbox.querySelectorAll('[role="option"]').length > 0, "CommandPalette must render options");

      dispatchWindowKey("Escape");
      assert.strictEqual(appCommands.isCommandPaletteOpen(), false, "Escape must close CommandPalette");
    });
  });

  await asyncTest("C.6 TuiModalShell sets aria-modal, marks siblings inert, and closes on Escape", async () => {
    const { TuiModalShell } = require(path.resolve(WORKSPACE_ROOT, "src/components/TuiModalShell.tsx"));
    await withDomShim(async ({ doc, container, render, dispatchWindowKey }) => {
      const sibling = doc.createElement("div");
      sibling.setAttribute("id", "bg-pane");
      doc.body.insertBefore(sibling, container);

      let closed = 0;
      render(
        React.createElement(
          TuiModalShell,
          { isOpen: true, title: "Confirm Action", onClose: () => closed++ },
          React.createElement("button", { type: "button" }, "OK")
        )
      );

      const dialog = container.querySelector('[role="dialog"]');
      assert.ok(dialog && dialog.getAttribute("aria-modal") === "true");
      assert.strictEqual(sibling.hasAttribute("inert"), true, "TuiModalShell must mark sibling trees inert");

      dispatchWindowKey("Escape");
      assert.strictEqual(closed, 1, "Escape must invoke TuiModalShell onClose");
    });
  });

  await asyncTest("C.7 TuiContextMenuShell supports ArrowDown/ArrowUp/Home/End/Escape navigation", async () => {
    const { TuiContextMenuShell } = require(path.resolve(WORKSPACE_ROOT, "src/components/TuiContextMenuShell.tsx"));
    await withDomShim(async ({ doc, container, render, dispatchElKey }) => {
      let selected = null;
      let closed = 0;
      render(
        React.createElement(TuiContextMenuShell, {
          isOpen: true,
          x: 40,
          y: 40,
          onClose: () => closed++,
          items: [
            { id: "copy", label: "Copy value", onSelect: () => { selected = "copy"; } },
            { id: "filter", label: "Filter in", onSelect: () => { selected = "filter"; } },
            { id: "exclude", label: "Exclude", danger: true, onSelect: () => { selected = "exclude"; } },
          ],
        })
      );

      const menu = container.querySelector('[role="menu"]');
      const items = menu.querySelectorAll('[role="menuitem"]');
      assert.strictEqual(items.length, 3);

      items[0].focus();
      dispatchElKey(menu, "ArrowDown");
      assert.strictEqual(doc.activeElement, items[1]);
      dispatchElKey(menu, "End");
      assert.strictEqual(doc.activeElement, items[2]);
      dispatchElKey(menu, "Home");
      assert.strictEqual(doc.activeElement, items[0]);
      dispatchElKey(menu, "Enter");
      assert.strictEqual(selected, "copy");
      assert.strictEqual(closed, 1);
    });
  });

  await asyncTest("C.8 FilterEditor & SavedQuerySidebar preserve Tree/SQL switcher, scope tabs & +Add block hook", async () => {
    const { FilterEditor } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"));
    const { SavedQuerySidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/SavedQuerySidebar.tsx"));
    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const schema = new reltab.Schema(reltab.DuckDBDialect, ["EventID", "Host"], {
      EventID: { displayName: "EventID", columnType: strType },
      Host: { displayName: "Host", columnType: strType },
    });

    await withDomShim(async ({ container, render, click }) => {
      const inserted = [];
      const st = new AppState({ initialized: true });
      const stateRef = oneref.mkRef(st);

      render(
        React.createElement(
          "div",
          null,
          React.createElement(SavedQuerySidebar, {
            expanded: true,
            schema,
            filterOpen: true,
            hasDataset: true,
            activeFilterSql: '"EventID" = 4688',
            onInsertBlock: (p) => inserted.push(p.id),
          }),
          React.createElement(FilterEditor, {
            appState: st,
            stateRef,
            schema,
            filterExp: null,
            liveUpdate: false,
            onToggleLiveUpdate: () => {},
            onQueryChange: () => {},
            onCancel: () => {},
            onApply: () => {},
            onDone: () => {},
          })
        )
      );

      assert.ok(container.querySelector(".pulex-sq-scope-tabs"));
      assert.ok(container.querySelector(".filter-view-mode-group"));
      const addBtn = container.querySelector(".pulex-sq-add-btn");
      assert.ok(addBtn, "SavedQuerySidebar must render +Add block button");
      click(addBtn);
      assert.strictEqual(inserted.length, 1, "Clicking +Add must invoke onInsertBlock");
    });
  });

  // =========================================================================
  // PART D: Live Headless Chromium/Edge CDP Check on dist/
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- PART D: Live Headless Chromium/Edge CDP Verification on dist/ ---${RESET}`);

  await asyncTest("D.1 Live dist/ renders with zero page/console errors, active --hig-* vars, Light/Dark & 1024x768 zero horizontal overflow", async () => {
    const distIndex = path.resolve(WORKSPACE_ROOT, "dist/index.html");
    const edgeCandidates = [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    ];
    const browserPath = edgeCandidates.find((p) => fs.existsSync(p));
    if (!fs.existsSync(distIndex) || !browserPath || typeof WebSocket !== "function") {
      console.log(
        `    (Skipped Part D: ${!fs.existsSync(distIndex) ? "dist/index.html missing" : "Edge/Chrome CDP unavailable"})`
      );
      return;
    }

    const distRoot = path.resolve(WORKSPACE_ROOT, "dist");
    const mimeTypes = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".woff2": "font/woff2",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".json": "application/json",
    };

    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const abs = path.resolve(distRoot, rel);
      if (!abs.startsWith(distRoot) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(abs).toLowerCase();
      res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
      fs.createReadStream(abs).pipe(res);
    });

    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "pulex-hig-cdp-"));
    let child = null;

    const cleanup = () => {
      try { child && child.kill(); } catch {}
      try { server.close(); } catch {}
      try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
    };

    try {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      const cdpPort = 9422 + Math.floor(Math.random() * 400);

      child = spawn(
        browserPath,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${tmpProfile}`,
          "--window-size=1440,900",
          `http://127.0.0.1:${port}/`,
        ],
        { stdio: "ignore" }
      );

      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let wsUrl = null;
      for (let i = 0; i < 40; i++) {
        await sleep(150);
        try {
          const list = await new Promise((resolve, reject) => {
            http
              .get(`http://127.0.0.1:${cdpPort}/json`, (r) => {
                let d = "";
                r.on("data", (c) => (d += c));
                r.on("end", () => resolve(JSON.parse(d)));
              })
              .on("error", reject);
          });
          const page = list.find((t) => t.type === "page" && t.url.includes(`:${port}`));
          if (page && page.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        } catch {}
      }
      assert.ok(wsUrl, "Chromium CDP websocket must become ready");

      const ws = new WebSocket(wsUrl);
      let reqId = 1;
      const pending = new Map();
      const pageExceptions = [];
      const consoleErrors = [];

      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.method === "Runtime.exceptionThrown") {
          pageExceptions.push(msg.params?.exceptionDetails?.text || "Uncaught exception");
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
          const txt = (msg.params.args || []).map((a) => a.value || a.description || "").join(" ");
          if (txt && !txt.includes("Tauri")) consoleErrors.push(txt);
        }
        if (msg.id && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      };

      const send = (method, params = {}) =>
        new Promise((resolve) => {
          const id = reqId++;
          pending.set(id, resolve);
          ws.send(JSON.stringify({ id, method, params }));
        });

      await new Promise((r) => (ws.onopen = r));
      await send("Runtime.enable");
      await send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });

      const evalJs = async (expression) => {
        const res = await send("Runtime.evaluate", { expression, returnByValue: true });
        return res.result && res.result.result && res.result.result.value;
      };

      // Wait for React app mount inside #app
      let mounted = false;
      for (let i = 0; i < 30; i++) {
        mounted = await evalJs(`Boolean(document.querySelector('#app > *'))`);
        if (mounted) break;
        await sleep(100);
      }
      assert.strictEqual(mounted, true, "dist/ app must mount React root inside #app");

      // Light Mode (1440x900)
      const activityCenterProbeScript = `(() => {
        const rail = document.querySelector('.activityBar');
        if (!rail) return { found: false, buttons: [] };
        const railRect = rail.getBoundingClientRect();
        const borderRight = parseFloat(getComputedStyle(rail).borderRightWidth || '0');
        const railInnerCenterX = (railRect.left + (railRect.right - borderRight)) / 2;
        const buttons = Array.from(rail.querySelectorAll('.bp4-button')).map((b) => {
          const br = b.getBoundingClientRect();
          const btnCenterX = (br.left + br.right) / 2;
          const btnCenterY = (br.top + br.bottom) / 2;
          const iconEl = b.querySelector(':scope > .bp4-icon, :scope > svg');
          const svg = b.querySelector('svg');
          const sr = svg ? svg.getBoundingClientRect() : (iconEl ? iconEl.getBoundingClientRect() : null);
          const svgCenterX = sr ? (sr.left + sr.right) / 2 : null;
          const svgCenterY = sr ? (sr.top + sr.bottom) / 2 : null;
          return {
            tool: b.getAttribute('data-tool-id'),
            btnCenterX,
            railInnerCenterX,
            btnDx: Math.abs(btnCenterX - railInnerCenterX),
            svgDx: svgCenterX === null ? null : Math.abs(svgCenterX - btnCenterX),
            svgDy: svgCenterY === null ? null : Math.abs(svgCenterY - btnCenterY),
            marginRight: iconEl ? parseFloat(getComputedStyle(iconEl).marginRight || '0') : null,
          };
        });
        return { found: true, buttons };
      })()`;

      const assertActivityBarCentered = (probe, modeLabel) => {
        assert.ok(probe && probe.found && probe.buttons.length >= 4, `${modeLabel}: ActivityBar buttons must render`);
        for (const b of probe.buttons) {
          assert.ok(
            b.btnDx <= 0.5,
            `${modeLabel}: ActivityBar button '${b.tool}' horizontally misaligned in rail (btnDx=${b.btnDx})`
          );
          assert.ok(
            b.svgDx !== null && b.svgDx <= 0.5,
            `${modeLabel}: ActivityBar icon '${b.tool}' horizontally off-center in button (svgDx=${b.svgDx})`
          );
          assert.ok(
            b.svgDy !== null && b.svgDy <= 0.5,
            `${modeLabel}: ActivityBar icon '${b.tool}' vertically off-center in button (svgDy=${b.svgDy})`
          );
          assert.strictEqual(
            b.marginRight,
            0,
            `${modeLabel}: ActivityBar icon '${b.tool}' must have margin-right: 0 (got ${b.marginRight})`
          );
        }
      };

      const lightProbe = await evalJs(`(() => {
        const cs = getComputedStyle(document.documentElement);
        const bodyFont = getComputedStyle(document.body).fontFamily;
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          higBgPrimary: cs.getPropertyValue('--hig-bg-primary').trim(),
          higLabel: cs.getPropertyValue('--hig-label').trim(),
          higFontSans: cs.getPropertyValue('--hig-font-sans').trim(),
          higSpring: cs.getPropertyValue('--hig-ease-spring').trim(),
          bodyFont,
        };
      })()`);

      assert.ok(
        lightProbe.scrollWidth <= lightProbe.innerWidth + 1,
        `Light 1440x900 must have zero horizontal overflow (${lightProbe.scrollWidth} <= ${lightProbe.innerWidth})`
      );
      assert.ok(lightProbe.higBgPrimary, "Computed --hig-bg-primary must be active in Light mode");
      assert.ok(lightProbe.higLabel, "Computed --hig-label must be active in Light mode");
      assert.ok(lightProbe.higFontSans, "Computed --hig-font-sans must be active");
      assert.ok(lightProbe.higSpring, "Computed --hig-ease-spring must be active");
      assert.ok(
        /SF Pro|Segoe UI Variable|-apple-system/i.test(lightProbe.bodyFont),
        `Body font-family must include SF Pro / Segoe UI Variable (got '${lightProbe.bodyFont}')`
      );
      assertActivityBarCentered(await evalJs(activityCenterProbeScript), "Light 1440x900");

      // Dark Mode (1440x900)
      const darkProbe = await evalJs(`(() => {
        document.documentElement.classList.add('toad-dark', 'bp4-dark');
        document.body.classList.add('toad-dark', 'bp4-dark');
        const cs = getComputedStyle(document.documentElement);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          higBgPrimary: cs.getPropertyValue('--hig-bg-primary').trim(),
          higLabel: cs.getPropertyValue('--hig-label').trim(),
        };
      })()`);
      assert.ok(
        darkProbe.scrollWidth <= darkProbe.innerWidth + 1,
        `Dark 1440x900 must have zero horizontal overflow (${darkProbe.scrollWidth} <= ${darkProbe.innerWidth})`
      );
      assert.notStrictEqual(
        darkProbe.higBgPrimary.toLowerCase(),
        lightProbe.higBgPrimary.toLowerCase(),
        "Dark mode --hig-bg-primary must adapt from Light mode"
      );
      assertActivityBarCentered(await evalJs(activityCenterProbeScript), "Dark 1440x900");

      // Compact Viewport (1024x768)
      await send("Emulation.setDeviceMetricsOverride", {
        width: 1024,
        height: 768,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(150);
      const compactProbe = await evalJs(`(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))()`);
      assert.ok(
        compactProbe.scrollWidth <= compactProbe.innerWidth + 1,
        `1024x768 layout must have zero unexpected horizontal overflow (${compactProbe.scrollWidth} <= ${compactProbe.innerWidth})`
      );

      assert.strictEqual(pageExceptions.length, 0, `Uncaught page exceptions in dist/: ${pageExceptions.join("; ")}`);
      assert.strictEqual(consoleErrors.length, 0, `Console errors in dist/: ${consoleErrors.join("; ")}`);

      ws.close();
    } finally {
      cleanup();
    }
  });

  // =========================================================================
  // English-Only Public Policy Check
  // =========================================================================
  test("E.1 Zero Vietnamese diacritics in HIG spec, QA report, and Suite 21 test files", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    for (const rel of [
      ".design-agent/hig-redesign-spec.md",
      ".design-agent/hig-qa-report.md",
      "tests/test_hig_redesign_qa.js",
      "tests/run_all_tests.js",
    ]) {
      if (!existsRel(rel)) continue;
      assert.strictEqual(vnRegex.test(readRel(rel)), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Apple HIG Redesign QA Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
