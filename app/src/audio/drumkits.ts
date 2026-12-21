// The premade drum kits: some made in code (synthkits.ts), some from recordings
// that are free to ship (public/kits, built by scripts/build-kits.mjs; where
// each came from is in public/kits/CREDITS.md).
import { kitPads } from './drums.ts';
import { synthKits } from './synthkits.ts';
import type { SampleAudio } from './samples.ts';

export interface KitHit { pad: number; name: string; audio: SampleAudio }
export interface DrumKit {
  id: string;
  name: string;
  hint: string;
  gainDb: number;
  version: number;          // new audio under the same id needs a new number: songs keep the one they have
  load: (decode: (bytes: Uint8Array) => Promise<SampleAudio>) => Promise<KitHit[]>;
}

export const madeKits: DrumKit[] = synthKits.map(k => ({
  id: k.id, name: k.name, hint: k.hint, gainDb: k.gainDb, version: 1,
  load: async () => k.hits().map((x, pad) => ({ pad, name: kitPads[pad], audio: { channels: [x], frames: x.length } })),
}));

interface KitIndex { kits: { id: string; name: string; hint: string; gainDb: number; version: number; hits: { pad: number; name?: string; file: string }[] }[] }

let recorded: Promise<DrumKit[]> | null = null;
export function drumKits(): Promise<DrumKit[]> {
  recorded ??= (async () => {
    try {
      const index = await (await fetch('kits/index.json')).json() as KitIndex;
      return index.kits.map(k => ({
        id: k.id, name: k.name, hint: k.hint, gainDb: k.gainDb, version: k.version,
        load: decode => Promise.all(k.hits.map(async x => {
          const r = await fetch(`kits/${k.id}/${x.file}`);
          if (!r.ok) throw new Error(`The kit is missing ${x.file}`);
          return { pad: x.pad, name: x.name ?? kitPads[x.pad], audio: await decode(new Uint8Array(await r.arrayBuffer())) };
        })),
      }) satisfies DrumKit);
    } catch { return []; }       // none in this build
  })();
  return recorded.then(list => [...list, ...madeKits]);
}
