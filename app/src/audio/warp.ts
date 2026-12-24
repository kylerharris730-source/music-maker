// Keeps each stretched or pitch-shifted clip's made version in the sample
// store, under its warpmap name, making missing ones on a worker. Versions no
// clip plays are dropped, except the last few, so undo brings them back at once.
import { samples, type SampleAudio } from './samples.ts';
import { makeWarp } from './warpmake.ts';
import { isWarpName, songWarps, warpName, warpOffset, warpPlan, type WarpPlan } from './warpmap.ts';
import { secondsBetween } from '../song/tempo.ts';
import type { AudioClip, Song } from '../song/model.ts';

const keepSpare = 8;

class Warps {
  private worker: Worker | null = null;
  private sent = new Set<string>();        // recordings the worker holds
  private pending = new Set<string>();     // versions being made
  private spare: string[] = [];            // unplayed versions kept, oldest first
  private curved = new Set<string>();      // versions made for a changing tempo
  failed = new Set<string>();

  get busy() { return this.pending.size > 0; }

  // Starts making what the song needs; drops what it no longer does.
  ensure(song: Song) {
    const wanted = songWarps(song);
    for (const [name, plan] of wanted) {
      if (samples.has(name) || this.pending.has(name) || this.failed.has(name)) continue;
      const source = samples.get(plan.file);
      if (!source) continue;
      // Dragging a clip over tempo changes needs another version at every step: one at a time.
      // The next is asked for when this one arrives.
      if (plan.tempoMap && [...this.pending].some(n => this.curved.has(n))) continue;
      if (plan.tempoMap) this.curved.add(name);
      if (!this.start(name, plan, source)) this.finish(name, makeWarp(plan, source.channels));
    }
    this.spare = this.spare.filter(n => !wanted.has(n) && samples.has(n));
    for (const name of samples.names()) {
      if (isWarpName(name) && !wanted.has(name) && !this.spare.includes(name)) this.spare.push(name);
    }
    while (this.spare.length > keepSpare) samples.delete(this.spare.shift()!);
  }

  // Makes every missing version now, for exporting.
  now(song: Song) {
    for (const [name, plan] of songWarps(song)) {
      if (samples.has(name)) continue;
      const source = samples.get(plan.file);
      if (source) samples.set(name, audioOf(makeWarp(plan, source.channels)));
    }
  }

  private start(name: string, plan: WarpPlan, source: SampleAudio): boolean {
    if (typeof Worker === 'undefined') return false;
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('./stretch-worker.ts', import.meta.url), { type: 'module' });
      } catch { return false; }
      this.worker.onmessage = (e: MessageEvent) => {
        const m = e.data as { name: string; channels?: Float32Array[]; error?: string };
        this.pending.delete(m.name);
        if (m.channels) this.finish(m.name, m.channels);
        else { this.failed.add(m.name); console.warn('Stretching failed:', m.error); }
      };
    }
    if (!this.sent.has(plan.file)) {
      // A copy: the page keeps its own.
      this.worker.postMessage({ type: 'source', file: plan.file, channels: source.channels.map(c => c.slice()) });
      this.sent.add(plan.file);
    }
    this.pending.add(name);
    this.worker.postMessage({ type: 'make', name, plan });
    return true;
  }

  private finish(name: string, channels: Float32Array[]) {
    samples.set(name, audioOf(channels));
  }
}

const audioOf = (channels: Float32Array[]): SampleAudio => ({ channels, frames: channels[0].length });

export const warps = new Warps();

// The audio a clip plays, to draw or chop: its made version when it has one
// (laid out at the song's tempo where the region `at` plays), or its recording. `pending`: the clip is
// stretched but its version is not made yet; the recording stands in.
export function heardAudio(song: Song, c: AudioClip, at: { start: number; length: number }): { file: string; from: number; pending: boolean } | null {
  const info = song.samples.find(s => s.id === c.sample);
  if (!info) return null;
  const plan = warpPlan(song, c, info, at);
  if (plan) {
    const name = warpName(plan);
    if (samples.has(name)) return { file: name, from: Math.round(warpOffset(plan, c) * 44100), pending: false };
    return { file: info.file, from: Math.round(c.offset * 44100), pending: true };
  }
  return { file: info.file, from: Math.round(c.offset * 44100), pending: false };
}

// A clip's audio as heard over its region, as a new piece of audio (for chopping).
export function clipPart(song: Song, c: AudioClip, at: { start: number; length: number }): SampleAudio | null {
  const heard = heardAudio(song, c, at);
  const audio = heard && samples.get(heard.file);
  if (!heard || !audio) return null;
  const from = heard.from;
  const to = Math.min(audio.frames, from + Math.round(secondsBetween(song, at.start, at.start + at.length) * 44100));
  if (to - from < 64) return null;
  return { channels: audio.channels.map(ch => ch.slice(from, to)), frames: to - from };
}
