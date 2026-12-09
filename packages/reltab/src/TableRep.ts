import { Schema } from "./Schema";
import { Scalar } from "./defs";

/**
 * LeafSchemaMap maps a canonical key for a QueryLeafDep to its Schema
 */
export type LeafSchemaMap = {
  [leafKey: string]: Schema;
};

export type Row = {
  [columnId: string]: Scalar;
};

/**
 * Accurately formats an Arrow DecimalBigNum or scaled integer into a JS number or decimal string.
 */
export function formatArrowDecimal(val: any, scale: number): number | string | null {
  if (val == null) return null;
  const rawStr = String(val).replace(/^"/, "").replace(/"$/, "");
  const isNeg = rawStr.startsWith("-");
  const digits = isNeg ? rawStr.slice(1) : rawStr;
  if (scale <= 0) {
    const num = Number(rawStr);
    return Number.isSafeInteger(num) ? num : rawStr;
  }
  const num = Number(rawStr) / Math.pow(10, scale);
  if (Number.isSafeInteger(Math.trunc(num))) {
    return num;
  }
  const padLen = Math.max(0, scale - digits.length + 1);
  const padded = "0".repeat(padLen) + digits;
  const intPart = padded.slice(0, padded.length - scale);
  const fracPart = padded.slice(padded.length - scale);
  return `${isNeg ? "-" : ""}${intPart}.${fracPart}`;
}

/**
 * Formats an Arrow Time value (microseconds since midnight) to HH:MM:SS or HH:MM:SS.sss
 */
export function formatArrowTime(val: any): string | null {
  if (val == null) return null;
  try {
    const us = typeof val === "bigint" ? Number(val) : Number(val);
    const totalMs = Math.floor(us / 1000);
    const totalSec = Math.floor(totalMs / 1000);
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const ms = totalMs % 1000;
    const hh = String(hours).padStart(2, "0");
    const mm = String(mins).padStart(2, "0");
    const ss = String(secs).padStart(2, "0");
    if (ms > 0) {
      return `${hh}:${mm}:${ss}.${String(ms).padStart(3, "0")}`;
    }
    return `${hh}:${mm}:${ss}`;
  } catch {
    return String(val);
  }
}

export function formatArrowCell(col: any, rowIndex: number): Scalar {
  let val = col ? col.get(rowIndex) : null;
  if (val != null && col && col.type) {
    const typeId = col.type.typeId;
    if (typeId === 7) {
      val = formatArrowDecimal(val, col.type.scale || 0);
    } else if (typeId === 9) {
      val = formatArrowTime(val);
    } else if (typeof val === "bigint") {
      val = Number.isSafeInteger(Number(val)) ? Number(val) : val.toString();
    } else if (typeof val.toJSON === "function" && !(val instanceof Date)) {
      val = val.toJSON();
    }
  } else if (typeof val === "bigint") {
    val = Number.isSafeInteger(Number(val)) ? Number(val) : val.toString();
  } else if (val && typeof val.toJSON === "function" && !(val instanceof Date)) {
    val = val.toJSON();
  }
  return val;
}

function parseArrayIndex(prop: string | symbol, length: number): number {
  if (typeof prop !== "string") return -1;
  if (!/^(0|[1-9]\d*)$/.test(prop)) return -1;
  const idx = Number(prop);
  return idx >= 0 && idx < length ? idx : -1;
}

function createLazyArrowRowProxy(tableRep: TableRep, numRows: number): Array<Row> {
  // Sparse array target ensures target.length === numRows without allocating JS row objects
  const target: Array<Row> = new Array(numRows);
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < numRows; i++) {
            yield tableRep.getRow(i);
          }
        };
      }
      const idx = parseArrayIndex(prop, numRows);
      if (idx !== -1) {
        return tableRep.getRow(idx);
      }
      return Reflect.get(t, prop, receiver);
    },
    has(t, prop) {
      if (parseArrayIndex(prop, numRows) !== -1) {
        return true;
      }
      return Reflect.has(t, prop);
    },
    getOwnPropertyDescriptor(t, prop) {
      const idx = parseArrayIndex(prop, numRows);
      if (idx !== -1) {
        return {
          enumerable: true,
          configurable: true,
          writable: false,
          value: tableRep.getRow(idx),
        };
      }
      return Reflect.getOwnPropertyDescriptor(t, prop);
    },
    ownKeys(t) {
      const keys: Array<string | symbol> = new Array(numRows);
      for (let i = 0; i < numRows; i++) {
        keys[i] = String(i);
      }
      const targetKeys = Reflect.ownKeys(t);
      for (let i = 0; i < targetKeys.length; i++) {
        const k = targetKeys[i];
        if (parseArrayIndex(k, numRows) === -1) {
          keys.push(k);
        }
      }
      return keys;
    },
  });
}

export class TableRep {
  schema: Schema;
  rowData: Array<Row>;
  arrowTable?: any;
  arrowByteLength?: number;
  private _arrowCols?: Array<any>;
  private _arrowColNames?: Array<string>;

  constructor(schema: Schema, rowData: Array<Row>) {
    this.schema = schema;
    this.rowData = rowData;
  }

  static fromArrow(
    schema: Schema,
    arrowTable: any,
    arrowByteLength?: number
  ): TableRep {
    const numRows =
      arrowTable && typeof arrowTable.numRows === "number"
        ? arrowTable.numRows
        : 0;
    const fields = arrowTable?.schema?.fields || [];
    const colNames: string[] = fields.map((f: any) => f.name);
    const cols: any[] = colNames.map((name: string, idx: number) =>
      typeof arrowTable.getChildAt === "function"
        ? arrowTable.getChildAt(idx)
        : arrowTable.getChild(name)
    );
    const rep = new TableRep(schema, []);
    rep.arrowTable = arrowTable;
    if (arrowByteLength !== undefined) {
      rep.arrowByteLength = arrowByteLength;
    }
    rep._arrowColNames = colNames;
    rep._arrowCols = cols;
    rep.rowData = createLazyArrowRowProxy(rep, numRows);
    return rep;
  }

  withSchema(nextSchema: Schema): TableRep {
    if (this.arrowTable) {
      return TableRep.fromArrow(nextSchema, this.arrowTable, this.arrowByteLength);
    }
    return new TableRep(nextSchema, this.rowData);
  }

  getLength(): number {
    if (this.arrowTable) {
      return typeof this.arrowTable.numRows === "number"
        ? this.arrowTable.numRows
        : 0;
    }
    return this.rowData ? this.rowData.length : 0;
  }

  getRow(row: number): Row {
    if (this.arrowTable) {
      const len = this.getLength();
      if (row < 0 || row >= len) {
        return undefined as any;
      }
      const cols = this._arrowCols || [];
      const colNames = this._arrowColNames || [];
      const out: Row = {};
      for (let j = 0; j < colNames.length; j++) {
        out[colNames[j]] = formatArrowCell(cols[j], row);
      }
      return out;
    }
    return this.rowData[row];
  }

  getColumn(columnId: string): Array<any> {
    const idx = this.schema.columnIndex(columnId);

    if (idx === undefined || idx === -1) {
      throw new Error('TableRep.getColumn: no such column "' + columnId + '"');
    }

    if (this.arrowTable) {
      const col = this.arrowTable.getChild(columnId);
      const len = this.getLength();
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        out[i] = formatArrowCell(col, i);
      }
      return out;
    }

    return this.rowData.map((r) => r[columnId]);
  }
}
