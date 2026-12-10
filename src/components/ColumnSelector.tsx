import * as React from "react";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Intent } from "@blueprintjs/core";
import * as actions from "../actions";
import { MAX_VISIBLE_DISPLAY_COLS } from "../actions";
import { getAppToaster } from "../appToaster";
import { IndeterminateCheckbox } from "./IndeterminateCheckbox";
import { ViewParams } from "../ViewParams";
import * as reltab from "reltab";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import { KeyBadge } from "./KeyBadge";

export interface ColumnSelectorControl {
  focusSearch: () => boolean;
  selectAllShown: () => void;
  selectNoneShown: () => void;
}

const VIRTUALIZE_THRESHOLD = 120;
const ROW_HEIGHT_PX = 28;
const OVERSCAN_ROWS = 6;
const BODY_MAX_HEIGHT_PX = 340;

export interface ColumnSelectorProps {
  schema: reltab.Schema;
  viewParams: ViewParams;
  onColumnClick?: (cid: string) => void;
  stateRef: StateRef<AppState>;
  resetSignal?: any;
  controlRef?: React.MutableRefObject<ColumnSelectorControl | null>;
}

const shortenTypeName = (tn: string): string => {
  return tn === "integer" ? "int" : tn;
};

export const ColumnSelector: React.FC<ColumnSelectorProps> = ({
  schema,
  viewParams,
  onColumnClick,
  stateRef,
  resetSignal,
  controlRef,
}) => {
  const [editingColId, setEditingColId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState<string>("");
  const [sortAlphabetical, setSortAlphabetical] = useState<boolean>(false);

  // Realtime mode toggle: if true, all column actions apply immediately to the table
  const [isRealtime, setIsRealtime] = useState<boolean>(false);

  // Search & jump to column state (jump & select, NOT filter)
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedTargetCol, setSelectedTargetCol] = useState<string | null>(null);
  const [currentMatchIdx, setCurrentMatchIdx] = useState<number>(0);

  // Staged / Draft state: not synced with main table until Play is clicked (when !isRealtime)
  const [stagedDisplayColumns, setStagedDisplayColumns] = useState<string[]>(
    viewParams.displayColumns
  );
  const [stagedVpivots, setStagedVpivots] = useState<string[]>(
    viewParams.vpivots
  );
  const [stagedSortKey, setStagedSortKey] = useState<[string, boolean][]>(
    viewParams.sortKey
  );
  const [stagedTopCols, setStagedTopCols] = useState<string[]>([]);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeDisplayCols = isRealtime
    ? viewParams.displayColumns
    : stagedDisplayColumns;
  const activeVpivots = isRealtime ? viewParams.vpivots : stagedVpivots;
  const activeSortKey = isRealtime ? viewParams.sortKey : stagedSortKey;

  const shownSet = useMemo(
    () => new Set<string>(activeDisplayCols),
    [activeDisplayCols]
  );
  const pivotSet = useMemo(
    () => new Set<string>(activeVpivots),
    [activeVpivots]
  );
  const sortColSet = useMemo(
    () => new Set<string>(activeSortKey.map((entry) => entry[0])),
    [activeSortKey]
  );
  const topRankMap = useMemo(() => {
    const map = new Map<string, number>();
    stagedTopCols.forEach((cid, idx) => map.set(cid, idx + 1));
    return map;
  }, [stagedTopCols]);

  // Synchronize column list with table:
  // 1. Get all columns displayed in the main table in exact visual order
  const columnIds = useMemo(() => {
    const allKnownSet = new Set<string>();
    const ids: string[] = [];
    for (const cid of viewParams.displayColumns) {
      if (!allKnownSet.has(cid)) {
        allKnownSet.add(cid);
        ids.push(cid);
      }
    }
    for (const cid of schema.columns) {
      if (!allKnownSet.has(cid)) {
        allKnownSet.add(cid);
        ids.push(cid);
      }
    }
    if (sortAlphabetical) {
      ids.sort((cid1, cid2) =>
        schema.displayName(cid1).localeCompare(schema.displayName(cid2))
      );
    }
    return ids;
  }, [viewParams.displayColumns, schema, sortAlphabetical]);

  // Compute matching columns for search (Jump & Select, does NOT filter out columns)
  const matchingCols = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return columnIds.filter((cid) => {
      const dName = schema.displayName(cid).toLowerCase();
      return dName.includes(q) || cid.toLowerCase().includes(q);
    });
  }, [searchQuery, columnIds, schema]);

  const shouldVirtualize = columnIds.length > VIRTUALIZE_THRESHOLD;

  const scrollToTarget = useCallback(
    (cid: string) => {
      setSelectedTargetCol(cid);
      if (shouldVirtualize && bodyRef.current) {
        const idx = columnIds.indexOf(cid);
        if (idx >= 0) {
          const targetTop = Math.max(0, idx * ROW_HEIGHT_PX - 120);
          bodyRef.current.scrollTop = targetTop;
          setScrollTop(targetTop);
        }
      }
      requestAnimationFrame(() => {
        const el = document.getElementById("col-row-" + cid);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
    },
    [shouldVirtualize, columnIds]
  );

  useEffect(() => {
    if (matchingCols.length > 0) {
      const targetCid = matchingCols[0];
      setCurrentMatchIdx(0);
      scrollToTarget(targetCid);
    } else {
      setCurrentMatchIdx(0);
      if (searchQuery.trim()) {
        setSelectedTargetCol(null);
      }
    }
  }, [matchingCols, searchQuery, scrollToTarget]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (matchingCols.length > 1) {
        const nextIdx = (currentMatchIdx + 1) % matchingCols.length;
        setCurrentMatchIdx(nextIdx);
        scrollToTarget(matchingCols[nextIdx]);
      }
    } else if (e.key === "Escape") {
      setSearchQuery("");
      setSelectedTargetCol(null);
    }
  };

  const handleClearSearch = () => {
    setSearchQuery("");
    setSelectedTargetCol(null);
  };

  useEffect(() => {
    setScrollTop(0);
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [schema]);

  // Revert staged state back to actual viewParams
  const handleRevert = useCallback(() => {
    setStagedDisplayColumns(viewParams.displayColumns);
    setStagedVpivots(viewParams.vpivots);
    setStagedSortKey(viewParams.sortKey);
    setStagedTopCols([]);
    setIsDirty(false);
  }, [viewParams.displayColumns, viewParams.vpivots, viewParams.sortKey]);

  // When viewParams or resetSignal (e.g. clicking another tab) changes, revert to table state
  useEffect(() => {
    if (!isRealtime) {
      handleRevert();
    } else {
      setStagedDisplayColumns(viewParams.displayColumns);
      setStagedVpivots(viewParams.vpivots);
      setStagedSortKey(viewParams.sortKey);
      setStagedTopCols([]);
      setIsDirty(false);
    }
  }, [
    viewParams.displayColumns,
    viewParams.vpivots,
    viewParams.sortKey,
    resetSignal,
    handleRevert,
    isRealtime,
  ]);

  const handleRowClick = (cid: string) => {
    if (editingColId === cid) return;
    setSelectedTargetCol(cid);
    if (onColumnClick) {
      onColumnClick(cid);
    }
  };

  const handleStartRename = (cid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingColId(cid);
    setEditingValue(schema.displayName(cid));
  };

  const handleCommitRename = (cid: string) => {
    const trimmed = editingValue.trim();
    setEditingColId(null);
    if (trimmed && trimmed !== schema.displayName(cid)) {
      actions.setColumnDisplayName(cid, trimmed, stateRef);
    }
  };

  // Toggle Realtime sync
  const handleToggleRealtime = () => {
    if (!isRealtime) {
      // Switching to Realtime ON: apply any pending staged changes
      if (isDirty) {
        handleApply();
      }
      setIsRealtime(true);
    } else {
      // Switching to Realtime OFF (Staged mode)
      setIsRealtime(false);
    }
  };

  // Toggle Show
  const handleToggleShown = (cid: string) => {
    if (isRealtime) {
      actions.toggleShown(cid, stateRef);
      return;
    }
    const isCurrentlyShown = shownSet.has(cid);
    if (!isCurrentlyShown && stagedDisplayColumns.length >= MAX_VISIBLE_DISPLAY_COLS) {
      getAppToaster()?.show({
        message: `Maximum of ${MAX_VISIBLE_DISPLAY_COLS} visible columns reached.`,
        intent: Intent.WARNING,
        timeout: 4000,
      });
      return;
    }
    const next = isCurrentlyShown
      ? stagedDisplayColumns.filter((c) => c !== cid)
      : [...stagedDisplayColumns, cid];
    setStagedDisplayColumns(next);
    setIsDirty(true);
  };

  // Toggle Show All
  const handleSelectAllShown = useCallback(() => {
    if (schema.columns.length > MAX_VISIBLE_DISPLAY_COLS) {
      getAppToaster()?.show({
        message: `Display limited to ${MAX_VISIBLE_DISPLAY_COLS} of ${schema.columns.length} columns for table performance.`,
        intent: Intent.WARNING,
        timeout: 4000,
      });
    }
    const nextCols = schema.columns.slice(0, MAX_VISIBLE_DISPLAY_COLS);
    if (isRealtime) {
      actions.applyColumnsChanges(
        nextCols,
        viewParams.vpivots,
        viewParams.sortKey,
        stateRef
      );
      return;
    }
    setStagedDisplayColumns(nextCols);
    setIsDirty(true);
  }, [isRealtime, schema.columns, viewParams.vpivots, viewParams.sortKey, stateRef]);

  const handleSelectNoneShown = useCallback(() => {
    if (isRealtime) {
      actions.applyColumnsChanges(
        [],
        viewParams.vpivots,
        viewParams.sortKey,
        stateRef
      );
      return;
    }
    setStagedDisplayColumns([]);
    setIsDirty(true);
  }, [isRealtime, viewParams.vpivots, viewParams.sortKey, stateRef]);

  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = {
      focusSearch: () => {
        const el = searchInputRef.current;
        if (el) {
          el.focus();
          el.select?.();
          return true;
        }
        return false;
      },
      selectAllShown: handleSelectAllShown,
      selectNoneShown: handleSelectNoneShown,
    };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, handleSelectAllShown, handleSelectNoneShown]);

  const handleToggleAllShown = () => {
    if (isRealtime) {
      actions.toggleAllShown(stateRef);
      return;
    }
    const effectiveCap = Math.min(schema.columns.length, MAX_VISIBLE_DISPLAY_COLS);
    const allShown =
      schema.columns.length > 0 && stagedDisplayColumns.length >= effectiveCap;
    if (allShown) {
      handleSelectNoneShown();
    } else {
      handleSelectAllShown();
    }
  };

  // Toggle Pivot
  const handleTogglePivot = (cid: string) => {
    if (isRealtime) {
      actions.togglePivot(cid, stateRef);
      return;
    }
    const next = stagedVpivots.includes(cid)
      ? stagedVpivots.filter((c) => c !== cid)
      : [...stagedVpivots, cid];
    setStagedVpivots(next);
    setIsDirty(true);
  };

  // Toggle Sort
  const handleToggleSort = (cid: string) => {
    if (isRealtime) {
      actions.toggleSort(cid, stateRef);
      return;
    }
    const idx = stagedSortKey.findIndex((entry) => entry[0] === cid);
    let next: [string, boolean][];
    if (idx !== -1) {
      next = stagedSortKey.filter((entry) => entry[0] !== cid);
    } else {
      next = [...stagedSortKey, [cid, true]];
    }
    setStagedSortKey(next);
    setIsDirty(true);
  };

  // Toggle Push to Top for a column
  const handleToggleTop = (cid: string) => {
    if (isRealtime) {
      // In realtime mode, immediately push cid to index 0 of displayColumns
      const nextDisplay = [
        cid,
        ...viewParams.displayColumns.filter((c) => c !== cid),
      ];
      actions.applyColumnsChanges(
        nextDisplay,
        viewParams.vpivots,
        viewParams.sortKey,
        stateRef
      );
      return;
    }

    // Staged mode: queue in stagedTopCols in selection order
    const existingIdx = stagedTopCols.indexOf(cid);
    let nextTopCols: string[];
    if (existingIdx !== -1) {
      nextTopCols = stagedTopCols.filter((c) => c !== cid);
    } else {
      nextTopCols = [...stagedTopCols, cid];
    }
    setStagedTopCols(nextTopCols);

    const isColumnsOrderModified = nextTopCols.length > 0;
    const isDisplayModified =
      JSON.stringify(stagedDisplayColumns) !==
      JSON.stringify(viewParams.displayColumns);
    const isPivotModified =
      JSON.stringify(stagedVpivots) !== JSON.stringify(viewParams.vpivots);
    const isSortModified =
      JSON.stringify(stagedSortKey) !== JSON.stringify(viewParams.sortKey);

    setIsDirty(
      isColumnsOrderModified ||
        isDisplayModified ||
        isPivotModified ||
        isSortModified
    );
  };

  // Commit all staged changes to the main table when Play icon is clicked
  const handleApply = () => {
    let finalDisplay = stagedDisplayColumns;
    if (stagedTopCols.length > 0) {
      const topSet = new Set(stagedTopCols);
      // Remaining columns: all columns currently in stagedDisplayColumns that are not in stagedTopCols
      const remainingCols = stagedDisplayColumns.filter(
        (c) => !topSet.has(c)
      );
      // Push stagedTopCols to the very beginning in exact selection order
      finalDisplay = [...stagedTopCols, ...remainingCols];
    }
    if (finalDisplay.length > MAX_VISIBLE_DISPLAY_COLS) {
      getAppToaster()?.show({
        message: `Display limited to ${MAX_VISIBLE_DISPLAY_COLS} of ${finalDisplay.length} columns for table performance.`,
        intent: Intent.WARNING,
        timeout: 4000,
      });
      finalDisplay = finalDisplay.slice(0, MAX_VISIBLE_DISPLAY_COLS);
    }
    actions.applyColumnsChanges(
      finalDisplay,
      stagedVpivots,
      stagedSortKey,
      stateRef
    );
    setStagedDisplayColumns(finalDisplay);
    setStagedTopCols([]);
    setIsDirty(false);
  };

  const isCapReached = shownSet.size >= MAX_VISIBLE_DISPLAY_COLS;

  const renderColumnRow = (cid: string) => {
    const displayName = schema.displayName(cid);
    let colTypeName = "val";
    try {
      colTypeName = shortenTypeName(schema.columnType(cid).sqlTypeName);
    } catch {
      colTypeName = "val";
    }

    const isShown = shownSet.has(cid);
    const isPivot = pivotSet.has(cid);
    const isSort = sortColSet.has(cid);
    const showDisabled = !isShown && isCapReached;

    const isEditing = editingColId === cid;
    const topRank = !isRealtime ? topRankMap.get(cid) ?? null : null;
    const isTop = topRank !== null;
    const isTarget = selectedTargetCol === cid;

    const rowClasses = [
      isTop ? "row-staged-top" : "",
      isTarget ? "is-search-target" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <tr
        key={cid}
        id={"col-row-" + cid}
        className={rowClasses || undefined}
        style={shouldVirtualize ? { height: `${ROW_HEIGHT_PX}px` } : undefined}
      >
        <td
          className="col-colName"
          onClick={() => handleRowClick(cid)}
          style={{ position: "relative" }}
        >
          {isEditing ? (
            <input
              className="bp4-input bp4-small col-rename-input"
              autoFocus
              value={editingValue}
              onChange={(e) => setEditingValue(e.target.value)}
              onBlur={() => handleCommitRename(cid)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  handleCommitRename(cid);
                } else if (e.key === "Escape") {
                  setEditingColId(null);
                }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span
              title="Double-click to rename column"
              onDoubleClick={(e) => handleStartRename(cid, e)}
              style={{
                cursor: "pointer",
                userSelect: "none",
                display: "inline-block",
                width: "100%",
              }}
            >
              {displayName}
            </span>
          )}
        </td>
        <td className="col-colType">{colTypeName}</td>
        <td className="col-top">
          <button
            type="button"
            className={`colSel-top-btn ${isTop ? "is-active" : ""}`}
            aria-label={
              isRealtime
                ? `Push ${displayName} to top immediately`
                : isTop
                ? `Remove ${displayName} from top queue`
                : `Queue ${displayName} to push to top`
            }
            title={
              isRealtime
                ? `Push '${displayName}' to top immediately (Realtime)`
                : isTop
                ? `Column '${displayName}' is queued as #${topRank} to push to top. Click to remove.`
                : `Queue '${displayName}' to push to top in selection order (Applied on Apply)`
            }
            onClick={(e) => {
              e.stopPropagation();
              handleToggleTop(cid);
            }}
          >
            <span className="bp4-icon bp4-icon-arrow-up" aria-hidden="true" />
            {isTop && <span className="top-badge-rank">{topRank}</span>}
          </button>
        </td>
        <td className="col-check">
          <input
            className="colSel-check"
            type="checkbox"
            disabled={showDisabled}
            aria-label={`Show column ${displayName}`}
            title={
              showDisabled
                ? `Maximum of ${MAX_VISIBLE_DISPLAY_COLS} visible columns reached`
                : isRealtime
                ? "Show column"
                : "Show column (Applied on Apply)"
            }
            onChange={() => handleToggleShown(cid)}
            checked={isShown}
          />
        </td>
        <td className="col-check">
          <input
            className="colSel-check"
            type="checkbox"
            aria-label={`Pivot by column ${displayName}`}
            title={isRealtime ? "Pivot by column" : "Pivot by column (Applied on Apply)"}
            onChange={() => handleTogglePivot(cid)}
            checked={isPivot}
          />
        </td>
        <td className="col-check">
          <input
            className="colSel-check"
            type="checkbox"
            aria-label={`Sort by column ${displayName}`}
            title={isRealtime ? "Sort by column" : "Sort by column (Applied on Apply)"}
            onChange={() => handleToggleSort(cid)}
            checked={isSort}
          />
        </td>
      </tr>
    );
  };

  // render row with checkboxes to select / deselect all items:
  const renderAllRow = () => {
    const effectiveCap = Math.min(columnIds.length, MAX_VISIBLE_DISPLAY_COLS);
    const allShown =
      columnIds.length > 0 && shownSet.size >= effectiveCap;
    const someShown = shownSet.size > 0 && !allShown;

    return (
      <tr className="all-row">
        <td className="col-colName-all">
          <button
            type="button"
            className="bp4-button bp4-minimal bp4-small"
            style={{
              padding: "0 2px",
              minHeight: 20,
              fontSize: "inherit",
              fontWeight: "inherit",
              fontStyle: "inherit",
              textAlign: "left",
            }}
            title="Toggle sorting order (Table order or Alphabetical A-Z)"
            onClick={() => setSortAlphabetical(!sortAlphabetical)}
          >
            All columns{" "}
            <span
              style={{
                fontSize: "11px",
                color: "var(--pulex-muted-text, #3f4f61)",
                fontWeight: "normal",
                marginLeft: "4px",
              }}
            >
              {sortAlphabetical ? "(A-Z)" : "(Table order)"}
            </span>
          </button>
        </td>
        <td className="col-colType" />
        <td className="col-top" />
        <td className="col-check">
          <IndeterminateCheckbox
            className="colSel-check"
            type="checkbox"
            aria-label="Show or hide all columns"
            title={
              columnIds.length > MAX_VISIBLE_DISPLAY_COLS
                ? isRealtime
                  ? `Show first ${MAX_VISIBLE_DISPLAY_COLS} columns (cap)`
                  : `Show first ${MAX_VISIBLE_DISPLAY_COLS} columns (Applied on Apply)`
                : isRealtime
                ? "Show all columns"
                : "Show all columns (Applied on Apply)"
            }
            onChange={() => handleToggleAllShown()}
            checked={allShown}
            indeterminate={someShown}
          />
        </td>
        <td className="col-check" />
        <td className="col-check" />
      </tr>
    );
  };

  const allRow = renderAllRow();
  let tableBodyRows: React.ReactNode;
  if (shouldVirtualize) {
    const viewportHeight = bodyRef.current?.clientHeight || BODY_MAX_HEIGHT_PX;
    const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT_PX);
    const maxStart = Math.max(0, columnIds.length - 1);
    const startIdx = Math.min(
      maxStart,
      Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS)
    );
    const endIdx = Math.min(
      columnIds.length,
      Math.max(startIdx, Math.floor(scrollTop / ROW_HEIGHT_PX) + visibleCount + OVERSCAN_ROWS)
    );
    const topHeight = startIdx * ROW_HEIGHT_PX;
    const bottomHeight = Math.max(0, columnIds.length - endIdx) * ROW_HEIGHT_PX;

    tableBodyRows = (
      <>
        {topHeight > 0 && (
          <tr key="__virtual_top__" style={{ height: `${topHeight}px` }}>
            <td colSpan={6} style={{ padding: 0, border: 0, height: `${topHeight}px` }} />
          </tr>
        )}
        {columnIds.slice(startIdx, endIdx).map((cid) => renderColumnRow(cid))}
        {bottomHeight > 0 && (
          <tr key="__virtual_bottom__" style={{ height: `${bottomHeight}px` }}>
            <td colSpan={6} style={{ padding: 0, border: 0, height: `${bottomHeight}px` }} />
          </tr>
        )}
      </>
    );
  } else {
    tableBodyRows = columnIds.map((cid) => renderColumnRow(cid));
  }

  return (
    <div className="column-selector-wrapper">
      <div className="column-selector-toolbar">
        <div className="col-search-wrapper">
          <label htmlFor="pulex-col-selector-search" className="sr-only">
            Jump to column
          </label>
          <span
            className="bp4-icon bp4-icon-search col-search-icon"
            aria-hidden="true"
          />
          <input
            id="pulex-col-selector-search"
            ref={searchInputRef}
            type="text"
            className="col-search-input"
            placeholder="Jump to column (Enter)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            title="Search column name and jump to select (s)"
          />
          {searchQuery.trim() ? (
            <div className="col-search-actions">
              <span
                className={`col-search-count ${
                  matchingCols.length === 0 ? "none" : ""
                }`}
                title={
                  matchingCols.length > 0
                    ? `Match ${currentMatchIdx + 1} of ${matchingCols.length} (Press Enter for next)`
                    : "No matching column found"
                }
              >
                {matchingCols.length > 0
                  ? `${currentMatchIdx + 1}/${matchingCols.length}`
                  : "0"}
              </span>
              <button
                type="button"
                className="col-search-clear-btn"
                aria-label="Clear column search"
                onClick={handleClearSearch}
                title="Clear search"
              >
                ×
              </button>
            </div>
          ) : (
            <span className="col-search-key-hint">
              <KeyBadge keys="s" group="transform" scope="local" zone="pivot" />
            </span>
          )}
        </div>

        <div className="column-selector-toolbar-right">
          <button
            type="button"
            className={`col-btn-icon col-btn-realtime ${
              isRealtime ? "is-active" : ""
            }`}
            aria-label="Realtime sync"
            aria-pressed={isRealtime}
            onClick={handleToggleRealtime}
            title={
              isRealtime
                ? "Realtime sync: on (all actions apply immediately). Select to switch to staged mode."
                : "Realtime sync: off (staged mode, select Apply to commit). Select to enable realtime mode."
            }
          >
            <span className="bp4-icon bp4-icon-lightning" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="col-btn-icon col-btn-revert"
            disabled={!isDirty || isRealtime}
            aria-label="Revert staged column changes"
            onClick={handleRevert}
            title="Revert staged changes"
          >
            <span className="bp4-icon bp4-icon-undo" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`col-btn-icon col-btn-play ${
              isDirty && !isRealtime ? "is-dirty" : ""
            }`}
            disabled={!isDirty || isRealtime}
            aria-label="Apply staged column changes"
            onClick={handleApply}
            title="Apply staged changes to table"
          >
            <span className="bp4-icon bp4-icon-play" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="column-selector-bulk-bar">
        <span className="column-selector-bulk-count">
          {shownSet.size}/{columnIds.length} shown
        </span>
        <div className="column-selector-bulk-actions">
          <button
            type="button"
            className="column-selector-bulk-btn"
            onClick={handleSelectAllShown}
            title="Select all columns (a)"
          >
            <span>Select all</span>
            <KeyBadge keys="a" group="transform" scope="local" zone="pivot" />
          </button>
          <button
            type="button"
            className="column-selector-bulk-btn"
            onClick={handleSelectNoneShown}
            title="Select none (u)"
          >
            <span>Select none</span>
            <KeyBadge keys="u" group="transform" scope="local" zone="pivot" />
          </button>
        </div>
      </div>

      {!isRealtime && (
        <div
          className="pulex-inline-hint"
          role="status"
          aria-live="polite"
          style={{
            padding: "3px 6px",
            fontSize: 11,
            color: "var(--pulex-muted-text, #3f4f61)",
          }}
        >
          {isDirty
            ? "Staged column changes ready. Select Apply or Revert."
            : "Staged mode active. Change columns below, then select Apply."}
        </div>
      )}

      {searchQuery.trim() && matchingCols.length === 0 && (
        <div className="pulex-inline-validation" role="status" aria-live="polite">
          No columns match "{searchQuery.trim()}".
        </div>
      )}

      {isCapReached && (
        <div className="pulex-inline-validation" role="status" aria-live="polite">
          Maximum of {MAX_VISIBLE_DISPLAY_COLS} visible columns reached. Uncheck a shown column to enable others.
        </div>
      )}

      <div className="column-selector">
        <div className="column-selector-header">
          <table className="table table-condensed bp4-interactive column-selector-table">
            <thead>
              <tr>
                <th
                  scope="col"
                  className="column-selector-th col-colName"
                  aria-sort={sortAlphabetical ? "ascending" : "none"}
                >
                  <button
                    type="button"
                    className="bp4-button bp4-minimal bp4-small"
                    style={{
                      padding: 0,
                      minHeight: 20,
                      fontSize: "inherit",
                      fontWeight: "inherit",
                    }}
                    title="Toggle order: table order or alphabetical A-Z"
                    onClick={() => setSortAlphabetical(!sortAlphabetical)}
                  >
                    Column {sortAlphabetical ? "▲" : "▼"}
                  </button>
                </th>
                <th scope="col" className="column-selector-th col-colType">
                  <span className="sr-only">Type</span>
                </th>
                <th
                  scope="col"
                  className="column-selector-th col-top"
                  title={
                    isRealtime
                      ? "Push to top immediately"
                      : "Push to top in selection order (Applied on Apply)"
                  }
                >
                  Top
                </th>
                <th scope="col" className="column-selector-th col-check">Show</th>
                <th scope="col" className="column-selector-th col-check">Pivot</th>
                <th scope="col" className="column-selector-th col-check">Sort</th>
              </tr>
            </thead>
            <tbody>{allRow}</tbody>
          </table>
        </div>
        <div
          ref={bodyRef}
          className="column-selector-body"
          style={{ maxHeight: "340px", overflowY: "auto" }}
          onScroll={
            shouldVirtualize
              ? (e) => setScrollTop(e.currentTarget.scrollTop)
              : undefined
          }
        >
          {columnIds.length === 0 ? (
            <div
              className="pulex-inline-hint"
              style={{
                padding: "12px 10px",
                fontSize: 11,
                color: "var(--pulex-muted-text, #3f4f61)",
              }}
            >
              No columns available in the current dataset.
            </div>
          ) : (
            <table className="table table-condensed table-hover column-selector-table">
              <tbody>{tableBodyRows}</tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
