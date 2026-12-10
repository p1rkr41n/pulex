import * as React from "react";
import { useState, useEffect, useId } from "react";
import {
  FocusZone,
  getFocusZone,
  setFocusZone,
  subscribeFocusZone,
} from "../keyboardNav";
import { PanelSplitter } from "./PanelSplitter";

export interface SidebarProps {
  expanded: boolean;
  children: React.ReactNode;
  initialWidth?: number;
  minWidth?: number;
  className?: string;
  zone?: FocusZone;
  ariaLabel?: string;
}

export const Sidebar: React.FC<SidebarProps> = ({
  expanded,
  children,
  initialWidth = 340,
  minWidth = 220,
  className,
  zone,
  ariaLabel,
}) => {
  const [width, setWidth] = useState<number>(initialWidth);
  const [isResizing, setIsResizing] = useState<boolean>(false);
  const [activeZone, setActiveZone] = useState<FocusZone>(() => getFocusZone());
  const contentId = useId();

  useEffect(() => subscribeFocusZone(setActiveZone), []);

  useEffect(() => {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new Event("resize"));
    }
  }, [expanded]);

  const rawMaxWidth =
    typeof window !== "undefined" && window.innerWidth
      ? Math.min(window.innerWidth * 0.75, 850)
      : 850;
  const maxWidth = Math.max(minWidth, Math.round(rawMaxWidth));
  const clampedInitial = Math.max(minWidth, Math.min(maxWidth, initialWidth));

  const expandClass = expanded ? "sidebar-expanded" : "sidebar-collapsed";
  const resizingClass = isResizing ? " is-resizing" : "";
  const extraClass = className ? ` ${className}` : "";
  const focusedClass =
    expanded && zone && activeZone === zone ? " is-zone-focused" : "";

  return (
    <div
      className={"sidebar " + expandClass + resizingClass + extraClass + focusedClass}
      style={expanded ? { width: `${width}px`, minWidth: `${width}px` } : undefined}
      data-pulex-zone={zone}
      onMouseDown={() => {
        if (zone) {
          setFocusZone(zone);
        }
      }}
    >
      <div id={contentId} className="sidebar-content">
        <div className="sidebar-content-inner">{children}</div>
      </div>
      {expanded && (
        <PanelSplitter
          orientation="vertical"
          value={width}
          min={minWidth}
          max={maxWidth}
          defaultValue={clampedInitial}
          step={24}
          shiftStep={48}
          ariaLabel={ariaLabel ? `Resize ${ariaLabel}` : "Resize sidebar panel"}
          controlsId={contentId}
          showPresets={true}
          presets={[
            { label: "Compact", value: minWidth },
            { label: "Default", value: clampedInitial },
            {
              label: "Wide",
              value: Math.min(maxWidth, Math.round(clampedInitial * 1.4)),
            },
          ]}
          className="sidebar-resizer"
          onChange={setWidth}
          onDragStateChange={setIsResizing}
        />
      )}
    </div>
  );
};

