import * as React from "react";
import { useState, useEffect } from "react";
import { Menu, MenuItem, MenuDivider } from "@blueprintjs/core";
import { PagedDataView } from "../../PagedDataView";
import { SimpleClipboard } from "../SimpleClipboard";
import type { DataGridProps } from "../DataGrid";
import type { GridState } from "./useGridColumnLayout";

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
    e.preventDefault();
    const cell = grid.getCellFromEvent(e);
    if (!cell) return;
    const curProps = (grid as any)._tadProps || props;
    const columns = grid.getColumns();
    const col = columns[cell.cell];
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
    const cellVal = item[col.id];
    curProps.onCellContextMenu?.(e, cell.row, cell.cell, item, col.id, cellVal);
  };

  grid.onContextMenu.subscribe(handleGridContextMenu);
  return handleGridContextMenu;
}

export function useGridContextMenu(
  gridState: GridState | null,
  props: DataGridProps
) {
  const [contextMenu, setContextMenu] = useState<GridContextMenuState | null>(
    null
  );

  const handleCellContextMenu = (
    e: any,
    row: number,
    cell: number,
    item: any,
    columnId: string,
    cellVal: any
  ) => {
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      colId: columnId,
      val: cellVal,
    });
  };

  useEffect(() => {
    if (gridState?.grid) {
      gridState.grid._tadProps = {
        ...props,
        onCellContextMenu: handleCellContextMenu,
      };
    }
  });

  useEffect(() => {
    const handleCloseMenu = () => {
      setContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    if (contextMenu) {
      window.addEventListener("click", handleCloseMenu);
      window.addEventListener("keydown", handleKeyDown);
      return () => {
        window.removeEventListener("click", handleCloseMenu);
        window.removeEventListener("keydown", handleKeyDown);
      };
    }
  }, [contextMenu]);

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
  if (!contextMenu) {
    return null;
  }

  return (
    <div
      className="toad-grid-context-menu"
      style={{
        position: "fixed",
        left: Math.min(contextMenu.x, window.innerWidth - 240),
        top: Math.min(contextMenu.y, window.innerHeight - 260),
        zIndex: 99999,
        boxShadow: "0 6px 20px rgba(0, 0, 0, 0.28)",
        borderRadius: "4px",
        overflow: "hidden",
        background: "var(--md-sys-color-surface-container, #fff)",
        border:
          "1px solid var(--md-sys-color-outline-variant, rgba(0, 0, 0, 0.1))",
        minWidth: "210px",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <Menu className="bp4-elevation-3" style={{ background: "transparent" }}>
        <li
          className="bp4-menu-header"
          style={{
            padding: "6px 10px",
            fontSize: "11px",
            color: "var(--md-sys-color-on-surface-variant, #5c7080)",
            borderBottom:
              "1px solid var(--md-sys-color-outline-variant, #ebf1f5)",
            background: "var(--md-sys-color-surface-container-low, #f5f8fa)",
          }}
        >
          <h6
            className="bp4-heading"
            style={{
              margin: 0,
              fontSize: "11px",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            <strong>{contextMenu.colId}</strong>:{" "}
            <span style={{ color: "var(--md-sys-color-on-surface, #182026)" }}>
              {String(contextMenu.val ?? "NULL").slice(0, 26)}
            </span>
          </h6>
        </li>
        <MenuItem
          icon="filter"
          text="Filter for this value (=)"
          onClick={() => {
            onFilterIn?.(contextMenu.colId, contextMenu.val);
            onClose();
          }}
        />
        <MenuItem
          icon="filter-remove"
          text="Exclude this value (<>)"
          onClick={() => {
            onFilterOut?.(contextMenu.colId, contextMenu.val);
            onClose();
          }}
        />
        {isTimestampCol(dataView, contextMenu.colId) && (
          <>
            <MenuDivider />
            <MenuItem
              icon="time"
              text="Time bracket (±5 mins)"
              onClick={() => {
                onTimeBracket?.(contextMenu.colId, contextMenu.val, 5);
                onClose();
              }}
            />
            <MenuItem
              icon="time"
              text="Time bracket (±15 mins)"
              onClick={() => {
                onTimeBracket?.(contextMenu.colId, contextMenu.val, 15);
                onClose();
              }}
            />
            <MenuItem
              icon="time"
              text="Time bracket (±1 hour)"
              onClick={() => {
                onTimeBracket?.(contextMenu.colId, contextMenu.val, 60);
                onClose();
              }}
            />
          </>
        )}
        <MenuDivider />
        <MenuItem
          icon="derive-column"
          text={`Parse / Extract "${contextMenu.colId}"...`}
          onClick={() => {
            onOpenParseDialog?.(contextMenu.colId);
            onClose();
          }}
        />
        <MenuItem
          icon="clipboard"
          text="Copy cell value"
          onClick={() => {
            const copyText =
              contextMenu.val == null ? "" : String(contextMenu.val);
            if (clipboard) {
              clipboard.writeText(copyText);
            } else if (navigator.clipboard) {
              navigator.clipboard.writeText(copyText);
            }
            onClose();
          }}
        />
      </Menu>
    </div>
  );
};
