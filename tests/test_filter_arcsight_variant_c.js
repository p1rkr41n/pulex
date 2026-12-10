/**
 * test_filter_arcsight_variant_c.js
 *
 * Regression & Acceptance Suite for Variant C (ArcSight ESM x Apple iOS HIG Compact):
 * 1. reltab.FilterExp("NOT", ...) SQL compilation (single, multi, nested AND -> NOT -> OR)
 * 2. formatArcSightSummary() formatting
 * 3. Single-click inline hybrid rows (plain-text leaf <-> unified .filter-vc-strip + Done/Escape)
 * 4. Collapsible groups ([-]/[+]) & collapsed count pill
 * 5. Boolean operator cycling (AND & -> OR || -> NOT !)
 * 6. Right-click / More context menu (Add NOT group, Switch operator, Duplicate, Delete)
 * 7. Summary tab (.filter-summary-pane) & LESS / English-only gates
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
      this.style = { setProperty: () => {}, removeProperty: () => {} };
      this.listeners = {};
      this.className = "";
      this.disabled = false;
      this.tabIndex = -1;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this._value = "";
      this._rect = { top: 10, left: 10, right: 120, bottom: 34, width: 110, height: 24 };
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
    get type() { return this.attributes.type || ""; }
    set type(v) { this.attributes.type = String(v); }
    get value() { return this._value !== undefined ? this._value : this.attributes.value ?? ""; }
    set value(v) { this._value = v == null ? "" : String(v); }
    get checked() { return Boolean(this._checked); }
    set checked(v) { this._checked = Boolean(v); }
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
      if (c.nodeType === 11) {
        for (const sub of c.children.slice()) this.appendChild(sub);
        return c;
      }
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      if (!ref) return this.appendChild(c);
      if (c.nodeType === 11) {
        for (const sub of c.children.slice()) this.insertBefore(sub, ref);
        return c;
      }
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
    attachEvent() {}
    detachEvent() {}
    dispatchEvent(ev) {
      if (!ev.target) ev.target = this;
      ev.currentTarget = this;
      if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
      if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
      for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev);
      if (this.parentNode && ev.bubbles !== false && !ev._stopped) {
        this.parentNode.dispatchEvent(ev);
      }
      return !ev.defaultPrevented;
    }
    focus() { if (docRef) docRef.activeElement = this; }
    blur() { if (docRef && docRef.activeElement === this) docRef.activeElement = docRef.body; }
    getBoundingClientRect() { return this._rect; }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
    get offsetParent() { return this.parentElement; }
    closest(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (parts.some((p) => this._matchesSimpleNode(cur, p))) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    _matchesSimpleNode(el, compound) {
      let rest = compound;
      const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
      if (tagMatch) {
        if (el.tagName !== tagMatch[0].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
      }
      while (rest.length > 0) {
        if (rest[0] === ".") {
          const m = rest.slice(1).match(/^[^.\[#:\s]+/);
          if (!m || !el.classList.contains(m[0])) return false;
          rest = rest.slice(1 + m[0].length);
        } else if (rest[0] === "#") {
          const m = rest.slice(1).match(/^[^.\[#:\s]+/);
          if (!m || (el.id !== m[0] && el.getAttribute("id") !== m[0])) return false;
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
      const matchesSingle = (el, compound) => {
        let rest = compound;
        const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
        if (tagMatch) {
          if (el.tagName !== tagMatch[0].toUpperCase()) return false;
          rest = rest.slice(tagMatch[0].length);
        }
        while (rest.length > 0) {
          if (rest[0] === ".") {
            const m = rest.slice(1).match(/^[^.\[#:\s]+/);
            if (!m || !el.classList.contains(m[0])) return false;
            rest = rest.slice(1 + m[0].length);
          } else if (rest[0] === "#") {
            const m = rest.slice(1).match(/^[^.\[#:\s]+/);
            if (!m || (el.id !== m[0] && el.getAttribute("id") !== m[0])) return false;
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
      const matches = (el, s) => {
        if (s.includes(" ")) {
          const segs = s.split(/\s+/).filter(Boolean);
          const leaf = segs[segs.length - 1];
          if (!matchesSingle(el, leaf)) return false;
          let cur = el.parentNode;
          let idx = segs.length - 2;
          while (cur && idx >= 0) {
            if (matchesSingle(cur, segs[idx])) idx--;
            cur = cur.parentNode;
          }
          return idx < 0;
        }
        return matchesSingle(el, s);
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
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    set textContent(v) { this._text = String(v); this.children = []; }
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
  doc.createElement = (tag) => { const n = new FakeNode(tag); n.ownerDocument = doc; return n; };
  doc.createElementNS = (_ns, tag) => { const n = new FakeNode(tag); n.ownerDocument = doc; return n; };
  doc.createTextNode = (txt) => ({
    nodeType: 3, nodeValue: String(txt),
    get textContent() { return this.nodeValue; },
    set textContent(v) { this.nodeValue = String(v); },
    ownerDocument: doc, parentNode: null,
  });
  doc.createComment = (txt) => ({ nodeType: 8, nodeValue: String(txt), ownerDocument: doc, parentNode: null });
  return doc;
}

async function withDomShim(fn) {
  const doc = createDomShim();
  const captureWinListeners = {};
  const winListeners = {};
  const prev = {};
  const keys = [
    "window", "document", "navigator", "HTMLElement", "HTMLInputElement",
    "HTMLTextAreaElement", "HTMLSelectElement", "HTMLButtonElement",
    "HTMLIFrameElement", "DocumentFragment", "SVGElement", "Element", "Node",
    "CustomEvent", "Event", "MouseEvent", "KeyboardEvent",
    "requestAnimationFrame", "cancelAnimationFrame", "addEventListener",
    "removeEventListener", "dispatchEvent", "getComputedStyle", "getSelection",
    "localStorage", "IS_REACT_ACT_ENVIRONMENT",
  ];
  for (const k of keys) prev[k] = Object.getOwnPropertyDescriptor(globalThis, k);

  const memStore = new Map();
  globalThis.document = doc;
  globalThis.window = globalThis;
  globalThis.navigator = { userAgent: "node", clipboard: { writeText: async () => {} } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  globalThis.getSelection = () => ({ rangeCount: 0, toString: () => "" });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => memStore.set(k, String(v)),
      removeItem: (k) => memStore.delete(k),
      clear: () => memStore.clear(),
    },
  });
  globalThis.HTMLElement = doc.body.constructor;
  globalThis.HTMLInputElement = doc.body.constructor;
  globalThis.HTMLTextAreaElement = doc.body.constructor;
  globalThis.HTMLSelectElement = doc.body.constructor;
  globalThis.HTMLButtonElement = doc.body.constructor;
  globalThis.HTMLIFrameElement = doc.body.constructor;
  globalThis.DocumentFragment = doc.body.constructor;
  globalThis.SVGElement = doc.body.constructor;
  globalThis.Element = doc.body.constructor;
  globalThis.Node = doc.body.constructor;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.CustomEvent = class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
  globalThis.Event = class Event { constructor(t, o = {}) { this.type = t; Object.assign(this, o); } };
  globalThis.MouseEvent = class MouseEvent extends globalThis.Event {};
  globalThis.KeyboardEvent = class KeyboardEvent extends globalThis.Event {};
  globalThis.addEventListener = (t, fn, opts) => {
    const capture = opts === true || Boolean(opts && opts.capture);
    const map = capture ? captureWinListeners : winListeners;
    if (!map[t]) map[t] = [];
    map[t].push(fn);
  };
  globalThis.removeEventListener = (t, fn, opts) => {
    const capture = opts === true || Boolean(opts && opts.capture);
    const map = capture ? captureWinListeners : winListeners;
    if (map[t]) map[t] = map[t].filter((f) => f !== fn);
  };
  globalThis.dispatchEvent = (ev) => {
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
    if (!ev.stopImmediatePropagation) {
      ev.stopImmediatePropagation = () => {
        ev._stopped = true;
        ev._immediateStopped = true;
      };
    }
    for (const fn of [...(captureWinListeners[ev.type] || [])]) {
      fn(ev);
      if (ev._immediateStopped) break;
    }
    if (!ev._stopped && !ev._immediateStopped) {
      for (const fn of [...(winListeners[ev.type] || [])]) {
        fn(ev);
        if (ev._immediateStopped) break;
      }
    }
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
        React.act(() => { root.render(el); });
      },
      click(el) {
        assert.ok(el, "Expected clickable element");
        React.act(() => {
          el.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: el });
        });
      },
      contextMenu(el, x = 40, y = 40) {
        assert.ok(el, "Expected right-clickable element");
        React.act(() => {
          el.dispatchEvent({ type: "contextmenu", clientX: x, clientY: y, bubbles: true, cancelable: true, target: el });
        });
      },
      keyDownWindow(key) {
        React.act(() => {
          globalThis.dispatchEvent({ type: "keydown", key, code: key, bubbles: true, cancelable: true });
        });
      },
      mouseDown(el, extra = {}) {
        assert.ok(el, "Expected element for mousedown");
        React.act(() => {
          el.dispatchEvent({
            type: "mousedown",
            button: 0,
            clientX: 40,
            clientY: 40,
            bubbles: true,
            cancelable: true,
            target: el,
            ...extra,
          });
        });
      },
      mouseMoveWindow(extra = {}) {
        React.act(() => {
          globalThis.dispatchEvent({
            type: "mousemove",
            clientX: 40,
            clientY: 40,
            bubbles: true,
            cancelable: true,
            ...extra,
          });
        });
      },
      mouseUpWindow(extra = {}) {
        React.act(() => {
          globalThis.dispatchEvent({
            type: "mouseup",
            button: 0,
            clientX: 40,
            clientY: 40,
            bubbles: true,
            cancelable: true,
            ...extra,
          });
        });
      },
      blurWindow() {
        React.act(() => {
          globalThis.dispatchEvent({ type: "blur", bubbles: false, cancelable: false });
        });
      },
    });
  } finally {
    try {
      if (root) React.act(() => { root.unmount(); });
    } catch {}
    for (const k of keys) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
  }
}

async function runTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}     PULEX ARCSIGHT ESM x iOS HIG VARIANT C FILTER SUITE              ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  const { formatArcSightSummary } = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterSummary.ts"));
  const {
    FilterEditor,
    computeFilterDropTargetIndex,
    moveNodeToDropSlot,
  } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"));
  const { SavedQuerySidebar } = require(path.resolve(WORKSPACE_ROOT, "src/components/SavedQuerySidebar.tsx"));
  const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
  const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
  const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

  const testSchema = new reltab.Schema(
    reltab.DuckDBDialect,
    ["DestinationPort", "ProcessName", "Host"],
    {
      DestinationPort: { displayName: "DestinationPort", columnType: "BIGINT" },
      ProcessName: { displayName: "ProcessName", columnType: "VARCHAR" },
      Host: { displayName: "Host", columnType: "VARCHAR" },
    }
  );

  console.log(`${BOLD}${YELLOW}--- SECTION 1: reltab NOT Operator & ArcSight Summary ---${RESET}`);

  test("1.1 reltab.FilterExp('NOT', ...) compiles single, multi, and nested boolean negation SQL", () => {
    const feSingle = reltab.not().eq(reltab.col("DestinationPort"), reltab.constVal(445));
    assert.strictEqual(
      feSingle.toSqlWhere(reltab.DuckDBDialect, testSchema),
      'NOT ("DestinationPort"=445)'
    );

    const feMulti = new reltab.FilterExp("NOT", [
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(445)),
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(139)),
    ]);
    assert.strictEqual(
      feMulti.toSqlWhere(reltab.DuckDBDialect, testSchema),
      'NOT ("DestinationPort"=445 AND "DestinationPort"=139)'
    );

    const nested = new reltab.FilterExp("AND", [
      new reltab.FilterExp("NOT", [new reltab.RawSqlRelExp('"Host" = \'dc01\'', "Exceptions", "p-exc")]),
      new reltab.FilterExp("OR", [
        new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(445)),
        new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(137)),
      ]),
    ]);
    assert.strictEqual(
      nested.toSqlWhere(reltab.DuckDBDialect, testSchema),
      '(NOT (("Host" = \'dc01\'))) AND ("DestinationPort"=445 OR "DestinationPort"=137)'
    );
  });

  test("1.2 formatArcSightSummary formats nested AND / NOT / OR / MatchesFilter cleanly", () => {
    assert.strictEqual(formatArcSightSummary(new reltab.FilterExp(), testSchema), "(no active conditions)");

    const fe = new reltab.FilterExp("AND", [
      new reltab.RawSqlRelExp('"Port" IN (445, 139)', "Network Events", "p-net"),
      new reltab.FilterExp("NOT", [new reltab.RawSqlRelExp('"Host" = \'dc01\'', "Exceptions", "p-exc")]),
      new reltab.FilterExp("OR", [
        new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(445)),
        new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(137)),
      ]),
    ]);
    const summary = formatArcSightSummary(fe, testSchema);
    assert.ok(summary.startsWith("event1: AND\n"));
    assert.ok(summary.includes('  MatchesFilter("Network Events")'));
    assert.ok(summary.includes("  NOT\n    MatchesFilter(\"Exceptions\")"));
    assert.ok(summary.includes("  OR\n    DestinationPort = 445\n    DestinationPort = 137"));
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: Variant C Single-Click Inline Hybrid & ArcSight Tree ---${RESET}`);

  await asyncTest("2.1 Variant C collapses unselected rows to plain text, single-click expands .filter-vc-strip, Done/Escape collapses", async () => {
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(445)),
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(137)),
    ]);
    const vp = new ViewParams({ displayColumns: ["DestinationPort", "ProcessName", "Host"], filterExp: initialFE });
    const vs = new ViewState({
      dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\logs.evtx" }, path: ["."] },
      baseSchema: testSchema,
      viewParams: vp,
      initialViewParams: vp,
    });
    const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));

    await withDomShim(async ({ container, render, click, keyDownWindow }) => {
      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema: testSchema,
          filterExp: initialFE,
          liveUpdate: false,
          onToggleLiveUpdate: () => {},
          onQueryChange: () => {},
          onCancel: () => {},
          onApply: () => {},
          onDone: () => {},
        })
      );

      const rows = () => container.querySelectorAll(".filter-editor-row");
      assert.strictEqual(rows().length, 2);
      assert.ok(rows()[0].classList.contains("is-inline-strip"), "First row is initially selected & inline strip");
      assert.ok(rows()[0].querySelector(".filter-vc-strip"), "First row renders .filter-vc-strip");
      assert.ok(rows()[1].classList.contains("is-plain-leaf"), "Second row renders as plain ArcSight leaf");
      assert.strictEqual(rows()[1].querySelector(".filter-vc-strip"), null, "Unselected row must NOT render heavy strip");
      assert.ok(rows()[1].textContent.includes("DestinationPort") && rows()[1].textContent.includes("137"));

      // Single-click row 2 -> collapses row 1, expands row 2
      click(rows()[1]);
      assert.ok(rows()[0].classList.contains("is-plain-leaf"), "Row 1 collapses to plain leaf");
      assert.ok(rows()[1].classList.contains("is-inline-strip"), "Row 2 expands to inline strip");

      // Click Done -> collapses row 2 back to plain leaf
      click(rows()[1].querySelector(".filter-vc-done-btn"));
      assert.ok(rows()[0].classList.contains("is-plain-leaf"));
      assert.ok(rows()[1].classList.contains("is-plain-leaf"));

      // Re-click row 1 and press Escape -> collapses row 1 without cancelling FilterEditor
      click(rows()[0]);
      assert.ok(rows()[0].classList.contains("is-inline-strip"));
      keyDownWindow("Escape");
      assert.ok(rows()[0].classList.contains("is-plain-leaf"));
    });
  });

  await asyncTest("2.2 Collapsible groups ([-]/[+]), AND->OR->NOT cycle, right-click menu & Summary tab", async () => {
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(445)),
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(137)),
    ]);
    const vp = new ViewParams({ displayColumns: ["DestinationPort", "ProcessName", "Host"], filterExp: initialFE });
    const vs = new ViewState({
      dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\logs.evtx" }, path: ["."] },
      baseSchema: testSchema,
      viewParams: vp,
      initialViewParams: vp,
    });
    const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
    const queries = [];

    await withDomShim(async ({ container, render, click, contextMenu }) => {
      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema: testSchema,
          filterExp: initialFE,
          liveUpdate: false,
          onToggleLiveUpdate: () => {},
          onQueryChange: (fe) => queries.push(fe.toSqlWhere(reltab.DuckDBDialect, testSchema)),
          onCancel: () => {},
          onApply: () => {},
          onDone: () => {},
        })
      );

      // Cycle AND -> OR -> NOT
      const opGlyph = () => container.querySelector(".filter-arc-op-glyph");
      assert.strictEqual(opGlyph().getAttribute("data-op"), "AND");
      click(opGlyph());
      assert.strictEqual(opGlyph().getAttribute("data-op"), "OR");
      assert.strictEqual(queries[queries.length - 1], '"DestinationPort"=445 OR "DestinationPort"=137');

      click(opGlyph());
      assert.strictEqual(opGlyph().getAttribute("data-op"), "NOT");
      assert.strictEqual(queries[queries.length - 1], 'NOT ("DestinationPort"=445 AND "DestinationPort"=137)');

      // Collapse & expand root group
      const collapseBtn = container.querySelector(".filter-editor-group-header .filter-arc-collapse-btn");
      click(collapseBtn);
      assert.strictEqual(container.querySelectorAll(".filter-editor-row").length, 0, "Collapsed group hides child rows");
      assert.strictEqual(container.querySelector(".filter-arc-collapsed-pill").textContent.trim(), "2");
      click(container.querySelector(".filter-editor-group-header .filter-arc-collapse-btn"));
      assert.strictEqual(container.querySelectorAll(".filter-editor-row").length, 2);

      // Right-click group header -> Add NOT (!) Group
      contextMenu(container.querySelector(".filter-editor-group-header"));
      const menu = container.querySelector(".pulex-filter-node-menu");
      assert.ok(menu, "Right-click must open TuiContextMenuShell");
      const addNotBtn = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((m) =>
        m.textContent.includes("Add NOT")
      );
      assert.ok(addNotBtn, "Context menu must include Add NOT (!) Group");
      click(addNotBtn);
      assert.ok(container.querySelector('.filter-editor-nested-group[data-group-op="NOT"]'), "Nested NOT group must be created");

      // Switch to Summary tab (.filter-btn-mode[2])
      const summaryBtn = container.querySelectorAll(".filter-btn-mode")[2];
      assert.ok(summaryBtn && summaryBtn.textContent.includes("Summary"));
      click(summaryBtn);
      const summaryPane = container.querySelector(".filter-summary-pane");
      assert.ok(summaryPane, "Summary tab must render .filter-summary-pane");
      assert.ok(summaryPane.textContent.includes("event1: NOT") && summaryPane.textContent.includes("DestinationPort = 445"));
    });
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: WebView2-Safe Drag & Drop ---${RESET}`);

  test("3.1 computeFilterDropTargetIndex & moveNodeToDropSlot handle same-group, cross-group, collapsed groups & self-drop protection", () => {
    const ruleA = { id: "rA", type: "rule", relExp: new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(1)) };
    const ruleB = { id: "rB", type: "rule", relExp: new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(2)) };
    const ruleC = { id: "rC", type: "rule", relExp: new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(3)) };
    const subLeaf = { id: "rSub", type: "rule", relExp: new reltab.BinRelExp("EQ", reltab.col("Host"), reltab.constVal("dc01")) };
    const subGroup = { id: "gSub", type: "group", op: "OR", collapsed: true, children: [subLeaf] };
    const root = { id: "gRoot", type: "group", op: "AND", children: [ruleA, ruleB, ruleC, subGroup] };

    // Moving rA below rB (raw slot 2 in [A, B, C, subGroup]) -> index 1 => [B, A, C, subGroup]
    assert.strictEqual(computeFilterDropTargetIndex(root, "rA", "gRoot", 2), 1);
    const movedDown1 = moveNodeToDropSlot(root, "rA", "gRoot", 2);
    assert.deepStrictEqual(movedDown1.children.map((c) => c.id), ["rB", "rA", "rC", "gSub"]);

    // Moving rA below rC (raw slot 3) -> index 2 => [B, C, A, subGroup]
    const movedDown2 = moveNodeToDropSlot(root, "rA", "gRoot", 3);
    assert.deepStrictEqual(movedDown2.children.map((c) => c.id), ["rB", "rC", "rA", "gSub"]);

    // No-op: dragging rA above rB (raw slot 1 -> adjusted 0 === current 0)
    assert.strictEqual(moveNodeToDropSlot(root, "rA", "gRoot", 1), root);

    // Moving rC upward above rA (raw slot 0) -> [C, A, B, subGroup]
    const movedUp = moveNodeToDropSlot(root, "rC", "gRoot", 0);
    assert.deepStrictEqual(movedUp.children.map((c) => c.id), ["rC", "rA", "rB", "gSub"]);

    // Cross-group move into collapsed gSub auto-expands gSub
    const movedIntoSub = moveNodeToDropSlot(root, "rA", "gSub", 1);
    const updatedSub = movedIntoSub.children.find((c) => c.id === "gSub");
    assert.strictEqual(updatedSub.collapsed, false, "Dropping into collapsed group must auto-expand it");
    assert.deepStrictEqual(updatedSub.children.map((c) => c.id), ["rSub", "rA"]);

    // Moving rSub out to gRoot top -> moves safely
    const movedOut = moveNodeToDropSlot(movedIntoSub, "rSub", "gRoot", 0);
    assert.strictEqual(movedOut.children[0].id, "rSub");

    // Self / descendant protection: gSub cannot drop into itself or its own descendant
    assert.strictEqual(moveNodeToDropSlot(root, "gSub", "gSub", 0), root);
    const deepChildGroup = { id: "gDeep", type: "group", op: "NOT", children: [] };
    const parentGroup = { id: "gParent", type: "group", op: "OR", children: [deepChildGroup] };
    const treeWithNested = { id: "gRoot2", type: "group", op: "AND", children: [parentGroup] };
    assert.strictEqual(moveNodeToDropSlot(treeWithNested, "gParent", "gDeep", 0), treeWithNested);
  });

  await asyncTest("3.2 <FilterEditor> reorders rows & groups via WebView2-safe mouse drag, rejects Escape/blur, and exposes zero draggable=true", async () => {
    const subFE = new reltab.FilterExp("OR", [
      new reltab.BinRelExp("EQ", reltab.col("Host"), reltab.constVal("dc01")),
    ]);
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(445)),
      new reltab.BinRelExp("EQ", reltab.col("DestinationPort"), reltab.constVal(137)),
      subFE,
    ]);
    const vp = new ViewParams({ displayColumns: ["DestinationPort", "ProcessName", "Host"], filterExp: initialFE });
    const vs = new ViewState({
      dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\logs.evtx" }, path: ["."] },
      baseSchema: testSchema,
      viewParams: vp,
      initialViewParams: vp,
    });
    const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
    const queries = [];
    let cancelCount = 0;

    await withDomShim(async ({ container, render, click, mouseDown, mouseMoveWindow, mouseUpWindow, blurWindow, keyDownWindow }) => {
      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema: testSchema,
          filterExp: initialFE,
          liveUpdate: false,
          onToggleLiveUpdate: () => {},
          onQueryChange: (fe) => queries.push(fe.toSqlWhere(reltab.DuckDBDialect, testSchema)),
          onCancel: () => { cancelCount++; },
          onApply: () => {},
          onDone: () => {},
        })
      );

      const pane = container.querySelector(".filter-editor-scroll-pane");
      assert.strictEqual(pane.querySelectorAll('[draggable="true"]').length, 0, "Tree pane must not set HTML5 draggable=true");
      assert.ok(pane.querySelectorAll(".filter-plain-drag-handle").length >= 2, "Plain leaf rows must expose visible drag grip handle");

      const syncRects = () => {
        pane._rect = { top: 40, left: 0, right: 600, bottom: 400, width: 600, height: 360 };
        const rootHdr = pane.querySelector(".filter-editor-root-group > .filter-editor-group-header");
        if (rootHdr) rootHdr._rect = { top: 50, left: 10, right: 590, bottom: 74, width: 580, height: 24 };
        const ruleEls = pane.querySelectorAll("[data-rule-id]");
        ruleEls.forEach((el, idx) => {
          const top = 80 + idx * 32;
          el._rect = { top, left: 24, right: 580, bottom: top + 24, width: 556, height: 24 };
        });
        const nestedGroup = pane.querySelector(".filter-editor-nested-group");
        if (nestedGroup) {
          const gTop = 144;
          nestedGroup._rect = { top: gTop, left: 24, right: 580, bottom: gTop + 60, width: 556, height: 60 };
          const hdr = nestedGroup.querySelector("[data-group-header-id]");
          if (hdr) hdr._rect = { top: gTop, left: 24, right: 580, bottom: gTop + 24, width: 556, height: 24 };
          const nestedRule = nestedGroup.querySelector("[data-rule-id]");
          if (nestedRule) nestedRule._rect = { top: gTop + 28, left: 40, right: 580, bottom: gTop + 52, width: 540, height: 24 };
        }
      };

      // Short click (< 5px movement) on plain row 2 expands it inline without dragging
      syncRects();
      const rows = () => pane.querySelectorAll(".filter-editor-row");
      assert.ok(rows()[1].classList.contains("is-plain-leaf"));
      mouseDown(rows()[1], { clientX: 50, clientY: 118 });
      mouseMoveWindow({ clientX: 51, clientY: 119 });
      mouseUpWindow({ clientX: 51, clientY: 119 });
      click(rows()[1]);
      assert.ok(rows()[1].classList.contains("is-inline-strip"), "Short click below threshold must still expand plain row");

      // Drag row 1 (445) via .filter-plain-drag-handle below row 2 (137)
      syncRects();
      const row1Handle = rows()[0].querySelector(".filter-plain-drag-handle");
      assert.ok(row1Handle, "Row 1 plain leaf must have .filter-plain-drag-handle");
      mouseDown(row1Handle, { clientX: 30, clientY: 88 });
      mouseMoveWindow({ clientX: 30, clientY: 132 }); // lower half of row 2 (top=112, bottom=136)

      assert.ok(pane.classList.contains("is-reordering"), "Scroll pane must mark .is-reordering during drag");
      assert.ok(rows()[0].classList.contains("is-dragging"), "Source row must mark .is-dragging");
      assert.ok(rows()[1].classList.contains("drop-target-below"), "Target row must show .drop-target-below");
      const ghost = container.querySelector(".filter-drag-ghost");
      assert.ok(ghost && ghost.textContent.includes("DestinationPort = 445"), "Floating drag ghost must display condition summary");

      mouseUpWindow({ clientX: 30, clientY: 132 });
      assert.strictEqual(container.querySelector(".filter-drag-ghost"), null, "Drag ghost must clear on drop");
      assert.strictEqual(pane.classList.contains("is-reordering"), false);
      assert.strictEqual(
        queries[queries.length - 1],
        '"DestinationPort"=137 AND "DestinationPort"=445 AND ("Host"=\'dc01\')'
      );

      // Drag row 1 (now 137, inline strip) via its drag handle onto nested OR group header
      syncRects();
      const nestedHdr = pane.querySelector(".filter-editor-nested-group [data-group-header-id]");
      const hdrRect = nestedHdr.getBoundingClientRect();
      const stripHandle = rows()[0].querySelector(".filter-drag-handle");
      assert.ok(stripHandle, "Inline strip row must have .filter-drag-handle");
      mouseDown(stripHandle, { clientX: 30, clientY: 88 });
      mouseMoveWindow({ clientX: 60, clientY: hdrRect.top + hdrRect.height * 0.75 });
      assert.ok(
        pane.querySelector(".filter-editor-nested-group").classList.contains("group-drag-over"),
        "Hovering nested group header must highlight .group-drag-over"
      );
      mouseUpWindow({ clientX: 60, clientY: hdrRect.top + hdrRect.height * 0.75 });
      assert.ok(
        queries[queries.length - 1].includes('("Host"=\'dc01\' OR "DestinationPort"=137)'),
        `Dropped rule must move into nested OR group, got: ${queries[queries.length - 1]}`
      );

      // Drag nested group via .filter-group-drag-handle above remaining root rule (445)
      syncRects();
      const groupHandle = pane.querySelector(".filter-group-drag-handle");
      assert.ok(groupHandle, "Nested group must have .filter-group-drag-handle");
      mouseDown(groupHandle, { clientX: 35, clientY: 150 });
      mouseMoveWindow({ clientX: 35, clientY: 84 }); // top half of first root rule (top=80)
      assert.ok(pane.querySelector(".filter-editor-nested-group").classList.contains("is-dragging"));
      mouseUpWindow({ clientX: 35, clientY: 84 });
      assert.strictEqual(
        queries[queries.length - 1],
        '("Host"=\'dc01\' OR "DestinationPort"=137) AND "DestinationPort"=445'
      );

      // Escape mid-drag (dragging plain-leaf row body directly) cancels without modifying filter tree or closing FilterEditor
      syncRects();
      const beforeEscSql = queries[queries.length - 1];
      const countBeforeEsc = queries.length;
      const plainRowForEsc = pane.querySelector(".filter-editor-row.is-plain-leaf");
      assert.ok(plainRowForEsc, "Expected plain leaf row for Escape drag test");
      mouseDown(plainRowForEsc, { clientX: 60, clientY: 120 });
      mouseMoveWindow({ clientX: 60, clientY: 165 });
      assert.ok(container.querySelector(".filter-drag-ghost"));
      keyDownWindow("Escape");
      assert.strictEqual(container.querySelector(".filter-drag-ghost"), null, "Escape must clear drag ghost");
      assert.strictEqual(pane.querySelectorAll(".is-dragging").length, 0, "Escape must clear .is-dragging");
      assert.strictEqual(cancelCount, 0, "Escape mid-drag must not cancel FilterEditor");
      mouseUpWindow({ clientX: 60, clientY: 165 });
      assert.strictEqual(queries.length, countBeforeEsc);
      assert.strictEqual(beforeEscSql, '("Host"=\'dc01\' OR "DestinationPort"=137) AND "DestinationPort"=445');

      // Window blur mid-drag clears drag state
      mouseDown(plainRowForEsc, { clientX: 60, clientY: 120 });
      mouseMoveWindow({ clientX: 60, clientY: 155 });
      assert.ok(container.querySelector(".filter-drag-ghost"));
      blurWindow();
      assert.strictEqual(container.querySelector(".filter-drag-ghost"), null);
      assert.strictEqual(pane.querySelectorAll(".is-dragging").length, 0);
    });
  });

  await asyncTest("3.3 <SavedQuerySidebar> drags block into <FilterEditor> Tree & Raw SQL panes via WebView2-safe pointer events", async () => {
    const initialFE = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("Host"), reltab.constVal("srv1")),
    ]);
    const vp = new ViewParams({ displayColumns: ["DestinationPort", "ProcessName", "Host"], filterExp: initialFE });
    const vs = new ViewState({
      dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\logs.evtx" }, path: ["."] },
      baseSchema: testSchema,
      viewParams: vp,
      initialViewParams: vp,
    });
    const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
    const queries = [];

    await withDomShim(async ({ container, render, click, mouseDown, mouseMoveWindow, mouseUpWindow }) => {
      render(
        React.createElement(
          "div",
          null,
          React.createElement(SavedQuerySidebar, {
            expanded: true,
            schema: testSchema,
            filterOpen: true,
            hasDataset: true,
            onInsertBlock: () => {},
          }),
          React.createElement(FilterEditor, {
            appState: oneref.mutableGet(stateRef),
            stateRef,
            schema: testSchema,
            filterExp: initialFE,
            liveUpdate: false,
            onToggleLiveUpdate: () => {},
            onQueryChange: (fe) => queries.push(fe.toSqlWhere(reltab.DuckDBDialect, testSchema)),
            onCancel: () => {},
            onApply: () => {},
            onDone: () => {},
          })
        )
      );

      const cards = container.querySelectorAll(".pulex-sq-card");
      assert.ok(cards.length > 0);
      assert.strictEqual(cards[0].hasAttribute("draggable"), false, "SavedQuerySidebar cards must not use HTML5 draggable=true");

      const pane = container.querySelector(".filter-editor-scroll-pane");
      pane._rect = { top: 300, left: 260, right: 900, bottom: 520, width: 640, height: 220 };

      // Pointer drag first Saved Query card into Tree scroll pane
      mouseDown(cards[0], { clientX: 80, clientY: 120 });
      mouseMoveWindow({ clientX: 400, clientY: 410 });
      assert.ok(container.querySelector(".pulex-sq-drag-ghost"), "SavedQuerySidebar must show floating block ghost while dragging");
      assert.ok(pane.classList.contains("is-query-block-drag-over"), "Tree pane must highlight on pointer hover");
      mouseUpWindow({ clientX: 400, clientY: 410 });

      assert.strictEqual(container.querySelector(".pulex-sq-drag-ghost"), null);
      assert.ok(container.querySelector(".filter-editor-row--query-block"), "Dropped block must render in FilterEditor tree");
      assert.ok(queries[queries.length - 1].includes('"EventID" IN (1, 4688)'), "Tree SQL must include dropped block predicate");

      // Switch to Raw SQL mode and pointer-drag another Saved Query card
      click(container.querySelectorAll(".filter-btn-mode")[1]);
      const rawPane = container.querySelector(".filter-raw-sql-pane");
      assert.ok(rawPane);
      rawPane._rect = { top: 300, left: 260, right: 900, bottom: 520, width: 640, height: 220 };

      mouseDown(cards[1], { clientX: 80, clientY: 180 });
      mouseMoveWindow({ clientX: 420, clientY: 400 });
      assert.ok(rawPane.classList.contains("is-query-block-drag-over"), "Raw SQL pane must highlight on pointer hover");
      mouseUpWindow({ clientX: 420, clientY: 400 });

      const textarea = container.querySelector(".filter-raw-sql-textarea");
      assert.ok(textarea.value.includes('"EventID" IN (4624, 4625)'), "Raw SQL pane must append dropped block predicate");
    });
  });

  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: LESS Compilation & English-Only Hygiene ---${RESET}`);

  await asyncTest("4.1 filterEditor.less & savedQuerySidebar.less compile cleanly with drag classes and zero Vietnamese diacritics", async () => {
    const filterLess = readRel("less/filterEditor.less");
    const compiled = (await less.render(filterLess)).css;
    assert.ok(compiled.includes(".filter-vc-strip"));
    assert.ok(compiled.includes(".filter-arc-op-glyph"));
    assert.ok(compiled.includes(".filter-summary-pane"));
    assert.ok(compiled.includes(".filter-drag-ghost"));
    assert.ok(compiled.includes(".filter-plain-drag-handle"));

    const sqLess = readRel("less/savedQuerySidebar.less");
    const compiledSq = (await less.render(sqLess)).css;
    assert.ok(compiledSq.includes(".pulex-sq-drag-ghost"));

    const vnRegex = /[\u00C0-\u024F\u1E00-\u1EFF]/;
    for (const rel of [
      "packages/reltab/src/FilterExp.ts",
      "src/utils/filterSummary.ts",
      "src/utils/filterPresets.ts",
      "src/components/FilterEditorRow.tsx",
      "src/components/FilterEditor.tsx",
      "src/components/SavedQuerySidebar.tsx",
      "less/filterEditor.less",
      "less/savedQuerySidebar.less",
      "tests/test_filter_arcsight_variant_c.js",
    ]) {
      assert.strictEqual(vnRegex.test(readRel(rel)), false, `${rel} must remain strictly English-only`);
    }
  });

  console.log(`\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
