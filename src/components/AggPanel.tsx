import * as React from "react";
import { useId } from "react";
import { ColumnList } from "./ColumnList";
import { ColumnListType, ColumnListTypes } from "./defs";
import { aggFns, Schema } from "reltab";
import { AggFn } from "reltab"; // eslint-disable-line

import { ViewParams } from "../ViewParams";
import * as actions from "../actions";
import { StateRef } from "oneref";
import { AppState } from "../AppState";

const aggSelect = (
  viewParams: ViewParams,
  schema: Schema,
  cid: string,
  updater: any,
  selectId: string,
  displayName: string
) => {
  const colAggFn = viewParams.getAggFn(schema, cid);

  const mkOption = (aggName: string) => {
    const key = "agg-" + cid + "-" + aggName;
    return (
      <option key={key} value={aggName}>
        {aggName}
      </option>
    );
  };

  const handleChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    console.log(
      "agg.handleChange: column: ",
      cid,
      "new agg: ",
      event.target.value
    );
    const aggFn: AggFn = event.target.value as AggFn;
    actions.setAggFn(cid, aggFn, updater);
  };

  const aggOptions = aggFns(schema.columnType(cid)).map(mkOption);
  return (
    <div className="bp4-select bp4-minimal">
      <select
        id={selectId}
        aria-label={`Aggregation function for ${displayName}`}
        value={colAggFn}
        onChange={handleChange}
      >
        {aggOptions}
      </select>
    </div>
  );
};

const aggRowFormatter =
  (viewParams: ViewParams, stateRef: any, idPrefix: string) =>
  (schema: Schema, cid: string): JSX.Element[] => {
    const displayName = schema.displayName(cid);
    const selectId = `${idPrefix}-agg-${cid.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const select = aggSelect(
      viewParams,
      schema,
      cid,
      stateRef,
      selectId,
      displayName
    );
    return [
      <td key={cid} className="col-colName">
        <label htmlFor={selectId}>{displayName}</label>
      </td>,
      <td key={"aggFn-" + cid} className="aggFn">
        {select}
      </td>,
    ];
  };

export interface AggPanelProps {
  schema: Schema;
  viewParams: ViewParams;
  stateRef: StateRef<AppState>;
}

export const AggPanel: React.FC<AggPanelProps> = ({
  schema,
  viewParams,
  stateRef,
}) => {
  const idPrefix = useId();
  const columnIds = schema.sortedColumns();
  return (
    <div className="ui-block">
      <h6 className="bp4-heading">Aggregation functions</h6>
      <ColumnList
        schema={schema}
        columnListType={ColumnListTypes.AGG}
        headerLabels={["Agg fn"]}
        items={columnIds}
        rowFormatter={aggRowFormatter(viewParams, stateRef, idPrefix)}
        stateRef={stateRef}
      />
    </div>
  );
};
