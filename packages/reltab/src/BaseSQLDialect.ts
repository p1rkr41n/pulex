import type { SQLDialect } from "./dialect";
import type { QueryRep } from "./QueryRep";
import type { SQLQueryAST, SQLSelectAST } from "./SQLQuery";
import type { ColumnType, CoreColumnTypes, ColumnTypeMap } from "./ColumnType";
import type { LeafSchemaMap } from "./TableRep";

function escapeQuotes(s: string): string {
  return s.replace(/"/g, '""');
}

export type QueryToSqlAstFn = (
  dialect: SQLDialect,
  tableMap: LeafSchemaMap,
  query: QueryRep
) => SQLQueryAST;

let registeredQueryToSqlAst: QueryToSqlAstFn | null = null;

export function registerQueryToSqlAst(fn: QueryToSqlAstFn): void {
  registeredQueryToSqlAst = fn;
}

function queryKey(query: QueryRep): string {
  return JSON.stringify(query, (_, v) =>
    typeof v === "bigint" ? v.toString() : v
  );
}

function fallbackLeafToSqlAST(
  tableMap: LeafSchemaMap,
  query: QueryRep
): SQLQueryAST {
  if (query.operator === "sql" || query.operator === "table") {
    const schema = tableMap[queryKey(query)];
    const selectCols = schema
      ? schema.columns.map((cid) => ({
          colExp: { expType: "ColRef" as const, colName: cid },
          colType: schema.columnType(cid),
        }))
      : [];
    const sel: SQLSelectAST = {
      selectCols,
      from:
        query.operator === "sql"
          ? `( ${query.sqlQuery} )`
          : query.tableName,
      groupBy: [],
      orderBy: [],
    };
    return { selectStmts: [sel] };
  }
  throw new Error(
    `BaseSQLDialect.queryToSql: QueryExp module must be loaded before compiling '${query.operator}' queries.`
  );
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

  queryToSql(
    tableMap: LeafSchemaMap,
    query: QueryRep,
    offset?: number,
    limit?: number
  ): SQLQueryAST {
    const ret = registeredQueryToSqlAst
      ? registeredQueryToSqlAst(this, tableMap, query)
      : fallbackLeafToSqlAST(tableMap, query);
    ret.offset = offset;
    ret.limit = limit;
    return ret;
  }

  abstract readonly coreColumnTypes: CoreColumnTypes;
  abstract columnTypes: ColumnTypeMap;
}
