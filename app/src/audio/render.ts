// Renders a song to audio away from the speakers: a second copy of the engine,
// driven by the same player as the audio thread, as fast as it will go. Used
// by export, by the Claude interface's measurements, and by tests in Node.
import { clipStride, compileSong, noteStride, type PlayerSong } from './compile.ts';
import { warps } from './warp.ts';
import { songWarps } from './warpmap.ts';
import { barCeil, barAt, secondsBetween } from '../song/tempo.ts';
import { Player, blockFrames, type EngineCalls } from './player.ts';
import { masterParams, masterValue } from './params.ts';
import { loadChain, loadChannel, loadOrder, loadRack, masterTrack, mixSetup, type MixCalls } from './mixsetup.ts';
import { audibleTracks, feeds, patchFromBase64, regionEnd, type Song, type Track } from '../song/model.ts';
import { samplerSetup, samples, unloadedMessage, unloadedSamples } from './samples.ts';
import { loadSampleInto, loadSamplerSetup } from './samples-engine.ts';
import { engineImports } from './samples-engine.ts';

const kindOf = (t: Track) => t.kind === 'drums' ? 1 : t.kind === 'sampler' || t.kind === 'audio' ? 2 : t.kind === 'bus' ? 3 : t.sound.rack ? 4 : 0;

// A fresh engine holds the song's samples in song order. Returns where each
// sample id went (-1: its audio is not in memory).
function loadSamples(e: EngineExports, song: Song): Map<number, number> {
  const slots = new Map<number, number>();
  song.samples.forEach((s, i) => {
    const audio = samples.get(s.file);
    slots.set(s.id, audio && loadSampleInto(e as never, i, audio.channels) ? i : -1);
  });
  return slots;
}

export const renderRate = 44100;

export type EngineExports = Required<EngineCalls> & Record<string, any>;

export async function engineInstance(module: WebAssembly.Module): Promise<EngineExports> {
  const instance = await WebAssembly.instantiate(module, engineImports);
  const e = instance.exports as unknown as EngineExports;
  e._initialize?.();
  return e;
}

function text(e: EngineExports, ptr: number): string {
  const b = new Uint8Array(e.memory.buffer, ptr);
  let s = '';
  for (let i = 0; b[i]; i++) s += String.fromCharCode(b[i]);
  return s;
}

// Sends a song's sounds, kit, mixer, effects and master to a fresh engine, as
// Engine.sync does through the audio thread. Muted tracks, and with any track
// soloed the others, are silent, as when playing.
export function loadSong(e: EngineExports, song: Song): Map<number, number> {
  const sampleSlots = loadSamples(e, song);
  const max = e.mm_max_tracks();
  const mix = mixSetup(song, id => { const i = song.tracks.findIndex(t => t.id === id); return i < max ? i : -1; }, id => sampleSlots.get(id) ?? -1);
  song.tracks.forEach((t, slot) => {
    if (slot >= e.mm_max_tracks()) return;
    const drums = t.kind === 'drums';
    e.mm_track_kind(slot, kindOf(t));
    if (kindOf(t) === 2) {
      if (t.sampler) loadSamplerSetup(e as never, slot, samplerSetup(t.sampler, id => sampleSlots.get(id) ?? -1));
      e.mm_bend_range(slot, t.bendRange);
    } else if (drums) {
      e.mm_drum_reset(slot);
      // A drum's Sound switch first: it brings that sound's own defaults.
      const entries = Object.entries(t.kit).map(([key, v]) => { const [part, param] = key.split('.').map(Number); return { part, param, v }; });
      const isSwitch = (x: { part: number; param: number }) => text(e, e.mm_drum_param_name(x.part, x.param)) === 'Sound';
      entries.sort((a, b) => Number(isSwitch(b)) - Number(isSwitch(a)));
      for (const x of entries) e.mm_drum_set(slot, x.part, x.param, x.v);
    } else if (kindOf(t) === 4) {
      loadRack(e as unknown as MixCalls, slot, -1, mix.channels.get(t.id)!.rack!);
      e.mm_bend_range(slot, t.bendRange);
    } else if (t.kind !== 'bus') {
      e.mm_set_model(slot, t.sound.engine === 'clean' ? 1 : 0);
      // Made here: effects allocate memory, which can move the engine's buffer.
      new Uint8Array(e.memory.buffer, e.mm_patch_buffer(), 128).set(patchFromBase64(t.sound.patch));
      e.mm_load_patch(slot);
      e.mm_op_mask(slot, t.sound.ops ?? 63);
      e.mm_mono(slot, t.mono ? 1 : 0);
      e.mm_glide(slot, t.glide);
      e.mm_bend_range(slot, t.bendRange);
    }
    loadChannel(e as unknown as MixCalls, slot, mix.channels.get(t.id)!);
  });
  loadChain(e as unknown as MixCalls, masterTrack, mix.master);
  e.mm_hold(-1, mix.late);
  loadOrder(e as unknown as MixCalls, mix.order, max);
  masterParams.forEach((p, id) => e.mm_master(id, masterValue(song, p.key)));
  // The speakers' volume, which a fresh engine starts at 0.8: a render is the mix itself.
  e.mm_volume(1);
  return sampleSlots;
}

// Where the song's music ends: the last region's end, on to a bar line.
export function songEnd(song: Song): number {
  const last = Math.max(0, ...song.tracks.flatMap(t => t.regions.map(regionEnd)));
  return Math.max(barAt(song, 0).length, barCeil(song, last));
}

// The events of [start, end): later notes and controls dropped, notes cut at
// the end, no metronome and no loop.
function between(ps: PlayerSong, end: number): PlayerSong {
  const notes: number[] = [];
  for (let i = 0; i < ps.notes.length; i += noteStride) {
    if (ps.notes[i] >= end) break;
    notes.push(ps.notes[i], Math.min(ps.notes[i + 1], end), ...ps.notes.subarray(i + 2, i + noteStride));
  }
  const controls: number[] = [];
  for (let i = 0; i < ps.controls.length; i += 4) if (ps.controls[i] < end) controls.push(...ps.controls.subarray(i, i + 4));
  const clips: number[] = [];
  for (let i = 0; i < ps.clips.length; i += clipStride) {
    if (ps.clips[i] >= end) break;
    const c = Array.from(ps.clips.subarray(i, i + clipStride));
    c[1] = Math.min(c[1], end);
    clips.push(...c);
  }
  return { ...ps, metronome: false, loop: { on: false, start: 0, end: 0 }, notes: Float64Array.from(notes), controls: Float64Array.from(controls), clips: Float64Array.from(clips) };
}

export interface RenderOptions {
  start: number;              // beats
  end: number;
  // A seamless loop: exactly the length of [start, end), with the reverb and
  // note tails from the end wrapped onto the start, as they would ring when
  // the loop comes round. Its length is a whole number of 22,050 Hz frames.
  seamless?: boolean;
  maxTail?: number;           // seconds of tail to keep at most (default 12)
  onProgress?: (fraction: number) => void;
  yieldEvery?: number;        // blocks between pauses that let the page breathe (0: never)
  // Render even when samples the song plays are not in memory (they stay silent).
  allowUnloadedSamples?: boolean;
  // Keep the level as rendered, even over the ceiling (stems, which must add up to the mix).
  keepLevel?: boolean;
  // After each block: the engine, and the frame of the song (from start) its output belongs to.
  onBlock?: (e: EngineExports, frame: number) => void;
}

export interface Rendered {
  left: Float32Array;
  right: Float32Array;
  rate: number;
  seconds: number;
  loop: boolean;
  integrated: number;         // LUFS, as the engine's meter measured the render
  peakDb: number;             // of the result, after any wrapping
  overs: number;              // samples the limiter let reach full scale
  gainDb: number;             // turned down by this much so a wrapped loop stays under the ceiling
}

export const ceilingDb = -1;

// Cinderlift used to play every track from here 1.8× louder; the game files now
// carry that boost themselves. It goes in as master gain, ahead of the master
// limiter, so peaks it pushes up are held at the ceiling rather than clipped.
export const gameBoost = 1.8;
export const gameBoostDb = 20 * Math.log10(gameBoost);
export const boostedForGame = (song: Song): Song =>
  ({ ...song, master: { ...song.master, 'master.gain': masterValue(song, 'master.gain') + gameBoostDb },
    ...(song.automation ? { automation: song.automation.map(l => l.param !== 'master.gain' ? l : { ...l, points: l.points.map(p => ({ ...p, value: p.value + gameBoostDb })) }) } : {}) });

// A pause that lets the page handle input and paint. A message to itself
// rather than setTimeout: Chromium throttles timers in a background window (to
// once a second, then once a minute), which stretched a quarter-second render
// into minutes when the window was not in front.
function breathe(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise(res => setTimeout(res, 0));
  return new Promise(res => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); res(); }; ch.port2.postMessage(0); });
}

export async function renderSong(module: WebAssembly.Module | EngineExports, song: Song, o: RenderOptions): Promise<Rendered> {
  const e = module instanceof WebAssembly.Module ? await engineInstance(module) : module;
  if (!(o.end > o.start)) throw new Error('Nothing to render: the range is empty');
  // A sample not in memory would render as silence and the export would look fine.
  const unloaded = unloadedSamples(song);
  if (unloaded.length && !o.allowUnloadedSamples) throw new Error(`Not rendered: ${unloadedMessage(unloaded)}`);
  // Stretched and pitch-shifted clips' versions follow the song's samples.
  warps.now(song);
  const sampleSlots = loadSong(e, song);
  const fileSlots = new Map<string, number>();
  [...songWarps(song).keys()].forEach((name, i) => {
    const audio = samples.get(name);
    if (audio && loadSampleInto(e as never, song.samples.length + i, audio.channels)) fileSlots.set(name, song.samples.length + i);
  });
  const slotOf = (id: number) => { const i = song.tracks.findIndex(t => t.id === id); return i < e.mm_max_tracks() ? i : -1; };
  const player = new Player(e, renderRate);
  player.setSong(between(compileSong(song, slotOf, id => sampleSlots.get(id) ?? -1, file => fileSlots.get(file) ?? -1), o.end));
  e.mm_meters_reset();
  player.play(o.start);

  const seconds = secondsBetween(song, o.start, o.end);
  const length = o.seamless ? 2 * Math.round(seconds * renderRate / 2) : Math.round(seconds * renderRate);
  const latency = e.mm_latency();
  const maxTail = Math.round((o.maxTail ?? 12) * renderRate);
  const limit = latency + length + maxTail;
  const capacity = Math.ceil(limit / blockFrames) * blockFrames;
  const rawL = new Float32Array(capacity), rawR = new Float32Array(capacity);
  const quietRun = Math.round(0.5 * renderRate);
  let frames = 0, quiet = 0, blocks = 0;
  const yieldEvery = o.yieldEvery ?? 0;
  while (frames < limit) {
    player.block();
    e.mm_render(blockFrames);
    const l = new Float32Array(e.memory.buffer, e.mm_left(), blockFrames);
    const r = new Float32Array(e.memory.buffer, e.mm_right(), blockFrames);
    rawL.set(l, frames);
    rawR.set(r, frames);
    o.onBlock?.(e, frames - latency);
    frames += blockFrames;
    // Past the end, stop once half a second has stayed under -100 dB.
    if (frames > latency + length) {
      let peak = 0;
      for (let i = 0; i < blockFrames; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
      quiet = peak < 1e-5 ? quiet + blockFrames : 0;
      if (quiet >= quietRun) break;
    }
    if (yieldEvery && ++blocks % yieldEvery === 0) {
      o.onProgress?.(Math.min(1, frames / (latency + length)));
      await breathe();
    }
  }
  const meters = new Float32Array(e.memory.buffer, e.mm_meters(), 8);
  const integrated = meters[5], overs = meters[7];
  const heard = Math.min(frames, limit) - latency;
  let left: Float32Array, right: Float32Array;
  if (o.seamless) {
    left = new Float32Array(length);
    right = new Float32Array(length);
    for (let i = 0; i < heard; i++) {
      left[i % length] += rawL[latency + i];
      right[i % length] += rawR[latency + i];
    }
  } else {
    // The tail is kept, less its closing silence.
    let last = heard;
    while (last > length && Math.abs(rawL[latency + last - 1]) < 1e-5 && Math.abs(rawR[latency + last - 1]) < 1e-5) last--;
    left = rawL.slice(latency, latency + last);
    right = rawR.slice(latency, latency + last);
  }
  let peak = 0;
  for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  // Wrapped tails add to what the limiter already held at the ceiling.
  const ceiling = 10 ** (ceilingDb / 20);
  let gainDb = 0;
  if (peak > ceiling && !o.keepLevel) {
    const g = ceiling / peak;
    gainDb = 20 * Math.log10(g);
    for (let i = 0; i < left.length; i++) { left[i] *= g; right[i] *= g; }
    peak = ceiling;
  }
  o.onProgress?.(1);
  return {
    left, right, rate: renderRate, seconds: left.length / renderRate, loop: !!o.seamless,
    integrated, peakDb: peak > 0 ? 20 * Math.log10(peak) : -120, overs, gainDb,
  };
}

// ---- stems -------------------------------------------------------------------

export interface Stem { name: string; trackIds: number[] }

// The stems of what you hear: one per track, or one per folder with folders
// set (tracks outside folders still get their own). Muted tracks, tracks left
// out by a solo, and tracks with nothing on the timeline make none.
export function stemsOf(song: Song, folders: boolean): Stem[] {
  // Buses hold no regions: their sound is in the stems of what plays into them.
  const audible = audibleTracks(song);
  const heard = song.tracks.filter(t => audible.has(t.id) && t.regions.length > 0);
  const stems: Stem[] = [];
  const byFolder = new Map<number, Stem>();
  for (const t of heard) {
    const f = folders && t.folder !== undefined ? song.folders.find(x => x.id === t.folder) : undefined;
    if (!f) { stems.push({ name: t.name, trackIds: [t.id] }); continue; }
    let stem = byFolder.get(f.id);
    if (!stem) { stem = { name: f.name, trackIds: [] }; byFolder.set(f.id, stem); stems.push(stem); }
    stem.trackIds.push(t.id);
  }
  return stems;
}

// The song as one stem hears it: only its tracks, none muted or soloed, and
// the master limiter off unless asked for, so the stems add up to the mix.
export function stemSong(song: Song, stem: Stem, limiter = false): Song {
  const ids = new Set(stem.trackIds);
  // With the buses its tracks play or send into, so it has their effects.
  const buses = new Set<number>();
  const follow = (id: number) => {
    const t = song.tracks.find(x => x.id === id);
    for (const to of t ? feeds(t) : []) if (!buses.has(to)) { buses.add(to); follow(to); }
  };
  for (const id of ids) follow(id);
  // And, unheard, the tracks that drive its compressors and gates: a bass that
  // ducks under the kick ducks in its own stem too.
  const drivers = new Set<number>();
  const drive = (id: number) => {
    for (const [key, v] of Object.entries(song.tracks.find(x => x.id === id)?.fx ?? {})) {
      if (!key.endsWith('.sidechain') || !v || ids.has(v) || buses.has(v) || drivers.has(v)) continue;
      drivers.add(v);
      drive(v);
    }
  };
  for (const id of [...ids, ...buses]) drive(id);
  return {
    ...song,
    tracks: song.tracks.filter(t => ids.has(t.id) || buses.has(t.id) || drivers.has(t.id)).map(t =>
      ids.has(t.id) ? { ...t, mute: false, solo: false } : buses.has(t.id) ? { ...t, solo: false } : { ...t, mute: true, solo: false }),
    // Without the limiter, without the master's effects as well: a compressor on the whole mix cannot be shared out.
    ...(limiter ? {} : { masterChain: undefined }),
    master: limiter ? song.master : { ...song.master, 'limiter.on': 0 },
  };
}

// Renders each stem over the same range and hands it to `done` as soon as it
// is ready (one in memory at a time). All come out the length of the whole
// mix with its tail, which no single stem's tail outlasts, so they line up
// from the first sample and end together. Seamless stems are loops the length
// of the range, all turned by the same amount where the whole mix would go over
// the ceiling: layers a game plays together and fades in and out.
export async function renderStems(module: WebAssembly.Module | EngineExports, song: Song, stems: Stem[],
  o: Omit<RenderOptions, 'keepLevel'> & { limiter?: boolean },
  done: (i: number, r: Rendered) => void | Promise<void>): Promise<{ seconds: number; gainDb: number }> {
  const steps = stems.length + 1;
  const all = { name: 'mix', trackIds: stems.flatMap(x => x.trackIds) };
  const together = o.seamless || !o.limiter;
  const mix = await renderSong(module, stemSong(song, all, o.limiter), {
    ...o, keepLevel: !o.seamless && !o.limiter, onProgress: f => o.onProgress?.(f / steps),
  });
  const frames = mix.left.length;
  for (let i = 0; i < stems.length; i++) {
    const r = await renderSong(module, stemSong(song, stems[i], o.limiter), {
      ...o, keepLevel: together, onProgress: f => o.onProgress?.((i + 1 + f) / steps),
    });
    const left = new Float32Array(frames), right = new Float32Array(frames);
    left.set(r.left.subarray(0, frames)); right.set(r.right.subarray(0, frames));
    let peakDb = r.peakDb;
    if (o.seamless && mix.gainDb) {
      const g = 10 ** (mix.gainDb / 20);
      for (let k = 0; k < frames; k++) { left[k] *= g; right[k] *= g; }
      peakDb += mix.gainDb;
    }
    await done(i, { ...r, left, right, peakDb, gainDb: o.seamless ? mix.gainDb : r.gainDb, seconds: frames / r.rate });
  }
  return { seconds: frames / mix.rate, gainDb: mix.gainDb };
}
