// Official YouTube IFrame Player API controller + search and metadata helpers.
import ytClientConfig from './yt-client-config.json';

const YT_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const BUILT_IN_YT_KEY = (ytClientConfig && typeof ytClientConfig.apiKey === 'string')
  ? ytClientConfig.apiKey.trim()
  : '';

let ytApiPromise = null;

export function hasBuiltInYouTubeSearch() {
  return Boolean(BUILT_IN_YT_KEY);
}

function decodeHtmlText(val, max = 140) {
  if (typeof val !== 'string') return '';
  return val
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, max);
}

function loadYouTubeApi() {
  if (window.YT && window.YT.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(window.YT);
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

export async function fetchYouTubeMetadata(videoId) {
  const res = await fetch(`/api/yt-oembed?id=${encodeURIComponent(videoId)}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not load YouTube track details.');
  }
  return res.json();
}

const YT_CACHE_KEY = 'opal_yt_cache_v1';
const YT_QUOTA_KEY = 'opal_yt_quota_day_v1';
const YT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const YT_CACHE_MAX = 200;

function getPtDayStamp() {
  try {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

let memoryYtCache = null;
function loadYtCache() {
  if (memoryYtCache) return memoryYtCache;
  try {
    const raw = JSON.parse(localStorage.getItem(YT_CACHE_KEY) || '{}');
    memoryYtCache = raw && typeof raw === 'object' ? raw : {};
  } catch {
    memoryYtCache = {};
  }
  return memoryYtCache;
}

function saveYtCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length > YT_CACHE_MAX) {
    entries.sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
    memoryYtCache = Object.fromEntries(entries.slice(0, YT_CACHE_MAX));
  } else {
    memoryYtCache = cache;
  }
  try {
    localStorage.setItem(YT_CACHE_KEY, JSON.stringify(memoryYtCache));
  } catch {
    // Storage quota full — keep in-memory cache
  }
}

function makeCacheKey(query, audioBias, pageToken = '') {
  const norm = String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return `${norm}|${audioBias ? 1 : 0}|${pageToken || ''}|v3`;
}

export function getCachedYouTubeSearch(query, audioBias = true, pageToken = '') {
  const cache = loadYtCache();
  const key = makeCacheKey(query, audioBias, pageToken);
  const hit = cache[key];
  if (hit && Array.isArray(hit.results) && (Date.now() - (hit.ts || 0)) < YT_CACHE_TTL_MS) {
    return hit;
  }
  // Soft match: if audioBias key missed, check non-bias or opposite key with same query
  const altKey = makeCacheKey(query, !audioBias, pageToken);
  const alt = cache[altKey];
  if (alt && Array.isArray(alt.results) && (Date.now() - (alt.ts || 0)) < YT_CACHE_TTL_MS) {
    return alt;
  }
  return null;
}

export function isQuotaExceeded() {
  try {
    return localStorage.getItem(YT_QUOTA_KEY) === getPtDayStamp();
  } catch {
    return false;
  }
}

export function markQuotaExceeded() {
  try {
    localStorage.setItem(YT_QUOTA_KEY, getPtDayStamp());
  } catch { /* ignore */ }
}

export function resetQuotaFlag() {
  try {
    localStorage.removeItem(YT_QUOTA_KEY);
  } catch { /* ignore */ }
}

export function getCachedYouTubeSuggestions(prefix, limit = 6) {
  const q = String(prefix || '').toLowerCase().trim();
  const cache = loadYtCache();
  const out = [];
  const seen = new Set();
  const entries = Object.values(cache).sort((a, b) => (b?.ts || 0) - (a?.ts || 0));
  for (const e of entries) {
    if (!e?.query) continue;
    const ql = e.query.toLowerCase();
    if ((!q || ql.includes(q)) && !seen.has(ql)) {
      seen.add(ql);
      out.push(e.query);
      if (out.length >= limit) break;
    }
  }
  return out;
}

const MAJOR_LABELS_RE = /\b(t-series|sony\s*music|universal\s*music|zee\s*music|yrf|yash\s*raj|warner\s*music|atlantic\s*records?|hybe\s*labels?|saregama|tips\s*official|speed\s*records?|desi\s*melodies|panorama\s*music|def\s*jam|interscope|republic\s*records?|columbia\s*records?|rca\s*records?|capitol\s*records?|emi\s*records?|polydor|geffen|jyp\s*entertainment|smtown|yg\s*entertainment|spinnin['’]?\s*records?|monstercat|ultra\s*music)\b/i;
const LONG_MIX_RE = /\b(\d+\s*(?:h|hr|hrs|hour|hours)\b|(?:30|45|60|90|120)\s*(?:m|min|mins|minute|minutes)\b|jukebox|full\s*album|non[- ]?stop|mega\s*mix|continuous\s*mix|dj\s*set|compilation|audio\s*jukebox|back\s*to\s*back|top\s+\d+\s+songs|playlist\b|lofi\s+beats?\s+to|study\s+beats|sleep\s+music|full\s+concert|podcast|mashup\s+mix|party\s+mix|bollywood\s+mix|all\s+songs\b|hits\s+jukebox|love\s+songs\s+jukebox)\b/i;

function cleanMusicMeta(rawTitle, rawChannel, queryArtist = '', durationSec = 0) {
  const originalTitle = decodeHtmlText(rawTitle, 140) || 'YouTube Track';
  const originalArtist = decodeHtmlText(rawChannel, 80) || 'YouTube Music';
  const isTopic = /\s*-\s*topic$/i.test(originalArtist);
  const artist = originalArtist.replace(/\s*-\s*topic$/i, '').trim() || originalArtist;
  const isVevo = /vevo$/i.test(originalArtist);
  const isMajorLabel = MAJOR_LABELS_RE.test(originalArtist);

  const normQueryArtist = String(queryArtist || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const normChannel = artist.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const matchesQueryArtist = Boolean(
    normQueryArtist && normQueryArtist.length >= 3
      && (normChannel.includes(normQueryArtist) || normQueryArtist.includes(normChannel.split(' ')[0] || '___'))
  );

  const dur = Math.max(0, Math.round(Number(durationSec) || 0));
  const isShort = /#shorts\b|\byoutube\s+shorts\b/i.test(originalTitle) || (dur > 0 && dur < 55);
  const isLongMix = dur > 660 || LONG_MIX_RE.test(originalTitle);
  const isNonMusicVideo = /reaction|reacts\b|trailer\b|teaser\b|making\s*of|behind\s*the\s*scenes|\bbts\b|interview|podcast|review\b|choreography|dance\s+tutorial|whatsapp\s+status|\bstatus\s+video\b|ringtone/i.test(originalTitle);
  const isLyricChannel = /\b(7clouds|unique\s*vibes|taj\s*tracks|shadows\s*music|vibe\s*music|latin\s*hype|pizza\s*music|cassy\s*music|dan\s*music|auramelody|lyric\s*world|lyrics\s*hub|soul\s*lyrics)\b/i.test(originalArtist);
  const isLyricTitle = /\b(lyric(s|al)?(\s+video)?)\b/i.test(originalTitle);
  const isEditOrCover = /\b(slowed|reverb|8d(\s+audio)?|nightcore|sped\s*up|karaoke|instrumental\s*cover|piano\s*cover|guitar\s*cover|cover\s+by|tribute|mashup|chipmunk|bass\s*boosted|tiktok\s*version)\b/i.test(originalTitle);
  const isOfficialAudio = /\bofficial\s*audio\b|\baudio\s*only\b/i.test(originalTitle);
  const isOfficialMusicVideo = /\bofficial\s*(hd\s*|4k\s*)?(music\s*)?video\b|\bmusic\s*video\b/i.test(originalTitle);
  const isFullSong = /\bfull\s*song\b|\bfull\s*audio\b|\bsoundtrack\b|\bost\b/i.test(originalTitle);

  let audioScore = 0;
  // Strongly prioritize authentic original artist / label / Topic / VEVO releases
  if (isTopic) audioScore += 12;
  if (isVevo) audioScore += 9;
  if (isOfficialAudio) audioScore += 8;
  if (matchesQueryArtist) audioScore += 8;
  if (isMajorLabel) audioScore += 7;
  if (isOfficialMusicVideo) audioScore += 4;
  if (isFullSong && !isLyricTitle) audioScore += 2;
  if (dur >= 90 && dur <= 420) audioScore += 4;

  // Demote long 1-hour playlists/mixes, lyric channels, fan edits, slowed/reverb, covers, karaoke & non-music
  if (isLongMix) audioScore -= 18;
  if (isLyricChannel) audioScore -= 12;
  if (isLyricTitle && !isTopic && !isVevo && !isMajorLabel) audioScore -= 8;
  else if (isLyricTitle) audioScore -= 3;
  if (isEditOrCover) audioScore -= 10;
  if (isNonMusicVideo) audioScore -= 12;
  if (isShort) audioScore -= 14;

  const isLyricOrEdit = (isLyricChannel || isLyricTitle || isEditOrCover) && !isTopic;
  const isOriginalOfficial = !isLyricOrEdit && !isShort && !isNonMusicVideo && !isLongMix
    && (isTopic || isVevo || isMajorLabel || isOfficialAudio || matchesQueryArtist || isOfficialMusicVideo);
  const isAudioTrack = isTopic || isOfficialAudio || (!isShort && !isNonMusicVideo && !isLongMix && audioScore >= 4);

  // Strip noisy resolution/promo suffix tags for cleaner music-app display.
  let title = originalTitle
    .replace(/\s*[\[(]\s*(official\s*(hd\s*|4k\s*)?(music\s*)?video|full\s*video\s*song?|4k(\s*ultra\s*hd)?|8k\/4k|hd|hq)\s*[\])]/gi, '')
    .replace(/\s*\|\s*(4k|8k\/4k|hd|full\s*video|music\s*video|official\s*video).*$/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (title.length < 3) title = originalTitle;

  return {
    title,
    artist,
    rawTitle: originalTitle,
    duration: dur,
    isTopic,
    isVevo,
    isMajorLabel,
    isOriginalOfficial,
    isLyricOrEdit,
    isAudioTrack,
    isShort,
    isLongMix,
    isNonMusicVideo,
    audioScore,
  };
}

const ytInFlight = new Map();
export function searchYouTubeCatalog(query, sessionApiKey = '', options = {}) { const key = [String(query || '').toLowerCase().replace(/\s+/g, ' ').trim(), sessionApiKey ? 'personal' : 'shared', options.pageToken || '', options.audioBias ? 'audio' : 'video', options.maxResults || 24, 'v2'].join('|'); if (ytInFlight.has(key)) return ytInFlight.get(key); const promise = searchYouTubeCatalogInner(query, sessionApiKey, options).finally(() => ytInFlight.delete(key)); ytInFlight.set(key, promise); return promise; }
async function searchYouTubeCatalogInner(query, sessionApiKey = '', options = {}) {
  const cleanQuery = String(query || '').trim().slice(0, 120);
  if (!cleanQuery) {
    return { configured: hasBuiltInYouTubeSearch(), query: '', results: [] };
  }
  const hasPersonalKey = Boolean(sessionApiKey && sessionApiKey.trim());
  const audioBias = Boolean(options.audioBias);
  const allowLong = Boolean(options.allowLong) || LONG_MIX_RE.test(cleanQuery);
  const pageToken = options.pageToken ? String(options.pageToken) : '';
  const queryArtist = options.queryArtist || '';
  const maxResults = Math.max(5, Math.min(25, Number(options.maxResults) || 25));
  const queryToSend = cleanQuery;

  // 1. Check 7-day persistent cache first (zero YouTube API quota!)
  if (!options.bypassCache && !hasPersonalKey) {
    const cached = getCachedYouTubeSearch(cleanQuery, audioBias, pageToken);
    if (cached) {
      return {
        configured: true,
        query: cleanQuery,
        results: cached.results,
        nextPageToken: cached.nextPageToken || '',
        fromCache: true,
      };
    }
  }

  // 2. Always route through keyless server Innertube (zero API key, zero daily quota errors)
  const rerank = (items) => {
    const mapped = items.map((item) => {
      const meta = cleanMusicMeta(item.rawTitle || item.title, item.artist, queryArtist, item.duration || 0);
      return { ...item, ...meta };
    });
    const filtered = allowLong
      ? mapped.filter((r) => !r.isShort && !r.isNonMusicVideo)
      : mapped.filter((r) => !r.isLive && !r.isLongMix && !r.isShort && !r.isNonMusicVideo && (!Number(r.duration) || Number(r.duration) <= 480));
    const pool = filtered.length >= 2 ? filtered : mapped.filter((r) => !r.isLive && !r.isShort);
    return pool.sort((a, b) => b.audioScore - a.audioScore);
  };

  try {
    const res = await fetch(`/api/yt-search?q=${encodeURIComponent(queryToSend)}&max=${Math.min(25, maxResults)}&mode=${audioBias ? 'audio' : 'video'}${allowLong ? '&allowLong=1' : ''}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data.results)) {
      const results = rerank(data.results);
      if (results.length && !pageToken) {
        saveYtCache(cleanQuery, audioBias, pageToken, results, data.nextPageToken || '');
      }
      return { configured: true, query: cleanQuery, results, fromCache: Boolean(data.cached), nextPageToken: data.nextPageToken || '' };
    }
    throw new Error(data.error || 'YouTube search unavailable right now.');
  } catch (e) {
    throw new Error(e?.message || 'YouTube search unavailable right now.');
  }
}

export function createYouTubeController(containerId, { onStateChange, onError, onReady }) {
  let player = null;
  let ready = false;
  let pendingCall = null;
  let currentVolume = 78;

  async function ensurePlayer(initialVideoId = '') {
    if (player && ready) return player;
    const YT = await loadYouTubeApi();
    if (player) return player;

    return new Promise((resolve) => {
      player = new YT.Player(containerId, {
        width: '100%',
        height: '100%',
        videoId: initialVideoId || undefined,
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            ready = true;
            try { player.setVolume(currentVolume); } catch { /* ignore */ }
            onReady?.();
            if (pendingCall) {
              const fn = pendingCall;
              pendingCall = null;
              fn();
            }
            resolve(player);
          },
          onStateChange: (ev) => {
            onStateChange?.(ev.data);
          },
          onError: (ev) => {
            onError?.(ev.data);
          },
        },
      });
    });
  }

  return {
    async loadAndPlay(videoId, startSeconds = 0, autoPlay = true) {
      await ensurePlayer(videoId);
      const exec = () => {
        try {
          if (autoPlay) {
            player.loadVideoById({ videoId, startSeconds: Math.max(0, startSeconds) });
          } else {
            player.cueVideoById({ videoId, startSeconds: Math.max(0, startSeconds) });
          }
          player.setVolume(currentVolume);
        } catch {
          // Wait for ready
        }
      };
      if (ready) exec();
      else pendingCall = exec;
    },

    play() {
      if (ready && player) {
        try { player.playVideo(); } catch { /* ignore */ }
      }
    },

    pause() {
      if (ready && player) {
        try { player.pauseVideo(); } catch { /* ignore */ }
      }
    },

    stop() {
      if (ready && player) {
        try { player.stopVideo(); } catch { /* ignore */ }
      }
    },

    seek(sec) {
      if (ready && player) {
        try { player.seekTo(Math.max(0, sec), true); } catch { /* ignore */ }
      }
    },

    setVolume(vol0to1) {
      currentVolume = Math.round(Math.max(0, Math.min(1, vol0to1)) * 100);
      if (ready && player) {
        try { player.setVolume(currentVolume); } catch { /* ignore */ }
      }
    },

    getCurrentTime() {
      if (ready && player && typeof player.getCurrentTime === 'function') {
        try { return player.getCurrentTime() || 0; } catch { return 0; }
      }
      return 0;
    },

    getDuration() {
      if (ready && player && typeof player.getDuration === 'function') {
        try { return player.getDuration() || 0; } catch { return 0; }
      }
      return 0;
    },

    getVideoId() {
      if (ready && player && typeof player.getVideoData === 'function') {
        try { return player.getVideoData()?.video_id || ''; } catch { return ''; }
      }
      return '';
    },
  };
}
