import * as React from "react";
import { TextFormatPanel } from "./TextFormatPanel";
import { NumFormatPanel } from "./NumFormatPanel";
import { RadioGroup, Radio } from "@blueprintjs/core";
import * as actions from "../actions";
import * as reltab from "reltab";
import { ViewParams } from "../ViewParams";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import { useId, useState } from "react";
import { NumFormatOptions } from "../NumFormatOptions";
import { TextFormatOptions } from "../TextFormatOptions";
import { ColumnType, ColumnKind } from "reltab";
import { FormatOptions } from "../FormatOptions";

export interface FormatPanelProps {
  schema: reltab.Schema;
  viewParams: ViewParams;
  stateRef: StateRef<AppState>;
}

export const FormatPanel: React.FC<FormatPanelProps> = ({
  schema,
  viewParams,
  stateRef,
}) => {
  const idPrefix = useId();
  const colKindSelectId = `${idPrefix}-format-col-kind`;
  const columnSelectId = `${idPrefix}-format-col-select`;
  const hasColumns = Boolean(schema.columns && schema.columns.length > 0);
  const firstCol = hasColumns ? schema.columns[0] : undefined;
  const [formatKind, setFormatKind] = useState("default");
  const [colKind, setColKind] = useState("string" as ColumnKind);
  const [selectedColumn, setSelectedColumn] = useState(firstCol);

  const effectiveSelectedColumn =
    selectedColumn && hasColumns && schema.hasColumn(selectedColumn)
      ? selectedColumn
      : firstCol;
  const effectiveFormatKind =
    formatKind === "column" && effectiveSelectedColumn != null
      ? "column"
      : "default";

  const handleFormatKind = (event: any) => {
    setFormatKind(event.target.value);
  };

  // column type select handler
  const handleTypeSelect = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setColKind(event.target.value as ColumnKind);
  };

  const handleColumnSelect = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedColumn(event.target.value);
  };

  // render a select for columns of type colType:
  const typeCols = schema.sortedColumns();
  const colOpts = typeCols.map((cid) => (
    <option key={"colSel-" + cid} value={cid}>
      {schema.displayName(cid)}
    </option>
  ));
  const columnSelect = (
    <select
      id={columnSelectId}
      className="format-col-select"
      aria-label="Specific column"
      disabled={effectiveFormatKind !== "column" || !hasColumns}
      value={effectiveSelectedColumn ?? ""}
      onChange={(event) => handleColumnSelect(event)}
    >
      {colOpts}
    </select>
  );

  let componentColKind: ColumnKind;
  let currentOpts: FormatOptions;
  let changeHandler: any;

  if (effectiveFormatKind === "column" && effectiveSelectedColumn != null) {
    componentColKind = schema.columnType(effectiveSelectedColumn).kind;
    currentOpts = viewParams.getColumnFormat(schema, effectiveSelectedColumn);

    changeHandler = (fopts: any) =>
      actions.setColumnFormatOptions(effectiveSelectedColumn, fopts, stateRef);
  } else {
    componentColKind = colKind;
    currentOpts = viewParams.defaultFormats.get(colKind);

    changeHandler = (fopts: any) =>
      actions.setDefaultFormatOptions(colKind, fopts, stateRef);
  }

  let formatPanel: JSX.Element | null;
  switch (componentColKind) {
    case "string":
      formatPanel = (
        <TextFormatPanel
          opts={currentOpts as TextFormatOptions}
          onChange={changeHandler}
        />
      );
      break;
    case "integer":
    case "real":
      formatPanel = (
        <NumFormatPanel
          opts={currentOpts as NumFormatOptions}
          onChange={changeHandler}
        />
      );
      break;
    default:
      formatPanel = null;
  }

  const colKindSelect = (
    <select
      id={colKindSelectId}
      aria-label="Default column type"
      disabled={effectiveFormatKind !== "default"}
      value={colKind}
      onChange={(event) => handleTypeSelect(event)}
    >
      <option value="string">string</option>
      <option value="integer">integer</option>
      <option value="real">real</option>
    </select>
  );
  return (
    <div className="ui-block">
      <h6 className="bp4-heading">Apply to</h6>
      <div className="bp4-form-group">
        <label htmlFor={colKindSelectId} className="sr-only">
          Default column type
        </label>
        <label htmlFor={columnSelectId} className="sr-only">
          Specific column
        </label>
        <RadioGroup
          selectedValue={effectiveFormatKind}
          onChange={(event) => handleFormatKind(event)}
        >
          <Radio label="Default for columns of type " value="default">
            {colKindSelect}
          </Radio>
          <Radio label="Specific column " value="column" disabled={!hasColumns}>
            {columnSelect}
          </Radio>
        </RadioGroup>
      </div>
      <h6 className="bp4-heading">Format properties</h6>
      {formatPanel}
    </div>
  );
};
