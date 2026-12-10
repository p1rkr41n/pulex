import * as React from "react";
import { default as ReactDefault, useEffect, useRef, useCallback } from "react";
import _ from "lodash";
import { ActivityBar } from "./ActivityBar";
import { PivotSidebar } from "./PivotSidebar";
import { SettingsMenu } from "./SettingsMenu";
import { getHostBridge } from "host-bridge";
import { DataSourceSidebar } from "./DataSourceSidebar";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import {
  FocusStyleManager,
  Button,
  Dialog,
  Classes,
  ProgressBar,
  FormGroup,
  InputGroup,
  HTMLSelect,
  Text,
  Collapse,
  Spinner,
  Icon,
  Intent,
} from "@blueprintjs/core";
import { getAppToaster } from "../appToaster";
export { getAppToaster } from "../appToaster";
import { AboutDialog } from "./AboutDialog";
import {
  closeAboutDialog,
  handleGlobalKeyDown,
  isAboutDialogOpen,
  subscribeAboutDialog,
} from "../appCommands";
import { GridPane, OpenURLFn } from "./GridPane";
import { EventDetailSidebar } from "./EventDetailSidebar";
import { DataRow } from "../PagedDataView";
import { Footer, FooterControl } from "./Footer";
import { ParseSidebar } from "./RegexDialog";
import { KeyHintOverlay } from "./KeyHintOverlay";
import { KeymapOverlay } from "./KeymapOverlay";
import {
  FocusZone,
  getFocusZone,
  getGridNavController,
  setFocusZone,
  subscribeFocusZone,
  triggerParseApply,
} from "../keyboardNav";
import { toggleActiveTheme } from "../toadTheme";
import * as actions from "../actions";
import {
  AppState,
  ExportFormat,
  ParquetExportOptions,
  defaultParquetExportOptions,
} from "../AppState";
import * as oneref from "oneref";
import { useState } from "react";
import { Activity } from "./defs";
import { mutableGet, StateRef } from "oneref";
import { DataSourcePath, FilterExp, ReltabConnection, resolvePath } from "reltab";
import { useDeepCompareEffect } from "use-deep-compare";
import { Timer } from "../Timer";
import { SimpleClipboard } from "./SimpleClipboard";
import { CellClickData } from "./CellClickData";
import { createDragDropManager } from "dnd-core";
import { SelectionChangeData } from "./SelectionChangeData";
/**
 * top level application pane
 */

export type NewWindowFn = (
  path: DataSourcePath,
  stateRef: StateRef<AppState>
) => void;

export interface AppPaneBaseProps {
  newWindow: NewWindowFn;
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

const handleExportBeginDialogClose = (stateRef: StateRef<AppState>) => {
  actions.setExportBeginDialogOpen(false, stateRef);
};

const handleExportProgressDialogClose = (stateRef: StateRef<AppState>) => {
  actions.setExportProgressDialogOpen(false, "", stateRef);
};

const handleViewConfirmDialogReplace = async (stateRef: StateRef<AppState>) => {
  const appState = mutableGet(stateRef);
  actions.setViewConfirmDialogOpen(false, null, stateRef);
  actions.replaceCurrentView(appState.viewConfirmSourcePath!, stateRef);
};

const handleViewConfirmDialogNewWindow = (
  newWindow: NewWindowFn,
  stateRef: StateRef<AppState>
) => {
  const appState = mutableGet(stateRef);
  actions.setViewConfirmDialogOpen(false, null, stateRef);
  newWindow(appState.viewConfirmSourcePath!, stateRef);
};

const handleViewConfirmDialogClose = (stateRef: StateRef<AppState>) => {
  actions.setViewConfirmDialogOpen(false, null, stateRef);
};

type ExportDialogProps = oneref.StateRefProps<AppState>;

const ExportProgressDialog: React.FunctionComponent<ExportDialogProps> = ({
  appState,
  stateRef,
}: ExportDialogProps) => {
  let filterCountStr = "";

  const { viewState, exportPercent } = appState;

  const isBusy = exportPercent < 1;
  const isComplete = !isBusy;
  const okButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (isComplete) {
      setTimeout(() => {
        okButtonRef.current?.focus();
      }, 0);
    }
  }, [isComplete, okButtonRef]);

  if (
    appState.initialized &&
    viewState !== null &&
    viewState.dataView !== null
  ) {
    const viewParams = viewState.viewParams;
    const queryView = appState.viewState.queryView;

    if (queryView) {
      const { filterRowCount } = queryView;
      filterCountStr = filterRowCount.toLocaleString(undefined, {
        useGrouping: true,
      });
    }
  }

  const exportWord = isBusy ? "Exporting" : "Exported";
  const exportEllipsis = isBusy ? "..." : "";
  const exportText = `${exportWord} ${filterCountStr} rows to ${appState.exportPathBaseName}${exportEllipsis}`;
  return (
    <Dialog
      title="Export File"
      onClose={() => handleExportProgressDialogClose(stateRef)}
      isOpen={appState.exportProgressDialogOpen}
    >
      <div className={Classes.DIALOG_BODY}>
        <Text className="bp4-text-large" ellipsize={true}>
          {exportText}
        </Text>
        <br />
        <ProgressBar stripes={isBusy} />
      </div>
      <div className={Classes.DIALOG_FOOTER}>
        <div className={Classes.DIALOG_FOOTER_ACTIONS}>
          <Button
            disabled={isBusy}
            autoFocus={true}
            elementRef={okButtonRef}
            onClick={() => handleExportProgressDialogClose(stateRef)}
          >
            OK
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

const IngestProgressDialog: React.FunctionComponent<ExportDialogProps> = () => {
  // In Toad v1.3.12.1: Modal dialog is eliminated completely.
  // Progress is displayed non-intrusively in-situ in the main center canvas
  // without any modal backdrop blocking interactions with other files!
  return null;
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
        <Button onClick={() => setIsExpanded(!isExpanded)}>
          Parquet Options...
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

  // I tried using the Blueprint Dialog autoFocus prop, but it didn't work
  // So let's try setting focus explicitly using an async handler:
  const pathButtonRef = useRef<HTMLButtonElement | null>(null);
  const exportButtonRef = useRef<HTMLButtonElement | null>(null);

  const { viewState, exportBeginDialogOpen, exportPath, exportFormat } =
    appState;
  const hasPath = exportPath != null && exportPath.length > 0;

  useEffect(() => {
    if (exportBeginDialogOpen) {
      // Delay the focus to allow the dialog to fully render
      setTimeout(() => {
        const focusButtonRef = hasPath ? exportButtonRef : pathButtonRef;
        focusButtonRef.current?.focus();
        console.log("focus effect: ", hasPath, focusButtonRef.current);
      }, 0);
    }
  }, [exportBeginDialogOpen, hasPath, exportButtonRef, pathButtonRef]);

  const [parquetExportOptions, setParquetExportOptions] = useState(
    defaultParquetExportOptions
  );

  if (
    appState.initialized &&
    viewState !== null &&
    viewState.dataView !== null
  ) {
    const viewParams = viewState.viewParams;
    const queryView = appState.viewState.queryView;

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
    <Dialog
      title="Export"
      onClose={() => handleExportBeginDialogClose(stateRef)}
      isOpen={appState.exportBeginDialogOpen}
    >
      <div className={Classes.DIALOG_BODY}>
        <p className="bp4-text-large">Export {filterCountStr} rows</p>
        <FormGroup label="File Format" labelFor="export-format-select">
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
        <FormGroup label="Export To File" labelFor="export-path">
          <InputGroup
            id="export-path"
            value={exportPath}
            onChange={(e) => actions.setExportPath(e.target.value, stateRef)}
            rightElement={
              <Button
                icon="folder-open"
                minimal
                elementRef={pathButtonRef}
                intent={hasPath ? undefined : "primary"}
                onClick={(e) => onBrowseExportPath?.(exportFormat)}
              />
            }
          />
        </FormGroup>
        {parquetOptionsSection}
      </div>
      <div className={Classes.DIALOG_FOOTER}>
        <div className={Classes.DIALOG_FOOTER_ACTIONS}>
          <Button
            disabled={!hasPath}
            intent={hasPath ? "primary" : undefined}
            elementRef={exportButtonRef}
            onClick={() => {
              actions.setExportBeginDialogOpen(false, stateRef);
              onExportFile?.(exportFormat, exportPath, parquetExportOptions);
            }}
          >
            Export
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

interface ViewConfirmDialogBaseProps {
  newWindow: NewWindowFn;
}

type ViewConfirmDialogProps = ViewConfirmDialogBaseProps &
  oneref.StateRefProps<AppState>;

const ViewConfirmDialog: React.FunctionComponent<ViewConfirmDialogProps> = ({
  newWindow,
  appState,
  stateRef,
}: ViewConfirmDialogProps) => {
  return (
    <Dialog
      title="Open Table"
      onClose={() => handleViewConfirmDialogClose(stateRef)}
      isOpen={appState.viewConfirmDialogOpen}
    >
      <div className={Classes.DIALOG_BODY}>
        <p className="bp4-text-large">
          You have unsaved changes to the current view. <br />
          Do you want to:
        </p>
      </div>
      <div className={Classes.DIALOG_FOOTER}>
        <div className={Classes.DIALOG_FOOTER_ACTIONS}>
          <Button onClick={() => handleViewConfirmDialogReplace(stateRef)}>
            Replace Current View
          </Button>
          <Button
            onClick={() =>
              handleViewConfirmDialogNewWindow(newWindow, stateRef)
            }
          >
            Open in New Window
          </Button>
          <Button
            intent="primary"
            onClick={() => handleViewConfirmDialogClose(stateRef)}
          >
            Cancel
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

async function setTitleFromDSPath(
  rtc: ReltabConnection,
  dsPath: DataSourcePath
) {
  const node = await resolvePath(rtc, dsPath);
  const title = `${node.displayName} - Pulex`;
  document.title = title;
  if (typeof window !== "undefined" && (window as any).__TAURI__) {
    import("@tauri-apps/api/webviewWindow")
      .then(({ getCurrentWebviewWindow }) => getCurrentWebviewWindow().setTitle(title))
      .catch(() => {});
  }
}

function timerShowModal(timer: Timer): boolean {
  return timer.running && timer.elapsed > 500;
}

const dndManager = createDragDropManager(HTML5Backend);

export const AppPane: React.FunctionComponent<AppPaneProps> = ({
  newWindow,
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
  const parseExpanded = activity === "Parse" || appState.regexDialogOpen;
  const settingsExpanded = activity === "Settings";
  let mainContents: JSX.Element | null = null;
  const showDataSources =
    rawShowDataSources === undefined ? true : rawShowDataSources;

  const { rtc, viewState } = appState;

  let dsPath = viewState?.dsPath;

  const [expandedEvent, setExpandedEvent] = useState<{
    rowData: DataRow;
    rowIndex: number;
    isLoadingFullRow?: boolean;
    fullRowError?: string | null;
  } | null>(null);
  const expandRequestIdRef = useRef(0);
  const fullRowCacheRef = useRef<Map<string, DataRow>>(new Map());
  const lastQueryErrorToastRef = useRef<{ msg: string; at: number }>({
    msg: "",
    at: 0,
  });

  const handleExpandEvent = useCallback(
    (rowData: DataRow, rowIndex: number, _forceOpen?: boolean) => {
      const MAX_FULL_ROW_CACHE_ENTRIES = 20;
      const reqId = ++expandRequestIdRef.current;
      const curVs = mutableGet(stateRef).viewState;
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
      const canFetchViaEvalQuery =
        !isPivoted &&
        curVs?.queryView?.fullRowQuery != null &&
        curVs?.dbc != null;

      const needsFullRow =
        rowIndex >= 0 &&
        curVs != null &&
        curVs.baseSchema != null &&
        hasMissingSchemaCols &&
        (canFetchViaTauriFullRow || canFetchViaEvalQuery);

      if (!needsFullRow) {
        setExpandedEvent({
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
      const cacheKey =
        rawRecordId != null
          ? `rec:${String(rawRecordId)}`
          : `idx:${globalRowIndex0Based}`;

      const cachedRow = fullRowCacheRef.current.get(cacheKey);
      if (cachedRow) {
        fullRowCacheRef.current.delete(cacheKey);
        fullRowCacheRef.current.set(cacheKey, cachedRow);
        setExpandedEvent({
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

      setExpandedEvent({
        rowData,
        rowIndex,
        isLoadingFullRow: true,
        fullRowError: null,
      });

      if (canFetchViaTauriFullRow) {
        bridge!
          .invoke<DataRow | null>("pulex:fetch_full_row", {
            viewRequest: curVs.queryView!.viewRequest,
            rowIndex: globalRowIndex0Based,
            recordId: rawRecordId,
          })
          .then((res) => {
            if (reqId !== expandRequestIdRef.current) return;
            if (res && typeof res === "object") {
              cacheFullRow(cacheKey, res);
              setExpandedEvent((prev) =>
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
              setExpandedEvent((prev) =>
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
            if (reqId !== expandRequestIdRef.current) return;
            const errMsg = err?.message || String(err);
            setExpandedEvent((prev) =>
              prev
                ? {
                    ...prev,
                    isLoadingFullRow: false,
                    fullRowError: errMsg,
                  }
                : null
            );
          });
        return;
      }

      curVs.dbc!
        .evalQuery(curVs.queryView!.fullRowQuery!, globalRowIndex0Based, 1)
        .then((res) => {
          if (reqId !== expandRequestIdRef.current) return;
          if (res?.rowData && res.rowData.length > 0) {
            cacheFullRow(cacheKey, res.rowData[0] as DataRow);
            setExpandedEvent((prev) =>
              prev
                ? {
                    ...prev,
                    rowData: { ...prev.rowData, ...res.rowData[0] },
                    isLoadingFullRow: false,
                    fullRowError: null,
                  }
                : null
            );
          } else {
            setExpandedEvent((prev) =>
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
          if (reqId !== expandRequestIdRef.current) return;
          const errMsg = err?.message || String(err);
          setExpandedEvent((prev) =>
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
    [stateRef]
  );

  const handleCloseDetail = useCallback(() => {
    expandRequestIdRef.current++;
    setExpandedEvent(null);
    if (getFocusZone() === "detail") {
      setFocusZone("grid");
    }
  }, []);

  const footerControlRef = useRef<FooterControl | null>(null);
  const [filterPanelOpen, setFilterPanelOpen] = useState<boolean>(false);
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

  const handleAddFilterFromDetail = useCallback(
    (cid: string, value: any, displayName: string) => {
      if (footerControlRef.current?.isExpanded()) {
        footerControlRef.current.addRuleFromDetail(cid, value);
      } else {
        const nextFE = actions.addFilterRule(cid, value, stateRef);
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

  useEffect(() => {
    if (typeof document !== "undefined") {
      FocusStyleManager.onlyShowFocusOnTabs();
    }
  }, []);

  useEffect(() => {
    setAboutDialogOpen(isAboutDialogOpen());
    return subscribeAboutDialog(setAboutDialogOpen);
  }, []);

  // Collapse event detail panel if data source path or page changes
  useEffect(() => {
    expandRequestIdRef.current++;
    setExpandedEvent(null);
  }, [dsPath, viewState?.currentPage]);

  // Clear full-row LRU cache when dataset, query, filter, omni-search, or sort changes
  useEffect(() => {
    fullRowCacheRef.current.clear();
  }, [
    dsPath,
    viewState?.baseQuery,
    viewState?.viewParams?.filterExp,
    viewState?.viewParams?.omniSearch,
    viewState?.viewParams?.sortKey,
  ]);

  // Global keyboard shortcuts router
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      handleGlobalKeyDown(e, stateRef, {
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
          const curVs = mutableGet(stateRef).viewState;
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
          const curVs = mutableGet(stateRef).viewState;
          if (!curVs?.queryView) return;
          const curPage = curVs.currentPage || 1;
          if (curPage > 1) {
            actions.setPage(curPage - 1, stateRef);
          }
        },
        nextPage: () => {
          const curVs = mutableGet(stateRef).viewState;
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
          const curVs = mutableGet(stateRef).viewState;
          if (!curVs?.queryView) return;
          const curPage = curVs.currentPage || 1;
          if (curPage > 1) {
            actions.setPage(1, stateRef);
          }
        },
        lastPage: () => {
          const curVs = mutableGet(stateRef).viewState;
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
              cur.exportProgressDialogOpen ||
              cur.viewConfirmDialogOpen
          );
        },
      });
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [stateRef]);

  // Trigger grid resize when detail panel toggles
  const isDetailExpanded = expandedEvent !== null;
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
      const now = Date.now();
      if (
        lastQueryErrorToastRef.current.msg === msg &&
        now - lastQueryErrorToastRef.current.at < 1500
      ) {
        return;
      }
      lastQueryErrorToastRef.current = { msg, at: now };
      try {
        const toaster = getAppToaster();
        if (toaster) {
          toaster.show({
            message: msg,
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
    if (rtc && dsPath) {
      setTitleFromDSPath(rtc, dsPath);
    }
  }, [dsPath]);

  let centerPane: JSX.Element | null = null;
  let pivotSidebar: JSX.Element | null = null;

  const activeLoading = appState.activeLoadingFile;
  const isFooterMounted =
    !(activeLoading && (activeLoading.isLoading || activeLoading.error)) &&
    Boolean(appState.initialized && viewState !== null && viewState.dataView !== null);

  useEffect(() => {
    if (!isFooterMounted) {
      setFilterPanelOpen(false);
      footerControlRef.current = null;
    }
  }, [isFooterMounted]);

  if (activeLoading && activeLoading.isLoading) {
    pivotSidebar = null;
    centerPane = (
      <div
        className={`center-app-pane center-loading-pane${focusZone === "grid" ? " is-zone-focused" : ""}`}
        data-pulex-zone="grid"
        onMouseDown={() => setFocusZone("grid")}
      >
        <div className="main-loading-card">
          <div className="main-loading-spinner-wrap">
            <Spinner size={48} intent="primary" />
          </div>
          <h3 className="main-loading-title">
            Loading {activeLoading.fileName}...
          </h3>
          <p className="main-loading-subtitle">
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
          <div className="main-loading-hint">
            You can click any other file in the sidebar to analyze it while this dataset continues processing in the background.
          </div>
        </div>
      </div>
    );
  } else if (activeLoading && activeLoading.error) {
    pivotSidebar = null;
    centerPane = (
      <div
        className={`center-app-pane center-error-pane${focusZone === "grid" ? " is-zone-focused" : ""}`}
        data-pulex-zone="grid"
        onMouseDown={() => setFocusZone("grid")}
      >
        <div className="main-error-card">
          <Icon icon="error" iconSize={40} intent="danger" />
          <h3 className="main-error-title">
            Error loading {activeLoading.fileName}
          </h3>
          <p className="main-error-desc">{activeLoading.error}</p>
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
    centerPane = (
      <div className="center-app-pane">
        <div className="grid-and-detail-container">
          <GridPane
            appState={appState}
            viewState={appState.viewState}
            stateRef={stateRef}
            clipboard={clipboard}
            openURL={openURL}
            embedded={embedded}
            onCellClick={onCellClick}
            onSelectionChange={onSelectionChange}
            onExpandEvent={handleExpandEvent}
            expandedRowIndex={expandedEvent ? expandedEvent.rowIndex : null}
          />
          {expandedEvent && (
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
            />
          )}
        </div>
        <Footer
          appState={appState}
          stateRef={stateRef}
          rightFooterSlot={rightFooterSlot}
          onFilter={onFilter}
          registerFooterControl={handleRegisterFooterControl}
          onExpandedChange={setFilterPanelOpen}
        />
      </div>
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
      centerPane = (
        <div
          className={`center-app-pane center-error-pane${focusZone === "grid" ? " is-zone-focused" : ""}`}
          data-pulex-zone="grid"
          onMouseDown={() => setFocusZone("grid")}
        >
          <div className="main-error-card">
            <Icon icon="error" iconSize={40} intent="danger" />
            <h3 className="main-error-title">Error opening {fileName}</h3>
            <p className="main-error-desc">{viewState.queryError}</p>
            <Button
              intent="primary"
              icon="refresh"
              text="Retry"
              onClick={() => actions.reopenCurrentView(stateRef)}
            />
          </div>
        </div>
      );
    } else {
      centerPane = (
        <div
          className={`center-app-pane center-loading-pane${focusZone === "grid" ? " is-zone-focused" : ""}`}
          data-pulex-zone="grid"
          onMouseDown={() => setFocusZone("grid")}
        >
          <div className="main-loading-card">
            <div className="main-loading-spinner-wrap">
              <Spinner size={48} intent="primary" />
            </div>
            <h3 className="main-loading-title">Opening {fileName}...</h3>
            <p className="main-loading-subtitle">
              Fetching dataset rows and calculating metrics...
            </p>
          </div>
        </div>
      );
    }
  } else {
    pivotSidebar = null;
    centerPane = (
      <div
        className={`center-app-pane center-empty-pane${focusZone === "grid" ? " is-zone-focused" : ""}`}
        data-pulex-zone="grid"
        onMouseDown={() => setFocusZone("grid")}
      >
        <div className="main-empty-card">
          <Icon icon="th" iconSize={48} color="#94a3b8" />
          <h3 className="main-empty-title">Ready for Analysis</h3>
          <p className="main-empty-desc">
            Select a file from the Data Sources panel on the left or drop files here to start analyzing.
          </p>
        </div>
      </div>
    );
  }
  const dataSourceSidebar = showDataSources ? (
    <DataSourceSidebar expanded={dataSourceExpanded} stateRef={stateRef} />
  ) : null;
  mainContents = (
    <div className="container-fluid full-height main-container toad-app-pane tad-app-pane">
      <DndProvider manager={dndManager}>
        <ActivityBar
          activity={activity}
          showDataSources={showDataSources}
          appState={appState}
          stateRef={stateRef}
          filterOpen={filterPanelOpen}
          onToggleFilter={() => footerControlRef.current?.toggleExpanded?.()}
        />
        {dataSourceSidebar}
        {pivotSidebar}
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
        {centerPane}
      </DndProvider>
      <ExportBeginDialog
        appState={appState}
        stateRef={stateRef}
        onBrowseExportPath={onBrowseExportPath}
        onExportFile={onExportFile}
      />
      <ExportProgressDialog appState={appState} stateRef={stateRef} />
      <ViewConfirmDialog
        newWindow={newWindow}
        appState={appState}
        stateRef={stateRef}
      />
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
