// Makes stretched and pitch-shifted clip audio away from the page (warp.ts sends the work).
import { makeWarp } from './warpmake.ts';
import type { WarpPlan } from './warpmap.ts';

const sources = new Map<string, Float32Array[]>();

self.onmessage = (e: MessageEvent) => {
  const m = e.data as { type: 'source'; file: string; channels: Float32Array[] } | { type: 'drop'; file: string } | { type: 'make'; name: string; plan: WarpPlan };
  if (m.type === 'source') { sources.set(m.file, m.channels); return; }
  if (m.type === 'drop') { sources.delete(m.file); return; }
  const src = sources.get(m.plan.file);
  if (!src) { (self as unknown as Worker).postMessage({ name: m.name, error: 'no source' }); return; }
  try {
    const channels = makeWarp(m.plan, src);
    (self as unknown as Worker).postMessage({ name: m.name, channels }, channels.map(c => c.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ name: m.name, error: String(err) });
  }
};
