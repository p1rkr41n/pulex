import * as React from "react";
import { useCallback, useRef, useState } from "react";
import {
  ColumnRowData,
  ColumnRow,
  ColumnRowFormatter,
} from "./ColumnRow";
import { ColumnListType, ColumnListTypes } from "./defs";
import * as reltab from "reltab";
import { StateRef, update } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";

export interface ColumnMoveLabels {
  top?: string;
  up?: string;
  down?: string;
  bottom?: string;
}

/*
 * A simple ordered list of columns. Supports drag-and-drop and single-click / keyboard reordering.
 */

export interface ColumnListProps {
  columnListType: ColumnListType;
  schema: reltab.Schema;
  items: ColumnRowData[];
  headerLabels?: string[];
  rowFormatter?: ColumnRowFormatter;
  stateRef: StateRef<AppState>;
  reorderable?: boolean;
  emptyMessage?: string;
  moveLabels?: ColumnMoveLabels;
}

export const ColumnList: React.FC<ColumnListProps> = ({
  columnListType,
  schema,
  headerLabels,
  items,
  rowFormatter,
  stateRef,
  reorderable,
  emptyMessage,
  moveLabels,
}) => {
  const isReorderable =
    reorderable !== undefined
      ? reorderable
      : columnListType !== ColumnListTypes.AGG;

  const [statusMessage, setStatusMessage] = useState<string>("");
  const rowFocusRefs = useRef<Map<string, HTMLElement>>(new Map());
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const labels = {
    top: moveLabels?.top || "Move to top",
    up: moveLabels?.up || "Move up",
    down: moveLabels?.down || "Move down",
    bottom: moveLabels?.bottom || "Move to bottom",
  };

  const getItemCid = (row: ColumnRowData): string =>
    typeof row === "string" ? row : row[0];

  const moveItem = useCallback(
    (
      fromIndex: number,
      toIndex: number,
      focusTargetAfterMove?: "handle" | "up" | "down"
    ) => {
      if (
        fromIndex < 0 ||
        fromIndex >= items.length ||
        toIndex < 0 ||
        toIndex >= items.length ||
        fromIndex === toIndex
      ) {
        return;
      }
      const nextItems = items.slice();
      const [moved] = nextItems.splice(fromIndex, 1);
      nextItems.splice(toIndex, 0, moved);

      const cid = getItemCid(moved);
      const displayName = schema.displayName(cid);

      if (columnListType === ColumnListTypes.DISPLAY) {
        actions.setColumnOrder(nextItems as string[], stateRef);
      } else if (columnListType === ColumnListTypes.PIVOT) {
        update(
          stateRef,
          actions.vpUpdate((vp) => vp.setVPivots(nextItems as string[]))
        );
      } else if (columnListType === ColumnListTypes.SORT) {
        actions.setSortKey(nextItems as [string, boolean][], stateRef);
      }

      setStatusMessage(
        `Moved column ${displayName} to position ${toIndex + 1} of ${items.length}`
      );

      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (focusTargetAfterMove === "up" && toIndex > 0) {
            btnRefs.current.get(`${cid}:up`)?.focus?.();
          } else if (
            focusTargetAfterMove === "down" &&
            toIndex < items.length - 1
          ) {
            btnRefs.current.get(`${cid}:down`)?.focus?.();
          } else if (focusTargetAfterMove) {
            const fallbackBtn =
              toIndex === 0
                ? btnRefs.current.get(`${cid}:down`)
                : btnRefs.current.get(`${cid}:up`);
            (rowFocusRefs.current.get(cid) || fallbackBtn)?.focus?.();
          }
        });
      }
    },
    [columnListType, items, schema, stateRef]
  );

  const handleRowKeyDown = useCallback(
    (e: React.KeyboardEvent, index: number) => {
      if (!isReorderable || !e.altKey) return;
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        if (index > 0) {
          moveItem(index, index - 1, "handle");
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        if (index < items.length - 1) {
          moveItem(index, index + 1, "handle");
        }
      }
    },
    [isReorderable, items.length, moveItem]
  );

  const effectiveRowFormatter: ColumnRowFormatter | undefined = isReorderable
    ? (rowSchema: reltab.Schema, rowData: any): JSX.Element[] => {
        const cid = getItemCid(rowData);
        const index = items.findIndex((item) => getItemCid(item) === cid);
        const displayName = rowSchema.displayName(cid);
        const total = items.length;
        const isFirst = index <= 0;
        const isLast = index === -1 || index >= total - 1;

        let baseCells: JSX.Element[];
        if (rowFormatter) {
          baseCells = rowFormatter(rowSchema, rowData).map((cell, cellIdx) =>
            cellIdx === 0
              ? React.cloneElement(cell, {
                  onKeyDown: (e: React.KeyboardEvent) => {
                    cell.props?.onKeyDown?.(e);
                    handleRowKeyDown(e, index);
                  },
                })
              : React.cloneElement(cell, {
                  onKeyDown: (e: React.KeyboardEvent) => {
                    cell.props?.onKeyDown?.(e);
                    handleRowKeyDown(e, index);
                  },
                })
          );
        } else {
          baseCells = [
            <td
              key={"dpy-" + cid}
              className="col-colName"
              onKeyDown={(e) => handleRowKeyDown(e, index)}
            >
              <div
                ref={(el) => {
                  if (el) rowFocusRefs.current.set(cid, el);
                  else rowFocusRefs.current.delete(cid);
                }}
                tabIndex={0}
                className="pulex-order-item-handle"
                role="group"
                aria-label={`${displayName}, position ${index + 1} of ${total}. Use Alt+ArrowUp or Alt+ArrowDown to reorder.`}
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  borderRadius: 3,
                  padding: "1px 3px",
                }}
              >
                {displayName}
              </div>
            </td>,
          ];
        }

        const stepCell = (
          <td
            key={"order-" + cid}
            className="col-order-actions"
            style={{ width: 112, textAlign: "right", paddingRight: 4 }}
            onKeyDown={(e) => handleRowKeyDown(e, index)}
          >
            <div
              className="pulex-order-step-btns"
              role="group"
              aria-label={`Reorder ${displayName}`}
            >
              <button
                ref={(el) => {
                  if (el) btnRefs.current.set(`${cid}:top`, el);
                  else btnRefs.current.delete(`${cid}:top`);
                }}
                type="button"
                className="bp4-button bp4-minimal bp4-small"
                disabled={isFirst}
                aria-label={`${labels.top}: ${displayName}`}
                title={`${labels.top} (${displayName})`}
                style={{ minWidth: 24, minHeight: 24, padding: "0 4px" }}
                onClick={(e) => {
                  e.stopPropagation();
                  moveItem(index, 0, "down");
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
                className="bp4-button bp4-minimal bp4-small"
                disabled={isFirst}
                aria-label={`${labels.up}: ${displayName}`}
                title={`${labels.up} (${displayName}, Alt+ArrowUp)`}
                style={{ minWidth: 24, minHeight: 24, padding: "0 4px" }}
                onClick={(e) => {
                  e.stopPropagation();
                  moveItem(index, index - 1, index - 1 === 0 ? "down" : "up");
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
                className="bp4-button bp4-minimal bp4-small"
                disabled={isLast}
                aria-label={`${labels.down}: ${displayName}`}
                title={`${labels.down} (${displayName}, Alt+ArrowDown)`}
                style={{ minWidth: 24, minHeight: 24, padding: "0 4px" }}
                onClick={(e) => {
                  e.stopPropagation();
                  moveItem(
                    index,
                    index + 1,
                    index + 1 >= total - 1 ? "up" : "down"
                  );
                }}
              >
                <span
                  className="bp4-icon bp4-icon-chevron-down"
                  aria-hidden="true"
                />
              </button>
              <button
                ref={(el) => {
                  if (el) btnRefs.current.set(`${cid}:bottom`, el);
                  else btnRefs.current.delete(`${cid}:bottom`);
                }}
                type="button"
                className="bp4-button bp4-minimal bp4-small"
                disabled={isLast}
                aria-label={`${labels.bottom}: ${displayName}`}
                title={`${labels.bottom} (${displayName})`}
                style={{ minWidth: 24, minHeight: 24, padding: "0 4px" }}
                onClick={(e) => {
                  e.stopPropagation();
                  moveItem(index, total - 1, "up");
                }}
              >
                <span
                  className="bp4-icon bp4-icon-double-chevron-down"
                  aria-hidden="true"
                />
              </button>
            </div>
          </td>
        );

        return [...baseCells, stepCell];
      }
    : rowFormatter;

  const renderColumnRow = (row: ColumnRowData) => {
    const key = getItemCid(row);

    return (
      <ColumnRow
        key={key}
        columnListType={columnListType}
        schema={schema}
        rowFormatter={effectiveRowFormatter}
        stateRef={stateRef}
        rowData={row}
      />
    );
  };

  let extraHeaders = null;

  if (headerLabels) {
    extraHeaders = headerLabels.map((hnm) => {
      return (
        <th
          key={hnm}
          scope="col"
          className="column-list-th"
          style={isReorderable ? { width: 66 } : undefined}
        >
          {hnm}
        </th>
      );
    });
  }

  const columnRows = items.map((row) => renderColumnRow(row));
  return (
    <div className="column-list">
      {isReorderable && (
        <span role="status" aria-live="polite" className="sr-only">
          {statusMessage}
        </span>
      )}
      <div className="column-list-header">
        <table
          className="table column-selector-table"
          style={isReorderable ? { width: "100%", tableLayout: "fixed" } : undefined}
        >
          <thead>
            <tr>
              <th
                scope="col"
                className="column-list-th col-colName"
                style={isReorderable ? { width: "auto" } : undefined}
              >
                Column
              </th>
              {extraHeaders}
              {isReorderable && (
                <th
                  scope="col"
                  className="column-list-th col-order-actions"
                  style={{ width: 112, textAlign: "right", paddingRight: 6 }}
                >
                  Order
                </th>
              )}
            </tr>
          </thead>
        </table>
      </div>
      <div className="column-list-body">
        {items.length === 0 && emptyMessage ? (
          <div
            className="pulex-inline-hint"
            style={{
              padding: "10px 8px",
              fontSize: 11,
              color: "var(--pulex-muted-text, #3f4f61)",
            }}
          >
            {emptyMessage}
          </div>
        ) : (
          <table
            className="table table-hover column-selector-table"
            style={
              isReorderable ? { width: "100%", tableLayout: "fixed" } : undefined
            }
          >
            {isReorderable && (
              <colgroup>
                <col style={{ width: "auto" }} />
                {headerLabels?.map((hnm) => (
                  <col key={`col-${hnm}`} style={{ width: 66 }} />
                ))}
                <col style={{ width: 112 }} />
              </colgroup>
            )}
            <tbody>{columnRows}</tbody>
          </table>
        )}
      </div>
    </div>
  );
};
