// 0.7: the modular rack, effects on the whole mix, and tracks waiting for ones
// whose effects take longer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apply, applyAll, CommandError, duplicateTrack, type Command } from '../src/song/commands.ts';
import { newSong, parseSong, serializeSong, type Song } from '../src/song/model.ts';
import { cableEnds, cleanPatch, editPatch, moduleSize, newPatch, rackData, rackTypes, square, tidyPatch, typeOf, type RackPatch } from '../src/audio/rack.ts';
import { rackEffects, rackSounds } from '../src/audio/racks.ts';
import { automatableFor, masterAutomatableFor, masterSpec, masterValue } from '../src/audio/params.ts';
import { instrumentValue } from '../src/audio/instrument.ts';
import { compileSong, laneKind } from '../src/audio/compile.ts';
import { holds, masterTrack, tuneFrames } from '../src/audio/mixsetup.ts';
import { engineInstance, renderSong } from '../src/audio/render.ts';
import { samples, usedSamples } from '../src/audio/samples.ts';

const wasm = () => WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const run = (song: Song, ...cmds: Command[]) => applyAll(song, cmds);
const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
const rackSound = (id: string) => { const s = rackSounds.find(x => x.id === id)!; return { name: s.name, source: 'Rack', patch: '', engine: 'clean' as const, trimDb: s.trimDb, rack: s.patch }; };

// A song of one track playing a rack, with a held note.
function song(id = 'rack-soft-pluck', pitch = 69, length = 2) {
  const t = apply(newSong(), { type: 'addTrack', sound: rackSound(id) });
  return { track: t.created!, song: run(t.song, { type: 'setSong', tempo: 120 }, { type: 'addRegion', trackId: t.created!, region: { start: 0, length: 4, notes: [{ pitch, start: 0, length, velocity: 100 }] } }) };
}

test('the app and the engine agree on every module', async () => {
  const e = await engineInstance(await wasm());
  const text = (ptr: number) => { const b = new Uint8Array(e.memory.buffer, ptr); let s = ''; for (let i = 0; b[i]; i++) s += String.fromCharCode(b[i]); return s; };
  assert.equal(e.mm_rack_type_count(), rackTypes.length + 1);
  rackTypes.forEach((t, i) => {
    assert.equal(t.code, i + 1);
    assert.equal(text(e.mm_rack_type_name(t.code)), t.id);
    assert.equal(e.mm_rack_type_ins(t.code), t.ins.length, t.id);
    if (t.id !== 'out') assert.equal(e.mm_rack_type_outs(t.code), t.outs.length, t.id);
    assert.equal(e.mm_rack_type_params(t.code), t.params.length, t.id);
    t.params.forEach((p, k) => {
      assert.equal(text(e.mm_rack_param_key(t.code, k)), p.key, t.id);
      [p.def, p.min, p.max].forEach((v, what) => assert.ok(Math.abs(e.mm_rack_param_info(t.code, k, what) - v) < 1e-5, `${t.id}.${p.key} ${what}`));
    });
  });
  assert.equal(e.mm_rack_buffer_size(), 2 + 24 * 13 + 64 * 4);
  assert.equal(e.mm_max_tracks(), masterTrack);
  assert.equal(e.mm_tune_latency(), tuneFrames);
});

test('a patch is checked, and says what is wrong with it', () => {
  const p = cleanPatch({ modules: [{ type: 'osc' }, { type: 'osc' }, { id: 'out1', p: { level: 99 } }], cables: ['osc1>out1', 'osc2.out -> out1.in', 'osc1>out1'] }, 'instrument');
  assert.deepEqual(p.modules.map(m => m.id), ['osc1', 'osc2', 'out1']);
  assert.deepEqual(p.cables, ['osc1.out>out1.in', 'osc2.out>out1.in']);
  assert.equal(p.modules[2].p.level, 12, 'a setting stays within its range');
  const bad = (modules: any[], cables: string[], says: RegExp, as: 'instrument' | 'effect' = 'instrument') => assert.throws(() => cleanPatch({ modules, cables }, as), says);
  bad([{ id: 'thing1' }], [], /Types: keys/);
  bad([{ id: 'osc1' }, { id: 'osc1' }], [], /Two modules/);
  bad([{ id: 'osc1', p: { cutoff: 3 } }], [], /osc1 has no setting “cutoff”/);
  bad([{ id: 'osc1' }], ['osc1>out1'], /out1, which is not in the rack/);
  bad([{ id: 'osc1' }, { id: 'out1' }], ['osc1.loud>out1'], /no output “loud”/);
  bad([{ id: 'input1' }], [], /only for a rack used as an effect/);
  bad([{ id: 'keys1' }], [], /only for a rack used as an instrument/, 'effect');
  bad(Array.from({ length: 25 }, () => ({ type: 'osc' })), [], /room for 24/);
  assert.equal(cableEnds('nonsense'), null);
  // The engine gets modules by number, in the order they are kept.
  const d = rackData(p);
  assert.deepEqual([...d.slice(0, 3)], [3, 2, 4]);
  assert.deepEqual([...d.slice(2 + 3 * 13)], [0, 0, 2, 0, 1, 0, 2, 0]);
});

test('editing a patch: set, add, connect, take away', () => {
  let p: RackPatch = newPatch('instrument');
  p = editPatch(p, { add: [{ id: 'lfo1', p: { rate: 2 } }], connect: ['lfo1>filter1.mod2'], set: { filter1: { cutoff: 500 } } }, 'instrument');
  assert.ok(p.cables.includes('lfo1.out>filter1.mod2'));
  p = editPatch(p, { set: { filter1: { cutoff: null } }, remove: ['lfo1'] }, 'instrument');
  assert.deepEqual(p, newPatch('instrument'), 'back as it was, with the removed module’s cable gone');
  assert.throws(() => editPatch(p, { set: { osc9: { wave: 1 } } }, 'instrument'), /No module osc9.*osc1/);
});

test('tidying puts no module on top of another', () => {
  for (const { id, patch } of [...rackSounds, ...rackEffects]) {
    const boxes = tidyPatch(patch).modules.map(m => { const s = moduleSize(typeOf(m.id)!); return { id: m.id, l: m.x, t: m.y, r: m.x + s.w / square, b: m.y + s.h / square }; });
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `${id}: ${a.id} over ${b.id}`)));
    const out = boxes.find(b => b.id === 'out1')!;
    assert.ok(boxes.every(b => b.l <= out.l), `${id}: Out stands last`);
  }
});

test('a rack plays its notes in a song, and a saved song comes back the same', async () => {
  const module = await wasm();
  const s = song('rack-round-sub', 57);
  const a = await renderSong(module, s.song, { start: 0, end: 4 });
  assert.ok(rms(a.left) > 0.02, 'it sounds');
  let ups = 0;
  for (let i = 11025; i < 33075; i++) if (a.left[i - 1] < 0 && a.left[i] >= 0) ups++;
  assert.ok(Math.abs(ups / 0.5 - 220) <= 2, `A3 is 220 Hz, not ${ups / 0.5}`);
  const again = parseSong(serializeSong(s.song));
  assert.deepEqual(again, s.song);
  const b = await renderSong(module, again, { start: 0, end: 4 });
  assert.deepEqual(b.left, a.left);
});

test('a module’s setting can be automated, and its lane goes with the module', async () => {
  const s = song('rack-analog-strings', 48, 4);
  const lane: Command = { type: 'setAutomation', id: s.track, param: 'patch.filter1.cutoff', points: [{ beat: 0, value: 60 }, { beat: 2, value: 60 }, { beat: 2.1, value: 12000 }] };
  const moved = run(s.song, lane);
  const made = compileSong(moved, () => 0).automation[0];
  const at = moved.tracks[0].sound.rack!.modules.findIndex(m => m.id === 'filter1');
  assert.deepEqual([made.kind, made.id, made.sub], [laneKind.patch, at, 1]);
  assert.equal(instrumentValue(moved.tracks[0], 'patch.filter1.cutoff'), 1700);
  assert.ok(automatableFor(moved.tracks[0]).some(p => p.key === 'patch.filter1.cutoff'));
  assert.ok(!automatableFor(moved.tracks[0]).some(p => p.key.startsWith('voice.')), 'no FM settings on a rack');
  const module = await wasm();
  const r = await renderSong(module, moved, { start: 0, end: 4 });
  const bright = (from: number, to: number) => { let d = 0, p = 0; for (let i = from + 1; i < to; i++) { d += (r.left[i] - r.left[i - 1]) ** 2; p += r.left[i] ** 2; } return d / p; };
  assert.ok(bright(70000, 88000) > 4 * bright(20000, 38000), 'it opens as the lane rises');
  assert.throws(() => apply(s.song, { type: 'setAutomation', id: s.track, param: 'patch.osc7.semi', points: [] }), CommandError);
  assert.equal(run(moved, { type: 'setRack', id: s.track, edit: { remove: ['filter1'] } }).tracks[0].automation.length, 0);
  assert.equal(run(moved, { type: 'setTrackSound', id: s.track, sound: { name: 'E. PIANO', source: '', patch: '', engine: 'fm1', trimDb: 0 } }).tracks[0].automation.length, 0);
});

test('every rack effect does something, and a duplicated track keeps its own', async () => {
  const module = await wasm();
  const s = song('rack-soft-pluck', 60);
  const dry = await renderSong(module, s.song, { start: 0, end: 4, maxTail: 0.1 });
  const on: Command[] = [{ type: 'setChain', id: s.track, chain: ['rack'] }, { type: 'setTrackParams', id: s.track, values: { 'rack.on': 1 } }];
  for (const fx of rackEffects) {
    const wet = await renderSong(module, run(s.song, ...on, { type: 'setRack', id: s.track, effect: 'rack', patch: fx.patch }), { start: 0, end: 4, maxTail: 0.1 });
    let diff = 0;
    for (let i = 0; i < 88200; i++) diff += (wet.left[i] - dry.left[i]) ** 2;
    const change = Math.sqrt(diff / 88200) / rms(dry.left);
    assert.ok(change > 0.2 && change < 8, `${fx.name}: ${change.toFixed(2)}`);
    assert.ok(wet.left.every(Number.isFinite), fx.name);
  }
  assert.throws(() => apply(s.song, { type: 'setRack', id: s.track, effect: 'rack', edit: {} }), /No rack effect/);
  const has = run(s.song, ...on, { type: 'setRack', id: s.track, effect: 'rack', patch: rackEffects[1].patch });
  const d = duplicateTrack(has.tracks[0], 1), copy = apply(has, d.add);
  const two = run(copy.song, ...d.rest(copy.created!));
  assert.deepEqual(two.tracks[1].racks, has.tracks[0].racks);
  assert.deepEqual(two.tracks[1].sound.rack, has.tracks[0].sound.rack);
  assert.equal(run(has, { type: 'setChain', id: s.track, chain: ['eq'] }).tracks[0].racks, undefined, 'it goes with its effect');
});

test('effects on the whole mix: live settings, automation, and out again', async () => {
  const module = await wasm();
  const s = song('rack-round-sub', 57);
  const plain = await renderSong(module, s.song, { start: 0, end: 4 });
  let m = run(s.song, { type: 'setChain', id: null, chain: ['eq', 'utility'] }, { type: 'setMaster', values: { 'fx.utility.on': 1, 'fx.utility.gain': -6, 'reverb.decay': 0.5 } });
  assert.deepEqual(m.masterChain, ['eq', 'utility']);
  assert.equal(masterValue(m, 'fx.utility.gain'), -6);
  assert.equal(masterSpec('fx.eq.low').name, 'Low');
  assert.equal(masterSpec('fx.nope.low'), undefined);
  const quiet = await renderSong(module, m, { start: 0, end: 4 });
  assert.ok(Math.abs(20 * Math.log10(rms(quiet.left) / rms(plain.left)) + 6) < 0.05);
  assert.ok(masterAutomatableFor(m).some(p => p.key === 'fx.utility.gain'));
  m = run(m, { type: 'setAutomation', id: null, param: 'fx.utility.gain', points: [{ beat: 0, value: 0 }] });
  const lane = compileSong(m, () => 0).automation[0];
  assert.deepEqual([lane.kind, lane.slot], [laneKind.param, masterTrack]);
  assert.ok(Math.abs(20 * Math.log10(rms((await renderSong(module, m, { start: 0, end: 4 })).left) / rms(plain.left))) < 0.05, 'the lane decides');
  // Taken out, the song is as it was, but for the shared reverb's own setting.
  m = run(m, { type: 'setChain', id: null, chain: [] }, { type: 'setMaster', values: { 'reverb.decay': null } });
  assert.deepEqual(m, { ...s.song, view: m.view });
});

test('a space can take its echo from a recording, which then cannot be removed', async () => {
  const file = 'ir-test01.wav', frames = 22050, ir = new Float32Array(frames);
  ir[0] = 1; ir[11025] = 0.5;                                  // itself, and an echo a quarter second on
  samples.set(file, { channels: [ir], frames });
  const s = song('rack-soft-pluck', 60, 0.25);
  const added = apply(s.song, { type: 'addSample', sample: { name: 'Echo', file, frames, channels: 1 } });
  const m = run(added.song, { type: 'setChain', id: s.track, chain: ['space'] }, { type: 'setTrackParams', id: s.track, values: { 'space.on': 1, 'space.space': 6, 'space.sample': added.created!, 'space.length': 1, 'space.mix': 1, 'space.dry': 0, 'space.lowcut': 20, 'space.highcut': 20000 } });
  assert.deepEqual(usedSamples(m).map(x => x.id), [added.created]);
  assert.throws(() => apply(m, { type: 'removeSample', id: added.created! }), /still used/);
  assert.throws(() => apply(m, { type: 'setTrackParams', id: s.track, values: { 'space.sample': 999 } }), /No sample/);
  const r = await renderSong(await wasm(), m, { start: 0, end: 4 });
  let best = 0, at = 0;
  const first = r.left.findIndex(x => Math.abs(x) > 1e-3);
  for (let lag = 9000; lag < 13000; lag++) { let c = 0; for (let i = 0; i < 3000; i++) c += r.left[first + i] * r.left[first + i + lag]; if (c > best) { best = c; at = lag; } }
  assert.ok(Math.abs(at - 11025) < 3, `the echo comes ${at} samples later`);
});

test('tracks wait for one with pitch correction, so exports stay in time', async () => {
  const module = await wasm();
  const s = song('rack-soft-pluck', 60, 0.25);
  const voice = apply(s.song, { type: 'addTrack', sound: rackSound('rack-round-sub') });
  const tuned = run(voice.song, { type: 'setChain', id: voice.created!, chain: ['tune'] }, { type: 'setTrackParams', id: voice.created!, values: { 'tune.on': 1 } });
  assert.equal(holds(voice.song).total, 0);
  assert.deepEqual([holds(tuned).total, holds(tuned).of.get(s.track), holds(tuned).of.get(voice.created!)], [640, 640, 0]);
  const a = await renderSong(module, voice.song, { start: 0, end: 4, maxTail: 0.5 }), b = await renderSong(module, tuned, { start: 0, end: 4, maxTail: 0.5 });
  let off = 0;
  for (let i = 0; i < 80000; i++) off = Math.max(off, Math.abs(a.left[i] - b.left[i]));
  assert.ok(off < 1e-4, `the other track comes out where it was (${off})`);
  // Through a bus with one of its own, the track waits less by that much.
  const bus = apply(tuned, { type: 'addTrack', sound: rackSound('rack-acid'), kind: 'bus' });
  const both = run(bus.song, { type: 'setChain', id: bus.created!, chain: ['tune'] }, { type: 'setTrackParams', id: bus.created!, values: { 'tune.on': 1 } }, { type: 'setRouting', id: voice.created!, output: bus.created! });
  assert.deepEqual([holds(both).total, holds(both).of.get(s.track), holds(both).of.get(voice.created!)], [1280, 1280, 0]);
});
