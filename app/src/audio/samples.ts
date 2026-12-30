// Recorded sounds in memory: each song sample's audio once read from its WAV
// file, keyed by file name (file names carry a random tag, so two songs never
// share one by accident). Also what a sampler track asks of the engine.
import { decodeWav, encodeWav } from './wav.ts';
import { clipParts } from '../song/takes.ts';
import { effectSamples, padCount, padNote, samplerSamples, type SamplerSettings, type SampleInfo, type Song } from '../song/model.ts';

export const sampleRate = 44100;

export interface SampleAudio {
  channels: Float32Array[];   // one or two, at 44.1 kHz
  frames: number;
}

class SampleStore {
  private audio = new Map<string, SampleAudio>();
  private peakCache = new Map<string, Map<number, Float32Array>>();
  readonly missing = new Set<string>();      // files that could not be read
  onLoad: () => void = () => {};

  get(file: string): SampleAudio | undefined { return this.audio.get(file); }
  has(file: string) { return this.audio.has(file); }
  set(file: string, a: SampleAudio) {
    this.audio.set(file, a);
    this.missing.delete(file);
    this.peakCache.delete(file);
    this.onLoad();
  }
  delete(file: string) {
    this.audio.delete(file);
    this.peakCache.delete(file);
  }
  names() { return [...this.audio.keys()]; }
  of(song: { samples: SampleInfo[] }, id: number): SampleAudio | undefined {
    const info = song.samples.find(s => s.id === id);
    return info ? this.audio.get(info.file) : undefined;
  }

  // Min and max of every `bucket` frames, both channels together: [min, max] × n.
  // Kept for bucket sizes that are powers of two.
  peaks(file: string, bucket: number): Float32Array | null {
    const a = this.audio.get(file);
    if (!a) return null;
    const size = 2 ** Math.max(4, Math.min(16, Math.round(Math.log2(Math.max(1, bucket)))));
    let byFile = this.peakCache.get(file);
    if (!byFile) { byFile = new Map(); this.peakCache.set(file, byFile); }
    let p = byFile.get(size);
    if (!p) {
      const n = Math.ceil(a.frames / size);
      p = new Float32Array(n * 2);
      for (let b = 0; b < n; b++) {
        let lo = 0, hi = 0;
        const end = Math.min(a.frames, (b + 1) * size);
        for (const ch of a.channels) for (let i = b * size; i < end; i++) { const x = ch[i]; if (x < lo) lo = x; if (x > hi) hi = x; }
        p[b * 2] = lo;
        p[b * 2 + 1] = hi;
      }
      byFile.set(size, p);
    }
    return p;
  }
  bucketSize(bucket: number) { return 2 ** Math.max(4, Math.min(16, Math.round(Math.log2(Math.max(1, bucket))))); }
}

export const samples = new SampleStore();

// The song's samples that tracks play: sampler sounds and audio clips.
export function usedSamples(song: Song): SampleInfo[] {
  const ids = effectSamples(song);
  for (const t of song.tracks) {
    if (t.kind === 'sampler' && t.sampler) for (const id of samplerSamples(t.sampler)) ids.add(id);
    if (t.kind === 'audio') for (const r of t.regions) if (r.audio) for (const p of clipParts(song, r)) ids.add(p.audio.sample);
  }
  return song.samples.filter(s => ids.has(s.id));
}

// Played samples whose audio is not in memory: a render now would leave them silent.
export const unloadedSamples = (song: Song): SampleInfo[] => usedSamples(song).filter(s => !samples.has(s.file));

export function unloadedMessage(list: SampleInfo[]): string {
  const names = list.slice(0, 4).map(s => `“${s.name}”`).join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : '');
  const gone = list.filter(s => samples.missing.has(s.file)).length;
  return `${list.length} sample${list.length > 1 ? 's' : ''} the song plays ${list.length > 1 ? 'are' : 'is'} not loaded (${names}). `
    + (gone ? `${gone === list.length ? 'Their files are' : 'Some files are'} missing from the song folder: put them back and reopen the song.` : 'Wait a moment for them to load, then try again.');
}

// A file name for a new sample: its name made safe, plus a random tag.
export function sampleFileName(name: string): string {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[^a-zA-Z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'sample';
  const tag = Math.random().toString(36).slice(2, 8);
  return `${base}-${tag}.wav`;
}

// bits: 32 is floating point, which keeps peaks over full scale.
export function wavBytes(a: SampleAudio, bits: 16 | 24 | 32 = 16): Uint8Array { return encodeWav(a.channels, sampleRate, bits); }

// Reads a stored sample. Files we write are already 44.1 kHz; anything else is
// resampled (linear: only for hand-placed files).
export function readSampleWav(bytes: Uint8Array): SampleAudio {
  const w = decodeWav(bytes);
  let channels = w.channels.slice(0, 2);
  if (w.rate !== sampleRate) channels = channels.map(c => resample(c, w.rate, sampleRate));
  return { channels, frames: channels[0]?.length ?? 0 };
}

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  const n = Math.floor(x.length * to / from);
  const out = new Float32Array(n);
  const step = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * step, k = Math.floor(p), t = p - k;
    out[i] = (x[k] ?? 0) * (1 - t) + (x[k + 1] ?? x[k] ?? 0) * t;
  }
  return out;
}

// Two identical channels become one.
export function tidyChannels(channels: Float32Array[]): Float32Array[] {
  if (channels.length < 2) return channels.slice(0, 1);
  const [l, r] = channels;
  for (let i = 0; i < l.length; i += 7) if (Math.abs(l[i] - r[i]) > 1e-6) return [l, r];
  return [l];
}

// --- The engine's view of a sampler track ------------------------------------

export const flags = { oneShot: 1, loop: 2, reverse: 4 };

// [sample slot, start, end, keyLo, keyHi, root, tune, gainDb, flags, loopStart, loopEnd] per zone.
export type ZoneArgs = [number, number, number, number, number, number, number, number, number, number, number];

// [velLo, velHi, choke group, attack, decay, sustain, release (negative: the sampler's), filter (0 none, 1 low, 2 high), cutoff, resonance].
export type ZoneExtra = [number, number, number, number, number, number, number, number, number, number];
const plainExtra: ZoneExtra = [0, 127, 0, -1, -1, -1, -1, 0, 20000, 0];

export interface SamplerSetup {
  zones: ZoneArgs[];
  extras: ZoneExtra[];
  envelope: [number, number, number, number];
  choke: boolean;
}

// slotOf: where each of the sampler's samples is in the engine (-1: not there).
export function samplerSetup(s: SamplerSettings, slotOf: (sample: number) => number): SamplerSetup {
  const zones: ZoneArgs[] = [], extras: ZoneExtra[] = [];
  const main = s.sample === null ? -1 : slotOf(s.sample);
  if (s.mode === 'chop') {
    s.slices.slice(0, padCount).forEach((x, i) => {
      const slot = x.sample !== undefined ? slotOf(x.sample) : main;
      if (slot < 0 || x.end - x.start < 2) return;
      const note = padNote + i;
      zones.push([slot, x.start, x.end, note, note, note, x.pitch ?? 0, s.gainDb + (x.gainDb ?? 0),
        (s.oneShot ? flags.oneShot : 0) | (x.reverse ? flags.reverse : 0), x.start, x.end]);
      extras.push([0, 127, x.choke ?? 0, x.attack ?? -1, x.decay ?? -1, x.sustain ?? -1, x.release ?? -1,
        x.filter === 'lowpass' ? 1 : x.filter === 'highpass' ? 2 : 0, x.cutoff ?? 20000, x.resonance ?? 0]);
    });
  } else {
    // Extra zones first: the engine plays the first zone that takes the note.
    for (const z of s.zones ?? []) {
      const slot = slotOf(z.sample);
      if (slot < 0 || z.end - z.start < 2) continue;
      zones.push([slot, z.start, z.end, z.keyLo, z.keyHi, z.root, s.tune + (z.tune ?? 0), s.gainDb + (z.gainDb ?? 0),
        (s.reverse ? flags.reverse : 0) | (z.loopEnd ? flags.loop : 0), z.loopStart ?? z.start, z.loopEnd ?? z.end]);
      extras.push([z.velLo, z.velHi, 0, -1, -1, -1, -1, 0, 20000, 0]);
    }
    if (main >= 0 && s.end - s.start >= 2) {
      zones.push([main, s.start, s.end, 0, 127, s.root, s.tune, s.gainDb,
        (s.loop ? flags.loop : 0) | (s.reverse ? flags.reverse : 0), s.loopStart, s.loopEnd]);
      extras.push([...plainExtra]);
    }
  }
  return { zones, extras, envelope: [s.attack, s.decay, s.sustain, s.release], choke: s.choke };
}

// 16 equal slices of [start, end).
export function evenSlices(start: number, end: number, count = padCount) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const a = Math.round(start + (end - start) * i / count), b = Math.round(start + (end - start) * (i + 1) / count);
    out.push({ start: a, end: b });
  }
  return out;
}

// Slices that start at the given onsets (frames) and run to the next one.
export function slicesAt(onsets: number[], end: number) {
  const sorted = [...new Set(onsets.map(Math.round))].filter(x => x < end).sort((a, b) => a - b).slice(0, padCount);
  return sorted.map((s, i) => ({ start: s, end: sorted[i + 1] ?? end }));
}
