import * as React from "react";
import * as Immutable from "immutable";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FilterExp, RawSqlRelExp } from "reltab";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import { getRecentlyClosedTabs } from "../actions/tabHistory";
import {
  addFilesToActiveProject,
  addFolderToActiveProject,
  closeActiveTab,
  closeCommandPalette,
  duplicateActiveTab,
  isCommandPaletteOpen,
  newTab,
  openAboutDialog,
  openExportDialog,
  openFeedback,
  openSampleDataset,
  reloadCurrentFile,
  reopenClosedTab,
  saveWorkspaceAs,
  subscribeCommandPalette,
  toggleSidebar,
} from "../appCommands";
import { toggleHintOverlay, toggleKeymapOverlay } from "../keyboardNav";
import {
  checkPresetSchemaCompatibility,
  getAllFilterPresets,
} from "../utils/filterPresets";
import { TuiModalShell } from "./TuiModalShell";

export interface CommandPaletteProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  onToggleFilter?: () => void;
  onJumpToColumn?: (colId: string) => void;
}

interface PaletteOption {
  id: string;
  groupId: "omni" | "presets" | "columns" | "tabs" | "commands";
  label: string;
  detail?: string;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface PaletteGroup {
  id: PaletteOption["groupId"];
  title: string;
  options: PaletteOption[];
}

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

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  appState,
  stateRef,
  onToggleFilter,
  onJumpToColumn,
}) => {
  const [storeOpen, setStoreOpen] = useState<boolean>(() =>
    isCommandPaletteOpen()
  );
  const [query, setQuery] = useState<string>("");
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setStoreOpen(isCommandPaletteOpen());
    return subscribeCommandPalette((open) => {
      setStoreOpen(open);
    });
  }, []);

  const isOpen = storeOpen || Boolean(appState.commandPaletteOpen);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [isOpen]);

  const handleClose = useCallback(() => {
    closeCommandPalette(stateRef);
  }, [stateRef]);

  const tabs = readTabsFromState(appState);
  const activeTabId = readActiveTabIdFromState(appState);
  const activeTab = activeTabId
    ? tabs.find((t) => t.tabId === activeTabId) || null
    : null;
  const viewState = activeTab ? activeTab.viewState : appState.viewState;
  const schema = viewState?.baseSchema || null;
  const hasTable = Boolean(viewState && viewState.dataView);

  const commandModeOnly = query.trimStart().startsWith(">");
  const normalizedQuery = (
    commandModeOnly ? query.trimStart().slice(1) : query
  )
    .trim()
    .toLowerCase();

  const groups: PaletteGroup[] = useMemo(() => {
    const out: PaletteGroup[] = [];
    const schemaCols = schema ? schema.columns : [];

    // 1. Omni-Search in active table
    if (!commandModeOnly && hasTable) {
      const searchVal = query.trim();
      const omniOptions: PaletteOption[] = [];
      if (searchVal.length > 0) {
        omniOptions.push({
          id: "pulex-pal-omni-apply",
          groupId: "omni",
          label: `Search "${searchVal}" in active table`,
          detail: "Omni-search across visible columns",
          shortcut: "Enter",
          onSelect: () => actions.setOmniSearch(searchVal, stateRef),
        });
      }
      if (viewState?.viewParams?.omniSearch) {
        omniOptions.push({
          id: "pulex-pal-omni-clear",
          groupId: "omni",
          label: `Clear active omni-search ("${viewState.viewParams.omniSearch}")`,
          detail: "Reset table text search",
          onSelect: () => actions.setOmniSearch("", stateRef),
        });
      }
      if (omniOptions.length > 0) {
        out.push({
          id: "omni",
          title: "Omni-Search in active table",
          options: omniOptions,
        });
      }
    }

    // 2. Saved filter presets
    if (!commandModeOnly && hasTable) {
      const presets = getAllFilterPresets();
      const matchedPresets = presets
        .filter(
          (p) =>
            !normalizedQuery ||
            p.name.toLowerCase().includes(normalizedQuery) ||
            p.sql.toLowerCase().includes(normalizedQuery) ||
            (p.description || "").toLowerCase().includes(normalizedQuery)
        )
        .slice(0, 6)
        .map((preset): PaletteOption => {
          const compat = checkPresetSchemaCompatibility(preset, schema);
          return {
            id: `pulex-pal-preset-${preset.id}`,
            groupId: "presets",
            label: preset.name,
            detail: compat.compatible
              ? preset.sql
              : `Missing columns: ${compat.missingCols.join(", ")}`,
            disabled: !compat.compatible,
            onSelect: () => {
              if (!compat.compatible) return;
              const fe = new FilterExp("AND", [new RawSqlRelExp(preset.sql)]);
              actions.setFilter(fe, stateRef);
            },
          };
        });
      if (matchedPresets.length > 0) {
        out.push({
          id: "presets",
          title: "Saved filter presets",
          options: matchedPresets,
        });
      }
    }

    // 3. Jump to column
    if (!commandModeOnly && schemaCols.length > 0) {
      const matchedCols = schemaCols
        .filter((col) => {
          const display = schema?.displayName(col) || col;
          return (
            !normalizedQuery ||
            col.toLowerCase().includes(normalizedQuery) ||
            display.toLowerCase().includes(normalizedQuery)
          );
        })
        .slice(0, 8)
        .map((col): PaletteOption => {
          const display = schema?.displayName(col) || col;
          return {
            id: `pulex-pal-col-${col}`,
            groupId: "columns",
            label: display !== col ? `${display} (${col})` : col,
            detail: "Scroll column into view",
            onSelect: () => {
              onJumpToColumn?.(col);
              try {
                if (typeof window !== "undefined") {
                  window.dispatchEvent(
                    new CustomEvent("pulex:jump-to-column", {
                      detail: { colId: col },
                    })
                  );
                }
              } catch {
                // ignore
              }
            },
          };
        });
      if (matchedCols.length > 0) {
        out.push({
          id: "columns",
          title: "Jump to column",
          options: matchedCols,
        });
      }
    }

    // 4. Switch or reopen tabs
    if (!commandModeOnly) {
      const tabOptions: PaletteOption[] = [];
      tabs.forEach((tab) => {
        const title =
          tab.title ||
          (tab.canonicalPath
            ? tab.canonicalPath.split(/[\\/]/).pop() || tab.tabId
            : "Tab");
        if (
          !normalizedQuery ||
          title.toLowerCase().includes(normalizedQuery) ||
          (tab.canonicalPath || "").toLowerCase().includes(normalizedQuery)
        ) {
          tabOptions.push({
            id: `pulex-pal-tab-${tab.tabId}`,
            groupId: "tabs",
            label: title,
            detail: tab.tabId === activeTabId ? "Active tab" : "Switch to tab",
            onSelect: () => {
              if (tab.tabId !== activeTabId) {
                actions.switchTab(tab.tabId, stateRef);
              }
            },
          });
        }
      });
      const closed = getRecentlyClosedTabs();
      for (const snap of closed.slice(0, 3)) {
        const label = snap.label || snap.canonicalPath || "Closed tab";
        if (!normalizedQuery || label.toLowerCase().includes(normalizedQuery)) {
          tabOptions.push({
            id: `pulex-pal-reopen-${snap.tabId || snap.closedAtMs}`,
            groupId: "tabs",
            label: `Reopen: ${label}`,
            detail: "Recently closed tab",
            shortcut: "Ctrl+Shift+T",
            onSelect: () => {
              reopenClosedTab(stateRef);
            },
          });
        }
      }
      if (tabOptions.length > 0) {
        out.push({
          id: "tabs",
          title: "Switch or reopen tabs",
          options: tabOptions.slice(0, 8),
        });
      }
    }

    // 5. Commands
    const allCommands: PaletteOption[] = [
      {
        id: "pulex-pal-cmd-new-tab",
        groupId: "commands",
        label: "New tab",
        shortcut: "Ctrl+T",
        onSelect: () => newTab(stateRef),
      },
      {
        id: "pulex-pal-cmd-dup-tab",
        groupId: "commands",
        label: "Duplicate active tab",
        shortcut: "Ctrl+Shift+D",
        onSelect: () => duplicateActiveTab(stateRef),
      },
      {
        id: "pulex-pal-cmd-close-tab",
        groupId: "commands",
        label: "Close active tab",
        shortcut: "Ctrl+W",
        onSelect: () => closeActiveTab(stateRef),
      },
      {
        id: "pulex-pal-cmd-reopen-tab",
        groupId: "commands",
        label: "Reopen closed tab",
        shortcut: "Ctrl+Shift+T",
        onSelect: () => reopenClosedTab(stateRef),
      },
      {
        id: "pulex-pal-cmd-toggle-filter",
        groupId: "commands",
        label: "Toggle filter drawer",
        shortcut: "Ctrl+F",
        onSelect: () => onToggleFilter?.(),
      },
      {
        id: "pulex-pal-cmd-toggle-parse",
        groupId: "commands",
        label: "Open Parse & Extract builder",
        shortcut: "3",
        onSelect: () => actions.setActivity("Parse", stateRef),
      },
      {
        id: "pulex-pal-cmd-toggle-sidebar",
        groupId: "commands",
        label: "Toggle workspace sidebar",
        shortcut: "Ctrl+B",
        onSelect: () => toggleSidebar(stateRef),
      },
      {
        id: "pulex-pal-cmd-export",
        groupId: "commands",
        label: "Export current view",
        onSelect: () => openExportDialog(stateRef),
      },
      {
        id: "pulex-pal-cmd-add-files",
        groupId: "commands",
        label: "Add files to active project",
        onSelect: () => addFilesToActiveProject(stateRef),
      },
      {
        id: "pulex-pal-cmd-add-folder",
        groupId: "commands",
        label: "Add folder to active project",
        onSelect: () => addFolderToActiveProject(stateRef),
      },
      {
        id: "pulex-pal-cmd-sample",
        groupId: "commands",
        label: "Open sample dataset",
        onSelect: () => openSampleDataset(stateRef),
      },
      {
        id: "pulex-pal-cmd-save-ws",
        groupId: "commands",
        label: "Save workspace as...",
        shortcut: "Ctrl+Shift+S",
        onSelect: () => saveWorkspaceAs(stateRef),
      },
      {
        id: "pulex-pal-cmd-reload",
        groupId: "commands",
        label: "Reload current file",
        shortcut: "F5",
        onSelect: () => reloadCurrentFile(stateRef),
      },
      {
        id: "pulex-pal-cmd-keymap",
        groupId: "commands",
        label: "Show keyboard shortcuts",
        shortcut: "?",
        onSelect: () => toggleKeymapOverlay(),
      },
      {
        id: "pulex-pal-cmd-hints",
        groupId: "commands",
        label: "Toggle spatial key hints",
        shortcut: "f",
        onSelect: () => toggleHintOverlay(),
      },
      {
        id: "pulex-pal-cmd-about",
        groupId: "commands",
        label: "About Pulex",
        onSelect: () => openAboutDialog(),
      },
      {
        id: "pulex-pal-cmd-feedback",
        groupId: "commands",
        label: "Send feedback / Report issue",
        onSelect: () => openFeedback(),
      },
    ];

    const matchedCommands = allCommands.filter(
      (cmd) =>
        !normalizedQuery ||
        cmd.label.toLowerCase().includes(normalizedQuery) ||
        (cmd.shortcut || "").toLowerCase().includes(normalizedQuery)
    );
    if (matchedCommands.length > 0) {
      out.push({
        id: "commands",
        title: "Commands",
        options: matchedCommands,
      });
    }

    return out;
  }, [
    commandModeOnly,
    hasTable,
    query,
    normalizedQuery,
    viewState,
    schema,
    tabs,
    activeTabId,
    stateRef,
    onToggleFilter,
    onJumpToColumn,
  ]);

  const flatOptions = useMemo(() => {
    const items: PaletteOption[] = [];
    for (const g of groups) {
      for (const opt of g.options) {
        items.push(opt);
      }
    }
    return items;
  }, [groups]);

  const clampedIndex =
    flatOptions.length === 0
      ? -1
      : Math.max(0, Math.min(activeIndex, flatOptions.length - 1));
  const activeOption = clampedIndex >= 0 ? flatOptions[clampedIndex] : null;

  const executeOption = useCallback(
    (opt: PaletteOption | null) => {
      if (!opt || opt.disabled) return;
      handleClose();
      opt.onSelect();
    },
    [handleClose]
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (flatOptions.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatOptions.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flatOptions.length > 0) {
        setActiveIndex(
          (prev) => (prev - 1 + flatOptions.length) % flatOptions.length
        );
      }
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      if (flatOptions.length > 0) {
        setActiveIndex(flatOptions.length - 1);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeOption && !activeOption.disabled) {
        executeOption(activeOption);
      } else if (hasTable && query.trim() && !commandModeOnly) {
        handleClose();
        actions.setOmniSearch(query.trim(), stateRef);
      }
    }
  };

  let runningIndex = -1;

  return (
    <TuiModalShell
      isOpen={isOpen}
      onClose={handleClose}
      title="Command palette"
      showHeader={false}
      className="pulex-command-palette-overlay"
      dialogClassName="pulex-command-palette-dialog"
      initialFocusRef={inputRef}
    >
      <div className="pulex-command-palette">
        <div className="pulex-palette-search-wrap">
          <input
            ref={inputRef}
            type="text"
            className="bp4-input pulex-palette-input"
            role="combobox"
            aria-expanded={true}
            aria-autocomplete="list"
            aria-controls="pulex-cmd-listbox"
            aria-activedescendant={activeOption ? activeOption.id : undefined}
            aria-label="Command palette and search"
            placeholder="Omni-search active table, jump to column, switch tab, or type > command..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
          />
        </div>

        <div className="sr-only" role="status" aria-live="polite">
          {flatOptions.length}{" "}
          {flatOptions.length === 1 ? "result" : "results"} available
        </div>

        <div
          id="pulex-cmd-listbox"
          className="pulex-palette-listbox"
          role="listbox"
          aria-label="Command palette results"
        >
          {groups.length === 0 ? (
            <div className="pulex-palette-empty">
              No matching commands, columns, or tabs.
            </div>
          ) : (
            groups.map((group) => {
              const groupTitleId = `pulex-pal-group-${group.id}`;
              return (
                <div
                  key={group.id}
                  className="pulex-palette-group"
                  role="group"
                  aria-labelledby={groupTitleId}
                >
                  <div
                    id={groupTitleId}
                    className="pulex-palette-group-title"
                  >
                    {group.title}
                  </div>
                  {group.options.map((opt) => {
                    runningIndex += 1;
                    const optionIdx = runningIndex;
                    const isSelected = optionIdx === clampedIndex;
                    return (
                      <div
                        key={opt.id}
                        id={opt.id}
                        role="option"
                        aria-selected={isSelected}
                        aria-disabled={opt.disabled ? true : undefined}
                        className={
                          "pulex-palette-option" +
                          (isSelected ? " is-active" : "") +
                          (opt.disabled ? " is-disabled" : "")
                        }
                        onMouseEnter={() => setActiveIndex(optionIdx)}
                        onClick={() => executeOption(opt)}
                      >
                        <div className="pulex-palette-option-main">
                          <span className="pulex-palette-option-label">
                            {opt.label}
                          </span>
                          {opt.detail && (
                            <span className="pulex-palette-option-detail">
                              {opt.detail}
                            </span>
                          )}
                        </div>
                        {opt.shortcut && (
                          <kbd className="pulex-palette-option-shortcut">
                            {opt.shortcut}
                          </kbd>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </div>
    </TuiModalShell>
  );
};
