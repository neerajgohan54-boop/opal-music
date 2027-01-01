#![no_std]

extern crate alloc;

#[path = "../../shared/json.rs"]
mod json;

use alloc::{format, string::{String, ToString}, vec, vec::Vec};
use core::alloc::{GlobalAlloc, Layout};
use core::sync::atomic::{AtomicUsize, Ordering};
use json::Json;

const CATALOG: &str = include_str!("../../../public/catalog.json");
const HEAP_SIZE: usize = 4 * 1024 * 1024;

// Browser API bridge. These functions are implemented by public/opal-web.js;
// all application decisions and rendering remain in this Rust crate.
extern "C" {
    fn host_call(op: i32, a: i32, b: i32, c: i32, d: i32, e: i32, f: i32) -> i32;
    fn host_result_len() -> i32;
    fn host_play(url: i32, len: i32, mode: i32, start: f64);
    fn host_pause();
    fn host_seek(seconds: f64);
    fn host_volume(value: f64);
    fn host_position() -> f64;
    fn host_duration() -> f64;
    fn host_playing() -> i32;
    fn host_fetch(url: i32, url_len: i32, method: i32, method_len: i32, body: i32, body_len: i32) -> i32;
    fn host_canvas_clear();
    fn host_canvas_rect(x: f64, y: f64, width: f64, height: f64, color: i32, color_len: i32);
    fn host_canvas_circle(x: f64, y: f64, radius: f64, color: i32, color_len: i32);
    fn host_canvas_line(x1: f64, y1: f64, x2: f64, y2: f64, color: i32, color_len: i32);
}

const OP_STORAGE_GET: i32 = 1;
const OP_STORAGE_SET: i32 = 2;
const OP_DOM_TEXT_SET: i32 = 4;
const OP_DOM_HTML_SET: i32 = 5;
const OP_DOM_ATTR_SET: i32 = 6;
const OP_DOM_CLASS: i32 = 7;
const OP_DOM_SHOW: i32 = 8;
const OP_TOAST: i32 = 9;
const OP_COPY: i32 = 10;
const OP_OPEN: i32 = 11;
const OP_AUTH: i32 = 13;
const OP_RANDOM: i32 = 14;
const OP_ROOT_ATTR: i32 = 16;
const OP_CANVAS_TARGET: i32 = 17;

// A small free-list allocator for the single-threaded Wasm client. Each
// allocation has a header immediately before the returned pointer. Freed
// blocks are reused before the bump pointer advances, so normal rendering and
// search activity do not consume the heap forever.
struct Bump;
static mut HEAP: [u8; HEAP_SIZE] = [0; HEAP_SIZE];
static OFFSET: AtomicUsize = AtomicUsize::new(0);
static mut FREE_BLOCK: usize = 0;

#[repr(C)]
struct BlockHeader { capacity: usize, next: usize }
const HEADER_SIZE: usize = core::mem::size_of::<BlockHeader>();

fn align_up(value: usize, alignment: usize) -> usize {
    (value + alignment - 1) & !(alignment - 1)
}

unsafe impl GlobalAlloc for Bump {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let header_alignment = core::mem::align_of::<BlockHeader>();
        let mut block = FREE_BLOCK;
        let mut previous = 0usize;
        while block != 0 {
            let header = block as *mut BlockHeader;
            let capacity = (*header).capacity;
            let next = (*header).next;
            let data = align_up(block + HEADER_SIZE, layout.align().max(header_alignment)) as *mut u8;
            if data as usize + layout.size() <= block + capacity {
                if previous == 0 { FREE_BLOCK = next; }
                else { (*(previous as *mut BlockHeader)).next = next; }
                let new_header = data.sub(HEADER_SIZE) as *mut BlockHeader;
                (*new_header).capacity = block + capacity - new_header as usize;
                (*new_header).next = 0;
                return data;
            }
            previous = block;
            block = next;
        }

        let heap_base = core::ptr::addr_of_mut!(HEAP) as usize;
        let current = heap_base + OFFSET.load(Ordering::Relaxed);
        let header_address = align_up(current, header_alignment);
        let data = align_up(header_address + HEADER_SIZE, layout.align().max(header_alignment)) as *mut u8;
        let end = data as usize + layout.size();
        if end > heap_base + HEAP_SIZE { return core::ptr::null_mut(); }
        let header = data.sub(HEADER_SIZE) as *mut BlockHeader;
        (*header).capacity = end - header as usize;
        (*header).next = 0;
        OFFSET.store(end - heap_base, Ordering::Relaxed);
        data
    }

    unsafe fn dealloc(&self, ptr: *mut u8, _layout: Layout) {
        if ptr.is_null() { return; }
        let header = ptr.sub(HEADER_SIZE) as *mut BlockHeader;
        (*header).next = FREE_BLOCK;
        FREE_BLOCK = header as usize;
    }
}
#[global_allocator]
static ALLOC: Bump = Bump;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }

#[derive(Clone)]
struct Pending { id: i32, kind: i32 }

struct State {
    tracks: Vec<Json>,
    current: Json,
    queue: Vec<Json>,
    saved: Vec<Json>,
    playlists: Vec<Json>,
    search_results: Vec<Json>,
    albums: Vec<Json>,
    for_you: Vec<Json>,
    pending: Vec<Pending>,
    lyrics: Json,
    view: String,
    filter: String,
    query: String,
    queue_filter: String,
    viz: String,
    stage_mode: String,
    layout: String,
    auto_radio: bool,
    dark: bool,
    playing: bool,
    loop_enabled: bool,
    muted: bool,
    last_volume: f64,
    volume: f64,
    tick: u64,
    party_code: String,
    party_name: String,
    party_member: String,
    party_revision: u64,
    party_poll_pending: bool,
    applying_party: bool,
    user: String,
}

impl State {
    const fn new() -> Self {
        Self {
            tracks: Vec::new(), current: Json::Null, queue: Vec::new(), saved: Vec::new(),
            playlists: Vec::new(), search_results: Vec::new(), albums: Vec::new(), for_you: Vec::new(),
            pending: Vec::new(), lyrics: Json::Null, view: String::new(), filter: String::new(),
            query: String::new(), queue_filter: String::new(), viz: String::new(), stage_mode: String::new(), layout: String::new(), auto_radio: true, dark: true, playing: false,
            loop_enabled: false, muted: false, last_volume: 0.78, volume: 0.78,
            tick: 0, party_code: String::new(), party_name: String::new(), party_member: String::new(),
            party_revision: 0, party_poll_pending: false, applying_party: false, user: String::new(),
        }
    }
}
static mut STATE: State = State::new();

fn state() -> &'static mut State { unsafe { &mut *core::ptr::addr_of_mut!(STATE) } }

#[no_mangle]
pub extern "C" fn opal_alloc(size: usize) -> *mut u8 {
    let layout = Layout::from_size_align(size.max(1), 8).unwrap();
    unsafe { ALLOC.alloc(layout) }
}

fn copy_bytes(pointer: i32, length: i32) -> String {
    if pointer == 0 || length <= 0 { return String::new(); }
    let bytes = unsafe { core::slice::from_raw_parts(pointer as *const u8, length as usize) };
    core::str::from_utf8(bytes).unwrap_or("").to_string()
}
fn result_string(pointer: i32) -> String { copy_bytes(pointer, unsafe { host_result_len() }) }
fn parts(value: &str) -> (i32, i32) { (value.as_ptr() as i32, value.len() as i32) }
fn host1(op: i32, a: &str) -> i32 { let (p, l) = parts(a); unsafe { host_call(op, p, l, 0, 0, 0, 0) } }
fn host2(op: i32, a: &str, b: &str) -> i32 { let (ap, al) = parts(a); let (bp, bl) = parts(b); unsafe { host_call(op, ap, al, bp, bl, 0, 0) } }
fn host3(op: i32, a: &str, b: &str, c: &str) -> i32 { let (ap, al) = parts(a); let (bp, bl) = parts(b); let (cp, cl) = parts(c); unsafe { host_call(op, ap, al, bp, bl, cp, cl) } }
fn host1_result(op: i32, a: &str) -> String { result_string(host1(op, a)) }

fn set_text(id: &str, value: &str) { host2(OP_DOM_TEXT_SET, id, value); }
fn set_html(id: &str, value: &str) { host2(OP_DOM_HTML_SET, id, value); }
fn set_attr(id: &str, key: &str, value: &str) { host3(OP_DOM_ATTR_SET, id, key, value); }
fn show(id: &str, visible: bool) { let (p, l) = parts(id); unsafe { host_call(OP_DOM_SHOW, p, l, visible as i32, 0, 0, 0); } }
fn class(id: &str, name: &str, enabled: bool) { let (p, l) = parts(id); let (np, nl) = parts(name); unsafe { host_call(OP_DOM_CLASS, p, l, np, nl, enabled as i32, 0); } }
fn root_attr(key: &str, value: &str) { host2(OP_ROOT_ATTR, key, value); }
fn toast(message: &str) { host1(OP_TOAST, message); }
fn storage_get(key: &str) -> String { host1_result(OP_STORAGE_GET, key) }
fn storage_set(key: &str, value: &str) { host2(OP_STORAGE_SET, key, value); }
fn canvas_target(id: &str) { host1(OP_CANVAS_TARGET, id); }

fn field(track: &Json, key: &str) -> String {
    match track.get(key) {
        Some(Json::String(value)) => value.clone(),
        Some(Json::Number(value)) => if *value % 1.0 == 0.0 { format!("{value:.0}") } else { format!("{value}") },
        Some(Json::Bool(value)) => value.to_string(),
        _ => String::new(),
    }
}
fn key(track: &Json) -> String { let value = field(track, "trackKey"); if value.is_empty() { field(track, "id") } else { value } }
fn title(track: &Json) -> String { let value = field(track, "title"); if value.is_empty() { String::from("Untitled Track") } else { value } }
fn artist(track: &Json) -> String { let value = field(track, "artist"); if value.is_empty() { String::from("Unknown Artist") } else { value } }
fn cover(track: &Json) -> String { let value = field(track, "cover"); if value.is_empty() { String::from("/assets/ocean-glass.jpg") } else { value } }
fn duration(track: &Json) -> f64 { track.get("duration").and_then(Json::as_f64).unwrap_or(0.0) }
fn format_time(seconds: f64) -> String {
    if !seconds.is_finite() || seconds <= 0.0 { return String::from("0:00"); }
    let total = seconds as u64; let hours = total / 3600; let minutes = (total % 3600) / 60; let secs = total % 60;
    if hours > 0 { format!("{hours}:{minutes:02}:{secs:02}") } else { format!("{minutes}:{secs:02}") }
}
fn escape_html(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        match ch { '&' => out.push_str("&amp;"), '<' => out.push_str("&lt;"), '>' => out.push_str("&gt;"), '"' => out.push_str("&quot;"), '\'' => out.push_str("&#39;"), c => out.push(c) }
    }
    out
}
fn find_track(value: &str) -> Option<Json> {
    state().tracks.iter().find(|track| key(track) == value || field(track, "id") == value)
        .or_else(|| state().saved.iter().find(|track| key(track) == value || field(track, "id") == value))
        .or_else(|| state().queue.iter().find(|track| key(track) == value || field(track, "id") == value))
        .cloned()
}
fn current_key() -> String { key(&state().current) }

fn play_track(track: Json) { play_track_at(track, 0.0); }
fn play_track_at(track: Json, start: f64) {
    if track.is_null() { return; }
    let previous_key = current_key();
    let source = field(&track, "source");
    if source == "youtube" {
        let id = field(&track, "youtubeId");
        if !id.is_empty() { unsafe { host_play(parts_ptr(&id), id.len() as i32, 1, start); } }
    } else {
        let url = if source == "studio" { format!("/api/studio-wav?id={}", field(&track, "id")) } else { field(&track, "streamUrl") };
        if !url.is_empty() { unsafe { host_play(parts_ptr(&url), url.len() as i32, 0, start); } }
    }
    if previous_key != key(&track) { fetch_lyrics(&track); }
    state().current = track; state().playing = true;
    render_current(); render_tracks(); render_queue();
    party_action("play", "");
}

fn fetch_lyrics(track: &Json) {
    let url = format!("/api/lyrics?title={}&artist={}", encode(&title(track)), encode(&artist(track)));
    start_fetch(url, "GET", "", 12);
}
fn parts_ptr(value: &str) -> i32 { value.as_ptr() as i32 }
fn toggle_playback() {
    let actually_playing = unsafe { host_playing() } != 0;
    if actually_playing { unsafe { host_pause(); } state().playing = false; }
    else {
        let position = unsafe { host_position() }; let total = unsafe { host_duration() };
        let start = if total > 0.0 && position >= total { 0.0 } else { position };
        let track = state().current.clone();
        if !track.is_null() { play_track_at(track, start); } else { return; }
    }
    render_current();
    if actually_playing { party_action("pause", ""); }
}
fn playback_failed() {
    let current_source = field(&state().current, "source");
    if current_source == "studio" || current_source == "local" {
        state().playing = false; render_playback_state();
        toast("This audio could not be loaded. Try another track.");
        return;
    }
    let fallback = state().tracks.iter().find(|track| field(track, "source") == "studio").cloned();
    if let Some(track) = fallback {
        toast(if current_source == "youtube" { "YouTube is unavailable here. Playing Opal Studio audio instead." } else { "The remote stream is unavailable here. Playing Opal Studio audio instead." });
        play_track(track);
    } else {
        state().playing = false; render_playback_state();
        toast("Audio is unavailable right now. Try another track.");
    }
}

fn step(direction: i32) {
    if direction > 0 && !state().queue.is_empty() {
        let next = state().queue.remove(0);
        play_track(next);
        render_queue();
        return;
    }
    let tracks = state().tracks.clone();
    if tracks.is_empty() { return; }
    let current = current_key();
    let index = tracks.iter().position(|track| key(track) == current).unwrap_or(0);
    let next = if direction > 0 { (index + 1) % tracks.len() } else { (index + tracks.len() - 1) % tracks.len() };
    play_track(tracks[next].clone());
}
fn enqueue(value: &str) {
    let track = if value.is_empty() { state().current.clone() } else { find_track(value).unwrap_or(Json::Null) };
    if !track.is_null() && !state().queue.iter().any(|item| key(item) == key(&track)) { state().queue.push(track); }
    render_queue(); toast("Added to queue");
}
fn toggle_saved() {
    let track = state().current.clone(); if track.is_null() { return; }
    let track_key = key(&track);
    if let Some(index) = state().saved.iter().position(|item| key(item) == track_key) { state().saved.remove(index); toast("Removed from your library"); }
    else { state().saved.push(track); toast("Saved to your library"); }
    storage_set("opal_rust_saved", &Json::Array(state().saved.clone()).stringify()); render_library(); render_current();
}

fn start_fetch(url: String, method: &str, body: &str, kind: i32) {
    let id = unsafe { host_fetch(parts_ptr(&url), url.len() as i32, parts_ptr(method), method.len() as i32, parts_ptr(body), body.len() as i32) };
    state().pending.push(Pending { id, kind });
}

fn party_action(action: &str, value: &str) {
    if state().party_code.is_empty() || state().applying_party { return; }
    let position = unsafe { host_position() };
    let display_name = if state().user.is_empty() { String::from("Guest") } else { state().user.clone() };
    let mut fields = vec![
        ("code", Json::string(state().party_code.clone())),
        ("action", Json::string(action)), ("memberId", Json::string(state().party_member.clone())),
        ("name", Json::string(display_name)), ("track", state().current.clone()),
        ("position", Json::Number(position)),
    ];
    if action == "chat" { fields.push(("message", Json::string(value))); }
    else { fields.push(("value", Json::string(value))); }
    let body = Json::object(fields).stringify();
    start_fetch(String::from("/api/parties/action"), "POST", &body, 14);
}

fn poll_party() {
    if state().party_code.is_empty() || state().party_poll_pending { return; }
    state().party_poll_pending = true;
    let url = format!("/api/parties/state?code={}", encode(&state().party_code));
    start_fetch(url, "GET", "", 15);
}

fn apply_party(party: Json) {
    let revision = party.get("revision").and_then(Json::as_f64).unwrap_or(0.0) as u64;
    let playback = party.get("playback").cloned().unwrap_or(Json::Null);
    let remote_track = playback.get("track").cloned().unwrap_or(Json::Null);
    let remote_position = playback.get("position").and_then(Json::as_f64).unwrap_or(0.0);
    let remote_playing = playback.get("playing").and_then(Json::as_bool).unwrap_or(false);
    let remote_key = key(&remote_track); let current_key = current_key();
    state().applying_party = true;
    if !remote_track.is_null() {
        if remote_key != current_key || (remote_playing && unsafe { host_playing() } == 0) {
            play_track_at(remote_track.clone(), remote_position);
        } else if (remote_position - unsafe { host_position() }).abs() > 2.0 {
            unsafe { host_seek(remote_position); }
        }
        if !remote_playing { unsafe { host_pause(); } state().playing = false; }
    }
    state().applying_party = false;
    state().party_revision = revision;
    render_party(&party);
}

fn search(query: &str) {
    let query = query.trim(); if query.is_empty() { return; }
    state().query = query.to_string(); state().search_results.clear();
    let endpoint = if state().view == "youtube" { "/api/yt-search" } else { "/api/music-search" };
    start_fetch(format!("{endpoint}?q={}", encode(query)), "GET", "", 1);
    set_text("shelf-heading", "Search results"); set_text("shelf-sub", &format!("Results for {query}"));
    toast(&format!("Searching for {query}"));
}
fn encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') { out.push(byte as char); }
        else { out.push_str(&format!("%{byte:02X}")); }
    }
    out
}

fn render_playback_state() {
    let icon = if state().playing { "pause" } else { "play_arrow" };
    set_text("play-pause-icon", icon); set_text("compact-play-icon", icon); set_text("mini-play-icon", icon);
    set_text("space-play-icon", icon); set_text("popup-play-icon", icon);
    set_text("bg-play-text", if state().playing { "Pause" } else { "Play" });
}

fn render_current() {
    let track = state().current.clone(); if track.is_null() { return; }
    let title = title(&track); let artist = artist(&track); let cover = cover(&track);
    set_text("hero-title", &title); set_text("hero-artist", &format!("{} · {}", artist, field(&track, "album")));
    set_text("compact-title", &title); set_text("compact-artist", &artist);
    set_text("mini-title", &title); set_text("mini-artist", &artist); set_text("popup-title", &title); set_text("popup-artist", &artist);
    set_text("space-title", &title); set_text("space-artist", &artist);
    set_attr("hero-cover", "src", &cover); set_attr("compact-cover", "src", &cover); set_attr("mini-cover", "src", &cover);
    set_attr("popup-cover", "src", &cover); set_attr("space-cover", "src", &cover); set_attr("disco-cover", "src", &cover); set_attr("disco-bg-art", "src", &cover);
    set_attr("ambient-art-bg", "src", &cover); set_attr("hero-aura-a", "src", &cover);
    set_text("time-total", &format_time(duration(&track))); set_text("space-time-tot", &format_time(duration(&track)));
    render_playback_state();
    set_text("source-badge-text", &source_label(&track)); set_text("hero-quality-text", &quality_label(&track));
    set_text("like-icon", if state().saved.iter().any(|item| key(item) == key(&track)) { "favorite" } else { "favorite_border" });
    set_text("mini-like-icon", if state().saved.iter().any(|item| key(item) == key(&track)) { "favorite" } else { "favorite_border" });
    set_text("queue-count", &state().queue.len().to_string());
    let volume_value = ((state().volume * 100.0) as i32).to_string();
    set_attr("volume-slider", "value", &volume_value); set_attr("mini-vol-slider", "value", &volume_value);
    set_text("volume-icon", if state().muted { "volume_off" } else { "volume_up" }); set_text("mini-vol-icon", if state().muted { "volume_off" } else { "volume_up" });
    show("yt-frame-wrap", field(&track, "source") == "youtube" && state().view == "youtube");
}
fn source_label(track: &Json) -> String {
    match field(track, "source").as_str() {
        "studio" => String::from("Studio · WAV"), "stream" => String::from("Full stream"),
        "preview" => String::from("30s Preview"), "youtube" => if field(track, "isLive") == "true" { String::from("Live Radio") } else { String::from("YouTube") },
        "local" => String::from("My File"), _ => String::from("Audio"),
    }
}
fn quality_label(track: &Json) -> String {
    match field(track, "source").as_str() {
        "studio" => String::from("WAV · Lossless"), "stream" if field(track, "isFlac") == "true" => String::from("FLAC · Lossless"),
        "stream" => String::from("Full stream"), "preview" => String::from("AAC · 30s preview"),
        "youtube" => String::from("YouTube · Opus/AAC"), "local" => String::from("Local audio"), _ => String::from("Audio"),
    }
}

fn render_tracks() {
    let mut tracks = if state().search_results.is_empty() { state().tracks.clone() } else { state().search_results.clone() };
    if !state().filter.is_empty() && state().filter != "all" {
        tracks.retain(|track| match state().filter.as_str() {
            "songs" => field(track, "source") != "local",
            "downloadable" => field(track, "source") == "studio",
            "flac" => field(track, "isFlac") == "true" || field(track, "source") == "flac-album",
            "youtube" => field(track, "source") == "youtube",
            "local" => field(track, "source") == "local",
            _ => {
                let genre = state().filter.to_ascii_lowercase();
                format!("{} {} {}", field(track, "genre"), title(track), artist(track)).to_ascii_lowercase().contains(&genre)
            },
        });
    }
    if state().view == "studio" { tracks.retain(|track| field(track, "source") == "studio"); }
    if state().view == "myfiles" { tracks.retain(|track| field(track, "source") == "local"); }
    tracks.truncate(48);
    let mut html = String::new();
    for track in tracks {
        let track_key = key(&track); let current = track_key == current_key();
        let duration_label = if field(&track, "isLive") == "true" { String::from("LIVE") } else if duration(&track) > 0.0 { format_time(duration(&track)) } else { String::from("Stream") };
        html.push_str(&format!("<article class=\"track-card glass-panel{}\" data-opal-action=\"play\" data-value=\"{}\"><div class=\"card-art-wrap\"><img class=\"art-main\" src=\"{}\" alt=\"{}\" loading=\"lazy\"><div class=\"card-badge-row\"><span class=\"card-source-chip\">{}</span><span class=\"card-quality-badge\">{}</span></div><button class=\"card-play-fab\" aria-label=\"Play\"><span class=\"material-symbols-rounded\">{}</span></button></div><div class=\"card-meta\"><h3 class=\"card-title\">{}</h3><p class=\"card-artist\">{}</p></div><div class=\"card-footer-actions\"><span class=\"card-dur\">{}</span><div class=\"card-mini-btns\"><button class=\"icon-btn subtle\" data-opal-action=\"save\" data-value=\"{}\" title=\"Save\"><span class=\"material-symbols-rounded\">favorite_border</span></button><button class=\"icon-btn subtle\" data-opal-action=\"queue\" data-value=\"{}\" title=\"Queue\"><span class=\"material-symbols-rounded\">playlist_add</span></button><button class=\"icon-btn subtle\" data-opal-action=\"download\" data-value=\"{}\" title=\"Options\"><span class=\"material-symbols-rounded\">download</span></button></div></div></article>", if current { " current" } else { "" }, escape_html(&track_key), escape_html(&cover(&track)), escape_html(&title(&track)), escape_html(&source_label(&track)), escape_html(&quality_label(&track)), if current && state().playing { "pause" } else { "play_arrow" }, escape_html(&title(&track)), escape_html(&artist(&track)), duration_label, escape_html(&track_key), escape_html(&track_key), escape_html(&track_key)));
    }
    if html.is_empty() { html = String::from("<p class=\"discover-empty\">No tracks here yet. Search for music or choose another view.</p>"); }
    set_html("track-grid", &html);
}

fn render_queue() {
    set_text("queue-count", &state().queue.len().to_string());
    let mut html = String::new();
    for (index, track) in state().queue.iter().enumerate() {
        if !state().queue_filter.is_empty() && !title(track).to_ascii_lowercase().contains(&state().queue_filter) && !artist(track).to_ascii_lowercase().contains(&state().queue_filter) { continue; }
        html.push_str(&format!("<div class=\"queue-item\" data-opal-action=\"play\" data-value=\"{}\"><img src=\"{}\" alt=\"\"><div><strong>{}</strong><span>{}</span></div><span>{}</span><button class=\"icon-btn subtle\" data-opal-action=\"dequeue\" data-value=\"{}\">×</button></div>", escape_html(&key(track)), escape_html(&cover(track)), escape_html(&title(track)), escape_html(&artist(track)), format_time(duration(track)), index));
    }
    if html.is_empty() { html = String::from("<p class=\"discover-empty\">Your queue is empty. Tap + on any song.</p>"); }
    set_html("queue-list", &html);
}

fn render_library() {
    let mut html = String::from("<h3>Saved tracks</h3><div class=\"track-grid\" id=\"saved-grid\">");
    for track in &state().saved {
        html.push_str(&format!("<article class=\"track-card glass-panel\" data-opal-action=\"play\" data-value=\"{}\"><div class=\"card-art-wrap\"><img class=\"art-main\" src=\"{}\" alt=\"\"></div><div class=\"card-meta\"><h3 class=\"card-title\">{}</h3><p class=\"card-artist\">{}</p></div></article>", escape_html(&key(track)), escape_html(&cover(track)), escape_html(&title(track)), escape_html(&artist(track))));
    }
    html.push_str("</div><h3>Playlists</h3>");
    for (index, playlist) in state().playlists.iter().enumerate() {
        let count = playlist_tracks(playlist).len();
        html.push_str(&format!("<div class=\"queue-item\" data-opal-action=\"play-playlist\" data-value=\"{index}\"><div><strong>{}</strong><span>{} tracks · tap to play</span></div><span>▶</span></div>", escape_html(&field(playlist, "name")), count));
    }
    if state().saved.is_empty() && state().playlists.is_empty() { html.push_str("<p class=\"discover-empty\">Sign in or save a track to start your library.</p>"); }
    set_html("library-content", &html);
}

fn playlist_tracks(playlist: &Json) -> Vec<Json> {
    playlist.get("tracks").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default()
}

fn open_playlist_modal(value: &str) {
    let track = if value.is_empty() { state().current.clone() } else { find_track(value).unwrap_or(Json::Null) };
    if track.is_null() { toast("Play a track first"); return; }
    let track_key = key(&track);
    let mut html = format!("<h3>Add {} to a playlist</h3>", escape_html(&title(&track)));
    if state().playlists.is_empty() {
        html.push_str("<p class=\"discover-empty\">Create a playlist in Your Library first.</p>");
    } else {
        for (index, playlist) in state().playlists.iter().enumerate() {
            html.push_str(&format!("<button class=\"queue-item\" data-opal-action=\"playlist-add\" data-value=\"{index}|{}\"><strong>{}</strong><span>{} tracks</span></button>", escape_html(&track_key), escape_html(&field(playlist, "name")), playlist_tracks(playlist).len()));
        }
    }
    set_html("playlist-modal-body", &html); show("playlist-modal", true);
}

fn add_to_playlist(value: &str) {
    let Some((index, track_key)) = value.split_once('|') else { return; };
    let Ok(index) = index.parse::<usize>() else { return; };
    let Some(track) = find_track(track_key) else { return; };
    if index >= state().playlists.len() { return; }
    let mut tracks = playlist_tracks(&state().playlists[index]);
    if !tracks.iter().any(|item| key(item) == key(&track)) { tracks.push(track); }
    if let Json::Object(entries) = &mut state().playlists[index] {
        if let Some((_, value)) = entries.iter_mut().find(|(name, _)| name == "tracks") { *value = Json::Array(tracks); }
    }
    storage_set("opal_rust_playlists", &Json::Array(state().playlists.clone()).stringify());
    render_library(); show("playlist-modal", false); toast("Added to playlist");
}

fn play_playlist(value: &str) {
    let Ok(index) = value.parse::<usize>() else { return; };
    if index >= state().playlists.len() { return; }
    let tracks = playlist_tracks(&state().playlists[index]);
    if tracks.is_empty() { toast("This playlist is empty"); return; }
    state().queue = tracks.iter().skip(1).cloned().collect();
    play_track(tracks[0].clone()); render_queue();
}

fn render_for_you() {
    let tracks = if state().for_you.is_empty() { state().tracks.iter().skip(1).take(6).cloned().collect::<Vec<_>>() } else { state().for_you.clone() };
    let mut html = String::new();
    for track in tracks {
        html.push_str(&format!("<div class=\"queue-item\" data-opal-action=\"play\" data-value=\"{}\"><img src=\"{}\" alt=\"\"><div><strong>{}</strong><span>{}</span></div></div>", escape_html(&key(&track)), escape_html(&cover(&track)), escape_html(&title(&track)), escape_html(&artist(&track))));
    }
    set_html("for-you-list", &html);
    set_html("for-you-taste-chips", "<span class=\"taste-chip\">Your taste</span><span class=\"taste-chip\">Fresh finds</span>");
}

fn render_albums() {
    let mut html = String::new();
    for album in &state().albums {
        html.push_str(&format!("<article class=\"album-card glass-panel\" data-opal-action=\"album\" data-value=\"{}\"><div class=\"album-card-art-wrap\"><img src=\"{}\" alt=\"\"></div><h3>{}</h3><p>{}</p></article>", escape_html(&field(album, "albumId")), escape_html(&field(album, "cover")), escape_html(&field(album, "title")), escape_html(&field(album, "artist"))));
    }
    set_html("albums-row", &html); show("albums-showcase", !state().albums.is_empty());
}

fn render_editorial() {
    let definitions = [
        ("indian-hiphop", "Desi Hip-Hop", "/assets/solar-amber.jpg"), ("desi-bars", "South Asian Bars", "/assets/rose-quartz.jpg"),
        ("south-india", "South India Hits", "/assets/midnight-jade.jpg"), ("afrobeats-heat", "Afrobeats Heat", "/assets/sage-mist.jpg"),
        ("todays-hits", "Today's Top Hits", "/assets/ocean-glass.jpg"), ("chill-hits", "Chill Hits", "/assets/rose-quartz.jpg"),
    ];
    let mut html = String::new();
    for (id, name, image) in definitions { html.push_str(&format!("<button class=\"editorial-card glass-panel\" data-opal-action=\"editorial\" data-value=\"{id}\"><img src=\"{image}\" alt=\"\"><strong>{name}</strong></button>")); }
    set_html("editorial-playlists-grid", &html); show("editorial-playlists-section", true);
}

fn render_genres() {
    let genres = ["All", "Lo-Fi", "Hindi", "Indie / Pop", "K-Pop", "Electronic", "House", "Jazz & Acoustic", "Classical", "Ambient"];
    let mut html = String::new();
    for genre in genres { html.push_str(&format!("<button class=\"genre-pill\" data-opal-action=\"genre\" data-value=\"{}\">{}</button>", escape_html(genre), escape_html(genre))); }
    set_html("genre-strip", &html);
}

fn render_lyrics() {
    let lyrics = state().lyrics.clone();
    let lines = lyrics.get("lines").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
    if !lines.is_empty() {
        let position = unsafe { host_position() }; let mut current = 0;
        for (index, line) in lines.iter().enumerate() { if line.get("t").and_then(Json::as_f64).unwrap_or(0.0) <= position { current = index; } }
        let text = lines[current].get("text").and_then(Json::as_str).unwrap_or("");
        let next = lines.get(current + 1).and_then(|line| line.get("text")).and_then(Json::as_str).unwrap_or("");
        set_html("hero-lyrics-panel", &format!("<p class=\"lyric-line active\">{}</p>{}", escape_html(text), if next.is_empty() { String::new() } else { format!("<p class=\"lyric-line\">{}</p>", escape_html(next)) }));
        set_text("topbar-np-lyric-cur", text);
        set_text("topbar-np-lyric-next", next);
        set_text("disco-lyric-line", text);
        set_text("space-lyrics-panel", text);
        show("sync-status-badge", true);
        return;
    }
    let plain = lyrics.get("plainLines").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
    if plain.is_empty() {
        set_html("hero-lyrics-panel", "<p class=\"lyric-empty\">Synced lyrics load here automatically.</p>");
        set_text("disco-lyric-line", "");
        show("sync-status-badge", false);
        return;
    }
    let position = unsafe { host_position() }; let total = unsafe { host_duration() };
    let index = if total > 0.0 { (((position / total) * plain.len() as f64) as usize).min(plain.len() - 1) } else { 0 };
    let text = plain[index].as_str().unwrap_or("");
    set_html("hero-lyrics-panel", &format!("<p class=\"lyric-line active\">{}</p>", escape_html(text)));
    set_text("topbar-np-lyric-cur", text);
    set_text("disco-lyric-line", text);
    set_text("space-lyrics-panel", text);
}

fn render_all() { render_current(); render_tracks(); render_queue(); render_library(); render_for_you(); render_albums(); render_editorial(); render_genres(); render_lyrics(); }

#[no_mangle]
pub extern "C" fn opal_init() -> i32 {
    let catalog = Json::parse(CATALOG).unwrap_or(Json::Null);
    state().tracks = catalog.get("tracks").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
    state().current = state().tracks.first().cloned().unwrap_or(Json::Null);
    state().queue = state().tracks.iter().skip(1).take(13).cloned().collect();
    state().view = String::from("listen"); state().filter = String::from("all"); state().viz = String::from("bars");
    state().stage_mode = String::from("both"); state().layout = String::from("classic");
    if let Ok(saved) = Json::parse(&storage_get("opal_rust_saved")) { state().saved = saved.as_array().map(|v| v.to_vec()).unwrap_or_default(); }
    if let Ok(playlists) = Json::parse(&storage_get("opal_rust_playlists")) { state().playlists = playlists.as_array().map(|v| v.to_vec()).unwrap_or_default(); }
    let saved_volume = storage_get("opal_rust_volume").parse::<f64>().unwrap_or(78.0) / 100.0;
    state().volume = saved_volume.clamp(0.0, 1.0); state().last_volume = state().volume;
    state().dark = storage_get("opal_rust_dark") != "light"; root_attr("data-theme", if state().dark { "dark" } else { "light" });
    render_all();
    let initial_track = state().current.clone(); fetch_lyrics(&initial_track);
    if state().view == "listen" { start_fetch(String::from("/api/for-you?seedArtist=Eminem"), "GET", "", 2); }
    let saved_party = storage_get("opal_rust_party"); let saved_member = storage_get("opal_rust_party_member");
    state().party_member = saved_member.clone();
    if saved_party.len() == 6 && !saved_member.is_empty() { join_party(&saved_party); }
    1
}

#[no_mangle]
pub extern "C" fn opal_tick() {
    state().tick = state().tick.wrapping_add(1);
    let position = unsafe { host_position() }; let total = unsafe { host_duration() };
    let shown_total = if total > 0.0 { total } else { duration(&state().current) };
    set_text("time-current", &format_time(position)); set_text("space-time-cur", &format_time(position)); set_text("mini-time", &format_time(position));
    let fraction = if shown_total > 0.0 { (position / shown_total).clamp(0.0, 1.0) } else { 0.0 };
    let progress_value = ((fraction * 100.0) as i32).to_string();
    set_attr("wavy-scrubber", "aria-valuenow", &progress_value); set_attr("mini-progress-fill", "style", &format!("width:{:.1}%", fraction * 100.0));
    set_attr("space-scrubber-fill", "style", &format!("width:{:.1}%", fraction * 100.0)); set_attr("popup-progress-fill", "style", &format!("width:{:.1}%", fraction * 100.0));
    let playing = unsafe { host_playing() } != 0;
    if playing != state().playing { state().playing = playing; render_playback_state(); }
    if state().tick % 3 == 0 { render_lyrics(); }
    if state().tick % 5 == 0 { poll_party(); }
    draw_visualizer();
}

fn draw_visualizer() {
    canvas_target("spectrum-canvas");
    unsafe { host_canvas_clear(); }
    let color = "#4dd0e1";
    match state().viz.as_str() {
        "orb" | "galaxy" | "space" | "earth" | "milkyway" | "wormhole" | "supernova" => {
            for index in 0..5 { let radius = 12.0 + index as f64 * 8.0 + (state().tick % 20) as f64; unsafe { host_canvas_circle(280.0, 48.0, radius, parts_ptr(color), color.len() as i32); } }
        }
        "wave" | "mirror" | "helix" | "aurora" => {
            for index in 0..32 { let x = index as f64 * 17.5; let y = 48.0 + ((state().tick + index as u64 * 7) % 24) as f64 - 12.0; unsafe { host_canvas_line(x, y, x + 17.5, 48.0 - ((state().tick + index as u64 * 7) % 24) as f64 + 12.0, parts_ptr(color), color.len() as i32); } }
        }
        _ => {
            for index in 0..32 { let height = if state().playing { 8.0 + ((state().tick * 3 + index as u64 * 17) % 70) as f64 } else { 4.0 }; unsafe { host_canvas_rect(index as f64 * 17.5 + 2.0, 92.0 - height, 11.0, height, parts_ptr(color), color.len() as i32); } }
        }
    }
    if is_visible("disco-fullscreen") { canvas_target("disco-canvas"); draw_disco(); }
    if is_visible("space-fullscreen") { canvas_target("space-viz-canvas"); draw_disco(); }
    canvas_target("spectrum-canvas");
}

fn draw_disco() {
    let colors = ["#ff4fd8", "#4dd0e1", "#f6c987"];
    let color = colors[(state().tick as usize) % colors.len()];
    for index in 0..10 {
        let radius = 18.0 + index as f64 * 15.0 + (state().tick % 30) as f64;
        unsafe { host_canvas_circle(280.0, 160.0, radius, parts_ptr(color), color.len() as i32); }
    }
    for index in 0..18 {
        let x = ((index * 37 + state().tick as usize * 3) % 560) as f64;
        let y = ((index * 61 + state().tick as usize * 5) % 320) as f64;
        unsafe { host_canvas_line(x, y, 560.0 - x, 320.0 - y, parts_ptr(color), color.len() as i32); }
    }
}

fn open_get_app() {
    let html = "<h3>Take Opal with you</h3><p>Install the web app, open a standalone desktop window, or use the Android package.</p><div class=\"utility-actions\"><a class=\"pill-btn primary-filled\" href=\"/api/desktop-launcher?platform=mac\">Mac launcher</a><a class=\"pill-btn glass-chip\" href=\"/api/desktop-launcher?platform=windows\">Windows launcher</a><a class=\"pill-btn glass-chip\" href=\"/api/desktop-launcher?platform=linux\">Linux launcher</a><a class=\"pill-btn glass-chip\" href=\"/downloads/Opal-Music.apk\">Android APK</a></div><p><button class=\"pill-btn primary-tonal\" data-opal-action=\"install\">Install web app</button></p>";
    set_html("get-app-modal-body", html); show("get-app-modal", true);
}

fn random_index(length: usize) -> usize {
    if length == 0 { return 0; }
    (unsafe { host_call(OP_RANDOM, 0, 0, 0, 0, 0, 0) } as usize) % length
}

fn shuffle_queue() {
    for index in (1..state().queue.len()).rev() {
        let other = random_index(index + 1);
        state().queue.swap(index, other);
    }
    render_queue(); toast("Queue shuffled");
}

fn random_mix() {
    let catalog = state().tracks.clone();
    if catalog.is_empty() { return; }
    for _ in 0..12 {
        let track = catalog[random_index(catalog.len())].clone();
        if !state().queue.iter().any(|item| key(item) == key(&track)) { state().queue.push(track); }
    }
    render_queue(); toast("Added a random mix");
}

fn similar_mix() {
    let current = state().current.clone();
    let artist_name = artist(&current).to_ascii_lowercase();
    let genre_name = field(&current, "genre").to_ascii_lowercase();
    let catalog = state().tracks.clone();
    let mut added = 0;
    for track in catalog {
        if added >= 5 { break; }
        if key(&track) == key(&current) { continue; }
        if artist(&track).to_ascii_lowercase() == artist_name || field(&track, "genre").to_ascii_lowercase() == genre_name {
            if !state().queue.iter().any(|item| key(item) == key(&track)) { state().queue.push(track); added += 1; }
        }
    }
    render_queue(); toast("Added similar tracks");
}

fn for_you_mix() {
    let tracks = if state().for_you.is_empty() { state().tracks.iter().skip(1).take(6).cloned().collect::<Vec<_>>() } else { state().for_you.clone() };
    if tracks.is_empty() { return; }
    state().queue = tracks.iter().skip(1).cloned().collect();
    play_track(tracks[0].clone()); render_queue(); toast("Playing your mix");
}

fn toggle_mute() {
    if state().muted {
        state().muted = false; state().volume = state().last_volume.max(0.01);
    } else {
        state().last_volume = state().volume.max(0.01); state().muted = true; state().volume = 0.0;
    }
    unsafe { host_volume(state().volume); }
    let value = ((state().volume * 100.0) as i32).to_string();
    set_attr("volume-slider", "value", &value); set_attr("mini-vol-slider", "value", &value);
    set_text("volume-icon", if state().muted { "volume_off" } else { "volume_up" });
    set_text("mini-vol-icon", if state().muted { "volume_off" } else { "volume_up" });
}

#[no_mangle]
pub extern "C" fn opal_dispatch(action_pointer: i32, action_length: i32, value_pointer: i32, value_length: i32) {
    let action = copy_bytes(action_pointer, action_length); let value = copy_bytes(value_pointer, value_length);
    match action.as_str() {
        "play" => if let Some(track) = find_track(&value) { play_track(track); },
        "toggle" => toggle_playback(), "next" => step(1), "previous" => step(-1),
        "playback-failed" => playback_failed(),
        "playback-paused" => { state().playing = false; render_playback_state(); },
        "ended" => { if state().loop_enabled { play_track_at(state().current.clone(), 0.0); } else { step(1); } },
        "loop" => { state().loop_enabled = !state().loop_enabled; class("loop-btn", "active", state().loop_enabled); class("mini-loop-btn", "active", state().loop_enabled); class("space-loop-btn", "active", state().loop_enabled); toast(if state().loop_enabled { "Loop on" } else { "Loop off" }); },
        "shuffle" => shuffle_queue(), "random-mix" => random_mix(), "similar-mix" => similar_mix(), "for-you-mix" => for_you_mix(),
        "mute" => toggle_mute(),
        "seek" => { let position = value.parse::<f64>().unwrap_or(0.0); unsafe { host_seek(position); } party_action("seek", &value); },
        "volume" => { let volume = (value.parse::<f64>().unwrap_or(78.0) / 100.0).clamp(0.0, 1.0); state().volume = volume; state().muted = volume == 0.0; if volume > 0.0 { state().last_volume = volume; } unsafe { host_volume(volume); } set_text("volume-icon", if state().muted { "volume_off" } else { "volume_up" }); storage_set("opal_rust_volume", &value); },
        "queue" => enqueue(&value),
        "queue-all" => { state().queue.extend(state().tracks.iter().take(24).cloned()); render_queue(); toast("Queued the visible catalog"); },
        "clear-queue" => { state().queue.clear(); render_queue(); },
        "queue-filter" => { state().queue_filter = value.to_ascii_lowercase(); render_queue(); },
        "dequeue" => { if let Ok(index) = value.parse::<usize>() { if index < state().queue.len() { state().queue.remove(index); } } render_queue(); },
        "save" => { if !value.is_empty() { if let Some(track) = find_track(&value) { state().current = track; } } toggle_saved(); },
        "search" => search(&value),
        "view" => change_view(&value),
        "layout" => { state().layout = value.clone(); set_attr("hero-btn-deck", "data-btn-layout", &value); set_attr("space-fullscreen", "data-layout", &value); storage_set("opal_rust_layout", &value); },
        "layout-cycle" => { let modes = ["classic", "compact", "split"]; let index = modes.iter().position(|mode| *mode == state().layout).unwrap_or(0); let next = modes[(index + 1) % modes.len()]; set_attr("hero-btn-deck", "data-btn-layout", next); set_attr("space-fullscreen", "data-layout", next); state().layout = String::from(next); },
        "stage-cycle" => { let modes = ["both", "viz", "lyrics"]; let index = modes.iter().position(|mode| *mode == state().stage_mode).unwrap_or(0); let next = modes[(index + 1) % modes.len()]; set_attr("spectrum-wrap", "data-stage-mode", next); set_attr("space-fullscreen", "data-stage-mode", next); state().stage_mode = String::from(next); },
        "auto-radio" => { state().auto_radio = !state().auto_radio; class("auto-radio-btn", "active", state().auto_radio); toast(if state().auto_radio { "Auto queue on" } else { "Auto queue off" }); },
        "yt-mode" => { set_attr("yt-frame-wrap", "data-yt-mode", &value); set_text("yt-frame-mode", if value == "video" { "Video on stage" } else { "Official Audio Stream" }); show("yt-frame-wrap", true); },
        "install" => open_get_app(),
        "rgb" => { let enabled = !is_visible("rgb-ambient-layer"); show("rgb-ambient-layer", enabled); class("rgb-toggle-btn", "active", enabled); root_attr("data-rgb", if enabled { "on" } else { "off" }); },
        "viz-cycle" => { let modes = ["bars", "orb", "wave", "galaxy", "space", "earth", "milkyway", "wormhole", "supernova", "helix", "aurora", "mirror"]; let index = modes.iter().position(|mode| *mode == state().viz).unwrap_or(0); state().viz = String::from(modes[(index + 1) % modes.len()]); },
        "disco-mode" => set_attr("disco-fullscreen", "data-disco-mode", &value),
        "disco-lyrics" => { let visible = !is_visible("disco-lyric-line"); show("disco-lyric-line", visible); },
        "popup" => show("floating-popup-player", true), "close-popup" => show("floating-popup-player", false),
        "fullscreen" => show("space-fullscreen", true),
        "play-full" => {
            let track = state().current.clone(); let url = if field(&track, "source") == "youtube" { format!("https://www.youtube.com/watch?v={}", field(&track, "youtubeId")) } else { field(&track, "streamUrl") };
            if !url.is_empty() { host1(OP_OPEN, &url); }
        },
        "add-to-playlist" => open_playlist_modal(&value), "playlist-add" => add_to_playlist(&value), "play-playlist" => play_playlist(&value),
        "party-activity" => party_action("activity", &value),
        "reaction" => party_action("reaction", &value),
        "filter" => { state().filter = value; render_tracks(); },
        "genre" => { state().filter = value; state().search_results.clear(); render_tracks(); },
        "theme" => { state().dark = !state().dark; root_attr("data-theme", if state().dark { "dark" } else { "light" }); storage_set("opal_rust_dark", if state().dark { "dark" } else { "light" }); },
        "gfx" => { root_attr("data-gfx", &value); storage_set("opal_gfx_tier", &value); },
        "surface" => { root_attr("data-surface", &value); storage_set("opal_surface_style_v1", &value); },
        "viz" => { state().viz = value; },
        "stage" => { set_attr("spectrum-wrap", "data-stage-mode", &value); set_attr("space-fullscreen", "data-stage-mode", &value); },
        "disco" => { let visible = !is_visible("disco-fullscreen"); show("disco-fullscreen", visible); },
        "close-modal" => show(&value, false),
        "open-modal" => { if value == "get-app-modal" { open_get_app(); } else { show(&value, true); } },
        "premium" => unsafe { host_call(OP_OPEN, parts_ptr(&value), value.len() as i32, 0, 0, 0, 0); },
        "copy" => { host1(OP_COPY, &value); toast("Copied"); },
        "auth" => { host1(OP_AUTH, &value); },
        "party-create" => create_party(&value), "party-join" => join_party(&value), "party-leave" => leave_party(),
        "chat" => { party_action("chat", &value); set_attr("party-chat-input", "value", ""); },
        "download" => open_download(&value),
        "editorial" => start_fetch(format!("/api/editorial-playlist?id={}", encode(&value)), "GET", "", 6),
        "album" => start_fetch(format!("/api/album-tracks?id={}", encode(&value)), "GET", "", 4),
        "for-you-refresh" => start_fetch(String::from("/api/for-you?refresh=1"), "GET", "", 2),
        "premium-unlock" => { let body = format!("{{\"code\":\"{}\"}}", escape_json(&value)); start_fetch(String::from("/api/premium/unlock"), "POST", &body, 10); },
        "premium-request" => { start_fetch(String::from("/api/premium/request"), "POST", &value, 11); },
        "create-playlist" => create_playlist(&value),
        _ => {}
    }
}

fn is_visible(id: &str) -> bool { let visible = unsafe { host_call(OP_DOM_SHOW, parts_ptr(id), id.len() as i32, 2, 0, 0, 0) }; visible != 0 }
fn change_view(view: &str) {
    state().view = view.to_string(); state().search_results.clear();
    for (id, name) in [("tab-listen", "listen"), ("tab-albums", "albums"), ("tab-trending", "trending"), ("tab-flac", "flac"), ("tab-youtube", "youtube"), ("tab-myfiles", "myfiles"), ("tab-studio", "studio"), ("tab-library", "library")] {
        class(id, "active", name == view);
    }
    show("view-listen", view != "library"); show("view-library", view == "library");
    let heading = match view { "albums" => "Albums & latest releases", "trending" => "Top 100 charts", "flac" => "Lossless FLAC discovery", "youtube" => "YouTube music", "myfiles" => "My files", "studio" => "Opal Studio", "library" => "Your library", _ => "Songs, Streams & YouTube Music" };
    set_text("shelf-heading", heading);
    match view {
        "trending" => start_fetch(String::from("/api/top-charts?country=in"), "GET", "", 7),
        "flac" => start_fetch(String::from("/api/flac-search?category=all"), "GET", "", 8),
        "albums" => start_fetch(String::from("/api/latest-releases?country=in"), "GET", "", 9),
        "youtube" => search("lofi hip hop"),
        "studio" | "myfiles" | "listen" => render_tracks(),
        "library" => render_library(),
        _ => render_tracks(),
    }
    render_current();
}
fn render_party(party: &Json) {
    let code = field(party, "code"); let name = field(party, "name");
    state().party_code = code.clone(); state().party_name = name.clone();
    set_text("active-room-code", &code); set_text("active-room-name", &name);
    show("party-active", true); show("party-lobby", false);
    storage_set("opal_rust_party", &code);
    let members = party.get("members").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
    set_text("member-count", &members.len().to_string());
    let mut chips = String::new();
    for member in members {
        chips.push_str(&format!("<span class=\"member-chip\">{}</span>", escape_html(&field(&member, "name"))));
    }
    set_html("member-chips", &chips);
    let messages = party.get("messages").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
    let mut html = String::new();
    for message in messages {
        html.push_str(&format!("<p><strong>{}:</strong> {}</p>", escape_html(&field(&message, "name")), escape_html(&field(&message, "text"))));
    }
    if html.is_empty() { html = String::from("<p class=\"discover-empty\">No messages yet. Say hello!</p>"); }
    set_html("party-messages", &html);
}

fn create_party(name: &str) {
    let host_name = if state().user.is_empty() { String::from("Host") } else { state().user.clone() };
    let body = Json::object(vec![("name", Json::string(if name.trim().is_empty() { "Opal Listening Party" } else { name })), ("hostName", Json::string(host_name))]).stringify();
    start_fetch(String::from("/api/parties"), "POST", &body, 13);
    toast("Creating listening party…");
}

fn join_party(code: &str) {
    let code = code.trim().to_ascii_uppercase();
    if code.len() != 6 { toast("Enter a valid 6-character party code"); return; }
    let member = if state().party_member.is_empty() { storage_get("opal_rust_party_member") } else { state().party_member.clone() };
    let name = if state().user.is_empty() { String::from("Guest") } else { state().user.clone() };
    let body = Json::object(vec![("code", Json::string(code)), ("name", Json::string(name)), ("memberId", Json::string(member))]).stringify();
    start_fetch(String::from("/api/parties/join"), "POST", &body, 13);
    toast("Joining listening party…");
}

fn leave_party() {
    party_action("leave", "");
    state().party_code.clear(); state().party_name.clear(); state().party_member.clear(); state().party_revision = 0;
    storage_set("opal_rust_party", ""); storage_set("opal_rust_party_member", "");
    show("party-active", false); show("party-lobby", true); toast("Left listening party");
}
fn open_download(value: &str) {
    let track = find_track(value).unwrap_or_else(|| state().current.clone()); let id = field(&track, "id");
    let html = format!("<h3>{}</h3><p>{}</p><a class=\"pill-btn primary-filled\" href=\"/api/studio-wav?id={}&download=1\">Download Studio WAV</a>", escape_html(&title(&track)), escape_html(&artist(&track)), encode(&id));
    set_html("download-modal-body", &html); show("download-modal", true);
}
fn create_playlist(name: &str) { if name.trim().is_empty() { return; } state().playlists.push(Json::object(vec![("name", Json::string(name)), ("tracks", Json::Array(Vec::new()))])); storage_set("opal_rust_playlists", &Json::Array(state().playlists.clone()).stringify()); render_library(); toast("Playlist created on this device"); }
fn escape_json(value: &str) -> String { value.replace('\\', "\\\\").replace('"', "\\\"") }

#[no_mangle]
pub extern "C" fn opal_fetch_done(id: i32, status: i32, body_pointer: i32, body_length: i32) {
    let Some(index) = state().pending.iter().position(|pending| pending.id == id) else { return; };
    let pending = state().pending.remove(index); let body = copy_bytes(body_pointer, body_length);
    let data = Json::parse(&body).unwrap_or(Json::Null);
    if status < 200 || status >= 300 {
        if pending.kind == 15 { state().party_poll_pending = false; }
        else if pending.kind == 13 { toast(if field(&data, "error") == "Party not found." { "Party not found. Check the code." } else { "Could not join the party." }); }
        else if pending.kind == 14 { toast("Party update could not be sent"); }
        else if pending.kind == 11 { set_text("paid-msg", if field(&data, "error") == "duplicate_utr" { "This transaction ID was already submitted." } else { "Could not submit. Check the transaction ID, or DM @neeghost for support." }); }
        else if pending.kind == 12 { state().lyrics = Json::Null; render_lyrics(); }
        else { toast("Network error. Please try again."); }
        return;
    }
    match pending.kind {
        1 => {
            let results = data.get("previews").or_else(|| data.get("results")).or_else(|| data.get("fullTracks")).and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
            state().search_results = results.clone(); for track in results { if !state().tracks.iter().any(|item| key(item) == key(&track)) { state().tracks.push(track); } }
            state().albums = data.get("albums").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); render_tracks(); render_albums();
        }
        2 => { state().for_you = data.get("tracks").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); render_for_you(); }
        4 => { let tracks = data.get("tracks").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); state().search_results = tracks.clone(); for track in tracks { state().tracks.push(track); } set_html("album-modal-tracks", "<p>Album tracklist loaded.</p>"); render_tracks(); show("album-modal", true); }
        6 | 7 => { state().search_results = data.get("tracks").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); for track in state().search_results.clone() { state().tracks.push(track); } render_tracks(); show("album-modal", false); }
        8 => { state().albums = data.get("albums").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); state().search_results = data.get("tracks").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); render_albums(); render_tracks(); }
        9 => { state().albums = data.get("albums").and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default(); render_albums(); }
        10 => { if data.get("ok").and_then(Json::as_bool).unwrap_or(false) { if let Some(until) = data.get("premiumUntil") { storage_set("opal_premium_until", &format!("{:.0}", until.as_f64().unwrap_or(0.0))); } set_text("msg", "Premium unlocked for 30 days. Open Opal and enjoy."); toast("Premium unlocked for 30 days"); } else { set_text("msg", "That code did not work. Check it, or DM @neeghost."); toast("That code did not work"); } }
        11 => { let message = if data.get("ok").and_then(Json::as_bool).unwrap_or(false) { "Thank you. After verification, your unlock code will be sent to your email." } else if field(&data, "error") == "duplicate_utr" { "This transaction ID was already submitted." } else { "Could not submit. Check the transaction ID, or DM @neeghost for support." }; set_text("paid-msg", message); }
        12 => { state().lyrics = data; render_lyrics(); }
        13 | 14 | 15 => {
            if pending.kind == 15 { state().party_poll_pending = false; }
            if pending.kind == 13 {
                let member_id = field(&data, "memberId");
                if !member_id.is_empty() { state().party_member = member_id.clone(); storage_set("opal_rust_party_member", &member_id); }
            }
            let party = data.get("party").cloned().unwrap_or(Json::Null);
            if !party.is_null() {
                if state().party_member.is_empty() {
                    if let Some(member) = party.get("members").and_then(Json::as_array).and_then(|members| members.first()) {
                        let member_id = field(member, "id"); state().party_member = member_id.clone(); storage_set("opal_rust_party_member", &member_id);
                    }
                }
                apply_party(party);
            }
        }
        _ => {}
    }
}

#[no_mangle]
pub extern "C" fn opal_local_file(id_pointer: i32, id_length: i32, name_pointer: i32, name_length: i32, url_pointer: i32, url_length: i32, size: i32, autoplay: i32) {
    let supplied_id = copy_bytes(id_pointer, id_length);
    let name = copy_bytes(name_pointer, name_length); let url = copy_bytes(url_pointer, url_length);
    let id = if supplied_id.is_empty() { format!("local-{}-{}-{}", state().tick, name.len(), state().tracks.len()) } else { supplied_id };
    let track = Json::object(vec![
        ("id", Json::string(&id)), ("trackKey", Json::string(&id)), ("source", Json::string("local")), ("title", Json::string(&name)),
        ("artist", Json::string("On your device")), ("album", Json::string("My Files")), ("genre", Json::string("Local")),
        ("cover", Json::string("/assets/ocean-glass.jpg")), ("streamUrl", Json::string(url)), ("duration", Json::Number(0.0)),
        ("fileSizeBytes", Json::Number(size as f64)), ("isDownloadable", Json::Bool(false)), ("isLive", Json::Bool(false)), ("bpm", Json::Number(100.0)),
    ]);
    state().tracks.retain(|item| key(item) != id);
    if autoplay != 0 {
        state().tracks.push(track.clone()); state().queue.push(track.clone()); play_track(track);
    } else {
        state().tracks.push(track); render_tracks();
    }
}

#[no_mangle]
pub extern "C" fn opal_auth_state(uid_pointer: i32, uid_length: i32, email_pointer: i32, email_length: i32, name_pointer: i32, name_length: i32) {
    let uid = copy_bytes(uid_pointer, uid_length); let email = copy_bytes(email_pointer, email_length); let name = copy_bytes(name_pointer, name_length);
    state().user = if uid.is_empty() { String::new() } else { format!("{} ({})", if name.is_empty() { email } else { name }, uid) };
    set_text("auth-btn-label", if state().user.is_empty() { "Sign in" } else { "Account" }); set_text("auth-btn-icon", if state().user.is_empty() { "account_circle" } else { "verified_user" });
    if !state().user.is_empty() { toast("Signed in with Google"); }
}
