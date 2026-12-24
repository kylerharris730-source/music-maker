import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineImports } from '../src/audio/samples-engine.ts';
import { readFileSync } from 'node:fs';
import { compileSong, noteStride } from '../src/audio/compile.ts';
import { Player, blockFrames, type EngineCalls } from '../src/audio/player.ts';
import { run, oneRegion } from './helpers.ts';
import type { Song } from '../src/song/model.ts';

const rate = 44100;

// Records every engine call with the block it happened before.
function spy() {
  const calls: string[] = [];
  let block = 0;
  const api: EngineCalls = {
    mm_note_on: (s, n, v) => calls.push(`${block} on ${s} ${n} ${v}`),
    mm_note_off: (s, n) => calls.push(`${block} off ${s} ${n}`),
    mm_sustain: (s, d) => calls.push(`${block} sustain ${s} ${d}`),
    mm_pitch_bend: (s, v) => calls.push(`${block} bend ${s} ${v}`),
    mm_mod_wheel: (s, v) => calls.push(`${block} mod ${s} ${v}`),
    mm_param: (s, id, v) => calls.push(`${block} param ${s} ${id} ${+v.toFixed(4)}`),
    mm_tempo: () => {},
    mm_clip_play: (s, k, smp, from, g) => calls.push(`${block} clip ${s} ${k} ${smp} ${from} ${g}`),
    mm_clip_stop: (s, k) => calls.push(`${block} clipstop ${s} ${k}`),
    mm_clip_fade: (s, k, a, b, c, d) => calls.push(`${block} fade ${s} ${k} ${Math.round(a)} ${Math.round(b)} ${Math.round(c)} ${Math.round(d)}`),
  };
  return { api, calls, next: () => block++, get block() { return block; } };
}

function playFor(song: Song, blocks: number, from = 0, preRoll = 0) {
  const s = spy();
  const p = new Player(s.api, rate);
  p.setSong(compileSong(song, () => 0));
  p.play(from, preRoll);
  const clicks: number[] = [], wraps: number[] = [];
  for (let b = 0; b < blocks; b++) {
    p.block();
    if (p.click) clicks.push(b * 10 + p.click);
    if (p.wrap) wraps.push(b);
    s.next();
  }
  return { calls: s.calls.filter(c => !/sustain|bend|mod/.test(c)), all: s.calls, clicks, wraps, player: p };
}

// At 120 BPM a beat is 22050 frames: 344.53 blocks.
const blockOf = (beat: number, tempo = 120) => Math.round(beat * 60 / tempo * rate / blockFrames);

test('notes start and stop on the block nearest their time', () => {
  const { song } = oneRegion([{ pitch: 60, start: 1, length: 0.5 }]);
  const { calls } = playFor({ ...song, tempo: 120 }, 700);
  assert.deepEqual(calls, [`${blockOf(1)} on 0 60 100`, `${blockOf(1.5)} off 0 60`]);
});

test('the loop wraps, lets held notes go, and plays the start again', () => {
  const { song } = oneRegion([{ pitch: 60, start: 0, length: 0.5 }, { pitch: 64, start: 1.5, length: 2 }]);
  const looped = run(song, { type: 'setLoop', on: true, start: 0, end: 2 }, { type: 'setSong', tempo: 120 });
  const { calls, wraps } = playFor(looped, 1500);
  const end = blockOf(2);
  assert.equal(wraps.length, 2);
  // The note at 1.5 is held across the loop end: it is let go there.
  assert.ok(calls.includes(`${end} off 0 64`), calls.join('\n'));
  assert.ok(calls.includes(`${end} on 0 60 100`));
  assert.equal(calls.filter(c => c.endsWith('on 0 60 100')).length, 3);
});

test('the loop wraps every pass, wherever its end falls between blocks', () => {
  // Loop ends at many fractions of a block, at several tempos: every pass must wrap.
  for (const tempo of [97, 110, 120, 133.3]) {
    for (let k = 0; k < 24; k++) {
      const start = 2 + k * 0.013, end = 6 + k * 0.0371;
      const { song } = oneRegion([{ pitch: 60, start: 3, length: 0.5 }]);
      const s = run(song, { type: 'setLoop', on: true, start, end }, { type: 'setSong', tempo });
      const passBlocks = (end - start) * 60 / tempo * rate / blockFrames;
      const blocks = Math.round(passBlocks * 6.5);
      const { wraps, calls } = playFor(s, blocks, start);
      assert.equal(wraps.length, 6, `tempo ${tempo}, loop ${start}-${end}: ${wraps.length} wraps`);
      assert.equal(calls.filter(c => c.includes(' on ')).length, 7);
    }
  }
});

test('switching the loop on past its end jumps back to its start', () => {
  const { song } = oneRegion([{ pitch: 60, start: 0, length: 0.5 }]);
  const s = { ...song, tempo: 120 };
  const sp = spy();
  const p = new Player(sp.api, rate);
  p.setSong(compileSong(s, () => 0));
  p.play(10);
  for (let b = 0; b < 50; b++) { p.block(); sp.next(); }
  p.setSong(compileSong(run(s, { type: 'setLoop', on: true, start: 0, end: 4 }), () => 0));
  p.block();
  assert.ok(p.wrap, 'no jump');
  assert.ok(p.pos < 1);
});

test('a note held across the loop start sounds on every pass', () => {
  const { song } = oneRegion([{ pitch: 48, start: 1.9, length: 3 }]);
  const s = run(song, { type: 'setLoop', on: true, start: 2, end: 4 }, { type: 'setSong', tempo: 120 });
  const { calls } = playFor(s, blockOf(2) * 3 + 5, 2);
  assert.equal(calls.filter(c => c.endsWith('on 0 48 100')).length, 4);
});

test('changing the song while playing neither repeats nor drops notes', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 0.25 }, { pitch: 62, start: 1, length: 0.25 }]);
  const s = spy();
  const p = new Player(s.api, rate);
  p.setSong(compileSong({ ...song, tempo: 120 }, () => 0));
  p.play(0);
  for (let b = 0; b < 100; b++) { p.block(); s.next(); }
  const edited = run({ ...song, tempo: 120 }, { type: 'addNotes', regionId, notes: [{ pitch: 72, start: 2, length: 0.25, velocity: 90 }] });
  p.setSong(compileSong(edited, () => 0));
  for (let b = 0; b < 800; b++) { p.block(); s.next(); }
  assert.deepEqual(s.calls.filter(c => c.includes(' on ')).map(c => c.split(' on ')[1]), ['0 60 100', '0 62 100', '0 72 90']);
});

test('with the metronome off, a loop never clicks, wherever play started', () => {
  const { song } = oneRegion([]);
  const looped = { ...song, tempo: 120, metronome: false, loop: { on: true, start: 0, end: 8 } };
  // Play from beat 6: the loop comes round to 0 twice; no clicks at all.
  const plain = playFor(looped, blockOf(20), 6);
  assert.ok(plain.wraps.length >= 2);
  assert.deepEqual(plain.clicks, []);
  // Recording with a count-in from beat 6: four clicks before it, none after the loop wraps.
  const counted = playFor(looped, blockOf(24), 6, 4);
  assert.ok(counted.wraps.length >= 2);
  assert.equal(counted.clicks.length, 4);
});

test('metronome accents the bar; count-in clicks only before the start', () => {
  const { song } = oneRegion([]);
  const s4 = { ...song, tempo: 120, metronome: true };
  const { clicks } = playFor(s4, blockOf(4) + 2);
  assert.deepEqual(clicks.map(c => c % 10), [2, 1, 1, 1, 2]);
  const counted = playFor({ ...s4, metronome: false }, blockOf(8), 4, 4);
  assert.equal(counted.clicks.length, 4);
  assert.equal(counted.clicks[0] % 10, 2);
});

test('starting mid-song sets the pedal as it would be', () => {
  const { song, regionId } = oneRegion([]);
  const s = run(song, { type: 'setControls', regionId, kind: 'sustain', from: 0, to: 4, points: [{ beat: 1, value: 127 }] });
  const { all } = playFor(s, 1, 2);
  assert.ok(all.includes('0 sustain 0 1'));
});

test('the WebAssembly engine sounds where the player puts a note', async () => {
  const module = await WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
  const { exports } = await WebAssembly.instantiate(module, engineImports) as unknown as { exports: Record<string, any> };
  exports._initialize?.();
  const patch = new Uint8Array(exports.memory.buffer, exports.mm_patch_buffer(), 128);
  const rom = readFileSync(new URL('../../banks/DX7_rom1a.syx', import.meta.url));
  patch.set(rom.subarray(6 + 10 * 128, 6 + 11 * 128));   // E.PIANO 1
  exports.mm_load_patch(3);
  exports.mm_param(3, 2, -1);   // pan hard left
  const { song } = oneRegion([{ pitch: 60, start: 1, length: 1 }]);
  const p = new Player(exports as unknown as EngineCalls, rate);
  p.setSong(compileSong({ ...song, tempo: 120 }, () => 3));
  p.play(0);
  let first = -1, rightPeak = 0;
  for (let b = 0; b < blockOf(2); b++) {
    p.block();
    exports.mm_render(blockFrames);
    const l = new Float32Array(exports.memory.buffer, exports.mm_left(), blockFrames);
    const r = new Float32Array(exports.memory.buffer, exports.mm_right(), blockFrames);
    for (let i = 0; i < blockFrames; i++) {
      if (first < 0 && Math.abs(l[i]) > 1e-4) first = b * blockFrames + i;
      rightPeak = Math.max(rightPeak, Math.abs(r[i]));
    }
  }
  // Beat 1 at 120 BPM is frame 22050; the nearest block starts at 22080; the
  // master's look-ahead delays everything by mm_latency() frames.
  const late = exports.mm_latency();
  assert.equal(late, 64);
  assert.ok(first >= 22050 - 32 + late && first < 22080 + blockFrames + late, `first sound at frame ${first}`);
  assert.ok(rightPeak < 1e-6, 'hard left pan leaks to the right');
});

test('automation draws straight lines, and follows the playhead while stopped', () => {
  const { song, trackId } = oneRegion([]);
  const s = run({ ...song, tempo: 120 }, { type: 'setAutomation', id: trackId, param: 'filter.cutoff', points: [{ beat: 1, value: 200 }, { beat: 3, value: 2200 }] });
  const sp = spy();
  const p = new Player(sp.api, rate);
  p.setSong(compileSong(s, () => 0));
  p.block();                       // stopped at 0: before the first point, its value
  p.locate(2);
  p.block();                       // stopped at 2: halfway along the line
  p.block();                       // unchanged: nothing sent again
  p.play(3);
  p.block();                       // playing from 3: the last point's value
  const id = 9 + 1 * 32 + 2;       // after the 9 mixer controls, slot 1 (the filter), its third setting (cutoff)
  assert.deepEqual(sp.calls.filter(c => c.includes('param')), [`0 param 0 ${id} 200`, `0 param 0 ${id} 1200`, `0 param 0 ${id} 2200`]);
});

test('a lane that is off, or empty, sends nothing', () => {
  const { song, trackId } = oneRegion([]);
  const s = run(song, { type: 'setAutomation', id: trackId, param: 'volume', points: [{ beat: 0, value: -6 }], on: false },
    { type: 'setAutomation', id: trackId, param: 'pan', points: [] });
  assert.deepEqual(compileSong(s, () => 0).automation, []);
});

test('swing delays every second sixteenth and keeps the beat', () => {
  const { song, regionId } = oneRegion([0, 0.25, 0.5, 0.75, 1].map(start => ({ pitch: 36, start, length: 0.1 })));
  const s = run({ ...song, tempo: 120 }, { type: 'updateRegion', id: regionId, props: { quantize: { swing: 1 } } });
  const starts = Array.from(compileSong(s, () => 0).notes).filter((_, i) => i % noteStride === 0);
  // Full swing puts the off-beat sixteenth three quarters of the way through its pair.
  assert.deepEqual(starts.map(x => +x.toFixed(4)), [0, 0.375, 0.5, 0.875, 1]);
});
test('the app and the engine agree on every control and every drum note', async () => {
  const { mixParams, fxTypes, masterParams, maxChain, slotParams } = await import('../src/audio/params.ts');
  const { drumForNote } = await import('../src/audio/drums.ts');
  const module = await WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
  const { exports: e } = await WebAssembly.instantiate(module, engineImports) as unknown as { exports: Record<string, any> };
  e._initialize?.();
  const text = (ptr: number) => { const b = new Uint8Array(e.memory.buffer, ptr); let s = ''; for (let i = 0; b[i]; i++) s += String.fromCharCode(b[i]); return s; };
  assert.equal(e.mm_mix_count(), mixParams.length);
  mixParams.forEach((p, i) => {
    assert.equal(text(e.mm_param_key(i)), p.key);
    assert.ok(Math.abs(e.mm_param_default(i) - p.def) < 1e-6, p.key);
  });
  assert.equal(e.mm_fx_slots(), maxChain);
  assert.equal(e.mm_fx_slot_params(), slotParams);
  assert.equal(e.mm_fx_type_count(), fxTypes.length + 1);
  for (const type of fxTypes) {
    assert.equal(text(e.mm_fx_name(type.code)), type.id);
    assert.equal(e.mm_fx_param_count(type.code), type.params.length, type.id);
    type.params.forEach((p, i) => {
      assert.equal(`${type.id}.${text(e.mm_fx_param_key(type.code, i))}`, p.key);
      assert.ok(Math.abs(e.mm_fx_param_default(type.code, i) - p.def) < 1e-6, p.key);
    });
  }
  assert.equal(e.mm_master_count(), masterParams.length);
  masterParams.forEach((p, i) => {
    assert.equal(text(e.mm_master_key(i)), p.key);
    assert.ok(Math.abs(e.mm_master_default(i) - p.def) < 1e-6, p.key);
  });
  for (let n = 0; n < 128; n++) assert.equal(e.mm_drum_part_for_note(n), drumForNote(n)?.part ?? -1, `note ${n}`);
});
