// Writes app/public/library.json: every sound's name, category, origin and level
// trim, and copies the banks the app loads.
import { engineSources } from './build-engine.mjs';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const banks = [
  { file: 'FM-1_factory_bank1.syx', name: 'FM-1 Bank A', categories: ['Keys', 'Organ', 'Lead', 'Pad'] },
  { file: 'FM-1_factory_bank2.syx', name: 'FM-1 Bank B', categories: ['Guitar', 'Guitar', 'Bass', 'Bass'] },
  { file: 'FM-1_factory_bank3.syx', name: 'FM-1 Bank C', categories: ['Brass', 'Woodwind', 'Strings', 'Voice'] },
  { file: 'FM-1_factory_bank4.syx', name: 'FM-1 Bank D' },
  { file: 'DX7_rom1a.syx', name: 'DX7 ROM1A' },
];
// Bank D and ROM1A are not interleaved; their categories go by name.
const byName = [
  [/PIANO|HARPSICH|CLAV/, 'Keys'], [/ORGAN|PIPES/, 'Organ'], [/BRASS/, 'Brass'], [/STRING|ORCHESTRA|CHIME-STRG/, 'Strings'],
  [/GUITAR|KOTO/, 'Guitar'], [/BASS/, 'Bass'], [/LEAD/, 'Lead'], [/FLUTE|WHISL/, 'Woodwind'], [/VOICE/, 'Voice'],
  [/VIBE|MARIMBA|BELL|CHIME|GONG|KALIMBA|GAMALONG|STEEL|BLOCK|TIBET|BEN|CLANG/, 'Bells & Mallets'],
  [/DRUM|TIMPANI|TAMBOURINE|CONGA|COWBELL|BRUSHES|TOM|TIMBALI|PERCUSSION|FINGERCYM/, 'Percussion'],
];

const outDir = join(root, 'app/public/banks');
mkdirSync(outDir, { recursive: true });
const tool = join(root, 'build/tools/measure_levels.exe');
mkdirSync(dirname(tool), { recursive: true });
const sse = process.platform === 'darwin' ? [] : ['-msse2', '-mfpmath=sse'];     // for 32-bit MinGW; a Mac's compiler refuses them
execFileSync('g++', ['-std=c++11', '-O2', '-fwrapv', ...sse, 'engine/tools/measure_levels.cpp',
  ...engineSources, '-o', tool], { cwd: root, stdio: 'inherit' });
const levels = execFileSync(tool, banks.map(b => join(root, 'banks', b.file)), { encoding: 'utf8' })
  .trim().split(/\r?\n/).map(Number);

const provenance = JSON.parse(readFileSync(join(root, 'banks/fm1-provenance.json'), 'utf8')).slots;
const target = -21;   // dBFS, loudest moment of a triad, about the median voice
const sounds = [];
banks.forEach((bank, b) => {
  copyFileSync(join(root, 'banks', bank.file), join(outDir, bank.file));
  const data = readFileSync(join(root, 'banks', bank.file));
  for (let v = 0; v < 32; v++) {
    const name = data.subarray(6 + v * 128 + 118, 6 + v * 128 + 128).toString('latin1').trim();
    const category = bank.categories?.[v % 4] ?? byName.find(([re]) => re.test(name))?.[1] ?? 'Effects';
    const level = levels[b * 32 + v];
    const trim = Math.max(-15, Math.min(15, target - level));
    const fm1 = b < 4 ? provenance[b * 32 + v] : null;
    sounds.push({
      id: `${bank.file.replace('.syx', '')}/${v + 1}`, bank: b, index: v, name, category,
      trimDb: Math.round(trim * 10) / 10,
      ...(fm1 ? { original: fm1.original, yamaha: fm1.yamaha } : {}),
    });
  }
});
writeFileSync(join(root, 'app/public/library.json'), JSON.stringify({ banks: banks.map(({ file, name }) => ({ file, name })), sounds }, null, 1));
const counts = {};
for (const s of sounds) counts[s.category] = (counts[s.category] ?? 0) + 1;
console.log(`Wrote ${sounds.length} sounds:`, counts);
console.log('Level range before trim:', Math.min(...levels).toFixed(1), 'to', Math.max(...levels).toFixed(1), 'dBFS');
