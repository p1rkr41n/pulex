import * as React from "react";
import * as Immutable from "immutable";
import * as reltab from "reltab";
import * as actions from "../actions";
import { FilterEditor } from "./FilterEditor";
import { AppState } from "../AppState";
import { AppStateWithTabs, TabEntry, TabUiState } from "../tabManager";
import { mutableGet, StateRef } from "oneref";
import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { getDefaultDialect } from "reltab";
import { Button, Spinner, Tag, Intent } from "@blueprintjs/core";
import { ParseSplitIcon } from "./icons/ParseSplitIcon";
import { KeyBadge } from "./KeyBadge";
import {
  FocusZone,
  KeyBadgeMode,
  ZONE_CONTEXT_HINTS,
  ZONE_LABELS,
  getFocusZone,
  getKeyBadgeMode,
  getPendingChord,
  getZoneColorGroup,
  setFocusZone,
  subscribeFocusZone,
  subscribeKeyBadgeMode,
  subscribePendingChord,
  toggleHintOverlay,
  toggleKeymapOverlay,
} from "../keyboardNav";

export interface FooterControl {
  isExpanded: () => boolean;
  addRuleFromDetail: (colId: string, val: any) => void;
  toggleExpanded: () => void;
  setExpanded: (expanded: boolean) => void;
  applyFilter?: () => void;
  focusFilter?: () => void;
  openRawSql?: () => void;
}

export interface FooterProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  onFilter?: (filterExp: reltab.FilterExp) => void;
  rightFooterSlot?: JSX.Element;
  registerFooterControl?: (ctrl: FooterControl) => void;
  onExpandedChange?: (expanded: boolean) => void;
}

interface TabUiActionsApi {
  updateTabUiState?: (
    tabId: string,
    patch: Partial<TabUiState>,
    stateRef: StateRef<AppState>
  ) => void;
}

const tabActions = actions as unknown as TabUiActionsApi;

function readTabsFromState(st: AppState): Immutable.List<TabEntry> {
  const typed = st as unknown as AppStateWithTabs;
  if (Immutable.List.isList(typed.tabs)) {
    return typed.tabs as Immutable.List<TabEntry>;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  return Immutable.List.isList(raw)
    ? (raw as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
}

function readActiveTabIdFromState(st: AppState): string | null {
  const typed = st as unknown as AppStateWithTabs;
  if (typed.activeTabId !== undefined) {
    return typed.activeTabId;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.(
    "activeTabId"
  );
  return typeof raw === "string" ? raw : null;
}

export const Footer: React.FunctionComponent<FooterProps> = (
  props: FooterProps
) => {
  const {
    appState,
    stateRef,
    rightFooterSlot = undefined,
    onFilter,
    registerFooterControl,
    onExpandedChange,
  } = props;
  const tabs = readTabsFromState(appState);
  const activeTabId = readActiveTabIdFromState(appState);
  const activeTab = activeTabId
    ? tabs.find((t) => t.tabId === activeTabId) ?? null
    : null;

  const [legacyExpanded, setLegacyExpanded] = useState<boolean>(() =>
    Boolean(activeTab?.uiState?.filterOpen)
  );
  const expanded = activeTab
    ? Boolean(activeTab.uiState?.filterOpen)
    : legacyExpanded;
  const [dirty, setDirty] = useState(false);
  const [footerHeight, setFooterHeight] = useState<number>(200);
  const [isResizing, setIsResizing] = useState(false);
  const [liveUpdate, setLiveUpdate] = useState(false);
  const [rawSqlSignal, setRawSqlSignal] = useState<number>(0);
  const [focusZone, setLocalFocusZone] = useState<FocusZone>(() => getFocusZone());
  const [badgeMode, setBadgeMode] = useState<KeyBadgeMode>(() =>
    getKeyBadgeMode()
  );
  const [pendingChord, setPendingChord] = useState<string | null>(() =>
    getPendingChord()
  );

  useEffect(() => subscribeFocusZone(setLocalFocusZone), []);
  useEffect(() => {
    setBadgeMode(getKeyBadgeMode());
    return subscribeKeyBadgeMode(setBadgeMode);
  }, []);
  useEffect(() => subscribePendingChord(setPendingChord), []);
  useEffect(() => {
    if (!expanded) {
      setRawSqlSignal(0);
    }
  }, [expanded]);

  const viewState = activeTab ? activeTab.viewState : appState.viewState;
  const currentAppFE = viewState?.viewParams?.filterExp || new reltab.FilterExp();

  const [appliedFE, setAppliedFE] = useState<reltab.FilterExp>(currentAppFE);
  const [activeFE, setActiveFE] = useState<reltab.FilterExp>(currentAppFE);

  // Keep appliedFE and activeFE in sync with appState whenever currentAppFE changes
  useEffect(() => {
    setAppliedFE(currentAppFE);
    setActiveFE(currentAppFE);
    setDirty(false);
  }, [currentAppFE]);

  const dragStartY = useRef(0);
  const startHeight = useRef(200);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const footerRootRef = useRef<HTMLDivElement | null>(null);
  const activeFERef = useRef<reltab.FilterExp>(activeFE);
  activeFERef.current = activeFE;
  const expandedRef = useRef<boolean>(expanded);
  expandedRef.current = expanded;
  const currentAppFERef = useRef<reltab.FilterExp>(currentAppFE);
  currentAppFERef.current = currentAppFE;
  const onExpandedChangeRef = useRef(onExpandedChange);
  onExpandedChangeRef.current = onExpandedChange;
  const FILTER_DEBOUNCE_MS = 180;

  useEffect(() => {
    expandedRef.current = expanded;
    onExpandedChangeRef.current?.(expanded);
  }, [expanded]);

  const setExpandedState = useCallback(
    (next: boolean) => {
      expandedRef.current = next;
      const curState = mutableGet(stateRef);
      const curActiveTabId = readActiveTabIdFromState(curState);
      const curTabs = readTabsFromState(curState);
      const hasActiveTab = Boolean(
        curActiveTabId && curTabs.some((t) => t.tabId === curActiveTabId)
      );
      if (
        hasActiveTab &&
        curActiveTabId &&
        typeof tabActions.updateTabUiState === "function"
      ) {
        tabActions.updateTabUiState(
          curActiveTabId,
          { filterOpen: next },
          stateRef
        );
      } else {
        setLegacyExpanded(next);
      }
    },
    [stateRef]
  );

  const handleDraftSqlChange = useCallback(
    (sql: string) => {
      const curState = mutableGet(stateRef);
      const curActiveTabId = readActiveTabIdFromState(curState);
      if (
        curActiveTabId &&
        typeof tabActions.updateTabUiState === "function"
      ) {
        tabActions.updateTabUiState(
          curActiveTabId,
          { filterDraftSql: sql },
          stateRef
        );
      }
    },
    [stateRef]
  );

  const clearPendingDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearPendingDebounce();
    };
  }, [clearPendingDebounce]);

  const handleFilterButtonClicked = (event: any) => {
    event.preventDefault();
    const nextState = !expandedRef.current;
    if (nextState) {
      setAppliedFE(currentAppFERef.current);
      setActiveFE(currentAppFERef.current);
      setDirty(false);
    }
    setExpandedState(nextState);
    setFocusZone(nextState ? "filter" : "grid");
  };

  const handleFilterCancel = () => {
    clearPendingDebounce();
    const fe = appliedFE || new reltab.FilterExp();
    if (liveUpdate) {
      actions.setFilter(fe, stateRef);
      onFilter?.(fe);
    }
    setActiveFE(fe);
    setExpandedState(false);
    setDirty(false);
    setFocusZone("grid");
  };

  const handleFilterApply = (fe: reltab.FilterExp) => {
    clearPendingDebounce();
    actions.setFilter(fe, stateRef);
    setAppliedFE(fe);
    setActiveFE(fe);
    setDirty(false);
    onFilter?.(fe);
  };

  const handleFilterApplyRef = useRef(handleFilterApply);
  handleFilterApplyRef.current = handleFilterApply;

  const handleFilterDone = () => {
    setExpandedState(false);
    setDirty(false);
    setFocusZone("grid");
  };

  // Module 1 Query change (from visual tree or actions in FilterEditor)
  const handleQueryChange = (nextFE: reltab.FilterExp) => {
    setActiveFE(nextFE);
    setDirty(true);
    if (liveUpdate) {
      clearPendingDebounce();
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        actions.setFilter(nextFE, stateRef);
        setAppliedFE(nextFE);
        onFilter?.(nextFE);
      }, FILTER_DEBOUNCE_MS);
    }
  };

  // Module 2 Live Update toggle
  const handleToggleLiveUpdate = (checked: boolean) => {
    clearPendingDebounce();
    setLiveUpdate(checked);
    if (checked) {
      actions.setFilter(activeFE, stateRef);
      setAppliedFE(activeFE);
      onFilter?.(activeFE);
    }
  };

  // Add rule from Event Details when Filter is open
  const handleAddRuleFromDetail = useCallback(
    (colId: string, val: any) => {
      const current = activeFE || new reltab.FilterExp();
      const nextFE = actions.appendFilterRuleToExp(current, colId, val);
      setActiveFE(nextFE);
      setDirty(true);
      if (liveUpdate) {
        clearPendingDebounce();
        actions.setFilter(nextFE, stateRef);
        setAppliedFE(nextFE);
        onFilter?.(nextFE);
      }
    },
    [activeFE, liveUpdate, stateRef, onFilter, clearPendingDebounce]
  );

  useEffect(() => {
    if (registerFooterControl) {
      registerFooterControl({
        isExpanded: () => expandedRef.current,
        addRuleFromDetail: handleAddRuleFromDetail,
        toggleExpanded: () => {
          const nextState = !expandedRef.current;
          if (nextState) {
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
            setDirty(false);
          }
          setExpandedState(nextState);
          setFocusZone(nextState ? "filter" : "grid");
        },
        setExpanded: (val: boolean) => {
          if (val) {
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
            setDirty(false);
          }
          setExpandedState(val);
          setFocusZone(val ? "filter" : "grid");
        },
        applyFilter: () => {
          handleFilterApplyRef.current(activeFERef.current);
        },
        focusFilter: () => {
          if (!expandedRef.current) {
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
            setDirty(false);
            setExpandedState(true);
          }
          setFocusZone("filter");
          if (typeof setTimeout === "function") {
            setTimeout(() => {
              const root = footerRootRef.current;
              if (!root || typeof root.querySelector !== "function") return;
              const target =
                (root.querySelector(
                  ".filter-editor-scroll-pane select, .filter-editor-scroll-pane input, .filter-raw-sql-textarea"
                ) as HTMLElement | null) ||
                (root.querySelector(
                  ".filter-editor input:not([type=\"checkbox\"]), .filter-editor select, .filter-editor textarea"
                ) as HTMLElement | null) ||
                (root.querySelector(
                  ".filter-editor input, .filter-editor select, .filter-editor textarea"
                ) as HTMLElement | null);
              target?.focus?.();
            }, 0);
          }
        },
        openRawSql: () => {
          if (!expandedRef.current) {
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
            setDirty(false);
            setExpandedState(true);
          }
          setRawSqlSignal((prev) => prev + 1);
          setFocusZone("filter");
          if (typeof setTimeout === "function") {
            setTimeout(() => {
              const root = footerRootRef.current;
              const textarea = root?.querySelector?.(
                ".filter-raw-sql-textarea"
              ) as HTMLElement | null;
              textarea?.focus?.();
            }, 0);
          }
        },
      });
    }
  }, [handleAddRuleFromDetail, registerFooterControl, setExpandedState]);

  // Drag resizer handlers
  const handleResizerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
    dragStartY.current = e.clientY;
    startHeight.current = footerHeight;
  };

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const delta = dragStartY.current - e.clientY;
      const maxHeight = Math.max(300, window.innerHeight - 80);
      const nextHeight = Math.max(140, Math.min(maxHeight, startHeight.current + delta));
      setFooterHeight(nextHeight);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    window.addEventListener("blur", handleMouseUp);
    document.addEventListener("mouseleave", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.removeEventListener("blur", handleMouseUp);
      document.removeEventListener("mouseleave", handleMouseUp);
    };
  }, [isResizing]);

  const handleToggleMaximize = useCallback(() => {
    setFooterHeight((prev) => {
      const maxHeight = Math.max(300, window.innerHeight - 100);
      return prev >= 450 ? 200 : Math.min(550, maxHeight);
    });
  }, []);

  const filterStr = useMemo(() => {
    try {
      return activeFE.toSqlWhere(getDefaultDialect());
    } catch {
      return "";
    }
  }, [activeFE]);

  const expandClass = expanded ? "footer-expanded" : "footer-collapsed";
  const resizingClass = isResizing ? " is-resizing" : "";

  const editorComponent = expanded ? (
    <FilterEditor
      key={activeTabId || "default"}
      appState={appState}
      stateRef={stateRef}
      schema={viewState?.baseSchema}
      filterExp={activeFE}
      initialDraftSql={activeTab?.uiState?.filterDraftSql}
      onDraftSqlChange={handleDraftSqlChange}
      liveUpdate={liveUpdate}
      requestRawSqlSignal={rawSqlSignal}
      onToggleLiveUpdate={handleToggleLiveUpdate}
      onToggleMaximize={handleToggleMaximize}
      onQueryChange={handleQueryChange}
      onCancel={handleFilterCancel}
      onApply={handleFilterApply}
      onDone={handleFilterDone}
    />
  ) : null;

  const vs = viewState;
  const isParseOpen =
    appState.activity === "Parse" ||
    Boolean(activeTab ? activeTab.uiState?.regexDialogOpen : appState.regexDialogOpen);
  const currentPage = vs?.currentPage || 1;
  const pageSize = vs?.pageSize || 1000;
  const [inputPage, setInputPage] = useState<string>(String(currentPage));

  useEffect(() => {
    setInputPage(String(currentPage));
  }, [currentPage]);

  let pagerBlock = null;
  let rowCountBlock = null;
  let statusBlock = null;
  const queryView = vs?.queryView;
  if (queryView) {
    const numFmt = (num: number) =>
      num.toLocaleString(undefined, { useGrouping: true });

    const { rowCount, baseRowCount, filterRowCount } = queryView;
    const totalPages = Math.max(1, Math.ceil(rowCount / pageSize));

    const pageStartRow = rowCount === 0 ? 0 : (currentPage - 1) * pageSize + 1;
    const pageEndRow = Math.min(rowCount, currentPage * pageSize);

    const handlePageSubmit = (valStr: string) => {
      let p = parseInt(valStr, 10);
      if (isNaN(p) || p < 1) p = 1;
      if (p > totalPages) p = totalPages;
      setInputPage(String(p));
      actions.setPage(p, stateRef);
    };

    const handlePageSizeChange = (valStr: string) => {
      const p = parseInt(valStr, 10);
      if (!isNaN(p) && p > 0) {
        actions.setPageSize(p, stateRef);
      }
    };

    pagerBlock = (
      <div className="footer-pagination-block">
        <Button
          className="bp4-minimal pager-btn"
          icon="double-chevron-left"
          title="First Page (Page 1)"
          disabled={currentPage <= 1}
          onClick={() => actions.setPage(1, stateRef)}
        />
        <Button
          className="bp4-minimal pager-btn"
          icon="chevron-left"
          title="Previous Page ([)"
          disabled={currentPage <= 1}
          onClick={() => actions.setPage(Math.max(1, currentPage - 1), stateRef)}
        >
          <KeyBadge keys="[" group="data" scope="landmark" />
        </Button>
        <span className="pager-label">Page</span>
        <input
          type="number"
          className="bp4-input pager-input"
          min={1}
          max={totalPages}
          value={inputPage}
          onChange={(e) => setInputPage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              handlePageSubmit(inputPage);
            }
          }}
          onBlur={() => handlePageSubmit(inputPage)}
        />
        <span className="pager-label">of {numFmt(totalPages)}</span>
        <Button
          className="bp4-minimal pager-btn"
          icon="chevron-right"
          title="Next Page (])"
          disabled={currentPage >= totalPages}
          onClick={() => actions.setPage(Math.min(totalPages, currentPage + 1), stateRef)}
        >
          <KeyBadge keys="]" group="data" scope="landmark" />
        </Button>
        <Button
          className="bp4-minimal pager-btn"
          icon="double-chevron-right"
          title={`Last Page (Page ${totalPages})`}
          disabled={currentPage >= totalPages}
          onClick={() => actions.setPage(totalPages, stateRef)}
        />
      </div>
    );

    const rowCountStr = numFmt(rowCount);
    const rcParts = [];
    if (rowCount > 0) {
      rcParts.push(`Showing ${numFmt(pageStartRow)} - ${numFmt(pageEndRow)} of `);
    }
    rcParts.push(rowCountStr);
    if (rowCount !== baseRowCount) {
      rcParts.push(" (");
      if (filterRowCount !== baseRowCount && filterRowCount !== rowCount) {
        const filterCountStr = numFmt(filterRowCount);
        rcParts.push(filterCountStr);
        rcParts.push(" Filtered, ");
      }
      rcParts.push(numFmt(baseRowCount));
      rcParts.push(" Total)");
    }
    const rcStr = rcParts.join("");
    const standardPageSizes = [500, 1000, 2500, 5000, 10000];
    const isCustomPageSize = !standardPageSizes.includes(pageSize);

    rowCountBlock = (
      <div className="footer-block footer-row-count-block">
        <span className="footer-value">
          {rcStr} Row{rowCount === 1 ? "" : "s"}
        </span>
        <div className="footer-pagesize-wrapper" title="Number of rows loaded per page">
          <label className="footer-pagesize-label">Rows/page:</label>
          <select
            className="footer-pagesize-select"
            value={pageSize}
            onChange={(e) => handlePageSizeChange(e.target.value)}
          >
            <option value={500}>500</option>
            <option value={1000}>1,000</option>
            <option value={2500}>2,500</option>
            <option value={5000}>5,000</option>
            <option value={10000}>10,000</option>
            {isCustomPageSize && (
              <option value={pageSize}>{numFmt(pageSize)} (Custom)</option>
            )}
          </select>
        </div>
      </div>
    );
  } else {
    if (vs?.queryError) {
      statusBlock = (
        <div
          className="footer-block footer-error-block"
          style={{ display: "flex", alignItems: "center", gap: 6, maxWidth: 420 }}
        >
          <Tag
            intent={Intent.DANGER}
            icon="error"
            minimal
            title={vs.queryError}
            style={{ maxWidth: 320 }}
          >
            <span
              style={{
                display: "inline-block",
                maxWidth: 280,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                verticalAlign: "bottom",
              }}
            >
              {vs.queryError}
            </span>
          </Tag>
          <Button
            small
            minimal
            intent={Intent.PRIMARY}
            icon="refresh"
            text="Retry"
            onClick={() => actions.reopenCurrentView(stateRef)}
          />
        </div>
      );
    } else {
      const totalRows = vs?.dataView?.totalRowCount;
      statusBlock = (
        <div
          className="footer-block footer-loading-block"
          style={{ display: "flex", alignItems: "center", gap: 6 }}
        >
          <Spinner size={12} />
          <span className="pager-label">Loading page...</span>
          {typeof totalRows === "number" && (
            <span className="footer-value">
              ({totalRows.toLocaleString(undefined, { useGrouping: true })} row
              {totalRows === 1 ? "" : "s"})
            </span>
          )}
        </div>
      );
    }
  }

  return (
    <div
      ref={footerRootRef}
      className={
        "footer " +
        expandClass +
        resizingClass +
        (focusZone === "filter" ? " is-zone-focused" : "")
      }
      style={expanded ? { height: `${footerHeight}px` } : undefined}
      data-pulex-zone="filter"
      onMouseDown={() => setFocusZone("filter")}
    >
      {expanded && (
        <div
          className="footer-resizer-bar"
          onMouseDown={handleResizerMouseDown}
          onDoubleClick={handleToggleMaximize}
          title="Drag up/down to resize filter panel (Double-click to toggle maximize)"
        >
          <div className="footer-resizer-pill" />
        </div>
      )}
      <div className="footer-top-row">
        <div className="footer-filter-block">
          <Button
            className="bp4-minimal filter-toggle-btn"
            icon={expanded ? "chevron-down" : "chevron-up"}
            title="Toggle Filter panel (/ or Ctrl+F)"
            onClick={(event: any) => handleFilterButtonClicked(event)}
          >
            <span>Filter</span>
            <KeyBadge keys="/" group="transform" scope="landmark" />
          </Button>
          <Button
            className="bp4-minimal parse-toggle-btn regex-toggle-btn"
            icon={<ParseSplitIcon size={14} />}
            active={isParseOpen}
            title="Parse & Extract structured columns from semi-structured text (3)"
            onClick={() => actions.setParseDialogOpen(!isParseOpen, stateRef)}
          >
            <span>Parse</span>
            <KeyBadge keys="3" group="transform" scope="landmark" />
          </Button>
          {expanded && (
            <Button
              className="bp4-minimal filter-size-toggle-btn"
              icon={footerHeight >= 450 ? "minimize" : "maximize"}
              title={
                footerHeight >= 450
                  ? "Restore compact size (m)"
                  : "Maximize filter panel (m)"
              }
              onClick={handleToggleMaximize}
            >
              <KeyBadge keys="m" group="transform" zone="filter" />
            </Button>
          )}
          <span className="filter-summary" title={filterStr || undefined}>
            {filterStr ? filterStr : " (no active filter)"}
          </span>
        </div>
        <div className="footer-right-block">
          {pagerBlock}
          {rowCountBlock}
          {statusBlock}
          {rightFooterSlot}
          {badgeMode !== "hidden" && (
            <div
              className={`pulex-footer-zone-pill is-group-${getZoneColorGroup(focusZone)}`}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <span className="pulex-footer-zone-badge">[{ZONE_LABELS[focusZone]}]</span>
              {pendingChord ? (
                <span
                  className="pulex-footer-chord-badge"
                  title={`Pending chord: ${pendingChord}...`}
                >
                  {pendingChord}…
                </span>
              ) : (
                <span
                  className="pulex-footer-zone-hint"
                  title={ZONE_CONTEXT_HINTS[focusZone]}
                >
                  {ZONE_CONTEXT_HINTS[focusZone]}
                </span>
              )}
              <button
                type="button"
                className="pulex-footer-hint-trigger"
                title="Spatial key hints (f / Alt+F)"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleHintOverlay();
                }}
              >
                f hints
              </button>
              <button
                type="button"
                className="pulex-footer-hint-trigger"
                title="Keyboard shortcuts (? / Alt+?)"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleKeymapOverlay();
                }}
              >
                ? keys
              </button>
            </div>
          )}
        </div>
      </div>
      {editorComponent}
    </div>
  );
};
