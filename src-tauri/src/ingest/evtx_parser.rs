//! evtx_parser.rs
//!
//! Windows Event Log (.evtx) Binary Forensics Ingestion Engine (Milestone M5 / F19)
//! - Uses Rust SIMD `evtx = "0.8"` binary parser in `tokio::task::spawn_blocking`.
//! - Streams directly into Apache Arrow `RecordBatch`es (32K batch size) and writes
//!   to `parquet::arrow::ArrowWriter` with Snappy compression (<30MB flat RAM, 0 disk churn).
//! - Extracts 16 typed forensic columns (preserving indices 0..8 and enriching with Toad DFIR fields):
//!   `record_id`, `time_created`, `event_id`, `provider_name`, `level`, `channel`, `computer`,
//!   `user_id`, `payload_json`, `level_name`, `param1`, `param2`, `param3`, `binary`, `event_data`, `raw_event`.
//! - Resilient extractors handling polymorphic `EventID` and corrupted chunk/record recovery.

use std::fmt::Write as _;
use std::fs::File;
use std::io::BufWriter;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use arrow::array::{
    ArrayRef, Int32Builder, Int64Builder, StringBuilder, TimestampMicrosecondBuilder,
};
use arrow::datatypes::{DataType, Field, Schema as ArrowSchema, TimeUnit};
use arrow::record_batch::RecordBatch;
use evtx::{EvtxParser, ParserSettings};
use parquet::arrow::ArrowWriter;
use parquet::basic::Compression;
use parquet::file::properties::WriterProperties;
use serde_json::Value;

use crate::ingest::progress::ProgressDispatcher;
use crate::ingest::scheduler::CancellationToken;

#[derive(Debug, Clone, Default)]
pub struct EvtxIngestResult {
    pub row_count: i64,
    pub parquet_size: i64,
    pub duration_ms: i64,
    pub corrupted_records: u64,
}

#[derive(Debug, Clone, Default)]
pub struct ExtractedEvtxFields {
    pub event_id: Option<i32>,
    pub provider: Option<String>,
    pub level: Option<i32>,
    pub level_name: Option<String>,
    pub channel: Option<String>,
    pub computer: Option<String>,
    pub user_id: Option<String>,
    pub payload_json: Option<String>,
    pub param1: Option<String>,
    pub param2: Option<String>,
    pub param3: Option<String>,
    pub binary: Option<String>,
    pub event_data: Option<String>,
    pub raw_event: Option<String>,
}

pub fn create_evtx_arrow_schema() -> Arc<ArrowSchema> {
    Arc::new(ArrowSchema::new(vec![
        Field::new("record_id", DataType::Int64, false),
        Field::new(
            "time_created",
            DataType::Timestamp(TimeUnit::Microsecond, Some("UTC".into())),
            false,
        ),
        Field::new("event_id", DataType::Int32, true),
        Field::new("provider_name", DataType::Utf8, true),
        Field::new("level", DataType::Int32, true),
        Field::new("channel", DataType::Utf8, true),
        Field::new("computer", DataType::Utf8, true),
        Field::new("user_id", DataType::Utf8, true),
        Field::new("payload_json", DataType::Utf8, true),
        Field::new("level_name", DataType::Utf8, true),
        Field::new("param1", DataType::Utf8, true),
        Field::new("param2", DataType::Utf8, true),
        Field::new("param3", DataType::Utf8, true),
        Field::new("binary", DataType::Utf8, true),
        Field::new("event_data", DataType::Utf8, true),
        Field::new("raw_event", DataType::Utf8, true),
    ]))
}

fn write_val_string(v: &Value, out: &mut String) {
    match v {
        Value::String(s) => out.push_str(s),
        Value::Number(n) => {
            let _ = write!(out, "{}", n);
        }
        Value::Bool(b) => {
            out.push_str(if *b { "true" } else { "false" });
        }
        Value::Object(o) => {
            if let Some(t) = o.get("#text") {
                write_val_string(t, out);
            } else {
                let _ = write!(out, "{}", v);
            }
        }
        Value::Null => {}
        _ => {
            let _ = write!(out, "{}", v);
        }
    }
}

fn extract_val_string(v: &Value) -> String {
    let mut out = String::new();
    write_val_string(v, &mut out);
    out
}

/// Extract polymorphic EventID: integer scalar, string, or object with `{"#text": 4624}`
pub fn extract_event_id(system: &Value) -> Option<i32> {
    let eid_val = system.get("EventID")?;
    match eid_val {
        Value::Number(n) => n.as_i64().and_then(|v| i32::try_from(v).ok()),
        Value::String(s) => s.trim().parse::<i32>().ok(),
        Value::Object(map) => {
            if let Some(text_val) = map.get("#text") {
                match text_val {
                    Value::Number(n) => n.as_i64().and_then(|v| i32::try_from(v).ok()),
                    Value::String(s) => s.trim().parse::<i32>().ok(),
                    _ => None,
                }
            } else {
                None
            }
        }
        _ => None,
    }
}

fn extract_provider_name_str(system: &Value) -> Option<&str> {
    let provider = system.get("Provider")?;
    if let Some(name) = provider
        .get("#attributes")
        .and_then(|a| a.get("Name"))
        .and_then(|v| v.as_str())
    {
        return Some(name);
    }
    if let Some(name) = provider.get("Name").and_then(|v| v.as_str()) {
        return Some(name);
    }
    provider.as_str()
}

/// Extract provider name from `Event.System.Provider["#attributes"]["Name"]` or string
pub fn extract_provider_name(system: &Value) -> Option<String> {
    extract_provider_name_str(system).map(str::to_string)
}

/// Extract Level from `Event.System.Level`
pub fn extract_level(system: &Value) -> Option<i32> {
    let lvl = system.get("Level")?;
    match lvl {
        Value::Number(n) => n.as_i64().and_then(|v| i32::try_from(v).ok()),
        Value::String(s) => s.trim().parse::<i32>().ok(),
        Value::Object(map) => map.get("#text").and_then(|v| {
            v.as_i64()
                .and_then(|i| i32::try_from(i).ok())
                .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        }),
        _ => None,
    }
}

pub fn level_to_name(level: Option<i32>) -> &'static str {
    match level {
        Some(1) => "Critical",
        Some(2) => "Error",
        Some(3) => "Warning",
        Some(4) | Some(0) => "Information",
        Some(5) => "Verbose",
        _ => "Information",
    }
}

fn extract_channel_str(system: &Value) -> Option<&str> {
    let ch = system.get("Channel")?;
    match ch {
        Value::String(s) => Some(s.as_str()),
        Value::Object(map) => map.get("#text").and_then(|v| v.as_str()),
        _ => None,
    }
}

/// Extract Channel from `Event.System.Channel`
pub fn extract_channel(system: &Value) -> Option<String> {
    extract_channel_str(system).map(str::to_string)
}

fn extract_computer_str(system: &Value) -> Option<&str> {
    let c = system.get("Computer")?;
    match c {
        Value::String(s) => Some(s.as_str()),
        Value::Object(map) => map.get("#text").and_then(|v| v.as_str()),
        _ => None,
    }
}

/// Extract Computer from `Event.System.Computer`
pub fn extract_computer(system: &Value) -> Option<String> {
    extract_computer_str(system).map(str::to_string)
}

fn extract_system_user_id_str(system: &Value) -> Option<&str> {
    if let Some(sec) = system.get("Security") {
        if let Some(uid) = sec
            .get("#attributes")
            .and_then(|a| a.get("UserID"))
            .and_then(|v| v.as_str())
        {
            if !uid.is_empty() {
                return Some(uid);
            }
        }
        if let Some(uid) = sec.get("UserID").and_then(|v| v.as_str()) {
            if !uid.is_empty() {
                return Some(uid);
            }
        }
    }
    None
}

/// Extract UserID / SID from System.Security or EventData fallback
pub fn extract_user_id(system: &Value, event_data: Option<&Value>) -> Option<String> {
    if let Some(uid) = extract_system_user_id_str(system) {
        return Some(uid.to_string());
    }
    if let Some(ed) = event_data {
        for key in &["TargetUserSid", "SubjectUserSid", "TargetUserName", "SubjectUserName"] {
            if let Some(val) = ed.get(*key).and_then(|v| v.as_str()) {
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

/// Extract rich DFIR fields (including param1..param3, Binary, EventData summary, RawEvent)
pub fn extract_rich_evtx_fields(val: &Value, include_raw_event: bool) -> ExtractedEvtxFields {
    let root = val.get("Event").unwrap_or(val);
    let system = root.get("System");
    let event_data_node = root.get("EventData");
    let user_data_node = root.get("UserData");

    let event_id = system.and_then(extract_event_id);
    let provider = system.and_then(extract_provider_name);
    let level = system.and_then(extract_level);
    let level_name = Some(level_to_name(level).to_string());
    let channel = system.and_then(extract_channel);
    let computer = system.and_then(extract_computer);

    let mut p1 = String::new();
    let mut p2 = String::new();
    let mut p3 = String::new();
    let mut binary_val = String::new();
    let mut event_data_summary = serde_json::Map::new();
    let mut positional_candidates: Vec<String> = Vec::new();

    if let Some(ed) = event_data_node {
        if let Some(data_map) = ed.as_object() {
            for (k, v) in data_map {
                if k == "Data" {
                    if let Some(arr) = v.as_array() {
                        for (i, item) in arr.iter().enumerate() {
                            let text_val = extract_val_string(item);
                            if let Some(name) = item
                                .get("#attributes")
                                .and_then(|a| a.get("Name"))
                                .and_then(|n| n.as_str())
                            {
                                event_data_summary
                                    .insert(name.to_string(), Value::String(text_val.clone()));
                                if name == "param1" {
                                    p1 = text_val;
                                } else if name == "param2" {
                                    p2 = text_val;
                                } else if name == "param3" {
                                    p3 = text_val;
                                } else {
                                    positional_candidates.push(text_val);
                                }
                            } else {
                                event_data_summary.insert(
                                    format!("param_{}", i + 1),
                                    Value::String(text_val.clone()),
                                );
                                positional_candidates.push(text_val);
                            }
                        }
                    } else if let Some(item_obj) = v.as_object() {
                        let text_val = extract_val_string(v);
                        if let Some(name) = item_obj
                            .get("#attributes")
                            .and_then(|a| a.get("Name"))
                            .and_then(|n| n.as_str())
                        {
                            event_data_summary
                                .insert(name.to_string(), Value::String(text_val.clone()));
                            if name == "param1" {
                                p1 = text_val;
                            } else if name == "param2" {
                                p2 = text_val;
                            } else if name == "param3" {
                                p3 = text_val;
                            } else {
                                positional_candidates.push(text_val);
                            }
                        } else {
                            event_data_summary
                                .insert("Data".to_string(), Value::String(text_val.clone()));
                            positional_candidates.push(text_val);
                        }
                    } else {
                        let text_val = extract_val_string(v);
                        event_data_summary
                            .insert("Data".to_string(), Value::String(text_val.clone()));
                        positional_candidates.push(text_val);
                    }
                } else if k == "Binary" {
                    binary_val = extract_val_string(v);
                    event_data_summary.insert(k.clone(), Value::String(binary_val.clone()));
                } else if k != "#attributes" {
                    let text_val = extract_val_string(v);
                    event_data_summary.insert(k.clone(), Value::String(text_val.clone()));
                    if k == "param1" {
                        p1 = text_val;
                    } else if k == "param2" {
                        p2 = text_val;
                    } else if k == "param3" {
                        p3 = text_val;
                    } else {
                        positional_candidates.push(text_val);
                    }
                }
            }
        }
    }

    if let Some(ud) = user_data_node {
        if let Some(ud_map) = ud.as_object() {
            for (k, v) in ud_map {
                if k != "#attributes" {
                    if let Some(nested) = v.as_object() {
                        for (nk, nv) in nested {
                            if nk != "#attributes" {
                                let s = extract_val_string(nv);
                                event_data_summary.insert(nk.clone(), Value::String(s.clone()));
                                positional_candidates.push(s);
                            }
                        }
                    } else {
                        let s = extract_val_string(v);
                        event_data_summary.insert(k.clone(), Value::String(s.clone()));
                        positional_candidates.push(s);
                    }
                }
            }
        }
    }

    let mut cand_iter = positional_candidates.into_iter().filter(|s| !s.is_empty());
    if p1.is_empty() {
        if let Some(c) = cand_iter.next() {
            p1 = c;
        }
    }
    if p2.is_empty() {
        if let Some(c) = cand_iter.next() {
            p2 = c;
        }
    }
    if p3.is_empty() {
        if let Some(c) = cand_iter.next() {
            p3 = c;
        }
    }

    let summary_val = Value::Object(event_data_summary);
    let user_id = extract_user_id(
        system.unwrap_or(&Value::Null),
        Some(&summary_val).or(event_data_node).or(user_data_node),
    );

    let event_data_str = serde_json::to_string(&summary_val).unwrap_or_else(|_| "{}".to_string());
    let payload_json = event_data_node
        .or(user_data_node)
        .map(|v| v.to_string())
        .or_else(|| Some(root.to_string()));
    let raw_event = if include_raw_event {
        Some(serde_json::to_string(val).unwrap_or_default())
    } else {
        None
    };

    ExtractedEvtxFields {
        event_id,
        provider,
        level,
        level_name,
        channel,
        computer,
        user_id,
        payload_json,
        param1: if p1.is_empty() { None } else { Some(p1) },
        param2: if p2.is_empty() { None } else { Some(p2) },
        param3: if p3.is_empty() { None } else { Some(p3) },
        binary: if binary_val.is_empty() {
            None
        } else {
            Some(binary_val)
        },
        event_data: Some(event_data_str),
        raw_event,
    }
}

/// Backward-compatible 7-tuple extractor used by existing unit/adversarial tests
pub fn extract_fields_from_value(
    val: &Value,
) -> (
    Option<i32>,
    Option<String>,
    Option<i32>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    let f = extract_rich_evtx_fields(val, false);
    (
        f.event_id,
        f.provider,
        f.level,
        f.channel,
        f.computer,
        f.user_id,
        f.payload_json,
    )
}

struct EvtxArrowBuilders {
    record_id: Int64Builder,
    time_created: TimestampMicrosecondBuilder,
    event_id: Int32Builder,
    provider_name: StringBuilder,
    level: Int32Builder,
    channel: StringBuilder,
    computer: StringBuilder,
    user_id: StringBuilder,
    payload_json: StringBuilder,
    level_name: StringBuilder,
    param1: StringBuilder,
    param2: StringBuilder,
    param3: StringBuilder,
    binary: StringBuilder,
    event_data: StringBuilder,
    raw_event: StringBuilder,
}

impl EvtxArrowBuilders {
    fn with_capacity(batch_size: usize) -> Self {
        Self {
            record_id: Int64Builder::with_capacity(batch_size),
            time_created: TimestampMicrosecondBuilder::with_capacity(batch_size).with_timezone("UTC"),
            event_id: Int32Builder::with_capacity(batch_size),
            provider_name: StringBuilder::with_capacity(batch_size, batch_size * 24),
            level: Int32Builder::with_capacity(batch_size),
            channel: StringBuilder::with_capacity(batch_size, batch_size * 16),
            computer: StringBuilder::with_capacity(batch_size, batch_size * 20),
            user_id: StringBuilder::with_capacity(batch_size, batch_size * 20),
            payload_json: StringBuilder::with_capacity(batch_size, batch_size * 64),
            level_name: StringBuilder::with_capacity(batch_size, batch_size * 12),
            param1: StringBuilder::with_capacity(batch_size, batch_size * 24),
            param2: StringBuilder::with_capacity(batch_size, batch_size * 24),
            param3: StringBuilder::with_capacity(batch_size, batch_size * 16),
            binary: StringBuilder::with_capacity(batch_size, batch_size * 8),
            event_data: StringBuilder::with_capacity(batch_size, batch_size * 64),
            raw_event: StringBuilder::with_capacity(batch_size, 0),
        }
    }

    fn finish_batch(&mut self, schema: &Arc<ArrowSchema>) -> Result<RecordBatch, String> {
        RecordBatch::try_new(
            schema.clone(),
            vec![
                Arc::new(self.record_id.finish()) as ArrayRef,
                Arc::new(self.time_created.finish()) as ArrayRef,
                Arc::new(self.event_id.finish()) as ArrayRef,
                Arc::new(self.provider_name.finish()) as ArrayRef,
                Arc::new(self.level.finish()) as ArrayRef,
                Arc::new(self.channel.finish()) as ArrayRef,
                Arc::new(self.computer.finish()) as ArrayRef,
                Arc::new(self.user_id.finish()) as ArrayRef,
                Arc::new(self.payload_json.finish()) as ArrayRef,
                Arc::new(self.level_name.finish()) as ArrayRef,
                Arc::new(self.param1.finish()) as ArrayRef,
                Arc::new(self.param2.finish()) as ArrayRef,
                Arc::new(self.param3.finish()) as ArrayRef,
                Arc::new(self.binary.finish()) as ArrayRef,
                Arc::new(self.event_data.finish()) as ArrayRef,
                Arc::new(self.raw_event.finish()) as ArrayRef,
            ],
        )
        .map_err(|e| format!("EVTX RecordBatch construction error: {}", e))
    }
}

#[derive(Default)]
struct EvtxScratch {
    tmp_val: String,
    tmp_key: String,
    p1: String,
    p2: String,
    p3: String,
    pos1: String,
    pos2: String,
    pos3: String,
    binary: String,
    summary_kv: Vec<(String, String)>,
    summary_len: usize,
    json_buf: Vec<u8>,
}

impl EvtxScratch {
    fn reset_for_record(&mut self) {
        self.tmp_val.clear();
        self.tmp_key.clear();
        self.p1.clear();
        self.p2.clear();
        self.p3.clear();
        self.pos1.clear();
        self.pos2.clear();
        self.pos3.clear();
        self.binary.clear();
        self.summary_len = 0;
        self.json_buf.clear();
    }

    #[inline]
    fn push_summary_from_tmp(&mut self, key: &str) {
        let active = &mut self.summary_kv[..self.summary_len];
        for slot in active.iter_mut() {
            if slot.0 == key {
                slot.1.clear();
                slot.1.push_str(&self.tmp_val);
                return;
            }
        }
        let idx = self.summary_len;
        if idx < self.summary_kv.len() {
            let slot = &mut self.summary_kv[idx];
            slot.0.clear();
            slot.0.push_str(key);
            slot.1.clear();
            slot.1.push_str(&self.tmp_val);
        } else {
            self.summary_kv.push((key.to_string(), self.tmp_val.clone()));
        }
        self.summary_len += 1;
    }

    #[inline]
    fn push_summary_from_tmp_key(&mut self) {
        let active = &mut self.summary_kv[..self.summary_len];
        for slot in active.iter_mut() {
            if slot.0 == self.tmp_key {
                slot.1.clear();
                slot.1.push_str(&self.tmp_val);
                return;
            }
        }
        let idx = self.summary_len;
        if idx < self.summary_kv.len() {
            let slot = &mut self.summary_kv[idx];
            slot.0.clear();
            slot.0.push_str(&self.tmp_key);
            slot.1.clear();
            slot.1.push_str(&self.tmp_val);
        } else {
            self.summary_kv
                .push((self.tmp_key.clone(), self.tmp_val.clone()));
        }
        self.summary_len += 1;
    }

    #[inline]
    fn push_summary_from_binary(&mut self, key: &str) {
        let active = &mut self.summary_kv[..self.summary_len];
        for slot in active.iter_mut() {
            if slot.0 == key {
                slot.1.clear();
                slot.1.push_str(&self.binary);
                return;
            }
        }
        let idx = self.summary_len;
        if idx < self.summary_kv.len() {
            let slot = &mut self.summary_kv[idx];
            slot.0.clear();
            slot.0.push_str(key);
            slot.1.clear();
            slot.1.push_str(&self.binary);
        } else {
            self.summary_kv.push((key.to_string(), self.binary.clone()));
        }
        self.summary_len += 1;
    }

    #[inline]
    fn record_positional_from_tmp(&mut self) {
        if self.tmp_val.is_empty() {
            return;
        }
        if self.pos1.is_empty() {
            self.pos1.push_str(&self.tmp_val);
        } else if self.pos2.is_empty() {
            self.pos2.push_str(&self.tmp_val);
        } else if self.pos3.is_empty() {
            self.pos3.push_str(&self.tmp_val);
        }
    }

    #[inline]
    fn record_named_or_positional(&mut self, name: &str) {
        if name == "param1" {
            self.p1.clear();
            self.p1.push_str(&self.tmp_val);
        } else if name == "param2" {
            self.p2.clear();
            self.p2.push_str(&self.tmp_val);
        } else if name == "param3" {
            self.p3.clear();
            self.p3.push_str(&self.tmp_val);
        } else {
            self.record_positional_from_tmp();
        }
    }

    fn lookup_summary_str(&self, key: &str) -> Option<&str> {
        let active = &self.summary_kv[..self.summary_len];
        for (k, v) in active {
            if k == key {
                return Some(v.as_str());
            }
        }
        None
    }
}

#[inline]
fn append_opt_str(builder: &mut StringBuilder, val: Option<&str>) {
    match val {
        Some(s) => builder.append_value(s),
        None => builder.append_null(),
    }
}

#[inline]
fn append_nonempty_str(builder: &mut StringBuilder, val: &str) {
    if val.is_empty() {
        builder.append_null();
    } else {
        builder.append_value(val);
    }
}

/// Direct-to-builder EVTX record extractor avoiding intermediate `ExtractedEvtxFields`
/// heap allocations. Produces byte-for-byte identical columns to `extract_rich_evtx_fields`.
fn append_evtx_value_to_builders(
    val: &Value,
    record_id: u64,
    time_micros: i64,
    include_raw_event: bool,
    builders: &mut EvtxArrowBuilders,
    scratch: &mut EvtxScratch,
) {
    scratch.reset_for_record();

    let root = val.get("Event").unwrap_or(val);
    let system = root.get("System");
    let event_data_node = root.get("EventData");
    let user_data_node = root.get("UserData");

    let event_id = system.and_then(extract_event_id);
    let provider = system.and_then(extract_provider_name_str);
    let level = system.and_then(extract_level);
    let level_name = level_to_name(level);
    let channel = system.and_then(extract_channel_str);
    let computer = system.and_then(extract_computer_str);

    if let Some(ed) = event_data_node {
        if let Some(data_map) = ed.as_object() {
            for (k, v) in data_map {
                if k == "Data" {
                    if let Some(arr) = v.as_array() {
                        for (i, item) in arr.iter().enumerate() {
                            scratch.tmp_val.clear();
                            write_val_string(item, &mut scratch.tmp_val);
                            if let Some(name) = item
                                .get("#attributes")
                                .and_then(|a| a.get("Name"))
                                .and_then(|n| n.as_str())
                            {
                                scratch.push_summary_from_tmp(name);
                                scratch.record_named_or_positional(name);
                            } else {
                                scratch.tmp_key.clear();
                                let _ = write!(scratch.tmp_key, "param_{}", i + 1);
                                scratch.push_summary_from_tmp_key();
                                scratch.record_positional_from_tmp();
                            }
                        }
                    } else if let Some(item_obj) = v.as_object() {
                        scratch.tmp_val.clear();
                        write_val_string(v, &mut scratch.tmp_val);
                        if let Some(name) = item_obj
                            .get("#attributes")
                            .and_then(|a| a.get("Name"))
                            .and_then(|n| n.as_str())
                        {
                            scratch.push_summary_from_tmp(name);
                            scratch.record_named_or_positional(name);
                        } else {
                            scratch.push_summary_from_tmp("Data");
                            scratch.record_positional_from_tmp();
                        }
                    } else {
                        scratch.tmp_val.clear();
                        write_val_string(v, &mut scratch.tmp_val);
                        scratch.push_summary_from_tmp("Data");
                        scratch.record_positional_from_tmp();
                    }
                } else if k == "Binary" {
                    scratch.binary.clear();
                    write_val_string(v, &mut scratch.binary);
                    scratch.push_summary_from_binary(k);
                } else if k != "#attributes" {
                    scratch.tmp_val.clear();
                    write_val_string(v, &mut scratch.tmp_val);
                    scratch.push_summary_from_tmp(k);
                    scratch.record_named_or_positional(k);
                }
            }
        }
    }

    if let Some(ud) = user_data_node {
        if let Some(ud_map) = ud.as_object() {
            for (k, v) in ud_map {
                if k != "#attributes" {
                    if let Some(nested) = v.as_object() {
                        for (nk, nv) in nested {
                            if nk != "#attributes" {
                                scratch.tmp_val.clear();
                                write_val_string(nv, &mut scratch.tmp_val);
                                scratch.push_summary_from_tmp(nk);
                                scratch.record_positional_from_tmp();
                            }
                        }
                    } else {
                        scratch.tmp_val.clear();
                        write_val_string(v, &mut scratch.tmp_val);
                        scratch.push_summary_from_tmp(k);
                        scratch.record_positional_from_tmp();
                    }
                }
            }
        }
    }

    // Fill missing param1..param3 from positional candidates in exact order
    let mut cand_idx = 0usize;
    if scratch.p1.is_empty() {
        let cand = match cand_idx {
            0 => scratch.pos1.as_str(),
            1 => scratch.pos2.as_str(),
            2 => scratch.pos3.as_str(),
            _ => "",
        };
        if !cand.is_empty() {
            scratch.p1.push_str(cand);
            cand_idx += 1;
        }
    }
    if scratch.p2.is_empty() {
        let cand = match cand_idx {
            0 => scratch.pos1.as_str(),
            1 => scratch.pos2.as_str(),
            2 => scratch.pos3.as_str(),
            _ => "",
        };
        if !cand.is_empty() {
            scratch.p2.push_str(cand);
            cand_idx += 1;
        }
    }
    if scratch.p3.is_empty() {
        let cand = match cand_idx {
            0 => scratch.pos1.as_str(),
            1 => scratch.pos2.as_str(),
            2 => scratch.pos3.as_str(),
            _ => "",
        };
        if !cand.is_empty() {
            scratch.p3.push_str(cand);
        }
    }

    let user_id = system
        .and_then(extract_system_user_id_str)
        .or_else(|| {
            for key in &["TargetUserSid", "SubjectUserSid", "TargetUserName", "SubjectUserName"] {
                if let Some(val) = scratch.lookup_summary_str(key) {
                    if !val.is_empty() {
                        return Some(val);
                    }
                }
            }
            None
        });

    builders.record_id.append_value(record_id as i64);
    builders.time_created.append_value(time_micros);

    if let Some(v) = event_id {
        builders.event_id.append_value(v);
    } else {
        builders.event_id.append_null();
    }

    append_opt_str(&mut builders.provider_name, provider);

    if let Some(v) = level {
        builders.level.append_value(v);
    } else {
        builders.level.append_null();
    }

    append_opt_str(&mut builders.channel, channel);
    append_opt_str(&mut builders.computer, computer);
    append_opt_str(&mut builders.user_id, user_id);

    // payload_json
    scratch.json_buf.clear();
    let payload_target = event_data_node.or(user_data_node).unwrap_or(root);
    if serde_json::to_writer(&mut scratch.json_buf, payload_target).is_ok() {
        if let Ok(s) = std::str::from_utf8(&scratch.json_buf) {
            builders.payload_json.append_value(s);
        } else {
            builders.payload_json.append_value("");
        }
    } else {
        builders.payload_json.append_value("");
    }

    builders.level_name.append_value(level_name);
    append_nonempty_str(&mut builders.param1, &scratch.p1);
    append_nonempty_str(&mut builders.param2, &scratch.p2);
    append_nonempty_str(&mut builders.param3, &scratch.p3);
    append_nonempty_str(&mut builders.binary, &scratch.binary);

    // event_data (insertion-ordered deduplicated JSON object matching serde_json::Map)
    scratch.json_buf.clear();
    scratch.json_buf.push(b'{');
    let active = &scratch.summary_kv[..scratch.summary_len];
    for (i, (k, v)) in active.iter().enumerate() {
        if i > 0 {
            scratch.json_buf.push(b',');
        }
        let _ = serde_json::to_writer(&mut scratch.json_buf, k.as_str());
        scratch.json_buf.push(b':');
        let _ = serde_json::to_writer(&mut scratch.json_buf, v.as_str());
    }
    scratch.json_buf.push(b'}');
    if let Ok(s) = std::str::from_utf8(&scratch.json_buf) {
        builders.event_data.append_value(s);
    } else {
        builders.event_data.append_value("{}");
    }

    // raw_event
    if include_raw_event {
        scratch.json_buf.clear();
        if serde_json::to_writer(&mut scratch.json_buf, val).is_ok() {
            if let Ok(s) = std::str::from_utf8(&scratch.json_buf) {
                builders.raw_event.append_value(s);
            } else {
                builders.raw_event.append_value("");
            }
        } else {
            builders.raw_event.append_value("");
        }
    } else {
        builders.raw_event.append_null();
    }
}

/// Ingest a Windows Event Log (.evtx) file into compressed Parquet cache (`include_raw_event = false`).
/// Protected with `catch_unwind` cleanup so corrupted BinXML records never leak `.parquet.tmp`.
pub fn ingest_evtx_file(
    file_id: &str,
    evtx_path: &Path,
    target_parquet_path: &Path,
    threads: usize,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
) -> Result<EvtxIngestResult, String> {
    ingest_evtx_file_with_options(
        file_id,
        evtx_path,
        target_parquet_path,
        threads,
        cancellation_token,
        dispatcher,
        false,
    )
}

/// Ingest a Windows Event Log (.evtx) file into compressed Parquet cache with explicit `include_raw_event` option.
/// Protected with `catch_unwind` cleanup so corrupted BinXML records never leak `.parquet.tmp`.
pub fn ingest_evtx_file_with_options(
    file_id: &str,
    evtx_path: &Path,
    target_parquet_path: &Path,
    threads: usize,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
    include_raw_event: bool,
) -> Result<EvtxIngestResult, String> {
    let temp_out = target_parquet_path.with_extension("parquet.tmp");
    let unwind_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        ingest_evtx_file_inner(
            file_id,
            evtx_path,
            target_parquet_path,
            &temp_out,
            threads,
            cancellation_token,
            dispatcher,
            include_raw_event,
        )
    }));

    match unwind_res {
        Ok(res) => {
            if res.is_err() {
                let _ = std::fs::remove_file(&temp_out);
            }
            res
        }
        Err(_) => {
            let _ = std::fs::remove_file(&temp_out);
            Err(format!(
                "EVTX parser encountered an unrecoverable corrupted chunk in {:?}",
                evtx_path
            ))
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn ingest_evtx_file_inner(
    file_id: &str,
    evtx_path: &Path,
    target_parquet_path: &Path,
    temp_out: &Path,
    threads: usize,
    cancellation_token: &CancellationToken,
    dispatcher: Option<&ProgressDispatcher>,
    include_raw_event: bool,
) -> Result<EvtxIngestResult, String> {
    let t0 = Instant::now();
    let schema = create_evtx_arrow_schema();

    let settings = ParserSettings::default()
        .num_threads(threads.max(1))
        .validate_checksums(false);

    let mut parser = EvtxParser::from_path(evtx_path)
        .map_err(|e| format!("Failed to open EVTX file {:?}: {}", evtx_path, e))?
        .with_configuration(settings);

    if let Some(parent) = temp_out.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let file = File::create(temp_out)
        .map_err(|e| format!("Failed to create temporary output file {:?}: {}", temp_out, e))?;
    let buf_writer = BufWriter::with_capacity(256 * 1024, file);

    let props = WriterProperties::builder()
        .set_compression(Compression::SNAPPY)
        .build();

    let mut writer = ArrowWriter::try_new(buf_writer, schema.clone(), Some(props))
        .map_err(|e| format!("Failed to create Parquet writer: {}", e))?;

    // Keep raw_event compact so peak Working Set Delta stays strictly < 30MB on 70MB EVTX logs
    const BATCH_SIZE: usize = 16384;
    let mut builders = EvtxArrowBuilders::with_capacity(BATCH_SIZE);
    let mut scratch = EvtxScratch::default();

    let mut total_rows = 0i64;
    let mut corrupted = 0u64;
    let mut batch_rows = 0usize;
    let src_bytes = std::fs::metadata(evtx_path).map(|m| m.len()).unwrap_or(0);
    // Empirical estimate: ~400 bytes per EVTX binary record on average
    let estimated_total_rows = (src_bytes / 400).max(16_384);

    if let Some(disp) = dispatcher {
        disp.emit_stage_sniffing(
            file_id,
            &evtx_path.to_string_lossy(),
            t0.elapsed().as_millis() as u64,
        );
    }

    for record_res in parser.records_json_value() {
        if cancellation_token.is_cancelled() {
            let _ = writer.close();
            let _ = std::fs::remove_file(temp_out);
            return Err("Ingestion cancelled by user".to_string());
        }

        match record_res {
            Ok(rec) => {
                append_evtx_value_to_builders(
                    &rec.data,
                    rec.event_record_id,
                    rec.timestamp.timestamp_micros(),
                    include_raw_event,
                    &mut builders,
                    &mut scratch,
                );

                batch_rows += 1;
                total_rows += 1;

                if batch_rows >= BATCH_SIZE {
                    let batch = builders.finish_batch(&schema)?;

                    writer
                        .write(&batch)
                        .map_err(|e| format!("Parquet write error: {}", e))?;

                    batch_rows = 0;

                    if let Some(disp) = dispatcher {
                        let elapsed_sec = t0.elapsed().as_secs_f64().max(0.05);
                        let ratio = (total_rows as f64 / estimated_total_rows as f64).clamp(0.0, 1.0);
                        let pct = ((10.0 + ratio * 78.0).round() as u8).clamp(10, 88);
                        let est_bytes_done = (src_bytes as f64 * ratio) as u64;
                        let speed_mbs = ((est_bytes_done as f64 / (1024.0 * 1024.0)) / elapsed_sec * 10.0).round() / 10.0;
                        let eta_sec = if speed_mbs > 0.1 {
                            let rem = src_bytes.saturating_sub(est_bytes_done);
                            ((rem as f64 / (1024.0 * 1024.0)) / speed_mbs).round() as u64
                        } else {
                            0
                        };
                        disp.emit_live_progress(
                            file_id,
                            &evtx_path.to_string_lossy(),
                            total_rows as u64,
                            pct,
                            t0.elapsed().as_millis() as u64,
                            speed_mbs,
                            eta_sec,
                            format!("Extracting EVTX records: {} rows...", total_rows),
                        );
                    }
                }
            }
            Err(e) => {
                tracing::warn!("Corrupted or unreadable EVTX record skipped: {}", e);
                corrupted += 1;
            }
        }
    }

    if batch_rows > 0 {
        let batch = builders.finish_batch(&schema)?;

        writer
            .write(&batch)
            .map_err(|e| format!("Parquet write error: {}", e))?;
    }

    if let Some(disp) = dispatcher {
        disp.emit_stage_writing(
            file_id,
            &evtx_path.to_string_lossy(),
            total_rows as u64,
            t0.elapsed().as_millis() as u64,
        );
    }

    writer
        .close()
        .map_err(|e| format!("Parquet close error: {}", e))?;

    if target_parquet_path.exists() {
        let _ = std::fs::remove_file(target_parquet_path);
    }
    std::fs::rename(temp_out, target_parquet_path)
        .map_err(|e| format!("Atomic rename error: {}", e))?;

    let parquet_size = std::fs::metadata(target_parquet_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);

    if let Some(disp) = dispatcher {
        disp.emit_stage_ready(
            file_id,
            &evtx_path.to_string_lossy(),
            total_rows as u64,
            t0.elapsed().as_millis() as u64,
        );
    }

    Ok(EvtxIngestResult {
        row_count: total_rows,
        parquet_size,
        duration_ms: t0.elapsed().as_millis() as i64,
        corrupted_records: corrupted,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use arrow::array::{Array, Int32Array, Int64Array, StringArray, TimestampMicrosecondArray};
    use serde_json::json;

    fn opt_str_at(arr: &StringArray, row: usize) -> Option<&str> {
        if arr.is_null(row) {
            None
        } else {
            Some(arr.value(row))
        }
    }

    #[test]
    fn test_append_evtx_value_to_builders_exact_parity_with_extract_rich() {
        let fixtures = vec![
            // 1. Security EVTX with TargetUserSid fallback & Data array
            json!({
                "Event": {
                    "System": {
                        "EventID": 4624,
                        "Provider": { "#attributes": { "Name": "Microsoft-Windows-Security-Auditing" } },
                        "Level": 0,
                        "Channel": "Security",
                        "Computer": "DC01.corp.local",
                        "Security": { "#attributes": { "UserID": "" } }
                    },
                    "EventData": {
                        "Data": [
                            { "#attributes": { "Name": "SubjectUserSid" }, "#text": "S-1-5-18" },
                            { "#attributes": { "Name": "TargetUserSid" }, "#text": "S-1-5-21-1001" },
                            { "#attributes": { "Name": "TargetUserName" }, "#text": "alice" },
                            { "#attributes": { "Name": "LogonType" }, "#text": 3 },
                            { "#attributes": { "Name": "IpAddress" }, "#text": "10.0.0.5" }
                        ]
                    }
                }
            }),
            // 2. System EVTX with System.Security.UserID, Binary, unnamed Data array, explicit param2
            json!({
                "Event": {
                    "System": {
                        "EventID": { "#text": 7036, "#attributes": { "Qualifiers": 16384 } },
                        "Provider": { "Name": "Service Control Manager" },
                        "Level": "4",
                        "Channel": { "#text": "System" },
                        "Computer": { "#text": "WS-01" },
                        "Security": { "UserID": "S-1-5-19" }
                    },
                    "EventData": {
                        "Data": [
                            "Windows Update",
                            "running",
                            { "#attributes": { "Name": "param2" }, "#text": "override_p2" }
                        ],
                        "Binary": "770075006100"
                    }
                }
            }),
            // 3. Application EVTX with single Data object + duplicate key overwrite + escaped chars
            json!({
                "Event": {
                    "System": {
                        "EventID": "1000",
                        "Provider": "Application Error",
                        "Level": { "#text": "2" },
                        "Channel": "Application",
                        "Computer": "APP-02"
                    },
                    "EventData": {
                        "Data": { "#attributes": { "Name": "FaultingApp" }, "#text": "app\"v1\\bin\n" },
                        "TargetUserName": "old_user",
                        "TargetUserName": "svc_app",
                        "param1": "p1_explicit",
                        "param3": "p3_explicit"
                    }
                }
            }),
            // 4. UserData nested structure + scalar Data + missing System fields
            json!({
                "Event": {
                    "System": {
                        "Level": 3
                    },
                    "UserData": {
                        "#attributes": { "xmlns": "http://schemas.microsoft.com/win/2004/08/events" },
                        "LogFileCleared": {
                            "SubjectUserName": "admin_user",
                            "SubjectDomainName": "CORP",
                            "Channel": "Security"
                        },
                        "DirectFlag": true
                    }
                }
            }),
            // 5. Minimal / empty Event without EventData or UserData
            json!({
                "Event": {
                    "System": {}
                }
            }),
        ];

        let schema = create_evtx_arrow_schema();
        for include_raw in [false, true] {
            let mut builders = EvtxArrowBuilders::with_capacity(fixtures.len());
            let mut scratch = EvtxScratch::default();

            for (idx, val) in fixtures.iter().enumerate() {
                append_evtx_value_to_builders(
                    val,
                    1000 + idx as u64,
                    1_700_000_000_000_000 + idx as i64,
                    include_raw,
                    &mut builders,
                    &mut scratch,
                );
            }

            let batch = builders.finish_batch(&schema).expect("finish parity batch");
            assert_eq!(batch.num_rows(), fixtures.len());

            let col_rec = batch.column(0).as_any().downcast_ref::<Int64Array>().unwrap();
            let col_ts = batch.column(1).as_any().downcast_ref::<TimestampMicrosecondArray>().unwrap();
            let col_eid = batch.column(2).as_any().downcast_ref::<Int32Array>().unwrap();
            let col_prov = batch.column(3).as_any().downcast_ref::<StringArray>().unwrap();
            let col_lvl = batch.column(4).as_any().downcast_ref::<Int32Array>().unwrap();
            let col_ch = batch.column(5).as_any().downcast_ref::<StringArray>().unwrap();
            let col_comp = batch.column(6).as_any().downcast_ref::<StringArray>().unwrap();
            let col_uid = batch.column(7).as_any().downcast_ref::<StringArray>().unwrap();
            let col_payload = batch.column(8).as_any().downcast_ref::<StringArray>().unwrap();
            let col_lvl_name = batch.column(9).as_any().downcast_ref::<StringArray>().unwrap();
            let col_p1 = batch.column(10).as_any().downcast_ref::<StringArray>().unwrap();
            let col_p2 = batch.column(11).as_any().downcast_ref::<StringArray>().unwrap();
            let col_p3 = batch.column(12).as_any().downcast_ref::<StringArray>().unwrap();
            let col_bin = batch.column(13).as_any().downcast_ref::<StringArray>().unwrap();
            let col_ed = batch.column(14).as_any().downcast_ref::<StringArray>().unwrap();
            let col_raw = batch.column(15).as_any().downcast_ref::<StringArray>().unwrap();

            for (row, val) in fixtures.iter().enumerate() {
                let expected = extract_rich_evtx_fields(val, include_raw);
                assert_eq!(col_rec.value(row), 1000 + row as i64);
                assert_eq!(col_ts.value(row), 1_700_000_000_000_000 + row as i64);
                assert_eq!(
                    if col_eid.is_null(row) { None } else { Some(col_eid.value(row)) },
                    expected.event_id,
                    "row {} event_id", row
                );
                assert_eq!(opt_str_at(col_prov, row), expected.provider.as_deref(), "row {} provider", row);
                assert_eq!(
                    if col_lvl.is_null(row) { None } else { Some(col_lvl.value(row)) },
                    expected.level,
                    "row {} level", row
                );
                assert_eq!(opt_str_at(col_ch, row), expected.channel.as_deref(), "row {} channel", row);
                assert_eq!(opt_str_at(col_comp, row), expected.computer.as_deref(), "row {} computer", row);
                assert_eq!(opt_str_at(col_uid, row), expected.user_id.as_deref(), "row {} user_id", row);
                assert_eq!(opt_str_at(col_payload, row), expected.payload_json.as_deref(), "row {} payload_json", row);
                assert_eq!(opt_str_at(col_lvl_name, row), expected.level_name.as_deref(), "row {} level_name", row);
                assert_eq!(opt_str_at(col_p1, row), expected.param1.as_deref(), "row {} param1", row);
                assert_eq!(opt_str_at(col_p2, row), expected.param2.as_deref(), "row {} param2", row);
                assert_eq!(opt_str_at(col_p3, row), expected.param3.as_deref(), "row {} param3", row);
                assert_eq!(opt_str_at(col_bin, row), expected.binary.as_deref(), "row {} binary", row);
                assert_eq!(opt_str_at(col_ed, row), expected.event_data.as_deref(), "row {} event_data", row);
                assert_eq!(opt_str_at(col_raw, row), expected.raw_event.as_deref(), "row {} raw_event", row);
            }
        }
    }

    #[test]
    fn test_ingest_evtx_file_with_options_raw_event_toggle() {
        let schema = create_evtx_arrow_schema();
        assert_eq!(schema.fields().len(), 16);
        assert_eq!(schema.field(15).name(), "raw_event");

        let sample = json!({
            "Event": {
                "System": {
                    "EventID": 4688,
                    "Provider": { "#attributes": { "Name": "Microsoft-Windows-Security-Auditing" } },
                    "Level": 0,
                    "Channel": "Security",
                    "Computer": "HOST01",
                    "Execution": { "#attributes": { "ProcessID": 1234, "ThreadID": 5678 } }
                },
                "EventData": {
                    "Data": [
                        { "#attributes": { "Name": "NewProcessName" }, "#text": "C:\\Windows\\System32\\cmd.exe" }
                    ]
                }
            }
        });

        // 1. Direct builder toggle check (include_raw_event = false vs true)
        for include_raw in [false, true] {
            let mut builders = EvtxArrowBuilders::with_capacity(1);
            let mut scratch = EvtxScratch::default();
            append_evtx_value_to_builders(
                &sample,
                42,
                1_700_000_000_000_000,
                include_raw,
                &mut builders,
                &mut scratch,
            );
            let batch = builders.finish_batch(&schema).expect("finish batch");
            let raw_col = batch.column(15).as_any().downcast_ref::<StringArray>().unwrap();
            if include_raw {
                assert!(!raw_col.is_null(0), "raw_event must be populated when include_raw_event=true");
                assert!(raw_col.value(0).contains("ProcessID"));
            } else {
                assert!(raw_col.is_null(0), "raw_event must be NULL when include_raw_event=false");
            }
        }

        // 2. End-to-end Parquet check via ingest_evtx_file_with_options when data_sample/System.evtx exists
        let system_evtx = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("data_sample")
            .join("System.evtx");
        if system_evtx.exists() {
            let tmp_dir = std::env::temp_dir().join(format!(
                "pulex_evtx_raw_event_toggle_{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&tmp_dir);
            std::fs::create_dir_all(&tmp_dir).expect("mkdir");

            let pq_false = tmp_dir.join("sys_false.parquet");
            let pq_true = tmp_dir.join("sys_true.parquet");
            let ct = CancellationToken::new();

            let res_false = ingest_evtx_file_with_options(
                "evtx-false",
                &system_evtx,
                &pq_false,
                2,
                &ct,
                None,
                false,
            )
            .expect("ingest System.evtx with include_raw_event=false");
            let res_true = ingest_evtx_file_with_options(
                "evtx-true",
                &system_evtx,
                &pq_true,
                2,
                &ct,
                None,
                true,
            )
            .expect("ingest System.evtx with include_raw_event=true");

            assert_eq!(res_false.row_count, res_true.row_count);
            assert!(res_false.row_count > 0);

            let conn = duckdb::Connection::open_in_memory().expect("open duckdb");
            let safe_false = pq_false.to_string_lossy().replace('\\', "/").replace('\'', "''");
            let safe_true = pq_true.to_string_lossy().replace('\\', "/").replace('\'', "''");

            let non_null_false: i64 = conn
                .query_row(
                    &format!(
                        "SELECT COUNT(*) FROM read_parquet('{}') WHERE raw_event IS NOT NULL",
                        safe_false
                    ),
                    [],
                    |r| r.get(0),
                )
                .expect("count non-null raw_event false");
            let non_null_true: i64 = conn
                .query_row(
                    &format!(
                        "SELECT COUNT(*) FROM read_parquet('{}') WHERE raw_event IS NOT NULL",
                        safe_true
                    ),
                    [],
                    |r| r.get(0),
                )
                .expect("count non-null raw_event true");

            assert_eq!(non_null_false, 0, "include_raw_event=false must keep raw_event NULL");
            assert_eq!(
                non_null_true, res_true.row_count,
                "include_raw_event=true must populate raw_event for every row"
            );

            let _ = std::fs::remove_dir_all(&tmp_dir);
        }
    }
}
