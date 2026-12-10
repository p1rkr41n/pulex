import * as React from "react";
import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { DiscoveredLeafField, InferredDuckDbType } from "../types/NestedJsonContracts";
import {
  calculateLineCount,
  getHeightAndScrollState,
} from "../utils/CellLineCalculator";

export interface NestedFieldsTableProps {
  fields: DiscoveredLeafField[];
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onToggleField: (dotPath: string, enabled: boolean) => void;
  onToggleAll: (enabled: boolean) => void;
  onInvertSelection: () => void;
  onRenameField: (dotPath: string, newName: string) => void;
  onChangeType: (dotPath: string, newType: InferredDuckDbType) => void;
}

type SortColumn = "enabled" | "name" | "sample" | "type" | "fill";
export type ResizableNestedCol = "name" | "type" | "fill" | "sample";

export const MIN_NESTED_COL_WIDTH = 45;
export const DEFAULT_NESTED_COL_WIDTHS: Record<ResizableNestedCol, number> = {
  name: 190,
  type: 105,
  fill: 110,
  sample: 220,
};

const AVAILABLE_TYPES: InferredDuckDbType[] = [
  "VARCHAR",
  "BIGINT",
  "INTEGER",
  "DOUBLE",
  "BOOLEAN",
  "TIMESTAMP"
];

export const NestedFieldsTable: React.FC<NestedFieldsTableProps> = ({
  fields,
  searchQuery,
  onSearchChange,
  onToggleField,
  onToggleAll,
  onInvertSelection,
  onRenameField,
  onChangeType
}) => {
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState<string>("");
  const [sortCol, setSortCol] = useState<SortColumn>("name");
  const [sortAsc, setSortAsc] = useState<boolean>(true);

  // Column width state with >= 45px clamping
  const [colWidths, setColWidths] = useState<Record<ResizableNestedCol, number>>(
    DEFAULT_NESTED_COL_WIDTHS
  );
  const draggingRef = useRef<{
    col: ResizableNestedCol;
    startX: number;
    startWidth: number;
  } | null>(null);

  // Dynamic sample value cell expansion state
  const [expandedSamplePath, setExpandedSamplePath] = useState<string | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);

  // 4-Way Collapse Lifecycle: Click outside table container & Escape key
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        tableContainerRef.current &&
        !tableContainerRef.current.contains(e.target as Node)
      ) {
        setExpandedSamplePath(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExpandedSamplePath(null);
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("mousedown", handleOutsideClick);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", handleKeyDown);
      }
    };
  }, []);

  // Draggable Column Header Resizing with >= 45px minWidth clamping
  const handleResizeMouseDown = useCallback(
    (col: ResizableNestedCol, e: React.MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = colWidths[col];
      draggingRef.current = { col, startX, startWidth };

      if (typeof document !== "undefined") {
        document.body.classList.add("col-resizing");
      }

      const onMouseMove = (moveEvt: MouseEvent) => {
        if (!draggingRef.current) return;
        const rawDelta = moveEvt.clientX - draggingRef.current.startX;
        const delta = Number.isFinite(rawDelta) ? rawDelta : 0;
        const newWidth = Math.max(
          MIN_NESTED_COL_WIDTH,
          draggingRef.current.startWidth + delta
        );
        setColWidths((prev) => ({
          ...prev,
          [draggingRef.current!.col]: newWidth,
        }));
      };

      const cleanup = () => {
        draggingRef.current = null;
        if (typeof document !== "undefined") {
          document.body.classList.remove("col-resizing");
          document.removeEventListener("mousemove", onMouseMove);
          document.removeEventListener("mouseup", cleanup);
          document.removeEventListener("mouseleave", cleanup);
        }
        if (typeof window !== "undefined") {
          window.removeEventListener("blur", cleanup);
        }
      };

      if (typeof document !== "undefined") {
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", cleanup);
        document.addEventListener("mouseleave", cleanup);
      }
      if (typeof window !== "undefined") {
        window.addEventListener("blur", cleanup);
      }
    },
    [colWidths]
  );

  // Double-Click Header Auto-Fit
  const handleAutoFit = useCallback(
    (col: ResizableNestedCol, e?: React.MouseEvent) => {
      if (e) {
        e.stopPropagation();
        e.preventDefault();
      }
      let maxLen = 10;
      if (col === "name") {
        maxLen = "Column / Path".length;
        fields.forEach((f) => {
          const n = (f.customColName || f.dotPath || "").length;
          if (n > maxLen) maxLen = n;
        });
      } else if (col === "type") {
        maxLen = "VARCHAR".length;
      } else if (col === "fill") {
        maxLen = "Fill Rate".length;
      } else if (col === "sample") {
        maxLen = "Sample Value".length;
        fields.forEach((f) => {
          const s = (f.sampleValue || "").length;
          if (s > maxLen) maxLen = s;
        });
      }
      const computedWidth = Math.max(
        MIN_NESTED_COL_WIDTH,
        Math.min(600, Math.round(maxLen * 7.5 + 24))
      );
      setColWidths((prev) => ({
        ...prev,
        [col]: computedWidth,
      }));
    },
    [fields]
  );

  // Filter fields based on search query
  const filteredFields = useMemo(() => {
    if (!searchQuery || !searchQuery.trim()) {
      return fields;
    }
    const q = searchQuery.toLowerCase().trim();
    return fields.filter(
      (f) =>
        f.dotPath.toLowerCase().includes(q) ||
        (f.customColName && f.customColName.toLowerCase().includes(q)) ||
        (f.sampleValue && f.sampleValue.toLowerCase().includes(q)) ||
        f.inferredType.toLowerCase().includes(q)
    );
  }, [fields, searchQuery]);

  // Sort filtered fields
  const sortedFields = useMemo(() => {
    const list = [...filteredFields];
    list.sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case "enabled":
          cmp = (a.enabled === b.enabled ? 0 : a.enabled ? -1 : 1);
          break;
        case "name": {
          const nameA = a.customColName || a.dotPath;
          const nameB = b.customColName || b.dotPath;
          cmp = nameA.localeCompare(nameB);
          break;
        }
        case "sample":
          cmp = (a.sampleValue || "").localeCompare(b.sampleValue || "");
          break;
        case "type":
          cmp = a.inferredType.localeCompare(b.inferredType);
          break;
        case "fill":
          cmp = a.fillRate - b.fillRate;
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [filteredFields, sortCol, sortAsc]);

  const enabledCount = useMemo(() => {
    return fields.filter((f) => f.enabled).length;
  }, [fields]);

  const handleHeaderSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortAsc(!sortAsc);
    } else {
      setSortCol(col);
      setSortAsc(col === "fill" ? false : true);
    }
  };

  const handleStartRename = (field: DiscoveredLeafField) => {
    setEditingPath(field.dotPath);
    setEditingValue(field.customColName || field.dotPath);
  };

  const handleCommitRename = (dotPath: string) => {
    const cleanName = editingValue.trim();
    if (cleanName) {
      onRenameField(dotPath, cleanName);
    }
    setEditingPath(null);
  };

  const handleKeyDownRename = (e: React.KeyboardEvent, dotPath: string) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCommitRename(dotPath);
    } else if (e.key === "Escape") {
      setEditingPath(null);
    }
  };

  const getAriaSort = (col: SortColumn): "ascending" | "descending" | "none" => {
    if (sortCol !== col) return "none";
    return sortAsc ? "ascending" : "descending";
  };

  return (
    <div className="nested-fields-table-container pulex-hig-section" ref={tableContainerRef}>
      <div className="pulex-hig-section-header">
        <div className="pulex-hig-section-title-group">
          <span className="pulex-hig-section-title">
            Discovered fields ({fields.length})
          </span>
          {fields.length > 0 && (
            <span className="pulex-parse-selected-badge" role="status" aria-live="polite">
              {enabledCount}/{fields.length} selected
            </span>
          )}
        </div>
        <div className="pulex-hig-section-actions">
          <button
            type="button"
            className="bulk-btn"
            id="btn-invert-selection"
            onClick={onInvertSelection}
            title="Invert current field selection"
          >
            Invert
          </button>
        </div>
      </div>

      {/* Unified Apple HIG Inset-Grouped Card */}
      <div className="nested-table-scroll-wrap">
        <div className="pulex-parse-card-search">
          <label htmlFor="nested-field-search" className="sr-only">
            Search nested JSON fields
          </label>
          <svg
            aria-hidden="true"
            className="pulex-parse-card-search-icon"
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="currentColor"
          >
            <path d="M11.742 10.344a6.5 6.5 0 1 0-1.397 1.398h-.001c.03.04.062.078.098.115l3.85 3.85a1 1 0 0 0 1.415-1.414l-3.85-3.85a1.007 1.007 0 0 0-.115-.1zM12 6.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0z" />
          </svg>
          <input
            type="text"
            id="nested-field-search"
            className="pulex-parse-card-search-input"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter fields, paths, values..."
            spellCheck={false}
          />
          {searchQuery && (
            <button
              type="button"
              className="pulex-parse-search-clear-btn"
              onClick={() => onSearchChange("")}
              aria-label="Clear field search"
              title="Clear search"
            >
              ✕
            </button>
          )}
        </div>

        <table className="nested-fields-table">
          <thead>
            <tr>
              <th className="pulex-parse-th-check">
                <input
                  type="checkbox"
                  id="pulex-nested-select-all"
                  className="pulex-hig-checkbox"
                  checked={fields.length > 0 && enabledCount === fields.length}
                  onChange={(e) => onToggleAll(e.target.checked)}
                  aria-label="Toggle all nested fields"
                  title="Toggle all fields"
                />
                <label htmlFor="pulex-nested-select-all" style={{ cursor: "pointer", margin: 0 }}>
                  Select all
                </label>
              </th>

              <th
                className="pulex-parse-th-sort"
                aria-sort={getAriaSort(sortCol)}
              >
                <label htmlFor="pulex-nested-sort-select" className="pulex-hig-inline-label">
                  Sort
                </label>
                <select
                  id="pulex-nested-sort-select"
                  className="pulex-parse-sort-select"
                  aria-label="Sort nested fields by"
                  value={sortCol}
                  onChange={(e) => handleHeaderSort(e.target.value as SortColumn)}
                >
                  <option value="name">Name</option>
                  <option value="fill">Fill</option>
                  <option value="type">Type</option>
                  <option value="sample">Sample</option>
                  <option value="enabled">Selected</option>
                </select>
                <button
                  type="button"
                  className="pulex-parse-sort-dir-btn"
                  onClick={() => setSortAsc(!sortAsc)}
                  aria-label={sortAsc ? "Sort ascending (click to reverse)" : "Sort descending (click to reverse)"}
                  title={sortAsc ? "Ascending" : "Descending"}
                >
                  {sortAsc ? "↑" : "↓"}
                </button>
              </th>
            </tr>
          </thead>

          <tbody>
            {sortedFields.length === 0 ? (
              <tr>
                <td colSpan={4} className="nested-empty-cell">
                  {fields.length === 0
                    ? "No nested JSON fields discovered in sample."
                    : `No fields match filter "${searchQuery}".`}
                </td>
              </tr>
            ) : (
              sortedFields.map((field) => {
                const isEditing = editingPath === field.dotPath;
                const fillPct = Math.round(field.fillRate * 100);
                const hasCustomName =
                  field.customColName && field.customColName !== field.dotPath;
                const fillDotClass =
                  field.fillRate >= 0.8 ? "is-ok" : field.fillRate >= 0.4 ? "is-warn" : "is-muted";

                return (
                  <tr
                    key={field.dotPath}
                    className={`nested-row ${field.enabled ? "row-enabled" : "row-disabled"}`}
                  >
                    {/* Checkbox */}
                    <td className="col-check">
                      <input
                        type="checkbox"
                        className="pulex-hig-checkbox"
                        checked={field.enabled}
                        onChange={(e) => onToggleField(field.dotPath, e.target.checked)}
                        aria-label={`Select field ${field.customColName || field.dotPath}`}
                        title={field.enabled ? "Field enabled for extraction" : "Field disabled"}
                      />
                    </td>

                    {/* Column Name / Dot Path */}
                    <td className="col-name">
                      {isEditing ? (
                        <input
                          type="text"
                          className="nested-inline-input"
                          aria-label={`Rename output column for ${field.dotPath}`}
                          value={editingValue}
                          autoFocus
                          onChange={(e) => setEditingValue(e.target.value)}
                          onBlur={() => handleCommitRename(field.dotPath)}
                          onKeyDown={(e) => handleKeyDownRename(e, field.dotPath)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="nested-name-display"
                          onClick={() => handleStartRename(field)}
                          title="Click to rename output column"
                        >
                          <span className="output-name">
                            {field.customColName || field.dotPath}
                          </span>
                          {hasCustomName && (
                            <span className="original-dotpath" title={`Original path: ${field.dotPath}`}>
                              {field.dotPath}
                            </span>
                          )}
                          <svg
                            aria-hidden="true"
                            className="rename-icon"
                            width="10"
                            height="10"
                            viewBox="0 0 16 16"
                            fill="currentColor"
                          >
                            <path d="M12.854.146a.5.5 0 0 0-.707 0L10.5 1.793 14.207 5.5l1.647-1.646a.5.5 0 0 0 0-.708l-3-3zm.646 6.061L9.793 2.5 3.293 9H3.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.207l6.5-6.5zm-7.468 7.468A.5.5 0 0 1 6 13.5V13h-.5a.5.5 0 0 1-.5-.5V12h-.5a.5.5 0 0 1-.5-.5V11h-.5a.5.5 0 0 1-.5-.5V10h-.5a.499.499 0 0 1-.175-.032l-.179.178a.5.5 0 0 0-.11.168l-2 5a.5.5 0 0 0 .65.65l5-2a.5.5 0 0 0 .168-.11l.178-.178z" />
                          </svg>
                        </button>
                      )}
                    </td>

                    {/* Compact Type + Fill Meta Cluster */}
                    <td className="col-meta">
                      <select
                        className="nested-type-select"
                        aria-label={`Inferred type for ${field.customColName || field.dotPath}`}
                        value={field.inferredType}
                        onChange={(e) =>
                          onChangeType(field.dotPath, e.target.value as InferredDuckDbType)
                        }
                        title="Inferred DuckDB type (click to change)"
                      >
                        {AVAILABLE_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                      <span className="pulex-field-fill-pill" title={`Fill rate: ${fillPct}%`}>
                        <span className={`pulex-hig-status-dot ${fillDotClass}`} aria-hidden="true" />
                        <span>{fillPct}%</span>
                      </span>
                    </td>

                    {/* Sample Value with Dynamic Line Expansion via CellLineCalculator */}
                    <td className="col-sample">
                      {(() => {
                        const isExpanded = expandedSamplePath === field.dotPath;
                        const rawText =
                          field.sampleValue !== "" ? field.sampleValue : "(null)";
                        const lineCount = calculateLineCount(
                          field.sampleValue,
                          colWidths.sample,
                          { padding: 12 }
                        );
                        const heightState = getHeightAndScrollState(
                          lineCount,
                          17,
                          8,
                          24
                        );

                        if (isExpanded && heightState.shouldExpand) {
                          return (
                            <button
                              type="button"
                              className={`sample-val-text is-expanded ${
                                heightState.className || ""
                              }`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedSamplePath(null);
                              }}
                              aria-expanded={true}
                              title="Collapse sample value"
                              style={{
                                height: `${heightState.height}px`,
                                maxHeight: `${heightState.height}px`,
                                overflowY: heightState.overflowY,
                                lineHeight: "17px",
                              }}
                            >
                              {rawText}
                            </button>
                          );
                        }

                        return (
                          <button
                            type="button"
                            className={`sample-val-text ${
                              heightState.className || "cell-flat"
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedSamplePath(
                                isExpanded ? null : field.dotPath
                              );
                            }}
                            aria-expanded={false}
                            title={field.sampleValue || "(null / empty)"}
                          >
                            {rawText}
                          </button>
                        );
                      })()}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
