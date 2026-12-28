"use client";

// Hairline UI · light-writing · MIT License
// Copyright (c) 2026 Hairline UI · https://hairlineui.com/license#components

/* ─────────────────────────────────────────────────────────
 * LIGHT WRITING geometry: words and marks as lines a pen draws
 *
 * Everything here is pure and React-free. Units are x-heights
 * (the height of a lowercase x is 1), y down, baseline at 0.
 *
 *   layoutText   letters from the script, chained into the lines
 *                a hand would draw: joined letters become one
 *                stroke, i-dots and t-crosses come after the word
 *   parsePath    any SVG path (a logo) as strokes, through the
 *                browser's own path geometry
 *   timeDrawing  when the pen reaches each point: it slows in
 *                tight curves and runs on the straights, by the
 *                two-thirds power law of human handwriting
 *   pairDrawings what each stroke of one drawing turns into in the
 *                next, so a word can morph into a mark
 * ───────────────────────────────────────────────────────── */

import { SCRIPT_GLYPHS, SCRIPT_X_HEIGHT } from "./light-writing-glyphs";

/** One stroke: x, y pairs at an even spacing. */
export type Stroke = Float32Array;

export interface Drawing {
  strokes: Stroke[];
  /** Left, top, right, bottom. */
  bounds: [number, number, number, number];
}

/** A drawing with the pen's timing: when it reaches each point, in seconds at speed 1. */
export interface TimedStroke {
  points: Float32Array;
  /** Distance along the stroke at each point. */
  along: Float32Array;
  /** Seconds after the drawing starts at which the pen reaches each point. */
  at: Float32Array;
  length: number;
}
export interface TimedDrawing {
  strokes: TimedStroke[];
  bounds: [number, number, number, number];
  duration: number;
}

/** Spacing of the points every stroke is resampled to, in x-heights. */
export const SPACING = 0.035;
/** A letter's stroke joins the line when it starts this close to the pen (x-heights): long strokes from further away, so
 * the connector up to an o or an a is drawn, short ones (dots, crosses, accents) only when they touch. */
const JOIN = 1.4;
/** How much closer the far end of a stroke must be before it is drawn backwards. */
const FLIP = 0.3;
const JOIN_SHORT = 0.5;
const SHORT = 1.1;
/** Extra room between letters, as a fraction of each advance: the tube is thicker than the script's pen. */
const TRACKING = 1.06;

const glyphCache = new Map<string, { advance: number; strokes: number[][] } | null>();

function glyph(ch: string) {
  const hit = glyphCache.get(ch);
  if (hit !== undefined) return hit;
  const raw = SCRIPT_GLYPHS[ch];
  let out: { advance: number; strokes: number[][] } | null = null;
  if (raw !== undefined) {
    const [advance, ...parts] = raw.split(";");
    out = {
      advance: +advance / SCRIPT_X_HEIGHT,
      strokes: parts.map((part) => {
        const v = part.split(" ").map(Number);
        const pts: number[] = [];
        let x = 0, y = 0;
        for (let i = 0; i < v.length; i += 2) {
          x += v[i];
          y += v[i + 1];
          pts.push(x / SCRIPT_X_HEIGHT, -y / SCRIPT_X_HEIGHT);
        }
        return pts;
      }),
    };
  }
  glyphCache.set(ch, out);
  return out;
}

/** Whether the script has a letter for every character (spaces aside). */
export function canWrite(text: string) {
  for (const ch of text) if (!/\s/.test(ch) && !glyph(ch)) return false;
  return true;
}

const polyLength = (pts: number[]) => {
  let L = 0;
  for (let i = 2; i < pts.length; i += 2) L += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return L;
};

const reversed = (pts: number[]) => {
  const out: number[] = [];
  for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);
  return out;
};

/**
 * The text as the strokes a hand would draw, in order. Letters that meet are chained into one line; what is left of a
 * letter (a dot, a cross) is drawn after its word, the way people dot their i's last.
 */
export function layoutText(text: string): Drawing {
  const lines: number[][] = [];
  let lifts: number[][] = [];
  let main: number[] | null = null;
  let x = 0;
  const flush = () => {
    if (main) lines.push(main);
    lines.push(...lifts);
    main = null;
    lifts = [];
  };
  for (const ch of text.normalize("NFC")) {
    if (/\s/.test(ch)) {
      flush();
      x += (glyph(" ")?.advance ?? 1.26) * TRACKING;
      continue;
    }
    const g = glyph(ch) ?? glyph("?");
    if (!g) continue;
    const rest = g.strokes.map((s) => s.map((v, i) => (i % 2 === 0 ? v + x : v)));
    // Carry on from where the pen is, as long as the next part starts close by.
    while (rest.length) {
      if (!main) {
        // A new line starts with the letter's longest stroke, drawn so it ends on the right, towards the next letter.
        let best = 0;
        for (let i = 1; i < rest.length; i++) if (rest[i].length > rest[best].length) best = i;
        const s = rest.splice(best, 1)[0];
        main = s[0] > s[s.length - 2] ? reversed(s) : s;
        continue;
      }
      const ex = main[main.length - 2], ey = main[main.length - 1];
      let pick = -1, flip = false, near = Infinity;
      for (let i = 0; i < rest.length; i++) {
        const s = rest[i];
        const reach = polyLength(s) < SHORT ? JOIN_SHORT : JOIN;
        const a = Math.hypot(s[0] - ex, s[1] - ey);
        const b = Math.hypot(s[s.length - 2] - ex, s[s.length - 1] - ey);
        // Keep the script's own direction (an o goes round anticlockwise) unless the far end is clearly closer.
        const d = Math.min(a, b + FLIP);
        if (d < reach && d < near) {
          near = d;
          pick = i;
          flip = b + FLIP < a;
        }
      }
      if (pick < 0) break;
      const s = rest.splice(pick, 1)[0];
      main.push(...(flip ? reversed(s) : s));
    }
    // A capital that doesn't reach its neighbour: lift the pen and start again.
    if (rest.length && main) {
      const head = rest.reduce((a, b) => (b.length > a.length ? b : a));
      const ex = main[main.length - 2];
      if (Math.min(head[0], head[head.length - 2]) > ex + JOIN) {
        lines.push(main);
        main = null;
        rest.splice(rest.indexOf(head), 1);
        main = head[0] > head[head.length - 2] ? reversed(head) : head;
      }
    }
    lifts.push(...rest);
    x += g.advance * TRACKING;
  }
  flush();
  return finish(lines.map((l) => resample(relax(resample(smooth(l), SPACING)), SPACING)));
}

/** A path from an SVG (a logo, a signature) as strokes, sized so it stands `height` x-heights tall. */
export function parsePath(d: string, height = 2.6): Drawing {
  if (typeof document === "undefined") return finish([]);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  let total = 0;
  try {
    total = path.getTotalLength();
  } catch {
    return finish([]);
  }
  if (!(total > 0)) return finish([]);
  const lines: number[][] = [];
  const steps = Math.min(6000, Math.max(200, Math.ceil(total / 0.5)));
  const step = total / steps;
  let line: number[] = [];
  let px = NaN, py = NaN;
  for (let i = 0; i <= steps; i++) {
    const p = path.getPointAtLength(i * step);
    // getPointAtLength skips the gap of a move: a jump much longer than a step is the pen lifting.
    if (line.length && Math.hypot(p.x - px, p.y - py) > step * 3) {
      if (line.length >= 4) lines.push(line);
      line = [];
    }
    line.push(p.x, p.y);
    px = p.x;
    py = p.y;
  }
  if (line.length >= 4) lines.push(line);
  let top = Infinity, bottom = -Infinity, left = Infinity;
  for (const l of lines)
    for (let i = 0; i < l.length; i += 2) {
      left = Math.min(left, l[i]);
      top = Math.min(top, l[i + 1]);
      bottom = Math.max(bottom, l[i + 1]);
    }
  const k = height / Math.max(1e-6, bottom - top);
  return finish(lines.map((l) => resample(l.map((v, i) => (i % 2 === 0 ? (v - left) * k : (v - bottom) * k)), SPACING)));
}

function finish(strokes: Stroke[]): Drawing {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const s of strokes)
    for (let i = 0; i < s.length; i += 2) {
      l = Math.min(l, s[i]);
      r = Math.max(r, s[i]);
      t = Math.min(t, s[i + 1]);
      b = Math.max(b, s[i + 1]);
    }
  return { strokes, bounds: strokes.length ? [l, t, r, b] : [0, 0, 0, 0] };
}

/** Centripetal Catmull-Rom through the points, so the script's straight segments become one smooth curve. */
function smooth(pts: number[]): number[] {
  const n = pts.length / 2;
  if (n < 3) return pts;
  const P = (i: number): [number, number] => {
    if (i < 0) return [2 * pts[0] - pts[2], 2 * pts[1] - pts[3]];
    if (i >= n) return [2 * pts[(n - 1) * 2] - pts[(n - 2) * 2], 2 * pts[(n - 1) * 2 + 1] - pts[(n - 2) * 2 + 1]];
    return [pts[i * 2], pts[i * 2 + 1]];
  };
  const out: number[] = [pts[0], pts[1]];
  for (let i = 0; i < n - 1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const knot = (a: [number, number], b: [number, number]) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t1 = knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
    const seg = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const sub = Math.max(2, Math.ceil(seg / (SPACING * 0.5)));
    for (let k = 1; k <= sub; k++) {
      const t = t1 + ((t2 - t1) * k) / sub;
      const xy: number[] = [];
      for (let c = 0; c < 2; c++) {
        const a1 = ((t1 - t) / t1) * p0[c] + (t / t1) * p1[c];
        const a2 = ((t2 - t) / (t2 - t1)) * p1[c] + ((t - t1) / (t2 - t1)) * p2[c];
        const a3 = ((t3 - t) / (t3 - t2)) * p2[c] + ((t - t2) / (t3 - t2)) * p3[c];
        const b1 = ((t2 - t) / t2) * a1 + (t / t2) * a2;
        const b2 = ((t3 - t) / (t3 - t1)) * a2 + ((t - t1) / (t3 - t1)) * a3;
        xy.push(((t2 - t) / (t2 - t1)) * b1 + ((t - t1) / (t2 - t1)) * b2);
      }
      out.push(xy[0], xy[1]);
    }
  }
  return out;
}

/** A few passes of neighbour averaging: the script's sharpest corners become small round turns a tube can follow. */
function relax(pts: Float32Array, passes = 4): Float32Array {
  const n = pts.length / 2;
  let a = pts;
  for (let p = 0; p < passes; p++) {
    const b = Float32Array.from(a);
    for (let i = 1; i < n - 1; i++) {
      b[i * 2] = a[i * 2] * 0.5 + (a[i * 2 - 2] + a[i * 2 + 2]) * 0.25;
      b[i * 2 + 1] = a[i * 2 + 1] * 0.5 + (a[i * 2 - 1] + a[i * 2 + 3]) * 0.25;
    }
    a = b;
  }
  return a;
}

/** Points at an even spacing along a polyline. */
export function resample(pts: ArrayLike<number>, spacing: number): Float32Array {
  const n = pts.length / 2;
  if (n < 2) return Float32Array.from(pts);
  const out: number[] = [pts[0], pts[1]];
  let carry = 0;
  for (let i = 0; i < n - 1; i++) {
    const ax = pts[i * 2], ay = pts[i * 2 + 1], bx = pts[i * 2 + 2], by = pts[i * 2 + 3];
    const len = Math.hypot(bx - ax, by - ay);
    let d = spacing - carry;
    while (d <= len) {
      const t = d / len;
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      d += spacing;
    }
    carry = len - (d - spacing);
  }
  const lx = pts[(n - 1) * 2], ly = pts[(n - 1) * 2 + 1];
  if (Math.hypot(lx - out[out.length - 2], ly - out[out.length - 1]) > spacing * 0.25) out.push(lx, ly);
  return Float32Array.from(out);
}

/** The same stroke as `count` points spread evenly along it. */
export function resampleCount(s: Stroke, count: number): Float32Array {
  const n = s.length / 2;
  const along = new Float32Array(n);
  for (let i = 1; i < n; i++) along[i] = along[i - 1] + Math.hypot(s[i * 2] - s[i * 2 - 2], s[i * 2 + 1] - s[i * 2 - 1]);
  const total = along[n - 1] || 1;
  const out = new Float32Array(count * 2);
  let j = 0;
  for (let k = 0; k < count; k++) {
    const want = (total * k) / Math.max(1, count - 1);
    while (j < n - 2 && along[j + 1] < want) j++;
    const span = along[j + 1] - along[j] || 1;
    const t = n > 1 ? Math.min(1, Math.max(0, (want - along[j]) / span)) : 0;
    out[k * 2] = s[j * 2] + ((s[(j + 1) * 2] ?? s[j * 2]) - s[j * 2]) * t;
    out[k * 2 + 1] = s[j * 2 + 1] + ((s[(j + 1) * 2 + 1] ?? s[j * 2 + 1]) - s[j * 2 + 1]) * t;
  }
  return out;
}

/** Pen speed in x-heights per second at speed 1, on a curve of radius one x-height. */
const PEN = 17;
/** Time the pen spends in the air between strokes, in seconds at speed 1. */
const LIFT = 0.12;

/**
 * When the pen reaches each point. Hands slow down in tight curves and speed up on gentle ones: speed grows with the cube
 * root of the curve's radius (the two-thirds power law of drawing movements), so a loop takes its time and a stroke runs.
 */
export function timeDrawing(drawing: Drawing): TimedDrawing {
  let clock = 0;
  const strokes = drawing.strokes.map((points, k): TimedStroke => {
    if (k > 0) clock += LIFT;
    const n = points.length / 2;
    const along = new Float32Array(n);
    const at = new Float32Array(n);
    const speed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
      const c = Math.min(n - 1, Math.max(0, i));
      // Curvature from the turn between the points around this one.
      const ux = points[c * 2] - points[a * 2], uy = points[c * 2 + 1] - points[a * 2 + 1];
      const vx = points[b * 2] - points[c * 2], vy = points[b * 2 + 1] - points[c * 2 + 1];
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      let radius = 4;
      if (lu > 1e-6 && lv > 1e-6) {
        const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
        radius = turn > 1e-4 ? Math.min(4, ((lu + lv) / 2) / turn) : 4;
      }
      speed[i] = PEN * Math.cbrt(Math.max(0.08, radius));
    }
    // A hand can't change speed instantly: smooth it, and let the pen get going at the start of a stroke.
    const eased = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0, w = 0;
      for (let j = Math.max(0, i - 6); j <= Math.min(n - 1, i + 6); j++) {
        sum += speed[j];
        w++;
      }
      const start = Math.min(1, 0.45 + (i * SPACING) / 0.9);
      eased[i] = (sum / w) * start;
    }
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(points[i * 2] - points[i * 2 - 2], points[i * 2 + 1] - points[i * 2 - 1]);
      along[i] = along[i - 1] + d;
      at[i] = at[i - 1] + d / ((eased[i] + eased[i - 1]) / 2);
    }
    for (let i = 0; i < n; i++) at[i] += clock;
    clock = at[n - 1];
    return { points, along, at, length: along[n - 1] };
  });
  return { strokes, bounds: drawing.bounds, duration: clock };
}

/** Where the pen is along a stroke at time `t`: a point index with its fraction, or -1 before it starts. */
export function penIndex(stroke: TimedStroke, t: number): number {
  const at = stroke.at;
  const n = at.length;
  if (t <= at[0]) return -1;
  if (t >= at[n - 1]) return n - 1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo + (t - at[lo]) / Math.max(1e-6, at[hi] - at[lo]);
}

/** One stroke's journey in a morph: from these points to those, both with the same count. */
export interface MorphPair {
  from: Float32Array;
  to: Float32Array;
  /** Thickness at the start and end: a stroke with no partner shrinks away, or grows from nothing. */
  fromSize: number;
  toSize: number;
}

const strokeLength = (s: Stroke) => {
  let L = 0;
  for (let i = 2; i < s.length; i += 2) L += Math.hypot(s[i] - s[i - 2], s[i + 1] - s[i - 1]);
  return L;
};

function centroid(s: Stroke): [number, number] {
  let x = 0, y = 0;
  const n = s.length / 2;
  for (let i = 0; i < s.length; i += 2) {
    x += s[i];
    y += s[i + 1];
  }
  return [x / n, y / n];
}

/**
 * What each stroke of `a` becomes in `b`. Strokes pair up longest with longest, each turned the way that moves its
 * points least; a stroke left over melts into a point (or grows out of one) where its partner line passes closest.
 */
export function pairDrawings(a: Stroke[], b: Stroke[]): MorphPair[] {
  const byLength = (list: Stroke[]) => list.map((s) => ({ s, L: strokeLength(s) })).sort((p, q) => q.L - p.L);
  const A = byLength(a), B = byLength(b);
  const pairs: MorphPair[] = [];
  const shared = Math.min(A.length, B.length);
  for (let i = 0; i < shared; i++) {
    const n = Math.max(24, Math.ceil(Math.max(A[i].s.length, B[i].s.length) / 2));
    const from = resampleCount(A[i].s, n);
    const fwd = resampleCount(B[i].s, n);
    const back = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      back[k * 2] = fwd[(n - 1 - k) * 2];
      back[k * 2 + 1] = fwd[(n - 1 - k) * 2 + 1];
    }
    let df = 0, db = 0;
    for (let k = 0; k < n * 2; k++) {
      df += (from[k] - fwd[k]) ** 2;
      db += (from[k] - back[k]) ** 2;
    }
    pairs.push({ from, to: db < df ? back : fwd, fromSize: 1, toSize: 1 });
  }
  const anchor = pairs[0];
  const pointFor = (s: Stroke, side: "from" | "to") => {
    const [cx, cy] = centroid(s);
    if (!anchor) return [cx, cy] as [number, number];
    const line = anchor[side];
    let best = 0, bd = Infinity;
    for (let k = 0; k < line.length; k += 2) {
      const d = (line[k] - cx) ** 2 + (line[k + 1] - cy) ** 2;
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    return [line[best], line[best + 1]] as [number, number];
  };
  for (let i = shared; i < A.length; i++) {
    const n = Math.max(8, A[i].s.length / 2);
    const from = resampleCount(A[i].s, n);
    const [px, py] = pointFor(A[i].s, "to");
    const to = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      to[k * 2] = px;
      to[k * 2 + 1] = py;
    }
    pairs.push({ from, to, fromSize: 1, toSize: 0 });
  }
  for (let i = shared; i < B.length; i++) {
    const n = Math.max(8, B[i].s.length / 2);
    const to = resampleCount(B[i].s, n);
    const [px, py] = pointFor(B[i].s, "from");
    const from = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      from[k * 2] = px;
      from[k * 2 + 1] = py;
    }
    pairs.push({ from, to, fromSize: 0, toSize: 1 });
  }
  return pairs;
}
