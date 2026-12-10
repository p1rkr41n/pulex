import * as React from "react";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Intent } from "@blueprintjs/core";
import * as actions from "../actions";
import { MAX_VISIBLE_DISPLAY_COLS } from "../actions";
import { getAppToaster } from "../appToaster";
import { IndeterminateCheckbox } from "./IndeterminateCheckbox";
import { ViewParams, computeNextSortKey } from "../ViewParams";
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

type ColumnKey = "colName" | "colType" | "order" | "show" | "pivot" | "sort";

const COL_WIDTH_STORAGE_KEY = "pulex:colSelectorWidths:v1";

const DEFAULT_COL_WIDTHS: Record<ColumnKey, number> = {
  colName: 140,
  colType: 56,
  order: 84,
  show: 46,
  pivot: 46,
  sort: 58,
};

const COL_WIDTH_LIMITS: Record<ColumnKey, [number, number]> = {
  colName: [84, 380],
  colType: [44, 140],
  order: [74, 160],
  show: [38, 96],
  pivot: [38, 96],
  sort: [46, 110],
};

const clampColWidth = (key: ColumnKey, val: number): number => {
  const [min, max] = COL_WIDTH_LIMITS[key];
  return Math.max(min, Math.min(max, Math.round(val)));
};

const loadSavedColWidths = (): {
  widths: Record<ColumnKey, number>;
  hasCustomName: boolean;
} => {
  const fallback = { ...DEFAULT_COL_WIDTHS };
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return { widths: fallback, hasCustomName: false };
    }
    const raw = window.localStorage.getItem(COL_WIDTH_STORAGE_KEY);
    if (!raw) {
      return { widths: fallback, hasCustomName: false };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { widths: fallback, hasCustomName: false };
    }
    const next = { ...DEFAULT_COL_WIDTHS };
    for (const k of Object.keys(DEFAULT_COL_WIDTHS) as ColumnKey[]) {
      const candidate = Number(parsed[k]);
      if (Number.isFinite(candidate) && candidate > 0) {
        next[k] = clampColWidth(k, candidate);
      }
    }
    return {
      widths: next,
      hasCustomName: next.colName !== DEFAULT_COL_WIDTHS.colName,
    };
  } catch {
    return { widths: fallback, hasCustomName: false };
  }
};

const saveColWidths = (widths: Record<ColumnKey, number>): void => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(COL_WIDTH_STORAGE_KEY, JSON.stringify(widths));
    }
  } catch {
    // Ignore storage failures in restricted contexts
  }
};

type TypeBadgeKind = "str" | "num" | "bool" | "time" | "other";

const formatTypeBadge = (
  sqlType: string
): { short: string; full: string; kind: TypeBadgeKind } => {
  const full = sqlType || "value";
  const upper = full.trim().toUpperCase();
  if (
    upper.includes("VARCHAR") ||
    upper.includes("TEXT") ||
    upper.includes("STRING") ||
    upper.includes("CHAR") ||
    upper.includes("CLOB")
  ) {
    return { short: "STR", full, kind: "str" };
  }
  if (
    upper.includes("BIGINT") ||
    upper.includes("SMALLINT") ||
    upper.includes("TINYINT") ||
    upper.includes("HUGEINT") ||
    upper.includes("INTEGER") ||
    upper === "INT" ||
    upper.endsWith("INT")
  ) {
    return { short: "INT", full, kind: "num" };
  }
  if (
    upper.includes("DOUBLE") ||
    upper.includes("FLOAT") ||
    upper.includes("REAL") ||
    upper.includes("DECIMAL") ||
    upper.includes("NUMERIC")
  ) {
    return { short: "NUM", full, kind: "num" };
  }
  if (upper.includes("BOOL")) {
    return { short: "BOOL", full, kind: "bool" };
  }
  if (
    upper.includes("TIMESTAMP") ||
    upper.includes("DATE") ||
    upper.includes("TIME") ||
    upper.includes("INTERVAL")
  ) {
    return { short: "TIME", full, kind: "time" };
  }
  if (upper.includes("JSON")) {
    return { short: "JSON", full, kind: "other" };
  }
  return {
    short: upper.slice(0, 4) || "VAL",
    full,
    kind: "other",
  };
};

export interface ColumnSelectorProps {
  schema: reltab.Schema;
  viewParams: ViewParams;
  onColumnClick?: (cid: string) => void;
  stateRef: StateRef<AppState>;
  resetSignal?: number;
  controlRef?: React.MutableRefObject<ColumnSelectorControl | null>;
}

const clampDisplayColumns = (columns: string[]): string[] => {
  if (columns.length <= MAX_VISIBLE_DISPLAY_COLS) {
    return columns;
  }
  getAppToaster()?.show({
    message: `Display limited to ${MAX_VISIBLE_DISPLAY_COLS} of ${columns.length} columns for table performance.`,
    intent: Intent.WARNING,
    timeout: 4000,
  });
  return columns.slice(0, MAX_VISIBLE_DISPLAY_COLS);
};

export type DragDropPosition = "before" | "after";

/** Computes the post-splice array index when inserting a dragged item before or after a target row. */
export function computeReorderTargetIndex(
  fromIdx: number,
  targetIdx: number,
  position: DragDropPosition,
  totalLength: number
): number {
  if (
    totalLength <= 1 ||
    fromIdx < 0 ||
    fromIdx >= totalLength ||
    targetIdx < 0 ||
    targetIdx >= totalLength
  ) {
    return fromIdx;
  }
  const rawSlot = position === "before" ? targetIdx : targetIdx + 1;
  const nextIdx = rawSlot > fromIdx ? rawSlot - 1 : rawSlot;
  return Math.max(0, Math.min(totalLength - 1, nextIdx));
}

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

  // Live sync enabled by default so every click immediately updates the main grid
  const [isRealtime, setIsRealtime] = useState<boolean>(true);

  // Adjustable column widths with safe localStorage persistence
  const initialSavedRef = useRef<{
    widths: Record<ColumnKey, number>;
    hasCustomName: boolean;
  } | null>(null);
  if (initialSavedRef.current === null) {
    initialSavedRef.current = loadSavedColWidths();
  }
  const [colWidths, setColWidths] = useState<Record<ColumnKey, number>>(
    initialSavedRef.current.widths
  );
  const [hasCustomNameWidth, setHasCustomNameWidth] = useState<boolean>(
    initialSavedRef.current.hasCustomName
  );
  const [resizingCol, setResizingCol] = useState<ColumnKey | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const reorderCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      reorderCleanupRef.current?.();
    };
  }, []);

  // Search & jump to column state (jump & select, NOT filter)
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedTargetCol, setSelectedTargetCol] = useState<string | null>(null);
  const [currentMatchIdx, setCurrentMatchIdx] = useState<number>(0);

  // Field-scoped staged state & dirty flags (when !isRealtime)
  const [stagedDisplayColumns, setStagedDisplayColumns] = useState<string[]>(
    viewParams.displayColumns
  );
  const [stagedVpivots, setStagedVpivots] = useState<string[]>(
    viewParams.vpivots
  );
  const [stagedSortKey, setStagedSortKey] = useState<[string, boolean][]>(
    viewParams.sortKey
  );
  const [displayDirty, setDisplayDirty] = useState<boolean>(false);
  const [pivotDirty, setPivotDirty] = useState<boolean>(false);
  const [sortDirty, setSortDirty] = useState<boolean>(false);
  const isDirty = displayDirty || pivotDirty || sortDirty;

  const displayDirtyRef = useRef<boolean>(false);
  const pivotDirtyRef = useRef<boolean>(false);
  const sortDirtyRef = useRef<boolean>(false);
  const prevSchemaRef = useRef<reltab.Schema>(schema);
  const prevResetSignalRef = useRef<number | undefined>(resetSignal);

  const [scrollTop, setScrollTop] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [draggedCid, setDraggedCid] = useState<string | null>(null);
  const [dragOverState, setDragOverState] = useState<{
    cid: string;
    position: DragDropPosition;
  } | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    label: string;
    x: number;
    y: number;
  } | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const suppressRowClickRef = useRef<boolean>(false);
  const autoScrollRafRef = useRef<number | null>(null);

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
  const sortDirMap = useMemo(() => {
    const map = new Map<string, boolean>();
    activeSortKey.forEach(([cid, asc]) => map.set(cid, asc));
    return map;
  }, [activeSortKey]);
  const displayOrderIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    activeDisplayCols.forEach((cid, idx) => map.set(cid, idx));
    return map;
  }, [activeDisplayCols]);

  // Synchronize column list with active display order followed by remaining schema columns
  const columnIds = useMemo(() => {
    const allKnownSet = new Set<string>();
    const ids: string[] = [];
    for (const cid of activeDisplayCols) {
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
  }, [activeDisplayCols, schema, sortAlphabetical]);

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
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          const el = document.getElementById("col-row-" + cid);
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        });
      }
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

  // Column resizing handlers
  const handleResetSingleColumn = useCallback((colKey: ColumnKey) => {
    setColWidths((prev) => {
      const next = { ...prev, [colKey]: DEFAULT_COL_WIDTHS[colKey] };
      saveColWidths(next);
      return next;
    });
    if (colKey === "colName") {
      setHasCustomNameWidth(false);
    }
  }, []);

  const handleResetColumnWidths = useCallback(() => {
    const reset = { ...DEFAULT_COL_WIDTHS };
    setColWidths(reset);
    setHasCustomNameWidth(false);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem(COL_WIDTH_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
    setStatusMessage("Reset column widths to default");
  }, []);

  const startColumnResize = useCallback(
    (colKey: ColumnKey, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      resizeCleanupRef.current?.();

      const startX = e.clientX;
      const startWidth = colWidths[colKey];
      setResizingCol(colKey);

      const onMouseMove = (moveEv: MouseEvent) => {
        const delta = (moveEv.clientX ?? startX) - startX;
        const nextWidth = clampColWidth(colKey, startWidth + delta);
        setColWidths((prev) => {
          if (prev[colKey] === nextWidth) return prev;
          const next = { ...prev, [colKey]: nextWidth };
          saveColWidths(next);
          return next;
        });
        if (colKey === "colName") {
          setHasCustomNameWidth(true);
        }
      };

      const onMouseUp = () => {
        if (typeof window !== "undefined") {
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", onMouseUp);
        }
        setResizingCol(null);
        resizeCleanupRef.current = null;
      };

      if (typeof window !== "undefined") {
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", onMouseUp);
        resizeCleanupRef.current = () => {
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", onMouseUp);
          setResizingCol(null);
        };
      }
    },
    [colWidths]
  );

  const handleResizeKeyDown = useCallback(
    (colKey: ColumnKey, e: React.KeyboardEvent) => {
      if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        handleResetSingleColumn(colKey);
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 24 : 8;
      const delta = e.key === "ArrowLeft" ? -step : step;
      setColWidths((prev) => {
        const nextWidth = clampColWidth(colKey, prev[colKey] + delta);
        const next = { ...prev, [colKey]: nextWidth };
        saveColWidths(next);
        return next;
      });
      if (colKey === "colName") {
        setHasCustomNameWidth(true);
      }
    },
    [handleResetSingleColumn]
  );

  const hasCustomWidths = useMemo(
    () =>
      hasCustomNameWidth ||
      (Object.keys(DEFAULT_COL_WIDTHS) as ColumnKey[]).some(
        (k) => colWidths[k] !== DEFAULT_COL_WIDTHS[k]
      ),
    [colWidths, hasCustomNameWidth]
  );

  const totalTableWidth = useMemo(
    () =>
      colWidths.colName +
      colWidths.colType +
      colWidths.order +
      colWidths.show +
      colWidths.pivot +
      colWidths.sort,
    [colWidths]
  );

  const renderResizeHandle = (colKey: ColumnKey, label: string) => (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={colWidths[colKey]}
      aria-valuemin={COL_WIDTH_LIMITS[colKey][0]}
      aria-valuemax={COL_WIDTH_LIMITS[colKey][1]}
      tabIndex={0}
      className={`col-resize-handle ${
        resizingCol === colKey ? "is-resizing" : ""
      }`}
      title={`Drag to resize ${label} column (double-click to reset)`}
      onMouseDown={(e) => startColumnResize(colKey, e)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        handleResetSingleColumn(colKey);
      }}
      onKeyDown={(e) => handleResizeKeyDown(colKey, e)}
    />
  );

  // Reconcile staged state on schema change, optional resetSignal change, or external viewParams updates
  useEffect(() => {
    const schemaChanged = prevSchemaRef.current !== schema;
    const resetChanged =
      resetSignal !== undefined && prevResetSignalRef.current !== resetSignal;
    prevSchemaRef.current = schema;
    prevResetSignalRef.current = resetSignal;

    if (schemaChanged || resetChanged) {
      setStagedDisplayColumns(viewParams.displayColumns);
      setStagedVpivots(viewParams.vpivots);
      setStagedSortKey(viewParams.sortKey);
      displayDirtyRef.current = false;
      pivotDirtyRef.current = false;
      sortDirtyRef.current = false;
      setDisplayDirty(false);
      setPivotDirty(false);
      setSortDirty(false);
      if (schemaChanged) {
        setScrollTop(0);
        if (bodyRef.current) {
          bodyRef.current.scrollTop = 0;
        }
      }
      return;
    }

    if (!displayDirtyRef.current || isRealtime) {
      setStagedDisplayColumns(viewParams.displayColumns);
      if (displayDirtyRef.current) {
        displayDirtyRef.current = false;
        setDisplayDirty(false);
      }
    }
    if (!pivotDirtyRef.current || isRealtime) {
      setStagedVpivots(viewParams.vpivots);
      if (pivotDirtyRef.current) {
        pivotDirtyRef.current = false;
        setPivotDirty(false);
      }
    }
    if (!sortDirtyRef.current || isRealtime) {
      setStagedSortKey(viewParams.sortKey);
      if (sortDirtyRef.current) {
        sortDirtyRef.current = false;
        setSortDirty(false);
      }
    }
  }, [
    schema,
    viewParams.displayColumns,
    viewParams.vpivots,
    viewParams.sortKey,
    isRealtime,
    resetSignal,
  ]);

  // Revert all staged state back to live viewParams
  const handleRevert = useCallback(() => {
    setStagedDisplayColumns(viewParams.displayColumns);
    setStagedVpivots(viewParams.vpivots);
    setStagedSortKey(viewParams.sortKey);
    displayDirtyRef.current = false;
    pivotDirtyRef.current = false;
    sortDirtyRef.current = false;
    setDisplayDirty(false);
    setPivotDirty(false);
    setSortDirty(false);
  }, [viewParams.displayColumns, viewParams.vpivots, viewParams.sortKey]);

  // Commit only locally dirty fields merged with live viewParams
  const handleApply = useCallback(() => {
    const finalDisplay = clampDisplayColumns(
      displayDirtyRef.current ? stagedDisplayColumns : viewParams.displayColumns
    );
    const finalVpivots = pivotDirtyRef.current
      ? stagedVpivots
      : viewParams.vpivots;
    const finalSortKey = sortDirtyRef.current
      ? stagedSortKey
      : viewParams.sortKey;

    actions.applyColumnsChanges(
      finalDisplay,
      finalVpivots,
      finalSortKey,
      stateRef
    );
    setStagedDisplayColumns(finalDisplay);
    setStagedVpivots(finalVpivots);
    setStagedSortKey(finalSortKey);
    displayDirtyRef.current = false;
    pivotDirtyRef.current = false;
    sortDirtyRef.current = false;
    setDisplayDirty(false);
    setPivotDirty(false);
    setSortDirty(false);
  }, [
    stagedDisplayColumns,
    stagedVpivots,
    stagedSortKey,
    viewParams.displayColumns,
    viewParams.vpivots,
    viewParams.sortKey,
    stateRef,
  ]);

  const handleRowClick = (cid: string) => {
    if (suppressRowClickRef.current) {
      suppressRowClickRef.current = false;
      return;
    }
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

  // Toggle Live / Staged sync
  const handleToggleRealtime = () => {
    if (!isRealtime) {
      if (isDirty) {
        handleApply();
      }
      setIsRealtime(true);
    } else {
      setStagedDisplayColumns(viewParams.displayColumns);
      setStagedVpivots(viewParams.vpivots);
      setStagedSortKey(viewParams.sortKey);
      displayDirtyRef.current = false;
      pivotDirtyRef.current = false;
      sortDirtyRef.current = false;
      setDisplayDirty(false);
      setPivotDirty(false);
      setSortDirty(false);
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
    if (
      !isCurrentlyShown &&
      stagedDisplayColumns.length >= MAX_VISIBLE_DISPLAY_COLS
    ) {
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
    displayDirtyRef.current = true;
    setDisplayDirty(true);
  };

  // Bulk Show All / Hide All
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
    displayDirtyRef.current = true;
    setDisplayDirty(true);
  }, [
    isRealtime,
    schema.columns,
    viewParams.vpivots,
    viewParams.sortKey,
    stateRef,
  ]);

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
    displayDirtyRef.current = true;
    setDisplayDirty(true);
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
    pivotDirtyRef.current = true;
    setPivotDirty(true);
  };

  // Cycle Sort (3-state: = unsorted -> ↑ asc -> ↓ desc -> = unsorted)
  const handleCycleSort = (cid: string) => {
    if (isRealtime) {
      actions.cycleSort(cid, stateRef, true);
      return;
    }
    const next = computeNextSortKey(stagedSortKey, cid, { multi: true });
    setStagedSortKey(next);
    sortDirtyRef.current = true;
    setSortDirty(true);
  };

  const applyDisplayOrder = useCallback(
    (nextDisplay: string[]) => {
      if (isRealtime) {
        actions.setColumnOrder(nextDisplay, stateRef);
      } else {
        setStagedDisplayColumns(nextDisplay);
        displayDirtyRef.current = true;
        setDisplayDirty(true);
      }
    },
    [isRealtime, stateRef]
  );

  const scheduleMoveFocus = useCallback(
    (
      cid: string,
      source: "top" | "up" | "down" | "row",
      targetIdx: number,
      nextLength: number
    ) => {
      if (typeof requestAnimationFrame !== "function") {
        return;
      }
      requestAnimationFrame(() => {
        const rowEl = rowRefs.current.get(`col-row-${cid}`);
        if (source === "row") {
          rowEl?.focus?.();
          return;
        }
        if (source === "top") {
          const fallback =
            nextLength > 1 ? btnRefs.current.get(`${cid}:down`) : rowEl;
          (fallback || rowEl)?.focus?.();
          return;
        }
        if (source === "up") {
          if (targetIdx === 0) {
            const fallback =
              nextLength > 1 ? btnRefs.current.get(`${cid}:down`) : rowEl;
            (fallback || rowEl)?.focus?.();
          } else {
            btnRefs.current.get(`${cid}:up`)?.focus?.();
          }
          return;
        }
        if (source === "down") {
          if (targetIdx >= nextLength - 1) {
            const fallback =
              nextLength > 1 ? btnRefs.current.get(`${cid}:up`) : rowEl;
            (fallback || rowEl)?.focus?.();
          } else {
            btnRefs.current.get(`${cid}:down`)?.focus?.();
          }
        }
      });
    },
    []
  );

  const handleMoveTop = useCallback(
    (cid: string) => {
      const isCurrentlyShown = shownSet.has(cid);
      const currentIdx = displayOrderIndexMap.get(cid) ?? -1;
      if (isCurrentlyShown && currentIdx === 0) {
        return;
      }
      if (
        !isCurrentlyShown &&
        activeDisplayCols.length >= MAX_VISIBLE_DISPLAY_COLS
      ) {
        getAppToaster()?.show({
          message: `Maximum of ${MAX_VISIBLE_DISPLAY_COLS} visible columns reached.`,
          intent: Intent.WARNING,
          timeout: 4000,
        });
        return;
      }
      const nextDisplay = [cid, ...activeDisplayCols.filter((c) => c !== cid)];
      applyDisplayOrder(nextDisplay);
      const displayName = schema.displayName(cid);
      setStatusMessage(
        `Moved column ${displayName} to position 1 of ${nextDisplay.length}`
      );
      if (shouldVirtualize && bodyRef.current && !sortAlphabetical) {
        bodyRef.current.scrollTop = 0;
        setScrollTop(0);
      }
      scheduleMoveFocus(cid, "top", 0, nextDisplay.length);
    },
    [
      shownSet,
      displayOrderIndexMap,
      activeDisplayCols,
      applyDisplayOrder,
      schema,
      shouldVirtualize,
      sortAlphabetical,
      scheduleMoveFocus,
    ]
  );

  const handleMoveDisplayColumn = useCallback(
    (cid: string, toIdx: number, focusSource?: "up" | "down" | "row") => {
      if (sortAlphabetical) return;
      const fromIdx = displayOrderIndexMap.get(cid) ?? -1;
      if (
        fromIdx < 0 ||
        toIdx < 0 ||
        toIdx >= activeDisplayCols.length ||
        fromIdx === toIdx
      ) {
        return;
      }
      const nextDisplay = activeDisplayCols.slice();
      const [moved] = nextDisplay.splice(fromIdx, 1);
      nextDisplay.splice(toIdx, 0, moved);
      applyDisplayOrder(nextDisplay);
      const displayName = schema.displayName(cid);
      setStatusMessage(
        `Moved column ${displayName} to position ${toIdx + 1} of ${nextDisplay.length}`
      );
      if (focusSource) {
        scheduleMoveFocus(cid, focusSource, toIdx, nextDisplay.length);
      }
    },
    [
      sortAlphabetical,
      displayOrderIndexMap,
      activeDisplayCols,
      applyDisplayOrder,
      schema,
      scheduleMoveFocus,
    ]
  );

  // Refs synced each render so window drag listeners never read stale closures
  const activeDisplayColsRef = useRef<string[]>(activeDisplayCols);
  const displayOrderIndexMapRef = useRef<Map<string, number>>(displayOrderIndexMap);
  const handleMoveDisplayColumnRef = useRef(handleMoveDisplayColumn);
  const shouldVirtualizeRef = useRef<boolean>(shouldVirtualize);
  activeDisplayColsRef.current = activeDisplayCols;
  displayOrderIndexMapRef.current = displayOrderIndexMap;
  handleMoveDisplayColumnRef.current = handleMoveDisplayColumn;
  shouldVirtualizeRef.current = shouldVirtualize;

  useEffect(() => {
    if (sortAlphabetical || prevSchemaRef.current !== schema) {
      reorderCleanupRef.current?.();
    }
  }, [sortAlphabetical, schema]);

  const startRowReorder = useCallback(
    (cid: string, e: React.MouseEvent, fromGrip: boolean) => {
      if (e.button !== 0 || editingColId === cid) return;
      if (sortAlphabetical || !shownSet.has(cid)) return;
      if (!fromGrip) {
        const target = e.target as HTMLElement | null;
        if (
          target?.closest?.(
            "input, button, select, textarea, a, .col-drag-grip"
          )
        ) {
          return;
        }
      }
      const fromIdx = displayOrderIndexMap.get(cid) ?? -1;
      if (fromIdx < 0 || activeDisplayCols.length <= 1) return;

      reorderCleanupRef.current?.();

      if (fromGrip) {
        e.preventDefault();
        e.stopPropagation();
      }

      const displayName = schema.displayName(cid);
      const startX = e.clientX ?? 0;
      const startY = e.clientY ?? 0;
      const thresholdPx = fromGrip ? 2 : 5;
      let dragStarted = false;
      let lastClientX = startX;
      let lastClientY = startY;
      let currentTarget: {
        cid: string;
        position: DragDropPosition;
        toIdx: number;
      } | null = null;
      let cleanedUp = false;

      const stopAutoScroll = () => {
        if (
          autoScrollRafRef.current !== null &&
          typeof cancelAnimationFrame === "function"
        ) {
          cancelAnimationFrame(autoScrollRafRef.current);
        }
        autoScrollRafRef.current = null;
      };

      const resolveTargetAtClientY = (
        clientY: number
      ): { cid: string; position: DragDropPosition; toIdx: number } | null => {
        const activeCols = activeDisplayColsRef.current;
        const orderMap = displayOrderIndexMapRef.current;
        const currentFromIdx = orderMap.get(cid) ?? fromIdx;
        if (currentFromIdx < 0 || activeCols.length <= 1) return null;

        const mounted: Array<{ cid: string; idx: number; rect: DOMRect }> = [];
        for (const colId of activeCols) {
          const rowEl = rowRefs.current.get(`col-row-${colId}`);
          if (!rowEl || typeof rowEl.getBoundingClientRect !== "function") {
            continue;
          }
          const rect = rowEl.getBoundingClientRect();
          if (!rect || rect.height <= 0) continue;
          const idx = orderMap.get(colId) ?? -1;
          if (idx >= 0) {
            mounted.push({ cid: colId, idx, rect });
          }
        }
        if (mounted.length === 0) return null;
        mounted.sort((a, b) => a.idx - b.idx);

        let picked = mounted[0];
        let position: DragDropPosition = "before";

        if (clientY < mounted[0].rect.top) {
          picked = mounted[0];
          position = "before";
        } else if (clientY >= mounted[mounted.length - 1].rect.bottom) {
          picked = mounted[mounted.length - 1];
          position = "after";
        } else {
          let bestDist = Infinity;
          for (const item of mounted) {
            const { rect } = item;
            if (clientY >= rect.top && clientY < rect.bottom) {
              picked = item;
              position =
                clientY < rect.top + rect.height / 2 ? "before" : "after";
              bestDist = 0;
              break;
            }
            const midY = rect.top + rect.height / 2;
            const dist = Math.abs(clientY - midY);
            if (dist < bestDist) {
              bestDist = dist;
              picked = item;
              position = clientY < midY ? "before" : "after";
            }
          }
        }

        const toIdx = computeReorderTargetIndex(
          currentFromIdx,
          picked.idx,
          position,
          activeCols.length
        );
        if (toIdx === currentFromIdx) {
          return null;
        }
        return { cid: picked.cid, position, toIdx };
      };

      const stepAutoScroll = () => {
        if (cleanedUp || !dragStarted) {
          autoScrollRafRef.current = null;
          return;
        }
        const bodyEl = bodyRef.current;
        if (bodyEl && typeof bodyEl.getBoundingClientRect === "function") {
          const bodyRect = bodyEl.getBoundingClientRect();
          if (bodyRect && bodyRect.height > 0) {
            const edgeThreshold = 28;
            let delta = 0;
            if (lastClientY < bodyRect.top + edgeThreshold) {
              delta = -6;
            } else if (lastClientY > bodyRect.bottom - edgeThreshold) {
              delta = 6;
            }
            if (delta !== 0) {
              const prevTop = bodyEl.scrollTop || 0;
              bodyEl.scrollTop = Math.max(0, prevTop + delta);
              if (shouldVirtualizeRef.current && bodyEl.scrollTop !== prevTop) {
                setScrollTop(bodyEl.scrollTop);
              }
              currentTarget = resolveTargetAtClientY(lastClientY);
              setDragOverState(
                currentTarget
                  ? { cid: currentTarget.cid, position: currentTarget.position }
                  : null
              );
            }
          }
        }
        if (typeof requestAnimationFrame === "function") {
          autoScrollRafRef.current = requestAnimationFrame(stepAutoScroll);
        }
      };

      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        stopAutoScroll();
        if (typeof window !== "undefined") {
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", onMouseUp);
          window.removeEventListener("keydown", onKeyDown);
          window.removeEventListener("blur", onWindowBlur);
        }
        setDraggedCid(null);
        setDragOverState(null);
        setDragGhost(null);
        reorderCleanupRef.current = null;
      };

      const onMouseMove = (moveEv: MouseEvent) => {
        const clientX = moveEv.clientX ?? lastClientX;
        const clientY = moveEv.clientY ?? lastClientY;
        lastClientX = clientX;
        lastClientY = clientY;

        if (!dragStarted) {
          if (
            Math.abs(clientY - startY) < thresholdPx &&
            Math.abs(clientX - startX) < thresholdPx
          ) {
            return;
          }
          dragStarted = true;
          suppressRowClickRef.current = true;
          setDraggedCid(cid);
          if (
            typeof autoScrollRafRef.current !== "number" &&
            typeof requestAnimationFrame === "function"
          ) {
            autoScrollRafRef.current = requestAnimationFrame(stepAutoScroll);
          }
        }

        if (typeof moveEv.preventDefault === "function") {
          moveEv.preventDefault();
        }
        setDragGhost({ label: displayName, x: clientX, y: clientY });
        currentTarget = resolveTargetAtClientY(clientY);
        setDragOverState(
          currentTarget
            ? { cid: currentTarget.cid, position: currentTarget.position }
            : null
        );
      };

      const onKeyDown = (keyEv: KeyboardEvent) => {
        if (keyEv.key === "Escape") {
          if (dragStarted) {
            keyEv.preventDefault();
            keyEv.stopPropagation();
            setStatusMessage(`Cancelled reordering ${displayName}`);
          }
          cleanup();
          if (dragStarted) {
            setTimeout(() => {
              suppressRowClickRef.current = false;
            }, 0);
          }
        }
      };

      const onWindowBlur = () => {
        cleanup();
        suppressRowClickRef.current = false;
      };

      const onMouseUp = () => {
        const didDrag = dragStarted;
        const finalTarget = currentTarget;
        cleanup();
        if (didDrag && finalTarget) {
          handleMoveDisplayColumnRef.current(cid, finalTarget.toIdx, "row");
        }
        if (didDrag) {
          setTimeout(() => {
            suppressRowClickRef.current = false;
          }, 0);
        }
      };

      if (typeof window !== "undefined") {
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", onMouseUp);
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("blur", onWindowBlur);
        reorderCleanupRef.current = cleanup;
      }
    },
    [
      editingColId,
      sortAlphabetical,
      shownSet,
      displayOrderIndexMap,
      activeDisplayCols.length,
      schema,
    ]
  );

  const isCapReached = shownSet.size >= MAX_VISIBLE_DISPLAY_COLS;

  const renderColumnRow = (cid: string) => {
    const displayName = schema.displayName(cid);
    let rawSqlType = "value";
    try {
      rawSqlType = schema.columnType(cid).sqlTypeName;
    } catch {
      rawSqlType = "value";
    }
    const typeBadge = formatTypeBadge(rawSqlType);

    const isShown = shownSet.has(cid);
    const isPivot = pivotSet.has(cid);
    const isSort = sortColSet.has(cid);
    const sortAsc = sortDirMap.get(cid) ?? true;
    const sortState: "none" | "asc" | "desc" = !isSort
      ? "none"
      : sortAsc
      ? "asc"
      : "desc";
    const sortLabel =
      sortState === "asc"
        ? `Sort by column ${displayName}: ascending (click for descending)`
        : sortState === "desc"
        ? `Sort by column ${displayName}: descending (click to clear sort)`
        : `Sort by column ${displayName}: unsorted (click for ascending)`;
    const sortTitleBase =
      sortState === "asc"
        ? "Sorted ascending (click for descending)"
        : sortState === "desc"
        ? "Sorted descending (click to clear sort)"
        : "Not sorted (click for ascending)";
    const sortTitle = isRealtime
      ? sortTitleBase
      : `${sortTitleBase} (Applied on Apply)`;
    const showDisabled = !isShown && isCapReached;

    const displayIdx = displayOrderIndexMap.get(cid) ?? -1;
    const isAtTop = isShown && displayIdx === 0;
    const topDisabled = isAtTop;
    const moveUpDisabled = !isShown || sortAlphabetical || displayIdx <= 0;
    const moveDownDisabled =
      !isShown ||
      sortAlphabetical ||
      displayIdx < 0 ||
      displayIdx >= activeDisplayCols.length - 1;
    const canReorderRow = isShown && !sortAlphabetical;

    const isEditing = editingColId === cid;
    const isTarget = selectedTargetCol === cid;
    const isDragging = draggedCid === cid;
    const isDragOver = dragOverState?.cid === cid;
    const dragOverPos = isDragOver ? dragOverState?.position : null;

    const rowClasses = [
      !isShown ? "is-hidden-col" : "",
      isTarget ? "is-search-target" : "",
      isDragging ? "is-dragging" : "",
      isDragOver ? "is-drag-over" : "",
      dragOverPos === "before"
        ? "is-drag-over-before"
        : dragOverPos === "after"
        ? "is-drag-over-after"
        : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <tr
        key={cid}
        id={"col-row-" + cid}
        ref={(el) => {
          if (el) rowRefs.current.set(`col-row-${cid}`, el);
          else rowRefs.current.delete(`col-row-${cid}`);
        }}
        tabIndex={canReorderRow ? 0 : -1}
        aria-label={
          canReorderRow
            ? `${displayName}, position ${displayIdx + 1} of ${activeDisplayCols.length}. Use Alt+ArrowUp or Alt+ArrowDown to reorder.`
            : undefined
        }
        className={rowClasses || undefined}
        style={shouldVirtualize ? { height: `${ROW_HEIGHT_PX}px` } : undefined}
        onKeyDown={(e) => {
          if (isEditing || !canReorderRow || !e.altKey) return;
          if (e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            if (displayIdx > 0) {
              handleMoveDisplayColumn(cid, displayIdx - 1, "row");
            }
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            if (displayIdx >= 0 && displayIdx < activeDisplayCols.length - 1) {
              handleMoveDisplayColumn(cid, displayIdx + 1, "row");
            }
          }
        }}
      >
        <td
          className={
            canReorderRow && !isEditing
              ? "col-colName is-reorderable"
              : "col-colName"
          }
          onMouseDown={(e) => {
            if (canReorderRow && !isEditing) {
              startRowReorder(cid, e, false);
            }
          }}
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
            <div className="col-colName-inner">
              {canReorderRow && (
                <span
                  className="col-drag-grip"
                  data-drag-handle={cid}
                  aria-hidden="true"
                  title="Drag up or down to reorder column"
                  onMouseDown={(e) => startRowReorder(cid, e, true)}
                  onClick={(e) => e.stopPropagation()}
                >
                  ⋮⋮
                </span>
              )}
              <span
                className="col-colName-text"
                title={`${displayName} (double-click to rename)`}
                onDoubleClick={(e) => handleStartRename(cid, e)}
              >
                {displayName}
              </span>
            </div>
          )}
        </td>
        <td className="col-colType">
          <span
            className={`col-type-badge is-${typeBadge.kind}`}
            title={typeBadge.full}
          >
            {typeBadge.short}
          </span>
        </td>
        <td className="col-order">
          <div
            className="colSel-order-group"
            role="group"
            aria-label={`Reorder ${displayName}`}
          >
            <button
              ref={(el) => {
                if (el) btnRefs.current.set(`${cid}:top`, el);
                else btnRefs.current.delete(`${cid}:top`);
              }}
              type="button"
              className="colSel-top-btn"
              disabled={topDisabled}
              aria-label={`Move to top: ${displayName}`}
              title={
                isAtTop
                  ? `'${displayName}' is already at position 1`
                  : isRealtime
                  ? `Move '${displayName}' to top immediately`
                  : `Move '${displayName}' to top (Applied on Apply)`
              }
              onClick={(e) => {
                e.stopPropagation();
                handleMoveTop(cid);
              }}
            >
              <span
                className="bp4-icon bp4-icon-double-chevron-up"
                aria-hidden="true"
              />
            </button>
            <button
              ref={(el) => {
                if (el) btnRefs.current.set(`${cid}:up`, el);
                else btnRefs.current.delete(`${cid}:up`);
              }}
              type="button"
              className="colSel-order-btn"
              disabled={moveUpDisabled}
              aria-label={`Move up: ${displayName}`}
              title={
                sortAlphabetical
                  ? "Switch to table order to reorder columns"
                  : !isShown
                  ? "Show column to reorder"
                  : `Move up (${displayName}, Alt+ArrowUp)`
              }
              onClick={(e) => {
                e.stopPropagation();
                if (displayIdx > 0) {
                  handleMoveDisplayColumn(cid, displayIdx - 1, "up");
                }
              }}
            >
              <span
                className="bp4-icon bp4-icon-chevron-up"
                aria-hidden="true"
              />
            </button>
            <button
              ref={(el) => {
                if (el) btnRefs.current.set(`${cid}:down`, el);
                else btnRefs.current.delete(`${cid}:down`);
              }}
              type="button"
              className="colSel-order-btn"
              disabled={moveDownDisabled}
              aria-label={`Move down: ${displayName}`}
              title={
                sortAlphabetical
                  ? "Switch to table order to reorder columns"
                  : !isShown
                  ? "Show column to reorder"
                  : `Move down (${displayName}, Alt+ArrowDown)`
              }
              onClick={(e) => {
                e.stopPropagation();
                if (
                  displayIdx >= 0 &&
                  displayIdx < activeDisplayCols.length - 1
                ) {
                  handleMoveDisplayColumn(cid, displayIdx + 1, "down");
                }
              }}
            >
              <span
                className="bp4-icon bp4-icon-chevron-down"
                aria-hidden="true"
              />
            </button>
          </div>
        </td>
        <td className="col-check col-show">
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
        <td className="col-check col-pivot">
          <input
            className="colSel-check"
            type="checkbox"
            aria-label={`Pivot by column ${displayName}`}
            title={
              isRealtime
                ? "Pivot by column"
                : "Pivot by column (Applied on Apply)"
            }
            onChange={() => handleTogglePivot(cid)}
            checked={isPivot}
          />
        </td>
        <td className="col-check col-sort">
          <div className="colSel-sort-group">
            <button
              type="button"
              className={`colSel-sort-btn colSel-sort-dir-btn is-${sortState}`}
              data-sort-state={sortState}
              aria-label={sortLabel}
              title={sortTitle}
              onClick={(e) => {
                e.stopPropagation();
                handleCycleSort(cid);
              }}
            >
              {sortState === "asc" ? "↑" : sortState === "desc" ? "↓" : "="}
            </button>
          </div>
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
        <td className="col-colName-all">All columns</td>
        <td className="col-colType" />
        <td className="col-order" />
        <td className="col-check col-show">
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
        <td className="col-check col-pivot" />
        <td className="col-check col-sort" />
      </tr>
    );
  };

  const renderColGroup = () => (
    <colgroup>
      <col
        className="col-colName"
        data-col-key="colName"
        style={{
          width: hasCustomNameWidth ? `${colWidths.colName}px` : "auto",
          minWidth: `${colWidths.colName}px`,
        }}
      />
      <col
        className="col-colType"
        data-col-key="colType"
        style={{ width: `${colWidths.colType}px` }}
      />
      <col
        className="col-order"
        data-col-key="order"
        style={{ width: `${colWidths.order}px` }}
      />
      <col
        className="col-check col-show"
        data-col-key="show"
        style={{ width: `${colWidths.show}px` }}
      />
      <col
        className="col-check col-pivot"
        data-col-key="pivot"
        style={{ width: `${colWidths.pivot}px` }}
      />
      <col
        className="col-check col-sort"
        data-col-key="sort"
        style={{ width: `${colWidths.sort}px` }}
      />
    </colgroup>
  );

  const allRow = renderAllRow();
  let tableBodyRows: React.ReactNode;
  if (columnIds.length === 0) {
    tableBodyRows = (
      <tr className="col-empty-row">
        <td colSpan={6}>
          <div className="pulex-inline-hint col-empty-hint">
            No columns available in the current dataset.
          </div>
        </td>
      </tr>
    );
  } else if (shouldVirtualize) {
    const viewportHeight = bodyRef.current?.clientHeight || BODY_MAX_HEIGHT_PX;
    const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT_PX);
    const maxStart = Math.max(0, columnIds.length - 1);
    const startIdx = Math.min(
      maxStart,
      Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS)
    );
    const endIdx = Math.min(
      columnIds.length,
      Math.max(
        startIdx,
        Math.floor(scrollTop / ROW_HEIGHT_PX) + visibleCount + OVERSCAN_ROWS
      )
    );
    const topHeight = startIdx * ROW_HEIGHT_PX;
    const bottomHeight = Math.max(0, columnIds.length - endIdx) * ROW_HEIGHT_PX;

    tableBodyRows = (
      <>
        {topHeight > 0 && (
          <tr key="__virtual_top__" style={{ height: `${topHeight}px` }}>
            <td
              colSpan={6}
              style={{ padding: 0, border: 0, height: `${topHeight}px` }}
            />
          </tr>
        )}
        {columnIds.slice(startIdx, endIdx).map((cid) => renderColumnRow(cid))}
        {bottomHeight > 0 && (
          <tr key="__virtual_bottom__" style={{ height: `${bottomHeight}px` }}>
            <td
              colSpan={6}
              style={{ padding: 0, border: 0, height: `${bottomHeight}px` }}
            />
          </tr>
        )}
      </>
    );
  } else {
    tableBodyRows = columnIds.map((cid) => renderColumnRow(cid));
  }

  return (
    <div className="column-selector-wrapper">
      <span role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </span>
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
                &times;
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
                ? "Live sync: ON (changes apply immediately to the main grid). Click to switch to Staged mode."
                : "Live sync: OFF (Staged mode, click Apply to commit). Click to enable Live mode."
            }
          >
            <span className="bp4-icon bp4-icon-lightning" aria-hidden="true" />
            <span className="col-btn-realtime-label">
              {isRealtime ? "Live" : "Staged"}
            </span>
          </button>
          {!isRealtime && isDirty && (
            <>
              <button
                type="button"
                className="col-btn-icon col-btn-revert"
                aria-label="Revert staged column changes"
                onClick={handleRevert}
                title="Revert staged changes"
              >
                <span className="bp4-icon bp4-icon-undo" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="col-btn-icon col-btn-play is-dirty"
                aria-label="Apply staged column changes"
                onClick={handleApply}
                title="Apply staged changes to table"
              >
                <span className="bp4-icon bp4-icon-play" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="column-selector-bulk-bar">
        <span className="column-selector-bulk-count">
          <span>
            {shownSet.size}/{columnIds.length} shown
          </span>
          {activeVpivots.length > 0 && (
            <span className="col-bulk-pill">
              {" "}
              &middot; {activeVpivots.length} pivot
            </span>
          )}
          {activeSortKey.length > 0 && (
            <span className="col-bulk-pill">
              {" "}
              &middot; {activeSortKey.length} sort
            </span>
          )}
        </span>
        <div className="column-selector-bulk-actions">
          {hasCustomWidths && (
            <button
              type="button"
              className="column-selector-bulk-btn col-reset-widths-btn"
              aria-label="Reset column widths"
              title="Reset all column widths to default"
              onClick={handleResetColumnWidths}
            >
              <span>Reset widths</span>
            </button>
          )}
          <button
            type="button"
            className="column-selector-bulk-btn"
            aria-label="Show all columns"
            title="Show all columns (a)"
            onClick={handleSelectAllShown}
          >
            <span>All</span>
            <KeyBadge keys="a" group="transform" scope="local" zone="pivot" />
          </button>
          <button
            type="button"
            className="column-selector-bulk-btn"
            aria-label="Hide all columns"
            title="Hide all columns (u)"
            onClick={handleSelectNoneShown}
          >
            <span>None</span>
            <KeyBadge keys="u" group="transform" scope="local" zone="pivot" />
          </button>
        </div>
      </div>

      {!isRealtime && isDirty && (
        <div
          className="pulex-inline-hint col-staged-banner"
          role="status"
          aria-live="polite"
        >
          Staged changes pending. Apply or Revert.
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

      <div
        className={`column-selector ${resizingCol ? "is-resizing" : ""} ${
          draggedCid ? "is-reordering" : ""
        }`}
      >
        <div
          ref={bodyRef}
          className="column-selector-body"
          style={{ overflowY: "auto", overflowX: "auto" }}
          onScroll={
            shouldVirtualize
              ? (e) => setScrollTop(e.currentTarget.scrollTop)
              : undefined
          }
        >
          <table
            className="table table-condensed table-hover column-selector-table"
            style={{
              width: hasCustomNameWidth ? `${totalTableWidth}px` : "100%",
              minWidth: `${totalTableWidth}px`,
            }}
          >
            {renderColGroup()}
            <thead className="column-selector-thead">
              <tr className="column-selector-head-row">
                <th
                  scope="col"
                  className="column-selector-th col-colName"
                  aria-sort={sortAlphabetical ? "ascending" : "none"}
                >
                  <button
                    type="button"
                    className="bp4-button bp4-minimal bp4-small col-header-sort-btn"
                    title="Toggle order: table order or alphabetical A-Z"
                    onClick={() => setSortAlphabetical(!sortAlphabetical)}
                  >
                    <span>Column</span>
                    <span className="col-header-sort-glyph" aria-hidden="true">
                      {sortAlphabetical ? "▲" : "▼"}
                    </span>
                  </button>
                  {renderResizeHandle("colName", "Column")}
                </th>
                <th scope="col" className="column-selector-th col-colType">
                  <span>Type</span>
                  {renderResizeHandle("colType", "Type")}
                </th>
                <th
                  scope="col"
                  className="column-selector-th col-order"
                  title={
                    isRealtime
                      ? "Reorder displayed columns immediately"
                      : "Reorder displayed columns (Applied on Apply)"
                  }
                >
                  <span>Order</span>
                  {renderResizeHandle("order", "Order")}
                </th>
                <th scope="col" className="column-selector-th col-check col-show">
                  <span>Show</span>
                  {renderResizeHandle("show", "Show")}
                </th>
                <th scope="col" className="column-selector-th col-check col-pivot">
                  <span>Pivot</span>
                  {renderResizeHandle("pivot", "Pivot")}
                </th>
                <th scope="col" className="column-selector-th col-check col-sort">
                  <span>Sort</span>
                  {renderResizeHandle("sort", "Sort")}
                </th>
              </tr>
              {allRow}
            </thead>
            <tbody>{tableBodyRows}</tbody>
          </table>
        </div>
      </div>
      {dragGhost && (
        <div
          className="col-drag-ghost"
          aria-hidden="true"
          style={{
            left: `${dragGhost.x + 12}px`,
            top: `${dragGhost.y - 14}px`,
          }}
        >
          <span className="col-drag-ghost-grip">⋮⋮</span>
          <span className="col-drag-ghost-label">{dragGhost.label}</span>
        </div>
      )}
    </div>
  );
};
