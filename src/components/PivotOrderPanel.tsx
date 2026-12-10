import * as React from "react";
import { ColumnList } from "./ColumnList";
import { ColumnListTypes } from "./defs";
import * as reltab from "reltab";
import { ViewParams } from "../ViewParams";
import { StateRef } from "oneref";
import { AppState } from "../AppState";

export interface PivotOrderPanelProps {
  schema: reltab.Schema;
  viewParams: ViewParams;
  stateRef: StateRef<AppState>;
}

export const PivotOrderPanel: React.FC<PivotOrderPanelProps> = ({
  schema,
  viewParams,
  stateRef,
}) => (
  <div className="ui-block">
    <h4 className="bp4-heading">
      Pivot columns{" "}
      <span className="bp4-ui-text">(drag or use move controls)</span>
    </h4>
    <ColumnList
      schema={schema}
      columnListType={ColumnListTypes.PIVOT}
      items={viewParams.vpivots}
      stateRef={stateRef}
      reorderable={true}
      moveLabels={{
        top: "Move to top",
        up: "Move up",
        down: "Move down",
        bottom: "Move to bottom",
      }}
      emptyMessage="No pivot columns selected. Check Pivot on a column in the Columns tab to group rows."
    />
  </div>
);
