use std::{collections::HashSet, sync::LazyLock, time::Duration};

use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use url::form_urlencoded;

pub static YT_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{11}$").unwrap());
pub static AUDIUS_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9]{3,20}$").unwrap());
pub static ART_DIM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)/\d+x\d+bb\.(jpg|png|webp)$").unwrap());
pub static YEAR_PREFIX_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d{4})").unwrap());
pub static LONG_MIX_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(\d+\s*(?:h|hr|hrs|hour|hours)\b|(?:20|30|45|60|90|120|180)\s*(?:m|min|mins|minute|minutes)\b|jukebox|full\s*album|non[- ]?stop|mega\s*mix|continuous(?:\s*mix)?|dj\s*set|compilation|audio\s*jukebox|back\s*to\s*back|top\s+\d+\s+songs|best\s+of\b|playlist\b|lofi\s+beats?\s+to|study\s+beats|sleep\s+music|full\s+concert|podcast|mashup\s+mix|party\s+mix|bollywood\s+mix|all\s+songs\b|hits\s+jukebox|love\s+songs\s+jukebox|relaxing\s+music|hours?\s+of)\b").unwrap()
});
pub static LIVE_STREAM_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(live\s*(?:stream|concert|session|performance|at\b|from\b|in\b|on\b|tour|show|radio|24\s*/\s*7|now|event|festival|unplugged)|24\s*/\s*7|tiny\s*desk|boiler\s*room|coachella|lollapalooza|rolling\s*loud|npr\s*music|\(\s*live\s*\)|\[\s*live\s*\]|mtv\s+unplugged|\blive\s+hd\b|streaming\s+now|radio\s+station)\b").unwrap()
});
pub static JUNK_TRACK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(karaoke|ringtone|8d\s*audio|slowed|reverb|nightcore|sped\s*up|chipmunks?|alvin\s+and\s+the|kids\s*bop|lullaby|tribute|minus\s*one|piano\s*cover|guitar\s*cover|violin\s*cover|acoustic\s*cover|cover\s*version|instrumental\s*cover|commentary|skit|interview|made\s*famous\s*by|in\s*the\s*style\s*of|jukebox|non[- ]?stop|full\s*album|compilation|audio\s*jukebox|podcast|live\s+at|live\s+from|live\s+concert|tiny\s+desk)\b").unwrap()
});
pub static YT_NOISE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(reaction|reacts\b|stand\s*up|comedy|podcast|interview|trailer\b|teaser\b|behind\s*the\s*scenes|making\s*of|quantum\s+physics|historians|celebrities|review\b|roast\b|news\b|ukraine|russia|gta\s*\d|gameplay|tutorial|unboxing|vlog|prank|whatsapp\s+status|ringtone|tiktok\s+compilation|full\s+album|playlist\b|24\s*/\s*7|live\s+stream|extended\s+\d+\s*min|mashup|dance\s+practice|trap\s+remix|bass\s+boosted|miami\s+remix)\b").unwrap()
});
pub static NON_MUSIC_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(reaction|reacts\b|trailer\b|teaser\b|making\s*of|behind\s*the\s*scenes|\bbts\b|interview|podcast|review\b|whatsapp\s+status|ringtone|upcoming\s+songs|stage\s+performance|awards?\s+stage|live\s+performance|concert\s+clip)\b").unwrap()
});
pub static OFFICIAL_LABEL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(t-series|sony\s*music|universal\s*music|zee\s*music|yrf|yash\s*raj|warner\s*music|atlantic\s*records?|hybe\s*labels?|saregama|tips\s*official|speed\s*records?|desi\s*melodies|panorama\s*music|def\s*jam|interscope|republic\s*records?|columbia\s*records?|rca\s*records?|capitol\s*records?|emi\s*records?|polydor|geffen|jyp|smtown|yg\s*entertainment|spinnin|monstercat|ultra\s*music)\b").unwrap()
});

static PAREN_META_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\((?:from|feat\.?|ft\.?|with|official|remaster|remix|version|live|acoustic|slowed|reverb|lofi|lo-fi|extended|radio|bonus)[^)]*\)").unwrap()
});
static BRACKET_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[[^\]]*\]").unwrap());
static DASH_SUFFIX_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*-\s*(single|ep|from|remaster|remix|version|live|acoustic|slowed|reverb|edit|official).*$").unwrap()
});
static NON_ALNUM_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9 ]+").unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s{2,}").unwrap());
static ARTIST_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\||\band\b|/)\s*").unwrap());
static ARTIST_TOPIC_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*-\s*topic$").unwrap());
static ARTIST_VEVO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)vevo$").unwrap());
static CTRL_WS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\r\n\x00-\x1f\x7f]+").unwrap());

pub fn clean_text(raw: &str, max_chars: usize) -> String {
    let unesc = raw
        .replace("&amp;", "&")
        .replace("&#39;", "'")
        .replace("&quot;", "\"");
    let cleaned = CTRL_WS_RE.replace_all(&unesc, " ");
    cleaned.trim().chars().take(max_chars).collect()
}

pub fn urlencode(s: &str) -> String {
    form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

pub fn normalize_base_title(raw: &str) -> String {
    let s = raw.to_lowercase();
    let s = PAREN_META_RE.replace_all(&s, " ");
    let s = BRACKET_RE.replace_all(&s, " ");
    let s = DASH_SUFFIX_RE.replace_all(&s, " ");
    let s = NON_ALNUM_RE.replace_all(&s, " ");
    MULTI_WS_RE.replace_all(&s, " ").trim().to_string()
}

pub fn extract_artist_list(raw: &str) -> Vec<String> {
    let cleaned = clean_text(raw, 120);
    let cleaned = ARTIST_TOPIC_RE.replace(&cleaned, "");
    let cleaned = ARTIST_VEVO_RE.replace(&cleaned, "");
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for part in ARTIST_SPLIT_RE.split(&cleaned) {
        let p = part.trim();
        if p.len() > 1
            && !matches!(
                p.to_lowercase().as_str(),
                "various artists" | "original" | "soundtrack"
            )
            && seen.insert(p.to_lowercase())
        {
            out.push(p.to_string());
            if out.len() >= 3 {
                break;
            }
        }
    }
    out
}

pub fn parse_yt_clock_sec(text: &str) -> u64 {
    let s = text.trim();
    if s.is_empty() || s.to_lowercase().contains("live") {
        return 0;
    }
    let parts: Vec<u64> = s
        .split(':')
        .filter_map(|p| p.parse::<u64>().ok())
        .collect();
    let total_parts = s.split(':').count();
    if parts.len() != total_parts {
        return 0;
    }
    match parts.as_slice() {
        [m, sec] => m * 60 + sec,
        [h, m, sec] => h * 3600 + m * 60 + sec,
        _ => 0,
    }
}

pub fn upgrade_itunes_art(raw: Option<&str>, fallback: &str) -> String {
    match raw {
        Some(s) if s.starts_with("https://") => {
            ART_DIM_RE.replace(s, "/1200x1200bb.$1").to_string()
        }
        _ => fallback.to_string(),
    }
}

pub fn parse_year_num(raw: &str) -> u32 {
    YEAR_PREFIX_RE
        .captures(raw)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<u32>().ok())
        .unwrap_or(0)
}

pub fn parse_year_str(raw: &str) -> String {
    YEAR_PREFIX_RE
        .captures(raw)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_default()
}

pub async fn fetch_json_timeout(client: &Client, url: &str, timeout_ms: u64) -> Option<Value> {
    let resp = client
        .get(url)
        .timeout(Duration::from_millis(timeout_ms))
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<Value>().await.ok()
}

pub fn digits_only(raw: &str) -> String {
    raw.chars().filter(|c| c.is_ascii_digit()).collect()
}

pub fn map_audius_track(item: &Value) -> Option<Value> {
    let id = item.get("id")?.as_str()?;
    if !AUDIUS_ID_RE.is_match(id) {
        return None;
    }
    let art = item
        .pointer("/artwork/1000x1000")
        .or_else(|| item.pointer("/artwork/480x480"))
        .or_else(|| item.pointer("/artwork/150x150"))
        .and_then(|v| v.as_str())
        .filter(|s| s.starts_with("https://"))
        .unwrap_or("/assets/ocean-glass.jpg");
    let dur = item
        .get("duration")
        .and_then(|v| v.as_f64())
        .map(|d| d.max(0.0).round() as u64)
        .unwrap_or(0);
    let title = clean_text(item.get("title").and_then(|v| v.as_str()).unwrap_or(""), 140);
    let artist = clean_text(
        item.pointer("/user/name").and_then(|v| v.as_str()).unwrap_or(""),
        80,
    );
    let genre = clean_text(item.get("genre").and_then(|v| v.as_str()).unwrap_or(""), 32);
    Some(json!({
        "id": format!("aud-{id}"),
        "trackKey": format!("aud-{id}"),
        "source": "stream",
        "provider": "Audius",
        "title": if title.is_empty() { "Untitled Track".into() } else { title },
        "artist": if artist.is_empty() { "Independent Artist".into() } else { artist },
        "album": if genre.is_empty() { "Open Stream".into() } else { genre.clone() },
        "genre": if genre.is_empty() { "Electronic".into() } else { genre },
        "cover": art,
        "streamUrl": format!("https://api.audius.co/v1/tracks/{id}/stream"),
        "duration": dur,
        "isDownloadable": false,
        "isLive": false,
        "bpm": 100
    }))
}

pub fn map_itunes_track(item: &Value) -> Option<Value> {
    let preview = item.get("previewUrl")?.as_str()?;
    if !preview.starts_with("https://") {
        return None;
    }
    let tid = digits_only(
        &item
            .get("trackId")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default(),
    );
    if tid.is_empty() {
        return None;
    }
    let art = upgrade_itunes_art(
        item.get("artworkUrl100").and_then(|v| v.as_str()),
        "/assets/rose-quartz.jpg",
    );
    let rel = item
        .get("releaseDate")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let full_dur = item
        .get("trackTimeMillis")
        .and_then(|v| v.as_f64())
        .map(|ms| (ms / 1000.0).round() as u64)
        .unwrap_or(0);
    let title = clean_text(
        item.get("trackName").and_then(|v| v.as_str()).unwrap_or(""),
        140,
    );
    let artist = clean_text(
        item.get("artistName").and_then(|v| v.as_str()).unwrap_or(""),
        80,
    );
    let album = clean_text(
        item.get("collectionName")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        80,
    );
    let genre = clean_text(
        item.get("primaryGenreName")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        32,
    );
    Some(json!({
        "id": format!("it-{tid}"),
        "trackKey": format!("it-{tid}"),
        "source": "preview",
        "provider": "Global Catalog",
        "title": if title.is_empty() { "Song Preview".into() } else { title },
        "artist": if artist.is_empty() { "Artist".into() } else { artist },
        "album": if album.is_empty() { "Single".into() } else { album },
        "genre": if genre.is_empty() { "Pop".into() } else { genre },
        "cover": art,
        "streamUrl": preview,
        "duration": 30,
        "fullDuration": full_dur,
        "releaseYear": parse_year_num(rel),
        "isDownloadable": false,
        "isLive": false,
        "bpm": 108
    }))
}

pub fn map_itunes_rss_entry(entry: &Value) -> Option<Value> {
    let id_raw = entry
        .pointer("/id/attributes/im:id")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let id = digits_only(id_raw);
    if id.is_empty() {
        return None;
    }
    let links: Vec<&Value> = match entry.get("link") {
        Some(Value::Array(arr)) => arr.iter().collect(),
        Some(obj) => vec![obj],
        None => Vec::new(),
    };
    let preview = links.into_iter().find_map(|l| {
        let typ = l.pointer("/attributes/type").and_then(|v| v.as_str())?;
        if typ.contains("audio") {
            l.pointer("/attributes/href")
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("https://"))
        } else {
            None
        }
    })?;
    let imgs = entry
        .get("im:image")
        .and_then(|v| v.as_array())
        .map(|a| a.as_slice())
        .unwrap_or(&[]);
    let raw_img = imgs.last().and_then(|v| v.get("label")).and_then(|v| v.as_str());
    let cover = upgrade_itunes_art(raw_img, "/assets/rose-quartz.jpg");
    let title = clean_text(
        entry.pointer("/im:name/label").and_then(|v| v.as_str()).unwrap_or(""),
        140,
    );
    let artist = clean_text(
        entry.pointer("/im:artist/label").and_then(|v| v.as_str()).unwrap_or(""),
        80,
    );
    let album = clean_text(
        entry
            .pointer("/im:collection/im:name/label")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        80,
    );
    let genre = clean_text(
        entry
            .pointer("/category/attributes/label")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        32,
    );
    Some(json!({
        "id": format!("it-{id}"),
        "trackKey": format!("it-{id}"),
        "source": "preview",
        "provider": "Chart Song",
        "title": if title.is_empty() { "Song".into() } else { title },
        "artist": if artist.is_empty() { "Artist".into() } else { artist },
        "album": if album.is_empty() { "Single".into() } else { album },
        "genre": if genre.is_empty() { "Pop".into() } else { genre },
        "cover": cover,
        "streamUrl": preview,
        "duration": 30,
        "isDownloadable": false,
        "isLive": false,
        "bpm": 108
    }))
}

pub fn map_itunes_rss_album(entry: &Value) -> Option<Value> {
    let album_id = digits_only(
        entry
            .pointer("/id/attributes/im:id")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );
    if album_id.is_empty() {
        return None;
    }
    let imgs = entry
        .get("im:image")
        .and_then(|v| v.as_array())
        .map(|a| a.as_slice())
        .unwrap_or(&[]);
    let raw_img = imgs.last().and_then(|v| v.get("label")).and_then(|v| v.as_str());
    let cover = upgrade_itunes_art(raw_img, "/assets/midnight-jade.jpg");
    let rel = entry
        .pointer("/im:releaseDate/label")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let title = clean_text(
        entry.pointer("/im:name/label").and_then(|v| v.as_str()).unwrap_or(""),
        140,
    );
    let artist = clean_text(
        entry.pointer("/im:artist/label").and_then(|v| v.as_str()).unwrap_or(""),
        80,
    );
    let genre = clean_text(
        entry
            .pointer("/category/attributes/label")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        32,
    );
    let track_count = entry
        .pointer("/im:itemCount/label")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    Some(json!({
        "id": format!("alb-{album_id}"),
        "albumId": album_id,
        "source": "album",
        "title": if title.is_empty() { "Album".into() } else { title },
        "artist": if artist.is_empty() { "Artist".into() } else { artist },
        "genre": if genre.is_empty() { "Album".into() } else { genre },
        "cover": cover,
        "year": parse_year_str(rel),
        "trackCount": track_count
    }))
}

pub fn map_itunes_album(item: &Value) -> Option<Value> {
    let album_id = digits_only(
        &item
            .get("collectionId")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default(),
    );
    if album_id.is_empty() {
        return None;
    }
    let cover = upgrade_itunes_art(
        item.get("artworkUrl100").and_then(|v| v.as_str()),
        "/assets/solar-amber.jpg",
    );
    let rel = item
        .get("releaseDate")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let title = clean_text(
        item.get("collectionName")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        140,
    );
    let artist = clean_text(
        item.get("artistName").and_then(|v| v.as_str()).unwrap_or(""),
        80,
    );
    let genre = clean_text(
        item.get("primaryGenreName")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        32,
    );
    let track_count = item
        .get("trackCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    Some(json!({
        "id": format!("alb-{album_id}"),
        "albumId": album_id,
        "source": "album",
        "title": if title.is_empty() { "Album".into() } else { title },
        "artist": if artist.is_empty() { "Artist".into() } else { artist },
        "genre": if genre.is_empty() { "Music".into() } else { genre },
        "cover": cover,
        "year": parse_year_str(rel),
        "trackCount": track_count
    }))
}

pub async fn fetch_deezer_similar_artists(client: &Client, artist: &str, limit: usize) -> Vec<String> {
    if artist.trim().is_empty() {
        return Vec::new();
    }
    let search_url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=2",
        urlencode(artist)
    );
    let Some(data) = fetch_json_timeout(client, &search_url, 4000).await else {
        return Vec::new();
    };
    let Some(aid) = data
        .pointer("/data/0/id")
        .and_then(|v| v.as_u64())
    else {
        return Vec::new();
    };
    let rel_url = format!("https://api.deezer.com/artist/{aid}/related?limit={limit}");
    let Some(rel) = fetch_json_timeout(client, &rel_url, 4000).await else {
        return Vec::new();
    };
    rel.get("data")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(|s| clean_text(s, 60)))
                .filter(|s| !s.is_empty())
                .take(limit)
                .collect()
        })
        .unwrap_or_default()
}
