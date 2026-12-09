//! histogram.rs
//!
//! Native numeric column histogram planner, SQL generator, and bin aggregator.
//! Embeds the `d3utils` (`nice`, `thresholdSturges`) math core verified against
//! `packages/reltab/src/d3utils.ts` and `packages/reltab/src/histogram.ts`.

use crate::engine::query_compiler::QueryExpCompiler;
use crate::engine::schema_mapper::SchemaDto;
use crate::engine::stats_cache::{ColumnStatsDto, ColumnStatsMap};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Backend histogram DTO matching `NumericColumnHistogramData` in `packages/reltab/src/histogram.ts`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NumericColumnHistogramDto {
    pub col_id: String,
    pub nice_min_val: f64,
    pub nice_max_val: f64,
    pub bin_count: usize,
    pub bin_width: f64,
    pub bin_data: Vec<i64>,
    pub brush_min_val: f64,
    pub brush_max_val: f64,
}

/// Pre-computed histogram binning plan for a single numeric column.
#[derive(Debug, Clone, PartialEq)]
pub struct HistogramColumnPlan {
    pub col_id: String,
    pub nice_min_val: f64,
    pub nice_max_val: f64,
    pub bin_count: usize,
    pub bin_width: f64,
    pub num_bins: usize,
}

/// Observed SQL histogram row (`column`, `bin`, `binCount`).
#[derive(Debug, Clone, PartialEq)]
pub struct HistogramBinRow {
    pub column: String,
    pub bin: Option<f64>,
    pub bin_count: i64,
}

impl HistogramBinRow {
    pub fn new(column: impl Into<String>, bin: Option<f64>, bin_count: i64) -> Self {
        Self {
            column: column.into(),
            bin,
            bin_count,
        }
    }
}

/// JS `Math.round`: nearest integer with ties rounded toward `+Infinity` (`-2.5` -> `-2.0`).
#[inline]
pub fn js_math_round(x: f64) -> f64 {
    if !x.is_finite() || x == x.trunc() {
        return x;
    }
    let floor = x.floor();
    let r = if x - floor >= 0.5 { floor + 1.0 } else { floor };
    if r == 0.0 && x < 0.0 { -0.0 } else { r }
}

#[inline]
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn tick_spec(start: f64, stop: f64, count: f64) -> (f64, f64, f64) {
    let e10 = 50.0_f64.sqrt();
    let e5 = 10.0_f64.sqrt();
    let e2 = 2.0_f64.sqrt();

    let step = (stop - start) / js_max(0.0, count);
    let power = step.log10().floor();
    let error = step / 10.0_f64.powf(power);
    let factor = if error >= e10 {
        10.0
    } else if error >= e5 {
        5.0
    } else if error >= e2 {
        2.0
    } else {
        1.0
    };

    let mut i1;
    let mut i2;
    let mut inc;
    if power < 0.0 {
        inc = 10.0_f64.powf(-power) / factor;
        i1 = js_math_round(start * inc);
        i2 = js_math_round(stop * inc);
        if i1 / inc < start {
            i1 += 1.0;
        }
        if i2 / inc > stop {
            i2 -= 1.0;
        }
        inc = -inc;
    } else {
        inc = 10.0_f64.powf(power) * factor;
        i1 = js_math_round(start / inc);
        i2 = js_math_round(stop / inc);
        if i1 * inc < start {
            i1 += 1.0;
        }
        if i2 * inc > stop {
            i2 -= 1.0;
        }
    }

    if i2 < i1 && (0.5..2.0).contains(&count) {
        return tick_spec(start, stop, count * 2.0);
    }
    (i1, i2, inc)
}

#[inline]
fn tick_increment(start: f64, stop: f64, count: f64) -> f64 {
    tick_spec(start, stop, count).2
}

/// Extends `[start, stop]` to nice round tick boundaries for `count` bins
/// (`d3-array` / `packages/reltab/src/d3utils.ts`).
pub fn nice(mut start: f64, mut stop: f64, count: f64) -> (f64, f64) {
    let mut prestep: Option<f64> = None;
    loop {
        let step = tick_increment(start, stop, count);
        if prestep == Some(step) || step == 0.0 || !step.is_finite() {
            return (start, stop);
        } else if step > 0.0 {
            start = (start / step).floor() * step;
            stop = (stop / step).ceil() * step;
        } else if step < 0.0 {
            start = (start * step).ceil() / step;
            stop = (stop * step).floor() / step;
        }
        prestep = Some(step);
    }
}

/// Computes Sturges' bin count (`Math.max(1, Math.ceil(Math.log(n) / Math.LN2) + 1)`),
/// clamping non-positive or non-finite inputs cleanly to `1`.
pub fn threshold_sturges(values_count: f64) -> usize {
    if !values_count.is_finite() || values_count <= 0.0 {
        return 1;
    }
    let raw = (values_count.ln() / std::f64::consts::LN_2).ceil() + 1.0;
    if raw.is_finite() && raw >= 1.0 {
        raw as usize
    } else {
        1
    }
}

/// Computes `binsForColumn` for raw numeric `(count, pct_null)` statistics.
pub fn bins_for_numeric_stats(count: i64, pct_null: Option<f64>) -> usize {
    let count_f = count.max(0) as f64;
    let nulls_count = pct_null
        .filter(|p| p.is_finite() && *p != 0.0)
        .map(|p| (p * count_f).ceil())
        .unwrap_or(0.0);
    let values_count = count_f - nulls_count;
    threshold_sturges(values_count) + 1
}

/// Computes `binsForColumn(colStats)` matching `packages/reltab/src/histogram.ts`.
/// Returns `None` for non-numeric column statistics.
pub fn bins_for_column(col_stats: &ColumnStatsDto) -> Option<usize> {
    match col_stats {
        ColumnStatsDto::Numeric {
            count, pct_null, ..
        } => Some(bins_for_numeric_stats(*count, *pct_null)),
        ColumnStatsDto::Text { .. } => None,
    }
}

/// Builds a `HistogramColumnPlan` for a single column if it is numeric with a valid non-zero finite span.
pub fn plan_single_column(col_id: &str, col_stats: &ColumnStatsDto) -> Option<HistogramColumnPlan> {
    let (min_val, max_val) = match col_stats {
        ColumnStatsDto::Numeric {
            min: Some(min_val),
            max: Some(max_val),
            ..
        } => (*min_val, *max_val),
        _ => return None,
    };

    if !min_val.is_finite() || !max_val.is_finite() || (min_val - max_val).abs() == 0.0 {
        return None;
    }

    let bin_count = bins_for_column(col_stats)?;
    let (nice_min_val, nice_max_val) = nice(min_val, max_val, bin_count as f64);
    if !nice_min_val.is_finite() || !nice_max_val.is_finite() {
        return None;
    }

    let bin_width = (nice_max_val - nice_min_val) / (bin_count as f64);
    if !(bin_width > 0.0 && bin_width.is_finite()) {
        return None;
    }

    let raw_num_bins = ((nice_max_val - nice_min_val) / bin_width).ceil();
    if !raw_num_bins.is_finite() || raw_num_bins < 1.0 {
        return None;
    }
    let num_bins = (raw_num_bins as usize).max(1);

    Some(HistogramColumnPlan {
        col_id: col_id.to_string(),
        nice_min_val,
        nice_max_val,
        bin_count,
        bin_width,
        num_bins,
    })
}

/// Plans histograms for all eligible numeric columns in `schema` (optionally filtered by `requested_columns`).
pub fn plan_histogram_columns(
    schema: &SchemaDto,
    stats_map: &ColumnStatsMap,
    requested_columns: Option<&[String]>,
) -> Vec<HistogramColumnPlan> {
    let requested_set: Option<HashSet<&str>> =
        requested_columns.map(|cols| cols.iter().map(|s| s.as_str()).collect());

    let mut plans = Vec::new();
    if !schema.columns.is_empty() {
        for col_id in &schema.columns {
            if let Some(ref filter) = requested_set {
                if !filter.contains(col_id.as_str()) {
                    continue;
                }
            }
            let is_numeric = schema
                .column_types
                .get(col_id)
                .map(|kind| kind == "integer" || kind == "real")
                .unwrap_or(true);
            if !is_numeric {
                continue;
            }
            if let Some(col_stats) = stats_map.get(col_id) {
                if let Some(plan) = plan_single_column(col_id, col_stats) {
                    plans.push(plan);
                }
            }
        }
    } else {
        let mut keys: Vec<&String> = stats_map.keys().collect();
        keys.sort();
        for col_id in keys {
            if let Some(ref filter) = requested_set {
                if !filter.contains(col_id.as_str()) {
                    continue;
                }
            }
            if let Some(col_stats) = stats_map.get(col_id) {
                if let Some(plan) = plan_single_column(col_id, col_stats) {
                    plans.push(plan);
                }
            }
        }
    }
    plans
}

#[inline]
fn sql_double_literal(val: f64) -> String {
    let raw = serde_json::to_string(&val).unwrap_or_else(|_| val.to_string());
    format!("({})::DOUBLE", raw)
}

/// Builds a combined `UNION ALL` DuckDB SQL query that computes bin counts for all planned columns
/// in a single scan pass, guarding non-finite values with `ISFINITE(CAST({q_col} AS DOUBLE))`.
pub fn build_histogram_union_sql(base_sql: &str, plans: &[HistogramColumnPlan]) -> Option<String> {
    if plans.is_empty() {
        return None;
    }
    let clean_base = base_sql.trim().trim_end_matches(';');
    let branches: Vec<String> = plans
        .iter()
        .map(|plan| {
            let escaped_col = plan.col_id.replace('\'', "''");
            let q_col = QueryExpCompiler::quote_ident(&plan.col_id);
            let nice_min_lit = sql_double_literal(plan.nice_min_val);
            let bin_width_lit = sql_double_literal(plan.bin_width);
            format!(
                "SELECT '{escaped_col}' AS \"column\", \
                 CAST(FLOOR((CAST({q_col} AS DOUBLE) - {nice_min_lit}) / {bin_width_lit}) AS INTEGER) AS \"bin\", \
                 COUNT(*) AS \"binCount\" \
                 FROM ({clean_base}) AS _h \
                 WHERE {q_col} IS NOT NULL AND ISFINITE(CAST({q_col} AS DOUBLE)) \
                 GROUP BY 1, 2"
            )
        })
        .collect();

    Some(branches.join(" UNION ALL "))
}

/// Assembles `NumericColumnHistogramDto` entries from query rows, skipping non-finite bins,
/// clamping bin indices to `[0, num_bins - 1]`, and accumulating counts (`+=`, never overwriting).
pub fn assemble_histograms(
    plans: &[HistogramColumnPlan],
    rows: &[HistogramBinRow],
) -> HashMap<String, NumericColumnHistogramDto> {
    let mut out: HashMap<String, NumericColumnHistogramDto> = HashMap::with_capacity(plans.len());
    for plan in plans {
        out.insert(
            plan.col_id.clone(),
            NumericColumnHistogramDto {
                col_id: plan.col_id.clone(),
                nice_min_val: plan.nice_min_val,
                nice_max_val: plan.nice_max_val,
                bin_count: plan.bin_count,
                bin_width: plan.bin_width,
                bin_data: vec![0i64; plan.num_bins],
                brush_min_val: plan.nice_min_val,
                brush_max_val: plan.nice_max_val + plan.bin_width,
            },
        );
    }

    for row in rows {
        let Some(bin_val) = row.bin else {
            continue;
        };
        if !bin_val.is_finite() || row.bin_count <= 0 {
            continue;
        }
        let Some(dto) = out.get_mut(&row.column) else {
            continue;
        };
        if dto.bin_data.is_empty() {
            continue;
        }
        let max_idx = dto.bin_data.len() - 1;
        let clamped_idx = if bin_val <= 0.0 {
            0usize
        } else if bin_val >= max_idx as f64 {
            max_idx
        } else {
            bin_val as usize
        };
        dto.bin_data[clamped_idx] += row.bin_count;
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::schema_mapper::ColumnMetadataDto;

    fn make_numeric_stats(
        min: Option<f64>,
        max: Option<f64>,
        count: i64,
        pct_null: Option<f64>,
    ) -> ColumnStatsDto {
        ColumnStatsDto::Numeric {
            min,
            max,
            approx_unique: None,
            count,
            pct_null,
        }
    }

    fn make_schema(cols: &[(&str, &str, &str)]) -> SchemaDto {
        let mut columns = Vec::new();
        let mut column_metadata = HashMap::new();
        let mut column_types = HashMap::new();
        for (name, sql_type, kind) in cols {
            columns.push((*name).to_string());
            column_metadata.insert(
                (*name).to_string(),
                ColumnMetadataDto {
                    display_name: (*name).to_string(),
                    column_type: (*sql_type).to_string(),
                },
            );
            column_types.insert((*name).to_string(), (*kind).to_string());
        }
        SchemaDto {
            dialect: "duckdb".to_string(),
            columns,
            column_metadata,
            column_types,
        }
    }

    #[test]
    fn test_js_math_round_negative_half_semantics() {
        assert_eq!(js_math_round(-2.5), -2.0);
        assert_eq!(js_math_round(2.5), 3.0);
        assert_eq!(js_math_round(-2.6), -3.0);
        assert_eq!(js_math_round(-0.4).to_bits(), (-0.0_f64).to_bits());
        assert!(js_math_round(f64::NAN).is_nan());
    }

    #[test]
    fn test_nice_intervals_positive_negative_and_zero_span() {
        assert_eq!(nice(0.12, 9.87, 10.0), (0.0, 10.0));
        assert_eq!(nice(-2.5, 2.5, 5.0), (-3.0, 3.0));
        assert_eq!(nice(-10.5, -2.5, 8.0), (-11.0, -2.0));
        assert_eq!(nice(-0.025, 0.025, 10.0), (-0.025, 0.025));
        assert_eq!(nice(0.0, 0.0, 10.0), (0.0, 0.0));
        assert_eq!(nice(42.0, 42.0, 5.0), (42.0, 42.0));

        let (s, e) = nice(f64::NAN, 10.0, 5.0);
        assert!(s.is_nan() && e == 10.0);
    }

    #[test]
    fn test_threshold_sturges_edge_cases() {
        assert_eq!(threshold_sturges(0.0), 1);
        assert_eq!(threshold_sturges(-5.0), 1);
        assert_eq!(threshold_sturges(f64::NAN), 1);
        assert_eq!(threshold_sturges(f64::INFINITY), 1);
        assert_eq!(threshold_sturges(1.0), 1);
        assert_eq!(threshold_sturges(2.0), 2);
        assert_eq!(threshold_sturges(100.0), 8);
        assert_eq!(threshold_sturges(1_000_000.0), 21);
    }

    #[test]
    fn test_bins_for_column_semantics() {
        let s1 = make_numeric_stats(Some(0.0), Some(100.0), 100, None);
        assert_eq!(bins_for_column(&s1), Some(9)); // threshold_sturges(100)=8 -> +1 = 9

        let s2 = make_numeric_stats(Some(0.0), Some(100.0), 100, Some(0.5));
        // nulls = ceil(50) = 50 -> values = 50 -> sturges(50)=ceil(5.64)+1=7 -> +1 = 8
        assert_eq!(bins_for_column(&s2), Some(8));

        let text = ColumnStatsDto::Text {
            min: None,
            max: None,
            approx_unique: None,
            count: 100,
            pct_null: None,
        };
        assert_eq!(bins_for_column(&text), None);
    }

    #[test]
    fn test_plan_skips_invalid_zero_span_nan_and_non_numeric() {
        let schema = make_schema(&[
            ("ok", "DOUBLE", "real"),
            ("zero_span", "INTEGER", "integer"),
            ("missing", "INTEGER", "integer"),
            ("nan_bounds", "DOUBLE", "real"),
            ("label", "VARCHAR", "text"),
        ]);
        let mut stats = HashMap::new();
        stats.insert("ok".to_string(), make_numeric_stats(Some(1.0), Some(10.0), 32, None));
        stats.insert(
            "zero_span".to_string(),
            make_numeric_stats(Some(5.0), Some(5.0), 32, None),
        );
        stats.insert("missing".to_string(), make_numeric_stats(None, None, 32, None));
        stats.insert(
            "nan_bounds".to_string(),
            make_numeric_stats(Some(f64::NAN), Some(10.0), 32, None),
        );
        stats.insert(
            "label".to_string(),
            ColumnStatsDto::Text {
                min: None,
                max: None,
                approx_unique: None,
                count: 32,
                pct_null: None,
            },
        );

        let plans = plan_histogram_columns(&schema, &stats, None);
        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].col_id, "ok");

        let filtered = plan_histogram_columns(&schema, &stats, Some(&["zero_span".to_string()]));
        assert!(filtered.is_empty());
    }

    #[test]
    fn test_assemble_histograms_clamps_accumulates_and_skips_non_finite() {
        let plan = HistogramColumnPlan {
            col_id: "score".to_string(),
            nice_min_val: 0.0,
            nice_max_val: 10.0,
            bin_count: 5,
            bin_width: 2.0,
            num_bins: 5,
        };

        let rows = vec![
            HistogramBinRow::new("score", Some(-2.0), 3),          // clamps to 0
            HistogramBinRow::new("score", Some(0.0), 4),           // accumulates into 0 -> 7
            HistogramBinRow::new("score", Some(4.0), 5),           // last bin -> 5
            HistogramBinRow::new("score", Some(5.0), 2),           // maxVal overflow -> clamps & accumulates into 4 -> 7
            HistogramBinRow::new("score", Some(f64::NAN), 99),     // skipped
            HistogramBinRow::new("score", Some(f64::INFINITY), 9), // skipped
            HistogramBinRow::new("score", None, 12),               // skipped
            HistogramBinRow::new("other", Some(1.0), 10),          // ignored
        ];

        let map = assemble_histograms(&[plan], &rows);
        let dto = map.get("score").expect("score histogram");
        assert_eq!(dto.bin_data, vec![7, 0, 0, 0, 7]);
        assert_eq!(dto.brush_min_val, 0.0);
        assert_eq!(dto.brush_max_val, 12.0);
    }

    #[test]
    fn test_build_histogram_union_sql_executes_with_nan_inf_and_maxval_on_duckdb() {
        let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
        conn.execute_batch(
            "CREATE TABLE \"metrics\" (\"neg\" DOUBLE, \"o'quote\" BIGINT); \
             INSERT INTO \"metrics\" VALUES \
               (-10.0, 0), (-5.5, 5), (0.0, 10), (NULL, 10), \
               ('NaN'::DOUBLE, 1), ('Infinity'::DOUBLE, 2), ('-Infinity'::DOUBLE, 3);",
        )
        .expect("seed metrics");

        let schema = make_schema(&[
            ("neg", "DOUBLE", "real"),
            ("o'quote", "BIGINT", "integer"),
        ]);
        let mut stats = HashMap::new();
        stats.insert(
            "neg".to_string(),
            make_numeric_stats(Some(-10.0), Some(0.0), 7, Some(1.0 / 7.0)),
        );
        stats.insert(
            "o'quote".to_string(),
            make_numeric_stats(Some(0.0), Some(10.0), 7, None),
        );

        let plans = plan_histogram_columns(&schema, &stats, None);
        assert_eq!(plans.len(), 2);

        let sql = build_histogram_union_sql("SELECT * FROM \"metrics\";", &plans)
            .expect("union sql");
        assert!(sql.contains("ISFINITE(CAST(\"neg\" AS DOUBLE))"));
        assert!(sql.contains("'o''quote' AS \"column\""));
        assert!(sql.contains(" UNION ALL "));

        let mut stmt = conn.prepare(&sql).expect("prepare union sql");
        let mut rows_iter = stmt.query([]).expect("execute union sql");
        let mut collected = Vec::new();
        while let Some(row) = rows_iter.next().expect("next row") {
            let col_name: String = row.get(0).expect("col name");
            let bin: Option<i64> = row.get(1).expect("bin");
            let count: i64 = row.get(2).expect("count");
            collected.push(HistogramBinRow::new(
                col_name,
                bin.map(|b| b as f64),
                count,
            ));
        }

        let histos = assemble_histograms(&plans, &collected);
        let neg_dto = histos.get("neg").expect("neg histo");
        let neg_total: i64 = neg_dto.bin_data.iter().sum();
        // -10.0, -5.5, 0.0 are the 3 finite values (NULL, NaN, +Inf, -Inf skipped)
        assert_eq!(neg_total, 3);

        let quote_dto = histos.get("o'quote").expect("quote histo");
        let quote_total: i64 = quote_dto.bin_data.iter().sum();
        assert_eq!(quote_total, 7);
    }
}
