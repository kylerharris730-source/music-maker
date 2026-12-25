// Where a time-stretched or pitch-shifted clip's audio comes from. Such a clip
// plays a version of its recording made for it (audio/warp.ts makes them),
// laid out so the engine reads it straight through at the song's tempo. Its
// name says everything it was made from, so a clip finds the version it needs
// and clips that need the same one share it.
import { beatAfter, secondsBetween, tempoWithin, type TempoPoint, type Timed } from '../song/tempo.ts';
import { clipParts } from '../song/takes.ts';
import { clipBeatToTime, clipTimeToBeat, isStretched, isWarped, type AudioClip, type SampleInfo, type Song } from '../song/model.ts';

const rate = 44100;

export interface WarpPlan {
  file: string;        // the recording
  frames: number;      // its length
  bpm?: number;
  warp?: { time: number; beat: number }[];
  pitch: number;
  stretch: 'beats' | 'tones';
  tempo?: number;      // the song's where the clip starts, for a stretched clip
  // Tempo changes while the clip plays, in beats from its start, which is this beat of the clip's own.
  tempoMap?: TempoPoint[];
  from?: number;
}

// at: where in the song the clip plays (its region).
export function warpPlan(song: Timed, c: AudioClip, info: Pick<SampleInfo, 'file' | 'frames'>, at: { start: number; length: number }): WarpPlan | null {
  if (!isWarped(c)) return null;
  const stretched = isStretched(c);
  const timing = stretched ? tempoWithin(song, at.start, at.length) : null;
  return {
    file: info.file, frames: info.frames,
    ...(stretched ? { bpm: c.bpm, warp: c.warp ?? [], tempo: timing!.tempo } : {}),
    ...(timing?.tempoMap ? { tempoMap: timing.tempoMap, from: clipTimeToBeat(c, c.offset) } : {}),
    pitch: c.pitch ?? 0,
    stretch: c.stretch ?? 'beats',
  };
}

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export const warpName = (p: WarpPlan) => `~warp/${hash(JSON.stringify(p))}/${p.file}`;
export const isWarpName = (file: string) => file.startsWith('~warp/');

const clipOf = (p: WarpPlan): AudioClip => ({ sample: 0, offset: 0, gainDb: 0, bpm: p.bpm, warp: p.warp });

// The made version's length, and which recording frame plays at each of its frames.
export function warpGeometry(p: WarpPlan) {
  if (p.bpm === undefined || p.tempo === undefined) {
    return { frames: p.frames, map: (f: number) => f, unmap: (f: number) => f, beat0: 0 };
  }
  const c = clipOf(p), tempo = p.tempo;
  if (p.tempoMap) {
    // The same, by way of the song's changing tempo.
    const timing: Timed = { tempo, tempoMap: p.tempoMap }, from = p.from!;
    const first = clipTimeToBeat(c, 0), last = clipTimeToBeat(c, p.frames / rate);
    return {
      frames: Math.max(1, Math.round(secondsBetween(timing, first - from, last - from) * rate)),
      map: (f: number) => clipBeatToTime(c, from + beatAfter(timing, first - from, f / rate)) * rate,
      unmap: (f: number) => secondsBetween(timing, first - from, clipTimeToBeat(c, f / rate) - from) * rate,
      beat0: first,
    };
  }
  const beat0 = clipTimeToBeat(c, 0), beat1 = clipTimeToBeat(c, p.frames / rate);
  return {
    frames: Math.max(1, Math.round((beat1 - beat0) * 60 / tempo * rate)),
    map: (f: number) => clipBeatToTime(c, beat0 + f / rate * tempo / 60) * rate,
    unmap: (f: number) => (clipTimeToBeat(c, f / rate) - beat0) * 60 / tempo * rate,
    beat0,
  };
}

// Seconds into the made version where the clip's region starts.
export function warpOffset(p: WarpPlan, c: AudioClip): number {
  if (p.bpm === undefined || p.tempo === undefined) return c.offset;
  if (p.tempoMap) return warpGeometry(p).unmap(c.offset * rate) / rate;
  return (clipTimeToBeat(clipOf(p), c.offset) - warpGeometry(p).beat0) * 60 / p.tempo;
}

// Every made version a song's clips play, by name.
export function songWarps(song: Song): Map<string, WarpPlan> {
  const out = new Map<string, WarpPlan>();
  for (const t of song.tracks) {
    if (t.kind !== 'audio') continue;
    for (const r of t.regions) {
      if (!r.audio || !isWarped(r.audio)) continue;
      for (const p of clipParts(song, r)) {
        const info = song.samples.find(s => s.id === p.audio.sample);
        const plan = info && warpPlan(song, p.audio, info, p);
        if (plan) out.set(warpName(plan), plan);
      }
    }
  }
  return out;
}
