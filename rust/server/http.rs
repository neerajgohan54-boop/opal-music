use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use crate::json::Json;

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
    pub ip: String,
}

impl Request {
    pub fn query(&self, key: &str) -> &str { self.query.get(key).map(String::as_str).unwrap_or("") }
    pub fn header(&self, key: &str) -> &str {
        self.headers.get(&key.to_ascii_lowercase()).map(String::as_str).unwrap_or("")
    }
    pub fn json_body(&self) -> Option<Json> {
        let text = std::str::from_utf8(&self.body).ok()?;
        Json::parse(text).ok()
    }
}

pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn new(status: u16, body: Vec<u8>) -> Self {
        Self { status, headers: Vec::new(), body }
    }
    pub fn bytes(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        let mut response = Self::new(status, body);
        response.headers.push((String::from("Content-Type"), String::from(content_type)));
        response
    }
    pub fn text(status: u16, content_type: &str, text: impl Into<String>) -> Self {
        Self::bytes(status, content_type, text.into().into_bytes())
    }
    pub fn json(status: u16, value: &Json) -> Self {
        Self::text(status, "application/json; charset=utf-8", value.stringify())
    }
    pub fn error(status: u16, message: &str) -> Self {
        Self::json(status, &Json::object(vec![("error", Json::string(message))]))
    }
    pub fn header(mut self, key: &str, value: &str) -> Self {
        self.headers.push((String::from(key), String::from(value)));
        self
    }
    pub fn redirect(location: &str) -> Self {
        Self::new(302, Vec::new()).header("Location", location)
    }
}

pub fn run(handler: fn(&Request) -> Response) -> std::io::Result<()> {
    // Cloud Run and Arena previews both require a non-loopback bind address.
    let port = std::env::var("PORT").ok().and_then(|v| v.parse::<u16>().ok()).unwrap_or(8080);
    let listener = TcpListener::bind(("0.0.0.0", port))?;
    println!("Opal Music (Rust) listening on 0.0.0.0:{port}");
    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                thread::spawn(move || {
                    if let Err(error) = handle_connection(stream, handler) {
                        eprintln!("connection error: {error}");
                    }
                });
            }
            Err(error) => eprintln!("accept error: {error}"),
        }
    }
    Ok(())
}

fn handle_connection(mut stream: TcpStream, handler: fn(&Request) -> Response) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(15)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let ip = stream.peer_addr().map(|a| a.ip().to_string()).unwrap_or_else(|_| String::from("unknown"));
    let mut data = Vec::new();
    let mut buffer = [0u8; 8192];
    let header_end;
    loop {
        let count = stream.read(&mut buffer)?;
        if count == 0 { return Ok(()); }
        data.extend_from_slice(&buffer[..count]);
        if let Some(at) = find_bytes(&data, b"\r\n\r\n") { header_end = at + 4; break; }
        if data.len() > 64 * 1024 { return write_response(&mut stream, Response::error(431, "Request headers too large"), false); }
    }
    let head = std::str::from_utf8(&data[..header_end]).map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid HTTP header"))?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("/");
    if method.is_empty() || parts.next().is_none() { return write_response(&mut stream, Response::error(400, "Bad request"), false); }
    let (raw_path, raw_query) = target.split_once('?').unwrap_or((target, ""));
    let path = percent_decode(raw_path).unwrap_or_else(|| raw_path.to_string());
    let query = parse_query(raw_query);
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            headers.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_length = headers.get("content-length").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
    if content_length > 64 * 1024 { return write_response(&mut stream, Response::error(413, "Request body too large"), false); }
    while data.len() < header_end + content_length {
        let count = stream.read(&mut buffer)?;
        if count == 0 { break; }
        data.extend_from_slice(&buffer[..count]);
    }
    if data.len() < header_end + content_length { return write_response(&mut stream, Response::error(400, "Incomplete request body"), false); }
    let body = data[header_end..header_end + content_length].to_vec();
    let request = Request { method: method.clone(), path, query, headers, body, ip };
    let is_head = method == "HEAD";
    let response = handler(&request);
    write_response(&mut stream, response, is_head)
}

fn write_response(stream: &mut TcpStream, response: Response, head_only: bool) -> std::io::Result<()> {
    let reason = match response.status {
        200 => "OK", 201 => "Created", 204 => "No Content", 206 => "Partial Content", 302 => "Found",
        400 => "Bad Request", 403 => "Forbidden", 404 => "Not Found", 405 => "Method Not Allowed",
        409 => "Conflict", 410 => "Gone", 413 => "Payload Too Large", 416 => "Range Not Satisfiable", 429 => "Too Many Requests",
        431 => "Request Header Fields Too Large", 500 => "Internal Server Error", 502 => "Bad Gateway",
        503 => "Service Unavailable", 504 => "Gateway Timeout", _ => "Response",
    };
    let mut head = format!("HTTP/1.1 {} {}\r\n", response.status, reason);
    let mut has_length = false;
    let mut has_type = false;
    for (key, value) in &response.headers {
        if key.eq_ignore_ascii_case("content-length") { has_length = true; }
        if key.eq_ignore_ascii_case("content-type") { has_type = true; }
        head.push_str(&format!("{}: {}\r\n", key, value));
    }
    if !has_length { head.push_str(&format!("Content-Length: {}\r\n", response.body.len())); }
    if !has_type { head.push_str("Content-Type: application/octet-stream\r\n"); }
    head.push_str("X-Content-Type-Options: nosniff\r\nReferrer-Policy: strict-origin-when-cross-origin\r\nConnection: close\r\n\r\n");
    stream.write_all(head.as_bytes())?;
    if !head_only { stream.write_all(&response.body)?; }
    stream.flush()
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn parse_query(raw: &str) -> HashMap<String, String> {
    let mut result = HashMap::new();
    for pair in raw.split('&').filter(|p| !p.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(key).unwrap_or_else(|| key.to_string()).replace('+', " ");
        let value = percent_decode(value).unwrap_or_else(|| value.to_string()).replace('+', " ");
        result.insert(key, value);
    }
    result
}

pub fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            if at + 2 >= bytes.len() { return None; }
            let hex = std::str::from_utf8(&bytes[at + 1..at + 3]).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]); at += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn url_encode(input: &str) -> String {
    let mut out = String::new();
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

pub fn static_file(request_path: &str) -> Option<Response> {
    let root = std::env::var_os("OPAL_PUBLIC_DIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("public"));
    let relative = request_path.trim_start_matches('/');
    let relative = if relative.is_empty() { "index.html" } else { relative };
    if relative.split('/').any(|part| part == ".." || part == "." || part.contains('\0')) { return None; }
    let mut path = root.join(relative);
    if !path.is_file() && path.extension().is_none() {
        path = root.join(format!("{relative}.html"));
    }
    if !path.is_file() { return None; }
    let body = fs::read(&path).ok()?;
    let content_type = mime_for(&path);
    Some(Response::bytes(200, content_type, body))
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "apk" => "application/vnd.android.package-archive",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}
