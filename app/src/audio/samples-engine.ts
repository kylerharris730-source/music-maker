// Handing samples and sampler zones to an engine instance: the audio thread's
// and the offline renderer's. Kept apart from samples.ts so the audio thread
// loads nothing else.
import type { SamplerSetup } from './samples.ts';

interface SampleCalls {
  memory: WebAssembly.Memory;
  mm_sample_alloc(id: number, frames: number, channels: number): number;
  mm_zone_count(slot: number, n: number): void;
  mm_zone(slot: number, index: number, ...args: number[]): void;
  mm_zone_extra(slot: number, index: number, ...args: number[]): void;
  mm_sampler_envelope(slot: number, a: number, d: number, s: number, r: number): void;
  mm_sampler_choke(slot: number, on: number): void;
}

// Copies planar audio into the engine's pool. False if the engine is out of memory.
export function loadSampleInto(e: SampleCalls, slot: number, channels: Float32Array[]): boolean {
  const frames = channels[0]?.length ?? 0;
  if (!frames) return false;
  const ptr = e.mm_sample_alloc(slot, frames, channels.length);
  if (!ptr) return false;
  // Allocation may have grown memory: take the view after it.
  const view = new Float32Array(e.memory.buffer, ptr, frames * channels.length);
  channels.forEach((c, i) => view.set(c, i * frames));
  return true;
}

export function loadSamplerSetup(e: SampleCalls, slot: number, s: SamplerSetup) {
  s.zones.forEach((z, i) => { e.mm_zone(slot, i, ...z); e.mm_zone_extra(slot, i, ...s.extras[i]); });
  e.mm_zone_count(slot, s.zones.length);
  e.mm_sampler_envelope(slot, ...s.envelope);
  e.mm_sampler_choke(slot, s.choke ? 1 : 0);
}

// What the engine imports: a note that its memory grew (views are re-taken on use).
export const engineImports = { env: { emscripten_notify_memory_growth: () => {} } };
