import * as React from "react";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  DialogFormatType,
  DuckDbColType,
  ExtractionRow,
  SortKeyType,
  UnmatchedSampleLine,
  buildDuckDbJsonPath,
  formatStrColName,
  getMaxStrIndex,
} from "./types";
import { KeyBadge } from "../KeyBadge";

export interface FormatConfigStripProps {
  columns: string[];
  selectedCol: string;
  onSelectCol: (col: string) => void;
  formatType: DialogFormatType;
  onFormatTypeChange: (newFmt: DialogFormatType) => void;
  delimiter: string;
  onDelimiterChange: (delim: string) => void;
  firstRowIsHeader: boolean;
  onFirstRowIsHeaderChange: (val: boolean) => void;
  kvAssign: string;
  onKvAssignChange: (assign: string) => void;
  hasHeader: boolean;
  onHasHeaderChange: (val: boolean) => void;
  headerSep: string;
  onHeaderSepChange: (sep: string) => void;
  headerColName: string;
  onHeaderColNameChange: (name: string) => void;
  quoteOpen: string;
  onQuoteOpenChange: (q: string) => void;
  quoteClose: string;
  onQuoteCloseChange: (q: string) => void;
  rulesToggleRef?: React.MutableRefObject<(() => void) | null>;
}

export const FormatConfigStrip: React.FC<FormatConfigStripProps> = ({
  columns,
  selectedCol,
  onSelectCol,
  formatType,
  onFormatTypeChange,
  delimiter,
  onDelimiterChange,
  firstRowIsHeader,
  onFirstRowIsHeaderChange,
  kvAssign,
  onKvAssignChange,
  hasHeader,
  onHasHeaderChange,
  headerSep,
  onHeaderSepChange,
  headerColName,
  onHeaderColNameChange,
  quoteOpen,
  onQuoteOpenChange,
  quoteClose,
  onQuoteCloseChange,
  rulesToggleRef,
}) => {
  const [isRulesOpen, setIsRulesOpen] = useState<boolean>(false);

  useEffect(() => {
    if (!rulesToggleRef) return;
    rulesToggleRef.current = () => setIsRulesOpen((prev) => !prev);
    return () => {
      rulesToggleRef.current = null;
    };
  }, [rulesToggleRef]);

  const rulesSummary = useMemo(() => {
    const activeParts: string[] = [];
    if (hasHeader) activeParts.push("Header");
    if (quoteOpen !== '"' || quoteClose !== '"') {
      activeParts.push(`${quoteOpen || "∅"}..${quoteClose || "∅"}`);
    }
    return activeParts.length > 0 ? activeParts.join(" · ") : "Off";
  }, [hasHeader, quoteOpen, quoteClose]);

  const hasCustomRules = hasHeader || quoteOpen !== '"' || quoteClose !== '"';

  return (
    <div id="minimalTopBar" className="pulex-hig-section pulex-format-config-strip">
      <div
        className="pulex-hig-card"
        style={{ minWidth: 0, maxWidth: "100%" }}
      >
        <div className="pulex-hig-row">
          <label htmlFor="minSourceSelect" className="pulex-hig-row-label">
            Source
          </label>
          <div className="pulex-hig-row-control">
            <select
              id="minSourceSelect"
              className="pulex-hig-select"
              value={selectedCol}
              onChange={(e) => onSelectCol(e.target.value)}
            >
              {columns.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="pulex-hig-row">
          <label htmlFor="minFormatSelect" className="pulex-hig-row-label">
            Format
          </label>
          <div className="pulex-hig-row-control">
            <select
              id="minFormatSelect"
              className="pulex-hig-select"
              value={formatType}
              onChange={(e) => onFormatTypeChange(e.target.value as DialogFormatType)}
            >
              <option value="kv">Key=Value</option>
              <option value="json">JSON</option>
              <option value="nested_json">Nested JSON</option>
              <option value="space">Delimited</option>
              <option value="raw">Raw</option>
              <option value="csv">CSV</option>
              <option value="arr">Array</option>
            </select>
          </div>
        </div>

        {(formatType === "kv" || formatType === "space" || formatType === "raw" || formatType === "csv") && (
          <div className="pulex-hig-row">
            <label htmlFor="minDelimInput" className="pulex-hig-row-label">
              {formatType === "kv" ? "Separators" : "Split by"}
            </label>
            <div className="pulex-hig-row-control">
              <div className="pulex-hig-token-group">
                {formatType === "kv" && (
                  <label htmlFor="minDelimInput" className="pulex-hig-inline-label">
                    Pair
                  </label>
                )}
                <input
                  type="text"
                  id="minDelimInput"
                  className="pulex-hig-token-input"
                  value={delimiter === " " ? "␣" : delimiter}
                  onChange={(e) => {
                    const val = e.target.value;
                    onDelimiterChange(val === "␣" || val === " " ? " " : val);
                  }}
                  title={delimiter === " " ? "Token delimiter: Space (␣)" : `Token delimiter: '${delimiter}'`}
                />
                {formatType === "kv" && (
                  <>
                    <label htmlFor="minAssignInput" className="pulex-hig-inline-label">
                      Assign
                    </label>
                    <input
                      type="text"
                      id="minAssignInput"
                      className="pulex-hig-token-input"
                      value={kvAssign}
                      onChange={(e) => onKvAssignChange(e.target.value)}
                      aria-invalid={!kvAssign.trim() ? true : undefined}
                      aria-describedby={!kvAssign.trim() ? "pulex-kv-assign-validation" : undefined}
                      title="Key-value assignment operator"
                    />
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {formatType === "csv" && (
          <label
            className="pulex-hig-row"
            style={{ cursor: "pointer", userSelect: "none" }}
            title="First row contains column headers (e.g. EntryNumber, InUse, FileName)"
          >
            <span className="pulex-hig-row-label">First row is header</span>
            <input
              type="checkbox"
              className="pulex-hig-checkbox"
              checked={firstRowIsHeader}
              onChange={(e) => onFirstRowIsHeaderChange(e.target.checked)}
            />
          </label>
        )}

        <button
          type="button"
          className="pulex-hig-disclosure-btn"
          aria-expanded={isRulesOpen}
          aria-controls="minimalRulesPopover"
          onClick={() => setIsRulesOpen(!isRulesOpen)}
          title="Advanced extraction rules (u): Header prefix, quote pair"
        >
          <span className="pulex-hig-disclosure-left">
            <span>Advanced Rules</span>
            <KeyBadge keys="u" group="transform" scope="local" zone="parse" />
          </span>
          <span className="pulex-hig-disclosure-right">
            <span className={`pulex-hig-status-dot${hasCustomRules ? " is-active" : ""}`} />
            <span
              style={
                hasCustomRules
                  ? { color: "var(--pulex-group-transform-text, #7a3b00)", fontWeight: 600 }
                  : undefined
              }
            >
              {rulesSummary}
            </span>
            <span
              aria-hidden="true"
              className={`pulex-hig-chevron${isRulesOpen ? " is-open" : ""}`}
            >
              ›
            </span>
          </span>
        </button>

        {isRulesOpen && (
          <div
            id="minimalRulesPopover"
            role="region"
            aria-label="Advanced extraction rules"
            className="pulex-hig-rules-inline"
          >
            <label
              className="pulex-hig-rules-subrow"
              style={{ cursor: "pointer", userSelect: "none" }}
            >
              <span className="pulex-hig-row-label">Header prefix</span>
              <input
                type="checkbox"
                className="pulex-hig-checkbox"
                checked={hasHeader}
                onChange={(e) => onHasHeaderChange(e.target.checked)}
              />
            </label>
            {hasHeader && (
              <div className="pulex-hig-rules-subrow">
                <div className="pulex-hig-token-group">
                  <label htmlFor="minHeaderSep" className="pulex-hig-inline-label">
                    Sep
                  </label>
                  <input
                    id="minHeaderSep"
                    type="text"
                    className="pulex-hig-text-input"
                    value={headerSep}
                    onChange={(e) => onHeaderSepChange(e.target.value)}
                    style={{ width: "44px", textAlign: "center" }}
                  />
                </div>
                <div className="pulex-hig-token-group">
                  <label htmlFor="minHeaderColName" className="pulex-hig-inline-label">
                    Column
                  </label>
                  <input
                    id="minHeaderColName"
                    type="text"
                    className="pulex-hig-text-input"
                    value={headerColName}
                    onChange={(e) => onHeaderColNameChange(e.target.value)}
                    style={{ width: "92px" }}
                  />
                </div>
              </div>
            )}
            <div className="pulex-hig-rules-subrow">
              <span className="pulex-hig-row-label">Quote pair</span>
              <div className="pulex-hig-token-group">
                <label htmlFor="minQuoteOpen" className="sr-only">Opening quote character</label>
                <input
                  type="text"
                  id="minQuoteOpen"
                  className="pulex-hig-token-input"
                  value={quoteOpen}
                  onChange={(e) => onQuoteOpenChange(e.target.value)}
                  style={{ width: "30px", height: "24px", fontSize: "11px" }}
                />
                <span className="pulex-hig-inline-label">..</span>
                <label htmlFor="minQuoteClose" className="sr-only">Closing quote character</label>
                <input
                  type="text"
                  id="minQuoteClose"
                  className="pulex-hig-token-input"
                  value={quoteClose}
                  onChange={(e) => onQuoteCloseChange(e.target.value)}
                  style={{ width: "30px", height: "24px", fontSize: "11px" }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
      {formatType === "kv" && !kvAssign.trim() && (
        <div
          id="pulex-kv-assign-validation"
          className="pulex-inline-validation"
          role="alert"
          style={{ width: "100%", paddingLeft: "4px" }}
        >
          Enter a key-value assignment character (for example, <code>=</code> or <code>:</code>) to split key-value pairs.
        </div>
      )}
    </div>
  );
};

export interface SampleEventBoxProps {
  sampleText: string;
  sampleList: string[];
  scannedRowCount?: number;
  sampleIdx: number;
  onPrevSample: () => void;
  onNextSample: () => void;
  onScanDeepSchema: () => void;
  onSampleTextChange: (text: string) => void;
}

export const SampleEventBox: React.FC<SampleEventBoxProps> = ({
  sampleText,
  sampleList,
  scannedRowCount,
  sampleIdx,
  onPrevSample,
  onNextSample,
  onScanDeepSchema,
  onSampleTextChange,
}) => {
  const [copiedSample, setCopiedSample] = useState<boolean>(false);
  const effectiveScannedCount = scannedRowCount ?? sampleList.length;

  const handleCopySample = () => {
    if (sampleText) {
      navigator.clipboard.writeText(sampleText).then(() => {
        setCopiedSample(true);
        setTimeout(() => setCopiedSample(false), 1200);
      });
    }
  };

  return (
    <div className="pulex-hig-section pulex-sample-event-box">
      <div className="pulex-hig-section-header">
        <label
          htmlFor="pulex-sample-event-textarea"
          className="pulex-hig-section-title"
        >
          Sample
        </label>
        <div className="pulex-hig-section-actions">
          <span className="pulex-sample-counter">
            Row <strong>{sampleIdx + 1}</strong> of <strong>{Math.max(1, sampleList.length)}</strong>
          </span>
          <div className="pulex-sample-stepper">
            <button
              type="button"
              className="pulex-sample-nav-btn"
              onClick={onPrevSample}
              disabled={sampleList.length <= 1}
              aria-label="Previous sample row"
              title="Previous sample row (,)"
            >
              <span aria-hidden="true">‹</span>
              <KeyBadge keys="," group="transform" scope="local" zone="parse" />
            </button>
            <button
              type="button"
              className="pulex-sample-nav-btn"
              onClick={onNextSample}
              disabled={sampleList.length <= 1}
              aria-label="Next sample row"
              title="Next sample row (.)"
            >
              <span aria-hidden="true">›</span>
              <KeyBadge keys="." group="transform" scope="local" zone="parse" />
            </button>
          </div>
          <button
            type="button"
            className={`pulex-hig-icon-btn${copiedSample ? " is-copied" : ""}`}
            onClick={handleCopySample}
            aria-label="Copy sample event"
            title="Copy sample event to clipboard"
          >
            {copiedSample ? (
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                <path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 0 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0z" />
              </svg>
            ) : (
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                <path d="M11 1H3c-1.1 0-2 .9-2 2v10h2V3h8V1zm3 4H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H6V7h8v10z" />
              </svg>
            )}
          </button>
        </div>
      </div>
      <div className="pulex-hig-card">
        <textarea
          id="pulex-sample-event-textarea"
          className="pulex-sample-textarea"
          rows={2}
          value={sampleText}
          onChange={(e) => onSampleTextChange(e.target.value)}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          placeholder="Sample log line..."
        />
        <div className="pulex-sample-card-footer">
          <button
            type="button"
            className={`pulex-hig-pill-btn${effectiveScannedCount > 50 ? " is-accent" : ""}`}
            onClick={onScanDeepSchema}
            title="Scan up to 1,000 rows (s)"
          >
            <span>Deep scan</span>
            <KeyBadge keys="s" group="transform" scope="local" zone="parse" />
          </button>
          <span className="pulex-sample-scanned-caption">
            {effectiveScannedCount > 50
              ? `Scanned ${effectiveScannedCount} rows`
              : `${effectiveScannedCount} sample row${effectiveScannedCount === 1 ? "" : "s"}`}
          </span>
        </div>
      </div>
    </div>
  );
};

export interface SimpleParsePanelProps {
  selectedCol: string;
  columns: string[];
  sampleText: string;
  sampleList: string[];
  discoveredCandidates?: ExtractionRow[];
  formatType: DialogFormatType;
  hasHeader: boolean;
  headerSep: string;
  headerColName: string;
  firstRowIsHeader: boolean;
  delimiter: string;
  kvAssign: string;
  quoteOpen: string;
  quoteClose: string;
  simpleRows: ExtractionRow[];
  onSimpleRowsChange: React.Dispatch<React.SetStateAction<ExtractionRow[]>>;
  hasTested: boolean;
  realUnmatchedCount: number;
  realUnmatchedLines: UnmatchedSampleLine[];
  unmatchedOpen: boolean;
  onCloseUnmatched: () => void;
  resetSignal?: number;
  searchFocusRef?: React.MutableRefObject<(() => boolean) | null>;
}

export const SimpleParsePanel: React.FC<SimpleParsePanelProps> = ({
  selectedCol,
  columns,
  sampleText: _sampleText,
  sampleList,
  discoveredCandidates = [],
  formatType,
  hasHeader,
  headerSep,
  headerColName,
  firstRowIsHeader,
  delimiter,
  kvAssign,
  quoteOpen,
  quoteClose,
  simpleRows,
  onSimpleRowsChange,
  hasTested,
  realUnmatchedCount,
  realUnmatchedLines,
  unmatchedOpen,
  onCloseUnmatched,
  resetSignal = 0,
  searchFocusRef,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [sortKey, setSortKey] = useState<SortKeyType>("fill");
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [inlineEditVal, setInlineEditVal] = useState<string>("");
  const [sqlExpanded, setSqlExpanded] = useState<boolean>(false);
  const [copiedSql, setCopiedSql] = useState<boolean>(false);
  const [copiedUnmatched, setCopiedUnmatched] = useState<boolean>(false);
  const [expandedSampleIds, setExpandedSampleIds] = useState<Record<string, boolean>>({});
  const lastResetSignalRef = useRef<number>(resetSignal);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!searchFocusRef) return;
    searchFocusRef.current = () => {
      const el = searchInputRef.current;
      if (el) {
        el.focus();
        el.select?.();
        return true;
      }
      return false;
    };
    return () => {
      searchFocusRef.current = null;
    };
  }, [searchFocusRef]);

  // Merge Rust-discovered field candidates while preserving user customizations
  useEffect(() => {
    const isResetTriggered = resetSignal !== lastResetSignalRef.current;
    if (isResetTriggered) {
      lastResetSignalRef.current = resetSignal;
      setSearchQuery("");
      setEditingRowId(null);
      setSortKey("fill");
      setSortAsc(false);
    }

    const candidates = Array.isArray(discoveredCandidates) ? discoveredCandidates : [];

    onSimpleRowsChange((prevRows) => {
      if (isResetTriggered) {
        return candidates;
      }
      const prevMap = new Map(prevRows.map((r) => [String(r.sourceKeyOrIdx), r]));
      const updatedCandidates = candidates.map((c) => {
        const existing = prevMap.get(String(c.sourceKeyOrIdx));
        if (existing) {
          const isStaleDefault =
            existing.outputColName.startsWith("str00") && !c.outputColName.startsWith("str00");
          return {
            ...c,
            outputColName:
              (isStaleDefault ? c.outputColName : existing.outputColName) || c.outputColName,
            colType: existing.colType || c.colType,
            enabled: existing.enabled,
          };
        }
        return c;
      });

      const candidateKeys = new Set(candidates.map((c) => String(c.sourceKeyOrIdx)));
      const customRows = prevRows.filter(
        (r) => r.id.startsWith("custom_") && !candidateKeys.has(String(r.sourceKeyOrIdx))
      );

      return [...updatedCandidates, ...customRows];
    });
  }, [discoveredCandidates, onSimpleRowsChange, resetSignal]);

  // Live DuckDB SQL Preview Statement Generation
  const liveSqlPreview = useMemo(() => {
    const targetCol = hasHeader ? "_body" : `"${selectedCol || "Message"}"`;
    const headerWithClause = hasHeader
      ? `WITH split_log AS (\n  SELECT *,\n    split_part("${selectedCol || "Message"}", '${headerSep}', 1) AS "${headerColName}",\n    substr("${selectedCol || "Message"}", length(split_part("${selectedCol || "Message"}", '${headerSep}', 1)) + ${headerSep.length + 1}) AS _body\n  FROM "source_table"\n)\n`
      : "";
    const fromSource = hasHeader ? "FROM split_log;" : 'FROM "source_table";';
    const headerSelect = hasHeader ? `  "${headerColName}",\n` : "";

    const activeItems = simpleRows.filter((r) => r.enabled && r.outputColName.trim().length > 0);

    if (activeItems.length === 0) {
      const selectCols = hasHeader ? `  "${headerColName}",\n  _body AS "payload"` : "  *";
      return `-- DuckDB Passthrough (No column extraction)\nCREATE VIEW "table_extracted" AS\n${headerWithClause}SELECT\n${selectCols}\n${fromSource}`;
    }

    if (formatType === "kv" || (formatType === "raw" && kvAssign && kvAssign.trim().length > 0)) {
      const delimDesc = delimiter === " " ? "Space" : `'${delimiter}'`;
      const colGroups = new Map<string, { mappings: ExtractionRow[]; type: string }>();
      for (const m of activeItems) {
        const outName = m.outputColName.trim();
        if (!colGroups.has(outName)) {
          colGroups.set(outName, { mappings: [], type: m.colType || "VARCHAR" });
        }
        colGroups.get(outName)!.mappings.push(m);
      }

      const colClauses: string[] = [];
      for (const [outColName, group] of colGroups.entries()) {
        const exprList: string[] = [];
        for (const m of group.mappings) {
          const keyOrIdx = String(m.sourceKeyOrIdx);
          if (m.tokenIndex !== undefined || /^str_?\d+$/i.test(keyOrIdx)) {
            const idx = m.tokenIndex !== undefined ? m.tokenIndex : Number(keyOrIdx.replace(/^str_?/i, "")) || 1;
            if (kvAssign && kvAssign.trim()) {
              exprList.push(
                `TRIM(list_extract(list_filter(str_split(${targetCol}, '${delimiter}'), x -> trim(x) NOT LIKE '%${kvAssign}%'), ${idx}))`
              );
            } else {
              exprList.push(`TRIM(split_part(${targetCol}, '${delimiter}', ${idx}))`);
            }
          } else {
            const escapedKey = keyOrIdx.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
            const escapedAssign = (kvAssign || "=").replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
            const escapedDelim = delimiter === " " ? "\\s" : delimiter.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
            const qO = (quoteOpen || '"').replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
            const qC = (quoteClose || '"').replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
            const pattern = `(?:^|[\\s${escapedDelim},;|])${escapedKey}\\s*${escapedAssign}\\s*(?:${qO}([^${qC}]*)${qC}|([^\\s${escapedDelim},;\\r\\n|]+))`;
            const sqlPattern = pattern.replace(/'/g, "''");
            exprList.push(
              `COALESCE(NULLIF(regexp_extract(${targetCol}, '${sqlPattern}', 1), ''), regexp_extract(${targetCol}, '${sqlPattern}', 2))`
            );
          }
        }

        let combinedExpr =
          exprList.length === 1
            ? exprList[0]
            : `COALESCE(${exprList.map((e) => `NULLIF(${e}, '')`).join(", ")})`;
        if (group.type && group.type !== "VARCHAR") {
          combinedExpr = `TRY_CAST(${combinedExpr} AS ${group.type})`;
        }
        colClauses.push(`  ${combinedExpr} AS "${outColName}"`);
      }

      const allExtractedNullCond = Array.from(colGroups.keys())
        .map((c) => `"${c}" IS NULL`)
        .join(" AND ");
      const unmatchedCol = `unmatched_${selectedCol || "source"}`;
      colClauses.push(
        `  CASE WHEN (${allExtractedNullCond}) THEN ${targetCol} ELSE NULL END AS "${unmatchedCol}"  -- Auto-pruned if 100% clean`
      );

      const allColumns = (headerSelect + colClauses.join(",\n")).trim();
      return `-- Fast DuckDB Universal Parser (Delimiter: ${delimDesc}, Equal: '${kvAssign}')\nCREATE VIEW "table_extracted" AS\n${headerWithClause}SELECT *,\n  ${allColumns || "-- No fields selected"}\n${fromSource}`;
    }

    if (formatType === "json") {
      const jsonSrc = `CAST(${targetCol} AS VARCHAR)`;
      const colClauses = activeItems.map((item) => {
        let jsonPath = item.jsonPath;
        if (!jsonPath) {
          const rawKey = String(item.sourceKeyOrIdx);
          if (rawKey.startsWith("$")) {
            jsonPath = rawKey;
          } else {
            const segs = rawKey.split(".");
            jsonPath = buildDuckDbJsonPath(segs);
          }
        }
        const escapedPath = jsonPath.replace(/'/g, "''");
        const expr = `CASE WHEN json_valid(${jsonSrc}) THEN json_extract_string(${jsonSrc}, '${escapedPath}') ELSE NULL END`;
        if (item.colType !== "VARCHAR") {
          return `  TRY_CAST(${expr} AS ${item.colType}) AS "${item.outputColName}"`;
        }
        return `  ${expr} AS "${item.outputColName}"`;
      });
      const allColumns = (headerSelect + colClauses.join(",\n")).trim();
      return `-- Fast Native DuckDB JSON Parser\nCREATE VIEW "table_extracted" AS\n${headerWithClause}SELECT *,\n  ${allColumns || "-- No fields selected"}\n${fromSource}`;
    }

    if (formatType === "arr") {
      const jsonSrc = `CAST(${targetCol} AS VARCHAR)`;
      const colClauses = activeItems.map((item) => {
        const expr = `CASE WHEN json_valid(${jsonSrc}) THEN json_extract_string(${jsonSrc}, '$[${item.sourceKeyOrIdx}]') ELSE NULL END`;
        if (item.colType !== "VARCHAR") {
          return `  TRY_CAST(${expr} AS ${item.colType}) AS "${item.outputColName}"`;
        }
        return `  ${expr} AS "${item.outputColName}"`;
      });
      const allColumns = (headerSelect + colClauses.join(",\n")).trim();
      return `CREATE VIEW "table_extracted" AS\n${headerWithClause}SELECT *,\n  ${allColumns || "-- No fields selected"}\n${fromSource}`;
    }

    // Delimited or CSV
    const colClauses = activeItems.map((item) => {
      const idx =
        item.tokenIndex !== undefined
          ? item.tokenIndex
          : Number(String(item.sourceKeyOrIdx).replace(/^str_?/i, "")) || 1;
      let expr: string;
      if (formatType === "csv") {
        const regexDelim = (delimiter || ",").replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
        const repCount = idx - 1;
        const pattern = `^(?:(?:"[^"]*"|[^${regexDelim}]*)${regexDelim}){${repCount}}(?:"([^"]*)"|([^${regexDelim}]*))`;
        const sqlPattern = pattern.replace(/'/g, "''");
        expr = `CASE WHEN contains(${targetCol}, ',') THEN TRIM(COALESCE(NULLIF(regexp_extract(${targetCol}, '${sqlPattern}', 1), ''), regexp_extract(${targetCol}, '${sqlPattern}', 2))) ELSE NULL END`;
      } else if (delimiter === " " || !delimiter) {
        expr = `CASE WHEN contains(${targetCol}, ' ') THEN TRIM(split_part(regexp_replace(${targetCol}, '\\s+', ' ', 'g'), ' ', ${idx})) ELSE NULL END`;
      } else {
        const sqlDelim = delimiter.replace(/'/g, "''");
        expr = `CASE WHEN contains(${targetCol}, '${sqlDelim}') THEN TRIM(split_part(${targetCol}, '${sqlDelim}', ${idx})) ELSE NULL END`;
      }
      if (item.colType !== "VARCHAR") {
        return `  TRY_CAST(${expr} AS ${item.colType}) AS "${item.outputColName}"`;
      }
      return `  ${expr} AS "${item.outputColName}"`;
    });

    const allExtractedNullCond = activeItems
      .map((item) => `"${item.outputColName.trim()}" IS NULL`)
      .join(" AND ");
    const unmatchedCol = `unmatched_${selectedCol || "source"}`;
    colClauses.push(
      `  CASE WHEN (${allExtractedNullCond}) THEN ${targetCol} ELSE NULL END AS "${unmatchedCol}"  -- Auto-pruned if 100% clean`
    );

    const allColumns = (headerSelect + colClauses.join(",\n")).trim();
    let whereFilter = "";
    if (formatType === "csv" && firstRowIsHeader && sampleList && sampleList.length > 0) {
      const headerPreview = sampleList[0].slice(0, 40).replace(/'/g, "''");
      whereFilter = `\nWHERE "${selectedCol}" NOT LIKE '${headerPreview}%'`;
    }
    return `CREATE VIEW "table_extracted" AS\n${headerWithClause}SELECT *,\n  ${allColumns || "-- No fields selected"}\n${fromSource}${whereFilter}`;
  }, [
    selectedCol,
    formatType,
    hasHeader,
    headerSep,
    headerColName,
    simpleRows,
    delimiter,
    kvAssign,
    quoteOpen,
    quoteClose,
    firstRowIsHeader,
    sampleList,
  ]);

  // Filtered & Sorted Rows
  const displayedRows = useMemo(() => {
    let rows = simpleRows;
    if (searchQuery.trim()) {
      const term = searchQuery.toLowerCase().trim();
      rows = rows.filter(
        (r) =>
          String(r.sourceKeyOrIdx).toLowerCase().includes(term) ||
          r.outputColName.toLowerCase().includes(term) ||
          r.sampleVal.toLowerCase().includes(term) ||
          r.colType.toLowerCase().includes(term)
      );
    }
    if (sortKey) {
      rows = [...rows].sort((a, b) => {
        let valA: any = "";
        let valB: any = "";
        if (sortKey === "name") {
          valA = String(a.sourceKeyOrIdx).toLowerCase();
          valB = String(b.sourceKeyOrIdx).toLowerCase();
        } else if (sortKey === "type") {
          valA = a.colType;
          valB = b.colType;
        } else if (sortKey === "fill") {
          valA = a.fillRate;
          valB = b.fillRate;
          return sortAsc ? valA - valB : valB - valA;
        } else if (sortKey === "val") {
          valA = a.sampleVal.toLowerCase();
          valB = b.sampleVal.toLowerCase();
        } else if (sortKey === "col") {
          valA = a.outputColName.toLowerCase();
          valB = b.outputColName.toLowerCase();
        }
        if (valA < valB) return sortAsc ? -1 : 1;
        if (valA > valB) return sortAsc ? 1 : -1;
        return 0;
      });
    }
    return rows;
  }, [simpleRows, searchQuery, sortKey, sortAsc]);

  const handleSort = (key: "name" | "type" | "fill" | "val" | "col") => {
    if (sortKey === key) {
      setSortAsc(!sortAsc);
    } else {
      setSortKey(key);
      setSortAsc(key === "fill" ? false : true);
    }
  };

  const handleStartRename = (row: ExtractionRow) => {
    setEditingRowId(row.id);
    setInlineEditVal(row.outputColName);
  };

  const handleFinishRename = (rowId: string) => {
    if (inlineEditVal.trim()) {
      onSimpleRowsChange((rows) =>
        rows.map((r) => (r.id === rowId ? { ...r, outputColName: inlineEditVal.trim() } : r))
      );
    }
    setEditingRowId(null);
  };

  const handleAddColumn = () => {
    const nextColIdx = getMaxStrIndex(columns, simpleRows) + 1;
    let maxToken = 0;
    simpleRows.forEach((r) => {
      if (r.tokenIndex !== undefined && r.tokenIndex > maxToken) {
        maxToken = r.tokenIndex;
      }
    });
    const nextTokenIdx = maxToken > 0 ? maxToken + 1 : simpleRows.length + 1;
    const colName = formatStrColName(nextColIdx);
    onSimpleRowsChange([
      ...simpleRows,
      {
        id: `custom_${colName}`,
        sourceKeyOrIdx: colName,
        outputColName: colName,
        sampleVal: "",
        colType: "VARCHAR",
        fillRate: 100,
        enabled: true,
        tokenIndex: nextTokenIdx,
      },
    ]);
  };

  const handleDeleteRow = (id: string) => {
    onSimpleRowsChange((rows) => rows.filter((r) => r.id !== id));
  };

  const handleCopySql = () => {
    if (liveSqlPreview) {
      navigator.clipboard.writeText(liveSqlPreview).then(() => {
        setCopiedSql(true);
        setTimeout(() => setCopiedSql(false), 1200);
      });
    }
  };

  const handleCopyUnmatched = () => {
    if (realUnmatchedLines.length === 0) return;
    const text = realUnmatchedLines.map((u) => `Row #${u.rowIdx}: ${u.line}`).join("\n");
    navigator.clipboard.writeText(text).then(() => {
      setCopiedUnmatched(true);
      setTimeout(() => setCopiedUnmatched(false), 1200);
    });
  };

  const getAriaSort = (key: "name" | "type" | "fill" | "val"): "ascending" | "descending" | "none" => {
    if (sortKey !== key) return "none";
    return sortAsc ? "ascending" : "descending";
  };

  const selectedCount = simpleRows.filter((r) => r.enabled).length;

  const statusAnnouncement = searchQuery.trim()
    ? `Showing ${displayedRows.length} of ${simpleRows.length} discovered fields matching "${searchQuery.trim()}".`
    : `${simpleRows.length} discovered fields, ${selectedCount} selected.`;

  return (
    <div className="pulex-parse-simple-panel">
      <span role="status" aria-live="polite" className="sr-only">
        {statusAnnouncement}
      </span>
      <div className="pulex-hig-section">
        <div className="pulex-hig-section-header">
          <div className="pulex-hig-section-title-group">
            <span className="pulex-hig-section-title">
              Discovered fields ({simpleRows.length})
            </span>
            {simpleRows.length > 0 && (
              <span className="pulex-parse-selected-badge">
                {selectedCount} selected
              </span>
            )}
          </div>
          <div className="pulex-hig-section-actions">
            <button
              type="button"
              id="btnAddColumn"
              className="pulex-hig-pill-btn"
              onClick={handleAddColumn}
              title="Add custom column"
            >
              <svg aria-hidden="true" width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                <path d="M14 7H9V2c0-.55-.45-1-1-1s-1 .45-1 1v5H2c-.55 0-1 .45-1 1s.45 1 1 1h5v5c0 .55.45 1 1 1s1-.45 1-1V9h5c.55 0 1-.45 1-1s-.45-1-1-1z" />
              </svg>
              <span>Column</span>
            </button>
          </div>
        </div>

        {formatType !== "raw" && simpleRows.length > 0 && simpleRows.every((r) => !r.enabled) && (
          <div className="pulex-inline-validation" role="alert" style={{ marginBottom: "6px", paddingLeft: "4px" }}>
            All discovered fields are deselected. Select at least one field to enable Apply.
          </div>
        )}

        <div className="pulex-parse-fields-viewport">
          <div className="pulex-parse-card-search">
            <label htmlFor="native-field-search" className="sr-only">
              Search discovered fields
            </label>
            <svg
              aria-hidden="true"
              className="pulex-parse-card-search-icon"
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="currentColor"
            >
              <path d="M15.7 14.3l-4.2-4.2c.8-1.1 1.3-2.5 1.3-4.1C12.8 2.7 10.1 0 6.8 0S.8 2.7.8 6s2.7 6 6 6c1.6 0 3-.5 4.1-1.3l4.2 4.2c.2.2.5.3.7.3s.5-.1.7-.3c.4-.4.4-1 0-1.4zM2.8 6c0-2.2 1.8-4 4-4s4 1.8 4 4-1.8 4-4 4-4-1.8-4-4z" />
            </svg>
            <input
              ref={searchInputRef}
              type="text"
              id="native-field-search"
              className="pulex-parse-card-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search discovered fields..."
            />
            {searchQuery ? (
              <button
                type="button"
                className="pulex-parse-search-clear-btn"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                title="Clear search"
              >
                ✕
              </button>
            ) : (
              <span className="pulex-parse-search-key-hint" style={{ right: "16px" }}>
                <KeyBadge keys="/" group="transform" scope="local" zone="parse" />
              </span>
            )}
          </div>

          <table className="pulex-parse-fields-table">
            <thead className="pulex-parse-fields-thead">
              <tr className="pulex-parse-sort-bar">
                <th className="pulex-parse-th-check">
                  <input
                    type="checkbox"
                    id="pulex-select-all-fields"
                    className="pulex-hig-checkbox"
                    aria-label="Select all discovered fields"
                    checked={simpleRows.length > 0 && simpleRows.every((r) => r.enabled)}
                    onChange={(e) => {
                      const val = e.target.checked;
                      onSimpleRowsChange((rows) => rows.map((r) => ({ ...r, enabled: val })));
                    }}
                  />
                  <label htmlFor="pulex-select-all-fields" style={{ cursor: "pointer", margin: 0 }}>
                    Select all
                  </label>
                </th>
                <th
                  className="pulex-parse-th-sort"
                  aria-sort={getAriaSort((sortKey === "col" ? "name" : sortKey) as "name" | "type" | "fill" | "val")}
                >
                  <label htmlFor="pulex-fields-sort-select" className="pulex-hig-inline-label">
                    Sort
                  </label>
                  <select
                    id="pulex-fields-sort-select"
                    className="pulex-parse-sort-select"
                    aria-label="Sort discovered fields by"
                    value={sortKey === "col" ? "name" : sortKey}
                    onChange={(e) => handleSort(e.target.value as "name" | "type" | "fill" | "val")}
                  >
                    <option value="fill">Fill</option>
                    <option value="name">Name</option>
                    <option value="val">Sample</option>
                    <option value="type">Type</option>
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
            <tbody className="pulex-parse-fields-tbody">
              {displayedRows.length === 0 ? (
                <tr className="pulex-parse-empty-row">
                  <td colSpan={5} className="pulex-parse-empty-cell">
                    {searchQuery.trim() && simpleRows.length > 0 ? (
                      <span>
                        No discovered fields match &quot;{searchQuery.trim()}&quot;.{" "}
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", color: "var(--hig-blue-text, #004494)", fontWeight: 600 }}
                        >
                          Clear search
                        </button>
                      </span>
                    ) : (
                      <span>No columns discovered yet. Edit the sample event or click &quot;+ Column&quot; to add custom columns.</span>
                    )}
                  </td>
                </tr>
              ) : (
                displayedRows.map((row) => {
                  const isRenamed = row.outputColName !== String(row.sourceKeyOrIdx);
                  const isEditing = editingRowId === row.id;
                  const isLongSample =
                    Boolean(row.sampleVal) &&
                    (row.sampleVal.length > 140 || row.sampleVal.includes("\n"));
                  const isSampleExpanded = Boolean(expandedSampleIds[row.id]);
                  const coalesceCount = row.enabled
                    ? simpleRows.filter(
                        (r) =>
                          r.enabled &&
                          r.outputColName.trim().toLowerCase() === row.outputColName.trim().toLowerCase()
                      ).length
                    : 0;
                  const fillDotClass =
                    row.fillRate >= 80 ? "is-ok" : row.fillRate >= 40 ? "is-warn" : "is-muted";

                  return (
                    <tr
                      key={row.id}
                      className={`pulex-parse-field-row${row.enabled ? "" : " is-disabled"}`}
                    >
                      <td className="pulex-field-cell-check">
                        <input
                          type="checkbox"
                          className="pulex-hig-checkbox"
                          aria-label={`Select field ${row.outputColName || row.sourceKeyOrIdx}`}
                          checked={row.enabled}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            onSimpleRowsChange((rows) =>
                              rows.map((r) => (r.id === row.id ? { ...r, enabled: checked } : r))
                            );
                          }}
                        />
                      </td>
                      <td className="pulex-field-cell-name">
                        {isEditing ? (
                          <input
                            type="text"
                            autoFocus
                            aria-label={`Rename column ${row.sourceKeyOrIdx}`}
                            value={inlineEditVal}
                            onChange={(e) => setInlineEditVal(e.target.value)}
                            onBlur={() => handleFinishRename(row.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleFinishRename(row.id);
                              if (e.key === "Escape") setEditingRowId(null);
                            }}
                            style={{
                              fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                              fontSize: "12px",
                              fontWeight: 600,
                              padding: "2px 6px",
                              border: "1px solid var(--md-sys-color-outline-variant, #d1d1d6)",
                              borderRadius: "5px",
                              width: "100%",
                              boxSizing: "border-box",
                              backgroundColor: "var(--hig-bg-elevated, #ffffff)",
                              color: "var(--hig-label, #1c1c1e)",
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="pulex-field-name-btn"
                            onClick={() => handleStartRename(row)}
                            title="Click to rename column inline"
                          >
                            <span style={{ color: String(row.sourceKeyOrIdx).startsWith("str") ? "var(--pulex-group-transform-text, #7a3b00)" : "inherit" }}>
                              {String(row.sourceKeyOrIdx)}
                            </span>
                            {isRenamed && (
                              <>
                                <span style={{ color: "var(--hig-label-secondary, #3c3c43)" }}>→</span>
                                <span className="pulex-field-rename-badge">
                                  {row.outputColName}
                                </span>
                              </>
                            )}
                            {coalesceCount > 1 && (
                              <span
                                className="pulex-field-coalesce-badge"
                                title="Multiple fields mapped to this column will coalesce"
                              >
                                COALESCE
                              </span>
                            )}
                            <svg
                              aria-hidden="true"
                              className="pulex-field-rename-icon"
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
                      <td className="pulex-field-cell-meta">
                        <select
                          className="pulex-field-type-select"
                          aria-label={`Column type for ${row.outputColName || row.sourceKeyOrIdx}`}
                          value={row.colType}
                          onChange={(e) => {
                            const newType = e.target.value as DuckDbColType;
                            onSimpleRowsChange((rows) =>
                              rows.map((r) => (r.id === row.id ? { ...r, colType: newType } : r))
                            );
                          }}
                        >
                          <option value="VARCHAR">VARCHAR</option>
                          <option value="BIGINT">BIGINT</option>
                          <option value="DOUBLE">DOUBLE</option>
                          <option value="TIMESTAMP">TIMESTAMP</option>
                          <option value="BOOLEAN">BOOLEAN</option>
                        </select>
                        <span className="pulex-field-fill-pill" title={`${row.fillRate}% fill rate`}>
                          <span className={`pulex-hig-status-dot ${fillDotClass}`} aria-hidden="true" />
                          <span>{row.fillRate}%</span>
                        </span>
                      </td>
                      <td className="pulex-field-cell-remove">
                        <button
                          type="button"
                          className="pulex-field-remove-btn"
                          onClick={() => handleDeleteRow(row.id)}
                          aria-label={`Remove field ${row.outputColName || row.sourceKeyOrIdx}`}
                          title="Remove column"
                        >
                          ✕
                        </button>
                      </td>
                      <td className="pulex-field-cell-sample">
                        <div
                          className={`pulex-field-sample-box${isLongSample && !isSampleExpanded ? " is-clamped" : ""}`}
                          title={row.sampleVal}
                        >
                          {row.sampleVal || (
                            <span style={{ color: "var(--hig-gray, #6e6e73)", fontStyle: "italic" }}>
                              (empty)
                            </span>
                          )}
                        </div>
                        {isLongSample && (
                          <button
                            type="button"
                            className="pulex-field-sample-toggle"
                            aria-expanded={isSampleExpanded}
                            onClick={() =>
                              setExpandedSampleIds((prev) => ({
                                ...prev,
                                [row.id]: !prev[row.id],
                              }))
                            }
                          >
                            {isSampleExpanded ? "Show less" : "Show more"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live DuckDB SQL Preview Disclosure Card */}
      <div className="pulex-parse-sql-section pulex-hig-card">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingRight: sqlExpanded ? "8px" : "0" }}>
          <button
            type="button"
            className="pulex-hig-disclosure-btn"
            aria-expanded={sqlExpanded}
            aria-controls="native-sql-box"
            onClick={() => setSqlExpanded(!sqlExpanded)}
          >
            <span className="pulex-hig-disclosure-left">
              <strong style={{ color: "var(--pulex-group-transform-text, #7a3b00)" }}>SQL</strong>
              <span title="DuckDB vectorized query statement preview">Preview</span>
            </span>
            <span className="pulex-hig-disclosure-right">
              <span aria-hidden="true" className={`pulex-hig-chevron${sqlExpanded ? " is-open" : ""}`}>
                ›
              </span>
            </span>
          </button>
          {sqlExpanded && (
            <button
              type="button"
              id="btn-copy-sql"
              className={`pulex-hig-pill-btn${copiedSql ? " is-accent" : ""}`}
              onClick={handleCopySql}
              aria-label="Copy SQL statement"
              title="Copy SQL statement to clipboard"
              style={{ flexShrink: 0 }}
            >
              <svg aria-hidden="true" width="11" height="11" viewBox="0 0 16 16" fill="currentColor">
                <path d="M11 1H3c-1.1 0-2 .9-2 2v10h2V3h8V1zm3 4H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H6V7h8v10z" />
              </svg>
              <span>{copiedSql ? "Copied" : "Copy"}</span>
            </button>
          )}
        </div>

        {sqlExpanded && (
          <div className="pulex-sql-preview-body">
            <pre id="native-sql-box" className="pulex-sql-preview-pre">
              {liveSqlPreview}
            </pre>
          </div>
        )}
      </div>

      {/* Collapsible Real Unmatched Rows Inspector (Appears only on user inspection) */}
      {hasTested && unmatchedOpen && realUnmatchedCount > 0 && (
        <div
          role="region"
          aria-label="Unmatched sample rows"
          className="pulex-unmatched-card"
        >
          <div className="pulex-unmatched-header">
            <span className="pulex-unmatched-title">
              Sample unmatched rows ({realUnmatchedLines.length} of {realUnmatchedCount})
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
              <button
                type="button"
                className={`pulex-hig-icon-btn${copiedUnmatched ? " is-copied" : ""}`}
                onClick={handleCopyUnmatched}
                aria-label="Copy unmatched sample lines"
                title="Copy unmatched sample lines to clipboard"
              >
                <svg aria-hidden="true" width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M11 1H3c-1.1 0-2 .9-2 2v10h2V3h8V1zm3 4H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H6V7h8v10z" />
                </svg>
                <span>{copiedUnmatched ? "Copied" : "Copy"}</span>
              </button>
              <button
                type="button"
                className="pulex-hig-icon-btn"
                aria-label="Close unmatched rows inspector"
                onClick={onCloseUnmatched}
              >
                ✕
              </button>
            </div>
          </div>
          <pre className="pulex-unmatched-pre">
            {realUnmatchedLines.map((u) => `Row #${u.rowIdx}: ${u.line}`).join("\n")}
          </pre>
        </div>
      )}
    </div>
  );
};
