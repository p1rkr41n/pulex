import {
  asString,
  BinValExp,
  cast,
  col,
  ColumnExtendExp,
  constVal,
  UnaryValExp,
} from "./defs";
import {
  BinRelExp,
  FilterExp,
  UnaryRelExp,
  OmniSearchRelExp,
} from "./FilterExp";
import {
  AggColSpec,
  ColumnExtendOptions,
  ColumnMapInfo,
  JoinType,
  QueryLeafDep,
  QueryRep,
} from "./QueryRep";
import { Schema } from "./Schema";
import { Row, TableRep } from "./TableRep";

export type QueryLeafDepsMap = Map<string, QueryLeafDep>;

// A QueryExp is the builder interface we export from reltab.
// The only things clients of the interface can do with a QueryExp are chain it
// to produce new queries, or pass it to functions like Connection.query()
export class QueryExp {
  expType: "QueryExp";
  private readonly _rep: QueryRep;

  constructor(rep: QueryRep) {
    this.expType = "QueryExp";
    this._rep = rep;
  }

  // operator chaining methods:
  project(cols: Array<string>): QueryExp {
    return new QueryExp({ operator: "project", cols, from: this._rep });
  }
  groupBy(cols: string[], aggs: AggColSpec[]): QueryExp {
    return new QueryExp({ operator: "groupBy", cols, aggs, from: this._rep });
  }

  filter(fexp: FilterExp): QueryExp {
    return new QueryExp({ operator: "filter", fexp, from: this._rep });
  }

  mapColumns(cmap: { [colName: string]: ColumnMapInfo }): QueryExp {
    return new QueryExp({ operator: "mapColumns", cmap, from: this._rep });
  }

  mapColumnsByIndex(cmap: { [colIndex: number]: ColumnMapInfo }): QueryExp {
    return new QueryExp({
      operator: "mapColumnsByIndex",
      cmap,
      from: this._rep,
    });
  }

  concat(qexp: QueryExp): QueryExp {
    return new QueryExp({
      operator: "concat",
      target: qexp._rep,
      from: this._rep,
    });
  }

  sort(keys: Array<[string, boolean]>): QueryExp {
    return new QueryExp({ operator: "sort", keys, from: this._rep });
  }

  // extend by adding a single column
  // TODO: Should probably use a distinct type from ColumnMapInfo where
  // type is mandatory:
  extend(
    colId: string,
    colExp: ColumnExtendExp,
    opts: ColumnExtendOptions = {}
  ): QueryExp {
    return new QueryExp({
      operator: "extend",
      colId,
      colExp,
      opts,
      from: this._rep,
    });
  }

  // join to another QueryExp
  join(
    rhs: QueryExp,
    on: string | Array<string>,
    joinType: JoinType = "LeftOuter"
  ): QueryExp {
    return new QueryExp({
      operator: "join",
      joinType,
      on,
      rhs: rhs._rep,
      lhs: this._rep,
    });
  }

  // distinct values of a column
  // just a degenerate groupBy:
  distinct(col: string): QueryExp {
    return this.groupBy([col], []);
  }

  getLeafDeps(): QueryLeafDepsMap {
    return queryGetLeafDeps(this._rep);
  }
}

const reviverMap = {
  ColRef: (v: any) => col(v.colName),
  ConstVal: (v: any) => constVal(v.val),
  AsString: (v: any) => asString(v.valExp),
  BinRelExp: (v: any) => new BinRelExp(v.op, v.lhs, v.rhs),
  UnaryRelExp: (v: any) => new UnaryRelExp(v.op, v.arg),
  OmniSearchRelExp: (v: any) => new OmniSearchRelExp(v.searchTerm, v.columns),
  FilterExp: (v: any) => new FilterExp(v.op, v.opArgs),
  QueryExp: (v: any) => new QueryExp(v._rep),
  CastExp: (v: any) => cast(v.subExp, v.asType),
  BinValExp: (v: any) => new BinValExp(v.op, v.lhs, v.rhs),
  UnaryValExp: (v: any) => new UnaryValExp(v.op, v.arg),
};

export const queryReviver = (key: string, val: any): any => {
  let retVal = val;

  if (val != null) {
    if (typeof val === "object") {
      const rf: (val: any) => any | undefined = (reviverMap as any)[
        val.expType
      ];

      if (rf) {
        retVal = rf(val);
      } else {
        if (val.hasOwnProperty("expType")) {
          // should probably throw...
          console.warn("*** no reviver found for expType ", val.expType);
        }
      }
    }
  }

  return retVal;
};

export const deserializeQueryReq = (jsonStr: string): any => {
  const rq = JSON.parse(jsonStr, queryReviver);
  return rq;
};

export const decodeRow = (schema: Schema, row: Row): Row => {
  const outRow: Row = {};
  for (const cid in row) {
    const colType = schema.columnType(cid);
    let colVal = row[cid];
    if (colType.kind === "integer" && typeof colVal === "string") {
      colVal = BigInt(colVal);
    }
    outRow[cid] = colVal;
  }
  return outRow;
};

export const decodeTableData = (schema: Schema, rowData: Row[]): TableRep => {
  let outRows: Row[] = [];
  for (const row of rowData) {
    outRows.push(decodeRow(schema, row));
  }
  return new TableRep(schema, outRows);
};

const tableRepReviver = (key: string, val: any): any => {
  let retVal = val;

  if (val == null) {
    return null;
  }
  if (key === "schema") {
    retVal = Schema.fromJSON(val);
  }
  if (typeof val === "object") {
    if (val.type === "Buffer" && val.data instanceof Array) {
      retVal = new Uint8Array(val.data);
    }
    if (val.hasOwnProperty("schema") && val.hasOwnProperty("rowData")) {
      retVal = decodeTableData(val.schema, val.rowData);
    }
  }
  return retVal;
};

export const deserializeTableRepStr = (jsonStr: string): any => {
  const rt = JSON.parse(jsonStr, tableRepReviver);
  return rt;
};

// deserialize already decoded JSON:
export const deserializeTableRepJson = (json: any): TableRep => {
  const schemaJson = json["schema"];
  const schema = Schema.fromJSON(schemaJson);
  const tableRep = new TableRep(schema, json.rowData);
  return tableRep;
};

// Create base of a query expression chain by starting with "table":
export const tableQuery = (tableName: string): QueryExp => {
  return new QueryExp({ operator: "table", tableName });
};

// Create base of a query expression chain by starting with a sql query:
export const sqlQuery = (sqlQuery: string): QueryExp => {
  return new QueryExp({ operator: "sql", sqlQuery });
};

/*
 * To get leaf dependencies, we'll accumulate leaf dependencies into a
 * map from the JSON encoding of the QueryLeafDep to the QueryLeafDep.
 * To form a set of QueryLeafDep, we'll just build a Set of the values
 * of this map.
 */
const queryGetLeafDepsAux = (acc: QueryLeafDepsMap, query: QueryRep) => {
  switch (query.operator) {
    case "sql":
    case "table":
      const key = JSON.stringify(query);
      if (!acc.has(key)) {
        acc.set(key, query);
      }
      break;
    case "project":
    case "groupBy":
    case "filter":
    case "mapColumns":
    case "mapColumnsByIndex":
    case "sort":
    case "extend":
      queryGetLeafDepsAux(acc, query.from);
      break;
    case "concat":
      queryGetLeafDepsAux(acc, query.from);
      queryGetLeafDepsAux(acc, query.target);
      break;
    case "join":
      queryGetLeafDepsAux(acc, query.lhs);
      queryGetLeafDepsAux(acc, query.rhs);
      break;
    default:
      const invalidQuery: never = query;
      throw new Error(
        "queryGetTables: No implementation for operator, query: " + query
      );
  }
};

const queryGetLeafDeps = (query: QueryRep): QueryLeafDepsMap => {
  const deps: QueryLeafDepsMap = new Map<string, QueryLeafDep>();
  queryGetLeafDepsAux(deps, query);
  return deps;
};
