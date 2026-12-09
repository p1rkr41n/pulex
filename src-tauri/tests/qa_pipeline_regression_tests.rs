//! tests/qa_pipeline_regression_tests.rs
//!
//! Pipeline Regression & Phase 2-4 End-to-End QA Suite
//!
//! Verifies invariants across Phases 2-4:
//! - `evtx_parser`: 16-column Arrow schema, nullability, `extract_user_id` fallback,
//!   `positional_candidates` (`param1..param3`) extraction, `extract_fields_from_value`
//!   parity, and `ingest_evtx_file` (real `data_sample/System.evtx` when present +
//!   deterministic cancellation/corruption `.parquet.tmp` zero-debris checks).
//! - `arrow_encoder`: `encode_iter_to_vec_capped` empty stream (`0xFFFFFFFF` + `toadSchema`),
//!   `encode_empty`, multi-batch Arrow IPC roundtrip via `StreamReader`, `max_bytes` early
//!   abort, and `max_cells` early abort with exact safety cap error string.
//! - `pulex:scan_json_schema`: 100-row default preview & `sampleLimit > 1000` clamping,
//!   special keys (`#attributes`, `@xmlns`, quotes, dots), `BIGINT` -> `DOUBLE` promotion,
//!   `TIMESTAMP` inference, `STRUCT` (`to_json`) handling, `existingFields` merge, and
//!   512-char `sampleValue` truncation.
//! - `pulex:create_derived_view`: all 4 modes (`Delimiter`, `KeyValue`, `NestedJson`,
//!   `RegexCapture`), chained derived views (`_rx1` -> `_rx2`), unmatched `EXISTS (... LIMIT 1)`
//!   auto-pruning, `* EXCLUDE` collision handling, `"raw"` + header passthrough, `"Rec"` in
//!   returned `SchemaDto`, and `derived_views.json` persistence.
//! - `pulex:get_distinct_values`: bounded 128-col LRU eviction, `LIMIT 30000` sample /
//!   sorted ASC / NULL exclusion, and `StatsCache::invalidate_table` clearing stale entries.
//! - `pulex:fetch_view_page`: 1-shot Arrow IPC stream (`0xFFFFFFFF` + `toadSchema` +
//!   `pulexViewMeta`), Filter-Before-Project on hidden columns, OmniSearch, auto-sort guard
//!   thresholds (`500_000` rows / `200` cols / `10_000_000` cells), `VPivotTree` (`showRoot`,
//!   `openPaths`, `aggMap`), and adaptive buffer clamping.

use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use arrow::array::{Array, Decimal128Array, Int32Array, Int64Array, StringArray};
use arrow::datatypes::{DataType, Field, Schema, TimeUnit};
use arrow::ipc::reader::StreamReader;
use arrow::record_batch::{RecordBatch, RecordBatchReader};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use serde_json::json;
use tauri::ipc::{InvokeResponseBody, IpcResponse};

use pulex_lib::commands::query::{
    ensure_table_or_derived_chain_exists, get_distinct_values_with_state,
    handle_create_derived_view, handle_get_distinct_values, handle_scan_json_schema,
};
use pulex_lib::commands::{dispatch_invoke, route_command, CommandAction};
use pulex_lib::engine::arrow_encoder::{
    ArrowIpcEncoder, MAX_INTERACTIVE_IPC_BYTES, MAX_INTERACTIVE_IPC_CELLS,
};
use pulex_lib::engine::fast_count::FastCounter;
use pulex_lib::engine::query_compiler::SortKey;
use pulex_lib::engine::schema_mapper::SchemaDto;
use pulex_lib::engine::stats_cache::MAX_DISTINCT_CACHE_COLS;
use pulex_lib::engine::view_planner::{
    compute_adaptive_window, compute_effective_sort_key, fetch_view_page_with_gen,
    fetch_view_page_with_state, FetchViewPageRequest, PulexViewMeta,
};
use pulex_lib::ingest::evtx_parser::{
    create_evtx_arrow_schema, extract_fields_from_value, extract_rich_evtx_fields,
    extract_user_id, ingest_evtx_file,
};
use pulex_lib::ingest::scheduler::CancellationToken;
use pulex_lib::portable::ToadConfig;
use pulex_lib::state::AppState;

fn create_qa_temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pulex_qa_pipeline_{}_{}_{}",
        label,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create QA temp dir");
    dir
}

// ============================================================================
// SECTION 1: evtx_parser Schema & Field Extraction Regression Contracts
// ============================================================================

#[test]
fn qa_evtx_schema_has_exact_16_columns_types_and_nullability() {
    let schema = create_evtx_arrow_schema();
    let expected: [(&str, DataType, bool); 16] = [
        ("record_id", DataType::Int64, false),
        (
            "time_created",
            DataType::Timestamp(TimeUnit::Microsecond, Some("UTC".into())),
            false,
        ),
        ("event_id", DataType::Int32, true),
        ("provider_name", DataType::Utf8, true),
        ("level", DataType::Int32, true),
        ("channel", DataType::Utf8, true),
        ("computer", DataType::Utf8, true),
        ("user_id", DataType::Utf8, true),
        ("payload_json", DataType::Utf8, true),
        ("level_name", DataType::Utf8, true),
        ("param1", DataType::Utf8, true),
        ("param2", DataType::Utf8, true),
        ("param3", DataType::Utf8, true),
        ("binary", DataType::Utf8, true),
        ("event_data", DataType::Utf8, true),
        ("raw_event", DataType::Utf8, true),
    ];

    assert_eq!(schema.fields().len(), expected.len());
    for (idx, (name, dtype, nullable)) in expected.iter().enumerate() {
        let field = schema.field(idx);
        assert_eq!(field.name(), *name, "Column {} name mismatch", idx);
        assert_eq!(field.data_type(), dtype, "Column {} DataType mismatch", name);
        assert_eq!(
            field.is_nullable(),
            *nullable,
            "Column {} nullability mismatch",
            name
        );
    }
}

#[test]
fn qa_evtx_extract_user_id_fallback_order_and_security_precedence() {
    let sys_with_attr_sid = json!({
        "Security": { "#attributes": { "UserID": "S-1-5-18" } }
    });
    let ed_with_all = json!({
        "TargetUserSid": "S-1-5-21-TARGET",
        "SubjectUserSid": "S-1-5-21-SUBJECT",
        "TargetUserName": "alice",
        "SubjectUserName": "bob"
    });
    assert_eq!(
        extract_user_id(&sys_with_attr_sid, Some(&ed_with_all)),
        Some("S-1-5-18".to_string())
    );

    let sys_empty = json!({ "Security": { "#attributes": { "UserID": "" } } });
    assert_eq!(
        extract_user_id(&sys_empty, Some(&ed_with_all)),
        Some("S-1-5-21-TARGET".to_string())
    );

    let ed_subject_sid = json!({
        "TargetUserSid": "",
        "SubjectUserSid": "S-1-5-21-SUBJ-ONLY",
        "TargetUserName": "alice",
        "SubjectUserName": "bob"
    });
    assert_eq!(
        extract_user_id(&json!({}), Some(&ed_subject_sid)),
        Some("S-1-5-21-SUBJ-ONLY".to_string())
    );

    let ed_target_name = json!({
        "TargetUserName": "svc_acct",
        "SubjectUserName": "admin"
    });
    assert_eq!(
        extract_user_id(&json!({}), Some(&ed_target_name)),
        Some("svc_acct".to_string())
    );

    let ed_subject_name = json!({ "SubjectUserName": "SYSTEM" });
    assert_eq!(
        extract_user_id(&json!({}), Some(&ed_subject_name)),
        Some("SYSTEM".to_string())
    );

    assert_eq!(extract_user_id(&json!({}), None), None);
}

#[test]
fn qa_evtx_positional_candidates_explicit_params_and_fields_parity() {
    // Case A: Positional candidates fallback from EventData.Data array without explicit param1..param3
    let val_positional = json!({
        "Event": {
            "System": {
                "EventID": { "#text": 7036 },
                "Provider": { "#attributes": { "Name": "Service Control Manager" } },
                "Level": "4",
                "Channel": "System",
                "Computer": "HOST-01"
            },
            "EventData": {
                "Data": [
                    { "#attributes": { "Name": "TargetUserName" }, "#text": "svc_updater" },
                    { "#attributes": { "Name": "ServiceName" }, "#text": "Wuauserv" },
                    { "#attributes": { "Name": "State" }, "#text": "running" },
                    { "#attributes": { "Name": "Extra" }, "#text": "ignored_4th" }
                ],
                "Binary": "DEADBEEF"
            }
        }
    });

    let rich = extract_rich_evtx_fields(&val_positional, true);
    assert_eq!(rich.event_id, Some(7036));
    assert_eq!(rich.provider.as_deref(), Some("Service Control Manager"));
    assert_eq!(rich.level, Some(4));
    assert_eq!(rich.level_name.as_deref(), Some("Information"));
    assert_eq!(rich.channel.as_deref(), Some("System"));
    assert_eq!(rich.computer.as_deref(), Some("HOST-01"));
    assert_eq!(rich.user_id.as_deref(), Some("svc_updater"));
    assert_eq!(rich.param1.as_deref(), Some("svc_updater"));
    assert_eq!(rich.param2.as_deref(), Some("Wuauserv"));
    assert_eq!(rich.param3.as_deref(), Some("running"));
    assert_eq!(rich.binary.as_deref(), Some("DEADBEEF"));
    assert!(rich.raw_event.is_some());

    let event_data_json: serde_json::Value =
        serde_json::from_str(rich.event_data.as_deref().unwrap()).expect("valid event_data JSON");
    assert_eq!(event_data_json["TargetUserName"], "svc_updater");
    assert_eq!(event_data_json["Binary"], "DEADBEEF");

    // 7-tuple parity check
    let tuple = extract_fields_from_value(&val_positional);
    let rich_no_raw = extract_rich_evtx_fields(&val_positional, false);
    assert!(rich_no_raw.raw_event.is_none());
    assert_eq!(tuple.0, rich_no_raw.event_id);
    assert_eq!(tuple.1, rich_no_raw.provider);
    assert_eq!(tuple.2, rich_no_raw.level);
    assert_eq!(tuple.3, rich_no_raw.channel);
    assert_eq!(tuple.4, rich_no_raw.computer);
    assert_eq!(tuple.5, rich_no_raw.user_id);
    assert_eq!(tuple.6, rich_no_raw.payload_json);

    // Case B: Explicit param1/param2/param3 take precedence over positional candidates
    let val_explicit = json!({
        "Event": {
            "System": { "EventID": 1000, "Level": 2 },
            "EventData": {
                "Data": [
                    { "#attributes": { "Name": "OtherFirst" }, "#text": "not_param1" },
                    { "#attributes": { "Name": "param2" }, "#text": "explicit_p2" },
                    { "#attributes": { "Name": "param1" }, "#text": "explicit_p1" }
                ]
            }
        }
    });
    let rich_explicit = extract_rich_evtx_fields(&val_explicit, false);
    assert_eq!(rich_explicit.level_name.as_deref(), Some("Error"));
    assert_eq!(rich_explicit.param1.as_deref(), Some("explicit_p1"));
    assert_eq!(rich_explicit.param2.as_deref(), Some("explicit_p2"));
    assert_eq!(rich_explicit.param3.as_deref(), Some("not_param1"));
}

#[test]
fn qa_evtx_ingest_file_sample_or_deterministic_fallback_leaves_no_tmp() {
    let qa_dir = create_qa_temp_dir("evtx_ingest");
    let workspace_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root");
    let sample_evtx = workspace_root.join("data_sample").join("System.evtx");

    if sample_evtx.exists() {
        let target_parquet = qa_dir.join("system_qa.parquet");
        let tmp_parquet = target_parquet.with_extension("parquet.tmp");
        let ct = CancellationToken::new();

        let res = ingest_evtx_file("qa-sys", &sample_evtx, &target_parquet, 2, &ct, None)
            .expect("System.evtx ingestion must succeed");
        assert!(res.row_count > 0, "Expected non-zero rows from System.evtx");
        assert!(res.parquet_size > 0, "Expected non-empty parquet file");
        assert!(target_parquet.exists(), "Target parquet must exist");
        assert!(
            !tmp_parquet.exists(),
            "Temporary .parquet.tmp file must not remain after ingest"
        );

        let fast_count = FastCounter::count_parquet_rows(&target_parquet)
            .expect("FastCounter must read EVTX parquet footer");
        assert_eq!(fast_count, res.row_count);

        let file = fs::File::open(&target_parquet).expect("open output parquet");
        let reader = ParquetRecordBatchReaderBuilder::try_new(file)
            .expect("create parquet reader")
            .build()
            .expect("build parquet batch reader");
        assert_eq!(reader.schema().fields().len(), 16);
    } else {
        // Deterministic fallback: invalid/synthetic truncated EVTX file must fail cleanly with zero .parquet.tmp
        let fake_evtx = qa_dir.join("synthetic_corrupt.evtx");
        fs::write(&fake_evtx, b"ElfFile\x00CORRUPT_HEADER_DATA").expect("write synthetic evtx");
        let target_parquet = qa_dir.join("synthetic_qa.parquet");
        let tmp_parquet = target_parquet.with_extension("parquet.tmp");
        let ct = CancellationToken::new();

        let res = ingest_evtx_file("qa-fallback", &fake_evtx, &target_parquet, 1, &ct, None);
        assert!(res.is_err(), "Corrupt synthetic EVTX must return Err");
        assert!(
            !tmp_parquet.exists(),
            "Temporary .parquet.tmp must be cleaned up on error"
        );
    }

    // Also always verify deterministic cancellation cleanup
    let cancel_evtx = qa_dir.join("cancel_dummy.evtx");
    fs::write(&cancel_evtx, b"ElfFile\x00DUMMY").expect("write dummy evtx");
    let cancel_parquet = qa_dir.join("cancel_qa.parquet");
    let cancel_tmp = cancel_parquet.with_extension("parquet.tmp");
    let ct_cancelled = CancellationToken::new();
    ct_cancelled.cancel();
    let cancel_res = ingest_evtx_file(
        "qa-cancel",
        &cancel_evtx,
        &cancel_parquet,
        1,
        &ct_cancelled,
        None,
    );
    assert!(cancel_res.is_err());
    assert!(
        !cancel_tmp.exists(),
        ".parquet.tmp must not be left behind on cancellation"
    );

    let _ = fs::remove_dir_all(&qa_dir);
}

// ============================================================================
// SECTION 2: arrow_encoder IPC Pre-Sizing, Metadata & Safety Cap Contracts
// ============================================================================

fn make_qa_batch(schema: &Arc<Schema>, start_id: i32, rows: usize, payload: &str) -> RecordBatch {
    let ids: Vec<i64> = (start_id..start_id + rows as i32).map(|v| v as i64).collect();
    let msgs: Vec<&str> = vec![payload; rows];
    RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(Int64Array::from(ids)),
            Arc::new(StringArray::from(msgs)),
        ],
    )
    .expect("construct QA RecordBatch")
}

#[test]
fn qa_arrow_encoder_empty_stream_and_encode_empty_metadata() {
    let schema = Arc::new(Schema::new(vec![
        Field::new("record_id", DataType::Int64, false),
        Field::new("message", DataType::Utf8, true),
    ]));

    let bytes = ArrowIpcEncoder::encode_iter_to_vec_capped(
        Vec::<RecordBatch>::new(),
        &schema,
        None,
        MAX_INTERACTIVE_IPC_BYTES,
        MAX_INTERACTIVE_IPC_CELLS,
    )
    .expect("empty stream encoding must succeed");

    assert!(bytes.len() >= 8);
    assert_eq!(
        &bytes[0..4],
        &[0xFF, 0xFF, 0xFF, 0xFF],
        "Arrow IPC stream must begin with 0xFFFFFFFF continuation marker"
    );
    assert_eq!(
        &bytes[bytes.len() - 8..],
        &[0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00],
        "Arrow IPC stream must end with EOS marker"
    );

    let reader = StreamReader::try_new(Cursor::new(&bytes), None).expect("parse empty IPC stream");
    let decoded_schema = reader.schema();
    assert_eq!(
        decoded_schema.metadata().get("application").map(String::as_str),
        Some("Pulex-Tauri-v2")
    );
    let toad_schema_str = decoded_schema
        .metadata()
        .get("toadSchema")
        .expect("toadSchema metadata must be present");
    let parsed_schema: serde_json::Value =
        serde_json::from_str(toad_schema_str).expect("toadSchema must be valid JSON");
    assert_eq!(parsed_schema["columns"], json!(["record_id", "message"]));

    let batches: Vec<RecordBatch> = reader.map(|r| r.expect("ok batch")).collect();
    assert!(batches.is_empty());

    // Also verify ArrowIpcEncoder::encode_empty succeeds cleanly
    let empty_resp = ArrowIpcEncoder::encode_empty(&schema, Some("{\"columns\":[\"record_id\",\"message\"]}"))
        .expect("encode_empty must succeed");
    let _ = empty_resp;
}

#[test]
fn qa_arrow_encoder_multi_batch_ipc_roundtrip_fidelity() {
    let schema = Arc::new(Schema::new(vec![
        Field::new("id", DataType::Int64, false),
        Field::new("label", DataType::Utf8, true),
    ]));

    let b1 = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(Int64Array::from(vec![1_i64, 9_007_199_254_740_993_i64])),
            Arc::new(StringArray::from(vec![Some("alpha"), None])),
        ],
    )
    .expect("batch 1");

    let b2 = RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(Int64Array::from(vec![-42_i64, 100_i64])),
            Arc::new(StringArray::from(vec![Some("beta\nline2"), Some("gamma")])),
        ],
    )
    .expect("batch 2");

    let custom_toad_schema = r#"{"dialect":"duckdb","columns":["id","label"],"columnMetadata":{}}"#;
    let bytes = ArrowIpcEncoder::encode_iter_to_vec_capped(
        vec![b1, b2],
        &schema,
        Some(custom_toad_schema),
        MAX_INTERACTIVE_IPC_BYTES,
        MAX_INTERACTIVE_IPC_CELLS,
    )
    .expect("multi-batch IPC encode must succeed");

    assert_eq!(&bytes[0..4], &[0xFF, 0xFF, 0xFF, 0xFF]);
    assert_eq!(
        &bytes[bytes.len() - 8..],
        &[0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x00]
    );

    let reader = StreamReader::try_new(Cursor::new(&bytes), None).expect("decode multi-batch IPC");
    assert_eq!(
        reader.schema().metadata().get("toadSchema").map(String::as_str),
        Some(custom_toad_schema)
    );
    let decoded: Vec<RecordBatch> = reader.map(|r| r.expect("valid batch")).collect();
    assert_eq!(decoded.len(), 2);
    assert_eq!(decoded[0].num_rows(), 2);
    assert_eq!(decoded[1].num_rows(), 2);

    let ids0 = decoded[0]
        .column(0)
        .as_any()
        .downcast_ref::<Int64Array>()
        .expect("Int64Array");
    assert_eq!(ids0.value(0), 1);
    assert_eq!(ids0.value(1), 9_007_199_254_740_993_i64);

    let labels0 = decoded[0]
        .column(1)
        .as_any()
        .downcast_ref::<StringArray>()
        .expect("StringArray");
    assert_eq!(labels0.value(0), "alpha");
    assert!(labels0.is_null(1));

    let labels1 = decoded[1]
        .column(1)
        .as_any()
        .downcast_ref::<StringArray>()
        .expect("StringArray");
    assert_eq!(labels1.value(0), "beta\nline2");
    assert_eq!(labels1.value(1), "gamma");
}

#[test]
fn qa_arrow_encoder_max_bytes_and_max_cells_early_abort() {
    const EXPECTED_CAP_ERR: &str =
        "Result payload exceeded 64 MB / 2M cells laptop safety cap. Reduce visible columns or page size.";

    let schema = Arc::new(Schema::new(vec![
        Field::new("id", DataType::Int64, false),
        Field::new("msg", DataType::Utf8, true),
    ]));

    struct AbortGuardIter {
        schema: Arc<Schema>,
        step: usize,
        rows: usize,
        payload: String,
    }

    impl Iterator for AbortGuardIter {
        type Item = RecordBatch;
        fn next(&mut self) -> Option<Self::Item> {
            self.step += 1;
            match self.step {
                1 | 2 => Some(make_qa_batch(&self.schema, 0, self.rows, &self.payload)),
                _ => panic!("Iterator pulled batch {} after cap breach!", self.step),
            }
        }
    }

    // 1. max_bytes early abort
    let sample = make_qa_batch(&schema, 0, 16, &"A".repeat(256));
    let single_bytes = sample.get_array_memory_size();
    let bytes_cap = single_bytes + (single_bytes / 2);
    let err_bytes = ArrowIpcEncoder::encode_iter_to_vec_capped(
        AbortGuardIter {
            schema: schema.clone(),
            step: 0,
            rows: 16,
            payload: "A".repeat(256),
        },
        &schema,
        None,
        bytes_cap,
        MAX_INTERACTIVE_IPC_CELLS,
    )
    .expect_err("max_bytes breach must return Err");
    assert_eq!(err_bytes, EXPECTED_CAP_ERR);

    // 2. max_cells early abort (batch 1 = 10 cells, batch 2 = 20 cells > cap 15)
    let schema_small = Arc::new(Schema::new(vec![
        Field::new("id", DataType::Int32, false),
        Field::new("msg", DataType::Utf8, false),
    ]));
    struct CellAbortIter {
        schema: Arc<Schema>,
        step: usize,
    }
    impl Iterator for CellAbortIter {
        type Item = RecordBatch;
        fn next(&mut self) -> Option<Self::Item> {
            self.step += 1;
            match self.step {
                1 | 2 => Some(
                    RecordBatch::try_new(
                        self.schema.clone(),
                        vec![
                            Arc::new(Int32Array::from(vec![1, 2, 3, 4, 5])),
                            Arc::new(StringArray::from(vec!["a", "b", "c", "d", "e"])),
                        ],
                    )
                    .unwrap(),
                ),
                _ => panic!("Iterator pulled batch {} after max_cells breach!", self.step),
            }
        }
    }

    let err_cells = ArrowIpcEncoder::encode_iter_to_vec_capped(
        CellAbortIter {
            schema: schema_small.clone(),
            step: 0,
        },
        &schema_small,
        None,
        MAX_INTERACTIVE_IPC_BYTES,
        15,
    )
    .expect_err("max_cells breach must return Err");
    assert_eq!(err_cells, EXPECTED_CAP_ERR);
}


// ============================================================================
// SECTION 3: Phase 3 — `pulex:scan_json_schema` End-to-End QA Contracts
// ============================================================================

#[test]
fn qa_phase3_and_4_command_routing_and_dispatcher_compilation() {
    assert_eq!(route_command("pulex:scan_json_schema"), CommandAction::ScanJsonSchema);
    assert_eq!(route_command("scan_json_schema"), CommandAction::ScanJsonSchema);
    assert_eq!(route_command("scanJsonSchema"), CommandAction::ScanJsonSchema);

    assert_eq!(route_command("pulex:create_derived_view"), CommandAction::CreateDerivedView);
    assert_eq!(route_command("create_derived_view"), CommandAction::CreateDerivedView);
    assert_eq!(route_command("createDerivedView"), CommandAction::CreateDerivedView);

    assert_eq!(route_command("pulex:get_distinct_values"), CommandAction::GetDistinctValues);
    assert_eq!(route_command("get_distinct_values"), CommandAction::GetDistinctValues);
    assert_eq!(route_command("getDistinctValues"), CommandAction::GetDistinctValues);

    assert_eq!(route_command("pulex:fetch_view_page"), CommandAction::FetchViewPage);
    assert_eq!(route_command("fetch_view_page"), CommandAction::FetchViewPage);
    assert_eq!(route_command("fetchViewPage"), CommandAction::FetchViewPage);

    // Ensure dispatch_invoke closure compiles and links cleanly
    let _dispatcher = dispatch_invoke();
}

#[tokio::test]
async fn qa_scan_json_schema_preview_clamping_special_keys_struct_and_merge() {
    let qa_dir = create_qa_temp_dir("scan_json_schema");
    let state = AppState::new(qa_dir.clone(), ToadConfig::default());
    let pool = state.get_duckdb_pool().await;

    // Seed 1,200 rows:
    // - row 0: special keys (#attributes, @xmlns, quotes, dots), BIGINT Score, TIMESTAMP, long 600-char blob
    // - row 1: DOUBLE Score (promotes BIGINT -> DOUBLE)
    // - rows 2..1199: simple JSON objects
    // - also a STRUCT column `meta_struct` to verify to_json() handling
    let long_blob = "B".repeat(600);
    let r0 = json!({
        "Event": {
            "System": {
                "Provider": { "#attributes": { "Name": "PulexAuth", "@xmlns": "http://schemas.example/evtx" } },
                "TimeCreated": "2026-12-09T06:27:45.123Z"
            },
            "Metrics": {
                "Score": 10,
                "Path.With.Dot": "C:\\Windows\\System32",
                "Quote\"Key": "quoted_val"
            },
            "LongBlob": long_blob
        }
    })
    .to_string();
    let r1 = json!({
        "Event": {
            "Metrics": {
                "Score": 12.75
            }
        }
    })
    .to_string();

    pool.eval_ui_conn({
        let r0_s = r0.clone();
        let r1_s = r1.clone();
        move |conn| {
            conn.execute_batch(
                "CREATE TABLE \"qa_json_tbl\" (id BIGINT, raw_json VARCHAR, meta_struct STRUCT(host VARCHAR, port BIGINT));",
            )
            .map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("INSERT INTO \"qa_json_tbl\" VALUES (?, ?, {'host': 'web01', 'port': 8443});")
                .map_err(|e| e.to_string())?;
            stmt.execute(duckdb::params![0_i64, r0_s])
                .map_err(|e| e.to_string())?;
            stmt.execute(duckdb::params![1_i64, r1_s])
                .map_err(|e| e.to_string())?;
            conn.execute_batch(
                "INSERT INTO \"qa_json_tbl\" \
                 SELECT (i + 2)::BIGINT, '{\"Event\":{\"Metrics\":{\"Score\":1}}}', {'host': 'web02', 'port': 443} \
                 FROM range(1198) tbl(i);",
            )
            .map_err(|e| e.to_string())
        }
    })
    .await
    .expect("seed qa_json_tbl");

    // 1. Default preview (sampleLimit omitted -> 100 rows) + existingFields merge
    let default_resp = handle_scan_json_schema(
        &state,
        json!({
            "tableName": "qa_json_tbl",
            "columnName": "raw_json",
            "existingFields": [{
                "pathSegments": ["Event", "Metrics", "Path.With.Dot"],
                "dotPath": "Event.Metrics.Path.With.Dot",
                "customColName": "win_sys_path",
                "jsonPathExpr": "$.\"Event\".\"Metrics\".\"Path.With.Dot\"",
                "sampleValue": "old",
                "inferredType": "VARCHAR",
                "fillRate": 1.0,
                "enabled": false
            }]
        }),
    )
    .await
    .expect("default scan_json_schema should succeed");

    assert_eq!(default_resp["totalScanned"], 100);
    assert_eq!(default_resp["validRowCount"], 100);

    let fields = default_resp["fields"].as_array().expect("fields array");
    let mut by_path = HashMap::new();
    for f in fields {
        by_path.insert(f["dotPath"].as_str().unwrap().to_string(), f.clone());
    }

    // Special keys & JSONPath escaping
    assert_eq!(
        by_path["Event.System.Provider.#attributes.@xmlns"]["jsonPathExpr"],
        "$.\"Event\".\"System\".\"Provider\".\"#attributes\".\"@xmlns\""
    );
    assert_eq!(
        by_path["Event.Metrics.Quote\"Key"]["jsonPathExpr"],
        "$.\"Event\".\"Metrics\".\"Quote\\\"Key\""
    );
    // BIGINT -> DOUBLE promotion
    assert_eq!(by_path["Event.Metrics.Score"]["inferredType"], "DOUBLE");
    // TIMESTAMP inference
    assert_eq!(by_path["Event.System.TimeCreated"]["inferredType"], "TIMESTAMP");
    // 512-char sampleValue truncation
    let trunc_sample = by_path["Event.LongBlob"]["sampleValue"].as_str().unwrap();
    assert_eq!(trunc_sample.chars().count(), 512);
    assert!(trunc_sample.ends_with("..."));
    // existingFields merge preserves customColName & enabled=false
    assert_eq!(by_path["Event.Metrics.Path.With.Dot"]["customColName"], "win_sys_path");
    assert_eq!(by_path["Event.Metrics.Path.With.Dot"]["enabled"], false);

    // 2. sampleLimit > 1000 clamping (5000 -> clamped to 1000 on 1200-row table)
    let clamped_resp = handle_scan_json_schema(
        &state,
        json!({
            "tableName": "qa_json_tbl",
            "columnName": "raw_json",
            "sampleLimit": 5000
        }),
    )
    .await
    .expect("clamped scan_json_schema should succeed");
    assert_eq!(clamped_resp["totalScanned"], 1000);
    assert_eq!(clamped_resp["validRowCount"], 1000);

    // 3. STRUCT column serialized via to_json(...)
    let struct_resp = handle_scan_json_schema(
        &state,
        json!({
            "tableName": "qa_json_tbl",
            "columnName": "meta_struct",
            "sampleLimit": 50
        }),
    )
    .await
    .expect("STRUCT scan_json_schema should succeed");
    assert_eq!(struct_resp["totalScanned"], 50);
    let sfields = struct_resp["fields"].as_array().unwrap();
    let s_names: Vec<&str> = sfields.iter().map(|f| f["dotPath"].as_str().unwrap()).collect();
    assert_eq!(s_names, vec!["host", "port"]);
    assert_eq!(sfields[1]["inferredType"], "BIGINT");

    let _ = fs::remove_dir_all(&qa_dir);
}

// ============================================================================
// SECTION 4: Phase 3 — `pulex:create_derived_view` End-to-End QA Contracts
// ============================================================================

#[tokio::test]
async fn qa_create_derived_view_all_4_modes_chaining_pruning_collision_and_persistence() {
    let qa_dir = create_qa_temp_dir("create_derived_view");
    let state = AppState::new(qa_dir.clone(), ToadConfig::default());
    let pool = state.get_duckdb_pool().await;

    let pq_path = qa_dir.join("derived_base.parquet");
    let pq_str = pq_path.to_string_lossy().replace('\\', "/").replace('\'', "''");

    pool.eval_ui_conn({
        let pq_s = pq_str.clone();
        move |conn| {
            conn.execute_batch(&format!(
                "COPY (\
                    SELECT \
                        'hdr: 10,alpha' AS \"csv_col\", \
                        'src=10.0.0.1 status=\"ok\"' AS \"kv_col\", \
                        '{{\"Event\":{{\"ID\":4624}}}}' AS \"json_col\", \
                        'https://host1.example/a' AS \"url_col\", \
                        'stale' AS \"existing_col\" \
                    UNION ALL \
                    SELECT \
                        'hdr: 20,beta', \
                        'src_ip=10.0.0.2 status=\"fail\"', \
                        '{{\"Event\":{{\"ID\":4625}}}}', \
                        'unmatched_line', \
                        'stale2'\
                 ) TO '{}' (FORMAT PARQUET); \
                 CREATE OR REPLACE VIEW \"qa_base\" AS SELECT * FROM read_parquet('{}');",
                pq_s, pq_s
            ))
            .map_err(|e| e.to_string())
        }
    })
    .await
    .expect("seed derived_base.parquet");
    state
        .register_view_parquet_path("qa_base".to_string(), pq_path)
        .await;

    // Mode 1: Delimiter (CSV) + header split -> 100% matched -> unmatched_csv_col auto-pruned + Rec in schema
    let delim_resp = handle_create_derived_view(
        &state,
        json!({
            "baseTable": "qa_base",
            "targetColumn": "csv_col",
            "header": { "hasHeader": true, "headerSep": ": ", "headerColName": "hdr_tag" },
            "mode": {
                "kind": "delimiter",
                "formatType": "csv",
                "delimiter": ",",
                "trim": true,
                "mappings": [
                    { "sourceKeyOrIdx": "str001", "outputColName": "seq_id", "colType": "BIGINT", "enabled": true, "tokenIndex": 1 },
                    { "sourceKeyOrIdx": "str002", "outputColName": "label", "colType": "VARCHAR", "enabled": true, "tokenIndex": 2 }
                ]
            }
        }),
    )
    .await
    .expect("Delimiter mode should succeed");

    assert_eq!(delim_resp["viewName"], "qa_base_rx1");
    assert_eq!(delim_resp["hasUnmatchedCol"], false);
    assert_eq!(delim_resp["newColumns"], json!(["hdr_tag", "seq_id", "label"]));
    let delim_cols: Vec<String> = delim_resp["schema"]["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert!(delim_cols.contains(&"Rec".to_string()));
    assert!(!delim_cols.contains(&"unmatched_csv_col".to_string()));

    // Mode 1b: "raw" + header passthrough (`payload` column, showRecordCount: false omits "Rec")
    let raw_resp = handle_create_derived_view(
        &state,
        json!({
            "baseTable": "qa_base",
            "targetColumn": "csv_col",
            "showRecordCount": false,
            "header": { "hasHeader": true, "headerSep": ": ", "headerColName": "raw_hdr" },
            "mode": {
                "kind": "delimiter",
                "formatType": "raw",
                "delimiter": " ",
                "mappings": []
            }
        }),
    )
    .await
    .expect("raw + header passthrough should succeed");
    assert_eq!(raw_resp["viewName"], "qa_base_rx2");
    assert_eq!(raw_resp["newColumns"], json!(["raw_hdr", "payload"]));
    let raw_cols: Vec<&str> = raw_resp["schema"]["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert!(!raw_cols.contains(&"Rec"));
    assert!(raw_cols.contains(&"payload"));

    // Mode 2: KeyValue (chained onto _rx1 -> produces _rx1_rx2)
    let kv_resp = handle_create_derived_view(
        &state,
        json!({
            "baseTable": "qa_base_rx1",
            "targetColumn": "kv_col",
            "mode": {
                "kind": "keyValue",
                "delimiter": " ",
                "kvAssign": "=",
                "quoteOpen": "\"",
                "quoteClose": "\"",
                "mappings": [
                    { "sourceKeyOrIdx": "src", "outputColName": "client_ip", "colType": "VARCHAR", "enabled": true },
                    { "sourceKeyOrIdx": "src_ip", "outputColName": "client_ip", "colType": "VARCHAR", "enabled": true }
                ]
            }
        }),
    )
    .await
    .expect("KeyValue chained view should succeed");
    assert_eq!(kv_resp["viewName"], "qa_base_rx1_rx2");
    assert_eq!(kv_resp["hasUnmatchedCol"], false);

    // Mode 3: NestedJson chained onto _rx1_rx2 + * EXCLUDE collision on `existing_col`
    let nj_resp = handle_create_derived_view(
        &state,
        json!({
            "baseTable": "qa_base_rx1_rx2",
            "targetColumn": "json_col",
            "mode": {
                "kind": "nestedJson",
                "useArrowSyntax": false,
                "fields": [
                    { "pathSegments": ["Event", "ID"], "outputColName": "existing_col", "colType": "BIGINT", "enabled": true }
                ]
            }
        }),
    )
    .await
    .expect("NestedJson chained view should succeed");
    assert_eq!(nj_resp["viewName"], "qa_base_rx1_rx2_rx3");
    assert!(nj_resp["sqlDdl"]
        .as_str()
        .unwrap()
        .contains("* EXCLUDE (\"existing_col\")"));

    // Mode 4: RegexCapture chained onto _rx1_rx2_rx3 with unmatched row -> adds unmatched_url_col
    let rx_resp = handle_create_derived_view(
        &state,
        json!({
            "baseTable": "qa_base_rx1_rx2_rx3",
            "targetColumn": "url_col",
            "mode": {
                "kind": "regexCapture",
                "regexPattern": r"https?://([^/]+)/",
                "mappings": [
                    { "sourceKeyOrIdx": 1, "outputColName": "domain", "colType": "VARCHAR", "enabled": true }
                ]
            }
        }),
    )
    .await
    .expect("RegexCapture chained view should succeed");
    assert_eq!(rx_resp["hasUnmatchedCol"], true);
    assert!(rx_resp["newColumns"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c == "unmatched_url_col"));

    // Verify derived_views.json persistence & clean reload in a brand-new AppState
    let dv_file = qa_dir.join("derived_views.json");
    assert!(dv_file.exists(), "derived_views.json must exist on disk");
    let raw_dv: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&dv_file).unwrap()).unwrap();
    let final_vname = rx_resp["viewName"].as_str().unwrap().to_string();
    assert!(raw_dv.get(&final_vname).is_some());

    // Restart DuckDB engine & materialize full chain on a fresh AppState
    let reloaded_state = AppState::new(qa_dir.clone(), ToadConfig::default());
    reloaded_state
        .register_view_parquet_path("qa_base".to_string(), qa_dir.join("derived_base.parquet"))
        .await;
    ensure_table_or_derived_chain_exists(&reloaded_state, &final_vname)
        .await
        .expect("reloaded AppState must materialize full chained derived view");

    let reloaded_pool = reloaded_state.get_duckdb_pool().await;
    let rows: Vec<(i64, String, i64, String, Option<String>)> = reloaded_pool
        .eval_ui_conn({
            let v = final_vname.clone();
            move |conn| {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT \"seq_id\", \"client_ip\", \"existing_col\", \"domain\", \"unmatched_url_col\" FROM \"{}\" ORDER BY \"seq_id\"",
                        v
                    ))
                    .map_err(|e| e.to_string())?;
                let mut q = stmt.query([]).map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                while let Some(r) = q.next().map_err(|e| e.to_string())? {
                    out.push((
                        r.get(0).unwrap_or(0),
                        r.get(1).unwrap_or_default(),
                        r.get(2).unwrap_or(0),
                        r.get(3).unwrap_or_default(),
                        r.get(4).ok(),
                    ));
                }
                Ok(out)
            }
        })
        .await
        .expect("query reloaded chained derived view");

    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0], (10, "10.0.0.1".to_string(), 4624, "host1.example".to_string(), None));
    assert_eq!(rows[1], (20, "10.0.0.2".to_string(), 4625, "".to_string(), Some("unmatched_line".to_string())));

    let _ = fs::remove_dir_all(&qa_dir);
}

// ============================================================================
// SECTION 5: Phase 3 — `pulex:get_distinct_values` End-to-End QA Contracts
// ============================================================================

#[tokio::test]
async fn qa_get_distinct_values_lru_128_sample_limit_and_invalidate_table() {
    let qa_dir = create_qa_temp_dir("distinct_values");
    let state = AppState::new(qa_dir.clone(), ToadConfig::default());
    let pool = state.get_duckdb_pool().await;

    // 1. Seed a 30,020-row table + a 129-column table for real handler LRU testing
    pool.eval_ui_conn(|conn| {
        conn.execute_batch(
            "CREATE TABLE \"tbl_sample_30k\" (\"val\" VARCHAR); \
             INSERT INTO \"tbl_sample_30k\" \
             SELECT CASE \
                 WHEN i % 500 = 0 THEN NULL \
                 ELSE 'k_' || LPAD((i % 350)::VARCHAR, 3, '0') \
             END \
             FROM range(30000) tbl(i); \
             INSERT INTO \"tbl_sample_30k\" SELECT 'z_beyond_30000' FROM range(20);",
        )
        .map_err(|e| e.to_string())?;

        let col_defs: Vec<String> = (0..129)
            .map(|i| format!("\"c_{}\" VARCHAR", i))
            .collect();
        let col_vals: Vec<String> = (0..129)
            .map(|i| format!("'v_{}'", i))
            .collect();
        conn.execute_batch(&format!(
            "CREATE TABLE \"tbl_lru_129\" ({}); INSERT INTO \"tbl_lru_129\" VALUES ({});",
            col_defs.join(", "),
            col_vals.join(", ")
        ))
        .map_err(|e| e.to_string())
    })
    .await
    .expect("seed distinct test tables");

    // 2. Verify LIMIT 30000 sample, NULL exclusion, ASC sort, and default LIMIT 300 cap
    let d1 = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_sample_30k", "columnId": "val" }),
    )
    .await
    .expect("get_distinct_values default");
    assert!(!d1.from_cache);
    assert!(!d1.is_complete);
    assert_eq!(d1.values.len(), 300);
    assert_eq!(d1.values[0], "k_000");
    assert_eq!(d1.values[299], "k_299");
    assert!(!d1.values.iter().any(|v| v == "z_beyond_30000"));
    for w in d1.values.windows(2) {
        assert!(w[0] < w[1], "Distinct values must be strictly sorted ASC");
    }

    // Limit=500 -> returns all 350 distinct values from the 30k sample (without 'z_beyond_30000')
    let d_all = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_sample_30k", "columnId": "val", "limit": 500 }),
    )
    .await
    .expect("get_distinct_values limit=500");
    assert_eq!(d_all.values.len(), 350);
    assert!(d_all.is_complete);
    assert!(!d_all.values.contains(&"z_beyond_30000".to_string()));

    // Cached repeat hit
    let d_cached = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_sample_30k", "columnId": "val", "limit": 10 }),
    )
    .await
    .expect("cached distinct hit");
    assert!(d_cached.from_cache);
    assert_eq!(d_cached.values.len(), 10);
    assert!(!d_cached.is_complete);

    // 3. StatsCache::invalidate_table clears stale distinct & stats entries for target table only
    pool.stats_cache()
        .invalidate_table("tbl_sample_30k")
        .await;
    let d_after_inv = handle_get_distinct_values(
        &state,
        json!({ "tableName": "tbl_sample_30k", "columnId": "val" }),
    )
    .await
    .expect("after invalidate_table");
    assert_eq!(d_after_inv["fromCache"], false);

    // 4. Bounded 128-col LRU eviction through real handler calls
    pool.stats_cache().clear().await;
    for i in 0..128 {
        let r = get_distinct_values_with_state(
            &state,
            json!({ "tableName": "tbl_lru_129", "columnId": format!("c_{}", i) }),
        )
        .await
        .unwrap();
        assert!(!r.from_cache);
    }
    assert_eq!(pool.stats_cache().distinct_len().await, MAX_DISTINCT_CACHE_COLS);

    // Touch c_0 so c_1 becomes the least recently used entry
    tokio::time::sleep(Duration::from_millis(5)).await;
    let c0_hit = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_lru_129", "columnId": "c_0" }),
    )
    .await
    .unwrap();
    assert!(c0_hit.from_cache);

    // Insert 129th column c_128 -> evicts c_1 while preserving c_0
    let c128_res = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_lru_129", "columnId": "c_128" }),
    )
    .await
    .unwrap();
    assert!(!c128_res.from_cache);
    assert_eq!(pool.stats_cache().distinct_len().await, MAX_DISTINCT_CACHE_COLS);

    let c0_still_cached = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_lru_129", "columnId": "c_0" }),
    )
    .await
    .unwrap();
    assert!(c0_still_cached.from_cache, "Recently touched c_0 must stay in 128-col LRU");

    let c1_evicted = get_distinct_values_with_state(
        &state,
        json!({ "tableName": "tbl_lru_129", "columnId": "c_1" }),
    )
    .await
    .unwrap();
    assert!(!c1_evicted.from_cache, "Oldest c_1 must have been evicted by 128-col LRU");

    let _ = fs::remove_dir_all(&qa_dir);
}

// ============================================================================
// SECTION 6: Phase 4 — `pulex:fetch_view_page` End-to-End QA Contracts
// ============================================================================

fn qa_read_int_cell(col: &dyn Array, row: usize) -> i128 {
    if let Some(a) = col.as_any().downcast_ref::<Int64Array>() {
        return a.value(row) as i128;
    }
    if let Some(a) = col.as_any().downcast_ref::<Int32Array>() {
        return a.value(row) as i128;
    }
    if let Some(a) = col.as_any().downcast_ref::<Decimal128Array>() {
        return a.value(row);
    }
    panic!("Unexpected numeric Arrow array type: {:?}", col.data_type());
}
fn qa_decode_arrow_ipc(resp: tauri::ipc::Response) -> (arrow::datatypes::SchemaRef, Vec<RecordBatch>) {
    let body = resp.body().expect("Response body");
    let bytes = match body {
        InvokeResponseBody::Raw(b) => b,
        _ => panic!("Expected Raw Arrow IPC body"),
    };
    assert!(
        bytes.starts_with(&[0xFF, 0xFF, 0xFF, 0xFF]),
        "Arrow IPC stream must start with 0xFFFFFFFF marker"
    );
    let reader = StreamReader::try_new(Cursor::new(bytes), None).expect("valid Arrow IPC stream");
    let schema = reader.schema();
    let batches: Vec<RecordBatch> = reader.map(|r| r.expect("valid RecordBatch")).collect();
    (schema, batches)
}

#[tokio::test]
async fn qa_fetch_view_page_1shot_ipc_filter_before_project_pivot_autosort_and_adaptive_buffer() {
    let qa_dir = create_qa_temp_dir("fetch_view_page");
    let state = AppState::new(qa_dir.clone(), ToadConfig::default());
    let pool = state.get_duckdb_pool().await;

    pool.eval_ui_conn(|conn| {
        conn.execute_batch(
            "CREATE TABLE \"qa_events\" (id INTEGER, time_created TIMESTAMP, host VARCHAR, sev VARCHAR, bytes BIGINT, hidden_tag VARCHAR); \
             INSERT INTO \"qa_events\" VALUES \
               (1, TIMESTAMP '2026-12-09 01:00:00', 'web-01', 'ERR', 120, 'suspicious'), \
               (2, TIMESTAMP '2026-12-09 02:00:00', 'web-01', 'INFO', 40, 'benign'), \
               (3, TIMESTAMP '2026-12-09 03:00:00', 'db-01', 'ERR', 300, 'suspicious'), \
               (4, TIMESTAMP '2026-12-09 04:00:00', 'db-01', 'WARN', 80, 'suspicious');",
        )
        .map_err(|e| e.to_string())
    })
    .await
    .expect("seed qa_events");

    // 1. Flat query: Filter-Before-Project on hidden_tag='suspicious' + OmniSearch='ERR'
    //    displayColumns only projects ['id', 'host', 'bytes'] (hidden_tag & time_created hidden)
    let flat_req = FetchViewPageRequest {
        base_query: json!({ "operator": "table", "tableName": "qa_events" }),
        display_columns: vec!["id".into(), "host".into(), "bytes".into()],
        filter_exp: Some(
            serde_json::from_value(json!({
                "expType": "FilterExp",
                "op": "AND",
                "opArgs": [{
                    "expType": "BinRelExp",
                    "op": "EQ",
                    "lhs": { "expType": "ColRef", "colName": "hidden_tag" },
                    "rhs": { "expType": "ConstVal", "val": "suspicious" }
                }]
            }))
            .unwrap(),
        ),
        omni_search: Some("ERR".to_string()),
        sort_key: vec![],
        vpivots: vec![],
        pivot_leaf_column: None,
        show_root: false,
        show_record_count: true,
        open_paths: vec![],
        agg_map: HashMap::new(),
        current_page: 1,
        page_size: 1000,
        auto_sort_max_rows: None,
        known_filter_row_count: None,
    };

    let flat_resp = fetch_view_page_with_state(&state, flat_req.clone())
        .await
        .expect("flat fetch_view_page must succeed");
    let (flat_schema, flat_batches) = qa_decode_arrow_ipc(flat_resp);

    assert_eq!(
        flat_schema.metadata().get("application").map(String::as_str),
        Some("Pulex-Tauri-v2")
    );
    let toad_schema: serde_json::Value = serde_json::from_str(
        flat_schema.metadata().get("toadSchema").expect("toadSchema"),
    )
    .expect("valid toadSchema JSON");
    assert_eq!(
        toad_schema["columns"],
        json!(["id", "time_created", "host", "bytes", "Rec"])
    );

    let flat_meta: PulexViewMeta = serde_json::from_str(
        flat_schema
            .metadata()
            .get("pulexViewMeta")
            .expect("pulexViewMeta"),
    )
    .expect("valid pulexViewMeta");
    assert_eq!(flat_meta.base_row_count, 4);
    assert_eq!(flat_meta.filter_row_count, 2);
    assert_eq!(flat_meta.total_row_count, 2);
    assert_eq!(flat_meta.effective_sort_key, vec![("time_created".to_string(), false)]);
    assert!(!flat_meta.is_partial_cache);

    assert_eq!(flat_batches[0].num_rows(), 2);
    let ids = flat_batches[0]
        .column(0)
        .as_any()
        .downcast_ref::<Int32Array>()
        .unwrap();
    // Auto-sorted by time_created DESC -> id 3 (03:00) then id 1 (01:00)
    assert_eq!(ids.value(0), 3);
    assert_eq!(ids.value(1), 1);

    // 2. VPivotTree (`showRoot: true`, `openPaths: [["db-01"]]`, `aggMap: { bytes: "sum" }`)
    let mut agg_map = HashMap::new();
    agg_map.insert("bytes".to_string(), "sum".to_string());
    let pivot_req = FetchViewPageRequest {
        base_query: json!({ "operator": "table", "tableName": "qa_events" }),
        display_columns: vec!["host".into(), "sev".into(), "bytes".into()],
        filter_exp: None,
        omni_search: None,
        sort_key: vec![SortKey::Tuple("bytes".into(), false)],
        vpivots: vec!["host".into(), "sev".into()],
        pivot_leaf_column: None,
        show_root: true,
        show_record_count: true,
        open_paths: vec![vec![Some("db-01".to_string())]],
        agg_map,
        current_page: 1,
        page_size: 1000,
        auto_sort_max_rows: None,
        known_filter_row_count: None,
    };

    let pivot_resp = fetch_view_page_with_state(&state, pivot_req)
        .await
        .expect("pivot fetch_view_page must succeed");
    let (piv_schema, piv_batches) = qa_decode_arrow_ipc(pivot_resp);
    let piv_meta: PulexViewMeta = serde_json::from_str(
        piv_schema.metadata().get("pulexViewMeta").unwrap(),
    )
    .unwrap();
    // Root(1) + db-01(1) + db-01->ERR(1) + db-01->WARN(1) + web-01(1) = 5 rows
    assert_eq!(piv_meta.total_row_count, 5);
    let b = &piv_batches[0];
    let depth_col = b
        .column(piv_schema.index_of("_depth").unwrap())
        .as_any()
        .downcast_ref::<Int32Array>()
        .unwrap();
    let pivot_col = b
        .column(piv_schema.index_of("_pivot").unwrap())
        .as_any()
        .downcast_ref::<StringArray>()
        .unwrap();
    let bytes_col = b.column(piv_schema.index_of("bytes").unwrap());
    assert_eq!(depth_col.value(0), 0);
    assert_eq!(qa_read_int_cell(bytes_col.as_ref(), 0), 540); // sum(120+40+300+80)
    assert_eq!(pivot_col.value(1), "db-01");
    assert_eq!(qa_read_int_cell(bytes_col.as_ref(), 1), 380);
    assert_eq!(pivot_col.value(2), "ERR");
    assert_eq!(pivot_col.value(3), "WARN");
    assert_eq!(pivot_col.value(4), "web-01");
    assert_eq!(qa_read_int_cell(bytes_col.as_ref(), 4), 160);

    // 3. Auto-sort guard thresholds (500_000 rows, 200 cols, 10_000_000 cells)
    let base_schema = SchemaDto {
        dialect: "duckdb".to_string(),
        columns: vec!["id".into(), "time_created".into(), "msg".into()],
        column_metadata: HashMap::new(),
        column_types: HashMap::new(),
    };
    assert_eq!(
        compute_effective_sort_key(&base_schema, &[], &[], 500_000, 500_000),
        vec![("time_created".to_string(), false)]
    );
    assert!(compute_effective_sort_key(&base_schema, &[], &[], 500_001, 500_000).is_empty());

    let mut cols_25 = vec!["time_created".to_string()];
    cols_25.extend((1..25).map(|i| format!("c{}", i)));
    let schema_25 = SchemaDto {
        dialect: "duckdb".to_string(),
        columns: cols_25.clone(),
        column_metadata: HashMap::new(),
        column_types: HashMap::new(),
    };
    // 400,001 * 25 = 10,000,025 > 10,000,000 -> auto-sort disabled
    assert!(compute_effective_sort_key(&schema_25, &[], &cols_25, 400_001, 500_000).is_empty());

    let mut cols_201 = vec!["time_created".to_string()];
    cols_201.extend((1..201).map(|i| format!("c{}", i)));
    let schema_201 = SchemaDto {
        dialect: "duckdb".to_string(),
        columns: cols_201,
        column_metadata: HashMap::new(),
        column_types: HashMap::new(),
    };
    assert!(compute_effective_sort_key(&schema_201, &[], &[], 10, 500_000).is_empty());

    // 4. Adaptive buffer clamping (radius 2/1/0 & 250k cell budget)
    let w_narrow = compute_adaptive_window(20_000, 4, 1000, 10);
    assert_eq!((w_narrow.offset, w_narrow.limit, w_narrow.is_partial_cache), (1000, 5000, false));
    let w_med = compute_adaptive_window(20_000, 4, 1000, 50);
    assert_eq!((w_med.offset, w_med.limit, w_med.is_partial_cache), (2000, 3000, false));
    let w_ultra = compute_adaptive_window(20_000, 4, 1000, 2500);
    assert_eq!((w_ultra.offset, w_ultra.limit, w_ultra.is_partial_cache), (3000, 100, true));

    // 5. Supersede cancellation via fetch_view_page_with_gen
    let g_old = pool.begin_ui_query_gen();
    let _g_new = pool.begin_ui_query_gen();
    match fetch_view_page_with_gen(&state, flat_req, g_old).await {
        Err(err) => assert!(err.contains("superseded"), "Unexpected supersede err: {}", err),
        Ok(_) => panic!("superseded generation must fail fast"),
    }

    let _ = fs::remove_dir_all(&qa_dir);
}
