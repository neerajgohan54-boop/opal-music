use std::fs;
use std::io::Read;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::json::Json;

static CURL_COUNTER: AtomicU64 = AtomicU64::new(0);

pub fn now_millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn clean_text(raw: &str, max_chars: usize) -> String {
    let mut cleaned = String::new();
    let mut last_space = false;
    for ch in raw.replace("&amp;", "&").replace("&#39;", "'").replace("&quot;", "\"").chars() {
        let ch = if ch.is_control() { ' ' } else { ch };
        if ch == ' ' && last_space { continue; }
        last_space = ch == ' ';
        cleaned.push(ch);
        if cleaned.chars().count() >= max_chars { break; }
    }
    cleaned.trim().to_string()
}

pub fn json_number(value: Option<&Json>) -> f64 { value.and_then(Json::as_f64).unwrap_or(0.0) }

pub fn normalized(value: &str) -> String {
    value.chars().filter(|c| c.is_ascii_alphanumeric() || *c == ' ').map(|c| c.to_ascii_lowercase()).collect()
}

pub fn fetch(url: &str, method: &str, body: Option<&str>, headers: &[(&str, &str)], timeout_secs: u64) -> Result<(u16, Vec<u8>), String> {
    let id = CURL_COUNTER.fetch_add(1, Ordering::Relaxed);
    let output_path = std::env::temp_dir().join(format!("opal-rust-curl-{}-{id}.bin", std::process::id()));
    let mut command = Command::new("curl");
    command.arg("-sS").arg("-L").arg("--max-time").arg(timeout_secs.to_string())
        .arg("-o").arg(&output_path).arg("-w").arg("%{http_code}");
    if method != "GET" { command.arg("-X").arg(method); }
    if let Some(body) = body { command.arg("--data-binary").arg(body); }
    for (key, value) in headers { command.arg("-H").arg(format!("{key}: {value}")); }
    command.arg(url);
    let output = command.output().map_err(|e| format!("curl unavailable: {e}"))?;
    let status_text = String::from_utf8_lossy(&output.stdout);
    let status = status_text.trim().parse::<u16>().unwrap_or(0);
    let result = if !output.status.success() || status == 0 {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    } else {
        fs::read(&output_path).map(|bytes| (status, bytes)).map_err(|e| e.to_string())
    };
    let _ = fs::remove_file(output_path);
    result
}

pub fn fetch_json(url: &str, timeout_secs: u64) -> Result<Json, String> {
    let (status, bytes) = fetch(url, "GET", None, &[("Accept", "application/json"), ("User-Agent", "OpalMusic/2.0 (Rust)")], timeout_secs)?;
    if !(200..300).contains(&status) { return Err(format!("upstream HTTP {status}")); }
    let text = String::from_utf8(bytes).map_err(|_| String::from("upstream response was not UTF-8"))?;
    Json::parse(&text)
}

pub fn random_bytes(count: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; count];
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        if file.read_exact(&mut bytes).is_ok() { return bytes; }
    }
    let mut seed = now_millis() ^ ((std::process::id() as u64) << 32) ^ CURL_COUNTER.fetch_add(1, Ordering::Relaxed);
    for byte in &mut bytes {
        // xorshift64*; only a fallback when the OS random source is unavailable.
        seed ^= seed >> 12; seed ^= seed << 25; seed ^= seed >> 27;
        *byte = (seed.wrapping_mul(2685821657736338717) >> 56) as u8;
    }
    bytes
}

pub fn random_id() -> String {
    let bytes = random_bytes(16);
    let mut hex = String::new();
    for byte in bytes { hex.push_str(&format!("{byte:02x}")); }
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

pub fn random_code(prefix: &str, length: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = random_bytes(length);
    let mut out = String::from(prefix);
    for byte in bytes { out.push(CHARS[(byte as usize) % CHARS.len()] as char); }
    out
}

pub fn valid_youtube_id(value: &str) -> bool {
    value.len() == 11 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn valid_archive_id(value: &str) -> bool {
    (3..=120).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}
