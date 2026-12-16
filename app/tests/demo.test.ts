// The demo song, rendered start to finish through the WebAssembly engine as
// the app's audio thread would: every track and effect, the automation, the
// limiter and the loudness meter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineImports } from '../src/audio/samples-engine.ts';
import { readFileSync } from 'node:fs';
import { buildDemo, demoLength } from '../src/song/demo.ts';
import { compileSong } from '../src/audio/compile.ts';
import { Player, blockFrames, type EngineCalls } from '../src/audio/player.ts';
import { loadSong, type EngineExports } from '../src/audio/render.ts';
import { parseSong, serializeSong } from '../src/song/model.ts';
import { pick } from './library.ts';

const rate = 44100;
const pub = new URL('../public/', import.meta.url);

test('the demo song builds, and survives saving and opening', () => {
  const song = buildDemo(pick);
  assert.equal(song.tracks.length, 6);
  assert.equal(song.tracks.find(t => t.kind === 'drums')?.name, 'Drums');
  assert.ok(song.tracks.every(t => t.regions.length > 0));
  assert.equal(song.tracks.flatMap(t => t.automation).length, 3);
  const text = serializeSong(song);
  assert.equal(serializeSong(parseSong(text)), text);
});

test('the demo plays to the end: no clipping, sensible loudness, and much faster than real time', async () => {
  const module = await WebAssembly.compile(readFileSync(new URL('engine.wasm', pub)));
  const { exports: e } = await WebAssembly.instantiate(module, engineImports) as unknown as { exports: Record<string, any> };
  e._initialize?.();
  const song = buildDemo(pick);
  loadSong(e as EngineExports, song);
  const player = new Player(e as unknown as EngineCalls, rate);
  player.setSong(compileSong(song, id => song.tracks.findIndex(t => t.id === id)));
  e.mm_meters_reset();
  player.play(0);
  const frames = Math.ceil((demoLength * 60 / song.tempo + 4) * rate);   // plus 4 s of tails
  const blocks = Math.ceil(frames / blockFrames);
  let peak = 0, nonFinite = 0, quietBlocks = 0;
  const started = performance.now();
  for (let b = 0; b < blocks; b++) {
    player.block();
    e.mm_render(blockFrames);
    const l = new Float32Array(e.memory.buffer, e.mm_left(), blockFrames);
    const r = new Float32Array(e.memory.buffer, e.mm_right(), blockFrames);
    let blockPeak = 0;
    for (let i = 0; i < blockFrames; i++) {
      if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) nonFinite++;
      blockPeak = Math.max(blockPeak, Math.abs(l[i]), Math.abs(r[i]));
    }
    peak = Math.max(peak, blockPeak);
    // Silence in the middle of the song would mean a part went missing.
    if (b * blockFrames < 70 * rate && blockPeak < 1e-4) quietBlocks++;
  }
  const seconds = (performance.now() - started) / 1000;
  const audio = frames / rate;
  const m = new Float32Array(e.memory.buffer, e.mm_meters(), 8);
  const [, , , , , integrated, maxPeak, overs] = m;
  console.log(`  demo: ${audio.toFixed(1)} s rendered in ${seconds.toFixed(2)} s (${(audio / seconds).toFixed(1)}x real time), ` +
    `peak ${maxPeak.toFixed(2)} dBFS, ${integrated.toFixed(1)} LUFS integrated, ${overs} overs`);
  assert.equal(nonFinite, 0);
  assert.ok(peak <= 10 ** (-1 / 20) + 1e-4, `peak ${peak} past the -1 dB ceiling`);
  assert.equal(overs, 0);
  assert.ok(integrated > -24 && integrated < -9, `integrated loudness ${integrated}`);
  assert.ok(quietBlocks < 10, `${quietBlocks} silent blocks inside the song`);
  // The audio thread must keep up with room to spare: Node's WebAssembly is
  // the same V8 as Electron's audio thread.
  assert.ok(audio / seconds > 4, `only ${(audio / seconds).toFixed(1)}x real time`);
});
