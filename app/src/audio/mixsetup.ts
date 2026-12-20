// A song's mixer as the engine takes it: per track, the effect type in each
// slot, every parameter by engine id, where it plays and sends to; and the
// order tracks render in. Used live (engine.ts) and for exports (render.ts).
import { audibleTracks, renderOrder, type Song, type Track } from '../song/model.ts';
import { chainOf, instanceType, maxChain, maxSends, mixParams, slotParams, trackValue } from './params.ts';

export const paramCount = mixParams.length + maxChain * slotParams;

export interface ChannelSetup {
  types: number[];          // per engine slot: the effect type's code, 0 for none
  params: Float64Array;     // by engine id; NaN: not used
  output: number;           // engine slot of its bus, or -1 for the master
  sends: [number, boolean][];   // per send: engine slot (-1 none), before the fader
}

export function channelSetup(song: Song, t: Track, slotOf: (trackId: number) => number, audible: Set<number>): ChannelSetup {
  const params = new Float64Array(paramCount).fill(NaN);
  mixParams.forEach((p, id) => {
    params[id] = p.key === 'trim' ? (t.kind === 'drums' || t.kind === 'bus' ? 0 : t.sound.trimDb)
      : p.key === 'mute' ? (audible.has(t.id) ? 0 : 1) : trackValue(t, p.key);
  });
  const types: number[] = new Array(maxChain).fill(0);
  chainOf(t).slice(0, maxChain).forEach((inst, slot) => {
    const type = instanceType(inst);
    if (!type) return;
    types[slot] = type.code;
    type.params.forEach((p, i) => {
      const key = inst + p.key.slice(type.id.length);
      let v = trackValue(t, key);
      // A sidechain is a track id in the song, its engine slot plus one here.
      if (p.track) v = v ? slotOf(v) + 1 : 0;
      params[mixParams.length + slot * slotParams + i] = v;
    });
  });
  const output = t.output !== undefined ? slotOf(t.output) : -1;
  const sends: [number, boolean][] = Array.from({ length: maxSends }, (_, k) => {
    const s = t.sends?.[k];
    return s ? [slotOf(s.to), !!s.pre] : [-1, false];
  });
  return { types, params, output, sends };
}

export function mixSetup(song: Song, slotOf: (trackId: number) => number): { channels: Map<number, ChannelSetup>; order: number[] } {
  const audible = audibleTracks(song);
  const channels = new Map(song.tracks.map(t => [t.id, channelSetup(song, t, slotOf, audible)]));
  const order = renderOrder(song).map(slotOf).filter(s => s >= 0);
  return { channels, order };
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
}
export function loadChannel(e: MixCalls, slot: number, c: ChannelSetup) {
  c.types.forEach((type, s) => e.mm_fx_type(slot, s, type));
  c.params.forEach((v, id) => { if (!Number.isNaN(v)) e.mm_param(slot, id, v); });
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
