// Makes a clip's stretched or pitch-shifted version (see warpmap.ts). Runs in
// a worker in the app, and directly when exporting and in tests.
import { clipBeatToTime, clipTimeToBeat, type AudioClip } from '../song/model.ts';
import { onsets } from './sampletools.ts';
import { stretch } from './stretch.ts';
import { warpGeometry, type WarpPlan } from './warpmap.ts';

const rate = 44100;

export function makeWarp(p: WarpPlan, channels: Float32Array[]): Float32Array[] {
  const g = warpGeometry(p);
  const ratio = 2 ** (p.pitch / 12);
  let boundaries: number[] = [], hits: number[] = [];
  if (p.stretch === 'beats') {
    const frames = channels[0].length;
    hits = onsets({ channels, frames }).map(o => o.frame);
    // Also cut on the clip's 16th-note grid (or every 50 ms if it keeps its own
    // speed), away from hits, so long notes keep their place too.
    const grid: number[] = [];
    if (p.bpm !== undefined) {
      const c: AudioClip = { sample: 0, offset: 0, gainDb: 0, bpm: p.bpm, warp: p.warp };
      const first = Math.ceil(clipTimeToBeat(c, 0) * 4), last = Math.floor(clipTimeToBeat(c, frames / rate) * 4);
      for (let k = first; k <= last; k++) grid.push(Math.round(clipBeatToTime(c, k / 4) * rate));
    } else {
      for (let f = 0; f < frames; f += Math.round(0.05 * rate)) grid.push(f);
    }
    const near = 0.03 * rate;
    let h = 0;
    const sortedHits = [...hits].sort((a, b) => a - b);
    for (const f of grid) {
      while (h < sortedHits.length && sortedHits[h] < f - near) h++;
      if (h < sortedHits.length && Math.abs(sortedHits[h] - f) < near) continue;
      boundaries.push(f);
    }
    boundaries = [...boundaries, ...hits];
  }
  return stretch({ channels, outFrames: g.frames, map: g.map, unmap: g.unmap, ratio, mode: p.stretch, boundaries, hits });
}
