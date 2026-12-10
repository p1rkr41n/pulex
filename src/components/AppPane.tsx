import * as React from "react";
import { default as ReactDefault, useEffect, useMemo, useRef, useCallback } from "react";
import * as Immutable from "immutable";
import _ from "lodash";
import { ActivityBar } from "./ActivityBar";
import { PivotSidebar } from "./PivotSidebar";
import { SavedQuerySidebar } from "./SavedQuerySidebar";
import { SettingsMenu } from "./SettingsMenu";
import { TabBar } from "./TabBar";
import { getHostBridge } from "host-bridge";
import { DataSourceSidebar } from "./DataSourceSidebar";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import {
  FocusStyleManager,
  Button,
  Classes,
  ProgressBar,
  FormGroup,
  InputGroup,
  HTMLSelect,
  Collapse,
  Spinner,
  Icon,
  Intent,
} from "@blueprintjs/core";
import { getAppToaster } from "../appToaster";
export { getAppToaster } from "../appToaster";
import { AboutDialog } from "./AboutDialog";
import { QuickStartGuidePane } from "./QuickStartGuidePane";
import {
  addFilesToActiveProject,
  addFolderToActiveProject,
  closeAboutDialog,
  closeQuitConfirm,
  confirmQuitAnyway,
  getQuitConfirmState,
  getZoomFactor,
  handleGlobalKeyDown,
  ingestAndOpenPaths,
  isAboutDialogOpen,
  isCommandPaletteOpen,
  openSampleDataset,
  subscribeAboutDialog,
  subscribeQuitConfirm,
} from "../appCommands";
import { ProjectWorkspaceManager } from "../ProjectWorkspaceManager";
import { GridPane, OpenURLFn } from "./GridPane";
import { DataGridScrollController } from "./DataGrid";
import { EventDetailSidebar } from "./EventDetailSidebar";
import { DataRow } from "../PagedDataView";
import { FilterDrawer, FooterControl } from "./Footer";
import { BottomHintsBar } from "./BottomHintsBar";
import { BackgroundJobStack } from "./BackgroundJobStack";
import { CommandPalette } from "./CommandPalette";
import { TuiModalShell } from "./TuiModalShell";
import { ParseSidebar } from "./RegexDialog";
import { KeyHintOverlay } from "./KeyHintOverlay";
import { KeymapOverlay } from "./KeymapOverlay";
import {
  FocusZone,
  getFocusZone,
  getGridNavController,
  isHintOverlayOpen,
  isKeymapOverlayOpen,
  isModalDialogOpen,
  setFocusZone,
  subscribeFocusZone,
  triggerParseApply,
} from "../keyboardNav";
import { toggleActiveTheme } from "../toadTheme";
import { formatFilterSummary, hasRawSqlRule } from "../utils/filterSummary";
import { formatQueryError } from "../utils/formatQueryError";
import * as actions from "../actions";
import {
  AppState,
  ExportFormat,
  ParquetExportOptions,
  defaultParquetExportOptions,
} from "../AppState";
import {
  AppStateWithTabs,
  ExpandedEventState,
  TabEntry,
  TabUiState,
  isQuickStartTab,
  registerActiveGridCapturer,
} from "../tabManager";
import { getCanonicalPathFromDSPath, MultipleLoadingManager } from "../MultipleLoadingManager";
import { ViewState } from "../ViewState";
import * as oneref from "oneref";
import { useState } from "react";
import { Activity } from "./defs";
import { mutableGet, StateRef } from "oneref";
import {
  DataSourcePath,
  FilterExp,
  getDefaultDialect,
  ReltabConnection,
  resolvePath,
  safeJsonReplacer,
} from "reltab";
import { useDeepCompareEffect } from "use-deep-compare";
import { Timer } from "../Timer";
import { SimpleClipboard } from "./SimpleClipboard";
import { CellClickData } from "./CellClickData";
import { createDragDropManager } from "dnd-core";
import { SelectionChangeData } from "./SelectionChangeData";
/**
 * top level application pane
 */

export interface AppPaneBaseProps {
  openURL: OpenURLFn;
  showDataSources?: boolean;
  clipboard: SimpleClipboard;
  embedded: boolean;
  rightFooterSlot?: JSX.Element;
  onFilter?: (filterExp: FilterExp) => void;
  onBrowseExportPath?: (exportFormat: ExportFormat) => void;
  onExportFile?: (
    exportFormat: ExportFormat,
    exportPath: string,
    parquetExportOptions: ParquetExportOptions
  ) => void;
  onCellClick?: (cell: CellClickData) => void;
  onSelectionChange?: (data: SelectionChangeData) => void;
}

export type AppPaneProps = AppPaneBaseProps & oneref.StateRefProps<AppState>;

interface AppPaneTabActionsApi {
  updateTabUiState?: (
    tabId: string,
    patch: Partial<TabUiState>,
    stateRef: StateRef<AppState>
  ) => void;
  reopenCurrentView?: (
    stateRef: StateRef<AppState>,
    targetTabId?: string | null
  ) => Promise<void>;
}

const tabActions = actions as unknown as AppPaneTabActionsApi;

function getTabsFromAppState(st: AppState): Immutable.List<TabEntry> {
  const typed = st as unknown as AppStateWithTabs;
  if (Immutable.List.isList(typed.tabs)) {
    return typed.tabs as Immutable.List<TabEntry>;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  return Immutable.List.isList(raw)
    ? (raw as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
}

function getActiveTabIdFromAppState(st: AppState): string | null {
  const typed = st as unknown as AppStateWithTabs;
  if (typed.activeTabId !== undefined) {
    return typed.activeTabId;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.(
    "activeTabId"
  );
  return typeof raw === "string" ? raw : null;
}

function getActiveViewStateFromState(st: AppState): ViewState | null {
  const activeTabId = getActiveTabIdFromAppState(st);
  if (activeTabId) {
    const activeTab = getTabsFromAppState(st).find(
      (t) => t.tabId === activeTabId
    );
    if (activeTab) {
      return activeTab.viewState;
    }
  }
  return st.viewState;
}

function getCanonicalPathForView(
  dsPathVal: DataSourcePath | null | undefined
): string {
  if (!dsPathVal) return "__unknown__";
  return getCanonicalPathFromDSPath(dsPathVal) || JSON.stringify(dsPathVal);
}

function computeQuerySignature(vs: ViewState | null | undefined): string {
  if (!vs) return "";
  try {
    const baseQ = vs.baseQuery
      ? JSON.stringify(vs.baseQuery, safeJsonReplacer)
      : "";
    const fExp = vs.viewParams?.filterExp
      ? JSON.stringify(vs.viewParams.filterExp, safeJsonReplacer)
      : "";
    const omni = vs.viewParams?.omniSearch || "";
    const sort = vs.viewParams?.sortKey
      ? JSON.stringify(vs.viewParams.sortKey)
      : "";
    const vpivots = vs.viewParams?.vpivots
      ? JSON.stringify(vs.viewParams.vpivots)
      : "";
    const showRoot = vs.viewParams?.showRoot ? "1" : "0";
    return `${baseQ}|${fExp}|${omni}|${sort}|${vpivots}|${showRoot}`;
  } catch {
    return String(vs.baseQuery || "");
  }
}

const LAST_EXPORT_DIR_KEY = "pulex.lastExportDir";

function getLastExportDir(): string {
  try {
    return typeof localStorage !== "undefined"
      ? localStorage.getItem(LAST_EXPORT_DIR_KEY) || ""
      : "";
  } catch {
    return "";
  }
}

function saveLastExportDir(filePath: string): void {
  try {
    if (typeof localStorage === "undefined" || !filePath) return;
    const sepIdx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
    if (sepIdx > 0) {
      localStorage.setItem(LAST_EXPORT_DIR_KEY, filePath.slice(0, sepIdx + 1));
    }
  } catch {
    // ignore storage errors
  }
}

const handleExportBeginDialogClose = (stateRef: StateRef<AppState>) => {
  actions.setExportBeginDialogOpen(false, stateRef);
};

type ParquetOptionsSectionProps = {
  parquetExportOptions: ParquetExportOptions;
  onUpdateParquetOptions: (opts: ParquetExportOptions) => void;
};

export const ParquetOptionsSection: React.FunctionComponent<
  ParquetOptionsSectionProps
> = ({
  parquetExportOptions,
  onUpdateParquetOptions,
}: ParquetOptionsSectionProps) => {
    const { compression } = parquetExportOptions;
    const [isExpanded, setIsExpanded] = useState(false);

    return (
      <>
        <Button
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded(!isExpanded)}
        >
          Parquet options...
        </Button>
        <Collapse isOpen={isExpanded}>
          <div className={Classes.DIALOG_BODY}>
            <FormGroup
              inline={true}
              label="Compression"
              labelFor="parquet-compression-select"
            >
              <HTMLSelect
                id="parquet-compression-select"
                value={compression}
                onChange={(e) =>
                  onUpdateParquetOptions({ compression: e.target.value as any })
                }
                options={[
                  { label: "uncompressed", value: "uncompressed" },
                  { label: "snappy", value: "snappy" },
                  { label: "gzip", value: "gzip" },
                  { label: "zstd", value: "zstd" },
                ]}
              />
            </FormGroup>
          </div>
        </Collapse>
      </>
    );
  };
type ExportBeginDialogProps = oneref.StateRefProps<AppState> & {
  onBrowseExportPath?: (exportFormat: ExportFormat) => void;
  onExportFile?: (
    exportFormat: ExportFormat,
    exportPath: string,
    parquetExportOptions: ParquetExportOptions
  ) => void;
};

const ExportBeginDialog: React.FunctionComponent<ExportBeginDialogProps> = ({
  appState,
  stateRef,
  onBrowseExportPath,
  onExportFile,
}: ExportBeginDialogProps) => {
  let filterCountStr = "";

  const pathButtonRef = useRef<HTMLButtonElement | null>(null);
  const exportButtonRef = useRef<HTMLButtonElement | null>(null);
  const [exportStartError, setExportStartError] = useState<string | null>(null);

  const { viewState, exportBeginDialogOpen, exportPath, exportFormat } =
    appState;
  const hasPath = exportPath != null && exportPath.length > 0;

  useEffect(() => {
    if (exportBeginDialogOpen) {
      setExportStartError(null);
      if (!exportPath) {
        const tabs = getTabsFromAppState(appState);
        const activeId = getActiveTabIdFromAppState(appState);
        const activeTab = activeId
          ? tabs.find((t) => t.tabId === activeId) || null
          : null;
        const baseName = (
          activeTab?.title ||
          appState.exportPathBaseName ||
          "export"
        )
          .replace(/\.[^.]+$/, "")
          .replace(/[<>:"/\\|?*]+/g, "_");
        const dir = getLastExportDir();
        const ext = exportFormat || "csv";
        actions.setExportPath(`${dir}${baseName}_filtered.${ext}`, stateRef);
      }
      setTimeout(() => {
        const focusButtonRef = hasPath ? exportButtonRef : pathButtonRef;
        focusButtonRef.current?.focus();
      }, 0);
    }
  }, [
    exportBeginDialogOpen,
    hasPath,
    exportPath,
    exportFormat,
    appState,
    stateRef,
  ]);

  const [parquetExportOptions, setParquetExportOptions] = useState(
    defaultParquetExportOptions
  );

  if (
    appState.initialized &&
    viewState !== null &&
    viewState.dataView !== null
  ) {
    const queryView = viewState.queryView;

    if (queryView) {
      const { filterRowCount } = queryView;
      filterCountStr = filterRowCount.toLocaleString(undefined, {
        useGrouping: true,
      });
    }
  }
  const parquetOptionsSection =
    exportFormat === "parquet" ? (
      <ParquetOptionsSection
        parquetExportOptions={parquetExportOptions}
        onUpdateParquetOptions={setParquetExportOptions}
      />
    ) : null;

  return (
    <TuiModalShell
      title="Export data"
      onClose={() => handleExportBeginDialogClose(stateRef)}
      isOpen={appState.exportBeginDialogOpen}
      initialFocusRef={hasPath ? exportButtonRef : pathButtonRef}
    >
      <div className={Classes.DIALOG_BODY}>
        <p className="bp4-text-large">Export {filterCountStr} rows</p>
        {exportStartError && (
          <div className="pulex-inline-validation" role="alert">
            {exportStartError}
          </div>
        )}
        <FormGroup label="File format" labelFor="export-format-select">
          <HTMLSelect
            id="export-format-select"
            value={exportFormat}
            onChange={(e) =>
              actions.setExportFormat(e.target.value as ExportFormat, stateRef)
            }
            options={[
              { label: "Parquet", value: "parquet" },
              { label: "CSV", value: "csv" },
              { label: "JSON Lines (NDJSON)", value: "jsonl" },
            ]}
          />
        </FormGroup>
        <FormGroup label="Export to file" labelFor="export-path">
          <InputGroup
            id="export-path"
            value={exportPath}
            aria-invalid={!hasPath ? true : undefined}
            aria-describedby={!hasPath ? "pulex-export-path-validation" : undefined}
            onChange={(e) => actions.setExportPath(e.target.value, stateRef)}
            rightElement={
              <Button
                icon="folder-open"
                minimal
                aria-label="Browse export path"
                elementRef={pathButtonRef}
                intent={hasPath ? undefined : "primary"}
                onClick={() => onBrowseExportPath?.(exportFormat)}
              />
            }
          />
          {!hasPath && (
            <div
              id="pulex-export-path-validation"
              className="pulex-inline-validation"
              role="alert"
            >
              Enter or browse for a destination file path before exporting.
            </div>
          )}
        </FormGroup>
        {parquetOptionsSection}
      </div>
      <div className={Classes.DIALOG_FOOTER}>
        <div className={Classes.DIALOG_FOOTER_ACTIONS}>
          <Button
            minimal
            onClick={() => handleExportBeginDialogClose(stateRef)}
          >
            Cancel
          </Button>
          <Button
            aria-disabled={!hasPath}
            aria-describedby={!hasPath ? "pulex-export-path-validation" : undefined}
            intent={hasPath ? "primary" : undefined}
            elementRef={exportButtonRef}
            onClick={() => {
              if (!hasPath) {
                setExportStartError(
                  "Enter or browse for a destination file path before exporting."
                );
                pathButtonRef.current?.focus();
                return;
              }
              setExportStartError(null);
              saveLastExportDir(exportPath);
              try {
                const res = (
                  onExportFile
                    ? onExportFile(exportFormat, exportPath, parquetExportOptions)
                    : actions.startBackgroundExportJob(
                        {
                          exportFormat,
                          exportPath,
                          parquetExportOptions,
                        },
                        stateRef
                      )
                ) as unknown;
                if (res && typeof (res as Promise<unknown>).then === "function") {
                  (res as Promise<unknown>)
                    .then(() => {
                      actions.setExportBeginDialogOpen(false, stateRef);
                    })
                    .catch((err: any) => {
                      setExportStartError(
                        err?.message || "Failed to start background export."
                      );
                    });
                } else {
                  actions.setExportBeginDialogOpen(false, stateRef);
                }
              } catch (err: any) {
                setExportStartError(
                  err?.message || "Failed to start background export."
                );
              }
            }}
          >
            {filterCountStr ? `Export ${filterCountStr} rows` : "Export rows"}
          </Button>
        </div>
      </div>
    </TuiModalShell>
  );
};

function applyWindowTitle(title: string): void {
  if (typeof document !== "undefined") {
    document.title = title;
  }
  if (typeof window !== "undefined" && (window as any).__TAURI__) {
    import("@tauri-apps/api/webviewWindow")
      .then(({ getCurrentWebviewWindow }) =>
        getCurrentWebviewWindow().setTitle(title)
      )
      .catch(() => {});
  }
}

async function setTitleFromDSPath(
  rtc: ReltabConnection,
  dsPath: DataSourcePath
) {
  const node = await resolvePath(rtc, dsPath);
  const title = `${node.displayName} - Pulex`;
  applyWindowTitle(title);
}

function timerShowModal(timer: Timer): boolean {
  return timer.running && timer.elapsed > 500;
}

const dndManager = createDragDropManager(HTML5Backend);

export const AppPane: React.FunctionComponent<AppPaneProps> = ({
  appState,
  stateRef,
  clipboard,
  showDataSources: rawShowDataSources,
  openURL,
  embedded,
  rightFooterSlot,
  onFilter,
  onBrowseExportPath,
  onExportFile,
  onCellClick,
  onSelectionChange
}: AppPaneProps) => {
  const { activity, exportBeginDialogOpen } = appState;
  const dataSourceExpanded = activity === "DataSource";
  const pivotPropsExpanded = activity === "Pivot";
  const savedQueryExpanded = activity === "Query";
  const settingsExpanded = activity === "Settings";
  let mainContents: JSX.Element | null = null;
  const showDataSources =
    rawShowDataSources === undefined ? true : rawShowDataSources;

  const tabs = getTabsFromAppState(appState);
  const activeTabId = getActiveTabIdFromAppState(appState);
  const activeTab = activeTabId
    ? tabs.find((t) => t.tabId === activeTabId) ?? null
    : null;
  const parseExpanded =
    activity === "Parse" ||
    Boolean(
      activeTab ? activeTab.uiState.regexDialogOpen : appState.regexDialogOpen
    );

  const { rtc } = appState;
  const viewState = activeTab ? activeTab.viewState : appState.viewState;
  const dsPath = viewState?.dsPath;

  const gridScrollCtrlRef = useRef<DataGridScrollController | null>(null);
  const handleRegisterGridScrollController = useCallback(
    (ctrl: DataGridScrollController | null) => {
      gridScrollCtrlRef.current = ctrl;
    },
    []
  );

  const captureActiveTabGridState = useCallback(() => {
    const ctrl = gridScrollCtrlRef.current;
    if (!ctrl) return;
    const curState = mutableGet(stateRef);
    const curTabId = getActiveTabIdFromAppState(curState);
    if (!curTabId) return;
    const { scrollTop, scrollLeft } = ctrl.getViewportScroll();
    const { row, col } = ctrl.getActiveCell();
    if (typeof tabActions.updateTabUiState === "function") {
      tabActions.updateTabUiState(
        curTabId,
        {
          scrollTop,
          scrollLeft,
          activeRow: row,
          activeCol: col,
        },
        stateRef
      );
    }
  }, [stateRef]);

  useEffect(() => {
    return registerActiveGridCapturer(captureActiveTabGridState);
  }, [captureActiveTabGridState]);

  const lastRestoredTabIdRef = useRef<string | null>(null);
  const prevActiveTabIdRef = useRef<string | null>(activeTabId);
  if (prevActiveTabIdRef.current !== activeTabId) {
    prevActiveTabIdRef.current = activeTabId;
    lastRestoredTabIdRef.current = null;
  }

  useEffect(() => {
    if (
      !activeTab ||
      !activeTab.viewState?.dataView ||
      !gridScrollCtrlRef.current
    ) {
      return;
    }
    if (lastRestoredTabIdRef.current === activeTab.tabId) {
      return;
    }
    lastRestoredTabIdRef.current = activeTab.tabId;
    gridScrollCtrlRef.current.restoreViewportScroll(
      activeTab.uiState.scrollTop || 0,
      activeTab.uiState.scrollLeft || 0
    );
    if (
      activeTab.uiState.activeRow != null &&
      activeTab.uiState.activeCol != null
    ) {
      gridScrollCtrlRef.current.restoreActiveCell(
        activeTab.uiState.activeRow,
        activeTab.uiState.activeCol
      );
    }
  }, [
    activeTabId,
    activeTab?.viewState?.dataView,
    activeTab?.uiState?.scrollTop,
    activeTab?.uiState?.scrollLeft,
    activeTab?.uiState?.activeRow,
    activeTab?.uiState?.activeCol,
  ]);

  const [legacyExpandedEvent, setLegacyExpandedEvent] =
    useState<ExpandedEventState | null>(null);
  const expandedEvent: ExpandedEventState | null = activeTab
    ? activeTab.uiState.expandedEvent
    : legacyExpandedEvent;
  const expandRequestIdMapRef = useRef<Map<string, number>>(new Map());
  const fullRowCacheRef = useRef<Map<string, DataRow>>(new Map());
  const tabQuerySigMapRef = useRef<Map<string, string>>(new Map());
  const tabLastPathPageRef = useRef<
    Map<string, { dsKey: string; page: number }>
  >(new Map());
  const lastQueryErrorToastRef = useRef<{ msg: string; at: number }>({
    msg: "",
    at: 0,
  });
  const hasActiveInlineErrorSurfaceRef = useRef<boolean>(false);

  const bumpExpandRequestId = useCallback((tabId: string | null): number => {
    const key = tabId ?? "__legacy__";
    const next = (expandRequestIdMapRef.current.get(key) || 0) + 1;
    expandRequestIdMapRef.current.set(key, next);
    return next;
  }, []);

  const isCurrentExpandRequest = useCallback(
    (tabId: string | null, reqId: number): boolean => {
      const key = tabId ?? "__legacy__";
      return expandRequestIdMapRef.current.get(key) === reqId;
    },
    []
  );

  const updateExpandedEventForTab = useCallback(
    (
      targetTabId: string | null,
      nextOrUpdater:
        | ExpandedEventState
        | null
        | ((prev: ExpandedEventState | null) => ExpandedEventState | null)
    ) => {
      if (targetTabId == null) {
        setLegacyExpandedEvent(nextOrUpdater);
        return;
      }
      const curState = mutableGet(stateRef);
      const curTabs = getTabsFromAppState(curState);
      const curTab = curTabs.find((t) => t.tabId === targetTabId);
      if (!curTab) return;
      const nextVal =
        typeof nextOrUpdater === "function"
          ? nextOrUpdater(curTab.uiState.expandedEvent)
          : nextOrUpdater;
      if (typeof tabActions.updateTabUiState === "function") {
        tabActions.updateTabUiState(
          targetTabId,
          { expandedEvent: nextVal },
          stateRef
        );
      }
    },
    [stateRef]
  );

  const handleExpandEvent = useCallback(
    (rowData: DataRow, rowIndex: number, forceOpen?: boolean) => {
      const MAX_FULL_ROW_CACHE_ENTRIES = 20;
      const curState = mutableGet(stateRef);
      const requestTabId = getActiveTabIdFromAppState(curState);
      const requestTab = requestTabId
        ? getTabsFromAppState(curState).find(
            (t) => t.tabId === requestTabId
          ) ?? null
        : null;
      const curExpanded = requestTab
        ? requestTab.uiState.expandedEvent
        : expandedEventRef.current;
      if (forceOpen === false && curExpanded && curExpanded.rowIndex === rowIndex) {
        bumpExpandRequestId(requestTabId);
        updateExpandedEventForTab(requestTabId, null);
        if (getFocusZone() === "detail") {
          setFocusZone("grid");
        }
        return;
      }
      const curVs = requestTab ? requestTab.viewState : curState.viewState;
      const reqId = bumpExpandRequestId(requestTabId);

      const hasMissingSchemaCols = curVs?.baseSchema?.columns
        ? curVs.baseSchema.columns.some(
            (c) =>
              c !== "Rec" &&
              !Object.prototype.hasOwnProperty.call(rowData || {}, c)
          )
        : false;
      const isPivoted =
        (curVs?.viewParams?.vpivots?.length || 0) > 0 ||
        Boolean(curVs?.viewParams?.showRoot) ||
        curVs?.queryView?.fullRowQuery == null;

      let bridge: ReturnType<typeof getHostBridge> | null = null;
      try {
        bridge = getHostBridge();
      } catch {}
      const isTauriRuntime =
        bridge != null &&
        bridge.engineName === "tauri" &&
        typeof bridge.invoke === "function" &&
        ((typeof window !== "undefined" &&
          Boolean((window as any).__TAURI__?.core?.invoke)) ||
          typeof (globalThis as any).__tauriMockInvoke === "function");

      const canFetchViaTauriFullRow =
        !isPivoted &&
        isTauriRuntime &&
        curVs?.queryView?.viewRequest != null;

      const needsFullRow =
        rowIndex >= 0 &&
        curVs != null &&
        curVs.baseSchema != null &&
        hasMissingSchemaCols &&
        canFetchViaTauriFullRow;

      if (!needsFullRow) {
        updateExpandedEventForTab(requestTabId, {
          rowData,
          rowIndex,
          isLoadingFullRow: false,
          fullRowError: null,
        });
        return;
      }

      const globalRowIndex0Based =
        ((curVs.currentPage || 1) - 1) * (curVs.pageSize || 1000) + rowIndex;
      const rawRecordId =
        (rowData as any)?.__lp_record_id ??
        (rowData as any)?.record_id ??
        null;
      const rawPulexRowId =
        typeof (rowData as any)?.__pulex_row_id === "number" &&
        Number.isFinite((rowData as any).__pulex_row_id) &&
        (rowData as any).__pulex_row_id >= 1
          ? (rowData as any).__pulex_row_id
          : null;
      const canonPath = getCanonicalPathForView(curVs.dsPath);
      const querySig = computeQuerySignature(curVs);
      const tabKey = requestTabId ?? canonPath;
      const scopeKey = `${tabKey}::${querySig}`;
      const cacheKey =
        rawPulexRowId != null
          ? `${scopeKey}::rid:${rawPulexRowId}`
          : rawRecordId != null
          ? `${canonPath}::rec:${String(rawRecordId)}`
          : `${scopeKey}::idx:${globalRowIndex0Based}`;

      const cachedRow = fullRowCacheRef.current.get(cacheKey);
      if (cachedRow) {
        fullRowCacheRef.current.delete(cacheKey);
        fullRowCacheRef.current.set(cacheKey, cachedRow);
        updateExpandedEventForTab(requestTabId, {
          rowData: { ...rowData, ...cachedRow },
          rowIndex,
          isLoadingFullRow: false,
          fullRowError: null,
        });
        return;
      }

      const cacheFullRow = (key: string, fullRow: DataRow) => {
        const cache = fullRowCacheRef.current;
        if (cache.has(key)) {
          cache.delete(key);
        } else {
          while (cache.size >= MAX_FULL_ROW_CACHE_ENTRIES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey === undefined) break;
            cache.delete(oldestKey);
          }
        }
        cache.set(key, fullRow);
      };

      updateExpandedEventForTab(requestTabId, {
        rowData,
        rowIndex,
        isLoadingFullRow: true,
        fullRowError: null,
      });

      const fetchPayload: Record<string, any> = {
        viewRequest: curVs.queryView!.viewRequest,
        rowIndex: globalRowIndex0Based,
        recordId: rawRecordId,
      };
      if (rawPulexRowId != null) {
        fetchPayload.pulexRowId = rawPulexRowId;
      }

      bridge!
        .invoke<DataRow | null>("pulex:fetch_full_row", fetchPayload)
        .then((res) => {
          if (!isCurrentExpandRequest(requestTabId, reqId)) return;
          if (res && typeof res === "object") {
            const returnedRowId = (res as any).__pulex_row_id;
            if (
              rawPulexRowId != null &&
              returnedRowId != null &&
              Number(returnedRowId) !== rawPulexRowId
            ) {
              updateExpandedEventForTab(requestTabId, (prev) =>
                prev
                  ? {
                      ...prev,
                      isLoadingFullRow: false,
                      fullRowError:
                        "Row identity mismatch during full-row fetch; displaying visible columns only.",
                    }
                  : null
              );
              return;
            }
            cacheFullRow(cacheKey, res);
            updateExpandedEventForTab(requestTabId, (prev) =>
              prev
                ? {
                    ...prev,
                    rowData: { ...prev.rowData, ...res },
                    isLoadingFullRow: false,
                    fullRowError: null,
                  }
                : null
            );
          } else {
            updateExpandedEventForTab(requestTabId, (prev) =>
              prev
                ? {
                    ...prev,
                    isLoadingFullRow: false,
                  }
                : null
            );
          }
        })
        .catch((err) => {
          if (!isCurrentExpandRequest(requestTabId, reqId)) return;
          const errMsg = err?.message || String(err);
          updateExpandedEventForTab(requestTabId, (prev) =>
            prev
              ? {
                  ...prev,
                  isLoadingFullRow: false,
                  fullRowError: errMsg,
                }
              : null
          );
        });
    },
    [
      stateRef,
      bumpExpandRequestId,
      isCurrentExpandRequest,
      updateExpandedEventForTab,
    ]
  );

  const handleCloseDetail = useCallback(() => {
    const curTabId = getActiveTabIdFromAppState(mutableGet(stateRef));
    bumpExpandRequestId(curTabId);
    updateExpandedEventForTab(curTabId, null);
    if (getFocusZone() === "detail") {
      setFocusZone("grid");
    }
  }, [stateRef, bumpExpandRequestId, updateExpandedEventForTab]);

  const footerControlRef = useRef<FooterControl | null>(null);
  const [legacyFilterPanelOpen, setLegacyFilterPanelOpen] =
    useState<boolean>(false);
  const filterPanelOpen = activeTab
    ? Boolean(activeTab.uiState.filterOpen)
    : legacyFilterPanelOpen;
  const handleFooterExpandedChange = useCallback(
    (expanded: boolean) => {
      const curState = mutableGet(stateRef);
      const curTabId = getActiveTabIdFromAppState(curState);
      const curTabs = getTabsFromAppState(curState);
      if (curTabId && curTabs.some((t) => t.tabId === curTabId)) {
        if (typeof tabActions.updateTabUiState === "function") {
          tabActions.updateTabUiState(
            curTabId,
            { filterOpen: expanded },
            stateRef
          );
        }
      } else {
        setLegacyFilterPanelOpen(expanded);
      }
    },
    [stateRef]
  );
  const expandedEventRef = useRef(expandedEvent);
  expandedEventRef.current = expandedEvent;
  const handleExpandEventRef = useRef(handleExpandEvent);
  handleExpandEventRef.current = handleExpandEvent;
  const handleCloseDetailRef = useRef(handleCloseDetail);
  handleCloseDetailRef.current = handleCloseDetail;

  const [focusZone, setLocalFocusZone] = useState<FocusZone>(() => getFocusZone());
  useEffect(() => subscribeFocusZone(setLocalFocusZone), []);

  const handleRegisterFooterControl = useCallback((ctrl: FooterControl) => {
    footerControlRef.current = ctrl;
  }, []);

  const handleToggleFilterWorkspace = useCallback(() => {
    const curState = mutableGet(stateRef);
    const isQuerySidebarOpen = curState.activity === "Query";
    const isDrawerOpen = Boolean(footerControlRef.current?.isExpanded?.());

    if (isQuerySidebarOpen && isDrawerOpen) {
      void actions.setActivity("None", stateRef);
      footerControlRef.current?.setExpanded?.(false);
      setFocusZone("grid");
    } else if (isQuerySidebarOpen && !isDrawerOpen) {
      void actions.setActivity("None", stateRef);
      setFocusZone("grid");
    } else {
      void actions.setActivity("Query", stateRef);
      footerControlRef.current?.setExpanded?.(true);
      setFocusZone("filter");
    }
  }, [stateRef]);

  const activeFilterSql = useMemo(() => {
    const draft = activeTab?.uiState?.filterDraftSql;
    if (draft && draft.trim().length > 0) {
      return draft.trim();
    }
    const fe = viewState?.viewParams?.filterExp;
    if (!fe) return "";
    try {
      return (
        fe.toSqlWhere(getDefaultDialect(), viewState?.baseSchema)?.trim() || ""
      );
    } catch {
      return "";
    }
  }, [
    activeTab?.uiState?.filterDraftSql,
    viewState?.viewParams?.filterExp,
    viewState?.baseSchema,
  ]);

  const handleAddFilterFromDetail = useCallback(
    (
      cid: string,
      value: any,
      _displayName: string,
      op: "EQ" | "NEQ" = "EQ"
    ) => {
      if (footerControlRef.current?.isExpanded()) {
        footerControlRef.current.addRuleFromDetail(cid, value, op);
      } else {
        const nextFE = actions.addFilterRuleWithOp(cid, op, value, stateRef);
        onFilter?.(nextFE);
      }
    },
    [stateRef, onFilter]
  );

  const handleGridFilterIn = useCallback(
    (cid: string, value: any) => {
      if (footerControlRef.current?.addRuleFromGrid) {
        footerControlRef.current.addRuleFromGrid(cid, "EQ", value);
      } else {
        const nextFE = actions.addFilterRuleWithOp(cid, "EQ", value, stateRef);
        onFilter?.(nextFE);
      }
    },
    [stateRef, onFilter]
  );

  const handleGridFilterOut = useCallback(
    (cid: string, value: any) => {
      if (footerControlRef.current?.addRuleFromGrid) {
        footerControlRef.current.addRuleFromGrid(cid, "NEQ", value);
      } else {
        const nextFE = actions.addFilterRuleWithOp(cid, "NEQ", value, stateRef);
        onFilter?.(nextFE);
      }
    },
    [stateRef, onFilter]
  );

  const handleGridTimeBracket = useCallback(
    (cid: string, startStr: string, endStr: string) => {
      if (footerControlRef.current?.addTimeBracketFromGrid) {
        footerControlRef.current.addTimeBracketFromGrid(cid, startStr, endStr);
      } else {
        const nextFE = actions.addTimeBracketFilter(
          cid,
          startStr,
          endStr,
          stateRef
        );
        onFilter?.(nextFE);
      }
    },
    [stateRef, onFilter]
  );

  const [aboutDialogOpen, setAboutDialogOpen] = useState<boolean>(() =>
    isAboutDialogOpen()
  );
  const aboutDialogOpenRef = useRef(aboutDialogOpen);
  aboutDialogOpenRef.current = aboutDialogOpen;

  const [quitConfirmState, setQuitConfirmState] = useState(() =>
    getQuitConfirmState()
  );
  const quitConfirmOpenRef = useRef(quitConfirmState.isOpen);
  quitConfirmOpenRef.current = quitConfirmState.isOpen;
  const quitCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const [dismissedQueryError, setDismissedQueryError] = useState<string | null>(
    null
  );
  const [queryErrorDetailsOpen, setQueryErrorDetailsOpen] =
    useState<boolean>(false);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);
  const [activeProjectInfo, setActiveProjectInfo] = useState<{
    projectId: string;
    projectName: string;
  }>({ projectId: "", projectName: "Workspace" });

  useEffect(() => {
    setQuitConfirmState(getQuitConfirmState());
    return subscribeQuitConfirm(setQuitConfirmState);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onNativeDrag = (evt: Event) => {
      const active = Boolean((evt as CustomEvent<{ active?: boolean }>)?.detail?.active);
      if (!active) {
        dragDepthRef.current = 0;
      }
      setIsDragOver(active);
    };
    window.addEventListener("pulex:native-drag-state", onNativeDrag);
    return () => {
      window.removeEventListener("pulex:native-drag-state", onNativeDrag);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const mgr = ProjectWorkspaceManager.getInstance();
    const syncWorkspace = () => {
      mgr
        .getWorkspace()
        .then((ws) => {
          if (!alive || !ws) return;
          const active =
            ws.projects.find((p) => p.projectId === ws.activeProjectId) ||
            ws.projects[0];
          if (active) {
            setActiveProjectInfo({
              projectId: active.projectId,
              projectName: active.projectName || "Workspace",
            });
          }
        })
        .catch(() => {});
    };
    syncWorkspace();
    const unsub = mgr.subscribe(syncWorkspace);
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      FocusStyleManager.onlyShowFocusOnTabs();
    }
  }, []);

  useEffect(() => {
    setAboutDialogOpen(isAboutDialogOpen());
    return subscribeAboutDialog(setAboutDialogOpen);
  }, []);

  // Collapse event detail panel only when the same tab's dsPath or currentPage changes
  useEffect(() => {
    const tabKey = activeTabId ?? "__legacy__";
    const curDsKey = dsPath ? JSON.stringify(dsPath) : "";
    const curPage = viewState?.currentPage || 1;
    const prev = tabLastPathPageRef.current.get(tabKey);
    if (prev && (prev.dsKey !== curDsKey || prev.page !== curPage)) {
      bumpExpandRequestId(activeTabId);
      updateExpandedEventForTab(activeTabId, null);
    }
    tabLastPathPageRef.current.set(tabKey, { dsKey: curDsKey, page: curPage });
  }, [
    activeTabId,
    dsPath,
    viewState?.currentPage,
    bumpExpandRequestId,
    updateExpandedEventForTab,
  ]);

  // Evict full-row LRU entries and auto-close Event Detail when the query signature changes
  useEffect(() => {
    const canonPath = getCanonicalPathForView(dsPath);
    const tabKey = activeTabId ?? canonPath;
    const nextSig = computeQuerySignature(viewState);
    const prevSig = tabQuerySigMapRef.current.get(tabKey);
    if (prevSig !== undefined && prevSig !== nextSig) {
      const prevScopePrefix = `${tabKey}::${prevSig}::`;
      const recPrefix = `${canonPath}::rec:`;
      for (const key of Array.from(fullRowCacheRef.current.keys())) {
        if (key.startsWith(prevScopePrefix) || key.startsWith(recPrefix)) {
          fullRowCacheRef.current.delete(key);
        }
      }
      bumpExpandRequestId(activeTabId);
      updateExpandedEventForTab(activeTabId, null);
      if (getFocusZone() === "detail") {
        setFocusZone("grid");
      }
    }
    tabQuerySigMapRef.current.set(tabKey, nextSig);
  }, [
    activeTabId,
    dsPath,
    viewState?.baseQuery,
    viewState?.viewParams?.filterExp,
    viewState?.viewParams?.omniSearch,
    viewState?.viewParams?.sortKey,
    viewState?.viewParams?.vpivots,
    viewState?.viewParams?.showRoot,
    bumpExpandRequestId,
    updateExpandedEventForTab,
  ]);

  // Global keyboard shortcuts router
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const handled = handleGlobalKeyDown(e, stateRef, {
        toggleFilterPanel: () => footerControlRef.current?.toggleExpanded?.(),
        openFilterPanel: () => footerControlRef.current?.setExpanded?.(true),
        closeFilterPanel: () => footerControlRef.current?.setExpanded?.(false),
        isFilterOpen: () => Boolean(footerControlRef.current?.isExpanded?.()),
        focusFilterInput: () => footerControlRef.current?.focusFilter?.(),
        isDetailOpen: () => expandedEventRef.current !== null,
        toggleDetailForActiveRow: () => {
          if (expandedEventRef.current !== null) {
            handleCloseDetailRef.current();
            return;
          }
          const nav = getGridNavController();
          if (nav?.openActiveRowDetail()) {
            return;
          }
          const curVs = getActiveViewStateFromState(mutableGet(stateRef));
          const dv = curVs?.dataView;
          if (dv && typeof dv.getLength === "function" && dv.getLength() > 0) {
            const rawIdx = nav?.getActiveRowIndex?.();
            const rowIdx = rawIdx !== null && rawIdx !== undefined ? rawIdx : 0;
            const rowItem = typeof dv.getItem === "function" ? dv.getItem(rowIdx) : null;
            if (rowItem && rowItem._isLeaf !== false) {
              handleExpandEventRef.current(rowItem, rowIdx, true);
            }
          }
        },
        closeDetailPanel: () => handleCloseDetailRef.current(),
        prevPage: () => {
          const curVs = getActiveViewStateFromState(mutableGet(stateRef));
          if (!curVs?.queryView) return;
          const curPage = curVs.currentPage || 1;
          if (curPage > 1) {
            actions.setPage(curPage - 1, stateRef);
          }
        },
        nextPage: () => {
          const curVs = getActiveViewStateFromState(mutableGet(stateRef));
          if (!curVs?.queryView) return;
          const curPage = curVs.currentPage || 1;
          const pageSize = curVs.pageSize || 1000;
          const totalPages = Math.max(
            1,
            Math.ceil((curVs.queryView.rowCount || 0) / pageSize)
          );
          if (curPage < totalPages) {
            actions.setPage(curPage + 1, stateRef);
          }
        },
        firstPage: () => {
          const curVs = getActiveViewStateFromState(mutableGet(stateRef));
          if (!curVs?.queryView) return;
          const curPage = curVs.currentPage || 1;
          if (curPage > 1) {
            actions.setPage(1, stateRef);
          }
        },
        lastPage: () => {
          const curVs = getActiveViewStateFromState(mutableGet(stateRef));
          if (!curVs?.queryView) return;
          const curPage = curVs.currentPage || 1;
          const pageSize = curVs.pageSize || 1000;
          const totalPages = Math.max(
            1,
            Math.ceil((curVs.queryView.rowCount || 0) / pageSize)
          );
          if (curPage < totalPages) {
            actions.setPage(totalPages, stateRef);
          }
        },
        parseActiveColumn: (colId?: string | null) => {
          actions.setRegexDialogOpen(true, stateRef, colId || undefined);
          setFocusZone("parse");
        },
        openFilterRawSql: () => {
          footerControlRef.current?.openRawSql?.();
        },
        applyActiveFilter: () => footerControlRef.current?.applyFilter?.(),
        applyActiveParse: () => {
          triggerParseApply();
        },
        toggleTheme: () => {
          toggleActiveTheme();
        },
        isModalOpen: () => {
          const cur = mutableGet(stateRef);
          return Boolean(
            aboutDialogOpenRef.current ||
              cur.exportBeginDialogOpen ||
              cur.commandPaletteOpen ||
              isCommandPaletteOpen() ||
              quitConfirmOpenRef.current ||
              isModalDialogOpen()
          );
        },
      });
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [stateRef]);

  // Responsive drawer guard: bidirectional & zoom-aware (< 1024px effective width)
  const isDetailExpanded = expandedEvent !== null;
  const isLeftSidebarOpen = activity !== "None" || parseExpanded;
  const prevDetailExpandedRef = useRef<boolean>(isDetailExpanded);
  const prevLeftSidebarOpenRef = useRef<boolean>(isLeftSidebarOpen);

  useEffect(() => {
    const enforceNarrowDrawerBudget = () => {
      if (typeof window === "undefined") {
        return;
      }
      const effectiveWidth = window.innerWidth / (getZoomFactor() || 1);
      const cur = mutableGet(stateRef);
      const curLeftOpen = cur.activity !== "None" || parseExpanded || cur.regexDialogOpen;
      if (effectiveWidth < 1024 && isDetailExpanded && curLeftOpen) {
        const leftJustOpened =
          !prevLeftSidebarOpenRef.current && prevDetailExpandedRef.current;
        if (leftJustOpened) {
          handleCloseDetailRef.current();
        } else {
          if (cur.activity !== "None") {
            actions.setActivity("None", stateRef);
          }
          if (cur.regexDialogOpen || parseExpanded) {
            actions.setRegexDialogOpen(false, stateRef);
          }
        }
      }
      prevDetailExpandedRef.current = isDetailExpanded;
      prevLeftSidebarOpenRef.current = isLeftSidebarOpen;
    };
    enforceNarrowDrawerBudget();
    if (typeof window !== "undefined") {
      window.addEventListener("resize", enforceNarrowDrawerBudget);
      return () =>
        window.removeEventListener("resize", enforceNarrowDrawerBudget);
    }
  }, [isDetailExpanded, activity, parseExpanded, stateRef]);

  // Trigger grid resize when detail panel toggles
  useEffect(() => {
    const timer = setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
    }, 60);
    return () => clearTimeout(timer);
  }, [isDetailExpanded]);

  // Global query error toast listener (active even when Filter panel is closed)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleQueryError = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const msg =
        (detail && typeof detail.message === "string" && detail.message.trim()) ||
        "DuckDB query error";
      setDismissedQueryError(null);
      setQueryErrorDetailsOpen(false);
      // When the workspace view renders an inline error banner or full error card,
      // avoid popping a duplicate bottom-right BlueprintJS toast.
      if (hasActiveInlineErrorSurfaceRef.current) {
        return;
      }
      const formatted = formatQueryError(msg);
      const now = Date.now();
      if (
        lastQueryErrorToastRef.current.msg === formatted.summary &&
        now - lastQueryErrorToastRef.current.at < 1500
      ) {
        return;
      }
      lastQueryErrorToastRef.current = { msg: formatted.summary, at: now };
      try {
        const toaster = getAppToaster();
        if (toaster) {
          toaster.show({
            message: formatted.summary,
            intent: Intent.DANGER,
            icon: "error",
            timeout: 8000,
            action: {
              text: "Retry",
              onClick: () => {
                actions.reopenCurrentView(stateRef);
              },
            },
          });
        }
      } catch (toastErr) {
        console.error("[AppPane] Error displaying query error toast:", toastErr);
      }
    };
    window.addEventListener("toad-query-error", handleQueryError);
    return () => {
      window.removeEventListener("toad-query-error", handleQueryError);
    };
  }, [stateRef]);

  // Engine Auto-Recovery: BlueprintJS v4 non-blocking toast & view refresh
  useEffect(() => {
    let bridge: any = null;
    try {
      bridge = getHostBridge();
    } catch {}

    let lastRestoredAt = 0;
    const handleRestored = async () => {
      const now = Date.now();
      if (now - lastRestoredAt < 250) {
        return;
      }
      lastRestoredAt = now;
      try {
        const toaster = getAppToaster();
        if (toaster) {
          toaster.show({
            message: "Analytics engine automatically recovered",
            intent: Intent.SUCCESS,
            icon: "refresh",
            timeout: 4000,
          });
        }
      } catch (toastErr) {
        console.error("[AppPane] Error displaying engine restored toast:", toastErr);
      }

      try {
        await actions.reopenCurrentView(stateRef);
      } catch (err) {
        console.error("[AppPane] Failed to reconcile view after engine auto-recovery:", err);
      }
    };

    let cleanupBridge: (() => void) | undefined;
    if (bridge && typeof bridge.onEngineRestored === "function") {
      cleanupBridge = bridge.onEngineRestored(handleRestored);
    } else if (bridge && typeof bridge.onEvent === "function") {
      cleanupBridge = bridge.onEvent("engine:restored", handleRestored);
    }

    const windowListener = () => {
      handleRestored();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("engine:restored", windowListener);
    }

    return () => {
      cleanupBridge?.();
      if (typeof window !== "undefined") {
        window.removeEventListener("engine:restored", windowListener);
      }
    };
  }, [stateRef]);

  useDeepCompareEffect(() => {
    if (activeTab) {
      const title = activeTab.title ? `${activeTab.title} - Pulex` : "Pulex";
      applyWindowTitle(title);
      return;
    }
    if (tabs.size === 0 && activeTabId === null) {
      if (rtc && dsPath) {
        void setTitleFromDSPath(rtc, dsPath);
      } else if (appState.windowTitle === "Pulex") {
        applyWindowTitle("Pulex");
      }
    }
  }, [
    activeTab?.tabId,
    activeTab?.title,
    tabs.size,
    activeTabId,
    rtc,
    dsPath,
    appState.windowTitle,
  ]);

  let centerContent: JSX.Element | null = null;
  let pivotSidebar: JSX.Element | null = null;
  let filterDrawerNode: JSX.Element | null = null;

  const activeLoading = activeTab
    ? activeTab.loadingState
    : appState.activeLoadingFile;

  const isFooterMounted =
    !(activeLoading && (activeLoading.isLoading || activeLoading.error)) &&
    Boolean(appState.initialized && viewState !== null && viewState.dataView !== null);

  useEffect(() => {
    if (!isFooterMounted) {
      if (!activeTab) {
        setLegacyFilterPanelOpen(false);
      }
      footerControlRef.current = null;
    }
  }, [isFooterMounted, activeTab]);

  const activeQueryErrorSig = viewState?.queryError
    ? `${activeTabId || "legacy"}::${viewState.queryError}`
    : null;
  hasActiveInlineErrorSurfaceRef.current = Boolean(
    appState.initialized && viewState !== null
  );
  useEffect(() => {
    setDismissedQueryError((prev) =>
      prev && prev !== activeQueryErrorSig ? null : prev
    );
    setQueryErrorDetailsOpen(false);
  }, [activeQueryErrorSig]);

  if (isQuickStartTab(activeTab)) {
    pivotSidebar = null;
    filterDrawerNode = null;
    centerContent = (
      <QuickStartGuidePane
        stateRef={stateRef}
        tabId={activeTab!.tabId}
      />
    );
  } else if (activeLoading && activeLoading.isLoading) {
    pivotSidebar = null;
    centerContent = (
      <div className="center-loading-pane">
        <div className="main-loading-card">
          <div className="main-loading-spinner-wrap">
            <Spinner size={48} intent="primary" />
          </div>
          <h3 className="main-loading-title">
            Loading {activeLoading.fileName}...
          </h3>
          <p className="main-loading-subtitle pulex-prose-measure">
            {activeLoading.statusText ||
              "Processing and indexing data for instant analysis..."}
          </p>
          <div className="main-loading-progress-wrap">
            <ProgressBar
              value={Math.max(0.03, Math.min(1, (activeLoading.percent || 0) / 100))}
              intent="primary"
              stripes={true}
            />
            <div className="main-loading-progress-stats">
              <span>{Math.round(activeLoading.percent || 0)}% completed</span>
              {activeLoading.speedMBs !== undefined && activeLoading.speedMBs > 0 && (
                <span>Speed: {activeLoading.speedMBs.toFixed(1)} MB/s</span>
              )}
              {activeLoading.etaSec !== undefined && activeLoading.etaSec > 0 && (
                <span>ETA: {activeLoading.etaSec}s</span>
              )}
            </div>
          </div>
          <div className="main-loading-actions" style={{ marginTop: 12 }}>
            <Button
              small
              minimal
              intent="danger"
              icon="cross"
              text="Cancel ingest"
              onClick={() => {
                const rawPath =
                  ((activeLoading.dsPath?.sourceId as any)?.resourceId as string) ||
                  (getCanonicalPathForView(activeLoading.dsPath) !== "__unknown__"
                    ? getCanonicalPathForView(activeLoading.dsPath)
                    : "");
                try {
                  void MultipleLoadingManager.getInstance()
                    .cancelFile(rawPath || activeLoading.fileName)
                    .catch(() => {});
                } catch {
                  // ignore in headless tests
                }
                try {
                  const bridge: any = getHostBridge();
                  Promise.resolve(
                    bridge?.invoke?.("toad:ingest_cancel", {
                      filePath: rawPath || undefined,
                      fileName: activeLoading.fileName,
                      dsPath: activeLoading.dsPath,
                    })
                  ).catch(() => {});
                } catch {
                  // ignore in headless tests
                }
                try {
                  actions.setActiveLoadingFile(null, stateRef, appState.activeTabId);
                } catch {
                  // ignore in headless tests
                }
              }}
            />
          </div>
          <div className="main-loading-hint pulex-prose-measure">
            You can click any other file in the sidebar to analyze it while this dataset continues processing in the background.
          </div>
        </div>
      </div>
    );
  } else if (activeLoading && activeLoading.error) {
    pivotSidebar = null;
    const failedPath =
      getCanonicalPathForView(activeLoading.dsPath) !== "__unknown__"
        ? getCanonicalPathForView(activeLoading.dsPath)
        : activeLoading.fileName;
    centerContent = (
      <div className="center-error-pane">
        <div className="main-error-card">
          <Icon icon="error" iconSize={40} intent="danger" />
          <h3 className="main-error-title">
            Error loading {activeLoading.fileName}
          </h3>
          <p className="main-error-desc pulex-prose-measure">
            {activeLoading.error}
          </p>
          <div
            className="main-error-actions"
            style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}
          >
            <Button
              intent="primary"
              icon="refresh"
              text="Retry ingest"
              onClick={() => {
                if (failedPath && failedPath !== activeLoading.fileName) {
                  void ingestAndOpenPaths([failedPath], stateRef);
                } else {
                  void (tabActions.reopenCurrentView ?? actions.reopenCurrentView)(
                    stateRef,
                    activeTabId
                  );
                }
              }}
            />
            <Button
              minimal
              intent="danger"
              icon="trash"
              text="Remove from project"
              onClick={() => {
                if (activeProjectInfo.projectId && failedPath) {
                  void ProjectWorkspaceManager.getInstance().removeFileFromProject(
                    activeProjectInfo.projectId,
                    failedPath
                  );
                }
              }}
            />
          </div>
        </div>
      </div>
    );
  } else if (
    appState.initialized &&
    viewState !== null &&
    viewState.dataView !== null
  ) {
    pivotSidebar = (
      <PivotSidebar
        expanded={pivotPropsExpanded}
        schema={viewState.baseSchema}
        viewParams={viewState.viewParams}
        delayedCalcMode={viewState.delayedCalcMode}
        embedded={embedded}
        stateRef={stateRef}
      />
    );
    const filterSummary = formatFilterSummary(
      viewState.viewParams?.filterExp,
      viewState.baseSchema
    );
    const activeOmni = viewState.viewParams?.omniSearch
      ? String(viewState.viewParams.omniSearch).trim()
      : "";
    const isFilteredEmpty =
      viewState.queryView?.rowCount === 0 &&
      Boolean(filterSummary || activeOmni);
    const showStaleBanner = Boolean(
      viewState.queryError && dismissedQueryError !== activeQueryErrorSig
    );
    const formattedQueryErr = showStaleBanner
      ? formatQueryError(viewState.queryError)
      : null;

    centerContent = (
      <div className="center-workspace-body">
        {showStaleBanner && formattedQueryErr && (
          <div className="pulex-query-error-banner" role="alert">
            <div className="pulex-query-error-main">
              <span className="pulex-query-error-text">
                <Icon icon="error" size={14} className="pulex-query-error-icon" />
                <strong>Query error:</strong>{" "}
                <span>{formattedQueryErr.summary}</span>{" "}
                <span className="pulex-query-error-stale-note">
                  (showing previous results)
                </span>
              </span>
              <div className="pulex-query-error-actions">
                {formattedQueryErr.isExpandable && (
                  <Button
                    small
                    minimal
                    text={queryErrorDetailsOpen ? "Hide details" : "Details"}
                    onClick={() => setQueryErrorDetailsOpen((v) => !v)}
                  />
                )}
                <Button
                  small
                  minimal
                  text="Edit filter"
                  onClick={() => {
                    if (hasRawSqlRule(viewState.viewParams?.filterExp)) {
                      footerControlRef.current?.openRawSql?.();
                    } else {
                      footerControlRef.current?.setExpanded?.(true);
                    }
                  }}
                />
                <Button
                  small
                  className="pulex-error-retry-btn"
                  text="Retry query"
                  onClick={() =>
                    void (tabActions.reopenCurrentView ?? actions.reopenCurrentView)(
                      stateRef,
                      activeTabId
                    )
                  }
                />
                <Button
                  small
                  minimal
                  text="Dismiss"
                  onClick={() => setDismissedQueryError(activeQueryErrorSig)}
                />
              </div>
            </div>
            {queryErrorDetailsOpen && (
              <pre className="pulex-query-error-details">
                {formattedQueryErr.detail}
              </pre>
            )}
          </div>
        )}
        <div
          className="grid-and-detail-container"
          style={{ position: "relative" }}
        >
        <GridPane
          appState={appState}
          viewState={viewState}
          stateRef={stateRef}
          clipboard={clipboard}
          openURL={openURL}
          embedded={embedded}
          onCellClick={onCellClick}
          onSelectionChange={onSelectionChange}
          onExpandEvent={handleExpandEvent}
          expandedRowIndex={expandedEvent ? expandedEvent.rowIndex : null}
          registerScrollController={handleRegisterGridScrollController}
          activeTabId={activeTabId}
          initialScrollTop={activeTab?.uiState.scrollTop}
          initialScrollLeft={activeTab?.uiState.scrollLeft}
          initialActiveRow={activeTab?.uiState.activeRow}
          initialActiveCol={activeTab?.uiState.activeCol}
          onFilterIn={handleGridFilterIn}
          onFilterOut={handleGridFilterOut}
          onApplyTimeBracket={handleGridTimeBracket}
        />
        {isFilteredEmpty && (
          <div
            className="pulex-filtered-empty"
            role="status"
            aria-live="polite"
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 20,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "auto",
            }}
          >
            <div className="pulex-filtered-empty-card pulex-prose-measure">
              <h3>No matching rows</h3>
              <p>The current filter or omni-search returned 0 rows.</p>
              <div
                className="pulex-filtered-empty-chips"
                style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}
              >
                {activeOmni && (
                  <span className="pulex-omni-chip">
                    <span>Search: &ldquo;{activeOmni}&rdquo;</span>
                    <button
                      type="button"
                      className="pulex-omni-chip-clear"
                      aria-label="Clear omni-search"
                      onClick={() => actions.setOmniSearch("", stateRef)}
                    >
                      &times;
                    </button>
                  </span>
                )}
                {filterSummary && (
                  <span
                    className="pulex-filter-chip"
                    title={filterSummary.tooltip}
                  >
                    <span className="pulex-filter-chip-field">
                      Filter: {filterSummary.plainText}
                    </span>
                    <button
                      type="button"
                      className="pulex-filter-chip-clear"
                      aria-label="Clear active filter"
                      onClick={() => actions.setFilter(new FilterExp(), stateRef)}
                    >
                      &times;
                    </button>
                  </span>
                )}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <Button
                  intent="primary"
                  text="Clear all filters & search"
                  onClick={() => {
                    actions.setFilter(new FilterExp(), stateRef);
                    actions.setOmniSearch("", stateRef);
                  }}
                />
                <Button
                  minimal
                  text="Edit filter"
                  onClick={() => footerControlRef.current?.setExpanded?.(true)}
                />
              </div>
            </div>
          </div>
        )}
        {expandedEvent && (
          <aside
            className="pulex-zone-detail"
            aria-label="Event detail inspector"
          >
            <EventDetailSidebar
              schema={viewState.baseSchema}
              rowData={expandedEvent.rowData}
              rowIndex={expandedEvent.rowIndex}
              globalRowIndex={
                ((viewState.currentPage || 1) - 1) * (viewState.pageSize || 1000) +
                expandedEvent.rowIndex +
                1
              }
              isLoadingFullRow={expandedEvent.isLoadingFullRow}
              totalSchemaCols={viewState.baseSchema?.columns.length}
              fullRowError={expandedEvent.fullRowError}
              onClose={handleCloseDetail}
              clipboard={clipboard}
              onAddFilter={handleAddFilterFromDetail}
              onExcludeFilter={(cid, value, displayName) =>
                handleAddFilterFromDetail(cid, value, displayName, "NEQ")
              }
              stateRef={stateRef}
            />
          </aside>
        )}
        </div>
      </div>
    );
    filterDrawerNode = (
      <FilterDrawer
        key={activeTabId || "legacy"}
        appState={appState}
        stateRef={stateRef}
        rightFooterSlot={rightFooterSlot}
        onFilter={onFilter}
        registerFooterControl={handleRegisterFooterControl}
        onExpandedChange={handleFooterExpandedChange}
        hideZonePill={true}
      />
    );
  } else if (
    appState.initialized &&
    viewState !== null &&
    viewState.dataView === null
  ) {
    let fileName = "dataset";
    if (viewState.dsPath) {
      const seg = viewState.dsPath.path[viewState.dsPath.path.length - 1];
      if (seg && seg !== ".") {
        fileName = seg;
      } else if (typeof (viewState.dsPath.sourceId as any)?.resourceId === "string") {
        fileName =
          (viewState.dsPath.sourceId as any).resourceId.split(/[/\\]/).pop() ||
          "dataset";
      }
    }
    if (viewState.queryError) {
      const formattedCenterErr = formatQueryError(viewState.queryError);
      centerContent = (
        <div className="center-error-pane">
          <div className="main-error-card">
            <Icon icon="error" iconSize={40} intent="danger" />
            <h3 className="main-error-title">Error opening {fileName}</h3>
            <p
              className="main-error-desc pulex-prose-measure"
              title={formattedCenterErr.detail}
            >
              {formattedCenterErr.summary}
            </p>
            <Button
              intent="primary"
              icon="refresh"
              text="Retry"
              onClick={() =>
                (tabActions.reopenCurrentView ?? actions.reopenCurrentView)(
                  stateRef,
                  activeTabId
                )
              }
            />
          </div>
        </div>
      );
    } else {
      centerContent = (
        <div className="center-loading-pane">
          <div className="main-loading-card">
            <div className="main-loading-spinner-wrap">
              <Spinner size={48} intent="primary" />
            </div>
            <h3 className="main-loading-title">Opening {fileName}...</h3>
            <p className="main-loading-subtitle pulex-prose-measure">
              Fetching dataset rows and calculating metrics...
            </p>
          </div>
        </div>
      );
    }
  } else {
    pivotSidebar = null;
    centerContent = (
      <div className="center-empty-pane">
        <div className="main-empty-card pulex-prose-measure">
          <Icon icon="th" iconSize={44} className="main-empty-icon" />
          <h3 className="main-empty-title">Ready for analysis</h3>
          <p className="main-empty-desc">
            Select a file from Projects on the left, drop files onto this workspace, or add files below to begin.
          </p>
          <div className="pulex-empty-ctas">
            <Button
              className="pulex-empty-primary-cta"
              intent="primary"
              icon="document-open"
              text="Add files"
              title={`Add files to ${activeProjectInfo.projectName}`}
              onClick={() => void addFilesToActiveProject(stateRef)}
            />
            <Button
              minimal
              className="pulex-empty-secondary-cta"
              icon="folder-open"
              text="Add folder"
              title={`Add folder to ${activeProjectInfo.projectName}`}
              onClick={() => void addFolderToActiveProject(stateRef)}
            />
            <Button
              minimal
              className="pulex-empty-secondary-cta"
              icon="database"
              text="Open sample dataset"
              onClick={() => void openSampleDataset(stateRef)}
            />
          </div>
        </div>
      </div>
    );
  }

  const handleDragEnter = (e: React.DragEvent<HTMLElement>) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOver(true);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!isDragOver) setIsDragOver(true);
    }
  };

  const handleDragLeave = () => {
    if (dragDepthRef.current > 0) {
      dragDepthRef.current -= 1;
    }
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const paths: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i] as any;
      if (f && typeof f.path === "string" && f.path) {
        paths.push(f.path);
      }
    }
    if (paths.length > 0) {
      void ingestAndOpenPaths(paths, stateRef);
    }
  };

  const centerPane = (
    <main
      className={`center-app-pane${focusZone === "grid" ? " is-zone-focused" : ""}`}
      aria-label="Data workspace"
      data-pulex-zone="grid"
      style={{ position: "relative" }}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement | null;
        const nearestZone =
          target && typeof target.closest === "function"
            ? target.closest("[data-pulex-zone]")?.getAttribute("data-pulex-zone")
            : null;
        if (!nearestZone || nearestZone === "grid") {
          setFocusZone("grid");
        }
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {!embedded && (
        <TabBar
          appState={appState}
          stateRef={stateRef}
          onBeforeTabSwitch={captureActiveTabGridState}
        />
      )}
      {centerContent}
      {filterDrawerNode}
      <BottomHintsBar
        appState={appState}
        stateRef={stateRef}
        filterOpen={filterPanelOpen}
        onToggleFilter={() => footerControlRef.current?.toggleExpanded?.()}
        rightSlot={rightFooterSlot}
      />
      {isDragOver && (
        <div
          className="pulex-drag-overlay"
          role="status"
          aria-live="polite"
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 50,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <div className="pulex-drag-overlay-card">
            <Icon icon="import" iconSize={32} />
            <span>Drop log files or workspace to open</span>
          </div>
        </div>
      )}
    </main>
  );
  const dataSourceSidebar = showDataSources ? (
    <DataSourceSidebar expanded={dataSourceExpanded} stateRef={stateRef} />
  ) : null;
  const hasSidebarOpen = Boolean(
    (showDataSources && dataSourceExpanded) ||
      (pivotSidebar && pivotPropsExpanded) ||
      savedQueryExpanded ||
      parseExpanded ||
      settingsExpanded
  );
  mainContents = (
    <div className="container-fluid full-height main-container toad-app-pane tad-app-pane">
      <DndProvider manager={dndManager}>
        <aside className="pulex-zone-rail" aria-label="Primary navigation">
          <ActivityBar
            activity={activity}
            showDataSources={showDataSources}
            appState={appState}
            stateRef={stateRef}
            filterOpen={filterPanelOpen}
            onToggleFilter={handleToggleFilterWorkspace}
          />
        </aside>
        <aside
          className="pulex-zone-sidebar"
          aria-label="Workspace panels"
          style={hasSidebarOpen ? undefined : { display: "contents" }}
        >
          {dataSourceSidebar}
          {pivotSidebar}
          <SavedQuerySidebar
            expanded={savedQueryExpanded}
            schema={viewState?.baseSchema ?? null}
            filterOpen={filterPanelOpen}
            hasDataset={isFooterMounted}
            activeFilterSql={activeFilterSql}
            getCurrentFilterSql={() =>
              footerControlRef.current?.getCurrentFilterSql?.() || activeFilterSql
            }
            onInsertBlock={(preset, mode, joinOp) => {
              footerControlRef.current?.insertQueryBlock?.(preset, mode, joinOp);
            }}
            onEnsureFilterOpen={() => {
              if (!footerControlRef.current?.isExpanded?.()) {
                footerControlRef.current?.setExpanded?.(true);
              }
            }}
            onClose={() => {
              void actions.setActivity("None", stateRef);
              setFocusZone(filterPanelOpen ? "filter" : "grid");
            }}
          />
          <ParseSidebar
            appState={appState}
            stateRef={stateRef}
            expanded={parseExpanded}
          />
          <SettingsMenu
            expanded={settingsExpanded}
            activity={activity}
            appState={appState}
            stateRef={stateRef}
          />
        </aside>
        {centerPane}
      </DndProvider>
      <ExportBeginDialog
        appState={appState}
        stateRef={stateRef}
        onBrowseExportPath={onBrowseExportPath}
        onExportFile={onExportFile}
      />
      <BackgroundJobStack
        appState={appState}
        stateRef={stateRef}
        onRetryExport={(job) => {
          if (job.filePath && typeof onExportFile === "function") {
            onExportFile(job.format, job.filePath, defaultParquetExportOptions);
          } else if (job.filePath) {
            actions.startBackgroundExportJob(
              { exportFormat: job.format, exportPath: job.filePath },
              stateRef
            );
          } else {
            actions.setExportFormat(job.format, stateRef);
            actions.setExportBeginDialogOpen(true, stateRef);
          }
        }}
      />
      <CommandPalette
        appState={appState}
        stateRef={stateRef}
        onToggleFilter={() => footerControlRef.current?.toggleExpanded?.()}
      />
      <TuiModalShell
        isOpen={quitConfirmState.isOpen}
        onClose={() => closeQuitConfirm()}
        role="alertdialog"
        variant="confirm-danger"
        title="Unsaved workspace changes"
        descriptionId="pulex-quit-confirm-desc"
        cancelFocusRef={quitCancelBtnRef}
      >
        <div className={Classes.DIALOG_BODY}>
          <p id="pulex-quit-confirm-desc" className="pulex-prose-measure">
            {quitConfirmState.message ||
              `You have ${quitConfirmState.dirtyCount} unsaved tab${
                quitConfirmState.dirtyCount === 1 ? "" : "s"
              } with modified queries or filters. Quitting now will discard unsaved workspace changes.`}
          </p>
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button
              elementRef={quitCancelBtnRef}
              onClick={() => closeQuitConfirm()}
            >
              Cancel
            </Button>
            <Button
              intent="danger"
              onClick={() => void confirmQuitAnyway()}
            >
              Quit anyway
            </Button>
          </div>
        </div>
      </TuiModalShell>
      <AboutDialog isOpen={aboutDialogOpen} onClose={closeAboutDialog} />
      <KeyHintOverlay />
      <KeymapOverlay />
    </div>
  );
  return mainContents;
};

// Useful for checking for duplicate React versions
export const toadReact = ReactDefault;
export const tadReact = toadReact;
