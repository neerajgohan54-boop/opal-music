// 12-Mode Interactive 60fps Audio Visualizer Studio + Fullscreen Hypnotic Deep-Space Engine
export const VIZ_MODES = [
  { id: 'bars', label: 'Bars' },
  { id: 'orb', label: 'Orb' },
  { id: 'wave', label: 'Wave' },
  { id: 'mirror', label: 'Mirror' },
  { id: 'galaxy', label: 'Galaxy' },
  { id: 'space', label: 'Space' },
  { id: 'earth', label: 'Earth' },
  { id: 'milkyway', label: 'Milky Way' },
  { id: 'wormhole', label: 'Wormhole' },
  { id: 'supernova', label: 'Supernova' },
  { id: 'helix', label: 'Helix' },
  { id: 'aurora', label: 'Aurora' },
];

const peakCaps = new Float32Array(48);

// Pre-seeded stylized Earth landmass blobs [lonDeg, latDeg, radLon, radLat, color]
const EARTH_LAND = [
  // North America
  [-105, 42, 22, 16, '#2f8f5b'], [-94, 52, 24, 10, '#3da369'], [-120, 56, 16, 10, '#347d58'], [-98, 26, 10, 11, '#4d9b58'], [-42, 70, 16, 9, '#c8dce8'],
  // South America
  [-62, -10, 15, 16, '#268452'], [-56, -26, 10, 14, '#369458'], [-68, -42, 6, 12, '#4f8c5c'],
  // Europe
  [12, 50, 18, 10, '#3d9960'], [24, 62, 18, 8, '#387e5a'], [2, 46, 10, 8, '#4ba567'],
  // Africa
  [14, 16, 20, 14, '#9b9454'], [24, 2, 14, 14, '#2f8a53'], [24, -18, 12, 14, '#4c9253'], [36, 12, 11, 10, '#7c8f4c'],
  // Asia & India
  [78, 22, 11, 12, '#3a955a'], [68, 48, 28, 14, '#3c8559'], [108, 56, 34, 13, '#397b55'], [106, 32, 20, 14, '#479b60'], [46, 24, 12, 9, '#a8965d'], [122, 16, 8, 9, '#2c8a58'],
  // Japan & SE islands
  [138, 36, 5, 7, '#4ca86c'], [114, -2, 12, 4, '#2c8c58'],
  // Australia & NZ
  [134, -25, 17, 11, '#9c7c4e'], [148, -28, 7, 8, '#468d54'],
  // Antarctica
  [0, -82, 180, 10, '#cfe2ef'],
];

// City light clusters [lonDeg, latDeg, spread, count]
const EARTH_CITIES = [
  [-78, 38, 8, 9], [-118, 35, 5, 6], [-46, -22, 5, 6],
  [6, 50, 10, 11], [31, 30, 5, 5], [77, 21, 9, 12],
  [118, 32, 9, 12], [139, 36, 4, 7], [151, -33, 4, 4],
];

// Pre-seeded drifting cloud streaks [lonDeg, latDeg, lenLon, thick]
const EARTH_CLOUDS = Array.from({ length: 24 }, (_, i) => ({
  lon: (i * 53) % 360 - 180,
  lat: Math.sin(i * 1.9) * 58,
  len: 18 + (i % 5) * 9,
  thick: 3.5 + (i % 3) * 1.8,
}));

// Pre-seeded 4-arm barred spiral Milky Way galaxy (460 deterministic stars + dust knots)
const MILKYWAY_STARS = Array.from({ length: 460 }, (_, i) => {
  const isBar = i < 72;
  const arm = i % 4;
  const seedA = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
  const rand1 = seedA - Math.floor(seedA);
  const seedB = Math.sin(i * 78.233 + 1.717) * 43758.5453;
  const rand2 = seedB - Math.floor(seedB);
  const seedC = Math.sin(i * 39.425 + 9.211) * 43758.5453;
  const rand3 = seedC - Math.floor(seedC);
  if (isBar) {
    const r = Math.pow(rand1, 1.4) * 0.24;
    const ang = (rand2 - 0.5) * 0.7 + (i % 2 === 0 ? 0 : Math.PI);
    return { r, ang, z: (rand3 - 0.5) * 0.08, size: 1.0 + rand2 * 2.2, type: 0 };
  }
  const r = 0.1 + Math.pow(rand1, 0.88) * 0.9;
  const scatter = (rand2 - 0.5) * (0.34 + r * 0.36);
  const ang = arm * (Math.PI / 2) + r * 3.8 + scatter;
  const type = rand3 > 0.84 ? 3 : (rand3 > 0.56 ? 2 : 1);
  return { r, ang, z: (rand2 - 0.5) * 0.06 * (1 - r * 0.6), size: 0.7 + rand3 * 2.0, type };
});

// Pre-seeded deep-space parallax starfield (3D coordinates)
const STARS = Array.from({ length: 240 }, (_, i) => ({
  x: (Math.sin(i * 127.1 + 1.3) * 0.5) * 2.2,
  y: (Math.cos(i * 311.7 + 2.7) * 0.5) * 2.2,
  z: (i % 100) / 100 + 0.05,
  size: (i % 5 === 0) ? 2.4 : (i % 3 === 0 ? 1.5 : 1.0),
  tintIdx: i % 3,
}));

const shockwaves = [];
const sparkles = [];
let lastWaveEnergy = 0;

export function spawnSpaceSparkles(normX, normY, palette = ['#56d6e5', '#ff2bd6', '#00ff9d'], count = 6) {
  for (let i = 0; i < count; i++) {
    if (sparkles.length > 90) sparkles.shift();
    const ang = Math.random() * Math.PI * 2;
    const spd = 0.0008 + Math.random() * 0.0028;
    sparkles.push({
      x: normX,
      y: normY,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      life: 1,
      size: 1.8 + Math.random() * 3.4,
      col: palette[i % palette.length] || '#ffffff',
    });
  }
}

function hexToHsl(hex) {
  const clean = String(hex || '#56d6e5').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, Math.min(95, Math.max(58, s * 100)), Math.min(72, Math.max(52, l * 100))];
}

function shiftedColor(hex, degOffset, alpha = 1) {
  const [h, s, l] = hexToHsl(hex);
  const hue = (h + degOffset + 360) % 360;
  return alpha < 1
    ? `hsla(${hue.toFixed(1)}, ${s.toFixed(0)}%, ${l.toFixed(0)}%, ${alpha})`
    : `hsl(${hue.toFixed(1)}, ${s.toFixed(0)}%, ${l.toFixed(0)}%)`;
}

function makeSpectrumValues(count, fft, isPlaying, phase, bpm) {
  const vals = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    let mag = 0.08;
    if (fft) {
      const bin = Math.min(fft.length - 1, Math.floor((i / count) * fft.length * 0.78));
      mag = Math.max(0.08, fft[bin] / 255);
    } else if (isPlaying) {
      const beat = (bpm || 90) / 60;
      const env = Math.sin(phase * 0.9 * beat + i * 0.34) * 0.5 + 0.5;
      const sub = Math.cos(phase * 1.45 - i * 0.19) * 0.5 + 0.5;
      const spark = Math.sin(phase * 2.2 + i * 0.7) * 0.16 + 0.16;
      mag = Math.min(1, 0.16 + env * sub * 0.66 * (1 - (Math.abs(i - count / 2) / count) * 0.42) + spark * 0.25);
    }
    vals[i] = mag;
    sum += mag;
  }
  return { vals, energy: sum / count };
}

function drawEarthScene(ctx, cx, cy, R, { vals, energy, phase, p1, p2, p3, isLow, isFullscreen }) {
  const rotLon = (phase * 14) % 360;
  const cloudRot = (phase * 21) % 360;
  const tilt = 0.31; // Earth axial tilt (~18°)
  const ringRx = R * (isFullscreen ? 1.58 : 1.72);
  const ringRy = R * (isFullscreen ? 0.42 : 0.48);

  const project = (lonDeg, latDeg, spinOffset) => {
    const lon = ((lonDeg + spinOffset) * Math.PI) / 180;
    const lat = (latDeg * Math.PI) / 180;
    const x0 = Math.cos(lat) * Math.sin(lon);
    const y0 = -Math.sin(lat);
    const z0 = Math.cos(lat) * Math.cos(lon);
    // Slight axial tilt in screen plane
    const x = x0 * Math.cos(tilt) - y0 * Math.sin(tilt);
    const y = x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
    return { x: cx + x * R, y: cy + y * R, z: z0, nx: x, ny: y };
  };

  // 1. Outer atmospheric halo glowing behind Earth
  const atmo = ctx.createRadialGradient(cx, cy, R * 0.78, cx, cy, R * 1.48);
  atmo.addColorStop(0, 'rgba(56, 189, 248, 0.52)');
  atmo.addColorStop(0.45, shiftedColor(p1, 18, 0.22 + energy * 0.16));
  atmo.addColorStop(1, 'transparent');
  ctx.fillStyle = atmo;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.48, 0, Math.PI * 2);
  ctx.fill();

  // Helper to draw back or front half of the tilted orbital spectrum ring
  const drawOrbitHalf = (isFront) => {
    const spikes = isFullscreen ? (isLow ? 42 : 68) : 34;
    ctx.save();
    ctx.strokeStyle = isFront ? shiftedColor(p1, phase * 4, 0.75) : shiftedColor(p2, -phase * 3, 0.34);
    ctx.lineWidth = isFront ? 1.8 : 1.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, ringRx, ringRy, -0.18, isFront ? 0 : Math.PI, isFront ? Math.PI : Math.PI * 2);
    ctx.stroke();

    const angOff = -0.18;
    const cosA = Math.cos(angOff);
    const sinA = Math.sin(angOff);
    for (let i = 0; i < spikes; i++) {
      const t = (i / spikes) * Math.PI * 2 + phase * 0.12;
      const sinT = Math.sin(t);
      if ((isFront && sinT < 0) || (!isFront && sinT >= 0)) continue;
      const lx = Math.cos(t) * ringRx;
      const ly = sinT * ringRy;
      const bx = cx + lx * cosA - ly * sinA;
      const by = cy + lx * sinA + ly * cosA;
      const h = (isFullscreen ? 8 : 3) + vals[i % vals.length] * (isFullscreen ? 38 : 11);
      ctx.strokeStyle = shiftedColor(i % 2 === 0 ? p1 : (i % 3 === 0 ? p3 : p2), phase * 4 + i * 3, isFront ? 0.92 : 0.4);
      ctx.lineWidth = isFullscreen ? 2.6 : 1.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + (bx - cx) / ringRx * h * 0.45, by - h);
      ctx.stroke();
    }

    // Glowing orbiting satellite dots
    for (let s = 0; s < (isFullscreen ? 3 : 2); s++) {
      const t = phase * (0.28 + s * 0.09) + s * 2.1;
      const sinT = Math.sin(t);
      if ((isFront && sinT < 0) || (!isFront && sinT >= 0)) continue;
      const lx = Math.cos(t) * ringRx;
      const ly = sinT * ringRy;
      const sx = cx + lx * cosA - ly * sinA;
      const sy = cy + lx * sinA + ly * cosA;
      ctx.fillStyle = s === 0 ? '#ffffff' : p3;
      ctx.beginPath();
      ctx.arc(sx, sy, isFullscreen ? 4.2 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  // 2. Back half of orbital spectrum ring (behind planet)
  drawOrbitHalf(false);

  // 3. Clipped Planet Earth sphere
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();

  // Deep ocean gradient (sunlit sapphire/cyan from top-right)
  const ocean = ctx.createRadialGradient(cx + R * 0.36, cy - R * 0.32, R * 0.08, cx, cy, R * 1.18);
  ocean.addColorStop(0, '#38bdf8');
  ocean.addColorStop(0.4, '#0369a1');
  ocean.addColorStop(0.82, '#082f49');
  ocean.addColorStop(1, '#020b18');
  ctx.fillStyle = ocean;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

  // Rotating stylized continents
  EARTH_LAND.forEach(([lon, lat, rLon, rLat, col]) => {
    const pt = project(lon, lat, rotLon);
    if (pt.z < -0.15) return;
    const foreshorten = Math.max(0.18, pt.z);
    ctx.save();
    ctx.translate(pt.x, pt.y);
    ctx.rotate(tilt);
    ctx.fillStyle = col;
    ctx.globalAlpha = Math.min(0.96, 0.45 + pt.z * 0.6);
    ctx.beginPath();
    ctx.ellipse(0, 0, (rLon / 90) * R * foreshorten * 1.15, (rLat / 90) * R * 1.18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  // Drifting translucent cloud wisps
  if (!isLow) {
    EARTH_CLOUDS.forEach((c) => {
      const pt = project(c.lon, c.lat, cloudRot);
      if (pt.z < 0.05) return;
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(tilt);
      ctx.fillStyle = 'rgba(240, 249, 255, 0.34)';
      ctx.beginPath();
      ctx.ellipse(0, 0, (c.len / 90) * R * Math.max(0.25, pt.z), (c.thick / 90) * R, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  // Night-side terminator shadow (left/bottom hemisphere)
  const night = ctx.createRadialGradient(cx + R * 0.55, cy - R * 0.38, R * 0.15, cx - R * 0.2, cy + R * 0.2, R * 1.25);
  night.addColorStop(0, 'rgba(0,0,0,0)');
  night.addColorStop(0.55, 'rgba(2, 8, 22, 0.22)');
  night.addColorStop(0.84, 'rgba(2, 6, 18, 0.72)');
  night.addColorStop(1, 'rgba(1, 3, 12, 0.88)');
  ctx.fillStyle = night;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

  // Shimmering warm golden city lights on the dark hemisphere pulsing gently to audio
  const lightBoost = 0.55 + energy * 0.45;
  EARTH_CITIES.forEach(([lon, lat, spread, cnt]) => {
    for (let j = 0; j < cnt; j++) {
      const dLon = lon + Math.sin(j * 9.3 + lon) * spread;
      const dLat = lat + Math.cos(j * 6.7 + lat) * (spread * 0.7);
      const pt = project(dLon, dLat, rotLon);
      if (pt.z < 0.08 || pt.nx > 0.28) continue; // visible on night side only
      ctx.fillStyle = j % 3 === 0 ? '#fde68a' : '#f59e0b';
      ctx.globalAlpha = Math.min(1, lightBoost * pt.z * (0.6 - pt.nx * 0.5));
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isFullscreen ? 2.1 : 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  ctx.globalAlpha = 1;

  // Inner blue Fresnel atmospheric rim
  const rim = ctx.createRadialGradient(cx, cy, R * 0.74, cx, cy, R);
  rim.addColorStop(0, 'transparent');
  rim.addColorStop(0.82, 'rgba(56, 189, 248, 0.16)');
  rim.addColorStop(1, 'rgba(125, 211, 252, 0.78)');
  ctx.fillStyle = rim;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  ctx.restore();

  // 4. Front half of orbital spectrum ring (in front of planet!)
  drawOrbitHalf(true);
}

function drawMilkyWayScene(ctx, cx, cy, maxR, { vals, energy, phase, p1, p2, p3, px = 0, py = 0, isLow, isFullscreen }) {
  const spin = phase * 0.16;
  const tilt = isFullscreen ? Math.max(0.22, Math.min(0.68, 0.36 + py * 0.28)) : 0.28;
  const yaw = isFullscreen ? -0.24 + px * 0.22 : -0.14;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  // 1. Soft tilted galactic dust plane glow
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(yaw);
  const plane = ctx.createRadialGradient(0, 0, maxR * 0.04, 0, 0, maxR * 1.1);
  plane.addColorStop(0, `rgba(255, 244, 214, ${0.42 + energy * 0.2})`);
  plane.addColorStop(0.24, shiftedColor(p1, phase * 3, 0.28 + energy * 0.14));
  plane.addColorStop(0.6, shiftedColor(p2, -phase * 2, 0.16 + energy * 0.1));
  plane.addColorStop(1, 'transparent');
  ctx.save();
  ctx.scale(1, tilt + 0.08);
  ctx.fillStyle = plane;
  ctx.beginPath();
  ctx.arc(0, 0, maxR * 1.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.restore();

  // 2. Audio-reactive barred spiral arm dust ribbons & stars
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const limit = isLow ? 170 : (isFullscreen ? MILKYWAY_STARS.length : 260);
  const pulseR = 1 + energy * 0.12;
  for (let i = 0; i < limit; i++) {
    const s = MILKYWAY_STARS[i];
    const spec = vals[i % vals.length] || 0.2;
    const rad = s.r * maxR * pulseR * (1 + spec * 0.04);
    const a = s.ang + spin * (1.25 - s.r * 0.45);
    const lx = Math.cos(a) * rad;
    const ly = Math.sin(a) * rad * tilt + s.z * maxR;
    const x = cx + lx * cosY - ly * sinY;
    const y = cy + lx * sinY + ly * cosY;

    let col = '#ffffff';
    if (s.type === 0) col = '#fde68a'; // golden galactic bar/core
    else if (s.type === 2) col = shiftedColor(p1, phase * 4 + s.r * 45, 0.9);
    else if (s.type === 3) col = shiftedColor(p2, -phase * 3 + s.r * 65, 0.85);
    else col = '#e0f2fe';

    const sz = s.size * (isFullscreen ? (0.85 + spec * 0.95) : 0.65);
    ctx.globalAlpha = s.type === 0 ? Math.min(1, 0.68 + energy * 0.3) : Math.min(0.95, 0.38 + spec * 0.58);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(x, y, sz, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Soft glowing nebula knots swirling along the 4 spiral arms
  if (!isLow) {
    for (let arm = 0; arm < 4; arm++) {
      for (let k = 1; k <= 3; k++) {
        const rr = (k * 0.27) * maxR;
        const aa = arm * (Math.PI / 2) + (k * 0.27) * 3.8 + spin * (1.15 - k * 0.14);
        const lx = Math.cos(aa) * rr;
        const ly = Math.sin(aa) * rr * tilt;
        const nx = cx + lx * cosY - ly * sinY;
        const ny = cy + lx * sinY + ly * cosY;
        const nr = (isFullscreen ? 42 : 16) + energy * (isFullscreen ? 26 : 8);
        const g = ctx.createRadialGradient(nx, ny, 0, nx, ny, nr);
        g.addColorStop(0, shiftedColor([p1, p2, p3][arm % 3], phase * 5 + arm * 40, 0.18 + energy * 0.12));
        g.addColorStop(1, 'transparent');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(nx, ny, nr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 4. Luminous galactic core pulse
  const coreR = maxR * (0.14 + energy * 0.08);
  const core = ctx.createRadialGradient(cx, cy, 1, cx, cy, coreR);
  core.addColorStop(0, '#fffdf5');
  core.addColorStop(0.28, 'rgba(254, 240, 138, 0.72)');
  core.addColorStop(0.65, shiftedColor(p1, phase * 4, 0.28));
  core.addColorStop(1, 'transparent');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function renderVisualizer(ctx, w, h, opts) {
  const {
    mode = 'bars',
    fft = null,
    isPlaying = false,
    phase = 0,
    bpm = 90,
    primaryCol = '#56d6e5',
    accentCol = '#ff2bd6',
    tertiaryCol = '#00ff9d',
    px = 0,
    py = 0,
    pointerActive = false,
  } = opts || {};

  ctx.clearRect(0, 0, w, h);
  const drift = phase * 4.2;
  const cA = shiftedColor(primaryCol, Math.sin(phase * 0.08) * 32 + px * 24);
  const cB = shiftedColor(accentCol, (drift + py * 40) % 360);
  const cC = shiftedColor(tertiaryCol, -drift * 0.7);

  // Crisp subtle cursor spotlight halo inside the visualizer canvas (no blur!)
  if (pointerActive) {
    const sx = (px * 0.5 + 0.5) * w;
    const sy = (py * 0.5 + 0.5) * h;
    const sg = ctx.createRadialGradient(sx, sy, 2, sx, sy, Math.min(w, h) * 0.55);
    sg.addColorStop(0, shiftedColor(primaryCol, drift * 0.5, 0.24));
    sg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, 0, w, h);
  }

  ctx.save();
  if (pointerActive && mode !== 'bars') {
    ctx.translate(px * 8, py * 5);
  }

  const drawOverlaySparkles = () => {
    for (let i = sparkles.length - 1; i >= 0; i--) {
      const sp = sparkles[i];
      sp.x += sp.vx * 1.9;
      sp.y += sp.vy * 1.9;
      sp.life -= 0.025;
      if (sp.life <= 0) {
        sparkles.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = Math.max(0, sp.life);
      ctx.fillStyle = sp.col;
      ctx.beginPath();
      ctx.arc(sp.x * w, sp.y * h, sp.size * sp.life, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };

  if (mode === 'earth') {
    const { vals, energy } = makeSpectrumValues(48, fft, isPlaying, phase, bpm);
    drawEarthScene(ctx, w / 2 + px * 10, h / 2 + py * 6, Math.min(w, h) * 0.38, {
      vals,
      energy,
      phase,
      p1: primaryCol,
      p2: accentCol,
      p3: tertiaryCol,
      isLow: false,
      isFullscreen: false,
    });
    drawOverlaySparkles();
    ctx.restore();
    return energy;
  }

  if (mode === 'milkyway') {
    const { vals, energy } = makeSpectrumValues(48, fft, isPlaying, phase, bpm);
    drawMilkyWayScene(ctx, w / 2, h / 2, Math.min(w * 0.44, h * 1.45), {
      vals,
      energy,
      phase,
      p1: primaryCol,
      p2: accentCol,
      p3: tertiaryCol,
      px,
      py,
      isLow: false,
      isFullscreen: false,
    });
    drawOverlaySparkles();
    ctx.restore();
    return energy;
  }

  ctx.restore();
  drawOverlaySparkles();

  if (mode === 'space') {
    const count = 48;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const cx = w / 2;
    const cy = h / 2;

    // Tiny swirling nebula + warp stars + dual ring mandala
    const bgGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(w, h) * 0.55);
    bgGrad.addColorStop(0, shiftedColor(primaryCol, drift * 0.6, 0.28));
    bgGrad.addColorStop(0.5, shiftedColor(accentCol, -drift * 0.4, 0.14));
    bgGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < 42; i++) {
      const s = STARS[i];
      const depth = ((s.z - (phase * 0.008 * (isPlaying ? 1 + energy * 1.4 : 0.25))) % 1 + 1) % 1;
      const sx = cx + (s.x / (depth + 0.12)) * w * 0.28;
      const sy = cy + (s.y / (depth + 0.12)) * h * 0.48;
      if (sx < 0 || sx > w || sy < 0 || sy > h) continue;
      ctx.fillStyle = i % 3 === 0 ? cA : (i % 3 === 1 ? cB : '#ffffff');
      ctx.globalAlpha = Math.min(1, (1 - depth) * 1.2);
      ctx.beginPath();
      ctx.arc(sx, sy, s.size * (1.2 - depth * 0.8), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    const baseR = Math.min(w, h) * 0.24 + energy * 6;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + phase * 0.28;
      const len = 5 + vals[i] * Math.min(w, h) * 0.24;
      ctx.strokeStyle = i % 2 === 0 ? cA : cB;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * baseR, cy + Math.sin(ang) * baseR);
      ctx.lineTo(cx + Math.cos(ang) * (baseR + len), cy + Math.sin(ang) * (baseR + len));
      ctx.stroke();
    }
    return energy;
  }

  if (mode === 'orb') {
    const count = 48;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const cx = w / 2;
    const cy = h / 2;
    const baseR = Math.min(w, h) * 0.24 + energy * 5;

    const glow = ctx.createRadialGradient(cx, cy, baseR * 0.3, cx, cy, baseR * 2.6);
    glow.addColorStop(0, shiftedColor(primaryCol, drift * 0.5, 0.42));
    glow.addColorStop(0.55, shiftedColor(accentCol, -drift * 0.5, 0.2));
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR * 2.6, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + phase * 0.2;
      const len = 6 + vals[i] * Math.min(w, h) * 0.25;
      ctx.strokeStyle = i % 3 === 0 ? cB : (i % 3 === 1 ? cA : cC);
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * baseR, cy + Math.sin(ang) * baseR);
      ctx.lineTo(cx + Math.cos(ang) * (baseR + len), cy + Math.sin(ang) * (baseR + len));
      ctx.stroke();
    }

    ctx.strokeStyle = cA;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR - 2, 0, Math.PI * 2);
    ctx.stroke();
    return energy;
  }

  if (mode === 'wave') {
    const count = 48;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const layers = [
      { col: cB, amp: 0.44, speed: 1.0, freq: 0.045, width: 2.5, alpha: 0.72 },
      { col: cA, amp: 0.36, speed: 1.45, freq: 0.06, width: 2.8, alpha: 0.92 },
      { col: cC, amp: 0.26, speed: -0.9, freq: 0.08, width: 2, alpha: 0.68 },
    ];
    layers.forEach((L, li) => {
      ctx.save();
      ctx.globalAlpha = L.alpha;
      ctx.strokeStyle = L.col;
      ctx.lineWidth = L.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let x = 0; x <= w; x += 6) {
        const idx = Math.min(count - 1, Math.floor((x / w) * count));
        const mod = vals[idx] * L.amp * h;
        const y = h / 2 + Math.sin(x * L.freq + phase * L.speed + li * 1.4) * mod * (0.65 + energy * 0.55);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    });
    return energy;
  }

  if (mode === 'mirror') {
    const count = 44;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const half = count / 2;
    const gap = 3;
    const barW = Math.max(2, (w - gap * (count - 1)) / count);
    for (let i = 0; i < count; i++) {
      const dist = Math.abs(i - half) / half;
      const mag = vals[Math.min(count - 1, Math.floor(dist * count * 0.75))];
      const bh = Math.max(4, mag * (h * 0.44));
      const x = i * (barW + gap);
      const gradTop = ctx.createLinearGradient(0, h / 2 - bh, 0, h / 2);
      gradTop.addColorStop(0, cB);
      gradTop.addColorStop(1, cA);
      ctx.fillStyle = gradTop;
      ctx.beginPath();
      ctx.roundRect(x, h / 2 - bh, barW, bh, barW / 2);
      ctx.fill();

      ctx.save();
      ctx.globalAlpha = 0.42;
      const gradBot = ctx.createLinearGradient(0, h / 2, 0, h / 2 + bh * 0.72);
      gradBot.addColorStop(0, cA);
      gradBot.addColorStop(1, cC);
      ctx.fillStyle = gradBot;
      ctx.beginPath();
      ctx.roundRect(x, h / 2 + 2, barW, bh * 0.72, barW / 2);
      ctx.fill();
      ctx.restore();
    }
    return energy;
  }

  if (mode === 'galaxy') {
    const count = 42;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const cx = w / 2;
    const cy = h / 2;

    for (let r = 1; r <= 3; r++) {
      const rad = (r * 14 + ((phase * 12) % 24)) * (0.7 + energy * 0.7);
      ctx.save();
      ctx.globalAlpha = Math.max(0, 0.35 - r * 0.09);
      ctx.strokeStyle = r === 1 ? cA : (r === 2 ? cB : cC);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rad * 2.2, rad * 0.55, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const orbitX = Math.cos(phase * (0.45 + t * 0.5) + i * 1.7) * (w * 0.44) * (0.35 + t * 0.65);
      const orbitY = Math.sin(phase * (0.7 + t * 0.4) + i * 2.3) * (h * 0.38);
      const size = 1.5 + vals[i] * 4.5;
      ctx.fillStyle = i % 3 === 0 ? cB : (i % 3 === 1 ? cA : cC);
      ctx.beginPath();
      ctx.arc(cx + orbitX, cy + orbitY, size, 0, Math.PI * 2);
      ctx.fill();
    }
    return energy;
  }

  if (mode === 'wormhole') {
    const count = 40;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const cx = w / 2;
    const cy = h / 2;
    for (let ring = 0; ring < 9; ring++) {
      const z = ((ring / 9 + phase * (0.016 + energy * 0.012)) % 1);
      const rx = z * w * 0.56;
      const ry = z * h * 0.54;
      ctx.save();
      ctx.globalAlpha = Math.sin(z * Math.PI) * 0.85;
      ctx.strokeStyle = shiftedColor(ring % 2 === 0 ? primaryCol : accentCol, drift * 0.6 + ring * 26);
      ctx.lineWidth = 1.2 + z * 2.8;
      ctx.beginPath();
      const rot = phase * (ring % 2 === 0 ? 0.14 : -0.11) + ring * 0.3;
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * Math.PI * 2 + rot;
        const wob = 1 + vals[i % count] * 0.22 * Math.sin(a * 4 + phase * 0.6);
        const x = cx + Math.cos(a) * rx * wob;
        const y = cy + Math.sin(a) * ry * wob;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }
    return energy;
  }

  if (mode === 'supernova') {
    const count = 48;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    const cx = w / 2;
    const cy = h / 2;
    const core = ctx.createRadialGradient(cx, cy, 2, cx, cy, Math.min(w, h) * (0.28 + energy * 0.2));
    core.addColorStop(0, '#ffffff');
    core.addColorStop(0.28, cA);
    core.addColorStop(0.65, shiftedColor(accentCol, drift, 0.25));
    core.addColorStop(1, 'transparent');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + phase * 0.15;
      const inner = 8 + (i % 3) * 6;
      const outer = inner + vals[i] * Math.min(w, h) * 0.48 * (0.8 + energy * 0.4);
      ctx.strokeStyle = shiftedColor(i % 3 === 0 ? primaryCol : (i % 3 === 1 ? accentCol : tertiaryCol), drift * 0.5 + i * 4);
      ctx.lineWidth = i % 4 === 0 ? 2.6 : 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
      ctx.stroke();
    }
    return energy;
  }

  if (mode === 'helix') {
    const count = 34;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const x = w * (0.06 + t * 0.88);
      const amp = h * (0.2 + vals[i] * 0.22);
      const s = Math.sin(t * Math.PI * 3.2 + phase * 0.9);
      const y1 = h / 2 + s * amp;
      const y2 = h / 2 - s * amp;
      ctx.strokeStyle = shiftedColor(primaryCol, drift * 0.4 + i * 8, 0.42);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
      ctx.stroke();

      ctx.fillStyle = cA;
      ctx.beginPath();
      ctx.arc(x, y1, 2.4 + vals[i] * 3.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = cB;
      ctx.beginPath();
      ctx.arc(x, y2, 2.4 + vals[i] * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    return energy;
  }

  if (mode === 'aurora') {
    const count = 42;
    const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
    for (let band = 0; band < 4; band++) {
      ctx.save();
      const colA = shiftedColor(band % 2 === 0 ? primaryCol : tertiaryCol, drift * 0.4 + band * 34, 0.34);
      const colB = shiftedColor(accentCol, -drift * 0.3 + band * 24, 0.02);
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, colB);
      grad.addColorStop(0.5, colA);
      grad.addColorStop(1, colB);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 8) {
        const idx = Math.min(count - 1, Math.floor((x / w) * count));
        const y = h * (0.28 + band * 0.14)
          + Math.sin(x * 0.015 + phase * (0.6 + band * 0.12) + band * 1.4) * (10 + vals[idx] * h * 0.22);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    return energy;
  }

  // Default: 'bars' with smooth hue shifting & peak-hold caps
  const bars = 40;
  const { vals, energy } = makeSpectrumValues(bars, fft, isPlaying, phase, bpm);
  const gap = 4;
  const barW = (w - gap * (bars - 1)) / bars;
  for (let i = 0; i < bars; i++) {
    const mag = vals[i];
    if (mag > peakCaps[i]) peakCaps[i] = mag;
    else peakCaps[i] = Math.max(mag, peakCaps[i] - 0.018);

    const bh = Math.max(5, mag * (h - 14));
    const x = i * (barW + gap);
    const y = (h - bh) / 2;
    const grad = ctx.createLinearGradient(0, y, 0, y + bh);
    grad.addColorStop(0, cB);
    grad.addColorStop(0.55, cA);
    grad.addColorStop(1, cC);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, bh, barW / 2);
    ctx.fill();

    const capY = (h - Math.max(6, peakCaps[i] * (h - 14))) / 2 - 3;
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.roundRect(x, Math.max(1, capY), barW, 2.5, 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  return energy;
}

// Hypnotic Fullscreen Deep-Space Visualizer matching the album artwork's extracted dominant colors
export function renderSpaceFullscreen(ctx, w, h, opts) {
  const {
    fft = null,
    isPlaying = false,
    phase = 0,
    bpm = 90,
    palette = ['#56d6e5', '#ff2bd6', '#00ff9d'],
    layout = 'center',
    mode = 'space',
    px = 0,
    py = 0,
    gfxTier = 'full',
  } = opts || {};

  const [p1, p2, p3] = palette;
  const isLow = gfxTier === 'low';
  const isMed = gfxTier === 'med';
  const count = isLow ? 42 : (isMed ? 56 : 72);
  const starLimit = isLow ? 60 : (isMed ? 130 : STARS.length);
  const { vals, energy } = makeSpectrumValues(count, fft, isPlaying, phase, bpm);
  const cx = (layout === 'split' ? w * 0.3 : w * 0.5) + px * w * 0.08;
  const cy = (layout === 'center' || layout === 'minimal' ? h * 0.44 : h * 0.48) + py * h * 0.08;
  const shift = phase * 5.4;

  // 1. Deep cosmic obsidian base with breathing artwork nebula clouds
  ctx.fillStyle = '#03050a';
  ctx.fillRect(0, 0, w, h);

  const cloudA = ctx.createRadialGradient(
    cx + Math.cos(phase * 0.14) * w * 0.14,
    cy + Math.sin(phase * 0.11) * h * 0.12,
    20,
    cx,
    cy,
    Math.max(w, h) * 0.66
  );
  cloudA.addColorStop(0, shiftedColor(p1, shift * 0.55, 0.36 + energy * 0.2));
  cloudA.addColorStop(0.45, shiftedColor(p2, -shift * 0.38, 0.2 + energy * 0.12));
  cloudA.addColorStop(1, 'transparent');
  ctx.fillStyle = cloudA;
  ctx.fillRect(0, 0, w, h);

  if (!isLow) {
    const cloudB = ctx.createRadialGradient(
      w * 0.78 + Math.sin(phase * 0.16) * w * 0.14,
      h * 0.68 + Math.cos(phase * 0.13) * h * 0.14,
      20,
      w * 0.65,
      h * 0.6,
      Math.max(w, h) * 0.56
    );
    cloudB.addColorStop(0, shiftedColor(p3, shift * 0.7, 0.28 + energy * 0.16));
    cloudB.addColorStop(0.55, shiftedColor(p1, shift * 0.25 + 60, 0.12));
    cloudB.addColorStop(1, 'transparent');
    ctx.fillStyle = cloudB;
    ctx.fillRect(0, 0, w, h);
  }

  // 2. Parallax warp starfield flying toward viewer (scales speed in wormhole/supernova)
  const warpBoost = mode === 'wormhole' ? 2.1 : (mode === 'supernova' ? 1.7 : 1.0);
  const speed = (isPlaying ? 0.0045 + energy * 0.009 : 0.0012) * warpBoost;
  for (let i = 0; i < starLimit; i++) {
    const s = STARS[i];
    const z = ((s.z - phase * speed * (0.7 + (i % 7) * 0.1)) % 1 + 1) % 1;
    const prevZ = Math.min(1, z + speed * (mode === 'wormhole' ? 8 : 4.5));
    const sx = cx + (s.x / (z + 0.08)) * w * 0.38;
    const sy = cy + (s.y / (z + 0.08)) * h * 0.44;
    if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) continue;
    const px0 = cx + (s.x / (prevZ + 0.08)) * w * 0.38;
    const py0 = cy + (s.y / (prevZ + 0.08)) * h * 0.44;
    const col = s.tintIdx === 0 ? shiftedColor(p1, shift * 0.4, 0.85) : (s.tintIdx === 1 ? shiftedColor(p2, -shift * 0.4, 0.8) : '#ffffff');
    ctx.globalAlpha = Math.min(1, (1 - z) * 1.15);
    ctx.strokeStyle = col;
    ctx.lineWidth = s.size * (1.25 - z * 0.7);
    ctx.beginPath();
    ctx.moveTo(px0, py0);
    ctx.lineTo(sx, sy);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 3. Mode-specific centerpiece cosmic spectacle
  const ringBase = Math.min(w, h) * (layout === 'minimal' ? 0.3 : 0.25) + energy * 14;

  if (mode === 'earth') {
    drawEarthScene(ctx, cx, cy, Math.min(w, h) * (layout === 'minimal' ? 0.39 : 0.34), {
      vals,
      energy,
      phase,
      p1,
      p2,
      p3,
      isLow,
      isFullscreen: true,
    });
  } else if (mode === 'milkyway') {
    drawMilkyWayScene(ctx, cx, cy, Math.max(w, h) * 0.56, {
      vals,
      energy,
      phase,
      p1,
      p2,
      p3,
      px,
      py,
      isLow,
      isFullscreen: true,
    });
  } else if (mode === 'wormhole') {
    for (let ring = 0; ring < (isLow ? 8 : 14); ring++) {
      const z = ((ring / (isLow ? 8 : 14) + phase * (0.012 + energy * 0.014)) % 1);
      const rad = Math.pow(z, 1.55) * Math.max(w, h) * 0.72 + 24;
      ctx.save();
      ctx.globalAlpha = Math.sin(z * Math.PI) * 0.78;
      ctx.strokeStyle = shiftedColor(ring % 3 === 0 ? p1 : (ring % 3 === 1 ? p2 : p3), shift * 0.8 + ring * 22);
      ctx.lineWidth = 1.6 + z * 4;
      ctx.beginPath();
      const sides = 12;
      const rot = phase * (ring % 2 === 0 ? 0.14 : -0.14) + ring * 0.24;
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2 + rot;
        const wob = 1 + vals[(i * 4) % count] * 0.18;
        const rx = cx + Math.cos(a) * rad * wob;
        const ry = cy + Math.sin(a) * rad * wob;
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.stroke();
      ctx.restore();
    }
  } else if (mode === 'supernova') {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + phase * 0.09;
      const r0 = ringBase * 0.65;
      const r1 = ringBase + vals[i] * Math.max(w, h) * 0.36 * (0.65 + energy * 0.75);
      ctx.strokeStyle = shiftedColor(i % 2 === 0 ? p1 : (i % 3 === 0 ? p3 : p2), shift + i * 5, 0.72);
      ctx.lineWidth = i % 3 === 0 ? 3.2 : 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.stroke();
    }
  } else if (mode === 'helix') {
    const rungs = isLow ? 28 : 48;
    for (let i = 0; i < rungs; i++) {
      const t = i / (rungs - 1);
      const x = w * t;
      const amp = h * (0.14 + vals[i % count] * 0.28);
      const s = Math.sin(t * Math.PI * 4 + phase * 0.65);
      const y1 = cy + s * amp;
      const y2 = cy - s * amp;
      ctx.strokeStyle = shiftedColor(p1, shift * 0.5 + i * 7, 0.38);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
      ctx.stroke();

      ctx.fillStyle = shiftedColor(p2, shift + i * 6, 0.9);
      ctx.beginPath();
      ctx.arc(x, y1, 3 + vals[i % count] * 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = shiftedColor(p3, -shift + i * 6, 0.9);
      ctx.beginPath();
      ctx.arc(x, y2, 3 + vals[i % count] * 5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (mode === 'aurora') {
    for (let band = 0; band < (isLow ? 3 : 5); band++) {
      ctx.save();
      const grad = ctx.createLinearGradient(0, h * 0.1, 0, h * 0.95);
      grad.addColorStop(0, 'transparent');
      grad.addColorStop(0.5, shiftedColor([p1, p2, p3][band % 3], shift * 0.5 + band * 28, 0.28 + energy * 0.18));
      grad.addColorStop(1, 'transparent');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 18) {
        const idx = Math.min(count - 1, Math.floor((x / w) * count));
        const y = h * (0.28 + band * 0.12)
          + Math.sin(x * 0.004 + phase * (0.45 + band * 0.12) + band * 1.7) * (40 + vals[idx] * 110);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  } else if (mode === 'wave' || mode === 'bars' || mode === 'mirror') {
    // Full-screen horizon spectrum blended with cosmic nebula
    const barCount = isLow ? 36 : 56;
    const step = w / barCount;
    for (let i = 0; i < barCount; i++) {
      const m = vals[i % count];
      const bh = 22 + m * h * (mode === 'wave' ? 0.34 : 0.42);
      const x = i * step + step * 0.18;
      const bw = Math.max(3, step * 0.64);
      const col = shiftedColor(i % 2 === 0 ? p1 : p2, shift * 0.6 + i * 3, 0.68);
      ctx.fillStyle = col;
      if (mode === 'mirror') {
        ctx.beginPath();
        ctx.roundRect(x, h * 0.5 - bh * 0.5, bw, bh, bw / 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.roundRect(x, h - bh, bw, bh, [bw / 2, bw / 2, 0, 0]);
        ctx.fill();
      }
    }
  } else {
    // 'space', 'orb', 'galaxy' — undulating aurora ribbons + dual rotating mandala halo
    for (let r = 0; r < (isLow ? 2 : 3); r++) {
      ctx.save();
      ctx.strokeStyle = shiftedColor([p1, p2, p3][r], shift * (r % 2 === 0 ? 0.6 : -0.5) + r * 28, 0.42 + energy * 0.25);
      ctx.lineWidth = 2.4 + energy * 2.2;
      ctx.beginPath();
      const baseY = h * (0.48 + (r - 1) * 0.14);
      for (let x = 0; x <= w; x += 16) {
        const idx = Math.min(count - 1, Math.floor((x / w) * count));
        const y = baseY
          + Math.sin(x * 0.0045 + phase * (0.55 + r * 0.2) + r * 1.9) * (34 + vals[idx] * 92)
          + Math.cos(x * 0.011 - phase * 0.35) * 18;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    for (let ring = 0; ring < 2; ring++) {
      const dir = ring === 0 ? 1 : -1;
      const rad = ringBase + ring * 26;
      ctx.save();
      ctx.strokeStyle = shiftedColor(ring === 0 ? p1 : p2, shift * dir * 0.7, 0.38);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();

      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + phase * 0.16 * dir;
        const spike = (ring === 0 ? 10 : 6) + vals[i] * (ring === 0 ? 96 : 64) * (0.65 + energy * 0.5);
        ctx.strokeStyle = shiftedColor(i % 2 === 0 ? p1 : (i % 3 === 0 ? p3 : p2), shift * 0.6 + i * 3.5, 0.85);
        ctx.lineWidth = ring === 0 ? 3.2 : 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad);
        ctx.lineTo(cx + Math.cos(ang) * (rad + spike), cy + Math.sin(ang) * (rad + spike));
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 4. Supernova expanding shockwave rings triggered on beat energy spikes
  if (isPlaying && energy - lastWaveEnergy > 0.075 && shockwaves.length < (isLow ? 2 : 5)) {
    shockwaves.push({ r: Math.min(w, h) * 0.2, alpha: 0.75, hue: shift });
  }
  lastWaveEnergy = energy;
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const sw = shockwaves[i];
    sw.r += 3.8 + energy * 4.5;
    sw.alpha -= 0.012;
    if (sw.alpha <= 0.01) {
      shockwaves.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.strokeStyle = shiftedColor(p1, sw.hue, sw.alpha * 0.55);
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(cx, cy, sw.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 5. Interactive touch / cursor sparkle trail
  for (let i = sparkles.length - 1; i >= 0; i--) {
    const sp = sparkles[i];
    sp.x += sp.vx;
    sp.y += sp.vy;
    sp.life -= 0.022;
    if (sp.life <= 0) {
      sparkles.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = sp.life;
    ctx.fillStyle = sp.col;
    ctx.beginPath();
    ctx.arc(sp.x * w, sp.y * h, sp.size * sp.life, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  return energy;
}
