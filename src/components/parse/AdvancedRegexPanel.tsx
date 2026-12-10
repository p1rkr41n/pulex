import * as React from "react";
import { useMemo, useEffect, useRef } from "react";
import {
  FormGroup,
  InputGroup,
  HTMLSelect,
  Intent,
} from "@blueprintjs/core";
import { ExtractionRow, hasTauriIpc, scanParseSampleViaIpc } from "./types";

export interface AdvancedRegexPanelProps {
  columns: string[];
  selectedCol: string;
  onSelectCol: (col: string) => void;
  onReloadSample: () => void;
  regexPattern: string;
  onRegexPatternChange: (pattern: string) => void;
  sampleText: string;
  advRows: ExtractionRow[];
  onAdvRowsChange: React.Dispatch<React.SetStateAction<ExtractionRow[]>>;
  sampleEditor?: React.ReactNode;
}

export const AdvancedRegexPanel: React.FC<AdvancedRegexPanelProps> = ({
  columns,
  selectedCol,
  onSelectCol,
  onReloadSample,
  regexPattern,
  onRegexPatternChange,
  sampleText,
  advRows,
  onAdvRowsChange,
  sampleEditor,
}) => {
  const colOptions = useMemo(
    () => columns.map((colName) => ({ label: colName, value: colName })),
    [columns]
  );

  const inferReqIdRef = useRef<number>(0);

  // Regex evaluation against active sample line
  const advEval = useMemo(() => {
    if (!regexPattern.trim()) {
      return {
        isValid: false,
        error: null as string | null,
        numGroups: 0,
        captureGroupCount: 0,
        match: null as RegExpExecArray | null,
        matched: false,
      };
    }
    try {
      const rx = new RegExp(regexPattern);
      const match = rx.exec(sampleText);
      const dummyMatch = new RegExp(regexPattern + "|").exec("");
      const captureGroupCount = dummyMatch ? dummyMatch.length - 1 : 0;

      return {
        isValid: true,
        error: null as string | null,
        numGroups: captureGroupCount > 0 ? captureGroupCount : 1,
        captureGroupCount,
        match,
        matched: !!match,
      };
    } catch (err: any) {
      return {
        isValid: false,
        error: err.message || "Invalid regular expression syntax",
        numGroups: 0,
        captureGroupCount: 0,
        match: null as RegExpExecArray | null,
        matched: false,
      };
    }
  }, [regexPattern, sampleText]);

  // Update capture group mapping rows whenever regex evaluation changes
  useEffect(() => {
    if (!advEval.isValid || advEval.numGroups <= 0) {
      onAdvRowsChange([]);
      return;
    }

    const captureGroupCount = advEval.captureGroupCount || 0;
    const match = advEval.match;
    const newRows: ExtractionRow[] = [];

    if (captureGroupCount > 0) {
      for (let i = 1; i <= captureGroupCount; i++) {
        const val = match && match[i] !== undefined ? match[i] : "(no match)";
        newRows.push({
          id: `grp_${i}`,
          sourceKeyOrIdx: i,
          outputColName: `group_${i}`,
          sampleVal: val,
          colType: "VARCHAR",
          fillRate: 100,
          enabled: true,
        });
      }
    } else {
      const val = match && match[0] !== undefined ? match[0] : "(no match)";
      newRows.push({
        id: "grp_0",
        sourceKeyOrIdx: 0,
        outputColName: "full_match",
        sampleVal: val,
        colType: "VARCHAR",
        fillRate: 100,
        enabled: true,
      });
    }

    onAdvRowsChange((prevRows) => {
      const prevMap = new Map(prevRows.map((r) => [String(r.sourceKeyOrIdx), r]));
      return newRows.map((nr) => {
        const existing = prevMap.get(String(nr.sourceKeyOrIdx));
        if (existing) {
          return {
            ...nr,
            outputColName: existing.outputColName || nr.outputColName,
            colType: existing.colType || nr.colType,
            enabled: existing.enabled,
          };
        }
        return nr;
      });
    });

    const captureValues = newRows.map((r) => (r.sampleVal === "(no match)" ? "" : r.sampleVal));
    if (hasTauriIpc() && selectedCol && captureValues.some((v) => v.length > 0)) {
      const reqId = ++inferReqIdRef.current;
      void scanParseSampleViaIpc({
        columnName: selectedCol,
        inlineSamples: [],
        inferValues: captureValues,
      })
        .then((res) => {
          if (reqId !== inferReqIdRef.current) return;
          const inferred = res?.inferredTypes;
          if (!Array.isArray(inferred) || inferred.length === 0) return;
          onAdvRowsChange((rows) =>
            rows.map((r, idx) => {
              const nextType = inferred[idx];
              if (!nextType || r.sampleVal === "(no match)") return r;
              return { ...r, colType: nextType };
            })
          );
        })
        .catch(() => {
          // keep default VARCHAR on IPC failure
        });
    }
  }, [advEval, onAdvRowsChange, selectedCol]);

  return (
    <>
      <div style={{ display: "flex", gap: "8px", alignItems: "flex-end", marginBottom: "8px" }}>
        <div style={{ flex: 1, minWidth: 0, maxWidth: "100%" }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "12px",
              fontWeight: 600,
              color: "var(--md-sys-color-on-surface, #182026)",
              marginBottom: "4px",
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="var(--md-sys-color-on-surface-variant, #5c7080)">
              <path d="M8 0C3.6 0 0 .9 0 2v12c0 1.1 3.6 2 8 2s8-.9 8-2V2c0-1.1-3.6-2-8-2zm6 12c0 .4-2.2 1-6 1s-6-.6-6-1V9.7c1.6.8 3.7 1.3 6 1.3s4.4-.5 6-1.3V12zm0-4c0 .4-2.2 1-6 1s-6-.6-6-1V5.7c1.6.8 3.7 1.3 6 1.3s4.4-.5 6-1.3V8zm0-4.3c-1.6.8-3.7 1.3-6 1.3s-4.4-.5-6-1.3V2c0-.4 2.2-1 6-1s6 .6 6 1v1.7z" />
            </svg>
            <span>Source Column:</span>
          </label>
          <HTMLSelect
            fill={true}
            value={selectedCol}
            onChange={(e) => onSelectCol(e.target.value)}
            options={colOptions}
          />
        </div>
        <button
          type="button"
          className="bp4-button bp4-minimal"
          title="Reload Sample Pool"
          onClick={onReloadSample}
          style={{
            padding: "6px 9px",
            height: "30px",
            width: "30px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            border: "1px solid var(--md-sys-color-outline-variant, #c5d0d8)",
            borderRadius: "3px",
            background: "var(--md-sys-color-surface-container, #ffffff)",
            color: "var(--md-sys-color-on-surface-variant, #5c7080)",
            cursor: "pointer",
          }}
          aria-label="Reload Sample"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
            <path fillRule="evenodd" clipRule="evenodd" d="M12.83 8a4.83 4.83 0 1 1-1.42-3.42l-1.41 1.42H14V2l-1.58 1.58A6.83 6.83 0 1 0 14.83 8h-2z" />
          </svg>
        </button>
      </div>

      {sampleEditor}

      <div>
        <FormGroup
          label="Regular Expression (Regex):"
          intent={advEval.error ? Intent.DANGER : Intent.NONE}
          style={{ marginBottom: "12px" }}
        >
          <InputGroup
            fill={true}
            value={regexPattern}
            onChange={(e) => onRegexPatternChange(e.target.value)}
            placeholder="e.g. (\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+\[(\w+)\]\s+(.*)"
            style={{
              fontFamily: "Consolas, monospace",
              fontSize: "12px",
              backgroundColor: "var(--md-sys-color-surface-container, #ffffff)",
              color: "var(--md-sys-color-on-surface, #182026)",
              border: "1px solid var(--md-sys-color-outline-variant, #c5d0d8)",
            }}
            intent={advEval.error ? Intent.DANGER : Intent.NONE}
          />
          {advEval.error && (
            <div style={{ color: "#db3737", fontSize: "11px", marginTop: "4px" }}>
              {advEval.error}
            </div>
          )}
        </FormGroup>

        <label
          style={{
            fontSize: "12px",
            fontWeight: 600,
            color: "var(--md-sys-color-on-surface, #182026)",
            marginBottom: "6px",
            display: "block",
          }}
        >
          Capture Groups & Column Renaming:
        </label>

        <div
          style={{
            maxHeight: "200px",
            overflowY: "auto",
            overflowX: "auto",
            border: "1px solid var(--md-sys-color-outline-variant, #d8e1e8)",
            borderRadius: "6px",
            background: "var(--md-sys-color-surface-container-low, #ffffff)",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead style={{ position: "sticky", top: 0, zIndex: 2, background: "var(--md-sys-color-surface-container, #ebf1f5)" }}>
              <tr style={{ background: "var(--md-sys-color-surface-container, #ebf1f5)", borderBottom: "1px solid var(--md-sys-color-outline-variant, #d8e1e8)" }}>
                <th style={{ width: "30px", padding: "6px 8px" }}>
                  <input
                    type="checkbox"
                    checked={advRows.length > 0 && advRows.every((r) => r.enabled)}
                    onChange={(e) => {
                      const val = e.target.checked;
                      onAdvRowsChange((rows) => rows.map((r) => ({ ...r, enabled: val })));
                    }}
                  />
                </th>
                <th style={{ width: "100px", padding: "6px 8px", color: "var(--md-sys-color-on-surface-variant, #5c7080)" }} title="Regex Capture Group (1-based index)">
                  Group
                </th>
                <th style={{ padding: "6px 8px", color: "var(--md-sys-color-on-surface-variant, #5c7080)" }} title="Extracted sample value from current row">
                  Sample
                </th>
                <th style={{ width: "220px", padding: "6px 8px", color: "var(--md-sys-color-on-surface-variant, #5c7080)" }} title="Target column name in generated table">
                  New name
                </th>
              </tr>
            </thead>
            <tbody>
              {advRows.map((row) => (
                <tr key={row.id} style={{ borderBottom: "1px solid var(--md-sys-color-outline-variant, #ebf1f5)", opacity: row.enabled ? 1 : 0.45 }}>
                  <td style={{ padding: "5px 8px" }}>
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(e) => {
                        const val = e.target.checked;
                        onAdvRowsChange((rows) =>
                          rows.map((r) => (r.id === row.id ? { ...r, enabled: val } : r))
                        );
                      }}
                    />
                  </td>
                  <td style={{ padding: "5px 8px" }}>
                    <span
                      style={{
                        fontFamily: "Consolas, monospace",
                        fontSize: "11px",
                        color: "var(--pulex-group-transform, #d97706)",
                        background: "var(--pulex-group-transform-soft, rgba(217, 119, 6, 0.12))",
                        border: "1px solid var(--pulex-group-transform-border, rgba(217, 119, 6, 0.36))",
                        padding: "2px 6px",
                        borderRadius: "2px",
                        fontWeight: 600,
                      }}
                    >
                      Group ({row.sourceKeyOrIdx})
                    </span>
                  </td>
                  <td style={{ padding: "5px 8px", fontFamily: "Consolas, monospace", fontSize: "11px", color: "var(--md-sys-color-on-surface-variant, #5c7080)" }}>
                    {row.sampleVal}
                  </td>
                  <td style={{ padding: "5px 8px" }}>
                    <input
                      type="text"
                      value={row.outputColName}
                      onChange={(e) => {
                        const val = e.target.value;
                        onAdvRowsChange((rows) =>
                          rows.map((r) => (r.id === row.id ? { ...r, outputColName: val } : r))
                        );
                      }}
                      style={{
                        background: "var(--md-sys-color-surface-container-high, #ffffff)",
                        border: "1px solid var(--md-sys-color-outline-variant, #c5d0d8)",
                        borderRadius: "3px",
                        color: "var(--md-sys-color-on-surface, #182026)",
                        fontSize: "11px",
                        fontWeight: 600,
                        padding: "4px 8px",
                        width: "100%",
                        outline: "none",
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
};
