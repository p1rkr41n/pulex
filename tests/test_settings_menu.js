/**
 * test_settings_menu.js
 *
 * Comprehensive Black-Box QA Verification Suite for:
 * - Host Bridge Command Aliases (toad:set_zoom, toad:quit_app)
 * - Shared Action Controller & Global Keyboard Router (src/appCommands.ts)
 * - Inline Settings Sidebar, ActivityBar Toggle & 3 Horizontal Bottom Tabs (File, View, Help) + 3 Icon-Only Quick Actions (Theme, Triggers, Quit)
 * - Runtime React/DOM Rendering, Tab Switching, Disabled States & ArrowLeft/ArrowRight/Home/End Keyboard Navigation
 * - Inline Parse Sidebar (ParseSidebar), Activity "Parse" Sync, Sidebar minWidth/resize, Empty State & Reset/Apply
 * - Zero Blue Focus Outlines Across CSS, LESS, SCSS, Tokens, BlueprintJS, React-Select & SimpleParsePanel
 * - English-Only Public Language Policy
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

const React = require("react");
const ReactDOMClient = require("react-dom/client");
// Load @blueprintjs/core before any DOM shim is attached so dom4 skips browser-only select polyfills.
require("@blueprintjs/core");
const less = require("less");
const oneref = require("oneref");
const {
  COMMAND_ALIAS_MAP,
  REVERSE_COMMAND_ALIAS_MAP,
} = require(path.resolve(
  WORKSPACE_ROOT,
  "packages/host-bridge/src/commandAliases.ts"
));
const { TauriHostAdapter } = require(path.resolve(
  WORKSPACE_ROOT,
  "packages/host-bridge/src/TauriHostAdapter.ts"
));
const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const reltab = require("reltab");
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

let cachedAppCommands = null;
let cachedAppCommandsErr = null;
function requireAppCommands() {
  if (cachedAppCommands) {
    return cachedAppCommands;
  }
  if (cachedAppCommandsErr) {
    throw cachedAppCommandsErr;
  }
  try {
    const modPath = path.resolve(WORKSPACE_ROOT, "src/appCommands.ts");
    cachedAppCommands = require(modPath);
    return cachedAppCommands;
  } catch (err) {
    cachedAppCommandsErr = err;
    throw err;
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
    defaultPrevented: false,
    preventDefaultCalled: false,
    preventDefault() {
      evt.preventDefaultCalled = true;
      evt.defaultPrevented = true;
    },
    ...overrides,
  };
  return evt;
}

function makeMockStateRef({
  dsPath = null,
  dataView = null,
  withViewState = false,
  activity = "None",
  showHiddenCols = false,
} = {}) {
  const vp = new ViewParams({ showHiddenCols });
  const vs = withViewState
    ? new ViewState({
        dsPath,
        dataView,
        viewParams: vp,
        initialViewParams: vp,
      })
    : null;
  const st = new AppState({
    activity,
    viewState: vs,
  });
  return oneref.mkRef(st);
}

async function withMockTauri(handler, fn) {
  const prevMock = globalThis.__tauriMockInvoke;
  globalThis.__tauriMockInvoke = handler;
  try {
    return await fn();
  } finally {
    if (prevMock === undefined) {
      delete globalThis.__tauriMockInvoke;
    } else {
      globalThis.__tauriMockInvoke = prevMock;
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
      this.disabled = false;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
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

    getAttribute(k) {
      if (k === "class") return this.className || null;
      return Object.prototype.hasOwnProperty.call(this.attributes, k)
        ? this.attributes[k]
        : null;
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
        // Parse compound selector made of tag, .class, #id, and [attr] / [attr="val"]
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

  class FakeHTMLIFrameElement extends FakeNode {}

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

  const { doc, FakeNode, FakeHTMLIFrameElement } = createDomShim();
  const winListeners = {};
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
  globalThis.addEventListener = (t, fn) => {
    if (!winListeners[t]) winListeners[t] = [];
    winListeners[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn) => {
    if (winListeners[t]) {
      winListeners[t] = winListeners[t].filter((f) => f !== fn);
    }
  };
  globalThis.dispatchEvent = (ev) => {
    for (const fn of [...(winListeners[ev.type] || [])]) {
      fn(ev);
    }
    return true;
  };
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
    keyDown(el, key, extra = {}) {
      assert.ok(el, `Expected DOM element for keyDown(${key})`);
      let prevented = false;
      React.act(() => {
        el.dispatchEvent({
          type: "keydown",
          key,
          code: extra.code || key,
          bubbles: true,
          cancelable: true,
          preventDefault() {
            prevented = true;
            this.defaultPrevented = true;
          },
          ...extra,
        });
      });
      return prevented;
    },
    mouseDown(el, extra = {}) {
      assert.ok(el, "Expected DOM element for mouseDown");
      React.act(() => {
        el.dispatchEvent({
          type: "mousedown",
          bubbles: true,
          cancelable: true,
          clientX: 0,
          clientY: 0,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this._stopped = true;
          },
          ...extra,
        });
      });
    },
    dispatchWindowEvent(type, extra = {}) {
      React.act(() => {
        globalThis.dispatchEvent(new globalThis.MouseEvent(type, extra));
      });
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
    for (const k of keys) {
      if (prev[k]) {
        Object.defineProperty(globalThis, k, prev[k]);
      } else {
        delete globalThis[k];
      }
    }
  }
}

/**
 * Extracts all `{ ... }` blocks belonging to focus-related selectors
 * (`:focus`, `:focus-visible`, `:focus-within`, `.is-focused`) from LESS/CSS/SCSS source.
 */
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

    // Walk forward until the opening '{' of this selector list, then capture balanced block.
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

async function runSettingsMenuTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}     PULEX SETTINGS SIDEBAR, FOCUS & SHORTCUTS VERIFICATION SUITE     ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // -------------------------------------------------------------------------
  // SECTION 1: Host Bridge Command Aliases
  // -------------------------------------------------------------------------
  console.log(`${BOLD}${YELLOW}--- SECTION 1: Host Bridge Command Aliases (toad:set_zoom & toad:quit_app) ---${RESET}`);

  test("1.1 COMMAND_ALIAS_MAP & REVERSE_COMMAND_ALIAS_MAP map zoom and quit aliases cleanly", () => {
    assert.strictEqual(COMMAND_ALIAS_MAP["toad:set_zoom"], "setZoom");
    assert.strictEqual(COMMAND_ALIAS_MAP["toad:quit_app"], "quitApp");

    assert.strictEqual(REVERSE_COMMAND_ALIAS_MAP["setZoom"], "toad:set_zoom");
    assert.strictEqual(REVERSE_COMMAND_ALIAS_MAP["pulex:set_zoom"], "toad:set_zoom");
    assert.strictEqual(REVERSE_COMMAND_ALIAS_MAP["set_zoom"], "toad:set_zoom");

    assert.strictEqual(REVERSE_COMMAND_ALIAS_MAP["quitApp"], "toad:quit_app");
    assert.strictEqual(REVERSE_COMMAND_ALIAS_MAP["pulex:quit_app"], "toad:quit_app");
    assert.strictEqual(REVERSE_COMMAND_ALIAS_MAP["quit_app"], "toad:quit_app");
  });

  await asyncTest("1.2 TauriHostAdapter resolves legacy/alias zoom & quit commands to canonical Tauri commands", async () => {
    const seen = [];
    await withMockTauri(
      async (cmd, args) => {
        seen.push({ cmd, args });
        return { ok: true, cmd };
      },
      async () => {
        const adapter = new TauriHostAdapter();
        await adapter.invoke("setZoom", { factor: 1.2 });
        await adapter.invoke("pulex:set_zoom", { factor: 1.3 });
        await adapter.invoke("set_zoom", { factor: 0.9 });
        await adapter.invoke("quitApp", {});
        await adapter.invoke("pulex:quit_app", {});
        await adapter.invoke("quit_app", {});
      }
    );

    assert.deepStrictEqual(
      seen.map((s) => s.cmd),
      [
        "toad:set_zoom",
        "toad:set_zoom",
        "toad:set_zoom",
        "toad:quit_app",
        "toad:quit_app",
        "toad:quit_app",
      ]
    );
  });

  // -------------------------------------------------------------------------
  // SECTION 2: src/appCommands.ts Controller, Zoom, Dialog & Safe Guards
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: src/appCommands.ts Controller, Zoom, Dialog & Safe Guards ---${RESET}`);

  test("2.1 clampZoomFactor enforces [0.5, 2.5], 1-decimal rounding, and finite fallback", () => {
    const appCommands = requireAppCommands();
    assert.strictEqual(appCommands.PULEX_ISSUES_URL, "https://github.com/HelloKittyXamKinLung/pulex/issues");
    assert.strictEqual(appCommands.MIN_ZOOM, 0.5);
    assert.strictEqual(appCommands.MAX_ZOOM, 2.5);
    assert.strictEqual(appCommands.ZOOM_STEP, 0.1);

    assert.strictEqual(appCommands.clampZoomFactor(1.0), 1.0);
    assert.strictEqual(appCommands.clampZoomFactor(0.5), 0.5);
    assert.strictEqual(appCommands.clampZoomFactor(2.5), 2.5);
    assert.strictEqual(appCommands.clampZoomFactor(0.1), 0.5);
    assert.strictEqual(appCommands.clampZoomFactor(-2.0), 0.5);
    assert.strictEqual(appCommands.clampZoomFactor(3.8), 2.5);
    assert.strictEqual(appCommands.clampZoomFactor(1.14), 1.1);
    assert.strictEqual(appCommands.clampZoomFactor(1.16), 1.2);
    assert.strictEqual(appCommands.clampZoomFactor(Number.NaN), 1.0);
    assert.strictEqual(appCommands.clampZoomFactor(Number.POSITIVE_INFINITY), 1.0);
    assert.strictEqual(appCommands.clampZoomFactor(Number.NEGATIVE_INFINITY), 1.0);
  });

  await asyncTest("2.2 zoomIn/zoomOut/zoomReset/setZoomFactor invoke toad:set_zoom, notify subscribers, and ignore stale IPC responses", async () => {
    const appCommands = requireAppCommands();
    const calls = [];
    const notifications = [];
    const unsub = appCommands.subscribeZoom((zoom, percent) => {
      notifications.push({ zoom, percent });
    });

    try {
      await withMockTauri(
        async (cmd, args) => {
          calls.push({ cmd, args });
          return { zoom: args.factor, percent: Math.round(args.factor * 100) };
        },
        async () => {
          await appCommands.zoomReset();
          assert.strictEqual(appCommands.getZoomFactor(), 1.0);
          assert.strictEqual(appCommands.getZoomPercent(), 100);

          const up = await appCommands.zoomIn();
          assert.strictEqual(up.zoom, 1.1);
          assert.strictEqual(up.percent, 110);
          assert.strictEqual(appCommands.getZoomFactor(), 1.1);
          assert.strictEqual(appCommands.getZoomPercent(), 110);

          const down = await appCommands.zoomOut();
          assert.strictEqual(down.zoom, 1.0);
          assert.strictEqual(down.percent, 100);

          await appCommands.setZoomFactor(5.0);
          assert.strictEqual(appCommands.getZoomFactor(), 2.5);
          await appCommands.zoomIn();
          assert.strictEqual(appCommands.getZoomFactor(), 2.5);

          await appCommands.setZoomFactor(0.1);
          assert.strictEqual(appCommands.getZoomFactor(), 0.5);
          await appCommands.zoomOut();
          assert.strictEqual(appCommands.getZoomFactor(), 0.5);

          await appCommands.zoomReset();
          assert.strictEqual(appCommands.getZoomFactor(), 1.0);
        }
      );

      assert.ok(calls.length >= 6);
      for (const c of calls) {
        assert.strictEqual(c.cmd, "toad:set_zoom");
        assert.strictEqual(typeof c.args.factor, "number");
        assert.strictEqual(c.args.factor, c.args.zoom);
      }
      assert.ok(notifications.length >= 6);

      // Out-of-order IPC reconciliation guard: stale slow response must not overwrite newer zoom
      let resolveSlow;
      const slowPromise = new Promise((res) => {
        resolveSlow = res;
      });
      await withMockTauri(
        async (_cmd, args) => {
          if (args.factor === 1.4) {
            await slowPromise;
            return { zoom: 1.4, percent: 140 };
          }
          return { zoom: args.factor, percent: Math.round(args.factor * 100) };
        },
        async () => {
          const p1 = appCommands.setZoomFactor(1.4);
          const p2 = appCommands.setZoomFactor(1.8);
          await p2;
          assert.strictEqual(appCommands.getZoomFactor(), 1.8);
          resolveSlow();
          await p1;
          assert.strictEqual(appCommands.getZoomFactor(), 1.8);
          assert.strictEqual(appCommands.getZoomPercent(), 180);
        }
      );
    } finally {
      unsub();
      await withMockTauri(async () => ({ zoom: 1.0, percent: 100 }), async () => {
        await appCommands.zoomReset();
      });
    }
  });

  await asyncTest("2.3 Commands handle bridge rejection or absent bridge safely without unhandled rejections", async () => {
    const appCommands = requireAppCommands();
    const stateRef = makeMockStateRef();

    // Case A: bridge throws/rejects
    await withMockTauri(
      async () => {
        throw new Error("Simulated IPC rejection");
      },
      async () => {
        const z = await appCommands.setZoomFactor(1.3);
        assert.strictEqual(z.zoom, 1.3);
        assert.strictEqual(appCommands.getZoomFactor(), 1.3);
        await appCommands.quitApp();
        await appCommands.newTab(stateRef);
        await appCommands.duplicateActiveTab(stateRef);
        await appCommands.closeActiveTab(stateRef);
        await appCommands.openFeedback();
        await appCommands.openSampleDataset(stateRef);
        await appCommands.saveWorkspaceAs(stateRef);
      }
    );

    // Case B: __tauriMockInvoke absent (non-Tauri browser/headless context)
    await withMockTauri(undefined, async () => {
      const z = await appCommands.zoomReset();
      assert.strictEqual(z.zoom, 1.0);
      await appCommands.quitApp();
      await appCommands.openFeedback();
    });
  });

  await asyncTest("2.4 quitApp, openFeedback, openSampleDataset invoke expected IPC commands and tab commands manage tabs", async () => {
    const appCommands = requireAppCommands();
    const calls = [];
    const stateRef = makeMockStateRef();

    await withMockTauri(
      async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "toad:open_example") {
          return { success: true, filePath: "" };
        }
        return { success: true };
      },
      async () => {
        const createdId = await appCommands.newTab(stateRef);
        assert.ok(createdId, "newTab must return created tabId");
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 1);
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, createdId);

        const dupId = await appCommands.duplicateActiveTab(stateRef);
        assert.ok(dupId && dupId !== createdId);
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 2);

        await appCommands.closeActiveTab(stateRef);
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 1);

        await appCommands.openFeedback();
        await appCommands.openSampleDataset(stateRef);
        await appCommands.quitApp();
      }
    );

    assert.strictEqual(calls[0].cmd, "toad:open_url");
    assert.strictEqual(
      calls[0].args.url,
      "https://github.com/HelloKittyXamKinLung/pulex/issues"
    );
    assert.strictEqual(calls[1].cmd, "toad:open_example");
    assert.strictEqual(calls[2].cmd, "toad:quit_app");
  });

  test("2.5 AboutDialog reactive store transitions open/closed and notifies subscribers", () => {
    const appCommands = requireAppCommands();
    appCommands.closeAboutDialog();
    assert.strictEqual(appCommands.isAboutDialogOpen(), false);

    const events = [];
    const unsub = appCommands.subscribeAboutDialog((open) => {
      events.push(open);
    });

    try {
      appCommands.openAboutDialog();
      assert.strictEqual(appCommands.isAboutDialogOpen(), true);
      appCommands.closeAboutDialog();
      assert.strictEqual(appCommands.isAboutDialogOpen(), false);
      unsub();
      appCommands.openAboutDialog();
      appCommands.closeAboutDialog();
      assert.deepStrictEqual(events, [true, false]);
    } finally {
      unsub();
      appCommands.closeAboutDialog();
    }
  });

  await asyncTest("2.6 reloadCurrentFile, openExportDialog, toggleShowHiddenCols guard null state, and toggleSidebar flips activity", async () => {
    const appCommands = requireAppCommands();

    const emptyRef = makeMockStateRef({ withViewState: false });
    await appCommands.reloadCurrentFile(emptyRef);
    appCommands.openExportDialog(emptyRef);
    assert.strictEqual(oneref.mutableGet(emptyRef).exportBeginDialogOpen, false);
    appCommands.toggleShowHiddenCols(emptyRef);

    const noDsRef = makeMockStateRef({ withViewState: true, dsPath: null, dataView: null, showHiddenCols: false });
    await appCommands.reloadCurrentFile(noDsRef);
    appCommands.openExportDialog(noDsRef);
    assert.strictEqual(oneref.mutableGet(noDsRef).exportBeginDialogOpen, false);

    appCommands.toggleShowHiddenCols(noDsRef);
    assert.strictEqual(oneref.mutableGet(noDsRef).viewState.viewParams.showHiddenCols, true);
    appCommands.toggleShowHiddenCols(noDsRef);
    assert.strictEqual(oneref.mutableGet(noDsRef).viewState.viewParams.showHiddenCols, false);

    await appCommands.toggleSidebar(noDsRef);
    assert.strictEqual(oneref.mutableGet(noDsRef).activity, "DataSource");
    await appCommands.toggleSidebar(noDsRef);
    assert.strictEqual(oneref.mutableGet(noDsRef).activity, "None");
  });

  // -------------------------------------------------------------------------
  // SECTION 3: handleGlobalKeyDown Shortcut Routing & Edge Cases
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: handleGlobalKeyDown Shortcut Routing & Edge Cases ---${RESET}`);

  await asyncTest("3.1 F5 and Ctrl+R preventDefault BEFORE repeat guard (including CapsLock 'R')", async () => {
    const appCommands = requireAppCommands();
    const stateRef = makeMockStateRef({ withViewState: false });

    const f5Evt = makeKeyEvent({ key: "F5", code: "F5" });
    assert.strictEqual(appCommands.handleGlobalKeyDown(f5Evt, stateRef), true);
    assert.strictEqual(f5Evt.preventDefaultCalled, true);

    const f5RepeatEvt = makeKeyEvent({ key: "F5", code: "F5", repeat: true });
    assert.strictEqual(appCommands.handleGlobalKeyDown(f5RepeatEvt, stateRef), true);
    assert.strictEqual(
      f5RepeatEvt.preventDefaultCalled,
      true,
      "F5 repeat event must still call preventDefault() so WebView2 never reloads"
    );

    const ctrlREvt = makeKeyEvent({ key: "r", ctrlKey: true });
    assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlREvt, stateRef), true);
    assert.strictEqual(ctrlREvt.preventDefaultCalled, true);

    const capsCtrlREvt = makeKeyEvent({ key: "R", ctrlKey: true });
    assert.strictEqual(appCommands.handleGlobalKeyDown(capsCtrlREvt, stateRef), true);
    assert.strictEqual(capsCtrlREvt.preventDefaultCalled, true);

    const ctrlRRepeatEvt = makeKeyEvent({ key: "r", ctrlKey: true, repeat: true });
    assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlRRepeatEvt, stateRef), true);
    assert.strictEqual(
      ctrlRRepeatEvt.preventDefaultCalled,
      true,
      "Ctrl+R repeat event must still call preventDefault() before repeat guard returns"
    );
  });

  await asyncTest("3.2 All global shortcuts (Ctrl+F/T/Shift+T/W/Tab/PageDown/PageUp/1..9/O/Shift+O/Shift+S/B/Shift+H/0/+/- and CapsLock) route cleanly", async () => {
    const appCommands = requireAppCommands();
    const calls = [];
    const stateRef = makeMockStateRef({ withViewState: true, showHiddenCols: false, activity: "None" });

    await withMockTauri(
      async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "toad:open_file_dialog" || cmd === "plugin:dialog|open") {
          return [];
        }
        if (cmd === "toad:save_workspace") {
          return { canceled: true };
        }
        return { zoom: args?.factor ?? 1.0, percent: Math.round((args?.factor ?? 1.0) * 100), success: true };
      },
      async () => {
        // Ctrl+F -> toggleFilterPanel
        let filterToggled = 0;
        const ctrlF = makeKeyEvent({ key: "F", ctrlKey: true }); // CapsLock uppercase
        assert.strictEqual(
          appCommands.handleGlobalKeyDown(ctrlF, stateRef, {
            toggleFilterPanel: () => {
              filterToggled++;
            },
          }),
          true
        );
        assert.strictEqual(ctrlF.preventDefaultCalled, true);
        assert.strictEqual(filterToggled, 1);

        // Ctrl+T (and repeat guard), Ctrl+Shift+D (Duplicate), Ctrl+W + Ctrl+Shift+T (Reopen Closed Tab), Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+PageDown, Ctrl+PageUp, Ctrl+1..9
        const ctrlT = makeKeyEvent({ key: "T", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlT, stateRef), true);
        assert.strictEqual(ctrlT.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 1);

        const ctrlTRepeat = makeKeyEvent({ key: "t", ctrlKey: true, repeat: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlTRepeat, stateRef), true);
        assert.strictEqual(ctrlTRepeat.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 1, "e.repeat on Ctrl+T must suppress duplicate tab creation");

        const ctrlShiftD = makeKeyEvent({ key: "D", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftD, stateRef), true);
        assert.strictEqual(ctrlShiftD.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 2, "Ctrl+Shift+D must duplicate active tab");

        const firstTabId = oneref.mutableGet(stateRef).tabs.get(0).tabId;
        const secondTabId = oneref.mutableGet(stateRef).tabs.get(1).tabId;
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, secondTabId);

        const ctrlTab = makeKeyEvent({ key: "Tab", code: "Tab", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlTab, stateRef), true);
        assert.strictEqual(ctrlTab.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, firstTabId);

        const ctrlShiftTab = makeKeyEvent({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftTab, stateRef), true);
        assert.strictEqual(ctrlShiftTab.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, secondTabId);

        const ctrlPageDown = makeKeyEvent({ key: "PageDown", code: "PageDown", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlPageDown, stateRef), true);
        assert.strictEqual(ctrlPageDown.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, firstTabId);

        const ctrlPageUp = makeKeyEvent({ key: "PageUp", code: "PageUp", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlPageUp, stateRef), true);
        assert.strictEqual(ctrlPageUp.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, secondTabId);

        const ctrl1 = makeKeyEvent({ key: "1", code: "Digit1", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrl1, stateRef), true);
        assert.strictEqual(ctrl1.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, firstTabId);

        const ctrl9 = makeKeyEvent({ key: "9", code: "Digit9", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrl9, stateRef), true);
        assert.strictEqual(ctrl9.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activeTabId, secondTabId);

        const ctrlW = makeKeyEvent({ key: "W", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlW, stateRef), true);
        assert.strictEqual(ctrlW.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 1);

        // Ctrl+Shift+T reopens the closed tab
        const ctrlShiftT = makeKeyEvent({ key: "T", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftT, stateRef), true);
        assert.strictEqual(ctrlShiftT.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 2, "Ctrl+Shift+T must reopen last closed tab");

        // Close both tabs cleanly
        assert.strictEqual(appCommands.handleGlobalKeyDown(makeKeyEvent({ key: "w", ctrlKey: true }), stateRef), true);
        await new Promise((r) => setTimeout(r, 10));
        const ctrlW2 = makeKeyEvent({ key: "w", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlW2, stateRef), true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).tabs.size, 0);

        // Restore legacy viewState for Ctrl+Shift+H assertion below
        const legacyVp = new ViewParams({ showHiddenCols: false });
        oneref.update(stateRef, (st) =>
          st.set("viewState", new ViewState({ viewParams: legacyVp, initialViewParams: legacyVp }))
        );

        // Ctrl+O & Ctrl+Shift+O
        const ctrlO = makeKeyEvent({ key: "o", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlO, stateRef), true);
        assert.strictEqual(ctrlO.preventDefaultCalled, true);

        const ctrlShiftO = makeKeyEvent({ key: "O", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftO, stateRef), true);
        assert.strictEqual(ctrlShiftO.preventDefaultCalled, true);

        // Ctrl+Shift+S
        const ctrlShiftS = makeKeyEvent({ key: "S", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftS, stateRef), true);
        assert.strictEqual(ctrlShiftS.preventDefaultCalled, true);

        // Ctrl+B (CapsLock) -> toggles activity
        const ctrlB = makeKeyEvent({ key: "B", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlB, stateRef), true);
        assert.strictEqual(ctrlB.preventDefaultCalled, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(oneref.mutableGet(stateRef).activity, "DataSource");

        // Ctrl+Shift+H -> toggles showHiddenCols
        const ctrlShiftH = makeKeyEvent({ key: "H", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(ctrlShiftH, stateRef), true);
        assert.strictEqual(ctrlShiftH.preventDefaultCalled, true);
        assert.strictEqual(oneref.mutableGet(stateRef).viewState.viewParams.showHiddenCols, true);

        // Zoom shortcuts: Ctrl+=, Ctrl++, NumpadAdd, Ctrl+-, NumpadSubtract, Ctrl+0, Numpad0
        await appCommands.zoomReset();
        const zoomInEq = makeKeyEvent({ key: "=", code: "Equal", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(zoomInEq, stateRef), true);
        assert.strictEqual(zoomInEq.preventDefaultCalled, true);
        assert.strictEqual(appCommands.getZoomFactor(), 1.1);

        const zoomInPlus = makeKeyEvent({ key: "+", code: "NumpadAdd", ctrlKey: true, shiftKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(zoomInPlus, stateRef), true);
        assert.strictEqual(zoomInPlus.preventDefaultCalled, true);
        assert.strictEqual(appCommands.getZoomFactor(), 1.2);

        const zoomOutMinus = makeKeyEvent({ key: "-", code: "Minus", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(zoomOutMinus, stateRef), true);
        assert.strictEqual(zoomOutMinus.preventDefaultCalled, true);
        assert.strictEqual(appCommands.getZoomFactor(), 1.1);

        const zoomReset0 = makeKeyEvent({ key: "0", code: "Numpad0", ctrlKey: true });
        assert.strictEqual(appCommands.handleGlobalKeyDown(zoomReset0, stateRef), true);
        assert.strictEqual(zoomReset0.preventDefaultCalled, true);
        assert.strictEqual(appCommands.getZoomFactor(), 1.0);

        await new Promise((r) => setTimeout(r, 10));
      }
    );

    const quitCalls = calls.filter((c) => c.cmd === "toad:quit_app");
    assert.strictEqual(quitCalls.length, 0, "Ctrl+W must close active tab without invoking toad:quit_app");
  });

  test("3.3 Ctrl+X/C/V/A/Z, Alt-modified keys, and regular keys are never intercepted", () => {
    const appCommands = requireAppCommands();
    const stateRef = makeMockStateRef({ withViewState: true });

    const nativeEditKeys = ["x", "c", "v", "a", "z", "X", "C", "V", "A", "Z"];
    for (const k of nativeEditKeys) {
      const evt = makeKeyEvent({ key: k, ctrlKey: true });
      const handled = appCommands.handleGlobalKeyDown(evt, stateRef);
      assert.strictEqual(handled, false, `Ctrl+${k} must not be intercepted`);
      assert.strictEqual(evt.preventDefaultCalled, false, `Ctrl+${k} must not call preventDefault()`);
    }

    const altBlocked = [
      makeKeyEvent({ key: "r", ctrlKey: true, altKey: true }),
      makeKeyEvent({ key: "b", ctrlKey: true, altKey: true }),
      makeKeyEvent({ key: "F5", altKey: true }),
    ];
    for (const evt of altBlocked) {
      assert.strictEqual(appCommands.handleGlobalKeyDown(evt, stateRef), false);
      assert.strictEqual(evt.preventDefaultCalled, false);
    }

    const plainKey = makeKeyEvent({ key: "f" });
    assert.strictEqual(appCommands.handleGlobalKeyDown(plainKey, stateRef), false);
    assert.strictEqual(plainKey.preventDefaultCalled, false);
  });

  // -------------------------------------------------------------------------
  // SECTION 4: Inline Settings Sidebar, ActivityBar & 3 Horizontal Bottom Tabs
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: Inline Settings Sidebar, ActivityBar & 3 Horizontal Bottom Tabs ---${RESET}`);

  test("4.1 Native menubar removal, Cargo version, and main.tsx appCommands delegation remain intact", () => {
    const libRs = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src-tauri/src/lib.rs"), "utf8");
    assert.strictEqual(libRs.includes("setup_native_menu"), false, "lib.rs must remove setup_native_menu");
    assert.strictEqual(libRs.includes("set_menu"), false, "lib.rs must remove set_menu");
    assert.strictEqual(libRs.includes("toad:menu-action"), false, "lib.rs must remove toad:menu-action");

    const tauriConf = JSON.parse(
      fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src-tauri/tauri.conf.json"), "utf8")
    );
    assert.ok(Array.isArray(tauriConf.app?.windows) && tauriConf.app.windows.length > 0);
    assert.strictEqual(tauriConf.app.windows[0].decorations, true, "Main window must preserve decorations: true");

    const modRs = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src-tauri/src/commands/mod.rs"), "utf8");
    assert.ok(
      modRs.includes('env!("CARGO_PKG_VERSION")'),
      'commands/mod.rs GetSetupInfo must use env!("CARGO_PKG_VERSION")'
    );

    const mainTsx = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/main.tsx"), "utf8");
    assert.strictEqual(mainTsx.includes("toad:menu-action"), false, "main.tsx must remove toad:menu-action listener");
    assert.ok(mainTsx.includes("appCommands"), "main.tsx must import shared path ingestion helpers from ./appCommands");
  });

  test("4.2 Structural contracts: defs.tsx, Sidebar.tsx, ActivityBar.tsx, SettingsMenu.tsx & AppPane.tsx", () => {
    const defsSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/defs.tsx"), "utf8");
    assert.ok(/"Settings"/.test(defsSrc), 'defs.tsx Activity union must include "Settings"');

    const sidebarSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.ok(/className\?:\s*string/.test(sidebarSrc), "Sidebar.tsx must accept optional className?: string");

    const activityBarSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"),
      "utf8"
    );
    assert.strictEqual(
      activityBarSrc.includes("SettingsMenu"),
      false,
      "ActivityBar.tsx must NOT import or render SettingsMenu"
    );
    assert.strictEqual(
      activityBarSrc.includes("theme-toggle-activity-btn"),
      false,
      "ActivityBar.tsx must remove old theme-toggle-activity-btn"
    );
    assert.ok(
      /appState\?:\s*AppState/.test(activityBarSrc),
      "ActivityBarProps must preserve optional appState?: AppState"
    );
    assert.ok(
      activityBarSrc.includes('handleActivityClick("Settings")'),
      'ActivityBar.tsx must toggle "Settings" activity via handleActivityClick("Settings")'
    );
    assert.ok(activityBarSrc.includes('icon="cog"'), 'Settings button must use icon="cog"');
    assert.ok(activityBarSrc.includes('aria-label="Settings"'), 'Settings button must set aria-label="Settings"');
    assert.ok(
      activityBarSrc.includes("settings-activity-btn"),
      "Settings button must carry settings-activity-btn class"
    );

    const settingsSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"),
      "utf8"
    );
    assert.strictEqual(settingsSrc.includes("Popover"), false, "SettingsMenu.tsx must NOT use Popover");
    assert.strictEqual(settingsSrc.includes("usePortal"), false, "SettingsMenu.tsx must NOT use usePortal");
    assert.strictEqual(
      settingsSrc.includes("shouldDismissPopover"),
      false,
      "SettingsMenu.tsx must NOT use shouldDismissPopover"
    );
    assert.strictEqual(
      settingsSrc.includes("pulex-settings-portal"),
      false,
      "SettingsMenu.tsx must NOT reference pulex-settings-portal"
    );
    assert.ok(settingsSrc.includes("<Sidebar"), "SettingsMenu.tsx must render inside <Sidebar>");
    assert.ok(
      settingsSrc.includes("pulex-settings-sidebar-shell"),
      "SettingsMenu.tsx must apply pulex-settings-sidebar-shell to Sidebar"
    );
    assert.strictEqual(
      /["']general["']/.test(settingsSrc),
      false,
      "SettingsMenu.tsx must remove the general tab completely"
    );
    assert.ok(
      settingsSrc.includes('aria-orientation="horizontal"'),
      "SettingsMenu.tsx tablist must set aria-orientation=\"horizontal\""
    );
    assert.strictEqual(
      settingsSrc.includes("pulex-badge-mode-btn"),
      false,
      "SettingsMenu.tsx must remove .pulex-badge-mode-btn"
    );
    assert.ok(
      settingsSrc.includes("pulex-settings-bottom") &&
        settingsSrc.includes("pulex-settings-actions") &&
        settingsSrc.includes("pulex-settings-actions-left") &&
        settingsSrc.includes("pulex-settings-theme-btn") &&
        settingsSrc.includes("pulex-settings-triggers-btn") &&
        settingsSrc.includes("pulex-settings-quit-btn"),
      "SettingsMenu.tsx must render bottom strip with .pulex-settings-actions-left (Theme & Triggers) and Quit quick-action buttons"
    );

    const appPaneSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx"),
      "utf8"
    );
    assert.ok(appPaneSrc.includes("./SettingsMenu"), "AppPane.tsx must import SettingsMenu");
    assert.ok(appPaneSrc.includes("<SettingsMenu"), "AppPane.tsx must mount <SettingsMenu> alongside sidebars");
    assert.ok(
      appPaneSrc.includes('activity === "Settings"'),
      'AppPane.tsx must compute settingsExpanded from activity === "Settings"'
    );
    assert.ok(
      appPaneSrc.includes("FocusStyleManager.onlyShowFocusOnTabs()"),
      "AppPane.tsx must call FocusStyleManager.onlyShowFocusOnTabs()"
    );
  });

  await asyncTest("4.3 Runtime React/DOM <ActivityBar>: gear button toggles Settings <-> None and switches cleanly across activities", async () => {
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));

    await withDomShim(async ({ container, render, click }) => {
      const stateRef = makeMockStateRef({ activity: "None", withViewState: true });

      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          stateRef,
        })
      );

      const gearBtn = container.querySelector(".settings-activity-btn");
      assert.ok(gearBtn, "ActivityBar must render .settings-activity-btn");
      assert.strictEqual(gearBtn.getAttribute("aria-label"), "Settings");
      assert.strictEqual(gearBtn.getAttribute("title"), "Settings (4)");
      assert.strictEqual(gearBtn.classList.contains("bp4-active"), false);

      // Click gear from None -> Settings
      click(gearBtn);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "Settings");

      // Re-render with activity="Settings" -> gear button active, clicking collapses to "None"
      render(
        React.createElement(ActivityBar, {
          activity: "Settings",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      const activeGear = container.querySelector(".settings-activity-btn");
      assert.strictEqual(activeGear.classList.contains("bp4-active"), true);
      click(activeGear);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "None");

      // Switching from DataSource -> Settings
      oneref.update(stateRef, (st) => st.set("activity", "DataSource"));
      render(
        React.createElement(ActivityBar, {
          activity: "DataSource",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      click(container.querySelector(".settings-activity-btn"));
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "Settings");
    });
  });

  await asyncTest("4.4 Runtime React/DOM <SettingsMenu>: inline Sidebar expansion, 3 horizontal tabs (file/view/help), File default tab & 3 icon-only quick actions", async () => {
    const { SettingsMenu, SETTINGS_TABS } = require(path.resolve(
      WORKSPACE_ROOT,
      "src/components/SettingsMenu.tsx"
    ));

    assert.deepStrictEqual(
      SETTINGS_TABS.map((t) => ({ id: t.id, label: t.label })),
      [
        { id: "file", label: "File" },
        { id: "view", label: "View" },
        { id: "help", label: "Help" },
      ]
    );
    assert.strictEqual(
      SETTINGS_TABS.some((t) => t.id === "general"),
      false,
      "SETTINGS_TABS must not include general"
    );

    await withDomShim(async ({ container, render }) => {
      const stateRef = makeMockStateRef({ activity: "None" });

      // Collapsed when activity !== "Settings"
      render(
        React.createElement(SettingsMenu, {
          expanded: false,
          activity: "None",
          stateRef,
        })
      );
      const collapsedShell = container.querySelector(".pulex-settings-sidebar-shell");
      assert.ok(collapsedShell, "SettingsMenu must render .pulex-settings-sidebar-shell");
      assert.strictEqual(collapsedShell.classList.contains("sidebar-collapsed"), true);
      assert.strictEqual(collapsedShell.classList.contains("sidebar-expanded"), false);
      assert.strictEqual(container.querySelector(".bp4-popover"), null, "Must never render Blueprint Popover");

      // Expanded when activity === "Settings"
      oneref.update(stateRef, (st) => st.set("activity", "Settings"));
      render(
        React.createElement(SettingsMenu, {
          activity: "Settings",
          stateRef,
        })
      );
      const expandedShell = container.querySelector(".pulex-settings-sidebar-shell");
      assert.strictEqual(expandedShell.classList.contains("sidebar-expanded"), true);
      assert.ok(container.querySelector(".pulex-settings-panel"));
      const header = container.querySelector(".pulex-settings-header");
      const headerTitle = container.querySelector(".pulex-settings-header-title");
      const headerTab = container.querySelector(".pulex-settings-header-tab");
      assert.ok(header, "SettingsMenu must render .pulex-settings-header");
      assert.ok(
        headerTitle && headerTitle.textContent.trim() === "Settings",
        "Settings header must render .pulex-settings-header-title matching less/activityBar.less"
      );
      assert.ok(
        headerTab && headerTab.textContent.trim() === "File",
        "Settings header must render .pulex-settings-header-tab defaulting to File"
      );

      const bottomStrip = container.querySelector(".pulex-settings-bottom");
      assert.ok(bottomStrip, "SettingsMenu must render .pulex-settings-bottom");

      const tablist = container.querySelector('[role="tablist"]');
      assert.ok(tablist, "Must render horizontal tablist");
      assert.strictEqual(tablist.getAttribute("aria-orientation"), "horizontal");
      assert.strictEqual(tablist.classList.contains("pulex-settings-tabs"), true);

      const tabs = container.querySelectorAll('[role="tab"]');
      assert.strictEqual(tabs.length, 3);
      assert.deepStrictEqual(
        tabs.map((t) => t.getAttribute("data-settings-tab")),
        ["file", "view", "help"],
        "Horizontal tab order must be file -> view -> help"
      );
      assert.deepStrictEqual(
        tabs.map((t) => t.textContent.trim()),
        ["File", "View", "Help"]
      );

      // Default tab is file
      assert.strictEqual(tabs[0].getAttribute("aria-selected"), "true");
      assert.strictEqual(tabs[0].getAttribute("tabindex"), "0");
      for (let i = 1; i < tabs.length; i++) {
        assert.strictEqual(tabs[i].getAttribute("aria-selected"), "false");
        assert.strictEqual(tabs[i].getAttribute("tabindex"), "-1");
      }

      const tabpanel = container.querySelector('[role="tabpanel"]');
      assert.ok(tabpanel);
      assert.strictEqual(tabpanel.getAttribute("id"), "pulex-settings-tabpanel-file");
      assert.strictEqual(tabpanel.getAttribute("aria-labelledby"), "pulex-settings-tab-file");
      assert.ok(tabpanel.textContent.includes("New tab"));
      assert.ok(tabpanel.textContent.includes("Duplicate active tab"));
      assert.ok(tabpanel.textContent.includes("Close active tab"));
      assert.strictEqual(tabpanel.textContent.includes("New Pulex Window"), false);

      // Bottom row: 3 icon-only quick-action buttons (.pulex-settings-actions-left: Theme + Triggers; right: Quit)
      assert.strictEqual(
        container.querySelector(".pulex-badge-mode-btn") === null,
        true,
        "SettingsMenu must not render .pulex-badge-mode-btn"
      );
      const actionsRow = container.querySelector(".pulex-settings-actions");
      assert.ok(actionsRow, "Must render .pulex-settings-actions bottom row");
      const leftCluster = actionsRow.querySelector(".pulex-settings-actions-left");
      assert.ok(leftCluster, "Must render .pulex-settings-actions-left cluster");
      const leftBtns = leftCluster.querySelectorAll(".pulex-settings-action-btn");
      assert.strictEqual(leftBtns.length, 2, ".pulex-settings-actions-left must contain Theme and Triggers buttons");

      const actionBtns = actionsRow.querySelectorAll(".pulex-settings-action-btn");
      assert.strictEqual(actionBtns.length, 3, "Must render exactly 3 quick-action buttons");
      assert.strictEqual(actionBtns[0].classList.contains("pulex-settings-theme-btn"), true, "Left[0] quick-action must be Theme");
      assert.strictEqual(actionBtns[1].classList.contains("pulex-settings-triggers-btn"), true, "Left[1] quick-action must be Triggers toggle");
      assert.strictEqual(actionBtns[2].classList.contains("pulex-settings-quit-btn"), true, "Right quick-action must be Quit");
      assert.strictEqual(leftCluster.contains(actionBtns[0]), true);
      assert.strictEqual(leftCluster.contains(actionBtns[1]), true);
      assert.strictEqual(leftCluster.contains(actionBtns[2]), false, "Quit button must sit on the right outside .pulex-settings-actions-left");

      assert.strictEqual(actionBtns[0].textContent.trim(), "", "Theme quick-action button must be icon-only");
      assert.strictEqual(actionBtns[1].textContent.trim(), "", "Triggers quick-action button must be icon-only");
      assert.strictEqual(actionBtns[2].textContent.trim(), "", "Quit quick-action button must be icon-only");
      assert.ok(
        actionBtns[0].getAttribute("aria-label") === "Switch to dark mode" ||
          actionBtns[0].getAttribute("aria-label") === "Switch to light mode"
      );
      assert.strictEqual(actionBtns[0].getAttribute("title"), actionBtns[0].getAttribute("aria-label"));

      const pressedAttr = actionBtns[1].getAttribute("aria-pressed");
      assert.ok(pressedAttr === "false" || pressedAttr === "true", "Triggers button must expose aria-pressed");
      const isVisible = pressedAttr === "true";
      assert.strictEqual(
        actionBtns[1].getAttribute("aria-label"),
        isVisible ? "Hide TUI Triggers (b)" : "Show TUI Triggers (b)"
      );
      assert.strictEqual(actionBtns[1].getAttribute("title"), actionBtns[1].getAttribute("aria-label"));
      assert.ok(
        actionBtns[1].querySelector(isVisible ? ".bp4-icon-eye-open" : ".bp4-icon-eye-off"),
        "Triggers button must render eye-off/eye-open Blueprint icon"
      );

      assert.strictEqual(actionBtns[2].getAttribute("aria-label"), "Quit");
      assert.strictEqual(actionBtns[2].getAttribute("title"), "Quit (Alt+F4)");
    });
  });

  await asyncTest("4.5 Runtime React/DOM tab switching, File/View/Help commands, Theme/Quit quick actions & disabled states", async () => {
    const appCommands = requireAppCommands();
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));
    const quitCalls = [];

    await withMockTauri(
      async (cmd, args) => {
        if (cmd === "toad:quit_app") {
          quitCalls.push(cmd);
        }
        return {
          zoom: args?.factor ?? 1.0,
          percent: Math.round((args?.factor ?? 1.0) * 100),
          success: true,
        };
      },
      async () => {
        await appCommands.zoomReset();
        await withDomShim(async ({ doc, container, render, click }) => {
          const emptyStateRef = makeMockStateRef({ activity: "Settings", withViewState: false });
          // Omit appState prop intentionally to test mutableGet(stateRef) fallback
          render(
            React.createElement(SettingsMenu, {
              expanded: true,
              activity: "Settings",
              stateRef: emptyStateRef,
            })
          );

          const findMenuItem = (labelText) =>
            container
              .querySelectorAll(".bp4-menu-item")
              .find((el) => el.textContent.includes(labelText));

          // Default File tab (empty state: Reload & Export disabled)
          assert.strictEqual(
            container.querySelector(".pulex-settings-header-tab")?.textContent.trim(),
            "File",
            "Header active tab badge (.pulex-settings-header-tab) must default to File"
          );
          let tabpanel = container.querySelector('[role="tabpanel"]');
          assert.strictEqual(tabpanel.getAttribute("id"), "pulex-settings-tabpanel-file");
          assert.ok(findMenuItem("New tab") && tabpanel.textContent.includes("Ctrl+T"));
          assert.ok(findMenuItem("Duplicate active tab") && tabpanel.textContent.includes("Ctrl+Shift+D"));
          assert.ok(findMenuItem("Reopen closed tab") && tabpanel.textContent.includes("Ctrl+Shift+T"));
          assert.ok(findMenuItem("Close active tab") && tabpanel.textContent.includes("Ctrl+W"));
          assert.strictEqual(findMenuItem("New tab").classList.contains("bp4-disabled"), false);
          assert.strictEqual(findMenuItem("Duplicate active tab").classList.contains("bp4-disabled"), true);
          assert.strictEqual(findMenuItem("Close active tab").classList.contains("bp4-disabled"), true);
          assert.ok(findMenuItem("Add files to active project...") && tabpanel.textContent.includes("Ctrl+O"));
          assert.ok(findMenuItem("Add folder to active project...") && tabpanel.textContent.includes("Ctrl+Shift+O"));
          assert.ok(findMenuItem("Reload current file") && tabpanel.textContent.includes("Ctrl+R / F5"));
          assert.ok(findMenuItem("Save as...") && tabpanel.textContent.includes("Ctrl+Shift+S"));
          assert.ok(findMenuItem("Export..."));
          assert.strictEqual(findMenuItem("Reload current file").classList.contains("bp4-disabled"), true);
          assert.strictEqual(findMenuItem("Export...").classList.contains("bp4-disabled"), true);

          // Bottom-left Theme quick-action button toggles Light -> Dark -> Light
          const getThemeBtn = () => container.querySelector(".pulex-settings-theme-btn");
          assert.strictEqual(getThemeBtn().getAttribute("aria-label"), "Switch to dark mode");
          assert.strictEqual(getThemeBtn().getAttribute("title"), "Switch to dark mode");
          click(getThemeBtn());
          assert.strictEqual(doc.documentElement.classList.contains("bp4-dark"), true);
          assert.strictEqual(getThemeBtn().getAttribute("aria-label"), "Switch to light mode");
          assert.strictEqual(getThemeBtn().getAttribute("title"), "Switch to light mode");
          click(getThemeBtn());
          assert.strictEqual(doc.documentElement.classList.contains("bp4-dark"), false);
          assert.strictEqual(getThemeBtn().getAttribute("aria-label"), "Switch to dark mode");

          // Bottom-right Quit quick-action button invokes toad:quit_app
          const quitBtn = container.querySelector(".pulex-settings-quit-btn");
          assert.ok(quitBtn, "Must render .pulex-settings-quit-btn");
          click(quitBtn);
          await new Promise((r) => setTimeout(r, 10));
          assert.strictEqual(quitCalls.length, 1, "Quit quick-action button must invoke toad:quit_app");

          // Switch to View tab (zoom 100% -> Zoom Reset disabled, no viewState -> Show Hidden Columns disabled)
          click(container.querySelector('[data-settings-tab="view"]'));
          assert.strictEqual(
            container.querySelector(".pulex-settings-header-tab")?.textContent.trim(),
            "View",
            "Header active tab badge (.pulex-settings-header-tab) must update to View"
          );
          tabpanel = container.querySelector('[role="tabpanel"]');
          assert.strictEqual(tabpanel.getAttribute("id"), "pulex-settings-tabpanel-view");
          assert.ok(findMenuItem("Zoom in") && tabpanel.textContent.includes("Ctrl+="));
          assert.ok(findMenuItem("Zoom out") && tabpanel.textContent.includes("Ctrl+-"));
          assert.ok(findMenuItem("Zoom reset (100%)") && tabpanel.textContent.includes("Ctrl+0"));
          assert.ok(findMenuItem("Toggle workspace sidebar") && tabpanel.textContent.includes("Ctrl+B"));
          assert.ok(findMenuItem("Show hidden columns") && tabpanel.textContent.includes("Ctrl+Shift+H"));
          assert.ok(tabpanel.textContent.includes("Single-key shortcuts"), "View tab must expose Single-key shortcuts AAA toggle");
          assert.ok(tabpanel.textContent.includes("Interface density"), "View tab must expose Interface density AAA toggle");
          assert.ok(tabpanel.textContent.includes("Reduce motion"), "View tab must expose Reduce motion AAA toggle");
          assert.strictEqual(findMenuItem("Zoom reset (100%)").classList.contains("bp4-disabled"), true);
          assert.strictEqual(findMenuItem("Show hidden columns").classList.contains("bp4-disabled"), true);

          // Clicking Zoom in updates Zoom reset (110%) to enabled, then clicking Zoom reset returns to 100%
          click(findMenuItem("Zoom in"));
          await new Promise((r) => setTimeout(r, 10));
          const reset110 = findMenuItem("Zoom reset (110%)");
          assert.ok(reset110, "View tab must update Zoom reset label dynamically to 110%");
          assert.strictEqual(reset110.classList.contains("bp4-disabled"), false);
          click(reset110);
          await new Promise((r) => setTimeout(r, 10));
          assert.strictEqual(appCommands.getZoomPercent(), 100);

          // Switch to Help tab & verify About Pulex trigger
          appCommands.closeAboutDialog();
          click(container.querySelector('[data-settings-tab="help"]'));
          assert.strictEqual(
            container.querySelector(".pulex-settings-header-tab")?.textContent.trim(),
            "Help",
            "Header active tab badge (.pulex-settings-header-tab) must update to Help"
          );
          tabpanel = container.querySelector('[role="tabpanel"]');
          assert.strictEqual(tabpanel.getAttribute("id"), "pulex-settings-tabpanel-help");
          const quickStartItem = findMenuItem("Quick start guide");
          assert.ok(quickStartItem);
          await appCommands.closeQuickStart(emptyStateRef);
          click(quickStartItem);
          await new Promise((r) => setTimeout(r, 15));
          assert.strictEqual(
            appCommands.isQuickStartOpen(emptyStateRef),
            true,
            "Clicking Quick start guide must open a Quick Start Guide tab"
          );
          assert.strictEqual(
            oneref.mutableGet(emptyStateRef).tabs.some((t) => t.kind === "quick-start"),
            true,
            "Clicking Quick start guide must add a kind=quick-start tab to state.tabs"
          );
          await appCommands.closeQuickStart(emptyStateRef);
          assert.strictEqual(
            appCommands.isQuickStartOpen(emptyStateRef),
            false,
            "Closing Quick Start Guide tab must deactivate Quick Start state"
          );
          assert.ok(findMenuItem("Open sample dataset"));
          assert.ok(findMenuItem("Send feedback / bug reports"));
          const aboutItem = findMenuItem("About Pulex");
          assert.ok(aboutItem);
          click(aboutItem);
          assert.strictEqual(appCommands.isAboutDialogOpen(), true);
          appCommands.closeAboutDialog();

          // Loaded stateRef (with dsPath, dataView, viewState) enables Reload, Export, and Show Hidden Columns
          const loadedRef = makeMockStateRef({
            activity: "Settings",
            withViewState: true,
            dsPath: { sourceId: { providerName: "localfs", resourceId: "test.csv" }, path: ["."] },
            dataView: { getLength: () => 1 },
          });
          render(
            React.createElement(SettingsMenu, {
              expanded: true,
              activity: "Settings",
              stateRef: loadedRef,
              defaultTab: "file",
            })
          );
          click(container.querySelector('[data-settings-tab="file"]'));
          assert.strictEqual(findMenuItem("Reload current file").classList.contains("bp4-disabled"), false);
          assert.strictEqual(findMenuItem("Export...").classList.contains("bp4-disabled"), false);

          click(container.querySelector('[data-settings-tab="view"]'));
          assert.strictEqual(findMenuItem("Show hidden columns").classList.contains("bp4-disabled"), false);
        });
      }
    );
  });

  await asyncTest("4.6 Runtime React/DOM horizontal tablist keyboard navigation (ArrowRight, ArrowLeft, Home, End with wraparound)", async () => {
    const { SettingsMenu } = require(path.resolve(WORKSPACE_ROOT, "src/components/SettingsMenu.tsx"));

    await withDomShim(async ({ doc, container, render, keyDown }) => {
      const stateRef = makeMockStateRef({ activity: "Settings" });
      render(
        React.createElement(SettingsMenu, {
          expanded: true,
          activity: "Settings",
          stateRef,
        })
      );

      const activeTabId = () =>
        container.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("data-settings-tab");
      const tabEl = (id) => container.querySelector(`[data-settings-tab="${id}"]`);

      assert.strictEqual(activeTabId(), "file");

      // ArrowRight moves file -> view -> help -> file (wraparound)
      assert.strictEqual(keyDown(tabEl("file"), "ArrowRight"), true);
      assert.strictEqual(activeTabId(), "view");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-view");

      assert.strictEqual(keyDown(tabEl("view"), "ArrowRight"), true);
      assert.strictEqual(activeTabId(), "help");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-help");

      assert.strictEqual(keyDown(tabEl("help"), "ArrowRight"), true);
      assert.strictEqual(activeTabId(), "file");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-file");

      // ArrowLeft wraps file -> help -> view -> file
      assert.strictEqual(keyDown(tabEl("file"), "ArrowLeft"), true);
      assert.strictEqual(activeTabId(), "help");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-help");

      assert.strictEqual(keyDown(tabEl("help"), "ArrowLeft"), true);
      assert.strictEqual(activeTabId(), "view");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-view");

      assert.strictEqual(keyDown(tabEl("view"), "ArrowLeft"), true);
      assert.strictEqual(activeTabId(), "file");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-file");

      // End -> help, Home -> file
      assert.strictEqual(keyDown(tabEl("file"), "End"), true);
      assert.strictEqual(activeTabId(), "help");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-help");

      assert.strictEqual(keyDown(tabEl("help"), "Home"), true);
      assert.strictEqual(activeTabId(), "file");
      assert.strictEqual(doc.activeElement.id, "pulex-settings-tab-file");
    });
  });

  test("4.7 src/components/AboutDialog.tsx & src/appToaster.ts match contracts", () => {
    const aboutPath = path.resolve(WORKSPACE_ROOT, "src/components/AboutDialog.tsx");
    assert.ok(fs.existsSync(aboutPath), "src/components/AboutDialog.tsx must exist");
    const aboutSrc = fs.readFileSync(aboutPath, "utf8");
    assert.ok(aboutSrc.includes("Dialog"), "AboutDialog.tsx must use Blueprint Dialog");
    assert.ok(aboutSrc.includes("toad:get_setup_info"), "AboutDialog.tsx must query toad:get_setup_info");
    assert.ok(aboutSrc.includes("3.1.0"), "AboutDialog.tsx must include fallback version 3.1.0");
    assert.ok(aboutSrc.includes("openFeedback"), "AboutDialog.tsx must wire Send Feedback action");

    const toasterPath = path.resolve(WORKSPACE_ROOT, "src/appToaster.ts");
    assert.ok(fs.existsSync(toasterPath), "src/appToaster.ts must exist");
    const toasterSrc = fs.readFileSync(toasterPath, "utf8");
    assert.strictEqual(toasterSrc.includes(".less"), false, "appToaster.ts must not import .less files");
    assert.strictEqual(/slickgrid/i.test(toasterSrc), false, "appToaster.ts must not import SlickGrid");
    assert.strictEqual(/victory/i.test(toasterSrc), false, "appToaster.ts must not import Victory");
  });

  // -------------------------------------------------------------------------
  // SECTION 5: Zero Blue Focus Outlines & Inline Settings CSS Contracts
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: Zero Blue Focus Outlines & Inline Settings CSS Contracts ---${RESET}`);

  await asyncTest("5.1 less/activityBar.less compiles cleanly for bottom-aligned menu, 3 horizontal tabs & 3 quick-action buttons (removing .pulex-badge-mode-btn)", async () => {
    const lessSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/activityBar.less"), "utf8");
    const compiled = await less.render(lessSrc);
    const css = compiled.css;

    assert.strictEqual(lessSrc.includes(".pulex-settings-portal"), false, "activityBar.less must remove .pulex-settings-portal");
    assert.strictEqual(css.includes(".pulex-settings-portal"), false, "Compiled CSS must not contain .pulex-settings-portal");
    assert.strictEqual(lessSrc.includes(".pulex-badge-mode-btn"), false, "activityBar.less must remove .pulex-badge-mode-btn");
    assert.strictEqual(css.includes(".pulex-badge-mode-btn"), false, "Compiled CSS must not contain .pulex-badge-mode-btn");

    assert.ok(css.includes(".settings-activity-btn"), "Compiled CSS must style .settings-activity-btn");
    assert.ok(css.includes(".pulex-settings-sidebar-shell"), "Compiled CSS must style .pulex-settings-sidebar-shell");
    assert.ok(css.includes(".pulex-settings-panel"), "Compiled CSS must style .pulex-settings-panel");
    assert.ok(css.includes(".pulex-settings-header"), "Compiled CSS must style .pulex-settings-header");
    assert.ok(css.includes(".pulex-settings-header-title"), "Compiled CSS must style .pulex-settings-header-title (light)");
    assert.ok(css.includes(".pulex-settings-header-tab"), "Compiled CSS must style .pulex-settings-header-tab (light)");
    assert.ok(
      css.includes(".bp4-dark .pulex-settings-sidebar-shell .pulex-settings-header-title") &&
        css.includes(".toad-dark .pulex-settings-sidebar-shell .pulex-settings-header-title"),
      "Compiled CSS must style .pulex-settings-header-title in dark mode"
    );
    assert.ok(
      css.includes(".bp4-dark .pulex-settings-sidebar-shell .pulex-settings-header-tab") &&
        css.includes(".toad-dark .pulex-settings-sidebar-shell .pulex-settings-header-tab"),
      "Compiled CSS must style .pulex-settings-header-tab in dark mode"
    );
    assert.ok(css.includes(".pulex-settings-content"), "Compiled CSS must style .pulex-settings-content");
    assert.ok(
      /\.pulex-settings-content\s*\{[^}]*justify-content:\s*safe\s+flex-end/s.test(css),
      ".pulex-settings-content must set justify-content: safe flex-end to prevent upward scroll clipping"
    );
    assert.ok(
      /\.pulex-settings-menu\s*\{[^}]*margin-top:\s*auto/s.test(css),
      ".pulex-settings-menu must set margin-top: auto"
    );
    assert.ok(css.includes(".pulex-settings-bottom"), "Compiled CSS must style .pulex-settings-bottom");
    assert.ok(css.includes(".pulex-settings-tabs"), "Compiled CSS must style .pulex-settings-tabs");
    assert.ok(css.includes(".pulex-settings-tab"), "Compiled CSS must style .pulex-settings-tab");
    assert.ok(
      /\.pulex-settings-tabs\s*\{[^}]*flex-direction:\s*row/s.test(css),
      ".pulex-settings-tabs must use flex-direction: row"
    );
    assert.strictEqual(
      /flex-direction:\s*column-reverse/.test(css),
      false,
      ".pulex-settings-tabs must NOT use flex-direction: column-reverse"
    );
    assert.ok(css.includes(".pulex-settings-actions"), "Compiled CSS must style .pulex-settings-actions");
    assert.ok(css.includes(".pulex-settings-actions-left"), "Compiled CSS must style .pulex-settings-actions-left");
    assert.ok(css.includes(".pulex-settings-action-btn"), "Compiled CSS must style .pulex-settings-action-btn");
    assert.ok(css.includes(".pulex-settings-triggers-btn"), "Compiled CSS must style .pulex-settings-triggers-btn (light)");
    assert.ok(
      css.includes(".bp4-dark .pulex-settings-sidebar-shell .pulex-settings-action-btn.pulex-settings-triggers-btn") ||
        css.includes(".bp4-dark .pulex-settings-sidebar-shell .pulex-settings-triggers-btn"),
      "Compiled CSS must style .pulex-settings-triggers-btn in dark mode"
    );
    assert.ok(
      css.includes(".toad-dark .pulex-settings-sidebar-shell .pulex-settings-action-btn.pulex-settings-triggers-btn") ||
        css.includes(".toad-dark .pulex-settings-sidebar-shell .pulex-settings-triggers-btn"),
      "Compiled CSS must style .pulex-settings-triggers-btn in toad-dark mode"
    );
    assert.ok(/margin-top:\s*auto/.test(css), "Settings bottom strip & menu must anchor via margin-top: auto");
    assert.ok(/min-height:\s*0/.test(css), "Settings sidebar flex containers must set min-height: 0");
    assert.ok(/min-width:\s*0/.test(css), ".pulex-settings-menu must set min-width: 0 to fit narrow sidebars");
    assert.ok(lessSrc.includes("--md-sys-color-"), "activityBar.less must use Material Design 3 CSS tokens");
    assert.ok(css.includes(".pulex-about-dialog"), "activityBar.less must style .pulex-about-dialog");

    assert.ok(
      css.includes(".pulex-settings-tab:focus") &&
        css.includes(".pulex-settings-action-btn:focus") &&
        css.includes(".pulex-settings-menu .bp4-menu-item:focus") &&
        /outline:\s*none\s*!important/.test(css) &&
        /box-shadow:\s*none\s*!important/.test(css),
      "activityBar.less must neutralize focus outline & box-shadow on ActivityBar, Settings tabs, quick actions, and menu items"
    );
  });

  await asyncTest("5.1b less/sidebar.less & less/nested-dialog.less compile cleanly for inline Parse sidebar and focus neutralization", async () => {
    const sidebarLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/sidebar.less"), "utf8");
    const nestedLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/nested-dialog.less"), "utf8");
    const sidebarCss = (await less.render(sidebarLess)).css;
    const nestedCss = (await less.render(nestedLess)).css;

    assert.ok(sidebarCss.includes(".pulex-parse-sidebar-shell"), "sidebar.less must style .pulex-parse-sidebar-shell");
    assert.ok(sidebarCss.includes(".pulex-parse-panel"), "sidebar.less must style .pulex-parse-panel");
    assert.ok(sidebarCss.includes(".pulex-parse-header"), "sidebar.less must style .pulex-parse-header");
    assert.ok(sidebarCss.includes(".pulex-parse-body"), "sidebar.less must style .pulex-parse-body");
    assert.ok(sidebarCss.includes(".pulex-parse-empty-state"), "sidebar.less must style .pulex-parse-empty-state");
    assert.ok(sidebarCss.includes(".pulex-parse-footer"), "sidebar.less must style .pulex-parse-footer");
    assert.ok(sidebarCss.includes(".pulex-parse-close-btn"), "sidebar.less must style .pulex-parse-close-btn");
    assert.ok(
      sidebarCss.includes(".pulex-parse-sidebar-shell button:focus") &&
        sidebarCss.includes(".pulex-parse-sidebar-shell input:focus") &&
        /outline:\s*none\s*!important/.test(sidebarCss) &&
        /box-shadow:\s*none\s*!important/.test(sidebarCss),
      "sidebar.less must neutralize focus outline & box-shadow on Parse sidebar controls"
    );
    assert.ok(
      /\.nested-table-scroll-wrap\s*\{[^}]*overflow-x:\s*auto/s.test(nestedCss),
      "nested-dialog.less .nested-table-scroll-wrap must enable overflow-x: auto for 300px-460px sidebar widths"
    );
  });

  test("5.2 less/tadviewer.less overrides Blueprint Light & Dark focus outlines and blue rings", () => {
    const tadLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/tadviewer.less"), "utf8");

    assert.strictEqual(
      /outline:\s*2px\s+solid\s+var\(--md-sys-color-primary,\s*#1a73e8\)/.test(tadLess),
      false,
      "tadviewer.less must remove old blue :focus-visible outline rule"
    );

    const requiredBlueprintOverrides = [
      "*:focus",
      "*:focus-visible",
      ".bp4-button:focus",
      ".bp4-tab:focus",
      ".bp4-menu-item:focus",
      ".bp4-tag:focus",
      ".bp4-control input:focus ~ .bp4-control-indicator",
      ".bp4-dark .bp4-control input:focus ~ .bp4-control-indicator",
      ".bp4-control.bp4-radio input:focus ~ .bp4-control-indicator",
      ".bp4-dark .bp4-control.bp4-radio input:focus ~ .bp4-control-indicator",
      ".bp4-input:focus",
      ".bp4-dark .bp4-input:focus",
      ".bp4-file-upload-input:focus",
      ".bp4-editable-text.bp4-editable-text-editing::before",
      ".bp4-dark .bp4-editable-text.bp4-editable-text-editing::before",
      ".bp4-tag-input.bp4-active",
      ".bp4-dark .bp4-tag-input.bp4-active",
    ];
    for (const sel of requiredBlueprintOverrides) {
      assert.ok(
        tadLess.includes(sel),
        `tadviewer.less must explicitly neutralize Blueprint selector: ${sel}`
      );
    }

    const blueFocusPattern =
      /(#137cbd|#2b95d6|#1a73e8|#0284c7|#38bdf8|#8ab4f8|rgba\(\s*45,\s*114,\s*210)/i;
    for (const blk of extractFocusBlocks(tadLess)) {
      assert.strictEqual(
        blueFocusPattern.test(blk.body),
        false,
        `tadviewer.less focus block at line ${blk.line} (${blk.header}) must not use blue focus colors`
      );
    }
  });

  test("5.3 Zero blue focus outlines/rings/borders across LESS, DataGrid.less, slickgrid.scss, tokens.css & FilterEditorRow.tsx", () => {
    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;

    const stylesheetTargets = [
      "less/activityBar.less",
      "less/sidebar.less",
      "less/columnSelector.less",
      "less/eventDetailSidebar.less",
      "less/filterEditor.less",
      "less/nested-dialog.less",
      "less/tadviewer.less",
      "src/slickgrid.scss",
    ];

    for (const rel of stylesheetTargets) {
      const src = fs.readFileSync(path.resolve(WORKSPACE_ROOT, rel), "utf8");
      const blocks = extractFocusBlocks(src);
      for (const blk of blocks) {
        assert.strictEqual(
          blueFocusPattern.test(blk.body),
          false,
          `${rel}:${blk.line} focus block (${blk.header}) must not use blue color or --md-sys-color-primary:\n${blk.body}`
        );
      }
    }

    // DataGrid.less active-cell highlight must not render blue focus outline
    const dataGridLess = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/DataGrid.less"),
      "utf8"
    );
    assert.strictEqual(
      /outline:\s*1px\s+solid\s+#0284c7/i.test(dataGridLess),
      false,
      "DataGrid.less must remove #0284c7 active-cell focus outline"
    );
    assert.strictEqual(
      /outline:\s*1px\s+solid\s+rgba\(\s*56,\s*189,\s*248/i.test(dataGridLess),
      false,
      "DataGrid.less must remove rgba(56, 189, 248, ...) dark-theme active-cell focus outline"
    );

    // slickgrid.scss selected & active-expanded cells (light & dark) must not render blue borders or outlines
    const slickScss = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/slickgrid.scss"),
      "utf8"
    );
    assert.strictEqual(
      /\.slick-cell\.selected[\s\S]{0,200}outline:\s*1px\s+solid\s+var\(--md-sys-color-primary/i.test(slickScss),
      false,
      "slickgrid.scss .slick-cell.selected must not render blue --md-sys-color-primary outline"
    );
    const activeExpandedMatches = [...slickScss.matchAll(/\.slick-cell\.slick-cell-active-expanded\s*\{/g)];
    assert.ok(
      activeExpandedMatches.length >= 2,
      "slickgrid.scss must define both light and dark .slick-cell.slick-cell-active-expanded rules"
    );
    const blueSlickBorderPattern =
      /(border|outline)[^;]*(#0284c7|#38bdf8|#8ab4f8|--md-sys-color-primary)/i;
    for (const m of activeExpandedMatches) {
      let depth = 0;
      let start = m.index + m[0].length - 1;
      let end = start;
      for (let idx = start; idx < slickScss.length; idx++) {
        if (slickScss[idx] === "{") depth++;
        else if (slickScss[idx] === "}") {
          depth--;
          if (depth === 0) {
            end = idx + 1;
            break;
          }
        }
      }
      const block = slickScss.slice(m.index, end);
      assert.strictEqual(
        blueSlickBorderPattern.test(block),
        false,
        `slickgrid.scss .slick-cell.slick-cell-active-expanded must not use blue border/outline:\n${block}`
      );
    }
    assert.strictEqual(
      blueSlickBorderPattern.test(
        (slickScss.match(/\.slick-cell\.selected\s*\{[^}]*\}/g) || []).join("\n")
      ),
      false,
      "slickgrid.scss .slick-cell.selected must not use blue border/outline"
    );

    // tokens.css must neutralize --primitive-focus-color & .pulex-*:focus-visible outlines
    const tokensCss = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "tokens.css"), "utf8");
    assert.strictEqual(
      /--primitive-focus-color:\s*var\(--primitive-steel-/i.test(tokensCss),
      false,
      "tokens.css --primitive-focus-color must not reference steel blue"
    );
    assert.strictEqual(
      /\.pulex-focusable:focus-visible[\s\S]{0,260}outline:\s*var\(--focus-ring-width\)/i.test(tokensCss),
      false,
      "tokens.css .pulex-*:focus-visible must not emit focus-ring outline"
    );
    assert.strictEqual(
      /\.pulex-table-row:focus-visible[\s\S]{0,160}outline:\s*var\(--focus-ring-width\)/i.test(tokensCss),
      false,
      "tokens.css .pulex-table-row/.pulex-table-cell:focus-visible must not emit focus-ring outline"
    );

    // FilterEditorRow.tsx react-select colSelectStyles must not use blue focus border or boxShadow
    const filterEditorSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/FilterEditorRow.tsx"),
      "utf8"
    );
    const colStylesIdx = filterEditorSrc.indexOf("const colSelectStyles");
    assert.ok(colStylesIdx !== -1, "FilterEditorRow.tsx must define colSelectStyles");
    const colStylesSlice = filterEditorSrc.slice(colStylesIdx, colStylesIdx + 900);
    assert.strictEqual(
      blueFocusPattern.test(colStylesSlice),
      false,
      "FilterEditorRow.tsx colSelectStyles must not use blue --md-sys-color-primary or #137cbd on focus/hover"
    );
    assert.ok(
      /boxShadow:\s*"none"/.test(colStylesSlice),
      'FilterEditorRow.tsx colSelectStyles.control must set boxShadow: "none"'
    );

    // SimpleParsePanel.tsx inline rename <input> must use --md-sys-color-outline-variant instead of blue #0284c7 / --md-sys-color-primary
    const simpleParseSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/parse/SimpleParsePanel.tsx"),
      "utf8"
    );
    const renameIdx = simpleParseSrc.indexOf("value={inlineEditVal}");
    assert.ok(renameIdx !== -1, "SimpleParsePanel.tsx must render inlineEditVal rename input");
    const renameSlice = simpleParseSrc.slice(renameIdx, renameIdx + 800);
    assert.ok(
      /border:\s*"1px solid var\(--md-sys-color-outline-variant/.test(renameSlice),
      "SimpleParsePanel.tsx inline rename input must use --md-sys-color-outline-variant border"
    );
    assert.strictEqual(
      /#0284c7|--md-sys-color-primary/.test(renameSlice),
      false,
      "SimpleParsePanel.tsx inline rename input must NOT use blue #0284c7 or --md-sys-color-primary"
    );
  });

  // -------------------------------------------------------------------------
  // SECTION 6: Inline Parse Sidebar & State Synchronization
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 6: Inline Parse Sidebar & State Synchronization ---${RESET}`);

  test("6.1 Parse Sidebar structural & export contracts (defs.tsx, RegexDialog.tsx, AppPane.tsx)", () => {
    const defsSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/defs.tsx"), "utf8");
    assert.ok(/"Parse"/.test(defsSrc), 'defs.tsx Activity union must include "Parse"');

    const regexDialogSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx"),
      "utf8"
    );
    assert.strictEqual(
      /<Dialog\b/.test(regexDialogSrc),
      false,
      "RegexDialog.tsx must NOT render Blueprint <Dialog>"
    );
    assert.ok(regexDialogSrc.includes("<Sidebar"), "RegexDialog.tsx must render inline <Sidebar>");
    assert.ok(
      /initialWidth=\{460\}/.test(regexDialogSrc) && /minWidth=\{300\}/.test(regexDialogSrc),
      "RegexDialog.tsx <Sidebar> must set initialWidth={460} and minWidth={300}"
    );
    assert.ok(
      regexDialogSrc.includes("export const ParseSidebar") &&
        regexDialogSrc.includes("export const RegexDialog = ParseSidebar") &&
        regexDialogSrc.includes("export const ParseDialog = ParseSidebar"),
      "RegexDialog.tsx must export ParseSidebar, RegexDialog, and ParseDialog"
    );

    const appPaneSrc = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "src/components/AppPane.tsx"), "utf8");
    assert.ok(appPaneSrc.includes("<ParseSidebar"), "AppPane.tsx must mount <ParseSidebar>");
    assert.strictEqual(
      appPaneSrc.includes("<RegexDialog"),
      false,
      "AppPane.tsx must remove modal <RegexDialog>"
    );

    const regexMod = require(path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx"));
    assert.strictEqual(typeof regexMod.ParseSidebar, "function");
    assert.strictEqual(regexMod.RegexDialog, regexMod.ParseSidebar);
    assert.strictEqual(regexMod.ParseDialog, regexMod.ParseSidebar);

    const simpleParseSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/parse/SimpleParsePanel.tsx"),
      "utf8"
    );
    const topBarIdx = simpleParseSrc.indexOf('id="minimalTopBar"');
    const sourceSelectIdx = simpleParseSrc.indexOf('id="minSourceSelect"');
    assert.ok(topBarIdx !== -1 && sourceSelectIdx > topBarIdx, "FormatConfigStrip must render #minimalTopBar and #minSourceSelect");
    const wrapperSlice = simpleParseSrc.slice(topBarIdx, sourceSelectIdx);
    assert.ok(
      /minWidth:\s*0\b/.test(wrapperSlice) && /maxWidth:\s*["']100%["']/.test(wrapperSlice),
      'FormatConfigStrip inner flex wrapper around #minSourceSelect and #minFormatSelect must set minWidth: 0 and maxWidth: "100%"'
    );
  });

  await asyncTest("6.1b Parse Sidebar vertical-flow stretch and stacked field table contracts", async () => {
    const nestedLess = fs.readFileSync(path.resolve(WORKSPACE_ROOT, "less/nested-dialog.less"), "utf8");
    const nestedCss = (await less.render(nestedLess)).css;

    assert.ok(nestedCss.includes(".pulex-parse-fields-viewport"), "nested-dialog.less must emit .pulex-parse-fields-viewport");
    assert.ok(nestedCss.includes(".pulex-parse-field-row"), "nested-dialog.less must emit .pulex-parse-field-row");
    assert.ok(nestedCss.includes("grid-template-areas"), "nested-dialog.less must define CSS grid-template-areas for stacked rows");
    assert.ok(nestedCss.includes("@container parse-panel"), "nested-dialog.less must include @container parse-panel responsive rule");

    const simpleParseSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/parse/SimpleParsePanel.tsx"),
      "utf8"
    );
    assert.strictEqual(
      /maxHeight:\s*["']280px["']/.test(simpleParseSrc),
      false,
      'SimpleParsePanel.tsx must remove fixed maxHeight: "280px" cap so table stretches vertically'
    );
    assert.ok(
      simpleParseSrc.includes("pulex-parse-fields-viewport") &&
        simpleParseSrc.includes("pulex-parse-field-row"),
      "SimpleParsePanel.tsx must render .pulex-parse-fields-viewport and .pulex-parse-field-row"
    );

    const advRegexSrc = fs.readFileSync(
      path.resolve(WORKSPACE_ROOT, "src/components/parse/AdvancedRegexPanel.tsx"),
      "utf8"
    );
    assert.strictEqual(
      /maxHeight:\s*["']200px["']/.test(advRegexSrc),
      false,
      'AdvancedRegexPanel.tsx must remove fixed maxHeight: "200px" cap so capture table stretches vertically'
    );
    assert.ok(
      advRegexSrc.includes("pulex-parse-regex-table-wrap"),
      "AdvancedRegexPanel.tsx must render .pulex-parse-regex-table-wrap"
    );
  });

  await asyncTest("6.2 actions.ts state sync: setRegexDialogOpen, setParseDialogOpen, setActivity & applyColumnExtraction", async () => {
    const actions = require(path.resolve(WORKSPACE_ROOT, "src/actions.ts"));
    assert.strictEqual(actions.setParseDialogOpen, actions.setRegexDialogOpen);

    const schema = new reltab.Schema(reltab.DuckDBDialect, ["Rec", "msg", "host"], {
      Rec: { displayName: "Rec", columnType: reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName },
      msg: { displayName: "msg", columnType: reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName },
      host: { displayName: "host", columnType: reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName },
    });
    const nextSchema = new reltab.Schema(reltab.DuckDBDialect, ["Rec", "msg", "host", "src"], {
      ...schema.columnMetadata,
      src: { displayName: "src", columnType: reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName },
    });
    const vp = new ViewParams({ displayColumns: ["Rec", "msg", "host"] });
    const vs = new ViewState({
      dbc: { getTableName: async () => "tbl_0001" },
      dsPath: { sourceId: { providerName: "localfs", resourceId: "qa.log" }, path: ["."] },
      baseQuery: reltab.tableQuery("tbl_0001"),
      baseSchema: schema,
      viewParams: vp,
      initialViewParams: vp,
    });
    const stateRef = oneref.mkRef(new AppState({ activity: "None", viewState: vs }));

    // setRegexDialogOpen(true, stateRef, colId) -> activity === "Parse", regexDialogOpen === true, parseTargetCol === colId
    actions.setRegexDialogOpen(true, stateRef, "msg");
    let st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activity, "Parse");
    assert.strictEqual(st.regexDialogOpen, true);
    assert.strictEqual(st.parseTargetCol, "msg");

    // setActivity("None", stateRef) -> clears regexDialogOpen & parseTargetCol
    await actions.setActivity("None", stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activity, "None");
    assert.strictEqual(st.regexDialogOpen, false);
    assert.strictEqual(st.parseTargetCol, null);

    // setActivity("Parse", stateRef) -> sets regexDialogOpen === true
    await actions.setActivity("Parse", stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activity, "Parse");
    assert.strictEqual(st.regexDialogOpen, true);

    // setRegexDialogOpen(false, stateRef) -> clears activity, regexDialogOpen, parseTargetCol
    actions.setRegexDialogOpen(true, stateRef, "host");
    actions.setRegexDialogOpen(false, stateRef);
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activity, "None");
    assert.strictEqual(st.regexDialogOpen, false);
    assert.strictEqual(st.parseTargetCol, null);

    // applyColumnExtraction keeps activity === "Parse" and regexDialogOpen === true when invoked from "Parse"
    actions.setRegexDialogOpen(true, stateRef, "msg");
    await withMockTauri(
      async (cmd) => {
        assert.strictEqual(cmd, "pulex:create_derived_view");
        return {
          viewName: "tbl_0001_rx1",
          baseTable: "tbl_0001",
          sqlDdl: "SELECT * FROM tbl_0001",
          newColumns: ["src"],
          hasUnmatchedCol: false,
          schema: nextSchema.toJSON(),
        };
      },
      async () => {
        await actions.applyColumnExtraction(
          {
            mode: "simple",
            targetCol: "msg",
            formatType: "kv",
            delimiter: " ",
            kvAssign: "=",
            fieldMappings: [
              { sourceKeyOrIdx: "src", outputColName: "src", colType: "VARCHAR", enabled: true },
            ],
          },
          stateRef
        );
      }
    );
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activity, "Parse", "applyColumnExtraction must keep activity === Parse");
    assert.strictEqual(st.regexDialogOpen, true, "applyColumnExtraction must keep regexDialogOpen === true");
    assert.ok(st.viewState.baseSchema.columns.includes("src"));
    assert.ok(st.viewState.viewParams.displayColumns.includes("src"));

    // applyColumnExtraction when activity !== "Parse" ensures regexDialogOpen === false
    await actions.setActivity("None", stateRef);
    await withMockTauri(
      async () => ({
        viewName: "tbl_0001_rx2",
        baseTable: "tbl_0001",
        sqlDdl: "SELECT * FROM tbl_0001",
        newColumns: ["src"],
        hasUnmatchedCol: false,
        schema: nextSchema.toJSON(),
      }),
      async () => {
        await actions.applyColumnExtraction(
          {
            mode: "simple",
            targetCol: "msg",
            formatType: "kv",
            delimiter: " ",
            kvAssign: "=",
            fieldMappings: [
              { sourceKeyOrIdx: "src", outputColName: "src", colType: "VARCHAR", enabled: true },
            ],
          },
          stateRef
        );
      }
    );
    st = oneref.mutableGet(stateRef);
    assert.strictEqual(st.activity, "None");
    assert.strictEqual(st.regexDialogOpen, false);
  });

  await asyncTest("6.3 Runtime React/DOM <ActivityBar> & <Footer> Parse active/toggle synchronization", async () => {
    const { ActivityBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/ActivityBar.tsx"));
    const { Footer } = require(path.resolve(WORKSPACE_ROOT, "src/components/Footer.tsx"));

    await withDomShim(async ({ container, render, click }) => {
      const stateRef = makeMockStateRef({ activity: "None", withViewState: true });

      // ActivityBar: None -> Parse -> None
      render(
        React.createElement(ActivityBar, {
          activity: "None",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      let parseActivityBtn = container.querySelector(".parse-activity-btn");
      assert.ok(parseActivityBtn, "ActivityBar must render .parse-activity-btn");
      assert.strictEqual(parseActivityBtn.classList.contains("bp4-active"), false);
      click(parseActivityBtn);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "Parse");
      assert.strictEqual(oneref.mutableGet(stateRef).regexDialogOpen, true);

      render(
        React.createElement(ActivityBar, {
          activity: "Parse",
          showDataSources: true,
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      parseActivityBtn = container.querySelector(".parse-activity-btn");
      assert.strictEqual(parseActivityBtn.classList.contains("bp4-active"), true);
      click(parseActivityBtn);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "None");
      assert.strictEqual(oneref.mutableGet(stateRef).regexDialogOpen, false);

      // Bottom bar (Footer / BottomHintsBar) must NOT duplicate .parse-toggle-btn
      render(
        React.createElement(Footer, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
        })
      );
      assert.strictEqual(
        container.querySelector(".parse-toggle-btn") === null,
        true,
        "Footer/BottomHintsBar must NOT duplicate .parse-toggle-btn (ActivityBar is the single entry point)"
      );
    });
  });

  await asyncTest("6.4 Runtime React/DOM <Sidebar>: minWidth drag clamp & window resize dispatch on expanded change", async () => {
    const { Sidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/Sidebar.tsx"));

    await withDomShim(async ({ container, render, mouseDown, dispatchWindowEvent }) => {
      let resizeCount = 0;
      const onResize = () => {
        resizeCount++;
      };
      globalThis.addEventListener("resize", onResize);

      try {
        render(
          React.createElement(
            Sidebar,
            {
              expanded: false,
              initialWidth: 460,
              minWidth: 300,
              className: "pulex-parse-sidebar-shell",
            },
            React.createElement("div", null, "Parse Body")
          )
        );
        const beforeExpandResize = resizeCount;

        // Expand -> triggers resize dispatch & sets width=460px
        render(
          React.createElement(
            Sidebar,
            {
              expanded: true,
              initialWidth: 460,
              minWidth: 300,
              className: "pulex-parse-sidebar-shell",
            },
            React.createElement("div", null, "Parse Body")
          )
        );
        assert.ok(
          resizeCount > beforeExpandResize,
          "Sidebar must dispatch window resize event when expanded changes false -> true"
        );

        const shell = container.querySelector(".pulex-parse-sidebar-shell");
        assert.strictEqual(shell.style.width, "460px");
        assert.strictEqual(shell.style.minWidth, "460px");

        // Drag resizer (PanelSplitter) far left -> clamps to minWidth={300}
        const resizer = container.querySelector('.pulex-panel-splitter, .sidebar-resizer, [role="separator"]');
        assert.ok(resizer, "Expanded Sidebar must render PanelSplitter / resizer");
        mouseDown(resizer, { clientX: 460 });
        dispatchWindowEvent("mousemove", { clientX: 100 });
        assert.strictEqual(shell.style.width, "300px", "Sidebar drag width must clamp at minWidth={300}");
        assert.strictEqual(shell.style.minWidth, "300px");

        // Drag right -> widens to 740px
        dispatchWindowEvent("mousemove", { clientX: 740 });
        assert.strictEqual(shell.style.width, "740px");
        dispatchWindowEvent("mouseup", { clientX: 740 });

        // Collapse -> triggers resize dispatch again
        const beforeCollapseResize = resizeCount;
        render(
          React.createElement(
            Sidebar,
            {
              expanded: false,
              initialWidth: 460,
              minWidth: 300,
              className: "pulex-parse-sidebar-shell",
            },
            React.createElement("div", null, "Parse Body")
          )
        );
        assert.ok(
          resizeCount > beforeCollapseResize,
          "Sidebar must dispatch window resize event when expanded changes true -> false"
        );
      } finally {
        globalThis.removeEventListener("resize", onResize);
      }
    });
  });

  await asyncTest("6.5 Runtime React/DOM <ParseSidebar> empty state when columns.length === 0", async () => {
    const { ParseSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx"));

    await withDomShim(async ({ container, render, click }) => {
      const stateRef = makeMockStateRef({ activity: "Parse", withViewState: false });
      render(
        React.createElement(ParseSidebar, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          expanded: true,
        })
      );

      assert.strictEqual(container.querySelector(".bp4-dialog"), null, "Must never render Blueprint Dialog");
      const shell = container.querySelector(".pulex-parse-sidebar-shell");
      assert.ok(shell && shell.classList.contains("sidebar-expanded"));
      assert.strictEqual(shell.style.width, "460px");

      const emptyState = container.querySelector(".pulex-parse-empty-state");
      assert.ok(emptyState, "Empty state must render .pulex-parse-empty-state when columns.length === 0");
      assert.ok(emptyState.textContent.includes("Open a dataset to parse columns"));
      assert.strictEqual(container.querySelector(".pulex-parse-footer"), null, "Must not render extraction footer when empty");
      assert.strictEqual(container.querySelector(".pulex-parse-mode-switcher"), null, "Must not render mode switcher when empty");

      const openProjectsBtn = emptyState
        .querySelectorAll("button")
        .find((b) => b.textContent.includes("Open Projects"));
      assert.ok(openProjectsBtn, 'Empty state must render "Open Projects" button');
      click(openProjectsBtn);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(oneref.mutableGet(stateRef).activity, "DataSource");
      assert.strictEqual(oneref.mutableGet(stateRef).regexDialogOpen, false);
    });
  });

  await asyncTest("6.6 Runtime React/DOM <ParseSidebar> with columns: header × close, footer Reset & Apply, Reset restores defaults", async () => {
    const { ParseSidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/RegexDialog.tsx"));

    const schema = new reltab.Schema(reltab.DuckDBDialect, ["Rec", "msg", "host"], {
      Rec: { displayName: "Rec", columnType: reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName },
      msg: { displayName: "msg", columnType: reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName },
      host: { displayName: "host", columnType: reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName },
    });
    const sampleRows = [
      { Rec: 1, msg: "src=10.0.0.1 dst=10.0.0.2 action=ALLOW", host: "web-01" },
      { Rec: 2, msg: "src=10.0.0.3 dst=10.0.0.4 action=DENY", host: "web-02" },
    ];
    const vp = new ViewParams({ displayColumns: ["Rec", "msg", "host"] });
    const vs = new ViewState({
      dsPath: { sourceId: { providerName: "localfs", resourceId: "qa.log" }, path: ["."] },
      baseQuery: reltab.tableQuery("tbl_0001"),
      baseSchema: schema,
      viewParams: vp,
      initialViewParams: vp,
      dataView: {
        getLength: () => sampleRows.length,
        getItem: (i) => sampleRows[i] || null,
      },
    });

    await withDomShim(async ({ container, render, click }) => {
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

      assert.strictEqual(container.querySelector(".bp4-dialog"), null, "Must never render Blueprint Dialog");
      const shell = container.querySelector(".pulex-parse-sidebar-shell");
      assert.ok(shell && shell.classList.contains("sidebar-expanded"));
      assert.strictEqual(shell.style.width, "460px");

      const closeBtn = container.querySelector(".pulex-parse-close-btn");
      assert.ok(closeBtn, "Parse header must render .pulex-parse-close-btn");
      assert.strictEqual(closeBtn.getAttribute("aria-label"), "Close Parse Sidebar");
      assert.ok(closeBtn.textContent.includes("×"));

      const footer = container.querySelector(".pulex-parse-footer");
      assert.ok(footer, "ParseSidebar must render .pulex-parse-footer when columns exist");
      const resetBtn = footer
        .querySelectorAll("button")
        .find((b) => b.classList.contains("pulex-parse-reset-btn") || b.textContent.includes("Reset"));
      const applyBtn = footer
        .querySelectorAll("button")
        .find((b) => b.classList.contains("pulex-parse-apply-btn") || b.textContent.includes("Apply"));
      assert.ok(resetBtn, "Footer must render Reset button");
      assert.ok(applyBtn, "Footer must render Apply button");
      assert.strictEqual(
        container.querySelector("#minSourceSelect")?.value,
        "msg",
        "ParseSidebar must pre-select appState.parseTargetCol"
      );
      const minimalTopBar = container.querySelector("#minimalTopBar");
      const topBarInnerFlex = minimalTopBar?.children?.[0];
      assert.ok(
        topBarInnerFlex &&
          (topBarInnerFlex.style.minWidth === 0 ||
            topBarInnerFlex.style.minWidth === "0" ||
            topBarInnerFlex.style.minWidth === "0px") &&
          topBarInnerFlex.style.maxWidth === "100%",
        'FormatConfigStrip inner flex wrapper must apply minWidth: 0 and maxWidth: "100%"'
      );
      assert.strictEqual(
        applyBtn.classList.contains("bp4-disabled"),
        false,
        "Apply button must be enabled when sample KV columns are discovered"
      );

      // Switch to Regex mode (#ntab-adv) and then click Reset -> restores Visual mode (#ntab-simple) & defaults
      const visualTab = container.querySelector("#ntab-simple");
      const regexTab = container.querySelector("#ntab-adv");
      assert.ok(visualTab && regexTab);
      assert.strictEqual(visualTab.classList.contains("is-active"), true);
      assert.strictEqual(regexTab.classList.contains("is-active"), false);

      click(regexTab);
      assert.strictEqual(container.querySelector("#ntab-adv").classList.contains("is-active"), true);
      assert.strictEqual(container.querySelector("#ntab-simple").classList.contains("is-active"), false);

      click(
        footer
          .querySelectorAll("button")
          .find((b) => b.classList.contains("pulex-parse-reset-btn") || b.textContent.includes("Reset"))
      );
      assert.strictEqual(
        container.querySelector("#ntab-simple").classList.contains("is-active"),
        true,
        "Reset must restore Visual mode (#ntab-simple)"
      );
      assert.strictEqual(
        container.querySelector("#ntab-adv").classList.contains("is-active"),
        false
      );
      assert.strictEqual(container.querySelector("#minFormatSelect")?.value, "kv");

      // Header × close button closes Parse sidebar and clears parseTargetCol
      click(closeBtn);
      const closedState = oneref.mutableGet(stateRef);
      assert.strictEqual(closedState.activity, "None");
      assert.strictEqual(closedState.regexDialogOpen, false);
      assert.strictEqual(closedState.parseTargetCol, null);
    });
  });

  // -------------------------------------------------------------------------
  // SECTION 7: English-Only Public Language Policy
  // -------------------------------------------------------------------------
  console.log(`\n${BOLD}${YELLOW}--- SECTION 7: English-Only Public Language Policy ---${RESET}`);

  test("7.1 Zero Vietnamese diacritical characters across src/, packages/, src-tauri/, less/, tests/, and tokens.css", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const scanDirs = ["src", "packages", "src-tauri/src", "src-tauri/tests", "less", "tests"];
    const exts = new Set([".ts", ".tsx", ".js", ".cjs", ".rs", ".html", ".less", ".scss", ".css"]);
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
    const tokensPath = path.resolve(WORKSPACE_ROOT, "tokens.css");
    if (fs.existsSync(tokensPath) && vnRegex.test(fs.readFileSync(tokensPath, "utf8"))) {
      violations.push("tokens.css");
    }

    assert.deepStrictEqual(
      violations,
      [],
      `Found non-English (Vietnamese) text in: ${violations.join(", ")}`
    );
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Settings Menu & Shortcuts Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runSettingsMenuTests().catch((err) => {
    console.error("Fatal error in Settings Menu QA suite:", err);
    process.exit(1);
  });
}

module.exports = { runSettingsMenuTests };
