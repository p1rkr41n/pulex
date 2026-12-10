/**
 *
 * A DataGrid component, implemented using SlickGrid.
 *
 * This is a refactor of the original GridPane that decouples SlickGrid from Tad. The goal is to define a virtual DataGrid React
 * component that does not have any Tad or SlickGrid details in the
 */
import _ from "lodash";
import * as React from "react";
import { Spinner } from "@blueprintjs/core";
import { useRef, useState, useEffect } from "react";
import ReactDOM from "react-dom/client";
import * as reltab from "reltab";
import { ColumnType, NumericColumnHistogramData } from "reltab";
import * as SlickGrid from "slickgrid-es6";
import {
  VictoryAxis,
  VictoryBar,
  VictoryBrushContainer,
  VictoryChart,
} from "victory";
import { CellFormatter } from "../FormatOptions";
import { DataRow, PagedDataView } from "../PagedDataView";
import { computeNextSortKey } from "../ViewParams";
import { Cell } from "./SelectionChangeData";
import { SimpleClipboard } from "./SimpleClipboard";
import {
  GridState,
  getColWidth,
  getInitialColWidthsMap,
  mkSlickColMap,
  autoFitGridColumn,
  getGridCols,
  areColumnsEqual,
  resolveHeaderColumnDef,
  syncHeaderSortButtonElement,
  updateHeaderSortButtons,
} from "./grid/useGridColumnLayout";
import {
  setupGridCellExpand,
  useGridCellExpand,
} from "./grid/useGridCellExpand";
import { setupGridClipboard } from "./grid/useGridClipboard";
import {
  attachGridContextMenuHandler,
  useGridContextMenu,
  GridContextMenu,
} from "./grid/useGridContextMenu";
import "./DataGrid.less";

const { Slick } = SlickGrid;

export type OpenURLFn = (url: string) => void;
export { autoFitGridColumn };

export interface DataGridScrollController {
  getViewportScroll: () => { scrollTop: number; scrollLeft: number };
  restoreViewportScroll: (scrollTop: number, scrollLeft: number) => void;
  getActiveCell: () => { row: number | null; col: number | null };
  restoreActiveCell: (row: number | null, col: number | null) => void;
}

let divCounter = 0;

const genContainerId = (): string => `epGrid${divCounter++}`;

const baseGridOptions = {
  multiColumnSort: true,
  headerRowHeight: 80,
  rowHeight: 25,
  explicitInitialization: true,
};

interface NumericColumnHistogramProps {
  histData: NumericColumnHistogramData;
  colType: ColumnType;
  onHistogramBrushRange?: (
    colId: string,
    range: [number, number] | null
  ) => void;
  onHistogramBrushFilter?: (
    colId: string,
    range: [number, number] | null
  ) => void;
}

// gross hack to round to two decimal places:
function round(value: number, decimals: number): number {
  return Number(
    Math.round(Number(value.toString() + "e" + decimals.toString())) +
      "e-" +
      decimals
  );
}

const NumericColumnHistogram = ({
  colType,
  histData,
  onHistogramBrushRange,
  onHistogramBrushFilter,
}: NumericColumnHistogramProps) => {
  const {
    colId,
    binWidth,
    niceMinVal,
    niceMaxVal,
    binData,
    brushMinVal,
    brushMaxVal,
  } = histData;
  const chartData = binData.map((count: number, binIndex: number) => ({
    binMid: niceMinVal + (binIndex + 0.5) * binWidth,
    count,
  }));
  const fmtOpts = {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
    useGrouping: true,
  };

  const handleBrush = (brushInfo: any) => {
    onHistogramBrushRange?.(colId, brushInfo.x);
  };
  const handleBrushEnd = (brushInfo: any) => {
    let [minVal, maxVal] = brushInfo.x;
    if (colType.kind === "integer") {
      minVal = Math.round(minVal);
      maxVal = Math.round(maxVal);
    } else {
      minVal = round(minVal, 2);
      maxVal = round(maxVal, 2);
    }
    onHistogramBrushFilter?.(colId, [minVal, maxVal]);
  };

  return (
    <VictoryChart
      padding={60}
      domain={{ x: [niceMinVal, niceMaxVal + binWidth * 2] }}
      containerComponent={
        <VictoryBrushContainer
          responsive={true}
          brushDimension="x"
          brushDomain={{ x: [brushMinVal, brushMaxVal] }}
          onBrushDomainChange={handleBrush}
          onBrushDomainChangeEnd={handleBrushEnd}
        />
      }
    >
      <VictoryAxis
        tickValues={[niceMinVal, niceMaxVal]}
        tickFormat={(tick: number) => tick.toLocaleString(undefined, fmtOpts)}
        style={{
          axis: { stroke: "none" },
          tickLabels: { fontSize: 40 },
        }}
      />
      <VictoryAxis
        dependentAxis
        tickCount={2}
        style={{
          axis: { stroke: "none" },
          tickLabels: { fontSize: 40 },
        }}
      />
      <VictoryBar
        style={{ data: { fill: "rgb(25, 118, 210)" } }}
        data={chartData}
        x="binMid"
        y="count"
      />
    </VictoryChart>
  );
};

const getGridOptions = ({ showColumnHistograms, histoMap }: DataGridProps) => {
  const histoCount = histoMap ? Object.keys(histoMap).length : 0;

  const showHeaderRow = showColumnHistograms && histoCount > 0;
  const gridOptions = {
    ...baseGridOptions,
    showHeaderRow,
  };
  return gridOptions;
};

/* Create grid from the specified set of columns */
const createGrid = (
  containerId: string,
  columns: any,
  dataView: any,
  props: DataGridProps
) => {
  const {
    histoMap,
    onViewportChanged,
    onHistogramBrushRange,
    onHistogramBrushFilter,
    onSetSortKey,
    onGridSelectionChange,
    onSetColumnOrder,
    clipboard,
    embedded,
  } = props;

  // Layer 2: Clean DOM container to avoid leftover elements or duplicate headers
  const container = document.getElementById(containerId);
  if (container) {
    container.innerHTML = "";
  }

  const gridOptions = {
    ...getGridOptions(props),
    explicitInitialization: true,
  };
  let grid = new Slick.Grid(`#${containerId}`, dataView, columns, gridOptions);
  (grid as any)._tadProps = props;
  if (Array.isArray(columns)) {
    columns.forEach((col: any) => {
      if (col) col._grid = grid;
    });
  }

  const expandCtrl = setupGridCellExpand(grid, containerId, props);

  (grid as any).autoFitColumn = (colId: string) =>
    autoFitGridColumn(grid, colId, (grid as any)._tadProps || props);

  const clipboardCtrl = setupGridClipboard(grid, {
    clipboard,
    embedded,
    collapseFullRow: () => expandCtrl.collapseFullRow(),
    onGridSelectionChange,
  });

  const updateViewportDebounced = _.debounce(() => {
    const vp = grid.getViewport();
    if (vp) {
      onViewportChanged?.(vp.top, vp.bottom);
    }
  }, 100);

  grid.onViewportChanged.subscribe(() => {
    updateViewportDebounced();
  });

  grid.onHeaderRowCellRendered.subscribe((e: any, { node, column }: any) => {
    console.log("onHeaderRowCellRendered: ", column);
    if (dataView && histoMap && column && column.id && histoMap[column.id]) {
      const histo = histoMap[column.id];
      const colType = dataView.schema.columnType(column.id);
      const root = ReactDOM.createRoot(node);
      root.render(
        <NumericColumnHistogram
          histData={histo}
          colType={colType}
          onHistogramBrushRange={onHistogramBrushRange}
          onHistogramBrushFilter={onHistogramBrushFilter}
        />
      );
      node.classList.add("slick-editable");
    } else {
      console.log("*** no histo for column: ", column?.id);
    }
  });

  grid.onHeaderCellRendered.subscribe((e: any, args: any) => {
    const { node, column } = args;
    if (!node || !column) return;
    const sortCols = grid.getSortColumns() || [];
    const sc = sortCols.find((s: any) => s && s.columnId === column.id);
    syncHeaderSortButtonElement(node, column, sc ? sc.sortAsc : undefined);
  });

  grid.onSort.subscribe((e: any, args: any) => {
    expandCtrl.collapseFullRow();
    if (!args || !args.sortCols) return;
    const sortKey = args.sortCols
      .filter((sc: any) => sc && sc.sortCol && sc.sortCol.field)
      .map((sc: any) => [sc.sortCol.field, sc.sortAsc]);
    onSetSortKey?.(sortKey);
    setTimeout(() => {
      updateHeaderSortButtons(containerId, grid);
    }, 0);
  });

  if (
    grid.onColumnsResized &&
    typeof grid.onColumnsResized.subscribe === "function"
  ) {
    grid.onColumnsResized.subscribe(() => {
      const gs: GridState | undefined = (grid as any)._gridState;
      const cols =
        typeof grid.getColumns === "function" ? grid.getColumns() : [];
      if (gs && gs.colWidthsMap && Array.isArray(cols)) {
        if (!gs.userResizedCols) {
          gs.userResizedCols = new Set<string>();
        }
        for (const col of cols) {
          if (!col || !col.id || col.id.startsWith("_")) continue;
          if (
            typeof col.width === "number" &&
            gs.colWidthsMap[col.id] !== col.width
          ) {
            gs.colWidthsMap[col.id] = col.width;
            gs.userResizedCols.add(col.id);
          }
        }
      }
      updateHeaderSortButtons(containerId, grid);
    });
  }

  // Intercept header clicks in capture phase: 3-state sort (= -> ▲ -> ▼ -> =) ONLY on sort button!
  const containerElem =
    (grid.getContainerNode && grid.getContainerNode()) ||
    document.getElementById(containerId);
  if (containerElem) {
    containerElem.addEventListener(
      "click",
      (e: MouseEvent) => {
        const target = e.target as HTMLElement;
        if (!target || target.classList.contains("slick-resizable-handle")) {
          return;
        }
        const headerCol = target.closest(
          ".slick-header-column"
        ) as HTMLElement | null;
        if (!headerCol) return;

        // Prevent SlickGrid's native 2-state handleHeaderClick on all header clicks
        e.stopPropagation();
        e.stopImmediatePropagation();

        const sortBtn = target.closest(
          ".toad-header-sort-btn"
        ) as HTMLElement | null;
        if (!sortBtn) {
          return;
        }

        const cols =
          typeof grid.getColumns === "function" ? grid.getColumns() : [];
        const btnColId = sortBtn.dataset?.colId || headerCol.dataset?.colId;
        const colDef =
          (btnColId && cols.find((c: any) => c && c.id === btnColId)) ||
          resolveHeaderColumnDef(headerCol, cols);
        if (
          !colDef ||
          colDef.sortable !== true ||
          colDef.id === "_expand" ||
          colDef.id === "_pivot"
        ) {
          return;
        }

        const curProps: DataGridProps = (grid as any)._tadProps || props;
        const currentSortKey = curProps.sortKey || [];
        const nextSortKey = computeNextSortKey(currentSortKey, colDef.id, {
          multi: Boolean(e.shiftKey),
        });

        expandCtrl.collapseFullRow();
        if (typeof grid.setSortColumns === "function") {
          grid.setSortColumns(
            nextSortKey.map(([columnId, sortAsc]) => ({ columnId, sortAsc }))
          );
        }
        updateHeaderSortButtons(containerId, grid);
        curProps.onSetSortKey?.(nextSortKey);
      },
      true // capture phase!
    );

    // Double-click on header resizer handle auto-fits column width (Stream 3 & 6)
    containerElem.addEventListener(
      "dblclick",
      (e: MouseEvent) => {
        const target = e.target as HTMLElement;
        if (!target || !target.classList.contains("slick-resizable-handle"))
          return;

        const headerCol = target.closest(".slick-header-column") as HTMLElement;
        if (!headerCol) return;

        const cols = grid.getColumns();
        if (!cols || cols.length === 0) return;

        const colDef = resolveHeaderColumnDef(headerCol, cols);

        if (!colDef || colDef.id === "_expand" || colDef.resizable === false)
          return;

        e.stopPropagation();
        e.stopImmediatePropagation();
        e.preventDefault();

        const curProps = (grid as any)._tadProps || props;
        autoFitGridColumn(grid, colDef.id, curProps);
      },
      true // capture phase to prevent sort triggering!
    );
  }

  attachGridContextMenuHandler(grid, props);

  grid.onColumnsReordered.subscribe(() => {
    const cols = grid.getColumns();
    const displayColIds = cols
      .map((c: any) => c.field)
      .filter((cid: any) => cid[0] !== "_");
    onSetColumnOrder?.(displayColIds);
  });

  const origDestroy = grid.destroy;
  grid.destroy = () => {
    expandCtrl.cleanup();
    clipboardCtrl.cleanup();
    if (origDestroy && typeof origDestroy === "function") {
      origDestroy.call(grid);
    }
  };

  // Layer 2: Explicit Initialization with container dimension guarding
  const hasDimensions =
    container && container.clientHeight > 0 && container.clientWidth > 0;

  if (typeof grid.init === "function") {
    try {
      if (hasDimensions) {
        grid.init();
        (grid as any)._tadInitialized = true;
      }
    } catch (err) {
      console.warn("[DataGrid] Error during explicit grid.init():", err);
    }
  }

  setTimeout(() => {
    updateHeaderSortButtons(containerId, grid);
  }, 0);

  return grid;
};

const syncColumnWidthsForUpdate = (gs: GridState, props: DataGridProps) => {
  const { dataView, getColumnFormatter, activeTabId } = props;
  if (!dataView || !dataView.schema) return;

  if (!gs.colWidthsByTab) {
    gs.colWidthsByTab = new Map();
  }
  const tabKey = activeTabId || "__default__";
  if (gs.activeTabKey && gs.activeTabKey !== tabKey) {
    gs.colWidthsByTab.set(gs.activeTabKey, {
      colWidthsMap: gs.colWidthsMap || {},
      hasSampledDataWidths: Boolean(gs.hasSampledDataWidths),
      userResizedCols: gs.userResizedCols || new Set<string>(),
    });
    const restored = gs.colWidthsByTab.get(tabKey);
    if (restored) {
      gs.colWidthsMap = restored.colWidthsMap;
      gs.hasSampledDataWidths = restored.hasSampledDataWidths;
      gs.userResizedCols = restored.userResizedCols;
    } else {
      gs.colWidthsMap = getInitialColWidthsMap(getColumnFormatter, dataView);
      const hasRows =
        typeof dataView.getLength === "function" &&
        dataView.getLength() > 0 &&
        typeof dataView.getItem === "function" &&
        dataView.getItem(0) != null;
      gs.hasSampledDataWidths = hasRows;
      gs.userResizedCols = new Set<string>();
    }
  }
  gs.activeTabKey = tabKey;

  if (!gs.colWidthsMap) {
    gs.colWidthsMap = {};
  }
  if (!gs.userResizedCols) {
    gs.userResizedCols = new Set<string>();
  }

  const hasLoadedRows =
    typeof dataView.getLength === "function" &&
    dataView.getLength() > 0 &&
    typeof dataView.getItem === "function" &&
    dataView.getItem(0) != null;
  const shouldResampleLoadedRows = !gs.hasSampledDataWidths && hasLoadedRows;

  const schemaCols = Array.isArray(dataView.schema.columns)
    ? dataView.schema.columns
    : [];
  for (const cid of schemaCols) {
    if (!cid || (cid.startsWith("_") && cid !== "_pivot")) {
      continue;
    }
    const isMissing = gs.colWidthsMap[cid] === undefined;
    const canUpdate = !gs.userResizedCols.has(cid);
    if (isMissing || (shouldResampleLoadedRows && canUpdate)) {
      gs.colWidthsMap[cid] = getColWidth(getColumnFormatter, dataView, cid);
    }
  }
  if (hasLoadedRows) {
    gs.hasSampledDataWidths = true;
  }
};

/*
 * update grid from dataView
 */
const updateGrid = (gs: GridState, props: DataGridProps) => {
  const {
    dataView,
    getColumnFormatter,
    getColumnCssClassName,
    isPivoted,
    showHiddenColumns,
    displayColumns,
    pivotColumnDisplayName,
    sortKey,
  } = props;

  (gs.grid as any)._tadProps = props;
  (gs.grid as any)._gridState = gs;
  syncColumnWidthsForUpdate(gs, props);
  gs.slickColMap = mkSlickColMap(
    dataView!.schema,
    getColumnFormatter,
    getColumnCssClassName,
    pivotColumnDisplayName ?? "",
    gs.colWidthsMap!,
    props.expandedRowIndex
  );
  const gridCols = getGridCols(
    gs,
    isPivoted!,
    showHiddenColumns,
    getColumnFormatter,
    dataView!,
    displayColumns
  );

  const grid = gs.grid;
  (grid as any)._tadProps = props;
  if (Array.isArray(gridCols)) {
    gridCols.forEach((col: any) => {
      if (col) col._grid = grid;
    });
  }

  const gridOptions = getGridOptions(props);

  grid.setOptions(gridOptions);
  grid.setHeaderRowVisibility(gridOptions.showHeaderRow);

  // Guard setColumns: avoid destroying and recreating <style> rules on every pass
  const currentCols =
    typeof grid.getColumns === "function" ? grid.getColumns() : null;
  const colsChanged = !areColumnsEqual(currentCols, gridCols);
  if (colsChanged) {
    grid.setColumns(gridCols);
  }

  const prevDataView = (grid as any)._tadPrevDataView;
  const isSameDataView = prevDataView === dataView;
  (grid as any)._tadPrevDataView = dataView;

  // update sort columns:
  const vpSortKey = sortKey
    ? sortKey.map(([columnId, sortAsc]) => ({ columnId, sortAsc }))
    : [];
  grid.setSortColumns(vpSortKey);
  updateHeaderSortButtons(gs.containerId, grid);

  const container = document.getElementById(gs.containerId);
  const hasDimensions =
    container && container.clientHeight > 0 && container.clientWidth > 0;

  if (
    hasDimensions &&
    !(grid as any)._tadInitialized &&
    typeof grid.init === "function"
  ) {
    try {
      grid.init();
      (grid as any)._tadInitialized = true;
    } catch (err) {
      console.warn(
        "[DataGrid] Error during explicit grid.init() in updateGrid:",
        err
      );
    }
  }

  try {
    if (!isSameDataView) {
      if (typeof (grid as any).collapseFullRow === "function") {
        (grid as any).collapseFullRow();
      }
      grid.setData(dataView);
      grid.invalidateAllRows();
      grid.updateRowCount();
      if (hasDimensions) {
        grid.resizeCanvas(); // resize BEFORE render so viewport height is correct
        grid.render();
      }
    } else {
      // Fast path (Toad v2.0.5): Data has not changed.
      // Only column order/layout was updated; avoid full row invalidation & DOM reconstruction!
      if (hasDimensions) {
        grid.resizeCanvas();
        grid.render();
      }
    }
  } catch (err) {
    console.warn("[DataGrid] Error during grid data/render in updateGrid:", err);
  }

  // Double-frame layout stabilization: guarantee viewport height & rows are painted after DOM reflow
  requestAnimationFrame(() => {
    try {
      const c = document.getElementById(gs.containerId);
      if (c && c.clientHeight > 0) {
        grid.resizeCanvas();
        grid.render();
      }
    } catch (err) {
      console.warn("[DataGrid] Error in double-frame rAF render:", err);
    }
  });
  setTimeout(() => {
    try {
      const c = document.getElementById(gs.containerId);
      if (c && c.clientHeight > 0) {
        grid.resizeCanvas();
        grid.render();
      }
      updateHeaderSortButtons(gs.containerId, gs.grid);
    } catch (err) {
      console.warn("[DataGrid] Error in double-frame setTimeout render:", err);
    }
  }, 50);
};

const createGridState = (
  containerId: string,
  props: DataGridProps
): GridState => {
  const {
    dataView,
    getColumnFormatter,
    getColumnCssClassName,
    pivotColumnDisplayName,
    isPivoted,
    showHiddenColumns,
    displayColumns,
  } = props;

  if (!dataView || !dataView.schema) {
    return { grid: null, colWidthsMap: {}, slickColMap: {}, containerId };
  }

  const colWidthsMap = getInitialColWidthsMap(getColumnFormatter, dataView);
  const hasRows =
    typeof dataView.getLength === "function" &&
    dataView.getLength() > 0 &&
    typeof dataView.getItem === "function" &&
    dataView.getItem(0) != null;
  const tabKey = props.activeTabId || "__default__";
  const userResizedCols = new Set<string>();
  const colWidthsByTab = new Map();
  colWidthsByTab.set(tabKey, {
    colWidthsMap,
    hasSampledDataWidths: hasRows,
    userResizedCols,
  });
  const slickColMap = mkSlickColMap(
    dataView.schema,
    getColumnFormatter,
    getColumnCssClassName,
    pivotColumnDisplayName ?? "",
    colWidthsMap,
    props.expandedRowIndex
  );
  const gs: GridState = {
    grid: null,
    colWidthsMap,
    slickColMap,
    containerId,
    hasSampledDataWidths: hasRows,
    userResizedCols,
    activeTabKey: tabKey,
    colWidthsByTab,
  };

  const gridCols = getGridCols(
    gs,
    isPivoted ?? false,
    showHiddenColumns,
    getColumnFormatter,
    dataView,
    displayColumns
  );
  gs.grid = createGrid(containerId, gridCols, dataView, props);
  if (gs.grid) {
    (gs.grid as any)._gridState = gs;
  }
  return gs;
};

export interface DataGridProps {
  dataView: PagedDataView | null | undefined;
  showColumnHistograms?: boolean;
  histoMap?: reltab.ColumnHistogramMap;
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter;
  getColumnCssClassName: (schema: reltab.Schema, cid: string) => string | null;
  pivotColumnDisplayName?: string;
  isPivoted?: boolean;
  showHiddenColumns: boolean;
  displayColumns: string[];
  showLoadingModal: boolean;
  clipboard: SimpleClipboard;
  onViewportChanged?: (top: number, bottom: number) => void;
  onHistogramBrushRange?: (
    colId: string,
    range: [number, number] | null
  ) => void;
  onHistogramBrushFilter?: (
    colId: string,
    range: [number, number] | null
  ) => void;
  sortKey?: [string, boolean][];
  onSetSortKey?: (sortKey: [string, boolean][]) => void;
  onGridClick?: (
    row: number,
    column: number,
    dataRow: DataRow,
    columnId: string,
    cellVal: any
  ) => void;
  onGridSelectionChange?: (
    anchor: Cell,
    focus: Cell,
    columns: string[],
    items: any[][]
  ) => void;
  onSetColumnOrder?: (displayColumns: string[]) => void;
  onExpandEvent?: (dataRow: DataRow, rowIndex: number, forceOpen?: boolean) => void;
  expandedRowIndex?: number | null;
  onFilterIn?: (columnId: string, val: any) => void;
  onFilterOut?: (columnId: string, val: any) => void;
  onTimeBracket?: (columnId: string, val: any, minutes: number) => void;
  onOpenParseDialog?: (columnId: string) => void;
  onCellContextMenu?: (
    e: any,
    row: number,
    cell: number,
    item: any,
    columnId: string,
    cellVal: any
  ) => void;
  openURL: OpenURLFn;
  embedded: boolean;
  registerScrollController?: (ctrl: DataGridScrollController | null) => void;
  activeTabId?: string | null;
  initialScrollTop?: number;
  initialScrollLeft?: number;
  initialActiveRow?: number | null;
  initialActiveCol?: number | null;
  isStale?: boolean;
}

export const DataGrid: React.FunctionComponent<DataGridProps> = (
  props: DataGridProps
) => {
  const {
    dataView,
    showColumnHistograms,
    histoMap,
    clipboard,
    displayColumns,
    sortKey,
    isPivoted,
    showHiddenColumns,
  } = props;
  const containerIdRef = useRef(genContainerId());
  const containerElementRef = useRef<HTMLDivElement | null>(null);
  const [gridState, setGridState] = useState<GridState | null>(null);
  const gridRef = useRef<any>(null);
  const dataViewRef = useRef(dataView);
  dataViewRef.current = dataView;

  // Keep gridRef in sync with gridState
  useEffect(() => {
    gridRef.current = gridState?.grid ?? null;
  }, [gridState]);

  const getContainerEl = React.useCallback((): HTMLElement | null => {
    return (
      containerElementRef.current ||
      (typeof document !== "undefined"
        ? document.getElementById(containerIdRef.current)
        : null)
    );
  }, []);

  const getViewportScroll = React.useCallback((): {
    scrollTop: number;
    scrollLeft: number;
  } => {
    const container = getContainerEl();
    const viewport = container?.querySelector?.(
      ".slick-viewport"
    ) as HTMLElement | null;
    return {
      scrollTop: viewport ? viewport.scrollTop || 0 : 0,
      scrollLeft: viewport ? viewport.scrollLeft || 0 : 0,
    };
  }, [getContainerEl]);

  const restoreViewportScroll = React.useCallback(
    (scrollTop: number, scrollLeft: number): void => {
      const nextTop = Math.max(0, scrollTop || 0);
      const nextLeft = Math.max(0, scrollLeft || 0);
      const applyScroll = () => {
        const container = getContainerEl();
        const viewport = container?.querySelector?.(
          ".slick-viewport"
        ) as HTMLElement | null;
        if (!viewport) return;
        viewport.scrollTop = nextTop;
        viewport.scrollLeft = nextLeft;
        const header = container?.querySelector?.(
          ".slick-header"
        ) as HTMLElement | null;
        if (header) {
          header.scrollLeft = nextLeft;
        }
        const grid = gridRef.current;
        if (grid && typeof grid.render === "function") {
          try {
            grid.render();
          } catch {}
        }
      };
      applyScroll();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => applyScroll());
      }
    },
    [getContainerEl]
  );

  const getActiveCell = React.useCallback((): {
    row: number | null;
    col: number | null;
  } => {
    const grid = gridRef.current;
    if (!grid || typeof grid.getActiveCell !== "function") {
      return { row: null, col: null };
    }
    const active = grid.getActiveCell();
    return {
      row: active && active.row != null ? active.row : null,
      col: active && active.cell != null ? active.cell : null,
    };
  }, []);

  const restoreActiveCell = React.useCallback(
    (row: number | null, col: number | null): void => {
      if (row == null || col == null || row < 0 || col < 0) return;
      const grid = gridRef.current;
      const dv = dataViewRef.current;
      if (!grid || !dv || typeof grid.setActiveCell !== "function") return;
      const rowCount =
        typeof dv.getLength === "function" ? dv.getLength() : 0;
      if (row >= rowCount) return;
      const cols =
        typeof grid.getColumns === "function" ? grid.getColumns() : null;
      const targetCol =
        Array.isArray(cols) && cols.length > 0
          ? Math.min(col, cols.length - 1)
          : col;
      try {
        grid.setActiveCell(row, targetCol);
      } catch {}
    },
    []
  );

  useEffect(() => {
    const register = props.registerScrollController;
    if (!register) return;
    const ctrl: DataGridScrollController = {
      getViewportScroll,
      restoreViewportScroll,
      getActiveCell,
      restoreActiveCell,
    };
    register(ctrl);
    return () => {
      register(null);
    };
  }, [
    props.registerScrollController,
    getViewportScroll,
    restoreViewportScroll,
    getActiveCell,
    restoreActiveCell,
  ]);

  const restoredTabKeyRef = useRef<string | null>(null);
  useEffect(() => {
    restoredTabKeyRef.current = null;
  }, [props.activeTabId]);

  useEffect(() => {
    if (!props.activeTabId || !gridState?.grid || !dataView) return;
    if (restoredTabKeyRef.current === props.activeTabId) return;
    restoredTabKeyRef.current = props.activeTabId;
    restoreViewportScroll(
      props.initialScrollTop || 0,
      props.initialScrollLeft || 0
    );
    if (props.initialActiveRow != null && props.initialActiveCol != null) {
      restoreActiveCell(props.initialActiveRow, props.initialActiveCol);
    }
  }, [
    props.activeTabId,
    gridState,
    dataView,
    props.initialScrollTop,
    props.initialScrollLeft,
    props.initialActiveRow,
    props.initialActiveCol,
    restoreViewportScroll,
    restoreActiveCell,
  ]);

  // Native ResizeObserver with mutable gridRef to guarantee valid layout dimensions
  useEffect(() => {
    const container =
      containerElementRef.current ||
      document.getElementById(containerIdRef.current);
    if (!container) return;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        if (cr.height > 0 && cr.width > 0) {
          const grid = gridRef.current;
          if (grid) {
            try {
              if (
                !(grid as any)._tadInitialized &&
                typeof grid.init === "function"
              ) {
                grid.init();
                (grid as any)._tadInitialized = true;
                if (typeof grid.invalidateAllRows === "function") {
                  grid.invalidateAllRows();
                }
              }
              if (typeof grid.updateRowCount === "function") {
                grid.updateRowCount();
              }
              if (typeof grid.resizeCanvas === "function") {
                grid.resizeCanvas();
              }
              if (typeof grid.render === "function") {
                grid.render();
              }
            } catch (e) {
              console.warn("[DataGrid] ResizeObserver callback error:", e);
            }
          }
        }
      }
    });

    ro.observe(container);
    return () => {
      ro.disconnect();
    };
  }, []);

  const prevShowColumnHistograms = useRef(showColumnHistograms);
  const displayColumnsKey = displayColumns ? displayColumns.join(",") : "";
  const sortKeyStr = sortKey ? JSON.stringify(sortKey) : "";

  React.useLayoutEffect(() => {
    if (!dataView || !dataView.schema) {
      return;
    }
    let gs = gridState;
    // The extra check here for prevShowColumnHistograms is a workaround
    // for an apparent bug in SlickGrid where it doesn't seem to re-render
    // correctly when we dynamically change the showHeaderRow option on the grid.
    if (
      gs === null ||
      (prevShowColumnHistograms.current !== showColumnHistograms && histoMap)
    ) {
      try {
        gs = createGridState(containerIdRef.current, props);
        if (gs && gs.grid) {
          gridRef.current = gs.grid;
          const container =
            containerElementRef.current ||
            document.getElementById(containerIdRef.current);
          if (
            container &&
            container.clientHeight > 0 &&
            container.clientWidth > 0
          ) {
            gs.grid.resizeCanvas();
          }
          setGridState(gs);
          requestAnimationFrame(() => {
            if (gs && gs.grid) {
              gs.grid.resizeCanvas();
              gs.grid.render();
            }
          });
        }
      } catch (gridErr) {
        console.warn("Failed to create grid state, retrying next frame:", gridErr);
        requestAnimationFrame(() => {
          try {
            const retryGs = createGridState(containerIdRef.current, props);
            if (retryGs && retryGs.grid) {
              gridRef.current = retryGs.grid;
              const container =
                containerElementRef.current ||
                document.getElementById(containerIdRef.current);
              if (
                container &&
                container.clientHeight > 0 &&
                container.clientWidth > 0
              ) {
                retryGs.grid.resizeCanvas();
              }
              if (dataView != null) {
                try {
                  updateGrid(retryGs, props);
                } catch (retryUpdateErr) {
                  console.warn(
                    "[DataGrid] Error during retry updateGrid:",
                    retryUpdateErr
                  );
                }
              }
              setGridState(retryGs);
            }
          } catch (retryErr) {
            console.error("Failed retry creating grid state:", retryErr);
          }
        });
      }
      prevShowColumnHistograms.current = showColumnHistograms;
    }
    if (dataView != null && gs && gs.grid) {
      try {
        updateGrid(gs, props);
      } catch (err) {
        console.warn("[DataGrid] Error during updateGrid, scheduling retry:", err);
        requestAnimationFrame(() => {
          try {
            if (gs && gs.grid) {
              updateGrid(gs, props);
            }
          } catch (retryErr) {
            console.error("[DataGrid] Error during updateGrid retry:", retryErr);
          }
        });
      }
    }
  }, [
    dataView,
    gridState,
    showColumnHistograms,
    displayColumns,
    displayColumnsKey,
    sortKeyStr,
    isPivoted,
    showHiddenColumns,
    props.activeTabId,
  ]);

  useGridCellExpand(gridState, dataView, props);

  const { contextMenu, setContextMenu } = useGridContextMenu(gridState, props);

  // Jump-to-column listener from Command Palette
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onJump = (ev: Event) => {
      const ce = ev as CustomEvent<{ colId?: string }>;
      const colId = ce?.detail?.colId;
      const grid = gridState?.grid;
      if (!colId || !grid) return;
      const cols = grid.getColumns?.() || [];
      const colIdx = cols.findIndex((c: any) => c && c.id === colId);
      if (colIdx >= 0) {
        const activeCell = grid.getActiveCell?.();
        const row = activeCell?.row ?? 0;
        grid.scrollCellIntoView?.(row, colIdx);
        grid.setActiveCell?.(row, colIdx);
      }
    };
    window.addEventListener("pulex:jump-to-column", onJump);
    return () => window.removeEventListener("pulex:jump-to-column", onJump);
  }, [gridState]);

  // Sync APG treegrid aria-level / aria-expanded attributes on pivoted rows
  useEffect(() => {
    const el = containerElementRef.current;
    const grid = gridState?.grid;
    if (!el || !grid || typeof el.querySelectorAll !== "function") return;
    const rows = Array.from(el.querySelectorAll(".slick-row")) as HTMLElement[];
    for (const rowEl of rows) {
      if (isPivoted) {
        const rowAttr = rowEl.getAttribute("data-row");
        const rowIdx = rowAttr != null ? Number(rowAttr) : NaN;
        const item = !isNaN(rowIdx) ? grid.getDataItem?.(rowIdx) : null;
        const depth =
          typeof item?._depth === "number"
            ? item._depth + 1
            : typeof item?._level === "number"
            ? item._level + 1
            : 1;
        rowEl.setAttribute("aria-level", String(depth));
        if (item && (item._isParent || item._hasChildren || item._isOpen != null)) {
          rowEl.setAttribute("aria-expanded", String(Boolean(item._isOpen)));
        }
      } else {
        rowEl.removeAttribute("aria-level");
        rowEl.removeAttribute("aria-expanded");
      }
    }
  }, [gridState, dataView, isPivoted]);

  const isLoading = !dataView || !dataView.schema;
  const rowCount = dataView?.totalRowCount ?? 0;
  const colCount = dataView?.schema?.columns?.length ?? 0;

  return (
    <div
      className={"gridPaneOuter" + (props.isStale ? " pulex-grid-stale" : "")}
      style={{ position: "relative" }}
    >
      <div className="gridPaneInner">
        <div
          ref={containerElementRef}
          id={containerIdRef.current}
          className="slickgrid-container full-height"
          role={isPivoted ? "treegrid" : "grid"}
          aria-label="Log events grid"
          aria-rowcount={rowCount}
          aria-colcount={colCount}
          style={{ scrollMargin: "32px" }}
        />
      </div>
      {isLoading && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--md-sys-color-surface, rgba(255, 255, 255, 0.7))",
            zIndex: 10,
            pointerEvents: "none",
          }}
        >
          <Spinner size={36} intent="primary" />
        </div>
      )}
      <GridContextMenu
        contextMenu={contextMenu}
        dataView={dataView}
        clipboard={clipboard}
        onClose={() => setContextMenu(null)}
        onFilterIn={props.onFilterIn}
        onFilterOut={props.onFilterOut}
        onTimeBracket={props.onTimeBracket}
        onOpenParseDialog={props.onOpenParseDialog}
      />
    </div>
  );
};
