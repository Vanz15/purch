"use client";

// Hairline UI · light-writing · MIT License
// Copyright (c) 2026 Hairline UI · https://hairlineui.com/license#components

/* ─────────────────────────────────────────────────────────
 * LIGHT WRITING renderer: a glass tube of light (WebGL 2)
 *
 * Each frame the line is built on the CPU as triangle strips
 * (a few thousand vertices) and drawn in three steps:
 *
 *   order    which pass of the line is on top at every pixel,
 *            and which is lowest: the latest and earliest point
 *            along the line, kept with MAX blending
 *   tube     the line shaded as a lit glass tube; where it
 *            crosses an earlier pass of itself, the top pass
 *            turns translucent so the one below shows through
 *   glow     the tube blurred at a quarter size and laid back
 *            over it: the light it gives off
 *
 * Colour bands flow along the line from the theme's colours,
 * and the moving ends burn white the way a hot tip does.
 * ───────────────────────────────────────────────────────── */

export type Rgb = [number, number, number];

/** One stroke to draw: points in canvas pixels, and the part of it that shows, as point indices with fractions. */
export interface TubeStroke {
  points: ArrayLike<number>;
  /** First and last visible point, fractional. */
  from: number;
  to: number;
  /** Tube radius in pixels. */
  radius: number;
  /** Where point 0 sits along the whole drawing, and the distance between points, in pixels: for colour and order. */
  order: number;
  step: number;
  /** How hot the leading and trailing ends are, 0 to 1: a pen tip writing or erasing. */
  headHeat: number;
  tailHeat: number;
}

export interface TubeLook {
  palette: Rgb[];
  /** Pixels of line per colour band. */
  period: number;
  /** How far the colours have flowed, in bands. */
  shift: number;
  /** Total length of the drawing in pixels, so the order map can be normalised. */
  total: number;
  /** 0 to 1. */
  glow: number;
  dark: boolean;
}

const FLOATS = 8; // x, y, nx, ny, side, cap, order, heat
const MAX_COLORS = 6;

const TUBE_VERT = `#version 300 es
in vec2 aPos;
in vec2 aNormal;
in vec2 aShape;
in float aOrder;
in float aHeat;
uniform vec2 uView;
out vec2 vNormal;
out vec2 vShape;
out float vOrder;
out float vHeat;
void main() {
  vNormal = aNormal;
  vShape = aShape;
  vOrder = aOrder;
  vHeat = aHeat;
  gl_Position = vec4(aPos / uView * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`;

const ORDER_FRAG = `#version 300 es
precision highp float;
in vec2 vShape;
in float vOrder;
uniform float uTotal;
out vec4 o;
void main() {
  // Only the solid part of the tube claims a pixel: under its soft edge the pass below must still be drawn, or a dark
  // crack shows where one pass meets another.
  float rho = length(vShape);
  if (rho > 1.0 - 2.5 * max(fwidth(rho), 1e-3)) discard;
  float s = clamp(vOrder / uTotal, 0.0, 1.0);
  o = vec4(s, 1.0 - s, 0.0, 1.0);
}`;

const TUBE_FRAG = `#version 300 es
precision highp float;
in vec2 vNormal;
in vec2 vShape;
in float vOrder;
in float vHeat;
uniform sampler2D uOrderMap;
uniform vec2 uView;
uniform float uTotal;
uniform float uGap;
uniform float uEps;
uniform vec3 uPalette[${MAX_COLORS}];
uniform int uCount;
uniform float uPeriod;
uniform float uShift;
uniform float uDark;
out vec4 o;

vec3 toHsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 toRgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
// Neighbouring colours meet through the hues between them, the short way round, never through grey.
vec3 band(float u) {
  float x = fract(u) * float(uCount);
  int i = int(floor(x));
  float f = fract(x);
  vec3 a = uPalette[0], b = uPalette[0];
  for (int k = 0; k < ${MAX_COLORS}; k++) {
    if (k == i) a = uPalette[k];
    if (k == (i + 1) % uCount) b = uPalette[k];
  }
  vec3 ha = toHsv(a), hb = toHsv(b);
  float dh = hb.x - ha.x;
  dh -= floor(dh + 0.5);
  if (ha.y < 0.08) { ha.x = hb.x; dh = 0.0; }
  if (hb.y < 0.08) dh = 0.0;
  return toRgb(vec3(fract(ha.x + dh * f), mix(ha.y, hb.y, f), mix(ha.z, hb.z, f)));
}

void main() {
  float rho = length(vShape);
  float aa = max(fwidth(rho), 1e-3) * 1.25;
  float cover = 1.0 - smoothstep(1.0 - aa, 1.0, rho);
  if (cover <= 0.0) discard;

  // The same pass folding over itself at a tight turn: only its latest fragment is drawn, so its light never doubles.
  // An earlier pass further back along the line stays, and shows through the glass of the one above it.
  float top = texture(uOrderMap, gl_FragCoord.xy / uView).r;
  float behind = top - clamp(vOrder / uTotal, 0.0, 1.0);
  // Faded rather than cut, so there is no straight seam where "the same pass" ends and "a pass beneath" begins.
  float keep = behind <= uEps ? 1.0 : smoothstep(uGap * 0.6, uGap * 1.3, behind);
  if (keep <= 0.002) discard;

  float r = min(rho, 1.0);
  vec3 base = band(vOrder / uPeriod - uShift);
  float luma = dot(base, vec3(0.299, 0.587, 0.114));
  vec3 vivid = clamp(mix(vec3(luma), base, 1.35), 0.0, 1.0);
  // Light inside frosted glass, not a lit cylinder: an even, paler fill, and thin vivid rims where the walls catch it.
  float rim = smoothstep(0.62, 0.94, r) * (1.0 - 0.3 * smoothstep(0.94, 1.0, r));
  float core = 1.0 - smoothstep(0.0, 0.8, r);
  vec3 col;
  float alpha;
  if (uDark > 0.5) {
    col = mix(mix(vivid, vec3(1.0), 0.3 + 0.32 * core) * 0.9, vivid * 1.35, rim);
    alpha = mix(0.52, 0.95, rim);
  } else {
    col = mix(mix(vivid, vec3(1.0), 0.24 + 0.2 * core), vivid * 0.88, rim);
    alpha = mix(0.8, 1.0, rim);
  }
  // The pen's tip burns white.
  float heat = clamp(vHeat, 0.0, 1.0);
  col = mix(col, vec3(1.0), heat * 0.9);
  alpha = mix(alpha, 1.0, heat) * cover * keep;
  cover *= keep;
  // On a dark page light adds up: its colour goes on nearly whole while what lies under it still shows through.
  float strength = uDark > 0.5 ? mix(alpha, cover, 0.65) : alpha;
  o = vec4(min(col, vec3(1.0)) * strength, alpha);
}`;

const QUAD_VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uStep;
out vec4 o;
void main() {
  vec4 c = texture(uSrc, vUv) * 0.2270;
  c += (texture(uSrc, vUv + uStep * 1.3846) + texture(uSrc, vUv - uStep * 1.3846)) * 0.3162;
  c += (texture(uSrc, vUv + uStep * 3.2308) + texture(uSrc, vUv - uStep * 3.2308)) * 0.0703;
  o = c;
}`;

const COMPOSE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTube;
uniform sampler2D uGlow;
uniform sampler2D uGlowWide;
uniform float uGlowAmount;
uniform float uFloor;
out vec4 o;
void main() {
  vec4 tube = texture(uTube, vUv);
  vec4 glow = texture(uGlow, vUv) * 0.85 + texture(uGlowWide, vUv) * 0.7;
  // In 8-bit buffers the blur's last trace rounds into a flat sheet; fade it out gently instead of cutting it.
  if (uFloor > 0.0) glow *= smoothstep(uFloor, uFloor * 4.0, glow.a);
  // The light sits behind the glass: it shows around the tube, not on top of it.
  o = tube + glow * uGlowAmount * (1.0 - tube.a);
}`;

type Target = { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number };

export function createTubeRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: false });
  if (!gl) return null;

  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const shaders: WebGLShader[] = [];
  const programs: WebGLProgram[] = [];
  const program = (vert: string, frag: string, attribs: string[]) => {
    const p = gl.createProgram()!;
    const v = shader(gl.VERTEX_SHADER, vert);
    const f = shader(gl.FRAGMENT_SHADER, frag);
    shaders.push(v, f);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    attribs.forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    programs.push(p);
    const cache = new Map<string, WebGLUniformLocation | null>();
    return {
      p,
      u(name: string) {
        if (!cache.has(name)) cache.set(name, gl.getUniformLocation(p, name));
        return cache.get(name) ?? null;
      },
    };
  };

  const tubeAttribs = ["aPos", "aNormal", "aShape", "aOrder", "aHeat"];
  const P = {
    order: program(TUBE_VERT, ORDER_FRAG, tubeAttribs),
    tube: program(TUBE_VERT, TUBE_FRAG, tubeAttribs),
    blur: program(QUAD_VERT, BLUR_FRAG, ["aPos"]),
    compose: program(QUAD_VERT, COMPOSE_FRAG, ["aPos"]),
  };

  // The line's vertices, rewritten every frame.
  const lineVao = gl.createVertexArray()!;
  const lineBuffer = gl.createBuffer()!;
  gl.bindVertexArray(lineVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
  const stride = FLOATS * 4;
  const layout: [number, number, number][] = [[0, 2, 0], [1, 2, 2], [2, 2, 4], [3, 1, 6], [4, 1, 7]];
  for (const [loc, size, offset] of layout) {
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset * 4);
  }
  // One triangle that covers the screen, for the full-screen steps.
  const quadVao = gl.createVertexArray()!;
  const quadBuffer = gl.createBuffer()!;
  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  let data = new Float32Array(4096 * FLOATS);
  let used = 0;
  const grow = (verts: number) => {
    if ((used + verts) * FLOATS <= data.length) return;
    const next = new Float32Array(Math.max(data.length * 2, (used + verts) * FLOATS * 1.5));
    next.set(data.subarray(0, used * FLOATS));
    data = next;
  };
  const vert = (x: number, y: number, nx: number, ny: number, side: number, cap: number, order: number, heat: number) => {
    const o = used * FLOATS;
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = nx;
    data[o + 3] = ny;
    data[o + 4] = side;
    data[o + 5] = cap;
    data[o + 6] = order;
    data[o + 7] = heat;
    used++;
  };

  const sample = (pts: ArrayLike<number>, f: number, n: number): [number, number] => {
    const i = Math.max(0, Math.min(n - 1, Math.floor(f)));
    const j = Math.min(n - 1, i + 1);
    const t = f - i;
    return [pts[i * 2] + (pts[j * 2] - pts[i * 2]) * t, pts[i * 2 + 1] + (pts[j * 2 + 1] - pts[i * 2 + 1]) * t];
  };

  // Scratch for one stroke's visible points.
  let xs = new Float32Array(1024);
  let ys = new Float32Array(1024);
  let os = new Float32Array(1024);
  let limP = new Float32Array(1024);
  let limM = new Float32Array(1024);
  let soft = new Float32Array(1024);

  /** Writes one stroke as a strip: a round cap, the body, a round cap. Strips are chained with two repeated vertices. */
  const buildStroke = (s: TubeStroke) => {
    const n = s.points.length / 2;
    const from = Math.max(0, s.from);
    const to = Math.min(n - 1, s.to);
    if (n < 2 || to - from < 1e-3 || s.radius <= 0.05) return;
    const first = Math.ceil(from + 1e-6), last = Math.floor(to - 1e-6);
    const count = Math.max(0, last - first + 1) + 2;
    if (xs.length < count) {
      xs = new Float32Array(count * 2);
      ys = new Float32Array(count * 2);
      os = new Float32Array(count * 2);
    }
    let k = 0;
    const push = (f: number) => {
      const [x, y] = sample(s.points, f, n);
      xs[k] = x;
      ys[k] = y;
      os[k] = s.order + f * s.step;
      k++;
    };
    push(from);
    for (let i = first; i <= last; i++) {
      // A whole point right next to a fractional end adds nothing but a tangent that points anywhere.
      if (Math.abs(i - from) < 0.2 || Math.abs(to - i) < 0.2) continue;
      push(i);
    }
    push(to);
    if (k < 2) return;
    const r = s.radius;
    const headOrder = os[k - 1], tailOrder = os[0];
    const reach = r * 7;
    if (limP.length < k) {
      limP = new Float32Array(k * 2);
      limM = new Float32Array(k * 2);
      soft = new Float32Array(k * 2);
    }
    // Where the pen reverses (the foot of an h, the joint after an o) the line is drawn as two strokes meeting, each with
    // a round end, the way a pen turns back; bending one tube through a reversal crumples it.
    const cuts = [0];
    let best = -1, bestCos = 1;
    for (let i = 2; i < k - 2; i++) {
      const ux = xs[i] - xs[i - 2], uy = ys[i] - ys[i - 2], vx = xs[i + 2] - xs[i], vy = ys[i + 2] - ys[i];
      const cos = (ux * vx + uy * vy) / ((Math.hypot(ux, uy) * Math.hypot(vx, vy)) || 1);
      if (cos < -0.2) {
        if (cos < bestCos) {
          bestCos = cos;
          best = i;
        }
      } else if (best >= 0) {
        if (best - cuts[cuts.length - 1] >= 3 && k - 1 - best >= 3) cuts.push(best);
        best = -1;
        bestCos = 1;
      }
    }
    cuts.push(k - 1);
    // Each side of a reversal stops a little short of it; their round ends meet and make the turn.
    const spans: [number, number][] = [];
    const back = (i: number, d: number) => {
      let j = i, run = 0;
      while (j > 0 && run < d) {
        run += Math.hypot(xs[j] - xs[j - 1], ys[j] - ys[j - 1]);
        j--;
      }
      return j;
    };
    const ahead = (i: number, d: number) => {
      let j = i, run = 0;
      while (j < k - 1 && run < d) {
        run += Math.hypot(xs[j + 1] - xs[j], ys[j + 1] - ys[j]);
        j++;
      }
      return j;
    };
    for (let c = 0; c < cuts.length - 1; c++) {
      const i0 = c === 0 ? cuts[c] : ahead(cuts[c], r * 0.7);
      const i1 = c === cuts.length - 2 ? cuts[c + 1] : back(cuts[c + 1], r * 0.7);
      if (i1 - i0 >= 1) spans.push([i0, i1]);
    }
    grow(k * 2 + spans.length * 6);
    const startVert = used;
    for (const [i0, i1] of spans) {
      // How far each wall may reach: in a turn tighter than the tube the inside wall stops short of the turn's centre
      // instead of folding past it (folded walls draw fans of streaks). Eased along the line so it never creases.
      for (let i = i0; i <= i1; i++) {
        limP[i] = r;
        limM[i] = r;
        // A window the same size on both sides: a lopsided one near an end reads a bend that isn't there.
        const h = Math.min(2, i - i0, i1 - i);
        if (h < 1) continue;
        const a = i - h, b = i + h;
        const dx = xs[b] - 2 * xs[i] + xs[a], dy = ys[b] - 2 * ys[i] + ys[a];
        const bend = Math.hypot(dx, dy);
        if (bend < 1e-4) continue;
        const chord = Math.hypot(xs[b] - xs[a], ys[b] - ys[a]) / 2;
        const inner = Math.max(r * 0.2, Math.min(r, ((chord * chord) / bend) * 0.95));
        const tx = (xs[b] - xs[a]) / (chord * 2 || 1), ty = (ys[b] - ys[a]) / (chord * 2 || 1);
        if (dx * -ty + dy * tx > 0) limP[i] = inner;
        else limM[i] = inner;
      }
      for (const lim of [limP, limM]) {
        for (let i = i0; i <= i1; i++) {
          let m = r;
          for (let j = Math.max(i0, i - 3); j <= Math.min(i1, i + 3); j++) m = Math.min(m, lim[j]);
          soft[i] = m;
        }
        for (let i = i0; i <= i1; i++) {
          let sum = 0, w = 0;
          for (let j = Math.max(i0, i - 3); j <= Math.min(i1, i + 3); j++) {
            sum += soft[j];
            w++;
          }
          lim[i] = sum / w;
        }
      }
      for (let i = i0; i <= i1; i++) {
        const a = Math.max(i0, i - 2), b = Math.min(i1, i + 2);
        let tx = xs[b] - xs[a], ty = ys[b] - ys[a];
        const len = Math.hypot(tx, ty) || 1;
        tx /= len;
        ty /= len;
        const nx = -ty, ny = tx;
        const heat = Math.min(1, s.headHeat * Math.exp(-(headOrder - os[i]) / reach) + s.tailHeat * Math.exp(-(os[i] - tailOrder) / reach));
        // The caps take the walls of the body beside them, so an end inside a tight curl doesn't flare into a corner.
        const plus = limP[i], minus = limM[i];
        if (i === i0) {
          // Leading cap, and a repeat of its first vertex to join the previous strip.
          const cx = xs[i] - tx * r, cy = ys[i] - ty * r;
          if (used > 0) vert(cx + nx * plus, cy + ny * plus, nx, ny, 1, -1, os[i], heat);
          vert(cx + nx * plus, cy + ny * plus, nx, ny, 1, -1, os[i], heat);
          vert(cx - nx * minus, cy - ny * minus, nx, ny, -1, -1, os[i], heat);
        }
        vert(xs[i] + nx * plus, ys[i] + ny * plus, nx, ny, 1, 0, os[i], heat);
        vert(xs[i] - nx * minus, ys[i] - ny * minus, nx, ny, -1, 0, os[i], heat);
        if (i === i1) {
          const cx = xs[i] + tx * r, cy = ys[i] + ty * r;
          vert(cx + nx * plus, cy + ny * plus, nx, ny, 1, 1, os[i], heat);
          vert(cx - nx * minus, cy - ny * minus, nx, ny, -1, 1, os[i], heat);
          // Repeat the last vertex so the next strip's join makes only empty triangles.
          vert(cx - nx * minus, cy - ny * minus, nx, ny, -1, 1, os[i], heat);
        }
      }
    }
    return startVert;
  };

  const targets: Target[] = [];
  // The glow is blurred in half floats where the GPU can render them, so its faint edge fades smoothly.
  const halfFloat = !!gl.getExtension("EXT_color_buffer_float");
  const makeTarget = (w: number, h: number, soft = false): Target => {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (soft && halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const t = { tex, fb, w, h };
    targets.push(t);
    return t;
  };
  let T: { order: Target; tube: Target; glowA: Target; glowB: Target; wideA: Target; wideB: Target } | null = null;
  const sizeTargets = () => {
    const w = canvas.width, h = canvas.height;
    if (T && T.tube.w === w && T.tube.h === h) return T;
    targets.splice(0).forEach((t) => {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    });
    const qw = Math.max(1, Math.round(w / 4)), qh = Math.max(1, Math.round(h / 4));
    const ew = Math.max(1, Math.round(w / 8)), eh = Math.max(1, Math.round(h / 8));
    T = { order: makeTarget(w, h, true), tube: makeTarget(w, h), glowA: makeTarget(qw, qh, true), glowB: makeTarget(qw, qh, true), wideA: makeTarget(ew, eh, true), wideB: makeTarget(ew, eh, true) };
    return T;
  };

  const into = (t: Target | null) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null);
    gl.viewport(0, 0, t ? t.w : canvas.width, t ? t.h : canvas.height);
  };
  const bindTex = (unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  };
  const blur = (src: Target, mid: Target, out: Target, spread: number) => {
    gl.useProgram(P.blur.p);
    gl.bindVertexArray(quadVao);
    into(mid);
    bindTex(0, src.tex, P.blur.u("uSrc"));
    gl.uniform2f(P.blur.u("uStep"), spread / mid.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    into(out);
    bindTex(0, mid.tex, P.blur.u("uSrc"));
    gl.uniform2f(P.blur.u("uStep"), 0, spread / out.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const paletteData = new Float32Array(MAX_COLORS * 3);
  let lost = false;
  canvas.addEventListener("webglcontextlost", () => (lost = true));

  return {
    draw(strokes: TubeStroke[], look: TubeLook) {
      if (lost) return;
      const t = sizeTargets();
      used = 0;
      for (const s of strokes) buildStroke(s);
      const view: [number, number] = [canvas.width, canvas.height];
      const total = Math.max(1, look.total);
      const maxRadius = strokes.reduce((m, s) => Math.max(m, s.radius), 1);

      gl.bindVertexArray(lineVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, used * FLOATS), gl.STREAM_DRAW);

      // 1. Which pass of the line is highest and lowest at each pixel.
      into(t.order);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (used) {
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.MAX);
        gl.useProgram(P.order.p);
        gl.uniform2fv(P.order.u("uView"), view);
        gl.uniform1f(P.order.u("uTotal"), total);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, used);
      }

      // 2. The tube, in the order it was drawn, premultiplied.
      into(t.tube);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (used) {
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(P.tube.p);
        gl.uniform2fv(P.tube.u("uView"), view);
        gl.uniform1f(P.tube.u("uTotal"), total);
        // Two fragments belong to one pass of the line unless they are further apart along it than a few tube widths.
        gl.uniform1f(P.tube.u("uGap"), Math.max((maxRadius * 5) / total, 3 / 255));
        gl.uniform1f(P.tube.u("uEps"), halfFloat ? 0.0015 : 1.5 / 255);
        const count = Math.max(1, Math.min(MAX_COLORS, look.palette.length));
        paletteData.fill(0);
        for (let i = 0; i < count; i++) paletteData.set(look.palette[i], i * 3);
        gl.uniform3fv(P.tube.u("uPalette"), paletteData);
        gl.uniform1i(P.tube.u("uCount"), count);
        gl.uniform1f(P.tube.u("uPeriod"), Math.max(1, look.period));
        gl.uniform1f(P.tube.u("uShift"), look.shift);
        gl.uniform1f(P.tube.u("uDark"), look.dark ? 1 : 0);
        bindTex(0, t.order.tex, P.tube.u("uOrderMap"));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, used);
      }
      gl.disable(gl.BLEND);

      // 3. The light it gives off: a near glow and a wide one.
      const glow = used ? look.glow : 0;
      if (glow > 0) {
        // Several narrow passes rather than a few wide ones: a sparse kernel leaves rings in the light.
        blur(t.tube, t.glowA, t.glowB, 1.4);
        blur(t.glowB, t.glowA, t.glowB, 1.4);
        blur(t.glowB, t.wideA, t.wideB, 1.3);
        blur(t.wideB, t.wideA, t.wideB, 1.3);
        blur(t.wideB, t.wideA, t.wideB, 1.3);
      }
      gl.useProgram(P.compose.p);
      gl.bindVertexArray(quadVao);
      into(null);
      bindTex(0, t.tube.tex, P.compose.u("uTube"));
      bindTex(1, t.glowB.tex, P.compose.u("uGlow"));
      bindTex(2, t.wideB.tex, P.compose.u("uGlowWide"));
      gl.uniform1f(P.compose.u("uGlowAmount"), glow);
      gl.uniform1f(P.compose.u("uFloor"), halfFloat ? 0 : 1.5 / 255);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    },
    dispose() {
      targets.forEach((t) => {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fb);
      });
      programs.forEach((p) => gl.deleteProgram(p));
      shaders.forEach((s) => gl.deleteShader(s));
      gl.deleteBuffer(lineBuffer);
      gl.deleteBuffer(quadBuffer);
      gl.deleteVertexArray(lineVao);
      gl.deleteVertexArray(quadVao);
    },
  };
}

export type TubeRenderer = NonNullable<ReturnType<typeof createTubeRenderer>>;

/** Any CSS colour, theme variables included, as 0–1 RGB: resolved by the browser, read back from one pixel. */
export function resolveColors(host: HTMLElement, colors: string[]): Rgb[] {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  host.appendChild(probe);
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const out = colors.map((css): Rgb => {
    probe.style.color = "";
    probe.style.color = css;
    const computed = getComputedStyle(probe).color;
    if (!paint) return [0.2, 0.36, 0.87];
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = "#3a5ddd";
    paint.fillStyle = computed;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
    return [r / 255, g / 255, b / 255];
  });
  probe.remove();
  return out;
}
