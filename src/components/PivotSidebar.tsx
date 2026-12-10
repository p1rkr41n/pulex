import * as React from "react";
import { Sidebar } from "./Sidebar";
import { ColumnSelector, ColumnSelectorControl } from "./ColumnSelector";
import * as reltab from "reltab";
import { ViewParams } from "../ViewParams";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import { useEffect, useRef } from "react";
import { registerZoneActions } from "../keyboardNav";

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
  delayedCalcMode: _delayedCalcMode,
  onColumnClick,
  embedded: _embedded,
  stateRef,
}) => {
  const columnSelectorControlRef = useRef<ColumnSelectorControl | null>(null);

  useEffect(() => {
    if (!expanded) return;

    return registerZoneActions("pivot", {
      s: () => {
        columnSelectorControlRef.current?.focusSearch();
        return true;
      },
      a: () => {
        columnSelectorControlRef.current?.selectAllShown();
        return true;
      },
      u: () => {
        columnSelectorControlRef.current?.selectNoneShown();
        return true;
      },
    });
  }, [expanded]);

  if (!expanded) {
    return (
      <Sidebar
        expanded={false}
        zone="pivot"
        initialWidth={456}
        minWidth={280}
        className="pulex-columns-sidebar-shell"
        ariaLabel="Columns configuration"
      >
        {null}
      </Sidebar>
    );
  }

  return (
    <Sidebar
      expanded={expanded}
      zone="pivot"
      initialWidth={456}
      minWidth={280}
      className="pulex-columns-sidebar-shell"
      ariaLabel="Columns configuration"
    >
      <h2 className="sr-only">Columns configuration</h2>
      <section
        className="ui-block pulex-columns-panel"
        aria-labelledby="pulex-pivot-columns-heading"
      >
        <div className="pulex-columns-panel-header">
          <h3 id="pulex-pivot-columns-heading" className="bp4-heading">
            Columns
          </h3>
        </div>
        <ColumnSelector
          schema={schema}
          viewParams={viewParams}
          onColumnClick={onColumnClick}
          stateRef={stateRef}
          controlRef={columnSelectorControlRef}
        />
      </section>
    </Sidebar>
  );
};
