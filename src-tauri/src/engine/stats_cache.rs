//! stats_cache.rs
//!
//! In-memory Column Cardinality & Summary Statistics Cache.
//! Caches column min/max, distinct count, and null percentage to accelerate UI rendering.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

pub const MAX_DISTINCT_CACHE_COLS: usize = 128;
pub const DISTINCT_SAMPLE_LIMIT: usize = 30_000;
pub const DISTINCT_DEFAULT_LIMIT: usize = 300;
pub const DISTINCT_MAX_LIMIT: usize = 500;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetDistinctValuesRequest {
    #[serde(alias = "table_name")]
    pub table_name: String,
    #[serde(alias = "column_id")]
    pub column_id: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GetDistinctValuesResponse {
    pub values: Vec<String>,
    pub is_complete: bool,
    pub from_cache: bool,
}

// ============================================================================
// COLUMN STATS DTO
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "statsType")]
pub enum ColumnStatsDto {
    #[serde(rename = "numeric")]
    Numeric {
        min: Option<f64>,
        max: Option<f64>,
        #[serde(rename = "approxUnique")]
        approx_unique: Option<i64>,
        count: i64,
        #[serde(rename = "pctNull")]
        pct_null: Option<f64>,
    },
    #[serde(rename = "text")]
    Text {
        min: Option<f64>,
        max: Option<f64>,
        #[serde(rename = "approxUnique")]
        approx_unique: Option<i64>,
        count: i64,
        #[serde(rename = "pctNull")]
        pct_null: Option<f64>,
    },
}

pub type ColumnStatsMap = HashMap<String, ColumnStatsDto>;

#[derive(Debug, Clone)]
struct CacheEntry {
    stats: ColumnStatsMap,
    row_count: Option<i64>,
    created_at: Instant,
    last_accessed: Instant,
}

#[derive(Debug, Clone)]
struct DistinctCacheEntry {
    values: Vec<String>,
    is_complete: bool,
    created_at: Instant,
    last_accessed: Instant,
}

pub struct StatsCache {
    entries: RwLock<HashMap<String, CacheEntry>>,
    distinct_entries: RwLock<HashMap<String, DistinctCacheEntry>>,
    ttl: Duration,
    max_entries: usize,
}

impl StatsCache {
    pub fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
            distinct_entries: RwLock::new(HashMap::new()),
            ttl,
            max_entries,
        }
    }

    pub fn default_cache() -> Self {
        Self::new(Duration::from_secs(600), 256) // 10 min TTL, 256 entries
    }

    pub fn distinct_key(table_name: &str, column_id: &str) -> String {
        format!("{}::{}", table_name, column_id)
    }

    /// Retrieve cached statistics for a given table or query fingerprint
    pub async fn get(&self, key: &str) -> Option<ColumnStatsMap> {
        let mut map = self.entries.write().await;
        if let Some(entry) = map.get_mut(key) {
            if entry.created_at.elapsed() < self.ttl {
                entry.last_accessed = Instant::now();
                return Some(entry.stats.clone());
            } else {
                map.remove(key);
            }
        }
        None
    }

    /// Retrieve cached row count if available
    pub async fn get_row_count(&self, key: &str) -> Option<i64> {
        let mut map = self.entries.write().await;
        if let Some(entry) = map.get_mut(key) {
            if entry.created_at.elapsed() < self.ttl {
                entry.last_accessed = Instant::now();
                return entry.row_count;
            } else {
                map.remove(key);
            }
        }
        None
    }

    /// Store computed statistics in the cache
    pub async fn insert(&self, key: String, stats: ColumnStatsMap, row_count: Option<i64>) {
        let mut map = self.entries.write().await;
        if map.len() >= self.max_entries && !map.contains_key(&key) {
            // Evict oldest accessed entry
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.last_accessed)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        let now = Instant::now();
        map.insert(
            key,
            CacheEntry {
                stats,
                row_count,
                created_at: now,
                last_accessed: now,
            },
        );
    }

    /// Invalidate a specific cache entry
    pub async fn invalidate(&self, key: &str) {
        let mut map = self.entries.write().await;
        map.remove(key);
    }

    /// Invalidate all stats & distinct cache entries belonging to `table_name`
    pub async fn invalidate_table(&self, table_name: &str) {
        let prefix = format!("{}::", table_name);
        {
            let mut map = self.entries.write().await;
            map.retain(|k, _| k != table_name && !k.starts_with(&prefix));
        }
        {
            let mut dmap = self.distinct_entries.write().await;
            dmap.retain(|k, _| !k.starts_with(&prefix));
        }
    }

    /// Retrieve cached distinct values for `(table_name, column_id)`
    pub async fn get_distinct(&self, table_name: &str, column_id: &str) -> Option<(Vec<String>, bool)> {
        let key = Self::distinct_key(table_name, column_id);
        let mut map = self.distinct_entries.write().await;
        if let Some(entry) = map.get_mut(&key) {
            if entry.created_at.elapsed() < self.ttl {
                entry.last_accessed = Instant::now();
                return Some((entry.values.clone(), entry.is_complete));
            } else {
                map.remove(&key);
            }
        }
        None
    }

    /// Store distinct values for `(table_name, column_id)` with bounded LRU eviction (`MAX_DISTINCT_CACHE_COLS = 128`)
    pub async fn insert_distinct(
        &self,
        table_name: &str,
        column_id: &str,
        values: Vec<String>,
        is_complete: bool,
    ) {
        let key = Self::distinct_key(table_name, column_id);
        let mut map = self.distinct_entries.write().await;
        if map.len() >= MAX_DISTINCT_CACHE_COLS && !map.contains_key(&key) {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.last_accessed)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        let now = Instant::now();
        map.insert(
            key,
            DistinctCacheEntry {
                values,
                is_complete,
                created_at: now,
                last_accessed: now,
            },
        );
    }

    /// Current number of cached distinct-value columns
    pub async fn distinct_len(&self) -> usize {
        self.distinct_entries.read().await.len()
    }

    /// Clear all entries (both column stats and distinct values)
    pub async fn clear(&self) {
        {
            let mut map = self.entries.write().await;
            map.clear();
        }
        {
            let mut dmap = self.distinct_entries.write().await;
            dmap.clear();
        }
    }

    /// Current number of items in cache
    pub async fn len(&self) -> usize {
        self.entries.read().await.len()
    }

    /// Check if cache is empty
    pub async fn is_empty(&self) -> bool {
        self.entries.read().await.is_empty()
    }
}

/// Execute bounded distinct-value sampling query directly on a DuckDB connection.
/// Samples up to 30,000 rows, excludes NULLs, sorts ASC, and clamps output to `1..=500` (default 300).
pub fn query_distinct_values_on_conn(
    conn: &duckdb::Connection,
    table_name: &str,
    column_id: &str,
    out_limit: usize,
) -> Result<(Vec<String>, bool), String> {
    let clamped_limit = out_limit.clamp(1, DISTINCT_MAX_LIMIT);
    let probe_limit = clamped_limit + 1;
    let safe_col = column_id.replace('"', "\"\"");
    let safe_table = table_name.replace('"', "\"\"");

    let sql = format!(
        "WITH _sample AS MATERIALIZED (SELECT \"{col}\" AS _raw FROM \"{tbl}\" LIMIT {sample}) \
         SELECT DISTINCT _raw::VARCHAR AS val \
         FROM _sample \
         WHERE _raw IS NOT NULL \
         ORDER BY val ASC \
         LIMIT {lim}",
        col = safe_col,
        tbl = safe_table,
        sample = DISTINCT_SAMPLE_LIMIT,
        lim = probe_limit,
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Distinct values prepare error: {}", e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| format!("Distinct values query error: {}", e))?;

    let mut values = Vec::new();
    let mut has_more = false;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        if values.len() >= clamped_limit {
            has_more = true;
            break;
        }
        if let Ok(Some(val)) = row.get::<_, Option<String>>(0) {
            values.push(val);
        }
    }

    Ok((values, !has_more))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_distinct_cache_bounded_lru_128_and_clear() {
        let cache = StatsCache::default_cache();
        for i in 0..128 {
            cache
                .insert_distinct("tbl_a", &format!("col_{}", i), vec![format!("v{}", i)], true)
                .await;
        }
        assert_eq!(cache.distinct_len().await, MAX_DISTINCT_CACHE_COLS);

        // Touch col_0 so col_1 becomes the least recently accessed
        tokio::time::sleep(Duration::from_millis(2)).await;
        let hit = cache.get_distinct("tbl_a", "col_0").await;
        assert!(hit.is_some());

        // Insert 129th column -> should evict col_1 (oldest), keeping col_0
        cache
            .insert_distinct("tbl_a", "col_128", vec!["v128".to_string()], true)
            .await;
        assert_eq!(cache.distinct_len().await, MAX_DISTINCT_CACHE_COLS);
        assert!(cache.get_distinct("tbl_a", "col_0").await.is_some());
        assert!(cache.get_distinct("tbl_a", "col_128").await.is_some());
        assert!(cache.get_distinct("tbl_a", "col_1").await.is_none());

        cache.clear().await;
        assert_eq!(cache.distinct_len().await, 0);
    }

    #[tokio::test]
    async fn test_invalidate_table_evicts_stats_and_distinct_for_target_only() {
        let cache = StatsCache::default_cache();
        cache.insert("tbl_1".to_string(), HashMap::new(), Some(10)).await;
        cache
            .insert("tbl_1::cols:[\"a\"]".to_string(), HashMap::new(), Some(10))
            .await;
        cache.insert("tbl_2".to_string(), HashMap::new(), Some(20)).await;

        cache
            .insert_distinct("tbl_1", "a", vec!["x".to_string()], true)
            .await;
        cache
            .insert_distinct("tbl_1", "b", vec!["y".to_string()], true)
            .await;
        cache
            .insert_distinct("tbl_2", "a", vec!["z".to_string()], true)
            .await;

        cache.invalidate_table("tbl_1").await;

        assert!(cache.get("tbl_1").await.is_none());
        assert!(cache.get("tbl_1::cols:[\"a\"]").await.is_none());
        assert!(cache.get_distinct("tbl_1", "a").await.is_none());
        assert!(cache.get_distinct("tbl_1", "b").await.is_none());

        assert!(cache.get("tbl_2").await.is_some());
        assert!(cache.get_distinct("tbl_2", "a").await.is_some());
    }

    #[test]
    fn test_query_distinct_values_on_conn_filters_nulls_sorts_asc_and_clamps() {
        let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
        conn.execute_batch(
            "CREATE TABLE \"evt\" (\"msg\" VARCHAR, \"num\" BIGINT); \
             INSERT INTO \"evt\" VALUES ('zebra', 1), (NULL, 2), ('alpha', NULL), ('alpha', 3), ('beta', 1);",
        )
        .expect("seed table");

        let (vals, complete) =
            query_distinct_values_on_conn(&conn, "evt", "msg", 300).expect("distinct query");
        assert_eq!(vals, vec!["alpha", "beta", "zebra"]);
        assert!(complete);

        let (capped, complete_capped) =
            query_distinct_values_on_conn(&conn, "evt", "msg", 2).expect("capped distinct");
        assert_eq!(capped, vec!["alpha", "beta"]);
        assert!(!complete_capped);

        let (nums, num_complete) =
            query_distinct_values_on_conn(&conn, "evt", "num", 300).expect("numeric distinct");
        assert_eq!(nums, vec!["1", "2", "3"]);
        assert!(num_complete);
    }
}
