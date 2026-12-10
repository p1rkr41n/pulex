import _ from "lodash";
import * as he from "he";
import * as reltab from "reltab";
import { CellFormatter } from "../../FormatOptions";
import { PagedDataView } from "../../PagedDataView";
import type { DataGridProps } from "../DataGrid";

export const INDENT_PER_LEVEL = 15; // pixels

export const calcIndent = (depth: number): number => INDENT_PER_LEVEL * depth;

/*
 * Formatter for cells in pivot column
 */
export const groupCellFormatter = (
  row: any,
  cell: any,
  value: any,
  columnDef: any,
  item: any
) => {
  const toggleCssClass = "slick-group-toggle";
  const toggleExpandedCssClass = "expanded";
  const toggleCollapsedCssClass = "collapsed";
  const groupTitleCssClass = "slick-group-title";

  var indentation = calcIndent(item._depth) + "px";

  // We could consider using the text formatter from ViewParams here, but
  // for now let's just use he.encode() to ensure reasonable escaping
  // of special characters and avoid any HTML / JS injection issues:
  var pivotStr = item._pivot == null ? "" : he.encode(item._pivot);

  const expandClass = !item._isLeaf
    ? item._isOpen
      ? toggleExpandedCssClass
      : toggleCollapsedCssClass
    : "";
  const ret = `
<span class='${toggleCssClass} ${expandClass}' style='margin-left: ${indentation}'>
</span>
<span class='${groupTitleCssClass}' level='${item._depth}'>${pivotStr}</span>`;
  return ret;
};

// scan table data to make best effort at initial column widths
export const MINCOLWIDTH = 60;
export const MAXCOLWIDTH = 360;
export const HEADER_SORT_BTN_WIDTH = 20;
export const HEADER_SORT_BTN_GAP = 6;
export const HEADER_CHROME_PADDING = 22;

const HEADER_FONT =
  "italic 600 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const CELL_FONT =
  "400 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

const CHAR_WIDTH = 7.2; // fallback width for regular cell characters
const HEADER_CHAR_WIDTH = 7.8; // fallback width for semibold italic header characters

let cachedMeasureCtx: CanvasRenderingContext2D | null | undefined;

const getMeasureContext = (): CanvasRenderingContext2D | null => {
  if (cachedMeasureCtx !== undefined) {
    return cachedMeasureCtx;
  }
  try {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      if (canvas && typeof canvas.getContext === "function") {
        cachedMeasureCtx = canvas.getContext("2d");
        return cachedMeasureCtx;
      }
    }
  } catch {
    // Headless or restricted DOM without canvas support
  }
  cachedMeasureCtx = null;
  return null;
};

const measureTextWidth = (
  text: string,
  font: string,
  fallbackCharWidth: number
): number => {
  if (!text) return 0;
  const ctx = getMeasureContext();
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

export const measureStringWidth = (s: string): number =>
  Math.ceil(16 + measureTextWidth(s || "", CELL_FONT, CHAR_WIDTH));

export const measureHeaderStringWidth = (
  s: string,
  sortable: boolean = true
): number =>
  Math.ceil(
    measureTextWidth(s || "", HEADER_FONT, HEADER_CHAR_WIDTH) +
      HEADER_CHROME_PADDING +
      (sortable ? HEADER_SORT_BTN_WIDTH + HEADER_SORT_BTN_GAP : 0)
  );

export type ColWidthMap = { [cid: string]: number };

export interface TabColWidthState {
  colWidthsMap: ColWidthMap;
  hasSampledDataWidths: boolean;
  userResizedCols: Set<string>;
}

export interface GridState {
  grid: any;
  colWidthsMap: ColWidthMap | null;
  slickColMap: any;
  containerId: string;
  hasSampledDataWidths?: boolean;
  userResizedCols?: Set<string>;
  activeTabKey?: string;
  colWidthsByTab?: Map<string, TabColWidthState>;
}

// get column width for specific column:
export const getColWidth = (
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  dataView: PagedDataView,
  cnm: string
) => {
  if (!dataView || !dataView.schema) {
    return MINCOLWIDTH;
  }
  const { schema } = dataView;
  let sf: (val: any) => string;
  const hasCol =
    schema.columnIndices && schema.columnIndices[cnm] !== undefined;
  if (hasCol) {
    try {
      const cf = getColumnFormatter(schema, cnm);
      sf = (val: any) => (val != null && cf ? cf(val) ?? val.toString() : "");
    } catch {
      sf = (val: any) => (val != null ? val.toString() : "");
    }
  } else {
    sf = (val: any) => (val != null ? val.toString() : "");
  }
  let colWidth = MINCOLWIDTH;
  const nRows = typeof dataView.getLength === "function" ? dataView.getLength() : 0;
  const sampleLimit = Math.min(nRows, 100);
  for (let i = 0; i < sampleLimit; i++) {
    const row = typeof dataView.getItem === "function" ? dataView.getItem(i) : null;
    if (!row) continue;
    const cellVal = row[cnm];
    let cellWidth = MINCOLWIDTH;
    if (cellVal != null) {
      cellWidth = measureStringWidth(sf(cellVal));
    }
    if (cnm === "_pivot") {
      cellWidth += calcIndent((row._depth || 0) + 2);
    }
    colWidth = Math.min(MAXCOLWIDTH, Math.max(colWidth, cellWidth));
  }
  let displayName = cnm;
  try {
    displayName = schema.displayName(cnm) || cnm;
  } catch { }
  const isSortable = cnm !== "_pivot" && cnm !== "_expand";
  const headerStrWidth = measureHeaderStringWidth(displayName, isSortable);
  colWidth = Math.min(MAXCOLWIDTH, Math.max(colWidth, headerStrWidth));
  return colWidth;
};

export function getInitialColWidthsMap(
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  dataView: PagedDataView
): ColWidthMap {
  const colWidths: ColWidthMap = {};
  if (!dataView || !dataView.schema) {
    return {};
  }
  const schemaCols = Array.isArray(dataView.schema.columns)
    ? dataView.schema.columns
    : [];
  for (const cnm of schemaCols) {
    if (!cnm || (cnm.startsWith("_") && cnm !== "_pivot")) {
      continue;
    }
    colWidths[cnm] = getColWidth(getColumnFormatter, dataView, cnm);
  }
  const nRows = typeof dataView.getLength === "function" ? dataView.getLength() : 0;
  const initRow =
    nRows > 0 && typeof dataView.getItem === "function" ? dataView.getItem(0) : null;
  if (initRow) {
    for (const cnm in initRow) {
      if ((cnm.startsWith("_") && cnm !== "_pivot") || colWidths[cnm] !== undefined) {
        continue;
      }
      colWidths[cnm] = getColWidth(getColumnFormatter, dataView, cnm);
    }
  }

  return colWidths;
}

/*
 * Construct map of SlickGrid column descriptors from base schema
 * and column width info
 *
 * Map should contain entries for all column ids
 */
export const mkSlickColMap = (
  schema: reltab.Schema,
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  getColumnCssClassName: (schema: reltab.Schema, cid: string) => string | null,
  pivotColumnDisplayName: string,
  colWidths: ColWidthMap,
  expandedRowIndex?: number | null
) => {
  let slickColMap: any = {};

  // hidden columns:
  slickColMap["_id"] = { id: "_id", field: "_id", name: "_id" };
  slickColMap["_parentId"] = {
    id: "_parentId",
    field: "_parentId",
    name: "_parentId",
  };

  // Event details expansion column:
  slickColMap["_expand"] = {
    id: "_expand",
    field: "_expand",
    name: '<span class="expand-header-icon" title="Event details" aria-label="Event details"><svg class="expand-header-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.4-4.25 6.5-4.25S14.5 8 14.5 8s-2.4 4.25-6.5 4.25S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="1.85"/></svg></span>',
    toolTip: "Event details",
    width: 34,
    minWidth: 34,
    maxWidth: 34,
    resizable: false,
    sortable: false,
    selectable: true,
    cssClass: "slick-cell-expand-col",
    headerCssClass: "slick-header-expand-col",
    formatter: (
      row: any,
      cell: any,
      value: any,
      columnDef: any,
      item: any
    ) => {
      if (!item || item._isLeaf === false) {
        return "";
      }
      const curProps = (columnDef?._grid as any)?._tadProps;
      const curExpanded =
        curProps?.expandedRowIndex !== undefined
          ? curProps.expandedRowIndex
          : expandedRowIndex;
      const isExpanded =
        curExpanded !== undefined &&
        curExpanded !== null &&
        curExpanded === row;
      const activeClass = isExpanded ? " active" : "";
      const title = isExpanded
        ? "Close event details"
        : "Inspect event details";
      return `<button type="button" class="btn-event-expand${activeClass}" title="${title}" aria-label="${title}" aria-expanded="${isExpanded ? "true" : "false"}" data-row="${row}"><span class="btn-event-expand-pill" aria-hidden="true"><svg class="btn-event-expand-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5L8 6L4.5 9.5"/></svg></span></button>`;
    },
  };

  for (let colId of schema.columns) {
    if (colId === "__pulex_row_id") {
      continue;
    }
    let cmd = schema.columnMetadata[colId];
    if (!cmd) {
      console.error("could not find column metadata for ", colId, schema);
    }
    let ci: any = {
      id: colId,
      field: colId,
      cssClass: "",
      name: "",
      formatter: null,
    };
    if (colId === "_pivot") {
      ci.cssClass = "pivot-column";
      ci.name = he.encode(pivotColumnDisplayName);
      ci.toolTip = he.encode(pivotColumnDisplayName);
      ci.sortable = false;
      ci.formatter = groupCellFormatter;
    } else {
      var displayName = (cmd && cmd.displayName) || colId;
      ci.name = he.encode(displayName);
      ci.toolTip = he.encode(displayName);
      ci.sortable = true;
      const ff = getColumnFormatter(schema, colId);
      const cellClass = getColumnCssClassName(schema, colId);
      if (cellClass != null) {
        ci.cssClass = cellClass;
      }
      ci.formatter = (
        row: any,
        cell: any,
        value: any,
        columnDef: any,
        item: any
      ) => (ff as any)(value);
    }
    ci.width = colWidths[colId];
    slickColMap[colId] = ci;
  }
  return slickColMap;
};

/**
 * Auto-fit column width by measuring visible viewport rows and header + sort button.
 */
export const autoFitGridColumn = (
  grid: any,
  colId: string,
  props?: DataGridProps
): number => {
  if (!grid || !colId) return MINCOLWIDTH;
  if (colId === "_expand" || colId === "_id" || colId === "_parentId") {
    return MINCOLWIDTH;
  }

  const curProps = props || (grid as any)._tadProps || {};
  const dataView =
    curProps.dataView || (typeof grid.getData === "function" ? grid.getData() : null);
  if (!dataView) return MINCOLWIDTH;

  const cols = typeof grid.getColumns === "function" ? [...grid.getColumns()] : [];
  const targetColIdx = cols.findIndex((c: any) => c && c.id === colId);
  if (targetColIdx === -1) return MINCOLWIDTH;
  if (cols[targetColIdx].resizable === false) {
    return cols[targetColIdx].width || MINCOLWIDTH;
  }

  const schema = dataView.schema;
  const getColumnFormatter = curProps.getColumnFormatter;
  let sf: (val: any) => string;
  if (schema && getColumnFormatter) {
    try {
      const cf = getColumnFormatter(schema, colId);
      sf = (val: any) =>
        val != null && cf
          ? cf(val) ?? val.toString()
          : val != null
            ? typeof val === "object"
              ? JSON.stringify(val)
              : val.toString()
            : "";
    } catch {
      sf = (val: any) =>
        val != null
          ? typeof val === "object"
            ? JSON.stringify(val)
            : val.toString()
          : "";
    }
  } else {
    sf = (val: any) =>
      val != null
        ? typeof val === "object"
          ? JSON.stringify(val)
          : val.toString()
        : "";
  }

  let displayName = colId;
  try {
    if (schema && typeof schema.displayName === "function") {
      displayName = schema.displayName(colId) || colId;
    } else if (cols[targetColIdx].name) {
      displayName = cols[targetColIdx].name;
    }
  } catch { }
  const cleanName =
    typeof displayName === "string"
      ? displayName.replace(/<[^>]*>?/gm, "").trim()
      : colId;
  const isSortable =
    cols[targetColIdx].sortable === true &&
    colId !== "_pivot" &&
    colId !== "_expand";
  const headerWidth = measureHeaderStringWidth(cleanName, isSortable);

  const dataLength =
    typeof dataView.getLength === "function"
      ? dataView.getLength()
      : Array.isArray(dataView)
        ? dataView.length
        : 0;
  const vp = (typeof grid.getViewport === "function" && grid.getViewport()) || {
    top: 0,
    bottom: Math.min(100, Math.max(0, dataLength - 1)),
  };

  const startRow = Math.max(0, vp.top || 0);
  const endRow = Math.min(
    dataLength - 1,
    Math.max(vp.bottom !== undefined ? vp.bottom : startRow + 50, startRow + 50)
  );

  let maxCellWidth = 0;
  for (let i = startRow; i <= endRow; i++) {
    const item =
      typeof dataView.getItem === "function"
        ? dataView.getItem(i)
        : Array.isArray(dataView)
          ? dataView[i]
          : null;
    if (!item) continue;
    const val = item[colId];
    if (val != null) {
      let str: string;
      try {
        str = sf(val);
      } catch {
        str = typeof val === "object" ? JSON.stringify(val) : String(val);
      }
      if (typeof str === "string") {
        const lines = str.split("\n");
        for (const l of lines) {
          const w = measureStringWidth(l);
          if (w > maxCellWidth) maxCellWidth = w;
        }
      }
    }
  }

  const calculatedWidth = Math.min(
    500,
    Math.max(MINCOLWIDTH, Math.ceil(Math.max(headerWidth, maxCellWidth)))
  );
  cols[targetColIdx] = { ...cols[targetColIdx], width: calculatedWidth };

  if (typeof grid.setColumns === "function") {
    grid.setColumns(cols);
  }

  const tadProps = (grid as any)._tadProps;
  if (tadProps?._gridState) {
    if (tadProps._gridState.colWidthsMap) {
      tadProps._gridState.colWidthsMap[colId] = calculatedWidth;
    }
    if (!tadProps._gridState.userResizedCols) {
      tadProps._gridState.userResizedCols = new Set<string>();
    }
    tadProps._gridState.userResizedCols.add(colId);
  }
  if ((grid as any)._gridState) {
    if ((grid as any)._gridState.colWidthsMap) {
      (grid as any)._gridState.colWidthsMap[colId] = calculatedWidth;
    }
    if (!(grid as any)._gridState.userResizedCols) {
      (grid as any)._gridState.userResizedCols = new Set<string>();
    }
    (grid as any)._gridState.userResizedCols.add(colId);
  }
  if (typeof grid.render === "function") {
    grid.render();
  }
  return calculatedWidth;
};

export const updateColWidth = (
  gs: GridState,
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  dataView: PagedDataView,
  colId: string
) => {
  const colWidth = getColWidth(getColumnFormatter, dataView, colId);
  gs.colWidthsMap![colId] = colWidth;
  gs.slickColMap[colId].width = colWidth;
};

// Get grid columns based on current column visibility settings:
export const getGridCols = (
  gs: GridState,
  isPivoted: boolean,
  showHiddenColumns: boolean,
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  dataView: PagedDataView,
  displayColumns: string[]
) => {
  const missingCols = displayColumns.filter((cid) => !gs.slickColMap[cid]);
  if (missingCols.length > 0) {
    console.warn(
      `[DataGrid] Warning: ${missingCols.length} columns in displayColumns are missing from dataView schema:`,
      missingCols
    );
  }
  let gridCols = displayColumns
    .map((cid) => gs.slickColMap[cid])
    .filter(Boolean);
  if (isPivoted) {
    updateColWidth(gs, getColumnFormatter, dataView!, "_pivot");
    let pivotCol = gs.slickColMap["_pivot"];
    gridCols.unshift(pivotCol);
  }
  if (showHiddenColumns) {
    const hiddenColIds = _.difference(
      _.keys(gs.slickColMap),
      gridCols.map((gc) => gc.field)
    );
    const hiddenCols = hiddenColIds
      .filter((cid) => !cid.startsWith("_") && cid !== "Rec")
      .map((cid) => gs.slickColMap[cid]);
    gridCols = gridCols.concat(hiddenCols);
  }
  // Add _expand button column at the very beginning of the table
  const expandCol = gs.slickColMap["_expand"];
  if (expandCol) {
    gridCols.unshift(expandCol);
  }
  return gridCols;
};

export const areColumnsEqual = (
  prevCols: any[] | null | undefined,
  nextCols: any[] | null | undefined
): boolean => {
  if (!prevCols || !nextCols) return false;
  if (prevCols.length !== nextCols.length) return false;
  for (let i = 0; i < prevCols.length; i++) {
    const p = prevCols[i];
    const n = nextCols[i];
    if (!p || !n) return false;
    if (p.id !== n.id) return false;
    if (p.width !== n.width) return false;
    if (p.name !== n.name) return false;
    if (p.field !== n.field) return false;
  }
  return true;
};

/**
 * Resolve the SlickGrid column descriptor for a header DOM node without suffix collisions.
 */
export const resolveHeaderColumnDef = (
  elem: HTMLElement | null,
  cols: any[]
): any | null => {
  if (!elem || !Array.isArray(cols) || cols.length === 0) {
    return null;
  }
  const datasetColId = elem.dataset?.colId;
  if (datasetColId) {
    const found = cols.find((c: any) => c && c.id === datasetColId);
    if (found) return found;
  }
  const cached = (elem as any)._columnData;
  if (cached && typeof cached === "object") {
    return cached;
  }
  const dataId = elem.getAttribute?.("data-id");
  if (dataId) {
    const found = cols.find((c: any) => c && c.id === dataId);
    if (found) return found;
  }
  if (elem.id) {
    const exact = cols.find((c: any) => c && c.id === elem.id);
    if (exact) return exact;
    let bestMatch: any = null;
    let bestLen = -1;
    for (const c of cols) {
      if (!c || typeof c.id !== "string" || !c.id) continue;
      if (elem.id.endsWith(c.id) && c.id.length > bestLen) {
        bestMatch = c;
        bestLen = c.id.length;
      }
    }
    if (bestMatch) return bestMatch;
  }
  return null;
};

/**
 * Create or synchronize the 3-state sort button (`=`, `▲`, `▼`) inside a header cell.
 */
export const syncHeaderSortButtonElement = (
  node: HTMLElement,
  column: any,
  sortDir: boolean | undefined
): HTMLButtonElement | null => {
  if (
    !node ||
    !column ||
    column.sortable !== true ||
    column.id === "_expand" ||
    column.id === "_pivot"
  ) {
    const staleBtn = node?.querySelector?.(".toad-header-sort-btn");
    if (staleBtn && staleBtn.parentElement === node) {
      node.removeChild(staleBtn);
    }
    return null;
  }

  const colId = String(column.id);
  const colLabel =
    String(column.name || column.id || "column")
      .replace(/<[^>]*>?/gm, "")
      .trim() || colId;
  if (node.dataset) {
    node.dataset.colId = colId;
  }

  let btn = node.querySelector(".toad-header-sort-btn") as HTMLButtonElement | null;
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toad-header-sort-btn";
    node.appendChild(btn);
  }
  if (btn.dataset) {
    btn.dataset.colId = colId;
  }

  if (sortDir === true) {
    btn.textContent = "▲";
    if (btn.dataset) btn.dataset.sortState = "asc";
    btn.title = "Sorted ascending (click for descending; Shift+Click for multi-sort)";
    btn.setAttribute(
      "aria-label",
      `Sort by ${colLabel}, ascending. Click for descending.`
    );
    btn.setAttribute("aria-sort", "ascending");
    node.setAttribute("aria-sort", "ascending");
    node.classList.add("slick-header-column-sorted");
  } else if (sortDir === false) {
    btn.textContent = "▼";
    if (btn.dataset) btn.dataset.sortState = "desc";
    btn.title = "Sorted descending (click to clear sort; Shift+Click for multi-sort)";
    btn.setAttribute(
      "aria-label",
      `Sort by ${colLabel}, descending. Click to clear sort.`
    );
    btn.setAttribute("aria-sort", "descending");
    node.setAttribute("aria-sort", "descending");
    node.classList.add("slick-header-column-sorted");
  } else {
    btn.textContent = "=";
    if (btn.dataset) btn.dataset.sortState = "none";
    btn.title = "Not sorted (click for ascending; Shift+Click for multi-sort)";
    btn.setAttribute(
      "aria-label",
      `Sort by ${colLabel}, unsorted. Click for ascending.`
    );
    btn.setAttribute("aria-sort", "none");
    node.setAttribute("aria-sort", "none");
    node.classList.remove("slick-header-column-sorted");
  }

  return btn;
};

export const updateHeaderSortButtons = (containerId: string, grid: any) => {
  const container = document.getElementById(containerId);
  if (!container || !grid) return;
  const sortCols = grid.getSortColumns() || [];
  const sortMap = new Map<string, boolean>();
  for (const sc of sortCols) {
    if (sc && sc.columnId) {
      sortMap.set(sc.columnId, sc.sortAsc);
    }
  }
  const cols = grid.getColumns() || [];

  const headerElems = container.querySelectorAll<HTMLElement>(
    ".slick-header-column"
  );
  headerElems.forEach((elem) => {
    const colData = resolveHeaderColumnDef(elem, cols);
    if (!colData) {
      return;
    }
    const sortDir = sortMap.has(colData.id) ? sortMap.get(colData.id) : undefined;
    syncHeaderSortButtonElement(elem, colData, sortDir);
  });
};
