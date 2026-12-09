//! Gate 2 Challenger Regression Tests
//!
//! Deterministic reproductions for bugs discovered during empirical Gate 2 audit:
//! 1. `view_builder.rs`: `has_header: true` leaks internal `_body` column and duplicates `header_col_name` (`hdr_1`).
//! 2. `view_planner.rs`: pivoted sort join uses `=` instead of `IS NOT DISTINCT FROM` on `_path<i>`, breaking sorting for `NULL` pivot groups.

use arrow::array::{Array, Int32Array, StringArray};
use arrow::ipc::reader::StreamReader;
use arrow::record_batch::RecordBatch;
use pulex_lib::engine::query_compiler::SortKey;
use pulex_lib::engine::view_builder::{
    create_derived_view_with_state, DerivedFieldMapping, DerivedViewMode, DerivedViewRequest,
    HeaderSplitSpec,
};
use pulex_lib::engine::view_planner::{
    fetch_view_page_with_state, FetchViewPageRequest,
};
use pulex_lib::portable::ToadConfig;
use pulex_lib::state::AppState;
use serde_json::json;
use std::collections::HashMap;
use std::io::Cursor;
use tauri::ipc::{InvokeResponseBody, IpcResponse, Response};

fn make_temp_dir(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pulex_gate2_reg_{}_{}_{}",
        label,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn decode_ipc_response(resp: Response) -> (arrow::datatypes::SchemaRef, Vec<RecordBatch>) {
    let body = resp.body().expect("Response body");
    let bytes = match body {
        InvokeResponseBody::Raw(b) => b,
        _ => panic!("Expected Raw Arrow IPC body"),
    };
    let reader = StreamReader::try_new(Cursor::new(bytes), None).expect("StreamReader");
    let schema = reader.schema();
    let batches: Vec<RecordBatch> = reader.map(|r| r.expect("batch")).collect();
    (schema, batches)
}

#[tokio::test]
async fn reg_derived_view_has_header_does_not_leak_body_or_duplicate_header_col() {
    let dir = make_temp_dir("header_leak");
    let state = AppState::new(dir.clone(), ToadConfig::default());
    let pool = state.get_duckdb_pool().await;
    pool.eval_ui_conn(|conn| {
        conn.execute_batch(
            "CREATE TABLE \"hdr_tbl\" (\"raw_line\" VARCHAR);
             INSERT INTO \"hdr_tbl\" VALUES
               ('hdr1: a=10'),
               ('hdr2: b=20');",
        )
        .map_err(|e| e.to_string())
    })
    .await
    .expect("seed hdr_tbl");

    let resp = create_derived_view_with_state(
        &state,
        DerivedViewRequest {
            base_table: "hdr_tbl".to_string(),
            target_column: "raw_line".to_string(),
            view_name: Some("hdr_tbl_rx1".to_string()),
            mode: DerivedViewMode::KeyValue {
                delimiter: " ".to_string(),
                kv_assign: "=".to_string(),
                quote_open: Some("\"".to_string()),
                quote_close: Some("\"".to_string()),
                mappings: vec![DerivedFieldMapping {
                    source_key_or_idx: json!("a"),
                    output_col_name: "ext_a".to_string(),
                    col_type: Some("VARCHAR".to_string()),
                    enabled: true,
                    token_index: None,
                }],
            },
            header: Some(HeaderSplitSpec {
                has_header: true,
                header_sep: Some(": ".to_string()),
                header_col_name: Some("hdr".to_string()),
            }),
            first_row_is_header: None,
            first_row_header_prefix: None,
            show_record_count: Some(true),
        },
    )
    .await
    .expect("derived view with header");

    assert!(
        !resp.schema.columns.contains(&"_body".to_string()),
        "Internal CTE column '_body' must not leak into view schema: {:?}",
        resp.schema.columns
    );
    assert!(
        !resp.schema.columns.contains(&"hdr_1".to_string()),
        "Header column 'hdr' must not be duplicated as 'hdr_1': {:?}",
        resp.schema.columns
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn reg_fetch_view_page_pivot_sort_joins_null_groups() {
    let dir = make_temp_dir("null_pivot_sort");
    let state = AppState::new(dir.clone(), ToadConfig::default());
    let pool = state.get_duckdb_pool().await;
    pool.eval_ui_conn(|conn| {
        conn.execute_batch(
            "CREATE TABLE \"evt_null_piv\" (host VARCHAR, bytes BIGINT);
             INSERT INTO \"evt_null_piv\" VALUES
               ('h1', 100),
               (NULL, 500),
               (NULL, 300);",
        )
        .map_err(|e| e.to_string())
    })
    .await
    .expect("seed evt_null_piv");

    let mut agg_map = HashMap::new();
    agg_map.insert("bytes".to_string(), "sum".to_string());

    let resp = fetch_view_page_with_state(
        &state,
        FetchViewPageRequest {
            base_query: json!({ "operator": "table", "tableName": "evt_null_piv" }),
            display_columns: vec!["host".into(), "bytes".into()],
            filter_exp: None,
            omni_search: None,
            sort_key: vec![SortKey::Tuple("bytes".into(), false)],
            vpivots: vec!["host".into()],
            pivot_leaf_column: None,
            show_root: true,
            show_record_count: true,
            open_paths: vec![],
            agg_map,
            current_page: 1,
            page_size: 1000,
            auto_sort_max_rows: None,
            known_filter_row_count: None,
        },
    )
    .await
    .expect("pivot fetch_view_page");

    let (schema, batches) = decode_ipc_response(resp);
    let batch = &batches[0];
    let depth_col = batch
        .column(schema.index_of("_depth").unwrap())
        .as_any()
        .downcast_ref::<Int32Array>()
        .unwrap();
    let pivot_col = batch
        .column(schema.index_of("_pivot").unwrap())
        .as_any()
        .downcast_ref::<StringArray>()
        .unwrap();

    // Row 0 = Root (bytes=900, _depth=0)
    // Row 1 MUST be NULL group (bytes=800 > h1's 100 when sorted DESC)
    // Row 2 = h1 (bytes=100)
    assert_eq!(depth_col.value(0), 0);
    assert_eq!(depth_col.value(1), 1);
    assert!(
        pivot_col.is_null(1),
        "NULL group (bytes=800) must sort before 'h1' (bytes=100) on bytes DESC, but row 1 was {:?}",
        if pivot_col.is_null(1) { None } else { Some(pivot_col.value(1)) }
    );
    assert_eq!(pivot_col.value(2), "h1");

    let _ = std::fs::remove_dir_all(&dir);
}
