/**
 * Hybrid Data Protocol for Pulex
 *
 * Implements high-speed tabular data transfer across MessagePort / IPC boundaries.
 * Format:
 *  - Small metadata & control: Structured JSON DTO
 *  - Tabular cell & column blocks: Apache Arrow IPC Stream (Uint8Array / ArrayBuffer)
 */

import { Schema, ColumnMetaMap } from "../Schema";
import { TableRep, formatArrowDecimal, formatArrowTime } from "../TableRep";
import { DuckDBDialect } from "../dialects/DuckDBDialect";
import { tableFromIPC } from "@apache-arrow/es2015-cjs";

export { formatArrowDecimal, formatArrowTime };
export const ARROW_PROTOCOL_VERSION = 2;

export interface TableRepMetadata {
  version: number;
  rowCount: number;
  columnCount: number;
  columns: string[];
  schema: any;
}

export interface EngineQueryReq {
  id: number;
  cmd: string;
  payload?: any;
  binary?: boolean;
}

export interface EngineQueryResp {
  id: number;
  ok: boolean;
  data?: any;
  error?: string;
  errorObj?: any;
  binary?: boolean;
  metadata?: TableRepMetadata;
  buffer?: ArrayBuffer;
}

/**
 * Checks if a given buffer or Uint8Array is an Apache Arrow IPC Stream.
 */
export function isArrowIPC(input: any): boolean {
  if (!input) return false;
  let u8: Uint8Array;
  if (input instanceof ArrayBuffer) {
    u8 = new Uint8Array(input);
  } else if (
    input instanceof Uint8Array ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(input))
  ) {
    u8 = input;
  } else {
    return false;
  }
  if (u8.byteLength < 4) return false;
  // Arrow IPC stream continuation token (0xFFFFFFFF)
  return (
    u8[0] === 0xff &&
    u8[1] === 0xff &&
    u8[2] === 0xff &&
    u8[3] === 0xff
  );
}

/**
 * Checks if a given buffer or Uint8Array is an Apache Arrow IPC Stream.
 */
export function isHybridBinary(input: any): boolean {
  return isArrowIPC(input);
}

/**
 * Maps Arrow Type ID to standard DuckDB SQL type string.
 */
export function arrowTypeToDuckDBColumnType(field: any): string {
  const typeId = field.typeId;
  switch (typeId) {
    case 2: // Int (Int8, Int16, Int32, Int64, etc.)
      return field.type?.bitWidth === 64 ? "BIGINT" : "INTEGER";
    case 3: // Float (Float16, Float32, Float64)
      return "DOUBLE";
    case 4: // Binary
      return "BLOB";
    case 5: // Utf8
      return "VARCHAR";
    case 6: // Bool
      return "BOOLEAN";
    case 7: // Decimal
      return "DECIMAL";
    case 8: // Date
      return "DATE";
    case 9: // Time
      return "TIME";
    case 10: // Timestamp
      return "TIMESTAMP";
    default:
      return "VARCHAR";
  }
}

/**
 * Creates a reltab Schema from Arrow fields using DuckDB dialect.
 */
function createSchemaFromArrowFields(fields: any[]): Schema {
  const columnNames = fields.map((f: any) => f.name);
  const columnMetaMap: ColumnMetaMap = {};
  for (const f of fields) {
    const colType = arrowTypeToDuckDBColumnType(f);
    columnMetaMap[f.name] = {
      displayName: f.name,
      columnType: colType,
    };
  }
  return new Schema(DuckDBDialect, columnNames, columnMetaMap);
}

/**
 * Decodes an Apache Arrow IPC Stream buffer directly into a lazy Arrow-backed TableRep.
 */
export function arrowIPCToTableRep(buffer: ArrayBuffer | Uint8Array): TableRep {
  let u8: Uint8Array;
  if (buffer instanceof ArrayBuffer) {
    u8 = new Uint8Array(buffer);
  } else if (buffer instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(buffer))) {
    u8 = buffer;
  } else {
    throw new Error("arrowIPCToTableRep: invalid input, expected ArrayBuffer or Uint8Array");
  }

  if (u8.byteLength < 4) {
    return new TableRep(new Schema(DuckDBDialect, [], {}), []);
  }

  const arrowTable = tableFromIPC(u8);
  const fields = arrowTable.schema.fields;

  // Reconstitute original reltab Schema from metadata if present
  let schema: Schema;
  const rawMeta = arrowTable.schema.metadata;
  const toadSchemaStr =
    rawMeta instanceof Map ? rawMeta.get("toadSchema") : (rawMeta as any)?.toadSchema;

  if (toadSchemaStr) {
    try {
      const parsedJson = JSON.parse(toadSchemaStr);
      schema = Schema.fromJSON(parsedJson);
    } catch {
      schema = createSchemaFromArrowFields(fields);
    }
  } else {
    schema = createSchemaFromArrowFields(fields);
  }

  return TableRep.fromArrow(schema, arrowTable, u8.byteLength);
}

/**
 * Decodes an Apache Arrow IPC Stream buffer into a TableRep instance.
 */
export function decodeTableRepBinary(buffer: ArrayBuffer | Uint8Array): TableRep {
  let u8: Uint8Array;
  if (buffer instanceof ArrayBuffer) {
    u8 = new Uint8Array(buffer);
  } else if (buffer instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(buffer))) {
    u8 = buffer;
  } else {
    throw new Error("decodeTableRepBinary: invalid input, expected ArrayBuffer or Uint8Array");
  }

  if (!isArrowIPC(u8)) {
    throw new Error("decodeTableRepBinary: invalid magic bytes (expected Apache Arrow IPC stream)");
  }
  if (u8.byteLength < 8) {
    throw new Error("decodeTableRepBinary: buffer too short (< 8 bytes)");
  }
  return arrowIPCToTableRep(u8);
}
