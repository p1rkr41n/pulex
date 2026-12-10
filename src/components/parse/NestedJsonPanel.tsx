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
    const jsonSrc = `CAST(${safeSrc} AS VARCHAR)`;
    const projections = active.map((f) => {
      const pathExpr =
        f.jsonPathExpr ||
        "$" +
          (f.pathSegments || [])
            .map((seg) => `."${String(seg).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
            .join("");
      const rawExpr = `CASE WHEN json_valid(${jsonSrc}) THEN json_extract_string(${jsonSrc}, ${escStr(pathExpr)}) ELSE NULL END`;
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
        <div className="pulex-prose-measure pulex-nested-empty-callout">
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
      <div className="pulex-parse-sql-section pulex-hig-card">
        <button
          type="button"
          className="pulex-hig-disclosure-btn"
          aria-expanded={isSqlPreviewOpen}
          aria-controls="nested-json-sql-preview"
          onClick={() => setIsSqlPreviewOpen(!isSqlPreviewOpen)}
        >
          <span className="pulex-hig-disclosure-left">
            <strong style={{ color: "var(--pulex-group-transform-text, #7a3b00)" }}>SQL</strong>
            <span>Live view preview</span>
          </span>
          <span className="pulex-hig-disclosure-right">
            <span>{activeCount} cols</span>
            <span aria-hidden="true" className={`pulex-hig-chevron${isSqlPreviewOpen ? " is-open" : ""}`}>
              ›
            </span>
          </span>
        </button>
        {isSqlPreviewOpen && (
          <div className="pulex-sql-preview-body">
            <pre id="nested-json-sql-preview" className="pulex-sql-preview-pre">
              {previewNestedSql}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
