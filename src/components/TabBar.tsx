import * as React from "react";
import { useEffect, useRef, useState } from "react";
import * as Immutable from "immutable";
import { Icon, Intent, Menu, MenuDivider, MenuItem, Spinner } from "@blueprintjs/core";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import { getFileFormatIcon } from "./ProjectFilesTable";
import { KeyBadge } from "./KeyBadge";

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
  const dragTabIdRef = useRef<string | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(
    null
  );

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

  useEffect(() => {
    if (!contextMenu || typeof window === "undefined") return;
    const closeMenu = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setContextMenu(null);
      }
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("contextmenu", closeMenu);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", closeMenu);
    window.addEventListener("scroll", closeMenu, { capture: true });
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("contextmenu", closeMenu);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", closeMenu);
      window.removeEventListener("scroll", closeMenu, { capture: true });
    };
  }, [contextMenu]);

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

  const menuLeft =
    contextMenu && typeof window !== "undefined"
      ? Math.max(8, Math.min(contextMenu.x, (window.innerWidth || 1024) - 210))
      : contextMenu?.x ?? 0;
  const menuTop =
    contextMenu && typeof window !== "undefined"
      ? Math.max(8, Math.min(contextMenu.y, (window.innerHeight || 768) - 210))
      : contextMenu?.y ?? 0;

  return (
    <div className="pulex-tab-bar" data-pulex-group="data">
      <div
        className="pulex-tab-list"
        role="tablist"
        aria-orientation="horizontal"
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

          const itemClasses = ["pulex-tab-item"];
          if (isActive) itemClasses.push("is-active");
          if (draggingTabId === tab.tabId) itemClasses.push("is-dragging");
          if (dropTarget?.tabId === tab.tabId) {
            itemClasses.push(
              dropTarget.position === "before"
                ? "is-drop-before"
                : "is-drop-after"
            );
          }

          return (
            <div
              key={tab.tabId}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              data-tab-id={tab.tabId}
              draggable={true}
              className={itemClasses.join(" ")}
              onClick={() => {
                onBeforeTabSwitch?.();
                void tabActions.switchTab(tab.tabId, stateRef);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onBeforeTabSwitch?.();
                  void tabActions.switchTab(tab.tabId, stateRef);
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

              <button
                type="button"
                className="pulex-tab-close-btn"
                aria-label={`Close ${tab.title}`}
                title="Close Tab (Ctrl+W)"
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
        aria-label="New Tab"
        title="New Tab (Ctrl+T)"
        onClick={() => {
          onBeforeTabSwitch?.();
          void tabActions.openEmptyTab(stateRef);
        }}
      >
        <Icon icon="plus" size={13} />
        <KeyBadge keys="Ctrl+T" group="data" scope="landmark" />
      </button>

      {contextMenu && contextTab && (
        <div
          className="pulex-tab-context-menu"
          style={{
            position: "fixed",
            left: menuLeft,
            top: menuTop,
            zIndex: 2400,
          }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Menu className="bp4-elevation-3">
            <MenuItem
              icon="duplicate"
              text="Duplicate Tab"
              onClick={() => {
                const tid = contextTab.tabId;
                setContextMenu(null);
                onBeforeTabSwitch?.();
                void tabActions.duplicateTab(tid, stateRef);
              }}
            />
            <MenuItem
              icon="refresh"
              text="Reload File"
              disabled={!contextTab.dsPath}
              onClick={() => {
                const tid = contextTab.tabId;
                setContextMenu(null);
                void tabActions.reopenCurrentView(stateRef, tid);
              }}
            />
            <MenuDivider />
            <MenuItem
              icon="cross"
              text="Close"
              onClick={() => {
                const tid = contextTab.tabId;
                setContextMenu(null);
                void tabActions.closeTab(tid, stateRef);
              }}
            />
            <MenuItem
              icon="exclude-row"
              text="Close Others"
              disabled={tabs.size <= 1}
              onClick={() => {
                const tid = contextTab.tabId;
                setContextMenu(null);
                void tabActions.closeOtherTabs(tid, stateRef);
              }}
            />
            <MenuItem
              icon="arrow-right"
              text="Close Tabs to the Right"
              disabled={contextTabIdx < 0 || contextTabIdx >= tabs.size - 1}
              onClick={() => {
                const tid = contextTab.tabId;
                setContextMenu(null);
                void tabActions.closeTabsToRight(tid, stateRef);
              }}
            />
          </Menu>
        </div>
      )}
    </div>
  );
};
