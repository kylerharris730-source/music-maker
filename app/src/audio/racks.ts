// The modular rack's own sounds and effects, made from its modules. Their
// levels are set by scripts/measure-racks.mjs, so they sit beside the FM sounds.
import { cleanPatch, tidyPatch, type RackPatch } from './rack.ts';

export interface RackSound { id: string; name: string; category: string; about: string; trimDb: number; patch: RackPatch }
type Settings = Record<string, Record<string, number>>;

const patch = (as: 'instrument' | 'effect', modules: Settings, cables: string) =>
  tidyPatch(cleanPatch({ modules: Object.entries(modules).map(([id, p]) => ({ id, p })), cables: cables.trim().split(/\s+/).filter(Boolean) }, as));
const made: RackSound[] = [];
const sound = (id: string, name: string, category: string, trimDb: number, about: string, modules: Settings, cables: string) =>
  made.push({ id: `rack-${id}`, name, category, about, trimDb, patch: patch('instrument', modules, cables) });

// ---- bass
sound('acid', 'Acid Bass', 'Bass', 6.4, 'One note at a time through a squelching filter: slide notes into each other, and hit some harder', {
  keys1: { mode: 1, glide: 45 }, osc1: { wave: 2 }, filter1: { type: 3, cutoff: 260, resonance: 0.72, amt1: 3.2, amt2: 1.2, drive: 6 },
  env1: { attack: 1, decay: 260, sustain: 0, release: 90, velocity: 0.7 }, env2: { attack: 1, decay: 900, sustain: 0.7, release: 40, velocity: 0.3 }, amp1: {}, out1: {},
}, 'osc1>filter1 env1>filter1.mod1 keys1.velocity>filter1.mod2 filter1>amp1 env2>amp1.level amp1>out1');
sound('warm-bass', 'Warm Analog Bass', 'Bass', 2.3, 'Two saws and an octave below, through a ladder filter', {
  osc1: { wave: 2, fine: -4 }, osc2: { wave: 3, fine: 4, width: 0.42 }, osc3: { wave: 1, semi: -12 }, mix1: { a: 0.6, b: 0.45, c: 0.8 },
  filter1: { type: 2, cutoff: 320, resonance: 0.18, amt1: 2.4, key: 0.3, drive: 4 }, env1: { attack: 2, decay: 480, sustain: 0.25, release: 160 }, env2: { attack: 2, decay: 600, sustain: 0.8, release: 90 }, amp1: {}, out1: {},
}, 'osc1>mix1.a osc2>mix1.b osc3>mix1.c mix1>filter1 env1>filter1.mod1 filter1>amp1 env2>amp1.level amp1>out1');
sound('round-sub', 'Round Sub', 'Bass', 0.7, 'A sine with a little warmth, for under everything else', {
  osc1: { wave: 0 }, shaper1: { type: 1, drive: 5, output: -3 }, env1: { attack: 6, decay: 500, sustain: 0.85, release: 120, velocity: 0.2 }, amp1: {}, out1: {},
}, 'osc1>shaper1 shaper1>amp1 env1>amp1.level amp1>out1');
sound('moving-bass', 'Moving Bass', 'Bass', -1.8, 'Detuned saws with a slowly turning notch: a garage and drum & bass staple', {
  osc1: { wave: 2, unison: 3, detune: 32, spread: 0.3 }, osc2: { wave: 0, semi: -12 }, lfo1: { rate: 0.35, start: 1 }, filter1: { type: 6, cutoff: 600, resonance: 0.35, amt1: 1.6 },
  filter2: { type: 1, cutoff: 1400, resonance: 0.1 }, mix1: { a: 0.7, b: 0.8 }, env1: { attack: 4, decay: 500, sustain: 0.9, release: 110 }, amp1: {}, out1: {},
}, 'osc1>filter1 lfo1>filter1.mod1 filter1>filter2 filter2>mix1.a osc2>mix1.b mix1>amp1 env1>amp1.level amp1>out1');
// ---- keys
sound('tine', 'Tine Keys', 'Keys', -5.3, 'Two FM operators: soft and round, with a bell in the hard notes', {
  keys1: {}, op1: { ratio: 1, index: 1.6 }, op2: { ratio: 14, index: 1 }, env1: { attack: 1, decay: 260, sustain: 0, release: 120, velocity: 0.9 },
  amp1: { gain: -7 }, env2: { attack: 2, decay: 2600, sustain: 0.05, release: 300, velocity: 0.55 }, amp2: {}, out1: {},
}, 'op2>amp1 env1>amp1.level amp1>op1.pm op1>amp2 env2>amp2.level amp2>out1');
sound('soft-pluck', 'Soft Pluck', 'Keys', 1.7, 'A short filtered pulse, for patterns that keep moving', {
  osc1: { wave: 3, width: 0.38 }, osc2: { wave: 1, semi: 12, fine: 5 }, mix1: { a: 0.5, b: 0.35 }, filter1: { type: 1, cutoff: 420, resonance: 0.15, amt1: 2.6, key: 0.5 },
  env1: { attack: 1, decay: 240, sustain: 0, release: 200, velocity: 0.6 }, env2: { attack: 2, decay: 900, sustain: 0.1, release: 260 }, amp1: {}, out1: { spread: 0.25 },
}, 'osc1>mix1.a osc2>mix1.b mix1>filter1 env1>filter1.mod1 filter1>amp1 env2>amp1.level amp1>out1');
sound('drawbars', 'Wavetable Organ', 'Organ', -5.9, 'Drawbars pulled further by the mod wheel, with a slow turn', {
  keys1: {}, wave1: { table: 3, position: 0.3, posAmt: 0.6 }, lfo1: { rate: 5.6, start: 1 }, delay1: { time: 3, amt: 0.6, feedback: 0, mix: 0.4 }, env1: { attack: 4, decay: 100, sustain: 1, release: 60, velocity: 0 }, amp1: {}, out1: {},
}, 'keys1.mod>wave1.position wave1>delay1 lfo1>delay1.time delay1>amp1 env1>amp1.level amp1>out1');
// ---- leads
sound('soft-lead', 'Soft Analog Lead', 'Lead', -0.5, 'A mellow lead that slides between notes; its vibrato comes in late', {
  keys1: { mode: 1, glide: 70 }, osc1: { wave: 1, fmAmt: 0.35 }, osc2: { wave: 3, width: 0.5, fine: 5, fmAmt: 0.35 }, lfo1: { rate: 5.2, delay: 500 }, mix1: { a: 0.8, b: 0.3 },
  filter1: { type: 1, cutoff: 1300, resonance: 0.1, amt1: 1, key: 0.6 }, env1: { attack: 14, decay: 600, sustain: 0.75, release: 220 }, amp1: {}, out1: {},
}, 'lfo1>osc1.fm lfo1>osc2.fm osc1>mix1.a osc2>mix1.b mix1>filter1 env1>filter1.mod1 filter1>amp1 env1>amp1.level amp1>out1');
sound('chip-lead', 'Chip Lead', 'Lead', -5, 'A quarter pulse from an 8-bit console', {
  chip1: { wave: 1 }, env1: { attack: 1, decay: 300, sustain: 0.6, release: 60, velocity: 0.4 }, amp1: {}, out1: {},
}, 'chip1>amp1 env1>amp1.level amp1>out1');
sound('chip-chords', 'Chip Chords', 'Keys', -5.2, 'One key plays a whole major chord, too fast to hear apart', {
  chip1: { wave: 2, arp: 2, arpRate: 40 }, env1: { attack: 1, decay: 500, sustain: 0.35, release: 80, velocity: 0.4 }, filter1: { type: 0, cutoff: 5000, resonance: 0 }, amp1: {}, out1: {},
}, 'chip1>filter1 filter1>amp1 env1>amp1.level amp1>out1');
sound('chip-bass', 'Chip Bass', 'Bass', -2.2, 'The stepped triangle old consoles used for every bass line', {
  chip1: { wave: 3 }, env1: { attack: 1, decay: 400, sustain: 0.9, release: 30, velocity: 0 }, amp1: {}, out1: {},
}, 'chip1>amp1 env1>amp1.level amp1>out1');
// ---- pads
sound('analog-strings', 'Analog Strings', 'Strings', -3.1, 'Seven saws a note, spread wide and softened', {
  osc1: { wave: 2, unison: 7, detune: 22, spread: 0.9 }, filter1: { type: 0, cutoff: 1700, resonance: 0.05, amt1: 0.8, key: 0.4 }, filter2: { type: 4, cutoff: 140, resonance: 0 },
  env1: { attack: 420, decay: 1200, sustain: 0.85, release: 900, velocity: 0.25 }, amp1: {}, out1: {},
}, 'osc1>filter1 env1>filter1.mod1 filter1>filter2 filter2>amp1 env1>amp1.level amp1>out1');
sound('frost-pad', 'Frost Pad', 'Pad', -2.4, 'Glassy waves that drift: cold, slow and wide', {
  wave1: { table: 5, position: 0.2, posAmt: 0.35, unison: 3, detune: 12, spread: 0.9 }, wave2: { table: 1, semi: -12, position: 0.15, posAmt: 0.2, unison: 2, detune: 8 }, lfo1: { wave: 5, rate: 0.25 },
  mix1: { a: 0.55, b: 0.6 }, filter1: { type: 0, cutoff: 3200, resonance: 0, amt1: 0.8 }, env1: { attack: 700, decay: 2000, sustain: 0.8, release: 1800, velocity: 0.2 }, amp1: {}, out1: {},
}, 'lfo1.plus>wave1.position lfo1.plus>wave2.position wave1>mix1.a wave2>mix1.b mix1>filter1 lfo1>filter1.mod1 filter1>amp1 env1>amp1.level amp1>out1');
sound('slow-voices', 'Slow Voices', 'Voice', 1.7, 'A choir that never quite says a word: each note wanders between vowels', {
  keys1: {}, wave1: { table: 2, position: 0.1, posAmt: 0.6, unison: 4, detune: 14, spread: 0.8, fmAmt: 0.25 }, lfo1: { wave: 5, rate: 0.4 }, lfo2: { rate: 4.8, delay: 900 }, filter1: { type: 0, cutoff: 2600, resonance: 0 },
  env1: { attack: 380, decay: 1000, sustain: 0.9, release: 900, velocity: 0.2 }, amp1: {}, out1: {},
}, 'lfo1.plus>wave1.position lfo2>wave1.fm wave1>filter1 filter1>amp1 env1>amp1.level amp1>out1');
sound('opening-pad', 'Opening Pad', 'Pad', -7.3, 'Starts as almost nothing and opens while the chord is held', {
  wave1: { table: 1, position: 0, posAmt: 0.7, unison: 5, detune: 16, spread: 0.9 }, env1: { attack: 2600, decay: 4000, sustain: 0.6, release: 1500, velocity: 0 }, env2: { attack: 260, decay: 1000, sustain: 0.9, release: 1300, velocity: 0.2 },
  filter1: { type: 0, cutoff: 900, resonance: 0.05, amt1: 2 }, amp1: {}, out1: {},
}, 'env1>wave1.position wave1>filter1 env1>filter1.mod1 filter1>amp1 env2>amp1.level amp1>out1');
// ---- plucked, struck and blown
sound('nylon', 'Plucked Nylon', 'Guitar', -0.2, 'A soft string, plucked near the middle', {
  pluck1: { decay: 3.2, bright: 0.42, pick: 0.32, soft: 0.45, damp: 160 }, filter1: { type: 4, cutoff: 70, resonance: 0 }, out1: { spread: 0.15 },
}, 'pluck1>filter1 filter1>out1');
sound('steel', 'Steel String', 'Guitar', 2.4, 'A brighter string that rings for longer', {
  pluck1: { decay: 6, bright: 0.72, pick: 0.14, soft: 0.12, damp: 220 }, pluck2: { decay: 5, bright: 0.6, pick: 0.2, soft: 0.2, damp: 220, fine: 5 }, mix1: { a: 0.7, b: 0.4 }, out1: { spread: 0.2 },
}, 'pluck1>mix1.a pluck2>mix1.b mix1>out1');
sound('ice-bell', 'Ice Bell', 'Bells & Mallets', -5.8, 'A long bell whose edge melts into a plain tone', {
  op1: { ratio: 1, index: 2.2 }, op2: { ratio: 3.5, index: 1 }, env1: { attack: 1, decay: 1500, sustain: 0, release: 900, velocity: 0.6 }, amp1: {}, env2: { attack: 1, decay: 4200, sustain: 0, release: 2200, velocity: 0.5 }, amp2: {}, out1: { spread: 0.3 },
}, 'op2>amp1 env1>amp1.level amp1>op1.pm op1>amp2 env2>amp2.level amp2>out1');
sound('music-box', 'Glass Box', 'Bells & Mallets', -3.9, 'Small, clear and close, like a music box made of glass', {
  wave1: { table: 4, position: 0.35, semi: 12 }, osc1: { wave: 0, semi: 12 }, mix1: { a: 0.35, b: 0.7 }, env1: { attack: 1, decay: 1400, sustain: 0, release: 700, velocity: 0.5 }, amp1: {}, out1: { spread: 0.35 },
}, 'wave1>mix1.a osc1>mix1.b mix1>amp1 env1>amp1.level amp1>out1');
sound('analog-brass', 'Analog Brass', 'Brass', -3.5, 'Saws that open as they are blown: harder is brighter', {
  keys1: {}, osc1: { wave: 2, unison: 2, detune: 14, spread: 0.6 }, filter1: { type: 1, cutoff: 480, resonance: 0.08, amt1: 1.8, amt2: 1.4, key: 0.3 }, env1: { attack: 60, decay: 500, sustain: 0.65, release: 160, velocity: 0.4 }, env2: { attack: 22, decay: 500, sustain: 0.85, release: 150 }, amp1: {}, out1: {},
}, 'osc1>filter1 env1>filter1.mod1 keys1.velocity>filter1.mod2 filter1>amp1 env2>amp1.level amp1>out1');
// ---- effects and moving things
sound('stepper', 'Stepping Arp', 'Effects', 1, 'Hold a note: it plays an eight-step pattern in time with the song', {
  seq1: { steps: 8, rate: 0.25, s1: 0, s2: 7, s3: 12, s4: 7, s5: 3, s6: 7, s7: 10, s8: 7 }, osc1: { wave: 3, width: 0.3 }, filter1: { type: 1, cutoff: 700, resonance: 0.2, amt1: 2 }, env1: { attack: 1, decay: 180, sustain: 0.1, release: 120, velocity: 0.2 }, amp1: {}, out1: {},
}, 'seq1.pitch>osc1.pitch seq1.gate>env1.gate osc1>filter1 env1>filter1.mod1 filter1>amp1 env1>amp1.level amp1>out1');
sound('wind', 'Wind', 'Effects', 0.6, 'Air through a gap. The keys choose how high it whistles', {
  noise1: { colour: 1 }, lfo1: { wave: 5, rate: 0.5, start: 1 }, filter1: { type: 5, cutoff: 700, resonance: 0.78, amt1: 0.7, key: 1 }, env1: { attack: 900, decay: 1000, sustain: 1, release: 1600, velocity: 0.2 }, amp1: { gain: 6 }, out1: {},
}, 'noise1>filter1 lfo1>filter1.mod1 filter1>amp1 env1>amp1.level amp1>out1');

export const rackSounds: readonly RackSound[] = made;

// Racks to put on a sound. Their four knobs are the effect's own, so automation can turn them.
export interface RackEffect { id: string; name: string; about: string; patch: RackPatch }
const effect = (id: string, name: string, about: string, modules: Settings, cables: string): RackEffect => ({ id, name, about, patch: patch('effect', { input1: {}, knobs1: {}, ...modules, out1: { level: 0 } }, cables) });
export const rackEffects: readonly RackEffect[] = [
  effect('wah', 'Moving filter', 'A filter swept in time. Knob 1: where it sits. Knob 2: how far it moves',
    { lfo1: { sync: 0.5, start: 1 }, amp1: {}, filter1: { type: 1, cutoff: 200, resonance: 0.45, amt1: 6, amt2: 3 } },
    'input1>filter1 knobs1.k1>filter1.mod1 lfo1.plus>amp1 knobs1.k2>amp1.level amp1>filter1.mod2 filter1>out1'),
  effect('ring', 'Ring modulator', 'Turns notes into metal and robots. Knob 1: how high the ring is. Knob 2: how much',
    { osc1: { wave: 0, semi: -12, fmAmt: 36 }, amp1: {}, mix1: { a: 1, b: 1 }, math1: { mode: 0, a: -1, b: 0, offset: 1 }, amp2: {}, amp3: {} },
    'knobs1.k1>osc1.fm input1>amp1 osc1>amp1.level amp1>amp2 knobs1.k2>amp2.level knobs1.k2>math1.a input1>amp3 math1>amp3.level amp2>mix1.a amp3>mix1.b mix1>out1'),
  effect('tube', 'Resonant tube', 'As if played down a pipe. Knob 1: its length. Knob 2: how far down',
    { delay1: { time: 1, amt: 12, feedback: 0.86, tone: 4200, mix: 1 }, amp1: { gain: -7 }, mix1: { a: 0.7, b: 1 } },
    'input1>delay1 knobs1.k1>delay1.time delay1>amp1 knobs1.k2>amp1.level amp1>mix1.b input1>mix1.a mix1>out1'),
  effect('worn', 'Worn record', 'Warbling pitch and a soft top. Knob 1: how much it warbles. Knob 2: how bright',
    { lfo1: { wave: 5, rate: 1.3, start: 1 }, amp1: {}, delay1: { time: 8, amt: 6, feedback: 0, tone: 9000, mix: 1 }, shaper1: { type: 1, drive: 6, output: -4 }, filter1: { type: 0, cutoff: 1200, resonance: 0, amt1: 4 } },
    'lfo1>amp1 knobs1.k1>amp1.level amp1>delay1.time input1>delay1 delay1>shaper1 shaper1>filter1 knobs1.k2>filter1.mod1 filter1>out1'),
  effect('folder', 'Wave folder', 'Folds the sound back on itself. Knob 1: how often. Knob 2: how dark',
    { shaper1: { type: 3, drive: 4, amt: 20, output: -8 }, math1: { mode: 0, a: -1, b: 0, offset: 1 }, filter1: { type: 1, cutoff: 500, resonance: 0.05, amt1: 5 } },
    'input1>shaper1 knobs1.k1>shaper1.drive shaper1>filter1 knobs1.k2>math1.a math1>filter1.mod1 filter1>out1'),
];
