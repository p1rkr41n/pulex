/**
 *  Common type definitions used throughout reltab
 */
import { AggFn } from "./AggFn";
import { ColumnType } from "./ColumnType";
import { SQLDialect } from "./dialect";
import { DuckDBDialect, DuckDBDialectClass } from "./dialects/DuckDBDialect";

export const defaultAggFn = (ct: ColumnType): AggFn => ct.defaultAggFn;

// Exported so that we can do things like pretty print a FilterExp for
// UI or debugging even when no db connection / preferred dialect
// available
export const defaultDialect = DuckDBDialect;

export const getDefaultDialect = (): SQLDialect => {
  return DuckDBDialectClass.getInstance();
};

// Global BigInt JSON serialization polyfill
if (typeof BigInt !== "undefined" && !(BigInt.prototype as any).toJSON) {
  (BigInt.prototype as any).toJSON = function () {
    const num = Number(this);
    return Number.isSafeInteger(num) ? num : this.toString();
  };
}

export const safeJsonReplacer = (_: string, v: any) => {
  if (typeof v === "bigint") {
    const num = Number(v);
    return Number.isSafeInteger(num) ? num : v.toString();
  }
  return v;
};

export type Scalar = bigint | number | string | boolean | null;

interface ConstVal {
  expType: "ConstVal";
  val: Scalar;
}
export const constVal = (val: Scalar): ConstVal => ({
  expType: "ConstVal",
  val,
});

interface ColRef {
  expType: "ColRef";
  colName: string;
  tblAlias?: string;
}
export const col = (colName: string, tblAlias?: string): ColRef => ({
  expType: "ColRef",
  colName,
  tblAlias,
});

type WindowFn = "row_number";

interface WindowExp {
  expType: "WindowExp";
  fn: WindowFn;
}

interface CastExp {
  expType: "CastExp";
  subExp: ValExp;
  asType: ColumnType;
}

export const cast = (subExp: ValExp, asType: ColumnType): CastExp => ({
  expType: "CastExp",
  subExp,
  asType,
});

export type BinValOp = "+" | "-" | "*" | "/";

// A binary operator value expression (can appear in a SQL select):
export class BinValExp {
  expType: "BinValExp";
  op: BinValOp;
  lhs: ValExp;
  rhs: ValExp;

  constructor(op: BinValOp, lhs: ValExp, rhs: ValExp) {
    this.expType = "BinValExp";
    this.op = op;
    this.lhs = lhs;
    this.rhs = rhs;
  }

  toSqlStr(dialect: SQLDialect): string {
    return `(${valExpToSqlStr(dialect, this.lhs)} ${this.op} ${valExpToSqlStr(
      dialect,
      this.rhs
    )})`;
  }
}
export const plus = (lhs: ValExp, rhs: ValExp): BinValExp =>
  new BinValExp("+", lhs, rhs);
export const minus = (lhs: ValExp, rhs: ValExp): BinValExp =>
  new BinValExp("-", lhs, rhs);
export const multiply = (lhs: ValExp, rhs: ValExp): BinValExp =>
  new BinValExp("*", lhs, rhs);
export const divide = (lhs: ValExp, rhs: ValExp): BinValExp =>
  new BinValExp("/", lhs, rhs);

export type UnaryValOp = "round" | "floor" | "ceil";

export class UnaryValExp {
  expType: "UnaryValExp";
  op: UnaryValOp;
  arg: ValExp;

  constructor(op: UnaryValOp, arg: ValExp) {
    this.expType = "UnaryValExp";
    this.op = op;
    this.arg = arg;
  }

  toSqlStr(dialect: SQLDialect): string {
    switch (this.op) {
      case "round":
      case "floor":
      case "ceil":
        return `${this.op}(${valExpToSqlStr(dialect, this.arg)})`;
      default:
        const invalid: never = this.op;
        throw new Error(`Unknown unary operator: ${invalid}`);
    }
  }
}
export const round = (arg: ValExp): UnaryValExp =>
  new UnaryValExp("round", arg);
export const floor = (arg: ValExp): UnaryValExp =>
  new UnaryValExp("floor", arg);
export const ceil = (arg: ValExp): UnaryValExp => new UnaryValExp("ceil", arg);

export type ValExp =
  | ConstVal
  | ColRef
  | WindowExp
  | BinValExp
  | UnaryValExp
  | CastExp;

// A text cast operator applied to a ValExp:
interface AsString {
  expType: "AsString";
  valExp: ValExp;
}
export const asString = (valExp: ValExp): AsString => ({
  expType: "AsString",
  valExp,
});

export type ColumnExtendExp = ValExp | AsString;

const escRegEx = /[\0\n\r\b\t'\x1a]/g;
export const sqlEscapeMbString = (
  inStr: string | undefined | null
): string | undefined | null => {
  return inStr ? sqlEscapeString(inStr) : inStr;
};
export const sqlEscapeString = (inStr: string): string => {
  const outStr = inStr.replace(escRegEx, (s) => {
    switch (s) {
      case "\0":
        return "\\0";

      case "\n":
        return "\\n";

      case "\r":
        return "\\r";

      case "\b":
        return "\\b";

      case "\t":
        return "\\t";

      case "\x1a":
        return "\\Z";

      case "'":
        return "''";

      default:
        return "\\" + s;
    }
  });
  return ["'", outStr, "'"].join("");
};

export interface SqlSchemaHint {
  columns?: ReadonlyArray<string>;
  columnMetadata?: Record<string, { columnType?: string }>;
}

const escapeJsonPathSeg = (seg: string): string =>
  seg.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

const buildSafeDuckDbJsonPath = (segments: ReadonlyArray<string>): string => {
  if (segments.length === 0) return "$";
  return "$" + segments.map((s) => `."${escapeJsonPathSeg(s)}"`).join("");
};

export const resolveColRefSql = (
  dialect: SQLDialect,
  colName: string,
  tblAlias?: string,
  schema?: SqlSchemaHint | null
): { sql: string; isJsonExtracted: boolean } => {
  const qualify = (ident: string): string => {
    const qCol = dialect.quoteCol(ident);
    return tblAlias ? `${tblAlias}.${qCol}` : qCol;
  };

  if (
    !schema ||
    !Array.isArray(schema.columns) ||
    dialect.dialectName !== "duckdb" ||
    schema.columns.includes(colName)
  ) {
    return { sql: qualify(colName), isJsonExtracted: false };
  }

  let baseCol = "";
  let remainder = "";
  for (let idx = colName.lastIndexOf("."); idx > 0; idx = colName.lastIndexOf(".", idx - 1)) {
    const prefix = colName.slice(0, idx);
    const rem = colName.slice(idx + 1);
    if (rem.length > 0 && schema.columns.includes(prefix)) {
      baseCol = prefix;
      remainder = rem;
      break;
    }
  }

  if (!baseCol || !remainder) {
    return { sql: qualify(colName), isJsonExtracted: false };
  }

  const qBase = qualify(baseCol);
  const colType = (schema.columnMetadata?.[baseCol]?.columnType || "")
    .trim()
    .toUpperCase();
  const isStructLike =
    colType.startsWith("STRUCT") ||
    colType.startsWith("MAP") ||
    colType.startsWith("UNION");
  const jsonSrc = isStructLike ? `to_json(${qBase})` : `CAST(${qBase} AS VARCHAR)`;

  let expr: string;
  if (!remainder.includes(".")) {
    const p = buildSafeDuckDbJsonPath([remainder]).replace(/'/g, "''");
    expr = isStructLike
      ? `(json_extract_string(${jsonSrc}, '${p}'))`
      : `(CASE WHEN json_valid(${jsonSrc}) THEN json_extract_string(${jsonSrc}, '${p}') ELSE NULL END)`;
  } else {
    const pn = buildSafeDuckDbJsonPath(remainder.split(".")).replace(/'/g, "''");
    const pf = buildSafeDuckDbJsonPath([remainder]).replace(/'/g, "''");
    expr = isStructLike
      ? `(COALESCE(json_extract_string(${jsonSrc}, '${pn}'), json_extract_string(${jsonSrc}, '${pf}')))`
      : `(CASE WHEN json_valid(${jsonSrc}) THEN COALESCE(json_extract_string(${jsonSrc}, '${pn}'), json_extract_string(${jsonSrc}, '${pf}')) ELSE NULL END)`;
  }

  return { sql: expr, isJsonExtracted: true };
};

export const valExpToSqlStr = (
  dialect: SQLDialect,
  vexp: ValExp,
  schema?: SqlSchemaHint | null
): string => {
  let ret: string;
  switch (vexp.expType) {
    case "ConstVal":
      ret =
        vexp.val == null
          ? "null"
          : typeof vexp.val === "string"
          ? sqlEscapeString(vexp.val)
          : vexp.val.toString();
      break;
    case "ColRef":
      ret = resolveColRefSql(dialect, vexp.colName, vexp.tblAlias, schema).sql;
      break;
    case "WindowExp":
      ret = `${vexp.fn}() OVER ()`;
      break;
    case "BinValExp":
      ret = vexp.toSqlStr(dialect);
      break;
    case "UnaryValExp":
      ret = vexp.toSqlStr(dialect);
      break;
    case "CastExp":
      ret = `CAST(${valExpToSqlStr(dialect, vexp.subExp, schema)} AS ${
        vexp.asType.sqlTypeName
      })`;
      break;
    default:
      const invalid: never = vexp;
      throw new Error(`Unknown value expression expType: ${invalid}`);
  }
  return ret;
};

export const deserializeValExp = (js: any): ValExp => {
  // attempt to deal with migration from v0.9 format,
  // where the discriminator was called "expType" instead of "expType"
  // and we used classes rather than tagged unions.
  if (js.hasOwnProperty("expType")) {
    if (js.expType === "ConstVal") {
      return constVal(js.val);
    } else {
      return col(js.colName);
    }
  } else {
    // tagged union format should just serialize as itself
    return js as ValExp;
  }
};
