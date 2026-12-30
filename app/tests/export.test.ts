// Export: offline renders, seamless loops, and the game's WAV format.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDemo } from '../src/song/demo.ts';
import { boostedForGame, gameBoostDb, renderSong, songEnd } from '../src/audio/render.ts';
import { decodeWav, encodeWav, halveRate, halfbandKernel } from '../src/audio/wav.ts';
import { muxM4a } from '../src/audio/m4a.ts';
import { pick } from './library.ts';

const wasm = () => WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));

// The largest jump between neighbouring samples, against the jump at the seam.
function seam(x: Float32Array) {
  let step = 0;
  for (let i = 1; i < x.length; i++) step = Math.max(step, Math.abs(x[i] - x[i - 1]));
  return { step, seam: Math.abs(x[0] - x[x.length - 1]) };
}

test('a seamless loop is exactly the loop long, and its tails wrap onto the start', async () => {
  const song = buildDemo(pick);
  const end = songEnd(song);
  const plain = await renderSong(await wasm(), song, { start: 0, end });
  const loop = await renderSong(await wasm(), song, { start: 0, end, seamless: true });
  const seconds = end * 60 / song.tempo;
  assert.equal(loop.left.length, 2 * Math.round(seconds * 22050));
  assert.ok(plain.left.length > loop.left.length + 44100, 'the plain render keeps its tail');
  // The loop's first second holds the end's tail on top of the start.
  let extra = 0;
  for (let i = 0; i < 44100; i++) extra += Math.abs(loop.left[i] - plain.left[i] / (10 ** (-loop.gainDb / 20)));
  assert.ok(extra > 1, 'nothing wrapped onto the start');
  assert.ok(loop.peakDb <= -1 + 1e-6);
  const s = seam(loop.left);
  assert.ok(s.seam <= s.step, `seam jump ${s.seam} beyond the largest step ${s.step}`);
  console.log(`  loop: ${loop.seconds.toFixed(2)} s, ${loop.integrated.toFixed(1)} LUFS, peak ${loop.peakDb.toFixed(2)} dB, turned down ${(-loop.gainDb).toFixed(2)} dB`);
});

test('game files carry the 1.8x boost, held under the ceiling by the limiter', async () => {
  const song = buildDemo(pick);
  const end = songEnd(song);
  const plain = await renderSong(await wasm(), song, { start: 0, end, seamless: true });
  const loud = await renderSong(await wasm(), boostedForGame(song), { start: 0, end, seamless: true });
  assert.equal(song.master['master.gain'], buildDemo(pick).master['master.gain'], 'the song itself is untouched');
  const gained = loud.integrated - plain.integrated;
  // The limiter takes a little of it back on the loudest peaks.
  assert.ok(gained > gameBoostDb - 1.5 && gained < gameBoostDb + 0.3, `louder by ${gained.toFixed(2)} dB, not about ${gameBoostDb.toFixed(2)}`);
  assert.ok(loud.peakDb <= -1 + 1e-6, `peak ${loud.peakDb.toFixed(2)} dB over the ceiling`);
  console.log(`  boost: ${plain.integrated.toFixed(1)} -> ${loud.integrated.toFixed(1)} LUFS, peak ${loud.peakDb.toFixed(2)} dB`);
});

test('a render is the mix at its full level, whatever the speakers are set to', async () => {
  const song = buildDemo(pick);
  // A mix pushed hard into the limiter sits right under its ceiling.
  const loud = { ...song, master: { ...song.master, 'master.gain': 12 } };
  const r = await renderSong(await wasm(), loud, { start: 64, end: 80 });
  assert.ok(r.peakDb > -1.3 && r.peakDb <= -1 + 1e-6, `peak ${r.peakDb.toFixed(2)} dB, not just under the -1 dB ceiling`);
});

test('halving the rate keeps the loop seamless and removes what 22,050 Hz cannot hold', () => {
  const rate = 44100, n = 44100;
  const x = new Float32Array(n);
  // 1 kHz (kept) plus 15 kHz (must go); both whole cycles in a second, so they loop.
  for (let i = 0; i < n; i++) x[i] = 0.4 * Math.sin(2 * Math.PI * 1000 * i / rate) + 0.4 * Math.sin(2 * Math.PI * 15000 * i / rate);
  const y = halveRate(x, true);
  assert.equal(y.length, n / 2);
  // Compare with a pure 1 kHz tone at 22,050 Hz.
  let err = 0;
  for (let i = 0; i < y.length; i++) err = Math.max(err, Math.abs(y[i] - 0.4 * Math.sin(2 * Math.PI * 1000 * i / 22050)));
  assert.ok(err < 0.002, `error ${err}`);
  const k = halfbandKernel();
  let sum = 0;
  for (const v of k) sum += v;
  assert.ok(Math.abs(sum - 1) < 1e-6);
});

test('WAV files: the game reads stereo 22,050 Hz 16-bit', () => {
  const l = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10) * 0.5);
  const r = Float32Array.from(l, v => -v);
  const bytes = encodeWav([l, r], 22050, 16);
  assert.equal(bytes.length, 44 + 4000);
  const v = new DataView(bytes.buffer);
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 22050);
  assert.equal(v.getUint16(34, true), 16);
  const back = decodeWav(bytes);
  for (let i = 0; i < 1000; i++) assert.ok(Math.abs(back.channels[1][i] - r[i]) < 2 / 32768);
  assert.deepEqual(encodeWav([l, r], 22050), bytes, 'the same audio writes the same file');
  const deep = decodeWav(encodeWav([l, r], 44100, 24));
  assert.equal(deep.bits, 24);
  assert.ok(Math.abs(deep.channels[0][123] - l[123]) < 1e-6);
});

test('the m4a container: boxes in order, the edit list skips the lead-in', () => {
  const frames = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  const m = muxM4a({ rate: 44100, channels: 2, config: new Uint8Array([0x12, 0x10]), frames, skip: 4096, length: 1500, bitrate: 160000 });
  const v = new DataView(m.buffer);
  const type = (at: number) => String.fromCharCode(...m.subarray(at + 4, at + 8));
  assert.equal(type(0), 'ftyp');
  const moovAt = v.getUint32(0);
  assert.equal(type(moovAt), 'moov');
  const mdatAt = moovAt + v.getUint32(moovAt);
  assert.equal(type(mdatAt), 'mdat');
  assert.equal(mdatAt + v.getUint32(mdatAt), m.length);
  const text = String.fromCharCode(...m);
  const stco = text.indexOf('stco');
  assert.equal(v.getUint32(stco + 12), mdatAt + 8, 'chunk offset points at the audio');
  const elst = text.indexOf('elst');
  assert.equal(v.getUint32(elst + 12), 1500);
  assert.equal(v.getUint32(elst + 16), 4096);
});

test('stems add up to the mix without its limiter, all the same length, and folders make one stem', async () => {
  const { renderStems, stemsOf, stemSong } = await import('../src/audio/render.ts');
  let song = buildDemo(pick);
  const end = 8;
  const stems = stemsOf(song, false);
  assert.equal(stems.length, song.tracks.filter(t => !t.mute && t.regions.length).length);
  const module = await wasm();
  const all = { name: 'mix', trackIds: song.tracks.map(t => t.id) };
  const mix = await renderSong(module, stemSong(song, all), { start: 0, end, keepLevel: true });
  const sumL = new Float32Array(mix.left.length), sumR = new Float32Array(mix.left.length);
  const lengths: number[] = [];
  await renderStems(module, song, stems, { start: 0, end }, (_i, r) => {
    lengths.push(r.left.length);
    for (let k = 0; k < r.left.length; k++) { sumL[k] += r.left[k]; sumR[k] += r.right[k]; }
  });
  assert.ok(lengths.every(n => n === mix.left.length), `every stem is the mix's length: ${lengths} vs ${mix.left.length}`);
  let err = 0, peak = 0;
  for (let k = 0; k < mix.left.length; k++) {
    err = Math.max(err, Math.abs(sumL[k] - mix.left[k]), Math.abs(sumR[k] - mix.right[k]));
    peak = Math.max(peak, Math.abs(mix.left[k]));
  }
  assert.ok(peak > 0.05, 'the mix is not silent');
  assert.ok(err < peak * 1e-3, `the stems sum to the mix: off by ${err} at peak ${peak}`);
  // A folder over two tracks: one stem named for it, the rest on their own.
  const [a, b] = song.tracks.filter(t => !t.mute && t.regions.length);
  const { apply } = await import('../src/song/commands.ts');
  song = apply(song, { type: 'addFolder', name: 'Pair', trackIds: [a.id, b.id] }).song;
  const grouped = stemsOf(song, true);
  assert.equal(grouped.length, stems.length - 1);
  assert.deepEqual(grouped.find(s => s.name === 'Pair')?.trackIds, [a.id, b.id]);
  // Floats over full scale survive a 32-bit WAV.
  const back = decodeWav(encodeWav([Float32Array.of(1.5, -2)], 44100, 32));
  assert.deepEqual([...back.channels[0]], [1.5, -2]);
});

test('the engine takes as many tracks as a song can have, and the last one plays', async () => {
  const { apply } = await import('../src/song/commands.ts');
  const { maxTracks, newSong } = await import('../src/song/model.ts');
  const module = await wasm();
  const { engineInstance } = await import('../src/audio/render.ts');
  assert.equal((await engineInstance(module)).mm_max_tracks(), maxTracks, 'engine and app agree');
  assert.ok(maxTracks >= 64);
  let song = newSong();
  for (let i = 0; i < maxTracks; i++) song = apply(song, { type: 'addTrack', sound: pick('E.PIANO 1') }).song;
  assert.throws(() => apply(song, { type: 'addTrack', sound: pick('E.PIANO 1') }), /64 tracks/);
  const last = song.tracks[maxTracks - 1];
  song = apply(song, { type: 'addRegion', trackId: last.id, region: { start: 0, length: 4, notes: [{ pitch: 60, start: 0, length: 2, velocity: 100 }] } }).song;
  const r = await renderSong(module, song, { start: 0, end: 4 });
  let peak = 0;
  for (const x of r.left) peak = Math.max(peak, Math.abs(x));
  assert.ok(peak > 0.01, `track ${maxTracks} is heard: peak ${peak}`);
});
