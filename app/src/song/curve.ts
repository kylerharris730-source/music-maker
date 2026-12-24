// The shape of automation between points. A lane's points are played as a flat
// list, [beat, value, curve] × n; the curve is the bend of the line from that
// point to the next: 0 straight, up to 1 slow then fast, down to -1 fast then slow.
import type { AutomationPoint } from './model.ts';

export const pointStride = 3;
const steepest = 6;         // e-folds across the line at curve 1

export const lanePoints = (points: AutomationPoint[]): Float64Array =>
  Float64Array.from(points.flatMap(p => [p.beat, p.value, p.curve ?? 0]));

// How far along the line's rise it is, x of the way through.
export function bend(x: number, curve: number): number {
  const k = curve * steepest;
  return Math.abs(k) < 1e-4 ? x : (Math.exp(k * x) - 1) / (Math.exp(k) - 1);
}

// A lane's value at a beat: flat before the first point and after the last.
// Where two points share a beat, the later one holds from there on.
export function laneValue(points: ArrayLike<number>, beat: number): number {
  const n = points.length / pointStride;
  if (!n) return 0;
  const last = (n - 1) * pointStride;
  if (beat >= points[last]) return points[last + 1];
  if (beat < points[0]) return points[1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid * pointStride] <= beat) lo = mid; else hi = mid;
  }
  const a = lo * pointStride, b = hi * pointStride;
  const b0 = points[a], v0 = points[a + 1], b1 = points[b], v1 = points[b + 1];
  return b1 > b0 ? v0 + (v1 - v0) * bend((beat - b0) / (b1 - b0), points[a + 2]) : v1;
}

// The points of a lane inside [from, to], with a point pinned at each end so it
// plays the same there on its own. A bent line cut in two is two bent lines:
// a part of an exponential is an exponential.
export function cutLane(points: AutomationPoint[], from: number, to: number): AutomationPoint[] {
  if (!points.length) return [];
  const flat = lanePoints(points);
  const inside = points.filter(p => p.beat >= from - 1e-9 && p.beat <= to + 1e-9);
  const out = inside.map(p => ({ ...p }));
  const bendOf = (beat: number, until: number) => {
    const i = points.findLastIndex(p => p.beat <= beat + 1e-9), p = points[i], next = points[i + 1];
    return p?.curve && next && next.beat > p.beat ? p.curve * (until - beat) / (next.beat - p.beat) : 0;
  };
  const pin = (beat: number, value: number, until: number): AutomationPoint => {
    const curve = bendOf(beat, until);
    return { beat, value, ...(Math.abs(curve) > 1e-4 ? { curve } : {}) };
  };
  if (!out.length || out[0].beat > from + 1e-9) out.unshift(pin(from, laneValue(flat, from), out[0]?.beat ?? to));
  if (to !== Infinity && out[out.length - 1].beat < to - 1e-9) {
    // The last point's line now stops short, at `to`.
    const i = out.length - 1, p = out[i], next = points.find(x => x.beat > to);
    if (p.curve && next) {
      const whole = points.findLast(x => x.beat <= p.beat + 1e-9)!;
      p.curve = whole.curve! * (to - p.beat) / (next.beat - whole.beat);
      if (Math.abs(p.curve) <= 1e-4) delete p.curve;
    }
    // Just before `to`: a jump exactly there belongs to what follows.
    out.push({ beat: to, value: laneValue(flat, to - 1e-9) });
  }
  return out;
}

// Drops points that change nothing: on a straight line between their neighbours, or repeats of a flat stretch.
export function tidyLane(points: AutomationPoint[]): AutomationPoint[] {
  const out: AutomationPoint[] = [];
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  points.forEach((p, i) => {
    const prev = out[out.length - 1], next = points[i + 1];
    if (prev && same(prev.beat, p.beat) && same(prev.value, p.value)) { out[out.length - 1] = p; return; }
    // Of several at one beat only the first (where the line arrives) and the last (where it leaves) matter.
    if (prev && out.length > 1 && same(prev.beat, p.beat) && same(out[out.length - 2].beat, p.beat)) { out[out.length - 1] = p; return; }
    if (prev && next && !prev.curve && !p.curve && next.beat > prev.beat && p.beat > prev.beat && next.beat > p.beat) {
      const on = prev.value + (next.value - prev.value) * (p.beat - prev.beat) / (next.beat - prev.beat);
      if (same(on, p.value)) return;
    }
    out.push(p);
  });
  // Two points at the very start: only the later is ever heard.
  while (out.length > 1 && out[1].beat <= 1e-9) out.shift();
  return out;
}

// Drops points a line between their neighbours already passes near enough:
// closer than most, measured on the setting's own 0..1 (unit).
export function thinLane(points: AutomationPoint[], unit: (value: number) => number, most: number): AutomationPoint[] {
  const keep = new Set([0, points.length - 1]);
  const split = (a: number, b: number) => {
    let worst = 0, at = -1;
    const p = points[a], q = points[b];
    for (let i = a + 1; i < b; i++) {
      const line = q.beat > p.beat ? p.value + (q.value - p.value) * (points[i].beat - p.beat) / (q.beat - p.beat) : q.value;
      const off = Math.abs(unit(points[i].value) - unit(line));
      if (off > worst) { worst = off; at = i; }
    }
    if (worst > most) { keep.add(at); split(a, at); split(at, b); }
  };
  if (points.length > 2) split(0, points.length - 1);
  return points.filter((_, i) => keep.has(i));
}
