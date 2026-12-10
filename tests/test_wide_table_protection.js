/**
 * test_wide_table_protection.js
 *
 * Unit tests for R3-R5 Wide-Table Protection & Laptop Peak Protection:
 * 1. PagedDataView: isPartialCache clamping getLength() (zero blank rows), boundary checks, and withPage().
 * 2. PivotRequester & view_planner.rs: Rust single-source-of-truth column projection, 200-col cap, and buildViewRequest delegation.
 * 3. MultipleLoadingManager: estimateTableRepBytes & byte-budget LRU eviction (<= 48 MB total, <= 12 entries, skip > 16 MB).
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const WORKSPACE_ROOT = path.resolve(__dirname, "..");

const ALIAS_MAP = {
  reltab: path.resolve(WORKSPACE_ROOT, "packages/reltab/src/reltab.ts"),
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

const reltab = require("reltab");
const arrow = require("@apache-arrow/es2015-cjs");
const oneref = require("oneref");
const { AppState } = require(path.resolve(WORKSPACE_ROOT, "src/AppState.ts"));
const { ViewState } = require(path.resolve(WORKSPACE_ROOT, "src/ViewState.ts"));
const { QueryView } = require(path.resolve(WORKSPACE_ROOT, "src/QueryView.ts"));
const { PagedDataView } = require(path.resolve(WORKSPACE_ROOT, "src/PagedDataView.ts"));
const { ViewParams } = require(path.resolve(WORKSPACE_ROOT, "src/ViewParams.ts"));
const PivotRequesterMod = require(path.resolve(WORKSPACE_ROOT, "src/PivotRequester.ts"));
const { PivotRequester } = PivotRequesterMod;
const {
  MultipleLoadingManager,
  MAX_FIRST_PAGE_CACHE_BYTES,
  MAX_SINGLE_CACHE_ENTRY_BYTES,
  MAX_FIRST_PAGE_CACHE_ENTRIES,
  estimateTableRepBytes,
} = require(path.resolve(WORKSPACE_ROOT, "src/MultipleLoadingManager.ts"));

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
    console.log(`  ${GREEN}✔ [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✖ [FAIL]${RESET} ${name}`);
    console.error(`     ${err.stack || err.message}`);
    failCount++;
  }
}

function makeSchema(colNames) {
  const intType = reltab.DuckDBDialect.coreColumnTypes.integer.sqlTypeName;
  const strType = reltab.DuckDBDialect.coreColumnTypes.string.sqlTypeName;
  const meta = {};
  for (let i = 0; i < colNames.length; i++) {
    const c = colNames[i];
    meta[c] = {
      displayName: `Display_${c}`,
      columnType: c === "Rec" ? intType : strType,
    };
  }
  return new reltab.Schema(reltab.DuckDBDialect, colNames, meta);
}

function makeRows(count, colNames) {
  const rows = new Array(count);
  for (let i = 0; i < count; i++) {
    const r = {
      _isLeaf: true,
      _depth: 0,
      _pivot: "",
      _isOpen: false,
    };
    for (let c = 0; c < colNames.length; c++) {
      r[colNames[c]] = `v_${i}_${c}`;
    }
    rows[i] = r;
  }
  return rows;
}

function makeSizedTableRep(cols, rowCount, charsPerCell) {
  const schema = makeSchema(cols);
  const cellPayload = "x".repeat(charsPerCell);
  const rowData = new Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    const row = {};
    for (let c = 0; c < cols.length; c++) {
      row[cols[c]] = cellPayload;
    }
    rowData[i] = row;
  }
  return new reltab.TableRep(schema, rowData);
}

async function runWideTableProtectionTests() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}       PULEX WIDE-TABLE & LAPTOP PEAK PROTECTION UNIT TESTS          ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  const mgr = MultipleLoadingManager.getInstance();

  try {
    console.log(`${BOLD}${YELLOW}--- SECTION 1: PagedDataView Partial Cache Clamping ---${RESET}`);

    test("1.1 isPartialCache=true clamps getLength() to 100 with zero blank null rows", () => {
      const schema = makeSchema(["colA", "colB"]);
      const rawData = makeRows(100, ["colA", "colB"]);
      const pdv = new PagedDataView(schema, 50000, 0, rawData, 1, 1000, true);

      assert.strictEqual(pdv.getLength(), 100);
      assert.ok(pdv.getItem(0) !== null);
      assert.strictEqual(pdv.getItem(0).colA, "v_0_0");
      assert.ok(pdv.getItem(99) !== null);
      assert.strictEqual(pdv.getItem(99).colA, "v_99_0");
      assert.strictEqual(pdv.getItem(100), null);
      assert.strictEqual(pdv.getItem(-1), null);
    });

    test("1.2 withPage() preserves isPartialCache and handles page 2 overlap boundaries", () => {
      const schema = makeSchema(["colA"]);
      const raw100 = makeRows(100, ["colA"]);
      const pdv1 = new PagedDataView(schema, 50000, 0, raw100, 1, 1000, true);
      const pdv1Page2 = pdv1.withPage(2);

      assert.strictEqual(pdv1Page2.isPartialCache, true);
      assert.strictEqual(pdv1Page2.currentPage, 2);
      assert.strictEqual(pdv1Page2.getLength(), 0);
      assert.strictEqual(pdv1Page2.getItem(0), null);

      const raw1250 = makeRows(1250, ["colA"]);
      const pdv2 = new PagedDataView(schema, 50000, 0, raw1250, 1, 1000, true);
      const pdv2Page2 = pdv2.withPage(2);

      assert.strictEqual(pdv2Page2.isPartialCache, true);
      assert.strictEqual(pdv2Page2.getLength(), 250);
      assert.strictEqual(pdv2Page2.getItem(0).colA, "v_1000_0");
      assert.strictEqual(pdv2Page2.getItem(249).colA, "v_1249_0");
      assert.strictEqual(pdv2Page2.getItem(250), null);
    });

    test("1.3 isPartialCache=false retains full nominal page length", () => {
      const schema = makeSchema(["colA"]);
      const rawData = makeRows(100, ["colA"]);
      const pdv = new PagedDataView(schema, 50000, 0, rawData, 1, 1000, false);

      assert.strictEqual(pdv.getLength(), 1000);
      assert.ok(pdv.getItem(99) !== null);
      assert.strictEqual(pdv.getItem(100), null);
    });

    console.log(`\n${BOLD}${YELLOW}--- SECTION 2: Rust view_planner Delegation & Wide-Table Request Contract ---${RESET}`);

    test("2.1 PivotRequester removes duplicate JS projection helpers and delegates wide-table planning to Rust view_planner", () => {
      assert.strictEqual(
        PivotRequesterMod.computeProjectedColumns,
        undefined,
        "computeProjectedColumns must be removed from PivotRequester.ts"
      );
      assert.strictEqual(
        PivotRequesterMod.buildPrunedSchema,
        undefined,
        "buildPrunedSchema must be removed from PivotRequester.ts"
      );
      assert.strictEqual(
        PivotRequesterMod.findBestTimeColumn,
        undefined,
        "findBestTimeColumn must be removed from PivotRequester.ts"
      );

      const plannerRs = fs.readFileSync(
        path.resolve(WORKSPACE_ROOT, "src-tauri/src/engine/view_planner.rs"),
        "utf8"
      );
      assert.ok(plannerRs.includes("pub const MAX_VISIBLE_DISPLAY_COLS: usize = 200;"));
      assert.ok(plannerRs.includes("pub const WIDE_TABLE_AUTOSORT_COL_LIMIT: usize = 200;"));
      assert.ok(plannerRs.includes("pub fn compute_projected_columns("));
      assert.ok(plannerRs.includes("pub fn build_pruned_schema("));
    });

    await (async () => {
      const prevMock = globalThis.__tauriMockInvoke;
      const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
      const prevWindow = globalThis.window;
      const fetchRequests = [];
      try {
        const allCols = [];
        for (let i = 0; i < 260; i++) {
          allCols.push(`col_${String(i).padStart(4, "0")}`);
        }
        allCols.push("Rec");
        const baseSchema = makeSchema(allCols);
        const vp = new ViewParams({
          displayColumns: ["col_0250", "col_0010", "col_0150"],
          vpivots: ["col_0080"],
          pivotLeafColumn: "col_0040",
          sortKey: [["col_0120", false]],
        });
        const baseQuery = reltab.tableQuery("tbl_wide_rust");
        const tbl = new arrow.Table({
          col_0010: arrow.vectorFromArray(["a"], new arrow.Utf8()),
        });
        const metaMap = new Map([
          ["toadSchema", JSON.stringify(makeSchema(["col_0010"]).toJSON())],
          [
            "pulexViewMeta",
            JSON.stringify({
              baseRowCount: 1,
              filterRowCount: 1,
              totalRowCount: 1,
              effectiveSortKey: [["col_0120", false]],
              projectedCols: ["col_0010", "col_0040", "col_0080", "col_0120", "col_0150", "col_0250", "Rec"],
              offset: 0,
              limit: 1,
              currentPage: 1,
              pageSize: 1000,
              isPartialCache: false,
            }),
          ],
        ]);
        const ipcBytes = arrow.tableToIPC(new arrow.Table(new arrow.Schema(tbl.schema.fields, metaMap), tbl.batches), "stream");

        globalThis.window = { setInterval, clearInterval, setTimeout, clearTimeout, dispatchEvent: () => {} };
        globalThis.__tauriMockInvoke = async (cmd, args) => {
          if (cmd === "pulex:fetch_view_page") {
            fetchRequests.push(args);
            return ipcBytes;
          }
          return {};
        };

        const mockDbc = Object.create(reltab.RemoteDataSourceConnection.prototype);
        mockDbc.sourceId = { providerName: "localfs", resourceId: "wide.csv" };
        mockDbc.tconn = {};

        const stateRef = oneref.mkRef(
          new AppState({
            viewState: new ViewState({
              dbc: mockDbc,
              dsPath: { sourceId: { providerName: "localfs", resourceId: "wide.csv" }, path: ["."] },
              baseQuery,
              baseSchema,
              viewParams: vp,
              initialViewParams: vp,
              currentPage: 1,
              pageSize: 1000,
            }),
          })
        );

        const pr = new PivotRequester(stateRef);
        await pr.pendingQueryRequest;
        const vsOut = oneref.mutableGet(stateRef).viewState;
        if (vsOut?.loadingTimer?.running) vsOut.loadingTimer.stop();

        let err = null;
        try {
          assert.strictEqual(fetchRequests.length, 1, "Expected 1 pulex:fetch_view_page request");
          const req = fetchRequests[0];
          assert.deepStrictEqual(req.displayColumns, ["col_0250", "col_0010", "col_0150"]);
          assert.deepStrictEqual(req.vpivots, ["col_0080"]);
          assert.strictEqual(req.pivotLeafColumn, "col_0040");
          assert.deepStrictEqual(req.sortKey, [["col_0120", false]]);
          assert.strictEqual(req.currentPage, 1);
          assert.strictEqual(req.pageSize, 1000);
          console.log(`  ${GREEN}✔ [PASS]${RESET} 2.2 PivotRequester forwards wide displayColumns, vpivots, pivotLeafColumn, and sortKey to pulex:fetch_view_page`);
          passCount++;
        } catch (e) {
          err = e;
        }
        if (err) {
          console.error(`  ${RED}✖ [FAIL]${RESET} 2.2 PivotRequester forwards wide displayColumns, vpivots, pivotLeafColumn, and sortKey to pulex:fetch_view_page`);
          console.error(`     ${err.stack || err.message}`);
          failCount++;
        }
      } finally {
        if (prevMock === undefined) delete globalThis.__tauriMockInvoke;
        else globalThis.__tauriMockInvoke = prevMock;
        if (!hadWindow) delete globalThis.window;
        else globalThis.window = prevWindow;
      }
    })();

    console.log(`\n${BOLD}${YELLOW}--- SECTION 3: MultipleLoadingManager Byte-Budget LRU Cache ---${RESET}`);

    test("3.1 Cache budget constants match specification (48 MB / 16 MB / 12 entries)", () => {
      assert.strictEqual(MAX_FIRST_PAGE_CACHE_BYTES, 48 * 1024 * 1024);
      assert.strictEqual(MAX_SINGLE_CACHE_ENTRY_BYTES, 16 * 1024 * 1024);
      assert.strictEqual(MAX_FIRST_PAGE_CACHE_ENTRIES, 12);
    });

    test("3.2 Skips single entry > 16 MB and purges stale prior entry for same key", () => {
      mgr.clearFirstPageCache();

      const cols = ["c0", "c1"];
      const smallRep = makeSizedTableRep(cols, 10, 100);
      assert.ok(estimateTableRepBytes(smallRep) > 0);
      assert.strictEqual(estimateTableRepBytes(new reltab.TableRep(makeSchema(cols), [])), 0);

      mgr.setFirstPageCache("C:\\logs\\huge.csv", {
        tableName: "tbl_small",
        schema: smallRep.schema,
        fullSchema: smallRep.schema,
        tableRep: smallRep,
        totalRowCount: 10,
        pageSize: 1000,
        bufferPages: 1,
        cachedAt: 1000,
      });
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\huge.csv"), true);

      // 1000 rows * 2 cols * (4500 chars * 2 bytes + 24) ~= 18.05 MB > 16 MB
      const hugeRep = makeSizedTableRep(cols, 1000, 4500);
      const hugeBytes = estimateTableRepBytes(hugeRep);
      assert.ok(
        hugeBytes > MAX_SINGLE_CACHE_ENTRY_BYTES,
        `Expected hugeBytes (${hugeBytes}) > 16 MB`
      );

      mgr.setFirstPageCache("C:\\logs\\huge.csv", {
        tableName: "tbl_huge",
        schema: hugeRep.schema,
        fullSchema: hugeRep.schema,
        tableRep: hugeRep,
        totalRowCount: 1000,
        pageSize: 1000,
        bufferPages: 1,
        cachedAt: 2000,
      });
      assert.strictEqual(
        mgr.hasFirstPageCache("C:\\logs\\huge.csv"),
        false,
        "Oversized entry must be skipped and purge any stale entry at that key"
      );
    });

    test("3.3 Enforces <= 48 MB total byte budget via oldest-cachedAt LRU eviction", () => {
      mgr.clearFirstPageCache();

      // Each entry: 1000 rows * 2 cols * (2500 chars * 2 + 24) + 64 ~= 10.11 MB
      const cols = ["c0", "c1"];
      const rep10MB = makeSizedTableRep(cols, 1000, 2500);
      const entryBytes = estimateTableRepBytes(rep10MB);
      assert.ok(
        entryBytes > 9 * 1024 * 1024 && entryBytes < 12 * 1024 * 1024,
        `Unexpected ~10MB estimate: ${entryBytes}`
      );

      for (let i = 1; i <= 6; i++) {
        mgr.setFirstPageCache(`C:\\logs\\file_${i}.csv`, {
          tableName: `tbl_${i}`,
          schema: rep10MB.schema,
          fullSchema: rep10MB.schema,
          tableRep: rep10MB,
          totalRowCount: 1000,
          pageSize: 1000,
          bufferPages: 1,
          cachedAt: i * 1000,
        });
      }

      // 4 * ~10.11 MB = ~40.44 MB <= 48 MB; 5 entries would exceed 48 MB
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\file_1.csv"), false);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\file_2.csv"), false);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\file_3.csv"), true);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\file_4.csv"), true);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\file_5.csv"), true);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\file_6.csv"), true);

      // Verify total cached bytes <= 48 MB via internal map inspection
      let totalBytes = 0;
      for (const entry of mgr.firstPageCache.values()) {
        totalBytes += entry.estimatedBytes || estimateTableRepBytes(entry.tableRep);
      }
      assert.ok(
        totalBytes <= MAX_FIRST_PAGE_CACHE_BYTES,
        `Total cache bytes (${totalBytes}) exceeded 48 MB (${MAX_FIRST_PAGE_CACHE_BYTES})`
      );
    });

    test("3.4 Enforces <= 12 max entry count cap even when bytes are small", () => {
      mgr.clearFirstPageCache();

      const cols = ["c0"];
      const smallRep = makeSizedTableRep(cols, 50, 20);

      for (let i = 1; i <= 15; i++) {
        mgr.setFirstPageCache(`C:\\logs\\small_${i}.csv`, {
          tableName: `tbl_small_${i}`,
          schema: smallRep.schema,
          fullSchema: smallRep.schema,
          tableRep: smallRep,
          totalRowCount: 50,
          pageSize: 1000,
          bufferPages: 1,
          cachedAt: i * 100,
        });
      }

      assert.strictEqual(mgr.firstPageCache.size, MAX_FIRST_PAGE_CACHE_ENTRIES);
      for (let i = 1; i <= 3; i++) {
        assert.strictEqual(
          mgr.hasFirstPageCache(`C:\\logs\\small_${i}.csv`),
          false,
          `Oldest entry small_${i}.csv should be evicted`
        );
      }
      for (let i = 4; i <= 15; i++) {
        assert.strictEqual(
          mgr.hasFirstPageCache(`C:\\logs\\small_${i}.csv`),
          true,
          `Recent entry small_${i}.csv should remain cached`
        );
      }
    });

    test("3.5 getFirstPageCache() refreshes LRU timestamp so accessed entries survive eviction", () => {
      mgr.clearFirstPageCache();

      const cols = ["c0", "c1"];
      const rep10MB = makeSizedTableRep(cols, 1000, 2500);
      const pastBase = Date.now() - 100_000;

      for (let i = 1; i <= 4; i++) {
        mgr.setFirstPageCache(`C:\\logs\\lru_${i}.csv`, {
          tableName: `tbl_lru_${i}`,
          schema: rep10MB.schema,
          fullSchema: rep10MB.schema,
          tableRep: rep10MB,
          totalRowCount: 1000,
          pageSize: 1000,
          bufferPages: 1,
          cachedAt: pastBase + i * 1000,
        });
      }

      // Access lru_1 so its cachedAt refreshes to Date.now() (> lru_2..lru_4)
      const hit = mgr.getFirstPageCache("C:\\logs\\lru_1.csv");
      assert.ok(hit !== undefined);

      // Insert a 5th ~10 MB entry; total would be ~50 MB > 48 MB, so oldest unaccessed (lru_2) must be evicted
      mgr.setFirstPageCache("C:\\logs\\lru_5.csv", {
        tableName: "tbl_lru_5",
        schema: rep10MB.schema,
        fullSchema: rep10MB.schema,
        tableRep: rep10MB,
        totalRowCount: 1000,
        pageSize: 1000,
        bufferPages: 1,
        cachedAt: Date.now() + 1000,
      });

      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\lru_1.csv"), true, "Recently accessed lru_1 must survive");
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\lru_2.csv"), false, "Least-recently-used lru_2 must be evicted");
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\lru_3.csv"), true);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\lru_4.csv"), true);
      assert.strictEqual(mgr.hasFirstPageCache("C:\\logs\\lru_5.csv"), true);
    });
  } finally {
    mgr.clearFirstPageCache();
    mgr.stopPollingLoop();
  }

  console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(`${BOLD}Wide-Table Protection Suite: ${GREEN}${passCount} Passed${RESET}, ${failCount === 0 ? GREEN : RED}${failCount} Failed${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runWideTableProtectionTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { runWideTableProtectionTests };
