import type { SQLDialect } from "./dialect";
import type { ColumnType, CoreColumnTypes, ColumnTypeMap } from "./ColumnType";

function escapeQuotes(s: string): string {
  return s.replace(/"/g, '""');
}

export abstract class BaseSQLDialect implements SQLDialect {
  abstract readonly dialectName: string;
  readonly requireSubqueryAlias: boolean = false;
  readonly allowNonConstExtend: boolean = false;

  quoteCol(cid: string): string {
    return '"' + escapeQuotes(cid) + '"';
  }

  ppAggNull(aggStr: string, subExpStr: string, expType: ColumnType): string {
    return "null";
  }

  abstract readonly coreColumnTypes: CoreColumnTypes;
  abstract columnTypes: ColumnTypeMap;
}
