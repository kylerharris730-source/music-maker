// 0.7: recorded instruments, multisampling, layers for games, and loudness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { apply, CommandError, type Command } from '../src/song/commands.ts';
import { findTrack, newSong, parseSong, samplerSound, serializeSong, type Song } from '../src/song/model.ts';
import { builtInUrl, dropBuiltIns, fitFrames, isBuiltIn, putInstrument, recordedName, recordedSound, type RecordedInstrument } from '../src/audio/instruments.ts';
import { layerInName, layerVelocities, spreadKeys } from '../src/audio/sampletools.ts';
import { integratedLoudness } from '../src/audio/loudness.ts';
import { renderSong, renderStems, stemsOf } from '../src/audio/render.ts';
import { rackSounds } from '../src/audio/racks.ts';
import { samples } from '../src/audio/samples.ts';

const at = (path: string) => new URL(`../public/${path}`, import.meta.url);
const wasm = () => WebAssembly.compile(readFileSync(at('engine.wasm')));
const { instruments } = JSON.parse(readFileSync(at('instruments/index.json'), 'utf8')) as { instruments: RecordedInstrument[] };
// Commands run one after another on a song that changes.
function desk(song: Song = newSong()) {
  const d = { song, run: (c: Command) => { const r = apply(d.song, c); d.song = r.song; return r.created; } };
  return d;
}
const rackSound = (id: string) => { const s = rackSounds.find(x => x.id === id)!; return { name: s.name, source: 'Rack', patch: '', engine: 'clean' as const, trimDb: s.trimDb, rack: s.patch }; };

test('every recorded instrument is whole: its files are there, and every key and velocity plays one recording', () => {
  assert.ok(instruments.length >= 19);
  for (const i of instruments) {
    for (const z of i.zones) {
      const d = desk(), id = d.run({ type: 'addTrack', kind: 'sampler', sound: recordedSound(i) })!;
      if (z === i.zones[0]) {
        putInstrument(d.run, () => d.song, id, i);
        assert.equal(recordedName(findTrack(d.song, id)), i.name);
        assert.ok(d.song.samples.every(isBuiltIn));
        for (const s of d.song.samples) assert.ok(existsSync(at(builtInUrl(s.file)!)), s.file);
        assert.deepEqual(parseSong(serializeSong(d.song)), d.song, i.name);
      }
      assert.ok(z.frames > 1000 && z.keyLo <= z.keyHi && z.velLo <= z.velHi, `${i.name} ${z.file}`);
      if (z.loopEnd) assert.ok(z.loopStart! >= 0 && z.loopEnd > z.loopStart! && z.loopEnd <= z.frames, `${i.name} ${z.file}`);
    }
    const lo = Math.min(...i.zones.map(z => z.keyLo)), hi = Math.max(...i.zones.map(z => z.keyHi));
    for (let k = lo; k <= hi; k++) for (const v of [1, 40, 84, 85, 127])
      assert.equal(i.zones.filter(z => k >= z.keyLo && k <= z.keyHi && v >= z.velLo && v <= z.velHi).length, 1, `${i.name}: key ${k}, velocity ${v}`);
  }
});

test('a song lists an instrument’s recordings once, and lets go of them with the last track that plays them', () => {
  const d = desk(), i = instruments[0];
  const ids = [0, 1].map(() => { const id = d.run({ type: 'addTrack', kind: 'sampler', sound: recordedSound(i) })!; putInstrument(d.run, () => d.song, id, i); return id; });
  assert.equal(d.song.samples.length, i.zones.length);
  d.run({ type: 'removeTrack', id: ids[0] });
  dropBuiltIns(d.run, () => d.song);
  assert.equal(d.song.samples.length, i.zones.length);
  assert.throws(() => d.run({ type: 'removeSample', id: d.song.samples[0].id }), CommandError);
  d.run({ type: 'setTrackKind', id: ids[1], kind: 'instrument', sound: rackSound('rack-soft-pluck') });
  dropBuiltIns(d.run, () => d.song);
  assert.equal(d.song.samples.length, 0);
  assert.equal(findTrack(d.song, ids[1])!.sampler, undefined);
});

test('a recording used by a Space effect stays in the song', () => {
  const d = desk();
  const id = d.run({ type: 'addTrack', sound: rackSound('rack-soft-pluck') })!;
  const sample = d.run({ type: 'addSample', sample: { name: 'Hall', file: 'hall.wav', frames: 5000, channels: 1 } })!;
  d.run({ type: 'setChain', id, chain: ['space'] });
  d.run({ type: 'setTrackParams', id, values: { 'space.sample': sample } });
  assert.throws(() => d.run({ type: 'removeSample', id: sample }), CommandError);
  d.run({ type: 'setChain', id, chain: [] });
  d.run({ type: 'removeSample', id: sample });
});

test('a decoded recording is made exactly as long as the song says', () => {
  const a = { frames: 3, channels: [Float32Array.of(1, 2, 3)] };
  assert.deepEqual([...fitFrames(a, 5).channels[0]], [1, 2, 3, 0, 0]);
  assert.deepEqual([...fitFrames(a, 2).channels[0]], [1, 2]);
  assert.equal(builtInUrl('../../secret.wav'), null);
  assert.equal(builtInUrl('@grand-1~../x.wav'), null);
});

test('a held note loops a zone, and stops when it is let go', async () => {
  const rate = 44100, frames = 22050, wave = Float32Array.from({ length: frames }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 441 * i / rate));
  samples.set('loop-test.wav', { frames, channels: [wave] });
  const d = desk();
  const id = d.run({ type: 'addTrack', kind: 'sampler', sound: samplerSound })!;
  const sample = d.run({ type: 'addSample', sample: { name: 'loop', file: 'loop-test.wav', frames, channels: 1 } })!;
  const zone = { sample, start: 0, end: frames, root: 69, keyLo: 0, keyHi: 127, velLo: 1, velHi: 127 };
  d.run({ type: 'setSampler', id, values: { mode: 'classic', oneShot: false, release: 0.05, zones: [{ ...zone, loopStart: 11025, loopEnd: 22050 }] } });
  d.run({ type: 'setSong', tempo: 120 });
  d.run({ type: 'addRegion', trackId: id, region: { start: 0, length: 8, notes: [{ pitch: 69, start: 0, length: 6, velocity: 100 }] } });
  const m = await wasm(), level = (r: { left: Float32Array }, s: number) => Math.max(...r.left.subarray(s * rate, s * rate + 2000).map(Math.abs));
  const held = await renderSong(m, d.song, { start: 0, end: 8 });
  assert.ok(level(held, 2.5) > 0.5 * level(held, 0.3), 'still sounding two seconds after the recording ends');
  assert.ok(level(held, 3.5) < 1e-3, 'silent after the key is let go');
  d.run({ type: 'setSampler', id, values: { zones: [zone] } });
  assert.ok(level(await renderSong(m, d.song, { start: 0, end: 8 }), 2.5) < 1e-3, 'without a loop it plays once');
});

test('velocity layers come from file names', () => {
  assert.equal(layerInName('Piano_C4_vl2_rr1.wav'), 2);
  assert.equal(layerInName('Harp A3 mf.wav'), 5);
  assert.equal(layerInName('cymbal_crash2_f1.wav'), 6);
  assert.equal(layerInName('Vibes C4 soft.wav'), 2);
  assert.equal(layerInName('Bass velocity 100 C2.wav'), 100);
  assert.equal(layerInName('Marimba C4.wav'), null);
  assert.deepEqual(layerVelocities([{ root: 60, layer: 6 }, { root: 60, layer: 2 }, { root: 64, layer: 6 }, { root: 67, layer: null }]),
    [{ velLo: 65, velHi: 127 }, { velLo: 1, velHi: 64 }, { velLo: 1, velHi: 127 }, { velLo: 1, velHi: 127 }]);
  const z = (root: number) => ({ sample: 1, start: 0, end: 9, root, keyLo: root, keyHi: root, velLo: 1, velHi: 127 });
  assert.deepEqual(spreadKeys([z(60), z(60), z(64)], null).map(x => [x.keyLo, x.keyHi]), [[0, 62], [0, 62], [63, 127]]);
});

test('loudness measures as EBU R128 asks', () => {
  for (const rate of [44100, 48000]) {
    const tone = (db: number, s: number) => Float32Array.from({ length: s * rate }, (_, i) => 10 ** (db / 20) * Math.sin(2 * Math.PI * 1000 * i / rate));
    const x = tone(-23, 20);
    assert.ok(Math.abs(integratedLoudness([x, x], rate) + 23) < 0.1, 'case 1: −23 LUFS');
    // Case 3: quieter stretches at either end are left out.
    const parts = [tone(-36, 10), tone(-23, 60), tone(-36, 10)], y = new Float32Array(80 * rate);
    let k = 0; for (const p of parts) { y.set(p, k); k += p.length; }
    assert.ok(Math.abs(integratedLoudness([y, y], rate) + 23) < 0.1, 'case 3: −23 LUFS');
  }
  assert.equal(integratedLoudness([new Float32Array(100000)], 44100), -Infinity);
});

// A pad that ducks under a pluck, in two folders.
function layered() {
  const d = desk();
  const notes = (pitch: number, length: number) => ({ start: 0, length: 4, notes: [0, 1, 2, 3].filter(b => length < 2 || !b).map(start => ({ pitch, start, length, velocity: 110 })) });
  const pluck = d.run({ type: 'addTrack', name: 'Pluck', sound: rackSound('rack-soft-pluck') })!, pad = d.run({ type: 'addTrack', name: 'Pad', sound: rackSound('rack-frost-pad') })!;
  d.run({ type: 'addRegion', trackId: pluck, region: notes(60, 0.5) });
  d.run({ type: 'addRegion', trackId: pad, region: notes(55, 4) });
  d.run({ type: 'setTrackParams', id: pad, values: { 'comp.on': 1, 'comp.threshold': -50, 'comp.ratio': 12, 'comp.sidechain': pluck } });
  d.run({ type: 'addFolder', name: 'Calm', trackIds: [pad] });
  d.run({ type: 'addFolder', name: 'Danger', trackIds: [pluck] });
  d.run({ type: 'setChain', id: null, chain: ['comp'] });
  d.run({ type: 'setMaster', values: { 'fx.comp.on': 1, 'fx.comp.threshold': -40 } });
  return d.song;
}

test('game layers are loops of one length that add up to the mix, ducking included', async () => {
  const song = layered(), m = await wasm(), stems = stemsOf(song, true);
  assert.deepEqual(stems.map(s => s.name), ['Pluck', 'Pad'].map(n => n === 'Pad' ? 'Calm' : 'Danger'));
  const dry = { ...song, masterChain: undefined, master: { 'limiter.on': 0 } };
  const mix = await renderSong(m, dry, { start: 0, end: 4, seamless: true });
  const l = new Float32Array(mix.left.length);
  const out = await renderStems(m, song, stems, { start: 0, end: 4, seamless: true }, (_i, r) => {
    assert.equal(r.left.length, mix.left.length);
    r.left.forEach((v, k) => { l[k] += v; });
  });
  assert.ok(Math.abs(out.gainDb - mix.gainDb) < 1e-6);
  let err = 0, peak = 0;
  l.forEach((v, k) => { err = Math.max(err, Math.abs(v - mix.left[k])); peak = Math.max(peak, Math.abs(mix.left[k])); });
  assert.ok(peak > 0.02 && err < peak * 2e-3, `off by ${err} at peak ${peak}`);
});
