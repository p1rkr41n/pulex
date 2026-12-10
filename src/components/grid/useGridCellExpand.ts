import * as React from "react";
import { PagedDataView } from "../../PagedDataView";
import {
  calculateLineCount,
  getHeightAndScrollState,
  extractComputedFontOptions,
  reconcileDomLineCount,
} from "../../utils/CellLineCalculator";
import {
  onDismissGridCellExpand,
  onParseDialogClosed,
} from "../../utils/GridOverlayBus";
import type { DataGridProps } from "../DataGrid";
import type { GridState } from "./useGridColumnLayout";
import {
  GridNavController,
  isEditableTarget,
  isHintOverlayOpen,
  isKeymapOverlayOpen,
  isModalDialogOpen,
  registerGridNavController,
  setFocusZone,
} from "../../keyboardNav";

// Requirement R2: Interactive Cell Highlight & Dynamic Full-Row Height Expansion
export interface ActiveRowState {
  row: number;
  cell: number;
  colId: string;
  targetHeight: number;
  delta: number;
  scrollTopSnap: number;
  scrollLeftSnap: number;
  overflowY?: string;
}

export interface ExpandFullRowOptions {
  toggle?: boolean;
  ensureVisible?: boolean;
}

export interface HandledClickRecord {
  row: number;
  cell: number;
  action: "expanded" | "collapsed";
  ts: number;
}

export interface GridCellExpandController {
  collapseFullRow: (preserveModalSavedState?: boolean) => void;
  expandFullRow: (
    row: number,
    cell: number,
    options?: ExpandFullRowOptions
  ) => void;
  reapplyActiveRowState: () => void;
  applyRowHighlightStyles: (row: number, activeColId: string) => void;
  clearRowHighlightStyles: () => void;
  revealExpandedRowInViewport: (
    rowNode: HTMLElement,
    targetHeight: number
  ) => void;
  handleGridClick: (e: any, args: any) => void;
  handleGridEscape: (e: KeyboardEvent) => void;
  cleanup: () => void;
}

export function setupGridCellExpand(
  grid: any,
  containerId: string,
  props: DataGridProps
): GridCellExpandController {
  let activeRowState: ActiveRowState | null = null;
  let savedModalRowState: ActiveRowState | null = null;
  let suppressScrollCollapseUntil = 0;
  let isProgrammaticScroll = false;
  let handledClickCell: HandledClickRecord | null = null;
  let suppressActiveCellExpandSync = false;

  const getGridContainerElement = (): HTMLElement | null => {
    return (
      (grid.getContainerNode && grid.getContainerNode()) ||
      (typeof document !== "undefined"
        ? document.getElementById(containerId)
        : null)
    );
  };

  const getViewportElement = (): HTMLElement | null => {
    const c = getGridContainerElement();
    return c && typeof c.querySelector === "function"
      ? (c.querySelector(".slick-viewport") as HTMLElement | null)
      : null;
  };

  const armScrollCollapseGuard = (durationMs: number = 240) => {
    const until = Date.now() + durationMs;
    if (until > suppressScrollCollapseUntil) {
      suppressScrollCollapseUntil = until;
    }
    const vp = getViewportElement();
    if (vp && activeRowState) {
      activeRowState.scrollTopSnap = vp.scrollTop || 0;
      activeRowState.scrollLeftSnap = vp.scrollLeft || 0;
    }
  };

  const revealExpandedRowInViewport = (
    rowNode: HTMLElement,
    targetHeight: number
  ) => {
    const viewport = getViewportElement();
    if (!viewport || !rowNode) return;
    const vpHeight = viewport.clientHeight;
    if (!Number.isFinite(vpHeight) || vpHeight <= 0) return;

    const vpTop = viewport.scrollTop || 0;
    const rowTop = parseFloat(rowNode.style.top) || rowNode.offsetTop || 0;
    const rowBottom = rowTop + targetHeight;
    const vpBottom = vpTop + vpHeight;

    if (rowBottom > vpBottom) {
      const overflowPx = rowBottom - vpBottom;
      const maxScrollIncrease = Math.max(0, rowTop - vpTop);
      const scrollDelta = Math.min(overflowPx + 4, maxScrollIncrease);
      if (scrollDelta > 0) {
        isProgrammaticScroll = true;
        armScrollCollapseGuard(280);
        viewport.scrollTop = vpTop + scrollDelta;
        if (activeRowState) {
          activeRowState.scrollTopSnap = viewport.scrollTop || 0;
          activeRowState.scrollLeftSnap = viewport.scrollLeft || 0;
        }
        const releaseProgrammaticLock = () => {
          isProgrammaticScroll = false;
        };
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => setTimeout(releaseProgrammaticLock, 0));
        } else {
          setTimeout(releaseProgrammaticLock, 0);
        }
      }
    }
  };

  const applyRowHighlightStyles = (row: number, activeColId: string) => {
    const cols = typeof grid.getColumns === "function" ? grid.getColumns() : [];
    const rowColClassMap: { [colId: string]: string } = {};
    if (Array.isArray(cols)) {
      cols.forEach((c: any) => {
        if (c && c.id) {
          rowColClassMap[c.id] = "slick-row-cell-highlighted";
        }
      });
    }

    try {
      grid.setCellCssStyles("active-row-highlight", {
        [row]: rowColClassMap,
      });
    } catch (err) {}

    try {
      grid.setCellCssStyles("active-cell-highlight", {
        [row]: {
          [activeColId]: "slick-cell-highlighted",
        },
      });
    } catch (err) {}

    const container = getGridContainerElement();
    if (container) {
      const targetTop = row * 25;
      const allRows = container.querySelectorAll(".slick-row");
      allRows.forEach((r: any) => {
        const origTop =
          r.dataset && r.dataset.originalTop !== undefined
            ? parseFloat(r.dataset.originalTop)
            : parseFloat(r.style.top);
        if (origTop === targetTop) {
          r.classList.add("slick-row-highlighted");
        }
      });
    }

    const cellNode =
      typeof grid.getCellNode === "function"
        ? (grid.getCellNode(row, 0) as HTMLElement)
        : null;
    if (cellNode) {
      const directRow = (cellNode.closest
        ? cellNode.closest(".slick-row")
        : cellNode.parentElement) as HTMLElement;
      if (directRow) {
        directRow.classList.add("slick-row-highlighted");
      }
    }
  };

  const clearRowHighlightStyles = () => {
    try {
      grid.removeCellCssStyles("active-row-highlight");
    } catch (err) {}
    try {
      grid.removeCellCssStyles("active-cell-highlight");
    } catch (err) {}

    const container = getGridContainerElement();
    if (container) {
      const highlightedRows = container.querySelectorAll(
        ".slick-row.slick-row-highlighted, .slick-row-highlighted"
      );
      highlightedRows.forEach((r: any) => {
        r.classList.remove("slick-row-highlighted");
      });
      const highlightedCells = container.querySelectorAll(
        ".slick-cell-highlighted, .slick-row-cell-highlighted"
      );
      highlightedCells.forEach((c: any) => {
        c.classList.remove("slick-cell-highlighted", "slick-row-cell-highlighted");
      });
    }
  };

  const reapplyActiveRowState = () => {
    if (!activeRowState) return;
    const container = getGridContainerElement();
    if (!container) return;

    const { row, cell, targetHeight, delta, overflowY } = activeRowState;
    const targetRowTop = row * 25;

    let cellNode =
      typeof grid.getCellNode === "function"
        ? (grid.getCellNode(row, cell) as HTMLElement)
        : null;

    let rowNode = cellNode
      ? ((cellNode.closest
          ? cellNode.closest(".slick-row")
          : cellNode.parentElement) as HTMLElement)
      : null;

    if (!rowNode) {
      const allRows = container.querySelectorAll(".slick-row");
      for (let i = 0; i < allRows.length; i++) {
        const r = allRows[i] as HTMLElement;
        const origTop =
          r.dataset && r.dataset.originalTop !== undefined
            ? parseFloat(r.dataset.originalTop)
            : parseFloat(r.style.top);
        if (origTop === targetRowTop) {
          rowNode = r;
          break;
        }
      }
    }

    if (rowNode) {
      rowNode.classList.add("slick-row-highlighted");
      if (!cellNode) {
        cellNode =
          (rowNode.querySelector(
            `.slick-cell.l${cell}, .slick-cell.c${cell}`
          ) as HTMLElement) ||
          (typeof grid.getCellNode === "function"
            ? (grid.getCellNode(row, cell) as HTMLElement)
            : null);
      }
      if (cellNode) {
        cellNode.classList.add("slick-cell-highlighted");
      }
      if (delta > 0) {
        rowNode.classList.add(
          "slick-row-expanded",
          "slick-row-has-expanded",
          "slick-row-active-expanded"
        );
        rowNode.style.setProperty("height", `${targetHeight}px`, "important");
        if (cellNode) {
          cellNode.classList.add(
            "slick-cell-expanded-content",
            "slick-cell-active-expanded"
          );
          cellNode.style.setProperty("height", "100%", "important");
          cellNode.style.setProperty(
            "overflow-y",
            overflowY || "auto",
            "important"
          );
        }
      }
    }

    if (delta > 0) {
      const allRows = container.querySelectorAll(".slick-row");
      allRows.forEach((r: any) => {
        if (r === rowNode) return;
        const origTop =
          r.dataset && r.dataset.originalTop !== undefined
            ? parseFloat(r.dataset.originalTop)
            : parseFloat(r.style.top);
        if (!isNaN(origTop) && origTop > targetRowTop) {
          if (r.dataset && r.dataset.originalTop === undefined) {
            r.dataset.originalTop = `${origTop}px`;
          }
          r.style.top = `${origTop + delta}px`;
          r.classList.add("slick-row-shifted-down");
        }
      });

      const canvas = container.querySelector(".grid-canvas") as HTMLElement;
      if (canvas) {
        const origCanvasHeight =
          canvas.dataset && canvas.dataset.originalHeight !== undefined
            ? parseFloat(canvas.dataset.originalHeight)
            : parseFloat(canvas.style.height);
        if (!isNaN(origCanvasHeight)) {
          if (canvas.dataset && canvas.dataset.originalHeight === undefined) {
            canvas.dataset.originalHeight = `${origCanvasHeight}px`;
          }
          canvas.style.height = `${origCanvasHeight + delta}px`;
        }
      }
    }
  };

  const collapseFullRow = (preserveModalSavedState: boolean = false) => {
    if (activeRowState) {
      activeRowState = null;
    }
    if (!preserveModalSavedState) {
      savedModalRowState = null;
    }
    clearRowHighlightStyles();

    const container = getGridContainerElement();

    if (container) {
      const shiftedRows = container.querySelectorAll(
        ".slick-row-shifted-down, .slick-row[data-original-top]"
      );
      shiftedRows.forEach((r: any) => {
        if (r.dataset && r.dataset.originalTop !== undefined) {
          r.style.top = r.dataset.originalTop;
          delete r.dataset.originalTop;
        }
        r.classList.remove("slick-row-shifted-down");
      });

      const canvas = container.querySelector(".grid-canvas") as HTMLElement;
      if (
        canvas &&
        canvas.dataset &&
        canvas.dataset.originalHeight !== undefined
      ) {
        canvas.style.height = canvas.dataset.originalHeight;
        delete canvas.dataset.originalHeight;
      }

      const expandedRows = container.querySelectorAll(
        ".slick-row-expanded, .slick-row-has-expanded, .slick-row-active-expanded"
      );
      expandedRows.forEach((r: any) => {
        r.classList.remove(
          "slick-row-expanded",
          "slick-row-has-expanded",
          "slick-row-active-expanded"
        );
        r.style.height = "";
        try {
          r.style.removeProperty("height");
        } catch (err) {}
      });

      const cells = container.querySelectorAll(
        ".slick-cell-highlighted, .slick-cell-expanded-content, .slick-cell-active-expanded"
      );
      cells.forEach((c: any) => {
        c.classList.remove(
          "slick-cell-highlighted",
          "slick-cell-expanded-content",
          "slick-cell-active-expanded"
        );
        c.style.height = "";
        c.style.overflowY = "";
        try {
          c.style.removeProperty("height");
          c.style.removeProperty("overflow-y");
        } catch (err) {}
      });
    }
  };

  const expandFullRow = (
    row: number,
    cell: number,
    options?: ExpandFullRowOptions
  ) => {
    const shouldToggle = options?.toggle !== undefined ? options.toggle : true;
    const ensureVisible =
      options?.ensureVisible !== undefined ? options.ensureVisible : true;

    if (
      shouldToggle &&
      activeRowState &&
      activeRowState.row === row &&
      activeRowState.cell === cell
    ) {
      collapseFullRow();
      return;
    }

    collapseFullRow();

    if (
      row === null ||
      row === undefined ||
      cell === null ||
      cell === undefined ||
      row < 0 ||
      cell < 0
    ) {
      return;
    }

    const cols = typeof grid.getColumns === "function" ? grid.getColumns() : [];
    if (!cols || !cols[cell]) return;
    const colDef = cols[cell];
    if (
      colDef.id === "_expand" ||
      colDef.id === "_id" ||
      colDef.id === "_parentId"
    ) {
      return;
    }

    const cellNode =
      typeof grid.getCellNode === "function"
        ? (grid.getCellNode(row, cell) as HTMLElement)
        : null;
    if (!cellNode) return;

    applyRowHighlightStyles(row, colDef.id);

    const rawDomText = (cellNode.textContent || "").trim();
    const rowItem =
      typeof grid.getDataItem === "function" ? grid.getDataItem(row) : null;
    const rawItemVal = rowItem && colDef.field ? rowItem[colDef.field] : null;
    const fallbackText = rawItemVal != null ? String(rawItemVal).trim() : "";
    const textContent = rawDomText.length > 0 ? rawDomText : fallbackText;

    const rawWidth =
      colDef.width || cellNode.offsetWidth || cellNode.clientWidth || 100;
    const effectiveWidth = Math.max(30, rawWidth - 16);
    const fontOpts = extractComputedFontOptions(cellNode);

    let N = calculateLineCount(textContent, effectiveWidth, fontOpts);

    cellNode.classList.add("slick-cell-expanded-content");
    const measuredScrollHeight =
      typeof cellNode.scrollHeight === "number" ? cellNode.scrollHeight : 0;
    N = reconcileDomLineCount(N, measuredScrollHeight, 18, 6);

    const heightState = getHeightAndScrollState(N, 18, 8, 25, 20);
    const targetHeight = heightState.height;
    const overflowY = heightState.overflowY;

    const delta = targetHeight - 25;
    const vp = getViewportElement();

    activeRowState = {
      row,
      cell,
      colId: colDef.id,
      targetHeight,
      delta,
      overflowY,
      scrollTopSnap: vp ? vp.scrollTop || 0 : 0,
      scrollLeftSnap: vp ? vp.scrollLeft || 0 : 0,
    };

    const rowNode = (
      cellNode.closest ? cellNode.closest(".slick-row") : cellNode.parentElement
    ) as HTMLElement;

    if (rowNode) {
      rowNode.classList.add("slick-row-highlighted");
    }
    cellNode.classList.add("slick-cell-highlighted");

    if (targetHeight <= 25) {
      cellNode.classList.remove("slick-cell-expanded-content");
      armScrollCollapseGuard(220);
      return;
    }

    if (rowNode) {
      rowNode.classList.add(
        "slick-row-expanded",
        "slick-row-has-expanded",
        "slick-row-active-expanded"
      );
      rowNode.style.setProperty("height", `${targetHeight}px`, "important");

      cellNode.classList.add(
        "slick-cell-expanded-content",
        "slick-cell-active-expanded"
      );
      cellNode.style.setProperty("height", "100%", "important");
      cellNode.style.setProperty("overflow-y", overflowY, "important");

      const containerEl = getGridContainerElement();

      if (containerEl) {
        const rowTop = parseFloat(rowNode.style.top) || rowNode.offsetTop;
        const allRows = containerEl.querySelectorAll(".slick-row");
        allRows.forEach((r: any) => {
          if (r === rowNode) return;
          const rTop = parseFloat(r.style.top);
          if (!isNaN(rTop) && rTop > rowTop) {
            if (r.dataset && r.dataset.originalTop === undefined) {
              r.dataset.originalTop = `${rTop}px`;
            }
            r.style.top = `${rTop + delta}px`;
            r.classList.add("slick-row-shifted-down");
          }
        });

        const canvas = containerEl.querySelector(".grid-canvas") as HTMLElement;
        if (canvas) {
          const currentCanvasHeight = parseFloat(canvas.style.height);
          if (
            !isNaN(currentCanvasHeight) &&
            canvas.dataset &&
            canvas.dataset.originalHeight === undefined
          ) {
            canvas.dataset.originalHeight = `${currentCanvasHeight}px`;
            canvas.style.height = `${currentCanvasHeight + delta}px`;
          }
        }
      }

      armScrollCollapseGuard(240);
      if (ensureVisible) {
        revealExpandedRowInViewport(rowNode, targetHeight);
      }
    }
  };

  (grid as any).expandFullRow = expandFullRow;
  (grid as any).collapseFullRow = collapseFullRow;
  (grid as any).expandActiveCell = expandFullRow;
  (grid as any).dismissFloatingCell = collapseFullRow;
  (grid as any).getActiveRowState = () => activeRowState;
  (grid as any).reapplyActiveRowState = reapplyActiveRowState;
  (grid as any).applyRowHighlightStyles = applyRowHighlightStyles;
  (grid as any).clearRowHighlightStyles = clearRowHighlightStyles;

  // Follow active row when Event Details sidebar is open, or expand/re-sync clicked or keyboard-focused cell
  grid.onActiveCellChanged.subscribe((e: any, args: any) => {
    if (
      !args ||
      args.row === null ||
      args.row === undefined ||
      args.cell === null ||
      args.cell === undefined
    ) {
      handledClickCell = null;
      const isModalOpen =
        typeof document !== "undefined" &&
        document.body &&
        document.body.classList.contains("bp4-overlay-open");
      if (savedModalRowState || isModalOpen) {
        if (!savedModalRowState && activeRowState) {
          savedModalRowState = activeRowState;
        }
        collapseFullRow(true);
      } else {
        collapseFullRow();
      }
      return;
    }

    const recentClick =
      handledClickCell &&
      handledClickCell.row === args.row &&
      handledClickCell.cell === args.cell &&
      Date.now() - handledClickCell.ts < 300
        ? handledClickCell
        : null;
    handledClickCell = null;

    if (recentClick) {
      if (recentClick.action === "expanded") {
        armScrollCollapseGuard(180);
        expandFullRow(args.row, args.cell, {
          toggle: false,
          ensureVisible: true,
        });
      }
    } else {
      armScrollCollapseGuard(180);
      expandFullRow(args.row, args.cell, {
        toggle: false,
        ensureVisible: true,
      });
    }

    if (suppressActiveCellExpandSync) {
      return;
    }
    const curProps = (grid as any)._tadProps || props;
    const item = grid.getDataItem(args.row);
    if (!item || item._isLeaf === false) return;

    if (
      curProps.expandedRowIndex !== null &&
      curProps.expandedRowIndex !== undefined
    ) {
      if (args.row !== curProps.expandedRowIndex) {
        curProps.onExpandEvent?.(item, args.row, true);
      }
    }
  });

  // Frozen header scroll elevation + state persistence across virtual scrolling & viewport rebuilds
  grid.onScroll.subscribe((e: any, scrollArgs: any) => {
    const vp = getViewportElement();
    const curTop =
      scrollArgs && typeof scrollArgs.scrollTop === "number"
        ? scrollArgs.scrollTop
        : vp
        ? vp.scrollTop || 0
        : 0;
    const curLeft =
      scrollArgs && typeof scrollArgs.scrollLeft === "number"
        ? scrollArgs.scrollLeft
        : vp
        ? vp.scrollLeft || 0
        : 0;

    const containerEl =
      document.getElementById(containerId) ||
      (typeof (grid as any).getContainerNode === "function"
        ? (grid as any).getContainerNode()
        : null);
    if (containerEl) {
      containerEl.classList.toggle("is-scrolled", curTop > 0);
      const headerScroller = containerEl.querySelector(
        ".slick-header"
      ) as HTMLElement | null;
      if (headerScroller && headerScroller.scrollLeft !== curLeft) {
        headerScroller.scrollLeft = curLeft;
      }
    }

    if (!activeRowState) return;
    activeRowState.scrollTopSnap = curTop;
    activeRowState.scrollLeftSnap = curLeft;
    reapplyActiveRowState();
  });

  grid.onViewportChanged.subscribe(() => {
    if (activeRowState) {
      reapplyActiveRowState();
    }
  });

  // Escape key dismisses highlight and collapses row
  const handleGridEscape = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      isHintOverlayOpen() ||
      isKeymapOverlayOpen() ||
      isEditableTarget(e.target)
    ) {
      return;
    }
    if (e.key === "Escape" || e.keyCode === 27) {
      collapseFullRow();
    }
  };
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    window.addEventListener("keydown", handleGridEscape);
  }

  // Cross-component overlay event bus listener:
  // When modal overlay opens, save state and collapse DOM; restore on dialog close without data change
  const unsubDismissExpand = onDismissGridCellExpand(() => {
    if (activeRowState) {
      savedModalRowState = activeRowState;
    }
    collapseFullRow(true);
  });

  const unsubParseDialogClosed = onParseDialogClosed(() => {
    if (!activeRowState && savedModalRowState) {
      activeRowState = savedModalRowState;
      savedModalRowState = null;
    }
    if (activeRowState) {
      applyRowHighlightStyles(activeRowState.row, activeRowState.colId);
      reapplyActiveRowState();
    }
  });

  // Enter or Space key toggles / opens Event Details for active row; Escape dismisses highlight and collapses row
  grid.onKeyDown.subscribe((e: any, args: any) => {
    if (e.key === "Escape" || e.keyCode === 27) {
      collapseFullRow();
    }
    const curProps = (grid as any)._tadProps || props;
    if (
      e.key === "Enter" ||
      e.key === " " ||
      e.keyCode === 13 ||
      e.keyCode === 32
    ) {
      if (grid.getEditorLock().isActive()) return;
      const active = grid.getActiveCell();
      if (active && active.row !== null && active.row !== undefined) {
        const item = grid.getDataItem(active.row);
        if (item && item._isLeaf !== false) {
          curProps.onExpandEvent?.(item, active.row, true);
          e.preventDefault();
          e.stopPropagation();
        }
      }
    }
  });

  const handleGridClick = (e: any, args: any) => {
    const curProps = (grid as any)._tadProps || props;
    const columns = grid.getColumns();
    if (!columns || !columns[args.cell]) return;
    const col = columns[args.cell];
    var item = grid.getDataItem(args.row);

    if (col && col.id === "_expand") {
      handledClickCell = {
        row: args.row,
        cell: args.cell,
        action: "collapsed",
        ts: Date.now(),
      };
      collapseFullRow();
      if (item && item._isLeaf !== false) {
        const wasExpandedOnThisRow = curProps.expandedRowIndex === args.row;
        suppressActiveCellExpandSync = true;
        try {
          grid.setActiveCell(args.row, 0);
        } finally {
          suppressActiveCellExpandSync = false;
        }
        grid.focus();
        curProps.onExpandEvent?.(item, args.row, !wasExpandedOnThisRow);
      }
      return;
    }

    const needsSidebarSync =
      curProps.expandedRowIndex !== null &&
      curProps.expandedRowIndex !== undefined &&
      curProps.expandedRowIndex !== args.row &&
      Boolean(item && item._isLeaf !== false);

    const isClickingSameActiveCell = Boolean(
      activeRowState &&
        activeRowState.row === args.row &&
        activeRowState.cell === args.cell
    );

    if (isClickingSameActiveCell) {
      handledClickCell = {
        row: args.row,
        cell: args.cell,
        action: "collapsed",
        ts: Date.now(),
      };
      collapseFullRow();
      if (needsSidebarSync) {
        curProps.onExpandEvent?.(item, args.row, true);
      }
      const cellVal = item && col ? item[col.id] : null;
      curProps.onGridClick?.(args.row, args.cell, item, col?.id, cellVal);
      return;
    }

    armScrollCollapseGuard(180);
    handledClickCell = {
      row: args.row,
      cell: args.cell,
      action: "expanded",
      ts: Date.now(),
    };
    expandFullRow(args.row, args.cell, {
      toggle: false,
      ensureVisible: true,
    });

    if (needsSidebarSync) {
      const prevActive =
        typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;
      if (
        prevActive &&
        prevActive.row === args.row &&
        prevActive.cell === args.cell
      ) {
        curProps.onExpandEvent?.(item, args.row, true);
      } else {
        grid.setActiveCell(args.row, args.cell ?? 0);
      }
    }

    const cellVal = item && col ? item[col.id] : null;
    curProps.onGridClick?.(args.row, args.cell, item, col.id, cellVal);
  };

  grid.onClick.subscribe(handleGridClick);

  const cleanup = () => {
    collapseFullRow();
    if (
      typeof window !== "undefined" &&
      typeof window.removeEventListener === "function"
    ) {
      window.removeEventListener("keydown", handleGridEscape);
    }
    if (typeof unsubDismissExpand === "function") {
      unsubDismissExpand();
    }
    if (typeof unsubParseDialogClosed === "function") {
      unsubParseDialogClosed();
    }
  };

  return {
    collapseFullRow,
    expandFullRow,
    reapplyActiveRowState,
    applyRowHighlightStyles,
    clearRowHighlightStyles,
    revealExpandedRowInViewport,
    handleGridClick,
    handleGridEscape,
    cleanup,
  };
}

export function useGridCellExpand(
  gridState: GridState | null,
  dataView: PagedDataView | null | undefined,
  props: DataGridProps
) {
  const prevExpandedRowIndexRef = React.useRef<number | null | undefined>(
    props.expandedRowIndex
  );
  const gridStateRef = React.useRef(gridState);
  gridStateRef.current = gridState;
  const dataViewRef = React.useRef(dataView);
  dataViewRef.current = dataView;
  const propsRef = React.useRef(props);
  propsRef.current = props;

  const getZoneTargetElement = React.useCallback((): HTMLElement | null => {
    const gs = gridStateRef.current;
    const container =
      (gs?.grid && typeof gs.grid.getContainerNode === "function"
        ? gs.grid.getContainerNode()
        : null) ||
      (gs?.containerId && typeof document !== "undefined"
        ? document.getElementById(gs.containerId)
        : null);
    if (!container) return null;
    if (typeof container.closest === "function") {
      const outer = container.closest(".gridPaneOuter") as HTMLElement | null;
      if (outer) return outer;
    }
    return container;
  }, []);

  React.useEffect(() => {
    const zoneEl = getZoneTargetElement();
    if (!zoneEl) return;

    const handleMouseDown = () => {
      setFocusZone("grid");
    };
    zoneEl.addEventListener?.("mousedown", handleMouseDown);

    return () => {
      zoneEl.removeEventListener?.("mousedown", handleMouseDown);
    };
  }, [gridState, getZoneTargetElement]);

  React.useEffect(() => {
    if (!gridState?.grid) return;

    const writeClipboardText = (text: string): boolean => {
      const clip = propsRef.current.clipboard;
      if (clip && typeof clip.writeText === "function") {
        clip.writeText(text);
        return true;
      }
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text);
        return true;
      }
      return false;
    };

    const isRealDataColumn = (colDef: any): boolean =>
      Boolean(
        colDef &&
          colDef.id !== "_expand" &&
          colDef.id !== "_id" &&
          colDef.id !== "_parentId" &&
          (colDef.field || colDef.id)
      );

    const jumpToRow = (rowIndex: number): boolean => {
      const grid = gridStateRef.current?.grid;
      const dv = dataViewRef.current;
      if (!grid || !dv) return false;
      const itemCount = typeof dv.getLength === "function" ? dv.getLength() : 0;
      if (itemCount <= 0) return false;

      const cols = typeof grid.getColumns === "function" ? grid.getColumns() : [];
      if (!Array.isArray(cols) || cols.length === 0) return false;

      const minCol = cols[0]?.id === "_expand" ? 1 : 0;
      const maxCol = Math.max(minCol, cols.length - 1);

      const active =
        typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;
      const currentCol =
        active && active.cell !== null && active.cell !== undefined
          ? Math.max(minCol, Math.min(maxCol, active.cell))
          : minCol;
      const clamped = Math.max(0, Math.min(itemCount - 1, Math.floor(rowIndex)));

      if (typeof grid.setActiveCell === "function") {
        grid.setActiveCell(clamped, currentCol);
      }
      if (typeof grid.scrollRowIntoView === "function") {
        grid.scrollRowIntoView(clamped, false);
      }
      if (typeof grid.scrollCellIntoView === "function") {
        grid.scrollCellIntoView(clamped, currentCol);
      }
      return true;
    };

    const controller: GridNavController = {
      moveCell: (dRow: number, dCol: number): boolean => {
        const grid = gridStateRef.current?.grid;
        const dv = dataViewRef.current;
        if (!grid || !dv) return false;
        const totalRows = typeof dv.getLength === "function" ? dv.getLength() : 0;
        if (totalRows <= 0) return false;

        const cols = typeof grid.getColumns === "function" ? grid.getColumns() : [];
        if (!Array.isArray(cols) || cols.length === 0) return false;

        const minCol = cols[0]?.id === "_expand" ? 1 : 0;
        const maxCol = Math.max(minCol, cols.length - 1);

        const active =
          typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;

        let nextRow: number;
        let nextCol: number;
        if (
          !active ||
          active.row === null ||
          active.row === undefined ||
          active.cell === null ||
          active.cell === undefined
        ) {
          nextRow = 0;
          nextCol = minCol;
        } else {
          nextRow = Math.max(0, Math.min(totalRows - 1, active.row + dRow));
          nextCol = Math.max(minCol, Math.min(maxCol, active.cell + dCol));
        }

        if (typeof grid.setActiveCell === "function") {
          grid.setActiveCell(nextRow, nextCol);
        }
        if (typeof grid.scrollRowIntoView === "function") {
          grid.scrollRowIntoView(nextRow, false);
        }
        if (typeof grid.scrollCellIntoView === "function") {
          grid.scrollCellIntoView(nextRow, nextCol);
        }
        return true;
      },

      moveToRow: (rowIndex: number): boolean => jumpToRow(rowIndex),

      moveToLastRow: (): boolean => {
        const dv = dataViewRef.current;
        const itemCount =
          dv && typeof dv.getLength === "function" ? dv.getLength() : 0;
        if (itemCount <= 0) return false;
        return jumpToRow(itemCount - 1);
      },

      getActiveColumnId: (): string | null => {
        const grid = gridStateRef.current?.grid;
        if (!grid) return null;
        const cols = typeof grid.getColumns === "function" ? grid.getColumns() : [];
        if (!Array.isArray(cols) || cols.length === 0) return null;

        const active =
          typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;
        if (active && active.cell !== null && active.cell !== undefined) {
          const activeCol = cols[active.cell];
          if (isRealDataColumn(activeCol)) {
            return String(activeCol.field || activeCol.id);
          }
        }

        for (let i = 0; i < cols.length; i++) {
          if (isRealDataColumn(cols[i])) {
            return String(cols[i].field || cols[i].id);
          }
        }
        return null;
      },

      openActiveRowDetail: (): boolean => {
        const grid = gridStateRef.current?.grid;
        const dv = dataViewRef.current;
        const curProps = propsRef.current;
        if (!grid || typeof curProps.onExpandEvent !== "function") return false;

        const active =
          typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;
        let rowIdx: number | null =
          active && active.row !== null && active.row !== undefined
            ? active.row
            : null;

        if (rowIdx === null) {
          const totalRows = dv && typeof dv.getLength === "function" ? dv.getLength() : 0;
          if (totalRows <= 0) return false;
          for (let i = 0; i < Math.min(totalRows, 20); i++) {
            const candidate =
              (typeof grid.getDataItem === "function" ? grid.getDataItem(i) : null) ||
              (typeof dv.getItem === "function" ? dv.getItem(i) : null);
            if (candidate && candidate._isLeaf !== false) {
              rowIdx = i;
              break;
            }
          }
          if (rowIdx === null) {
            rowIdx = 0;
          }
        }

        const item =
          (typeof grid.getDataItem === "function" ? grid.getDataItem(rowIdx) : null) ||
          (dv && typeof dv.getItem === "function" ? dv.getItem(rowIdx) : null);
        if (!item || item._isLeaf === false) return false;

        curProps.onExpandEvent(item, rowIdx, true);
        return true;
      },

      copyActiveCell: (): boolean => {
        const grid = gridStateRef.current?.grid;
        if (!grid) return false;
        const active =
          typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;
        if (!active || active.row == null || active.cell == null) return false;

        const cols = typeof grid.getColumns === "function" ? grid.getColumns() : [];
        const colDef = cols[active.cell];
        if (!colDef || colDef.id === "_expand") return false;

        const item =
          typeof grid.getDataItem === "function" ? grid.getDataItem(active.row) : null;
        if (!item) return false;

        const key = colDef.field || colDef.id;
        const val = item[key];
        const text =
          val === null || val === undefined
            ? ""
            : typeof val === "object"
              ? JSON.stringify(val)
              : String(val);
        return writeClipboardText(text);
      },

      copyActiveRowJson: (): boolean => {
        const grid = gridStateRef.current?.grid;
        const dv = dataViewRef.current;
        if (!grid) return false;
        const active =
          typeof grid.getActiveCell === "function" ? grid.getActiveCell() : null;
        const rowIdx = active && active.row != null ? active.row : 0;
        const item =
          (typeof grid.getDataItem === "function" ? grid.getDataItem(rowIdx) : null) ||
          (dv && typeof dv.getItem === "function" ? dv.getItem(rowIdx) : null);
        if (!item) return false;

        const cleanObj: Record<string, any> = {};
        for (const k of Object.keys(item)) {
          if (!k.startsWith("_")) {
            cleanObj[k] = item[k];
          }
        }
        return writeClipboardText(JSON.stringify(cleanObj, null, 2));
      },

      focusGrid: (): boolean => {
        const grid = gridStateRef.current?.grid;
        if (grid && typeof grid.focus === "function") {
          grid.focus();
          return true;
        }
        const zoneEl = getZoneTargetElement();
        if (zoneEl && typeof zoneEl.querySelector === "function") {
          const focusTarget = zoneEl.querySelector(
            ".grid-canvas, .slick-viewport"
          ) as HTMLElement | null;
          if (focusTarget && typeof focusTarget.focus === "function") {
            focusTarget.focus();
            return true;
          }
        }
        return false;
      },

      getActiveRowIndex: (): number | null => {
        const grid = gridStateRef.current?.grid;
        if (!grid || typeof grid.getActiveCell !== "function") return null;
        const active = grid.getActiveCell();
        return active && active.row !== null && active.row !== undefined
          ? active.row
          : null;
      },
    };

    return registerGridNavController(controller);
  }, [gridState, getZoneTargetElement]);

  React.useEffect(() => {
    if (gridState && gridState.grid) {
      (gridState.grid as any)._tadProps = props;
      const oldRow = prevExpandedRowIndexRef.current;
      const newRow = props.expandedRowIndex;
      prevExpandedRowIndexRef.current = newRow;

      if (oldRow !== null && oldRow !== undefined) {
        gridState.grid.invalidateRow(oldRow);
      }
      if (newRow !== null && newRow !== undefined) {
        gridState.grid.invalidateRow(newRow);
        gridState.grid.scrollRowIntoView(newRow, false);
      }
      gridState.grid.render();
    }
  }, [props.expandedRowIndex]);

  // Window keydown handler for ArrowUp and ArrowDown to navigate Event Details
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        isHintOverlayOpen() ||
        isKeymapOverlayOpen() ||
        isEditableTarget(e.target) ||
        isModalDialogOpen()
      ) {
        return;
      }

      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (!gridState || !gridState.grid || !dataView) return;
        const totalRows = dataView.getLength();
        if (totalRows <= 0) return;

        const active = gridState.grid.getActiveCell();
        if (
          (!active || active.row === null || active.row === undefined) &&
          (props.expandedRowIndex === null ||
            props.expandedRowIndex === undefined)
        ) {
          return;
        }

        const currentRow =
          active && active.row !== null && active.row !== undefined
            ? active.row
            : props.expandedRowIndex!;

        const currentCol =
          active && active.cell !== null && active.cell !== undefined
            ? active.cell
            : 0;

        let targetRow = currentRow;
        if (e.key === "ArrowUp") {
          targetRow = Math.max(0, currentRow - 1);
        } else if (e.key === "ArrowDown") {
          targetRow = Math.min(totalRows - 1, currentRow + 1);
        }

        if (targetRow !== currentRow) {
          e.preventDefault();
          e.stopPropagation();
          const targetItem = gridState.grid.getDataItem(targetRow);
          if (targetItem && targetItem._isLeaf !== false) {
            gridState.grid.setActiveCell(targetRow, currentCol);
            gridState.grid.scrollRowIntoView(targetRow, false);
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [props.expandedRowIndex, dataView, gridState, props.onExpandEvent]);
}
