import * as React from "react";
import { useEffect, useRef, useState } from "react";
import * as Immutable from "immutable";
import {
  Icon,
  IconName,
  Menu,
  MenuDivider,
  MenuItem,
} from "@blueprintjs/core";
import { mutableGet, StateRef } from "oneref";
import { AppState } from "../AppState";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import { Activity } from "./defs";
import { Sidebar } from "./Sidebar";
import {
  getInterfaceDensity,
  getKeyBadgeMode,
  InterfaceDensity,
  isReduceMotionEnabled,
  isSingleKeyShortcutsEnabled,
  KeyBadgeMode,
  registerZoneActions,
  setInterfaceDensity,
  setReduceMotionEnabled,
  setSingleKeyShortcutsEnabled,
  subscribeInterfaceDensity,
  subscribeKeyBadgeMode,
  subscribeReduceMotion,
  subscribeSingleKeyShortcuts,
  toggleKeyBadgeVisibility,
  TUI_KEYMAP_SECTIONS,
} from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";
import { useToadTheme } from "../toadTheme";
import { SunIcon } from "./icons/SunIcon";
import {
  getRecentlyClosedTabs,
  subscribeClosedTabHistory,
} from "../actions/tabHistory";
import {
  addFilesToActiveProject,
  addFolderToActiveProject,
  closeActiveTab,
  duplicateActiveTab,
  getZoomPercent,
  newTab,
  openAboutDialog,
  openExportDialog,
  openFeedback,
  openQuickStart,
  openSampleDataset,
  quitApp,
  reloadCurrentFile,
  reopenClosedTab,
  saveWorkspaceAs,
  subscribeZoom,
  toggleShowHiddenCols,
  toggleSidebar,
  zoomIn,
  zoomOut,
  zoomReset,
} from "../appCommands";

export type SettingsTabId = "file" | "view" | "help";

export interface SettingsMenuProps {
  expanded?: boolean;
  activity: Activity;
  appState?: AppState;
  stateRef: StateRef<AppState>;
  defaultTab?: SettingsTabId;
}

export const SETTINGS_TABS: ReadonlyArray<{
  id: SettingsTabId;
  label: string;
  icon: IconName;
}> = [
  { id: "file", label: "File", icon: "document" },
  { id: "view", label: "View", icon: "eye-open" },
  { id: "help", label: "Help", icon: "help" },
];

export const SettingsMenu: React.FC<SettingsMenuProps> = ({
  expanded,
  activity,
  appState,
  stateRef,
  defaultTab,
}) => {
  const [theme, toggleTheme] = useToadTheme();
  const [zoomPercent, setZoomPercent] = useState<number>(() => getZoomPercent());
  const [badgeMode, setBadgeMode] = useState<KeyBadgeMode>(() => getKeyBadgeMode());
  const [singleKeyEnabled, setSingleKeyEnabledState] = useState<boolean>(() =>
    isSingleKeyShortcutsEnabled()
  );
  const [interfaceDensity, setInterfaceDensityState] = useState<InterfaceDensity>(
    () => getInterfaceDensity()
  );
  const [reduceMotion, setReduceMotionState] = useState<boolean>(() =>
    isReduceMotionEnabled()
  );
  const [closedTabCount, setClosedTabCount] = useState<number>(
    () => getRecentlyClosedTabs().length
  );
  const [activeTab, setActiveTab] = useState<SettingsTabId>(
    defaultTab ?? "file"
  );
  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>(
    {}
  );

  useEffect(() => {
    setZoomPercent(getZoomPercent());
    return subscribeZoom((_zoom, percent) => {
      setZoomPercent(percent);
    });
  }, []);

  useEffect(() => {
    setBadgeMode(getKeyBadgeMode());
    return subscribeKeyBadgeMode((nextMode) => {
      setBadgeMode(nextMode);
    });
  }, []);

  useEffect(() => {
    setSingleKeyEnabledState(isSingleKeyShortcutsEnabled());
    const unsubSingle = subscribeSingleKeyShortcuts(setSingleKeyEnabledState);
    setInterfaceDensityState(getInterfaceDensity());
    const unsubDensity = subscribeInterfaceDensity(setInterfaceDensityState);
    setReduceMotionState(isReduceMotionEnabled());
    const unsubMotion = subscribeReduceMotion(setReduceMotionState);
    setClosedTabCount(getRecentlyClosedTabs().length);
    const unsubHistory = subscribeClosedTabHistory((hist) => {
      setClosedTabCount(hist.length);
    });
    return () => {
      unsubSingle();
      unsubDensity();
      unsubMotion();
      unsubHistory();
    };
  }, []);

  const effectiveState = appState ?? mutableGet(stateRef);
  const typedEffectiveState = effectiveState as unknown as AppStateWithTabs;
  const rawTabs =
    typedEffectiveState.tabs ??
    (effectiveState as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  const tabsList = Immutable.List.isList(rawTabs)
    ? (rawTabs as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
  const currentActiveTabId =
    typedEffectiveState.activeTabId !== undefined
      ? typedEffectiveState.activeTabId
      : (((effectiveState as unknown as { get?: (k: string) => unknown }).get?.(
          "activeTabId"
        ) as string | null) ?? null);
  const currentActiveTab = currentActiveTabId
    ? tabsList.find((t) => t.tabId === currentActiveTabId) ?? null
    : null;
  const effectiveViewState = currentActiveTab
    ? currentActiveTab.viewState
    : effectiveState.viewState;
  const hasDsPath = Boolean(
    currentActiveTab?.dsPath ?? effectiveViewState?.dsPath
  );
  const hasDataView = Boolean(effectiveViewState?.dataView);
  const hasViewState = Boolean(effectiveViewState);
  const showHiddenCols = Boolean(
    effectiveViewState?.viewParams?.showHiddenCols
  );
  const isExpanded = expanded ?? activity === "Settings";

  const activeTabMeta =
    SETTINGS_TABS.find((tab) => tab.id === activeTab) ?? SETTINGS_TABS[0];

  const activateTabAtIndex = (index: number) => {
    const clampedIndex =
      ((index % SETTINGS_TABS.length) + SETTINGS_TABS.length) %
      SETTINGS_TABS.length;
    const nextTab = SETTINGS_TABS[clampedIndex];
    setActiveTab(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  };

  const activeTabRef = useRef<SettingsTabId>(activeTab);
  activeTabRef.current = activeTab;
  const activateTabAtIndexRef = useRef(activateTabAtIndex);
  activateTabAtIndexRef.current = activateTabAtIndex;

  useEffect(() => {
    if (!isExpanded) return;
    return registerZoneActions("settings", {
      b: () => {
        toggleKeyBadgeVisibility();
        return true;
      },
      q: () => {
        void quitApp(stateRef);
        return true;
      },
      arrowleft: () => {
        const curIdx = SETTINGS_TABS.findIndex(
          (tab) => tab.id === activeTabRef.current
        );
        const idx = curIdx >= 0 ? curIdx : 0;
        activateTabAtIndexRef.current(idx - 1);
        return true;
      },
      arrowright: () => {
        const curIdx = SETTINGS_TABS.findIndex(
          (tab) => tab.id === activeTabRef.current
        );
        const idx = curIdx >= 0 ? curIdx : 0;
        activateTabAtIndexRef.current(idx + 1);
        return true;
      },
    });
  }, [isExpanded, stateRef]);

  const handleTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    const idx = currentIndex >= 0 ? currentIndex : 0;

    if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      activateTabAtIndex(idx + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      activateTabAtIndex(idx - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      activateTabAtIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      activateTabAtIndex(SETTINGS_TABS.length - 1);
    }
  };

  const renderMenuItems = () => {
    switch (activeTab) {
      case "file":
        return (
          <>
            <MenuItem
              icon="plus"
              text="New tab"
              label="Ctrl+T"
              onClick={() => void newTab(stateRef)}
            />
            <MenuItem
              icon="duplicate"
              text="Duplicate active tab"
              label="Ctrl+Shift+D"
              disabled={!currentActiveTab}
              onClick={() => void duplicateActiveTab(stateRef)}
            />
            <MenuItem
              icon="undo"
              text="Reopen closed tab"
              label="Ctrl+Shift+T"
              disabled={
                closedTabCount === 0 &&
                !(effectiveState.recentlyClosedTabs?.size > 0)
              }
              onClick={() => void reopenClosedTab(stateRef)}
            />
            <MenuItem
              icon="cross"
              text="Close active tab"
              label="Ctrl+W"
              disabled={!currentActiveTab}
              onClick={() => void closeActiveTab(stateRef)}
            />
            <MenuDivider />
            <MenuItem
              icon="document-open"
              text="Add files to active project..."
              label="Ctrl+O"
              onClick={() => void addFilesToActiveProject(stateRef)}
            />
            <MenuItem
              icon="folder-open"
              text="Add folder to active project..."
              label="Ctrl+Shift+O"
              onClick={() => void addFolderToActiveProject(stateRef)}
            />
            <MenuItem
              icon="refresh"
              text="Reload current file"
              label="Ctrl+R / F5"
              disabled={!hasDsPath}
              onClick={() => void reloadCurrentFile(stateRef)}
            />
            <MenuDivider />
            <MenuItem
              icon="floppy-disk"
              text="Save as..."
              label="Ctrl+Shift+S"
              onClick={() => void saveWorkspaceAs(stateRef)}
            />
            <MenuItem
              icon="export"
              text="Export..."
              disabled={!hasDataView}
              onClick={() => openExportDialog(stateRef)}
            />
          </>
        );
      case "view":
        return (
          <>
            <MenuItem
              icon="zoom-in"
              text="Zoom in"
              label="Ctrl+="
              onClick={() => void zoomIn()}
            />
            <MenuItem
              icon="zoom-out"
              text="Zoom out"
              label="Ctrl+-"
              onClick={() => void zoomOut()}
            />
            <MenuItem
              icon="reset"
              text={`Zoom reset (${zoomPercent}%)`}
              label="Ctrl+0"
              disabled={zoomPercent === 100}
              onClick={() => void zoomReset()}
            />
            <MenuDivider />
            <MenuItem
              icon={activity === "DataSource" ? "tick" : "blank"}
              text="Toggle workspace sidebar"
              label="Ctrl+B"
              onClick={() => void toggleSidebar(stateRef)}
            />
            <MenuItem
              icon={showHiddenCols ? "tick" : "blank"}
              text="Show hidden columns"
              label="Ctrl+Shift+H"
              disabled={!hasViewState}
              onClick={() => toggleShowHiddenCols(stateRef)}
            />
            <MenuDivider />
            <MenuItem
              role="menuitemcheckbox"
              icon={singleKeyEnabled ? "tick" : "blank"}
              text="Single-key shortcuts"
              label={singleKeyEnabled ? "On" : "Off"}
              aria-checked={singleKeyEnabled}
              onClick={() => setSingleKeyShortcutsEnabled(!singleKeyEnabled)}
            />
            <MenuItem
              role="menuitemcheckbox"
              icon={interfaceDensity === "comfortable" ? "tick" : "blank"}
              text="Interface density"
              label={
                interfaceDensity === "comfortable"
                  ? "Comfortable (AAA 44px)"
                  : "Compact"
              }
              aria-checked={interfaceDensity === "comfortable"}
              onClick={() =>
                setInterfaceDensity(
                  interfaceDensity === "comfortable" ? "compact" : "comfortable"
                )
              }
            />
            <MenuItem
              role="menuitemcheckbox"
              icon={reduceMotion ? "tick" : "blank"}
              text="Reduce motion"
              label={reduceMotion ? "On" : "Off"}
              aria-checked={reduceMotion}
              onClick={() => setReduceMotionEnabled(!reduceMotion)}
            />
          </>
        );
      case "help":
        return (
          <>
            <MenuItem
              icon="book"
              text="Quick start guide"
              onClick={() => void openQuickStart(stateRef)}
            />
            <MenuItem
              icon="database"
              text="Open sample dataset"
              onClick={() => void openSampleDataset(stateRef)}
            />
            <MenuItem
              icon="issue"
              text="Send feedback / bug reports"
              onClick={() => void openFeedback()}
            />
            <MenuDivider />
            <MenuItem
              icon="info-sign"
              text="About Pulex"
              onClick={() => openAboutDialog()}
            />
          </>
        );
    }
  };

  return (
    <Sidebar
      expanded={isExpanded}
      zone="settings"
      className="pulex-settings-sidebar-shell"
    >
      <div className="pulex-settings-panel">
        <div className="pulex-settings-header">
          <span className="pulex-settings-header-title">Settings</span>
          <div className="pulex-settings-header-meta">
            <KeyBadge keys="←/→" group="system" scope="local" zone="settings" />
            <span className="pulex-settings-header-tab">
              {activeTabMeta.label}
            </span>
          </div>
        </div>
        <div
          className="pulex-settings-tui-guide"
          role="region"
          aria-label="TUI keyboard triggers"
        >
          <div className="pulex-tui-guide-header pulex-settings-tui-guide-header">
            <div className="pulex-tui-guide-header-text">
              <span className="pulex-tui-guide-title">TUI Keyboard Triggers</span>
              <span className="pulex-tui-guide-subtitle">
                Normal mode &amp; Alt shortcuts
              </span>
            </div>
          </div>
          <div className="pulex-tui-guide-sections">
            {TUI_KEYMAP_SECTIONS.map((section) => (
              <div
                key={section.id}
                className={`pulex-tui-guide-section pulex-tui-guide-group-${section.group}`}
              >
                <div className="pulex-tui-guide-section-title">
                  {section.title}
                </div>
                <div className="pulex-tui-guide-list">
                  {section.items.map((item) => (
                    <div key={item.keys} className="pulex-tui-guide-row">
                      <kbd className="pulex-tui-guide-kbd">{item.keys}</kbd>
                      <span className="pulex-tui-guide-desc">
                        {item.description}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div
          className="pulex-settings-content"
          role="tabpanel"
          id={`pulex-settings-tabpanel-${activeTab}`}
          aria-labelledby={`pulex-settings-tab-${activeTab}`}
        >
          <Menu className="pulex-settings-menu">{renderMenuItems()}</Menu>
        </div>
        <div className="pulex-settings-bottom">
          <div
            className="pulex-settings-tabs"
            role="tablist"
            aria-orientation="horizontal"
            aria-label="Settings sections"
            onKeyDown={handleTabListKeyDown}
          >
            {SETTINGS_TABS.map((tab) => {
              const isActive = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`pulex-settings-tab-${tab.id}`}
                  aria-selected={isActive}
                  aria-controls={`pulex-settings-tabpanel-${tab.id}`}
                  tabIndex={isActive ? 0 : -1}
                  data-settings-tab={tab.id}
                  className={`pulex-settings-tab${isActive ? " is-active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <Icon
                    icon={tab.icon}
                    size={14}
                    className="pulex-settings-tab-icon"
                  />
                  <span className="pulex-settings-tab-label">{tab.label}</span>
                </button>
              );
            })}
          </div>
          <div className="pulex-settings-actions">
            <div className="pulex-settings-actions-left">
              <div className="pulex-settings-action-item">
                <button
                  type="button"
                  className="pulex-settings-action-btn pulex-settings-theme-btn"
                  aria-label={
                    theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
                  }
                  title={
                    theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
                  }
                  onClick={toggleTheme}
                >
                  {theme === "dark" ? (
                    <SunIcon size={15} />
                  ) : (
                    <Icon icon="moon" size={15} />
                  )}
                </button>
                <KeyBadge keys="t" group="system" scope="local" zone="settings" />
              </div>
              {(() => {
                const isTriggersVisible = badgeMode !== "hidden";
                const triggersLabel = isTriggersVisible
                  ? "Hide TUI Triggers (b)"
                  : "Show TUI Triggers (b)";
                return (
                  <div className="pulex-settings-action-item">
                    <button
                      type="button"
                      className={`pulex-settings-action-btn pulex-settings-triggers-btn${
                        isTriggersVisible ? " is-active" : ""
                      }`}
                      aria-pressed={isTriggersVisible}
                      aria-label={triggersLabel}
                      title={triggersLabel}
                      onClick={() => toggleKeyBadgeVisibility()}
                    >
                      <Icon
                        icon={isTriggersVisible ? "eye-open" : "eye-off"}
                        size={15}
                      />
                    </button>
                    <KeyBadge keys="b" group="system" scope="local" zone="settings" />
                  </div>
                );
              })()}
            </div>
            <div className="pulex-settings-action-item">
              <KeyBadge keys="q" group="system" scope="local" zone="settings" />
              <button
                type="button"
                className="pulex-settings-action-btn pulex-settings-quit-btn"
                aria-label="Quit"
                title="Quit (Alt+F4)"
                onClick={() => void quitApp(stateRef)}
              >
                <Icon icon="power" size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </Sidebar>
  );
};
