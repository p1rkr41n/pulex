import * as Immutable from "immutable";
import { ViewState } from "./ViewState";
import * as reltab from "reltab";
import { DataSourcePath, DataSourceId } from "reltab";
import { Timer } from "./Timer";
import { Activity } from "./components/defs";
import { TabEntry, ClosedTabSnapshot } from "./tabManager";
/**
 * Immutable representation of application state
 */

export type ExportFormat = "csv" | "parquet" | "jsonl";

export interface ParquetExportOptions {
  compression: "uncompressed" | "snappy" | "gzip" | "zstd";
}

export const defaultParquetExportOptions: ParquetExportOptions = {
  compression: "snappy",
};

export interface IngestProgressInfo {
  isOpen: boolean;
  fileName: string;
  percent: number;
  speedMBs: number;
  etaSec: number;
  statusText: string;
}

export const defaultIngestProgressInfo: IngestProgressInfo = {
  isOpen: false,
  fileName: "",
  percent: 0,
  speedMBs: 0,
  etaSec: 0,
  statusText: "",
};

export interface ActiveLoadingFileInfo {
  isLoading: boolean;
  fileName: string;
  dsPath: DataSourcePath | null;
  percent: number;
  speedMBs?: number;
  etaSec?: number;
  statusText?: string;
  error?: string;
}

export const defaultActiveLoadingFileInfo: ActiveLoadingFileInfo = {
  isLoading: false,
  fileName: "",
  dsPath: null,
  percent: 0,
  speedMBs: 0,
  etaSec: 0,
  statusText: "",
  error: "",
};

export interface BackgroundToastItem {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  kind?: "info" | "success" | "warning" | "error" | "undo";
  createdAtMs: number;
}

export interface ExportJobItem {
  jobId: string;
  filePath: string;
  fileName: string;
  format: ExportFormat;
  stage: string;
  percent?: number;
  bytesWritten?: number;
  elapsedMs?: number;
  status: "running" | "completed" | "failed" | "cancelled";
  error?: string;
}

export interface AppStateProps {
  initialized: boolean; // Has main process initialization completed?

  windowTitle: string; // Usually just the active tab title or file name

  rtc: reltab.ReltabConnection | null;

  tabs: Immutable.List<TabEntry>;
  activeTabId: string | null;
  recentlyClosedTabs: Immutable.List<ClosedTabSnapshot>;

  viewState: ViewState | null;
  regexDialogOpen: boolean;
  parseTargetCol: string | null;
  commandPaletteOpen: boolean;
  exportBeginDialogOpen: boolean;
  exportProgressDialogOpen: boolean;
  exportFormat: ExportFormat;
  exportPath: string;
  exportPathBaseName: string;
  exportPercent: number;

  appLoadingTimer: Timer;
  activity: Activity;
  showRecordCount: boolean;
  ingestProgress: IngestProgressInfo;
  activeLoadingFile: ActiveLoadingFileInfo | null;
  backgroundToasts: Immutable.List<BackgroundToastItem>;
  activeExportJobs: Immutable.List<ExportJobItem>;
}

const defaultAppStateProps: AppStateProps = {
  initialized: false,
  windowTitle: "",
  rtc: null,
  tabs: Immutable.List<TabEntry>(),
  activeTabId: null,
  recentlyClosedTabs: Immutable.List<ClosedTabSnapshot>(),
  viewState: null,
  regexDialogOpen: false,
  parseTargetCol: null,
  commandPaletteOpen: false,
  exportBeginDialogOpen: false,
  exportProgressDialogOpen: false,
  exportFormat: "parquet",
  exportPath: "",
  exportPathBaseName: "",
  exportPercent: 0,
  appLoadingTimer: new Timer(),
  activity: "DataSource",
  showRecordCount: true,
  ingestProgress: defaultIngestProgressInfo,
  activeLoadingFile: null,
  backgroundToasts: Immutable.List<BackgroundToastItem>(),
  activeExportJobs: Immutable.List<ExportJobItem>(),
};

export class AppState extends Immutable.Record(defaultAppStateProps) {
  public readonly declare initialized: boolean; // Has main process initialization completed?

  public readonly declare windowTitle: string; // Usually just the active tab title or file name

  public readonly declare rtc: reltab.ReltabConnection;

  public readonly declare tabs: Immutable.List<TabEntry>;
  public readonly declare activeTabId: string | null;
  public readonly declare recentlyClosedTabs: Immutable.List<ClosedTabSnapshot>;

  public readonly declare viewState: ViewState | null;
  public readonly declare regexDialogOpen: boolean;
  public readonly declare parseTargetCol: string | null;
  public readonly declare commandPaletteOpen: boolean;
  public readonly declare exportBeginDialogOpen: boolean;
  public readonly declare exportProgressDialogOpen: boolean;
  public readonly declare exportFormat: ExportFormat;
  public readonly declare exportPath: string;
  public readonly declare exportPathBaseName: string;
  public readonly declare exportPercent: number;
  public readonly declare appLoadingTimer: Timer;
  public readonly declare activity: Activity;
  public readonly declare showRecordCount: boolean;
  public readonly declare ingestProgress: IngestProgressInfo;
  public readonly declare activeLoadingFile: ActiveLoadingFileInfo | null;
  public readonly declare backgroundToasts: Immutable.List<BackgroundToastItem>;
  public readonly declare activeExportJobs: Immutable.List<ExportJobItem>;
}

