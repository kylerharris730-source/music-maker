import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderSong } from '../src/audio/render.ts';
import { samples, evenSlices, readSampleWav, wavBytes, type SampleAudio } from '../src/audio/samples.ts';
import { onsets, mainPitch, tempoOf, noteInName } from '../src/audio/sampletools.ts';
import { apply, type Command } from '../src/song/commands.ts';
import { newSong, padNote, samplerSound, audioSound, type Song } from '../src/song/model.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
const rate = 44100;

function run(song: Song, cmd: Command) {
  const r = apply(song, cmd);
  return { song: r.song, id: r.created! };
}

// 1 s of four 0.25 s blocks, each a sine at its own pitch and level, so each slice is recognisable.
function steps(): SampleAudio {
  const x = new Float32Array(rate);
  const hz = [220, 330, 440, 660];
  for (let i = 0; i < rate; i++) { const b = Math.floor(i / (rate / 4)); x[i] = 0.5 * Math.sin(2 * Math.PI * hz[b] * i / rate); }
  return { channels: [x], frames: rate };
}

// Zero crossings per second, upward: the frequency of a plain sine.
function freq(x: Float32Array, from: number, to: number) {
  let n = 0;
  for (let i = from + 1; i < to; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n * rate / (to - from);
}
const rms = (x: Float32Array, from: number, to: number) => { from = Math.round(from); to = Math.round(to); let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return Math.sqrt(s / (to - from)); };

// A 60 BPM song (a beat is a second), with no limiter in the way.
function base(file: string, audio: SampleAudio) {
  samples.set(file, audio);
  let song = { ...newSong(), tempo: 60, master: { 'limiter.on': 0 } };
  const s = run(song, { type: 'addSample', sample: { name: 'steps', file, frames: audio.frames, channels: 1 } });
  return { song: s.song, sample: s.id };
}

test('chop mode: each pad plays its own slice, the whole slice however short the note', async () => {
  let { song, sample } = base('steps-a.wav', steps());
  const t = run(song, { type: 'addTrack', sound: samplerSound, kind: 'sampler' });
  song = t.song;
  song = run(song, { type: 'setSampler', id: t.id, values: { sample, mode: 'chop', slices: evenSlices(0, rate, 4) } }).song;
  // Pad 3 (440 Hz) at beat 0 for a sixteenth; pad 2 (330 Hz) at beat 1.
  song = run(song, { type: 'addRegion', trackId: t.id, region: { start: 0, length: 2, notes: [
    { pitch: padNote + 2, start: 0, length: 0.0625, velocity: 127 },
    { pitch: padNote + 1, start: 1, length: 0.0625, velocity: 127 },
  ] } }).song;
  const r = await renderSong(module, song, { start: 0, end: 2 });
  assert.ok(Math.abs(freq(r.left, 1000, 10000) - 440) < 6, `pad 3 is 440 Hz: ${freq(r.left, 1000, 10000)}`);
  // One-shot: still sounding 0.2 s in, long after the sixteenth ended.
  assert.ok(rms(r.left, 8000, 10000) > 0.2, 'the slice plays on');
  assert.ok(rms(r.left, 12000, 40000) < 0.01, 'and stops at its end');
  assert.ok(Math.abs(freq(r.left, rate + 1000, rate + 10000) - 330) < 6, 'pad 2 is 330 Hz');
});

test('classic mode: the sample is pitched across the keyboard from its root note', async () => {
  let { song, sample } = base('steps-b.wav', steps());
  const t = run(song, { type: 'addTrack', sound: samplerSound, kind: 'sampler' });
  song = t.song;
  song = run(song, { type: 'setSampler', id: t.id, values: { sample, mode: 'classic', start: 0, end: rate / 4, root: 60, loop: true, loopStart: 0, loopEnd: rate / 4 } }).song;
  song = run(song, { type: 'addRegion', trackId: t.id, region: { start: 0, length: 2, notes: [
    { pitch: 72, start: 0, length: 1, velocity: 127 },
  ] } }).song;
  const r = await renderSong(module, song, { start: 0, end: 2 });
  assert.ok(Math.abs(freq(r.left, 2000, 20000) - 440) < 6, `an octave up: ${freq(r.left, 2000, 20000)}`);
  // Looping: still sounding near the end of the held second, beyond the 0.125 s the stretch lasts at double speed.
  assert.ok(rms(r.left, 30000, 40000) > 0.2, 'the loop holds the note');
  assert.ok(rms(r.left, rate + 10000, rate + 20000) < 0.01, 'and it releases after');
});

test('audio regions play their recording at the right time, and from partway in when started late', async () => {
  let { song, sample } = base('steps-c.wav', steps());
  const t = run(song, { type: 'addTrack', sound: audioSound, kind: 'audio' });
  song = t.song;
  // Beat 1 onward, from 0.25 s into the sample (the 330 Hz block), for 2 beats.
  song = run(song, { type: 'addRegion', trackId: t.id, region: { start: 1, length: 2, audio: { sample, offset: 0.25 } } }).song;
  const r = await renderSong(module, song, { start: 0, end: 3 });
  assert.ok(rms(r.left, 0, rate - 200) < 1e-3, 'silent before the region');
  assert.ok(Math.abs(freq(r.left, rate + 500, rate + 10000) - 330) < 6, 'starts at the offset');
  assert.ok(Math.abs(freq(r.left, rate + 12000, rate + 20000) - 440) < 6, 'and runs on through the sample');
  assert.ok(rms(r.left, rate + 0.76 * rate, 3 * rate - 200) < 1e-3, 'silent once the sample runs out');
  // Starting at beat 1.5 lands half a second into the region: 0.75 s into the sample (660 Hz).
  const late = await renderSong(module, song, { start: 1.5, end: 2 });
  assert.ok(Math.abs(freq(late.left, 500, 8000) - 660) < 8, `chased into the clip: ${freq(late.left, 500, 8000)}`);
});

test('samples go through WAV files unchanged, and the hit finder, pitch and tempo finders work', () => {
  const a = steps();
  const back = readSampleWav(wavBytes(a));
  assert.equal(back.frames, a.frames);
  let err = 0;
  for (let i = 0; i < a.frames; i++) err = Math.max(err, Math.abs(back.channels[0][i] - a.channels[0][i]));
  assert.ok(err < 1e-4, `16-bit round trip: ${err}`);

  // Clicks every half second (120 BPM): decaying noise bursts.
  const x = new Float32Array(4 * rate);
  let seed = 1;
  for (let k = 0; k < 8; k++) for (let i = 0; i < 4000; i++) { seed = (seed * 1103515245 + 12345) >>> 0; x[k * rate / 2 + i] = ((seed / 2 ** 32) - 0.5) * Math.exp(-i / 600); }
  const hits = onsets({ channels: [x], frames: x.length });
  assert.equal(hits.length, 8, `eight hits: ${hits.map(h => h.seconds.toFixed(3))}`);
  for (const [k, h] of hits.entries()) assert.ok(Math.abs(h.seconds - k / 2) < 0.012, `hit ${k} at ${h.seconds}`);
  assert.equal(tempoOf(hits, 4), 120);

  const tone = new Float32Array(rate);
  for (let i = 0; i < rate; i++) tone[i] = 0.5 * Math.sin(2 * Math.PI * 261.63 * i / rate);
  const p = mainPitch({ channels: [tone], frames: rate });
  assert.equal(p?.name, 'C4');
});

test('a ringing note with beating strings is one hit, and notes in file names are read', () => {
  // A low note: two strings a little out of tune swell and fade 12 dB twice a second as it dies away over 6 s.
  const n = 6 * rate, x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate, decay = Math.exp(-t / 1.5);
    let v = 0;
    for (let h = 1; h <= 8; h++) v += (Math.sin(2 * Math.PI * 55 * h * t) + 0.6 * Math.sin(2 * Math.PI * (55 * h + 2) * t)) / h;
    x[i] = 0.2 * v * decay * Math.min(1, i / 40);
  }
  assert.equal(onsets({ channels: [x], frames: n }).length, 1);

  assert.equal(noteInName('JHPiano_NoSus_Close_C4_vl2_rr1.wav'), 60);
  assert.equal(noteInName('Mbira6_Normal_MainSpirit_A#4_k1_vl3_rr2.wav'), 70);
  assert.equal(noteInName('Bass Bb2.wav'), 46);
  assert.equal(noteInName('marimba-f#3.aif'), 54);
  assert.equal(noteInName('Snare2_HitNS_v2_rr1_Mid.wav'), null);
  assert.equal(noteInName('drum loop.wav'), null);
  assert.equal(noteInName('cymbal_crash2_f1.wav'), null);   // f1 is forte, not F1
});

test('a render refuses to run while a sample the song plays is not loaded', async () => {
  let { song, sample } = base('steps-unloaded.wav', steps());
  const t = run(song, { type: 'addTrack', sound: samplerSound, kind: 'sampler' });
  song = run(t.song, { type: 'setSampler', id: t.id, values: { sample, mode: 'chop', slices: evenSlices(0, rate, 4) } }).song;
  song = run(song, { type: 'addRegion', trackId: t.id, region: { start: 0, length: 2, notes: [{ pitch: padNote, start: 0, length: 1, velocity: 127 }] } }).song;
  // The song names a file whose audio is not in memory: it would render silent.
  const gone = { ...song, samples: song.samples.map(s => ({ ...s, file: 'never-loaded.wav' })) };
  await assert.rejects(renderSong(module, gone, { start: 0, end: 2 }), /not loaded.*“steps”/);
  const silent = await renderSong(module, gone, { start: 0, end: 2, allowUnloadedSamples: true });
  assert.ok(rms(silent.left, 0, silent.left.length) < 1e-4, 'allowed, it renders silence');
  // A sample nothing plays does not block the render.
  const unused = { ...gone, tracks: gone.tracks.filter(x => x.id !== t.id) };
  await renderSong(module, unused, { start: 0, end: 2 });
});

// 4 s of a steady 440 Hz sine at 0.5.
function tone(): SampleAudio {
  const x = new Float32Array(4 * rate);
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / rate);
  return { channels: [x], frames: x.length };
}

test('audio clips fade in and out over their fade lengths, also when entered partway', async () => {
  let { song, sample } = base('tone-fade.wav', tone());
  const t = run(song, { type: 'addTrack', sound: audioSound, kind: 'audio' });
  song = run(t.song, { type: 'addRegion', trackId: t.id, region: { start: 0, length: 3, audio: { sample, fadeIn: 1, fadeOut: 1 } } }).song;
  const r = await renderSong(module, song, { start: 0, end: 3 });
  // Full level: the steady part between the fades (the track's pan law sets it).
  const full = rms(r.left, rate * 1.2, rate * 1.8);
  assert.ok(full > 0.2, 'it plays');
  assert.ok(rms(r.left, 0, rate / 10) < full * 0.2, 'quiet at the start of the fade in');
  assert.ok(Math.abs(rms(r.left, rate * 0.48, rate * 0.52) / full - Math.sin(Math.PI / 4)) < 0.04, 'equal-power halfway: about 0.71');
  assert.ok(Math.abs(rms(r.left, rate * 1.1, rate * 1.15) / full - 1) < 0.03, 'full between the fades');
  assert.ok(rms(r.left, rate * 2.9, rate * 3) < full * 0.2, 'quiet at the end of the fade out');
  // Entered halfway through the fade in, it carries on from the same point of the curve.
  const late = await renderSong(module, song, { start: 0.5, end: 1 });
  assert.ok(Math.abs(rms(late.left, 200, rate * 0.05) / full - Math.sin(Math.PI / 4)) < 0.08, 'entered partway, at the curve\'s level there');
  // A render cut short keeps the fade out where the region really ends.
  const cut = await renderSong(module, song, { start: 0, end: 2.5 });
  assert.ok(Math.abs(rms(cut.left, rate * 2.4, rate * 2.45) / full - Math.sin(Math.PI / 4 * 1.1)) < 0.12, 'fade out still ends at beat 3');
});

test('overlapping clips on one track crossfade across the overlap', async () => {
  const { compileSong, clipStride } = await import('../src/audio/compile.ts');
  let { song, sample } = base('tone-xfade.wav', tone());
  const t = run(song, { type: 'addTrack', sound: audioSound, kind: 'audio' });
  song = run(t.song, { type: 'addRegion', trackId: t.id, region: { start: 0, length: 2, audio: { sample } } }).song;
  song = run(song, { type: 'addRegion', trackId: t.id, region: { start: 1.5, length: 2, audio: { sample, offset: 1.5 } } }).song;
  const ps = compileSong(song, id => song.tracks.findIndex(x => x.id === id), () => 0);
  const c = Array.from(ps.clips);
  assert.equal(c.length, 2 * clipStride);
  assert.equal(c[8], 0.5, 'the first fades out over the half beat of overlap');
  assert.equal(c[clipStride + 7], 0.5, 'the second fades in over it');
  const r = await renderSong(module, song, { start: 0, end: 3.5 });
  const full = rms(r.left, rate * 0.5, rate * 1.2);
  // Same sine in phase on both: the equal-power curves sum to at most about 1.41, never a dip.
  for (let at = 1.5; at < 2; at += 0.1) {
    const level = rms(r.left, Math.round(at * rate), Math.round((at + 0.05) * rate)) / full;
    assert.ok(level > 0.95 && level < 1.45, `no gap in the crossfade at ${at.toFixed(1)}: ${level.toFixed(2)}`);
  }
});

test('fades stay inside the region when it is shortened, and split keeps the outer fades', () => {
  let { song, sample } = base('tone-fit.wav', tone());
  const t = run(song, { type: 'addTrack', sound: audioSound, kind: 'audio' });
  const r = run(t.song, { type: 'addRegion', trackId: t.id, region: { start: 0, length: 4, audio: { sample, fadeIn: 1, fadeOut: 3 } } });
  song = run(r.song, { type: 'updateRegion', id: r.id, props: { length: 2 } }).song;
  const clip = song.tracks[song.tracks.length - 1].regions[0].audio!;
  assert.equal(clip.fadeIn! + clip.fadeOut!, 2, 'both shrink to fit 2 beats');
  assert.ok(Math.abs(clip.fadeIn! - 0.5) < 1e-9);
  const split = run(song, { type: 'splitRegion', id: r.id, beat: 1 }).song;
  const [left, right] = split.tracks[split.tracks.length - 1].regions;
  assert.equal(left.audio!.fadeOut, undefined, 'the left part loses its fade out');
  assert.equal(right.audio!.fadeIn, undefined, 'the right part loses its fade in');
});
