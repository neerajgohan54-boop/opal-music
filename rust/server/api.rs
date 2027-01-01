use std::collections::HashMap;
use std::fs;
use std::sync::{Mutex, OnceLock};
use std::thread;

use crate::http::{static_file, url_encode, Request, Response};
use crate::json::Json;
use crate::studio;
use crate::util::*;

const CATALOG: &str = include_str!("../../public/catalog.json");

pub fn handle(request: &Request) -> Response {
    if request.method == "OPTIONS" && request.path.starts_with("/api/premium") {
        return Response::new(204, Vec::new())
            .header("Access-Control-Allow-Origin", "https://neerajgohan54-boop.github.io")
            .header("Access-Control-Allow-Headers", "Content-Type, x-admin-token")
            .header("Access-Control-Allow-Methods", "POST, OPTIONS");
    }
    if !request.path.starts_with("/api/") {
        if let Some(response) = static_file(&request.path) { return response; }
        return static_file("/index.html").unwrap_or_else(|| Response::error(404, "Page not found."));
    }
    route_api(request)
}

fn route_api(request: &Request) -> Response {
    let method = request.method.as_str();
    let path = request.path.as_str();
    match (method, path) {
        ("GET", "/api/health") => Response::json(200, &Json::object(vec![
            ("ok", Json::Bool(true)), ("service", Json::string("opal-music")),
            ("ytSearchConfigured", Json::Bool(std::env::var("YOUTUBE_API_KEY").map(|v| !v.trim().is_empty()).unwrap_or(false))),
            ("inSiteCatalog", Json::Bool(true)), ("runtime", Json::string("rust")),
        ])),
        ("GET", "/api/bootstrap") | ("GET", "/api/catalog") => Response::json(200, &bootstrap()),
        ("GET", "/api/trending") => trending(),
        ("GET", "/api/music-search") => music_search(request),
        ("GET", "/api/album-tracks") => album_tracks(request),
        ("GET", "/api/artwork") => artwork(request),
        ("GET", "/api/lyrics") => lyrics(request),
        ("GET", "/api/for-you") => recommendations(request, false),
        ("GET", "/api/related") => recommendations(request, true),
        ("GET", "/api/flac-search") => flac_search(request),
        ("GET", "/api/flac-tracks") => flac_tracks(request),
        ("GET", "/api/flac-playlists") => flac_playlists(),
        ("GET", "/api/flac-playlist") => flac_playlist(request),
        ("GET", "/api/yt-oembed") => youtube_oembed(request),
        ("GET", "/api/yt-search") => youtube_search(request),
        ("GET", "/api/top-charts") => top_charts(request),
        ("GET", "/api/latest-releases") => latest_releases(request),
        ("GET", "/api/editorial-playlists") => editorial_playlists(),
        ("GET", "/api/editorial-playlist") => editorial_playlist(request),
        ("GET", "/api/desktop-launcher") => desktop_launcher(request),
        ("GET", "/api/artwork-proxy") => artwork_proxy(request),
        ("GET", "/api/audius-download") => Response::json(410, &Json::object(vec![("error", Json::string("Downloads are disabled. Stream this track in Opal instead."))])),
        ("GET", "/api/artwork-download") => Response::json(410, &Json::object(vec![("error", Json::string("Artwork downloads are disabled."))])),
        ("POST", "/api/premium/unlock") => premium_unlock(request),
        ("POST", "/api/premium/request") => premium_request(request),
        ("POST", "/api/premium/approve") => premium_approve(request),
        ("POST", "/api/parties") => crate::party::create(request),
        ("POST", "/api/parties/join") => crate::party::join(request),
        ("GET", "/api/parties/state") => crate::party::state(request),
        ("POST", "/api/parties/action") => crate::party::action(request),
        _ if path == "/api/studio-wav" && (method == "GET" || method == "HEAD") => studio_wav(request),
        _ => Response::json(404, &Json::object(vec![("error", Json::string("API route not found."))])),
    }
}

fn bootstrap() -> Json {
    let catalog = Json::parse(CATALOG).unwrap_or_else(|_| Json::object(Vec::new()));
    Json::object(vec![
        ("tracks", catalog.get("tracks").cloned().unwrap_or(Json::Array(Vec::new()))),
        ("studioTracks", catalog.get("studioTracks").cloned().unwrap_or(Json::Array(Vec::new()))),
        ("themes", catalog.get("themes").cloned().unwrap_or(Json::Array(Vec::new()))),
        ("genres", catalog.get("genres").cloned().unwrap_or(Json::Array(Vec::new()))),
        ("runtime", Json::string("rust")),
    ])
}

fn text(value: Option<&Json>) -> String {
    match value {
        Some(Json::String(v)) => v.clone(),
        Some(Json::Number(v)) => if v.fract() == 0.0 { format!("{v:.0}") } else { format!("{v}") },
        Some(Json::Bool(v)) => v.to_string(),
        _ => String::new(),
    }
}
fn digits(value: &str) -> String { value.chars().filter(char::is_ascii_digit).collect() }
fn n(value: f64) -> Json { Json::Number(value) }
fn s(value: impl Into<String>) -> Json { Json::string(value) }
fn b(value: bool) -> Json { Json::Bool(value) }

fn upgrade_art(raw: &str, fallback: &str) -> String {
    if !raw.starts_with("https://") { return fallback.to_string(); }
    raw.replace("100x100bb", "1200x1200bb").replace("60x60bb", "1200x1200bb").replace("30x30bb", "1200x1200bb")
}

fn map_itunes(item: &Json) -> Option<Json> {
    let preview = text(item.get("previewUrl"));
    if !preview.starts_with("https://") { return None; }
    let track_id = digits(&text(item.get("trackId")));
    if track_id.is_empty() { return None; }
    let release = text(item.get("releaseDate"));
    let year = release.get(..4).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    Some(Json::object(vec![
        ("id", s(format!("it-{track_id}"))), ("trackKey", s(format!("it-{track_id}"))),
        ("source", s("preview")), ("provider", s("Global Catalog")),
        ("title", s(clean_text(&text(item.get("trackName")), 140).if_empty("Song Preview"))),
        ("artist", s(clean_text(&text(item.get("artistName")), 80).if_empty("Artist"))),
        ("album", s(clean_text(&text(item.get("collectionName")), 80).if_empty("Single"))),
        ("genre", s(clean_text(&text(item.get("primaryGenreName")), 32).if_empty("Pop"))),
        ("cover", s(upgrade_art(&text(item.get("artworkUrl100")), "/assets/rose-quartz.jpg"))),
        ("streamUrl", s(preview)), ("duration", n(30.0)),
        ("fullDuration", n((json_number(item.get("trackTimeMillis")) / 1000.0).round())),
        ("releaseYear", n(year)), ("isDownloadable", b(false)), ("isLive", b(false)), ("bpm", n(108.0)),
    ]))
}

trait IfEmpty { fn if_empty(self, fallback: &str) -> String; }
impl IfEmpty for String { fn if_empty(self, fallback: &str) -> String { if self.is_empty() { fallback.to_string() } else { self } } }

fn map_itunes_album(item: &Json) -> Option<Json> {
    let album_id = digits(&text(item.get("collectionId")));
    if album_id.is_empty() { return None; }
    let release = text(item.get("releaseDate"));
    Some(Json::object(vec![
        ("id", s(format!("alb-{album_id}"))), ("albumId", s(album_id)), ("source", s("album")),
        ("title", s(clean_text(&text(item.get("collectionName")), 140).if_empty("Album"))),
        ("artist", s(clean_text(&text(item.get("artistName")), 80).if_empty("Artist"))),
        ("genre", s(clean_text(&text(item.get("primaryGenreName")), 32).if_empty("Music"))),
        ("cover", s(upgrade_art(&text(item.get("artworkUrl100")), "/assets/solar-amber.jpg"))),
        ("year", s(release.get(..4).unwrap_or(""))), ("trackCount", n(json_number(item.get("trackCount")))),
    ]))
}

fn map_audius(item: &Json) -> Option<Json> {
    let id = text(item.get("id"));
    if id.len() < 3 || id.len() > 20 || !id.bytes().all(|v| v.is_ascii_alphanumeric()) { return None; }
    let art = item.get("artwork").and_then(|v| v.get("1000x1000").or_else(|| v.get("480x480")).or_else(|| v.get("150x150")));
    let art = text(art);
    let cover = if art.starts_with("https://") { art } else { String::from("/assets/ocean-glass.jpg") };
    Some(Json::object(vec![
        ("id", s(format!("aud-{id}"))), ("trackKey", s(format!("aud-{id}"))), ("source", s("stream")),
        ("provider", s("Audius")), ("title", s(clean_text(&text(item.get("title")), 140).if_empty("Untitled Track"))),
        ("artist", s(clean_text(&text(item.get("user").and_then(|v| v.get("name"))), 80).if_empty("Independent Artist"))),
        ("album", s(clean_text(&text(item.get("genre")), 40).if_empty("Open Stream"))),
        ("genre", s(clean_text(&text(item.get("genre")), 32).if_empty("Electronic"))), ("cover", s(cover)),
        ("streamUrl", s(format!("https://api.audius.co/v1/tracks/{id}/stream"))),
        ("duration", n(json_number(item.get("duration")).max(0.0).round())), ("isDownloadable", b(false)),
        ("isLive", b(false)), ("bpm", n(100.0)),
    ]))
}

fn map_rss(entry: &Json) -> Option<Json> {
    let id = digits(&text(entry.get_path(&["id", "attributes", "im:id"])));
    if id.is_empty() { return None; }
    let links = entry.get("link").and_then(Json::as_array).unwrap_or(&[]);
    let preview = links.iter().find_map(|link| {
        let kind = text(link.get_path(&["attributes", "type"]));
        if kind.contains("audio") { Some(text(link.get_path(&["attributes", "href"]))) } else { None }
    }).unwrap_or_default();
    if !preview.starts_with("https://") { return None; }
    let images = entry.get("im:image").and_then(Json::as_array).unwrap_or(&[]);
    let raw_image = images.last().map(|v| text(v.get("label"))).unwrap_or_default();
    Some(Json::object(vec![
        ("id", s(format!("it-{id}"))), ("trackKey", s(format!("it-{id}"))), ("source", s("preview")),
        ("provider", s("Chart Song")), ("title", s(clean_text(&text(entry.get_path(&["im:name", "label"])), 140).if_empty("Song"))),
        ("artist", s(clean_text(&text(entry.get_path(&["im:artist", "label"])), 80).if_empty("Artist"))),
        ("album", s(clean_text(&text(entry.get_path(&["im:collection", "im:name", "label"])), 80).if_empty("Single"))),
        ("genre", s(clean_text(&text(entry.get_path(&["category", "attributes", "label"])), 32).if_empty("Pop"))),
        ("cover", s(upgrade_art(&raw_image, "/assets/rose-quartz.jpg"))), ("streamUrl", s(preview)),
        ("duration", n(30.0)), ("isDownloadable", b(false)), ("isLive", b(false)), ("bpm", n(108.0)),
    ]))
}

fn map_rss_album(entry: &Json) -> Option<Json> {
    let id = digits(&text(entry.get_path(&["id", "attributes", "im:id"])));
    if id.is_empty() { return None; }
    let images = entry.get("im:image").and_then(Json::as_array).unwrap_or(&[]);
    let raw_image = images.last().map(|v| text(v.get("label"))).unwrap_or_default();
    Some(Json::object(vec![
        ("id", s(format!("alb-{id}"))), ("albumId", s(id)), ("source", s("album")),
        ("title", s(clean_text(&text(entry.get_path(&["im:name", "label"])), 140).if_empty("Album"))),
        ("artist", s(clean_text(&text(entry.get_path(&["im:artist", "label"])), 80).if_empty("Artist"))),
        ("genre", s(clean_text(&text(entry.get_path(&["category", "attributes", "label"])), 32).if_empty("Album"))),
        ("cover", s(upgrade_art(&raw_image, "/assets/midnight-jade.jpg"))),
        ("year", s(text(entry.get_path(&["im:releaseDate", "label"])).get(..4).unwrap_or("").to_string())),
        ("trackCount", n(json_number(entry.get_path(&["im:itemCount", "label"])))),
    ]))
}

fn catalog_tracks() -> Vec<Json> {
    Json::parse(CATALOG).ok().and_then(|v| v.get("tracks").and_then(Json::as_array).map(|v| v.to_vec())).unwrap_or_default()
}
fn fallback_tracks(query: &str, limit: usize) -> Vec<Json> {
    let needle = normalized(query);
    let mut tracks: Vec<Json> = catalog_tracks().into_iter().filter(|track| {
        needle.is_empty() || normalized(&format!("{} {} {}", text(track.get("title")), text(track.get("artist")), text(track.get("genre")))).contains(&needle)
    }).collect();
    if tracks.is_empty() { tracks = catalog_tracks(); }
    tracks.truncate(limit); tracks
}
fn map_results(data: &Json, key: &str, mapper: fn(&Json) -> Option<Json>) -> Vec<Json> {
    data.get(key).and_then(Json::as_array).unwrap_or(&[]).iter().filter_map(mapper).collect()
}

fn trending() -> Response {
    let chart_thread = thread::spawn(|| fetch_json("https://itunes.apple.com/in/rss/topsongs/limit=50/json", 6));
    let audius_thread = thread::spawn(|| fetch_json("https://api.audius.co/v1/tracks/trending?time=week&limit=30", 6));
    let chart_data = chart_thread.join().ok().and_then(Result::ok);
    let audius_data = audius_thread.join().ok().and_then(Result::ok);
    let chart_tracks = chart_data.as_ref().map(|data| {
        data.get_path(&["feed", "entry"]).and_then(Json::as_array).unwrap_or(&[]).iter().filter_map(map_rss).collect::<Vec<_>>()
    }).unwrap_or_default();
    let full_tracks = audius_data.as_ref().map(|data| map_results(data, "data", map_audius)).unwrap_or_default();
    let mut tracks = chart_tracks.clone(); tracks.extend(full_tracks.clone());
    if tracks.is_empty() { tracks = fallback_tracks("", 30); }
    let fallback = chart_tracks.is_empty() && full_tracks.is_empty();
    Response::json(200, &Json::object(vec![
        ("tracks", Json::Array(tracks)), ("chartTracks", Json::Array(chart_tracks)),
        ("fullTracks", Json::Array(full_tracks)), ("albums", Json::Array(Vec::new())), ("fallback", b(fallback)),
    ]))
}

fn music_search(request: &Request) -> Response {
    let query = clean_text(request.query("q"), 120);
    if query.is_empty() { return Response::json(400, &Json::object(vec![("error", s("Enter a song, artist, or album.")), ("fullTracks", Json::Array(Vec::new())), ("previews", Json::Array(Vec::new())), ("albums", Json::Array(Vec::new()))])); }
    let encoded = url_encode(&query);
    let song_thread = thread::spawn(move || fetch_json(&format!("https://itunes.apple.com/search?term={encoded}&media=music&entity=song&limit=80"), 7));
    let album_encoded = url_encode(&query);
    let album_thread = thread::spawn(move || fetch_json(&format!("https://itunes.apple.com/search?term={album_encoded}&media=music&entity=album&limit=40"), 7));
    let audius_encoded = url_encode(&query);
    let audius_thread = thread::spawn(move || fetch_json(&format!("https://api.audius.co/v1/tracks/search?query={audius_encoded}&limit=30"), 7));
    let song_data = song_thread.join().ok().and_then(Result::ok);
    let album_data = album_thread.join().ok().and_then(Result::ok);
    let audius_data = audius_thread.join().ok().and_then(Result::ok);
    let mut previews = song_data.as_ref().map(|data| map_results(data, "results", map_itunes)).unwrap_or_default();
    if previews.is_empty() { previews = fallback_tracks(&query, 20); }
    let albums = album_data.as_ref().map(|data| map_results(data, "results", map_itunes_album)).unwrap_or_default();
    let full_tracks = audius_data.as_ref().map(|data| map_results(data, "data", map_audius)).unwrap_or_default();
    let artist_profile = previews.first().map(|track| Json::object(vec![
        ("name", track.get("artist").cloned().unwrap_or(s(&query))), ("avatar", track.get("cover").cloned().unwrap_or(s("/assets/ocean-glass.jpg"))),
        ("songCount", n(previews.len() as f64)), ("albumCount", n(albums.len() as f64)),
    ])).unwrap_or(Json::Null);
    Response::json(200, &Json::object(vec![
        ("query", s(query)), ("artistProfile", artist_profile), ("fullTracks", Json::Array(full_tracks.clone())),
        ("previews", Json::Array(previews.clone())), ("albums", Json::Array(albums.clone())),
        ("totalSongs", n((previews.len() + full_tracks.len()) as f64)), ("totalAlbums", n(albums.len() as f64)),
    ]))
}

fn album_tracks(request: &Request) -> Response {
    let id = digits(request.query("id"));
    if id.is_empty() || id.len() > 20 { return Response::json(400, &Json::object(vec![("error", s("Invalid album ID.")), ("tracks", Json::Array(Vec::new()))])); }
    match fetch_json(&format!("https://itunes.apple.com/lookup?id={id}&entity=song"), 7) {
        Ok(data) => {
            let results = data.get("results").and_then(Json::as_array).unwrap_or(&[]);
            let album = results.iter().find(|item| text(item.get("wrapperType")) == "collection").and_then(map_itunes_album);
            let tracks = results.iter().filter(|item| text(item.get("wrapperType")) == "track").filter_map(map_itunes).collect::<Vec<_>>();
            Response::json(200, &Json::object(vec![("album", album.unwrap_or(Json::Null)), ("tracks", Json::Array(tracks))]))
        }
        Err(_) => Response::json(502, &Json::object(vec![("error", s("Could not load album tracklist right now.")), ("tracks", Json::Array(Vec::new()))])),
    }
}

fn artwork(request: &Request) -> Response {
    let title = clean_text(request.query("title"), 120);
    let artist = clean_text(request.query("artist"), 100);
    if title.is_empty() && artist.is_empty() { return Response::json(200, &Json::object(vec![("found", b(false))])); }
    let query = if artist.is_empty() { title.clone() } else { format!("{artist} {title}") };
    if let Ok(data) = fetch_json(&format!("https://itunes.apple.com/search?term={}&media=music&entity=song&limit=6", url_encode(&query)), 5) {
        if let Some(item) = data.get("results").and_then(Json::as_array).unwrap_or(&[]).iter().find(|item| text(item.get("artworkUrl100")).starts_with("https://")) {
            return Response::json(200, &Json::object(vec![
                ("found", b(true)), ("cover", s(upgrade_art(&text(item.get("artworkUrl100")), "/assets/rose-quartz.jpg"))),
                ("title", item.get("trackName").cloned().unwrap_or(s(title))), ("artist", item.get("artistName").cloned().unwrap_or(s(artist))),
            ]));
        }
    }
    Response::json(200, &Json::object(vec![("found", b(false))]))
}

fn lyrics(request: &Request) -> Response {
    let title = clean_text(request.query("title"), 120);
    let artist = clean_text(request.query("artist"), 100);
    if title.is_empty() { return Response::json(200, &lyrics_empty()); }
    let query = if artist.is_empty() { title.clone() } else { format!("{artist} {title}") };
    if let Ok(data) = fetch_json(&format!("https://lrclib.net/api/search?q={}", url_encode(&query)), 5) {
        if let Some(item) = data.as_array().unwrap_or(&[]).iter().find(|item| text(item.get("syncedLyrics")).len() > 0 || text(item.get("plainLyrics")).len() > 0) {
            let synced = text(item.get("syncedLyrics"));
            let lines = if synced.is_empty() { Vec::new() } else { parse_lrc(&synced) };
            let plain = text(item.get("plainLyrics"));
            let plain_lines = if lines.is_empty() && !plain.is_empty() {
                plain.lines().map(|line| s(clean_text(line, 180))).filter(|line| line.as_str().map(|value| !value.is_empty()).unwrap_or(false)).take(260).collect()
            } else { Vec::new() };
            if !lines.is_empty() || !plain_lines.is_empty() {
                return Response::json(200, &Json::object(vec![
                    ("found", b(true)), ("synced", b(!lines.is_empty())), ("trackName", item.get("trackName").cloned().unwrap_or(s(title))),
                    ("artistName", item.get("artistName").cloned().unwrap_or(s(artist))), ("lines", Json::Array(lines)), ("plainLines", Json::Array(plain_lines)),
                ]));
            }
        }
    }
    Response::json(200, &lyrics_empty())
}
fn lyrics_empty() -> Json { Json::object(vec![("found", b(false)), ("synced", b(false)), ("lines", Json::Array(Vec::new())), ("plainLines", Json::Array(Vec::new()))]) }
fn parse_lrc(input: &str) -> Vec<Json> {
    let mut lines = Vec::new();
    for raw in input.lines() {
        let mut rest = raw;
        let mut timestamps = Vec::new();
        while let Some(start) = rest.find('[') {
            let Some(end_relative) = rest[start..].find(']') else { break; };
            let end = start + end_relative;
            let tag = &rest[start + 1..end];
            let mut parts = tag.split(':');
            let minutes = parts.next().and_then(|v| v.parse::<f64>().ok());
            let seconds = parts.next().and_then(|v| v.parse::<f64>().ok());
            if let (Some(minutes), Some(seconds)) = (minutes, seconds) {
                let fraction = parts.next().unwrap_or("0");
                let fraction_value = if fraction.is_empty() { 0.0 } else { format!("0.{fraction}").parse::<f64>().unwrap_or(0.0) };
                timestamps.push((minutes * 60.0 + seconds + fraction_value).round() * 100.0 / 100.0);
                rest = &rest[end + 1..];
            } else { break; }
        }
        let lyric = clean_text(rest, 180);
        if lyric.is_empty() { continue; }
        for time in timestamps { lines.push(Json::object(vec![("t", n(time)), ("text", s(lyric.clone()))])); }
    }
    lines.sort_by(|a, b| json_number(a.get("t")).partial_cmp(&json_number(b.get("t"))).unwrap_or(std::cmp::Ordering::Equal));
    lines.truncate(450); lines
}

fn recommendations(request: &Request, related: bool) -> Response {
    let query = if related {
        let artist = clean_text(request.query("artist"), 120);
        let title = clean_text(request.query("title"), 120);
        let genre = clean_text(request.query("genre"), 40);
        if !artist.is_empty() { artist } else if !genre.is_empty() && genre != "All" { genre } else { title }
    } else {
        let artist = clean_text(request.query("seedArtist"), 100);
        let genres = clean_text(request.query("genres"), 120);
        if !artist.is_empty() { artist } else if !genres.is_empty() { genres } else { String::from("Eminem") }
    };
    let encoded = url_encode(&query);
    let thread_query = query.clone();
    let fetched = thread::spawn(move || fetch_json(&format!("https://itunes.apple.com/search?term={encoded}&media=music&entity=song&limit=24"), 6)).join().ok().and_then(Result::ok);
    let mut tracks = fetched.as_ref().map(|data| map_results(data, "results", map_itunes)).unwrap_or_default();
    if tracks.is_empty() { tracks = fallback_tracks(&thread_query, 24); }
    let albums = fetched.as_ref().map(|data| map_results(data, "results", map_itunes_album)).unwrap_or_default();
    if related {
        Response::json(200, &Json::object(vec![("queryArtist", s(query)), ("queryGenre", s(request.query("genre"))), ("peers", Json::Array(Vec::new())), ("tracks", Json::Array(tracks)), ("albums", Json::Array(albums))]))
    } else {
        Response::json(200, &Json::object(vec![("seeds", Json::object(vec![("primary", s(query)), ("secondary", s("")), ("peer", s("")), ("genre", s("Hip-Hop/Rap"))])), ("tracks", Json::Array(tracks))]))
    }
}

fn flac_search(request: &Request) -> Response {
    let query = clean_text(request.query("q"), 80);
    let category = if request.query("category").is_empty() { "all" } else { request.query("category") };
    let page = request.query("page").parse::<usize>().unwrap_or(1).clamp(1, 20);
    let expression = format!("mediatype:audio AND format:Flac AND ({})", if query.is_empty() { category } else { &query });
    let url = format!("https://archive.org/advancedsearch.php?q={}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=downloads&rows=24&page={page}&output=json", url_encode(&expression));
    match fetch_json(&url, 7) {
        Ok(data) => {
            let response = data.get("response").cloned().unwrap_or(Json::Null);
            let docs = response.get("docs").and_then(Json::as_array).unwrap_or(&[]);
            let albums = docs.iter().filter_map(|doc| {
                let id = text(doc.get("identifier"));
                if !valid_archive_id(&id) { return None; }
                Some(Json::object(vec![
                    ("id", s(format!("flac-alb-{id}"))), ("archiveId", s(&id)), ("source", s("flac-album")),
                    ("title", s(clean_text(&text(doc.get("title")), 120).if_empty(&id))),
                    ("artist", s(clean_text(&text(doc.get("creator")), 80).if_empty("Open Archive Artist"))),
                    ("year", s(text(doc.get("year")))), ("downloads", n(json_number(doc.get("downloads")))),
                    ("genre", s(if category == "all" { "Lossless FLAC" } else { category })),
                    ("cover", s(format!("https://archive.org/services/img/{}", url_encode(&id)))),
                ]))
            }).collect::<Vec<_>>();
            let num_found = json_number(response.get("numFound")) as usize;
            Response::json(200, &Json::object(vec![("query", s(query)), ("category", s(category)), ("sort", s("downloads")), ("page", n(page as f64)), ("numFound", n(num_found as f64)), ("hasMore", b(page * 24 < num_found)), ("albums", Json::Array(albums))]))
        }
        Err(_) => Response::json(502, &Json::object(vec![("error", s("Internet Archive FLAC search unavailable right now.")), ("albums", Json::Array(Vec::new())), ("numFound", n(0.0)), ("hasMore", b(false))])),
    }
}

fn flac_tracks(request: &Request) -> Response {
    let id = clean_text(request.query("id"), 120);
    if !valid_archive_id(&id) { return Response::json(400, &Json::object(vec![("error", s("Invalid archive identifier."))])); }
    match fetch_json(&format!("https://archive.org/metadata/{}/files", url_encode(&id)), 7) {
        Ok(data) => {
            let files = data.get("result").and_then(Json::as_array).unwrap_or(&[]);
            let tracks = files.iter().filter(|file| text(file.get("name")).to_ascii_lowercase().ends_with(".flac")).take(60).enumerate().filter_map(|(index, file)| {
                let name = text(file.get("name"));
                let duration = json_number(file.get("length"));
                let size = json_number(file.get("size"));
                let title = clean_text(&name.trim_end_matches(".flac").replace('_', " "), 140);
                Some(Json::object(vec![
                    ("id", s(format!("flac-{id}-{index}"))), ("trackKey", s(format!("flac-{id}-{index}"))),
                    ("source", s("stream")), ("provider", s("Archive FLAC")), ("title", s(title.if_empty(&format!("Track {}", index + 1)))),
                    ("artist", s(clean_text(&text(file.get("creator")), 80).if_empty("Archive Artist"))),
                    ("album", s(request.query("album"))), ("genre", s("FLAC Lossless")), ("formatLabel", s("FLAC")),
                    ("is24Bit", b(false)), ("sizeMb", n((size / 1_048_576.0 * 10.0).round() / 10.0)),
                    ("bitrateKbps", n(if duration > 1.0 { (size * 8.0 / (duration * 1000.0)).round() } else { 0.0 })),
                    ("cover", s(format!("https://archive.org/services/img/{}", url_encode(&id)))),
                    ("streamUrl", s(format!("https://archive.org/download/{}/{}", url_encode(&id), name.split('/').map(url_encode).collect::<Vec<_>>().join("/")))),
                    ("duration", n(duration.round())), ("isFlac", b(true)), ("isDownloadable", b(false)), ("isLive", b(false)), ("bpm", n(112.0)),
                ]))
            }).collect::<Vec<_>>();
            Response::json(200, &Json::object(vec![("archiveId", s(id)), ("tracks", Json::Array(tracks))]))
        }
        Err(_) => Response::json(502, &Json::object(vec![("error", s("Could not load FLAC tracks from Internet Archive.")), ("tracks", Json::Array(Vec::new()))])),
    }
}

fn flac_playlists() -> Response {
    let definitions = [
        ("flac-indian-hiphop", "Indian Hip-Hop & Desi FLAC", "Independent Desi rap, sitar beats & South Asian underground lossless tracks.", "Desi Rap"),
        ("flac-hiphop", "Hip-Hop & Beats FLAC", "Boom-bap, underground rap & crisp lossless drum breaks.", "Hip-Hop"),
        ("flac-electronic", "Electronic & Synth FLAC", "Analog synths, house grooves & netlabel lossless albums.", "Electronic"),
        ("flac-rock", "Rock Concerts FLAC", "Full live soundboard rock, grunge & alternative shows.", "Rock Live"),
        ("flac-jazz", "Jazz Lounge FLAC", "Acoustic bass, warm brass & studio jazz sessions in lossless.", "Jazz"),
        ("flac-classical", "Classical & Piano FLAC", "Dynamic symphonies, solo piano & concert hall acoustics.", "Classical"),
        ("flac-lofi-ambient", "Lo-Fi & Ambient FLAC", "Warm textures, tape loops & deep focus lossless soundscapes.", "Ambient"),
        ("flac-acoustic", "Acoustic & Folk FLAC", "Unplugged guitars, indie folk & intimate live sets.", "Acoustic"),
        ("flac-desi-world", "Indian Classical & World FLAC", "Hindustani, Carnatic, sitar, tabla & global folk in true FLAC.", "Indian Roots"),
    ];
    let playlists = definitions.iter().map(|(id, title, subtitle, mood)| Json::object(vec![("id", s(*id)), ("title", s(*title)), ("subtitle", s(*subtitle)), ("mood", s(*mood)), ("covers", Json::Array(Vec::new()))])).collect();
    Response::json(200, &Json::object(vec![("playlists", Json::Array(playlists))])).header("Cache-Control", "public, max-age=1800")
}

fn flac_playlist(request: &Request) -> Response {
    let id = request.query("id").to_ascii_lowercase();
    let known = ["flac-indian-hiphop", "flac-hiphop", "flac-electronic", "flac-rock", "flac-jazz", "flac-classical", "flac-lofi-ambient", "flac-acoustic", "flac-desi-world"];
    if !known.contains(&id.as_str()) { return Response::json(404, &Json::object(vec![("error", s("FLAC playlist not found.")), ("tracks", Json::Array(Vec::new()))])); }
    let query = format!("mediatype:audio AND format:Flac AND ({id})");
    let url = format!("https://archive.org/advancedsearch.php?q={}&fl[]=identifier&fl[]=title&fl[]=creator&sort[]=downloads+desc&rows=5&output=json", url_encode(&query));
    let mut tracks = Vec::new();
    if let Ok(data) = fetch_json(&url, 7) {
        if let Some(docs) = data.get_path(&["response", "docs"]).and_then(Json::as_array) {
            for doc in docs.iter().take(5) {
                let archive_id = text(doc.get("identifier"));
                if !valid_archive_id(&archive_id) { continue; }
                if let Ok(files) = fetch_json(&format!("https://archive.org/metadata/{}/files", url_encode(&archive_id)), 6) {
                    for file in files.get("result").and_then(Json::as_array).unwrap_or(&[]).iter().filter(|file| text(file.get("name")).ends_with(".flac")).take(3) {
                        let name = text(file.get("name"));
                        tracks.push(Json::object(vec![("id", s(format!("flac-{archive_id}-{}", tracks.len()))), ("trackKey", s(format!("flac-{archive_id}-{}", tracks.len()))), ("source", s("stream")), ("provider", s("Archive FLAC")), ("title", s(name.trim_end_matches(".flac").replace('_', " "))), ("artist", s(text(doc.get("creator")))), ("album", s(text(doc.get("title")))), ("genre", s("FLAC Lossless")), ("cover", s(format!("https://archive.org/services/img/{archive_id}"))), ("streamUrl", s(format!("https://archive.org/download/{archive_id}/{name}"))), ("duration", n(json_number(file.get("length")))), ("isFlac", b(true)), ("isDownloadable", b(false)), ("isLive", b(false)), ("bpm", n(108.0))]));
                    }
                }
            }
        }
    }
    if tracks.is_empty() { tracks = fallback_tracks("ambient", 12); }
    Response::json(200, &Json::object(vec![("playlist", Json::object(vec![("id", s(id)), ("title", s("Curated FLAC")), ("trackCount", n(tracks.len() as f64))])), ("covers", Json::Array(Vec::new())), ("tracks", Json::Array(tracks))]))
}

fn youtube_oembed(request: &Request) -> Response {
    let id = request.query("id").trim();
    if !valid_youtube_id(id) { return Response::json(400, &Json::object(vec![("error", s("Invalid YouTube video ID."))])); }
    let target = format!("https://www.youtube.com/oembed?url={}&format=json", url_encode(&format!("https://www.youtube.com/watch?v={id}")));
    if let Ok(data) = fetch_json(&target, 5) {
        return Response::json(200, &Json::object(vec![("id", s(id)), ("title", s(clean_text(&text(data.get("title")), 140).if_empty("YouTube Track"))), ("artist", s(clean_text(&text(data.get("author_name")), 80).if_empty("YouTube Creator"))), ("thumbnail", s(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")))]));
    }
    Response::json(200, &Json::object(vec![("id", s(id)), ("title", s(format!("YouTube Track ({id})"))), ("artist", s("YouTube Stream")), ("thumbnail", s(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))), ("fallback", b(true))]))
}

fn youtube_search(request: &Request) -> Response {
    let query = clean_text(request.query("q"), 120);
    if query.is_empty() { return Response::json(400, &Json::object(vec![("error", s("Enter a song, artist, or genre to search.")), ("results", Json::Array(Vec::new()))])); }
    let max = request.query("max").parse::<usize>().unwrap_or(16).clamp(1, 20);
    let api_key = if !request.header("x-youtube-api-key").is_empty() { request.header("x-youtube-api-key").to_string() } else { std::env::var("YOUTUBE_API_KEY").unwrap_or_default() };
    if !api_key.is_empty() {
        let url = format!("https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&videoEmbeddable=true&safeSearch=none&maxResults={max}&q={}&key={}", url_encode(&query), url_encode(&api_key));
        if let Ok(data) = fetch_json(&url, 7) {
            let results = data.get("items").and_then(Json::as_array).unwrap_or(&[]).iter().filter_map(|item| {
                let id = text(item.get_path(&["id", "videoId"]));
                if !valid_youtube_id(&id) { return None; }
                Some(Json::object(vec![("youtubeId", s(id.clone())), ("title", s(clean_text(&text(item.get_path(&["snippet", "title"])), 140).if_empty("YouTube Track"))), ("artist", s(clean_text(&text(item.get_path(&["snippet", "channelTitle"])), 80).if_empty("YouTube Music"))), ("thumbnail", s(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))), ("isLive", b(text(item.get_path(&["snippet", "liveBroadcastContent"])) == "live"))]))
            }).collect::<Vec<_>>();
            return Response::json(200, &Json::object(vec![("configured", b(true)), ("query", s(query)), ("results", Json::Array(results)), ("source", s("official")), ("nextPageToken", data.get("nextPageToken").cloned().unwrap_or(s(""))), ("cached", b(false))]));
        }
    }
    // Innertube is a quota-free fallback; if it is unreachable, the built-in
    // catalog still gives the client useful results.
    let body = Json::object(vec![("context", Json::object(vec![("client", Json::object(vec![("clientName", s("WEB")), ("clientVersion", s("2.20241201.00.00")), ("hl", s("en")), ("gl", s("IN"))]))])), ("query", s(&query))]).stringify();
    if let Ok((status, bytes)) = fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", "POST", Some(&body), &[("Content-Type", "application/json"), ("Origin", "https://www.youtube.com"), ("User-Agent", "Mozilla/5.0")], 8) {
        if (200..300).contains(&status) {
            if let Ok(data) = String::from_utf8(bytes).ok().and_then(|v| Json::parse(&v).ok()).ok_or(()) {
                let mut found = Vec::new(); collect_video_renderers(&data, &mut found);
                let results = found.into_iter().take(max).map(|item| {
                    let id = text(item.get("videoId"));
                    Json::object(vec![("youtubeId", s(id.clone())), ("title", s(clean_text(&text(item.get_path(&["title", "runs"])), 140))), ("artist", s(clean_text(&text(item.get_path(&["ownerText", "runs"])), 80))), ("thumbnail", s(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))), ("isLive", b(false))])
                }).collect::<Vec<_>>();
                if !results.is_empty() { return Response::json(200, &Json::object(vec![("configured", b(true)), ("query", s(query)), ("results", Json::Array(results)), ("source", s("innertube")), ("cached", b(false))])); }
            }
        }
    }
    let results = fallback_tracks(&query, max).into_iter().filter_map(|track| {
        let id = text(track.get("youtubeId")); if !valid_youtube_id(&id) { return None; }
        Some(Json::object(vec![("youtubeId", s(id.clone())), ("title", track.get("title").cloned().unwrap_or(s("YouTube Track"))), ("artist", track.get("artist").cloned().unwrap_or(s("YouTube Music"))), ("thumbnail", track.get("ytThumb").cloned().unwrap_or(s(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")))), ("isLive", track.get("isLive").cloned().unwrap_or(b(false)))]))
    }).collect::<Vec<_>>();
    Response::json(200, &Json::object(vec![("configured", b(!api_key.is_empty())), ("query", s(query)), ("results", Json::Array(results)), ("source", s("catalog")), ("cached", b(false))]))
}

fn collect_video_renderers(value: &Json, output: &mut Vec<Json>) {
    if output.len() >= 60 { return; }
    match value {
        Json::Object(entries) => {
            for (key, child) in entries {
                if key == "videoRenderer" { if let Json::Object(_) = child { output.push(child.clone()); } }
                collect_video_renderers(child, output);
            }
        }
        Json::Array(values) => for child in values { collect_video_renderers(child, output); },
        _ => {}
    }
}

fn top_charts(request: &Request) -> Response {
    let country = if request.query("country").is_empty() { "in" } else { request.query("country") };
    let url = format!("https://itunes.apple.com/{country}/rss/topsongs/limit=100/json");
    let tracks = fetch_json(&url, 7).ok().and_then(|data| data.get_path(&["feed", "entry"]).and_then(Json::as_array).map(|entries| entries.iter().filter_map(map_rss).collect::<Vec<_>>())).unwrap_or_else(|| fallback_tracks("", 100));
    let count = tracks.len();
    let tracks = tracks.into_iter().enumerate().map(|(index, mut track)| { set_field(&mut track, "rank", n((index + 1) as f64)); set_field(&mut track, "chartCountry", s(country)); track }).collect::<Vec<_>>();
    Response::json(200, &Json::object(vec![("country", s(country)), ("label", s(format!("Top 100: {}", country.to_uppercase()))), ("updatedAt", s(now_millis().to_string())), ("count", n(count as f64)), ("tracks", Json::Array(tracks))])).header("Cache-Control", "public, max-age=600")
}

fn latest_releases(request: &Request) -> Response {
    let country = if request.query("country").is_empty() { "in" } else { request.query("country") };
    let url = format!("https://itunes.apple.com/{country}/rss/topalbums/limit=40/json");
    let albums = fetch_json(&url, 7).ok().and_then(|data| data.get_path(&["feed", "entry"]).and_then(Json::as_array).map(|entries| entries.iter().filter_map(map_rss_album).collect::<Vec<_>>())).unwrap_or_default();
    Response::json(200, &Json::object(vec![("country", s(country)), ("albums", Json::Array(albums))]))
}

fn editorial_playlists() -> Response {
    let defs = editorial_definitions();
    Response::json(200, &Json::object(vec![("playlists", Json::Array(defs))])).header("Cache-Control", "public, max-age=1800")
}
fn editorial_definitions() -> Vec<Json> {
    [
        ("indian-hiphop", "Desi Hip-Hop (DHH)", "Seedhe Maut, KR$NA, DIVINE, Raftaar, Hanumankind & raw Indian bars.", "Indian Hip-Hop"),
        ("desi-bars", "South Asian Bars", "Lyrical Urdu, Hindi & street rap anthems shaping the subcontinent.", "Desi Rap"),
        ("south-india", "South India Hits", "Mass soundtracks, Tamil, Malayalam & Telugu chart-toppers.", "Tamil · Telugu"),
        ("afrobeats-heat", "Afrobeats Heat", "Global percussion, sunny grooves & Lagos chart dominance.", "Afrobeats"),
        ("todays-hits", "Today's Top Hits", "The biggest songs shaping the global moment.", "Global Charts"),
        ("hot-hits-india", "Hot Hits India", "Chart-dominating Hindi, Punjabi & global favorites in India.", "India #1"),
        ("rap-heavy", "Rap Heavy", "Heavy 808s, razor verses & essential hip-hop energy.", "Rap & Trap"),
        ("chill-hits", "Chill Hits", "Soft focus grooves & warm vocals to breathe easy.", "Relax"),
    ].iter().map(|(id, title, subtitle, mood)| Json::object(vec![("id", s(*id)), ("title", s(*title)), ("subtitle", s(*subtitle)), ("curator", s("Opal Editorial")), ("mood", s(*mood)), ("covers", Json::Array(vec![s("/assets/ocean-glass.jpg"), s("/assets/rose-quartz.jpg")]))])).collect()
}
fn editorial_playlist(request: &Request) -> Response {
    let id = request.query("id");
    let definition = editorial_definitions().into_iter().find(|item| text(item.get("id")) == id);
    let Some(definition) = definition else { return Response::json(404, &Json::object(vec![("error", s("Editorial playlist not found.")), ("tracks", Json::Array(Vec::new()))])); };
    let mood = text(definition.get("mood"));
    let tracks = fallback_tracks(&mood, 36);
    Response::json(200, &Json::object(vec![("playlist", definition), ("updatedAt", s(now_millis().to_string())), ("tracks", Json::Array(tracks))]))
}

fn desktop_launcher(request: &Request) -> Response {
    let os = if request.query("os").is_empty() { request.query("platform") } else { request.query("os") }.to_ascii_lowercase();
    let app_url = "https://opal-music-664763866138.asia-south1.run.app";
    match os.as_str() {
        "mac" => Response::text(200, "application/octet-stream", format!("#!/bin/bash\nAPP_URL=\"{app_url}\"\nif [ -d \"/Applications/Google Chrome.app\" ]; then\n  open -na \"Google Chrome\" --args --app=\"$APP_URL\"\nelse\n  open \"$APP_URL\"\nfi\n")).header("Content-Disposition", "attachment; filename=\"Opal-Music-Mac.command\""),
        "win" => Response::text(200, "application/octet-stream", format!("@echo off\r\nset \"APP_URL={app_url}\"\r\nstart \"\" \"%APP_URL%\"\r\n")).header("Content-Disposition", "attachment; filename=\"Opal-Music-Windows.bat\""),
        "linux" => Response::text(200, "application/octet-stream", format!("#!/usr/bin/env bash\nAPP_URL=\"{app_url}\"\nxdg-open \"$APP_URL\"\n")).header("Content-Disposition", "attachment; filename=\"Opal-Music-Linux.sh\""),
        "android-apk" => static_file("/downloads/Opal-Music.apk").unwrap_or_else(|| Response::error(404, "APK not found.")),
        _ => Response::json(400, &Json::object(vec![("error", s("Choose os=mac, win, linux, or android-apk."))])),
    }
}

fn artwork_proxy(request: &Request) -> Response {
    let raw = request.query("url");
    let Some(rest) = raw.strip_prefix("https://") else { return Response::json(400, &Json::object(vec![("error", s("Invalid artwork URL."))])); };
    let host = rest.split('/').next().unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
    let allowed = host == "i.ytimg.com" || host.ends_with(".mzstatic.com") || host.ends_with(".audius.co");
    if !allowed { return Response::json(403, &Json::object(vec![("error", s("Artwork host is not allowed."))])); }
    Response::redirect(raw)
}

fn studio_cache() -> &'static Mutex<HashMap<String, Vec<u8>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Vec<u8>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn parse_byte_range(header: &str, total: usize) -> Option<(usize, usize)> {
    let spec = header.strip_prefix("bytes=")?;
    if spec.contains(',') || total == 0 { return None; }
    let (first, last) = spec.split_once('-')?;
    if first.is_empty() {
        let suffix = last.parse::<usize>().ok()?;
        if suffix == 0 { return None; }
        return Some((total.saturating_sub(suffix), total - 1));
    }
    let start = first.parse::<usize>().ok()?;
    let end = if last.is_empty() { total - 1 } else { last.parse::<usize>().ok()?.min(total - 1) };
    if start >= total || end < start { None } else { Some((start, end)) }
}

fn studio_wav(request: &Request) -> Response {
    let id = request.query("id");
    let track = catalog_tracks().into_iter().find(|track| text(track.get("id")) == id && text(track.get("source")) == "studio");
    let Some(track) = track else { return Response::json(404, &Json::object(vec![("error", s("Studio track not found."))])); };
    let wav = {
        let mut cache = studio_cache().lock().unwrap();
        cache.entry(id.to_string()).or_insert_with(|| studio::wav_for_track(&track)).clone()
    };
    let total = wav.len();
    let range = request.header("range");
    let parsed_range = if range.is_empty() { None } else { parse_byte_range(range, total) };
    if !range.is_empty() && parsed_range.is_none() {
        return Response::new(416, Vec::new())
            .header("Content-Range", &format!("bytes */{total}"))
            .header("Accept-Ranges", "bytes");
    }
    let mut response = if let Some((start, end)) = parsed_range {
        Response::bytes(206, "audio/wav", wav[start..=end].to_vec())
            .header("Content-Range", &format!("bytes {start}-{end}/{total}"))
    } else {
        Response::bytes(200, "audio/wav", wav)
    };
    response.headers.push((String::from("Accept-Ranges"), String::from("bytes")));
    response.headers.push((String::from("Cache-Control"), String::from("public, max-age=86400")));
    response.headers.push((String::from("Content-Disposition"), String::from(if request.query("download") == "1" { "attachment; filename=\"Opal-Studio.wav\"" } else { "inline" })));
    response
}

struct PremiumStore { requests: Vec<Json>, codes: Vec<String> }
fn premium_store() -> &'static Mutex<PremiumStore> {
    static STORE: OnceLock<Mutex<PremiumStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(load_premium_store()))
}
fn premium_store_path() -> String { std::env::var("OPAL_REQUESTS_FILE").unwrap_or_else(|_| "/tmp/opal-premium-requests.json".to_string()) }
fn load_premium_store() -> PremiumStore {
    let parsed = fs::read_to_string(premium_store_path()).ok().and_then(|text| Json::parse(&text).ok());
    let requests = parsed.as_ref().and_then(|v| v.get("requests")).and_then(Json::as_array).map(|v| v.to_vec()).unwrap_or_default();
    let codes = parsed.as_ref().and_then(|v| v.get("codes")).and_then(Json::as_array).map(|v| v.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    PremiumStore { requests, codes }
}
fn save_premium_store(store: &PremiumStore) {
    let value = Json::object(vec![("requests", Json::Array(store.requests.clone())), ("codes", Json::Array(store.codes.iter().map(|v| s(v)).collect()))]);
    let _ = fs::write(premium_store_path(), value.stringify());
}
fn set_field(value: &mut Json, key: &str, field: Json) {
    if let Json::Object(entries) = value {
        if let Some((_, current)) = entries.iter_mut().find(|(name, _)| name == key) { *current = field; } else { entries.push((key.to_string(), field)); }
    }
}
fn rate_limited(ip: &str) -> bool {
    static ATTEMPTS: OnceLock<Mutex<HashMap<String, (u32, u64)>>> = OnceLock::new();
    let mut attempts = ATTEMPTS.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap();
    let now = now_millis(); let entry = attempts.entry(ip.to_string()).or_insert((0, now + 900_000));
    if now > entry.1 { *entry = (0, now + 900_000); }
    if entry.0 >= 10 { return true; }
    entry.0 += 1; false
}
fn premium_unlock(request: &Request) -> Response {
    if rate_limited(&request.ip) { return Response::json(429, &Json::object(vec![("ok", b(false)), ("error", s("too_many_attempts"))])); }
    let body = request.json_body().unwrap_or(Json::Null);
    let code = clean_text(&text(body.get("code")), 100);
    let env_codes = std::env::var("OPAL_PREMIUM_CODES").unwrap_or_default();
    let store = premium_store().lock().unwrap();
    let valid = !code.is_empty() && (env_codes.split(',').any(|candidate| candidate.trim() == code) || store.codes.contains(&code));
    if valid { Response::json(200, &Json::object(vec![("ok", b(true)), ("premiumUntil", n((now_millis() + 30 * 24 * 60 * 60 * 1000) as f64))])) }
    else { Response::json(403, &Json::object(vec![("ok", b(false))])) }
}
fn premium_request(request: &Request) -> Response {
    if rate_limited(&request.ip) { return Response::json(429, &Json::object(vec![("ok", b(false)), ("error", s("too_many_attempts"))])); }
    let body = request.json_body().unwrap_or(Json::Null);
    let email = text(body.get("email")).trim().to_ascii_lowercase();
    let uid = clean_text(&text(body.get("uid")), 128);
    let utr = text(body.get("utr")).trim().to_ascii_uppercase();
    if !email.contains('@') || !email.contains('.') || email.split_whitespace().count() != 1 { return Response::json(400, &Json::object(vec![("ok", b(false)), ("error", s("invalid_email"))])); }
    if !(8..=24).contains(&utr.len()) || !utr.bytes().all(|v| v.is_ascii_alphanumeric()) { return Response::json(400, &Json::object(vec![("ok", b(false)), ("error", s("invalid_utr"))])); }
    let mut store = premium_store().lock().unwrap();
    if store.requests.iter().any(|item| text(item.get("utr")) == utr) { return Response::json(409, &Json::object(vec![("ok", b(false)), ("error", s("duplicate_utr"))])); }
    let id = random_id();
    store.requests.push(Json::object(vec![("id", s(&id)), ("email", s(email)), ("uid", s(uid)), ("utr", s(utr)), ("status", s("pending")), ("createdAt", n(now_millis() as f64))]));
    save_premium_store(&store);
    Response::json(200, &Json::object(vec![("ok", b(true)), ("requestId", s(id)), ("status", s("pending"))]))
}
fn premium_approve(request: &Request) -> Response {
    let expected = std::env::var("OPAL_ADMIN_TOKEN").unwrap_or_default();
    if expected.is_empty() || request.header("x-admin-token") != expected { return Response::json(403, &Json::object(vec![("ok", b(false)), ("error", s("forbidden"))])); }
    let body = request.json_body().unwrap_or(Json::Null);
    let request_id = text(body.get("requestId"));
    let mut store = premium_store().lock().unwrap();
    let Some(index) = store.requests.iter().position(|item| text(item.get("id")) == request_id) else { return Response::json(404, &Json::object(vec![("ok", b(false)), ("error", s("not_found"))])); };
    if text(store.requests[index].get("status")) == "approved" {
        let existing = store.requests[index].clone();
        return Response::json(200, &Json::object(vec![("ok", b(true)), ("code", existing.get("code").cloned().unwrap_or(s(""))), ("email", existing.get("email").cloned().unwrap_or(s(""))), ("emailSent", existing.get("emailSent").cloned().unwrap_or(b(false))), ("alreadyApproved", b(true))]));
    }
    let code = random_code("OPAL-", 6);
    store.codes.push(code.clone());
    let email = text(store.requests[index].get("email"));
    set_field(&mut store.requests[index], "status", s("approved")); set_field(&mut store.requests[index], "code", s(&code));
    set_field(&mut store.requests[index], "approvedAt", n(now_millis() as f64)); set_field(&mut store.requests[index], "emailSent", b(false));
    save_premium_store(&store);
    // SMTP delivery remains optional. The approval response always contains the
    // code for the administrator, just like the original manual-MVP flow.
    Response::json(200, &Json::object(vec![("ok", b(true)), ("code", s(code)), ("email", s(email)), ("emailSent", b(false))]))
}
