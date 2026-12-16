// The 160 factory sounds: metadata from library.json, voice data from the banks.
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

export const categoryOrder = ['Keys', 'Organ', 'Lead', 'Pad', 'Guitar', 'Bass', 'Brass', 'Woodwind',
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
