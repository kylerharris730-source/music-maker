// Drum kits, the step grid's rows, pad names, and a beat changing kits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { apply, CommandError, type Command } from '../src/song/commands.ts';
import { drumSound, newSampler, newSong, padNote, samplerSound, type Slice, type Song } from '../src/song/model.ts';
import { canStep, drumForNote, drumRows, kitPads, padForName, padName, pitchesTo808, pitchesToKit, stepRows, usesSteps } from '../src/audio/drums.ts';
import { synthKits } from '../src/audio/synthkits.ts';
import { samples } from '../src/audio/samples.ts';
import { renderSong } from '../src/audio/render.ts';

const wasm = WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const run = (song: Song, ...cmds: Command[]) => { const ids: (number | undefined)[] = []; for (const c of cmds) { const r = apply(song, c); song = r.song; ids.push(r.created); } return { song, ids }; };

// Two bars: kick on the beat, snare on 2 and 4, hats in eighths.
const beat = Array.from({ length: 16 }, (_, i) => [
  { pitch: 42, start: i / 2, length: 0.25, velocity: 90 },
  ...(i % 2 === 0 ? [{ pitch: i % 4 === 2 ? 38 : 36, start: i / 2, length: 0.25, velocity: 110 }] : []),
]).flat();

function drumSong(): { song: Song; track: number } {
  const { song, ids } = run(newSong(), { type: 'addTrack', sound: drumSound, kind: 'drums', name: 'Drums' });
  return { song: run(song, { type: 'addRegion', trackId: ids[0]!, region: { start: 0, length: 8, notes: beat } }, { type: 'setMaster', values: { 'limiter.on': 0 } }).song, track: ids[0]! };
}

function withKit(id: string): { song: Song; track: number } {
  const kit = synthKits.find(k => k.id === id)!;
  return songWith(id, kit.hits().map(x => [x]), kit.gainDb);
}

function songWith(id: string, hits: Float32Array[][], gainDb: number): { song: Song; track: number } {
  let { song, track } = drumSong();
  song = run(song, { type: 'setTrackKind', id: track, kind: 'sampler', pitches: pitchesToKit(song.tracks[0]) }).song;
  const slices: Slice[] = hits.map((channels, i) => {
    const x = channels[0];
    const file = `test-${id}-${i}.wav`;
    samples.set(file, { channels, frames: x.length });
    const r = apply(song, { type: 'addSample', sample: { name: kitPads[i], file, frames: x.length, channels: channels.length } });
    song = r.song;
    return { name: kitPads[i], start: 0, end: x.length, sample: r.created! };
  });
  return { song: run(song, { type: 'setSampler', id: track, values: { slices, gainDb, release: 0.03 } }).song, track };
}

const loudness = async (song: Song) => (await renderSong(await wasm, song, { start: 0, end: 8, keepLevel: true }));

test('made kits have 16 clean hits, the same every time, and match the 808 kit for level', async () => {
  const ref = await loudness(drumSong().song);
  for (const k of synthKits) {
    const hits = k.hits(), again = k.hits();
    assert.equal(hits.length, kitPads.length);
    hits.forEach((x, i) => {
      assert.ok(x.every(Number.isFinite), `${k.id} ${kitPads[i]} has bad samples`);
      const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      assert.ok(peak > 0.2 && peak <= 0.96, `${k.id} ${kitPads[i]} peaks at ${peak}`);
      assert.ok(Math.abs(x[x.length - 1]) < 0.001, `${k.id} ${kitPads[i]} ends in a click`);
      assert.ok(Math.abs(x.reduce((s, v) => s + v, 0) / x.length) < 0.02, `${k.id} ${kitPads[i]} is off centre`);
      assert.deepEqual(x, again[i]);
    });
    const r = await loudness(withKit(k.id).song);
    console.log(`  ${k.name}: ${r.integrated.toFixed(1)} LUFS, 808 ${ref.integrated.toFixed(1)}; peak ${r.peakDb.toFixed(1)} dB`);
    assert.ok(Math.abs(r.integrated - ref.integrated) < 1.5, `${k.name} is ${(r.integrated - ref.integrated).toFixed(1)} dB from the 808`);
  }
});

test('a beat keeps its drums when the kit changes, there and back', () => {
  const { song, track } = withKit('house');
  const names = song.tracks[0].regions[0].notes.map(n => kitPads[n.pitch - padNote]);
  assert.deepEqual(names, drumSong().song.tracks[0].regions[0].notes.map(n => drumForNote(n.pitch)!.name));
  const back = run(song, { type: 'setTrackKind', id: track, kind: 'drums', pitches: pitchesTo808(song.tracks[0]) }).song.tracks[0];
  assert.equal(back.kind, 'drums');
  assert.equal(back.sampler, undefined);
  assert.deepEqual(back.regions[0].notes.map(n => [n.start, n.pitch]).sort(), drumSong().song.tracks[0].regions[0].notes.map(n => [n.start, n.pitch]).sort());
  // Every pad of a kit has a drum on the 808.
  for (const p of Object.values(pitchesTo808(song.tracks[0]))) assert.ok(drumForNote(p));
  const { song: s2, ids } = run(newSong(), { type: 'addTrack', sound: samplerSound, kind: 'bus', name: 'B' });
  assert.throws(() => apply(s2, { type: 'setTrackKind', id: ids[0]!, kind: 'drums' }), CommandError);
});

test('pads chopped and named by hand move to the same drums of a kit', () => {
  const { song } = withKit('house');
  const t = { ...song.tracks[0], sampler: { ...newSampler(), slices: [{ start: 0, end: 9, name: 'Open Hi-Hat' }, { start: 0, end: 9 }, { start: 0, end: 9, name: 'kick' }] } };
  assert.equal(padForName('Open Hi-Hat'), 5);
  assert.deepEqual(pitchesToKit(t), { [padNote]: padNote + 5, [padNote + 1]: padNote + 1, [padNote + 2]: padNote });
  assert.equal(pitchesTo808(t)[padNote], 46);
  assert.equal(padForName('whoosh'), null);
});

test('step rows: the 808\'s drums, or the pads with a sound or notes, under their names', () => {
  const { song, track } = withKit('chip');
  assert.equal(stepRows(drumSong().song.tracks[0], [], []).length, drumRows.length);
  const slices: Slice[] = [{ start: 0, end: 500, name: '  Boom  ' }, { start: 0, end: 0 }, { ...song.tracks[0].sampler!.slices[2], name: undefined }];
  const named = run(song, { type: 'setSampler', id: track, values: { slices, sample: song.samples[0].id } }).song;
  const t = named.tracks[0];
  assert.equal(t.sampler!.slices[0].name, 'Boom');
  assert.equal('name' in t.sampler!.slices[2], false);
  assert.deepEqual(stepRows(t, [], named.samples).map(r => r.name), ['Boom', 'Clap']);
  const note = { id: 1, pitch: padNote + 8, start: 0, length: 1, velocity: 100 };
  assert.deepEqual(stepRows(t, [note], named.samples).map(r => r.name), ['Boom', 'Clap', 'Pad 9']);
  assert.equal(stepRows({ ...t, sampler: newSampler() }, [], []).length, 16);
  assert.equal(stepRows({ ...t, sampler: newSampler() }, [note], []).length, 16, 'the first note on an empty sampler keeps every row');
  assert.equal(padName(undefined, 3, []), 'Pad 4');
  // Which editor: a named kit opens in steps, a plain chop in the piano roll, and the choice sticks.
  const plain = { ...t, sampler: { ...t.sampler!, slices: [{ start: 0, end: 500 }] } };
  assert.equal(usesSteps(t, undefined), true);
  assert.equal(usesSteps(plain, undefined), false);
  assert.equal(usesSteps(plain, { [track]: true }), true);
  assert.equal(usesSteps(t, { [track]: false }), false);
  assert.equal(canStep({ ...t, sampler: { ...t.sampler!, mode: 'classic' } }), false);
});

// ---- the recorded kits (public/kits) -------------------------------------------

const kitsUrl = new URL('../public/kits/', import.meta.url);
const recorded = JSON.parse(readFileSync(new URL('index.json', kitsUrl), 'utf8')).kits as { id: string; name: string; hint: string; version: number; gainDb: number; hits: { pad: number; name?: string; file: string }[] }[];

test('recorded kits: every pad has its file, a FLAC at 44.1 kHz of a sensible length', () => {
  assert.equal(recorded.length, 5);
  assert.equal(new Set([...recorded, ...synthKits].map(k => k.id)).size, recorded.length + synthKits.length);
  assert.ok(existsSync(new URL('CREDITS.md', kitsUrl)));
  for (const k of recorded) {
    assert.deepEqual(k.hits.map(x => x.pad), kitPads.map((_, i) => i));
    const names = k.hits.map(x => x.name ?? kitPads[x.pad]);
    assert.equal(new Set(names).size, names.length, `${k.id} names two pads the same`);
    assert.ok(names.every(n => n.length <= 24));
    for (const x of k.hits) {
      const b = readFileSync(new URL(`${k.id}/${x.file}`, kitsUrl));
      assert.equal(b.toString('latin1', 0, 4), 'fLaC');
      const rate = b.readUIntBE(18, 3) >> 4, frames = (b[21] & 15) * 2 ** 32 + b.readUInt32BE(22);
      assert.equal(rate, 44100);
      assert.ok(frames > 0.2 * rate && frames <= 3 * rate, `${k.id} ${x.file}: ${frames / rate} s`);
    }
  }
});

// With the file's own channels: ffmpeg turns mono down 3 dB to make it stereo.
const decode = (file: string) => new Promise<Float32Array[] | null>((done, fail) => execFile('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-'],
  { encoding: 'buffer', maxBuffer: 1 << 26 }, (err, out) => {
    if (err) return (err as NodeJS.ErrnoException).code === 'ENOENT' ? done(null) : fail(err);
    const x = new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length));
    const n = ((readFileSync(file)[20] >> 1) & 7) + 1;
    done(Array.from({ length: n }, (_, c) => x.filter((_v, i) => i % n === c)));
  }));

test('recorded kits start at once, end quietly and match the 808 kit for level (needs ffmpeg)', async t => {
  if (!await decode(fileURLToPath(new URL('rock/01.flac', kitsUrl)))) return t.skip('no ffmpeg here');
  const ref = await loudness(drumSong().song);
  for (const k of recorded) {
    const hits = (await Promise.all(k.hits.map(x => decode(fileURLToPath(new URL(`${k.id}/${x.file}`, kitsUrl)))))) as Float32Array[][];
    hits.forEach(([l], i) => {
      const peak = l.reduce((m, v) => Math.max(m, Math.abs(v)), 0), at = l.findIndex(v => Math.abs(v) > peak * 0.3) / 44.1;
      const name = `${k.id} ${k.hits[i].name ?? kitPads[i]}`;
      if (process.env.VERBOSE) console.log(`    ${name}: ${at.toFixed(1)} ms to the hit, peak ${peak.toFixed(2)}`);
      assert.ok(peak > 0.1 && peak <= 0.97, `${name} peaks at ${peak}`);
      assert.ok(at < (/shaker|cabasa|tamb|flam/i.test(name) ? 150 : 15), `${name} starts ${at.toFixed(1)} ms late`);
      assert.ok(Math.abs(l[l.length - 1]) < 0.002, `${name} ends in a click`);
    });
    const r = await loudness(songWith(k.id, hits, k.gainDb).song);
    console.log(`  ${k.name}: ${r.integrated.toFixed(1)} LUFS, 808 ${ref.integrated.toFixed(1)}; peak ${r.peakDb.toFixed(1)} dB`);
    if (!process.env.VERBOSE) assert.ok(Math.abs(r.integrated - ref.integrated) < 1.5, `${k.name} is ${(r.integrated - ref.integrated).toFixed(1)} dB from the 808`);
  }
});
