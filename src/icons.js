// Crisp self-contained inline SVG icons (zero external font dependency — renders razor-sharp on iPhone, desktop & offline).
const ICON_PATHS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  playlist_add: '<path d="M11 12H3m8-6H3m8 12H3m15-9v10m-5-5h10"/>',
  playlist_add_check: '<path d="M11 12H3m8-6H3m8 12H3m11-4 2 2 5-5"/>',
  queue_music: '<path d="M11 6H3m8 6H3m8 6H3m12-2v6l5-3-5-3Z"/>',
  graphic_eq: '<path d="M4 10v4m4-7v10m4-13v16m4-12v8m4-5v2"/>',
  album: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3a9 9 0 0 1 9 9"/>',
  trending_up: '<path d="m3 17 6-6 4 4 8-8m-6 0h6v6"/>',
  play_circle: '<circle cx="12" cy="12" r="9"/><path d="m10 8.5 6 3.5-6 3.5v-7Z" fill="currentColor" stroke="none"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14"/>',
  library_music: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 15V9l4-1"/><circle cx="10.5" cy="15" r="1.5" fill="currentColor" stroke="none"/>',
  music_note: '<path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2.5"/><circle cx="17" cy="16" r="2.5"/>',
  smart_display: '<rect x="2.5" y="5" width="19" height="14" rx="4"/><path d="m10 9 5 3-5 3V9Z" fill="currentColor" stroke="none"/>',
  waves: '<path d="M3 12c2-4 4-4 6 0s4 4 6 0 4-4 6 0"/><path d="M3 17c2-3 4-3 6 0s4 3 6 0 4-3 6 0" opacity=".6"/>',
  audio_file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5m-6 9v-5l3-1"/><circle cx="11.5" cy="17" r="1.5"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" fill="currentColor" stroke="none"/>',
  favorite_border: '<path d="M12 20s-7-4.5-8.6-8.6C2.1 8 4.4 5 7.6 5c1.9 0 3.3 1 4.4 2.4C13.1 6 14.5 5 16.4 5c3.2 0 5.5 3 4.2 6.4C19 15.5 12 20 12 20Z"/>',
  favorite: '<path d="M12 20s-7-4.5-8.6-8.6C2.1 8 4.4 5 7.6 5c1.9 0 3.3 1 4.4 2.4C13.1 6 14.5 5 16.4 5c3.2 0 5.5 3 4.2 6.4C19 15.5 12 20 12 20Z" fill="currentColor" stroke="none"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14m-4 16-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  skip_previous: '<path d="M6 6v12m12-12-9 6 9 6V6Z" fill="currentColor" stroke="none"/>',
  skip_next: '<path d="M18 6v12M6 6l9 6-9 6V6Z" fill="currentColor" stroke="none"/>',
  play_arrow: '<path d="m8 5.5 11 6.5-11 6.5v-13Z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
  volume_up: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7m3-10a9 9 0 0 1 0 13"/>',
  volume_down: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>',
  volume_off: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6m0-6-5 6"/>',
  dark_mode: '<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z"/>',
  light_mode: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5m0 15V22M4.9 4.9l1.8 1.8m10.6 10.6 1.8 1.8M2 12h2.5m15 0H22M4.9 19.1l1.8-1.8m10.6-10.6 1.8-1.8"/>',
  account_circle: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="9.5" r="3"/><path d="M6.5 18.5a6.5 6.5 0 0 1 11 0"/>',
  group: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 18.5a5.5 5.5 0 0 1 11 0"/><circle cx="16.5" cy="9.5" r="2.2"/><path d="M16 14a4.5 4.5 0 0 1 4.5 4.5"/>',
  spatial_audio: '<circle cx="10" cy="12" r="3"/><path d="M16 8.5a6 6 0 0 1 0 7m3-9.5a10 10 0 0 1 0 12"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  add_circle: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  content_copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.5m-7.6 6.9 7.6 4.5"/>',
  send: '<path d="m4 12 16-8-5 16-3-6-8-2Z"/>',
  logout: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5m5 5H3"/>',
  shuffle: '<path d="M16 3h5v5m0-5-7 7M4 20l6-6m11 2v5h-5m5 0-6-6M4 4l5 5"/>',
  auto_awesome: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/>',
  arrow_upward: '<path d="M12 19V5m0 0-6 6m6-6 6 6"/>',
  arrow_downward: '<path d="M12 5v14m0 0-6-6m6 6 6-6"/>',
  chevron_left: '<path d="m15 18-6-6 6-6"/>',
  chevron_right: '<path d="m9 18 6-6-6-6"/>',
  open_in_full: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  close_fullscreen: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/>',
  open_in_new: '<path d="M14 3h7v7m0-7-9 9M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/>',
  cloud_upload: '<path d="M7 18a4 4 0 0 1-.8-7.9A6 6 0 0 1 18 9a4 4 0 0 1-.5 9H16"/><path d="M12 12v8m0-8-3 3m3-3 3 3"/>',
  folder_open: '<path d="M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Z"/>',
  delete: '<path d="M4 7h16M10 11v6m4-6v6M9 7V4h6v3m-9 0 1 13h10l1-13"/>',
  description: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5M9 13h6m-6 4h4"/>',
  hourglass_top: '<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9m10-18c0 5-5 6-5 9s5 4 5 9"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15 6.7L3 16m0-4a9 9 0 0 1 15-6.7L21 8m0-5v5h-5M3 21v-5h5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9.5" r="1.8"/><path d="m21 15-5-5L5 20"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.1 0l2.8-2.8a5 5 0 0 0-7.1-7.1L11 4.9M14 11a5 5 0 0 0-7.1 0L4.1 13.8a5 5 0 1 0 7.1 7.1L13 19.1"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8.5" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="7.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="14.5" cy="14.5" r="1.6" fill="currentColor" stroke="none"/>',
  movie: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 5v14M17 5v14M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  equalizer: '<path d="M5 19v-7M10 19V5M15 19v-10M20 19v-4"/>',
  vertical_align_top: '<path d="M5 4h14M12 20V8m0 0-5 5m5-5 5 5"/>',
  fullscreen: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5"/>',
  fullscreen_exit: '<path d="M9 4v5H4m11-5v5h5m-5 11v-5h5M9 20v-5H4"/>',
  view_quilt: '<rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/>',
  sparkles: '<path d="m12 3 1.6 4.8L18.4 9.4l-4.8 1.6L12 15.8l-1.6-4.8L5.6 9.4l4.8-1.6L12 3Z"/><path d="M5 17v3m-1.5-1.5h3M19 16v4m-2-2h4"/>',
  tv: '<rect x="2.5" y="5" width="19" height="13" rx="2.5"/><path d="M8 21h8m-4-3v3"/>',
  speed: '<path d="M12 14l4-4"/><path d="M4.5 17a9 9 0 1 1 15 0"/>',
  picture_in_picture_alt: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><rect x="12" y="11" width="7" height="5" rx="1" fill="currentColor" stroke="none"/>',
  casino: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="15" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="9" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="15" r="1.2" fill="currentColor" stroke="none"/>',
  poll: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 17v-5m4 5V7m4 10v-7"/>',
  rocket_launch: '<path d="M14 4c3-1 5.5-.5 6 0 .5.5 1 3 0 6l-6.5 6.5L7.5 10.5 14 4Z"/><path d="M10.5 13.5 5 19m2-9-3 1 2 3m10 3-1 3-3-2"/><circle cx="15" cy="9" r="1.2" fill="currentColor" stroke="none"/>',
  celebration: '<path d="M4 20 9 7l8 8-13 5Z"/><path d="M14 4v3m5 2-2 1m-1-5 1-1m3 10-3-1"/>',
  drag_indicator: '<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  expand_less: '<path d="m6 15 6-6 6 6"/>',
  expand_more: '<path d="m6 9 6 6 6-6"/>',
  key: '<circle cx="8.5" cy="14.5" r="4.5"/><path d="m12 11 8-8m-3 3 3 3m-5-1 2 2"/>',
  warning: '<path d="M12 4 3 19h18L12 4Z"/><path d="M12 10v4m0 3h.01"/>',
  check_circle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5m-18 4 9 5 9-5"/>',
  explore: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  radio: '<circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M8.5 15.5a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.5 18.5a9.2 9.2 0 0 1 0-13m13 0a9.2 9.2 0 0 1 0 13"/>',
  headphones: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="7" rx="2"/><rect x="17" y="13" width="4" height="7" rx="2"/>',
  workspace_premium: '<circle cx="12" cy="9" r="5.5"/><path d="m12 6.4.8 1.6 1.8.3-1.3 1.2.3 1.8-1.6-.9-1.6.9.3-1.8-1.3-1.2 1.8-.3L12 6.4Z"/><path d="M8.5 13.8 7 21l5-2.5L17 21l-1.5-7.2"/>',
  arrow_back: '<path d="M19 12H5m6 6-6-6 6-6"/>',
  tune: '<path d="M4 7h9m4 0h3M4 12h3m4 0h9M4 17h11m4 0h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  terminal: '<path d="m5 8 5 4-5 4m7 1h7"/>',
  laptop_mac: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>',
  desktop_windows: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  spotify: '<circle cx="12" cy="12" r="9.5"/><path d="M7.2 9.4c3.4-1 7-.8 9.8.8M7.9 12.6c2.8-.8 5.8-.6 8.1.7M8.6 15.6c2.2-.5 4.5-.4 6.4.6"/>',
};

function renderSvgForName(name) {
  const key = String(name || '').trim();
  const body = ICON_PATHS[key] || '<circle cx="12" cy="12" r="5"/>';
  return `<svg class="opal-svg-icon" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function upgradeMaterialIcons(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const els = root.querySelectorAll('.material-symbols-rounded');
  els.forEach((el) => {
    const raw = (el.textContent || '').trim();
    if (!raw || raw.startsWith('<')) return;
    if (el.dataset.iconName === raw && el.querySelector('svg')) return;
    el.dataset.iconName = raw;
    el.innerHTML = renderSvgForName(raw);
  });
}

// Keep dynamically updated icon textContent (e.g., play_arrow <-> pause, dark_mode <-> light_mode) synced automatically.
export function watchMaterialIcons() {
  upgradeMaterialIcons(document);
  if (typeof MutationObserver === 'undefined') return;
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList') {
        if (m.target?.nodeType === 1 && m.target.classList?.contains('material-symbols-rounded') && !m.target.querySelector('svg')) {
          const raw = (m.target.textContent || '').trim();
          if (raw) {
            m.target.dataset.iconName = raw;
            m.target.innerHTML = renderSvgForName(raw);
          }
          continue;
        }
        m.addedNodes.forEach((node) => {
          if (node.nodeType === 3) {
            const parent = node.parentElement;
            if (parent?.classList?.contains('material-symbols-rounded') && !parent.querySelector('svg')) {
              const raw = (parent.textContent || '').trim();
              if (raw) {
                parent.dataset.iconName = raw;
                parent.innerHTML = renderSvgForName(raw);
              }
            }
            return;
          }
          if (node.nodeType !== 1) return;
          if (node.classList?.contains('material-symbols-rounded')) {
            const raw = (node.textContent || '').trim();
            if (raw && !node.querySelector('svg')) {
              node.dataset.iconName = raw;
              node.innerHTML = renderSvgForName(raw);
            }
          } else {
            upgradeMaterialIcons(node);
          }
        });
      } else if (m.type === 'characterData') {
        const parent = m.target?.parentElement;
        if (parent?.classList?.contains('material-symbols-rounded')) {
          const raw = (parent.textContent || '').trim();
          if (raw && parent.dataset.iconName !== raw) {
            parent.dataset.iconName = raw;
            parent.innerHTML = renderSvgForName(raw);
          }
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}
