// Expanded curated catalog combining original downloadable Studio synth tracks (native background play + 44.1kHz WAV export)
// and 26 verified YouTube music videos, mixes, and 24/7 radio streams across global genres.

export const STUDIO_TRACKS = [
  {
    id: 'studio-tidal',
    trackKey: 'studio-tidal',
    source: 'studio',
    genre: 'Lo-Fi',
    title: 'Tidal Glass',
    artist: 'Opal Studio Session',
    album: 'Refraction Vol. I',
    cover: '/assets/ocean-glass.jpg',
    duration: 96,
    bpm: 84,
    mood: 'Calm',
    seedHex: '#00838F',
    palette: {
      light: { primary: '#006972', primaryContainer: '#9EEFFD', secondary: '#4A6367', tertiary: '#8D5618', accentA: '#00A3B5', accentB: '#4DD0E1', accentC: '#F6C987' },
      dark: { primary: '#56D6E5', primaryContainer: '#004F56', secondary: '#B1CBD0', tertiary: '#F6BF7D', accentA: '#008C9E', accentB: '#2CB9C8', accentC: '#E7B16C' },
    },
    chords: [
      [293.66, 369.99, 440.0, 554.37, 659.25],
      [246.94, 293.66, 369.99, 440.0, 554.37],
      [196.0, 246.94, 293.66, 369.99, 440.0],
      [220.0, 293.66, 369.99, 392.0, 493.88],
    ],
    bass: [73.42, 61.74, 49.0, 55.0],
    lead: [554.37, 659.25, 587.33, 440.0, 493.88, 554.37, 659.25, 739.99],
  },
  {
    id: 'studio-amber',
    trackKey: 'studio-amber',
    source: 'studio',
    genre: 'Lo-Fi',
    title: 'Amber Drift',
    artist: 'Opal Studio Session',
    album: 'Warm Light',
    cover: '/assets/solar-amber.jpg',
    duration: 88,
    bpm: 92,
    mood: 'Warm',
    seedHex: '#B85C27',
    palette: {
      light: { primary: '#9A4616', primaryContainer: '#FFDBCB', secondary: '#77574A', tertiary: '#6A5E2F', accentA: '#D97736', accentB: '#F2A572', accentC: '#F4CE89' },
      dark: { primary: '#FFB590', primaryContainer: '#7B2F00', secondary: '#E6BEB0', tertiary: '#D7C68E', accentA: '#C76528', accentB: '#E2915E', accentC: '#DFB66C' },
    },
    chords: [
      [174.61, 220.0, 261.63, 329.63, 392.0],
      [146.83, 220.0, 261.63, 329.63, 349.23],
      [233.08, 293.66, 349.23, 440.0, 523.25],
      [261.63, 329.63, 392.0, 466.16, 587.33],
    ],
    bass: [87.31, 73.42, 58.27, 65.41],
    lead: [523.25, 440.0, 392.0, 523.25, 587.33, 523.25, 440.0, 349.23],
  },
  {
    id: 'studio-basalt',
    trackKey: 'studio-basalt',
    source: 'studio',
    genre: 'Electronic',
    title: 'Basalt Prism',
    artist: 'Opal Studio Session',
    album: 'Nocturne Glass',
    cover: '/assets/midnight-jade.jpg',
    duration: 84,
    bpm: 100,
    mood: 'Focus',
    seedHex: '#0F766E',
    palette: {
      light: { primary: '#006A61', primaryContainer: '#74F7E6', secondary: '#4A635F', tertiary: '#3F637A', accentA: '#0FA396', accentB: '#51D8C7', accentC: '#79BCE0' },
      dark: { primary: '#53DBCA', primaryContainer: '#005049', secondary: '#B0CCC6', tertiary: '#A7CBE5', accentA: '#0D8F84', accentB: '#36C2B0', accentC: '#5FA2C9' },
    },
    chords: [
      [164.81, 196.0, 246.94, 293.66, 369.99],
      [196.0, 246.94, 293.66, 329.63, 392.0],
      [220.0, 261.63, 329.63, 392.0, 493.88],
      [246.94, 293.66, 369.99, 440.0, 493.88],
    ],
    bass: [82.41, 65.41, 55.0, 61.74],
    lead: [392.0, 493.88, 587.33, 659.25, 587.33, 493.88, 440.0, 392.0],
  },
  {
    id: 'studio-rose',
    trackKey: 'studio-rose',
    source: 'studio',
    genre: 'Ambient',
    title: 'Rose Water',
    artist: 'Opal Studio Session',
    album: 'Quartz Horizon',
    cover: '/assets/rose-quartz.jpg',
    duration: 92,
    bpm: 76,
    mood: 'Dreamy',
    seedHex: '#A64B63',
    palette: {
      light: { primary: '#984058', primaryContainer: '#FFD9E0', secondary: '#75565E', tertiary: '#835634', accentA: '#CC6A84', accentB: '#F2A3B6', accentC: '#F0CFA8' },
      dark: { primary: '#FFB1C3', primaryContainer: '#7A2941', secondary: '#E4BDC5', tertiary: '#F0BC94', accentA: '#B95872', accentB: '#E290A5', accentC: '#DFB184' },
    },
    chords: [
      [155.56, 196.0, 233.08, 293.66, 349.23],
      [196.0, 233.08, 293.66, 311.13, 392.0],
      [207.65, 261.63, 311.13, 392.0, 466.16],
      [233.08, 293.66, 349.23, 415.3, 523.25],
    ],
    bass: [77.78, 65.41, 51.91, 58.27],
    lead: [466.16, 523.25, 587.33, 622.25, 587.33, 466.16, 392.0, 415.3],
  },
  {
    id: 'studio-sage',
    trackKey: 'studio-sage',
    source: 'studio',
    genre: 'Ambient',
    title: 'Eucalyptus Dew',
    artist: 'Opal Studio Session',
    album: 'Botanical Air',
    cover: '/assets/sage-mist.jpg',
    duration: 90,
    bpm: 80,
    mood: 'Organic',
    seedHex: '#3F6F58',
    palette: {
      light: { primary: '#2D6A4F', primaryContainer: '#B1F1CE', secondary: '#4E6357', tertiary: '#7A6136', accentA: '#4E9472', accentB: '#89C8A6', accentC: '#DEC793' },
      dark: { primary: '#95D5B2', primaryContainer: '#115138', secondary: '#B4CCB9', tertiary: '#E9CB97', accentA: '#3D8462', accentB: '#73B492', accentC: '#C8B07C' },
    },
    chords: [
      [130.81, 164.81, 196.0, 246.94, 293.66],
      [220.0, 261.63, 329.63, 392.0, 493.88],
      [174.61, 220.0, 261.63, 329.63, 392.0],
      [196.0, 246.94, 293.66, 349.23, 440.0],
    ],
    bass: [65.41, 55.0, 43.65, 49.0],
    lead: [392.0, 440.0, 493.88, 523.25, 493.88, 440.0, 392.0, 329.63],
  },
];

function yt(youtubeId, title, artist, genre, seedHex, isLive = false, duration = 0, bpm = 88) {
  const coverMap = {
    '#00838F': '/assets/ocean-glass.jpg',
    '#B85C27': '/assets/solar-amber.jpg',
    '#0F766E': '/assets/midnight-jade.jpg',
    '#A64B63': '/assets/rose-quartz.jpg',
    '#3F6F58': '/assets/sage-mist.jpg',
  };
  return {
    id: `yt-${youtubeId}`,
    trackKey: `yt-${youtubeId}`,
    source: 'youtube',
    youtubeId,
    title,
    artist,
    album: isLive ? 'YouTube Live Radio' : `YouTube · ${genre}`,
    genre,
    cover: coverMap[seedHex] || '/assets/ocean-glass.jpg',
    ytThumb: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
    duration,
    isLive,
    bpm,
    mood: genre,
    seedHex,
  };
}

export const YOUTUBE_CURATED = [
  // Verified single studio tracks (zero live streams, zero multi-hour mixes)
  yt('De9VIp37CjY', 'Hola Amigo (feat. Seedhe Maut)', 'KR$NA', 'Hip-Hop', '#DC2626', false, 243, 100),
  yt('BddP6PYo2gs', 'Kesariya (From "Brahmāstra")', 'Arijit Singh & Pritam', 'Hindi', '#B85C27', false, 173, 94),
  yt('uChhQpHMmXE', 'Aaye Haaye', 'Karan Aujla', 'Punjabi', '#EA580C', false, 199, 108),
  yt('fHI8X4OXluQ', 'Blinding Lights', 'The Weeknd', 'Pop', '#A64B63', false, 204, 171),
  yt('Vs64cZbeY88', 'Seven (feat. Latto)', 'Jung Kook', 'K-Pop', '#EC4899', false, 185, 125),
  yt('2g5xkLqIElU', 'Borderline', 'Tame Impala', 'Indie / Pop', '#6D28D9', false, 238, 98),
  yt('IJSK_R0ZkGk', 'Instant Crush (feat. Julian Casablancas)', 'Daft Punk', 'Electronic', '#0F766E', false, 341, 110),
  yt('mjP-si5Fy6k', 'Music is Better', 'RÜFÜS DU SOL', 'House', '#0D9488', false, 237, 120),
  yt('zyXmsVwZqX4', 'Why We Lose (feat. Coleman Trapp)', 'Cartoon, Jéja', 'Electronic', '#B85C27', false, 213, 174),
  yt('tKGKQPgQ9mY', 'Nuvole Bianche (Piano)', 'Ludovico Einaudi · Nathan Wu', 'Classical', '#3F6F58', false, 352, 68),
  yt('PJeDIwD-VFg', 'Blue in Green', 'Miles Davis', 'Jazz & Acoustic', '#78350F', false, 215, 76),
  yt('OzLhXesNkCI', 'Dream Is Collapsing', 'Hans Zimmer', 'Ambient', '#0E7490', false, 144, 120),
];

export const YOUTUBE_GENRES = [
  'All',
  'Hip-Hop',
  'Hindi',
  'Punjabi',
  'Pop',
  'Indie / Pop',
  'K-Pop',
  'Electronic',
  'House',
  'Jazz & Acoustic',
  'Classical',
  'Ambient',
];

export const DEFAULT_TRACK = {
  id: 'yt-M6EbosvNCng',
  trackKey: 'yt-M6EbosvNCng',
  source: 'youtube',
  youtubeId: 'M6EbosvNCng',
  title: 'Cold Wind Blows',
  artist: 'Eminem',
  album: 'Recovery',
  genre: 'Hip-Hop',
  cover: 'https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg',
  ytThumb: 'https://is1-ssl.mzstatic.com/image/thumb/Music128/v4/95/a4/2c/95a42c0d-f3c8-c70d-3e3a-93cfa4a516d4/00602527394558.rgb.jpg/1200x1200bb.jpg',
  preserveAlbumArt: true,
  isTopic: true,
  isOriginalOfficial: true,
  isAudioTrack: true,
  isLive: false,
  duration: 304,
  bpm: 92,
  seedHex: '#0F766E',
};

export const ALL_INITIAL_TRACKS = [DEFAULT_TRACK, ...STUDIO_TRACKS, ...YOUTUBE_CURATED];

export const THEME_PRESETS = [
  { name: 'Ocean Glass', hex: '#00838F', palette: STUDIO_TRACKS[0].palette },
  { name: 'Solar Amber', hex: '#B85C27', palette: STUDIO_TRACKS[1].palette },
  { name: 'Basalt Jade', hex: '#0F766E', palette: STUDIO_TRACKS[2].palette },
  { name: 'Rose Quartz', hex: '#A64B63', palette: STUDIO_TRACKS[3].palette },
  { name: 'Sage Mist', hex: '#3F6F58', palette: STUDIO_TRACKS[4].palette },
];

export function paletteForHex(hex) {
  const match = THEME_PRESETS.find((t) => t.hex.toLowerCase() === (hex || '').toLowerCase());
  return match ? match.palette : THEME_PRESETS[0].palette;
}

export function extractYouTubeId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = url.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      const markerIdx = parts.findIndex((p) => p === 'embed' || p === 'shorts' || p === 'live' || p === 'v');
      if (markerIdx >= 0 && parts[markerIdx + 1] && /^[A-Za-z0-9_-]{11}$/.test(parts[markerIdx + 1])) {
        return parts[markerIdx + 1];
      }
    }
  } catch {
    // Fall through
  }
  return null;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}
