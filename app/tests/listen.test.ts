import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDemo } from '../src/song/demo.ts';
import { listen } from '../src/claude/listen.ts';
import { decodeWav } from '../src/audio/wav.ts';
import { pick } from './library.ts';

const wasm = WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const decode = (preview: Awaited<ReturnType<typeof listen>>) => decodeWav(Buffer.from(preview.audio.data, 'base64'));

test('listen returns exactly the selected bars and respects the mixer', async () => {
  const song = buildDemo(pick);
  const preview = await listen(await wasm, song, {});
  const mono = decode(preview);
  assert.equal(preview.audio.mimeType, 'audio/wav');
  assert.equal(mono.rate, 22050);
  assert.equal(mono.channels.length, 1);
  assert.ok(Math.abs(mono.channels[0].length - 16 * 60 / song.tempo * mono.rate) <= 1);
  assert.ok(mono.channels[0].some(x => Math.abs(x) > 0.01));
  for (const track of song.tracks) track.mute = true;
  const original = structuredClone(song);
  const options = { start_bar: 5, end_bar: 5, stereo: true };
  const muted = decode(await listen(await wasm, song, options));
  assert.ok(muted.channels.every(c => c.every(x => Math.abs(x) < 0.0001)));
  const isolated = decode(await listen(await wasm, song, options, song.tracks[0].id));
  assert.equal(isolated.rate, 44100);
  assert.equal(isolated.channels.length, 2);
  assert.equal(isolated.channels[0].length, Math.round(4 * 60 / song.tempo * isolated.rate));
  assert.ok(isolated.channels[0].some(x => Math.abs(x) > 0.01));
  assert.deepEqual(song, original);
});

test('listen rejects invalid or excessive ranges before rendering', async () => {
  const song = buildDemo(pick);
  for (const options of [{ start_bar: 0 }, { start_bar: 1.5 }, { start_bar: 5, end_bar: 4 }, { end_bar: 34 }])
    await assert.rejects(listen(await wasm, song, options), /whole bars/);
  await assert.rejects(listen(await wasm, song, { end_bar: 20 }), /30 seconds/);
});
