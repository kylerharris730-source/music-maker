// Where a time-stretched or pitch-shifted clip's audio comes from. Such a clip
// plays a version of its recording made for it (audio/warp.ts makes them),
// laid out so the engine reads it straight through at the song's tempo. Its
// name says everything it was made from, so a clip finds the version it needs
// and clips that need the same one share it.
import { clipBeatToTime, clipTimeToBeat, isStretched, isWarped, type AudioClip, type SampleInfo, type Song } from '../song/model.ts';

const rate = 44100;

export interface WarpPlan {
  file: string;        // the recording
  frames: number;      // its length
  bpm?: number;
  warp?: { time: number; beat: number }[];
  pitch: number;
  stretch: 'beats' | 'tones';
  tempo?: number;      // the song's, for a stretched clip
}

export function warpPlan(song: Pick<Song, 'tempo'>, c: AudioClip, info: Pick<SampleInfo, 'file' | 'frames'>): WarpPlan | null {
  if (!isWarped(c)) return null;
  const stretched = isStretched(c);
  return {
    file: info.file, frames: info.frames,
    ...(stretched ? { bpm: c.bpm, warp: c.warp ?? [], tempo: song.tempo } : {}),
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
  return (clipTimeToBeat(clipOf(p), c.offset) - warpGeometry(p).beat0) * 60 / p.tempo;
}

// Every made version a song's clips play, by name.
export function songWarps(song: Song): Map<string, WarpPlan> {
  const out = new Map<string, WarpPlan>();
  for (const t of song.tracks) {
    if (t.kind !== 'audio') continue;
    for (const r of t.regions) {
      if (!r.audio || !isWarped(r.audio)) continue;
      const info = song.samples.find(s => s.id === r.audio!.sample);
      const plan = info && warpPlan(song, r.audio, info);
      if (plan) out.set(warpName(plan), plan);
    }
  }
  return out;
}
