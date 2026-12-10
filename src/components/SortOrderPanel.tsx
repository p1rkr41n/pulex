import * as React from "react";
import { ColumnList } from "./ColumnList";
import { ColumnListTypes } from "./defs";
import { Schema } from "reltab";
import { ViewParams } from "../ViewParams";
import * as actions from "../actions";
import * as reltab from "reltab";
import { StateRef } from "oneref";
import { AppState } from "../AppState";

const dirSelect = (
  viewParams: ViewParams,
  schema: Schema,
  cid: string,
  asc: boolean,
  updater: any
) => {
  const handleChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const asc = event.target.value === "asc";
    actions.setSortDir(cid, asc, updater);
  };

  const selectVal = asc ? "asc" : "desc";
  const displayName = schema.displayName(cid);
  return (
    <div className="bp4-select bp4-minimal">
      <select
        aria-label={`Sort direction for ${displayName}`}
        value={selectVal}
        onChange={handleChange}
      >
        <option value="asc">asc</option>
        <option value="desc">desc</option>
      </select>
    </div>
  );
};

const sortKeyRowFormatter =
  (viewParams: ViewParams, stateRef: any) =>
  (schema: Schema, row: [string, boolean]) => {
    const [cid, asc] = row;
    const displayName = schema.displayName(cid);
    const select = dirSelect(viewParams, schema, cid, asc, stateRef);
    return [
      <td key={cid} className="col-colName">
        <span
          tabIndex={0}
          className="pulex-order-item-handle"
          aria-label={`${displayName}, sort ${asc ? "ascending" : "descending"}. Use Alt+ArrowUp or Alt+ArrowDown to reorder.`}
        >
          {displayName}
        </span>
      </td>,
      <td key={"sortDir-" + cid}>{select}</td>,
    ];
  };

export interface SortOrderPanelProps {
  schema: reltab.Schema;
  viewParams: ViewParams;
  stateRef: StateRef<AppState>;
}

export const SortOrderPanel: React.FC<SortOrderPanelProps> = ({
  schema,
  viewParams,
  stateRef,
}) => {
  return (
    <div className="ui-block">
      <h4 className="bp4-heading">
        Sort columns{" "}
        <span className="bp4-ui-text">(drag or use move controls)</span>
      </h4>
      <ColumnList
        schema={schema}
        columnListType={ColumnListTypes.SORT}
        headerLabels={["Sort dir"]}
        items={viewParams.sortKey}
        rowFormatter={sortKeyRowFormatter(viewParams, stateRef)}
        stateRef={stateRef}
        reorderable={true}
        moveLabels={{
          top: "Move to top",
          up: "Move up",
          down: "Move down",
          bottom: "Move to bottom",
        }}
        emptyMessage="No sort columns selected. Click Sort on a column in the Columns tab or table header to order rows."
      />
    </div>
  );
};
