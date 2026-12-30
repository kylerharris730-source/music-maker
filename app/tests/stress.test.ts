// Thousands of random edits, sensible and not. Whatever is asked of it, a song
// stays valid: it saves and opens the same, undo has the old one untouched, and
// the player and engine take it. STRESS=<runs> tries more; SEED=<n> repeats one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apply, CommandError, type Command } from '../src/song/commands.ts';
import { audioSound, drumSound, newSong, parseSong, samplerSound, serializeSong, type Song } from '../src/song/model.ts';
import { allTracksValid } from './valid.ts';
import { compileSong } from '../src/audio/compile.ts';
import { fxTypes, trackParams, masterParams } from '../src/audio/params.ts';
import { rackEffects, rackSounds } from '../src/audio/racks.ts';
import { rackTypes } from '../src/audio/rack.ts';
import { renderSong, songEnd } from '../src/audio/render.ts';

function dice(seed: number) {
  const next = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const of = <T>(l: readonly T[]): T => l[int(0, l.length - 1)];
  return { next, int, of, chance: (p: number) => next() < p };
}
type Dice = ReturnType<typeof dice>;

function freeze<T>(x: T): T { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); for (const v of Object.values(x)) freeze(v); } return x; }

// One random command, mostly about things that are there.
export function anyCommand(d: Dice, s: Song): Command {
  const wild = d.chance(0.04);
  const num = (lo: number, hi: number) => wild && d.chance(0.5) ? d.of([-1, 0, 1e9, -1e9, 0.0001, 1.5]) : lo + d.next() * (hi - lo);
  const beat = () => wild ? num(0, 64) : d.int(0, 128) / d.of([1, 2, 4]);
  const len = () => wild ? num(0, 16) : d.int(1, 32) / d.of([1, 2, 4]);
  const id = (l: { id: number }[]) => l.length && !d.chance(0.02) ? d.of(l).id : 99999;
  const tracks = s.tracks, regions = tracks.flatMap(t => t.regions), t = tracks.length ? d.of(tracks) : undefined;
  const track = () => id(tracks), region = () => id(regions);
  const some = <T,>(l: T[]) => l.filter(() => d.chance(0.4)).slice(0, 5);
  const note = () => ({ pitch: d.int(24, 100), start: len() - 0.25, length: len() / 4, velocity: d.int(1, 127), ...(d.chance(0.1) ? { chance: d.next() } : {}), ...(d.chance(0.1) ? { ratchet: d.int(1, 9) } : {}) });
  const chain = t ? t.chain ?? ['eq', 'comp'] : ['eq'];
  const keys = [...trackParams.map(p => p.key), ...fxTypes.flatMap(f => f.params.map(p => p.key))].filter(k => !/sidechain|sample$/.test(k));
  const sound = () => { const r = d.of(rackSounds); return { name: r.name, source: 'Rack', patch: '', engine: 'clean' as const, trimDb: r.trimDb, rack: r.patch }; };
  const makers: (() => Command)[] = [
    () => ({ type: 'setSong', tempo: num(40, 240), title: d.of(['a', '', 'Ünï "x"']) }),
    () => ({ type: 'setSong', timeSignature: d.of([[4, 4], [3, 4], [7, 8], [5, 4]]) as [number, number] }),
    () => { const a = beat(); return { type: 'setLoop', on: d.chance(0.5), start: a, end: a + len() }; },
    () => ({ type: 'addMarker', beat: beat(), name: 'm' }), () => ({ type: 'removeMarker', id: id(s.markers) }), () => ({ type: 'updateMarker', id: id(s.markers), beat: beat() }),
    () => ({ type: 'setTempoMap', points: Array.from({ length: d.int(0, 4) }, () => ({ beat: beat(), bpm: num(40, 240), ...(d.chance(0.4) ? { glide: true } : {}) })) }),
    () => ({ type: 'setSignature', beat: beat(), timeSignature: d.chance(0.3) ? null : d.of([[4, 4], [3, 4], [7, 8]]) as [number, number] }),
    () => ({ type: 'addSection', start: beat(), length: len(), name: 's' }),
    () => ({ type: 'updateSection', id: id(s.sections ?? []), props: { start: beat(), length: len() } }),
    () => ({ type: 'removeSection', id: id(s.sections ?? []), contents: d.chance(0.5) }),
    () => ({ type: 'moveSection', id: id(s.sections ?? []), to: beat() }),
    () => ({ type: 'copySection', id: id(s.sections ?? []), linked: d.chance(0.5), ...(d.chance(0.5) ? { to: beat() } : {}) }),
    () => ({ type: 'insertTime', at: beat(), length: len() }), () => { const a = beat(); return { type: 'removeTime', from: a, to: a + len() / 2 }; },
    () => { const kind = d.of(['instrument', 'instrument', 'drums', 'sampler', 'audio', 'bus'] as const); return { type: 'addTrack', kind, sound: kind === 'drums' ? drumSound : kind === 'sampler' ? samplerSound : kind === 'instrument' ? sound() : audioSound, ...(d.chance(0.3) ? { index: d.int(0, 5) } : {}) }; },
    () => d.chance(0.4) ? { type: 'removeTrack', id: track() } : { type: 'setSong', metronome: d.chance(0.5) },
    () => ({ type: 'moveTrack', id: track(), index: d.int(0, 8), ...(d.chance(0.3) ? { folder: d.chance(0.5) ? null : id(s.folders) } : {}) }),
    () => ({ type: 'addFolder', trackIds: some(tracks).map(x => x.id), name: 'f' }), () => ({ type: 'removeFolder', id: id(s.folders) }),
    () => ({ type: 'updateTrack', id: track(), props: { volumeDb: num(-40, 6), pan: num(-1, 1), mute: d.chance(0.2), solo: d.chance(0.1), mono: d.chance(0.2), glide: d.int(0, 99) } }),
    () => ({ type: 'updateTrack', id: track(), props: { folder: d.chance(0.5) ? null : id(s.folders), color: d.of([null, '#aabbcc']) } }),
    () => ({ type: 'setTrackSound', id: track(), sound: sound() }),
    ...Array.from({ length: 5 }, () => () => {
      const at = t?.kind === 'audio' && s.samples.length ? { audio: { sample: id(s.samples), offset: num(0, 1), gainDb: 0, ...(d.chance(0.3) ? { bpm: num(60, 180) } : {}) } } : { notes: Array.from({ length: d.int(0, 8) }, note) };
      const length = len();
      return { type: 'addRegion', trackId: t?.id ?? 0, region: { start: beat(), length, ...(d.chance(0.3) ? { loopLength: length / 2 } : {}), ...at } } as Command;
    }),
    () => ({ type: 'updateRegion', id: region(), props: { start: beat(), length: len(), ...(d.chance(0.3) ? { loopLength: len() } : {}) } }),
    () => ({ type: 'updateRegion', id: region(), props: { quantize: { grid: d.of([0, 0.25, 0.5]), strength: d.next(), swing: d.next() } } }),
    () => ({ type: 'updateRegion', id: region(), props: { trackId: track() } }),
    () => ({ type: 'moveRegions', automation: d.chance(0.5), moves: some(regions).map(r => ({ id: r.id, start: beat(), ...(d.chance(0.3) ? { trackId: track() } : {}) })) }),
    () => ({ type: 'copyRegions', automation: d.chance(0.5), linked: d.chance(0.5), copies: some(regions).map(r => ({ id: r.id, start: beat() })) }),
    () => ({ type: 'unlinkRegions', ids: some(regions).map(r => r.id) }), () => ({ type: 'mergeRegions', ids: some(t?.regions ?? []).map(r => r.id) }),
    () => ({ type: 'removeRegions', ids: some(regions).slice(0, 2).map(r => r.id) }), () => ({ type: 'splitRegion', id: region(), beat: beat() }),
    () => ({ type: 'addNotes', regionId: region(), notes: [note(), note()] }),
    () => { const r = regions.length ? d.of(regions) : undefined; return { type: 'updateNotes', regionId: r?.id ?? 0, changes: some(r?.notes ?? []).map(n => ({ id: n.id, start: num(0, 8), length: num(0.1, 4), pitch: d.int(0, 127) })) }; },
    () => { const r = regions.length ? d.of(regions) : undefined; return { type: 'removeNotes', regionId: r?.id ?? 0, ids: some(r?.notes ?? []).map(n => n.id) }; },
    () => ({ type: 'setControls', regionId: region(), kind: d.of(['sustain', 'bend', 'mod'] as const), from: 0, to: len(), points: [{ beat: num(0, 2), value: d.int(0, 127) }] }),
    () => ({ type: 'setTrackParams', id: track(), values: Object.fromEntries([1, 2, 3].map(() => [d.of(keys), d.chance(0.1) ? null : num(-20, 100)])) }),
    () => ({ type: 'setTrackParams', id: track(), values: { [d.chance(0.5) ? 'comp.sidechain' : 'gate.sidechain']: track() } }),
    () => ({ type: 'setChain', id: d.chance(0.2) ? null : track(), chain: [...new Set(Array.from({ length: d.int(0, 6) }, () => d.of(fxTypes).id))] }),
    () => ({ type: 'setRack', id: d.chance(0.2) ? null : track(), effect: 'rack', patch: d.of(rackEffects).patch }),
    () => ({ type: 'setRack', id: track(), edit: { add: [{ type: d.of(rackTypes).id }], ...(t?.sound.rack && d.chance(0.5) ? { remove: [d.of(t.sound.rack.modules).id] } : {}) } } as Command),
    () => ({ type: 'setRouting', id: track(), output: d.chance(0.4) ? null : track(), sends: some(tracks).slice(0, 2).map(x => ({ to: x.id })) }),
    () => ({ type: 'setDrum', id: track(), values: { [`${d.int(0, 10)}.${d.int(0, 6)}`]: d.int(0, 99) } }),
    () => ({ type: 'setMaster', values: { [d.of(masterParams).key]: num(-10, 10), 'fx.comp.threshold': num(-60, 0) } }),
    () => ({ type: 'setAutomation', id: d.chance(0.15) ? null : track(), param: d.of(['volume', 'pan', 'eq.low', 'send1', 'glide', 'patch.filter1.cutoff', 'master.gain', 'fx.comp.threshold', `${d.of(chain)}.mix`]), points: Array.from({ length: d.int(0, 4) }, () => ({ beat: beat(), value: num(-10, 10), ...(d.chance(0.3) ? { curve: num(-1, 1) } : {}) })) }),
    () => ({ type: 'removeAutomation', id: track(), param: d.of(['volume', 'pan', 'eq.low']) }),
    () => ({ type: 'addSample', sample: { name: 'x', file: `x${d.int(0, 99)}.wav`, frames: d.int(100, 200000), channels: d.int(1, 2) } }), () => ({ type: 'removeSample', id: id(s.samples) }),
    () => ({ type: 'setSampler', id: track(), values: { mode: d.of(['chop', 'classic'] as const), sample: d.chance(0.2) ? null : id(s.samples), start: num(0, 1000), end: num(0, 90000), root: d.int(0, 127), slices: [{ start: num(0, 100), end: num(100, 9000) }] } }),
    () => ({ type: 'setTrackKind', id: track(), kind: d.of(['drums', 'sampler', 'instrument'] as const), sound: sound() }),
    () => ({ type: 'addTakes', trackId: track(), sample: id(s.samples), passes: [{ beat: beat(), from: 0, length: num(0.1, 3) }] }),
    () => ({ type: 'compTake', id: region(), take: d.int(0, 3), ...(d.chance(0.5) ? { from: beat(), to: beat() } : {}) }), () => ({ type: 'removeTake', id: region(), take: d.int(1, 3) }),
  ];
  return d.of(makers)();
}

const runs = Number(process.env.STRESS ?? 60), steps = 220, only = process.env.SEED;
test('a song survives any edits, right or wrong', async () => {
  const module = await WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
  let done = 0, refused = 0;
  for (let seed = only ? Number(only) : 1; seed <= (only ? Number(only) : runs); seed++) {
    const d = dice(seed);
    let song = freeze(newSong());
    const trail: Command[] = [];
    for (let i = 0; i < steps; i++) {
      const cmd = anyCommand(d, song), where = () => `seed ${seed}, step ${i}: ${JSON.stringify(cmd)}`;
      trail.push(cmd);
      try { song = freeze(apply(song, cmd).song); done++; } catch (err) {
        if (!(err instanceof CommandError)) throw new Error(`${where()}\n${(err as Error).stack}`);
        refused++;
        continue;
      }
      try { allTracksValid(song); } catch (err) { throw new Error(`${where()}\n${(err as Error).message}`); }
      if (i % 10 === 0) assert.deepEqual(parseSong(serializeSong(song)), song, where());
    }
    const c = compileSong(song, id => song.tracks.findIndex(t => t.id === id), () => 0, () => -1) as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(c)) if (v instanceof Float64Array) assert.ok(v.every(x => !Number.isNaN(x)), `seed ${seed}: ${k} has a hole in it`);
    if (seed % 6 === 0 && song.tracks.length && songEnd(song) > 0) {
      const r = await renderSong(module, song, { start: 0, end: 4, allowUnloadedSamples: true, maxTail: 0.5 });
      assert.ok(r.left.every(Number.isFinite) && r.right.every(Number.isFinite) && r.peakDb < 12, `seed ${seed}: the sound breaks (${r.peakDb} dB)`);
    }
  }
  assert.ok(done > refused, `${done} edits taken, ${refused} refused`);
});
