import * as reltab from "reltab";
import { getHostBridge } from "host-bridge";

export interface DistinctCacheEntry {
  values: string[];
  isComplete: boolean;
  inProgress: boolean;
  promise?: Promise<string[]>;
}

interface GetDistinctValuesResponse {
  values: string[];
  isComplete: boolean;
  fromCache: boolean;
}

const MAX_MIRROR_ENTRIES = 64;

// Small bounded mirror map for synchronous getCachedDistinctValues callers
const distinctMirror = new Map<string, string[]>();
// In-flight deduplication map keyed by `${tableName}::${columnId}`
const inFlightRequests = new Map<string, Promise<string[]>>();

function setMirrorEntry(key: string, values: string[]): void {
  if (distinctMirror.has(key)) {
    distinctMirror.delete(key);
  } else if (distinctMirror.size >= MAX_MIRROR_ENTRIES) {
    const oldestKey = distinctMirror.keys().next().value;
    if (oldestKey !== undefined) {
      distinctMirror.delete(oldestKey);
    }
  }
  distinctMirror.set(key, values);
}

/**
 * Loads distinct column values via Rust `pulex:get_distinct_values` (bounded 30K sample / 300 distinct,
 * LRU-cached in `StatsCache`), with in-flight deduplication and bounded frontend mirror cache.
 */
export async function getOrLoadDistinctValues(
  _dbc: reltab.DataSourceConnection,
  tableName: string,
  columnId: string,
  onUpdate?: (values: string[]) => void
): Promise<string[]> {
  const cacheKey = `${tableName}::${columnId}`;
  const cached = distinctMirror.get(cacheKey);
  if (cached) {
    // Refresh LRU order
    distinctMirror.delete(cacheKey);
    distinctMirror.set(cacheKey, cached);
    if (onUpdate) onUpdate(cached);
    return cached;
  }

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) {
    const vals = await existingPromise;
    if (onUpdate) onUpdate(vals);
    return vals;
  }

  const fetchPromise = (async (): Promise<string[]> => {
    try {
      const bridge = getHostBridge();
      const res = await bridge.invoke<GetDistinctValuesResponse>(
        "pulex:get_distinct_values",
        {
          tableName,
          columnId,
        }
      );
      const vals = Array.isArray(res?.values) ? res.values : [];
      setMirrorEntry(cacheKey, vals);
      if (onUpdate) onUpdate(vals);
      return vals;
    } catch (err) {
      console.warn(`[DistinctCache] Error scanning column "${columnId}":`, err);
      return [];
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, fetchPromise);
  return await fetchPromise;
}

export function getCachedDistinctValues(
  tableName: string,
  columnId: string
): string[] | null {
  const cacheKey = `${tableName}::${columnId}`;
  return distinctMirror.get(cacheKey) ?? null;
}
