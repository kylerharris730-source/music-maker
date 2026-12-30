// The sounds to choose from: the 160 factory FM sounds (their metadata from
// library.json, their voices from the banks), racks and recorded instruments.
import { cleanPatch, type RackPatch } from './audio/rack.ts';
import { rackSounds } from './audio/racks.ts';
import type { RecordedInstrument } from './audio/instruments.ts';
import { patchToBase64 } from './song/model.ts';

export interface Sound {
  id: string;
  bank: number;
  index: number;
  name: string;
  category: string;
  trimDb: number;
  original?: string;
  yamaha?: string | null;
  data: Uint8Array;      // 128 bytes, packed DX7 voice
  bankName: string;
}

// Any sound the library offers: one of those, a rack of modules, or recordings.
export interface LibrarySound {
  id: string;
  name: string;
  category: string;
  trimDb: number;
  about: string;               // said on hover
  from: string;                // the small text beside the name
  also: string;                // more words a search finds it by
  key?: string;                // an FM sound's patch, as a track has it
  fm?: Sound;
  rack?: RackPatch;
  recorded?: RecordedInstrument;
  mine?: boolean;              // a rack you saved
}
export type SoundKind = 'fm' | 'rack' | 'recorded';
export const kindOf = (s: LibrarySound): SoundKind => s.fm ? 'fm' : s.rack ? 'rack' : 'recorded';

const tidy = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
export function librarySounds(fm: Sound[], recorded: RecordedInstrument[]): LibrarySound[] {
  return [
    ...fm.map((s): LibrarySound => {
      const was = tidy(s.original);
      return { id: s.id, name: s.name, category: s.category, trimDb: s.trimDb, fm: s, key: patchToBase64(s.data), about: s.yamaha ? `FM sound, from Yamaha ${s.yamaha}` : 'FM sound',
        from: [s.bankName.replace('FM-1 ', ''), was && was.toUpperCase() !== s.name.toUpperCase() ? `was ${was}` : ''].filter(Boolean).join(' · '), also: `${was} ${s.bankName} fm` };
    }),
    ...recorded.map((i): LibrarySound => ({ id: `recorded-${i.id}`, name: i.name, category: i.category, trimDb: 0, about: i.about, from: 'Recorded', also: `${i.about} recorded sampled real`, recorded: i })),
    ...rackSounds.map((r): LibrarySound => ({ id: r.id, name: r.name, category: r.category, trimDb: r.trimDb, about: r.about, from: 'Rack', also: `${r.about} rack modular synth`, rack: r.patch })),
    ...savedRacks(),
  ];
}

// Racks you saved to use in any song, kept with the app's settings.
const mineKey = 'racks.mine';
interface SavedRack { name: string; trimDb: number; patch: RackPatch }
const readMine = (): SavedRack[] => { try { return JSON.parse(localStorage.getItem(mineKey) ?? '[]') as SavedRack[]; } catch { return []; } };
export function savedRacks(): LibrarySound[] {
  return readMine().flatMap((r): LibrarySound[] => {
    try { return [{ id: `mine-${r.name}`, name: r.name, category: 'Yours', trimDb: r.trimDb, about: 'A rack you saved', from: 'Rack', also: 'mine saved rack', rack: cleanPatch(r.patch, 'instrument'), mine: true }]; } catch { return []; }
  });
}
export function saveRack(name: string, trimDb: number, patch: RackPatch) { localStorage.setItem(mineKey, JSON.stringify([...readMine().filter(r => r.name !== name), { name, trimDb, patch }])); }
export function forgetRack(name: string) { localStorage.setItem(mineKey, JSON.stringify(readMine().filter(r => r.name !== name))); }

export const categoryOrder = ['Yours', 'Keys', 'Organ', 'Lead', 'Pad', 'Guitar', 'Bass', 'Brass', 'Woodwind',
  'Strings', 'Voice', 'Bells & Mallets', 'Percussion', 'Effects'];

// A 32-voice DX7 bulk dump: F0 43 0n 09 20 00, 4096 bytes of voices, checksum, F7.
export function splitBank(syx: Uint8Array): Uint8Array[] {
  if (syx.length < 4104 || syx[0] !== 0xf0 || syx[1] !== 0x43 || syx[3] !== 0x09)
    throw new Error('Not a 32-voice DX7 bank');
  const voices: Uint8Array[] = [];
  for (let v = 0; v < 32; v++) voices.push(syx.slice(6 + v * 128, 6 + (v + 1) * 128));
  return voices;
}

export async function loadLibrary(): Promise<Sound[]> {
  const meta = await (await fetch('library.json')).json() as {
    banks: { file: string; name: string }[];
    sounds: Omit<Sound, 'data' | 'bankName'>[];
  };
  const banks = await Promise.all(meta.banks.map(async b =>
    splitBank(new Uint8Array(await (await fetch(`banks/${b.file}`)).arrayBuffer()))));
  return meta.sounds.map(s => ({
    ...s,
    name: tidyName(s.name),
    data: banks[s.bank][s.index],
    bankName: meta.banks[s.bank].name,
  }));
}

// DX7 names are padded to ten characters; collapse the padding for display.
export function tidyName(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}
