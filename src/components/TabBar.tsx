import * as React from "react";
import { useEffect, useRef, useState } from "react";
import * as Immutable from "immutable";
import { Icon, Intent, Spinner } from "@blueprintjs/core";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";
import { getRecentlyClosedTabs, reopenClosedTab } from "../actions/tabHistory";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import { getFileFormatIcon } from "./ProjectFilesTable";
import { KeyBadge } from "./KeyBadge";
import { TuiContextMenuItem, TuiContextMenuShell } from "./TuiContextMenuShell";

export interface TabBarProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  onBeforeTabSwitch?: () => void;
}

interface TabActionsApi {
  switchTab: (tabId: string, stateRef: StateRef<AppState>) => Promise<void>;
  closeTab: (tabId: string, stateRef: StateRef<AppState>) => Promise<void>;
  openEmptyTab: (stateRef: StateRef<AppState>) => Promise<string>;
  duplicateTab: (
    tabId: string,
    stateRef: StateRef<AppState>
  ) => Promise<string | null>;
  reopenCurrentView: (
    stateRef: StateRef<AppState>,
    targetTabId?: string | null
  ) => Promise<void>;
  closeOtherTabs: (
    keepTabId: string,
    stateRef: StateRef<AppState>
  ) => Promise<void>;
  closeTabsToRight: (
    tabId: string,
    stateRef: StateRef<AppState>
  ) => Promise<void>;
  reorderTab: (
    fromIndex: number,
    toIndex: number,
    stateRef: StateRef<AppState>
  ) => void;
}

const tabActions = actions as unknown as TabActionsApi;
const TAB_DRAG_MIME = "application/pulex-tab-id";

interface TabContextMenuState {
  x: number;
  y: number;
  tabId: string;
}

interface DropTargetState {
  tabId: string;
  position: "before" | "after";
}

function readTabs(appState: AppState): Immutable.List<TabEntry> {
  const typed = appState as unknown as AppStateWithTabs;
  if (Immutable.List.isList(typed.tabs)) {
    return typed.tabs as Immutable.List<TabEntry>;
  }
  const raw = (appState as unknown as { get?: (k: string) => unknown }).get?.(
    "tabs"
  );
  return Immutable.List.isList(raw)
    ? (raw as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
}

function readActiveTabId(appState: AppState): string | null {
  const typed = appState as unknown as AppStateWithTabs;
  if (typed.activeTabId !== undefined) {
    return typed.activeTabId;
  }
  const raw = (appState as unknown as { get?: (k: string) => unknown }).get?.(
    "activeTabId"
  );
  return typeof raw === "string" ? raw : null;
}

export const TabBar: React.FC<TabBarProps> = ({
  appState,
  stateRef,
  onBeforeTabSwitch,
}) => {
  const tabs = readTabs(appState);
  const activeTabId = readActiveTabId(appState);

  const tabListRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const contextRestoreRef = useRef<HTMLElement | null>(null);
  const dragTabIdRef = useRef<string | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(
    null
  );

  const focusTabByIndex = (targetIdx: number) => {
    if (tabs.isEmpty()) return;
    const clamped = ((targetIdx % tabs.size) + tabs.size) % tabs.size;
    const targetTab = tabs.get(clamped);
    if (targetTab) {
      tabRefs.current[targetTab.tabId]?.focus?.();
    }
  };

  useEffect(() => {
    if (!activeTabId || !tabListRef.current) return;
    const listEl = tabListRef.current;
    const children = listEl.children;
    if (!children) return;
    for (let i = 0; i < children.length; i++) {
      const el = children[i] as HTMLElement | undefined;
      if (el && el.getAttribute?.("data-tab-id") === activeTabId) {
        el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        break;
      }
    }
  }, [activeTabId]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = tabListRef.current;
    if (!el) return;
    if (e.deltaY !== 0 && el.scrollWidth > el.clientWidth) {
      el.scrollLeft += e.deltaY;
    }
  };

  const isTabDrag = (e: React.DragEvent<HTMLDivElement>): boolean => {
    if (dragTabIdRef.current !== null) return true;
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes(TAB_DRAG_MIME);
  };

  const handleTabDragStart = (
    tabId: string,
    e: React.DragEvent<HTMLDivElement>
  ) => {
    e.stopPropagation();
    dragTabIdRef.current = tabId;
    setDraggingTabId(tabId);
    try {
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(TAB_DRAG_MIME, tabId);
      }
    } catch {
      // Ignore synthetic event dataTransfer restrictions in headless tests
    }
  };

  const handleTabDragOver = (
    tabId: string,
    e: React.DragEvent<HTMLDivElement>
  ) => {
    if (!isTabDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      try {
        e.dataTransfer.dropEffect = "move";
      } catch {
        // Ignore read-only dropEffect in synthetic DragEvent
      }
    }
    const rect = (
      e.currentTarget as HTMLElement
    ).getBoundingClientRect?.();
    const position: "before" | "after" =
      rect && rect.width > 0 && e.clientX > rect.left + rect.width / 2
        ? "after"
        : "before";
    if (
      !dropTarget ||
      dropTarget.tabId !== tabId ||
      dropTarget.position !== position
    ) {
      setDropTarget({ tabId, position });
    }
  };

  const handleTabDrop = (
    targetTabId: string,
    targetIdx: number,
    e: React.DragEvent<HTMLDivElement>
  ) => {
    if (!isTabDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();

    let sourceTabId = dragTabIdRef.current;
    if (!sourceTabId) {
      try {
        sourceTabId = e.dataTransfer?.getData(TAB_DRAG_MIME) || null;
      } catch {
        sourceTabId = null;
      }
    }
    const rect = (
      e.currentTarget as HTMLElement
    ).getBoundingClientRect?.();
    const dropPos: "before" | "after" =
      rect && rect.width > 0 && e.clientX > rect.left + rect.width / 2
        ? "after"
        : dropTarget?.tabId === targetTabId
          ? dropTarget.position
          : "before";

    dragTabIdRef.current = null;
    setDraggingTabId(null);
    setDropTarget(null);

    if (!sourceTabId || sourceTabId === targetTabId) return;
    const fromIdx = tabs.findIndex((t) => t.tabId === sourceTabId);
    if (fromIdx < 0) return;

    let toIdx =
      dropPos === "before"
        ? fromIdx < targetIdx
          ? targetIdx - 1
          : targetIdx
        : fromIdx < targetIdx
          ? targetIdx
          : targetIdx + 1;
    toIdx = Math.max(0, Math.min(tabs.size - 1, toIdx));

    if (toIdx !== fromIdx) {
      tabActions.reorderTab(fromIdx, toIdx, stateRef);
    }
  };

  const handleTabDragEnd = () => {
    dragTabIdRef.current = null;
    setDraggingTabId(null);
    setDropTarget(null);
  };

  const contextTabIdx = contextMenu
    ? tabs.findIndex((t) => t.tabId === contextMenu.tabId)
    : -1;
  const contextTab = contextTabIdx >= 0 ? tabs.get(contextTabIdx) : undefined;
  const recentlyClosedCount =
    getRecentlyClosedTabs().length || appState.recentlyClosedTabs?.size || 0;

  const contextMenuItems: TuiContextMenuItem[] = contextTab
    ? [
        {
          id: "duplicate-tab",
          icon: "duplicate",
          label: "Duplicate tab",
          shortcut: "Ctrl+Shift+D",
          disabled: contextTab.kind === "quick-start",
          onSelect: () => {
            const tid = contextTab.tabId;
            onBeforeTabSwitch?.();
            void tabActions.duplicateTab(tid, stateRef);
          },
        },
        {
          id: "reload-file",
          icon: "refresh",
          label: "Reload file",
          disabled: !contextTab.dsPath,
          onSelect: () => {
            const tid = contextTab.tabId;
            void tabActions.reopenCurrentView(stateRef, tid);
          },
        },
        {
          id: "move-tab-left",
          icon: "arrow-left",
          label: "Move tab left",
          dividerBefore: true,
          disabled: contextTabIdx <= 0,
          onSelect: () => {
            if (contextTabIdx > 0) {
              tabActions.reorderTab(contextTabIdx, contextTabIdx - 1, stateRef);
            }
          },
        },
        {
          id: "move-tab-right",
          icon: "arrow-right",
          label: "Move tab right",
          disabled: contextTabIdx < 0 || contextTabIdx >= tabs.size - 1,
          onSelect: () => {
            if (contextTabIdx >= 0 && contextTabIdx < tabs.size - 1) {
              tabActions.reorderTab(contextTabIdx, contextTabIdx + 1, stateRef);
            }
          },
        },
        {
          id: "close-tab",
          icon: "cross",
          label: "Close tab",
          shortcut: "Ctrl+W",
          dividerBefore: true,
          onSelect: () => {
            const tid = contextTab.tabId;
            void tabActions.closeTab(tid, stateRef);
          },
        },
        {
          id: "close-other-tabs",
          icon: "exclude-row",
          label: "Close other tabs",
          disabled: tabs.size <= 1,
          onSelect: () => {
            const tid = contextTab.tabId;
            void tabActions.closeOtherTabs(tid, stateRef);
          },
        },
        {
          id: "close-tabs-to-right",
          icon: "arrow-right",
          label: "Close tabs to the right",
          disabled: contextTabIdx < 0 || contextTabIdx >= tabs.size - 1,
          onSelect: () => {
            const tid = contextTab.tabId;
            void tabActions.closeTabsToRight(tid, stateRef);
          },
        },
        {
          id: "reopen-closed-tab",
          icon: "undo",
          label: "Reopen closed tab",
          shortcut: "Ctrl+Shift+T",
          dividerBefore: true,
          disabled: recentlyClosedCount === 0,
          onSelect: () => {
            void reopenClosedTab(stateRef);
          },
        },
      ]
    : [];

  return (
    <div className="pulex-tab-bar pulex-hig-pill-tabs" data-pulex-group="data">
      <div
        className="pulex-tab-list"
        role="tablist"
        aria-orientation="horizontal"
        aria-label="Open dataset tabs"
        ref={tabListRef}
        onWheel={handleWheel}
      >
        {tabs.map((tab, idx) => {
          const isActive = tab.tabId === activeTabId;
          const isLoading = Boolean(
            tab.loadingState?.isLoading ||
              (!tab.loadingState?.error &&
                tab.viewState &&
                !tab.viewState.dataView &&
                !tab.viewState.queryError)
          );
          const hasError = Boolean(
            !tab.loadingState?.isLoading &&
              (tab.loadingState?.error || tab.viewState?.queryError)
          );
          const fullPathTooltip =
            (tab.dsPath?.sourceId as { resourceId?: string } | undefined)
              ?.resourceId ||
            tab.canonicalPath ||
            tab.title;

          const wrapperClasses = ["pulex-tab-wrapper"];
          const itemClasses = ["pulex-tab-item"];
          if (isActive) {
            wrapperClasses.push("is-active");
            itemClasses.push("is-active");
          }
          if (draggingTabId === tab.tabId) {
            wrapperClasses.push("is-dragging");
            itemClasses.push("is-dragging");
          }
          if (dropTarget?.tabId === tab.tabId) {
            const dropCls =
              dropTarget.position === "before"
                ? "is-drop-before"
                : "is-drop-after";
            wrapperClasses.push(dropCls);
            itemClasses.push(dropCls);
          }

          return (
            <div
              key={tab.tabId}
              role="presentation"
              data-tab-id={tab.tabId}
              data-tab-kind={tab.kind || "dataset"}
              className={wrapperClasses.join(" ")}
            >
              <div
                ref={(el) => {
                  tabRefs.current[tab.tabId] = el;
                }}
                role="tab"
                id={`pulex-tab-${tab.tabId}`}
                aria-selected={isActive}
                aria-controls={`pulex-tabpanel-${tab.tabId}`}
                tabIndex={isActive ? 0 : -1}
                data-tab-id={tab.tabId}
                data-tab-kind={tab.kind || "dataset"}
                draggable={true}
                className={itemClasses.join(" ")}
                onClick={() => {
                  onBeforeTabSwitch?.();
                  void tabActions.switchTab(tab.tabId, stateRef);
                }}
                onKeyDown={(e) => {
                  const key = e.key;
                  const hasMod = Boolean(e.ctrlKey || e.metaKey);
                  if (
                    (hasMod && e.shiftKey && key === "PageUp") ||
                    (e.altKey && e.shiftKey && key === "ArrowLeft")
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (idx > 0) {
                      tabActions.reorderTab(idx, idx - 1, stateRef);
                    }
                    return;
                  }
                  if (
                    (hasMod && e.shiftKey && key === "PageDown") ||
                    (e.altKey && e.shiftKey && key === "ArrowRight")
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (idx < tabs.size - 1) {
                      tabActions.reorderTab(idx, idx + 1, stateRef);
                    }
                    return;
                  }
                    if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
                      e.preventDefault();
                      e.stopPropagation();
                      contextRestoreRef.current = e.currentTarget;
                      const rect = e.currentTarget.getBoundingClientRect?.();
                      setContextMenu({
                        x: rect ? rect.left + 16 : 120,
                        y: rect ? rect.bottom : 40,
                        tabId: tab.tabId,
                      });
                      return;
                    }
                    if (!hasMod && !e.altKey && !e.shiftKey) {
                    if (key === "ArrowLeft") {
                      e.preventDefault();
                      e.stopPropagation();
                      focusTabByIndex(idx - 1);
                      return;
                    }
                    if (key === "ArrowRight") {
                      e.preventDefault();
                      e.stopPropagation();
                      focusTabByIndex(idx + 1);
                      return;
                    }
                    if (key === "Home") {
                      e.preventDefault();
                      e.stopPropagation();
                      focusTabByIndex(0);
                      return;
                    }
                    if (key === "End") {
                      e.preventDefault();
                      e.stopPropagation();
                      focusTabByIndex(tabs.size - 1);
                      return;
                    }
                    if (key === "Delete") {
                      e.preventDefault();
                      e.stopPropagation();
                      void tabActions.closeTab(tab.tabId, stateRef);
                      return;
                    }
                    if (key === "Enter" || key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      onBeforeTabSwitch?.();
                      void tabActions.switchTab(tab.tabId, stateRef);
                    }
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    e.stopPropagation();
                    void tabActions.closeTab(tab.tabId, stateRef);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  contextRestoreRef.current = e.currentTarget;
                  setContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    tabId: tab.tabId,
                  });
                }}
                onDragStart={(e) => handleTabDragStart(tab.tabId, e)}
                onDragOver={(e) => handleTabDragOver(tab.tabId, e)}
                onDrop={(e) => handleTabDrop(tab.tabId, idx, e)}
                onDragEnd={handleTabDragEnd}
              >
                <span className="pulex-tab-icon">
                  {isLoading ? (
                    <Spinner
                      size={12}
                      intent={Intent.PRIMARY}
                      className="pulex-tab-spinner"
                    />
                  ) : hasError ? (
                    <Icon
                      icon="error"
                      size={12}
                      intent={Intent.DANGER}
                      className="pulex-tab-error-icon"
                    />
                  ) : tab.kind === "quick-start" ? (
                    <Icon
                      icon="book"
                      size={12}
                      className="pulex-tab-guide-icon"
                    />
                  ) : tab.dsPath ? (
                    getFileFormatIcon(tab.title)
                  ) : (
                    <Icon
                      icon="document"
                      size={12}
                      className="pulex-tab-empty-icon"
                    />
                  )}
                </span>

                <span className="pulex-tab-title" title={fullPathTooltip}>
                  {tab.title}
                </span>

                {tab.isDirty && (
                  <span
                    className="pulex-tab-dirty-dot"
                    title="Unsaved view changes"
                    aria-label="Unsaved view changes"
                  >
                    •
                  </span>
                )}

                {idx < 9 && (
                  <KeyBadge
                    keys={String(idx + 1)}
                    group="data"
                    scope="landmark"
                    className="pulex-tab-key-badge"
                  />
                )}
              </div>

              <button
                type="button"
                className="pulex-tab-close-btn"
                aria-label={`Close tab ${tab.title}`}
                title="Close tab (Ctrl+W)"
                tabIndex={-1}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  void tabActions.closeTab(tab.tabId, stateRef);
                }}
              >
                <Icon icon="small-cross" size={12} />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="pulex-tab-new-btn"
        aria-label="New tab"
        title="New tab (Ctrl+T)"
        onClick={() => {
          onBeforeTabSwitch?.();
          void tabActions.openEmptyTab(stateRef);
        }}
      >
        <Icon icon="plus" size={13} />
        <KeyBadge keys="Ctrl+T" group="data" scope="landmark" />
      </button>

      <TuiContextMenuShell
        isOpen={Boolean(contextMenu && contextTab)}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        ariaLabel="Tab actions"
        className="pulex-tab-context-menu"
        restoreFocusRef={contextRestoreRef}
        onClose={() => setContextMenu(null)}
        items={contextMenuItems}
      />
    </div>
  );
};
