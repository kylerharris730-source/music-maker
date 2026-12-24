// Writing tools: what the piano roll's Tools menu does to notes. Everything
// here takes notes and gives back changes or new notes, and touches nothing.
// Times are beats from the region's start.
import type { NoteChange } from './commands.ts';
import type { Groove, Note } from './model.ts';

export type NewNote = Omit<Note, 'id'>;
export interface Edit { remove: number[]; add: NewNote[] }

// The same luck for the same seed, so a preview does not flicker while a slider moves.
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const least = 1 / 64;
const velocity = (v: number) => Math.max(1, Math.min(127, Math.round(v)));

// Notes that start together (within a 1/32), low to high, in order of time.
export function chordsOf<T extends Pick<Note, 'start' | 'pitch'>>(notes: T[], within = 1 / 8): T[][] {
  const out: T[][] = [];
  for (const n of [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
    const last = out[out.length - 1];
    if (last && n.start - last[0].start < within - 1e-9) last.push(n); else out.push([n]);
  }
  for (const c of out) c.sort((a, b) => a.pitch - b.pitch);
  return out;
}

// ---- feel ------------------------------------------------------------------------

// timing: how far a note may stray, beats. loudness: 0..1, a part of its velocity.
export function humanize(notes: Note[], timing: number, loudness: number, seed: number): NoteChange[] {
  const r = random(seed);
  // Two draws added together: most notes stray a little, few stray far.
  const stray = () => r() + r() - 1;
  return [...notes].sort((a, b) => a.start - b.start || a.id - b.id).map(n => {
    const start = Math.max(0, n.start + stray() * timing);
    return { id: n.id, start, velocity: velocity(n.velocity * (1 + stray() * loudness)) };
  });
}

// spread: beats from a chord's first string to its last. How they end stays as it was.
export function strum(notes: Note[], spread: number, way: 'down' | 'up' | 'both', softer = 0): NoteChange[] {
  return chordsOf(notes).filter(c => c.length > 1).flatMap((chord, k) => {
    const up = way === 'up' || (way === 'both' && k % 2 === 1);
    const order = up ? [...chord].reverse() : chord;       // a guitar's down-stroke goes from the low strings up
    const at = Math.min(...chord.map(n => n.start));
    return order.map((n, i) => {
      const start = at + spread * i / (order.length - 1);
      return { id: n.id, start, length: Math.max(least, n.start + n.length - start), velocity: velocity(n.velocity * (1 - softer * i / (order.length - 1))) };
    });
  });
}

// Every note goes on until the next begins, less a gap (or, below zero, that much over it).
export function legato(notes: Note[], gap: number, end: number): NoteChange[] {
  const chords = chordsOf(notes);
  return chords.flatMap((chord, i) => {
    const next = chords[i + 1]?.[0].start ?? Math.max(end, ...chord.map(n => n.start + n.length));
    return chord.map(n => ({ id: n.id, length: Math.max(least, next - n.start - (chords[i + 1] ? gap : 0)) }));
  });
}

export type ArpWay = 'up' | 'down' | 'up and down' | 'as played' | 'random';
export const arpWays: ArpWay[] = ['up', 'down', 'up and down', 'as played', 'random'];

// Held chords as a run of single notes, one every `rate` beats, for as long as something is held.
export function arpeggiate(notes: Note[], o: { rate: number; way: ArpWay; octaves: number; gate: number; seed?: number }): Edit {
  const r = random(o.seed ?? 1);
  const add: NewNote[] = [];
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  if (!sorted.length) return { remove: [], add };
  const end = Math.max(...sorted.map(n => n.start + n.length));
  let held = '', count = 0;
  for (let k = 0; ; k++) {
    const t = sorted[0].start + k * o.rate;
    if (t >= end - 1e-6) break;
    // Notes struck slightly late still belong to the step they were meant for.
    const now = sorted.filter(n => n.start <= t + o.rate / 4 && n.start + n.length > t + o.rate / 4);
    if (!now.length) continue;
    const key = now.map(n => n.id).join();
    if (key !== held) { held = key; count = 0; }         // another chord starts the pattern again
    const one = o.way === 'as played' ? now : [...now].sort((a, b) => a.pitch - b.pitch);
    let run = Array.from({ length: Math.max(1, Math.round(o.octaves)) }, (_, oct) => one.map(n => ({ ...n, pitch: n.pitch + 12 * oct }))).flat().filter(n => n.pitch <= 127);
    if (o.way === 'down') run.reverse();
    if (o.way === 'up and down' && run.length > 2) run = [...run, ...run.slice(1, -1).reverse()];
    const n = run[o.way === 'random' ? Math.floor(r() * run.length) : count % run.length];
    count++;
    add.push({ pitch: n.pitch, start: t, length: Math.max(least, Math.min(o.rate * o.gate, end - t)), velocity: n.velocity });
  }
  return { remove: notes.map(n => n.id), add };
}

// ---- chords ------------------------------------------------------------------------

export const chordShapes: Record<string, number[]> = {
  Major: [0, 4, 7], Minor: [0, 3, 7], 'Sus 2': [0, 2, 7], 'Sus 4': [0, 5, 7], Diminished: [0, 3, 6], Augmented: [0, 4, 8], Fifth: [0, 7, 12],
  'Major 7': [0, 4, 7, 11], 'Minor 7': [0, 3, 7, 10], 'Dominant 7': [0, 4, 7, 10], 'Half-diminished 7': [0, 3, 6, 10],
  'Major 9': [0, 4, 7, 11, 14], 'Minor 9': [0, 3, 7, 10, 14], 'Add 9': [0, 4, 7, 14], Sixth: [0, 4, 7, 9],
};

// The chord a scale builds on one of its notes, every other note of it. scale: steps above root, 0..11.
export function scaleChord(pitch: number, root: number, scale: number[], size = 3): number[] {
  const steps = [...scale].sort((a, b) => a - b), rel = (((pitch - root) % 12) + 12) % 12;
  // Off the scale, from the nearest of its notes below.
  const at = Math.max(0, steps.findLastIndex(s => s <= rel));
  return Array.from({ length: size }, (_, k) => {
    const i = at + k * 2;
    return pitch + steps[i % steps.length] + 12 * Math.floor(i / steps.length) - steps[at];
  });
}

// Turns a chord over: its lowest notes go up an octave (below zero: its highest go down).
export function invert(pitches: number[], times: number): number[] {
  const p = [...pitches].sort((a, b) => a - b);
  for (let k = 0; k < Math.abs(times); k++) { if (times > 0) p.push(p.shift()! + 12); else p.unshift(p.pop()! - 12); }
  return p;
}

// A chord on each note, in place of it.
export function buildChords(notes: Note[], chord: (pitch: number) => number[]): Edit {
  const add: NewNote[] = [], seen = new Set<string>();
  for (const n of notes) for (const pitch of chord(n.pitch)) {
    const key = `${pitch}:${n.start.toFixed(4)}`;
    if (pitch < 0 || pitch > 127 || seen.has(key)) continue;
    seen.add(key);
    const { id: _, ...rest } = n;
    add.push({ ...rest, pitch });
  }
  return { remove: notes.map(n => n.id), add };
}

export const majorSteps = [0, 2, 4, 5, 7, 9, 11], minorSteps = [0, 2, 3, 5, 7, 8, 10];
// Chords by their place in the key, from 1.
export const progressions: { name: string; minor: boolean; degrees: number[] }[] = [
  { name: 'I  V  vi  IV', minor: false, degrees: [1, 5, 6, 4] },
  { name: 'I  vi  IV  V', minor: false, degrees: [1, 6, 4, 5] },
  { name: 'vi  IV  I  V', minor: false, degrees: [6, 4, 1, 5] },
  { name: 'ii  V  I  vi', minor: false, degrees: [2, 5, 1, 6] },
  { name: 'I  IV  vi  V', minor: false, degrees: [1, 4, 6, 5] },
  { name: 'I  iii  IV  V', minor: false, degrees: [1, 3, 4, 5] },
  { name: 'Canon', minor: false, degrees: [1, 5, 6, 3, 4, 1, 4, 5] },
  { name: 'i  VI  III  VII', minor: true, degrees: [1, 6, 3, 7] },
  { name: 'i  VII  VI  VII', minor: true, degrees: [1, 7, 6, 7] },
  { name: 'i  iv  VII  III', minor: true, degrees: [1, 4, 7, 3] },
  { name: 'i  iv  i  v', minor: true, degrees: [1, 4, 1, 5] },
  { name: 'i  VII  VI  v', minor: true, degrees: [1, 7, 6, 5] },
];

// A progression, one chord after another, each turned over to move as little
// as it can from the one before. centre: the pitch the chords stay around.
export function progressionNotes(o: { root: number; minor: boolean; degrees: number[]; size: number; each: number; start: number; end: number; centre: number; bass: boolean; velocity: number }): NewNote[] {
  const scale = o.minor ? minorSteps : majorSteps;
  const out: NewNote[] = [];
  let before: number[] | null = null;
  for (let k = 0; o.start + k * o.each < o.end - 1e-6; k++) {
    const degree = o.degrees[k % o.degrees.length] - 1;
    const base = o.root + scale[degree % scale.length];
    const chord = scaleChord(60 + base, 60 + o.root, scale, o.size);
    // Every way of turning it over, in the octaves near the centre.
    const ways = [-2, -1, 0, 1, 2].flatMap(oct => chord.map((_, i) => invert(chord.map(p => p + 12 * oct), i)));
    const middle = (c: number[]) => c.reduce((a, b) => a + b, 0) / c.length;
    const far = (c: number[]) => (before ? c.reduce((sum, p, i) => sum + Math.abs(p - before![i]), 0) / c.length : 0) + Math.abs(middle(c) - o.centre) * (before ? 0.4 : 1);
    const best: number[] = ways.reduce((a, b) => far(b) < far(a) - 1e-9 ? b : a);
    before = best;
    const start = o.start + k * o.each, length = Math.min(o.each, o.end - start);
    for (const pitch of best) out.push({ pitch, start, length, velocity: o.velocity });
    if (o.bass) { const low = 36 + (base % 12); out.push({ pitch: low, start, length, velocity: o.velocity }); }
  }
  return out;
}

// ---- grooves -------------------------------------------------------------------------

const pushed = (name: string, step: number, timing: number[], loud: number[] = timing.map(() => 1)): Groove => ({ name, step, timing, velocity: loud });
const accents = [1.1, 0.8, 0.95, 0.8];
export const builtInGrooves: Groove[] = [
  pushed('Shuffle 54%', 0.25, [0, 0.02, 0, 0.02]),
  pushed('Shuffle 58%', 0.25, [0, 0.04, 0, 0.04]),
  pushed('Shuffle 62%', 0.25, [0, 0.06, 0, 0.06]),
  pushed('Shuffle 66%, accents', 0.25, [0, 0.08, 0, 0.08], accents),
  pushed('Eighths 58%', 0.5, [0, 0.08]),
  pushed('Eighths 66%', 0.5, [0, 0.16]),
  // The backbeat late, as a relaxed drummer plays it.
  pushed('Laid back', 0.25, [0, 0.015, 0.01, 0.02, 0.035, 0.03, 0.015, 0.025, 0, 0.015, 0.01, 0.02, 0.035, 0.03, 0.015, 0.025]),
  pushed('Pushing', 0.25, [0, -0.012, -0.018, -0.012, -0.022, -0.018, -0.015, -0.012]),
  pushed('Accents only', 0.25, [0, 0, 0, 0], [1.15, 0.75, 0.95, 0.75]),
];

// The groove in some hits: how early or late, and how loud, each step of a
// pattern falls on average. Steps nothing falls on lie between their neighbours.
export function grooveFrom(name: string, hits: { beat: number; velocity: number }[], step = 0.25, length = 4): Groove | null {
  const n = Math.max(1, Math.round(length / step));
  const late = new Array<number>(n).fill(0), loud = new Array<number>(n).fill(0), count = new Array<number>(n).fill(0);
  for (const h of hits) {
    const k = Math.round(h.beat / step), i = ((k % n) + n) % n;
    late[i] += h.beat - k * step;
    loud[i] += h.velocity;
    count[i]++;
  }
  const total = count.reduce((a, b) => a + b, 0);
  if (total < 2) return null;
  const middle = loud.reduce((a, b) => a + b, 0) / total;
  // An empty step takes what the nearest ones on either side do, by how near they are.
  const fill = (values: number[]) => values.map((v, i) => {
    if (count[i]) return v / count[i];
    let a = 1, b = 1;
    while (!count[(i - a + n * 2) % n]) a++;
    while (!count[(i + b) % n]) b++;
    const p = (i - a + n * 2) % n, q = (i + b) % n;
    return (values[p] / count[p] * b + values[q] / count[q] * a) / (a + b);
  });
  const most = step * 0.45;
  return {
    name, step,
    timing: fill(late).map(x => +Math.max(-most, Math.min(most, x)).toFixed(4)),
    velocity: fill(loud).map(x => +Math.max(0.25, Math.min(2, x / Math.max(1, middle))).toFixed(3)),
  };
}
