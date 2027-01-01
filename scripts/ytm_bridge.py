#!/usr/bin/env python3
"""Optional ytmusicapi bridge for Opal Music (Node.js & Rust backends).

Uses the official ytmusicapi Python library (https://ytmusicapi.readthedocs.io/en/stable/)
for YouTube Music search, watch-playlist radio, lyrics, albums, and charts.
Note: ytmusicapi does not provide raw audio CDN URLs; audio/video playback runs
through Opal's YouTube IFrame Player.

Optional auth: set YTMUSIC_AUTH_FILE to a browser.json or oauth.json file path.
Without it, anonymous YTMusic() mode works for public search, radio, charts,
albums, and lyrics.
"""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Any

MIN_FULL_SONG_SEC = 115
MAX_FULL_SONG_SEC = 480

YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
SHORT_CLIP_RE = re.compile(
    r"(\b(?:shorts?|teaser|trailer|promo|snippet|preview|interlude|skit|reels?|tiktok|ringtone|whatsapp\s+status|intro\s+only|outro\s+only)\b|#shorts?)",
    re.I,
)
LONG_MIX_RE = re.compile(
    r"\b(jukebox|full\s+album|non[\s-]*stop|mashup|1\s*hour|2\s*hour|3\s*hour|hour\s+mix|mega\s*mix|best\s+of\s+20\d\d|compilation|playlist|lofi\s+beats\s+to|study\s+music|sleep\s+music|24/7|continuous\s+mix|slowed\s+playlist)\b",
    re.I,
)
LIVE_RE = re.compile(r"\blive\s*(stream|now|radio|performance|concert|session)\b", re.I)
BOGUS_OWNER_RE = re.compile(
    r"(official\s+playlist|valentine\s+special|love\s+songs\s+playlist|top\s+music\s+videos|full\s+songs|jukebox|hits\s+playlist|best\s+of|non[\s-]*stop|status\s+video|whatsapp\s+status|lyrics?\s+channel|music\s+hub|melody\s+hits)",
    re.I,
)
REMIX_NOISE_RE = re.compile(
    r"\b(slowed|reverb|synthwave|8d|nightcore|sped\s*up|lofi|lo-fi|karaoke|ringtone|status|mashup|chipmunks?|alvin\s+and\s+the|kids\s*bop|bass\s*boosted|cover\s+by|dj\s+remix|unplugged\s+cover)\b",
    re.I,
)
GENERIC_OWNER_RE = re.compile(
    r"^(T-Series|Sony Music India|Zee Music Company|YRF|Saregama Music|Tips Official|Speed Records|Desi Music Factory|White Hill Music|Universal Music|Warner Music|Atlantic Records|VEVO|YouTube Music|Top Music Videos|Music)$",
    re.I,
)
PAREN_CLEAN_RE = re.compile(
    r"\s*[\(\[](?:Official\s*(?:Music\s*)?(?:Video|Audio|Visualizer)|Lyric(?:s|\s*Video)?|Full\s*(?:Video|Song|Audio)|(?:HD\s*)?4K(?:\s*(?:UPGRADE|REMASTER\w*|VIDEO))?|8K|HD|HQ|REMASTERED[^)\]]*|EXPLICIT|VIDEO\s*SONG|AUDIO|Video|Song)[\)\]]\s*",
    re.I,
)
PIPE_TAIL_RE = re.compile(r"\s*\|.*$")
DASH_SPLIT_RE = re.compile(r"^([^-–—]{2,42}?)\s+[-–—]\s+(.{2,90})$")
PREFIX_TAG_RE = re.compile(
    r"^(?:LYRICAL|FULL\s+VIDEO|FULL\s+SONG|OFFICIAL\s+VIDEO)\s*:\s*", re.I
)
TOPIC_RE = re.compile(r"\s*-\s*topic$", re.I)
VEVO_RE = re.compile(r"vevo$", re.I)
MULTI_WS_RE = re.compile(r"\s{2,}")
NON_MUSIC_RE = re.compile(
    r"\b(podcast|interview|review|unboxing|reaction|tutorial|gameplay|walkthrough|news|debate|speech|lecture|comedy|stand\s*up|vlog|documentary|movie\s+explanation|scene|clip)\b",
    re.I,
)


def parse_clock_sec(val: Any) -> int:
    if isinstance(val, (int, float)) and val >= 0:
        return int(val)
    raw = str(val or "").strip()
    if not raw or "live" in raw.lower():
        return 0
    parts = raw.split(":")
    if not all(p.isdigit() for p in parts):
        return 0
    nums = [int(p) for p in parts]
    if len(nums) == 2:
        return nums[0] * 60 + nums[1]
    if len(nums) == 3:
        return nums[0] * 3600 + nums[1] * 60 + nums[2]
    return 0


def best_thumbnail(thumbs: Any, yt_id: str) -> str:
    if isinstance(thumbs, list) and thumbs:
        best = max(
            (t for t in thumbs if isinstance(t, dict) and t.get("url")),
            key=lambda t: int(t.get("width") or 0) * int(t.get("height") or 0),
            default=None,
        )
        if best and str(best["url"]).startswith("https://"):
            return str(best["url"])
    return f"https://i.ytimg.com/vi/{yt_id}/hqdefault.jpg"


def clean_title_and_artist(raw_title: str, raw_artist: str) -> tuple[str, str]:
    title = str(raw_title or "").strip()
    artist = VEVO_RE.sub("", TOPIC_RE.sub("", str(raw_artist or "").strip())).strip()
    title = PREFIX_TAG_RE.sub("", title)
    title = PIPE_TAIL_RE.sub("", title)
    title = PAREN_CLEAN_RE.sub(" ", title)
    title = MULTI_WS_RE.sub(" ", title).strip(" -–—|")

    if BOGUS_OWNER_RE.search(artist) or re.search(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]", artist):
        artist = ""

    m = DASH_SPLIT_RE.match(title)
    if m and (not artist or GENERIC_OWNER_RE.match(artist) or re.search(r"official", artist, re.I)):
        left = m.group(1).strip()
        right = m.group(2).strip()
        if left and right and len(left) <= 36 and not re.search(r"feat\.?|ft\.?|lyrical|official", left, re.I):
            artist_low = artist.lower()
            left_low = left.lower()
            right_low = right.lower()
            owner_matches_left = bool(artist_low) and (artist_low in left_low or left_low in artist_low)
            owner_matches_right = bool(artist_low) and (artist_low in right_low or right_low in artist_low)
            if owner_matches_right and not owner_matches_left:
                title = left
                artist = right
            elif owner_matches_left and not owner_matches_right:
                artist = left
                title = right
            elif GENERIC_OWNER_RE.match(artist) or not artist:
                artist = left
                title = right

    # Strip trailing Bollywood movie suffix like "Kesariya - Brahmāstra"
    if " - " in title and artist and not GENERIC_OWNER_RE.match(artist):
        left, rest = title.split(" - ", 1)
        if 2 <= len(left.strip()) <= 44 and left.strip().lower() not in artist.lower():
            if len(rest.strip()) <= 40:
                title = left.strip()

    if not artist or BOGUS_OWNER_RE.search(artist):
        artist = "YouTube Music"
    if not title:
        title = str(raw_title or "YouTube Track").strip()[:120]
    return title[:120], artist[:80]


def normalize_track(item: dict[str, Any], genre: str = "Music", source_label: str = "YouTube Music", allow_remix: bool = False) -> dict[str, Any] | None:
    vid = str(item.get("videoId") or "").strip()
    if not YT_ID_RE.match(vid):
        return None
    raw_title = str(item.get("title") or "").strip()
    if not raw_title:
        return None
    dur = parse_clock_sec(item.get("duration_seconds") or item.get("duration") or item.get("length"))
    if dur > 0 and (dur < MIN_FULL_SONG_SEC or dur > MAX_FULL_SONG_SEC):
        return None
    if SHORT_CLIP_RE.search(raw_title) or LONG_MIX_RE.search(raw_title) or LIVE_RE.search(raw_title):
        return None
    if NON_MUSIC_RE.search(raw_title):
        return None
    if not allow_remix and REMIX_NOISE_RE.search(raw_title):
        return None
    artists = item.get("artists") or []
    raw_artist = ", ".join(
        str(a.get("name") or "").strip() for a in artists if isinstance(a, dict) and a.get("name")
    ) if isinstance(artists, list) else str(artists or "")
    title, artist = clean_title_and_artist(raw_title, raw_artist)
    album_obj = item.get("album")
    album_name = str(album_obj.get("name") or "").strip() if isinstance(album_obj, dict) else ""
    cover = best_thumbnail(item.get("thumbnails") or item.get("thumbnail"), vid)
    is_atv = str(item.get("videoType") or "").upper() == "MUSIC_VIDEO_TYPE_ATV" or item.get("resultType") == "song"
    return {
        "id": f"yt-{vid}",
        "trackKey": f"yt:{vid}",
        "youtubeId": vid,
        "title": title,
        "artist": artist,
        "album": album_name or ("YouTube Music" if is_atv else "YouTube"),
        "genre": genre or "Music",
        "source": "youtube",
        "duration": dur,
        "cover": cover,
        "thumbnail": cover,
        "isLive": False,
        "isLongMix": False,
        "isAudioTrack": is_atv,
        "preserveAlbumArt": is_atv,
        "isTopic": is_atv,
        "reason": source_label,
        "provider": "ytmusicapi",
    }


def make_client():
    import ytmusicapi

    auth_file = os.environ.get("YTMUSIC_AUTH_FILE", "").strip()
    if auth_file and os.path.isfile(auth_file):
        return ytmusicapi.YTMusic(auth_file), ytmusicapi.__version__, True
    return ytmusicapi.YTMusic(), ytmusicapi.__version__, False


def cmd_probe() -> dict[str, Any]:
    try:
        _, version, has_auth = make_client()
        return {"ok": True, "available": True, "version": version, "auth": has_auth}
    except Exception as exc:
        return {"ok": False, "available": False, "error": str(exc)[:180]}


def _score_search_match(track: dict[str, Any], query: str) -> int:
    q_low = query.lower().strip()
    t_low = track["title"].lower()
    a_low = track["artist"].lower()
    sc = 0
    if track.get("isTopic") or track.get("isAudioTrack"):
        sc += 22
    if t_low == q_low:
        sc += 30
    elif q_low in t_low:
        sc += 16
    if track["artist"] != "YouTube Music":
        sc += 8
    q_tokens = [w for w in re.split(r"[^a-z0-9]+", q_low) if len(w) >= 2]
    hay = f"{t_low} {a_low}"
    sc += sum(5 for w in q_tokens if w in hay)
    if REMIX_NOISE_RE.search(track["title"]) and not REMIX_NOISE_RE.search(q_low):
        sc -= 28
    return sc


def cmd_search(query: str, limit: int) -> dict[str, Any]:
    yt, version, _ = make_client()
    limit = max(1, min(30, limit))
    allow_remix = bool(REMIX_NOISE_RE.search(query or ""))
    raw_items: list[dict[str, Any]] = []
    try:
        raw_items = yt.search(query, filter="songs", limit=limit) or []
    except Exception:
        raw_items = []
    if len(raw_items) < 4:
        try:
            fallback_items = yt.search(query, limit=min(30, max(limit, 18))) or []
            seen = {str(x.get("videoId") or "") for x in raw_items if isinstance(x, dict)}
            for it in fallback_items:
                if isinstance(it, dict) and it.get("resultType") in ("song", "video", None):
                    vid = str(it.get("videoId") or "")
                    if vid and vid not in seen:
                        seen.add(vid)
                        raw_items.append(it)
        except Exception:
            pass
    results = []
    seen_ids: set[str] = set()
    for it in raw_items:
        if not isinstance(it, dict):
            continue
        norm = normalize_track(it, "Music", "ytmusicapi", allow_remix=allow_remix)
        if norm and norm["youtubeId"] not in seen_ids:
            seen_ids.add(norm["youtubeId"])
            results.append(norm)
    results.sort(key=lambda t: _score_search_match(t, query), reverse=True)
    return {"ok": True, "source": "ytmusicapi", "version": version, "query": query, "results": results[:limit]}


def cmd_radio(video_id: str, limit: int) -> dict[str, Any]:
    if not YT_ID_RE.match(video_id):
        return {"ok": False, "error": "invalid_video_id", "tracks": []}
    yt, version, _ = make_client()
    limit = max(5, min(50, limit))
    wp = yt.get_watch_playlist(videoId=video_id, radio=True, limit=max(30, limit)) or {}
    raw_tracks = wp.get("tracks") or []
    tracks = []
    seen_ids: set[str] = {video_id}
    seen_titles: set[str] = set()
    for i, it in enumerate(raw_tracks):
        if not isinstance(it, dict):
            continue
        norm = normalize_track(it, "Music", "ytmusicapi Radio")
        if not norm:
            continue
        if norm["youtubeId"] in seen_ids:
            continue
        tkey = re.sub(r"[^a-z0-9]+", "", norm["title"].lower())[:28]
        if tkey and tkey in seen_titles:
            continue
        seen_ids.add(norm["youtubeId"])
        if tkey:
            seen_titles.add(tkey)
        norm["matchScore"] = max(72, 98 - i)
        tracks.append(norm)
        if len(tracks) >= limit:
            break
    return {
        "ok": True,
        "source": "ytmusicapi",
        "version": version,
        "seedYtId": video_id,
        "lyricsId": str(wp.get("lyrics") or ""),
        "tracks": tracks,
    }


def cmd_lyrics(video_id: str) -> dict[str, Any]:
    if not YT_ID_RE.match(video_id):
        return {"ok": False, "found": False, "synced": False, "lines": [], "plainLines": []}
    yt, version, _ = make_client()
    wp = yt.get_watch_playlist(videoId=video_id, limit=5) or {}
    browse_id = str(wp.get("lyrics") or "").strip()
    if not browse_id:
        return {"ok": True, "found": False, "synced": False, "lines": [], "plainLines": [], "source": "ytmusicapi"}
    data = yt.get_lyrics(browse_id, timestamps=True) or {}
    raw_lyrics = data.get("lyrics")
    lines = []
    plain_lines = []
    synced = False
    if isinstance(raw_lyrics, list):
        for entry in raw_lyrics:
            txt = ""
            start_ms = None
            if hasattr(entry, "text"):
                txt = str(entry.text or "").strip()
                start_ms = getattr(entry, "start_time", None)
            elif isinstance(entry, dict):
                txt = str(entry.get("text") or "").strip()
                start_ms = entry.get("start_time")
            if not txt:
                continue
            if start_ms is not None:
                try:
                    lines.append({"time": round(float(start_ms) / 1000.0, 2), "text": txt})
                    synced = True
                except Exception:
                    plain_lines.append(txt)
            else:
                plain_lines.append(txt)
    elif isinstance(raw_lyrics, str):
        plain_lines = [ln.strip() for ln in raw_lyrics.splitlines() if ln.strip()]
    found = bool(lines or plain_lines)
    return {
        "ok": True,
        "found": found,
        "synced": synced,
        "lines": lines,
        "plainLines": plain_lines,
        "source": "ytmusicapi",
        "version": version,
        "attribution": str(data.get("source") or "YouTube Music"),
    }


def cmd_album(browse_id: str) -> dict[str, Any]:
    yt, version, _ = make_client()
    alb = yt.get_album(browse_id) or {}
    tracks = []
    for it in alb.get("tracks") or []:
        if isinstance(it, dict):
            norm = normalize_track(it, "Music", "ytmusicapi Album")
            if norm:
                norm["album"] = str(alb.get("title") or norm["album"])
                tracks.append(norm)
    return {
        "ok": True,
        "source": "ytmusicapi",
        "version": version,
        "title": str(alb.get("title") or ""),
        "year": str(alb.get("year") or ""),
        "tracks": tracks,
    }


def cmd_charts(country: str) -> dict[str, Any]:
    yt, version, _ = make_client()
    cc = country.upper()[:2] if country else "IN"
    data = yt.get_charts(cc) or {}
    songs_items = (data.get("songs") or {}).get("items") or (data.get("videos") or {}).get("items") or []
    tracks = []
    seen = set()
    for it in songs_items:
        if isinstance(it, dict):
            norm = normalize_track(it, "Music", f"ytmusicapi Charts ({cc})")
            if norm and norm["youtubeId"] not in seen:
                seen.add(norm["youtubeId"])
                tracks.append(norm)
    return {"ok": True, "source": "ytmusicapi", "version": version, "country": cc, "tracks": tracks[:50]}


def main() -> int:
    args = sys.argv[1:]
    if not args:
        print(json.dumps({"ok": False, "error": "missing_command"}))
        return 1
    cmd = args[0].lower()
    try:
        if cmd == "probe":
            out = cmd_probe()
        elif cmd == "search":
            q = args[1] if len(args) > 1 else ""
            lim = int(args[2]) if len(args) > 2 and args[2].isdigit() else 20
            out = cmd_search(q, lim)
        elif cmd == "radio":
            vid = args[1] if len(args) > 1 else ""
            lim = int(args[2]) if len(args) > 2 and args[2].isdigit() else 30
            out = cmd_radio(vid, lim)
        elif cmd == "lyrics":
            vid = args[1] if len(args) > 1 else ""
            out = cmd_lyrics(vid)
        elif cmd == "album":
            bid = args[1] if len(args) > 1 else ""
            out = cmd_album(bid)
        elif cmd == "charts":
            cc = args[1] if len(args) > 1 else "IN"
            out = cmd_charts(cc)
        else:
            out = {"ok": False, "error": f"unknown_command:{cmd}"}
    except Exception as exc:
        out = {"ok": False, "error": str(exc)[:220]}
    print(json.dumps(out, ensure_ascii=False))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
