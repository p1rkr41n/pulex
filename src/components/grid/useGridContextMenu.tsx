import * as React from "react";
import { useState, useEffect, useMemo, useRef } from "react";
import { PagedDataView } from "../../PagedDataView";
import { SimpleClipboard } from "../SimpleClipboard";
import type { DataGridProps } from "../DataGrid";
import type { GridState } from "./useGridColumnLayout";
import { TuiContextMenuShell, TuiContextMenuItem } from "../TuiContextMenuShell";

export interface GridContextMenuState {
  x: number;
  y: number;
  colId: string;
  val: any;
}

export function isTimestampCol(
  dataView: PagedDataView | null | undefined,
  colId: string
): boolean {
  if (!dataView?.schema) return false;
  try {
    const ct = dataView.schema.columnType(colId);
    return (
      ct.kind === "timestamp" ||
      ct.kind === "date" ||
      (typeof ct.sqlTypeName === "string" &&
        /time|date/i.test(ct.sqlTypeName))
    );
  } catch {
    return false;
  }
}

export function attachGridContextMenuHandler(
  grid: any,
  props: DataGridProps
) {
  const handleGridContextMenu = (e: any) => {
    e?.preventDefault?.();
    const cell = grid.getCellFromEvent(e);
    if (!cell) return;
    const curProps = (grid as any)._tadProps || props;
    const columns = grid.getColumns();
    const col = columns?.[cell.cell];
    if (
      !col ||
      col.id === "_expand" ||
      col.id === "_id" ||
      col.id === "_parentId"
    ) {
      return;
    }
    const item = grid.getDataItem(cell.row);
    if (!item) return;

    // Stop propagation once a valid cell & item are resolved so the opening
    // contextmenu event does not bubble to window and immediately dismiss the menu.
    e?.stopPropagation?.();
    e?.originalEvent?.stopPropagation?.();

    const rawX =
      typeof e?.clientX === "number" ? e.clientX : e?.originalEvent?.clientX;
    const rawY =
      typeof e?.clientY === "number" ? e.clientY : e?.originalEvent?.clientY;
    const clientX = Number.isFinite(rawX) ? rawX : 0;
    const clientY = Number.isFinite(rawY) ? rawY : 0;
    const normalizedEvent =
      e && typeof e.clientX === "number" && typeof e.clientY === "number"
        ? e
        : { ...(e || {}), clientX, clientY };

    const cellVal = item[col.id];
    const handler =
      (grid as any)._tadOnCellContextMenu || curProps?.onCellContextMenu;
    handler?.(normalizedEvent, cell.row, cell.cell, item, col.id, cellVal);
  };

  grid.onContextMenu.subscribe(handleGridContextMenu);
  return handleGridContextMenu;
}

export function useGridContextMenu(
  gridState: GridState | null,
  _props: DataGridProps
) {
  const [contextMenu, setContextMenu] = useState<GridContextMenuState | null>(
    null
  );

  const handleCellContextMenu = (
    e: any,
    _row: number,
    _cell: number,
    _item: any,
    columnId: string,
    cellVal: any
  ) => {
    const rawX =
      typeof e?.clientX === "number" ? e.clientX : e?.originalEvent?.clientX;
    const rawY =
      typeof e?.clientY === "number" ? e.clientY : e?.originalEvent?.clientY;
    setContextMenu({
      x: Number.isFinite(rawX) ? rawX : 0,
      y: Number.isFinite(rawY) ? rawY : 0,
      colId: columnId,
      val: cellVal,
    });
  };

  const handlerRef = useRef(handleCellContextMenu);
  handlerRef.current = handleCellContextMenu;

  useEffect(() => {
    const grid = gridState?.grid;
    if (!grid) return;
    (grid as any)._tadOnCellContextMenu = (
      e: any,
      row: number,
      cell: number,
      item: any,
      columnId: string,
      cellVal: any
    ) => handlerRef.current(e, row, cell, item, columnId, cellVal);
    return () => {
      if ((grid as any)._tadOnCellContextMenu) {
        delete (grid as any)._tadOnCellContextMenu;
      }
    };
  }, [gridState]);

  // Keyboard Context Menu trigger: Shift+F10 or ContextMenu key on focused grid cell
  useEffect(() => {
    const grid = gridState?.grid;
    const containerId = gridState?.containerId;
    if (!grid || typeof window === "undefined") return;

    const handleGridShortcut = (e: KeyboardEvent) => {
      const isContextTrigger =
        e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
      if (!isContextTrigger) return;

      const containerEl = containerId
        ? document.getElementById(containerId)
        : null;
      const activeEl = document.activeElement;
      if (
        containerEl &&
        activeEl &&
        activeEl !== document.body &&
        !containerEl.contains(activeEl)
      ) {
        return;
      }

      const activeCell = grid.getActiveCell?.();
      const columns = grid.getColumns?.() || [];
      if (!columns || columns.length === 0) return;

      const rowIdx = activeCell?.row ?? 0;
      let cellIdx = activeCell?.cell ?? 0;
      let col = columns[cellIdx];
      if (
        !col ||
        col.id === "_expand" ||
        col.id === "_id" ||
        col.id === "_parentId"
      ) {
        const firstDataIdx = columns.findIndex(
          (c: any) =>
            c && c.id !== "_expand" && c.id !== "_id" && c.id !== "_parentId"
        );
        if (firstDataIdx < 0) return;
        cellIdx = firstDataIdx;
        col = columns[firstDataIdx];
      }

      const item = grid.getDataItem?.(rowIdx);
      if (!item) return;

      e.preventDefault();
      e.stopPropagation();

      let x = 160;
      let y = 160;
      const cellNode = grid.getCellNode?.(rowIdx, cellIdx) as
        | HTMLElement
        | undefined;
      if (cellNode && typeof cellNode.getBoundingClientRect === "function") {
        const rect = cellNode.getBoundingClientRect();
        x = Math.round(rect.left + Math.min(24, rect.width / 2));
        y = Math.round(rect.bottom + 2);
      }
      setContextMenu({
        x,
        y,
        colId: col.id,
        val: item[col.id],
      });
    };

    window.addEventListener("keydown", handleGridShortcut);
    return () => window.removeEventListener("keydown", handleGridShortcut);
  }, [gridState]);

  return {
    contextMenu,
    setContextMenu,
    handleCellContextMenu,
  };
}

export interface GridContextMenuProps {
  contextMenu: GridContextMenuState | null;
  dataView: PagedDataView | null | undefined;
  clipboard: SimpleClipboard;
  onClose: () => void;
  onFilterIn?: (columnId: string, val: any) => void;
  onFilterOut?: (columnId: string, val: any) => void;
  onTimeBracket?: (columnId: string, val: any, minutes: number) => void;
  onOpenParseDialog?: (columnId: string) => void;
}

export const GridContextMenu: React.FunctionComponent<GridContextMenuProps> = ({
  contextMenu,
  dataView,
  clipboard,
  onClose,
  onFilterIn,
  onFilterOut,
  onTimeBracket,
  onOpenParseDialog,
}) => {
  const items: TuiContextMenuItem[] = useMemo(() => {
    if (!contextMenu) return [];
    const out: TuiContextMenuItem[] = [
      {
        id: "filter-in",
        icon: "filter",
        label: "Filter for this value (=)",
        onSelect: () => onFilterIn?.(contextMenu.colId, contextMenu.val),
      },
      {
        id: "filter-out",
        icon: "filter-remove",
        label: "Exclude this value (<>)",
        onSelect: () => onFilterOut?.(contextMenu.colId, contextMenu.val),
      },
    ];

    if (isTimestampCol(dataView, contextMenu.colId)) {
      out.push(
        {
          id: "time-5m",
          icon: "time",
          label: "Time bracket (±5 mins)",
          dividerBefore: true,
          onSelect: () => onTimeBracket?.(contextMenu.colId, contextMenu.val, 5),
        },
        {
          id: "time-15m",
          icon: "time",
          label: "Time bracket (±15 mins)",
          onSelect: () => onTimeBracket?.(contextMenu.colId, contextMenu.val, 15),
        },
        {
          id: "time-60m",
          icon: "time",
          label: "Time bracket (±1 hour)",
          onSelect: () => onTimeBracket?.(contextMenu.colId, contextMenu.val, 60),
        }
      );
    }

    out.push(
      {
        id: "parse-extract",
        icon: "derive-column",
        label: `Parse / Extract "${contextMenu.colId}"...`,
        dividerBefore: true,
        onSelect: () => onOpenParseDialog?.(contextMenu.colId),
      },
      {
        id: "copy-cell",
        icon: "clipboard",
        label: "Copy cell value",
        onSelect: () => {
          const copyText =
            contextMenu.val == null ? "" : String(contextMenu.val);
          if (clipboard) {
            clipboard.writeText(copyText);
          } else if (typeof navigator !== "undefined" && navigator.clipboard) {
            navigator.clipboard.writeText(copyText);
          }
        },
      }
    );

    return out;
  }, [
    contextMenu,
    dataView,
    clipboard,
    onFilterIn,
    onFilterOut,
    onTimeBracket,
    onOpenParseDialog,
  ]);

  if (!contextMenu) {
    return null;
  }

  return (
    <TuiContextMenuShell
      isOpen={true}
      x={contextMenu.x}
      y={contextMenu.y}
      ariaLabel="Grid cell actions"
      className="toad-grid-context-menu"
      header={
        <div
          style={{
            textTransform: "none",
            letterSpacing: "normal",
            fontWeight: 400,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            maxWidth: "240px",
          }}
        >
          <strong>{contextMenu.colId}</strong>:{" "}
          <span style={{ color: "var(--md-sys-color-on-surface, #182026)" }}>
            {String(contextMenu.val ?? "NULL").slice(0, 26)}
          </span>
        </div>
      }
      items={items}
      onClose={onClose}
    />
  );
};
