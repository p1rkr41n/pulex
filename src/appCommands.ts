import { Intent } from "@blueprintjs/core";
import { getHostBridge } from "host-bridge";
import { mutableGet, StateRef } from "oneref";
import { DataSourcePath } from "reltab";
import * as actions from "./actions";
import { AppState } from "./AppState";
import { getAppToaster } from "./appToaster";
import { handleTuiKeyDown, TuiKeyCallbacks } from "./keyboardNav";
import { ProjectWorkspaceManager } from "./ProjectWorkspaceManager";
import { ViewParams } from "./ViewParams";

export const PULEX_ISSUES_URL = "https://github.com/HelloKittyXamKinLung/pulex/issues";
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2.5;
export const ZOOM_STEP = 0.1;

const SUPPORTED_DATA_EXTS = new Set([
  ".csv",
  ".tsv",
  ".tab",
  ".txt",
  ".log",
  ".parquet",
  ".json",
  ".jsonl",
  ".ndjson",
  ".evtx",
  ".gz",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".duckdb",
]);

const WORKSPACE_EXTS = new Set([".tad", ".toad", ".pulex"]);

function getLowerExtension(filePath: string): string {
  const idx = filePath.lastIndexOf(".");
  return idx >= 0 ? filePath.substring(idx).toLowerCase() : "";
}

export function getBaseFileName(filePath: string): string {
  return filePath.split(/[/\\]/).pop() || filePath;
}

// ---------------------------------------------------------------------------
// Per-Window Zoom Store
// ---------------------------------------------------------------------------

export type ZoomListener = (zoom: number, percent: number) => void;

let currentZoomFactor = 1.0;
let zoomSeq = 0;
const zoomListeners = new Set<ZoomListener>();

export function clampZoomFactor(factor: number): number {
  if (typeof factor !== "number" || !Number.isFinite(factor)) {
    return 1.0;
  }
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
  return Math.round(clamped * 10) / 10;
}

export function getZoomFactor(): number {
  return currentZoomFactor;
}

export function getZoomPercent(): number {
  return Math.round(currentZoomFactor * 100);
}

export function subscribeZoom(listener: ZoomListener): () => void {
  zoomListeners.add(listener);
  return () => {
    zoomListeners.delete(listener);
  };
}

function notifyZoomListeners(zoom: number): void {
  const percent = Math.round(zoom * 100);
  for (const listener of zoomListeners) {
    try {
      listener(zoom, percent);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export async function setZoomFactor(
  factor: number
): Promise<{ zoom: number; percent: number }> {
  const seq = ++zoomSeq;
  const clamped = clampZoomFactor(factor);
  currentZoomFactor = clamped;
  notifyZoomListeners(clamped);

  try {
    const bridge = getHostBridge();
    const res: any = await bridge.invoke("toad:set_zoom", {
      factor: clamped,
      zoom: clamped,
    });
    if (seq === zoomSeq && res && typeof res.zoom === "number" && Number.isFinite(res.zoom)) {
      const reconciled = clampZoomFactor(res.zoom);
      if (reconciled !== currentZoomFactor) {
        currentZoomFactor = reconciled;
        notifyZoomListeners(reconciled);
      }
      return {
        zoom: currentZoomFactor,
        percent: Math.round(currentZoomFactor * 100),
      };
    }
  } catch (err) {
    console.warn("[appCommands] Failed to set zoom via host bridge:", err);
  }

  return {
    zoom: clamped,
    percent: Math.round(clamped * 100),
  };
}

export async function zoomIn(): Promise<{ zoom: number; percent: number }> {
  return setZoomFactor(currentZoomFactor + ZOOM_STEP);
}

export async function zoomOut(): Promise<{ zoom: number; percent: number }> {
  return setZoomFactor(currentZoomFactor - ZOOM_STEP);
}

export async function zoomReset(): Promise<{ zoom: number; percent: number }> {
  return setZoomFactor(1.0);
}

// ---------------------------------------------------------------------------
// About Dialog Store
// ---------------------------------------------------------------------------

export type AboutDialogListener = (open: boolean) => void;

let aboutDialogOpen = false;
const aboutDialogListeners = new Set<AboutDialogListener>();

export function isAboutDialogOpen(): boolean {
  return aboutDialogOpen;
}

function notifyAboutDialogListeners(): void {
  for (const listener of aboutDialogListeners) {
    try {
      listener(aboutDialogOpen);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function openAboutDialog(): void {
  if (!aboutDialogOpen) {
    aboutDialogOpen = true;
    notifyAboutDialogListeners();
  }
}

export function closeAboutDialog(): void {
  if (aboutDialogOpen) {
    aboutDialogOpen = false;
    notifyAboutDialogListeners();
  }
}

export function subscribeAboutDialog(listener: AboutDialogListener): () => void {
  aboutDialogListeners.add(listener);
  return () => {
    aboutDialogListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Unified Dataset / Workspace Path Ingestion
// ---------------------------------------------------------------------------

export async function openFirstDataset(
  filePath: string,
  stateRef: StateRef<AppState>,
  savedViewParams?: ViewParams
): Promise<void> {
  const bridge = getHostBridge();
  const ext = getLowerExtension(filePath);
  const isDatabase =
    ext === ".sqlite" || ext === ".sqlite3" || ext === ".db" || ext === ".duckdb";
  let dsPath: DataSourcePath = {
    sourceId: { providerName: "localfs", resourceId: filePath },
    path: ["."],
  };
  if (isDatabase) {
    try {
      const children: any = await bridge.invoke("toad:get_children", {
        sourceId: dsPath.sourceId,
        path: ["."],
      });
      if (Array.isArray(children) && children.length > 0 && children[0]?.id) {
        dsPath = {
          sourceId: { providerName: "localfs", resourceId: filePath },
          path: [String(children[0].id)],
        };
      }
    } catch {
      // Fallback to root path
    }
  }
  await actions.openDataSourcePath(dsPath, stateRef, savedViewParams);
}

export async function ingestAndOpenPaths(
  rawPaths: string[],
  stateRef: StateRef<AppState>
): Promise<void> {
  if (!rawPaths || !Array.isArray(rawPaths) || rawPaths.length === 0) return;
  const cleaned = rawPaths
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter((p) => p.length > 0 && !p.startsWith("-"));
  if (cleaned.length === 0) return;

  const bridge = getHostBridge();

  try {
    let statEntries: Array<{
      path: string;
      exists: boolean;
      isDirectory: boolean;
      isFile: boolean;
    }> = [];
    try {
      const statRes: any = await bridge.invoke("toad:stat_path", { paths: cleaned });
      if (Array.isArray(statRes)) {
        statEntries = statRes;
      } else if (statRes && Array.isArray(statRes.entries)) {
        statEntries = statRes.entries;
      }
    } catch {
      // Fallback to extension classification when stat_path is unavailable
    }

    const directories: string[] = [];
    const workspaceFiles: string[] = [];
    const dataFiles: string[] = [];

    if (statEntries.length > 0) {
      for (const entry of statEntries) {
        if (!entry.exists) continue;
        if (entry.isDirectory) {
          directories.push(entry.path);
        } else if (entry.isFile) {
          const ext = getLowerExtension(entry.path);
          if (WORKSPACE_EXTS.has(ext)) {
            workspaceFiles.push(entry.path);
          } else if (SUPPORTED_DATA_EXTS.has(ext) || ext.length > 0) {
            dataFiles.push(entry.path);
          }
        }
      }
    } else {
      for (const p of cleaned) {
        const ext = getLowerExtension(p);
        if (WORKSPACE_EXTS.has(ext)) {
          workspaceFiles.push(p);
        } else if (SUPPORTED_DATA_EXTS.has(ext)) {
          dataFiles.push(p);
        }
      }
    }

    // 1. Handle saved workspace files (.pulex / .toad / .tad)
    for (const wsFile of workspaceFiles) {
      try {
        const loaded: any = await bridge.invoke("toad:load_workspace_file", {
          filePath: wsFile,
          workspacePath: wsFile,
        });
        let wsPayload = loaded?.workspace || loaded;
        if (typeof wsPayload?.contents === "string") {
          try {
            wsPayload = JSON.parse(wsPayload.contents);
          } catch {
            // Keep original payload
          }
        }
        if (wsPayload?.activeProjectId) {
          await ProjectWorkspaceManager.getInstance().setActiveProject(
            String(wsPayload.activeProjectId)
          );
        }
        let restoredVP: ViewParams | undefined;
        const rawVP = wsPayload?.viewParams || wsPayload?.contents?.viewParams;
        if (rawVP) {
          try {
            restoredVP = ViewParams.deserialize(rawVP);
          } catch {
            // Ignore malformed viewParams
          }
        }
        const restoredDsPath = wsPayload?.dsPath || wsPayload?.contents?.dsPath;
        if (restoredDsPath) {
          await actions.openDataSourcePath(restoredDsPath, stateRef, restoredVP);
          return;
        }
      } catch (wsErr) {
        console.error("[appCommands] Failed loading workspace file:", wsErr);
      }
    }

    if (directories.length === 0 && dataFiles.length === 0) {
      return;
    }

    const pwManager = ProjectWorkspaceManager.getInstance();
    const ws = await pwManager.getWorkspace();
    let activeProjectId =
      ws.activeProjectId || (ws.projects && ws.projects[0]?.projectId);
    if (!activeProjectId) {
      activeProjectId = await pwManager.createProject("Untitled-1");
    }

    let firstCandidate: string | null = null;

    // 2. Recursively add dropped/selected folders
    for (const dirPath of directories) {
      const discovered = await pwManager.addFolderToProject(activeProjectId, dirPath);
      if (!firstCandidate && discovered.length > 0) {
        firstCandidate = discovered[0];
      }
    }

    // 3. Add individual files
    if (dataFiles.length > 0) {
      await pwManager.addFilesToProject(activeProjectId, dataFiles);
      if (!firstCandidate) {
        firstCandidate = dataFiles[0];
      }
    }

    // 4. Open first discovered/dropped file in Main DataGrid
    if (firstCandidate) {
      await openFirstDataset(firstCandidate, stateRef);
    }
  } catch (err) {
    console.error("[appCommands] Error ingesting paths:", err);
  }
}

// ---------------------------------------------------------------------------
// File, View, Help & Application Commands
// ---------------------------------------------------------------------------

export async function newWindow(): Promise<void> {
  try {
    await getHostBridge().invoke("toad:new_window", {});
  } catch (err) {
    console.error("[appCommands] Error opening new window:", err);
  }
}

export async function addFilesToActiveProject(
  stateRef: StateRef<AppState>
): Promise<void> {
  try {
    const chosen = await getHostBridge().showOpenDialog({
      title: "Open Data or Workspace File",
      multiple: true,
    });
    if (chosen && chosen.length > 0) {
      await ingestAndOpenPaths(chosen, stateRef);
    }
  } catch (err) {
    console.error("[appCommands] Error adding files:", err);
  }
}

export async function addFolderToActiveProject(
  stateRef: StateRef<AppState>
): Promise<void> {
  try {
    const chosen: any = await getHostBridge().showOpenDialog({
      title: "Open Folder",
      directory: true,
    });
    const folderPath = Array.isArray(chosen)
      ? chosen[0]
      : typeof chosen === "string"
        ? chosen
        : null;
    if (folderPath) {
      await ingestAndOpenPaths([folderPath], stateRef);
    }
  } catch (err) {
    console.error("[appCommands] Error adding folder:", err);
  }
}

export async function reloadCurrentFile(
  stateRef: StateRef<AppState>
): Promise<void> {
  if (!mutableGet(stateRef).viewState?.dsPath) return;
  try {
    await actions.reopenCurrentView(stateRef);
  } catch (err) {
    console.error("[appCommands] Error reloading current file:", err);
  }
}

export async function saveWorkspaceAs(
  stateRef: StateRef<AppState>
): Promise<void> {
  try {
    const bridge = getHostBridge();
    const st = mutableGet(stateRef);
    const vs = st.viewState;
    let activeProjectId = "";
    try {
      const ws = await ProjectWorkspaceManager.getInstance().getWorkspace();
      activeProjectId = ws.activeProjectId || "";
    } catch {
      // Proceed even if workspace query fails in headless mode
    }
    const serializedVP = vs?.viewParams
      ? JSON.parse(JSON.stringify(vs.viewParams.toJS()))
      : null;
    const res: any = await bridge.invoke("toad:save_workspace", {
      tadFileFormatVersion: 2,
      application: "Pulex",
      version: "3.0.4",
      savedAt: new Date().toISOString(),
      activeProjectId,
      contents: {
        dsPath: vs?.dsPath || null,
        viewParams: serializedVP,
      },
      dsPath: vs?.dsPath || null,
      viewParams: serializedVP,
    });
    if (res && !res.canceled && res.filePath) {
      getAppToaster()?.show({
        message: `Workspace saved to ${getBaseFileName(res.filePath)}`,
        intent: Intent.SUCCESS,
        icon: "saved",
        timeout: 3000,
      });
    }
  } catch (err) {
    console.error("[appCommands] Error saving workspace:", err);
  }
}

export function openExportDialog(stateRef: StateRef<AppState>): void {
  if (!mutableGet(stateRef).viewState?.dataView) return;
  actions.setExportBeginDialogOpen(true, stateRef);
}

export async function toggleSidebar(stateRef: StateRef<AppState>): Promise<void> {
  const curActivity = mutableGet(stateRef).activity;
  await actions.setActivity(
    curActivity === "DataSource" ? "None" : "DataSource",
    stateRef
  );
}

export function toggleShowHiddenCols(stateRef: StateRef<AppState>): void {
  const vs = mutableGet(stateRef).viewState;
  if (!vs) return;
  const curShow = vs.viewParams?.showHiddenCols ?? false;
  actions.setShowHiddenCols(!curShow, stateRef);
}

export async function openSampleDataset(
  stateRef: StateRef<AppState>
): Promise<void> {
  try {
    const ex: any = await getHostBridge().invoke("toad:open_example", {});
    const exPath = ex?.filePath || ex?.path;
    if (exPath) {
      await ingestAndOpenPaths([exPath], stateRef);
    }
  } catch (err) {
    console.error("[appCommands] Error opening sample dataset:", err);
  }
}

export async function openQuickStart(
  stateRef: StateRef<AppState>
): Promise<void> {
  getAppToaster()?.show({
    message:
      "Quick Start: Drag & drop data files (CSV, Parquet, JSONL, EVTX, SQLite) or press Ctrl+O to add files, Ctrl+F to filter, and Ctrl+B to toggle the sidebar.",
    intent: Intent.PRIMARY,
    icon: "info-sign",
    timeout: 8000,
  });
  if (!mutableGet(stateRef).viewState?.dsPath) {
    await openSampleDataset(stateRef);
  }
}

export async function openFeedback(): Promise<void> {
  try {
    await getHostBridge().invoke("toad:open_url", { url: PULEX_ISSUES_URL });
  } catch (err) {
    console.error("[appCommands] Error opening feedback URL:", err);
  }
}

export async function quitApp(): Promise<void> {
  try {
    await getHostBridge().invoke("toad:quit_app", {});
  } catch (err) {
    console.error("[appCommands] Error quitting application:", err);
  }
}

// ---------------------------------------------------------------------------
// Global Keyboard Shortcut Router
// ---------------------------------------------------------------------------

export interface GlobalKeyDownOptions extends TuiKeyCallbacks {
  toggleFilterPanel?: () => void;
  enableTui?: boolean;
}

export function handleGlobalKeyDown(
  e: KeyboardEvent,
  stateRef: StateRef<AppState>,
  options?: GlobalKeyDownOptions
): boolean {
  const canDelegateToTui =
    (options !== undefined || typeof document !== "undefined") &&
    options?.enableTui !== false;

  if (e.altKey) {
    return canDelegateToTui ? handleTuiKeyDown(e, stateRef, options) : false;
  }

  const key = (e.key || "").toLowerCase();
  const code = e.code || "";
  const hasMod = Boolean(e.ctrlKey || e.metaKey);

  // F5 -> Reload current file (always preventDefault before repeat guard)
  if (!hasMod && !e.shiftKey && (key === "f5" || code === "F5")) {
    e.preventDefault();
    if (!e.repeat) {
      void reloadCurrentFile(stateRef);
    }
    return true;
  }

  if (!hasMod) {
    return canDelegateToTui ? handleTuiKeyDown(e, stateRef, options) : false;
  }

  // Never interfere with native editing/clipboard/undo shortcuts
  if (
    !e.shiftKey &&
    (key === "x" || key === "c" || key === "v" || key === "a" || key === "z")
  ) {
    return false;
  }

  // Ctrl/Cmd + F -> Toggle filter panel
  if (!e.shiftKey && key === "f") {
    e.preventDefault();
    if (!e.repeat) {
      options?.toggleFilterPanel?.();
    }
    return true;
  }

  // Ctrl/Cmd + R -> Reload current file
  if (!e.shiftKey && key === "r") {
    e.preventDefault();
    if (!e.repeat) {
      void reloadCurrentFile(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + N -> New Pulex Window
  if (!e.shiftKey && key === "n") {
    e.preventDefault();
    if (!e.repeat) {
      void newWindow();
    }
    return true;
  }

  // Ctrl/Cmd + O -> Add Files to Active Project
  if (!e.shiftKey && key === "o") {
    e.preventDefault();
    if (!e.repeat) {
      void addFilesToActiveProject(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + Shift + O -> Add Folder to Active Project
  if (e.shiftKey && key === "o") {
    e.preventDefault();
    if (!e.repeat) {
      void addFolderToActiveProject(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + Shift + S -> Save Workspace As
  if (e.shiftKey && key === "s") {
    e.preventDefault();
    if (!e.repeat) {
      void saveWorkspaceAs(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + B -> Toggle Workspace Sidebar
  if (!e.shiftKey && key === "b") {
    e.preventDefault();
    if (!e.repeat) {
      void toggleSidebar(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + Shift + H -> Toggle Show Hidden Columns
  if (e.shiftKey && key === "h") {
    e.preventDefault();
    if (!e.repeat) {
      toggleShowHiddenCols(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + 0 -> Reset Zoom (100%)
  if (!e.shiftKey && (key === "0" || code === "Digit0" || code === "Numpad0")) {
    e.preventDefault();
    void zoomReset();
    return true;
  }

  // Ctrl/Cmd + = or Ctrl/Cmd + + -> Zoom In
  if (key === "=" || key === "+" || code === "Equal" || code === "NumpadAdd") {
    e.preventDefault();
    void zoomIn();
    return true;
  }

  // Ctrl/Cmd + - -> Zoom Out
  if (key === "-" || key === "_" || code === "Minus" || code === "NumpadSubtract") {
    e.preventDefault();
    void zoomOut();
    return true;
  }

  // Delegate remaining modifier combinations (such as Ctrl/Cmd+Enter) to TUI router
  return canDelegateToTui ? handleTuiKeyDown(e, stateRef, options) : false;
}
