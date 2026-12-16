// DX7 voice fields and .syx files, against the factory banks and the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineImports } from '../src/audio/samples-engine.ts';
import { readFileSync, readdirSync } from 'node:fs';
import * as dx7 from '../src/audio/dx7.ts';

const bankDir = new URL('../public/banks/', import.meta.url);
const banks = readdirSync(bankDir).filter(f => f.endsWith('.syx')).map(f => ({ name: f, bytes: new Uint8Array(readFileSync(new URL(f, bankDir))) }));
const allVoices = banks.flatMap(b => dx7.readSyx(b.bytes).voices);
const fieldKeys = [...dx7.fields.keys()];

test('factory banks read as 32 voices each, with good checksums', () => {
  assert.equal(banks.length, 5);
  for (const b of banks) {
    const c = dx7.readSyx(b.bytes);
    assert.equal(c.kind, 'bank');
    assert.equal(c.voices.length, 32);
    assert.ok(c.checksumOk, b.name);
    assert.deepEqual([...c.voices[0]], [...b.bytes.subarray(6, 134)]);
  }
  assert.equal(dx7.voiceName(dx7.readSyx(banks.find(b => b.name === 'DX7_rom1a.syx')!.bytes).voices[10]), 'E.PIANO 1');
});

test('known fields of E.PIANO 1 read as the DX7 shows them', () => {
  const ep = dx7.readSyx(banks.find(b => b.name === 'DX7_rom1a.syx')!.bytes).voices[10];
  assert.equal(dx7.get(ep, 'algorithm') + 1, 5);
  assert.equal(dx7.get(ep, 'feedback'), 6);
  assert.equal(dx7.get(ep, 'transpose'), 24);
  // OP2 is the 14:1 tine.
  assert.equal(dx7.get(ep, 'op2.coarse'), 14);
  assert.equal(dx7.get(ep, 'op2.fixed'), 0);
});

test('setting one field leaves every other field alone', () => {
  for (const v of allVoices.slice(0, 40)) {
    for (const key of fieldKeys) {
      const f = dx7.fields.get(key)!;
      const want = (dx7.get(v, key) + 1) % (f.max + 1);
      const changed = dx7.set(v, key, want);
      assert.equal(dx7.get(changed, key), want, key);
      for (const other of fieldKeys) if (other !== key) assert.equal(dx7.get(changed, other), dx7.get(v, other), `${key} moved ${other}`);
      assert.deepEqual([...changed.subarray(118)], [...v.subarray(118)]);
    }
  }
});

test('set clamps to the field range', () => {
  const v = dx7.initVoice();
  assert.equal(dx7.get(dx7.set(v, 'op1.level', 140), 'op1.level'), 99);
  assert.equal(dx7.get(dx7.set(v, 'algorithm', -3), 'algorithm'), 0);
  assert.equal(dx7.get(dx7.set(v, 'op3.detune', 20), 'op3.detune'), 14);
});

test('unpacked and packed forms carry the same voice, for all 160 factory sounds', () => {
  assert.equal(allVoices.length, 160);
  for (const v of allVoices) {
    const u = dx7.unpack(v);
    assert.equal(u.length, 155);
    const back = dx7.pack(u);
    for (const key of fieldKeys) assert.equal(dx7.get(back, key), dx7.get(v, key), key);
    assert.equal(dx7.voiceName(back), dx7.voiceName(v));
    assert.deepEqual([...dx7.unpack(back)], [...u]);
  }
});

test('single-voice and bank .syx files round-trip', () => {
  for (const v of allVoices.slice(0, 32)) {
    const file = dx7.voiceSyx(v);
    assert.equal(file.length, 163);
    assert.deepEqual([...file.subarray(0, 6)], [0xf0, 0x43, 0, 0, 1, 0x1b]);
    assert.equal(file[162], 0xf7);
    const c = dx7.readSyx(file);
    assert.equal(c.kind, 'voice');
    assert.ok(c.checksumOk);
    for (const key of fieldKeys) assert.equal(dx7.get(c.voices[0], key), dx7.get(v, key), key);
  }
  const bank = dx7.bankSyx(allVoices.slice(32, 40));
  assert.equal(bank.length, 4104);
  const c = dx7.readSyx(bank);
  assert.ok(c.checksumOk);
  assert.deepEqual([...c.voices[3]], [...allVoices[35]]);
  assert.equal(dx7.voiceName(c.voices[20]), 'INIT VOICE');
  // A factory bank written back out is the same file.
  const rom = banks.find(b => b.name === 'DX7_rom1a.syx')!.bytes;
  assert.deepEqual([...dx7.bankSyx(dx7.readSyx(rom).voices)].slice(6, 4103), [...rom.subarray(6, 4103)]);
});

test('a file that is not a DX7 voice is refused', () => {
  assert.throws(() => dx7.readSyx(new Uint8Array([1, 2, 3])), /not a DX7/);
  assert.throws(() => dx7.readSyx(Uint8Array.from([0xf0, 0x43, 0, 0x09, 0x20, 0x00, 1, 2])), /not a DX7/);
});

test('the engine: switched-off operators are silent, from the next note', async () => {
  const module = await WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
  const { exports: e } = await WebAssembly.instantiate(module, engineImports) as unknown as { exports: Record<string, any> };
  e._initialize?.();
  e.mm_master(7, 0);   // limiter off: compare raw levels
  const ep = dx7.readSyx(banks.find(b => b.name === 'DX7_rom1a.syx')!.bytes).voices[10];
  new Uint8Array(e.memory.buffer, e.mm_patch_buffer(), 128).set(ep);
  e.mm_load_patch(0);
  const peak = () => {
    e.mm_note_on(0, 60, 100);
    let p = 0;
    for (let b = 0; b < 40; b++) {
      e.mm_render(128);
      const l = new Float32Array(e.memory.buffer, e.mm_left(), 128);
      for (const x of l) p = Math.max(p, Math.abs(x));
    }
    e.mm_note_off(0, 60);
    for (let b = 0; b < 600; b++) e.mm_render(128);
    return p;
  };
  const all = peak();
  assert.ok(all > 0.01, `all operators: ${all}`);
  e.mm_op_mask(0, 0);
  assert.equal(peak(), 0);
  // E.PIANO 1 is algorithm 5: OP1, OP3 and OP5 are heard. OP1 alone still sounds.
  e.mm_op_mask(0, 1 << 5);
  const op1 = peak();
  assert.ok(op1 > 0.001 && op1 < all, `OP1 alone: ${op1}`);
  // The mask stays when a new patch loads.
  e.mm_load_patch(0);
  assert.ok(Math.abs(peak() - op1) < 1e-6);
});
