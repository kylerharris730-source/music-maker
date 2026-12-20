import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderSong } from '../src/audio/render.ts';
import { samples, type SampleAudio } from '../src/audio/samples.ts';
import { apply, type Command } from '../src/song/commands.ts';
import { newSong, padNote, samplerSound, type Song, type Slice, type KeyZone } from '../src/song/model.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const rate = 44100;
const tone = (hz: number, seconds = 1): SampleAudio => ({ channels: [Float32Array.from({ length: seconds * rate }, (_, i) => 0.5 * Math.sin(2 * Math.PI * hz * i / rate))], frames: seconds * rate });
function freq(x: Float32Array, from: number, to: number) { let n = 0; for (let i = from + 1; i < to; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return n * rate / (to - from); }
const rms = (x: Float32Array, from: number, to: number) => { let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return Math.sqrt(s / (to - from)); };
function run(song: Song, cmd: Command) { const r = apply(song, cmd); return { song: r.song, id: r.created! }; }

// A 60 BPM song with these tones as samples and a sampler track.
function setup(tones: number[]) {
  let song: Song = { ...newSong(), tempo: 60, master: { 'limiter.on': 0 } };
  const ids: number[] = [];
  for (const hz of tones) {
    samples.set(`pad-${hz}.wav`, tone(hz));
    const s = run(song, { type: 'addSample', sample: { name: `${hz}`, file: `pad-${hz}.wav`, frames: rate, channels: 1 } });
    song = s.song; ids.push(s.id);
  }
  const t = run(song, { type: 'addTrack', sound: samplerSound, kind: 'sampler' });
  return { song: t.song, track: t.id, ids };
}
const notes = (list: [number, number, number, number?][]) => list.map(([pitch, start, length, velocity]) => ({ pitch, start, length, velocity: velocity ?? 127 }));

test('pads can each play a sample of their own', async () => {
  let { song, track, ids } = setup([220, 880]);
  const slices: Slice[] = [{ start: 0, end: rate }, { start: 0, end: rate, sample: ids[1] }];
  song = run(song, { type: 'setSampler', id: track, values: { sample: ids[0], mode: 'chop', slices } }).song;
  song = run(song, { type: 'addRegion', trackId: track, region: { start: 0, length: 2, notes: notes([[padNote, 0, 0.5], [padNote + 1, 1, 0.5]]) } }).song;
  const r = await renderSong(module, song, { start: 0, end: 2 });
  assert.ok(Math.abs(freq(r.left, 2000, 20000) - 220) < 4, `pad 1 plays the main sample: ${freq(r.left, 2000, 20000)}`);
  assert.ok(Math.abs(freq(r.left, rate + 2000, rate + 20000) - 880) < 6, `pad 2 its own: ${freq(r.left, rate + 2000, rate + 20000)}`);
  // The pad's sample counts as used: it cannot be removed while the pad plays it.
  assert.throws(() => apply(song, { type: 'removeSample', id: ids[1] }), /still used/);
});

test('a pad in a choke group cuts the others in it; pads outside it ring on', async () => {
  let { song, track, ids } = setup([220]);
  const slices: Slice[] = [{ start: 0, end: rate, choke: 1 }, { start: 0, end: rate, choke: 1, pitch: 12 }, { start: 0, end: rate, pitch: 7 }];
  song = run(song, { type: 'setSampler', id: track, values: { sample: ids[0], mode: 'chop', slices, oneShot: true } }).song;
  // Pad 1 at 0; pad 2 (same group) at 0.25 s cuts it. Pad 3 at 0.5 s (no group) does not cut pad 2.
  song = run(song, { type: 'addRegion', trackId: track, region: { start: 0, length: 1, notes: notes([[padNote, 0, 0.1], [padNote + 1, 0.25, 0.1], [padNote + 2, 0.5, 0.1]]) } }).song;
  const r = await renderSong(module, song, { start: 0, end: 1 });
  assert.ok(Math.abs(freq(r.left, 0.3 * rate, 0.48 * rate) - 440) < 6, `pad 1 cut, pad 2 alone: ${freq(r.left, 0.3 * rate, 0.48 * rate)}`);
  // After 0.5 s both pad 2 (440) and pad 3 (~330) sound: the level is higher than one alone.
  assert.ok(rms(r.left, 0.6 * rate, 0.9 * rate) > rms(r.left, 0.3 * rate, 0.48 * rate) * 1.2, 'pad 3 joins pad 2 rather than cutting it');
});

test('pads have their own envelope and filter', async () => {
  let { song, track, ids } = setup([4000]);
  const slices: Slice[] = [{ start: 0, end: rate, attack: 0.5 }, { start: 0, end: rate, filter: 'lowpass', cutoff: 300, resonance: 0 }, { start: 0, end: rate, filter: 'highpass', cutoff: 300 }];
  song = run(song, { type: 'setSampler', id: track, values: { sample: ids[0], mode: 'chop', slices, attack: 0.001 } }).song;
  song = run(song, { type: 'addRegion', trackId: track, region: { start: 0, length: 3, notes: notes([[padNote, 0, 0.9], [padNote + 1, 1, 0.9], [padNote + 2, 2, 0.9]]) } }).song;
  const r = await renderSong(module, song, { start: 0, end: 3 });
  assert.ok(rms(r.left, 0, 0.05 * rate) < rms(r.left, 0.6 * rate, 0.8 * rate) * 0.2, 'a slow attack on pad 1');
  const low = rms(r.left, rate + 0.2 * rate, rate + 0.8 * rate), high = rms(r.left, 2 * rate + 0.2 * rate, 2 * rate + 0.8 * rate);
  assert.ok(low < high * 0.05, `a 4 kHz tone through a 300 Hz low-pass is nearly gone: ${low} vs ${high}`);
});

test('classic mode plays extra samples on their keys and velocities (layers)', async () => {
  let { song, track, ids } = setup([220, 440, 660]);
  const zones: KeyZone[] = [
    { sample: ids[1], start: 0, end: rate, root: 60, keyLo: 60, keyHi: 71, velLo: 100, velHi: 127 },   // loud notes in this octave
    { sample: ids[2], start: 0, end: rate, root: 72, keyLo: 72, keyHi: 127, velLo: 1, velHi: 127 },    // the octave up
  ];
  song = run(song, { type: 'setSampler', id: track, values: { sample: ids[0], mode: 'classic', root: 60, start: 0, end: rate, zones } }).song;
  song = run(song, { type: 'addRegion', trackId: track, region: { start: 0, length: 3, notes: notes([[60, 0, 0.5, 60], [60, 1, 0.5, 120], [72, 2, 0.5, 60]]) } }).song;
  const r = await renderSong(module, song, { start: 0, end: 3 });
  const at = (b: number) => freq(r.left, b * rate + 2000, b * rate + 18000);
  assert.ok(Math.abs(at(0) - 220) < 4, `a soft C4 plays the main sample: ${at(0)}`);
  assert.ok(Math.abs(at(1) - 440) < 5, `a loud C4 the loud layer: ${at(1)}`);
  assert.ok(Math.abs(at(2) - 660) < 6, `C5 its own sample at its root: ${at(2)}`);
});
