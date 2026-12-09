import * as React from "react";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  DialogFormatType,
  DiscoveredJsonLeaf,
  DuckDbColType,
  ExtractionRow,
  SortKeyType,
  UnmatchedSampleLine,
  buildDuckDbJsonPath,
  formatStrColName,
  getMaxStrIndex,
  inferType,
  traverseJsonLeaves,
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

  return (
    <div
      id="minimalTopBar"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        paddingBottom: "10px",
        marginBottom: "10px",
        borderBottom: "1px solid var(--md-sys-color-outline-variant, #f1f5f9)",
        fontSize: "12px",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", minWidth: 0, maxWidth: "100%", color: "var(--md-sys-color-on-surface-variant, #64748b)" }}>
        <span>Extract from</span>
        <select
          id="minSourceSelect"
          value={selectedCol}
          onChange={(e) => onSelectCol(e.target.value)}
          style={{
            backgroundColor: "var(--md-sys-color-surface-container, #f1f5f9)",
            border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
            borderRadius: "4px",
            padding: "2px 8px",
            fontWeight: 600,
            color: "var(--md-sys-color-on-surface, #0f172a)",
            cursor: "pointer",
            outline: "none",
            minWidth: 0,
            maxWidth: "100%",
          }}
        >
          {columns.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <span>using</span>
        <select
          id="minFormatSelect"
          value={formatType}
          onChange={(e) => onFormatTypeChange(e.target.value as DialogFormatType)}
          style={{
            backgroundColor: "var(--md-sys-color-surface-container, #f1f5f9)",
            border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
            borderRadius: "4px",
            padding: "2px 8px",
            fontWeight: 600,
            color: "var(--md-sys-color-on-surface, #0f172a)",
            cursor: "pointer",
            outline: "none",
            minWidth: 0,
            maxWidth: "100%",
          }}
        >
          <option value="kv">Key=Value</option>
          <option value="json">JSON</option>
          <option value="nested_json">Nested JSON</option>
          <option value="space">Delimited</option>
          <option value="raw">Raw</option>
          <option value="csv">CSV</option>
          <option value="arr">Array</option>
        </select>
        {(formatType === "kv" || formatType === "space" || formatType === "raw" || formatType === "csv") && (
          <>
            <span>split by</span>
            <input
              type="text"
              id="minDelimInput"
              value={delimiter === " " ? "␣" : delimiter}
              onChange={(e) => {
                const val = e.target.value;
                onDelimiterChange(val === "␣" || val === " " ? " " : val);
              }}
              title={delimiter === " " ? "Token Delimiter: Space (␣)" : `Token Delimiter: '${delimiter}'`}
              style={{
                width: "28px",
                height: "24px",
                textAlign: "center",
                backgroundColor: "var(--md-sys-color-surface-container, #f1f5f9)",
                border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
                borderRadius: "4px",
                fontFamily: "JetBrains Mono, Consolas, monospace",
                fontWeight: "bold",
                color: "var(--md-sys-color-on-surface, #0f172a)",
                outline: "none",
              }}
            />
          </>
        )}
        {formatType === "csv" && (
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              cursor: "pointer",
              fontSize: "12px",
              marginLeft: "8px",
              userSelect: "none",
            }}
            title="First row contains column headers (e.g. EntryNumber, InUse, FileName)"
          >
            <input
              type="checkbox"
              checked={firstRowIsHeader}
              onChange={(e) => onFirstRowIsHeaderChange(e.target.checked)}
              style={{ cursor: "pointer", accentColor: "var(--pulex-group-transform, #d97706)" }}
            />
            <span>First row is header</span>
          </label>
        )}
        {formatType === "kv" && (
          <>
            <span>and</span>
            <input
              type="text"
              id="minAssignInput"
              value={kvAssign}
              onChange={(e) => onKvAssignChange(e.target.value)}
              title="Key-Value Assign Operator"
              style={{
                width: "28px",
                height: "24px",
                textAlign: "center",
                backgroundColor: "var(--md-sys-color-surface-container, #f1f5f9)",
                border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
                borderRadius: "4px",
                fontFamily: "JetBrains Mono, Consolas, monospace",
                fontWeight: "bold",
                color: "var(--md-sys-color-on-surface, #0f172a)",
                outline: "none",
              }}
            />
          </>
        )}
      </div>

      {/* Rules Popover for advanced quote / header rules */}
      <div style={{ position: "relative", marginLeft: "auto" }}>
        <button
          type="button"
          onClick={() => setIsRulesOpen(!isRulesOpen)}
          title="Advanced Extraction Rules (u): Header prefix, quote pair"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            padding: "3px 8px",
            borderRadius: "4px",
            border: "1px solid var(--md-sys-color-outline-variant, #e2e8f0)",
            backgroundColor: isRulesOpen ? "var(--md-sys-color-surface-container-high, #e2e8f0)" : "var(--md-sys-color-surface-container, #f8fafc)",
            color: "var(--md-sys-color-on-surface-variant, #475569)",
            fontSize: "11px",
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" />
            <line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" />
            <line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" />
          </svg>
          <span>Rules</span>
          <KeyBadge keys="u" group="transform" scope="local" zone="parse" />
          <span style={{ width: "5px", height: "5px", borderRadius: "50%", backgroundColor: hasHeader ? "var(--pulex-group-transform, #d97706)" : "var(--md-sys-color-outline, #94a3b8)" }} />
        </button>

        {isRulesOpen && (
          <div
            id="minimalRulesPopover"
            style={{
              position: "absolute",
              right: 0,
              top: "calc(100% + 6px)",
              width: "260px",
              maxWidth: "calc(100vw - 48px)",
              backgroundColor: "var(--md-sys-color-surface-container-high, #ffffff)",
              borderRadius: "8px",
              boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.4), 0 0 0 1px var(--md-sys-color-outline-variant, rgba(255, 255, 255, 0.1))",
              border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
              padding: "12px",
              zIndex: 50,
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              fontSize: "12px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 600, color: "var(--md-sys-color-on-surface, #0f172a)" }}>
              <span>Advanced Extraction Rules</span>
              <button
                type="button"
                onClick={() => setIsRulesOpen(false)}
                style={{ border: "none", background: "none", cursor: "pointer", color: "var(--md-sys-color-on-surface-variant, #94a3b8)", padding: "2px" }}
              >
                ✕
              </button>
            </div>
            <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", color: "var(--md-sys-color-on-surface-variant, #475569)", cursor: "pointer" }}>
              <span>Header Prefix</span>
              <input type="checkbox" checked={hasHeader} onChange={(e) => onHasHeaderChange(e.target.checked)} />
            </label>
            {hasHeader && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                <span style={{ color: "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px" }}>Separator:</span>
                <input
                  type="text"
                  value={headerSep}
                  onChange={(e) => onHeaderSepChange(e.target.value)}
                  style={{ width: "45px", textAlign: "center", padding: "2px 4px", border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)", backgroundColor: "var(--md-sys-color-surface-container, #f8fafc)", color: "var(--md-sys-color-on-surface, #0f172a)", borderRadius: "3px", fontFamily: "monospace", fontSize: "11px" }}
                />
                <span style={{ color: "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px" }}>Column:</span>
                <input
                  type="text"
                  value={headerColName}
                  onChange={(e) => onHeaderColNameChange(e.target.value)}
                  style={{ width: "85px", padding: "2px 4px", border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)", backgroundColor: "var(--md-sys-color-surface-container, #f8fafc)", color: "var(--md-sys-color-on-surface, #0f172a)", borderRadius: "3px", fontFamily: "monospace", fontSize: "11px" }}
                />
              </div>
            )}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", color: "var(--md-sys-color-on-surface-variant, #475569)" }}>
              <span>Quote Pair</span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                <input
                  type="text"
                  id="minQuoteOpen"
                  value={quoteOpen}
                  onChange={(e) => onQuoteOpenChange(e.target.value)}
                  style={{
                    width: "28px",
                    height: "22px",
                    textAlign: "center",
                    fontFamily: "JetBrains Mono, Consolas, monospace",
                    fontWeight: "bold",
                    fontSize: "11px",
                    border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
                    borderRadius: "3px",
                    backgroundColor: "var(--md-sys-color-surface-container, #f8fafc)",
                    color: "var(--md-sys-color-on-surface, #0f172a)",
                    outline: "none",
                  }}
                />
                <span style={{ color: "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px" }}>..</span>
                <input
                  type="text"
                  id="minQuoteClose"
                  value={quoteClose}
                  onChange={(e) => onQuoteCloseChange(e.target.value)}
                  style={{
                    width: "28px",
                    height: "22px",
                    textAlign: "center",
                    fontFamily: "JetBrains Mono, Consolas, monospace",
                    fontWeight: "bold",
                    fontSize: "11px",
                    border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
                    borderRadius: "3px",
                    backgroundColor: "var(--md-sys-color-surface-container, #f8fafc)",
                    color: "var(--md-sys-color-on-surface, #0f172a)",
                    outline: "none",
                  }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export interface SampleEventBoxProps {
  sampleText: string;
  sampleList: string[];
  sampleIdx: number;
  onPrevSample: () => void;
  onNextSample: () => void;
  onScanDeepSchema: () => void;
  onSampleTextChange: (text: string) => void;
}

export const SampleEventBox: React.FC<SampleEventBoxProps> = ({
  sampleText,
  sampleList,
  sampleIdx,
  onPrevSample,
  onNextSample,
  onScanDeepSchema,
  onSampleTextChange,
}) => {
  const [copiedSample, setCopiedSample] = useState<boolean>(false);

  const handleCopySample = () => {
    if (sampleText) {
      navigator.clipboard.writeText(sampleText).then(() => {
        setCopiedSample(true);
        setTimeout(() => setCopiedSample(false), 1200);
      });
    }
  };

  return (
    <div style={{ marginBottom: "8px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "6px", marginBottom: "4px" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", fontWeight: 600, color: "var(--md-sys-color-on-surface, #0f172a)", margin: 0 }}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="var(--md-sys-color-on-surface-variant, #64748b)">
            <path d="M0 2h16v2H0V2zm0 4h16v2H0V6zm0 4h10v2H0v-2zm0 4h8v2H0v-2z" />
          </svg>
          <span>Sample Event:</span>
        </label>
        <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "8px", fontSize: "11px", color: "var(--md-sys-color-on-surface-variant, #64748b)" }}>
          <span>
            Row <strong style={{ color: "var(--pulex-group-transform, #d97706)" }}>{sampleIdx + 1}</strong> of <strong>{Math.max(1, sampleList.length)}</strong>
          </span>
          <div style={{ display: "inline-flex", border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)", borderRadius: "4px", overflow: "hidden" }}>
            <button type="button" className="bp4-button bp4-minimal bp4-small pulex-sample-nav-btn" onClick={onPrevSample} disabled={sampleList.length <= 1} style={{ padding: "1px 5px", height: "20px", fontSize: "10px", color: "var(--pulex-group-transform, #d97706)", cursor: "pointer", borderRight: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)", display: "inline-flex", alignItems: "center", gap: "3px" }} title="Previous sample row (,)">
              <span>◀</span>
              <KeyBadge keys="," group="transform" scope="local" zone="parse" />
            </button>
            <button type="button" className="bp4-button bp4-minimal bp4-small pulex-sample-nav-btn" onClick={onNextSample} disabled={sampleList.length <= 1} style={{ padding: "1px 5px", height: "20px", fontSize: "10px", color: "var(--pulex-group-transform, #d97706)", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "3px" }} title="Next sample row (.)">
              <span>▶</span>
              <KeyBadge keys="." group="transform" scope="local" zone="parse" />
            </button>
          </div>
          <button type="button" className="bp4-button bp4-minimal bp4-small" onClick={handleCopySample} style={{ padding: "1px 6px", height: "20px", fontSize: "10px", color: copiedSample ? "var(--pulex-status-ok, #059669)" : "var(--md-sys-color-on-surface-variant, #64748b)", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "3px" }} title="Copy sample event to clipboard">
            <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
              <path d="M11 1H3c-1.1 0-2 .9-2 2v10h2V3h8V1zm3 4H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H6V7h8v10z" />
            </svg>
            <span>{copiedSample ? "Copied!" : "Copy"}</span>
          </button>
          <button
            type="button"
            className="bp4-button bp4-minimal bp4-small"
            onClick={onScanDeepSchema}
            style={{
              padding: "1px 6px", height: "20px", fontSize: "10px", fontWeight: 600,
              color: sampleList.length > 50 ? "var(--pulex-group-transform, #d97706)" : "var(--md-sys-color-on-surface-variant, #64748b)",
              cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "4px", borderRadius: "4px",
              border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
              backgroundColor: sampleList.length > 50 ? "var(--pulex-group-transform-soft, rgba(217, 119, 6, 0.12))" : "transparent",
            }}
            title="Scan up to 1,000 rows to discover complete nested schema and rare fields (s)"
          >
            <span>{sampleList.length > 50 ? `Scanned ${sampleList.length} rows` : "Deep Scan (1,000 rows)"}</span>
            <KeyBadge keys="s" group="transform" scope="local" zone="parse" />
          </button>
        </div>
      </div>
      <div style={{ position: "relative", display: "flex", border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)", borderRadius: "4px", overflow: "hidden", background: "var(--md-sys-color-surface-dim, #f8fafc)" }}>
        <div style={{ padding: "6px 8px", background: "var(--md-sys-color-surface-container, #f1f5f9)", borderRight: "1px solid var(--md-sys-color-outline-variant, #e2e8f0)", color: "var(--md-sys-color-on-surface-variant, #94a3b8)", fontFamily: "Consolas, monospace", fontSize: "11px", userSelect: "none" }}>
          01
        </div>
        <textarea
          rows={2}
          value={sampleText}
          onChange={(e) => onSampleTextChange(e.target.value)}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          style={{
            flex: 1, border: "none", outline: "none", padding: "6px 8px",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
            fontSize: "11px", resize: "none", backgroundColor: "var(--md-sys-color-surface-dim, #ffffff)",
            color: "var(--md-sys-color-on-surface, #0f172a)", lineHeight: 1.45,
          }}
          placeholder="Sample log line..."
        />
      </div>
    </div>
  );
};

export interface SimpleParsePanelProps {
  selectedCol: string;
  columns: string[];
  sampleText: string;
  sampleList: string[];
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
  sampleText,
  sampleList,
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

  // Universal Multi-Row Candidate Discovery Engine with strX Fallback
  useEffect(() => {
    const isResetTriggered = resetSignal !== lastResetSignalRef.current;
    if (isResetTriggered) {
      lastResetSignalRef.current = resetSignal;
      setSearchQuery("");
      setEditingRowId(null);
      setSortKey("fill");
      setSortAsc(false);
    }
    const samplesToScan = sampleList.length > 0 ? sampleList : [sampleText];
    const candidates: ExtractionRow[] = [];
    const baseStrOffset = getMaxStrIndex(columns);

    if (formatType === "json") {
      const leafCount = new Map<string, number>();
      const leafDetails = new Map<string, DiscoveredJsonLeaf>();

      samplesToScan.forEach((line) => {
        let b = line.trim();
        const firstBrace = b.indexOf("{");
        const sepIdx = headerSep ? b.indexOf(headerSep) : -1;
        if (hasHeader && sepIdx >= 0 && (firstBrace === -1 || sepIdx < firstBrace)) {
          b = b.split(headerSep).slice(1).join(headerSep).trim();
        }
        try {
          const parsed = JSON.parse(b);
          const rowLeaves = traverseJsonLeaves(parsed);
          for (const [dotPath, leaf] of rowLeaves.entries()) {
            leafCount.set(dotPath, (leafCount.get(dotPath) || 0) + 1);
            if (!leafDetails.has(dotPath)) {
              leafDetails.set(dotPath, leaf);
            }
          }
        } catch {}
      });

      for (const [dotPath, leaf] of leafDetails.entries()) {
        const count = leafCount.get(dotPath) || 1;
        candidates.push({
          id: `json_${dotPath}`,
          sourceKeyOrIdx: dotPath,
          outputColName: dotPath,
          sampleVal: leaf.sampleVal,
          colType: leaf.inferredType,
          fillRate: Math.round((count / samplesToScan.length) * 100),
          enabled: true,
          jsonPath: leaf.jsonPath,
        });
      }
    } else if (formatType === "arr" || formatType === "json_array") {
      let maxLen = 0;
      const idxSample = new Map<number, string>();
      samplesToScan.forEach((line) => {
        let b = line.trim();
        const firstBracket = b.indexOf("[");
        const sepIdx = headerSep ? b.indexOf(headerSep) : -1;
        if (hasHeader && sepIdx >= 0 && (firstBracket === -1 || sepIdx < firstBracket)) {
          b = b.split(headerSep).slice(1).join(headerSep).trim();
        }
        try {
          const parsed = JSON.parse(b);
          if (Array.isArray(parsed)) {
            if (parsed.length > maxLen) maxLen = parsed.length;
            parsed.forEach((item, idx) => {
              if (!idxSample.has(idx)) {
                idxSample.set(idx, typeof item === "object" ? JSON.stringify(item) : String(item));
              }
            });
          }
        } catch {}
      });

      for (let idx = 0; idx < Math.max(1, maxLen); idx++) {
        const val = idxSample.get(idx) || "";
        candidates.push({
          id: `arr_${idx}`,
          sourceKeyOrIdx: idx,
          outputColName: `item_${idx}`,
          sampleVal: val,
          colType: inferType(val),
          fillRate: 100,
          enabled: true,
        });
      }
    } else if (formatType === "kv" || (formatType === "raw" && kvAssign && kvAssign.trim().length > 0)) {
      const assignChar = kvAssign ? kvAssign.trim() : (formatType === "kv" ? "=" : "");
      const delimChar = delimiter !== undefined ? delimiter : " ";
      const escapedAssign = assignChar ? assignChar.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&") : "";
      const escapedDelim = delimChar === " " || !delimChar ? "\\s" : delimChar.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
      const qO = (quoteOpen || '"').replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
      const qC = (quoteClose || '"').replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");

      const keyCount = new Map<string, number>();
      const keySampleVal = new Map<string, string>();
      const unkeyedCount = new Map<number, number>();
      const unkeyedSampleVal = new Map<number, string>();
      let maxUnkeyed = 0;

      samplesToScan.forEach((line) => {
        let b = line.trim();
        if (hasHeader && headerSep && b.includes(headerSep)) {
          b = b.split(headerSep).slice(1).join(headerSep).trim();
        }

        // 1. Key-Value Extraction across row
        if (escapedAssign) {
          const kvRegex = new RegExp(
            `(?:^|[\\s${escapedDelim},;|])([a-zA-Z0-9_\\-\\.]+)\\s*${escapedAssign}\\s*(?:${qO}([^${qC}]*)${qC}|([^\\s${escapedDelim},;\\r\\n|&]+))`,
            "g"
          );
          let match: RegExpExecArray | null;
          const seenInRow = new Set<string>();
          while ((match = kvRegex.exec(b)) !== null) {
            const k = match[1];
            if (!seenInRow.has(k)) {
              seenInRow.add(k);
              keyCount.set(k, (keyCount.get(k) || 0) + 1);
              if (!keySampleVal.has(k)) {
                const val = (match[2] !== undefined ? match[2] : match[3] || "").trim();
                keySampleVal.set(k, val);
              }
            }
          }
        }

        // 2. Unkeyed / Unrecognized Token Extraction across row (strX fallback)
        const splitTokens = delimChar && delimChar.trim()
          ? b.split(delimChar).map((t) => t.trim()).filter(Boolean)
          : b.split(/\s+/).map((t) => t.trim()).filter(Boolean);

        let rowUnkeyedIdx = 0;
        splitTokens.forEach((tok) => {
          if (!assignChar || !tok.includes(assignChar)) {
            rowUnkeyedIdx++;
            unkeyedCount.set(rowUnkeyedIdx, (unkeyedCount.get(rowUnkeyedIdx) || 0) + 1);
            if (!unkeyedSampleVal.has(rowUnkeyedIdx)) {
              unkeyedSampleVal.set(rowUnkeyedIdx, tok);
            }
          }
        });
        if (rowUnkeyedIdx > maxUnkeyed) maxUnkeyed = rowUnkeyedIdx;
      });

      const discoveredKeysList: ExtractionRow[] = [];
      for (const [k, count] of keyCount.entries()) {
        const val = keySampleVal.get(k) || "";
        discoveredKeysList.push({
          id: `kv_${k}`,
          sourceKeyOrIdx: k,
          outputColName: k,
          sampleVal: val,
          colType: inferType(val),
          fillRate: Math.round((count / samplesToScan.length) * 100),
          enabled: true,
        });
      }
      discoveredKeysList.sort((a, b) => b.fillRate - a.fillRate);
      candidates.push(...discoveredKeysList);

      for (let i = 1; i <= maxUnkeyed; i++) {
        const val = unkeyedSampleVal.get(i) || "";
        const count = unkeyedCount.get(i) || 0;
        const colIdx = baseStrOffset + i;
        const colName = formatStrColName(colIdx);
        candidates.push({
          id: `unkeyed_${colName}`,
          sourceKeyOrIdx: colName,
          outputColName: colName,
          sampleVal: val,
          colType: inferType(val),
          fillRate: Math.round((count / samplesToScan.length) * 100),
          enabled: true,
          tokenIndex: i,
        });
      }

      if (candidates.length === 0) {
        const colIdx = baseStrOffset + 1;
        const colName = formatStrColName(colIdx);
        candidates.push({
          id: `str_${colName}`,
          sourceKeyOrIdx: colName,
          outputColName: colName,
          sampleVal: "sample_val",
          colType: "VARCHAR",
          fillRate: 100,
          enabled: true,
          tokenIndex: 1,
        });
      }
    } else {
      // Delimited (CSV, Space, or Raw Delimited)
      let maxParts = 0;
      const partSample = new Map<number, string>();
      const partCount = new Map<number, number>();
      const delimChar = delimiter !== undefined ? delimiter : " ";
      const isCustomDelim = delimChar && delimChar !== " " && delimChar !== "\t";

      let headerColNames: string[] = [];
      const useFirstRowHeader = formatType === "csv" && firstRowIsHeader && samplesToScan.length > 0;
      if (useFirstRowHeader) {
        let firstLine = samplesToScan[0].trim();
        if (hasHeader && headerSep && firstLine.includes(headerSep)) {
          firstLine = firstLine.split(headerSep).slice(1).join(headerSep).trim();
        }
        headerColNames = firstLine.split(",").map((p) => p.trim().replace(/^["']|["']$/g, ""));
      }

      const rowsToScanForData =
        useFirstRowHeader && samplesToScan.length > 1
          ? samplesToScan.slice(1)
          : samplesToScan;

      rowsToScanForData.forEach((line) => {
        let b = line.trim();
        if (hasHeader && headerSep && b.includes(headerSep)) {
          b = b.split(headerSep).slice(1).join(headerSep).trim();
        }

        const lineMatches = isCustomDelim ? b.includes(delimChar) : true;
        if (lineMatches) {
          let parts: string[];
          if (formatType === "csv") {
            parts = b.split(",").map((p) => p.trim());
          } else if (delimChar === " " || !delimChar) {
            parts = b.split(/\s+/).map((p) => p.trim()).filter(Boolean);
          } else {
            parts = b.split(delimChar).map((p) => p.trim());
          }
          if (parts.length > maxParts) maxParts = parts.length;
          parts.forEach((p, idx) => {
            const partIdx = idx + 1;
            partCount.set(partIdx, (partCount.get(partIdx) || 0) + 1);
            if (!partSample.has(partIdx) && p.length > 0) {
              partSample.set(partIdx, p);
            }
          });
        }
      });

      const totalCols = useFirstRowHeader
        ? Math.max(headerColNames.length, maxParts)
        : Math.max(1, maxParts);
      for (let i = 1; i <= Math.max(1, totalCols); i++) {
        const val = partSample.get(i) || "";
        const count = partCount.get(i) || 0;
        const colIdx = baseStrOffset + i;
        const fallbackColName = formatStrColName(colIdx);
        const finalColName =
          useFirstRowHeader && headerColNames[i - 1] ? headerColNames[i - 1] : fallbackColName;
        candidates.push({
          id: `delim_${finalColName}`,
          sourceKeyOrIdx: finalColName,
          outputColName: finalColName,
          sampleVal: val,
          colType: inferType(val),
          fillRate: samplesToScan.length > 0 ? Math.round((count / samplesToScan.length) * 100) : 0,
          enabled: true,
          tokenIndex: i,
        });
      }
    }

    // Preserve edited custom names & types, and user-added custom rows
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
  }, [
    sampleText,
    sampleList,
    formatType,
    hasHeader,
    headerSep,
    delimiter,
    kvAssign,
    quoteOpen,
    quoteClose,
    columns,
    firstRowIsHeader,
    onSimpleRowsChange,
    resetSignal,
  ]);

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
        const expr = `json_extract_string(${targetCol}, '${escapedPath}')`;
        if (item.colType !== "VARCHAR") {
          return `  TRY_CAST(${expr} AS ${item.colType}) AS "${item.outputColName}"`;
        }
        return `  ${expr} AS "${item.outputColName}"`;
      });
      const allColumns = (headerSelect + colClauses.join(",\n")).trim();
      return `-- Fast Native DuckDB JSON Parser\nCREATE VIEW "table_extracted" AS\n${headerWithClause}SELECT *,\n  ${allColumns || "-- No fields selected"}\n${fromSource}`;
    }

    if (formatType === "arr") {
      const colClauses = activeItems.map((item) => {
        const expr = `json_extract_string(${targetCol}, '$[${item.sourceKeyOrIdx}]')`;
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

  return (
    <div>
      {/* Column Search & Action Toolbar */}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignContent: "center", alignItems: "center", marginBottom: "8px", gap: "8px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px", flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--md-sys-color-on-surface, #475569)" }}>
            Discovered Fields ({simpleRows.length})
          </span>
          <div style={{ position: "relative", flex: 1, maxWidth: "220px" }}>
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="var(--md-sys-color-on-surface-variant, #8a9ba8)"
              style={{ position: "absolute", left: "8px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
            >
              <path d="M15.7 14.3l-4.2-4.2c.8-1.1 1.3-2.5 1.3-4.1C12.8 2.7 10.1 0 6.8 0S.8 2.7.8 6s2.7 6 6 6c1.6 0 3-.5 4.1-1.3l4.2 4.2c.2.2.5.3.7.3s.5-.1.7-.3c.4-.4.4-1 0-1.4zM2.8 6c0-2.2 1.8-4 4-4s4 1.8 4 4-1.8 4-4 4-4-1.8-4-4z" />
            </svg>
            <input
              ref={searchInputRef}
              type="text"
              id="native-field-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search discovered fields..."
              style={{
                padding: "4px 26px 4px 26px",
                fontSize: "11px",
                fontWeight: 500,
                backgroundColor: "var(--md-sys-color-surface-container, #ffffff)",
                border: "1px solid var(--md-sys-color-outline-variant, #c5d0d8)",
                borderRadius: "4px",
                color: "var(--md-sys-color-on-surface, #182026)",
                width: "100%",
                outline: "none",
              }}
            />
            {!searchQuery && (
              <span className="pulex-parse-search-key-hint">
                <KeyBadge keys="/" group="transform" scope="local" zone="parse" />
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
          <button
            type="button"
            id="btnAddColumn"
            onClick={handleAddColumn}
            title="Add custom column"
            style={{
              fontSize: "11px",
              padding: "3px 8px",
              height: "24px",
              color: "var(--md-sys-color-on-surface, #334155)",
              background: "var(--md-sys-color-surface-container, #f8fafc)",
              border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
              borderRadius: "4px",
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
              <path d="M14 7H9V2c0-.55-.45-1-1-1s-1 .45-1 1v5H2c-.55 0-1 .45-1 1s.45 1 1 1h5v5c0 .55.45 1 1 1s1-.45 1-1V9h5c.55 0 1-.45 1-1s-.45-1-1-1z" />
            </svg>
            <span>Column</span>
          </button>
          <div style={{ display: "inline-flex", border: "1px solid var(--md-sys-color-outline-variant, #c5d0d8)", borderRadius: "4px", overflow: "hidden", background: "var(--md-sys-color-surface-container, #f8fafc)" }}>
            <button
              type="button"
              className="bp4-button bp4-small bp4-minimal"
              onClick={() => onSimpleRowsChange((rows) => rows.map((r) => ({ ...r, enabled: true })))}
              title="Select All Fields"
              style={{ fontSize: "11px", padding: "3px 8px", height: "24px", display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--md-sys-color-on-surface, #182026)", borderRight: "1px solid var(--md-sys-color-outline-variant, #c5d0d8)" }}
            >
              <span>All</span>
            </button>
            <button
              type="button"
              className="bp4-button bp4-small bp4-minimal"
              onClick={() => onSimpleRowsChange((rows) => rows.map((r) => ({ ...r, enabled: false })))}
              title="Deselect All Fields"
              style={{ fontSize: "11px", padding: "3px 8px", height: "24px", display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--md-sys-color-on-surface-variant, #5c7080)" }}
            >
              <span>None</span>
            </button>
          </div>
        </div>
      </div>

      {/* Enhanced Mapping Grid with Click-to-Sort Columns */}
      <div style={{ maxHeight: "280px", overflowY: "auto", overflowX: "auto", border: "1px solid var(--md-sys-color-outline-variant, #d8e1e8)", borderRadius: "6px", background: "var(--md-sys-color-surface-container-low, #ffffff)" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
          <thead style={{ position: "sticky", top: 0, zIndex: 2, background: "var(--md-sys-color-surface-container, #ffffff)" }}>
            <tr style={{ background: "var(--md-sys-color-surface-container, #ffffff)", borderBottom: "1px solid var(--md-sys-color-outline-variant, #e2e8f0)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              <th style={{ width: "30px", padding: "6px 8px", textAlign: "center" }}>
                <input
                  type="checkbox"
                  checked={simpleRows.length > 0 && simpleRows.every((r) => r.enabled)}
                  onChange={(e) => {
                    const val = e.target.checked;
                    onSimpleRowsChange((rows) => rows.map((r) => ({ ...r, enabled: val })));
                  }}
                />
              </th>
              <th
                onClick={() => handleSort("name")}
                style={{ width: "38%", padding: "6px 8px", cursor: "pointer", color: sortKey === "name" ? "var(--pulex-group-transform, #d97706)" : "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px", fontWeight: 600 }}
                title="Discovered key or token identifier (Click to sort · Click column name below to rename)"
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <span>COLUMN</span>
                  <span style={{ fontSize: "10px" }}>{sortKey === "name" ? (sortAsc ? "▲" : "▼") : ""}</span>
                  <span style={{ display: "none" }}><span>Key</span><span>New name</span></span>
                </span>
              </th>
              <th
                onClick={() => handleSort("val")}
                style={{ width: "34%", padding: "6px 8px", cursor: "pointer", color: sortKey === "val" ? "var(--pulex-group-transform, #d97706)" : "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px", fontWeight: 600 }}
                title="Sample value extracted from current event row (Click to sort)"
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <span>SAMPLE VALUE</span>
                  <span style={{ fontSize: "10px" }}>{sortKey === "val" ? (sortAsc ? "▲" : "▼") : ""}</span>
                  <span style={{ display: "none" }}><span>Sample</span></span>
                </span>
              </th>
              <th
                onClick={() => handleSort("type")}
                style={{ width: "16%", padding: "6px 8px", cursor: "pointer", color: sortKey === "type" ? "var(--pulex-group-transform, #d97706)" : "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px", fontWeight: 600 }}
                title="Inferred DuckDB column type (Click to sort)"
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <span>TYPE</span>
                  <span style={{ fontSize: "10px" }}>{sortKey === "type" ? (sortAsc ? "▲" : "▼") : ""}</span>
                  <span style={{ display: "none" }}><span>Type</span></span>
                </span>
              </th>
              <th
                onClick={() => handleSort("fill")}
                style={{ width: "12%", padding: "6px 8px", cursor: "pointer", color: sortKey === "fill" ? "var(--pulex-group-transform, #d97706)" : "var(--md-sys-color-on-surface-variant, #64748b)", fontSize: "11px", fontWeight: 600, textAlign: "right" }}
                title="Fill rate percentage across sample log lines (Click to sort)"
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", justifyContent: "flex-end" }}>
                  <span>FILL</span>
                  <span style={{ fontSize: "10px" }}>{sortKey === "fill" ? (sortAsc ? "▲" : "▼") : ""}</span>
                  <span style={{ display: "none" }}><span>Rate</span></span>
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {displayedRows.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: "center", color: "var(--md-sys-color-on-surface-variant, #64748b)", padding: "20px 10px", fontSize: "11px" }}>
                  <span>No columns discovered. Click &quot;+ Column&quot; to add custom columns.</span>
                </td>
              </tr>
            ) : (
              displayedRows.map((row) => {
                const isRenamed = row.outputColName !== String(row.sourceKeyOrIdx);
                const isEditing = editingRowId === row.id;

                return (
                  <tr
                    key={row.id}
                    style={{
                      borderBottom: "1px solid var(--md-sys-color-outline-variant, #f1f5f9)",
                      opacity: row.enabled ? 1 : 0.45,
                    }}
                  >
                    <td style={{ padding: "6px 8px", textAlign: "center" }}>
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          onSimpleRowsChange((rows) =>
                            rows.map((r) => (r.id === row.id ? { ...r, enabled: checked } : r))
                          );
                        }}
                      />
                    </td>
                    <td style={{ padding: "6px 8px" }}>
                      {isEditing ? (
                        <input
                          type="text"
                          autoFocus
                          value={inlineEditVal}
                          onChange={(e) => setInlineEditVal(e.target.value)}
                          onBlur={() => handleFinishRename(row.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleFinishRename(row.id);
                            if (e.key === "Escape") setEditingRowId(null);
                          }}
                          style={{
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                            fontSize: "11px",
                            fontWeight: 600,
                            padding: "2px 6px",
                            border: "1px solid var(--md-sys-color-outline-variant, #cbd5e1)",
                            borderRadius: "3px",
                            outline: "none",
                            width: "160px",
                            backgroundColor: "var(--md-sys-color-surface-container-high, #ffffff)",
                            color: "var(--md-sys-color-on-surface, #0f172a)",
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleStartRename(row)}
                          title="Click to rename column inline"
                          style={{
                            background: "none",
                            border: "none",
                            padding: 0,
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                            fontSize: "11px",
                            fontWeight: 600,
                            color: "var(--md-sys-color-on-surface, #0f172a)",
                            textAlign: "left",
                          }}
                        >
                          <span style={{ color: String(row.sourceKeyOrIdx).startsWith("str") ? "var(--toad-col-auto-str, #b45309)" : "var(--md-sys-color-on-surface, #0f172a)" }}>
                            {String(row.sourceKeyOrIdx)}
                          </span>
                          {isRenamed && (
                            <>
                              <span style={{ color: "var(--md-sys-color-on-surface-variant, #94a3b8)" }}>→</span>
                              <span style={{ backgroundColor: "var(--md-sys-color-surface-container, #f1f5f9)", padding: "1px 5px", borderRadius: "3px", fontWeight: "bold", color: "var(--pulex-group-transform, #d97706)" }}>
                                {row.outputColName}
                              </span>
                            </>
                          )}
                          {row.enabled &&
                            simpleRows.filter(
                              (r) => r.enabled && r.outputColName.trim().toLowerCase() === row.outputColName.trim().toLowerCase()
                            ).length > 1 && (
                              <span
                                style={{
                                  fontSize: "9px",
                                  fontWeight: 700,
                                  color: "var(--pulex-group-transform, #d97706)",
                                  background: "var(--pulex-group-transform-soft, rgba(217, 119, 6, 0.12))",
                                  border: "1px solid var(--pulex-group-transform-border, rgba(217, 119, 6, 0.36))",
                                  borderRadius: "3px",
                                  padding: "1px 4px",
                                  marginLeft: "4px",
                                  whiteSpace: "nowrap",
                                }}
                                title="Multiple fields mapped to this column will COALESCE!"
                              >
                                🔗 COALESCE
                              </span>
                            )}
                        </button>
                      )}
                    </td>
                    <td style={{ padding: "6px 8px" }}>
                      <div
                        style={{
                          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                          fontSize: "11px",
                          color: "var(--md-sys-color-on-surface-variant, #475569)",
                          maxWidth: "210px",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={row.sampleVal}
                      >
                        {row.sampleVal || <span style={{ color: "var(--md-sys-color-on-surface-variant, #94a3b8)", fontStyle: "italic" }}>(empty)</span>}
                      </div>
                    </td>
                    <td style={{ padding: "6px 8px" }}>
                      <select
                        value={row.colType}
                        onChange={(e) => {
                          const newType = e.target.value as DuckDbColType;
                          onSimpleRowsChange((rows) =>
                            rows.map((r) => (r.id === row.id ? { ...r, colType: newType } : r))
                          );
                        }}
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "var(--md-sys-color-on-surface-variant, #64748b)",
                          fontSize: "11px",
                          fontWeight: 500,
                          cursor: "pointer",
                          outline: "none",
                          padding: "2px 0",
                        }}
                      >
                        <option value="VARCHAR">VARCHAR</option>
                        <option value="BIGINT">BIGINT</option>
                        <option value="DOUBLE">DOUBLE</option>
                        <option value="TIMESTAMP">TIMESTAMP</option>
                        <option value="BOOLEAN">BOOLEAN</option>
                      </select>
                    </td>
                    <td style={{ padding: "6px 8px", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", justifyContent: "flex-end", fontSize: "11px", fontFamily: "monospace" }}>
                        <div
                          style={{
                            width: "36px",
                            height: "4px",
                            borderRadius: "2px",
                            backgroundColor: "rgba(128, 128, 128, 0.2)",
                            overflow: "hidden",
                            display: "inline-block",
                          }}
                          title={`${row.fillRate}% fill rate`}
                        >
                          <div
                            style={{
                              width: `${row.fillRate}%`,
                              height: "100%",
                              borderRadius: "2px",
                              backgroundColor:
                                row.fillRate >= 80
                                  ? "#81c995"
                                  : row.fillRate >= 40
                                    ? "#fdd663"
                                    : "#9aa0a6",
                            }}
                          />
                        </div>
                        <span style={{ color: "var(--md-sys-color-on-surface-variant, #64748b)", minWidth: "28px", textAlign: "right" }}>{row.fillRate}%</span>
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(row.id)}
                          title="Remove column"
                          style={{
                            color: "var(--md-sys-color-on-surface-variant, #94a3b8)",
                            background: "none",
                            border: "none",
                            cursor: "pointer",
                            padding: "0 2px",
                            fontSize: "11px",
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Live DuckDB SQL Preview Accordion */}
      <div style={{ marginTop: "10px", borderTop: "1px solid var(--md-sys-color-outline-variant, #d8e1e8)", paddingTop: "8px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", color: "var(--md-sys-color-on-surface-variant, #5c7080)", fontSize: "11px" }}>
          <div
            onClick={() => setSqlExpanded(!sqlExpanded)}
            style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", userSelect: "none" }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="var(--pulex-group-transform, #d97706)">
              <path d="M8 0C3.6 0 0 .9 0 2v12c0 1.1 3.6 2 8 2s8-.9 8-2V2c0-1.1-3.6-2-8-2zm6 12c0 .4-2.2 1-6 1s-6-.6-6-1V9.7c1.6.8 3.7 1.3 6 1.3s4.4-.5 6-1.3V12zm0-4c0 .4-2.2 1-6 1s-6-.6-6-1V5.7c1.6.8 3.7 1.3 6 1.3s4.4-.5 6-1.3V8zm0-4.3c-1.6.8-3.7 1.3-6 1.3s-4.4-.5-6-1.3V2c0-.4 2.2-1 6-1s6 .6 6 1v1.7z" />
            </svg>
            <strong style={{ color: "var(--pulex-group-transform, #d97706)" }}>SQL</strong>
            <span title="DuckDB vectorized query statement preview">Preview</span>
            <span style={{ fontSize: "10px", marginLeft: "4px" }}>{sqlExpanded ? "▼" : "▶"}</span>
          </div>
          <button
            type="button"
            id="btn-copy-sql"
            className="bp4-button bp4-small bp4-minimal"
            onClick={handleCopySql}
            style={{ fontSize: "10px", padding: "2px 6px", height: "20px", display: "inline-flex", alignItems: "center", gap: "4px", color: copiedSql ? "var(--pulex-status-ok, #059669)" : "var(--md-sys-color-on-surface-variant, #5c7080)" }}
            title="Copy SQL statement to clipboard"
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor">
              <path d="M11 1H3c-1.1 0-2 .9-2 2v10h2V3h8V1zm3 4H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H6V7h8v10z" />
            </svg>
            <span>{copiedSql ? "✓ Copied!" : "Copy"}</span>
          </button>
        </div>

        {sqlExpanded && (
          <pre
            id="native-sql-box"
            style={{
              marginTop: "6px",
              padding: "8px 10px",
              background: "var(--md-sys-color-surface-dim, #f4f6f8)",
              border: "1px solid var(--md-sys-color-outline-variant, #d8e1e8)",
              borderRadius: "4px",
              fontFamily: "Consolas, monospace",
              fontSize: "11px",
              color: "var(--md-sys-color-on-surface, #0c3247)",
              whiteSpace: "pre-wrap",
              lineHeight: 1.5,
              maxHeight: "130px",
              overflowY: "auto",
            }}
          >
            {liveSqlPreview}
          </pre>
        )}
      </div>

      {/* Collapsible Real Unmatched Rows Inspector (Appears only on user inspection) */}
      {hasTested && unmatchedOpen && realUnmatchedCount > 0 && (
        <div style={{ marginTop: "8px", padding: "8px", background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.35)", borderRadius: "4px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
            <span style={{ fontWeight: 600, color: "var(--md-sys-color-error, #f28b82)", fontSize: "11px" }}>
              Sample Unmatched Rows ({realUnmatchedLines.length} of {realUnmatchedCount}):
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <button
                type="button"
                className="bp4-button bp4-small bp4-minimal"
                onClick={handleCopyUnmatched}
                style={{ fontSize: "10px", padding: "1px 6px", height: "18px", color: copiedUnmatched ? "var(--pulex-status-ok, #059669)" : "var(--md-sys-color-on-surface-variant, #5c7080)", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "3px" }}
                title="Copy unmatched sample lines to clipboard"
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M11 1H3c-1.1 0-2 .9-2 2v10h2V3h8V1zm3 4H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 12H6V7h8v10z" />
                </svg>
                <span>{copiedUnmatched ? "Copied!" : "Copy"}</span>
              </button>
              <button
                type="button"
                onClick={onCloseUnmatched}
                style={{ border: "none", background: "none", cursor: "pointer", color: "var(--md-sys-color-on-surface-variant, #94a3b8)", fontSize: "12px", padding: "0 2px" }}
              >
                ✕
              </button>
            </div>
          </div>
          <pre
            style={{
              background: "var(--md-sys-color-surface-container, #ffffff)",
              border: "1px solid var(--md-sys-color-outline-variant, #fecaca)",
              borderRadius: "3px",
              padding: "6px 8px",
              fontFamily: "Consolas, monospace",
              fontSize: "10px",
              color: "var(--md-sys-color-on-surface, #182026)",
              lineHeight: 1.4,
              margin: 0,
              maxHeight: "100px",
              overflowY: "auto",
              whiteSpace: "pre-wrap",
            }}
          >
            {realUnmatchedLines.map((u) => `Row #${u.rowIdx}: ${u.line}`).join("\n")}
          </pre>
        </div>
      )}
    </div>
  );
};
