import { ViewParams } from "./ViewParams";
import { ViewState, getDefaultPageSize, setDefaultPageSize } from "./ViewState";
import { AppState, ExportFormat, IngestProgressInfo, ActiveLoadingFileInfo } from "./AppState";
import { PagedDataView, DataRow } from "./PagedDataView";
import * as reltab from "reltab";
import { Activity, ColumnListTypes } from "./components/defs";
import { Path, PathTree } from "aggtree";
import * as aggtree from "aggtree";
import {
  StateRef,
  update,
  mutableGet,
  awaitableUpdate_,
  addStateChangeListener,
  removeStateChangeListener,
} from "oneref";
import log from "loglevel";
import {
  DataSourcePath,
  DataSourceId,
  resolvePath,
  DataSourceConnection,
  and,
  col,
  constVal,
  NumericColumnHistogramData,
  SubExp,
  FilterExp,
} from "reltab";
import * as util from "./util";
import { QueryView } from "./QueryView";
import {
  MultipleLoadingManager,
  getCanonicalPathFromDSPath,
} from "./MultipleLoadingManager";
import { getHostBridge } from "host-bridge";
import { Intent } from "@blueprintjs/core";
import { getAppToaster } from "./appToaster";
import { DiscoveredLeafField } from "./types/NestedJsonContracts";
import { getAutoSortMaxRows } from "./PivotRequester";

export const DEFAULT_VISIBLE_COLS = 100;
export const MAX_VISIBLE_DISPLAY_COLS = 200;

function showMaxDisplayColsToast(requestedCount?: number): void {
  const toaster = getAppToaster();
  if (!toaster) return;
  const msg =
    typeof requestedCount === "number" && requestedCount > MAX_VISIBLE_DISPLAY_COLS
      ? `Display limited to ${MAX_VISIBLE_DISPLAY_COLS} of ${requestedCount} columns for table performance.`
      : `Maximum of ${MAX_VISIBLE_DISPLAY_COLS} visible columns reached.`;
  toaster.show({
    message: msg,
    intent: Intent.WARNING,
    timeout: 4000,
  });
}

function clampDisplayColumns(
  columns: string[],
  notifyOnClamp: boolean = true
): string[] {
  if (columns.length <= MAX_VISIBLE_DISPLAY_COLS) {
    return columns;
  }
  if (notifyOnClamp) {
    showMaxDisplayColsToast(columns.length);
  }
  return columns.slice(0, MAX_VISIBLE_DISPLAY_COLS);
}

export async function initAppState(
  rtc: reltab.ReltabConnection,
  stateRef: StateRef<AppState>
): Promise<void> {
  const st = await awaitableUpdate_(
    stateRef,
    (st: AppState): AppState =>
      st.set("rtc", rtc).set("initialized", true) as AppState
  );
  log.debug("initAppState: st: ", st.toJS());
}

export async function setActivity(
  activity: Activity,
  stateRef: StateRef<AppState>
) {
  await awaitableUpdate_(
    stateRef,
    (st: AppState): AppState => {
      let next = st.set("activity", activity) as AppState;
      if (activity === "Parse") {
        next = next.set("regexDialogOpen", true) as AppState;
      } else {
        next = next
          .set("regexDialogOpen", false)
          .set("parseTargetCol", null) as AppState;
      }
      return next;
    }
  );
}

export async function startAppLoadingTimer(
  stateRef: StateRef<AppState>
): Promise<void> {
  // hard to precisely type the path-dependent type of pathUpdater, so use any
  const ltUpdater = util.pathUpdater(stateRef, ["appLoadingTimer"]) as any;
  update(
    stateRef,
    (st: AppState): AppState =>
      st.set(
        "appLoadingTimer",
        st.appLoadingTimer.run(200, ltUpdater)
      ) as AppState
  );
}

export async function stopAppLoadingTimer(
  stateRef: StateRef<AppState>
): Promise<void> {
  update(
    stateRef,
    (st: AppState): AppState =>
      st.set("appLoadingTimer", st.appLoadingTimer.stop()) as AppState
  );
}

// replace current view in AppState with a query on the specified
// dataSource
export const setQueryView = async (
  stateRef: StateRef<AppState>,
  dsc: DataSourceConnection,
  sqlQuery: string,
  showColumnHistograms: boolean
): Promise<void> => {
  const appState = mutableGet(stateRef);

  const baseQuery = reltab.sqlQuery(sqlQuery);
  const baseSchema = await aggtree.getBaseSchema(
    dsc,
    baseQuery,
    appState.showRecordCount
  );

  // start off with all columns displayed (capped to first 100 for ultra-wide schemas):
  const displayColumns =
    baseSchema.columns.length > DEFAULT_VISIBLE_COLS
      ? baseSchema.columns.slice(0, DEFAULT_VISIBLE_COLS)
      : baseSchema.columns.slice();

  const openPaths = new PathTree();
  const initialViewParams = new ViewParams({
    displayColumns,
    openPaths,
    showColumnHistograms,
  });

  const viewState = new ViewState({
    dbc: dsc,
    baseSchema,
    baseQuery,
    viewParams: initialViewParams,
    initialViewParams,
    pageSize: getDefaultPageSize(),
  });

  // We explicitly set rather than merge() because merge
  // will attempt to deep convert JS objects to Immutables

  await awaitableUpdate_(
    stateRef,
    (st: AppState): AppState => st.set("viewState", viewState) as AppState
  );
};

function buildEffectiveFilterExpForView(
  baseSchema: reltab.Schema,
  vp: ViewParams
): reltab.FilterExp {
  const baseFilter = vp.filterExp || new reltab.FilterExp();
  const omni = (vp.omniSearch || "").trim();
  if (!omni) {
    return baseFilter;
  }
  const searchableCols = (baseSchema?.columns || []).filter(
    (c) => !c.startsWith("_") && c !== "Rec"
  );
  if (searchableCols.length === 0) {
    return baseFilter;
  }
  const omniRel = new reltab.OmniSearchRelExp(vp.omniSearch, searchableCols);
  if (baseFilter.opArgs.length === 0) {
    return new reltab.FilterExp("AND", [omniRel]);
  }
  if (baseFilter.op === "AND") {
    return new reltab.FilterExp("AND", [...baseFilter.opArgs, omniRel]);
  }
  return new reltab.FilterExp("AND", [baseFilter, omniRel]);
}

export const replaceCurrentView = async (
  dsPath: DataSourcePath,
  stateRef: StateRef<AppState>,
  viewParams?: ViewParams,
  forceReopen?: boolean
): Promise<void> => {
  log.debug("*** replaceCurrentView: dsPath: ", dsPath, " forceReopen: ", forceReopen);
  const appState = mutableGet(stateRef);

  const manager = MultipleLoadingManager.getInstance();
  const canon = getCanonicalPathFromDSPath(dsPath);
  const key = JSON.stringify(dsPath);
  const ramCache = !forceReopen
    ? manager.getFirstPageCache(canon) || manager.getFirstPageCache(key)
    : null;

  let clampedInputViewParams = viewParams;
  if (
    clampedInputViewParams &&
    clampedInputViewParams.displayColumns.length > MAX_VISIBLE_DISPLAY_COLS
  ) {
    clampedInputViewParams = clampedInputViewParams.set(
      "displayColumns",
      clampDisplayColumns(clampedInputViewParams.displayColumns, false)
    ) as ViewParams;
  }

  let bridge: ReturnType<typeof getHostBridge> | null = null;
  try {
    bridge = getHostBridge();
  } catch {
    bridge = null;
  }
  const hasTauriBinaryRuntime =
    bridge != null &&
    bridge.engineName === "tauri" &&
    typeof bridge.invokeBinary === "function" &&
    ((typeof window !== "undefined" &&
      Boolean((window as any).__TAURI__?.core?.invoke)) ||
      typeof (globalThis as any).__tauriMockInvoke === "function");

  if (!ramCache && hasTauriBinaryRuntime && bridge) {
    const reqPayload: Record<string, any> = {
      dsPath,
      forceReopen: Boolean(forceReopen),
      showRecordCount: Boolean(appState.showRecordCount),
      pageSize: getDefaultPageSize(),
      autoSortMaxRows: getAutoSortMaxRows(),
    };
    if (clampedInputViewParams) {
      reqPayload.displayColumns = clampedInputViewParams.displayColumns || [];
      reqPayload.filterExp =
        clampedInputViewParams.filterExp &&
        clampedInputViewParams.filterExp.opArgs?.length > 0
          ? JSON.parse(
              JSON.stringify(
                clampedInputViewParams.filterExp,
                reltab.safeJsonReplacer
              )
            )
          : null;
      reqPayload.omniSearch = clampedInputViewParams.omniSearch || "";
      reqPayload.sortKey = clampedInputViewParams.sortKey || [];
      reqPayload.vpivots = clampedInputViewParams.vpivots || [];
      reqPayload.pivotLeafColumn =
        clampedInputViewParams.pivotLeafColumn ?? null;
      reqPayload.showRoot = Boolean(clampedInputViewParams.showRoot);
      reqPayload.openPaths =
        clampedInputViewParams.openPaths &&
        typeof clampedInputViewParams.openPaths.iter === "function"
          ? Array.from(clampedInputViewParams.openPaths.iter())
          : [];
      reqPayload.aggMap = clampedInputViewParams.aggMap || {};
    }

    const u8 = await bridge.invokeBinary("pulex:open_table_view", reqPayload);
    if (u8 && u8.byteLength > 0) {
      let tableRep = reltab.arrowIPCToTableRep(u8);
      const rawMeta = (tableRep as any).arrowTable?.schema?.metadata;
      const getMeta = (metaKey: string): string | undefined =>
        rawMeta instanceof Map ? rawMeta.get(metaKey) : rawMeta?.[metaKey];

      const openMetaStr = getMeta("pulexOpenMeta");
      if (openMetaStr) {
        const openMeta = JSON.parse(openMetaStr);
        if (openMeta.isContainer) {
          await setActivity("DataSource", stateRef);
          return;
        }
        const viewMetaStr = getMeta("pulexViewMeta");
        if (viewMetaStr && openMeta.tableName && openMeta.baseSchema) {
          const viewMeta = JSON.parse(viewMetaStr);
          const dbc = await appState.rtc.connect(dsPath.sourceId);
          const baseSchema = reltab.Schema.fromJSON(openMeta.baseSchema);
          const baseQuery = reltab.tableQuery(openMeta.tableName);
          const defaultDisplayCols: string[] = Array.isArray(
            openMeta.displayColumns
          )
            ? openMeta.displayColumns
            : baseSchema.columns.length > DEFAULT_VISIBLE_COLS
              ? baseSchema.columns.slice(0, DEFAULT_VISIBLE_COLS)
              : baseSchema.columns.slice();

          const effectiveViewParams =
            clampedInputViewParams ||
            new ViewParams({
              displayColumns: clampDisplayColumns(defaultDisplayCols, false),
              openPaths: new PathTree(),
            });
          const initialViewParams = effectiveViewParams;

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

          let histoMap: reltab.ColumnHistogramMap | null = null;
          if (effectiveViewParams.showColumnHistograms) {
            try {
              const res = await bridge.invoke<reltab.ColumnHistogramMap | null>(
                "pulex:get_column_histograms",
                {
                  baseQuery: JSON.parse(
                    JSON.stringify(baseQuery, reltab.safeJsonReplacer)
                  ),
                }
              );
              if (res && typeof res === "object") {
                histoMap = res;
              }
            } catch (histErr) {
              log.warn(
                "[Actions] Non-fatal histogram fetch failed on open:",
                histErr
              );
            }
          }

          const effectiveFilterExp = buildEffectiveFilterExpForView(
            baseSchema,
            effectiveViewParams
          );
          const filterQuery =
            effectiveFilterExp.opArgs.length > 0
              ? baseQuery.filter(effectiveFilterExp)
              : baseQuery;
          const effectiveSortKey: [string, boolean][] =
            viewMeta.effectiveSortKey || [];
          const projectedCols: string[] =
            viewMeta.projectedCols || effectiveViewParams.displayColumns || [];
          const isPivoted =
            effectiveViewParams.vpivots.length > 0 ||
            Boolean(effectiveViewParams.showRoot);

          let viewQuery: reltab.QueryExp;
          if (isPivoted) {
            viewQuery = filterQuery;
          } else {
            let flatQuery = filterQuery;
            if (appState.showRecordCount && projectedCols.includes("Rec")) {
              flatQuery = flatQuery.extend("Rec", reltab.constVal(1));
            }
            if (projectedCols.length > 0) {
              flatQuery = flatQuery.project(projectedCols);
            }
            if (effectiveSortKey.length > 0) {
              flatQuery = flatQuery.sort(effectiveSortKey);
            }
            viewQuery = flatQuery;
          }

          const fullRowQuery = !isPivoted
            ? effectiveSortKey.length > 0
              ? filterQuery.sort(effectiveSortKey)
              : filterQuery
            : null;

          const resolvedPageSize = viewMeta.pageSize || getDefaultPageSize();
          const resolvedPage = viewMeta.currentPage || 1;

          const viewRequest = {
            baseQuery: JSON.parse(
              JSON.stringify(baseQuery, reltab.safeJsonReplacer)
            ),
            displayColumns: effectiveViewParams.displayColumns || [],
            filterExp:
              effectiveViewParams.filterExp &&
              effectiveViewParams.filterExp.opArgs?.length > 0
                ? JSON.parse(
                    JSON.stringify(
                      effectiveViewParams.filterExp,
                      reltab.safeJsonReplacer
                    )
                  )
                : null,
            omniSearch: effectiveViewParams.omniSearch || "",
            sortKey: effectiveViewParams.sortKey || [],
            vpivots: effectiveViewParams.vpivots || [],
            pivotLeafColumn: effectiveViewParams.pivotLeafColumn ?? null,
            showRoot: Boolean(effectiveViewParams.showRoot),
            showRecordCount: Boolean(appState.showRecordCount),
            openPaths:
              effectiveViewParams.openPaths &&
              typeof effectiveViewParams.openPaths.iter === "function"
                ? Array.from(effectiveViewParams.openPaths.iter())
                : [],
            aggMap: effectiveViewParams.aggMap || {},
            currentPage: resolvedPage,
            pageSize: resolvedPageSize,
            autoSortMaxRows: getAutoSortMaxRows(),
            knownFilterRowCount: null,
          };

          const queryView = new QueryView({
            baseQuery,
            query: viewQuery,
            fullRowQuery,
            histoMap,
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
              nPivots: effectiveViewParams.vpivots.length,
              showRoot: Boolean(effectiveViewParams.showRoot),
              openPaths: effectiveViewParams.openPaths,
            }
          );

          const viewState = new ViewState({
            dbc,
            dsPath,
            baseSchema,
            baseQuery,
            viewParams: effectiveViewParams,
            initialViewParams,
            pageSize: resolvedPageSize,
            currentPage: resolvedPage,
            queryView,
            dataView,
          });

          await awaitableUpdate_(
            stateRef,
            (st: AppState): AppState => st.set("viewState", viewState) as AppState
          );

          try {
            MultipleLoadingManager.getInstance().markReady(dsPath);
          } catch {}
          return;
        }
      }
    }
  }

  const targetNode = await resolvePath(appState.rtc, dsPath);
  if (targetNode.isContainer) {
    await setActivity("DataSource", stateRef);
    return;
  }

  const dbc = await appState.rtc.connect(dsPath.sourceId);

  const { path } = dsPath;
  const lastSeg = path[path.length - 1];
  const baseTableName =
    !lastSeg || lastSeg === "."
      ? dsPath.sourceId && typeof (dsPath.sourceId as any).resourceId === "string"
        ? (dsPath.sourceId as any).resourceId.split(/[/\\]/).pop() || "dataset"
        : "dataset"
      : lastSeg;

  let queryTableName: string;
  let baseSchema: reltab.Schema;
  let initialDataView: PagedDataView | null = null;

  if (ramCache) {
    log.info(
      `[Actions] RAM First-Page Micro-Cache HIT for ${baseTableName} (${ramCache.totalRowCount} rows)`
    );
    // Ensure DuckDB view is bound to the live Parquet cache path (guards against stale views after project reset/purge)
    try {
      queryTableName = await dbc.getTableName(dsPath, { forceReopen: false });
    } catch {
      queryTableName = ramCache.tableName;
    }
    baseSchema = ramCache.fullSchema || ramCache.schema;

    const cachedRowCount =
      typeof (ramCache.tableRep as any)?.getLength === "function"
        ? (ramCache.tableRep as any).getLength()
        : ramCache.tableRep?.rowData?.length || 0;
    const pSize = getDefaultPageSize();
    const isPartialCache = cachedRowCount < Math.min(ramCache.totalRowCount, pSize);
    initialDataView = new PagedDataView(
      ramCache.tableRep?.schema || ramCache.schema,
      ramCache.totalRowCount,
      0,
      ramCache.tableRep,
      1,
      pSize,
      isPartialCache,
      { nPivots: 0, showRoot: false, openPaths: null }
    );
  } else {
    queryTableName = await dbc.getTableName(dsPath, { forceReopen });
    const bQuery = reltab.tableQuery(queryTableName);
    baseSchema = await aggtree.getBaseSchema(
      dbc,
      bQuery,
      appState.showRecordCount
    );
  }

  const baseQuery = reltab.tableQuery(queryTableName);

  // start off with all columns displayed (capped to first 100 for ultra-wide schemas):
  const displayColumns =
    baseSchema.columns.length > DEFAULT_VISIBLE_COLS
      ? baseSchema.columns.slice(0, DEFAULT_VISIBLE_COLS)
      : baseSchema.columns.slice();

  const openPaths = new PathTree();
  if (!viewParams) {
    viewParams = new ViewParams({
      displayColumns,
      openPaths,
    });
  } else if (viewParams.displayColumns.length > MAX_VISIBLE_DISPLAY_COLS) {
    viewParams = viewParams.set(
      "displayColumns",
      clampDisplayColumns(viewParams.displayColumns, false)
    ) as ViewParams;
  }
  const initialViewParams = viewParams;

  const viewState = new ViewState({
    dbc,
    dsPath,
    baseSchema,
    baseQuery,
    viewParams,
    initialViewParams,
    pageSize: getDefaultPageSize(),
    dataView: initialDataView,
  });

  // We explicitly set rather than merge() because merge
  // will attempt to deep convert JS objects to Immutables

  await awaitableUpdate_(
    stateRef,
    (st: AppState): AppState => st.set("viewState", viewState) as AppState
  );

  // Automatically sync file status to MultipleLoadingManager (Ready 100%)
  try {
    MultipleLoadingManager.getInstance().markReady(dsPath);
  } catch { }
};

/**
 * Wait until PivotRequester loads the first dataView for the current ViewState
 */
export const waitForDataView = (
  stateRef: StateRef<AppState>,
  timeoutMs: number = 8000
): Promise<PagedDataView | null> => {
  return new Promise((resolve) => {
    const curState = mutableGet(stateRef);
    if (curState.viewState?.dataView) {
      return resolve(curState.viewState.dataView);
    }

    let resolved = false;
    let timer: any = null;
    let listenerId: number | null = null;

    const cleanup = () => {
      if (listenerId !== null) {
        removeStateChangeListener(stateRef, listenerId);
        listenerId = null;
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve(mutableGet(stateRef).viewState?.dataView || null);
      }
    }, timeoutMs);

    listenerId = addStateChangeListener(stateRef, (st) => {
      if (!resolved && st.viewState?.dataView) {
        resolved = true;
        cleanup();
        resolve(st.viewState.dataView);
      }
    });
  });
};

export const reopenCurrentView = async (
  stateRef: StateRef<AppState>
): Promise<void> => {
  const appState = mutableGet(stateRef);
  const curVs = appState.viewState;
  const dsPath = curVs?.dsPath;
  if (!dsPath) return;

  try {
    await startAppLoadingTimer(stateRef);
    const curViewParams = curVs?.viewParams;
    const baseRep = (curVs?.baseQuery as any)?._rep;
    const activeTableName =
      baseRep && baseRep.operator === "table" && typeof baseRep.tableName === "string"
        ? baseRep.tableName
        : null;

    // Preserve active Derived View (_rx*) across Engine crash recovery / reload
    if (activeTableName && /_rx\d+/.test(activeTableName) && curVs?.dbc) {
      try {
        await curVs.dbc.getTableName(dsPath, { forceReopen: false });
        const derivedQuery = reltab.tableQuery(activeTableName);
        const baseSchema = await aggtree.getBaseSchema(
          curVs.dbc,
          derivedQuery,
          appState.showRecordCount
        );
        const restoredVs = new ViewState({
          dbc: curVs.dbc,
          dsPath,
          baseSchema,
          baseQuery: derivedQuery,
          viewParams: curViewParams || curVs.initialViewParams,
          initialViewParams: curVs.initialViewParams,
          pageSize: getDefaultPageSize(),
          dataView: null,
        });
        await awaitableUpdate_(
          stateRef,
          (st: AppState): AppState => st.set("viewState", restoredVs) as AppState
        );
        await waitForDataView(stateRef, 8000);
        return;
      } catch (derivedErr) {
        log.warn(
          `[Actions] Derived view ${activeTableName} unavailable after recovery, falling back to base dataset:`,
          derivedErr
        );
        await replaceCurrentView(dsPath, stateRef, undefined, false).catch(() =>
          replaceCurrentView(dsPath, stateRef, undefined, true)
        );
        await waitForDataView(stateRef, 8000);
        return;
      }
    }

    try {
      await replaceCurrentView(dsPath, stateRef, curViewParams, false);
    } catch {
      await replaceCurrentView(dsPath, stateRef, curViewParams, true);
    }
    await waitForDataView(stateRef, 8000);
  } finally {
    stopAppLoadingTimer(stateRef);
  }
};

export const openDataSourcePath = async (
  path: DataSourcePath,
  stateRef: StateRef<AppState>,
  viewParams?: ViewParams
): Promise<void> => {
  const appState = mutableGet(stateRef);

  const modifiedViewParams =
    appState.viewState?.viewParams !== appState.viewState?.initialViewParams;

  if (modifiedViewParams) {
    setViewConfirmDialogOpen(true, path, stateRef);
  } else {
    const isAlreadyLoading =
      appState.activeLoadingFile && appState.activeLoadingFile.isLoading;
    const manager = MultipleLoadingManager.getInstance();
    const key = JSON.stringify(path);
    const canon = getCanonicalPathFromDSPath(path);
    const item = manager.getItem(key) || manager.getItemByCanonical(canon);
    const isFileAlreadyReady = item && item.status === "ready";
    const ramCache = manager.getFirstPageCache(canon) || manager.getFirstPageCache(key);

    const lastSeg = path.path[path.path.length - 1];
    const fileName =
      !lastSeg || lastSeg === "."
        ? path.sourceId && typeof (path.sourceId as any).resourceId === "string"
          ? (path.sourceId as any).resourceId.split(/[/\\]/).pop() || "dataset"
          : "dataset"
        : lastSeg;

    if (!isAlreadyLoading && !ramCache) {
      setActiveLoadingFile(
        {
          isLoading: true,
          fileName,
          dsPath: path,
          percent: isFileAlreadyReady ? 100 : 0,
          statusText: isFileAlreadyReady
            ? "Opening table view... 100% completed"
            : "Processing dataset with columnar engine...",
        },
        stateRef
      );
    }

    const prevCursor =
      typeof document !== "undefined" && document.body
        ? document.body.style.cursor
        : "";
    if (ramCache && typeof document !== "undefined" && document.body) {
      document.body.style.cursor = "wait";
    }

    try {
      manager.pause();
      if (!ramCache) {
        await startAppLoadingTimer(stateRef);
      }
      await replaceCurrentView(path, stateRef, viewParams);
      const dv = await waitForDataView(stateRef, 8000);
      if (dv && (!ramCache || ramCache.pageSize !== getDefaultPageSize())) {
        try {
          const vs = mutableGet(stateRef).viewState;
          if (vs && vs.baseSchema && (dv.tableRep || dv.rawData)) {
            const pSize = getDefaultPageSize();
            const tableName =
              (vs.baseQuery as any)?._rep?.tableName || fileName;
            const cachedTableRep = dv.tableRep
              ? dv.tableRep.schema === dv.schema
                ? dv.tableRep
                : typeof (dv.tableRep as any).withSchema === "function"
                ? (dv.tableRep as any).withSchema(dv.schema)
                : dv.tableRep
              : new reltab.TableRep(dv.schema, dv.rawData);
            manager.setFirstPageCache(canon, {
              tableName,
              schema: dv.schema,
              fullSchema: vs.baseSchema,
              tableRep: cachedTableRep,
              totalRowCount: dv.totalRowCount,
              pageSize: pSize,
              bufferPages: 3,
              cachedAt: Date.now(),
            });
          }
        } catch { }
      }
    } catch (err: any) {
      console.error("[openDataSourcePath] Ingestion failed:", err?.stack || err);
      const errMsg = err?.message || String(err);
      try {
        const mgr = manager as any;
        if (typeof mgr.markError === "function") {
          mgr.markError(path, errMsg);
        } else {
          const existing = mgr.getItem(key) || mgr.getItemByCanonical(canon);
          if (existing) {
            const errorItem = {
              ...existing,
              status: "error",
              error: errMsg,
              version: (existing.version || 0) + 1,
            };
            mgr.files.set(existing.key, errorItem);
            const siblingKeys = mgr.canonicalMap?.get(existing.canonicalPath);
            if (siblingKeys) {
              for (const sKey of siblingKeys) {
                const sib = mgr.files.get(sKey);
                if (sib) {
                  mgr.files.set(sKey, {
                    ...sib,
                    status: "error",
                    error: errMsg,
                    version: (sib.version || 0) + 1,
                  });
                }
              }
            }
          } else {
            mgr.files.set(key, {
              key,
              canonicalPath: canon,
              dsPath: path,
              dsc: null,
              fileName,
              status: "error",
              error: errMsg,
              percent: 0,
              priority: 0,
              addedTime: Date.now(),
              version: 1,
            });
          }
          mgr.activeItems?.delete(key);
          if (typeof mgr.notify === "function") {
            mgr.notify();
          }
        }
      } catch (mErr) {
        console.error("[openDataSourcePath] Error updating MultipleLoadingManager status:", mErr);
      }
      setActiveLoadingFile(
        {
          isLoading: false,
          fileName,
          dsPath: path,
          percent: 0,
          error: errMsg,
        },
        stateRef
      );
    } finally {
      if (ramCache && typeof document !== "undefined" && document.body) {
        document.body.style.cursor = prevCursor || "default";
      }
      if (!ramCache) {
        stopAppLoadingTimer(stateRef);
      }
      const cur = mutableGet(stateRef).activeLoadingFile;
      if (!cur?.error) {
        setActiveLoadingFile(null, stateRef);
      }
      manager.resume();
    }
  }
};

// helper to hoist a ViewParams => ViewParams fn to an AppState => AppState
// Always resets the viewport
const vpUpdate =
  (f: (vp: ViewParams) => ViewParams) =>
    (s: AppState): AppState => {
      let nextState = s.updateIn(["viewState", "viewParams"], (vpu: unknown) =>
        f(vpu as ViewParams)
      ) as AppState;
      if (nextState.viewState) {
        nextState = nextState.update("viewState", (vs) =>
          vs!.set("currentPage", 1)
        ) as AppState;
      }
      return nextState;
    };

export function setDisplayColumns(
  columns: string[],
  stateRef: StateRef<AppState>
): void {
  const clamped = clampDisplayColumns(columns, true);
  update(
    stateRef,
    vpUpdate(
      (viewParams) => viewParams.set("displayColumns", clamped) as ViewParams
    )
  );
}

export function showAllColumns(
  allColumns: string[],
  stateRef: StateRef<AppState>
): void {
  const clamped = clampDisplayColumns(allColumns, true);
  update(
    stateRef,
    vpUpdate(
      (viewParams) => viewParams.set("displayColumns", clamped) as ViewParams
    )
  );
}

export const toggleShown = (
  cid: string,
  stateRef: StateRef<AppState>
): void => {
  const curState = mutableGet(stateRef);
  const currentCols = curState.viewState?.viewParams?.displayColumns || [];
  const isCurrentlyShown = currentCols.includes(cid);
  if (!isCurrentlyShown && currentCols.length >= MAX_VISIBLE_DISPLAY_COLS) {
    showMaxDisplayColsToast();
    return;
  }
  update(
    stateRef,
    vpUpdate((viewParams) => {
      const cols = viewParams.displayColumns;
      if (!cols.includes(cid) && cols.length >= MAX_VISIBLE_DISPLAY_COLS) {
        return viewParams;
      }
      return viewParams.toggleShown(cid);
    })
  );
};
export const toggleAllShown = (stateRef: StateRef<AppState>): void => {
  const curState = mutableGet(stateRef);
  const vs = curState.viewState;
  if (!vs) return;
  const schema = vs.baseSchema;
  const viewParams = vs.viewParams;
  const allShown =
    schema.columns.length > 0 &&
    viewParams.displayColumns.length >=
      Math.min(schema.columns.length, MAX_VISIBLE_DISPLAY_COLS);
  if (allShown) {
    setDisplayColumns([], stateRef);
  } else {
    showAllColumns(schema.columns, stateRef);
  }
};

export const applyColumnsChanges = (
  nextDisplayColumns: string[],
  nextVpivots: string[],
  nextSortKey: [string, boolean][],
  stateRef: StateRef<AppState>
): void => {
  const clampedDisplayColumns = clampDisplayColumns(nextDisplayColumns, true);
  update(
    stateRef,
    vpUpdate((viewParams) =>
      viewParams
        .set("displayColumns", clampedDisplayColumns)
        .set("vpivots", nextVpivots)
        .set("sortKey", nextSortKey) as ViewParams
    )
  );
};
export const togglePivot = (
  cid: string,
  stateRef: StateRef<AppState>
): void => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.togglePivot(cid))
  );
};
export const toggleSort = (cid: string, stateRef: StateRef<AppState>): void => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.toggleSort(cid))
  );
};
export const setSortDir = (
  cid: string,
  asc: boolean,
  stateRef: StateRef<AppState>
): void => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.setSortDir(cid, asc))
  );
};
export const toggleShowRoot = (stateRef: StateRef<AppState>): void => {
  update(
    stateRef,
    vpUpdate(
      (viewParams) =>
        viewParams.set("showRoot", !viewParams.showRoot) as ViewParams
    )
  );
};
export const setShowColumnHistograms = (
  stateRef: StateRef<AppState>,
  showColumnHistograms: boolean
): void => {
  update(
    stateRef,
    vpUpdate(
      (viewParams) =>
        viewParams.set(
          "showColumnHistograms",
          showColumnHistograms
        ) as ViewParams
    )
  );
};
export const toggleShowColumnHistograms = (
  stateRef: StateRef<AppState>
): void => {
  update(
    stateRef,
    vpUpdate(
      (viewParams) =>
        viewParams.set(
          "showColumnHistograms",
          !viewParams.showColumnHistograms
        ) as ViewParams
    )
  );
};

export const reorderColumnList = (dstProps: any, srcProps: any) => {
  log.debug("reorderColumnList: ", dstProps, srcProps);

  if (dstProps.columnListType !== srcProps.columnListType) {
    log.debug("mismatched column list types, ignoring...");
    return;
  }

  const fieldKey = dstProps.columnListType;
  const isSortKey = fieldKey === ColumnListTypes.SORT;
  update(
    dstProps.stateRef,
    vpUpdate((viewParams) => {
      let colList = viewParams.get(fieldKey).slice();

      if (isSortKey) {
        const srcSortKey = srcProps.rowData;
        const srcIndex = colList.findIndex((k: any) => k[0] === srcSortKey[0]);

        if (srcIndex === -1) {
          return viewParams;
        } // remove source from its current position:

        colList.splice(srcIndex, 1);
        const dstSortKey = dstProps.rowData;
        const dstIndex = colList.findIndex((k: any) => k[0] === dstSortKey[0]);

        if (dstIndex === -1) {
          return viewParams;
        }

        colList.splice(dstIndex, 0, srcSortKey);
        return viewParams.set(fieldKey, colList) as ViewParams;
      } else {
        const srcColumnId = srcProps.rowData;
        const srcIndex = colList.indexOf(srcColumnId);

        if (srcIndex === -1) {
          return viewParams;
        } // remove source from its current position:

        colList.splice(srcIndex, 1);
        const dstColumnId = dstProps.rowData;
        const dstIndex = colList.indexOf(dstColumnId);

        if (dstIndex === -1) {
          return viewParams;
        }

        colList.splice(dstIndex, 0, srcColumnId);

        if (fieldKey === "vpivots") {
          // evil hack
          return viewParams.setVPivots(colList);
        } else {
          return viewParams.set(fieldKey, colList) as ViewParams;
        }
      }
    })
  );
};
/*
 * single column version of setting sort key
 * (until we implement compound sort keys)
 */

export const setSortKey = (
  sortKey: Array<[string, boolean]>,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (st: AppState): AppState => {
    const nextSt = vpUpdate(
      (viewParams) => viewParams.set("sortKey", sortKey) as ViewParams
    )(st);
    return nextSt;
  });
};

export const setColumnOrder = (
  displayColumns: Array<string>,
  stateRef: StateRef<AppState>
) => {
  const clamped = clampDisplayColumns(displayColumns, true);
  update(stateRef, (s: AppState): AppState => {
    if (!s.viewState) return s;
    const nextVP = s.viewState.viewParams.set(
      "displayColumns",
      clamped
    ) as ViewParams;
    return s.update("viewState", (vs) => vs!.set("viewParams", nextVP)) as AppState;
  });
};

export const openPath = (path: Path, stateRef: StateRef<AppState>) => {
  log.info("openPath: opening path: ", path);
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.openPath(path))
  );
};

export const closePath = (path: Path, stateRef: StateRef<AppState>) => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.closePath(path))
  );
};

export const setAggFn = (
  cid: string,
  aggFn: reltab.AggFn,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.setAggFn(cid, aggFn))
  );
};

export const updateViewport = (
  top: number,
  bottom: number,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    (st) =>
      st.update(
        "viewState",
        (vs) =>
          vs!.set("viewportTop", top).set("viewportBottom", bottom) as ViewState
      ) as AppState
  );
};

export const setPage = (
  page: number,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    (st) =>
      st.update("viewState", (vs) => {
        if (!vs) return vs;
        const totalRows = vs.queryView?.rowCount ?? 0;
        const totalPages = Math.max(1, Math.ceil(totalRows / vs.pageSize));
        const targetPage = Math.min(Math.max(1, page), totalPages);
        let nextVs = vs.set("currentPage", targetPage) as ViewState;
        if (nextVs.dataView) {
          nextVs = nextVs.set(
            "dataView",
            nextVs.dataView.withPage(targetPage)
          ) as ViewState;
        }
        return nextVs;
      }) as AppState
  );
};

export const setPageSize = (
  size: number,
  stateRef: StateRef<AppState>
) => {
  const validSize = Math.max(1, Math.floor(size));
  setDefaultPageSize(validSize);
  update(
    stateRef,
    (st) =>
      st.update("viewState", (vs) => {
        if (!vs) return vs;
        let nextVs = vs.set("pageSize", validSize).set("currentPage", 1) as ViewState;
        return nextVs;
      }) as AppState
  );
  try {
    MultipleLoadingManager.getInstance().rewarmAllReadyCaches(validSize);
  } catch (err) {
    log.warn("[actions.setPageSize] Error triggering rewarmAllReadyCaches:", err);
  }
};

export const setIngestProgress = (
  info: IngestProgressInfo,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (st) => st.set("ingestProgress", info) as AppState);
};

export const setActiveLoadingFile = (
  info: ActiveLoadingFileInfo | null,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (st) => st.set("activeLoadingFile", info) as AppState);
};

export const setDefaultFormatOptions = (
  colType: string,
  opts: any,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    vpUpdate(
      (viewParams) =>
        viewParams.setIn(["defaultFormats", colType], opts) as ViewParams
    )
  );
};

export const setColumnFormatOptions = (
  cid: string,
  opts: any,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.setColumnFormat(cid, opts))
  );
};

export const setShowHiddenCols = (
  show: boolean,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    vpUpdate(
      (viewParams) => viewParams.set("showHiddenCols", show) as ViewParams
    )
  );
};

export const setExportBeginDialogOpen = (
  openState: boolean,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (s) => s.set("exportBeginDialogOpen", openState));
};

export const setExportProgressDialogOpen = (
  openState: boolean,
  exportPathBaseName: string,
  stateRef: StateRef<AppState>
) => {
  log.debug("exportProgressDialogOpen: ", exportPathBaseName);
  update(
    stateRef,
    (s) =>
      s
        .set("exportProgressDialogOpen", openState)
        .set("exportPathBaseName", exportPathBaseName) as AppState
  );
};
export const setExportFormat = (
  exportFormat: ExportFormat,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (s) => s.set("exportFormat", exportFormat));
};

export const setExportPath = (
  exportPath: string,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (s) => s.set("exportPath", exportPath));
};

export const setViewConfirmDialogOpen = (
  openState: boolean,
  path: DataSourcePath | null,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    (s) =>
      s
        .set("viewConfirmDialogOpen", openState)
        .set("viewConfirmSourcePath", path) as AppState
  );
};

export const setExportProgress = (
  percentComplete: number,
  stateRef: StateRef<AppState>
) => {
  update(stateRef, (s) => s.set("exportPercent", percentComplete) as AppState);
};

export const setFilter = (
  fe: reltab.FilterExp,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    vpUpdate((viewParams) => viewParams.set("filterExp", fe) as ViewParams)
  );
};

export const appendFilterRuleToExp = (
  prevFE: reltab.FilterExp | null | undefined,
  colId: string,
  val: any
): reltab.FilterExp => {
  return appendFilterRuleWithOpToExp(prevFE, colId, "EQ", val);
};

export const appendFilterRuleWithOpToExp = (
  prevFE: reltab.FilterExp | null | undefined,
  colId: string,
  op: reltab.RelOp,
  val: any
): reltab.FilterExp => {
  let newRelExp: reltab.RelExp;
  const opStr = String(op);
  const isNeg = opStr === "NEQ" || opStr === "<>" || opStr === "NOTNULL";

  if (val === null || val === undefined) {
    newRelExp = isNeg
      ? new reltab.UnaryRelExp("NOTNULL", reltab.col(colId))
      : new reltab.UnaryRelExp("ISNULL", reltab.col(colId));
  } else {
    let expVal: any = val;
    if (expVal instanceof Date) {
      const pad = (n: number) => (n < 10 ? "0" + n : n);
      const YYYY = expVal.getFullYear();
      const MM = pad(expVal.getMonth() + 1);
      const DD = pad(expVal.getDate());
      const hh = pad(expVal.getHours());
      const mm = pad(expVal.getMinutes());
      const ss = pad(expVal.getSeconds());
      expVal = `${YYYY}-${MM}-${DD} ${hh}:${mm}:${ss}`;
    } else if (typeof expVal === "bigint") {
      const num = Number(expVal);
      expVal = Number.isSafeInteger(num) ? num : expVal.toString();
    }
    const binOp: reltab.BinRelOp =
      opStr === "<>" || opStr === "NEQ"
        ? "NEQ"
        : opStr === "=" || opStr === "EQ"
          ? "EQ"
          : (op as reltab.BinRelOp);
    newRelExp = new reltab.BinRelExp(
      binOp,
      reltab.col(colId),
      reltab.constVal(expVal)
    );
  }

  if (!prevFE || !prevFE.opArgs || prevFE.opArgs.length === 0) {
    return new reltab.FilterExp("AND", [newRelExp]);
  } else if (prevFE.op === "AND") {
    return new reltab.FilterExp("AND", prevFE.opArgs.concat(newRelExp));
  } else {
    return new reltab.FilterExp("AND", [prevFE, newRelExp]);
  }
};

export const addFilterRule = (
  colId: string,
  val: any,
  stateRef: StateRef<AppState>
): reltab.FilterExp => {
  return addFilterRuleWithOp(colId, "EQ", val, stateRef);
};

export const addFilterRuleWithOp = (
  colId: string,
  op: reltab.RelOp,
  val: any,
  stateRef: StateRef<AppState>
): reltab.FilterExp => {
  const appState = mutableGet(stateRef);
  const prevFE = appState.viewState?.viewParams?.filterExp;
  const nextFE = appendFilterRuleWithOpToExp(prevFE, colId, op, val);
  if (nextFE !== prevFE) {
    setFilter(nextFE, stateRef);
  }
  return nextFE;
};

export const appendTimeBracketToExp = (
  prevFE: reltab.FilterExp | null | undefined,
  colId: string,
  startStr: string,
  endStr: string
): reltab.FilterExp => {
  const gteExp = new reltab.BinRelExp(
    "GE",
    reltab.col(colId),
    reltab.constVal(startStr)
  );
  const lteExp = new reltab.BinRelExp(
    "LE",
    reltab.col(colId),
    reltab.constVal(endStr)
  );
  const newRules = [gteExp, lteExp];

  if (!prevFE || !prevFE.opArgs || prevFE.opArgs.length === 0) {
    return new reltab.FilterExp("AND", newRules);
  } else if (prevFE.op === "AND") {
    return new reltab.FilterExp("AND", prevFE.opArgs.concat(newRules));
  } else {
    return new reltab.FilterExp("AND", [prevFE, ...newRules]);
  }
};

export const addTimeBracketFilter = (
  colId: string,
  startStr: string,
  endStr: string,
  stateRef: StateRef<AppState>
): reltab.FilterExp => {
  const appState = mutableGet(stateRef);
  const prevFE = appState.viewState?.viewParams?.filterExp;
  const nextFE = appendTimeBracketToExp(prevFE, colId, startStr, endStr);
  if (nextFE !== prevFE) {
    setFilter(nextFE, stateRef);
  }
  return nextFE;
};

export const setOmniSearch = (
  searchTerm: string,
  stateRef: StateRef<AppState>
) => {
  update(
    stateRef,
    vpUpdate(
      (viewParams) =>
        viewParams.set("omniSearch", searchTerm) as ViewParams
    )
  );
};

export const setHistogramBrushFilter = (
  colId: string,
  range: [number, number] | null,
  stateRef: StateRef<AppState>
) => {
  let baseFE: FilterExp;
  if (range !== null) {
    const appState = mutableGet(stateRef);
    const prevFE = appState.viewState.viewParams.filterExp;
    // ensure that prevFE is either null or a top-level "AND" operator:
    if (prevFE != null) {
      if (prevFE.op !== "AND") {
        log.info(
          "setHistogramBrushFilter: unexpected structure for current filter expression, ignoring brush filter"
        );
        return;
      }
      // drop any previous mentions of colId from the filter expression:
      const cleanOpArgs = prevFE.opArgs.filter((subExp: SubExp) => {
        if (subExp.expType === "BinRelExp") {
          const lhs = subExp.lhs;
          if (lhs.expType === "ColRef" && lhs.colName === colId) {
            return false;
          }
        }
        return true;
      });
      baseFE = new FilterExp("AND", cleanOpArgs);
    } else {
      baseFE = and();
    }
    const nextFE = baseFE
      .ge(col(colId), constVal(range[0]))
      .le(col(colId), constVal(range[1]));
    update(
      stateRef,
      vpUpdate(
        (viewParams) => viewParams.set("filterExp", nextFE) as ViewParams
      )
    );
  }
};

export const setHistogramBrushRange = (
  colId: string,
  range: [number, number] | null,
  stateRef: StateRef<AppState>
) => {
  if (range !== null) {
    update(
      stateRef,
      (st: AppState): AppState =>
        st.updateIn(["viewState", "queryView"], (qvu: unknown) => {
          const oldQueryView = qvu as QueryView;
          if (!oldQueryView || !oldQueryView.histoMap) {
            return qvu;
          }
          const oldHistData = oldQueryView.histoMap[colId];
          if (!oldHistData) {
            return qvu;
          }
          const newHistData: NumericColumnHistogramData = {
            ...oldHistData,
            brushMinVal: range[0],
            brushMaxVal: range[1],
          };
          const newHistoMap = {
            ...oldQueryView.histoMap,
            [colId]: newHistData,
          };
          const newQueryView = oldQueryView.set("histoMap", newHistoMap);
          return newQueryView;
        }) as AppState
    );
  }
};

export const setRegexDialogOpen = (
  open: boolean,
  stateRef: StateRef<AppState>,
  targetCol?: string
) => {
  update(
    stateRef,
    (st: AppState): AppState => {
      let next = st.set("regexDialogOpen", open) as AppState;
      if (open) {
        next = next.set("activity", "Parse") as AppState;
        if (targetCol !== undefined) {
          next = next.set("parseTargetCol", targetCol) as AppState;
        }
      } else {
        next = next.set("parseTargetCol", null) as AppState;
        if (st.activity === "Parse") {
          next = next.set("activity", "None") as AppState;
        }
      }
      return next;
    }
  );
};
// Toad v2.0.7: Parse alias for setRegexDialogOpen
export const setParseDialogOpen = setRegexDialogOpen;

export type ExtractionFormatType =
  | "raw"
  | "kv"
  | "json"
  | "json_array"
  | "csv"
  | "space"
  | "arr";

export interface ExtractionFieldMapping {
  sourceKeyOrIdx: string | number;
  outputColName: string;
  colType?: string;
  enabled: boolean;
  tokenIndex?: number;
}

export interface ColumnExtractionParams {
  mode: "simple" | "advanced" | "nested_json";
  targetCol: string;
  formatType?: ExtractionFormatType;
  hasHeader?: boolean;
  headerSep?: string;
  headerColName?: string;
  delimiter?: string;
  kvAssign?: string;
  quoteOpen?: string;
  quoteClose?: string;
  trim?: boolean;
  collapseDelimiters?: boolean;
  firstRowIsHeader?: boolean;
  firstRowHeaderPrefix?: string;
  regexPattern?: string;
  fieldMappings: ExtractionFieldMapping[];
  nestedFields?: DiscoveredLeafField[];
  useArrowSyntax?: boolean;
}

interface DerivedViewResponseDto {
  viewName: string;
  baseTable: string;
  sqlDdl: string;
  newColumns: string[];
  hasUnmatchedCol: boolean;
  schema: {
    dialect: string;
    columns: string[];
    columnMetadata: Record<string, { displayName: string; columnType: string }>;
  };
}

export const applyColumnExtraction = async (
  params: ColumnExtractionParams,
  stateRef: StateRef<AppState>
): Promise<void> => {
  const appState = mutableGet(stateRef);
  const viewState = appState.viewState;
  if (!viewState || !viewState.dbc) {
    return;
  }

  const { dbc, dsPath, baseSchema } = viewState;
  if (!baseSchema) {
    return;
  }

  const activeMappings = (params.fieldMappings || []).filter(
    (m) => m.enabled && m.outputColName && m.outputColName.trim().length > 0
  );
  const activeNested = (params.nestedFields || []).filter(
    (f) => f.enabled && (f.customColName || f.dotPath).trim().length > 0
  );

  if (params.mode === "nested_json") {
    if (activeNested.length === 0) {
      throw new Error("Please select at least one nested JSON field to extract!");
    }
  } else if (params.formatType !== "raw" && activeMappings.length === 0) {
    throw new Error("Please select at least one column to extract!");
  }

  // 1. Determine current table name (always ensure a materialized DuckDB view, never a bare filename)
  let currentTableName: string;
  const baseRep = (viewState.baseQuery as any)?._rep;
  const candidateTableName =
    baseRep && baseRep.operator === "table" && typeof baseRep.tableName === "string"
      ? baseRep.tableName
      : "";
  const isMaterializedView = /^(tbl_[0-9a-f]+|main_table)(_rx\d+)?$/i.test(candidateTableName);
  if (candidateTableName && isMaterializedView) {
    currentTableName = candidateTableName;
  } else if (dsPath) {
    currentTableName = await dbc.getTableName(dsPath);
  } else if (candidateTableName) {
    currentTableName = candidateTableName;
  } else {
    throw new Error("Cannot determine current table name for column extraction");
  }

  // 2. Build 1-shot pulex:create_derived_view request
  let modePayload: Record<string, unknown>;
  if (params.mode === "nested_json") {
    modePayload = {
      kind: "nestedJson",
      fields: activeNested.map((f) => ({
        pathSegments: f.pathSegments,
        jsonPathExpr: f.jsonPathExpr,
        outputColName: (f.customColName || f.dotPath).trim(),
        colType: f.inferredType || "VARCHAR",
        enabled: true,
      })),
      useArrowSyntax: !!params.useArrowSyntax,
    };
  } else if (params.mode === "advanced") {
    modePayload = {
      kind: "regexCapture",
      regexPattern: params.regexPattern || "",
      mappings: activeMappings.map((m) => ({
        sourceKeyOrIdx: m.sourceKeyOrIdx,
        outputColName: m.outputColName.trim(),
        colType: m.colType || "VARCHAR",
        enabled: true,
        tokenIndex: m.tokenIndex,
      })),
    };
  } else {
    const formatType = params.formatType || "raw";
    const isKvMode =
      formatType === "kv" ||
      (formatType === "raw" &&
        activeMappings.length > 0 &&
        !!params.kvAssign &&
        params.kvAssign.trim().length > 0);
    if (isKvMode) {
      modePayload = {
        kind: "keyValue",
        delimiter: params.delimiter || " ",
        kvAssign: params.kvAssign ? params.kvAssign.trim() : "=",
        quoteOpen: params.quoteOpen !== undefined ? params.quoteOpen : '"',
        quoteClose: params.quoteClose !== undefined ? params.quoteClose : '"',
        mappings: activeMappings.map((m) => ({
          sourceKeyOrIdx: m.sourceKeyOrIdx,
          outputColName: m.outputColName.trim(),
          colType: m.colType || "VARCHAR",
          enabled: true,
          tokenIndex: m.tokenIndex,
        })),
      };
    } else {
      modePayload = {
        kind: "delimiter",
        formatType,
        delimiter: params.delimiter,
        trim: params.trim,
        collapseDelimiters: params.collapseDelimiters,
        mappings: activeMappings.map((m) => ({
          sourceKeyOrIdx: m.sourceKeyOrIdx,
          outputColName: m.outputColName.trim(),
          colType: m.colType || "VARCHAR",
          enabled: true,
          tokenIndex: m.tokenIndex,
        })),
      };
    }
  }

  const reqPayload = {
    baseTable: currentTableName,
    targetColumn: params.targetCol,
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
    showRecordCount: appState.showRecordCount,
  };

  // 3. Execute atomic Rust derived view build + preflight + registration + SchemaDto in 1 IPC call
  const resp = await getHostBridge().invoke<DerivedViewResponseDto>(
    "pulex:create_derived_view",
    reqPayload
  );

  const newBaseQuery = reltab.tableQuery(resp.viewName);
  const newBaseSchema = reltab.Schema.fromJSON(resp.schema as any);
  const finalNewColNames = Array.isArray(resp.newColumns) ? resp.newColumns : [];

  // 4. Update displayColumns: preserve current order, append finalNewColNames at the end (clamped to MAX_VISIBLE_DISPLAY_COLS)
  const prevDisplayCols = viewState.viewParams.displayColumns.filter(
    (c) => !finalNewColNames.includes(c)
  );
  const nextDisplayCols = clampDisplayColumns(
    [...prevDisplayCols, ...finalNewColNames],
    true
  );

  const nextViewParams = viewState.viewParams.set(
    "displayColumns",
    nextDisplayCols
  );

  const nextViewState = viewState
    .set("baseQuery", newBaseQuery)
    .set("baseSchema", newBaseSchema)
    .set("viewParams", nextViewParams)
    .set("initialViewParams", nextViewParams)
    .set("dataView", null);

  await awaitableUpdate_(
    stateRef,
    (st: AppState): AppState => {
      let next = st.set("viewState", nextViewState) as AppState;
      if (st.activity !== "Parse") {
        next = next.set("regexDialogOpen", false) as AppState;
      }
      return next;
    }
  );

  try {
    const colCount = finalNewColNames.length;
    const message =
      colCount === 1
        ? `Extracted column "${finalNewColNames[0]}"`
        : colCount > 1
          ? `Extracted ${colCount} columns (${finalNewColNames.slice(0, 3).join(", ")}${colCount > 3 ? ", ..." : ""})`
          : `Applied extraction on "${params.targetCol}"`;
    getAppToaster()?.show({
      message,
      intent: Intent.SUCCESS,
      icon: "tick",
      timeout: 3500,
    });
  } catch {
    // Ignore toaster errors in headless environments
  }
};

/**
 * Generates lexicographically sortable column names (v2.0.13):
 * 1..999     -> str001 .. str999
 * 1000..1998 -> strA001 .. strA999
 * 1999..2997 -> strB001 .. strB999
 */
export function formatStrColName(idx: number): string {
  if (idx <= 0) idx = 1;
  if (idx <= 999) {
    return `str${String(idx).padStart(3, "0")}`;
  }
  const excess = idx - 1000;
  const blockIdx = Math.floor(excess / 999);
  const offset = (excess % 999) + 1;
  const letter = String.fromCharCode(65 + (blockIdx % 26)); // 'A' .. 'Z'
  const cycle = Math.floor(blockIdx / 26);
  const prefix = cycle > 0 ? `${letter}${cycle}` : letter;
  return `str${prefix}${String(offset).padStart(3, "0")}`;
}

/**
 * Parses existing column name to extract 1-based integer index,
 * supporting 3-digit new names (str001), alpha blocks (strA001), and legacy names (str1).
 */
export function parseStrColIndex(name: string): number | null {
  if (!name) return null;
  const trimmed = name.trim();

  // Pattern 1: Alpha-block (strA001 .. strZ999)
  const mAlpha = /^str([A-Z])(\d{3,})$/i.exec(trimmed);
  if (mAlpha) {
    const block = mAlpha[1].toUpperCase().charCodeAt(0) - 65;
    const offset = parseInt(mAlpha[2], 10);
    return 1000 + block * 999 + (offset - 1);
  }

  // Pattern 2: 3-digit new or legacy (str001, str1, str_1, str10)
  const mNum = /^str_?(\d+)$/i.exec(trimmed);
  if (mNum) {
    return parseInt(mNum[1], 10);
  }

  return null;
}

export const applyRegexExtraction = async (
  targetCol: string,
  regexPattern: string,
  numGroups: number,
  stateRef: StateRef<AppState>,
  customNames?: string[]
): Promise<void> => {
  const appState = mutableGet(stateRef);
  const viewState = appState.viewState;
  const baseSchema = viewState?.baseSchema;

  let maxStrIdx = 0;
  if (baseSchema) {
    for (const col of baseSchema.columns) {
      const idx = parseStrColIndex(col);
      if (idx !== null && idx > maxStrIdx) {
        maxStrIdx = idx;
      }
    }
  }
  const startIdx = maxStrIdx + 1;

  let captureGroupCount = 0;
  try {
    captureGroupCount =
      (new RegExp(regexPattern + "|").exec("")?.length || 1) - 1;
  } catch {
    captureGroupCount = 0;
  }
  const fieldMappings: ExtractionFieldMapping[] = [];

  if (numGroups === 1 && captureGroupCount === 0) {
    const colName = (customNames && customNames[0]) || formatStrColName(startIdx);
    fieldMappings.push({
      sourceKeyOrIdx: 0,
      outputColName: colName,
      enabled: true,
    });
  } else {
    for (let i = 0; i < numGroups; i++) {
      const colName = (customNames && customNames[i]) || formatStrColName(startIdx + i);
      fieldMappings.push({
        sourceKeyOrIdx: i + 1,
        outputColName: colName,
        enabled: true,
      });
    }
  }

  return applyColumnExtraction(
    {
      mode: "advanced",
      targetCol,
      regexPattern,
      fieldMappings,
    },
    stateRef
  );
};

export const setColumnDisplayName = (
  colId: string,
  newDisplayName: string,
  stateRef: StateRef<AppState>
): void => {
  const trimmed = newDisplayName.trim();
  if (!trimmed) return;

  update(stateRef, (appState: AppState): AppState => {
    const vs = appState.viewState;
    if (!vs || !vs.baseSchema) return appState;

    const nextBaseSchema = vs.baseSchema.withDisplayName(colId, trimmed);
    let nextVs = vs.set("baseSchema", nextBaseSchema) as ViewState;

    if (vs.dataView && vs.dataView.schema) {
      const nextDataSchema = vs.dataView.schema.withDisplayName(colId, trimmed);
      const nextDataView = vs.dataView.withSchema(nextDataSchema);
      nextVs = nextVs.set("dataView", nextDataView) as ViewState;
    }

    return appState.set("viewState", nextVs) as AppState;
  });
};

export { setDefaultPageSize, getDefaultPageSize };

