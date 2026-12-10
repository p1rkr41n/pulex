import "./bootstrapErrorTrap";

// Global BigInt serialization polyfill for Arrow / DuckDB query payload serialization
try {
  if (
    typeof BigInt !== "undefined" &&
    Object.isExtensible(BigInt.prototype) &&
    !(BigInt.prototype as any).toJSON
  ) {
    (BigInt.prototype as any).toJSON = function () {
      const num = Number(this);
      return Number.isSafeInteger(num) ? num : this.toString();
    };
  }
} catch { }

// Global Console Interceptor & Lossless Queued Buffer for comprehensive Pulex diagnostics
interface QueuedLogEntry {
  level: string;
  message: string;
  details?: string | null;
  timestamp: number;
}

const rawConsoleLog = typeof console !== "undefined" ? console.log : () => { };
const rawConsoleWarn = typeof console !== "undefined" ? console.warn : () => { };
const rawConsoleError = typeof console !== "undefined" ? console.error : () => { };
const rawConsoleInfo = typeof console !== "undefined" ? console.info : () => { };
const rawConsoleDebug = typeof console !== "undefined" ? console.debug : () => { };

let isForwarding = false;
let isLoggingReentrant = false;
const logBuffer: QueuedLogEntry[] = [];
let bufferTimer: any = null;

function flushLogBuffer() {
  if (bufferTimer) {
    clearTimeout(bufferTimer);
    bufferTimer = null;
  }
  if (logBuffer.length === 0 || isForwarding) return;
  if (typeof window !== "undefined" && (window as any).__TAURI__?.core?.invoke) {
    const entriesToSend = logBuffer.splice(0, Math.min(logBuffer.length, 100));
    isForwarding = true;
    (window as any).__TAURI__.core
      .invoke("toad:log", { entries: entriesToSend })
      .catch(() => { })
      .finally(() => {
        isForwarding = false;
        if (logBuffer.length > 0) {
          flushLogBuffer();
        }
      });
  } else {
    if (logBuffer.length > 2000) {
      logBuffer.splice(0, logBuffer.length - 2000);
    }
  }
}

function forwardLogToBackend(level: string, message: string, details?: any) {
  try {
    const strDetails = details
      ? typeof details === "string"
        ? details
        : JSON.stringify(details)
      : null;

    const entry: QueuedLogEntry = {
      level,
      message,
      details: strDetails,
      timestamp: Date.now(),
    };

    logBuffer.push(entry);

    if (level === "error" || level === "warn") {
      flushLogBuffer();
    } else {
      if (logBuffer.length >= 25) {
        flushLogBuffer();
      } else if (!bufferTimer) {
        bufferTimer = setTimeout(flushLogBuffer, 50);
      }
    }
  } catch { }
}

function formatConsoleArgs(args: any[]): { message: string; details?: any } {
  if (!args || args.length === 0) return { message: "" };
  const parts: string[] = [];
  let details: any = null;
  for (const arg of args) {
    if (arg instanceof Error) {
      parts.push(arg.message || String(arg));
      details = { stack: arg.stack, ...(details || {}) };
    } else if (typeof arg === "object" && arg !== null) {
      try {
        parts.push(JSON.stringify(arg));
      } catch {
        parts.push(String(arg));
      }
    } else {
      parts.push(String(arg));
    }
  }
  return { message: parts.join(" "), details };
}

if (typeof console !== "undefined") {
  console.log = function (...args: any[]) {
    rawConsoleLog.apply(console, args);
    if (!isLoggingReentrant) {
      isLoggingReentrant = true;
      try {
        const { message, details } = formatConsoleArgs(args);
        forwardLogToBackend("info", message, details);
      } finally {
        isLoggingReentrant = false;
      }
    }
  };
  console.info = function (...args: any[]) {
    rawConsoleInfo.apply(console, args);
    if (!isLoggingReentrant) {
      isLoggingReentrant = true;
      try {
        const { message, details } = formatConsoleArgs(args);
        forwardLogToBackend("info", message, details);
      } finally {
        isLoggingReentrant = false;
      }
    }
  };
  console.warn = function (...args: any[]) {
    rawConsoleWarn.apply(console, args);
    if (!isLoggingReentrant) {
      isLoggingReentrant = true;
      try {
        const { message, details } = formatConsoleArgs(args);
        forwardLogToBackend("warn", message, details);
      } finally {
        isLoggingReentrant = false;
      }
    }
  };
  console.error = function (...args: any[]) {
    rawConsoleError.apply(console, args);
    if (!isLoggingReentrant) {
      isLoggingReentrant = true;
      try {
        const { message, details } = formatConsoleArgs(args);
        forwardLogToBackend("error", message, details);
      } finally {
        isLoggingReentrant = false;
      }
    }
  };
  console.debug = function (...args: any[]) {
    rawConsoleDebug.apply(console, args);
    if (!isLoggingReentrant) {
      isLoggingReentrant = true;
      try {
        const { message, details } = formatConsoleArgs(args);
        forwardLogToBackend("debug", message, details);
      } finally {
        isLoggingReentrant = false;
      }
    }
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("error", (e) => {
    rawConsoleError("[UNCAUGHT-WINDOW-ERROR]", e.message, e.error?.stack);
    forwardLogToBackend("error", `[UNCAUGHT-WINDOW-ERROR] ${e.message}`, {
      stack: e.error?.stack,
      filename: e.filename,
      lineno: e.lineno,
      colno: e.colno,
    });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const msg = e.reason?.message || String(e.reason);
    rawConsoleError("[UNCAUGHT-PROMISE-REJECTION]", msg, e.reason?.stack);
    forwardLogToBackend("error", `[UNCAUGHT-PROMISE-REJECTION] ${msg}`, {
      stack: e.reason?.stack,
    });
  });
}

import React from "react";
import ReactDOM from "react-dom/client";
import { mkRef, refContainer, mutableGet, StateRef } from "oneref";
import log from "loglevel";
import { RemoteReltabConnection } from "reltab";
import { getHostBridge, setHostBridge, TauriHostAdapter } from "host-bridge";
import { Intent } from "@blueprintjs/core";

import "./toadviewer";
import {
  AppPane,
  AppPaneBaseProps,
  ExportFormat,
  ParquetExportOptions,
  MultipleLoadingManager,
  ProjectWorkspaceManager,
  PivotRequester,
  setAutoSortMaxRows,
  AppState,
  actions,
  initAppState,
} from "./toadviewer";
import { getAppToaster } from "./appToaster";
import {
  getBaseFileName,
  ingestAndOpenPaths,
  openFirstDataset,
} from "./appCommands";

export function resolveSingleInstanceArgs(args: string[], cwd?: string): string[] {
  if (!Array.isArray(args)) {
    return [];
  }

  const rawCwd = typeof cwd === "string" ? cwd.trim() : "";
  const sep = rawCwd.includes("\\") ? "\\" : "/";
  let baseCwd = "";
  if (rawCwd.length > 0) {
    if (/^[A-Za-z]:[\\/]+$/.test(rawCwd)) {
      baseCwd = rawCwd.slice(0, 2) + sep;
    } else if (rawCwd === "/") {
      baseCwd = "/";
    } else {
      baseCwd = rawCwd.replace(/[\\/]+$/, "");
    }
  }

  const resolved: string[] = [];
  for (const item of args.slice(1)) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.startsWith("-")) continue;

    const isAbsolute =
      /^[A-Za-z]:[\\/]/.test(trimmed) ||
      /^[A-Za-z]:/.test(trimmed) ||
      /^(\\\\|\/\/)/.test(trimmed) ||
      trimmed.startsWith("/");

    if (isAbsolute || !baseCwd) {
      resolved.push(trimmed);
      continue;
    }

    const rel = trimmed.replace(/^(?:\.[\\/])+/, "");
    if (!rel) continue;
    const joined =
      baseCwd.endsWith("/") || baseCwd.endsWith("\\")
        ? `${baseCwd}${rel}`
        : `${baseCwd}${sep}${rel}`;
    resolved.push(joined);
  }

  return resolved;
}

async function bootstrap() {
  log.setLevel(log.levels.TRACE);
  forwardLogToBackend("info", "Pulex Desktop Frontend bootstrap started");

  const bridge =
    typeof window !== "undefined" && (window as any).__TAURI__
      ? new TauriHostAdapter()
      : getHostBridge();
  setHostBridge(bridge);

  const appState = new AppState();
  const stateRef = mkRef(appState);
  const [App] = refContainer<AppState, AppPaneBaseProps>(stateRef, AppPane);

  try {
    await bridge.invoke("toad:init_main").catch(() => { });
    try {
      const cfg = await bridge.getConfig();
      if (cfg && cfg.general) {
        if (cfg.general.page_size) {
          actions.setDefaultPageSize(Number(cfg.general.page_size));
        }
        if (typeof cfg.general.auto_sort_max_rows === "number") {
          setAutoSortMaxRows(cfg.general.auto_sort_max_rows);
        }
        MultipleLoadingManager.getInstance().setConfig({
          maxConcurrentFiles: cfg.general.max_concurrent_files,
          maxConcurrentGB: cfg.general.max_concurrent_gb,
        });
      }
    } catch (e) {
      log.warn("Could not load Pulex config in renderer:", e);
    }

    const rtc = new RemoteReltabConnection(bridge);
    await initAppState(rtc, stateRef);
    const _pivotRequester = new PivotRequester(stateRef);

    const openURL = (_url: string) => {
      // Plain-text URL safe mode: never launch external browser from grid cell clicks
    };

    const appClipboard = {
      writeText: (text: string) => bridge.copyToClipboard(text),
    };

    // Event bridges for forensics & workspace
    const onIngestProgressEvent = (payload: any) => {
      MultipleLoadingManager.getInstance().handleIngestProgress(payload, stateRef);
      if (
        payload &&
        (payload.status === "READY" ||
          payload.status === "FAILED" ||
          payload.status === "CANCELLED")
      ) {
        ProjectWorkspaceManager.getInstance().notify();
      }
    };
    bridge.onEvent("toad:ingest-progress", onIngestProgressEvent);
    bridge.onEvent("toad-ingest-progress", onIngestProgressEvent);
    bridge.onEvent("project:workspaceChanged", () => {
      ProjectWorkspaceManager.getInstance().notify();
    });
    bridge.onEvent("cache:invalidate", (payload: any) => {
      MultipleLoadingManager.getInstance().clearFirstPageCache(payload?.sourcePath);
    });

    const forwardExportEvent = (
      status: "running" | "completed" | "failed" | "cancelled",
      defaultStage: string
    ) => (payload: any) => {
      if (!payload) return;
      const jobId = payload.jobId || payload.id;
      if (!jobId) return;
      const upsert = (actions as any).upsertExportJob;
      if (typeof upsert === "function") {
        upsert(
          {
            jobId,
            filePath: payload.filePath || payload.path || "",
            fileName: payload.fileName,
            format: payload.format,
            stage: payload.stage || defaultStage,
            percent:
              typeof payload.percent === "number"
                ? payload.percent
                : status === "completed"
                  ? 100
                  : undefined,
            bytesWritten: payload.bytesWritten,
            elapsedMs: payload.elapsedMs,
            status,
            error: payload.error || payload.message,
          },
          stateRef
        );
      }
    };
    bridge.onEvent("export:started", forwardExportEvent("running", "Exporting..."));
    bridge.onEvent("export:progress", forwardExportEvent("running", "Writing rows..."));
    bridge.onEvent("export:completed", forwardExportEvent("completed", "Completed"));
    bridge.onEvent("export:failed", forwardExportEvent("failed", "Export failed"));
    bridge.onEvent("export:cancelled", forwardExportEvent("cancelled", "Export cancelled"));

    // =========================================================================
    // Single Deduplicated Native Drag-and-Drop Listener
    // =========================================================================
    let lastDropSig = "";
    let lastDropTime = 0;

    const onDropPayload = (payload: any) => {
      let paths: string[] = [];
      if (Array.isArray(payload)) {
        paths = payload;
      } else if (payload && Array.isArray(payload.paths)) {
        paths = payload.paths;
      }
      if (paths.length === 0) return;

      const now = Date.now();
      const sig = paths.join("|");
      if (sig === lastDropSig && now - lastDropTime < 350) {
        return;
      }
      lastDropSig = sig;
      lastDropTime = now;
      void ingestAndOpenPaths(paths, stateRef);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("dragover", (e) => e.preventDefault(), false);
      window.addEventListener("drop", (e) => e.preventDefault(), false);

      const emitNativeDragState = (active: boolean) => {
        try {
          if (typeof CustomEvent === "function") {
            window.dispatchEvent(
              new CustomEvent("pulex:native-drag-state", { detail: { active } })
            );
          }
        } catch { }
      };

      const bindFallbackDragDrop = () => {
        try {
          bridge.onEvent("tauri://drag-drop", (payload: any) => {
            emitNativeDragState(false);
            onDropPayload(payload);
          });
        } catch { }
      };

      if ((window as any).__TAURI__) {
        import("@tauri-apps/api/webviewWindow")
          .then(async ({ getCurrentWebviewWindow }) => {
            const win = getCurrentWebviewWindow();
            if (win && typeof win.onDragDropEvent === "function") {
              await win.onDragDropEvent((event) => {
                const evType = event?.payload?.type;
                if (evType === "enter" || evType === "over") {
                  emitNativeDragState(true);
                } else if (evType === "leave") {
                  emitNativeDragState(false);
                } else if (evType === "drop") {
                  emitNativeDragState(false);
                  onDropPayload((event.payload as any).paths);
                }
              });
            } else {
              bindFallbackDragDrop();
            }
          })
          .catch(() => {
            bindFallbackDragDrop();
          });
      } else {
        bindFallbackDragDrop();
      }
    }

    // =========================================================================
    // Single-Instance Forwarding & Startup CLI / Secondary Window Launch
    // =========================================================================
    bridge.onEvent("toad:single-instance-open", (payload: any) => {
      const argList: string[] = Array.isArray(payload?.args)
        ? payload.args
        : Array.isArray(payload)
          ? payload
          : [];
      const resolvedPaths = resolveSingleInstanceArgs(argList, payload?.cwd);
      if (resolvedPaths.length > 0) {
        void ingestAndOpenPaths(resolvedPaths, stateRef);
      }
    });

    (async () => {
      try {
        if (typeof window !== "undefined" && window.location?.search) {
          const params = new URLSearchParams(window.location.search);
          const openFileParam = params.get("openFile");
          if (openFileParam) {
            await openFirstDataset(openFileParam, stateRef);
            return;
          }
        }
        const startupRes: any = await bridge.invoke("toad:get_startup_args", {});
        const startupPaths: string[] = Array.isArray(startupRes?.files)
          ? startupRes.files
          : Array.isArray(startupRes?.args)
            ? startupRes.args.filter((a: any) => typeof a === "string" && !a.startsWith("-"))
            : [];
        if (startupPaths.length > 0) {
          await ingestAndOpenPaths(startupPaths, stateRef);
        }
      } catch { }
    })();

    // =========================================================================
    // Export Path Browse & File Export Handlers
    // =========================================================================
    const handleBrowseExportPath = async (exportFormat: ExportFormat) => {
      try {
        const st = mutableGet(stateRef);
        const rawSrc = (st.viewState?.dsPath?.sourceId as any)?.resourceId || "export";
        const stem = getBaseFileName(String(rawSrc)).replace(/\.[^.]+$/, "") || "export";
        const res: any = await bridge.invoke("toad:browse_export_path", {
          title: "Export filtered data",
          exportFormat,
          defaultFileName: `${stem}.${exportFormat}`,
          defaultName: `${stem}.${exportFormat}`,
        });
        if (res && !res.canceled && res.filePath) {
          actions.setExportPath(String(res.filePath), stateRef);
        }
      } catch (err) {
        console.error("[main.tsx] Error browsing export path:", err);
      }
    };

    const handleExportFile = (
      exportFormat: ExportFormat,
      exportPath: string,
      parquetExportOptions: ParquetExportOptions
    ) => {
      if (!exportPath) return;
      if (typeof (actions as any).startBackgroundExportJob === "function") {
        (actions as any).startBackgroundExportJob(
          {
            exportFormat,
            exportPath,
            parquetExportOptions,
          },
          stateRef
        );
        return;
      }
      const st = mutableGet(stateRef);
      const vs = st.viewState;
      const queryObj = vs?.queryView?.query || vs?.baseQuery;
      if (!queryObj) {
        throw new Error("No active dataset view available to export.");
      }
      const jobId = `exp_${Date.now().toString(36)}`;
      void bridge
        .invoke("toad:export_file", {
          jobId,
          filePath: exportPath,
          exportPath,
          format: exportFormat,
          exportFormat,
          query: queryObj,
          viewRequest: vs?.queryView?.viewRequest ?? null,
          parquetExportOptions,
        })
        .catch((err: any) => {
          const msg = err?.message || String(err);
          console.error("[main.tsx] Export failed:", msg);
        });
    };

    const container =
      document.getElementById("app") || document.getElementById("root");
    if (container) {
      const root = ReactDOM.createRoot(container);
      root.render(
        <React.StrictMode>
          <App
            clipboard={appClipboard}
            openURL={openURL}
            embedded={false}
            onBrowseExportPath={handleBrowseExportPath}
            onExportFile={handleExportFile}
          />
        </React.StrictMode>
      );
    }
  } catch (err: any) {
    console.error("[BOOTSTRAP ERROR]", err);
  }
}

bootstrap();

export default bootstrap;
