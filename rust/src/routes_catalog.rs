use std::{collections::HashSet, sync::LazyLock, time::Duration};

use axum::{
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    state::AppState,
    util::{
        clean_text, digits_only, extract_artist_list, fetch_deezer_similar_artists,
        fetch_json_timeout, map_audius_track, map_itunes_rss_album, map_itunes_rss_entry,
        normalize_base_title, parse_year_str, upgrade_itunes_art, urlencode, YT_ID_RE,
    },
    youtube::{fetch_youtube_mix_for_seed, innertube_search, map_yt_search_to_mix_track},
};

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

static SP_URI_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^spotify:(track|album|playlist):([A-Za-z0-9]{15,32})$").unwrap());
static SP_URI_ANY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^spotify:(track|album|playlist|artist):([A-Za-z0-9]{15,32})$").unwrap());
static SP_URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^https?://open\.spotify\.com/(?:intl-[a-z-]+/)?(track|album|playlist|artist)/([A-Za-z0-9]{15,30})").unwrap()
});
static SP_PATH_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)/(track|album|playlist)/([A-Za-z0-9]{15,32})").unwrap());
static NEXT_DATA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?s)<script id="__NEXT_DATA__"[^>]*>(.*?)</script>"#).unwrap());
static APPLE_DATA_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)<script type="application/json" id="serialized-server-data"[^>]*>(.*?)</script>"#).unwrap()
});
static OG_TITLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)<meta property="og:title" content="([^"]+)""#).unwrap());
static OG_IMAGE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)<meta property="og:image" content="(https://[^"]+)""#).unwrap());
static APPLE_DIM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"/\d+x\d+[^/]*$").unwrap());
static GENRE_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s{2,}|,|/|·").unwrap());

const CHART_COUNTRIES: &[&str] = &["in", "us", "gb", "ca", "au", "de", "fr", "jp", "br", "global"];

fn chart_label(code: &str) -> &'static str {
    match code {
        "in" => "Top 100: India",
        "us" => "Top 100: USA",
        "gb" => "Top 100: UK",
        "ca" => "Top 100: Canada",
        "au" => "Top 100: Australia",
        "de" => "Top 100: Germany",
        "fr" => "Top 100: France",
        "jp" => "Top 100: Japan",
        "br" => "Top 100: Brazil",
        "global" => "Top 100: Global",
        _ => "Top 100",
    }
}

async fn fetch_single_country_chart(state: &AppState, code: &str) -> Vec<Value> {
    let url = format!("https://itunes.apple.com/{code}/rss/topsongs/limit=100/json");
    fetch_json_timeout(&state.http, &url, 7000)
        .await
        .and_then(|v| v.pointer("/feed/entry").and_then(|e| e.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_itunes_rss_entry)
        .collect()
}

pub async fn load_top_100(state: &AppState, raw_country: &str) -> Value {
    let country = if CHART_COUNTRIES.contains(&raw_country) {
        raw_country
    } else {
        "in"
    };
    if let Some(hit) = state.top_charts_cache.get(country).await {
        return hit;
    }

    let (primary_tracks, aud_json) = if country == "global" {
        let (us, ind, gb, jp, br, aud) = tokio::join!(
            fetch_single_country_chart(state, "us"),
            fetch_single_country_chart(state, "in"),
            fetch_single_country_chart(state, "gb"),
            fetch_single_country_chart(state, "jp"),
            fetch_single_country_chart(state, "br"),
            fetch_json_timeout(&state.http, "https://api.audius.co/v1/tracks/trending?time=week&limit=45", 6500),
        );
        let lists = [us, ind, gb, jp, br];
        let max_len = lists.iter().map(|l| l.len()).max().unwrap_or(0);
        let mut merged = Vec::new();
        for i in 0..max_len {
            for l in &lists {
                if let Some(item) = l.get(i) {
                    merged.push(item.clone());
                }
            }
        }
        (merged, aud)
    } else {
        tokio::join!(
            fetch_single_country_chart(state, country),
            fetch_json_timeout(&state.http, "https://api.audius.co/v1/tracks/trending?time=week&limit=40", 6500),
        )
    };

    let aud_tracks: Vec<Value> = aud_json
        .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(map_audius_track)
        .collect();

    let mut seen_keys = HashSet::new();
    let mut seen_titles = HashSet::new();
    let mut ranked = Vec::new();
    for t in primary_tracks.into_iter().chain(aud_tracks) {
        if ranked.len() >= 100 {
            break;
        }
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
        let mut item = t;
        if let Some(obj) = item.as_object_mut() {
            obj.insert("rank".into(), json!(ranked.len() + 1));
            obj.insert("chartCountry".into(), json!(country));
        }
        ranked.push(item);
    }

    let payload = json!({
        "country": country,
        "label": chart_label(country),
        "updatedAt": chrono::Utc::now().to_rfc3339(),
        "count": ranked.len(),
        "tracks": ranked
    });
    if ranked.len() >= 20 {
        state.top_charts_cache.set(country.to_string(), payload.clone()).await;
    }
    payload
}

#[derive(Deserialize)]
pub struct CountryQuery {
    pub country: Option<String>,
}

pub async fn top_charts(State(state): State<AppState>, Query(params): Query<CountryQuery>) -> Response {
    let raw = clean_text(params.country.as_deref().unwrap_or("in"), 12).to_lowercase();
    let payload = load_top_100(&state, &raw).await;
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=600"))],
        Json(payload),
    )
        .into_response()
}

pub async fn latest_releases(State(state): State<AppState>, Query(params): Query<CountryQuery>) -> Response {
    let raw = clean_text(params.country.as_deref().unwrap_or("in"), 12).to_lowercase();
    let valid = ["in", "us", "gb", "ca", "au", "de", "fr", "jp", "br"];
    let country = if valid.contains(&raw.as_str()) { raw.as_str() } else { "in" };
    if let Some(hit) = state.latest_releases_cache.get(country).await {
        return Json(hit).into_response();
    }
    let am_url = format!("https://rss.applemarketingtools.com/api/v2/{country}/music/most-played/25/albums.json");
    let it_url = format!("https://itunes.apple.com/{country}/rss/topalbums/limit=40/json");
    let (am_r, it_r, us_r) = tokio::join!(
        fetch_json_timeout(&state.http, &am_url, 6500),
        fetch_json_timeout(&state.http, &it_url, 6500),
        async {
            if country == "us" {
                None
            } else {
                fetch_json_timeout(&state.http, "https://itunes.apple.com/us/rss/topalbums/limit=25/json", 6500).await
            }
        }
    );

    let mut seen = HashSet::new();
    let mut collected: Vec<(String, Value)> = Vec::new();
    let mut push_alb = |mut alb: Value, rel_iso: String| {
        let Some(id) = alb.get("albumId").and_then(|v| v.as_str()) else {
            return;
        };
        if !seen.insert(id.to_string()) {
            return;
        }
        let date_key = if !rel_iso.is_empty() {
            rel_iso.clone()
        } else {
            alb.get("year").and_then(|v| v.as_str()).unwrap_or("").to_string()
        };
        if let Some(obj) = alb.as_object_mut() {
            obj.insert("releaseDate".into(), json!(date_key));
            obj.insert("isLatest".into(), json!(true));
        }
        collected.push((date_key, alb));
    };

    if let Some(arr) = am_r.and_then(|v| v.pointer("/feed/results").and_then(|r| r.as_array()).cloned()) {
        for x in arr {
            let aid = digits_only(x.get("id").and_then(|v| v.as_str()).unwrap_or(""));
            if aid.is_empty() {
                continue;
            }
            let rel = x.get("releaseDate").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let art = upgrade_itunes_art(x.get("artworkUrl100").and_then(|v| v.as_str()), "/assets/solar-amber.jpg");
            let genre = x.pointer("/genres/0/name").and_then(|v| v.as_str()).unwrap_or("Latest Release");
            push_alb(
                json!({
                    "id": format!("alb-{aid}"),
                    "albumId": aid,
                    "source": "album",
                    "title": clean_text(x.get("name").and_then(|v| v.as_str()).unwrap_or("Album"), 140),
                    "artist": clean_text(x.get("artistName").and_then(|v| v.as_str()).unwrap_or("Artist"), 80),
                    "genre": clean_text(genre, 32),
                    "cover": art,
                    "year": parse_year_str(&rel),
                    "trackCount": 0
                }),
                rel,
            );
        }
    }
    for feed in [it_r, us_r].into_iter().flatten() {
        if let Some(entries) = feed.pointer("/feed/entry").and_then(|v| v.as_array()) {
            for e in entries {
                if let Some(alb) = map_itunes_rss_album(e) {
                    let rel = e.pointer("/im:releaseDate/label").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    push_alb(alb, rel);
                }
            }
        }
    }
    collected.sort_by(|a, b| b.0.cmp(&a.0));
    let albums: Vec<Value> = collected.into_iter().take(36).map(|(_, v)| v).collect();
    let payload = json!({
        "country": country,
        "updatedAt": chrono::Utc::now().to_rfc3339(),
        "albums": albums
    });
    state.latest_releases_cache.set(country.to_string(), payload.clone()).await;
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=600"))],
        Json(payload),
    )
        .into_response()
}

pub async fn editorial_playlists(State(state): State<AppState>) -> Response {
    let playlists: Vec<Value> = state
        .editorial_playlists
        .iter()
        .map(|p| {
            let mut copy = p.clone();
            if let Some(obj) = copy.as_object_mut() {
                obj.remove("query");
                obj.remove("terms");
                obj.remove("audiusQuery");
            }
            copy
        })
        .collect();
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=1800"))],
        Json(json!({ "playlists": playlists })),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct IdQuery {
    pub id: Option<String>,
}

pub async fn editorial_playlist(State(state): State<AppState>, Query(params): Query<IdQuery>) -> Response {
    let raw_id = clean_text(params.id.as_deref().unwrap_or(""), 48).to_lowercase();
    let Some(def) = state
        .editorial_playlists
        .iter()
        .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(raw_id.as_str()))
        .cloned()
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Editorial playlist not found.", "tracks": [] })),
        )
            .into_response();
    };
    if let Some(hit) = state.editorial_cache.get(&raw_id).await {
        return Json(hit).into_response();
    }

    let curator = def.get("curator").and_then(|v| v.as_str()).unwrap_or("Opal Editorial");
    let mood = def.get("mood").and_then(|v| v.as_str()).unwrap_or("Music");

    let tracks: Vec<Value> = if let Some(chart_code) = def.get("chart").and_then(|v| v.as_str()) {
        let chart = load_top_100(&state, chart_code).await;
        chart
            .get("tracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .take(40)
            .enumerate()
            .map(|(i, mut t)| {
                t["rank"] = json!(i + 1);
                t
            })
            .collect()
    } else {
        let terms: Vec<String> = def
            .get("terms")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .take(4)
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| {
                let q = def.get("query").and_then(|v| v.as_str()).unwrap_or("");
                let split: Vec<String> = q
                    .split('|')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .take(4)
                    .collect();
                if split.is_empty() {
                    vec![def.get("title").and_then(|v| v.as_str()).unwrap_or("Music").to_string()]
                } else {
                    split
                }
            });

        let search_qs: Vec<String> = terms.iter().map(|term| format!("{term} official song")).collect();
        let results = futures::future::join_all(
            search_qs
                .iter()
                .map(|q| innertube_search(&state, q, 8)),
        )
        .await;

        let buckets: Vec<Vec<Value>> = results
            .into_iter()
            .map(|list| {
                list.iter()
                    .enumerate()
                    .filter_map(|(i, v)| map_yt_search_to_mix_track(v, mood, curator, 95 - i as i32))
                    .collect()
            })
            .collect();

        let mut seen_keys = HashSet::new();
        let mut seen_titles = HashSet::new();
        let mut merged = Vec::new();
        for round in 0..8 {
            if merged.len() >= 32 {
                break;
            }
            for bucket in &buckets {
                if let Some(t) = bucket.get(round) {
                    let k = t.get("trackKey").and_then(|v| v.as_str()).unwrap_or("");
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
                    merged.push(t.clone());
                    if merged.len() >= 32 {
                        break;
                    }
                }
            }
        }
        if merged.len() < 18 {
            if let Some(first) = merged.first().cloned() {
                let vid = first.get("youtubeId").and_then(|v| v.as_str()).unwrap_or("");
                let ft = first.get("title").and_then(|v| v.as_str()).unwrap_or("");
                let fa = first.get("artist").and_then(|v| v.as_str()).unwrap_or("");
                let (rad, _) = fetch_youtube_mix_for_seed(&state, vid, ft, fa, mood, "", 24).await;
                for mut t in rad {
                    if merged.len() >= 30 {
                        break;
                    }
                    let k = t.get("trackKey").and_then(|v| v.as_str()).unwrap_or("");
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
                    t["reason"] = json!(curator);
                    merged.push(t);
                }
            }
        }
        merged
            .into_iter()
            .enumerate()
            .map(|(i, mut t)| {
                t["rank"] = json!(i + 1);
                t
            })
            .collect()
    };

    let mut pub_meta = def;
    if let Some(obj) = pub_meta.as_object_mut() {
        obj.remove("query");
        obj.remove("terms");
        obj.remove("audiusQuery");
        let covers: Vec<Value> = tracks
            .iter()
            .take(2)
            .filter_map(|t| t.get("cover").cloned())
            .filter(|v| v.as_str().map(|s| s.starts_with("https://")).unwrap_or(false))
            .collect();
        if covers.len() >= 2 {
            obj.insert("covers".into(), json!(covers));
        }
        obj.insert("trackCount".into(), json!(tracks.len()));
    }
    let track_count = tracks.len();
    let payload = json!({
        "playlist": pub_meta,
        "updatedAt": chrono::Utc::now().to_rfc3339(),
        "tracks": tracks
    });
    let cc = if track_count >= 6 {
        state.editorial_cache.set(raw_id, payload.clone()).await;
        "public, max-age=1800"
    } else {
        "no-store"
    };
    ([(header::CACHE_CONTROL, HeaderValue::from_static(cc))], Json(payload)).into_response()
}

#[derive(Deserialize)]
pub struct GenreQuery {
    pub name: Option<String>,
    pub q: Option<String>,
}

pub async fn genre_playlist(State(state): State<AppState>, Query(params): Query<GenreQuery>) -> Response {
    let name = clean_text(params.name.as_deref().unwrap_or("Genre Playlist"), 64);
    let raw_q = clean_text(params.q.as_deref().unwrap_or(""), 140);
    if raw_q.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Missing query.", "tracks": [] })),
        )
            .into_response();
    }
    let key = format!("{}|{}", name.to_lowercase(), raw_q.to_lowercase());
    if let Some(hit) = state.genre_pl_cache.get(&key).await {
        return Json(hit).into_response();
    }
    let parts: Vec<String> = GENRE_SPLIT_RE
        .split(&raw_q)
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() > 2)
        .collect();
    let terms: Vec<String> = if parts.len() >= 2 {
        parts.into_iter().take(3).collect()
    } else {
        vec![raw_q.clone()]
    };
    let search_qs: Vec<String> = terms.iter().map(|t| format!("{t} official song")).collect();
    let buckets = futures::future::join_all(
        search_qs.iter().map(|q| innertube_search(&state, q, 12)),
    )
    .await;

    let mut seen_keys = HashSet::new();
    let mut seen_titles = HashSet::new();
    let mut tracks = Vec::new();
    for round in 0..12 {
        if tracks.len() >= 30 {
            break;
        }
        for bucket in &buckets {
            if let Some(v) = bucket.get(round) {
                if let Some(mut m) = map_yt_search_to_mix_track(v, &name, &name, 96 - round as i32) {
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
                    m["rank"] = json!(tracks.len() + 1);
                    tracks.push(m);
                    if tracks.len() >= 30 {
                        break;
                    }
                }
            }
        }
    }
    if tracks.len() < 16 {
        if let Some(first) = tracks.first().cloned() {
            let vid = first.get("youtubeId").and_then(|v| v.as_str()).unwrap_or("");
            let ft = first.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let fa = first.get("artist").and_then(|v| v.as_str()).unwrap_or("");
            let (rad, _) = fetch_youtube_mix_for_seed(&state, vid, ft, fa, &name, "", 24).await;
            for mut t in rad {
                if tracks.len() >= 28 {
                    break;
                }
                let k = t.get("trackKey").and_then(|x| x.as_str()).unwrap_or("");
                if seen_keys.contains(k) {
                    continue;
                }
                let bt = normalize_base_title(t.get("title").and_then(|x| x.as_str()).unwrap_or(""));
                if bt.len() > 2 && seen_titles.contains(&bt) {
                    continue;
                }
                seen_keys.insert(k.to_string());
                if bt.len() > 2 {
                    seen_titles.insert(bt);
                }
                t["reason"] = json!(name);
                t["rank"] = json!(tracks.len() + 1);
                tracks.push(t);
            }
        }
    }
    let payload = json!({ "title": name, "subtitle": raw_q, "tracks": tracks });
    let cc = if tracks.len() >= 6 {
        state.genre_pl_cache.set(key, payload.clone()).await;
        "public, max-age=1800"
    } else {
        "no-store"
    };
    ([(header::CACHE_CONTROL, HeaderValue::from_static(cc))], Json(payload)).into_response()
}

#[derive(Deserialize)]
pub struct UrlQuery {
    pub url: Option<String>,
}

fn collect_apple_tracks(node: &Value, pl_cover: &str, seen: &mut HashSet<String>, out: &mut Vec<(String, String, String)>) {
    if out.len() >= 30 {
        return;
    }
    match node {
        Value::Object(map) => {
            let title = map.get("title").and_then(|v| v.as_str());
            let artist = map.get("artistName").and_then(|v| v.as_str());
            let is_song = map.get("duration").is_some()
                || node.pointer("/contentDescriptor/kind").and_then(|v| v.as_str()) == Some("song");
            if let (Some(t), Some(a)) = (title, artist) {
                if is_song && !t.is_empty() && !a.is_empty() {
                    let k = format!("{t}|{a}");
                    if seen.insert(k) {
                        out.push((clean_text(t, 110), clean_text(a, 80), pl_cover.to_string()));
                    }
                }
            }
            for v in map.values() {
                collect_apple_tracks(v, pl_cover, seen, out);
                if out.len() >= 30 {
                    return;
                }
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_apple_tracks(v, pl_cover, seen, out);
                if out.len() >= 30 {
                    return;
                }
            }
        }
        _ => {}
    }
}

pub async fn import_playlist(State(state): State<AppState>, Query(params): Query<UrlQuery>) -> Response {
    let raw = params.url.unwrap_or_default().trim().to_string();
    if raw.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Paste a Spotify or Apple Music URL.", "tracks": [] })),
        )
            .into_response();
    }
    if let Some(hit) = state.import_pl_cache.get(&raw).await {
        return Json(hit).into_response();
    }

    let mut sp_type = String::new();
    let mut sp_id = String::new();
    if let Some(caps) = SP_URI_RE.captures(&raw) {
        sp_type = caps[1].to_lowercase();
        sp_id = caps[2].to_string();
    } else if let Ok(u) = url::Url::parse(&raw) {
        if u.scheme() == "https" && matches!(u.host_str(), Some("open.spotify.com") | Some("play.spotify.com")) {
            if let Some(caps) = SP_PATH_RE.captures(u.path()) {
                sp_type = caps[1].to_lowercase();
                sp_id = caps[2].to_string();
            }
        }
    }

    let provider: &str;
    let pl_title: String;
    let pl_cover: String;
    let seeds: Vec<(String, String, String)>;

    if !sp_id.is_empty() {
        provider = "Spotify";
        let embed = format!("https://open.spotify.com/embed/{sp_type}/{sp_id}");
        let Ok(resp) = state
            .http
            .get(&embed)
            .timeout(Duration::from_millis(7500))
            .header("User-Agent", BROWSER_UA)
            .send()
            .await
        else {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Could not reach Spotify.", "tracks": [] }))).into_response();
        };
        let Ok(html) = resp.text().await else {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Spotify response unreadable.", "tracks": [] }))).into_response();
        };
        let Some(nd) = NEXT_DATA_RE.captures(&html).and_then(|c| c.get(1)).map(|m| m.as_str()) else {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "Could not read that Spotify link. Make sure the playlist is public.", "tracks": [] }))).into_response();
        };
        let Ok(parsed) = serde_json::from_str::<Value>(nd) else {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Invalid Spotify embed data.", "tracks": [] }))).into_response();
        };
        let entity = parsed.pointer("/props/pageProps/state/data/entity").cloned().unwrap_or(Value::Null);
        pl_title = clean_text(
            entity.get("name").or_else(|| entity.get("title")).and_then(|v| v.as_str()).unwrap_or("Spotify Playlist"),
            90,
        );
        pl_cover = entity
            .pointer("/coverArt/sources/0/url")
            .or_else(|| entity.pointer("/visualIdentity/image/0/url"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if sp_type == "track" {
            let artist_name = entity
                .get("artists")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|a| a.get("name").and_then(|n| n.as_str())).collect::<Vec<_>>().join(", "))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| entity.get("subtitle").and_then(|v| v.as_str()).unwrap_or("").to_string());
            seeds = vec![(pl_title.clone(), clean_text(&artist_name, 80), pl_cover.clone())];
        } else {
            seeds = entity
                .get("trackList")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .take(30)
                .filter_map(|t| {
                    let ti = clean_text(t.get("title").and_then(|v| v.as_str()).unwrap_or(""), 110);
                    if ti.is_empty() {
                        return None;
                    }
                    let ar = clean_text(&t.get("subtitle").and_then(|v| v.as_str()).unwrap_or("").replace('\u{00a0}', " "), 80);
                    Some((ti, ar, pl_cover.clone()))
                })
                .collect();
        }
    } else {
        let Ok(u) = url::Url::parse(&raw) else {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Paste a public open.spotify.com or music.apple.com link.", "tracks": [] }))).into_response();
        };
        if u.scheme() != "https" || u.host_str() != Some("music.apple.com") {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Paste a public open.spotify.com or music.apple.com link.", "tracks": [] }))).into_response();
        }
        provider = "Apple Music";
        let Ok(resp) = state
            .http
            .get(u.as_str())
            .timeout(Duration::from_millis(8500))
            .header("User-Agent", BROWSER_UA)
            .send()
            .await
        else {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Could not reach Apple Music.", "tracks": [] }))).into_response();
        };
        let Ok(html) = resp.text().await else {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Apple Music response unreadable.", "tracks": [] }))).into_response();
        };
        let Some(sm) = APPLE_DATA_RE.captures(&html).and_then(|c| c.get(1)).map(|m| m.as_str()) else {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "Could not read tracks from that Apple Music link.", "tracks": [] }))).into_response();
        };
        let og_title = OG_TITLE_RE
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str())
            .unwrap_or("Apple Music Playlist");
        pl_title = clean_text(&og_title.replace(" on Apple Music", ""), 90);
        let og_img = OG_IMAGE_RE
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str())
            .unwrap_or("");
        pl_cover = APPLE_DIM_RE.replace(og_img, "/600x600bb.jpg").to_string();
        let Ok(parsed) = serde_json::from_str::<Value>(sm) else {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Invalid Apple Music data.", "tracks": [] }))).into_response();
        };
        let mut seen = HashSet::new();
        let mut found = Vec::new();
        collect_apple_tracks(&parsed, &pl_cover, &mut seen, &mut found);
        seeds = found;
    }

    if seeds.is_empty() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("No tracks found in that {provider} link."), "tracks": [] })),
        )
            .into_response();
    }

    // Pace YouTube Innertube lookups in batches of 3 (fast, zero burst throttling)
    let label = format!("{provider} Import");
    let capped: Vec<_> = seeds.iter().take(14).collect();
    let mut tracks = Vec::new();
    let mut seen_keys = HashSet::new();
    for (ci, chunk) in capped.chunks(3).enumerate() {
        let qs: Vec<String> = chunk.iter().map(|(t, a, _)| format!("{t} {a}").trim().to_string()).collect();
        let res = futures::future::join_all(
            qs.iter().map(|q| innertube_search(&state, q, 4)),
        )
        .await;
        for (bi, hits) in res.into_iter().enumerate() {
            let (st, sa, sc) = chunk[bi];
            let norm_t = normalize_base_title(st);
            let t_words: Vec<&str> = norm_t.split_whitespace().filter(|w| w.len() > 2).collect();
            let norm_a = sa.to_lowercase();
            let a_words: Vec<&str> = norm_a.split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() > 2).collect();
            let best = hits.iter().filter_map(|v| {
                let dur = v.get("duration").and_then(|d| d.as_u64()).unwrap_or(0);
                if !(115..=480).contains(&dur) {
                    return None;
                }
                let hay = format!(
                    "{} {}",
                    v.get("title").and_then(|x| x.as_str()).unwrap_or(""),
                    v.get("artist").and_then(|x| x.as_str()).unwrap_or("")
                )
                .to_lowercase();
                let t_hits = t_words.iter().filter(|w| hay.contains(**w)).count();
                let need_t = if t_words.is_empty() { 1 } else { ((t_words.len() * 6 + 9) / 10).max(1) };
                if !t_words.is_empty() && t_hits < need_t {
                    return None;
                }
                let a_hits = a_words.iter().filter(|w| hay.contains(**w)).count();
                if !a_words.is_empty() && a_hits == 0 {
                    return None;
                }
                Some((t_hits * 4 + a_hits * 3, v))
            }).max_by_key(|(s, _)| *s).map(|(_, v)| v);
            if let Some(v) = best {
                if let Some(mut m) = map_yt_search_to_mix_track(v, &label, &label, 96 - (ci * 3 + bi) as i32) {
                    let k = m.get("trackKey").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    if seen_keys.insert(k) {
                        if !st.is_empty() {
                            m["title"] = json!(clean_text(st, 110));
                        }
                        if !sa.is_empty() {
                            m["artist"] = json!(clean_text(sa, 72));
                        }
                        if !sc.is_empty() {
                            m["cover"] = json!(sc);
                        }
                        m["rank"] = json!(tracks.len() + 1);
                        tracks.push(m);
                    }
                }
            }
        }
    }

    let final_cover = if !pl_cover.is_empty() {
        pl_cover
    } else {
        tracks.first().and_then(|t| t.get("cover")).and_then(|v| v.as_str()).unwrap_or("").to_string()
    };
    let payload = json!({
        "provider": provider,
        "title": pl_title,
        "cover": final_cover,
        "totalFound": seeds.len(),
        "tracks": tracks,
        "sourceUrl": raw
    });
    let cc = if tracks.len() >= seeds.len().min(6) {
        state.import_pl_cache.set(raw, payload.clone()).await;
        "public, max-age=1200"
    } else {
        "no-store"
    };
    ([(header::CACHE_CONTROL, HeaderValue::from_static(cc))], Json(payload)).into_response()
}

pub async fn spotify_oembed(State(state): State<AppState>, Query(params): Query<UrlQuery>) -> Response {
    let raw = params.url.unwrap_or_default().trim().to_string();
    let (sp_type, sp_id) = if let Some(c) = SP_URL_RE.captures(&raw) {
        (c[1].to_lowercase(), c[2].to_string())
    } else if let Some(c) = SP_URI_ANY_RE.captures(&raw) {
        (c[1].to_lowercase(), c[2].to_string())
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Paste a valid open.spotify.com track, album, playlist, or artist link." })),
        )
            .into_response();
    };
    let canonical = format!("https://open.spotify.com/{sp_type}/{sp_id}");
    let embed_url = format!("https://open.spotify.com/embed/{sp_type}/{sp_id}?utm_source=generator&theme=0");
    if let Some(hit) = state.spotify_oembed_cache.get(&canonical).await {
        return Json(hit).into_response();
    }
    let oembed = format!("https://open.spotify.com/oembed?url={}", urlencode(&canonical));
    let payload = match fetch_json_timeout(&state.http, &oembed, 5000).await {
        Some(d) => {
            let thumb = d
                .get("thumbnail_url")
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("https://"))
                .unwrap_or("/assets/ocean-glass.jpg");
            json!({
                "ok": true,
                "type": sp_type,
                "id": sp_id,
                "url": canonical,
                "embedUrl": embed_url,
                "title": clean_text(d.get("title").and_then(|v| v.as_str()).unwrap_or(&format!("Spotify {sp_type}")), 140),
                "thumbnail": thumb
            })
        }
        None => json!({
            "ok": true,
            "type": sp_type,
            "id": sp_id,
            "url": canonical,
            "embedUrl": embed_url,
            "title": format!("Spotify {sp_type}"),
            "thumbnail": "/assets/ocean-glass.jpg"
        }),
    };
    state.spotify_oembed_cache.set(canonical, payload.clone()).await;
    Json(payload).into_response()
}

#[derive(Deserialize)]
pub struct VideoSugQuery {
    pub artist: Option<String>,
    pub title: Option<String>,
    pub exclude: Option<String>,
}

pub async fn video_suggestions(State(state): State<AppState>, Query(params): Query<VideoSugQuery>) -> Json<Value> {
    let artist_raw = clean_text(params.artist.as_deref().unwrap_or(""), 100);
    let title_raw = clean_text(params.title.as_deref().unwrap_or(""), 120);
    let exclude_id = clean_text(params.exclude.as_deref().unwrap_or(""), 20);
    let primary = extract_artist_list(&artist_raw).into_iter().next().unwrap_or_default();
    let p_low = primary.to_lowercase();
    let base_q = if !primary.is_empty() && !matches!(p_low.as_str(), "artist" | "youtube music" | "youtube stream" | "various artists") {
        primary
    } else if !title_raw.is_empty() {
        title_raw.clone()
    } else {
        "trending music".to_string()
    };
    let t_short: String = title_raw.to_lowercase().chars().take(28).collect();
    let cache_key = format!("{}|{t_short}|{exclude_id}", base_q.to_lowercase());
    if let Some(hit) = state.video_sug_cache.get(&cache_key).await {
        return Json(hit);
    }

    let peers = fetch_deezer_similar_artists(&state.http, &base_q, 3).await;
    let mut queries = vec![(format!("{base_q} official music video"), format!("More {base_q}"))];
    for p in peers.iter().take(2) {
        queries.push((format!("{p} official music video"), format!("Similar · {p}")));
    }
    let buckets = futures::future::join_all(
        queries.iter().map(|(q, _)| innertube_search(&state, q, 8)),
    )
    .await;

    let mut seen = HashSet::new();
    if !exclude_id.is_empty() {
        seen.insert(exclude_id);
    }
    let base_title = normalize_base_title(&title_raw);
    let mut videos = Vec::new();
    for i in 0..8 {
        if videos.len() >= 16 {
            break;
        }
        for (bi, bucket) in buckets.iter().enumerate() {
            if let Some(r) = bucket.get(i) {
                let vid = r.get("youtubeId").and_then(|v| v.as_str()).unwrap_or("");
                if !YT_ID_RE.is_match(vid) || !seen.insert(vid.to_string()) {
                    continue;
                }
                let t = r.get("title").and_then(|v| v.as_str()).unwrap_or("");
                if !base_title.is_empty() && normalize_base_title(t) == base_title {
                    continue;
                }
                let hq = format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg");
                videos.push(json!({
                    "id": format!("yt-{vid}"),
                    "trackKey": format!("yt-{vid}"),
                    "source": "youtube",
                    "youtubeId": vid,
                    "title": t,
                    "artist": r.get("artist").and_then(|v| v.as_str()).unwrap_or("YouTube Music"),
                    "cover": hq,
                    "thumbnail": r.get("thumbnail").and_then(|v| v.as_str()).unwrap_or(&hq),
                    "duration": r.get("duration").and_then(|v| v.as_u64()).unwrap_or(0),
                    "isLive": false,
                    "reason": queries[bi].1
                }));
                if videos.len() >= 16 {
                    break;
                }
            }
        }
    }
    let payload = json!({ "ok": true, "peers": peers, "videos": videos });
    state.video_sug_cache.set(cache_key, payload.clone()).await;
    Json(payload)
}

#[derive(Deserialize)]
pub struct VideoCatQuery {
    pub category: Option<String>,
}

pub async fn video_catalog(State(state): State<AppState>, Query(params): Query<VideoCatQuery>) -> Json<Value> {
    let raw = clean_text(params.category.as_deref().unwrap_or("all"), 24).to_lowercase();
    let (cat, queries): (&str, &[&str]) = match raw.as_str() {
        "trending" => ("trending", &["trending official music video global", "top hits official music video"]),
        "hindi" => ("hindi", &["latest bollywood official music video T-Series", "arijit singh official music video"]),
        "punjabi" => ("punjabi", &["punjabi hit official music video 2025 2026", "diljit karan aujla ap dhillon official video"]),
        "hiphop" => ("hiphop", &["hip hop rap official music video VEVO", "indian hip hop official music video"]),
        "pop" => ("pop", &["pop hits official music video VEVO", "billboard hot 100 official music video"]),
        "electronic" => ("electronic", &["electronic edm official music video", "house dance official music video"]),
        "chill" => ("chill", &["sza frank ocean daniel caesar official video", "prateek kuhad anuv jain official video"]),
        _ => ("all", &["top official music video 2026", "latest hindi official music video", "punjabi official music video"]),
    };
    if let Some(hit) = state.video_cat_cache.get(cat).await {
        return Json(hit);
    }
    let buckets = futures::future::join_all(queries.iter().map(|q| innertube_search(&state, q, 14))).await;
    let mut seen = HashSet::new();
    let mut videos = Vec::new();
    let reason = if cat == "all" {
        "Official Video".to_string()
    } else {
        cat.to_uppercase()
    };
    for i in 0..14 {
        if videos.len() >= 28 {
            break;
        }
        for bucket in &buckets {
            if let Some(r) = bucket.get(i) {
                let vid = r.get("youtubeId").and_then(|v| v.as_str()).unwrap_or("");
                if !YT_ID_RE.is_match(vid) || !seen.insert(vid.to_string()) {
                    continue;
                }
                let hq = format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg");
                videos.push(json!({
                    "id": format!("yt-{vid}"),
                    "trackKey": format!("yt-{vid}"),
                    "source": "youtube",
                    "youtubeId": vid,
                    "title": r.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                    "artist": r.get("artist").and_then(|v| v.as_str()).unwrap_or("YouTube Music"),
                    "cover": hq,
                    "thumbnail": r.get("thumbnail").and_then(|v| v.as_str()).unwrap_or(&hq),
                    "duration": r.get("duration").and_then(|v| v.as_u64()).unwrap_or(0),
                    "isLive": false,
                    "reason": reason
                }));
                if videos.len() >= 28 {
                    break;
                }
            }
        }
    }
    let payload = json!({ "ok": true, "category": cat, "videos": videos });
    state.video_cat_cache.set(cat.to_string(), payload.clone()).await;
    Json(payload)
}
