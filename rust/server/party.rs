use std::collections::HashMap;
use std::fs;
use std::sync::{Mutex, OnceLock};

use crate::http::{Request, Response};
use crate::json::Json;
use crate::util::{clean_text, now_millis, random_code, random_id};

#[derive(Clone)]
struct Member { id: String, name: String }

#[derive(Clone)]
struct Party {
    code: String,
    name: String,
    revision: u64,
    members: Vec<Member>,
    messages: Vec<Json>,
    playback: Json,
    reactions: Vec<Json>,
}

impl Party {
    fn new(code: String, name: String, host_name: String) -> Self {
        Self {
            code: code.clone(), name, revision: 1,
            members: vec![Member { id: random_id(), name: host_name }],
            messages: Vec::new(), playback: Json::Null, reactions: Vec::new(),
        }
    }

    fn json(&self) -> Json {
        let members = self.members.iter().map(|member| Json::object(vec![
            ("id", s(&member.id)), ("name", s(&member.name)),
        ])).collect();
        Json::object(vec![
            ("code", s(&self.code)), ("name", s(&self.name)),
            ("revision", n(self.revision as f64)), ("members", Json::Array(members)),
            ("messages", Json::Array(self.messages.clone())),
            ("playback", self.playback.clone()),
            ("reactions", Json::Array(self.reactions.clone())),
        ])
    }

    fn from_json(value: &Json) -> Option<Self> {
        let code = text(value.get("code"));
        if code.len() != 6 { return None; }
        let members = value.get("members").and_then(Json::as_array).unwrap_or(&[]).iter().filter_map(|member| {
            let id = text(member.get("id")); if id.is_empty() { return None; }
            Some(Member { id, name: text(member.get("name")) })
        }).collect();
        Some(Self {
            code, name: text(value.get("name")), revision: value.get("revision").and_then(Json::as_f64).unwrap_or(1.0) as u64,
            members, messages: value.get("messages").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(),
            playback: value.get("playback").cloned().unwrap_or(Json::Null),
            reactions: value.get("reactions").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(),
        })
    }
}

fn parties_path() -> String { std::env::var("OPAL_PARTIES_FILE").unwrap_or_else(|_| "/tmp/opal-parties.json".to_string()) }
fn load_parties() -> HashMap<String, Party> {
    let parsed = fs::read_to_string(parties_path()).ok().and_then(|text| Json::parse(&text).ok());
    parsed.as_ref().and_then(Json::as_array).map(|parties| parties.iter().filter_map(Party::from_json).map(|party| (party.code.clone(), party)).collect()).unwrap_or_default()
}
fn save_parties(parties: &HashMap<String, Party>) {
    let value = Json::Array(parties.values().map(Party::json).collect());
    let _ = fs::write(parties_path(), value.stringify());
}
fn store() -> &'static Mutex<HashMap<String, Party>> {
    static STORE: OnceLock<Mutex<HashMap<String, Party>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(load_parties()))
}
fn s(value: impl Into<String>) -> Json { Json::string(value) }
fn n(value: f64) -> Json { Json::Number(value) }
fn b(value: bool) -> Json { Json::Bool(value) }
fn text(value: Option<&Json>) -> String {
    match value {
        Some(Json::String(value)) => value.clone(),
        Some(Json::Number(value)) => format!("{value}"),
        Some(Json::Bool(value)) => value.to_string(),
        _ => String::new(),
    }
}
fn body(request: &Request) -> Json { request.json_body().unwrap_or(Json::Null) }
fn party_response(party: &Party) -> Response {
    Response::json(200, &Json::object(vec![("ok", b(true)), ("party", party.json())]))
}
fn set_field(value: &mut Json, key: &str, field: Json) {
    if let Json::Object(entries) = value {
        if let Some((_, current)) = entries.iter_mut().find(|(name, _)| name == key) { *current = field; }
        else { entries.push((key.to_string(), field)); }
    }
}
pub fn create(request: &Request) -> Response {
    let data = body(request);
    let name = clean_text(&text(data.get("name")), 60);
    let host_name = clean_text(&text(data.get("hostName")), 80);
    let code = random_code("", 6);
    let party = Party::new(code.clone(), if name.is_empty() { String::from("Opal Listening Party") } else { name }, if host_name.is_empty() { String::from("Host") } else { host_name });
    let member_id = party.members[0].id.clone();
    let mut parties = store().lock().unwrap();
    parties.insert(code, party.clone());
    save_parties(&parties);
    Response::json(200, &Json::object(vec![("ok", b(true)), ("memberId", s(member_id)), ("party", party.json())]))
}

pub fn join(request: &Request) -> Response {
    let data = body(request);
    let code = clean_text(&text(data.get("code")), 6).to_ascii_uppercase();
    let name = clean_text(&text(data.get("name")), 80);
    let member_id = clean_text(&text(data.get("memberId")), 100);
    let member_id = if member_id.is_empty() { random_id() } else { member_id };
    let mut parties = store().lock().unwrap();
    let Some(party) = parties.get_mut(&code) else {
        return Response::json(404, &Json::object(vec![("ok", b(false)), ("error", s("Party not found."))]));
    };
    let name = if name.is_empty() { String::from("Guest") } else { name };
    if let Some(member) = party.members.iter_mut().find(|member| member.id == member_id) { member.name = name; }
    else { party.members.push(Member { id: member_id.clone(), name }); }
    party.revision += 1;
    let response_party = party.json();
    save_parties(&parties);
    // The response needs the member ID so returning users can rejoin without
    // creating duplicate membership entries.
    Response::json(200, &Json::object(vec![
        ("ok", b(true)), ("memberId", s(member_id)), ("party", response_party),
    ]))
}

pub fn state(request: &Request) -> Response {
    let code = clean_text(request.query("code"), 6).to_ascii_uppercase();
    let parties = store().lock().unwrap();
    let Some(party) = parties.get(&code) else {
        return Response::json(404, &Json::object(vec![("ok", b(false)), ("error", s("Party not found."))]));
    };
    party_response(party)
}

pub fn action(request: &Request) -> Response {
    let data = body(request);
    let code = clean_text(&text(data.get("code")), 6).to_ascii_uppercase();
    let action = clean_text(&text(data.get("action")), 30).to_ascii_lowercase();
    let member_id = clean_text(&text(data.get("memberId")), 100);
    let member_name = clean_text(&text(data.get("name")), 80);
    let mut parties = store().lock().unwrap();
    let Some(party) = parties.get_mut(&code) else {
        return Response::json(404, &Json::object(vec![("ok", b(false)), ("error", s("Party not found."))]));
    };
    let now = now_millis();
    match action.as_str() {
        "chat" => {
            let message = clean_text(&text(data.get("message")), 160);
            if message.is_empty() { return Response::json(400, &Json::object(vec![("ok", b(false)), ("error", s("Message is empty."))])); }
            party.messages.push(Json::object(vec![("id", s(random_id())), ("name", s(if member_name.is_empty() { "Guest" } else { &member_name })), ("text", s(message)), ("at", n(now as f64))]));
            if party.messages.len() > 100 { party.messages.remove(0); }
        }
        "reaction" | "activity" => {
            let value = clean_text(&text(data.get("value")), 100);
            if value.is_empty() { return Response::json(400, &Json::object(vec![("ok", b(false)), ("error", s("Reaction is empty."))])); }
            party.reactions.push(Json::object(vec![("id", s(random_id())), ("kind", s(action.clone())), ("value", s(value)), ("name", s(if member_name.is_empty() { "Guest" } else { &member_name })), ("at", n(now as f64))]));
            if party.reactions.len() > 50 { party.reactions.remove(0); }
        }
        "play" | "next" => {
            party.playback = Json::object(vec![
                ("track", data.get("track").cloned().unwrap_or(Json::Null)),
                ("position", n(data.get("position").and_then(Json::as_f64).unwrap_or(0.0))),
                ("playing", b(true)), ("by", s(if member_name.is_empty() { "Guest" } else { &member_name })), ("at", n(now as f64)),
            ]);
        }
        "pause" | "seek" => {
            if party.playback.is_null() { party.playback = Json::object(vec![("track", Json::Null), ("playing", b(false))]); }
            if action == "pause" { set_field(&mut party.playback, "playing", b(false)); }
            if action == "seek" { set_field(&mut party.playback, "position", n(data.get("position").and_then(Json::as_f64).unwrap_or(0.0))); }
            else if let Some(position) = data.get("position").and_then(Json::as_f64) { set_field(&mut party.playback, "position", n(position)); }
            set_field(&mut party.playback, "by", s(if member_name.is_empty() { "Guest" } else { &member_name }));
            set_field(&mut party.playback, "at", n(now as f64));
        }
        "leave" => { party.members.retain(|member| member.id != member_id); }
        _ => return Response::json(400, &Json::object(vec![("ok", b(false)), ("error", s("Unknown party action."))])),
    }
    party.revision += 1;
    let response = party_response(party);
    save_parties(&parties);
    response
}
