//! stats_cache.rs
//!
//! In-memory Column Cardinality & Summary Statistics Cache.
//! Caches column min/max, distinct count, and null percentage to accelerate UI rendering.

use crate::engine::histogram::NumericColumnHistogramDto;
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

#[derive(Debug, Clone)]
struct HistogramCacheEntry {
    histograms: HashMap<String, NumericColumnHistogramDto>,
    tables: Vec<String>,
    created_at: Instant,
    last_accessed: Instant,
}

#[derive(Debug, Clone)]
struct CountCacheEntry {
    count: i64,
    tables: Vec<String>,
    created_at: Instant,
    last_accessed: Instant,
}

pub struct StatsCache {
    entries: RwLock<HashMap<String, CacheEntry>>,
    distinct_entries: RwLock<HashMap<String, DistinctCacheEntry>>,
    histogram_entries: RwLock<HashMap<String, HistogramCacheEntry>>,
    filter_count_entries: RwLock<HashMap<String, CountCacheEntry>>,
    view_count_entries: RwLock<HashMap<String, CountCacheEntry>>,
    ttl: Duration,
    max_entries: usize,
}

impl StatsCache {
    pub fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
            distinct_entries: RwLock::new(HashMap::new()),
            histogram_entries: RwLock::new(HashMap::new()),
            filter_count_entries: RwLock::new(HashMap::new()),
            view_count_entries: RwLock::new(HashMap::new()),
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

    /// Invalidate all stats, distinct, histogram, filter count, and view count cache entries belonging to `table_name`
    pub async fn invalidate_table(&self, table_name: &str) {
        let prefix = format!("{}::", table_name);
        let quoted = format!("\"{}\"", table_name);
        {
            let mut map = self.entries.write().await;
            map.retain(|k, _| k != table_name && !k.starts_with(&prefix) && !k.contains(&quoted));
        }
        {
            let mut dmap = self.distinct_entries.write().await;
            dmap.retain(|k, _| !k.starts_with(&prefix));
        }
        {
            let mut hmap = self.histogram_entries.write().await;
            hmap.retain(|k, entry| {
                k != table_name
                    && !k.starts_with(&prefix)
                    && !entry.tables.iter().any(|t| t == table_name)
                    && !k.contains(&quoted)
            });
        }
        {
            let mut fmap = self.filter_count_entries.write().await;
            fmap.retain(|k, entry| {
                k != table_name
                    && !k.starts_with(&prefix)
                    && !entry.tables.iter().any(|t| t == table_name)
                    && !k.contains(&quoted)
            });
        }
        {
            let mut vmap = self.view_count_entries.write().await;
            vmap.retain(|k, entry| {
                k != table_name
                    && !k.starts_with(&prefix)
                    && !entry.tables.iter().any(|t| t == table_name)
                    && !k.contains(&quoted)
            });
        }
    }

    /// Retrieve cached column histograms for a query/table cache key
    pub async fn get_histogram(&self, key: &str) -> Option<HashMap<String, NumericColumnHistogramDto>> {
        let mut map = self.histogram_entries.write().await;
        if let Some(entry) = map.get_mut(key) {
            if entry.created_at.elapsed() < self.ttl {
                entry.last_accessed = Instant::now();
                return Some(entry.histograms.clone());
            } else {
                map.remove(key);
            }
        }
        None
    }

    /// Store computed column histograms with bounded LRU eviction (`self.max_entries`, `self.ttl`)
    pub async fn insert_histogram(
        &self,
        key: String,
        histograms: HashMap<String, NumericColumnHistogramDto>,
        tables: Vec<String>,
    ) {
        if self.max_entries == 0 {
            return;
        }
        let mut map = self.histogram_entries.write().await;
        if map.len() >= self.max_entries && !map.contains_key(&key) {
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
            HistogramCacheEntry {
                histograms,
                tables,
                created_at: now,
                last_accessed: now,
            },
        );
    }

    async fn get_count_from(
        &self,
        lock: &RwLock<HashMap<String, CountCacheEntry>>,
        key: &str,
    ) -> Option<i64> {
        let mut map = lock.write().await;
        if let Some(entry) = map.get_mut(key) {
            if entry.created_at.elapsed() < self.ttl {
                entry.last_accessed = Instant::now();
                return Some(entry.count);
            } else {
                map.remove(key);
            }
        }
        None
    }

    async fn insert_count_into(
        &self,
        lock: &RwLock<HashMap<String, CountCacheEntry>>,
        key: String,
        count: i64,
        tables: Vec<String>,
    ) {
        if self.max_entries == 0 {
            return;
        }
        let mut map = lock.write().await;
        if map.len() >= self.max_entries && !map.contains_key(&key) {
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
            CountCacheEntry {
                count,
                tables,
                created_at: now,
                last_accessed: now,
            },
        );
    }

    /// Retrieve cached filtered row count for a canonical filter SQL key
    pub async fn get_filter_count(&self, key: &str) -> Option<i64> {
        self.get_count_from(&self.filter_count_entries, key).await
    }

    /// Store filtered row count with bounded LRU eviction (`self.max_entries`, `self.ttl`)
    pub async fn insert_filter_count(&self, key: String, count: i64, tables: Vec<String>) {
        self.insert_count_into(&self.filter_count_entries, key, count, tables)
            .await;
    }

    /// Retrieve cached pivoted view row count for a canonical view count SQL key
    pub async fn get_view_count(&self, key: &str) -> Option<i64> {
        self.get_count_from(&self.view_count_entries, key).await
    }

    /// Store pivoted view row count with bounded LRU eviction (`self.max_entries`, `self.ttl`)
    pub async fn insert_view_count(&self, key: String, count: i64, tables: Vec<String>) {
        self.insert_count_into(&self.view_count_entries, key, count, tables)
            .await;
    }

    /// Current number of cached histogram entries
    pub async fn histogram_len(&self) -> usize {
        self.histogram_entries.read().await.len()
    }

    /// Current number of cached filter count entries
    pub async fn filter_count_len(&self) -> usize {
        self.filter_count_entries.read().await.len()
    }

    /// Current number of cached view count entries
    pub async fn view_count_len(&self) -> usize {
        self.view_count_entries.read().await.len()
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

    /// Clear all entries (column stats, distinct values, histograms, filter counts, and view counts)
    pub async fn clear(&self) {
        {
            let mut map = self.entries.write().await;
            map.clear();
        }
        {
            let mut dmap = self.distinct_entries.write().await;
            dmap.clear();
        }
        {
            let mut hmap = self.histogram_entries.write().await;
            hmap.clear();
        }
        {
            let mut fmap = self.filter_count_entries.write().await;
            fmap.clear();
        }
        {
            let mut vmap = self.view_count_entries.write().await;
            vmap.clear();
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
    let safe_table = table_name.replace('"', "\"\"");

    let mut col_types: HashMap<String, String> = HashMap::new();
    let describe_sql = format!("DESCRIBE SELECT * FROM \"{}\" LIMIT 0;", safe_table);
    if let Ok(mut d_stmt) = conn.prepare(&describe_sql) {
        if let Ok(mut d_rows) = d_stmt.query([]) {
            while let Ok(Some(row)) = d_rows.next() {
                if let (Ok(name), Ok(ty)) = (row.get::<_, String>(0), row.get::<_, String>(1)) {
                    col_types.insert(name, ty);
                }
            }
        }
    }

    let schema_ref = if col_types.is_empty() {
        None
    } else {
        Some(&col_types)
    };
    let (col_expr, _) = crate::engine::query_compiler::QueryExpCompiler::resolve_column_sql_expr(
        column_id,
        None,
        schema_ref,
    );

    let sql = format!(
        "WITH _sample AS MATERIALIZED (SELECT {col_expr} AS _raw FROM \"{tbl}\" LIMIT {sample}) \
         SELECT DISTINCT _raw::VARCHAR AS val \
         FROM _sample \
         WHERE _raw IS NOT NULL \
         ORDER BY val ASC \
         LIMIT {lim}",
        col_expr = col_expr,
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

    fn dummy_histogram(col_id: &str) -> NumericColumnHistogramDto {
        NumericColumnHistogramDto {
            col_id: col_id.to_string(),
            nice_min_val: 0.0,
            nice_max_val: 10.0,
            bin_count: 5,
            bin_width: 2.0,
            bin_data: vec![1, 2, 3, 4, 5],
            brush_min_val: 0.0,
            brush_max_val: 12.0,
        }
    }

    #[tokio::test]
    async fn test_histogram_filter_view_count_lru_and_ttl() {
        let cache = StatsCache::new(Duration::from_secs(600), 3);

        // Histogram LRU eviction
        for i in 0..3 {
            let mut m = HashMap::new();
            m.insert("x".to_string(), dummy_histogram("x"));
            cache
                .insert_histogram(format!("h_{}", i), m, vec![format!("tbl_{}", i)])
                .await;
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        assert_eq!(cache.histogram_len().await, 3);
        // Touch h_0 so h_1 becomes oldest
        assert!(cache.get_histogram("h_0").await.is_some());
        tokio::time::sleep(Duration::from_millis(2)).await;

        let mut m3 = HashMap::new();
        m3.insert("x".to_string(), dummy_histogram("x"));
        cache
            .insert_histogram("h_3".to_string(), m3, vec!["tbl_3".to_string()])
            .await;
        assert_eq!(cache.histogram_len().await, 3);
        assert!(cache.get_histogram("h_0").await.is_some());
        assert!(cache.get_histogram("h_3").await.is_some());
        assert!(cache.get_histogram("h_1").await.is_none());

        // Filter count LRU eviction
        for i in 0..3 {
            cache
                .insert_filter_count(format!("f_{}", i), i as i64 * 10, vec![format!("tbl_{}", i)])
                .await;
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        assert_eq!(cache.get_filter_count("f_0").await, Some(0));
        tokio::time::sleep(Duration::from_millis(2)).await;
        cache
            .insert_filter_count("f_3".to_string(), 30, vec!["tbl_3".to_string()])
            .await;
        assert_eq!(cache.filter_count_len().await, 3);
        assert_eq!(cache.get_filter_count("f_0").await, Some(0));
        assert_eq!(cache.get_filter_count("f_3").await, Some(30));
        assert_eq!(cache.get_filter_count("f_1").await, None);

        // View count LRU eviction
        for i in 0..3 {
            cache
                .insert_view_count(format!("v_{}", i), i as i64 * 100, vec![format!("tbl_{}", i)])
                .await;
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        assert_eq!(cache.get_view_count("v_0").await, Some(0));
        tokio::time::sleep(Duration::from_millis(2)).await;
        cache
            .insert_view_count("v_3".to_string(), 300, vec!["tbl_3".to_string()])
            .await;
        assert_eq!(cache.view_count_len().await, 3);
        assert_eq!(cache.get_view_count("v_0").await, Some(0));
        assert_eq!(cache.get_view_count("v_3").await, Some(300));
        assert_eq!(cache.get_view_count("v_1").await, None);

        // TTL expiration test
        let short_ttl = StatsCache::new(Duration::from_millis(15), 16);
        let mut hm = HashMap::new();
        hm.insert("c".to_string(), dummy_histogram("c"));
        short_ttl
            .insert_histogram("k_h".to_string(), hm, vec!["t".to_string()])
            .await;
        short_ttl
            .insert_filter_count("k_f".to_string(), 42, vec!["t".to_string()])
            .await;
        short_ttl
            .insert_view_count("k_v".to_string(), 7, vec!["t".to_string()])
            .await;

        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(short_ttl.get_histogram("k_h").await.is_none());
        assert!(short_ttl.get_filter_count("k_f").await.is_none());
        assert!(short_ttl.get_view_count("k_v").await.is_none());
    }

    #[tokio::test]
    async fn test_invalidate_table_and_clear_evict_histograms_and_counts() {
        let cache = StatsCache::default_cache();

        let mut hm1 = HashMap::new();
        hm1.insert("a".to_string(), dummy_histogram("a"));
        let mut hm2 = HashMap::new();
        hm2.insert("b".to_string(), dummy_histogram("b"));

        // Match via prefix, via tables Vec, and via quoted table identifier in SQL key
        cache
            .insert_histogram("tbl_1::cols:[\"a\"]".to_string(), hm1.clone(), vec![])
            .await;
        cache
            .insert_histogram("derived_sql_key".to_string(), hm1, vec!["tbl_1".to_string()])
            .await;
        cache
            .insert_histogram("tbl_2".to_string(), hm2, vec!["tbl_2".to_string()])
            .await;

        cache
            .insert_filter_count(
                "SELECT * FROM \"tbl_1\" WHERE a > 5".to_string(),
                12,
                vec![],
            )
            .await;
        cache
            .insert_filter_count("opaque_f_key".to_string(), 15, vec!["tbl_1".to_string()])
            .await;
        cache
            .insert_filter_count(
                "SELECT * FROM \"tbl_2\" WHERE b > 5".to_string(),
                22,
                vec!["tbl_2".to_string()],
            )
            .await;

        cache
            .insert_view_count("tbl_1::pivot".to_string(), 3, vec![])
            .await;
        cache
            .insert_view_count("opaque_v_key".to_string(), 4, vec!["tbl_1".to_string()])
            .await;
        cache
            .insert_view_count("tbl_2::pivot".to_string(), 8, vec!["tbl_2".to_string()])
            .await;

        cache.invalidate_table("tbl_1").await;

        assert!(cache.get_histogram("tbl_1::cols:[\"a\"]").await.is_none());
        assert!(cache.get_histogram("derived_sql_key").await.is_none());
        assert!(cache.get_histogram("tbl_2").await.is_some());

        assert!(
            cache
                .get_filter_count("SELECT * FROM \"tbl_1\" WHERE a > 5")
                .await
                .is_none()
        );
        assert!(cache.get_filter_count("opaque_f_key").await.is_none());
        assert_eq!(
            cache
                .get_filter_count("SELECT * FROM \"tbl_2\" WHERE b > 5")
                .await,
            Some(22)
        );

        assert!(cache.get_view_count("tbl_1::pivot").await.is_none());
        assert!(cache.get_view_count("opaque_v_key").await.is_none());
        assert_eq!(cache.get_view_count("tbl_2::pivot").await, Some(8));

        cache.clear().await;
        assert_eq!(cache.histogram_len().await, 0);
        assert_eq!(cache.filter_count_len().await, 0);
        assert_eq!(cache.view_count_len().await, 0);
    }

    #[test]
    fn test_query_distinct_values_supports_virtual_json_subkey() {
        let conn = duckdb::Connection::open_in_memory().expect("open DuckDB");
        conn.execute_batch(
            "CREATE TABLE evtx_tbl (id INTEGER, payload_json VARCHAR);
             INSERT INTO evtx_tbl VALUES
               (1, '{\"TargetUserSid\":\"S-1-0-0\"}'),
               (2, ''),
               (3, NULL),
               (4, '{bad-json'),
               (5, '{\"TargetUserSid\":\"S-1-5-18\"}'),
               (6, '{\"TargetUserSid\":\"S-1-0-0\"}');",
        )
        .expect("seed table");

        let (vals, is_complete) = query_distinct_values_on_conn(
            &conn,
            "evtx_tbl",
            "payload_json.TargetUserSid",
            100,
        )
        .expect("distinct query on virtual JSON subkey must succeed");

        assert!(is_complete);
        assert_eq!(
            vals,
            vec!["S-1-0-0".to_string(), "S-1-5-18".to_string()]
        );
    }
}
