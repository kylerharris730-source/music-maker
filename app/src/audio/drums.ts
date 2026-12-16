// The 808 kit's drums and the notes that play them (General MIDI layout), as
// the engine has them (engine/src/drums.cpp). A test checks the two agree.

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
