// Sets the level of the rack sounds (app/src/audio/racks.ts) as
// build-library.mjs does for the FM ones: the loudest moment of a triad at
// -21 dBFS. Prints what each sounds like in numbers. Run after changing one:
// node scripts/measure-racks.mjs [--write]
import { readFileSync, writeFileSync } from 'node:fs';
import { rackSounds } from '../app/src/audio/racks.ts';
import { rackData } from '../app/src/audio/rack.ts';

const file = new URL('../app/src/audio/racks.ts', import.meta.url);
const module = await WebAssembly.compile(readFileSync(new URL('../app/public/engine.wasm', import.meta.url)));
const imports = { env: { emscripten_notify_memory_growth: () => {} } };
const target = -21;
const wants = {};
for (const s of rackSounds) {
  const e = (await WebAssembly.instantiate(module, imports)).exports;
  e._initialize?.();
  e.mm_master(7, 0);          // limiter off
  e.mm_volume(1);
  e.mm_track_kind(0, 4);
  new Float32Array(e.memory.buffer, e.mm_rack_buffer(), rackData(s.patch).length).set(rackData(s.patch));
  e.mm_rack_load(0, -1);
  // A bass is played low, one note at a time.
  const notes = s.category === 'Bass' ? [36] : s.patch.modules.some(m => m.id.startsWith('keys') && m.p.mode) ? [67] : [60, 64, 67];
  const heard = [];
  let loudest = 0, sum = 0, n = 0;
  const run = (seconds, count) => {
    for (let i = 0; i < seconds * 44100 / 128; i++) {
      e.mm_render(128);
      const l = new Float32Array(e.memory.buffer, e.mm_left(), 128), r = new Float32Array(e.memory.buffer, e.mm_right(), 128);
      for (let k = 0; k < 128; k++) { const m = (l[k] + r[k]) / 2; sum += m * m; heard.push(m); }
      if (++n % 34 === 0) { if (count) loudest = Math.max(loudest, Math.sqrt(sum / (34 * 128))); sum = 0; }
    }
  };
  for (const k of notes) e.mm_note_on(0, k, 100);
  run(3, true);
  for (const k of notes) e.mm_note_off(0, k);
  run(4, false);
  const db = x => x > 0 ? 20 * Math.log10(x) : -120;
  const end = Math.sqrt(heard.slice(-4410).reduce((a, x) => a + x * x, 0) / 4410);
  // Brightness: how fast it changes against how big it is.
  let d = 0, p = 0;
  for (let i = 1; i < 88200; i++) { d += (heard[i] - heard[i - 1]) ** 2; p += heard[i] ** 2; }
  wants[s.id] = Math.max(-20, Math.min(20, Math.round((target - db(loudest)) * 10) / 10));
  console.log(s.name.padEnd(20), `loud ${db(loudest).toFixed(1)}`.padEnd(13), `peak ${db(heard.reduce((a, x) => Math.max(a, Math.abs(x)), 0)).toFixed(1)}`.padEnd(12),
    `after 4 s ${db(end).toFixed(0)}`.padEnd(15), `bright ${(Math.sqrt(d / p) * 44100 / 2 / Math.PI).toFixed(0)} Hz`.padEnd(16), `voices left ${e.mm_active_voices()}`, `trim ${wants[s.id]}`);
}
if (process.argv.includes('--write')) {
  let text = readFileSync(file, 'utf8');
  for (const [id, trim] of Object.entries(wants)) text = text.replace(new RegExp(`(sound\\('${id.slice(5)}', '[^']*', '[^']*', )-?[\\d.]+`), `$1${trim}`);
  writeFileSync(file, text);
  console.log('Written.');
}
