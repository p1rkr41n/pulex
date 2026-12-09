/**
 * Minimal local connection stub retained for embedded TadViewerPane compatibility.
 * All query execution in Pulex v3.0.4 runs through RemoteReltabConnection and the Rust Tauri backend.
 */

import { ReltabConnection } from "./Connection";
import { DataSourceConnection, DataSourceId } from "../DataSource";

export async function getConnection(
  sourceId: DataSourceId
): Promise<DataSourceConnection> {
  throw new Error(
    `getConnection: local JS DataSourceProvider is not supported for '${sourceId.providerName}'; use RemoteReltabConnection.`
  );
}

export async function getDataSources(): Promise<DataSourceId[]> {
  return [];
}

export class LocalReltabConnection implements ReltabConnection {
  private static instance: LocalReltabConnection | null = null;
  private constructor() {}

  static getInstance(): LocalReltabConnection {
    if (!LocalReltabConnection.instance) {
      LocalReltabConnection.instance = new LocalReltabConnection();
    }
    return LocalReltabConnection.instance;
  }

  async connect(sourceId: DataSourceId): Promise<DataSourceConnection> {
    return getConnection(sourceId);
  }

  async getDataSources(): Promise<DataSourceId[]> {
    return getDataSources();
  }
}
