/**
 * test_project_files_autofit.js
 *
 * Regression & Verification Suite for ProjectFilesTable automatic column autofit:
 * 1. Empty files=[] mounts with columns fitted strictly to column header names (Name, Dirpath, Size, Status)
 * 2. Initial mount with files autofits columns to longest cell values while short columns stay fitted to header names
 * 3. Re-rendering from empty files=[] to a newly loaded directory/file list autofits all columns
 * 4. Adding a file with longer Name/Dirpath expands unresized columns while preserving user-dragged column width
 * 5. Clearing files back to [] resets all columns to fit header names
 * 6. Double-clicking .col-resizer-handle clears manual-resize lock and re-fits column to displayedFiles (or header if filtered empty)
 * 7. Compiling less/sidebar.less succeeds and .project-files-table uses width: max-content (not width: 100%)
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
const bpCore = require("@blueprintjs/core");
const less = require("less");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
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
      this.style = {};
      this.listeners = {};
      this.className = "";
      this.disabled = false;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this._rect = { top: 0, left: 0, width: 140, height: 32, right: 140, bottom: 32 };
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

    get type() {
      return this.attributes.type || (this.tagName === "INPUT" ? "text" : "");
    }

    set type(v) {
      this.attributes.type = String(v);
    }

    get value() {
      return this._value !== undefined ? this._value : this.attributes.value ?? "";
    }

    set value(v) {
      this._value = v === undefined || v === null ? "" : String(v);
    }

    getBoundingClientRect() {
      return this._rect;
    }

    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.className = String(v);
      if (k === "id") this.id = String(v);
      if (k === "disabled") this.disabled = v !== "false";
      if (k === "value") this._value = String(v);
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
    "navigator",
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
  const winListeners = {};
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
  globalThis.navigator = { userAgent: "node" };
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
    for (const fn of [...(winListeners[ev.type] || [])]) fn(ev);
    return true;
  };
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);

  const helpers = {
    doc,
    container,
    render(el) {
      React.act(() => {
        root.render(el);
      });
    },
    dispatchDomEvent(el, type, extra = {}) {
      assert.ok(el, `Expected element for event ${type}`);
      const ev = {
        type,
        bubbles: true,
        cancelable: true,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this._stopped = true;
        },
        stopImmediatePropagation() {
          this._immediateStopped = true;
          this._stopped = true;
        },
        ...extra,
      };
      React.act(() => {
        el.dispatchEvent(ev);
      });
      return ev;
    },
    setInputValue(inputEl, val) {
      assert.ok(inputEl, "Expected input element");
      React.act(() => {
        inputEl.dispatchEvent({
          type: "focusin",
          bubbles: true,
          cancelable: true,
        });
        inputEl._value = val === undefined || val === null ? "" : String(val);
        inputEl.dispatchEvent({
          type: "input",
          bubbles: true,
          cancelable: true,
        });
        inputEl.dispatchEvent({
          type: "keyup",
          bubbles: true,
          cancelable: true,
        });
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
      // Ignore unmount errors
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

function readRenderedWidths(container) {
  const table = container.querySelector(".project-files-table");
  assert.ok(table, "Expected .project-files-table");
  const cols = table.querySelectorAll("colgroup col");
  assert.strictEqual(cols.length, 4, "Expected 4 <col> elements");
  const parseW = (v) => {
    if (typeof v === "number") return v;
    const n = parseFloat(String(v || "0"));
    return Number.isFinite(n) ? n : 0;
  };
  const widths = {
    name: parseW(cols[0].style.width),
    dir: parseW(cols[1].style.width),
    size: parseW(cols[2].style.width),
    status: parseW(cols[3].style.width),
    table: parseW(table.style.width),
  };
  return widths;
}

async function main() {
  console.log(`\n${CYAN}=== Running ProjectFilesTable Autofit Regression Suite ===${RESET}`);

  const origMount = bpCore.ResizeSensor.prototype.componentDidMount;
  const origUpdate = bpCore.ResizeSensor.prototype.componentDidUpdate;
  const origUnmount = bpCore.ResizeSensor.prototype.componentWillUnmount;
  bpCore.ResizeSensor.prototype.componentDidMount = function () {};
  bpCore.ResizeSensor.prototype.componentDidUpdate = function () {};
  bpCore.ResizeSensor.prototype.componentWillUnmount = function () {};

  try {
    const {
      ProjectFilesTable,
      computeAutoFitColWidths,
      DEFAULT_COL_WIDTHS,
      FILE_HOVER_OPEN_DELAY_MS,
      FILE_HOVER_CLOSE_DELAY_MS,
    } = require(path.resolve(WORKSPACE_ROOT, "src/components/ProjectFilesTable.tsx"));

    await asyncTest("1. Empty files=[] mounts with columns fitted strictly to column header names", async () => {
      await withDomShim(async ({ container, render }) => {
        render(
          React.createElement(ProjectFilesTable, {
            files: [],
            onOpenFile: () => {},
          })
        );
        const w = readRenderedWidths(container);
        const expected = computeAutoFitColWidths([]);
        assert.deepStrictEqual(DEFAULT_COL_WIDTHS, expected);
        assert.strictEqual(w.name, expected.name);
        assert.strictEqual(w.dir, expected.dir);
        assert.strictEqual(w.size, expected.size);
        assert.strictEqual(w.status, expected.status);
        assert.strictEqual(w.table, w.name + w.dir + w.size + w.status);
      });
    });

    await asyncTest("2. Initial mount with files autofits Name & Dirpath to longest values while short columns fit headers", async () => {
      await withDomShim(async ({ container, render }) => {
        const files = [
          {
            projectId: "p1",
            filePath: "C:\\Evidence\\Security.evtx",
            folderRoot: "C:\\Evidence",
            fileName: "Security.evtx",
            fileSizeBytes: 70 * 1024 * 1024,
            status: "READY",
          },
          {
            projectId: "p1",
            filePath: "C:\\Evidence\\nested\\deep_forensics_subdir\\very_long_timeline_export_2026_final.log",
            folderRoot: "C:\\Evidence",
            fileName: "very_long_timeline_export_2026_final.log",
            fileSizeBytes: 9 * 1024 * 1024,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files,
            onOpenFile: () => {},
          })
        );

        const w = readRenderedWidths(container);
        const headerOnly = computeAutoFitColWidths([]);
        assert.ok(w.name > headerOnly.name, `Expected name (${w.name}) > header-only (${headerOnly.name})`);
        assert.ok(w.dir > headerOnly.dir, `Expected dir (${w.dir}) > header-only (${headerOnly.dir})`);
        assert.strictEqual(w.size, headerOnly.size, "Short size values should keep header width");
        assert.strictEqual(w.status, headerOnly.status, "Dot status should keep header width");
        assert.strictEqual(w.table, w.name + w.dir + w.size + w.status);
      });
    });

    await asyncTest("3. Loading a directory/file list into an initially empty table automatically autofits all columns", async () => {
      await withDomShim(async ({ container, render }) => {
        render(
          React.createElement(ProjectFilesTable, {
            files: [],
            onOpenFile: () => {},
          })
        );
        const emptyW = readRenderedWidths(container);
        const headerOnly = computeAutoFitColWidths([]);
        assert.strictEqual(emptyW.name, headerOnly.name);
        assert.strictEqual(emptyW.dir, headerOnly.dir);

        const loadedFiles = [
          {
            projectId: "p1",
            filePath: "D:\\Cases\\Incident2026\\artifacts\\sub_folder_alpha\\filter_1_non_static_extended.log",
            folderRoot: "D:\\Cases\\Incident2026",
            fileName: "filter_1_non_static_extended.log",
            fileSizeBytes: 1234567,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files: loadedFiles,
            onOpenFile: () => {},
          })
        );
        const loadedW = readRenderedWidths(container);
        assert.ok(loadedW.name > emptyW.name, "Name column must expand when files load");
        assert.ok(loadedW.dir > emptyW.dir, "Dirpath column must expand when nested directory loads");
        assert.strictEqual(loadedW.table, loadedW.name + loadedW.dir + loadedW.size + loadedW.status);
      });
    });

    await asyncTest("4. Adding longer files expands unresized columns while preserving user-dragged column width", async () => {
      await withDomShim(async ({ doc, container, render, dispatchDomEvent }) => {
        const initialFiles = [
          {
            projectId: "p1",
            filePath: "C:\\Cases\\short.csv",
            folderRoot: "C:\\Cases",
            fileName: "short.csv",
            fileSizeBytes: 1024,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files: initialFiles,
            onOpenFile: () => {},
          })
        );

        const initialW = readRenderedWidths(container);
        const resizers = container.querySelectorAll(".col-resizer-handle");
        assert.strictEqual(resizers.length, 4);

        // User drags Name resizer +60px wider
        dispatchDomEvent(resizers[0], "mousedown", { clientX: 100 });
        dispatchDomEvent(doc, "mousemove", { clientX: 160 });
        dispatchDomEvent(doc, "mouseup", { clientX: 160 });

        const afterDragW = readRenderedWidths(container);
        assert.strictEqual(afterDragW.name, initialW.name + 60);

        // Now load a file with a very long fileName and very long nested dirPath
        const updatedFiles = [
          ...initialFiles,
          {
            projectId: "p1",
            filePath: "C:\\Cases\\extremely_long_subdirectory_hierarchy_for_forensic_analysis\\ultra_long_generated_evidence_capture_filename_0001.evtx",
            folderRoot: "C:\\Cases",
            fileName: "ultra_long_generated_evidence_capture_filename_0001.evtx",
            fileSizeBytes: 500 * 1024 * 1024,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files: updatedFiles,
            onOpenFile: () => {},
          })
        );

        const afterUpdateW = readRenderedWidths(container);
        assert.strictEqual(
          afterUpdateW.name,
          afterDragW.name,
          "Manually resized Name column must stay preserved when non-empty list updates"
        );
        assert.ok(
          afterUpdateW.dir > afterDragW.dir,
          "Unresized Dirpath column must autofit to the newly added longer directory"
        );
      });
    });

    await asyncTest("5. Clearing files back to [] resets all columns (including previously dragged ones) to fit headers", async () => {
      await withDomShim(async ({ doc, container, render, dispatchDomEvent }) => {
        const files = [
          {
            projectId: "p1",
            filePath: "C:\\Cases\\archives\\long_capture_name_sample_2026.evtx",
            folderRoot: "C:\\Cases",
            fileName: "long_capture_name_sample_2026.evtx",
            fileSizeBytes: 50000,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files,
            onOpenFile: () => {},
          })
        );

        const resizers = container.querySelectorAll(".col-resizer-handle");
        dispatchDomEvent(resizers[0], "mousedown", { clientX: 100 });
        dispatchDomEvent(doc, "mousemove", { clientX: 150 });
        dispatchDomEvent(doc, "mouseup", { clientX: 150 });

        render(
          React.createElement(ProjectFilesTable, {
            files: [],
            onOpenFile: () => {},
          })
        );

        const clearedW = readRenderedWidths(container);
        const headerOnly = computeAutoFitColWidths([]);
        assert.strictEqual(clearedW.name, headerOnly.name);
        assert.strictEqual(clearedW.dir, headerOnly.dir);
        assert.strictEqual(clearedW.size, headerOnly.size);
        assert.strictEqual(clearedW.status, headerOnly.status);
      });
    });

    await asyncTest("6. Double-clicking .col-resizer-handle clears manual resize and fits displayedFiles or header when filtered empty", async () => {
      await withDomShim(async ({ doc, container, render, dispatchDomEvent, setInputValue }) => {
        const files = [
          {
            projectId: "p1",
            filePath: "C:\\Cases\\long_audit_log_filename_example.evtx",
            folderRoot: "C:\\Cases",
            fileName: "long_audit_log_filename_example.evtx",
            fileSizeBytes: 4096,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files,
            onOpenFile: () => {},
          })
        );

        const fittedW = readRenderedWidths(container);
        const resizers = container.querySelectorAll(".col-resizer-handle");

        // Manually drag Name narrower/wider
        dispatchDomEvent(resizers[0], "mousedown", { clientX: 200 });
        dispatchDomEvent(doc, "mousemove", { clientX: 110 });
        dispatchDomEvent(doc, "mouseup", { clientX: 110 });
        assert.strictEqual(readRenderedWidths(container).name, fittedW.name - 90);

        // Double-click resizer -> re-fits to longest displayed file name
        dispatchDomEvent(resizers[0], "dblclick");
        assert.strictEqual(readRenderedWidths(container).name, fittedW.name);

        // Open Name filter and type non-matching query -> displayedFiles becomes []
        const filterBtns = container.querySelectorAll(".col-filter-toggle-btn");
        dispatchDomEvent(filterBtns[0], "click");
        const filterInput = container.querySelector(".col-filter-input");
        assert.ok(filterInput, "Filter input must open");
        setInputValue(filterInput, "nonexistent_pattern_xyz");
        assert.ok(container.querySelector(".empty-row"), "Table must be filtered empty");

        // Double-click resizer while filtered empty -> fits header name "Name"
        dispatchDomEvent(resizers[0], "dblclick");
        const headerOnly = computeAutoFitColWidths([]);
        assert.strictEqual(readRenderedWidths(container).name, headerOnly.name);
      });
    });

    await asyncTest("7. less/sidebar.less compiles cleanly and uses width: max-content on .project-files-table", async () => {
      const lessPath = path.resolve(WORKSPACE_ROOT, "less/sidebar.less");
      const lessSrc = fs.readFileSync(lessPath, "utf8");
      const out = await less.render(lessSrc, {
        filename: lessPath,
        paths: [path.resolve(WORKSPACE_ROOT, "less")],
      });
      assert.ok(out && out.css, "less.render must produce CSS");
      const blockMatch = out.css.match(/\.project-files-table\s*\{([^}]*)\}/);
      assert.ok(blockMatch, "Compiled CSS must contain .project-files-table block");
      assert.ok(
        blockMatch[1].includes("width: max-content"),
        `.project-files-table must declare width: max-content, got:\n${blockMatch[1]}`
      );
      assert.ok(
        !blockMatch[1].includes("width: 100%"),
        ".project-files-table must not stretch to width: 100%"
      );
    });

    await asyncTest("8. File hover card waits 1500ms, unifies all 4 row cells, strips native titles, and wraps long paths", async () => {
      assert.strictEqual(FILE_HOVER_OPEN_DELAY_MS, 1500);
      assert.strictEqual(FILE_HOVER_CLOSE_DELAY_MS, 200);

      const dsSidebarSrc = fs.readFileSync(
        path.resolve(WORKSPACE_ROOT, "src/components/DataSourceSidebar.tsx"),
        "utf8"
      );
      const treeItemMatch = dsSidebarSrc.match(
        /export const FileTreeItemLabel[\s\S]*?(?=\nexport const ProjectNodeLabel)/
      );
      assert.ok(treeItemMatch, "DataSourceSidebar.tsx must define FileTreeItemLabel");
      const fileTreeSrc = treeItemMatch[0];
      assert.ok(
        fileTreeSrc.includes("FILE_HOVER_OPEN_DELAY_MS"),
        "FileTreeItemLabel must use FILE_HOVER_OPEN_DELAY_MS"
      );
      assert.strictEqual(
        /setTimeout\([\s\S]*?,\s*350\s*\)/.test(fileTreeSrc),
        false,
        "FileTreeItemLabel must not hardcode 350ms hover open delay"
      );
      assert.ok(
        dsSidebarSrc.includes("FILE_HOVER_CLOSE_DELAY_MS"),
        "DataSourceSidebar.tsx must use FILE_HOVER_CLOSE_DELAY_MS"
      );
      assert.strictEqual(
        /\btitle\s*=/.test(fileTreeSrc),
        false,
        "FileTreeItemLabel must not attach native title attributes that duplicate the hover card"
      );
      assert.ok(
        fileTreeSrc.includes("file-hover-val-path"),
        "FileTreeItemLabel must apply file-hover-val-path so long paths wrap cleanly"
      );
      assert.ok(
        fileTreeSrc.includes("aria-label="),
        "FileTreeItemLabel status indicators must keep accessible aria-label attributes"
      );

      // Verify LESS compilation includes .file-hover-val-path wrap rules
      const lessPath = path.resolve(WORKSPACE_ROOT, "less/sidebar.less");
      const lessSrc = fs.readFileSync(lessPath, "utf8");
      const renderedLess = await less.render(lessSrc, {
        filename: lessPath,
        paths: [path.resolve(WORKSPACE_ROOT, "less")],
      });
      const pathRuleMatch = renderedLess.css.match(/\.file-hover-val-path\s*\{([^}]*)\}/);
      assert.ok(pathRuleMatch, "Compiled CSS must contain .file-hover-val-path rule");
      assert.ok(
        pathRuleMatch[1].includes("white-space: normal"),
        ".file-hover-val-path must declare white-space: normal"
      );
      assert.ok(
        pathRuleMatch[1].includes("overflow-wrap: anywhere"),
        ".file-hover-val-path must declare overflow-wrap: anywhere"
      );

      await withDomShim(async ({ doc, container, render, dispatchDomEvent }) => {
        const files = [
          {
            projectId: "p1",
            filePath:
              "D:\\Shared_UserData\\Downloads\\deeply\\nested\\forensic\\evidence\\dump.txt",
            folderRoot: "D:\\Shared_UserData\\Downloads",
            fileName: "dump.txt",
            fileSizeBytes: 1062192,
            rowCount: 13617,
            status: "READY",
          },
        ];

        render(
          React.createElement(ProjectFilesTable, {
            files,
            onOpenFile: () => {},
          })
        );

        const collectSubtreeElements = (root) => {
          const nodes = [];
          const walk = (el) => {
            if (!el || el.nodeType !== 1) return;
            nodes.push(el);
            for (const child of el.children || []) {
              walk(child);
            }
          };
          walk(root);
          return nodes;
        };

        const row = container.querySelector("tbody tr.file-table-row");
        assert.ok(row, "Expected tbody tr.file-table-row");

        const cellName = row.querySelector(".cell-name");
        const cellDir = row.querySelector(".cell-dir");
        const cellSize = row.querySelector(".cell-size");
        const cellStatus = row.querySelector(".cell-status");
        assert.ok(cellName && cellDir && cellSize && cellStatus, "All 4 cells must render");

        // Zero native title attributes anywhere on row, cells, or descendants
        for (const el of collectSubtreeElements(row)) {
          assert.strictEqual(
            el.getAttribute("title"),
            null,
            `Row element <${el.tagName}> (${el.className}) must NOT have native title attribute`
          );
        }

        // Status indicator retains aria-label for screen readers
        const statusIndicator = cellStatus.querySelector(".status-indicator");
        assert.ok(statusIndicator, "Expected .status-indicator inside .cell-status");
        assert.strictEqual(
          statusIndicator.getAttribute("aria-label"),
          "Ready",
          "Status indicator must expose aria-label instead of title"
        );

        // Header controls still keep their short descriptive title attributes
        const sortBtns = container.querySelectorAll(".sort-btn");
        assert.ok(sortBtns.length > 0, "Expected header .sort-btn controls");
        for (const btn of sortBtns) {
          assert.ok(btn.getAttribute("title"), "Header sort/filter buttons must retain title");
        }
        const resizers = container.querySelectorAll(".col-resizer-handle");
        assert.ok(resizers.length > 0, "Expected .col-resizer-handle controls");
        for (const resizer of resizers) {
          assert.ok(resizer.getAttribute("title"), "Column resizer handle must retain title");
        }

        const origSetTimeout = globalThis.setTimeout;
        const origClearTimeout = globalThis.clearTimeout;
        let nextTimerId = 9000;
        const timers = new Map();

        globalThis.setTimeout = (fn, delay, ...args) => {
          const id = ++nextTimerId;
          const entry = {
            delay,
            cleared: false,
            fired: false,
            fire: () => {
              entry.fired = true;
              fn(...args);
            },
          };
          timers.set(id, entry);
          return id;
        };
        globalThis.clearTimeout = (id) => {
          const entry = timers.get(id);
          if (entry) {
            entry.cleared = true;
          }
          origClearTimeout(id);
        };

        try {
          // 1. Hover enter on Name cell -> schedules 1500ms open timer, does not open immediately
          dispatchDomEvent(cellName, "mouseover", { relatedTarget: doc.body });
          const firstOpenTimers = Array.from(timers.values()).filter(
            (t) => !t.cleared && !t.fired && t.delay === 1500
          );
          assert.strictEqual(
            firstOpenTimers.length,
            1,
            "Hovering row cell must schedule exactly one 1500ms open timer"
          );
          assert.strictEqual(
            container.querySelector(".pulex-file-hover-card"),
            null,
            "Hover card must not open before the 1500ms delay expires"
          );

          // 2. Moving between cells inside the SAME row (Name -> Size) must NOT cancel the 1500ms timer
          dispatchDomEvent(cellName, "mouseout", { relatedTarget: cellSize });
          dispatchDomEvent(cellSize, "mouseover", { relatedTarget: cellName });
          assert.strictEqual(
            firstOpenTimers[0].cleared,
            false,
            "Moving between cells within the same row must NOT cancel pending 1500ms timer"
          );

          // 3. Hover leave row before 1500ms -> cancels open timer and keeps card closed
          dispatchDomEvent(cellSize, "mouseout", { relatedTarget: doc.body });
          assert.strictEqual(
            firstOpenTimers[0].cleared,
            true,
            "Mouse leave outside row before 1500ms must clear pending open timer"
          );
          assert.strictEqual(
            container.querySelector(".pulex-file-hover-card"),
            null,
            "Hover card must remain closed after cancelling hover"
          );

          // 4. Verify each of the 4 columns (Dirpath, Size, Status, Name) opens the unified full card
          for (const [label, cellEl] of [
            ["Dirpath", cellDir],
            ["Size", cellSize],
            ["Status", cellStatus],
            ["Name", cellName],
          ]) {
            dispatchDomEvent(cellEl, "mouseover", { relatedTarget: doc.body });
            const activeOpenTimers = Array.from(timers.values()).filter(
              (t) => !t.cleared && !t.fired && t.delay === 1500
            );
            assert.strictEqual(
              activeOpenTimers.length,
              1,
              `Hovering ${label} cell must schedule a single 1500ms open timer`
            );
            assert.strictEqual(
              container.querySelector(".pulex-file-hover-card"),
              null,
              `Hover card from ${label} cell must wait until 1500ms fires`
            );

            React.act(() => {
              activeOpenTimers[0].fire();
            });

            const hoverCards = container.querySelectorAll(".pulex-file-hover-card");
            assert.strictEqual(
              hoverCards.length,
              1,
              `Exactly one hover card must render when hovering ${label} cell`
            );
            const hoverCard = hoverCards[0];
            const cardText = hoverCard.textContent;
            assert.ok(cardText.includes("dump.txt"), `${label}: card must display file name`);
            assert.ok(cardText.includes("Full path:"), `${label}: card must display Full path`);
            assert.ok(
              cardText.includes("Original size:") && cardText.includes("1,062,192 bytes"),
              `${label}: card must display Original size with exact bytes`
            );
            assert.ok(
              cardText.includes("Total rows:") && cardText.includes("13,617 rows"),
              `${label}: card must display Total rows`
            );
            assert.ok(cardText.includes("Status:") && cardText.includes("READY"), `${label}: card must display Status`);

            const pathValEl = hoverCard.querySelector(".file-hover-val-path");
            assert.ok(pathValEl, `${label}: Full path must have .file-hover-val-path class`);

            for (const cardEl of collectSubtreeElements(hoverCard)) {
              assert.strictEqual(
                cardEl.getAttribute("title"),
                null,
                `Hover card element <${cardEl.tagName}> must NOT have native title attribute`
              );
            }

            // Moving from one cell to another while card is open keeps card open without extra timers
            dispatchDomEvent(cellEl, "mouseout", { relatedTarget: cellName === cellEl ? cellSize : cellName });
            dispatchDomEvent(cellName === cellEl ? cellSize : cellName, "mouseover", { relatedTarget: cellEl });
            assert.strictEqual(
              container.querySelectorAll(".pulex-file-hover-card").length,
              1,
              "Moving between cells while card is open must keep card mounted"
            );

            // Escape closes the card cleanly
            React.act(() => {
              globalThis.dispatchEvent({ type: "keydown", key: "Escape" });
            });
            assert.strictEqual(
              container.querySelector(".pulex-file-hover-card"),
              null,
              "Pressing Escape must dismiss the open hover card"
            );

            // Reset mouse leave outside row before testing next column
            dispatchDomEvent(row, "mouseout", { relatedTarget: doc.body });
          }
        } finally {
          globalThis.setTimeout = origSetTimeout;
          globalThis.clearTimeout = origClearTimeout;
        }
      });
    });
  } finally {
    bpCore.ResizeSensor.prototype.componentDidMount = origMount;
    bpCore.ResizeSensor.prototype.componentDidUpdate = origUpdate;
    bpCore.ResizeSensor.prototype.componentWillUnmount = origUnmount;
  }

  console.log(`\nSummary: ${passCount} passed, ${failCount} failed.`);
  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
