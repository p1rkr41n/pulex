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
import { Button } from "@blueprintjs/core";
import { KeyBadge } from "./KeyBadge";
import { PanelSplitter } from "./PanelSplitter";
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
  hideZonePill?: boolean;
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
    hideZonePill = false,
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

  const handleToggleMaximize = useCallback(() => {
    setFooterHeight((prev) => {
      const maxHeight = Math.max(300, window.innerHeight - 100);
      return prev >= 450 ? 200 : Math.min(550, maxHeight);
    });
  }, []);

  const maxDrawerHeight =
    typeof window !== "undefined" ? Math.max(300, window.innerHeight - 80) : 600;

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

  return (
    <div
      ref={footerRootRef}
      className={
        "footer pulex-filter-drawer " +
        expandClass +
        resizingClass +
        (focusZone === "filter" ? " is-zone-focused" : "")
      }
      style={expanded ? { height: `${footerHeight}px` } : { display: "none" }}
      data-pulex-zone="filter"
      data-zone="filter"
      onMouseDown={() => setFocusZone("filter")}
    >
      {expanded && (
        <PanelSplitter
          orientation="horizontal"
          value={footerHeight}
          min={140}
          max={maxDrawerHeight}
          defaultValue={200}
          inverted={true}
          className="footer-resizer-bar"
          ariaLabel="Resize filter drawer"
          onChange={setFooterHeight}
          onDragStateChange={setIsResizing}
        >
          <div className="footer-resizer-pill" aria-hidden="true" />
        </PanelSplitter>
      )}
      <div className="footer-top-row">
        <div className="footer-filter-block">
          <Button
            className="bp4-minimal filter-toggle-btn"
            icon={expanded ? "chevron-down" : "chevron-up"}
            aria-expanded={expanded}
            title="Toggle Filter drawer (/ or Ctrl+F)"
            onClick={(event: any) => handleFilterButtonClicked(event)}
          >
            <span>Filter</span>
            <KeyBadge keys="/" group="transform" scope="landmark" />
          </Button>
          {expanded && (
            <Button
              className="bp4-minimal filter-size-toggle-btn"
              icon={footerHeight >= 450 ? "minimize" : "maximize"}
              title={
                footerHeight >= 450
                  ? "Restore compact size (m)"
                  : "Maximize filter drawer (m)"
              }
              onClick={handleToggleMaximize}
            >
              <KeyBadge keys="m" group="transform" zone="filter" />
            </Button>
          )}
          <span className="filter-summary" title={filterStr || undefined}>
            {filterStr ? filterStr : "(no active filter)"}
          </span>
        </div>
        {(rightFooterSlot || (!hideZonePill && badgeMode !== "hidden")) && (
          <div className="footer-right-block">
            {rightFooterSlot}
            {!hideZonePill && badgeMode !== "hidden" && (
              <div
                className={`pulex-footer-zone-pill is-group-${getZoneColorGroup(
                  focusZone
                )}`}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <span className="pulex-footer-zone-badge">
                  [{ZONE_LABELS[focusZone]}]
                </span>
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
        )}
      </div>
      {editorComponent}
    </div>
  );
};

export const FilterDrawer = Footer;
