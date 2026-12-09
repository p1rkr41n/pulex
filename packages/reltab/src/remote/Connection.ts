import { ColumnStatsMap } from "../ColumnStats";
import {
  DataSourceConnection,
  DataSourceId,
  DataSourceNode,
  DataSourcePath,
  EvalQueryOptions,
  GetTableNameOptions,
} from "../DataSource";
import {
  deserializeTableRepJson,
  deserializeTableRepStr,
  QueryExp,
} from "../QueryExp";
import { Schema } from "../Schema";
import { Row, TableRep } from "../TableRep";
import { deserializeError } from "./errorUtils";
import { Result } from "./result";
import { TransportClient } from "./Transport";
import { safeJsonReplacer } from "../defs";
import {
  decodeTableRepBinary,
  isHybridBinary,
} from "./hybridProtocol";

export interface DbConnRunSqlQueryRequest {
  sqlQuery: string;
}

export const defaultEvalQueryOptions: EvalQueryOptions = {
  showQueries: false,
};

export interface DbConnEvalQueryRequest {
  queryStr: string; // JSON-encoded QueryExp
  offset: number | null;
  limit: number | null;
  options: EvalQueryOptions;
}

export interface DbConnRowCountRequest {
  queryStr: string; // JSON-encoded QueryExp
  options: EvalQueryOptions;
}

export interface DbConnGetTableSchemaRequest {
  tableName: string;
}

export interface DbConnGetColumnStatsMapRequest {
  queryStr: string; // JSON-encoded QueryExp
}

export interface DbConnGetChildrenRequest {
  path: DataSourcePath;
}

export interface DbConnGetTableNameRequest {
  path: DataSourcePath;
  forceReopen?: boolean;
  isBackground?: boolean;
}

export type EngineReq<T> = { engine: DataSourceId; req: T };

async function invokeDbFunction<T>(
  tconn: TransportClient,
  engine: DataSourceId,
  methodName: string,
  req: T
): Promise<Result<any>> {
  const ereq: EngineReq<T> = { engine, req };
  const retStr: any = await tconn.invoke(
    "DataSourceConnection." + methodName,
    JSON.stringify(ereq)
  );
  if (isHybridBinary(retStr)) {
    const tableRep = decodeTableRepBinary(retStr);
    return { status: "Ok", value: tableRep };
  }
  if (retStr && typeof retStr === "object" && (retStr as any).binary && (retStr as any).buffer) {
    const tableRep = decodeTableRepBinary((retStr as any).buffer);
    return { status: "Ok", value: tableRep };
  }
  let ret: any = retStr;
  if (typeof retStr === "string") {
    const trimmed = retStr.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        ret = deserializeTableRepStr(retStr);
      } catch {
        ret = retStr;
      }
    } else {
      ret = retStr;
    }
  }
  return ret;
}

export class RemoteDataSourceConnection implements DataSourceConnection {
  private tconn: TransportClient;
  readonly sourceId: DataSourceId;

  constructor(tconn: TransportClient, sourceId: DataSourceId) {
    this.tconn = tconn;
    this.sourceId = sourceId;
  }

  async getDisplayName(): Promise<string> {
    return "Pulex Remote DataSource";
  }

  async evalQuery(
    query: QueryExp,
    offset?: number,
    limit?: number,
    options?: EvalQueryOptions
  ): Promise<TableRep> {
    const payload = {
      engine: this.sourceId,
      queryStr: JSON.stringify(query, safeJsonReplacer),
      offset: offset != null ? offset : null,
      limit: limit != null ? limit : null,
      options: options ? options : defaultEvalQueryOptions,
    };
    if (
      this.tconn &&
      typeof (this.tconn as any).invokeBinary === "function"
    ) {
      try {
        const u8 = await (this.tconn as any).invokeBinary("evalQuery", payload);
        if (u8 && u8.byteLength > 0) {
          if (isHybridBinary(u8)) {
            return decodeTableRepBinary(u8);
          }
          const text = new TextDecoder().decode(u8);
          const parsed = deserializeTableRepStr(text) as any;
          const unwrapped = await decodeResult(parsed);
          if (unwrapped instanceof TableRep) {
            return unwrapped;
          }
          return deserializeTableRepJson(unwrapped);
        }
      } catch (err: any) {
        if (err && err.isEngineApplicationError) {
          throw err;
        }
        console.warn("[RemoteConnection] invokeBinary evalQuery failed, falling back:", err);
      }
    }
    const req: DbConnEvalQueryRequest = {
      queryStr: JSON.stringify(query, safeJsonReplacer),
      offset: offset != null ? offset : null,
      limit: limit != null ? limit : null,
      options: options ? options : defaultEvalQueryOptions,
    };
    const ret = await invokeDbFunction(
      this.tconn,
      this.sourceId,
      "evalQuery",
      req
    ).then(decodeResult);
    return ret;
  }

  async rowCount(query: QueryExp, options?: EvalQueryOptions): Promise<number> {
    const req: DbConnRowCountRequest = {
      queryStr: JSON.stringify(query, safeJsonReplacer),
      options: options ? options : defaultEvalQueryOptions,
    };
    const res: any = await invokeDbFunction(this.tconn, this.sourceId, "rowCount", req).then(
      decodeResult
    );
    return typeof res === "number" ? res : res?.rowCount ?? res;
  }

  async getTableSchema(tableName: string): Promise<Schema> {
    const req: DbConnGetTableSchemaRequest = { tableName };
    const res: any = await invokeDbFunction(
      this.tconn,
      this.sourceId,
      "getTableSchema",
      req
    ).then(decodeResult);
    if (res instanceof Schema) {
      return res;
    }
    return Schema.fromJSON(res);
  }

  async getColumnStatsMap(query: QueryExp): Promise<ColumnStatsMap> {
    const req: DbConnGetColumnStatsMapRequest = {
      queryStr: JSON.stringify(query, safeJsonReplacer),
    };
    return invokeDbFunction(
      this.tconn,
      this.sourceId,
      "getColumnStatsMap",
      req
    ).then(decodeResult);
  }

  async getRootNode(): Promise<DataSourceNode> {
    return invokeDbFunction(this.tconn, this.sourceId, "getRootNode", {}).then(
      decodeResult
    );
  }

  async getChildren(path: DataSourcePath): Promise<DataSourceNode[]> {
    const req: DbConnGetChildrenRequest = { path };
    return invokeDbFunction(this.tconn, this.sourceId, "getChildren", req).then(
      decodeResult
    );
  }

  async getTableName(
    path: DataSourcePath,
    options?: GetTableNameOptions
  ): Promise<string> {
    const req: DbConnGetTableNameRequest = {
      path,
      forceReopen: options?.forceReopen,
      isBackground: (options as any)?.isBackground === true,
    };
    return invokeDbFunction(
      this.tconn,
      this.sourceId,
      "getTableName",
      req
    ).then(decodeResult);
  }

  async runSqlQuery(sqlQuery: string): Promise<Row[]> {
    const req: DbConnRunSqlQueryRequest = { sqlQuery };
    return invokeDbFunction(
      this.tconn,
      this.sourceId,
      "runSqlQuery",
      req
    ).then(decodeResult);
  }
}

export interface ReltabConnection {
  connect(sourceId: DataSourceId): Promise<DataSourceConnection>;

  getDataSources(): Promise<DataSourceId[]>;
}

async function jsonInvoke(
  tconn: TransportClient,
  functionName: string,
  req: any
): Promise<any> {
  const reqStr = JSON.stringify(req, safeJsonReplacer);
  const retStr = await tconn.invoke(functionName, reqStr);
  let ret: any = retStr;
  if (typeof retStr === "string") {
    const trimmed = retStr.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        ret = JSON.parse(retStr);
      } catch {
        ret = retStr;
      }
    }
  }
  return ret;
}

async function decodeResult(res: any): Promise<any> {
  if (!res) return res;
  if (typeof res === "object" && res.status) {
    switch (res.status) {
      case "Ok":
        return res.value;
      case "Err":
        console.error("decodeResult: got error result: ", res);
        const errVal = deserializeError(res.errVal);
        throw errVal;
    }
  }
  return res;
}

export class RemoteReltabConnection implements ReltabConnection {
  private tconn: TransportClient;
  private activeConnections: Set<RemoteDataSourceConnection> = new Set();

  constructor(tconn: TransportClient) {
    this.tconn = tconn;
  }

  async connect(sourceId: DataSourceId): Promise<DataSourceConnection> {
    const conn = new RemoteDataSourceConnection(this.tconn, sourceId);
    this.activeConnections.add(conn);
    return conn;
  }

  async getDataSources(): Promise<DataSourceId[]> {
    const ret = (await jsonInvoke(this.tconn, "getDataSources", {}).then(
      decodeResult
    )) as any;
    return ret?.["dataSourceIds"] || ret;
  }
}
