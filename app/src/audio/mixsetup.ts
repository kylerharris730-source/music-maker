// A song's mixer as the engine takes it: per track, the effect type in each
// slot, every parameter by engine id, where it plays and sends to; and the
// order tracks render in. Used live (engine.ts) and for exports (render.ts).
import { audibleTracks, renderOrder, type RackPatch, type Song, type Track } from '../song/model.ts';
import { chainOf, instanceType, masterChainOf, masterValue, maxChain, maxSends, mixParams, slotParams, trackValue } from './params.ts';
import { newPatch, rackData } from './rack.ts';

export const paramCount = mixParams.length + maxChain * slotParams;
// The engine's track for the effects on the whole mix: one past the song's own (kMasterTrack).
export const masterTrack = 64;

export interface ChainSetup {
  types: number[];          // per engine slot: the effect type's code, 0 for none
  params: Float64Array;     // by engine id; NaN: not used
  racks: (Float32Array | null)[];   // per slot: a rack effect's patch
}
export interface ChannelSetup extends ChainSetup {
  rack: Float32Array | null;        // the patch it plays, when its sound is a rack
  output: number;           // engine slot of its bus, or -1 for the master
  sends: [number, boolean][];   // per send: engine slot (-1 none), before the fader
  hold: number;             // frames it waits for tracks whose effects take longer
}

// Patches as the engine takes them. A patch never changes, so each is worked out once.
const made = new WeakMap<RackPatch, Float32Array>();
export function patchData(p: RackPatch): Float32Array {
  let d = made.get(p);
  if (!d) made.set(p, d = rackData(p));
  return d;
}
const plainRack = newPatch('effect');

// trackSlot, sampleSlot: where the engine holds a track or a sample of the song, or -1.
function chainSetup(chain: string[], value: (key: string) => number, racks: Record<string, RackPatch> | undefined,
  trackSlot: (id: number) => number, sampleSlot: (id: number) => number): ChainSetup {
  const params = new Float64Array(paramCount).fill(NaN);
  const types: number[] = new Array(maxChain).fill(0);
  const patches: (Float32Array | null)[] = new Array(maxChain).fill(null);
  chain.slice(0, maxChain).forEach((inst, slot) => {
    const type = instanceType(inst);
    if (!type) return;
    types[slot] = type.code;
    if (type.id === 'rack') patches[slot] = patchData(racks?.[inst] ?? plainRack);
    type.params.forEach((p, i) => {
      let v = value(inst + p.key.slice(type.id.length));
      // A sidechain is a track id in the song, its engine slot plus one here; a recording likewise.
      if (p.track) v = v ? trackSlot(v) + 1 : 0;
      else if (p.sample) v = v ? sampleSlot(v) + 1 : 0;
      params[mixParams.length + slot * slotParams + i] = v;
    });
  });
  return { types, params, racks: patches };
}

export function channelSetup(song: Song, t: Track, slotOf: (trackId: number) => number, audible: Set<number>, sampleSlotOf: (id: number) => number = () => -1): ChannelSetup {
  const chain = chainSetup(chainOf(t), key => trackValue(t, key), t.racks, slotOf, sampleSlotOf);
  mixParams.forEach((p, id) => {
    chain.params[id] = p.key === 'trim' ? (t.kind === 'drums' || t.kind === 'bus' ? 0 : t.sound.trimDb)
      : p.key === 'mute' ? (audible.has(t.id) ? 0 : 1) : trackValue(t, p.key);
  });
  const output = t.output !== undefined ? slotOf(t.output) : -1;
  const sends: [number, boolean][] = Array.from({ length: maxSends }, (_, k) => {
    const s = t.sends?.[k];
    return s ? [slotOf(s.to), !!s.pre] : [-1, false];
  });
  return { ...chain, rack: t.kind === 'instrument' && t.sound.rack ? patchData(t.sound.rack) : null, output, sends, hold: 0 };
}

// Pitch correction listens a moment before it answers (the engine's
// mm_tune_latency). Everything else waits as long, so the song stays in time.
export const tuneFrames = 640;
const chainFrames = (chain: string[], value: (key: string) => number) => tuneFrames * chain.filter(i => instanceType(i)?.id === 'tune' && value(`${i}.on`) > 0.5).length;
// How long each track is held back, and how late the whole song then is.
export function holds(song: Song): { of: Map<number, number>; total: number } {
  const byId = new Map(song.tracks.map(t => [t.id, t]));
  const own = new Map(song.tracks.map(t => [t.id, chainFrames(chainOf(t), key => trackValue(t, key))]));
  const master = chainFrames(masterChainOf(song), key => masterValue(song, `fx.${key}`));
  const of = new Map<number, number>();
  if (!master && ![...own.values()].some(Boolean)) return { of, total: 0 };
  // From a track to the master, by way of the buses it plays into.
  const path = (t: Track) => { let n = 0, at: Track | undefined = t; for (let k = 0; at && k <= song.tracks.length; k++) { n += own.get(at.id)!; at = at.output === undefined ? undefined : byId.get(at.output); } return n; };
  const longest = Math.max(0, ...song.tracks.map(path));
  for (const t of song.tracks) if (t.kind !== 'bus') of.set(t.id, longest - path(t));
  return { of, total: longest + master };
}

export interface MixSetup { channels: Map<number, ChannelSetup>; master: ChainSetup; order: number[]; late: number }
export function mixSetup(song: Song, slotOf: (trackId: number) => number, sampleSlotOf: (id: number) => number = () => -1): MixSetup {
  const audible = audibleTracks(song), wait = holds(song);
  const channels = new Map(song.tracks.map(t => [t.id, { ...channelSetup(song, t, slotOf, audible, sampleSlotOf), hold: wait.of.get(t.id) ?? 0 }]));
  const order = renderOrder(song).map(slotOf).filter(s => s >= 0);
  const master = chainSetup(masterChainOf(song), key => masterValue(song, `fx.${key}`), song.masterRacks, slotOf, sampleSlotOf);
  return { channels, master, order, late: wait.total };
}

// The calls that put a channel into an engine, from nothing (for a fresh
// engine, as an export makes).
export interface MixCalls {
  mm_fx_type(t: number, slot: number, type: number): void;
  mm_param(t: number, id: number, value: number): void;
  mm_output(t: number, bus: number): void;
  mm_send(t: number, k: number, bus: number, pre: number): void;
  mm_order_count(n: number): void;
  mm_order(i: number, t: number): void;
  mm_hold(t: number, frames: number): void;
  mm_rack_buffer(): number;
  mm_rack_load(t: number, slot: number): void;
  memory: WebAssembly.Memory;
}
// A patch into a track's instrument (index -1) or a rack effect in its chain.
export function loadRack(e: MixCalls, slot: number, index: number, data: Float32Array) {
  new Float32Array(e.memory.buffer, e.mm_rack_buffer(), data.length).set(data);
  e.mm_rack_load(slot, index);
}
export function loadChain(e: MixCalls, slot: number, c: ChainSetup) {
  c.types.forEach((type, s) => e.mm_fx_type(slot, s, type));
  c.params.forEach((v, id) => { if (!Number.isNaN(v)) e.mm_param(slot, id, v); });
  c.racks.forEach((data, s) => { if (data) loadRack(e, slot, s, data); });
}
export function loadChannel(e: MixCalls, slot: number, c: ChannelSetup) {
  loadChain(e, slot, c);
  if (c.rack) loadRack(e, slot, -1, c.rack);
  e.mm_hold(slot, c.hold);
  e.mm_output(slot, c.output);
  c.sends.forEach(([bus, pre], k) => e.mm_send(slot, k, bus, pre ? 1 : 0));
}
export function loadOrder(e: MixCalls, order: number[], allSlots: number) {
  // Tracks the song does not use still render (and stay silent) after it.
  const rest = Array.from({ length: allSlots }, (_, i) => i).filter(i => !order.includes(i));
  const all = [...order, ...rest];
  e.mm_order_count(all.length);
  all.forEach((t, i) => e.mm_order(i, t));
}
