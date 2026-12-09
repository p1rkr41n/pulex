import * as React from "react";
import * as actions from "../actions";
import { Sidebar } from "./Sidebar";
import { ColumnSelector } from "./ColumnSelector";
import { SingleColumnSelect } from "./SingleColumnSelect";
import { PivotOrderPanel } from "./PivotOrderPanel";
import { DisplayOrderPanel } from "./DisplayOrderPanel";
import { SortOrderPanel } from "./SortOrderPanel";
import { AggPanel } from "./AggPanel";
import { FormatPanel } from "./FormatPanel";
import { Checkbox, Tabs, Tab } from "@blueprintjs/core";
import * as reltab from "reltab";
import { ViewParams } from "../ViewParams";
import { StateRef, update } from "oneref";
import { AppState } from "../AppState";
import { useState } from "react";

export interface PivotSidebarProps {
  expanded: boolean;
  schema: reltab.Schema;
  viewParams: ViewParams;
  delayedCalcMode: boolean;
  onColumnClick?: (cid: string) => void;
  embedded: boolean;
  stateRef: StateRef<AppState>;
}

export const PivotSidebar: React.FC<PivotSidebarProps> = ({
  expanded,
  schema,
  viewParams,
  delayedCalcMode,
  onColumnClick,
  embedded,
  stateRef,
}) => {
  const [tabResetCounter, setTabResetCounter] = useState<number>(0);

  if (!expanded) {
    return (
      <Sidebar expanded={false} zone="pivot">
        {null}
      </Sidebar>
    );
  }

  const onLeafColumnSelect = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const selStr = event.target.value;
    const cid = selStr === "__none" ? null : selStr;
    // console.log("onLeafColumnSelect: ", cid);
    update(
      stateRef,
      (appState) =>
        appState.setIn(
          ["viewState", "viewParams", "pivotLeafColumn"],
          cid
        ) as AppState
    );
  };

  const pivotPanel = (
    <PivotOrderPanel
      schema={schema}
      viewParams={viewParams}
      stateRef={stateRef}
    />
  );
  const displayPanel = (
    <DisplayOrderPanel
      schema={schema}
      viewParams={viewParams}
      stateRef={stateRef}
    />
  );
  const sortPanel = (
    <SortOrderPanel
      schema={schema}
      viewParams={viewParams}
      stateRef={stateRef}
    />
  );
  const aggPanel = (
    <AggPanel schema={schema} viewParams={viewParams} stateRef={stateRef} />
  );
  const formatPanel = (
    <FormatPanel schema={schema} viewParams={viewParams} stateRef={stateRef} />
  );

  const columnHistoCheckElem = (
    <Checkbox
      className="bp4-condensed"
      checked={viewParams.showColumnHistograms}
      onChange={() => actions.toggleShowColumnHistograms(stateRef)}
      label="Show Numeric Column Histograms"
    />
  );

  const handleTabChange = () => {
    setTabResetCounter((prev) => prev + 1);
  };

  return (
    <Sidebar expanded={expanded} zone="pivot">
      <div className="ui-block">
        <h5 className="bp4-heading">General</h5>
        <div className="root-check-group">
          {columnHistoCheckElem}
          <Checkbox
            className="bp4-condensed"
            checked={viewParams.showRoot}
            onChange={() => actions.toggleShowRoot(stateRef)}
            label="Show Global Aggregations as Top Row"
          />
        </div>
      </div>
      <div className="ui-block">
        <h5 className="bp4-heading">Columns</h5>
        <ColumnSelector
          schema={schema}
          viewParams={viewParams}
          onColumnClick={onColumnClick}
          stateRef={stateRef}
          resetSignal={tabResetCounter}
        />
        <SingleColumnSelect
          schema={schema}
          label="Pivot Tree Leaf Level"
          value={viewParams.pivotLeafColumn}
          disabled={viewParams.vpivots.length === 0}
          onChange={(e) => onLeafColumnSelect(e)}
        />
      </div>
      <div className="ui-block addl-col-props">
        <h5 className="bp4-heading">Additional Properties</h5>
        <Tabs animate={false} id="ColumnPropTabs" onChange={handleTabChange}>
          <Tab id="shownColumnsTab" title="Order" panel={displayPanel} />
          <Tab id="pivotColumnsTab" title="Pivot" panel={pivotPanel} />
          <Tab id="sortColumnsTab" title="Sort" panel={sortPanel} />
          <Tab id="aggColumnsTab" title="Aggregations" panel={aggPanel} />
          <Tab id="formatColumnsTab" title="Format" panel={formatPanel} />
        </Tabs>
      </div>
    </Sidebar>
  );
};
