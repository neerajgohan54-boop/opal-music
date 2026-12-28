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

const FULL_SONG_CACHE_KEY = 'opal_full_song_cache_v1';
const RECENT_SEARCH_KEY = 'opal_recent_searches_v1';

// Opal Premium: Full graphics + Full Disco, ₹50/month (manual unlock code MVP).
export function isPremium() { try { return Number(localStorage.getItem("opal_premium_until")) > Date.now(); } catch { return false; } }
function openPremiumModal() {
  let m = document.getElementById("premium-modal");
  if (m) { m.style.display = "flex"; return; }
  m = document.createElement("div"); m.id = "premium-modal";
  m.setAttribute("style", "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(3,6,16,.72);backdrop-filter:blur(10px);padding:16px");
  m.innerHTML = '<div style="max-width:440px;width:100%;border-radius:24px;padding:26px;color:#fff;background:linear-gradient(150deg,rgba(255,255,255,.16),rgba(255,255,255,.05));border:1px solid rgba(255,255,255,.28);box-shadow:0 24px 70px rgba(0,0,0,.5)"><button id="premium-close" aria-label="Close" style="float:right;background:none;border:0;color:#fff;font-size:22px;cursor:pointer">&times;</button><h2 style="margin:0 0 6px">Opal Premium ₹50/month</h2><p style="opacity:.88;line-height:1.5">Unlock <b>Full 3D Liquid Glass graphics</b> and <b>Full Disco mode</b>, plus early access to new visual features. Free keeps Low/Medium graphics and all music playback.</p><p style="line-height:1.5">To get Premium, DM <a href="https://instagram.com/neeghost" target="_blank" rel="noopener" style="color:#9be7ff">@neeghost on Instagram</a> with <b>OPAL PREMIUM</b>. Payment details are shared in DM and you receive an unlock code.</p><p><a href="upi://pay?pa=Neerajgohan54@obsbi&pn=Opal%20Premium&am=50&cu=INR&tn=Opal%20Premium%201%20month" style="display:block;text-align:center;padding:12px;border-radius:12px;background:#fff;color:#111;font-weight:800;text-decoration:none">Pay ₹50 with UPI</a></p><p style="font-size:14px">UPI ID: <b>Neerajgohan54@obsbi</b> <button type="button" id="premium-copy-upi" style="padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;cursor:pointer">Copy</button></p><p style="font-size:13px;opacity:.85">Login, pay, then enter your UPI transaction ID on the Premium page - your unlock code is sent to your email after verification. Then enter the code below. Never share your UPI PIN.</p><form id="premium-form"><input id="premium-code" placeholder="Unlock code" autocomplete="off" style="width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,.35);background:rgba(0,0,0,.3);color:#fff;margin:8px 0" /><button style="width:100%;padding:12px;border:0;border-radius:12px;background:#fff;color:#111;font-weight:700;cursor:pointer">Unlock Premium</button></form><p id="premium-msg" style="min-height:20px;opacity:.9"></p><p style="font-size:13px;opacity:.75"><a href="/premium.html" style="color:#9be7ff">Premium details</a> &middot; <a href="/terms.html" style="color:#9be7ff">Terms</a> &middot; <a href="/privacy.html" style="color:#9be7ff">Privacy</a></p></div>';
  document.body.appendChild(m);
  m.querySelector("#premium-copy-upi").onclick = () => { navigator.clipboard.writeText("Neerajgohan54@obsbi"); };
  m.querySelector("#premium-close").onclick = () => { m.style.display = "none"; };
  m.addEventListener("click", (e) => { if (e.target === m) m.style.display = "none"; });
  m.querySelector("#premium-form").onsubmit = async (e) => {
    e.preventDefault(); const msg = m.querySelector("#premium-msg"); msg.textContent = "Checking code...";
    try {
      const r = await fetch("/api/premium/unlock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: m.querySelector("#premium-code").value.trim() }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.ok && d.premiumUntil) { localStorage.setItem("opal_premium_until", String(d.premiumUntil)); msg.textContent = "Premium unlocked for 30 days. Enjoy Full graphics and Disco."; setTimeout(() => location.reload(), 900); }
      else msg.textContent = "That code did not work. Check it, or DM @neeghost.";
    } catch { msg.textContent = "Network error. Please try again."; }
  };
}
window.__opalOpenPremium = openPremiumModal;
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
  return (isSmallOrMobile || lowCores) ? 'med' : 'full';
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
  flacAlbums: [],
  flacQuery: '',
  flacCategory: 'all',
  flacSort: 'downloads',
  flacPage: 1,
  flacTotal: 0,
  flacHasMore: false,
  flacLoading: false,
  localPlaylists: (() => {
    try {
      const arr = JSON.parse(localStorage.getItem('opal_local_playlists_v1') || '[]');
      return Array.isArray(arr) ? arr.filter((p) => p && p.id && p.name) : [];
    } catch { return []; }
  })(),
  currentArtistAlbums: [],
  artPalette: ['#56d6e5', '#ff2bd6', '#00ff9d'],
  paletteCache: new Map(),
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
  flacPlaylists: [],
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
  ytSearchConfigured: hasBuiltInYouTubeSearch(),
  ytQuotaExhausted: isQuotaExceeded(),
  ytSearchBusy: false,
  ytSearchError: '',
  ytSessionKey: sessionStorage.getItem('opal_yt_api_key') || '',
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
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('toast-region').appendChild(el);
  setTimeout(() => el.remove(), 3400);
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

function applyGfxTier(tier, save = true) {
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
  const banner = $('yt-quota-banner');
  if (!banner) return;
  const show = Boolean(state.ytQuotaExhausted && !state.ytSessionKey);
  banner.classList.toggle('hidden', !show);
}

function applyMaterialTheme(hex, forceDark = state.darkMode, fromManual = false) {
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
  $('theme-toggle-icon').textContent = forceDark ? 'light_mode' : 'dark_mode';
  const metaTheme = $('meta-theme-color');
  if (metaTheme) metaTheme.setAttribute('content', forceDark ? '#061014' : '#eef4f5');

  document.querySelectorAll('.palette-dot').forEach((dot) => {
    dot.classList.toggle('active', dot.dataset.hex.toLowerCase() === state.seedHex.toLowerCase());
  });
}

function initPaletteDots() {
  const wrap = $('palette-dots');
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
  if (track.isFlac) {
    const is24 = Boolean(track.is24Bit) || (Number(track.bitrateKbps) > 1450);
    const kbps = Number(track.bitrateKbps) || (track.fileSizeBytes && track.duration > 1 ? Math.round((track.fileSizeBytes * 8) / (track.duration * 1000)) : 0);
    const sizeTxt = track.sizeMb ? `${track.sizeMb} MB` : '';
    return {
      short: is24 ? 'FLAC 24b' : 'FLAC',
      label: `${is24 ? '24-bit ' : '16-bit '}FLAC${kbps ? ` · ${kbps} kbps` : ' Lossless'}`,
      detail: `True lossless compressed audio${sizeTxt ? ` (${sizeTxt})` : ''} · Direct .FLAC stream & download`,
      tier: is24 ? 'hires' : 'lossless',
    };
  }
  if (track.source === 'local') {
    const ext = String(track.fileExt || track.formatLabel || track.album || 'AUDIO').toUpperCase().slice(0, 8);
    const isLossless = /^(WAV|AIFF|ALAC|FLAC|PCM)$/.test(ext);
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
      detail: 'Official YouTube IFrame adaptive audio/video stream (not lossless FLAC)',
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

  if (action === 'skip') {
    p.skips[track.trackKey] = { at: now, artist: aKey };
    if (aKey && p.artists[aKey]) p.artists[aKey] = Math.max(0, Number(p.artists[aKey]) - 0.5);
  } else {
    const boost = action === 'complete' ? 2 : 1;
    if (aKey && aKey.length > 1) p.artists[aKey] = (Number(p.artists[aKey]) || 0) + boost;
    if (!isGenericGenre) p.genres[gKey] = (Number(p.genres[gKey]) || 0) + boost;
    p.recent = [track.trackKey, ...p.recent.filter((k) => k !== track.trackKey)].slice(0, 40);
  }
  saveTasteProfile();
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

async function playTrack(track, { startAt = 0, autoPlay = true, fromRemote = false, keepQueue = false, isHistoryBack = false, skipHistory = false } = {}) {
  const prevTrack = state.currentTrack;
  const isNewSong = track?.trackKey !== prevTrack?.trackKey;
  if (isNewSong && !isHistoryBack && !skipHistory && prevTrack) {
    const lastHist = state.playHistory[state.playHistory.length - 1];
    if (!lastHist || lastHist.trackKey !== prevTrack.trackKey) {
      state.playHistory.push(prevTrack);
      if (state.playHistory.length > 60) state.playHistory.shift();
    }
  }
  state.currentTrack = track;
  state.isPlaying = Boolean(autoPlay);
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

  if (!fromRemote && !state.partyRoom && state.autoRelatedQueue && !keepQueue && isNewSong) {
    populateRelatedQueue(track);
  } else if (!fromRemote && !state.partyRoom && state.autoRelatedQueue && state.localQueue.length <= 2) {
    populateRelatedQueue(track, { appendOnly: true });
  } else if (!fromRemote && state.partyRoom && state.partyAutoQueue && isNewSong) {
    populatePartyRelatedQueue(track, { force: false, maxAdd: 5 });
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
  if (!fromRemote && (track.source === 'youtube' || track.source === 'studio')) {
    broadcastIfInParty(startAt);
  }
}

function pauseCurrent({ fromRemote = false } = {}) {
  state.isPlaying = false;
  if (state.currentTrack?.source === 'youtube') ytController.pause();
  else audioEngine.pause();
  updateTransportUI();
  if (!fromRemote) broadcastIfInParty();
}

function resumeCurrent({ fromRemote = false } = {}) {
  state.isPlaying = true;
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
  if (!fromRemote) broadcastIfInParty();
}

function seekCurrent(sec, { fromRemote = false } = {}) {
  if (state.currentTrack?.isLive) return;
  if (state.currentTrack?.source === 'youtube') ytController.seek(sec);
  else audioEngine.seek(sec);
  if (!fromRemote) broadcastIfInParty(sec);
}

function handleTrackEnded() {
  if (state.currentTrack) recordTrackTaste(state.currentTrack, 'complete');
  if (state.isLooping) {
    playTrack(state.currentTrack, { startAt: 0, autoPlay: true });
    return;
  }
  playNext({ fromEnded: true });
}

function playNext(arg = {}) {
  const fromEnded = Boolean(arg && typeof arg === 'object' && arg.fromEnded === true);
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
    return;
  }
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
  extractArtworkPalette(heroImgUrl, t.seedHex);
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
    stream: t.isDownloadable ? 'Full · Direct MP3' : 'Full Stream · Free',
    preview: '30s Preview',
  };
  $('source-badge-icon').textContent = iconMap[t.source] || 'music_note';
  $('source-badge-text').textContent = labelMap[t.source] || 'Audio';
  $('spectrum-caption').textContent =
    t.source === 'youtube' ? 'Ambient Pulse Sync' : 'Background-safe audio';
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
  syncTopbarLyrics(getCurrentPosition(), getCurrentDuration(), false);
  $('play-pause-btn').setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play');
  $('loop-btn').classList.toggle('active', state.isLooping);
  $('mini-loop-btn')?.classList.toggle('active', state.isLooping);
  $('space-fullscreen')?.classList.toggle('is-playing', state.isPlaying);
  if ($('space-play-icon')) $('space-play-icon').textContent = pIcon;
  $('space-loop-btn')?.classList.toggle('active', state.isLooping);
  const volIconName = state.muted || state.volume === 0 ? 'volume_off' : state.volume < 0.45 ? 'volume_down' : 'volume_up';
  $('volume-icon').textContent = volIconName;
  if ($('mini-vol-icon')) $('mini-vol-icon').textContent = volIconName;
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
  const showYtGuideOnly = !q && state.activeView === 'youtube' && !state.ytSearchConfigured && !state.ytSessionKey;

  if (!q && !state.ytSearchBusy && !showYtGuideOnly) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');

  if (showYtGuideOnly) {
    panel.innerHTML = `
      <details class="yt-guide">
        <summary>Connect full YouTube Music search right inside Opal (free API key · 2 minutes)</summary>
        <ol>
          <li>Open <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com?utm_source=antigravity" target="_blank" rel="noopener noreferrer">YouTube Data API v3 in Google Cloud Console</a> and click <strong>Enable</strong> (free up to 10,000 units/day).</li>
          <li>Go to <strong>APIs &amp; Services → Credentials → Create Credentials → API key</strong>.</li>
          <li>Optionally restrict the key to <strong>YouTube Data API v3</strong>, copy it, and paste it below.</li>
        </ol>
        <form id="yt-api-key-form" class="yt-key-form" style="margin-top:10px">
          <input id="yt-api-key-input" type="password" placeholder="Paste YouTube Data API v3 key (stored in this tab only)…" value="${escapeHtml(state.ytSessionKey)}" aria-label="YouTube Data API v3 key" />
          <button type="submit" class="pill-btn primary-filled">Connect Key</button>
        </form>
      </details>
    `;
    bindApiKeyForm(q);
    return;
  }

  const fullCnt = Array.isArray(state.fullSearchResults) ? state.fullSearchResults.length : 0;
  const prevCnt = Array.isArray(state.previewSearchResults) ? state.previewSearchResults.length : 0;
  const songsCnt = prevCnt + fullCnt;
  const albCnt = Array.isArray(state.albumSearchResults) ? state.albumSearchResults.length : 0;
  const ytAudioCnt = Array.isArray(state.ytAudioResults) ? state.ytAudioResults.length : 0;
  const ytVideoCnt = Array.isArray(state.ytVideoResults) ? state.ytVideoResults.length : 0;
  const ytEnabled = Boolean(state.ytSearchConfigured || state.ytSessionKey);

  let noteHtml = '';
  if (state.ytSearchBusy) {
    noteHtml = `<p class="yt-search-panel-sub">Finding songs, official audio &amp; full-length streams for "${escapeHtml(q)}"…</p>`;
  } else if ((state.searchTab === 'yt-audio' || state.searchTab === 'yt-video') && !ytEnabled) {
    noteHtml = `
      <details class="yt-guide" open>
        <summary>Connect a free YouTube Data API v3 key to search full YouTube audio &amp; videos:</summary>
        <ol>
          <li>Enable <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com?utm_source=antigravity" target="_blank" rel="noopener noreferrer">YouTube Data API v3</a> in Google Cloud Console (free quota).</li>
          <li>Create an API key under <strong>APIs &amp; Services → Credentials</strong>.</li>
          <li>Paste it below to stream full songs directly inside Opal.</li>
        </ol>
        <form id="yt-api-key-form" class="yt-key-form" style="margin-top:10px">
          <input id="yt-api-key-input" type="password" placeholder="Paste YouTube Data API v3 key…" value="${escapeHtml(state.ytSessionKey)}" aria-label="YouTube Data API v3 key" />
          <button type="submit" class="pill-btn primary-filled">Connect &amp; Search</button>
        </form>
      </details>
    `;
  } else if (state.searchTab === 'songs') {
    noteHtml = `<p class="yt-search-panel-sub">Click any song to stream the <strong>Full Song</strong> right inside Opal in glowing RGB Audio Mode (no 30-second cutoff!).</p>`;
  } else if (state.searchTab === 'albums') {
    noteHtml = `<p class="yt-search-panel-sub">Tap any album cover to explore the full tracklist, play the album, or queue every song.</p>`;
  } else if (state.searchTab === 'yt-audio') {
    noteHtml = `<p class="yt-search-panel-sub">${state.ytSearchError ? escapeHtml(state.ytSearchError) : 'Official audio, Topic tracks &amp; lyric songs — plays in Audio Mode with 3D album art.'}</p>`;
    if (state.ytSearchError) {
      noteHtml += `
        <details class="yt-guide" style="margin-top:8px">
          <summary>Use a personal YouTube API key for this tab (optional)</summary>
          <form id="yt-api-key-form" class="yt-key-form" style="margin-top:8px">
            <input id="yt-api-key-input" type="password" placeholder="Paste YouTube Data API v3 key…" value="${escapeHtml(state.ytSessionKey)}" aria-label="YouTube Data API v3 key" />
            <button type="submit" class="pill-btn primary-filled">Apply Key</button>
          </form>
        </details>
      `;
    }
  } else if (state.searchTab === 'yt-video') {
    noteHtml = `<p class="yt-search-panel-sub">${state.ytSearchError ? escapeHtml(state.ytSearchError) : 'Music videos &amp; live performances playing in Video Mode.'}</p>`;
  }

  const refineBtn = (state.searchTab === 'yt-audio' && ytEnabled && !state.ytAudioRefined && !state.ytSearchBusy)
    ? `<button type="button" id="refine-audio-btn" class="pill-btn primary-tonal">Official Audio Only</button>`
    : '';

  panel.innerHTML = `
    <div class="yt-search-panel-row">
      <div>
        <p class="yt-search-panel-title">Results for "${escapeHtml(q)}"</p>
        <div class="search-source-tabs" style="margin-top:8px">
          <button type="button" class="search-src-btn${state.searchTab === 'songs' ? ' active' : ''}" data-src-tab="songs">Songs (${songsCnt})</button>
          <button type="button" class="search-src-btn${state.searchTab === 'albums' ? ' active' : ''}" data-src-tab="albums">Albums (${albCnt})</button>
          <button type="button" class="search-src-btn${state.searchTab === 'yt-audio' ? ' active' : ''}" data-src-tab="yt-audio">Full Audio YT${ytEnabled ? ` (${ytAudioCnt})` : ''}</button>
          <button type="button" class="search-src-btn${state.searchTab === 'yt-video' ? ' active' : ''}" data-src-tab="yt-video">Music Videos${ytEnabled ? ` (${ytVideoCnt})` : ''}</button>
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
  bindApiKeyForm(q);
}

function bindApiKeyForm(q) {
  $('yt-api-key-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = $('yt-api-key-input').value.trim();
    if (!key) return;
    state.ytSessionKey = key;
    state.ytQuotaExhausted = false;
    state.ytSearchError = '';
    resetQuotaFlag();
    sessionStorage.setItem('opal_yt_api_key', key);
    updateQuotaBanner();
    state.searchTab = 'yt-audio';
    toast('Connected personal YouTube key for this tab!');
    if (q) await runMusicSearch(q);
    else renderYouTubeSearchPanel();
  });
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
  { name: 'Indian Hip-Hop (DHH)', sub: 'Seedhe Maut · KR$NA · DIVINE', query: 'Seedhe Maut KR$NA DIVINE Raftaar', grad: 'linear-gradient(135deg,#f97316cc,#dc2626bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'South Asian Bars', sub: 'Talha Anjum · Hanumankind', query: 'Talha Anjum Hanumankind Prabh Deep Ikka', grad: 'linear-gradient(135deg,#1e1b4bcc,#be123cbb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg'] },
  { name: 'South India Hits', sub: 'Anirudh · Rahman · Sid', query: 'Anirudh Ravichander A.R. Rahman Sid Sriram', grad: 'linear-gradient(135deg,#059669cc,#0ea5e9bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg'] },
  { name: 'Desi Pop & Urban', sub: 'King · Badshah · Punjabi pop', query: 'King Badshah Guru Randhawa Yo Yo Honey Singh', grad: 'linear-gradient(135deg,#d946efcc,#f97316bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg'] },
  { name: 'Afrobeats Heat', sub: 'Burna Boy · Rema · Tems', query: 'Burna Boy Rema Tems Wizkid', grad: 'linear-gradient(135deg,#16a34acc,#eab308bb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Latin Fuego', sub: 'Bad Bunny · Feid · Karol G', query: 'Bad Bunny Feid Karol G Peso Pluma', grad: 'linear-gradient(135deg,#e11d48cc,#f59e0bbb)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/ff/f0/c1/fff0c13f-20a9-aa27-db6b-87cc059db07e/195497762934_Cover.jpg/1200x1200bb.jpg'] },
  { name: 'Bollywood Hits', sub: 'Hindi top charts', query: 'Bollywood Hits Arijit Singh Pritam', grad: 'linear-gradient(135deg,#e11d48cc,#f97316aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg'] },
  { name: 'Punjabi Beats', sub: 'Pop & bhangra', query: 'AP Dhillon Diljit Dosanjh Karan Aujla', grad: 'linear-gradient(135deg,#f59e0bcc,#ef4444aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music122/v4/67/37/31/67373108-1018-da3f-7220-4515137e5e5e/859766525070_cover.jpg/1200x1200bb.jpg'] },
  { name: 'Global Pop', sub: 'Today’s icons', query: 'The Weeknd Taylor Swift Dua Lipa', grad: 'linear-gradient(135deg,#0ea5e9cc,#6366f1aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/61/e7/3f/61e73f94-018d-5f50-50ec-8521952bc72e/20UM1IM11629.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/6f/bc/e6/6fbce6c4-c38c-72d8-4fd0-66cfff32f679/20UMGIM12176.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Hip-Hop & Rap', sub: 'Heavy bars & bass', query: 'Drake Kendrick Lamar Travis Scott', grad: 'linear-gradient(135deg,#1e293bcc,#7c3aedaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/94/28/36/94283609-93bb-db1c-e997-44e82c157e90/00602567261216.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Lo-Fi Study', sub: 'Beats to focus', query: 'lofi chill beats instrumental study', grad: 'linear-gradient(135deg,#312e81cc,#0f766eaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/81/92/29/81922931-16a5-01ef-4d44-5e6846f77ca7/509.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/62/e8/4d/62e84d50-9a48-8bc0-1703-878df3ec1b19/7316475639892.jpg/1200x1200bb.jpg'] },
  { name: 'K-Pop Waves', sub: 'Seoul chart toppers', query: 'BTS Jungkook NewJeans BLACKPINK', grad: 'linear-gradient(135deg,#9333eacc,#ec4899aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/ff/f0/c1/fff0c13f-20a9-aa27-db6b-87cc059db07e/195497762934_Cover.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/2b/f6/82/2bf682ab-f6c5-a82e-d204-306faede272e/198704579318_Cover.jpg/1200x1200bb.jpg'] },
  { name: 'EDM & Synth', sub: 'Festival energy', query: 'Daft Punk Fred Again Calvin Harris', grad: 'linear-gradient(135deg,#06b6d4cc,#2563ebaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg'] },
  { name: 'Deep House', sub: 'Late-night groove', query: 'deep house sunset electronic mix', grad: 'linear-gradient(135deg,#0d9488cc,#4f46e5aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/aa/5f/d8/aa5fd889-4c2e-7e24-e8b2-428beaf9d4fe/SWEATA009.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music71/v4/54/5b/1a/545b1a04-bb8b-1dc3-66e7-a53bd8299fdf/SWEATDS240.jpg/1200x1200bb.jpg'] },
  { name: 'Indie Acoustic', sub: 'Warm guitars', query: 'indie acoustic folk singer songwriter', grad: 'linear-gradient(135deg,#059669cc,#65a30daa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/74/c7/15/74c71511-66be-4139-72a5-f5491ba8ec19/067003435659.png/1200x1200bb.jpg'] },
  { name: '90s & Retro', sub: 'Golden throwbacks', query: '90s classic hits throwback pop', grad: 'linear-gradient(135deg,#be123ccc,#8b5cf6aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/5f/6b/e9/5f6be919-1b9e-30ef-45b7-cc27fc428fd5/012414167224.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/59/00/53/59005338-772d-2dd7-e2ff-674484629337/012414158925.jpg/1200x1200bb.jpg'] },
  { name: 'Workout Energy', sub: 'High BPM drive', query: 'workout gym hype electronic rap', grad: 'linear-gradient(135deg,#dc2626cc,#ea580caa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music118/v4/dd/5c/e6/dd5ce621-f7d2-f767-7a08-e7a7eaa7870b/00602537526994.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/c9/02/cd/c902cdef-e179-5b70-8142-112a2abe7f27/22UMGIM49875.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Late Night Chill', sub: 'R&B & ambient', query: 'SZA Frank Ocean Daniel Caesar chill', grad: 'linear-gradient(135deg,#1d4ed8cc,#0f172aaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/bb/45/68/bb4568f3-68cd-619d-fbcb-4e179916545d/BlondCover-Final.jpg/1200x1200bb.jpg'] },
  { name: 'Classical Piano', sub: 'Timeless focus', query: 'classical piano ludovico einaudi chopin', grad: 'linear-gradient(135deg,#475569cc,#0f766eaa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/6c/6b/73/6c6b7371-a7d3-10bd-090b-e4ec8ef33509/00602547809322.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/fd/27/6b/fd276bd8-ce50-3864-22a9-5851c55594a5/15UMGIM36795.rgb.jpg/1200x1200bb.jpg'] },
  { name: 'Jazz Cafe', sub: 'Smooth sax & coffee', query: 'smooth jazz cafe instrumental', grad: 'linear-gradient(135deg,#78350fcc,#b45309aa)', covers: ['https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/cf/15/ae/cf15aede-8964-61f7-8e29-211379f29965/07UMGIM00824.rgb.jpg/1200x1200bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/b0/b5/b4/b0b5b462-99cf-d15c-e026-e6fabe5816fa/09CMGIM01568.rgb.jpg/1200x1200bb.jpg'] },
];

function renderGenrePlaylists() {
  const wrap = $('genre-playlists-wrap');
  const strip = $('genre-playlists-strip');
  if (!wrap || !strip) return;
  const show = !state.searchQuery.trim() && (state.activeView === 'listen' || state.activeView === 'trending');
  wrap.classList.toggle('hidden', !show);
  if (!show || strip.childElementCount > 0) return;
  strip.innerHTML = TOP_GENRE_PLAYLISTS.map((pl, idx) => {
    const mainCover = upgradeArtUrl(pl.covers[0]) || '/assets/ocean-glass.jpg';
    const subCover = upgradeArtUrl(pl.covers[1]) || '';
    return `
      <button type="button" class="genre-pl-card" data-gpl="${idx}" style="background:${pl.grad};--i:${Math.min(idx, 12)}">
        <img class="gpl-bg-art" src="${escapeHtml(mainCover)}" alt="" aria-hidden="true" loading="lazy" />
        <div class="gpl-veil" style="background:${pl.grad}" aria-hidden="true"></div>
        <div class="gpl-bubbles" aria-hidden="true">
          <span class="gpl-orb main"><img src="${escapeHtml(mainCover)}" alt="" loading="lazy" /></span>
          ${subCover ? `<span class="gpl-orb sub"><img src="${escapeHtml(subCover)}" alt="" loading="lazy" /></span>` : ''}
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
      $('yt-url-input').value = pl.query;
      toast(`Loading ${pl.name}…`);
      runMusicSearch(pl.query, { focusTop: true });
    });
  });
}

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
    const c1 = (pl.covers && pl.covers[0]) || '/assets/ocean-glass.jpg';
    const c2 = (pl.covers && pl.covers[1]) || '';
    return `
      <button type="button" class="editorial-card" data-ed-idx="${idx}" style="background:${escapeHtml(pl.gradient || 'linear-gradient(135deg,#0ea5e9,#8b5cf6)')};--i:${Math.min(idx, 14)}">
        <img class="ed-bg-blur" src="${escapeHtml(c1)}" alt="" aria-hidden="true" loading="lazy" />
        <div class="ed-veil" style="background:${escapeHtml(pl.gradient || '')}" aria-hidden="true"></div>
        <div class="ed-top">
          <span class="ed-eyebrow">${escapeHtml(pl.curator || 'Opal Editorial')}</span>
          <span class="ed-mood-chip">${escapeHtml(pl.mood || 'Curated')}</span>
        </div>
        <div class="ed-collage" aria-hidden="true">
          <img class="ed-orb main" src="${escapeHtml(c1)}" alt="" loading="lazy" />
          ${c2 ? `<img class="ed-orb sub" src="${escapeHtml(c2)}" alt="" loading="lazy" />` : ''}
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
      </div>
    </div>
  `;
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
        if (tr.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) playFullSongForPreview(tr);
        else playTrack(tr, { startAt: 0, autoPlay: true });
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
  }
  // 2. Fill remaining orbs with Latest Releases, search art & charts
  (state.latestAlbums || []).forEach((a) => push(a?.cover, false));
  (state.albumSearchResults || []).forEach((a) => push(a?.cover, false));
  (state.previewSearchResults || []).forEach((t) => push(t?.cover, false));
  (state.fullSearchResults || []).forEach((t) => push(t?.cover, false));
  state.trendingAlbums.forEach((a) => push(a?.cover, false));
  state.trendingTracks.forEach((t) => push(t?.cover, false));
  STUDIO_TRACKS.forEach((t) => push(t?.cover, false));

  const rot = Math.max(0, Number(state.bubbleCycleOffset) || 0);
  const rotatedOthers = otherPool.length > 1
    ? otherPool.slice(rot % otherPool.length).concat(otherPool.slice(0, rot % otherPool.length))
    : otherPool;
  // Gently cycle secondary artist bubbles while keeping the playing track cover prominent
  const heroArt = artistPool.slice(0, 1);
  const restArt = artistPool.slice(1);
  const rotatedRestArt = restArt.length > 1
    ? restArt.slice(rot % restArt.length).concat(restArt.slice(0, rot % restArt.length))
    : restArt;
  return [...heroArt, ...rotatedRestArt, ...rotatedOthers].slice(0, ART_TILE_LAYOUT.length);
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

    const playBtn = $('album-play-all-btn');
    const queueBtn = $('album-queue-all-btn');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.addEventListener('click', () => {
        playTrack(tracks[0], { startAt: 0, autoPlay: true, keepQueue: true });
        if (tracks.length > 1) {
          state.queueUserEdited = true;
          state.localQueue = [...tracks.slice(1), ...state.localQueue.filter((q) => !tracks.some((t) => t.trackKey === q.trackKey))];
          renderQueue();
        }
        toast(`Playing ${album.title} · queued ${tracks.length - 1} more`);
        $('album-modal').classList.add('hidden');
      });
    }
    if (queueBtn) {
      queueBtn.disabled = false;
      queueBtn.addEventListener('click', () => {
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
          playFullSongForPreview(tr);
          $('album-modal').classList.add('hidden');
          return;
        }
        if (e.target.closest('[data-alb-q]')) {
          e.stopPropagation();
          enqueueTrack(tr);
          return;
        }
        if (tr.source === 'preview' && (state.ytSearchConfigured || state.ytSessionKey)) {
          playFullSongForPreview(tr);
        } else {
          playTrack(tr, { startAt: 0, autoPlay: true });
        }
        $('album-modal').classList.add('hidden');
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
    const albList = (q && Array.isArray(state.albumSearchResults))
      ? state.albumSearchResults
      : state.trendingAlbums;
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
        <p style="margin:3px 0 0;font-size:12.5px;color:var(--text-secondary)">All MP3, FLAC, WAV, Opus, M4A &amp; OGG songs you upload stay saved right here automatically — even after refreshing or reopening the app.</p>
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
  } else if (state.activeView === 'flac') {
    state.lastFullList = [];
    state.lastVisibleTracks = [];
    renderPaginationBar(0, 1, false);
    renderFlacShowcase(grid);
    return;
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
      } else if (state.filter === 'flac') {
        renderFlacShowcase(grid);
        return;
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
          <button type="button" class="icon-btn subtle" data-act="download" title="Download options" aria-label="Download options">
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
      track.source === 'stream' ? (track.isDownloadable ? 'Full · Free' : 'Full Track') :
      track.source === 'preview' ? ((state.ytSearchConfigured || state.ytSessionKey) ? 'Full Song' : '30s Preview') :
      track.source === 'youtube' ? (track.isLive ? 'Live Radio' : (track.isTopic ? 'Original Audio' : (track.isOriginalOfficial ? 'Official' : (track.isAudioTrack ? 'Audio · YT' : 'Video')))) :
      'My File';
    const dlBadge = (track.source === 'stream' && track.isDownloadable)
      ? `<span class="card-dl-badge">Direct .MP3</span>`
      : (track.source === 'studio' ? `<span class="card-dl-badge">.WAV / .MP4</span>` : '');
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
          <button type="button" class="icon-btn subtle" data-act="download" title="Download options" aria-label="Download options">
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
  const now = Date.now();

  if (sc === 0) {
    if (seedArtist && seedArtist.length > 2 && aKey.includes(seedArtist)) sc += 22;
    if (seedGenre && seedGenre.length > 2 && gKey === seedGenre) sc += 11;
    if (track?.source === 'stream') sc += track?.isDownloadable ? 7 : 3;
  }

  if (aKey && tCtx.likedArtists.has(aKey)) sc += 14;
  if (gKey && tCtx.likedGenres.has(gKey)) sc += 8;

  const artistPlays = Number(tCtx.taste.artists?.[aKey]) || 0;
  const genrePlays = Number(tCtx.taste.genres?.[gKey]) || 0;
  sc += Math.min(12, artistPlays * 2.5);
  sc += Math.min(7, genrePlays * 1.5);

  const skipEntry = tCtx.taste.skips?.[track?.trackKey];
  if (skipEntry && now - (skipEntry.at || 0) < 24 * 60 * 60 * 1000) sc -= 45;

  const artistRecentlySkipped = Object.values(tCtx.taste.skips || {}).some(
    (e) => e && e.artist === aKey && now - (e.at || 0) < 2 * 60 * 60 * 1000
  );
  if (artistRecentlySkipped && aKey !== seedArtist) sc -= 10;

  if (tCtx.recentSet.has(track?.trackKey)) sc -= 26;
  if (track?.cover && track.cover.includes('1200x1200')) sc += 3;
  return sc;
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
      if (t.isAudioTrack || t.isTopic || t.isOriginalOfficial) sc += 5;
      sc += Math.random() * 6;
      return sc;
    };

    const gatherLocal = () => {
      const seen = new Set(existingKeys);
      const pool = [];
      [...getAllCachedYtTracks(), ...STUDIO_TRACKS].forEach((t) => {
        if (!t || (t.source !== 'youtube' && t.source !== 'studio')) return;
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
      genre: seed.genre || '',
      album: seed.album || '',
      year: String(seed.releaseYear || ''),
      exclude: seed.trackKey || '',
    });
    const res = await fetch(`/api/related?${qs.toString()}`);
    const data = res.ok ? await res.json() : { tracks: [] };
    let fresh = (Array.isArray(data?.tracks) ? data.tracks : [])
      .filter((t) => t && t.trackKey && !existing.has(t.trackKey))
      .slice(0, 5)
      .map((t, i) => assignThemeSeed({ ...t, isRelated: true, reason: t.reason || 'Similar' }, i));
    if (fresh.length < 5) {
      const extra = antiClumpShuffle(getRandomDiscoveryPool(new Set([...existing, ...fresh.map((f) => f.trackKey)])))
        .slice(0, 5 - fresh.length)
        .map((t) => ({ ...t, isRelated: true, reason: 'Random Pick' }));
      fresh = [...fresh, ...extra];
    }
    if (!fresh.length) {
      toast('You already have tons of similar songs queued!');
      return;
    }
    const pinnedCount = state.localQueue.filter((q) => q && q.userPinned).length;
    state.localQueue.splice(pinnedCount, 0, ...fresh);
    state.localQueue = state.localQueue.slice(0, 60);
    renderQueue();
    toast(`Added ${fresh.length} song${fresh.length === 1 ? '' : 's'} like "${seed.title}"!`);
  } catch {
    toast('Could not load more similar tracks right now.');
  }
}

async function populateRelatedQueue(track, { appendOnly = false } = {}) {
  if (!track || state.partyRoom) return;
  const seq = ++state.relatedQueueSeq;
  const artistShort = String(track.artist || 'Music').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim().slice(0, 22) || 'Music';
  state.relatedLabel = `${artistShort} + Random`;

  // Keep user-pinned tracks at the very top of Up Next.
  const pinned = state.localQueue.filter((q) => q && q.userPinned && q.trackKey !== track.trackKey);
  const seenKeys = new Set([track.trackKey, ...pinned.map((q) => q.trackKey)]);

  const pushDedup = (target, item, markRelated = true) => {
    if (!item || !item.trackKey || seenKeys.has(item.trackKey)) return;
    seenKeys.add(item.trackKey);
    target.push(markRelated ? { ...item, isRelated: true } : item);
  };

  // Instant 0ms pass: related local tracks FIRST + shuffled random discovery across the whole catalog!
  if (!appendOnly) {
    const artistTok = artistShort.toLowerCase();
    const genreTok = String(track.genre || '').toLowerCase();
    const localPool = getRandomDiscoveryPool(new Set([track.trackKey, ...pinned.map((q) => q.trackKey)]));
    const instant = [];
    localPool
      .filter((t) => artistTok.length > 2 && String(t.artist || '').toLowerCase().includes(artistTok))
      .forEach((t) => pushDedup(instant, { ...t, reason: 'Same Artist' }));
    localPool
      .filter((t) => genreTok.length > 2 && String(t.genre || '').toLowerCase() === genreTok)
      .forEach((t) => pushDedup(instant, { ...t, reason: 'Similar Vibe' }));
    const rankedInstant = diversifyClientQueue(instant, track, 22);
    const usedInstant = new Set([track.trackKey, ...pinned.map((q) => q.trackKey), ...rankedInstant.map((q) => q.trackKey)]);
    const randomFill = antiClumpShuffle(localPool.filter((t) => !usedInstant.has(t.trackKey)))
      .slice(0, Math.max(0, 50 - pinned.length - rankedInstant.length))
      .map((t) => ({ ...t, isRelated: true, reason: 'Random Pick' }));
    state.localQueue = [...pinned, ...rankedInstant, ...randomFill].slice(0, 50);
    renderQueue();
  }

  // Live smart related fetch (zero YouTube quota) blended with shuffled random discovery up to 50 tracks.
  try {
    const qs = new URLSearchParams({
      title: track.title || '',
      artist: track.artist || '',
      genre: track.genre || '',
      album: track.album || '',
      year: String(track.releaseYear || ''),
      exclude: track.trackKey || '',
    });
    const res = await fetch(`/api/related?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (seq !== state.relatedQueueSeq || state.partyRoom || !state.autoRelatedQueue) return;

    const liveTracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed({ ...t, isRelated: true }, i));
    const ytSamePool = (state.ytAudioResults || []).filter((t) => {
      if (!t || t.trackKey === track.trackKey) return false;
      const a = String(t.artist || '').toLowerCase();
      return artistShort.length > 2 && a.includes(artistShort.toLowerCase());
    });

    const currentPinned = state.localQueue.filter((q) => q && q.userPinned && q.trackKey !== track.trackKey);
    const mergedSeen = new Set([track.trackKey, ...currentPinned.map((q) => q.trackKey)]);
    const relatedPool = [];
    const addCand = (item) => {
      if (!item || !item.trackKey || mergedSeen.has(item.trackKey)) return;
      mergedSeen.add(item.trackKey);
      relatedPool.push(item);
    };

    if (appendOnly) {
      state.localQueue.filter((q) => q && !q.userPinned).forEach(addCand);
    }
    ytSamePool.slice(0, 6).forEach((t) => addCand({ ...t, isRelated: true, reason: t.reason || 'Official YT' }));
    liveTracks.forEach(addCand);

    const maxRelated = appendOnly ? 32 : 24;
    const rankedRelated = diversifyClientQueue(relatedPool, track, Math.min(maxRelated, Math.max(0, 50 - currentPinned.length)));
    const usedKeys = new Set([track.trackKey, ...currentPinned.map((q) => q.trackKey), ...rankedRelated.map((q) => q.trackKey)]);
    const randomNeed = Math.max(0, 50 - currentPinned.length - rankedRelated.length);
    const randomDiscovery = antiClumpShuffle(getRandomDiscoveryPool(usedKeys))
      .slice(0, randomNeed)
      .map((t) => ({ ...t, isRelated: true, reason: 'Random Pick' }));

    state.localQueue = [...currentPinned, ...rankedRelated, ...randomDiscovery].slice(0, 50);
    state.relatedLabel = data?.peers?.[0] ? `${artistShort} Radio + Random` : `${artistShort} + Random`;
    if (Array.isArray(data?.albums) && data.albums.length > 0) {
      state.currentArtistAlbums = data.albums;
      renderArtworkBackdrop();
    }
    renderQueue();
    const auraB = $('hero-aura-b');
    if (auraB && state.localQueue[0]) auraB.src = safeCover(state.localQueue[0]);
  } catch {
    // Keep instant related + random queue on network hiccup.
  }
}

async function loadArtistAlbumsBackdrop(track) {
  if (!track || !track.artist) return;
  try {
    const qs = new URLSearchParams({
      title: track.title || '',
      artist: track.artist || '',
      genre: track.genre || '',
      album: track.album || '',
    });
    const res = await fetch(`/api/related?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (state.currentTrack?.trackKey === track.trackKey && Array.isArray(data?.albums) && data.albums.length > 0) {
      state.currentArtistAlbums = data.albums;
      renderArtworkBackdrop();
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
        <button type="button" id="lib-open-flac" class="pill-btn glass-chip">
          <span class="material-symbols-rounded">sparkles</span>
          <span>Browse FLAC</span>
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
      <p style="margin:0;font-size:13.5px">No playlists yet — type a name above and tap <strong>Create</strong>, or click the playlist icon on any song or FLAC album.</p>
    </div>`;
  } else {
    html += `<div class="user-pl-grid">
      ${allPlaylists.map((pl) => {
        const tracks = pl.tracks || [];
        const cnt = tracks.length;
        const c1 = tracks[0] ? safeCover(tracks[0]) : '/assets/ocean-glass.jpg';
        const c2 = tracks[1] ? safeCover(tracks[1]) : '';
        const hasFlac = tracks.some((t) => t.isFlac);
        const grad = pl.gradient || PLAYLIST_GRADIENTS[0];
        const keyAttr = pl.local ? `data-lpl-open="${escapeHtml(pl.id)}"` : `data-cpl-open="${escapeHtml(pl.id)}"`;
        return `
        <article class="user-pl-card" style="background:${escapeHtml(grad)}" ${keyAttr}>
          <div class="upl-top">
            <span class="ed-eyebrow">${pl.local ? 'DEVICE' : 'CLOUD'}${hasFlac ? ' · FLAC' : ''}</span>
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
  $('lib-open-flac')?.addEventListener('click', () => setView('flac'));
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
    const isFlac = Boolean(track.isFlac && track.streamUrl && track.streamUrl.startsWith('https://'));
    const audId = String(track.id || '').replace(/^aud-/, '');
    const dlUrl = isFlac
      ? track.streamUrl
      : `/api/audius-download?id=${encodeURIComponent(audId)}&name=${encodeURIComponent(track.title || 'opal-track')}`;
    const artDlUrl = `/api/artwork-download?url=${encodeURIComponent(safeCover(track))}&name=${encodeURIComponent(track.title || 'cover')}`;
    body.innerHTML = `
      <div class="modal-note">
        <strong>${escapeHtml(track.title)}</strong> ${isFlac
          ? `is a <strong>free legal lossless ${escapeHtml(track.formatLabel || 'FLAC')}</strong> recording${track.sizeMb ? ` (${track.sizeMb} MB)` : ''} from Internet Archive (${escapeHtml(track.artist)}).`
          : `streams free in full length (${escapeHtml(track.artist)}). ${track.isDownloadable
              ? 'Direct offline <strong>.MP3</strong> downloads are enabled by the artist!'
              : 'This artist enables streaming only (HD cover art &amp; playlist link export available below).'}`}
      </div>
      <div class="modal-actions">
        ${track.isDownloadable ? `<a href="${dlUrl}" ${isFlac ? 'download target="_blank" rel="noopener noreferrer"' : ''} class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">download</span>
          <span>${isFlac ? `Download Lossless .FLAC${track.sizeMb ? ` (${track.sizeMb} MB)` : ''}` : 'Download Full Song (.MP3)'}</span>
        </a>` : ''}
        ${safeCover(track).startsWith('https://') ? `<a href="${artDlUrl}" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">image</span>
          <span>Download HD Cover Artwork (.JPG)</span>
        </a>` : ''}
        <button type="button" id="jump-studio-wav" class="pill-btn primary-tonal full-width">
          <span class="material-symbols-rounded">movie</span>
          <span>Make Music Video &amp; .WAV/.AIFF Masters</span>
        </button>
      </div>
    `;
    $('jump-studio-wav').addEventListener('click', () => {
      $('download-modal').classList.add('hidden');
      setView('listen');
      state.filter = 'downloadable';
      document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'downloadable'));
      renderAlbumsShowcase();
      renderTrackGrid();
    });
  } else if (track.source === 'preview') {
    const artDlUrl = `/api/artwork-download?url=${encodeURIComponent(safeCover(track))}&name=${encodeURIComponent(track.title || 'cover')}`;
    body.innerHTML = `
      <div class="modal-note">
        Direct MP3/MP4 ripping of copyrighted catalog songs isn’t permitted here. You can play the <strong>Full Song</strong> inside Opal, download the <strong>1200×1200 HD cover artwork</strong>, or open <strong>Downloadable</strong> tracks for real <strong>.WAV, .AIFF, .M4A/.WEBM, .MP3 &amp; Music Video (.MP4/.WEBM)</strong> exports!
      </div>
      <div class="modal-actions">
        <button type="button" id="dl-play-full" class="pill-btn primary-filled full-width">
          <span class="material-symbols-rounded">play_circle</span>
          <span>Play Full Song Inside Opal</span>
        </button>
        ${safeCover(track).startsWith('https://') ? `<a href="${artDlUrl}" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">image</span>
          <span>Download HD Artwork (.JPG · 1200px)</span>
        </a>` : ''}
        <button type="button" id="dl-play-30s" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">music_note</span>
          <span>Play 30s Lock-Screen Clip</span>
        </button>
        <button type="button" id="jump-studio-wav" class="pill-btn primary-tonal full-width">
          <span class="material-symbols-rounded">movie</span>
          <span>Open Video &amp; Multi-Format Downloads</span>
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
    $('jump-studio-wav').addEventListener('click', () => {
      $('download-modal').classList.add('hidden');
      setView('listen');
      state.filter = 'downloadable';
      document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'downloadable'));
      renderAlbumsShowcase();
      renderTrackGrid();
    });
  } else {
    const ytUrl = `https://www.youtube.com/watch?v=${track.youtubeId}`;
    const ytMusicUrl = `https://music.youtube.com/watch?v=${track.youtubeId}`;
    const artDlUrl = `/api/artwork-download?url=${encodeURIComponent(safeCover(track))}&name=${encodeURIComponent(track.title || 'cover')}`;
    body.innerHTML = `
      <div class="modal-note">
        Direct MP4/MP3 ripping of YouTube videos isn’t permitted under YouTube’s Terms of Service. Use official offline playback below, save the <strong>.M3U playlist</strong> / <strong>HD artwork</strong>, or open <strong>Downloadable</strong> to export real <strong>.MP4/.WEBM videos &amp; .WAV/.AIFF/.M4A/.MP3 audio</strong>!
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
        ${safeCover(track).startsWith('https://') ? `<a href="${artDlUrl}" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">image</span>
          <span>Download HD Cover Artwork (.JPG)</span>
        </a>` : ''}
        <button type="button" id="dl-copy-link" class="pill-btn glass-chip full-width">
          <span class="material-symbols-rounded">link</span>
          <span>Copy Direct Song Link</span>
        </button>
        <button type="button" id="jump-studio-wav" class="pill-btn primary-tonal full-width">
          <span class="material-symbols-rounded">movie</span>
          <span>Open Video &amp; Multi-Format Downloads</span>
        </button>
      </div>
    `;
    $('dl-yt-m3u').addEventListener('click', () => exportTracksAsM3U(track.title, [track]));
    $('dl-copy-link').addEventListener('click', () => {
      navigator.clipboard?.writeText(ytUrl);
      toast('Copied song link!');
    });
    $('jump-studio-wav').addEventListener('click', () => {
      $('download-modal').classList.add('hidden');
      setView('listen');
      state.filter = 'downloadable';
      document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'downloadable'));
      renderAlbumsShowcase();
      renderTrackGrid();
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
    isFlac: Boolean(track.isFlac),
    is24Bit: Boolean(track.is24Bit),
    bitrateKbps: Number(track.bitrateKbps) || 0,
    sizeMb: Number(track.sizeMb) || 0,
    isDownloadable: Boolean(track.isDownloadable),
    formatLabel: track.formatLabel || '',
    seedHex: track.seedHex || '#00838F',
  };
}

function createLocalPlaylist(name, initialTracks = [], gradient = '') {
  const cleanName = String(name || '').trim().slice(0, 60);
  if (!cleanName) return null;
  const arr = Array.isArray(initialTracks) ? initialTracks : (initialTracks ? [initialTracks] : []);
  const tracks = arr.map(sanitizeTrackForLocalPl).filter(Boolean);
  const pl = {
    id: `lpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    gradient: gradient || PLAYLIST_GRADIENTS[state.localPlaylists.length % PLAYLIST_GRADIENTS.length],
    tracks,
    local: true,
    createdAtMs: Date.now(),
  };
  saveLocalPlaylists([pl, ...state.localPlaylists]);
  if (state.activeView === 'library') renderLibraryView();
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
    : `<p style="padding:24px;text-align:center;color:var(--text-muted)">Empty playlist yet — click the playlist icon on any song, album, or FLAC track to add it here.</p>`;

  $('album-modal').classList.remove('hidden');
  $('upl-play-btn')?.addEventListener('click', () => {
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
    state.queueUserEdited = true;
    state.relatedLabel = `${pl.name.slice(0, 18)} Shuffle`;
    state.localQueue = shuf.slice(1, 51);
    renderQueue();
    playTrack(shuf[0], { keepQueue: true });
    $('album-modal').classList.add('hidden');
    toast(`Shuffling "${pl.name}"`);
  });
  $('upl-queue-btn')?.addEventListener('click', () => {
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
        playTrack(tracks[idx]);
        $('album-modal').classList.add('hidden');
      }
    });
  });
}

async function openPlaylistModal(track) {
  if (!track) return;
  const body = $('playlist-modal-body');
  const canCloud = Boolean(state.user && (track.source === 'youtube' || track.source === 'studio'));
  let selectedGrad = PLAYLIST_GRADIENTS[state.localPlaylists.length % PLAYLIST_GRADIENTS.length];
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
            <span>${escapeHtml(p.name)}</span>
          </span>
          <span style="font-size:11.5px;color:var(--text-muted)">${(p.tracks || []).length} tracks · Device</span>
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
      <input id="modal-new-pl-name" type="text" placeholder="Create new playlist name…" maxlength="60" />
      <div class="pl-grad-swatches" role="group" aria-label="Playlist cover style">
        ${PLAYLIST_GRADIENTS.map((g, i) => `<button type="button" class="pl-grad-btn${i === 0 ? ' active' : ''}" data-pl-grad="${escapeHtml(g)}" style="background:${g}" aria-label="Cover style ${i + 1}"></button>`).join('')}
      </div>
      <button type="submit" class="pill-btn primary-filled full-width">
        <span class="material-symbols-rounded">add</span>
        <span>Create &amp; Add Track</span>
      </button>
    </form>
  `;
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
    if (canCloud) {
      await libraryManager.createPlaylist(nm, track).catch(() => createLocalPlaylist(nm, [track], selectedGrad));
    } else {
      createLocalPlaylist(nm, [track], selectedGrad);
    }
    toast(`Created "${nm}" & added song!`);
    $('playlist-modal').classList.add('hidden');
  });
  $('playlist-modal').classList.remove('hidden');
}

async function resolvePlayableYouTubeTrack(track) {
  if (!track) return null;
  if (track.source === 'youtube' || track.source === 'studio') return track;
  if (track.source === 'local') return null;

  const cached = state.fullSongCache.get(track.trackKey);
  if (cached) return cached;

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
    const hit = diskHit.results.find((r) => !r.isShort && !r.isNonMusicVideo) || diskHit.results[0];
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
    { audioBias: true, maxResults: 8, queryArtist: track.artist }
  );
  const hit = (ytRes.results || []).find((r) => !r.isShort && !r.isNonMusicVideo) || (ytRes.results || [])[0];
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
    isNonMusicVideo: Boolean(item.isNonMusicVideo),
    audioScore: Number(item.audioScore) || 0,
    duration: 0,
    isLive: Boolean(item.isLive),
    bpm: 92,
    seedHex: overrides.seedHex || preset.hex,
  };
}

function findInMemoryYtMatch(previewTrack) {
  const pool = state.ytSearchResults || [];
  if (!pool.length) return null;
  const norm = (str) => String(str || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();
  const titleWords = norm(previewTrack.title).split(/\s+/).filter((w) => w.length > 2);
  const artistWords = norm(previewTrack.artist).split(/\s+/).filter((w) => w.length > 2);
  if (!titleWords.length) return null;

  let best = null;
  let bestScore = -999;
  for (const item of pool) {
    if (item.isShort || item.isNonMusicVideo) continue;
    const hay = norm(`${item.title} ${item.artist}`);
    const titleHits = titleWords.filter((w) => hay.includes(w)).length;
    if (titleHits < Math.ceil(titleWords.length * 0.6)) continue;
    const artistHits = artistWords.filter((w) => hay.includes(w)).length;
    const score = titleHits * 3 + artistHits * 2 + (item.audioScore || 0);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 4 ? best : null;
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
  if (!fallbackOnly) {
    toast('Playing preview — connect a YouTube key to stream full songs.');
    playTrack(previewTrack, { startAt: 0, autoPlay: true, keepQueue });
  } else {
    toast(`Could not stream "${previewTrack.title}" — skipping to next track.`);
    playNext();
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

  setView('listen');
  renderGenreStrip();
  renderGenrePlaylists();
  renderYouTubeSearchPanel();
  renderTrackGrid();

  const musicTask = audioBias
    ? Promise.resolve(null)
    : fetch(`/api/music-search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => ({ fullTracks: [], previews: [] }));
  const ytTask = ytEnabled
    ? searchYouTubeCatalog(q, state.ytSessionKey, { audioBias, maxResults: 24, queryArtist: q }).catch((err) => {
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
    // Prefer Original Official Audio / Topic / VEVO first; keep lyrics/edits only when originals aren't present.
    const originalsFirst = mapped.filter((r) => !r.isShort && !r.isNonMusicVideo && !r.isLyricOrEdit);
    const audioList = (originalsFirst.length >= 4 ? originalsFirst : mapped.filter((r) => !r.isShort && !r.isNonMusicVideo));
    state.ytAudioResults = audioList.length ? audioList : mapped.filter((r) => !r.isShort);
    state.ytVideoResults = mapped;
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
        isFlac: Boolean(track.isFlac),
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
        genre: rec.genre || (rec.isFlac ? 'FLAC Lossless' : 'Local File'),
        title: rec.title || 'Uploaded Track',
        artist: rec.artist || 'On your device',
        album: rec.album || rec.fileExt || 'AUDIO',
        formatLabel: rec.formatLabel || rec.fileExt || 'AUDIO',
        fileExt: rec.fileExt || 'AUDIO',
        fileSizeBytes: Number(rec.fileSizeBytes) || rec.blob.size || 0,
        sizeMb: Number(rec.sizeMb) || 0,
        isFlac: Boolean(rec.isFlac),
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
    f.type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|webm|aiff)$/i.test(f.name)
  );
  if (files.length === 0) {
    toast('Unsupported file type. Use MP3, WAV, OGG, Opus, M4A/AAC, FLAC, WebM, or AIFF (DRM files cannot run in browsers).');
    return;
  }
  files.forEach((file, idx) => {
    const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 80);
    const preset = THEME_PRESETS[(state.localTracks.length + idx) % THEME_PRESETS.length];
    const ext = (file.name.split('.').pop() || file.type.split('/')[1] || 'AUDIO').toUpperCase().slice(0, 8);
    const isFlac = ext === 'FLAC' || /flac/i.test(file.type || '');
    const uniqueKey = `local-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
    const track = {
      id: uniqueKey,
      trackKey: uniqueKey,
      source: 'local',
      genre: isFlac ? 'FLAC Lossless' : 'Local File',
      title: cleanTitle || 'Local Audio',
      artist: 'On your device',
      album: ext,
      formatLabel: ext,
      fileExt: ext,
      fileSizeBytes: Number(file.size) || 0,
      sizeMb: file.size ? Math.round((file.size / (1024 * 1024)) * 10) / 10 : 0,
      isFlac,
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
function setView(view) {
  state.activeView = view;
  state.currentPage = 1;
  document.querySelectorAll('.nav-tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  document.querySelectorAll('.mobile-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.mobNav === view));
  const isLib = view === 'library';
  const isFlac = view === 'flac';
  const isFiles = view === 'myfiles';
  const isYt = view === 'youtube';

  // Jump straight to My Files, FLAC, YouTube, Top 100, Albums, Studio & Library by collapsing the hero player!
  const shouldFocusContent = view !== 'listen';
  setTabFocused(shouldFocusContent);
  if (!shouldFocusContent && !state.searchQuery.trim()) setSearchFocused(false);

  $('view-listen').classList.toggle('hidden', isLib);
  $('view-library').classList.toggle('hidden', !isLib);
  if (isFlac) {
    state.filter = 'flac';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'flac'));
    if (!state.flacPlaylists.length) loadFlacPlaylists();
    if (!state.flacAlbums.length && !state.flacLoading) loadFlacAlbums(state.flacQuery || '');
  } else if (isFiles) {
    state.filter = 'local';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'local'));
  } else if (isYt) {
    state.filter = 'youtube';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'youtube'));
  } else if (view === 'listen') {
    state.filter = 'all';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
  }
  renderGenreStrip();
  renderGenrePlaylists();
  renderTop100Header();
  renderEditorialPlaylists();
  renderYouTubeSearchPanel();
  renderArtistSpotlight();
  renderAlbumsShowcase();
  if (view === 'trending' && !state.top100Tracks.length && !state.top100Loading) {
    loadTop100(state.chartCountry);
  }
  const headingEl = $('shelf-heading');
  const subEl = $('shelf-sub');
  if (headingEl && subEl && !state.searchQuery.trim() && !isLib) {
    if (isFiles) {
      const totalMb = state.localTracks.reduce((acc, t) => acc + (Number(t.sizeMb) || 0), 0);
      headingEl.textContent = `My Uploaded Files (${state.localTracks.length})`;
      subEl.textContent = totalMb
        ? `${totalMb.toFixed(1)} MB saved persistently right here — stays available whenever you reopen Opal.`
        : 'Upload MP3, FLAC, WAV, M4A, Opus, or OGG files — they stay saved right here automatically.';
    } else if (isFlac) {
      headingEl.textContent = 'Lossless FLAC Hub';
      subEl.textContent = 'Browse, stream & download free legal 16/24-bit .FLAC concerts & albums with real kbps readouts.';
    } else if (view === 'trending') {
      headingEl.textContent = 'Top 100 Charts & Curated Playlists';
      subEl.textContent = 'Live ranked charts from India, USA, UK & Global — tap any song for full audio or queue all 100.';
    } else if (view === 'albums') {
      headingEl.textContent = 'Top Albums & Discographies';
      subEl.textContent = 'Tap any album bubble to open its full tracklist and high-res artwork.';
    } else if (isYt) {
      headingEl.textContent = 'YouTube Music & Live Radio';
      subEl.textContent = 'Switch between pure Audio mode and full Video stage anytime — tap any track to play.';
    } else if (view === 'studio') {
      headingEl.textContent = 'Opal Studio Masters (WAV)';
      subEl.textContent = 'Lossless 48 kHz live synthesis with instant .WAV, .AIFF & .MP4 visualizer exports.';
    } else {
      headingEl.textContent = 'Songs, Streams & YouTube Music';
      subEl.textContent = 'Play chart songs, free full-length streams, lossless FLAC, and YouTube official audio right here.';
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
      ? `Tuned to ${seeds.primary} · ${seeds.peer} · ${seeds.genre}`
      : 'Tuned to your current play, likes & peers';
  }
  if (chipsEl) {
    const tags = [
      seeds?.primary,
      seeds?.peer ? `Peer: ${seeds.peer}` : '',
      ...topArtists.slice(0, 2),
      ...topGenres.slice(0, 1),
    ].filter(Boolean);
    const unique = [...new Set(tags.map((s) => s.trim()))].slice(0, 4);
    chipsEl.innerHTML = unique.map((tag) => `<span class="taste-chip">${escapeHtml(tag)}</span>`).join('');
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
    return `
      <div class="rec-card" data-fy-idx="${idx}">
        <div class="rec-art-wrap">
          <img${isYtCrop ? ' class="yt-crop"' : ''} src="${escapeHtml(cov)}" alt="" loading="lazy" />
        </div>
        <div class="rec-meta">
          <p class="rec-title">${escapeHtml(t.title)}</p>
          <p class="rec-sub">${escapeHtml(t.artist)}${t.reason ? ` · <span class="rec-reason">${escapeHtml(t.reason)}</span>` : ''}</p>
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

const FLAC_CATEGORIES = [
  { id: 'all', label: 'All FLAC' },
  { id: 'desi-hiphop', label: 'Indian Hip-Hop' },
  { id: 'desi', label: 'Indian Roots' },
  { id: 'live', label: 'Live Concerts' },
  { id: 'rock', label: 'Rock' },
  { id: 'jazz', label: 'Jazz' },
  { id: 'electronic', label: 'Electronic' },
  { id: 'classical', label: 'Classical' },
  { id: 'hiphop', label: 'Hip-Hop' },
  { id: 'ambient', label: 'Ambient' },
  { id: 'acoustic', label: 'Acoustic' },
];

const FLAC_PLAYLIST_FALLBACK_COVERS = {
  'flac-indian-hiphop': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music125/v4/47/47/ac/4747ac85-1658-64ae-bc82-220a4d6213d5/859747478890_cover.jpg/1200x1200bb.jpg',
    'https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg',
  ],
  'flac-hiphop': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/ab/16/ef/ab16efe9-e7f1-66ec-021c-5592a23f0f9e/17UMGIM88793.rgb.jpg/1200x1200bb.jpg',
    'https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/94/28/36/94283609-93bb-db1c-e997-44e82c157e90/00602567261216.rgb.jpg/1200x1200bb.jpg',
  ],
  'flac-electronic': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/e8/43/5f/e8435ffa-b6b9-b171-40ab-4ff3959ab661/886443919266.jpg/1200x1200bb.jpg',
    '/assets/ocean-glass.jpg',
  ],
  'flac-rock': [
    '/assets/solar-amber.jpg',
    '/assets/rose-quartz.jpg',
  ],
  'flac-jazz': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/cf/15/ae/cf15aede-8964-61f7-8e29-211379f29965/07UMGIM00824.rgb.jpg/1200x1200bb.jpg',
    'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/b0/b5/b4/b0b5b462-99cf-d15c-e026-e6fabe5816fa/09CMGIM01568.rgb.jpg/1200x1200bb.jpg',
  ],
  'flac-classical': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music114/v4/6c/6b/73/6c6b7371-a7d3-10bd-090b-e4ec8ef33509/00602547809322.rgb.jpg/1200x1200bb.jpg',
    'https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/fd/27/6b/fd276bd8-ce50-3864-22a9-5851c55594a5/15UMGIM36795.rgb.jpg/1200x1200bb.jpg',
  ],
  'flac-lofi-ambient': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/81/92/29/81922931-16a5-01ef-4d44-5e6846f77ca7/509.jpg/1200x1200bb.jpg',
    '/assets/midnight-jade.jpg',
  ],
  'flac-acoustic': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/74/c7/15/74c71511-66be-4139-72a5-f5491ba8ec19/067003435659.png/1200x1200bb.jpg',
    '/assets/sage-mist.jpg',
  ],
  'flac-desi-world': [
    'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/9f/13/ca/9f13ca3b-e533-03e0-f19a-f0aaa774581d/196589311191.jpg/1200x1200bb.jpg',
    'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/26/6f/30/266f30f6-9502-24d9-60c7-eaae6b835058/196589413611.jpg/1200x1200bb.jpg',
  ],
};

function getFlacPlaylistCovers(pl) {
  if (Array.isArray(pl?.covers) && pl.covers.length) return pl.covers;
  return FLAC_PLAYLIST_FALLBACK_COVERS[pl?.id] || ['/assets/ocean-glass.jpg', '/assets/midnight-jade.jpg'];
}

async function loadFlacPlaylists() {
  try {
    const res = await fetch('/api/flac-playlists');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.playlists) && data.playlists.length) {
      state.flacPlaylists = data.playlists;
      if (state.filter === 'flac' || state.activeView === 'flac') renderTrackGrid();
    }
  } catch { /* ignore */ }
}

async function openFlacPlaylistModal(pl) {
  if (!pl?.id) return;
  const modal = $('album-modal');
  const hero = $('album-modal-hero');
  const body = $('album-modal-tracks');
  if (!modal || !hero || !body) return;
  const covers = getFlacPlaylistCovers(pl);
  const c1 = covers[0] || '/assets/ocean-glass.jpg';
  modal.classList.remove('hidden');
  hero.innerHTML = `
    <img class="album-hero-bg" src="${escapeHtml(c1)}" alt="" aria-hidden="true" />
    <img class="album-hero-cover" src="${escapeHtml(c1)}" alt="${escapeHtml(pl.title)}" />
    <div class="album-hero-meta">
      <span class="flac-badge-pill">LOSSLESS FLAC PLAYLIST</span>
      <h3 id="album-modal-title" class="album-hero-title">${escapeHtml(pl.title)}</h3>
      <p class="album-hero-sub">${escapeHtml(pl.subtitle || '')}</p>
      <div class="album-hero-actions">
        <button type="button" id="flac-pl-play-btn" class="pill-btn primary-filled" disabled>
          <span class="material-symbols-rounded">play_arrow</span>
          <span>Play All</span>
        </button>
        <button type="button" id="flac-pl-shuf-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">shuffle</span>
          <span>Shuffle</span>
        </button>
        <button type="button" id="flac-pl-queue-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">playlist_add</span>
          <span>Queue All</span>
        </button>
        <button type="button" id="flac-pl-save-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">library_music</span>
          <span>Save Playlist</span>
        </button>
      </div>
    </div>
  `;
  body.innerHTML = `<p style="padding:20px;text-align:center;color:var(--text-muted)">Curating real lossless .FLAC tracks for ${escapeHtml(pl.title)}…</p>`;
  try {
    const res = await fetch(`/api/flac-playlist?id=${encodeURIComponent(pl.id)}`);
    if (!res.ok) throw new Error('FLAC playlist fetch failed');
    const data = await res.json();
    const tracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed(t, i));
    if (Array.isArray(data?.covers) && data.covers.length) {
      const target = state.flacPlaylists.find((p) => p.id === pl.id);
      if (target) target.covers = data.covers;
    }
    if (!tracks.length) {
      body.innerHTML = `<p style="padding:20px;text-align:center;color:var(--text-muted)">No lossless .FLAC files matched right now — try the search bar above or another genre.</p>`;
      return;
    }
    const playBtn = $('flac-pl-play-btn');
    const shufBtn = $('flac-pl-shuf-btn');
    const qBtn = $('flac-pl-queue-btn');
    const saveBtn = $('flac-pl-save-btn');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.addEventListener('click', () => {
        state.queueUserEdited = true;
        state.relatedLabel = pl.title.slice(0, 22);
        state.localQueue = tracks.slice(1);
        renderQueue();
        playTrack(tracks[0], { startAt: 0, autoPlay: true, keepQueue: true });
        modal.classList.add('hidden');
        toast(`Playing FLAC Playlist: ${pl.title} (${tracks.length} tracks)`);
      });
    }
    if (shufBtn) {
      shufBtn.disabled = false;
      shufBtn.addEventListener('click', () => {
        const shuf = antiClumpShuffle(tracks);
        state.queueUserEdited = true;
        state.relatedLabel = `${pl.mood || 'FLAC'} Shuffle`;
        state.localQueue = shuf.slice(1);
        renderQueue();
        playTrack(shuf[0], { startAt: 0, autoPlay: true, keepQueue: true });
        modal.classList.add('hidden');
        toast(`Shuffling ${pl.title}!`);
      });
    }
    if (qBtn) {
      qBtn.disabled = false;
      qBtn.addEventListener('click', () => {
        queueManyTracks(tracks);
        modal.classList.add('hidden');
      });
    }
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.addEventListener('click', () => {
        createLocalPlaylist(pl.title.slice(0, 56), tracks, pl.gradient || 'linear-gradient(135deg,#059669,#0ea5e9)');
        toast(`Saved "${pl.title}" (${tracks.length} FLAC tracks) to Library!`);
      });
    }

    body.innerHTML = tracks.map((t, i) => {
      const qi = getAudioQualityInfo(t);
      return `
        <div class="album-track-row" data-flac-pl-idx="${i}">
          <span class="album-track-num mono">${i + 1}</span>
          <img class="ed-row-thumb" src="${escapeHtml(t.cover || c1)}" alt="" loading="lazy" />
          <div class="album-track-meta">
            <p class="album-track-title">${escapeHtml(t.title)}</p>
            <p class="album-track-sub">
              <span>${escapeHtml(t.artist)}</span> ·
              <span class="quality-chip-inline ${qi.tier}">${escapeHtml(qi.short)}</span>
              ${t.bitrateKbps ? ` · <span class="mono">${t.bitrateKbps} kbps</span>` : ''}
              ${t.sizeMb ? ` · ${t.sizeMb} MB` : ''}
              ${t.duration ? ` · ${formatTime(t.duration)}` : ''}
            </p>
          </div>
          <button type="button" class="icon-btn subtle" data-fpl-save="${i}" title="Save to playlist" aria-label="Save to playlist">
            <span class="material-symbols-rounded">library_music</span>
          </button>
          <button type="button" class="icon-btn subtle" data-fpl-q="${i}" title="Add to queue" aria-label="Add to queue">
            <span class="material-symbols-rounded">playlist_add</span>
          </button>
          <a href="${escapeHtml(t.streamUrl)}" download target="_blank" rel="noopener noreferrer" class="icon-btn glass-chip" title="Download .FLAC" data-fpl-dl="1">
            <span class="material-symbols-rounded">download</span>
          </a>
          <button type="button" class="icon-btn primary-tonal" aria-label="Play ${escapeHtml(t.title)}">
            <span class="material-symbols-rounded">play_arrow</span>
          </button>
        </div>
      `;
    }).join('');
    body.querySelectorAll('[data-flac-pl-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-fpl-dl]')) return;
        const tr = tracks[Number(row.dataset.flacPlIdx)];
        if (!tr) return;
        if (e.target.closest('[data-fpl-save]')) {
          e.stopPropagation();
          openPlaylistModal(tr);
          return;
        }
        if (e.target.closest('[data-fpl-q]')) {
          e.stopPropagation();
          enqueueTrack(tr);
          return;
        }
        playTrack(tr, { startAt: 0, autoPlay: true });
        modal.classList.add('hidden');
        toast(`Playing ${getAudioQualityInfo(tr).label}`);
      });
    });
  } catch {
    body.innerHTML = `<p style="padding:20px;text-align:center;color:var(--text-muted)">Could not load FLAC playlist right now.</p>`;
  }
}

// ---- Free Legal Lossless .FLAC Discovery (Internet Archive: 784K+ items) ----
async function loadFlacAlbums(query = state.flacQuery || '', { category = state.flacCategory || 'all', sort = state.flacSort || 'downloads', page = 1, append = false } = {}) {
  state.flacQuery = String(query || '').trim();
  state.flacCategory = category;
  state.flacSort = sort;
  state.flacPage = page;
  state.flacLoading = true;
  if (state.filter === 'flac' || state.activeView === 'flac') renderTrackGrid();
  try {
    const qs = new URLSearchParams({
      q: state.flacQuery,
      category: state.flacCategory,
      sort: state.flacSort,
      page: String(page),
    });
    const res = await fetch(`/api/flac-search?${qs.toString()}`);
    const data = await res.json();
    const list = Array.isArray(data?.albums) ? data.albums : [];
    if (append && page > 1) {
      const seen = new Set(state.flacAlbums.map((a) => a.archiveId));
      state.flacAlbums = [...state.flacAlbums, ...list.filter((a) => a && !seen.has(a.archiveId))];
    } else {
      state.flacAlbums = list;
    }
    state.flacTotal = Number(data?.numFound) || state.flacAlbums.length;
    state.flacHasMore = Boolean(data?.hasMore);
  } catch {
    if (!append) state.flacAlbums = [];
    toast('Could not reach Internet Archive FLAC catalog.');
  } finally {
    state.flacLoading = false;
    if (state.filter === 'flac' || state.activeView === 'flac') renderTrackGrid();
  }
}

async function openFlacAlbumModal(album) {
  const modal = $('album-modal');
  const hero = $('album-modal-hero');
  const body = $('album-modal-tracks');
  if (!modal || !hero || !body) return;
  modal.classList.remove('hidden');
  hero.innerHTML = `
    <img class="album-hero-bg" src="${escapeHtml(album.cover)}" alt="" aria-hidden="true" />
    <img src="${escapeHtml(album.cover)}" alt="" class="album-hero-cover" />
    <div class="album-hero-meta">
      <span class="flac-badge-pill">LOSSLESS FLAC</span>
      <h3 id="album-modal-title" class="album-hero-title">${escapeHtml(album.title)}</h3>
      <p class="album-hero-sub">${escapeHtml(album.artist)}${album.year ? ` · ${escapeHtml(album.year)}` : ''}${album.downloads ? ` · ${Number(album.downloads).toLocaleString()} plays` : ''}</p>
      <div class="album-hero-actions">
        <button type="button" id="flac-play-all-btn" class="pill-btn primary-filled" disabled>
          <span class="material-symbols-rounded">play_arrow</span>
          <span>Play Album</span>
        </button>
        <button type="button" id="flac-queue-all-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">playlist_add</span>
          <span>Queue All</span>
        </button>
        <button type="button" id="flac-save-pl-btn" class="pill-btn glass-chip" disabled>
          <span class="material-symbols-rounded">library_music</span>
          <span>Save Playlist</span>
        </button>
      </div>
    </div>
  `;
  body.innerHTML = `<p style="padding:18px;color:var(--text-muted)">Loading lossless .flac tracklist &amp; bitrates…</p>`;
  try {
    const qs = new URLSearchParams({ id: album.archiveId, artist: album.artist || '', album: album.title || '' });
    const res = await fetch(`/api/flac-tracks?${qs.toString()}`);
    const data = await res.json();
    const tracks = (Array.isArray(data?.tracks) ? data.tracks : []).map((t, i) => assignThemeSeed(t, i));
    if (!tracks.length) {
      body.innerHTML = `<p style="padding:18px;color:var(--text-muted)">No direct .flac files found in this archive item.</p>`;
      return;
    }

    const playBtn = $('flac-play-all-btn');
    const qBtn = $('flac-queue-all-btn');
    const savePlBtn = $('flac-save-pl-btn');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.addEventListener('click', () => {
        state.queueUserEdited = true;
        state.relatedLabel = album.title.slice(0, 22);
        state.localQueue = tracks.slice(1);
        renderQueue();
        playTrack(tracks[0], { startAt: 0, autoPlay: true, keepQueue: true });
        modal.classList.add('hidden');
        toast(`Playing FLAC Album: ${album.title} (${tracks.length} tracks)`);
      });
    }
    if (qBtn) {
      qBtn.disabled = false;
      qBtn.addEventListener('click', () => {
        queueManyTracks(tracks);
        modal.classList.add('hidden');
      });
    }
    if (savePlBtn) {
      savePlBtn.disabled = false;
      savePlBtn.addEventListener('click', () => {
        createLocalPlaylist(album.title.slice(0, 56), tracks, 'linear-gradient(135deg,#059669,#0ea5e9)');
        toast(`Saved "${album.title}" (${tracks.length} FLAC tracks) to Library!`);
      });
    }

    body.innerHTML = tracks.map((t, i) => {
      const qi = getAudioQualityInfo(t);
      return `
      <div class="album-track-row" data-flac-idx="${i}">
        <span class="album-track-num mono">${i + 1}</span>
        <div class="album-track-meta">
          <p class="album-track-title">${escapeHtml(t.title)}</p>
          <p class="album-track-sub">
            <span class="quality-chip-inline ${qi.tier}">${escapeHtml(qi.short)}</span>
            ${t.bitrateKbps ? ` · <span class="mono">${t.bitrateKbps} kbps</span>` : ''}
            ${t.sizeMb ? ` · ${t.sizeMb} MB` : ''}
            ${t.duration ? ` · ${formatTime(t.duration)}` : ''}
          </p>
        </div>
        <button type="button" class="icon-btn subtle" data-flac-pl="${i}" title="Save to playlist" aria-label="Save to playlist">
          <span class="material-symbols-rounded">library_music</span>
        </button>
        <button type="button" class="icon-btn subtle" data-flac-q="${i}" title="Add to queue" aria-label="Add to queue">
          <span class="material-symbols-rounded">playlist_add</span>
        </button>
        <a href="${escapeHtml(t.streamUrl)}" download target="_blank" rel="noopener noreferrer" class="icon-btn glass-chip" title="Download .FLAC" data-flac-dl="1">
          <span class="material-symbols-rounded">download</span>
        </a>
        <button type="button" class="icon-btn primary-tonal" aria-label="Play ${escapeHtml(t.title)}">
          <span class="material-symbols-rounded">play_arrow</span>
        </button>
      </div>`;
    }).join('');
    body.querySelectorAll('[data-flac-idx]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-flac-dl]')) return;
        const idx = Number(row.dataset.flacIdx);
        const tr = tracks[idx];
        if (!tr) return;
        if (e.target.closest('[data-flac-pl]')) {
          e.stopPropagation();
          openPlaylistModal(tr);
          return;
        }
        if (e.target.closest('[data-flac-q]')) {
          e.stopPropagation();
          enqueueTrack(tr);
          return;
        }
        playTrack(tr, { startAt: 0, autoPlay: true });
        modal.classList.add('hidden');
        toast(`Playing ${getAudioQualityInfo(tr).label}`);
      });
    });
  } catch {
    body.innerHTML = `<p style="padding:18px;color:var(--text-muted)">Could not load tracklist right now.</p>`;
  }
}

function renderFlacShowcase(grid) {
  grid.innerHTML = '';
  const banner = document.createElement('div');
  banner.className = 'flac-info-banner glass-panel';
  banner.style.gridColumn = '1 / -1';
  const totalTxt = state.flacTotal ? `${state.flacTotal.toLocaleString()}+ free lossless releases` : '780,000+ free lossless releases';
  banner.innerHTML = `
    <div class="flac-hub-top">
      <div>
        <strong class="flac-hub-title">
          <span class="flac-badge-pill">LOSSLESS FLAC HUB</span>
          <span>${escapeHtml(totalTxt)}</span>
        </strong>
        <p class="flac-hub-desc">Stream &amp; download real <strong>16/24-bit .FLAC</strong> albums &amp; concerts with exact kbps readouts from Internet Archive — or drag &amp; drop your own local <code>.flac</code>/<code>.wav</code> files anywhere on Opal. (Major commercial masters from Spotify/Apple/Tidal/Qobuz remain DRM-protected.)</p>
      </div>
      <div class="flac-sort-wrap">
        <label class="sr-only" for="flac-sort-select">Sort FLAC catalog</label>
        <select id="flac-sort-select" class="flac-sort-select" aria-label="Sort FLAC releases">
          <option value="downloads"${state.flacSort === 'downloads' ? ' selected' : ''}>Most Played</option>
          <option value="date"${state.flacSort === 'date' ? ' selected' : ''}>Newest</option>
          <option value="title"${state.flacSort === 'title' ? ' selected' : ''}>A–Z</option>
        </select>
      </div>
    </div>
    <form id="flac-search-form" class="flac-search-form">
      <input id="flac-search-input" type="text" placeholder="Search any artist, band, concert, or album in FLAC…" value="${escapeHtml(state.flacQuery)}" />
      <button type="submit" class="pill-btn primary-filled">Search FLAC</button>
    </form>
    <div class="flac-cat-pills" role="tablist" aria-label="FLAC categories">
      ${FLAC_CATEGORIES.map((c) => `
        <button type="button" class="genre-pill${c.id === state.flacCategory ? ' active' : ''}" data-flac-cat="${c.id}">
          ${escapeHtml(c.label)}
        </button>
      `).join('')}
    </div>
  `;
  grid.appendChild(banner);
  banner.querySelector('#flac-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = banner.querySelector('#flac-search-input')?.value?.trim() || '';
    loadFlacAlbums(val, { category: state.flacCategory, sort: state.flacSort, page: 1 });
  });
  banner.querySelector('#flac-sort-select')?.addEventListener('change', (e) => {
    loadFlacAlbums(state.flacQuery, { category: state.flacCategory, sort: e.target.value, page: 1 });
  });
  banner.querySelectorAll('[data-flac-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      loadFlacAlbums('', { category: btn.dataset.flacCat, sort: state.flacSort, page: 1 });
    });
  });

  if (Array.isArray(state.flacPlaylists) && state.flacPlaylists.length) {
    const plSec = document.createElement('div');
    plSec.className = 'flac-pl-section';
    plSec.innerHTML = `
      <div class="flac-pl-head">
        <h3 class="flac-pl-heading">
          <span class="material-symbols-rounded" style="color:var(--md-primary)">graphic_eq</span>
          <span>Lossless FLAC Genre Playlists</span>
        </h3>
        <p class="flac-pl-sub">Indian Hip-Hop, Desi Roots &amp; global genres — real playable &amp; downloadable .FLAC from Internet Archive</p>
      </div>
      <div class="flac-pl-grid">
        ${state.flacPlaylists.map((pl, idx) => {
          const covers = getFlacPlaylistCovers(pl);
          const c1 = covers[0] || '/assets/ocean-glass.jpg';
          const c2 = covers[1] || '';
          return `
            <button type="button" class="flac-pl-card" data-flac-pl="${escapeHtml(pl.id)}" style="background:${escapeHtml(pl.gradient || 'linear-gradient(135deg,#059669,#0ea5e9)')};--i:${Math.min(idx, 10)}">
              <img class="ed-bg-blur" src="${escapeHtml(c1)}" alt="" aria-hidden="true" loading="lazy" />
              <div class="ed-veil" style="background:${escapeHtml(pl.gradient || '')}" aria-hidden="true"></div>
              <div class="ed-top">
                <span class="ed-eyebrow">OPAL FLAC</span>
                <span class="ed-mood-chip">${escapeHtml(pl.mood || 'Lossless')}</span>
              </div>
              <div class="ed-collage" aria-hidden="true">
                <img class="ed-orb main" src="${escapeHtml(c1)}" alt="" loading="lazy" />
                ${c2 ? `<img class="ed-orb sub" src="${escapeHtml(c2)}" alt="" loading="lazy" />` : ''}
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
        }).join('')}
      </div>
    `;
    plSec.querySelectorAll('[data-flac-pl]').forEach((btn) => {
      attachInteractiveCardFX(btn, 9);
      btn.addEventListener('click', () => {
        const pl = state.flacPlaylists.find((p) => p.id === btn.dataset.flacPl);
        if (pl) openFlacPlaylistModal(pl);
      });
    });
    grid.appendChild(plSec);
  }

  if (state.flacLoading && !state.flacAlbums.length) {
    const ld = document.createElement('div');
    ld.className = 'glass-panel lib-empty';
    ld.style.gridColumn = '1 / -1';
    ld.textContent = 'Searching Internet Archive for free lossless .FLAC recordings…';
    grid.appendChild(ld);
    return;
  }

  if (!state.flacAlbums.length) {
    loadFlacAlbums(state.flacQuery || '', { category: state.flacCategory, sort: state.flacSort, page: 1 });
    return;
  }

  state.flacAlbums.forEach((alb) => {
    const card = document.createElement('article');
    card.className = 'album-card glass-panel flac-card';
    card.innerHTML = `
      <div class="album-card-art-wrap">
        <img class="art-main" src="${escapeHtml(alb.cover)}" alt="${escapeHtml(alb.title)}" loading="lazy" />
        <span class="album-pill q-lossless-pill">FLAC${alb.year ? ` · ${escapeHtml(alb.year)}` : ''}</span>
      </div>
      <div>
        <p class="album-title">${escapeHtml(alb.title)}</p>
        <p class="album-artist">${escapeHtml(alb.artist)}${alb.downloads ? ` · ${Number(alb.downloads).toLocaleString()} plays` : ''}</p>
      </div>
    `;
    card.addEventListener('click', () => openFlacAlbumModal(alb));
    attach3DTilt(card, null, 7);
    grid.appendChild(card);
  });

  if (state.flacHasMore) {
    const moreWrap = document.createElement('div');
    moreWrap.className = 'flac-load-more-wrap';
    moreWrap.style.gridColumn = '1 / -1';
    moreWrap.innerHTML = `
      <button type="button" id="flac-load-more-btn" class="pill-btn primary-tonal" ${state.flacLoading ? 'disabled' : ''}>
        <span class="material-symbols-rounded">add</span>
        <span>${state.flacLoading ? 'Loading more FLAC…' : `Load More Lossless FLAC (Page ${state.flacPage + 1})`}</span>
      </button>
    `;
    moreWrap.querySelector('#flac-load-more-btn')?.addEventListener('click', () => {
      loadFlacAlbums(state.flacQuery, { category: state.flacCategory, sort: state.flacSort, page: state.flacPage + 1, append: true });
    });
    grid.appendChild(moreWrap);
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

function applyArtPalette(colors) {
  const [c1, c2, c3] = colors;
  state.artPalette = [c1, c2, c3];
  const r = document.documentElement.style;
  r.setProperty('--art-c1', c1);
  r.setProperty('--art-c2', c2);
  r.setProperty('--art-c3', c3);
  if ($('space-sw-1')) { $('space-sw-1').style.background = c1; $('space-sw-1').style.color = c1; }
  if ($('space-sw-2')) { $('space-sw-2').style.background = c2; $('space-sw-2').style.color = c2; }
  if ($('space-sw-3')) { $('space-sw-3').style.background = c3; $('space-sw-3').style.color = c3; }

  // Dynamically transform the ENTIRE website & background to harmonize with every album cover!
  if (!state.manualThemeLock && c1) {
    r.setProperty('--accent-a', c1);
    r.setProperty('--accent-b', c2 || c1);
    r.setProperty('--accent-c', c3 || c2 || c1);
    r.setProperty('--md-primary', c1);
    const clean = c1.replace('#', '');
    const lum = clean.length === 6
      ? (0.299 * parseInt(clean.slice(0, 2), 16) + 0.587 * parseInt(clean.slice(2, 4), 16) + 0.114 * parseInt(clean.slice(4, 6), 16)) / 255
      : 0.5;
    r.setProperty('--md-on-primary', lum > 0.58 ? '#061418' : '#ffffff');
    r.setProperty('--md-primary-container', `color-mix(in srgb, ${c1} 28%, ${state.darkMode ? '#091215' : '#ffffff'})`);
    liquidBg.setPalette(c1, c2 || c1, c3 || c1);
    const metaTheme = $('meta-theme-color');
    if (metaTheme && state.darkMode) metaTheme.setAttribute('content', c1);
  }
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function extractArtworkPalette(imgUrl, fallbackHex = '#56d6e5') {
  if (!imgUrl) return;
  const cached = state.paletteCache.get(imgUrl);
  if (cached) {
    applyArtPalette(cached);
    return;
  }
  const safeSrc = imgUrl.startsWith('/assets/')
    ? imgUrl
    : (imgUrl.startsWith('https://') ? `/api/artwork-download?url=${encodeURIComponent(imgUrl)}&inline=1&name=pal` : '');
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
      if (safeCover(state.currentTrack) === imgUrl) applyArtPalette(pal);
    } catch {
      applyArtPalette([fallbackHex || '#56d6e5', '#ff2bd6', '#00ff9d']);
    }
  };
  img.onerror = () => applyArtPalette([fallbackHex || '#56d6e5', '#ff2bd6', '#00ff9d']);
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
function applyBtnLayout(layout, persist = true) {
  const valid = BTN_LAYOUTS.includes(layout) ? layout : 'classic';
  state.btnLayout = valid;
  if (persist) {
    try { localStorage.setItem('opal_btn_layout_v1', valid); } catch { /* ignore */ }
  }
  const deck = $('hero-btn-deck');
  if (deck) deck.dataset.btnLayout = valid;
  document.querySelectorAll('.layout-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.btnLayout === valid);
  });
}

const DISCO_MODES = ['aurora', 'prism', 'pulse', 'club', 'halo'];
function applyDiscoMode(mode, persist = true) {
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

function openDiscoFullscreen() {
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

function drawFrame(nowMs = performance.now()) {
  if (document.hidden) {
    requestAnimationFrame(drawFrame);
    return;
  }
  const minInterval = state.gfxTier === 'low' ? 42 : (state.gfxTier === 'med' ? 25 : 14);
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

  const styles = getComputedStyle(document.documentElement);
  const primaryCol = styles.getPropertyValue('--md-primary').trim() || '#006972';
  const accentCol = styles.getPropertyValue('--accent-b').trim() || '#4dd0e1';
  const trackBg = styles.getPropertyValue('--divider').trim() || 'rgba(0,0,0,0.12)';

  // 1. Crisp Hi-DPI 12-Mode Audio Visualizer Studio (skip off-screen hero canvas when collapsed)
  const isHeroHidden = state.searchFocused || document.body.classList.contains('tab-focused') || state.spaceOpen || state.discoOpen;
  let sw = specCanvas.width;
  let sh = specCanvas.height;
  if (!isHeroHidden && state.gfxTier === 'full') {
    const rect = specCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const tw = Math.max(320, Math.round((rect.width || 560) * dpr));
    const th = Math.max(72, Math.round((rect.height || 96) * dpr));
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
      const dpr = state.gfxTier === 'low' ? 1 : Math.min(window.devicePixelRatio || 1, state.gfxTier === 'full' ? 2 : 1.5);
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
  if (state.gfxTier === 'full') {
    document.documentElement.style.setProperty('--audio-energy', energyVal.toFixed(3));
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
  } else if (state.gfxTier === 'full') {
    liquidBg.setEnergy(energyVal);
    if (!state.lastRgbPulseMs || nowMs - state.lastRgbPulseMs > 180) {
      state.lastRgbPulseMs = nowMs;
      const rgbLayer = $('rgb-ambient-layer');
      if (rgbLayer) rgbLayer.style.setProperty('--rgb-pulse', energyVal.toFixed(2));
    }
  }

  // 2. Material 3 Expressive Wavy Scrubber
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

  // Timecodes & Lock-Screen Media Session position state
  if (!state.isScrubbing) {
    const pctStr = `${Math.round(progress * 1000) / 10}%`;
    $('time-current').textContent = isLive ? (state.isPlaying ? 'LIVE' : '0:00') : formatTime(pos);
    $('time-total').textContent = isLive ? 'LIVE' : formatTime(dur);
    const mt = $('mini-time');
    if (mt) mt.textContent = isLive ? 'LIVE' : (dur > 0 ? `${formatTime(pos)} / ${formatTime(dur)}` : formatTime(pos));
    const sf = $('space-scrubber-fill');
    if (sf) sf.style.width = pctStr;
    if ($('space-time-cur')) $('space-time-cur').textContent = isLive ? 'LIVE' : formatTime(pos);
    if ($('space-time-tot')) $('space-time-tot').textContent = isLive ? 'LIVE' : formatTime(dur);
    const pf = $('popup-progress-fill');
    if (pf) pf.style.width = pctStr;
    waveCanvas.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    const fill = $('mini-progress-fill');
    if (fill) fill.style.width = pctStr;
    syncTopbarLyrics(pos, dur, false);
    if (state.pipWindow && !state.pipWindow.closed) {
      const pFill = state.pipWindow.document.getElementById('pip-fill');
      if (pFill) pFill.style.width = pctStr;
    }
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

  // Quota banner actions
  $('quota-banner-close')?.addEventListener('click', () => $('yt-quota-banner')?.classList.add('hidden'));
  $('quota-add-key-btn')?.addEventListener('click', () => {
    const panel = $('yt-search-panel');
    if (panel) {
      panel.classList.remove('hidden');
      panel.innerHTML = `
        <details class="yt-guide" open>
          <summary>Connect your own free YouTube Data API v3 key (10,000 units/day)</summary>
          <ol>
            <li>Open <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com?utm_source=antigravity" target="_blank" rel="noopener noreferrer">YouTube Data API v3</a> and enable it.</li>
            <li>Create an API key under <strong>APIs &amp; Services → Credentials</strong>.</li>
            <li>Paste it below (stored in this browser tab only).</li>
          </ol>
          <form id="yt-api-key-form" class="yt-key-form" style="margin-top:8px">
            <input id="yt-api-key-input" type="password" placeholder="Paste YouTube Data API v3 key…" value="${escapeHtml(state.ytSessionKey)}" />
            <button type="submit" class="pill-btn primary-filled">Apply Key</button>
          </form>
        </details>
      `;
      bindApiKeyForm(state.searchQuery.trim());
      panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('yt-api-key-input')?.focus();
    }
  });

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
  $('discover-flac-cta')?.addEventListener('click', () => {
    setView('flac');
    $('view-listen')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
    toast(state.rgbMode ? 'RGB Ambilight ON' : 'RGB Ambilight OFF');
  });
  $('theme-toggle-btn').addEventListener('click', () => applyMaterialTheme(state.seedHex, !state.darkMode));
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
      if (flt === 'flac') {
        setView('flac');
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

  // Create playlist in library (works signed-in AND locally for all songs incl. FLAC!)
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
    } else if (e.key.toLowerCase() === 'm') {
      $('mute-btn').click();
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
    } else if (e.key === 'Escape' && state.discoOpen) {
      closeDiscoFullscreen();
    } else if (e.key === 'Escape' && state.spaceOpen) {
      closeSpaceFullscreen();
    }
  });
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
updateQuotaBanner();
updateHeroUI();
updateTransportUI();
renderGenreStrip();
renderGenrePlaylists();
renderYouTubeSearchPanel();
renderAlbumsShowcase();
renderArtworkBackdrop();
renderTrackGrid();
renderQueue();
loadTrackLyrics(state.currentTrack);
loadArtistAlbumsBackdrop(state.currentTrack);
loadForYouPicks();
loadEditorialPlaylists();
loadFlacPlaylists();
loadTop100(state.chartCountry);
startBubbleAutoCycle();
loadPersistedLocalFiles();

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
if (['myfiles', 'flac', 'trending', 'youtube', 'albums', 'studio', 'library'].includes(viewParam)) {
  setView(viewParam);
}
const inviteCode = normalizePartyCode(bootParams.get('party'));
if (inviteCode.length === 6) {
  $('party-code-input').value = inviteCode;
  setSideTab('party');
  toast(`Party invite ${inviteCode} ready — tap Join to listen together!`);
}

requestAnimationFrame(drawFrame);
