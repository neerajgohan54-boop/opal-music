// Opal's Rust/Wasm browser bridge.
// This file contains no music catalog, player state, search ranking, or UI
// controller logic. Those live in rust/web/src/lib.rs. It only exposes browser
// primitives and translates DOM events into calls to the Rust exports.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let instance = null;
let memory = null;
let resultLength = 0;
const scratches = Array.from({ length: 4 }, () => ({ pointer: 0, capacity: 0 }));

function bytes(pointer, length) {
  if (!pointer || !length) return new Uint8Array();
  return new Uint8Array(memory.buffer, pointer, length);
}
function read(pointer, length) {
  return length ? decoder.decode(bytes(pointer, length)) : '';
}
function scratch(channel, text) {
  const data = encoder.encode(String(text ?? ''));
  const slot = scratches[channel] || scratches[0];
  if (data.length > slot.capacity) {
    slot.pointer = instance.exports.opal_alloc(data.length);
    slot.capacity = data.length;
  }
  if (data.length) new Uint8Array(memory.buffer, slot.pointer, data.length).set(data);
  return slot.pointer;
}
function returnString(value) {
  const pointer = scratch(3, value);
  resultLength = encoder.encode(String(value ?? '')).length;
  return pointer;
}
function dispatch(action, value = '') {
  if (!instance) return;
  const actionPointer = scratch(0, action);
  const valuePointer = scratch(1, value);
  instance.exports.opal_dispatch(actionPointer, encoder.encode(action).length, valuePointer, encoder.encode(value).length);
}
function callRustStringExport(name, values) {
  if (!instance) return;
  const pointers = values.map((value, index) => scratch(index, value ?? ''));
  const lengths = values.map(value => encoder.encode(value ?? '').length);
  instance.exports[name](...pointers.flatMap((pointer, index) => [pointer, lengths[index]]));
}

const audio = new Audio();
audio.preload = 'auto';
audio.playsInline = true;
audio.setAttribute('playsinline', '');
audio.volume = 0.78;
let audioMode = 0;
let youtubePlayer = null;
let youtubePromise = null;
let youtubeStartupTimer = null;
let playbackGeneration = 0;
let firebaseAuth = null;
let firebaseApp = null;
let fetchSequence = 0;

function loadYouTube() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (youtubePromise) return youtubePromise;
  youtubePromise = new Promise((resolve, reject) => {
    let tag;
    let settled = false;
    const succeed = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(window.YT);
    };
    const fail = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tag?.remove();
      youtubePromise = null;
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('YouTube took too long to load')), 7000);
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { try { previous?.(); } catch {} succeed(); };
    tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    tag.onerror = () => fail(new Error('YouTube could not be loaded'));
    document.head.appendChild(tag);
  });
  return youtubePromise;
}
function playbackFailed(value, generation) {
  if (generation === playbackGeneration) dispatch('playback-failed', value);
}
async function playYouTube(id, start, generation) {
  const YT = await loadYouTube();
  if (generation !== playbackGeneration || !id) return;
  const frame = document.getElementById('yt-frame-wrap');
  frame?.classList.remove('hidden');
  if (!youtubePlayer) {
    youtubePlayer = new YT.Player('yt-player-host', {
      width: '100%', height: '100%', videoId: id,
      playerVars: { autoplay: 1, controls: 1, rel: 0, modestbranding: 1, playsinline: 1, origin: window.location.origin },
      events: {
        onReady: event => {
          if (generation !== playbackGeneration) { event.target.pauseVideo(); return; }
          event.target.setVolume(Math.round(audio.volume * 100));
          if (start > 0) event.target.seekTo(start, true);
        },
        onError: () => playbackFailed(id, generation),
        onStateChange: event => {
          if (generation !== playbackGeneration) return;
          if (event.data === YT.PlayerState.PLAYING) {
            clearTimeout(youtubeStartupTimer); youtubeStartupTimer = null;
          }
          if (event.data === YT.PlayerState.ENDED) dispatch('next');
        },
      },
    });
  } else if (start > 0) {
    youtubePlayer.loadVideoById({ videoId: id, startSeconds: start });
  } else {
    youtubePlayer.loadVideoById(id);
  }
  clearTimeout(youtubeStartupTimer);
  youtubeStartupTimer = setTimeout(() => {
    if (generation === playbackGeneration && youtubePlayer?.getPlayerState?.() !== YT.PlayerState.PLAYING) {
      playbackFailed(id, generation);
    }
  }, 8000);
}
function hostPlay(pointer, length, mode, start) {
  const value = read(pointer, length);
  const generation = ++playbackGeneration;
  audioMode = mode;
  clearTimeout(youtubeStartupTimer); youtubeStartupTimer = null;
  if (mode === 1) {
    audio.onended = null; audio.onerror = null;
    audio.pause();
    playYouTube(value, start, generation).catch(error => {
      if (generation !== playbackGeneration) return;
      console.warn('Opal YouTube playback unavailable:', error.message);
      playbackFailed(value, generation);
    });
    return;
  }
  youtubePlayer?.pauseVideo();
  audio.pause();
  audio.src = value;
  audio.onended = () => { if (generation === playbackGeneration && audioMode === 0) dispatch('next'); };
  audio.onerror = () => {
    if (generation === playbackGeneration && audioMode === 0) playbackFailed(value, generation);
  };
  if (start > 0) {
    const seek = () => { if (generation === playbackGeneration) audio.currentTime = Math.max(0, start); };
    if (audio.readyState >= 1) seek();
    else audio.addEventListener('loadedmetadata', seek, { once: true });
  }
  audio.play().catch(error => {
    if (generation !== playbackGeneration) return;
    if (error.name === 'NotAllowedError') {
      toast('Tap play again to allow audio in this browser.');
      dispatch('playback-paused');
    } else {
      console.warn('Opal audio could not start:', error.message);
      playbackFailed(value, generation);
    }
  });
}
function hostPause() {
  playbackGeneration += 1;
  clearTimeout(youtubeStartupTimer); youtubeStartupTimer = null;
  if (audioMode === 1) youtubePlayer?.pauseVideo();
  else audio.pause();
}
function hostSeek(seconds) {
  if (audioMode === 1) youtubePlayer?.seekTo(Math.max(0, seconds), true);
  else if (Number.isFinite(seconds)) audio.currentTime = Math.max(0, seconds);
}
function hostVolume(value) {
  audio.volume = Math.max(0, Math.min(1, value));
  youtubePlayer?.setVolume(Math.round(audio.volume * 100));
}
function hostPosition() {
  if (audioMode === 1) return youtubePlayer?.getCurrentTime?.() || 0;
  return Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
}
function hostDuration() {
  if (audioMode === 1) return youtubePlayer?.getDuration?.() || 0;
  return Number.isFinite(audio.duration) ? audio.duration : 0;
}
function hostPlaying() {
  if (audioMode === 1) return youtubePlayer?.getPlayerState?.() === 1 ? 1 : 0;
  return !audio.paused && !audio.ended && audio.readyState >= 2 ? 1 : 0;
}

function hostFetch(urlPointer, urlLength, methodPointer, methodLength, bodyPointer, bodyLength) {
  const url = read(urlPointer, urlLength);
  const method = read(methodPointer, methodLength) || 'GET';
  const body = read(bodyPointer, bodyLength);
  const id = ++fetchSequence;
  const options = { method, headers: body ? { 'Content-Type': 'application/json' } : {} };
  if (body) options.body = body;
  fetch(url, options)
    .then(async response => {
      const text = await response.text();
      const pointer = scratch(0, text);
      instance.exports.opal_fetch_done(id, response.status, pointer, encoder.encode(text).length);
    })
    .catch(error => {
      const text = JSON.stringify({ error: error.message || 'Network error' });
      const pointer = scratch(0, text);
      instance.exports.opal_fetch_done(id, 0, pointer, encoder.encode(text).length);
    });
  return id;
}

let canvasTarget = 'spectrum-canvas';
const canvasSizes = { 'spectrum-canvas': [560, 96], 'disco-canvas': [560, 320], 'space-viz-canvas': [560, 320] };
function canvasElement() {
  const canvas = document.getElementById(canvasTarget); if (!canvas) return null;
  const [width, height] = canvasSizes[canvasTarget] || [canvas.width, canvas.height];
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  return canvas;
}
function canvasContext() { return canvasElement()?.getContext('2d'); }
function hostCanvasClear() { const canvas = canvasElement(); const context = canvas?.getContext('2d'); if (context && canvas) context.clearRect(0, 0, canvas.width, canvas.height); }
function hostCanvasRect(x, y, width, height, colorPointer, colorLength) {
  const context = canvasContext(); if (!context) return;
  context.fillStyle = read(colorPointer, colorLength); context.fillRect(x, y, width, height);
}
function hostCanvasCircle(x, y, radius, colorPointer, colorLength) {
  const context = canvasContext(); if (!context) return;
  context.strokeStyle = read(colorPointer, colorLength); context.lineWidth = 2; context.beginPath(); context.arc(x, y, radius, 0, Math.PI * 2); context.stroke();
}
function hostCanvasLine(x1, y1, x2, y2, colorPointer, colorLength) {
  const context = canvasContext(); if (!context) return;
  context.strokeStyle = read(colorPointer, colorLength); context.lineWidth = 2; context.beginPath(); context.moveTo(x1, y1); context.lineTo(x2, y2); context.stroke();
}

// Keep remote artwork optional: a failed cover should never leave a broken
// image or prevent the Rust player from rendering the rest of the catalog.
document.addEventListener('error', event => {
  const image = event.target;
  if (image?.tagName === 'IMG' && !image.dataset.localFallback) {
    image.dataset.localFallback = 'true';
    image.src = '/assets/ocean-glass.jpg';
  }
}, true);

function toast(message) {
  const region = document.getElementById('toast-region'); if (!region) return;
  const element = document.createElement('div'); element.className = 'toast'; element.textContent = message;
  region.appendChild(element); setTimeout(() => element.remove(), 3400);
}

async function firebase() {
  if (firebaseAuth) return firebaseAuth;
  const config = window.OPAL_FIREBASE_CONFIG;
  if (!config) throw new Error('Firebase web config is missing');
  const appModule = await import('https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js');
  const authModule = await import('https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js');
  firebaseApp = firebaseApp || appModule.initializeApp(config);
  firebaseAuth = authModule.getAuth(firebaseApp);
  authModule.onAuthStateChanged(firebaseAuth, user => {
    callRustStringExport('opal_auth_state', [user?.uid || '', user?.email || '', user?.displayName || '']);
    const status = document.getElementById('login-status');
    if (status) status.textContent = user ? `Logged in as ${user.email}` : 'Not logged in yet.';
  });
  return firebaseAuth;
}
async function authAction(action) {
  try {
    const auth = await firebase();
    const authModule = await import('https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js');
    if (action === 'signout') await authModule.signOut(auth);
    else {
      const provider = new authModule.GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' });
      await authModule.signInWithPopup(auth, provider);
    }
  } catch (error) {
    toast(error.message || 'Sign-in could not complete. Open Opal in a regular browser tab.');
    const banner = document.getElementById('auth-fallback-banner'); banner?.classList.remove('hidden');
  }
}

function hostCall(op, a, b, c, d, e, f) {
  const first = read(a, b);
  const second = read(c, d);
  switch (op) {
    case 1: { const value = localStorage.getItem(first); if (value === null) { resultLength = 0; return 0; } return returnString(value); }
    case 2: localStorage.setItem(first, second); return 1;
    case 3: return returnString(document.getElementById(first)?.textContent || '');
    case 4: { const element = document.getElementById(first); if (element) element.textContent = second; return 1; }
    case 5: { const element = document.getElementById(first); if (element) element.innerHTML = second; return 1; }
    case 6: {
      const element = document.getElementById(first); if (!element) return 0;
      if (second === 'value' && 'value' in element) element.value = read(e, f);
      else element.setAttribute(second, read(e, f));
      return 1;
    }
    case 7: document.getElementById(first)?.classList.toggle(second, Boolean(e)); return 1;
    case 8: {
      const element = document.getElementById(first); if (!element) return 0;
      if (c === 2) return element.classList.contains('hidden') ? 0 : 1;
      element.classList.toggle('hidden', !c); return 1;
    }
    case 9: toast(first); return 1;
    case 10: navigator.clipboard?.writeText(first); return 1;
    case 11: if (first.startsWith('/')) window.location.href = first; else window.open(first, '_blank', 'noopener'); return 1;
    case 12: window.location.reload(); return 1;
    case 13: authAction(first); return 1;
    case 14: { const values = new Uint32Array(1); crypto.getRandomValues(values); return values[0] | 0; }
    case 15: { const element = document.createElement('div'); element.innerHTML = first; document.body.appendChild(element); return 1; }
    case 16: document.documentElement.setAttribute(first, second); return 1;
    case 17: canvasTarget = first; return 1;
    default: return 0;
  }
}

const imports = {
  env: {
    host_call: hostCall,
    host_result_len: () => resultLength,
    host_play: hostPlay,
    host_pause: hostPause,
    host_seek: hostSeek,
    host_volume: hostVolume,
    host_position: hostPosition,
    host_duration: hostDuration,
    host_playing: hostPlaying,
    host_fetch: hostFetch,
    host_canvas_clear: hostCanvasClear,
    host_canvas_rect: hostCanvasRect,
    host_canvas_circle: hostCanvasCircle,
    host_canvas_line: hostCanvasLine,
  },
};

const idActions = {
  'play-pause-btn': 'toggle', 'compact-play-btn': 'toggle', 'mini-play-btn': 'toggle', 'popup-play-btn': 'toggle', 'space-play-btn': 'toggle', 'disco-art-btn': 'toggle',
  'next-btn': 'next', 'compact-next-btn': 'next', 'mini-next-btn': 'next', 'popup-next-btn': 'next', 'space-next-btn': 'next',
  'prev-btn': 'previous', 'mini-prev-btn': 'previous', 'popup-prev-btn': 'previous', 'space-prev-btn': 'previous',
  'theme-toggle-btn': 'theme', 'disco-btn': 'disco', 'disco-exit-btn': 'disco', 'fullscreen-btn': 'open-modal', 'space-exit-btn': 'close-modal',
  'like-btn': 'save', 'mini-like-btn': 'save', 'popup-like-btn': 'save', 'space-like-btn': 'save',
  'add-to-queue-btn': 'queue', 'mini-queue-btn': 'queue', 'queue-all-btn': 'queue-all', 'clear-queue-btn': 'clear-queue',
  'for-you-refresh-btn': 'for-you-refresh', 'for-you-playmix-btn': 'for-you-mix',
  'brand-home': 'view', 'discover-flac-cta': 'view', 'view-all-albums-btn': 'view',
  'bg-play-pill': 'toggle', 'play-full-song-btn': 'play-full', 'popup-player-btn': 'popup',
  'fullscreen-btn': 'fullscreen', 'download-btn': 'download', 'mute-btn': 'mute', 'mini-mute-btn': 'mute',
  'shuffle-btn': 'shuffle', 'mini-shuffle-btn': 'shuffle', 'space-shuffle-btn': 'shuffle',
  'loop-btn': 'loop', 'mini-loop-btn': 'loop', 'space-loop-btn': 'loop',
  'add-to-playlist-btn': 'add-to-playlist', 'mini-download-btn': 'download',
  'queue-more-similar-btn': 'similar-mix', 'queue-random-mix-btn': 'random-mix', 'shuffle-queue-btn': 'shuffle',
  'auto-radio-btn': 'auto-radio', 'mini-popup-btn': 'popup', 'popup-close-btn': 'close-popup',
  'mini-fs-btn': 'fullscreen', 'popup-fs-btn': 'fullscreen', 'mini-viz-btn': 'viz-cycle',
  'space-viz-btn': 'viz-cycle', 'space-stage-mode-btn': 'stage-cycle', 'space-layout-btn': 'layout-cycle',
  'spectrum-canvas': 'viz-cycle', 'disco-lyric-btn': 'disco-lyrics', 'yt-toggle-prism-btn': 'yt-mode',
  'act-vibe-poll': 'party-activity', 'act-beat-drop': 'party-activity', 'act-roulette': 'party-activity', 'act-trivia': 'party-activity',
  'party-pill-btn': 'side-party', 'create-party-btn': 'party-create', 'leave-party-btn': 'party-leave', 'copy-code-btn': 'copy-party', 'share-invite-btn': 'share-party',
  'auth-btn': 'auth', 'login-btn': 'auth', 'get-app-btn': 'open-modal', 'pwa-install-btn': 'install',
};
function actionFor(target) {
  const explicit = target.closest?.('[data-opal-action]');
  if (explicit) return { action: explicit.dataset.opalAction, value: explicit.dataset.value || '' };
  const close = target.closest?.('[data-close-modal]');
  if (close) return { action: 'close-modal', value: close.dataset.closeModal };
  const view = target.closest?.('[data-view]');
  if (view) return { action: 'view', value: view.dataset.view };
  const filter = target.closest?.('[data-filter]');
  if (filter) return { action: 'filter', value: filter.dataset.filter };
  const gfx = target.closest?.('button[data-gfx]');
  if (gfx) return { action: 'gfx', value: gfx.dataset.gfx };
  const surface = target.closest?.('button[data-surface]');
  if (surface) return { action: 'surface', value: surface.dataset.surface };
  const viz = target.closest?.('button[data-viz]');
  if (viz) return { action: 'viz', value: viz.dataset.viz };
  const stage = target.closest?.('button[data-stage-mode]');
  if (stage) return { action: 'stage', value: stage.dataset.stageMode };
  const buttonLayout = target.closest?.('button[data-btn-layout]');
  if (buttonLayout) return { action: 'layout', value: buttonLayout.dataset.btnLayout };
  const discoMode = target.closest?.('button[data-disco-mode]');
  if (discoMode) return { action: 'disco-mode', value: discoMode.dataset.discoMode };
  if (target.hasAttribute?.('data-disco-lyrics')) return { action: 'disco-lyrics', value: '' };
  const ytMode = target.closest?.('button[data-yt-mode]');
  if (ytMode) return { action: 'yt-mode', value: ytMode.dataset.ytMode };
  const layout = target.closest?.('button[data-layout]');
  if (layout) return { action: 'layout', value: layout.dataset.layout };
  const mobileNav = target.closest?.('[data-mob-nav]');
  if (mobileNav) return mobileNav.dataset.mobNav === 'party' ? { action: 'side-party', value: '' } : { action: 'view', value: mobileNav.dataset.mobNav };
  const side = target.closest?.('[data-side]');
  if (side) return { action: `side-${side.dataset.side}`, value: '' };
  const emoji = target.closest?.('[data-emoji]');
  if (emoji) return { action: 'reaction', value: emoji.dataset.emoji };
  const id = target.closest?.('button, a, input')?.id;
  if (id === 'space-exit-btn') return { action: 'close-modal', value: 'space-fullscreen' };
  if (id === 'get-app-btn') return { action: 'open-modal', value: 'get-app-modal' };
  if (id === 'brand-home') return { action: 'view', value: 'listen' };
  if (id === 'discover-flac-cta') return { action: 'view', value: 'flac' };
  if (id === 'view-all-albums-btn') return { action: 'view', value: 'albums' };
  if (id === 'auth-fallback-close' || id === 'quota-banner-close') return { action: 'close-modal', value: id === 'auth-fallback-close' ? 'auth-fallback-banner' : 'yt-quota-banner' };
  if (id === 'copy-linux-cmd-btn') return { action: 'copy', value: 'curl -fsSL https://opal-music-664763866138.asia-south1.run.app/api/desktop-launcher?platform=linux | bash' };
  if (id.startsWith('act-')) return { action: 'party-activity', value: id === 'act-vibe-poll' ? 'Vibe poll started' : id === 'act-beat-drop' ? 'Beat drop! 🔥' : id === 'act-roulette' ? 'Song roulette started' : 'Icebreaker started' };
  if (id === 'copy-code-btn') return { action: 'copy', value: document.getElementById('active-room-code')?.textContent || '' };
  if (id === 'share-invite-btn') return { action: 'copy', value: `${location.origin}/?party=${document.getElementById('active-room-code')?.textContent || ''}` };
  if (id === 'copy-upi') return { action: 'copy', value: 'Neerajgohan54@obsbi' };
  if (idActions[id]) {
    if (id === 'auth-btn' || id === 'login-btn') return { action: 'auth', value: firebaseAuth?.currentUser ? 'signout' : 'signin' };
    if (id === 'party-pill-btn') return { action: 'side-party', value: '' };
    if (id === 'get-app-btn') return { action: 'open-modal', value: 'get-app-modal' };
    if (id === 'clear-queue-btn') return { action: 'clear-queue', value: '' };
    return { action: idActions[id], value: '' };
  }
  return null;
}

function bindEvents() {
  document.addEventListener('click', event => {
    // Submit buttons are handled by their form's submit event. Handling both
    // would create duplicate parties, playlists, or Premium requests.
    if (event.target.closest?.('form button')) return;
    const side = event.target.closest?.('[data-side]');
    if (side) {
      document.querySelectorAll('.side-panel').forEach(panel => panel.classList.add('hidden'));
      document.getElementById(`side-panel-${side.dataset.side}`)?.classList.remove('hidden');
      document.querySelectorAll('.side-tab').forEach(tab => tab.classList.toggle('active', tab === side));
    }
    const action = actionFor(event.target);
    if (action?.action.startsWith('side-')) {
      event.preventDefault();
      const name = action.action.slice(5);
      document.querySelectorAll('.side-panel').forEach(panel => panel.classList.add('hidden'));
      document.getElementById(`side-panel-${name}`)?.classList.remove('hidden');
      return;
    }
    if (action) { event.preventDefault(); dispatch(action.action, action.value); }
  });
  document.addEventListener('submit', event => {
    const form = event.target;
    if (form.id === 'yt-url-form') { event.preventDefault(); dispatch('search', document.getElementById('yt-url-input')?.value || ''); }
    if (form.id === 'create-playlist-form') { event.preventDefault(); dispatch('create-playlist', document.getElementById('new-playlist-name')?.value || ''); }
    if (form.id === 'join-party-form') { event.preventDefault(); dispatch('party-join', document.getElementById('party-code-input')?.value || ''); }
    if (form.id === 'create-party-form') { event.preventDefault(); dispatch('party-create', document.getElementById('party-name-input')?.value || ''); }
    if (form.id === 'party-chat-form') { event.preventDefault(); dispatch('chat', document.getElementById('party-chat-input')?.value || ''); }
    if (form.id === 'f') { event.preventDefault(); dispatch('premium-unlock', document.getElementById('code')?.value || ''); }
    if (form.id === 'paid-form') {
      event.preventDefault();
      const user = firebaseAuth?.currentUser;
      if (!user) { document.getElementById('paid-msg').textContent = 'Please login with Google first.'; return; }
      const payload = JSON.stringify({ email: user.email, uid: user.uid, utr: document.getElementById('utr')?.value || '' });
      dispatch('premium-request', payload);
    }
  });
  document.addEventListener('input', event => {
    if (event.target.id === 'volume-slider' || event.target.id === 'mini-vol-slider') dispatch('volume', event.target.value);
    if (event.target.id === 'queue-filter-input') dispatch('queue-filter', event.target.value);
  });
  document.addEventListener('change', event => {
    if (event.target.id === 'local-file-input') addFiles(event.target.files).catch(error => console.warn(error.message));
  });
  document.addEventListener('keydown', event => {
    if (/INPUT|TEXTAREA/.test(event.target.tagName)) return;
    if (event.code === 'Space') { event.preventDefault(); dispatch('toggle'); }
    if (event.key.toLowerCase() === 'd') dispatch('disco');
    if (event.key === 'Escape') { document.querySelectorAll('.modal-backdrop').forEach(modal => modal.classList.add('hidden')); dispatch('disco'); }
  });
  for (const id of ['wavy-scrubber', 'space-scrubber']) {
    document.getElementById(id)?.addEventListener('click', event => {
      const rect = event.currentTarget.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      dispatch('seek', String(fraction * hostDuration()));
    });
  }
  const input = document.getElementById('local-file-input');
  input?.addEventListener('dragover', event => event.preventDefault());
  document.addEventListener('dragover', event => { event.preventDefault(); document.getElementById('drop-overlay')?.classList.remove('hidden'); });
  document.addEventListener('dragleave', () => document.getElementById('drop-overlay')?.classList.add('hidden'));
  document.addEventListener('drop', event => { event.preventDefault(); document.getElementById('drop-overlay')?.classList.add('hidden'); addFiles(event.dataTransfer.files).catch(error => console.warn(error.message)); });
}
let fileDatabase = null;
function openFileDatabase() {
  if (fileDatabase) return fileDatabase;
  fileDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open('opal-local-files', 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('files')) request.result.createObjectStore('files', { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return fileDatabase;
}
async function saveLocalFile(record) {
  if (!globalThis.indexedDB) return;
  try {
    const db = await openFileDatabase();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('files', 'readwrite');
      transaction.objectStore('files').put(record);
      transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
    });
  } catch (error) { console.warn('Local file persistence unavailable:', error.message); }
}
function callLocalFile(record, autoplay) {
  if (!instance || !record.blob) return;
  const url = URL.createObjectURL(record.blob);
  const id = record.id || crypto.randomUUID?.() || `local-${Date.now()}`;
  const idPointer = scratch(0, id); const namePointer = scratch(1, record.name); const urlPointer = scratch(2, url);
  instance.exports.opal_local_file(idPointer, encoder.encode(id).length, namePointer, encoder.encode(record.name).length, urlPointer, encoder.encode(url).length, record.size || record.blob.size, autoplay);
}
async function addFiles(files) {
  if (!instance || !files) return;
  for (const file of files) {
    const record = { id: crypto.randomUUID?.() || `local-${Date.now()}-${file.name}`, name: file.name, size: file.size, type: file.type, createdAt: Date.now(), blob: file };
    await saveLocalFile(record);
    callLocalFile(record, 1);
  }
}
async function restoreLocalFiles() {
  if (!globalThis.indexedDB) return;
  try {
    const db = await openFileDatabase();
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('files', 'readonly').objectStore('files').getAll();
      request.onsuccess = () => resolve(request.result || []); request.onerror = () => reject(request.error);
    });
    records.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    for (const record of records) callLocalFile(record, 0);
  } catch (error) { console.warn('Could not restore local files:', error.message); }
}

async function start() {
  const response = await fetch('/opal-web.wasm');
  if (!response.ok) throw new Error(`Wasm load failed (${response.status})`);
  const result = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  instance = result.instance; memory = instance.exports.memory;
  instance.exports.opal_init();
  bindEvents();
  const initialParams = new URLSearchParams(window.location.search);
  const initialView = initialParams.get('view');
  if (initialView) dispatch('view', initialView);
  const initialParty = initialParams.get('party');
  if (initialParty) dispatch('party-join', initialParty);
  if ('serviceWorker' in navigator && window.location.protocol?.startsWith('http')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  restoreLocalFiles();
  setInterval(() => instance.exports.opal_tick(), 100);
  const payments = window.OPAL_PAYMENTS;
  if (payments && document.getElementById('more-pay')) {
    let html = '';
    if (payments.razorpayLink) html += `<p><a class="cta" href="${payments.razorpayLink}">Pay with Razorpay</a></p>`;
    if (payments.paypalLink) html += `<p><a class="cta" href="${payments.paypalLink}">Pay with PayPal</a></p>`;
    document.getElementById('more-pay').innerHTML = html;
  }
}
start().catch(error => {
  console.error('Opal Rust/Wasm failed to start:', error);
  const status = document.getElementById('login-status'); if (status) status.textContent = 'The Rust player could not start. Please reload.';
  toast('The Rust player could not start. Please reload.');
});
