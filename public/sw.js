// Minimal service-worker shell for the Rust/Wasm PWA. Application logic is in
// rust/web/src/lib.rs; this worker only caches static browser assets.
const CACHE_NAME = 'opal-shell-rust-v3';
const SHELL_ASSETS = [
  '/',
  '/styles.css',
  '/fonts.css',
  '/assets/fonts/plus-jakarta-sans-latin-400-normal.woff2',
  '/assets/fonts/plus-jakarta-sans-latin-500-normal.woff2',
  '/assets/fonts/plus-jakarta-sans-latin-600-normal.woff2',
  '/assets/fonts/plus-jakarta-sans-latin-700-normal.woff2',
  '/assets/fonts/plus-jakarta-sans-latin-800-normal.woff2',
  '/assets/fonts/jetbrains-mono-latin-500-normal.woff2',
  '/assets/fonts/jetbrains-mono-latin-600-normal.woff2',
  '/assets/fonts/jetbrains-mono-latin-700-normal.woff2',
  '/assets/fonts/material-symbols-rounded.woff2',
  '/opal-web.js',
  '/opal-web.wasm',
  '/catalog.json',
  '/manifest.webmanifest',
  '/assets/ocean-glass.jpg',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_ASSETS).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(request).then(response => {
    if (response && response.ok && SHELL_ASSETS.includes(url.pathname)) {
      const clone = response.clone(); caches.open(CACHE_NAME).then(cache => cache.put(request, clone)).catch(() => {});
    }
    return response;
  }).catch(() => caches.match(request).then(hit => hit || caches.match('/'))));
});
