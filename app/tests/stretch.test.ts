import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderSong } from '../src/audio/render.ts';
import { samples, type SampleAudio } from '../src/audio/samples.ts';
import { stretch } from '../src/audio/stretch.ts';
import { makeWarp } from '../src/audio/warpmake.ts';
import { warpGeometry, warpName, warpPlan } from '../src/audio/warpmap.ts';
import { apply, type Command } from '../src/song/commands.ts';
import { audioSound, clipBeatsAt, clipSourceTime, newSong, type AudioClip, type Song } from '../src/song/model.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const rate = 44100;

const sine = (hz: number, seconds: number, amp = 0.5) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin(2 * Math.PI * hz * i / rate));
function freq(x: Float32Array, from: number, to: number) {
  let n = 0;
  for (let i = from + 1; i < to; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n * rate / (to - from);
}
const rms = (x: Float32Array, from: number, to: number) => { from = Math.round(from); to = Math.round(to); let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return Math.sqrt(s / (to - from)); };
// Short clicks every `every` seconds: a drum loop's hits.
function clicks(seconds: number, every: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * rate));
  for (let t = 0; t < seconds - 1e-9; t += every) {
    const at = Math.round(t * rate);
    for (let i = 0; i < 400 && at + i < x.length; i++) x[at + i] = 0.8 * Math.exp(-i / 60) * Math.sin(i * 0.9);
  }
  return x;
}
// Where the clicks are: rises of the level after a quiet stretch.
function hitsIn(x: Float32Array): number[] {
  const out: number[] = [];
  let quiet = 1e9;
  for (let i = 0; i < x.length; i++) {
    const loud = Math.abs(x[i]) > 0.05;
    if (loud && quiet > 2000) out.push(i / rate);
    quiet = loud ? 0 : quiet + 1;
  }
  return out;
}

test('tones: a held note stretched to twice the length keeps its pitch and level', () => {
  const x = sine(440, 1);
  for (const [map, unmap, frames] of [[(f: number) => f / 2, (f: number) => f * 2, 2 * rate], [(f: number) => f * 1.5, (f: number) => f / 1.5, rate / 1.5]] as const) {
    const [y] = stretch({ channels: [x], outFrames: frames, map, unmap, ratio: 1, mode: 'tones' });
    assert.equal(y.length, Math.round(frames));
    const mid = Math.round(frames / 2);
    assert.ok(Math.abs(freq(y, mid - 8000, mid + 8000) - 440) < 3, `pitch kept: ${freq(y, mid - 8000, mid + 8000)}`);
    assert.ok(Math.abs(rms(y, mid - 8000, mid + 8000) / rms(x, 10000, 30000) - 1) < 0.05, `level kept: ${rms(y, mid - 8000, mid + 8000)}`);
  }
});

test('pitch: up an octave or down a fifth, the same length, and stereo stays apart', () => {
  const left = sine(440, 1), right = sine(330, 1, 0.3);
  for (const mode of ['tones', 'beats'] as const) {
    for (const [semis, factor] of [[12, 2], [-7, 2 ** (-7 / 12)]]) {
      const [l, r] = stretch({ channels: [left, right], outFrames: rate, map: f => f, unmap: f => f, ratio: 2 ** (semis / 12), mode, boundaries: [], hits: [] });
      assert.equal(l.length, rate);
      assert.ok(Math.abs(freq(l, 10000, 34000) - 440 * factor) < 440 * factor * 0.01, `${mode} ${semis}: left ${freq(l, 10000, 34000)}`);
      assert.ok(Math.abs(freq(r, 10000, 34000) - 330 * factor) < 330 * factor * 0.01, `${mode} ${semis}: right ${freq(r, 10000, 34000)}`);
      assert.ok(rms(l, 10000, 34000) > 0.25 && rms(r, 10000, 34000) < 0.27, `${mode} ${semis}: levels ${rms(l, 10000, 34000)} ${rms(r, 10000, 34000)}`);
    }
  }
});

test('beats: a 120 BPM loop played in a 100 BPM song puts each hit on its new beat, still sharp', () => {
  const x = clicks(2, 0.5);   // 4 beats at 120
  const clip: AudioClip = { sample: 1, offset: 0, gainDb: 0, bpm: 120 };
  const plan = warpPlan({ tempo: 100 }, clip, { file: 'loop.wav', frames: x.length }, { start: 0, length: 4 })!;
  const [y] = makeWarp(plan, [x]);
  assert.equal(y.length, warpGeometry(plan).frames);
  assert.ok(Math.abs(y.length / rate - 2.4) < 0.001, 'four beats at 100 BPM');
  const hits = hitsIn(y);
  assert.deepEqual(hits.map(h => Math.round(h * 100) / 100), [0, 0.6, 1.2, 1.8], `hits at ${hits}`);
  // Sharp: the hit reaches full level within a millisecond.
  const at = Math.round(0.6 * rate);
  let peak = 0;
  for (let i = at - 40; i < at + 44; i++) peak = Math.max(peak, Math.abs(y[i]));
  assert.ok(peak > 0.5, `sharp hit: ${peak}`);
});

test('warp markers pin a point of the recording to a beat; clip times follow', () => {
  // Hits at 0, 0.5, 1.1 (late) and 1.5 s; a marker pins 1.1 s to beat 2.
  const x = new Float32Array(2 * rate);
  for (const t of [0, 0.5, 1.1, 1.5]) { const at = Math.round(t * rate); for (let i = 0; i < 400; i++) x[at + i] = 0.8 * Math.exp(-i / 60) * Math.sin(i * 0.9); }
  const clip: AudioClip = { sample: 1, offset: 0, gainDb: 0, bpm: 120, warp: [{ time: 0, beat: 0 }, { time: 1.1, beat: 2 }, { time: 1.5, beat: 3 }] };
  const song = { tempo: 120 };
  assert.ok(Math.abs(clipSourceTime(song, clip, 2, 0) - 1.1) < 1e-9);
  assert.ok(Math.abs(clipBeatsAt(song, clip, 0.55, 0) - 1) < 1e-9, 'halfway to the marker is beat 1');
  const [y] = makeWarp(warpPlan(song, clip, { file: 'late.wav', frames: x.length }, { start: 0, length: 4 })!, [x]);
  const hits = hitsIn(y).map(h => Math.round(h * 100) / 100);
  assert.deepEqual(hits, [0, 0.45, 1, 1.5], `the late hit lands on beat 2 (1.0 s): ${hits}`);
});

function run(song: Song, cmd: Command) { const r = apply(song, cmd); return { song: r.song, id: r.created! }; }

test('a song plays and exports stretched clips; the made version is shared and named by what it was made from', async () => {
  const audio: SampleAudio = { channels: [clicks(2, 0.5)], frames: 2 * rate };
  samples.set('stretch-loop.wav', audio);
  let song: Song = { ...newSong(), tempo: 100, master: { 'limiter.on': 0 } };
  const s = run(song, { type: 'addSample', sample: { name: 'loop', file: 'stretch-loop.wav', frames: audio.frames, channels: 1 } });
  const t = run(s.song, { type: 'addTrack', sound: audioSound, kind: 'audio' });
  // From beat 1 of the clip's grid (0.5 s in), for 1.75 beats, starting at song beat 1.
  song = run(t.song, { type: 'addRegion', trackId: t.id, region: { start: 1, length: 1.75, audio: { sample: s.id, offset: 0.5, bpm: 120 } } }).song;
  const r = await renderSong(module, song, { start: 0, end: 4 });
  const hits = hitsIn(r.left).map(h => Math.round(h * 100) / 100);
  assert.deepEqual(hits, [0.6, 1.2], `hits on beats 1 and 2 at 100 BPM: ${hits}`);
  const clip = song.tracks.find(x => x.id === t.id)!.regions[0].audio!;
  const name = warpName(warpPlan(song, clip, { file: 'stretch-loop.wav', frames: audio.frames }, { start: 0, length: 4 })!);
  assert.ok(samples.has(name), 'the made version is kept under its name');
  assert.notEqual(name, warpName(warpPlan({ tempo: 90 }, clip, { file: 'stretch-loop.wav', frames: audio.frames }, { start: 0, length: 4 })!), 'another tempo needs another');
  // Bad values are kept in range; markers out of order are dropped.
  const odd = apply(song, { type: 'updateRegion', id: song.tracks.find(x => x.id === t.id)!.regions[0].id, props: { audio: { bpm: 9999, pitch: 50, warp: [{ time: 1, beat: 2 }, { time: 0.5, beat: 3 }] } } }).song;
  const a = odd.tracks.find(x => x.id === t.id)!.regions[0].audio!;
  assert.equal(a.bpm, 400);
  assert.equal(a.pitch, 24);
  assert.deepEqual(a.warp, [{ time: 0.5, beat: 3 }]);
});

test('key detection: chords of a key are heard as that key', async () => {
  const { keyOf } = await import('../src/audio/sampletools.ts');
  const hz = (n: number) => 440 * 2 ** ((n - 69) / 12);
  // Two bars each of C, F, G, C (C major) and Am, Dm, E, Am (A minor), as plain sine triads.
  const play = (chords: number[][]) => {
    const x = new Float32Array(chords.length * rate);
    chords.forEach((notes, c) => { for (let i = 0; i < rate; i++) for (const n of notes) x[c * rate + i] += 0.15 * Math.sin(2 * Math.PI * hz(n) * i / rate); });
    return { channels: [x], frames: x.length };
  };
  const major = keyOf(play([[60, 64, 67], [65, 69, 72], [67, 71, 74], [60, 64, 67], [48, 60, 64, 67]]))!;
  assert.equal(major.name, 'C major');
  const minor = keyOf(play([[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64], [45, 57, 60, 64]]))!;
  assert.equal(minor.name, 'A minor');
});

test('tempo: kicks on every beat read as the tempo nearest 120, not half or double', async () => {
  const { guessTempo } = await import('../src/audio/sampletools.ts');
  for (const bpm of [150, 90, 124]) {
    const beat = 60 / bpm, n = Math.round(16 * beat * rate), x = new Float32Array(n);
    for (let t = 0; t < 16; t++) { const at = Math.round(t * beat * rate); for (let i = 0; i < 5000 && at + i < n; i++) x[at + i] += 0.6 * Math.exp(-i / 1500) * Math.sin(2 * Math.PI * (55 + 70 * Math.exp(-i / 700)) * i / rate); }
    const got = guessTempo({ channels: [x], frames: n })!;
    assert.ok(Math.abs(got - bpm) <= 1, `${bpm} BPM read as ${got}`);
  }
});
