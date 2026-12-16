// The app's sound library, read from disk for tests.
import { readFileSync } from 'node:fs';
import * as dx7 from '../src/audio/dx7.ts';
import { patchToBase64, type TrackSound } from '../src/song/model.ts';

const pub = new URL('../public/', import.meta.url);
export const library = JSON.parse(readFileSync(new URL('library.json', pub), 'utf8')) as {
  banks: { file: string; name: string }[]; sounds: { name: string; category: string; bank: number; index: number; trimDb: number }[];
};
const banks = library.banks.map(b => dx7.readSyx(new Uint8Array(readFileSync(new URL(`banks/${b.file}`, pub)))).voices);

export function pick(name: string): TrackSound {
  const s = library.sounds.find(x => x.name.replace(/\s+/g, ' ').trim() === name);
  if (!s) throw new Error(`no sound ${name}`);
  return { name, source: `${library.banks[s.bank].name}, voice ${s.index + 1}`, patch: patchToBase64(banks[s.bank][s.index]), engine: 'fm1', trimDb: s.trimDb };
}
