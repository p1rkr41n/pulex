import * as React from "react";
import * as actions from "../actions";
import { Sidebar } from "./Sidebar";
import { ColumnSelector, ColumnSelectorControl } from "./ColumnSelector";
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
import { useEffect, useRef, useState } from "react";
import { registerZoneActions } from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";

const PIVOT_PROP_TAB_IDS = [
  "shownColumnsTab",
  "pivotColumnsTab",
  "sortColumnsTab",
  "aggColumnsTab",
  "formatColumnsTab",
] as const;

type PivotPropTabId = (typeof PIVOT_PROP_TAB_IDS)[number];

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
  const [selectedTabId, setSelectedTabId] = useState<PivotPropTabId>("shownColumnsTab");
  const columnSelectorControlRef = useRef<ColumnSelectorControl | null>(null);
  const stateRefLatest = useRef<StateRef<AppState>>(stateRef);
  stateRefLatest.current = stateRef;

  useEffect(() => {
    if (!expanded) return;
    const cyclePropTab = (delta: 1 | -1) => {
      setSelectedTabId((prev) => {
        const idx = PIVOT_PROP_TAB_IDS.indexOf(prev);
        const curIdx = idx >= 0 ? idx : 0;
        const nextIdx =
          (curIdx + delta + PIVOT_PROP_TAB_IDS.length) % PIVOT_PROP_TAB_IDS.length;
        return PIVOT_PROP_TAB_IDS[nextIdx];
      });
      setTabResetCounter((prev) => prev + 1);
      return true;
    };

    return registerZoneActions("pivot", {
      h: () => {
        actions.toggleShowColumnHistograms(stateRefLatest.current);
        return true;
      },
      g: () => {
        actions.toggleShowRoot(stateRefLatest.current);
        return true;
      },
      s: () => columnSelectorControlRef.current?.focusSearch() ?? false,
      a: () => {
        if (!columnSelectorControlRef.current) return false;
        columnSelectorControlRef.current.selectAllShown();
        return true;
      },
      u: () => {
        if (!columnSelectorControlRef.current) return false;
        columnSelectorControlRef.current.selectNoneShown();
        return true;
      },
      arrowleft: () => cyclePropTab(-1),
      arrowright: () => cyclePropTab(1),
    });
  }, [expanded]);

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
      className="bp4-condensed pulex-pivot-checkbox"
      checked={viewParams.showColumnHistograms}
      onChange={() => actions.toggleShowColumnHistograms(stateRef)}
    >
      <span className="pulex-label-with-badge">
        <span>Show numeric column histograms</span>
        <KeyBadge keys="h" group="transform" scope="local" zone="pivot" />
      </span>
    </Checkbox>
  );

  const handleTabChange = (newTabId: string | number) => {
    const idStr = String(newTabId) as PivotPropTabId;
    if ((PIVOT_PROP_TAB_IDS as readonly string[]).includes(idStr)) {
      setSelectedTabId(idStr);
    }
    setTabResetCounter((prev) => prev + 1);
  };

  const noPivotSelected = viewParams.vpivots.length === 0;

  return (
    <Sidebar expanded={expanded} zone="pivot">
      <h2 className="sr-only">Pivot and column settings</h2>
      <section className="ui-block" aria-labelledby="pulex-pivot-general-heading">
        <h3 id="pulex-pivot-general-heading" className="bp4-heading">
          General
        </h3>
        <div className="root-check-group">
          {columnHistoCheckElem}
          <Checkbox
            className="bp4-condensed pulex-pivot-checkbox"
            checked={viewParams.showRoot}
            onChange={() => actions.toggleShowRoot(stateRef)}
          >
            <span className="pulex-label-with-badge">
              <span>Show global aggregations as top row</span>
              <KeyBadge keys="g" group="transform" scope="local" zone="pivot" />
            </span>
          </Checkbox>
        </div>
      </section>
      <section className="ui-block" aria-labelledby="pulex-pivot-columns-heading">
        <h3 id="pulex-pivot-columns-heading" className="bp4-heading">
          Columns
        </h3>
        <ColumnSelector
          schema={schema}
          viewParams={viewParams}
          onColumnClick={onColumnClick}
          stateRef={stateRef}
          resetSignal={tabResetCounter}
          controlRef={columnSelectorControlRef}
        />
        <SingleColumnSelect
          schema={schema}
          label="Pivot tree leaf level"
          value={viewParams.pivotLeafColumn}
          disabled={noPivotSelected}
          onChange={(e) => onLeafColumnSelect(e)}
        />
        {noPivotSelected && (
          <p
            className="pulex-inline-hint"
            style={{
              margin: "4px 0 0",
              fontSize: 11,
              color: "var(--pulex-muted-text, #3f4f61)",
            }}
          >
            Select at least one pivot column to enable leaf level grouping.
          </p>
        )}
      </section>
      <section
        className="ui-block addl-col-props"
        aria-labelledby="pulex-pivot-addl-heading"
      >
        <h3
          id="pulex-pivot-addl-heading"
          className="bp4-heading pulex-heading-with-badge"
        >
          <span>Additional properties</span>
          <KeyBadge keys="←/→" group="transform" scope="local" zone="pivot" />
        </h3>
        <Tabs
          animate={false}
          id="ColumnPropTabs"
          selectedTabId={selectedTabId}
          onChange={handleTabChange}
        >
          <Tab id="shownColumnsTab" title="Order" panel={displayPanel} />
          <Tab id="pivotColumnsTab" title="Pivot" panel={pivotPanel} />
          <Tab id="sortColumnsTab" title="Sort" panel={sortPanel} />
          <Tab id="aggColumnsTab" title="Aggregations" panel={aggPanel} />
          <Tab id="formatColumnsTab" title="Format" panel={formatPanel} />
        </Tabs>
      </section>
    </Sidebar>
  );
};
