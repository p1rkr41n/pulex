import * as React from "react";
import * as Immutable from "immutable";
import { useEffect, useMemo, useState } from "react";
import { FilterExp } from "reltab";
import { Button, Spinner } from "@blueprintjs/core";
import { mutableGet, StateRef } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import { ProjectWorkspaceManager } from "../ProjectWorkspaceManager";
import { openCommandPalette } from "../appCommands";
import { formatFilterSummary } from "../utils/filterSummary";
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
  subscribeFocusZone,
  subscribeKeyBadgeMode,
  subscribePendingChord,
  toggleHintOverlay,
  toggleKeymapOverlay,
} from "../keyboardNav";

export interface BottomHintsBarProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  filterOpen?: boolean;
  onToggleFilter?: () => void;
  rightSlot?: JSX.Element;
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

export const BottomHintsBar: React.FC<BottomHintsBarProps> = ({
  appState,
  stateRef,
  filterOpen = false,
  onToggleFilter,
  rightSlot,
}) => {
  const [focusZone, setFocusZoneState] = useState<FocusZone>(() =>
    getFocusZone()
  );
  const [badgeMode, setBadgeMode] = useState<KeyBadgeMode>(() =>
    getKeyBadgeMode()
  );
  const [pendingChord, setPendingChord] = useState<string | null>(() =>
    getPendingChord()
  );
  const [activeProjectName, setActiveProjectName] = useState<string>("Workspace");

  useEffect(() => {
    setFocusZoneState(getFocusZone());
    setBadgeMode(getKeyBadgeMode());
    setPendingChord(getPendingChord());
    const unsubZone = subscribeFocusZone(setFocusZoneState);
    const unsubMode = subscribeKeyBadgeMode(setBadgeMode);
    const unsubChord = subscribePendingChord(setPendingChord);
    return () => {
      unsubZone();
      unsubMode();
      unsubChord();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const mgr = ProjectWorkspaceManager.getInstance();
    const syncProjectName = () => {
      mgr
        .getWorkspace()
        .then((ws) => {
          if (!alive || !ws) return;
          const active =
            ws.projects.find((p) => p.projectId === ws.activeProjectId) ||
            ws.projects[0];
          if (active?.projectName) {
            setActiveProjectName(active.projectName);
          }
        })
        .catch(() => {});
    };
    syncProjectName();
    const unsub = mgr.subscribe(syncProjectName);
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  const tabs = readTabsFromState(appState);
  const activeTabId = readActiveTabIdFromState(appState);
  const activeTab = activeTabId
    ? tabs.find((t) => t.tabId === activeTabId) || null
    : null;
  const viewState = activeTab ? activeTab.viewState : appState.viewState;
  const viewParams = viewState?.viewParams;
  const queryView = viewState?.queryView;

  const omniSearch = viewParams?.omniSearch
    ? String(viewParams.omniSearch).trim()
    : "";

  const filterSummary = useMemo(
    () => formatFilterSummary(viewParams?.filterExp, viewState?.baseSchema),
    [viewParams?.filterExp, viewState?.baseSchema]
  );

  const activeTabLabel =
    activeTab?.title ||
    (activeTab?.canonicalPath
      ? activeTab.canonicalPath.split(/[\\/]/).pop()
      : null) ||
    (viewState?.dataView ? "Active table" : "No file open");

  const currentPage = viewState?.currentPage || 1;
  const pageSize = viewState?.pageSize || 1000;
  const [inputPage, setInputPage] = useState<string>(String(currentPage));

  useEffect(() => {
    setInputPage(String(currentPage));
  }, [currentPage]);

  const numFmt = (num: number) =>
    num.toLocaleString(undefined, { useGrouping: true });

  let pagerBlock: React.ReactNode = null;
  let statusBlock: React.ReactNode = null;

  if (queryView) {
    const { rowCount, baseRowCount, filterRowCount } = queryView;
    const totalPages = Math.max(1, Math.ceil(rowCount / pageSize));
    const pageDigits = Math.max(2, String(totalPages).length);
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

    const standardPageSizes = [500, 1000, 2500, 5000, 10000];
    const isCustomPageSize = !standardPageSizes.includes(pageSize);

    pagerBlock = (
      <div className="footer-pagination-block pulex-hints-group pulex-hints-group-pager">
        <Button
          className="bp4-minimal pager-btn"
          icon="chevron-left"
          title="Previous page ([)"
          aria-label="Previous page"
          disabled={currentPage <= 1}
          style={{ minWidth: 24, minHeight: 24 }}
          onClick={() =>
            actions.setPage(Math.max(1, currentPage - 1), stateRef)
          }
        >
          <KeyBadge keys="[" group="data" scope="landmark" />
        </Button>
        <label htmlFor="pulex-hints-pager-input" className="sr-only">
          Page
        </label>
        <input
          id="pulex-hints-pager-input"
          type="number"
          className="bp4-input pager-input"
          aria-label="Current page number"
          min={1}
          max={totalPages}
          value={inputPage}
          style={{ width: `calc(${pageDigits}ch + 12px)` }}
          onChange={(e) => setInputPage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              handlePageSubmit(inputPage);
            }
          }}
          onBlur={() => handlePageSubmit(inputPage)}
        />
        <span className="pager-label">/ {numFmt(totalPages)}</span>
        <Button
          className="bp4-minimal pager-btn"
          icon="chevron-right"
          title="Next page (])"
          aria-label="Next page"
          disabled={currentPage >= totalPages}
          style={{ minWidth: 24, minHeight: 24 }}
          onClick={() =>
            actions.setPage(Math.min(totalPages, currentPage + 1), stateRef)
          }
        >
          <KeyBadge keys="]" group="data" scope="landmark" />
        </Button>
        <div
          className="footer-pagesize-wrapper pulex-footer-pagesize-wrapper"
          title="Number of rows loaded per page"
        >
          <label
            htmlFor="pulex-hints-pagesize-select"
            className="sr-only"
          >
            Rows per page
          </label>
          <select
            id="pulex-hints-pagesize-select"
            className="footer-pagesize-select"
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => handlePageSizeChange(e.target.value)}
          >
            <option value={500}>500/pg</option>
            <option value={1000}>1,000/pg</option>
            <option value={2500}>2,500/pg</option>
            <option value={5000}>5,000/pg</option>
            <option value={10000}>10,000/pg</option>
            {isCustomPageSize && (
              <option value={pageSize}>{numFmt(pageSize)}/pg</option>
            )}
          </select>
        </div>
      </div>
    );

    const rowCountStr = numFmt(rowCount);
    const rcParts: string[] = [];
    if (rowCount > 0) {
      rcParts.push(`${numFmt(pageStartRow)}–${numFmt(pageEndRow)} of ${rowCountStr}`);
    } else {
      rcParts.push("0 rows");
    }
    if (rowCount !== baseRowCount) {
      rcParts.push(" (");
      if (filterRowCount !== baseRowCount && filterRowCount !== rowCount) {
        rcParts.push(numFmt(filterRowCount));
        rcParts.push(" filtered, ");
      }
      rcParts.push(numFmt(baseRowCount));
      rcParts.push(" total)");
    }
    const rcStr = rcParts.join("");

    statusBlock = (
      <div className="footer-block footer-row-count-block pulex-hints-group pulex-hints-group-rows">
        <span className="footer-value" role="status" aria-live="polite">
          {rcStr}
        </span>
      </div>
    );
  } else if (viewState?.queryError) {
    statusBlock = (
      <div
        className="footer-block footer-error-block pulex-hints-group pulex-hints-group-rows"
        role="status"
        aria-live="polite"
      >
        <span className="pulex-bottom-status-text">Query error</span>
      </div>
    );
  } else if (viewState?.dataView) {
    const totalRows = viewState.dataView.totalRowCount;
    statusBlock = (
      <div
        className="footer-block footer-loading-block pulex-hints-group pulex-hints-group-rows"
        role="status"
        aria-live="polite"
      >
        <Spinner size={12} />
        <span className="pager-label">Loading page...</span>
        {typeof totalRows === "number" && (
          <span className="footer-value">
            ({numFmt(totalRows)} row{totalRows === 1 ? "" : "s"})
          </span>
        )}
      </div>
    );
  }

  return (
    <footer
      className="pulex-bottom-hints-bar pulex-hig-chrome-bar"
      data-zone="hints"
      data-pulex-zone="hints"
      role="contentinfo"
      aria-label="Status and navigation bar"
      style={{ minHeight: 32, height: "auto" }}
    >
      {/* Left Cluster: Filter & Active Filter / Search Chips */}
      <div className="pulex-hints-left pulex-hints-group pulex-hints-group-scope">
        {(viewState?.dataView || viewState?.queryView) && (
          <>
            <Button
              className={
                "bp4-minimal filter-toggle-btn pulex-filter-summary-pill" +
                (filterOpen ? " bp4-active" : "")
              }
              icon={filterOpen ? "chevron-down" : "chevron-up"}
              aria-expanded={Boolean(filterOpen)}
              title="Toggle filter drawer (/ or Ctrl+F)"
              onClick={() => onToggleFilter?.()}
            >
              <span>Filter</span>
              <KeyBadge keys="/" group="transform" scope="landmark" />
            </Button>
            {filterSummary && (
              <span
                className={`pulex-filter-chip${
                  viewState?.queryError ? " is-error" : ""
                }`}
                title={filterSummary.tooltip}
              >
                <button
                  type="button"
                  className="pulex-filter-chip-body filter-summary"
                  aria-label={`Edit active filter: ${filterSummary.plainText}`}
                  onClick={() => onToggleFilter?.()}
                >
                  {filterSummary.isRawSql ? (
                    <>
                      <span className="pulex-filter-chip-op">SQL</span>
                      <span className="pulex-filter-chip-val">
                        {filterSummary.primary.valueLabel}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="pulex-filter-chip-field">
                        {filterSummary.primary.fieldLabel}
                      </span>
                      <span className="pulex-filter-chip-op">
                        {filterSummary.primary.opLabel}
                      </span>
                      {filterSummary.primary.valueLabel && (
                        <span className="pulex-filter-chip-val">
                          {filterSummary.primary.valueLabel}
                        </span>
                      )}
                      {filterSummary.extraCount > 0 && (
                        <span className="pulex-filter-chip-more">
                          +{filterSummary.extraCount}
                        </span>
                      )}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="pulex-filter-chip-clear"
                  aria-label="Clear active filter"
                  title="Clear active filter"
                  onClick={(e) => {
                    e.stopPropagation();
                    const st = mutableGet(stateRef);
                    if (st) {
                      actions.setFilter(new FilterExp(), stateRef);
                    }
                  }}
                >
                  &times;
                </button>
              </span>
            )}
          </>
        )}

        {omniSearch && (
          <span className="pulex-omni-chip" title={`Omni-Search: ${omniSearch}`}>
            <span className="pulex-omni-chip-text">
              Search: &ldquo;{omniSearch}&rdquo;
            </span>
            <button
              type="button"
              className="pulex-omni-chip-clear"
              aria-label="Clear omni-search"
              title="Clear omni-search"
              onClick={() => {
                const st = mutableGet(stateRef);
                if (st) {
                  actions.setOmniSearch("", stateRef);
                }
              }}
            >
              &times;
            </button>
          </span>
        )}
      </div>

      {/* Right Cluster: Location Crumb, Row Telemetry, Compact Pagination & Zone Pill */}
      <div className="pulex-hints-right">
        <span
          className="pulex-location-crumb"
          title={`${activeProjectName} › ${activeTabLabel}`}
        >
          <span className="pulex-location-project">{activeProjectName}</span>
          <span aria-hidden="true" className="pulex-location-sep">
            {" › "}
          </span>
          <span className="pulex-location-tab">{activeTabLabel}</span>
        </span>

        {statusBlock}

        {pagerBlock}

        <div className="pulex-hints-group pulex-hints-group-zone">
          {rightSlot}
          <button
            type="button"
            className="bp4-button bp4-minimal pulex-palette-trigger"
            aria-label="Open command palette (Ctrl+K)"
            title="Open command palette (Ctrl+K)"
            onClick={(e) => {
              e.stopPropagation();
              openCommandPalette();
            }}
          >
            Ctrl+K
          </button>
          {badgeMode !== "hidden" && (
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
      </div>
    </footer>
  );
};
