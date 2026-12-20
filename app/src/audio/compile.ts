// Turns a song into the flat, sorted event lists the audio thread plays.
import { beatsPerBar, quantized, type ControlKind, type Song } from '../song/model.ts';
import { trackParamIndex } from './params.ts';
import { warpName, warpOffset, warpPlan } from './warpmap.ts';

export const controlCode: Record<ControlKind, number> = { sustain: 0, bend: 1, mod: 2 };

export interface PlayerSong {
  tempo: number;
  beatsPerBar: number;
  clickEvery: number;            // beats between metronome clicks
  metronome: boolean;
  loop: { on: boolean; start: number; end: number };
  // notes: [start, end, slot, pitch, velocity] × n, sorted by start
  notes: Float64Array;
  // controls: [beat, slot, kind, value] × n, sorted by beat
  controls: Float64Array;
  // Audio regions: [start, end, slot, engine sample, offset seconds, gain dB, key] × n, sorted by start
  clips: Float64Array;
  slots: number[];               // engine slots the song uses
  // Each automation lane that is on: its engine parameter and [beat, value] × n, sorted.
  automation: { slot: number; id: number; points: Float64Array }[];
}

// clips: [start, end, slot, sample, offset s, gain dB, key, fade in, fade out, fade end] × n.
// Fades are in beats; the fade out ends at `fade end`, the region's own end,
// which stays put when a render cuts `end` short.
export const clipStride = 10;

// Clips that overlap on one track crossfade across the overlap: the earlier
// one fades out and the later one fades in over it, unless their own fades are
// longer. Clips must be sorted by start.
function crossfade(clips: number[][]) {
  const last = new Map<number, number[]>();
  for (const c of clips) {
    const prev = last.get(c[2]);
    if (prev && c[0] < prev[1]) {
      const overlap = Math.min(prev[1], c[1]) - c[0];
      prev[8] = Math.max(prev[8], Math.min(overlap, prev[1] - prev[0]));
      c[7] = Math.max(c[7], Math.min(overlap, c[1] - c[0]));
    }
    if (!prev || c[1] >= prev[1]) last.set(c[2], c);
  }
}

// sampleSlotOf: where the engine holds a song sample, or -1 while it is not loaded.
// fileSlotOf: where a stretched or pitch-shifted clip's made version is (-1:
// not made yet, and the clip is silent until it is).
export function compileSong(song: Song, slotOf: (trackId: number) => number, sampleSlotOf: (sampleId: number) => number = () => -1,
  fileSlotOf: (file: string) => number = () => -1): PlayerSong {
  const notes: number[][] = [];
  const controls: number[][] = [];
  const clips: number[][] = [];
  const slots: number[] = [];
  const automation: PlayerSong['automation'] = [];
  for (const track of song.tracks) {
    const slot = slotOf(track.id);
    if (slot < 0) continue;
    slots.push(slot);
    for (const lane of track.automation) {
      const id = trackParamIndex.get(lane.param);
      if (!lane.on || !lane.points.length || id === undefined) continue;
      automation.push({ slot, id, points: Float64Array.from(lane.points.flatMap(p => [p.beat, p.value])) });
    }
    for (const r of track.regions) {
      const end = r.start + r.length;
      if (r.audio) {
        const info = song.samples.find(s => s.id === r.audio!.sample);
        const plan = info ? warpPlan(song, r.audio, info) : null;
        const sample = plan ? fileSlotOf(warpName(plan)) : sampleSlotOf(r.audio.sample);
        const offset = plan ? warpOffset(plan, r.audio) : r.audio.offset;
        if (track.kind === 'audio' && sample >= 0) clips.push([r.start, end, slot, sample, offset, r.audio.gainDb, 0, r.audio.fadeIn ?? 0, r.audio.fadeOut ?? 0, end]);
        continue;
      }
      const kinds = new Set(r.controls.map(c => c.kind));
      for (let at = 0; at < r.length; at += r.loopLength) {
        const passStart = r.start + at;
        const passEnd = Math.min(passStart + r.loopLength, end);
        for (const n of r.notes) {
          if (n.start < 0 || n.start >= r.loopLength) continue;
          const start = passStart + Math.max(0, quantized(n.start, r.quantize));
          if (start >= passEnd) continue;
          notes.push([start, Math.min(start + n.length, passEnd), slot, n.pitch, n.velocity]);
        }
        for (const c of r.controls) {
          if (c.beat < 0 || c.beat >= r.loopLength) continue;
          const beat = passStart + c.beat;
          if (beat < passEnd) controls.push([beat, slot, controlCode[c.kind], c.value]);
        }
        // A pedal or bend left on at the end of a pass would carry on forever.
        for (const kind of kinds) controls.push([passEnd, slot, controlCode[kind], 0]);
      }
    }
  }
  notes.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[3] - b[3]);
  controls.sort((a, b) => a[0] - b[0]);
  clips.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  crossfade(clips);
  clips.forEach((c, i) => { c[6] = i + 1; });
  return {
    tempo: song.tempo,
    beatsPerBar: beatsPerBar(song),
    clickEvery: 4 / song.timeSignature[1],
    metronome: song.metronome,
    loop: { ...song.loop },
    notes: Float64Array.from(notes.flat()),
    controls: Float64Array.from(controls.flat()),
    clips: Float64Array.from(clips.flat()),
    slots,
    automation,
  };
}

// A lane's value at a beat: straight lines between points, flat outside them.
export function laneValue(points: ArrayLike<number>, beat: number): number {
  const n = points.length / 2;
  if (!n) return 0;
  if (beat <= points[0]) return points[1];
  if (beat >= points[(n - 1) * 2]) return points[(n - 1) * 2 + 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid * 2] <= beat) lo = mid; else hi = mid;
  }
  const b0 = points[lo * 2], v0 = points[lo * 2 + 1], b1 = points[hi * 2], v1 = points[hi * 2 + 1];
  return b1 > b0 ? v0 + (v1 - v0) * (beat - b0) / (b1 - b0) : v1;
}
