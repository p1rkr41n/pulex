import * as reltab from "reltab";
import { PagedDataView, DataRow } from "./PagedDataView";
import { ViewParams } from "./ViewParams";
import { AppState } from "./AppState";
import { QueryView } from "./QueryView";
import {
  DataSourceConnection,
  getColumnHistogramMap,
  ColumnHistogramMap,
} from "reltab"; // eslint-disable-line

import * as oneref from "oneref"; // eslint-disable-line
import { mutableGet, addStateChangeListener } from "oneref";

import * as paging from "./paging";
import * as util from "./util";
import { ViewState } from "./ViewState";
import { Timer, TimerUpdater } from "./Timer";
import { getHostBridge } from "host-bridge";

// Configurable maximum row count eligible for automatic `ORDER BY timeCol DESC` on open.
// Default: 500,000 rows (0 = disabled, -1 = always enabled). Prevents 15-25s full-table sort stalls on 40GB datasets.
let autoSortMaxRowsThreshold: number = 500_000;

export const setAutoSortMaxRows = (maxRows: number): void => {
  if (typeof maxRows === "number" && Number.isFinite(maxRows)) {
    autoSortMaxRowsThreshold = Math.trunc(maxRows);
  }
};

export const getAutoSortMaxRows = (): number => autoSortMaxRowsThreshold;

const WIDE_TABLE_AUTOSORT_COL_LIMIT = 200;
const AUTOSORT_MAX_CELL_BUDGET = 10_000_000;
const ADAPTIVE_CELL_BUDGET = 250_000;

export function computeProjectedColumns(
  baseSchema: reltab.Schema,
  viewParams: ViewParams,
  effectiveSortKey: [string, boolean][] | undefined
): string[] {
  const wanted = new Set<string>();
  const displayCols =
    viewParams.displayColumns && viewParams.displayColumns.length > 0
      ? viewParams.displayColumns
      : baseSchema.columns.slice(0, 100);
  for (const c of displayCols) {
    if (baseSchema.hasColumn(c)) wanted.add(c);
  }
  for (const c of viewParams.vpivots || []) {
    if (baseSchema.hasColumn(c)) wanted.add(c);
  }
  if (
    viewParams.pivotLeafColumn &&
    baseSchema.hasColumn(viewParams.pivotLeafColumn)
  ) {
    wanted.add(viewParams.pivotLeafColumn);
  }
  for (const [sortCol] of effectiveSortKey || []) {
    if (baseSchema.hasColumn(sortCol)) wanted.add(sortCol);
  }
  if (baseSchema.hasColumn("Rec")) {
    wanted.add("Rec");
  }
  const seen = new Set<string>();
  return baseSchema.columns.filter((c) => {
    if (!wanted.has(c) || seen.has(c)) return false;
    seen.add(c);
    return true;
  });
}

export function buildPrunedSchema(
  baseSchema: reltab.Schema,
  projectedCols: string[]
): reltab.Schema {
  const prunedMeta: reltab.ColumnMetaMap = {};
  for (const c of projectedCols) {
    if (baseSchema.columnMetadata && baseSchema.columnMetadata[c]) {
      prunedMeta[c] = baseSchema.columnMetadata[c];
    }
  }
  return new reltab.Schema(baseSchema.dialect, projectedCols, prunedMeta);
}

function computeEffectiveSortKey(
  baseSchema: reltab.Schema,
  viewParams: ViewParams,
  baseRowCount: number
): [string, boolean][] {
  let effectiveSortKey = viewParams.sortKey || [];
  if (effectiveSortKey.length === 0) {
    const projectedCount = Math.max(
      1,
      viewParams.displayColumns?.length || baseSchema.columns.length
    );
    const allowAutoSort =
      baseSchema.columns.length <= WIDE_TABLE_AUTOSORT_COL_LIMIT &&
      (autoSortMaxRowsThreshold < 0 ||
        (autoSortMaxRowsThreshold > 0 &&
          baseRowCount <= autoSortMaxRowsThreshold)) &&
      baseRowCount * projectedCount <= AUTOSORT_MAX_CELL_BUDGET;
    if (allowAutoSort) {
      const timeCol = findBestTimeColumn(baseSchema);
      if (timeCol) {
        effectiveSortKey = [[timeCol, false]]; // DESC sort for deterministic ordering
      }
    }
  }
  return effectiveSortKey;
}

// Error dialogs are handled via IHostBridge.showErrorDialog()
/**
 * Use ViewParams to construct a PagedDataView for use with
 * SlickGrid from reltab.TableRep
 */

const mkDataView = (
  viewParams: ViewParams,
  rowCount: number,
  offset: number,
  tableData: reltab.TableRep,
  currentPage: number = 1,
  pageSize: number = 1000,
  isPartialCache: boolean = false
): PagedDataView => {
  const nPivots = viewParams.vpivots.length;
  const flatNoRoot = nPivots === 0 && !viewParams.showRoot;

  // Lazy columnar Arrow path: zero upfront JS row materialization
  if ((tableData as any).arrowTable) {
    return new PagedDataView(
      tableData.schema,
      rowCount,
      offset,
      tableData,
      currentPage,
      pageSize,
      isPartialCache,
      {
        nPivots,
        showRoot: viewParams.showRoot,
        openPaths: viewParams.openPaths,
      }
    );
  }

  const getPath = (dataRow: DataRow, depth: number) => {
    const path: Array<string | null> = [];

    for (let i = 0; i < depth; i++) {
      const pathElem = dataRow["_path" + i] as string | null;
      path.push(pathElem);
    }

    return path;
  };

  const rowData: DataRow[] = [];
  const parentIdStack: number[] = [];

  for (let i = 0; i < tableData.rowData.length; i++) {
    const rowMap: DataRow = tableData.rowData[i] as DataRow;
    const depth = Number(rowMap._depth ?? 0);
    rowMap._depth = depth;
    rowMap._id = i;
    if (flatNoRoot) {
      rowMap._isLeaf = true;
      rowMap._isOpen = false;
      rowMap._parentId = null;
    } else {
      const path = getPath(rowMap, depth);
      rowMap._isOpen = viewParams.openPaths.isOpen(path);
      rowMap._isLeaf = depth > nPivots;
      parentIdStack[depth] = i;
      rowMap._parentId = depth > 0 ? (parentIdStack[depth - 1] ?? null) : null;
    }
    rowData.push(rowMap);
  }

  const outSchema = tableData.schema;
  const dataView = new PagedDataView(
    outSchema,
    rowCount,
    offset,
    rowData,
    currentPage,
    pageSize,
    isPartialCache
  );
  return dataView;
};
export function findBestTimeColumn(baseSchema: reltab.Schema): string | null {
  if (!baseSchema || !baseSchema.columns || baseSchema.columns.length === 0) {
    return null;
  }
  const cols = baseSchema.columns;

  const priorities = [
    /^event[_\s]?time$/i,
    /^time[_\s]?created$/i,
    /^timestamp$/i,
    /^utc[_\s]?time$/i,
    /^date[_\s]?time$/i,
    /^time$/i,
    /^date$/i,
  ];

  for (const regex of priorities) {
    const found = cols.find((c) => regex.test(c));
    if (found) return found;
  }

  for (const c of cols) {
    const lower = c.toLowerCase();
    if (
      lower.includes("eventtime") ||
      lower.includes("timecreated") ||
      lower.includes("timestamp") ||
      lower.includes("datetime")
    ) {
      return c;
    }
  }

  for (const c of cols) {
    try {
      const colType = baseSchema.columnType(c);
      if (colType) {
        if (colType.kind === "timestamp" || colType.kind === "date") {
          return c;
        }
        const sqlName = (colType.sqlTypeName || "").toUpperCase();
        if (
          sqlName.includes("TIMESTAMP") ||
          sqlName.includes("DATE") ||
          sqlName.includes("TIME")
        ) {
          return c;
        }
      }
    } catch {}
  }

  return null;
}

interface PulexViewMeta {
  baseRowCount: number;
  filterRowCount: number;
  totalRowCount: number;
  effectiveSortKey: [string, boolean][];
  projectedCols: string[];
  offset: number;
  limit: number;
  currentPage: number;
  pageSize: number;
  isPartialCache: boolean;
}

function buildEffectiveFilterExp(
  baseSchema: reltab.Schema,
  viewParams: ViewParams
): reltab.FilterExp {
  const baseFilter = viewParams.filterExp || new reltab.FilterExp();
  const omni = (viewParams.omniSearch || "").trim();
  if (!omni) {
    return baseFilter;
  }
  const searchableCols = (baseSchema?.columns || []).filter(
    (c) => !c.startsWith("_") && c !== "Rec"
  );
  if (searchableCols.length === 0) {
    return baseFilter;
  }
  const omniRel = new reltab.OmniSearchRelExp(viewParams.omniSearch, searchableCols);
  if (baseFilter.opArgs.length === 0) {
    return new reltab.FilterExp("AND", [omniRel]);
  }
  if (baseFilter.op === "AND") {
    return new reltab.FilterExp("AND", [...baseFilter.opArgs, omniRel]);
  }
  return new reltab.FilterExp("AND", [baseFilter, omniRel]);
}

function canUseTauriViewPlanner(
  dbc: DataSourceConnection | null | undefined
): boolean {
  if (!dbc) return false;
  const bridge = getHostBridge();
  if (
    !bridge ||
    bridge.engineName !== "tauri" ||
    typeof bridge.invokeBinary !== "function"
  ) {
    return false;
  }
  const RemoteCtor = (reltab as any).RemoteDataSourceConnection;
  const isRemoteDbc =
    typeof RemoteCtor === "function"
      ? dbc instanceof RemoteCtor
      : Boolean((dbc as any).sourceId && (dbc as any).tconn);
  if (!isRemoteDbc) return false;
  const hasTauriRuntime =
    (typeof window !== "undefined" &&
      Boolean((window as any).__TAURI__?.core?.invoke)) ||
    typeof (globalThis as any).__tauriMockInvoke === "function";
  return hasTauriRuntime;
}

function propagateDisplayNames(
  baseSchema: reltab.Schema | null | undefined,
  tableRep: reltab.TableRep
): reltab.TableRep {
  if (!baseSchema || !tableRep.schema) return tableRep;
  let nextSchema = tableRep.schema;
  for (const cid of tableRep.schema.columns) {
    const baseDn = baseSchema.displayName(cid);
    if (baseDn && baseDn !== cid) {
      nextSchema = nextSchema.withDisplayName(cid, baseDn);
    }
  }
  if (nextSchema === tableRep.schema) return tableRep;
  if (typeof (tableRep as any).withSchema === "function") {
    return (tableRep as any).withSchema(nextSchema);
  }
  const nextRep = new reltab.TableRep(nextSchema, tableRep.rowData);
  if ((tableRep as any).arrowTable) {
    (nextRep as any).arrowTable = (tableRep as any).arrowTable;
  }
  if ((tableRep as any).arrowByteLength != null) {
    (nextRep as any).arrowByteLength = (tableRep as any).arrowByteLength;
  }
  return nextRep;
}

function buildViewRequest(
  baseQuery: reltab.QueryExp,
  viewParams: ViewParams,
  showRecordCount: boolean,
  currentPage: number = 1,
  pageSize: number = 1000,
  knownFilterRowCount: number | null = null
): Record<string, any> {
  return {
    baseQuery: JSON.parse(JSON.stringify(baseQuery, reltab.safeJsonReplacer)),
    displayColumns: viewParams.displayColumns || [],
    filterExp:
      viewParams.filterExp && viewParams.filterExp.opArgs.length > 0
        ? JSON.parse(
            JSON.stringify(viewParams.filterExp, reltab.safeJsonReplacer)
          )
        : null,
    omniSearch: viewParams.omniSearch || "",
    sortKey: viewParams.sortKey || [],
    vpivots: viewParams.vpivots || [],
    pivotLeafColumn: viewParams.pivotLeafColumn ?? null,
    showRoot: Boolean(viewParams.showRoot),
    showRecordCount: Boolean(showRecordCount),
    openPaths:
      viewParams.openPaths && typeof viewParams.openPaths.iter === "function"
        ? Array.from(viewParams.openPaths.iter())
        : [],
    aggMap: viewParams.aggMap || {},
    currentPage: currentPage || 1,
    pageSize: pageSize || 1000,
    autoSortMaxRows: getAutoSortMaxRows(),
    knownFilterRowCount:
      typeof knownFilterRowCount === "number" &&
      Number.isFinite(knownFilterRowCount) &&
      knownFilterRowCount >= 0
        ? knownFilterRowCount
        : null,
  };
}

function buildReconstructedQueryView(
  baseQuery: reltab.QueryExp,
  baseSchema: reltab.Schema,
  viewParams: ViewParams,
  showRecordCount: boolean,
  effectiveSortKey: [string, boolean][],
  projectedCols: string[],
  baseRowCount: number,
  filterRowCount: number,
  totalRowCount: number,
  histoMap: ColumnHistogramMap | null,
  currentPage: number = 1,
  pageSize: number = 1000
): QueryView {
  const effectiveFilterExp = buildEffectiveFilterExp(baseSchema, viewParams);
  const filterQuery =
    effectiveFilterExp.opArgs.length > 0
      ? baseQuery.filter(effectiveFilterExp)
      : baseQuery;

  const isPivoted = viewParams.vpivots.length > 0 || Boolean(viewParams.showRoot);
  let query: reltab.QueryExp;
  if (isPivoted) {
    query = filterQuery;
  } else {
    let flatQuery = filterQuery;
    if (showRecordCount && projectedCols.includes("Rec")) {
      flatQuery = flatQuery.extend("Rec", reltab.constVal(1));
    }
    if (projectedCols.length > 0) {
      flatQuery = flatQuery.project(projectedCols);
    }
    if (effectiveSortKey.length > 0) {
      flatQuery = flatQuery.sort(effectiveSortKey);
    }
    query = flatQuery;
  }

  const fullRowQuery = !isPivoted
    ? effectiveSortKey.length > 0
      ? filterQuery.sort(effectiveSortKey)
      : filterQuery
    : null;

  const viewRequest = buildViewRequest(
    baseQuery,
    viewParams,
    showRecordCount,
    currentPage,
    pageSize,
    null
  );

  return new QueryView({
    baseQuery,
    query,
    fullRowQuery,
    histoMap,
    baseRowCount,
    filterRowCount,
    rowCount: totalRowCount,
    viewRequest,
  });
}

async function fetchViewPageViaTauri(
  rt: DataSourceConnection,
  baseQuery: reltab.QueryExp,
  baseSchema: reltab.Schema,
  viewParams: ViewParams,
  showRecordCount: boolean,
  currentPage: number,
  pageSize: number,
  prevQueryView: QueryView | null | undefined,
  onViewQuery?: (
    query: reltab.QueryExp,
    offset?: number,
    limit?: number
  ) => void,
  onViewRowCountResolved?: (
    query: reltab.QueryExp,
    rowCount: number,
    type: "filtered" | "unfiltered" | "view"
  ) => void,
  knownFilterRowCount: number | null = null
): Promise<{
  queryView: QueryView;
  dataView: PagedDataView;
  meta: PulexViewMeta;
} | null> {
  const bridge = getHostBridge();
  const req = buildViewRequest(
    baseQuery,
    viewParams,
    showRecordCount,
    currentPage,
    pageSize,
    knownFilterRowCount
  );

  const u8 = await bridge.invokeBinary("pulex:fetch_view_page", req);
  if (!u8 || u8.byteLength === 0) {
    return null;
  }

  let tableRep = reltab.arrowIPCToTableRep(u8);
  const rawMeta = (tableRep as any).arrowTable?.schema?.metadata;
  const metaStr =
    rawMeta instanceof Map
      ? rawMeta.get("pulexViewMeta")
      : rawMeta?.pulexViewMeta;
  if (!metaStr) {
    return null;
  }
  const meta: PulexViewMeta = JSON.parse(metaStr);
  tableRep = propagateDisplayNames(baseSchema, tableRep);

  let histoMap: ColumnHistogramMap | null = null;
  if (
    viewParams.showColumnHistograms &&
    (prevQueryView == null ||
      prevQueryView.baseQuery !== baseQuery ||
      prevQueryView.histoMap == null)
  ) {
    let loadedFromTauri: ColumnHistogramMap | null = null;
    try {
      const res = await bridge.invoke<ColumnHistogramMap | null>(
        "pulex:get_column_histograms",
        { baseQuery: req.baseQuery }
      );
      if (res != null && typeof res === "object") {
        loadedFromTauri = res;
      }
    } catch {
      loadedFromTauri = null;
    }
    if (loadedFromTauri !== null) {
      histoMap = loadedFromTauri;
    } else {
      const statsMap = await rt.getColumnStatsMap(baseQuery);
      histoMap = await getColumnHistogramMap(rt, baseQuery, baseSchema, statsMap);
    }
  } else if (prevQueryView != null) {
    histoMap = prevQueryView.histoMap;
  }

  const queryView = buildReconstructedQueryView(
    baseQuery,
    baseSchema,
    viewParams,
    showRecordCount,
    meta.effectiveSortKey || [],
    meta.projectedCols || [],
    meta.baseRowCount,
    meta.filterRowCount,
    meta.totalRowCount,
    histoMap,
    meta.currentPage,
    meta.pageSize
  );

  onViewRowCountResolved?.(baseQuery, meta.baseRowCount, "unfiltered");
  if (meta.filterRowCount !== meta.baseRowCount) {
    onViewRowCountResolved?.(queryView.query, meta.filterRowCount, "filtered");
  }
  if (viewParams.vpivots.length > 0 || viewParams.showRoot) {
    onViewRowCountResolved?.(queryView.query, meta.totalRowCount, "view");
  }
  onViewQuery?.(queryView.query, meta.offset, meta.limit);

  const dataView = mkDataView(
    viewParams,
    meta.totalRowCount,
    meta.offset,
    tableRep,
    meta.currentPage,
    meta.pageSize,
    meta.isPartialCache
  );

  return { queryView, dataView, meta };
}

async function buildFallbackQueryView(
  rt: DataSourceConnection,
  baseQuery: reltab.QueryExp,
  baseSchema: reltab.Schema,
  viewParams: ViewParams,
  showRecordCount: boolean,
  prevQueryView: QueryView | null | undefined,
  currentPage: number = 1,
  pageSize: number = 1000,
  onViewRowCount?: (
    query: reltab.QueryExp,
    type: "filtered" | "unfiltered" | "view"
  ) => void,
  onViewRowCountResolved?: (
    query: reltab.QueryExp,
    rowCount: number,
    type: "filtered" | "unfiltered" | "view"
  ) => void
): Promise<QueryView> {
  const effectiveFilterExp = buildEffectiveFilterExp(baseSchema, viewParams);

  onViewRowCount?.(baseQuery, "unfiltered");
  const baseRowCount = await rt.rowCount(baseQuery);
  onViewRowCountResolved?.(baseQuery, baseRowCount, "unfiltered");

  const effectiveSortKey = computeEffectiveSortKey(
    baseSchema,
    viewParams,
    baseRowCount
  );
  const projectedCols = computeProjectedColumns(
    baseSchema,
    viewParams,
    effectiveSortKey
  );

  const filterQuery =
    effectiveFilterExp.opArgs.length > 0
      ? baseQuery.filter(effectiveFilterExp)
      : baseQuery;

  let filterRowCount = baseRowCount;
  if (effectiveFilterExp.opArgs.length > 0) {
    onViewRowCount?.(filterQuery, "filtered");
    filterRowCount = await rt.rowCount(filterQuery);
    onViewRowCountResolved?.(filterQuery, filterRowCount, "filtered");
  }

  let histoMap: ColumnHistogramMap | null = null;
  if (
    viewParams.showColumnHistograms &&
    (prevQueryView == null ||
      prevQueryView.baseQuery !== baseQuery ||
      prevQueryView.histoMap == null)
  ) {
    const statsMap = await rt.getColumnStatsMap(baseQuery);
    histoMap = await getColumnHistogramMap(rt, baseQuery, baseSchema, statsMap);
  } else if (prevQueryView != null) {
    histoMap = prevQueryView.histoMap;
  }

  return buildReconstructedQueryView(
    baseQuery,
    baseSchema,
    viewParams,
    showRecordCount,
    effectiveSortKey,
    projectedCols,
    baseRowCount,
    filterRowCount,
    filterRowCount,
    histoMap,
    currentPage,
    pageSize
  );
}

const vsUpdate =
  (f: (vs: ViewState) => ViewState) =>
  (s: AppState): AppState =>
    s.update("viewState", (vs: ViewState | null) =>
      vs == null ? null : f(vs)
    ) as AppState;

const noopSetLoadingCallback = (loading: boolean) => {};

/**
 * A PivotRequester listens for changes on the appState and viewport and
 * manages issuing of query requests
 */

export class PivotRequester {
  /*
   * 'pending' is really misnomer here -- for viewParams, offset and limit,
   * which are the parameters observed by PivotRequester, they are really
   * the 'most recent previous' parameters used to make an asynchronous request,
   * which may or may not have already completed.  We want this because we
   * need to compare application state changes with either what's currently
   * displayed OR a pending request.
   */
  pendingViewParams: ViewParams | undefined | null;
  pendingBaseQuery: reltab.QueryExp | undefined | null;
  pendingQueryRequest: Promise<QueryView> | undefined | null;
  pendingDataRequest: Promise<void | PagedDataView> | undefined | null;
  currentQueryView: QueryView | undefined | null; // set when resolved

  pendingOffset: number;
  pendingLimit: number;
  pendingPage: number;
  pendingIsPartialCache: boolean;
  isInternalStateUpdate: boolean;
  pageSize: number;
  errorCallback?: (e: Error) => void;
  setLoadingCallback: (loading: boolean) => void;

  constructor(
    stateRef: oneref.StateRef<AppState>,
    errorCallback?: (e: Error) => void,
    setLoadingCallback?: (loading: boolean) => void,
    public onViewQuery?: (
      query: reltab.QueryExp,
      offset?: number,
      limit?: number
    ) => void,
    public onViewRowCount?: (
      query: reltab.QueryExp,
      type: "filtered" | "unfiltered" | "view"
    ) => void,
    public onViewRowCountResolved?: (
      query: reltab.QueryExp,
      rowCount: number,
      type: "filtered" | "unfiltered" | "view"
    ) => void
  ) {
    const appState = mutableGet(stateRef);
    this.pendingQueryRequest = null;
    this.currentQueryView = null;
    this.pendingDataRequest = null;
    this.pendingViewParams = null;
    this.pendingBaseQuery = null;
    this.pendingOffset = 0;
    this.pendingLimit = 0;
    this.pendingPage = 1;
    this.pendingIsPartialCache = false;
    this.isInternalStateUpdate = false;
    this.pageSize = 1000;
    this.errorCallback = errorCallback;
    this.setLoadingCallback = setLoadingCallback || noopSetLoadingCallback;

    addStateChangeListener(stateRef, (_) => {
      this.onStateChange(stateRef);
    });

    // And invoke onStateChange initially to get things started:
    this.onStateChange(stateRef);
  } // issue a data request from current QueryView and
  // offset, limit:

  sendDataRequest(
    stateRef: oneref.StateRef<AppState>,
    queryView: QueryView
  ): Promise<PagedDataView> {
    this.setLoadingCallback(true);
    const appState: AppState = mutableGet(stateRef);
    const viewState = appState.viewState;
    const viewParams = viewState.viewParams;

    const curPage = viewState.currentPage || 1;
    const pSize = viewState.pageSize || 1000;
    const totalRowCount = queryView.rowCount;
    const totalPages = Math.max(1, Math.ceil(totalRowCount / pSize));
    const safePage = Math.min(Math.max(1, curPage), totalPages);

    const effectiveSortKey = viewState.baseSchema
      ? computeEffectiveSortKey(
          viewState.baseSchema,
          viewParams,
          queryView.baseRowCount
        )
      : undefined;
    const projectedCols = viewState.baseSchema
      ? computeProjectedColumns(
          viewState.baseSchema,
          viewParams,
          effectiveSortKey
        )
      : viewParams.displayColumns || [];
    const colCount = Math.max(
      1,
      projectedCols.length || viewParams.displayColumns?.length || 1
    );

    // Adaptive cell-budget sliding buffer
    const bufferRadius = colCount <= 30 ? 2 : colCount <= 80 ? 1 : 0;
    const bufStartPage = Math.max(1, safePage - bufferRadius);
    const bufEndPage = Math.min(totalPages, safePage + bufferRadius);
    const pageStart = (safePage - 1) * pSize;
    const nominalPageLen = Math.min(
      pSize,
      Math.max(0, totalRowCount - pageStart)
    );

    let offset = (bufStartPage - 1) * pSize;
    let limit = Math.min(
      (bufEndPage - bufStartPage + 1) * pSize,
      Math.max(0, totalRowCount - offset)
    );

    const maxRowsByBudget = Math.max(
      100,
      Math.floor(ADAPTIVE_CELL_BUDGET / Math.max(1, colCount))
    );

    if (limit > maxRowsByBudget) {
      const neededActiveRows = Math.min(nominalPageLen, maxRowsByBudget);
      if (offset + maxRowsByBudget < pageStart + neededActiveRows) {
        offset = pageStart;
        limit = Math.min(
          Math.max(0, totalRowCount - offset),
          maxRowsByBudget
        );
      } else {
        limit = maxRowsByBudget;
      }
    }

    const activeAvailable = Math.max(0, offset + limit - pageStart);
    const isPartialCache = activeAvailable < nominalPageLen;

    if (viewState.queryError !== null) {
      this.isInternalStateUpdate = true;
      try {
        oneref.update(
          stateRef,
          vsUpdate((vs: ViewState) => vs.set("queryError", null) as ViewState)
        );
      } finally {
        this.isInternalStateUpdate = false;
      }
    }

    this.pendingOffset = offset;
    this.pendingLimit = limit;
    this.pendingPage = safePage;
    this.pendingIsPartialCache = isPartialCache;
    this.pageSize = pSize;

    const requestDsPath = viewState.dsPath;
    const requestBaseQuery = viewState.baseQuery;

    const dreq: Promise<PagedDataView> = (async () => {
      if (canUseTauriViewPlanner(viewState.dbc) && viewState.baseSchema) {
        const knownFltCount =
          typeof queryView.filterRowCount === "number" &&
          queryView.filterRowCount >= 0
            ? queryView.filterRowCount
            : null;
        const tauriRes = await fetchViewPageViaTauri(
          viewState.dbc,
          viewState.baseQuery,
          viewState.baseSchema,
          viewParams,
          appState.showRecordCount,
          safePage,
          pSize,
          queryView,
          this.onViewQuery,
          this.onViewRowCountResolved,
          knownFltCount
        );
        if (tauriRes) {
          this.pendingOffset = tauriRes.meta.offset;
          this.pendingLimit = tauriRes.meta.limit;
          this.pendingPage = tauriRes.meta.currentPage;
          this.pendingIsPartialCache = tauriRes.meta.isPartialCache;
          this.pageSize = tauriRes.meta.pageSize;
          return tauriRes.dataView;
        }
      }
      this.onViewQuery?.(queryView.query, offset, limit);
      const tableData = await viewState.dbc.evalQuery(
        queryView.query,
        offset,
        limit
      );
      return mkDataView(
        viewParams,
        queryView.rowCount,
        offset,
        tableData,
        safePage,
        pSize,
        isPartialCache
      );
    })();
    this.pendingDataRequest = dreq;
    dreq.then((dataView) => {
      if (this.pendingDataRequest !== dreq) {
        return dataView;
      }
      this.pendingDataRequest = null;
      oneref.update(
        stateRef,
        vsUpdate((vs: ViewState) => {
          // Stale Query Guard: Ignore result if active view switched to another dataset
          if (
            (requestDsPath && JSON.stringify(vs.dsPath) !== JSON.stringify(requestDsPath)) ||
            (requestBaseQuery && vs.baseQuery !== requestBaseQuery)
          ) {
            console.warn("PivotRequester: Ignoring stale query result because active view changed.");
            return vs;
          }
          let syncedDataView = dataView;
          if (vs.baseSchema && dataView.schema) {
            let nextSchema = dataView.schema;
            for (const cid of dataView.schema.columns) {
              const baseDn = vs.baseSchema.displayName(cid);
              if (baseDn && baseDn !== cid) {
                nextSchema = nextSchema.withDisplayName(cid, baseDn);
              }
            }
            if (nextSchema !== dataView.schema) {
              syncedDataView =
                typeof (dataView as any).withSchema === "function"
                  ? (dataView as any).withSchema(nextSchema)
                  : new PagedDataView(
                      nextSchema,
                      dataView.totalRowCount,
                      dataView.offset,
                      dataView.rawData,
                      safePage,
                      pSize,
                      dataView.isPartialCache
                    );
              if (syncedDataView.currentPage !== safePage) {
                syncedDataView = syncedDataView.withPage(safePage);
              }
            }
          }
          return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState)
            .set("dataView", syncedDataView)
            .set("queryError", null) as ViewState;
        })
      );
      this.setLoadingCallback(false);
      return dataView;
    }).catch((err) => {
      if (this.pendingDataRequest !== dreq) {
        return;
      }
      this.pendingDataRequest = null;
      this.pendingLimit = 0;
      this.pendingIsPartialCache = false;
      const errMsg = err?.message || String(err);
      const latestVs = mutableGet(stateRef).viewState;
      const isStale =
        !latestVs ||
        (requestDsPath && JSON.stringify(latestVs.dsPath) !== JSON.stringify(requestDsPath)) ||
        (requestBaseQuery && latestVs.baseQuery !== requestBaseQuery);
      if (isStale) {
        console.warn("PivotRequester: Ignoring stale data request error because active view changed.");
        return;
      }
      console.error(
        "PivotRequester: caught error fetching data view: ",
        errMsg,
        err?.stack
      );
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("toad-query-error", {
            detail: { message: errMsg },
          })
        );
        window.dispatchEvent(
          new CustomEvent("tad-query-error", {
            detail: { message: errMsg },
          })
        );
      }
      this.setLoadingCallback(false);
      this.isInternalStateUpdate = true;
      try {
        oneref.update(
          stateRef,
          vsUpdate((vs: ViewState) => {
            if (
              (requestDsPath && JSON.stringify(vs.dsPath) !== JSON.stringify(requestDsPath)) ||
              (requestBaseQuery && vs.baseQuery !== requestBaseQuery)
            ) {
              return vs;
            }
            return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState).set(
              "queryError",
              errMsg
            ) as ViewState;
          })
        );
      } finally {
        this.isInternalStateUpdate = false;
      }
      if (this.errorCallback) {
        this.errorCallback(err instanceof Error ? err : new Error(errMsg));
      }
    });
    return dreq;
  }

  onStateChange(stateRef: oneref.StateRef<AppState>) {
    if (this.isInternalStateUpdate) {
      return;
    }
    const appState: AppState = mutableGet(stateRef);
    const viewState = appState.viewState;

    if (viewState === null) {
      return;
    }

    const { queryView } = viewState;
    const viewParams = viewState.viewParams;

    if (
      viewParams !== this.pendingViewParams ||
      viewState.baseQuery !== this.pendingBaseQuery
    ) {
      /*
      log.debug(
        "*** onStateChange: requesting new query: ",
        viewState.toJS(),
        this.pendingViewParams?.toJS()
      );
      */
      /*
      const viewStateJS = viewState.toJS();
      const pendingJS = this.pendingViewParams?.toJS();
      if (viewStateJS && pendingJS) {
        const diffs = getObjectDiff(
          viewState.toJS(),
          this.pendingViewParams?.toJS()
        );
        console.log("*** state change diffs: ", diffs);
      }
      */

      // Might be nice to cancel any pending request here...
      // failing that we could calculate additional pages we need
      // if viewParams are same and only page range differs.
      const prevViewParams = this.pendingViewParams as ViewParams;
      const baseQueryChanged = viewState.baseQuery !== this.pendingBaseQuery;
      this.pendingViewParams = viewParams;
      this.pendingBaseQuery = viewState.baseQuery;

      const isOnlyDisplayOrderChange = (
        prevVP: ViewParams | null | undefined,
        nextVP: ViewParams | null | undefined
      ): boolean => {
        if (!prevVP || !nextVP) return false;
        return (
          prevVP.filterExp === nextVP.filterExp &&
          prevVP.omniSearch === nextVP.omniSearch &&
          prevVP.sortKey === nextVP.sortKey &&
          prevVP.vpivots === nextVP.vpivots &&
          prevVP.pivotLeafColumn === nextVP.pivotLeafColumn &&
          prevVP.showColumnHistograms === nextVP.showColumnHistograms &&
          prevVP.showRoot === nextVP.showRoot &&
          prevVP.openPaths === nextVP.openPaths
        );
      };

      const curDv = viewState.dataView;
      const dvHasAllDisplayCols =
        curDv != null &&
        curDv.schema != null &&
        curDv.schema.columns != null &&
        viewParams.displayColumns.every((c) => curDv.schema.columns.includes(c));

      if (
        !baseQueryChanged &&
        queryView != null &&
        dvHasAllDisplayCols &&
        isOnlyDisplayOrderChange(prevViewParams, viewParams)
      ) {
        // Fast path (Toad v2.0.5): Only displayColumns order changed.
        // In-memory DataView already contains all columns; skip expensive DuckDB re-query and IPC transfer!
        return;
      }

      // Zero-refetch adoption when cold-open (`pulex:open_table_view`) already populated queryView + dataView
      if (
        baseQueryChanged &&
        queryView != null &&
        curDv != null &&
        queryView !== this.currentQueryView
      ) {
        const pSizeAdopt =
          curDv.pageSize || viewState.pageSize || this.pageSize || 1000;
        const itemCountAdopt = curDv.getItemCount();
        this.pendingQueryRequest = null;
        this.pendingDataRequest = null;
        this.currentQueryView = queryView;
        this.pendingOffset = curDv.offset;
        this.pendingLimit = itemCountAdopt;
        this.pendingPage = curDv.currentPage || viewState.currentPage || 1;
        this.pendingIsPartialCache = Boolean(curDv.isPartialCache);
        this.pageSize = pSizeAdopt;

        this.onViewRowCountResolved?.(
          viewState.baseQuery,
          queryView.baseRowCount,
          "unfiltered"
        );
        if (queryView.filterRowCount !== queryView.baseRowCount) {
          this.onViewRowCountResolved?.(
            queryView.query,
            queryView.filterRowCount,
            "filtered"
          );
        }
        if (viewParams.vpivots.length > 0 || viewParams.showRoot) {
          this.onViewRowCountResolved?.(
            queryView.query,
            queryView.rowCount,
            "view"
          );
        }
        this.onViewQuery?.(queryView.query, curDv.offset, itemCountAdopt);

        this.setLoadingCallback(false);
        if (
          viewState.loadingTimer?.running ||
          viewState.queryError != null ||
          viewState.viewportBottom > queryView.rowCount
        ) {
          this.isInternalStateUpdate = true;
          try {
            oneref.update(
              stateRef,
              vsUpdate((vs: ViewState) => {
                const [viewportTop, viewportBottom] = paging.clampViewport(
                  queryView.rowCount,
                  vs.viewportTop,
                  vs.viewportBottom
                );
                return (
                  vs.update("loadingTimer", (lt) => lt.stop()) as ViewState
                )
                  .set("viewportTop", viewportTop)
                  .set("viewportBottom", viewportBottom)
                  .set("queryError", null) as ViewState;
              })
            );
          } finally {
            this.isInternalStateUpdate = false;
          }
        }
        return;
      }

      const requestDsPath = viewState.dsPath;
      const requestBaseQuery = viewState.baseQuery;
      this.currentQueryView = null;
      this.pendingOffset = 0;
      this.pendingLimit = 0;
      this.pendingIsPartialCache = false;

      // Fast path for preloaded RAM first-page buffer when Tauri 1-shot planner is active
      if (canUseTauriViewPlanner(viewState.dbc) && viewState.baseSchema) {
        const curDv0 = viewState.dataView;
        const curPage0 = viewState.currentPage || 1;
        const pSize0 = viewState.pageSize || this.pageSize || 1000;
        const curDv0Count = curDv0 ? curDv0.getItemCount() : 0;
        if (
          queryView == null &&
          curPage0 === 1 &&
          curDv0 != null &&
          curDv0Count > 0 &&
          curDv0.offset === 0 &&
          curDv0.currentPage === 1 &&
          curDv0.pageSize === pSize0 &&
          !viewParams.showColumnHistograms &&
          viewParams.vpivots.length === 0 &&
          !viewParams.showRoot &&
          viewParams.filterExp.opArgs.length === 0 &&
          (!viewParams.omniSearch || viewParams.omniSearch.trim() === "")
        ) {
          const effSort0 = computeEffectiveSortKey(
            viewState.baseSchema,
            viewParams,
            curDv0.totalRowCount
          );
          if (effSort0.length === 0) {
            const allProj0 = computeProjectedColumns(
              viewState.baseSchema,
              viewParams,
              effSort0
            );
            const INTERNAL_OR_REC = new Set(["Rec", "_depth", "_pivot", "_isRoot"]);
            const norm = (cols: string[]) =>
              cols.filter(
                (c) => !INTERNAL_OR_REC.has(c) && !/^_sortVal_\d+$/.test(c)
              );
            const dvCols0 = curDv0.schema?.columns ? norm(curDv0.schema.columns) : [];
            const prunedCols0 = norm(allProj0);
            const colsMatch0 =
              dvCols0.length > 0 &&
              dvCols0.length === prunedCols0.length &&
              dvCols0.every((c, i) => c === prunedCols0[i]);
            const maxRows0 = Math.max(
              100,
              Math.floor(ADAPTIVE_CELL_BUDGET / Math.max(1, allProj0.length))
            );
            const expectedLimit0 = Math.min(curDv0.totalRowCount, pSize0, maxRows0);
            if (colsMatch0 && curDv0Count >= expectedLimit0) {
              const reusedQv = buildReconstructedQueryView(
                viewState.baseQuery,
                viewState.baseSchema,
                viewParams,
                appState.showRecordCount,
                effSort0,
                allProj0,
                curDv0.totalRowCount,
                curDv0.totalRowCount,
                curDv0.totalRowCount,
                null,
                1,
                pSize0
              );
              this.currentQueryView = reusedQv;
              this.pendingQueryRequest = null;
              this.pendingDataRequest = null;
              this.pendingOffset = curDv0.offset;
              this.pendingLimit = curDv0Count;
              this.pendingPage = 1;
              this.pendingIsPartialCache = Boolean(curDv0.isPartialCache);
              this.pageSize = pSize0;
              this.setLoadingCallback(false);
              this.isInternalStateUpdate = true;
              try {
                oneref.update(
                  stateRef,
                  vsUpdate((vs: ViewState) => {
                    const [viewportTop, viewportBottom] = paging.clampViewport(
                      reusedQv.rowCount,
                      vs.viewportTop,
                      vs.viewportBottom
                    );
                    return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState)
                      .set("viewportTop", viewportTop)
                      .set("viewportBottom", viewportBottom)
                      .set("queryView", reusedQv)
                      .set("queryError", null) as ViewState;
                  })
                );
              } finally {
                this.isInternalStateUpdate = false;
              }
              return;
            }
          }
        }

        // 1-shot Tauri binary IPC path (`pulex:fetch_view_page`)
        let tauriHandled = false;
        const pSize = viewState.pageSize || this.pageSize || 1000;
        const curPage = viewState.currentPage || 1;
        const oneShotPromise = fetchViewPageViaTauri(
          viewState.dbc,
          viewState.baseQuery,
          viewState.baseSchema,
          this.pendingViewParams,
          appState.showRecordCount,
          curPage,
          pSize,
          queryView,
          this.onViewQuery,
          this.onViewRowCountResolved,
          null
        );
        const singleQReq: Promise<QueryView> = oneShotPromise.then((tauriRes) => {
          if (this.pendingQueryRequest !== singleQReq) {
            return null as any;
          }
          if (tauriRes) {
            tauriHandled = true;
            this.pendingQueryRequest = null;
            const curState: AppState = mutableGet(stateRef);
            if (
              curState.viewState &&
              ((requestDsPath &&
                JSON.stringify(curState.viewState.dsPath) !==
                  JSON.stringify(requestDsPath)) ||
                (requestBaseQuery &&
                  curState.viewState.baseQuery !== requestBaseQuery))
            ) {
              console.warn(
                "PivotRequester: Ignoring stale QueryView because active view changed."
              );
              return null as any;
            }
            this.currentQueryView = tauriRes.queryView;
            this.pendingDataRequest = null;
            this.pendingOffset = tauriRes.meta.offset;
            this.pendingLimit = tauriRes.meta.limit;
            this.pendingPage = tauriRes.meta.currentPage;
            this.pendingIsPartialCache = tauriRes.meta.isPartialCache;
            this.pageSize = tauriRes.meta.pageSize;
            this.setLoadingCallback(false);
            this.isInternalStateUpdate = true;
            try {
              oneref.update(
                stateRef,
                vsUpdate((vs: ViewState) => {
                  const [viewportTop, viewportBottom] = paging.clampViewport(
                    tauriRes.queryView.rowCount,
                    vs.viewportTop,
                    vs.viewportBottom
                  );
                  return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState)
                    .set("viewportTop", viewportTop)
                    .set("viewportBottom", viewportBottom)
                    .set("queryView", tauriRes.queryView)
                    .set("dataView", tauriRes.dataView)
                    .set("queryError", null) as ViewState;
                })
              );
            } finally {
              this.isInternalStateUpdate = false;
            }
            return tauriRes.queryView;
          }
          // Fallback to flat query path when mock bridge returns empty
          return buildFallbackQueryView(
            viewState.dbc,
            viewState.baseQuery,
            viewState.baseSchema,
            this.pendingViewParams!,
            appState.showRecordCount,
            queryView,
            curPage,
            pSize,
            this.onViewRowCount,
            this.onViewRowCountResolved
          );
        });

        this.pendingQueryRequest = singleQReq;
        this.pendingDataRequest = singleQReq
          .then((resolvedQv) => {
            if (tauriHandled || !resolvedQv) {
              return null as any;
            }
            if (this.pendingQueryRequest !== singleQReq) {
              return null as any;
            }
            this.pendingQueryRequest = null;
            this.currentQueryView = resolvedQv;
            this.isInternalStateUpdate = true;
            try {
              oneref.update(
                stateRef,
                vsUpdate((vs: ViewState) => {
                  const [viewportTop, viewportBottom] = paging.clampViewport(
                    resolvedQv.rowCount,
                    vs.viewportTop,
                    vs.viewportBottom
                  );
                  return vs
                    .set("viewportTop", viewportTop)
                    .set("viewportBottom", viewportBottom)
                    .set("queryView", resolvedQv)
                    .set("queryError", null) as ViewState;
                })
              );
            } finally {
              this.isInternalStateUpdate = false;
            }
            return this.sendDataRequest(stateRef, resolvedQv);
          })
          .catch((err) => {
            if (this.pendingQueryRequest !== singleQReq) {
              return;
            }
            this.pendingQueryRequest = null;
            const errMsg = err?.message || String(err);
            const curState: AppState = mutableGet(stateRef);
            const curVs = curState.viewState;
            const isStale =
              !curVs ||
              (requestDsPath &&
                JSON.stringify(curVs.dsPath) !== JSON.stringify(requestDsPath)) ||
              (requestBaseQuery && curVs.baseQuery !== requestBaseQuery);
            if (isStale) {
              console.warn(
                "PivotRequester: Ignoring stale QueryView error because active view changed."
              );
              return;
            }
            console.error(
              "PivotRequester: caught error updating view: ",
              errMsg,
              err?.stack
            );
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("toad-query-error", {
                  detail: { message: errMsg },
                })
              );
              window.dispatchEvent(
                new CustomEvent("tad-query-error", {
                  detail: { message: errMsg },
                })
              );
            }
            this.setLoadingCallback(false);
            this.isInternalStateUpdate = true;
            try {
              oneref.update(
                stateRef,
                vsUpdate((vs: ViewState) => {
                  if (
                    (requestDsPath &&
                      JSON.stringify(vs.dsPath) !== JSON.stringify(requestDsPath)) ||
                    (requestBaseQuery && vs.baseQuery !== requestBaseQuery)
                  ) {
                    return vs;
                  }
                  return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState).set(
                    "queryError",
                    errMsg
                  ) as ViewState;
                })
              );
            } finally {
              this.isInternalStateUpdate = false;
            }
            if (this.errorCallback) {
              this.errorCallback(err instanceof Error ? err : new Error(errMsg));
            }
          });

        const ltUpdater = util.pathUpdater<AppState, Timer>(stateRef, [
          "viewState",
          "loadingTimer",
        ]);
        const nextAppState = appState
          .updateIn(["viewState", "loadingTimer"], (lt) =>
            (lt as Timer).run(200, ltUpdater as unknown as TimerUpdater)
          )
          .setIn(["viewState", "queryError"], null) as AppState;
        this.isInternalStateUpdate = true;
        try {
          oneref.update(stateRef, (_) => nextAppState);
        } finally {
          this.isInternalStateUpdate = false;
        }
        return;
      }

      const fallbackPage = viewState.currentPage || 1;
      const fallbackPageSize = viewState.pageSize || this.pageSize || 1000;
      const qreq = buildFallbackQueryView(
        viewState.dbc,
        viewState.baseQuery,
        viewState.baseSchema,
        this.pendingViewParams,
        appState.showRecordCount,
        queryView,
        fallbackPage,
        fallbackPageSize,
        this.onViewRowCount,
        this.onViewRowCountResolved
      );
      this.pendingQueryRequest = qreq;
      this.pendingDataRequest = qreq
        .then((queryView) => {
          if (this.pendingQueryRequest !== qreq) {
            return null as any;
          }
          this.pendingQueryRequest = null;
          const curState: AppState = mutableGet(stateRef);
          if (
            curState.viewState &&
            ((requestDsPath && JSON.stringify(curState.viewState.dsPath) !== JSON.stringify(requestDsPath)) ||
             (requestBaseQuery && curState.viewState.baseQuery !== requestBaseQuery))
          ) {
            console.warn("PivotRequester: Ignoring stale QueryView because active view changed.");
            return null as any;
          }

          // Preloaded buffer reuse - avoid duplicate DuckDB queries when opening cached table
          const curVs = curState.viewState;
          const dv = curVs?.dataView;
          const vp = curVs?.viewParams;
          const baseSchema = curVs?.baseSchema;
          const pSize = curVs?.pageSize || this.pageSize || 1000;
          const curPage = curVs?.currentPage || 1;

          const INTERNAL_OR_REC = new Set(["Rec", "_depth", "_pivot", "_isRoot"]);
          const normalizeCols = (cols: string[]) =>
            cols.filter(
              (c) => !INTERNAL_OR_REC.has(c) && !/^_sortVal_\d+$/.test(c)
            );
          const dvCols = dv?.schema?.columns ? normalizeCols(dv.schema.columns) : [];
          const effectiveSortKey = baseSchema
            ? computeEffectiveSortKey(
                baseSchema,
                vp || new ViewParams(),
                queryView.baseRowCount
              )
            : undefined;
          const allProjectedCols = baseSchema
            ? computeProjectedColumns(
                baseSchema,
                vp || new ViewParams(),
                effectiveSortKey
              )
            : [];
          const prunedCols = normalizeCols(allProjectedCols);
          const colsMatch =
            dvCols.length > 0 &&
            dvCols.length === prunedCols.length &&
            dvCols.every((c: string, i: number) => c === prunedCols[i]);

          const projColCount = Math.max(1, allProjectedCols.length || 1);
          const maxRowsByBudget = Math.max(
            100,
            Math.floor(ADAPTIVE_CELL_BUDGET / projColCount)
          );
          const expectedLimit = Math.min(
            queryView.rowCount,
            pSize,
            maxRowsByBudget
          );

          const dvItemCount = dv ? dv.getItemCount() : 0;
          const canReusePreloadedBuffer =
            curVs != null &&
            curVs.baseQuery === requestBaseQuery &&
            curVs.queryView == null &&
            curPage === 1 &&
            dv != null &&
            dvItemCount > 0 &&
            dv.offset === 0 &&
            dv.currentPage === 1 &&
            dv.pageSize === pSize &&
            dvItemCount >= expectedLimit &&
            (!vp ||
              (vp.vpivots.length === 0 &&
                !vp.showRoot &&
                vp.filterExp.opArgs.length === 0 &&
                (!vp.omniSearch || vp.omniSearch.trim() === "") &&
                (!effectiveSortKey || effectiveSortKey.length === 0))) &&
            colsMatch;

          this.currentQueryView = queryView;

          if (canReusePreloadedBuffer) {
            this.pendingDataRequest = null;
            this.pendingOffset = dv.offset;
            this.pendingLimit = dvItemCount;
            this.pendingPage = 1;
            this.pendingIsPartialCache = Boolean(dv.isPartialCache);
            this.pageSize = pSize;
            this.setLoadingCallback(false);
            this.isInternalStateUpdate = true;
            try {
              oneref.update(
                stateRef,
                vsUpdate((vs: ViewState) => {
                  const [viewportTop, viewportBottom] = paging.clampViewport(
                    queryView.rowCount,
                    vs.viewportTop,
                    vs.viewportBottom
                  );
                  return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState)
                    .set("viewportTop", viewportTop)
                    .set("viewportBottom", viewportBottom)
                    .set("queryView", queryView)
                    .set("queryError", null) as ViewState;
                })
              );
            } finally {
              this.isInternalStateUpdate = false;
            }
            return dv;
          }

          this.isInternalStateUpdate = true;
          try {
            oneref.update(
              stateRef,
              vsUpdate((vs: ViewState) => {
                /*
                 * queryView.rowCount may have changed since last data request;
                 * trim viewport to ensure its in range
                 */
                const [viewportTop, viewportBottom] = paging.clampViewport(
                  queryView.rowCount,
                  vs.viewportTop,
                  vs.viewportBottom
                );
                return vs
                  .set("viewportTop", viewportTop)
                  .set("viewportBottom", viewportBottom)
                  .set("queryView", queryView)
                  .set("queryError", null) as ViewState;
              })
            );
          } finally {
            this.isInternalStateUpdate = false;
          }

          return this.sendDataRequest(stateRef, queryView);
        })
        .catch((err) => {
          if (this.pendingQueryRequest !== qreq) {
            return;
          }
          this.pendingQueryRequest = null;
          const errMsg = err?.message || String(err);
          const curState: AppState = mutableGet(stateRef);
          const curVs = curState.viewState;
          const isStale =
            !curVs ||
            (requestDsPath && JSON.stringify(curVs.dsPath) !== JSON.stringify(requestDsPath)) ||
            (requestBaseQuery && curVs.baseQuery !== requestBaseQuery);
          if (isStale) {
            console.warn("PivotRequester: Ignoring stale QueryView error because active view changed.");
            return;
          }
          console.error(
            "PivotRequester: caught error updating view: ",
            errMsg,
            err?.stack
          );
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("toad-query-error", {
                detail: { message: errMsg },
              })
            );
            window.dispatchEvent(
              new CustomEvent("tad-query-error", {
                detail: { message: errMsg },
              })
            );
          }
          this.setLoadingCallback(false);
          // TODO:
          // remoteErrorDialog("Error constructing view", err.message); // Now let's try and restore to previous view params:
          this.isInternalStateUpdate = true;
          try {
            oneref.update(
              stateRef,
              vsUpdate((vs: ViewState) => {
                if (
                  (requestDsPath && JSON.stringify(vs.dsPath) !== JSON.stringify(requestDsPath)) ||
                  (requestBaseQuery && vs.baseQuery !== requestBaseQuery)
                ) {
                  return vs;
                }
                return (vs.update("loadingTimer", (lt) => lt.stop()) as ViewState).set(
                  "queryError",
                  errMsg
                ) as ViewState;
              })
            );
          } finally {
            this.isInternalStateUpdate = false;
          }
          if (this.errorCallback) {
            this.errorCallback(err instanceof Error ? err : new Error(errMsg));
          }
        });
      const ltUpdater = util.pathUpdater<AppState, Timer>(stateRef, [
        "viewState",
        "loadingTimer",
      ]);
      const nextAppState = appState
        .updateIn(["viewState", "loadingTimer"], (lt) =>
          (lt as Timer).run(200, ltUpdater as unknown as TimerUpdater)
        )
        .setIn(["viewState", "queryError"], null) as AppState;
      this.isInternalStateUpdate = true;
      try {
        oneref.update(stateRef, (_) => nextAppState);
      } finally {
        this.isInternalStateUpdate = false;
      }
    } else {
      const rawCurPage = viewState.currentPage || 1;
      const pSize = viewState.pageSize || 1000;
      const totalRowCount = this.currentQueryView?.rowCount ?? Infinity;
      const totalPages = Number.isFinite(totalRowCount)
        ? Math.max(1, Math.ceil(totalRowCount / pSize))
        : rawCurPage;
      const curPage = Math.min(Math.max(1, rawCurPage), totalPages);
      const pageStartRow = (curPage - 1) * pSize;
      const pageEndRow = pageStartRow + pSize;

      // Check if current page is outside the loaded buffer range or pageSize changed:
      const effectiveEndRow = Math.min(pageEndRow, totalRowCount);
      const pageSizeChanged = pSize !== this.pageSize;
      const partialPageSatisfied =
        this.pendingIsPartialCache &&
        curPage === this.pendingPage &&
        !pageSizeChanged &&
        pageStartRow >= this.pendingOffset &&
        pageStartRow < this.pendingOffset + this.pendingLimit;
      const bufferOutOfRange =
        !partialPageSatisfied &&
        (pageStartRow < this.pendingOffset ||
          effectiveEndRow > this.pendingOffset + this.pendingLimit);
      this.pageSize = pSize;

      if (
        this.currentQueryView !== null &&
        this.pendingQueryRequest == null &&
        (bufferOutOfRange || pageSizeChanged)
      ) {
        if (
          viewState.queryError != null &&
          curPage === this.pendingPage &&
          !pageSizeChanged
        ) {
          return;
        }
        const qv: QueryView = this.currentQueryView as any;
        this.sendDataRequest(stateRef, qv);
      }
    }
  }
}
