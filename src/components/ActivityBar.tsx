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
import { FocusZone, setFocusZone } from "../keyboardNav";

export interface ActivityBarProps {
  activity: Activity;
  showDataSources: boolean;
  appState?: AppState;
  stateRef: StateRef<AppState>;
}

const ACTIVITY_TO_ZONE: Partial<Record<Activity, FocusZone>> = {
  DataSource: "projects",
  Pivot: "pivot",
  Parse: "parse",
  Settings: "settings",
};

export const ActivityBar: React.FC<ActivityBarProps> = ({
  activity,
  showDataSources,
  appState,
  stateRef,
}) => {
  const handleActivityClick =
    (buttonActivity: Activity) =>
      (_e: React.MouseEvent<HTMLElement, MouseEvent>) => {
        const nextActivity: Activity =
          activity === buttonActivity ? "None" : buttonActivity;
        actions.setActivity(nextActivity, stateRef);
        setFocusZone(ACTIVITY_TO_ZONE[nextActivity] || "grid");
      };

  const activityButton = (
    target: Activity,
    iconName: IconName,
    className?: string,
    title?: string
  ): JSX.Element => (
    <Button
      icon={iconName}
      minimal={true}
      active={activity === target}
      className={className}
      title={title}
      onClick={handleActivityClick(target)}
    />
  );

  const dataSourceButton = showDataSources
    ? activityButton("DataSource", "database", "pulex-activity-data", "Projects (1)")
    : null;

  const isParseOpen = activity === "Parse" || Boolean(appState?.regexDialogOpen);

  return (
    <div className={"activityBar"}>
      {dataSourceButton}
      {/* activityButton("Query", "build") */}
      {activityButton(
        "Pivot",
        "pivot-table",
        "pulex-activity-transform",
        "Pivot & Columns (2)"
      )}
      <Button
        icon={<ParseSplitIcon size={16} />}
        minimal={true}
        active={isParseOpen}
        className="parse-activity-btn pulex-activity-transform"
        aria-label="Parse Columns"
        title="Parse Columns (3)"
        onClick={() => {
          const nextActivity: Activity = isParseOpen ? "None" : "Parse";
          actions.setActivity(nextActivity, stateRef);
          setFocusZone(nextActivity === "Parse" ? "parse" : "grid");
        }}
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
          title="Settings (4)"
          aria-label="Settings"
          className="settings-activity-btn pulex-activity-system"
          active={activity === "Settings"}
          onClick={handleActivityClick("Settings")}
        />
      </div>
    </div>
  );
};
