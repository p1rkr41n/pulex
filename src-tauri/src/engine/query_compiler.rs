//! query_compiler.rs
//!
//! Native Rust QueryExp AST to DuckDB SQL Compiler for Toad Desktop
//! Translates JSON-serialized QueryExp AST into optimized DuckDB SQL.

use crate::engine::json_scanner::build_safe_duckdb_json_path;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

// ============================================================================
// AST DATA STRUCTURES
// ============================================================================

/// Top-level Query payload received from Tauri IPC
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum QueryExpInput {
    Wrapped {
        #[serde(rename = "expType")]
        _exp_type: Option<String>,
        #[serde(rename = "_rep")]
        rep: Box<QueryRep>,
    },
    Direct(Box<QueryRep>),
    RawSql(String),
}

/// Relational Operators (tagged by "operator" or "expType")
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "operator")]
pub enum QueryRep {
    #[serde(rename = "table", alias = "Table")]
    Table {
        #[serde(alias = "tableName", alias = "table_name")]
        table_name: String,
    },
    #[serde(rename = "sql", alias = "Sql")]
    Sql {
        #[serde(alias = "sqlQuery", alias = "sql_query")]
        sql_query: String,
    },
    #[serde(rename = "project", alias = "Project")]
    Project {
        cols: Vec<String>,
        from: Box<QueryRep>,
    },
    #[serde(rename = "filter", alias = "Filter")]
    Filter {
        #[serde(alias = "fexp", alias = "filterExp")]
        fexp: FilterExp,
        from: Box<QueryRep>,
    },
    #[serde(rename = "groupBy", alias = "GroupBy", alias = "groupby")]
    GroupBy {
        cols: Vec<String>,
        #[serde(default)]
        aggs: Vec<AggColSpec>,
        from: Box<QueryRep>,
    },
    #[serde(rename = "sort", alias = "Sort")]
    Sort {
        #[serde(alias = "keys", alias = "sortCols")]
        keys: Vec<SortKey>,
        from: Box<QueryRep>,
    },
    #[serde(rename = "extend", alias = "Extend")]
    Extend {
        #[serde(alias = "colId", alias = "col_id")]
        col_id: String,
        #[serde(alias = "colExp", alias = "col_exp")]
        col_exp: ColumnExtendExp,
        opts: Option<Value>,
        from: Box<QueryRep>,
    },
    #[serde(rename = "join", alias = "Join")]
    Join {
        lhs: Box<QueryRep>,
        rhs: Box<QueryRep>,
        #[serde(default, deserialize_with = "deserialize_join_on")]
        on: Vec<String>,
        #[serde(rename = "joinType", alias = "join_type")]
        join_type: Option<String>,
    },
    #[serde(rename = "concat", alias = "Concat")]
    Concat {
        from: Box<QueryRep>,
        target: Box<QueryRep>,
    },
    #[serde(rename = "mapColumns", alias = "MapColumns")]
    MapColumns {
        cmap: Value,
        from: Box<QueryRep>,
    },
    #[serde(rename = "mapColumnsByIndex", alias = "MapColumnsByIndex")]
    MapColumnsByIndex {
        cmap: Value,
        from: Box<QueryRep>,
    },
}

fn deserialize_join_on<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val: Value = Deserialize::deserialize(deserializer)?;
    match val {
        Value::String(s) => Ok(vec![s]),
        Value::Array(arr) => Ok(arr
            .into_iter()
            .filter_map(|v| match v {
                Value::String(s) => Some(s),
                _ => None,
            })
            .collect()),
        _ => Ok(Vec::new()),
    }
}

/// Aggregation Specification: String ("col") or Tuple (["sum", "col"]) or Object
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum AggColSpec {
    ColOnly(String),
    Tuple(String, String), // (agg_fn, col_name)
    Object {
        #[serde(alias = "aggFn", alias = "fn")]
        fn_name: String,
        col: String,
        #[serde(rename = "as")]
        as_name: Option<String>,
    },
}

/// Sort Specification: [col_name, is_asc] or Object
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum SortKey {
    Tuple(String, bool), // (col_name, is_asc)
    Object {
        col: String,
        #[serde(default = "default_asc")]
        asc: bool,
    },
}

fn default_asc() -> bool {
    true
}

/// Filter Expression Tree
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum FilterExp {
    Compound(CompoundFilterExp),
    Single(SubExp),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CompoundFilterExp {
    #[serde(default = "default_bool_op")]
    pub op: String, // "AND" | "OR" | "NOT"
    #[serde(rename = "opArgs", alias = "op_args")]
    pub op_args: Vec<SubExp>,
}

fn default_bool_op() -> String {
    "AND".to_string()
}

/// Sub-expression in a filter tree
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum SubExp {
    NestedFilter(CompoundFilterExp),
    BinaryFilter {
        op: String,
        lhs: Box<SubExp>,
        rhs: Box<SubExp>,
    },
    UnaryNot {
        op: String,
        lhs: Box<SubExp>,
    },
    BinRel(BinRelExp),
    UnaryRel(UnaryRelExp),
    OmniSearch(OmniSearchRelExp),
    RawSql(RawSqlRelExp),
    Shorthand(ShorthandRelExp),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct BinRelExp {
    #[serde(rename = "expType")]
    pub exp_type: String,
    pub op: String, // EQ, NEQ, GT, GE, LT, LE, BEGINS, ENDS, CONTAINS, IN, etc.
    pub lhs: ValExp,
    pub rhs: ValExp,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct UnaryRelExp {
    #[serde(rename = "expType")]
    pub exp_type: String,
    pub op: String, // ISNULL, NOTNULL
    pub arg: ValExp,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct OmniSearchRelExp {
    #[serde(rename = "expType")]
    pub exp_type: String,
    #[serde(rename = "searchTerm", alias = "search_term")]
    pub search_term: String,
    #[serde(default)]
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RawSqlRelExp {
    #[serde(rename = "expType")]
    pub exp_type: String,
    #[serde(rename = "sqlPredicate", alias = "sql_predicate")]
    pub sql_predicate: String,
}

/// Shorthand relational expression used in test_e2e_features.js
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ShorthandRelExp {
    pub op: String,
    pub lhs: Value,
    pub rhs: Option<Value>,
}

/// Value Expression
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum ValExp {
    Typed(TypedValExp),
    Literal(Value),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "expType")]
pub enum TypedValExp {
    #[serde(rename = "ColRef")]
    ColRef {
        #[serde(rename = "colName", alias = "col_name")]
        col_name: String,
        #[serde(rename = "tblAlias", alias = "tbl_alias")]
        tbl_alias: Option<String>,
    },
    #[serde(rename = "ConstVal")]
    ConstVal { val: Value },
    #[serde(rename = "BinValExp")]
    BinValExp {
        op: String,
        lhs: Box<ValExp>,
        rhs: Box<ValExp>,
    },
    #[serde(rename = "UnaryValExp")]
    UnaryValExp {
        op: String,
        arg: Box<ValExp>,
    },
    #[serde(rename = "AsString")]
    AsString {
        #[serde(rename = "valExp")]
        val_exp: Box<ValExp>,
    },
    #[serde(rename = "CastExp")]
    CastExp {
        #[serde(rename = "subExp")]
        sub_exp: Box<ValExp>,
        #[serde(rename = "asType")]
        as_type: Value,
    },
}

pub type ColumnExtendExp = ValExp;

// ============================================================================
// SQL COMPILATION ENGINE
// ============================================================================

pub struct QueryExpCompiler;

impl QueryExpCompiler {
    /// Compiles a QueryRep AST into an executable DuckDB SQL statement
    pub fn compile(rep: &QueryRep, offset: Option<i64>, limit: Option<i64>) -> Result<String, String> {
        Self::compile_with_schema(rep, None, offset, limit)
    }

    /// Compiles a QueryRep AST into an executable DuckDB SQL statement using schema metadata
    /// to resolve virtual dotted JSON sub-paths (e.g., `payload_json.TargetUserSid`).
    pub fn compile_with_schema(
        rep: &QueryRep,
        schema_cols: Option<&HashMap<String, String>>,
        offset: Option<i64>,
        limit: Option<i64>,
    ) -> Result<String, String> {
        let mut depth = 0;
        let base_sql = Self::compile_rec_with_schema(rep, &mut depth, schema_cols)?;
        let mut sql = base_sql;

        if let Some(lim) = limit {
            sql = format!("{} LIMIT {}", sql, lim);
        }
        if let Some(off) = offset {
            sql = format!("{} OFFSET {}", sql, off);
        }

        Ok(sql)
    }

    /// Compiles a QueryRep AST into a row count SQL statement
    pub fn compile_count(rep: &QueryRep) -> Result<String, String> {
        Self::compile_count_with_schema(rep, None)
    }

    /// Compiles a QueryRep AST into a row count SQL statement with optional schema metadata
    pub fn compile_count_with_schema(
        rep: &QueryRep,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> Result<String, String> {
        let mut depth = 0;
        let sub_sql = Self::compile_rec_with_schema(rep, &mut depth, schema_cols)?;
        Ok(format!("SELECT COUNT(*) AS \"rowCount\" FROM ({}) AS _count_sub", sub_sql))
    }

    /// O(1) Fast Parquet Metadata Count
    pub fn fast_parquet_count(file_path: &str) -> String {
        let escaped = file_path.replace('\'', "''");
        format!(
            "SELECT COALESCE(SUM(row_group_num_rows), 0) AS total_rows FROM parquet_metadata('{}') WHERE column_id = 0",
            escaped
        )
    }

    /// Parse an untyped JSON value into a QueryRep
    pub fn parse_query_exp(val: &Value) -> Result<QueryRep, String> {
        // Case 1: Value is JSON string
        if let Value::String(s) = val {
            if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                return Self::parse_query_exp(&parsed);
            }
            return Ok(QueryRep::Sql { sql_query: s.clone() });
        }

        // Case 2: Object with operator or expType
        if let Value::Object(obj) = val {
            // Check if wrapped in QueryExp
            if let Some(rep_val) = obj.get("_rep") {
                return Self::parse_query_exp(rep_val);
            }

            // If operator is specified
            if obj.contains_key("operator") {
                return serde_json::from_value::<QueryRep>(val.clone())
                    .map_err(|e| format!("Failed to deserialize QueryRep: {}", e));
            }

            // Fallback for expType tag
            if let Some(Value::String(exp_type)) = obj.get("expType") {
                match exp_type.as_str() {
                    "table" => {
                        let name = obj
                            .get("tableName")
                            .or_else(|| obj.get("table_name"))
                            .and_then(|v| v.as_str())
                            .ok_or_else(|| "Missing tableName in table query".to_string())?;
                        return Ok(QueryRep::Table { table_name: name.to_string() });
                    }
                    "sql" => {
                        let query = obj
                            .get("sqlQuery")
                            .or_else(|| obj.get("sql_query"))
                            .or_else(|| obj.get("sql"))
                            .and_then(|v| v.as_str())
                            .ok_or_else(|| "Missing sqlQuery in sql query".to_string())?;
                        return Ok(QueryRep::Sql { sql_query: query.to_string() });
                    }
                    "project" => {
                        let cols_val = obj.get("cols").ok_or_else(|| "Missing cols in project query".to_string())?;
                        let cols: Vec<String> = serde_json::from_value(cols_val.clone())
                            .map_err(|e| format!("Invalid cols: {}", e))?;
                        let from_val = obj.get("from").ok_or_else(|| "Missing from in project query".to_string())?;
                        let from = Self::parse_query_exp(from_val)?;
                        return Ok(QueryRep::Project { cols, from: Box::new(from) });
                    }
                    "filter" => {
                        let from_val = obj.get("from").ok_or_else(|| "Missing from in filter query".to_string())?;
                        let from = Self::parse_query_exp(from_val)?;
                        let fexp_val = obj.get("filterExp").or_else(|| obj.get("fexp"))
                            .ok_or_else(|| "Missing filterExp in filter query".to_string())?;
                        let fexp: FilterExp = serde_json::from_value(fexp_val.clone())
                            .map_err(|e| format!("Invalid filterExp: {}", e))?;
                        return Ok(QueryRep::Filter { fexp, from: Box::new(from) });
                    }
                    "sort" => {
                        let from_val = obj.get("from").ok_or_else(|| "Missing from in sort query".to_string())?;
                        let from = Self::parse_query_exp(from_val)?;
                        let keys_val = obj.get("sortCols").or_else(|| obj.get("keys"))
                            .ok_or_else(|| "Missing sortCols in sort query".to_string())?;
                        let keys: Vec<SortKey> = serde_json::from_value(keys_val.clone())
                            .map_err(|e| format!("Invalid sort keys: {}", e))?;
                        return Ok(QueryRep::Sort { keys, from: Box::new(from) });
                    }
                    "groupBy" => {
                        let from_val = obj.get("from").ok_or_else(|| "Missing from in groupBy query".to_string())?;
                        let from = Self::parse_query_exp(from_val)?;
                        let cols_val = obj.get("cols").ok_or_else(|| "Missing cols in groupBy query".to_string())?;
                        let cols: Vec<String> = serde_json::from_value(cols_val.clone())
                            .map_err(|e| format!("Invalid groupBy cols: {}", e))?;
                        let aggs = if let Some(aggs_val) = obj.get("aggs") {
                            serde_json::from_value::<Vec<AggColSpec>>(aggs_val.clone())
                                .map_err(|e| format!("Invalid groupBy aggs: {}", e))?
                        } else {
                            Vec::new()
                        };
                        return Ok(QueryRep::GroupBy { cols, aggs, from: Box::new(from) });
                    }
                    other => {
                        return Err(format!("Unsupported expType: {}", other));
                    }
                }
            }
        }

        // Try direct deserialization into QueryExpInput
        match serde_json::from_value::<QueryExpInput>(val.clone()) {
            Ok(QueryExpInput::Wrapped { rep, .. }) => Ok(*rep),
            Ok(QueryExpInput::Direct(rep)) => Ok(*rep),
            Ok(QueryExpInput::RawSql(sql)) => Ok(QueryRep::Sql { sql_query: sql }),
            Err(e) => Err(format!("Unable to parse QueryExp: {}. Payload: {:?}", e, val)),
        }
    }

    fn compile_rec_with_schema(
        rep: &QueryRep,
        depth: &mut usize,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> Result<String, String> {
        *depth += 1;
        let alias = format!("_t{}", *depth);

        match rep {
            QueryRep::Table { table_name } => {
                Ok(format!("SELECT * FROM {}", Self::quote_ident(table_name)))
            }
            QueryRep::Sql { sql_query } => {
                Ok(format!("SELECT * FROM ({}) AS {}", sql_query.trim().trim_end_matches(';'), alias))
            }
            QueryRep::Project { cols, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                let col_list = if cols.is_empty() {
                    "*".to_string()
                } else {
                    cols.iter()
                        .map(|c| Self::quote_ident(c))
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                Ok(format!("SELECT {} FROM ({}) AS {}", col_list, sub, alias))
            }
            QueryRep::Filter { fexp, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                let where_clause = Self::compile_filter_with_schema(fexp, schema_cols)?;
                if where_clause.is_empty() {
                    Ok(format!("SELECT * FROM ({}) AS {}", sub, alias))
                } else {
                    Ok(format!("SELECT * FROM ({}) AS {} WHERE {}", sub, alias, where_clause))
                }
            }
            QueryRep::GroupBy { cols, aggs, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                let group_cols = cols
                    .iter()
                    .map(|c| Self::quote_ident(c))
                    .collect::<Vec<_>>()
                    .join(", ");

                let mut select_items = cols
                    .iter()
                    .map(|c| Self::quote_ident(c))
                    .collect::<Vec<_>>();

                for agg in aggs {
                    match agg {
                        AggColSpec::ColOnly(c) => {
                            select_items.push(format!("SUM({}) AS {}", Self::quote_ident(c), Self::quote_ident(c)));
                        }
                        AggColSpec::Tuple(fn_name, c) => {
                            let agg_expr = Self::compile_agg_fn(fn_name, c)?;
                            select_items.push(format!("{} AS {}", agg_expr, Self::quote_ident(c)));
                        }
                        AggColSpec::Object { fn_name, col, as_name } => {
                            let out_name = as_name.as_deref().unwrap_or(col);
                            let agg_expr = Self::compile_agg_fn(fn_name, col)?;
                            select_items.push(format!("{} AS {}", agg_expr, Self::quote_ident(out_name)));
                        }
                    }
                }

                let select_clause = if select_items.is_empty() {
                    "*".to_string()
                } else {
                    select_items.join(", ")
                };
                if group_cols.is_empty() {
                    Ok(format!("SELECT {} FROM ({}) AS {}", select_clause, sub, alias))
                } else {
                    Ok(format!("SELECT {} FROM ({}) AS {} GROUP BY {}", select_clause, sub, alias, group_cols))
                }
            }
            QueryRep::Sort { keys, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                let order_clauses = keys
                    .iter()
                    .map(|k| match k {
                        SortKey::Tuple(col, asc) => {
                            let dir = if *asc { "ASC NULLS LAST" } else { "DESC NULLS LAST" };
                            format!("{} {}", Self::quote_ident(col), dir)
                        }
                        SortKey::Object { col, asc } => {
                            let dir = if *asc { "ASC NULLS LAST" } else { "DESC NULLS LAST" };
                            format!("{} {}", Self::quote_ident(col), dir)
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(", ");

                if order_clauses.is_empty() {
                    Ok(format!("SELECT * FROM ({}) AS {}", sub, alias))
                } else {
                    Ok(format!("SELECT * FROM ({}) AS {} ORDER BY {}", sub, alias, order_clauses))
                }
            }
            QueryRep::Extend { col_id, col_exp, opts: _, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                let (exp_sql, _) = Self::compile_val_exp_with_meta(col_exp, schema_cols)?;
                Ok(format!(
                    "SELECT *, ({}) AS {} FROM ({}) AS {}",
                    exp_sql,
                    Self::quote_ident(col_id),
                    sub,
                    alias
                ))
            }
            QueryRep::Join { lhs, rhs, on, join_type } => {
                let lhs_sql = Self::compile_rec_with_schema(lhs, depth, schema_cols)?;
                let rhs_sql = Self::compile_rec_with_schema(rhs, depth, schema_cols)?;
                let jt = join_type.as_deref().unwrap_or("LEFT OUTER JOIN");
                let on_clause = if on.is_empty() {
                    "1=1".to_string()
                } else {
                    on.iter()
                        .map(|c| format!("_lhs.{} = _rhs.{}", Self::quote_ident(c), Self::quote_ident(c)))
                        .collect::<Vec<_>>()
                        .join(" AND ")
                };

                Ok(format!(
                    "SELECT * FROM ({}) AS _lhs {} ({}) AS _rhs ON {}",
                    lhs_sql, jt, rhs_sql, on_clause
                ))
            }
            QueryRep::Concat { from, target } => {
                let s1 = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                let s2 = Self::compile_rec_with_schema(target, depth, schema_cols)?;
                Ok(format!("({}) UNION ALL ({})", s1, s2))
            }
            QueryRep::MapColumns { cmap, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                if let Some(map_obj) = cmap.as_object() {
                    if !map_obj.is_empty() {
                        // DuckDB SELECT * REPLACE/RENAME syntax safely aliases mapped columns
                        // without requiring full sub-schema introspection!
                        let mut renames = Vec::new();
                        for (old_col, spec) in map_obj {
                            let new_col_opt = spec
                                .get("id")
                                .and_then(|v| v.as_str())
                                .or_else(|| spec.as_str());
                            if let Some(new_col) = new_col_opt {
                                if !new_col.is_empty() && new_col != old_col {
                                    renames.push(format!(
                                        "{} AS {}",
                                        Self::quote_ident(old_col),
                                        Self::quote_ident(new_col)
                                    ));
                                }
                            }
                        }
                        if !renames.is_empty() {
                            return Ok(format!(
                                "SELECT * RENAME ({}) FROM ({}) AS {}",
                                renames.join(", "),
                                sub,
                                alias
                            ));
                        }
                    }
                }
                Ok(sub)
            }
            QueryRep::MapColumnsByIndex { cmap, from } => {
                let sub = Self::compile_rec_with_schema(from, depth, schema_cols)?;
                if let Some(map_obj) = cmap.as_object() {
                    if !map_obj.is_empty() {
                        // Positional 1-based column aliasing in DuckDB: COLUMNS() / #idx
                        let mut renames = Vec::new();
                        let mut pairs: Vec<(usize, String)> = map_obj
                            .iter()
                            .filter_map(|(idx_str, spec)| {
                                let idx = idx_str.parse::<usize>().ok()?;
                                let new_col = spec
                                    .get("id")
                                    .and_then(|v| v.as_str())
                                    .or_else(|| spec.as_str())?
                                    .to_string();
                                if new_col.is_empty() {
                                    None
                                } else {
                                    Some((idx, new_col))
                                }
                            })
                            .collect();
                        pairs.sort_by_key(|(idx, _)| *idx);
                        for (idx, new_col) in pairs {
                            // DuckDB positional column reference `#1`, `#2`, ...
                            renames.push(format!(
                                "#{} AS {}",
                                idx + 1,
                                Self::quote_ident(&new_col)
                            ));
                        }
                        if !renames.is_empty() {
                            return Ok(format!(
                                "SELECT * RENAME ({}) FROM ({}) AS {}",
                                renames.join(", "),
                                sub,
                                alias
                            ));
                        }
                    }
                }
                Ok(sub)
            }
        }
    }

    fn compile_agg_fn(fn_name: &str, col: &str) -> Result<String, String> {
        let q_col = Self::quote_ident(col);
        match fn_name.trim().to_ascii_lowercase().as_str() {
            "uniq" => Ok(format!(
                "CASE WHEN MIN({col}) = MAX({col}) THEN MIN({col}) ELSE NULL END",
                col = q_col
            )),
            "null" | "nullstr" => Ok("NULL".to_string()),
            "count" => {
                if col == "*" {
                    Ok("COUNT(*)".to_string())
                } else {
                    Ok(format!("COUNT({})", q_col))
                }
            }
            "count_distinct" => Ok(format!("COUNT(DISTINCT {})", q_col)),
            "approx_unique" | "distinct" | "approx_count_distinct" => {
                Ok(format!("APPROX_COUNT_DISTINCT({})", q_col))
            }
            "sum" => Ok(format!("SUM({})", q_col)),
            "avg" => Ok(format!("AVG({})", q_col)),
            "min" => Ok(format!("MIN({})", q_col)),
            "max" => Ok(format!("MAX({})", q_col)),
            "first" => Ok(format!("FIRST({})", q_col)),
            "last" => Ok(format!("LAST({})", q_col)),
            "any_value" => Ok(format!("ANY_VALUE({})", q_col)),
            "median" => Ok(format!("MEDIAN({})", q_col)),
            "stddev" => Ok(format!("STDDEV({})", q_col)),
            "variance" => Ok(format!("VARIANCE({})", q_col)),
            other => Err(format!("Unsupported aggregate function: {}", other)),
        }
    }

    pub fn compile_filter(fexp: &FilterExp) -> Result<String, String> {
        Self::compile_filter_with_schema(fexp, None)
    }

    pub fn compile_filter_with_schema(
        fexp: &FilterExp,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> Result<String, String> {
        match fexp {
            FilterExp::Compound(comp) => {
                let mut clauses: Vec<(bool, String)> = Vec::new();
                for sub in &comp.op_args {
                    let cl = Self::compile_sub_exp_with_schema(sub, schema_cols)?;
                    if !cl.is_empty() {
                        clauses.push((matches!(sub, SubExp::RawSql(_)), cl));
                    }
                }
                if clauses.is_empty() {
                    return Ok(String::new());
                }
                let op_upper = comp.op.to_uppercase();
                if op_upper == "NOT" {
                    let parts = clauses
                        .into_iter()
                        .map(|(is_raw_sql, cl)| {
                            if is_raw_sql {
                                format!("({})", cl)
                            } else {
                                cl
                            }
                        })
                        .collect::<Vec<_>>();
                    return Ok(format!("NOT ({})", parts.join(" AND ")));
                }
                if clauses.len() == 1 {
                    return Ok(clauses.into_iter().next().unwrap().1);
                }
                let sep = format!(" {} ", op_upper);
                let parts = clauses
                    .into_iter()
                    .map(|(is_raw_sql, cl)| {
                        if is_raw_sql {
                            format!("({})", cl)
                        } else {
                            cl
                        }
                    })
                    .collect::<Vec<_>>();
                Ok(parts.join(&sep))
            }
            FilterExp::Single(sub) => Self::compile_sub_exp_with_schema(sub, schema_cols),
        }
    }

    fn compile_sub_exp_with_schema(
        sub: &SubExp,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> Result<String, String> {
        match sub {
            SubExp::NestedFilter(fe) => {
                let inner = Self::compile_filter_with_schema(
                    &FilterExp::Compound(fe.clone()),
                    schema_cols,
                )?;
                if inner.is_empty() {
                    Ok(String::new())
                } else {
                    Ok(format!("({})", inner))
                }
            }
            SubExp::BinaryFilter { op, lhs, rhs } => {
                let l = Self::compile_sub_exp_with_schema(lhs, schema_cols)?;
                let r = Self::compile_sub_exp_with_schema(rhs, schema_cols)?;
                if l.is_empty() {
                    Ok(r)
                } else if r.is_empty() {
                    Ok(l)
                } else {
                    Ok(format!("({} {} {})", l, op.to_uppercase(), r))
                }
            }
            SubExp::UnaryNot { lhs, .. } => {
                let l = Self::compile_sub_exp_with_schema(lhs, schema_cols)?;
                if l.is_empty() {
                    Ok(String::new())
                } else {
                    Ok(format!("NOT ({})", l))
                }
            }
            SubExp::BinRel(br) => {
                Self::compile_bin_rel_with_schema(&br.op, &br.lhs, &br.rhs, schema_cols)
            }
            SubExp::UnaryRel(ur) => {
                let (arg, _) = Self::compile_val_exp_with_meta(&ur.arg, schema_cols)?;
                match ur.op.to_uppercase().as_str() {
                    "ISNULL" => Ok(format!("{} IS NULL", arg)),
                    "NOTNULL" | "NOTISNULL" => Ok(format!("{} IS NOT NULL", arg)),
                    _ => Err(format!("Unsupported unary rel op: {}", ur.op)),
                }
            }
            SubExp::OmniSearch(os) => {
                if os.search_term.trim().is_empty() || os.columns.is_empty() {
                    return Ok(String::new());
                }
                let col_casts = os
                    .columns
                    .iter()
                    .filter(|c| !c.starts_with('_'))
                    .map(|c| format!("{}::VARCHAR", Self::quote_ident(c)))
                    .collect::<Vec<_>>()
                    .join(", ");

                let has_slashes = os.search_term.contains('/') || os.search_term.contains('\\');
                let sanitized = Self::escape_ilike_term(&os.search_term, has_slashes);

                if has_slashes {
                    Ok(format!(
                        "REGEXP_REPLACE(CONCAT_WS(' ', {}), '[\\\\/]+', '/', 'g') ILIKE '%{}%' ESCAPE '\\'",
                        col_casts, sanitized
                    ))
                } else {
                    Ok(format!(
                        "CONCAT_WS(' ', {}) ILIKE '%{}%' ESCAPE '\\'",
                        col_casts, sanitized
                    ))
                }
            }
            SubExp::RawSql(rs) => Ok(rs.sql_predicate.clone()),
            SubExp::Shorthand(sh) => {
                let op_up = sh.op.to_uppercase();
                if op_up == "AND" || op_up == "OR" {
                    let lhs_sub: SubExp = serde_json::from_value(sh.lhs.clone())
                        .map_err(|e| format!("Failed to parse shorthand {} lhs: {}", op_up, e))?;
                    let rhs_sub: SubExp = match &sh.rhs {
                        Some(v) => serde_json::from_value(v.clone())
                            .map_err(|e| format!("Failed to parse shorthand {} rhs: {}", op_up, e))?,
                        None => return Err(format!("Missing rhs in binary {} filter", op_up)),
                    };
                    return Self::compile_sub_exp_with_schema(
                        &SubExp::BinaryFilter {
                            op: op_up,
                            lhs: Box::new(lhs_sub),
                            rhs: Box::new(rhs_sub),
                        },
                        schema_cols,
                    );
                }
                if op_up == "NOT" {
                    let lhs_sub: SubExp = serde_json::from_value(sh.lhs.clone())
                        .map_err(|e| format!("Failed to parse shorthand NOT lhs: {}", e))?;
                    return Self::compile_sub_exp_with_schema(
                        &SubExp::UnaryNot {
                            op: "NOT".to_string(),
                            lhs: Box::new(lhs_sub),
                        },
                        schema_cols,
                    );
                }
                let lhs_exp = match &sh.lhs {
                    Value::String(s) => ValExp::Typed(TypedValExp::ColRef {
                        col_name: s.clone(),
                        tbl_alias: None,
                    }),
                    other => ValExp::Literal(other.clone()),
                };
                let rhs_exp = match &sh.rhs {
                    Some(v) => ValExp::Literal(v.clone()),
                    None => ValExp::Literal(Value::Null),
                };
                Self::compile_bin_rel_with_schema(&sh.op, &lhs_exp, &rhs_exp, schema_cols)
            }
        }
    }

    fn extract_scalar_literal(vexp: &ValExp) -> Option<&Value> {
        match vexp {
            ValExp::Literal(v) => Some(v),
            ValExp::Typed(TypedValExp::ConstVal { val }) => Some(val),
            _ => None,
        }
    }

    fn compile_bin_rel_with_schema(
        op: &str,
        lhs: &ValExp,
        rhs: &ValExp,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> Result<String, String> {
        let op_up = op.to_uppercase();
        let (lhs_sql, lhs_is_json) = Self::compile_val_exp_with_meta(lhs, schema_cols)?;

        // Extract rhs text for forensic pattern normalization
        let rhs_str = match rhs {
            ValExp::Literal(Value::String(s)) => Some(s.as_str()),
            ValExp::Typed(TypedValExp::ConstVal { val: Value::String(s) }) => Some(s.as_str()),
            _ => None,
        };

        let has_slashes = rhs_str.map(|s| s.contains('/') || s.contains('\\')).unwrap_or(false);

        // Path-normalized lhs if slashes are present
        let eff_lhs = if has_slashes {
            format!("REGEXP_REPLACE({}::VARCHAR, '[\\\\/]+', '/', 'g')", lhs_sql)
        } else {
            format!("{}::VARCHAR", lhs_sql)
        };

        let rhs_scalar = Self::extract_scalar_literal(rhs);
        let rhs_json_scalar_sql = if lhs_is_json {
            match rhs_scalar {
                Some(Value::Number(n)) => Some(format!("'{}'", n)),
                Some(Value::Bool(b)) => Some(if *b { "'true'".to_string() } else { "'false'".to_string() }),
                _ => None,
            }
        } else {
            None
        };

        match op_up.as_str() {
            "EQ" => {
                if has_slashes {
                    let norm_rhs = Self::normalize_path_slashes(rhs_str.unwrap());
                    Ok(format!("{} = '{}'", eff_lhs, norm_rhs.replace('\'', "''")))
                } else {
                    let rhs_sql = match rhs_json_scalar_sql {
                        Some(s) => s,
                        None => Self::compile_val_exp_with_meta(rhs, schema_cols)?.0,
                    };
                    Ok(format!("{} = {}", lhs_sql, rhs_sql))
                }
            }
            "NEQ" => {
                if has_slashes {
                    let norm_rhs = Self::normalize_path_slashes(rhs_str.unwrap());
                    Ok(format!("{} != '{}'", eff_lhs, norm_rhs.replace('\'', "''")))
                } else {
                    let rhs_sql = match rhs_json_scalar_sql {
                        Some(s) => s,
                        None => Self::compile_val_exp_with_meta(rhs, schema_cols)?.0,
                    };
                    Ok(format!("{} != {}", lhs_sql, rhs_sql))
                }
            }
            "GT" | "GE" | "LT" | "LE" => {
                let cmp_op = match op_up.as_str() {
                    "GT" => ">",
                    "GE" => ">=",
                    "LT" => "<",
                    _ => "<=",
                };
                let rhs_sql = Self::compile_val_exp_with_meta(rhs, schema_cols)?.0;
                let cmp_lhs = if lhs_is_json && matches!(rhs_scalar, Some(Value::Number(_))) {
                    format!("TRY_CAST({} AS DOUBLE)", lhs_sql)
                } else {
                    lhs_sql
                };
                Ok(format!("{} {} {}", cmp_lhs, cmp_op, rhs_sql))
            }
            "BEGINS" | "STARTSWITH" => {
                let term = rhs_str.unwrap_or("");
                let sanitized = Self::escape_ilike_term(term, has_slashes);
                Ok(format!("{} ILIKE '{}%' ESCAPE '\\'", eff_lhs, sanitized))
            }
            "NOTBEGINS" => {
                let term = rhs_str.unwrap_or("");
                let sanitized = Self::escape_ilike_term(term, has_slashes);
                Ok(format!("{} NOT ILIKE '{}%' ESCAPE '\\'", eff_lhs, sanitized))
            }
            "ENDS" | "ENDSWITH" => {
                let term = rhs_str.unwrap_or("");
                let sanitized = Self::escape_ilike_term(term, has_slashes);
                Ok(format!("{} ILIKE '%{}' ESCAPE '\\'", eff_lhs, sanitized))
            }
            "NOTENDS" => {
                let term = rhs_str.unwrap_or("");
                let sanitized = Self::escape_ilike_term(term, has_slashes);
                Ok(format!("{} NOT ILIKE '%{}' ESCAPE '\\'", eff_lhs, sanitized))
            }
            "CONTAINS" => {
                let term = rhs_str.unwrap_or("");
                let sanitized = Self::escape_ilike_term(term, has_slashes);
                Ok(format!("{} ILIKE '%{}%' ESCAPE '\\'", eff_lhs, sanitized))
            }
            "NOTCONTAINS" => {
                let term = rhs_str.unwrap_or("");
                let sanitized = Self::escape_ilike_term(term, has_slashes);
                Ok(format!("{} NOT ILIKE '%{}%' ESCAPE '\\'", eff_lhs, sanitized))
            }
            "IN" | "NOTIN" => {
                let is_notin = op_up == "NOTIN";
                let arr_opt: Option<&Vec<Value>> = match rhs {
                    ValExp::Literal(Value::Array(arr)) => Some(arr),
                    ValExp::Typed(TypedValExp::ConstVal { val: Value::Array(arr) }) => Some(arr),
                    _ => None,
                };

                if let Some(arr) = arr_opt {
                    if arr.is_empty() {
                        return if is_notin {
                            Ok("1=1".to_string())
                        } else {
                            Ok("1=0".to_string())
                        };
                    }
                    let any_slashes = arr.iter().any(|v| {
                        v.as_str()
                            .map(|s| s.contains('/') || s.contains('\\'))
                            .unwrap_or(false)
                    });
                    let target_lhs = if any_slashes {
                        format!("REGEXP_REPLACE({}::VARCHAR, '[\\\\/]+', '/', 'g')", lhs_sql)
                    } else {
                        lhs_sql.clone()
                    };
                    let in_list = arr
                        .iter()
                        .map(|v| match v {
                            Value::String(s) => {
                                let norm = if any_slashes {
                                    Self::normalize_path_slashes(s)
                                } else {
                                    s.clone()
                                };
                                format!("'{}'", norm.replace('\'', "''"))
                            }
                            Value::Null => "NULL".to_string(),
                            Value::Bool(b) => {
                                if lhs_is_json {
                                    if *b { "'true'".to_string() } else { "'false'".to_string() }
                                } else if *b {
                                    "TRUE".to_string()
                                } else {
                                    "FALSE".to_string()
                                }
                            }
                            Value::Number(n) => {
                                if lhs_is_json {
                                    format!("'{}'", n)
                                } else {
                                    n.to_string()
                                }
                            }
                            other => other.to_string(),
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    let neg = if is_notin { "NOT " } else { "" };
                    Ok(format!("{} {}IN ({})", target_lhs, neg, in_list))
                } else {
                    let (in_expr, _) = Self::compile_val_exp_with_meta(rhs, schema_cols)?;
                    if in_expr.trim().is_empty() {
                        if is_notin {
                            Ok("1=1".to_string())
                        } else {
                            Ok("1=0".to_string())
                        }
                    } else {
                        let neg = if is_notin { "NOT " } else { "" };
                        Ok(format!("{} {}IN ({})", lhs_sql, neg, in_expr))
                    }
                }
            }
            "REGEX" => {
                let term = rhs_str.unwrap_or("");
                Ok(format!("regexp_matches({}, '{}')", lhs_sql, term.replace('\'', "''")))
            }
            "ISNULL" => Ok(format!("{} IS NULL", lhs_sql)),
            "NOTNULL" | "NOTISNULL" => Ok(format!("{} IS NOT NULL", lhs_sql)),
            _ => Err(format!("Unsupported binary relation operator: {}", op)),
        }
    }

    /// Symmetrically normalize path slashes by replacing all backslashes with forward slashes
    /// and collapsing contiguous runs of slashes into a single forward slash.
    /// This strictly mirrors DuckDB's `REGEXP_REPLACE(col, '[\\/]+', '/', 'g')`.
    pub fn normalize_path_slashes(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        let mut prev_slash = false;
        for c in s.chars() {
            if c == '/' || c == '\\' {
                if !prev_slash {
                    out.push('/');
                    prev_slash = true;
                }
            } else {
                out.push(c);
                prev_slash = false;
            }
        }
        out
    }

    pub fn escape_ilike_term(term: &str, has_slashes: bool) -> String {
        let base = if has_slashes {
            Self::normalize_path_slashes(term)
        } else {
            term.replace('\\', "\\\\")
        };
        base.replace('%', "\\%")
            .replace('_', "\\_")
            .replace('\'', "''")
    }

    /// Resolve a `ColRef` name against an optional column-type map.
    /// When `col_name` does not exist verbatim in `schema_cols`, finds the longest
    /// dot-delimited prefix present in `schema_cols` and compiles a safe DuckDB
    /// JSON extraction expression. Returns `(sql_expr, is_json_extracted)`.
    pub fn resolve_column_sql_expr(
        col_name: &str,
        tbl_alias: Option<&str>,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> (String, bool) {
        let qualify = |ident: &str| -> String {
            let q = Self::quote_ident(ident);
            match tbl_alias {
                Some(alias) => format!("{}.{}", Self::quote_ident(alias), q),
                None => q,
            }
        };

        let Some(cols) = schema_cols else {
            return (qualify(col_name), false);
        };

        // Exact literal column always takes precedence over virtual JSON unpacking.
        if cols.contains_key(col_name) {
            return (qualify(col_name), false);
        }

        // Longest prefix before `.` that matches a real schema column.
        let mut matched: Option<(&str, &str, &str)> = None;
        for (dot_idx, _) in col_name.match_indices('.').rev() {
            let prefix = &col_name[..dot_idx];
            let remainder = &col_name[dot_idx + 1..];
            if !remainder.is_empty() {
                if let Some(base_type) = cols.get(prefix) {
                    matched = Some((prefix, remainder, base_type.as_str()));
                    break;
                }
            }
        }

        let Some((base_col, remainder, base_type)) = matched else {
            return (qualify(col_name), false);
        };

        let q_base = qualify(base_col);
        let upper_type = base_type.trim().to_ascii_uppercase();
        let is_struct_like = upper_type.starts_with("STRUCT")
            || upper_type.starts_with("MAP")
            || upper_type.starts_with("UNION");
        let json_src = if is_struct_like {
            format!("to_json({})", q_base)
        } else {
            format!("CAST({} AS VARCHAR)", q_base)
        };

        let expr = if !remainder.contains('.') {
            let single_path = build_safe_duckdb_json_path(&[remainder.to_string()]).replace('\'', "''");
            if is_struct_like {
                format!("(json_extract_string({}, '{}'))", json_src, single_path)
            } else {
                format!(
                    "(CASE WHEN json_valid({src}) THEN json_extract_string({src}, '{p}') ELSE NULL END)",
                    src = json_src,
                    p = single_path
                )
            }
        } else {
            let segments: Vec<String> = remainder.split('.').map(str::to_string).collect();
            let nested_path = build_safe_duckdb_json_path(&segments).replace('\'', "''");
            let flat_path = build_safe_duckdb_json_path(&[remainder.to_string()]).replace('\'', "''");
            if is_struct_like {
                format!(
                    "(COALESCE(json_extract_string({}, '{}'), json_extract_string({}, '{}')))",
                    json_src, nested_path, json_src, flat_path
                )
            } else {
                format!(
                    "(CASE WHEN json_valid({src}) THEN COALESCE(json_extract_string({src}, '{pn}'), json_extract_string({src}, '{pf}')) ELSE NULL END)",
                    src = json_src,
                    pn = nested_path,
                    pf = flat_path
                )
            }
        };

        (expr, true)
    }

    fn compile_val_exp_with_meta(
        vexp: &ValExp,
        schema_cols: Option<&HashMap<String, String>>,
    ) -> Result<(String, bool), String> {
        match vexp {
            ValExp::Literal(val) => {
                let s = match val {
                    Value::Null => "NULL".to_string(),
                    Value::Bool(b) => if *b { "TRUE".to_string() } else { "FALSE".to_string() },
                    Value::Number(n) => n.to_string(),
                    Value::String(s) => format!("'{}'", s.replace('\'', "''")),
                    Value::Array(arr) => arr
                        .iter()
                        .map(|v| match v {
                            Value::String(s) => format!("'{}'", s.replace('\'', "''")),
                            Value::Null => "NULL".to_string(),
                            Value::Bool(b) => if *b { "TRUE".to_string() } else { "FALSE".to_string() },
                            Value::Number(n) => n.to_string(),
                            other => other.to_string(),
                        })
                        .collect::<Vec<_>>()
                        .join(", "),
                    Value::Object(_) => format!("'{}'", val.to_string().replace('\'', "''")),
                };
                Ok((s, false))
            }
            ValExp::Typed(typed) => match typed {
                TypedValExp::ColRef { col_name, tbl_alias } => {
                    Ok(Self::resolve_column_sql_expr(col_name, tbl_alias.as_deref(), schema_cols))
                }
                TypedValExp::ConstVal { val } => {
                    Self::compile_val_exp_with_meta(&ValExp::Literal(val.clone()), schema_cols)
                }
                TypedValExp::BinValExp { op, lhs, rhs } => {
                    let (l, _) = Self::compile_val_exp_with_meta(lhs, schema_cols)?;
                    let (r, _) = Self::compile_val_exp_with_meta(rhs, schema_cols)?;
                    Ok((format!("({} {} {})", l, op, r), false))
                }
                TypedValExp::UnaryValExp { op, arg } => {
                    let (a, _) = Self::compile_val_exp_with_meta(arg, schema_cols)?;
                    Ok((format!("{}({})", op, a), false))
                }
                TypedValExp::AsString { val_exp } => {
                    let (a, _) = Self::compile_val_exp_with_meta(val_exp, schema_cols)?;
                    Ok((format!("CAST({} AS VARCHAR)", a), false))
                }
                TypedValExp::CastExp { sub_exp, as_type } => {
                    let (a, _) = Self::compile_val_exp_with_meta(sub_exp, schema_cols)?;
                    let t_str = as_type.as_str().unwrap_or("VARCHAR");
                    Ok((format!("CAST({} AS {})", a, t_str), false))
                }
            },
        }
    }

    pub fn quote_ident(ident: &str) -> String {
        format!("\"{}\"", ident.replace('"', "\"\""))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_project_after_filter_and_sort_with_hidden_filter_column_on_duckdb() {
        let query = QueryRep::Project {
            cols: vec!["id".to_string(), "msg".to_string()],
            from: Box::new(QueryRep::Sort {
                keys: vec![SortKey::Tuple("ts".to_string(), false)],
                from: Box::new(QueryRep::Filter {
                    fexp: FilterExp::Single(SubExp::BinRel(BinRelExp {
                        exp_type: "BinRelExp".to_string(),
                        op: "EQ".to_string(),
                        lhs: ValExp::Typed(TypedValExp::ColRef {
                            col_name: "hidden_tag".to_string(),
                            tbl_alias: None,
                        }),
                        rhs: ValExp::Typed(TypedValExp::ConstVal {
                            val: Value::String("keep".to_string()),
                        }),
                    })),
                    from: Box::new(QueryRep::Table {
                        table_name: "events".to_string(),
                    }),
                }),
            }),
        };

        let sql = QueryExpCompiler::compile(&query, Some(0), Some(10))
            .expect("Compile Project after Sort + Filter");
        assert!(sql.contains("WHERE"), "Expected WHERE clause in SQL: {}", sql);
        assert!(sql.contains("ORDER BY"), "Expected ORDER BY clause in SQL: {}", sql);
        assert!(
            sql.starts_with("SELECT \"id\", \"msg\" FROM"),
            "Expected outer projection of only [id, msg], got: {}",
            sql
        );

        let conn = duckdb::Connection::open_in_memory().expect("open in-memory DuckDB");
        conn.execute_batch(
            "CREATE TABLE events (id INTEGER, ts INTEGER, msg VARCHAR, hidden_tag VARCHAR);
             INSERT INTO events VALUES
               (1, 100, 'first-keep', 'keep'),
               (2, 300, 'drop-me', 'drop'),
               (3, 200, 'second-keep', 'keep'),
               (4, 400, 'latest-keep', 'keep');",
        )
        .expect("seed events table");

        let mut stmt = conn.prepare(&sql).expect("prepare compiled SQL");
        let mut rows = stmt.query([]).expect("execute compiled SQL");

        let col_names: Vec<String> = rows
            .as_ref()
            .expect("rows statement ref")
            .column_names()
            .into_iter()
            .map(|c| c.to_string())
            .collect();
        assert_eq!(col_names, vec!["id".to_string(), "msg".to_string()]);

        let mut results = Vec::new();
        while let Some(row) = rows.next().expect("read row") {
            let id: i32 = row.get(0).expect("id col");
            let msg: String = row.get(1).expect("msg col");
            results.push((id, msg));
        }

        // Filtered to hidden_tag == 'keep', sorted by ts DESC (400 -> id 4, 200 -> id 3, 100 -> id 1)
        assert_eq!(
            results,
            vec![
                (4, "latest-keep".to_string()),
                (3, "second-keep".to_string()),
                (1, "first-keep".to_string()),
            ]
        );
    }

    #[test]
    fn test_group_by_rejects_injected_agg_fn_and_allows_allowlist() {
        let injected = QueryRep::GroupBy {
            cols: vec!["cat".to_string()],
            aggs: vec![AggColSpec::Tuple(
                "COUNT(*)) FROM events; DROP TABLE events; --".to_string(),
                "qty".to_string(),
            )],
            from: Box::new(QueryRep::Table {
                table_name: "events".to_string(),
            }),
        };
        let err = QueryExpCompiler::compile(&injected, None, None)
            .expect_err("malicious aggregate function must be rejected");
        assert!(err.contains("Unsupported aggregate function"), "got: {}", err);

        for safe_fn in [
            "count",
            "count_distinct",
            "sum",
            "avg",
            "min",
            "max",
            "first",
            "last",
            "any_value",
            "median",
            "stddev",
            "variance",
            "approx_count_distinct",
        ] {
            let valid = QueryRep::GroupBy {
                cols: vec!["cat".to_string()],
                aggs: vec![AggColSpec::Tuple(safe_fn.to_string(), "qty".to_string())],
                from: Box::new(QueryRep::Table {
                    table_name: "events".to_string(),
                }),
            };
            assert!(
                QueryExpCompiler::compile(&valid, None, None).is_ok(),
                "allowlisted agg '{}' must compile",
                safe_fn
            );
        }
    }

    fn mk_col_filter(col: &str, op: &str, val: Value) -> FilterExp {
        FilterExp::Single(SubExp::BinRel(BinRelExp {
            exp_type: "BinRelExp".to_string(),
            op: op.to_string(),
            lhs: ValExp::Typed(TypedValExp::ColRef {
                col_name: col.to_string(),
                tbl_alias: None,
            }),
            rhs: ValExp::Typed(TypedValExp::ConstVal { val }),
        }))
    }

    #[test]
    fn test_json_subkey_filter_with_dirty_rows_on_duckdb() {
        let mut schema_cols = HashMap::new();
        schema_cols.insert("id".to_string(), "INTEGER".to_string());
        schema_cols.insert("payload_json".to_string(), "VARCHAR".to_string());

        let fexp = mk_col_filter(
            "payload_json.TargetUserSid",
            "EQ",
            Value::String("S-1-0-0".to_string()),
        );
        let query = QueryRep::Filter {
            fexp,
            from: Box::new(QueryRep::Table {
                table_name: "evtx_events".to_string(),
            }),
        };

        let sql = QueryExpCompiler::compile_with_schema(&query, Some(&schema_cols), None, None)
            .expect("compile JSON subkey filter");
        assert!(sql.contains("json_valid"), "SQL must guard invalid/empty JSON: {}", sql);
        assert!(
            sql.contains("json_extract_string"),
            "SQL must extract JSON key: {}",
            sql
        );

        let conn = duckdb::Connection::open_in_memory().expect("open DuckDB");
        conn.execute_batch(
            "CREATE TABLE evtx_events (id INTEGER, payload_json VARCHAR);
             INSERT INTO evtx_events VALUES
               (1, '{\"TargetUserSid\":\"S-1-0-0\",\"TargetUserName\":\"SYSTEM\"}'),
               (2, ''),
               (3, NULL),
               (4, '{malformed-json'),
               (5, '{\"TargetUserSid\":\"S-1-5-18\"}');",
        )
        .expect("seed table");

        let count_sql = QueryExpCompiler::compile_count_with_schema(&query, Some(&schema_cols))
            .expect("compile count");
        let count: i64 = conn
            .query_row(&count_sql, [], |r| r.get(0))
            .expect("count query must succeed");
        assert_eq!(count, 1);

        let id: i32 = conn
            .query_row(&sql, [], |r| r.get(0))
            .expect("filter query must return row 1");
        assert_eq!(id, 1);
    }

    #[test]
    fn test_exact_dotted_column_wins_over_virtual_json_prefix() {
        let mut schema_cols = HashMap::new();
        schema_cols.insert("user".to_string(), "VARCHAR".to_string());
        schema_cols.insert("user.name".to_string(), "VARCHAR".to_string());

        let (sql_expr, is_json) =
            QueryExpCompiler::resolve_column_sql_expr("user.name", None, Some(&schema_cols));
        assert!(!is_json, "exact dotted column must not use JSON extraction");
        assert_eq!(sql_expr, "\"user.name\"");
    }

    #[test]
    fn test_json_numeric_and_bool_eq_in_and_gt_comparisons_on_duckdb() {
        let mut schema_cols = HashMap::new();
        schema_cols.insert("id".to_string(), "INTEGER".to_string());
        schema_cols.insert("payload_json".to_string(), "VARCHAR".to_string());

        let conn = duckdb::Connection::open_in_memory().expect("open DuckDB");
        conn.execute_batch(
            "CREATE TABLE logs (id INTEGER, payload_json VARCHAR);
             INSERT INTO logs VALUES
               (1, '{\"Port\":443,\"Ok\":true}'),
               (2, '{\"Port\":\"unknown\",\"Ok\":false}'),
               (3, '');",
        )
        .expect("seed logs");

        // EQ numeric against dirty non-numeric row
        let eq_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Port", "EQ", json!(443)),
            from: Box::new(QueryRep::Table {
                table_name: "logs".to_string(),
            }),
        };
        let eq_sql = QueryExpCompiler::compile_count_with_schema(&eq_q, Some(&schema_cols))
            .expect("compile numeric EQ");
        let eq_cnt: i64 = conn.query_row(&eq_sql, [], |r| r.get(0)).expect("execute numeric EQ");
        assert_eq!(eq_cnt, 1);

        // IN mixed array against dirty row
        let in_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Port", "IN", json!([80, 443])),
            from: Box::new(QueryRep::Table {
                table_name: "logs".to_string(),
            }),
        };
        let in_sql = QueryExpCompiler::compile_count_with_schema(&in_q, Some(&schema_cols))
            .expect("compile IN");
        let in_cnt: i64 = conn.query_row(&in_sql, [], |r| r.get(0)).expect("execute IN");
        assert_eq!(in_cnt, 1);

        // GT numeric uses TRY_CAST
        let gt_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Port", "GT", json!(100)),
            from: Box::new(QueryRep::Table {
                table_name: "logs".to_string(),
            }),
        };
        let gt_sql = QueryExpCompiler::compile_count_with_schema(&gt_q, Some(&schema_cols))
            .expect("compile GT");
        let gt_cnt: i64 = conn.query_row(&gt_sql, [], |r| r.get(0)).expect("execute GT");
        assert_eq!(gt_cnt, 1);

        // Bool EQ
        let bool_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Ok", "EQ", Value::Bool(true)),
            from: Box::new(QueryRep::Table {
                table_name: "logs".to_string(),
            }),
        };
        let bool_sql = QueryExpCompiler::compile_count_with_schema(&bool_q, Some(&schema_cols))
            .expect("compile bool EQ");
        let bool_cnt: i64 = conn
            .query_row(&bool_sql, [], |r| r.get(0))
            .expect("execute bool EQ");
        assert_eq!(bool_cnt, 1);
    }

    #[test]
    fn test_json_nested_and_flat_dotted_paths_slashes_and_isnull_on_duckdb() {
        let mut schema_cols = HashMap::new();
        schema_cols.insert("id".to_string(), "INTEGER".to_string());
        schema_cols.insert("payload_json".to_string(), "VARCHAR".to_string());

        let conn = duckdb::Connection::open_in_memory().expect("open DuckDB");
        conn.execute_batch(
            "CREATE TABLE paths (id INTEGER, payload_json VARCHAR);
             INSERT INTO paths VALUES
               (1, '{\"Actor\":{\"Name\":\"alice\"},\"Image\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\"}'),
               (2, '{\"Actor.Name\":\"bob\"}'),
               (3, '{}');",
        )
        .expect("seed paths");

        // Nested object
        let nested_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Actor.Name", "EQ", json!("alice")),
            from: Box::new(QueryRep::Table {
                table_name: "paths".to_string(),
            }),
        };
        let nested_sql =
            QueryExpCompiler::compile_with_schema(&nested_q, Some(&schema_cols), None, None)
                .expect("compile nested");
        let id1: i32 = conn.query_row(&nested_sql, [], |r| r.get(0)).expect("run nested");
        assert_eq!(id1, 1);

        // Flat dotted key fallback
        let flat_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Actor.Name", "EQ", json!("bob")),
            from: Box::new(QueryRep::Table {
                table_name: "paths".to_string(),
            }),
        };
        let flat_sql =
            QueryExpCompiler::compile_with_schema(&flat_q, Some(&schema_cols), None, None)
                .expect("compile flat dotted key");
        let id2: i32 = conn.query_row(&flat_sql, [], |r| r.get(0)).expect("run flat");
        assert_eq!(id2, 2);

        // Windows slash normalization + CONTAINS
        let slash_q = QueryRep::Filter {
            fexp: mk_col_filter("payload_json.Image", "CONTAINS", json!("Windows\\System32")),
            from: Box::new(QueryRep::Table {
                table_name: "paths".to_string(),
            }),
        };
        let slash_sql =
            QueryExpCompiler::compile_with_schema(&slash_q, Some(&schema_cols), None, None)
                .expect("compile slash contains");
        let id_slash: i32 = conn.query_row(&slash_sql, [], |r| r.get(0)).expect("run slash");
        assert_eq!(id_slash, 1);

        // ISNULL / NOTNULL
        let isnull_f = FilterExp::Single(SubExp::UnaryRel(UnaryRelExp {
            exp_type: "UnaryRelExp".to_string(),
            op: "ISNULL".to_string(),
            arg: ValExp::Typed(TypedValExp::ColRef {
                col_name: "payload_json.Image".to_string(),
                tbl_alias: None,
            }),
        }));
        let isnull_q = QueryRep::Filter {
            fexp: isnull_f,
            from: Box::new(QueryRep::Table {
                table_name: "paths".to_string(),
            }),
        };
        let isnull_cnt_sql =
            QueryExpCompiler::compile_count_with_schema(&isnull_q, Some(&schema_cols))
                .expect("compile isnull");
        let isnull_cnt: i64 = conn
            .query_row(&isnull_cnt_sql, [], |r| r.get(0))
            .expect("run isnull");
        assert_eq!(isnull_cnt, 2);
    }

    #[test]
    fn test_struct_column_subkey_uses_to_json_on_duckdb() {
        let mut schema_cols = HashMap::new();
        schema_cols.insert("id".to_string(), "INTEGER".to_string());
        schema_cols.insert("meta".to_string(), "STRUCT(host VARCHAR, pid INTEGER)".to_string());

        let conn = duckdb::Connection::open_in_memory().expect("open DuckDB");
        conn.execute_batch(
            "CREATE TABLE events (id INTEGER, meta STRUCT(host VARCHAR, pid INTEGER));
             INSERT INTO events VALUES
               (1, {'host': 'srv1', 'pid': 100}),
               (2, {'host': 'srv2', 'pid': 200});",
        )
        .expect("seed struct table");

        let q = QueryRep::Filter {
            fexp: mk_col_filter("meta.host", "EQ", json!("srv1")),
            from: Box::new(QueryRep::Table {
                table_name: "events".to_string(),
            }),
        };
        let sql = QueryExpCompiler::compile_with_schema(&q, Some(&schema_cols), None, None)
            .expect("compile struct filter");
        assert!(sql.contains("to_json"), "STRUCT must convert via to_json: {}", sql);
        let id: i32 = conn.query_row(&sql, [], |r| r.get(0)).expect("run struct filter");
        assert_eq!(id, 1);
    }

    #[test]
    fn test_raw_sql_rel_exp_parenthesized_only_when_compound() {
        let raw_block = SubExp::RawSql(RawSqlRelExp {
            exp_type: "RawSqlRelExp".to_string(),
            sql_predicate: "\"EventID\" = 1 OR \"EventID\" = 4688".to_string(),
        });
        let single_f = FilterExp::Compound(CompoundFilterExp {
            op: "AND".to_string(),
            op_args: vec![raw_block.clone()],
        });
        let single_sql = QueryExpCompiler::compile_filter(&single_f).expect("compile single raw");
        assert_eq!(single_sql, "\"EventID\" = 1 OR \"EventID\" = 4688");

        let bin_rel = SubExp::BinRel(BinRelExp {
            exp_type: "BinRelExp".to_string(),
            op: "EQ".to_string(),
            lhs: ValExp::Typed(TypedValExp::ColRef {
                col_name: "Host".to_string(),
                tbl_alias: None,
            }),
            rhs: ValExp::Typed(TypedValExp::ConstVal {
                val: json!("srv1"),
            }),
        });
        let multi_f = FilterExp::Compound(CompoundFilterExp {
            op: "AND".to_string(),
            op_args: vec![bin_rel, raw_block],
        });
        let multi_sql = QueryExpCompiler::compile_filter(&multi_f).expect("compile multi raw");
        assert_eq!(
            multi_sql,
            "\"Host\" = 'srv1' AND (\"EventID\" = 1 OR \"EventID\" = 4688)"
        );
    }

    #[test]
    fn test_compound_not_filter_compilation() {
        let port_445 = SubExp::BinRel(BinRelExp {
            exp_type: "BinRelExp".to_string(),
            op: "EQ".to_string(),
            lhs: ValExp::Typed(TypedValExp::ColRef {
                col_name: "DestinationPort".to_string(),
                tbl_alias: None,
            }),
            rhs: ValExp::Typed(TypedValExp::ConstVal { val: json!(445) }),
        });
        let port_139 = SubExp::BinRel(BinRelExp {
            exp_type: "BinRelExp".to_string(),
            op: "EQ".to_string(),
            lhs: ValExp::Typed(TypedValExp::ColRef {
                col_name: "DestinationPort".to_string(),
                tbl_alias: None,
            }),
            rhs: ValExp::Typed(TypedValExp::ConstVal { val: json!(139) }),
        });
        let raw_exc = SubExp::RawSql(RawSqlRelExp {
            exp_type: "RawSqlRelExp".to_string(),
            sql_predicate: "\"Host\" = 'dc01'".to_string(),
        });

        let single_not = FilterExp::Compound(CompoundFilterExp {
            op: "NOT".to_string(),
            op_args: vec![raw_exc.clone()],
        });
        assert_eq!(
            QueryExpCompiler::compile_filter(&single_not).expect("single NOT"),
            "NOT ((\"Host\" = 'dc01'))"
        );

        let multi_not = FilterExp::Compound(CompoundFilterExp {
            op: "NOT".to_string(),
            op_args: vec![port_445.clone(), port_139.clone()],
        });
        assert_eq!(
            QueryExpCompiler::compile_filter(&multi_not).expect("multi NOT"),
            "NOT (\"DestinationPort\" = 445 AND \"DestinationPort\" = 139)"
        );

        let nested = FilterExp::Compound(CompoundFilterExp {
            op: "AND".to_string(),
            op_args: vec![
                SubExp::NestedFilter(CompoundFilterExp {
                    op: "NOT".to_string(),
                    op_args: vec![raw_exc],
                }),
                SubExp::NestedFilter(CompoundFilterExp {
                    op: "OR".to_string(),
                    op_args: vec![port_445, port_139],
                }),
            ],
        });
        assert_eq!(
            QueryExpCompiler::compile_filter(&nested).expect("nested AND -> NOT + OR"),
            "(NOT ((\"Host\" = 'dc01'))) AND (\"DestinationPort\" = 445 OR \"DestinationPort\" = 139)"
        );
    }
}
