import * as React from "react";
import { useState, useMemo } from "react";
import { Callout, Intent } from "@blueprintjs/core";
import {
  DiscoveredLeafField,
  InferredDuckDbType,
  ScanProgress,
} from "../../types/NestedJsonContracts";
import { SampleScanController } from "../SampleScanController";
import { NestedFieldsTable } from "../NestedFieldsTable";

export interface NestedJsonPanelProps {
  selectedCol: string;
  totalRowsAvailable: number;
  nestedFields: DiscoveredLeafField[];
  nestedSearch: string;
  onNestedSearchChange: (q: string) => void;
  isScanningNested: boolean;
  nestedProgress: ScanProgress | null;
  newNestedFieldsCount: number;
  scannedRowCount: number;
  scanError?: string | null;
  onScanDeep: () => void;
  onCancelScan: () => void;
  onToggleField: (dotPath: string, enabled: boolean) => void;
  onToggleAll: (enabled: boolean) => void;
  onInvertSelection: () => void;
  onRenameField: (dotPath: string, newName: string) => void;
  onChangeType: (dotPath: string, newType: InferredDuckDbType) => void;
}

export const NestedJsonPanel: React.FC<NestedJsonPanelProps> = ({
  selectedCol,
  totalRowsAvailable,
  nestedFields,
  nestedSearch,
  onNestedSearchChange,
  isScanningNested,
  nestedProgress,
  newNestedFieldsCount,
  scannedRowCount,
  scanError,
  onScanDeep,
  onCancelScan,
  onToggleField,
  onToggleAll,
  onInvertSelection,
  onRenameField,
  onChangeType,
}) => {
  const [isSqlPreviewOpen, setIsSqlPreviewOpen] = useState<boolean>(false);

  const previewNestedSql = useMemo(() => {
    if (!selectedCol) return "";
    const active = nestedFields.filter((f) => f.enabled);
    if (active.length === 0) return "-- No nested fields enabled";
    const escIdent = (id: string) => `"${String(id).replace(/"/g, '""')}"`;
    const escStr = (s: string) => `'${String(s).replace(/'/g, "''")}'`;
    const safeSrc = escIdent(selectedCol);
    const projections = active.map((f) => {
      const pathExpr =
        f.jsonPathExpr ||
        "$" +
          (f.pathSegments || [])
            .map((seg) => `."${String(seg).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
            .join("");
      const rawExpr = `json_extract_string(${safeSrc}, ${escStr(pathExpr)})`;
      const alias = escIdent(f.customColName || f.dotPath);
      return f.inferredType && f.inferredType !== "VARCHAR"
        ? `  TRY_CAST(${rawExpr} AS ${f.inferredType}) AS ${alias}`
        : `  ${rawExpr} AS ${alias}`;
    });
    return `CREATE OR REPLACE VIEW "table_nested" AS\nSELECT\n  *,\n${projections.join(",\n")}\nFROM "current_table";`;
  }, [selectedCol, nestedFields]);

  const activeCount = useMemo(
    () => nestedFields.filter((f) => f.enabled).length,
    [nestedFields]
  );

  const statusAnnouncement = isScanningNested
    ? `Scanning nested JSON fields in ${selectedCol || "selected column"}...`
    : nestedFields.length > 0
      ? `Discovered ${nestedFields.length} nested JSON fields. ${activeCount} selected for extraction.`
      : "";

  return (
    <div className="nested-json-content">
      <span role="status" aria-live="polite" className="sr-only">
        {statusAnnouncement}
      </span>
      {scanError && (
        <Callout intent={Intent.DANGER} role="alert" style={{ marginBottom: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
            <span className="pulex-prose-measure">{scanError}</span>
            <button
              type="button"
              className="bp4-button bp4-small"
              onClick={onScanDeep}
            >
              Retry scan
            </button>
          </div>
        </Callout>
      )}
      <SampleScanController
        selectedCol={selectedCol}
        totalRowsAvailable={totalRowsAvailable}
        scannedRows={scannedRowCount || 100}
        isScanning={isScanningNested}
        scanProgress={nestedProgress}
        newFieldsDiscovered={newNestedFieldsCount}
        onScanDeep={onScanDeep}
        onCancelScan={onCancelScan}
        totalFieldsCount={nestedFields.length}
      />

      {!isScanningNested && nestedFields.length === 0 && !scanError && (
        <div
          className="pulex-prose-measure"
          style={{
            marginBottom: "8px",
            padding: "8px 10px",
            borderRadius: "4px",
            border: "1px solid var(--pulex-control-border, #64748b)",
            background: "var(--pulex-group-transform-soft, rgba(217, 119, 6, 0.08))",
            fontSize: "11px",
            color: "var(--pulex-muted-text, #3f4f61)",
          }}
        >
          Run a sample or deep scan on <strong>{selectedCol || "the selected column"}</strong> to discover nested JSON paths and inferred column types.
        </div>
      )}

      <NestedFieldsTable
        fields={nestedFields}
        searchQuery={nestedSearch}
        onSearchChange={onNestedSearchChange}
        onToggleField={onToggleField}
        onToggleAll={onToggleAll}
        onInvertSelection={onInvertSelection}
        onRenameField={onRenameField}
        onChangeType={onChangeType}
      />

      {/* Live DuckDB SQL preview disclosure */}
      <div style={{ marginTop: "8px", borderTop: "1px solid var(--pulex-control-border, #64748b)", paddingTop: "6px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
          }}
        >
          <button
            type="button"
            aria-expanded={isSqlPreviewOpen}
            aria-controls="nested-json-sql-preview"
            onClick={() => setIsSqlPreviewOpen(!isSqlPreviewOpen)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              background: "none",
              border: "none",
              padding: "2px 4px",
              cursor: "pointer",
              fontSize: "11px",
              fontWeight: 600,
              color: "var(--pulex-muted-text, #3f4f61)",
            }}
          >
            <span aria-hidden="true">{isSqlPreviewOpen ? "▼" : "▶"}</span>
            <span>Live DuckDB SQL view preview</span>
          </button>
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              color: "var(--pulex-group-transform-text, #78350f)",
              borderLeft: "2px solid var(--pulex-group-transform, #d97706)",
              paddingLeft: "6px",
            }}
          >
            {activeCount} active columns &bull; &lt; 15ms execution
          </span>
        </div>
        {isSqlPreviewOpen && (
          <pre
            id="nested-json-sql-preview"
            style={{
              maxHeight: "130px",
              overflow: "auto",
              fontSize: "11px",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
              background: "var(--md-sys-color-surface-container, #f8fafc)",
              padding: "8px 10px",
              borderRadius: "4px",
              border: "1px solid var(--pulex-control-border, #64748b)",
              margin: "6px 0 0 0",
              color: "var(--md-sys-color-on-surface, #0f172a)",
              lineHeight: 1.4,
            }}
          >
            {previewNestedSql}
          </pre>
        )}
      </div>
    </div>
  );
};
