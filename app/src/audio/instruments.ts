// The recorded instruments that come with the app (public/instruments, built by
// scripts/build-instruments.mjs; where they are from is in its CREDITS.md). A
// track plays one through a sampler. A song does not copy the recordings: it
// names them "@grand-1~060a.wav", and they are read from the app. So a
// published version must stay in the app; changed audio gets a new number.
import { newSampler, type KeyZone, type SamplerSettings, type SampleInfo, type Song, type Track, type TrackSound } from '../song/model.ts';
import { neededSamples } from '../song/takes.ts';
import type { Command } from '../song/commands.ts';
import type { SampleAudio } from './samples.ts';

export interface RecordedZone { file: string; frames: number; channels: number; root: number; keyLo: number; keyHi: number; velLo: number; velHi: number; tune?: number; loopStart?: number; loopEnd?: number }
export interface RecordedInstrument {
  id: string; name: string; category: string; about: string;
  version: number; gainDb: number; attack: number; release: number;
  zones: RecordedZone[];
}

export async function loadInstruments(): Promise<RecordedInstrument[]> {
  try { return (await (await fetch('instruments/index.json')).json() as { instruments: RecordedInstrument[] }).instruments; } catch { return []; }   // none in this build
}

const source = 'Recorded instrument';
export const isBuiltIn = (s: Pick<SampleInfo, 'file'>) => s.file.startsWith('@');
const fileName = (i: RecordedInstrument, z: RecordedZone) => `@${i.id}-${i.version}~${z.file.replace(/\.\w+$/, '')}.wav`;
// Where the app keeps a recording a song names.
export function builtInUrl(file: string): string | null {
  const m = /^@([a-z0-9-]+-\d+)~(\w+)\.wav$/.exec(file);
  return m && `instruments/${m[1]}/${m[2]}.ogg`;
}
// Exactly as long as the song says, whatever the decoder added or left off.
export function fitFrames(a: SampleAudio, frames: number): SampleAudio {
  if (a.frames === frames) return a;
  return { frames, channels: a.channels.map(c => { const x = new Float32Array(frames); x.set(c.subarray(0, frames)); return x; }) };
}

export const recordedSound = (i: RecordedInstrument): TrackSound => ({ name: i.name, source, patch: '', engine: 'fm1', trimDb: 0 });
// The recorded instrument a sampler track plays, by name, if it does.
export const recordedName = (t: Track | null | undefined): string | null => t?.kind === 'sampler' && t.sound.source === source ? t.sound.name : null;

// Puts a recorded instrument on a sampler track, inside the caller's undo step.
export function putInstrument(run: (cmd: Command) => number | undefined, song: () => Song, trackId: number, i: RecordedInstrument) {
  const zones: KeyZone[] = i.zones.map(z => {
    const file = fileName(i, z), had = song().samples.find(s => s.file === file);
    const sample = had?.id ?? run({ type: 'addSample', sample: { name: `${i.name} ${z.file.replace(/\.\w+$/, '')}`, file, frames: z.frames, channels: z.channels, source } })!;
    return { sample, start: 0, end: z.frames, root: z.root, keyLo: z.keyLo, keyHi: z.keyHi, velLo: z.velLo, velHi: z.velHi, ...(z.tune ? { tune: z.tune } : {}), ...(z.loopEnd ? { loopStart: z.loopStart, loopEnd: z.loopEnd } : {}) };
  });
  const values: SamplerSettings = { ...newSampler(), mode: 'classic', oneShot: false, zones, gainDb: i.gainDb, attack: i.attack, release: i.release };
  run({ type: 'setSampler', id: trackId, values });
}
// Recordings no track plays any more leave the song's list.
export function dropBuiltIns(run: (cmd: Command) => unknown, song: () => Song) {
  const used = neededSamples(song());
  for (const s of song().samples) if (isBuiltIn(s) && !used.has(s.id)) run({ type: 'removeSample', id: s.id });
}
