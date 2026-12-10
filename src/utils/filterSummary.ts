import * as reltab from "reltab";

export interface VirtualJsonColInfo {
  baseCol: string;
  subPath: string;
  leafName: string;
}

export interface FilterFieldLabelInfo {
  label: string;
  parentPath?: string;
  isJsonField: boolean;
}

export interface FilterPrimarySummary {
  fieldLabel: string;
  parentPath?: string;
  isJsonField: boolean;
  opLabel: string;
  valueLabel: string;
}

export interface FilterSummaryModel {
  ruleCount: number;
  isRawSql: boolean;
  primary: FilterPrimarySummary;
  extraCount: number;
  plainText: string;
  tooltip: string;
}

/**
 * Inspect `colId` against `schema.columns`. Returns null when `colId` is already a
 * real top-level column (including literal columns that happen to contain dots).
 * Otherwise returns the longest existing schema column prefix before `.` and the
 * nested JSON sub-path.
 */
export function parseVirtualJsonCol(
  colId: string,
  schema?: reltab.Schema | null
): VirtualJsonColInfo | null {
  if (!colId || !schema || !Array.isArray(schema.columns)) {
    return null;
  }
  if (schema.columns.includes(colId)) {
    return null;
  }

  for (
    let idx = colId.lastIndexOf(".");
    idx > 0;
    idx = colId.lastIndexOf(".", idx - 1)
  ) {
    const baseCol = colId.slice(0, idx);
    const subPath = colId.slice(idx + 1);
    if (subPath.length > 0 && schema.columns.includes(baseCol)) {
      const segs = subPath.split(".");
      const leafName = segs[segs.length - 1] || subPath;
      return { baseCol, subPath, leafName };
    }
  }
  return null;
}

export function formatFilterFieldLabel(
  colId: string,
  schema?: reltab.Schema | null
): FilterFieldLabelInfo {
  const virtual = parseVirtualJsonCol(colId, schema);
  if (virtual) {
    return {
      label: virtual.leafName,
      parentPath: virtual.baseCol,
      isJsonField: true,
    };
  }
  let display = colId;
  if (schema && typeof schema.displayName === "function") {
    try {
      display = schema.displayName(colId) || colId;
    } catch {
      display = colId;
    }
  }
  return {
    label: display,
    isJsonField: false,
  };
}

export function hasRawSqlRule(
  fe: reltab.FilterExp | null | undefined
): boolean {
  if (!fe || !Array.isArray(fe.opArgs)) {
    return false;
  }
  for (const arg of fe.opArgs) {
    if (!arg) continue;
    if ((arg as any).expType === "RawSqlRelExp") {
      return true;
    }
    if ((arg as any).expType === "FilterExp" && hasRawSqlRule(arg as any)) {
      return true;
    }
  }
  return false;
}

const SUMMARY_OP_MAP: Record<string, string> = {
  EQ: "=",
  NEQ: "≠",
  GT: ">",
  GE: "≥",
  LT: "<",
  LE: "≤",
  BEGINS: "starts with",
  NOTBEGINS: "does not start with",
  ENDS: "ends with",
  NOTENDS: "does not end with",
  CONTAINS: "contains",
  NOTCONTAINS: "excludes",
  IN: "in",
  NOTIN: "not in",
  ISNULL: "is empty",
  NOTNULL: "is not empty",
};

function formatOpLabel(op: string | undefined): string {
  const key = String(op || "EQ").toUpperCase();
  return SUMMARY_OP_MAP[key] || key.toLowerCase();
}

function formatSingleScalar(val: unknown): string {
  if (val === null || val === undefined) return "empty";
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "object") {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

function truncateClean(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function formatValueLabel(
  op: string,
  rhs: any,
  maxLen: number = 36
): { compact: string; full: string } {
  const opUpper = op.toUpperCase();
  if (opUpper === "ISNULL" || opUpper === "NOTNULL") {
    return { compact: "", full: "" };
  }
  const rawVal =
    rhs && typeof rhs === "object" && rhs.expType === "ConstVal"
      ? rhs.val
      : rhs && typeof rhs === "object" && rhs.expType === "ColRef"
      ? rhs.colName
      : rhs;

  if (Array.isArray(rawVal)) {
    const items = rawVal.map(formatSingleScalar);
    const full = items.join(", ");
    if (items.length <= 2) {
      return { compact: truncateClean(full, maxLen), full };
    }
    const preview = `${items[0]}, ${items[1]} (+${items.length - 2})`;
    return { compact: truncateClean(preview, maxLen), full };
  }

  const full = formatSingleScalar(rawVal);
  return { compact: truncateClean(full, maxLen), full };
}

interface ExtractedRuleSummary {
  isRawSql: boolean;
  fieldLabel: string;
  parentPath?: string;
  isJsonField: boolean;
  opLabel: string;
  compactVal: string;
  fullVal: string;
  shortSentence: string;
  fullSentence: string;
}

function collectFilterRules(
  fe: reltab.FilterExp | null | undefined,
  schema: reltab.Schema | null | undefined,
  out: ExtractedRuleSummary[]
): void {
  if (!fe || !Array.isArray(fe.opArgs)) {
    return;
  }

  for (const arg of fe.opArgs) {
    if (!arg) continue;
    const expType = (arg as any).expType;
    if (expType === "FilterExp") {
      collectFilterRules(arg as reltab.FilterExp, schema, out);
      continue;
    }
    if (expType === "RawSqlRelExp") {
      const sqlText = String((arg as any).sqlPredicate || "").trim();
      if (!sqlText) continue;
      const blockLabel =
        typeof (arg as any).label === "string" ? (arg as any).label.trim() : "";
      out.push({
        isRawSql: true,
        fieldLabel: blockLabel || "SQL",
        isJsonField: false,
        opLabel: blockLabel ? "Block" : "SQL",
        compactVal: truncateClean(blockLabel || sqlText, 44),
        fullVal: blockLabel ? `${blockLabel}: ${sqlText}` : sqlText,
        shortSentence: truncateClean(blockLabel || sqlText, 48),
        fullSentence: blockLabel ? `${blockLabel}: ${sqlText}` : sqlText,
      });
      continue;
    }
    if (expType === "OmniSearchRelExp") {
      const term = String((arg as any).searchTerm || "").trim();
      if (!term) continue;
      out.push({
        isRawSql: false,
        fieldLabel: "All fields",
        isJsonField: false,
        opLabel: "match",
        compactVal: truncateClean(term, 36),
        fullVal: term,
        shortSentence: `All fields match ${term}`,
        fullSentence: `All fields match ${term}`,
      });
      continue;
    }
    if (expType === "UnaryRelExp") {
      const colId = (arg as any).arg?.colName;
      if (!colId) continue;
      const fieldInfo = formatFilterFieldLabel(colId, schema);
      const opLabel = formatOpLabel((arg as any).op);
      const fullName = fieldInfo.parentPath
        ? `${fieldInfo.parentPath}.${fieldInfo.label}`
        : fieldInfo.label;
      out.push({
        isRawSql: false,
        fieldLabel: fieldInfo.label,
        parentPath: fieldInfo.parentPath,
        isJsonField: fieldInfo.isJsonField,
        opLabel,
        compactVal: "",
        fullVal: "",
        shortSentence: `${fieldInfo.label} ${opLabel}`,
        fullSentence: `${fullName} ${opLabel}`,
      });
      continue;
    }
    if (expType === "BinRelExp") {
      const lhs = (arg as any).lhs;
      const colId =
        lhs && typeof lhs === "object" && lhs.expType === "ColRef"
          ? String(lhs.colName || "")
          : "";
      if (!colId) continue;
      const fieldInfo = formatFilterFieldLabel(colId, schema);
      const op = String((arg as any).op || "EQ");
      const opLabel = formatOpLabel(op);
      const valInfo = formatValueLabel(op, (arg as any).rhs);
      const fullName = fieldInfo.parentPath
        ? `${fieldInfo.parentPath}.${fieldInfo.label}`
        : fieldInfo.label;
      out.push({
        isRawSql: false,
        fieldLabel: fieldInfo.label,
        parentPath: fieldInfo.parentPath,
        isJsonField: fieldInfo.isJsonField,
        opLabel,
        compactVal: valInfo.compact,
        fullVal: valInfo.full,
        shortSentence: valInfo.compact
          ? `${fieldInfo.label} ${opLabel} ${valInfo.compact}`
          : `${fieldInfo.label} ${opLabel}`,
        fullSentence: valInfo.full
          ? `${fullName} ${opLabel} ${valInfo.full}`
          : `${fullName} ${opLabel}`,
      });
    }
  }
}

export function formatFilterSummary(
  fe: reltab.FilterExp | null | undefined,
  schema?: reltab.Schema | null
): FilterSummaryModel | null {
  if (!fe || !Array.isArray(fe.opArgs) || fe.opArgs.length === 0) {
    return null;
  }

  const rules: ExtractedRuleSummary[] = [];
  collectFilterRules(fe, schema, rules);
  if (rules.length === 0) {
    return null;
  }

  const first = rules[0];
  const joinWord = ` ${String(fe.op || "AND").toUpperCase()} `;
  const plainText = rules.map((r) => r.shortSentence).join(joinWord);
  const tooltip = rules.map((r) => r.fullSentence).join(joinWord);

  return {
    ruleCount: rules.length,
    isRawSql: first.isRawSql && rules.length === 1,
    primary: {
      fieldLabel: first.fieldLabel,
      parentPath: first.parentPath,
      isJsonField: first.isJsonField,
      opLabel: first.opLabel,
      valueLabel: first.compactVal,
    },
    extraCount: Math.max(0, rules.length - 1),
    plainText,
    tooltip,
  };
}

function summarizeLeafArcSight(
  arg: any,
  schema: reltab.Schema | null | undefined
): string | null {
  if (!arg) return null;
  const expType = arg.expType;
  if (expType === "RawSqlRelExp") {
    const label = typeof arg.label === "string" ? arg.label.trim() : "";
    const sqlText = String(arg.sqlPredicate || "").trim();
    const display = label || sqlText;
    return display ? `MatchesFilter("${display}")` : null;
  }
  if (expType === "OmniSearchRelExp") {
    const term = String(arg.searchTerm || "").trim();
    return term ? `All fields match ${term}` : null;
  }
  if (expType === "UnaryRelExp") {
    const colId = arg.arg?.colName;
    if (!colId) return null;
    const fieldInfo = formatFilterFieldLabel(colId, schema);
    const fullField = fieldInfo.parentPath
      ? `${fieldInfo.parentPath}.${fieldInfo.label}`
      : fieldInfo.label;
    return `${fullField} ${formatOpLabel(arg.op)}`;
  }
  if (expType === "BinRelExp") {
    const lhs = arg.lhs;
    const colId =
      lhs && typeof lhs === "object" && lhs.expType === "ColRef"
        ? String(lhs.colName || "")
        : "";
    if (!colId) return null;
    const fieldInfo = formatFilterFieldLabel(colId, schema);
    const fullField = fieldInfo.parentPath
      ? `${fieldInfo.parentPath}.${fieldInfo.label}`
      : fieldInfo.label;
    const op = String(arg.op || "EQ");
    const opLabel = formatOpLabel(op);
    const valInfo = formatValueLabel(op, arg.rhs, 80);
    return valInfo.full ? `${fullField} ${opLabel} ${valInfo.full}` : `${fullField} ${opLabel}`;
  }
  return null;
}

export function formatArcSightSummary(
  fe: reltab.FilterExp | null | undefined,
  schema?: reltab.Schema | null,
  indent: number = 0
): string {
  if (!fe || !Array.isArray(fe.opArgs) || fe.opArgs.length === 0) {
    return indent === 0 ? "(no active conditions)" : "";
  }
  const pad = "  ".repeat(indent);
  const opWord = String(fe.op || "AND").toUpperCase();
  const header = indent === 0 ? `event1: ${opWord}` : `${pad}${opWord}`;
  const lines: string[] = [header];

  for (const arg of fe.opArgs) {
    if (!arg) continue;
    if ((arg as any).expType === "FilterExp") {
      const subText = formatArcSightSummary(arg as reltab.FilterExp, schema, indent + 1);
      if (subText) lines.push(subText);
    } else {
      const leaf = summarizeLeafArcSight(arg, schema);
      if (leaf) lines.push(`${pad}  ${leaf}`);
    }
  }

  if (lines.length <= 1) {
    return indent === 0 ? "(no active conditions)" : "";
  }
  return lines.join("\n");
}
