//! Small, dependency-free JSON value, parser, and serializer.
//!
//! This module intentionally uses only `core` and `alloc`, so the exact same
//! code can be used by the native Rust server and the no-std Rust/Wasm client.

use alloc::{string::String, vec::Vec};
use alloc::format;
use core::str;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

impl Json {
    pub fn string(value: impl Into<String>) -> Self { Self::String(value.into()) }
    pub fn number(value: impl Into<f64>) -> Self { Self::Number(value.into()) }
    pub fn array(values: Vec<Json>) -> Self { Self::Array(values) }
    pub fn object(values: Vec<(&str, Json)>) -> Self {
        Self::Object(values.into_iter().map(|(k, v)| (String::from(k), v)).collect())
    }
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Self::Object(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn get_path(&self, path: &[&str]) -> Option<&Json> {
        let mut current = self;
        for key in path { current = current.get(key)?; }
        Some(current)
    }
    pub fn as_str(&self) -> Option<&str> {
        match self { Self::String(v) => Some(v), _ => None }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Number(v) => Some(*v),
            Self::String(v) => v.parse().ok(),
            _ => None,
        }
    }
    pub fn as_i64(&self) -> Option<i64> { self.as_f64().map(|v| v as i64) }
    pub fn as_bool(&self) -> Option<bool> {
        match self { Self::Bool(v) => Some(*v), _ => None }
    }
    pub fn as_array(&self) -> Option<&[Json]> {
        match self { Self::Array(v) => Some(v), _ => None }
    }
    pub fn as_object(&self) -> Option<&[(String, Json)]> {
        match self { Self::Object(v) => Some(v), _ => None }
    }
    pub fn is_null(&self) -> bool { matches!(self, Self::Null) }

    pub fn parse(input: &str) -> Result<Self, String> {
        let mut parser = Parser { bytes: input.as_bytes(), at: 0 };
        parser.space();
        let value = parser.value()?;
        parser.space();
        if parser.at != parser.bytes.len() { return Err(String::from("trailing JSON input")); }
        Ok(value)
    }

    pub fn stringify(&self) -> String {
        let mut out = String::new();
        self.write_json(&mut out);
        out
    }

    fn write_json(&self, out: &mut String) {
        match self {
            Self::Null => out.push_str("null"),
            Self::Bool(v) => out.push_str(if *v { "true" } else { "false" }),
            Self::Number(v) => {
                if !v.is_finite() { out.push_str("null"); }
                else if *v % 1.0 == 0.0 && *v < 9.0e15 && *v > -9.0e15 { out.push_str(&format!("{:.0}", v)); }
                else { out.push_str(&format!("{}", v)); }
            }
            Self::String(v) => write_string(v, out),
            Self::Array(values) => {
                out.push('[');
                for (index, value) in values.iter().enumerate() {
                    if index > 0 { out.push(','); }
                    value.write_json(out);
                }
                out.push(']');
            }
            Self::Object(entries) => {
                out.push('{');
                for (index, (key, value)) in entries.iter().enumerate() {
                    if index > 0 { out.push(','); }
                    write_string(key, out);
                    out.push(':');
                    value.write_json(out);
                }
                out.push('}');
            }
        }
    }
}

fn write_string(value: &str, out: &mut String) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

struct Parser<'a> { bytes: &'a [u8], at: usize }

impl<'a> Parser<'a> {
    fn space(&mut self) {
        while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_whitespace() { self.at += 1; }
    }
    fn peek(&self) -> Option<u8> { self.bytes.get(self.at).copied() }
    fn take(&mut self) -> Option<u8> { let b = self.peek()?; self.at += 1; Some(b) }
    fn expect(&mut self, expected: u8) -> Result<(), String> {
        if self.take() == Some(expected) { Ok(()) } else { Err(String::from("unexpected JSON token")) }
    }
    fn value(&mut self) -> Result<Json, String> {
        self.space();
        match self.peek() {
            Some(b'n') => { self.literal(b"null")?; Ok(Json::Null) }
            Some(b't') => { self.literal(b"true")?; Ok(Json::Bool(true)) }
            Some(b'f') => { self.literal(b"false")?; Ok(Json::Bool(false)) }
            Some(b'"') => self.string().map(Json::String),
            Some(b'[') => self.array(),
            Some(b'{') => self.object(),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(String::from("expected a JSON value")),
        }
    }
    fn literal(&mut self, literal: &[u8]) -> Result<(), String> {
        if self.bytes.get(self.at..self.at + literal.len()) == Some(literal) {
            self.at += literal.len(); Ok(())
        } else { Err(String::from("invalid JSON literal")) }
    }
    fn string(&mut self) -> Result<String, String> {
        self.expect(b'"')?;
        let mut out = String::new();
        while let Some(byte) = self.take() {
            match byte {
                b'"' => return Ok(out),
                b'\\' => {
                    let escaped = self.take().ok_or_else(|| String::from("unfinished JSON escape"))?;
                    match escaped {
                        b'"' => out.push('"'), b'\\' => out.push('\\'), b'/' => out.push('/'),
                        b'b' => out.push('\u{08}'), b'f' => out.push('\u{0c}'),
                        b'n' => out.push('\n'), b'r' => out.push('\r'), b't' => out.push('\t'),
                        b'u' => {
                            let first = self.hex4()?;
                            let scalar = if (0xD800..=0xDBFF).contains(&first) {
                                if self.take() != Some(b'\\') || self.take() != Some(b'u') {
                                    return Err(String::from("missing low surrogate"));
                                }
                                let second = self.hex4()?;
                                if !(0xDC00..=0xDFFF).contains(&second) { return Err(String::from("invalid surrogate pair")); }
                                0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00)
                            } else { first };
                            out.push(char::from_u32(scalar).ok_or_else(|| String::from("invalid Unicode escape"))?);
                        }
                        _ => return Err(String::from("invalid JSON escape")),
                    }
                }
                0..=31 => return Err(String::from("control character in JSON string")),
                _ => {
                    let start = self.at - 1;
                    let width = utf8_width(byte).ok_or_else(|| String::from("invalid UTF-8 in JSON"))?;
                    if start + width > self.bytes.len() { return Err(String::from("truncated UTF-8")); }
                    let part = str::from_utf8(&self.bytes[start..start + width]).map_err(|_| String::from("invalid UTF-8"))?;
                    out.push_str(part);
                    self.at = start + width;
                }
            }
        }
        Err(String::from("unterminated JSON string"))
    }
    fn hex4(&mut self) -> Result<u32, String> {
        let mut value = 0u32;
        for _ in 0..4 {
            let digit = self.take().ok_or_else(|| String::from("short Unicode escape"))?;
            let n = match digit {
                b'0'..=b'9' => digit - b'0', b'a'..=b'f' => digit - b'a' + 10,
                b'A'..=b'F' => digit - b'A' + 10, _ => return Err(String::from("invalid Unicode escape")),
            };
            value = value * 16 + n as u32;
        }
        Ok(value)
    }
    fn number(&mut self) -> Result<Json, String> {
        let start = self.at;
        if self.peek() == Some(b'-') { self.at += 1; }
        match self.peek() {
            Some(b'0') => self.at += 1,
            Some(b'1'..=b'9') => { while matches!(self.peek(), Some(b'0'..=b'9')) { self.at += 1; } }
            _ => return Err(String::from("invalid JSON number")),
        }
        if self.peek() == Some(b'.') {
            self.at += 1;
            let before = self.at;
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.at += 1; }
            if before == self.at { return Err(String::from("invalid JSON fraction")); }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) { self.at += 1; }
            let before = self.at;
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.at += 1; }
            if before == self.at { return Err(String::from("invalid JSON exponent")); }
        }
        let text = str::from_utf8(&self.bytes[start..self.at]).map_err(|_| String::from("invalid number"))?;
        text.parse::<f64>().map(Json::Number).map_err(|_| String::from("invalid number"))
    }
    fn array(&mut self) -> Result<Json, String> {
        self.expect(b'[')?; self.space();
        let mut values = Vec::new();
        if self.peek() == Some(b']') { self.at += 1; return Ok(Json::Array(values)); }
        loop {
            values.push(self.value()?); self.space();
            match self.take() {
                Some(b',') => { self.space(); }
                Some(b']') => return Ok(Json::Array(values)),
                _ => return Err(String::from("expected ',' or ']'")),
            }
        }
    }
    fn object(&mut self) -> Result<Json, String> {
        self.expect(b'{')?; self.space();
        let mut entries = Vec::new();
        if self.peek() == Some(b'}') { self.at += 1; return Ok(Json::Object(entries)); }
        loop {
            self.space();
            let key = self.string()?;
            self.space(); self.expect(b':')?; self.space();
            let value = self.value()?;
            entries.push((key, value)); self.space();
            match self.take() {
                Some(b',') => { self.space(); }
                Some(b'}') => return Ok(Json::Object(entries)),
                _ => return Err(String::from("expected ',' or '}'")),
            }
        }
    }
}

fn utf8_width(first: u8) -> Option<usize> {
    match first {
        0x00..=0x7f => Some(1), 0xc2..=0xdf => Some(2),
        0xe0..=0xef => Some(3), 0xf0..=0xf4 => Some(4), _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::Json;
    #[test]
    fn round_trip() {
        let value = Json::parse("{\"a\":[1,true,null,\"x\\n\\u0041\"]}").unwrap();
        assert_eq!(value.get("a").unwrap().as_array().unwrap().len(), 4);
        let encoded = value.stringify();
        assert!(encoded.contains("\\n"));
        assert_eq!(Json::parse(&encoded).unwrap(), value);
    }
}
