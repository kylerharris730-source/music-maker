// The settings of a track's instrument, under the same kind of keys as its
// mixer and effects (audio/params.ts), so automation and hardware knobs can
// move them: "voice.op1.level" (FM sounds; audio/dx7.ts has the fields),
// "kit.0.2" (the 808 kit: part.control), "sampler.attack", "glide", and
// "patch.filter1.cutoff" for a rack (audio/rack.ts).
import { fields, get, initVoice } from './dx7.ts';
import { drumParts, kitPart } from './drums.ts';
import { patchKeys, patchIndex, patchSpec, patchValue } from './rack.ts';
import type { ParamSpec } from './params.ts';
import { patchFromBase64, type Track } from '../song/model.ts';

// What the engine says of the 808 kit (EngineInfo). Until it is known, kit controls run 0 to 127.
export interface KitInfo {
  drumParams: { part: number; index: number; name: string; max: number; def: number; options: string[] | null }[][];
  drumValue(kit: Record<string, number>, part: number, index: number): number;
}
let kitInfo: KitInfo | null = null;
export function setKitInfo(info: KitInfo) { kitInfo = info; specs.clear(); }

const prefixes = ['voice', 'kit', 'sampler', 'patch'];
export const isInstrumentKey = (key: string) => key === 'glide' || prefixes.some(p => key.startsWith(`${p}.`));

const envelope: Record<string, [string, number, number, number, ParamSpec['unit']]> = {
  'sampler.attack': ['Attack', 0.5, 2000, 1, 'ms'], 'sampler.decay': ['Decay', 5, 5000, 300, 'ms'],
  'sampler.sustain': ['Sustain', 0, 1, 1, '%'], 'sampler.release': ['Release', 3, 5000, 80, 'ms'],
};
export const envelopeKeys = Object.keys(envelope);

const specs = new Map<string, ParamSpec | undefined>();
export function instrumentSpec(key: string): ParamSpec | undefined {
  if (!specs.has(key)) specs.set(key, makeSpec(key));
  return specs.get(key);
}

function makeSpec(key: string): ParamSpec | undefined {
  if (key.startsWith('patch.')) return patchSpec(key);
  if (key === 'glide') return { key, name: 'Glide', min: 0, max: 99, def: 0, unit: '', integer: true };
  const env = envelope[key];
  if (env) return { key, name: env[0], min: env[1], max: env[2], def: env[3], unit: env[4], ...(env[4] === 'ms' ? { curve: 'log' as const } : {}) };
  if (key.startsWith('voice.')) {
    const f = fields.get(key.slice(6));
    if (!f) return undefined;
    const op = /^op(\d)/.exec(f.key)?.[1];
    return { key, name: op ? `Operator ${op} ${f.name.toLowerCase()}` : f.name, min: 0, max: f.max, def: get(initVoice(), f.key), unit: '', integer: true };
  }
  if (key.startsWith('kit.')) {
    const [part, index] = key.slice(4).split('.').map(Number);
    const name = part === kitPart ? 'Kit' : drumParts.find(d => d.part === part)?.name;
    if (!name || !Number.isInteger(index) || index < 0) return undefined;
    const p = kitInfo?.drumParams[part]?.[index];
    if (kitInfo && !p) return undefined;
    return { key, name: `${name} ${p?.name === 'Rev' ? 'reverb' : p?.name.toLowerCase() ?? index}`, min: 0, max: p?.max ?? 127, def: p?.def ?? 64, unit: '', integer: true };
  }
  return undefined;
}

// Where a track's instrument has a setting now, without automation.
export function instrumentValue(t: Track, key: string): number {
  if (key === 'glide') return t.glide;
  if (key.startsWith('patch.')) return t.sound.rack ? patchValue(t.sound.rack, key) : instrumentSpec(key)?.def ?? 0;
  if (key.startsWith('voice.')) return t.sound.patch ? get(patchFromBase64(t.sound.patch), key.slice(6)) : instrumentSpec(key)?.def ?? 0;
  if (key.startsWith('kit.')) {
    const [part, index] = key.slice(4).split('.').map(Number);
    return kitInfo?.drumValue(t.kit, part, index) ?? t.kit[`${part}.${index}`] ?? instrumentSpec(key)?.def ?? 0;
  }
  const s = t.sampler;
  const v = s ? s[key.slice(8) as 'attack' | 'decay' | 'sustain' | 'release'] : undefined;
  return v === undefined ? instrumentSpec(key)?.def ?? 0 : instrumentSpec(key)?.unit === 'ms' ? v * 1000 : v;
}

// Whether a track's instrument has the setting at all.
export function hasInstrumentKey(t: Pick<Track, 'kind'> & Partial<Pick<Track, 'sound'>>, key: string): boolean {
  const rack = t.kind === 'instrument' ? t.sound?.rack : undefined;
  if (key.startsWith('patch.')) return !!rack && !!patchIndex(rack, key);
  if (rack && key !== 'glide') return false;
  if (key === 'glide' || key.startsWith('voice.')) return t.kind === 'instrument';
  if (key.startsWith('kit.')) return t.kind === 'drums';
  return key.startsWith('sampler.') && t.kind === 'sampler';
}

// The ones worth offering in a list. Any other field works too, from its own knob.
export function instrumentKeys(t: Pick<Track, 'kind'> & Partial<Pick<Track, 'sound'>>): string[] {
  if (t.kind === 'instrument' && t.sound?.rack) return patchKeys(t.sound.rack).filter(k => { const s = instrumentSpec(k)!; return !s.options && !s.choices; });
  if (t.kind === 'instrument') return [
    'glide', ...['feedback', 'lfoSpeed', 'lfoPitchDepth', 'lfoAmpDepth', 'transpose'].map(k => `voice.${k}`),
    ...[1, 2, 3, 4, 5, 6].flatMap(op => ['level', 'coarse', 'fine', 'rate1', 'rate2', 'rate4'].map(k => `voice.op${op}.${k}`)),
  ];
  if (t.kind === 'sampler') return envelopeKeys;
  if (t.kind === 'drums') return (kitInfo?.drumParams ?? []).flatMap(list => list.filter(p => !p.options && p.name !== 'Dly').map(p => `kit.${p.part}.${p.index}`));
  return [];
}
