import { ExtractionFormatType } from "../../actions";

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

export function traverseJsonLeaves(
  obj: any,
  segments: (string | number)[] = [],
  results: Map<string, DiscoveredJsonLeaf> = new Map()
): Map<string, DiscoveredJsonLeaf> {
  if (obj === null || obj === undefined) return results;

  if (typeof obj === "object" && !Array.isArray(obj)) {
    const keys = Object.keys(obj);
    if (keys.length === 0) {
      const dotPath = segments.join(".");
      if (dotPath && !results.has(dotPath)) {
        results.set(dotPath, {
          segments,
          dotPath,
          jsonPath: buildDuckDbJsonPath(segments),
          sampleVal: "{}",
          inferredType: "VARCHAR",
        });
      }
      return results;
    }
    for (const k of keys) {
      traverseJsonLeaves(obj[k], [...segments, k], results);
    }
  } else if (Array.isArray(obj)) {
    const dotPath = segments.join(".");
    if (dotPath && !results.has(dotPath)) {
      results.set(dotPath, {
        segments,
        dotPath,
        jsonPath: buildDuckDbJsonPath(segments),
        sampleVal: JSON.stringify(obj),
        inferredType: "VARCHAR",
      });
    }
  } else {
    const dotPath = segments.join(".");
    if (!results.has(dotPath)) {
      let inferredType: DuckDbColType = "VARCHAR";
      if (typeof obj === "boolean") {
        inferredType = "BOOLEAN";
      } else if (typeof obj === "number") {
        inferredType = Number.isInteger(obj) ? "BIGINT" : "DOUBLE";
      } else if (typeof obj === "string") {
        const strTrim = obj.trim();
        if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(strTrim)) {
          inferredType = "TIMESTAMP";
        } else if (/^-?\d+$/.test(strTrim)) {
          inferredType = "BIGINT";
        } else if (/^-?\d+\.\d+$/.test(strTrim)) {
          inferredType = "DOUBLE";
        } else if (/^(true|false)$/i.test(strTrim)) {
          inferredType = "BOOLEAN";
        }
      }
      results.set(dotPath, {
        segments,
        dotPath,
        jsonPath: buildDuckDbJsonPath(segments),
        sampleVal: String(obj),
        inferredType,
      });
    }
  }
  return results;
}

/**
 * Infer default DuckDB type from sample value.
 */
export function inferType(val: string): DuckDbColType {
  if (!val) return "VARCHAR";
  const trimmed = val.trim();
  if (/^-?\d+$/.test(trimmed)) return "BIGINT";
  if (/^-?\d+\.\d+$/.test(trimmed)) return "DOUBLE";
  if (/^(true|false)$/i.test(trimmed)) return "BOOLEAN";
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return "TIMESTAMP";
  return "VARCHAR";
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

/**
 * Format auto-detection engine for sample log/event lines.
 */
export function detectFormatFromText(
  text: string,
  hasHeader: boolean,
  headerSep: string
): DetectedFormatConfig | null {
  if (!text) return null;
  let body = text.trim();
  const firstBrace = body.indexOf("{");
  const firstBracket = body.indexOf("[");
  const sepIdx = headerSep ? body.indexOf(headerSep) : -1;
  if (
    hasHeader &&
    sepIdx >= 0 &&
    (firstBrace === -1 || sepIdx < firstBrace) &&
    (firstBracket === -1 || sepIdx < firstBracket)
  ) {
    const parts = body.split(headerSep);
    body = parts.slice(1).join(headerSep).trim();
  }

  // 1. JSON Object
  if (body.startsWith("{") && body.endsWith("}")) {
    try {
      JSON.parse(body);
      return { formatType: "json" };
    } catch {}
  }
  // 2. JSON Array
  if (body.startsWith("[") && body.endsWith("]")) {
    try {
      JSON.parse(body);
      return { formatType: "arr" };
    } catch {}
  }

  // Detect delimiter character
  let detectedDelim = " ";
  if (body.includes("¦")) detectedDelim = "¦";
  else if (body.includes("|")) detectedDelim = "|";
  else if (body.includes(";")) detectedDelim = ";";
  else if (body.includes("\t")) detectedDelim = "\t";

  // Analyze tokens under detected delimiter
  const tokens =
    detectedDelim === " "
      ? body.split(/\s+/).map((t) => t.trim()).filter(Boolean)
      : body.split(detectedDelim).map((t) => t.trim()).filter(Boolean);

  // 3. Key=Value check (must represent a significant portion of top-level tokens)
  const kvTokensEqual = tokens.filter((t) => /^[a-zA-Z0-9_\-\.]+=\S*/.test(t));
  const kvTokensColon = tokens.filter((t) => /^[a-zA-Z0-9_\-\.]+:\S*/.test(t));

  if (
    kvTokensEqual.length >= 2 &&
    (kvTokensEqual.length >= Math.ceil(tokens.length / 3) || tokens.length <= 4)
  ) {
    return { formatType: "kv", kvAssign: "=", delimiter: detectedDelim };
  }
  if (
    kvTokensColon.length >= 2 &&
    (kvTokensColon.length >= Math.ceil(tokens.length / 3) || tokens.length <= 4)
  ) {
    return { formatType: "kv", kvAssign: ":", delimiter: detectedDelim };
  }

  // 4. CSV (quoted commas or multiple commas)
  if (body.includes('","') || (body.includes(",") && (body.match(/,/g) || []).length >= 2)) {
    return { formatType: "csv", delimiter: ",", kvAssign: "" };
  }

  // 5. Delimited Space
  if (detectedDelim === " " && tokens.length >= 2) {
    return { formatType: "space", delimiter: " ", kvAssign: "" };
  }

  // 6. Custom Delimited (e.g. ¦ or | or ; without KV)
  if (detectedDelim !== " " && tokens.length >= 2) {
    return { formatType: "raw", delimiter: detectedDelim, kvAssign: "" };
  }

  // 7. Fallback: Raw (Custom Delimiter)
  return { formatType: "raw", delimiter: detectedDelim, kvAssign: "" };
}

/**
 * Evaluate whether a single event line matches the configured parsing rule.
 */
export function evaluateLineMatch(
  text: string,
  targetMode: DialogMode,
  fmt: DialogFormatType,
  delim: string,
  assign: string,
  withHeader: boolean,
  sep: string,
  rxPattern: string
): boolean {
  if (!text || text.trim() === "") return false;
  let body = text.trim();

  // 1. Header prefix evaluation
  if (withHeader && sep) {
    if (!body.includes(sep)) return false;
    const parts = body.split(sep);
    body = parts.slice(1).join(sep).trim();
    if (!body) return false;
  }

  // 2. Mode Evaluation
  if (targetMode === "advanced") {
    try {
      return new RegExp(rxPattern).test(body);
    } catch {
      return false;
    }
  }

  // Simple Mode Evaluation
  switch (fmt) {
    case "nested_json":
      if (
        (!body.startsWith("{") || !body.endsWith("}")) &&
        (!body.startsWith("[") || !body.endsWith("]"))
      ) {
        return false;
      }
      try {
        JSON.parse(body);
        return true;
      } catch {
        return false;
      }
    case "json":
      if (!body.startsWith("{") || !body.endsWith("}")) return false;
      try {
        JSON.parse(body);
        return true;
      } catch {
        return false;
      }
    case "arr":
      if (!body.startsWith("[") || !body.endsWith("]")) return false;
      try {
        JSON.parse(body);
        return true;
      } catch {
        return false;
      }
    case "csv":
      return body.includes(",") || body.includes('","');
    case "space":
      return body.split(/\s+/).length >= 2;
    case "kv":
      if (!body.includes(assign)) return false;
      if (delim && delim !== " ") {
        return body.includes(delim);
      }
      return true;
    case "raw":
    default:
      return delim ? body.includes(delim) : true;
  }
}

export interface SampleDataViewLike {
  getLength?: () => number;
  getItem?: (idx: number) => Record<string, any> | null | undefined;
  rawData?: Array<Record<string, any>>;
}

/**
 * Bounded sample extraction using getLength()/getItem(i) so lazy Arrow pages
 * do not eagerly materialize all sliding-buffer rows.
 */
export function collectSampleEvents(
  dataView: SampleDataViewLike | null | undefined,
  colName: string,
  limit: number = 50
): string[] {
  if (!colName || !dataView) return [];
  const res: string[] = [];
  const seen = new Set<string>();
  if (typeof dataView.getLength === "function" && typeof dataView.getItem === "function") {
    const pageLen = Math.min(1000, dataView.getLength());
    for (let i = 0; i < pageLen; i++) {
      const row = dataView.getItem(i);
      const val = row?.[colName];
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        const strVal = String(val).trim();
        if (!seen.has(strVal)) {
          seen.add(strVal);
          res.push(strVal);
          if (res.length >= limit) break;
        }
      }
    }
  } else if (dataView.rawData && dataView.rawData.length > 0) {
    const maxScan = Math.min(1000, dataView.rawData.length);
    for (let i = 0; i < maxScan; i++) {
      const val = dataView.rawData[i]?.[colName];
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        const strVal = String(val).trim();
        if (!seen.has(strVal)) {
          seen.add(strVal);
          res.push(strVal);
          if (res.length >= limit) break;
        }
      }
    }
  }
  return res;
}

export interface BatchValidationSummary {
  unmatchedCount: number;
  matchPct: number;
  unmatchedLines: UnmatchedSampleLine[];
}

/**
 * Evaluate parser configuration against up to 1,000 rows from the active page.
 */
export function runBatchValidation(params: {
  dataView: SampleDataViewLike | null | undefined;
  selectedCol: string;
  sampleList: string[];
  sampleText: string;
  mode: DialogMode;
  formatType: DialogFormatType;
  delimiter: string;
  kvAssign: string;
  hasHeader: boolean;
  headerSep: string;
  regexPattern: string;
}): BatchValidationSummary {
  const {
    dataView,
    selectedCol,
    sampleList,
    sampleText,
    mode,
    formatType,
    delimiter,
    kvAssign,
    hasHeader,
    headerSep,
    regexPattern,
  } = params;

  const linesToTest: { rowIdx: number; val: string }[] = [];

  if (
    dataView &&
    typeof dataView.getLength === "function" &&
    typeof dataView.getItem === "function" &&
    dataView.getLength() > 0
  ) {
    const limit = Math.min(1000, dataView.getLength());
    for (let i = 0; i < limit; i++) {
      const row = dataView.getItem(i);
      const v = row?.[selectedCol];
      linesToTest.push({
        rowIdx: i + 1,
        val: v !== null && v !== undefined ? String(v) : "",
      });
    }
  } else if (dataView && dataView.rawData && dataView.rawData.length > 0) {
    const limit = Math.min(1000, dataView.rawData.length);
    for (let i = 0; i < limit; i++) {
      const v = dataView.rawData[i]?.[selectedCol];
      linesToTest.push({
        rowIdx: i + 1,
        val: v !== null && v !== undefined ? String(v) : "",
      });
    }
  } else if (sampleList && sampleList.length > 0) {
    sampleList.forEach((s, idx) => {
      linesToTest.push({ rowIdx: idx + 1, val: s });
    });
  } else if (sampleText) {
    linesToTest.push({ rowIdx: 1, val: sampleText });
  }

  const total = linesToTest.length;
  let matched = 0;
  const unmatchedLines: UnmatchedSampleLine[] = [];

  linesToTest.forEach((item) => {
    const isMatch = evaluateLineMatch(
      item.val,
      mode,
      formatType,
      delimiter,
      kvAssign,
      hasHeader,
      headerSep,
      regexPattern
    );
    if (isMatch) {
      matched++;
    } else if (unmatchedLines.length < 20) {
      unmatchedLines.push({
        rowIdx: item.rowIdx,
        line: item.val ? item.val.slice(0, 200) : "(empty / null)",
      });
    }
  });

  const unmatchedCount = total - matched;
  const matchPct = total > 0 ? (matched / total) * 100 : 100;
  return { unmatchedCount, matchPct, unmatchedLines };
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
