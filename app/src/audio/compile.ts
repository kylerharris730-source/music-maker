// Turns a song into the flat, sorted event lists the audio thread plays.
import { patchFromBase64, playedVelocity, quantized, type AutomationLane, type ControlKind, type Song, type Track } from '../song/model.ts';
import { barStretches, tempoStretches, type BarStretches, type TempoStretches } from '../song/tempo.ts';
import { lanePoints } from '../song/curve.ts';
import { engineParamId, masterChainOf, masterParamIndex } from './params.ts';
import { patchIndex } from './rack.ts';
import { masterTrack } from './mixsetup.ts';
import { envelopeKeys, hasInstrumentKey, isInstrumentKey } from './instrument.ts';
import { fields } from './dx7.ts';
import { warpName, warpOffset, warpPlan } from './warpmap.ts';
import { clipParts } from '../song/takes.ts';
import { secondsBetween } from '../song/tempo.ts';

export const controlCode: Record<ControlKind, number> = { sustain: 0, bend: 1, mod: 2 };

// What an automation lane moves in the engine, by lane.kind.
export const laneKind = { param: 0, master: 1, voice: 2, kit: 3, envelope: 4, glide: 5, patch: 6 } as const;
export interface PlayerLane {
  kind: number;
  slot: number;                  // the master's: -1
  // param, master: the engine's id. voice: the patch byte. kit: the drum. envelope: which stage. patch: the rack's module.
  id: number;
  sub: number;                   // voice: the bits' place in the byte. kit: the drum's control. patch: the module's setting.
  max: number; mask: number;     // voice: the field's highest value, and its bits
  points: Float64Array;          // song/curve.ts
}

export interface PlayerSong {
  tempos: TempoStretches;        // song/tempo.ts
  bars: BarStretches;
  metronome: boolean;
  loop: { on: boolean; start: number; end: number };
  // notes: [start, end, slot, pitch, velocity, chance, key] × n, sorted by start.
  // The key is the note's own at that place in the song: it decides, with the
  // player's seed, whether a note with a chance plays (its repeats all as one).
  notes: Float64Array;
  // controls: [beat, slot, kind, value] × n, sorted by beat
  controls: Float64Array;
  // Audio regions: [start, end, slot, engine sample, offset seconds, gain dB, key] × n, sorted by start
  clips: Float64Array;
  slots: number[];               // engine slots the song uses
  automation: PlayerLane[];      // the lanes that are on
  // The settings lanes of a whole patch or envelope start from.
  patches: { slot: number; bytes: Uint8Array }[];
  envelopes: { slot: number; values: [number, number, number, number] }[];   // seconds, seconds, level, seconds
  // Tracks that play a MIDI output: whether they sound here as well.
  outputs: { slot: number; local: boolean }[];
}

export const noteStride = 7;

// A number for a note at one place in the song, the same each time it is compiled.
function noteKey(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) { h = Math.imul(h ^ (p | 0), 0x01000193); h ^= h >>> 13; }
  return h >>> 0;
}
// Whether the note at index i of a compiled list plays, this time round.
export function plays(notes: ArrayLike<number>, i: number, seed: number): boolean {
  if (notes[i + 5] >= 1) return true;
  let h = Math.imul(notes[i + 6] ^ (seed * 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32 < notes[i + 5];
}

// clips: [start, end, slot, sample, offset s, gain dB, key, fade in, fade out, fade end, fade start] × n.
// Fades are in beats, from `fade start` and up to `fade end`: the region's own
// ends, which stay put when only part of it plays (one of its takes, or a
// render's range).
export const clipStride = 11;

// Clips that overlap on one track crossfade across the overlap: the earlier
// one fades out and the later one fades in over it, unless their own fades are
// longer. Clips must be sorted by start.
function crossfade(clips: number[][]) {
  const last = new Map<number, number[]>();
  for (const c of clips) {
    const prev = last.get(c[2]);
    if (prev && c[0] < prev[1]) {
      const overlap = Math.min(prev[1], c[1]) - c[0];
      // A part that a longer fade of its region runs through keeps that one.
      if (!prev[8] || prev[9] === prev[1]) { prev[8] = Math.max(prev[8], Math.min(overlap, prev[1] - prev[0])); prev[9] = prev[1]; }
      if (!c[7] || c[10] === c[0]) { c[7] = Math.max(c[7], Math.min(overlap, c[1] - c[0])); c[10] = c[0]; }
    }
    if (!prev || c[1] >= prev[1]) last.set(c[2], c);
  }
}

// What a track does not play while it is being recorded over: from one beat to another.
export interface Hush { trackId: number; from: number; to: number }
function hushed(song: Song, clips: number[][], from: number, to: number): number[][] {
  return clips.flatMap(c => {
    if (c[1] <= from || c[0] >= to) return [c];
    const out: number[][] = [];
    if (c[0] < from) { const a = [...c]; a[1] = from; out.push(a); }
    if (c[1] > to) { const b = [...c]; b[0] = to; b[4] = c[4] + secondsBetween(song, c[0], to); out.push(b); }
    return out;
  });
}

// sampleSlotOf: where the engine holds a song sample, or -1 while it is not loaded.
// fileSlotOf: where a stretched or pitch-shifted clip's made version is (-1:
// not made yet, and the clip is silent until it is).
export function compileSong(song: Song, slotOf: (trackId: number) => number, sampleSlotOf: (sampleId: number) => number = () => -1,
  fileSlotOf: (file: string) => number = () => -1, hush: Hush[] = []): PlayerSong {
  const notes: number[][] = [];
  const controls: number[][] = [];
  const clips: number[][] = [];
  const slots: number[] = [];
  const automation: PlayerLane[] = [];
  const patches: PlayerSong['patches'] = [], envelopes: PlayerSong['envelopes'] = [], outputs: PlayerSong['outputs'] = [];
  for (const lane of song.automation ?? []) {
    const own = lane.param.startsWith('fx.');
    const id = own ? engineParamId({ chain: masterChainOf(song) }, lane.param.slice(3)) : masterParamIndex.get(lane.param);
    if (!lane.on || !lane.points.length || id === undefined) continue;
    // The master's effects are a track of the engine's own.
    if (own) automation.push({ kind: laneKind.param, slot: masterTrack, id, sub: 0, max: 0, mask: 0, points: lanePoints(lane.points) });
    else automation.push({ kind: laneKind.master, slot: -1, id, sub: 0, max: 0, mask: 0, points: lanePoints(lane.points) });
  }
  for (const track of song.tracks) {
    const slot = slotOf(track.id);
    if (slot < 0) continue;
    slots.push(slot);
    for (const lane of track.automation) {
      const made = lane.on && lane.points.length ? playerLane(track, slot, lane) : null;
      if (made) automation.push(made);
    }
    const has = (kind: number) => automation.some(l => l.slot === slot && l.kind === kind);
    if (has(laneKind.voice)) patches.push({ slot, bytes: patchFromBase64(track.sound.patch) });
    if (has(laneKind.envelope)) { const s = track.sampler!; envelopes.push({ slot, values: [s.attack, s.decay, s.sustain, s.release] }); }
    if (track.midiOut) outputs.push({ slot, local: !!track.midiOut.local });
    for (const r of track.regions) {
      const end = r.start + r.length;
      if (r.audio) {
        if (track.kind !== 'audio') continue;
        const fadeIn = r.audio.fadeIn ?? 0, fadeOut = r.audio.fadeOut ?? 0;
        let made: number[][] = [];
        for (const p of clipParts(song, r)) {
          const info = song.samples.find(s => s.id === p.audio.sample);
          const plan = info ? warpPlan(song, p.audio, info, p) : null;
          const sample = plan ? fileSlotOf(warpName(plan)) : sampleSlotOf(p.audio.sample);
          if (sample < 0) continue;
          const to = p.start + p.length;
          // Each part has the region's fades where they reach it.
          const faded = r.start + fadeIn > p.start + 1e-9 ? fadeIn : 0, fading = end - fadeOut < to - 1e-9 ? fadeOut : 0;
          made.push([p.start, to, slot, sample, plan ? warpOffset(plan, p.audio) : p.audio.offset, r.audio.gainDb, 0,
            faded, fading, fading ? end : to, faded ? r.start : p.start]);
        }
        for (const x of hush) if (x.trackId === track.id) made = hushed(song, made, x.from, x.to);
        clips.push(...made);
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
          const velocity = playedVelocity(n, r.quantize), chance = n.chance ?? 1;
          const key = chance < 1 ? noteKey(r.id, n.id, Math.round(passStart * 960)) : 0;
          // Repeats share the note's length.
          const count = n.ratchet ?? 1, each = n.length / count;
          for (let k = 0; k < count && start + k * each < passEnd; k++)
            notes.push([start + k * each, Math.min(start + (k + 1) * each, passEnd), slot, n.pitch, velocity, chance, key]);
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
    tempos: tempoStretches(song),
    bars: barStretches(song),
    metronome: song.metronome,
    loop: { ...song.loop },
    notes: Float64Array.from(notes.flat()),
    controls: Float64Array.from(controls.flat()),
    clips: Float64Array.from(clips.flat()),
    slots,
    automation, patches, envelopes, outputs,
  };
}

function playerLane(track: Track, slot: number, lane: AutomationLane): PlayerLane | null {
  const base = { slot, sub: 0, max: 0, mask: 0, points: lanePoints(lane.points) };
  if (!isInstrumentKey(lane.param)) {
    const id = engineParamId(track, lane.param);
    return id === undefined ? null : { ...base, kind: laneKind.param, id };
  }
  if (!hasInstrumentKey(track, lane.param)) return null;
  if (lane.param.startsWith('patch.')) {
    const at = patchIndex(track.sound.rack!, lane.param);
    return at && { ...base, kind: laneKind.patch, id: at[0], sub: at[1] };
  }
  if (lane.param === 'glide') return { ...base, kind: laneKind.glide, id: 0 };
  if (lane.param.startsWith('voice.')) {
    const f = fields.get(lane.param.slice(6));
    return f && track.sound.patch ? { ...base, kind: laneKind.voice, id: f.byte, sub: f.shift, max: f.max, mask: (1 << f.bits) - 1 } : null;
  }
  if (lane.param.startsWith('kit.')) {
    const [part, index] = lane.param.slice(4).split('.').map(Number);
    return { ...base, kind: laneKind.kit, id: part, sub: index };
  }
  const stage = envelopeKeys.indexOf(lane.param);
  return stage < 0 || !track.sampler ? null : { ...base, kind: laneKind.envelope, id: stage };
}
