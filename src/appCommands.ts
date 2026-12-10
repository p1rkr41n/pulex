import { Intent } from "@blueprintjs/core";
import { getHostBridge } from "host-bridge";
import * as Immutable from "immutable";
import { mutableGet, update, StateRef } from "oneref";
import { DataSourcePath } from "reltab";
import * as actions from "./actions";
import { reopenLastClosedTab } from "./actions/tabHistory";
import { AppState } from "./AppState";
import { getAppToaster } from "./appToaster";
import {
  cycleFocusZone,
  handleTuiKeyDown,
  moveActiveTabRelative,
  setFocusZone,
  TuiKeyCallbacks,
} from "./keyboardNav";
import { ProjectWorkspaceManager } from "./ProjectWorkspaceManager";
import { AppStateWithTabs, isQuickStartTab, TabEntry } from "./tabManager";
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
// Quick Start Guide Helpers
// ---------------------------------------------------------------------------

function resolveQuickStartAppState(
  stateOrRef?: AppState | StateRef<AppState>
): AppState | null {
  if (!stateOrRef) return null;
  if (stateOrRef instanceof AppState) {
    return stateOrRef;
  }
  const raw = stateOrRef as unknown as Record<string, unknown>;
  if (typeof raw.get === "function" || "tabs" in raw || "activeTabId" in raw) {
    return stateOrRef as unknown as AppState;
  }
  try {
    return mutableGet(stateOrRef as StateRef<AppState>);
  } catch {
    return null;
  }
}

export function isQuickStartOpen(
  stateOrRef?: AppState | StateRef<AppState>
): boolean {
  const st = resolveQuickStartAppState(stateOrRef);
  if (!st) return false;
  const activeTabId = readActiveTabIdFromState(st);
  if (!activeTabId) return false;
  const activeTab = readTabsFromState(st).find((t) => t.tabId === activeTabId);
  return isQuickStartTab(activeTab);
}

export async function closeQuickStart(
  stateRef?: StateRef<AppState>
): Promise<void> {
  if (stateRef && typeof tabActions.closeQuickStartTab === "function") {
    await tabActions.closeQuickStartTab(stateRef);
  }
}

// ---------------------------------------------------------------------------
// Command Palette Store (Ctrl+K)
// ---------------------------------------------------------------------------

export type CommandPaletteListener = (open: boolean) => void;

let commandPaletteOpen = false;
const commandPaletteListeners = new Set<CommandPaletteListener>();

export function isCommandPaletteOpen(): boolean {
  return commandPaletteOpen;
}

function notifyCommandPaletteListeners(): void {
  for (const listener of commandPaletteListeners) {
    try {
      listener(commandPaletteOpen);
    } catch {
      // Ignore subscriber errors
    }
  }
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      window.dispatchEvent(
        new CustomEvent("pulex:command-palette", {
          detail: { open: commandPaletteOpen },
        })
      );
    }
  } catch {
    // Ignore CustomEvent errors in headless shims
  }
}

export function openCommandPalette(stateRef?: StateRef<AppState>): void {
  if (!commandPaletteOpen) {
    commandPaletteOpen = true;
    notifyCommandPaletteListeners();
  }
  if (stateRef) {
    try {
      update(stateRef, (st: AppState): AppState =>
        st.commandPaletteOpen ? st : (st.set("commandPaletteOpen", true) as AppState)
      );
    } catch {
      // Ignore in partial test states
    }
  }
}

export function closeCommandPalette(stateRef?: StateRef<AppState>): void {
  if (commandPaletteOpen) {
    commandPaletteOpen = false;
    notifyCommandPaletteListeners();
  }
  if (stateRef) {
    try {
      update(stateRef, (st: AppState): AppState =>
        !st.commandPaletteOpen ? st : (st.set("commandPaletteOpen", false) as AppState)
      );
    } catch {
      // Ignore in partial test states
    }
  }
}

export function toggleCommandPalette(stateRef?: StateRef<AppState>): void {
  if (commandPaletteOpen) {
    closeCommandPalette(stateRef);
  } else {
    openCommandPalette(stateRef);
  }
}

export function subscribeCommandPalette(
  listener: CommandPaletteListener
): () => void {
  commandPaletteListeners.add(listener);
  return () => {
    commandPaletteListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Level 2 Quit Guard Store (dirtyTabs > 0)
// ---------------------------------------------------------------------------

export interface QuitConfirmState {
  isOpen: boolean;
  dirtyCount: number;
  message: string;
  stateRef: StateRef<AppState> | null;
}

export type QuitConfirmListener = (state: QuitConfirmState) => void;

let quitConfirmState: QuitConfirmState = {
  isOpen: false,
  dirtyCount: 0,
  message: "",
  stateRef: null,
};
const quitConfirmListeners = new Set<QuitConfirmListener>();

function notifyQuitConfirmListeners(): void {
  const snapshot = { ...quitConfirmState };
  for (const listener of quitConfirmListeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      window.dispatchEvent(
        new CustomEvent("pulex:quit-guard", { detail: snapshot })
      );
    }
  } catch {
    // Ignore CustomEvent errors in headless shims
  }
}

export function getQuitConfirmState(): QuitConfirmState {
  return { ...quitConfirmState };
}

export function closeQuitConfirm(): void {
  if (!quitConfirmState.isOpen) return;
  quitConfirmState = {
    isOpen: false,
    dirtyCount: 0,
    message: "",
    stateRef: null,
  };
  notifyQuitConfirmListeners();
}

export function subscribeQuitConfirm(
  listener: QuitConfirmListener
): () => void {
  quitConfirmListeners.add(listener);
  return () => {
    quitConfirmListeners.delete(listener);
  };
}

export function countDirtyTabs(st: AppState | null | undefined): number {
  if (!st) return 0;
  const tabs = readTabsFromState(st);
  if (!tabs.isEmpty()) {
    let dirty = 0;
    tabs.forEach((t) => {
      if (t && t.isDirty) dirty++;
    });
    return dirty;
  }
  if (
    st.viewState &&
    st.viewState.viewParams &&
    st.viewState.initialViewParams &&
    st.viewState.viewParams !== st.viewState.initialViewParams
  ) {
    return 1;
  }
  return 0;
}

export async function confirmQuitAnyway(): Promise<void> {
  const sr = quitConfirmState.stateRef;
  closeQuitConfirm();
  await quitApp(sr ?? undefined, { force: true });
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
          } else {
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
// File, Tab, View, Help & Application Commands
// ---------------------------------------------------------------------------

interface TabActionsBridge {
  openEmptyTab?: (stateRef: StateRef<AppState>) => Promise<string>;
  openQuickStartTab?: (stateRef: StateRef<AppState>) => Promise<string>;
  closeQuickStartTab?: (stateRef: StateRef<AppState>) => Promise<void>;
  duplicateTab?: (tabId: string, stateRef: StateRef<AppState>) => Promise<string | null>;
  closeTab?: (tabId: string, stateRef: StateRef<AppState>) => Promise<void>;
  switchTab?: (tabId: string, stateRef: StateRef<AppState>) => Promise<void>;
}

const tabActions = actions as unknown as TabActionsBridge;

function readTabsFromState(st: AppState): Immutable.List<TabEntry> {
  const typed = st as unknown as AppStateWithTabs;
  if (Immutable.List.isList(typed.tabs)) {
    return typed.tabs as Immutable.List<TabEntry>;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  return Immutable.List.isList(raw)
    ? (raw as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
}

function readActiveTabIdFromState(st: AppState): string | null {
  const typed = st as unknown as AppStateWithTabs;
  if (typed.activeTabId !== undefined) {
    return typed.activeTabId;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.("activeTabId");
  return typeof raw === "string" ? raw : null;
}

export async function newTab(stateRef: StateRef<AppState>): Promise<string> {
  if (typeof tabActions.openEmptyTab === "function") {
    return await tabActions.openEmptyTab(stateRef);
  }
  return "";
}

export async function duplicateActiveTab(
  stateRef: StateRef<AppState>
): Promise<string | null> {
  const st = mutableGet(stateRef);
  const activeTabId = readActiveTabIdFromState(st);
  if (!activeTabId || typeof tabActions.duplicateTab !== "function") {
    return null;
  }
  return await tabActions.duplicateTab(activeTabId, stateRef);
}

export async function closeActiveTab(
  stateRef: StateRef<AppState>
): Promise<void> {
  const st = mutableGet(stateRef);
  const activeTabId = readActiveTabIdFromState(st);
  if (!activeTabId || typeof tabActions.closeTab !== "function") {
    return;
  }
  await tabActions.closeTab(activeTabId, stateRef);
}

export async function reopenClosedTab(
  stateRef: StateRef<AppState>
): Promise<string | null> {
  return await reopenLastClosedTab(stateRef);
}

export function moveActiveTab(
  stateRef: StateRef<AppState>,
  direction: "left" | "right"
): boolean {
  return moveActiveTabRelative(stateRef, direction);
}

export async function nextTab(stateRef: StateRef<AppState>): Promise<void> {
  const st = mutableGet(stateRef);
  const tabs = readTabsFromState(st);
  if (tabs.size <= 1 || typeof tabActions.switchTab !== "function") {
    return;
  }
  const activeTabId = readActiveTabIdFromState(st);
  const curIdx = activeTabId ? tabs.findIndex((t) => t.tabId === activeTabId) : -1;
  const nextIdx = curIdx >= 0 ? (curIdx + 1) % tabs.size : 0;
  const target = tabs.get(nextIdx);
  if (target) {
    await tabActions.switchTab(target.tabId, stateRef);
  }
}

export async function prevTab(stateRef: StateRef<AppState>): Promise<void> {
  const st = mutableGet(stateRef);
  const tabs = readTabsFromState(st);
  if (tabs.size <= 1 || typeof tabActions.switchTab !== "function") {
    return;
  }
  const activeTabId = readActiveTabIdFromState(st);
  const curIdx = activeTabId ? tabs.findIndex((t) => t.tabId === activeTabId) : -1;
  const prevIdx = curIdx >= 0 ? (curIdx - 1 + tabs.size) % tabs.size : tabs.size - 1;
  const target = tabs.get(prevIdx);
  if (target) {
    await tabActions.switchTab(target.tabId, stateRef);
  }
}

export async function selectTabByNumber(
  num: number,
  stateRef: StateRef<AppState>
): Promise<void> {
  if (!Number.isInteger(num) || num < 1 || num > 9) {
    return;
  }
  const st = mutableGet(stateRef);
  const tabs = readTabsFromState(st);
  if (tabs.isEmpty() || typeof tabActions.switchTab !== "function") {
    return;
  }
  const target = num === 9 ? tabs.get(tabs.size - 1) : tabs.get(num - 1);
  if (target) {
    await tabActions.switchTab(target.tabId, stateRef);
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
  const st = mutableGet(stateRef);
  const activeTabId = readActiveTabIdFromState(st);
  const activeTab = activeTabId
    ? readTabsFromState(st).find((t) => t.tabId === activeTabId)
    : undefined;
  if (!(activeTab?.dsPath ?? st.viewState?.dsPath)) return;
  try {
    await (
      actions.reopenCurrentView as (
        sr: StateRef<AppState>,
        targetTabId?: string | null
      ) => Promise<void>
    )(stateRef, activeTabId);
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
      version: "3.1.0",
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
  stateRef?: StateRef<AppState>
): Promise<string | void> {
  if (stateRef && typeof tabActions.openQuickStartTab === "function") {
    const tabId = await tabActions.openQuickStartTab(stateRef);
    setFocusZone("grid");
    return tabId;
  }
  setFocusZone("grid");
}

export async function openFeedback(): Promise<void> {
  try {
    await getHostBridge().invoke("toad:open_url", { url: PULEX_ISSUES_URL });
  } catch (err) {
    console.error("[appCommands] Error opening feedback URL:", err);
  }
}

export async function quitApp(
  stateRef?: StateRef<AppState>,
  options?: { force?: boolean }
): Promise<void> {
  if (!options?.force && stateRef) {
    let dirtyTabs = 0;
    try {
      dirtyTabs = countDirtyTabs(mutableGet(stateRef));
    } catch {
      dirtyTabs = 0;
    }
    if (dirtyTabs > 0) {
      const message =
        dirtyTabs === 1
          ? "Quit Pulex with 1 unsaved view?"
          : `Quit Pulex with ${dirtyTabs} unsaved views?`;
      quitConfirmState = {
        isOpen: true,
        dirtyCount: dirtyTabs,
        message,
        stateRef,
      };
      notifyQuitConfirmListeners();
      if (
        quitConfirmListeners.size === 0 &&
        typeof window !== "undefined" &&
        typeof window.confirm === "function"
      ) {
        const proceed = window.confirm(
          `${message}\n\nClick OK to quit anyway, or Cancel to stay and save your workspace.`
        );
        closeQuitConfirm();
        if (proceed) {
          await quitApp(stateRef, { force: true });
        }
      }
      return;
    }
  }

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

  const tuiCallbacks: TuiKeyCallbacks | undefined = canDelegateToTui
    ? {
        ...options,
        nextTab:
          options?.nextTab ??
          (() => {
            void nextTab(stateRef);
          }),
        prevTab:
          options?.prevTab ??
          (() => {
            void prevTab(stateRef);
          }),
        closeActiveTab:
          options?.closeActiveTab ??
          (() => {
            void closeActiveTab(stateRef);
          }),
      }
    : undefined;

  if (e.altKey) {
    return tuiCallbacks ? handleTuiKeyDown(e, stateRef, tuiCallbacks) : false;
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

  // F6 / Shift+F6 -> Cycle focus across workspace zones (always active)
  if (!hasMod && (key === "f6" || code === "F6")) {
    e.preventDefault();
    if (!e.repeat) {
      cycleFocusZone(stateRef, Boolean(e.shiftKey), tuiCallbacks);
    }
    return true;
  }

  if (!hasMod) {
    return tuiCallbacks ? handleTuiKeyDown(e, stateRef, tuiCallbacks) : false;
  }

  // Never interfere with native editing/clipboard/undo shortcuts
  if (
    !e.shiftKey &&
    (key === "x" || key === "c" || key === "v" || key === "a" || key === "z")
  ) {
    return false;
  }

  // Ctrl/Cmd + K -> Toggle Command Palette
  if (!e.shiftKey && (key === "k" || code === "KeyK")) {
    e.preventDefault();
    if (!e.repeat) {
      toggleCommandPalette(stateRef);
    }
    return true;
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

  // Ctrl/Cmd + T -> New Tab
  if (!e.shiftKey && (key === "t" || code === "KeyT")) {
    e.preventDefault();
    if (!e.repeat) {
      void newTab(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + Shift + T -> Reopen Closed Tab
  if (e.shiftKey && (key === "t" || code === "KeyT")) {
    e.preventDefault();
    if (!e.repeat) {
      void reopenClosedTab(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + Shift + D -> Duplicate Active Tab
  if (e.shiftKey && (key === "d" || code === "KeyD")) {
    e.preventDefault();
    if (!e.repeat) {
      void duplicateActiveTab(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + Shift + PageUp -> Move active tab left
  if (e.shiftKey && (key === "pageup" || code === "PageUp")) {
    e.preventDefault();
    if (!e.repeat) {
      moveActiveTab(stateRef, "left");
    }
    return true;
  }

  // Ctrl/Cmd + Shift + PageDown -> Move active tab right
  if (e.shiftKey && (key === "pagedown" || code === "PageDown")) {
    e.preventDefault();
    if (!e.repeat) {
      moveActiveTab(stateRef, "right");
    }
    return true;
  }

  // Ctrl/Cmd + W -> Close Active Tab (without quitting app)
  if (!e.shiftKey && (key === "w" || code === "KeyW")) {
    e.preventDefault();
    if (!e.repeat) {
      void closeActiveTab(stateRef);
    }
    return true;
  }

  // Ctrl + Tab -> Next Tab
  if (e.ctrlKey && !e.shiftKey && (key === "tab" || code === "Tab")) {
    e.preventDefault();
    if (!e.repeat) {
      void nextTab(stateRef);
    }
    return true;
  }

  // Ctrl + Shift + Tab -> Previous Tab
  if (e.ctrlKey && e.shiftKey && (key === "tab" || code === "Tab")) {
    e.preventDefault();
    if (!e.repeat) {
      void prevTab(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + PageDown -> Next Tab
  if (!e.shiftKey && (key === "pagedown" || code === "PageDown")) {
    e.preventDefault();
    if (!e.repeat) {
      void nextTab(stateRef);
    }
    return true;
  }

  // Ctrl/Cmd + PageUp -> Previous Tab
  if (!e.shiftKey && (key === "pageup" || code === "PageUp")) {
    e.preventDefault();
    if (!e.repeat) {
      void prevTab(stateRef);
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

  // Ctrl/Cmd + 1..9 -> Jump to Tab 1..8 or Last Tab (9)
  if (!e.shiftKey) {
    let tabNum: number | null = null;
    if (key.length === 1 && key >= "1" && key <= "9") {
      tabNum = Number(key);
    } else {
      const digitMatch = /^(?:Digit|Numpad)([1-9])$/.exec(code);
      if (digitMatch) {
        tabNum = Number(digitMatch[1]);
      }
    }
    if (tabNum !== null) {
      e.preventDefault();
      if (!e.repeat) {
        void selectTabByNumber(tabNum, stateRef);
      }
      return true;
    }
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
  return tuiCallbacks ? handleTuiKeyDown(e, stateRef, tuiCallbacks) : false;
}
