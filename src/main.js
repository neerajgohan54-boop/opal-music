import {
  ALL_INITIAL_TRACKS,
  DEFAULT_TRACK,
  STUDIO_TRACKS,
  YOUTUBE_GENRES,
  THEME_PRESETS,
  paletteForHex,
  extractYouTubeId,
  formatTime,
} from './catalog.js';
import { createLiquidGlassBackground } from './shader.js';
import { createAudioEngine, renderStudioTrackToWav } from './audio-engine.js';
import {
  createYouTubeController,
  fetchYouTubeMetadata,
  searchYouTubeCatalog,
  hasBuiltInYouTubeSearch,
  getCachedYouTubeSearch,
  getCachedYouTubeSuggestions,
  isQuotaExceeded,
  resetQuotaFlag,
} from './youtube.js';
import {
  standaloneUrl,
  signInWithGoogle,
  signOutUser,
  subscribeAuth,
  auth,
} from './firebase.js';
import { createPartyManager, normalizePartyCode, tsToMillis } from './party.js';
import { createLibraryManager } from './library.js';
import { watchMaterialIcons } from './icons.js';
import { renderVisualizer, renderSpaceFullscreen, spawnSpaceSparkles, VIZ_MODES } from './visualizers.js';
import { renderDiscoCanvas } from './disco.js';
import {
  exportTrackAsFormat,
  exportVisualizerVideo,
  getSupportedAudioExportMime,
  getSupportedVideoExportMime,
} from './exporter.js';

const FULL_SONG_CACHE_KEY = 'opal_full_song_cache_v3';
const RECENT_SEARCH_KEY = 'opal_recent_searches_v1';

// All Opal visual modes (Full 3D Holo-Deck & Disco) are free for everyone!
export function isPremium() { return true; }
function syncPremiumPill() {}
function openPremiumModal() {}
window.__opalOpenPremium = () => {};
let _themeSnapTimer = 0;
function beginThemeSwitchSnap() {
  const root = document.documentElement;
  if (!root) return;
  root.classList.add('is-theme-switching');
  clearTimeout(_themeSnapTimer);
  _themeSnapTimer = window.setTimeout(() => {
    root.classList.remove('is-theme-switching');
  }, 90);
}

let _themePaintCache = null;
let _themePaintCacheMs = 0;
function invalidateThemePaintCache() {
  _themePaintCache = null;
  _themePaintCacheMs = 0;
}
function getCachedThemePaint(nowMs = performance.now()) {
  if (_themePaintCache && (nowMs - _themePaintCacheMs) < 2000) return _themePaintCache;
  const styles = getComputedStyle(document.documentElement);
  _themePaintCache = {
    primaryCol: styles.getPropertyValue('--md-primary').trim() || '#006972',
    accentCol: styles.getPropertyValue('--accent-b').trim() || '#4dd0e1',
    trackBg: styles.getPropertyValue('--divider').trim() || 'rgba(0,0,0,0.12)',
  };
  _themePaintCacheMs = nowMs;
  return _themePaintCache;
}

function detectBrowserEnvironment() {
  const root = document.documentElement;
  const ua = navigator.userAgent || '';
  const isGecko = /Firefox|Gecko\/\d+/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua);
  const isWebKit = /Safari/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua);
  const isLinux = /Linux/i.test(navigator.platform || '') || /X11|Wayland|Linux/i.test(ua);
  root.dataset.engine = isGecko ? 'gecko' : (isWebKit ? 'webkit' : 'chromium');
  if (isLinux && !/Android/i.test(ua)) root.dataset.os = 'linux';

  let isSoftware = false;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl', { failIfMajorPerformanceCaveat: false, powerPreference: 'low-power' });
    if (!gl) {
      isSoftware = true;
    } else {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      if (/swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render/i.test(rName)) isSoftware = true;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch { /* ignore */ }
  root.dataset.renderer = isSoftware ? 'software' : 'hw';

  // Pause non-essential decorative backdrop animations while scrolling for locked 60fps
  let scrollTimer = 0;
  window.addEventListener('scroll', () => {
    if (!document.body.classList.contains('is-scrolling')) document.body.classList.add('is-scrolling');
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => document.body.classList.remove('is-scrolling'), 140);
  }, { passive: true });
  return { isGecko, isWebKit, isLinux, isSoftware };
}
const _browserEnv = detectBrowserEnvironment();

function detectDefaultGfxTier() {
  try {
    const saved = localStorage.getItem('opal_gfx_tier');
    if (saved === 'low' || saved === 'med' || saved === 'full') return saved;
  } catch { /* ignore */ }
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 'low';
  } catch { /* ignore */ }
  const isSmallOrMobile = window.innerWidth <= 820 || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');
  const lowCores = typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 4;
  const lowMem = typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 4;
  if (_browserEnv.isSoftware || isSmallOrMobile || lowCores || lowMem) return 'med';
  return 'full';
}

function loadPersistentFullSongCache() {
  const map = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(FULL_SONG_CACHE_KEY) || '{}');
    if (raw && typeof raw === 'object') {
      Object.entries(raw).forEach(([k, v]) => {
        if (v && v.youtubeId) map.set(k, v);
      });
    }
  } catch { /* ignore */ }
  return map;
}

function persistFullSongCache(map) {
  try {
    const entries = Array.from(map.entries()).slice(-100);
    localStorage.setItem(FULL_SONG_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* ignore */ }
}

// ---- Global State ----
const state = {
  tracks: [...ALL_INITIAL_TRACKS],
  localTracks: [],
  currentTrack: DEFAULT_TRACK,
  isPlaying: false,
  isLooping: false,
  volume: 0.78,
  muted: false,
  darkMode: true,
  rgbMode: true,
  gfxTier: detectDefaultGfxTier(),
  manualThemeLock: false,
  vizMode: 'bars',
  spaceVizMode: 'space',
  spacePointer: { x: 0, y: 0 },
  vizPointer: { x: 0, y: 0, active: false },
  playHistory: [],
  spaceOpen: false,
  spaceLayout: 'center', // 'center' | 'split' | 'minimal' | 'vinyl'
  stageMode: localStorage.getItem('opal_stage_mode_v1') || 'viz', // 'viz' | 'both' | 'lyrics'
  btnLayout: localStorage.getItem('opal_btn_layout_v1') || 'classic', // 'classic' | 'compact' | 'split'
  discoOpen: false,
  discoMode: localStorage.getItem('opal_disco_mode_v1') || 'aurora', // 'aurora' | 'prism' | 'pulse' | 'club' | 'halo'
  discoLyrics: localStorage.getItem('opal_disco_lyrics_v1') === 'on',
  discoPointer: { x: 0, y: 0 },
  discoIdleTimer: null,
  allGlass: localStorage.getItem('opal_all_glass_v1') === 'true',
  surfaceStyle: (() => {
    const saved = localStorage.getItem('opal_surface_style_v1');
    if (saved === '3d-glass' || saved === 'all-glass' || saved === 'flat') return saved;
    return localStorage.getItem('opal_all_glass_v1') === 'true' ? 'all-glass' : '3d-glass';
  })(),
  forYouTracks: [],
  forYouSeeds: null,
  localPlaylists: (() => {
    try {
      const arr = JSON.parse(localStorage.getItem('opal_local_playlists_v1') || '[]');
      return Array.isArray(arr) ? arr.filter((p) => p && p.id && p.name) : [];
    } catch { return []; }
  })(),
  currentArtistAlbums: [],
  artistAlbumsCache: new Map(),
  currentBubbleArtistKey: '',
  resumeCandidate: null,
  lastResumeSaveMs: 0,
  listen30Key: '',
  sessionTaste: { artists: {}, genres: {}, listenedKeys: new Set() },
  cinemaMode: false,
  cinemaMinimal: false,
  cinemaDrawerOpen: false,
  cinemaDrawerTab: 'search', // 'search' | 'upnext' | 'playlists'
  cinemaSearchResults: [],
  cinemaSearchBusy: false,
  cinemaSearchQuery: '',
  cinemaIdleTimer: null,
  upNextDismissedKey: '',
  upNextPreviewForced: false,
  upNextVisible: false,
  artPalette: ['#56d6e5', '#ff2bd6', '#00ff9d'],
  paletteCache: new Map(),
  lastPaletteUrl: '',
  syncNext: localStorage.getItem('opal_sync_next_v1') !== 'off',
  _syncNextTriggeredKey: '',
  _syncFadeInTimer: null,
  _lastVcSyncKey: '',
  randomPopupTrack: null,
  randomPopupTimer: null,
  randomPopupAutoHide: null,
  queueFilter: '',
  filter: 'all',
  activeGenre: 'All',
  searchQuery: '',
  searchTab: 'songs', // 'songs' | 'albums' | 'yt-audio' | 'yt-video' | 'library'
  searchFocused: false,
  trendingTracks: [],
  trendingAlbums: [],
  latestAlbums: [],
  bubbleCycleOffset: 0,
  bubbleCycleTimer: null,
  chartCountry: localStorage.getItem('opal_chart_country_v1') || 'in',
  top100Tracks: [],
  top100Loading: false,
  top100UpdatedAt: '',
  top100Cache: new Map(),
  editorialPlaylists: [],
  partyAutoQueue: localStorage.getItem('opal_party_auto_q_v1') !== 'false',
  partyAutoBusy: false,
  lastPartyAutoKey: '',
  autoQueuedPartyKeys: new Set(),
  albumSearchResults: null,
  fullSearchResults: null,
  previewSearchResults: null,
  ytSearchResults: null,
  ytAudioResults: null,
  ytVideoResults: null,
  ytAudioRefined: false,
  ytSearchConfigured: true,
  ytQuotaExhausted: false,
  ytSearchBusy: false,
  ytSearchError: '',
  ytSessionKey: '',
  ytFailedIds: new Set(),
  fallbackTriedKeys: new Set(),
  activeView: 'listen',
  sideTab: 'discover',
  ytViewMode: 'audio', // 'audio' | 'video'
  fullSongCache: loadPersistentFullSongCache(),
  localQueue: [...ALL_INITIAL_TRACKS.slice(1, 14)],
  queueUserEdited: false,
  autoRelatedQueue: true,
  relatedLabel: '',
  relatedQueueSeq: 0,
  lastVisibleTracks: [],
  lastFullList: [],
  pageSize: 24,
  currentPage: 1,
  ytNextPageToken: '',
  ytLoadingMore: false,
  artistProfile: null,
  activeAlbumTracks: [],
  lastBackdropSig: '',
  partyRoom: null,
  partyQueue: [],
  partyEvents: [],
  myRooms: [],
  savedTracks: [],
  playlists: [],
  user: null,
  seedHex: DEFAULT_TRACK.seedHex,
  wavePhase: 0,
  seenEventIds: new Set(),
  lastRemoteStateStamp: 0,
  syncTimer: null,
  isScrubbing: false,
  scrubFraction: 0,
  lastMediaPosUpdate: 0,
  lastDrawMs: 0,
  pipWindow: null,
  spaceIdleTimer: null,
};

// ---- DOM Helpers ----
const $ = (id) => document.getElementById(id);

function toast(msg) {
  const region = $('toast-region');
  if (!region) return;
  region.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  region.appendChild(el);
  window.clearTimeout(region._t);
  region._t = window.setTimeout(() => el.remove(), 2400);
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function safeHref(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.toString() : '#';
  } catch {
    return '#';
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---- Liquid Glass Shader & Material You Theme Engine ----
const liquidBg = createLiquidGlassBackground($('liquid-bg'));

function applyGfxTier(tier, save = true, showUpsell = true) { if (tier === 'full' && !isPremium()) { if (showUpsell) openPremiumModal(); tier = 'med'; }
  const valid = (tier === 'low' || tier === 'med' || tier === 'full') ? tier : 'med';
  state.gfxTier = valid;
  document.documentElement.dataset.gfx = valid;
  if (save) {
    try { localStorage.setItem('opal_gfx_tier', valid); } catch { /* ignore */ }
  }
  document.querySelectorAll('.gfx-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.gfx === valid);
  });
  liquidBg.setActive(valid === 'full');
  if (valid !== 'low') renderArtworkBackdrop();
}

function updateQuotaBanner() {
  state.ytQuotaExhausted = false;
  const banner = $('yt-quota-banner');
  if (banner) banner.classList.add('hidden');
}

function applyMaterialTheme(hex, forceDark = state.darkMode, fromManual = false) {
  beginThemeSwitchSnap();
  state.seedHex = hex || '#00838F';
  state.darkMode = forceDark;
  if (fromManual) state.manualThemeLock = true;
  document.documentElement.dataset.theme = forceDark ? 'dark' : 'light';
  const pal = paletteForHex(state.seedHex);
  const mode = forceDark ? pal.dark : pal.light;
  const r = document.documentElement.style;
  r.setProperty('--md-primary', mode.primary);
  r.setProperty('--md-primary-container', mode.primaryContainer);
  r.setProperty('--md-secondary', mode.secondary);
  r.setProperty('--md-tertiary', mode.tertiary);
  r.setProperty('--accent-a', mode.accentA);
  r.setProperty('--accent-b', mode.accentB);
  r.setProperty('--accent-c', mode.accentC);
  liquidBg.setPalette(mode.accentA, mode.accentB, mode.accentC);
  liquidBg.setDark(forceDark);
  invalidateThemePaintCache();
  if ($('theme-toggle-icon')) $('theme-toggle-icon').textContent = forceDark ? 'light_mode' : 'dark_mode';
  const metaTheme = $('meta-theme-color');
  if (metaTheme) metaTheme.setAttribute('content', forceDark ? '#061014' : '#eef4f5');

  document.querySelectorAll('.palette-dot').forEach((dot) => {
    dot.classList.toggle('active', dot.dataset.hex.toLowerCase() === state.seedHex.toLowerCase());
  });
}

function initPaletteDots() {
  const wrap = $('palette-dots');
  if (!wrap) return;
  wrap.innerHTML = '';
  THEME_PRESETS.forEach((preset) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'palette-dot';
    btn.dataset.hex = preset.hex;
    btn.title = preset.name;
    btn.setAttribute('aria-label', `${preset.name} theme`);
    btn.style.background = `linear-gradient(135deg, ${preset.palette.light.accentB}, ${preset.palette.light.primary})`;
    btn.addEventListener('click', () => applyMaterialTheme(preset.hex, state.darkMode, true));
    wrap.appendChild(btn);
  });
}

// ---- Honest Live Audio Quality Metadata Helper ----
function getAudioQualityInfo(track) {
  if (!track) return { short: 'AUDIO', label: 'Audio', detail: 'Select a track to inspect audio quality', tier: 'standard' };
  if (track.source === 'local') {
    const ext = String(track.fileExt || track.formatLabel || track.album || 'AUDIO').toUpperCase().slice(0, 8);
    const isLossless = /^(WAV|AIFF|ALAC|PCM)$/.test(ext);
    const kbps = (track.fileSizeBytes && track.duration > 1) ? Math.round((track.fileSizeBytes * 8) / (track.duration * 1000)) : 0;
    return {
      short: kbps ? `${ext} ${kbps}k` : ext,
      label: `${ext}${kbps ? ` · ~${kbps} kbps` : ''}${isLossless ? ' Lossless' : ''}`,
      detail: `Local file on your device${track.sizeMb ? ` (${track.sizeMb} MB)` : ''} · zero re-compression`,
      tier: isLossless ? 'lossless' : (kbps >= 256 ? 'high' : 'standard'),
    };
  }
  if (track.source === 'studio') {
    return {
      short: 'WAV 48k',
      label: 'Studio · 48 kHz Lossless PCM',
      detail: 'Real-time synthesized master audio · instant .WAV / .AIFF lossless export',
      tier: 'lossless',
    };
  }
  if (track.source === 'stream') {
    return {
      short: 'MP3 320k',
      label: 'Full Stream · MP3 320 kbps',
      detail: 'High-bitrate full-length open stream via Audius',
      tier: 'high',
    };
  }
  if (track.source === 'youtube') {
    let qNote = 'Opus / AAC';
    try {
      const ytq = ytController?.player?.getPlaybackQuality?.();
      if (ytq && typeof ytq === 'string' && ytq !== 'unknown') {
        qNote = ytq.toUpperCase();
      }
    } catch { /* ignore */ }
    return {
      short: 'YT · Opus',
      label: `YouTube · ${qNote} (up to 256k audio)`,
      detail: 'Official YouTube IFrame adaptive audio/video stream ',
      tier: 'high',
    };
  }
  return {
    short: 'AAC 256k',
    label: 'AAC · 256 kbps (30s Preview)',
    detail: 'Catalog preview — tap Play Full Song for complete track audio',
    tier: 'preview',
  };
}

// ---- 3D Tilt Physics for Prism & Track Cards (skipped on Low/Med GFX for silky performance) ----
function attach3DTilt(el, glareEl = null, maxDeg = 11) {
  el.addEventListener('pointermove', (e) => {
    if (state.gfxTier !== 'full' || state.surfaceStyle === 'flat') return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / Math.max(rect.width, 1);
    const y = (e.clientY - rect.top) / Math.max(rect.height, 1);
    const ry = (x - 0.5) * 2 * maxDeg;
    const rx = -(y - 0.5) * 2 * maxDeg;
    el.style.transform = `perspective(950px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(1.018)`;
    if (glareEl) {
      glareEl.style.background = `radial-gradient(circle at ${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%, rgba(255,255,255,0.48) 0%, transparent 58%)`;
    }
  });
  el.addEventListener('pointerleave', () => {
    if (el.style.transform) el.style.transform = '';
  });
}

// Interactive 3D tilt + cursor-tracking radial specular spotlight (--mx / --my)
function attachInteractiveCardFX(el, maxDeg = 9) {
  if (!el) return;
  el.addEventListener('pointermove', (e) => {
    if (state.gfxTier === 'low' || state.surfaceStyle === 'flat') return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    if (state.gfxTier === 'full') {
      const ry = (x - 0.5) * 2 * maxDeg;
      const rx = -(y - 0.5) * 2 * maxDeg;
      el.style.transform = `perspective(920px) translateY(-5px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(1.024)`;
    }
  });
  el.addEventListener('pointerleave', () => {
    if (el.style.transform) el.style.transform = '';
  });
}

// ---- Audio Engine & YouTube Controller ----
async function tryPlayYouTubeAlternate(failedTrack, failedCode) {
  if (!failedTrack || failedTrack.source !== 'youtube') return false;
  if (failedTrack.youtubeId) state.ytFailedIds.add(failedTrack.youtubeId);
  if (state.ytFailedIds.size > 40) state.ytFailedIds.clear();

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();
  const titleWords = norm(failedTrack.title).split(/\s+/).filter((w) => w.length > 2);
  const pools = [
    ...(state.ytSearchResults || []),
    ...(getCachedYouTubeSearch(`${failedTrack.title} ${failedTrack.artist}`, true)?.results || []).map((item) => buildYtTrackObj(item)),
  ];
  const alt = pools.find((cand) => {
    if (!cand?.youtubeId || state.ytFailedIds.has(cand.youtubeId) || cand.isShort || cand.isNonMusicVideo) return false;
    const hay = norm(`${cand.title} ${cand.artist}`);
    return titleWords.length > 0 && titleWords.filter((w) => hay.includes(w)).length >= Math.max(1, Math.ceil(titleWords.length * 0.5));
  });
  if (alt) {
    toast(`Uploader blocked embed (code ${failedCode}) — switching to playable version…`);
    playTrack({ ...alt, cover: failedTrack.preserveAlbumArt ? failedTrack.cover : alt.cover, preserveAlbumArt: failedTrack.preserveAlbumArt }, { startAt: 0, autoPlay: true, keepQueue: true, skipHistory: true });
    return true;
  }
  return false;
}

const audioEngine = createAudioEngine({
  onEnded: () => handleTrackEnded(),
  onStateChange: (isNowPlaying) => {
    if (state.currentTrack?.source === 'youtube') return;
    state.isPlaying = isNowPlaying;
    updateTransportUI();
    syncMediaSession();
  },
  onError: (msg, failedTrack, code) => {
    if (!failedTrack || failedTrack.source === 'local') {
      toast(msg);
      return;
    }
    if (state.fallbackTriedKeys.has(failedTrack.trackKey)) {
      toast(`Could not stream "${failedTrack.title}". Skipping to next track…`);
      playNext();
      return;
    }
    state.fallbackTriedKeys.add(failedTrack.trackKey);
    if (failedTrack.source === 'stream' || failedTrack.source === 'preview') {
      toast(`Stream hiccup for "${failedTrack.title}" — finding playable version…`);
      playFullSongForPreview(failedTrack, { keepQueue: true, fallbackOnly: true });
    } else {
      toast(msg || `Stream unavailable (code ${code || 0}).`);
    }
  },
});

const ytController = createYouTubeController('yt-player-host', {
  onStateChange: (ytState) => {
    if (state.currentTrack?.source !== 'youtube') return;
    if (ytState === 1) {
      state.isPlaying = true;
      updateTransportUI();
      syncMediaSession();
    } else if (ytState === 2) {
      state.isPlaying = false;
      updateTransportUI();
      syncMediaSession();
    } else if (ytState === 0) {
      handleTrackEnded();
    }
  },
  onError: async (code) => {
    const cur = state.currentTrack;
    if (cur?.source === 'youtube' && (code === 101 || code === 150 || code === 100 || code === 5)) {
      const switched = await tryPlayYouTubeAlternate(cur, code);
      if (switched) return;
    }
    const msg = (code === 101 || code === 150)
      ? 'This uploader disables embedded playback on external sites (YouTube code ' + code + '). Try Watch on YouTube or pick another version.'
      : `YouTube stream unavailable here (code ${code}). Try another song or open directly on YouTube.`;
    toast(msg);
    state.isPlaying = false;
    updateTransportUI();
  },
});

// ---- Media Session API (Lock Screen & Headset Controls) ----
function syncMediaSession() {
  if (!('mediaSession' in navigator) || !state.currentTrack) return;
  const t = state.currentTrack;
  try {
    const artSrc = safeHref(new URL(safeCover(t), window.location.origin).toString());
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title || 'Opal Track',
      artist: t.artist || 'Opal Music',
      album: t.album || (t.source === 'youtube' ? 'YouTube' : 'Opal Studio'),
      artwork: [
        { src: artSrc, sizes: '512x512', type: 'image/jpeg' },
      ],
    });
    navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
  } catch {
    // Ignore unsupported artwork shapes
  }
}

function initMediaSessionHandlers() {
  if (!('mediaSession' in navigator)) return;
  const safeSet = (action, fn) => {
    try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported */ }
  };
  safeSet('play', () => {
    if (!state.isPlaying) {
      if (getCurrentPosition() > 0.2) resumeCurrent();
      else playTrack(state.currentTrack);
    }
  });
  safeSet('pause', () => {
    if (state.isPlaying) pauseCurrent();
  });
  safeSet('previoustrack', playPrev);
  safeSet('nexttrack', playNext);
  safeSet('seekbackward', (details) => seekCurrent(Math.max(0, getCurrentPosition() - (details.seekOffset || 10))));
  safeSet('seekforward', (details) => seekCurrent(getCurrentPosition() + (details.seekOffset || 10)));
  safeSet('seekto', (details) => {
    if (typeof details.seekTime === 'number') seekCurrent(details.seekTime);
  });
}

function getCurrentPosition() {
  if (state.currentTrack?.source === 'youtube') return ytController.getCurrentTime();
  return audioEngine.getPosition();
}

function getCurrentDuration() {
  if (state.currentTrack?.source === 'youtube') {
    if (state.currentTrack.isLive) return 0;
    return ytController.getDuration() || state.currentTrack.duration || 0;
  }
  return audioEngine.getDuration() || state.currentTrack?.duration || 0;
}

// ---- Party & Library Managers ----
const partyManager = createPartyManager({
  onRoomUpdate: (room) => {
    state.partyRoom = room;
    renderPartyPanel();
    renderQueue();
    if (!room) return;
    const remoteStamp = tsToMillis(room.stateUpdatedAt);
    if (room.updatedBy && room.updatedBy !== auth.currentUser?.uid && remoteStamp > state.lastRemoteStateStamp) {
      state.lastRemoteStateStamp = remoteStamp;
      applyRemotePlaybackState(room);
    }
  },
  onQueueUpdate: (queue) => {
    state.partyQueue = queue;
    renderQueue();
  },
  onEvents: (events) => {
    const isInitial = state.seenEventIds.size === 0 && events.length > 0;
    events.forEach((ev) => {
      if (!state.seenEventIds.has(ev.id)) {
        state.seenEventIds.add(ev.id);
        if (!isInitial && ev.kind === 'reaction') {
          spawnEmojiBurst(ev.value);
        } else if (!isInitial && ev.kind === 'chat' && /BEAT DROP/i.test(String(ev.value || ''))) {
          runBeatDropCountdown();
        }
      }
    });
    state.partyEvents = events;
    renderPartyMessages();
  },
  onMyRooms: (rooms) => {
    state.myRooms = rooms;
    renderMyParties();
  },
});

const libraryManager = createLibraryManager({
  onSavedChange: (list) => {
    state.savedTracks = list;
    updateLikeUI();
    if (state.activeView === 'library') renderLibraryView();
  },
  onPlaylistsChange: (list) => {
    state.playlists = list;
    if (state.activeView === 'library') renderLibraryView();
  },
});

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  const res = await signInWithGoogle();
  if (res.user) {
    toast(`Signed in as ${res.user.displayName || res.user.email}`);
    return res.user;
  }
  if (res.needsExternalOpen) {
    $('auth-fallback-link').href = standaloneUrl.toString();
    $('auth-fallback-banner').classList.remove('hidden');
  } else if (res.error) {
    toast('Sign-in was cancelled.');
  }
  return null;
}

function hydrateTrack(trackLike) {
  if (!trackLike) return DEFAULT_TRACK;
  const studio = STUDIO_TRACKS.find((t) => t.trackKey === trackLike.trackKey);
  if (studio) return studio;
  const curated = state.tracks.find((t) => t.trackKey === trackLike.trackKey);
  if (curated) return curated;
  return {
    id: trackLike.trackKey || `yt-${trackLike.youtubeId}`,
    trackKey: trackLike.trackKey || `yt-${trackLike.youtubeId}`,
    source: trackLike.source || 'youtube',
    youtubeId: trackLike.youtubeId || '',
    title: trackLike.title || 'Shared Track',
    artist: trackLike.artist || 'YouTube',
    cover: trackLike.cover || '/assets/ocean-glass.jpg',
    ytThumb: trackLike.source === 'youtube' ? trackLike.cover : undefined,
    duration: Number(trackLike.duration) || 0,
    isLive: Boolean(trackLike.isLive),
    bpm: Number(trackLike.bpm) || 84,
    seedHex: trackLike.seedHex || '#00838F',
  };
}

function applyRemotePlaybackState(room) {
  if (!room?.currentTrack) return;
  const targetTrack = hydrateTrack(room.currentTrack);
  const stamp = tsToMillis(room.stateUpdatedAt);
  const elapsed = room.isPlaying ? Math.max(0, (Date.now() - stamp) / 1000) : 0;
  const targetPos = Math.max(0, (room.positionSec || 0) + elapsed);

  const badge = $('sync-status-badge');
  badge.classList.remove('hidden');
  $('sync-status-text').textContent = `Synced · ${room.code}`;

  const changedTrack = targetTrack.trackKey !== state.currentTrack?.trackKey;
  if (changedTrack) {
    playTrack(targetTrack, { startAt: targetPos, autoPlay: room.isPlaying, fromRemote: true });
  } else if (room.isPlaying && !state.isPlaying) {
    resumeCurrent({ fromRemote: true });
    if (Math.abs(getCurrentPosition() - targetPos) > 2.4 && !targetTrack.isLive) {
      seekCurrent(targetPos, { fromRemote: true });
    }
  } else if (!room.isPlaying && state.isPlaying) {
    pauseCurrent({ fromRemote: true });
  } else if (room.isPlaying && !targetTrack.isLive && Math.abs(getCurrentPosition() - targetPos) > 2.8) {
    seekCurrent(targetPos, { fromRemote: true });
  }
}

async function broadcastIfInParty(posOverride = null) {
  if (!state.partyRoom || !auth.currentUser) return;
  const pos = posOverride !== null ? posOverride : getCurrentPosition();
  try {
    await partyManager.syncPlayback({
      currentTrack: state.currentTrack,
      isPlaying: state.isPlaying,
      positionSec: pos,
    });
  } catch (err) {
    console.warn('Party sync skipped:', err.message);
  }
}

// ---- Playback Router ----
// ---- Local Taste Profile Engine & Official 1200x1200 Album Art Enricher ----
const TASTE_KEY = 'opal_taste_v1';
const ART_CACHE_KEY = 'opal_art_cache_v1';
const ART_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

let tasteCache = null;
function loadTasteProfile() {
  if (tasteCache) return tasteCache;
  try {
    const raw = JSON.parse(localStorage.getItem(TASTE_KEY) || '{}');
    tasteCache = {
      artists: raw?.artists && typeof raw.artists === 'object' ? raw.artists : {},
      genres: raw?.genres && typeof raw.genres === 'object' ? raw.genres : {},
      skips: raw?.skips && typeof raw.skips === 'object' ? raw.skips : {},
      recent: Array.isArray(raw?.recent) ? raw.recent.slice(0, 40) : [],
    };
  } catch {
    tasteCache = { artists: {}, genres: {}, skips: {}, recent: [] };
  }
  return tasteCache;
}

function saveTasteProfile() {
  if (!tasteCache) return;
  try {
    // Keep maps bounded so localStorage stays tiny
    const trimMap = (obj, max) => {
      const entries = Object.entries(obj || {});
      if (entries.length <= max) return obj;
      entries.sort((a, b) => (Number(b[1]?.at || b[1]) || 0) - (Number(a[1]?.at || a[1]) || 0));
      return Object.fromEntries(entries.slice(0, max));
    };
    tasteCache.artists = trimMap(tasteCache.artists, 60);
    tasteCache.genres = trimMap(tasteCache.genres, 30);
    tasteCache.skips = trimMap(tasteCache.skips, 50);
    tasteCache.recent = (tasteCache.recent || []).slice(0, 40);
    localStorage.setItem(TASTE_KEY, JSON.stringify(tasteCache));
  } catch { /* ignore storage quota */ }
}

function primaryArtistKey(artist) {
  return String(artist || '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\/)\s*/i)[0]
    .trim()
    .toLowerCase();
}

function recordTrackTaste(track, action = 'play') {
  if (!track || !track.trackKey) return;
  const p = loadTasteProfile();
  const aKey = primaryArtistKey(track.artist);
  const gKey = String(track.genre || '').toLowerCase().trim();
  const now = Date.now();
  const isGenericGenre = !gKey || /^(all|youtube|audio|music video|local file|live radio|music|single|open stream)$/.test(gKey);
  const sess = state.sessionTaste || { artists: {}, genres: {}, listenedKeys: new Set() };
  state.sessionTaste = sess;

  if (action === 'skip') {
    p.skips[track.trackKey] = { at: now, artist: aKey };
    if (aKey && p.artists[aKey]) p.artists[aKey] = Math.max(0, Number(p.artists[aKey]) - 1.2);
    if (aKey) sess.artists[aKey] = Math.max(-3, (Number(sess.artists[aKey]) || 0) - 1.5);
  } else {
    const boost = action === 'like' ? 4 : (action === 'complete' ? 3 : (action === 'listen30s' ? 1.5 : 1));
    if (aKey && aKey.length > 1) {
      p.artists[aKey] = (Number(p.artists[aKey]) || 0) + boost;
      sess.artists[aKey] = (Number(sess.artists[aKey]) || 0) + boost;
    }
    if (!isGenericGenre) {
      p.genres[gKey] = (Number(p.genres[gKey]) || 0) + boost;
      sess.genres[gKey] = (Number(sess.genres[gKey]) || 0) + boost;
    }
    sess.listenedKeys.add(track.trackKey);
    p.recent = [track.trackKey, ...p.recent.filter((k) => k !== track.trackKey)].slice(0, 40);
  }
  saveTasteProfile();
}

const RESUME_STATE_KEY = 'opal_resume_state_v1';
const EXP_MODE_KEY = 'opal_experience_mode_v1';

function saveResumeState(force = false) {
  const now = Date.now();
  if (!force && now - (state.lastResumeSaveMs || 0) < 2800) return;
  const t = state.currentTrack;
  if (!t || !t.trackKey || t.source === 'local') return; // local files require re-hydrating Blob handle
  const pos = t.isLive ? 0 : Math.max(0, Number(getCurrentPosition()) || 0);
  const dur = Math.max(0, Number(getCurrentDuration()) || Number(t.duration) || 0);
  if (!force && state.resumeCandidate && pos < 1 && t.trackKey === state.resumeCandidate.track?.trackKey) return;
  state.lastResumeSaveMs = now;
  try {
    const payload = {
      track: sanitizeTrackForLocalPl(t),
      positionSec: Math.round(pos * 10) / 10,
      durationSec: Math.round(dur),
      ytViewMode: state.ytViewMode,
      savedAt: now,
    };
    localStorage.setItem(RESUME_STATE_KEY, JSON.stringify(payload));
  } catch { /* ignore storage limits */ }
}

function loadResumeState() {
  try {
    const raw = JSON.parse(localStorage.getItem(RESUME_STATE_KEY) || 'null');
    if (!raw?.track?.trackKey || !raw?.track?.title) return null;
    if (Date.now() - (Number(raw.savedAt) || 0) > 30 * 24 * 60 * 60 * 1000) return null;
    return raw;
  } catch {
    return null;
  }
}

function renderResumeBanner() {
  const el = $('resume-banner');
  if (!el) return;
  const rc = state.resumeCandidate;
  if (!rc?.track) {
    el.classList.add('hidden');
    return;
  }
  const t = rc.track;
  const pos = Math.max(0, Number(rc.positionSec) || 0);
  const dur = Math.max(0, Number(rc.durationSec) || Number(t.duration) || 0);
  const pct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : 0;
  if ($('resume-cover')) $('resume-cover').src = safeCover(t);
  if ($('resume-title')) $('resume-title').textContent = `${t.title} · ${t.artist}`;
  if ($('resume-time-label')) $('resume-time-label').textContent = pos > 2 ? `Resume ${formatTime(pos)}` : 'Resume';
  if ($('resume-progress-fill')) $('resume-progress-fill').style.width = `${pct}%`;
  el.classList.remove('hidden');
}

function dismissResumeBanner() {
  state.resumeCandidate = null;
  renderResumeBanner();
}

function upgradeArtUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  if (url.includes('mzstatic.com') || url.includes('apple.com')) {
    return url.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/i, '/1200x1200bb.$1');
  }
  return url;
}

let artCacheMem = null;
function loadArtCache() {
  if (artCacheMem) return artCacheMem;
  try {
    const raw = JSON.parse(localStorage.getItem(ART_CACHE_KEY) || '{}');
    artCacheMem = raw && typeof raw === 'object' ? raw : {};
  } catch {
    artCacheMem = {};
  }
  return artCacheMem;
}

function saveArtCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length > 180) {
    entries.sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
    artCacheMem = Object.fromEntries(entries.slice(0, 180));
  } else {
    artCacheMem = cache;
  }
  try {
    localStorage.setItem(ART_CACHE_KEY, JSON.stringify(artCacheMem));
  } catch { /* ignore */ }
}

const inFlightArt = new Set();
async function enrichTrackArtwork(track) {
  if (!track || !track.trackKey || track.source === 'studio' || track.source === 'local') return;
  if (track.preserveAlbumArt && track.cover && track.cover.includes('1200x1200')) return;
  if (track.cover && track.cover.includes('mzstatic.com')) return;
  if (track.source !== 'youtube' && track.cover && !track.cover.includes('i.ytimg.com')) return;

  const key = `${String(track.title || '').toLowerCase()}|${primaryArtistKey(track.artist)}`;
  if (!key || key === '|' || inFlightArt.has(key)) return;

  const cache = loadArtCache();
  const cached = cache[key];
  if (cached && Date.now() - (cached.at || 0) < ART_CACHE_TTL_MS) {
    if (cached.found && cached.cover && state.currentTrack?.trackKey === track.trackKey) {
      track.cover = upgradeArtUrl(cached.cover);
      track.preserveAlbumArt = true;
      if (cached.album && (!track.album || /youtube|single/i.test(track.album))) track.album = cached.album;
      if (cached.genre && (!track.genre || /youtube|audio|music video/i.test(track.genre))) track.genre = cached.genre;
      if (cached.releaseYear && !track.releaseYear) track.releaseYear = cached.releaseYear;
      updateHeroUI();
    }
    return;
  }

  inFlightArt.add(key);
  try {
    const qs = new URLSearchParams({ title: track.title || '', artist: track.artist || '' });
    const res = await fetch(`/api/artwork?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    cache[key] = { ...data, at: Date.now() };
    saveArtCache(cache);
    if (data?.found && data.cover && state.currentTrack?.trackKey === track.trackKey) {
      track.cover = upgradeArtUrl(data.cover);
      track.preserveAlbumArt = true;
      if (data.album && (!track.album || /youtube|single/i.test(track.album))) track.album = data.album;
      if (data.genre && (!track.genre || /youtube|audio|music video/i.test(track.genre))) track.genre = data.genre;
      if (data.releaseYear && !track.releaseYear) track.releaseYear = data.releaseYear;
      updateHeroUI();
    }
  } catch {
    // Keep YouTube thumbnail on network error.
  } finally {
    inFlightArt.delete(key);
  }
}

// ---- Live Synced Rolling Topbar Lyrics Engine (LRCLIB open API + 14-day local cache) ----
const LYRICS_CACHE_KEY = 'opal_lyrics_cache_v1';
const LYRICS_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

let lyricsCacheMem = null;
function loadLyricsCache() {
  if (lyricsCacheMem) return lyricsCacheMem;
  try {
    const raw = JSON.parse(localStorage.getItem(LYRICS_CACHE_KEY) || '{}');
    lyricsCacheMem = raw && typeof raw === 'object' ? raw : {};
  } catch {
    lyricsCacheMem = {};
  }
  return lyricsCacheMem;
}

function saveLyricsCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length > 100) {
    entries.sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
    lyricsCacheMem = Object.fromEntries(entries.slice(0, 100));
  } else {
    lyricsCacheMem = cache;
  }
  try {
    localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(lyricsCacheMem));
  } catch { /* ignore storage quota */ }
}

let activeLyrics = { key: '', found: false, synced: false, lines: [], plainLines: [], activeIdx: -99, lastMode: '' };
let lyricsReqSeq = 0;

function getTopbarStatusLabel(track = state.currentTrack) {
  if (track?.isLive) return 'Live Radio';
  if (activeLyrics.key && activeLyrics.key === track?.trackKey && activeLyrics.found) {
    return activeLyrics.synced ? (state.isPlaying ? 'Live Lyrics' : 'Lyrics') : 'Lyrics';
  }
  return state.isPlaying ? 'Now Playing' : 'Paused';
}

function renderTopbarLyricRibbon(curText, nextText, { roll = false, animateSwap = false, rollSec = 18 } = {}) {
  const trackEl = $('topbar-np-lyric-track');
  const curEl = $('topbar-np-lyric-cur');
  const nextEl = $('topbar-np-lyric-next');
  const cloneEl = $('topbar-np-lyric-clone');
  const vpEl = $('topbar-np-lyric-viewport');
  if ($('disco-lyric-line')) $('disco-lyric-line').textContent = curText || '';
  if (!trackEl || !curEl || !nextEl || !cloneEl) return;

  const sepEl = trackEl.querySelector('.topbar-np-lyric-sep');
  curEl.textContent = curText || '';
  if ($('disco-lyric-line')) $('disco-lyric-line').textContent = curText || '';
  nextEl.textContent = nextText || '';
  if (sepEl) sepEl.style.display = nextText ? '' : 'none';
  nextEl.style.display = nextText ? '' : 'none';

  const groupHtml = nextText
    ? `<span class="topbar-np-lyric-cur">${escapeHtml(curText)}</span><span class="topbar-np-lyric-sep" aria-hidden="true">·</span><span class="topbar-np-lyric-next">${escapeHtml(nextText)}</span>`
    : `<span class="topbar-np-lyric-cur">${escapeHtml(curText)}</span>`;
  cloneEl.innerHTML = groupHtml;

  const autoOverflowRoll = !roll && vpEl && trackEl.firstElementChild && (trackEl.firstElementChild.scrollWidth > vpEl.clientWidth + 12);
  const shouldRoll = (roll || autoOverflowRoll) && state.gfxTier !== 'low';
  trackEl.classList.toggle('is-rolling', shouldRoll);
  if (shouldRoll) {
    const charLen = (curText.length + (nextText ? nextText.length : 0));
    const dur = Math.max(12, Math.min(38, rollSec || Math.round(charLen * 0.22)));
    trackEl.style.setProperty('--lyric-dur', `${dur}s`);
  }

  if (animateSwap && !shouldRoll && state.gfxTier !== 'low' && !document.hidden) {
    trackEl.classList.remove('lyric-swap');
    void trackEl.offsetWidth;
    trackEl.classList.add('lyric-swap');
  } else if (shouldRoll) {
    trackEl.classList.remove('lyric-swap');
  }
}

function renderStageLyricsPanels() {
  const panels = [$('hero-lyrics-panel'), $('space-lyrics-panel')].filter(Boolean);
  if (!panels.length) return;
  const track = state.currentTrack;
  const hasSynced = activeLyrics.found && activeLyrics.key === track?.trackKey && activeLyrics.synced && activeLyrics.lines.length > 0;
  const hasPlain = activeLyrics.found && activeLyrics.key === track?.trackKey && !hasSynced && activeLyrics.plainLines.length > 0;

  let html = '';
  if (hasSynced) {
    html = activeLyrics.lines.map((l, i) => (
      `<button type="button" class="stage-lyric-line" data-lyric-idx="${i}" data-lyric-t="${l.t}">${escapeHtml(l.text)}</button>`
    )).join('');
  } else if (hasPlain) {
    html = activeLyrics.plainLines.map((txt, i) => (
      `<p class="stage-lyric-line plain" data-lyric-idx="${i}">${escapeHtml(txt)}</p>`
    )).join('');
  } else {
    html = `<p class="lyric-empty">${track?.isLive ? 'Live radio stream — no synced lyrics.' : 'No synced lyrics found for this track.'}</p>`;
  }

  panels.forEach((panel) => {
    panel.innerHTML = html;
    if (hasSynced) {
      panel.querySelectorAll('[data-lyric-t]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sec = Number(btn.dataset.lyricT);
          if (Number.isFinite(sec)) seekCurrent(sec);
        });
      });
    }
  });
}

function syncStageLyricsActiveLine(activeIdx, { scroll = true } = {}) {
  const panels = [$('hero-lyrics-panel'), $('space-lyrics-panel')].filter(Boolean);
  panels.forEach((panel) => {
    if (!panel.offsetParent && panel.id !== 'space-lyrics-panel') return;
    if (panel.id === 'space-lyrics-panel' && !state.spaceOpen) return;
    panel.querySelectorAll('.stage-lyric-line.is-active, .stage-lyric-line.is-past').forEach((el) => {
      el.classList.remove('is-active', 'is-past');
    });
    if (activeIdx < 0) return;
    const target = panel.querySelector(`[data-lyric-idx="${activeIdx}"]`);
    if (!target) return;
    target.classList.add('is-active');
    let prev = target.previousElementSibling;
    let steps = 0;
    while (prev && steps < 4) {
      prev.classList.add('is-past');
      prev = prev.previousElementSibling;
      steps++;
    }
    if (scroll) {
      const top = Math.max(0, target.offsetTop - panel.clientHeight * 0.36 + target.clientHeight / 2);
      panel.scrollTo({ top, behavior: state.gfxTier === 'low' ? 'auto' : 'smooth' });
    }
  });
}

function syncTopbarLyrics(pos = 0, dur = 0, force = false) {
  const track = state.currentTrack;
  if (!track) return;

  if (!activeLyrics.found || activeLyrics.key !== track.trackKey) {
    if (force) {
      const subParts = [track.album, track.genre].filter(Boolean).join(' · ') || 'Opal';
      renderTopbarLyricRibbon(`${track.title} · ${track.artist}`, subParts, { roll: true, rollSec: 22 });
      activeLyrics.activeIdx = -1;
      renderStageLyricsPanels();
    }
    return;
  }

  if (activeLyrics.synced && activeLyrics.lines.length > 0) {
    const lines = activeLyrics.lines;
    const leadPos = pos + 0.18;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].t <= leadPos) idx = i;
      else break;
    }
    const modeTag = state.isPlaying ? 'play' : 'pause';
    if (!force && idx === activeLyrics.activeIdx && modeTag === activeLyrics.lastMode) return;
    activeLyrics.activeIdx = idx;
    activeLyrics.lastMode = modeTag;
    syncStageLyricsActiveLine(idx, { scroll: true });

    if (idx < 0) {
      const preview = lines.slice(0, 3).map((l) => l.text).join('  ·  ');
      renderTopbarLyricRibbon(track.title, preview, { roll: true, rollSec: 22 });
      return;
    }
    const cur = lines[idx].text;
    const next = lines[idx + 1]?.text || lines[0]?.text || '';
    const third = !state.isPlaying ? (lines[idx + 2]?.text || '') : '';
    const nextLabel = third ? `${next}  ·  ${third}` : next;
    renderTopbarLyricRibbon(cur, nextLabel, {
      roll: !state.isPlaying,
      animateSwap: state.isPlaying && !force,
    });
    return;
  }

  if (activeLyrics.plainLines.length > 0) {
    const total = activeLyrics.plainLines.length;
    const frac = dur > 0 ? Math.max(0, Math.min(0.99, pos / dur)) : 0;
    const idx = Math.floor(frac * total);
    const modeTag = state.isPlaying ? 'play' : 'pause';
    if (!force && idx === activeLyrics.activeIdx && modeTag === activeLyrics.lastMode) return;
    activeLyrics.activeIdx = idx;
    activeLyrics.lastMode = modeTag;
    syncStageLyricsActiveLine(idx, { scroll: true });
    const chunk = activeLyrics.plainLines.slice(idx, idx + 3);
    renderTopbarLyricRibbon(chunk[0] || track.title, chunk.slice(1).join('  ·  '), {
      roll: true,
      rollSec: 22,
    });
  }
}

async function loadTrackLyrics(track) {
  if (!track || !track.trackKey) return;
  const seq = ++lyricsReqSeq;
  if (track.source === 'studio' || track.source === 'local' || track.isLive) {
    activeLyrics = { key: track.trackKey, found: false, synced: false, lines: [], plainLines: [], activeIdx: -99, lastMode: '' };
    syncTopbarLyrics(getCurrentPosition(), getCurrentDuration(), true);
    renderStageLyricsPanels();
    return;
  }

  const cKey = `${String(track.title || '').toLowerCase()}|${primaryArtistKey(track.artist)}`;
  const cache = loadLyricsCache();
  const cached = cache[cKey];
  if (cached && Date.now() - (cached.at || 0) < LYRICS_CACHE_TTL_MS) {
    activeLyrics = {
      key: track.trackKey,
      found: Boolean(cached.found),
      synced: Boolean(cached.synced),
      lines: Array.isArray(cached.lines) ? cached.lines : [],
      plainLines: Array.isArray(cached.plainLines) ? cached.plainLines : [],
      activeIdx: -99,
      lastMode: '',
    };
    renderStageLyricsPanels();
    syncTopbarLyrics(getCurrentPosition(), getCurrentDuration(), true);
    return;
  }

  activeLyrics = { key: track.trackKey, found: false, synced: false, lines: [], plainLines: [], activeIdx: -99, lastMode: '' };
  renderTopbarLyricRibbon(`${track.title} · ${track.artist}`, 'Finding synced lyrics…', { roll: true, rollSec: 20 });
  renderStageLyricsPanels();

  try {
    const qs = new URLSearchParams({
      title: track.title || '',
      artist: track.artist || '',
      album: track.album || '',
      duration: String(Math.round(track.fullDuration || track.duration || 0)),
      ...(track.youtubeId ? { youtubeId: track.youtubeId } : {}),
    });
    const res = await fetch(`/api/lyrics?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (seq !== lyricsReqSeq || state.currentTrack?.trackKey !== track.trackKey) return;
    cache[cKey] = {
      found: Boolean(data?.found),
      synced: Boolean(data?.synced),
      lines: Array.isArray(data?.lines) ? data.lines : [],
      plainLines: Array.isArray(data?.plainLines) ? data.plainLines : [],
      at: Date.now(),
    };
    saveLyricsCache(cache);
    activeLyrics = {
      key: track.trackKey,
      found: Boolean(data?.found),
      synced: Boolean(data?.synced),
      lines: Array.isArray(data?.lines) ? data.lines : [],
      plainLines: Array.isArray(data?.plainLines) ? data.plainLines : [],
      activeIdx: -99,
      lastMode: '',
    };
    renderStageLyricsPanels();
    syncTopbarLyrics(getCurrentPosition(), getCurrentDuration(), true);
  } catch {
    if (seq === lyricsReqSeq) {
      renderStageLyricsPanels();
      syncTopbarLyrics(getCurrentPosition(), getCurrentDuration(), true);
    }
  }
}

async function playTrack(track, { startAt = 0, autoPlay = true, fromRemote = false, keepQueue = false, isHistoryBack = false, skipHistory = false, keepResumeBanner = false } = {}) {
  if (!track) return;
  if (!fromRemote && track.source === 'preview' && autoPlay && !state.partyRoom) {
    return playFullSongForPreview(track, { keepQueue });
  }
  if (!fromRemote && track.source === 'youtube' && autoPlay && Number(track.duration) > 0 && Number(track.duration) < MIN_FULL_SONG_SEC && (state.localQueue.length > 0)) {
    toast(`Skipped short clip "${track.title}"`);
    return playNext({ fromEnded: true });
  }
  const prevTrack = state.currentTrack;
  const isNewSong = track?.trackKey !== prevTrack?.trackKey;
  const prevArtistKey = primaryArtistKey(prevTrack?.artist);
  const nextArtistKey = primaryArtistKey(track?.artist);
  const isNewArtist = !prevArtistKey || prevArtistKey !== nextArtistKey;

  if (isNewSong && !isHistoryBack && !skipHistory && prevTrack) {
    const lastHist = state.playHistory[state.playHistory.length - 1];
    if (!lastHist || lastHist.trackKey !== prevTrack.trackKey) {
      state.playHistory.push(prevTrack);
      if (state.playHistory.length > 60) state.playHistory.shift();
    }
  }
  state.currentTrack = track;
  state.isPlaying = Boolean(autoPlay);
  if (!keepResumeBanner && autoPlay) dismissResumeBanner();
  if (isNewSong) {
    state.upNextDismissedKey = '';
    state.upNextPreviewForced = false;
    state.listen30Key = '';
    hideUpNext3DCard();
  }
  if (isNewArtist) {
    state.bubbleCycleOffset = 0;
    state.currentBubbleArtistKey = nextArtistKey;
    const cachedAlbums = nextArtistKey ? state.artistAlbumsCache.get(nextArtistKey) : null;
    state.currentArtistAlbums = Array.isArray(cachedAlbums) ? cachedAlbums : [];
    renderArtworkBackdrop({ crossfade: true });
  }
  applyMaterialTheme(track.seedHex || '#00838F');
  updateHeroUI();
  renderTrackGrid();
  updateLikeUI();
  enrichTrackArtwork(track);
  if (isNewSong) loadForYouPicks();
  if (isNewSong || activeLyrics.key !== track.trackKey) {
    loadTrackLyrics(track);
  } else {
    syncTopbarLyrics(startAt, track.duration || 0, true);
  }

  let fetchedRelated = false;
  if (!fromRemote && !state.partyRoom && state.autoRelatedQueue && !keepQueue && isNewSong) {
    state.strictQueueContext = '';
    populateRelatedQueue(track);
    fetchedRelated = true;
  } else if (!fromRemote && !state.partyRoom && state.autoRelatedQueue && !state.strictQueueContext && !state.queueUserEdited && state.localQueue.length <= 2) {
    populateRelatedQueue(track, { appendOnly: true });
    fetchedRelated = true;
  } else if (!fromRemote && state.partyRoom && state.partyAutoQueue && isNewSong) {
    populatePartyRelatedQueue(track, { force: false, maxAdd: 5 });
  }
  // Always update floating circle bubbles to the new artist even when keepQueue is true!
  if (!fetchedRelated && (isNewArtist || !state.currentArtistAlbums.length)) {
    loadArtistAlbumsBackdrop(track);
  }

  if (track.source === 'youtube') {
    audioEngine.stop();
    await ytController.loadAndPlay(track.youtubeId, startAt, autoPlay);
    ytController.setVolume(state.muted ? 0 : state.volume);
  } else if (track.source === 'local') {
    ytController.stop();
    if (autoPlay) audioEngine.playLocal(track, startAt);
    else audioEngine.stop();
    audioEngine.setVolume(state.muted ? 0 : state.volume);
  } else if (track.source === 'stream' || track.source === 'preview') {
    ytController.stop();
    if (autoPlay) audioEngine.playStream(track, startAt);
    else audioEngine.pause();
    audioEngine.setVolume(state.muted ? 0 : state.volume);
  } else {
    ytController.stop();
    if (autoPlay) audioEngine.playStudio(track, startAt);
    else audioEngine.pause();
    audioEngine.setVolume(state.muted ? 0 : state.volume);
  }

  updateTransportUI();
  syncCinemaUI();
  saveResumeState(true);
  if (!fromRemote && (track.source === 'youtube' || track.source === 'studio')) {
    broadcastIfInParty(startAt);
  }
}

function pauseCurrent({ fromRemote = false } = {}) {
  state.isPlaying = false;
  if (state.currentTrack?.source === 'youtube') ytController.pause();
  else audioEngine.pause();
  updateTransportUI();
  syncCinemaUI();
  saveResumeState(true);
  if (!fromRemote) broadcastIfInParty();
}

function resumeCurrent({ fromRemote = false } = {}) {
  state.isPlaying = true;
  dismissResumeBanner();
  if (state.currentTrack?.source === 'youtube') {
    ytController.play();
  } else if (state.currentTrack?.source === 'local') {
    audioEngine.playLocal(state.currentTrack, audioEngine.getPosition());
  } else if (state.currentTrack?.source === 'stream' || state.currentTrack?.source === 'preview') {
    audioEngine.playStream(state.currentTrack, audioEngine.getPosition());
  } else {
    audioEngine.playStudio(state.currentTrack, audioEngine.getPosition());
  }
  updateTransportUI();
  syncCinemaUI();
  if (!fromRemote) broadcastIfInParty();
}

function restoreUserVolume() {
  const target = state.muted ? 0 : Math.max(0, Math.min(1, state.volume));
  if (state._syncFadeInTimer) { window.clearInterval(state._syncFadeInTimer); state._syncFadeInTimer = null; }
  if (state.currentTrack?.source === 'youtube') ytController.setVolume(target);
  else audioEngine.setVolume(target);
}

function fadeInActiveVolume(durationMs = 1400) {
  if (state.muted) return;
  const target = Math.max(0, Math.min(1, state.volume));
  if (state._syncFadeInTimer) window.clearInterval(state._syncFadeInTimer);
  const start = performance.now();
  const setVol = (v) => {
    if (state.currentTrack?.source === 'youtube') ytController.setVolume(v);
    else audioEngine.setVolume(v);
  };
  setVol(Math.max(0.05, target * 0.3));
  state._syncFadeInTimer = window.setInterval(() => {
    const frac = Math.min(1, (performance.now() - start) / durationMs);
    const cur = target * (0.3 + 0.7 * frac);
    setVol(state.muted ? 0 : cur);
    if (frac >= 1) {
      window.clearInterval(state._syncFadeInTimer);
      state._syncFadeInTimer = null;
    }
  }, 110);
}

function seekCurrent(sec, { fromRemote = false } = {}) {
  if (state.currentTrack?.isLive) return;
  state._syncNextTriggeredKey = '';
  restoreUserVolume();
  if (state.currentTrack?.source === 'youtube') ytController.seek(sec);
  else audioEngine.seek(sec);
  saveResumeState(true);
  if (!fromRemote) broadcastIfInParty(sec);
}

function handleTrackEnded() {
  if (state.currentTrack) recordTrackTaste(state.currentTrack, 'complete');
  if (state.isLooping) {
    playTrack(state.currentTrack, { startAt: 0, autoPlay: true });
    return;
  }
  playNext({ fromEnded: true, syncBlend: Boolean(state.syncNext) });
}

function playNext(arg = {}) {
  const fromEnded = Boolean(arg && typeof arg === 'object' && arg.fromEnded === true);
  const syncBlend = Boolean(arg && typeof arg === 'object' && arg.syncBlend === true);
  state._syncNextTriggeredKey = '';
  if (!syncBlend) restoreUserVolume();
  if (!fromEnded && state.currentTrack && !state.currentTrack.isLive) {
    const pos = getCurrentPosition();
    if (pos > 0.5 && pos < 12) recordTrackTaste(state.currentTrack, 'skip');
    else if (pos >= 15) recordTrackTaste(state.currentTrack, 'play');
  }
  const queue = state.partyRoom ? state.partyQueue : state.localQueue;
  if (queue.length > 0) {
    const nextRaw = queue[0];
    if (state.partyRoom) {
      partyManager.removeFromPartyQueue(nextRaw.queueDocId).catch(() => {});
    } else {
      state.localQueue.shift();
      renderQueue();
    }
    const hydrated = hydrateTrack(nextRaw);
    if (!state.partyRoom && hydrated.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey) && (!state.ytQuotaExhausted || state.fullSongCache.has(hydrated.trackKey))) {
      playFullSongForPreview(hydrated, { keepQueue: true });
    } else {
      playTrack(hydrated, { startAt: 0, autoPlay: true, keepQueue: true });
    }
    if (syncBlend) window.setTimeout(() => fadeInActiveVolume(1400), 120);
    return;
  }
  if (fromEnded && state.strictQueueContext) {
    const label = state.relatedLabel || (state.strictQueueContext === 'album' ? 'album' : 'playlist');
    toast(`Finished ${label}`);
    return;
  }
  if (state.strictQueueContext) state.strictQueueContext = '';
  const pool = [...state.tracks, ...state.localTracks];
  const idx = pool.findIndex((t) => t.trackKey === state.currentTrack?.trackKey);
  const next = pool[(idx + 1) % pool.length];
  if (next) playTrack(next, { startAt: 0, autoPlay: true, keepQueue: true });
}

function playPrev() {
  if (getCurrentPosition() > 4 && !state.currentTrack?.isLive) {
    seekCurrent(0);
    return;
  }
  if (state.playHistory.length > 0) {
    const prev = state.playHistory.pop();
    if (prev) {
      // Put the current track right back at the front of Up Next so Next goes forward again cleanly.
      if (!state.partyRoom && state.currentTrack && state.currentTrack.trackKey !== prev.trackKey) {
        state.localQueue = state.localQueue.filter((q) => q && q.trackKey !== state.currentTrack.trackKey);
        state.localQueue.unshift({ ...state.currentTrack, userPinned: false });
        renderQueue();
      }
      playTrack(prev, { startAt: 0, autoPlay: true, keepQueue: true, isHistoryBack: true });
      return;
    }
  }
  const pool = [...state.tracks, ...state.localTracks];
  const idx = pool.findIndex((t) => t.trackKey === state.currentTrack?.trackKey);
  const prev = idx >= 0 ? pool[(idx - 1 + pool.length) % pool.length] : pool[0];
  if (prev) playTrack(prev, { startAt: 0, autoPlay: true, keepQueue: true, isHistoryBack: true });
}

// ---- UI Rendering ----
function updateHeroUI() {
  const t = state.currentTrack;
  if (!t) return;
  $('hero-title').textContent = t.title;
  $('hero-artist').textContent = t.album ? `${t.artist} · ${t.album}` : t.artist;
  const heroImgUrl = safeCover(t);
  const isYtCrop = /i\.ytimg\.com\/vi\/[^/]+\/hqdefault/i.test(heroImgUrl);
  $('hero-cover').src = heroImgUrl;
  $('hero-cover').classList.toggle('yt-crop', isYtCrop);
  const auraA = $('hero-aura-a');
  const auraB = $('hero-aura-b');
  if (auraA) auraA.src = heroImgUrl;
  const altTrack = state.localQueue[0] || state.trendingTracks[1] || STUDIO_TRACKS[3];
  if (auraB && altTrack) auraB.src = safeCover(altTrack);
  const ambientBg = $('ambient-art-bg');
  if (ambientBg && ambientBg.getAttribute('src') !== heroImgUrl) {
    ambientBg.dataset.fbApplied = '';
    ambientBg.src = heroImgUrl;
  }
  document.body.classList.toggle('rgb-active', Boolean(state.rgbMode));
  document.body.classList.toggle('is-video-playing', t.source === 'youtube');

  const isYt = t.source === 'youtube';
  const isAudioMode = isYt && state.ytViewMode === 'audio';
  const isVideoMode = isYt && state.ytViewMode === 'video';
  const heroDeck = $('hero-deck');
  heroDeck.classList.toggle('has-yt', isYt);
  heroDeck.classList.toggle('mode-audio', isAudioMode);
  heroDeck.classList.toggle('mode-video', isVideoMode);

  // Audio mode keeps the Hero Deck 100% pure album artwork (video rests quietly at bottom footer until clicked!).
  $('yt-frame-wrap').classList.toggle('hidden', !isYt);
  $('prism-stage').classList.toggle('hidden', false);
  document.body.classList.toggle('yt-stage-video', isVideoMode);
  $('yt-mode-toggle')?.classList.toggle('hidden', !isYt);
  $('yt-mode-audio')?.classList.toggle('active', isAudioMode);
  $('yt-mode-video')?.classList.toggle('active', isVideoMode);
  $('play-full-song-btn')?.classList.toggle('hidden', t.source !== 'preview');

  const qi = getAudioQualityInfo(t);
  const heroQBadge = $('hero-quality-badge');
  const heroQText = $('hero-quality-text');
  if (heroQBadge && heroQText) {
    heroQBadge.className = `quality-badge q-${qi.tier}`;
    heroQText.textContent = qi.label;
    heroQBadge.title = `${qi.label} — ${qi.detail}`;
  }
  const miniQ = $('mini-quality-chip');
  if (miniQ) {
    miniQ.className = `quality-chip-inline ${qi.tier}`;
    miniQ.textContent = qi.short;
  }

  $('yt-frame-mode').textContent = isAudioMode
    ? (t.isLive ? 'Live Radio Stream (click to bring to stage)' : 'Official YouTube Audio Stream')
    : (t.isLive ? 'YouTube Live Cinema' : 'YouTube Video Cinema');
  const toggleBtnLabel = $('yt-toggle-prism-label');
  if (toggleBtnLabel) toggleBtnLabel.textContent = isAudioMode ? 'Watch Video on Stage' : 'Minimize Video';

  // Sync Space Fullscreen Mode artwork, metadata & dynamic artwork palette
  if ($('space-cover')) {
    $('space-cover').src = heroImgUrl;
    $('space-cover').classList.toggle('yt-crop', isYtCrop);
  }
  if ($('space-title')) $('space-title').textContent = t.title;
  if ($('space-artist')) $('space-artist').textContent = t.album ? `${t.artist} · ${t.album}` : t.artist;
  if ($('space-eyebrow')) $('space-eyebrow').textContent = `NOW PLAYING · ${qi.short.toUpperCase()} AUDIO`;
  const activeVisualUrl = getActiveVisualSource(t);
  const ambientBgCinema = $('cinema-ambient-bg');
  if (ambientBgCinema && ambientBgCinema.getAttribute('src') !== activeVisualUrl) {
    ambientBgCinema.dataset.fbApplied = '';
    ambientBgCinema.src = activeVisualUrl;
  }
  if (ambientBg && (state.cinemaMode || isVideoMode) && ambientBg.getAttribute('src') !== activeVisualUrl) {
    ambientBg.dataset.fbApplied = '';
    ambientBg.src = activeVisualUrl;
  }
  extractArtworkPalette(activeVisualUrl, t.seedHex);
  renderArtworkBackdrop();
  const toggleBtnIcon = $('yt-toggle-prism-btn')?.querySelector('.material-symbols-rounded');
  if (toggleBtnIcon) toggleBtnIcon.textContent = isAudioMode ? 'open_in_full' : 'close_fullscreen';

  // Sync Disco Fullscreen Mode minimal album art & Compact / Pop-Up Player
  if ($('disco-cover')) {
    $('disco-cover').src = heroImgUrl;
    $('disco-cover').classList.toggle('yt-crop', isYtCrop);
  }
  if ($('disco-bg-art')) $('disco-bg-art').src = heroImgUrl;
  if ($('compact-cover')) $('compact-cover').src = heroImgUrl;
  if ($('compact-title')) $('compact-title').textContent = t.title;
  if ($('compact-artist')) $('compact-artist').textContent = t.artist;
  if ($('popup-cover')) $('popup-cover').src = heroImgUrl;
  if ($('popup-title')) $('popup-title').textContent = t.title;
  if ($('popup-artist')) $('popup-artist').textContent = t.artist;
  syncDocumentPipUI();

  const iconMap = {
    studio: 'waves',
    youtube: (t.isTopic || t.preserveAlbumArt || t.isAudioTrack || isAudioMode) ? 'music_note' : 'smart_display',
    local: 'audio_file',
    stream: 'bolt',
    preview: 'music_note',
  };
  const labelMap = {
    studio: 'Studio · WAV',
    youtube: t.isLive ? 'Live Radio' : (t.isTopic || t.preserveAlbumArt || t.isAudioTrack ? 'Full Audio' : 'YouTube'),
    local: 'Local Audio',
    stream: 'Full stream',
    preview: '30s Preview',
  };
  $('source-badge-icon').textContent = iconMap[t.source] || 'music_note';
  $('source-badge-text').textContent = labelMap[t.source] || 'Audio';
  $('spectrum-caption').textContent =
    t.source === 'youtube' ? 'Video Color Sync' : 'Background-safe audio';
  $('time-total').textContent = t.isLive ? 'LIVE' : formatTime(getCurrentDuration());

  const miniCover = $('mini-cover');
  if (miniCover) miniCover.src = safeCover(t);
  if ($('mini-title')) $('mini-title').textContent = t.title;
  if ($('mini-artist')) $('mini-artist').textContent = t.artist;

  const bgPill = $('bg-play-pill');
  const bgText = $('bg-play-text');
  if (bgPill && bgText) {
    bgPill.classList.toggle('ready', !isYt);
    bgText.textContent = isYt
      ? 'YouTube · Tab active (screen lock pauses embeds)'
      : 'Background play & lock-screen ready';
  }
  syncMediaSession();
}

function updateTransportUI() {
  $('hero-deck').classList.toggle('playing', state.isPlaying);
  $('mini-player')?.classList.toggle('playing', state.isPlaying);
  $('disco-fullscreen')?.classList.toggle('is-playing', state.isPlaying);
  document.body.classList.toggle('is-playing', state.isPlaying);
  document.body.classList.toggle('rgb-active', Boolean(state.rgbMode));
  const pIcon = state.isPlaying ? 'pause' : 'play_arrow';
  $('play-pause-icon').textContent = pIcon;
  if ($('mini-play-icon')) $('mini-play-icon').textContent = pIcon;
  if ($('compact-play-icon')) $('compact-play-icon').textContent = pIcon;
  if ($('popup-play-icon')) $('popup-play-icon').textContent = pIcon;
  if ($('cinema-play-icon')) $('cinema-play-icon').textContent = pIcon;
  if ($('yt-inline-play-icon')) $('yt-inline-play-icon').textContent = pIcon;
  const vcKey = `${state.currentTrack?.youtubeId || ''}|${state.isPlaying ? 1 : 0}`;
  if (state._lastVcSyncKey !== vcKey) {
    state._lastVcSyncKey = vcKey;
    document.querySelectorAll('.video-crystal-card').forEach((card) => {
      const active = Boolean(state.currentTrack?.youtubeId && card.dataset.ytId === state.currentTrack.youtubeId);
      card.classList.toggle('is-current', active);
      const orbIcon = card.querySelector('.vc-play-orb .material-symbols-rounded');
      const btnIcon = card.querySelector('[data-vc-act="play"] .material-symbols-rounded');
      const btnLabel = card.querySelector('[data-vc-act="play"] span:last-child');
      if (orbIcon) orbIcon.textContent = active && state.isPlaying ? 'pause' : 'play_arrow';
      if (btnIcon) btnIcon.textContent = active && state.isPlaying ? 'pause' : 'play_arrow';
      if (btnLabel) btnLabel.textContent = active ? (state.isPlaying ? 'Playing' : 'Paused') : 'Watch';
    });
  }
  $('sync-next-btn')?.classList.toggle('active', Boolean(state.syncNext));
  $('queue-sync-next-btn')?.classList.toggle('active', Boolean(state.syncNext));
  syncTopbarLyrics(getCurrentPosition(), getCurrentDuration(), false);
  $('play-pause-btn').setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play');
  $('loop-btn').classList.toggle('active', state.isLooping);
  $('mini-loop-btn')?.classList.toggle('active', state.isLooping);
  $('cinema-loop-btn')?.classList.toggle('active', state.isLooping);
  $('yt-inline-loop-btn')?.classList.toggle('active', state.isLooping);
  $('space-fullscreen')?.classList.toggle('is-playing', state.isPlaying);
  if ($('space-play-icon')) $('space-play-icon').textContent = pIcon;
  $('space-loop-btn')?.classList.toggle('active', state.isLooping);
  const volIconName = state.muted || state.volume === 0 ? 'volume_off' : state.volume < 0.45 ? 'volume_down' : 'volume_up';
  $('volume-icon').textContent = volIconName;
  if ($('mini-vol-icon')) $('mini-vol-icon').textContent = volIconName;
  if ($('cinema-mute-icon')) $('cinema-mute-icon').textContent = state.muted || state.volume === 0 ? 'volume_off' : 'volume_up';
  const volVal = String(Math.round((state.muted ? 0 : state.volume) * 100));
  if ($('mini-vol-slider') && $('mini-vol-slider').value !== volVal) $('mini-vol-slider').value = volVal;
  if ($('volume-slider') && $('volume-slider').value !== volVal) $('volume-slider').value = volVal;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
  }
  syncDocumentPipUI();
}

function updateLikeUI() {
  const saved = libraryManager.isSaved(state.currentTrack?.trackKey);
  const heartName = saved ? 'favorite' : 'favorite_border';
  const icon = $('like-icon');
  icon.textContent = heartName;
  icon.style.fontVariationSettings = saved ? "'FILL' 1" : "'FILL' 0";
  $('like-btn').classList.toggle('active', saved);
  const miniIcon = $('mini-like-icon');
  if (miniIcon) miniIcon.textContent = heartName;
  $('mini-like-btn')?.classList.toggle('active', saved);
  if ($('popup-like-icon')) $('popup-like-icon').textContent = heartName;
  $('popup-like-btn')?.classList.toggle('active', saved);
  if ($('space-like-icon')) $('space-like-icon').textContent = heartName;
  $('space-like-btn')?.classList.toggle('active', saved);
}

function renderGenreStrip() {
  const strip = $('genre-strip');
  if (!strip) return;
  const isSearching = Boolean(state.searchQuery.trim());
  const showGenres = !isSearching && (state.activeView === 'youtube' || (state.activeView === 'listen' && (state.filter === 'all' || state.filter === 'youtube' || state.filter === 'studio' || state.filter === 'songs')));
  strip.classList.toggle('hidden', !showGenres);
  if (!showGenres) return;
  strip.innerHTML = '';
  YOUTUBE_GENRES.forEach((g) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `genre-chip${state.activeGenre === g ? ' active' : ''}`;
    btn.textContent = g;
    btn.addEventListener('click', () => {
      state.activeGenre = g;
      state.currentPage = 1;
      renderGenreStrip();
      renderTrackGrid();
    });
    strip.appendChild(btn);
  });
}

function renderYouTubeSearchPanel() {
  const panel = $('yt-search-panel');
  if (!panel) return;
  const q = state.searchQuery.trim();

  if (!q && !state.ytSearchBusy) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');

  const fullCnt = Array.isArray(state.fullSearchResults) ? state.fullSearchResults.length : 0;
  const prevCnt = Array.isArray(state.previewSearchResults) ? state.previewSearchResults.length : 0;
  const songsCnt = prevCnt + fullCnt;
  const albCnt = Array.isArray(state.albumSearchResults) ? state.albumSearchResults.length : 0;
  const ytAudioCnt = Array.isArray(state.ytAudioResults) ? state.ytAudioResults.length : 0;
  const ytVideoCnt = Array.isArray(state.ytVideoResults) ? state.ytVideoResults.length : 0;

  let noteHtml = '';
  if (state.ytSearchBusy) {
    noteHtml = `<p class="yt-search-panel-sub">Finding songs, official audio &amp; full-length streams for "${escapeHtml(q)}"…</p>`;
  } else if (state.searchTab === 'songs') {
    noteHtml = `<p class="yt-search-panel-sub">Click any song to stream the <strong>Full Song</strong> right inside Opal in glowing RGB Audio Mode (no 30-second cutoff, no API key!).</p>`;
  } else if (state.searchTab === 'albums') {
    noteHtml = `<p class="yt-search-panel-sub">Tap any album cover to explore the full tracklist, play the album, or queue every song.</p>`;
  } else if (state.searchTab === 'yt-audio') {
    noteHtml = `<p class="yt-search-panel-sub">${state.ytSearchError ? escapeHtml(state.ytSearchError) : 'Official audio, Topic tracks &amp; studio songs — zero API key needed.'}</p>`;
  } else if (state.searchTab === 'yt-video') {
    noteHtml = `<p class="yt-search-panel-sub">${state.ytSearchError ? escapeHtml(state.ytSearchError) : 'Music videos playing in Video Mode — single songs only.'}</p>`;
  }

  const refineBtn = (state.searchTab === 'yt-audio' && !state.ytAudioRefined && !state.ytSearchBusy)
    ? `<button type="button" id="refine-audio-btn" class="pill-btn primary-tonal">Official Audio Only</button>`
    : '';

  panel.innerHTML = `
    <div class="yt-search-panel-row">
      <div>
        <p class="yt-search-panel-title">Results for "${escapeHtml(q)}"</p>
        <div class="search-source-tabs" style="margin-top:8px">
          <button type="button" class="search-src-btn${state.searchTab === 'songs' ? ' active' : ''}" data-src-tab="songs">Songs (${songsCnt})</button>
          <button type="button" class="search-src-btn${state.searchTab === 'albums' ? ' active' : ''}" data-src-tab="albums">Albums (${albCnt})</button>
          <button type="button" class="search-src-btn${state.searchTab === 'yt-audio' ? ' active' : ''}" data-src-tab="yt-audio">Full Audio YT (${ytAudioCnt})</button>
          <button type="button" class="search-src-btn${state.searchTab === 'yt-video' ? ' active' : ''}" data-src-tab="yt-video">Music Videos (${ytVideoCnt})</button>
          <button type="button" class="search-src-btn${state.searchTab === 'library' ? ' active' : ''}" data-src-tab="library">Curated</button>
        </div>
      </div>
      <div class="yt-search-actions">
        ${refineBtn}
        <button type="button" id="clear-yt-search-btn" class="pill-btn glass-chip">Clear</button>
      </div>
    </div>
    ${noteHtml}
  `;

  panel.querySelectorAll('[data-src-tab]').forEach((b) => {
    b.addEventListener('click', () => {
      state.searchTab = b.dataset.srcTab;
      state.currentPage = 1;
      renderYouTubeSearchPanel();
      renderArtistSpotlight();
      renderAlbumsShowcase();
      renderTrackGrid();
    });
  });
  $('refine-audio-btn')?.addEventListener('click', () => runMusicSearch(q, { audioBias: true }));
  $('clear-yt-search-btn')?.addEventListener('click', clearSearchState);
}

function bindApiKeyForm() {
  // Keyless YouTube Innertube is active — no personal API key form needed.
}

function setSearchFocused(active) {
  state.searchFocused = Boolean(active);
  document.body.classList.toggle('search-focused', state.searchFocused);
  $('hero-compact-bar')?.classList.toggle('hidden', !state.searchFocused);
}

function clearSearchState() {
  activeSearchSeq++;
  state.searchQuery = '';
  state.fullSearchResults = null;
  state.previewSearchResults = null;
  state.albumSearchResults = null;
  state.artistProfile = null;
  state.ytSearchResults = null;
  state.ytAudioResults = null;
  state.ytVideoResults = null;
  state.ytNextPageToken = '';
  state.ytAudioRefined = false;
  state.ytSearchError = '';
  state.currentPage = 1;
  $('yt-url-input').value = '';
  hideSearchSuggestions();
  setSearchFocused(false);
  renderGenreStrip();
  renderGenrePlaylists();
  renderTop100Header();
  renderEditorialPlaylists();
  renderYouTubeSearchPanel();
  renderArtistSpotlight();
  renderAlbumsShowcase();
  renderTrackGrid();
  renderArtworkBackdrop();
}

const TOP_GENRE_PLAYLISTS = [
  { name: 'Global Pop', sub: 'Today’s icons', query: 'The Weeknd Taylor Swift Dua Lipa', grad: 'linear-gradient(135deg,#0ea5e9cc,#6366f1aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'EDM & Synth', sub: 'Festival energy', query: 'Daft Punk Fred Again Calvin Harris', grad: 'linear-gradient(135deg,#06b6d4cc,#2563ebaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/aa/5f/d8/aa5fd889-4c2e-7e24-e8b2-428beaf9d4fe/SWEATA009.jpg/1200x1200bb.jpg'] },
  { name: 'K-Pop Waves', sub: 'Seoul chart toppers', query: 'BTS Jungkook NewJeans BLACKPINK', grad: 'linear-gradient(135deg,#9333eacc,#ec4899aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/ff/f0/c1/fff0c13f-20a9-aa27-db6b-87cc059db07e/195497762934_Cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/2b/f6/82/2bf682ab-f6c5-a82e-d204-306faede272e/198704579318_Cover.jpg/1200x1200bb.jpg'] },
  { name: 'Late Night R&B', sub: 'SZA · Frank Ocean · Brent', query: 'SZA Frank Ocean Daniel Caesar Brent Faiyaz', grad: 'linear-gradient(135deg,#1d4ed8cc,#0f172aaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/bb/45/68/bb4568f3-68cd-619d-fbcb-4e179916545d/BlondCover-Final.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Classical Piano', sub: 'Einaudi · Chopin · Zimmer', query: 'Ludovico Einaudi Hans Zimmer Chopin', grad: 'linear-gradient(135deg,#475569cc,#0f766eaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/6c/6b/73/6c6b7371-a7d3-10bd-090b-e4ec8ef33509/00602547809322.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/fd/27/6b/fd276bd8-ce50-3864-22a9-5851c55594a5/15UMGIM36795.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Jazz Velvet', sub: 'Miles Davis · Robert Glasper', query: 'Miles Davis Robert Glasper Norah Jones', grad: 'linear-gradient(135deg,#78350fcc,#b45309aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/cf/15/ae/cf15aede-8964-61f7-8e29-211379f29965/07UMGIM00824.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/b0/b5/b4/b0b5b462-99cf-d15c-e026-e6fabe5816fa/09CMGIM01568.rgb.jpg/1200x1200bb.jpg'] },
  { name: '90s & Retro', sub: 'Golden throwbacks', query: 'Michael Jackson Tupac Backstreet Boys', grad: 'linear-gradient(135deg,#be123ccc,#8b5cf6aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/5f/6b/e9/5f6be919-1b9e-30ef-45b7-cc27fc428fd5/012414167224.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/59/00/53/59005338-772d-2dd7-e2ff-674484629337/012414158925.jpg/1200x1200bb.jpg'] },
  { name: 'Workout Energy', sub: 'Eminem · Kanye · Skrillex', query: 'Eminem Kanye West Skrillex Future', grad: 'linear-gradient(135deg,#dc2626cc,#ea580caa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music118/v4/dd/5c/e6/dd5ce621-f7d2-f767-7a08-e7a7eaa7870b/00602537526994.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/c9/02/cd/c902cdef-e179-5b70-8142-112a2abe7f27/22UMGIM49875.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Indie Acoustic', sub: 'Warm guitars & vocals', query: 'Cigarettes After Sex Hozier Noah Kahan', grad: 'linear-gradient(135deg,#059669cc,#65a30daa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/74/c7/15/74c71511-66be-4139-72a5-f5491ba8ec19/067003435659.png/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/bb/45/68/bb4568f3-68cd-619d-fbcb-4e179916545d/BlondCover-Final.jpg/1200x1200bb.jpg'] },
  { name: 'Deep House', sub: 'RÜFÜS DU SOL · Disclosure', query: 'RUFUS DU SOL Disclosure Kaytranada', grad: 'linear-gradient(135deg,#0d9488cc,#4f46e5aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/aa/5f/d8/aa5fd889-4c2e-7e24-e8b2-428beaf9d4fe/SWEATA009.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music71/v4/54/5b/1a/545b1a04-bb8b-1dc3-66e7-a53bd8299fdf/SWEATDS240.jpg/1200x1200bb.jpg'] },
  { name: 'Lo-Fi & Soft', sub: 'Anuv Jain · Joji · Lauv', query: 'Joji Anuv Jain Prateek Kuhad Lauv', grad: 'linear-gradient(135deg,#312e81cc,#0f766eaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/81/92/29/81922931-16a5-01ef-4d44-5e6846f77ca7/509.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/62/e8/4d/62e84d50-9a48-8bc0-1703-878df3ec1b19/7316475639892.jpg/1200x1200bb.jpg'] },
  { name: 'Latin Fuego', sub: 'Bad Bunny · Feid · Karol G', query: 'Bad Bunny Feid Karol G Peso Pluma', grad: 'linear-gradient(135deg,#e11d48cc,#f59e0bbb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/ff/f0/c1/fff0c13f-20a9-aa27-db6b-87cc059db07e/195497762934_Cover.jpg/1200x1200bb.jpg'] },
  { name: 'Bollywood Hits', sub: 'Hindi top charts', query: 'Bollywood Hits Arijit Singh Pritam', grad: 'linear-gradient(135deg,#e11d48cc,#f97316aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg'] },
  { name: 'Hip-Hop & Rap', sub: 'Heavy bars & bass', query: 'Drake Kendrick Lamar Travis Scott', grad: 'linear-gradient(135deg,#1e293bcc,#7c3aedaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/94/28/36/94283609-93bb-db1c-e997-44e82c157e90/00602567261216.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Afrobeats Heat', sub: 'Burna Boy · Rema · Tems', query: 'Burna Boy Rema Tems Wizkid', grad: 'linear-gradient(135deg,#16a34acc,#eab308bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/2b/f6/82/2bf682ab-f6c5-a82e-d204-306faede272e/198704579318_Cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg'] },
  { name: 'Indian Hip-Hop (DHH)', sub: 'Seedhe Maut · KR$NA · DIVINE', query: 'Seedhe Maut KR$NA DIVINE Raftaar', grad: 'linear-gradient(135deg,#f97316cc,#dc2626bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg'] },
  { name: 'Punjabi Beats', sub: 'Pop & bhangra', query: 'AP Dhillon Diljit Dosanjh Karan Aujla', grad: 'linear-gradient(135deg,#f59e0bcc,#ef4444aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg'] },
  { name: 'South Asian Bars', sub: 'Talha Anjum · Hanumankind', query: 'Talha Anjum Hanumankind Prabh Deep Ikka', grad: 'linear-gradient(135deg,#1e1b4bcc,#be123cbb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg'] },
  { name: 'South India Hits', sub: 'Anirudh · Rahman · Sid', query: 'Anirudh Ravichander A.R. Rahman Sid Sriram', grad: 'linear-gradient(135deg,#059669cc,#0ea5e9bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg'] },
  { name: 'Desi Pop & Urban', sub: 'King · Badshah · Punjabi pop', query: 'King Badshah Guru Randhawa Yo Yo Honey Singh', grad: 'linear-gradient(135deg,#d946efcc,#f97316bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg'] },
];

function renderGenrePlaylists() {
  const wrap = $('genre-playlists-wrap');
  const strip = $('genre-playlists-strip');
  if (!wrap || !strip) return;
  const show = !state.searchQuery.trim() && (state.activeView === 'listen' || state.activeView === 'trending');
  wrap.classList.toggle('hidden', !show);
  if (!show || strip.childElementCount > 0) return;
  strip.innerHTML = TOP_GENRE_PLAYLISTS.map((pl, idx) => {
    const coverPool = (pl.covers || []).map((c) => upgradeArtUrl(c)).filter(Boolean);
    const mainCover = coverPool[0] || '/assets/ocean-glass.jpg';
    const subCover = coverPool[1] || coverPool[0] || '/assets/midnight-jade.jpg';
    return `
      <button type="button" class="genre-pl-card is-3d-deck" data-gpl="${idx}" data-covers="${escapeHtml(JSON.stringify(coverPool))}" data-rot-idx="0" style="background:${pl.grad};--i:${Math.min(idx, 12)}">
        <span class="pl-3d-backplate p1" aria-hidden="true"></span>
        <span class="pl-3d-backplate p2" aria-hidden="true"></span>
        <img class="gpl-bg-art" src="${escapeHtml(mainCover)}" alt="" aria-hidden="true" loading="lazy" />
        <div class="gpl-veil" style="background:${pl.grad}" aria-hidden="true"></div>
        <div class="gpl-bubbles" aria-hidden="true">
          <span class="gpl-orb main"><img class="pl-rot-main" src="${escapeHtml(mainCover)}" alt="" loading="lazy" /></span>
          ${subCover ? `<span class="gpl-orb sub"><img class="pl-rot-sub" src="${escapeHtml(subCover)}" alt="" loading="lazy" /></span>` : ''}
        </div>
        <div class="gpl-text">
          <div class="genre-pl-name">${escapeHtml(pl.name)}</div>
          <div class="genre-pl-sub">${escapeHtml(pl.sub)}</div>
        </div>
      </button>
    `;
  }).join('');
  strip.querySelectorAll('[data-gpl]').forEach((btn) => {
    attachInteractiveCardFX(btn, 9);
    btn.addEventListener('click', () => {
      const pl = TOP_GENRE_PLAYLISTS[Number(btn.dataset.gpl)];
      if (!pl) return;
      openGenrePlaylistModal(pl);
    });
  });
}

async function openDynamicTracklistModal({ title, subtitle = '', eyebrow = 'Opal Playlist', cover = '/assets/ocean-glass.jpg', fetchUrl = '', loadingText = 'Loading YouTube studio songs…', emptyText = 'No playable tracks found yet — try again in a moment.' }) {
  const hero = $('album-modal-hero');
  const listEl = $('album-modal-tracks');
  if (!hero || !listEl) return;
  hero.innerHTML = `
    <img class="album-hero-bg" src="${escapeHtml(cover)}" alt="" aria-hidden="true" />
    <img class="album-hero-cover" src="${escapeHtml(cover)}" alt="${escapeHtml(title)}" />
    <div class="album-hero-meta">
      <p class="ed-modal-eyebrow">${escapeHtml(eyebrow)}</p>
      <h3 id="album-modal-title">${escapeHtml(title)}</h3>
      <p>${escapeHtml(subtitle)}</p>
      <div class="album-hero-actions">
        <button type="button" id="album-play-all-btn" class="pill-btn primary-filled" disabled>
          <span class="material-symbols-rounded">play_arrow</span><span>Play All</span>
        </button>
        <button type="button" id="album-shuffle-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">shuffle</span><span>Shuffle</span>
        </button>
        <button type="button" id="album-queue-all-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">playlist_add</span><span>Queue All</span>
        </button>
      </div>
    </div>
  `;
  listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:26px">${escapeHtml(loadingText)}</p>`;
  $('album-modal')?.classList.remove('hidden');

  try {
    const res = await fetch(fetchUrl);
    const data = await res.json().catch(() => ({}));
    const tracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed(t, i));
    if (!res.ok || !tracks.length) {
      listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:22px">${escapeHtml(data?.error || emptyText)}</p>`;
      return;
    }
    const finalTitle = data?.title || title;
    const finalCover = data?.cover || cover;
    if ($('album-modal-title')) $('album-modal-title').textContent = finalTitle;
    const covImg = hero.querySelector('.album-hero-cover');
    if (covImg && finalCover) covImg.src = finalCover;
    const bgImg = hero.querySelector('.album-hero-bg');
    if (bgImg && finalCover) bgImg.src = finalCover;
    if (data?.provider) {
      const eye = hero.querySelector('.ed-modal-eyebrow');
      if (eye) eye.textContent = `${data.provider} → Opal Unified Player · ${tracks.length} songs`;
    }
    state.activeAlbumTracks = tracks;

    const startAtIdx = (idx, list = tracks) => {
      const chosen = list[idx];
      if (!chosen) return;
      const rest = list.slice(idx + 1);
      state.relatedQueueSeq++;
      state.strictQueueContext = 'playlist';
      state.queueUserEdited = true;
      state.relatedLabel = finalTitle.slice(0, 24);
      state.localQueue = rest;
      renderQueue();
      playTrack(chosen, { startAt: 0, autoPlay: true, keepQueue: true });
      toast(`Playing "${chosen.title}" · ${rest.length} more from ${finalTitle}`);
      $('album-modal')?.classList.add('hidden');
    };
    const playBtn = $('album-play-all-btn');
    const shufBtn = $('album-shuffle-btn');
    const qBtn = $('album-queue-all-btn');
    if (playBtn) { playBtn.disabled = false; playBtn.addEventListener('click', () => startAtIdx(0, tracks)); }
    if (shufBtn) { shufBtn.disabled = false; shufBtn.addEventListener('click', () => startAtIdx(0, antiClumpShuffle(tracks))); }
    if (qBtn) { qBtn.disabled = false; qBtn.addEventListener('click', () => { queueManyTracks(tracks); $('album-modal')?.classList.add('hidden'); }); }

    listEl.innerHTML = '';
    tracks.forEach((tr, idx) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'album-track-row';
      const dur = tr.duration > 0 ? formatTime(tr.duration) : 'Full';
      rowEl.innerHTML = `
        <span class="album-track-num mono">${idx + 1}</span>
        <img class="ed-row-thumb" src="${escapeHtml(safeCover(tr))}" alt="" loading="lazy" />
        <div class="album-track-info">
          <p class="album-track-title">${escapeHtml(tr.title)}</p>
          <p class="album-track-artist">${escapeHtml(tr.artist)} · ${dur}</p>
        </div>
        <button type="button" class="card-full-btn"><span class="material-symbols-rounded">play_circle</span><span>Play</span></button>
        <button type="button" class="icon-btn subtle" data-dyn-q="1" aria-label="Queue track"><span class="material-symbols-rounded">playlist_add</span></button>
      `;
      rowEl.addEventListener('click', (e) => {
        if (e.target.closest('[data-dyn-q]')) { e.stopPropagation(); enqueueTrack(tr); return; }
        startAtIdx(idx, tracks);
      });
      listEl.appendChild(rowEl);
    });
  } catch {
    listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:22px">${escapeHtml(emptyText)}</p>`;
  }
}

function openGenrePlaylistModal(pl) {
  const cover = (pl.covers && pl.covers[0]) ? upgradeArtUrl(pl.covers[0]) : '/assets/ocean-glass.jpg';
  const queryText = String(pl.sub || pl.query || pl.name).replace(/·/g, ' · ');
  openDynamicTracklistModal({
    title: pl.name,
    subtitle: pl.sub || '',
    eyebrow: 'YouTube Genre Playlist · Full Songs',
    cover,
    fetchUrl: `/api/genre-playlist?name=${encodeURIComponent(pl.name)}&q=${encodeURIComponent(queryText || pl.query)}`,
    loadingText: `Curating ${pl.name} studio tracks from YouTube…`,
  });
}

window._opalImportPlaylistInOpal = (url) => {
  const clean = String(url || '').trim();
  const isApple = /music\.apple\.com/i.test(clean);
  openDynamicTracklistModal({
    title: isApple ? 'Importing Apple Music…' : 'Importing Spotify…',
    subtitle: 'Matching tracks to full-length YouTube songs inside Opal’s player (zero API key)',
    eyebrow: isApple ? 'Apple Music Import' : 'Spotify Import',
    cover: '/assets/ocean-glass.jpg',
    fetchUrl: `/api/import-playlist?url=${encodeURIComponent(clean)}`,
    loadingText: `Reading ${isApple ? 'Apple Music' : 'Spotify'} tracklist & matching playable full songs…`,
    emptyText: 'Could not import that link — make sure the playlist is public.',
  });
};

const CHART_REGIONS = [
  { code: 'in', label: 'India' },
  { code: 'us', label: 'USA' },
  { code: 'gb', label: 'UK' },
  { code: 'ca', label: 'Canada' },
  { code: 'au', label: 'Australia' },
  { code: 'de', label: 'Germany' },
  { code: 'fr', label: 'France' },
  { code: 'jp', label: 'Japan' },
  { code: 'br', label: 'Brazil' },
  { code: 'global', label: 'Global' },
];
const CHART_REGION_CODES = CHART_REGIONS.map((r) => r.code);

async function loadLatestReleases(country = state.chartCountry || 'in') {
  const safe = CHART_REGION_CODES.includes(country) && country !== 'global' ? country : 'in';
  try {
    const res = await fetch(`/api/latest-releases?country=${encodeURIComponent(safe)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.albums) && data.albums.length > 0) {
      state.latestAlbums = data.albums;
      renderAlbumsShowcase();
      renderArtworkBackdrop();
    }
  } catch { /* ignore */ }
}

async function loadTop100(country = state.chartCountry || 'in') {
  const safe = CHART_REGION_CODES.includes(country) ? country : 'in';
  state.chartCountry = safe;
  try { localStorage.setItem('opal_chart_country_v1', safe); } catch { /* ignore */ }
  loadLatestReleases(safe === 'global' ? 'in' : safe);
  const cached = state.top100Cache.get(safe);
  if (cached && Date.now() - cached.at < 15 * 60 * 1000) {
    state.top100Tracks = cached.tracks;
    state.top100UpdatedAt = cached.updatedAt || '';
    state.top100Loading = false;
    renderTop100Header();
    if (state.activeView === 'trending' && !state.searchQuery.trim()) renderTrackGrid();
    return;
  }
  state.top100Loading = true;
  renderTop100Header();
  if (state.activeView === 'trending' && !state.searchQuery.trim()) renderTrackGrid();
  try {
    const res = await fetch(`/api/top-charts?country=${encodeURIComponent(safe)}`);
    if (!res.ok) throw new Error('Chart fetch failed');
    const data = await res.json();
    const list = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed({ ...t, rank: t.rank || (i + 1) }, i));
    state.top100Cache.set(safe, { at: Date.now(), tracks: list, updatedAt: data?.updatedAt || '' });
    if (state.chartCountry === safe) {
      state.top100Tracks = list;
      state.top100UpdatedAt = data?.updatedAt || '';
    }
  } catch {
    if (state.chartCountry === safe && !state.top100Tracks.length) {
      state.top100Tracks = state.trendingTracks.slice(0, 100).map((t, i) => ({ ...t, rank: i + 1 }));
    }
  } finally {
    if (state.chartCountry === safe) state.top100Loading = false;
    renderTop100Header();
    if (state.activeView === 'trending' && !state.searchQuery.trim()) renderTrackGrid();
  }
}

function renderTop100Header() {
  const el = $('top100-header');
  if (!el) return;
  const show = state.activeView === 'trending' && !state.searchQuery.trim();
  el.classList.toggle('hidden', !show);
  if (!show) return;
  const activeRegion = CHART_REGIONS.find((r) => r.code === state.chartCountry) || CHART_REGIONS[0];
  const count = state.top100Tracks.length || 100;
  const heroCovers = state.top100Tracks.slice(0, 3).map((t) => safeCover(t)).filter(Boolean);
  const bgArt = heroCovers[0] || '/assets/ocean-glass.jpg';
  el.innerHTML = `
    <img class="top100-bg-art" src="${escapeHtml(bgArt)}" alt="" aria-hidden="true" />
    <div class="top100-content">
      <div class="top100-copy">
        <p class="top100-eyebrow">LIVE CHARTS · UPDATED DAILY</p>
        <h3 class="top100-title">Top ${count}: ${escapeHtml(activeRegion.label)}</h3>
        <p class="top100-sub">Ranked #1 to #${count} from real-time streams across ${CHART_REGIONS.length} countries &amp; global hits.</p>
        <div class="chart-region-pills" role="tablist" aria-label="Chart region">
          ${CHART_REGIONS.map((r) => `
            <button type="button" class="chart-region-pill${r.code === state.chartCountry ? ' active' : ''}" data-chart-region="${r.code}">
              ${escapeHtml(r.label)}
            </button>
          `).join('')}
        </div>
        <div class="top100-actions">
          <button type="button" id="top100-play-btn" class="pill-btn primary-filled" ${state.top100Tracks.length ? '' : 'disabled'}>
            <span class="material-symbols-rounded">play_arrow</span>
            <span>Play #1</span>
          </button>
          <button type="button" id="top100-shuffle-btn" class="pill-btn glass-chip" ${state.top100Tracks.length ? '' : 'disabled'}>
            <span class="material-symbols-rounded">shuffle</span>
            <span>Shuffle 100</span>
          </button>
          <button type="button" id="top100-queue-btn" class="pill-btn glass-chip" ${state.top100Tracks.length ? '' : 'disabled'}>
            <span class="material-symbols-rounded">playlist_add</span>
            <span>Queue All</span>
          </button>
        </div>
      </div>
      <div class="top100-orbs" aria-hidden="true">
        ${heroCovers.slice(0, 3).map((c, idx) => `<img class="top100-orb orb-${idx + 1}" src="${escapeHtml(c)}" alt="" loading="lazy" />`).join('')}
      </div>
    </div>
  `;
  el.querySelectorAll('[data-chart-region]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.chartRegion;
      if (code && code !== state.chartCountry) loadTop100(code);
    });
  });
  $('top100-play-btn')?.addEventListener('click', () => {
    if (!state.top100Tracks.length) return;
    const first = state.top100Tracks[0];
    state.queueUserEdited = true;
    state.relatedLabel = `Top 100: ${activeRegion.label}`;
    state.localQueue = state.top100Tracks.slice(1, 51);
    renderQueue();
    if (first.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(first, { keepQueue: true });
    else playTrack(first, { startAt: 0, autoPlay: true, keepQueue: true });
    toast(`Playing #1 in ${activeRegion.label} · queued 50 more!`);
  });
  $('top100-shuffle-btn')?.addEventListener('click', () => {
    if (!state.top100Tracks.length) return;
    const shuffled = antiClumpShuffle(state.top100Tracks);
    const first = shuffled[0];
    state.queueUserEdited = true;
    state.relatedLabel = `${activeRegion.label} Shuffle`;
    state.localQueue = shuffled.slice(1, 51);
    renderQueue();
    if (first.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(first, { keepQueue: true });
    else playTrack(first, { startAt: 0, autoPlay: true, keepQueue: true });
    toast(`Shuffling Top 100: ${activeRegion.label}!`);
  });
  $('top100-queue-btn')?.addEventListener('click', () => queueManyTracks(state.top100Tracks.slice(0, 60)));
}

async function loadEditorialPlaylists() {
  try {
    const res = await fetch('/api/editorial-playlists');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.playlists) && data.playlists.length) {
      state.editorialPlaylists = data.playlists;
      renderEditorialPlaylists();
    }
  } catch { /* ignore */ }
}

function renderEditorialPlaylists() {
  const sec = $('editorial-playlists-section');
  const grid = $('editorial-playlists-grid');
  if (!sec || !grid) return;
  const show = !state.searchQuery.trim() && (state.activeView === 'listen' || state.activeView === 'trending') && state.editorialPlaylists.length > 0;
  sec.classList.toggle('hidden', !show);
  if (!show) return;
  grid.classList.toggle('is-expanded', state.activeView === 'trending');
  if (grid.childElementCount === state.editorialPlaylists.length) return;

  grid.innerHTML = state.editorialPlaylists.map((pl, idx) => {
    const coverPool = (Array.isArray(pl.covers) ? pl.covers : []).filter(Boolean);
    const c1 = coverPool[0] || '/assets/ocean-glass.jpg';
    const c2 = coverPool[1] || coverPool[0] || '/assets/rose-quartz.jpg';
    return `
      <button type="button" class="editorial-card is-3d-deck" data-ed-idx="${idx}" data-covers="${escapeHtml(JSON.stringify(coverPool))}" data-rot-idx="0" style="background:${escapeHtml(pl.gradient || 'linear-gradient(135deg,#0ea5e9,#8b5cf6)')};--i:${Math.min(idx, 14)}">
        <span class="pl-3d-backplate p1" aria-hidden="true"></span>
        <span class="pl-3d-backplate p2" aria-hidden="true"></span>
        <img class="ed-bg-blur" src="${escapeHtml(c1)}" alt="" aria-hidden="true" loading="lazy" />
        <div class="ed-veil" style="background:${escapeHtml(pl.gradient || '')}" aria-hidden="true"></div>
        <div class="ed-top">
          <span class="ed-eyebrow">${escapeHtml(pl.curator || 'Opal Editorial')}</span>
          <span class="ed-mood-chip">${escapeHtml(pl.mood || 'Curated')}</span>
        </div>
        <div class="ed-collage" aria-hidden="true">
          <img class="ed-orb main pl-rot-main" src="${escapeHtml(c1)}" alt="" loading="lazy" />
          ${c2 ? `<img class="ed-orb sub pl-rot-sub" src="${escapeHtml(c2)}" alt="" loading="lazy" />` : ''}
        </div>
        <div class="ed-bottom">
          <span class="ed-title">${escapeHtml(pl.title)}</span>
          <span class="ed-sub">${escapeHtml(pl.subtitle || '')}</span>
        </div>
        <span class="ed-play-fab" aria-hidden="true">
          <span class="material-symbols-rounded">play_arrow</span>
        </span>
      </button>
    `;
  }).join('');

  grid.querySelectorAll('[data-ed-idx]').forEach((btn) => {
    attachInteractiveCardFX(btn, 9);
    btn.addEventListener('click', () => {
      const pl = state.editorialPlaylists[Number(btn.dataset.edIdx)];
      if (pl) openEditorialPlaylistModal(pl);
    });
  });
}

async function openEditorialPlaylistModal(pl) {
  if (!pl?.id) return;
  const hero = $('album-modal-hero');
  const listEl = $('album-modal-tracks');
  const c1 = (pl.covers && pl.covers[0]) || '/assets/ocean-glass.jpg';
  const SPOTIFY_MAP = {
    'indian-hiphop': 'https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg',
    'todays-hits': 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
    'hot-hits-india': 'https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg',
    'bollywood-butter': 'https://open.spotify.com/playlist/37i9dQZF1DX0XUfTFmNBRM',
    'punjabi-101': 'https://open.spotify.com/playlist/37i9dQZF1DX5cZuAHLNjGz',
    'rap-heavy': 'https://open.spotify.com/playlist/37i9dQZF1DX0XUsuxWHRQd',
    'pop-rising': 'https://open.spotify.com/playlist/37i9dQZF1DX4JAvHpjipBk',
    'chill-hits': 'https://open.spotify.com/playlist/37i9dQZF1DX4WYpdgoIcn6',
    'lofi-focus': 'https://open.spotify.com/playlist/37i9dQZF1DWWQRwui0ExPn',
    'beast-mode': 'https://open.spotify.com/playlist/37i9dQZF1DX76Wlfdnj7AP',
    'club-edm': 'https://open.spotify.com/playlist/37i9dQZF1DXaXB8fQg7xif',
  };
  const spUrl = SPOTIFY_MAP[pl.id] || '';
  hero.innerHTML = `
    <img class="album-hero-bg" src="${escapeHtml(c1)}" alt="" aria-hidden="true" />
    <img class="album-hero-cover" src="${escapeHtml(c1)}" alt="${escapeHtml(pl.title)}" />
    <div class="album-hero-meta">
      <p class="ed-modal-eyebrow">${escapeHtml(pl.curator || 'Opal Editorial')} · ${escapeHtml(pl.mood || 'Playlist')}</p>
      <h3 id="album-modal-title">${escapeHtml(pl.title)}</h3>
      <p>${escapeHtml(pl.subtitle || '')}</p>
      <div class="album-hero-actions">
        <button type="button" id="album-play-all-btn" class="pill-btn primary-filled" disabled>
          <span class="material-symbols-rounded">play_arrow</span>
          <span>Play All</span>
        </button>
        <button type="button" id="album-shuffle-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">shuffle</span>
          <span>Shuffle</span>
        </button>
        <button type="button" id="album-queue-all-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">playlist_add</span>
          <span>Queue All</span>
        </button>
        ${spUrl ? `<button type="button" id="album-spotify-btn" class="pill-btn spotify-btn"><span class="material-symbols-rounded">spotify</span><span>Spotify</span></button>` : ''}
      </div>
    </div>
  `;
  if (spUrl) {
    $('album-spotify-btn')?.addEventListener('click', () => {
      $('album-modal')?.classList.add('hidden');
      window._opalLoadSpotifyEmbed?.(spUrl, { showDeck: true });
    });
  }
  listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:26px">Curating ${escapeHtml(pl.title)} tracks…</p>`;
  $('album-modal').classList.remove('hidden');

  try {
    const res = await fetch(`/api/editorial-playlist?id=${encodeURIComponent(pl.id)}`);
    if (!res.ok) throw new Error('Playlist failed');
    const data = await res.json();
    const tracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed(t, i));
    state.activeAlbumTracks = tracks;
    if (!tracks.length) {
      listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:22px">No tracks loaded yet — try again in a moment.</p>`;
      return;
    }

    const playBtn = $('album-play-all-btn');
    const shufBtn = $('album-shuffle-btn');
    const queueBtn = $('album-queue-all-btn');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.addEventListener('click', () => {
        const first = tracks[0];
        state.relatedQueueSeq++;
        state.strictQueueContext = 'playlist';
        state.queueUserEdited = true;
        state.relatedLabel = pl.title.slice(0, 24);
        state.localQueue = tracks.slice(1, 51);
        renderQueue();
        if (first.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(first, { keepQueue: true });
        else playTrack(first, { startAt: 0, autoPlay: true, keepQueue: true });
        toast(`Playing "${pl.title}" · queued ${tracks.slice(1, 51).length} tracks!`);
        $('album-modal').classList.add('hidden');
      });
    }
    if (shufBtn) {
      shufBtn.disabled = false;
      shufBtn.addEventListener('click', () => {
        const shuf = antiClumpShuffle(tracks);
        const first = shuf[0];
        state.relatedQueueSeq++;
        state.strictQueueContext = 'playlist';
        state.queueUserEdited = true;
        state.relatedLabel = `${pl.title.slice(0, 18)} Shuffle`;
        state.localQueue = shuf.slice(1, 51);
        renderQueue();
        if (first.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(first, { keepQueue: true });
        else playTrack(first, { startAt: 0, autoPlay: true, keepQueue: true });
        toast(`Shuffling "${pl.title}"!`);
        $('album-modal').classList.add('hidden');
      });
    }
    if (queueBtn) {
      queueBtn.disabled = false;
      queueBtn.addEventListener('click', () => {
        state.relatedQueueSeq++;
        state.strictQueueContext = 'playlist';
        queueManyTracks(tracks);
        $('album-modal').classList.add('hidden');
      });
    }

    listEl.innerHTML = '';
    tracks.forEach((tr, idx) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'album-track-row';
      const dur = tr.fullDuration > 0 ? formatTime(tr.fullDuration) : (tr.duration > 0 ? formatTime(tr.duration) : 'Stream');
      rowEl.innerHTML = `
        <span class="album-track-num mono">${idx + 1}</span>
        <img class="ed-row-thumb" src="${escapeHtml(safeCover(tr))}" alt="" loading="lazy" />
        <div class="album-track-info">
          <p class="album-track-title">${escapeHtml(tr.title)}</p>
          <p class="album-track-artist">${escapeHtml(tr.artist)} · ${dur}</p>
        </div>
        <button type="button" class="card-full-btn" data-ed-full="1">
          <span class="material-symbols-rounded">play_circle</span>
          <span>Play</span>
        </button>
        <button type="button" class="icon-btn subtle" data-ed-q="1" aria-label="Queue track">
          <span class="material-symbols-rounded">playlist_add</span>
        </button>
      `;
      rowEl.addEventListener('click', (e) => {
        if (e.target.closest('[data-ed-q]')) {
          e.stopPropagation();
          enqueueTrack(tr);
          return;
        }
        const rest = tracks.slice(idx + 1);
        state.relatedQueueSeq++;
        state.strictQueueContext = 'playlist';
        state.queueUserEdited = true;
        state.relatedLabel = pl.title.slice(0, 24);
        state.localQueue = rest;
        renderQueue();
        if (tr.source === 'preview') playFullSongForPreview(tr, { keepQueue: true });
        else playTrack(tr, { startAt: 0, autoPlay: true, keepQueue: true });
        toast(`Playing "${tr.title}" · ${rest.length} more from ${pl.title}`);
        $('album-modal').classList.add('hidden');
      });
      listEl.appendChild(rowEl);
    });
  } catch {
    listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:22px">Could not load this playlist right now. Please try again.</p>`;
  }
}

const QUICK_SEARCH_CHIPS = [
  'Arijit Singh', 'The Weeknd', 'AP Dhillon', 'Taylor Swift',
  'BTS', 'Drake', 'Shreya Ghoshal', 'Pritam',
  'Daft Punk', 'Billie Eilish', 'Anirudh', 'Ed Sheeran',
];

function renderQuickSearchChips() {
  const wrap = $('quick-search-strip');
  if (!wrap) return;
  wrap.innerHTML = QUICK_SEARCH_CHIPS.map((term) => `
    <button type="button" class="quick-chip" data-quick="${escapeHtml(term)}">
      <span class="material-symbols-rounded">search</span>
      <span>${escapeHtml(term)}</span>
    </button>
  `).join('');
  wrap.querySelectorAll('[data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const term = btn.dataset.quick;
      $('yt-url-input').value = term;
      runMusicSearch(term, { focusTop: true });
    });
  });
}

// Depth-layered living soap-bubble ecosystem: Big hero orbs, Medium orbs, Small album pearls + Clear rising glass bubbles.
const ART_TILE_LAYOUT = [
  // Big Hero Bubbles (5)
  { tier: 'lg', med: 1, x: -2, y: 4, s: 256, dx: 26, dy: -22, dur: 26, rot: 4 },
  { tier: 'lg', med: 1, x: 78, y: 2, s: 242, dx: -24, dy: 26, dur: 28, rot: -5 },
  { tier: 'lg', med: 0, x: 54, y: 54, s: 268, dx: -22, dy: -24, dur: 30, rot: 4 },
  { tier: 'lg', med: 1, x: 4, y: 60, s: 224, dx: 28, dy: -26, dur: 25, rot: -4 },
  { tier: 'lg', med: 0, x: 82, y: 64, s: 210, dx: -26, dy: -20, dur: 27, rot: 5 },
  // Medium Album Bubbles (9)
  { tier: 'md', med: 1, x: 18, y: 12, s: 126, dx: -18, dy: 24, dur: 21, rot: 6 },
  { tier: 'md', med: 1, x: 35, y: 3, s: 112, dx: 22, dy: 20, dur: 23, rot: -5 },
  { tier: 'md', med: 0, x: 63, y: 14, s: 138, dx: -20, dy: -18, dur: 22, rot: 6 },
  { tier: 'md', med: 1, x: 14, y: 40, s: 108, dx: 24, dy: -22, dur: 19, rot: -7 },
  { tier: 'md', med: 0, x: 42, y: 28, s: 118, dx: -16, dy: -26, dur: 24, rot: 5 },
  { tier: 'md', med: 1, x: 72, y: 34, s: 144, dx: -22, dy: 22, dur: 20, rot: -6 },
  { tier: 'md', med: 1, x: 26, y: 68, s: 130, dx: -20, dy: -24, dur: 22, rot: 5 },
  { tier: 'md', med: 0, x: 68, y: 78, s: 116, dx: 18, dy: -28, dur: 23, rot: -5 },
  { tier: 'md', med: 0, x: 38, y: 84, s: 136, dx: -18, dy: -20, dur: 25, rot: 6 },
  // Small Micro Album-Art Pearls (10)
  { tier: 'sm', med: 1, x: 11, y: 26, s: 52, dx: 16, dy: -34, dur: 15, rot: 12 },
  { tier: 'sm', med: 1, x: 28, y: 20, s: 40, dx: -14, dy: -28, dur: 13, rot: -10 },
  { tier: 'sm', med: 0, x: 49, y: 9, s: 64, dx: 20, dy: -30, dur: 16, rot: 9 },
  { tier: 'sm', med: 1, x: 70, y: 24, s: 46, dx: -18, dy: -32, dur: 14, rot: -11 },
  { tier: 'sm', med: 0, x: 92, y: 28, s: 58, dx: -16, dy: -26, dur: 17, rot: 8 },
  { tier: 'sm', med: 1, x: 6, y: 52, s: 44, dx: 18, dy: -30, dur: 14, rot: 10 },
  { tier: 'sm', med: 0, x: 31, y: 52, s: 66, dx: -16, dy: 28, dur: 16, rot: -9 },
  { tier: 'sm', med: 1, x: 52, y: 42, s: 38, dx: 14, dy: -32, dur: 12, rot: 13 },
  { tier: 'sm', med: 0, x: 86, y: 49, s: 54, dx: -20, dy: -28, dur: 15, rot: -10 },
  { tier: 'sm', med: 0, x: 48, y: 74, s: 48, dx: 18, dy: -36, dur: 13, rot: 11 },
];

const GLASS_RISING_BUBBLES = [
  { x: 7, s: 22, dur: 19, delay: -3, sway: 24, med: 1 },
  { x: 16, s: 14, dur: 15, delay: -9, sway: -18, med: 1 },
  { x: 25, s: 36, dur: 24, delay: -5, sway: 28, med: 0 },
  { x: 34, s: 18, dur: 17, delay: -12, sway: -22, med: 1 },
  { x: 44, s: 28, dur: 21, delay: -2, sway: 20, med: 0 },
  { x: 56, s: 16, dur: 14, delay: -8, sway: -24, med: 1 },
  { x: 66, s: 42, dur: 26, delay: -14, sway: 26, med: 0 },
  { x: 76, s: 20, dur: 18, delay: -6, sway: -20, med: 1 },
  { x: 85, s: 32, dur: 22, delay: -11, sway: 22, med: 0 },
  { x: 93, s: 12, dur: 13, delay: -4, sway: -16, med: 0 },
];

function collectBackdropCovers() {
  const artistPool = [];
  const otherPool = [];
  const seen = new Set();
  const curArtistKey = primaryArtistKey(state.currentTrack?.artist);
  const push = (url, isArtist = false) => {
    const clean = upgradeArtUrl(url);
    if (typeof clean !== 'string' || !clean || seen.has(clean)) return;
    if (!(clean.startsWith('https://') || clean.startsWith('/assets/'))) return;
    seen.add(clean);
    (isArtist ? artistPool : otherPool).push({ src: clean, isArtist });
  };
  // 1. Currently playing artwork & playing artist's official discography pop out FIRST!
  const curArtistRaw = String(state.currentTrack?.artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim();
  const bubbleLabel = $('bubble-artist-text');
  if (bubbleLabel) bubbleLabel.textContent = curArtistRaw ? `Bubbles: ${curArtistRaw.slice(0, 22)}` : 'Artist Bubbles';

  if (state.currentTrack) push(safeCover(state.currentTrack), true);
  (state.currentArtistAlbums || []).forEach((a) => push(a?.cover, true));
  if (curArtistKey && curArtistKey.length > 2) {
    (state.albumSearchResults || []).forEach((a) => {
      if (primaryArtistKey(a?.artist).includes(curArtistKey)) push(a?.cover, true);
    });
    (state.localQueue || []).forEach((t) => {
      if (primaryArtistKey(t?.artist).includes(curArtistKey)) push(safeCover(t), true);
    });
    (state.trendingTracks || []).forEach((t) => {
      if (primaryArtistKey(t?.artist).includes(curArtistKey)) push(safeCover(t), true);
    });
    (state.latestAlbums || []).forEach((a) => {
      if (primaryArtistKey(a?.artist).includes(curArtistKey)) push(a?.cover, true);
    });
    (state.top100Tracks || []).forEach((t) => {
      if (primaryArtistKey(t?.artist).includes(curArtistKey)) push(safeCover(t), true);
    });
  }

  // Fill with the playing artist's own discography FIRST so background circle bubbles match the artist playing!
  const rot = Math.max(0, Number(state.bubbleCycleOffset) || 0);
  if (artistPool.length > 0) {
    const heroArt = artistPool.slice(0, 1);
    const restArt = artistPool.slice(1);
    const rotatedRest = restArt.length > 1
      ? restArt.slice(rot % restArt.length).concat(restArt.slice(0, rot % restArt.length))
      : restArt;
    const combinedArtist = [...heroArt, ...rotatedRest];
    // Repeat the artist's covers harmoniously so EVERY floating circle reflects the playing artist.
    if (combinedArtist.length >= 2) {
      return ART_TILE_LAYOUT.map((_, idx) => combinedArtist[idx % combinedArtist.length]);
    }
    // Single cover known so far (while fetching artist albums): pair hero cover with subtle related covers.
    (state.localQueue || []).slice(0, 6).forEach((t) => push(safeCover(t), false));
    const singleFill = [];
    for (let i = 0; i < ART_TILE_LAYOUT.length; i++) {
      if (i % 2 === 0 || otherPool.length === 0) singleFill.push(combinedArtist[0]);
      else singleFill.push(otherPool[(i + rot) % otherPool.length]);
    }
    return singleFill;
  }

  // Fallback before track loads: latest releases & charts
  (state.latestAlbums || []).forEach((a) => push(a?.cover, false));
  (state.albumSearchResults || []).forEach((a) => push(a?.cover, false));
  state.trendingAlbums.forEach((a) => push(a?.cover, false));
  state.trendingTracks.forEach((t) => push(t?.cover, false));
  STUDIO_TRACKS.forEach((t) => push(t?.cover, false));
  const rotatedOthers = otherPool.length > 1
    ? otherPool.slice(rot % otherPool.length).concat(otherPool.slice(0, rot % otherPool.length))
    : otherPool;
  return rotatedOthers.slice(0, ART_TILE_LAYOUT.length);
}

function renderArtworkBackdrop({ crossfade = false } = {}) {
  if (state.gfxTier === 'low') return;
  const wrap = $('artwork-backdrop');
  if (!wrap) return;
  const covers = collectBackdropCovers();
  if (!covers.length) return;
  const sig = covers.map((c) => `${c.isArtist ? 'A' : 'B'}:${c.src}`).join('|');
  if (sig === state.lastBackdropSig) return;
  state.lastBackdropSig = sig;
  const applyHtml = () => {
    const artHtml = ART_TILE_LAYOUT.map((slot, i) => {
      const entry = covers[i % covers.length];
      const src = entry.src;
      const isArtistPop = entry.isArtist;
      const ytCrop = /i\.ytimg\.com\/vi\/[^/]+\/hqdefault/i.test(src) ? ' class="yt-crop"' : '';
      return `<div class="bg-art-tile bubble-${slot.tier}${isArtistPop ? ' is-artist-art' : ''}" data-med="${slot.med}" style="left:${slot.x}%;top:${slot.y}%;width:${slot.s}px;height:${slot.s}px;--dx:${slot.dx}px;--dy:${slot.dy}px;--rot:${slot.rot}deg;--dur:${slot.dur}s;--delay:-${(i * 1.45).toFixed(1)}s"><img${ytCrop} src="${escapeHtml(src)}" alt="" loading="lazy" /></div>`;
    }).join('');
    const glassHtml = GLASS_RISING_BUBBLES.map((b) => (
      `<div class="bg-glass-bubble" data-med="${b.med}" style="left:${b.x}%;width:${b.s}px;height:${b.s}px;--sway:${b.sway}px;--dur:${b.dur}s;--delay:${b.delay}s"></div>`
    )).join('');
    wrap.innerHTML = artHtml + glassHtml;
  };
  if (crossfade && wrap.childElementCount > 0) {
    wrap.classList.add('is-swapping');
    window.setTimeout(() => {
      applyHtml();
      window.requestAnimationFrame(() => wrap.classList.remove('is-swapping'));
    }, 340);
  } else {
    applyHtml();
  }
}

function startBubbleAutoCycle() {
  if (state.bubbleCycleTimer) {
    window.clearInterval(state.bubbleCycleTimer);
    state.bubbleCycleTimer = null;
  }
  state.bubbleCycleTimer = window.setInterval(() => {
    if (document.hidden || state.spaceOpen || state.discoOpen || state.gfxTier === 'low' || state.surfaceStyle === 'flat') return;
    state.bubbleCycleOffset = (Number(state.bubbleCycleOffset) || 0) + 1;
    renderArtworkBackdrop({ crossfade: true });
  }, 10000);
}

function buildAlbumCardEl(album) {
  const card = document.createElement('article');
  card.className = 'album-card glass-panel';
  const metaPill = album.isLatest && album.year
    ? `NEW · ${album.year}`
    : (album.year || (album.trackCount ? `${album.trackCount} tracks` : 'Album'));
  const cov = upgradeArtUrl(album.cover) || '/assets/solar-amber.jpg';
  card.innerHTML = `
    <div class="album-card-art-wrap">
      <img class="art-main" src="${escapeHtml(cov)}" alt="${escapeHtml(album.title)}" loading="lazy" />
      <span class="album-pill">${escapeHtml(metaPill)}</span>
    </div>
    <div>
      <p class="album-title">${escapeHtml(album.title)}</p>
      <p class="album-artist">${escapeHtml(album.artist)}</p>
    </div>
  `;
  card.addEventListener('click', () => openAlbumModal(album));
  attach3DTilt(card, null, 7);
  return card;
}

function renderAlbumsShowcase() {
  const box = $('albums-showcase');
  const row = $('albums-row');
  const titleEl = $('albums-showcase-title');
  if (!box || !row) return;

  const q = state.searchQuery.trim();
  const albums = q && Array.isArray(state.albumSearchResults)
    ? state.albumSearchResults
    : (state.latestAlbums.length ? state.latestAlbums : state.trendingAlbums);

  const show = !q
    ? (state.activeView === 'listen' || state.activeView === 'trending') && state.filter !== 'studio' && state.filter !== 'downloadable' && state.filter !== 'local' && albums.length > 0
    : state.searchTab === 'songs' && albums.length > 0;

  box.classList.toggle('hidden', !show);
  if (!show) return;
  if (titleEl) {
    const activeReg = CHART_REGIONS.find((r) => r.code === state.chartCountry && r.code !== 'global');
    titleEl.textContent = q
      ? `Matching Albums for "${q}"`
      : (activeReg ? `Latest Releases · ${activeReg.label}` : 'Latest Releases');
  }
  row.innerHTML = '';
  albums.slice(0, 16).forEach((alb) => row.appendChild(buildAlbumCardEl(alb)));
}

function renderVideoCardsShowcase() {
  const box = $('video-cards-showcase');
  const row = $('video-cards-row');
  const titleEl = $('video-cards-title');
  if (!box || !row) return;

  const q = state.searchQuery.trim();
  const pool = [];
  const seen = new Set();
  const pushVid = (t) => {
    if (!t || t.source !== 'youtube' || !/^[A-Za-z0-9_-]{11}$/.test(t.youtubeId || '')) return;
    if (t.isShort || t.isLongMix || t.isNonMusicVideo) return;
    if (!t.isLive && Number(t.duration) > 600) return;
    if (seen.has(t.youtubeId)) return;
    seen.add(t.youtubeId);
    pool.push(t);
  };
  if (q && Array.isArray(state.ytVideoResults)) state.ytVideoResults.forEach(pushVid);
  if (q && Array.isArray(state.ytAudioResults)) state.ytAudioResults.forEach(pushVid);
  getAllCachedYtTracks().forEach(pushVid);
  ALL_INITIAL_TRACKS.filter((x) => x.source === 'youtube').forEach(pushVid);

  const show = (state.activeView === 'listen' || state.activeView === 'trending')
    && state.filter !== 'studio' && state.filter !== 'downloadable' && state.filter !== 'local'
    && pool.length > 0;
  box.classList.toggle('hidden', !show);
  if (!show) return;
  if (titleEl) titleEl.textContent = q ? `Official Videos for "${q}"` : 'Music Video Cards';

  row.innerHTML = '';
  pool.slice(0, 10).forEach((vid, idx) => {
    const thumb = `https://i.ytimg.com/vi/${vid.youtubeId}/hqdefault.jpg`;
    const isNow = state.currentTrack?.youtubeId === vid.youtubeId;
    const durLabel = vid.isLive ? 'LIVE' : (Number(vid.duration) > 0 ? formatTime(Number(vid.duration)) : '');
    const badge = vid.isTopic || vid.isOriginalOfficial ? 'OFFICIAL' : (vid.isLive ? 'LIVE' : 'HD');
    const card = document.createElement('article');
    card.className = `video-crystal-card${isNow ? ' is-current' : ''}`;
    card.dataset.ytId = vid.youtubeId;
    card.style.animationDelay = `${Math.min(idx * 45, 360)}ms`;
    card.innerHTML = `
      <div class="vc-thumb-wrap">
        <img class="yt-crop" src="${escapeHtml(thumb)}" alt="${escapeHtml(vid.title)}" loading="lazy" />
        <div class="vc-prism-sheen" aria-hidden="true"></div>
        <span class="vc-badge">${badge}</span>
        ${durLabel ? `<span class="vc-dur mono">${durLabel}</span>` : ''}
        <span class="vc-play-orb" aria-hidden="true">
          <span class="material-symbols-rounded">${isNow && state.isPlaying ? 'pause' : 'play_arrow'}</span>
        </span>
      </div>
      <div class="vc-meta">
        <h4 class="vc-title">${escapeHtml(vid.title)}</h4>
        <p class="vc-artist">${escapeHtml(vid.artist || 'YouTube Music')}</p>
        <div class="vc-actions">
          <button type="button" class="vc-pill primary" data-vc-act="play">
            <span class="material-symbols-rounded">${isNow && state.isPlaying ? 'pause' : 'play_arrow'}</span>
            <span>${isNow ? 'Playing' : 'Watch'}</span>
          </button>
          <button type="button" class="vc-pill" data-vc-act="tv" title="Open in Full TV Cinema">
            <span class="material-symbols-rounded">tv</span>
            <span>TV</span>
          </button>
          <button type="button" class="vc-icon" data-vc-act="queue" title="Add to queue" aria-label="Add ${escapeHtml(vid.title)} to queue">
            <span class="material-symbols-rounded">playlist_add</span>
          </button>
        </div>
      </div>
    `;
    card.addEventListener('click', (e) => {
      const actBtn = e.target.closest('[data-vc-act]');
      const act = actBtn?.dataset?.vcAct || 'play';
      if (actBtn) e.stopPropagation();
      if (act === 'queue') {
        enqueueTrack(vid);
        return;
      }
      if (act === 'tv') {
        state.ytViewMode = 'video';
        playTrack(vid, { startAt: 0, autoPlay: true });
        enterCinemaMode();
        return;
      }
      state.ytViewMode = 'video';
      if (isNow && state.isPlaying) pauseCurrent();
      else if (isNow) resumeCurrent();
      else playTrack(vid, { startAt: 0, autoPlay: true });
    });
    attachInteractiveCardFX(card, 7);
    row.appendChild(card);
  });
}

async function openAlbumModal(album) {
  if (!album?.albumId) return;
  const hero = $('album-modal-hero');
  const listEl = $('album-modal-tracks');
  const sub = [album.artist, album.year, album.trackCount ? `${album.trackCount} tracks` : ''].filter(Boolean).join(' · ');
  hero.innerHTML = `
    <img class="album-hero-bg" src="${escapeHtml(album.cover)}" alt="" aria-hidden="true" />
    <img class="album-hero-cover" src="${escapeHtml(album.cover)}" alt="${escapeHtml(album.title)}" />
    <div class="album-hero-meta">
      <h3 id="album-modal-title">${escapeHtml(album.title)}</h3>
      <p>${escapeHtml(sub)}</p>
      <div class="album-hero-actions">
        <button type="button" id="album-play-all-btn" class="pill-btn primary-filled" disabled>
          <span class="material-symbols-rounded">play_arrow</span>
          <span>Play Album</span>
        </button>
        <button type="button" id="album-queue-all-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">playlist_add</span>
          <span>Queue All</span>
        </button>
      </div>
    </div>
  `;
  listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:24px">Loading album tracks…</p>`;
  $('album-modal').classList.remove('hidden');

  try {
    const res = await fetch(`/api/album-tracks?id=${encodeURIComponent(album.albumId)}`);
    const data = await res.json();
    const tracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed({
      ...t,
      cover: t.cover || album.cover,
      album: t.album || album.title,
    }, i));
    state.activeAlbumTracks = tracks;

    if (!tracks.length) {
      listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:20px">Track previews aren't available for this album yet. Try searching the album title in Full Audio YT.</p>`;
      return;
    }

    const startAlbumAtIdx = (idx, { fullOnly = false } = {}) => {
      const tr = tracks[idx];
      if (!tr) return;
      const rest = tracks.slice(idx + 1);
      state.relatedQueueSeq++;
      state.strictQueueContext = 'album';
      state.queueUserEdited = true;
      state.relatedLabel = `Album · ${String(album.title || 'Album').slice(0, 20)}`;
      state.localQueue = rest;
      renderQueue();
      if (fullOnly || tr.source === 'preview') {
        playFullSongForPreview(tr, { keepQueue: true });
      } else {
        playTrack(tr, { startAt: 0, autoPlay: true, keepQueue: true });
      }
      toast(`Playing ${album.title} · ${rest.length} album track${rest.length === 1 ? '' : 's'} next`);
      $('album-modal').classList.add('hidden');
    };

    const playBtn = $('album-play-all-btn');
    const queueBtn = $('album-queue-all-btn');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.addEventListener('click', () => startAlbumAtIdx(0));
    }
    if (queueBtn) {
      queueBtn.disabled = false;
      queueBtn.addEventListener('click', () => {
        state.relatedQueueSeq++;
        state.strictQueueContext = 'album';
        queueManyTracks(tracks);
        $('album-modal').classList.add('hidden');
      });
    }

    listEl.innerHTML = '';
    tracks.forEach((tr, idx) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'album-track-row';
      const dur = tr.fullDuration > 0 ? formatTime(tr.fullDuration) : '0:30';
      rowEl.innerHTML = `
        <span class="album-track-num mono">${tr.trackNumber || idx + 1}</span>
        <div class="album-track-info">
          <p class="album-track-title">${escapeHtml(tr.title)}</p>
          <p class="album-track-artist">${escapeHtml(tr.artist)} · ${dur}</p>
        </div>
        <button type="button" class="card-full-btn" data-alb-full="1">
          <span class="material-symbols-rounded">play_circle</span>
          <span>Full Song</span>
        </button>
        <button type="button" class="icon-btn subtle" data-alb-q="1" aria-label="Queue track">
          <span class="material-symbols-rounded">playlist_add</span>
        </button>
      `;
      rowEl.addEventListener('click', (e) => {
        if (e.target.closest('[data-alb-full]')) {
          e.stopPropagation();
          startAlbumAtIdx(idx, { fullOnly: true });
          return;
        }
        if (e.target.closest('[data-alb-q]')) {
          e.stopPropagation();
          enqueueTrack(tr);
          return;
        }
        startAlbumAtIdx(idx);
      });
      listEl.appendChild(rowEl);
    });
  } catch {
    listEl.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:20px">Could not load tracks right now. Please try again.</p>`;
  }
}

function renderArtistSpotlight() {
  const el = $('artist-spotlight');
  if (!el) return;
  const q = state.searchQuery.trim();
  const ap = state.artistProfile;
  const show = Boolean(q && ap && ap.name);
  el.classList.toggle('hidden', !show);
  if (!show) return;

  const songCnt = ap.songCount || (state.previewSearchResults || []).length;
  const albCnt = ap.albumCount || (state.albumSearchResults || []).length;
  el.innerHTML = `
    <img class="artist-spotlight-bg" src="${escapeHtml(ap.avatar || '/assets/ocean-glass.jpg')}" alt="" aria-hidden="true" />
    <img class="artist-avatar" src="${escapeHtml(ap.avatar || '/assets/ocean-glass.jpg')}" alt="${escapeHtml(ap.name)}" />
    <div class="artist-info">
      <p class="artist-eyebrow">Artist Discography</p>
      <h3 class="artist-name">${escapeHtml(ap.name)}</h3>
      <p class="artist-stats">${escapeHtml(ap.genre || 'Music')} · <strong>${songCnt}</strong> songs · <strong>${albCnt}</strong> albums &amp; singles</p>
    </div>
    <div class="artist-actions">
      <button type="button" id="artist-play-btn" class="pill-btn primary-filled">
        <span class="material-symbols-rounded">play_arrow</span>
        <span>Play All</span>
      </button>
      <button type="button" id="artist-queue-btn" class="pill-btn glass-chip">
        <span class="material-symbols-rounded">playlist_add</span>
        <span>Queue Artist</span>
      </button>
    </div>
  `;

  $('artist-play-btn')?.addEventListener('click', () => {
    const songs = [...(state.previewSearchResults || []), ...(state.fullSearchResults || [])];
    if (!songs.length) return;
    playTrack(songs[0], { startAt: 0, autoPlay: true, keepQueue: true });
    if (songs.length > 1) {
      state.queueUserEdited = true;
      state.relatedLabel = ap.name.slice(0, 22);
      state.localQueue = songs.slice(1, 51);
      renderQueue();
    }
    toast(`Playing ${ap.name} · queued ${Math.min(50, songs.length - 1)} songs`);
  });

  $('artist-queue-btn')?.addEventListener('click', () => {
    const songs = [...(state.previewSearchResults || []), ...(state.fullSearchResults || [])];
    queueManyTracks(songs.slice(0, 60));
  });
}

function renderPaginationBar(totalItems, totalPages, isYtTab = false) {
  const bar = $('pagination-bar');
  if (!bar) return;
  const hasYtMore = isYtTab && Boolean(state.ytNextPageToken) && Boolean(state.ytSearchConfigured || state.ytSessionKey);
  if (totalPages <= 1 && !hasYtMore) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');

  const page = Math.max(1, Math.min(totalPages, state.currentPage));
  const startItem = totalItems > 0 ? (page - 1) * state.pageSize + 1 : 0;
  const endItem = Math.min(totalItems, page * state.pageSize);

  // Build compact numeric page buttons (max 5 visible around current)
  const pages = [];
  const winStart = Math.max(1, page - 2);
  const winEnd = Math.min(totalPages, page + 2);
  if (winStart > 1) {
    pages.push(1);
    if (winStart > 2) pages.push('…');
  }
  for (let i = winStart; i <= winEnd; i++) pages.push(i);
  if (winEnd < totalPages) {
    if (winEnd < totalPages - 1) pages.push('…');
    pages.push(totalPages);
  }

  const pageBtnsHtml = totalPages > 1
    ? `
      <button type="button" class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>
        <span class="material-symbols-rounded">chevron_left</span>
        <span>Prev</span>
      </button>
      ${pages.map((p) => (p === '…'
        ? `<span style="padding:0 4px;color:var(--text-muted)">…</span>`
        : `<button type="button" class="page-btn${p === page ? ' active' : ''}" data-page="${p}">${p}</button>`)).join('')}
      <button type="button" class="page-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>
        <span>Next</span>
        <span class="material-symbols-rounded">chevron_right</span>
      </button>
    `
    : '';

  const ytMoreHtml = hasYtMore
    ? `<button type="button" class="pill-btn primary-tonal" id="yt-load-more-btn" ${state.ytLoadingMore ? 'disabled' : ''}>
         <span class="material-symbols-rounded">add_circle</span>
         <span>${state.ytLoadingMore ? 'Loading…' : 'Load More from YouTube'}</span>
       </button>`
    : '';

  bar.innerHTML = `
    <span class="pagination-meta">Showing ${startItem}–${endItem} of ${totalItems} · Page ${page} of ${Math.max(1, totalPages)}</span>
    <div class="pagination-btns">
      ${pageBtnsHtml}
      ${ytMoreHtml}
    </div>
  `;

  bar.querySelectorAll('[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.page);
      if (!target || target < 1 || target > totalPages || target === state.currentPage) return;
      state.currentPage = target;
      renderTrackGrid();
      $('view-listen')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  $('yt-load-more-btn')?.addEventListener('click', loadMoreYouTubePage);
}

async function loadMoreYouTubePage() {
  const q = state.searchQuery.trim();
  if (!q || !state.ytNextPageToken || state.ytLoadingMore) return;
  state.ytLoadingMore = true;
  renderTrackGrid();
  try {
    const ytData = await searchYouTubeCatalog(q, state.ytSessionKey, {
      audioBias: state.ytAudioRefined,
      maxResults: 24,
      pageToken: state.ytNextPageToken,
      queryArtist: q,
    });
    state.ytNextPageToken = ytData?.nextPageToken || '';
    const existing = new Set((state.ytSearchResults || []).map((t) => t.trackKey));
    const added = (ytData?.results || []).map((item) => buildYtTrackObj(item)).filter((t) => !existing.has(t.trackKey));
    state.ytSearchResults = [...(state.ytSearchResults || []), ...added];
    const origAdded = added.filter((r) => !r.isShort && !r.isNonMusicVideo && !r.isLyricOrEdit);
    const audioAdded = origAdded.length ? origAdded : added.filter((r) => !r.isShort && !r.isNonMusicVideo);
    state.ytAudioResults = [...(state.ytAudioResults || []), ...(audioAdded.length ? audioAdded : added.filter((r) => !r.isShort))];
    state.ytVideoResults = [...(state.ytVideoResults || []), ...added];
    toast(`Loaded ${added.length} more YouTube tracks`);
    state.currentPage = Math.max(1, Math.ceil(((state.searchTab === 'yt-audio' ? state.ytAudioResults : state.ytVideoResults) || []).length / state.pageSize));
  } catch (err) {
    if (err?.code === 'quotaExceeded') {
      state.ytQuotaExhausted = true;
      updateQuotaBanner();
    }
    toast(err.message || 'Could not load more YouTube tracks.');
  } finally {
    state.ytLoadingMore = false;
    renderYouTubeSearchPanel();
    renderTrackGrid();
  }
}

function renderTrackGrid() {
  const grid = $('track-grid');
  grid.innerHTML = '';
  grid.classList.remove('is-chart-list');

  let list = [];
  const q = state.searchQuery.trim();
  if ((q && state.searchTab === 'albums') || (!q && state.activeView === 'albums')) {
    const mergedAlbums = [];
    const seenAlb = new Set();
    const rawAlbs = (q && Array.isArray(state.albumSearchResults))
      ? state.albumSearchResults
      : [...(state.latestAlbums || []), ...(state.trendingAlbums || [])];
    rawAlbs.forEach((a) => {
      const k = a?.albumId || `${a?.title || ''}|${a?.artist || ''}`;
      if (!k || seenAlb.has(k)) return;
      seenAlb.add(k);
      mergedAlbums.push(a);
    });
    const albList = mergedAlbums;
    state.lastVisibleTracks = [];
    state.lastFullList = [];
    if (!albList.length) {
      grid.innerHTML = `<div class="glass-panel lib-empty" style="grid-column:1/-1">${state.ytSearchBusy ? 'Loading albums &amp; artwork…' : 'No albums found yet — try searching an artist like "Arijit Singh" or "The Weeknd".'}</div>`;
      renderPaginationBar(0, 1, false);
      return;
    }
    const totalPages = Math.max(1, Math.ceil(albList.length / state.pageSize));
    state.currentPage = Math.max(1, Math.min(totalPages, state.currentPage));
    const sliceStart = (state.currentPage - 1) * state.pageSize;
    albList.slice(sliceStart, sliceStart + state.pageSize).forEach((alb) => grid.appendChild(buildAlbumCardEl(alb)));
    renderPaginationBar(albList.length, totalPages, false);
    return;
  }

  if (q && (state.fullSearchResults !== null || state.previewSearchResults !== null || state.ytSearchResults !== null)) {
    if (state.searchTab === 'songs') {
      const prevs = state.previewSearchResults || [];
      const fulls = state.fullSearchResults || [];
      const maxLen = Math.max(prevs.length, fulls.length);
      for (let i = 0; i < maxLen; i++) {
        if (prevs[i]) list.push(prevs[i]);
        if (fulls[i]) list.push(fulls[i]);
      }
    } else if (state.searchTab === 'yt-audio') {
      list = state.ytAudioResults || [];
    } else if (state.searchTab === 'yt-video') {
      list = state.ytVideoResults || [];
    } else {
      const ql = q.toLowerCase();
      list = [...state.tracks, ...state.localTracks].filter((t) =>
        (t.title || '').toLowerCase().includes(ql) ||
        (t.artist || '').toLowerCase().includes(ql) ||
        (t.genre || '').toLowerCase().includes(ql)
      );
    }
  } else if (state.activeView === 'myfiles') {
    const totalMb = state.localTracks.reduce((acc, t) => acc + (Number(t.sizeMb) || 0), 0);
    const upBar = document.createElement('div');
    upBar.className = 'glass-panel myfiles-hero';
    upBar.style.gridColumn = '1 / -1';
    upBar.innerHTML = `
      <div>
        <strong>Persistent Device Library · ${state.localTracks.length} file${state.localTracks.length === 1 ? '' : 's'}${totalMb ? ` (${totalMb.toFixed(1)} MB)` : ''}</strong>
        <p style="margin:3px 0 0;font-size:12.5px;color:var(--text-secondary)">All MP3, WAV, Opus, M4A &amp; OGG songs you upload stay saved right here automatically — even after refreshing or reopening the app.</p>
      </div>
      <label class="pill-btn primary-filled file-label" for="local-file-input">
        <span class="material-symbols-rounded">cloud_upload</span>
        <span>Upload Music</span>
      </label>
    `;
    grid.appendChild(upBar);
    list = [...state.localTracks];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'glass-panel lib-empty';
      empty.style.gridColumn = '1 / -1';
      empty.textContent = 'No uploaded songs yet — tap "Upload Music" above or drag & drop audio files anywhere on Opal.';
      grid.appendChild(empty);
      state.lastFullList = [];
      state.lastVisibleTracks = [];
      renderPaginationBar(0, 1, false);
      return;
    }
  } else if (state.activeView === 'trending') {
    list = state.top100Tracks.length
      ? state.top100Tracks
      : (state.trendingTracks.length ? state.trendingTracks : STUDIO_TRACKS);
  } else {
    if (state.activeView === 'youtube') {
      list = state.tracks.filter((t) => t.source === 'youtube');
    } else if (state.activeView === 'studio') {
      list = state.tracks.filter((t) => t.source === 'studio');
    } else {
      const seenKeys = new Set();
      const dedupe = (arr) => arr.filter((t) => {
        if (!t || seenKeys.has(t.trackKey)) return false;
        seenKeys.add(t.trackKey);
        return true;
      });
      if (state.filter === 'songs') {
        list = dedupe([...state.trendingTracks, ...STUDIO_TRACKS]);
      } else {
        const combined = dedupe([...state.trendingTracks, ...state.tracks, ...state.localTracks]);
        if (state.filter === 'all') list = combined;
        else if (state.filter === 'downloadable') list = combined.filter((t) => t.source === 'studio' || (t.source === 'stream' && t.isDownloadable) || t.source === 'local');
        else list = combined.filter((t) => t.source === state.filter);
      }
    }

    if (state.activeGenre && state.activeGenre !== 'All') {
      if (state.activeGenre === 'Live Radio') list = list.filter((t) => Boolean(t.isLive));
      else list = list.filter((t) => (t.genre || t.mood) === state.activeGenre);
    }

    if (q) {
      const ql = q.toLowerCase();
      list = list.filter((t) =>
        (t.title || '').toLowerCase().includes(ql) ||
        (t.artist || '').toLowerCase().includes(ql) ||
        (t.genre || '').toLowerCase().includes(ql)
      );
    }
  }

  state.lastFullList = list;
  const isYtTab = Boolean(q && (state.searchTab === 'yt-audio' || state.searchTab === 'yt-video'));
  if (list.length === 0) {
    const emptyMsg = state.ytSearchBusy || state.top100Loading
      ? 'Loading charts, discography &amp; artwork right inside Opal…'
      : 'No tracks in this tab yet. Try "Songs", "Albums", "Full Audio YT", another genre, or paste any YouTube link.';
    grid.innerHTML = `<div class="glass-panel lib-empty" style="grid-column:1/-1">${emptyMsg}</div>`;
    renderPaginationBar(0, 1, isYtTab);
    return;
  }

  // Dedicated full ranked #1 → #100 list view on the Top 100 tab (Apple Music / Spotify style).
  if (state.activeView === 'trending' && !q) {
    grid.classList.add('is-chart-list');
    state.lastVisibleTracks = list;
    renderPaginationBar(0, 1, false);
    if (state.top100Loading && !state.top100Tracks.length) {
      grid.innerHTML = `<div class="glass-panel lib-empty">Loading live Top 100 chart…</div>`;
      return;
    }
    list.forEach((track, idx) => {
      const rank = track.rank || (idx + 1);
      const isCurrent = state.currentTrack?.trackKey === track.trackKey;
      const cov = safeCover(track);
      const qi = getAudioQualityInfo(track);
      const durLabel = track.fullDuration > 0
        ? formatTime(track.fullDuration)
        : (track.duration > 0 ? formatTime(track.duration) : 'Stream');
      const row = document.createElement('article');
      row.className = `chart-row glass-panel${isCurrent ? ' current' : ''}`;
      const podiumClass = rank <= 3 ? ` rank-${rank}` : '';
      row.innerHTML = `
        <span class="chart-rank mono${podiumClass}">${rank}</span>
        <div class="chart-cover-wrap">
          <img src="${escapeHtml(cov)}" alt="${escapeHtml(track.title)}" loading="lazy" />
          <span class="chart-play-overlay" aria-hidden="true">
            <span class="material-symbols-rounded">${isCurrent && state.isPlaying ? 'pause' : 'play_arrow'}</span>
          </span>
        </div>
        <div class="chart-meta">
          <h3 class="chart-title">${escapeHtml(track.title)}</h3>
          <p class="chart-artist">${escapeHtml(track.artist)}${track.album ? ` · <span>${escapeHtml(track.album)}</span>` : ''}</p>
        </div>
        <span class="chart-genre-pill"><span class="quality-chip-inline ${qi.tier}">${escapeHtml(qi.short)}</span></span>
        <span class="chart-dur mono">${durLabel}</span>
        <div class="chart-actions">
          <button type="button" class="icon-btn subtle" data-act="savepl" title="Save to playlist" aria-label="Save to playlist">
            <span class="material-symbols-rounded">library_music</span>
          </button>
          <button type="button" class="icon-btn subtle" data-act="queue" title="Add to queue" aria-label="Add to queue">
            <span class="material-symbols-rounded">playlist_add</span>
          </button>
          <button type="button" class="icon-btn subtle" data-act="download" title="Track options" aria-label="Track options">
            <span class="material-symbols-rounded">download</span>
          </button>
        </div>
      `;
      row.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-act]');
        if (btn) {
          e.stopPropagation();
          if (btn.dataset.act === 'savepl') openPlaylistModal(track);
          if (btn.dataset.act === 'queue') enqueueTrack(track);
          if (btn.dataset.act === 'download') openDownloadModal(track);
          return;
        }
        if (isCurrent && state.isPlaying) pauseCurrent();
        else if (isCurrent) resumeCurrent();
        else if (track.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(track);
        else playTrack(track);
      });
      grid.appendChild(row);
    });
    return;
  }

  const totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
  state.currentPage = Math.max(1, Math.min(totalPages, state.currentPage));
  const sliceStart = (state.currentPage - 1) * state.pageSize;
  const pageItems = list.slice(sliceStart, sliceStart + state.pageSize);
  state.lastVisibleTracks = pageItems;
  renderPaginationBar(list.length, totalPages, isYtTab);

  pageItems.forEach((track) => {
    const isCurrent = state.currentTrack?.trackKey === track.trackKey;
    const card = document.createElement('article');
    card.className = `track-card glass-panel${isCurrent ? ' current' : ''}`;
    const chipLabel =
      track.source === 'studio' ? 'Studio · WAV' :
      track.source === 'stream' ? (track.isDownloadable ? 'Full stream' : 'Full Track') :
      track.source === 'preview' ? ((state.ytSearchConfigured || state.ytSessionKey) ? 'Full Song' : '30s Preview') :
      track.source === 'youtube' ? (track.isLive ? 'Live Radio' : (track.isTopic ? 'Original Audio' : (track.isOriginalOfficial ? 'Official' : (track.isAudioTrack ? 'Audio · YT' : 'Video')))) :
      'My File';
    const dlBadge = track.source === 'studio' ? '<span class="card-dl-badge">.WAV / .MP4</span>' : '';
    const eqHtml = isCurrent && state.isPlaying ? `<span class="eq-bars" aria-hidden="true"><i></i><i></i><i></i></span>` : '';
    const durLabel = track.isLive ? 'LIVE' : (track.duration > 0 ? formatTime(track.duration) : (track.isAudioTrack ? 'Full Song' : 'Stream'));
    const qi = getAudioQualityInfo(track);
    const qualBadge = `<span class="card-quality-badge ${qi.tier}">${escapeHtml(qi.short)}</span>`;
    const genreBadge = track.genre ? `<span class="card-genre-chip">${escapeHtml(track.genre)}</span>` : '';
    const fullSongBtn = track.source === 'preview'
      ? `<button type="button" class="card-full-btn" data-act="fullsong" title="Play full song in Audio Mode"><span class="material-symbols-rounded">play_circle</span><span>Full Song</span></button>`
      : `<span class="card-dur">${eqHtml}${durLabel}</span>`;
    const cov = safeCover(track);
    const isYtLetterbox = /i\.ytimg\.com\/vi\/[^/]+\/hqdefault/i.test(cov);

    card.innerHTML = `
      <div class="card-art-wrap">
        <img class="art-main${isYtLetterbox ? ' yt-crop' : ''}" src="${escapeHtml(cov)}" alt="${escapeHtml(track.title)}" loading="lazy" />
        <div class="card-badge-row">
          <span class="card-source-chip" style="position:static">${chipLabel}</span>
          ${qualBadge}
        </div>
        <button type="button" class="card-play-fab" aria-label="Play ${escapeHtml(track.title)}">
          <span class="material-symbols-rounded">${isCurrent && state.isPlaying ? 'pause' : 'play_arrow'}</span>
        </button>
      </div>
      <div class="card-meta">
        <h3 class="card-title">${escapeHtml(track.title)}</h3>
        <p class="card-artist">${escapeHtml(track.artist)}${dlBadge ? ` · ${dlBadge}` : ''}</p>
      </div>
      <div class="card-footer-actions">
        ${fullSongBtn}
        <div class="card-mini-btns">
          <button type="button" class="icon-btn subtle" data-act="savepl" title="Save to playlist" aria-label="Save to playlist">
            <span class="material-symbols-rounded">library_music</span>
          </button>
          <button type="button" class="icon-btn subtle" data-act="queue" title="Add to queue" aria-label="Add to queue">
            <span class="material-symbols-rounded">playlist_add</span>
          </button>
          <button type="button" class="icon-btn subtle" data-act="download" title="Track options" aria-label="Track options">
            <span class="material-symbols-rounded">download</span>
          </button>
          ${track.source === 'local' ? `<button type="button" class="icon-btn subtle" data-act="delLocal" title="Delete saved file" aria-label="Delete saved file"><span class="material-symbols-rounded">delete</span></button>` : ''}
        </div>
      </div>
    `;

    card.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) {
        e.stopPropagation();
        if (btn.dataset.act === 'fullsong') playFullSongForPreview(track);
        if (btn.dataset.act === 'savepl') openPlaylistModal(track);
        if (btn.dataset.act === 'queue') enqueueTrack(track);
        if (btn.dataset.act === 'download') openDownloadModal(track);
        if (btn.dataset.act === 'delLocal') deleteLocalTrack(track.trackKey);
        return;
      }
      if (track.source === 'youtube') {
        if (state.searchTab === 'yt-video') state.ytViewMode = 'video';
        else if (state.searchTab === 'yt-audio') state.ytViewMode = 'audio';
      }
      if (isCurrent && state.isPlaying) {
        pauseCurrent();
      } else if (isCurrent) {
        resumeCurrent();
      } else if (track.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
        playFullSongForPreview(track);
      } else {
        playTrack(track);
      }
    });

    attach3DTilt(card, null, 8);
    grid.appendChild(card);
  });
}

function safeCover(track) {
  if (track?.cover && !/i\.ytimg\.com/i.test(track.cover)) {
    return upgradeArtUrl(track.cover);
  }
  return upgradeArtUrl(track?.ytThumb || track?.cover || '/assets/ocean-glass.jpg');
}

function renderQueue() {
  const isParty = Boolean(state.partyRoom);
  const queue = isParty ? state.partyQueue : state.localQueue;
  $('queue-scope-label').textContent = isParty
    ? `Party Queue · ${state.partyRoom.code}`
    : (state.relatedLabel ? `Related · ${state.relatedLabel}` : 'Up Next Queue');
  const subEl = $('queue-scope-sub');
  if (subEl) {
    subEl.textContent = isParty
      ? (state.partyAutoBusy
          ? 'Finding songs like this for everyone…'
          : (state.partyAutoQueue
              ? 'Synced live · Auto-queues similar songs when you play'
              : 'Synced live · Manual room queue'))
      : (state.autoRelatedQueue
          ? 'Related songs + shuffled random picks across the catalog'
          : 'Auto-Radio paused — manual queue');
  }
  const radioBtn = $('auto-radio-btn');
  if (radioBtn) {
    radioBtn.classList.remove('hidden');
    radioBtn.classList.toggle('active', Boolean(isParty ? state.partyAutoQueue : state.autoRelatedQueue));
    radioBtn.title = isParty
      ? 'Automatically add songs like what you play into the Party Queue'
      : 'Automatically queue related + random music for each song';
  }
  const randomBtn = $('queue-random-mix-btn');
  if (randomBtn) randomBtn.classList.toggle('hidden', isParty);
  const moreBtn = $('queue-more-similar-btn');
  if (moreBtn) {
    moreBtn.classList.toggle('hidden', false);
    moreBtn.disabled = Boolean(isParty && state.partyAutoBusy);
  }
  $('queue-count').textContent = String(queue.length);
  const wrap = $('queue-list');
  wrap.innerHTML = '';

  if (queue.length === 0) {
    wrap.innerHTML = isParty
      ? `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:24px 10px;">Party queue is empty. Play a song or tap <strong>+5 Like</strong> to fill it with synced music!</p>`
      : `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:24px 10px;">Your queue is empty. Tap <strong>Random</strong>, <strong>+5 Like</strong>, or + on any song.</p>`;
    return;
  }

  const qf = String(state.queueFilter || '').trim().toLowerCase();
  const visibleEntries = queue
    .map((raw, idx) => ({ raw, idx, t: hydrateTrack(raw) }))
    .filter(({ t }) => !qf || (t.title || '').toLowerCase().includes(qf) || (t.artist || '').toLowerCase().includes(qf));

  if (visibleEntries.length === 0) {
    wrap.innerHTML = `<p style="font-size:13px;color:var(--text-muted);text-align:center;padding:18px 10px;">No queued songs match "${escapeHtml(state.queueFilter)}".</p>`;
    return;
  }

  const memberProfiles = state.partyRoom?.memberProfiles || {};
  visibleEntries.forEach(({ raw, idx, t }) => {
    const row = document.createElement('div');
    row.className = 'queue-item';
    let tagLabel = '';
    if (isParty) {
      if (state.autoQueuedPartyKeys.has(t.trackKey)) tagLabel = 'Auto · Similar';
      else if (raw.addedBy && memberProfiles[raw.addedBy]?.name) {
        tagLabel = `by ${String(memberProfiles[raw.addedBy].name).split(' ')[0].slice(0, 12)}`;
      }
    } else {
      tagLabel = raw.userPinned ? 'Pinned' : (raw.reason || (raw.isRelated ? 'Related' : ''));
    }
    const moveBtns = !isParty
      ? `<button type="button" class="icon-btn subtle" data-pnext="${idx}" title="Play Next" aria-label="Play next" ${idx === 0 ? 'disabled' : ''}>
           <span class="material-symbols-rounded">vertical_align_top</span>
         </button>
         <button type="button" class="icon-btn subtle" data-up="${idx}" aria-label="Move up" ${idx === 0 ? 'disabled' : ''}>
           <span class="material-symbols-rounded">arrow_upward</span>
         </button>
         <button type="button" class="icon-btn subtle" data-dn="${idx}" aria-label="Move down" ${idx === queue.length - 1 ? 'disabled' : ''}>
           <span class="material-symbols-rounded">arrow_downward</span>
         </button>`
      : '';
    row.innerHTML = `
      <img src="${escapeHtml(safeCover(t))}" alt="" loading="lazy" />
      <div class="queue-item-meta">
        <p class="queue-item-title">${escapeHtml(t.title)}</p>
        <p class="queue-item-artist">${escapeHtml(t.artist)}${tagLabel ? `<span class="queue-item-tag">${escapeHtml(tagLabel)}</span>` : ''}</p>
      </div>
      <div class="queue-row-actions">
        ${moveBtns}
        <button type="button" class="icon-btn subtle" data-rm="${idx}" aria-label="Remove from queue">
          <span class="material-symbols-rounded">close</span>
        </button>
      </div>
    `;
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-pnext]')) {
        e.stopPropagation();
        if (idx > 0) {
          state.queueUserEdited = true;
          const [picked] = state.localQueue.splice(idx, 1);
          state.localQueue.unshift({ ...picked, userPinned: true });
          renderQueue();
          toast(`Playing next: ${t.title}`);
        }
        return;
      }
      if (e.target.closest('[data-up]')) {
        e.stopPropagation();
        if (idx > 0) {
          state.queueUserEdited = true;
          const tmp = state.localQueue[idx - 1];
          state.localQueue[idx - 1] = state.localQueue[idx];
          state.localQueue[idx] = tmp;
          renderQueue();
        }
        return;
      }
      if (e.target.closest('[data-dn]')) {
        e.stopPropagation();
        if (idx < state.localQueue.length - 1) {
          state.queueUserEdited = true;
          const tmp = state.localQueue[idx + 1];
          state.localQueue[idx + 1] = state.localQueue[idx];
          state.localQueue[idx] = tmp;
          renderQueue();
        }
        return;
      }
      if (e.target.closest('[data-rm]')) {
        e.stopPropagation();
        if (isParty) partyManager.removeFromPartyQueue(raw.queueDocId).catch((err) => toast(err.message));
        else {
          state.queueUserEdited = true;
          state.localQueue.splice(idx, 1);
          renderQueue();
        }
        return;
      }
      if (isParty) partyManager.removeFromPartyQueue(raw.queueDocId).catch(() => {});
      else {
        state.queueUserEdited = true;
        state.localQueue.splice(idx, 1);
        renderQueue();
      }
      if (t.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
        playFullSongForPreview(t, { keepQueue: true });
      } else {
        playTrack(t, { keepQueue: true });
      }
    });
    wrap.appendChild(row);
  });
}

function queueManyTracks(tracks) {
  const valid = (tracks || []).filter(Boolean);
  if (!valid.length) {
    toast('No tracks visible to queue right now.');
    return;
  }
  state.queueUserEdited = true;
  const existing = new Set(state.localQueue.map((t) => t.trackKey));
  const added = [];
  valid.forEach((t) => {
    if (!existing.has(t.trackKey)) {
      existing.add(t.trackKey);
      state.localQueue.push(t);
      added.push(t);
    }
  });
  renderQueue();
  setSideTab('queue');
  toast(added.length ? `Queued ${added.length} track${added.length === 1 ? '' : 's'} into Up Next!` : 'All of those tracks are already in your queue.');
}

function buildTasteContext(seedTrack) {
  const taste = loadTasteProfile();
  const likedArtists = new Set();
  const likedGenres = new Set();
  (state.savedTracks || []).forEach((s) => {
    const ak = primaryArtistKey(s?.artist);
    if (ak && ak.length > 1) likedArtists.add(ak);
    const gk = String(s?.genre || '').toLowerCase().trim();
    if (gk && gk.length > 2) likedGenres.add(gk);
  });
  const recentSet = new Set([
    ...(taste.recent || []).slice(0, 18),
    ...(state.playHistory || []).slice(-18).map((h) => h?.trackKey).filter(Boolean),
  ]);
  if (seedTrack?.trackKey) recentSet.add(seedTrack.trackKey);
  return { taste, likedArtists, likedGenres, recentSet };
}

function scoreCandidateForTaste(track, seedTrack, tCtx) {
  let sc = Number(track?.recScore) || 0;
  const seedArtist = primaryArtistKey(seedTrack?.artist);
  const seedGenre = String(seedTrack?.genre || '').toLowerCase().trim();
  const aKey = primaryArtistKey(track?.artist);
  const gKey = String(track?.genre || '').toLowerCase().trim();
  const sess = state.sessionTaste || { artists: {}, genres: {}, listenedKeys: new Set() };
  const now = Date.now();

  if (sc === 0) {
    if (seedArtist && seedArtist.length > 2 && aKey.includes(seedArtist)) sc += 24;
    if (seedGenre && seedGenre.length > 2 && gKey === seedGenre) sc += 12;
    if (track?.source === 'stream') sc += track?.isDownloadable ? 7 : 3;
    if (state.cinemaMode && track?.source === 'youtube') sc += 16;
  }

  if (aKey && tCtx.likedArtists.has(aKey)) sc += 15;
  if (gKey && tCtx.likedGenres.has(gKey)) sc += 9;

  // Live session momentum adapts immediately as you keep listening!
  const sessArt = Number(sess.artists?.[aKey]) || 0;
  const sessGen = Number(sess.genres?.[gKey]) || 0;
  sc += Math.max(-14, Math.min(18, sessArt * 3.2));
  sc += Math.max(-6, Math.min(10, sessGen * 2));

  const artistPlays = Number(tCtx.taste.artists?.[aKey]) || 0;
  const genrePlays = Number(tCtx.taste.genres?.[gKey]) || 0;
  sc += Math.min(14, artistPlays * 2.5);
  sc += Math.min(8, genrePlays * 1.6);

  const skipEntry = tCtx.taste.skips?.[track?.trackKey];
  if (skipEntry && now - (skipEntry.at || 0) < 24 * 60 * 60 * 1000) sc -= 48;

  const artistRecentlySkipped = Object.values(tCtx.taste.skips || {}).some(
    (e) => e && e.artist === aKey && now - (e.at || 0) < 2 * 60 * 60 * 1000
  );
  if (artistRecentlySkipped && aKey !== seedArtist) sc -= 12;

  if (tCtx.recentSet.has(track?.trackKey) || sess.listenedKeys?.has(track?.trackKey)) sc -= 28;
  if (track?.cover && track.cover.includes('1200x1200')) sc += 3;
  return sc;
}

function computeMatchPercent(track, seedTrack = state.currentTrack) {
  if (!track) return 80;
  const sc = scoreCandidateForTaste(track, seedTrack, buildTasteContext(seedTrack));
  return Math.max(72, Math.min(99, Math.round(74 + Math.max(0, sc) * 0.42)));
}

function reRankQueueByLiveTaste() {
  if (state.partyRoom || !state.autoRelatedQueue || state.strictQueueContext || state.queueUserEdited || state.localQueue.length < 4) return;
  const pinned = state.localQueue.filter((q) => q && q.userPinned);
  const unpinned = state.localQueue.filter((q) => q && !q.userPinned);
  if (unpinned.length < 3) return;
  // Preserve the immediate next track so playback doesn't surprise-jump, re-rank everything after it!
  const immediate = unpinned.slice(0, 1);
  const rest = diversifyClientQueue(unpinned.slice(1), state.currentTrack, unpinned.length - 1).map((t) => {
    const aKey = primaryArtistKey(t?.artist);
    const seedKey = primaryArtistKey(state.currentTrack?.artist);
    const sessArt = Number(state.sessionTaste?.artists?.[aKey]) || 0;
    const reason = t.reason || (aKey && aKey === seedKey ? 'Same Artist' : (sessArt >= 3 ? 'Your Taste' : 'Similar Vibe'));
    return { ...t, reason, matchPct: computeMatchPercent(t) };
  });
  state.localQueue = [...pinned, ...immediate, ...rest];
  renderQueue();
}

function diversifyClientQueue(tracks, seedTrack, maxTotal = 40) {
  const tCtx = buildTasteContext(seedTrack);
  const seedArtist = primaryArtistKey(seedTrack?.artist);
  const scored = tracks.map((track) => ({
    track,
    aKey: primaryArtistKey(track?.artist) || 'unknown',
    score: scoreCandidateForTaste(track, seedTrack, tCtx),
  }));
  scored.sort((a, b) => b.score - a.score);

  const out = [];
  const counts = new Map();
  let lastArtist = '';
  let streak = 0;

  while (scored.length > 0 && out.length < maxTotal) {
    let pickIdx = 0;
    let bestAdj = -Infinity;
    const scan = Math.min(scored.length, 16);
    for (let i = 0; i < scan; i++) {
      const c = scored[i];
      const used = counts.get(c.aKey) || 0;
      let adj = c.score;
      if (c.aKey === lastArtist && streak >= 2) adj -= 38;
      else if (c.aKey === lastArtist && streak === 1) adj -= 10;
      adj -= used * (c.aKey === seedArtist ? 4 : 7.5);
      if (adj > bestAdj) {
        bestAdj = adj;
        pickIdx = i;
      }
    }
    const [picked] = scored.splice(pickIdx, 1);
    counts.set(picked.aKey, (counts.get(picked.aKey) || 0) + 1);
    if (picked.aKey === lastArtist) streak += 1;
    else {
      lastArtist = picked.aKey;
      streak = 1;
    }
    out.push(picked.track);
  }
  return out;
}

function antiClumpShuffle(list) {
  const pool = [...(list || [])].filter(Boolean);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (let i = 1; i < pool.length; i++) {
    const prevA = primaryArtistKey(pool[i - 1]?.artist);
    if (prevA && primaryArtistKey(pool[i]?.artist) === prevA) {
      const swapIdx = pool.findIndex((t, idx) => idx > i && primaryArtistKey(t?.artist) !== prevA);
      if (swapIdx > i) [pool[i], pool[swapIdx]] = [pool[swapIdx], pool[i]];
    }
  }
  return pool;
}

function getAllCachedYtTracks() {
  const out = [];
  const seen = new Set();
  const push = (t) => {
    if (!t || !t.youtubeId || !/^[A-Za-z0-9_-]{11}$/.test(t.youtubeId)) return;
    const key = t.trackKey || `yt-${t.youtubeId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      ...t,
      id: t.id || key,
      trackKey: key,
      source: 'youtube',
      provider: t.provider || 'YouTube',
    });
  };
  (state.ytAudioResults || []).forEach(push);
  (state.ytVideoResults || []).forEach(push);
  if (state.fullSongCache && typeof state.fullSongCache.values === 'function') {
    for (const v of state.fullSongCache.values()) push(v);
  }
  try {
    const raw = JSON.parse(localStorage.getItem('opal_yt_cache_v1') || '{}');
    if (raw && typeof raw === 'object') {
      Object.values(raw).forEach((entry) => {
        if (Array.isArray(entry?.results)) entry.results.forEach(push);
      });
    }
  } catch { /* ignore */ }
  return out;
}

function getRandomDiscoveryPool(excludeSet = new Set()) {
  const dislikes = loadDislikes();
  const seen = new Set(excludeSet);
  const out = [];
  const sources = [
    ...(state.top100Tracks || []),
    ...(state.trendingTracks || []),
    ...(state.forYouTracks || []),
    ...(state.ytAudioResults || []),
    ...getAllCachedYtTracks(),
    ...(state.savedTracks || []),
    ...STUDIO_TRACKS,
    ...ALL_INITIAL_TRACKS,
  ];
  sources.forEach((t) => {
    if (!t || !t.trackKey || seen.has(t.trackKey) || dislikes.has(t.trackKey)) return;
    seen.add(t.trackKey);
    out.push(t);
  });
  return out;
}

function canControlPartyRoom() {
  const room = state.partyRoom;
  if (!room) return false;
  const uid = auth.currentUser?.uid;
  return Boolean(uid && (room.hostId === uid || room.allowGuestControl));
}

async function populatePartyRelatedQueue(seedTrack, { force = false, maxAdd = 5 } = {}) {
  if (!state.partyRoom || !seedTrack) return;
  if (!canControlPartyRoom()) {
    if (force) toast('Only the host can control this room queue right now.');
    return;
  }
  if (!force && !state.partyAutoQueue) return;
  if (state.partyAutoBusy) return;
  if (!force && state.partyQueue.length >= 6) return;

  const toAdd = Math.min(maxAdd, Math.max(0, 38 - state.partyQueue.length));
  if (toAdd <= 0) {
    if (force) toast('Party queue is already full (38+ songs).');
    return;
  }

  state.partyAutoBusy = true;
  renderQueue();
  try {
    const existingKeys = new Set([
      seedTrack.trackKey,
      ...state.partyQueue.map((q) => q?.trackKey).filter(Boolean),
    ]);
    const dislikes = loadDislikes();
    const artistShort = String(seedTrack.artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim().toLowerCase();
    const genreLower = String(seedTrack.genre || '').toLowerCase().trim();
    const titleWords = String(seedTrack.title || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);

    const scorePartyCand = (t) => {
      let sc = 0;
      const a = String(t.artist || '').toLowerCase();
      const ti = String(t.title || '').toLowerCase();
      const g = String(t.genre || '').toLowerCase();
      if (artistShort && artistShort.length > 2 && (a.includes(artistShort) || ti.includes(artistShort))) sc += 32;
      if (genreLower && genreLower.length > 2 && g.includes(genreLower)) sc += 16;
      if (titleWords.some((w) => ti.includes(w))) sc += 6;
      if (t.source === 'youtube') sc += 8;
      if (t.isTopic) sc += 8;
      if (t.isAudioTrack || t.isOriginalOfficial) sc += 6;
      if (t.isLongMix || (!t.isLive && Number(t.duration) > 660)) sc -= 40;
      if (t.isLyricOrEdit) sc -= 12;
      sc += Math.random() * 6;
      return sc;
    };

    const gatherLocal = () => {
      const seen = new Set(existingKeys);
      const pool = [];
      [...getAllCachedYtTracks(), ...STUDIO_TRACKS].forEach((t) => {
        if (!t || (t.source !== 'youtube' && t.source !== 'studio')) return;
        if (t.isShort || t.isNonMusicVideo || t.isLongMix || (!t.isLive && Number(t.duration) > 660)) return;
        const key = t.trackKey || (t.youtubeId ? `yt-${t.youtubeId}` : '');
        if (!key || seen.has(key) || dislikes.has(key)) return;
        seen.add(key);
        pool.push({ ...t, trackKey: key, sc: scorePartyCand(t) });
      });
      return pool.sort((a, b) => b.sc - a.sc);
    };

    let candidates = gatherLocal();

    // Optional single lean YouTube search if forced (+5 Like This) or local YT cache lacks matches for this artist.
    const artistMatches = candidates.filter((c) => c.sc >= 24).length;
    const canSearchYt = !state.ytQuotaExhausted && (state.ytSearchConfigured || state.ytSessionKey);
    if (canSearchYt && (force || (artistMatches < 2 && state.lastPartyAutoKey !== seedTrack.trackKey)) && artistShort.length > 1) {
      state.lastPartyAutoKey = seedTrack.trackKey;
      try {
        const displayArtist = String(seedTrack.artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim();
        const ytRes = await searchYouTubeCatalog(`${displayArtist} official audio`, state.ytSessionKey, {
          audioBias: true,
          maxResults: 14,
          queryArtist: displayArtist,
        });
        if (Array.isArray(ytRes?.results) && ytRes.results.length) {
          state.ytAudioResults = [...ytRes.results, ...(state.ytAudioResults || [])].slice(0, 60);
          candidates = gatherLocal();
        }
      } catch (err) {
        if (err?.code === 'quotaExceeded') {
          state.ytQuotaExhausted = true;
          updateQuotaBanner();
        }
      }
    }

    // Pick diverse top matches (fallback to anti-clump shuffle of cached/studio pool).
    const strong = candidates.filter((c) => c.sc >= 14);
    const ordered = strong.length >= toAdd ? strong : [...strong, ...antiClumpShuffle(candidates.filter((c) => c.sc < 14))];
    const picked = [];
    const seenArt = new Map();
    for (const cand of ordered) {
      if (picked.length >= toAdd) break;
      const ak = primaryArtistKey(cand.artist) || 'x';
      if ((seenArt.get(ak) || 0) >= 2 && ordered.length > toAdd * 2) continue;
      seenArt.set(ak, (seenArt.get(ak) || 0) + 1);
      picked.push(cand);
    }

    if (!picked.length) {
      if (force) toast('No compatible YouTube or Studio songs cached yet — try searching an artist!');
      return;
    }

    let addedCount = 0;
    for (const item of picked) {
      if (!state.partyRoom) break;
      try {
        await partyManager.addToPartyQueue(item);
        state.autoQueuedPartyKeys.add(item.trackKey);
        addedCount += 1;
      } catch {
        break;
      }
    }
    if (addedCount > 0) {
      toast(force
        ? `Added ${addedCount} similar song${addedCount === 1 ? '' : 's'} to Party Queue!`
        : `Party Auto-Queue added ${addedCount} song${addedCount === 1 ? '' : 's'} like "${seedTrack.title}"`);
    }
  } finally {
    state.partyAutoBusy = false;
    renderQueue();
  }
}

function fillRandomQueue() {
  if (state.partyRoom) {
    toast('Use "+5 Like" inside Party rooms to add synced songs together.');
    return;
  }
  const pinned = state.localQueue.filter((q) => q && q.userPinned);
  const exclude = new Set([state.currentTrack?.trackKey, ...pinned.map((q) => q.trackKey)].filter(Boolean));
  const pool = antiClumpShuffle(getRandomDiscoveryPool(exclude))
    .slice(0, Math.max(0, 50 - pinned.length))
    .map((t) => ({ ...t, isRelated: true, reason: t.reason || 'Random Pick' }));
  if (!pool.length) {
    toast('Loading catalog tracks — try Random again in a moment!');
    return;
  }
  state.queueUserEdited = false;
  state.relatedLabel = 'Random Radio';
  state.localQueue = [...pinned, ...pool];
  renderQueue();
  setSideTab('queue');
  toast(`Shuffled ${pool.length} random songs into Up Next!`);
}

async function addMoreLikeCurrent() {
  const seed = state.currentTrack;
  if (!seed) return;
  if (state.partyRoom) {
    await populatePartyRelatedQueue(seed, { force: true, maxAdd: 5 });
    return;
  }
  const existing = new Set([seed.trackKey, ...state.localQueue.map((q) => q?.trackKey)].filter(Boolean));
  try {
    const qs = new URLSearchParams({
      title: seed.title || '',
      artist: seed.artist || '',
      youtubeId: seed.youtubeId || '',
      genre: seed.genre || '',
      album: seed.album || '',
      year: String(seed.releaseYear || ''),
      exclude: seed.trackKey || '',
    });
    const res = await fetch(`/api/related?${qs.toString()}`);
    const data = res.ok ? await res.json() : { tracks: [] };
    let fresh = (Array.isArray(data?.tracks) ? data.tracks : [])
      .filter((t) => t && t.trackKey && !existing.has(t.trackKey))
      .slice(0, 6)
      .map((t, i) => assignThemeSeed({ ...t, isRelated: true, reason: t.reason || 'YouTube Mix' }, i));
    if (!fresh.length) {
      toast('You already have tons of similar YouTube songs queued!');
      return;
    }
    const pinnedCount = state.localQueue.filter((q) => q && q.userPinned).length;
    state.localQueue.splice(pinnedCount, 0, ...fresh);
    state.localQueue = state.localQueue.slice(0, 60);
    renderQueue();
    toast(`Added ${fresh.length} YouTube Mix song${fresh.length === 1 ? '' : 's'} like "${seed.title}"!`);
  } catch {
    toast('Could not load YouTube Mix recommendations right now.');
  }
}

async function populateRelatedQueue(track, { appendOnly = false } = {}) {
  if (!track || state.partyRoom) return;
  const seq = ++state.relatedQueueSeq;
  const artistShort = String(track.artist || 'Music').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim().slice(0, 22) || 'Music';
  state.relatedLabel = `YouTube Mix · ${artistShort}`;

  // Keep user-pinned tracks at the very top of Up Next.
  const pinned = state.localQueue.filter((q) => q && q.userPinned && q.trackKey !== track.trackKey);

  // Instant placeholder while live YouTube RD / RDAMVM Mix loads (cleared immediately on response!)
  if (!appendOnly && !state.localQueue.length) {
    state.localQueue = [...pinned];
    renderQueue();
  }

  // Live YouTube Music Radio (RDAMVM) / YouTube RD Mix (zero API key, zero quota)
  try {
    const qs = new URLSearchParams({
      title: track.title || '',
      artist: track.artist || '',
      youtubeId: track.youtubeId || '',
      genre: track.genre || '',
      album: track.album || '',
      year: String(track.releaseYear || ''),
      exclude: track.trackKey || '',
    });
    const res = await fetch(`/api/related?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (seq !== state.relatedQueueSeq || state.partyRoom || !state.autoRelatedQueue || state.strictQueueContext) return;

    const isCleanSong = (item) => Boolean(item) && !item.isLive && !item.isShort && !item.isNonMusicVideo && !item.isLongMix && !SHORT_CLIP_RE.test(String(item.title || '')) && (!Number(item.duration) || (Number(item.duration) >= MIN_FULL_SONG_SEC && Number(item.duration) <= 480));
    const liveTracks = (Array.isArray(data?.tracks) ? data.tracks : []).filter(isCleanSong).map((t, i) => assignThemeSeed({ ...t, isRelated: true, reason: t.reason || 'YouTube Mix' }, i));

    const currentPinned = state.localQueue.filter((q) => q && q.userPinned && q.trackKey !== track.trackKey);
    const mergedSeen = new Set([track.trackKey, ...currentPinned.map((q) => q.trackKey)]);
    const mixQueue = [];
    const addCand = (item) => {
      if (!item || !item.trackKey || mergedSeen.has(item.trackKey)) return;
      mergedSeen.add(item.trackKey);
      mixQueue.push(item);
    };

    if (appendOnly) {
      state.localQueue.filter((q) => q && !q.userPinned).forEach(addCand);
    }
    // Preserve YouTube's exact Mix/Radio sequence right at the top (no random shuffling ahead of YouTube!)
    liveTracks.forEach(addCand);

    state.localQueue = [...currentPinned, ...mixQueue].slice(0, 50);
    state.relatedLabel = `YouTube Mix · ${artistShort}`;
    if (Array.isArray(data?.albums) && data.albums.length > 0) {
      const aKey = primaryArtistKey(track?.artist);
      if (aKey) state.artistAlbumsCache.set(aKey, data.albums);
      if (state.currentTrack?.trackKey === track.trackKey) {
        state.currentArtistAlbums = data.albums;
        renderArtworkBackdrop({ crossfade: true });
      }
    }
    renderQueue();
    const auraB = $('hero-aura-b');
    if (auraB && state.localQueue[0]) auraB.src = safeCover(state.localQueue[0]);
  } catch {
    // Keep existing queue on transient network hiccup.
  }
}

async function loadArtistAlbumsBackdrop(track) {
  if (!track || !track.artist) return;
  const aKey = primaryArtistKey(track.artist);
  if (aKey && state.artistAlbumsCache.has(aKey)) {
    const cached = state.artistAlbumsCache.get(aKey);
    if (Array.isArray(cached) && cached.length > 0 && state.currentTrack?.trackKey === track.trackKey) {
      state.currentArtistAlbums = cached;
      renderArtworkBackdrop({ crossfade: true });
      return;
    }
  }
  try {
    const qs = new URLSearchParams({
      title: track.title || '',
      artist: track.artist || '',
      youtubeId: track.youtubeId || '',
      genre: track.genre || '',
      album: track.album || '',
    });
    const res = await fetch(`/api/related?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.albums) && data.albums.length > 0) {
      if (aKey) state.artistAlbumsCache.set(aKey, data.albums);
      if (state.currentTrack?.trackKey === track.trackKey) {
        state.currentArtistAlbums = data.albums;
        renderArtworkBackdrop({ crossfade: true });
      }
    }
  } catch { /* ignore */ }
}

function shuffleQueue() {
  if (state.partyRoom) {
    toast('Shuffling is available for your local queue.');
    return;
  }
  if (state.localQueue.length < 2) {
    toast('Queue more tracks to shuffle.');
    return;
  }
  state.queueUserEdited = true;
  const pinned = state.localQueue.filter((q) => q && q.userPinned);
  const pool = state.localQueue.filter((q) => q && !q.userPinned);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  // Anti-clump pass: push back-to-back tracks by the same artist apart cleanly.
  for (let i = 1; i < pool.length; i++) {
    const prevA = primaryArtistKey(pool[i - 1]?.artist);
    if (prevA && primaryArtistKey(pool[i]?.artist) === prevA) {
      const swapIdx = pool.findIndex((t, idx) => idx > i && primaryArtistKey(t?.artist) !== prevA);
      if (swapIdx > i) [pool[i], pool[swapIdx]] = [pool[swapIdx], pool[i]];
    }
  }
  state.localQueue = [...pinned, ...pool];
  renderQueue();
  toast(`Smart-shuffled ${pool.length} tracks (anti-clump)`);
}

function renderPartyPanel() {
  const room = state.partyRoom;
  $('party-lobby').classList.toggle('hidden', Boolean(room));
  $('party-active').classList.toggle('hidden', !room);
  $('party-pill-btn').classList.toggle('live', Boolean(room));
  $('party-pill-label').textContent = room ? room.code : 'Party';

  if (!room) {
    $('sync-status-badge').classList.add('hidden');
    return;
  }

  $('active-room-name').textContent = room.name || 'Listening Party';
  $('active-room-code').textContent = room.code;
  const profiles = room.memberProfiles || {};
  const memberIds = Array.isArray(room.memberIds) ? room.memberIds : [];
  const members = memberIds.map((uid) => ({ uid, ...(profiles[uid] || { name: 'Listener', color: '#00838F' }) }));
  $('member-count').textContent = String(members.length);
  $('member-chips').innerHTML = members
    .map(
      (m) => `<span class="member-chip">
        <span class="member-initial" style="background:${escapeHtml(m.color || '#00838F')}">${escapeHtml((m.name || 'L')[0].toUpperCase())}</span>
        ${escapeHtml(m.name || 'Listener')}${m.uid === room.hostId ? ' · Host' : ''}
      </span>`
    )
    .join('');

  const isHost = room.hostId === auth.currentUser?.uid;
  $('host-controls-row').classList.toggle('hidden', !isHost);
  $('active-guest-control').checked = Boolean(room.allowGuestControl);
  const lockEl = $('active-room-lock');
  if (lockEl) lockEl.checked = Boolean(room.isLocked);
}

function renderMyParties() {
  const wrap = $('my-parties-wrap');
  const list = $('my-parties-list');
  if (!state.myRooms.length) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  list.innerHTML = '';
  state.myRooms.forEach((r) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'my-room-btn';
    btn.innerHTML = `<span>${escapeHtml(r.name)}</span><strong class="mono">${escapeHtml(r.code)}</strong>`;
    btn.addEventListener('click', async () => {
      try {
        await partyManager.joinRoom(r.code);
        toast(`Rejoined ${r.code}`);
      } catch (err) {
        toast(err.message);
      }
    });
    list.appendChild(btn);
  });
}

function renderPartyMessages() {
  const wrap = $('party-messages');
  const hostId = state.partyRoom?.hostId;
  const chats = state.partyEvents.filter((e) => e.kind === 'chat');
  wrap.innerHTML = chats
    .map((m) => {
      const isAct = /^(📊|🚀|🎲|💬|BEAT DROP)/i.test(String(m.value || ''));
      return `<div class="chat-msg${isAct ? ' activity-card' : ''}"><strong>${escapeHtml(m.senderName)}${hostId && m.senderId === hostId ? ' (Host)' : ''}</strong>${escapeHtml(m.value)}</div>`;
    })
    .join('');
  wrap.scrollTop = wrap.scrollHeight;
}

function spawnEmojiBurst(emoji) {
  const layer = $('reaction-layer');
  if (!layer) return;
  const count = state.gfxTier === 'low' ? 4 : (state.gfxTier === 'med' ? 10 : 18);
  for (let i = 0; i < count; i++) {
    const span = document.createElement('span');
    span.className = 'floating-emoji burst';
    span.textContent = emoji;
    span.style.left = `${4 + Math.random() * 90}%`;
    span.style.bottom = `${-10 + Math.random() * 140}px`;
    span.style.fontSize = `${24 + Math.round(Math.random() * 26)}px`;
    span.style.setProperty('--dx1', `${Math.round((Math.random() - 0.5) * 90)}px`);
    span.style.setProperty('--dx2', `${Math.round((Math.random() - 0.5) * 180)}px`);
    span.style.setProperty('--r0', `${Math.round((Math.random() - 0.5) * 40)}deg`);
    span.style.setProperty('--r1', `${Math.round((Math.random() - 0.5) * 50)}deg`);
    span.style.setProperty('--r2', `${Math.round((Math.random() - 0.5) * 70)}deg`);
    span.style.animationDelay = `${(i * 0.055).toFixed(3)}s`;
    layer.appendChild(span);
    setTimeout(() => span.remove(), 3100 + i * 60);
  }
}

let beatDropBusy = false;
function runBeatDropCountdown() {
  if (beatDropBusy) return;
  beatDropBusy = true;
  const steps = ['3', '2', '1', 'DROP!'];
  steps.forEach((lbl, idx) => {
    setTimeout(() => {
      const el = document.createElement('div');
      el.className = 'party-countdown-overlay';
      el.textContent = lbl;
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 860);
      if (idx === steps.length - 1) {
        spawnEmojiBurst('🔥');
        spawnEmojiBurst('⚡');
        beatDropBusy = false;
      }
    }, idx * 820);
  });
}

function renderLibraryView() {
  const wrap = $('library-content');
  const allPlaylists = [
    ...(state.localPlaylists || []).map((p) => ({ ...p, local: true })),
    ...(state.playlists || []).map((p) => ({ ...p, local: false })),
  ];

  let html = `
    <div class="glass-panel pl-builder-card">
      <div>
        <p class="field-label" style="margin:0">Quick Playlist Builders</p>
        <p style="margin:2px 0 0;font-size:12px;color:var(--text-muted)">Turn your queue or favorites into a saved playlist in one tap.</p>
      </div>
      <div class="pl-builder-actions">
        <button type="button" id="lib-save-queue-pl" class="pill-btn primary-tonal">
          <span class="material-symbols-rounded">queue_music</span>
          <span>Save Queue (${state.localQueue.length})</span>
        </button>
        <button type="button" id="lib-save-favs-pl" class="pill-btn glass-chip" ${state.savedTracks.length ? '' : 'disabled'}>
          <span class="material-symbols-rounded">favorite</span>
          <span>Favorites → Playlist</span>
        </button>
      </div>
    </div>
  `;

  // Your Playlists Grid (Device + Cloud)
  html += `<div class="lib-section-head">
    <h3 class="editorial-title">Your Playlists (${allPlaylists.length})</h3>
  </div>`;
  if (!allPlaylists.length) {
    html += `<div class="glass-panel lib-empty" style="padding:26px">
      <p style="margin:0;font-size:13.5px">No playlists yet — type a name above and tap <strong>Create</strong>, or click the playlist icon on any song or album.</p>
    </div>`;
  } else {
    html += `<div class="user-pl-grid">
      ${allPlaylists.map((pl) => {
        const tracks = pl.tracks || [];
        const cnt = tracks.length;
        const c1 = tracks[0] ? safeCover(tracks[0]) : '/assets/ocean-glass.jpg';
        const c2 = tracks[1] ? safeCover(tracks[1]) : '';
        const isVideoPl = pl.kind === 'video';
        const grad = pl.gradient || PLAYLIST_GRADIENTS[0];
        const keyAttr = pl.local ? `data-lpl-open="${escapeHtml(pl.id)}"` : `data-cpl-open="${escapeHtml(pl.id)}"`;
        return `
        <article class="user-pl-card" style="background:${escapeHtml(grad)}" ${keyAttr}>
          <div class="upl-top">
            <span class="ed-eyebrow">${pl.local ? 'DEVICE' : 'CLOUD'}${isVideoPl ? '<span class="upl-video-badge">VIDEO</span>' : ''}</span>
            <button type="button" class="icon-btn subtle upl-del-btn" data-pl-del="${escapeHtml(pl.id)}" data-pl-local="${pl.local ? '1' : '0'}" aria-label="Delete playlist">
              <span class="material-symbols-rounded">delete</span>
            </button>
          </div>
          <div class="ed-collage" aria-hidden="true">
            <img class="ed-orb main" src="${escapeHtml(c1)}" alt="" loading="lazy" />
            ${c2 ? `<img class="ed-orb sub" src="${escapeHtml(c2)}" alt="" loading="lazy" />` : ''}
          </div>
          <div class="upl-meta">
            <h4 class="ed-title">${escapeHtml(pl.name)}</h4>
            <span class="ed-sub">${cnt} track${cnt === 1 ? '' : 's'}</span>
          </div>
          <div class="upl-actions">
            <button type="button" class="pill-btn glass-chip upl-mini-btn" data-pl-play="${escapeHtml(pl.id)}" data-pl-local="${pl.local ? '1' : '0'}">
              <span class="material-symbols-rounded">play_arrow</span>
              <span>Play</span>
            </button>
            <button type="button" class="icon-btn glass-chip" data-pl-export="${escapeHtml(pl.id)}" data-pl-local="${pl.local ? '1' : '0'}" title="Export .M3U" aria-label="Export M3U">
              <span class="material-symbols-rounded">download</span>
            </button>
          </div>
        </article>`;
      }).join('')}
    </div>`;
  }

  // Favorites Section
  if (!state.user) {
    html += `<div class="glass-panel lib-card lib-signin-strip">
      <div style="display:flex;align-items:center;gap:12px">
        <span class="material-symbols-rounded" style="font-size:30px;color:var(--md-primary)">account_circle</span>
        <div>
          <h3 style="margin:0;font-size:15px">Sync Favorites &amp; Cloud Playlists</h3>
          <p style="margin:2px 0 0;font-size:12px;color:var(--text-muted)">Device playlists work offline anytime. Sign in with Google to sync likes across your phone &amp; desktop.</p>
        </div>
      </div>
      <button type="button" class="pill-btn primary-filled" id="lib-signin-btn">Sign in</button>
    </div>`;
  } else {
    html += `<div class="glass-panel lib-card">
      <div class="lib-card-head">
        <h3 style="margin:0">Favorites (${state.savedTracks.length})</h3>
        ${state.savedTracks.length ? `<button type="button" class="pill-btn glass-chip" id="export-favs-m3u">Export .M3U</button>` : ''}
      </div>
      <div class="track-grid" id="saved-grid"></div>
    </div>`;
  }

  wrap.innerHTML = html;

  $('lib-signin-btn')?.addEventListener('click', () => openAuthModal());
  $('lib-save-queue-pl')?.addEventListener('click', () => {
    const qTracks = [state.currentTrack, ...state.localQueue].filter(Boolean).slice(0, 40);
    if (!qTracks.length) {
      toast('Queue is empty — play or queue some songs first!');
      return;
    }
    const stamp = new Date().toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
    const nm = state.relatedLabel ? `${state.relatedLabel} (${stamp})` : `Opal Mix (${stamp})`;
    createLocalPlaylist(nm, qTracks);
    toast(`Saved ${qTracks.length} songs into "${nm}"!`);
  });
  $('lib-save-favs-pl')?.addEventListener('click', () => {
    if (!state.savedTracks.length) return;
    createLocalPlaylist(`My Favorites (${state.savedTracks.length})`, state.savedTracks.map(hydrateTrack));
    toast(`Created playlist from ${state.savedTracks.length} favorites!`);
  });

  const savedGrid = $('saved-grid');
  if (savedGrid) {
    if (state.savedTracks.length === 0) {
      savedGrid.innerHTML = `<p style="grid-column:1/-1;margin:0;font-size:13px;color:var(--text-muted)">Tap the heart icon on any track to save it here.</p>`;
    } else {
      state.savedTracks.forEach((raw) => {
        const t = hydrateTrack(raw);
        const qi = getAudioQualityInfo(t);
        const item = document.createElement('div');
        item.className = 'queue-item';
        item.innerHTML = `
          <img src="${escapeHtml(safeCover(t))}" alt="" />
          <div class="queue-item-meta">
            <p class="queue-item-title">${escapeHtml(t.title)}</p>
            <p class="queue-item-artist">${escapeHtml(t.artist)} · <span class="quality-chip-inline ${qi.tier}">${escapeHtml(qi.short)}</span></p>
          </div>
        `;
        item.addEventListener('click', () => playTrack(t));
        savedGrid.appendChild(item);
      });
    }
  }

  $('export-favs-m3u')?.addEventListener('click', () => exportTracksAsM3U('Opal-Favorites', state.savedTracks));
  const findPl = (id, isLoc) => (isLoc ? state.localPlaylists : state.playlists).find((p) => p.id === id);

  wrap.querySelectorAll('[data-lpl-open]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const pl = findPl(card.dataset.lplOpen, true);
      if (pl) openUserPlaylistModal({ ...pl, local: true });
    });
  });
  wrap.querySelectorAll('[data-cpl-open]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const pl = findPl(card.dataset.cplOpen, false);
      if (pl) openUserPlaylistModal({ ...pl, local: false });
    });
  });
  wrap.querySelectorAll('[data-pl-play]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const pl = findPl(b.dataset.plPlay, b.dataset.plLocal === '1');
      const tracks = (pl?.tracks || []).map(hydrateTrack);
      if (!tracks.length) { toast('Add songs to this playlist first!'); return; }
      state.queueUserEdited = true;
      state.relatedLabel = pl.name.slice(0, 22);
      state.localQueue = tracks.slice(1, 51);
      renderQueue();
      playTrack(tracks[0], { keepQueue: true });
      toast(`Playing "${pl.name}"`);
    });
  });
  wrap.querySelectorAll('[data-pl-export]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const pl = findPl(b.dataset.plExport, b.dataset.plLocal === '1');
      if (pl) exportTracksAsM3U(pl.name, pl.tracks || []);
    });
  });
  wrap.querySelectorAll('[data-pl-del]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (b.dataset.plLocal === '1') {
        deleteLocalPlaylist(b.dataset.plDel);
        toast('Playlist removed.');
      } else {
        libraryManager.deletePlaylist(b.dataset.plDel);
      }
    });
  });
}

function exportTracksAsM3U(name, tracks) {
  const lines = ['#EXTM3U'];
  tracks.forEach((t) => {
    lines.push(`#EXTINF:${Math.round(t.duration || -1)},${t.artist} - ${t.title}`);
    if (t.source === 'youtube' && t.youtubeId) {
      lines.push(`https://www.youtube.com/watch?v=${t.youtubeId}`);
    } else {
      lines.push(`# Opal Studio Original: ${t.title}`);
    }
  });
  const slug = name.replace(/[^a-z0-9-_]+/gi, '-').slice(0, 40) || 'playlist';
  downloadBlob(new Blob([lines.join('\n')], { type: 'audio/x-mpegurl' }), `${slug}.m3u`);
  toast(`Exported ${slug}.m3u`);
}

// ---- Download & Export Modal ----
function openDownloadModal(track) {
  const body = $('download-modal-body');
  $('download-modal-title').textContent = `Download & Video Export · ${track.title}`;

  if (track.source === 'studio' || track.source === 'local') {
    const audioMime = getSupportedAudioExportMime();
    const videoMime = getSupportedVideoExportMime();
    const isStudio = track.source === 'studio';
    const durMax = Math.round(track.duration || 60);
    body.innerHTML = `
      <div class="modal-note">
        <strong>${isStudio ? 'Original Studio Master' : 'Your Local Audio File'}</strong> — <strong>.WAV</strong> &amp; <strong>.AIFF</strong> export instantly in lossless 44.1 kHz. Compressed audio &amp; <strong>1280×720</strong> visualizer videos encode in real time (pick a clip length below).
      </div>
      <div id="export-status" class="export-status-box hidden"></div>
      <p class="field-label" style="margin:6px 0 4px">Instant Lossless Audio</p>
      <div class="format-grid">
        <button type="button" id="exp-wav" class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">download</span>
          <span>.WAV (44.1kHz · Instant)</span>
        </button>
        <button type="button" id="exp-aiff" class="pill-btn primary-tonal full-width">
          <span class="material-symbols-rounded">download</span>
          <span>.AIFF (Apple · Instant)</span>
        </button>
        ${!isStudio ? `<button type="button" id="exp-orig" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">audio_file</span>
          <span>Original File</span>
        </button>` : `<button type="button" id="export-track-json" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">description</span>
          <span>Track Info (.JSON)</span>
        </button>`}
      </div>
      ${audioMime ? `
      <p class="field-label" style="margin:12px 0 4px">Compressed ${escapeHtml(audioMime.label)}</p>
      <div class="video-clip-row">
        <button type="button" class="pill-btn glass-chip" data-comp-sec="15">
          <span class="material-symbols-rounded">music_note</span>
          <span>15s Fast</span>
        </button>
        <button type="button" class="pill-btn glass-chip" data-comp-sec="30">
          <span class="material-symbols-rounded">music_note</span>
          <span>30s Clip</span>
        </button>
        <button type="button" class="pill-btn primary-tonal" data-comp-sec="full">
          <span class="material-symbols-rounded">music_note</span>
          <span>Full (${Math.min(180, durMax)}s)</span>
        </button>
      </div>` : ''}
      ${videoMime ? `
      <p class="field-label" style="margin:12px 0 4px">Music Video Export (${escapeHtml(videoMime.label)} · 1280×720 · ${escapeHtml(state.vizMode)})</p>
      <div class="video-clip-row">
        <button type="button" class="pill-btn glass-chip" data-vid-sec="15">
          <span class="material-symbols-rounded">movie</span>
          <span>15s Reel</span>
        </button>
        <button type="button" class="pill-btn glass-chip" data-vid-sec="30">
          <span class="material-symbols-rounded">movie</span>
          <span>30s Clip</span>
        </button>
        <button type="button" class="pill-btn primary-tonal" data-vid-sec="${Math.min(180, durMax)}">
          <span class="material-symbols-rounded">movie</span>
          <span>Full Video</span>
        </button>
      </div>` : `<p class="modal-note" style="margin-top:10px">Video recording isn’t supported in this browser — use .WAV / .AIFF audio export above.</p>`}
    `;

    const statusEl = $('export-status');
    const setBusy = (busy, msg = '') => {
      body.querySelectorAll('button').forEach((b) => { b.disabled = busy; });
      if (statusEl) {
        statusEl.textContent = msg;
        statusEl.classList.toggle('hidden', !msg);
      }
    };

    const runAudioExport = async (fmt, opts = {}) => {
      try {
        setBusy(true, `Preparing ${fmt.toUpperCase()}…`);
        const res = await exportTrackAsFormat(track, fmt, (m) => setBusy(true, m), opts);
        downloadBlob(res.blob, res.filename);
        toast(`Downloaded ${res.filename}`);
        setBusy(false, '');
      } catch (err) {
        toast(err.message || 'Export failed in this browser.');
        setBusy(false, '');
      }
    };

    $('exp-wav')?.addEventListener('click', () => runAudioExport('wav'));
    $('exp-aiff')?.addEventListener('click', () => runAudioExport('aiff'));
    body.querySelectorAll('[data-comp-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.compSec === 'full' ? 'full' : Number(btn.dataset.compSec);
        runAudioExport('compressed', { maxDurationSec: val });
      });
    });
    $('exp-orig')?.addEventListener('click', () => {
      downloadBlob(track.fileObj, track.filename || `${track.title}.mp3`);
      $('download-modal').classList.add('hidden');
    });
    $('export-track-json')?.addEventListener('click', () => {
      const info = { title: track.title, artist: track.artist, album: track.album, bpm: track.bpm, durationSec: track.duration };
      downloadBlob(new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' }), `${track.id}.json`);
    });

    body.querySelectorAll('[data-vid-sec]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const secs = Number(btn.dataset.vidSec) || 15;
        try {
          setBusy(true, 'Starting 1280×720 video recorder…');
          const res = await exportVisualizerVideo(track, {
            durationSec: secs,
            vizMode: state.vizMode,
            onProgress: (m) => setBusy(true, m),
          });
          downloadBlob(res.blob, res.filename);
          toast(`Saved video: ${res.filename}`);
          setBusy(false, '');
        } catch (err) {
          toast(err.message || 'Video export failed.');
          setBusy(false, '');
        }
      });
    });
  } else if (track.source === 'stream') {
    body.innerHTML = `
      <div class="modal-note">
        <strong>${escapeHtml(track.title)}</strong> streams free in full length (${escapeHtml(track.artist)}). Streaming only in Opal; copy the link or export an .M3U playlist below.
      </div>
      <div class="modal-actions">
        <button class="modal-action-btn primary" id="dl-play-full"><span class="material-symbols-rounded">play_arrow</span><span>Play full song</span></button>
        <button class="modal-action-btn" id="dl-copy-link"><span class="material-symbols-rounded">link</span><span>Copy link</span></button>
        <button class="modal-action-btn" id="dl-m3u"><span class="material-symbols-rounded">playlist_add</span><span>Export .M3U playlist</span></button>
      </div>
    `;
    document.getElementById("dl-play-full")?.addEventListener("click", () => { playFullTrack(track); closeDownloadModal(); });
    document.getElementById("dl-copy-link")?.addEventListener("click", () => { navigator.clipboard.writeText(trackPageUrl(track)); toast("Track link copied"); });
    document.getElementById("dl-m3u")?.addEventListener("click", () => downloadPlaylistM3u([track]));
  } else if (track.source === 'preview') {
    body.innerHTML = `
      <div class="modal-note">
        Direct MP3/MP4 ripping of copyrighted catalog songs is not permitted here. Play the <strong>Full Song</strong> inside Opal, copy the link, or export an .M3U playlist. Your own Studio and local tracks can be exported from <strong>Your Exports</strong>.
      </div>
      <div class="modal-actions">
        <button type="button" id="dl-play-full" class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">play_circle</span>
          <span>Play Full Song Inside Opal</span>
        </button>
        <button type="button" id="dl-play-30s" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">music_note</span>
          <span>Play 30s Lock-Screen Clip</span>
        </button>
      </div>
    `;
    $('dl-play-full')?.addEventListener('click', () => {
      $('download-modal').classList.add('hidden');
      playFullSongForPreview(track);
    });
    $('dl-play-30s')?.addEventListener('click', () => {
      $('download-modal').classList.add('hidden');
      playTrack(track, { startAt: 0, autoPlay: true });
    });
  } else {
    const ytUrl = `https://www.youtube.com/watch?v=${track.youtubeId}`;
    const ytMusicUrl = `https://music.youtube.com/watch?v=${track.youtubeId}`;
    body.innerHTML = `
      <div class="modal-note">
        Direct MP4/MP3 ripping of YouTube videos is not permitted under YouTube Terms of Service. Use official playback below, copy the link, or export an .M3U playlist. Your own Studio and local tracks can be exported from <strong>Your Exports</strong>.
      </div>
      <div class="modal-actions">
        <a href="${safeHref(ytMusicUrl)}" target="_blank" rel="noopener noreferrer" class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">open_in_new</span>
          <span>Open Offline in YouTube Music</span>
        </a>
        <a href="${safeHref(ytUrl)}" target="_blank" rel="noopener noreferrer" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">smart_display</span>
          <span>Watch on YouTube</span>
        </a>
        <button type="button" id="dl-yt-m3u" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">playlist_add_check</span>
          <span>Download Playlist File (.M3U)</span>
        </button>
        <button type="button" id="dl-copy-link" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">link</span>
          <span>Copy Direct Song Link</span>
        </button>
      </div>
    `;
    $('dl-yt-m3u').addEventListener('click', () => exportTracksAsM3U(track.title, [track]));
    $('dl-copy-link').addEventListener('click', () => {
      navigator.clipboard?.writeText(ytUrl);
      toast('Copied song link!');
    });
  }

  $('download-modal').classList.remove('hidden');
}

const PLAYLIST_GRADIENTS = [
  'linear-gradient(135deg, #ec4899 0%, #8b5cf6 100%)',
  'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)',
  'linear-gradient(135deg, #10b981 0%, #0d9488 100%)',
  'linear-gradient(135deg, #f97316 0%, #e11d48 100%)',
  'linear-gradient(135deg, #f59e0b 0%, #7c3aed 100%)',
  'linear-gradient(135deg, #334155 0%, #0f172a 100%)',
];

function loadLocalPlaylists() {
  try {
    const raw = JSON.parse(localStorage.getItem('opal_local_playlists_v1') || '[]');
    return Array.isArray(raw) ? raw.filter((p) => p && p.id && p.name) : [];
  } catch {
    return [];
  }
}

function saveLocalPlaylists(list) {
  state.localPlaylists = list;
  try { localStorage.setItem('opal_local_playlists_v1', JSON.stringify(list.slice(0, 40))); } catch { /* ignore */ }
}

function sanitizeTrackForLocalPl(track) {
  if (!track) return null;
  return {
    id: track.id || track.trackKey,
    trackKey: track.trackKey || track.id,
    source: track.source || 'stream',
    provider: track.provider || '',
    title: track.title || 'Track',
    artist: track.artist || 'Artist',
    album: track.album || '',
    genre: track.genre || '',
    cover: safeCover(track),
    youtubeId: track.youtubeId || '',
    streamUrl: track.streamUrl || '',
    duration: Number(track.duration) || 0,
    fullDuration: Number(track.fullDuration) || 0,
    is24Bit: Boolean(track.is24Bit),
    bitrateKbps: Number(track.bitrateKbps) || 0,
    sizeMb: Number(track.sizeMb) || 0,
    isDownloadable: Boolean(track.isDownloadable),
    formatLabel: track.formatLabel || '',
    seedHex: track.seedHex || '#00838F',
  };
}

function createLocalPlaylist(name, initialTracks = [], gradient = '', kind = 'music') {
  const cleanName = String(name || '').trim().slice(0, 60);
  if (!cleanName) return null;
  const arr = Array.isArray(initialTracks) ? initialTracks : (initialTracks ? [initialTracks] : []);
  const tracks = arr.map(sanitizeTrackForLocalPl).filter(Boolean);
  const pl = {
    id: `lpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    kind: kind === 'video' ? 'video' : 'music',
    gradient: gradient || PLAYLIST_GRADIENTS[state.localPlaylists.length % PLAYLIST_GRADIENTS.length],
    tracks,
    local: true,
    createdAtMs: Date.now(),
  };
  saveLocalPlaylists([pl, ...state.localPlaylists]);
  if (state.activeView === 'library') renderLibraryView();
  if (state.cinemaMode && state.cinemaDrawerOpen && state.cinemaDrawerTab === 'playlists') renderCinemaDrawer();
  return pl;
}

function addTrackToLocalPlaylist(plId, track) {
  const clean = sanitizeTrackForLocalPl(track);
  if (!clean) return false;
  const next = state.localPlaylists.map((p) => {
    if (p.id !== plId) return p;
    const exists = (p.tracks || []).some((t) => t.trackKey === clean.trackKey);
    return exists ? p : { ...p, tracks: [...(p.tracks || []), clean] };
  });
  saveLocalPlaylists(next);
  if (state.activeView === 'library') renderLibraryView();
  return true;
}

function removeTrackFromLocalPlaylist(plId, trackIdx) {
  const next = state.localPlaylists.map((p) => {
    if (p.id !== plId) return p;
    const copy = [...(p.tracks || [])];
    copy.splice(trackIdx, 1);
    return { ...p, tracks: copy };
  });
  saveLocalPlaylists(next);
  if (state.activeView === 'library') renderLibraryView();
}

function deleteLocalPlaylist(plId) {
  saveLocalPlaylists(state.localPlaylists.filter((p) => p.id !== plId));
  if (state.activeView === 'library') renderLibraryView();
}

function openUserPlaylistModal(pl) {
  if (!pl) return;
  const hero = $('album-modal-hero');
  const body = $('album-modal-tracks');
  const tracks = (pl.tracks || []).map((t, i) => assignThemeSeed(hydrateTrack(t), i));
  const c1 = tracks[0] ? safeCover(tracks[0]) : '/assets/ocean-glass.jpg';
  hero.innerHTML = `
    <img class="album-hero-bg" src="${escapeHtml(c1)}" alt="" aria-hidden="true" />
    <img class="album-hero-cover" src="${escapeHtml(c1)}" alt="${escapeHtml(pl.name)}" />
    <div class="album-hero-meta">
      <p class="ed-modal-eyebrow">${pl.local ? 'DEVICE PLAYLIST' : 'CLOUD PLAYLIST'} · ${tracks.length} TRACK${tracks.length === 1 ? '' : 'S'}</p>
      <h3 id="album-modal-title">${escapeHtml(pl.name)}</h3>
      <div class="album-hero-actions">
        <button type="button" id="upl-play-btn" class="pill-btn primary-filled" ${tracks.length ? '' : 'disabled'}>
          <span class="material-symbols-rounded">play_arrow</span>
          <span>Play All</span>
        </button>
        <button type="button" id="upl-shuffle-btn" class="pill-btn glass-chip" ${tracks.length ? '' : 'disabled'}>
          <span class="material-symbols-rounded">shuffle</span>
          <span>Shuffle</span>
        </button>
        <button type="button" id="upl-queue-btn" class="pill-btn glass-chip" ${tracks.length ? '' : 'disabled'}>
          <span class="material-symbols-rounded">playlist_add</span>
          <span>Queue All</span>
        </button>
      </div>
    </div>
  `;
  body.innerHTML = tracks.length
    ? tracks.map((t, i) => {
        const qi = getAudioQualityInfo(t);
        return `
        <div class="album-track-row" data-upl-row="${i}">
          <span class="album-track-num mono">${i + 1}</span>
          <img class="ed-row-thumb" src="${escapeHtml(safeCover(t))}" alt="" loading="lazy" />
          <div class="album-track-info">
            <p class="album-track-title">${escapeHtml(t.title)}</p>
            <p class="album-track-artist">${escapeHtml(t.artist)} · <span class="quality-chip-inline ${qi.tier}">${escapeHtml(qi.short)}</span></p>
          </div>
          ${pl.local ? `<button type="button" class="icon-btn subtle" data-upl-rm="${i}" title="Remove track" aria-label="Remove track"><span class="material-symbols-rounded">close</span></button>` : ''}
        </div>`;
      }).join('')
    : `<p style="padding:24px;text-align:center;color:var(--text-muted)">Empty playlist yet — click the playlist icon on any song or album to add it here.</p>`;

  $('album-modal').classList.remove('hidden');
  $('upl-play-btn')?.addEventListener('click', () => {
    state.relatedQueueSeq++;
    state.strictQueueContext = 'playlist';
    state.queueUserEdited = true;
    state.relatedLabel = pl.name.slice(0, 22);
    state.localQueue = tracks.slice(1, 51);
    renderQueue();
    playTrack(tracks[0], { keepQueue: true });
    $('album-modal').classList.add('hidden');
    toast(`Playing "${pl.name}"`);
  });
  $('upl-shuffle-btn')?.addEventListener('click', () => {
    const shuf = antiClumpShuffle(tracks);
    state.relatedQueueSeq++;
    state.strictQueueContext = 'playlist';
    state.queueUserEdited = true;
    state.relatedLabel = `${pl.name.slice(0, 18)} Shuffle`;
    state.localQueue = shuf.slice(1, 51);
    renderQueue();
    playTrack(shuf[0], { keepQueue: true });
    $('album-modal').classList.add('hidden');
    toast(`Shuffling "${pl.name}"`);
  });
  $('upl-queue-btn')?.addEventListener('click', () => {
    state.relatedQueueSeq++;
    state.strictQueueContext = 'playlist';
    queueManyTracks(tracks);
    $('album-modal').classList.add('hidden');
  });
  body.querySelectorAll('[data-upl-row]').forEach((row) => {
    row.addEventListener('click', (e) => {
      const idx = Number(row.dataset.uplRow);
      if (e.target.closest('[data-upl-rm]')) {
        e.stopPropagation();
        removeTrackFromLocalPlaylist(pl.id, idx);
        const updated = state.localPlaylists.find((p) => p.id === pl.id);
        if (updated) openUserPlaylistModal(updated);
        return;
      }
      if (tracks[idx]) {
        const rest = tracks.slice(idx + 1, idx + 51);
        state.relatedQueueSeq++;
        state.strictQueueContext = 'playlist';
        state.queueUserEdited = true;
        state.relatedLabel = pl.name.slice(0, 22);
        state.localQueue = rest;
        renderQueue();
        playTrack(tracks[idx], { startAt: 0, autoPlay: true, keepQueue: true });
        $('album-modal').classList.add('hidden');
        toast(`Playing "${tracks[idx].title}" · ${rest.length} more from ${pl.name}`);
      }
    });
  });
}

async function openPlaylistModal(track, { defaultKind = '' } = {}) {
  if (!track) return;
  const body = $('playlist-modal-body');
  const canCloud = Boolean(state.user && (track.source === 'youtube' || track.source === 'studio'));
  let selectedGrad = PLAYLIST_GRADIENTS[state.localPlaylists.length % PLAYLIST_GRADIENTS.length];
  let selectedKind = defaultKind || (state.cinemaMode || state.ytViewMode === 'video' ? 'video' : 'music');
  const qi = getAudioQualityInfo(track);

  body.innerHTML = `
    <div class="pl-modal-track-preview">
      <img src="${escapeHtml(safeCover(track))}" alt="" />
      <div style="min-width:0">
        <p class="queue-item-title">${escapeHtml(track.title)}</p>
        <p class="queue-item-artist">${escapeHtml(track.artist)} · <span class="quality-chip-inline ${qi.tier}">${escapeHtml(qi.short)}</span></p>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px">
      ${state.localPlaylists.map((p) => `
        <button type="button" class="my-room-btn" data-add-lpl="${escapeHtml(p.id)}">
          <span style="display:flex;align-items:center;gap:8px">
            <span class="pl-swatch-dot" style="background:${escapeHtml(p.gradient || PLAYLIST_GRADIENTS[0])}"></span>
            <span>${escapeHtml(p.name)}${p.kind === 'video' ? '<span class="upl-video-badge">VIDEO</span>' : ''}</span>
          </span>
          <span style="font-size:11.5px;color:var(--text-muted)">${(p.tracks || []).length} items · Device</span>
        </button>
      `).join('')}
      ${canCloud ? state.playlists.map((p) => `
        <button type="button" class="my-room-btn" data-add-pl="${escapeHtml(p.id)}">
          <span>${escapeHtml(p.name)}</span>
          <span style="font-size:11.5px;color:var(--text-muted)">${(p.tracks || []).length} tracks · Cloud</span>
        </button>
      `).join('') : ''}
    </div>
    <form id="modal-new-pl-form" class="pl-modal-create">
      <div class="pl-kind-toggle" role="group" aria-label="Playlist type">
        <button type="button" class="pl-kind-btn${selectedKind === 'music' ? ' active' : ''}" data-pl-kind="music">
          <span class="material-symbols-rounded" style="font-size:15px">music_note</span>
          <span>Music Playlist</span>
        </button>
        <button type="button" class="pl-kind-btn${selectedKind === 'video' ? ' active' : ''}" data-pl-kind="video">
          <span class="material-symbols-rounded" style="font-size:15px">smart_display</span>
          <span>Video Playlist</span>
        </button>
      </div>
      <input id="modal-new-pl-name" type="text" placeholder="Create new playlist name…" maxlength="60" />
      <div class="pl-grad-swatches" role="group" aria-label="Playlist cover style">
        ${PLAYLIST_GRADIENTS.map((g, i) => `<button type="button" class="pl-grad-btn${i === 0 ? ' active' : ''}" data-pl-grad="${escapeHtml(g)}" style="background:${g}" aria-label="Cover style ${i + 1}"></button>`).join('')}
      </div>
      <button type="submit" class="pill-btn primary-filled full-width">
        <span class="material-symbols-rounded">add</span>
        <span id="modal-new-pl-submit-label">Create &amp; Add ${selectedKind === 'video' ? 'Video' : 'Track'}</span>
      </button>
    </form>
  `;
  body.querySelectorAll('[data-pl-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedKind = btn.dataset.plKind === 'video' ? 'video' : 'music';
      body.querySelectorAll('[data-pl-kind]').forEach((b) => b.classList.toggle('active', b === btn));
      const lbl = $('modal-new-pl-submit-label');
      if (lbl) lbl.textContent = `Create & Add ${selectedKind === 'video' ? 'Video' : 'Track'}`;
    });
  });
  body.querySelectorAll('[data-pl-grad]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedGrad = btn.dataset.plGrad;
      body.querySelectorAll('[data-pl-grad]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  body.querySelectorAll('[data-add-lpl]').forEach((b) => {
    b.addEventListener('click', () => {
      addTrackToLocalPlaylist(b.dataset.addLpl, track);
      toast('Saved to playlist!');
      $('playlist-modal').classList.add('hidden');
    });
  });
  body.querySelectorAll('[data-add-pl]').forEach((b) => {
    b.addEventListener('click', async () => {
      await libraryManager.addTrackToPlaylist(b.dataset.addPl, track);
      toast('Added to cloud playlist!');
      $('playlist-modal').classList.add('hidden');
    });
  });
  $('modal-new-pl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nm = $('modal-new-pl-name').value.trim();
    if (!nm) return;
    if (canCloud && selectedKind !== 'video') {
      await libraryManager.createPlaylist(nm, track).catch(() => createLocalPlaylist(nm, [track], selectedGrad, selectedKind));
    } else {
      createLocalPlaylist(nm, [track], selectedGrad, selectedKind);
    }
    toast(`Created ${selectedKind === 'video' ? 'video ' : ''}playlist "${nm}"!`);
    $('playlist-modal').classList.add('hidden');
  });
  $('playlist-modal').classList.remove('hidden');
}

const MIN_FULL_SONG_SEC = 115;
const SHORT_CLIP_RE = /\b(shorts?|#shorts?|teaser|trailer|promo|snippet|preview|interlude|skit|reels?|tiktok|ringtone|whatsapp\s+status|intro\s+only|outro\s+only)\b/i;

function pickStrictYtMatch(candidates, track) {
  if (!Array.isArray(candidates) || !candidates.length || !track) return null;
  const norm = (str) => String(str || '').toLowerCase()
    .replace(/\((?:from|feat\.?|ft\.?|official|remaster|remix|version|live|acoustic|bonus)[^)]*\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tWords = norm(track.title).split(/\s+/).filter((w) => w.length > 2);
  const aWords = norm(track.artist).split(/\s+/).filter((w) => w.length > 2 && !/^(the|and|feat|ft|music|official|various|artists)$/.test(w));
  let best = null;
  let bestScore = -999;
  for (const r of candidates) {
    if (!r || !r.youtubeId) continue;
    const dur = Number(r.duration) || 0;
    if (r.isLive || r.isLongMix || r.isShort || r.isNonMusicVideo) continue;
    if (dur > 0 && (dur < MIN_FULL_SONG_SEC || dur > 480)) continue;
    if (SHORT_CLIP_RE.test(String(r.title || ''))) continue;
    const hay = norm(`${r.title || ''} ${r.artist || ''}`);
    const tHits = tWords.filter((w) => hay.includes(w)).length;
    const needT = tWords.length ? Math.max(1, Math.ceil(tWords.length * 0.65)) : 0;
    if (tWords.length && tHits < needT) continue;
    const aHits = aWords.filter((w) => hay.includes(w)).length;
    if (aWords.length && aHits === 0) continue;
    const score = tHits * 4 + aHits * 3 + (r.audioScore || 0) + (dur >= MIN_FULL_SONG_SEC ? 4 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

async function resolvePlayableYouTubeTrack(track) {
  if (!track) return null;
  if (track.source === 'youtube' || track.source === 'studio') return track;
  if (track.source === 'local') return null;

  const cached = state.fullSongCache.get(track.trackKey);
  if (cached && (!Number(cached.duration) || Number(cached.duration) >= MIN_FULL_SONG_SEC)) return cached;

  const localMatch = findInMemoryYtMatch(track);
  if (localMatch) {
    const full = buildYtTrackObj(localMatch, {
      title: track.title,
      artist: track.artist,
      album: track.album,
      genre: track.genre,
      cover: track.cover,
      seedHex: track.seedHex,
      preserveAlbumArt: true,
      isAudioTrack: true,
    });
    state.fullSongCache.set(track.trackKey, full);
    persistFullSongCache(state.fullSongCache);
    return full;
  }

  const diskHit = getCachedYouTubeSearch(`${track.title} ${track.artist}`, true);
  if (diskHit?.results?.length) {
    const hit = pickStrictYtMatch(diskHit.results, track);
    if (hit) {
      const full = buildYtTrackObj(hit, {
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        cover: track.cover,
        seedHex: track.seedHex,
        preserveAlbumArt: true,
        isAudioTrack: true,
      });
      state.fullSongCache.set(track.trackKey, full);
      persistFullSongCache(state.fullSongCache);
      return full;
    }
  }

  if (!state.ytSearchConfigured && !state.ytSessionKey) return null;
  const ytRes = await searchYouTubeCatalog(
    `${track.title} ${track.artist}`,
    state.ytSessionKey,
    { audioBias: true, maxResults: 10, queryArtist: track.artist }
  );
  const hit = pickStrictYtMatch(ytRes.results || [], track);
  if (!hit) return null;
  const full = buildYtTrackObj(hit, {
    title: track.title,
    artist: track.artist,
    album: track.album,
    genre: track.genre,
    cover: track.cover,
    seedHex: track.seedHex,
    preserveAlbumArt: true,
    isAudioTrack: true,
  });
  state.fullSongCache.set(track.trackKey, full);
  persistFullSongCache(state.fullSongCache);
  return full;
}

async function enqueueTrack(track) {
  if (!track) return;
  if (state.partyRoom) {
    if (track.source === 'local') {
      toast('Local files stay on your device — pick a YouTube or Catalog song for Party Queue.');
      return;
    }
    if (track.source === 'youtube' || track.source === 'studio') {
      try {
        await partyManager.addToPartyQueue(track);
        toast(`Queued "${track.title}" for the party!`);
        setSideTab('queue');
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    // Auto-resolve preview/stream tracks to synced YouTube tracks so Party Queue ALWAYS works!
    toast(`Syncing "${track.title}" for the party…`);
    try {
      const resolved = await resolvePlayableYouTubeTrack(track);
      if (resolved) {
        await partyManager.addToPartyQueue(resolved);
        toast(`Queued "${track.title}" for everyone in ${state.partyRoom.code}!`);
        setSideTab('queue');
      } else {
        toast(`Could not find a synced YouTube stream for "${track.title}".`);
      }
    } catch (err) {
      if (err?.code === 'quotaExceeded') {
        state.ytQuotaExhausted = true;
        updateQuotaBanner();
      }
      toast(err.message || 'Could not queue track for the party.');
    }
    return;
  }

  state.queueUserEdited = true;
  state.localQueue.unshift({ ...track, userPinned: true });
  renderQueue();
  toast(`Added "${track.title}" to queue`);
}

// ---- Unified In-Site Music Search & YouTube URL Handler ----
function assignThemeSeed(track, idx = 0) {
  const preset = THEME_PRESETS[idx % THEME_PRESETS.length];
  return { ...track, seedHex: track.seedHex || preset.hex };
}

let activeSearchSeq = 0;

function buildYtTrackObj(item, overrides = {}) {
  const preset = THEME_PRESETS[item.youtubeId.charCodeAt(0) % THEME_PRESETS.length];
  return {
    id: `yt-${item.youtubeId}`,
    trackKey: `yt-${item.youtubeId}`,
    source: 'youtube',
    youtubeId: item.youtubeId,
    title: overrides.title || item.title,
    artist: overrides.artist || item.artist,
    album: overrides.album || (item.isLive ? 'Live Radio' : (item.isTopic ? 'YouTube Music · Official' : 'YouTube Music')),
    genre: overrides.genre || (item.isLive ? 'Live Radio' : (item.isAudioTrack ? 'Audio' : 'Music Video')),
    cover: overrides.cover || STUDIO_TRACKS[item.youtubeId.charCodeAt(0) % STUDIO_TRACKS.length].cover,
    ytThumb: item.thumbnail,
    preserveAlbumArt: Boolean(overrides.preserveAlbumArt),
    isTopic: Boolean(item.isTopic),
    isOriginalOfficial: Boolean(item.isOriginalOfficial),
    isLyricOrEdit: Boolean(item.isLyricOrEdit),
    isAudioTrack: Boolean(overrides.isAudioTrack ?? item.isAudioTrack),
    isShort: Boolean(item.isShort),
    isLongMix: Boolean(item.isLongMix),
    isNonMusicVideo: Boolean(item.isNonMusicVideo),
    audioScore: Number(item.audioScore) || 0,
    duration: Number(item.duration) || 0,
    isLive: Boolean(item.isLive),
    bpm: 92,
    seedHex: overrides.seedHex || preset.hex,
  };
}

function findInMemoryYtMatch(previewTrack) {
  const pool = state.ytSearchResults || [];
  if (!pool.length) return null;
  return pickStrictYtMatch(pool, previewTrack);
}

async function playFullSongForPreview(previewTrack, { keepQueue = false, fallbackOnly = false } = {}) {
  if (!previewTrack) return;
  try {
    const resolved = await resolvePlayableYouTubeTrack(previewTrack);
    if (resolved) {
      state.ytViewMode = 'audio';
      playTrack(resolved, { startAt: 0, autoPlay: true, keepQueue, skipHistory: fallbackOnly });
      return;
    }
  } catch (err) {
    if (err?.code === 'quotaExceeded') {
      state.ytQuotaExhausted = true;
      updateQuotaBanner();
    }
    toast(err.message || 'Full song unavailable right now.');
  }
  const hasQueueNext = (state.partyRoom ? state.partyQueue.length : state.localQueue.length) > 0;
  if (fallbackOnly || hasQueueNext) {
    toast(`Skipping "${previewTrack.title}" — no full matching studio version found.`);
    playNext();
  } else {
    toast(`No full-length match found for "${previewTrack.title}" — try searching YouTube directly.`);
  }
}

function saveRecentSearch(q) {
  const clean = String(q || '').trim().slice(0, 80);
  if (clean.length < 2) return;
  try {
    const prev = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || '[]');
    const list = [clean, ...(Array.isArray(prev) ? prev : []).filter((s) => s.toLowerCase() !== clean.toLowerCase())].slice(0, 10);
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

async function runMusicSearch(queryText, options = {}) {
  const q = String(queryText || '').trim();
  if (!q) {
    clearSearchState();
    return;
  }
  if (/^(https?:\/\/(open|play)\.spotify\.com\/(track|album|playlist)\/|spotify:(track|album|playlist):|https?:\/\/music\.apple\.com\/)/i.test(q) && typeof window._opalImportPlaylistInOpal === 'function') {
    hideSearchSuggestions();
    window._opalImportPlaylistInOpal(q);
    return;
  }
  if (/^(https?:\/\/open\.spotify\.com\/|spotify:artist:)/i.test(q) && typeof window._opalLoadSpotifyEmbed === 'function') {
    hideSearchSuggestions();
    window._opalLoadSpotifyEmbed(q, { showDeck: true });
    $('spotify-embed-deck')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  saveRecentSearch(q);
  hideSearchSuggestions();
  if (options.focusTop) {
    setSearchFocused(true);
    setTimeout(() => $('search-dock')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
  }
  const seq = ++activeSearchSeq;
  const audioBias = Boolean(options.audioBias);
  const ytEnabled = Boolean(state.ytSearchConfigured || state.ytSessionKey);
  state.searchQuery = q;
  state.ytSearchBusy = true;
  state.ytSearchError = '';
  state.ytAudioRefined = audioBias;

  state.currentPage = 1;
  if (!audioBias) {
    state.fullSearchResults = [];
    state.previewSearchResults = [];
    state.albumSearchResults = [];
    state.artistProfile = null;
    state.ytSearchResults = ytEnabled ? [] : null;
    state.ytAudioResults = ytEnabled ? [] : null;
    state.ytVideoResults = ytEnabled ? [] : null;
    state.ytNextPageToken = '';
    state.searchTab = 'songs';
  } else {
    state.searchTab = 'yt-audio';
    state.ytNextPageToken = '';
  }

  setView('listen', { keepSearch: true });
  renderGenreStrip();
  renderGenrePlaylists();
  renderYouTubeSearchPanel();
  renderTrackGrid();

  const wantsVideoOrLong = /\b(music\s*video|official\s*video|live\s*concert|1\s*(?:h|hr|hour)|2\s*(?:h|hr|hour)|jukebox|full\s*album|non[- ]?stop|playlist|dj\s*set)\b/i.test(q);
  const ytAudioBias = audioBias || !wantsVideoOrLong;
  const musicTask = audioBias
    ? Promise.resolve(null)
    : fetch(`/api/music-search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => ({ fullTracks: [], previews: [] }));
  const ytTask = ytEnabled
    ? searchYouTubeCatalog(q, state.ytSessionKey, { audioBias: ytAudioBias, allowLong: false, maxResults: 25, queryArtist: q }).catch((err) => {
        if (err?.code === 'quotaExceeded') {
          state.ytQuotaExhausted = true;
          updateQuotaBanner();
        }
        return { configured: true, error: err.message, results: [] };
      })
    : Promise.resolve({ configured: false, results: [] });

  const [openData, ytData] = await Promise.all([musicTask, ytTask]);
  if (seq !== activeSearchSeq) return;

  if (!audioBias && openData) {
    state.fullSearchResults = (Array.isArray(openData?.fullTracks) ? openData.fullTracks : []).map((t, i) => assignThemeSeed(t, i));
    state.previewSearchResults = (Array.isArray(openData?.previews) ? openData.previews : []).map((t, i) => assignThemeSeed(t, i + 2));
    state.albumSearchResults = Array.isArray(openData?.albums) ? openData.albums : [];
    state.artistProfile = openData?.artistProfile || null;
  }

  if (ytData?.configured) {
    state.ytSearchConfigured = true;
    state.ytSearchError = ytData.error || '';
    state.ytNextPageToken = ytData.nextPageToken || '';
    const mapped = (ytData.results || []).map((item) => buildYtTrackObj(item));
    state.ytSearchResults = mapped;
    // Prefer Original Official Audio / Topic / VEVO songs; exclude 1-hour mixes/playlists unless explicitly requested.
    const noLong = wantsVideoOrLong ? mapped.filter((r) => !r.isShort && !r.isNonMusicVideo) : mapped.filter((r) => !r.isShort && !r.isNonMusicVideo && !r.isLongMix);
    const originalsFirst = noLong.filter((r) => !r.isLyricOrEdit);
    const audioList = (originalsFirst.length >= 4 ? originalsFirst : noLong);
    state.ytAudioResults = audioList.length ? audioList : mapped.filter((r) => !r.isShort);
    state.ytVideoResults = noLong.length >= 3 ? noLong : mapped.filter((r) => !r.isShort);
  } else {
    state.ytSearchResults = null;
    state.ytAudioResults = null;
    state.ytVideoResults = null;
  }

  if (audioBias) {
    state.searchTab = 'yt-audio';
  } else if ((state.previewSearchResults || []).length > 0 || (state.fullSearchResults || []).length > 0) {
    state.searchTab = 'songs';
  } else if ((state.ytAudioResults || []).length > 0) {
    state.searchTab = 'yt-audio';
  } else if ((state.ytVideoResults || []).length > 0) {
    state.searchTab = 'yt-video';
  } else {
    state.searchTab = 'library';
  }

  state.ytSearchBusy = false;
  renderYouTubeSearchPanel();
  renderArtistSpotlight();
  renderAlbumsShowcase();
  renderVideoCardsShowcase();
  renderTrackGrid();
  renderArtworkBackdrop();
}

async function loadYouTubeFromInput(mode = 'play') {
  const input = $('yt-url-input');
  const raw = input.value.trim();
  if (!raw) {
    toast('Type any song or artist to play right here, or paste a YouTube link.');
    input.focus();
    return;
  }
  const id = extractYouTubeId(raw);
  if (!id) {
    if (mode === 'queue') {
      toast('Paste a YouTube link or 11-character ID to queue directly.');
      return;
    }
    await runMusicSearch(raw, { focusTop: true });
    return;
  }
  toast('Loading YouTube track…');
  let meta = {
    id,
    title: `YouTube Track (${id})`,
    artist: 'YouTube Stream',
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
  try {
    meta = await fetchYouTubeMetadata(id);
  } catch {
    // Use fallback title & thumbnail cleanly
  }
  const preset = THEME_PRESETS[id.charCodeAt(0) % THEME_PRESETS.length];
  const track = {
    id: `yt-${id}`,
    trackKey: `yt-${id}`,
    source: 'youtube',
    youtubeId: id,
    title: meta.title,
    artist: meta.artist,
    album: 'YouTube',
    genre: 'YouTube',
    cover: STUDIO_TRACKS[id.charCodeAt(0) % STUDIO_TRACKS.length].cover,
    ytThumb: meta.thumbnail,
    duration: 0,
    isLive: false,
    bpm: 90,
    seedHex: preset.hex,
  };
  if (!state.tracks.some((t) => t.trackKey === track.trackKey)) {
    state.tracks.unshift(track);
  }
  input.value = '';
  state.searchQuery = '';
  state.ytSearchResults = null;
  renderYouTubeSearchPanel();
  if (mode === 'queue') {
    enqueueTrack(track);
    renderTrackGrid();
  } else {
    state.ytViewMode = 'audio';
    playTrack(track, { startAt: 0, autoPlay: true });
  }
}

// ---- Persistent Local Audio Storage (IndexedDB — uploaded files stay saved across refreshes!) ----
const LOCAL_DB_NAME = 'opal_local_library_db';
const LOCAL_STORE = 'files';

function openLocalFilesDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(LOCAL_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LOCAL_STORE)) {
        db.createObjectStore(LOCAL_STORE, { keyPath: 'trackKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function saveLocalFileToDb(track, blob) {
  try {
    const db = await openLocalFilesDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE, 'readwrite');
      tx.objectStore(LOCAL_STORE).put({
        trackKey: track.trackKey,
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        formatLabel: track.formatLabel,
        fileExt: track.fileExt,
        fileSizeBytes: track.fileSizeBytes,
        sizeMb: track.sizeMb,
        cover: track.cover,
        filename: track.filename,
        mimeType: blob.type || '',
        seedHex: track.seedHex,
        addedAt: Date.now(),
        blob,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Keep playable in-memory if storage quota is full.
  }
}

async function deleteLocalFileFromDb(trackKey) {
  try {
    const db = await openLocalFilesDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE, 'readwrite');
      tx.objectStore(LOCAL_STORE).delete(trackKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}

async function deleteLocalTrack(trackKey) {
  const idx = state.localTracks.findIndex((t) => t.trackKey === trackKey);
  if (idx >= 0) {
    const [removed] = state.localTracks.splice(idx, 1);
    if (removed?.blobUrl) {
      try { URL.revokeObjectURL(removed.blobUrl); } catch { /* ignore */ }
    }
  }
  await deleteLocalFileFromDb(trackKey);
  renderTrackGrid();
  toast('Removed uploaded file from this device.');
}

async function loadPersistedLocalFiles() {
  try {
    const db = await openLocalFilesDb();
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE, 'readonly');
      const req = tx.objectStore(LOCAL_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!records.length) return;
    records.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    const existingKeys = new Set(state.localTracks.map((t) => t.trackKey));
    let restored = 0;
    records.forEach((rec) => {
      if (!rec || !rec.blob || existingKeys.has(rec.trackKey)) return;
      const blobUrl = URL.createObjectURL(rec.blob);
      state.localTracks.push({
        id: rec.trackKey,
        trackKey: rec.trackKey,
        source: 'local',
        genre: rec.genre || 'Local File',
        title: rec.title || 'Uploaded Track',
        artist: rec.artist || 'On your device',
        album: rec.album || rec.fileExt || 'AUDIO',
        formatLabel: rec.formatLabel || rec.fileExt || 'AUDIO',
        fileExt: rec.fileExt || 'AUDIO',
        fileSizeBytes: Number(rec.fileSizeBytes) || rec.blob.size || 0,
        sizeMb: Number(rec.sizeMb) || 0,
        cover: rec.cover || STUDIO_TRACKS[restored % STUDIO_TRACKS.length].cover,
        blobUrl,
        fileObj: rec.blob,
        filename: rec.filename || rec.title || 'audio',
        duration: Number(rec.duration) || 0,
        bpm: 92,
        seedHex: rec.seedHex || '#00838F',
      });
      restored += 1;
    });
    if (restored > 0) {
      if (state.activeView === 'myfiles' || state.filter === 'local' || state.activeView === 'listen') {
        renderTrackGrid();
      }
    }
  } catch { /* ignore */ }
}

// ---- Local Audio File Upload ----
function handleLocalFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) =>
    f.type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|opus|m4a|aac|webm|aiff)$/i.test(f.name)
  );
  if (files.length === 0) {
    toast('Unsupported file type. Use MP3, WAV, OGG, Opus, M4A/AAC, WebM, or AIFF (DRM files cannot run in browsers).');
    return;
  }
  files.forEach((file, idx) => {
    const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 80);
    const preset = THEME_PRESETS[(state.localTracks.length + idx) % THEME_PRESETS.length];
    const ext = (file.name.split('.').pop() || file.type.split('/')[1] || 'AUDIO').toUpperCase().slice(0, 8);
    const uniqueKey = `local-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
    const track = {
      id: uniqueKey,
      trackKey: uniqueKey,
      source: 'local',
      genre: 'Local File',
      title: cleanTitle || 'Local Audio',
      artist: 'On your device',
      album: ext,
      formatLabel: ext,
      fileExt: ext,
      fileSizeBytes: Number(file.size) || 0,
      sizeMb: file.size ? Math.round((file.size / (1024 * 1024)) * 10) / 10 : 0,
      cover: STUDIO_TRACKS[(state.localTracks.length + idx) % STUDIO_TRACKS.length].cover,
      blobUrl: URL.createObjectURL(file),
      fileObj: file,
      filename: file.name,
      duration: 0,
      bpm: 92,
      seedHex: preset.hex,
    };
    state.localTracks.unshift(track);
    saveLocalFileToDb(track, file);
    if (idx === 0) playTrack(track);
  });
  setView('myfiles');
  toast(`Saved ${files.length} file${files.length > 1 ? 's' : ''} to My Files (stays here after refresh!)`);
}

function setTabFocused(active) {
  const on = Boolean(active);
  document.body.classList.toggle('tab-focused', on);
  $('hero-compact-bar')?.classList.toggle('hidden', !(on || state.searchFocused));
}

// ---- Navigation ----
function setView(view, { keepSearch = false } = {}) {
  beginThemeSwitchSnap();
  if (view === 'flac') view = 'listen';
  state.activeView = view;
  state.currentPage = 1;
  if (window.scrollY > 120) window.scrollTo({ top: 0, behavior: 'instant' });
  if (!keepSearch && state.searchQuery) {
    state.searchQuery = '';
    state.fullSearchResults = null;
    state.previewSearchResults = null;
    state.albumSearchResults = null;
    const inp = $('yt-url-input');
    if (inp) inp.value = '';
    $('search-suggestions')?.classList.add('hidden');
  }
  document.querySelectorAll('.nav-tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  document.querySelectorAll('.mobile-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.mobNav === view));
  const isLib = view === 'library';
  const isFiles = view === 'myfiles';
  const isYt = view === 'youtube';

  // Jump straight to My Files, YouTube, Top 100, Albums, Studio & Library by collapsing the hero player!
  const shouldFocusContent = view !== 'listen';
  setTabFocused(shouldFocusContent);
  if (!keepSearch) setSearchFocused(false);

  $('view-listen').classList.toggle('hidden', isLib);
  $('view-library').classList.toggle('hidden', !isLib);
  if (isFiles) {
    state.filter = 'local';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'local'));
  } else if (isYt) {
    state.filter = 'youtube';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'youtube'));
  } else if (view === 'listen' || view === 'albums' || view === 'trending' || view === 'studio') {
    state.filter = view === 'studio' ? 'studio' : 'all';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === state.filter));
  }
  renderGenreStrip();
  renderGenrePlaylists();
  renderTop100Header();
  renderEditorialPlaylists();
  renderYouTubeSearchPanel();
  renderArtistSpotlight();
  renderAlbumsShowcase();
  renderVideoCardsShowcase();
  if (view === 'trending' && !state.top100Tracks.length && !state.top100Loading) {
    loadTop100(state.chartCountry);
  }
  if (view === 'albums' && !state.latestAlbums.length && !state.trendingAlbums.length) {
    loadLatestReleases(state.chartCountry === 'global' ? 'in' : state.chartCountry);
  }
  const headingEl = $('shelf-heading');
  const subEl = $('shelf-sub');
  if (headingEl && subEl && !state.searchQuery.trim() && !isLib) {
    if (isFiles) {
      const totalMb = state.localTracks.reduce((acc, t) => acc + (Number(t.sizeMb) || 0), 0);
      headingEl.textContent = `My Uploaded Files (${state.localTracks.length})`;
      subEl.textContent = totalMb
        ? `${totalMb.toFixed(1)} MB saved persistently right here — stays available whenever you reopen Opal.`
        : 'Upload MP3, WAV, M4A, Opus, or OGG files — they stay saved right here automatically.';
    } else if (view === 'trending') {
      headingEl.textContent = 'Top 100 Charts & Curated Playlists';
      subEl.textContent = 'Live ranked charts from India, USA, UK & Global — tap any song for full audio or queue all 100.';
    } else if (view === 'albums') {
      headingEl.textContent = 'Top Albums & Discographies';
      subEl.textContent = 'Tap any album to open its full tracklist and high-res artwork.';
    } else if (isYt) {
      headingEl.textContent = 'YouTube Music · Studio Tracks';
      subEl.textContent = 'Single official songs & music videos — switch between Audio and Video mode anytime.';
    } else if (view === 'studio') {
      headingEl.textContent = 'Opal Studio Masters (WAV)';
      subEl.textContent = 'Clean 48 kHz live synthesis with instant .WAV, .AIFF & .MP4 visualizer exports.';
    } else {
      headingEl.textContent = 'Songs, Streams & YouTube Music';
      subEl.textContent = 'Play chart songs, official releases, full-length streams, and YouTube music right here.';
    }
  }
  if (isLib) renderLibraryView();
  else renderTrackGrid();
  if (shouldFocusContent) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setSideTab(tab) {
  state.sideTab = tab;
  document.querySelectorAll('.side-tab').forEach((b) => b.classList.toggle('active', b.dataset.side === tab));
  $('side-panel-discover')?.classList.toggle('hidden', tab !== 'discover');
  $('side-panel-party')?.classList.toggle('hidden', tab !== 'party');
  $('side-panel-queue')?.classList.toggle('hidden', tab !== 'queue');
}

// ---- Surface Style Switcher (3D Glass / Crystal All-Glass / Material Flat) ----
function applySurfaceStyle(mode, persist = true) {
  const safe = ['3d-glass', 'all-glass', 'flat'].includes(mode) ? mode : '3d-glass';
  beginThemeSwitchSnap();
  state.surfaceStyle = safe;
  state.allGlass = safe === 'all-glass';
  document.documentElement.dataset.surface = safe;
  document.documentElement.dataset.allGlass = safe === 'all-glass' ? 'true' : 'false';
  document.querySelectorAll('#surface-switcher [data-surface]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.surface === safe);
  });
  if (safe === 'flat') {
    document.querySelectorAll('.track-card, .album-card, .prism-card').forEach((el) => {
      if (el.style.transform) el.style.transform = '';
    });
  }
  invalidateThemePaintCache();
  if (persist) {
    try {
      localStorage.setItem('opal_surface_style_v1', safe);
      localStorage.setItem('opal_all_glass_v1', safe === 'all-glass' ? 'true' : 'false');
    } catch { /* ignore */ }
  }
}

function applyAllGlass(enabled, persist = true) {
  applySurfaceStyle(enabled ? 'all-glass' : '3d-glass', persist);
}

// ---- Dislike / Not Interested Learning ----
const DISLIKES_KEY = 'opal_dislikes_v1';
let dislikesMem = null;
function loadDislikes() {
  if (dislikesMem) return dislikesMem;
  try {
    const arr = JSON.parse(localStorage.getItem(DISLIKES_KEY) || '[]');
    dislikesMem = new Set(Array.isArray(arr) ? arr.slice(0, 120) : []);
  } catch {
    dislikesMem = new Set();
  }
  return dislikesMem;
}

function addDislike(track) {
  if (!track?.trackKey) return;
  const set = loadDislikes();
  set.add(track.trackKey);
  const trimmed = [...set].slice(-120);
  dislikesMem = new Set(trimmed);
  try { localStorage.setItem(DISLIKES_KEY, JSON.stringify(trimmed)); } catch { /* ignore */ }
  recordTrackTaste(track, 'skip');
}

// ---- Right-Column Smart "For You" Discovery Hub ----
let forYouSeq = 0;
function getTopTasteTerms() {
  const taste = loadTasteProfile();
  const likedArtists = (state.savedTracks || []).map((t) => primaryArtistKey(t?.artist)).filter((a) => a.length > 1);
  const artScore = new Map();
  Object.entries(taste.artists || {}).forEach(([k, v]) => artScore.set(k, Number(v) || 0));
  likedArtists.forEach((k) => artScore.set(k, (artScore.get(k) || 0) + 5));
  const topArtists = [...artScore.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);

  const genScore = new Map();
  Object.entries(taste.genres || {}).forEach(([k, v]) => genScore.set(k, Number(v) || 0));
  (state.savedTracks || []).forEach((t) => {
    const gk = String(t?.genre || '').toLowerCase().trim();
    if (gk.length > 2) genScore.set(gk, (genScore.get(gk) || 0) + 3);
  });
  const topGenres = [...genScore.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k);
  return { topArtists, topGenres };
}

function renderForYouPanel() {
  const listEl = $('for-you-list');
  const chipsEl = $('for-you-taste-chips');
  const subEl = $('for-you-subtitle');
  if (!listEl) return;

  const { topArtists, topGenres } = getTopTasteTerms();
  const seeds = state.forYouSeeds;
  if (subEl) {
    subEl.textContent = seeds?.peer
      ? `YouTube Mix · ${seeds.primary}${seeds.peer ? ` · ${seeds.peer}` : ''}`
      : 'YouTube Mix · Tuned to your current play';
  }
  if (chipsEl) {
    const tags = [
      seeds?.primary,
      seeds?.peer ? `Peer: ${seeds.peer}` : '',
      ...topArtists.slice(0, 2),
      ...topGenres.slice(0, 1),
    ].filter(Boolean);
    const unique = [...new Set(tags.map((s) => s.trim()))].slice(0, 4);
    chipsEl.innerHTML = unique.map((tag) => {
      const qTerm = tag.replace(/^Peer:\s*/i, '').trim();
      return `<button type="button" class="taste-chip" data-taste-q="${escapeHtml(qTerm)}" title="Explore ${escapeHtml(qTerm)}">${escapeHtml(tag)}</button>`;
    }).join('');
    chipsEl.querySelectorAll('[data-taste-q]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const term = chip.dataset.tasteQ;
        if (!term) return;
        $('yt-url-input').value = term;
        toast(`Exploring ${term}…`);
        runMusicSearch(term, { focusTop: true });
      });
    });
  }

  const dislikes = loadDislikes();
  const visible = (state.forYouTracks || []).filter((t) => t && !dislikes.has(t.trackKey) && t.trackKey !== state.currentTrack?.trackKey).slice(0, 10);
  if (!visible.length) {
    listEl.innerHTML = `<p class="discover-empty">Tap refresh to generate fresh personalized picks.</p>`;
    return;
  }

  listEl.innerHTML = visible.map((t, idx) => {
    const cov = safeCover(t);
    const isYtCrop = /i\.ytimg\.com\/vi\/[^/]+\/hqdefault/i.test(cov);
    const matchPct = computeMatchPercent(t);
    return `
      <div class="rec-card" data-fy-idx="${idx}">
        <div class="rec-art-wrap">
          <img${isYtCrop ? ' class="yt-crop"' : ''} src="${escapeHtml(cov)}" alt="" loading="lazy" />
        </div>
        <div class="rec-meta">
          <p class="rec-title">${escapeHtml(t.title)}</p>
          <p class="rec-sub rec-artist">${escapeHtml(t.artist)}</p>
          <div class="rec-badges">
            <span class="match-pill">${matchPct}% match</span>
            ${t.reason ? `<span class="rec-reason-pill">${escapeHtml(t.reason)}</span>` : ''}
          </div>
        </div>
        <div class="rec-actions">
          <button type="button" class="icon-btn subtle" data-fy-act="queue" title="Add to queue" aria-label="Queue ${escapeHtml(t.title)}">
            <span class="material-symbols-rounded">playlist_add</span>
          </button>
          <button type="button" class="icon-btn subtle" data-fy-act="hide" title="Not interested — improve picks" aria-label="Hide ${escapeHtml(t.title)}">
            <span class="material-symbols-rounded">close</span>
          </button>
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.rec-card').forEach((card) => {
    const idx = Number(card.dataset.fyIdx);
    const track = visible[idx];
    if (!track) return;
    card.addEventListener('click', (e) => {
      const actBtn = e.target.closest('[data-fy-act]');
      if (actBtn) {
        e.stopPropagation();
        if (actBtn.dataset.fyAct === 'queue') {
          enqueueTrack(track);
        } else if (actBtn.dataset.fyAct === 'hide') {
          addDislike(track);
          state.forYouTracks = state.forYouTracks.filter((x) => x.trackKey !== track.trackKey);
          renderForYouPanel();
          toast('Got it — we’ll recommend fewer songs like that.');
        }
        return;
      }
      if (track.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
        playFullSongForPreview(track, { keepQueue: true });
      } else {
        playTrack(track, { keepQueue: false });
      }
    });
  });
}

async function loadForYouPicks({ refresh = false } = {}) {
  const seq = ++forYouSeq;
  const seed = state.currentTrack;
  const { topArtists, topGenres } = getTopTasteTerms();
  const dislikes = [...loadDislikes()].slice(-25);
  const exclude = [
    seed?.trackKey,
    ...(state.playHistory || []).slice(-10).map((t) => t?.trackKey),
  ].filter(Boolean);

  try {
    const qs = new URLSearchParams({
      seedTitle: seed?.title || '',
      seedArtist: seed?.artist || '',
      seedYoutubeId: seed?.youtubeId || '',
      artists: topArtists.join(','),
      genres: [...new Set([seed?.genre, ...topGenres].filter((g) => g && !/^(all|youtube|audio|music|single)/i.test(g)))].join(','),
      exclude: exclude.join(','),
      dislikes: dislikes.join(','),
      refresh: refresh ? '1' : '0',
    });
    const res = await fetch(`/api/for-you?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (seq !== forYouSeq) return;
    state.forYouSeeds = data?.seeds || null;
    state.forYouTracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed(t, i));
    renderForYouPanel();
  } catch {
    renderForYouPanel();
  }
}

// ---- Animation Loop: Live Spectrum + Material You Wavy Scrubber ----
const specCanvas = $('spectrum-canvas');
const specCtx = specCanvas.getContext('2d');
const waveCanvas = $('wavy-scrubber');
const waveCtx = waveCanvas.getContext('2d');

if (specCanvas) {
  specCanvas.addEventListener('pointermove', (e) => {
    const r = specCanvas.getBoundingClientRect();
    const nx = ((e.clientX - r.left) / Math.max(r.width, 1)) * 2 - 1;
    const ny = ((e.clientY - r.top) / Math.max(r.height, 1)) * 2 - 1;
    state.vizPointer.x = Math.max(-1, Math.min(1, nx));
    state.vizPointer.y = Math.max(-1, Math.min(1, ny));
    state.vizPointer.active = true;
    if (state.gfxTier === 'full' && Math.random() < 0.35) {
      spawnSpaceSparkles((e.clientX - r.left) / Math.max(r.width, 1), (e.clientY - r.top) / Math.max(r.height, 1), state.artPalette, 1);
    }
  }, { passive: true });
  specCanvas.addEventListener('pointerdown', (e) => {
    const r = specCanvas.getBoundingClientRect();
    spawnSpaceSparkles((e.clientX - r.left) / Math.max(r.width, 1), (e.clientY - r.top) / Math.max(r.height, 1), state.artPalette, 10);
  }, { passive: true });
  specCanvas.addEventListener('pointerleave', () => {
    state.vizPointer.active = false;
    state.vizPointer.x = 0;
    state.vizPointer.y = 0;
  }, { passive: true });
}

function liftHexForDark(hex, minLum = 0.62) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return hex || '#7de8f4';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum >= minLum) return `#${clean}`;
  const t = Math.min(0.72, (minLum - lum) / Math.max(0.15, 1 - lum));
  return rgbToHex(r + (255 - r) * t, g + (255 - g) * t, b + (255 - b) * t);
}

function applyArtPalette(colors) {
  const [c1, c2, c3] = colors;
  state.artPalette = [c1, c2, c3];
  const r = document.documentElement.style;
  const c1Ink = state.darkMode ? liftHexForDark(c1, 0.68) : c1;
  r.setProperty('--art-c1', c1);
  r.setProperty('--art-c2', c2);
  r.setProperty('--art-c3', c3);
  r.setProperty('--art-ink', c1Ink);
  if ($('space-sw-1')) { $('space-sw-1').style.background = c1; $('space-sw-1').style.color = c1; }
  if ($('space-sw-2')) { $('space-sw-2').style.background = c2; $('space-sw-2').style.color = c2; }
  if ($('space-sw-3')) { $('space-sw-3').style.background = c3; $('space-sw-3').style.color = c3; }

  // Dynamically transform the ENTIRE website, browser bar & background to harmonize with every album cover / live video frame!
  const bTheme = state.browserTheme || 'auto';
  if (!state.manualThemeLock && bTheme === 'auto' && c1) {
    r.setProperty('--accent-a', c1Ink);
    r.setProperty('--accent-b', c2 || c1);
    r.setProperty('--accent-c', c3 || c2 || c1);
    r.setProperty('--md-primary', state.darkMode ? c1Ink : c1);
    const clean = (state.darkMode ? c1Ink : c1).replace('#', '');
    const lum = clean.length === 6
      ? (0.299 * parseInt(clean.slice(0, 2), 16) + 0.587 * parseInt(clean.slice(2, 4), 16) + 0.114 * parseInt(clean.slice(4, 6), 16)) / 255
      : 0.5;
    r.setProperty('--md-on-primary', lum > 0.58 ? '#061418' : '#ffffff');
    r.setProperty(
      '--md-primary-container',
      state.darkMode
        ? `color-mix(in srgb, ${c1} 36%, rgba(255, 255, 255, 0.16))`
        : `color-mix(in srgb, ${c1} 24%, #ffffff)`
    );
    r.setProperty('--md-on-primary-container', state.darkMode ? '#f8fafc' : '#08181d');
    liquidBg.setPalette(c1, c2 || c1, c3 || c1);
    const metaTheme = $('meta-theme-color');
    if (metaTheme) metaTheme.setAttribute('content', state.darkMode ? c1 : '#f6f4ef');
  }
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function getActiveVisualSource(t = state.currentTrack) {
  const coverUrl = safeCover(t);
  if (
    t?.source === 'youtube' &&
    /^[A-Za-z0-9_-]{11}$/.test(t.youtubeId || '') &&
    (state.cinemaMode || state.ytViewMode === 'video')
  ) {
    return `https://i.ytimg.com/vi/${t.youtubeId}/hqdefault.jpg`;
  }
  return coverUrl;
}

function extractArtworkPalette(imgUrl, fallbackHex = '#56d6e5') {
  if (!imgUrl) return;
  state.lastPaletteUrl = imgUrl;
  const cached = state.paletteCache.get(imgUrl);
  if (cached) {
    applyArtPalette(cached);
    return;
  }
  const safeSrc = imgUrl.startsWith('/assets/')
    ? imgUrl
    : (imgUrl.startsWith('https://') ? `/api/artwork-proxy?url=${encodeURIComponent(imgUrl)}&inline=1&name=pal` : '');
  if (!safeSrc) {
    applyArtPalette([fallbackHex || '#56d6e5', '#ff2bd6', '#00ff9d']);
    return;
  }
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 16;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, 16, 16);
      const px = g.getImageData(0, 0, 16, 16).data;
      const vibrant = [];
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i], gr = px[i + 1], b = px[i + 2];
        const mx = Math.max(r, gr, b);
        const mn = Math.min(r, gr, b);
        const sat = mx === 0 ? 0 : (mx - mn) / mx;
        const lum = (mx + mn) / 510;
        if (lum > 0.14 && lum < 0.9 && sat > 0.22) {
          vibrant.push({ r, g: gr, b, score: sat * (1 - Math.abs(lum - 0.54)) });
        }
      }
      vibrant.sort((a, b) => b.score - a.score);
      const picked = [];
      for (const p of vibrant) {
        const far = picked.every((q) => Math.hypot(p.r - q.r, p.g - q.g, p.b - q.b) > 68);
        if (far) picked.push(p);
        if (picked.length === 3) break;
      }
      const pal = [
        picked[0] ? rgbToHex(picked[0].r, picked[0].g, picked[0].b) : (fallbackHex || '#56d6e5'),
        picked[1] ? rgbToHex(picked[1].r, picked[1].g, picked[1].b) : '#ff2bd6',
        picked[2] ? rgbToHex(picked[2].r, picked[2].g, picked[2].b) : '#00ff9d',
      ];
      state.paletteCache.set(imgUrl, pal);
      if (state.lastPaletteUrl === imgUrl) applyArtPalette(pal);
    } catch {
      if (state.lastPaletteUrl === imgUrl) applyArtPalette([fallbackHex || '#56d6e5', '#ff2bd6', '#00ff9d']);
    }
  };
  img.onerror = () => {
    if (state.lastPaletteUrl === imgUrl) applyArtPalette([fallbackHex || '#56d6e5', '#ff2bd6', '#00ff9d']);
  };
  img.src = safeSrc;
}

const SPACE_LAYOUTS = [
  { id: 'center', label: 'Center' },
  { id: 'split', label: 'Split' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'vinyl', label: 'Vinyl' },
];

function bumpSpaceIdle() {
  const sec = $('space-fullscreen');
  if (!sec || !state.spaceOpen) return;
  sec.classList.remove('controls-dim');
  clearTimeout(state.spaceIdleTimer);
  state.spaceIdleTimer = setTimeout(() => {
    if (state.spaceOpen && state.isPlaying) sec.classList.add('controls-dim');
  }, 4500);
}

const STAGE_MODES = ['viz', 'both', 'lyrics'];
const STAGE_MODE_LABELS = { viz: 'Viz', both: 'Both', lyrics: 'Lyrics' };

function applyStageMode(mode, persist = true) {
  const valid = STAGE_MODES.includes(mode) ? mode : 'viz';
  state.stageMode = valid;
  if (persist) {
    try { localStorage.setItem('opal_stage_mode_v1', valid); } catch { /* ignore */ }
  }
  const specWrap = $('spectrum-wrap');
  if (specWrap) specWrap.dataset.stageMode = valid;
  const spaceSec = $('space-fullscreen');
  if (spaceSec) spaceSec.dataset.stageMode = valid;
  document.querySelectorAll('.stage-mode-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.stageMode === valid);
  });
  if ($('space-stage-mode-label')) $('space-stage-mode-label').textContent = STAGE_MODE_LABELS[valid];
  if (valid !== 'viz') {
    syncStageLyricsActiveLine(activeLyrics.activeIdx, { scroll: true });
  }
}

const BTN_LAYOUTS = ['classic', 'compact', 'split'];
const BTN_LAYOUT_LABELS = { classic: 'Classic', compact: 'Compact', split: 'Split' };
function applyBtnLayout(layout, persist = true) {
  const valid = BTN_LAYOUTS.includes(layout) ? layout : 'classic';
  state.btnLayout = valid;
  if (persist) {
    try { localStorage.setItem('opal_btn_layout_v1', valid); } catch { /* ignore */ }
  }
  const deck = $('hero-btn-deck');
  if (deck) deck.dataset.btnLayout = valid;
  const cdock = $('cinema-dock');
  if (cdock) cdock.dataset.btnLayout = valid;
  if ($('cinema-layout-label')) $('cinema-layout-label').textContent = BTN_LAYOUT_LABELS[valid] || 'Classic';
  document.querySelectorAll('.layout-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.btnLayout === valid);
  });
}

const DISCO_MODES = ['aurora', 'prism', 'pulse', 'club', 'halo'];
function applyDiscoMode(mode, persist = true) { if (!isPremium()) { closeDiscoFullscreen(); openPremiumModal(); return; }
  const valid = DISCO_MODES.includes(mode) ? mode : 'aurora';
  state.discoMode = valid;
  if (persist) {
    try { localStorage.setItem('opal_disco_mode_v1', valid); } catch { /* ignore */ }
  }
  const sec = $('disco-fullscreen');
  if (sec) sec.dataset.discoMode = valid;
  document.querySelectorAll('.disco-mode-pill[data-disco-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.discoMode === valid);
  });
}

function applyDiscoLyrics(enabled, persist = true) {
  state.discoLyrics = Boolean(enabled);
  const sec = $('disco-fullscreen');
  if (sec) sec.dataset.discoLyrics = state.discoLyrics ? 'on' : 'off';
  $('disco-lyric-btn')?.classList.toggle('active', state.discoLyrics);
  if (persist) {
    try { localStorage.setItem('opal_disco_lyrics_v1', state.discoLyrics ? 'on' : 'off'); } catch { /* ignore */ }
  }
}

function bumpDiscoIdle() {
  const sec = $('disco-fullscreen');
  if (!sec || !state.discoOpen) return;
  sec.classList.remove('controls-dim');
  clearTimeout(state.discoIdleTimer);
  state.discoIdleTimer = setTimeout(() => {
    if (state.discoOpen) sec.classList.add('controls-dim');
  }, 3200);
}

function openDiscoFullscreen() { if (!isPremium()) { openPremiumModal(); return; }
  if (state.spaceOpen) closeSpaceFullscreen();
  const sec = $('disco-fullscreen');
  if (!sec) return;
  state.discoOpen = true;
  document.body.classList.add('space-open');
  liquidBg.setActive(false);
  sec.classList.remove('hidden');
  sec.setAttribute('aria-hidden', 'false');
  applyDiscoMode(state.discoMode, false);
  updateHeroUI();
  updateTransportUI();
  bumpDiscoIdle();
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } catch { /* iPhone Safari uses viewport overlay seamlessly */ }
}

function closeDiscoFullscreen() {
  const sec = $('disco-fullscreen');
  if (!sec) return;
  state.discoOpen = false;
  if (!state.spaceOpen) {
    document.body.classList.remove('space-open');
    liquidBg.setActive(state.gfxTier === 'full');
  }
  clearTimeout(state.discoIdleTimer);
  sec.classList.remove('controls-dim');
  sec.classList.add('hidden');
  sec.setAttribute('aria-hidden', 'true');
  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  } catch { /* ignore */ }
}

function openSpaceFullscreen() {
  const sec = $('space-fullscreen');
  if (!sec) return;
  state.spaceOpen = true;
  document.body.classList.add('space-open');
  liquidBg.setActive(false);
  sec.classList.remove('hidden');
  sec.setAttribute('aria-hidden', 'false');
  sec.dataset.layout = state.spaceLayout;
  const foundViz = VIZ_MODES.find((v) => v.id === state.spaceVizMode);
  if ($('space-viz-label')) $('space-viz-label').textContent = foundViz ? foundViz.label : 'Space';
  bumpSpaceIdle();
  updateHeroUI();
  updateTransportUI();
  updateLikeUI();
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } catch { /* iPhone Safari uses viewport overlay seamlessly */ }
}

function closeSpaceFullscreen() {
  const sec = $('space-fullscreen');
  if (!sec) return;
  state.spaceOpen = false;
  document.body.classList.remove('space-open');
  liquidBg.setActive(state.gfxTier === 'full');
  clearTimeout(state.spaceIdleTimer);
  sec.classList.remove('controls-dim');
  sec.classList.add('hidden');
  sec.setAttribute('aria-hidden', 'true');
  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  } catch { /* ignore */ }
}

let _specCachedW = 560;
let _specCachedH = 96;
let _specResizeObserved = false;
function ensureSpecCanvasObserver() {
  if (_specResizeObserved || !specCanvas) return;
  _specResizeObserved = true;
  const update = (w, h) => {
    if (w > 20) _specCachedW = w;
    if (h > 20) _specCachedH = h;
  };
  const r = specCanvas.getBoundingClientRect();
  update(r.width, r.height);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (cr) update(cr.width, cr.height);
    });
    ro.observe(specCanvas);
  }
  window.addEventListener('resize', () => {
    const nr = specCanvas.getBoundingClientRect();
    update(nr.width, nr.height);
  }, { passive: true });
}

function drawFrame(nowMs = performance.now()) {
  if (document.hidden) {
    requestAnimationFrame(drawFrame);
    return;
  }
  liquidBg.setPlaying?.(state.isPlaying);
  const idleMode = !state.isPlaying && !state.isScrubbing && !state.spaceOpen && !state.discoOpen;
  const minInterval = idleMode ? 150 : (state.gfxTier === 'low' ? 55 : (state.gfxTier === 'med' ? 32 : 20));
  if (minInterval > 0 && state.lastDrawMs && (nowMs - state.lastDrawMs) < minInterval) {
    requestAnimationFrame(drawFrame);
    return;
  }
  state.lastDrawMs = nowMs;

  const pos = getCurrentPosition();
  const dur = getCurrentDuration();
  const isLive = Boolean(state.currentTrack?.isLive);
  const progress = state.isScrubbing
    ? state.scrubFraction
    : (isLive ? (state.isPlaying ? 1 : 0) : (dur > 0 ? Math.min(1, pos / dur) : 0));

  const themePaint = getCachedThemePaint(nowMs);
  const primaryCol = themePaint.primaryCol;
  const accentCol = themePaint.accentCol;
  const trackBg = themePaint.trackBg;

  // 1. Crisp Hi-DPI 12-Mode Audio Visualizer Studio (skip off-screen hero canvas when collapsed)
  const isHeroHidden = state.searchFocused || document.body.classList.contains('tab-focused') || state.spaceOpen || state.discoOpen || state.cinemaMode;
  let sw = specCanvas.width;
  let sh = specCanvas.height;
  if (!isHeroHidden && state.gfxTier === 'full') {
    ensureSpecCanvasObserver();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const tw = Math.max(320, Math.round((_specCachedW || 560) * dpr));
    const th = Math.max(72, Math.round((_specCachedH || 96) * dpr));
    if (Math.abs(specCanvas.width - tw) > 4 || Math.abs(specCanvas.height - th) > 4) {
      specCanvas.width = tw;
      specCanvas.height = th;
      sw = tw;
      sh = th;
    }
    specCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sw = tw / dpr;
    sh = th / dpr;
  } else if (!isHeroHidden) {
    specCtx.setTransform(1, 0, 0, 1, 0, 0);
  }
  const fft = audioEngine.getSpectrum();
  const [art1, art2, art3] = state.artPalette;
  const rawEnergy = !isHeroHidden
    ? renderVisualizer(specCtx, sw, sh, {
        mode: state.vizMode,
        fft: state.currentTrack?.source !== 'youtube' ? fft : null,
        isPlaying: state.isPlaying,
        phase: state.wavePhase,
        bpm: state.currentTrack?.bpm || 90,
        primaryCol: art1 || primaryCol,
        accentCol: art2 || accentCol,
        tertiaryCol: art3 || '#00ff9d',
        px: state.vizPointer.x,
        py: state.vizPointer.y,
        pointerActive: state.vizPointer.active,
      })
    : (state.isPlaying ? 0.55 : 0.08);

  if (state.spaceOpen) {
    const sc = $('space-viz-canvas');
    if (sc) {
      const dpr = state.gfxTier === 'low' ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      const targetW = Math.round(window.innerWidth * dpr);
      const targetH = Math.round(window.innerHeight * dpr);
      if (sc.width !== targetW || sc.height !== targetH) {
        sc.width = targetW;
        sc.height = targetH;
      }
      const sctx = sc.getContext('2d');
      sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderSpaceFullscreen(sctx, window.innerWidth, window.innerHeight, {
        fft: state.currentTrack?.source !== 'youtube' ? fft : null,
        isPlaying: state.isPlaying,
        phase: state.wavePhase,
        bpm: state.currentTrack?.bpm || 90,
        palette: state.artPalette,
        layout: state.spaceLayout,
        mode: state.spaceVizMode,
        px: state.spacePointer.x,
        py: state.spacePointer.y,
        gfxTier: state.gfxTier,
      });
    }
  }

  const energyVal = state.isPlaying ? Math.min(1, rawEnergy * 1.45) : 0.05;
  if (state.gfxTier === 'full' && state.isPlaying) {
    if (nowMs - (state._lastEnergyMs || 0) >= 85 && Math.abs(energyVal - (state._lastEnergyVal ?? -1)) >= 0.04) {
      state._lastEnergyMs = nowMs;
      state._lastEnergyVal = energyVal;
      document.documentElement.style.setProperty('--audio-energy', energyVal.toFixed(2));
    }
  }
  if (state.discoOpen) {
    const discoEl = $('disco-fullscreen');
    const dc = $('disco-canvas');
    if (discoEl) {
      const beatHz = Math.max(1.2, (state.currentTrack?.bpm || 112) / 60);
      const syntheticBeat = state.isPlaying
        ? Math.pow(0.5 + 0.5 * Math.sin(nowMs * 0.001 * Math.PI * 2 * beatHz), 2)
        : 0.12;
      const beatVal = state.currentTrack?.source === 'youtube' ? syntheticBeat : Math.max(syntheticBeat * 0.45, energyVal);
      discoEl.style.setProperty('--disco-beat', beatVal.toFixed(3));
      if (dc) {
        const dpr = Math.min(window.devicePixelRatio || 1, state.gfxTier === 'full' ? 1.5 : 1);
        const tw = Math.round(window.innerWidth * dpr);
        const th = Math.round(window.innerHeight * dpr);
        if (dc.width !== tw || dc.height !== th) {
          dc.width = tw;
          dc.height = th;
        }
        const dctx = dc.getContext('2d');
        dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderDiscoCanvas(dctx, window.innerWidth, window.innerHeight, {
          time: nowMs * 0.001,
          beat: beatVal,
          fft: state.currentTrack?.source !== 'youtube' ? fft : null,
          isPlaying: state.isPlaying,
          mode: state.discoMode,
          palette: state.artPalette,
          px: state.discoPointer.x,
          py: state.discoPointer.y,
        });
      }
    }
  } else if (state.gfxTier !== 'low' && !state.cinemaMode && state.isPlaying) {
    if (state.gfxTier === 'full') liquidBg.setEnergy(energyVal);
    if (!state.lastRgbPulseMs || nowMs - state.lastRgbPulseMs > 600) {
      state.lastRgbPulseMs = nowMs;
      const pulseStr = energyVal.toFixed(2);
      if (state._lastRgbPulseStr !== pulseStr) {
        state._lastRgbPulseStr = pulseStr;
        const rgbLayer = $('rgb-ambient-layer');
        if (rgbLayer) rgbLayer.style.setProperty('--rgb-pulse', pulseStr);
      }
    }
  }

  // Smooth "Sync Next" blend into the next song during the final 4.5s
  if (state.syncNext && state.isPlaying && !state.isLooping && !isLive && state.currentTrack && dur > 25 && !state.muted) {
    const remain = dur - pos;
    const baseVol = Math.max(0, Math.min(1, state.volume));
    if (remain > 0.45 && remain <= 4.5) {
      const frac = remain / 4.5;
      const ducked = Math.max(0.05, baseVol * (0.28 + 0.72 * frac));
      if (state.currentTrack.source === 'youtube') ytController.setVolume(ducked);
      else audioEngine.setVolume(ducked);
    } else if (remain <= 0.45 && remain > 0 && state._syncNextTriggeredKey !== state.currentTrack.trackKey) {
      state._syncNextTriggeredKey = state.currentTrack.trackKey;
      playNext({ fromEnded: true, syncBlend: true });
    }
  }

  // 2. Material 3 Expressive Wavy Scrubber (skip painting when hidden behind Cinema Mode)
  if (!state.cinemaMode) {
    const ww = waveCanvas.width;
    const wh = waveCanvas.height;
    waveCtx.clearRect(0, 0, ww, wh);
    const midY = wh / 2;
    const thumbX = Math.max(8, Math.min(ww - 8, progress * ww));
    const amp = state.isPlaying ? 5.2 : 0.8;
    state.wavePhase += state.isPlaying ? 0.095 : 0.015;

    waveCtx.strokeStyle = trackBg;
    waveCtx.lineWidth = 4;
    waveCtx.lineCap = 'round';
    waveCtx.beginPath();
    waveCtx.moveTo(thumbX, midY);
    waveCtx.lineTo(ww - 6, midY);
    waveCtx.stroke();

    waveCtx.strokeStyle = primaryCol;
    waveCtx.lineWidth = 4.2;
    waveCtx.beginPath();
    for (let x = 6; x <= thumbX; x += 2) {
      const y = midY + Math.sin(x * 0.085 - state.wavePhase * 1.3) * amp;
      if (x === 6) waveCtx.moveTo(x, y);
      else waveCtx.lineTo(x, y);
    }
    waveCtx.stroke();

    waveCtx.fillStyle = primaryCol;
    waveCtx.beginPath();
    waveCtx.roundRect(thumbX - 4, midY - 10, 8, 20, 4);
    waveCtx.fill();
  }

  // Timecodes & Lock-Screen Media Session position state (write ONLY when value changes!)
  if (!state.isScrubbing) {
    const pctStr = `${Math.round(progress * 1000) / 10}%`;
    const curStr = isLive ? (state.isPlaying ? 'LIVE' : '0:00') : formatTime(pos);
    const totStr = isLive ? 'LIVE' : formatTime(dur);
    const miniStr = isLive ? 'LIVE' : (dur > 0 ? `${curStr} / ${totStr}` : curStr);
    const ariaVal = String(Math.round(progress * 100));

    if (state._lastUiCur !== curStr) {
      state._lastUiCur = curStr;
      $('time-current').textContent = curStr;
      if ($('space-time-cur')) $('space-time-cur').textContent = isLive ? 'LIVE' : curStr;
      if ($('cinema-time-cur')) $('cinema-time-cur').textContent = isLive ? 'LIVE' : curStr;
    }
    if (state._lastUiTot !== totStr) {
      state._lastUiTot = totStr;
      $('time-total').textContent = totStr;
      if ($('space-time-tot')) $('space-time-tot').textContent = totStr;
      if ($('cinema-time-tot')) $('cinema-time-tot').textContent = totStr;
    }
    if (state._lastUiMini !== miniStr) {
      state._lastUiMini = miniStr;
      const mt = $('mini-time');
      if (mt) mt.textContent = miniStr;
    }
    if (state._lastUiPct !== pctStr) {
      state._lastUiPct = pctStr;
      const sf = $('space-scrubber-fill');
      if (sf) sf.style.width = pctStr;
      const pf = $('popup-progress-fill');
      if (pf) pf.style.width = pctStr;
      const fill = $('mini-progress-fill');
      if (fill) fill.style.width = pctStr;
      const cf = $('cinema-scrubber-fill');
      if (cf) cf.style.width = pctStr;
      if (state.pipWindow && !state.pipWindow.closed) {
        const pFill = state.pipWindow.document.getElementById('pip-fill');
        if (pFill) pFill.style.width = pctStr;
      }
    }
    if (state._lastUiAria !== ariaVal) {
      state._lastUiAria = ariaVal;
      waveCanvas.setAttribute('aria-valuenow', ariaVal);
    }
    syncTopbarLyrics(pos, dur, false);
    if (state.currentTrack?.source === 'youtube' && state.isPlaying && typeof window._opalTickVideoColors === 'function') {
      window._opalTickVideoColors(pos, dur, nowMs);
    }
    if (state.isPlaying && state.currentTrack && !state.currentTrack.isLive) {
      if (pos >= 30 && state.listen30Key !== state.currentTrack.trackKey) {
        state.listen30Key = state.currentTrack.trackKey;
        recordTrackTaste(state.currentTrack, 'listen30s');
        reRankQueueByLiveTaste();
        loadForYouPicks();
      }
      saveResumeState(false);
    }
    updateUpNext3DCard(pos, dur, isLive);
    if (!isLive && dur > 0 && 'mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function' && nowMs - state.lastMediaPosUpdate > 1000) {
      state.lastMediaPosUpdate = nowMs;
      try {
        navigator.mediaSession.setPositionState({
          duration: dur,
          playbackRate: 1,
          position: Math.max(0, Math.min(dur, pos)),
        });
      } catch { /* ignore out-of-range */ }
    }
  }

  requestAnimationFrame(drawFrame);
}

// ---- Instant Zero-Quota Search Autocomplete Dropdown ----
function hideSearchSuggestions() {
  const box = $('search-suggestions');
  if (box) {
    box.classList.add('hidden');
    box.innerHTML = '';
  }
}

function getRecentSearches() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((s) => typeof s === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}

function renderSearchSuggestions(queryText = '') {
  const box = $('search-suggestions');
  if (!box) return;
  const q = String(queryText || '').trim().toLowerCase();
  if (extractYouTubeId(q)) {
    hideSearchSuggestions();
    return;
  }

  const items = [];
  if (!q) {
    const recent = getRecentSearches();
    const cached = getCachedYouTubeSuggestions('', 4);
    const terms = Array.from(new Set([...recent, ...cached, ...QUICK_SEARCH_CHIPS.slice(0, 6)])).slice(0, 6);
    if (!terms.length) {
      hideSearchSuggestions();
      return;
    }
    box.innerHTML = `<div class="sugg-group-label">Recent &amp; Trending</div>` + terms.map((t) => `
      <button type="button" class="sugg-item" data-sugg-q="${escapeHtml(t)}">
        <span class="material-symbols-rounded" style="font-size:16px;color:var(--md-primary)">search</span>
        <span class="sugg-meta"><span class="sugg-title">${escapeHtml(t)}</span></span>
      </button>
    `).join('');
  } else {
    const songMatches = [...state.trendingTracks, ...ALL_INITIAL_TRACKS]
      .filter((t) => t && ((t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q)))
      .slice(0, 4);
    const albumMatches = state.trendingAlbums
      .filter((a) => a && ((a.title || '').toLowerCase().includes(q) || (a.artist || '').toLowerCase().includes(q)))
      .slice(0, 2);
    const cachedTerms = getCachedYouTubeSuggestions(q, 3);

    if (cachedTerms.length) {
      items.push(`<div class="sugg-group-label">Instant Queries</div>`);
      cachedTerms.forEach((term) => items.push(`
        <button type="button" class="sugg-item" data-sugg-q="${escapeHtml(term)}">
          <span class="material-symbols-rounded" style="font-size:16px;color:var(--md-primary)">bolt</span>
          <span class="sugg-meta"><span class="sugg-title">${escapeHtml(term)}</span><span class="sugg-sub">Cached · Instant</span></span>
        </button>
      `));
    }
    if (songMatches.length) {
      items.push(`<div class="sugg-group-label">Songs</div>`);
      songMatches.forEach((t, i) => items.push(`
        <button type="button" class="sugg-item" data-sugg-track="${i}">
          <img src="${escapeHtml(safeCover(t))}" alt="" />
          <span class="sugg-meta"><span class="sugg-title">${escapeHtml(t.title)}</span><span class="sugg-sub">${escapeHtml(t.artist)}</span></span>
        </button>
      `));
    }
    if (albumMatches.length) {
      items.push(`<div class="sugg-group-label">Albums</div>`);
      albumMatches.forEach((a, i) => items.push(`
        <button type="button" class="sugg-item" data-sugg-album="${i}">
          <img src="${escapeHtml(a.cover)}" alt="" />
          <span class="sugg-meta"><span class="sugg-title">${escapeHtml(a.title)}</span><span class="sugg-sub">Album · ${escapeHtml(a.artist)}</span></span>
        </button>
      `));
    }
    items.push(`
      <button type="button" class="sugg-item" data-sugg-q="${escapeHtml(queryText.trim())}">
        <span class="material-symbols-rounded" style="font-size:16px;color:var(--md-primary)">search</span>
        <span class="sugg-meta"><span class="sugg-title">Search "${escapeHtml(queryText.trim())}"</span><span class="sugg-sub">Songs, albums, discography &amp; YouTube</span></span>
      </button>
    `);
    box.innerHTML = items.join('');

    box.querySelectorAll('[data-sugg-track]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = songMatches[Number(btn.dataset.suggTrack)];
        hideSearchSuggestions();
        if (t) {
          if (t.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(t);
          else playTrack(t);
        }
      });
    });
    box.querySelectorAll('[data-sugg-album]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = albumMatches[Number(btn.dataset.suggAlbum)];
        hideSearchSuggestions();
        if (a) openAlbumModal(a);
      });
    });
  }

  box.querySelectorAll('[data-sugg-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const term = btn.dataset.suggQ;
      $('yt-url-input').value = term;
      hideSearchSuggestions();
      runMusicSearch(term, { focusTop: true });
    });
  });

  box.classList.remove('hidden');
}

// ---- Interactive Account / Sign-In Modal ----
function openAuthModal() {
  const modal = $('auth-modal');
  const body = $('auth-modal-body');
  if (!modal || !body) return;
  const user = state.user;
  $('auth-modal-title').textContent = user ? 'Your Opal Profile' : 'Sign in to Opal';

  if (user) {
    const avatarHtml = user.photoURL
      ? `<img class="auth-modal-avatar" src="${escapeHtml(safeHref(user.photoURL))}" alt="" />`
      : `<div class="auth-modal-icon-orb"><span class="material-symbols-rounded">account_circle</span></div>`;
    body.innerHTML = `
      <div class="auth-modal-hero">
        ${avatarHtml}
        <div>
          <h4 style="margin:0;font-size:18px;font-weight:800">${escapeHtml(user.displayName || 'Opal Listener')}</h4>
          <p style="margin:2px 0 0;font-size:12.5px;color:var(--text-muted)">${escapeHtml(user.email || 'Google account connected')}</p>
        </div>
        <div class="auth-stats-grid">
          <div class="auth-stat-card"><strong>${state.savedTracks.length}</strong><span>Favorites</span></div>
          <div class="auth-stat-card"><strong>${state.playlists.length}</strong><span>Playlists</span></div>
          <div class="auth-stat-card"><strong>${state.myRooms.length}</strong><span>Rooms</span></div>
        </div>
      </div>
      <div class="modal-actions" style="margin-top:8px">
        <button type="button" id="auth-go-lib" class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">library_music</span>
          <span>Open My Library</span>
        </button>
        <button type="button" id="auth-go-party" class="pill-btn primary-tonal full-width">
          <span class="material-symbols-rounded">group</span>
          <span>Host or Join Listening Party</span>
        </button>
        <button type="button" id="auth-signout-btn" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">logout</span>
          <span>Sign Out</span>
        </button>
      </div>
    `;
    $('auth-go-lib')?.addEventListener('click', () => {
      modal.classList.add('hidden');
      setView('library');
    });
    $('auth-go-party')?.addEventListener('click', () => {
      modal.classList.add('hidden');
      setSideTab('party');
      $('side-panel-party')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    $('auth-signout-btn')?.addEventListener('click', async () => {
      await signOutUser();
      modal.classList.add('hidden');
      toast('Signed out');
    });
  } else {
    body.innerHTML = `
      <div class="auth-modal-hero">
        <div class="auth-modal-icon-orb"><span class="material-symbols-rounded">sparkles</span></div>
        <h4 style="margin:0;font-size:18px;font-weight:800">Sync your vibe across devices</h4>
        <ul class="auth-perks-list">
          <li><span class="material-symbols-rounded">favorite</span><span>Save Favorites &amp; build exportable .M3U playlists</span></li>
          <li><span class="material-symbols-rounded">group</span><span>Host 6-character Listening Parties &amp; sync queues live</span></li>
          <li><span class="material-symbols-rounded">celebration</span><span>Send full-screen reactions, Vibe Polls &amp; Beat Drops</span></li>
        </ul>
      </div>
      <div class="modal-actions" style="margin-top:8px">
        <button type="button" id="auth-google-go" class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">account_circle</span>
          <span>Continue with Google</span>
        </button>
        <a href="${escapeHtml(standaloneUrl.toString())}" target="_blank" rel="noopener noreferrer" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">open_in_new</span>
          <span>Open in Full Browser (if popup blocked)</span>
        </a>
      </div>
    `;
    $('auth-google-go')?.addEventListener('click', async () => {
      const btn = $('auth-google-go');
      btn.disabled = true;
      const u = await ensureSignedIn();
      btn.disabled = false;
      if (u) modal.classList.add('hidden');
    });
  }
  modal.classList.remove('hidden');
}

// ---- Pop-Up / Document Picture-in-Picture Floating Player ----
function syncDocumentPipUI() {
  const pw = state.pipWindow;
  if (!pw || pw.closed) return;
  const doc = pw.document;
  const t = state.currentTrack;
  if (!t) return;
  const cov = doc.getElementById('pip-cover');
  const title = doc.getElementById('pip-title');
  const artist = doc.getElementById('pip-artist');
  const playBtn = doc.getElementById('pip-play');
  if (cov) cov.src = new URL(safeCover(t), window.location.origin).toString();
  if (title) title.textContent = t.title || 'Opal';
  if (artist) artist.textContent = t.artist || 'Opal Music';
  if (playBtn) playBtn.textContent = state.isPlaying ? '❚❚' : '▶';
}

async function openPopupPlayer() {
  // Prefer native always-on-top Document Picture-in-Picture (Chrome / Edge desktop)
  if ('documentPictureInPicture' in window && window.documentPictureInPicture?.requestWindow) {
    try {
      if (state.pipWindow && !state.pipWindow.closed) {
        state.pipWindow.focus();
        return;
      }
      const pw = await window.documentPictureInPicture.requestWindow({ width: 360, height: 184 });
      state.pipWindow = pw;
      const [c1, c2] = state.artPalette;
      pw.document.head.innerHTML = `<title>Opal Mini Player</title><style>
        *{box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif}
        body{margin:0;padding:14px;background:radial-gradient(circle at top left,${c1}44,#071014 68%);color:#ecf4f6;display:flex;flex-direction:column;gap:12px;height:100vh;justify-content:center}
        .row{display:flex;align-items:center;gap:12px}
        img{width:64px;height:64px;border-radius:14px;object-fit:cover;box-shadow:0 8px 24px rgba(0,0,0,.5)}
        .meta{flex:1;min-width:0}
        h3{margin:0;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        p{margin:3px 0 0;font-size:12px;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .bar{height:5px;border-radius:99px;background:rgba(255,255,255,.16);overflow:hidden}
        #pip-fill{height:100%;width:0%;background:linear-gradient(90deg,${c1},${c2})}
        .btns{display:flex;justify-content:center;gap:16px;align-items:center}
        button{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#fff;border-radius:50%;width:38px;height:38px;font-size:15px;cursor:pointer}
        #pip-play{width:46px;height:46px;background:${c1};color:#041014;font-weight:800;border:none}
      </style>`;
      pw.document.body.innerHTML = `
        <div class="row">
          <img id="pip-cover" src="${escapeHtml(new URL(safeCover(state.currentTrack), window.location.origin).toString())}" alt="" />
          <div class="meta">
            <h3 id="pip-title">${escapeHtml(state.currentTrack?.title || 'Opal')}</h3>
            <p id="pip-artist">${escapeHtml(state.currentTrack?.artist || '')}</p>
          </div>
        </div>
        <div class="bar"><div id="pip-fill"></div></div>
        <div class="btns">
          <button id="pip-prev" aria-label="Previous">⏮</button>
          <button id="pip-play" aria-label="Play or pause">${state.isPlaying ? '❚❚' : '▶'}</button>
          <button id="pip-next" aria-label="Next">⏭</button>
        </div>
      `;
      pw.document.getElementById('pip-prev')?.addEventListener('click', playPrev);
      pw.document.getElementById('pip-play')?.addEventListener('click', () => $('play-pause-btn').click());
      pw.document.getElementById('pip-next')?.addEventListener('click', playNext);
      pw.addEventListener('pagehide', () => { state.pipWindow = null; });
      toast('Opened always-on-top Pop-Up Player!');
      return;
    } catch {
      // Fall through cleanly to draggable in-app pop-up card
    }
  }
  const el = $('floating-popup-player');
  if (el) {
    el.classList.toggle('hidden');
    updateHeroUI();
    updateTransportUI();
    updateLikeUI();
    if (!el.classList.contains('hidden')) toast('Pop-Up Player open — drag anywhere!');
  }
}

function initPopupDrag() {
  const card = $('floating-popup-player');
  const handle = $('popup-drag-handle');
  if (!card || !handle) return;
  let dragging = false;
  let startX = 0, startY = 0, origLeft = 0, origTop = 0;
  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    dragging = true;
    const rect = card.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    card.style.right = 'auto';
    card.style.bottom = 'auto';
    card.style.left = `${origLeft}px`;
    card.style.top = `${origTop}px`;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const nextL = Math.max(8, Math.min(window.innerWidth - card.offsetWidth - 8, origLeft + (e.clientX - startX)));
    const nextT = Math.max(8, Math.min(window.innerHeight - card.offsetHeight - 8, origTop + (e.clientY - startY)));
    card.style.left = `${nextL}px`;
    card.style.top = `${nextT}px`;
  });
  handle.addEventListener('pointerup', () => { dragging = false; });
}

// ---- Wire Events ----
function bindEvents() {
  initPaletteDots();
  initPopupDrag();
  renderQuickSearchChips();
  initMediaSessionHandlers();
  applyGfxTier(state.gfxTier, false);
  applyMaterialTheme(DEFAULT_TRACK.seedHex, true);
  attach3DTilt($('prism-card'), $('prism-glare'), 12);

  // Graphics quality switcher (Low / Med / Full)
  document.querySelectorAll('.gfx-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyGfxTier(btn.dataset.gfx, true);
      toast(`Graphics: ${btn.dataset.gfx.toUpperCase()}`);
    });
  });

  // Keyless YouTube Innertube active — zero API key prompts
  $('quota-banner-close')?.addEventListener('click', () => $('yt-quota-banner')?.classList.add('hidden'));

  // Minimal Topbar Lyrics Click, Stage Mode (Viz/Both/Lyrics), Button Layouts & Disco Lightstage
  applyStageMode(state.stageMode, false);
  applyBtnLayout(state.btnLayout, false);
  applyDiscoMode(state.discoMode, false);

  $('hero-expand-btn')?.addEventListener('click', () => {
    setSearchFocused(false);
    setTabFocused(false);
  });
  $('topbar-now-playing')?.addEventListener('click', () => {
    if (state.searchFocused) {
      setSearchFocused(false);
      $('hero-deck')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (window.scrollY > 200) {
      $('hero-deck')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      applyStageMode(state.stageMode === 'lyrics' ? 'both' : 'lyrics');
      toast(state.stageMode === 'lyrics' ? 'Lyrics stage on' : 'Visualizer + Lyrics');
    }
  });

  document.querySelectorAll('.stage-mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => applyStageMode(btn.dataset.stageMode));
  });
  $('space-stage-mode-btn')?.addEventListener('click', () => {
    const idx = STAGE_MODES.indexOf(state.stageMode);
    applyStageMode(STAGE_MODES[(idx + 1) % STAGE_MODES.length]);
    toast(`Stage: ${STAGE_MODE_LABELS[state.stageMode]}`);
  });

  document.querySelectorAll('.layout-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyBtnLayout(btn.dataset.btnLayout);
      toast(`Button layout: ${btn.dataset.btnLayout}`);
    });
  });

  // Surface Style Switcher: 3D Glass / Crystal All-Glass / Material Flat
  applySurfaceStyle(state.surfaceStyle, false);
  document.querySelectorAll('#surface-switcher [data-surface]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.surface;
      applySurfaceStyle(mode);
      const label = mode === 'flat' ? 'Material Flat' : (mode === 'all-glass' ? 'Crystal All-Glass' : '3D Liquid Glass');
      toast(`Interface style: ${label}`);
    });
  });

  // Live Audio Quality Details click
  $('hero-quality-badge')?.addEventListener('click', () => {
    const info = getAudioQualityInfo(state.currentTrack);
    toast(`${info.label} — ${info.detail}`);
  });

  // For You Right-Sidebar Discovery Hub
  $('for-you-refresh-btn')?.addEventListener('click', () => {
    toast('Refreshing personalized picks…');
    loadForYouPicks({ refresh: true });
  });
  $('for-you-playmix-btn')?.addEventListener('click', () => {
    const picks = (state.forYouTracks || []).slice(0, 16);
    if (!picks.length) {
      toast('Still loading picks — try again in a moment.');
      return;
    }
    state.queueUserEdited = false;
    state.localQueue = picks.slice(1);
    renderQueue();
    const first = picks[0];
    if (first.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
      playFullSongForPreview(first, { keepQueue: true });
    } else {
      playTrack(first, { keepQueue: true });
    }
    toast(`Playing For You Mix (${picks.length} tracks)`);
  });

  // Upgraded Disco Fullscreen Lightstage
  applyDiscoLyrics(state.discoLyrics, false);
  $('disco-btn')?.addEventListener('click', openDiscoFullscreen);
  $('disco-exit-btn')?.addEventListener('click', closeDiscoFullscreen);
  $('disco-lyric-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    applyDiscoLyrics(!state.discoLyrics);
    bumpDiscoIdle();
  });
  $('disco-art-btn')?.addEventListener('click', () => {
    $('play-pause-btn')?.click();
    bumpDiscoIdle();
  });
  document.querySelectorAll('.disco-mode-pill[data-disco-mode]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyDiscoMode(btn.dataset.discoMode);
      bumpDiscoIdle();
    });
  });
  $('disco-fullscreen')?.addEventListener('pointermove', (ev) => {
    bumpDiscoIdle();
    const nx = (ev.clientX / Math.max(window.innerWidth, 1)) - 0.5;
    const ny = (ev.clientY / Math.max(window.innerHeight, 1)) - 0.5;
    state.discoPointer.x = nx;
    state.discoPointer.y = ny;
    const sec = $('disco-fullscreen');
    if (sec) {
      sec.style.setProperty('--disco-px', nx.toFixed(3));
      sec.style.setProperty('--disco-py', ny.toFixed(3));
    }
  });
  $('disco-fullscreen')?.addEventListener('pointerdown', bumpDiscoIdle);
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('tab-hidden', document.hidden);
  });
  $('compact-play-btn')?.addEventListener('click', () => $('play-pause-btn').click());
  $('compact-next-btn')?.addEventListener('click', playNext);

  // Subtle 3D mouse parallax on the floating album artwork backdrop (desktop Full GFX only)
  if (window.matchMedia('(pointer: fine)').matches) {
    window.addEventListener('pointermove', (e) => {
      if (state.gfxTier !== 'full') return;
      const px = ((e.clientX / Math.max(window.innerWidth, 1)) - 0.5) * -28;
      const py = ((e.clientY / Math.max(window.innerHeight, 1)) - 0.5) * -22;
      const bg = $('artwork-backdrop');
      if (bg) {
        bg.style.setProperty('--bg-px', `${px.toFixed(1)}px`);
        bg.style.setProperty('--bg-py', `${py.toFixed(1)}px`);
      }
    }, { passive: true });
  }

  // Hero Deck cursor-tracked glossy spotlight
  const heroDeck = $('hero-deck');
  heroDeck.addEventListener('pointermove', (e) => {
    if (state.gfxTier === 'low') return;
    const r = heroDeck.getBoundingClientRect();
    heroDeck.style.setProperty('--spot-x', `${((e.clientX - r.left) / Math.max(r.width, 1) * 100).toFixed(1)}%`);
    heroDeck.style.setProperty('--spot-y', `${((e.clientY - r.top) / Math.max(r.height, 1) * 100).toFixed(1)}%`);
  });

  // Expressive Material You ripple burst on interactive buttons
  document.addEventListener('pointerdown', (e) => {
    if (state.gfxTier === 'low') return;
    const btn = e.target.closest('.pill-btn, .play-morph-btn, .icon-btn, .mini-play-btn');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const rip = document.createElement('span');
    rip.className = 'ripple-burst';
    rip.style.width = rip.style.height = `${size}px`;
    rip.style.left = `${e.clientX - rect.left - size / 2}px`;
    rip.style.top = `${e.clientY - rect.top - size / 2}px`;
    btn.appendChild(rip);
    setTimeout(() => rip.remove(), 580);
  });

  // 10-Mode Visualizer Studio selector + canvas click-to-cycle
  const setVizMode = (modeId) => {
    state.vizMode = modeId;
    state.spaceVizMode = modeId;
    document.querySelectorAll('.viz-pill').forEach((b) => b.classList.toggle('active', b.dataset.viz === modeId));
    const found = VIZ_MODES.find((v) => v.id === modeId);
    if ($('space-viz-label')) $('space-viz-label').textContent = found ? found.label : modeId;
    toast(`Visualizer: ${found ? found.label : modeId}`);
  };
  document.querySelectorAll('.viz-pill').forEach((btn) => {
    btn.addEventListener('click', () => setVizMode(btn.dataset.viz));
  });
  const cycleVizMode = () => {
    const cur = state.spaceOpen ? state.spaceVizMode : state.vizMode;
    const idx = VIZ_MODES.findIndex((v) => v.id === cur);
    setVizMode(VIZ_MODES[(idx + 1) % VIZ_MODES.length].id);
  };
  specCanvas.addEventListener('click', cycleVizMode);
  $('space-viz-btn')?.addEventListener('click', cycleVizMode);
  $('queue-filter-input')?.addEventListener('input', (e) => {
    state.queueFilter = e.target.value;
    renderQueue();
  });

  // Floating Mini-Player Dock & Pop-Up Player controls
  $('popup-player-btn')?.addEventListener('click', openPopupPlayer);
  $('mini-popup-btn')?.addEventListener('click', openPopupPlayer);
  $('popup-close-btn')?.addEventListener('click', () => $('floating-popup-player')?.classList.add('hidden'));
  $('popup-play-btn')?.addEventListener('click', () => $('play-pause-btn').click());
  $('popup-prev-btn')?.addEventListener('click', playPrev);
  $('popup-next-btn')?.addEventListener('click', playNext);
  $('popup-like-btn')?.addEventListener('click', () => $('like-btn').click());
  $('popup-fs-btn')?.addEventListener('click', openSpaceFullscreen);
  $('popup-progress-track')?.addEventListener('click', (e) => {
    if (state.currentTrack?.isLive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    seekCurrent(frac * getCurrentDuration());
  });

  $('mini-play-btn')?.addEventListener('click', () => $('play-pause-btn').click());
  $('mini-prev-btn')?.addEventListener('click', playPrev);
  $('mini-next-btn')?.addEventListener('click', playNext);
  $('mini-like-btn')?.addEventListener('click', () => $('like-btn').click());
  $('mini-shuffle-btn')?.addEventListener('click', shuffleQueue);
  $('mini-loop-btn')?.addEventListener('click', () => $('loop-btn').click());
  $('mini-viz-btn')?.addEventListener('click', cycleVizMode);
  $('mini-download-btn')?.addEventListener('click', () => openDownloadModal(state.currentTrack));
  $('mini-queue-btn')?.addEventListener('click', () => {
    setSideTab('queue');
    $('side-panel-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('mini-mute-btn')?.addEventListener('click', () => $('mute-btn').click());
  $('mini-vol-slider')?.addEventListener('input', (e) => {
    state.volume = Number(e.target.value) / 100;
    state.muted = state.volume === 0;
    audioEngine.setVolume(state.volume);
    ytController.setVolume(state.volume);
    updateTransportUI();
  });
  $('mini-progress-track')?.addEventListener('click', (e) => {
    if (state.currentTrack?.isLive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    seekCurrent(frac * getCurrentDuration());
  });
  $('mini-scroll-top')?.addEventListener('click', () => {
    setSearchFocused(false);
    heroDeck.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  if ('IntersectionObserver' in window) {
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        $('mini-player')?.classList.toggle('visible', !en.isIntersecting);
      });
    }, { threshold: 0.15 });
    obs.observe(heroDeck);
  }

  $('rgb-toggle-btn')?.addEventListener('click', () => {
    state.rgbMode = !state.rgbMode;
    $('rgb-toggle-btn').classList.toggle('active', state.rgbMode);
    document.body.classList.toggle('rgb-active', state.rgbMode);
    if (!state.rgbMode) document.body.classList.remove('is-video-color-sync');
    toast(state.rgbMode ? 'Video Colors sync ON' : 'Video Colors sync OFF');
  });
  $('theme-toggle-btn')?.addEventListener('click', () => applyMaterialTheme(state.seedHex, !state.darkMode));
  $('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    setSearchFocused(false);
    setView('listen');
  });

  $('yt-url-form').addEventListener('submit', (e) => {
    e.preventDefault();
    hideSearchSuggestions();
    if (window.matchMedia('(max-width: 820px)').matches) $('yt-url-input')?.blur();
    loadYouTubeFromInput('play');
  });
  $('yt-url-input').addEventListener('focus', (e) => renderSearchSuggestions(e.target.value));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#yt-url-form')) hideSearchSuggestions();
  });
  $('yt-url-input').addEventListener('input', (e) => {
    const val = e.target.value;
    if (extractYouTubeId(val)) {
      hideSearchSuggestions();
      return;
    }
    state.searchQuery = val;
    renderSearchSuggestions(val);
    if (!val.trim()) {
      state.fullSearchResults = null;
      state.previewSearchResults = null;
      state.albumSearchResults = null;
      state.artistProfile = null;
      state.ytSearchResults = null;
      state.ytAudioResults = null;
      state.ytVideoResults = null;
      state.ytNextPageToken = '';
      state.ytAudioRefined = false;
      state.ytSearchError = '';
      state.currentPage = 1;
      setSearchFocused(false);
    }
    renderGenreStrip();
    renderGenrePlaylists();
    renderYouTubeSearchPanel();
    renderArtistSpotlight();
    renderAlbumsShowcase();
    if (state.activeView !== 'library') renderTrackGrid();
    if (!val.trim()) renderArtworkBackdrop();
  });
  $('yt-queue-btn').addEventListener('click', () => loadYouTubeFromInput('queue'));
  $('yt-toggle-prism-btn').addEventListener('click', () => {
    state.ytViewMode = state.ytViewMode === 'audio' ? 'video' : 'audio';
    updateHeroUI();
    if (state.ytViewMode === 'video') window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('yt-mode-audio')?.addEventListener('click', () => {
    state.ytViewMode = 'audio';
    updateHeroUI();
  });
  $('yt-mode-video')?.addEventListener('click', () => {
    state.ytViewMode = 'video';
    updateHeroUI();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('fullscreen-btn')?.addEventListener('click', openSpaceFullscreen);
  $('mini-fs-btn')?.addEventListener('click', openSpaceFullscreen);
  $('space-exit-btn')?.addEventListener('click', closeSpaceFullscreen);
  $('space-layout-btn')?.addEventListener('click', () => {
    const idx = SPACE_LAYOUTS.findIndex((l) => l.id === state.spaceLayout);
    const next = SPACE_LAYOUTS[(idx + 1) % SPACE_LAYOUTS.length];
    state.spaceLayout = next.id;
    const sec = $('space-fullscreen');
    if (sec) sec.dataset.layout = next.id;
    if ($('space-layout-label')) $('space-layout-label').textContent = next.label;
    toast(`Layout: ${next.label}`);
  });
  $('space-play-btn')?.addEventListener('click', () => $('play-pause-btn').click());
  $('space-prev-btn')?.addEventListener('click', playPrev);
  $('space-next-btn')?.addEventListener('click', playNext);
  $('space-shuffle-btn')?.addEventListener('click', shuffleQueue);
  $('space-loop-btn')?.addEventListener('click', () => $('loop-btn').click());
  $('space-like-btn')?.addEventListener('click', () => $('like-btn').click());
  $('space-scrubber')?.addEventListener('click', (e) => {
    if (state.currentTrack?.isLive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    seekCurrent(frac * getCurrentDuration());
  });
  const spaceSec = $('space-fullscreen');
  if (spaceSec) {
    let lastSparkMs = 0;
    const onSpaceMove = (e) => {
      if (!state.spaceOpen) return;
      bumpSpaceIdle();
      const pt = e.touches?.[0] || e;
      const nx = pt.clientX / Math.max(window.innerWidth, 1);
      const ny = pt.clientY / Math.max(window.innerHeight, 1);
      state.spacePointer.x = nx - 0.5;
      state.spacePointer.y = ny - 0.5;
      const now = performance.now();
      if (state.gfxTier !== 'low' && now - lastSparkMs > 45) {
        lastSparkMs = now;
        spawnSpaceSparkles(nx, ny, state.artPalette, state.gfxTier === 'full' ? 5 : 2);
      }
    };
    spaceSec.addEventListener('pointermove', onSpaceMove, { passive: true });
    spaceSec.addEventListener('pointerdown', (e) => {
      bumpSpaceIdle();
      const nx = e.clientX / Math.max(window.innerWidth, 1);
      const ny = e.clientY / Math.max(window.innerHeight, 1);
      spawnSpaceSparkles(nx, ny, state.artPalette, state.gfxTier === 'low' ? 6 : 14);
    });
  }
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && state.spaceOpen) {
      closeSpaceFullscreen();
    }
  });
  $('play-full-song-btn')?.addEventListener('click', () => {
    if (state.currentTrack?.source === 'preview') playFullSongForPreview(state.currentTrack);
  });

  $('play-pause-btn').addEventListener('click', () => {
    if (state.isPlaying) pauseCurrent();
    else if (getCurrentPosition() > 0.2) resumeCurrent();
    else playTrack(state.currentTrack);
  });
  $('next-btn').addEventListener('click', playNext);
  $('prev-btn').addEventListener('click', playPrev);
  $('loop-btn').addEventListener('click', () => {
    state.isLooping = !state.isLooping;
    updateTransportUI();
    toast(state.isLooping ? 'Loop on' : 'Loop off');
  });
  $('download-btn').addEventListener('click', () => openDownloadModal(state.currentTrack));
  $('add-to-queue-btn').addEventListener('click', () => enqueueTrack(state.currentTrack));
  $('add-to-playlist-btn').addEventListener('click', () => openPlaylistModal(state.currentTrack));

  $('like-btn').addEventListener('click', async () => {
    const user = await ensureSignedIn();
    if (!user) return;
    try {
      const saved = await libraryManager.toggleSave(state.currentTrack);
      toast(saved ? 'Saved to Favorites' : 'Removed from Favorites');
    } catch (err) {
      toast(err.message);
    }
  });

  $('volume-slider').addEventListener('input', (e) => {
    state.volume = Number(e.target.value) / 100;
    state.muted = state.volume === 0;
    audioEngine.setVolume(state.volume);
    ytController.setVolume(state.volume);
    updateTransportUI();
  });
  $('mute-btn').addEventListener('click', () => {
    state.muted = !state.muted;
    const v = state.muted ? 0 : state.volume || 0.7;
    audioEngine.setVolume(v);
    ytController.setVolume(v);
    updateTransportUI();
  });

  // Wavy scrubber pointer interaction
  const scrubFromClientX = (clientX) => {
    const rect = waveCanvas.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(rect.width, 1)));
  };
  waveCanvas.addEventListener('pointerdown', (e) => {
    if (state.currentTrack?.isLive) return;
    state.isScrubbing = true;
    state.scrubFraction = scrubFromClientX(e.clientX);
    waveCanvas.setPointerCapture(e.pointerId);
  });
  waveCanvas.addEventListener('pointermove', (e) => {
    if (!state.isScrubbing) return;
    state.scrubFraction = scrubFromClientX(e.clientX);
    $('time-current').textContent = formatTime(state.scrubFraction * getCurrentDuration());
  });
  waveCanvas.addEventListener('pointerup', () => {
    if (!state.isScrubbing) return;
    state.isScrubbing = false;
    seekCurrent(state.scrubFraction * getCurrentDuration());
  });

  // Tabs & filters
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });
  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => setSideTab(btn.dataset.side));
  });
  document.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const flt = btn.dataset.filter;
      state.filter = flt;
      state.currentPage = 1;
      state.fullSearchResults = null;
      state.previewSearchResults = null;
      state.albumSearchResults = null;
      state.artistProfile = null;
      state.ytSearchResults = null;
      state.ytAudioResults = null;
      state.ytVideoResults = null;
      state.ytNextPageToken = '';
      document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b === btn));
      if (flt === 'local') {
        setView('myfiles');
        return;
      }
      if (flt === 'youtube') {
        setView('youtube');
        return;
      }
      renderGenreStrip();
      renderGenrePlaylists();
      renderYouTubeSearchPanel();
      renderArtistSpotlight();
      renderAlbumsShowcase();
      renderTrackGrid();
    });
  });

  // Get Desktop & Mobile App modal + one-click PWA install prompt
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('pwa-install-btn')?.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    $('pwa-install-btn')?.classList.add('hidden');
    toast('Opal Music app installed!');
  });
  $('get-app-btn')?.addEventListener('click', () => {
    $('get-app-modal')?.classList.remove('hidden');
  });
  $('pwa-install-btn')?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const res = await deferredInstallPrompt.userChoice.catch(() => ({ outcome: 'dismissed' }));
    if (res?.outcome === 'accepted') {
      $('get-app-modal')?.classList.add('hidden');
    }
    deferredInstallPrompt = null;
  });
  $('copy-linux-cmd-btn')?.addEventListener('click', async () => {
    const cmd = $('linux-install-cmd')?.textContent?.trim();
    if (!cmd) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(cmd);
      ok = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = cmd;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch { ok = false; }
    }
    const label = $('copy-linux-cmd-btn')?.querySelector('span:last-child');
    if (ok) {
      if (label) {
        label.textContent = 'Copied!';
        window.setTimeout(() => { label.textContent = 'Copy'; }, 1800);
      }
      toast('Linux install command copied!');
    } else {
      toast('Select and copy the Linux command above.');
    }
  });

  $('party-pill-btn').addEventListener('click', () => {
    setSideTab('party');
    $('side-panel-party').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  // Interactive Account / Sign-In Modal trigger
  $('auth-btn').addEventListener('click', () => openAuthModal());
  $('auth-fallback-close').addEventListener('click', () => $('auth-fallback-banner').classList.add('hidden'));

  // Party forms
  $('create-party-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = await ensureSignedIn();
    if (!user) return;
    try {
      const room = await partyManager.createRoom({
        name: $('party-name-input').value,
        currentTrack: state.currentTrack,
        isPlaying: state.isPlaying,
        positionSec: getCurrentPosition(),
        allowGuestControl: $('party-guest-control').checked,
      });
      $('party-name-input').value = '';
      toast(`Party created · Share code ${room.code}`);
    } catch (err) {
      toast(err.message);
    }
  });

  $('join-party-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = normalizePartyCode($('party-code-input').value);
    if (code.length !== 6) {
      toast('Enter a 6-character party code.');
      return;
    }
    const user = await ensureSignedIn();
    if (!user) return;
    try {
      const room = await partyManager.joinRoom(code);
      $('party-code-input').value = '';
      toast(`Joined party ${room.code}!`);
      if (room.currentTrack) applyRemotePlaybackState(room);
    } catch (err) {
      toast(err.message);
    }
  });

  $('party-code-input').addEventListener('input', (e) => {
    e.target.value = normalizePartyCode(e.target.value);
  });

  $('copy-code-btn').addEventListener('click', () => {
    if (!state.partyRoom) return;
    navigator.clipboard?.writeText(state.partyRoom.code);
    toast(`Copied code ${state.partyRoom.code}`);
  });

  $('share-invite-btn').addEventListener('click', async () => {
    if (!state.partyRoom) return;
    const link = `${window.location.origin}/?party=${state.partyRoom.code}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Join my Opal listening party', text: `Party code: ${state.partyRoom.code}`, url: link });
        return;
      } catch { /* fallback to copy */ }
    }
    navigator.clipboard?.writeText(link);
    toast('Invite link copied — send it to your friend!');
  });

  $('active-guest-control').addEventListener('change', (e) => {
    partyManager.toggleGuestControl(e.target.checked).catch((err) => toast(err.message));
  });
  $('active-room-lock')?.addEventListener('change', (e) => {
    partyManager.toggleRoomLock(e.target.checked)
      .then(() => toast(e.target.checked ? 'Room locked — no new joins' : 'Room unlocked'))
      .catch((err) => toast(err.message));
  });

  $('leave-party-btn').addEventListener('click', () => {
    partyManager.leaveRoom().then(() => toast('Left listening party'));
  });

  document.querySelectorAll('.emoji-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emoji = btn.dataset.emoji;
      spawnEmojiBurst(emoji);
      partyManager.sendEvent('reaction', emoji).catch(() => {});
    });
  });

  // Live Party Activities (uses existing kind:'chat'/'reaction' rules — zero rule changes!)
  const VIBE_POLLS = [
    '📊 Vibe Poll: 1) Chill Lo-Fi  2) Heavy Bass  3) Classic Throwback — reply 1, 2 or 3!',
    '📊 Next Vibe: 1) Bollywood Romance  2) Punjabi Hype  3) Global Pop — vote in chat!',
    '📊 Energy Check: 1) Slow & Dreamy  2) Turn it UP  3) Deep Focus — drop your number!',
  ];
  const TRIVIA_PROMPTS = [
    '💬 Icebreaker: What song instantly takes you back to your best road trip?',
    '💬 Icebreaker: First concert you went to (or dream concert to attend)?',
    '💬 Icebreaker: Pick ONE album you could play on repeat in space forever!',
    '💬 Icebreaker: Best late-night drive track right now — drop the name!',
  ];
  let pollIdx = 0;
  let triviaIdx = 0;

  $('act-vibe-poll')?.addEventListener('click', () => {
    const msg = VIBE_POLLS[pollIdx++ % VIBE_POLLS.length];
    partyManager.sendEvent('chat', msg).catch((err) => toast(err.message));
  });
  $('act-beat-drop')?.addEventListener('click', () => {
    runBeatDropCountdown();
    partyManager.sendEvent('chat', '🚀 BEAT DROP IN 3... 2... 1... DROP!').catch((err) => toast(err.message));
    partyManager.sendEvent('reaction', '🔥').catch(() => {});
  });
  $('act-roulette')?.addEventListener('click', async () => {
    const pool = [...(state.ytAudioResults || []), ...STUDIO_TRACKS, ...state.trendingTracks].filter(Boolean);
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    await enqueueTrack(pick);
    partyManager.sendEvent('chat', `🎲 Song Roulette picked "${pick.title}" by ${pick.artist}!`).catch(() => {});
  });
  $('act-trivia')?.addEventListener('click', () => {
    const msg = TRIVIA_PROMPTS[triviaIdx++ % TRIVIA_PROMPTS.length];
    partyManager.sendEvent('chat', msg).catch((err) => toast(err.message));
  });

  $('party-chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('party-chat-input');
    const txt = input.value.trim();
    if (!txt) return;
    input.value = '';
    try {
      await partyManager.sendEvent('chat', txt);
    } catch (err) {
      toast(err.message);
    }
  });

  $('queue-all-btn')?.addEventListener('click', () => queueManyTracks((state.lastFullList || state.lastVisibleTracks).slice(0, 60)));
  $('auto-radio-btn')?.addEventListener('click', () => {
    if (state.partyRoom) {
      state.partyAutoQueue = !state.partyAutoQueue;
      try { localStorage.setItem('opal_party_auto_q_v1', state.partyAutoQueue ? 'true' : 'false'); } catch { /* ignore */ }
      renderQueue();
      if (state.partyAutoQueue) {
        toast('Party Auto-Queue ON — songs like this join automatically!');
        populatePartyRelatedQueue(state.currentTrack, { force: false, maxAdd: 5 });
      } else {
        toast('Party Auto-Queue OFF — manual room queue.');
      }
      return;
    }
    state.autoRelatedQueue = !state.autoRelatedQueue;
    renderQueue();
    if (state.autoRelatedQueue) {
      toast('Auto-Radio ON — related + random music queued!');
      populateRelatedQueue(state.currentTrack);
    } else {
      toast('Auto-Radio OFF — queue stays manual.');
    }
  });
  $('queue-more-similar-btn')?.addEventListener('click', () => addMoreLikeCurrent());
  $('queue-random-mix-btn')?.addEventListener('click', () => fillRandomQueue());
  $('shuffle-queue-btn')?.addEventListener('click', shuffleQueue);
  $('shuffle-btn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    shuffleQueue();
    if (btn) {
      btn.classList.remove('is-spinning');
      void btn.offsetWidth;
      btn.classList.add('is-spinning');
      window.setTimeout(() => btn.classList.remove('is-spinning'), 460);
    }
  });
  $('view-all-albums-btn')?.addEventListener('click', () => {
    if (state.searchQuery.trim()) {
      state.searchTab = 'albums';
      state.currentPage = 1;
      renderYouTubeSearchPanel();
      renderArtistSpotlight();
      renderAlbumsShowcase();
      renderTrackGrid();
    } else {
      setView('albums');
    }
  });
  document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.mobNav;
      if (target === 'party') {
        document.querySelectorAll('.mobile-nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        setSideTab('party');
        const panel = $('side-panel-party');
        if (panel) {
          panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
          panel.classList.remove('party-focus-pulse');
          void panel.offsetWidth;
          panel.classList.add('party-focus-pulse');
          window.setTimeout(() => panel.classList.remove('party-focus-pulse'), 1400);
        }
        return;
      }
      setView(target);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  $('clear-queue-btn').addEventListener('click', () => {
    if (state.partyRoom) {
      toast('Remove tracks individually in a shared party queue.');
      return;
    }
    state.queueUserEdited = true;
    state.relatedLabel = '';
    state.localQueue = [];
    renderQueue();
  });

  // Create playlist in library (works signed-in AND locally for all songs)
  $('create-playlist-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('new-playlist-name').value.trim();
    if (!name) return;
    if (state.user) {
      await libraryManager.createPlaylist(name).catch(() => createLocalPlaylist(name));
    } else {
      createLocalPlaylist(name);
    }
    $('new-playlist-name').value = '';
    renderLibraryView();
    toast(`Created playlist "${name}"`);
  });
  $('create-video-pl-btn')?.addEventListener('click', () => {
    const input = $('new-playlist-name');
    const name = input?.value.trim() || `Video Mix ${new Date().toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}`;
    const seed = state.currentTrack?.source === 'youtube' ? [state.currentTrack] : [];
    createLocalPlaylist(name, seed, 'linear-gradient(135deg,#0ea5e9,#7c3aed)', 'video');
    if (input) input.value = '';
    renderLibraryView();
    toast(`Created Video Playlist "${name}"!`);
  });

  // Local file upload & drag-drop
  $('local-file-input').addEventListener('change', (e) => {
    handleLocalFiles(e.target.files);
    e.target.value = '';
  });
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth++;
    $('drop-overlay').classList.remove('hidden');
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('drop-overlay').classList.add('hidden');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop-overlay').classList.add('hidden');
    if (e.dataTransfer?.files?.length) handleLocalFiles(e.dataTransfer.files);
  });

  // Close modals
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => $(btn.dataset.closeModal).classList.add('hidden'));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.code === 'Space') {
      e.preventDefault();
      $('play-pause-btn').click();
    } else if (e.code === 'ArrowRight') {
      seekCurrent(getCurrentPosition() + 10);
    } else if (e.code === 'ArrowLeft') {
      seekCurrent(Math.max(0, getCurrentPosition() - 10));
    } else if (e.key.toLowerCase() === 'n') {
      playNext();
    } else if (e.key.toLowerCase() === 'p') {
      playPrev();
    } else if (e.key === '/') {
      e.preventDefault();
      if (state.cinemaMode) openCinemaDrawer('search');
      else $('yt-url-input')?.focus();
    } else if (e.key.toLowerCase() === 'c') {
      if (state.cinemaMode) exitCinemaMode();
      else enterCinemaMode();
    } else if (e.key.toLowerCase() === 'm') {
      if (state.cinemaMode && !e.shiftKey) toggleCinemaMinimal();
      else $('mute-btn').click();
    } else if (e.key.toLowerCase() === 'l') {
      $('loop-btn').click();
    } else if (e.key.toLowerCase() === 'f') {
      if (state.spaceOpen) closeSpaceFullscreen();
      else openSpaceFullscreen();
    } else if (e.key.toLowerCase() === 'v') {
      const cur = state.spaceOpen ? state.spaceVizMode : state.vizMode;
      const idx = VIZ_MODES.findIndex((v) => v.id === cur);
      const next = VIZ_MODES[(idx + 1) % VIZ_MODES.length];
      state.vizMode = next.id;
      state.spaceVizMode = next.id;
      document.querySelectorAll('.viz-pill').forEach((b) => b.classList.toggle('active', b.dataset.viz === next.id));
      if ($('space-viz-label')) $('space-viz-label').textContent = next.label;
      toast(`Visualizer: ${next.label}`);
    } else if (e.key.toLowerCase() === 'd') {
      if (state.discoOpen) closeDiscoFullscreen();
      else openDiscoFullscreen();
    } else if (e.key === 'Escape') {
      if (state.cinemaDrawerOpen) closeCinemaDrawer();
      else if (state.cinemaMode) exitCinemaMode();
      else if (!$('mode-chooser-overlay')?.classList.contains('hidden')) $('mode-chooser-overlay').classList.add('hidden');
      else if (state.discoOpen) closeDiscoFullscreen();
      else if (state.spaceOpen) closeSpaceFullscreen();
    }
  });
}

// =====================================================================
//  v31: MODE CHOOSER, APPLE TV VIDEO CINEMA & 3D UP NEXT POPUP CARD
// =====================================================================

function getNextPreviewCandidate() {
  const queue = state.partyRoom ? state.partyQueue : state.localQueue;
  if (queue && queue.length > 0) return hydrateTrack(queue[0]);
  const pool = [...(state.tracks || []), ...(state.trendingTracks || [])]
    .filter((t) => t && t.trackKey !== state.currentTrack?.trackKey);
  if (state.cinemaMode) {
    const ytPick = pool.find((t) => t.source === 'youtube');
    if (ytPick) return ytPick;
  }
  return pool[0] || null;
}

function hideUpNext3DCard() {
  state.upNextVisible = false;
  $('upnext-3d-card')?.classList.add('hidden');
}

function updateUpNext3DCard(pos, dur, isLive) {
  const card = $('upnext-3d-card');
  if (!card) return;
  const cur = state.currentTrack;
  const forced = Boolean(state.upNextPreviewForced);
  const remaining = (!isLive && dur > 25) ? Math.max(0, dur - pos) : 999;
  const shouldAutoShow = state.isPlaying && !isLive && dur > 25 && remaining <= 18 && remaining > 0.4;

  if (!forced && (!shouldAutoShow || state.upNextDismissedKey === cur?.trackKey)) {
    if (state.upNextVisible) hideUpNext3DCard();
    return;
  }
  const next = getNextPreviewCandidate();
  if (!next) {
    if (state.upNextVisible) hideUpNext3DCard();
    return;
  }
  if (!state.upNextVisible || card.dataset.nextKey !== next.trackKey) {
    card.dataset.nextKey = next.trackKey;
    const cov = safeCover(next);
    if ($('upnext-thumb')) $('upnext-thumb').src = cov;
    if ($('upnext-title')) $('upnext-title').textContent = next.title || 'Up Next';
    if ($('upnext-artist')) $('upnext-artist').textContent = next.artist || 'Artist';
    const rLabel = next.reason || (primaryArtistKey(next.artist) === primaryArtistKey(cur?.artist) ? 'Same Artist' : `${computeMatchPercent(next)}% Match`);
    if ($('upnext-reason-chip')) $('upnext-reason-chip').textContent = rLabel;
    card.classList.remove('hidden');
    state.upNextVisible = true;
  }
  const secsLeft = forced && remaining > 18 ? 15 : Math.max(1, Math.ceil(remaining));
  const frac = forced && remaining > 18 ? 1 : Math.max(0, Math.min(1, remaining / 18));
  if ($('upnext-sec-label')) $('upnext-sec-label').textContent = String(secsLeft);
  if ($('upnext-bar-fill')) $('upnext-bar-fill').style.width = `${Math.round(frac * 100)}%`;
  const ring = $('upnext-ring-prog');
  if (ring) ring.setAttribute('stroke-dashoffset', String((94.25 * (1 - frac)).toFixed(2)));
}

function bumpCinemaIdle() {
  const hud = $('cinema-hud');
  if (!hud || !state.cinemaMode) return;
  hud.classList.remove('is-idle');
  if (state.cinemaIdleTimer) window.clearTimeout(state.cinemaIdleTimer);
  if (state.cinemaDrawerOpen || state.cinemaMinimal) return;
  state.cinemaIdleTimer = window.setTimeout(() => {
    if (state.cinemaMode && state.isPlaying && !state.cinemaDrawerOpen) {
      hud.classList.add('is-idle');
    }
  }, 3600);
}

function syncCinemaUI() {
  const hud = $('cinema-hud');
  const nv = $('cinema-no-video');
  const aura = $('cinema-ambient-aura');
  const restoreWrap = $('cinema-restore-wrap');
  const modeBtn = $('cinema-mode-btn');
  if (modeBtn) modeBtn.classList.toggle('active', Boolean(state.cinemaMode));
  document.body.classList.toggle('cinema-mode', Boolean(state.cinemaMode));
  document.body.classList.toggle('cinema-minimal-active', Boolean(state.cinemaMode && state.cinemaMinimal));
  aura?.classList.toggle('hidden', !state.cinemaMode);
  if (!hud) return;

  hud.classList.toggle('hidden', !state.cinemaMode);
  hud.setAttribute('aria-hidden', state.cinemaMode ? 'false' : 'true');
  hud.classList.toggle('is-minimal', Boolean(state.cinemaMode && state.cinemaMinimal));
  restoreWrap?.classList.toggle('hidden', !(state.cinemaMode && state.cinemaMinimal));
  const cdock = $('cinema-dock');
  if (cdock) cdock.dataset.btnLayout = state.btnLayout || 'classic';
  if ($('cinema-layout-label')) $('cinema-layout-label').textContent = BTN_LAYOUT_LABELS[state.btnLayout || 'classic'] || 'Classic';

  if (!state.cinemaMode) {
    nv?.classList.add('hidden');
    $('cinema-drawer')?.classList.add('hidden');
    state.cinemaDrawerOpen = false;
    return;
  }

  const t = state.currentTrack;
  const isYt = t?.source === 'youtube';
  const ambientBgCinema = $('cinema-ambient-bg');
  const activeVisualUrl = getActiveVisualSource(t);
  if (ambientBgCinema && activeVisualUrl && ambientBgCinema.getAttribute('src') !== activeVisualUrl) {
    ambientBgCinema.dataset.fbApplied = '';
    ambientBgCinema.src = activeVisualUrl;
  }
  hud.classList.toggle('is-no-video', !isYt);
  nv?.classList.toggle('hidden', isYt);
  if ($('cinema-now-title')) $('cinema-now-title').textContent = t?.title || 'Opal Video Cinema';
  const curVidPl = state.localPlaylists.find((p) => p.kind === 'video');
  if ($('cinema-now-artist')) {
    $('cinema-now-artist').textContent = isYt
      ? `${t.artist || 'Artist'} · Full-Screen Cinema`
      : `${t?.artist || 'Audio'} · Tap below to watch video`;
  }
  if ($('cinema-play-icon')) $('cinema-play-icon').textContent = state.isPlaying ? 'pause' : 'play_arrow';
  if ($('cinema-mute-icon')) $('cinema-mute-icon').textContent = state.muted || state.volume === 0 ? 'volume_off' : 'volume_up';
  if ($('cinema-loop-btn')) $('cinema-loop-btn').classList.toggle('active', Boolean(state.isLooping));
  if ($('cinema-minimal-btn')) $('cinema-minimal-btn').classList.toggle('active', Boolean(state.cinemaMinimal));
  if (!isYt && nv) {
    if ($('cinema-nv-bg')) $('cinema-nv-bg').src = safeCover(t);
    const picksEl = $('cinema-nv-picks');
    if (picksEl && !picksEl.childElementCount) {
      const vids = getAllCachedYtTracks().concat(ALL_INITIAL_TRACKS.filter((x) => x.source === 'youtube')).slice(0, 6);
      picksEl.innerHTML = vids.map((v, i) => `
        <button type="button" class="cinema-nv-pick" data-nv-vid="${i}">
          <img src="${escapeHtml(safeCover(v))}" alt="" loading="lazy" />
          <strong>${escapeHtml(v.title)}</strong>
        </button>
      `).join('');
      picksEl.querySelectorAll('[data-nv-vid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const vid = vids[Number(btn.dataset.nvVid)];
          if (vid) playTrack(vid, { startAt: 0, autoPlay: true });
        });
      });
    }
  }
  if (state.cinemaDrawerOpen) renderCinemaDrawer();
  void curVidPl;
}

function enterCinemaMode({ autoFindVideo = false } = {}) {
  beginThemeSwitchSnap();
  if (state.spaceOpen) closeSpaceFullscreen();
  if (state.discoOpen) closeDiscoFullscreen();
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' });
  state.cinemaMode = true;
  state.cinemaMinimal = false;
  state.ytViewMode = 'video';
  document.documentElement.style.setProperty('--video-bg', '#05070c');
  document.documentElement.style.setProperty('--video-aura-a', '14%');
  document.documentElement.style.setProperty('--video-aura-b', '12%');
  document.documentElement.style.setProperty('--video-aura-c', '10%');
  document.documentElement.style.setProperty('--video-bg-img-opacity', '0.10');
  updateHeroUI();
  syncCinemaUI();
  if (state.currentTrack) {
    if (state.currentTrack.source === 'youtube' && typeof window._opalTickVideoColors === 'function') {
      window._opalTickVideoColors(getCurrentPosition(), getCurrentDuration(), performance.now());
    } else {
      extractArtworkPalette(getActiveVisualSource(state.currentTrack), state.currentTrack.seedHex);
    }
  }
  bumpCinemaIdle();
  if (autoFindVideo && state.currentTrack && state.currentTrack.source !== 'youtube') {
    const firstYt = getAllCachedYtTracks()[0] || ALL_INITIAL_TRACKS.find((x) => x.source === 'youtube');
    if (firstYt) playTrack(firstYt, { startAt: 0, autoPlay: false });
  }
}

function exitCinemaMode({ showButtons = true, resetSavedVideo = true } = {}) {
  beginThemeSwitchSnap();
  if (typeof window._opalStopLiveFrameSync === 'function') window._opalStopLiveFrameSync();
  state.cinemaMode = false;
  state.cinemaMinimal = false;
  state.cinemaDrawerOpen = false;
  state.upNextPreviewForced = false;
  if (showButtons) state.ytViewMode = 'audio';
  if (resetSavedVideo) {
    try {
      if (localStorage.getItem(EXP_MODE_KEY) === 'video') {
        localStorage.setItem(EXP_MODE_KEY, 'music');
      }
    } catch { /* ignore */ }
  }
  if (state.cinemaIdleTimer) window.clearTimeout(state.cinemaIdleTimer);
  syncCinemaUI();
  updateHeroUI();
  if (state.currentTrack) {
    extractArtworkPalette(getActiveVisualSource(state.currentTrack), state.currentTrack.seedHex);
  }
  renderArtworkBackdrop();
  if (showButtons) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function toggleCinemaMinimal() {
  state.cinemaMinimal = !state.cinemaMinimal;
  if (state.cinemaMinimal) state.cinemaDrawerOpen = false;
  $('cinema-drawer')?.classList.toggle('hidden', !state.cinemaDrawerOpen);
  syncCinemaUI();
  if (!state.cinemaMinimal) bumpCinemaIdle();
}

function openCinemaDrawer(tab = 'search') {
  state.cinemaDrawerOpen = true;
  state.cinemaMinimal = false;
  state.cinemaDrawerTab = tab;
  $('cinema-drawer')?.classList.remove('hidden');
  document.querySelectorAll('[data-cdtab]').forEach((b) => b.classList.toggle('active', b.dataset.cdtab === tab));
  syncCinemaUI();
  renderCinemaDrawer();
  if (tab === 'search') {
    window.setTimeout(() => $('cinema-search-input')?.focus(), 60);
  }
}

function closeCinemaDrawer() {
  state.cinemaDrawerOpen = false;
  $('cinema-drawer')?.classList.add('hidden');
  bumpCinemaIdle();
}

async function searchCinemaVideos(query) {
  const q = String(query || '').trim();
  if (!q) return;
  state.cinemaSearchQuery = q;
  state.cinemaSearchBusy = true;
  renderCinemaDrawer();
  try {
    let found = [];
    if (state.ytSearchConfigured || state.ytSessionKey) {
      const ytRes = await searchYouTubeCatalog(q, state.ytSessionKey, { audioBias: true, allowLong: false, maxResults: 20, queryArtist: q }).catch(() => null);
      if (Array.isArray(ytRes?.results) && ytRes.results.length) {
        const mapped = ytRes.results.map((item, i) => assignThemeSeed(buildYtTrackObj(item), i));
        const clean = mapped.filter((r) => !r.isLongMix && !r.isShort && !r.isLive && !r.isNonMusicVideo);
        found = clean.length >= 3 ? clean : mapped;
      }
    }
    if (!found.length) {
      const res = await fetch(`/api/music-search?q=${encodeURIComponent(q)}&limit=14`);
      if (res.ok) {
        const d = await res.json();
        const combined = [...(Array.isArray(d?.fullTracks) ? d.fullTracks : []), ...(Array.isArray(d?.previews) ? d.previews : [])];
        found = combined.map((t, i) => assignThemeSeed(t, i));
      }
    }
    state.cinemaSearchResults = found;
  } catch {
    state.cinemaSearchResults = [];
    toast('Could not search videos right now.');
  } finally {
    state.cinemaSearchBusy = false;
    renderCinemaDrawer();
  }
}

function renderCinemaDrawer() {
  const body = $('cinema-drawer-body');
  if (!body) return;
  const tab = state.cinemaDrawerTab;
  document.querySelectorAll('[data-cdtab]').forEach((b) => b.classList.toggle('active', b.dataset.cdtab === tab));

  if (tab === 'search') {
    const cached = state.cinemaSearchResults.length
      ? state.cinemaSearchResults
      : getAllCachedYtTracks().concat(ALL_INITIAL_TRACKS.filter((x) => x.source === 'youtube')).slice(0, 12);
    body.innerHTML = `
      <form id="cinema-search-form" class="cinema-search-form">
        <input id="cinema-search-input" type="text" placeholder="Search any music video or song…" value="${escapeHtml(state.cinemaSearchQuery)}" />
        <button type="submit" class="atv-btn" style="padding:8px 14px">Go</button>
      </form>
      <p style="margin:0;font-size:11px;color:rgba(255,255,255,0.65)">${state.cinemaSearchBusy ? 'Searching videos…' : (state.cinemaSearchQuery ? `${cached.length} results for "${escapeHtml(state.cinemaSearchQuery)}"` : 'Quick playable videos & cached hits')}</p>
      <div id="cinema-search-list" style="display:flex;flex-direction:column;gap:8px">
        ${cached.map((t, i) => `
          <div class="cinema-list-item" data-cs-idx="${i}">
            <img src="${escapeHtml(safeCover(t))}" alt="" loading="lazy" />
            <div class="cinema-list-meta">
              <p class="ct">${escapeHtml(t.title)}</p>
              <p class="cs">${escapeHtml(t.artist)}${t.source === 'youtube' ? ' · Video' : ' · Audio'}</p>
            </div>
            <button type="button" class="atv-btn icon-only" style="width:30px;height:30px" data-cs-q="${i}" title="Queue next" aria-label="Queue next">
              <span class="material-symbols-rounded" style="font-size:15px">playlist_add</span>
            </button>
            <button type="button" class="atv-btn icon-only" style="width:30px;height:30px" data-cs-pl="${i}" title="Add to Video Playlist" aria-label="Save to playlist">
              <span class="material-symbols-rounded" style="font-size:15px">add</span>
            </button>
          </div>
        `).join('')}
      </div>
    `;
    $('cinema-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      searchCinemaVideos($('cinema-search-input')?.value || '');
    });
    body.querySelectorAll('[data-cs-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        const item = cached[Number(row.dataset.csIdx)];
        if (!item) return;
        if (e.target.closest('[data-cs-q]')) {
          e.stopPropagation();
          enqueueTrack(item);
          return;
        }
        if (e.target.closest('[data-cs-pl]')) {
          e.stopPropagation();
          openPlaylistModal(item, { defaultKind: 'video' });
          return;
        }
        if (item.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
          playFullSongForPreview(item);
        } else {
          playTrack(item, { startAt: 0, autoPlay: true });
        }
      });
    });
    return;
  }

  if (tab === 'videos') {
    const cats = [
      { id: 'all', label: 'All' },
      { id: 'trending', label: 'Trending' },
      { id: 'hindi', label: 'Hindi' },
      { id: 'punjabi', label: 'Punjabi' },
      { id: 'hiphop', label: 'Hip-Hop' },
      { id: 'pop', label: 'Pop' },
      { id: 'electronic', label: 'EDM' },
      { id: 'chill', label: 'Chill' },
    ];
    const activeCat = state._cinemaVidCat || 'all';
    const list = Array.isArray(state._cinemaVidCatalog) ? state._cinemaVidCatalog : [];
    body.innerHTML = `
      <div class="cinema-vid-cats" role="tablist">
        ${cats.map((c) => `<button type="button" class="genre-pill${c.id === activeCat ? ' active' : ''}" data-cvcat="${c.id}">${c.label}</button>`).join('')}
      </div>
      <p style="margin:0;font-size:11px;color:rgba(255,255,255,0.68)">${state._cinemaVidCatBusy ? 'Loading official music videos…' : `${list.length} playable official videos`}</p>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${list.map((v, i) => `
          <div class="cinema-list-item cinema-sug-item" data-cvcat-idx="${i}">
            <img src="${escapeHtml(safeCover(v))}" alt="" loading="lazy" style="width:74px;height:42px;border-radius:8px;object-fit:cover" />
            <div class="cinema-list-meta">
              <p class="ct">${escapeHtml(v.title)}</p>
              <p class="cs">${escapeHtml(v.artist)}${v.duration ? ` · ${formatTime(v.duration)}` : ''}</p>
            </div>
            <button type="button" class="atv-btn icon-only" style="width:28px;height:28px" data-cvcat-q="${i}" title="Queue next" aria-label="Queue video">
              <span class="material-symbols-rounded" style="font-size:14px">playlist_add</span>
            </button>
          </div>
        `).join('')}
      </div>
    `;
    body.querySelectorAll('[data-cvcat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof window._opalLoadCinemaVideoCatalog === 'function') {
          window._opalLoadCinemaVideoCatalog(btn.dataset.cvcat);
        }
      });
    });
    body.querySelectorAll('[data-cvcat-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        const vid = list[Number(row.dataset.cvcatIdx)];
        if (!vid) return;
        if (e.target.closest('[data-cvcat-q]')) {
          e.stopPropagation();
          enqueueTrack(vid);
          return;
        }
        playTrack(vid, { startAt: 0, autoPlay: true, keepQueue: true });
      });
    });
    if (!list.length && !state._cinemaVidCatBusy && typeof window._opalLoadCinemaVideoCatalog === 'function') {
      window._opalLoadCinemaVideoCatalog(activeCat);
    }
    return;
  }

  if (tab === 'upnext') {
    const queue = (state.partyRoom ? state.partyQueue : state.localQueue).slice(0, 30);
    const vidSugs = Array.isArray(state.cinemaSuggestedVideos) ? state.cinemaSuggestedVideos.slice(0, 8) : [];
    body.innerHTML = `
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" id="cinema-add-similar-btn" class="atv-btn" style="padding:6px 12px;font-size:11.5px">+5 Similar</button>
        <button type="button" id="cinema-save-q-vidpl-btn" class="atv-btn" style="padding:6px 12px;font-size:11.5px">Save Queue as Video Playlist</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${queue.length ? queue.map((raw, i) => {
          const t = hydrateTrack(raw);
          return `
            <div class="cinema-list-item" data-cu-idx="${i}">
              <img src="${escapeHtml(safeCover(t))}" alt="" loading="lazy" />
              <div class="cinema-list-meta">
                <p class="ct">${escapeHtml(t.title)}</p>
                <p class="cs">${escapeHtml(t.artist)}${raw.reason ? ` · ${escapeHtml(raw.reason)}` : ''}</p>
              </div>
              <button type="button" class="atv-btn icon-only" style="width:28px;height:28px" data-cu-rm="${i}" aria-label="Remove">
                <span class="material-symbols-rounded" style="font-size:14px">close</span>
              </button>
            </div>
          `;
        }).join('') : '<p style="font-size:12.5px;color:rgba(255,255,255,.7);text-align:center;padding:12px">Queue is empty — tap a suggested official video below!</p>'}
      </div>
      ${vidSugs.length ? `
        <div class="cinema-sug-head">Suggested Official Music Videos</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${vidSugs.map((v, i) => `
            <div class="cinema-list-item cinema-sug-item" data-cvsug-idx="${i}">
              <img src="${escapeHtml(safeCover(v))}" alt="" loading="lazy" style="width:68px;height:40px;border-radius:8px;object-fit:cover" />
              <div class="cinema-list-meta">
                <p class="ct">${escapeHtml(v.title)}</p>
                <p class="cs">${escapeHtml(v.artist)} · <span class="cinema-sug-reason">${escapeHtml(v.reason || 'Official Video')}</span></p>
              </div>
              <button type="button" class="atv-btn icon-only" style="width:28px;height:28px" data-cvsug-q="${i}" title="Queue next" aria-label="Queue video">
                <span class="material-symbols-rounded" style="font-size:14px">playlist_add</span>
              </button>
            </div>
          `).join('')}
        </div>
      ` : ''}
    `;
    $('cinema-add-similar-btn')?.addEventListener('click', () => addMoreLikeCurrent());
    $('cinema-save-q-vidpl-btn')?.addEventListener('click', () => {
      const items = [state.currentTrack, ...state.localQueue].filter(Boolean).slice(0, 30);
      if (!items.length) return;
      const nm = `Video Queue ${new Date().toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}`;
      createLocalPlaylist(nm, items, 'linear-gradient(135deg,#0ea5e9,#7c3aed)', 'video');
      toast(`Saved "${nm}" as Video Playlist!`);
    });
    body.querySelectorAll('[data-cvsug-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        const vid = vidSugs[Number(row.dataset.cvsugIdx)];
        if (!vid) return;
        if (e.target.closest('[data-cvsug-q]')) {
          e.stopPropagation();
          enqueueTrack(vid);
          return;
        }
        playTrack(vid, { startAt: 0, autoPlay: true, keepQueue: true });
      });
    });
    body.querySelectorAll('[data-cu-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        const idx = Number(row.dataset.cuIdx);
        if (e.target.closest('[data-cu-rm]')) {
          e.stopPropagation();
          if (!state.partyRoom) {
            state.localQueue.splice(idx, 1);
            renderQueue();
            renderCinemaDrawer();
          }
          return;
        }
        const raw = (state.partyRoom ? state.partyQueue : state.localQueue)[idx];
        if (raw) {
          if (!state.partyRoom) state.localQueue.splice(idx, 1);
          playTrack(hydrateTrack(raw), { startAt: 0, autoPlay: true, keepQueue: true });
          renderQueue();
          renderCinemaDrawer();
        }
      });
    });
    return;
  }

  // tab === 'playlists'
  const vidPlaylists = (state.localPlaylists || []).filter((p) => p.kind === 'video' || (p.tracks || []).some((t) => t.source === 'youtube'));
  body.innerHTML = `
    <form id="cinema-new-vidpl-form" class="cinema-search-form cinema-pl-form">
      <input id="cinema-new-vidpl-name" type="text" placeholder="New Video Playlist name…" maxlength="60" />
      <button type="submit" class="atv-btn" style="padding:8px 14px">Create</button>
    </form>
    ${state.currentTrack ? `<button type="button" id="cinema-add-cur-vidpl-btn" class="atv-btn" style="justify-content:center;font-size:12px"><span class="material-symbols-rounded" style="font-size:16px">playlist_add</span> Save "${escapeHtml(state.currentTrack.title.slice(0, 26))}" to Video Playlist</button>` : ''}
    <div style="display:flex;flex-direction:column;gap:8px">
      ${vidPlaylists.length ? vidPlaylists.map((pl) => {
        const tracks = pl.tracks || [];
        const c1 = tracks[0] ? safeCover(tracks[0]) : '/assets/ocean-glass.jpg';
        return `
          <div class="cinema-list-item" data-cpl-play="${escapeHtml(pl.id)}">
            <img src="${escapeHtml(c1)}" alt="" loading="lazy" />
            <div class="cinema-list-meta">
              <p class="ct">${escapeHtml(pl.name)} <span class="upl-video-badge">VIDEO</span></p>
              <p class="cs">${tracks.length} video${tracks.length === 1 ? '' : 's'}</p>
            </div>
            <button type="button" class="atv-btn icon-only" style="width:30px;height:30px" data-cpl-addcur="${escapeHtml(pl.id)}" title="Add current video" aria-label="Add current video">
              <span class="material-symbols-rounded" style="font-size:15px">add</span>
            </button>
            <button type="button" class="atv-btn icon-only" style="width:30px;height:30px" data-cpl-del="${escapeHtml(pl.id)}" title="Delete" aria-label="Delete">
              <span class="material-symbols-rounded" style="font-size:15px">delete</span>
            </button>
          </div>
        `;
      }).join('') : '<p style="font-size:12.5px;color:rgba(255,255,255,.7);text-align:center;padding:18px">No Video Playlists yet — create one above!</p>'}
    </div>
  `;
  $('cinema-new-vidpl-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nm = $('cinema-new-vidpl-name')?.value.trim();
    if (!nm) return;
    const seed = state.currentTrack?.source === 'youtube' ? [state.currentTrack] : [];
    createLocalPlaylist(nm, seed, 'linear-gradient(135deg,#0ea5e9,#7c3aed)', 'video');
    toast(`Created Video Playlist "${nm}"!`);
    renderCinemaDrawer();
  });
  $('cinema-add-cur-vidpl-btn')?.addEventListener('click', () => {
    if (state.currentTrack) openPlaylistModal(state.currentTrack, { defaultKind: 'video' });
  });
  body.querySelectorAll('[data-cpl-play]').forEach((row) => {
    row.addEventListener('click', (e) => {
      const pid = row.dataset.cplPlay;
      if (e.target.closest('[data-cpl-addcur]')) {
        e.stopPropagation();
        if (state.currentTrack) {
          addTrackToLocalPlaylist(pid, state.currentTrack);
          toast('Added current video to playlist!');
          renderCinemaDrawer();
        }
        return;
      }
      if (e.target.closest('[data-cpl-del]')) {
        e.stopPropagation();
        deleteLocalPlaylist(pid);
        renderCinemaDrawer();
        return;
      }
      const pl = state.localPlaylists.find((p) => p.id === pid);
      if (pl?.tracks?.length) {
        state.queueUserEdited = true;
        state.relatedLabel = pl.name.slice(0, 22);
        state.localQueue = pl.tracks.slice(1).map(hydrateTrack);
        renderQueue();
        playTrack(hydrateTrack(pl.tracks[0]), { startAt: 0, autoPlay: true, keepQueue: true });
        closeCinemaDrawer();
        toast(`Playing Video Playlist: ${pl.name}`);
      } else {
        toast('This Video Playlist is empty — tap + to add videos.');
      }
    });
  });
}

function bindV31Features() {
  // Resume Last Song banner actions
  $('resume-play-btn')?.addEventListener('click', () => {
    const rc = state.resumeCandidate;
    if (!rc?.track) return;
    const t = hydrateTrack(rc.track);
    const pos = Math.max(0, Number(rc.positionSec) || 0);
    dismissResumeBanner();
    playTrack(t, { startAt: pos, autoPlay: true, keepQueue: true });
    toast(`Resumed "${t.title}" from ${formatTime(pos)}`);
  });
  $('resume-restart-btn')?.addEventListener('click', () => {
    const rc = state.resumeCandidate;
    if (!rc?.track) return;
    const t = hydrateTrack(rc.track);
    dismissResumeBanner();
    playTrack(t, { startAt: 0, autoPlay: true, keepQueue: true });
  });
  $('resume-dismiss-btn')?.addEventListener('click', dismissResumeBanner);

  // Artist bubble chip explores the artist's albums & songs
  $('bubble-artist-chip')?.addEventListener('click', () => {
    const a = String(state.currentTrack?.artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim();
    if (!a) return;
    $('yt-url-input').value = a;
    runMusicSearch(a, { focusTop: true });
    toast(`Exploring ${a}'s albums & songs…`);
  });

  // Topbar Video TV Cinema toggle
  $('cinema-mode-btn')?.addEventListener('click', () => {
    if (state.cinemaMode) exitCinemaMode();
    else enterCinemaMode();
  });
  $('open-cinema-shelf-btn')?.addEventListener('click', () => enterCinemaMode({ autoFindVideo: true }));

  // Mode Chooser overlay
  const closeChooser = (mode) => {
    const remember = $('mode-remember-cb')?.checked;
    try {
      if (remember && (mode === 'music' || mode === 'video')) {
        localStorage.setItem(EXP_MODE_KEY, mode);
      }
    } catch { /* ignore */ }
    $('mode-chooser-overlay')?.classList.add('hidden');
    if (mode === 'video') enterCinemaMode({ autoFindVideo: true });
  };
  $('choose-music-mode-btn')?.addEventListener('click', () => closeChooser('music'));
  $('choose-video-mode-btn')?.addEventListener('click', () => closeChooser('video'));
  $('mode-chooser-skip-btn')?.addEventListener('click', () => closeChooser('skip'));
  $('footer-switch-mode-btn')?.addEventListener('click', () => {
    if (state.cinemaMode) exitCinemaMode();
    $('mode-chooser-overlay')?.classList.remove('hidden');
  });
  attachInteractiveCardFX($('choose-music-mode-btn'), 8);
  attachInteractiveCardFX($('choose-video-mode-btn'), 8);

  // Apple TV Video Cinema HUD & Drawer controls
  $('cinema-hud')?.addEventListener('pointermove', bumpCinemaIdle);
  $('cinema-hud')?.addEventListener('pointerdown', bumpCinemaIdle);
  $('cinema-exit-btn')?.addEventListener('click', () => exitCinemaMode());
  $('cinema-minimal-exit-btn')?.addEventListener('click', () => exitCinemaMode());
  $('cinema-layout-btn')?.addEventListener('click', () => {
    const idx = BTN_LAYOUTS.indexOf(state.btnLayout || 'classic');
    const next = BTN_LAYOUTS[(idx + 1) % BTN_LAYOUTS.length];
    applyBtnLayout(next);
    toast(`Button layout: ${BTN_LAYOUT_LABELS[next] || next}`);
    bumpCinemaIdle();
  });
  $('cinema-minimal-btn')?.addEventListener('click', toggleCinemaMinimal);
  $('cinema-restore-btn')?.addEventListener('click', () => {
    state.cinemaMinimal = false;
    syncCinemaUI();
    bumpCinemaIdle();
  });
  $('cinema-search-tab-btn')?.addEventListener('click', () => openCinemaDrawer('search'));
  $('cinema-upnext-tab-btn')?.addEventListener('click', () => openCinemaDrawer('upnext'));
  $('cinema-pl-tab-btn')?.addEventListener('click', () => openCinemaDrawer('playlists'));
  $('cinema-nv-search-btn')?.addEventListener('click', () => openCinemaDrawer('search'));
  $('cinema-find-official-btn')?.addEventListener('click', () => {
    if (state.currentTrack && state.currentTrack.source !== 'youtube') {
      playFullSongForPreview(state.currentTrack, { keepQueue: true });
    }
  });
  $('cinema-drawer-close')?.addEventListener('click', closeCinemaDrawer);
  document.querySelectorAll('[data-cdtab]').forEach((btn) => {
    btn.addEventListener('click', () => openCinemaDrawer(btn.dataset.cdtab));
  });
  const spinShuffleBtn = (btn) => {
    if (!btn) return;
    btn.classList.remove('is-spinning');
    void btn.offsetWidth;
    btn.classList.add('is-spinning');
    window.setTimeout(() => btn.classList.remove('is-spinning'), 460);
    shuffleQueue();
  };
  $('cinema-shuffle-btn')?.addEventListener('click', (e) => spinShuffleBtn(e.currentTarget));
  $('cinema-prev-btn')?.addEventListener('click', playPrev);
  $('cinema-next-btn')?.addEventListener('click', playNext);
  $('cinema-play-btn')?.addEventListener('click', () => $('play-pause-btn')?.click());
  $('cinema-loop-btn')?.addEventListener('click', () => $('loop-btn')?.click());
  $('cinema-mute-btn')?.addEventListener('click', () => $('mute-btn')?.click());
  $('cinema-save-pl-btn')?.addEventListener('click', () => openPlaylistModal(state.currentTrack, { defaultKind: 'video' }));
  $('yt-inline-back-btn')?.addEventListener('click', () => {
    state.ytViewMode = 'audio';
    updateHeroUI();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast('Back to Player & Buttons');
  });
  $('yt-inline-shuffle-btn')?.addEventListener('click', (e) => spinShuffleBtn(e.currentTarget));
  $('yt-inline-prev-btn')?.addEventListener('click', playPrev);
  $('yt-inline-play-btn')?.addEventListener('click', () => $('play-pause-btn')?.click());
  $('yt-inline-next-btn')?.addEventListener('click', playNext);
  $('yt-inline-loop-btn')?.addEventListener('click', () => $('loop-btn')?.click());
  $('yt-inline-cinema-btn')?.addEventListener('click', () => enterCinemaMode());
  $('cinema-browser-fs-btn')?.addEventListener('click', () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
  $('cinema-scrubber')?.addEventListener('click', (e) => {
    if (state.currentTrack?.isLive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    seekCurrent(frac * getCurrentDuration());
  });
  $('cinema-preview-next-btn')?.addEventListener('click', () => {
    state.upNextPreviewForced = true;
    state.upNextDismissedKey = '';
    updateUpNext3DCard(getCurrentPosition(), getCurrentDuration(), Boolean(state.currentTrack?.isLive));
    bumpCinemaIdle();
  });

  // 3D Liquid-Glass "Up Next Video" popup card actions
  attachInteractiveCardFX($('upnext-3d-card'), 10);
  $('upnext-play-btn')?.addEventListener('click', () => {
    state.upNextPreviewForced = false;
    hideUpNext3DCard();
    playNext();
  });
  $('upnext-save-btn')?.addEventListener('click', () => {
    const next = getNextPreviewCandidate();
    if (next) openPlaylistModal(next, { defaultKind: 'video' });
  });
  $('upnext-dismiss-btn')?.addEventListener('click', () => {
    state.upNextPreviewForced = false;
    if (state.currentTrack?.trackKey) state.upNextDismissedKey = state.currentTrack.trackKey;
    hideUpNext3DCard();
  });

  // Sync Next toggle (smooth crossfade-out & blend into next song)
  const toggleSyncNext = () => {
    state.syncNext = !state.syncNext;
    try { localStorage.setItem('opal_sync_next_v1', state.syncNext ? 'on' : 'off'); } catch { /* ignore */ }
    if (!state.syncNext) {
      state._syncNextTriggeredKey = '';
      restoreUserVolume();
    }
    updateTransportUI();
    toast(state.syncNext ? 'Sync Next ON — smoothly blends into the next song' : 'Sync Next OFF');
  };
  $('sync-next-btn')?.addEventListener('click', toggleSyncNext);
  $('queue-sync-next-btn')?.addEventListener('click', toggleSyncNext);

  // 15-Minute Random Song Discovery Popup Card (Play or Dismiss)
  const hideRandomSongPopup = () => {
    if (state.randomPopupAutoHide) {
      window.clearTimeout(state.randomPopupAutoHide);
      state.randomPopupAutoHide = null;
    }
    $('random-song-popup')?.classList.add('hidden');
  };
  const showRandomSongPopup = () => {
    if (state.cinemaMode && state.cinemaMinimal) return;
    const dislikes = loadDislikes();
    const exclude = new Set([state.currentTrack?.trackKey, ...dislikes].filter(Boolean));
    const pool = getRandomDiscoveryPool(exclude).filter(
      (t) => t && !t.isShort && !t.isLongMix && !t.isNonMusicVideo && (t.isLive || !Number(t.duration) || Number(t.duration) <= 600)
    );
    const pick = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
    if (!pick) return;
    state.randomPopupTrack = pick;
    const card = $('random-song-popup');
    if (!card) return;
    if ($('rsp-thumb')) $('rsp-thumb').src = safeCover(pick);
    if ($('rsp-title')) $('rsp-title').textContent = pick.title || 'Random Song';
    if ($('rsp-artist')) $('rsp-artist').textContent = pick.artist || 'Opal Discovery';
    card.classList.remove('hidden');
    if (state.randomPopupAutoHide) window.clearTimeout(state.randomPopupAutoHide);
    state.randomPopupAutoHide = window.setTimeout(hideRandomSongPopup, 30000);
  };
  const scheduleRandomSongPopup = () => {
    if (state.randomPopupTimer) window.clearInterval(state.randomPopupTimer);
    state.randomPopupTimer = window.setInterval(showRandomSongPopup, 15 * 60 * 1000);
  };
  attachInteractiveCardFX($('random-song-popup'), 7);
  $('rsp-play-btn')?.addEventListener('click', () => {
    const t = state.randomPopupTrack;
    hideRandomSongPopup();
    if (!t) return;
    const hydrated = hydrateTrack(t);
    if (hydrated.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
      playFullSongForPreview(hydrated, { keepQueue: true });
    } else {
      playTrack(hydrated, { startAt: 0, autoPlay: true, keepQueue: true });
    }
    toast(`Playing random pick: "${hydrated.title}"`);
  });
  $('rsp-queue-btn')?.addEventListener('click', () => {
    const t = state.randomPopupTrack;
    hideRandomSongPopup();
    if (t) enqueueTrack(t);
  });
  $('rsp-dismiss-btn')?.addEventListener('click', () => {
    hideRandomSongPopup();
    toast('Dismissed — next random song in 15 min');
  });
  $('rsp-close-btn')?.addEventListener('click', hideRandomSongPopup);
  scheduleRandomSongPopup();

  // Save resume state on tab close / hide
  window.addEventListener('pagehide', () => saveResumeState(true));
  window.addEventListener('beforeunload', () => saveResumeState(true));
}

// ---- Auth Subscription ----
subscribeAuth((user) => {
  state.user = user;
  if (user) {
    $('auth-btn-label').textContent = (user.displayName || 'Account').split(' ')[0];
    if (user.photoURL) {
      $('auth-btn-icon').outerHTML = `<img id="auth-btn-icon" class="auth-avatar" src="${escapeHtml(safeHref(user.photoURL))}" alt="" />`;
    }
    $('auth-fallback-banner').classList.add('hidden');
    partyManager.subscribeMyRooms(user);
    libraryManager.subscribe(user);
  } else {
    $('auth-btn-label').textContent = 'Sign in';
    const existing = $('auth-btn-icon');
    if (existing && existing.tagName === 'IMG') {
      existing.outerHTML = `<span class="material-symbols-rounded" id="auth-btn-icon">account_circle</span>`;
    }
    partyManager.clearUserListeners();
    libraryManager.subscribe(null);
  }
  if (state.activeView === 'library') renderLibraryView();
});

// ---- Global Broken-Image Fallback (prevents any 404 thumbnail icons) ----
window.addEventListener('error', (e) => {
  const el = e.target;
  if (el && el.tagName === 'IMG' && !el.dataset.fbApplied) {
    el.dataset.fbApplied = '1';
    el.src = '/assets/ocean-glass.jpg';
  }
}, true);

// ---- Boot ----
watchMaterialIcons();
bindEvents();
bindV31Features();
{
  // Restore last played song seamlessly (without forcing autoplay)
  const savedResume = loadResumeState();
  if (savedResume?.track) {
    state.currentTrack = hydrateTrack(savedResume.track);
    state.resumeCandidate = savedResume;
    if (savedResume.ytViewMode === 'audio' || savedResume.ytViewMode === 'video') {
      state.ytViewMode = savedResume.ytViewMode;
    }
    renderResumeBanner();
  }
}
updateQuotaBanner();
updateHeroUI();
updateTransportUI();
renderGenreStrip();
renderGenrePlaylists();
renderYouTubeSearchPanel();
renderAlbumsShowcase();
renderVideoCardsShowcase();
renderArtworkBackdrop();
renderTrackGrid();
renderQueue();
loadTrackLyrics(state.currentTrack);
loadArtistAlbumsBackdrop(state.currentTrack);
loadForYouPicks();
loadEditorialPlaylists();
loadTop100(state.chartCountry);
startBubbleAutoCycle();
loadPersistedLocalFiles();
{
  const bootP = new URLSearchParams(window.location.search);
  const hasPartyInvite = normalizePartyCode(bootP.get('party')).length === 6;
  const savedMode = (() => { try { return localStorage.getItem(EXP_MODE_KEY) || ''; } catch { return ''; } })();
  if (!hasPartyInvite && !savedMode) {
    $('mode-chooser-overlay')?.classList.remove('hidden');
  } else if (savedMode === 'video' && !hasPartyInvite) {
    enterCinemaMode({ autoFindVideo: true });
  }
}

// Automatically lock background scroll & tuck mobile bottom bars while any modal is open
{
  const syncModalOpenState = () => {
    const anyOpen = Array.from(document.querySelectorAll('.modal-backdrop')).some((el) => !el.classList.contains('hidden'));
    document.body.classList.toggle('modal-open', anyOpen);
  };
  const modalObserver = new MutationObserver(syncModalOpenState);
  document.querySelectorAll('.modal-backdrop').forEach((el) => {
    modalObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
  });
  syncModalOpenState();
}

// Register Service Worker for standalone desktop/mobile app installability
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// Check whether server has a YouTube Data API key configured + load free Trending songs, albums & full tracks
fetch('/api/health').then((r) => r.json()).then((d) => {
  if (d?.ytSearchConfigured) state.ytSearchConfigured = true;
}).catch(() => {});

fetch('/api/trending').then((r) => r.json()).then((d) => {
  if (Array.isArray(d?.albums) && d.albums.length > 0) {
    state.trendingAlbums = d.albums;
  }
  if (Array.isArray(d?.tracks) && d.tracks.length > 0) {
    state.trendingTracks = d.tracks.map((t, i) => assignThemeSeed(t, i));
    // Auto-fill Up Next Queue with a fresh 50-song blend of trending & random catalog songs!
    if (!state.queueUserEdited) {
      const seenQ = new Set([state.currentTrack?.trackKey]);
      const pool = [];
      [...state.top100Tracks, ...state.trendingTracks, ...ALL_INITIAL_TRACKS].forEach((t) => {
        if (t && t.trackKey && !seenQ.has(t.trackKey)) {
          seenQ.add(t.trackKey);
          pool.push(t);
        }
      });
      state.localQueue = antiClumpShuffle(pool).slice(0, 50);
      renderQueue();
    }
  }
  renderAlbumsShowcase();
  renderArtworkBackdrop();
  if (state.activeView === 'trending' || state.activeView === 'albums' || (state.activeView === 'listen' && !state.searchQuery)) {
    renderTrackGrid();
  }
  updateHeroUI();
}).catch(() => {});

// Auto-fill party invite link (?party=XXXXXX) or open desktop shortcut view (?view=...)
const bootParams = new URLSearchParams(window.location.search);
const viewParam = bootParams.get('view');
if (['myfiles', 'trending', 'youtube', 'albums', 'studio', 'library'].includes(viewParam)) {
  setView(viewParam);
}
const inviteCode = normalizePartyCode(bootParams.get('party'));
if (inviteCode.length === 6) {
  $('party-code-input').value = inviteCode;
  setSideTab('party');
  toast(`Party invite ${inviteCode} ready — tap Join to listen together!`);
}

// =====================================================================
// v39: Controls Popover, Source Chooser, Spotify Embed + PKCE,
//      Browser Theme Switcher, Spicetify Install Tabs,
//      Live Multi-Frame Video Color Morph & 3D Cinema Video Suggestions
// =====================================================================
(function initOpalV39() {
  const SOURCE_KEY = 'opal_music_source';
  const BTHEME_KEY = 'opal_browser_theme';
  const BTHEME_CUSTOM_KEY = 'opal_browser_theme_custom';
  const SP_CLIENT_KEY = 'opal_spotify_client_id';
  const SP_TOKEN_KEY = 'opal_spotify_token';
  const SP_VERIFIER_KEY = 'opal_spotify_pkce_verifier';
  const SP_LAST_URL_KEY = 'opal_spotify_last_url';

  const BROWSER_THEMES = {
    auto:     { label: 'Follow Art / Video', mode: null,    bar: null,      c1: null,      c2: null,      c3: null,      bg: null },
    obsidian: { label: 'Obsidian Midnight',  mode: 'dark',  bar: '#090c12', c1: '#eaa24b', c2: '#6f9e8f', c3: '#c8d6b9', bg: '#090c12' },
    emerald:  { label: 'Emerald Glass',      mode: 'dark',  bar: '#061f1a', c1: '#34d399', c2: '#0ea5e9', c3: '#a7f3d0', bg: '#051714' },
    amber:    { label: 'Amber Gold',         mode: 'dark',  bar: '#1f1407', c1: '#f59e0b', c2: '#fb923c', c3: '#fde68a', bg: '#160f06' },
    crimson:  { label: 'Crimson Velvet',     mode: 'dark',  bar: '#1f0812', c1: '#fb7185', c2: '#c084fc', c3: '#fecdd3', bg: '#16060d' },
    indigo:   { label: 'Royal Indigo',       mode: 'dark',  bar: '#0b1026', c1: '#818cf8', c2: '#38bdf8', c3: '#c7d2fe', bg: '#080c1e' },
    daylight: { label: 'Pure Daylight',      mode: 'light', bar: '#f6f4ef', c1: '#b45309', c2: '#0f766e', c3: '#4f46e5', bg: '#f6f4ef' },
    system:   { label: 'System Theme',       mode: 'sys',   bar: null,      c1: '#eaa24b', c2: '#56d6e5', c3: '#a78bfa', bg: null },
  };

  function copyTextSafe(text) {
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }

  // ---- 1. Clean Glass Controls Popover ----
  const ctrlBtn = $('controls-menu-btn');
  const ctrlPop = $('controls-popover');
  function setControlsOpen(open) {
    if (!ctrlPop) return;
    ctrlPop.classList.toggle('hidden', !open);
    ctrlBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    ctrlBtn?.classList.toggle('active', open);
  }
  ctrlBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setControlsOpen(ctrlPop?.classList.contains('hidden'));
  });
  $('controls-popover-close')?.addEventListener('click', () => setControlsOpen(false));
  document.addEventListener('click', (e) => {
    if (!ctrlPop || ctrlPop.classList.contains('hidden')) return;
    if (!ctrlPop.contains(e.target) && !ctrlBtn?.contains(e.target) && !$('source-quick-btn')?.contains(e.target)) {
      setControlsOpen(false);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ctrlPop && !ctrlPop.classList.contains('hidden')) setControlsOpen(false);
  });

  // ---- 2. Browser Theme Switcher (actually updates <meta name="theme-color">, color-scheme, canvas & UI!) ----
  state.browserTheme = 'auto';
  try {
    const savedBt = localStorage.getItem(BTHEME_KEY);
    if (savedBt && (BROWSER_THEMES[savedBt] || savedBt === 'custom')) state.browserTheme = savedBt;
  } catch { /* ignore */ }

  function applyBrowserTheme(key, { persist = true, customHex = null } = {}) {
    const safeKey = (BROWSER_THEMES[key] || key === 'custom') ? key : 'auto';
    beginThemeSwitchSnap();
    state.browserTheme = safeKey;
    if (persist) {
      try { localStorage.setItem(BTHEME_KEY, safeKey); } catch { /* ignore */ }
    }
    if (customHex && /^#[0-9a-f]{6}$/i.test(customHex)) {
      try { localStorage.setItem(BTHEME_CUSTOM_KEY, customHex); } catch { /* ignore */ }
    }
    const storedCustom = (() => {
      try { return localStorage.getItem(BTHEME_CUSTOM_KEY) || '#eaa24b'; } catch { return '#eaa24b'; }
    })();
    if ($('browser-theme-picker')) $('browser-theme-picker').value = storedCustom;

    document.documentElement.dataset.browserTheme = safeKey;
    document.querySelectorAll('.btheme-chip[data-btheme]').forEach((b) => {
      b.classList.toggle('active', b.dataset.btheme === safeKey);
    });
    const customLabel = document.querySelector('.btheme-custom');
    if (customLabel) customLabel.classList.toggle('active', safeKey === 'custom');

    const rootStyle = document.documentElement.style;
    const metaTheme = $('meta-theme-color');
    const activeLbl = $('browser-theme-active-label');

    if (safeKey === 'auto') {
      state.manualThemeLock = false;
      rootStyle.removeProperty('--opal-custom-bg');
      if (activeLbl) activeLbl.textContent = 'Follow Art / Video';
      invalidateThemePaintCache();
      if (state.currentTrack) extractArtworkPalette(getActiveVisualSource(state.currentTrack), state.currentTrack.seedHex);
      return;
    }

    if (safeKey === 'system') {
      const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches !== false;
      applyMaterialTheme(state.seedHex, prefersDark, false);
      rootStyle.colorScheme = prefersDark ? 'dark' : 'light';
      rootStyle.removeProperty('--opal-custom-bg');
      state.manualThemeLock = false;
      invalidateThemePaintCache();
      if (metaTheme) metaTheme.setAttribute('content', prefersDark ? '#090c12' : '#f6f4ef');
      if (activeLbl) activeLbl.textContent = prefersDark ? 'System (Dark)' : 'System (Light)';
      return;
    }

    state.manualThemeLock = true;
    const spec = safeKey === 'custom'
      ? { label: `Custom (${storedCustom.toUpperCase()})`, mode: 'dark', bar: storedCustom, c1: storedCustom, c2: '#6f9e8f', c3: '#f6e4c4', bg: storedCustom }
      : BROWSER_THEMES[safeKey];
    const isDark = spec.mode !== 'light';
    applyMaterialTheme(state.seedHex, isDark, false);
    rootStyle.colorScheme = isDark ? 'dark' : 'light';
    if (activeLbl) activeLbl.textContent = spec.label;
    if (spec.bg) rootStyle.setProperty('--opal-custom-bg', isDark ? `color-mix(in srgb, ${spec.bg} 86%, #05070c)` : spec.bg);
    const c1Ink = isDark ? liftHexForDark(spec.c1, 0.68) : spec.c1;
    rootStyle.setProperty('--art-c1', spec.c1);
    rootStyle.setProperty('--art-c2', spec.c2);
    rootStyle.setProperty('--art-c3', spec.c3);
    rootStyle.setProperty('--art-ink', c1Ink);
    rootStyle.setProperty('--accent-a', c1Ink);
    rootStyle.setProperty('--accent-b', spec.c2);
    rootStyle.setProperty('--accent-c', spec.c3);
    rootStyle.setProperty('--md-primary', isDark ? c1Ink : spec.c1);
    liquidBg.setPalette(spec.c1, spec.c2, spec.c3);
    invalidateThemePaintCache();
    if (metaTheme) metaTheme.setAttribute('content', spec.bar);
  }

  document.querySelectorAll('.btheme-chip[data-btheme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyBrowserTheme(btn.dataset.btheme);
      toast(`Browser theme: ${BROWSER_THEMES[btn.dataset.btheme]?.label || btn.dataset.btheme}`);
    });
  });
  $('browser-theme-picker')?.addEventListener('input', (e) => {
    applyBrowserTheme('custom', { customHex: e.target.value });
  });
  window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
    if (state.browserTheme === 'system') applyBrowserTheme('system', { persist: false });
  });
  applyBrowserTheme(state.browserTheme, { persist: false });

  // ---- 3. Music Source Chooser (Both / Spotify / YouTube) + Spotify Zero-Key Embed + PKCE ----
  let musicSource = 'both';
  try {
    const sv = localStorage.getItem(SOURCE_KEY);
    if (sv === 'both' || sv === 'spotify' || sv === 'youtube') musicSource = sv;
  } catch { /* ignore */ }
  let activeSpotifyMeta = null;

  function syncSourceUI() {
    document.querySelectorAll('.source-pill[data-source]').forEach((b) => {
      b.classList.toggle('active', b.dataset.source === musicSource);
    });
    const labels = { both: 'Both', spotify: 'Spotify', youtube: 'YouTube' };
    const icons = { both: 'layers', spotify: 'spotify', youtube: 'play_circle' };
    if ($('source-quick-label')) $('source-quick-label').textContent = labels[musicSource] || 'Both';
    const ic = $('source-quick-icon');
    if (ic) ic.textContent = icons[musicSource] || 'layers';
    document.documentElement.dataset.musicSource = musicSource;
  }

  async function loadSpotifyEmbed(urlOrUri, { showDeck = true, quiet = false } = {}) {
    const raw = String(urlOrUri || '').trim();
    if (!raw) return false;
    try {
      const res = await fetch(`/api/spotify-oembed?url=${encodeURIComponent(raw)}`);
      const data = await res.json();
      if (!res.ok || !data?.embedUrl) {
        if (!quiet) toast(data?.error || 'Paste a valid open.spotify.com link.');
        return false;
      }
      activeSpotifyMeta = data;
      try { localStorage.setItem(SP_LAST_URL_KEY, data.url); } catch { /* ignore */ }
      const deck = $('spotify-embed-deck');
      const iframe = $('spotify-embed-iframe');
      if (iframe) {
        iframe.style.height = (data.type === 'track') ? '152px' : '352px';
        iframe.src = data.embedUrl;
      }
      if ($('spotify-deck-title')) $('spotify-deck-title').textContent = data.title || `Spotify ${data.type}`;
      if ($('spotify-deck-sub')) $('spotify-deck-sub').textContent = `Spotify ${data.type} · Full song playback inside Spotify (or watch on YouTube)`;
      if ($('spotify-external-link')) $('spotify-external-link').href = data.url;
      if (showDeck && deck) deck.classList.remove('hidden');
      if (!quiet) toast(`Loaded Spotify ${data.type}: ${data.title}`);
      return true;
    } catch {
      if (!quiet) toast('Could not load Spotify embed right now.');
      return false;
    }
  }

  function setMusicSource(next, { openEmbed = true } = {}) {
    musicSource = (next === 'spotify' || next === 'youtube') ? next : 'both';
    try { localStorage.setItem(SOURCE_KEY, musicSource); } catch { /* ignore */ }
    syncSourceUI();
    if (musicSource === 'spotify' && openEmbed) {
      let last = '';
      try { last = localStorage.getItem(SP_LAST_URL_KEY) || ''; } catch { /* ignore */ }
      loadSpotifyEmbed(last || 'https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg', { showDeck: true, quiet: true });
      toast('Spotify mode active — YouTube still handles videos!');
    } else if (musicSource === 'youtube') {
      $('spotify-embed-deck')?.classList.add('hidden');
      toast('YouTube mode active for music & videos.');
    } else if (openEmbed) {
      toast('Both mode: Spotify for embeds/playlists + YouTube for full songs & videos.');
    }
  }

  syncSourceUI();
  document.querySelectorAll('.source-pill[data-source]').forEach((btn) => {
    btn.addEventListener('click', () => setMusicSource(btn.dataset.source));
  });
  $('source-quick-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setControlsOpen(ctrlPop?.classList.contains('hidden'));
  });
  $('open-spotify-modal-btn')?.addEventListener('click', () => {
    setControlsOpen(false);
    if ($('spotify-redirect-uri')) $('spotify-redirect-uri').textContent = `${window.location.origin}/`;
    $('spotify-modal')?.classList.remove('hidden');
  });
  $('spotify-deck-setup-btn')?.addEventListener('click', () => {
    if ($('spotify-redirect-uri')) $('spotify-redirect-uri').textContent = `${window.location.origin}/`;
    $('spotify-modal')?.classList.remove('hidden');
  });
  $('spotify-deck-close')?.addEventListener('click', () => $('spotify-embed-deck')?.classList.add('hidden'));
  $('spotify-play-on-yt-btn')?.addEventListener('click', () => {
    if (activeSpotifyMeta?.url && typeof window._opalImportPlaylistInOpal === 'function') {
      window._opalImportPlaylistInOpal(activeSpotifyMeta.url);
      return;
    }
    const q = activeSpotifyMeta?.title || state.currentTrack?.title || 'top songs';
    $('yt-url-input').value = q;
    toast(`Searching "${q}" on YouTube…`);
    runMusicSearch(q, { focusTop: true });
  });
  $('spotify-link-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = $('spotify-link-input')?.value?.trim();
    if (!val) return;
    $('spotify-modal')?.classList.add('hidden');
    if (typeof window._opalImportPlaylistInOpal === 'function') {
      window._opalImportPlaylistInOpal(val);
    } else {
      await loadSpotifyEmbed(val, { showDeck: true });
    }
  });
  document.querySelectorAll('[data-sp-demo]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('spotify-modal')?.classList.add('hidden');
      if (typeof window._opalImportPlaylistInOpal === 'function') {
        window._opalImportPlaylistInOpal(chip.dataset.spDemo);
      } else {
        loadSpotifyEmbed(chip.dataset.spDemo, { showDeck: true });
      }
    });
  });

  // Optional Spotify OAuth 2.0 PKCE Connect (zero backend secret!)
  const spStatus = $('spotify-pkce-status');
  const spClientInput = $('spotify-client-id-input');
  try {
    const cid = localStorage.getItem(SP_CLIENT_KEY) || '';
    if (spClientInput && cid) spClientInput.value = cid;
    const tok = JSON.parse(localStorage.getItem(SP_TOKEN_KEY) || 'null');
    if (tok?.access_token && tok.expiresAt > Date.now() && spStatus) {
      spStatus.textContent = `Status: Connected to Spotify${tok.displayName ? ` (${tok.displayName})` : ''}.`;
      if ($('spotify-connect-label')) $('spotify-connect-label').textContent = 'Spotify Connected';
    }
  } catch { /* ignore */ }
  $('spotify-pkce-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clientId = String(spClientInput?.value || '').trim();
    if (!/^[a-f0-9]{32}$/i.test(clientId)) {
      toast('Enter a valid 32-character Spotify Client ID (or use Free Embed Mode above!).');
      return;
    }
    try {
      localStorage.setItem(SP_CLIENT_KEY, clientId);
      const arr = new Uint8Array(32);
      crypto.getRandomValues(arr);
      const verifier = btoa(String.fromCharCode(...arr)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      sessionStorage.setItem(SP_VERIFIER_KEY, verifier);
      const redirectUri = `${window.location.origin}/`;
      const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        scope: 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state playlist-read-private user-library-read',
      });
      window.location.href = `https://accounts.spotify.com/authorize?${params.toString()}`;
    } catch {
      toast('Could not launch Spotify sign-in in this browser.');
    }
  });

  // Optional Spotify Web Playback SDK loader (true playback INSIDE Opal's player; requires Spotify Premium)
  let spPlayer = null;
  let spDeviceId = '';
  let spActiveToken = '';
  async function initSpotifyWebPlaybackSdk(token, displayName = '') {
    if (!token || spPlayer) return;
    spActiveToken = token;
    const setStatus = (msg) => { if (spStatus) spStatus.textContent = msg; };
    const boot = () => {
      try {
        if (!window.Spotify?.Player) return;
        spPlayer = new window.Spotify.Player({
          name: 'Opal Unified Player',
          getOAuthToken: (cb) => cb(spActiveToken),
          volume: Math.max(0, Math.min(1, Number($('volume-slider')?.value || 78) / 100)),
        });
        spPlayer.addListener('ready', ({ device_id }) => {
          spDeviceId = device_id;
          setStatus(`Status: Connected${displayName ? ` (${displayName})` : ''} · Opal Unified Player ready (inside Opal).`);
          toast('Spotify Unified Player ready inside Opal!');
        });
        spPlayer.addListener('not_ready', () => { spDeviceId = ''; });
        spPlayer.addListener('account_error', () => {
          setStatus('Status: Spotify Premium is required for inside-Opal playback. Using free unified YouTube/Audius fallback.');
        });
        spPlayer.addListener('authentication_error', () => {
          setStatus('Status: Spotify token expired — reconnect in Setup to keep unified playback.');
        });
        spPlayer.addListener('playback_error', (e) => {
          if (e?.message) setStatus(`Status: Spotify SDK notice — ${e.message}`);
        });
        spPlayer.connect();
      } catch { /* ignore SDK init errors */ }
    };
    if (window.Spotify?.Player) {
      boot();
    } else if (!document.querySelector('script[data-opal-sp-sdk]')) {
      window.onSpotifyWebPlaybackSDKReady = boot;
      const sc = document.createElement('script');
      sc.src = 'https://sdk.scdn.co/spotify-player.js';
      sc.async = true;
      sc.dataset.opalSpSdk = '1';
      document.head.appendChild(sc);
    }
  }
  window._opalSpotifySdk = {
    isReady: () => Boolean(spDeviceId && spActiveToken),
    getDeviceId: () => spDeviceId,
    async playUri(uri) {
      if (!spDeviceId || !spActiveToken || !/^spotify:(track|album|playlist):/i.test(uri || '')) return false;
      const body = uri.startsWith('spotify:track:') ? { uris: [uri] } : { context_uri: uri };
      const r = await fetch(`https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(spDeviceId)}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${spActiveToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return r.ok;
    },
    togglePlay: () => spPlayer?.togglePlay?.(),
    next: () => spPlayer?.nextTrack?.(),
    prev: () => spPlayer?.previousTrack?.(),
    seek: (ms) => spPlayer?.seek?.(ms),
    setVolume: (v) => spPlayer?.setVolume?.(Math.max(0, Math.min(1, v))),
  };
  try {
    const existingTok = JSON.parse(localStorage.getItem(SP_TOKEN_KEY) || 'null');
    if (existingTok?.access_token && existingTok.expiresAt > Date.now()) {
      initSpotifyWebPlaybackSdk(existingTok.access_token, existingTok.displayName || '');
    }
  } catch { /* ignore */ }

  (async function maybeFinishSpotifyPkce() {
    const spCode = new URLSearchParams(window.location.search).get('code');
    const verifier = (() => { try { return sessionStorage.getItem(SP_VERIFIER_KEY); } catch { return ''; } })();
    const clientId = (() => { try { return localStorage.getItem(SP_CLIENT_KEY); } catch { return ''; } })();
    if (!spCode || !verifier || !clientId) return;
    try {
      sessionStorage.removeItem(SP_VERIFIER_KEY);
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code: spCode,
        redirect_uri: `${window.location.origin}/`,
        code_verifier: verifier,
      });
      const r = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const tok = await r.json();
      if (tok?.access_token) {
        let displayName = '';
        try {
          const me = await fetch('https://api.spotify.com/v1/me', { headers: { Authorization: `Bearer ${tok.access_token}` } }).then((x) => x.json());
          displayName = me?.display_name || me?.id || '';
        } catch { /* ignore */ }
        localStorage.setItem(SP_TOKEN_KEY, JSON.stringify({ access_token: tok.access_token, expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000, displayName }));
        if (spStatus) spStatus.textContent = `Status: Connected to Spotify${displayName ? ` (${displayName})` : ''} — loading Opal Unified Player…`;
        if ($('spotify-connect-label')) $('spotify-connect-label').textContent = 'Spotify Connected';
        initSpotifyWebPlaybackSdk(tok.access_token, displayName);
        toast(`Spotify connected${displayName ? ` as ${displayName}` : ''}!`);
        window.history.replaceState({}, '', window.location.pathname);
      }
    } catch { /* ignore */ }
  })();

  // ---- 4. Spicetify-Style Quick Install Tabs (Windows / macOS / Linux) ----
  const originUrl = window.location.origin.includes('127.0.0.1') ? 'https://opal-music-664763866138.asia-south1.run.app' : window.location.origin;
  const INSTALL_MAP = {
    win:   { prompt: 'Run in PowerShell', cmd: `irm ${originUrl}/install.ps1 | iex`, note: 'Installs for your account. Adds Desktop & Start Menu shortcuts. No admin needed.' },
    mac:   { prompt: 'Run in Terminal (macOS)', cmd: `curl -fsSL ${originUrl}/install.sh | sh`, note: 'Creates ~/Applications/Opal Music.app launcher. No admin password needed.' },
    linux: { prompt: 'Run in Terminal (Linux)', cmd: `curl -fsSL ${originUrl}/install.sh | sh`, note: 'Installs ~/.local/bin/opal-music & app menu entry. No sudo required.' },
  };
  function selectInstallOs(os) {
    const key = INSTALL_MAP[os] ? os : 'win';
    const info = INSTALL_MAP[key];
    document.querySelectorAll('.install-os-tab').forEach((b) => {
      const act = b.dataset.instOs === key;
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    if ($('install-os-prompt')) $('install-os-prompt').textContent = info.prompt;
    if ($('install-cmd-code')) $('install-cmd-code').textContent = info.cmd;
    if ($('install-os-note')) $('install-os-note').textContent = info.note;
  }
  const ua = (navigator.userAgent || '').toLowerCase();
  selectInstallOs(ua.includes('mac') ? 'mac' : (ua.includes('linux') && !ua.includes('android') ? 'linux' : 'win'));
  document.querySelectorAll('.install-os-tab').forEach((b) => {
    b.addEventListener('click', () => selectInstallOs(b.dataset.instOs));
  });
  $('install-copy-cmd-btn')?.addEventListener('click', async () => {
    const cmd = $('install-cmd-code')?.textContent?.trim();
    if (!cmd) return;
    const ok = await copyTextSafe(cmd);
    if (ok) {
      if ($('install-copy-icon')) $('install-copy-icon').textContent = 'check';
      if ($('install-copy-label')) $('install-copy-label').textContent = 'Copied!';
      toast('Install command copied!');
      window.setTimeout(() => {
        if ($('install-copy-icon')) $('install-copy-icon').textContent = 'content_copy';
        if ($('install-copy-label')) $('install-copy-label').textContent = 'Copy command';
      }, 1900);
    }
  });
  $('install-open-modal-btn')?.addEventListener('click', () => $('get-app-modal')?.classList.remove('hidden'));
  $('copy-win-cmd-btn')?.addEventListener('click', async () => {
    const cmd = $('win-install-cmd')?.textContent?.trim();
    if (!cmd) return;
    if (await copyTextSafe(cmd)) toast('Windows PowerShell command copied!');
  });

  // ---- 5. Live Multi-Frame Video Color Extraction (Browser morphs as video scene changes!) ----
  const videoFrameCache = new Map();
  let lastVideoColorTick = 0;
  let lastVideoFrameBucket = -1;
  let lastVideoIdLoaded = '';

  function lerpHex(hexA, hexB, t) {
    const parse = (h) => {
      const c = String(h || '#56d6e5').replace('#', '');
      if (c.length !== 6) return [86, 214, 229];
      return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
    };
    const [r1, g1, b1] = parse(hexA);
    const [r2, g2, b2] = parse(hexB);
    const f = Math.max(0, Math.min(1, t));
    return rgbToHex(
      Math.round(r1 + (r2 - r1) * f),
      Math.round(g1 + (g2 - g1) * f),
      Math.round(b1 + (b2 - b1) * f)
    );
  }

  function applyVideoSceneVars({ baseHex, c1, c2, c3, auraA, auraB, auraC, panelTint, borderMix, bgImgOpacity, frameName, ytId, inVideoVisual }) {
    const r = document.documentElement.style;
    r.setProperty('--video-bg', baseHex);
    r.setProperty('--video-c1', c1);
    r.setProperty('--video-c2', c2);
    r.setProperty('--video-c3', c3);
    r.setProperty('--video-aura-a', `${Math.round(auraA)}%`);
    r.setProperty('--video-aura-b', `${Math.round(auraB)}%`);
    r.setProperty('--video-aura-c', `${Math.round(auraC)}%`);
    r.setProperty('--video-panel-tint', `${Math.round(panelTint)}%`);
    r.setProperty('--video-border-mix', `${Math.round(borderMix)}%`);
    r.setProperty('--video-bg-img-opacity', String(bgImgOpacity.toFixed(2)));
    const metaTheme = $('meta-theme-color');
    if (metaTheme && inVideoVisual) metaTheme.setAttribute('content', baseHex);
    const ambientBgCinema = $('cinema-ambient-bg');
    if (state.cinemaMode && ambientBgCinema && state.gfxTier !== 'low' && frameName && !liveSyncStream) {
      const nextSrc = `https://i.ytimg.com/vi/${ytId}/${frameName}`;
      if (ambientBgCinema.getAttribute('src') !== nextSrc) ambientBgCinema.src = nextSrc;
    }
  }

  function sampleImgPalette(imgUrl, fallbackHex = '#56d6e5') {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = 24; c.height = 16;
          const g = c.getContext('2d');
          // Crop top/bottom letterbox bars common on YouTube hq1/hq2/hq3 frames
          const nw = img.naturalWidth || 480;
          const nh = img.naturalHeight || 360;
          const sy = Math.round(nh * 0.14);
          const sh = Math.max(1, Math.round(nh * 0.72));
          g.drawImage(img, 0, sy, nw, sh, 0, 0, 24, 16);
          const px = g.getImageData(0, 0, 24, 16).data;
          const vib = [];
          let sr = 0, sg = 0, sb = 0, lumSum = 0, total = 0, darkCount = 0;
          for (let i = 0; i < px.length; i += 4) {
            const r = px[i], gr = px[i + 1], b = px[i + 2];
            const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b);
            const sat = mx === 0 ? 0 : (mx - mn) / mx;
            const lum = (0.299 * r + 0.587 * gr + 0.114 * b) / 255;
            // Include dark & black pixels in scene base average so dark videos stay DARK!
            sr += r; sg += gr; sb += b; lumSum += lum; total++;
            if (lum < 0.16) darkCount++;
            if (lum > 0.16 && lum < 0.88 && sat > 0.18) {
              vib.push({ r, g: gr, b, score: sat * sat * (1.15 - Math.abs(lum - 0.50)) });
            }
          }
          const avgR = total ? Math.round(sr / total) : 8;
          const avgG = total ? Math.round(sg / total) : 10;
          const avgB = total ? Math.round(sb / total) : 16;
          const avgLum = total ? (lumSum / total) : 0.08;
          const darkFrac = total ? (darkCount / total) : 0.8;
          // Base background stays true to the scene's actual brightness (black stays black!)
          const baseHex = rgbToHex(
            Math.round(avgR * 0.42),
            Math.round(avgG * 0.42),
            Math.round(avgB * 0.42)
          );
          // Scale aura strength down smoothly for dark/black frames so accents never flood the UI
          const vividFactor = Math.max(0.18, Math.min(1, (1 - darkFrac * 0.72) * (0.35 + avgLum * 1.45)));
          const auraA = 8 + vividFactor * 34;
          const auraB = 6 + vividFactor * 28;
          const auraC = 5 + vividFactor * 22;
          const panelTint = 5 + vividFactor * 12;
          const borderMix = 22 + vividFactor * 28;
          const bgImgOpacity = avgLum < 0.22 ? 0.08 : Math.min(0.28, 0.10 + avgLum * 0.34);

          vib.sort((a, b) => b.score - a.score);
          const picked = [];
          for (const p of vib) {
            if (picked.every((q) => Math.hypot(p.r - q.r, p.g - q.g, p.b - q.b) > 52)) picked.push(p);
            if (picked.length === 3) break;
          }
          const avgHex = rgbToHex(avgR, avgG, avgB);
          // If frame is mostly black/dark, blend accents partially toward cool dark average so they stay tasteful
          const damp = darkFrac > 0.65 ? 0.42 : 0;
          const c0 = picked[0] ? lerpHex(rgbToHex(picked[0].r, picked[0].g, picked[0].b), avgHex, damp) : avgHex;
          const c1 = picked[1] ? lerpHex(rgbToHex(picked[1].r, picked[1].g, picked[1].b), avgHex, damp) : (darkFrac > 0.65 ? lerpHex(baseHex, c0, 0.5) : fallbackHex);
          const c2 = picked[2] ? lerpHex(rgbToHex(picked[2].r, picked[2].g, picked[2].b), avgHex, damp) : lerpHex(c0, baseHex, 0.45);
          resolve({ baseHex, avgLum, auraA, auraB, auraC, panelTint, borderMix, bgImgOpacity, pal: [c0, c1, c2] });
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = `/api/artwork-proxy?url=${encodeURIComponent(imgUrl)}&inline=1&name=vframe`;
    });
  }

  async function ensureVideoFramePalettes(ytId, fallbackHex) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(ytId || '')) return [];
    if (videoFrameCache.has(ytId)) return videoFrameCache.get(ytId);
    const frameUrls = [
      { frame: 'hqdefault.jpg', url: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` },
      { frame: 'hq1.jpg', url: `https://i.ytimg.com/vi/${ytId}/hq1.jpg` },
      { frame: 'hq2.jpg', url: `https://i.ytimg.com/vi/${ytId}/hq2.jpg` },
      { frame: 'hq3.jpg', url: `https://i.ytimg.com/vi/${ytId}/hq3.jpg` },
    ];
    const results = await Promise.all(
      frameUrls.map(async (entry) => ({
        frame: entry.frame,
        scene: await sampleImgPalette(entry.url, fallbackHex),
      }))
    );
    const valid = results.filter((x) => x.scene && Array.isArray(x.scene.pal));
    if (valid.length) videoFrameCache.set(ytId, valid);
    return valid;
  }

  async function loadCinemaVideoSuggestions(track) {
    const ytId = track?.youtubeId || '';
    const key = `${track?.artist || ''}|${track?.title || ''}|${ytId}`;
    if (!track || state._lastVidSugKey === key) return;
    state._lastVidSugKey = key;
    try {
      const qs = new URLSearchParams({ artist: track.artist || '', title: track.title || '', exclude: ytId });
      const res = await fetch(`/api/video-suggestions?${qs.toString()}`);
      if (!res.ok) return;
      const d = await res.json();
      if (Array.isArray(d?.videos) && d.videos.length) {
        state.cinemaSuggestedVideos = d.videos;
        if (state.cinemaDrawerOpen && state.cinemaDrawerTab === 'upnext') renderCinemaDrawer();
      }
    } catch { /* ignore */ }
  }

  // ---- Real-Time Live Tab Pixel Sync (reads live YouTube video pixels via 1-click tab capture!) ----
  let liveSyncStream = null;
  let liveSyncVideo = null;
  let liveSyncCanvas = null;
  let liveSyncTimer = 0;
  let smoothRgb = {
    br: 5, bg: 7, bb: 12,
    r1: 12, g1: 18, b1: 28,
    r2: 12, g2: 16, b2: 26,
    r3: 10, g3: 14, b3: 24,
    lum: 0.08,
  };

  function updateLiveSyncBtnUI(active) {
    const btn = $('cinema-live-sync-btn');
    const lbl = $('cinema-live-sync-label');
    const ico = $('cinema-live-sync-icon');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (lbl) lbl.textContent = active ? 'Syncing' : 'Live Sync';
    if (ico) ico.textContent = active ? 'sync' : 'palette';
    document.body.classList.toggle('is-live-frame-sync', active);
  }

  function stopLiveVideoColorSync(silent = false) {
    if (liveSyncTimer) {
      window.clearInterval(liveSyncTimer);
      liveSyncTimer = 0;
    }
    if (liveSyncStream) {
      liveSyncStream.getTracks().forEach((tr) => { try { tr.stop(); } catch { /* ignore */ } });
      liveSyncStream = null;
    }
    if (liveSyncVideo) {
      try { liveSyncVideo.srcObject = null; } catch { /* ignore */ }
      liveSyncVideo = null;
    }
    updateLiveSyncBtnUI(false);
    if (!silent) toast('Live video color sync stopped');
  }
  window._opalStopLiveFrameSync = () => stopLiveVideoColorSync(true);

  function sampleLiveVideoFrame() {
    if (!liveSyncVideo || !liveSyncCanvas || liveSyncVideo.readyState < 2) return;
    const vw = liveSyncVideo.videoWidth;
    const vh = liveSyncVideo.videoHeight;
    if (!vw || !vh) return;
    const wrap = $('yt-frame-wrap');
    const rect = wrap?.getBoundingClientRect();
    const winW = Math.max(1, window.innerWidth);
    const winH = Math.max(1, window.innerHeight);

    // Crop strictly inside the playing YouTube video box (6% inset avoids reading our own UI borders!)
    let sx = Math.round(vw * 0.10), sy = Math.round(vh * 0.14), sw = Math.round(vw * 0.80), sh = Math.round(vh * 0.72);
    if (rect && rect.width > 80 && rect.height > 80) {
      const fx = Math.max(0, rect.left / winW);
      const fy = Math.max(0, rect.top / winH);
      const fw = Math.min(1 - fx, rect.width / winW);
      const fh = Math.min(1 - fy, rect.height / winH);
      sx = Math.round((fx + fw * 0.06) * vw);
      sy = Math.round((fy + fh * 0.08) * vh);
      sw = Math.max(16, Math.round(fw * 0.88 * vw));
      sh = Math.max(16, Math.round(fh * 0.84 * vh));
    }

    const g = liveSyncCanvas.getContext('2d', { willReadFrequently: true });
    if (!g) return;
    const cw = liveSyncCanvas.width, ch = liveSyncCanvas.height;
    try {
      g.drawImage(liveSyncVideo, sx, sy, sw, sh, 0, 0, cw, ch);
    } catch { return; }
    const px = g.getImageData(0, 0, cw, ch).data;

    let tr = 0, tg = 0, tb = 0, tn = 0;
    let lr = 0, lg = 0, lb = 0, ln = 0;
    let rr = 0, rg = 0, rb = 0, rn = 0;
    let br = 0, bg = 0, bb = 0, bn = 0;
    let lumSum = 0;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (y * cw + x) * 4;
        const r = px[i], gr = px[i + 1], b = px[i + 2];
        tr += r; tg += gr; tb += b; tn++;
        lumSum += (0.299 * r + 0.587 * gr + 0.114 * b) / 255;
        if (x < cw * 0.36) { lr += r; lg += gr; lb += b; ln++; }
        if (x > cw * 0.64) { rr += r; rg += gr; rb += b; rn++; }
        if (y > ch * 0.62) { br += r; bg += gr; bb += b; bn++; }
      }
    }
    if (!tn) return;
    const avgLum = lumSum / tn;
    const a = 0.28; // smooth real-time tracking with zero strobe
    const mix = (prev, next) => prev + (next - prev) * a;
    smoothRgb.br = mix(smoothRgb.br, (tr / tn) * 0.55);
    smoothRgb.bg = mix(smoothRgb.bg, (tg / tn) * 0.55);
    smoothRgb.bb = mix(smoothRgb.bb, (tb / tn) * 0.55);
    smoothRgb.r1 = mix(smoothRgb.r1, ln ? lr / ln : tr / tn);
    smoothRgb.g1 = mix(smoothRgb.g1, ln ? lg / ln : tg / tn);
    smoothRgb.b1 = mix(smoothRgb.b1, ln ? lb / ln : tb / tn);
    smoothRgb.r2 = mix(smoothRgb.r2, rn ? rr / rn : tr / tn);
    smoothRgb.g2 = mix(smoothRgb.g2, rn ? rg / rn : tg / tn);
    smoothRgb.b2 = mix(smoothRgb.b2, rn ? rb / rn : tb / tn);
    smoothRgb.r3 = mix(smoothRgb.r3, bn ? br / bn : tr / tn);
    smoothRgb.g3 = mix(smoothRgb.g3, bn ? bg / bn : tg / tn);
    smoothRgb.b3 = mix(smoothRgb.b3, bn ? bb / bn : tb / tn);
    smoothRgb.lum = mix(smoothRgb.lum, avgLum);

    const baseHex = rgbToHex(Math.round(smoothRgb.br), Math.round(smoothRgb.bg), Math.round(smoothRgb.bb));
    const c1 = rgbToHex(Math.round(smoothRgb.r1), Math.round(smoothRgb.g1), Math.round(smoothRgb.b1));
    const c2 = rgbToHex(Math.round(smoothRgb.r2), Math.round(smoothRgb.g2), Math.round(smoothRgb.b2));
    const c3 = rgbToHex(Math.round(smoothRgb.r3), Math.round(smoothRgb.g3), Math.round(smoothRgb.b3));
    // Pure black scenes keep aura low so UI literally turns dark/black with the video!
    const vf = Math.max(0.10, Math.min(1, smoothRgb.lum * 2.1));
    applyVideoSceneVars({
      baseHex,
      c1, c2, c3,
      auraA: 8 + vf * 48,
      auraB: 8 + vf * 44,
      auraC: 6 + vf * 38,
      panelTint: 6 + vf * 18,
      borderMix: 20 + vf * 38,
      bgImgOpacity: 0,
      frameName: '',
      ytId: state.currentTrack?.youtubeId || '',
      inVideoVisual: true,
    });
  }

  async function toggleLiveVideoColorSync() {
    if (liveSyncStream) {
      stopLiveVideoColorSync(false);
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      toast('Live tab pixel sync needs Chrome/Edge/Brave desktop.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', frameRate: { ideal: 10, max: 15 } },
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
      });
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = stream;
      await v.play().catch(() => {});
      const c = document.createElement('canvas');
      c.width = 24; c.height = 14;
      liveSyncStream = stream;
      liveSyncVideo = v;
      liveSyncCanvas = c;
      stream.getVideoTracks()[0]?.addEventListener('ended', () => stopLiveVideoColorSync(true));
      document.body.classList.add('is-video-color-sync');
      updateLiveSyncBtnUI(true);
      sampleLiveVideoFrame();
      liveSyncTimer = window.setInterval(sampleLiveVideoFrame, 125);
      toast('Live Sync ON — UI now matches every video frame!');
    } catch {
      stopLiveVideoColorSync(true);
    }
  }
  $('cinema-live-sync-btn')?.addEventListener('click', toggleLiveVideoColorSync);

  let lastAppliedVideoHex = '';
  window._opalTickVideoColors = (pos, dur, nowMs) => {
    const t = state.currentTrack;
    const ytId = t?.youtubeId;
    const inVideoVisual = Boolean(
      state.rgbMode && (state.cinemaMode || (state.ytViewMode === 'video' && t?.source === 'youtube'))
    );
    document.body.classList.toggle('is-video-color-sync', inVideoVisual || Boolean(liveSyncStream));
    if (!ytId || !/^[A-Za-z0-9_-]{11}$/.test(ytId)) return;
    // When Live Sync is actively reading real pixels from the playing video, don't overwrite them with thumbnails!
    if (liveSyncStream) return;

    const applyScene = (sceneA, sceneB, blendT, frameName) => {
      if (!sceneA) return;
      const b = sceneB || sceneA;
      const f = Math.max(0, Math.min(1, blendT));
      const baseHex = lerpHex(sceneA.baseHex, b.baseHex, f);
      const pal = [
        lerpHex(sceneA.pal[0], b.pal[0], f),
        lerpHex(sceneA.pal[1] || sceneA.pal[0], b.pal[1] || b.pal[0], f),
        lerpHex(sceneA.pal[2] || sceneA.pal[0], b.pal[2] || b.pal[0], f),
      ];
      const sig = `${ytId}|${baseHex}|${pal[0]}`;
      if (sig === lastAppliedVideoHex && !frameName) return;
      lastAppliedVideoHex = sig;
      applyArtPalette(pal);
      applyVideoSceneVars({
        baseHex,
        c1: pal[0], c2: pal[1], c3: pal[2],
        auraA: sceneA.auraA + (b.auraA - sceneA.auraA) * f,
        auraB: sceneA.auraB + (b.auraB - sceneA.auraB) * f,
        auraC: sceneA.auraC + (b.auraC - sceneA.auraC) * f,
        panelTint: sceneA.panelTint + (b.panelTint - sceneA.panelTint) * f,
        borderMix: sceneA.borderMix + (b.borderMix - sceneA.borderMix) * f,
        bgImgOpacity: sceneA.bgImgOpacity + (b.bgImgOpacity - sceneA.bgImgOpacity) * f,
        frameName,
        ytId,
        inVideoVisual,
      });
    };

    if (ytId !== lastVideoIdLoaded) {
      lastVideoIdLoaded = ytId;
      lastVideoFrameBucket = -1;
      lastAppliedVideoHex = '';
      ensureVideoFramePalettes(ytId, t.seedHex || '#56d6e5').then((entries) => {
        if (lastVideoIdLoaded === ytId && entries?.length && !liveSyncStream && (inVideoVisual || (state.rgbMode && (state.browserTheme === 'auto' || !state.browserTheme) && !state.manualThemeLock))) {
          lastVideoFrameBucket = 0;
          applyScene(entries[0].scene, entries[0].scene, 0, entries[0].frame);
        }
      });
      loadCinemaVideoSuggestions(t);
    }
    if (nowMs - lastVideoColorTick < 900) return;
    lastVideoColorTick = nowMs;
    if (!state.rgbMode) return;
    const entries = videoFrameCache.get(ytId);
    if (!entries || !entries.length) return;
    const allowMorph = inVideoVisual || ((state.browserTheme === 'auto' || !state.browserTheme) && !state.manualThemeLock);
    if (!allowMorph) return;

    const frac = dur > 10 ? Math.max(0, Math.min(0.9999, pos / dur)) : ((nowMs / 24000) % 1);
    const scaled = frac * entries.length;
    const idxA = Math.floor(scaled) % entries.length;
    const idxB = (idxA + 1) % entries.length;
    const blendT = entries.length > 1 ? (scaled - Math.floor(scaled)) : 0;
    const frameChange = idxA !== lastVideoFrameBucket ? entries[idxA].frame : '';
    lastVideoFrameBucket = idxA;
    applyScene(entries[idxA].scene, entries[idxB].scene, blendT, frameChange);
  };

  // Interactive pointer-reactive 3D tilt inside Video Cinema stage & Premium holo rings
  const cStage = $('cinema-3d-stage');
  window.addEventListener('pointermove', (e) => {
    if (state.gfxTier === 'low') return;
    const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    if (state.cinemaMode && cStage) {
      cStage.style.setProperty('--c-ry', `${(nx * 10).toFixed(2)}deg`);
      cStage.style.setProperty('--c-rx', `${(-ny * 8).toFixed(2)}deg`);
    }
    if (state.gfxTier === 'full') {
      document.documentElement.style.setProperty('--holo-mx', `${(nx * 14).toFixed(2)}deg`);
      document.documentElement.style.setProperty('--holo-my', `${(-ny * 10).toFixed(2)}deg`);
    }
  }, { passive: true });
  window._opalLoadSpotifyEmbed = loadSpotifyEmbed;
  window._opalSetMusicSource = setMusicSource;
  window._opalLoadCinemaVideoCatalog = async (cat = 'all') => {
    state._cinemaVidCat = cat;
    state._cinemaVidCatBusy = true;
    if (state.cinemaDrawerOpen && state.cinemaDrawerTab === 'videos') renderCinemaDrawer();
    try {
      const res = await fetch(`/api/video-catalog?category=${encodeURIComponent(cat)}`);
      const data = await res.json();
      if (Array.isArray(data?.videos)) state._cinemaVidCatalog = data.videos;
    } catch { /* ignore */ } finally {
      state._cinemaVidCatBusy = false;
      if (state.cinemaDrawerOpen && state.cinemaDrawerTab === 'videos') renderCinemaDrawer();
    }
  };
  $('cinema-videos-tab-btn')?.addEventListener('click', () => {
    openCinemaDrawer('videos');
    if (!state._cinemaVidCatalog?.length) window._opalLoadCinemaVideoCatalog('all');
  });
  $('cinema-to-spotify-btn')?.addEventListener('click', () => {
    exitCinemaMode({ showButtons: true, resetSavedVideo: true });
    setMusicSource('spotify', { openEmbed: true });
    $('spotify-embed-deck')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
})();

// =====================================================================
// v49: Calm Scene-Driven Playlist Art Cycler (No Live Pulse / No Strobe)
// =====================================================================
(function initOpalV40() {
  // Explicitly ensure no beat-pulsing class is ever active
  document.body.classList.remove('is-beat-pulsing');

  // Silky preloaded viewport-only album-art crossfade on playlist cards (zero flash/jank)
  const preloadedCovers = new Set();
  let rotCursor = 0;
  window.setInterval(() => {
    if (document.hidden || state.gfxTier === 'low' || state.cinemaMode) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
    const cards = [...document.querySelectorAll('.is-3d-deck[data-covers]')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    });
    if (!cards.length) return;
    // Rotate at most 2 visible cards per tick for silky GPU smoothness
    for (let step = 0; step < Math.min(2, cards.length); step++) {
      const card = cards[(rotCursor + step) % cards.length];
      let covers = [];
      try { covers = JSON.parse(card.dataset.covers || '[]'); } catch { continue; }
      if (!Array.isArray(covers) || covers.length < 2) continue;
      const nextIdx = (Number(card.dataset.rotIdx || 0) + 1) % covers.length;
      const nextUrl = covers[nextIdx];
      const bgImg = card.querySelector('.ed-bg-blur, .gpl-bg-art');
      if (!bgImg || !nextUrl || bgImg.src === nextUrl) continue;
      const swap = () => {
        if (!card.isConnected) return;
        card.dataset.rotIdx = String(nextIdx);
        bgImg.classList.add('is-xfade');
        window.setTimeout(() => {
          bgImg.src = nextUrl;
          bgImg.classList.remove('is-xfade');
        }, 280);
      };
      if (preloadedCovers.has(nextUrl)) {
        swap();
      } else {
        const pre = new Image();
        pre.onload = () => { preloadedCovers.add(nextUrl); swap(); };
        pre.src = nextUrl;
      }
    }
    rotCursor = (rotCursor + 2) % Math.max(1, cards.length);
  }, 4200);
})();

requestAnimationFrame(drawFrame);
