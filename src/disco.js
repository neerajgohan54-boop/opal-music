// Next-level 60fps Concert & Album-Art Lightstage renderer for Disco Fullscreen Mode.
// Lightweight 2D canvas with 5 distinct moods: aurora, prism, pulse, club, halo.

const BOKEH = Array.from({ length: 42 }, (_, i) => ({
  x: (Math.sin(i * 12.9898) * 43758.5453) % 1,
  y: (Math.sin(i * 78.233) * 19341.123) % 1,
  r: 1.5 + (i % 6) * 1.15,
  sp: 0.08 + (i % 7) * 0.032,
  ph: i * 1.37,
  c: i % 3,
})).map((b) => ({
  ...b,
  x: Math.abs(b.x),
  y: Math.abs(b.y),
}));

const SHARDS = Array.from({ length: 14 }, (_, i) => ({
  angle: (i / 14) * Math.PI * 2,
  dist: 0.24 + (i % 4) * 0.095,
  size: 16 + (i % 5) * 10,
  speed: 0.22 + (i % 3) * 0.11,
  c: i % 3,
}));

const SPARKLES = Array.from({ length: 78 }, (_, i) => ({
  row: Math.floor(i / 13) / 6,
  col: (i % 13) / 13,
  ph: i * 0.91,
  c: i % 3,
}));

let shockwaves = [];
let lastBeatPeak = 0;

function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || '#56d6e5').replace('#', '');
  if (clean.length !== 6) return `rgba(86, 214, 229, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function renderDiscoCanvas(ctx, w, h, opts) {
  if (!ctx || !w || !h) return;
  const {
    time = 0,
    beat = 0.2,
    fft = null,
    isPlaying = false,
    mode = 'aurora',
    palette = ['#56d6e5', '#ff2bd6', '#00ff9d'],
    px = 0,
    py = 0,
  } = opts || {};

  const c1 = palette[0] || '#56d6e5';
  const c2 = palette[1] || '#ff2bd6';
  const c3 = palette[2] || '#00ff9d';
  const cols = [c1, c2, c3];
  const minDim = Math.min(w, h);
  const cx = w * 0.5 + px * 26;
  const cy = h * 0.5 + py * 20;
  const artR = Math.min(minDim * 0.32, 220);

  ctx.clearRect(0, 0, w, h);

  // Trigger concentric shockwaves on rising bass peaks
  if (isPlaying && beat > 0.62 && beat > lastBeatPeak + 0.08 && shockwaves.length < 6) {
    shockwaves.push({ r: artR * 0.96, alpha: 0.72, c: Math.floor(time * 2) % 3, speed: 2.8 + beat * 3.8 });
  }
  lastBeatPeak = beat * 0.9 + lastBeatPeak * 0.1;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // 1. Subtle radial equalizer corona around the floating album art
  if (mode !== 'halo') {
    const rayCount = mode === 'club' ? 64 : 48;
    const baseLen = artR * (mode === 'pulse' ? 0.14 : 0.24);
    for (let i = 0; i < rayCount; i++) {
      const a = (i / rayCount) * Math.PI * 2 + time * (mode === 'club' ? 0.28 : 0.09);
      const spec = fft ? (fft[Math.floor((i / rayCount) * fft.length * 0.7)] || 0) / 255 : (0.35 + 0.35 * Math.sin(i * 0.8 + time * 4.2));
      const amp = (0.15 + beat * 0.55 + spec * 0.95) * baseLen;
      const r0 = artR * 1.02;
      const r1 = r0 + amp;
      ctx.strokeStyle = hexToRgba(cols[i % 3], isPlaying ? 0.22 + spec * 0.42 : 0.1);
      ctx.lineWidth = mode === 'club' ? 2.6 : 1.9;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
    }
  }

  // 2. Mode-specific next-level concert lighting effects
  if (mode === 'aurora') {
    for (let band = 0; band < 3; band++) {
      ctx.beginPath();
      const yBase = h * (0.32 + band * 0.2);
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 28) {
        const wave = Math.sin(x * 0.0045 + time * (0.55 + band * 0.16) + band * 2.1) * (58 + beat * 64);
        const wave2 = Math.cos(x * 0.008 - time * 0.35 + band) * 32;
        ctx.lineTo(x, yBase + wave + wave2 + py * 32);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, yBase - 120, 0, yBase + 160);
      grad.addColorStop(0, hexToRgba(cols[band], 0));
      grad.addColorStop(0.45, hexToRgba(cols[band], 0.1 + beat * 0.12));
      grad.addColorStop(1, hexToRgba(cols[(band + 1) % 3], 0));
      ctx.fillStyle = grad;
      ctx.fill();
    }
  } else if (mode === 'prism') {
    SHARDS.forEach((s) => {
      const ang = s.angle + time * s.speed;
      const dist = minDim * (s.dist + beat * 0.045);
      const sx = cx + Math.cos(ang) * dist;
      const sy = cy + Math.sin(ang) * dist;
      const sz = s.size * (0.85 + beat * 0.45);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(ang * 1.4 + time * 0.6);
      ctx.beginPath();
      ctx.moveTo(0, -sz);
      ctx.lineTo(sz * 0.52, 0);
      ctx.lineTo(0, sz);
      ctx.lineTo(-sz * 0.52, 0);
      ctx.closePath();
      ctx.strokeStyle = hexToRgba(cols[s.c], 0.34 + beat * 0.4);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = hexToRgba(cols[(s.c + 1) % 3], 0.06 + beat * 0.09);
      ctx.fill();
      ctx.restore();
    });
  } else if (mode === 'club') {
    // Rotating disco mirror-ball sparkle floor/ceiling beams
    for (let i = 0; i < SPARKLES.length; i++) {
      const sp = SPARKLES[i];
      const ang = sp.col * Math.PI * 2 + time * 0.24;
      const rad = (0.14 + sp.row * 0.72) * Math.max(w, h) * 0.55;
      const sx = cx + Math.cos(ang) * rad;
      const sy = cy + Math.sin(ang) * rad * 0.62;
      const twinkle = Math.max(0, Math.sin(time * 3.6 + sp.ph));
      const r = (1.6 + twinkle * 3.8 + beat * 2.2);
      ctx.fillStyle = hexToRgba(cols[sp.c], (0.08 + twinkle * 0.45) * (0.45 + beat * 0.7));
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Sweeping corner concert lasers
    for (let l = 0; l < 4; l++) {
      const ox = l < 2 ? w * 0.06 : w * 0.94;
      const oy = h * 0.02;
      const sweep = Math.sin(time * (0.9 + l * 0.23) + l * 1.6) * 0.42;
      const baseAngle = l < 2 ? Math.PI * 0.3 + sweep : Math.PI * 0.7 - sweep;
      const ex = ox + Math.cos(baseAngle) * h * 1.45;
      const ey = oy + Math.sin(baseAngle) * h * 1.45;
      const lg = ctx.createLinearGradient(ox, oy, ex, ey);
      lg.addColorStop(0, hexToRgba(cols[l % 3], 0.32 + beat * 0.32));
      lg.addColorStop(0.65, hexToRgba(cols[l % 3], 0.06 + beat * 0.08));
      lg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.strokeStyle = lg;
      ctx.lineWidth = 3 + beat * 5;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
  } else if (mode === 'halo') {
    const grad = ctx.createRadialGradient(cx, cy, artR * 0.9, cx, cy, artR * (1.85 + beat * 0.45));
    grad.addColorStop(0, hexToRgba(c1, 0.42 + beat * 0.3));
    grad.addColorStop(0.42, hexToRgba(c2, 0.18 + beat * 0.16));
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, artR * (1.85 + beat * 0.45), 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Concentric Beat Shockwave Rings (all modes except halo)
  if (mode !== 'halo') {
    shockwaves = shockwaves.filter((sw) => sw.alpha > 0.02);
    shockwaves.forEach((sw) => {
      sw.r += sw.speed * (mode === 'pulse' ? 1.4 : 1);
      sw.alpha *= mode === 'pulse' ? 0.972 : 0.955;
      ctx.strokeStyle = hexToRgba(cols[sw.c], sw.alpha * (mode === 'pulse' ? 0.85 : 0.48));
      ctx.lineWidth = mode === 'pulse' ? 2.6 : 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, sw.r, 0, Math.PI * 2);
      ctx.stroke();
    });
  }

  // 4. Floating luminous bokeh particles drifting softly in 3D parallax
  BOKEH.forEach((b) => {
    const yy = ((b.y - time * b.sp * 0.12) % 1 + 1) % 1;
    const xx = ((b.x + Math.sin(time * 0.4 + b.ph) * 0.025) % 1 + 1) % 1;
    const bx = xx * w + px * (14 + b.r * 3);
    const by = yy * h + py * (12 + b.r * 2);
    const alpha = (0.14 + beat * 0.3) * (0.65 + 0.35 * Math.sin(time * 2.1 + b.ph));
    ctx.fillStyle = hexToRgba(cols[b.c], alpha);
    ctx.beginPath();
    ctx.arc(bx, by, b.r * (0.85 + beat * 0.4), 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.restore();
}
