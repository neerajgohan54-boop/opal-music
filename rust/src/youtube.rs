use std::{collections::HashSet, sync::LazyLock, time::Duration};

use regex::Regex;
use serde_json::{json, Value};

use crate::{
    state::AppState,
    util::{
        clean_text, normalize_base_title, parse_yt_clock_sec, urlencode, LIVE_STREAM_RE,
        LONG_MIX_RE, NON_MUSIC_RE, OFFICIAL_LABEL_RE, YT_ID_RE, YT_NOISE_RE,
    },
};

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static OFFICIAL_AUDIO_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bofficial\s+audio\b|\baudio\s*only\b").unwrap());
static OFFICIAL_VIDEO_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bofficial\s*(?:hd\s*|4k\s*)?(?:music\s*)?video\b").unwrap());
static TOPIC_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\s*-\s*topic$").unwrap());
static VEVO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)vevo$").unwrap());
static LYRIC_PENALTY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(lyric(s|al)?(\s+video)?|slowed|reverb|8d|nightcore|sped\s*up|karaoke|cover\s+by|status|ringtone)\b").unwrap()
});
static BOGUS_OWNER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)official\s+playlist|valentine\s+special|love\s+songs\s+playlist|top\s+music\s+videos|full\s+songs").unwrap()
});
static GENERIC_OWNER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(T-Series|Sony Music India|Zee Music Company|YRF|Saregama Music|Tips Official|Speed Records|Desi Music Factory|White Hill Music|Universal Music|Warner Music|Atlantic Records|VEVO|YouTube Music|Top Music Videos)$").unwrap()
});
static PIPE_TAIL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*\|\s*(?:Official\s*)?(?:Music\s*)?(?:Video|Audio|Lyric\w*|4K|HD|8K|Prod\.?.*|Latest.*|From\s+.*|Film\s+Version.*|T-Series|Zee\s*Music|Sony\s*Music.*)$").unwrap()
});
static PREFIX_TAG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:LYRICAL|FULL\s+VIDEO|FULL\s+SONG|OFFICIAL\s+VIDEO|JAWAN|DUNKI|SIMMBA|YODHA)\s*:\s*").unwrap()
});
const MIN_FULL_SONG_SEC: u64 = 115;

static SHORT_CLIP_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(\b(?:shorts?|teaser|trailer|promo|snippet|preview|interlude|skit|reels?|tiktok|ringtone|whatsapp\s+status|intro\s+only|outro\s+only)\b|#shorts?)").unwrap()
});
static PAREN_CLEAN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*[\(\[](?:Official\s*(?:Music\s*)?(?:Video|Audio|Visualizer)|Lyric(?:s|\s*Video)?|Full\s*(?:Video|Song|Audio)|(?:HD\s*)?4K(?:\s*(?:UPGRADE|REMASTER\w*|VIDEO))?|8K|HD|HQ|REMASTERED[^)\]]*|EXPLICIT|VIDEO\s*SONG|AUDIO|Spanish\s*Lyric\s*Video|Video|Song)[\)\]]\s*").unwrap()
});
static DASH_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([^-–—]{2,42}?)\s+[-–—]\s+(.{2,90})$").unwrap());
static MULTI_WS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static INITIAL_DATA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"var ytInitialData = (\{.+?\});</script>").unwrap());
static RD_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^RD[A-Za-z0-9_-]{6,}$").unwrap());
static OFFICIAL_BADGE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)topic$|vevo$|t-series|sony music|zee music|saregama|yrf").unwrap()
});
static OFFICIAL_WORD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)official").unwrap());
static LEFT_SKIP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)feat\.?|ft\.?|lyrical|official").unwrap());

fn runs_text(node: Option<&Value>) -> String {
    let Some(n) = node else {
        return String::new();
    };
    if let Some(s) = n.get("simpleText").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    if let Some(runs) = n.get("runs").and_then(|v| v.as_array()) {
        return runs
            .iter()
            .filter_map(|r| r.get("text").and_then(|t| t.as_str()))
            .collect::<String>();
    }
    String::new()
}

fn collect_video_renderers(node: &Value, out: &mut Vec<Value>) {
    if out.len() >= 80 {
        return;
    }
    match node {
        Value::Object(map) => {
            if let Some(vr) = map.get("videoRenderer") {
                out.push(vr.clone());
                if out.len() >= 80 {
                    return;
                }
            }
            for v in map.values() {
                collect_video_renderers(v, out);
                if out.len() >= 80 {
                    return;
                }
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_video_renderers(v, out);
                if out.len() >= 80 {
                    return;
                }
            }
        }
        _ => {}
    }
}

fn score_yt_item(title: &str, artist: &str, duration: u64) -> i32 {
    let mut sc = 0;
    if TOPIC_RE.is_match(artist) {
        sc += 14;
    }
    if VEVO_RE.is_match(artist) {
        sc += 10;
    }
    if OFFICIAL_AUDIO_RE.is_match(title) {
        sc += 9;
    }
    if OFFICIAL_LABEL_RE.is_match(artist) {
        sc += 8;
    }
    if OFFICIAL_VIDEO_RE.is_match(title) {
        sc += 4;
    }
    if (120..=420).contains(&duration) {
        sc += 5;
    }
    if LYRIC_PENALTY_RE.is_match(title) {
        sc -= 10;
    }
    if LONG_MIX_RE.is_match(title) || duration > 660 {
        sc -= 20;
    }
    if duration > 0 && duration < MIN_FULL_SONG_SEC {
        sc -= 30;
    }
    sc
}

pub fn clean_yt_track_title_and_artist(raw_title: &str, raw_owner: &str) -> (String, String) {
    let mut owner_raw = raw_owner.trim();
    if BOGUS_OWNER_RE.is_match(owner_raw) {
        owner_raw = "";
    }
    let topic_stripped = TOPIC_RE.replace(owner_raw, "");
    let owner_clean = VEVO_RE.replace(&topic_stripped, "");
    let owner_clean = clean_text(owner_clean.trim(), 60);
    let owner_clean = if owner_clean.is_empty() {
        "YouTube Music".to_string()
    } else {
        owner_clean
    };

    let t = clean_text(raw_title, 140);
    let t = PIPE_TAIL_RE.replace(&t, "");
    let t = PREFIX_TAG_RE.replace(&t, "");
    let t = PAREN_CLEAN_RE.replace_all(&t, " ");
    let mut t = MULTI_WS_RE.replace_all(&t, " ").trim().to_string();
    let mut artist = owner_clean.clone();
    let owner_low = owner_clean.to_lowercase();
    let is_generic = GENERIC_OWNER_RE.is_match(&owner_clean);

    if let Some(caps) = DASH_SPLIT_RE.captures(&t.clone()) {
        let left = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        let right = caps.get(2).map(|m| m.as_str().trim()).unwrap_or("");
        let left_low = left.to_lowercase();
        let right_low = right.to_lowercase();
        let owner_left = !is_generic && owner_low.len() > 2 && (left_low == owner_low || left_low.contains(&owner_low) || owner_low.contains(&left_low));
        let owner_right = !is_generic && owner_low.len() > 2 && (right_low == owner_low || right_low.contains(&owner_low) || owner_low.contains(&right_low));
        if owner_right && !owner_left {
            artist = right.to_string();
            t = left.to_string();
        } else if owner_left && !owner_right {
            artist = left.to_string();
            t = right.to_string();
        } else if is_generic && right.len() >= 2 {
            t = left.to_string();
        } else if left.len() <= 36 && right.len() >= 2 && !LEFT_SKIP_RE.is_match(left) {
            artist = left.to_string();
            t = right.to_string();
        }
    }
    let final_title = if t.is_empty() {
        clean_text(raw_title, 110)
    } else {
        clean_text(&t, 110)
    };
    (final_title, clean_text(&artist, 72))
}

pub fn map_yt_search_to_mix_track(
    v: &Value,
    genre: &str,
    reason: &str,
    rec_score: i32,
) -> Option<Value> {
    let vid = v.get("youtubeId")?.as_str()?;
    if !YT_ID_RE.is_match(vid) {
        return None;
    }
    let raw_title = v.get("title").and_then(|x| x.as_str()).unwrap_or("");
    let raw_artist = v.get("artist").and_then(|x| x.as_str()).unwrap_or("");
    let dur = v.get("duration").and_then(|x| x.as_u64()).unwrap_or(0);
    if dur > 0 && !(MIN_FULL_SONG_SEC..=480).contains(&dur) {
        return None;
    }
    if YT_NOISE_RE.is_match(raw_title)
        || YT_NOISE_RE.is_match(raw_artist)
        || crate::util::JUNK_TRACK_RE.is_match(raw_title)
        || crate::util::JUNK_TRACK_RE.is_match(raw_artist)
        || LONG_MIX_RE.is_match(raw_title)
        || LIVE_STREAM_RE.is_match(raw_title)
        || SHORT_CLIP_RE.is_match(raw_title)
    {
        return None;
    }
    let (title, artist) = clean_yt_track_title_and_artist(raw_title, raw_artist);
    let thumb = format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg");
    Some(json!({
        "id": format!("yt-{vid}"),
        "trackKey": format!("yt-{vid}"),
        "source": "youtube",
        "youtubeId": vid,
        "title": title,
        "artist": artist,
        "album": "YouTube Music Radio",
        "genre": if genre.is_empty() { "Music" } else { genre },
        "cover": thumb,
        "ytThumb": thumb,
        "duration": dur,
        "isLive": false,
        "isAudioTrack": true,
        "isOriginalOfficial": OFFICIAL_BADGE_RE.is_match(raw_artist) || OFFICIAL_WORD_RE.is_match(raw_title),
        "isTopic": TOPIC_RE.is_match(raw_artist),
        "reason": reason,
        "recScore": rec_score
    }))
}

async fn fetch_innertube_batch(state: &AppState, q: &str, params: &str) -> Vec<Value> {
    let mut body = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20250601.00.00",
                "hl": "en",
                "gl": "IN"
            }
        },
        "query": q
    });
    if !params.is_empty() {
        body["params"] = json!(params);
    }
    let Ok(resp) = state
        .http
        .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
        .timeout(Duration::from_millis(5500))
        .header("User-Agent", BROWSER_UA)
        .header("Accept-Language", "en-IN,en;q=0.9")
        .header("Origin", "https://www.youtube.com")
        .header("Referer", "https://www.youtube.com/results")
        .header("Cookie", "SOCS=CAI;")
        .json(&body)
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(data) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let mut out = Vec::new();
    collect_video_renderers(&data, &mut out);
    out
}

async fn fetch_yt_html_search_fallback(state: &AppState, q: &str) -> Vec<Value> {
    let url = format!(
        "https://www.youtube.com/results?search_query={}&sp=EgIQAQ%253D%253D",
        urlencode(q)
    );
    let Ok(resp) = state
        .http
        .get(&url)
        .timeout(Duration::from_millis(5500))
        .header("User-Agent", BROWSER_UA)
        .header("Accept-Language", "en-IN,en;q=0.9")
        .header("Cookie", "SOCS=CAI;")
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(html) = resp.text().await else {
        return Vec::new();
    };
    let Some(json_str) = INITIAL_DATA_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
    else {
        return Vec::new();
    };
    let Ok(data) = serde_json::from_str::<Value>(json_str) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    collect_video_renderers(&data, &mut out);
    out
}

pub async fn innertube_search(state: &AppState, q: &str, max: usize) -> Vec<Value> {
    let clean_q = MULTI_WS_RE
        .replace_all(&OFFICIAL_AUDIO_RE.replace_all(q, ""), " ")
        .trim()
        .to_string();
    let effective_q = if clean_q.is_empty() { q } else { &clean_q };

    let mut found = fetch_innertube_batch(state, effective_q, "EgIYAQ%3D%3D").await;
    if found.is_empty() {
        found = fetch_innertube_batch(state, effective_q, "").await;
    }
    if found.is_empty() {
        found = fetch_yt_html_search_fallback(state, effective_q).await;
    }

    let mut seen = HashSet::new();
    let mut raw_list: Vec<(i32, bool, Value)> = Vec::new();
    for v in &found {
        let Some(vid) = v.get("videoId").and_then(|x| x.as_str()) else {
            continue;
        };
        if !YT_ID_RE.is_match(vid) || !seen.insert(vid.to_string()) {
            continue;
        }
        let title_raw = runs_text(v.get("title"));
        let title = clean_text(
            if title_raw.is_empty() {
                "YouTube Track"
            } else {
                &title_raw
            },
            140,
        );
        let artist_raw = runs_text(v.get("ownerText"));
        let artist = clean_text(
            if artist_raw.is_empty() {
                "YouTube Music"
            } else {
                &artist_raw
            },
            80,
        );
        let thumbs = v
            .pointer("/thumbnail/thumbnails")
            .and_then(|x| x.as_array());
        let thumbnail = thumbs
            .and_then(|arr| arr.last())
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"));

        let badge_live = v
            .get("badges")
            .and_then(|b| b.as_array())
            .map(|arr| {
                arr.iter().any(|b| {
                    b.pointer("/metadataBadgeRenderer/label")
                        .and_then(|l| l.as_str())
                        .map(|s| s.to_lowercase().contains("live"))
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        let dur_text = runs_text(v.get("lengthText"));
        let duration = parse_yt_clock_sec(&dur_text);
        if badge_live || LIVE_STREAM_RE.is_match(&title) || SHORT_CLIP_RE.is_match(&title) || duration == 0 || duration > 480 || duration < MIN_FULL_SONG_SEC || LONG_MIX_RE.is_match(&title) {
            continue;
        }
        let is_non_music = NON_MUSIC_RE.is_match(&title);
        let sc = score_yt_item(&title, &artist, duration);
        raw_list.push((
            sc,
            is_non_music,
            json!({
                "youtubeId": vid,
                "title": title,
                "artist": artist,
                "thumbnail": thumbnail,
                "duration": duration,
                "isLive": false,
                "isLongMix": false
            }),
        ));
    }
    let has_clean = raw_list.iter().any(|(_, nm, _)| !nm);
    let mut chosen: Vec<(i32, Value)> = raw_list
        .into_iter()
        .filter(|(_, nm, _)| !has_clean || !nm)
        .map(|(sc, _, item)| (sc, item))
        .collect();
    chosen.sort_by(|a, b| b.0.cmp(&a.0));
    chosen.into_iter().take(max).map(|(_, v)| v).collect()
}

/// Exact ytmusicapi.get_watch_playlist(videoId, radio=True) protocol in pure Rust.
pub async fn fetch_youtube_music_rd_amvm(
    state: &AppState,
    video_id: &str,
    genre: &str,
) -> Vec<Value> {
    if !YT_ID_RE.is_match(video_id) {
        return Vec::new();
    }
    let body = json!({
        "videoId": video_id,
        "playlistId": format!("RDAMVM{video_id}"),
        "isAudioOnly": true,
        "enablePersistentPlaylistPanel": true,
        "tunerSettingValue": "AUTOMIX_SETTING_NORMAL",
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": "1.20250601.01.00",
                "hl": "en",
                "gl": "IN"
            }
        }
    });
    let Ok(resp) = state
        .http
        .post("https://music.youtube.com/youtubei/v1/next?prettyPrint=false")
        .timeout(Duration::from_millis(7500))
        .header("User-Agent", BROWSER_UA)
        .header("Accept-Language", "en-IN,en;q=0.9")
        .header("Origin", "https://music.youtube.com")
        .header("Referer", format!("https://music.youtube.com/watch?v={video_id}"))
        .header("Cookie", "SOCS=CAI;")
        .json(&body)
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(d) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let Some(pl) = d
        .pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer/contents")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    seen.insert(video_id.to_string());
    for (i, item) in pl.iter().enumerate() {
        let Some(v) = item.get("playlistPanelVideoRenderer") else {
            continue;
        };
        let Some(vid) = v.get("videoId").and_then(|x| x.as_str()) else {
            continue;
        };
        if !YT_ID_RE.is_match(vid) || !seen.insert(vid.to_string()) {
            continue;
        }
        let raw_title = runs_text(v.get("title"));
        let raw_owner = v
            .pointer("/shortBylineText/runs/0/text")
            .or_else(|| v.pointer("/longBylineText/runs/0/text"))
            .and_then(|x| x.as_str())
            .unwrap_or("YouTube Music");
        let dur = parse_yt_clock_sec(&runs_text(v.get("lengthText")));
        let stub = json!({ "youtubeId": vid, "title": raw_title, "artist": raw_owner, "duration": dur });
        if let Some(m) = map_yt_search_to_mix_track(
            &stub,
            genre,
            "YT Music Radio",
            (99 - (i as i32 * 6) / 10).max(78),
        ) {
            out.push(m);
        }
    }
    out
}

pub async fn fetch_youtube_rd_mix(
    state: &AppState,
    video_id: &str,
    playlist_override: &str,
    genre: &str,
) -> (Vec<Value>, String) {
    let valid_vid = YT_ID_RE.is_match(video_id);
    let valid_pl = RD_ID_RE.is_match(playlist_override);
    if !valid_vid && !valid_pl {
        return (Vec::new(), String::new());
    }
    let mut body = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20250601.00.00",
                "hl": "en",
                "gl": "IN"
            }
        },
        "playlistId": if valid_pl { playlist_override.to_string() } else { format!("RD{video_id}") }
    });
    if valid_vid {
        body["videoId"] = json!(video_id);
    }
    let referer = if valid_vid {
        format!("https://www.youtube.com/watch?v={video_id}")
    } else {
        "https://www.youtube.com/".to_string()
    };
    let Ok(resp) = state
        .http
        .post("https://www.youtube.com/youtubei/v1/next?prettyPrint=false")
        .timeout(Duration::from_millis(7500))
        .header("User-Agent", BROWSER_UA)
        .header("Accept-Language", "en-IN,en;q=0.9")
        .header("Origin", "https://www.youtube.com")
        .header("Referer", referer)
        .header("Cookie", "SOCS=CAI;")
        .json(&body)
        .send()
        .await
    else {
        return (Vec::new(), String::new());
    };
    if !resp.status().is_success() {
        return (Vec::new(), String::new());
    }
    let Ok(d) = resp.json::<Value>().await else {
        return (Vec::new(), String::new());
    };
    let alt_rd_id = d
        .pointer("/contents/twoColumnWatchNextResults/secondaryResults/secondaryResults/results")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter().find_map(|x| {
                let id = x.pointer("/lockupViewModel/contentId")?.as_str()?;
                if RD_ID_RE.is_match(id) {
                    Some(id.to_string())
                } else {
                    None
                }
            })
        })
        .unwrap_or_default();

    let Some(pl) = d
        .pointer("/contents/twoColumnWatchNextResults/playlist/playlist/contents")
        .and_then(|v| v.as_array())
    else {
        return (Vec::new(), alt_rd_id);
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if valid_vid {
        seen.insert(video_id.to_string());
    }
    for (i, item) in pl.iter().enumerate() {
        let Some(v) = item.get("playlistPanelVideoRenderer") else {
            continue;
        };
        let Some(vid) = v.get("videoId").and_then(|x| x.as_str()) else {
            continue;
        };
        if !YT_ID_RE.is_match(vid) || !seen.insert(vid.to_string()) {
            continue;
        }
        let raw_title = runs_text(v.get("title"));
        let raw_owner = v
            .pointer("/shortBylineText/runs/0/text")
            .or_else(|| v.pointer("/longBylineText/runs/0/text"))
            .and_then(|x| x.as_str())
            .unwrap_or("YouTube Music");
        let dur = parse_yt_clock_sec(&runs_text(v.get("lengthText")));
        let stub = json!({ "youtubeId": vid, "title": raw_title, "artist": raw_owner, "duration": dur });
        if let Some(m) = map_yt_search_to_mix_track(
            &stub,
            genre,
            "YouTube Mix",
            (98 - (i as i32 * 8) / 10).max(76),
        ) {
            out.push(m);
        }
    }
    (out, alt_rd_id)
}

pub async fn fetch_best_yt_radio_for_id(
    state: &AppState,
    video_id: &str,
    genre: &str,
) -> (Vec<Value>, String) {
    let (ytm, (web, alt_rd_id)) = tokio::join!(
        fetch_youtube_music_rd_amvm(state, video_id, genre),
        fetch_youtube_rd_mix(state, video_id, "", genre)
    );
    let ytm_wins = ytm.len() >= 12 || ytm.len() > web.len();
    let mut chosen = if ytm_wins { ytm.clone() } else { web.clone() };
    if chosen.len() < 18 && (!ytm.is_empty() || !web.is_empty()) {
        let mut seen: HashSet<String> = chosen
            .iter()
            .filter_map(|t| t.get("trackKey").and_then(|v| v.as_str()).map(str::to_string))
            .collect();
        let secondary = if ytm_wins { &web } else { &ytm };
        for t in secondary {
            if let Some(k) = t.get("trackKey").and_then(|v| v.as_str()) {
                if seen.insert(k.to_string()) {
                    chosen.push(t.clone());
                }
            }
        }
    }
    (chosen, alt_rd_id)
}

pub async fn fetch_youtube_mix_for_seed(
    state: &AppState,
    youtube_id: &str,
    title: &str,
    artist: &str,
    genre: &str,
    exclude_key: &str,
    max: usize,
) -> (Vec<Value>, String) {
    let clean_id = if YT_ID_RE.is_match(youtube_id) {
        youtube_id
    } else {
        ""
    };
    let bt_short: String = normalize_base_title(title).chars().take(28).collect();
    let cache_key = format!("rdmix2|{clean_id}|{}|{bt_short}", artist.to_lowercase());
    if let Some(hit) = state.yt_mix_cache.get(&cache_key).await {
        let tracks = hit
            .get("tracks")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|t| t.get("trackKey").and_then(|k| k.as_str()) != Some(exclude_key))
                    .take(max)
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let seed_id = hit
            .get("seedYtId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        return (tracks, seed_id);
    }

    let mut seed_yt_id = clean_id.to_string();
    let mut tracks: Vec<Value> = Vec::new();
    let mut tried = HashSet::new();

    if !clean_id.is_empty() {
        tried.insert(clean_id.to_string());
        let (direct, alt_rd) = fetch_best_yt_radio_for_id(state, clean_id, genre).await;
        tracks = direct;
        if tracks.len() < 8 && !alt_rd.is_empty() {
            let (alt_tracks, _) = fetch_youtube_rd_mix(state, "", &alt_rd, genre).await;
            if alt_tracks.len() > tracks.len() {
                tracks = alt_tracks;
            }
        }
    }

    if tracks.len() < 6 && (!artist.is_empty() || !title.is_empty()) {
        let q = format!("{artist} {title}").trim().to_string();
        let hits = innertube_search(state, &q, 6).await;
        for h in hits.iter().take(3) {
            let Some(hid) = h.get("youtubeId").and_then(|v| v.as_str()) else {
                continue;
            };
            if !YT_ID_RE.is_match(hid) || !tried.insert(hid.to_string()) {
                continue;
            }
            let (res, _) = fetch_youtube_rd_mix(state, hid, "", genre).await;
            if res.len() >= 6 {
                tracks = res;
                seed_yt_id = hid.to_string();
                break;
            }
            if res.len() > tracks.len() {
                tracks = res;
                seed_yt_id = hid.to_string();
            }
        }
    }

    if tracks.len() < 6 && !artist.is_empty() {
        let art_hits = innertube_search(state, artist, 10).await;
        for h in art_hits.iter().take(3) {
            let Some(hid) = h.get("youtubeId").and_then(|v| v.as_str()) else {
                continue;
            };
            if !YT_ID_RE.is_match(hid) || !tried.insert(hid.to_string()) {
                continue;
            }
            let (res, _) = fetch_youtube_rd_mix(state, hid, "", genre).await;
            if res.len() > tracks.len() {
                tracks = res;
                seed_yt_id = hid.to_string();
            }
            if tracks.len() >= 10 {
                break;
            }
        }
        if tracks.len() < 10 {
            let mut seen: HashSet<String> = tracks
                .iter()
                .filter_map(|t| t.get("trackKey").and_then(|v| v.as_str()).map(str::to_string))
                .collect();
            for (i, h) in art_hits.iter().enumerate() {
                if let Some(m) =
                    map_yt_search_to_mix_track(h, genre, "YouTube Pick", (92 - i as i32).max(75))
                {
                    if let Some(k) = m.get("trackKey").and_then(|v| v.as_str()) {
                        if seen.insert(k.to_string()) {
                            tracks.push(m);
                        }
                    }
                }
            }
        }
    }

    if !tracks.is_empty() {
        state
            .yt_mix_cache
            .set(cache_key, json!({ "tracks": tracks, "seedYtId": seed_yt_id }))
            .await;
    }

    let filtered = tracks
        .into_iter()
        .filter(|t| t.get("trackKey").and_then(|k| k.as_str()) != Some(exclude_key))
        .take(max)
        .collect();
    (filtered, seed_yt_id)
}

#[derive(Clone, Debug)]
pub struct YtmBridgeInfo {
    pub available: bool,
    pub version: String,
    pub auth: bool,
    pub python: String,
    pub script: String,
}

static YTM_BRIDGE_INFO: std::sync::OnceLock<YtmBridgeInfo> = std::sync::OnceLock::new();

fn locate_ytm_script() -> Option<std::path::PathBuf> {
    if let Ok(cwd) = std::env::current_dir() {
        for rel in ["scripts/ytm_bridge.py", "../scripts/ytm_bridge.py"] {
            let p = cwd.join(rel);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            for rel in [
                "scripts/ytm_bridge.py",
                "../scripts/ytm_bridge.py",
                "../../scripts/ytm_bridge.py",
                "../../../scripts/ytm_bridge.py",
            ] {
                let p = parent.join(rel);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

pub async fn get_ytm_bridge_info() -> YtmBridgeInfo {
    if let Some(cached) = YTM_BRIDGE_INFO.get() {
        return cached.clone();
    }
    let python = std::env::var("YTMUSIC_PYTHON").unwrap_or_else(|_| {
        if cfg!(windows) {
            "python".to_string()
        } else {
            "python3".to_string()
        }
    });
    let mut info = YtmBridgeInfo {
        available: false,
        version: String::new(),
        auth: false,
        python: python.clone(),
        script: String::new(),
    };
    if let Some(script_path) = locate_ytm_script() {
        let script_str = script_path.to_string_lossy().to_string();
        let mut probe_cmd = tokio::process::Command::new(&python);
        probe_cmd.arg(&script_str).arg("probe").kill_on_drop(true);
        let fut = probe_cmd.output();
        if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_millis(4500), fut).await {
            if let Ok(val) = serde_json::from_slice::<Value>(&out.stdout) {
                if val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false)
                    && val.get("available").and_then(|v| v.as_bool()).unwrap_or(false)
                {
                    info.available = true;
                    info.version = val
                        .get("version")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    info.auth = val.get("auth").and_then(|v| v.as_bool()).unwrap_or(false);
                    info.script = script_str;
                }
            }
        }
    }
    let _ = YTM_BRIDGE_INFO.set(info.clone());
    info
}

pub async fn run_ytm_bridge(args: &[&str], timeout_ms: u64) -> Option<Value> {
    let info = get_ytm_bridge_info().await;
    if !info.available || info.script.is_empty() {
        return None;
    }
    let mut cmd = tokio::process::Command::new(&info.python);
    cmd.arg(&info.script).kill_on_drop(true);
    for a in args {
        cmd.arg(a);
    }
    let out = tokio::time::timeout(Duration::from_millis(timeout_ms), cmd.output())
        .await
        .ok()?
        .ok()?;
    let val = serde_json::from_slice::<Value>(&out.stdout).ok()?;
    if val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        Some(val)
    } else {
        None
    }
}

