/**
 * Hierarchical organization of data sources.
 */

import { QueryExp } from "./QueryExp";
import { Schema } from "./Schema";

import { Row, TableRep } from "./TableRep";
import { ColumnStatsMap } from "./ColumnStats";

export type DataSourceKind =
  | "DataSource"
  | "Database"
  | "Dataset"
  | "Table"
  | "Directory"
  | "File";

// Static registry of globally unique DataSourceProvider names:
export type DataSourceProviderName =
  | "aws-athena"
  | "bigquery"
  | "duckdb"
  | "sqlite"
  | "snowflake"
  | "localfs"
  | "motherduck";

export interface DataSourceId {
  providerName: DataSourceProviderName;
  resourceId: string; // A provider-specific string to identify the data source (':memory', path to a directory or file, etc)
}

export interface DataSourcePath {
  sourceId: DataSourceId;
  path: string[];
}

export interface DataSourceNode {
  id: string; // component of DataSourcePath.path, or fully qualified name for leaf nodes
  kind: DataSourceKind;
  displayName: string;
  description?: string;
  isContainer: boolean; // true iff this node can have children
  fileSizeBytes?: number;
}

export interface GetTableNameOptions {
  forceReopen?: boolean;
  isBackground?: boolean;
}

export interface EvalQueryOptions {
  showQueries?: boolean;
}

export type CacheValidityStatus =
  | "VALID"
  | "MODIFIED"
  | "CORRUPTED"
  | "UNPROCESSED";

/**
 * A local or remote connection to a data source.
 */
export interface DataSourceConnection {
  readonly sourceId: DataSourceId;

  evalQuery(
    query: QueryExp,
    offset?: number,
    limit?: number,
    options?: EvalQueryOptions
  ): Promise<TableRep>;
  rowCount(query: QueryExp, options?: EvalQueryOptions): Promise<number>;

  getTableSchema(tableName: string): Promise<Schema>;

  getColumnStatsMap(query: QueryExp): Promise<ColumnStatsMap>;

  getRootNode(): Promise<DataSourceNode>;
  getChildren(path: DataSourcePath): Promise<DataSourceNode[]>;

  // Get a table name that can be used in queries:
  getTableName(path: DataSourcePath, options?: GetTableNameOptions): Promise<string>;

  // display name for this connection
  getDisplayName(): Promise<string>;

  // Direct SQL execution for views and custom transformations
  runSqlQuery(sqlQuery: string): Promise<Row[]>;

  // Double-Valid Parquet Ledger check (fast synchronous check)
  isCacheReady?(path: DataSourcePath): boolean;
  getCacheStatus?(path: DataSourcePath): CacheValidityStatus;
}

export interface DataSourceProvider {
  readonly providerName: DataSourceProviderName;
  connect(resourceId: string): Promise<DataSourceConnection>;
}
