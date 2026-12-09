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
export const MAXCOLWIDTH = 330;

const CHAR_WIDTH = 7.0; // max width of a character in the font used

// TODO: use real font metrics:
const measureStringWidth = (s: string): number => 8 + CHAR_WIDTH * s.length;
const measureHeaderStringWidth = (s: string): number =>
  24 + CHAR_WIDTH * s.length;

export type ColWidthMap = { [cid: string]: number };

export interface GridState {
  grid: any;
  colWidthsMap: ColWidthMap | null;
  slickColMap: any;
  containerId: string;
}

// get column width for specific column:
export const getColWidth = (
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  dataView: PagedDataView,
  cnm: string
) => {
  if (!dataView || typeof dataView.getLength !== "function" || !dataView.schema) {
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
  const nRows = dataView.getLength();
  const sampleLimit = Math.min(nRows, 100);
  for (let i = 0; i < sampleLimit; i++) {
    const row = dataView.getItem(i);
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
    displayName = dataView.schema.displayName(cnm) || cnm;
  } catch { }
  const headerStrWidth = measureHeaderStringWidth(displayName);
  colWidth = Math.min(MAXCOLWIDTH, Math.max(colWidth, headerStrWidth));
  return colWidth;
};

export function getInitialColWidthsMap(
  getColumnFormatter: (schema: reltab.Schema, cid: string) => CellFormatter,
  dataView: PagedDataView
): ColWidthMap {
  // let's approximate the column width:
  var colWidths: ColWidthMap = {};
  if (!dataView || typeof dataView.getLength !== "function") {
    return {};
  }
  var nRows = dataView.getLength();
  if (nRows === 0) {
    return {};
  }
  const initRow = dataView.getItem(0);
  if (!initRow) {
    return {};
  }
  for (let cnm in initRow) {
    if (cnm.startsWith("_") && cnm !== "_pivot") {
      continue;
    }
    colWidths[cnm] = getColWidth(getColumnFormatter, dataView, cnm);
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
    name: '<span class="bp4-icon bp4-icon-eye-open" style="font-size:11px;color:#8a9ba8;" title="Expand Event Details"></span>',
    toolTip: "Expand / Collapse Event Details",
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
      const iconClass = isExpanded
        ? "bp4-icon-chevron-down"
        : "bp4-icon-chevron-right";
      const activeClass = isExpanded ? " active" : "";
      const title = isExpanded
        ? "Collapse Event Details"
        : "Expand Event Details";
      return `<button type="button" class="btn-event-expand${activeClass}" title="${title}" data-row="${row}"><span class="bp4-icon ${iconClass}"></span></button>`;
    },
  };

  for (let colId of schema.columns) {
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
 * Auto-fit column width by measuring visible viewport rows (Stream 3).
 * Formula: w_fit = clamp(60, 500, round(maxLen * 7.5 + 24))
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

  let maxLen = 0;
  let displayName = colId;
  try {
    if (schema && typeof schema.displayName === "function") {
      displayName = schema.displayName(colId) || colId;
    } else if (cols[targetColIdx].name) {
      displayName = cols[targetColIdx].name;
    }
  } catch { }
  if (typeof displayName === "string") {
    const cleanName = displayName.replace(/<[^>]*>?/gm, "").trim();
    maxLen = Math.max(maxLen, cleanName.length);
  }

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
          if (l.length > maxLen) maxLen = l.length;
        }
      }
    }
  }

  const calculatedWidth = Math.min(500, Math.max(60, Math.round(maxLen * 7.5 + 24)));
  cols[targetColIdx] = { ...cols[targetColIdx], width: calculatedWidth };

  if (typeof grid.setColumns === "function") {
    grid.setColumns(cols);
  }

  const tadProps = (grid as any)._tadProps;
  if (tadProps?._gridState?.colWidthsMap) {
    tadProps._gridState.colWidthsMap[colId] = calculatedWidth;
  }
  if ((grid as any)._gridState?.colWidthsMap) {
    (grid as any)._gridState.colWidthsMap[colId] = calculatedWidth;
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
    const colData =
      (elem as any)._columnData ||
      cols.find((c: any) => elem.id && elem.id.endsWith(c.id));
    if (!colData || colData.sortable === false || colData.id === "_expand") {
      return;
    }
    const colId = colData.id;

    let btn: any = elem.querySelector(".toad-header-sort-btn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toad-header-sort-btn";
      btn.innerHTML = "&#8645;";
      btn.title = "Click to sort";
      elem.appendChild(btn);
    }

    if (sortMap.has(colId)) {
      const isAsc = sortMap.get(colId);
      btn.innerHTML = isAsc ? "▲" : "▼";
      btn.title = isAsc
        ? "Sorted Ascending (click to toggle)"
        : "Sorted Descending (click to toggle)";
      elem.classList.add("slick-header-column-sorted");
    } else {
      btn.innerHTML = "&#8645;";
      btn.title = "Click to sort";
      elem.classList.remove("slick-header-column-sorted");
    }
  });
};
