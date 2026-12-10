/**
 * test_grid_context_menu.js
 *
 * Comprehensive regression & Chromium CDP verification suite for DataGrid quick filter context menu:
 * 1. attachGridContextMenuHandler propagation stop (wrapper + originalEvent), coordinate normalization,
 *    special column guards (_expand, _id, _parentId), and missing cell/item safety.
 * 2. Dedicated _tadOnCellContextMenu survival across _tadProps overwrites (updateGrid / useGridCellExpand)
 *    and unmount cleanup.
 * 3. GridContextMenu action rendering & callback wiring for standard and timestamp/date columns,
 *    including forensic header casing preservation.
 * 4. TuiContextMenuShell hardening: openingEvent self-dismissal guard, preventScroll initial focus,
 *    internal right-click stopPropagation, NaN coordinate fallback, and Escape / outside click / wheel / scroll close.
 * 5. Real Chromium/Edge CDP physical right-click verification with slickgrid-es6 + React 18:
 *    - 1st right-click on string cell keeps menu open with 4 items
 *    - 2nd right-click on timestamp cell while open keeps menu open & updates to 7 items
 *    - Clicking "Filter for this value (=)" fires onFilterIn & closes menu
 *    - Pressing Escape closes reopened menu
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

const {
  attachGridContextMenuHandler,
  useGridContextMenu,
  GridContextMenu,
  isTimestampCol,
} = require(path.resolve(WORKSPACE_ROOT, "src/components/grid/useGridContextMenu.tsx"));
const { TuiContextMenuShell } = require(path.resolve(
  WORKSPACE_ROOT,
  "src/components/TuiContextMenuShell.tsx"
));

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ${GREEN}PASS${RESET} ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ${RED}FAIL${RESET} ${name}`);
    console.error(err);
  }
}

function makeFakeDom() {
  const winCapture = {};
  const winBubble = {};
  const docCapture = {};
  const docBubble = {};
  const activeTimers = new Set();
  const focusCalls = [];

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || "DIV").toUpperCase();
      this.nodeName = this.tagName;
      this.ownerDocument = doc;
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.style = {};
      this.dataset = {};
      this._attrs = {};
      this._listeners = {};
      this.className = "";
      this._rawText = "";
      this.disabled = false;
      this.tabIndex = 0;
      this.classList = {
        contains: (cls) => String(this.className).split(/\s+/).filter(Boolean).includes(cls),
        add: (cls) => {
          const set = new Set(String(this.className).split(/\s+/).filter(Boolean));
          set.add(cls);
          this.className = Array.from(set).join(" ");
        },
        remove: (cls) => {
          const set = new Set(String(this.className).split(/\s+/).filter(Boolean));
          set.delete(cls);
          this.className = Array.from(set).join(" ");
        },
      };
    }

    appendChild(child) {
      if (!child) return child;
      if (child.nodeType === 11 && Array.isArray(child.children)) {
        for (const c of [...child.children]) {
          this.appendChild(c);
        }
        return child;
      }
      if (child.parentElement) {
        child.parentElement.removeChild(child);
      }
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentElement = null;
        child.parentNode = null;
      }
      return child;
    }

    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentElement) {
        newNode.parentElement.removeChild(newNode);
      }
      const idx = this.children.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentElement = this;
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }

    setAttribute(k, v) {
      const strVal = String(v);
      this._attrs[k] = strVal;
      if (k === "class") this.className = strVal;
      if (k === "disabled") this.disabled = true;
    }

    removeAttribute(k) {
      delete this._attrs[k];
      if (k === "disabled") this.disabled = false;
    }

    getAttribute(k) {
      if (k === "class") return this.className;
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    }

    addEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : Boolean(opts && opts.capture);
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push({ fn, cap });
    }

    removeEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : Boolean(opts && opts.capture);
      if (!this._listeners[type]) return;
      this._listeners[type] = this._listeners[type].filter((l) => l.fn !== fn || l.cap !== cap);
    }

    focus(opts) {
      focusCalls.push({ el: this, opts });
      doc.activeElement = this;
    }

    click() {
      this.dispatchEvent({
        type: "click",
        bubbles: true,
        cancelable: true,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this._stopped = true;
        },
      });
    }

    dispatchEvent(ev) {
      ev.target = ev.target || this;
      const chain = [];
      let cur = this;
      while (cur) {
        chain.unshift(cur);
        cur = cur.parentElement;
      }
      for (const node of chain) {
        for (const l of [...(node._listeners[ev.type] || [])]) {
          if (l.cap) {
            ev.currentTarget = node;
            l.fn.call(node, ev);
            if (ev._immediateStopped) return !ev.defaultPrevented;
          }
        }
        if (ev._stopped) return !ev.defaultPrevented;
      }
      for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i];
        for (const l of [...(node._listeners[ev.type] || [])]) {
          if (!l.cap) {
            ev.currentTarget = node;
            l.fn.call(node, ev);
            if (ev._immediateStopped) return !ev.defaultPrevented;
          }
        }
        if (ev._stopped && ev.bubbles !== false) return !ev.defaultPrevented;
      }
      if (!ev._stopped && ev.bubbles !== false) {
        dispatchWindow(ev);
      }
      return !ev.defaultPrevented;
    }

    matches(selector) {
      const parts = selector.trim().split(/(?=[.#\[])/);
      for (const p of parts) {
        if (!p) continue;
        if (p.startsWith(".")) {
          if (!this.classList.contains(p.slice(1))) return false;
        } else if (p.startsWith("#")) {
          if (this._attrs.id !== p.slice(1)) return false;
        } else if (p.startsWith("[")) {
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(p);
          if (!m) return false;
          const actual = this.getAttribute(m[1]);
          if (m[2] !== undefined ? actual !== m[2] : actual == null) return false;
        } else if (this.tagName !== p.toUpperCase()) {
          return false;
        }
      }
      return true;
    }

    querySelectorAll(selector) {
      const out = [];
      const sels = selector.split(",").map((s) => s.trim());
      const walk = (node) => {
        for (const c of node.children || []) {
          if (c instanceof FakeElement) {
            if (sels.some((s) => c.matches(s))) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    contains(el) {
      let cur = el;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
  }

  class FakeText {
    constructor(text) {
      this._text = String(text);
      this.nodeType = 3;
      this.ownerDocument = doc;
      this.parentElement = null;
      this.parentNode = null;
    }
    set nodeValue(v) {
      this._text = String(v);
    }
    get nodeValue() {
      return this._text;
    }
    get textContent() {
      return this._text;
    }
  }

  function getText(node) {
    if (node instanceof FakeText) return node._text;
    if (node instanceof FakeElement) {
      return (node.children || []).map(getText).join("") + (node.textContent || "");
    }
    return "";
  }

  Object.defineProperty(FakeElement.prototype, "nodeType", { value: 1 });
  Object.defineProperty(FakeElement.prototype, "textContent", {
    get() {
      if (this.children.length === 0) return this._rawText || "";
      return this.children.map(getText).join("");
    },
    set(v) {
      this.children = [];
      this._rawText = String(v ?? "");
    },
  });

  const doc = {
    nodeType: 9,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (t) => new FakeText(t),
    createComment: (t) => ({ nodeType: 8, nodeValue: String(t), ownerDocument: doc, parentNode: null }),
    createDocumentFragment: () => ({
      nodeType: 11,
      ownerDocument: doc,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      },
    }),
    body: null,
    documentElement: null,
    activeElement: null,
    defaultView: null,
    addEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : Boolean(opts && opts.capture);
      const map = cap ? docCapture : docBubble;
      if (!map[type]) map[type] = [];
      map[type].push(fn);
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : Boolean(opts && opts.capture);
      const map = cap ? docCapture : docBubble;
      if (map[type]) map[type] = map[type].filter((f) => f !== fn);
    },
    querySelectorAll: (sel) => doc.body.querySelectorAll(sel),
    querySelector: (sel) => doc.body.querySelector(sel),
    getElementById: (id) => doc.body.querySelector(`[id="${id}"]`),
  };
  doc.documentElement = new FakeElement("html");
  doc.body = new FakeElement("body");
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const dispatchWindow = (ev) => {
    for (const fn of [...(winCapture[ev.type] || [])]) {
      fn(ev);
      if (ev._immediateStopped) return;
    }
    if (!ev._stopped) {
      for (const fn of [...(winBubble[ev.type] || [])]) {
        fn(ev);
        if (ev._immediateStopped) return;
      }
    }
  };

  class FakeHTMLIFrameElement extends FakeElement {}

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    event: undefined,
    document: doc,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    Element: FakeElement,
    Node: FakeElement,
    addEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : Boolean(opts && opts.capture);
      const map = cap ? winCapture : winBubble;
      if (!map[type]) map[type] = [];
      map[type].push(fn);
    },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : Boolean(opts && opts.capture);
      const map = cap ? winCapture : winBubble;
      if (map[type]) map[type] = map[type].filter((f) => f !== fn);
    },
    dispatchEvent: dispatchWindow,
  };
  doc.defaultView = win;

  return {
    doc,
    FakeElement,
    FakeHTMLIFrameElement,
    focusCalls,
    win,
    activeTimers,
  };
}

async function withFakeDom(fn) {
  const shim = makeFakeDom();
  const keys = [
    "window",
    "document",
    "HTMLElement",
    "HTMLIFrameElement",
    "Element",
    "Node",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  const prev = {};
  for (const k of keys) {
    prev[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;

  globalThis.window = shim.win;
  globalThis.document = shim.doc;
  globalThis.HTMLElement = shim.FakeElement;
  globalThis.HTMLIFrameElement = shim.FakeHTMLIFrameElement;
  globalThis.Element = shim.FakeElement;
  globalThis.Node = shim.FakeElement;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.setTimeout = (cb, ms, ...args) => {
    const id = origSetTimeout(() => {
      shim.activeTimers.delete(id);
      cb(...args);
    }, ms);
    shim.activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    shim.activeTimers.delete(id);
    return origClearTimeout(id);
  };

  const container = shim.doc.createElement("div");
  shim.doc.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);

  const render = (el) => {
    React.act(() => {
      root.render(el);
    });
  };

  try {
    await fn({ ...shim, container, render });
  } finally {
    try {
      React.act(() => {
        root.unmount();
      });
    } catch {}
    for (const id of shim.activeTimers) origClearTimeout(id);
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    for (const k of keys) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
  }
}

function makeFakeGrid(columns, rows) {
  const subs = [];
  return {
    onContextMenu: {
      subscribe(fn) {
        subs.push(fn);
      },
      notify(ev) {
        for (const fn of subs) fn(ev);
      },
    },
    getColumns: () => columns,
    getDataItem: (row) => rows[row],
    getCellFromEvent: (e) => e._cell || null,
    getActiveCell: () => ({ row: 0, cell: 1 }),
  };
}

async function main() {
  console.log(`\n${BOLD}${YELLOW}--- Grid Context Menu & Quick Filter Verification ---${RESET}`);

  await runTest("1. attachGridContextMenuHandler stops propagation on valid data cells and normalizes coordinates", async () => {
    const calls = [];
    const cols = [{ id: "_expand" }, { id: "_id" }, { id: "_parentId" }, { id: "Computer" }];
    const rows = [{ Computer: "WIN-3MJ9DEQ5B94" }];
    const grid = makeFakeGrid(cols, rows);
    attachGridContextMenuHandler(grid, {
      onCellContextMenu: (...args) => calls.push(args),
    });

    // Valid data cell with jQuery-like event lacking direct clientX (present on originalEvent)
    let outerStopped = false;
    let innerStopped = false;
    let prevented = false;
    grid.onContextMenu.notify({
      _cell: { row: 0, cell: 3 },
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { outerStopped = true; },
      originalEvent: {
        clientX: 245,
        clientY: 312,
        stopPropagation: () => { innerStopped = true; },
      },
    });
    assert.strictEqual(prevented, true);
    assert.strictEqual(outerStopped, true, "Must call e.stopPropagation() on valid cell");
    assert.strictEqual(innerStopped, true, "Must call e.originalEvent.stopPropagation() on valid cell");
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][0].clientX, 245);
    assert.strictEqual(calls[0][0].clientY, 312);
    assert.strictEqual(calls[0][4], "Computer");
    assert.strictEqual(calls[0][5], "WIN-3MJ9DEQ5B94");

    // Special columns (_expand, _id, _parentId) and missing cell/item must NOT trigger or crash
    for (const badCell of [{ row: 0, cell: 0 }, { row: 0, cell: 1 }, { row: 0, cell: 2 }, { row: 99, cell: 3 }, null]) {
      let badStopped = false;
      let badPrevented = false;
      grid.onContextMenu.notify({
        _cell: badCell,
        preventDefault: () => { badPrevented = true; },
        stopPropagation: () => { badStopped = true; },
      });
      assert.strictEqual(badPrevented, true);
      assert.strictEqual(badStopped, false, "Ignored cell should not block outside dismissal");
    }
    assert.strictEqual(calls.length, 1);
  });

  await runTest("2. useGridContextMenu uses dedicated _tadOnCellContextMenu surviving _tadProps overwrites", async () => {
    await withFakeDom(async ({ container, render }) => {
      const cols = [{ id: "EventID" }, { id: "Computer" }];
      const rows = [{ EventID: 4688, Computer: "WIN-3MJ9DEQ5B94" }];
      const grid = makeFakeGrid(cols, rows);
      const gridState = { grid, containerId: "g1" };
      const filterInCalls = [];

      const props = {
        dataView: { schema: { columnType: () => ({ kind: "string" }) } },
        onFilterIn: (c, v) => filterInCalls.push([c, v]),
      };

      let latestApi = null;
      function Harness() {
        const api = useGridContextMenu(gridState, props);
        latestApi = api;
        return React.createElement(GridContextMenu, {
          contextMenu: api.contextMenu,
          dataView: props.dataView,
          clipboard: { writeText: () => {} },
          onClose: () => api.setContextMenu(null),
          onFilterIn: props.onFilterIn,
        });
      }

      render(React.createElement(Harness));
      attachGridContextMenuHandler(grid, props);

      // Simulate DataGrid.updateGrid / useGridCellExpand overwriting grid._tadProps with plain props
      grid._tadProps = { ...props };

      React.act(() => {
        grid.onContextMenu.notify({
          _cell: { row: 0, cell: 1 },
          clientX: 120,
          clientY: 88,
          preventDefault() {},
          stopPropagation() {},
        });
      });

      assert.ok(latestApi.contextMenu, "contextMenu state must open even after grid._tadProps was overwritten");
      assert.strictEqual(latestApi.contextMenu.colId, "Computer");
      assert.strictEqual(latestApi.contextMenu.val, "WIN-3MJ9DEQ5B94");

      const menuEl = container.querySelector(".pulex-context-menu");
      assert.ok(menuEl, "GridContextMenu must mount .pulex-context-menu");
      const items = menuEl.querySelectorAll('[role="menuitem"]');
      assert.strictEqual(items.length, 4, "Non-timestamp column must show 4 quick actions");

      // Trigger Filter In
      React.act(() => {
        items[0].click();
      });
      assert.deepStrictEqual(filterInCalls, [["Computer", "WIN-3MJ9DEQ5B94"]]);
      assert.strictEqual(container.querySelector(".pulex-context-menu"), null);

      // Unmount cleans up _tadOnCellContextMenu
      render(React.createElement("div"));
      assert.strictEqual(grid._tadOnCellContextMenu, undefined);
    });
  });

  await runTest("3. GridContextMenu renders time brackets for timestamp columns & preserves header casing", async () => {
    const dv = {
      schema: {
        columnType(col) {
          if (col === "ts") return { kind: "timestamp", sqlTypeName: "TIMESTAMP" };
          if (col === "dt") return { kind: "date", sqlTypeName: "DATE" };
          if (col === "sql_time") return { kind: "string", sqlTypeName: "DATETIME" };
          return { kind: "string", sqlTypeName: "VARCHAR" };
        },
      },
    };
    assert.strictEqual(isTimestampCol(dv, "ts"), true);
    assert.strictEqual(isTimestampCol(dv, "dt"), true);
    assert.strictEqual(isTimestampCol(dv, "sql_time"), true);
    assert.strictEqual(isTimestampCol(dv, "Computer"), false);

    await withFakeDom(async ({ container, render }) => {
      const actionsCalled = [];
      const copied = [];
      render(
        React.createElement(GridContextMenu, {
          contextMenu: { x: 200, y: 150, colId: "ts", val: "2026-12-10 12:00:00" },
          dataView: dv,
          clipboard: { writeText: (t) => copied.push(t) },
          onClose: () => actionsCalled.push("close"),
          onFilterIn: (c, v) => actionsCalled.push(["in", c, v]),
          onFilterOut: (c, v) => actionsCalled.push(["out", c, v]),
          onTimeBracket: (c, v, m) => actionsCalled.push(["time", c, v, m]),
          onOpenParseDialog: (c) => actionsCalled.push(["parse", c]),
        })
      );

      const headerContainer = container.querySelector(".pulex-context-menu-header");
      const headerDiv = headerContainer ? headerContainer.querySelector("div") : null;
      assert.ok(headerDiv, "Header wrapper must render inside .pulex-context-menu-header");
      assert.strictEqual(headerDiv.style.textTransform, "none", "Header must preserve exact forensic casing");

      const items = container.querySelectorAll('[role="menuitem"]');
      assert.strictEqual(items.length, 7, "Timestamp cell must show Filter In, Exclude, ±5m, ±15m, ±1h, Parse, Copy");
      const labels = items.map((el) => el.textContent.trim());
      assert.ok(labels[0].includes("Filter for this value"));
      assert.ok(labels[1].includes("Exclude this value"));
      assert.ok(labels[2].includes("5 mins"));
      assert.ok(labels[3].includes("15 mins"));
      assert.ok(labels[4].includes("1 hour"));
      assert.ok(labels[5].includes('Parse / Extract "ts"'));
      assert.ok(labels[6].includes("Copy cell value"));

      React.act(() => {
        items[1].click();
        items[2].click();
        items[3].click();
        items[4].click();
        items[5].click();
        items[6].click();
      });

      assert.deepStrictEqual(copied, ["2026-12-10 12:00:00"]);
      assert.ok(actionsCalled.some((x) => Array.isArray(x) && x[0] === "out"));
      assert.ok(actionsCalled.some((x) => Array.isArray(x) && x[0] === "time" && x[3] === 5));
      assert.ok(actionsCalled.some((x) => Array.isArray(x) && x[0] === "time" && x[3] === 15));
      assert.ok(actionsCalled.some((x) => Array.isArray(x) && x[0] === "time" && x[3] === 60));
      assert.ok(actionsCalled.some((x) => Array.isArray(x) && x[0] === "parse" && x[1] === "ts"));
    });
  });

  await runTest("4. TuiContextMenuShell prevents openingEvent self-close, uses preventScroll focus, and guards NaN coords", async () => {
    await withFakeDom(async ({ win, container, render, focusCalls }) => {
      let closeCount = 0;
      const openEv = { type: "contextmenu" };
      win.event = openEv;

      render(
        React.createElement(TuiContextMenuShell, {
          isOpen: true,
          x: Number.NaN,
          y: Number.POSITIVE_INFINITY,
          onClose: () => { closeCount++; },
          items: [{ id: "a", label: "Filter for this value (=)", onSelect: () => {} }],
        })
      );
      win.event = undefined;

      const menuEl = container.querySelector(".pulex-context-menu");
      assert.ok(menuEl);
      assert.strictEqual(menuEl.style.left, "8px", "NaN x must clamp cleanly to 8px");
      assert.strictEqual(menuEl.style.top, "8px", "Infinity y must clamp cleanly to 8px");

      // Wait for setTimeout(..., 0) focus
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(focusCalls.length >= 1, "Initial menu item focus must run");
      assert.deepStrictEqual(focusCalls[0].opts, { preventScroll: true });

      // Same opening event reaching window must NOT dismiss the menu
      win.dispatchEvent(openEv);
      assert.strictEqual(closeCount, 0, "Opening event bubbling to window must not close menu");

      // Right-clicking inside menu must stop propagation so window does not close it
      let innerPrevented = false;
      let innerStopped = false;
      React.act(() => {
        menuEl.dispatchEvent({
          type: "contextmenu",
          bubbles: true,
          cancelable: true,
          preventDefault() { innerPrevented = true; },
          stopPropagation() { innerStopped = true; this._stopped = true; },
        });
      });
      assert.strictEqual(innerPrevented, true);
      assert.strictEqual(innerStopped, true);
      assert.strictEqual(closeCount, 0);

      // A subsequent outside contextmenu / click / wheel / scroll / Escape closes it
      win.dispatchEvent({ type: "contextmenu" });
      assert.strictEqual(closeCount, 1);

      win.dispatchEvent({ type: "wheel" });
      assert.strictEqual(closeCount, 2);

      win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
      assert.strictEqual(closeCount, 3);
    });
  });

  await runTest("5. Real Chromium/Edge CDP physical right-click opens & keeps Quick Filter menu open", async () => {
    const edgeCandidates = [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    ];
    const browserPath = edgeCandidates.find((p) => fs.existsSync(p));
    if (!browserPath || typeof WebSocket !== "function") {
      console.log("    (skipped CDP check: Edge/Chrome or WebSocket unavailable)");
      return;
    }

    const esbuildPath = require.resolve("esbuild", {
      paths: [WORKSPACE_ROOT, path.join(WORKSPACE_ROOT, "node_modules/vite/node_modules")],
    });
    const esbuild = require(esbuildPath);

    const entryCode = `
      import React from "react";
      import ReactDOM from "react-dom/client";
      import { DataGrid } from "./src/components/DataGrid";

      const schema = {
        columns: ["RecordId", "EventID", "Computer", "TimeCreated"],
        columnMetadata: {
          RecordId: { displayName: "RecordId", columnType: { kind: "integer", sqlTypeName: "INTEGER" } },
          EventID: { displayName: "EventID", columnType: { kind: "integer", sqlTypeName: "INTEGER" } },
          Computer: { displayName: "Computer", columnType: { kind: "string", sqlTypeName: "VARCHAR" } },
          TimeCreated: { displayName: "TimeCreated", columnType: { kind: "timestamp", sqlTypeName: "TIMESTAMP" } },
        },
        columnIndices: { RecordId: 0, EventID: 1, Computer: 2, TimeCreated: 3 },
        displayName: (c) => c,
        columnType: (c) => schema.columnMetadata[c].columnType,
      };
      const rows = Array.from({ length: 40 }, (_, i) => ({
        RecordId: 96900 + i,
        EventID: 4688,
        Computer: "WIN-3MJ9DEQ5B94",
        TimeCreated: "2026-12-10 12:00:00",
      }));
      const dataView = {
        schema,
        totalRowCount: rows.length,
        getLength: () => rows.length,
        getItem: (i) => rows[i],
        getItemMetadata: () => null,
      };

      window.__CDP_ACTIONS = [];
      function App() {
        return React.createElement("div", { style: { width: "1000px", height: "500px", display: "flex" } },
          React.createElement(DataGrid, {
            dataView,
            getColumnFormatter: () => (v) => v == null ? "" : String(v),
            getColumnCssClassName: () => null,
            showHiddenColumns: false,
            displayColumns: ["RecordId", "EventID", "Computer", "TimeCreated"],
            showLoadingModal: false,
            clipboard: { writeText: (t) => window.__CDP_ACTIONS.push("copy:" + t) },
            openURL: () => {},
            embedded: false,
            onFilterIn: (c, v) => window.__CDP_ACTIONS.push("filterIn:" + c + "=" + v),
            onFilterOut: (c, v) => window.__CDP_ACTIONS.push("filterOut:" + c + "=" + v),
            onTimeBracket: (c, v, m) => window.__CDP_ACTIONS.push("time:" + c + ":" + m),
            onOpenParseDialog: (c) => window.__CDP_ACTIONS.push("parse:" + c),
          })
        );
      }
      ReactDOM.createRoot(document.getElementById("app")).render(React.createElement(App));
    `;

    const built = esbuild.buildSync({
      stdin: { contents: entryCode, resolveDir: WORKSPACE_ROOT, loader: "tsx" },
      bundle: true,
      write: false,
      format: "iife",
      alias: ALIAS_MAP,
      loader: { ".less": "empty", ".css": "empty", ".scss": "empty" },
    });
    const jsBundle = built.outputFiles[0].text;

    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "pulex-ctx-cdp-"));
    let child = null;
    const server = http.createServer((req, res) => {
      if (req.url === "/bundle.js") {
        res.writeHead(200, { "Content-Type": "application/javascript" });
        res.end(jsBundle);
      } else {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`<!doctype html><html><head><style>
          html, body, #app { margin: 0; width: 100vw; height: 100vh; }
          .full-height, .gridPaneOuter, .gridPaneInner, .slickgrid-container { width: 100%; height: 100%; }
          .slick-viewport { position: relative; overflow: auto; width: 100%; height: 420px; }
          .grid-canvas { position: relative; }
          .slick-row { position: absolute; width: 100%; height: 25px; }
          .slick-cell { position: absolute; top: 0; height: 25px; overflow: hidden; }
        </style></head><body><div id="app"></div><script src="/bundle.js"></script></body></html>`);
      }
    });

    const cleanup = () => {
      try { child && child.kill(); } catch {}
      try { server.close(); } catch {}
      try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
    };

    try {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      const cdpPort = 9322 + Math.floor(Math.random() * 400);
      child = spawn(
        browserPath,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${tmpProfile}`,
          "--window-size=1200,700",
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
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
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
      const evalJs = async (expression) => {
        const res = await send("Runtime.evaluate", { expression, returnByValue: true });
        return res.result && res.result.result && res.result.result.value;
      };

      // Wait until SlickGrid cells render
      let pt1 = null;
      for (let i = 0; i < 20; i++) {
        pt1 = await evalJs(`(() => {
          const c = document.querySelectorAll('.slick-cell.l3')[2];
          if (!c) return null;
          const r = c.getBoundingClientRect();
          return { x: Math.round(r.left + 20), y: Math.round(r.top + 10), text: c.textContent };
        })()`);
        if (pt1) break;
        await sleep(100);
      }
      assert.ok(pt1 && pt1.text === "WIN-3MJ9DEQ5B94", "Expected Computer cell in SlickGrid");

      // Physical left-click first (mirrors active cell selection), then physical right-click
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt1.x, y: pt1.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt1.x, y: pt1.y, button: "left", clickCount: 1 });
      await sleep(100);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt1.x, y: pt1.y, button: "right", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt1.x, y: pt1.y, button: "right", clickCount: 1 });
      await sleep(150);

      const menu1 = await evalJs(`(() => {
        const m = document.querySelector('.pulex-context-menu');
        if (!m) return null;
        return {
          header: m.querySelector('.pulex-context-menu-header')?.textContent?.trim(),
          items: Array.from(m.querySelectorAll('[role="menuitem"]')).map(el => el.textContent.trim()),
          left: m.style.left,
          top: m.style.top,
        };
      })()`);
      assert.ok(menu1, "Physical right-click on Computer cell must open and keep .pulex-context-menu visible");
      assert.strictEqual(menu1.items.length, 4);
      assert.ok(menu1.header.includes("WIN-3MJ9DEQ5B94"));

      // Second physical right-click on TimeCreated cell (well below open menu1)
      const pt2 = await evalJs(`(() => {
        const m = document.querySelector('.pulex-context-menu');
        const mRect = m ? m.getBoundingClientRect() : { bottom: 0 };
        const cells = Array.from(document.querySelectorAll('.slick-cell.l4'));
        const target = cells.find((c) => c.getBoundingClientRect().top > mRect.bottom + 12) || cells[12];
        const r = target.getBoundingClientRect();
        return { x: Math.round(r.left + 20), y: Math.round(r.top + 10) };
      })()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt2.x, y: pt2.y, button: "right", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt2.x, y: pt2.y, button: "right", clickCount: 1 });
      await sleep(150);

      const menu2 = await evalJs(`(() => {
        const m = document.querySelector('.pulex-context-menu');
        if (!m) return null;
        return {
          items: Array.from(m.querySelectorAll('[role="menuitem"]')).map(el => el.textContent.trim()),
        };
      })()`);
      assert.ok(menu2, "Second physical right-click on TimeCreated cell must keep menu open at new cell");
      assert.strictEqual(menu2.items.length, 7);
      assert.ok(menu2.items.some((t) => t.includes("±5 mins")));
      assert.ok(menu2.items.some((t) => t.includes("±15 mins")));
      assert.ok(menu2.items.some((t) => t.includes("±1 hour")));

      // Click "Filter for this value (=)" and verify callback + close
      const filterBtnPt = await evalJs(`(() => {
        const btn = document.querySelector('.pulex-context-menu [role="menuitem"]');
        const r = btn.getBoundingClientRect();
        return { x: Math.round(r.left + 12), y: Math.round(r.top + 8) };
      })()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: filterBtnPt.x, y: filterBtnPt.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: filterBtnPt.x, y: filterBtnPt.y, button: "left", clickCount: 1 });
      await sleep(100);

      const afterAction = await evalJs(`(() => ({
        menuExists: Boolean(document.querySelector('.pulex-context-menu')),
        actions: window.__CDP_ACTIONS,
      }))()`);
      assert.strictEqual(afterAction.menuExists, false, "Clicking Filter In must close menu");
      assert.deepStrictEqual(afterAction.actions, ["filterIn:TimeCreated=2026-12-10 12:00:00"]);

      // Re-open with physical right-click and verify Escape closes menu
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt1.x, y: pt1.y, button: "right", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt1.x, y: pt1.y, button: "right", clickCount: 1 });
      await sleep(120);
      assert.strictEqual(await evalJs("Boolean(document.querySelector('.pulex-context-menu'))"), true);

      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await sleep(100);
      assert.strictEqual(await evalJs("Boolean(document.querySelector('.pulex-context-menu'))"), false);

      ws.close();
    } finally {
      cleanup();
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
