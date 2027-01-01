// Interactive 3D liquid glass caustic WebGL fragment shader.
// Smoothly morphs metaball glass forms with Fresnel iridescence, chromatic highlights,
// pointer parallax, Material You dynamic color palettes, and audio-reactive pulse.

function hexToRgbNorm(hex) {
  const clean = (hex || '#00838F').replace('#', '');
  const n = parseInt(clean.length === 6 ? clean : '00838F', 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;

uniform vec2 uRes;
uniform float uTime;
uniform vec2 uMouse;
uniform float uEnergy;
uniform float uDark;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float map(vec3 p) {
  float t = uTime * 0.42;
  float pulse = 1.0 + uEnergy * 0.14;
  vec3 mShift = vec3((uMouse.x - 0.5) * 0.65, (uMouse.y - 0.5) * 0.45, 0.0);

  vec3 p1 = p - vec3(sin(t * 0.9) * 0.95, cos(t * 0.7) * 0.52, sin(t * 0.5) * 0.3) - mShift * 0.6;
  vec3 p2 = p - vec3(cos(t * 0.75 + 2.1) * 1.15, sin(t * 0.85 + 1.0) * 0.58, cos(t * 0.4) * 0.25) + mShift * 0.35;
  vec3 p3 = p - vec3(sin(t * 0.55 + 4.0) * 0.48, cos(t * 0.95 + 3.2) * 0.85, -0.35);
  vec3 p4 = p - vec3(cos(t * 0.65 + 5.1) * 1.45, -sin(t * 0.48) * 0.42, -0.2);

  float d1 = length(p1) - 0.74 * pulse;
  float d2 = length(p2) - 0.68 * (1.0 + uEnergy * 0.10);
  float d3 = length(p3) - 0.56 * pulse;
  float d4 = length(p4) - 0.52;

  float d = smin(d1, d2, 0.68);
  d = smin(d, d3, 0.62);
  d = smin(d, d4, 0.55);

  // Subtle liquid ripple displacement
  d += 0.028 * sin(p.x * 4.5 + t * 2.2) * cos(p.y * 4.0 - t * 1.7) * (0.4 + uEnergy * 0.85);
  return d;
}

vec3 calcNormal(vec3 p) {
  vec2 e = vec2(0.0028, 0.0);
  return normalize(vec3(
    map(p + e.xyy) - map(p - e.xyy),
    map(p + e.yxy) - map(p - e.yxy),
    map(p + e.yyx) - map(p - e.yyx)
  ));
}

vec3 envColor(vec2 uv) {
  vec3 bgLight = mix(vec3(0.95, 0.975, 0.985), mix(uColorA, uColorC, uv.x), 0.16);
  bgLight = mix(bgLight, uColorB, smoothstep(0.08, 0.92, 1.0 - uv.y) * 0.14);

  vec3 bgDark = mix(vec3(0.022, 0.036, 0.048), uColorA * 0.28, smoothstep(0.0, 1.0, uv.x) * 0.58);
  bgDark += uColorC * 0.12 * smoothstep(0.18, 0.95, uv.y);

  return mix(bgLight, bgDark, uDark);
}

void main() {
  vec2 uv = vUv;
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);

  // Crisp base gradient + subtle caustic ribbon behind the sculpture (no muddy fog)
  vec3 baseBg = envColor(uv);
  float waveLine = sin(p.x * 5.2 + uTime * 0.55) * cos(p.y * 4.4 - uTime * 0.42);
  float caustic = pow(max(0.0, 1.0 - abs(waveLine) * 3.8), 2.5) * (0.08 + uEnergy * 0.14);
  baseBg += mix(uColorA, uColorC, uv.x) * caustic * mix(0.45, 0.95, uDark);

  vec3 ro = vec3(0.0, 0.0, 3.55);
  vec3 rd = normalize(vec3(p, -1.78));

  float dist = 0.0;
  bool hit = false;
  vec3 pos = ro;
  for (int i = 0; i < 30; i++) {
    pos = ro + rd * dist;
    float d = map(pos);
    if (d < 0.011) {
      hit = true;
      break;
    }
    if (dist > 6.2) break;
    dist += d * 0.94;
  }

  vec3 col = baseBg;
  if (hit) {
    vec3 n = calcNormal(pos);
    vec3 v = -rd;
    float fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.8);

    // Chromatic crystal refraction offsets
    vec3 rRef = refract(rd, n, 0.70);
    vec3 gRef = refract(rd, n, 0.74);
    vec3 bRef = refract(rd, n, 0.78);

    vec3 trans = vec3(
      envColor(clamp(uv + rRef.xy * 0.18, 0.0, 1.0)).r,
      envColor(clamp(uv + gRef.xy * 0.18, 0.0, 1.0)).g,
      envColor(clamp(uv + bRef.xy * 0.18, 0.0, 1.0)).b
    );

    float irid = 0.5 + 0.5 * sin(dot(n, vec3(2.8, 2.0, 1.4)) + uTime * 0.75);
    vec3 glassTint = mix(uColorA, uColorB, irid);
    glassTint = mix(glassTint, uColorC, fresnel * 0.7);

    vec3 light1 = normalize(vec3(0.82, 0.92, 1.0));
    vec3 light2 = normalize(vec3(-0.92, -0.35, 0.75));
    float spec1 = pow(max(dot(reflect(-light1, n), v), 0.0), 68.0);
    float spec2 = pow(max(dot(reflect(-light2, n), v), 0.0), 34.0);
    float rim = pow(1.0 - max(dot(n, v), 0.0), 2.4);

    vec3 body = mix(trans, glassTint, mix(0.24, 0.36, uDark));
    body += glassTint * rim * mix(0.52, 0.86, uDark) * (1.0 + uEnergy * 0.35);
    body += vec3(1.0) * spec1 * mix(0.95, 0.92, uDark);
    body += mix(uColorC, vec3(1.0), 0.6) * spec2 * 0.52;

    vec3 dispEdge = vec3(
      0.5 + 0.5 * sin(fresnel * 8.2 + 0.0),
      0.5 + 0.5 * sin(fresnel * 8.2 + 2.1),
      0.5 + 0.5 * sin(fresnel * 8.2 + 4.2)
    );
    body = mix(body, body + dispEdge * 0.24, fresnel * 0.72);

    col = mix(baseBg, body, 0.95);
  }

  float vig = 1.0 - 0.14 * dot(p * 0.65, p * 0.65);
  col *= clamp(vig, 0.80, 1.0);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export function createLiquidGlassBackground(canvas) {
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  });
  let isSoftwareGl = false;
  if (gl) {
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      if (/swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render/i.test(rendererName)) {
        isSoftwareGl = true;
      }
    } catch { /* ignore */ }
  }
  const use2dFallback = !gl || isSoftwareGl;
  let targetA = hexToRgbNorm('#00A3B5');
  let targetB = hexToRgbNorm('#4DD0E1');
  let targetC = hexToRgbNorm('#F6C987');
  let curA = [...targetA];
  let curB = [...targetB];
  let curC = [...targetC];
  let targetDark = 0;
  let curDark = 0;
  let mouseX = 0.5;
  let mouseY = 0.5;
  let smoothX = 0.5;
  let smoothY = 0.5;
  let energy = 0;
  let smoothEnergy = 0;
  let rafId = null;
  let isActive = true;
  let isPlaying = false;
  let startTime = performance.now();

  function updateMouse(e) {
    if (!isActive) return;
    mouseX = e.clientX / Math.max(window.innerWidth, 1);
    mouseY = 1.0 - e.clientY / Math.max(window.innerHeight, 1);
  }
  window.addEventListener('pointermove', updateMouse, { passive: true });

  function resize() {
    // Fluid glass background is naturally soft: 0.42x–0.45x looks identical and saves ~4x GPU fillrate on Linux/4K!
    const scale = use2dFallback ? 0.28 : 0.44;
    canvas.width = Math.min(use2dFallback ? 420 : 640, Math.max(240, Math.floor(window.innerWidth * scale)));
    canvas.height = Math.min(use2dFallback ? 260 : 380, Math.max(160, Math.floor(window.innerHeight * scale)));
    if (gl && !use2dFallback) gl.viewport(0, 0, canvas.width, canvas.height);
  }
  window.addEventListener('resize', resize, { passive: true });
  resize();

  if (use2dFallback) {
    if (gl && isSoftwareGl) {
      try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* ignore */ }
    }
    // Lightweight Canvas 2D fallback (also used on Linux software GPUs for zero-lag CPU usage)
    const ctx = canvas.getContext('2d', { alpha: false });
    let last2dMs = 0;
    const draw2d = (now) => {
      if (!isActive) {
        rafId = null;
        return;
      }
      const gap = document.hidden ? 600 : (isPlaying ? 90 : 280);
      if (last2dMs && now - last2dMs < gap) {
        rafId = requestAnimationFrame(draw2d);
        return;
      }
      last2dMs = now;
      const t = (now - startTime) * 0.001;
      for (let i = 0; i < 3; i++) {
        curA[i] += (targetA[i] - curA[i]) * 0.08;
        curB[i] += (targetB[i] - curB[i]) * 0.08;
        curC[i] += (targetC[i] - curC[i]) * 0.08;
      }
      curDark += (targetDark - curDark) * 0.1;
      if (ctx && !document.hidden) {
        const w = canvas.width;
        const h = canvas.height;
        ctx.fillStyle = curDark > 0.5 ? '#091114' : '#EFF5F5';
        ctx.fillRect(0, 0, w, h);
        const drawOrb = (cx, cy, r, rgb) => {
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
          grad.addColorStop(0, `rgba(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)}, 0.45)`);
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        };
        drawOrb(w * (0.35 + Math.sin(t * 0.4) * 0.1), h * (0.4 + Math.cos(t * 0.3) * 0.1), w * 0.45, curA);
        drawOrb(w * (0.68 + Math.cos(t * 0.35) * 0.1), h * (0.6 + Math.sin(t * 0.25) * 0.1), w * 0.42, curB);
        drawOrb(w * 0.52, h * 0.32, w * 0.38, curC);
      }
      rafId = requestAnimationFrame(draw2d);
    };
    rafId = requestAnimationFrame(draw2d);
    return {
      setPalette(a, b, c) {
        targetA = hexToRgbNorm(a);
        targetB = hexToRgbNorm(b);
        targetC = hexToRgbNorm(c);
      },
      setDark(isDark) {
        targetDark = isDark ? 1 : 0;
      },
      setEnergy(val) {
        energy = Math.max(0, Math.min(1, val));
      },
      setPlaying(playing) {
        isPlaying = Boolean(playing);
      },
      setActive(enabled) {
        const next = Boolean(enabled);
        if (next === isActive) return;
        isActive = next;
        if (!isActive && rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        } else if (isActive && rafId === null) {
          rafId = requestAnimationFrame(draw2d);
        }
      },
      destroy() {
        isActive = false;
        if (rafId !== null) cancelAnimationFrame(rafId);
        window.removeEventListener('pointermove', updateMouse);
        window.removeEventListener('resize', resize);
      },
    };
  }

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('Shader compile error:', gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(prog, 'uRes');
  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uMouse = gl.getUniformLocation(prog, 'uMouse');
  const uEnergy = gl.getUniformLocation(prog, 'uEnergy');
  const uDark = gl.getUniformLocation(prog, 'uDark');
  const uColorA = gl.getUniformLocation(prog, 'uColorA');
  const uColorB = gl.getUniformLocation(prog, 'uColorB');
  const uColorC = gl.getUniformLocation(prog, 'uColorC');

  let lastRenderMs = 0;
  function render(now) {
    if (!isActive) {
      rafId = null;
      return;
    }
    const minGap = document.hidden ? 600 : (isPlaying ? 32 : 100);
    if (document.hidden || (lastRenderMs && now - lastRenderMs < minGap)) {
      rafId = requestAnimationFrame(render);
      return;
    }
    lastRenderMs = now;
    const t = (now - startTime) * 0.001;
    smoothX += (mouseX - smoothX) * 0.08;
    smoothY += (mouseY - smoothY) * 0.08;
    smoothEnergy += (energy - smoothEnergy) * 0.16;
    curDark += (targetDark - curDark) * 0.09;
    for (let i = 0; i < 3; i++) {
      curA[i] += (targetA[i] - curA[i]) * 0.07;
      curB[i] += (targetB[i] - curB[i]) * 0.07;
      curC[i] += (targetC[i] - curC[i]) * 0.07;
    }

    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uTime, t);
    gl.uniform2f(uMouse, smoothX, smoothY);
    gl.uniform1f(uEnergy, smoothEnergy);
    gl.uniform1f(uDark, curDark);
    gl.uniform3f(uColorA, curA[0], curA[1], curA[2]);
    gl.uniform3f(uColorB, curB[0], curB[1], curB[2]);
    gl.uniform3f(uColorC, curC[0], curC[1], curC[2]);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    rafId = requestAnimationFrame(render);
  }
  rafId = requestAnimationFrame(render);

  return {
    setPalette(a, b, c) {
      targetA = hexToRgbNorm(a);
      targetB = hexToRgbNorm(b);
      targetC = hexToRgbNorm(c);
    },
    setDark(isDark) {
      targetDark = isDark ? 1 : 0;
    },
    setEnergy(val) {
      energy = Math.max(0, Math.min(1, val));
    },
    setPlaying(playing) {
      isPlaying = Boolean(playing);
    },
    isSoftwareRenderer() {
      return isSoftwareGl;
    },
    setActive(enabled) {
      const next = Boolean(enabled);
      if (next === isActive) return;
      isActive = next;
      if (!isActive && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      } else if (isActive && rafId === null) {
        rafId = requestAnimationFrame(render);
      }
    },
    destroy() {
      isActive = false;
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', updateMouse);
      window.removeEventListener('resize', resize);
    },
  };
}
