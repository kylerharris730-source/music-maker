// Audio settings: which devices, how large a buffer, how recordings are kept,
// and the measured delay through the sound card. They belong to this computer,
// not to the song.
import type { Bits } from './wav.ts';

export type BufferSize = 'smallest' | 'medium' | 'large';
// What the browser is asked for: 0 is the smallest the device allows, else seconds.
export const latencyHints: Record<BufferSize, number> = { smallest: 0, medium: 0.04, large: 0.12 };

const store = typeof localStorage === 'undefined' ? null : localStorage;
const read = (key: string) => store?.getItem(key) ?? '';
const write = (key: string, value: string) => { if (value) store?.setItem(key, value); else store?.removeItem(key); };

export const audioSetting = {
  // Devices by the names they give themselves; '' for the one Windows uses.
  get input() { return read('audio.input'); }, set input(v: string) { write('audio.input', v); },
  get output() { return read('audio.output'); }, set output(v: string) { write('audio.output', v); },
  get buffer(): BufferSize { const v = read('audio.buffer'); return v === 'medium' || v === 'large' ? v : 'smallest'; },
  set buffer(v: BufferSize) { write('audio.buffer', v === 'smallest' ? '' : v); },
  // How samples and recordings are written: 24-bit unless told otherwise; 32 is floating point.
  get bits(): Bits { const v = Number(read('audio.bits')); return v === 16 || v === 32 ? v : 24; },
  set bits(v: Bits) { write('audio.bits', v === 24 ? '' : String(v)); },
};

// The time from the app sending a sound out to hearing it back in, seconds.
// Recordings are placed this much earlier than they arrive. A measured value
// counts for the devices and buffer it was measured with.
const setup = () => JSON.stringify([audioSetting.input, audioSetting.output, audioSetting.buffer]);
export function measuredRoundTrip(): number | null {
  try {
    const v = JSON.parse(read('audio.roundTrip') || 'null') as { ms: number; setup: string } | null;
    return v && v.setup === setup() && Number.isFinite(v.ms) ? v.ms / 1000 : null;
  } catch { return null; }
}
export function setRoundTrip(seconds: number | null) {
  write('audio.roundTrip', seconds === null ? '' : JSON.stringify({ ms: Math.round(seconds * 100000) / 100, setup: setup() }));
}
// Without a measurement: what the browser says of the output, and as good a guess for the input.
export function roundTrip(context: Pick<AudioContext, 'baseLatency' | 'outputLatency'>): number {
  return measuredRoundTrip() ?? context.baseLatency + (context.outputLatency || 0) + 0.01;
}
