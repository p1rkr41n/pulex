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
  openQuickStart,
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
  badge?: string;
  badgeTone?: "data" | "transform" | "muted";
  monoLabel?: boolean;
  monoDetail?: boolean;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface PaletteGroup {
  id: PaletteOption["groupId"];
  title: string;
  options: PaletteOption[];
}

function getGroupTone(
  groupId: PaletteOption["groupId"]
): "data" | "transform" | "system" {
  if (groupId === "presets") return "transform";
  if (groupId === "commands") return "system";
  return "data";
}

function renderGroupIcon(groupId: PaletteOption["groupId"]): React.ReactNode {
  const toneClass = `pulex-palette-option-icon is-group-${getGroupTone(groupId)}`;
  switch (groupId) {
    case "omni":
      return (
        <span className={toneClass} aria-hidden="true">
          <svg
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" />
          </svg>
        </span>
      );
    case "presets":
      return (
        <span className={toneClass} aria-hidden="true">
          <svg
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            <path d="M2.5 3.5h11L9.5 8.5v4l-3 1.5V8.5L2.5 3.5z" />
          </svg>
        </span>
      );
    case "columns":
      return (
        <span className={toneClass} aria-hidden="true">
          <svg
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
            <path d="M6.2 3v10M9.8 3v10" />
          </svg>
        </span>
      );
    case "tabs":
      return (
        <span className={toneClass} aria-hidden="true">
          <svg
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            <path d="M3 3.5A1.5 1.5 0 0 1 4.5 2h4l4 4v6.5A1.5 1.5 0 0 1 11 14H4.5A1.5 1.5 0 0 1 3 12.5v-9z" />
            <path d="M8.5 2v4h4" />
          </svg>
        </span>
      );
    case "commands":
    default:
      return (
        <span className={toneClass} aria-hidden="true">
          <svg
            width={14}
            height={14}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            <path d="M3.5 5l3 3-3 3" />
            <path d="M8 11h4.5" />
          </svg>
        </span>
      );
  }
}

function renderHighlightedText(
  text: string,
  needle: string
): React.ReactNode {
  const cleanNeedle = needle.trim();
  if (!cleanNeedle || !text) {
    return text;
  }
  const lowerText = text.toLowerCase();
  const lowerNeedle = cleanNeedle.toLowerCase();
  const firstIdx = lowerText.indexOf(lowerNeedle);
  if (firstIdx < 0) {
    return text;
  }
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let idx = firstIdx;
  let matchKey = 0;
  while (idx >= 0) {
    if (idx > cursor) {
      parts.push(text.slice(cursor, idx));
    }
    const end = idx + cleanNeedle.length;
    parts.push(
      <mark key={`m-${matchKey++}`} className="pulex-palette-match">
        {text.slice(idx, end)}
      </mark>
    );
    cursor = end;
    idx = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return <>{parts}</>;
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
    let deferredPresetsGroup: PaletteGroup | null = null;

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

    // 2. Saved filter presets (compatible first; defer all-incompatible group when unfiltered)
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
              : preset.description || undefined,
            badge: compat.compatible
              ? undefined
              : `Missing: ${compat.missingCols.join(", ")}`,
            badgeTone: compat.compatible ? undefined : "muted",
            monoDetail: compat.compatible,
            disabled: !compat.compatible,
            onSelect: () => {
              if (!compat.compatible) return;
              const fe = new FilterExp("AND", [new RawSqlRelExp(preset.sql)]);
              actions.setFilter(fe, stateRef);
            },
          };
        })
        .sort((a, b) => Number(Boolean(a.disabled)) - Number(Boolean(b.disabled)));

      if (matchedPresets.length > 0) {
        const presetsGroup: PaletteGroup = {
          id: "presets",
          title: "Saved filter presets",
          options: matchedPresets,
        };
        const hasCompatiblePreset = matchedPresets.some((p) => !p.disabled);
        if (hasCompatiblePreset || normalizedQuery.length > 0) {
          out.push(presetsGroup);
        } else {
          deferredPresetsGroup = presetsGroup;
        }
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
            monoLabel: true,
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
          const isCurrentTab = tab.tabId === activeTabId;
          const pathDetail =
            isCurrentTab && tab.canonicalPath && tab.canonicalPath !== title
              ? tab.canonicalPath
              : isCurrentTab
                ? undefined
                : "Switch to tab";
          tabOptions.push({
            id: `pulex-pal-tab-${tab.tabId}`,
            groupId: "tabs",
            label: title,
            detail: pathDetail,
            badge: isCurrentTab ? "Active" : undefined,
            badgeTone: isCurrentTab ? "data" : undefined,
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
        id: "pulex-pal-cmd-quick-start",
        groupId: "commands",
        label: "Open quick start guide",
        onSelect: () => openQuickStart(stateRef),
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

    if (deferredPresetsGroup) {
      out.push(deferredPresetsGroup);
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

  const firstEnabledIndex = useMemo(() => {
    const idx = flatOptions.findIndex((o) => !o.disabled);
    return idx >= 0 ? idx : 0;
  }, [flatOptions]);

  const prevOpenRef = useRef<boolean>(false);
  const prevQueryRef = useRef<string>("");

  useEffect(() => {
    const openedNow = isOpen && !prevOpenRef.current;
    const queryChanged = isOpen && query !== prevQueryRef.current;
    prevOpenRef.current = isOpen;
    prevQueryRef.current = query;
    if (openedNow || queryChanged) {
      setActiveIndex(firstEnabledIndex);
    }
  }, [isOpen, query, firstEnabledIndex]);

  const clampedIndex =
    flatOptions.length === 0
      ? -1
      : Math.max(0, Math.min(activeIndex, flatOptions.length - 1));
  const activeOption = clampedIndex >= 0 ? flatOptions[clampedIndex] : null;

  useEffect(() => {
    if (!isOpen || !activeOption?.id || typeof document === "undefined") {
      return;
    }
    try {
      const el = document.getElementById(activeOption.id);
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    } catch {
      // ignore in minimal DOM shims
    }
  }, [isOpen, activeOption?.id]);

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
      <div className="pulex-command-palette pulex-hig-spotlight">
        <div className="pulex-palette-search-wrap">
          <span className="pulex-palette-search-icon" aria-hidden="true">
            <svg
              width={16}
              height={16}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              focusable="false"
            >
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5L14 14" />
            </svg>
          </span>
          {commandModeOnly && (
            <span className="pulex-palette-mode-pill">Commands</span>
          )}
          <input
            ref={inputRef}
            type="text"
            className="pulex-palette-input"
            role="combobox"
            aria-expanded={true}
            aria-autocomplete="list"
            aria-controls="pulex-cmd-listbox"
            aria-activedescendant={activeOption ? activeOption.id : undefined}
            aria-label="Command palette and search"
            aria-keyshortcuts="Control+K Meta+K"
            placeholder="Search table, jump to column, switch tab, or type > for commands..."
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            onKeyDown={handleInputKeyDown}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="pulex-palette-clear-btn"
              aria-label="Clear search query"
              title="Clear search"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
          <kbd className="pulex-palette-esc-hint" aria-hidden="true">
            Esc
          </kbd>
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
              <div className="pulex-palette-empty-text">
                No matching commands, columns, or tabs
                {query.trim() ? ` for "${query.trim()}"` : ""}.
              </div>
              {query.length > 0 && (
                <button
                  type="button"
                  className="pulex-tonal-btn pulex-palette-empty-clear"
                  onClick={() => {
                    setQuery("");
                    inputRef.current?.focus();
                  }}
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            groups.map((group) => {
              const groupTitleId = `pulex-pal-group-${group.id}`;
              return (
                <div
                  key={group.id}
                  className="pulex-palette-group"
                  data-group-id={group.id}
                  role="group"
                  aria-labelledby={groupTitleId}
                >
                  <div
                    id={groupTitleId}
                    className="pulex-palette-group-title"
                  >
                    <span>{group.title}</span>
                    <span className="pulex-palette-group-count">
                      {group.options.length}
                    </span>
                  </div>
                  {group.options.map((opt) => {
                    runningIndex += 1;
                    const optionIdx = runningIndex;
                    const isSelected = optionIdx === clampedIndex;
                    const tooltipText =
                      opt.disabled && opt.badge
                        ? `${opt.label} (${opt.badge})`
                        : opt.label;
                    return (
                      <div
                        key={opt.id}
                        id={opt.id}
                        data-option-group={opt.groupId}
                        role="option"
                        aria-selected={isSelected}
                        aria-disabled={opt.disabled ? true : undefined}
                        title={tooltipText}
                        className={
                          "pulex-palette-option" +
                          (isSelected ? " is-active" : "") +
                          (opt.disabled ? " is-disabled" : "")
                        }
                        onMouseEnter={() => setActiveIndex(optionIdx)}
                        onClick={() => executeOption(opt)}
                      >
                        {renderGroupIcon(opt.groupId)}
                        <div className="pulex-palette-option-main">
                          <span
                            className={
                              "pulex-palette-option-label" +
                              (opt.monoLabel ? " is-mono" : "")
                            }
                            title={opt.label}
                          >
                            {opt.groupId === "omni"
                              ? opt.label
                              : renderHighlightedText(opt.label, normalizedQuery)}
                          </span>
                          {opt.detail && (
                            <span
                              className={
                                "pulex-palette-option-detail" +
                                (opt.monoDetail ? " is-mono" : "")
                              }
                              title={opt.detail}
                            >
                              {opt.detail}
                            </span>
                          )}
                        </div>
                        {(opt.badge || opt.shortcut) && (
                          <div className="pulex-palette-option-meta">
                            {opt.badge && (
                              <span
                                className={`pulex-palette-badge is-tone-${
                                  opt.badgeTone || "muted"
                                }`}
                                title={opt.badge}
                              >
                                {opt.badge}
                              </span>
                            )}
                            {opt.shortcut && (
                              <kbd className="pulex-palette-option-shortcut">
                                {opt.shortcut}
                              </kbd>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="pulex-palette-footer" aria-hidden="true">
          <div className="pulex-palette-footer-hints">
            <span className="pulex-palette-footer-hint">
              <kbd className="pulex-palette-footer-kbd">↑↓</kbd> Navigate
            </span>
            <span className="pulex-palette-footer-hint">
              <kbd className="pulex-palette-footer-kbd">Enter</kbd> Select
            </span>
            <span className="pulex-palette-footer-hint">
              <kbd className="pulex-palette-footer-kbd">&gt;</kbd> Commands
            </span>
            <span className="pulex-palette-footer-hint">
              <kbd className="pulex-palette-footer-kbd">Esc</kbd> Close
            </span>
          </div>
          <span className="pulex-palette-count">
            {flatOptions.length} {flatOptions.length === 1 ? "item" : "items"}
          </span>
        </div>
      </div>
    </TuiModalShell>
  );
};
