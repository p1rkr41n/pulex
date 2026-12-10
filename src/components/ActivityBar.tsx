/**
 *  Left-most fixed nav bar on application pane
 */

import * as React from "react";
import { useId, useRef, useState } from "react";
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

type ToolId = "projects" | "pivot" | "parse" | "filter" | "settings";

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
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const filterHintId = useId();
  const [filterFeedback, setFilterFeedback] = useState<string>("");
  const [focusedToolId, setFocusedToolId] = useState<ToolId>(
    showDataSources ? "projects" : "pivot"
  );

  const isParseOpen = activity === "Parse" || Boolean(appState?.regexDialogOpen);
  const isFilterActive = Boolean(filterOpen) || activity === "Query";
  const filterDisabled =
    appState !== undefined
      ? !Boolean(appState.viewState?.dataView) ||
        Boolean(appState.activeLoadingFile?.isLoading || appState.activeLoadingFile?.error)
      : !onToggleFilter;
  const filterDisabledReason =
    appState !== undefined
      ? appState.activeLoadingFile?.isLoading
        ? "Filter is unavailable while the dataset is loading."
        : appState.activeLoadingFile?.error
          ? "Filter is unavailable because the active dataset failed to load."
          : "Open a dataset to enable filtering."
      : "Filter is unavailable in this view.";

  const enabledToolIds: ToolId[] = [
    ...(showDataSources ? (["projects"] as ToolId[]) : []),
    "pivot",
    "parse",
    "filter",
    "settings",
  ];
  const effectiveFocusedId: ToolId = enabledToolIds.includes(focusedToolId)
    ? focusedToolId
    : enabledToolIds[0];

  const handleToolbarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const key = e.key;
    if (
      key !== "ArrowDown" &&
      key !== "ArrowUp" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return;
    }
    const toolbarEl = toolbarRef.current;
    if (!toolbarEl) return;
    const buttons = Array.from(
      toolbarEl.querySelectorAll("button:not(:disabled)")
    ) as HTMLButtonElement[];
    if (buttons.length === 0) return;

    e.preventDefault();
    e.stopPropagation();

    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    const curIdx = activeEl ? buttons.indexOf(activeEl as HTMLButtonElement) : -1;

    let nextIdx = 0;
    if (key === "Home") {
      nextIdx = 0;
    } else if (key === "End") {
      nextIdx = buttons.length - 1;
    } else if (key === "ArrowDown") {
      nextIdx = curIdx >= 0 ? (curIdx + 1) % buttons.length : 0;
    } else if (key === "ArrowUp") {
      nextIdx = curIdx >= 0 ? (curIdx - 1 + buttons.length) % buttons.length : buttons.length - 1;
    }

    const nextBtn = buttons[nextIdx];
    if (nextBtn) {
      const nextTool = nextBtn.getAttribute("data-tool-id") as ToolId | null;
      if (nextTool) {
        setFocusedToolId(nextTool);
      }
      nextBtn.focus?.();
    }
  };

  const handleActivityClick =
    (buttonActivity: Activity) =>
      (_e: React.MouseEvent<HTMLElement, MouseEvent>) => {
        const nextActivity: Activity =
          activity === buttonActivity ? "None" : buttonActivity;
        actions.setActivity(nextActivity, stateRef);
        setFocusZone(ACTIVITY_TO_ZONE[nextActivity] || "grid");
      };

  const activityButton = (
    toolId: ToolId,
    target: Activity,
    iconName: IconName,
    className: string,
    ariaLabel: string,
    title: string,
    controlsId: string,
    keyShortcuts: string,
    badgeKeys?: string,
    badgeGroup?: FunctionalColorGroup
  ): JSX.Element => (
    <Button
      icon={iconName}
      minimal={true}
      active={activity === target}
      className={className}
      aria-label={ariaLabel}
      aria-pressed={activity === target}
      aria-controls={controlsId}
      aria-keyshortcuts={keyShortcuts}
      data-tool-id={toolId}
      tabIndex={effectiveFocusedId === toolId ? 0 : -1}
      onFocus={() => setFocusedToolId(toolId)}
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
        "projects",
        "DataSource",
        "database",
        "pulex-activity-data",
        "Projects",
        "Projects (1)",
        "pulex-sidebar-projects",
        "1 Alt+1",
        "1",
        "data"
      )
    : null;

  return (
    <nav
      className="pulex-activity-nav"
      aria-label="Workspace navigation"
      style={{ display: "flex", height: "100%", flex: "0 0 auto" }}
    >
      <div
        ref={toolbarRef}
        className="activityBar pulex-hig-rail"
        role="toolbar"
        aria-orientation="vertical"
        aria-label="Workspace tools"
        onKeyDown={handleToolbarKeyDown}
      >
        {dataSourceButton}
        {activityButton(
          "pivot",
          "Pivot",
          "pivot-table",
          "pulex-activity-transform",
          "Pivot and columns",
          "Pivot & Columns (2)",
          "pulex-sidebar-pivot",
          "2 Alt+2",
          "2",
          "transform"
        )}
        <Button
          icon={<ParseSplitIcon size={16} />}
          minimal={true}
          active={isParseOpen}
          className="parse-activity-btn pulex-activity-transform"
          aria-label="Parse columns"
          aria-pressed={isParseOpen}
          aria-controls="pulex-sidebar-parse"
          aria-keyshortcuts="3 Alt+3"
          data-tool-id="parse"
          tabIndex={effectiveFocusedId === "parse" ? 0 : -1}
          onFocus={() => setFocusedToolId("parse")}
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
          active={isFilterActive}
          className={`filter-activity-btn pulex-activity-transform${
            filterDisabled ? " bp4-disabled" : ""
          }`}
          aria-label="Filter"
          aria-disabled={filterDisabled ? "true" : undefined}
          aria-describedby={filterDisabled ? filterHintId : undefined}
          aria-pressed={isFilterActive}
          aria-controls="pulex-sidebar-queries pulex-filter-drawer"
          aria-keyshortcuts="/ Ctrl+F"
          data-tool-id="filter"
          tabIndex={effectiveFocusedId === "filter" ? 0 : -1}
          onFocus={() => setFocusedToolId("filter")}
          title="Filter (/ or Ctrl+F)"
          onClick={(e) => {
            if (filterDisabled) {
              e.preventDefault();
              setFilterFeedback(filterDisabledReason);
              return;
            }
            setFilterFeedback("");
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
            aria-pressed={activity === "Settings"}
            aria-controls="pulex-sidebar-settings"
            aria-keyshortcuts="4 Alt+4"
            data-tool-id="settings"
            tabIndex={effectiveFocusedId === "settings" ? 0 : -1}
            onFocus={() => setFocusedToolId("settings")}
            className="settings-activity-btn pulex-activity-system"
            active={activity === "Settings"}
            onClick={handleActivityClick("Settings")}
          >
            <KeyBadge keys="4" group="system" scope="landmark" corner />
          </Button>
        </div>
      </div>
      {filterDisabled && (
        <span id={filterHintId} className="sr-only">
          {filterDisabledReason}
        </span>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {filterDisabled ? filterFeedback : ""}
      </span>
    </nav>
  );
};
