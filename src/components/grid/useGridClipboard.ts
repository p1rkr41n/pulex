import * as SlickGrid from "slickgrid-es6";
import { Cell } from "../SelectionChangeData";
import { SimpleClipboard } from "../SimpleClipboard";

const { Plugins } = SlickGrid as any;
const { CellRangeSelector, CellSelectionModel, CellCopyManager, AutoTooltips } =
  Plugins;

// escape tabs by placing string in quotes
export function escapeTabs(cellData: any): any {
  if (typeof cellData === "string" && cellData.indexOf("\t") >= 0) {
    return '"' + cellData.replace(/"/g, '""') + '"';
  }
  return cellData;
}

export interface GridClipboardOptions {
  clipboard: SimpleClipboard;
  embedded: boolean;
  collapseFullRow: () => void;
  onGridSelectionChange?: (
    anchor: Cell,
    focus: Cell,
    columns: string[],
    items: any[][]
  ) => void;
}

export interface GridClipboardController {
  copySelectedRange: (range: any) => Promise<void>;
  cleanup: () => void;
}

export function setupGridClipboard(
  grid: any,
  options: GridClipboardOptions
): GridClipboardController {
  const { clipboard, embedded, collapseFullRow, onGridSelectionChange } =
    options;

  const selectionModel = new CellSelectionModel();
  grid.setSelectionModel(selectionModel);
  selectionModel.onSelectedRangesChanged.subscribe((e: any, args: any) => {
    if (!args || !args.length || !args[0]) {
      return;
    }
    const { fromCell, toCell, fromRow, toRow } = args[0];
    if (fromRow !== toRow || fromCell !== toCell) {
      collapseFullRow();
    }

    const gridCols = grid.getColumns();
    if (!gridCols || gridCols.length === 0) return;

    const selectedColumns = gridCols
      .slice(fromCell, toCell + 1)
      .map((col: any) => col?.id)
      .filter((cid: string) => cid && cid !== "_expand");

    let items = [];
    const gridData = grid.getData();
    if (!gridData) return;

    for (let row = fromRow; row <= toRow; row++) {
      const rowData = gridData.getItem(row);
      if (!rowData) continue;
      const selectedDataInRow = [];
      for (let col = fromCell; col <= toCell; col++) {
        const colDef = gridCols[col];
        if (!colDef) continue;
        const cid = colDef.id;
        if (cid === "_expand") continue;
        selectedDataInRow.push(rowData[cid]);
      }
      items.push(selectedDataInRow);
    }

    onGridSelectionChange?.(
      { row: fromRow, column: fromCell },
      { row: toRow, column: toCell },
      selectedColumns,
      items
    );
  });

  const copyManager = new CellCopyManager();
  grid.registerPlugin(copyManager);
  grid.registerPlugin(new AutoTooltips({ enableForCells: true }));

  const copySelectedRange = async (range: any) => {
    if (!range) return;
    let copyRowStrings: string[] = [];
    const gridCols = grid.getColumns();
    const gridData = grid.getData();
    if (!gridCols || !gridData) return;

    for (let row = range.fromRow; row <= range.toRow; row++) {
      const rowData = gridData.getItem(row);
      if (!rowData) continue;
      const copyRow = [];
      for (let col = range.fromCell; col <= range.toCell; col++) {
        const colDef = gridCols[col];
        if (!colDef) continue;
        const cid = colDef.id;
        if (cid === "_expand") continue;
        copyRow.push(escapeTabs(rowData[cid]));
      }
      copyRowStrings.push(copyRow.join("\t"));
    }
    const copyData = copyRowStrings.join("\r\n");
    clipboard.writeText(copyData);
  };

  copyManager.onCopyCells.subscribe(async (e: any, args: any) => {
    const range = args && args.ranges && args.ranges[0];
    if (range) {
      copySelectedRange(range);
    }
  });

  let handleDocumentCopy: ((e: ClipboardEvent) => void) | null = null;
  if (!embedded && typeof document !== "undefined") {
    handleDocumentCopy = function () {
      const sm = grid.getSelectionModel();
      if (!sm) return;
      const ranges = sm.getSelectedRanges();
      if (ranges && ranges.length > 0 && ranges[0]) {
        copySelectedRange(ranges[0]);
      }
    };
    document.addEventListener("copy", handleDocumentCopy);
  }

  const rangeSelector = new CellRangeSelector();
  grid.registerPlugin(rangeSelector);

  const cleanup = () => {
    if (handleDocumentCopy && typeof document !== "undefined") {
      document.removeEventListener("copy", handleDocumentCopy);
      handleDocumentCopy = null;
    }
  };

  return {
    copySelectedRange,
    cleanup,
  };
}
