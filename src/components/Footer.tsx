import * as React from "react";
import * as Immutable from "immutable";
import * as reltab from "reltab";
import * as actions from "../actions";
import { FilterEditor, FilterEditorApi } from "./FilterEditor";
import { FilterPreset } from "../utils/filterPresets";
import { AppState } from "../AppState";
import { AppStateWithTabs, TabEntry, TabUiState } from "../tabManager";
import { mutableGet, StateRef } from "oneref";
import { useState, useRef, useEffect, useCallback } from "react";
import { PanelSplitter } from "./PanelSplitter";
import {
  FocusZone,
  getFocusZone,
  setFocusZone,
  subscribeFocusZone,
} from "../keyboardNav";

const EMPTY_FILTER_EXP = new reltab.FilterExp();

export interface FooterControl {
  isExpanded: () => boolean;
  addRuleFromDetail: (colId: string, val: any, op?: reltab.RelOp) => void;
  addRuleFromGrid?: (
    colId: string,
    op: reltab.RelOp,
    val: any
  ) => reltab.FilterExp;
  addTimeBracketFromGrid?: (
    colId: string,
    startStr: string,
    endStr: string
  ) => reltab.FilterExp;
  toggleExpanded: () => void;
  setExpanded: (expanded: boolean) => void;
  applyFilter?: () => void;
  focusFilter?: () => void;
  openRawSql?: () => void;
  insertQueryBlock?: (
    preset: FilterPreset,
    mode?: "append" | "replace",
    joinOp?: "AND" | "OR"
  ) => void;
  getCurrentFilterSql?: () => string;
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
  const [footerHeight, setFooterHeight] = useState<number>(200);
  const [isResizing, setIsResizing] = useState(false);
  const [liveUpdate, setLiveUpdate] = useState(false);
  const [rawSqlSignal, setRawSqlSignal] = useState<number>(0);
  const [focusZone, setLocalFocusZone] = useState<FocusZone>(() => getFocusZone());

  useEffect(() => subscribeFocusZone(setLocalFocusZone), []);
  useEffect(() => {
    if (!expanded) {
      setRawSqlSignal(0);
    }
  }, [expanded]);

  const viewState = activeTab ? activeTab.viewState : appState.viewState;
  const currentAppFE = viewState?.viewParams?.filterExp || EMPTY_FILTER_EXP;

  const [appliedFE, setAppliedFE] = useState<reltab.FilterExp>(currentAppFE);
  const [activeFE, setActiveFE] = useState<reltab.FilterExp>(currentAppFE);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const footerRootRef = useRef<HTMLDivElement | null>(null);
  const editorApiRef = useRef<FilterEditorApi | null>(null);
  const pendingBlockInsertsRef = useRef<
    Array<{
      preset: FilterPreset;
      mode: "append" | "replace";
      joinOp: "AND" | "OR";
    }>
  >([]);
  const activeFERef = useRef<reltab.FilterExp>(activeFE);
  activeFERef.current = activeFE;
  const liveUpdateRef = useRef<boolean>(liveUpdate);
  liveUpdateRef.current = liveUpdate;
  const onFilterRef = useRef(onFilter);
  onFilterRef.current = onFilter;
  const expandedRef = useRef<boolean>(expanded);
  expandedRef.current = expanded;
  const currentAppFERef = useRef<reltab.FilterExp>(currentAppFE);
  currentAppFERef.current = currentAppFE;
  const draftSqlRef = useRef<string>(activeTab?.uiState?.filterDraftSql || "");
  draftSqlRef.current = activeTab?.uiState?.filterDraftSql || "";
  const schemaRef = useRef<reltab.Schema | undefined>(viewState?.baseSchema);
  schemaRef.current = viewState?.baseSchema;
  const onExpandedChangeRef = useRef(onExpandedChange);
  onExpandedChangeRef.current = onExpandedChange;
  const FILTER_DEBOUNCE_MS = 180;

  // Keep appliedFE and activeFE in sync with appState whenever currentAppFE changes
  useEffect(() => {
    activeFERef.current = currentAppFE;
    setAppliedFE(currentAppFE);
    setActiveFE(currentAppFE);
  }, [currentAppFE]);

  const handleRegisterEditorApi = useCallback((api: FilterEditorApi | null) => {
    editorApiRef.current = api;
    if (api && pendingBlockInsertsRef.current.length > 0) {
      const queued = pendingBlockInsertsRef.current.splice(0);
      for (const req of queued) {
        api.insertQueryBlock(req.preset, req.mode, req.joinOp);
      }
    }
  }, []);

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

  const handleFilterCancel = () => {
    clearPendingDebounce();
    const fe = appliedFE || EMPTY_FILTER_EXP;
    if (liveUpdate) {
      actions.setFilter(fe, stateRef);
      onFilterRef.current?.(fe);
    }
    activeFERef.current = fe;
    setActiveFE(fe);
    setExpandedState(false);
    setFocusZone("grid");
  };

  const handleFilterApply = (fe: reltab.FilterExp) => {
    clearPendingDebounce();
    actions.setFilter(fe, stateRef);
    activeFERef.current = fe;
    setAppliedFE(fe);
    setActiveFE(fe);
    onFilterRef.current?.(fe);
  };

  const handleFilterApplyRef = useRef(handleFilterApply);
  handleFilterApplyRef.current = handleFilterApply;

  const handleFilterDone = () => {
    setExpandedState(false);
    setFocusZone("grid");
  };

  // Module 1 Query change (from visual tree or actions in FilterEditor)
  const handleQueryChange = (nextFE: reltab.FilterExp) => {
    activeFERef.current = nextFE;
    setActiveFE(nextFE);
    if (liveUpdate) {
      clearPendingDebounce();
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        actions.setFilter(nextFE, stateRef);
        setAppliedFE(nextFE);
        onFilterRef.current?.(nextFE);
      }, FILTER_DEBOUNCE_MS);
    }
  };

  // Module 2 Live Update toggle
  const handleToggleLiveUpdate = (checked: boolean) => {
    clearPendingDebounce();
    setLiveUpdate(checked);
    if (checked) {
      const targetFE = activeFERef.current || EMPTY_FILTER_EXP;
      actions.setFilter(targetFE, stateRef);
      setAppliedFE(targetFE);
      onFilterRef.current?.(targetFE);
    }
  };

  // Add rule from Event Details when Filter is open
  const handleAddRuleFromDetail = useCallback(
    (colId: string, val: any, op: reltab.RelOp = "EQ") => {
      const current = activeFERef.current || EMPTY_FILTER_EXP;
      const nextFE = actions.appendFilterRuleWithOpToExp(current, colId, op, val);
      activeFERef.current = nextFE;
      setActiveFE(nextFE);
      if (liveUpdateRef.current) {
        clearPendingDebounce();
        actions.setFilter(nextFE, stateRef);
        setAppliedFE(nextFE);
        onFilterRef.current?.(nextFE);
      }
    },
    [stateRef, clearPendingDebounce]
  );

  // Add quick filter from Grid context menu on top of active draft when drawer is open
  const handleAddRuleFromGrid = useCallback(
    (colId: string, op: reltab.RelOp, val: any): reltab.FilterExp => {
      const baseFE = expandedRef.current
        ? activeFERef.current || EMPTY_FILTER_EXP
        : currentAppFERef.current || EMPTY_FILTER_EXP;
      const nextFE = actions.appendFilterRuleWithOpToExp(
        baseFE,
        colId,
        op,
        val
      );
      handleFilterApplyRef.current(nextFE);
      return nextFE;
    },
    []
  );

  const handleAddTimeBracketFromGrid = useCallback(
    (colId: string, startStr: string, endStr: string): reltab.FilterExp => {
      const baseFE = expandedRef.current
        ? activeFERef.current || EMPTY_FILTER_EXP
        : currentAppFERef.current || EMPTY_FILTER_EXP;
      const nextFE = actions.appendTimeBracketToExp(
        baseFE,
        colId,
        startStr,
        endStr
      );
      handleFilterApplyRef.current(nextFE);
      return nextFE;
    },
    []
  );

  useEffect(() => {
    if (registerFooterControl) {
      registerFooterControl({
        isExpanded: () => expandedRef.current,
        addRuleFromDetail: handleAddRuleFromDetail,
        addRuleFromGrid: handleAddRuleFromGrid,
        addTimeBracketFromGrid: handleAddTimeBracketFromGrid,
        toggleExpanded: () => {
          const nextState = !expandedRef.current;
          if (nextState) {
            activeFERef.current = currentAppFERef.current;
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
          }
          setExpandedState(nextState);
          setFocusZone(nextState ? "filter" : "grid");
        },
        setExpanded: (val: boolean) => {
          if (val && !expandedRef.current) {
            activeFERef.current = currentAppFERef.current;
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
          }
          setExpandedState(val);
          setFocusZone(val ? "filter" : "grid");
        },
        applyFilter: () => {
          handleFilterApplyRef.current(activeFERef.current);
        },
        focusFilter: () => {
          if (!expandedRef.current) {
            activeFERef.current = currentAppFERef.current;
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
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
            activeFERef.current = currentAppFERef.current;
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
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
        insertQueryBlock: (
          preset: FilterPreset,
          mode: "append" | "replace" = "append",
          joinOp: "AND" | "OR" = "AND"
        ) => {
          if (expandedRef.current && editorApiRef.current) {
            editorApiRef.current.insertQueryBlock(preset, mode, joinOp);
            setFocusZone("filter");
            return;
          }
          pendingBlockInsertsRef.current.push({ preset, mode, joinOp });
          if (!expandedRef.current) {
            activeFERef.current = currentAppFERef.current;
            setAppliedFE(currentAppFERef.current);
            setActiveFE(currentAppFERef.current);
            setExpandedState(true);
          }
          setFocusZone("filter");
        },
        getCurrentFilterSql: () => {
          const fromApi = editorApiRef.current?.getCurrentSql?.();
          if (fromApi && fromApi.trim().length > 0) {
            return fromApi.trim();
          }
          if (draftSqlRef.current && draftSqlRef.current.trim().length > 0) {
            return draftSqlRef.current.trim();
          }
          try {
            return (
              currentAppFERef.current
                .toSqlWhere(reltab.getDefaultDialect(), schemaRef.current)
                ?.trim() || ""
            );
          } catch {
            return "";
          }
        },
      });
    }
  }, [
    handleAddRuleFromDetail,
    handleAddRuleFromGrid,
    handleAddTimeBracketFromGrid,
    registerFooterControl,
    setExpandedState,
  ]);

  const handleToggleMaximize = useCallback(() => {
    setFooterHeight((prev) => {
      const maxHeight = Math.max(300, window.innerHeight - 100);
      return prev >= 450 ? 200 : Math.min(550, maxHeight);
    });
  }, []);

  const maxDrawerHeight =
    typeof window !== "undefined" ? Math.max(300, window.innerHeight - 80) : 600;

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
      registerEditorApi={handleRegisterEditorApi}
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
      {editorComponent}
    </div>
  );
};

export const FilterDrawer = Footer;
