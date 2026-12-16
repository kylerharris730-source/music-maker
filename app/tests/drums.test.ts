// The 808 kick presets, played through the WebAssembly engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineImports } from '../src/audio/samples-engine.ts';
import { readFileSync } from 'node:fs';
import { kickPresets, matchingPreset, presetSettings } from '../src/audio/drums.ts';

async function engine() {
  const module = await WebAssembly.compile(readFileSync(new URL('../public/engine.wasm', import.meta.url)));
  const { exports: e } = await WebAssembly.instantiate(module, engineImports) as unknown as { exports: Record<string, any> };
  e._initialize?.();
  e.mm_track_kind(0, 1);
  return e;
}

// Loudness over the first 300 ms, in dB, and how long the kick rings.
function hit(e: Record<string, any>, values: number[]) {
  e.mm_drum_reset(0);
  values.forEach((v, i) => e.mm_drum_set(0, 0, i, v));
  e.mm_panic();
  for (let i = 0; i < 40; i++) e.mm_render(64);
  e.mm_note_on(0, 36, 100);
  let sum = 0, n = 0, last = 0;
  for (let b = 0; b < 2 * 44100 / 64; b++) {
    e.mm_render(64);
    const l = new Float32Array(e.memory.buffer, e.mm_left(), 64);
    for (let i = 0; i < 64; i++, n++) {
      if (n < 0.3 * 44100) sum += l[i] * l[i];
      if (Math.abs(l[i]) > 1e-3) last = n;
    }
  }
  return { db: 10 * Math.log10(sum / (0.3 * 44100)), seconds: last / 44100 };
}

test('kick presets are level-matched and each sounds different', async () => {
  const e = await engine();
  const results = kickPresets.map(p => ({ name: p.name, ...hit(e, p.values) }));
  const ref = results[0].db;
  for (const r of results) assert.ok(Math.abs(r.db - ref) < 2, `${r.name} is ${(r.db - ref).toFixed(1)} dB from the classic kick`);
  const lengths = results.map(r => r.seconds);
  assert.ok(Math.max(...lengths) / Math.min(...lengths) > 3, 'presets should range from short to long');
  const names = new Set(kickPresets.map(p => p.name));
  assert.equal(names.size, kickPresets.length);
  for (const p of kickPresets) {
    assert.equal(p.values.length, 7);
    assert.ok(p.values.every(v => Number.isInteger(v) && v >= 0 && v <= 127));
    assert.ok(p.values[6] <= 6);
  }
});

test('the classic preset is the kit as it starts, and presets are recognised', async () => {
  const e = await engine();
  e.mm_drum_reset(0);
  const defaults = Array.from({ length: 7 }, (_, i) => e.mm_drum_get(0, 0, i));
  assert.deepEqual(kickPresets[0].values, defaults);
  // Applying the classic preset clears every setting.
  assert.ok(Object.values(presetSettings(0, kickPresets[0], i => defaults[i])).every(v => v === null));
  const trap = kickPresets.find(p => p.name === 'Trap 808')!;
  const settings = presetSettings(0, trap, i => defaults[i]);
  const value = (i: number) => settings[`0.${i}`] ?? defaults[i];
  assert.equal(matchingPreset(kickPresets, value), trap);
  assert.equal(matchingPreset(kickPresets, i => (i === 2 ? 1 : value(i))), null);
});
