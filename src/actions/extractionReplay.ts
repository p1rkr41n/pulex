import * as Immutable from "immutable";
import { awaitableUpdate_, mutableGet, StateRef } from "oneref";
import * as reltab from "reltab";
import { FilterExp, getDefaultDialect, SubExp } from "reltab";
import { PathTree } from "aggtree";
import { getHostBridge } from "host-bridge";
import { AppState } from "../AppState";
import { ViewParams } from "../ViewParams";
import { ViewState, getDefaultPageSize } from "../ViewState";
import { PagedDataView } from "../PagedDataView";
import { QueryView } from "../QueryView";
import { getAutoSortMaxRows } from "../PivotRequester";
import {
  AppliedExtraction,
  TabEntry,
  TabUiState,
  applyTabViewStateUpdate,
  createDefaultTabUiState,
  syncActiveTabToAppState,
} from "../tabManager";

export interface AppliedExtractionLike {
  id: string;
  kind?: string;
  mode?: string;
  sourceColumn?: string;
  sourceCol?: string;
  pattern?: string;
  outputColumns?: string[];
  outputCols?: string[];
  viewName?: string;
  parentViewName?: string;
  createdAtMs?: number;
  createdAt?: number;
  extractionParams?: Record<string, unknown>;
  params?: Record<string, unknown>;
}

export interface ViewParamsLike {
  filterExp?: FilterExp | null;
  filterSql?: string;
  vpivots?: string[];
  sortKey?: Array<[string, boolean]>;
  displayColumns?: string[];
}

export interface ExtractionDependencyReport {
  ruleId: string;
  ruleIndex: number;
  dependentRuleIds: string[];
  dependentRuleIndices: number[];
  cascadeOutputColumns: string[];
  affectsFilter: boolean;
  affectsPivots: boolean;
  affectsSort: boolean;
  filterColumns: string[];
  pivotColumns: string[];
  sortColumns: string[];
  affectedDisplayColumns: string[];
  hasDependents: boolean;
  badgeLabel: string;
}

function getRuleSourceColumn(rule: AppliedExtractionLike): string {
  return (rule.sourceColumn ?? rule.sourceCol ?? "").trim();
}

function getRuleOutputColumns(rule: AppliedExtractionLike): string[] {
  const cols = rule.outputColumns ?? rule.outputCols ?? [];
  return Array.isArray(cols) ? cols.filter((c) => typeof c === "string" && c.length > 0) : [];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sqlReferencesColumn(sql: string, colName: string): boolean {
  if (!sql || !colName) return false;
  const escaped = escapeRegExp(colName);
  const quotedPattern = new RegExp(`"${escaped}"`, "i");
  if (quotedPattern.test(sql)) {
    return true;
  }
  const wordPattern = new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`, "i");
  return wordPattern.test(sql);
}

function collectFilterExpColumns(
  sub: SubExp | FilterExp | null | undefined,
  colsOut: Set<string>,
  rawSqlParts: string[]
): void {
  if (!sub) return;
  const anySub = sub as any;
  if (anySub.expType === "FilterExp" && Array.isArray(anySub.opArgs)) {
    for (const child of anySub.opArgs) {
      collectFilterExpColumns(child, colsOut, rawSqlParts);
    }
    return;
  }
  if (anySub.expType === "BinRelExp") {
    if (anySub.lhs?.expType === "ColRef" && typeof anySub.lhs.colName === "string") {
      colsOut.add(anySub.lhs.colName);
    }
    if (anySub.rhs?.expType === "ColRef" && typeof anySub.rhs.colName === "string") {
      colsOut.add(anySub.rhs.colName);
    }
    return;
  }
  if (anySub.expType === "UnaryRelExp") {
    if (anySub.arg?.expType === "ColRef" && typeof anySub.arg.colName === "string") {
      colsOut.add(anySub.arg.colName);
    }
    return;
  }
  if (anySub.expType === "RawSqlRelExp") {
    const rawSql =
      typeof anySub.sqlPredicate === "string"
        ? anySub.sqlPredicate
        : typeof anySub.rawSql === "string"
          ? anySub.rawSql
          : null;
    if (rawSql) {
      rawSqlParts.push(rawSql);
    }
  }
}

export function computeExtractionDependencies(
  ruleId: string,
  pipeline: ReadonlyArray<AppliedExtractionLike>,
  viewParams?: ViewParams | ViewParamsLike | null
): ExtractionDependencyReport {
  const list = Array.isArray(pipeline) ? pipeline : [];
  const targetIdx = list.findIndex((r) => r && r.id === ruleId);

  if (targetIdx < 0) {
    return {
      ruleId,
      ruleIndex: -1,
      dependentRuleIds: [],
      dependentRuleIndices: [],
      cascadeOutputColumns: [],
      affectsFilter: false,
      affectsPivots: false,
      affectsSort: false,
      filterColumns: [],
      pivotColumns: [],
      sortColumns: [],
      affectedDisplayColumns: [],
      hasDependents: false,
      badgeLabel: "",
    };
  }

  const targetRule = list[targetIdx];
  const affectedCols = new Set<string>(getRuleOutputColumns(targetRule));
  const dependentRuleIds: string[] = [];
  const dependentRuleIndices: number[] = [];

  for (let i = targetIdx + 1; i < list.length; i++) {
    const step = list[i];
    if (!step) continue;
    const srcCol = getRuleSourceColumn(step);
    if (srcCol && affectedCols.has(srcCol)) {
      dependentRuleIds.push(step.id);
      dependentRuleIndices.push(i);
      for (const outCol of getRuleOutputColumns(step)) {
        affectedCols.add(outCol);
      }
    }
  }

  const filterColumns: string[] = [];
  const pivotColumns: string[] = [];
  const sortColumns: string[] = [];
  const affectedDisplayColumns: string[] = [];

  if (viewParams && affectedCols.size > 0) {
    const vpAny = viewParams as ViewParamsLike;
    const referencedFilterCols = new Set<string>();
    const rawSqlChunks: string[] = [];

    if (typeof vpAny.filterSql === "string" && vpAny.filterSql.trim()) {
      rawSqlChunks.push(vpAny.filterSql);
    }
    if (vpAny.filterExp) {
      collectFilterExpColumns(vpAny.filterExp, referencedFilterCols, rawSqlChunks);
      if (typeof (vpAny.filterExp as any).toSqlWhere === "function") {
        try {
          const sqlStr = (vpAny.filterExp as any).toSqlWhere(getDefaultDialect());
          if (typeof sqlStr === "string" && sqlStr.trim()) {
            rawSqlChunks.push(sqlStr);
          }
        } catch {
          // ignore serialization errors on partial expressions
        }
      }
    }

    for (const colName of affectedCols) {
      if (
        referencedFilterCols.has(colName) ||
        rawSqlChunks.some((chunk) => sqlReferencesColumn(chunk, colName))
      ) {
        filterColumns.push(colName);
      }
    }

    if (Array.isArray(vpAny.vpivots)) {
      for (const p of vpAny.vpivots) {
        if (affectedCols.has(p) && !pivotColumns.includes(p)) {
          pivotColumns.push(p);
        }
      }
    }

    if (Array.isArray(vpAny.sortKey)) {
      for (const entry of vpAny.sortKey) {
        const colName = Array.isArray(entry) ? entry[0] : "";
        if (colName && affectedCols.has(colName) && !sortColumns.includes(colName)) {
          sortColumns.push(colName);
        }
      }
    }

    if (Array.isArray(vpAny.displayColumns)) {
      for (const d of vpAny.displayColumns) {
        if (affectedCols.has(d) && !affectedDisplayColumns.includes(d)) {
          affectedDisplayColumns.push(d);
        }
      }
    }
  }

  const affectsFilter = filterColumns.length > 0;
  const affectsPivots = pivotColumns.length > 0;
  const affectsSort = sortColumns.length > 0;
  const hasDependents =
    dependentRuleIds.length > 0 || affectsFilter || affectsPivots || affectsSort;

  const badgeParts: string[] = [];
  for (const idx of dependentRuleIndices) {
    badgeParts.push(`#${idx + 1}`);
  }
  if (affectsFilter) badgeParts.push("Filter");
  if (affectsPivots) badgeParts.push("Pivot");
  if (affectsSort) badgeParts.push("Sort");

  return {
    ruleId,
    ruleIndex: targetIdx,
    dependentRuleIds,
    dependentRuleIndices,
    cascadeOutputColumns: Array.from(affectedCols),
    affectsFilter,
    affectsPivots,
    affectsSort,
    filterColumns,
    pivotColumns,
    sortColumns,
    affectedDisplayColumns,
    hasDependents,
    badgeLabel: badgeParts.length > 0 ? `Used by ${badgeParts.join(", ")}` : "",
  };
}

function pruneFilterExp(
  fe: FilterExp | null | undefined,
  validCols: Set<string>,
  removedCols: Set<string>
): FilterExp {
  if (!fe || !Array.isArray(fe.opArgs) || fe.opArgs.length === 0) {
    return new FilterExp();
  }

  const pruneSub = (sub: SubExp): SubExp | null => {
    if (!sub) return null;
    const anySub = sub as any;
    if (anySub.expType === "FilterExp") {
      const prunedChild = pruneFilterExp(anySub as FilterExp, validCols, removedCols);
      return prunedChild.opArgs.length > 0 ? prunedChild : null;
    }
    if (anySub.expType === "BinRelExp") {
      const lhsCol = anySub.lhs?.expType === "ColRef" ? anySub.lhs.colName : null;
      const rhsCol = anySub.rhs?.expType === "ColRef" ? anySub.rhs.colName : null;
      if (lhsCol && (removedCols.has(lhsCol) || (validCols.size > 0 && !validCols.has(lhsCol)))) {
        return null;
      }
      if (rhsCol && (removedCols.has(rhsCol) || (validCols.size > 0 && !validCols.has(rhsCol)))) {
        return null;
      }
      return sub;
    }
    if (anySub.expType === "UnaryRelExp") {
      const argCol = anySub.arg?.expType === "ColRef" ? anySub.arg.colName : null;
      if (argCol && (removedCols.has(argCol) || (validCols.size > 0 && !validCols.has(argCol)))) {
        return null;
      }
      return sub;
    }
    if (anySub.expType === "RawSqlRelExp") {
      const rawSql =
        typeof anySub.sqlPredicate === "string"
          ? anySub.sqlPredicate
          : typeof anySub.rawSql === "string"
            ? anySub.rawSql
            : null;
      if (rawSql) {
        for (const rCol of removedCols) {
          if (sqlReferencesColumn(rawSql, rCol)) {
            return null;
          }
        }
      }
      return sub;
    }
    return sub;
  };

  const survivingArgs: SubExp[] = [];
  for (const arg of fe.opArgs) {
    const kept = pruneSub(arg);
    if (kept !== null) {
      survivingArgs.push(kept);
    }
  }
  return new FilterExp(fe.op, survivingArgs);
}

export function pruneViewParamsForColumns(
  vp: ViewParams,
  validCols: Set<string>,
  removedCols: Set<string>
): ViewParams {
  const isColKept = (colName: string): boolean => {
    if (removedCols.has(colName)) return false;
    if (validCols.size > 0 && !validCols.has(colName)) return false;
    return true;
  };

  let nextDisplayCols = (vp.displayColumns || []).filter(isColKept);
  if (nextDisplayCols.length === 0 && validCols.size > 0) {
    nextDisplayCols = Array.from(validCols)
      .filter((c) => c !== "Rec")
      .slice(0, 100);
  }

  const nextVpivots = (vp.vpivots || []).filter(isColKept);
  const nextSortKey = (vp.sortKey || []).filter(([colName]) => isColKept(colName));
  const nextFilterExp = pruneFilterExp(vp.filterExp, validCols, removedCols);

  let next = vp
    .set("displayColumns", nextDisplayCols)
    .set("sortKey", nextSortKey)
    .set("filterExp", nextFilterExp) as ViewParams;
  if (nextVpivots.length !== (vp.vpivots || []).length) {
    next = next.setVPivots(nextVpivots);
  }
  return next;
}

function buildCreateDerivedViewPayload(
  baseTable: string,
  step: AppliedExtraction,
  showRecordCount: boolean
): Record<string, unknown> {
  const params = (step.extractionParams || {}) as Record<string, any>;
  const modeStr = String(params.mode || "");
  const targetCol = String(params.targetCol || step.sourceColumn || "");
  const activeMappings = Array.isArray(params.fieldMappings)
    ? params.fieldMappings.filter(
        (m: any) => m && m.enabled && typeof m.outputColName === "string" && m.outputColName.trim().length > 0
      )
    : [];
  const activeNested = Array.isArray(params.nestedFields)
    ? params.nestedFields.filter(
        (f: any) => f && f.enabled && String(f.customColName || f.dotPath || "").trim().length > 0
      )
    : [];

  let modePayload: Record<string, unknown>;
  if (
    modeStr === "nested_json" ||
    (step.kind === "json" && modeStr !== "simple" && activeMappings.length === 0)
  ) {
    modePayload = {
      kind: "nestedJson",
      fields:
        activeNested.length > 0
          ? activeNested.map((f: any) => ({
              pathSegments: f.pathSegments,
              jsonPathExpr: f.jsonPathExpr,
              outputColName: String(f.customColName || f.dotPath).trim(),
              colType: f.inferredType || "VARCHAR",
              enabled: true,
            }))
          : (step.outputColumns || []).map((outCol) => ({
              pathSegments: [outCol],
              jsonPathExpr: `$.${outCol}`,
              outputColName: outCol,
              colType: "VARCHAR",
              enabled: true,
            })),
      useArrowSyntax: Boolean(params.useArrowSyntax),
    };
  } else if (modeStr === "advanced" || step.kind === "regex") {
    modePayload = {
      kind: "regexCapture",
      regexPattern: String(params.regexPattern ?? step.pattern ?? ""),
      mappings:
        activeMappings.length > 0
          ? activeMappings.map((m: any) => ({
              sourceKeyOrIdx: m.sourceKeyOrIdx,
              outputColName: String(m.outputColName).trim(),
              colType: m.colType || "VARCHAR",
              enabled: true,
              tokenIndex: m.tokenIndex,
            }))
          : (step.outputColumns || []).map((outCol, idx) => ({
              sourceKeyOrIdx: idx + 1,
              outputColName: outCol,
              colType: "VARCHAR",
              enabled: true,
            })),
    };
  } else {
    const formatType = String(params.formatType || step.kind || "raw");
    const isKvMode =
      formatType === "kv" ||
      (formatType === "raw" &&
        activeMappings.length > 0 &&
        Boolean(params.kvAssign) &&
        String(params.kvAssign).trim().length > 0);
    const fallbackMappings =
      activeMappings.length > 0
        ? activeMappings.map((m: any) => ({
            sourceKeyOrIdx: m.sourceKeyOrIdx,
            outputColName: String(m.outputColName).trim(),
            colType: m.colType || "VARCHAR",
            enabled: true,
            tokenIndex: m.tokenIndex,
            jsonPath: m.jsonPath,
          }))
        : (step.outputColumns || []).map((outCol, idx) => ({
            sourceKeyOrIdx: isKvMode ? outCol : idx + 1,
            outputColName: outCol,
            colType: "VARCHAR",
            enabled: true,
            tokenIndex: idx + 1,
          }));

    if (isKvMode) {
      modePayload = {
        kind: "keyValue",
        delimiter: params.delimiter ?? step.pattern ?? " ",
        kvAssign: params.kvAssign ? String(params.kvAssign).trim() : "=",
        quoteOpen: params.quoteOpen !== undefined ? params.quoteOpen : '"',
        quoteClose: params.quoteClose !== undefined ? params.quoteClose : '"',
        mappings: fallbackMappings,
      };
    } else {
      modePayload = {
        kind: "delimiter",
        formatType,
        delimiter: params.delimiter ?? step.pattern,
        trim: params.trim,
        collapseDelimiters: params.collapseDelimiters,
        mappings: fallbackMappings,
      };
    }
  }

  return {
    baseTable,
    targetColumn: targetCol,
    mode: modePayload,
    header: params.hasHeader
      ? {
          hasHeader: true,
          headerSep: params.headerSep,
          headerColName: params.headerColName,
        }
      : undefined,
    firstRowIsHeader: params.firstRowIsHeader,
    firstRowHeaderPrefix: params.firstRowHeaderPrefix,
    showRecordCount,
  };
}

function hasTauriBinaryBridge(): boolean {
  try {
    const bridge = getHostBridge();
    return (
      bridge != null &&
      bridge.engineName === "tauri" &&
      typeof bridge.invokeBinary === "function" &&
      ((typeof window !== "undefined" && Boolean((window as any).__TAURI__?.core?.invoke)) ||
        typeof (globalThis as any).__tauriMockInvoke === "function")
    );
  } catch {
    return false;
  }
}

async function openBaseTableViewViaTauri(
  dsPath: reltab.DataSourcePath,
  viewParams: ViewParams | undefined,
  showRecordCount: boolean
): Promise<{
  tableName: string;
  baseSchema: reltab.Schema;
  dataView: PagedDataView;
  queryView: QueryView;
  resolvedViewParams: ViewParams;
} | null> {
  const bridge = getHostBridge();
  if (!bridge || typeof bridge.invokeBinary !== "function") {
    return null;
  }
  const reqPayload: Record<string, any> = {
    dsPath,
    forceReopen: false,
    showRecordCount: Boolean(showRecordCount),
    pageSize: getDefaultPageSize(),
    autoSortMaxRows: getAutoSortMaxRows(),
  };
  if (viewParams) {
    reqPayload.displayColumns = viewParams.displayColumns || [];
    reqPayload.filterExp =
      viewParams.filterExp && viewParams.filterExp.opArgs?.length > 0
        ? JSON.parse(JSON.stringify(viewParams.filterExp, reltab.safeJsonReplacer))
        : null;
    reqPayload.omniSearch = viewParams.omniSearch || "";
    reqPayload.sortKey = viewParams.sortKey || [];
    reqPayload.vpivots = viewParams.vpivots || [];
    reqPayload.pivotLeafColumn = viewParams.pivotLeafColumn ?? null;
    reqPayload.showRoot = Boolean(viewParams.showRoot);
    reqPayload.openPaths =
      viewParams.openPaths && typeof viewParams.openPaths.iter === "function"
        ? Array.from(viewParams.openPaths.iter())
        : [];
    reqPayload.aggMap = viewParams.aggMap || {};
  }

  const u8 = await bridge.invokeBinary("pulex:open_table_view", reqPayload);
  if (!u8 || u8.byteLength === 0) {
    return null;
  }
  let tableRep = reltab.arrowIPCToTableRep(u8);
  const rawMeta = (tableRep as any).arrowTable?.schema?.metadata;
  const getMeta = (k: string): string | undefined =>
    rawMeta instanceof Map ? rawMeta.get(k) : rawMeta?.[k];
  const openMetaStr = getMeta("pulexOpenMeta");
  const viewMetaStr = getMeta("pulexViewMeta");
  if (!openMetaStr || !viewMetaStr) {
    return null;
  }
  const openMeta = JSON.parse(openMetaStr);
  if (openMeta.isContainer || !openMeta.tableName || !openMeta.baseSchema) {
    return null;
  }
  const viewMeta = JSON.parse(viewMetaStr);
  const baseSchema = reltab.Schema.fromJSON(openMeta.baseSchema);
  const baseQuery = reltab.tableQuery(openMeta.tableName);
  const defaultCols: string[] = Array.isArray(openMeta.displayColumns)
    ? openMeta.displayColumns
    : baseSchema.columns.slice(0, 100);
  const resolvedViewParams =
    viewParams ||
    new ViewParams({
      displayColumns: defaultCols,
      openPaths: new PathTree(),
    });

  if (baseSchema && tableRep.schema) {
    let nextSchema = tableRep.schema;
    for (const cid of tableRep.schema.columns) {
      const baseDn = baseSchema.displayName(cid);
      if (baseDn && baseDn !== cid) {
        nextSchema = nextSchema.withDisplayName(cid, baseDn);
      }
    }
    if (nextSchema !== tableRep.schema) {
      tableRep =
        typeof (tableRep as any).withSchema === "function"
          ? (tableRep as any).withSchema(nextSchema)
          : new reltab.TableRep(nextSchema, tableRep.rowData);
    }
  }

  const resolvedPageSize = viewMeta.pageSize || getDefaultPageSize();
  const resolvedPage = viewMeta.currentPage || 1;
  const effectiveSortKey: [string, boolean][] = viewMeta.effectiveSortKey || [];
  const projectedCols: string[] =
    viewMeta.projectedCols || resolvedViewParams.displayColumns || [];
  const isPivoted =
    resolvedViewParams.vpivots.length > 0 || Boolean(resolvedViewParams.showRoot);

  let viewQuery: reltab.QueryExp = baseQuery;
  if (!isPivoted) {
    if (showRecordCount && projectedCols.includes("Rec")) {
      viewQuery = viewQuery.extend("Rec", reltab.constVal(1));
    }
    if (projectedCols.length > 0) {
      viewQuery = viewQuery.project(projectedCols);
    }
    if (effectiveSortKey.length > 0) {
      viewQuery = viewQuery.sort(effectiveSortKey);
    }
  }

  const viewRequest = {
    baseQuery: JSON.parse(JSON.stringify(baseQuery, reltab.safeJsonReplacer)),
    displayColumns: resolvedViewParams.displayColumns || [],
    filterExp:
      resolvedViewParams.filterExp && resolvedViewParams.filterExp.opArgs?.length > 0
        ? JSON.parse(
            JSON.stringify(resolvedViewParams.filterExp, reltab.safeJsonReplacer)
          )
        : null,
    omniSearch: resolvedViewParams.omniSearch || "",
    sortKey: resolvedViewParams.sortKey || [],
    vpivots: resolvedViewParams.vpivots || [],
    pivotLeafColumn: resolvedViewParams.pivotLeafColumn ?? null,
    showRoot: Boolean(resolvedViewParams.showRoot),
    showRecordCount: Boolean(showRecordCount),
    openPaths:
      resolvedViewParams.openPaths &&
      typeof resolvedViewParams.openPaths.iter === "function"
        ? Array.from(resolvedViewParams.openPaths.iter())
        : [],
    aggMap: resolvedViewParams.aggMap || {},
    currentPage: resolvedPage,
    pageSize: resolvedPageSize,
    autoSortMaxRows: getAutoSortMaxRows(),
    knownFilterRowCount: null,
  };

  const queryView = new QueryView({
    baseQuery,
    query: viewQuery,
    fullRowQuery: !isPivoted
      ? effectiveSortKey.length > 0
        ? baseQuery.sort(effectiveSortKey)
        : baseQuery
      : null,
    histoMap: null,
    baseRowCount: viewMeta.baseRowCount,
    filterRowCount: viewMeta.filterRowCount,
    rowCount: viewMeta.totalRowCount,
    viewRequest,
  });

  const dataView = new PagedDataView(
    tableRep.schema,
    viewMeta.totalRowCount,
    viewMeta.offset,
    tableRep,
    resolvedPage,
    resolvedPageSize,
    Boolean(viewMeta.isPartialCache),
    {
      nPivots: resolvedViewParams.vpivots.length,
      showRoot: Boolean(resolvedViewParams.showRoot),
      openPaths: resolvedViewParams.openPaths,
    }
  );

  return {
    tableName: openMeta.tableName,
    baseSchema,
    dataView,
    queryView,
    resolvedViewParams,
  };
}

function getTabAndViewState(
  st: AppState,
  tabId: string | null | undefined
): { tab: TabEntry | null; viewState: ViewState | null; resolvedTabId: string | null } {
  const resolvedTabId = tabId !== undefined ? tabId : st.activeTabId;
  if (resolvedTabId != null && !st.tabs.isEmpty()) {
    const tab = st.tabs.find((t) => t.tabId === resolvedTabId) ?? null;
    if (tab) {
      return { tab, viewState: tab.viewState, resolvedTabId };
    }
  }
  return { tab: null, viewState: st.viewState, resolvedTabId: null };
}

export interface ReplayExtractionOptions {
  overrideViewParams?: ViewParams;
}

export async function replayExtractionChain(
  stateRef: StateRef<AppState>,
  tabId: string | null,
  remainingPipeline: ReadonlyArray<AppliedExtraction>,
  options?: ReplayExtractionOptions
): Promise<void> {
  const appState = mutableGet(stateRef);
  const { tab, viewState, resolvedTabId } = getTabAndViewState(appState, tabId);
  if (!viewState) {
    return;
  }

  const origPipeline = Array.isArray(tab?.uiState?.appliedExtractions)
    ? tab!.uiState.appliedExtractions
    : [];

  const survivingIds = new Set(remainingPipeline.map((r) => r.id));
  const removedOutputCols = new Set<string>();
  const survivingOutputCols = new Set<string>();
  for (const r of remainingPipeline) {
    for (const c of getRuleOutputColumns(r)) {
      survivingOutputCols.add(c);
    }
  }
  for (const r of origPipeline) {
    if (!survivingIds.has(r.id)) {
      for (const c of getRuleOutputColumns(r)) {
        if (!survivingOutputCols.has(c)) {
          removedOutputCols.add(c);
        }
      }
    }
  }

  // Determine root base table
  const baseRep = (viewState.baseQuery as any)?._rep;
  const activeQueryTable =
    baseRep && baseRep.operator === "table" && typeof baseRep.tableName === "string"
      ? baseRep.tableName
      : "";

  let rootBaseTable =
    origPipeline.length > 0 && origPipeline[0].parentViewName
      ? origPipeline[0].parentViewName
      : activeQueryTable
        ? activeQueryTable.replace(/(_rx\d+)+$/i, "")
        : "";
  let rootBaseSchema: reltab.Schema | null = null;
  let rootOpenResult: Awaited<ReturnType<typeof openBaseTableViewViaTauri>> = null;

  if (remainingPipeline.length === 0 && viewState.dsPath && hasTauriBinaryBridge()) {
    const prePrunedVp = pruneViewParamsForColumns(
      options?.overrideViewParams ?? viewState.viewParams,
      new Set<string>(),
      removedOutputCols
    );
    try {
      rootOpenResult = await openBaseTableViewViaTauri(
        viewState.dsPath,
        prePrunedVp,
        appState.showRecordCount
      );
      if (rootOpenResult) {
        rootBaseTable = rootOpenResult.tableName;
        rootBaseSchema = rootOpenResult.baseSchema;
      }
    } catch {
      rootOpenResult = null;
    }
  } else if (!rootBaseTable && viewState.dsPath && hasTauriBinaryBridge()) {
    try {
      rootOpenResult = await openBaseTableViewViaTauri(
        viewState.dsPath,
        undefined,
        appState.showRecordCount
      );
      if (rootOpenResult) {
        rootBaseTable = rootOpenResult.tableName;
        rootBaseSchema = rootOpenResult.baseSchema;
      }
    } catch {
      rootOpenResult = null;
    }
  }

  if (!rootBaseTable && viewState.dbc && viewState.dsPath) {
    const dbcAny = viewState.dbc as unknown as {
      getTableName?: (p: reltab.DataSourcePath) => Promise<string>;
    };
    if (typeof dbcAny.getTableName === "function") {
      rootBaseTable = await dbcAny.getTableName(viewState.dsPath);
    }
  }

  if (!rootBaseTable) {
    throw new Error("Cannot determine root base table for extraction replay");
  }

  const bridge = getHostBridge();
  let currentTableName = rootBaseTable;
  let currentSchema: reltab.Schema | null = rootBaseSchema;
  const rebuiltPipeline: AppliedExtraction[] = [];

  if (remainingPipeline.length > 0) {
    for (const step of remainingPipeline) {
      const prevParent = currentTableName;
      const reqPayload = buildCreateDerivedViewPayload(
        currentTableName,
        step,
        appState.showRecordCount
      );
      const resp = await bridge.invoke<{
        viewName: string;
        baseTable?: string;
        newColumns?: string[];
        schema: any;
      }>("pulex:create_derived_view", reqPayload);

      currentTableName = resp.viewName;
      currentSchema = reltab.Schema.fromJSON(resp.schema);
      const newCols = Array.isArray(resp.newColumns)
        ? resp.newColumns
        : getRuleOutputColumns(step);

      rebuiltPipeline.push({
        ...step,
        parentViewName: resp.baseTable || prevParent,
        viewName: resp.viewName,
        outputColumns: newCols.slice(),
      });
    }
  } else if (!currentSchema) {
    try {
      const rawSchema = await bridge.invoke<any>("pulex:get_table_schema", {
        tableName: rootBaseTable,
      });
      if (rawSchema) {
        currentSchema = reltab.Schema.fromJSON(rawSchema);
      }
    } catch {
      // Fallback: prune removed output columns from existing baseSchema
      if (viewState.baseSchema) {
        const keptCols = viewState.baseSchema.columns.filter(
          (c) => !removedOutputCols.has(c)
        );
        const keptMeta: Record<string, { displayName: string; columnType: string }> = {};
        for (const c of keptCols) {
          const md = viewState.baseSchema.columnMetadata[c];
          if (md) keptMeta[c] = md;
        }
        currentSchema = new reltab.Schema(
          viewState.baseSchema.dialect,
          keptCols,
          keptMeta
        );
      }
    }
  }

  const finalSchema = currentSchema || viewState.baseSchema;
  const validColSet = new Set<string>(finalSchema?.columns || []);
  if (appState.showRecordCount) {
    validColSet.add("Rec");
  }

  const sourceVp = options?.overrideViewParams ?? viewState.viewParams;
  const nextViewParams = pruneViewParamsForColumns(
    sourceVp,
    validColSet,
    removedOutputCols
  );
  const nextBaseQuery = reltab.tableQuery(currentTableName);

  const nextViewState =
    remainingPipeline.length === 0 && rootOpenResult
      ? (viewState
          .set("baseQuery", nextBaseQuery)
          .set("baseSchema", finalSchema)
          .set("viewParams", nextViewParams)
          .set("initialViewParams", nextViewParams)
          .set("queryView", rootOpenResult.queryView)
          .set("dataView", rootOpenResult.dataView)
          .set("currentPage", 1)
          .set("queryError", null) as ViewState)
      : (viewState
          .set("baseQuery", nextBaseQuery)
          .set("baseSchema", finalSchema)
          .set("viewParams", nextViewParams)
          .set("initialViewParams", nextViewParams)
          .set("queryView", null)
          .set("dataView", null)
          .set("currentPage", 1)
          .set("queryError", null) as ViewState);

  await awaitableUpdate_(stateRef, (st: AppState): AppState => {
    if (resolvedTabId != null) {
      const idx = st.tabs.findIndex((t) => t.tabId === resolvedTabId);
      if (idx < 0) return st;
      let next = applyTabViewStateUpdate(st, resolvedTabId, () => nextViewState);
      const updatedTab = next.tabs.get(idx);
      if (updatedTab) {
        const nextUi: TabUiState = createDefaultTabUiState({
          ...updatedTab.uiState,
          appliedExtractions: rebuiltPipeline,
        });
        next = next.set(
          "tabs",
          next.tabs.set(idx, updatedTab.set("uiState", nextUi) as TabEntry)
        ) as AppState;
        if (next.activeTabId === resolvedTabId) {
          next = syncActiveTabToAppState(next);
        }
      }
      return next;
    }
    return st.set("viewState", nextViewState) as AppState;
  });
}

export async function removeAppliedExtraction(
  stateRef: StateRef<AppState>,
  tabId: string | null,
  extractionId: string
): Promise<{ removedIds: string[]; deps: ExtractionDependencyReport }> {
  const st = mutableGet(stateRef);
  const { tab, viewState } = getTabAndViewState(st, tabId);
  const pipeline = Array.isArray(tab?.uiState?.appliedExtractions)
    ? tab!.uiState.appliedExtractions
    : [];

  const deps = computeExtractionDependencies(
    extractionId,
    pipeline,
    viewState?.viewParams
  );
  const toRemove = new Set<string>([extractionId, ...deps.dependentRuleIds]);
  const remaining = pipeline.filter((r) => !toRemove.has(r.id));

  await replayExtractionChain(stateRef, tabId, remaining);

  return {
    removedIds: Array.from(toRemove),
    deps,
  };
}

export async function resetAppliedExtractions(
  stateRef: StateRef<AppState>,
  tabId: string | null
): Promise<void> {
  await replayExtractionChain(stateRef, tabId, []);
}

export async function restoreExtractionChain(
  stateRef: StateRef<AppState>,
  tabId: string | null,
  previousPipeline: ReadonlyArray<AppliedExtraction>,
  previousViewParams?: ViewParams | null
): Promise<void> {
  await replayExtractionChain(stateRef, tabId, previousPipeline, {
    overrideViewParams: previousViewParams ?? undefined,
  });
}
