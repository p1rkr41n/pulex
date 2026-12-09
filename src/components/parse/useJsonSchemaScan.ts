import { useState, useEffect, useCallback, useRef } from "react";
import { getHostBridge } from "host-bridge";
import { ViewState } from "../../ViewState";
import {
  DiscoveredLeafField,
  InferredDuckDbType,
  ScanProgress,
  ScanResult,
} from "../../types/NestedJsonContracts";
import { DialogMode, DialogFormatType } from "./types";

export interface UseJsonSchemaScanOptions {
  isOpen: boolean;
  mode: DialogMode;
  formatType: DialogFormatType;
  selectedCol: string;
  viewState: ViewState | null | undefined;
}

export interface UseJsonSchemaScanResult {
  nestedFields: DiscoveredLeafField[];
  nestedSearch: string;
  setNestedSearch: (q: string) => void;
  isScanningNested: boolean;
  nestedProgress: ScanProgress | null;
  newNestedFieldsCount: number;
  scannedRowCount: number;
  scanError: string | null;
  triggerNestedScan: (limit?: number) => Promise<void>;
  cancelNestedScan: () => void;
  handleToggleNestedField: (dotPath: string, enabled: boolean) => void;
  handleToggleAllNested: (enabled: boolean) => void;
  handleInvertNestedSelection: () => void;
  handleRenameNestedField: (dotPath: string, newName: string) => void;
  handleChangeNestedType: (dotPath: string, newType: InferredDuckDbType) => void;
}

export function useJsonSchemaScan({
  isOpen,
  mode,
  formatType,
  selectedCol,
  viewState,
}: UseJsonSchemaScanOptions): UseJsonSchemaScanResult {
  const [nestedFields, setNestedFields] = useState<DiscoveredLeafField[]>([]);
  const [nestedSearch, setNestedSearch] = useState<string>("");
  const [isScanningNested, setIsScanningNested] = useState<boolean>(false);
  const [nestedProgress, setNestedProgress] = useState<ScanProgress | null>(null);
  const [newNestedFieldsCount, setNewNestedFieldsCount] = useState<number>(0);
  const [scannedRowCount, setScannedRowCount] = useState<number>(0);
  const [scanError, setScanError] = useState<string | null>(null);

  const scanSeqRef = useRef<number>(0);
  const nestedFieldsRef = useRef<DiscoveredLeafField[]>(nestedFields);
  nestedFieldsRef.current = nestedFields;

  const baseRep = (viewState?.baseQuery as any)?._rep;
  const tableKey =
    (baseRep && baseRep.operator === "table" && typeof baseRep.tableName === "string"
      ? baseRep.tableName
      : "") ||
    (viewState?.dsPath ? JSON.stringify(viewState.dsPath) : "");

  // Reset discovered nested fields & invalidate any in-flight scan when column or table changes
  useEffect(() => {
    scanSeqRef.current += 1;
    nestedFieldsRef.current = [];
    setNestedFields([]);
    setIsScanningNested(false);
    setNestedProgress(null);
    setNewNestedFieldsCount(0);
    setScannedRowCount(0);
    setScanError(null);
  }, [selectedCol, tableKey]);

  const triggerNestedScan = useCallback(
    async (limit: number = 100) => {
      if (!selectedCol) return;
      const mySeq = ++scanSeqRef.current;
      setIsScanningNested(true);
      setScanError(null);
      setNestedProgress({
        scanned: 0,
        total: limit,
        discoveredCount: nestedFieldsRef.current.length,
        percent: 15,
      });

      try {
        let currentTableName = "";
        const curBaseRep = (viewState?.baseQuery as any)?._rep;
        if (curBaseRep && curBaseRep.operator === "table" && typeof curBaseRep.tableName === "string") {
          currentTableName = curBaseRep.tableName;
        } else if (viewState?.dsPath && viewState?.dbc) {
          currentTableName = await viewState.dbc.getTableName(viewState.dsPath);
        }

        if (!currentTableName) {
          throw new Error("Cannot determine current table name for JSON schema scan");
        }

        const priorFields = nestedFieldsRef.current;
        const res = await getHostBridge().invoke<ScanResult>("pulex:scan_json_schema", {
          tableName: currentTableName,
          columnName: selectedCol,
          sampleLimit: limit,
          flattenArrays: false,
          maxDepth: 50,
          existingFields: priorFields,
        });

        if (scanSeqRef.current === mySeq) {
          const fields = Array.isArray(res?.fields) ? res.fields : [];
          setNestedFields(fields);
          setScannedRowCount(res?.totalScanned ?? 0);
          if (limit > 100) {
            setNewNestedFieldsCount(res?.newFieldsCount ?? 0);
          }
        }
      } catch (err: any) {
        console.error("Error during nested scan:", err);
        if (scanSeqRef.current === mySeq) {
          setScanError(err?.message || "Failed to scan nested JSON schema");
        }
      } finally {
        if (scanSeqRef.current === mySeq) {
          setIsScanningNested(false);
          setNestedProgress(null);
        }
      }
    },
    [selectedCol, viewState]
  );

  const cancelNestedScan = useCallback(() => {
    scanSeqRef.current += 1;
    setIsScanningNested(false);
    setNestedProgress(null);
  }, []);

  // Auto-trigger preview scan on opening or column change in nested_json mode
  useEffect(() => {
    if (isOpen && (mode === "nested_json" || formatType === "nested_json") && selectedCol) {
      if (nestedFields.length === 0) {
        triggerNestedScan(100);
      }
    }
  }, [isOpen, mode, formatType, selectedCol, triggerNestedScan, nestedFields.length]);

  const handleToggleNestedField = useCallback((dotPath: string, enabled: boolean) => {
    setNestedFields((prev) =>
      prev.map((f) => (f.dotPath === dotPath ? { ...f, enabled } : f))
    );
  }, []);

  const handleToggleAllNested = useCallback((enabled: boolean) => {
    setNestedFields((prev) => prev.map((f) => ({ ...f, enabled })));
  }, []);

  const handleInvertNestedSelection = useCallback(() => {
    setNestedFields((prev) => prev.map((f) => ({ ...f, enabled: !f.enabled })));
  }, []);

  const handleRenameNestedField = useCallback((dotPath: string, newName: string) => {
    setNestedFields((prev) =>
      prev.map((f) => (f.dotPath === dotPath ? { ...f, customColName: newName } : f))
    );
  }, []);

  const handleChangeNestedType = useCallback((dotPath: string, newType: InferredDuckDbType) => {
    setNestedFields((prev) =>
      prev.map((f) => (f.dotPath === dotPath ? { ...f, inferredType: newType } : f))
    );
  }, []);

  return {
    nestedFields,
    nestedSearch,
    setNestedSearch,
    isScanningNested,
    nestedProgress,
    newNestedFieldsCount,
    scannedRowCount,
    scanError,
    triggerNestedScan,
    cancelNestedScan,
    handleToggleNestedField,
    handleToggleAllNested,
    handleInvertNestedSelection,
    handleRenameNestedField,
    handleChangeNestedType,
  };
}
