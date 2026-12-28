// Real-time Web Audio API Studio Synthesizer, Native <audio> Background Playback Engine,
// Local Audio File Player, and Offline 44.1kHz Stereo 16-bit PCM .WAV Exporter.
//
// Studio tracks start instantly via Web Audio AND render a cached WAV Blob URL in the background,
// then hot-swap seamlessly onto a direct native <audio> element (not routed through AudioContext)
// so iOS Safari, Android Chrome, and Desktop browsers keep playing when tabs switch or screens lock.

function createImpulseBuffer(ctx, seconds = 2.4, decay = 2.8) {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      data[i] = (Math.random() * 2 - 1) * env * 0.55;
    }
  }
  return impulse;
}

function scheduleStudioComposition(ctx, dest, track, startOffset = 0, totalDuration = track.duration) {
  const bpm = track.bpm || 84;
  const beatDur = 60 / bpm;
  const barDur = beatDur * 4;
  const numBars = Math.ceil(totalDuration / barDur);

  const master = ctx.createGain();
  master.gain.value = 0.65;

  const masterFilter = ctx.createBiquadFilter();
  masterFilter.type = 'lowpass';
  masterFilter.frequency.value = 4600;
  masterFilter.Q.value = 0.7;

  const reverb = ctx.createConvolver();
  reverb.buffer = createImpulseBuffer(ctx, 2.2, 2.9);
  const reverbGain = ctx.createGain();
  reverbGain.gain.value = 0.34;

  const delay = ctx.createDelay(1.0);
  delay.delayTime.value = beatDur * 0.75;
  const delayFb = ctx.createGain();
  delayFb.gain.value = 0.28;
  const delayGain = ctx.createGain();
  delayGain.gain.value = 0.22;

  master.connect(masterFilter);
  masterFilter.connect(dest);
  masterFilter.connect(reverb);
  reverb.connect(reverbGain);
  reverbGain.connect(dest);
  masterFilter.connect(delay);
  delay.connect(delayFb);
  delayFb.connect(delay);
  delay.connect(delayGain);
  delayGain.connect(dest);

  const noiseLen = Math.floor(ctx.sampleRate * 0.2);
  const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
  const nData = noiseBuf.getChannelData(0);
  for (let i = 0; i < noiseLen; i++) {
    nData[i] = Math.random() * 2 - 1;
  }

  const baseTime = ctx.currentTime + 0.03;
  const nodes = [];

  for (let bar = 0; bar < numBars; bar++) {
    const barStartSec = bar * barDur;
    if (barStartSec + barDur < startOffset) continue;
    const t0 = baseTime + Math.max(0, barStartSec - startOffset);
    const localStart = Math.max(0, startOffset - barStartSec);
    const chord = track.chords[bar % track.chords.length];
    const bassFreq = track.bass[bar % track.bass.length];

    const energyMod = bar === 0 || bar === numBars - 1 ? 0.65 : (bar % 8 >= 4 ? 1.0 : 0.85);
    const playDrums = bar >= 1 && bar < numBars - 1;

    if (localStart < barDur - 0.15) {
      const chordDur = barDur - localStart;
      chord.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const overtone = ctx.createOscillator();
        const g = ctx.createGain();
        const f = ctx.createBiquadFilter();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        overtone.type = 'triangle';
        overtone.frequency.setValueAtTime(freq * 2, t0);

        const ovGain = ctx.createGain();
        ovGain.gain.value = 0.08;

        f.type = 'lowpass';
        f.frequency.setValueAtTime(1600, t0);
        f.frequency.exponentialRampToValueAtTime(680, t0 + chordDur);

        const peak = (0.095 / Math.sqrt(chord.length)) * energyMod * (idx === 0 ? 1.15 : 0.92);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(peak, t0 + 0.08 + idx * 0.025);
        g.gain.exponentialRampToValueAtTime(peak * 0.58, t0 + chordDur * 0.5);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + chordDur + 0.35);

        osc.connect(f);
        overtone.connect(ovGain);
        ovGain.connect(f);
        f.connect(g);
        g.connect(master);

        osc.start(t0);
        overtone.start(t0);
        osc.stop(t0 + chordDur + 0.45);
        overtone.stop(t0 + chordDur + 0.45);
        nodes.push(osc, overtone);
      });
    }

    const bassBeat = beatDur * 2;
    for (let b = 0; b < 2; b++) {
      const evSec = barStartSec + b * bassBeat;
      if (evSec + 0.1 < startOffset || evSec >= totalDuration) continue;
      const tb = baseTime + Math.max(0, evSec - startOffset);
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(b === 1 && bar % 2 === 1 ? bassFreq * 1.122 : bassFreq, tb);
      g.gain.setValueAtTime(0.0001, tb);
      g.gain.exponentialRampToValueAtTime(0.24 * energyMod, tb + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, tb + bassBeat * 0.92);
      osc.connect(g);
      g.connect(master);
      osc.start(tb);
      osc.stop(tb + bassBeat);
      nodes.push(osc);
    }

    for (let step = 0; step < 8; step++) {
      const shouldPlay = (step === 0 || step === 3 || step === 5 || (bar % 2 === 1 && step === 6));
      if (!shouldPlay) continue;
      const evSec = barStartSec + step * (beatDur * 0.5);
      if (evSec < startOffset || evSec >= totalDuration - 0.5) continue;
      const tn = baseTime + (evSec - startOffset);
      const noteFreq = track.lead[(bar * 3 + step) % track.lead.length];
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(noteFreq, tn);
      g.gain.setValueAtTime(0.0001, tn);
      g.gain.exponentialRampToValueAtTime(0.075 * energyMod, tn + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, tn + beatDur * 1.4);
      osc.connect(g);
      g.connect(master);
      osc.start(tn);
      osc.stop(tn + beatDur * 1.5);
      nodes.push(osc);
    }

    if (playDrums) {
      [0, 2.5].forEach((beatIdx) => {
        const evSec = barStartSec + beatIdx * beatDur;
        if (evSec < startOffset || evSec >= totalDuration - 0.5) return;
        const tk = baseTime + (evSec - startOffset);
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.frequency.setValueAtTime(128, tk);
        osc.frequency.exponentialRampToValueAtTime(42, tk + 0.14);
        g.gain.setValueAtTime(0.28 * energyMod, tk);
        g.gain.exponentialRampToValueAtTime(0.0001, tk + 0.24);
        osc.connect(g);
        g.connect(master);
        osc.start(tk);
        osc.stop(tk + 0.26);
        nodes.push(osc);
      });

      [1, 3].forEach((beatIdx) => {
        const evSec = barStartSec + beatIdx * beatDur;
        if (evSec < startOffset || evSec >= totalDuration - 0.5) return;
        const ts = baseTime + (evSec - startOffset);
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.frequency.value = 1800;
        hp.Q.value = 0.9;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.095 * energyMod, ts);
        g.gain.exponentialRampToValueAtTime(0.0001, ts + 0.11);
        src.connect(hp);
        hp.connect(g);
        g.connect(master);
        src.start(ts);
        src.stop(ts + 0.13);
        nodes.push(src);
      });

      for (let h = 0; h < 8; h++) {
        const evSec = barStartSec + h * (beatDur * 0.5) + (h % 2 === 1 ? 0.02 : 0);
        if (evSec < startOffset || evSec >= totalDuration - 0.5) continue;
        const th = baseTime + (evSec - startOffset);
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 6500;
        const g = ctx.createGain();
        g.gain.setValueAtTime((h % 2 === 0 ? 0.028 : 0.015) * energyMod, th);
        g.gain.exponentialRampToValueAtTime(0.0001, th + 0.045);
        src.connect(hp);
        hp.connect(g);
        g.connect(master);
        src.start(th);
        src.stop(th + 0.055);
        nodes.push(src);
      }
    }
  }

  return nodes;
}

export function encodeWavBlob(audioBuffer) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numSamples = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      let s = channels[c][i];
      s = Math.max(-1, Math.min(1, s * 1.1));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export async function renderStudioTrackToBuffer(track, sampleRate = 44100) {
  const duration = track.duration || 84;
  const length = Math.ceil((duration + 1.0) * sampleRate);
  const offline = new OfflineAudioContext(2, length, sampleRate);
  scheduleStudioComposition(offline, offline.destination, track, 0, duration);
  return await offline.startRendering();
}

export async function renderStudioTrackToWav(track, sampleRate = 44100) {
  const duration = track.duration || 84;
  const length = Math.ceil((duration + 1.0) * sampleRate);
  const offline = new OfflineAudioContext(2, length, sampleRate);
  scheduleStudioComposition(offline, offline.destination, track, 0, duration);
  const rendered = await offline.startRendering();
  return encodeWavBlob(rendered);
}

export function createAudioEngine({ onEnded, onStateChange, onError }) {
  let audioCtx = null;
  let gainNode = null;
  let activeNodes = [];
  let currentTrack = null;
  let mode = 'idle'; // 'native' (background-safe <audio>) | 'synth' (instant warmup)
  let playing = false;
  let offsetSec = 0;
  let startedAtCtx = 0;
  let volume = 0.78;
  let endTimer = null;

  // Cached Blob URLs for instant background-safe native <audio> playback of Studio tracks
  const studioBlobCache = new Map();
  const studioRendering = new Set();

  // Direct native <audio> element NOT hijacked by AudioContext -> plays with screen locked!
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;
  audioEl.setAttribute('playsinline', '');
  audioEl.setAttribute('webkit-playsinline', '');
  audioEl.volume = volume;

  function ensureCtx() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      gainNode = audioCtx.createGain();
      gainNode.gain.value = volume;
      gainNode.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function clearScheduled() {
    if (endTimer) {
      clearTimeout(endTimer);
      endTimer = null;
    }
    activeNodes.forEach((n) => {
      try { n.stop(); } catch { /* already stopped */ }
      try { n.disconnect(); } catch { /* ignore */ }
    });
    activeNodes = [];
  }

  function startNativeBlob(blobUrl, startAt) {
    if (audioEl.src !== blobUrl) {
      audioEl.src = blobUrl;
    }
    audioEl.volume = volume;
    const seekAndPlay = () => {
      if (Number.isFinite(startAt) && startAt > 0.1) {
        try { audioEl.currentTime = startAt; } catch { /* not seekable yet */ }
      }
      audioEl.play().catch(() => {});
    };
    if (audioEl.readyState >= 1) {
      seekAndPlay();
    } else {
      audioEl.addEventListener('loadedmetadata', seekAndPlay, { once: true });
      audioEl.load();
    }
  }

  async function ensureStudioBackgroundBlob(track) {
    if (studioBlobCache.has(track.id) || studioRendering.has(track.id)) return;
    studioRendering.add(track.id);
    try {
      // Fast 24kHz stereo render keeps background swap smooth (<0.5s) while WAV Download uses 44.1kHz
      const blob = await renderStudioTrackToWav(track, 24000);
      const url = URL.createObjectURL(blob);
      studioBlobCache.set(track.id, url);

      // Hot-swap seamlessly onto native <audio> if this Studio track is currently playing in warmup synth mode
      if (playing && mode === 'synth' && currentTrack?.id === track.id) {
        const pos = Math.min(
          Math.max(0, track.duration - 0.5),
          offsetSec + (audioCtx ? Math.max(0, audioCtx.currentTime - startedAtCtx) : 0)
        );
        mode = 'native';
        offsetSec = pos;
        startNativeBlob(url, pos);
        setTimeout(() => clearScheduled(), 90);
      }
    } catch {
      // Stay on live synth if offline render unsupported
    } finally {
      studioRendering.delete(track.id);
    }
  }

  audioEl.addEventListener('ended', () => {
    if (mode === 'native' && currentTrack && currentTrack.source !== 'youtube') {
      playing = false;
      offsetSec = 0;
      onStateChange?.(false);
      onEnded?.();
    }
  });
  audioEl.addEventListener('play', () => {
    if (mode === 'native') {
      playing = true;
      onStateChange?.(true);
    }
  });
  audioEl.addEventListener('pause', () => {
    if (mode === 'native' && !audioEl.ended) {
      playing = false;
      offsetSec = audioEl.currentTime || 0;
      onStateChange?.(false);
    }
  });
  audioEl.addEventListener('error', () => {
    if (mode === 'native' && currentTrack) {
      const code = audioEl.error?.code || 0;
      const failedTrack = currentTrack;
      playing = false;
      onStateChange?.(false);
      if (failedTrack.source === 'local') {
        const msg = code === 4
          ? `"${failedTrack.title}" uses an unsupported or DRM-protected format that browsers cannot decrypt. Try MP3, WAV, M4A/AAC, OGG, or FLAC.`
          : `Could not decode "${failedTrack.title}". Try another audio file.`;
        onError?.(msg, failedTrack, code);
      } else {
        onError?.(`Stream unavailable for "${failedTrack.title}" — switching to a playable version…`, failedTrack, code);
      }
    }
  });

  // Recover audioCtx cleanly when user returns to foreground
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && playing && mode === 'synth' && audioCtx?.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  });

  return {
    playStudio(track, startAt = 0) {
      clearScheduled();
      currentTrack = track;
      offsetSec = Math.max(0, Math.min(startAt, Math.max(0, track.duration - 0.5)));

      const cachedUrl = studioBlobCache.get(track.id);
      if (cachedUrl) {
        mode = 'native';
        playing = true;
        startNativeBlob(cachedUrl, offsetSec);
        return;
      }

      // Start instantaneously via live synth while rendering the background-safe native <audio> WAV
      ensureCtx();
      audioEl.pause();
      mode = 'synth';
      startedAtCtx = audioCtx.currentTime;
      activeNodes = scheduleStudioComposition(audioCtx, gainNode, track, offsetSec, track.duration);
      playing = true;
      const remainMs = Math.max(200, (track.duration - offsetSec) * 1000);
      endTimer = setTimeout(() => {
        if (playing && mode === 'synth' && currentTrack?.id === track.id) {
          playing = false;
          offsetSec = 0;
          clearScheduled();
          onEnded?.();
        }
      }, remainMs);

      ensureStudioBackgroundBlob(track);
    },

    playLocal(track, startAt = 0) {
      clearScheduled();
      currentTrack = track;
      mode = 'native';
      offsetSec = Math.max(0, startAt || 0);
      playing = true;
      startNativeBlob(track.blobUrl, offsetSec);
    },

    playStream(track, startAt = 0) {
      clearScheduled();
      currentTrack = track;
      mode = 'native';
      offsetSec = Math.max(0, startAt || 0);
      playing = true;
      startNativeBlob(track.streamUrl, offsetSec);
    },

    pause() {
      if (!playing) return;
      if (mode === 'native') {
        offsetSec = audioEl.currentTime || 0;
        audioEl.pause();
      } else if (audioCtx) {
        offsetSec = Math.min(
          currentTrack?.duration || 90,
          offsetSec + Math.max(0, audioCtx.currentTime - startedAtCtx)
        );
        clearScheduled();
      }
      playing = false;
    },

    stop() {
      clearScheduled();
      audioEl.pause();
      playing = false;
      offsetSec = 0;
      currentTrack = null;
      mode = 'idle';
    },

    seek(sec) {
      if (!currentTrack) return;
      const clamped = Math.max(0, sec);
      if (mode === 'native') {
        const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : (currentTrack.duration || clamped);
        audioEl.currentTime = Math.min(clamped, dur);
        offsetSec = audioEl.currentTime;
      } else if (currentTrack.source === 'studio') {
        if (playing) this.playStudio(currentTrack, clamped);
        else offsetSec = Math.min(clamped, currentTrack.duration);
      }
    },

    setVolume(v) {
      volume = Math.max(0, Math.min(1, v));
      audioEl.volume = volume;
      if (gainNode && audioCtx) {
        gainNode.gain.setTargetAtTime(volume, audioCtx.currentTime, 0.04);
      }
    },

    getPosition() {
      if (!currentTrack) return 0;
      if (mode === 'native') return audioEl.currentTime || 0;
      if (playing && audioCtx) {
        return Math.min(currentTrack.duration, offsetSec + Math.max(0, audioCtx.currentTime - startedAtCtx));
      }
      return offsetSec;
    },

    getDuration() {
      if (!currentTrack) return 0;
      if (mode === 'native' && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        return audioEl.duration;
      }
      return currentTrack.duration || 0;
    },

    isBackgroundNative() {
      return mode === 'native' || (currentTrack?.source === 'studio' && studioBlobCache.has(currentTrack.id));
    },

    getSpectrum() {
      // Direct native <audio> output is intentionally kept outside AudioContext for OS background play;
      // main.js drives smooth musical beat-envelope bars using each track's BPM & state.
      return null;
    },

    isPlaying() {
      return playing;
    },
  };
}
