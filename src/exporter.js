// Real Browser-Native Multi-Format Audio & 1280x720 RGB Visualizer Music Video Exporter.
// Produces genuine encoded files (.WAV, .AIFF, .M4A/.OGG/.WEBM audio, and .MP4/.WEBM video)
// strictly for original Studio compositions and user-uploaded local audio files.

import { encodeWavBlob, renderStudioTrackToBuffer } from './audio-engine.js';
import { renderVisualizer } from './visualizers.js';

export function encodeAiffBlob(audioBuffer) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numFrames = audioBuffer.length;
  const bytesPerSample = 2;
  const soundDataSize = numFrames * numChannels * bytesPerSample;
  const commChunkSize = 18;
  const ssndChunkSize = 8 + soundDataSize;
  const formSize = 4 + (8 + commChunkSize) + (8 + ssndChunkSize);
  const buffer = new ArrayBuffer(8 + formSize);
  const view = new DataView(buffer);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  // FORM header (big-endian AIFF)
  writeStr(0, 'FORM');
  view.setUint32(4, formSize, false);
  writeStr(8, 'AIFF');

  // COMM chunk
  writeStr(12, 'COMM');
  view.setUint32(16, commChunkSize, false);
  view.setUint16(20, numChannels, false);
  view.setUint32(22, numFrames, false);
  view.setUint16(26, 16, false);

  // 80-bit IEEE 754 extended float for sampleRate (supports 44100 / 48000 / 24000 cleanly)
  const exp = Math.floor(Math.log2(sampleRate));
  const mant = Math.round((sampleRate / Math.pow(2, exp)) * Math.pow(2, 31));
  view.setUint16(28, 16383 + exp, false);
  view.setUint32(30, mant >>> 0, false);
  view.setUint32(34, 0, false);

  // SSND chunk
  writeStr(38, 'SSND');
  view.setUint32(42, ssndChunkSize, false);
  view.setUint32(46, 0, false); // offset
  view.setUint32(50, 0, false); // blockSize

  const channels = [];
  for (let c = 0; c < numChannels; c++) channels.push(audioBuffer.getChannelData(c));

  let off = 54;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i] * 1.1));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, false);
      off += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/aiff' });
}

export function getSupportedAudioExportMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    { mime: 'audio/mp4', ext: 'm4a', label: 'AAC (.M4A)' },
    { mime: 'audio/ogg;codecs=opus', ext: 'ogg', label: 'Opus (.OGG)' },
    { mime: 'audio/webm;codecs=opus', ext: 'webm', label: 'Opus (.WEBM)' },
    { mime: 'audio/webm', ext: 'webm', label: 'WebM Audio (.WEBM)' },
  ];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c.mime)) || null;
}

export function getSupportedVideoExportMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    { mime: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4', label: 'HD Video (.MP4)' },
    { mime: 'video/mp4', ext: 'mp4', label: 'HD Video (.MP4)' },
    { mime: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'HD Video (.WEBM)' },
    { mime: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'HD Video (.WEBM)' },
    { mime: 'video/webm', ext: 'webm', label: 'HD Video (.WEBM)' },
  ];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c.mime)) || null;
}

export async function getAudioBufferForTrack(track) {
  if (track.source === 'studio') {
    return await renderStudioTrackToBuffer(track, 44100);
  }
  if (track.source === 'local' && track.fileObj) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    try {
      const ab = await track.fileObj.arrayBuffer();
      return await ctx.decodeAudioData(ab.slice(0));
    } finally {
      ctx.close().catch(() => {});
    }
  }
  throw new Error('Direct file export supports Studio originals and your uploaded local audio files.');
}

export async function exportTrackAsFormat(track, format, onProgress, options = {}) {
  onProgress?.('Preparing audio master…');
  const buf = await getAudioBufferForTrack(track);
  const slug = (track.title || 'opal-track').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'opal-track';

  if (format === 'wav') {
    onProgress?.('Encoding lossless .WAV (44.1 kHz)…');
    return { blob: encodeWavBlob(buf), filename: `Opal-${slug}.wav` };
  }
  if (format === 'aiff') {
    onProgress?.('Encoding Apple lossless .AIFF (44.1 kHz)…');
    return { blob: encodeAiffBlob(buf), filename: `Opal-${slug}.aiff` };
  }

  // Real compressed stream encoding via MediaRecorder (M4A/AAC, OGG/Opus, or WEBM/Opus)
  const target = getSupportedAudioExportMime();
  if (!target) {
    throw new Error('Compressed stream encoding is not supported in this browser — use .WAV or .AIFF.');
  }

  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  if (ctx.state === 'suspended') {
    try { await ctx.resume(); } catch { /* ignore */ }
  }
  const dest = ctx.createMediaStreamDestination();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(dest);

  const rec = new MediaRecorder(dest.stream, { mimeType: target.mime, audioBitsPerSecond: 192000 });
  const chunks = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const reqSec = options.maxDurationSec === 'full' ? buf.duration : (Number(options.maxDurationSec) || 30);
  const maxSec = Math.max(3, Math.min(buf.duration, reqSec, 180));
  const started = performance.now();
  const timer = setInterval(() => {
    const elapsed = (performance.now() - started) / 1000;
    const pct = Math.min(99, Math.round((elapsed / Math.max(1, maxSec)) * 100));
    onProgress?.(`Encoding ${target.label}… ${pct}% (${Math.min(Math.round(maxSec), Math.floor(elapsed))}s / ${Math.round(maxSec)}s)`);
  }, 250);

  return await new Promise((resolve, reject) => {
    let settled = false;
    rec.onerror = () => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      ctx.close().catch(() => {});
      reject(new Error('Audio encoding failed in this browser. Try .WAV or .AIFF for instant export.'));
    };
    rec.onstop = () => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      ctx.close().catch(() => {});
      if (!chunks.length) {
        reject(new Error('No audio frames recorded — try .WAV or .AIFF for instant lossless export.'));
        return;
      }
      const durSuffix = maxSec + 0.5 < buf.duration ? `-${Math.round(maxSec)}s` : '';
      resolve({ blob: new Blob(chunks, { type: target.mime }), filename: `Opal-${slug}${durSuffix}.${target.ext}` });
    };
    rec.start(250);
    src.start(0);
    setTimeout(() => {
      try { src.stop(); } catch { /* ignore */ }
      try { if (rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
    }, maxSec * 1000 + 80);
  });
}

function loadImageSafe(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function exportVisualizerVideo(track, { durationSec = 15, vizMode = 'orb', onProgress } = {}) {
  const target = getSupportedVideoExportMime();
  if (!target) {
    throw new Error('Video recording is not supported in this browser.');
  }

  onProgress?.('Preparing 1280×720 RGB video stage…');
  const buf = await getAudioBufferForTrack(track);
  const clipSec = Math.min(buf.duration, Math.max(5, Number(durationSec) || 15));
  const coverImg = await loadImageSafe(track.cover || '/assets/ocean-glass.jpg');

  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');

  const AC = window.AudioContext || window.webkitAudioContext;
  const actx = new AC();
  const src = actx.createBufferSource();
  src.buffer = buf;
  const analyser = actx.createAnalyser();
  analyser.fftSize = 256;
  const fft = new Uint8Array(analyser.frequencyBinCount);
  const audioDest = actx.createMediaStreamDestination();
  src.connect(analyser);
  analyser.connect(audioDest);

  const canvasStream = canvas.captureStream(30);
  const combined = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...audioDest.stream.getAudioTracks(),
  ]);

  const rec = new MediaRecorder(combined, { mimeType: target.mime, videoBitsPerSecond: 3500000, audioBitsPerSecond: 160000 });
  const chunks = [];
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let stopped = false;
  let phase = 0;
  const started = performance.now();

  const drawVideoFrame = () => {
    if (stopped) return;
    const elapsed = (performance.now() - started) / 1000;
    const pct = Math.min(99, Math.round((elapsed / clipSec) * 100));
    onProgress?.(`Recording ${target.label}… ${pct}% (${Math.floor(elapsed)}s / ${Math.round(clipSec)}s)`);

    analyser.getByteFrequencyData(fft);
    phase += 0.085;

    // 1. Dark base + blurred artwork ambient glow
    ctx.fillStyle = '#061014';
    ctx.fillRect(0, 0, 1280, 720);
    if (coverImg) {
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.filter = 'blur(38px) saturate(1.9)';
      ctx.drawImage(coverImg, -80, -80, 1440, 880);
      ctx.restore();
    }

    // 2. RGB sweeping radial beams
    const beamA = ctx.createRadialGradient(
      260 + Math.cos(phase * 0.25) * 180,
      200 + Math.sin(phase * 0.2) * 140,
      20,
      360,
      300,
      620
    );
    beamA.addColorStop(0, 'rgba(0, 240, 255, 0.36)');
    beamA.addColorStop(0.5, 'rgba(123, 45, 255, 0.2)');
    beamA.addColorStop(1, 'transparent');
    ctx.fillStyle = beamA;
    ctx.fillRect(0, 0, 1280, 720);

    const beamB = ctx.createRadialGradient(
      1020 + Math.sin(phase * 0.22) * 160,
      540 + Math.cos(phase * 0.27) * 120,
      20,
      920,
      460,
      600
    );
    beamB.addColorStop(0, 'rgba(255, 43, 214, 0.34)');
    beamB.addColorStop(0.5, 'rgba(255, 138, 0, 0.16)');
    beamB.addColorStop(1, 'transparent');
    ctx.fillStyle = beamB;
    ctx.fillRect(0, 0, 1280, 720);

    // 3. Visualizer stage behind/beside cover art
    ctx.save();
    ctx.translate(460, 140);
    renderVisualizer(ctx, 720, 380, {
      mode: vizMode,
      fft,
      isPlaying: true,
      phase,
      bpm: track.bpm || 90,
      primaryCol: '#56d6e5',
      accentCol: '#ff2bd6',
      tertiaryCol: '#00ff9d',
    });
    ctx.restore();

    // 4. Crisp framed cover art on left
    if (coverImg) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(104, 180, 320, 320, 34);
      ctx.clip();
      ctx.drawImage(coverImg, 104, 180, 320, 320);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.48)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(104, 180, 320, 320, 34);
      ctx.stroke();
    }

    // 5. Title, artist & Opal badge
    ctx.fillStyle = '#ecf4f6';
    ctx.font = '800 38px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText((track.title || 'Opal Track').slice(0, 32), 480, 565);
    ctx.fillStyle = 'rgba(236, 244, 246, 0.72)';
    ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText((track.artist || 'Opal Music').slice(0, 42), 480, 602);
    ctx.fillStyle = '#56d6e5';
    ctx.font = '700 16px "JetBrains Mono", monospace';
    ctx.fillText('OPAL MUSIC · 3D LIQUID GLASS', 104, 545);

    // 6. Progress bar along bottom
    const frac = Math.min(1, elapsed / clipSec);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(104, 650, 1072, 6);
    const pg = ctx.createLinearGradient(104, 0, 1176, 0);
    pg.addColorStop(0, '#00f0ff');
    pg.addColorStop(0.5, '#ff2bd6');
    pg.addColorStop(1, '#00ff9d');
    ctx.fillStyle = pg;
    ctx.fillRect(104, 650, 1072 * frac, 6);

    requestAnimationFrame(drawVideoFrame);
  };

  const slug = (track.title || 'opal-video').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'opal-video';

  return await new Promise((resolve, reject) => {
    rec.onerror = () => {
      stopped = true;
      actx.close().catch(() => {});
      reject(new Error('Video recording failed in this browser.'));
    };
    rec.onstop = () => {
      stopped = true;
      actx.close().catch(() => {});
      resolve({
        blob: new Blob(chunks, { type: target.mime }),
        filename: `Opal-${slug}-${Math.round(clipSec)}s.${target.ext}`,
        label: target.label,
      });
    };
    rec.start(250);
    src.start(0);
    drawVideoFrame();
    setTimeout(() => {
      try { src.stop(); } catch { /* ignore */ }
      try { rec.stop(); } catch { /* ignore */ }
    }, clipSec * 1000);
  });
}
