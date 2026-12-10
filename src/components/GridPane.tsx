import _ from "lodash";
import { mutableGet, StateRef } from "oneref";
import * as React from "react";
import { useRef } from "react";
import * as reltab from "reltab";
import { AppState } from "../AppState";
import { DataRow } from "../PagedDataView";
import { ViewState } from "../ViewState";
import * as actions from "../actions";
import * as util from "../util";
import { DataGrid, DataGridProps, DataGridScrollController } from "./DataGrid";
import { SimpleClipboard } from "./SimpleClipboard";

import { CellClickData } from "./CellClickData";
import { Cell, ColumnData, SelectionChangeData } from "./SelectionChangeData";

export type OpenURLFn = (url: string) => void;

export interface GridPaneProps {
  appState: AppState;
  viewState: ViewState;
  stateRef: StateRef<AppState>;
  clipboard: SimpleClipboard;
  openURL: OpenURLFn;
  embedded: boolean;
  onCellClick?: (cell: CellClickData) => void;
  onSelectionChange?: (data: SelectionChangeData) => void;
  onExpandEvent?: (dataRow: DataRow, rowIndex: number, forceOpen?: boolean) => void;
  expandedRowIndex?: number | null;
  registerScrollController?: (ctrl: DataGridScrollController | null) => void;
  activeTabId?: string | null;
  initialScrollTop?: number;
  initialScrollLeft?: number;
  initialActiveRow?: number | null;
  initialActiveCol?: number | null;
  onFilterIn?: (colId: string, val: any) => void;
  onFilterOut?: (colId: string, val: any) => void;
  onApplyTimeBracket?: (colId: string, startStr: string, endStr: string) => void;
}

// GridPaneInternal the un-memoized GridPane component
const GridPaneInternal: React.FunctionComponent<GridPaneProps> = ({
  appState,
  viewState,
  stateRef,
  clipboard,
  openURL,
  embedded,
  onCellClick,
  onSelectionChange,
  onExpandEvent,
  expandedRowIndex,
  registerScrollController,
  activeTabId,
  initialScrollTop,
  initialScrollLeft,
  initialActiveRow,
  initialActiveCol,
  onFilterIn: onFilterInProp,
  onFilterOut: onFilterOutProp,
  onApplyTimeBracket: onApplyTimeBracketProp,
}) => {
  const viewStateRef = useRef<ViewState>(viewState);

  viewStateRef.current = viewState;

  // Only show loading modal if we've been loading more than 500 ms
  const lt = viewState.loadingTimer;
  const showLoadingModal = lt.running && lt.elapsed > 500;

  const { dataView, viewParams } = viewState;
  const { showColumnHistograms } = viewState.viewParams;
  const histoMap = viewState.queryView?.histoMap;

  const getColumnFormatter = React.useCallback(
    (schema: reltab.Schema, cid: string) =>
      viewState.viewParams.getColumnFormatter(schema, cid),
    [viewState.viewParams]
  );

  const getColumnCssClassName = React.useCallback(
    (schema: reltab.Schema, cid: string) =>
      viewState.viewParams.getColumnClassName(schema, cid),
    [viewState.viewParams]
  );

  let pivotColumnDisplayName = "";
  if (dataView) {
    const { schema } = dataView;
    const pivotNames = viewParams.vpivots.map((cid) => schema.displayName(cid));
    const leafCid = viewParams.pivotLeafColumn;
    let leafPivotStr = leafCid ? " > " + schema.displayName(leafCid) : "";
    pivotColumnDisplayName = "Pivot: " + pivotNames.join(" > ") + leafPivotStr;
  }

  const showHiddenColumns = viewParams.showHiddenCols;
  const displayColumns = viewParams.displayColumns;

  const onViewportChanged = React.useCallback(
    (top: number, bottom: number) => {
      actions.updateViewport(top, bottom, stateRef);
    },
    [stateRef]
  );

  const onHistogramBrushRange = React.useCallback(
    (cid: string, range: [number, number] | null) => {
      actions.setHistogramBrushRange(cid, range, stateRef);
    },
    [stateRef]
  );

  const onHistogramBrushFilter = React.useCallback(
    (cid: string, range: [number, number] | null) => {
      actions.setHistogramBrushFilter(cid, range, stateRef);
    },
    [stateRef]
  );

  const onSetSortKey = React.useCallback(
    (sortKey: [string, boolean][]) => {
      actions.setSortKey(sortKey, stateRef);
    },
    [stateRef]
  );
  const sortKey = viewParams.sortKey;

  const onGridSelectionChange = React.useCallback(
    (anchor: Cell, focus: Cell, columns: string[], items: any[][]) => {
      const appState = mutableGet(stateRef);
      const { viewState } = appState;
      if (onSelectionChange) {
        const columnData: ColumnData[] = columns.map((column) => {
          const meta = (viewState?.baseSchema?.columnMetadata?.[column] as any) || {};
          return {
            displayName: meta.displayName || column,
            columnType: meta.columnType || "string",
            columnId: column,
          };
        });
        onSelectionChange({
          selectedGridItems: items,
          columns: columnData,
          gridAnchor: anchor,
          gridFocus: focus,
        });
      }
    },
    []
  );

  const onGridClick = React.useCallback(
    (
      row: number,
      column: number,
      item: DataRow,
      columnId: string,
      cellVal: any
    ) => {
      const appState = mutableGet(stateRef);
      const { viewState } = appState;
      const { viewParams, dataView } = viewState;
      // log.info("onGridClick: item: ", item);

      if (onCellClick) {
        const columnData =
          viewState?.baseSchema?.columnMetadata?.[columnId] ?? null;
        onCellClick({
          value: cellVal,
          column: { ...columnData, columnId },
          cell: { row, col: column },
        });
      }

      if (columnId === "_pivot") {
        if (item._isLeaf) {
          return;
        }
        const vpivots = viewParams.vpivots;
        const depth = item._depth;
        let path: string[] = [];
        for (let i = 0; i < vpivots.length && i < depth; i++) {
          let pathItem = item["_path" + i];
          path.push(item["_path" + i] as string);
        }
        // log.info("onGridClick: path: ", path);
        if (item._isOpen) {
          actions.closePath(path, stateRef);
        } else {
          actions.openPath(path, stateRef);
        }
      } else {
        if (
          dataView?.schema.columnIndices &&
          dataView.schema.columnIndices[columnId] !== undefined
        ) {
          const ch = viewParams.getClickHandler(dataView.schema, columnId);
          ch({ openURL }, row, column, cellVal);
        }
      }
    },
    [stateRef]
  );

  const onSetColumnOrder = React.useCallback(
    (columnIds: string[]) => {
      actions.setColumnOrder(columnIds, stateRef);
    },
    [stateRef]
  );

  const onFilterIn = React.useCallback(
    (colId: string, val: any) => {
      if (onFilterInProp) {
        onFilterInProp(colId, val);
      } else {
        actions.addFilterRuleWithOp(colId, "EQ", val, stateRef);
      }
    },
    [onFilterInProp, stateRef]
  );

  const onFilterOut = React.useCallback(
    (colId: string, val: any) => {
      if (onFilterOutProp) {
        onFilterOutProp(colId, val);
      } else {
        actions.addFilterRuleWithOp(colId, "NEQ", val, stateRef);
      }
    },
    [onFilterOutProp, stateRef]
  );

  const formatToSqlTimestamp = (d: Date): string => {
    const pad = (n: number) => (n < 10 ? "0" + n : n);
    const YYYY = d.getFullYear();
    const MM = pad(d.getMonth() + 1);
    const DD = pad(d.getDate());
    const hh = pad(d.getHours());
    const mm = pad(d.getMinutes());
    const ss = pad(d.getSeconds());
    return `${YYYY}-${MM}-${DD} ${hh}:${mm}:${ss}`;
  };

  const onTimeBracket = React.useCallback(
    (colId: string, val: any, minutes: number) => {
      let d: Date | null = null;
      if (val instanceof Date) d = val;
      else if (typeof val === "number") d = new Date(val);
      else if (typeof val === "string") {
        const parsed = new Date(val);
        if (!isNaN(parsed.getTime())) d = parsed;
      }
      if (d) {
        const startStr = formatToSqlTimestamp(
          new Date(d.getTime() - minutes * 60000)
        );
        const endStr = formatToSqlTimestamp(
          new Date(d.getTime() + minutes * 60000)
        );
        if (onApplyTimeBracketProp) {
          onApplyTimeBracketProp(colId, startStr, endStr);
        } else {
          actions.addTimeBracketFilter(colId, startStr, endStr, stateRef);
        }
      }
    },
    [onApplyTimeBracketProp, stateRef]
  );

  const onOpenParseDialog = React.useCallback(
    (colId: string) => {
      actions.setRegexDialogOpen(true, stateRef, colId);
    },
    [stateRef]
  );

  const isPivoted = viewParams.vpivots.length > 0;

  const isStale = Boolean(viewState.queryError && dataView);

  const dataGridProps: DataGridProps = {
    dataView,
    showColumnHistograms,
    histoMap,
    getColumnFormatter,
    getColumnCssClassName,
    pivotColumnDisplayName,
    showLoadingModal,
    showHiddenColumns,
    displayColumns,
    onViewportChanged,
    onHistogramBrushRange,
    onHistogramBrushFilter,
    onSetSortKey,
    onGridClick,
    onGridSelectionChange,
    onSetColumnOrder,
    onExpandEvent,
    expandedRowIndex,
    onFilterIn,
    onFilterOut,
    onTimeBracket,
    onOpenParseDialog,
    sortKey,
    isPivoted,
    clipboard,
    openURL,
    embedded,
    registerScrollController,
    activeTabId,
    initialScrollTop,
    initialScrollLeft,
    initialActiveRow,
    initialActiveCol,
    isStale,
  };

  if (isStale) {
    return (
      <div className="pulex-grid-stale" style={{ width: "100%", height: "100%" }}>
        <DataGrid {...dataGridProps} />
      </div>
    );
  }

  return <DataGrid {...dataGridProps} />;
};

// TODO: It might be better to move this memoization down a level into DataGrid,
// but we'll leave it here for now
const gridPanePropsEqual = (oldProps: any, nextProps: any): boolean => {
  const viewState = oldProps.viewState;
  const nextViewState = nextProps.viewState;
  const omitPred = (val: any, key: string, obj: Object) =>
    key.startsWith("viewport");
  // N.B.: We use toObject rather than toJS because we only want a
  // shallow conversion
  const vs = _.omitBy(viewState.toObject(), omitPred);
  const nvs = _.omitBy(nextViewState.toObject(), omitPred);
  const ret =
    util.shallowEqual(vs, nvs) &&
    oldProps.appState.showColumnHistograms ===
      nextProps.appState.showColumnHistograms &&
    oldProps.expandedRowIndex === nextProps.expandedRowIndex &&
    oldProps.activeTabId === nextProps.activeTabId;
  return ret;
};

export const GridPane = React.memo(GridPaneInternal, gridPanePropsEqual);
