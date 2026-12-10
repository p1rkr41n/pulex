import * as reltab from "reltab";
import * as log from "loglevel";
import { StateRef, mutableGet, update } from "oneref";
import type { AppState, ActiveLoadingFileInfo } from "./AppState";
import { getDefaultPageSize } from "./ViewState";
import { syncActiveTabToAppState, TabEntry } from "./tabManager";
import * as actions from "./actions";
import { getHostBridge } from "host-bridge";

function getActions(): typeof actions {
  return actions;
}

export type FileIngestStatus = "idle" | "pending" | "processing" | "ready" | "error" | "modified";

export interface FileIngestItem {
  key: string;
  canonicalPath: string;
  dsPath: reltab.DataSourcePath;
  dsc: reltab.DataSourceConnection;
  fileName: string;
  fileSizeBytes?: number;
  status: FileIngestStatus;
  percent: number;
  speedMBs?: number;
  etaSec?: number;
  statusText?: string;
  error?: string;
  priority: number;
  addedTime: number;
  version: number;
  jobId?: string;
  backendFileId?: string;
}

export const MAX_FIRST_PAGE_CACHE_BYTES = 48 * 1024 * 1024;
export const MAX_SINGLE_CACHE_ENTRY_BYTES = 16 * 1024 * 1024;
export const MAX_FIRST_PAGE_CACHE_ENTRIES = 12;

function sumArrowDataBytes(data: any): number {
  if (!data) return 0;
  let total = 0;
  const buffers = data.buffers;
  if (buffers) {
    const bufList = Array.isArray(buffers) ? buffers : Object.values(buffers);
    for (let i = 0; i < bufList.length; i++) {
      const b: any = bufList[i];
      if (b && typeof b.byteLength === "number") {
        total += b.byteLength;
      }
    }
  }
  const children = data.children;
  if (Array.isArray(children)) {
    for (let i = 0; i < children.length; i++) {
      total += sumArrowDataBytes(children[i]);
    }
  }
  return total;
}

export function estimateTableRepBytes(tableRep: reltab.TableRep): number {
  if (!tableRep) {
    return 0;
  }
  const rowCount =
    typeof (tableRep as any).getLength === "function"
      ? (tableRep as any).getLength()
      : tableRep.rowData
      ? tableRep.rowData.length
      : 0;
  if (rowCount === 0) {
    return 0;
  }

  const arrowByteLength = (tableRep as any).arrowByteLength;
  if (typeof arrowByteLength === "number" && arrowByteLength > 0) {
    return arrowByteLength;
  }

  const arrowTable = (tableRep as any).arrowTable;
  if (arrowTable) {
    let bytes = (tableRep.schema?.columns?.length || 0) * 64;
    const batches = Array.isArray(arrowTable.batches) ? arrowTable.batches : [];
    for (let i = 0; i < batches.length; i++) {
      bytes += sumArrowDataBytes(batches[i]?.data);
    }
    return Math.max(1, bytes);
  }

  if (!tableRep.rowData) {
    return 0;
  }
  const cols =
    tableRep.schema && tableRep.schema.columns && tableRep.schema.columns.length > 0
      ? tableRep.schema.columns
      : Object.keys(tableRep.rowData[0] || {});
  const sampleCount = Math.min(rowCount, 50);
  const step = Math.max(1, Math.floor(rowCount / sampleCount));
  let sampledRows = 0;
  let sampledBytes = 0;

  for (let i = 0; i < rowCount && sampledRows < sampleCount; i += step) {
    const row = tableRep.rowData[i];
    sampledRows++;
    sampledBytes += 64; // per-row JS object overhead
    if (!row) continue;
    for (let c = 0; c < cols.length; c++) {
      const val = (row as any)[cols[c]];
      if (typeof val === "string") {
        sampledBytes += val.length * 2 + 24;
      } else if (val instanceof Uint8Array) {
        sampledBytes += val.byteLength + 24;
      } else {
        sampledBytes += 16;
      }
    }
  }

  if (sampledRows === 0) {
    return 0;
  }
  return Math.ceil((sampledBytes / sampledRows) * rowCount);
}

export interface FirstPageCacheEntry {
  tableName: string;
  schema: reltab.Schema;
  fullSchema?: reltab.Schema;
  tableRep: reltab.TableRep;
  totalRowCount: number;
  pageSize: number;
  bufferPages: number;
  cachedAt: number;
  estimatedBytes?: number;
  effectiveSortKey?: [string, boolean][];
  projectedCols?: string[];
  isPartialCache?: boolean;
  baseRowCount?: number;
  filterRowCount?: number;
}

export interface PendingTabOpenEntry {
  tabId: string;
  canonicalPath: string;
  dsPath: reltab.DataSourcePath;
}

export type QueueChangeListener = () => void;

/**
 * Extracts normalized physical disk path (Canonical Path) from DataSourcePath.
 * Ensures the same underlying file is recognized whether opened from root or subfolder.
 */
export function getCanonicalPathFromDSPath(dsPath: reltab.DataSourcePath): string {
  try {
    let base = "";
    if (typeof dsPath.sourceId === "string") {
      base = dsPath.sourceId;
    } else if (
      dsPath.sourceId &&
      typeof (dsPath.sourceId as any).resourceId === "string"
    ) {
      base = (dsPath.sourceId as any).resourceId;
    }
    const cleanSub = (dsPath.path || []).filter((p) => p && p !== ".");
    let full = base;
    if (cleanSub.length > 0) {
      for (const seg of cleanSub) {
        if (!full.endsWith("\\") && !full.endsWith("/")) {
          full += "\\";
        }
        full += seg;
      }
    }
    return full.replace(/[\/\\]+/g, "\\").toLowerCase();
  } catch {
    return JSON.stringify(dsPath).toLowerCase();
  }
}

/**
 * Extracts original-case physical disk path from DataSourcePath.
 * Preserves case for case-sensitive backend matchers such as scheduler VIP promotion.
 */
function extractRawResourceId(dsPath: reltab.DataSourcePath): string {
  try {
    let base = "";
    if (typeof dsPath?.sourceId === "string") {
      base = dsPath.sourceId;
    } else if (
      dsPath?.sourceId &&
      typeof (dsPath.sourceId as any).resourceId === "string"
    ) {
      base = (dsPath.sourceId as any).resourceId;
    }
    const cleanSub = (dsPath?.path || []).filter((p) => p && p !== ".");
    if (cleanSub.length > 0 && base) {
      const lowerBase = base.toLowerCase();
      const isDbContainer =
        lowerBase.endsWith(".duckdb") ||
        lowerBase.endsWith(".sqlite") ||
        lowerBase.endsWith(".sqlite3") ||
        lowerBase.endsWith(".db");
      if (!isDbContainer) {
        let full = base;
        for (const seg of cleanSub) {
          if (!full.endsWith("\\") && !full.endsWith("/")) {
            full += "\\";
          }
          full += seg;
        }
        return full;
      }
    }
    return base;
  } catch {
    return "";
  }
}

/**
 * MultipleLoadingManager:
 * Thin reactive UI store, Multi-Tab event router, and byte-capped LRU RAM First-Page micro-cache.
 * All queue scheduling (SJF, concurrency limits, byte budgets, VIP preemption, pause/resume)
 * is owned by the Rust backend `IngestionScheduler` and mirrored via `toad:ingest-progress`
 * and `toad:ingest_queue` events.
 */
export class MultipleLoadingManager {
  private static instance: MultipleLoadingManager | null = null;

  public static getInstance(): MultipleLoadingManager {
    if (!MultipleLoadingManager.instance) {
      MultipleLoadingManager.instance = new MultipleLoadingManager();
    }
    return MultipleLoadingManager.instance;
  }

  private files: Map<string, FileIngestItem> = new Map();
  private canonicalMap: Map<string, Set<string>> = new Map();
  private listeners: Set<QueueChangeListener> = new Set();
  private stateRef: StateRef<AppState> | null = null;
  private pendingActiveOpenKey: string | null = null;
  private pendingTabOpens: Map<string, PendingTabOpenEntry> = new Map();
  private isPaused: boolean = false;
  private pauseDepth: number = 0;
  private pauseChain: Promise<void> = Promise.resolve();
  private firstPageCache: Map<string, FirstPageCacheEntry> = new Map();
  private currentRewarmSize: number = 0;
  private dispatchSeq: number = 0;
  private activeDispatchTokens: Map<string, string> = new Map();
  private finishedDispatchTokens: Set<string> = new Set();
  private cancelledKeys: Set<string> = new Set();
  private queueListenerBound: boolean = false;

  private constructor() {
    (globalThis as any).multipleLoadingManagerInstance = this;
    this.ensureQueueListenerBound();
  }

  private isTauriRuntimeBridge(): boolean {
    try {
      const bridge = getHostBridge();
      if (
        !bridge ||
        bridge.engineName !== "tauri" ||
        typeof bridge.invoke !== "function"
      ) {
        return false;
      }
      return (
        (typeof window !== "undefined" &&
          Boolean((window as any).__TAURI__?.core?.invoke)) ||
        typeof (globalThis as any).__tauriMockInvoke === "function"
      );
    } catch {
      return false;
    }
  }

  private ensureQueueListenerBound(): void {
    if (this.queueListenerBound) return;
    try {
      const bridge = getHostBridge();
      if (bridge && typeof bridge.onEvent === "function") {
        if (typeof window !== "undefined" && (window as any).__TAURI__?.event?.listen) {
          this.queueListenerBound = true;
          bridge.onEvent("toad:ingest_queue", (snap: any) => {
            this.applyQueueSnapshot(snap);
          });
        }
      }
    } catch {
      // Ignore in headless environments without Tauri event API
    }
  }

  public setConfig(_cfg: { maxConcurrentFiles?: number | string; maxConcurrentGB?: number | string }) {
    // Queue concurrency limits are owned by Rust `IngestionScheduler` via live config.ini.
  }

  public pause(): Promise<void> {
    this.pauseDepth += 1;
    this.isPaused = true;
    if (this.pauseDepth === 1 && this.isTauriRuntimeBridge()) {
      this.pauseChain = this.pauseChain.then(async () => {
        try {
          await getHostBridge().invoke("toad:ingest_pause", {});
        } catch (err) {
          log.debug("[MultipleLoading] toad:ingest_pause non-fatal error:", err);
        }
      });
    }
    return this.pauseChain;
  }

  public resume(): Promise<void> {
    if (this.pauseDepth > 0) {
      this.pauseDepth -= 1;
    }
    if (this.pauseDepth === 0) {
      this.isPaused = false;
      if (this.isTauriRuntimeBridge()) {
        this.pauseChain = this.pauseChain.then(async () => {
          try {
            await getHostBridge().invoke("toad:ingest_resume", {});
          } catch (err) {
            log.debug("[MultipleLoading] toad:ingest_resume non-fatal error:", err);
          }
        });
      }
    }
    return this.pauseChain;
  }

  public setStateRef(stateRef: StateRef<AppState>) {
    this.stateRef = stateRef;
    this.ensureQueueListenerBound();
  }

  private normalizeCanonPath(pathOrKey: string): string {
    return (pathOrKey || "").replace(/[\/\\]+/g, "\\").toLowerCase();
  }

  public registerPendingTabOpen(tabId: string, dsPath: reltab.DataSourcePath): void {
    if (!tabId || !dsPath) return;
    this.pendingTabOpens.set(tabId, {
      tabId,
      canonicalPath: this.normalizeCanonPath(getCanonicalPathFromDSPath(dsPath)),
      dsPath,
    });
  }

  public unregisterPendingTabOpen(tabId: string): void {
    if (!tabId) return;
    this.pendingTabOpens.delete(tabId);
  }

  private collectAndConsumePendingTabOpensForCanon(
    canon: string
  ): PendingTabOpenEntry[] {
    const normCanon = this.normalizeCanonPath(canon);
    const matched: PendingTabOpenEntry[] = [];
    for (const [tabId, entry] of this.pendingTabOpens.entries()) {
      if (entry.canonicalPath === normCanon) {
        matched.push(entry);
        this.pendingTabOpens.delete(tabId);
      }
    }
    return matched;
  }

  private getPendingTabIdsForCanon(canon: string): Set<string> {
    const normCanon = this.normalizeCanonPath(canon);
    const ids = new Set<string>();
    for (const [tabId, entry] of this.pendingTabOpens.entries()) {
      if (entry.canonicalPath === normCanon) {
        ids.add(tabId);
      }
    }
    return ids;
  }

  private updateTabsLoadingStateByCanon(
    canon: string,
    buildLoadingState: (
      prev: ActiveLoadingFileInfo | null
    ) => ActiveLoadingFileInfo | null,
    explicitTabIds?: Set<string>
  ): void {
    if (!this.stateRef) return;
    const normCanon = this.normalizeCanonPath(canon);
    update(this.stateRef, (st: AppState): AppState => {
      if (!st.tabs || st.tabs.isEmpty()) {
        return st;
      }
      let changed = false;
      const nextTabs = st.tabs.map((tab) => {
        const tabCanon = tab.canonicalPath
          ? this.normalizeCanonPath(tab.canonicalPath)
          : "";
        const matchesCanon = tabCanon === normCanon;
        const matchesExplicit = Boolean(
          explicitTabIds && explicitTabIds.has(tab.tabId)
        );
        if (
          (matchesCanon && tab.loadingState?.isLoading) ||
          matchesExplicit
        ) {
          const nextLoading = buildLoadingState(tab.loadingState);
          if (nextLoading !== tab.loadingState) {
            changed = true;
            return tab.set("loadingState", nextLoading) as TabEntry;
          }
        }
        return tab;
      }) as typeof st.tabs;

      if (!changed) {
        return st;
      }
      return syncActiveTabToAppState(st.set("tabs", nextTabs) as AppState);
    });
  }

  public subscribe(listener: QueueChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (err) {
        log.error("MultipleLoadingManager: listener error", err);
      }
    }
  }

  public getItem(key: string): FileIngestItem | undefined {
    return this.files.get(key);
  }

  public getItemByCanonical(canonicalPath: string): FileIngestItem | undefined {
    const keys = this.canonicalMap.get(canonicalPath);
    if (keys) {
      for (const k of keys) {
        const it = this.files.get(k);
        if (it) return it;
      }
    }
    return undefined;
  }

  public getAllItems(): FileIngestItem[] {
    return Array.from(this.files.values());
  }

  // =========================================================================
  // RAM First-Page Micro-Cache (< 2ms Instant Loading)
  // =========================================================================
  private resolveCacheKey(keyOrCanon: string): string {
    if (!keyOrCanon) return "";
    const item = this.files.get(keyOrCanon);
    if (item && item.canonicalPath) {
      return item.canonicalPath.replace(/[\/\\]+/g, "\\").toLowerCase();
    }
    if (keyOrCanon.startsWith("{") && keyOrCanon.endsWith("}")) {
      try {
        const parsed = JSON.parse(keyOrCanon);
        if (parsed && (parsed.sourceId || parsed.path)) {
          return getCanonicalPathFromDSPath(parsed);
        }
      } catch {}
    }
    return keyOrCanon.replace(/[\/\\]+/g, "\\").toLowerCase();
  }

  public getFirstPageCache(keyOrCanon: string): FirstPageCacheEntry | undefined {
    const key = this.resolveCacheKey(keyOrCanon);
    const entry = this.firstPageCache.get(key) || this.firstPageCache.get(keyOrCanon);
    if (entry) {
      entry.cachedAt = Date.now();
    }
    return entry;
  }

  public hasFirstPageCache(keyOrCanon: string): boolean {
    const key = this.resolveCacheKey(keyOrCanon);
    return this.firstPageCache.has(key) || this.firstPageCache.has(keyOrCanon);
  }

  public setFirstPageCache(keyOrCanon: string, entry: FirstPageCacheEntry): void {
    const key = this.resolveCacheKey(keyOrCanon);
    const entryBytes =
      typeof entry.estimatedBytes === "number" && entry.estimatedBytes >= 0
        ? entry.estimatedBytes
        : estimateTableRepBytes(entry.tableRep);

    if (entryBytes > MAX_SINGLE_CACHE_ENTRY_BYTES) {
      log.warn(
        `[MultipleLoading] Skipping RAM cache for ${entry.tableName}: estimated ${(entryBytes / (1024 * 1024)).toFixed(2)} MB exceeds ${(MAX_SINGLE_CACHE_ENTRY_BYTES / (1024 * 1024)).toFixed(0)} MB single-entry limit`
      );
      if (this.firstPageCache.has(key)) {
        this.firstPageCache.delete(key);
      }
      return;
    }

    // Remove existing entry for this key first to avoid double-counting bytes on overwrite
    if (this.firstPageCache.has(key)) {
      this.firstPageCache.delete(key);
    }

    const getEntryBytes = (e: FirstPageCacheEntry): number =>
      typeof e.estimatedBytes === "number" && e.estimatedBytes >= 0
        ? e.estimatedBytes
        : estimateTableRepBytes(e.tableRep);

    let totalBytes = 0;
    for (const v of this.firstPageCache.values()) {
      totalBytes += getEntryBytes(v);
    }

    while (
      this.firstPageCache.size >= MAX_FIRST_PAGE_CACHE_ENTRIES ||
      totalBytes + entryBytes > MAX_FIRST_PAGE_CACHE_BYTES
    ) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      let oldestBytes = 0;
      for (const [k, v] of this.firstPageCache.entries()) {
        if (v.cachedAt < oldestTime) {
          oldestTime = v.cachedAt;
          oldestKey = k;
          oldestBytes = getEntryBytes(v);
        }
      }
      if (oldestKey !== null) {
        this.firstPageCache.delete(oldestKey);
        totalBytes = Math.max(0, totalBytes - oldestBytes);
      } else {
        break;
      }
    }

    const storedEntry: FirstPageCacheEntry = {
      ...entry,
      estimatedBytes: entryBytes,
    };
    this.firstPageCache.set(key, storedEntry);
  }

  public clearFirstPageCache(targetKeyOrPath?: string): void {
    if (targetKeyOrPath) {
      const key = this.resolveCacheKey(targetKeyOrPath);
      this.firstPageCache.delete(key);
      this.firstPageCache.delete(targetKeyOrPath);
    } else {
      this.firstPageCache.clear();
    }
  }

  public unregisterFile(filePathOrKey: string): void {
    const canon = filePathOrKey.replace(/[\/\\]+/g, "\\").toLowerCase();
    const keySet = this.canonicalMap.get(canon);
    if (keySet) {
      for (const k of keySet) {
        this.files.delete(k);
        this.activeDispatchTokens.delete(k);
        this.cancelledKeys.delete(k);
      }
      this.canonicalMap.delete(canon);
    }
    this.files.delete(filePathOrKey);
    this.activeDispatchTokens.delete(filePathOrKey);
    this.cancelledKeys.delete(filePathOrKey);
    this.collectAndConsumePendingTabOpensForCanon(canon);
    this.clearFirstPageCache(filePathOrKey);
    this.notify();
  }

  /**
   * Reset all queued files and RAM micro-caches (used after Delete All Projects).
   */
  public clearAllItems(): void {
    this.files.clear();
    this.canonicalMap.clear();
    this.firstPageCache.clear();
    this.activeDispatchTokens.clear();
    this.finishedDispatchTokens.clear();
    this.cancelledKeys.clear();
    this.pendingActiveOpenKey = null;
    this.pendingTabOpens.clear();
    this.pauseDepth = 0;
    this.isPaused = false;
    this.notify();
  }

  /**
   * Invalidate RAM micro-caches and reset ready state for purged project files.
   */
  public invalidateFilesCache(filePaths: string[]): void {
    for (const fp of filePaths) {
      if (!fp) continue;
      this.clearFirstPageCache(fp);
      const canon = fp.replace(/[\/\\]+/g, "\\").toLowerCase();
      const keySet = this.canonicalMap.get(canon);
      if (keySet) {
        for (const k of keySet) {
          this.activeDispatchTokens.delete(k);
          const item = this.files.get(k);
          if (item && item.status === "ready") {
            this.files.set(k, {
              ...item,
              status: "modified",
              percent: 0,
              jobId: undefined,
              backendFileId: undefined,
              version: (item.version || 0) + 1,
            });
          }
        }
      }
    }
    this.notify();
  }

  /**
   * Registers files and delegates scheduling/ingestion to the Rust IngestionScheduler.
   */
  public registerFiles(
    items: {
      dsPath: reltab.DataSourcePath;
      dsc: reltab.DataSourceConnection;
      fileName: string;
      fileSizeBytes?: number;
    }[],
    stateRef?: StateRef<AppState>
  ) {
    if (stateRef) {
      this.stateRef = stateRef;
    }
    this.ensureQueueListenerBound();
    let hasNew = false;
    const now = Date.now();
    const toEnqueue: FileIngestItem[] = [];
    const enqueuedCanons = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const key = JSON.stringify(item.dsPath);
      const canonicalPath = getCanonicalPathFromDSPath(item.dsPath);

      let keySet = this.canonicalMap.get(canonicalPath);
      if (!keySet) {
        keySet = new Set();
        this.canonicalMap.set(canonicalPath, keySet);
      }
      keySet.add(key);

      const existing = this.files.get(key);
      if (existing) {
        if (existing.fileSizeBytes === undefined && item.fileSizeBytes !== undefined) {
          existing.fileSizeBytes = item.fileSizeBytes;
        }
        if (item.dsc && typeof (item.dsc as any).getCacheStatus === "function") {
          try {
            const cs = (item.dsc as any).getCacheStatus(item.dsPath);
            if (cs === "MODIFIED" && existing.status !== "modified" && existing.status !== "processing") {
              existing.status = "modified";
              existing.percent = 0;
              existing.version = (existing.version || 0) + 1;
              hasNew = true;
            }
          } catch {}
        }
      } else {
        let isAlreadyReady = false;
        for (const existingKey of keySet) {
          const ex = this.files.get(existingKey);
          if (ex && ex.status === "ready") {
            isAlreadyReady = true;
            break;
          }
        }

        let cacheStatus: reltab.CacheValidityStatus = "UNPROCESSED";
        if (item.dsc && typeof (item.dsc as any).getCacheStatus === "function") {
          try {
            cacheStatus = (item.dsc as any).getCacheStatus(item.dsPath);
          } catch {}
        } else if (item.dsc && typeof (item.dsc as any).isCacheReady === "function") {
          try {
            if ((item.dsc as any).isCacheReady(item.dsPath)) {
              cacheStatus = "VALID";
            }
          } catch {}
        }

        let initialStatus: FileIngestStatus = "pending";
        let initialPercent = 0;

        if (cacheStatus === "VALID") {
          initialStatus = "ready";
          initialPercent = 100;
        } else if (cacheStatus === "MODIFIED") {
          initialStatus = "modified";
          initialPercent = 0;
        } else if (isAlreadyReady) {
          initialStatus = "ready";
          initialPercent = 100;
        }

        const newItem: FileIngestItem = {
          key,
          canonicalPath,
          dsPath: item.dsPath,
          dsc: item.dsc,
          fileName: item.fileName,
          fileSizeBytes: item.fileSizeBytes,
          status: initialStatus,
          percent: initialPercent,
          priority: 0,
          addedTime: now + i,
          version: 1,
        };
        this.files.set(key, newItem);
        hasNew = true;

        if (
          initialStatus === "pending" &&
          !this.cancelledKeys.has(key) &&
          !enqueuedCanons.has(canonicalPath)
        ) {
          enqueuedCanons.add(canonicalPath);
          toEnqueue.push(newItem);
        }
      }
    }

    if (hasNew) {
      this.notify();
    }

    if (toEnqueue.length > 0 && this.isTauriRuntimeBridge()) {
      for (const entry of toEnqueue) {
        const siblingKeys = this.canonicalMap.get(entry.canonicalPath);
        void this.enqueueFileToBackend(entry, siblingKeys);
      }
    }
  }

  /**
   * User clicked on file: boost to highest priority for immediate loading on Rust IngestionScheduler.
   */
  public prioritize(
    keyOrCanon: string,
    stateRef?: StateRef<AppState>,
    targetTabId?: string
  ) {
    if (stateRef) {
      this.stateRef = stateRef;
    }
    this.ensureQueueListenerBound();
    const normKeyOrCanon = keyOrCanon.replace(/[\/\\]+/g, "\\").toLowerCase();
    const resolvedCacheKey = this.resolveCacheKey(keyOrCanon);
    const item =
      this.files.get(keyOrCanon) ||
      this.getItemByCanonical(normKeyOrCanon) ||
      this.getItemByCanonical(keyOrCanon) ||
      (resolvedCacheKey
        ? this.files.get(resolvedCacheKey) ||
          this.getItemByCanonical(resolvedCacheKey)
        : undefined);
    if (!item) return;
    const key = item.key;
    this.cancelledKeys.delete(key);
    const siblingKeys = this.canonicalMap.get(item.canonicalPath);
    if (siblingKeys) {
      for (const sKey of siblingKeys) {
        this.cancelledKeys.delete(sKey);
      }
    }
    const rawResourceId = extractRawResourceId(item.dsPath) || item.canonicalPath;

    if (targetTabId) {
      this.registerPendingTabOpen(targetTabId, item.dsPath);
    } else {
      this.pendingActiveOpenKey = key;
    }

    let isAlreadyProcessing = item.status === "processing";
    let activeSibling: FileIngestItem | undefined = isAlreadyProcessing ? item : undefined;
    if (!isAlreadyProcessing && siblingKeys) {
      for (const sKey of siblingKeys) {
        const sib = this.files.get(sKey);
        if (sib && sib.status === "processing") {
          isAlreadyProcessing = true;
          activeSibling = sib;
          break;
        }
      }
    }

    if (isAlreadyProcessing) {
      const updated: FileIngestItem = {
        ...item,
        priority: Date.now() + 1000000,
        version: (item.version || 0) + 1,
      };
      this.files.set(key, updated);
      if (!targetTabId) {
        this.pendingActiveOpenKey = item.key;
      }
      if (this.isTauriRuntimeBridge()) {
        const targetJobId = item.jobId || activeSibling?.jobId;
        const targetFileId = item.backendFileId || activeSibling?.backendFileId;
        getHostBridge()
          .invoke("toad:ingest_vip", {
            jobId: targetJobId,
            fileId: targetFileId,
            filePath: rawResourceId,
          })
          .catch((err) => {
            log.debug("[MultipleLoading] toad:ingest_vip non-fatal error:", err);
          });
      }
      this.notify();
      return;
    }

    if (item.status === "modified") {
      log.info(`[MultipleLoading] File ${item.fileName} marked MODIFIED, prioritizing reload with forceReopen=true`);
      this.clearFirstPageCache(item.canonicalPath);
      this.clearFirstPageCache(item.key);
      const processingItem: FileIngestItem = {
        ...item,
        status: "processing",
        percent: 0,
        priority: Date.now() + 1000000,
        jobId: undefined,
        backendFileId: undefined,
        version: (item.version || 0) + 1,
      };
      this.files.set(item.key, processingItem);
      this.notify();
      if (this.isTauriRuntimeBridge()) {
        void this.enqueueFileToBackend(processingItem, siblingKeys, {
          isVip: true,
          forceReopen: true,
        });
      }
      return;
    }

    if (item.status === "ready") {
      if (targetTabId && this.stateRef) {
        this.unregisterPendingTabOpen(targetTabId);
        void getActions().openDataSourcePath(item.dsPath, this.stateRef, undefined, {
          targetTabId,
        });
      }
      return;
    }

    if (item.dsc && typeof (item.dsc as any).getCacheStatus === "function") {
      try {
        const cStatus = (item.dsc as any).getCacheStatus(item.dsPath);
        if (cStatus === "VALID") {
          this.markReady(item.dsPath);
          if (targetTabId && this.stateRef) {
            this.unregisterPendingTabOpen(targetTabId);
            void getActions().openDataSourcePath(item.dsPath, this.stateRef, undefined, {
              targetTabId,
            });
          }
          return;
        } else if (cStatus === "MODIFIED") {
          const modItem = { ...item, status: "modified" as FileIngestStatus };
          this.files.set(key, modItem);
          this.prioritize(key, stateRef, targetTabId);
          return;
        }
      } catch {}
    } else if (item.dsc && typeof (item.dsc as any).isCacheReady === "function") {
      try {
        if ((item.dsc as any).isCacheReady(item.dsPath)) {
          this.markReady(item.dsPath);
          if (targetTabId && this.stateRef) {
            this.unregisterPendingTabOpen(targetTabId);
            void getActions().openDataSourcePath(item.dsPath, this.stateRef, undefined, {
              targetTabId,
            });
          }
          return;
        }
      } catch {}
    }

    const updated: FileIngestItem = {
      ...item,
      status: "pending",
      priority: Date.now() + 1000000,
      version: (item.version || 0) + 1,
    };
    this.files.set(key, updated);
    this.notify();

    if (this.isTauriRuntimeBridge()) {
      if (updated.jobId || updated.backendFileId) {
        getHostBridge()
          .invoke("toad:ingest_vip", {
            jobId: updated.jobId,
            fileId: updated.backendFileId,
            filePath: rawResourceId,
          })
          .catch(() => {
            void this.enqueueFileToBackend(updated, siblingKeys, { isVip: true });
          });
      } else {
        void this.enqueueFileToBackend(updated, siblingKeys, { isVip: true });
      }
    }
  }

  /**
   * Cancels an active or pending file ingestion job on both backend scheduler and local UI store.
   */
  public async cancelFile(keyOrPath: string): Promise<boolean> {
    if (!keyOrPath) return false;
    let item = this.files.get(keyOrPath);
    if (!item) {
      const canon = this.resolveCacheKey(keyOrPath);
      item = this.getItemByCanonical(canon) || this.getItemByCanonical(keyOrPath);
    }
    if (!item) {
      for (const candidate of this.files.values()) {
        if (
          candidate.jobId === keyOrPath ||
          candidate.backendFileId === keyOrPath
        ) {
          item = candidate;
          break;
        }
      }
    }
    if (!item) {
      return false;
    }

    const siblingKeys = this.canonicalMap.get(item.canonicalPath);
    let targetJobId = item.jobId;
    let targetFileId = item.backendFileId;
    if ((!targetJobId || !targetFileId) && siblingKeys) {
      for (const sKey of siblingKeys) {
        const sib = this.files.get(sKey);
        if (sib) {
          targetJobId = targetJobId || sib.jobId;
          targetFileId = targetFileId || sib.backendFileId;
        }
      }
    }

    if (this.isTauriRuntimeBridge() && (targetJobId || targetFileId)) {
      try {
        await getHostBridge().invoke("toad:ingest_cancel", {
          jobId: targetJobId,
          fileId: targetFileId,
        });
      } catch (err) {
        log.warn(`[MultipleLoading] Failed to cancel backend ingest for ${item.fileName}:`, err);
      }
    }

    const keysToReset = new Set<string>([item.key]);
    if (siblingKeys) {
      for (const sKey of siblingKeys) {
        keysToReset.add(sKey);
      }
    }

    for (const k of keysToReset) {
      this.activeDispatchTokens.delete(k);
      this.cancelledKeys.add(k);
      const cur = this.files.get(k);
      if (cur) {
        this.files.set(k, {
          ...cur,
          status: "idle",
          percent: 0,
          error: undefined,
          jobId: undefined,
          backendFileId: undefined,
          statusText: "Cancelled",
          version: (cur.version || 0) + 1,
        });
      }
    }

    if (this.pendingActiveOpenKey && keysToReset.has(this.pendingActiveOpenKey)) {
      this.pendingActiveOpenKey = null;
    }
    const cancelCanon = this.normalizeCanonPath(item.canonicalPath);
    const pendingForCanon = this.collectAndConsumePendingTabOpensForCanon(cancelCanon);
    const explicitTabIds = new Set(pendingForCanon.map((e) => e.tabId));
    if (this.stateRef) {
      const appState = mutableGet(this.stateRef);
      if (appState.tabs && !appState.tabs.isEmpty()) {
        this.updateTabsLoadingStateByCanon(cancelCanon, () => null, explicitTabIds);
      } else if (appState.activeLoadingFile && appState.activeLoadingFile.isLoading) {
        const activeCanon = appState.activeLoadingFile.dsPath
          ? getCanonicalPathFromDSPath(appState.activeLoadingFile.dsPath)
          : "";
        if (activeCanon === item.canonicalPath) {
          getActions().setActiveLoadingFile(null, this.stateRef);
        }
      }
    }

    this.notify();
    return true;
  }

  /**
   * Applies a Rust IngestionScheduler queue snapshot (`toad:ingest_queue` or `toad:get_ingest_queue`).
   */
  public applyQueueSnapshot(snap: any): void {
    if (!snap || typeof snap !== "object") {
      return;
    }
    if (typeof snap.isPaused === "boolean" && this.pauseDepth === 0) {
      this.isPaused = snap.isPaused;
    }

    const activeJobs: any[] = Array.isArray(snap.activeJobs) ? snap.activeJobs : [];
    const pendingJobs: any[] = Array.isArray(snap.pendingJobs)
      ? snap.pendingJobs
      : Array.isArray(snap.queuedJobs)
        ? snap.queuedJobs
        : [];

    const findMatchingKeys = (job: any): string[] => {
      const matched = new Set<string>();
      const jobId = typeof job?.jobId === "string" ? job.jobId : "";
      const fileId = typeof job?.fileId === "string" ? job.fileId : "";
      const filePath = typeof job?.filePath === "string" ? job.filePath : "";
      const canon = filePath ? filePath.replace(/[\/\\]+/g, "\\").toLowerCase() : "";

      if (canon) {
        const canonKeys = this.canonicalMap.get(canon);
        if (canonKeys) {
          for (const k of canonKeys) matched.add(k);
        }
      }
      for (const [k, it] of this.files.entries()) {
        if (
          (jobId && it.jobId === jobId) ||
          (fileId && (it.backendFileId === fileId || it.key === fileId)) ||
          (canon && it.canonicalPath === canon)
        ) {
          matched.add(k);
          const sibs = this.canonicalMap.get(it.canonicalPath);
          if (sibs) {
            for (const sk of sibs) matched.add(sk);
          }
        }
      }
      return Array.from(matched);
    };

    const reconciledActiveKeys = new Set<string>();
    const reconciledPendingKeys = new Set<string>();

    for (const job of activeJobs) {
      const keys = findMatchingKeys(job);
      if (keys.length === 0) continue;
      const isVip = job.priority === "Vip" || job.priority === 1 || job.priority === "vip";
      const pct =
        typeof job.percent === "number"
          ? Math.min(100, Math.max(0, job.percent))
          : undefined;
      for (const k of keys) {
        const cur = this.files.get(k);
        if (!cur) continue;
        const updated: FileIngestItem = {
          ...cur,
          jobId: job.jobId || cur.jobId,
          backendFileId: job.fileId || cur.backendFileId,
          status: "processing",
          percent: pct !== undefined ? pct : cur.percent,
          priority: isVip ? Math.max(cur.priority || 0, Date.now() + 1000000) : cur.priority,
          version: (cur.version || 0) + 1,
        };
        this.files.set(k, updated);
        reconciledActiveKeys.add(k);
      }
    }

    for (const job of pendingJobs) {
      const keys = findMatchingKeys(job);
      if (keys.length === 0) continue;
      const isVip = job.priority === "Vip" || job.priority === 1 || job.priority === "vip";
      for (const k of keys) {
        if (reconciledActiveKeys.has(k)) continue;
        const cur = this.files.get(k);
        if (!cur) continue;
        this.files.set(k, {
          ...cur,
          jobId: job.jobId || cur.jobId,
          backendFileId: job.fileId || cur.backendFileId,
          status: "pending",
          percent: 0,
          priority: isVip ? Math.max(cur.priority || 0, Date.now()) : cur.priority,
          version: (cur.version || 0) + 1,
        });
        reconciledPendingKeys.add(k);
      }
    }

    for (const [k, cur] of Array.from(this.files.entries())) {
      if (
        cur.status === "processing" &&
        cur.jobId &&
        !reconciledActiveKeys.has(k) &&
        !reconciledPendingKeys.has(k)
      ) {
        this.activeDispatchTokens.delete(k);
        this.files.set(k, {
          ...cur,
          status: "idle",
          percent: 0,
          jobId: undefined,
          backendFileId: undefined,
          version: (cur.version || 0) + 1,
        });
      }
    }

    this.notify();
  }

  /**
   * Reconciles local queue state with the Rust IngestionScheduler snapshot.
   */
  public async syncFromBackendQueue(): Promise<void> {
    if (!this.isTauriRuntimeBridge()) {
      return;
    }
    let snap: any = null;
    try {
      snap = await getHostBridge().invoke("toad:get_ingest_queue", {});
    } catch (err) {
      log.warn("[MultipleLoading] syncFromBackendQueue failed:", err);
      return;
    }
    this.applyQueueSnapshot(snap);
  }

  /**
   * Marks a DataSourcePath as ready (100%).
   * Used once a dataset is loaded into the main DataGrid or DuckDB,
   * synchronizing all nodes sharing the same canonical path.
   */
  public markReady(dsPath: reltab.DataSourcePath) {
    const key = JSON.stringify(dsPath);
    const canonicalPath = getCanonicalPathFromDSPath(dsPath);
    const matchingKeys = new Set<string>();
    matchingKeys.add(key);

    const keysForCanon = this.canonicalMap.get(canonicalPath);
    if (keysForCanon) {
      for (const k of keysForCanon) {
        matchingKeys.add(k);
      }
    }

    for (const k of matchingKeys) {
      const item = this.files.get(k);
      if (!item) {
        const seg = dsPath.path[dsPath.path.length - 1];
        const fileName =
          seg && seg !== "."
            ? seg
            : typeof (dsPath.sourceId as any)?.resourceId === "string"
            ? (dsPath.sourceId as any).resourceId.split(/[/\\]/).pop() || "dataset"
            : "dataset";
        this.files.set(k, {
          key: k,
          canonicalPath,
          dsPath,
          dsc: null as any,
          fileName,
          status: "ready",
          percent: 100,
          priority: 0,
          addedTime: Date.now(),
          version: 1,
        });
      } else {
        const updated: FileIngestItem = {
          ...item,
          status: "ready",
          percent: 100,
          error: undefined,
          version: (item.version || 0) + 1,
        };
        this.files.set(k, updated);
      }

      if (this.pendingActiveOpenKey === k) {
        this.pendingActiveOpenKey = null;
      }
    }

    this.notify();
  }

  public markError(dsPath: reltab.DataSourcePath, errMsg: string) {
    const key = JSON.stringify(dsPath);
    const canonicalPath = getCanonicalPathFromDSPath(dsPath);
    const existing = this.files.get(key) || this.getItemByCanonical(canonicalPath);
    if (existing) {
      this.files.set(existing.key, {
        ...existing,
        status: "error",
        error: errMsg,
        percent: 0,
        jobId: undefined,
        backendFileId: undefined,
        version: (existing.version || 0) + 1,
      });
      const siblingKeys = this.canonicalMap.get(existing.canonicalPath);
      if (siblingKeys) {
        for (const sKey of siblingKeys) {
          if (sKey !== existing.key) {
            const sib = this.files.get(sKey);
            if (sib) {
              this.files.set(sKey, {
                ...sib,
                status: "error",
                error: errMsg,
                percent: 0,
                jobId: undefined,
                backendFileId: undefined,
                version: (sib.version || 0) + 1,
              });
            }
          }
        }
      }
    } else {
      const seg = dsPath.path[dsPath.path.length - 1];
      const fileName =
        seg && seg !== "."
          ? seg
          : typeof (dsPath.sourceId as any)?.resourceId === "string"
            ? (dsPath.sourceId as any).resourceId.split(/[/\\]/).pop() || "dataset"
            : "dataset";
      this.files.set(key, {
        key,
        canonicalPath,
        dsPath,
        dsc: null as any,
        fileName,
        status: "error",
        error: errMsg,
        percent: 0,
        priority: 0,
        addedTime: Date.now(),
        version: 1,
      });
    }
    this.notify();
  }

  /**
   * Handles IPC ingestion progress events from DuckDB / Rust IngestionScheduler
   */
  public handleIngestProgress(
    info: {
      jobId?: string;
      fileId?: string;
      fileName?: string;
      filePath?: string;
      percent?: number;
      percentage?: number;
      stage?: string;
      rowsIngested?: number;
      status?: string;
      errorMessage?: string;
      speedMBs?: number;
      etaSec?: number;
      isOpen?: boolean;
      statusText?: string;
    },
    stateRef?: StateRef<AppState>
  ) {
    if (stateRef) {
      this.stateRef = stateRef;
    }

    const rawPathOrName = info.filePath || info.fileName || "";
    const infoCanon = rawPathOrName
      ? rawPathOrName.replace(/[\/\\]+/g, "\\").toLowerCase()
      : "";
    const infoBase =
      (info.fileName || info.filePath || "")
        .split(/[\\/]/)
        .pop()
        ?.toLowerCase() || "";

    // Locate matching item across processing items first, then all registered files
    // Priority: jobId -> backendFileId -> canonicalPath -> basename
    let matchedItem: FileIngestItem | undefined;
    const processingItems: FileIngestItem[] = [];
    for (const item of this.files.values()) {
      if (item.status === "processing") {
        processingItems.push(item);
      }
    }

    if (info.jobId) {
      for (const item of processingItems) {
        if (item.jobId === info.jobId) {
          matchedItem = item;
          break;
        }
      }
      if (!matchedItem) {
        for (const item of this.files.values()) {
          if (item.jobId === info.jobId) {
            matchedItem = item;
            break;
          }
        }
      }
    }

    if (!matchedItem && info.fileId) {
      for (const item of processingItems) {
        if (item.backendFileId === info.fileId || item.key === info.fileId) {
          matchedItem = item;
          break;
        }
      }
      if (!matchedItem) {
        for (const item of this.files.values()) {
          if (item.backendFileId === info.fileId || item.key === info.fileId) {
            matchedItem = item;
            break;
          }
        }
      }
    }

    if (!matchedItem) {
      for (const item of processingItems) {
        const activeBase =
          (item.fileName || "")
            .split(/[\\/]/)
            .pop()
            ?.toLowerCase() || "";
        if (
          (infoCanon && item.canonicalPath === infoCanon) ||
          (infoBase && infoBase === activeBase) ||
          (infoBase &&
            activeBase &&
            (infoBase.includes(activeBase) || activeBase.includes(infoBase)))
        ) {
          matchedItem = item;
          break;
        }
      }
    }

    if (!matchedItem && infoCanon) {
      matchedItem = this.getItemByCanonical(infoCanon);
    }

    if (!matchedItem && infoBase) {
      for (const item of this.files.values()) {
        const fBase =
          (item.fileName || "")
            .split(/[\\/]/)
            .pop()
            ?.toLowerCase() || "";
        if (fBase === infoBase) {
          matchedItem = item;
          break;
        }
      }
    }

    if (!matchedItem && !info.jobId && !info.fileId && processingItems.length === 1) {
      matchedItem = processingItems[0];
    }

    if (!matchedItem) {
      return;
    }

    const rawPct =
      info.percent !== undefined
        ? info.percent
        : info.percentage !== undefined
        ? info.percentage
        : 0;
    const nextPercent = Math.min(100, Math.max(0, rawPct));
    const rawStatus = typeof info.status === "string" ? info.status.toUpperCase() : "";
    const isCancelled = rawStatus === "CANCELLED" || rawStatus === "CANCELED";
    const isFailed = !isCancelled && rawStatus === "FAILED";
    const isReady =
      !isCancelled && !isFailed && (rawStatus === "READY" || nextPercent >= 100);

    const siblingKeys = this.canonicalMap.get(matchedItem.canonicalPath);

    if (isCancelled) {
      const cancelText = info.statusText || "Cancelled";
      const updated: FileIngestItem = {
        ...matchedItem,
        percent: 0,
        status: "idle",
        error: undefined,
        jobId: undefined,
        backendFileId: undefined,
        statusText: cancelText,
        version: (matchedItem.version || 0) + 1,
      };
      this.activeDispatchTokens.delete(updated.key);
      this.cancelledKeys.add(updated.key);
      this.files.set(updated.key, updated);

      if (siblingKeys) {
        for (const sKey of siblingKeys) {
          if (sKey !== updated.key) {
            this.activeDispatchTokens.delete(sKey);
            this.cancelledKeys.add(sKey);
            const sib = this.files.get(sKey);
            if (sib) {
              this.files.set(sKey, {
                ...sib,
                percent: 0,
                status: "idle",
                error: undefined,
                jobId: undefined,
                backendFileId: undefined,
                statusText: cancelText,
                version: (sib.version || 0) + 1,
              });
            }
          }
        }
      }

      const wasPendingOpen =
        this.pendingActiveOpenKey === updated.key ||
        Boolean(siblingKeys && this.pendingActiveOpenKey && siblingKeys.has(this.pendingActiveOpenKey));
      if (wasPendingOpen) {
        this.pendingActiveOpenKey = null;
      }

      const cancelCanon = this.normalizeCanonPath(updated.canonicalPath);
      const pendingForCanon = this.collectAndConsumePendingTabOpensForCanon(cancelCanon);
      const explicitTabIds = new Set(pendingForCanon.map((e) => e.tabId));

      if (this.stateRef) {
        const appState = mutableGet(this.stateRef);
        if (appState.tabs && !appState.tabs.isEmpty()) {
          this.updateTabsLoadingStateByCanon(cancelCanon, () => null, explicitTabIds);
        } else if (appState.activeLoadingFile && appState.activeLoadingFile.isLoading) {
          const activeCanon = appState.activeLoadingFile.dsPath
            ? getCanonicalPathFromDSPath(appState.activeLoadingFile.dsPath)
            : "";
          if (activeCanon === updated.canonicalPath || wasPendingOpen) {
            getActions().setActiveLoadingFile(null, this.stateRef);
          }
        }
      }

      this.notify();
      return;
    }

    if (isFailed) {
      const errMsg = info.errorMessage || "Ingestion failed";
      const updated: FileIngestItem = {
        ...matchedItem,
        percent: 0,
        status: "error",
        error: errMsg,
        jobId: undefined,
        backendFileId: undefined,
        statusText: info.statusText || `Error: ${errMsg}`,
        version: (matchedItem.version || 0) + 1,
      };
      this.activeDispatchTokens.delete(updated.key);
      this.cancelledKeys.add(updated.key);
      this.files.set(updated.key, updated);

      if (siblingKeys) {
        for (const sKey of siblingKeys) {
          if (sKey !== updated.key) {
            this.activeDispatchTokens.delete(sKey);
            this.cancelledKeys.add(sKey);
            const sib = this.files.get(sKey);
            if (sib) {
              this.files.set(sKey, {
                ...sib,
                percent: 0,
                status: "error",
                error: errMsg,
                jobId: undefined,
                backendFileId: undefined,
                statusText: updated.statusText,
                version: (sib.version || 0) + 1,
              });
            }
          }
        }
      }

      const wasPendingOpen =
        this.pendingActiveOpenKey === updated.key ||
        Boolean(siblingKeys && this.pendingActiveOpenKey && siblingKeys.has(this.pendingActiveOpenKey));
      if (wasPendingOpen) {
        this.pendingActiveOpenKey = null;
      }

      const failCanon = this.normalizeCanonPath(updated.canonicalPath);
      const pendingForCanon = this.collectAndConsumePendingTabOpensForCanon(failCanon);
      const explicitTabIds = new Set(pendingForCanon.map((e) => e.tabId));

      if (this.stateRef) {
        const appState = mutableGet(this.stateRef);
        if (appState.tabs && !appState.tabs.isEmpty()) {
          this.updateTabsLoadingStateByCanon(
            failCanon,
            () => ({
              isLoading: false,
              fileName: updated.fileName,
              dsPath: updated.dsPath,
              percent: 0,
              error: errMsg,
            }),
            explicitTabIds
          );
        } else {
          const activeCanon = appState.activeLoadingFile?.dsPath
            ? getCanonicalPathFromDSPath(appState.activeLoadingFile.dsPath)
            : "";
          if (
            (appState.activeLoadingFile &&
              appState.activeLoadingFile.isLoading &&
              activeCanon === updated.canonicalPath) ||
            wasPendingOpen
          ) {
            getActions().setActiveLoadingFile(
              {
                isLoading: false,
                fileName: updated.fileName,
                dsPath: updated.dsPath,
                percent: 0,
                error: errMsg,
              },
              this.stateRef
            );
          }
        }
      }

      this.notify();
      return;
    }

    if (isReady) {
      if (matchedItem.status === "ready") {
        return;
      }
      const preReady: FileIngestItem = {
        ...matchedItem,
        percent: 100,
        speedMBs: info.speedMBs !== undefined ? info.speedMBs : matchedItem.speedMBs,
        etaSec: info.etaSec !== undefined ? info.etaSec : matchedItem.etaSec,
        statusText: info.statusText || "Ready",
      };
      this.files.set(preReady.key, preReady);
      if (this.stateRef) {
        const appState = mutableGet(this.stateRef);
        if (appState.tabs && !appState.tabs.isEmpty()) {
          const readyCanon = this.normalizeCanonPath(preReady.canonicalPath);
          const pendingTabIds = this.getPendingTabIdsForCanon(readyCanon);
          this.updateTabsLoadingStateByCanon(
            readyCanon,
            (prev) => ({
              isLoading: true,
              fileName: prev?.fileName || preReady.fileName,
              dsPath: prev?.dsPath || preReady.dsPath,
              percent: 100,
              speedMBs: preReady.speedMBs,
              etaSec: preReady.etaSec,
              statusText: preReady.statusText,
            }),
            pendingTabIds
          );
        } else if (appState.activeLoadingFile && appState.activeLoadingFile.isLoading) {
          const activeCanon = appState.activeLoadingFile.dsPath
            ? getCanonicalPathFromDSPath(appState.activeLoadingFile.dsPath)
            : "";
          if (
            activeCanon === preReady.canonicalPath ||
            this.pendingActiveOpenKey === preReady.key
          ) {
            getActions().setActiveLoadingFile(
              {
                ...appState.activeLoadingFile,
                percent: 100,
                speedMBs: preReady.speedMBs,
                etaSec: preReady.etaSec,
                statusText: preReady.statusText,
              },
              this.stateRef
            );
          }
        }
      }
      void this.finishReadyItem(preReady, siblingKeys, {
        dispatchToken: this.activeDispatchTokens.get(preReady.key),
      });
      return;
    }

    const computedStatusText =
      info.statusText ||
      (info.stage
        ? `Stage: ${info.stage}${
            info.rowsIngested
              ? ` (${Number(info.rowsIngested).toLocaleString()} rows)`
              : ""
          }`
        : matchedItem.statusText);

    const updated: FileIngestItem = {
      ...matchedItem,
      percent: nextPercent,
      status: "processing",
      speedMBs: info.speedMBs !== undefined ? info.speedMBs : matchedItem.speedMBs,
      etaSec: info.etaSec !== undefined ? info.etaSec : matchedItem.etaSec,
      statusText: computedStatusText,
      version: (matchedItem.version || 0) + 1,
    };
    this.files.set(updated.key, updated);

    if (siblingKeys) {
      for (const sKey of siblingKeys) {
        if (sKey !== updated.key) {
          const sib = this.files.get(sKey);
          if (sib) {
            this.files.set(sKey, {
              ...sib,
              percent: nextPercent,
              status: "processing",
              speedMBs: updated.speedMBs,
              etaSec: updated.etaSec,
              statusText: updated.statusText,
              version: (sib.version || 0) + 1,
            });
          }
        }
      }
    }

    // Sync to matching tabs (or legacy activeLoadingFile when no tabs exist)
    if (this.stateRef) {
      const appState = mutableGet(this.stateRef);
      if (appState.tabs && !appState.tabs.isEmpty()) {
        const progCanon = this.normalizeCanonPath(updated.canonicalPath);
        const pendingTabIds = this.getPendingTabIdsForCanon(progCanon);
        this.updateTabsLoadingStateByCanon(
          progCanon,
          (prev) => ({
            isLoading: true,
            fileName: prev?.fileName || updated.fileName,
            dsPath: prev?.dsPath || updated.dsPath,
            percent: updated.percent,
            speedMBs: updated.speedMBs,
            etaSec: updated.etaSec,
            statusText: computedStatusText,
          }),
          pendingTabIds
        );
      } else if (
        appState.activeLoadingFile &&
        appState.activeLoadingFile.isLoading
      ) {
        const activeCanon = appState.activeLoadingFile.dsPath
          ? getCanonicalPathFromDSPath(appState.activeLoadingFile.dsPath)
          : "";
        const activeBase = (matchedItem.fileName || "")
          .split(/[\\/]/)
          .pop()
          ?.toLowerCase() || "";

        if (
          activeCanon === updated.canonicalPath ||
          appState.activeLoadingFile.fileName.toLowerCase() === activeBase ||
          this.pendingActiveOpenKey === matchedItem.key
        ) {
          getActions().setActiveLoadingFile(
            {
              ...appState.activeLoadingFile,
              percent: updated.percent,
              speedMBs: updated.speedMBs,
              etaSec: updated.etaSec,
              statusText: computedStatusText,
            },
            this.stateRef
          );
        }
      }
    }

    this.notify();
  }

  public stopPollingLoop(): void {}

  private async enqueueFileToBackend(
    targetItem: FileIngestItem,
    siblingKeys?: Set<string>,
    options?: { isVip?: boolean; forceReopen?: boolean }
  ): Promise<void> {
    if (!this.isTauriRuntimeBridge()) {
      return;
    }
    const dispatchToken = `${targetItem.key}#${++this.dispatchSeq}`;
    this.activeDispatchTokens.set(targetItem.key, dispatchToken);
    const rawResourceId =
      extractRawResourceId(targetItem.dsPath) || targetItem.canonicalPath;
    const isVip = Boolean(options?.isVip) || (targetItem.priority || 0) > 0;

    try {
      const res: any = await getHostBridge().invoke("toad:ingest_file", {
        filePath: rawResourceId,
        fileId: targetItem.key,
        priority: isVip ? "vip" : "normal",
        isVip,
      });

      const latest = this.files.get(targetItem.key);
      if (!latest || latest.status === "idle") {
        return;
      }

      const updatedWithIds: FileIngestItem = {
        ...latest,
        jobId: res?.jobId ?? latest.jobId,
        backendFileId: res?.fileId ?? latest.backendFileId,
      };
      this.files.set(updatedWithIds.key, updatedWithIds);
      if (siblingKeys) {
        for (const sKey of siblingKeys) {
          if (sKey !== updatedWithIds.key) {
            const sib = this.files.get(sKey);
            if (sib) {
              this.files.set(sKey, {
                ...sib,
                jobId: updatedWithIds.jobId,
                backendFileId: updatedWithIds.backendFileId,
              });
            }
          }
        }
      }

      const resStatus =
        typeof res?.status === "string" ? res.status.toUpperCase() : "";
      if (resStatus === "READY") {
        await this.finishReadyItem(updatedWithIds, siblingKeys, {
          forceReopen: options?.forceReopen,
          dispatchToken,
        });
      } else if (resStatus === "FAILED") {
        this.failWorkerItem(
          updatedWithIds,
          siblingKeys,
          res?.errorMessage || "Ingestion failed"
        );
      } else if (resStatus === "CANCELLED" || resStatus === "CANCELED") {
        this.cancelWorkerItem(updatedWithIds, siblingKeys);
      }
    } catch (err: any) {
      this.failWorkerItem(
        targetItem,
        siblingKeys,
        err?.message || String(err)
      );
    }
  }

  private async openTableViewForCache(
    dsPath: reltab.DataSourcePath,
    pageSize: number,
    forceReopen: boolean = false
  ): Promise<FirstPageCacheEntry | null> {
    if (!this.isTauriRuntimeBridge()) {
      return null;
    }
    const bridge = getHostBridge();
    if (typeof bridge.invokeBinary !== "function") {
      return null;
    }
    const showRecordCount = Boolean(
      this.stateRef ? mutableGet(this.stateRef).showRecordCount : true
    );
    const u8 = await bridge.invokeBinary("pulex:open_table_view", {
      dsPath,
      forceReopen,
      showRecordCount,
      pageSize,
    });
    if (!u8 || u8.byteLength === 0) {
      return null;
    }
    let tableRep = reltab.arrowIPCToTableRep(u8);
    const rawMeta = (tableRep as any).arrowTable?.schema?.metadata;
    const getMeta = (metaKey: string): string | undefined =>
      rawMeta instanceof Map ? rawMeta.get(metaKey) : rawMeta?.[metaKey];

    const openMetaStr = getMeta("pulexOpenMeta");
    const viewMetaStr = getMeta("pulexViewMeta");
    if (!openMetaStr || !viewMetaStr) {
      return null;
    }
    const openMeta = JSON.parse(openMetaStr);
    if (openMeta.isContainer || !openMeta.tableName || !openMeta.baseSchema) {
      return null;
    }
    const viewMeta = JSON.parse(viewMetaStr);
    const baseSchema = reltab.Schema.fromJSON(openMeta.baseSchema);
    if (baseSchema && tableRep.schema) {
      let nextSchema = tableRep.schema;
      for (const cid of tableRep.schema.columns) {
        const baseDn = baseSchema.displayName(cid);
        if (baseDn && baseDn !== cid) {
          nextSchema = nextSchema.withDisplayName(cid, baseDn);
        }
      }
      if (nextSchema !== tableRep.schema) {
        tableRep =
          typeof (tableRep as any).withSchema === "function"
            ? (tableRep as any).withSchema(nextSchema)
            : new reltab.TableRep(nextSchema, tableRep.rowData);
      }
    }

    const colCount = baseSchema.columns.length;
    const effectiveColCount = colCount > 100 ? 100 : colCount;
    const bufferPages = effectiveColCount <= 50 ? 3 : 1;

    return {
      tableName: openMeta.tableName,
      schema: tableRep.schema,
      fullSchema: baseSchema,
      tableRep,
      totalRowCount: viewMeta.totalRowCount ?? viewMeta.baseRowCount ?? 0,
      pageSize: viewMeta.pageSize || pageSize,
      bufferPages,
      cachedAt: Date.now(),
      effectiveSortKey: viewMeta.effectiveSortKey || [],
      projectedCols: viewMeta.projectedCols || openMeta.displayColumns || [],
      isPartialCache: Boolean(viewMeta.isPartialCache),
      baseRowCount: viewMeta.baseRowCount,
      filterRowCount: viewMeta.filterRowCount,
    };
  }

  private async finishReadyItem(
    processingItem: FileIngestItem,
    siblingKeys?: Set<string>,
    options?: {
      forceReopen?: boolean;
      dispatchToken?: string;
    }
  ): Promise<void> {
    const token =
      options?.dispatchToken ||
      this.activeDispatchTokens.get(processingItem.key) ||
      (processingItem.jobId
        ? `job:${processingItem.jobId}`
        : `key:${processingItem.key}:v${processingItem.version || 0}`);

    if (this.finishedDispatchTokens.has(token)) {
      return;
    }
    this.finishedDispatchTokens.add(token);
    if (this.finishedDispatchTokens.size > 512) {
      const oldest = this.finishedDispatchTokens.values().next().value;
      if (oldest !== undefined) {
        this.finishedDispatchTokens.delete(oldest);
      }
    }

    const resolvedSiblings =
      siblingKeys || this.canonicalMap.get(processingItem.canonicalPath);

    const postCheck = this.files.get(processingItem.key);
    if (!postCheck || postCheck.status === "idle") {
      return;
    }

    // 1-shot pulex:open_table_view RAM micro-cache warm-up
    try {
      const pSize = getDefaultPageSize();
      const cacheEntry = await this.openTableViewForCache(
        processingItem.dsPath,
        pSize,
        options?.forceReopen === true
      );
      if (cacheEntry) {
        this.setFirstPageCache(processingItem.canonicalPath, cacheEntry);
        this.setFirstPageCache(processingItem.key, cacheEntry);
        log.info(
          `[MultipleLoading] Pre-warmed RAM Cache via pulex:open_table_view for ${processingItem.fileName} (${cacheEntry.totalRowCount} rows, ${cacheEntry.tableRep.rowData.length} cached rows, pageSize: ${cacheEntry.pageSize})`
        );
      }
    } catch (cacheErr: any) {
      log.warn(
        `[MultipleLoading] Failed to pre-warm RAM cache for ${processingItem.fileName}:`,
        cacheErr
      );
    }

    const latest = this.files.get(processingItem.key) || processingItem;
    if (latest.status === "idle") {
      return;
    }

    const readyItem: FileIngestItem = {
      ...latest,
      status: "ready",
      percent: 100,
      error: undefined,
      statusText: "Ready",
      version: (latest.version || 0) + 1,
    };
    this.files.set(readyItem.key, readyItem);

    if (resolvedSiblings) {
      for (const sKey of resolvedSiblings) {
        if (sKey !== readyItem.key) {
          const sib = this.files.get(sKey);
          if (sib) {
            this.files.set(sKey, {
              ...sib,
              status: "ready",
              percent: 100,
              error: undefined,
              statusText: "Ready",
              version: (sib.version || 0) + 1,
            });
          }
        }
      }
    }

    this.notify();

    // Route ready completion to any waiting tabs (and fallback to legacy single-view open)
    const readyCanon = this.normalizeCanonPath(readyItem.canonicalPath);
    const pendingForCanon = this.collectAndConsumePendingTabOpensForCanon(readyCanon);
    const waitingTabsMap = new Map<string, reltab.DataSourcePath>();
    for (const entry of pendingForCanon) {
      waitingTabsMap.set(entry.tabId, entry.dsPath);
    }

    let hasAnyTabs = false;
    if (this.stateRef) {
      const appState = mutableGet(this.stateRef);
      hasAnyTabs = Boolean(appState.tabs && !appState.tabs.isEmpty());
      if (hasAnyTabs) {
        appState.tabs.forEach((tab) => {
          const tabCanon = tab.canonicalPath
            ? this.normalizeCanonPath(tab.canonicalPath)
            : "";
          if (tabCanon === readyCanon && tab.loadingState?.isLoading) {
            if (!waitingTabsMap.has(tab.tabId)) {
              waitingTabsMap.set(tab.tabId, tab.dsPath || readyItem.dsPath);
            }
          }
        });
      }
    }

    if (waitingTabsMap.size > 0 && this.stateRef) {
      this.pendingActiveOpenKey = null;
      const waitingTabIds = new Set(waitingTabsMap.keys());
      this.updateTabsLoadingStateByCanon(readyCanon, () => null, waitingTabIds);
      for (const [tabId, tabDsPath] of waitingTabsMap.entries()) {
        await getActions().openDataSourcePath(tabDsPath, this.stateRef, undefined, {
          targetTabId: tabId,
        });
      }
      return;
    }

    let shouldOpenOnMain = false;
    const isPendingOpen =
      this.pendingActiveOpenKey === processingItem.key ||
      Boolean(
        resolvedSiblings &&
          this.pendingActiveOpenKey &&
          resolvedSiblings.has(this.pendingActiveOpenKey)
      );
    if (this.stateRef && !hasAnyTabs) {
      const appState = mutableGet(this.stateRef);
      if (
        appState.activeLoadingFile &&
        appState.activeLoadingFile.isLoading
      ) {
        const activeCanon = appState.activeLoadingFile.dsPath
          ? getCanonicalPathFromDSPath(appState.activeLoadingFile.dsPath)
          : "";
        if (activeCanon === readyItem.canonicalPath || isPendingOpen) {
          shouldOpenOnMain = true;
        }
      } else if (isPendingOpen) {
        shouldOpenOnMain = true;
      }
    }

    if (shouldOpenOnMain && this.stateRef) {
      this.pendingActiveOpenKey = null;
      getActions().setActiveLoadingFile(null, this.stateRef);
      await getActions().openDataSourcePath(processingItem.dsPath, this.stateRef);
    }
  }

  private failWorkerItem(
    targetItem: FileIngestItem,
    siblingKeys: Set<string> | undefined,
    errMsg: string
  ) {
    log.error(
      `[MultipleLoading] Error loading file ${targetItem.fileName}:`,
      errMsg
    );
    const latest = this.files.get(targetItem.key) || targetItem;
    const errorItem: FileIngestItem = {
      ...latest,
      status: "error",
      percent: 0,
      error: errMsg,
      jobId: undefined,
      backendFileId: undefined,
      version: (latest.version || 0) + 1,
    };
    this.files.set(errorItem.key, errorItem);
    this.activeDispatchTokens.delete(targetItem.key);
    this.cancelledKeys.add(targetItem.key);

    if (siblingKeys) {
      for (const sKey of siblingKeys) {
        if (sKey !== targetItem.key) {
          this.activeDispatchTokens.delete(sKey);
          this.cancelledKeys.add(sKey);
          const sib = this.files.get(sKey);
          if (sib) {
            this.files.set(sKey, {
              ...sib,
              status: "error",
              percent: 0,
              error: errMsg,
              jobId: undefined,
              backendFileId: undefined,
              version: (sib.version || 0) + 1,
            });
          }
        }
      }
    }
    this.notify();

    const failCanon = this.normalizeCanonPath(targetItem.canonicalPath);
    const pendingForCanon = this.collectAndConsumePendingTabOpensForCanon(failCanon);
    const explicitTabIds = new Set(pendingForCanon.map((e) => e.tabId));

    const wasPendingOpen =
      this.pendingActiveOpenKey === targetItem.key ||
      Boolean(siblingKeys && this.pendingActiveOpenKey && siblingKeys.has(this.pendingActiveOpenKey));
    if (wasPendingOpen) {
      this.pendingActiveOpenKey = null;
    }

    if (this.stateRef) {
      const appState = mutableGet(this.stateRef);
      if (appState.tabs && !appState.tabs.isEmpty()) {
        this.updateTabsLoadingStateByCanon(
          failCanon,
          () => ({
            isLoading: false,
            fileName: targetItem.fileName,
            dsPath: targetItem.dsPath,
            percent: 0,
            error: errorItem.error,
          }),
          explicitTabIds
        );
      } else if (wasPendingOpen) {
        getActions().setActiveLoadingFile(
          {
            isLoading: false,
            fileName: targetItem.fileName,
            dsPath: targetItem.dsPath,
            percent: 0,
            error: errorItem.error,
          },
          this.stateRef
        );
      }
    }
  }

  private cancelWorkerItem(
    targetItem: FileIngestItem,
    siblingKeys: Set<string> | undefined
  ) {
    const latest = this.files.get(targetItem.key) || targetItem;
    this.files.set(targetItem.key, {
      ...latest,
      status: "idle",
      percent: 0,
      error: undefined,
      jobId: undefined,
      backendFileId: undefined,
      statusText: "Cancelled",
      version: (latest.version || 0) + 1,
    });
    this.activeDispatchTokens.delete(targetItem.key);
    this.cancelledKeys.add(targetItem.key);

    if (siblingKeys) {
      for (const sKey of siblingKeys) {
        if (sKey !== targetItem.key) {
          this.activeDispatchTokens.delete(sKey);
          this.cancelledKeys.add(sKey);
          const sib = this.files.get(sKey);
          if (sib) {
            this.files.set(sKey, {
              ...sib,
              status: "idle",
              percent: 0,
              error: undefined,
              jobId: undefined,
              backendFileId: undefined,
              statusText: "Cancelled",
              version: (sib.version || 0) + 1,
            });
          }
        }
      }
    }

    const cancelCanon = this.normalizeCanonPath(targetItem.canonicalPath);
    const pendingForCanon = this.collectAndConsumePendingTabOpensForCanon(cancelCanon);
    const explicitTabIds = new Set(pendingForCanon.map((e) => e.tabId));

    const wasPendingOpen =
      this.pendingActiveOpenKey === targetItem.key ||
      Boolean(siblingKeys && this.pendingActiveOpenKey && siblingKeys.has(this.pendingActiveOpenKey));
    if (wasPendingOpen) {
      this.pendingActiveOpenKey = null;
    }
    if (this.stateRef) {
      const appState = mutableGet(this.stateRef);
      if (appState.tabs && !appState.tabs.isEmpty()) {
        this.updateTabsLoadingStateByCanon(cancelCanon, () => null, explicitTabIds);
      } else if (wasPendingOpen) {
        getActions().setActiveLoadingFile(null, this.stateRef);
      }
    }

    this.notify();
  }

  /**
   * Re-warm RAM Buffer Cache for all ready files via 1-shot pulex:open_table_view when pageSize changes
   */
  public async rewarmAllReadyCaches(newSize: number): Promise<void> {
    this.currentRewarmSize = newSize;
    if (!this.isTauriRuntimeBridge()) {
      return;
    }
    const readyItems = Array.from(this.files.values()).filter(
      (it) => it.status === "ready"
    );
    const seenCanons = new Set<string>();
    for (const it of readyItems) {
      if (this.currentRewarmSize !== newSize) {
        log.info(
          `[MultipleLoading] Aborting rewarmAllReadyCaches(${newSize}) because a newer rewarm target (${this.currentRewarmSize}) is active`
        );
        return;
      }
      if (seenCanons.has(it.canonicalPath)) continue;
      seenCanons.add(it.canonicalPath);
      try {
        const existing =
          this.getFirstPageCache(it.canonicalPath) || this.getFirstPageCache(it.key);
        if (
          existing &&
          existing.pageSize === newSize &&
          existing.tableRep &&
          existing.tableRep.rowData.length > 0
        ) {
          continue;
        }

        const updated = await this.openTableViewForCache(it.dsPath, newSize, false);
        if (this.currentRewarmSize !== newSize) {
          return;
        }
        if (updated) {
          this.setFirstPageCache(it.canonicalPath, updated);
          this.setFirstPageCache(it.key, updated);
          log.info(
            `[MultipleLoading] Re-warmed RAM Cache via pulex:open_table_view for ${it.fileName} (${updated.totalRowCount} rows, ${updated.tableRep.rowData.length} cached rows, pageSize: ${newSize})`
          );
        }
      } catch (err) {
        log.warn(`[MultipleLoading] Error re-warming cache for ${it.fileName}:`, err);
      }
    }
  }

  public clearPendingActiveOpen() {
    this.pendingActiveOpenKey = null;
  }

  public clear() {
    this.files.clear();
    this.canonicalMap.clear();
    this.activeDispatchTokens.clear();
    this.finishedDispatchTokens.clear();
    this.cancelledKeys.clear();
    this.pendingActiveOpenKey = null;
    this.pendingTabOpens.clear();
    this.notify();
  }
}
