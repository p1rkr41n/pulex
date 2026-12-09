/**
 *  Left-most fixed nav bar on application pane
 */

import * as React from "react";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import { Button, IconName } from "@blueprintjs/core";
import { Activity } from "./defs";
import * as actions from "../actions";
import { ParseSplitIcon } from "./icons/ParseSplitIcon";

export interface ActivityBarProps {
  activity: Activity;
  showDataSources: boolean;
  appState?: AppState;
  stateRef: StateRef<AppState>;
}

export const ActivityBar: React.FC<ActivityBarProps> = ({
  activity,
  showDataSources,
  appState,
  stateRef,
}) => {
  const handleActivityClick =
    (buttonActivity: Activity) =>
      (_e: React.MouseEvent<HTMLElement, MouseEvent>) => {
        if (activity === buttonActivity) {
          actions.setActivity("None", stateRef);
        } else {
          actions.setActivity(buttonActivity, stateRef);
        }
      };

  const activityButton = (
    target: Activity,
    iconName: IconName
  ): JSX.Element => (
    <Button
      icon={iconName}
      minimal={true}
      active={activity === target}
      onClick={handleActivityClick(target)}
    />
  );

  const dataSourceButton = showDataSources
    ? activityButton("DataSource", "database")
    : null;

  const isParseOpen = activity === "Parse" || Boolean(appState?.regexDialogOpen);

  return (
    <div className={"activityBar"}>
      {dataSourceButton}
      {/* activityButton("Query", "build") */}
      {activityButton("Pivot", "pivot-table")}
      <Button
        icon={<ParseSplitIcon size={16} />}
        minimal={true}
        active={isParseOpen}
        className="parse-activity-btn"
        aria-label="Parse Columns"
        title="Pulex Parse - Universal Column Extractor & Parser"
        onClick={() => actions.setActivity(isParseOpen ? "None" : "Parse", stateRef)}
      />
      <div
        style={{
          marginTop: "auto",
          marginBottom: "12px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "8px",
        }}
      >
        <Button
          icon="cog"
          minimal={true}
          title="Settings & Menu"
          aria-label="Settings"
          className="settings-activity-btn"
          active={activity === "Settings"}
          onClick={handleActivityClick("Settings")}
        />
      </div>
    </div>
  );
};
