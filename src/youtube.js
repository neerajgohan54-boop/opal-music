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
  return `${norm}|${audioBias ? 1 : 0}|${pageToken || ''}`;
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

function cleanMusicMeta(rawTitle, rawChannel, queryArtist = '') {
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

  const isShort = /#shorts\b|\byoutube\s+shorts\b/i.test(originalTitle);
  const isNonMusicVideo = /reaction|reacts\b|trailer\b|teaser\b|making\s*of|behind\s*the\s*scenes|\bbts\b|interview|podcast|review\b|choreography|dance\s+tutorial|whatsapp\s+status|\bstatus\s+video\b|ringtone/i.test(originalTitle);
  const isLyricChannel = /\b(7clouds|unique\s*vibes|taj\s*tracks|shadows\s*music|vibe\s*music|latin\s*hype|pizza\s*music|cassy\s*music|dan\s*music|auramelody|lyric\s*world|lyrics\s*hub|soul\s*lyrics)\b/i.test(originalArtist);
  const isLyricTitle = /\b(lyric(s|al)?(\s+video)?)\b/i.test(originalTitle);
  const isEditOrCover = /\b(slowed|reverb|8d(\s+audio)?|nightcore|sped\s*up|karaoke|instrumental\s*cover|piano\s*cover|guitar\s*cover|cover\s+by|tribute|mashup|chipmunk|bass\s*boosted|tiktok\s*version)\b/i.test(originalTitle);
  const isOfficialAudio = /\bofficial\s*audio\b|\baudio\s*only\b/i.test(originalTitle);
  const isOfficialMusicVideo = /\bofficial\s*(hd\s*|4k\s*)?(music\s*)?video\b|\bmusic\s*video\b/i.test(originalTitle);
  const isFullSong = /\bfull\s*song\b|\bfull\s*audio\b|\bsoundtrack\b|\bost\b/i.test(originalTitle);

  let audioScore = 0;
  // Strongly prioritize authentic original artist / label / Topic / VEVO releases
  if (isTopic) audioScore += 10;
  if (isVevo) audioScore += 8;
  if (isOfficialAudio) audioScore += 7;
  if (matchesQueryArtist) audioScore += 7;
  if (isMajorLabel) audioScore += 6;
  if (isOfficialMusicVideo) audioScore += 4;
  if (isFullSong && !isLyricTitle) audioScore += 2;

  // Demote lyric channels, fan edits, slowed/reverb, covers, karaoke & non-music
  if (isLyricChannel) audioScore -= 10;
  if (isLyricTitle && !isTopic && !isVevo && !isMajorLabel) audioScore -= 7;
  else if (isLyricTitle) audioScore -= 3;
  if (isEditOrCover) audioScore -= 8;
  if (isNonMusicVideo) audioScore -= 10;
  if (isShort) audioScore -= 12;

  const isLyricOrEdit = (isLyricChannel || isLyricTitle || isEditOrCover) && !isTopic;
  const isOriginalOfficial = !isLyricOrEdit && !isShort && !isNonMusicVideo
    && (isTopic || isVevo || isMajorLabel || isOfficialAudio || matchesQueryArtist || isOfficialMusicVideo);
  const isAudioTrack = isTopic || isOfficialAudio || (!isShort && !isNonMusicVideo && audioScore >= 4);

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
    isTopic,
    isVevo,
    isMajorLabel,
    isOriginalOfficial,
    isLyricOrEdit,
    isAudioTrack,
    isShort,
    isNonMusicVideo,
    audioScore,
  };
}

const ytInFlight = new Map();
export function searchYouTubeCatalog(query, sessionApiKey = '', options = {}) { const key = [String(query || '').toLowerCase().replace(/\s+/g, ' ').trim(), sessionApiKey ? 'personal' : 'shared', options.pageToken || '', options.audioBias ? 'audio' : 'video', options.maxResults || 16].join('|'); if (ytInFlight.has(key)) return ytInFlight.get(key); const promise = searchYouTubeCatalogInner(query, sessionApiKey, options).finally(() => ytInFlight.delete(key)); ytInFlight.set(key, promise); return promise; }
async function searchYouTubeCatalogInner(query, sessionApiKey = '', options = {}) {
  const cleanQuery = String(query || '').trim().slice(0, 120);
  if (!cleanQuery) {
    return { configured: hasBuiltInYouTubeSearch(), query: '', results: [] };
  }
  const hasPersonalKey = Boolean(sessionApiKey && sessionApiKey.trim());
  const audioBias = Boolean(options.audioBias);
  const pageToken = options.pageToken ? String(options.pageToken) : '';
  const queryArtist = options.queryArtist || '';
  const maxResults = Math.max(5, Math.min(25, Number(options.maxResults) || 24));
  const queryToSend = audioBias && !/\b(audio|lyrics?|official)\b/i.test(cleanQuery)
    ? `${cleanQuery} official audio`
    : cleanQuery;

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

  // 2. Circuit breaker: if daily quota already exhausted on built-in key, fail fast without spamming 403s
  if (!hasPersonalKey && BUILT_IN_YT_KEY && isQuotaExceeded()) {
    const err = new Error('Daily YouTube search quota reached (resets midnight PT). Cached tracks, Top Charts, and Full Audius Streams still play right here, or add your own free YouTube API key.');
    err.code = 'quotaExceeded';
    throw err;
  }

  const rerank = (items) => {
    const mapped = items.map((item) => {
      const meta = cleanMusicMeta(item.rawTitle || item.title, item.artist, queryArtist);
      return { ...item, ...meta };
    });
    return mapped.sort((a, b) => b.audioScore - a.audioScore);
  };

  // If the user explicitly supplies a per-tab override key, proxy via /api/yt-search.
  if (hasPersonalKey) {
    const res = await fetch(`/api/yt-search?q=${encodeURIComponent(queryToSend)}&max=${Math.min(20, maxResults)}`, {
      headers: { 'X-YouTube-Api-Key': sessionApiKey.trim() },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'YouTube search failed.');
      if (res.status === 429 || /quota/i.test(err.message)) err.code = 'quotaExceeded';
      throw err;
    }
    const results = rerank(data.results || []);
    return { configured: true, query: cleanQuery, results, fromCache: false };
  }

  // Server-first: Innertube + shared cache saves official API quota; direct key is backup.
  if (!hasPersonalKey && !pageToken) { try {
    const res = await fetch('/api/yt-search?q=' + encodeURIComponent(queryToSend) + '&max=' + Math.min(20, maxResults));
    const data = await res.json().catch(() => ({}));
    if (data.quotaExceeded) markQuotaExceeded();
    if (res.ok && Array.isArray(data.results) && data.results.length) { const results = rerank(data.results); saveYtCache(cleanQuery, audioBias, pageToken, results, data.nextPageToken || ''); return { configured: true, query: cleanQuery, results, fromCache: Boolean(data.cached), nextPageToken: data.nextPageToken || '' }; }
  } catch (e) { console.warn('Server YouTube search failed, falling back to direct key:', e.message); } }
  // Primary path: direct browser request using referrer-restricted YouTube browser key.
  if (BUILT_IN_YT_KEY) {
    const apiUrl = new URL('https://www.googleapis.com/youtube/v3/search');
    apiUrl.searchParams.set('part', 'snippet');
    apiUrl.searchParams.set('type', 'video');
    apiUrl.searchParams.set('videoCategoryId', '10');
    apiUrl.searchParams.set('videoEmbeddable', 'true');
    apiUrl.searchParams.set('safeSearch', 'none');
    apiUrl.searchParams.set('maxResults', String(maxResults));
    apiUrl.searchParams.set('q', queryToSend);
    if (pageToken) apiUrl.searchParams.set('pageToken', pageToken);
    apiUrl.searchParams.set('key', BUILT_IN_YT_KEY);

    const res = await fetch(apiUrl.toString(), { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = data?.error?.errors?.[0]?.reason || '';
      const rawMsg = data?.error?.message || `YouTube search failed (${res.status}).`;
      if (reason === 'quotaExceeded' || /quota/i.test(rawMsg)) {
        markQuotaExceeded();
        const err = new Error('Daily YouTube search quota reached (resets midnight PT). Cached tracks, Top Charts, and Full Audius Streams still play right here, or add your own free YouTube API key.');
        err.code = 'quotaExceeded';
        throw err;
      }
      if (res.status === 403 && /referrer|referer/i.test(rawMsg)) {
        throw new Error('YouTube key restrictions are propagating — wait ~1 minute and retry.');
      }
      throw new Error(decodeHtmlText(rawMsg, 180) || 'YouTube search failed.');
    }

    const mapped = (Array.isArray(data?.items) ? data.items : [])
      .map((item) => {
        const videoId = item?.id?.videoId || '';
        const sn = item?.snippet || {};
        if (!YT_ID_REGEX.test(videoId)) return null;
        const thumb = sn.thumbnails?.high?.url || sn.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        const safeThumb = thumb.startsWith('https://') ? thumb : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        const meta = cleanMusicMeta(sn.title, sn.channelTitle, queryArtist);
        return {
          youtubeId: videoId,
          thumbnail: safeThumb,
          isLive: sn.liveBroadcastContent === 'live',
          ...meta,
        };
      })
      .filter(Boolean);

    const results = mapped.sort((a, b) => b.audioScore - a.audioScore);
    const nextPageToken = data.nextPageToken || '';
    // Save to persistent 7-day cache
    const cache = loadYtCache();
    cache[makeCacheKey(cleanQuery, audioBias, pageToken)] = {
      query: cleanQuery,
      results,
      nextPageToken,
      ts: Date.now(),
    };
    saveYtCache(cache);
    return { configured: true, query: cleanQuery, results, nextPageToken, fromCache: false };
  }

  // Fallback to server proxy when running with a server-side YOUTUBE_API_KEY secret.
  const res = await fetch(`/api/yt-search?q=${encodeURIComponent(queryToSend)}&max=${Math.min(20, maxResults)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'YouTube search failed.');
    if (/quota/i.test(err.message)) err.code = 'quotaExceeded';
    throw err;
  }
  const results = rerank(data.results || []);
  return { configured: Boolean(data.configured), query: cleanQuery, results, fromCache: false };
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
