import type { ExtractionFormatType } from "../../actions";
import { getHostBridge } from "host-bridge";

export type DialogMode = "simple" | "nested_json" | "advanced";
export type DialogFormatType = ExtractionFormatType | "nested_json";
export type DuckDbColType = "VARCHAR" | "BIGINT" | "DOUBLE" | "TIMESTAMP" | "BOOLEAN";
export type SortKeyType = "name" | "type" | "fill" | "val" | "col" | null;

export interface ExtractionRow {
  id: string;
  sourceKeyOrIdx: string | number;
  outputColName: string;
  sampleVal: string;
  colType: DuckDbColType;
  fillRate: number;
  enabled: boolean;
  tokenIndex?: number;
  jsonPath?: string;
}

export interface DiscoveredJsonLeaf {
  segments: (string | number)[];
  dotPath: string;
  jsonPath: string;
  sampleVal: string;
  inferredType: DuckDbColType;
}

export interface UnmatchedSampleLine {
  rowIdx: number;
  line: string;
}

export interface DetectedFormatConfig {
  formatType: DialogFormatType;
  delimiter?: string;
  kvAssign?: string;
}

export interface SampleDataViewLike {
  getLength?: () => number;
  getItem?: (idx: number) => Record<string, any> | null | undefined;
  rawData?: Array<Record<string, any>>;
}

export interface BatchValidationSummary {
  totalEvaluated?: number;
  unmatchedCount: number;
  matchPct: number;
  unmatchedLines: UnmatchedSampleLine[];
}

export interface ParseScanSampleRequest {
  tableName?: string;
  columnName: string;
  sampleLimit?: number;
  previewLimit?: number;
  inlineSamples?: string[];
  inferValues?: string[];
  autoDetectFormat?: boolean;
  formatType?: DialogFormatType;
  hasHeader?: boolean;
  headerSep?: string;
  delimiter?: string;
  kvAssign?: string;
  quoteOpen?: string;
  quoteClose?: string;
  firstRowIsHeader?: boolean;
  schemaCols?: string[];
}

export interface ParseScanSampleResponse {
  samples: string[];
  scannedCount: number;
  detectedFormat: DetectedFormatConfig | null;
  candidates: ExtractionRow[];
  inferredTypes?: DuckDbColType[];
}

export interface ParseValidateBatchRequest {
  tableName?: string;
  columnName: string;
  limit?: number;
  inlineSamples?: string[];
  mode: DialogMode;
  formatType: DialogFormatType;
  delimiter: string;
  kvAssign: string;
  hasHeader: boolean;
  headerSep: string;
  regexPattern: string;
}

export function buildDuckDbJsonPath(segments: (string | number)[]): string {
  let path = "$";
  for (const seg of segments) {
    if (typeof seg === "number") {
      path += `[${seg}]`;
    } else {
      if (/^[a-zA-Z0-9_]+$/.test(seg)) {
        path += `.${seg}`;
      } else {
        path += `."${seg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      }
    }
  }
  return path;
}

/**
 * Lexicographical Column Naming Helpers (v2.5.2)
 */
export function formatStrColName(idx: number): string {
  if (idx <= 0) idx = 1;
  if (idx <= 999) {
    return `str${String(idx).padStart(3, "0")}`;
  }
  const excess = idx - 1000;
  const blockIdx = Math.floor(excess / 999);
  const offset = (excess % 999) + 1;
  const letter = String.fromCharCode(65 + (blockIdx % 26)); // 'A' .. 'Z'
  const cycle = Math.floor(blockIdx / 26);
  const prefix = cycle > 0 ? `${letter}${cycle}` : letter;
  return `str${prefix}${String(offset).padStart(3, "0")}`;
}

export function parseStrColIndex(name: string): number | null {
  if (!name) return null;
  const trimmed = name.trim();

  // Pattern 1: Alpha-block (strA001 .. strZ999)
  const mAlpha = /^str([A-Z])(\d{3,})$/i.exec(trimmed);
  if (mAlpha) {
    const block = mAlpha[1].toUpperCase().charCodeAt(0) - 65;
    const offset = parseInt(mAlpha[2], 10);
    return 1000 + block * 999 + (offset - 1);
  }

  // Pattern 2: 3-digit new or legacy (str001, str1, str_1, str10)
  const mNum = /^str_?(\d+)$/i.exec(trimmed);
  if (mNum) {
    return parseInt(mNum[1], 10);
  }

  return null;
}

/**
 * Determine maximum existing strX index in schema or dialog rows.
 */
export function getMaxStrIndex(
  schemaCols: string[],
  rows?: ExtractionRow[]
): number {
  let maxIdx = 0;
  const checkName = (name: string) => {
    if (!name) return;
    const num = parseStrColIndex(name);
    if (num !== null && num > maxIdx) {
      maxIdx = num;
    }
  };

  schemaCols.forEach(checkName);
  if (rows) {
    rows.forEach((r) => {
      checkName(String(r.sourceKeyOrIdx));
      checkName(r.outputColName);
    });
  }
  return maxIdx;
}

export function hasTauriIpc(): boolean {
  const hasWindowInvoke =
    typeof window !== "undefined" && Boolean((window as any).__TAURI__?.core?.invoke);
  const hasMockInvoke = typeof (globalThis as any).__tauriMockInvoke === "function";
  return hasWindowInvoke || hasMockInvoke;
}

export async function scanParseSampleViaIpc(
  req: ParseScanSampleRequest
): Promise<ParseScanSampleResponse> {
  return getHostBridge().invoke<ParseScanSampleResponse>("pulex:parse_scan_sample", req);
}

export async function validateParseBatchViaIpc(
  req: ParseValidateBatchRequest
): Promise<BatchValidationSummary> {
  return getHostBridge().invoke<BatchValidationSummary>("pulex:parse_validate_batch", req);
}

/**
 * Dismiss floating SlickGrid expanded cells and reset active cell focus when modal opens.
 */
export function dismissGridOverlaysOnOpen(): void {
  if (typeof document !== "undefined") {
    const floatingCells = document.querySelectorAll(".slick-cell-active-expanded");
    floatingCells.forEach((c) => c.classList.remove("slick-cell-active-expanded"));
    const floatingRows = document.querySelectorAll(
      ".slick-row-has-expanded, .slick-row-active-expanded"
    );
    floatingRows.forEach((r) => {
      r.classList.remove("slick-row-has-expanded");
      r.classList.remove("slick-row-active-expanded");
    });
  }

  const win = typeof window !== "undefined" ? (window as any) : null;
  const maybeGrid = win?.grid || win?.__toadGrid || win?.slickGrid;
  if (maybeGrid && typeof maybeGrid.resetActiveCell === "function") {
    try {
      maybeGrid.resetActiveCell();
    } catch {
      // ignore
    }
  }
}
