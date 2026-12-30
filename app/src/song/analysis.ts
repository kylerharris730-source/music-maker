// What a song's notes say, for Claude, who cannot hear it: the key, the chord
// in each bar, notes outside the key, and notes that rub against each other.
import { compileSong, noteStride } from '../audio/compile.ts';
import type { Song } from './model.ts';
import { barAt, barNumber, barStart } from './tempo.ts';

export const noteNames = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const flatNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

// MIDI 60 is C4.
export function pitchName(p: number): string { return `${noteNames[p % 12]}${Math.floor(p / 12) - 1}`; }

// "C4", "F#3", "Bb2", "c#5" or a number.
export function parsePitch(x: string | number): number {
  if (typeof x === 'number') { if (!Number.isInteger(x) || x < 0 || x > 127) throw new Error(`Pitch ${x} is not 0..127`); return x; }
  const m = /^\s*([A-Ga-g])([#b♯♭]*)(-?\d+)\s*$/.exec(x);
  if (!m) { const n = Number(x); if (Number.isInteger(n)) return parsePitch(n); throw new Error(`“${x}” is not a note: use names like C4, F#3, Bb2 (C4 = 60)`); }
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase() as 'C'];
  const shift = [...m[2]].reduce((s, c) => s + (c === '#' || c === '♯' ? 1 : -1), 0);
  return parsePitch(base + shift + (Number(m[3]) + 1) * 12);
}

// The notes as heard (quantize, swing and region loops applied), drums left out.
export interface Heard { start: number; end: number; pitch: number; velocity: number; track: number; trackName: string }
export function heardNotes(song: Song, opts: { drums?: boolean } = {}): Heard[] {
  const compiled = compileSong(song, id => song.tracks.findIndex(t => t.id === id));
  const out: Heard[] = [];
  const n = compiled.notes;
  for (let i = 0; i < n.length; i += noteStride) {
    const t = song.tracks[n[i + 2]];
    // Drum notes and chop-sampler pads pick sounds, not pitches: a pad's note
    // says nothing about what its slice sounds like.
    const unpitched = t?.kind === 'drums' || (t?.kind === 'sampler' && t.sampler?.mode === 'chop');
    if (!t || (unpitched && !opts.drums)) continue;
    out.push({ start: n[i], end: n[i + 1], pitch: n[i + 3], velocity: n[i + 4], track: t.id, trackName: t.name });
  }
  return out;
}

// Krumhansl-Kessler key profiles.
const major = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const minor = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a: number[], b: number[]): number {
  const ma = a.reduce((s, x) => s + x, 0) / 12, mb = b.reduce((s, x) => s + x, 0) / 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export interface Key { tonic: number; mode: 'major' | 'minor'; name: string; confidence: number; scale: number[] }
export function scaleOf(tonic: number, mode: 'major' | 'minor'): number[] {
  const steps = mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
  return steps.map(s => (tonic + s) % 12);
}

// Keys written with sharps: G D A E B F# major, and E B F# C# G# minor.
export function usesSharps(tonic: number, mode: 'major' | 'minor'): boolean {
  return mode === 'major' ? [7, 2, 9, 4, 11, 6].includes(tonic) : [4, 11, 6, 1, 8].includes(tonic);
}

function keyOf(tonic: number, mode: 'major' | 'minor', r: number): Key {
  const names = usesSharps(tonic, mode) ? noteNames : flatNames;
  return { tonic, mode, name: `${names[tonic]} ${mode}`, confidence: Math.round(r * 100) / 100, scale: scaleOf(tonic, mode) };
}

export function detectKey(notes: Heard[]): Key | null {
  const weight = new Array(12).fill(0);
  for (const n of notes) weight[n.pitch % 12] += Math.min(4, n.end - n.start);
  if (!weight.some(w => w > 0)) return null;
  const score = (tonic: number, mode: 'major' | 'minor') => {
    const profile = mode === 'major' ? major : minor;
    return correlate(weight, profile.map((_, i) => profile[(i - tonic + 12) % 12]));
  };
  let best = { tonic: 0, mode: 'major' as 'major' | 'minor', r: -Infinity };
  for (let tonic = 0; tonic < 12; tonic++) for (const mode of ['major', 'minor'] as const) {
    const r = score(tonic, mode);
    if (r > best.r) best = { tonic, mode, r };
  }
  // A major key and its relative minor share their notes. When they score
  // alike, the one whose tonic is in the bass where the music starts and ends wins.
  const other = best.mode === 'major' ? { tonic: (best.tonic + 9) % 12, mode: 'minor' as const } : { tonic: (best.tonic + 3) % 12, mode: 'major' as const };
  const r2 = score(other.tonic, other.mode);
  if (best.r - r2 < 0.08) {
    const sorted = [...notes].sort((a, b) => a.start - b.start);
    const first = sorted.filter(n => n.start < sorted[0].start + 1e-6);
    const lastStart = Math.max(...notes.map(n => n.start));
    const last = notes.filter(n => n.end > lastStart - 1e-6);
    const bass = (list: Heard[]) => list.reduce((lo, n) => (n.pitch < lo.pitch ? n : lo)).pitch % 12;
    const votes = (t: number) => Number(bass(first) === t) + Number(bass(last) === t);
    if (votes(other.tonic) > votes(best.tonic)) best = { ...other, r: r2 };
  }
  return keyOf(best.tonic, best.mode, best.r);
}

const chordShapes: [string, number[]][] = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]],
  ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['m7b5', [0, 3, 6, 10]], ['5', [0, 7]],
];

// The chord that best explains a set of weighted pitch classes, or '' for none
// (nothing sounding, or one note alone, which could belong to many).
export function nameChord(weight: number[], bass: number | null, flats = true): string {
  const total = weight.reduce((s, w) => s + w, 0);
  if (total <= 0 || weight.filter(w => w > 0).length < 2) return '';
  let best = { score: -Infinity, name: '' };
  for (let root = 0; root < 12; root++) for (const [suffix, shape] of chordShapes) {
    const tones = new Set(shape.map(s => (root + s) % 12));
    let inside = 0;
    for (let pc = 0; pc < 12; pc++) if (tones.has(pc)) inside += weight[pc];
    // Explain most of what sounds with few notes; a root in the bass helps.
    const covered = shape.filter(s => weight[(root + s) % 12] > 0).length / shape.length;
    const score = inside / total * 2 + covered - shape.length * 0.08 + (bass === root ? 0.25 : 0) + (weight[root] > 0 ? 0.1 : 0);
    if (score > best.score) best = { score, name: `${(flats ? flatNames : noteNames)[root]}${suffix}` };
  }
  if (bass !== null) {
    const root = best.name.match(/^[A-G][b#]?/)![0];
    const bassName = (flats ? flatNames : noteNames)[bass];
    if (bassName !== root && weight[bass] > 0) best.name += `/${bassName}`;
  }
  return best.name;
}

// One chord name per bar ('' where nothing pitched plays), from every track
// but the drums. A bar with two clear halves shows both: "Dm Bb".
export function chordsByBar(song: Song, notes = heardNotes(song)): string[] {
  const end = Math.max(0, ...notes.map(n => n.end));
  const bars = Math.ceil(barNumber(song, end) - 1e-9);
  const key = detectKey(notes);
  const flats = !key || !usesSharps(key.tonic, key.mode);
  const name = (from: number, to: number) => {
    const w = new Array(12).fill(0);
    let low = Infinity, bass: number | null = null;
    for (const n of notes) {
      const overlap = Math.min(n.end, to) - Math.max(n.start, from);
      if (overlap <= 1e-6) continue;
      w[n.pitch % 12] += overlap;
      if (n.pitch < low) { low = n.pitch; bass = n.pitch % 12; }
    }
    return nameChord(w, bass, flats);
  };
  const out: string[] = [];
  for (let b = 0; b < bars; b++) {
    const from = barStart(song, b), bar = barAt(song, from).length, to = from + bar;
    const whole = name(from, to), first = name(from, from + bar / 2), second = name(from + bar / 2, to);
    const root = (c: string) => c.match(/^[A-G][b#]?/)?.[0];
    out.push(first && second && root(first) !== root(second) ? `${first} ${second}` : whole);
  }
  return out;
}

// Pairs of notes that rub: a minor second, major seventh, minor ninth or
// tritone, sounding together for at least an eighth note. Between tracks, or
// within one. Passing tones are short, so they are left out.
export interface Clash { beat: number; bar: string; interval: string; notes: string; tracks: string[]; beats: number }
export function findClashes(song: Song, notes = heardNotes(song), limit = 30): { count: number; clashes: Clash[] } {
  const place = (beat: number) => { const b = barAt(song, beat); return `${b.index + 1}.${Math.floor(beat - b.start) + 1}`; };
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  const names: Record<number, string> = { 1: 'minor 2nd', 11: 'major 7th', 13: 'minor 9th', 6: 'tritone' };
  const found = new Map<string, Clash>();
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j].start < a.end; j++) {
      const b = sorted[j];
      const overlap = Math.min(a.end, b.end) - b.start;
      if (overlap < 0.5 - 1e-9) continue;
      const gap = Math.abs(a.pitch - b.pitch);
      const interval = names[gap];
      if (!interval) continue;
      const lo = a.pitch < b.pitch ? a : b, hi = lo === a ? b : a;
      if (gap === 6) {
        // A tritone is harmony in a dominant seventh: its root sounds a major third under the lower note
        // (or a major third under the upper one, inverted). Report only a long, bare one.
        if (overlap < 1) continue;
        const sounding = sorted.filter(n => n.start < b.start + 1e-9 && n.end > b.start + 1e-9).map(n => n.pitch % 12);
        if (sounding.includes((lo.pitch + 8) % 12) || sounding.includes((hi.pitch + 8) % 12)) continue;
      }
      // The same two pitches at the same time, doubled on other tracks, count once.
      const at = Math.round(b.start * 1000) / 1000;
      const key = `${at}:${lo.pitch}:${hi.pitch}`;
      const had = found.get(key);
      const tracks = [lo.trackName, hi.trackName];
      if (had) { for (const t of tracks) if (!had.tracks.includes(t)) had.tracks.push(t); had.beats = Math.max(had.beats, Math.round(overlap * 100) / 100); continue; }
      found.set(key, {
        beat: at, bar: place(b.start), interval,
        notes: `${pitchName(lo.pitch)}-${pitchName(hi.pitch)}`, tracks: [...new Set(tracks)], beats: Math.round(overlap * 100) / 100,
      });
    }
  }
  const all = [...found.values()].sort((x, y) => y.beats - x.beats || x.beat - y.beat);
  return { count: all.length, clashes: all.slice(0, limit).sort((x, y) => x.beat - y.beat) };
}

// Notes outside the key, by track, with where they fall.
export function outOfKey(song: Song, key: Key, notes = heardNotes(song)): { track: string; count: number; examples: string[] }[] {
  const by = new Map<string, { count: number; examples: string[] }>();
  const scale = new Set(key.scale);
  if (key.mode === 'minor') { scale.add((key.tonic + 11) % 12); scale.add((key.tonic + 9) % 12); }   // harmonic and melodic minor
  for (const n of notes) {
    if (scale.has(n.pitch % 12)) continue;
    const e = by.get(n.trackName) ?? { count: 0, examples: [] };
    e.count++;
    if (e.examples.length < 6) e.examples.push(`${pitchName(n.pitch)} at bar ${barAt(song, n.start).index + 1}`);
    by.set(n.trackName, e);
  }
  return [...by].map(([track, e]) => ({ track, ...e }));
}
