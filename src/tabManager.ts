import * as Immutable from "immutable";
import { DataSourcePath } from "reltab";
import { ViewState } from "./ViewState";
import { ViewParams } from "./ViewParams";
import { DataRow } from "./PagedDataView";
import { getCanonicalPathFromDSPath } from "./MultipleLoadingManager";
import type { AppState, ActiveLoadingFileInfo } from "./AppState";
import type { StateRef } from "oneref";
import { update } from "oneref";

export const MAX_HOT_TAB_DATAVIEWS = 4;
export const MAX_CLOSED_TAB_HISTORY = 15;

export type TabKind = "dataset" | "quick-start";
export const QUICK_START_TAB_TITLE = "Quick start guide";

export interface AppliedExtraction {
  id: string;
  kind: string;
  sourceColumn: string;
  pattern: string;
  outputColumns: string[];
  viewName: string;
  parentViewName: string;
  createdAtMs: number;
  extractionParams?: Record<string, unknown>;
}

export type AppliedExtractionRule = AppliedExtraction;

export interface ClosedTabSnapshot {
  tabId?: string;
  kind?: TabKind;
  dsPath: DataSourcePath | null;
  canonicalPath?: string | null;
  label: string;
  viewParams: ViewParams | null;
  uiState: TabUiState;
  appliedExtractions?: AppliedExtraction[];
  viewState?: ViewState | null;
  closedAtMs: number;
}

export interface ExpandedEventState {
  rowData: DataRow;
  rowIndex: number;
  isLoadingFullRow?: boolean;
  fullRowError?: string | null;
}

export interface TabUiState {
  filterOpen: boolean;
  filterDraftSql: string;
  expandedEvent: ExpandedEventState | null;
  regexDialogOpen: boolean;
  parseTargetCol: string | null;
  scrollTop: number;
  scrollLeft: number;
  activeRow: number | null;
  activeCol: number | null;
  appliedExtractions: AppliedExtraction[];
}

export interface TabEntryProps {
  tabId: string;
  kind: TabKind;
  title: string;
  dsPath: DataSourcePath | null;
  canonicalPath: string | null;
  viewState: ViewState | null;
  uiState: TabUiState;
  loadingState: ActiveLoadingFileInfo | null;
  isDirty: boolean;
  lastActivatedAt: number;
  createdAt: number;
}

export function createDefaultTabUiState(
  overrides?: Partial<TabUiState>
): TabUiState {
  const { appliedExtractions, ...rest } = overrides || {};
  const state = {
    filterOpen: false,
    filterDraftSql: "",
    expandedEvent: null,
    regexDialogOpen: false,
    parseTargetCol: null,
    scrollTop: 0,
    scrollLeft: 0,
    activeRow: null,
    activeCol: null,
    ...rest,
  } as TabUiState;
  if (appliedExtractions !== undefined) {
    state.appliedExtractions = appliedExtractions.slice();
  } else {
    Object.defineProperty(state, "appliedExtractions", {
      value: [] as AppliedExtraction[],
      enumerable: false,
      writable: true,
      configurable: true,
    });
  }
  return state;
}

const defaultTabEntryProps: TabEntryProps = {
  tabId: "",
  kind: "dataset",
  title: "New Tab",
  dsPath: null,
  canonicalPath: null,
  viewState: null,
  uiState: createDefaultTabUiState(),
  loadingState: null,
  isDirty: false,
  lastActivatedAt: 0,
  createdAt: 0,
};

export class TabEntry
  extends Immutable.Record(defaultTabEntryProps)
  implements TabEntryProps
{
  public readonly declare tabId: string;
  public readonly declare kind: TabKind;
  public readonly declare title: string;
  public readonly declare dsPath: DataSourcePath | null;
  public readonly declare canonicalPath: string | null;
  public readonly declare viewState: ViewState | null;
  public readonly declare uiState: TabUiState;
  public readonly declare loadingState: ActiveLoadingFileInfo | null;
  public readonly declare isDirty: boolean;
  public readonly declare lastActivatedAt: number;
  public readonly declare createdAt: number;
}

export interface CreateTabEntryParams {
  tabId?: string;
  kind?: TabKind;
  title?: string;
  dsPath?: DataSourcePath | null;
  canonicalPath?: string | null;
  viewState?: ViewState | null;
  uiState?: Partial<TabUiState>;
  loadingState?: ActiveLoadingFileInfo | null;
  lastActivatedAt?: number;
  createdAt?: number;
}

export type AppStateWithTabs = AppState & {
  tabs?: Immutable.List<TabEntry>;
  activeTabId?: string | null;
};

let tabSeq = 0;

function readTabsFromAppState(st: AppState): Immutable.List<TabEntry> {
  const raw =
    (st as unknown as AppStateWithTabs).tabs ??
    (st as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  return Immutable.List.isList(raw)
    ? (raw as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
}

function readActiveTabIdFromAppState(st: AppState): string | null {
  const typed = st as unknown as AppStateWithTabs;
  if (typed.activeTabId !== undefined) {
    return typed.activeTabId;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.(
    "activeTabId"
  );
  return typeof raw === "string" ? raw : null;
}

function normalizeCanonicalPath(canonicalPath: string): string {
  return (canonicalPath || "").replace(/[\/\\]+/g, "\\").toLowerCase();
}

export function getTabTitleFromDSPath(dsPath: DataSourcePath | null): string {
  if (!dsPath) {
    return "New Tab";
  }
  const pathArr = Array.isArray(dsPath.path) ? dsPath.path : [];
  const cleanSegs = pathArr.filter((seg) => seg && seg !== ".");
  const lastSeg = cleanSegs.length > 0 ? cleanSegs[cleanSegs.length - 1] : "";
  if (lastSeg) {
    const base = lastSeg.split(/[/\\]/).filter(Boolean).pop();
    if (base) {
      return base;
    }
  }
  const resourceId =
    typeof dsPath.sourceId === "string"
      ? dsPath.sourceId
      : (dsPath.sourceId as { resourceId?: string } | undefined)?.resourceId;
  if (typeof resourceId === "string" && resourceId.trim()) {
    const base = resourceId.split(/[/\\]/).filter(Boolean).pop();
    if (base) {
      return base;
    }
  }
  return "dataset";
}

export function computeTabDirty(viewState: ViewState | null): boolean {
  return Boolean(
    viewState && viewState.viewParams !== viewState.initialViewParams
  );
}

export function nextActivationTimestamp(
  tabs: Immutable.List<TabEntry>
): number {
  let maxTs = 0;
  tabs.forEach((t) => {
    if (
      t &&
      typeof t.lastActivatedAt === "number" &&
      t.lastActivatedAt > maxTs
    ) {
      maxTs = t.lastActivatedAt;
    }
  });
  return Math.max(Date.now(), maxTs + 1);
}

export function isQuickStartTab(tab: TabEntry | null | undefined): boolean {
  return Boolean(tab && tab.kind === "quick-start");
}

export function findQuickStartTab(
  tabs: Immutable.List<TabEntry>
): TabEntry | undefined {
  return tabs.find((t) => t.kind === "quick-start");
}

export function createTabEntry(params?: CreateTabEntryParams): TabEntry {
  const now = Date.now();
  const kind: TabKind = params?.kind ?? "dataset";
  const dsPath = kind === "quick-start" ? null : (params?.dsPath ?? null);
  const viewState = kind === "quick-start" ? null : (params?.viewState ?? null);
  const tabId = params?.tabId ?? `tab_${++tabSeq}_${now.toString(36)}`;
  const canonicalPath =
    kind === "quick-start"
      ? null
      : params?.canonicalPath !== undefined
        ? params.canonicalPath
        : dsPath
          ? getCanonicalPathFromDSPath(dsPath)
          : null;
  const title =
    params?.title !== undefined
      ? params.title
      : kind === "quick-start"
        ? QUICK_START_TAB_TITLE
        : getTabTitleFromDSPath(dsPath);
  const loadingState =
    kind === "quick-start" ? null : (params?.loadingState ?? null);

  return new TabEntry({
    tabId,
    kind,
    title,
    dsPath,
    canonicalPath,
    viewState,
    uiState: createDefaultTabUiState(params?.uiState),
    loadingState,
    isDirty: kind === "quick-start" ? false : computeTabDirty(viewState),
    lastActivatedAt: params?.lastActivatedAt ?? now,
    createdAt: params?.createdAt ?? now,
  });
}

export function findTabByCanonicalPath(
  tabs: Immutable.List<TabEntry>,
  canonicalPath: string
): TabEntry | undefined {
  const normalizedTarget = normalizeCanonicalPath(canonicalPath);
  if (!normalizedTarget) {
    return undefined;
  }
  return tabs.find(
    (t) =>
      t.canonicalPath != null &&
      normalizeCanonicalPath(t.canonicalPath) === normalizedTarget
  );
}

export function syncActiveTabToAppState(st: AppState): AppState {
  const tabs = readTabsFromAppState(st);
  const activeTabId = readActiveTabIdFromAppState(st);

  if (activeTabId === null || tabs.isEmpty()) {
    if (tabs.isEmpty() && activeTabId !== null) {
      return (st as unknown as Immutable.Record<Record<string, unknown>>)
        .set("activeTabId", null)
        .set("viewState", null)
        .set("activeLoadingFile", null)
        .set("windowTitle", "Pulex") as unknown as AppState;
    }
    return st;
  }

  const activeTab = tabs.find((t) => t.tabId === activeTabId);
  if (!activeTab) {
    return st;
  }

  let nextActivity = st.activity;
  if (activeTab.uiState.regexDialogOpen && st.activity !== "Parse") {
    nextActivity = "Parse";
  } else if (!activeTab.uiState.regexDialogOpen && st.activity === "Parse") {
    nextActivity = "None";
  }

  const nextWindowTitle = activeTab.title
    ? `${activeTab.title} - Pulex`
    : "Pulex";

  return (st as unknown as Immutable.Record<Record<string, unknown>>)
    .set("viewState", activeTab.viewState)
    .set("activeLoadingFile", activeTab.loadingState)
    .set("regexDialogOpen", activeTab.uiState.regexDialogOpen)
    .set("parseTargetCol", activeTab.uiState.parseTargetCol)
    .set("activity", nextActivity)
    .set("windowTitle", nextWindowTitle) as unknown as AppState;
}

export function evictColdTabDataViews(
  tabs: Immutable.List<TabEntry>,
  activeTabId: string | null,
  maxHot: number = MAX_HOT_TAB_DATAVIEWS
): Immutable.List<TabEntry> {
  const safeMaxHot = Math.max(1, maxHot);
  let hotCount = 0;
  const candidates: Array<{ idx: number; lastActivatedAt: number; createdAt: number }> = [];

  tabs.forEach((t, idx) => {
    if (t.viewState !== null && t.viewState.dataView !== null) {
      hotCount++;
      if (t.tabId !== activeTabId) {
        candidates.push({
          idx,
          lastActivatedAt: t.lastActivatedAt || 0,
          createdAt: t.createdAt || 0,
        });
      }
    }
  });

  if (hotCount <= safeMaxHot || candidates.length === 0) {
    return tabs;
  }

  candidates.sort((a, b) => {
    if (a.lastActivatedAt !== b.lastActivatedAt) {
      return a.lastActivatedAt - b.lastActivatedAt;
    }
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt;
    }
    return a.idx - b.idx;
  });

  const evictCount = Math.min(hotCount - safeMaxHot, candidates.length);
  let nextTabs = tabs;
  for (let i = 0; i < evictCount; i++) {
    const targetIdx = candidates[i].idx;
    const targetTab = nextTabs.get(targetIdx);
    if (targetTab && targetTab.viewState) {
      const evictedVs = targetTab.viewState.set("dataView", null) as ViewState;
      nextTabs = nextTabs.set(
        targetIdx,
        targetTab.set("viewState", evictedVs) as TabEntry
      );
    }
  }
  return nextTabs;
}

export function applyTabViewStateUpdate(
  st: AppState,
  targetTabId: string | null,
  updater: (vs: ViewState) => ViewState | null
): AppState {
  const tabs = readTabsFromAppState(st);
  const activeTabId = readActiveTabIdFromAppState(st);

  if (targetTabId == null) {
    if (!st.viewState) {
      return st;
    }
    const nextVs = updater(st.viewState);
    if (nextVs === st.viewState) {
      return st;
    }
    return st.set("viewState", nextVs as ViewState) as AppState;
  }

  const idx = tabs.findIndex((t) => t.tabId === targetTabId);
  if (idx < 0) {
    return st;
  }

  const curTab = tabs.get(idx)!;
  const nextVs = curTab.viewState ? updater(curTab.viewState) : null;
  if (nextVs === curTab.viewState) {
    return st;
  }

  let nextTab = curTab
    .set("viewState", nextVs)
    .set("isDirty", computeTabDirty(nextVs)) as TabEntry;

  if (nextVs?.dsPath && nextVs.dsPath !== curTab.dsPath) {
    nextTab = nextTab
      .set("dsPath", nextVs.dsPath)
      .set("canonicalPath", getCanonicalPathFromDSPath(nextVs.dsPath))
      .set("title", getTabTitleFromDSPath(nextVs.dsPath)) as TabEntry;
  }

  const nextTabs = tabs.set(idx, nextTab);
  const nextState = (
    st as unknown as Immutable.Record<Record<string, unknown>>
  ).set("tabs", nextTabs) as unknown as AppState;

  if (targetTabId === activeTabId) {
    return syncActiveTabToAppState(nextState);
  }
  return nextState;
}

export function computeNextActiveTabAfterClose(
  tabs: Immutable.List<TabEntry>,
  closingTabId: string,
  currentActiveTabId: string | null
): string | null {
  const closingIdx = tabs.findIndex((t) => t.tabId === closingTabId);
  if (closingIdx < 0) {
    return currentActiveTabId;
  }
  if (tabs.size <= 1) {
    return null;
  }
  if (closingTabId !== currentActiveTabId) {
    return currentActiveTabId;
  }
  if (closingIdx < tabs.size - 1) {
    return tabs.get(closingIdx + 1)!.tabId;
  }
  return tabs.get(closingIdx - 1)!.tabId;
}

let activeGridCapturer: (() => void) | null = null;

export function registerActiveGridCapturer(
  capturer: (() => void) | null
): () => void {
  activeGridCapturer = capturer;
  return () => {
    if (activeGridCapturer === capturer) {
      activeGridCapturer = null;
    }
  };
}

export function captureActiveGridState(): void {
  if (!activeGridCapturer) {
    return;
  }
  try {
    activeGridCapturer();
  } catch {
    // Non-fatal in headless or minimal DOM test environments
  }
}

export function createClosedTabSnapshot(tab: TabEntry): ClosedTabSnapshot {
  const extractions = Array.isArray(tab.uiState?.appliedExtractions)
    ? tab.uiState.appliedExtractions.slice()
    : [];
  return {
    tabId: tab.tabId,
    kind: tab.kind ?? "dataset",
    dsPath: tab.dsPath ?? tab.viewState?.dsPath ?? null,
    canonicalPath: tab.canonicalPath ?? null,
    label: tab.title || getTabTitleFromDSPath(tab.dsPath ?? null),
    viewParams: tab.viewState?.viewParams ?? null,
    uiState: createDefaultTabUiState({
      ...tab.uiState,
      expandedEvent: null,
      regexDialogOpen: false,
      parseTargetCol: null,
      appliedExtractions: extractions,
    }),
    appliedExtractions: extractions,
    viewState: tab.viewState ?? null,
    closedAtMs: Date.now(),
  };
}

export function pushClosedTabSnapshot(
  history: ReadonlyArray<ClosedTabSnapshot>,
  snapshot: ClosedTabSnapshot,
  maxEntries: number = MAX_CLOSED_TAB_HISTORY
): ClosedTabSnapshot[] {
  const safeMax = Math.max(1, maxEntries);
  const next = [snapshot, ...history];
  return next.length > safeMax ? next.slice(0, safeMax) : next;
}

export function popClosedTabSnapshot(
  history: ReadonlyArray<ClosedTabSnapshot>
): { snapshot: ClosedTabSnapshot | null; rest: ClosedTabSnapshot[] } {
  if (!history || history.length === 0) {
    return { snapshot: null, rest: [] };
  }
  const [snapshot, ...rest] = history;
  return { snapshot: snapshot ?? null, rest };
}

export function reorderTabsInList(
  tabs: Immutable.List<TabEntry>,
  fromIndex: number,
  toIndex: number
): Immutable.List<TabEntry> {
  const size = tabs.size;
  if (
    fromIndex < 0 ||
    fromIndex >= size ||
    toIndex < 0 ||
    toIndex >= size ||
    fromIndex === toIndex
  ) {
    return tabs;
  }
  const movingTab = tabs.get(fromIndex);
  if (!movingTab) {
    return tabs;
  }
  return tabs.remove(fromIndex).insert(toIndex, movingTab);
}

export function moveTabInList(
  tabs: Immutable.List<TabEntry>,
  tabId: string,
  direction: "left" | "right"
): Immutable.List<TabEntry> {
  const idx = tabs.findIndex((t) => t.tabId === tabId);
  if (idx < 0) {
    return tabs;
  }
  const targetIdx = direction === "left" ? idx - 1 : idx + 1;
  return reorderTabsInList(tabs, idx, targetIdx);
}

export function moveTab(
  stateRef: StateRef<AppState>,
  tabId: string,
  direction: "left" | "right"
): boolean {
  let moved = false;
  update(stateRef, (st: AppState): AppState => {
    const tabs = readTabsFromAppState(st);
    const nextTabs = moveTabInList(tabs, tabId, direction);
    if (nextTabs === tabs) {
      return st;
    }
    moved = true;
    return (st as unknown as Immutable.Record<Record<string, unknown>>).set(
      "tabs",
      nextTabs
    ) as unknown as AppState;
  });
  return moved;
}
