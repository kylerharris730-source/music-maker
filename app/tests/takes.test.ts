// Takes and comping, placing a recording in the song, measuring latency, and WAV files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderSong } from '../src/audio/render.ts';
import { samples, readSampleWav, type SampleAudio } from '../src/audio/samples.ts';
import { beatAtFrame, passesOf, wholePasses, type Anchor } from '../src/audio/anchors.ts';
import { findTestSignal, testSignal } from '../src/audio/latency.ts';
import { convertRate, encodeWav, WavStream } from '../src/audio/wav.ts';
import { regionPart } from '../src/audio/warp.ts';
import { apply, type Command } from '../src/song/commands.ts';
import { tempoStretches } from '../src/song/tempo.ts';
import { clipParts } from '../src/song/takes.ts';
import { audioSound, newSong, parseSong, serializeSong, type Region, type Song } from '../src/song/model.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const rate = 44100;
const tone = (hz: number, seconds: number, level = 0.4): SampleAudio => {
  const x = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < x.length; i++) x[i] = level * Math.sin(2 * Math.PI * hz * i / rate);
  return { channels: [x], frames: x.length };
};
const rms = (x: Float32Array, from: number, to: number) => { let s = 0; const a = Math.round(from), b = Math.round(to); for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
const freq = (x: Float32Array, from: number, to: number) => { let n = 0; const a = Math.round(from), b = Math.round(to); for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return n * rate / (b - a); };

// 60 BPM, so a beat is a second, no limiter, one audio track, and tones of 220, 330, 440 Hz and so on to record.
function start(...seconds: number[]) {
  let song: Song = { ...newSong(), tempo: 60, master: { 'limiter.on': 0 } };
  const run = (c: Command) => { const r = apply(song, c); song = r.song; return r.created!; };
  const track = run({ type: 'addTrack', kind: 'audio', sound: audioSound });
  const ids = seconds.map((s, i) => {
    const file = `take-${i}-${s}.wav`, audio = tone(220 + 110 * i, s);
    samples.set(file, audio);
    return run({ type: 'addSample', sample: { name: `tone ${i}`, file, frames: audio.frames, channels: 1 } });
  });
  return { run, track, ids, get song() { return song; }, get clips(): Region[] { return song.tracks[0].regions; } };
}
const heard = (song: Song, r: Region) => clipParts(song, r).map(p => [+p.start.toFixed(3), +(p.start + p.length).toFixed(3), song.samples.findIndex(s => s.id === p.audio.sample), +p.audio.offset.toFixed(3)]);

test('recording over part of a clip adds a take there, and trims, splits and moves stay in step', () => {
  const s = start(8, 3);
  s.run({ type: 'addRegion', trackId: s.track, region: { start: 0, length: 8, audio: { sample: s.ids[0], offset: 0 } } });
  s.run({ type: 'addTakes', trackId: s.track, sample: s.ids[1], passes: [{ beat: 3, from: 0.5, length: 2 }] });
  assert.equal(s.clips.length, 1);
  assert.equal(s.clips[0].audio!.takes!.length, 2);
  const near = (got: number[][], want: number[][]) => { assert.equal(got.length, want.length, JSON.stringify(got)); got.forEach((g, i) => g.forEach((v, k) => assert.ok(Math.abs(v - want[i][k]) < 0.02, JSON.stringify(got)))); };
  near(heard(s.song, s.clips[0]), [[0, 3, 0, 0], [3, 5, 1, 0.5], [5, 8, 0, 5]]);
  // Moved, then split in the new take: what sounds where is unchanged.
  const id = s.clips[0].id;
  s.run({ type: 'updateRegion', id, props: { start: 2 } });
  s.run({ type: 'splitRegion', id, beat: 6 });
  near(s.clips.flatMap(r => heard(s.song, r)), [[2, 5, 0, 0], [5, 6, 1, 0.5], [6, 7, 1, 1.5], [7, 10, 0, 5]]);
  // And saved and opened again.
  assert.deepEqual(parseSong(serializeSong(s.song)).tracks, s.song.tracks);
});

test('each time round the loop is a take, and the last is heard', () => {
  const s = start(12);
  s.run({ type: 'addTakes', trackId: s.track, sample: s.ids[0], passes: [{ beat: 4, from: 0, length: 4 }, { beat: 4, from: 4, length: 4 }, { beat: 4, from: 8, length: 4 }] });
  assert.equal(s.clips.length, 1);
  const r = s.clips[0], c = r.audio!;
  assert.deepEqual([r.start, r.length, c.takes!.length], [4, 4, 3]);
  assert.deepEqual(heard(s.song, r), [[4, 8, 0, 8]]);
  // Another chosen for the second half, then deleted: the newest left that has audio there takes over.
  s.run({ type: 'compTake', id: r.id, take: c.takes![0].id, from: 6 });
  assert.equal(heard(s.song, s.clips[0]).length, 2);
  assert.ok(Math.abs(heard(s.song, s.clips[0])[1][3] - 2) < 1e-6);
  s.run({ type: 'removeTake', id: r.id, take: c.takes![0].id });
  assert.deepEqual(heard(s.song, s.clips[0]), [[4, 8, 0, 8]]);
  s.run({ type: 'compTake', id: r.id, take: 0, from: 5, to: 6 });
  assert.deepEqual(heard(s.song, s.clips[0]).map(p => p.slice(0, 2)), [[4, 5], [6, 8]]);
});

test('takes cross over without a dip or a click, live and joined into one', async () => {
  const s = start(4, 4);
  s.run({ type: 'addRegion', trackId: s.track, region: { start: 0, length: 4, audio: { sample: s.ids[0], offset: 0 } } });
  s.run({ type: 'addTakes', trackId: s.track, sample: s.ids[1], passes: [{ beat: 0, from: 0, length: 4 }] });
  const id = s.clips[0].id, first = s.clips[0].audio!.takes![0].id;
  s.run({ type: 'compTake', id, take: first, to: 2 });
  const out = await renderSong(module, s.song, { start: 0, end: 4 });
  assert.ok(Math.abs(freq(out.left, 0.5 * rate, 1.5 * rate) - 220) < 3);
  assert.ok(Math.abs(freq(out.left, 2.5 * rate, 3.5 * rate) - 330) < 3);
  const steady = rms(out.left, rate, 1.5 * rate), join = rms(out.left, 2 * rate - 200, 2 * rate + 730);
  assert.ok(join > steady * 0.75 && join < steady * 1.3, `${join} against ${steady}`);
  let jump = 0;
  for (let i = Math.round(1.9 * rate); i < 2.1 * rate; i++) jump = Math.max(jump, Math.abs(out.left[i + 1] - out.left[i]));
  assert.ok(jump < 0.06, `a jump of ${jump}`);
  // Joined for good, it sounds the same.
  const part = regionPart(s.song, s.clips[0])!;
  samples.set('joined.wav', part);
  const sample = s.run({ type: 'addSample', sample: { name: 'joined', file: 'joined.wav', frames: part.frames, channels: 1 } });
  s.run({ type: 'flattenTakes', id, sample });
  assert.equal(s.clips[0].audio!.takes, undefined);
  const flat = await renderSong(module, s.song, { start: 0, end: 4 });
  let off = 0;
  for (let i = 1000; i < 3.9 * rate; i++) off = Math.max(off, Math.abs(flat.left[i] - out.left[i]));
  assert.ok(off < 0.025, `off by ${off}`);
});

const stretches = (song: Song) => tempoStretches(song);
const anchor = (song: Song, frame: number, beat: number, playing = true, countIn = false): Anchor => ({ frame, beat, tempo: song.tempo, tempos: countIn ? null : stretches(song), playing });

test('a recording is placed by the frames it was played at: count-in, loop and stop', () => {
  const song: Song = { ...newSong(), tempo: 120 };
  const beat = rate / 2;
  // A bar's count-in, then beats 0 to 8 twice and a bit, then stopped.
  const log = [anchor(song, 1000, -4, true, true), anchor(song, 1000 + 4 * beat, 0), anchor(song, 1000 + 12 * beat, 0), anchor(song, 1000 + 20 * beat, 0), anchor(song, 1000 + 20.5 * beat, 0.5, false)];
  const list = passesOf(log, 0, 30 * beat, rate, 0);
  assert.deepEqual(list.map(p => [p.beat, +(p.from - 1000 / rate).toFixed(4), +p.length.toFixed(4)]), [[0, 2, 4], [0, 6, 4], [0, 10, 0.25]]);
  assert.equal(wholePasses(list).length, 2, 'the scrap at the end is no take');
  // Straight through from the count-in is one pass, and a punch range cuts both ends.
  const through = [log[0], log[1]];
  assert.equal(passesOf(through, 0, 20 * beat, rate, -4).length, 1);
  const punched = passesOf(through, 0, 20 * beat, rate, 2, 4);
  assert.deepEqual(punched.map(p => [p.beat, +p.length.toFixed(4)]), [[2, 1]]);
  assert.equal(beatAtFrame(log, 1000 + 21 * beat, rate), null);
  assert.ok(Math.abs(beatAtFrame(log, 1000 + 13 * beat, rate)! - 1) < 1e-6);
});

test('the round trip is found in a quiet, noisy, upside-down recording, and not in noise', () => {
  const x = testSignal(), late = 3137, from = 500;
  const y = new Float32Array(from + x.length + 40000);
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let i = 0; i < y.length; i++) y[i] = noise() * 0.01;
  const only = y.slice();
  for (let i = 0; i < x.length; i++) { y[from + late + i] -= x[i] * 0.05; y[from + late + 900 + i] -= x[i] * 0.03; }
  assert.equal(findTestSignal(y, from), from + late);
  assert.equal(findTestSignal(only, from), null);
});

test('a WAV written in pieces is the same file, at every depth', () => {
  const x = tone(441, 0.3).channels[0], y = tone(300, 0.3).channels[0];
  for (const bits of [16, 24, 32] as const) {
    const whole = encodeWav([x, y], rate, bits);
    const s = new WavStream(2, rate, bits), parts: Uint8Array[] = [];
    for (let at = 0; at < x.length; at += 1000) parts.push(s.write([x.subarray(at, at + 1000), y.subarray(at, at + 1000)]));
    assert.deepEqual(Buffer.concat([s.header(), ...parts]), Buffer.from(whole), `${bits}-bit`);
    const back = readSampleWav(whole);
    let off = 0;
    for (let i = 0; i < x.length; i++) off = Math.max(off, Math.abs(back.channels[1][i] - y[i]));
    assert.ok(off <= (bits === 16 ? 6.2e-5 : 2e-7), `${bits}-bit is off by ${off}`);
  }
});

test('48 kHz: a tone keeps its pitch, level and place, and a loop its join', () => {
  const x = tone(1000, 1, 0.5).channels[0], y = convertRate(x, 44100, 48000);
  assert.equal(y.length, 48000);
  let off = 0;
  for (let i = 100; i < 47900; i++) off = Math.max(off, Math.abs(y[i] - 0.5 * Math.sin(2 * Math.PI * 1000 * i / 48000)));
  assert.ok(off < 1e-4, `off by ${off}`);
  const round = convertRate(x, 44100, 48000, true);
  for (const i of [0, 1, 10, 47990, 47999]) assert.ok(Math.abs(round[i] - 0.5 * Math.sin(2 * Math.PI * 1000 * i / 48000)) < 1e-4);
  // Nothing folds back when going down.
  const high = convertRate(tone(23000, 1, 0.5).channels[0].map((_, i) => 0.5 * Math.sin(2 * Math.PI * 23000 * i / 48000)), 48000, 44100);
  assert.ok(rms(high, 1000, 40000) < 0.01);
});
