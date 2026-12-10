/**
 * test_filter_json_and_ui.js
 *
 * Regression & Acceptance Suite for:
 * 1. filterSummary.ts (human-readable filter chip summaries for standard & virtual JSON fields)
 * 2. formatQueryError.ts (plain-English DuckDB error summarization preserving raw details)
 * 3. packages/reltab FilterExp.toSqlWhere(dialect, schema) (schema-aware JSON path compilation & backwards compatibility)
 * 4. BottomHintsBar.tsx (clean .pulex-filter-chip rendering and 1-click clear)
 * 5. FilterEditorRow.tsx (synthesized JSON field option so payload_json.TargetUserSid never renders blank)
 * 6. AppPane.tsx + LESS surfaces (normal-flow opaque query error banner, duplicate toast suppression, LESS compilation)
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
      this.style = {};
      this.listeners = {};
      this.className = "";
      this.disabled = false;
      this.tabIndex = -1;
      this.parentNode = null;
      this.ownerDocument = docRef;
      this.dataset = {};
      this.value = "";
      this.selectedIndex = -1;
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
      if (k === "value") this.value = String(v);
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
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 120, bottom: 28, width: 120, height: 28 };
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
      const matches = (el, s) => {
        if (s.startsWith(".")) {
          const classes = s.slice(1).split(".").filter(Boolean);
          return classes.every((c) => el.classList.contains(c));
        }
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

async function runTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX FILTER JSON, SUMMARY CHIP & ERROR UI REGRESSION SUITE        ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  const evtxSchema = new reltab.Schema(
    reltab.DuckDBDialect,
    ["RecordID", "EventID", "Channel", "payload_json", "user.name", "user"],
    {
      RecordID: { displayName: "RecordID", columnType: "BIGINT" },
      EventID: { displayName: "EventID", columnType: "BIGINT" },
      Channel: { displayName: "Channel", columnType: "VARCHAR" },
      payload_json: { displayName: "payload_json", columnType: "VARCHAR" },
      "user.name": { displayName: "user.name", columnType: "VARCHAR" },
      user: { displayName: "user", columnType: "VARCHAR" },
    }
  );

  // SECTION 1: filterSummary.ts
  console.log(`${BOLD}${YELLOW}--- SECTION 1: filterSummary.ts ---${RESET}`);
  const {
    parseVirtualJsonCol,
    formatFilterSummary,
    hasRawSqlRule,
  } = require(path.resolve(WORKSPACE_ROOT, "src/utils/filterSummary.ts"));

  test("1.1 parseVirtualJsonCol resolves payload_json.TargetUserSid but ignores literal dotted columns", () => {
    const jsonCol = parseVirtualJsonCol("payload_json.TargetUserSid", evtxSchema);
    assert.deepStrictEqual(jsonCol, {
      baseCol: "payload_json",
      subPath: "TargetUserSid",
      leafName: "TargetUserSid",
    });

    const literalDotted = parseVirtualJsonCol("user.name", evtxSchema);
    assert.strictEqual(literalDotted, null, "Exact dotted column must not be treated as JSON path");

    const unknownCol = parseVirtualJsonCol("does_not_exist.field", evtxSchema);
    assert.strictEqual(unknownCol, null);
  });

  test("1.2 formatFilterSummary formats single virtual JSON filter cleanly without raw SQL noise", () => {
    const fe = new reltab.FilterExp("AND", [
      new reltab.BinRelExp(
        "EQ",
        reltab.col("payload_json.TargetUserSid"),
        reltab.constVal("S-1-0-0")
      ),
    ]);
    const summary = formatFilterSummary(fe, evtxSchema);
    assert.ok(summary, "Expected non-null summary");
    assert.strictEqual(summary.ruleCount, 1);
    assert.strictEqual(summary.isRawSql, false);
    assert.strictEqual(summary.primary.fieldLabel, "TargetUserSid");
    assert.strictEqual(summary.primary.parentPath, "payload_json");
    assert.strictEqual(summary.primary.isJsonField, true);
    assert.strictEqual(summary.primary.opLabel, "=");
    assert.strictEqual(summary.primary.valueLabel, "S-1-0-0");
    assert.strictEqual(summary.extraCount, 0);
    assert.strictEqual(summary.plainText, "TargetUserSid = S-1-0-0");
    assert.strictEqual(summary.tooltip, "payload_json.TargetUserSid = S-1-0-0");
    assert.strictEqual(summary.plainText.includes('"'), false);
    assert.strictEqual(hasRawSqlRule(fe), false);
  });

  test("1.3 formatFilterSummary handles multi-rule (+N), IN arrays, unary ops, RawSql, and empty filters", () => {
    assert.strictEqual(formatFilterSummary(new reltab.FilterExp(), evtxSchema), null);

    const multi = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("EventID"), reltab.constVal(4688)),
      new reltab.BinRelExp("IN", reltab.col("Channel"), reltab.constVal(["Security", "System", "Sysmon"])),
      new reltab.UnaryRelExp("NOTNULL", reltab.col("payload_json.CommandLine")),
    ]);
    const mSum = formatFilterSummary(multi, evtxSchema);
    assert.strictEqual(mSum.ruleCount, 3);
    assert.strictEqual(mSum.extraCount, 2);
    assert.strictEqual(mSum.primary.fieldLabel, "EventID");
    assert.strictEqual(mSum.primary.valueLabel, "4688");
    assert.ok(mSum.plainText.includes("Security, System (+1)"));
    assert.ok(mSum.plainText.includes("CommandLine is not empty"));

    const rawFe = new reltab.FilterExp("AND", [
      new reltab.RawSqlRelExp("EventID = 4688 AND Channel = 'Security'"),
    ]);
    assert.strictEqual(hasRawSqlRule(rawFe), true);
    const rawSum = formatFilterSummary(rawFe, evtxSchema);
    assert.strictEqual(rawSum.isRawSql, true);
    assert.strictEqual(rawSum.primary.opLabel, "SQL");
  });

  // SECTION 2: formatQueryError.ts
  console.log(`\n${BOLD}${YELLOW}--- SECTION 2: formatQueryError.ts ---${RESET}`);
  const { formatQueryError } = require(path.resolve(WORKSPACE_ROOT, "src/utils/formatQueryError.ts"));

  test("2.1 formatQueryError strips DuckDB SQL dumps from summary and retains full detail", () => {
    const rawBinderErr =
      'DuckDB count query prepare error [SELECT COUNT(*) AS "rowCount" FROM (SELECT * FROM (SELECT * FROM "tbl_ae7485ac") AS _t1 WHERE "payload_json.TargetUserSid" = \'S-1-0-0\') AS _flt_cnt]: Binder Error: Referenced column "payload_json.TargetUserSid" not found in FROM clause!';
    const formatted = formatQueryError(rawBinderErr);
    assert.strictEqual(
      formatted.summary,
      'Column "payload_json.TargetUserSid" was not found in this dataset.'
    );
    assert.strictEqual(formatted.detail, rawBinderErr);
    assert.strictEqual(formatted.isExpandable, true);

    const parserErr = formatQueryError('Parser Error: syntax error at or near "FROM"');
    assert.strictEqual(parserErr.summary, 'SQL syntax error near "FROM".');
  });

  // SECTION 3: reltab Schema-Aware toSqlWhere
  console.log(`\n${BOLD}${YELLOW}--- SECTION 3: reltab Schema-Aware SQL Compilation ---${RESET}`);

  test("3.1 reltab FilterExp.toSqlWhere compiles JSON path with schema and stays unchanged without schema", () => {
    const feJson = new reltab.FilterExp("AND", [
      new reltab.BinRelExp(
        "EQ",
        reltab.col("payload_json.TargetUserSid"),
        reltab.constVal("S-1-0-0")
      ),
    ]);
    const compiledWithSchema = feJson.toSqlWhere(reltab.DuckDBDialect, evtxSchema);
    assert.ok(compiledWithSchema.includes("json_valid"), compiledWithSchema);
    assert.ok(compiledWithSchema.includes("json_extract_string"), compiledWithSchema);
    assert.ok(compiledWithSchema.includes('$."TargetUserSid"'), compiledWithSchema);

    // Literal dotted column remains plain identifier
    const feLiteral = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("user.name"), reltab.constVal("alice")),
    ]);
    assert.strictEqual(
      feLiteral.toSqlWhere(reltab.DuckDBDialect, evtxSchema),
      "\"user.name\"='alice'"
    );

    // Numeric EQ and GT on JSON subkey
    const feNum = new reltab.FilterExp("AND", [
      new reltab.BinRelExp("EQ", reltab.col("payload_json.Port"), reltab.constVal(443)),
      new reltab.BinRelExp("GT", reltab.col("payload_json.Port"), reltab.constVal(100)),
    ]);
    const sqlNum = feNum.toSqlWhere(reltab.DuckDBDialect, evtxSchema);
    assert.ok(sqlNum.includes("='443'"), `Numeric EQ on JSON must quote string: ${sqlNum}`);
    assert.ok(sqlNum.includes("TRY_CAST("), `Numeric GT on JSON must TRY_CAST: ${sqlNum}`);

    // Backwards compatibility without schema arg
    const feOr = reltab.or()
      .eq(reltab.col("id"), reltab.constVal(1))
      .eq(reltab.col("id"), reltab.constVal(2));
    assert.strictEqual(feOr.toSqlWhere(reltab.DuckDBDialect), '"id"=1 OR "id"=2');
  });

  // SECTION 4: UI Component Tests (BottomHintsBar & FilterEditorRow)
  console.log(`\n${BOLD}${YELLOW}--- SECTION 4: BottomHintsBar Chip & FilterEditorRow Tests ---${RESET}`);

  await asyncTest("4.1 BottomHintsBar renders crisp .pulex-filter-chip for single JSON filter and clears on click", async () => {
    const { BottomHintsBar } = require(path.resolve(WORKSPACE_ROOT, "src/components/BottomHintsBar.tsx"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
    const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
    const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

    await withDomShim(async ({ container, render, click }) => {
      const fe = new reltab.FilterExp("AND", [
        new reltab.BinRelExp(
          "EQ",
          reltab.col("payload_json.TargetUserSid"),
          reltab.constVal("S-1-0-0")
        ),
      ]);
      const vp = new ViewParams({ displayColumns: ["RecordID", "EventID"], filterExp: fe });
      const vs = new ViewState({
        dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\Security.evtx" }, path: ["."] },
        baseSchema: evtxSchema,
        viewParams: vp,
        initialViewParams: vp,
        queryView: { rowCount: 1, baseRowCount: 100, filterRowCount: 1 },
      });
      const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
      let toggleCalls = 0;

      render(
        React.createElement(BottomHintsBar, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          onToggleFilter: () => {
            toggleCalls += 1;
          },
        })
      );

      const chip = container.querySelector(".pulex-filter-chip");
      assert.ok(chip, "BottomHintsBar must render .pulex-filter-chip");
      assert.strictEqual(chip.getAttribute("title"), "payload_json.TargetUserSid = S-1-0-0");

      const fieldEl = chip.querySelector(".pulex-filter-chip-field");
      const opEl = chip.querySelector(".pulex-filter-chip-op");
      const valEl = chip.querySelector(".pulex-filter-chip-val");
      assert.strictEqual(fieldEl?.textContent, "TargetUserSid");
      assert.strictEqual(opEl?.textContent, "=");
      assert.strictEqual(valEl?.textContent, "S-1-0-0");
      assert.strictEqual(
        chip.textContent.includes('"payload_json.TargetUserSid"'),
        false,
        "Filter chip must not display ugly raw SQL quotes"
      );

      const chipBody = chip.querySelector(".pulex-filter-chip-body");
      click(chipBody);
      assert.strictEqual(toggleCalls, 1, "Clicking filter chip body must toggle filter drawer");

      const clearBtn = chip.querySelector(".pulex-filter-chip-clear");
      assert.ok(clearBtn, "Filter chip must include clear button");
      click(clearBtn);

      const updatedState = oneref.mutableGet(stateRef);
      const updatedFe = updatedState.viewState?.viewParams?.filterExp;
      assert.strictEqual(
        updatedFe?.opArgs?.length || 0,
        0,
        "Clicking .pulex-filter-chip-clear must clear active filterExp"
      );
    });
  });

  await asyncTest("4.2 FilterEditorRow renders synthesized TargetUserSid (payload_json) option for virtual JSON field", async () => {
    const { FilterEditorRow } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditorRow.tsx"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
    const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
    const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

    await withDomShim(async ({ container, render }) => {
      const vp = new ViewParams({ displayColumns: ["RecordID", "EventID"] });
      const vs = new ViewState({
        dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\Security.evtx" }, path: ["."] },
        baseSchema: evtxSchema,
        viewParams: vp,
        initialViewParams: vp,
      });
      const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
      const rule = new reltab.BinRelExp(
        "EQ",
        reltab.col("payload_json.TargetUserSid"),
        reltab.constVal("S-1-0-0")
      );

      render(
        React.createElement(FilterEditorRow, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema: evtxSchema,
          relExp: rule,
          rowId: "test-row-1",
          onDeleteRow: () => {},
          onUpdate: () => {},
        })
      );

      const colSelectWrap = container.querySelector(".filter-row-col-select");
      assert.ok(colSelectWrap, "FilterEditorRow must render .filter-row-col-select");
      assert.ok(
        colSelectWrap.textContent.includes("TargetUserSid"),
        `Column selector must show synthesized TargetUserSid label, got: ${colSelectWrap.textContent}`
      );
      assert.ok(
        colSelectWrap.textContent.includes("(payload_json)") &&
          colSelectWrap.textContent.includes("JSON"),
        `Column selector must indicate (payload_json) + JSON tag, got: ${colSelectWrap.textContent}`
      );
      const valInput = container.querySelector(".filter-editor-value");
      assert.strictEqual(valInput?.value ?? valInput?.getAttribute("value"), "S-1-0-0");
    });
  });

  // SECTION 5: AppPane Error Banner Flow, Opaque Surfaces, LESS & Language Gates
  console.log(`\n${BOLD}${YELLOW}--- SECTION 5: AppPane Error Banner, Opaque Surfaces & LESS Gates ---${RESET}`);

  test("5.1 AppPane.tsx renders .pulex-query-error-banner in normal flex flow and suppresses duplicate toast", () => {
    const appPaneSrc = readRel("src/components/AppPane.tsx");
    assert.ok(
      appPaneSrc.includes('className="center-workspace-body"'),
      "AppPane.tsx must wrap query error banner + grid-and-detail-container in .center-workspace-body"
    );
    const bannerIdx = appPaneSrc.indexOf('className="pulex-query-error-banner"');
    assert.ok(bannerIdx !== -1, "AppPane.tsx must render .pulex-query-error-banner");
    const bannerSlice = appPaneSrc.slice(bannerIdx, bannerIdx + 350);
    assert.strictEqual(
      bannerSlice.includes('position: "absolute"'),
      false,
      "AppPane.tsx query error banner must NOT use position: absolute over grid headers"
    );
    assert.ok(
      appPaneSrc.includes("hasActiveInlineErrorSurfaceRef") &&
        appPaneSrc.includes("formatQueryError"),
      "AppPane.tsx must suppress duplicate error toast when inline banner is active and use formatQueryError"
    );
    assert.ok(
      appPaneSrc.includes("Retry query") &&
        appPaneSrc.includes("Edit filter") &&
        appPaneSrc.includes("Dismiss"),
      "AppPane.tsx query error banner must keep Retry query, Edit filter, Dismiss actions"
    );
  });

  await asyncTest("5.2 LESS stylesheets compile cleanly with opaque error banner & clean filter chip styles", async () => {
    const tuiTokensSrc = readRel("less/tuiTokens.less");
    const filterEditorLess = readRel("less/filterEditor.less");
    const footerLess = readRel("less/footer.less");
    const tadLess = readRel("less/tadviewer.less");

    assert.ok(
      tuiTokensSrc.includes("#fef2f2") &&
        tuiTokensSrc.includes("#2c1518") &&
        !tuiTokensSrc.includes("background-color: var(--pulex-status-danger-soft, rgba(220, 38, 38, 0.08))"),
      "less/tuiTokens.less .pulex-query-error-banner must use opaque light/dark backgrounds"
    );
    assert.ok(
      filterEditorLess.includes("#fef2f2") && filterEditorLess.includes("#2c1518"),
      "less/filterEditor.less .filter-editor-error-banner must use opaque light/dark backgrounds"
    );
    assert.ok(
      footerLess.includes(".pulex-filter-chip") && footerLess.includes(".pulex-filter-chip-clear"),
      "less/footer.less must define .pulex-filter-chip styles"
    );
    assert.ok(
      tadLess.includes(".center-workspace-body"),
      "less/tadviewer.less must define .center-workspace-body"
    );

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
    const compiledTokens = await less.render(`${tuiTokensSrc}\n${footerLess}\n${filterEditorLess}`);
    assert.ok(compiledTokens.css.length > 0, "LESS compilation must produce CSS");
    const compiledTad = await less.render(tadLess, {
      filename: path.resolve(WORKSPACE_ROOT, "less/tadviewer.less"),
      plugins: [tildePlugin],
    });
    assert.ok(compiledTad.css.includes(".center-workspace-body"), "Compiled tadviewer.less must include .center-workspace-body");
  });

  test("5.3 English-only public language hygiene on all touched frontend/test files", () => {
    const vnRegex = new RegExp(
      "[\\u00C0-\\u00C3\\u00C8-\\u00CA\\u00CC-\\u00CD\\u00D2-\\u00D5\\u00D9-\\u00DA\\u00DD" +
        "\\u00E0-\\u00E3\\u00E8-\\u00EA\\u00EC-\\u00ED\\u00F2-\\u00F5\\u00F9-\\u00FA\\u00FD" +
        "\\u0102\\u0103\\u0110\\u0111\\u0128\\u0129\\u0168\\u0169\\u01A0\\u01A1\\u01AF\\u01B0" +
        "\\u1EA0-\\u1EF9]"
    );
    for (const rel of [
      "src/utils/filterSummary.ts",
      "src/utils/formatQueryError.ts",
      "src/components/BottomHintsBar.tsx",
      "src/components/FilterEditorRow.tsx",
      "src/components/FilterEditor.tsx",
      "src/components/AppPane.tsx",
      "tests/test_filter_json_and_ui.js",
    ]) {
      const content = readRel(rel);
      assert.strictEqual(vnRegex.test(content), false, `Found Vietnamese diacritics in ${rel}`);
    }
  });

  await asyncTest("5.4 FilterEditor removes bottom SQL/Matched footer bar and displays compact latency beside Clear trash button", async () => {
    const { FilterEditor } = require(path.resolve(WORKSPACE_ROOT, "src/components/FilterEditor.tsx"));
    const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
    const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
    const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));

    await withDomShim(async ({ container, render }) => {
      const vp = new ViewParams({ displayColumns: ["RecordID", "EventID"] });
      const vs = new ViewState({
        dsPath: { sourceId: { providerName: "localfs", resourceId: "C:\\Cases\\Security.evtx" }, path: ["."] },
        baseSchema: evtxSchema,
        viewParams: vp,
        initialViewParams: vp,
      });
      const stateRef = oneref.mkRef(new AppState({ initialized: true, viewState: vs }));
      const activeFE = new reltab.FilterExp("AND", [
        new reltab.BinRelExp("EQ", reltab.col("EventID"), reltab.constVal(4624)),
      ]);

      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema: evtxSchema,
          filterExp: activeFE,
          liveUpdate: false,
          onToggleLiveUpdate: () => {},
          onQueryChange: () => {},
          onCancel: () => {},
          onApply: () => {},
          onDone: () => {},
        })
      );

      assert.strictEqual(container.querySelector(".filter-editor-footer"), null, "Removed .filter-editor-footer must not render");
      assert.strictEqual(container.querySelector(".sql-preview-wrap"), null, "Removed .sql-preview-wrap must not render");
      assert.strictEqual(container.querySelector(".filter-stats"), null, "Removed .filter-stats must not render");
      assert.strictEqual(container.textContent.includes("Matched:"), false, "Rendered FilterEditor must not include Matched:");
      assert.strictEqual(container.textContent.includes("SQL:WHERE"), false, "Rendered FilterEditor must not include SQL: WHERE preview");

      const toolbarRight = container.querySelector(".filter-toolbar-right");
      assert.ok(toolbarRight, "FilterEditor must render .filter-toolbar-right");
      const latencyEl = toolbarRight.querySelector(".filter-toolbar-latency");
      const clearBtn = toolbarRight.querySelector(".filter-btn-clear");
      assert.ok(latencyEl, "Active filter must render .filter-toolbar-latency inside .filter-toolbar-right");
      assert.ok(clearBtn, "Toolbar right must render .filter-btn-clear");

      const latencyText = (latencyEl.textContent || "").trim();
      assert.match(latencyText, /^\d+(\.\d+)?(ms|s)$/, `Compact latency text must match numeric ms/s, got: ${latencyText}`);
      assert.ok(
        (latencyEl.getAttribute("aria-label") || "").includes("Query latency"),
        "Latency indicator must carry an accessible Query latency aria-label"
      );

      const children = toolbarRight.children;
      const latIdx = children.indexOf(latencyEl);
      const clrIdx = children.indexOf(clearBtn);
      assert.ok(latIdx !== -1 && clrIdx !== -1 && clrIdx === latIdx + 1, ".filter-toolbar-latency must sit immediately before .filter-btn-clear");

      render(
        React.createElement(FilterEditor, {
          appState: oneref.mutableGet(stateRef),
          stateRef,
          schema: evtxSchema,
          filterExp: new reltab.FilterExp(),
          liveUpdate: false,
          onToggleLiveUpdate: () => {},
          onQueryChange: () => {},
          onCancel: () => {},
          onApply: () => {},
          onDone: () => {},
        })
      );

      assert.strictEqual(
        container.querySelector(".filter-toolbar-latency"),
        null,
        "Empty filter must not render .filter-toolbar-latency"
      );
    });

    const filterEditorLess = readRel("less/filterEditor.less");
    assert.ok(filterEditorLess.includes(".filter-toolbar-latency"), "less/filterEditor.less must define .filter-toolbar-latency");
    assert.ok(
      filterEditorLess.includes(".bp4-dark .filter-toolbar-latency") &&
        filterEditorLess.includes(".toad-dark .filter-toolbar-latency"),
      "less/filterEditor.less must define dark-theme rules for .filter-toolbar-latency"
    );
    assert.strictEqual(filterEditorLess.includes(".filter-editor-footer"), false, "less/filterEditor.less must remove .filter-editor-footer");
    assert.strictEqual(filterEditorLess.includes(".sql-preview-wrap"), false, "less/filterEditor.less must remove .sql-preview-wrap");
  });

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(
    `${BOLD}Filter JSON & UI Suite: ${GREEN}${passCount} Passed${RESET}, ${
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
    console.error("Fatal error in test_filter_json_and_ui:", err);
    process.exit(1);
  });
}

module.exports = { runTests };
