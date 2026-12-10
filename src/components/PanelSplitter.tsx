import * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface PanelSplitterPreset {
  label: string;
  value: number;
}

export interface PanelSplitterProps {
  orientation?: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  collapsedValue?: number;
  step?: number;
  shiftStep?: number;
  ariaLabel: string;
  controlsId?: string;
  inverted?: boolean;
  onChange: (nextSize: number) => void;
  onDragStateChange?: (isResizing: boolean) => void;
  presets?: PanelSplitterPreset[];
  showPresets?: boolean;
  className?: string;
  title?: string;
}

export const PanelSplitter: React.FC<PanelSplitterProps> = ({
  orientation = "vertical",
  value,
  min,
  max,
  defaultValue,
  collapsedValue,
  step = 24,
  shiftStep = 48,
  ariaLabel,
  controlsId,
  inverted = false,
  onChange,
  onDragStateChange,
  presets,
  showPresets = false,
  className,
  title,
}) => {
  const [isResizing, setIsResizing] = useState(false);
  const isDraggingRef = useRef(false);
  const startCoordRef = useRef(0);
  const startValueRef = useRef(value);
  const cleanupRef = useRef<(() => void) | null>(null);
  const lastNonCollapsedRef = useRef(defaultValue);

  if (value > (collapsedValue ?? min)) {
    lastNonCollapsedRef.current = value;
  }

  const clampValue = useCallback(
    (next: number): number => {
      const safeMin = Math.min(min, max);
      const safeMax = Math.max(min, max);
      return Math.round(Math.max(safeMin, Math.min(safeMax, next)));
    },
    [min, max]
  );

  const emitChange = useCallback(
    (next: number) => {
      const clamped = clampValue(next);
      onChange(clamped);
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new Event("resize"));
      }
    },
    [clampValue, onChange]
  );

  const stopResizing = useCallback(() => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    setIsResizing(false);
    onDragStateChange?.(false);
    if (typeof document !== "undefined" && document.body) {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new Event("resize"));
    }
  }, [onDragStateChange]);

  useEffect(() => {
    return () => {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
      if (isDraggingRef.current && typeof document !== "undefined" && document.body) {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };
  }, []);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      isDraggingRef.current = true;
      startCoordRef.current = orientation === "vertical" ? e.clientX : e.clientY;
      startValueRef.current = value;
      setIsResizing(true);
      onDragStateChange?.(true);
      if (typeof document !== "undefined" && document.body) {
        document.body.style.cursor =
          orientation === "vertical" ? "col-resize" : "row-resize";
        document.body.style.userSelect = "none";
      }

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!isDraggingRef.current) return;
        const coord =
          orientation === "vertical" ? moveEvent.clientX : moveEvent.clientY;
        const rawDelta = coord - startCoordRef.current;
        const signedDelta = inverted ? -rawDelta : rawDelta;
        emitChange(startValueRef.current + signedDelta);
      };

      const handleMouseUp = () => {
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        window.removeEventListener("blur", handleMouseUp);
        document.removeEventListener("mouseleave", handleMouseUp);
        cleanupRef.current = null;
        stopResizing();
      };

      cleanupRef.current = handleMouseUp;
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
      window.addEventListener("blur", handleMouseUp);
      document.addEventListener("mouseleave", handleMouseUp);
    },
    [orientation, value, inverted, emitChange, onDragStateChange, stopResizing]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const deltaStep = e.shiftKey ? shiftStep : step;
    const key = e.key;
    const dirFactor = inverted ? -1 : 1;

    if (orientation === "vertical") {
      if (key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        emitChange(value - deltaStep * dirFactor);
        return;
      }
      if (key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        emitChange(value + deltaStep * dirFactor);
        return;
      }
    } else {
      if (key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        emitChange(value - deltaStep * dirFactor);
        return;
      }
      if (key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        emitChange(value + deltaStep * dirFactor);
        return;
      }
    }

    if (key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      emitChange(min);
      return;
    }
    if (key === "End") {
      e.preventDefault();
      e.stopPropagation();
      emitChange(max);
      return;
    }
    if (key === "Enter" || key === " ") {
      e.preventDefault();
      e.stopPropagation();
      const targetCollapsed = collapsedValue ?? min;
      if (Math.abs(value - targetCollapsed) <= 2) {
        emitChange(lastNonCollapsedRef.current || defaultValue);
      } else {
        emitChange(targetCollapsed);
      }
    }
  };

  const resolvedPresets: PanelSplitterPreset[] =
    presets ??
    [
      { label: "Compact", value: clampValue(min) },
      { label: "Default", value: clampValue(defaultValue) },
      {
        label: "Wide",
        value: clampValue(Math.min(max, Math.round(defaultValue * 1.4))),
      },
    ];

  const classes = [
    "pulex-panel-splitter",
    `is-${orientation}`,
    isResizing ? "is-resizing" : "",
    className || "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-valuenow={clampValue(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-label={ariaLabel}
      aria-controls={controlsId}
      className={classes}
      title={
        title ||
        `${ariaLabel} (Use arrow keys to resize, Shift+Arrow for larger steps, Enter to toggle)`
      }
      onMouseDown={handleMouseDown}
      onDoubleClick={() => emitChange(defaultValue)}
      onKeyDown={handleKeyDown}
    >
      {showPresets && (
        <div
          className="pulex-splitter-presets"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {resolvedPresets.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`pulex-splitter-preset-btn${
                Math.abs(clampValue(value) - p.value) <= 4 ? " is-active" : ""
              }`}
              aria-label={`${ariaLabel}: ${p.label}`}
              onClick={(e) => {
                e.stopPropagation();
                emitChange(p.value);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
