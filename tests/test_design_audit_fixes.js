/**
 * test_design_audit_fixes.js
 *
 * Black-Box Acceptance & Regression Suite for Pulex v3.1.0 Design Audit,
 * WCAG 2.2 AA/AAA Compliance, and WAI-ARIA APG 1.2 Composite Widgets:
 * 1. WCAG 2.2 Relative Luminance contrast math (>= 7.0:1 AAA text, >= 3.0:1 control borders, 0.08 soft alpha).
 * 2. Static LESS gates (zero pt units, :focus-visible semantic ring, forced-colors, reduced-motion,
 *    comfortable 44px density, ActivityBar 52px/44px, >=24px targets, :focus-within, reflow-safe bars,
 *    <1280px page-size hiding, 72ch/1.5 prose measure, scroll-margin-top/bottom).
 * 3. Component existence, LoadingModal.tsx deletion, and all 11 WAI-ARIA APG 1.2 widgets.
 * 4. Behavioral & functional gates (BottomHintsBar + Omni-Search chip, BackgroundJobStack 2.2.3 no-timeout
 *    actionable toasts, stale grid 0.78 + Query Error, W2a-W2d states, <1024px sidebar collapse,
 *    Level 3 "DELETE" & Level 2 Quit Guard, persistent Ctrl+Z undo, Ctrl+Shift+T max 15 & Ctrl+Shift+D,
 *    isSingleKeyShortcutsEnabled 2.1.4 guard, Move up/down 2.5.7, filterPresets compatibility,
 *    Applied Extractions dependency guard, and Rust export_cancel / reveal_in_folder IPCs).
 * 5. English-only public language policy (zero Vietnamese diacritics).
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

function existsRel(relPath) {
  return fs.existsSync(path.resolve(WORKSPACE_ROOT, relPath));
}

// ---------------------------------------------------------------------------
// WCAG 2.2 Relative Luminance & Contrast Ratio Math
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
      this.tabIndex = -1;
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
    contains(n) {
      if (n === this) return true;
      return this.children.some((c) => c.contains && c.contains(n));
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
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matches = (el, s) => {
        if (s.startsWith(".")) return el.classList.contains(s.slice(1));
        if (s.startsWith("#")) return el.id === s.slice(1) || el.getAttribute("id") === s.slice(1);
        const attr = s.match(/^\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
        if (attr) {
          const v = el.getAttribute(attr[1]);
          return attr[2] !== undefined ? v === attr[2] : v !== null;
        }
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

async function runDesignAuditFixesTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX v3.1.0 DESIGN AUDIT, WCAG 2.2 AAA & APG 1.2 TEST SUITE       ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  // =========================================================================
  // SECTION 1: WCAG 2.2 AAA Relative Luminance Contrast Math (less/tuiTokens.less)
  // =========================================================================
  console.log(`${BOLD}${YELLOW}--- SECTION 1: WCAG 2.2 AAA Contrast Math & Soft Alpha Tokens ---${RESET}`);

  await asyncTest("1.1 less/tuiTokens.less achieves >= 7.0:1 AAA text contrast & >= 3.0:1 border contrast on Light & Dark", async () => {
    const tokensLess = readRel("less/tuiTokens.less");
    const compiled = (await less.render(tokensLess)).css;

    const rootMatch = compiled.match(/:root\s*\{([\s\S]*?)\}/);
    assert.ok(rootMatch, "tuiTokens.less must compile a :root block");
    const lightTokens = extractCssVarValues(rootMatch[1]);

    const darkMatch = compiled.match(/(?:html|body)?\.bp4-dark[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(darkMatch, "tuiTokens.less must compile a .bp4-dark token block");
    const darkTokens = extractCssVarValues(darkMatch[1]);

    // Light backgrounds: #f6f7f9 (surface-container) and #ffffff (surface)
    const lightTextChecks = [
      "--pulex-group-data-text",
      "--pulex-group-transform-text",
      "--pulex-group-system-text",
      "--pulex-status-ok-text",
      "--pulex-status-danger-text",
      "--pulex-muted-text",
    ];
    for (const tok of lightTextChecks) {
      const hex = resolveHexToken(lightTokens, tok);
      const ratioOnPanel = contrastRatio(hex, "#f6f7f9");
      const ratioOnWhite = contrastRatio(hex, "#ffffff");
      assert.ok(
        ratioOnPanel >= 7.0 && ratioOnWhite >= 7.0,
        `Light token ${tok} (${hex}) must achieve >= 7.0:1 AAA contrast (got ${ratioOnPanel.toFixed(2)}:1 on #f6f7f9, ${ratioOnWhite.toFixed(2)}:1 on #ffffff)`
      );
    }

    // Solid transform badge text contrast: --pulex-group-transform-on-solid on --pulex-group-transform-solid
    const solidAmberBg = resolveHexToken(lightTokens, "--pulex-group-transform-solid");
    const solidAmberFg = resolveHexToken(lightTokens, "--pulex-group-transform-on-solid");
    const solidAmberRatio = contrastRatio(solidAmberFg, solidAmberBg);
    assert.ok(
      solidAmberRatio >= 7.0,
      `Solid amber badge (${solidAmberFg} on ${solidAmberBg}) must achieve >= 7.0:1 AAA (got ${solidAmberRatio.toFixed(2)}:1)`
    );

    // Light 1.4.11 non-text control border >= 3.0:1
    const lightBorder = resolveHexToken(lightTokens, "--pulex-control-border");
    const lightBorderRatio = contrastRatio(lightBorder, "#ffffff");
    assert.ok(
      lightBorderRatio >= 3.0,
      `Light --pulex-control-border (${lightBorder}) must achieve >= 3.0:1 on #ffffff (got ${lightBorderRatio.toFixed(2)}:1)`
    );

    // Light focus ring >= 3.0:1 (AAA >= 7.0:1)
    const lightFocus = resolveHexToken(lightTokens, "--pulex-focus-ring");
    assert.ok(
      contrastRatio(lightFocus, "#f6f7f9") >= 7.0,
      `Light --pulex-focus-ring (${lightFocus}) must achieve >= 7.0:1 on #f6f7f9`
    );

    // Dark backgrounds: #25262c and #2d2f36
    const darkTextChecks = [
      "--pulex-group-data-text",
      "--pulex-group-transform-text",
      "--pulex-status-ok-text",
      "--pulex-status-danger-text",
      "--pulex-muted-text",
    ];
    for (const tok of darkTextChecks) {
      const hex = resolveHexToken(darkTokens, tok);
      const ratio25 = contrastRatio(hex, "#25262c");
      const ratio2d = contrastRatio(hex, "#2d2f36");
      assert.ok(
        ratio25 >= 7.0 && ratio2d >= 7.0,
        `Dark token ${tok} (${hex}) must achieve >= 7.0:1 AAA contrast (got ${ratio25.toFixed(2)}:1 on #25262c, ${ratio2d.toFixed(2)}:1 on #2d2f36)`
      );
    }

    // Dark 1.4.11 non-text control border >= 3.0:1
    const darkBorder = resolveHexToken(darkTokens, "--pulex-control-border");
    const darkBorderRatio = contrastRatio(darkBorder, "#2d2f36");
    assert.ok(
      darkBorderRatio >= 3.0,
      `Dark --pulex-control-border (${darkBorder}) must achieve >= 3.0:1 on #2d2f36 (got ${darkBorderRatio.toFixed(2)}:1)`
    );

    // Dark focus ring >= 7.0:1
    const darkFocus = resolveHexToken(darkTokens, "--pulex-focus-ring");
    assert.ok(
      contrastRatio(darkFocus, "#2d2f36") >= 7.0,
      `Dark --pulex-focus-ring (${darkFocus}) must achieve >= 7.0:1 on #2d2f36`
    );

    // Soft tinted backgrounds capped at 0.08 alpha; .is-dimmed must not use opacity: 0.34 / 0.38
    for (const softTok of [
      "--pulex-group-data-soft",
      "--pulex-group-transform-soft",
      "--pulex-group-system-soft",
    ]) {
      assert.ok(
        /0\.08\)/.test(lightTokens.get(softTok) || ""),
        `Light ${softTok} must cap soft background at 0.08 alpha`
      );
      assert.ok(
        /0\.08\)/.test(darkTokens.get(softTok) || ""),
        `Dark ${softTok} must cap soft background at 0.08 alpha`
      );
    }
    assert.strictEqual(
      /opacity:\s*0\.3[48]/.test(tokensLess),
      false,
      "tuiTokens.less must remove opacity: 0.34 / 0.38 on .is-dimmed in favor of --pulex-muted-text"
    );
  });

  // =========================================================================
  // SECTION 2: Static LESS Gates (Focus, Motion, Forced Colors, Reflow, Type)
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: Static LESS Gates (Focus, Motion, Reflow, Targets, Typography) ---${RESET}`);

  test("2.1 Zero pt units, zero blue/missing :focus-visible rings, forced-colors, reduced-motion & comfortable density", () => {
    const lessDir = path.resolve(WORKSPACE_ROOT, "less");
    const lessFiles = fs.readdirSync(lessDir).filter((f) => f.endsWith(".less"));
    const blueFocusPattern =
      /(#0284c7|#38bdf8|#2b95d6|#8ab4f8|#1a73e8|#137cbd|rgba\(\s*2,\s*132,\s*199|rgba\(\s*56,\s*189,\s*248|rgba\(\s*43,\s*149,\s*214|rgba\(\s*45,\s*114,\s*210|--md-sys-color-primary)/i;

    for (const fname of lessFiles) {
      const rel = `less/${fname}`;
      const src = readRel(rel);
      // Zero pt units in UI chrome LESS
      assert.strictEqual(
        /\b\d+(?:\.\d+)?pt\b/i.test(src),
        false,
        `${rel} must use px/rem/ch units with zero 'pt' font-size units`
      );
      // No blue focus colors & no outline: none !important without replacement on :focus-visible
      for (const blk of extractFocusBlocks(src)) {
        assert.strictEqual(
          blueFocusPattern.test(blk.body),
          false,
          `${rel}:${blk.line} focus block must not contain blueFocusPattern`
        );
        if (/:focus-visible\b/.test(blk.header)) {
          const stripsOutline = /outline:\s*none\s*!important/i.test(blk.body);
          const hasSemanticRing = /var\(--pulex-focus-ring|outline:\s*2px\s+solid|box-shadow:\s*inset\s+0\s+0\s+0\s+2px/i.test(
            blk.body
          );
          assert.strictEqual(
            stripsOutline && !hasSemanticRing,
            false,
            `${rel}:${blk.line} :focus-visible must not emit outline: none !important without semantic focus indicator`
          );
        }
      }
    }

    const tokensLess = readRel("less/tuiTokens.less");
    assert.ok(
      /@media\s*\(\s*forced-colors:\s*active\s*\)/.test(tokensLess) &&
        /Highlight/i.test(tokensLess),
      "tuiTokens.less must define @media (forced-colors: active) with 2px solid Highlight"
    );
    assert.ok(
      /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/.test(tokensLess),
      "tuiTokens.less must define @media (prefers-reduced-motion: reduce)"
    );
    assert.ok(
      tokensLess.includes("html.pulex-reduced-motion"),
      "tuiTokens.less must define html.pulex-reduced-motion"
    );
    assert.ok(
      tokensLess.includes("html.pulex-density-comfortable"),
      "tuiTokens.less must define html.pulex-density-comfortable"
    );
    assert.ok(
      tokensLess.includes(".pulex-prose-measure") &&
        /max-width:\s*72ch/.test(tokensLess) &&
        /line-height:\s*1\.5/.test(tokensLess),
      "tuiTokens.less must define .pulex-prose-measure with max-width: 72ch and line-height: 1.5 (1.4.8)"
    );
    assert.ok(
      tokensLess.includes(".sr-only"),
      "tuiTokens.less must define .sr-only utility class"
    );
  });

  test("2.2 ActivityBar 52px/44x44px, >=24px close/pager targets, :focus-within hover actions, reflow & <1280px pagesize hiding", () => {
    const actLess = readRel("less/activityBar.less");
    assert.ok(
      /width:\s*52px/.test(actLess) && /width:\s*44px/.test(actLess) && /height:\s*44px/.test(actLess),
      "activityBar.less must enforce 52px rail width and 44x44px button targets"
    );

    const tabBarLess = readRel("less/tabBar.less");
    assert.strictEqual(
      /max-height:\s*32px/.test(tabBarLess),
      false,
      "tabBar.less must NOT lock max-height: 32px"
    );
    assert.ok(
      /\.pulex-tab-close-btn[\s\S]*?::after[\s\S]*?24px/i.test(tabBarLess),
      "tabBar.less must expand .pulex-tab-close-btn hit target to >= 24x24px via ::after"
    );

    const footerLess = readRel("less/footer.less");
    assert.strictEqual(
      /transition:\s*height/i.test(footerLess),
      false,
      "footer.less must remove layout-thrashing transition: height"
    );
    assert.strictEqual(
      /height:\s*32px;[\s\S]{0,60}max-height:\s*32px;[\s\S]{0,60}overflow:\s*hidden/i.test(footerLess),
      false,
      "footer.less must NOT lock height: 32px; max-height: 32px; overflow: hidden"
    );
    assert.ok(
      /\.pager-btn[\s\S]*?24px/.test(footerLess),
      "footer.less .pager-btn must meet >= 24x24px target size"
    );
    assert.ok(
      /@media\s*\(\s*max-width:\s*12(?:79|80)px\s*\)[\s\S]*?(?:pulex-footer-pagesize-wrapper|footer-pagesize-wrapper)[\s\S]*?display:\s*none/i.test(
        footerLess
      ),
      "footer.less must hide .pulex-footer-pagesize-wrapper below 1280px"
    );

    const sidebarLess = readRel("less/sidebar.less");
    const tadLess = readRel("less/tadviewer.less");
    const allUiLess = sidebarLess + "\n" + tadLess + "\n" + readRel("less/tuiTokens.less");
    assert.ok(
      /:focus-within[\s\S]{0,120}\.project-hover-actions/i.test(allUiLess) ||
        /\.project-hover-actions[\s\S]{0,120}:focus-within/i.test(allUiLess),
      "LESS must reveal .project-hover-actions on :focus-within"
    );
    assert.ok(
      /scroll-margin-top:\s*(?:36|48)px/.test(allUiLess) &&
        /scroll-margin-bottom:\s*84px/.test(allUiLess),
      "Scroll containers must set scroll-margin-top and scroll-margin-bottom: 84px (2.4.12)"
    );
    assert.ok(
      /Segoe UI Variable/i.test(tadLess) && /JetBrains Mono/i.test(tadLess) && /tabular-nums/i.test(tadLess),
      "tadviewer.less must configure Windows-first Segoe UI Variable + JetBrains Mono + tabular-nums"
    );
  });

  // =========================================================================
  // SECTION 3: Component Existence, LoadingModal Removal & 11 APG 1.2 Widgets
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: Component Lifecycle & WAI-ARIA APG 1.2 Roles ---${RESET}`);

  test("3.1 LoadingModal.tsx is deleted and all new Wave 1/2 components & modules exist", () => {
    assert.strictEqual(
      existsRel("src/components/LoadingModal.tsx"),
      false,
      "Dead stub src/components/LoadingModal.tsx must be deleted"
    );
    const requiredFiles = [
      "src/components/BottomHintsBar.tsx",
      "src/components/BackgroundJobStack.tsx",
      "src/components/TuiModalShell.tsx",
      "src/components/TuiContextMenuShell.tsx",
      "src/components/PanelSplitter.tsx",
      "src/components/CommandPalette.tsx",
      "src/utils/filterPresets.ts",
      "src/actions/tabHistory.ts",
      "src/actions/extractionReplay.ts",
    ];
    for (const rel of requiredFiles) {
      assert.ok(existsRel(rel), `Required component/module must exist: ${rel}`);
    }
  });

  test("3.2 WAI-ARIA APG 1.2 composite widget roles & keyboard contracts across src/components/", () => {
    const tabBarSrc = readRel("src/components/TabBar.tsx");
    assert.ok(tabBarSrc.includes('role="tablist"') && tabBarSrc.includes('role="tab"'));
    assert.ok(tabBarSrc.includes("pulex-tab-wrapper") && tabBarSrc.includes('role="presentation"'));
    assert.ok(tabBarSrc.includes("ArrowLeft") && tabBarSrc.includes("ArrowRight"));

    const actSrc = readRel("src/components/ActivityBar.tsx");
    assert.ok(actSrc.includes('role="toolbar"') && actSrc.includes("aria-pressed") && actSrc.includes("aria-controls"));

    const splitterSrc = readRel("src/components/PanelSplitter.tsx");
    assert.ok(
      splitterSrc.includes('role="separator"') &&
        splitterSrc.includes("aria-valuenow") &&
        splitterSrc.includes("aria-valuemin") &&
        splitterSrc.includes("aria-valuemax")
    );
    const sidebarSrc = readRel("src/components/Sidebar.tsx");
    const detailSrc = readRel("src/components/EventDetailSidebar.tsx");
    const footerSrc = readRel("src/components/Footer.tsx");
    assert.ok(sidebarSrc.includes("PanelSplitter"));
    assert.ok(detailSrc.includes("PanelSplitter"));
    assert.ok(footerSrc.includes('className="footer-resizer-bar"'));
    for (const [label, content] of [
      ["PanelSplitter.tsx", splitterSrc],
      ["Sidebar.tsx", sidebarSrc],
      ["EventDetailSidebar.tsx", detailSrc],
      ["Footer.tsx", footerSrc],
    ]) {
      assert.ok(
        !content.includes("pulex-splitter-presets") && !content.includes("showPresets"),
        `${label} must not render floating splitter preset buttons`
      );
    }

    const modalSrc = readRel("src/components/TuiModalShell.tsx");
    assert.ok(
      modalSrc.includes("alertdialog") &&
        modalSrc.includes('aria-modal="true"') &&
        modalSrc.includes("inert")
    );

    const menuSrc = readRel("src/components/TuiContextMenuShell.tsx");
    assert.ok(
      menuSrc.includes('role="menu"') &&
        menuSrc.includes('role="menuitem"') &&
        menuSrc.includes("ArrowDown") &&
        menuSrc.includes("ArrowUp")
    );

    const paletteSrc = readRel("src/components/CommandPalette.tsx");
    for (const attr of [
      'role="combobox"',
      "aria-expanded",
      'aria-autocomplete="list"',
      "aria-activedescendant",
      'role="listbox"',
      'role="group"',
      'role="option"',
    ]) {
      assert.ok(paletteSrc.includes(attr), `CommandPalette.tsx must include APG Combobox attribute ${attr}`);
    }

    const dsSidebarSrc = readRel("src/components/DataSourceSidebar.tsx");
    assert.ok(/<h3[\s\S]{0,80}<button[^>]*aria-expanded/.test(dsSidebarSrc), "DataSourceSidebar must use APG Accordion <h3><button aria-expanded>");
    assert.ok(dsSidebarSrc.includes("Escape"), "DataSourceSidebar File Hover Card must dismiss on Esc (1.4.13)");

    for (const tblRel of [
      "src/components/ProjectFilesTable.tsx",
      "src/components/parse/SimpleParsePanel.tsx",
      "src/components/NestedFieldsTable.tsx",
    ]) {
      const tblSrc = readRel(tblRel);
      assert.ok(tblSrc.includes("aria-sort"), `${tblRel} must set aria-sort on sortable table headers`);
    }

    const gridSrc = readRel("src/components/DataGrid.tsx");
    assert.ok(
      gridSrc.includes('role="grid"') || gridSrc.includes("treegrid"),
      "DataGrid.tsx must expose role='grid' / 'treegrid'"
    );
    assert.ok(
      gridSrc.includes("aria-level") && gridSrc.includes("aria-expanded"),
      "DataGrid.tsx must expose aria-level and aria-expanded for treegrid rows"
    );

    const gridMenuSrc = readRel("src/components/grid/useGridContextMenu.tsx");
    assert.ok(
      gridMenuSrc.includes("F10") && gridMenuSrc.includes("ContextMenu"),
      "useGridContextMenu.tsx must open menu via Shift+F10 and ContextMenu key"
    );

    const jobStackSrc = readRel("src/components/BackgroundJobStack.tsx");
    assert.ok(jobStackSrc.includes('role="status"') && jobStackSrc.includes('aria-live="polite"'));
  });

  // =========================================================================
  // SECTION 4: Behavioral & Functional Gates (UX, Accessibility, Safety, IPC)
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: Behavioral, Accessibility, Safety & IPC Gates ---${RESET}`);

  await asyncTest("4.1 BottomHintsBar renders always-mounted hints, Omni-Search chip, Location crumb & zero .parse-toggle-btn", async () => {
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
    const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
    const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

    await withDomShim(async ({ container, render }) => {
      const vp = new ViewParams({ displayColumns: ["id", "msg"], omniSearch: "powershell" });
      const vs = new ViewState({
        dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\sysmon.evtx" }, path: ["."] },
        viewParams: vp,
        initialViewParams: vp,
      });
      const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
      render(React.createElement(BottomHintsBar, { appState: oneref.mutableGet(stateRef), stateRef }));

      const bar = container.querySelector('.pulex-bottom-hints-bar, [data-zone="hints"]');
      assert.ok(bar, "BottomHintsBar must mount .pulex-bottom-hints-bar");
      assert.strictEqual(bar.getAttribute("role"), "contentinfo");
      assert.strictEqual(container.querySelector(".parse-toggle-btn") === null, true, "BottomHintsBar must NOT render .parse-toggle-btn");

      const omniChip = container.querySelector(".pulex-omni-chip");
      assert.ok(omniChip && omniChip.textContent.includes("powershell"), "BottomHintsBar must surface Omni-Search chip");
      assert.ok(container.querySelector(".pulex-omni-chip-clear"), "Omni-Search chip must provide clear button");
      assert.ok(container.querySelector(".pulex-location-crumb"), "BottomHintsBar must render Location crumb (2.4.8)");
    });
  });

  await asyncTest("4.2 BackgroundJobStack actionable toasts (Undo/Retry/Open folder) NEVER auto-dismiss on timer (WCAG 2.2.3)", async () => {
    const jobSrc = readRel("src/components/BackgroundJobStack.tsx");
    assert.ok(jobSrc.includes("pulex-bg-job-stack") && jobSrc.includes("pulex-toast-actionable"));
    assert.ok(jobSrc.includes("toad:export_cancel") || jobSrc.includes("export_cancel"));
    assert.ok(jobSrc.includes("toad:reveal_in_folder") || jobSrc.includes("reveal_in_folder"));

    const { BackgroundJobStack, pushUndoToast } = require(path.resolve(
      WORKSPACE_ROOT,
      "src/components/BackgroundJobStack.tsx"
    ));
    assert.strictEqual(typeof pushUndoToast, "function", "BackgroundJobStack must export pushUndoToast");

    await withDomShim(async ({ container, render }) => {
      let undone = false;
      render(React.createElement(BackgroundJobStack, {}));
      React.act(() => {
        pushUndoToast({
          id: "test-undo-223",
          message: "Closed tab 'sysmon.evtx'",
          actionLabel: "Undo",
          onAction: () => {
            undone = true;
          },
        });
      });

      const toast = container.querySelector(".pulex-toast-actionable");
      assert.ok(toast, "Actionable Undo toast must render");
      // Wait 50ms and ensure no auto-dismiss timer removes actionable toast
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(container.querySelector(".pulex-toast-actionable"), "Actionable toast must NOT auto-dismiss (WCAG 2.2.3)");
      assert.strictEqual(undone, false);
    });
  });

  test("4.3 Grid error/empty/ingest/drag states & <1024px sidebar collapse contracts", () => {
    const appPaneSrc = readRel("src/components/AppPane.tsx");
    const gridPaneSrc = readRel("src/components/GridPane.tsx");
    const combined = appPaneSrc + "\n" + gridPaneSrc;

    assert.ok(
      combined.includes("pulex-grid-stale") && combined.includes("pulex-query-error-banner"),
      "GridPane/AppPane must render stale grid (0.78 opacity) under dismissible Query Error banner"
    );
    assert.ok(
      combined.includes("Retry query") && combined.includes("Edit filter") && combined.includes("Dismiss"),
      "Query Error banner must provide Retry query, Edit filter, and Dismiss controls"
    );
    assert.ok(
      combined.includes("pulex-filtered-empty") && combined.includes("Clear all filters & search"),
      "Filtered Empty (W2b) must expose Clear all filters & search"
    );
    assert.ok(
      combined.includes("toad:ingest_cancel") && combined.includes("Retry ingest") && combined.includes("Remove from project"),
      "Ingest error/loading (W2c) must wire toad:ingest_cancel, Retry ingest, and Remove from project"
    );
    assert.ok(
      combined.includes("Open sample dataset") && combined.includes("pulex-drag-overlay"),
      "Global Empty (W2a) & Drag-Over (W2d) overlays must be implemented"
    );
    assert.ok(
      /1024/.test(appPaneSrc) && appPaneSrc.includes('"None"'),
      "AppPane.tsx must auto-collapse Left Sidebar when opening EventDetailSidebar on < 1024px viewports"
    );
  });

  test("4.4 High-stakes confirmations (Level 3 DELETE + Level 2 Quit Guard) & persistent Ctrl+Z undo", () => {
    const dsSrc = readRel("src/components/DataSourceSidebar.tsx");
    assert.ok(dsSrc.includes("DELETE") && dsSrc.includes("pulex-confirm-danger-input"), "DataSourceSidebar must enforce Level 3 typed 'DELETE' gate");
    assert.ok(dsSrc.includes("TuiModalShell"), "DataSourceSidebar confirmations must use TuiModalShell");

    const appCmdsSrc = readRel("src/appCommands.ts");
    const appPaneSrc = readRel("src/components/AppPane.tsx");
    assert.ok(
      (appCmdsSrc.includes("dirty") || appPaneSrc.includes("dirtyTabs")) &&
        (appCmdsSrc.includes("quit") || appPaneSrc.includes("Quit Anyway") || appPaneSrc.includes("requestQuit")),
      "Quit Guard must check dirtyTabs > 0 before quitting"
    );

    const filterSrc = readRel("src/components/FilterEditor.tsx");
    assert.ok(filterSrc.includes("Undo") && (filterSrc.includes('key === "z"') || filterSrc.includes("undo")), "FilterEditor must support persistent Ctrl+Z / Undo clear");

    const regexSrc = readRel("src/components/RegexDialog.tsx");
    assert.ok(regexSrc.includes("Undo") || regexSrc.includes("undo"), "RegexDialog must support persistent Undo reset");
  });

  test("4.5 tabHistory.ts (max 15 via MAX_CLOSED_TAB_HISTORY) & Ctrl+Shift+T / Ctrl+Shift+D shortcuts", () => {
    const tabMgrSrc = readRel("src/tabManager.ts");
    const tabHistSrc = readRel("src/actions/tabHistory.ts");
    assert.ok(
      tabMgrSrc.includes("MAX_CLOSED_TAB_HISTORY = 15"),
      "src/tabManager.ts must define MAX_CLOSED_TAB_HISTORY = 15"
    );
    assert.ok(
      tabHistSrc.includes("MAX_CLOSED_TAB_HISTORY"),
      "src/actions/tabHistory.ts must import and enforce MAX_CLOSED_TAB_HISTORY"
    );

    const tabManager = require(path.resolve(WORKSPACE_ROOT, "src/tabManager.ts"));
    const tabHistory = require(path.resolve(WORKSPACE_ROOT, "src/actions/tabHistory.ts"));
    assert.strictEqual(tabManager.MAX_CLOSED_TAB_HISTORY, 15);
    assert.strictEqual(tabHistory.MAX_CLOSED_TAB_HISTORY, 15);

    tabHistory.clearClosedTabHistory();
    try {
      for (let i = 1; i <= 16; i++) {
        const entry = tabManager.createTabEntry({ tabId: `hist-${i}`, title: `tab-${i}.csv` });
        tabHistory.pushClosedTabSnapshot(entry);
      }
      const recent = tabHistory.getRecentlyClosedTabs();
      assert.strictEqual(recent.length, 15, "pushClosedTabSnapshot must cap recentlyClosedTabs at 15");
      assert.strictEqual(recent[0].tabId, "hist-16", "Most recently closed tab must be at index 0");
      assert.strictEqual(
        recent.some((s) => s.tabId === "hist-1"),
        false,
        "Oldest closed tab (hist-1) must be evicted when exceeding 15"
      );
    } finally {
      tabHistory.clearClosedTabHistory();
    }

    const appCmdsSrc = readRel("src/appCommands.ts");
    assert.ok(appCmdsSrc.includes("reopenLastClosedTab") || appCmdsSrc.includes("tabHistory"));
  });

  test("4.6 keyboardNav.ts enforces WCAG 2.1.4 Single-Key Shortcuts guard (bare keys gated, modifiers active)", () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));

    assert.strictEqual(typeof keyboardNav.isSingleKeyShortcutsEnabled, "function");
    assert.strictEqual(typeof keyboardNav.setSingleKeyShortcutsEnabled, "function");

    const prev = keyboardNav.isSingleKeyShortcutsEnabled();
    try {
      const stateRef = oneref.mkRef(new AppState({ initialized: true }));
      keyboardNav.setSingleKeyShortcutsEnabled(false);
      assert.strictEqual(keyboardNav.isSingleKeyShortcutsEnabled(), false);

      let prevented = false;
      const bareKey = {
        key: "?",
        code: "Slash",
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
        altKey: false,
        target: null,
        preventDefault() { prevented = true; },
        stopPropagation() {},
      };
      const handledBare = appCommands.handleGlobalKeyDown(bareKey, stateRef);
      assert.strictEqual(handledBare, false, "Bare single-key shortcut '?' must be suppressed when Single-key shortcuts is Off");
      assert.strictEqual(prevented, false);

      // Modifier shortcut Ctrl+T must remain active when Single-key shortcuts is Off
      let ctrlTPrevented = false;
      const ctrlT = {
        key: "t",
        code: "KeyT",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault() { ctrlTPrevented = true; },
        stopPropagation() {},
      };
      const handledCtrlT = appCommands.handleGlobalKeyDown(ctrlT, stateRef);
      assert.strictEqual(handledCtrlT, true, "Modifier shortcut Ctrl+T must remain active when Single-key shortcuts is Off");
      assert.strictEqual(ctrlTPrevented, true);
    } finally {
      keyboardNav.setSingleKeyShortcutsEnabled(prev);
    }
  });

  await asyncTest("4.6b keyboardNav.isModalDialogOpen detects .pulex-tui-modal-shell, [data-zone='modal'], and [aria-modal='true'] and suppresses single-key shortcuts", async () => {
    const keyboardNav = require(path.resolve(WORKSPACE_ROOT, "src/keyboardNav.ts"));
    const appCommands = require(path.resolve(WORKSPACE_ROOT, "src/appCommands.ts"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));

    assert.strictEqual(typeof keyboardNav.isModalDialogOpen, "function");

    const prevSingleKey = keyboardNav.isSingleKeyShortcutsEnabled();
    try {
      keyboardNav.setSingleKeyShortcutsEnabled(true);
      await withDomShim(async ({ doc, container }) => {
        const stateRef = oneref.mkRef(new AppState({ initialized: true }));
        assert.strictEqual(keyboardNav.isModalDialogOpen(), false, "Baseline without modal elements must return false");

        const selectorsToTest = [
          { tag: "div", attrs: { class: "pulex-tui-modal-shell" }, desc: ".pulex-tui-modal-shell" },
          { tag: "div", attrs: { "data-zone": "modal" }, desc: '[data-zone="modal"]' },
          { tag: "div", attrs: { role: "dialog", "aria-modal": "true" }, desc: '[aria-modal="true"]' },
        ];

        for (const spec of selectorsToTest) {
          const modalEl = doc.createElement(spec.tag);
          for (const [k, v] of Object.entries(spec.attrs)) {
            modalEl.setAttribute(k, v);
          }
          container.appendChild(modalEl);

          assert.strictEqual(
            keyboardNav.isModalDialogOpen(),
            true,
            `isModalDialogOpen() must return true when ${spec.desc} is present`
          );

          for (const keySpec of [
            { key: "?", code: "Slash", shiftKey: true },
            { key: "j", code: "KeyJ", shiftKey: false },
            { key: "1", code: "Digit1", shiftKey: false },
            { key: "/", code: "Slash", shiftKey: false },
          ]) {
            let prevented = false;
            const evt = {
              key: keySpec.key,
              code: keySpec.code,
              ctrlKey: false,
              metaKey: false,
              shiftKey: keySpec.shiftKey,
              altKey: false,
              target: container,
              preventDefault() { prevented = true; },
              stopPropagation() {},
            };
            const handled = appCommands.handleGlobalKeyDown(evt, stateRef);
            assert.strictEqual(
              handled,
              false,
              `Single-key shortcut '${keySpec.key}' must NOT fire behind ${spec.desc}`
            );
            assert.strictEqual(prevented, false);
          }

          container.removeChild(modalEl);
          assert.strictEqual(keyboardNav.isModalDialogOpen(), false, `isModalDialogOpen() must clear after removing ${spec.desc}`);
        }
      });
    } finally {
      keyboardNav.setSingleKeyShortcutsEnabled(prevSingleKey);
    }
  });

  test("4.7 Single-click Move up / Move down reorder controls (WCAG 2.5.7)", () => {
    assert.strictEqual(
      existsRel("src/components/DisplayOrderPanel.tsx"),
      false,
      "Deleted DisplayOrderPanel.tsx must not exist"
    );
    for (const rel of [
      "src/components/ColumnSelector.tsx",
      "src/components/ColumnList.tsx",
      "src/components/PivotOrderPanel.tsx",
      "src/components/SortOrderPanel.tsx",
    ]) {
      const src = readRel(rel);
      assert.ok(
        /Move up/i.test(src) && /Move down/i.test(src),
        `${rel} must provide accessible single-click Move up / Move down controls`
      );
    }
  });

  test("4.8 filterPresets.ts checkPresetSchemaCompatibility detects missing columns", () => {
    const {
      BUILTIN_DFIR_PRESETS,
      checkPresetSchemaCompatibility,
    } = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterPresets.ts"));

    assert.ok(Array.isArray(BUILTIN_DFIR_PRESETS) && BUILTIN_DFIR_PRESETS.length > 0);
    assert.strictEqual(typeof checkPresetSchemaCompatibility, "function");

    const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
    const partialSchema = new reltab.Schema(reltab.DuckDBDialect, ["Timestamp", "Message"], {
      Timestamp: { displayName: "Timestamp", columnType: strType },
      Message: { displayName: "Message", columnType: strType },
    });

    const compatRes = checkPresetSchemaCompatibility(
      { id: "p1", name: "Sysmon 4688", sql: '"EventID" = 4688 AND "Image" LIKE \'%cmd%\'', requiredColumns: ["EventID", "Image"] },
      partialSchema
    );
    assert.strictEqual(compatRes.compatible, false);
    assert.ok(compatRes.missingColumns.includes("EventID"));
    assert.ok(compatRes.missingColumns.includes("Image"));
  });

  test("4.9 extractionReplay.ts computeExtractionDependencies & pruneViewParamsForColumns handle downstream rules and RawSqlRelExp (sqlPredicate)", () => {
    const {
      computeExtractionDependencies,
      pruneViewParamsForColumns,
    } = require(path.resolve(WORKSPACE_ROOT, "src/actions/extractionReplay.ts"));
    const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

    assert.strictEqual(typeof computeExtractionDependencies, "function");
    assert.strictEqual(typeof pruneViewParamsForColumns, "function");

    const rules = [
      { id: "r1", sourceCol: "raw_msg", mode: "kv", params: {}, outputCols: ["payload_b64"], createdAt: 1 },
      { id: "r2", sourceCol: "payload_b64", mode: "regex", params: {}, outputCols: ["cmd_line"], createdAt: 2 },
    ];
    const depsFromSql = computeExtractionDependencies("r1", rules, {
      filterSql: '"payload_b64" IS NOT NULL',
      displayColumns: ["raw_msg", "payload_b64", "cmd_line"],
    });
    assert.ok(depsFromSql.dependentRuleIds.includes("r2"), "Must detect downstream rule r2 depending on r1 outputCols");
    assert.strictEqual(depsFromSql.affectsFilter, true, "Must detect active filterSql referencing removed output column");

    // RawSqlRelExp (sqlPredicate) AST node detection without top-level filterSql string
    const rawSqlFilter = new reltab.FilterExp("AND", [
      new reltab.RawSqlRelExp('"payload_b64" = \'abc\''),
      new reltab.RawSqlRelExp('"raw_msg" IS NOT NULL'),
    ]);
    const depsFromAst = computeExtractionDependencies("r1", rules, {
      filterExp: rawSqlFilter,
      vpivots: ["payload_b64"],
      sortKey: [["payload_b64", true], ["raw_msg", false]],
      displayColumns: ["raw_msg", "payload_b64", "cmd_line"],
    });
    assert.strictEqual(depsFromAst.affectsFilter, true, "Must detect RawSqlRelExp (sqlPredicate) dependency");
    assert.ok(depsFromAst.filterColumns.includes("payload_b64"), "filterColumns must include RawSqlRelExp column");
    assert.strictEqual(depsFromAst.affectsPivots, true);
    assert.strictEqual(depsFromAst.affectsSort, true);

    // pruneViewParamsForColumns must prune RawSqlRelExp referencing removed columns while preserving valid ones
    const vp = new ViewParams({
      displayColumns: ["raw_msg", "payload_b64", "cmd_line"],
      filterExp: rawSqlFilter,
      vpivots: ["payload_b64"],
      sortKey: [["payload_b64", true], ["raw_msg", false]],
    });
    const pruned = pruneViewParamsForColumns(
      vp,
      new Set(["raw_msg"]),
      new Set(["payload_b64", "cmd_line"])
    );
    assert.deepStrictEqual(pruned.displayColumns, ["raw_msg"], "pruneViewParamsForColumns must drop removed displayColumns");
    assert.deepStrictEqual(pruned.vpivots, [], "pruneViewParamsForColumns must drop removed vpivots");
    assert.deepStrictEqual(pruned.sortKey, [["raw_msg", false]], "pruneViewParamsForColumns must drop removed sortKey entries");
    assert.strictEqual(pruned.filterExp.opArgs.length, 1, "pruneViewParamsForColumns must prune RawSqlRelExp referencing removed column");
    assert.strictEqual(
      pruned.filterExp.opArgs[0].sqlPredicate,
      '"raw_msg" IS NOT NULL',
      "pruneViewParamsForColumns must keep RawSqlRelExp referencing surviving column"
    );
  });

  test("4.10 Rust backend exposes export_cancel, reveal_in_folder (canonicalize + explorer), ingest_pause/resume & export:* events", () => {
    const sysRs = readRel("src-tauri/src/commands/system.rs");
    const modRs = readRel("src-tauri/src/commands/mod.rs");
    const libRs = readRel("src-tauri/src/lib.rs");
    const stateRs = readRel("src-tauri/src/state.rs");
    const ingestCmdRs = readRel("src-tauri/src/commands/ingest.rs");

    assert.ok(stateRs.includes("active_export_tokens"), "state.rs must track active_export_tokens");
    assert.ok(sysRs.includes("export:started") && sysRs.includes("export:completed") && sysRs.includes("export:cancelled"));
    assert.ok(sysRs.includes("handle_export_cancel") && sysRs.includes("handle_reveal_in_folder"));
    assert.ok(sysRs.includes("canonicalize"), "reveal_in_folder must canonicalize path");
    assert.ok(sysRs.includes('"/select,"') && !sysRs.includes("cmd /C"), "reveal_in_folder must invoke explorer /select, directly without cmd /C");
    assert.ok(modRs.includes("export_cancel") && modRs.includes("reveal_in_folder"));
    assert.ok(modRs.includes("ingest_pause") && modRs.includes("ingest_resume") && ingestCmdRs.includes("pause"));
    assert.ok(libRs.includes("active_export_tokens"), "lib.rs must sweep active_export_tokens on exit");
  });

  test("4.11 Google-minimalist UI cleanup keeps essential controls and removes redundant chrome", () => {
    const footerSrc = readRel("src/components/Footer.tsx");
    assert.strictEqual(footerSrc.includes("footer-top-row"), false, "Footer.tsx must not render .footer-top-row");
    assert.strictEqual(footerSrc.includes("filter-size-toggle-btn"), false, "Footer.tsx must not render .filter-size-toggle-btn");

    const hintsSrc = readRel("src/components/BottomHintsBar.tsx");
    assert.strictEqual(hintsSrc.includes("double-chevron-left"), false, "BottomHintsBar.tsx must not render double-chevron-left");
    assert.strictEqual(hintsSrc.includes("double-chevron-right"), false, "BottomHintsBar.tsx must not render double-chevron-right");

    const filterSrc = readRel("src/components/FilterEditor.tsx");
    assert.strictEqual(filterSrc.includes("filter-selected-dock"), false, "FilterEditor.tsx must not render .filter-selected-dock");
    assert.ok(
      /viewMode\s*===\s*"raw"[\s\S]*?pulex-syntax-help-btn/.test(filterSrc),
      'FilterEditor.tsx must gate .pulex-syntax-help-btn on viewMode === "raw"'
    );

    const dsSrc = readRel("src/components/DataSourceSidebar.tsx");
    assert.strictEqual(
      dsSrc.includes("project-toolbar-danger-btn"),
      false,
      "DataSourceSidebar.tsx must remove permanent .project-toolbar-danger-btn"
    );
    assert.ok(dsSrc.includes('icon="more"'), "DataSourceSidebar.tsx header must use icon='more' overflow menu");

    const regexSrc = readRel("src/components/RegexDialog.tsx");
    assert.strictEqual(regexSrc.includes("Ready ("), false, "RegexDialog.tsx must not render 'Ready (' vanity status");

    const simpleParseSrc = readRel("src/components/parse/SimpleParsePanel.tsx");
    assert.strictEqual(
      />\s*All\s*<\/span>/.test(simpleParseSrc) && />\s*None\s*<\/span>/.test(simpleParseSrc),
      false,
      "SimpleParsePanel.tsx must not render redundant All/None button pair"
    );

    const nestedTblSrc = readRel("src/components/NestedFieldsTable.tsx");
    assert.strictEqual(
      nestedTblSrc.includes("btn-select-all") || nestedTblSrc.includes("btn-select-none"),
      false,
      "NestedFieldsTable.tsx must not render redundant #btn-select-all / #btn-select-none buttons"
    );
  });

  test("4.12 Empty-state CTAs enforce strict 3-row or 3-column alignment (never 2+1)", () => {
    const appPaneSrc = readRel("src/components/AppPane.tsx");
    assert.strictEqual(
      appPaneSrc.includes("pulex-empty-secondary-ctas"),
      false,
      "AppPane.tsx must not nest secondary CTAs inside .pulex-empty-secondary-ctas"
    );
    const ctasBlockMatch = appPaneSrc.match(/<div className="pulex-empty-ctas">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/);
    assert.ok(ctasBlockMatch, "AppPane.tsx must render .pulex-empty-ctas container");
    const ctasBlock = ctasBlockMatch[1];
    assert.ok(
      ctasBlock.includes('text="Add files"') &&
        ctasBlock.includes('text="Add folder"') &&
        ctasBlock.includes('text="Open sample dataset"'),
      "AppPane.tsx .pulex-empty-ctas must directly contain Add files, Add folder, and Open sample dataset buttons"
    );

    const tadLess = readRel("less/tadviewer.less");
    assert.strictEqual(
      tadLess.includes("pulex-empty-secondary-ctas"),
      false,
      "less/tadviewer.less must not define .pulex-empty-secondary-ctas"
    );
    assert.ok(
      /\.pulex-empty-ctas\s*\{[\s\S]*?flex-direction:\s*row;[\s\S]*?flex-wrap:\s*nowrap;/i.test(tadLess),
      "less/tadviewer.less must configure .pulex-empty-ctas with flex-direction: row and flex-wrap: nowrap"
    );
    assert.ok(
      /@container\s+pulex-empty-pane\s*\(max-width:\s*580px\)\s*\{[\s\S]*?\.pulex-empty-ctas\s*\{[\s\S]*?flex-direction:\s*column;/i.test(
        tadLess
      ),
      "less/tadviewer.less must switch .pulex-empty-ctas to flex-direction: column inside @container pulex-empty-pane"
    );
  });

  test("4.13 Per-event expand button uses Whisper soft-tonal pill, SVG chevron, ARIA semantics, and suppresses SlickGrid active box", () => {
    const colLayoutSrc = readRel("src/components/grid/useGridColumnLayout.ts");
    assert.ok(
      colLayoutSrc.includes('class="expand-header-icon"') &&
        colLayoutSrc.includes('class="expand-header-svg"'),
      "useGridColumnLayout.ts _expand header must render crisp inline SVG .expand-header-svg"
    );
    assert.strictEqual(
      colLayoutSrc.includes("color:#8a9ba8"),
      false,
      "useGridColumnLayout.ts _expand header must not hardcode inline #8a9ba8 color"
    );
    assert.ok(
      colLayoutSrc.includes('aria-label="${title}"') &&
        colLayoutSrc.includes('aria-expanded="${isExpanded ? "true" : "false"}"') &&
        colLayoutSrc.includes('class="btn-event-expand-pill"') &&
        colLayoutSrc.includes('class="btn-event-expand-chevron"'),
      "useGridColumnLayout.ts _expand formatter must render accessible button with .btn-event-expand-pill and SVG chevron"
    );

    const detailLess = readRel("less/eventDetailSidebar.less");
    assert.ok(
      detailLess.includes(".btn-event-expand-pill") &&
        /\.btn-event-expand-pill\s*\{[\s\S]*?width:\s*18px;[\s\S]*?height:\s*18px;/i.test(detailLess),
      "less/eventDetailSidebar.less must style 18x18 .btn-event-expand-pill"
    );
    assert.ok(
      detailLess.includes(".slick-cell.slick-cell-expand-col.active") &&
        detailLess.includes(":has(.btn-event-expand.active)"),
      "less/eventDetailSidebar.less must neutralize SlickGrid .active cell border and add 2px leading indicator"
    );
    assert.strictEqual(
      /\.btn-event-expand[\s\S]*?&\.active\s*\{[\s\S]*?box-shadow:\s*0\s+1px\s+3px/i.test(detailLess),
      false,
      "less/eventDetailSidebar.less .btn-event-expand.active must not render drop shadow"
    );
  });

  await asyncTest("4.14 BottomHintsBar aligns Filter left, all telemetry/pagination/crumb right, and uses compact pagination & page-size controls", async () => {
    const less = require("less");
    const reltab = require("reltab");
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
    const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
    const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

    await withDomShim(async ({ container, render }) => {
      const fe = new reltab.FilterExp("AND", [
        new reltab.BinRelExp("EQ", reltab.col("EventID"), reltab.constVal(4624)),
      ]);
      const vp = new ViewParams({
        displayColumns: ["EventID", "Message"],
        filterExp: fe,
        omniSearch: "lsass",
      });
      const vs = new ViewState({
        dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\dump.txt" }, path: ["."] },
        viewParams: vp,
        initialViewParams: vp,
        queryView: { rowCount: 13617, baseRowCount: 13617, filterRowCount: 13617 },
      });
      const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
      render(React.createElement(BottomHintsBar, { appState: oneref.mutableGet(stateRef), stateRef }));

      const bar = container.querySelector('.pulex-bottom-hints-bar, [data-zone="hints"]');
      assert.ok(bar, "BottomHintsBar must mount .pulex-bottom-hints-bar");

      const leftCluster = bar.querySelector(".pulex-hints-left");
      const rightCluster = bar.querySelector(".pulex-hints-right");
      assert.ok(leftCluster, "BottomHintsBar must render .pulex-hints-left");
      assert.ok(rightCluster, "BottomHintsBar must render .pulex-hints-right");
      assert.strictEqual(leftCluster.parentNode, bar, ".pulex-hints-left must be a direct child of .pulex-bottom-hints-bar");
      assert.strictEqual(rightCluster.parentNode, bar, ".pulex-hints-right must be a direct child of .pulex-bottom-hints-bar");

      // Left cluster owns only Filter + active Filter/Omni chips
      assert.ok(leftCluster.querySelector(".filter-toggle-btn"), ".pulex-hints-left must contain .filter-toggle-btn");
      assert.ok(leftCluster.querySelector(".pulex-filter-chip"), ".pulex-hints-left must contain .pulex-filter-chip");
      assert.ok(leftCluster.querySelector(".pulex-omni-chip"), ".pulex-hints-left must contain .pulex-omni-chip");
      for (const forbidden of [
        ".pulex-location-crumb",
        ".footer-row-count-block",
        ".footer-pagination-block",
        ".pulex-footer-pagesize-wrapper",
        ".pulex-palette-trigger",
      ]) {
        assert.strictEqual(
          leftCluster.querySelector(forbidden) === null,
          true,
          `.pulex-hints-left must NOT contain ${forbidden}`
        );
      }

      // Right cluster owns crumb, row count, pagination, page-size selector, and palette trigger
      for (const expected of [
        ".pulex-location-crumb",
        ".footer-row-count-block",
        ".footer-pagination-block",
        ".pulex-footer-pagesize-wrapper",
        ".pulex-palette-trigger",
      ]) {
        assert.ok(rightCluster.querySelector(expected), `.pulex-hints-right must contain ${expected}`);
      }

      // Compact pagination input width and compact /pg option labels
      const pageInput = rightCluster.querySelector("#pulex-hints-pager-input");
      assert.ok(pageInput, "Right cluster must render #pulex-hints-pager-input");
      assert.ok(
        String(pageInput.style?.width || "").includes("ch"),
        "Pager input must size width dynamically in ch units"
      );

      const pageSizeSelect = rightCluster.querySelector("#pulex-hints-pagesize-select");
      assert.ok(pageSizeSelect, "Right cluster must render #pulex-hints-pagesize-select");
      const optionTexts = Array.from(pageSizeSelect.querySelectorAll("option")).map((opt) =>
        opt.textContent.trim()
      );
      assert.ok(optionTexts.includes("500/pg"), "Page-size selector must use compact '500/pg' label");
      assert.ok(optionTexts.includes("1,000/pg"), "Page-size selector must use compact '1,000/pg' label");
    });

    const footerLess = readRel("less/footer.less");
    const compiled = (await less.render(footerLess)).css;
    assert.ok(
      /\.pulex-hints-right\s*\{[^}]*margin-left:\s*auto/i.test(compiled),
      "Compiled footer.less must align .pulex-hints-right to the right via margin-left: auto"
    );
    assert.ok(
      /\.pager-input::-webkit-inner-spin-button/i.test(compiled),
      "Compiled footer.less must suppress native number spin buttons on .pager-input"
    );
    assert.ok(
      /\.footer-pagesize-select\s*\{[^}]*appearance:\s*none/i.test(compiled) &&
        /@media\s*\(forced-colors:\s*active\)[\s\S]*?\.footer-pagesize-select[\s\S]*?appearance:\s*auto/i.test(compiled),
      "Compiled footer.less must style compact .footer-pagesize-select with appearance: none and forced-colors fallback"
    );
  });

  // =========================================================================
  // SECTION 5: Strict English-Only Public Language Policy
  // =========================================================================
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: English-Only Public Language Policy ---${RESET}`);

  test("5.1 Zero Vietnamese diacritics across all new & modified Design Audit files", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    const targets = [
      "tests/test_design_audit_fixes.js",
      "tests/run_all_tests.js",
      "less/tuiTokens.less",
      "less/tadviewer.less",
      "less/footer.less",
      "less/tabBar.less",
      "less/activityBar.less",
      "src/components/BottomHintsBar.tsx",
      "src/components/BackgroundJobStack.tsx",
      "src/components/TuiModalShell.tsx",
      "src/components/TuiContextMenuShell.tsx",
      "src/components/PanelSplitter.tsx",
      "src/components/CommandPalette.tsx",
      "src/utils/filterPresets.ts",
      "src/actions/tabHistory.ts",
      "src/actions/extractionReplay.ts",
    ];
    for (const rel of targets) {
      if (!existsRel(rel)) continue;
      const content = readRel(rel);
      assert.strictEqual(vnRegex.test(content), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Design Audit & WCAG 2.2 AAA Suite: ${GREEN}${passCount} Passed${RESET}, ${
      failCount === 0 ? GREEN : RED
    }${failCount} Failed${RESET}`
  );
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runDesignAuditFixesTests().catch((err) => {
    console.error("Fatal error in Design Audit suite:", err);
    process.exit(1);
  });
}

module.exports = { runDesignAuditFixesTests };
