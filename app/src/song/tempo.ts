// The song's clock: tempo changes and glides, and time-signature changes.
//
// A song starts at its own tempo and time signature. tempoMap and signatures
// hold what changes after that; both are absent in a song that never changes.
// Everything that turns beats into seconds or bars goes through here. The
// audio thread uses the same functions on the same flat arrays.

// A tempo change. With glide, the tempo moves there evenly over the beats
// since the change before (an accelerando or ritardando); without, it jumps.
export interface TempoPoint { beat: number; bpm: number; glide?: boolean }
// A new time signature, starting a new bar at its beat.
export interface SignaturePoint { beat: number; timeSignature: [number, number] }

export interface Timed { tempo: number; tempoMap?: TempoPoint[] }
export interface Metered { timeSignature: [number, number]; signatures?: SignaturePoint[] }

// ---- tempo ---------------------------------------------------------------------

// The song in stretches: [start beat, start second, tempo at its start, tempo
// at its end, length in beats] × n. The last goes on forever.
export type TempoStretches = Float64Array;
const stride = 5;
const made = new WeakMap<TempoPoint[], { tempo: number; stretches: TempoStretches }>();

export function tempoStretches(song: Timed): TempoStretches {
  const map = song.tempoMap;
  if (!map?.length) return Float64Array.of(0, 0, song.tempo, song.tempo, Infinity);
  const had = made.get(map);
  if (had?.tempo === song.tempo) return had.stretches;
  const out: number[] = [];
  let beat = 0, seconds = 0, bpm = song.tempo;
  for (const p of map) {
    const length = p.beat - beat;
    if (length > 0) {
      const end = p.glide ? p.bpm : bpm;
      out.push(beat, seconds, bpm, end, length);
      seconds += secondsOver(bpm, end, length, length);
    }
    beat = p.beat;
    bpm = p.bpm;
  }
  out.push(beat, seconds, bpm, bpm, Infinity);
  const stretches = Float64Array.from(out);
  made.set(map, { tempo: song.tempo, stretches });
  return stretches;
}

// Seconds that `beats` beats take from the start of a stretch whose tempo
// goes evenly from t0 to t1 over `length` beats, and the other way round.
function secondsOver(t0: number, t1: number, length: number, beats: number): number {
  const slope = (t1 - t0) / length;
  if (Math.abs(slope) < 1e-9 || beats <= 0) return beats * 60 / t0;
  return 60 / slope * Math.log(1 + slope * beats / t0);
}
function beatsOver(t0: number, t1: number, length: number, seconds: number): number {
  const slope = (t1 - t0) / length;
  if (Math.abs(slope) < 1e-9 || seconds <= 0) return seconds * t0 / 60;
  return t0 / slope * (Math.exp(slope * seconds / 60) - 1);
}

// The stretch a beat (column 0) or a second (column 1) falls in.
function find(s: TempoStretches, column: 0 | 1, x: number): number {
  let i = s.length - stride;
  while (i > 0 && s[i + column] > x) i -= stride;
  return i;
}

export function stretchSeconds(s: TempoStretches, beat: number): number {
  const i = find(s, 0, beat);
  return s[i + 1] + secondsOver(s[i + 2], s[i + 3], s[i + 4], beat - s[i]);
}
export function stretchBeat(s: TempoStretches, seconds: number): number {
  const i = find(s, 1, seconds);
  return s[i] + beatsOver(s[i + 2], s[i + 3], s[i + 4], seconds - s[i + 1]);
}
export function stretchTempo(s: TempoStretches, beat: number): number {
  const i = find(s, 0, beat);
  const f = s[i + 4] === Infinity ? 0 : Math.max(0, (beat - s[i]) / s[i + 4]);
  return s[i + 2] + (s[i + 3] - s[i + 2]) * f;
}
// The beat `seconds` after a beat. Songs with one tempo take the short way.
export function stretchAdvance(s: TempoStretches, beat: number, seconds: number): number {
  return s.length === stride ? beat + seconds * s[2] / 60 : stretchBeat(s, stretchSeconds(s, beat) + seconds);
}
export function stretchBetween(s: TempoStretches, from: number, to: number): number {
  return s.length === stride ? (to - from) * 60 / s[2] : stretchSeconds(s, to) - stretchSeconds(s, from);
}

export const changesTempo = (song: Timed) => !!song.tempoMap?.length;
export const tempoAt = (song: Timed, beat: number) => stretchTempo(tempoStretches(song), beat);
// Seconds from the song's start to a beat, and back.
export const secondsAt = (song: Timed, beat: number) => stretchBetween(tempoStretches(song), 0, beat);
export const beatAtSeconds = (song: Timed, seconds: number) => stretchAdvance(tempoStretches(song), 0, seconds);
// Seconds from one beat to another, and the beat some seconds after one.
export const secondsBetween = (song: Timed, from: number, to: number) => stretchBetween(tempoStretches(song), from, to);
export const beatAfter = (song: Timed, beat: number, seconds: number) => stretchAdvance(tempoStretches(song), beat, seconds);
// How many beats something of some seconds takes up from a beat on.
export const beatsFor = (song: Timed, seconds: number, at: number) => beatAfter(song, at, seconds) - at;

// The tempo over some beats of a song, on its own: beat 0 is `from`. Where it
// does not change there, one tempo and no map, whatever the rest of the song does.
export function tempoWithin(song: Timed, from: number, length: number): Timed {
  const tempo = tempoAt(song, from), to = from + length;
  const map = song.tempoMap?.filter(p => p.beat > from + 1e-9 && p.beat < to - 1e-9).map(p => ({ ...p, beat: p.beat - from })) ?? [];
  const going = song.tempoMap?.find(p => p.beat >= to - 1e-9);
  if (going?.glide) map.push({ beat: length, bpm: tempoAt(song, to - 1e-9), glide: true });
  return map.some(p => Math.abs(p.bpm - tempo) > 1e-9) ? { tempo, tempoMap: map } : { tempo };
}

// ---- bars ----------------------------------------------------------------------

// The song in stretches of one time signature: [start beat, beats per bar,
// beats per count, the number of its first bar] × n.
export type BarStretches = Float64Array;
const barStride = 4;

const barBeats = ([count, unit]: [number, number]) => count * 4 / unit;

const barsMade = new WeakMap<SignaturePoint[], { first: string; stretches: BarStretches }>();
export function barStretches(song: Metered): BarStretches {
  const base = song.timeSignature, list = song.signatures;
  if (!list?.length) return Float64Array.of(0, barBeats(base), 4 / base[1], 0);
  const had = barsMade.get(list), key = base.join('/');
  if (had?.first === key) return had.stretches;
  const out = [0, barBeats(base), 4 / base[1], 0];
  for (const p of list) {
    const i = out.length - barStride;
    // A bar the change cuts short still counts as one.
    out.push(p.beat, barBeats(p.timeSignature), 4 / p.timeSignature[1], out[i + 3] + Math.ceil((p.beat - out[i]) / out[i + 1] - 1e-9));
  }
  const stretches = Float64Array.from(out);
  barsMade.set(list, { first: key, stretches });
  return stretches;
}

export interface Bar {
  index: number;       // from 0; negative before the song starts
  start: number;       // beats
  length: number;      // beats: shorter than a full bar when a change cuts it off
  count: number;       // beats from one count to the next (a quarter note in 4/4: 1)
}

export function barInStretches(s: BarStretches, beat: number): Bar {
  let i = s.length - barStride;
  while (i > 0 && s[i] > beat + 1e-9) i -= barStride;
  const k = Math.floor((beat - s[i]) / s[i + 1] + 1e-9);
  const start = s[i] + k * s[i + 1];
  const next = i + barStride < s.length ? s[i + barStride] : Infinity;
  return { index: s[i + 3] + k, start, length: Math.min(s[i + 1], next - start), count: s[i + 2] };
}

export const barAt = (song: Metered, beat: number): Bar => barInStretches(barStretches(song), beat);

// Where a bar starts, by its number from 0. Parts of a bar are allowed: 2.5 is halfway through the third.
export function barStart(song: Metered, index: number): number {
  const s = barStretches(song);
  let i = s.length - barStride;
  while (i > 0 && s[i + 3] > index + 1e-9) i -= barStride;
  const whole = Math.floor(index + 1e-9);
  const start = s[i] + (whole - s[i + 3]) * s[i + 1];
  const part = index - whole;
  return part > 1e-9 ? start + part * barAt(song, start).length : start;
}

// A beat as a bar number from 0, with the part of the bar after it: the other way round.
export function barNumber(song: Metered, beat: number): number {
  const b = barAt(song, beat);
  return b.index + Math.max(0, beat - b.start) / b.length;
}

// Every bar that shows in [from, to), in order.
export function* barsBetween(song: Metered, from: number, to: number): Generator<Bar> {
  const s = barStretches(song);
  for (let b = barInStretches(s, Math.max(0, from)); b.start < to; b = barInStretches(s, b.start + b.length)) yield b;
}

// The bar line at or after a beat, at or before it, and nearest it.
export function barCeil(song: Metered, beat: number): number {
  const b = barAt(song, beat);
  return beat - b.start < 1e-6 ? b.start : b.start + b.length;
}
export const barFloor = (song: Metered, beat: number) => barAt(song, beat).start;
export function barRound(song: Metered, beat: number): number {
  const b = barAt(song, beat);
  return beat - b.start < b.length / 2 ? b.start : b.start + b.length;
}

export const signatureAt = (song: Metered, beat: number): [number, number] =>
  [...(song.signatures ?? [])].reverse().find(p => p.beat <= beat + 1e-9)?.timeSignature ?? song.timeSignature;
