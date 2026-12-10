import * as React from "react";
import { useState, useMemo, useEffect, useRef } from "react";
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
  const [syntaxHelpOpen, setSyntaxHelpOpen] = useState<boolean>(false);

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

  const regexValidationMessage = advEval.error
    ? advEval.error
    : !regexPattern.trim()
      ? "Enter a regular expression pattern to extract capture groups."
      : null;

  const regexStatusSummary = regexValidationMessage
    ? ""
    : advEval.matched
      ? `Matched ${
          advEval.captureGroupCount > 0
            ? `${advEval.captureGroupCount} capture group${advEval.captureGroupCount === 1 ? "" : "s"}`
            : "full pattern"
        } on active sample row.`
      : "Pattern is valid, but did not match the active sample row.";

  const selectedRegexCount = advRows.filter((r) => r.enabled).length;

  return (
    <div className="pulex-parse-regex-panel">
      <div className="pulex-hig-section">
        <div className="pulex-hig-card">
          <div className="pulex-hig-row">
            <label htmlFor="pulex-regex-source-select" className="pulex-hig-row-label">
              Source
            </label>
            <div className="pulex-hig-row-control">
              <select
                id="pulex-regex-source-select"
                className="pulex-hig-select"
                value={selectedCol}
                onChange={(e) => onSelectCol(e.target.value)}
              >
                {colOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="pulex-hig-icon-btn"
                title="Reload sample pool"
                onClick={onReloadSample}
                aria-label="Reload sample"
              >
                <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
                  <path fillRule="evenodd" clipRule="evenodd" d="M12.83 8a4.83 4.83 0 1 1-1.42-3.42l-1.41 1.42H14V2l-1.58 1.58A6.83 6.83 0 1 0 14.83 8h-2z" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      {sampleEditor}

      <div className="pulex-parse-regex-body">
        <div className="pulex-hig-section">
          <div className="pulex-hig-section-header">
            <label htmlFor="pulex-regex-pattern-input" className="pulex-hig-section-title">
              Regular expression
            </label>
            <div className="pulex-hig-section-actions">
              <button
                type="button"
                className="pulex-syntax-help-btn"
                aria-expanded={syntaxHelpOpen}
                aria-controls="pulex-regex-syntax-help"
                aria-label="Regular expression syntax help"
                onClick={() => setSyntaxHelpOpen((v) => !v)}
                title="Toggle regular expression syntax reference"
              >
                ?
              </button>
            </div>
          </div>

          {syntaxHelpOpen && (
            <div
              id="pulex-regex-syntax-help"
              className="pulex-syntax-help-disclosure"
              style={{ marginBottom: "8px", marginTop: 0 }}
            >
              <strong>Regex capture group guide:</strong>{" "}
              <code>(\d+)</code> digits, <code>(\w+)</code> word characters,{" "}
              <code>(\S+)</code> non-whitespace, <code>(.*?)</code> lazy match.
              Parentheses <code>(...)</code> define extracted output columns.
            </div>
          )}

          <div className="pulex-hig-card">
            <input
              id="pulex-regex-pattern-input"
              type="text"
              className="pulex-regex-pattern-input"
              value={regexPattern}
              onChange={(e) => onRegexPatternChange(e.target.value)}
              placeholder="e.g. (\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+\[(\w+)\]\s+(.*)"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              aria-invalid={regexValidationMessage ? true : undefined}
              aria-describedby={
                regexValidationMessage ? "pulex-regex-validation-error" : "pulex-regex-match-status"
              }
            />
            {regexValidationMessage ? (
              <div
                id="pulex-regex-validation-error"
                className="pulex-regex-status-bar is-error"
                role="alert"
              >
                {regexValidationMessage}
              </div>
            ) : (
              <div
                id="pulex-regex-match-status"
                role="status"
                aria-live="polite"
                className={`pulex-regex-status-bar${advEval.matched ? " is-matched" : ""}`}
              >
                {regexStatusSummary}
              </div>
            )}
          </div>
        </div>

        <div className="pulex-parse-regex-section pulex-hig-section">
          <div className="pulex-hig-section-header">
            <div className="pulex-hig-section-title-group">
              <span className="pulex-hig-section-title">
                Capture groups ({advRows.length})
              </span>
              {advRows.length > 0 && (
                <span className="pulex-parse-selected-badge">
                  {selectedRegexCount} selected
                </span>
              )}
            </div>
          </div>

          <div className="pulex-parse-regex-table-wrap">
            <table className="pulex-parse-regex-table">
              <thead>
                <tr>
                  <th className="pulex-parse-th-check">
                    <input
                      type="checkbox"
                      id="pulex-regex-select-all"
                      className="pulex-hig-checkbox"
                      aria-label="Select all capture groups"
                      checked={advRows.length > 0 && advRows.every((r) => r.enabled)}
                      onChange={(e) => {
                        const val = e.target.checked;
                        onAdvRowsChange((rows) => rows.map((r) => ({ ...r, enabled: val })));
                      }}
                    />
                    <label htmlFor="pulex-regex-select-all" style={{ cursor: "pointer", margin: 0 }}>
                      Select all
                    </label>
                  </th>
                  <th>
                    {selectedRegexCount} / {advRows.length} active
                  </th>
                </tr>
              </thead>
              <tbody>
                {advRows.length === 0 ? (
                  <tr className="pulex-parse-empty-row">
                    <td colSpan={3} className="pulex-parse-empty-cell">
                      Enter a valid regular expression to preview extracted capture groups.
                    </td>
                  </tr>
                ) : (
                  advRows.map((row) => (
                    <tr
                      key={row.id}
                      className={`pulex-regex-field-row${row.enabled ? "" : " is-disabled"}`}
                    >
                      <td className="pulex-regex-cell-check">
                        <input
                          type="checkbox"
                          className="pulex-hig-checkbox"
                          aria-label={`Select capture group ${row.sourceKeyOrIdx} (${row.outputColName})`}
                          checked={row.enabled}
                          onChange={(e) => {
                            const val = e.target.checked;
                            onAdvRowsChange((rows) =>
                              rows.map((r) => (r.id === row.id ? { ...r, enabled: val } : r))
                            );
                          }}
                        />
                      </td>
                      <td className="pulex-regex-cell-group">
                        <span
                          className="pulex-regex-group-pill"
                          style={{ color: "var(--pulex-group-transform-text, #7a3b00)" }}
                        >
                          ${row.sourceKeyOrIdx}
                        </span>
                      </td>
                      <td className="pulex-regex-cell-rename">
                        <input
                          type="text"
                          className="pulex-regex-rename-input"
                          aria-label={`Output column name for group ${row.sourceKeyOrIdx}`}
                          value={row.outputColName}
                          onChange={(e) => {
                            const val = e.target.value;
                            onAdvRowsChange((rows) =>
                              rows.map((r) => (r.id === row.id ? { ...r, outputColName: val } : r))
                            );
                          }}
                        />
                      </td>
                      <td className="pulex-regex-cell-sample">
                        <div className="pulex-field-sample-box" title={row.sampleVal}>
                          {row.sampleVal}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
