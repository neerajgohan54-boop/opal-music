use std::{collections::HashSet, sync::LazyLock, time::Duration};

use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rand::seq::SliceRandom;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    state::AppState,
    util::{
        clean_text, digits_only, extract_artist_list, fetch_json_timeout, map_audius_track,
        map_itunes_album, map_itunes_rss_album, map_itunes_rss_entry, map_itunes_track,
        normalize_base_title, upgrade_itunes_art, urlencode, JUNK_TRACK_RE, YT_ID_RE,
    },
    youtube::{
        fetch_youtube_mix_for_seed, get_ytm_bridge_info, innertube_search,
        map_yt_search_to_mix_track, run_ytm_bridge,
    },
};

static ARTWORK_STRIP_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*[\[(]\s*(?:official|lyric|audio|music\s*video|hd|4k|hq|visualizer|full\s*song|explicit|clean)[^)\]]*[\])]").unwrap()
});
static LYRICS_STRIP_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*[\[(]\s*(?:official|lyric|lyrics|audio|music\s*video|hd|4k|hq|visualizer|full\s*song|explicit|clean|remaster(?:ed)?|feat\.?[^)\]]*|ft\.?[^)\]]*)[^)\]]*[\])]").unwrap()
});
static PIPE_REST_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*\|.*$").unwrap());
static DASH_OFF_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*-\s*(?:official|lyric|audio|remaster).*$").unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s{2,}").unwrap());
static LRC_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]").unwrap());
static TOPIC_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\s*-\s*topic$").unwrap());
static VEVO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)vevo$").unwrap());
static SAFE_NAME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[^a-zA-Z0-9\-_ ]+").unwrap());

pub async fn health() -> Json<Value> {
    let ytm = get_ytm_bridge_info().await;
    Json(json!({
        "ok": true,
        "service": "opal-music",
        "runtime": "rust-axum",
        "ytSearchConfigured": true,
        "ytAlgorithm": if ytm.available { "ytmusicapi+innertube-radio" } else { "youtube-innertube-radio" },
        "ytmusicapi": {
            "available": ytm.available,
            "version": if ytm.version.is_empty() { Value::Null } else { json!(ytm.version) },
            "auth": ytm.auth
        },
        "spotifyEmbedReady": true,
        "inSiteCatalog": true
    }))
}

pub async fn ytm_status() -> Json<Value> {
    let ytm = get_ytm_bridge_info().await;
    Json(json!({
        "ok": true,
        "available": ytm.available,
        "version": if ytm.version.is_empty() { Value::Null } else { json!(ytm.version) },
        "auth": ytm.auth,
        "docsUrl": "https://ytmusicapi.readthedocs.io/en/stable/",
        "playbackEngine": "youtube-iframe-player",
        "note": if ytm.available {
            "ytmusicapi active for radio, lyrics fallback, and search enrichment; audio/video plays inside the YouTube IFrame Player."
        } else {
            "Pure Rust Innertube active. Install Python ytmusicapi locally (pip install ytmusicapi) to enable the ytmusicapi bridge."
        }
    }))
}

pub async fn trending(State(state): State<AppState>) -> Json<Value> {
    let c = &state.http;
    let (aud, in_c, us_c, gb_c, in_a, us_a) = tokio::join!(
        fetch_json_timeout(c, "https://api.audius.co/v1/tracks/trending?time=week&limit=30", 6500),
        fetch_json_timeout(c, "https://itunes.apple.com/in/rss/topsongs/limit=50/json", 6500),
        fetch_json_timeout(c, "https://itunes.apple.com/us/rss/topsongs/limit=35/json", 6500),
        fetch_json_timeout(c, "https://itunes.apple.com/gb/rss/topsongs/limit=25/json", 6500),
        fetch_json_timeout(c, "https://itunes.apple.com/in/rss/topalbums/limit=25/json", 6500),
        fetch_json_timeout(c, "https://itunes.apple.com/us/rss/topalbums/limit=20/json", 6500),
    );

    let aud_tracks: Vec<Value> = aud
        .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_audius_track)
        .collect();

    let mut seen_t = HashSet::new();
    let mut chart_tracks = Vec::new();
    for feed in [in_c, us_c, gb_c].into_iter().flatten() {
        if let Some(entries) = feed.pointer("/feed/entry").and_then(|v| v.as_array()) {
            for e in entries {
                if let Some(t) = map_itunes_rss_entry(e) {
                    if let Some(k) = t.get("trackKey").and_then(|x| x.as_str()) {
                        if seen_t.insert(k.to_string()) {
                            chart_tracks.push(t);
                        }
                    }
                }
            }
        }
    }

    let mut seen_a = HashSet::new();
    let mut albums = Vec::new();
    for feed in [in_a, us_a].into_iter().flatten() {
        if let Some(entries) = feed.pointer("/feed/entry").and_then(|v| v.as_array()) {
            for e in entries {
                if let Some(a) = map_itunes_rss_album(e) {
                    if let Some(k) = a.get("albumId").and_then(|x| x.as_str()) {
                        if seen_a.insert(k.to_string()) {
                            albums.push(a);
                        }
                    }
                }
            }
        }
    }

    let mut tracks = chart_tracks.clone();
    tracks.extend(aud_tracks.clone());
    let fallback = chart_tracks.is_empty() && aud_tracks.is_empty() && albums.is_empty();
    Json(json!({
        "tracks": tracks,
        "chartTracks": chart_tracks,
        "fullTracks": aud_tracks,
        "albums": albums,
        "fallback": fallback
    }))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: Option<String>,
}

pub async fn music_search(State(state): State<AppState>, Query(params): Query<SearchQuery>) -> Response {
    let q = clean_text(params.q.as_deref().unwrap_or(""), 120);
    if q.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Enter a song, artist, or album.", "fullTracks": [], "previews": [], "albums": [] })),
        )
            .into_response();
    }
    let cache_key = q.to_lowercase();
    if let Some(hit) = state.search_cache.get(&cache_key).await {
        return Json(hit).into_response();
    }
    let enc = urlencode(&q);
    let c = &state.http;
    let aud_url = format!("https://api.audius.co/v1/tracks/search?query={enc}&limit=30");
    let art_url = format!("https://itunes.apple.com/search?term={enc}&media=music&entity=musicArtist&limit=5");
    let it_song_url = format!("https://itunes.apple.com/search?term={enc}&media=music&entity=song&limit=160");
    let it_alb_url = format!("https://itunes.apple.com/search?term={enc}&media=music&entity=album&limit=80");
    let dz_url = format!("https://api.deezer.com/search?q={enc}&limit=35");
    let (aud, art, it_song, it_alb, dz) = tokio::join!(
        fetch_json_timeout(c, &aud_url, 6500),
        fetch_json_timeout(c, &art_url, 5500),
        fetch_json_timeout(c, &it_song_url, 7500),
        fetch_json_timeout(c, &it_alb_url, 7500),
        fetch_json_timeout(c, &dz_url, 5500),
    );

    let mut artist_profile = Value::Null;
    let mut artist_songs = Vec::new();
    let mut artist_albums = Vec::new();

    if let Some(artists) = art.and_then(|v| v.get("results").and_then(|r| r.as_array()).cloned()) {
        if !artists.is_empty() {
            let q_norm = q.to_lowercase();
            let matched = artists
                .iter()
                .find(|a| a.get("artistName").and_then(|n| n.as_str()).map(|s| s.to_lowercase().trim().to_string()) == Some(q_norm.clone()))
                .or_else(|| {
                    artists.iter().find(|a| {
                        a.get("artistName")
                            .and_then(|n| n.as_str())
                            .map(|s| {
                                let low = s.to_lowercase();
                                low.contains(&q_norm) || q_norm.contains(low.trim())
                            })
                            .unwrap_or(false)
                    })
                })
                .unwrap_or(&artists[0]);

            let aid = digits_only(
                &matched
                    .get("artistId")
                    .map(|v| match v {
                        Value::Number(n) => n.to_string(),
                        Value::String(s) => s.clone(),
                        _ => String::new(),
                    })
                    .unwrap_or_default(),
            );
            if !aid.is_empty() {
                let as_url = format!("https://itunes.apple.com/lookup?id={aid}&entity=song&limit=200");
                let aa_url = format!("https://itunes.apple.com/lookup?id={aid}&entity=album&limit=200");
                let (as_res, aa_res) = tokio::join!(
                    fetch_json_timeout(c, &as_url, 8000),
                    fetch_json_timeout(c, &aa_url, 8000),
                );
                if let Some(arr) = as_res.and_then(|v| v.get("results").and_then(|r| r.as_array()).cloned()) {
                    artist_songs = arr
                        .iter()
                        .filter(|x| x.get("wrapperType").and_then(|w| w.as_str()) == Some("track"))
                        .filter_map(map_itunes_track)
                        .collect();
                }
                if let Some(arr) = aa_res.and_then(|v| v.get("results").and_then(|r| r.as_array()).cloned()) {
                    artist_albums = arr
                        .iter()
                        .filter(|x| x.get("wrapperType").and_then(|w| w.as_str()) == Some("collection"))
                        .filter_map(map_itunes_album)
                        .collect();
                }
                let avatar = artist_albums
                    .first()
                    .or_else(|| artist_songs.first())
                    .and_then(|x| x.get("cover"))
                    .and_then(|u| u.as_str())
                    .unwrap_or("/assets/ocean-glass.jpg");
                artist_profile = json!({
                    "artistId": aid,
                    "name": clean_text(matched.get("artistName").and_then(|n| n.as_str()).unwrap_or(&q), 80),
                    "genre": clean_text(matched.get("primaryGenreName").and_then(|n| n.as_str()).unwrap_or("Music"), 32),
                    "avatar": avatar
                });
            }
        }
    }

    let full_tracks: Vec<Value> = aud
        .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_audius_track)
        .collect();
    let search_songs: Vec<Value> = it_song
        .and_then(|v| v.get("results").and_then(|r| r.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_itunes_track)
        .collect();
    let search_albums: Vec<Value> = it_alb
        .and_then(|v| v.get("results").and_then(|r| r.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_itunes_album)
        .collect();
    let dz_songs: Vec<Value> = dz
        .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|d| {
            let preview = d.get("preview")?.as_str()?;
            if !preview.starts_with("https://") {
                return None;
            }
            let id = d.get("id")?.as_u64()?;
            let cover = d
                .pointer("/album/cover_big")
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("https://"))
                .unwrap_or("/assets/ocean-glass.jpg");
            Some(json!({
                "id": format!("dz-{id}"),
                "trackKey": format!("dz-{id}"),
                "source": "preview",
                "provider": "Deezer Catalog",
                "title": clean_text(d.get("title").and_then(|v| v.as_str()).unwrap_or("Song"), 140),
                "artist": clean_text(d.pointer("/artist/name").and_then(|v| v.as_str()).unwrap_or("Artist"), 80),
                "album": clean_text(d.pointer("/album/title").and_then(|v| v.as_str()).unwrap_or("Single"), 80),
                "genre": "Music",
                "cover": cover,
                "streamUrl": preview,
                "duration": 30,
                "fullDuration": d.get("duration").and_then(|v| v.as_u64()).unwrap_or(0),
                "isDownloadable": false,
                "isLive": false,
                "bpm": 112
            }))
        })
        .collect();

    let mut seen_keys = HashSet::new();
    let mut seen_ta = HashSet::new();
    let mut previews = Vec::new();
    for t in artist_songs.into_iter().chain(search_songs).chain(dz_songs) {
        let Some(k) = t.get("trackKey").and_then(|v| v.as_str()) else {
            continue;
        };
        if seen_keys.contains(k) {
            continue;
        }
        let bt = normalize_base_title(t.get("title").and_then(|v| v.as_str()).unwrap_or(""));
        let art_short: String = t
            .get("artist")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase()
            .chars()
            .take(18)
            .collect();
        let ta = format!("{bt}|{art_short}");
        if seen_ta.contains(&ta) {
            continue;
        }
        seen_keys.insert(k.to_string());
        seen_ta.insert(ta);
        previews.push(t);
    }

    let mut seen_alb = HashSet::new();
    let mut albums = Vec::new();
    for a in artist_albums.into_iter().chain(search_albums) {
        if let Some(id) = a.get("albumId").and_then(|v| v.as_str()) {
            if seen_alb.insert(id.to_string()) {
                albums.push(a);
            }
        }
    }

    if let Some(obj) = artist_profile.as_object_mut() {
        obj.insert("songCount".into(), json!(previews.len()));
        obj.insert("albumCount".into(), json!(albums.len()));
    }

    let payload = json!({
        "query": q,
        "artistProfile": artist_profile,
        "fullTracks": full_tracks,
        "previews": previews,
        "albums": albums,
        "totalSongs": previews.len() + full_tracks.len(),
        "totalAlbums": albums.len()
    });
    state.search_cache.set(cache_key, payload.clone()).await;
    Json(payload).into_response()
}

#[derive(Deserialize)]
pub struct AlbumQuery {
    pub id: Option<String>,
}

pub async fn album_tracks(State(state): State<AppState>, Query(params): Query<AlbumQuery>) -> Response {
    let album_id = digits_only(params.id.as_deref().unwrap_or(""));
    if album_id.is_empty() || album_id.len() > 20 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid album ID.", "tracks": [] })),
        )
            .into_response();
    }
    let url = format!("https://itunes.apple.com/lookup?id={album_id}&entity=song");
    let Some(data) = fetch_json_timeout(&state.http, &url, 6500).await else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "Could not load album tracklist right now.", "tracks": [] })),
        )
            .into_response();
    };
    let results = data
        .get("results")
        .and_then(|r| r.as_array())
        .cloned()
        .unwrap_or_default();
    let album = results
        .iter()
        .find(|x| x.get("wrapperType").and_then(|w| w.as_str()) == Some("collection"))
        .and_then(map_itunes_album)
        .unwrap_or(Value::Null);
    let tracks: Vec<Value> = results
        .iter()
        .filter(|x| {
            x.get("wrapperType").and_then(|w| w.as_str()) == Some("track")
                && x.get("previewUrl")
                    .and_then(|u| u.as_str())
                    .map(|s| s.starts_with("https://"))
                    .unwrap_or(false)
        })
        .filter_map(|item| {
            let mut mapped = map_itunes_track(item)?;
            let tr_num = item.get("trackNumber").and_then(|v| v.as_u64()).unwrap_or(0);
            if let Some(obj) = mapped.as_object_mut() {
                obj.insert("trackNumber".into(), json!(tr_num));
            }
            Some(mapped)
        })
        .collect();
    Json(json!({ "album": album, "tracks": tracks })).into_response()
}

#[derive(Deserialize)]
pub struct ArtworkQuery {
    pub title: Option<String>,
    pub artist: Option<String>,
}

pub async fn artwork(State(state): State<AppState>, Query(params): Query<ArtworkQuery>) -> Response {
    let raw_title = clean_text(params.title.as_deref().unwrap_or(""), 120);
    let raw_artist = clean_text(params.artist.as_deref().unwrap_or(""), 100);
    let raw_artist = VEVO_RE.replace(&TOPIC_RE.replace(&raw_artist, ""), "").trim().to_string();
    let clean_t = MULTI_WS_RE
        .replace_all(
            &PIPE_REST_RE.replace(&ARTWORK_STRIP_RE.replace_all(&raw_title, " "), ""),
            " ",
        )
        .trim()
        .to_string();
    if clean_t.is_empty() && raw_artist.is_empty() {
        return Json(json!({ "found": false })).into_response();
    }
    let cache_key = format!("{}|{}", clean_t.to_lowercase(), raw_artist.to_lowercase());
    if let Some(hit) = state.artwork_cache.get(&cache_key).await {
        return Json(hit).into_response();
    }
    let low_art = raw_artist.to_lowercase();
    let generic = raw_artist.is_empty()
        || ["youtube", "music", "unknown", "artist"]
            .iter()
            .any(|p| low_art.starts_with(p));
    let query = if generic {
        clean_t.clone()
    } else {
        format!("{raw_artist} {clean_t}")
    };
    let url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=song&limit=6",
        urlencode(&query)
    );
    let Some(data) = fetch_json_timeout(&state.http, &url, 4500).await else {
        return Json(json!({ "found": false })).into_response();
    };
    let items = data
        .get("results")
        .and_then(|r| r.as_array())
        .cloned()
        .unwrap_or_default();
    let target_title = normalize_base_title(&clean_t);
    let target_artist = extract_artist_list(&raw_artist)
        .into_iter()
        .next()
        .map(|s| s.to_lowercase())
        .unwrap_or_default();

    let mut best: Option<&Value> = None;
    let mut best_score = 0;
    for item in &items {
        if item.get("artworkUrl100").and_then(|v| v.as_str()).is_none() {
            continue;
        }
        let tn = item.get("trackName").and_then(|v| v.as_str()).unwrap_or("");
        let i_title = normalize_base_title(tn);
        let i_artist = item
            .get("artistName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let mut sc = 0;
        if !target_title.is_empty() && i_title == target_title {
            sc += 20;
        } else if target_title.len() > 2
            && (i_title.contains(&target_title) || target_title.contains(&i_title))
        {
            sc += 12;
        }
        if target_artist.len() > 2 && i_artist.contains(&target_artist) {
            sc += 16;
        }
        if JUNK_TRACK_RE.is_match(tn) {
            sc -= 20;
        }
        if sc > best_score {
            best_score = sc;
            best = Some(item);
        }
    }
    let payload = if let Some(b) = best.filter(|_| best_score >= 12) {
        let rel = b.get("releaseDate").and_then(|v| v.as_str()).unwrap_or("");
        json!({
            "found": true,
            "cover": upgrade_itunes_art(b.get("artworkUrl100").and_then(|v| v.as_str()), ""),
            "album": clean_text(b.get("collectionName").and_then(|v| v.as_str()).unwrap_or(""), 80),
            "genre": clean_text(b.get("primaryGenreName").and_then(|v| v.as_str()).unwrap_or(""), 32),
            "releaseYear": crate::util::parse_year_num(rel)
        })
    } else {
        json!({ "found": false })
    };
    state.artwork_cache.set(cache_key, payload.clone()).await;
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600"))],
        Json(payload),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct ProxyQuery {
    pub url: Option<String>,
    pub name: Option<String>,
}

pub async fn artwork_proxy(State(state): State<AppState>, Query(params): Query<ProxyQuery>) -> Response {
    let raw = params.url.unwrap_or_default().trim().to_string();
    let Ok(parsed) = url::Url::parse(&raw) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Invalid artwork URL." }))).into_response();
    };
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    let allowed = parsed.scheme() == "https"
        && (host == "i.ytimg.com"
            || host == "cdn-images.dzcdn.net"
            || host == "i.scdn.co"
            || host.ends_with(".mzstatic.com")
            || host.ends_with(".audius.co"));
    if !allowed {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Artwork host is not allowed." }))).into_response();
    }
    let safe_name = SAFE_NAME_RE
        .replace_all(&clean_text(params.name.as_deref().unwrap_or("opal-artwork"), 70), "")
        .trim()
        .to_string();
    let safe_name = if safe_name.is_empty() { "opal-artwork" } else { &safe_name };
    let Ok(resp) = state
        .http
        .get(parsed.as_str())
        .timeout(Duration::from_millis(7000))
        .send()
        .await
    else {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Could not download artwork." }))).into_response();
    };
    if !resp.status().is_success() {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Artwork unavailable." }))).into_response();
    }
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    let ext = if ct.contains("png") {
        "png"
    } else if ct.contains("webp") {
        "webp"
    } else {
        "jpg"
    };
    let Ok(bytes): Result<Bytes, _> = resp.bytes().await else {
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Artwork stream failed." }))).into_response();
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, ct),
            (header::CACHE_CONTROL, "public, max-age=86400".to_string()),
            (header::CONTENT_DISPOSITION, format!("inline; filename=\"{safe_name}.{ext}\"")),
        ],
        bytes,
    )
        .into_response()
}

fn parse_lrc_lines(lrc: &str) -> Vec<Value> {
    let mut pairs: Vec<(f64, String)> = Vec::new();
    for raw_line in lrc.lines() {
        let caps: Vec<_> = LRC_TAG_RE.captures_iter(raw_line).collect();
        if caps.is_empty() {
            continue;
        }
        let text = MULTI_WS_RE
            .replace_all(&LRC_TAG_RE.replace_all(raw_line, ""), " ")
            .trim()
            .chars()
            .take(180)
            .collect::<String>();
        if text.is_empty() {
            continue;
        }
        for c in caps {
            let mins = c.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
            let secs = c.get(2).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
            let frac = c
                .get(3)
                .map(|m| {
                    let s = m.as_str();
                    s.parse::<f64>().unwrap_or(0.0) / 10f64.powi(s.len() as i32)
                })
                .unwrap_or(0.0);
            let t = ((mins * 60.0 + secs + frac) * 100.0).round() / 100.0;
            if t.is_finite() && t >= 0.0 {
                pairs.push((t, text.clone()));
            }
        }
    }
    pairs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    pairs
        .into_iter()
        .take(450)
        .map(|(t, text)| json!({ "t": t, "text": text }))
        .collect()
}

#[derive(Deserialize)]
pub struct LyricsQuery {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: Option<String>,
    #[serde(rename = "youtubeId")]
    pub youtube_id: Option<String>,
}

pub async fn lyrics(State(state): State<AppState>, Query(params): Query<LyricsQuery>) -> Response {
    let raw_t = clean_text(params.title.as_deref().unwrap_or(""), 120);
    let raw_a = clean_text(params.artist.as_deref().unwrap_or(""), 100);
    let raw_alb = clean_text(params.album.as_deref().unwrap_or(""), 80);
    let yt_id = clean_text(params.youtube_id.as_deref().unwrap_or(""), 24);
    let dur: u64 = params
        .duration
        .as_deref()
        .and_then(|s| s.parse::<f64>().ok())
        .map(|d| d.max(0.0).round() as u64)
        .unwrap_or(0);

    let title = MULTI_WS_RE
        .replace_all(
            &DASH_OFF_RE.replace(
                &PIPE_REST_RE.replace(&LYRICS_STRIP_RE.replace_all(&raw_t, " "), ""),
                "",
            ),
            " ",
        )
        .trim()
        .to_string();
    let artist = extract_artist_list(&raw_a)
        .into_iter()
        .next()
        .unwrap_or_default();
    if title.is_empty() {
        return Json(json!({ "found": false, "synced": false, "lines": [], "plainLines": [] })).into_response();
    }
    let cache_key = format!("{}|{}", title.to_lowercase(), artist.to_lowercase());
    if let Some(hit) = state.lyrics_cache.get(&cache_key).await {
        return Json(hit).into_response();
    }

    let art_low = artist.to_lowercase();
    let usable_artist = !artist.is_empty()
        && !["youtube", "opal studio", "on your device", "unknown"]
            .iter()
            .any(|p| art_low.starts_with(p));
    let mut chosen: Option<Value> = None;

    if usable_artist {
        let mut get_url = url::Url::parse("https://lrclib.net/api/get").unwrap();
        {
            let mut qp = get_url.query_pairs_mut();
            qp.append_pair("track_name", &title);
            qp.append_pair("artist_name", &artist);
            let alb_low = raw_alb.to_lowercase();
            if !raw_alb.is_empty()
                && !["youtube", "single", "open stream", "music"]
                    .iter()
                    .any(|p| alb_low.starts_with(p))
            {
                qp.append_pair("album_name", &raw_alb);
            }
            if (16..1200).contains(&dur) {
                qp.append_pair("duration", &dur.to_string());
            }
        }
        chosen = fetch_json_timeout(&state.http, get_url.as_str(), 4500).await;
    }

    let has_synced = chosen
        .as_ref()
        .and_then(|c| c.get("syncedLyrics"))
        .and_then(|v| v.as_str())
        .map(|s| !s.is_empty())
        .unwrap_or(false);

    if !has_synced {
        let q = if usable_artist {
            format!("{artist} {title}")
        } else {
            title.clone()
        };
        let search_url = format!("https://lrclib.net/api/search?q={}", urlencode(&q));
        if let Some(Value::Array(arr)) = fetch_json_timeout(&state.http, &search_url, 5000).await {
            let t_norm = normalize_base_title(&title);
            let a_norm = artist.to_lowercase();
            let mut best: Option<Value> = None;
            let mut best_score = -1i32;
            for item in arr.into_iter().take(10) {
                let syn = item.get("syncedLyrics").and_then(|v| v.as_str()).unwrap_or("");
                let pln = item.get("plainLyrics").and_then(|v| v.as_str()).unwrap_or("");
                if syn.is_empty() && pln.is_empty() {
                    continue;
                }
                let mut sc = 0i32;
                if !syn.is_empty() {
                    sc += 30;
                }
                let it_t = normalize_base_title(item.get("trackName").and_then(|v| v.as_str()).unwrap_or(""));
                let it_a = item.get("artistName").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                if !t_norm.is_empty() && it_t == t_norm {
                    sc += 22;
                } else if !t_norm.is_empty() && it_t.contains(&t_norm) {
                    sc += 12;
                }
                if a_norm.len() > 2 && it_a.contains(&a_norm) {
                    sc += 18;
                }
                if dur > 15 {
                    if let Some(idur) = item.get("duration").and_then(|v| v.as_f64()) {
                        let diff = (dur as f64 - idur).abs();
                        if diff <= 4.0 {
                            sc += 12;
                        } else if diff <= 15.0 {
                            sc += 6;
                        } else if diff > 45.0 {
                            sc -= 8;
                        }
                    }
                }
                if sc > best_score {
                    best_score = sc;
                    best = Some(item);
                }
            }
            if let Some(b) = best {
                let b_has_sync = b
                    .get("syncedLyrics")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                let c_has_plain = chosen
                    .as_ref()
                    .and_then(|c| c.get("plainLyrics"))
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                if chosen.is_none() || b_has_sync || !c_has_plain {
                    chosen = Some(b);
                }
            }
        }
    }

    let lines = chosen
        .as_ref()
        .and_then(|c| c.get("syncedLyrics"))
        .and_then(|v| v.as_str())
        .map(parse_lrc_lines)
        .unwrap_or_default();
    let plain_lines: Vec<String> = if lines.is_empty() {
        chosen
            .as_ref()
            .and_then(|c| c.get("plainLyrics"))
            .and_then(|v| v.as_str())
            .map(|p| {
                p.lines()
                    .map(|l| MULTI_WS_RE.replace_all(l, " ").trim().to_string())
                    .filter(|l| !l.is_empty())
                    .take(260)
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let mut payload = if !lines.is_empty() || !plain_lines.is_empty() {
        json!({
            "found": true,
            "synced": !lines.is_empty(),
            "trackName": clean_text(chosen.as_ref().and_then(|c| c.get("trackName")).and_then(|v| v.as_str()).unwrap_or(""), 120),
            "artistName": clean_text(chosen.as_ref().and_then(|c| c.get("artistName")).and_then(|v| v.as_str()).unwrap_or(""), 80),
            "lines": lines,
            "plainLines": plain_lines
        })
    } else {
        json!({ "found": false, "synced": false, "lines": [], "plainLines": [] })
    };
    if !payload.get("found").and_then(|v| v.as_bool()).unwrap_or(false) && YT_ID_RE.is_match(&yt_id) {
        if let Some(yres) = run_ytm_bridge(&["lyrics", &yt_id], 7500).await {
            if yres.get("found").and_then(|v| v.as_bool()).unwrap_or(false) {
                let ylines = yres.get("lines").cloned().unwrap_or_else(|| json!([]));
                let yplain = yres.get("plainLines").cloned().unwrap_or_else(|| json!([]));
                let is_sync = yres.get("synced").and_then(|v| v.as_bool()).unwrap_or(false)
                    && ylines.as_array().map(|a| !a.is_empty()).unwrap_or(false);
                payload = json!({
                    "found": true,
                    "synced": is_sync,
                    "lines": ylines,
                    "plainLines": yplain,
                    "source": "ytmusicapi"
                });
            }
        }
    }
    state.lyrics_cache.set(cache_key, payload.clone()).await;
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600"))],
        Json(payload),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct YtIdQuery {
    pub id: Option<String>,
}

pub async fn yt_oembed(State(state): State<AppState>, Query(params): Query<YtIdQuery>) -> Response {
    let raw_id = params.id.unwrap_or_default().trim().to_string();
    if !YT_ID_RE.is_match(&raw_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid YouTube video ID." })),
        )
            .into_response();
    }
    let watch_url = format!("https://www.youtube.com/watch?v={raw_id}");
    let url = format!(
        "https://www.youtube.com/oembed?url={}&format=json",
        urlencode(&watch_url)
    );
    let thumb = format!("https://i.ytimg.com/vi/{raw_id}/hqdefault.jpg");
    match fetch_json_timeout(&state.http, &url, 5000).await {
        Some(d) => Json(json!({
            "id": raw_id,
            "title": clean_text(d.get("title").and_then(|v| v.as_str()).unwrap_or("YouTube Track"), 140),
            "artist": clean_text(d.get("author_name").and_then(|v| v.as_str()).unwrap_or("YouTube Creator"), 80),
            "thumbnail": thumb
        }))
        .into_response(),
        None => Json(json!({
            "id": raw_id,
            "title": format!("YouTube Track ({raw_id})"),
            "artist": "YouTube Stream",
            "thumbnail": thumb,
            "fallback": true
        }))
        .into_response(),
    }
}

#[derive(Deserialize)]
pub struct YtSearchQuery {
    pub q: Option<String>,
    pub max: Option<usize>,
    pub mode: Option<String>,
}

pub async fn yt_search(State(state): State<AppState>, Query(params): Query<YtSearchQuery>) -> Response {
    let q = clean_text(params.q.as_deref().unwrap_or(""), 120);
    if q.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Enter a song, artist, or genre to search.", "results": [] })),
        )
            .into_response();
    }
    let max_results = params.max.unwrap_or(20).clamp(1, 25);
    let mode = clean_text(params.mode.as_deref().unwrap_or("audio"), 20);
    let cache_key = format!("{}|{}|{}|v4", q.to_lowercase(), mode, max_results);
    if let Some(mut hit) = state.yt_search_cache.get(&cache_key).await {
        if let Some(obj) = hit.as_object_mut() {
            obj.insert("cached".into(), json!(true));
        }
        return Json(hit).into_response();
    }
    let mut results = innertube_search(&state, &q, max_results).await;
    let mut source = "innertube";
    if results.len() < 4 {
        let lim_s = max_results.to_string();
        if let Some(yres) = run_ytm_bridge(&["search", &q, &lim_s], 7500).await {
            if let Some(arr) = yres.get("results").and_then(|v| v.as_array()) {
                let mut seen: HashSet<String> = results
                    .iter()
                    .filter_map(|x| x.get("youtubeId").and_then(|v| v.as_str()).map(str::to_string))
                    .collect();
                let had_inner = !results.is_empty();
                for it in arr {
                    if let Some(id) = it.get("youtubeId").and_then(|v| v.as_str()) {
                        if seen.insert(id.to_string()) {
                            results.push(it.clone());
                        }
                    }
                }
                if results.len() > if had_inner { 1 } else { 0 } {
                    source = if had_inner { "innertube+ytmusicapi" } else { "ytmusicapi" };
                }
                results.truncate(max_results);
            }
        }
    }
    let payload = json!({
        "configured": true,
        "query": q,
        "results": results,
        "source": source,
        "cached": false
    });
    if !results.is_empty() {
        state.yt_search_cache.set(cache_key, payload.clone()).await;
    }
    Json(payload).into_response()
}

#[derive(Deserialize)]
pub struct RelatedQuery {
    pub title: Option<String>,
    pub artist: Option<String>,
    #[serde(rename = "youtubeId")]
    pub youtube_id: Option<String>,
    pub genre: Option<String>,
    pub exclude: Option<String>,
}

pub async fn related(State(state): State<AppState>, Query(params): Query<RelatedQuery>) -> Json<Value> {
    let title = clean_text(params.title.as_deref().unwrap_or(""), 120);
    let artist_raw = clean_text(params.artist.as_deref().unwrap_or(""), 120);
    let youtube_id = clean_text(params.youtube_id.as_deref().unwrap_or(""), 24);
    let genre_raw = clean_text(params.genre.as_deref().unwrap_or(""), 40);
    let exclude_key = clean_text(params.exclude.as_deref().unwrap_or(""), 60);

    let artist_list = extract_artist_list(&artist_raw);
    let primary_artist = artist_list.first().cloned().unwrap_or_default();
    let p_low = primary_artist.to_lowercase();
    let generic = matches!(
        p_low.as_str(),
        "opal studio session"
            | "youtube stream"
            | "youtube music"
            | "on your device"
            | "artist"
            | "independent artist"
            | "hindi lofi jukebox"
            | "bollywood lo-fi"
            | "various artists"
    );
    let g_low = genre_raw.to_lowercase();
    let effective_genre = if matches!(
        g_low.as_str(),
        "all" | "youtube" | "audio" | "music video" | "local file" | "live radio" | "music" | "single" | "open stream" | ""
    ) {
        "Music".to_string()
    } else {
        genre_raw
    };
    let artist_query = if generic {
        String::new()
    } else if !primary_artist.is_empty() {
        primary_artist.clone()
    } else {
        title.clone()
    };

    if artist_query.is_empty() && !YT_ID_RE.is_match(&youtube_id) {
        return Json(json!({ "source": "youtube-mix", "tracks": [], "albums": [], "peers": [] }));
    }
    let base_title = normalize_base_title(&title);
    let bt_short: String = base_title.chars().take(28).collect();
    let cache_key = format!("ytrel|{youtube_id}|{}|{bt_short}", artist_query.to_lowercase());
    if let Some(mut hit) = state.related_cache.get(&cache_key).await {
        if let Some(arr) = hit.get("tracks").and_then(|v| v.as_array()).cloned() {
            let filtered: Vec<Value> = arr
                .into_iter()
                .filter(|t| t.get("trackKey").and_then(|k| k.as_str()) != Some(exclude_key.as_str()))
                .collect();
            hit["tracks"] = json!(filtered);
        }
        return Json(hit);
    }

    let alb_url = if artist_query.is_empty() {
        None
    } else {
        Some(format!(
            "https://itunes.apple.com/search?term={}&media=music&entity=album&limit=10",
            urlencode(&artist_query)
        ))
    };

    let (mix_res, alb_json) = tokio::join!(
        async {
            if YT_ID_RE.is_match(&youtube_id) {
                if let Some(yres) = run_ytm_bridge(&["radio", &youtube_id, "36"], 8500).await {
                    if let Some(arr) = yres.get("tracks").and_then(|v| v.as_array()) {
                        if arr.len() >= 6 {
                            return (arr.clone(), "ytmusicapi-radio");
                        }
                    }
                }
            }
            let (t, _) = fetch_youtube_mix_for_seed(
                &state,
                &youtube_id,
                &title,
                &artist_query,
                &effective_genre,
                &exclude_key,
                40,
            )
            .await;
            (t, "youtube-mix")
        },
        async {
            if let Some(u) = alb_url {
                fetch_json_timeout(&state.http, &u, 4500).await
            } else {
                None
            }
        }
    );
    let (tracks, rel_source) = mix_res;
    let albums: Vec<Value> = alb_json
        .and_then(|v| v.get("results").and_then(|r| r.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_itunes_album)
        .take(10)
        .collect();

    let mut seen_keys = HashSet::new();
    if !exclude_key.is_empty() {
        seen_keys.insert(exclude_key.clone());
    }
    let mut seen_titles = HashSet::new();
    if !base_title.is_empty() {
        seen_titles.insert(base_title);
    }
    let mut clean_tracks = Vec::new();
    for t in tracks {
        let Some(k) = t.get("trackKey").and_then(|v| v.as_str()) else {
            continue;
        };
        if seen_keys.contains(k) {
            continue;
        }
        let bt = normalize_base_title(t.get("title").and_then(|v| v.as_str()).unwrap_or(""));
        if bt.len() > 2 && seen_titles.contains(&bt) {
            continue;
        }
        seen_keys.insert(k.to_string());
        if bt.len() > 2 {
            seen_titles.insert(bt);
        }
        clean_tracks.push(t);
    }

    if clean_tracks.len() < 10 && !artist_query.is_empty() {
        let extra = innertube_search(&state, &format!("{artist_query} official song"), 18).await;
        for (i, v) in extra.iter().enumerate() {
            if let Some(m) = map_yt_search_to_mix_track(v, &effective_genre, "YouTube Pick", (88 - i as i32).max(74)) {
                let k = m.get("trackKey").and_then(|x| x.as_str()).unwrap_or("");
                if seen_keys.contains(k) {
                    continue;
                }
                let bt = normalize_base_title(m.get("title").and_then(|x| x.as_str()).unwrap_or(""));
                if bt.len() > 2 && seen_titles.contains(&bt) {
                    continue;
                }
                seen_keys.insert(k.to_string());
                if bt.len() > 2 {
                    seen_titles.insert(bt);
                }
                clean_tracks.push(m);
            }
        }
    }

    let mut peers = Vec::new();
    for t in &clean_tracks {
        if let Some(a) = extract_artist_list(t.get("artist").and_then(|x| x.as_str()).unwrap_or("")).into_iter().next() {
            if a.to_lowercase() != p_low && !peers.contains(&a) && peers.len() < 4 {
                peers.push(a);
            }
        }
    }

    let payload = json!({
        "source": rel_source,
        "queryArtist": if artist_query.is_empty() { "YouTube Mix" } else { &artist_query },
        "queryGenre": effective_genre,
        "peers": peers,
        "tracks": clean_tracks.into_iter().take(32).collect::<Vec<_>>(),
        "albums": albums
    });
    state.related_cache.set(cache_key, payload.clone()).await;
    Json(payload)
}

#[derive(Deserialize)]
pub struct ForYouQuery {
    #[serde(rename = "seedTitle")]
    pub seed_title: Option<String>,
    #[serde(rename = "seedArtist")]
    pub seed_artist: Option<String>,
    #[serde(rename = "seedYoutubeId")]
    pub seed_youtube_id: Option<String>,
    pub artists: Option<String>,
    pub genres: Option<String>,
    pub exclude: Option<String>,
    pub dislikes: Option<String>,
    pub refresh: Option<String>,
}

pub async fn for_you(State(state): State<AppState>, Query(params): Query<ForYouQuery>) -> Response {
    let seed_title = clean_text(params.seed_title.as_deref().unwrap_or(""), 120);
    let seed_artist = clean_text(params.seed_artist.as_deref().unwrap_or(""), 100);
    let seed_yt = clean_text(params.seed_youtube_id.as_deref().unwrap_or(""), 24);
    let artists_raw = clean_text(params.artists.as_deref().unwrap_or(""), 200);
    let genres_raw = clean_text(params.genres.as_deref().unwrap_or(""), 120);
    let exclude_raw = clean_text(params.exclude.as_deref().unwrap_or(""), 600);
    let dislikes_raw = clean_text(params.dislikes.as_deref().unwrap_or(""), 800);
    let refresh = params.refresh.as_deref() == Some("1");

    let seed_artists = extract_artist_list(&seed_artist);
    let user_artists: Vec<String> = artists_raw
        .split(',')
        .map(|s| clean_text(s, 48))
        .filter(|s| s.len() > 1)
        .take(3)
        .collect();
    let user_genres: Vec<String> = genres_raw
        .split(',')
        .map(|s| clean_text(s, 32))
        .filter(|s| s.len() > 2)
        .take(2)
        .collect();
    let exclude_set: HashSet<String> = exclude_raw
        .split(',')
        .chain(dislikes_raw.split(','))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let primary = seed_artists
        .first()
        .or_else(|| user_artists.first())
        .cloned()
        .unwrap_or_else(|| "Eminem".to_string());
    let secondary = user_artists
        .iter()
        .find(|a| a.to_lowercase() != primary.to_lowercase())
        .cloned()
        .unwrap_or_default();
    let genre_pick = user_genres
        .first()
        .cloned()
        .unwrap_or_else(|| "Music".to_string());

    let bt_short: String = normalize_base_title(&seed_title).chars().take(28).collect();
    let cache_key = format!("ytfy|{seed_yt}|{}|{}|{bt_short}", primary.to_lowercase(), secondary.to_lowercase());
    if !refresh {
        if let Some(mut hit) = state.for_you_cache.get(&cache_key).await {
            if let Some(arr) = hit.get("tracks").and_then(|v| v.as_array()).cloned() {
                let filtered: Vec<Value> = arr
                    .into_iter()
                    .filter(|t| {
                        t.get("trackKey")
                            .and_then(|k| k.as_str())
                            .map(|k| !exclude_set.contains(k))
                            .unwrap_or(false)
                    })
                    .take(24)
                    .collect();
                hit["tracks"] = json!(filtered);
            }
            return Json(hit).into_response();
        }
    }

    let valid_yt = if YT_ID_RE.is_match(&seed_yt) { seed_yt.as_str() } else { "" };
    let exc_seed = format!("yt-{seed_yt}");
    let ((mut p_list, _), (mut s_list, _)) = tokio::join!(
        fetch_youtube_mix_for_seed(&state, valid_yt, &seed_title, &primary, &genre_pick, &exc_seed, 24),
        async {
            if secondary.is_empty() {
                (Vec::new(), String::new())
            } else {
                fetch_youtube_mix_for_seed(&state, "", "", &secondary, &genre_pick, "", 12).await
            }
        }
    );

    if refresh {
        let mut rng = rand::thread_rng();
        p_list.shuffle(&mut rng);
        s_list.shuffle(&mut rng);
    }

    let mut seen_keys = exclude_set;
    let seed_base = normalize_base_title(&seed_title);
    let mut seen_titles = HashSet::new();
    if !seed_base.is_empty() {
        seen_titles.insert(seed_base);
    }
    let mut combined: Vec<Value> = Vec::new();
    let push_clean = |combined: &mut Vec<Value>,
                      seen_keys: &mut HashSet<String>,
                      seen_titles: &mut HashSet<String>,
                      mut t: Value,
                      reason_override: Option<&str>| {
        let k = match t.get("trackKey").and_then(|x| x.as_str()) {
            Some(s) if !s.is_empty() && !seen_keys.contains(s) => s.to_string(),
            _ => return,
        };
        let bt = normalize_base_title(t.get("title").and_then(|x| x.as_str()).unwrap_or(""));
        if bt.len() > 2 && seen_titles.contains(&bt) {
            return;
        }
        seen_keys.insert(k);
        if bt.len() > 2 {
            seen_titles.insert(bt);
        }
        if let Some(r) = reason_override {
            t["reason"] = json!(r);
        }
        combined.push(t);
    };

    let max_len = p_list.len().max(s_list.len());
    let sec_label = format!("YT Mix · {secondary}");
    for i in 0..max_len {
        if combined.len() >= 28 {
            break;
        }
        if let Some(t) = p_list.get(i) {
            push_clean(&mut combined, &mut seen_keys, &mut seen_titles, t.clone(), Some("YouTube Mix"));
        }
        if i % 2 == 1 {
            if let Some(t) = s_list.get(i / 2) {
                push_clean(&mut combined, &mut seen_keys, &mut seen_titles, t.clone(), Some(&sec_label));
            }
        }
    }
    for t in s_list {
        if combined.len() >= 28 {
            break;
        }
        push_clean(&mut combined, &mut seen_keys, &mut seen_titles, t, Some(&sec_label));
    }

    if combined.len() < 8 {
        let q = if genre_pick == "Music" {
            format!("{primary} songs")
        } else {
            format!("{primary} {genre_pick} songs")
        };
        let extra = innertube_search(&state, &q, 16).await;
        for (i, v) in extra.iter().enumerate() {
            if let Some(m) = map_yt_search_to_mix_track(v, &genre_pick, "YouTube Pick", 82 - i as i32) {
                push_clean(&mut combined, &mut seen_keys, &mut seen_titles, m, Some("YouTube Pick"));
            }
        }
    }

    let peer_label = if !secondary.is_empty() {
        secondary.clone()
    } else {
        combined
            .iter()
            .filter_map(|t| extract_artist_list(t.get("artist").and_then(|x| x.as_str()).unwrap_or("")).into_iter().next())
            .find(|a| a.to_lowercase() != primary.to_lowercase())
            .unwrap_or_default()
    };

    let payload = json!({
        "source": "youtube-mix",
        "seeds": { "primary": primary, "secondary": secondary, "peer": peer_label, "genre": genre_pick },
        "tracks": combined.into_iter().take(24).collect::<Vec<_>>()
    });
    state.for_you_cache.set(cache_key, payload.clone()).await;
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=300"))],
        Json(payload),
    )
        .into_response()
}
