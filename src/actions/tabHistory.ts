import * as Immutable from "immutable";
import { awaitableUpdate_, mutableGet, StateRef } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";
import { Timer } from "../Timer";
import { ViewState } from "../ViewState";
import {
  ClosedTabSnapshot,
  createClosedTabSnapshot,
  createDefaultTabUiState,
  createTabEntry,
  evictColdTabDataViews,
  findQuickStartTab,
  MAX_CLOSED_TAB_HISTORY,
  MAX_HOT_TAB_DATAVIEWS,
  nextActivationTimestamp,
  popClosedTabSnapshot as popFromHistoryList,
  pushClosedTabSnapshot as pushToHistoryList,
  syncActiveTabToAppState,
  TabEntry,
} from "../tabManager";

export { MAX_CLOSED_TAB_HISTORY };
export type { ClosedTabSnapshot };

let closedTabsHistory: ClosedTabSnapshot[] = [];
const closedTabsListeners = new Set<(history: ClosedTabSnapshot[]) => void>();

function notifyClosedTabHistoryListeners(): void {
  const snapshot = closedTabsHistory.slice();
  for (const listener of closedTabsListeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getRecentlyClosedTabs(): ClosedTabSnapshot[] {
  return closedTabsHistory.slice();
}

export const getClosedTabsHistory = getRecentlyClosedTabs;

export function subscribeClosedTabHistory(
  listener: (history: ClosedTabSnapshot[]) => void
): () => void {
  closedTabsListeners.add(listener);
  return () => {
    closedTabsListeners.delete(listener);
  };
}

export function pushClosedTabSnapshot(
  snapshotOrTab: ClosedTabSnapshot | TabEntry
): ClosedTabSnapshot[] {
  const snapshot =
    "closedAtMs" in snapshotOrTab
      ? snapshotOrTab
      : createClosedTabSnapshot(snapshotOrTab);
  closedTabsHistory = pushToHistoryList(
    closedTabsHistory,
    snapshot,
    MAX_CLOSED_TAB_HISTORY
  );
  notifyClosedTabHistoryListeners();
  return closedTabsHistory.slice();
}

export function popClosedTabSnapshot(): ClosedTabSnapshot | null {
  const { snapshot, rest } = popFromHistoryList(closedTabsHistory);
  if (!snapshot) {
    return null;
  }
  closedTabsHistory = rest;
  notifyClosedTabHistoryListeners();
  return snapshot;
}

export function removeClosedTabSnapshotAt(index: number): ClosedTabSnapshot | null {
  if (index < 0 || index >= closedTabsHistory.length) {
    return null;
  }
  const [removed] = closedTabsHistory.splice(index, 1);
  notifyClosedTabHistoryListeners();
  return removed ?? null;
}

export function clearClosedTabHistory(): void {
  if (closedTabsHistory.length === 0) {
    return;
  }
  closedTabsHistory = [];
  notifyClosedTabHistoryListeners();
}

function cloneViewStateForReopen(snapshot: ClosedTabSnapshot): ViewState | null {
  const sv = snapshot.viewState;
  if (!sv) {
    return null;
  }
  return new ViewState({
    dbc: sv.dbc,
    dsPath: snapshot.dsPath ?? sv.dsPath,
    baseQuery: sv.baseQuery,
    baseSchema: sv.baseSchema,
    viewParams: snapshot.viewParams ?? sv.viewParams,
    initialViewParams: sv.initialViewParams,
    loadingTimer: new Timer(),
    viewportTop: sv.viewportTop,
    viewportBottom: sv.viewportBottom,
    queryView: sv.queryView,
    dataView: sv.dataView,
    delayedCalcMode: sv.delayedCalcMode,
    currentPage: sv.currentPage,
    pageSize: sv.pageSize,
    queryError: sv.queryError,
  });
}

export async function reopenClosedTab(
  stateRef: StateRef<AppState>,
  index: number = 0
): Promise<string | null> {
  let snapshot =
    index === 0 ? popClosedTabSnapshot() : removeClosedTabSnapshotAt(index);

  let poppedFromAppStateHistory = false;
  let nextAppHistory: ClosedTabSnapshot[] | null = null;

  if (!snapshot) {
    const curSt = mutableGet(stateRef);
    const appHistory = curSt.recentlyClosedTabs;
    if (Immutable.List.isList(appHistory) && !appHistory.isEmpty()) {
      const targetIdx = index >= 0 && index < appHistory.size ? index : 0;
      snapshot = appHistory.get(targetIdx) ?? null;
      if (snapshot) {
        poppedFromAppStateHistory = true;
        const arr = appHistory.toArray();
        arr.splice(targetIdx, 1);
        nextAppHistory = arr;
      }
    }
  }

  if (!snapshot) {
    return null;
  }

  let restoredTabId: string | null = null;
  let needsDataLoad = false;
  const targetSnapshot = snapshot;

  await awaitableUpdate_(stateRef, (st: AppState): AppState => {
    const updatedRecentlyClosed =
      poppedFromAppStateHistory && nextAppHistory !== null
        ? Immutable.List<ClosedTabSnapshot>(nextAppHistory)
        : Immutable.List<ClosedTabSnapshot>(closedTabsHistory);

    const snapshotKind = targetSnapshot.kind ?? "dataset";
    if (snapshotKind === "quick-start") {
      const existingQs = findQuickStartTab(st.tabs);
      if (existingQs) {
        const idx = st.tabs.findIndex((t) => t.tabId === existingQs.tabId);
        const updatedQs = existingQs.set(
          "lastActivatedAt",
          nextActivationTimestamp(st.tabs)
        ) as TabEntry;
        let nextTabs = st.tabs.set(idx, updatedQs);
        nextTabs = evictColdTabDataViews(
          nextTabs,
          existingQs.tabId,
          MAX_HOT_TAB_DATAVIEWS
        );
        restoredTabId = existingQs.tabId;
        needsDataLoad = false;
        const nextState = st
          .set("tabs", nextTabs)
          .set("activeTabId", existingQs.tabId)
          .set("recentlyClosedTabs", updatedRecentlyClosed) as AppState;
        return syncActiveTabToAppState(nextState);
      }
    }

    const canReuseId =
      Boolean(targetSnapshot.tabId) &&
      !st.tabs.some((t) => t.tabId === targetSnapshot.tabId);
    const restoredVs = cloneViewStateForReopen(targetSnapshot);
    const appliedExtractions = (
      targetSnapshot.appliedExtractions ??
      targetSnapshot.uiState?.appliedExtractions ??
      []
    ).slice();

    const restoredTab = createTabEntry({
      tabId: canReuseId ? targetSnapshot.tabId : undefined,
      kind: snapshotKind,
      title: targetSnapshot.label || "New Tab",
      dsPath: targetSnapshot.dsPath ?? null,
      canonicalPath: targetSnapshot.canonicalPath ?? undefined,
      viewState: restoredVs,
      uiState: {
        ...targetSnapshot.uiState,
        expandedEvent: null,
        regexDialogOpen: false,
        parseTargetCol: null,
        appliedExtractions,
      },
      lastActivatedAt: nextActivationTimestamp(st.tabs),
    });

    restoredTabId = restoredTab.tabId;
    needsDataLoad = Boolean(
      snapshotKind !== "quick-start" &&
        restoredVs === null &&
        targetSnapshot.dsPath
    );

    let nextTabs = st.tabs.push(restoredTab);
    nextTabs = evictColdTabDataViews(
      nextTabs,
      restoredTab.tabId,
      MAX_HOT_TAB_DATAVIEWS
    );
    const nextState = st
      .set("tabs", nextTabs)
      .set("activeTabId", restoredTab.tabId)
      .set("recentlyClosedTabs", updatedRecentlyClosed) as AppState;
    return syncActiveTabToAppState(nextState);
  });

  if (restoredTabId && needsDataLoad && targetSnapshot.dsPath) {
    try {
      await actions.openDataSourcePath(
        targetSnapshot.dsPath,
        stateRef,
        targetSnapshot.viewParams ?? undefined,
        { targetTabId: restoredTabId }
      );
    } catch {
      // Non-fatal in headless test environments
    }
  }

  return restoredTabId;
}

export async function reopenLastClosedTab(
  stateRef: StateRef<AppState>
): Promise<string | null> {
  return reopenClosedTab(stateRef, 0);
}
