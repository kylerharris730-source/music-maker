// 0.4's mixer: effect chains in any order, buses, sends, sidechains, and how
// they reach the engine and exports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDemo } from '../src/song/demo.ts';
import { apply, applyAll, CommandError, type Command } from '../src/song/commands.ts';
import { audibleTracks, renderOrder, type Song } from '../src/song/model.ts';
import { engineParamId, mixParams, slotParams, trackSpec } from '../src/audio/params.ts';
import { compileSong } from '../src/audio/compile.ts';
import { renderSong, stemSong, stemsOf } from '../src/audio/render.ts';
import { pick } from './library.ts';

const wasm = () => WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const run = (song: Song, ...cmds: Command[]) => applyAll(song, cmds);
const id = (song: Song, name: string) => song.tracks.find(t => t.name === name)!.id;
const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

// The demo with a bus added after its tracks.
function withBus(name = 'Bus'): Song {
  const song = buildDemo(pick);
  return apply(song, { type: 'addTrack', sound: song.tracks[0].sound, kind: 'bus', name }).song;
}

test('a chain takes effects in any order, a second of a type, and drops what leaves it', () => {
  let song = buildDemo(pick);
  const t = song.tracks[0].id;
  song = run(song,
    { type: 'setChain', id: t, chain: ['comp', 'peq', 'eq', 'eq2'] },
    { type: 'setTrackParams', id: t, values: { 'eq2.low': 6, 'eq2.on': 1, 'peq.b3Gain': 4 } },
    { type: 'setAutomation', id: t, param: 'eq2.low', points: [{ beat: 0, value: 3 }] });
  const track = song.tracks[0];
  assert.deepEqual(track.chain, ['comp', 'peq', 'eq', 'eq2']);
  assert.equal(trackSpec('eq2.low').name, 'Low');
  // The engine ids follow the chain: eq2 is slot 3, "low" its third setting.
  assert.equal(engineParamId(track, 'eq2.low'), mixParams.length + 3 * slotParams + 2);
  assert.equal(engineParamId(track, 'filter.cutoff'), undefined, 'the filter is not in this chain');
  assert.ok(compileSong(song, () => 0).automation.some(a => a.id === mixParams.length + 3 * slotParams + 2));
  // Taking eq2 out drops its settings and its lane; the classic chain is stored as nothing.
  song = apply(song, { type: 'setChain', id: t, chain: ['eq', 'filter', 'drive', 'comp', 'chorus', 'phaser', 'delay'] }).song;
  assert.equal(song.tracks[0].chain, undefined);
  assert.equal(song.tracks[0].fx['eq2.low'], undefined);
  assert.ok(!song.tracks[0].automation.some(l => l.param === 'eq2.low'));
  for (const chain of [['nope'], ['eq', 'eq'], ['eq1'], Array.from({ length: 13 }, (_, i) => i ? `eq${i + 1}` : 'eq')])
    assert.throws(() => apply(song, { type: 'setChain', id: t, chain }), CommandError, chain.join());
});

test('routing goes only into buses, never in a loop, and lets go of a deleted track', () => {
  let song = withBus('Drum bus');
  song = apply(song, { type: 'addTrack', sound: song.tracks[0].sound, kind: 'bus', name: 'Return' }).song;
  const [drums, bass, bus, ret] = [id(song, 'Drums'), id(song, 'Bass'), id(song, 'Drum bus'), id(song, 'Return')];
  assert.throws(() => apply(song, { type: 'setRouting', id: drums, output: bass }), /not a bus/);
  assert.throws(() => apply(song, { type: 'setRouting', id: bus, output: bus }), /itself/);
  song = run(song,
    { type: 'setRouting', id: drums, output: bus },
    { type: 'setRouting', id: bus, output: ret },
    { type: 'setRouting', id: bass, sends: [{ to: bus }, { to: ret, pre: true }] },
    { type: 'setTrackParams', id: bass, values: { send1: 0.3, send2: 0.8, 'comp.sidechain': drums } });
  assert.throws(() => apply(song, { type: 'setRouting', id: ret, output: bus }), /already plays into/);
  assert.throws(() => apply(song, { type: 'addRegion', trackId: bus, region: { start: 0, length: 4, notes: [] } }), /bus/);
  // Sources render before their buses; the kick before the bass that ducks under it.
  const order = renderOrder(song);
  const at = (x: number) => order.indexOf(x);
  assert.ok(at(drums) < at(bus) && at(bus) < at(ret) && at(bass) < at(bus) && at(drums) < at(bass));
  // Deleting the drum bus: Drums go back to the master, the Bass's first send
  // goes and the second (with its level) moves up.
  song = apply(song, { type: 'removeTrack', id: bus }).song;
  const b = song.tracks.find(t => t.id === bass)!;
  assert.equal(song.tracks.find(t => t.id === drums)!.output, undefined);
  assert.deepEqual(b.sends, [{ to: ret, pre: true }]);
  assert.equal(b.fx.send1, 0.8);
  assert.equal(b.fx.send2, undefined);
  song = apply(song, { type: 'removeTrack', id: drums }).song;
  assert.equal(song.tracks.find(t => t.id === bass)!.fx['comp.sidechain'], undefined, 'the sidechain lets go');
});

test('solo keeps the buses after a track, and soloing a bus keeps what plays into it', () => {
  let song = withBus();
  const [drums, bass, bus] = [id(song, 'Drums'), id(song, 'Bass'), id(song, 'Bus')];
  song = apply(song, { type: 'setRouting', id: drums, output: bus }).song;
  let heard = audibleTracks(apply(song, { type: 'updateTrack', id: drums, props: { solo: true } }).song);
  assert.ok(heard.has(drums) && heard.has(bus) && !heard.has(bass));
  heard = audibleTracks(apply(song, { type: 'updateTrack', id: bus, props: { solo: true } }).song);
  assert.ok(heard.has(drums) && heard.has(bus) && !heard.has(bass));
});

test('a bus carries what plays into it through its own effects and fader', async () => {
  const module = await wasm();
  let song = withBus();
  const drums = id(song, 'Drums'), bus = id(song, 'Bus');
  // Drums alone, then through a bus 6 dB up by a utility, then through a bus
  // faded out. The shared plate is off: a reverb send, like any send, goes
  // around the bus.
  song = run(song, ...song.tracks.filter(t => t.id !== drums && t.id !== bus).map(t => ({ type: 'updateTrack', id: t.id, props: { mute: true } }) as Command),
    { type: 'setMaster', values: { 'reverb.level': 0, 'limiter.on': 0 } });
  const range = { start: 16, end: 20, keepLevel: true };
  const plain = rms((await renderSong(module, song, range)).left);
  song = run(song, { type: 'setRouting', id: drums, output: bus },
    { type: 'setChain', id: bus, chain: ['utility'] }, { type: 'setTrackParams', id: bus, values: { 'utility.on': 1, 'utility.gain': 6 } });
  const louder = rms((await renderSong(module, song, range)).left);
  song = apply(song, { type: 'updateTrack', id: bus, props: { volumeDb: -60 } }).song;
  const gone = rms((await renderSong(module, song, range)).left);
  assert.ok(plain > 0.01, 'the drums play');
  assert.ok(Math.abs(20 * Math.log10(louder / plain) - 6) < 0.5, `the bus's +6 dB: ${(20 * Math.log10(louder / plain)).toFixed(2)} dB`);
  assert.ok(gone < plain * 1e-3, 'the bus fader silences what plays into it');
  // A stem of the drums keeps the bus, with its +6 dB.
  song = apply(song, { type: 'updateTrack', id: bus, props: { volumeDb: 0 } }).song;
  const stem = stemSong(song, { name: 'Drums', trackIds: [drums] });
  assert.ok(stem.tracks.some(t => t.id === bus));
  assert.ok(!stemsOf(song, false).some(s => s.trackIds.includes(bus)), 'a bus is not a stem of its own');
});

test('a sidechained compressor ducks a track under another, in an export', async () => {
  const module = await wasm();
  let song = buildDemo(pick);
  const drums = id(song, 'Drums'), bass = id(song, 'Bass');
  song = run(song, ...song.tracks.filter(t => t.id !== bass && t.id !== drums).map(t => ({ type: 'updateTrack', id: t.id, props: { mute: true } }) as Command),
    { type: 'updateTrack', id: drums, props: { volumeDb: -60 } });
  const range = { start: 16, end: 24, keepLevel: true };
  const before = rms((await renderSong(module, song, range)).left);
  song = apply(song, { type: 'setTrackParams', id: bass, values: { 'comp.on': 1, 'comp.threshold': -40, 'comp.ratio': 10, 'comp.sidechain': drums } }).song;
  const ducked = rms((await renderSong(module, song, range)).left);
  const db = 20 * Math.log10(ducked / before);
  console.log(`  the bass ducks ${db.toFixed(1)} dB under the (silent) kick`);
  assert.ok(db < -3, `ducked by ${db.toFixed(1)} dB`);
});
