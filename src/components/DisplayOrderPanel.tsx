import * as React from "react";
import { ColumnList } from "./ColumnList";
import { ColumnListTypes } from "./defs";
import * as reltab from "reltab";
import { ViewParams } from "../ViewParams";
import { StateRef } from "oneref";
import { AppState } from "../AppState";

export interface DisplayOrderPanelProps {
  schema: reltab.Schema;
  viewParams: ViewParams;
  stateRef: StateRef<AppState>;
}

export const DisplayOrderPanel: React.FC<DisplayOrderPanelProps> = ({
  schema,
  viewParams,
  stateRef,
}) => {
  return (
    <div className="ui-block">
      <h4 className="bp4-heading">
        Displayed columns{" "}
        <span className="bp4-ui-text">(drag or use move controls)</span>
      </h4>
      <ColumnList
        schema={schema}
        columnListType={ColumnListTypes.DISPLAY}
        items={viewParams.displayColumns}
        stateRef={stateRef}
        reorderable={true}
        moveLabels={{
          top: "Move to top",
          up: "Move up",
          down: "Move down",
          bottom: "Move to bottom",
        }}
        emptyMessage="No columns selected for display. Check Show on a column above."
      />
    </div>
  );
};
