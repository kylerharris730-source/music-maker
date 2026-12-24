// 0.5's playback: tempo and time-signature changes, bent and instrument
// automation, notes with a chance or repeats, and MIDI outputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSong, noteStride } from '../src/audio/compile.ts';
import { Player, blockFrames, type EngineCalls } from '../src/audio/player.ts';
import { renderSong } from '../src/audio/render.ts';
import { warpGeometry, warpOffset, warpPlan } from '../src/audio/warpmap.ts';
import { exportMidi, importMidi, addMidi } from '../src/song/midi.ts';
import { apply, type Command } from '../src/song/commands.ts';
import { secondsAt, secondsBetween } from '../src/song/tempo.ts';
import { clipBeatToTime, drumSound, newSong, patchToBase64, type AudioClip, type Song } from '../src/song/model.ts';
import { initVoice } from '../src/audio/dx7.ts';
import { oneRegion, run, sound } from './helpers.ts';

const rate = 44100;
const module = new WebAssembly.Module(readFileSync(new URL('../public/engine.wasm', import.meta.url)));

function play(song: Song, seconds: number, from = 0, preRoll = 0, setup: (p: Player) => void = () => {}) {
  const log: { at: number; call: string; args: number[] }[] = [];
  let block = 0;
  const api = new Proxy({}, { get: (_, name: string) => name === 'memory' ? { buffer: new ArrayBuffer(4096) } : name === 'mm_patch_buffer' ? () => 0
    : (...args: number[]) => { log.push({ at: block * blockFrames / rate, call: name, args }); } }) as unknown as EngineCalls;
  const p = new Player(api, rate);
  setup(p);
  p.setSong(compileSong(song, id => song.tracks.findIndex(t => t.id === id)));
  p.play(from, preRoll);
  const clicks: [number, number][] = [], wraps: [number, number][] = [];
  for (; block * blockFrames / rate < seconds; block++) {
    p.block();
    if (p.click) clicks.push([block * blockFrames / rate, p.click]);
    if (p.wrap) wraps.push([block * blockFrames / rate, p.wrap[1]]);
  }
  return { log, clicks, wraps, player: p, notes: log.filter(x => x.call === 'mm_note_on').map(x => x.at) };
}
const close = (a: number[], b: number[], eps = 0.0015) => { assert.equal(a.length, b.length, `${a} | ${b}`); a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < eps, `${i}: ${x} is not ${b[i]}`)); };

const changing: Command = { type: 'setTempoMap', points: [{ beat: 4, bpm: 60 }, { beat: 8, bpm: 180, glide: true }] };

test('notes land on their beats through tempo changes, and the delay is told', () => {
  const { song } = oneRegion([]);
  const s = run({ ...song, tempo: 120, metronome: false }, changing, { type: 'updateRegion', id: song.tracks[0].regions[0].id, props: { length: 12, loopLength: 1 } },
    { type: 'addNotes', regionId: song.tracks[0].regions[0].id, notes: [{ pitch: 60, start: 0, length: 0.5, velocity: 100 }] });
  const { notes, log } = play(s, secondsAt(s, 12) - 0.01);
  close(notes, Array.from({ length: 12 }, (_, b) => secondsAt(s, b)));
  const tempos = log.filter(x => x.call === 'mm_tempo').map(x => x.args[0]);
  assert.deepEqual([tempos[0], tempos[1] < 61, tempos[tempos.length - 1]], [120, true, 180]);
});

test('a loop across a tempo change comes round on time', () => {
  const { song } = oneRegion([{ pitch: 60, start: 3, length: 0.5 }]);
  const s = run({ ...song, tempo: 120, metronome: false }, changing, { type: 'setLoop', on: true, start: 2, end: 6 });
  const pass = secondsBetween(s, 2, 6);
  const { notes } = play(s, pass * 3.9, 2);
  close(notes, [0, 1, 2, 3].map(k => k * pass + secondsBetween(s, 2, 3)), 0.004);
});

test('a count-in holds the tempo and meter it leads up to', () => {
  const { song } = oneRegion([]);
  const s = run({ ...song, tempo: 120, metronome: false }, { type: 'setTempoMap', points: [{ beat: 8, bpm: 60 }] }, { type: 'setSignature', beat: 8, timeSignature: [3, 4] });
  const { clicks, wraps } = play(s, 6, 8, 3);
  close(clicks.map(c => c[0]), [0, 1, 2]);
  assert.deepEqual(clicks.map(c => c[1]), [2, 1, 1]);
  close(wraps.map(w => w[0]), [3]);
  assert.equal(wraps[0][1], 8, 'reports the beat it starts on');
});

test('the metronome follows time signatures', () => {
  const s = run({ ...newSong(), tempo: 120 }, { type: 'setSignature', beat: 4, timeSignature: [3, 4] }, { type: 'setSignature', beat: 7, timeSignature: [6, 8] });
  const { clicks } = play(s, 4.95);
  assert.deepEqual(clicks.map(c => c[1]), [2, 1, 1, 1, 2, 1, 1, 2, 1, 1, 1, 1, 1]);
});

test('chance: rendered the same every time, drawn again live, repeats as one', () => {
  const { song, regionId } = oneRegion([]);
  const s = run({ ...song, tempo: 240, metronome: false }, { type: 'updateRegion', id: regionId, props: { length: 400, loopLength: 1 } },
    { type: 'addNotes', regionId, notes: [{ pitch: 60, start: 0, length: 0.8, velocity: 100, chance: 0.5, ratchet: 4 }] });
  const compiled = compileSong(s, () => 0);
  assert.equal(compiled.notes.length / noteStride, 1600);
  assert.deepEqual(Array.from(compiled.notes.subarray(0, noteStride * 2)).filter((_, i) => i % noteStride < 2).map(x => +x.toFixed(6)), [0, 0.2, 0.2, 0.4]);
  const a = play(s, 100), b = play(s, 100);
  assert.deepEqual(a.notes, b.notes);
  assert.equal(a.notes.length % 4, 0);
  assert.ok(a.notes.length > 640 && a.notes.length < 960, `${a.notes.length / 4} of 400 played`);
  assert.notDeepEqual(play(s, 100, 0, 0, p => { p.live = true; }).notes, a.notes);
});

test('automation reaches the master, a patch, a kit, an envelope and glide', () => {
  let song = newSong();
  const add = (c: Command) => { const r = apply(song, c); song = r.song; return r.created!; };
  const fm = add({ type: 'addTrack', sound: { ...sound, patch: patchToBase64(initVoice()) } });
  const kit = add({ type: 'addTrack', sound: drumSound, kind: 'drums' });
  const smp = add({ type: 'addTrack', sound, kind: 'sampler' });
  const line = (id: number | null, param: string, a: number, b: number) => add({ type: 'setAutomation', id, param, points: [{ beat: 0, value: a }, { beat: 2, value: b }] });
  line(null, 'master.gain', -12, 0); line(fm, 'voice.op1.level', 0, 99); line(fm, 'glide', 0, 50); line(kit, 'kit.0.2', 10, 20); line(smp, 'sampler.release', 100, 1000);
  const { log } = play({ ...song, tempo: 120, metronome: false }, 1.1);
  const of = (call: string) => log.filter(x => x.call === call).map(x => x.args);
  assert.deepEqual(of('mm_master').at(-1), [0, 0]);
  assert.deepEqual(of('mm_drum_set').map(a => a[3]), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.deepEqual(of('mm_glide').at(-1), [0, 50]);
  assert.equal(of('mm_load_patch').length, 100, 'once for each level');
  assert.deepEqual(of('mm_sampler_envelope').at(-1)!.map(x => +x.toFixed(6)), [2, 0.001, 0.3, 1, 1]);
});

test('an FM level that automation raises is heard', async () => {
  const { song, trackId } = oneRegion([{ pitch: 60, start: 0, length: 0.5 }, { pitch: 60, start: 2, length: 0.5 }]);
  const s = run({ ...song, tempo: 120 }, { type: 'setTrackSound', id: trackId, sound: { ...sound, patch: patchToBase64(initVoice()) } },
    { type: 'setAutomation', id: trackId, param: 'voice.op1.level', points: [{ beat: 0, value: 40 }, { beat: 2, value: 99 }] });
  const r = await renderSong(module, s, { start: 0, end: 4 });
  const peak = (from: number, to: number) => r.left.subarray(from * rate, to * rate).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  assert.ok(peak(1, 1.3) > 20 * peak(0, 0.3), `${peak(0, 0.3)} then ${peak(1, 1.3)}`);
});

test('a track on a MIDI output sends its notes there, and sounds here only if asked', () => {
  const { song, trackId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const events: string[] = [];
  const s = run({ ...song, tempo: 120 }, { type: 'updateTrack', id: trackId, props: { midiOut: { port: 'Synth', channel: 3 } } });
  const { notes } = play(s, 1, 0, 0, p => { p.onOutput = (slot, e, a) => events.push(`${slot} ${e} ${a}`); });
  assert.equal(notes.length, 0);
  assert.deepEqual(events.filter(e => /on|off/.test(e)), ['0 on 60', '0 off 60']);
  assert.equal(play(run(s, { type: 'updateTrack', id: trackId, props: { midiOut: { port: 'Synth', channel: 3, local: true } } }), 1).notes.length, 1);
});

test('a render is as long as its tempo changes make it', async () => {
  const { song } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const s = run({ ...song, tempo: 120 }, changing);
  const r = await renderSong(module, s, { start: 0, end: 8, seamless: true });
  assert.ok(Math.abs(r.seconds - secondsAt(s, 8)) < 1e-4, `${r.seconds}`);
});

test('a stretched clip keeps to the beat through a tempo change', () => {
  const s = run({ ...newSong(), tempo: 100 }, { type: 'setTempoMap', points: [{ beat: 6, bpm: 150, glide: true }] });
  const clip: AudioClip = { sample: 1, offset: 0.5, gainDb: 0, bpm: 120 };
  const at = { start: 2, length: 8 };
  const plan = warpPlan(s, clip, { file: 'x.wav', frames: rate * 20 }, at)!;
  const g = warpGeometry(plan), start = warpOffset(plan, clip);
  for (const b of [0, 1.5, 4, 7.9]) {
    const heard = g.map((start + secondsBetween(s, 2, 2 + b)) * rate) / rate;
    assert.ok(Math.abs(heard - clipBeatToTime(clip, 1 + b)) < 1e-6, `beat ${b}: ${heard}`);
    assert.ok(Math.abs(g.unmap(g.map(12345)) - 12345) < 1e-3);
  }
  assert.ok(!warpPlan(s, clip, { file: 'x.wav', frames: rate * 20 }, { start: 8, length: 8 })!.tempoMap, 'one tempo there: the plain version');
});

test('MIDI files keep tempo and time-signature changes', () => {
  const { song } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const s = run({ ...song, tempo: 120 }, { type: 'setTempoMap', points: [{ beat: 8, bpm: 90 }, { beat: 16, bpm: 60 }] }, { type: 'setSignature', beat: 8, timeSignature: [3, 4] });
  const file = importMidi(exportMidi(s));
  assert.deepEqual([file.tempo, file.tempoMap, file.signatures], [120, [{ beat: 8, bpm: 90 }, { beat: 16, bpm: 60 }], s.signatures]);
  let into = newSong();
  addMidi(c => { const r = apply(into, c); into = r.song; return r.created; }, () => into, file, () => sound, drumSound);
  assert.deepEqual([into.tempo, into.tempoMap, into.signatures], [120, s.tempoMap, s.signatures]);
  const part = importMidi(exportMidi(s, { start: 8, end: 20 }));
  assert.deepEqual([part.tempo, part.timeSignature, part.tempoMap], [90, [3, 4], [{ beat: 8, bpm: 60 }]]);
});
