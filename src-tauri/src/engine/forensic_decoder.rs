//! forensic_decoder.rs
//!
//! Native Rust DFIR Forensic Decoder, Defanger & Row Capability Scanner
//! (`pulex:forensic_decode`, `pulex:forensic_scan_batch`, and `_forensicCaps` attachment in `view_planner.rs`).

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::OnceLock;

pub const MAX_DECODE_INPUT_CHARS: usize = 4096;
pub const MAX_DECODE_TOKENS: usize = 20;
pub const MAX_JSON_UNPACK_CHARS: usize = 262_144;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecodeResult {
    pub success: bool,
    #[serde(rename = "type")]
    pub decode_type: String,
    pub original: String,
    pub result: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForensicCapabilities {
    #[serde(rename = "canDecodeUtf16LE")]
    pub can_decode_utf16_le: bool,
    pub can_decode_utf8: bool,
    pub can_decode_url: bool,
    pub can_defang: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected_base64_token: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicDecodeRequest {
    #[serde(alias = "type", alias = "decode_type")]
    pub decode_type: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicScanBatchRequest {
    #[serde(default, alias = "fields")]
    pub row: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForensicScanBatchResponse {
    pub capabilities: Map<String, Value>,
}

fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\x0B'
            | '\x0C'
            | '\r'
            | ' '
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn strip_js_whitespace(s: &str) -> String {
    s.chars().filter(|&c| !is_js_whitespace(c)).collect()
}

pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

pub fn slice_utf16_prefix(s: &str, max_units: usize) -> &str {
    let mut seen = 0usize;
    for (byte_idx, c) in s.char_indices() {
        let units = c.len_utf16();
        if seen + units > max_units {
            return &s[..byte_idx];
        }
        seen += units;
    }
    s
}

fn is_mostly_printable(s: &str) -> bool {
    let mut total = 0usize;
    let mut printable = 0usize;
    for code in s.encode_utf16() {
        total += 1;
        if code == 9 || code == 10 || code == 13 || (32..=126).contains(&code) {
            printable += 1;
        }
    }
    if total == 0 {
        return false;
    }
    (printable as f64) / (total as f64) >= 0.85
}

fn decode_base64_lenient(input: &str) -> Option<Vec<u8>> {
    let mut sextets: Vec<u8> = Vec::with_capacity(input.len());
    for u in input.encode_utf16() {
        if u > 0x7F {
            return None;
        }
        let b = u as u8;
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        sextets.push(val);
    }

    let mut out = Vec::with_capacity((sextets.len() * 3) / 4);
    for chunk in sextets.chunks(4) {
        match chunk.len() {
            4 => {
                out.push((chunk[0] << 2) | (chunk[1] >> 4));
                out.push((chunk[1] << 4) | (chunk[2] >> 2));
                out.push((chunk[2] << 6) | chunk[3]);
            }
            3 => {
                out.push((chunk[0] << 2) | (chunk[1] >> 4));
                out.push((chunk[1] << 4) | (chunk[2] >> 2));
            }
            2 => {
                out.push((chunk[0] << 2) | (chunk[1] >> 4));
            }
            _ => {}
        }
    }
    Some(out)
}

fn decode_utf16le_lossy(bytes: &[u8]) -> String {
    let slice = if bytes.starts_with(&[0xFF, 0xFE]) {
        &bytes[2..]
    } else {
        bytes
    };
    let pair_count = slice.len() / 2;
    let mut out = String::with_capacity(pair_count);
    let mut pending_lead: Option<u16> = None;

    for i in 0..pair_count {
        let u = u16::from_le_bytes([slice[2 * i], slice[2 * i + 1]]);
        if let Some(high) = pending_lead.take() {
            if (0xDC00..=0xDFFF).contains(&u) {
                let cp = 0x10000 + (((high as u32 - 0xD800) << 10) | (u as u32 - 0xDC00));
                out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                continue;
            }
            out.push('\u{FFFD}');
        }
        if (0xD800..=0xDBFF).contains(&u) {
            pending_lead = Some(u);
        } else if (0xDC00..=0xDFFF).contains(&u) {
            out.push('\u{FFFD}');
        } else {
            out.push(char::from_u32(u as u32).unwrap_or('\u{FFFD}'));
        }
    }

    if pending_lead.is_some() || slice.len() % 2 == 1 {
        out.push('\u{FFFD}');
    }
    out
}

fn decode_utf8_lossy_bom(bytes: &[u8]) -> String {
    let slice = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &bytes[3..]
    } else {
        bytes
    };
    String::from_utf8_lossy(slice).into_owned()
}

fn get_b64_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[A-Za-z0-9+/]{8,}={0,2}").ok())
        .as_ref()
}

fn get_url_pct_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"%[0-9a-fA-F]{2}").ok())
        .as_ref()
}

fn get_scheme_regexes() -> Option<&'static [(Regex, &'static str); 4]> {
    static RES: OnceLock<Option<[(Regex, &'static str); 4]>> = OnceLock::new();
    RES.get_or_init(|| {
        Some([
            (Regex::new(r"(?i-u)(?-u:\b)https://").ok()?, "hxxps://"),
            (Regex::new(r"(?i-u)(?-u:\b)http://").ok()?, "hxxp://"),
            (Regex::new(r"(?i-u)(?-u:\b)ftp://").ok()?, "fxp://"),
            (Regex::new(r"(?i-u)(?-u:\b)ftps://").ok()?, "fxps://"),
        ])
    })
    .as_ref()
}

fn get_ipv4_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?-u:\b)((?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?))\.((?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?))\.((?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?))\.((?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?))(?-u:\b)",
        )
        .ok()
    })
    .as_ref()
}

fn get_domain_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i-u)([a-zA-Z0-9_-]+)\.(com|net|org|io|xyz|top|ru|cn|info|biz|cc|pw|live|online|site|gov|edu|mil)",
        )
        .ok()
    })
    .as_ref()
}

fn get_cap_defang_prefix_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i-u)https?://|ftp://|(?-u:\b)(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(?-u:\b)",
        )
        .ok()
    })
    .as_ref()
}

fn get_cap_tld_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i-u)\.[a-zA-Z]{2,}").ok())
        .as_ref()
}

fn is_ascii_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn find_base64_tokens(text: &str) -> Vec<String> {
    let bounded = slice_utf16_prefix(text, MAX_DECODE_INPUT_CHARS);
    let mut tokens = Vec::new();
    if let Some(re) = get_b64_regex() {
        for m in re.find_iter(bounded) {
            tokens.push(m.as_str().to_string());
            if tokens.len() >= MAX_DECODE_TOKENS {
                break;
            }
        }
    }
    tokens
}

pub fn decode_base64_utf16le(raw_b64: &str) -> DecodeResult {
    let bounded = slice_utf16_prefix(raw_b64, MAX_DECODE_INPUT_CHARS);
    let clean = strip_js_whitespace(js_trim(bounded));
    let Some(bytes) = decode_base64_lenient(&clean) else {
        return DecodeResult {
            success: false,
            decode_type: "b64_utf16le".to_string(),
            original: raw_b64.to_string(),
            result: String::new(),
            label: "PowerShell UTF-16LE".to_string(),
        };
    };
    if bytes.len() < 2 {
        return DecodeResult {
            success: false,
            decode_type: "b64_utf16le".to_string(),
            original: raw_b64.to_string(),
            result: String::new(),
            label: "PowerShell UTF-16LE".to_string(),
        };
    }
    let decoded = decode_utf16le_lossy(&bytes);
    let printable = is_mostly_printable(&decoded);
    DecodeResult {
        success: printable && !js_trim(&decoded).is_empty(),
        decode_type: "b64_utf16le".to_string(),
        original: raw_b64.to_string(),
        result: decoded,
        label: "PowerShell UTF-16LE".to_string(),
    }
}

pub fn decode_base64_utf8(raw_b64: &str) -> DecodeResult {
    let bounded = slice_utf16_prefix(raw_b64, MAX_DECODE_INPUT_CHARS);
    let clean = strip_js_whitespace(js_trim(bounded));
    let Some(bytes) = decode_base64_lenient(&clean) else {
        return DecodeResult {
            success: false,
            decode_type: "b64_utf8".to_string(),
            original: raw_b64.to_string(),
            result: String::new(),
            label: "Base64 (UTF-8)".to_string(),
        };
    };
    if bytes.is_empty() {
        return DecodeResult {
            success: false,
            decode_type: "b64_utf8".to_string(),
            original: raw_b64.to_string(),
            result: String::new(),
            label: "Base64 (UTF-8)".to_string(),
        };
    }
    let decoded = decode_utf8_lossy_bom(&bytes);
    let printable = is_mostly_printable(&decoded);
    DecodeResult {
        success: printable && !js_trim(&decoded).is_empty(),
        decode_type: "b64_utf8".to_string(),
        original: raw_b64.to_string(),
        result: decoded,
        label: "Base64 (UTF-8)".to_string(),
    }
}

fn parse_hex_byte(bytes: &[u8], idx: usize) -> Option<u8> {
    if idx + 2 >= bytes.len() || bytes[idx] != b'%' {
        return None;
    }
    let hi = (bytes[idx + 1] as char).to_digit(16)?;
    let lo = (bytes[idx + 2] as char).to_digit(16)?;
    Some(((hi << 4) | lo) as u8)
}

fn try_decode_uri_component(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let b0 = parse_hex_byte(bytes, i)?;
            i += 3;
            if b0 < 0x80 {
                out.push(b0 as char);
            } else {
                let (seq_len, min_cp) = if (0xC2..=0xDF).contains(&b0) {
                    (2, 0x80u32)
                } else if (0xE0..=0xEF).contains(&b0) {
                    (3, 0x800u32)
                } else if (0xF0..=0xF4).contains(&b0) {
                    (4, 0x10000u32)
                } else {
                    return None;
                };
                let mut cp = match seq_len {
                    2 => (b0 & 0x1F) as u32,
                    3 => (b0 & 0x0F) as u32,
                    _ => (b0 & 0x07) as u32,
                };
                for _ in 1..seq_len {
                    let cont = parse_hex_byte(bytes, i)?;
                    if (cont & 0xC0) != 0x80 {
                        return None;
                    }
                    i += 3;
                    cp = (cp << 6) | ((cont & 0x3F) as u32);
                }
                if cp < min_cp || (0xD800..=0xDFFF).contains(&cp) || cp > 0x10FFFF {
                    return None;
                }
                let ch = char::from_u32(cp)?;
                out.push(ch);
            }
        } else {
            let rest = &raw[i..];
            let next_pct = rest.find('%').unwrap_or(rest.len());
            out.push_str(&rest[..next_pct]);
            i += next_pct;
        }
    }
    Some(out)
}

fn relaxed_percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if let Some(b) = parse_hex_byte(bytes, i) {
                out.push(char::from(b));
                i += 3;
                continue;
            }
            out.push('%');
            i += 1;
        } else {
            let rest = &raw[i..];
            let next_pct = rest.find('%').unwrap_or(rest.len());
            out.push_str(&rest[..next_pct]);
            i += next_pct;
        }
    }
    out
}

pub fn decode_url(raw_text: &str) -> DecodeResult {
    let decoded = match try_decode_uri_component(raw_text) {
        Some(s) => s,
        None => relaxed_percent_decode(raw_text),
    };
    DecodeResult {
        success: decoded != raw_text,
        decode_type: "url".to_string(),
        original: raw_text.to_string(),
        result: decoded,
        label: "URL Decoded".to_string(),
    }
}

pub fn defang_ioc(text: &str) -> DecodeResult {
    let mut defanged = text.to_string();

    if let Some(schemes) = get_scheme_regexes() {
        for (re, rep) in schemes {
            defanged = re.replace_all(&defanged, *rep).into_owned();
        }
    }

    if let Some(ipv4_re) = get_ipv4_regex() {
        defanged = ipv4_re
            .replace_all(&defanged, "$1[.]$2[.]$3[.]$4")
            .into_owned();
    }

    if let Some(domain_re) = get_domain_regex() {
        let mut out = String::with_capacity(defanged.len() + 8);
        let mut pos = 0usize;
        while let Some(caps) = domain_re.captures_at(&defanged, pos) {
            if let (Some(full), Some(host), Some(tld)) = (caps.get(0), caps.get(1), caps.get(2)) {
                let end = full.end();
                let boundary_ok = match defanged[end..].chars().next() {
                    None => true,
                    Some(c) => !is_ascii_word_char(c),
                };
                if boundary_ok {
                    out.push_str(&defanged[pos..host.start()]);
                    out.push_str(host.as_str());
                    out.push_str("[.]");
                    out.push_str(tld.as_str());
                    pos = end;
                } else {
                    let advance_to = host.end() + 1;
                    out.push_str(&defanged[pos..advance_to]);
                    pos = advance_to;
                }
            } else {
                break;
            }
        }
        out.push_str(&defanged[pos..]);
        defanged = out;
    }

    DecodeResult {
        success: defanged != text,
        decode_type: "defang".to_string(),
        original: text.to_string(),
        result: defanged,
        label: "Defanged IoC".to_string(),
    }
}

fn has_defang_tld(s: &str) -> bool {
    let Some(re) = get_cap_tld_regex() else {
        return false;
    };
    let mut pos = 0usize;
    while let Some(m) = re.find_at(s, pos) {
        let end = m.end();
        let boundary_ok = match s[end..].chars().next() {
            None => true,
            Some('/') | Some('?') => true,
            Some(c) if is_js_whitespace(c) => true,
            Some(_) => false,
        };
        if boundary_ok {
            return true;
        }
        pos = m.start() + 1;
    }
    false
}

pub fn detect_forensic_capabilities(text: &str) -> ForensicCapabilities {
    let trimmed = js_trim(text);
    if utf16_len(trimmed) < 4 {
        return ForensicCapabilities {
            can_decode_utf16_le: false,
            can_decode_utf8: false,
            can_decode_url: false,
            can_defang: false,
            detected_base64_token: None,
        };
    }

    let str_bounded = slice_utf16_prefix(trimmed, MAX_DECODE_INPUT_CHARS);
    let can_decode_url = get_url_pct_regex()
        .map(|re| re.is_match(str_bounded))
        .unwrap_or(false);

    let can_defang = get_cap_defang_prefix_regex()
        .map(|re| re.is_match(str_bounded))
        .unwrap_or(false)
        || has_defang_tld(str_bounded);

    let tokens = find_base64_tokens(str_bounded);
    let mut can_decode_utf16_le = false;
    let mut can_decode_utf8 = false;
    let mut target_token: Option<String> = None;

    for token in &tokens {
        let res16 = decode_base64_utf16le(token);
        if res16.success {
            can_decode_utf16_le = true;
            target_token = Some(token.clone());
            break;
        }
        let res8 = decode_base64_utf8(token);
        if res8.success {
            can_decode_utf8 = true;
            target_token = Some(token.clone());
            break;
        }
    }

    if target_token.is_none() && !tokens.is_empty() {
        target_token = Some(tokens[0].clone());
    }

    ForensicCapabilities {
        can_decode_utf16_le,
        can_decode_utf8,
        can_decode_url,
        can_defang,
        detected_base64_token: target_token,
    }
}

pub fn detect_forensic_capabilities_value(val: &Value) -> ForensicCapabilities {
    match val.as_str() {
        Some(s) => detect_forensic_capabilities(s),
        None => ForensicCapabilities {
            can_decode_utf16_le: false,
            can_decode_utf8: false,
            can_decode_url: false,
            can_defang: false,
            detected_base64_token: None,
        },
    }
}

fn has_any_capability(caps: &ForensicCapabilities) -> bool {
    caps.can_decode_utf16_le || caps.can_decode_utf8 || caps.can_decode_url || caps.can_defang
}

/// Scan all non-`_`-prefixed string fields of a row (plus unpacked JSON object string subkeys
/// up to `MAX_JSON_UNPACK_CHARS` UTF-16 code units) and return only active capability entries.
/// Top-level columns take precedence over unpacked JSON subkeys (`EventDetailSidebar.tsx` `seen.has(fullCid)`).
pub fn scan_row_capabilities(row: &Map<String, Value>) -> Map<String, Value> {
    let mut caps_map = Map::new();

    // Pass 1: top-level non-`_`-prefixed string fields
    for (col, val) in row {
        if col.starts_with('_') {
            continue;
        }
        if let Some(s) = val.as_str() {
            let caps = detect_forensic_capabilities(s);
            if has_any_capability(&caps) {
                if let Ok(v) = serde_json::to_value(&caps) {
                    caps_map.insert(col.clone(), v);
                }
            }
        }
    }

    // Pass 2: nested JSON object string values (<= MAX_JSON_UNPACK_CHARS UTF-16 code units)
    for (col, val) in row {
        if col.starts_with('_') {
            continue;
        }
        let Some(s) = val.as_str() else {
            continue;
        };
        if utf16_len(s) > MAX_JSON_UNPACK_CHARS {
            continue;
        }
        let trimmed = js_trim(s);
        if !trimmed.starts_with('{') {
            continue;
        }
        if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
            for (sub_key, sub_val) in obj {
                let full_cid = format!("{}.{}", col, sub_key);
                if row.contains_key(&full_cid) || caps_map.contains_key(&full_cid) {
                    continue;
                }
                if let Some(sub_s) = sub_val.as_str() {
                    let caps = detect_forensic_capabilities(sub_s);
                    if has_any_capability(&caps) {
                        if let Ok(v) = serde_json::to_value(&caps) {
                            caps_map.insert(full_cid, v);
                        }
                    }
                }
            }
        }
    }

    caps_map
}

pub fn decode_by_type(decode_type: &str, text: &str) -> Result<DecodeResult, String> {
    match decode_type {
        "b64_utf16le" => Ok(decode_base64_utf16le(text)),
        "b64_utf8" => Ok(decode_base64_utf8(text)),
        "url" => Ok(decode_url(text)),
        "defang" => Ok(defang_ioc(text)),
        other => Err(format!("Unsupported forensic decodeType: {}", other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Instant;

    #[test]
    fn test_forensic_decoder_constants() {
        assert_eq!(MAX_DECODE_INPUT_CHARS, 4096);
        assert_eq!(MAX_DECODE_TOKENS, 20);
        assert_eq!(MAX_JSON_UNPACK_CHARS, 262_144);
    }

    #[test]
    fn test_forensic_decoder_bounds_and_token_caps_migrated() {
        // Migrated from tests/test_stage1_stage2_hardening.js Section 2.2
        // "Invoke-Mimikatz -DumpCreds" in UTF-8 Base64
        let valid_utf8_b64 = "SW52b2tlLU1pbWlrYXR6IC1EdW1wQ3JlZHM=";
        // "powershell -NoP -NonI" in UTF-16LE Base64
        let valid_utf16_b64 = "cABvAHcAZQByAHMAaABlAGwAbAAgAC0ATgBvAFAAIAAtAE4AbwBuAEkA";

        // 1. Token inside first 4096 chars is detected
        let in_bounds = format!("cmd: {}", valid_utf16_b64);
        let caps_in_bounds = detect_forensic_capabilities(&in_bounds);
        assert!(caps_in_bounds.can_decode_utf16_le);
        assert_eq!(
            caps_in_bounds.detected_base64_token.as_deref(),
            Some(valid_utf16_b64)
        );

        let decoded_16 = decode_base64_utf16le(valid_utf16_b64);
        assert!(decoded_16.success);
        assert_eq!(decoded_16.result, "powershell -NoP -NonI");
        assert_eq!(decoded_16.label, "PowerShell UTF-16LE");

        let decoded_8 = decode_base64_utf8(valid_utf8_b64);
        assert!(decoded_8.success);
        assert_eq!(decoded_8.result, "Invoke-Mimikatz -DumpCreds");
        assert_eq!(decoded_8.label, "Base64 (UTF-8)");

        // 2. Token placed strictly after MAX_DECODE_INPUT_CHARS is ignored (input bounded)
        let out_of_bounds = format!("{}{}", ".".repeat(MAX_DECODE_INPUT_CHARS + 64), valid_utf8_b64);
        let caps_out_of_bounds = detect_forensic_capabilities(&out_of_bounds);
        assert!(!caps_out_of_bounds.can_decode_utf8);
        assert!(!caps_out_of_bounds.can_decode_utf16_le);

        // 3. Many tokens (>50) complete fast under MAX_DECODE_TOKENS bound
        let many_tokens = vec!["AAAAAAAA"; 60].join(" ");
        let t0 = Instant::now();
        let caps_many = detect_forensic_capabilities(&many_tokens);
        let elapsed = t0.elapsed();
        assert!(
            elapsed.as_millis() < 50,
            "detect_forensic_capabilities on 60 tokens took {:?}",
            elapsed
        );
        assert_eq!(caps_many.detected_base64_token.as_deref(), Some("AAAAAAAA"));

        // 4. Direct decode helpers tolerate oversized buffers without panicking
        let huge_b64 = "A".repeat(10_000);
        let res16 = decode_base64_utf16le(&huge_b64);
        let res8 = decode_base64_utf8(&huge_b64);
        assert!(!res16.success);
        assert!(!res8.success);
    }

    #[test]
    fn test_utf16_code_unit_bounds_and_non_bmp_emoji() {
        let valid_utf8_b64 = "SW52b2tlLU1pbWlrYXR6IC1EdW1wQ3JlZHM=";
        // 2048 emojis = 4096 UTF-16 code units -> token after 2048 emojis is outside 4096 UTF-16 units
        let emoji_prefix = "\u{1F600}".repeat(2048);
        let out_bounds = format!("{}{}", emoji_prefix, valid_utf8_b64);
        let caps = detect_forensic_capabilities(&out_bounds);
        assert!(!caps.can_decode_utf8);
        assert!(caps.detected_base64_token.is_none());

        // Non-string value returns all-false capabilities
        let null_caps = detect_forensic_capabilities_value(&Value::Null);
        assert!(!null_caps.can_decode_utf16_le);
        assert!(!null_caps.can_decode_utf8);
        assert!(!null_caps.can_decode_url);
        assert!(!null_caps.can_defang);
        assert!(null_caps.detected_base64_token.is_none());
    }

    #[test]
    fn test_url_decode_and_malformed_fallback() {
        let ok = decode_url("https%3A%2F%2Fevil.com%2F%E2%82%AC%20test");
        assert!(ok.success);
        assert_eq!(ok.result, "https://evil.com/€ test");
        assert_eq!(ok.label, "URL Decoded");

        let relaxed = decode_url("bad%ZZ%20percent%E2%82%2Fend");
        assert!(relaxed.success);
        assert_eq!(relaxed.result, "bad%ZZ percent\u{00e2}\u{0082}/end");

        let unchanged = decode_url("plain_text");
        assert!(!unchanged.success);
        assert_eq!(unchanged.result, "plain_text");
    }

    #[test]
    fn test_defang_ioc_and_ascii_unicode_regex_traps() {
        let res = defang_ioc(
            "HTTPS://evil.com/a http://192.168.1.100/x ftp://host.net ftps://a.org foo.computer bar.comp.net",
        );
        assert!(res.success);
        assert_eq!(
            res.result,
            "hxxps://evil[.]com/a hxxp://192[.]168[.]1[.]100/x fxp://host[.]net fxps://a[.]org foo.computer bar.comp[.]net"
        );

        // ASCII-only regex traps: Kelvin sign \u{212A}, Turkish \u{0130}, long s \u{017F}
        let trap = defang_ioc("\u{212a}.com \u{0130}.net foo.\u{017f}ite \u{017f}ttps://x");
        assert!(!trap.success);
        assert_eq!(trap.result, "\u{212a}.com \u{0130}.net foo.\u{017f}ite \u{017f}ttps://x");
    }

    #[test]
    fn test_scan_row_capabilities_precedence_and_json_unpack_limits() {
        let mut row = Map::new();
        row.insert("_internal".to_string(), json!("https://ignored.com"));
        row.insert("num_col".to_string(), json!(42));
        row.insert("cmd".to_string(), json!("powershell -enc cABvAHcAZQByAHMAaABlAGwAbAA="));
        // Top-level column `Details.url` takes precedence over unpacked JSON `Details.url`
        row.insert("Details.url".to_string(), json!("plain_non_forensic"));
        row.insert(
            "Details".to_string(),
            json!(r#"{"url":"https://shadowed.example.com/a","payload":"SW52b2tlLU1pbWlrYXR6"}"#),
        );
        // Oversized JSON (> 262_144 UTF-16 units) must be skipped
        let huge_json = format!(r#"{{"url":"https://too-big.example.com","pad":"{}"}}"#, "x".repeat(262_144));
        row.insert("HugeJson".to_string(), Value::String(huge_json));

        let caps = scan_row_capabilities(&row);
        assert!(!caps.contains_key("_internal"));
        assert!(!caps.contains_key("num_col"));
        assert_eq!(caps["cmd"]["canDecodeUtf16LE"], json!(true));
        // Top-level `Details.url` was plain, so unpacked JSON `Details.url` must NOT overwrite it
        assert!(!caps.contains_key("Details.url"));
        // Unpacked JSON `Details.payload` has no top-level collision, so it IS scanned
        assert_eq!(caps["Details.payload"]["canDecodeUtf8"], json!(true));
        // Oversized JSON skipped
        assert!(!caps.contains_key("HugeJson.url"));
    }

    #[test]
    fn test_decode_by_type_dispatch() {
        assert!(decode_by_type("b64_utf8", "SW52b2tlLU1pbWlrYXR6").unwrap().success);
        assert!(decode_by_type("b64_utf16le", "cABvAHcAZQByAHMAaABlAGwAbAA=").unwrap().success);
        assert!(decode_by_type("url", "a%20b").unwrap().success);
        assert!(decode_by_type("defang", "https://evil.com").unwrap().success);
        assert!(decode_by_type("unknown", "abc").is_err());
    }

    #[test]
    fn test_decode_base64_rejects_non_ascii_code_units() {
        let non_ascii_a = "\u{0141}".repeat(8);
        let non_ascii_mix = "\u{0153}\u{0157}\u{0135}\u{0132}\u{0162}\u{0132}\u{0174}\u{016C}";

        for input in [non_ascii_a.as_str(), non_ascii_mix] {
            let res8 = decode_base64_utf8(input);
            assert!(!res8.success, "UTF-8 decode must reject non-ASCII input");
            assert!(res8.result.is_empty());

            let res16 = decode_base64_utf16le(input);
            assert!(!res16.success, "UTF-16LE decode must reject non-ASCII input");
            assert!(res16.result.is_empty());
        }
    }
}
