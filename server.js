import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const YTM_BRIDGE_SCRIPT = path.join(__dirname, 'scripts', 'ytm_bridge.py');
const YTM_PYTHON_BIN = process.env.YTMUSIC_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
let _ytmProbePromise = null;
let _ytmStatusCache = { available: false, version: '', auth: false, checkedAt: 0 };

function runYtmBridge(args, timeoutMs = 8500) {
  return new Promise((resolve) => {
    if (!fs.existsSync(YTM_BRIDGE_SCRIPT)) {
      return resolve({ ok: false, error: 'bridge_missing' });
    }
    execFile(
      YTM_PYTHON_BIN,
      [YTM_BRIDGE_SCRIPT, ...args],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err && !stdout) return resolve({ ok: false, error: String(err.message || 'exec_failed').slice(0, 120) });
        try {
          const parsed = JSON.parse(String(stdout || '').trim());
          resolve(parsed && typeof parsed === 'object' ? parsed : { ok: false, error: 'bad_json' });
        } catch {
          resolve({ ok: false, error: 'invalid_json' });
        }
      }
    );
  });
}

function probeYtmBridge() {
  if (_ytmProbePromise && Date.now() - _ytmStatusCache.checkedAt < 5 * 60 * 1000) {
    return _ytmProbePromise;
  }
  _ytmProbePromise = runYtmBridge(['probe'], 4500).then((res) => {
    _ytmStatusCache = {
      available: Boolean(res?.ok && res?.available),
      version: String(res?.version || ''),
      auth: Boolean(res?.auth),
      checkedAt: Date.now(),
    };
    return _ytmStatusCache;
  });
  return _ytmProbePromise;
}
// Warm probe non-blockingly on startup
probeYtmBridge().catch(() => {});

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

const YT_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const AUDIUS_ID_REGEX = /^[A-Za-z0-9]{3,20}$/;

app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

// Opal Premium unlock (manual-code MVP). Codes live only in env OPAL_PREMIUM_CODES.
const premiumAttempts = new Map();
app.post("/api/premium/unlock", (req, res) => {
  const ip = req.ip || "unknown"; const now = Date.now();
  const rec = premiumAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > rec.resetAt) { rec.count = 0; rec.resetAt = now + 15 * 60 * 1000; }
  if (rec.count >= 10) return res.status(429).json({ ok: false, error: "too_many_attempts" });
  rec.count += 1; premiumAttempts.set(ip, rec);
  const codes = String(process.env.OPAL_PREMIUM_CODES || "").split(",").map((c) => c.trim()).filter(Boolean);
  const code = String((req.body && req.body.code) || "").trim();
  if (code && (codes.includes(code) || premiumStore.codes.includes(code))) return res.json({ ok: true, premiumUntil: now + 30 * 24 * 60 * 60 * 1000 });
  return res.status(403).json({ ok: false });
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/api/health', async (_req, res) => {
  const ytm = await probeYtmBridge();
  res.json({
    ok: true,
    service: 'opal-music',
    ytSearchConfigured: true,
    ytAlgorithm: ytm.available ? 'ytmusicapi+innertube-radio' : 'youtube-innertube-radio',
    ytmusicapi: { available: ytm.available, version: ytm.version || null, auth: ytm.auth },
    spotifyEmbedReady: true,
    inSiteCatalog: true,
  });
});

app.get('/api/ytm-status', async (_req, res) => {
  const ytm = await probeYtmBridge();
  res.json({
    ok: true,
    available: ytm.available,
    version: ytm.version || null,
    auth: ytm.auth,
    docsUrl: 'https://ytmusicapi.readthedocs.io/en/stable/',
    playbackEngine: 'youtube-iframe-player',
    note: ytm.available
      ? 'ytmusicapi active for radio, lyrics fallback, and search enrichment; audio/video plays inside the YouTube IFrame Player.'
      : 'Pure Node Innertube active. Install Python ytmusicapi locally (pip install ytmusicapi) to enable the ytmusicapi bridge.',
  });
});

function cleanText(val, max = 140) {
  return typeof val === 'string'
    ? val.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max)
    : '';
}

async function fetchJsonWithTimeout(url, ms = 5500, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'OpalMusic/1.0 (+https://opal-music.cloud.run)',
        ...headers,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function mapAudiusTrack(item) {
  const id = typeof item?.id === 'string' ? item.id : '';
  if (!AUDIUS_ID_REGEX.test(id)) return null;
  const art = item?.artwork?.['1000x1000'] || item?.artwork?.['480x480'] || item?.artwork?.['150x150'] || '/assets/ocean-glass.jpg';
  const safeArt = (typeof art === 'string' && art.startsWith('https://')) ? art : '/assets/ocean-glass.jpg';
  return {
    id: `aud-${id}`,
    trackKey: `aud-${id}`,
    source: 'stream',
    provider: 'Audius',
    title: cleanText(item?.title, 140) || 'Untitled Track',
    artist: cleanText(item?.user?.name, 80) || 'Independent Artist',
    album: cleanText(item?.genre, 40) || 'Open Stream',
    genre: cleanText(item?.genre, 32) || 'Electronic',
    cover: safeArt,
    streamUrl: `https://api.audius.co/v1/tracks/${id}/stream`,
    duration: Number.isFinite(Number(item?.duration)) ? Math.max(0, Math.round(Number(item.duration))) : 0,
    isDownloadable: false,
    isLive: false,
    bpm: 100,
  };
}

function upgradeItunesArt(raw, fallback = '/assets/rose-quartz.jpg') {
  const artRaw = typeof raw === 'string' ? raw : '';
  if (!artRaw.startsWith('https://')) return fallback;
  return artRaw.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/i, '/1200x1200bb.$1');
}

function mapItunesTrack(item) {
  const preview = typeof item?.previewUrl === 'string' ? item.previewUrl : '';
  if (!preview.startsWith('https://')) return null;
  const art = upgradeItunesArt(item?.artworkUrl100, '/assets/rose-quartz.jpg');
  const trackId = String(item?.trackId || '').replace(/[^0-9]/g, '');
  if (!trackId) return null;
  const releaseRaw = String(item?.releaseDate || '');
  const releaseYear = /^\d{4}/.test(releaseRaw) ? Number(releaseRaw.slice(0, 4)) : 0;
  return {
    id: `it-${trackId}`,
    trackKey: `it-${trackId}`,
    source: 'preview',
    provider: 'Global Catalog',
    title: cleanText(item?.trackName, 140) || 'Song Preview',
    artist: cleanText(item?.artistName, 80) || 'Artist',
    album: cleanText(item?.collectionName, 80) || 'Single',
    genre: cleanText(item?.primaryGenreName, 32) || 'Pop',
    cover: art,
    streamUrl: preview,
    duration: 30,
    fullDuration: Number.isFinite(Number(item?.trackTimeMillis)) ? Math.round(Number(item.trackTimeMillis) / 1000) : 0,
    releaseYear,
    isDownloadable: false,
    isLive: false,
    bpm: 108,
  };
}

function mapItunesRssEntry(entry) {
  const id = String(entry?.id?.attributes?.['im:id'] || '').replace(/[^0-9]/g, '');
  const links = Array.isArray(entry?.link) ? entry.link : (entry?.link ? [entry.link] : []);
  const previewLink = links.find((l) => String(l?.attributes?.type || '').includes('audio'));
  const preview = typeof previewLink?.attributes?.href === 'string' ? previewLink.attributes.href : '';
  if (!id || !preview.startsWith('https://')) return null;
  const imgs = Array.isArray(entry?.['im:image']) ? entry['im:image'] : [];
  const rawImg = imgs[imgs.length - 1]?.label || '';
  const cover = rawImg.startsWith('https://')
    ? rawImg.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/i, '/1200x1200bb.$1')
    : '/assets/rose-quartz.jpg';
  return {
    id: `it-${id}`,
    trackKey: `it-${id}`,
    source: 'preview',
    provider: 'Chart Song',
    title: cleanText(entry?.['im:name']?.label, 140) || 'Song',
    artist: cleanText(entry?.['im:artist']?.label, 80) || 'Artist',
    album: cleanText(entry?.['im:collection']?.['im:name']?.label, 80) || 'Single',
    genre: cleanText(entry?.category?.attributes?.label, 32) || 'Pop',
    cover,
    streamUrl: preview,
    duration: 30,
    isDownloadable: false,
    isLive: false,
    bpm: 108,
  };
}

function mapItunesRssAlbum(entry) {
  const albumId = String(entry?.id?.attributes?.['im:id'] || '').replace(/[^0-9]/g, '');
  if (!albumId) return null;
  const imgs = Array.isArray(entry?.['im:image']) ? entry['im:image'] : [];
  const rawImg = imgs[imgs.length - 1]?.label || '';
  const cover = rawImg.startsWith('https://')
    ? rawImg.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/i, '/1200x1200bb.$1')
    : '/assets/midnight-jade.jpg';
  const releaseRaw = String(entry?.['im:releaseDate']?.label || '');
  const year = /^\d{4}/.test(releaseRaw) ? releaseRaw.slice(0, 4) : '';
  return {
    id: `alb-${albumId}`,
    albumId,
    source: 'album',
    title: cleanText(entry?.['im:name']?.label, 140) || 'Album',
    artist: cleanText(entry?.['im:artist']?.label, 80) || 'Artist',
    genre: cleanText(entry?.category?.attributes?.label, 32) || 'Album',
    cover,
    year,
    trackCount: Number(entry?.['im:itemCount']?.label) || 0,
  };
}

function mapItunesAlbum(item) {
  const albumId = String(item?.collectionId || '').replace(/[^0-9]/g, '');
  if (!albumId) return null;
  const artRaw = typeof item?.artworkUrl100 === 'string' ? item.artworkUrl100 : '';
  const cover = artRaw.startsWith('https://')
    ? artRaw.replace('100x100bb', '1200x1200bb')
    : '/assets/solar-amber.jpg';
  const releaseRaw = String(item?.releaseDate || '');
  const year = /^\d{4}/.test(releaseRaw) ? releaseRaw.slice(0, 4) : '';
  return {
    id: `alb-${albumId}`,
    albumId,
    source: 'album',
    title: cleanText(item?.collectionName, 140) || 'Album',
    artist: cleanText(item?.artistName, 80) || 'Artist',
    genre: cleanText(item?.primaryGenreName, 32) || 'Music',
    cover,
    year,
    trackCount: Number(item?.trackCount) || 0,
  };
}

// Free, zero-API-key trending music combining India + Global chart songs, top albums, and Audius full-length tracks.
app.get('/api/trending', async (_req, res) => {
  const [audRes, inChartRes, usChartRes, gbChartRes, inAlbRes, usAlbRes] = await Promise.allSettled([
    fetchJsonWithTimeout('https://api.audius.co/v1/tracks/trending?time=week&limit=30', 6500),
    fetchJsonWithTimeout('https://itunes.apple.com/in/rss/topsongs/limit=50/json', 6500),
    fetchJsonWithTimeout('https://itunes.apple.com/us/rss/topsongs/limit=35/json', 6500),
    fetchJsonWithTimeout('https://itunes.apple.com/gb/rss/topsongs/limit=25/json', 6500),
    fetchJsonWithTimeout('https://itunes.apple.com/in/rss/topalbums/limit=25/json', 6500),
    fetchJsonWithTimeout('https://itunes.apple.com/us/rss/topalbums/limit=20/json', 6500),
  ]);

  const audTracks = audRes.status === 'fulfilled'
    ? (Array.isArray(audRes.value?.data) ? audRes.value.data : []).map(mapAudiusTrack).filter(Boolean)
    : [];

  const chartRaw = [
    ...(inChartRes.status === 'fulfilled' ? (Array.isArray(inChartRes.value?.feed?.entry) ? inChartRes.value.feed.entry : []) : []),
    ...(usChartRes.status === 'fulfilled' ? (Array.isArray(usChartRes.value?.feed?.entry) ? usChartRes.value.feed.entry : []) : []),
    ...(gbChartRes.status === 'fulfilled' ? (Array.isArray(gbChartRes.value?.feed?.entry) ? gbChartRes.value.feed.entry : []) : []),
  ];
  const seen = new Set();
  const chartTracks = chartRaw
    .map(mapItunesRssEntry)
    .filter((t) => {
      if (!t || seen.has(t.trackKey)) return false;
      seen.add(t.trackKey);
      return true;
    });

  const albRaw = [
    ...(inAlbRes.status === 'fulfilled' ? (Array.isArray(inAlbRes.value?.feed?.entry) ? inAlbRes.value.feed.entry : []) : []),
    ...(usAlbRes.status === 'fulfilled' ? (Array.isArray(usAlbRes.value?.feed?.entry) ? usAlbRes.value.feed.entry : []) : []),
  ];
  const seenAlb = new Set();
  const albums = albRaw
    .map(mapItunesRssAlbum)
    .filter((a) => {
      if (!a || seenAlb.has(a.albumId)) return false;
      seenAlb.add(a.albumId);
      return true;
    });

  res.json({
    tracks: [...chartTracks, ...audTracks],
    chartTracks,
    fullTracks: audTracks,
    albums,
    fallback: chartTracks.length === 0 && audTracks.length === 0 && albums.length === 0,
  });
});

// Unified full-discography music search (Artist lookup up to 200 songs + 200 albums + global search + Audius full streams).
const searchCache = new Map();
const SEARCH_TTL_MS = 10 * 60 * 1000;

app.get('/api/music-search', async (req, res) => {
  const q = cleanText(req.query.q, 120);
  if (!q) {
    return res.status(400).json({ error: 'Enter a song, artist, or album.', fullTracks: [], previews: [], albums: [] });
  }

  const cacheKey = q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_TTL_MS) {
    return res.json(cached.data);
  }

  const audiusUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&limit=30`;
  const itunesArtistUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=musicArtist&limit=5`;
  const itunesSongUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=160`;
  const itunesAlbumUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=album&limit=80`;
  const deezerUrl = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=35`;

  const [audRes, artRes, itSongRes, itAlbRes, dzRes] = await Promise.allSettled([
    fetchJsonWithTimeout(audiusUrl, 6500),
    fetchJsonWithTimeout(itunesArtistUrl, 5500),
    fetchJsonWithTimeout(itunesSongUrl, 7500),
    fetchJsonWithTimeout(itunesAlbumUrl, 7500),
    fetchJsonWithTimeout(deezerUrl, 5500),
  ]);

  let artistProfile = null;
  let artistSongs = [];
  let artistAlbums = [];

  const artists = artRes.status === 'fulfilled' && Array.isArray(artRes.value?.results) ? artRes.value.results : [];
  if (artists.length > 0) {
    const qNorm = q.toLowerCase().trim();
    const matched = artists.find((a) => String(a?.artistName || '').toLowerCase().trim() === qNorm)
      || artists.find((a) => String(a?.artistName || '').toLowerCase().includes(qNorm) || qNorm.includes(String(a?.artistName || '').toLowerCase().trim()))
      || artists[0];

    if (matched?.artistId) {
      const aid = String(matched.artistId).replace(/[^0-9]/g, '');
      if (aid) {
        const [aSongsRes, aAlbsRes] = await Promise.allSettled([
          fetchJsonWithTimeout(`https://itunes.apple.com/lookup?id=${aid}&entity=song&limit=200`, 8000),
          fetchJsonWithTimeout(`https://itunes.apple.com/lookup?id=${aid}&entity=album&limit=200`, 8000),
        ]);
        artistSongs = aSongsRes.status === 'fulfilled'
          ? (Array.isArray(aSongsRes.value?.results) ? aSongsRes.value.results : []).filter((x) => x?.wrapperType === 'track').map(mapItunesTrack).filter(Boolean)
          : [];
        artistAlbums = aAlbsRes.status === 'fulfilled'
          ? (Array.isArray(aAlbsRes.value?.results) ? aAlbsRes.value.results : []).filter((x) => x?.wrapperType === 'collection').map(mapItunesAlbum).filter(Boolean)
          : [];
        artistProfile = {
          artistId: aid,
          name: cleanText(matched.artistName, 80) || q,
          genre: cleanText(matched.primaryGenreName, 32) || 'Music',
          avatar: artistAlbums[0]?.cover || artistSongs[0]?.cover || '/assets/ocean-glass.jpg',
        };
      }
    }
  }

  const fullTracks = audRes.status === 'fulfilled'
    ? (Array.isArray(audRes.value?.data) ? audRes.value.data : []).map(mapAudiusTrack).filter(Boolean)
    : [];
  const searchSongs = itSongRes.status === 'fulfilled'
    ? (Array.isArray(itSongRes.value?.results) ? itSongRes.value.results : []).map(mapItunesTrack).filter(Boolean)
    : [];
  const searchAlbums = itAlbRes.status === 'fulfilled'
    ? (Array.isArray(itAlbRes.value?.results) ? itAlbRes.value.results : []).map(mapItunesAlbum).filter(Boolean)
    : [];
  const dzSongs = dzRes.status === 'fulfilled' && Array.isArray(dzRes.value?.data)
    ? dzRes.value.data
        .filter((d) => d && typeof d.preview === 'string' && d.preview.startsWith('https://'))
        .map((d) => ({
          id: `dz-${d.id}`,
          trackKey: `dz-${d.id}`,
          source: 'preview',
          provider: 'Deezer Catalog',
          title: cleanText(d.title, 140) || 'Song',
          artist: cleanText(d.artist?.name, 80) || 'Artist',
          album: cleanText(d.album?.title, 80) || 'Single',
          genre: 'Music',
          cover: (typeof d.album?.cover_big === 'string' && d.album.cover_big.startsWith('https://')) ? d.album.cover_big : '/assets/ocean-glass.jpg',
          streamUrl: d.preview,
          duration: 30,
          fullDuration: Number(d.duration) || 0,
          isDownloadable: false,
          isLive: false,
          bpm: 112,
        }))
    : [];

  // Deduplicate keeping full artist discography FIRST, then iTunes hits, then Deezer extras.
  const seenSongs = new Set();
  const seenTitleArtist = new Set();
  const previews = [];
  for (const t of [...artistSongs, ...searchSongs, ...dzSongs]) {
    if (!t || seenSongs.has(t.trackKey)) continue;
    const ta = `${normalizeBaseTitle(t.title)}|${String(t.artist || '').toLowerCase().slice(0, 18)}`;
    if (seenTitleArtist.has(ta)) continue;
    seenSongs.add(t.trackKey);
    seenTitleArtist.add(ta);
    previews.push(t);
  }

  const seenAlbs = new Set();
  const albums = [];
  for (const a of [...artistAlbums, ...searchAlbums]) {
    if (!a || seenAlbs.has(a.albumId)) continue;
    seenAlbs.add(a.albumId);
    albums.push(a);
  }

  if (artistProfile) {
    artistProfile.songCount = previews.length;
    artistProfile.albumCount = albums.length;
  }

  const payload = {
    query: q,
    artistProfile,
    fullTracks,
    previews,
    albums,
    totalSongs: previews.length + fullTracks.length,
    totalAlbums: albums.length,
  };

  if (searchCache.size >= 30) {
    const oldest = searchCache.keys().next().value;
    if (oldest) searchCache.delete(oldest);
  }
  searchCache.set(cacheKey, { at: Date.now(), data: payload });

  res.json(payload);
});

// Fetch full album tracklist + high-res artwork for the interactive Album Drawer.
app.get('/api/album-tracks', async (req, res) => {
  const albumId = String(req.query.id || '').replace(/[^0-9]/g, '');
  if (!albumId || albumId.length > 20) {
    return res.status(400).json({ error: 'Invalid album ID.', tracks: [] });
  }
  try {
    const data = await fetchJsonWithTimeout(`https://itunes.apple.com/lookup?id=${encodeURIComponent(albumId)}&entity=song`, 6500);
    const results = Array.isArray(data?.results) ? data.results : [];
    const collection = results.find((x) => x?.wrapperType === 'collection');
    const album = collection ? mapItunesAlbum(collection) : null;
    const tracks = results
      .filter((x) => x?.wrapperType === 'track' && typeof x?.previewUrl === 'string' && x.previewUrl.startsWith('https://'))
      .map((item) => {
        const mapped = mapItunesTrack(item);
        if (!mapped) return null;
        return {
          ...mapped,
          trackNumber: Number(item?.trackNumber) || 0,
          fullDuration: Number.isFinite(Number(item?.trackTimeMillis)) ? Math.round(Number(item.trackTimeMillis) / 1000) : 0,
        };
      })
      .filter(Boolean);
    res.json({ album, tracks });
  } catch {
    res.status(502).json({ error: 'Could not load album tracklist right now.', tracks: [] });
  }
});

// Related Auto-Queue Radio endpoint (zero API key, short TTL in-memory cache).
const relatedCache = new Map();
const RELATED_TTL_MS = 15 * 60 * 1000;

function extractArtistList(raw) {
  const cleaned = cleanText(raw, 120)
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '');
  const parts = cleaned
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\||\band\b|\/)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 1 && !/^(various artists|original|soundtrack)$/i.test(p));
  return [...new Set(parts)].slice(0, 3);
}

function normalizeBaseTitle(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/\((?:from|feat\.?|ft\.?|with|official|remaster|remix|version|live|acoustic|slowed|reverb|lofi|lo-fi|extended|radio|bonus)[^)]*\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s*-\s*(single|ep|from|remaster|remix|version|live|acoustic|slowed|reverb|edit|official).*$/i, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const LONG_MIX_RE = /\b(\d+\s*(?:h|hr|hrs|hour|hours)\b|(?:20|30|45|60|90|120|180)\s*(?:m|min|mins|minute|minutes)\b|jukebox|full\s*album|non[- ]?stop|mega\s*mix|continuous(?:\s*mix)?|dj\s*set|compilation|audio\s*jukebox|back\s*to\s*back|top\s+\d+\s+songs|best\s+of\b|playlist\b|lofi\s+beats?\s+to|study\s+beats|sleep\s+music|full\s+concert|podcast|mashup\s+mix|party\s+mix|bollywood\s+mix|all\s+songs\b|hits\s+jukebox|love\s+songs\s+jukebox|relaxing\s+music|hours?\s+of)\b/i;
const LIVE_STREAM_RE = /\b(live\s*(?:stream|concert|session|performance|at\b|from\b|in\b|on\b|tour|show|radio|24\s*\/\s*7|now|event|festival|unplugged)|24\s*\/\s*7|tiny\s*desk|boiler\s*room|coachella|lollapalooza|rolling\s*loud|npr\s*music|\(\s*live\s*\)|\[\s*live\s*\]|mtv\s+unplugged|\blive\s+hd\b|streaming\s+now|radio\s+station)\b/i;
const JUNK_TRACK_RE = /\b(karaoke|ringtone|8d\s*audio|slowed|reverb|nightcore|sped\s*up|chipmunk|lullaby|tribute|minus\s*one|piano\s*cover|guitar\s*cover|violin\s*cover|acoustic\s*cover|cover\s*version|instrumental\s*cover|commentary|skit|interview|made\s*famous\s*by|in\s*the\s*style\s*of|jukebox|non[- ]?stop|full\s*album|compilation|audio\s*jukebox|podcast|live\s+at|live\s+from|live\s+concert|tiny\s+desk)\b/i;
const ALT_VARIANT_RE = /\b(remix|live\s+at|live\s+from|acoustic\s+version|demo\s+version|radio\s+edit|extended\s+mix|instrumental)\b/i;

function scoreRelatedCandidate(track, ctx) {
  let score = 0;
  let reason = 'Similar Vibe';
  const tTitle = String(track.title || '');
  const tArtist = String(track.artist || '');
  const tAlbum = normalizeBaseTitle(track.album || '');
  const tGenre = String(track.genre || '').toLowerCase();
  const primaryLower = ctx.primaryLower;

  if (JUNK_TRACK_RE.test(tTitle) || JUNK_TRACK_RE.test(tArtist)) {
    return { score: -40, reason: 'Filtered', primaryMatch: false };
  }
  const altMismatch = !ctx.seedIsAlt && ALT_VARIANT_RE.test(tTitle);
  if (altMismatch) score -= 9;

  const isSameArtist = Boolean(primaryLower && primaryLower.length > 2 && tArtist.toLowerCase().includes(primaryLower));
  const isSameAlbum = Boolean(ctx.normAlbum && ctx.normAlbum.length > 2 && tAlbum.includes(ctx.normAlbum) && isSameArtist);
  const peerHit = ctx.peerLowerList.find((p) => p && p.length > 2 && tArtist.toLowerCase().includes(p));

  if (isSameAlbum) {
    score += 34;
    reason = 'Same Album';
  } else if (isSameArtist) {
    score += 24;
    reason = 'Same Artist';
  } else if (peerHit) {
    score += 21;
    reason = 'Featured Peer';
  }

  if (ctx.genreLower && ctx.genreLower.length > 2 && tGenre && (tGenre.includes(ctx.genreLower) || ctx.genreLower.includes(tGenre))) {
    score += 12;
    if (reason === 'Similar Vibe') reason = 'Similar Vibe';
  }

  const candYear = Number(track.releaseYear) || 0;
  if (ctx.seedYear > 1950 && candYear > 1950) {
    const gap = Math.abs(ctx.seedYear - candYear);
    if (gap <= 3) {
      score += 10;
      if (reason === 'Similar Vibe') reason = 'Era Match';
    } else if (gap <= 7) {
      score += 5;
    }
  }

  if (!altMismatch) score += 6;
  if (track.source === 'stream') {
    score += track.isDownloadable ? 8 : 4;
    if (reason === 'Similar Vibe') reason = 'Full Stream';
  }
  if (track.cover && track.cover.includes('1200x1200')) score += 3;

  return { score, reason, primaryMatch: isSameArtist };
}

function diversifyRecommendations(scored, maxTotal = 44) {
  const remaining = scored
    .filter((entry) => entry.score > -10)
    .sort((a, b) => b.score - a.score);
  const out = [];
  const artistCounts = new Map();
  let lastArtist = '';
  let streak = 0;

  while (remaining.length > 0 && out.length < maxTotal) {
    let pickIdx = -1;
    let bestAdjusted = -Infinity;
    const scanLimit = Math.min(remaining.length, 18);

    for (let i = 0; i < scanLimit; i++) {
      const cand = remaining[i];
      const artKey = extractArtistList(cand.track.artist)[0]?.toLowerCase() || cand.track.artist.toLowerCase();
      const count = artistCounts.get(artKey) || 0;
      let adj = cand.score;

      // Soft MMR diversity penalty: discourage hogging the queue & prevent > 2 in a row.
      if (artKey === lastArtist && streak >= 2) adj -= 35;
      else if (artKey === lastArtist && streak === 1) adj -= 9;
      adj -= count * (cand.primaryMatch ? 3.5 : 6.5);

      if (adj > bestAdjusted) {
        bestAdjusted = adj;
        pickIdx = i;
      }
    }

    if (pickIdx < 0) break;
    const [picked] = remaining.splice(pickIdx, 1);
    const artKey = extractArtistList(picked.track.artist)[0]?.toLowerCase() || picked.track.artist.toLowerCase();
    artistCounts.set(artKey, (artistCounts.get(artKey) || 0) + 1);
    if (artKey === lastArtist) streak += 1;
    else {
      lastArtist = artKey;
      streak = 1;
    }
    out.push({ ...picked.track, reason: picked.reason, recScore: Math.round(picked.score) });
  }
  return out;
}

const artworkCache = new Map();
const ARTWORK_TTL_MS = 24 * 60 * 60 * 1000;

app.get('/api/artwork', async (req, res) => {
  const rawTitle = cleanText(req.query.title, 120);
  const rawArtist = cleanText(req.query.artist, 100)
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .trim();
  const cleanTitle = rawTitle
    .replace(/\s*[\[(]\s*(official|lyric|audio|music\s*video|hd|4k|hq|visualizer|full\s*song|explicit|clean)[^)\]]*[\])]/gi, ' ')
    .replace(/\s*\|.*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleanTitle && !rawArtist) {
    return res.json({ found: false });
  }
  const cacheKey = `${cleanTitle.toLowerCase()}|${rawArtist.toLowerCase()}`;
  const cached = artworkCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ARTWORK_TTL_MS) {
    return res.json(cached.data);
  }

  try {
    const query = rawArtist && !/^(youtube|music|unknown|artist)/i.test(rawArtist)
      ? `${rawArtist} ${cleanTitle}`
      : cleanTitle;
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=6`;
    const data = await fetchJsonWithTimeout(url, 4500);
    const items = Array.isArray(data?.results) ? data.results : [];
    const targetTitle = normalizeBaseTitle(cleanTitle);
    const targetArtist = extractArtistList(rawArtist)[0]?.toLowerCase() || '';

    let best = null;
    let bestScore = 0;
    for (const item of items) {
      const iTitle = normalizeBaseTitle(item?.trackName || '');
      const iArtist = String(item?.artistName || '').toLowerCase();
      if (!item?.artworkUrl100) continue;
      let sc = 0;
      if (targetTitle && iTitle === targetTitle) sc += 20;
      else if (targetTitle && targetTitle.length > 2 && (iTitle.includes(targetTitle) || targetTitle.includes(iTitle))) sc += 12;
      if (targetArtist && targetArtist.length > 2 && iArtist.includes(targetArtist)) sc += 16;
      if (JUNK_TRACK_RE.test(String(item?.trackName || ''))) sc -= 20;
      if (sc > bestScore) {
        bestScore = sc;
        best = item;
      }
    }

    const payload = best && bestScore >= 12
      ? {
          found: true,
          cover: upgradeItunesArt(best.artworkUrl100, ''),
          album: cleanText(best.collectionName, 80) || '',
          genre: cleanText(best.primaryGenreName, 32) || '',
          releaseYear: /^\d{4}/.test(String(best.releaseDate || '')) ? Number(String(best.releaseDate).slice(0, 4)) : 0,
        }
      : { found: false };

    if (artworkCache.size >= 250) {
      const oldest = artworkCache.keys().next().value;
      if (oldest) artworkCache.delete(oldest);
    }
    artworkCache.set(cacheKey, { at: Date.now(), data: payload });
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.json(payload);
  } catch {
    return res.json({ found: false });
  }
});

const lyricsCache = new Map();
const LYRICS_TTL_MS = 24 * 60 * 60 * 1000;

function parseLrcLines(lrcText) {
  if (typeof lrcText !== 'string' || !lrcText.trim()) return [];
  const out = [];
  const tagRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  lrcText.split(/\r?\n/).forEach((rawLine) => {
    const matches = [...rawLine.matchAll(tagRe)];
    if (!matches.length) return;
    const text = rawLine.replace(tagRe, '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    matches.forEach((m) => {
      const mins = Number(m[1]) || 0;
      const secs = Number(m[2]) || 0;
      const fracRaw = m[3] || '0';
      const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
      const t = Math.round((mins * 60 + secs + frac) * 100) / 100;
      if (Number.isFinite(t) && t >= 0) out.push({ t, text: text.slice(0, 180) });
    });
  });
  out.sort((a, b) => a.t - b.t);
  return out.slice(0, 450);
}

function cleanLyricsQuery(rawTitle, rawArtist) {
  const title = cleanText(rawTitle, 120)
    .replace(/\s*[\[(]\s*(official|lyric|lyrics|audio|music\s*video|hd|4k|hq|visualizer|full\s*song|explicit|clean|remaster(?:ed)?|feat\.?[^)\]]*|ft\.?[^)\]]*)[^)\]]*[\])]/gi, ' ')
    .replace(/\s*\|.*$/, '')
    .replace(/\s*-\s*(official|lyric|audio|remaster).*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const artist = cleanText(rawArtist, 100)
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\/)\s*/i)[0]
    .trim();
  return { title, artist };
}

app.get('/api/lyrics', async (req, res) => {
  const rawTitle = cleanText(req.query.title, 120);
  const rawArtist = cleanText(req.query.artist, 100);
  const rawAlbum = cleanText(req.query.album, 80);
  const duration = Math.max(0, Math.round(Number(req.query.duration) || 0));
  const { title, artist } = cleanLyricsQuery(rawTitle, rawArtist);
  if (!title) {
    return res.json({ found: false, synced: false, lines: [], plainLines: [] });
  }
  const cacheKey = `${title.toLowerCase()}|${artist.toLowerCase()}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached && Date.now() - cached.at < LYRICS_TTL_MS) {
    return res.json(cached.data);
  }

  const ua = { 'User-Agent': 'OpalMusic/1.0 (+https://opal-music.cloud.run)' };
  let chosen = null;
  try {
    if (artist && !/^(youtube|opal studio|on your device|unknown)/i.test(artist)) {
      const getUrl = new URL('https://lrclib.net/api/get');
      getUrl.searchParams.set('track_name', title);
      getUrl.searchParams.set('artist_name', artist);
      if (rawAlbum && !/^(youtube|single|open stream|music)/i.test(rawAlbum)) {
        getUrl.searchParams.set('album_name', rawAlbum);
      }
      if (duration > 15 && duration < 1200) {
        getUrl.searchParams.set('duration', String(duration));
      }
      try {
        chosen = await fetchJsonWithTimeout(getUrl.toString(), 4500, ua);
      } catch {
        chosen = null;
      }
    }

    if (!chosen || !chosen.syncedLyrics) {
      const q = artist && !/^(youtube|opal studio|on your device|unknown)/i.test(artist)
        ? `${artist} ${title}`
        : title;
      const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`;
      const arr = await fetchJsonWithTimeout(searchUrl, 5000, ua).catch(() => []);
      if (Array.isArray(arr) && arr.length) {
        const tNorm = normalizeBaseTitle(title);
        const aNorm = artist.toLowerCase();
        let best = null;
        let bestScore = -1;
        for (const item of arr.slice(0, 10)) {
          if (!item || (!item.syncedLyrics && !item.plainLyrics)) continue;
          let sc = 0;
          if (item.syncedLyrics) sc += 30;
          const itTitle = normalizeBaseTitle(item.trackName || '');
          const itArtist = String(item.artistName || '').toLowerCase();
          if (tNorm && itTitle === tNorm) sc += 22;
          else if (tNorm && itTitle.includes(tNorm)) sc += 12;
          if (aNorm && aNorm.length > 2 && itArtist.includes(aNorm)) sc += 18;
          if (duration > 15 && Number(item.duration) > 0) {
            const diff = Math.abs(duration - Number(item.duration));
            if (diff <= 4) sc += 12;
            else if (diff <= 15) sc += 6;
            else if (diff > 45) sc -= 8;
          }
          if (sc > bestScore) {
            bestScore = sc;
            best = item;
          }
        }
        if (best && (!chosen || best.syncedLyrics || !chosen.plainLyrics)) {
          chosen = best;
        }
      }
    }

    const lines = chosen?.syncedLyrics ? parseLrcLines(chosen.syncedLyrics) : [];
    const plainLines = (!lines.length && typeof chosen?.plainLyrics === 'string')
      ? chosen.plainLyrics.split(/\r?\n/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 260)
      : [];

    let payload = (lines.length || plainLines.length)
      ? {
          found: true,
          synced: lines.length > 0,
          trackName: cleanText(chosen?.trackName, 120),
          artistName: cleanText(chosen?.artistName, 80),
          lines,
          plainLines,
        }
      : { found: false, synced: false, lines: [], plainLines: [] };

    if (!payload.found) {
      const youtubeId = cleanText(req.query.youtubeId, 24);
      if (YT_ID_REGEX.test(youtubeId)) {
        const ytm = await probeYtmBridge();
        if (ytm.available) {
          const ytmRes = await runYtmBridge(['lyrics', youtubeId], 7500);
          if (ytmRes?.ok && ytmRes?.found) {
            payload.found = true;
            payload.synced = Boolean(ytmRes.synced && Array.isArray(ytmRes.lines) && ytmRes.lines.length);
            payload.lines = Array.isArray(ytmRes.lines) ? ytmRes.lines : [];
            payload.plainLines = Array.isArray(ytmRes.plainLines) ? ytmRes.plainLines : [];
            payload.source = 'ytmusicapi';
          }
        }
      }
    }

    if (lyricsCache.size >= 150) {
      const oldest = lyricsCache.keys().next().value;
      if (oldest) lyricsCache.delete(oldest);
    }
    lyricsCache.set(cacheKey, { at: Date.now(), data: payload });
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.json(payload);
  } catch {
    return res.json({ found: false, synced: false, lines: [], plainLines: [] });
  }
});

// Curated sonic peer affinity graph for smarter genre/style recommendations across global catalogs
const ARTIST_PEER_GRAPH = {
  eminem: ['Dr. Dre', '50 Cent', 'Kendrick Lamar', 'J. Cole', 'Nas'],
  drake: ['Travis Scott', 'Future', 'J. Cole', '21 Savage', 'Kendrick Lamar'],
  'kendrick lamar': ['J. Cole', 'SZA', 'Travis Scott', 'Baby Keem', 'Nas'],
  'travis scott': ['Don Toliver', 'Future', 'Metro Boomin', 'The Weeknd', 'Drake'],
  'the weeknd': ['Frank Ocean', 'Travis Scott', 'Dua Lipa', 'Bruno Mars', 'Tame Impala'],
  'arijit singh': ['Pritam', 'Atif Aslam', 'Shreya Ghoshal', 'Mohit Chauhan', 'Vishal-Shekhar'],
  pritam: ['Arijit Singh', 'Atif Aslam', 'Vishal-Shekhar', 'Shreya Ghoshal', 'A.R. Rahman'],
  'a.r. rahman': ['Pritam', 'Arijit Singh', 'Shreya Ghoshal', 'Sonu Nigam', 'Amit Trivedi'],
  'ap dhillon': ['Diljit Dosanjh', 'Karan Aujla', 'Shubh', 'Sidhu Moose Wala', 'Gurinder Gill'],
  'diljit dosanjh': ['AP Dhillon', 'Karan Aujla', 'Shubh', 'Badshah', 'Harrdy Sandhu'],
  'karan aujla': ['AP Dhillon', 'Diljit Dosanjh', 'Shubh', 'Sidhu Moose Wala', 'Parmish Verma'],
  'taylor swift': ['Olivia Rodrigo', 'Lana Del Rey', 'Sabrina Carpenter', 'Gracie Abrams', 'Dua Lipa'],
  'billie eilish': ['Lorde', 'Lana Del Rey', 'Finneas', 'Olivia Rodrigo', 'Clairo'],
  'dua lipa': ['Calvin Harris', 'The Weeknd', 'Doja Cat', 'Ariana Grande', 'Sabrina Carpenter'],
  bts: ['Jung Kook', 'NewJeans', 'Stray Kids', 'BLACKPINK', 'TXT'],
  'daft punk': ['Justice', 'Fred again..', 'Kavinsky', 'Disclosure', 'Tame Impala'],
  'fred again': ['Disclosure', 'Four Tet', 'Skrillex', 'RÜFÜS DU SOL', 'Calvin Harris'],
  'frank ocean': ['SZA', 'Daniel Caesar', 'Tyler, The Creator', 'Steve Lacy', 'The Weeknd'],
  sza: ['Frank Ocean', 'Summer Walker', 'Daniel Caesar', 'Kendrick Lamar', 'Doja Cat'],
  coldplay: ['Imagine Dragons', 'OneRepublic', 'Keane', 'The Killers', 'Tame Impala'],
};

function getPeerArtists(artistName) {
  const key = String(artistName || '').toLowerCase().replace(/[^a-z0-9. ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!key) return [];
  if (ARTIST_PEER_GRAPH[key]) return ARTIST_PEER_GRAPH[key];
  const hitKey = Object.keys(ARTIST_PEER_GRAPH).find((k) => key.includes(k) || k.includes(key));
  return hitKey ? ARTIST_PEER_GRAPH[hitKey] : [];
}

const forYouCache = new Map();
const FOR_YOU_TTL_MS = 10 * 60 * 1000;
const deezerPeerCache = new Map();
const DEEZER_PEER_TTL_MS = 6 * 60 * 60 * 1000;

async function fetchDeezerSimilarArtists(artistName, limit = 6) {
  const clean = cleanText(artistName, 60);
  if (!clean || clean.length < 2) return [];
  const key = clean.toLowerCase();
  const hit = deezerPeerCache.get(key);
  if (hit && Date.now() - hit.at < DEEZER_PEER_TTL_MS) return hit.peers;
  try {
    const search = await fetchJsonWithTimeout(`https://api.deezer.com/search/artist?q=${encodeURIComponent(clean)}&limit=1`, 3200);
    const id = search?.data?.[0]?.id;
    if (!id) {
      deezerPeerCache.set(key, { at: Date.now(), peers: [] });
      return [];
    }
    const rel = await fetchJsonWithTimeout(`https://api.deezer.com/artist/${encodeURIComponent(String(id))}/related?limit=${limit}`, 3200);
    const peers = (Array.isArray(rel?.data) ? rel.data : [])
      .map((a) => cleanText(a?.name, 52))
      .filter((n) => n && n.length > 1 && n.toLowerCase() !== key);
    if (deezerPeerCache.size >= 160) {
      const oldest = deezerPeerCache.keys().next().value;
      if (oldest) deezerPeerCache.delete(oldest);
    }
    deezerPeerCache.set(key, { at: Date.now(), peers });
    return peers;
  } catch {
    return [];
  }
}

app.get('/api/for-you', async (req, res) => {
  const seedTitle = cleanText(req.query.seedTitle, 120);
  const seedArtist = cleanText(req.query.seedArtist, 100);
  const seedYoutubeId = cleanText(req.query.seedYoutubeId, 24);
  const artistsRaw = cleanText(req.query.artists, 200);
  const genresRaw = cleanText(req.query.genres, 120);
  const excludeRaw = cleanText(req.query.exclude, 600);
  const dislikesRaw = cleanText(req.query.dislikes, 800);
  const refresh = req.query.refresh === '1';

  const seedArtists = extractArtistList(seedArtist);
  const userArtists = artistsRaw.split(',').map((s) => cleanText(s, 48)).filter((s) => s.length > 1).slice(0, 3);
  const userGenres = genresRaw.split(',').map((s) => cleanText(s, 32)).filter((s) => s.length > 2).slice(0, 2);
  const excludeSet = new Set([...excludeRaw.split(','), ...dislikesRaw.split(',')].map((s) => s.trim()).filter(Boolean));

  const primary = seedArtists[0] || userArtists[0] || 'Eminem';
  const secondary = userArtists.find((a) => a.toLowerCase() !== primary.toLowerCase()) || '';
  const genrePick = userGenres[0] || 'Music';

  const cacheKey = `ytfy|${(seedYoutubeId || '').trim()}|${primary.toLowerCase()}|${secondary.toLowerCase()}|${normalizeBaseTitle(seedTitle).slice(0, 28)}`;
  const hit = !refresh ? forYouCache.get(cacheKey) : null;
  if (hit && Date.now() - hit.at < FOR_YOU_TTL_MS) {
    const filtered = hit.data.tracks.filter((t) => !excludeSet.has(t.trackKey));
    return res.json({ ...hit.data, tracks: filtered.slice(0, 24) });
  }

  // PRIMARY: YouTube's actual RD Mix recommendation algorithm (zero API key, zero quota)
  const ytJobs = [
    fetchYouTubeMixForSeed({
      youtubeId: YT_ID_REGEX.test(seedYoutubeId) ? seedYoutubeId : '',
      title: seedTitle,
      artist: primary,
      genre: genrePick,
      excludeKey: `yt-${seedYoutubeId}`,
      max: 24,
    }),
  ];
  if (secondary) {
    ytJobs.push(
      fetchYouTubeMixForSeed({
        youtubeId: '',
        title: '',
        artist: secondary,
        genre: genrePick,
        excludeKey: '',
        max: 12,
      })
    );
  }
  const settled = await Promise.allSettled(ytJobs);
  const primaryMix = settled[0]?.status === 'fulfilled' ? settled[0].value.tracks : [];
  const secondaryMix = settled[1]?.status === 'fulfilled' ? settled[1].value.tracks : [];

  const seenKeys = new Set(excludeSet);
  const seedBase = normalizeBaseTitle(seedTitle);
  const seenTitles = new Set(seedBase ? [seedBase] : []);
  const combined = [];
  const pushClean = (t, reasonOverride) => {
    if (!t || !t.trackKey || seenKeys.has(t.trackKey)) return;
    const bt = normalizeBaseTitle(t.title);
    if (bt && bt.length > 2 && seenTitles.has(bt)) return;
    seenKeys.add(t.trackKey);
    if (bt && bt.length > 2) seenTitles.add(bt);
    combined.push({ ...t, reason: reasonOverride || t.reason || 'YouTube Mix' });
  };

  // Interleave YouTube Mix picks cleanly (preserving YouTube's neural ranking order!)
  const pList = refresh ? primaryMix.slice().sort(() => Math.random() - 0.5) : primaryMix;
  const sList = refresh ? secondaryMix.slice().sort(() => Math.random() - 0.5) : secondaryMix;
  const maxLen = Math.max(pList.length, sList.length);
  for (let i = 0; i < maxLen && combined.length < 28; i++) {
    if (pList[i]) pushClean(pList[i], 'YouTube Mix');
    if (i % 2 === 1 && sList[Math.floor(i / 2)]) pushClean(sList[Math.floor(i / 2)], `YT Mix · ${secondary}`);
  }
  sList.forEach((t) => { if (combined.length < 28) pushClean(t, `YT Mix · ${secondary}`); });

  // Last-resort YouTube search refill if an obscure seed returned < 8 RD items
  if (combined.length < 8) {
    const extra = await innertubeSearch(`${primary} ${genrePick !== 'Music' ? genrePick : ''} songs`, 16, { allowLong: false }).catch(() => []);
    extra.forEach((v, idx) => {
      pushClean(mapYtSearchToMixTrack(v, genrePick, 'YouTube Pick', 82 - idx), 'YouTube Pick');
    });
  }

  const peerLabel = secondary || (combined.find((t) => extractArtistList(t.artist)[0]?.toLowerCase() !== primary.toLowerCase())?.artist?.split(',')[0] || '');
  const payload = {
    source: 'youtube-mix',
    seeds: { primary, secondary, peer: peerLabel, genre: genrePick },
    tracks: combined.slice(0, 24),
  };
  if (forYouCache.size >= 48) {
    const oldest = forYouCache.keys().next().value;
    if (oldest) forYouCache.delete(oldest);
  }
  forYouCache.set(cacheKey, { at: Date.now(), data: payload });
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.json(payload);
});

// ---- Legal Free Lossless .FLAC Discovery via Internet Archive Public API ----
const flacSearchCache = new Map();
const flacTracksCache = new Map();
const FLAC_CACHE_TTL_MS = 30 * 60 * 1000;
const ARCHIVE_ID_REGEX = /^[A-Za-z0-9._-]{3,120}$/;

const FLAC_CATEGORY_QUERIES = {
  all: 'title:(album OR live OR session OR lp OR ep OR vol OR music)',
  'desi-hiphop': '(indian OR hindi OR desi OR punjabi) AND (hip-hop OR rap OR beat OR instrumental OR remix OR live)',
  desi: '(sitar OR tabla OR raga OR hindustani OR carnatic OR bollywood OR indian)',
  live: 'title:(live OR concert OR session) AND NOT title:(dream OR speech OR lecture)',
  rock: 'subject:(rock OR alternative OR grunge OR punk OR metal OR indie)',
  jazz: 'subject:(jazz OR blues OR fusion OR swing)',
  electronic: 'subject:(electronic OR techno OR house OR synth OR idm OR downtempo)',
  classical: 'subject:(classical OR symphony OR orchestra OR piano OR chamber)',
  hiphop: 'subject:("hip-hop" OR "hip hop" OR rap OR beats OR instrumental)',
  ambient: 'subject:(ambient OR drone OR chillout OR soundscape OR experimental)',
  acoustic: 'subject:(folk OR acoustic OR bluegrass OR "singer-songwriter")',
};

const FLAC_SORT_MAP = {
  downloads: 'downloads+desc',
  date: 'publicdate+desc',
  title: 'titleSorter+asc',
};

app.get('/api/flac-search', async (req, res) => {
  const rawQ = cleanText(req.query.q, 80);
  const rawCat = cleanText(req.query.category, 24).toLowerCase();
  const category = FLAC_CATEGORY_QUERIES[rawCat] ? rawCat : 'all';
  const rawSort = cleanText(req.query.sort, 16).toLowerCase();
  const sortKey = FLAC_SORT_MAP[rawSort] ? rawSort : 'downloads';
  const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
  const rows = 24;

  const cacheKey = `${rawQ.toLowerCase()}|${category}|${sortKey}|${page}`;
  const hit = flacSearchCache.get(cacheKey);
  if (hit && Date.now() - hit.at < FLAC_CACHE_TTL_MS) {
    return res.json(hit.data);
  }

  const baseFilter = 'mediatype:audio AND format:"Flac" AND NOT collection:georgeblood AND NOT collection:78rpm AND NOT collection:podcasts AND NOT collection:librivoxaudio';
  const catFilter = FLAC_CATEGORY_QUERIES[category] || FLAC_CATEGORY_QUERIES.all;
  const cleanedQ = rawQ.replace(/["():]/g, ' ').trim();
  const queryExpr = cleanedQ
    ? `(${baseFilter}) AND (${cleanedQ})`
    : `(${baseFilter}) AND (${catFilter})`;
  const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(queryExpr)}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=downloads&fl[]=subject&sort[]=${FLAC_SORT_MAP[sortKey]}&rows=${rows}&page=${page}&output=json`;
  try {
    const data = await fetchJsonWithTimeout(url, 7000);
    const numFound = Number(data?.response?.numFound) || 0;
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    const albums = docs
      .filter((d) => d && ARCHIVE_ID_REGEX.test(String(d.identifier || '')))
      .map((d) => {
        const id = String(d.identifier);
        const creator = Array.isArray(d.creator) ? d.creator[0] : d.creator;
        const subj = Array.isArray(d.subject) ? d.subject[0] : d.subject;
        return {
          id: `flac-alb-${id}`,
          archiveId: id,
          source: 'flac-album',
          title: cleanText(d.title, 120) || id,
          artist: cleanText(creator, 80) || 'Open Archive Artist',
          year: d.year ? String(d.year).slice(0, 4) : '',
          downloads: Number(d.downloads) || 0,
          genre: cleanText(subj, 30) || (category !== 'all' ? category.toUpperCase() : 'Lossless FLAC'),
          cover: `https://archive.org/services/img/${encodeURIComponent(id)}`,
        };
      });
    const payload = {
      query: rawQ,
      category,
      sort: sortKey,
      page,
      numFound,
      hasMore: page * rows < Math.min(numFound, rows * 20) && albums.length >= 12,
      albums,
    };
    if (flacSearchCache.size >= 80) {
      const oldest = flacSearchCache.keys().next().value;
      if (oldest) flacSearchCache.delete(oldest);
    }
    flacSearchCache.set(cacheKey, { at: Date.now(), data: payload });
    res.setHeader('Cache-Control', 'public, max-age=1800');
    return res.json(payload);
  } catch {
    return res.status(502).json({ error: 'Internet Archive FLAC search unavailable right now.', albums: [], numFound: 0, hasMore: false });
  }
});

app.get('/api/flac-tracks', async (req, res) => {
  const rawId = cleanText(req.query.id, 120);
  if (!ARCHIVE_ID_REGEX.test(rawId)) {
    return res.status(400).json({ error: 'Invalid archive identifier.' });
  }
  const hit = flacTracksCache.get(rawId);
  if (hit && Date.now() - hit.at < FLAC_CACHE_TTL_MS) {
    return res.json(hit.data);
  }
  try {
    const meta = await fetchJsonWithTimeout(`https://archive.org/metadata/${encodeURIComponent(rawId)}/files`, 7000);
    const files = Array.isArray(meta?.result) ? meta.result : [];
    const artistHint = cleanText(req.query.artist, 80) || 'Archive Artist';
    const albumHint = cleanText(req.query.album, 100) || rawId;
    const cover = `https://archive.org/services/img/${encodeURIComponent(rawId)}`;
    const tracks = files
      .filter((f) => f && typeof f.name === 'string' && /\.flac$/i.test(f.name) && !/^__/.test(f.name))
      .slice(0, 60)
      .map((f, idx) => {
        const cleanName = f.name.replace(/\.flac$/i, '').replace(/[_]+/g, ' ').replace(/^\d+[\s.-]+/, '').trim();
        const durSec = Number(f.length) || 0;
        const sizeBytes = Number(f.size) || 0;
        const sizeMb = sizeBytes ? Math.round((sizeBytes / (1024 * 1024)) * 10) / 10 : 0;
        const bitrateKbps = (sizeBytes > 0 && durSec > 1) ? Math.round((sizeBytes * 8) / (durSec * 1000)) : 0;
        const rawFmt = cleanText(f.format, 28) || 'FLAC';
        const is24Bit = /24\s*bit/i.test(rawFmt) || bitrateKbps > 1450;
        const encPath = f.name.split('/').map(encodeURIComponent).join('/');
        const streamUrl = `https://archive.org/download/${encodeURIComponent(rawId)}/${encPath}`;
        return {
          id: `flac-${rawId}-${idx}`,
          trackKey: `flac-${rawId}-${idx}`,
          source: 'stream',
          provider: 'Archive FLAC',
          title: cleanText(f.title || cleanName, 140) || `Track ${idx + 1}`,
          artist: cleanText(f.artist || f.creator || artistHint, 80) || artistHint,
          album: albumHint,
          genre: 'FLAC Lossless',
          formatLabel: is24Bit ? '24-bit FLAC' : '16-bit FLAC',
          is24Bit,
          sizeMb,
          bitrateKbps,
          cover,
          streamUrl,
          duration: Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec) : 0,
          isFlac: true,
          isDownloadable: false,
          isLive: false,
          bpm: 112,
        };
      });
    const payload = { archiveId: rawId, tracks };
    if (flacTracksCache.size >= 60) {
      const oldest = flacTracksCache.keys().next().value;
      if (oldest) flacTracksCache.delete(oldest);
    }
    flacTracksCache.set(rawId, { at: Date.now(), data: payload });
    res.setHeader('Cache-Control', 'public, max-age=1800');
    return res.json(payload);
  } catch {
    return res.status(502).json({ error: 'Could not load FLAC tracks from Internet Archive.', tracks: [] });
  }
});

// ---- Curated Lossless FLAC Genre Playlists (Indian Hip-Hop + All Genres) ----
const FLAC_PLAYLIST_DEFS = [
  {
    id: 'flac-indian-hiphop',
    title: 'Indian Hip-Hop & Desi FLAC',
    subtitle: 'Independent Desi rap, sitar beats & South Asian underground lossless tracks.',
    mood: 'Desi Rap',
    query: 'mediatype:audio AND format:"Flac" AND (indian OR hindi OR desi OR bollywood OR punjabi) AND (hip-hop OR rap OR beat OR remix OR instrumental OR live)',
    gradient: 'linear-gradient(135deg, #f97316 0%, #dc2626 52%, #7c3aed 100%)',
  },
  {
    id: 'flac-hiphop',
    title: 'Hip-Hop & Beats FLAC',
    subtitle: 'Boom-bap, underground rap & crisp lossless drum breaks.',
    mood: 'Hip-Hop',
    query: 'mediatype:audio AND format:"Flac" AND subject:("hip-hop" OR rap OR beats) AND NOT collection:georgeblood AND NOT collection:78rpm',
    gradient: 'linear-gradient(135deg, #0f172a 0%, #6d28d9 55%, #ec4899 100%)',
  },
  {
    id: 'flac-electronic',
    title: 'Electronic & Synth FLAC',
    subtitle: 'Analog synths, house grooves & netlabel lossless albums.',
    mood: 'Electronic',
    query: 'mediatype:audio AND format:"Flac" AND subject:(electronic OR synth OR techno OR house) AND NOT collection:georgeblood AND NOT collection:78rpm',
    gradient: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 52%, #7c3aed 100%)',
  },
  {
    id: 'flac-rock',
    title: 'Rock Concerts FLAC',
    subtitle: 'Full live soundboard rock, grunge & alternative shows.',
    mood: 'Rock Live',
    query: 'mediatype:audio AND format:"Flac" AND title:(live OR concert) AND subject:(rock OR grunge OR alternative) AND NOT collection:georgeblood',
    gradient: 'linear-gradient(135deg, #334155 0%, #b91c1c 58%, #f97316 100%)',
  },
  {
    id: 'flac-jazz',
    title: 'Jazz Lounge FLAC',
    subtitle: 'Acoustic bass, warm brass & studio jazz sessions in lossless.',
    mood: 'Jazz',
    query: 'mediatype:audio AND format:"Flac" AND subject:(jazz OR blues OR fusion) AND NOT collection:georgeblood AND NOT collection:78rpm',
    gradient: 'linear-gradient(135deg, #78350f 0%, #b45309 55%, #1e293b 100%)',
  },
  {
    id: 'flac-classical',
    title: 'Classical & Piano FLAC',
    subtitle: 'Dynamic symphonies, solo piano & concert hall acoustics.',
    mood: 'Classical',
    query: 'mediatype:audio AND format:"Flac" AND subject:(classical OR piano OR symphony OR orchestra) AND NOT collection:georgeblood AND NOT collection:78rpm',
    gradient: 'linear-gradient(135deg, #475569 0%, #0f766e 55%, #0284c7 100%)',
  },
  {
    id: 'flac-lofi-ambient',
    title: 'Lo-Fi & Ambient FLAC',
    subtitle: 'Warm textures, tape loops & deep focus lossless soundscapes.',
    mood: 'Ambient',
    query: 'mediatype:audio AND format:"Flac" AND subject:(ambient OR chillout OR drone OR lofi) AND NOT collection:georgeblood AND NOT collection:78rpm',
    gradient: 'linear-gradient(135deg, #312e81 0%, #0d9488 58%, #0284c7 100%)',
  },
  {
    id: 'flac-acoustic',
    title: 'Acoustic & Folk FLAC',
    subtitle: 'Unplugged guitars, indie folk & intimate live sets.',
    mood: 'Acoustic',
    query: 'mediatype:audio AND format:"Flac" AND subject:(folk OR acoustic OR "singer-songwriter") AND NOT collection:georgeblood AND NOT collection:78rpm',
    gradient: 'linear-gradient(135deg, #059669 0%, #65a30d 55%, #0f766e 100%)',
  },
  {
    id: 'flac-desi-world',
    title: 'Indian Classical & World FLAC',
    subtitle: 'Hindustani, Carnatic, sitar, tabla & global folk in true FLAC.',
    mood: 'Indian Roots',
    query: 'mediatype:audio AND format:"Flac" AND (sitar OR tabla OR raga OR hindustani OR carnatic OR indian classical) AND NOT collection:georgeblood',
    gradient: 'linear-gradient(135deg, #d97706 0%, #e11d48 56%, #9333ea 100%)',
  },
];

const flacPlaylistCache = new Map();

app.get('/api/flac-playlists', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.json({
    playlists: FLAC_PLAYLIST_DEFS.map(({ query: _q, ...pub }) => {
      const hit = flacPlaylistCache.get(pub.id);
      return { ...pub, covers: hit?.data?.covers || [] };
    }),
  });
});

app.get('/api/flac-playlist', async (req, res) => {
  const rawId = cleanText(req.query.id, 48).toLowerCase();
  const def = FLAC_PLAYLIST_DEFS.find((p) => p.id === rawId);
  if (!def) return res.status(404).json({ error: 'FLAC playlist not found.', tracks: [] });
  const hit = flacPlaylistCache.get(rawId);
  if (hit && Date.now() - hit.at < FLAC_CACHE_TTL_MS) return res.json(hit.data);

  try {
    const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(def.query)}&fl[]=identifier&fl[]=title&fl[]=creator&sort[]=downloads+desc&rows=10&output=json`;
    const sData = await fetchJsonWithTimeout(searchUrl, 7000);
    const docs = (Array.isArray(sData?.response?.docs) ? sData.response.docs : [])
      .filter((d) => d && ARCHIVE_ID_REGEX.test(String(d.identifier || '')))
      .filter((d) => !/(dream|speech|lecture|jonestown|fbi|podcast|audiobook)/i.test(String(d.title || '')))
      .slice(0, 5);

    const fileResults = await Promise.allSettled(
      docs.map((d) => fetchJsonWithTimeout(`https://archive.org/metadata/${encodeURIComponent(d.identifier)}/files`, 6000))
    );

    const tracks = [];
    const covers = [];
    fileResults.forEach((fr, di) => {
      if (fr.status !== 'fulfilled') return;
      const d = docs[di];
      const id = String(d.identifier);
      const creator = Array.isArray(d.creator) ? d.creator[0] : d.creator;
      const albumTitle = cleanText(d.title, 100) || id;
      const artistHint = cleanText(creator, 80) || 'Archive Artist';
      const cover = `https://archive.org/services/img/${encodeURIComponent(id)}`;
      const files = Array.isArray(fr.value?.result) ? fr.value.result : [];
      const flacs = files
        .filter((f) => f && typeof f.name === 'string' && /\.flac$/i.test(f.name) && !/^__/.test(f.name))
        .slice(0, 5);
      if (flacs.length) covers.push(cover);
      flacs.forEach((f, idx) => {
        if (tracks.length >= 24) return;
        const cleanName = f.name.replace(/\.flac$/i, '').replace(/[_]+/g, ' ').replace(/^\d+[\s.-]+/, '').trim();
        const durSec = Number(f.length) || 0;
        const sizeBytes = Number(f.size) || 0;
        const sizeMb = sizeBytes ? Math.round((sizeBytes / (1024 * 1024)) * 10) / 10 : 0;
        const bitrateKbps = (sizeBytes > 0 && durSec > 1) ? Math.round((sizeBytes * 8) / (durSec * 1000)) : 0;
        const is24Bit = /24\s*bit/i.test(String(f.format || '')) || bitrateKbps > 1450;
        const encPath = f.name.split('/').map(encodeURIComponent).join('/');
        tracks.push({
          id: `flac-${id}-${idx}`,
          trackKey: `flac-${id}-${idx}`,
          source: 'stream',
          provider: 'Archive FLAC',
          title: cleanText(f.title || cleanName, 140) || `Track ${idx + 1}`,
          artist: cleanText(f.artist || f.creator || artistHint, 80) || artistHint,
          album: albumTitle,
          genre: def.mood,
          formatLabel: is24Bit ? '24-bit FLAC' : '16-bit FLAC',
          is24Bit,
          sizeMb,
          bitrateKbps,
          cover,
          streamUrl: `https://archive.org/download/${encodeURIComponent(id)}/${encPath}`,
          duration: Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec) : 0,
          isFlac: true,
          isDownloadable: false,
          isLive: false,
          bpm: 108,
        });
      });
    });

    const { query: _q, ...pubMeta } = def;
    const payload = {
      playlist: { ...pubMeta, covers: covers.slice(0, 2), trackCount: tracks.length },
      covers: covers.slice(0, 2),
      tracks,
    };
    if (flacPlaylistCache.size >= 24) {
      const oldest = flacPlaylistCache.keys().next().value;
      if (oldest) flacPlaylistCache.delete(oldest);
    }
    flacPlaylistCache.set(rawId, { at: Date.now(), data: payload });
    res.setHeader('Cache-Control', 'public, max-age=1800');
    return res.json(payload);
  } catch {
    return res.status(502).json({ error: 'Could not curate FLAC playlist right now.', tracks: [] });
  }
});

// ---- Keyless YouTube "Up Next / RD Mix" Recommendation Engine (zero API key, zero quota) ----
const ytMixCache = new Map();
const YT_MIX_TTL_MS = 20 * 60 * 1000;
const YT_NOISE_RE = /\b(reaction|reacts\b|stand\s*up|comedy|podcast|interview|trailer\b|teaser\b|behind\s*the\s*scenes|making\s*of|quantum\s+physics|historians|celebrities|review\b|roast\b|news\b|ukraine|russia|gta\s*\d|gameplay|tutorial|unboxing|vlog|prank|whatsapp\s+status|ringtone|tiktok\s+compilation|full\s+album|playlist\b|24\s*\/\s*7|live\s+stream|extended\s+\d+\s*min|mashup|dance\s+practice|trap\s+remix|bass\s+boosted|miami\s+remix)\b/i;

function parseYtClockSec(text) {
  const s = String(text || '').trim();
  if (!/^\d+(?::\d{2}){1,2}$/.test(s)) return 0;
  const p = s.split(':').map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}

const MIN_FULL_SONG_SEC = 115;
const SHORT_CLIP_RE = /\b(shorts?|#shorts?|teaser|trailer|promo|snippet|preview|interlude|skit|reels?|tiktok|ringtone|whatsapp\s+status|intro\s+only|outro\s+only)\b/i;

function cleanYtTrackTitleAndArtist(rawTitle, rawOwner) {
  let ownerRaw = String(rawOwner || '').trim();
  // Strip bogus playlist names YouTube Music puts in longBylineText (e.g. "Dunki (Official Playlist) | ...")
  if (/official\s+playlist|valentine\s+special|love\s+songs\s+playlist|top\s+music\s+videos|full\s+songs/i.test(ownerRaw)) {
    ownerRaw = '';
  }
  const ownerClean = cleanText(ownerRaw.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim(), 60) || 'YouTube Music';
  let t = cleanText(String(rawTitle || ''), 140)
    .replace(/\s*\|\s*(?:Official\s*)?(?:Music\s*)?(?:Video|Audio|Lyric\w*|4K|HD|8K|Prod\.?.*|Latest.*|From\s+.*|Film\s+Version.*|T-Series|Zee\s*Music|Sony\s*Music.*)$/gi, '')
    .replace(/\s*\|\s*[^|]{0,48}(?:Ranbir|Alia|Shah\s*Rukh|Salman|Akshay|Varun|Kriti|Kiara|Shahid|Katrina|Deepika|Siddharth|Bhushan\s*Kumar|Amitabh|Taapsee|Vicky\s*Kaushal|Sara\s*Ali).*$/gi, '')
    .replace(/^(?:LYRICAL|FULL\s+VIDEO|FULL\s+SONG|OFFICIAL\s+VIDEO|JAWAN|DUNKI|SIMMBA|YODHA)\s*:\s*/i, '')
    .replace(/\s*[\(\[](?:Official\s*(?:Music\s*)?(?:Video|Audio|Visualizer)|Lyric(?:s|\s*Video)?|Full\s*(?:Video|Song|Audio)|(?:HD\s*)?4K(?:\s*(?:UPGRADE|REMASTER\w*|VIDEO))?|8K|HD|HQ|REMASTERED[^)\]]*|EXPLICIT|VIDEO\s*SONG|AUDIO|Spanish\s*Lyric\s*Video|Video|Song)[\)\]]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let artist = ownerClean;
  const ownerLow = ownerClean.toLowerCase();
  const genericOwner = /^(T-Series|Sony Music India|Zee Music Company|YRF|Saregama Music|Tips Official|Speed Records|Desi Music Factory|White Hill Music|Universal Music|Warner Music|Atlantic Records|VEVO|YouTube Music|Top Music Videos)$/i.test(ownerClean);
  const dashSplit = t.match(/^([^-–—]{2,42}?)\s+[-–—]\s+(.{2,90})$/);
  if (dashSplit) {
    const left = dashSplit[1].trim();
    const right = dashSplit[2].trim();
    const leftLow = left.toLowerCase();
    const rightLow = right.toLowerCase();
    const ownerMatchesLeft = !genericOwner && ownerLow.length > 2 && (leftLow === ownerLow || leftLow.includes(ownerLow) || ownerLow.includes(leftLow));
    const ownerMatchesRight = !genericOwner && ownerLow.length > 2 && (rightLow === ownerLow || rightLow.includes(ownerLow) || ownerLow.includes(rightLow));
    if (ownerMatchesRight && !ownerMatchesLeft) {
      // e.g. "Numb - Linkin Park" on channel "Linkin Park"
      artist = right;
      t = left;
    } else if (ownerMatchesLeft && !ownerMatchesRight) {
      // e.g. "Linkin Park - Numb" on channel "Linkin Park"
      artist = left;
      t = right;
    } else if (genericOwner && right.length >= 2) {
      t = left;
    } else if (left.length <= 36 && right.length >= 2 && !/feat\.?|ft\.?|lyrical|official/i.test(left)) {
      artist = left;
      t = right;
    }
  }
  return { title: cleanText(t || rawTitle, 110), artist: cleanText(artist, 72) };
}

function mapYtSearchToMixTrack(v, genre = 'Music', reason = 'YouTube Music Radio', recScore = 88) {
  const vid = v?.youtubeId || '';
  if (!YT_ID_REGEX.test(vid)) return null;
  const rawTitle = String(v.title || '');
  const rawArtist = String(v.artist || '');
  const dur = Number(v.duration) || 0;
  if (dur > 0 && (dur < MIN_FULL_SONG_SEC || dur > 480)) return null;
  if (
    YT_NOISE_RE.test(rawTitle) ||
    YT_NOISE_RE.test(rawArtist) ||
    JUNK_TRACK_RE.test(rawTitle) ||
    JUNK_TRACK_RE.test(rawArtist) ||
    /chipm?unk|alvin\s+and\s+the|kids\s*bop|off?icialchip/i.test(`${rawTitle} ${rawArtist}`) ||
    LONG_MIX_RE.test(rawTitle) ||
    LIVE_STREAM_RE.test(rawTitle) ||
    SHORT_CLIP_RE.test(rawTitle)
  ) return null;
  const parsed = cleanYtTrackTitleAndArtist(rawTitle, rawArtist);
  return {
    id: `yt-${vid}`,
    trackKey: `yt-${vid}`,
    source: 'youtube',
    youtubeId: vid,
    title: parsed.title,
    artist: parsed.artist,
    album: 'YouTube Music Radio',
    genre: genre || 'Music',
    cover: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    ytThumb: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    duration: dur,
    isLive: false,
    isAudioTrack: true,
    isOriginalOfficial: /topic$|vevo$|t-series|sony music|zee music|saregama|yrf/i.test(rawArtist) || /official/i.test(rawTitle),
    isTopic: /-\s*topic$/i.test(rawArtist),
    reason,
    recScore,
  };
}

// Exact ytmusicapi.get_watch_playlist(videoId, radio=True) protocol in pure Node.js
async function fetchYouTubeMusicRdAmvm(videoId, genre = 'Music') {
  if (!YT_ID_REGEX.test(videoId)) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7500);
  try {
    const r = await fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-IN,en;q=0.9',
        Origin: 'https://music.youtube.com',
        Referer: `https://music.youtube.com/watch?v=${videoId}`,
        Cookie: 'SOCS=CAI;',
      },
      body: JSON.stringify({
        videoId,
        playlistId: `RDAMVM${videoId}`,
        isAudioOnly: true,
        enablePersistentPlaylistPanel: true,
        tunerSettingValue: 'AUTOMIX_SETTING_NORMAL',
        context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250601.01.00', hl: 'en', gl: 'IN' } },
      }),
    });
    if (!r.ok) return [];
    const d = await r.json();
    const pl = d?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
    const out = [];
    const seen = new Set([videoId]);
    for (let i = 0; i < pl.length; i++) {
      const v = pl[i]?.playlistPanelVideoRenderer;
      if (!v || !YT_ID_REGEX.test(v.videoId || '') || seen.has(v.videoId)) continue;
      seen.add(v.videoId);
      const rawTitle = (v.title?.runs || []).map((t) => t.text).join('') || v.title?.simpleText || '';
      const rawOwner = v.shortBylineText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'YouTube Music';
      const dur = parseYtClockSec(v.lengthText?.runs?.[0]?.text || v.lengthText?.simpleText || '');
      const mapped = mapYtSearchToMixTrack(
        { youtubeId: v.videoId, title: rawTitle, artist: rawOwner, duration: dur },
        genre,
        'YT Music Radio',
        Math.max(78, 99 - Math.floor(i * 0.6))
      );
      if (mapped) out.push(mapped);
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYouTubeRdMix(videoId, playlistIdOverride = '', genre = 'Music') {
  if (!YT_ID_REGEX.test(videoId) && !/^RD[A-Za-z0-9_-]{6,}$/.test(playlistIdOverride)) return { tracks: [], altRdId: '' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7500);
  try {
    const body = {
      context: { client: { clientName: 'WEB', clientVersion: '2.20250601.00.00', hl: 'en', gl: 'IN' } },
      playlistId: playlistIdOverride || `RD${videoId}`,
    };
    if (YT_ID_REGEX.test(videoId)) body.videoId = videoId;
    const r = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-IN,en;q=0.9',
        Origin: 'https://www.youtube.com',
        Referer: videoId ? `https://www.youtube.com/watch?v=${videoId}` : 'https://www.youtube.com/',
        Cookie: 'SOCS=CAI;',
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) return { tracks: [], altRdId: '' };
    const d = await r.json();
    const pl = d?.contents?.twoColumnWatchNextResults?.playlist?.playlist?.contents || [];
    const sec = d?.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results || [];
    const rdHit = sec.find((x) => /^RD[A-Za-z0-9_-]{6,}$/.test(x?.lockupViewModel?.contentId || ''));
    const altRdId = rdHit?.lockupViewModel?.contentId || '';
    const out = [];
    const seen = new Set(videoId ? [videoId] : []);
    for (let i = 0; i < pl.length; i++) {
      const v = pl[i]?.playlistPanelVideoRenderer;
      if (!v || !YT_ID_REGEX.test(v.videoId || '') || seen.has(v.videoId)) continue;
      seen.add(v.videoId);
      const rawTitle = v.title?.simpleText || (v.title?.runs || []).map((t) => t.text).join('');
      const rawOwner = v.shortBylineText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'YouTube Music';
      const dur = parseYtClockSec(v.lengthText?.simpleText || v.lengthText?.runs?.[0]?.text || '');
      const mapped = mapYtSearchToMixTrack(
        { youtubeId: v.videoId, title: rawTitle, artist: rawOwner, duration: dur },
        genre,
        'YouTube Mix',
        Math.max(76, 98 - Math.floor(i * 0.8))
      );
      if (mapped) out.push(mapped);
    }
    return { tracks: out, altRdId };
  } catch {
    return { tracks: [], altRdId: '' };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBestYtRadioForId(videoId, genre = 'Music') {
  const [ytmRes, webRes] = await Promise.allSettled([
    fetchYouTubeMusicRdAmvm(videoId, genre),
    fetchYouTubeRdMix(videoId, '', genre),
  ]);
  const ytm = ytmRes.status === 'fulfilled' ? ytmRes.value : [];
  const web = webRes.status === 'fulfilled' ? webRes.value.tracks : [];
  const altRdId = webRes.status === 'fulfilled' ? webRes.value.altRdId : '';
  // Prefer richer clean queue (exact ytmusicapi RDAMVM when clean >= 12, else WEB RD Mix, else merge!)
  let chosen = ytm.length >= 12 ? ytm : (web.length >= ytm.length ? web : ytm);
  if (chosen.length < 18 && (ytm.length > 0 || web.length > 0)) {
    const seen = new Set(chosen.map((t) => t.trackKey));
    const secondary = chosen === ytm ? web : ytm;
    secondary.forEach((t) => { if (!seen.has(t.trackKey)) { seen.add(t.trackKey); chosen.push(t); } });
  }
  return { tracks: chosen, altRdId };
}

async function fetchYouTubeMixForSeed({ youtubeId = '', title = '', artist = '', genre = 'Music', excludeKey = '', max = 32 } = {}) {
  const cleanId = YT_ID_REGEX.test(youtubeId) ? youtubeId : '';
  const cacheKey = `rdmix2|${cleanId}|${String(artist || '').toLowerCase()}|${normalizeBaseTitle(title).slice(0, 28)}`;
  const hit = ytMixCache.get(cacheKey);
  if (hit && Date.now() - hit.at < YT_MIX_TTL_MS) {
    return { tracks: hit.tracks.filter((t) => t.trackKey !== excludeKey).slice(0, max), seedYtId: hit.seedYtId };
  }

  let seedYtId = cleanId;
  let tracks = [];
  const tried = new Set();

  if (cleanId) {
    tried.add(cleanId);
    const direct = await fetchBestYtRadioForId(cleanId, genre);
    tracks = direct.tracks;
    if (tracks.length < 8 && direct.altRdId) {
      const fromAltRd = await fetchYouTubeRdMix('', direct.altRdId, genre);
      if (fromAltRd.tracks.length > tracks.length) tracks = fromAltRd.tracks;
    }
  }

  // If no youtubeId OR direct Topic/VEVO RD returned < 6 clean tracks, find a playable single-song ID via keyless Innertube search
  if (tracks.length < 6 && (artist || title)) {
    const q = `${artist} ${title}`.trim() || artist;
    const hits = await innertubeSearch(q, 6, { allowLong: false }).catch(() => []);
    for (const h of hits.slice(0, 3)) {
      if (!YT_ID_REGEX.test(h.youtubeId) || tried.has(h.youtubeId)) continue;
      tried.add(h.youtubeId);
      const res = await fetchYouTubeRdMix(h.youtubeId, '', genre);
      if (res.tracks.length >= 6) {
        tracks = res.tracks;
        seedYtId = h.youtubeId;
        break;
      }
      if (res.tracks.length > tracks.length) {
        tracks = res.tracks;
        seedYtId = h.youtubeId;
      }
    }
  }

  // Artist-only RD Mix backup (guarantees real YouTube recommendations even for obscure tracks!)
  if (tracks.length < 6 && artist) {
    const artHits = await innertubeSearch(artist, 10, { allowLong: false }).catch(() => []);
    for (const h of artHits.slice(0, 3)) {
      if (!YT_ID_REGEX.test(h.youtubeId) || tried.has(h.youtubeId)) continue;
      tried.add(h.youtubeId);
      const res = await fetchYouTubeRdMix(h.youtubeId, '', genre);
      if (res.tracks.length > tracks.length) {
        tracks = res.tracks;
        seedYtId = h.youtubeId;
      }
      if (tracks.length >= 10) break;
    }
    if (tracks.length < 10) {
      const seen = new Set(tracks.map((t) => t.trackKey));
      artHits.forEach((h, i) => {
        const m = mapYtSearchToMixTrack(h, genre, 'YouTube Pick', Math.max(75, 92 - i));
        if (m && !seen.has(m.trackKey)) {
          seen.add(m.trackKey);
          tracks.push(m);
        }
      });
    }
  }

  if (tracks.length) {
    if (ytMixCache.size >= 64) {
      const oldest = ytMixCache.keys().next().value;
      if (oldest) ytMixCache.delete(oldest);
    }
    ytMixCache.set(cacheKey, { at: Date.now(), tracks, seedYtId });
  }
  return { tracks: tracks.filter((t) => t.trackKey !== excludeKey).slice(0, max), seedYtId };
}

app.get('/api/related', async (req, res) => {
  const title = cleanText(req.query.title, 120);
  const artistRaw = cleanText(req.query.artist, 120);
  const youtubeId = cleanText(req.query.youtubeId, 24);
  const genreRaw = cleanText(req.query.genre, 40);
  const excludeKey = cleanText(req.query.exclude, 60);

  const artistList = extractArtistList(artistRaw);
  const primaryArtist = artistList[0] || '';
  const genericArtist = /^(opal studio session|youtube stream|youtube music|on your device|artist|independent artist|hindi lofi jukebox|bollywood lo-fi|various artists)$/i.test(primaryArtist);
  const effectiveGenre = /^(all|youtube|audio|music video|local file|live radio|music|single|open stream|)$/i.test(genreRaw)
    ? 'Music'
    : genreRaw;
  const artistQuery = genericArtist ? '' : (primaryArtist || title);

  if (!artistQuery && !YT_ID_REGEX.test(youtubeId)) {
    return res.json({ source: 'youtube-mix', tracks: [], albums: [], peers: [] });
  }

  const baseTitle = normalizeBaseTitle(title);
  const cacheKey = `ytrel|${youtubeId}|${artistQuery.toLowerCase()}|${baseTitle.slice(0, 28)}`;
  const hit = relatedCache.get(cacheKey);
  if (hit && Date.now() - hit.at < RELATED_TTL_MS) {
    return res.json({ ...hit.data, tracks: hit.data.tracks.filter((t) => t.trackKey !== excludeKey) });
  }

  // PRIMARY: ytmusicapi watch-playlist radio (when Python ytmusicapi bridge is active) -> fallback to Innertube RD Mix
  const albumUrl = artistQuery
    ? `https://itunes.apple.com/search?term=${encodeURIComponent(artistQuery)}&media=music&entity=album&limit=10`
    : '';
  let ytmRadioTracks = [];
  let relSource = 'youtube-mix';
  const ytm = YT_ID_REGEX.test(youtubeId) ? await probeYtmBridge() : { available: false };
  const [mixRes, albRes] = await Promise.allSettled([
    (async () => {
      if (ytm.available && YT_ID_REGEX.test(youtubeId)) {
        const yRes = await runYtmBridge(['radio', youtubeId, '36'], 8500);
        if (yRes?.ok && Array.isArray(yRes.tracks) && yRes.tracks.length >= 6) {
          ytmRadioTracks = yRes.tracks;
          relSource = 'ytmusicapi-radio';
          return { tracks: yRes.tracks, seedYtId: youtubeId };
        }
      }
      return fetchYouTubeMixForSeed({
        youtubeId,
        title,
        artist: artistQuery,
        genre: effectiveGenre,
        excludeKey,
        max: 40,
      });
    })(),
    albumUrl ? fetchJsonWithTimeout(albumUrl, 4500) : Promise.resolve({ results: [] }),
  ]);

  let tracks = mixRes.status === 'fulfilled' ? mixRes.value.tracks : [];
  if (ytmRadioTracks.length >= 6) tracks = ytmRadioTracks;
  const albums = albRes.status === 'fulfilled'
    ? (Array.isArray(albRes.value?.results) ? albRes.value.results : []).map(mapItunesAlbum).filter(Boolean)
    : [];

  // Deduplicate by normalized base title while strictly keeping YouTube's Mix ordering!
  const seenKeys = new Set(excludeKey ? [excludeKey] : []);
  const seenTitles = new Set(baseTitle ? [baseTitle] : []);
  const cleanTracks = [];
  for (const t of tracks) {
    if (!t || !t.trackKey || seenKeys.has(t.trackKey)) continue;
    const bt = normalizeBaseTitle(t.title);
    if (bt && bt.length > 2 && seenTitles.has(bt)) continue;
    seenKeys.add(t.trackKey);
    if (bt && bt.length > 2) seenTitles.add(bt);
    cleanTracks.push(t);
  }

  // If sparse, top up purely with keyless YouTube search (NOT iTunes/Deezer)
  if (cleanTracks.length < 10 && artistQuery) {
    const extra = await innertubeSearch(`${artistQuery} official song`, 18, { allowLong: false }).catch(() => []);
    extra.forEach((v, i) => {
      const m = mapYtSearchToMixTrack(v, effectiveGenre, 'YouTube Pick', Math.max(74, 88 - i));
      if (!m || seenKeys.has(m.trackKey)) return;
      const bt = normalizeBaseTitle(m.title);
      if (bt && bt.length > 2 && seenTitles.has(bt)) return;
      seenKeys.add(m.trackKey);
      if (bt && bt.length > 2) seenTitles.add(bt);
      cleanTracks.push(m);
    });
  }

  const peerNames = [];
  const primaryLow = primaryArtist.toLowerCase();
  cleanTracks.forEach((t) => {
    const a = extractArtistList(t.artist)[0];
    if (a && a.toLowerCase() !== primaryLow && !peerNames.includes(a) && peerNames.length < 4) {
      peerNames.push(a);
    }
  });

  const payload = {
    source: relSource,
    queryArtist: artistQuery || 'YouTube Mix',
    queryGenre: effectiveGenre,
    peers: peerNames,
    tracks: cleanTracks.slice(0, 32),
    albums: albums.slice(0, 10),
  };

  if (relatedCache.size >= 48) {
    const oldest = relatedCache.keys().next().value;
    if (oldest) relatedCache.delete(oldest);
  }
  relatedCache.set(cacheKey, { at: Date.now(), data: payload });
  return res.json(payload);
});

// Song downloads are disabled; Opal is streaming-only for catalog tracks.
app.get('/api/audius-download', (req, res) => res.status(410).json({ error: 'Downloads are disabled. Stream this track in Opal instead.' }));

// Artwork downloads are disabled; artwork is display-only in Opal.
app.get('/api/artwork-download', (req, res) => res.status(410).json({ error: 'Artwork downloads are disabled.' }));

// Allow-listed artwork proxy for in-app display and colour extraction only.
app.get('/api/artwork-proxy', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid artwork URL.' });
  }
  const host = parsed.hostname.toLowerCase();
  const allowedHost = parsed.protocol === 'https:' && (
    host === 'i.ytimg.com' ||
    host === 'cdn-images.dzcdn.net' ||
    host === 'i.scdn.co' ||
    host.endsWith('.mzstatic.com') ||
    host.endsWith('.audius.co')
  );
  if (!allowedHost) {
    return res.status(403).json({ error: 'Artwork host is not allowed.' });
  }
  const safeName = cleanText(req.query.name || 'opal-artwork', 70).replace(/[^a-zA-Z0-9-_ ]+/g, '').trim() || 'opal-artwork';
  try {
    const upstream = await fetch(parsed.toString(), {
      headers: { 'User-Agent': 'OpalMusic/1.0 (+https://opal-music.cloud.run)' },
    });
    if (!upstream.ok) return res.status(502).json({ error: 'Artwork unavailable.' });
    const buf = Buffer.from(await upstream.arrayBuffer());
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    const ext = ct.includes('png') ? 'png' : (ct.includes('webp') ? 'webp' : 'jpg');
    const isInline = true;
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Disposition', isInline ? `inline; filename="${safeName}.${ext}"` : `attachment; filename="${safeName}.${ext}"`);
    res.send(buf);
  } catch {
    res.status(502).json({ error: 'Could not download artwork.' });
  }
});

// Safe metadata lookup via YouTube's official public oEmbed endpoint.
app.get('/api/yt-oembed', async (req, res) => {
  const rawId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
  if (!YT_ID_REGEX.test(rawId)) {
    return res.status(400).json({ error: 'Invalid YouTube video ID.' });
  }

  const targetUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
    `https://www.youtube.com/watch?v=${rawId}`
  )}&format=json`;

  try {
    const data = await fetchJsonWithTimeout(targetUrl, 5000);
    return res.json({
      id: rawId,
      title: cleanText(data.title, 140) || 'YouTube Track',
      artist: cleanText(data.author_name, 80) || 'YouTube Creator',
      thumbnail: `https://i.ytimg.com/vi/${rawId}/hqdefault.jpg`,
    });
  } catch {
    return res.json({
      id: rawId,
      title: `YouTube Track (${rawId})`,
      artist: 'YouTube Stream',
      thumbnail: `https://i.ytimg.com/vi/${rawId}/hqdefault.jpg`,
      fallback: true,
    });
  }
});

// Official YouTube Data API v3 music search proxy.
// YouTube search cache: Innertube first, official API only as backup, to save quota.
const ytSearchCache = new Map();
const YT_SEARCH_TTL_MS = 6 * 60 * 60 * 1000;
const YT_SEARCH_CACHE_MAX = 500;
let ytQuotaUntil = 0;
function parseYtDurationSec(v) {
  const raw = String(v?.lengthText?.simpleText || '').trim();
  if (!raw || /live/i.test(raw)) return 0;
  const parts = raw.split(':').map((n) => parseInt(n, 10));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}
const YT_OFFICIAL_LABEL_RE = /\b(t-series|sony\s*music|universal\s*music|zee\s*music|yrf|yash\s*raj|warner\s*music|atlantic\s*records?|hybe\s*labels?|saregama|tips\s*official|speed\s*records?|desi\s*melodies|panorama\s*music|def\s*jam|interscope|republic\s*records?|columbia\s*records?|rca\s*records?|capitol\s*records?|emi\s*records?|polydor|geffen|jyp|smtown|yg\s*entertainment|spinnin|monstercat|ultra\s*music)\b/i;
function scoreYtServerItem(title, artist, duration, isLive) {
  let sc = 0;
  const t = String(title || '');
  const a = String(artist || '');
  if (/\s*-\s*topic$/i.test(a)) sc += 14;
  if (/vevo$/i.test(a)) sc += 10;
  if (/\bofficial\s*audio\b|\baudio\s*only\b/i.test(t)) sc += 9;
  if (YT_OFFICIAL_LABEL_RE.test(a)) sc += 8;
  if (/\bofficial\s*(hd\s*|4k\s*)?(music\s*)?video\b/i.test(t)) sc += 4;
  if (duration >= 90 && duration <= 420) sc += 5;
  if (/\b(lyric(s|al)?(\s+video)?|slowed|reverb|8d|nightcore|sped\s*up|karaoke|cover\s+by|status|ringtone)\b/i.test(t)) sc -= 10;
  if (LONG_MIX_RE.test(t) || (!isLive && duration > 660)) sc -= 20;
  if (!isLive && duration > 0 && duration < 55) sc -= 18;
  return sc;
}
function ytSearchCacheKey(q, mode, pageToken, max, allowLong) { return [q.toLowerCase().replace(/\s+/g, ' ').trim(), mode || 'audio', pageToken || '', max, allowLong ? 'long' : 'songs', 'v4'].join('|'); }
function ytSearchCacheGet(key) { const hit = ytSearchCache.get(key); if (!hit) return null; if (Date.now() - hit.at > YT_SEARCH_TTL_MS) { ytSearchCache.delete(key); return null; } ytSearchCache.delete(key); ytSearchCache.set(key, hit); return hit.payload; }
function ytSearchCacheSet(key, payload) { ytSearchCache.set(key, { at: Date.now(), payload }); while (ytSearchCache.size > YT_SEARCH_CACHE_MAX) ytSearchCache.delete(ytSearchCache.keys().next().value); }
function collectVideoRenderers(node, out) { if (!node || typeof node !== 'object' || out.length >= 80) return; if (node.videoRenderer) out.push(node.videoRenderer); for (const v of Object.values(node)) collectVideoRenderers(v, out); }
async function fetchInnertubeBatch(q, params) {
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 5500);
  try {
    const body = { context: { client: { clientName: 'WEB', clientVersion: '2.20250601.00.00', hl: 'en', gl: 'IN' } }, query: q };
    if (params) body.params = params;
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept-Language': 'en-IN,en;q=0.9', Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/results', Cookie: 'SOCS=CAI;' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error('innertube ' + res.status);
    const data = await res.json(); const found = []; collectVideoRenderers(data, found);
    return found;
  } finally { clearTimeout(timer); }
}
async function fetchYtHtmlSearchFallback(q) {
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 5500);
  try {
    const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Accept-Language': 'en-IN,en;q=0.9', Cookie: 'SOCS=CAI;' },
    });
    if (!res.ok) return [];
    const html = await res.text();
    const m = html.match(/var ytInitialData = (\{.+?\});<\/script>/);
    if (!m) return [];
    const found = []; collectVideoRenderers(JSON.parse(m[1]), found);
    return found;
  } catch { return []; } finally { clearTimeout(timer); }
}
async function innertubeSearch(q, max, { allowLong = false } = {}) {
  const cleanQ = q.replace(/\bofficial\s+audio\b/gi, '').replace(/\s+/g, ' ').trim() || q;
  // Single clean request first (50% less load on YouTube & avoids Cloud Run burst throttling)
  let found = await fetchInnertubeBatch(cleanQ, 'EgIYAQ%3D%3D').catch(() => []);
  if (!found.length) {
    found = await fetchInnertubeBatch(cleanQ, '').catch(() => []);
  }
  if (!found.length) {
    found = await fetchYtHtmlSearchFallback(cleanQ);
  }
  const seen = new Set(); const rawList = [];
  for (const v of found) {
    const videoId = v.videoId || ''; if (!YT_ID_REGEX.test(videoId) || seen.has(videoId)) continue; seen.add(videoId);
    const title = cleanText((v.title?.runs || []).map((r) => r.text).join('') || v.title?.simpleText || 'YouTube Track', 140);
    const artist = cleanText((v.ownerText?.runs || []).map((r) => r.text).join('') || 'YouTube Music', 80);
    const thumbs = v.thumbnail?.thumbnails || []; const thumbnail = thumbs.length ? thumbs[thumbs.length - 1].url : 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg';
    const badgeLive = Boolean(v.badges?.some((b) => /live/i.test(b.metadataBadgeRenderer?.label || '')));
    const duration = parseYtDurationSec(v);
    const isLive = badgeLive || LIVE_STREAM_RE.test(title) || duration === 0;
    const isLongMix = duration > 480 || LONG_MIX_RE.test(title);
    const isTooShort = (duration > 0 && duration < MIN_FULL_SONG_SEC) || SHORT_CLIP_RE.test(title);
    const isNonMusic = /\b(reaction|reacts\b|trailer\b|teaser\b|making\s*of|behind\s*the\s*scenes|\bbts\b|interview|podcast|review\b|whatsapp\s+status|ringtone|upcoming\s+songs|stage\s+performance|awards?\s+stage|live\s+performance|concert\s+clip)\b/i.test(title);
    if (isLive || isLongMix || isTooShort) continue;
    rawList.push({ youtubeId: videoId, title, artist, thumbnail, duration, isLive: false, isLongMix: false, isNonMusic, _sc: scoreYtServerItem(title, artist, duration, false) });
  }
  const clean = rawList.filter((r) => !r.isNonMusic);
  const chosen = (clean.length > 0 ? clean : rawList).sort((a, b) => b._sc - a._sc);
  return chosen.slice(0, max).map(({ _sc, isNonMusic, ...item }) => item);
}
app.get('/api/yt-search', async (req, res) => {
  const q = cleanText(req.query.q, 120);
  if (!q) {
    return res.status(400).json({ error: 'Enter a song, artist, or genre to search.', results: [] });
  }

  const headerKey = typeof req.headers['x-youtube-api-key'] === 'string'
    ? req.headers['x-youtube-api-key'].trim().slice(0, 100)
    : '';
  const maxResults = Math.max(1, Math.min(25, Number(req.query.max) || 20));
  const mode = cleanText(req.query.mode, 20) || 'audio';
  const allowLong = false;
  const pageToken = cleanText(req.query.pageToken, 200);
  const cacheKey = ytSearchCacheKey(q, mode, pageToken, maxResults, allowLong); const cachedPayload = ytSearchCacheGet(cacheKey); if (cachedPayload) return res.json({ ...cachedPayload, cached: true });
  if (!pageToken) {
    try {
      const inner = await innertubeSearch(q, maxResults, { allowLong });
      if (inner.length >= 4) {
        const payload = { configured: true, query: q, results: inner, source: 'innertube' };
        ytSearchCacheSet(cacheKey, payload);
        return res.json({ ...payload, cached: false });
      }
      const ytm = await probeYtmBridge();
      if (ytm.available) {
        const yRes = await runYtmBridge(['search', q, String(maxResults)], 7500);
        if (yRes?.ok && Array.isArray(yRes.results) && yRes.results.length) {
          const seen = new Set(inner.map((x) => x.youtubeId));
          const merged = [...inner];
          for (const it of yRes.results) {
            if (it?.youtubeId && !seen.has(it.youtubeId)) {
              seen.add(it.youtubeId);
              merged.push(it);
            }
          }
          if (merged.length) {
            const payload = { configured: true, query: q, results: merged.slice(0, maxResults), source: inner.length ? 'innertube+ytmusicapi' : 'ytmusicapi' };
            ytSearchCacheSet(cacheKey, payload);
            return res.json({ ...payload, cached: false });
          }
        }
      }
      if (inner.length) {
        const payload = { configured: true, query: q, results: inner, source: 'innertube' };
        ytSearchCacheSet(cacheKey, payload);
        return res.json({ ...payload, cached: false });
      }
    } catch (e) {
      console.warn('Innertube search failed, falling back to official API:', e.message);
    }
  }
  if (Date.now() < ytQuotaUntil) return res.status(429).json({ configured: true, query: q, results: [], quotaExceeded: true, error: 'YouTube search quota reached. Cached and other sources still work; try again later.' });
  const apiKey = headerKey || process.env.YOUTUBE_API_KEY || ''; if (!apiKey) return res.json({ configured: false, query: q, results: [] });
  const apiUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  apiUrl.searchParams.set('part', 'snippet');
  apiUrl.searchParams.set('type', 'video');
  apiUrl.searchParams.set('videoCategoryId', '10');
  apiUrl.searchParams.set('videoEmbeddable', 'true');
  if (!allowLong) apiUrl.searchParams.set('videoDuration', 'medium');
  apiUrl.searchParams.set('safeSearch', 'none');
  apiUrl.searchParams.set('maxResults', String(Math.min(25, maxResults)));
  apiUrl.searchParams.set('q', q);
  apiUrl.searchParams.set('key', apiKey); if (pageToken) apiUrl.searchParams.set('pageToken', pageToken); apiUrl.searchParams.set('fields', 'items(id/videoId,snippet(title,channelTitle,thumbnails/high/url,thumbnails/medium/url,liveBroadcastContent)),nextPageToken');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    const upstream = await fetch(apiUrl.toString(), {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!upstream.ok) {
      const errBody = await upstream.json().catch(() => ({}));
      const msg = errBody?.error?.message || `YouTube search failed (${upstream.status}).`;
      if (/quota/i.test(JSON.stringify(errBody))) ytQuotaUntil = Date.now() + 60 * 60 * 1000;
      return res.status(upstream.status === 400 || upstream.status === 403 ? upstream.status : 502).json({
        configured: true,
        error: cleanText(msg, 180),
        results: [],
      });
    }
    const data = await upstream.json();
    const mappedRaw = (Array.isArray(data.items) ? data.items : [])
      .map((item) => {
        const videoId = item?.id?.videoId || '';
        const sn = item?.snippet || {};
        if (!YT_ID_REGEX.test(videoId)) return null;
        const title = cleanText(sn.title, 140) || 'YouTube Track';
        const artist = cleanText(sn.channelTitle, 80) || 'YouTube Music';
        const isLive = sn.liveBroadcastContent === 'live';
        const isLongMix = !isLive && LONG_MIX_RE.test(title);
        return {
          youtubeId: videoId,
          title,
          artist,
          thumbnail: sn.thumbnails?.high?.url || sn.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          duration: 0,
          isLive,
          isLongMix,
        };
      })
      .filter(Boolean);
    const results = allowLong ? mappedRaw : mappedRaw.filter((r) => !r.isLongMix);

    const payload = { configured: true, query: q, results: results.length ? results : mappedRaw, source: 'official', nextPageToken: data.nextPageToken || '' }; ytSearchCacheSet(cacheKey, payload); return res.json({ ...payload, cached: false });
  } catch {
    return res.status(504).json({
      configured: true,
      error: 'YouTube search timed out. Please try again.',
      results: [],
    });
  } finally {
    clearTimeout(timeout);
  }
});

// ---- Live Top 100 Regional/Global Charts (Apple/iTunes RSS + Audius pad to exact 100) ----
const topChartsCache = new Map();
const latestReleasesCache = new Map();
const TOP_CHARTS_TTL_MS = 30 * 60 * 1000;
const CHART_COUNTRIES = ['in', 'us', 'gb', 'ca', 'au', 'de', 'fr', 'jp', 'br', 'global'];
const CHART_LABELS = {
  in: 'Top 100: India',
  us: 'Top 100: USA',
  gb: 'Top 100: UK',
  ca: 'Top 100: Canada',
  au: 'Top 100: Australia',
  de: 'Top 100: Germany',
  fr: 'Top 100: France',
  jp: 'Top 100: Japan',
  br: 'Top 100: Brazil',
  global: 'Top 100: Global',
};

async function fetchSingleCountryChart(code) {
  const safeCode = ['in', 'us', 'gb', 'ca', 'au', 'de', 'fr', 'jp', 'br'].includes(code) ? code : 'in';
  const rss = await fetchJsonWithTimeout(`https://itunes.apple.com/${safeCode}/rss/topsongs/limit=100/json`, 7000);
  const entries = Array.isArray(rss?.feed?.entry) ? rss.feed.entry : [];
  return entries.map(mapItunesRssEntry).filter(Boolean);
}

async function loadTop100ForCountry(rawCountry) {
  const country = CHART_COUNTRIES.includes(rawCountry) ? rawCountry : 'in';
  const hit = topChartsCache.get(country);
  if (hit && Date.now() - hit.at < TOP_CHARTS_TTL_MS) {
    return hit.data;
  }

  let primaryTracks = [];
  let audiusRes;
  if (country === 'global') {
    const [usR, inR, gbR, jpR, brR, audR] = await Promise.allSettled([
      fetchSingleCountryChart('us'),
      fetchSingleCountryChart('in'),
      fetchSingleCountryChart('gb'),
      fetchSingleCountryChart('jp'),
      fetchSingleCountryChart('br'),
      fetchJsonWithTimeout('https://api.audius.co/v1/tracks/trending?time=week&limit=45', 6500),
    ]);
    const lists = [usR, inR, gbR, jpR, brR].map((r) => (r.status === 'fulfilled' ? r.value : []));
    audiusRes = audR;
    const maxLen = Math.max(...lists.map((l) => l.length));
    for (let i = 0; i < maxLen; i++) {
      lists.forEach((l) => { if (l[i]) primaryTracks.push(l[i]); });
    }
  } else {
    const [cR, audR] = await Promise.allSettled([
      fetchSingleCountryChart(country),
      fetchJsonWithTimeout('https://api.audius.co/v1/tracks/trending?time=week&limit=40', 6500),
    ]);
    primaryTracks = cR.status === 'fulfilled' ? cR.value : [];
    audiusRes = audR;
  }

  const audTracks = audiusRes && audiusRes.status === 'fulfilled'
    ? (Array.isArray(audiusRes.value?.data) ? audiusRes.value.data : []).map(mapAudiusTrack).filter(Boolean)
    : [];

  const seenKeys = new Set();
  const seenTitles = new Set();
  const ranked = [];

  const pushUnique = (t, providerFallback) => {
    if (!t || ranked.length >= 100) return;
    if (seenKeys.has(t.trackKey)) return;
    const bt = normalizeBaseTitle(t.title);
    if (bt && bt.length > 2 && seenTitles.has(bt)) return;
    seenKeys.add(t.trackKey);
    if (bt && bt.length > 2) seenTitles.add(bt);
    ranked.push({
      ...t,
      provider: t.provider || providerFallback,
      rank: ranked.length + 1,
      chartCountry: country,
    });
  };

  primaryTracks.forEach((t) => pushUnique(t, 'Top Chart'));
  audTracks.forEach((t) => pushUnique(t, 'Trending Full'));

  const payload = {
    country,
    label: CHART_LABELS[country] || 'Top 100',
    updatedAt: new Date().toISOString(),
    count: ranked.length,
    tracks: ranked,
  };
  if (ranked.length >= 20) {
    if (topChartsCache.size >= 16) {
      const oldest = topChartsCache.keys().next().value;
      if (oldest) topChartsCache.delete(oldest);
    }
    topChartsCache.set(country, { at: Date.now(), data: payload });
  }
  return payload;
}

app.get('/api/top-charts', async (req, res) => {
  const raw = cleanText(req.query.country, 12).toLowerCase();
  const country = CHART_COUNTRIES.includes(raw) ? raw : 'in';
  try {
    const payload = await loadTop100ForCountry(country);
    res.setHeader('Cache-Control', 'public, max-age=600');
    return res.json(payload);
  } catch {
    return res.status(502).json({ country, label: CHART_LABELS[country] || 'Top 100', count: 0, tracks: [], error: 'Charts temporarily unavailable.' });
  }
});

// ---- Live Latest Releases Albums (India + selected country, newest release dates first!) ----
app.get('/api/latest-releases', async (req, res) => {
  const raw = cleanText(req.query.country, 12).toLowerCase();
  const country = ['in', 'us', 'gb', 'ca', 'au', 'de', 'fr', 'jp', 'br'].includes(raw) ? raw : 'in';
  const hit = latestReleasesCache.get(country);
  if (hit && Date.now() - hit.at < TOP_CHARTS_TTL_MS) {
    return res.json(hit.data);
  }
  try {
    const [amR, itR, usItR] = await Promise.allSettled([
      fetchJsonWithTimeout(`https://rss.applemarketingtools.com/api/v2/${country}/music/most-played/25/albums.json`, 6500),
      fetchJsonWithTimeout(`https://itunes.apple.com/${country}/rss/topalbums/limit=40/json`, 6500),
      country === 'us'
        ? Promise.resolve(null)
        : fetchJsonWithTimeout('https://itunes.apple.com/us/rss/topalbums/limit=25/json', 6500),
    ]);
    const collected = [];
    const seen = new Set();
    const pushAlb = (alb, relIso = '') => {
      if (!alb || !alb.albumId || seen.has(alb.albumId)) return;
      seen.add(alb.albumId);
      const ts = relIso ? (Date.parse(relIso) || 0) : 0;
      collected.push({ ...alb, releaseDate: relIso || alb.year || '', releaseTs: ts, isLatest: true });
    };
    if (amR.status === 'fulfilled' && Array.isArray(amR.value?.feed?.results)) {
      amR.value.feed.results.forEach((x) => {
        const aid = String(x?.id || '').replace(/[^0-9]/g, '');
        if (!aid) return;
        const art = typeof x?.artworkUrl100 === 'string'
          ? upgradeItunesArt(x.artworkUrl100, '/assets/solar-amber.jpg')
          : '/assets/solar-amber.jpg';
        const rel = String(x?.releaseDate || '');
        pushAlb({
          id: `alb-${aid}`,
          albumId: aid,
          source: 'album',
          title: cleanText(x?.name, 140) || 'Album',
          artist: cleanText(x?.artistName, 80) || 'Artist',
          genre: cleanText(x?.genres?.[0]?.name, 32) || 'Latest Release',
          cover: art,
          year: /^\d{4}/.test(rel) ? rel.slice(0, 4) : '',
          trackCount: 0,
        }, rel);
      });
    }
    [itR, usItR].forEach((r) => {
      if (r && r.status === 'fulfilled' && Array.isArray(r.value?.feed?.entry)) {
        r.value.feed.entry.forEach((e) => {
          const alb = mapItunesRssAlbum(e);
          pushAlb(alb, String(e?.['im:releaseDate']?.label || ''));
        });
      }
    });
    // Sort newest release date first so Latest Releases always spotlight fresh drops!
    collected.sort((a, b) => (b.releaseTs || 0) - (a.releaseTs || 0));
    const payload = {
      country,
      updatedAt: new Date().toISOString(),
      albums: collected.slice(0, 36).map(({ releaseTs: _rt, ...rest }) => rest),
    };
    if (latestReleasesCache.size >= 14) {
      const oldest = latestReleasesCache.keys().next().value;
      if (oldest) latestReleasesCache.delete(oldest);
    }
    latestReleasesCache.set(country, { at: Date.now(), data: payload });
    res.setHeader('Cache-Control', 'public, max-age=600');
    return res.json(payload);
  } catch {
    return res.status(502).json({ country, albums: [] });
  }
});

// ---- Apple Music & Spotify-style Editorial Playlists ----
const EDITORIAL_PLAYLISTS = [
  {
    id: 'indian-hiphop',
    title: 'Desi Hip-Hop (DHH)',
    subtitle: 'Seedhe Maut, KR$NA, DIVINE, Raftaar, Hanumankind & raw Indian bars.',
    curator: 'Opal DHH',
    mood: 'Indian Hip-Hop',
    terms: ['Seedhe Maut', 'KR$NA', 'DIVINE', 'Raftaar'],
    audiusQuery: 'indian hip hop desi rap',
    gradient: 'linear-gradient(135deg, #f97316 0%, #dc2626 52%, #18181b 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'desi-bars',
    title: 'South Asian Bars',
    subtitle: 'Lyrical Urdu, Hindi & street rap anthems shaping the subcontinent.',
    curator: 'Opal Underground',
    mood: 'Desi Rap',
    terms: ['Talha Anjum', 'Hanumankind', 'Prabh Deep', 'Ikka'],
    audiusQuery: 'desi rap trap hindi',
    gradient: 'linear-gradient(135deg, #1e1b4b 0%, #be123c 55%, #f59e0b 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'south-india',
    title: 'South India Hits',
    subtitle: 'Mass soundtracks, Tamil, Malayalam & Telugu chart-toppers.',
    curator: 'Opal South',
    mood: 'Tamil · Telugu',
    terms: ['Anirudh Ravichander', 'A.R. Rahman', 'Sid Sriram', 'Yuvan Shankar Raja'],
    audiusQuery: 'tamil telugu indian beat',
    gradient: 'linear-gradient(135deg, #059669 0%, #0ea5e9 52%, #6366f1 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'desi-urban',
    title: 'Desi Pop & Urban',
    subtitle: 'Club hooks, glossy Punjabi & Hindi pop crossovers.',
    curator: 'Opal Urban',
    mood: 'Desi Pop',
    terms: ['King', 'Badshah', 'Guru Randhawa', 'Yo Yo Honey Singh'],
    audiusQuery: 'indian pop club remix',
    gradient: 'linear-gradient(135deg, #d946ef 0%, #f97316 56%, #facc15 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'afrobeats-heat',
    title: 'Afrobeats Heat',
    subtitle: 'Global percussion, sunny grooves & Lagos chart dominance.',
    curator: 'Opal Global',
    mood: 'Afrobeats',
    terms: ['Burna Boy', 'Rema', 'Tems', 'Wizkid'],
    audiusQuery: 'afrobeats amapiano groove',
    gradient: 'linear-gradient(135deg, #16a34a 0%, #eab308 55%, #ea580c 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'latin-fuego',
    title: 'Latin Fuego',
    subtitle: 'Reggaeton bass, urban anthems & global fiesta energy.',
    curator: 'Opal Latino',
    mood: 'Latin',
    terms: ['Bad Bunny', 'Feid', 'Karol G', 'Peso Pluma'],
    audiusQuery: 'reggaeton latin urban',
    gradient: 'linear-gradient(135deg, #e11d48 0%, #f59e0b 52%, #06b6d4 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/ff/f0/c1/fff0c13f-20a9-aa27-db6b-87cc059db07e/195497762934_Cover.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'todays-hits',
    title: "Today's Top Hits",
    subtitle: 'The biggest songs shaping the global moment.',
    curator: 'Opal Editorial',
    mood: 'Global Charts',
    chart: 'global',
    gradient: 'linear-gradient(135deg, #ec4899 0%, #8b5cf6 52%, #0ea5e9 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'hot-hits-india',
    title: 'Hot Hits India',
    subtitle: 'Chart-dominating Hindi, Punjabi & global favorites in India.',
    curator: 'Opal India',
    mood: 'India #1',
    chart: 'in',
    gradient: 'linear-gradient(135deg, #f97316 0%, #e11d48 58%, #9333ea 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'rap-heavy',
    title: 'Rap Heavy',
    subtitle: 'Heavy 808s, razor verses & essential hip-hop energy.',
    curator: 'Opal Hip-Hop',
    mood: 'Rap & Trap',
    terms: ['Eminem', 'Kendrick Lamar', 'Drake', 'Travis Scott'],
    audiusQuery: 'hip hop trap rap',
    gradient: 'linear-gradient(135deg, #111827 0%, #6d28d9 60%, #db2777 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'bollywood-butter',
    title: 'Bollywood Butter',
    subtitle: 'Velvet vocals, modern film anthems & late-night romance.',
    curator: 'Opal Desi',
    mood: 'Hindi Hits',
    terms: ['Arijit Singh', 'Pritam', 'Shreya Ghoshal', 'Atif Aslam'],
    audiusQuery: 'bollywood hindi remix',
    gradient: 'linear-gradient(135deg, #f59e0b 0%, #ef4444 58%, #be123c 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'punjabi-101',
    title: 'Punjabi 101',
    subtitle: 'Big hooks, street bass & global Punjabi crossovers.',
    curator: 'Opal Punjab',
    mood: 'Punjabi',
    terms: ['AP Dhillon', 'Diljit Dosanjh', 'Karan Aujla', 'Shubh'],
    audiusQuery: 'punjabi bhangra pop',
    gradient: 'linear-gradient(135deg, #ea580c 0%, #eab308 60%, #10b981 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'pop-rising',
    title: 'Pop Rising',
    subtitle: 'Electric pop hooks, glossy synths & breakout icons.',
    curator: 'Opal Pop',
    mood: 'Fresh Pop',
    terms: ['Sabrina Carpenter', 'Dua Lipa', 'Billie Eilish', 'Taylor Swift'],
    audiusQuery: 'synth pop dance',
    gradient: 'linear-gradient(135deg, #06b6d4 0%, #3b82f6 52%, #a855f7 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'chill-hits',
    title: 'Chill Hits',
    subtitle: 'Soft focus grooves & warm vocals to breathe easy.',
    curator: 'Opal Moods',
    mood: 'Relax',
    terms: ['Coldplay', 'Cigarettes After Sex', 'Lana Del Rey', 'Joji'],
    audiusQuery: 'chill ambient indie',
    gradient: 'linear-gradient(135deg, #0f766e 0%, #0284c7 58%, #4f46e5 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/74/c7/15/74c71511-66be-4139-72a5-f5491ba8ec19/067003435659.png/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/bb/45/68/bb4568f3-68cd-619d-fbcb-4e179916545d/BlondCover-Final.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'late-night-rnb',
    title: 'Late Night R&B',
    subtitle: 'Slow burn melodies, lush harmonies & midnight aura.',
    curator: 'Opal Soul',
    mood: 'After Hours',
    terms: ['SZA', 'Frank Ocean', 'The Weeknd', 'Daniel Caesar'],
    audiusQuery: 'rnb soul midnight',
    gradient: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 52%, #0e7490 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/bb/45/68/bb4568f3-68cd-619d-fbcb-4e179916545d/BlondCover-Final.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'kpop-wave',
    title: 'K-Pop Wave',
    subtitle: 'High-gloss anthems from Seoul to every stage worldwide.',
    curator: 'Opal Seoul',
    mood: 'K-Pop',
    terms: ['BTS', 'Jung Kook', 'NewJeans', 'BLACKPINK'],
    audiusQuery: 'kpop dance electronic',
    gradient: 'linear-gradient(135deg, #d946ef 0%, #ec4899 55%, #f43f5e 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/ff/f0/c1/fff0c13f-20a9-aa27-db6b-87cc059db07e/195497762934_Cover.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/2b/f6/82/2bf682ab-f6c5-a82e-d204-306faede272e/198704579318_Cover.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'club-edm',
    title: 'Club & EDM',
    subtitle: 'Peak-hour drops, festival lasers & kinetic synth energy.',
    curator: 'Opal Dance',
    mood: 'Festival',
    terms: ['Fred again', 'Daft Punk', 'Calvin Harris', 'Avicii'],
    audiusQuery: 'edm festival house',
    gradient: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 52%, #7c3aed 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/aa/5f/d8/aa5fd889-4c2e-7e24-e8b2-428beaf9d4fe/SWEATA009.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'deep-house',
    title: 'Deep House Sunset',
    subtitle: 'Silky basslines & sunset rooftop electronics.',
    curator: 'Opal Nightlife',
    mood: 'Groove',
    terms: ['RUFUS DU SOL', 'Lane 8', 'Disclosure', 'Ben Bohmer'],
    audiusQuery: 'deep house melodic techno',
    gradient: 'linear-gradient(135deg, #0d9488 0%, #14b8a6 42%, #6366f1 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/aa/5f/d8/aa5fd889-4c2e-7e24-e8b2-428beaf9d4fe/SWEATA009.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music71/v4/54/5b/1a/545b1a04-bb8b-1dc3-66e7-a53bd8299fdf/SWEATDS240.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'all-out-2000s',
    title: 'All Out 2000s',
    subtitle: 'Ringtone-era bangers & nostalgic anthems that never aged.',
    curator: 'Opal Vault',
    mood: '2000s',
    terms: ['50 Cent', 'Rihanna', 'Usher', 'Linkin Park'],
    audiusQuery: '2000s throwback classic',
    gradient: 'linear-gradient(135deg, #3b82f6 0%, #8b5cf6 52%, #ec4899 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/94/28/36/94283609-93bb-db1c-e997-44e82c157e90/00602567261216.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music118/v4/dd/5c/e6/dd5ce621-f7d2-f767-7a08-e7a7eaa7870b/00602537526994.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'golden-90s',
    title: '90s Classics',
    subtitle: 'Golden era pop, grunge, hip-hop & unforgettable choruses.',
    curator: 'Opal Vault',
    mood: 'Throwback',
    terms: ['Nirvana', 'Dr. Dre', 'Nas', 'Oasis'],
    audiusQuery: '90s retro hip hop',
    gradient: 'linear-gradient(135deg, #be123c 0%, #9333ea 58%, #4338ca 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/5f/6b/e9/5f6be919-1b9e-30ef-45b7-cc27fc428fd5/012414167224.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/59/00/53/59005338-772d-2dd7-e2ff-674484629337/012414158925.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'beast-mode',
    title: 'Beast Mode',
    subtitle: 'Adrenaline rap & high-octane drops built for heavy reps.',
    curator: 'Opal Fitness',
    mood: 'Workout',
    terms: ['Metro Boomin', 'Imagine Dragons', 'Skrillex', 'Future'],
    audiusQuery: 'workout bass hype',
    gradient: 'linear-gradient(135deg, #dc2626 0%, #ea580c 55%, #7c2d12 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music118/v4/dd/5c/e6/dd5ce621-f7d2-f767-7a08-e7a7eaa7870b/00602537526994.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/c9/02/cd/c902cdef-e179-5b70-8142-112a2abe7f27/22UMGIM49875.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'lofi-focus',
    title: 'Lo-Fi Focus',
    subtitle: 'Warm tape crackle, mellow keys & uninterrupted flow.',
    curator: 'Opal Study',
    mood: 'Focus',
    terms: ['lofi beats', 'chillhop', 'study piano', 'ambient focus'],
    audiusQuery: 'lofi beats chillhop',
    gradient: 'linear-gradient(135deg, #312e81 0%, #1d4ed8 52%, #0f766e 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/81/92/29/81922931-16a5-01ef-4d44-5e6846f77ca7/509.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/62/e8/4d/62e84d50-9a48-8bc0-1703-878df3ec1b19/7316475639892.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'rock-anthems',
    title: 'Rock Anthems',
    subtitle: 'Big riffs, timeless drums & stadium sing-alongs.',
    curator: 'Opal Rock',
    mood: 'Rock',
    terms: ['Arctic Monkeys', 'Tame Impala', 'Queen', 'The Killers'],
    audiusQuery: 'indie rock alternative',
    gradient: 'linear-gradient(135deg, #334155 0%, #0f172a 48%, #dc2626 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/c9/02/cd/c902cdef-e179-5b70-8142-112a2abe7f27/22UMGIM49875.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/5f/6b/e9/5f6be919-1b9e-30ef-45b7-cc27fc428fd5/012414167224.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'indie-acoustic',
    title: 'Indie Acoustic',
    subtitle: 'Hand-played folk, crisp acoustics & candid lyrics.',
    curator: 'Opal Indie',
    mood: 'Acoustic',
    terms: ['Hozier', 'Noah Kahan', 'Phoebe Bridgers', 'John Mayer'],
    audiusQuery: 'acoustic indie folk',
    gradient: 'linear-gradient(135deg, #059669 0%, #65a30d 55%, #0f766e 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/74/c7/15/74c71511-66be-4139-72a5-f5491ba8ec19/067003435659.png/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/6c/6b/73/6c6b7371-a7d3-10bd-090b-e4ec8ef33509/00602547809322.rgb.jpg/1200x1200bb.jpg',
    ],
  },
  {
    id: 'jazz-lounge',
    title: 'Jazz Lounge',
    subtitle: 'Smoky sax, upright bass & golden evening piano.',
    curator: 'Opal Classics',
    mood: 'Jazz',
    terms: ['Miles Davis', 'Chet Baker', 'Bill Evans', 'smooth jazz'],
    audiusQuery: 'jazz instrumental lounge',
    gradient: 'linear-gradient(135deg, #78350f 0%, #b45309 55%, #334155 100%)',
    covers: [
      'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/cf/15/ae/cf15aede-8964-61f7-8e29-211379f29965/07UMGIM00824.rgb.jpg/1200x1200bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/b0/b5/b4/b0b5b462-99cf-d15c-e026-e6fabe5816fa/09CMGIM01568.rgb.jpg/1200x1200bb.jpg',
    ],
  },
];

const editorialPlaylistCache = new Map();
const EDITORIAL_CACHE_TTL_MS = 30 * 60 * 1000;

app.get('/api/editorial-playlists', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.json({
    playlists: EDITORIAL_PLAYLISTS.map(({ query: _q, terms: _tm, audiusQuery: _aq, ...pub }) => pub),
  });
});

app.get('/api/editorial-playlist', async (req, res) => {
  const rawId = cleanText(req.query.id, 48).toLowerCase();
  const def = EDITORIAL_PLAYLISTS.find((p) => p.id === rawId);
  if (!def) {
    return res.status(404).json({ error: 'Editorial playlist not found.', tracks: [] });
  }
  const hit = editorialPlaylistCache.get(rawId);
  if (hit && Date.now() - hit.at < EDITORIAL_CACHE_TTL_MS) {
    return res.json(hit.data);
  }

  try {
    let tracks = [];
    if (def.chart) {
      const chartData = await loadTop100ForCountry(def.chart);
      tracks = (chartData?.tracks || []).slice(0, 40).map((t, i) => ({ ...t, rank: i + 1 }));
    } else {
      const seedTerms = Array.isArray(def.terms) && def.terms.length
        ? def.terms.slice(0, 4)
        : String(def.query || def.title)
            .split(/\s*\|\s*/)
            .map((s) => s.trim())
            .filter(Boolean);
      const effectiveTerms = seedTerms.length > 1
        ? seedTerms
        : [
            String(def.title || ''),
            String(def.mood || ''),
            ...(String(def.query || '').match(/[A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){0,2}/g) || []).slice(0, 3),
          ].filter((s, idx, arr) => s && arr.indexOf(s) === idx).slice(0, 4);

      // Build playlist strictly from REAL, full-length, non-live YouTube studio songs (zero Audius filler, zero 30s previews!)
      const ytSettled = await Promise.allSettled(
        effectiveTerms.map((term) => innertubeSearch(`${term} official song`, 8, { allowLong: false }))
      );
      const seenKeys = new Set();
      const seenTitles = new Set();
      const pickedPerTerm = ytSettled.map((sr) => {
        if (sr.status !== 'fulfilled' || !Array.isArray(sr.value)) return [];
        return sr.value
          .map((v, i) => mapYtSearchToMixTrack(v, def.mood || 'Music', def.curator, 95 - i))
          .filter(Boolean);
      });
      // Interleave across playlist artists so it plays like a real curated playlist!
      const merged = [];
      for (let round = 0; round < 8 && merged.length < 32; round++) {
        for (const list of pickedPerTerm) {
          const t = list[round];
          if (!t || seenKeys.has(t.trackKey)) continue;
          const bt = normalizeBaseTitle(t.title);
          if (bt && bt.length > 2 && seenTitles.has(bt)) continue;
          seenKeys.add(t.trackKey);
          if (bt && bt.length > 2) seenTitles.add(bt);
          merged.push(t);
          if (merged.length >= 32) break;
        }
      }
      // Enrich with YouTube Music Radio (RDAMVM / RD) from the lead track if playlist needs more songs
      if (merged.length < 18 && merged[0]?.youtubeId) {
        const rad = await fetchYouTubeMixForSeed({ youtubeId: merged[0].youtubeId, title: merged[0].title, artist: merged[0].artist, genre: def.mood || 'Music', max: 24 });
        for (const t of (rad.tracks || [])) {
          if (merged.length >= 30) break;
          if (!t || seenKeys.has(t.trackKey)) continue;
          const bt = normalizeBaseTitle(t.title);
          if (bt && bt.length > 2 && seenTitles.has(bt)) continue;
          seenKeys.add(t.trackKey);
          if (bt && bt.length > 2) seenTitles.add(bt);
          merged.push({ ...t, reason: def.curator });
        }
      }
      tracks = merged.map((t, i) => ({ ...t, rank: i + 1 }));
    }

    const { query: _q, terms: _tm, audiusQuery: _aq, ...pubMeta } = def;
    const covers = tracks.slice(0, 2).map((t) => t.cover).filter((c) => c && c.startsWith('https://'));
    const payload = {
      playlist: { ...pubMeta, covers: covers.length >= 2 ? covers : pubMeta.covers, trackCount: tracks.length },
      updatedAt: new Date().toISOString(),
      tracks,
    };
    if (tracks.length >= 6) {
      if (editorialPlaylistCache.size >= 40) {
        const oldest = editorialPlaylistCache.keys().next().value;
        if (oldest) editorialPlaylistCache.delete(oldest);
      }
      editorialPlaylistCache.set(rawId, { at: Date.now(), data: payload });
      res.setHeader('Cache-Control', 'public, max-age=1800');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    return res.json(payload);
  } catch {
    return res.status(502).json({ error: 'Could not load editorial playlist right now.', tracks: [] });
  }
});

// Real curated YouTube studio-song playlists for Top Genre Playlist cards
const genrePlCache = new Map();
app.get('/api/genre-playlist', async (req, res) => {
  const name = cleanText(req.query.name, 64) || 'Genre Playlist';
  const rawQ = cleanText(req.query.q, 140);
  if (!rawQ) return res.status(400).json({ error: 'Missing query.', tracks: [] });
  const key = `${name.toLowerCase()}|${rawQ.toLowerCase()}`;
  const hit = genrePlCache.get(key);
  if (hit && Date.now() - hit.at < EDITORIAL_CACHE_TTL_MS) return res.json(hit.data);
  try {
    // Extract artist phrases cleanly (or fall back to full query)
    const parts = rawQ.split(/\s{2,}|,|\/|·/).map((s) => s.trim()).filter((s) => s.length > 2);
    const terms = parts.length >= 2 ? parts.slice(0, 3) : [rawQ];
    const settled = await Promise.allSettled(
      terms.map((t) => innertubeSearch(`${t} official song`, 12, { allowLong: false }))
    );
    const seenKeys = new Set();
    const seenTitles = new Set();
    const tracks = [];
    for (let r = 0; r < 12 && tracks.length < 30; r++) {
      for (const sr of settled) {
        if (sr.status !== 'fulfilled' || !Array.isArray(sr.value)) continue;
        const v = sr.value[r];
        if (!v) continue;
        const m = mapYtSearchToMixTrack(v, name, name, 96 - r);
        if (!m || seenKeys.has(m.trackKey)) continue;
        const bt = normalizeBaseTitle(m.title);
        if (bt && bt.length > 2 && seenTitles.has(bt)) continue;
        seenKeys.add(m.trackKey);
        if (bt && bt.length > 2) seenTitles.add(bt);
        tracks.push({ ...m, rank: tracks.length + 1 });
        if (tracks.length >= 30) break;
      }
    }
    if (tracks.length < 16 && tracks[0]?.youtubeId) {
      const rad = await fetchYouTubeMixForSeed({ youtubeId: tracks[0].youtubeId, title: tracks[0].title, artist: tracks[0].artist, genre: name, max: 24 });
      for (const t of (rad.tracks || [])) {
        if (tracks.length >= 28) break;
        if (!t || seenKeys.has(t.trackKey)) continue;
        const bt = normalizeBaseTitle(t.title);
        if (bt && bt.length > 2 && seenTitles.has(bt)) continue;
        seenKeys.add(t.trackKey);
        if (bt && bt.length > 2) seenTitles.add(bt);
        tracks.push({ ...t, reason: name, rank: tracks.length + 1 });
      }
    }
    const payload = { title: name, subtitle: rawQ, tracks };
    if (tracks.length >= 6) {
      if (genrePlCache.size >= 40) genrePlCache.delete(genrePlCache.keys().next().value);
      genrePlCache.set(key, { at: Date.now(), data: payload });
      res.setHeader('Cache-Control', 'public, max-age=1800');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    return res.json(payload);
  } catch {
    return res.status(502).json({ error: 'Could not load genre playlist right now.', tracks: [] });
  }
});

// Zero-API-key Spotify & Apple Music Playlist Importer (plays straight inside Opal's unified player!)
const importPlCache = new Map();
async function resolveSeedsToYtTracks(seeds, label = 'Imported') {
  const capped = seeds.slice(0, 14);
  const out = [];
  const seenKeys = new Set();
  const batchSize = 3;
  for (let i = 0; i < capped.length; i += batchSize) {
    const batch = capped.slice(i, i + batchSize);
    const resList = await Promise.allSettled(
      batch.map((s) => innertubeSearch(`${s.title} ${s.artist}`.trim(), 4, { allowLong: false }))
    );
    resList.forEach((sr, bi) => {
      if (sr.status !== 'fulfilled' || !Array.isArray(sr.value) || !sr.value.length) return;
      const seed = batch[bi];
      const normT = normalizeBaseTitle(seed.title || '');
      const tWords = normT.split(/\s+/).filter((w) => w.length > 2);
      const aWords = String(seed.artist || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      let v = null;
      let bestSc = -1;
      for (const cand of sr.value) {
        const dur = Number(cand?.duration) || 0;
        if (dur > 0 && (dur < MIN_FULL_SONG_SEC || dur > 480)) continue;
        if (SHORT_CLIP_RE.test(String(cand?.title || ''))) continue;
        const hay = `${cand?.title || ''} ${cand?.artist || ''}`.toLowerCase();
        const tHits = tWords.filter((w) => hay.includes(w)).length;
        const needT = tWords.length ? Math.max(1, Math.ceil(tWords.length * 0.6)) : 0;
        if (tWords.length && tHits < needT) continue;
        const aHits = aWords.filter((w) => hay.includes(w)).length;
        if (aWords.length && aHits === 0) continue;
        const sc = tHits * 4 + aHits * 3;
        if (sc > bestSc) { bestSc = sc; v = cand; }
      }
      if (!v) return;
      const m = mapYtSearchToMixTrack(v, label, label, 96 - (i + bi));
      if (!m || seenKeys.has(m.trackKey)) return;
      seenKeys.add(m.trackKey);
      out.push({
        ...m,
        title: cleanText(seed.title || m.title, 110),
        artist: cleanText(seed.artist || m.artist, 72),
        cover: seed.cover || m.cover,
        rank: out.length + 1,
      });
    });
  }
  return out;
}

app.get('/api/import-playlist', async (req, res) => {
  const raw = String(req.query.url || '').trim();
  if (!raw) return res.status(400).json({ error: 'Paste a Spotify or Apple Music URL.', tracks: [] });
  const cacheHit = importPlCache.get(raw);
  if (cacheHit && Date.now() - cacheHit.at < 20 * 60 * 1000) return res.json(cacheHit.data);

  try {
    let provider = '';
    let plTitle = '';
    let plCover = '';
    let seeds = [];

    // 1. Spotify playlist / album / track (strict host/URI match)
    const spUri = raw.match(/^spotify:(track|album|playlist):([A-Za-z0-9]{15,32})$/i);
    let spType = spUri ? spUri[1].toLowerCase() : '';
    let spId = spUri ? spUri[2] : '';
    if (!spId) {
      let u;
      try { u = new URL(raw); } catch { u = null; }
      if (u && u.protocol === 'https:' && (u.hostname === 'open.spotify.com' || u.hostname === 'play.spotify.com')) {
        const m = u.pathname.match(/\/(track|album|playlist)\/([A-Za-z0-9]{15,32})/i);
        if (m) { spType = m[1].toLowerCase(); spId = m[2]; }
      }
    }

    if (spId && spType) {
      provider = 'Spotify';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7500);
      let html = '';
      try {
        const r = await fetch(`https://open.spotify.com/embed/${spType}/${spId}`, {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        });
        if (r.ok) html = await r.text();
      } finally { clearTimeout(timer); }
      const nd = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!nd) return res.status(404).json({ error: 'Could not read that Spotify link. Make sure the playlist is public.', tracks: [] });
      const entity = JSON.parse(nd[1])?.props?.pageProps?.state?.data?.entity;
      plTitle = cleanText(entity?.name || entity?.title || `Spotify ${spType}`, 90);
      plCover = entity?.coverArt?.sources?.[0]?.url || entity?.visualIdentity?.image?.[0]?.url || '';
      if (spType === 'track') {
        const artistName = (entity?.artists || []).map((a) => a.name).join(', ') || entity?.subtitle || '';
        seeds = [{ title: entity?.name || entity?.title || '', artist: artistName, cover: plCover }];
      } else {
        seeds = (entity?.trackList || []).slice(0, 30).map((t) => ({
          title: cleanText(t.title || '', 110),
          artist: cleanText(String(t.subtitle || '').replace(/\u00a0/g, ' '), 80),
          cover: plCover,
        })).filter((t) => t.title);
      }
    } else {
      // 2. Apple Music playlist / album (strict host match)
      let u;
      try { u = new URL(raw); } catch { u = null; }
      if (!u || u.protocol !== 'https:' || u.hostname !== 'music.apple.com') {
        return res.status(400).json({ error: 'Paste a public open.spotify.com or music.apple.com link.', tracks: [] });
      }
      provider = 'Apple Music';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8500);
      let html = '';
      try {
        const r = await fetch(u.toString(), {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        });
        if (r.ok) html = await r.text();
      } finally { clearTimeout(timer); }
      const sm = html.match(/<script type="application\/json" id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/);
      if (!sm) return res.status(404).json({ error: 'Could not read tracks from that Apple Music link.', tracks: [] });
      const ogTitle = (html.match(/<meta property="og:title" content="([^"]+)"/i) || [])[1] || 'Apple Music Playlist';
      plTitle = cleanText(ogTitle.replace(/\s*on Apple Music$/i, ''), 90);
      const ogImg = (html.match(/<meta property="og:image" content="(https:\/\/[^"]+)"/i) || [])[1] || '';
      plCover = ogImg.replace(/\/\d+x\d+[^/]*$/, '/600x600bb.jpg');
      const found = [];
      const seen = new Set();
      const walk = (n) => {
        if (!n || typeof n !== 'object' || found.length >= 30) return;
        if (n.title && n.artistName && (n.duration || n.contentDescriptor?.kind === 'song')) {
          const k = `${n.title}|${n.artistName}`;
          if (!seen.has(k)) {
            seen.add(k);
            found.push({ title: cleanText(n.title, 110), artist: cleanText(n.artistName, 80), cover: plCover });
          }
        }
        for (const v of Object.values(n)) walk(v);
      };
      walk(JSON.parse(sm[1]));
      seeds = found;
    }

    if (!seeds.length) {
      return res.status(404).json({ error: `No tracks found in that ${provider} link.`, tracks: [] });
    }
    const tracks = await resolveSeedsToYtTracks(seeds, `${provider} Import`);
    const payload = {
      provider,
      title: plTitle,
      cover: plCover || tracks[0]?.cover || '',
      totalFound: seeds.length,
      tracks,
      sourceUrl: raw,
    };
    if (tracks.length >= Math.min(6, seeds.length)) {
      if (importPlCache.size >= 30) importPlCache.delete(importPlCache.keys().next().value);
      importPlCache.set(raw, { at: Date.now(), data: payload });
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    return res.json(payload);
  } catch {
    return res.status(502).json({ error: 'Could not import that playlist right now.', tracks: [] });
  }
});

// ---- Cross-Platform Desktop App Launchers (macOS / Windows / Linux + Electron wrapper files) ----
const OPAL_LIVE_URL = 'https://opal-music-664763866138.asia-south1.run.app';

app.get('/api/desktop-launcher', (req, res) => {
  const osKey = cleanText(req.query.os, 20).toLowerCase();
  if (osKey === 'mac') {
    const script = [
      '#!/bin/bash',
      '# Opal Music — macOS Standalone Desktop Launcher',
      `APP_URL="${OPAL_LIVE_URL}"`,
      'if [ -d "/Applications/Google Chrome.app" ]; then',
      '  open -na "Google Chrome" --args --app="$APP_URL"',
      'elif [ -d "/Applications/Microsoft Edge.app" ]; then',
      '  open -na "Microsoft Edge" --args --app="$APP_URL"',
      'elif [ -d "/Applications/Brave Browser.app" ]; then',
      '  open -na "Brave Browser" --args --app="$APP_URL"',
      'else',
      '  open "$APP_URL"',
      'fi',
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="Opal-Music-Mac.command"');
    return res.send(script);
  }
  if (osKey === 'win') {
    const script = [
      '@echo off',
      'REM Opal Music — Windows Standalone Desktop Launcher',
      `set "APP_URL=${OPAL_LIVE_URL}"`,
      'where msedge >nul 2>&1 && (start "" msedge --app="%APP_URL%" & exit /b 0)',
      'where chrome >nul 2>&1 && (start "" chrome --app="%APP_URL%" & exit /b 0)',
      'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%APP_URL%" & exit /b 0)',
      'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --app="%APP_URL%" & exit /b 0)',
      'start "" "%APP_URL%"',
      '',
    ].join('\r\n');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="Opal-Music-Windows.bat"');
    return res.send(script);
  }
  if (osKey === 'linux') {
    const script = [
      '#!/usr/bin/env bash',
      '# Opal Music — Universal Linux Installer & Launcher (Ubuntu, Debian, Fedora, Arch, Manjaro, Mint, openSUSE, NixOS)',
      'set -e',
      `APP_URL="${OPAL_LIVE_URL}"`,
      'BIN_DIR="$HOME/.local/bin"',
      'APP_DIR="$HOME/.local/share/applications"',
      'ICON_DIR="$HOME/.local/share/icons"',
      'ICON_PATH="$ICON_DIR/opal-music.jpg"',
      'mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"',
      'if command -v curl >/dev/null 2>&1; then',
      '  curl -fsSL "$APP_URL/assets/ocean-glass.jpg" -o "$ICON_PATH" || true',
      'elif command -v wget >/dev/null 2>&1; then',
      '  wget -qO "$ICON_PATH" "$APP_URL/assets/ocean-glass.jpg" || true',
      'fi',
      'cat > "$BIN_DIR/opal-music" <<\'EOF\'',
      '#!/usr/bin/env bash',
      `APP_URL="${OPAL_LIVE_URL}"`,
      'for bin in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable brave-browser brave vivaldi vivaldi-stable opera; do',
      '  if command -v "$bin" >/dev/null 2>&1; then',
      '    nohup "$bin" --app="$APP_URL" --ozone-platform-hint=auto --class=opal-music >/dev/null 2>&1 &',
      '    exit 0',
      '  fi',
      'done',
      'if command -v flatpak >/dev/null 2>&1; then',
      '  for fid in com.google.Chrome org.chromium.Chromium com.brave.Browser com.microsoft.Edge com.vivaldi.Vivaldi com.opera.Opera; do',
      '    if flatpak info "$fid" >/dev/null 2>&1; then',
      '      nohup flatpak run "$fid" --app="$APP_URL" --ozone-platform-hint=auto --class=opal-music >/dev/null 2>&1 &',
      '      exit 0',
      '    fi',
      '  done',
      '  for ffid in org.mozilla.firefox io.gitlab.librewolf-community app.zen_browser.zen one.ablaze.floorp; do',
      '    if flatpak info "$ffid" >/dev/null 2>&1; then',
      '      nohup flatpak run "$ffid" --new-window "$APP_URL" >/dev/null 2>&1 &',
      '      exit 0',
      '    fi',
      '  done',
      'fi',
      'for ff in firefox firefox-esr librewolf floorp zen-browser falkon epiphany; do',
      '  if command -v "$ff" >/dev/null 2>&1; then',
      '    if [ "$ff" = "epiphany" ] || [ "$ff" = "falkon" ]; then',
      '      nohup "$ff" "$APP_URL" >/dev/null 2>&1 &',
      '    else',
      '      nohup "$ff" --new-window "$APP_URL" >/dev/null 2>&1 &',
      '    fi',
      '    exit 0',
      '  fi',
      'done',
      'xdg-open "$APP_URL" >/dev/null 2>&1 &',
      'EOF',
      'chmod +x "$BIN_DIR/opal-music"',
      'cat > "$APP_DIR/opal-music.desktop" <<EOF',
      '[Desktop Entry]',
      'Name=Opal Music',
      'Comment=3D Liquid Glass Music Player & Listening Parties',
      'Exec=$BIN_DIR/opal-music',
      'Icon=$ICON_PATH',
      'StartupWMClass=opal-music',
      'Terminal=false',
      'Type=Application',
      'Categories=AudioVideo;Audio;Music;Player;',
      'EOF',
      'if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true; fi',
      'echo "Installed Opal Music! Launch from your app menu or run: $BIN_DIR/opal-music"',
      '"$BIN_DIR/opal-music"',
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="Opal-Music-Linux.sh"');
    return res.send(script);
  }
  if (osKey === 'android-apk') {
    const apkPath = path.join(__dirname, 'public', 'downloads', 'Opal-Music.apk');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    return res.download(apkPath, 'Opal-Music.apk');
  }
  if (osKey === 'electron-main') {
    return res.download(path.join(__dirname, 'desktop', 'main.js'), 'main.js');
  }
  if (osKey === 'electron-pkg') {
    return res.download(path.join(__dirname, 'desktop', 'package.json'), 'package.json');
  }
  return res.status(400).json({ error: 'Choose os=mac, win, linux, android-apk, electron-main, or electron-pkg.' });
});

// Spicetify-style one-command installers (user-scoped, no admin/sudo needed)
app.get('/install.ps1', (req, res) => {
  const host = String(req.get('host') || '').replace(/[^a-zA-Z0-9.:-]/g, '');
  const appUrl = host && !host.includes('127.0.0.1') ? `https://${host}` : OPAL_LIVE_URL;
  const ps1 = [
    '$ErrorActionPreference = "Stop"',
    `$AppUrl = "${appUrl}"`,
    '$InstallDir = Join-Path $env:LOCALAPPDATA "OpalMusic"',
    'New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null',
    '$CmdPath = Join-Path $InstallDir "Launch-Opal.cmd"',
    '$CmdLines = @(',
    '  "@echo off"',
    `  "set ""APP_URL=${appUrl}"""`,
    '  "where msedge >nul 2>&1 && (start """" msedge --app=""%APP_URL%"" & exit /b 0)"',
    '  "where chrome >nul 2>&1 && (start """" chrome --app=""%APP_URL%"" & exit /b 0)"',
    '  "if exist ""%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"" (start """" ""%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"" --app=""%APP_URL%"" & exit /b 0)"',
    '  "if exist ""%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"" (start """" ""%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"" --app=""%APP_URL%"" & exit /b 0)"',
    '  "start """" ""%APP_URL%"""',
    ')',
    'Set-Content -Path $CmdPath -Value ($CmdLines -join "`r`n") -Encoding ASCII',
    '$WshShell = New-Object -ComObject WScript.Shell',
    '$DesktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Opal Music.lnk"',
    '$StartDir = Join-Path ([Environment]::GetFolderPath("Programs")) "Opal Music"',
    'New-Item -ItemType Directory -Force -Path $StartDir | Out-Null',
    '$StartLnk = Join-Path $StartDir "Opal Music.lnk"',
    'foreach ($LnkPath in @($DesktopLnk, $StartLnk)) {',
    '  $S = $WshShell.CreateShortcut($LnkPath)',
    '  $S.TargetPath = $CmdPath',
    '  $S.WorkingDirectory = $InstallDir',
    '  $S.Description = "Opal Music - 3D Liquid Glass Music & Video Player"',
    '  $S.Save()',
    '}',
    'Write-Host ""',
    'Write-Host "Opal Music installed! Shortcuts added to Desktop & Start Menu." -ForegroundColor Cyan',
    'Write-Host "Launching Opal Music..." -ForegroundColor Green',
    'Start-Process -FilePath $CmdPath',
    '',
  ].join('\r\n');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.send(ps1);
});

app.get('/install.sh', (req, res) => {
  const host = String(req.get('host') || '').replace(/[^a-zA-Z0-9.:-]/g, '');
  const appUrl = host && !host.includes('127.0.0.1') ? `https://${host}` : OPAL_LIVE_URL;
  const sh = [
    '#!/usr/bin/env bash',
    '# Opal Music — One-command installer for macOS & Linux (no sudo required)',
    'set -e',
    `APP_URL="${appUrl}"`,
    'OS_NAME="$(uname -s)"',
    'if [ "$OS_NAME" = "Darwin" ]; then',
    '  APP_DIR="$HOME/Applications/Opal Music.app/Contents/MacOS"',
    '  mkdir -p "$APP_DIR"',
    '  cat > "$APP_DIR/Opal Music" <<\'EOF\'',
    '#!/usr/bin/env bash',
    `APP_URL="${appUrl}"`,
    'if [ -d "/Applications/Google Chrome.app" ]; then',
    '  open -na "Google Chrome" --args --app="$APP_URL"',
    'elif [ -d "/Applications/Microsoft Edge.app" ]; then',
    '  open -na "Microsoft Edge" --args --app="$APP_URL"',
    'elif [ -d "/Applications/Brave Browser.app" ]; then',
    '  open -na "Brave Browser" --args --app="$APP_URL"',
    'else',
    '  open "$APP_URL"',
    'fi',
    'EOF',
    '  chmod +x "$APP_DIR/Opal Music"',
    '  cat > "$HOME/Applications/Opal Music.app/Contents/Info.plist" <<\'PLIST\'',
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>CFBundleName</key><string>Opal Music</string>',
    '<key>CFBundleExecutable</key><string>Opal Music</string>',
    '<key>CFBundleIdentifier</key><string>app.opalmusic.desktop</string>',
    '<key>CFBundlePackageType</key><string>APPL</string>',
    '</dict></plist>',
    'PLIST',
    '  echo "Installed Opal Music to ~/Applications/Opal Music.app"',
    '  open "$HOME/Applications/Opal Music.app" || true',
    'else',
    '  BIN_DIR="$HOME/.local/bin"',
    '  APP_DIR="$HOME/.local/share/applications"',
    '  ICON_DIR="$HOME/.local/share/icons"',
    '  ICON_PATH="$ICON_DIR/opal-music.jpg"',
    '  mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"',
    '  if command -v curl >/dev/null 2>&1; then',
    '    curl -fsSL "$APP_URL/assets/ocean-glass.jpg" -o "$ICON_PATH" || true',
    '  elif command -v wget >/dev/null 2>&1; then',
    '    wget -qO "$ICON_PATH" "$APP_URL/assets/ocean-glass.jpg" || true',
    '  fi',
    '  cat > "$BIN_DIR/opal-music" <<\'EOF\'',
    '#!/usr/bin/env bash',
    `APP_URL="${appUrl}"`,
    'for bin in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable brave-browser brave vivaldi vivaldi-stable opera; do',
    '  if command -v "$bin" >/dev/null 2>&1; then',
    '    nohup "$bin" --app="$APP_URL" --ozone-platform-hint=auto --class=opal-music >/dev/null 2>&1 &',
    '    exit 0',
    '  fi',
    'done',
    'if command -v flatpak >/dev/null 2>&1; then',
    '  for fid in com.google.Chrome org.chromium.Chromium com.brave.Browser com.microsoft.Edge com.vivaldi.Vivaldi com.opera.Opera; do',
    '    if flatpak info "$fid" >/dev/null 2>&1; then',
    '      nohup flatpak run "$fid" --app="$APP_URL" --ozone-platform-hint=auto --class=opal-music >/dev/null 2>&1 &',
    '      exit 0',
    '    fi',
    '  done',
    '  for ffid in org.mozilla.firefox io.gitlab.librewolf-community app.zen_browser.zen one.ablaze.floorp; do',
    '    if flatpak info "$ffid" >/dev/null 2>&1; then',
    '      nohup flatpak run "$ffid" --new-window "$APP_URL" >/dev/null 2>&1 &',
    '      exit 0',
    '    fi',
    '  done',
    'fi',
    'for ff in firefox firefox-esr librewolf floorp zen-browser falkon epiphany; do',
    '  if command -v "$ff" >/dev/null 2>&1; then',
    '    if [ "$ff" = "epiphany" ] || [ "$ff" = "falkon" ]; then',
    '      nohup "$ff" "$APP_URL" >/dev/null 2>&1 &',
    '    else',
    '      nohup "$ff" --new-window "$APP_URL" >/dev/null 2>&1 &',
    '    fi',
    '    exit 0',
    '  fi',
    'done',
    'xdg-open "$APP_URL" >/dev/null 2>&1 &',
    'EOF',
    '  chmod +x "$BIN_DIR/opal-music"',
    '  cat > "$APP_DIR/opal-music.desktop" <<DESKTOP',
    '[Desktop Entry]',
    'Name=Opal Music',
    'Comment=3D Liquid Glass Music & Video Player',
    'Exec=$BIN_DIR/opal-music',
    'Icon=$ICON_PATH',
    'StartupWMClass=opal-music',
    'Terminal=false',
    'Type=Application',
    'Categories=AudioVideo;Audio;Music;Player;',
    'DESKTOP',
    '  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true; fi',
    '  echo "Installed Opal Music! Launch from your app menu or run: $BIN_DIR/opal-music"',
    '  "$BIN_DIR/opal-music" || true',
    'fi',
    '',
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.send(sh);
});

// Zero-API-key Spotify public oEmbed resolver (accepts strictly open.spotify.com links or spotify: URIs)
const SPOTIFY_URI_RE = /^spotify:(track|album|playlist|artist):([A-Za-z0-9]{15,30})$/i;
const SPOTIFY_URL_RE = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist)\/([A-Za-z0-9]{15,30})/i;
const spotifyOembedCache = new Map();
app.get('/api/spotify-oembed', async (req, res) => {
  const raw = String(req.query.url || '').trim();
  let type = '';
  let id = '';
  const mUrl = raw.match(SPOTIFY_URL_RE);
  const mUri = raw.match(SPOTIFY_URI_RE);
  if (mUrl) {
    type = mUrl[1].toLowerCase();
    id = mUrl[2];
  } else if (mUri) {
    type = mUri[1].toLowerCase();
    id = mUri[2];
  } else {
    return res.status(400).json({ error: 'Paste a valid open.spotify.com track, album, playlist, or artist link.' });
  }
  const canonical = `https://open.spotify.com/${type}/${id}`;
  const embedUrl = `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`;
  const hit = spotifyOembedCache.get(canonical);
  if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) return res.json(hit.data);
  try {
    const data = await fetchJsonWithTimeout(`https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`, 5000);
    const payload = {
      ok: true,
      type,
      id,
      url: canonical,
      embedUrl,
      title: cleanText(data?.title, 140) || `Spotify ${type}`,
      thumbnail: typeof data?.thumbnail_url === 'string' && data.thumbnail_url.startsWith('https://') ? data.thumbnail_url : '/assets/ocean-glass.jpg',
    };
    if (spotifyOembedCache.size >= 120) spotifyOembedCache.delete(spotifyOembedCache.keys().next().value);
    spotifyOembedCache.set(canonical, { at: Date.now(), data: payload });
    return res.json(payload);
  } catch {
    return res.json({ ok: true, type, id, url: canonical, embedUrl, title: `Spotify ${type}`, thumbnail: '/assets/ocean-glass.jpg' });
  }
});

// Zero-quota Official Music Video suggestions for Video Cinema Mode (uses Innertube + Deezer similar artists)
const videoSugCache = new Map();
app.get('/api/video-suggestions', async (req, res) => {
  const artistRaw = cleanText(req.query.artist, 100);
  const titleRaw = cleanText(req.query.title, 120);
  const excludeId = cleanText(req.query.exclude, 20);
  const primary = (extractArtistList(artistRaw)[0] || '').trim();
  const baseQuery = primary && !/^(artist|youtube music|youtube stream|various artists)$/i.test(primary)
    ? primary
    : (titleRaw || 'trending music');
  const cacheKey = `${baseQuery.toLowerCase()}|${titleRaw.toLowerCase().slice(0, 28)}|${excludeId}`;
  const hit = videoSugCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 20 * 60 * 1000) return res.json(hit.data);

  const peers = await fetchDeezerSimilarArtists(baseQuery, 3).catch(() => []);
  const queries = [
    { q: `${baseQuery} official music video`, reason: `More ${baseQuery}` },
    ...(peers[0] ? [{ q: `${peers[0]} official music video`, reason: `Similar · ${peers[0]}` }] : []),
    ...(peers[1] ? [{ q: `${peers[1]} official music video`, reason: `Similar · ${peers[1]}` }] : []),
  ];
  const batches = await Promise.allSettled(
    queries.map((item) => innertubeSearch(item.q, 8, { allowLong: false }).then((rows) => rows.map((r) => ({ ...r, reason: item.reason }))))
  );
  const seen = new Set(excludeId ? [excludeId] : []);
  const baseTitle = normalizeBaseTitle(titleRaw);
  const collected = [];
  const buckets = batches.map((b) => (b.status === 'fulfilled' ? b.value : []));
  for (let i = 0; i < 8; i += 1) {
    for (const bucket of buckets) {
      const r = bucket[i];
      if (!r || !YT_ID_REGEX.test(r.youtubeId) || seen.has(r.youtubeId)) continue;
      if (baseTitle && normalizeBaseTitle(r.title) === baseTitle) continue;
      seen.add(r.youtubeId);
      collected.push({
        id: `yt-${r.youtubeId}`,
        trackKey: `yt-${r.youtubeId}`,
        source: 'youtube',
        youtubeId: r.youtubeId,
        title: r.title,
        artist: r.artist,
        cover: `https://i.ytimg.com/vi/${r.youtubeId}/hqdefault.jpg`,
        thumbnail: r.thumbnail || `https://i.ytimg.com/vi/${r.youtubeId}/hqdefault.jpg`,
        duration: r.duration || 0,
        isLive: Boolean(r.isLive),
        reason: r.reason || 'Official Video',
      });
      if (collected.length >= 16) break;
    }
    if (collected.length >= 16) break;
  }
  const payload = { ok: true, peers, videos: collected };
  if (videoSugCache.size >= 80) videoSugCache.delete(videoSugCache.keys().next().value);
  videoSugCache.set(cacheKey, { at: Date.now(), data: payload });
  return res.json(payload);
});

// Zero-quota full Video Catalog by genre for Video Cinema Mode
const videoCatCache = new Map();
const VIDEO_CAT_QUERIES = {
  all: ['top official music video 2026', 'latest hindi official music video', 'punjabi official music video'],
  trending: ['trending official music video global', 'top hits official music video'],
  hindi: ['latest bollywood official music video T-Series', 'arijit singh official music video'],
  punjabi: ['punjabi hit official music video 2025 2026', 'diljit karan aujla ap dhillon official video'],
  hiphop: ['hip hop rap official music video VEVO', 'indian hip hop official music video'],
  pop: ['pop hits official music video VEVO', 'billboard hot 100 official music video'],
  electronic: ['electronic edm official music video', 'house dance official music video'],
  chill: ['sza frank ocean daniel caesar official video', 'prateek kuhad anuv jain official video'],
};
app.get('/api/video-catalog', async (req, res) => {
  const rawCat = cleanText(req.query.category || 'all', 24).toLowerCase();
  const cat = VIDEO_CAT_QUERIES[rawCat] ? rawCat : 'all';
  const hit = videoCatCache.get(cat);
  if (hit && Date.now() - hit.at < 20 * 60 * 1000) return res.json(hit.data);
  const queries = VIDEO_CAT_QUERIES[cat];
  const batches = await Promise.allSettled(
    queries.map((q) => innertubeSearch(q, 14, { allowLong: false }))
  );
  const seen = new Set();
  const videos = [];
  const buckets = batches.map((b) => (b.status === 'fulfilled' ? b.value : []));
  for (let i = 0; i < 14; i += 1) {
    for (const bucket of buckets) {
      const r = bucket[i];
      if (!r || !YT_ID_REGEX.test(r.youtubeId) || seen.has(r.youtubeId)) continue;
      seen.add(r.youtubeId);
      videos.push({
        id: `yt-${r.youtubeId}`,
        trackKey: `yt-${r.youtubeId}`,
        source: 'youtube',
        youtubeId: r.youtubeId,
        title: r.title,
        artist: r.artist,
        cover: `https://i.ytimg.com/vi/${r.youtubeId}/hqdefault.jpg`,
        thumbnail: r.thumbnail || `https://i.ytimg.com/vi/${r.youtubeId}/hqdefault.jpg`,
        duration: r.duration || 0,
        isLive: Boolean(r.isLive),
        reason: cat === 'all' ? 'Official Video' : cat.toUpperCase(),
      });
      if (videos.length >= 28) break;
    }
    if (videos.length >= 28) break;
  }
  const payload = { ok: true, category: cat, videos };
  videoCatCache.set(cat, { at: Date.now(), data: payload });
  return res.json(payload);
});

const publicDir = path.join(__dirname, 'public');

// Premium payment requests: login -> UPI pay -> UTR -> admin approve -> code by email.
const premiumStoreFile = process.env.OPAL_REQUESTS_FILE || "/tmp/opal-premium-requests.json";
let premiumStore = { requests: [], codes: [] };
try { premiumStore = JSON.parse(fs.readFileSync(premiumStoreFile, "utf8")); } catch {}
if (Array.isArray(premiumStore.requests) === false) premiumStore.requests = [];
if (Array.isArray(premiumStore.codes) === false) premiumStore.codes = [];
function savePremiumStore() { try { fs.writeFileSync(premiumStoreFile, JSON.stringify(premiumStore, null, 2)); } catch (e) { console.error("premium store save failed", e.message); } }
app.use("/api/premium", (req, res, next) => { const o = req.headers.origin || ""; if (o === "https://neerajgohan54-boop.github.io") { res.setHeader("Access-Control-Allow-Origin", o); res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-admin-token"); res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS"); } if (req.method === "OPTIONS") return res.sendStatus(204); next(); });
const premiumReqAttempts = new Map();
app.post("/api/premium/request", (req, res) => {
  const ip = req.ip || "unknown"; const now = Date.now();
  const rec = premiumReqAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > rec.resetAt) { rec.count = 0; rec.resetAt = now + 15 * 60 * 1000; }
  if (rec.count >= 10) return res.status(429).json({ ok: false, error: "too_many_attempts" });
  rec.count += 1; premiumReqAttempts.set(ip, rec);
  const email = String((req.body && req.body.email) || "").trim().toLowerCase();
  const uid = String((req.body && req.body.uid) || "").trim().slice(0, 128);
  const utr = String((req.body && req.body.utr) || "").trim().toUpperCase();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) === false) return res.status(400).json({ ok: false, error: "invalid_email" });
  if (/^[A-Z0-9]{8,24}$/.test(utr) === false) return res.status(400).json({ ok: false, error: "invalid_utr" });
  if (premiumStore.requests.some((r) => r.utr === utr)) return res.status(409).json({ ok: false, error: "duplicate_utr" });
  const request = { id: crypto.randomUUID(), email, uid, utr, status: "pending", createdAt: now };
  premiumStore.requests.push(request); savePremiumStore();
  return res.json({ ok: true, requestId: request.id, status: "pending" });
});
app.post("/api/premium/approve", async (req, res) => {
  const token = process.env.OPAL_ADMIN_TOKEN || "";
  if (token === "" || req.headers["x-admin-token"] !== token) return res.status(403).json({ ok: false, error: "forbidden" });
  const request = premiumStore.requests.find((r) => r.id === String((req.body && req.body.requestId) || ""));
  if (request === undefined) return res.status(404).json({ ok: false, error: "not_found" });
  if (request.status === "approved" && request.code) return res.json({ ok: true, code: request.code, email: request.email, emailSent: Boolean(request.emailSent), alreadyApproved: true });
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "OPAL-" + Array.from(crypto.randomBytes(6), (b) => A[b % A.length]).join("");
  while (premiumStore.codes.includes(code)) code = "OPAL-" + Array.from(crypto.randomBytes(6), (b) => A[b % A.length]).join("");
  premiumStore.codes.push(code); request.status = "approved"; request.code = code; request.approvedAt = Date.now();
  let emailSent = false;
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: Number(process.env.SMTP_PORT || 587) === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
      await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: request.email, subject: "Your Opal Premium unlock code", text: "Thank you for buying Opal Premium.\n\nYour unlock code: " + code + "\n\nUnlock here: https://opal-music-664763866138.asia-south1.run.app/premium.html\nPremium lasts 30 days from unlocking. Support: DM @neeghost on Instagram." });
      emailSent = true;
    } catch (e) { console.error("premium email failed", e.message); }
  } else console.error("premium email not configured: SMTP env missing");
  request.emailSent = emailSent; savePremiumStore();
  return res.json({ ok: true, code, email: request.email, emailSent });
});
app.use(express.static(publicDir, {
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.webmanifest')) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    }
  },
}));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API route not found.' });
  }
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Opal Music listening on http://localhost:${PORT}`);
});
