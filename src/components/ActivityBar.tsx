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
import {
  FocusZone,
  FunctionalColorGroup,
  setFocusZone,
} from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";

export interface ActivityBarProps {
  activity: Activity;
  showDataSources: boolean;
  appState?: AppState;
  stateRef: StateRef<AppState>;
  filterOpen?: boolean;
  onToggleFilter?: () => void;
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
  filterOpen,
  onToggleFilter,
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
    title?: string,
    badgeKeys?: string,
    badgeGroup?: FunctionalColorGroup
  ): JSX.Element => (
    <Button
      icon={iconName}
      minimal={true}
      active={activity === target}
      className={className}
      title={title}
      onClick={handleActivityClick(target)}
    >
      {badgeKeys ? (
        <KeyBadge keys={badgeKeys} group={badgeGroup} scope="landmark" corner />
      ) : null}
    </Button>
  );

  const dataSourceButton = showDataSources
    ? activityButton(
        "DataSource",
        "database",
        "pulex-activity-data",
        "Projects (1)",
        "1",
        "data"
      )
    : null;

  const isParseOpen = activity === "Parse" || Boolean(appState?.regexDialogOpen);
  const filterDisabled =
    appState !== undefined
      ? !Boolean(appState.viewState?.dataView) ||
        Boolean(appState.activeLoadingFile?.isLoading || appState.activeLoadingFile?.error)
      : !onToggleFilter;

  return (
    <div className={"activityBar"}>
      {dataSourceButton}
      {/* activityButton("Query", "build") */}
      {activityButton(
        "Pivot",
        "pivot-table",
        "pulex-activity-transform",
        "Pivot & Columns (2)",
        "2",
        "transform"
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
      >
        <KeyBadge keys="3" group="transform" scope="landmark" corner />
      </Button>
      <Button
        icon="filter"
        minimal={true}
        active={Boolean(filterOpen)}
        disabled={filterDisabled}
        className="filter-activity-btn pulex-activity-transform"
        aria-label="Filter"
        title="Filter (/ or Ctrl+F)"
        onClick={() => {
          if (filterDisabled) return;
          onToggleFilter?.();
        }}
      >
        <KeyBadge keys="/" group="transform" scope="landmark" corner />
      </Button>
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
        >
          <KeyBadge keys="4" group="system" scope="landmark" corner />
        </Button>
      </div>
    </div>
  );
};
