import * as React from "react";
import * as Immutable from "immutable";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ProgressBar } from "@blueprintjs/core";
import { getHostBridge } from "host-bridge";
import { StateRef } from "oneref";
import { AppState, BackgroundToastItem, ExportJobItem } from "../AppState";
import * as actions from "../actions";
import { MultipleLoadingManager } from "../MultipleLoadingManager";
import { isModalDialogOpen } from "../keyboardNav";

export interface PushUndoToastOptions {
  id?: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  kind?: "info" | "success" | "warning" | "error" | "undo";
}

type LocalToastListener = (toast: BackgroundToastItem) => void;
const localToastListeners = new Set<LocalToastListener>();
let localToastSeq = 0;

export function pushUndoToast(opts: PushUndoToastOptions): string {
  const id =
    opts.id || `pulex_toast_${++localToastSeq}_${Date.now().toString(36)}`;
  const item: BackgroundToastItem = {
    id,
    message: opts.message,
    actionLabel: opts.actionLabel ?? (opts.onAction ? "Undo" : undefined),
    onAction: opts.onAction,
    kind: opts.kind ?? (opts.onAction ? "undo" : "info"),
    createdAtMs: Date.now(),
  };
  for (const listener of localToastListeners) {
    try {
      listener(item);
    } catch {
      // ignore listener errors
    }
  }
  return id;
}

export interface IngestJobCardState {
  fileName: string;
  filePath?: string;
  percent: number;
  statusText?: string;
  active: boolean;
}

export interface BackgroundJobStackProps {
  appState?: AppState;
  stateRef?: StateRef<AppState>;
  onRetryExport?: (job: ExportJobItem) => void;
}

function invokeHostCommand(cmd: string, args: Record<string, unknown>): void {
  try {
    const bridge: any = getHostBridge();
    if (bridge && typeof bridge.invoke === "function") {
      Promise.resolve(bridge.invoke(cmd, args)).catch(() => {});
    }
  } catch {
    // ignore in headless test shim
  }
}

function isActionableToast(item: BackgroundToastItem): boolean {
  if (typeof item.onAction === "function" || Boolean(item.actionLabel)) {
    return true;
  }
  const msg = (item.message || "").toLowerCase();
  return (
    msg.includes("undo") ||
    msg.includes("retry export") ||
    msg.includes("reveal in folder") ||
    msg.includes("open folder")
  );
}

function formatByteCount(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return "";
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isTerminalExportStatus(status?: ExportJobItem["status"]): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function mergeExportJobRecord(
  base: ExportJobItem,
  incoming: ExportJobItem
): ExportJobItem {
  const baseTerminal = isTerminalExportStatus(base.status);
  const incomingTerminal = isTerminalExportStatus(incoming.status);
  const preferIncoming =
    incomingTerminal ||
    (!baseTerminal &&
      ((incoming.bytesWritten ?? 0) >= (base.bytesWritten ?? 0) ||
        (incoming.percent ?? 0) >= (base.percent ?? 0)));

  const winner = preferIncoming ? incoming : base;
  const fallback = preferIncoming ? base : incoming;
  return {
    ...fallback,
    ...winner,
    filePath: winner.filePath || fallback.filePath,
    fileName: winner.fileName || fallback.fileName,
    format: winner.format || fallback.format,
    bytesWritten:
      typeof winner.bytesWritten === "number"
        ? winner.bytesWritten
        : fallback.bytesWritten,
    elapsedMs:
      typeof winner.elapsedMs === "number" ? winner.elapsedMs : fallback.elapsedMs,
    percent:
      typeof winner.percent === "number" ? winner.percent : fallback.percent,
    error: winner.error || fallback.error,
  };
}

export const BackgroundJobStack: React.FC<BackgroundJobStackProps> = ({
  appState,
  stateRef,
  onRetryExport,
}) => {
  const [localToasts, setLocalToasts] = useState<BackgroundToastItem[]>([]);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [exportJobs, setExportJobs] = useState<ExportJobItem[]>([]);
  const [ingestJob, setIngestJob] = useState<IngestJobCardState | null>(null);
  const [paused, setPaused] = useState<boolean>(false);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const upsertExportJob = useCallback((patch: Partial<ExportJobItem> & { jobId?: string }) => {
    const jobId = patch.jobId || `export_${Date.now().toString(36)}`;
    if (patch.status === "running") {
      setDismissedIds((prev) => {
        if (!prev.has(jobId)) return prev;
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    }
    setExportJobs((prev) => {
      const idx = prev.findIndex((j) => j.jobId === jobId);
      if (idx === -1) {
        const nextItem: ExportJobItem = {
          jobId,
          filePath: patch.filePath || "",
          fileName:
            patch.fileName ||
            (patch.filePath ? patch.filePath.split(/[\\/]/).pop() || "export" : "export"),
          format: patch.format || "csv",
          stage: patch.stage || "Preparing export...",
          percent: typeof patch.percent === "number" ? patch.percent : 0,
          bytesWritten: patch.bytesWritten,
          elapsedMs: patch.elapsedMs,
          status: patch.status || "running",
          error: patch.error,
        };
        return [...prev, nextItem];
      }
      const next = [...prev];
      const cur = next[idx];
      const nextStatus =
        isTerminalExportStatus(cur.status) && patch.status === "running"
          ? cur.status
          : patch.status ?? cur.status;
      next[idx] = {
        ...cur,
        ...patch,
        jobId,
        filePath: patch.filePath || cur.filePath,
        fileName: patch.fileName || cur.fileName,
        format: patch.format || cur.format,
        status: nextStatus,
      };
      return next;
    });
  }, []);

  // Subscribe to imperative pushUndoToast + window custom event "pulex:push-undo-toast"
  useEffect(() => {
    const handleToast = (toast: BackgroundToastItem) => {
      setLocalToasts((prev) => {
        const filtered = prev.filter((t) => t.id !== toast.id);
        return [...filtered, toast].slice(-5);
      });
    };
    localToastListeners.add(handleToast);

    const onWindowToast = (ev: Event) => {
      const ce = ev as CustomEvent<BackgroundToastItem>;
      if (ce && ce.detail && ce.detail.message) {
        handleToast({
          id: ce.detail.id || `evt_${Date.now().toString(36)}`,
          message: ce.detail.message,
          actionLabel: ce.detail.actionLabel,
          onAction: ce.detail.onAction,
          kind: ce.detail.kind || "undo",
          createdAtMs: ce.detail.createdAtMs || Date.now(),
        });
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pulex:push-undo-toast", onWindowToast);
    }
    return () => {
      localToastListeners.delete(handleToast);
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("pulex:push-undo-toast", onWindowToast);
      }
    };
  }, []);

  // Subscribe to export:* and toad:ingest-progress events via host bridge + window
  useEffect(() => {
    const onExportStarted = (payload: any) => {
      if (!payload) return;
      upsertExportJob({
        jobId: payload.jobId || payload.id,
        filePath: payload.filePath || payload.path || "",
        fileName: payload.fileName,
        format: payload.format || "csv",
        stage: payload.stage || "Exporting...",
        percent: typeof payload.percent === "number" ? payload.percent : 0,
        status: "running",
      });
    };
    const onExportProgress = (payload: any) => {
      if (!payload) return;
      upsertExportJob({
        jobId: payload.jobId || payload.id,
        filePath: payload.filePath || payload.path,
        stage: payload.stage || "Writing rows...",
        percent: typeof payload.percent === "number" ? payload.percent : undefined,
        bytesWritten: payload.bytesWritten,
        elapsedMs: payload.elapsedMs,
        status: "running",
      });
    };
    const onExportCompleted = (payload: any) => {
      if (!payload) return;
      upsertExportJob({
        jobId: payload.jobId || payload.id,
        filePath: payload.filePath || payload.path || "",
        fileName: payload.fileName,
        format: payload.format,
        stage: "Completed",
        percent: 100,
        elapsedMs: payload.elapsedMs,
        status: "completed",
      });
    };
    const onExportFailed = (payload: any) => {
      if (!payload) return;
      upsertExportJob({
        jobId: payload.jobId || payload.id,
        filePath: payload.filePath || payload.path,
        stage: "Export failed",
        status: "failed",
        error: payload.error || payload.message || "Unknown export error",
      });
    };
    const onExportCancelled = (payload: any) => {
      if (!payload) return;
      upsertExportJob({
        jobId: payload.jobId || payload.id,
        stage: "Export cancelled",
        status: "cancelled",
      });
    };
    const onIngestProgress = (payload: any) => {
      if (!payload) return;
      const done =
        payload.status === "READY" ||
        payload.status === "COMPLETED" ||
        payload.done === true ||
        (typeof payload.percent === "number" && payload.percent >= 100 && payload.isOpen === false);
      if (done) {
        setIngestJob(null);
      } else {
        setIngestJob({
          fileName: payload.fileName || "Ingesting file...",
          filePath: payload.filePath,
          percent: typeof payload.percent === "number" ? payload.percent : 0,
          statusText: payload.statusText || "Indexing...",
          active: true,
        });
      }
    };

    const unsubs: Array<() => void> = [];
    try {
      const bridge: any = getHostBridge();
      if (bridge && typeof bridge.onEvent === "function") {
        const reg = (ev: string, fn: (p: any) => void) => {
          const off = bridge.onEvent(ev, fn);
          if (typeof off === "function") unsubs.push(off);
        };
        reg("export:started", onExportStarted);
        reg("export:progress", onExportProgress);
        reg("export:completed", onExportCompleted);
        reg("export:failed", onExportFailed);
        reg("export:cancelled", onExportCancelled);
        reg("toad:ingest-progress", onIngestProgress);
      }
    } catch {
      // ignore in headless test shim
    }

    const winHandlers: Array<[string, EventListener]> = [
      ["export:started", (e) => onExportStarted((e as CustomEvent).detail)],
      ["export:progress", (e) => onExportProgress((e as CustomEvent).detail)],
      ["export:completed", (e) => onExportCompleted((e as CustomEvent).detail)],
      ["export:failed", (e) => onExportFailed((e as CustomEvent).detail)],
      ["export:cancelled", (e) => onExportCancelled((e as CustomEvent).detail)],
      ["toad:ingest-progress", (e) => onIngestProgress((e as CustomEvent).detail)],
    ];
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      for (const [name, fn] of winHandlers) {
        window.addEventListener(name, fn);
      }
    }

    return () => {
      for (const off of unsubs) {
        try {
          off();
        } catch {
          // ignore
        }
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        for (const [name, fn] of winHandlers) {
          window.removeEventListener(name, fn);
        }
      }
    };
  }, [upsertExportJob]);

  const stateToasts: BackgroundToastItem[] =
    appState && Immutable.List.isList(appState.backgroundToasts)
      ? appState.backgroundToasts.toArray()
      : [];

  const mergedToasts: BackgroundToastItem[] = [];
  const seenIds = new Set<string>();
  for (const t of [...stateToasts, ...localToasts]) {
    if (!t || dismissedIds.has(t.id) || seenIds.has(t.id)) continue;
    seenIds.add(t.id);
    mergedToasts.push(t);
  }

  const stateExportJobs: ExportJobItem[] =
    appState && Immutable.List.isList(appState.activeExportJobs)
      ? appState.activeExportJobs.toArray()
      : [];
  const mergedExportMap = new Map<string, ExportJobItem>();
  for (const job of [...stateExportJobs, ...exportJobs]) {
    if (!job || dismissedIds.has(job.jobId)) continue;
    const existing = mergedExportMap.get(job.jobId);
    mergedExportMap.set(
      job.jobId,
      existing ? mergeExportJobRecord(existing, job) : job
    );
  }
  const mergedExportJobs: ExportJobItem[] = Array.from(mergedExportMap.values());

  const activeIngest: IngestJobCardState | null =
    ingestJob && ingestJob.active
      ? ingestJob
      : appState?.ingestProgress?.isOpen
      ? {
          fileName: appState.ingestProgress.fileName || "Ingesting log...",
          percent: appState.ingestProgress.percent ?? 0,
          statusText: appState.ingestProgress.statusText || "Indexing...",
          active: true,
        }
      : null;

  const dismissToast = useCallback(
    (toastId: string) => {
      setLocalToasts((prev) => prev.filter((t) => t.id !== toastId));
      setDismissedIds((prev) => {
        const next = new Set(prev);
        next.add(toastId);
        return next;
      });
      if (stateRef) {
        try {
          actions.dismissBackgroundToast(toastId, stateRef);
        } catch {
          // ignore in minimal mocks
        }
      }
    },
    [stateRef]
  );

  const dismissExportJob = useCallback(
    (jobId: string) => {
      setExportJobs((prev) => prev.filter((j) => j.jobId !== jobId));
      setDismissedIds((prev) => {
        const next = new Set(prev);
        next.add(jobId);
        return next;
      });
      if (stateRef) {
        try {
          (actions as any).removeExportJob?.(jobId, stateRef);
        } catch {
          // ignore in minimal mocks
        }
      }
    },
    [stateRef]
  );

  // WCAG 2.2.3: Non-actionable informational toasts auto-dismiss unless hovered/focused;
  // actionable toasts NEVER auto-dismiss on a timer.
  useEffect(() => {
    for (const timer of timersRef.current.values()) {
      clearTimeout(timer);
    }
    timersRef.current.clear();

    if (paused) return;

    for (const t of mergedToasts) {
      if (isActionableToast(t)) continue;
      const timer = setTimeout(() => {
        dismissToast(t.id);
      }, 6000);
      timersRef.current.set(t.id, timer);
    }

    return () => {
      for (const timer of timersRef.current.values()) {
        clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, [mergedToasts, paused, dismissToast]);

  // Escape key collapses/dismisses top non-running card when no modal is open
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isModalDialogOpen()) return;
      if (mergedToasts.length > 0) {
        const latest = mergedToasts[mergedToasts.length - 1];
        dismissToast(latest.id);
        return;
      }
      const dismissibleJob = mergedExportJobs.find((j) => j.status !== "running");
      if (dismissibleJob) {
        dismissExportJob(dismissibleJob.jobId);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mergedToasts, mergedExportJobs, dismissToast, dismissExportJob]);

  if (!activeIngest && mergedExportJobs.length === 0 && mergedToasts.length === 0) {
    return (
      <section
        className="pulex-bg-job-stack is-empty"
        role="region"
        aria-label="Background jobs and notifications"
        aria-live="polite"
      />
    );
  }

  return (
    <section
      className="pulex-bg-job-stack"
      role="region"
      aria-label="Background jobs and notifications"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {activeIngest && (
        <div
          className="pulex-job-card pulex-ingest-job-card"
          role="status"
          aria-live="polite"
        >
          <div className="pulex-job-card-header">
            <span className="pulex-job-card-title">
              Ingesting {activeIngest.fileName}
            </span>
            <span className="pulex-job-card-percent">
              {Math.round(activeIngest.percent)}%
            </span>
          </div>
          {activeIngest.statusText && (
            <div className="pulex-job-card-meta">{activeIngest.statusText}</div>
          )}
          <ProgressBar
            value={Math.max(0, Math.min(1, activeIngest.percent / 100))}
            stripes={true}
          />
          <div className="pulex-job-card-actions">
            <Button
              small
              minimal
              text="Cancel"
              onClick={() => {
                const target = activeIngest.filePath || activeIngest.fileName;
                if (target) {
                  try {
                    void MultipleLoadingManager.getInstance()
                      .cancelFile(target)
                      .catch(() => {});
                  } catch {
                    // ignore in headless test shim
                  }
                }
                invokeHostCommand("toad:ingest_cancel", {
                  fileName: activeIngest.fileName,
                  filePath: activeIngest.filePath,
                });
                setIngestJob(null);
              }}
            />
          </div>
        </div>
      )}

      {mergedExportJobs.map((job) => {
        const isRunning = job.status === "running";
        const isCompleted = job.status === "completed";
        const isFailed = job.status === "failed";
        return (
          <div
            key={job.jobId}
            className={
              "pulex-job-card pulex-export-job-card is-" +
              job.status +
              (isCompleted || isFailed ? " pulex-toast-actionable" : "")
            }
            role="status"
            aria-live="polite"
          >
            <div className="pulex-job-card-header">
              <span className="pulex-job-card-title">
                {isRunning
                  ? `Exporting ${job.fileName || "data"}`
                  : isCompleted
                  ? `Exported ${job.fileName || "data"}`
                  : isFailed
                  ? `Export failed: ${job.fileName || "data"}`
                  : `Export cancelled: ${job.fileName || "data"}`}
              </span>
              {typeof job.percent === "number" && (
                <span className="pulex-job-card-percent">
                  {Math.round(job.percent)}%
                </span>
              )}
            </div>
            <div className="pulex-job-card-meta">
              {isFailed && job.error
                ? job.error
                : [job.stage, formatByteCount(job.bytesWritten)]
                    .filter(Boolean)
                    .join(" · ")}
            </div>
            {isRunning && (
              <ProgressBar
                value={
                  typeof job.percent === "number" && job.percent > 0
                    ? Math.max(0, Math.min(1, job.percent / 100))
                    : undefined
                }
                stripes={true}
              />
            )}
            <div className="pulex-job-card-actions">
              {isRunning && (
                <Button
                  small
                  minimal
                  text="Cancel"
                  onClick={() => {
                    upsertExportJob({
                      jobId: job.jobId,
                      stage: "Cancelling...",
                      status: "running",
                    });
                    invokeHostCommand("toad:export_cancel", {
                      jobId: job.jobId,
                    });
                  }}
                />
              )}
              {isCompleted && job.filePath && (
                <Button
                  small
                  minimal
                  text="Reveal in folder"
                  onClick={() =>
                    invokeHostCommand("toad:reveal_in_folder", {
                      filePath: job.filePath,
                      path: job.filePath,
                    })
                  }
                />
              )}
              {isFailed && (
                <Button
                  small
                  minimal
                  text="Retry export"
                  onClick={() => {
                    if (onRetryExport) {
                      onRetryExport(job);
                    } else if (stateRef) {
                      actions.setExportBeginDialogOpen(true, stateRef);
                    }
                  }}
                />
              )}
              {!isRunning && (
                <Button
                  small
                  minimal
                  text="Dismiss"
                  onClick={() => dismissExportJob(job.jobId)}
                />
              )}
            </div>
          </div>
        );
      })}

      {mergedToasts.map((toast) => {
        const actionable = isActionableToast(toast);
        return (
          <div
            key={toast.id}
            className={
              "pulex-job-card pulex-toast-card" +
              (actionable ? " pulex-toast-actionable" : "")
            }
            role="status"
            aria-live="polite"
          >
            <span className="pulex-toast-message">{toast.message}</span>
            <div className="pulex-job-card-actions">
              {toast.actionLabel && toast.onAction && (
                <Button
                  small
                  minimal
                  text={toast.actionLabel}
                  onClick={() => {
                    try {
                      toast.onAction?.();
                    } finally {
                      dismissToast(toast.id);
                    }
                  }}
                />
              )}
              <Button
                small
                minimal
                text="Dismiss"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(toast.id)}
              />
            </div>
          </div>
        );
      })}
    </section>
  );
};
