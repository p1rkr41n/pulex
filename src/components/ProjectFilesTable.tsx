import * as React from "react";
import { useState, useMemo, useEffect, useId, useReducer, useRef } from "react";
import * as Immutable from "immutable";
import { Icon, IconName, Spinner, Intent } from "@blueprintjs/core";
import { StateRef, mutableGet } from "oneref";
import { AppState } from "../AppState";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import { DataSourcePath } from "reltab";
import { ProjectWorkspaceFile } from "../ProjectWorkspaceManager";
import {
  MultipleLoadingManager,
  getCanonicalPathFromDSPath,
} from "../MultipleLoadingManager";
import {
  calculateLineCount,
  getHeightAndScrollState,
} from "../utils/CellLineCalculator";
import { TuiContextMenuShell, TuiContextMenuItem } from "./TuiContextMenuShell";

/**
 * Calculates the relative parent directory for a file:
 * - If folderRoot is provided and filePath is within folderRoot: calculates relative path from folderRoot.
 *   - Nested subdirs -> "logs/2026/"
 *   - Root files in folderRoot -> "./"
 * - If folderRoot is not provided or file is standalone:
 *   - 1 parent directory level -> "Security/"
 *   - Root drive files (e.g. "C:/sample.csv") -> "./"
 * - Normalizes Windows backslashes and case-insensitive paths.
 */
export function getRelativeParentDir(filePath: string, folderRoot?: string): string {
  if (!filePath) return "./";
  const normFile = filePath.replace(/\\/g, "/").replace(/\/+/g, "/");
  const lastSlashIdx = normFile.lastIndexOf("/");
  if (lastSlashIdx === -1) return "./";
  const fileDir = normFile.substring(0, lastSlashIdx);

  if (folderRoot) {
    const normRoot = folderRoot.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "");
    if (fileDir.toLowerCase() === normRoot.toLowerCase()) {
      return "./";
    }
    if (fileDir.toLowerCase().startsWith(normRoot.toLowerCase() + "/")) {
      const rel = fileDir.substring(normRoot.length).replace(/^\/+/, "").replace(/\/+$/, "");
      return rel ? `${rel}/` : "./";
    }
  }

  // Standalone file: 1 direct parent directory level
  const parts = fileDir.split("/").filter(Boolean);
  if (parts.length === 0) return "./";
  const lastPart = parts[parts.length - 1];
  // Root drive on Windows (e.g. "C:")
  if (/^[a-zA-Z]:$/.test(lastPart)) {
    return "./";
  }
  return `${lastPart}/`;
}

/**
 * Extracts the full absolute parent directory of a file path.
 * Normalizes backslashes for Windows paths.
 */
export function getFullParentDir(filePath: string): string {
  if (!filePath) return "";
  const norm = filePath.replace(/\\/g, "/").replace(/\/+/g, "/");
  const lastSlash = norm.lastIndexOf("/");
  if (lastSlash === -1) return filePath;
  const dir = norm.substring(0, lastSlash);
  return filePath.includes("\\") ? dir.replace(/\//g, "\\") : dir;
}

export function formatFileBytes(b: number): string {
  if (b == null || isNaN(b) || b <= 0) return "0 B";
  if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + " MB";
  if (b >= 1024) return (b / 1024).toFixed(1) + " KB";
  return b + " B";
}

export const getFileFormatIcon = (fileName: string): React.ReactElement => {
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  let color = "#94a3b8";
  let iconName: IconName = "document";
  if (ext === "csv" || ext === "tsv") {
    color = "#22c55e"; // Emerald green
    iconName = "th";
  } else if (ext === "json" || ext === "jsonl" || ext === "ndjson") {
    color = "#f59e0b"; // Amber orange
    iconName = "code";
  } else if (ext === "parquet") {
    color = "#06b6d4"; // Cyan blue
    iconName = "database";
  } else if (ext === "evtx" || ext === "log") {
    color = "#a855f7"; // Purple
    iconName = "history";
  }
  return (
    <Icon
      icon={iconName}
      size={13}
      style={{ color, marginRight: 5, flexShrink: 0 }}
    />
  );
};

export type TableSortCol = "name" | "dir" | "size" | "status";
export type TableSortDir = "asc" | "desc";

export interface ColWidths {
  name: number;
  dir: number;
  size: number;
  status: number;
}

export const MIN_COL_WIDTH = 45;
export const MAX_COL_WIDTH = 640;

const COL_HEADERS: Record<TableSortCol, string> = {
  name: "Name",
  dir: "Dirpath",
  size: "Size",
  status: "Status",
};

const HEADER_FONT =
  "600 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const NAME_CELL_FONT =
  "500 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const CELL_FONT =
  "400 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

const HEADER_CHAR_WIDTH = 6.8;
const NAME_CHAR_WIDTH = 6.6;
const CELL_CHAR_WIDTH = 6.3;

const HEADER_CHROME_WIDTH = 48;
const CELL_HORIZONTAL_PADDING = 16;
const NAME_ICON_WIDTH = 18;
const STATUS_SPINNER_CHROME = 15;
const STATUS_DOT_WIDTH = 14;

let cachedProjectTableMeasureCtx: CanvasRenderingContext2D | null | undefined;

const getProjectTableMeasureContext = (): CanvasRenderingContext2D | null => {
  if (cachedProjectTableMeasureCtx !== undefined) {
    return cachedProjectTableMeasureCtx;
  }
  try {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      if (canvas && typeof canvas.getContext === "function") {
        cachedProjectTableMeasureCtx = canvas.getContext("2d");
        return cachedProjectTableMeasureCtx;
      }
    }
  } catch {
    // Headless or restricted DOM without canvas support
  }
  cachedProjectTableMeasureCtx = null;
  return null;
};

const measureProjectTableTextWidth = (
  text: string,
  font: string,
  fallbackCharWidth: number
): number => {
  if (!text) return 0;
  const ctx = getProjectTableMeasureContext();
  if (ctx) {
    try {
      ctx.font = font;
      const metrics = ctx.measureText(text);
      if (metrics && Number.isFinite(metrics.width) && metrics.width > 0) {
        return metrics.width;
      }
    } catch {
      // Fall back to character-width approximation
    }
  }
  return fallbackCharWidth * text.length;
};

export const calculateAutoFitWidth = (maxLen: number): number => {
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(maxLen * 7.0 + 24)));
};

export interface ProjectTableFileItem extends ProjectWorkspaceFile {
  relDir: string;
  effectiveStatus: string;
  loadingPercent?: number;
}

export const computeAutoFitColWidth = (
  col: TableSortCol,
  items: ProjectTableFileItem[]
): number => {
  const headerWidth = Math.ceil(
    measureProjectTableTextWidth(COL_HEADERS[col], HEADER_FONT, HEADER_CHAR_WIDTH) +
      HEADER_CHROME_WIDTH
  );
  let maxWidth = headerWidth;

  for (const item of items) {
    let cellWidth = 0;
    if (col === "name") {
      cellWidth = Math.ceil(
        measureProjectTableTextWidth(item.fileName || "", NAME_CELL_FONT, NAME_CHAR_WIDTH) +
          NAME_ICON_WIDTH +
          CELL_HORIZONTAL_PADDING
      );
    } else if (col === "dir") {
      cellWidth = Math.ceil(
        measureProjectTableTextWidth(item.relDir || "", CELL_FONT, CELL_CHAR_WIDTH) +
          CELL_HORIZONTAL_PADDING
      );
    } else if (col === "size") {
      cellWidth = Math.ceil(
        measureProjectTableTextWidth(
          formatFileBytes(item.fileSizeBytes),
          CELL_FONT,
          CELL_CHAR_WIDTH
        ) + CELL_HORIZONTAL_PADDING
      );
    } else if (col === "status") {
      if ((item.effectiveStatus || "").toUpperCase() === "PROCESSING") {
        const pctLabel = `${Math.round(item.loadingPercent ?? 0)}%`;
        cellWidth = Math.ceil(
          measureProjectTableTextWidth(pctLabel, CELL_FONT, CELL_CHAR_WIDTH) +
            STATUS_SPINNER_CHROME +
            CELL_HORIZONTAL_PADDING
        );
      } else {
        cellWidth = STATUS_DOT_WIDTH + CELL_HORIZONTAL_PADDING;
      }
    }
    if (cellWidth > maxWidth) {
      maxWidth = cellWidth;
    }
  }

  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, maxWidth));
};

export const computeAutoFitColWidths = (
  items: ProjectTableFileItem[]
): ColWidths => ({
  name: computeAutoFitColWidth("name", items),
  dir: computeAutoFitColWidth("dir", items),
  size: computeAutoFitColWidth("size", items),
  status: computeAutoFitColWidth("status", items),
});

export const DEFAULT_COL_WIDTHS: ColWidths = computeAutoFitColWidths([]);

export function sortFiles(
  files: ProjectTableFileItem[],
  sortCol: TableSortCol | null,
  sortDir: TableSortDir
): ProjectTableFileItem[] {
  if (!sortCol) return files;
  const sorted = [...files];
  sorted.sort((a, b) => {
    let cmp = 0;
    if (sortCol === "name") {
      cmp = a.fileName.localeCompare(b.fileName);
    } else if (sortCol === "dir") {
      cmp = a.relDir.localeCompare(b.relDir);
    } else if (sortCol === "size") {
      cmp = (a.fileSizeBytes || 0) - (b.fileSizeBytes || 0);
    } else if (sortCol === "status") {
      cmp = a.effectiveStatus.localeCompare(b.effectiveStatus);
      if (cmp === 0 && a.effectiveStatus === "PROCESSING") {
        cmp = (a.loadingPercent || 0) - (b.loadingPercent || 0);
      }
    }
    return sortDir === "asc" ? cmp : -cmp;
  });
  return sorted;
}

export function filterFiles(
  files: ProjectTableFileItem[],
  filters: { [K in TableSortCol]?: string }
): ProjectTableFileItem[] {
  let result = files;
  const qName = (filters.name || "").toLowerCase().trim();
  if (qName) {
    result = result.filter((f) => f.fileName.toLowerCase().includes(qName));
  }
  const qDir = (filters.dir || "").toLowerCase().trim();
  if (qDir) {
    result = result.filter((f) => f.relDir.toLowerCase().includes(qDir));
  }
  const qSize = (filters.size || "").toLowerCase().trim();
  if (qSize) {
    result = result.filter(
      (f) =>
        formatFileBytes(f.fileSizeBytes).toLowerCase().includes(qSize) ||
        String(f.fileSizeBytes).includes(qSize)
    );
  }
  const qStatus = (filters.status || "").toLowerCase().trim();
  if (qStatus) {
    result = result.filter((f) =>
      f.effectiveStatus.toLowerCase().includes(qStatus)
    );
  }
  return result;
}

export const FILE_HOVER_OPEN_DELAY_MS = 1500;
export const FILE_HOVER_CLOSE_DELAY_MS = 200;

interface HoverCardState {
  filePath: string;
  tooltipId: string;
  coords: { left: number; top: number };
}

export interface ProjectFilesTableProps {
  files: ProjectWorkspaceFile[];
  activeFilePath?: string;
  onOpenFile: (file: ProjectWorkspaceFile) => void;
  onDuplicateFile?: (file: ProjectWorkspaceFile) => void;
  stateRef?: StateRef<AppState>;
}

export const ProjectFilesTable: React.FC<ProjectFilesTableProps> = ({
  files,
  activeFilePath,
  onOpenFile,
  onDuplicateFile,
  stateRef,
}) => {
  const tableId = useId();
  const [updateTick, forceUpdate] = useReducer((x) => x + 1, 0);

  const getEffectiveStatus = (
    f: ProjectWorkspaceFile
  ): { status: string; percent?: number } => {
    const dsPath: DataSourcePath = {
      sourceId: { providerName: "localfs", resourceId: f.filePath },
      path: ["."],
    };
    const key = JSON.stringify(dsPath);
    const canonical = getCanonicalPathFromDSPath(dsPath);
    const manager = MultipleLoadingManager.getInstance();
    const item = manager.getItem(key) || manager.getItemByCanonical(canonical);

    if (item) {
      if (item.status === "processing") {
        return { status: "PROCESSING", percent: item.percent };
      }
      if (item.status === "ready") return { status: "READY" };
      if (item.status === "modified") return { status: "MODIFIED" };
      if (item.status === "error") return { status: "ERROR" };
      if (item.status === "pending" || item.status === "idle") return { status: "PENDING" };
    }

    if (stateRef) {
      const appState = mutableGet(stateRef);
      const rawTabs = (appState as unknown as AppStateWithTabs).tabs;
      if (Immutable.List.isList(rawTabs)) {
        const tabs = rawTabs as Immutable.List<TabEntry>;
        const normTarget = canonical.replace(/[\/\\]+/g, "\\").toLowerCase();
        const hasReadyTab = tabs.some(
          (t) =>
            t.canonicalPath != null &&
            t.canonicalPath.replace(/[\/\\]+/g, "\\").toLowerCase() === normTarget &&
            t.viewState?.dataView != null
        );
        if (hasReadyTab) {
          return { status: "READY" };
        }
      }
      if (appState.viewState?.dsPath) {
        const curCanon = getCanonicalPathFromDSPath(appState.viewState.dsPath);
        if (curCanon === canonical) {
          return { status: "READY" };
        }
      }
    }

    const rawStatus = (f.status || "READY").toUpperCase();
    if (rawStatus === "STARTED" || rawStatus === "PROCESSING") {
      return { status: "PROCESSING", percent: item?.percent ?? 0 };
    }

    return { status: rawStatus };
  };

  const tableItems: ProjectTableFileItem[] = useMemo(() => {
    return files.map((f) => {
      const eff = getEffectiveStatus(f);
      return {
        ...f,
        relDir: getRelativeParentDir(f.filePath, f.folderRoot),
        effectiveStatus: eff.status,
        loadingPercent: eff.percent,
      };
    });
  }, [files, updateTick]);

  const filesLayoutSignature = useMemo(() => {
    return tableItems
      .map(
        (f) =>
          `${f.filePath}\0${f.fileName}\0${f.relDir}\0${formatFileBytes(f.fileSizeBytes)}`
      )
      .join("\n");
  }, [tableItems]);

  const [colWidths, setColWidths] = useState<ColWidths>(() =>
    computeAutoFitColWidths(tableItems)
  );
  const userResizedColsRef = useRef<Set<TableSortCol>>(new Set());
  const prevLayoutSigRef = useRef<string>(filesLayoutSignature);

  const [selectedRowPath, setSelectedRowPath] = useState<string | null>(
    activeFilePath || null
  );
  const [focusedRowPath, setFocusedRowPath] = useState<string | null>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<{
    col: TableSortCol;
    startX: number;
    startWidth: number;
  } | null>(null);

  const [sortCol, setSortCol] = useState<TableSortCol | null>(null);
  const [sortDir, setSortDir] = useState<TableSortDir>("asc");
  const [filterOpenCol, setFilterOpenCol] = useState<TableSortCol | null>(null);
  const [colFilters, setColFilters] = useState<{ [K in TableSortCol]?: string }>({});
  const [rowContextMenu, setRowContextMenu] = useState<{
    x: number;
    y: number;
    file: ProjectWorkspaceFile;
  } | null>(null);
  const contextRestoreRef = useRef<HTMLElement | null>(null);

  const [hoverCardState, setHoverCardState] = useState<HoverCardState | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredRowRef = useRef<{ filePath: string; el: HTMLElement } | null>(null);
  const isCardHoveredRef = useRef<boolean>(false);
  const dismissedPathRef = useRef<string | null>(null);
  const pendingRowPathRef = useRef<string | null>(null);
  const focusedRowPathRef = useRef<string | null>(null);
  focusedRowPathRef.current = focusedRowPath;

  // Re-autofit non-manually-resized columns when files or directories change
  useEffect(() => {
    if (prevLayoutSigRef.current === filesLayoutSignature) {
      return;
    }
    const wasEmpty = prevLayoutSigRef.current === "";
    const isEmpty = filesLayoutSignature === "";
    prevLayoutSigRef.current = filesLayoutSignature;

    if ((wasEmpty && !isEmpty) || isEmpty) {
      userResizedColsRef.current.clear();
    }

    const autoWidths = computeAutoFitColWidths(tableItems);
    setColWidths((prev) => {
      const next: ColWidths = {
        name: userResizedColsRef.current.has("name") ? prev.name : autoWidths.name,
        dir: userResizedColsRef.current.has("dir") ? prev.dir : autoWidths.dir,
        size: userResizedColsRef.current.has("size") ? prev.size : autoWidths.size,
        status: userResizedColsRef.current.has("status") ? prev.status : autoWidths.status,
      };
      if (
        next.name === prev.name &&
        next.dir === prev.dir &&
        next.size === prev.size &&
        next.status === prev.status
      ) {
        return prev;
      }
      return next;
    });
  }, [filesLayoutSignature, tableItems]);

  // Sync selectedRowPath if activeFilePath prop changes externally
  useEffect(() => {
    if (activeFilePath) {
      setSelectedRowPath(activeFilePath);
    }
  }, [activeFilePath]);

  // Click-away listener (outside .project-table-container) & Escape key listener
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        tableContainerRef.current &&
        !tableContainerRef.current.contains(e.target as Node)
      ) {
        setSelectedRowPath(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") {
        setSelectedRowPath(null);
        setFocusedRowPath(null);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("mousedown", handleOutsideClick);
        document.body?.classList?.remove("col-resizing");
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", handleKeyDown);
      }
    };
  }, []);

  // Subscribe to live status updates from MultipleLoadingManager
  useEffect(() => {
    const manager = MultipleLoadingManager.getInstance();
    const unsub = manager.subscribe(() => {
      forceUpdate();
    });
    return unsub;
  }, []);

  const handleSort = (col: TableSortCol, e: React.MouseEvent) => {
    e.stopPropagation();
    if (sortCol === col) {
      if (sortDir === "asc") {
        setSortDir("desc");
      } else {
        // Toggle back to asc or unsorted
        setSortDir("asc");
      }
    } else {
      setSortCol(col);
      setSortDir("asc");
    }
  };

  const toggleColumnFilter = (col: TableSortCol, e: React.MouseEvent) => {
    e.stopPropagation();
    setFilterOpenCol((prev) => (prev === col ? null : col));
  };

  const handleFilterChange = (col: TableSortCol, value: string) => {
    setColFilters((prev) => ({
      ...prev,
      [col]: value,
    }));
  };

  const normPath = (p?: string): string => {
    return (p || "").replace(/\\/g, "/").toLowerCase();
  };

  const displayedFiles = useMemo(() => {
    const filtered = filterFiles(tableItems, colFilters);
    return sortFiles(filtered, sortCol, sortDir);
  }, [tableItems, colFilters, sortCol, sortDir]);

  const handleResizeMouseDown = (col: TableSortCol, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = colWidths[col];
    draggingRef.current = { col, startX, startWidth };
    document.body.classList.add("col-resizing");

    const onMouseMove = (moveEvt: MouseEvent) => {
      if (!draggingRef.current) return;
      const rawDelta = moveEvt.clientX - draggingRef.current.startX;
      const delta = rawDelta === -Infinity ? -Infinity : (Number.isFinite(rawDelta) ? rawDelta : 0);
      if (delta !== 0) {
        userResizedColsRef.current.add(draggingRef.current.col);
      }
      const newWidth = Math.max(MIN_COL_WIDTH, draggingRef.current.startWidth + delta);
      setColWidths((prev) => ({
        ...prev,
        [draggingRef.current!.col]: newWidth,
      }));
    };

    const cleanup = () => {
      draggingRef.current = null;
      document.body.classList.remove("col-resizing");
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      document.removeEventListener("mouseleave", cleanup);
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
    document.addEventListener("mouseleave", cleanup);
  };

  const handleAutoFit = (col: TableSortCol, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    userResizedColsRef.current.delete(col);
    const fitWidth = computeAutoFitColWidth(col, displayedFiles);
    setColWidths((prev) => ({ ...prev, [col]: fitWidth }));
  };

  const handleRowClick = (f: ProjectWorkspaceFile) => {
    setSelectedRowPath(f.filePath);
    onOpenFile(f);
  };

  const renderStatus = (status: string, percent?: number) => {
    const s = status.toUpperCase();
    if (s === "PROCESSING") {
      const pct = Math.round(percent ?? 0);
      return (
        <span
          className="status-indicator status-processing"
          aria-label={`Loading ${pct}%`}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Spinner size={11} intent={Intent.PRIMARY} />
          <span style={{ fontSize: "11px", color: "var(--pulex-group-data-text, #075985)", fontWeight: 500 }}>
            {pct}%
          </span>
        </span>
      );
    }
    if (s === "READY" || s === "VALID") {
      return (
        <span className="status-indicator status-ready" aria-label="Ready">
          ●
        </span>
      );
    }
    if (s === "MODIFIED") {
      return (
        <span className="status-indicator status-modified" aria-label="Modified">
          ●
        </span>
      );
    }
    if (s === "ERROR") {
      return (
        <span
          className="status-indicator status-error"
          aria-label="Error"
          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
        >
          <Icon icon="error" size={12} style={{ color: "var(--pulex-status-danger, #dc2626)" }} />
        </span>
      );
    }
    return (
      <span className="status-indicator status-pending" aria-label="Pending">
        ◌
      </span>
    );
  };

  const getSortIcon = (col: TableSortCol) => {
    if (sortCol !== col) return "⇅";
    return sortDir === "asc" ? "▲" : "▼";
  };

  const getAriaSort = (col: TableSortCol): "ascending" | "descending" | "none" => {
    if (sortCol !== col) return "none";
    return sortDir === "asc" ? "ascending" : "descending";
  };

  const renderColumnHeader = (
    col: TableSortCol,
    label: string,
    colClass: string,
    filterPlaceholder: string
  ) => (
    <th
      scope="col"
      aria-sort={getAriaSort(col)}
      className={colClass}
      style={{ width: colWidths[col] }}
    >
      <div className="th-content">
        <button
          type="button"
          className="sort-btn pulex-table-sort-trigger"
          aria-label={`Sort by ${label}`}
          title={`Sort by ${label}`}
          onClick={(e) => handleSort(col, e)}
        >
          <span>{label}</span>
          <span aria-hidden="true">{getSortIcon(col)}</span>
        </button>
        <button
          type="button"
          className="sort-btn col-filter-toggle-btn"
          aria-label={`Filter ${label}`}
          aria-expanded={filterOpenCol === col}
          title={`Filter ${label}`}
          onClick={(e) => toggleColumnFilter(col, e)}
        >
          <Icon icon="filter" size={10} />
        </button>
      </div>
      <div
        className="col-resizer-handle"
        title="Drag to resize, double-click to auto-fit"
        onMouseDown={(e) => handleResizeMouseDown(col, e)}
        onDoubleClick={(e) => handleAutoFit(col, e)}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
      />
      {filterOpenCol === col && (
        <input
          className="col-filter-input"
          aria-label={`Filter ${label}`}
          placeholder={filterPlaceholder}
          value={colFilters[col] || ""}
          autoFocus
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => handleFilterChange(col, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setFilterOpenCol(null);
            }
          }}
        />
      )}
    </th>
  );

  const contextMenuItems: TuiContextMenuItem[] = rowContextMenu
    ? [
        {
          id: "open-focus",
          icon: "document-open",
          label: "Open / Focus Tab",
          onSelect: () => {
            const targetFile = rowContextMenu.file;
            setSelectedRowPath(targetFile.filePath);
            onOpenFile(targetFile);
          },
        },
        {
          id: "open-duplicate",
          icon: "duplicate",
          label: "Open in New Tab (Duplicate)",
          onSelect: () => {
            const targetFile = rowContextMenu.file;
            setSelectedRowPath(targetFile.filePath);
            if (onDuplicateFile) {
              onDuplicateFile(targetFile);
            } else {
              onOpenFile(targetFile);
            }
          },
        },
      ]
    : [];

  const clearHoverTimers = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    pendingRowPathRef.current = null;
  };

  const computeHoverCoords = (rowEl: HTMLElement): { left: number; top: number } => {
    const rowRect = rowEl.getBoundingClientRect?.();
    if (!rowRect) {
      return { left: 280, top: 120 };
    }
    const containerRect = tableContainerRef.current?.getBoundingClientRect?.();
    const winW = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
    const winH = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
    const anchorRight =
      containerRect && containerRect.right > 0
        ? Math.min(rowRect.right, containerRect.right)
        : rowRect.right;
    const left = Math.max(8, Math.min(anchorRight + 8, winW - 350));
    const top = Math.max(8, Math.min(rowRect.top, winH - 180));
    return { left, top };
  };

  const scheduleHoverClose = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
      pendingRowPathRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (hoveredRowRef.current || isCardHoveredRef.current || focusedRowPathRef.current) {
        return;
      }
      setHoverCardState(null);
    }, FILE_HOVER_CLOSE_DELAY_MS);
  };

  useEffect(() => {
    return () => clearHoverTimers();
  }, []);

  useEffect(() => {
    if (!hoverCardState || typeof window === "undefined") return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") {
        dismissedPathRef.current = hoverCardState.filePath;
        clearHoverTimers();
        setHoverCardState(null);
        setFocusedRowPath(null);
      }
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [hoverCardState]);

  const activeHoverFile = hoverCardState
    ? displayedFiles.find(
        (item) => normPath(item.filePath) === normPath(hoverCardState.filePath)
      ) || null
    : null;

  const totalTableWidth =
    colWidths.name + colWidths.dir + colWidths.size + colWidths.status;

  return (
    <div className="project-table-container" ref={tableContainerRef}>
      <table
        className="project-files-table"
        aria-label="Project files"
        style={{ width: totalTableWidth }}
      >
        <colgroup>
          <col style={{ width: colWidths.name }} />
          <col style={{ width: colWidths.dir }} />
          <col style={{ width: colWidths.size }} />
          <col style={{ width: colWidths.status }} />
        </colgroup>
        <thead>
          <tr>
            {renderColumnHeader("name", "Name", "col-name", "Filter name...")}
            {renderColumnHeader("dir", "Dirpath", "col-dir", "Filter directory...")}
            {renderColumnHeader("size", "Size", "col-size", "Filter size...")}
            {renderColumnHeader("status", "Status", "col-status", "Filter status...")}
          </tr>
        </thead>
        <tbody>
          {displayedFiles.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={4}>
                {files.length === 0 ? "No files in project" : "No files matching filter"}
              </td>
            </tr>
          ) : (
            displayedFiles.map((f, idx) => {
              const isSelected = selectedRowPath
                ? normPath(selectedRowPath) === normPath(f.filePath)
                : false;
              const isRowFocused = focusedRowPath
                ? normPath(focusedRowPath) === normPath(f.filePath)
                : false;
              const isHoverCardForRow = Boolean(
                activeHoverFile &&
                  hoverCardState &&
                  normPath(hoverCardState.filePath) === normPath(f.filePath)
              );
              const hoverCardId = `${tableId}-file-hover-${idx}`;

              let rowClass = "file-table-row";
              let rowStyle: React.CSSProperties | undefined = undefined;
              let wrapStyle: React.CSSProperties | undefined = undefined;

              if (isSelected) {
                rowClass += " is-selected";
                const nameLines = calculateLineCount(
                  f.fileName,
                  (colWidths.name || 140) - 24
                );
                const dirLines = calculateLineCount(
                  f.relDir,
                  (colWidths.dir || 120) - 12
                );
                const lineCount = Math.max(nameLines, dirLines);
                const heightState = getHeightAndScrollState(lineCount, 17, 8, 25);

                if (heightState.shouldExpand) {
                  rowClass += " is-expanded";
                  rowStyle = {
                    height: heightState.height,
                    overflowY: heightState.overflowY,
                  };
                  wrapStyle = {
                    maxHeight: heightState.height,
                    overflowY: heightState.overflowY,
                  };
                }
              }

              return (
                <tr
                  key={f.filePath}
                  className={rowClass}
                  tabIndex={0}
                  aria-describedby={isHoverCardForRow ? hoverCardId : undefined}
                  style={rowStyle}
                  onMouseEnter={(e) => {
                    const rowEl = e.currentTarget;
                    hoveredRowRef.current = { filePath: f.filePath, el: rowEl };
                    if (closeTimerRef.current !== null) {
                      clearTimeout(closeTimerRef.current);
                      closeTimerRef.current = null;
                    }
                    dismissedPathRef.current = null;

                    if (
                      hoverCardState &&
                      normPath(hoverCardState.filePath) === normPath(f.filePath)
                    ) {
                      return;
                    }

                    if (hoverCardState) {
                      setHoverCardState(null);
                    }

                    if (
                      openTimerRef.current !== null &&
                      normPath(pendingRowPathRef.current || "") === normPath(f.filePath)
                    ) {
                      return;
                    }

                    if (openTimerRef.current !== null) {
                      clearTimeout(openTimerRef.current);
                      openTimerRef.current = null;
                    }

                    pendingRowPathRef.current = f.filePath;
                    openTimerRef.current = setTimeout(() => {
                      openTimerRef.current = null;
                      pendingRowPathRef.current = null;
                      if (
                        dismissedPathRef.current &&
                        normPath(dismissedPathRef.current) === normPath(f.filePath)
                      ) {
                        return;
                      }
                      const coords = computeHoverCoords(rowEl);
                      setHoverCardState({
                        filePath: f.filePath,
                        tooltipId: hoverCardId,
                        coords,
                      });
                    }, FILE_HOVER_OPEN_DELAY_MS);
                  }}
                  onMouseLeave={() => {
                    if (
                      hoveredRowRef.current &&
                      normPath(hoveredRowRef.current.filePath) === normPath(f.filePath)
                    ) {
                      hoveredRowRef.current = null;
                    }
                    if (
                      pendingRowPathRef.current &&
                      normPath(pendingRowPathRef.current) === normPath(f.filePath) &&
                      openTimerRef.current !== null
                    ) {
                      clearTimeout(openTimerRef.current);
                      openTimerRef.current = null;
                      pendingRowPathRef.current = null;
                    }
                    if (!isRowFocused) {
                      scheduleHoverClose();
                    }
                  }}
                  onFocus={(e) => {
                    setFocusedRowPath(f.filePath);
                    dismissedPathRef.current = null;
                    clearHoverTimers();
                    const coords = computeHoverCoords(e.currentTarget);
                    setHoverCardState({
                      filePath: f.filePath,
                      tooltipId: hoverCardId,
                      coords,
                    });
                  }}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setFocusedRowPath((prev) =>
                        prev && normPath(prev) === normPath(f.filePath) ? null : prev
                      );
                      const isStillHoveredSameRow = Boolean(
                        hoveredRowRef.current &&
                          normPath(hoveredRowRef.current.filePath) === normPath(f.filePath)
                      );
                      if (!isStillHoveredSameRow && !isCardHoveredRef.current) {
                        clearHoverTimers();
                        setHoverCardState((prev) =>
                          prev && normPath(prev.filePath) === normPath(f.filePath)
                            ? null
                            : prev
                        );
                      }
                    }
                  }}
                  onClick={() => handleRowClick(f)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" || e.key === "Esc") {
                      if (isRowFocused || isHoverCardForRow) {
                        e.preventDefault();
                        e.stopPropagation();
                        dismissedPathRef.current = f.filePath;
                        clearHoverTimers();
                        setHoverCardState(null);
                        setFocusedRowPath(null);
                      }
                      return;
                    }
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      handleRowClick(f);
                    } else if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
                      e.preventDefault();
                      e.stopPropagation();
                      contextRestoreRef.current = e.currentTarget;
                      const rect = e.currentTarget.getBoundingClientRect?.();
                      clearHoverTimers();
                      setHoverCardState(null);
                      setFocusedRowPath(null);
                      setSelectedRowPath(f.filePath);
                      setRowContextMenu({
                        x: rect ? rect.left + 24 : 120,
                        y: rect ? rect.bottom : 120,
                        file: f,
                      });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    contextRestoreRef.current = e.currentTarget;
                    clearHoverTimers();
                    setHoverCardState(null);
                    setFocusedRowPath(null);
                    setSelectedRowPath(f.filePath);
                    setRowContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      file: f,
                    });
                  }}
                >
                  <td className="cell-name">
                    {getFileFormatIcon(f.fileName)}
                    <div className="bp4-popover-target">
                      <div className="file-name-wrap" style={wrapStyle}>
                        <span className="file-name-text">{f.fileName}</span>
                      </div>
                    </div>
                  </td>
                  <td className="cell-dir">
                    <div className="bp4-popover-target">
                      <div className="file-dir-wrap" style={wrapStyle}>
                        <span className="file-dir-text">{f.relDir}</span>
                      </div>
                    </div>
                  </td>
                  <td className="cell-size">
                    {formatFileBytes(f.fileSizeBytes)}
                  </td>
                  <td className="cell-status">
                    {renderStatus(f.effectiveStatus, f.loadingPercent)}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      {hoverCardState && activeHoverFile && (
        <div
          id={hoverCardState.tooltipId}
          className="pulex-file-hover-card file-hover-card"
          role="tooltip"
          style={{
            position: "fixed",
            left: hoverCardState.coords.left,
            top: hoverCardState.coords.top,
            zIndex: 2800,
          }}
          onMouseEnter={() => {
            isCardHoveredRef.current = true;
            if (closeTimerRef.current !== null) {
              clearTimeout(closeTimerRef.current);
              closeTimerRef.current = null;
            }
          }}
          onMouseLeave={() => {
            isCardHoveredRef.current = false;
            if (!hoveredRowRef.current && !focusedRowPathRef.current) {
              scheduleHoverClose();
            }
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="file-hover-name">{activeHoverFile.fileName}</div>
          <div className="file-hover-row">
            <span className="file-hover-label">Full path:</span>
            <span className="file-hover-val file-hover-val-path">
              {activeHoverFile.filePath}
            </span>
          </div>
          {activeHoverFile.fileSizeBytes != null && activeHoverFile.fileSizeBytes > 0 && (
            <div className="file-hover-row">
              <span className="file-hover-label">Original size:</span>
              <span className="file-hover-val">
                {formatFileBytes(activeHoverFile.fileSizeBytes)} ({(activeHoverFile.fileSizeBytes || 0).toLocaleString()} bytes)
              </span>
            </div>
          )}
          {activeHoverFile.rowCount != null && activeHoverFile.rowCount > 0 && (
            <div className="file-hover-row">
              <span className="file-hover-label">Total rows:</span>
              <span className="file-hover-val">
                {activeHoverFile.rowCount.toLocaleString()} rows
              </span>
            </div>
          )}
          <div className="file-hover-row">
            <span className="file-hover-label">Status:</span>
            <span
              className={`file-hover-val ${
                activeHoverFile.effectiveStatus === "READY"
                  ? "text-success"
                  : activeHoverFile.effectiveStatus === "MODIFIED"
                  ? "text-danger"
                  : ""
              }`}
            >
              {activeHoverFile.effectiveStatus === "PROCESSING"
                ? `Processing (${Math.round(activeHoverFile.loadingPercent || 0)}%)`
                : activeHoverFile.effectiveStatus}
            </span>
          </div>
        </div>
      )}
      <TuiContextMenuShell
        isOpen={rowContextMenu !== null}
        x={rowContextMenu?.x ?? 0}
        y={rowContextMenu?.y ?? 0}
        ariaLabel="Project file actions"
        className="pulex-file-row-context-menu"
        restoreFocusRef={contextRestoreRef}
        onClose={() => setRowContextMenu(null)}
        items={contextMenuItems}
      />
    </div>
  );
};
