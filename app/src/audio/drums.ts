// The 808 kit's drums and the notes that play them (General MIDI layout), as
// the engine has them (engine/src/drums.cpp). A test checks the two agree.

import { padCount, padNote, type Note, type SampleInfo, type SamplerSettings, type Track } from '../song/model.ts';

export interface DrumPart { part: number; name: string; short: string; note: number; notes: number[] }

// Engine order: kick, snare, three toms, rim, clap, cowbell, cymbal, open hat, closed hat.
export const drumParts: DrumPart[] = [
  { part: 0, name: 'Kick', short: 'BD', note: 36, notes: [35, 36] },
  { part: 1, name: 'Snare', short: 'SD', note: 38, notes: [38, 40] },
  { part: 2, name: 'Low tom', short: 'LT', note: 41, notes: [41, 43] },
  { part: 3, name: 'Mid tom', short: 'MT', note: 45, notes: [45, 47] },
  { part: 4, name: 'High tom', short: 'HT', note: 48, notes: [48, 50] },
  { part: 5, name: 'Rim', short: 'RS', note: 37, notes: [37] },
  { part: 6, name: 'Clap', short: 'CP', note: 39, notes: [39] },
  { part: 7, name: 'Cowbell', short: 'CB', note: 56, notes: [56] },
  { part: 8, name: 'Cymbal', short: 'CY', note: 49, notes: [49, 51, 52, 55, 57, 59] },
  { part: 9, name: 'Open hat', short: 'OH', note: 46, notes: [46] },
  { part: 10, name: 'Closed hat', short: 'CH', note: 42, notes: [42, 44] },
];
export const kitPart = 11;   // the kit's own controls: level, accent, choke

// Step-grid rows, top to bottom.
export const drumRows = [0, 1, 6, 5, 10, 9, 8, 2, 3, 4, 7].map(i => drumParts[i]);

const byNote = new Map<number, DrumPart>();
for (const d of drumParts) for (const n of d.notes) byNote.set(n, d);
export function drumForNote(note: number): DrumPart | null { return byNote.get(note) ?? null; }

// ---- step-grid rows -----------------------------------------------------------

export interface StepRow { name: string; note: number; notes: number[]; pad?: number }

// Names to pick from for a pad.
export const drumNames = ['Kick', 'Snare', 'Clap', 'Rim', 'Closed hat', 'Open hat', 'Pedal hat', 'Crash', 'Ride', 'Low tom', 'Mid tom', 'High tom',
  'Cowbell', 'Shaker', 'Tambourine', 'Conga', 'Bongo', 'Snap', 'Perc', 'Vocal', 'FX'];

const hasSound = (s: SamplerSettings, i: number) => !!s.slices[i] && s.slices[i].end - s.slices[i].start >= 2;

// What a pad is called: its own name, else its own sample's, else its number.
export function padName(s: SamplerSettings | undefined, i: number, samples: SampleInfo[]): string {
  const x = s?.slices[i];
  const own = x?.sample !== undefined ? samples.find(y => y.id === x.sample)?.name : undefined;
  return x?.name ?? own ?? `Pad ${i + 1}`;
}

// The 808 kit, and a sampler chopped onto pads, can be edited in steps.
export const canStep = (t: Track | null | undefined): boolean => t?.kind === 'drums' || (t?.kind === 'sampler' && t.sampler?.mode === 'chop');

// Whether a track's regions open in the step grid: as last chosen, else the
// 808 kit and samplers with named pads (a kit) do, and other chops, which may
// be melodies, open in the piano roll.
export function usesSteps(t: Track | null | undefined, chosen: Record<number, boolean> | undefined): boolean {
  if (!t || !canStep(t)) return false;
  return chosen?.[t.id] ?? (t.kind === 'drums' || !!t.sampler?.slices.some(x => x.name));
}

// Top to bottom. A sampler shows the pads that have a sound, and any others
// with notes in the region; while no pad has a sound, all of them (notes alone
// must not narrow the grid to the rows they are on).
export function stepRows(t: Track, notes: Note[], samples: SampleInfo[]): StepRow[] {
  if (t.kind === 'drums') return drumRows.map(d => ({ name: d.name, note: d.note, notes: d.notes }));
  const played = new Set(notes.map(n => n.pitch));
  const all = Array.from({ length: padCount }, (_, i) => ({ name: padName(t.sampler, i, samples), note: padNote + i, notes: [padNote + i], pad: i }));
  const sounds = (r: { pad: number }) => !!t.sampler && hasSound(t.sampler, r.pad);
  return all.some(sounds) ? all.filter(r => sounds(r) || played.has(r.note)) : all;
}

// ---- swapping kits --------------------------------------------------------------

// Every premade kit has its drums on the same pads: the 808's eleven in the
// step grid's order, then five more. So a beat keeps its drums when its kit changes.
export const kitPads = [...drumRows.map(d => d.name === 'Cymbal' ? 'Crash' : d.name), 'Kick 2', 'Snare 2', 'Ride', 'Shaker', 'Tambourine'];
const extraPads = [0, 1, 8, 10, 6];        // on the 808: the part that plays pads 12-16

const roles: [RegExp, number][] = [[/kick|bass drum|^bd/, 0], [/snare|^sd/, 1], [/clap|snap/, 2], [/rim|stick/, 3], [/open.*hat|^oh/, 5], [/hat|^hh|^ch\b/, 4],
  [/crash|cymbal/, 6], [/low tom|floor/, 7], [/high tom/, 9], [/tom/, 8], [/cowbell/, 10], [/ride/, 13], [/shaker/, 14], [/tamb/, 15]];
// The kit pad for a drum called this, if the name says.
export function padForName(name: string): number | null {
  const n = name.trim().toLowerCase();
  const exact = kitPads.findIndex(k => k.toLowerCase() === n);
  return exact >= 0 ? exact : roles.find(([re]) => re.test(n))?.[1] ?? null;
}

// Where a track's notes go when it takes a premade kit, or the 808: its pads
// by their names if they have them, else by position.
export function pitchesToKit(t: Track): Record<number, number> {
  if (t.kind === 'drums') return Object.fromEntries(drumRows.flatMap((d, pad) => d.notes.map(n => [n, padNote + pad])));
  return Object.fromEntries((t.sampler?.slices ?? []).map((x, i) => [padNote + i, padNote + ((x.name ? padForName(x.name) : null) ?? i)]));
}
export function pitchesTo808(t: Track): Record<number, number> {
  const to = pitchesToKit(t);
  return Object.fromEntries(Array.from({ length: padCount }, (_, i) => {
    const pad = (to[padNote + i] ?? padNote + i) - padNote;
    return [padNote + i, pad < drumRows.length ? drumRows[pad].note : drumParts[extraPads[pad - drumRows.length]].note];
  }));
}

// A drum control as the engine describes it.
export interface DrumParam { part: number; index: number; name: string; max: number; def: number; options: string[] | null }

// Kick presets: the kick's Level, Tone, Decay, Tune, Attack, Drive and Dist
// (pan is left alone). Levels are matched by ear-free measurement: each is
// within about 1 dB of the classic kick over its first 300 ms
// (app/tests/drums.test.ts checks this against the engine).
export interface DrumPreset { name: string; hint: string; values: number[] }
export const kickPresets: DrumPreset[] = [
  { name: 'Classic 808', hint: 'The kit as it starts', values: [64, 42, 87, 64, 24, 0, 0] },
  { name: 'Long boom', hint: 'Round, long tail for slow tracks', values: [92, 20, 127, 52, 10, 0, 0] },
  { name: 'Deep sub', hint: 'Low and dark, felt more than heard', values: [127, 20, 112, 42, 4, 0, 0] },
  { name: 'Tight punch', hint: 'Short and snappy with a clicky front', values: [61, 72, 42, 70, 72, 0, 0] },
  { name: 'Click', hint: 'Very short and bright, for busy beats', values: [84, 105, 22, 82, 115, 0, 0] },
  { name: 'Thud', hint: 'Dull and short, like a felt beater', values: [127, 16, 50, 56, 8, 0, 0] },
  { name: 'Tuned high', hint: 'Higher pitch, sings a note', values: [60, 50, 90, 92, 30, 0, 0] },
  { name: 'Trap 808', hint: 'Long saturated boom', values: [47, 48, 110, 56, 40, 48, 2] },
  { name: 'Hard techno', hint: 'Clipped, hard attack', values: [52, 82, 62, 66, 95, 70, 1] },
  { name: 'Fuzz', hint: 'Fuzz distortion on a long kick', values: [59, 40, 95, 58, 30, 60, 3] },
  { name: 'Folded', hint: 'Wavefolded, buzzy overtones', values: [44, 40, 90, 62, 30, 55, 5] },
  { name: 'Lo-fi', hint: 'Bit-crushed and short', values: [80, 30, 72, 60, 18, 45, 6] },
];

// The setDrum values that apply a preset to a part: a value equal to the
// part's default is cleared rather than stored.
export function presetSettings(part: number, preset: DrumPreset, defaultOf: (index: number) => number): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  preset.values.forEach((v, i) => { out[`${part}.${i}`] = v === defaultOf(i) ? null : v; });
  return out;
}

// The preset a part's settings match, if any.
export function matchingPreset(presets: DrumPreset[], valueOf: (index: number) => number): DrumPreset | null {
  return presets.find(p => p.values.every((v, i) => valueOf(i) === v)) ?? null;
}
