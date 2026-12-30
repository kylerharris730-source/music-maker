// Every mixer and effect control, in the engine's order (engine/src/api.cpp).
// The song stores only values that differ from these defaults.

import { syncTimes } from './rack.ts';
import { hasInstrumentKey, instrumentKeys, instrumentSpec, instrumentValue, isInstrumentKey } from './instrument.ts';
import type { Song, Track } from '../song/model.ts';

export interface ParamSpec {
  key: string;
  name: string;
  min: number;
  max: number;
  def: number;
  unit: '' | 'dB' | 'Hz' | 'ms' | '%' | 'beats' | ':1';
  curve?: 'log';          // knobs move evenly in octaves, not hertz
  options?: string[];     // a switch: the value is the option's index
  choices?: [number, string][];   // a value picked from a list, such as note lengths
  integer?: boolean;      // whole numbers only (the drum kit's 0..127 controls)
  format?: (v: number) => string;  // a display of its own, such as a DX7 frequency ratio
  track?: boolean;        // a track id (a sidechain source), not a knob
  sample?: boolean;       // a sample id of the song, not a knob
}

const p = (key: string, name: string, min: number, max: number, def: number, unit: ParamSpec['unit'], extra: Partial<ParamSpec> = {}): ParamSpec =>
  ({ key, name, min, max, def, unit, ...extra });
const onOff = (key: string) => p(key, 'On', 0, 1, 0, '', { options: ['Off', 'On'] });

export const delayTimes: [number, string][] = [
  [0.125, '1/32'], [1 / 6, '1/16T'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.375, '1/16.'], [0.5, '1/8'],
  [2 / 3, '1/4T'], [0.75, '1/8.'], [1, '1/4'], [1.5, '1/4.'], [2, '1/2'],
];

// The mixer's own controls, in the engine's order (kMix).
export const mixParams: ParamSpec[] = [
  p('trim', 'Trim', -30, 30, 0, 'dB'),
  p('volume', 'Volume', -60, 6, 0, 'dB'),
  p('pan', 'Pan', -1, 1, 0, ''),
  p('mute', 'Mute', 0, 1, 0, ''),
  p('reverb', 'Reverb', 0, 1, 0, '%'),
  p('send1', 'Send 1', 0, 1, 0, '%'),
  p('send2', 'Send 2', 0, 1, 0, '%'),
  p('send3', 'Send 3', 0, 1, 0, '%'),
  p('send4', 'Send 4', 0, 1, 0, '%'),
];
export const maxSends = 4;

// The parametric EQ's band shapes, by number.
export const bandTypes = ['Low cut', 'Low cut 24', 'Low shelf', 'Bell', 'Notch', 'High shelf', 'High cut', 'High cut 24'];
const band = (n: number, on: number, type: number, hz: number, q: number) => [
  p(`peq.b${n}On`, `Band ${n}`, 0, 1, on, '', { options: ['Off', 'On'] }),
  p(`peq.b${n}Type`, `Band ${n} shape`, 0, 7, type, '', { options: bandTypes }),
  p(`peq.b${n}Freq`, `Band ${n} freq`, 20, 20000, hz, 'Hz', { curve: 'log' }),
  p(`peq.b${n}Gain`, `Band ${n} gain`, -18, 18, 0, 'dB'),
  p(`peq.b${n}Q`, `Band ${n} Q`, 0.1, 18, q, '', { curve: 'log' }),
];

// Effect types, in the engine's order (kFx): each one's settings, the first
// being its on switch. A track's chain holds instances of them: "eq", then
// "eq2" for a second EQ, whose settings are "eq2.low" and so on.
export interface FxType {
  id: string;
  code: number;           // the engine's number for it
  name: string;
  params: ParamSpec[];    // keys "<type>.<setting>"; [0] is "<type>.on"
  knobs: string[];        // the settings shown as knobs, in order
  graph?: boolean;        // drawn as a curve you drag (the parametric EQ)
  reduces?: boolean;      // turns the sound down, by an amount worth showing
}
const fx = (id: string, code: number, name: string, params: ParamSpec[], knobs?: string[], more: Partial<FxType> = {}): FxType =>
  ({ id, code, name, params: [onOff(`${id}.on`), ...params], knobs: knobs ?? params.map(x => x.key), ...more });
export const fxTypes: FxType[] = [
  fx('eq', 1, 'EQ', [
    p('eq.lowcut', 'Low cut', 20, 1000, 20, 'Hz', { curve: 'log' }),
    p('eq.low', 'Low', -15, 15, 0, 'dB'),
    p('eq.lowFreq', 'Low freq', 40, 500, 120, 'Hz', { curve: 'log' }),
    p('eq.mid', 'Mid', -15, 15, 0, 'dB'),
    p('eq.midFreq', 'Mid freq', 200, 8000, 1000, 'Hz', { curve: 'log' }),
    p('eq.midQ', 'Mid width', 0.3, 6, 1, '', { curve: 'log' }),
    p('eq.high', 'High', -15, 15, 0, 'dB'),
    p('eq.highFreq', 'High freq', 1500, 16000, 6000, 'Hz', { curve: 'log' }),
  ]),
  fx('filter', 2, 'Filter', [
    p('filter.type', 'Type', 0, 2, 0, '', { options: ['Low-pass', 'High-pass', 'Band-pass'] }),
    p('filter.cutoff', 'Cutoff', 20, 20000, 2000, 'Hz', { curve: 'log' }),
    p('filter.resonance', 'Resonance', 0, 1, 0.2, '%'),
  ]),
  fx('drive', 3, 'Drive', [
    p('drive.amount', 'Drive', 0, 36, 12, 'dB'),
    p('drive.type', 'Type', 0, 4, 0, '', { options: ['Soft', 'Tube', 'Hard', 'Fold', 'Crush'] }),
    p('drive.tone', 'Tone', 1000, 20000, 12000, 'Hz', { curve: 'log' }),
    p('drive.output', 'Output', -24, 6, -6, 'dB'),
    p('drive.mix', 'Mix', 0, 1, 1, '%'),
  ], ['drive.type', 'drive.amount', 'drive.tone', 'drive.output', 'drive.mix']),
  fx('comp', 4, 'Compressor', [
    p('comp.threshold', 'Threshold', -48, 0, -18, 'dB'),
    p('comp.ratio', 'Ratio', 1, 20, 4, ':1', { curve: 'log' }),
    p('comp.attack', 'Attack', 0.1, 100, 10, 'ms', { curve: 'log' }),
    p('comp.release', 'Release', 10, 1000, 120, 'ms', { curve: 'log' }),
    p('comp.makeup', 'Makeup', 0, 24, 0, 'dB'),
    // The track whose sound drives it (a sidechain), by track id; 0: its own.
    p('comp.sidechain', 'Sidechain', 0, 1e9, 0, '', { track: true }),
  ], ['comp.threshold', 'comp.ratio', 'comp.attack', 'comp.release', 'comp.makeup'], { reduces: true }),
  fx('chorus', 5, 'Chorus', [
    p('chorus.rate', 'Rate', 0.05, 5, 0.27, 'Hz', { curve: 'log' }),
    p('chorus.depth', 'Depth', 0, 8, 2.8, 'ms'),
    p('chorus.delay', 'Delay', 2, 30, 15, 'ms'),
    p('chorus.wet', 'Wet', 0, 1, 0.23, '%'),
    p('chorus.dry', 'Dry', 0, 1, 0.83, '%'),
  ]),
  fx('phaser', 6, 'Phaser', [
    p('phaser.rate', 'Rate', 0.02, 5, 0.4, 'Hz', { curve: 'log' }),
    p('phaser.depth', 'Depth', 0, 1, 0.7, '%'),
    p('phaser.feedback', 'Feedback', 0, 0.95, 0.4, '%'),
    p('phaser.mix', 'Mix', 0, 1, 0.5, '%'),
  ]),
  fx('delay', 7, 'Delay', [
    p('delay.time', 'Time', 0.125, 2, 0.75, 'beats', { choices: delayTimes }),
    p('delay.feedback', 'Feedback', 0, 0.95, 0.35, '%'),
    p('delay.mix', 'Mix', 0, 1, 0.25, '%'),
    p('delay.pingpong', 'Ping-pong', 0, 1, 0, '', { options: ['Off', 'On'] }),
    p('delay.tone', 'Tone', 500, 16000, 6000, 'Hz', { curve: 'log' }),
    p('delay.dry', 'Dry', 0, 1, 1, '%'),
  ], ['delay.time', 'delay.feedback', 'delay.mix', 'delay.tone', 'delay.pingpong', 'delay.dry']),
  fx('peq', 8, 'Parametric EQ', [
    ...band(1, 0, 0, 40, 0.71), ...band(2, 1, 2, 120, 0.71), ...band(3, 1, 3, 500, 1),
    ...band(4, 1, 3, 2500, 1), ...band(5, 1, 5, 8000, 0.71), ...band(6, 0, 6, 16000, 0.71),
  ], [], { graph: true }),
  fx('reverb', 9, 'Reverb', [
    p('reverb.decay', 'Decay', 0, 1, 0.6, '%'),
    p('reverb.size', 'Size', 0.5, 1.5, 1, '%'),
    p('reverb.predelay', 'Pre-delay', 0, 200, 20, 'ms'),
    p('reverb.damping', 'Damping', 1000, 16000, 6000, 'Hz', { curve: 'log' }),
    p('reverb.lowcut', 'Low cut', 20, 1000, 200, 'Hz', { curve: 'log' }),
    p('reverb.mix', 'Wet', 0, 1, 0.3, '%'),
    p('reverb.dry', 'Dry', 0, 1, 1, '%'),
  ]),
  fx('utility', 10, 'Utility', [
    p('utility.gain', 'Gain', -24, 24, 0, 'dB'),
    p('utility.width', 'Width', 0, 2, 1, '%'),
    p('utility.invert', 'Invert', 0, 3, 0, '', { options: ['None', 'Left', 'Right', 'Both'] }),
    p('utility.monoBelow', 'Mono bass', 20, 500, 20, 'Hz', { curve: 'log', format: v => v <= 21 ? 'Off' : `below ${Math.round(v)} Hz` }),
  ]),
  fx('multiband', 11, 'Multiband compressor', [
    p('multiband.lowFreq', 'Low below', 40, 800, 150, 'Hz', { curve: 'log' }),
    p('multiband.highFreq', 'High above', 1000, 12000, 2500, 'Hz', { curve: 'log' }),
    p('multiband.lowThreshold', 'Low thresh', -60, 0, -20, 'dB'),
    p('multiband.midThreshold', 'Mid thresh', -60, 0, -20, 'dB'),
    p('multiband.highThreshold', 'High thresh', -60, 0, -24, 'dB'),
    p('multiband.lowGain', 'Low gain', -12, 12, 0, 'dB'),
    p('multiband.midGain', 'Mid gain', -12, 12, 0, 'dB'),
    p('multiband.highGain', 'High gain', -12, 12, 0, 'dB'),
    p('multiband.ratio', 'Ratio', 1, 20, 3, ':1', { curve: 'log' }),
    p('multiband.attack', 'Attack', 0.1, 100, 10, 'ms', { curve: 'log' }),
    p('multiband.release', 'Release', 10, 1000, 120, 'ms', { curve: 'log' }),
    p('multiband.mix', 'Mix', 0, 1, 1, '%'),
  ], undefined, { reduces: true }),
  fx('dyneq', 12, 'Dynamic EQ', [
    p('dyneq.freq1', 'Freq 1', 30, 16000, 250, 'Hz', { curve: 'log' }),
    p('dyneq.q1', 'Width 1', 0.3, 12, 1.2, '', { curve: 'log' }),
    p('dyneq.threshold1', 'Thresh 1', -72, 0, -24, 'dB'),
    p('dyneq.range1', 'Range 1', -18, 18, -4, 'dB'),
    p('dyneq.freq2', 'Freq 2', 30, 16000, 3500, 'Hz', { curve: 'log' }),
    p('dyneq.q2', 'Width 2', 0.3, 12, 1.5, '', { curve: 'log' }),
    p('dyneq.threshold2', 'Thresh 2', -72, 0, -30, 'dB'),
    p('dyneq.range2', 'Range 2', -18, 18, -6, 'dB'),
    p('dyneq.attack', 'Attack', 0.1, 100, 5, 'ms', { curve: 'log' }),
    p('dyneq.release', 'Release', 10, 1000, 120, 'ms', { curve: 'log' }),
  ], undefined, { reduces: true }),
  fx('deess', 13, 'De-esser', [
    p('deess.freq', 'Above', 2000, 14000, 6500, 'Hz', { curve: 'log' }),
    p('deess.threshold', 'Threshold', -60, 0, -30, 'dB'),
    p('deess.range', 'At most', 0, 24, 8, 'dB'),
    p('deess.listen', 'Listen', 0, 1, 0, '', { options: ['Off', 'To the esses'] }),
  ], undefined, { reduces: true }),
  fx('gate', 14, 'Gate', [
    p('gate.threshold', 'Threshold', -80, 0, -40, 'dB'),
    p('gate.range', 'Closes by', 0, 80, 80, 'dB'),
    p('gate.attack', 'Attack', 0.1, 100, 1, 'ms', { curve: 'log' }),
    p('gate.hold', 'Hold', 0, 1000, 50, 'ms'),
    p('gate.release', 'Release', 5, 2000, 100, 'ms', { curve: 'log' }),
    p('gate.sidechain', 'Sidechain', 0, 1e9, 0, '', { track: true }),
  ], ['gate.threshold', 'gate.range', 'gate.attack', 'gate.hold', 'gate.release']),
  fx('tape', 15, 'Tape', [
    p('tape.drive', 'Drive', 0, 24, 6, 'dB'),
    p('tape.wow', 'Wow', 0, 1, 0.15, '%'),
    p('tape.flutter', 'Flutter', 0, 1, 0.1, '%'),
    p('tape.tone', 'Tone', 2000, 20000, 14000, 'Hz', { curve: 'log' }),
    p('tape.hiss', 'Hiss', 0, 1, 0, '%'),
    p('tape.output', 'Output', -24, 12, 0, 'dB'),
  ]),
  fx('space', 16, 'Space', [
    p('space.space', 'Space', 0, 6, 2, '', { options: ['Small room', 'Chamber', 'Hall', 'Cathedral', 'Spring', 'Reverse', 'A recording'] }),
    // The song sample it takes its echo from, when the space is a recording; 0: none.
    p('space.sample', 'Recording', 0, 1e9, 0, '', { sample: true }),
    p('space.length', 'Length', 0.1, 1, 0.625, '%'),
    p('space.predelay', 'Pre-delay', 0, 180, 0, 'ms'),
    p('space.lowcut', 'Low cut', 20, 1000, 100, 'Hz', { curve: 'log' }),
    p('space.highcut', 'High cut', 1000, 20000, 12000, 'Hz', { curve: 'log' }),
    p('space.mix', 'Wet', 0, 1, 0.3, '%'),
    p('space.dry', 'Dry', 0, 1, 1, '%'),
  ], ['space.space', 'space.length', 'space.predelay', 'space.lowcut', 'space.highcut', 'space.mix', 'space.dry']),
  fx('flanger', 17, 'Flanger', [
    p('flanger.rate', 'Rate', 0.02, 5, 0.2, 'Hz', { curve: 'log' }),
    p('flanger.depth', 'Depth', 0, 10, 4, 'ms'),
    p('flanger.delay', 'Delay', 0.1, 10, 0.5, 'ms', { curve: 'log' }),
    p('flanger.feedback', 'Feedback', -0.95, 0.95, 0.5, '%'),
    p('flanger.mix', 'Mix', 0, 1, 1, '%'),
  ]),
  fx('tremolo', 18, 'Tremolo and auto-pan', [
    p('tremolo.rate', 'Rate', 0.05, 30, 5, 'Hz', { curve: 'log' }),
    p('tremolo.sync', 'In time', 0, 16, 0, 'beats', { choices: syncTimes }),
    p('tremolo.depth', 'Depth', 0, 1, 0.5, '%'),
    p('tremolo.shape', 'Shape', 0, 3, 0, '', { options: ['Sine', 'Triangle', 'Square', 'Saw'] }),
    p('tremolo.apart', 'Pan', 0, 1, 0, '%'),
  ]),
  fx('crush', 19, 'Bitcrusher', [
    p('crush.bits', 'Bits', 1, 16, 8, '', { format: v => `${v.toFixed(1)} bit` }),
    p('crush.rate', 'Rate', 500, 44100, 11025, 'Hz', { curve: 'log' }),
    p('crush.mix', 'Mix', 0, 1, 1, '%'),
  ]),
  fx('transient', 20, 'Transient shaper', [
    p('transient.attack', 'Attack', -15, 15, 4, 'dB'),
    p('transient.sustain', 'Sustain', -15, 15, 0, 'dB'),
    p('transient.output', 'Output', -24, 12, 0, 'dB'),
  ]),
  fx('tune', 21, 'Pitch correction', [
    p('tune.key', 'Key', 0, 11, 0, '', { options: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] }),
    p('tune.scale', 'Scale', 0, 4, 0, '', { options: ['Every note', 'Major', 'Minor', 'Major 5-note', 'Minor 5-note'] }),
    p('tune.speed', 'Speed', 0, 400, 40, 'ms'),
    p('tune.amount', 'Amount', 0, 1, 1, '%'),
    p('tune.shift', 'Shift', -12, 12, 0, '', { integer: true, format: v => `${v > 0 ? '+' : ''}${Math.round(v)} st` }),
  ]),
  fx('clip', 22, 'Clipper', [
    p('clip.drive', 'Drive', 0, 24, 3, 'dB'),
    p('clip.ceiling', 'Ceiling', -24, 0, -1, 'dB'),
    p('clip.soft', 'Soft', 0, 1, 0.5, '%'),
  ], undefined, { reduces: true }),
  fx('grain', 23, 'Granular', [
    p('grain.size', 'Grain', 10, 500, 120, 'ms', { curve: 'log' }),
    p('grain.density', 'Density', 1, 60, 14, 'Hz', { curve: 'log' }),
    p('grain.spray', 'Spray', 0, 2000, 200, 'ms'),
    p('grain.pitch', 'Pitch', -24, 24, 0, '', { format: v => `${v > 0 ? '+' : ''}${v.toFixed(1)} st` }),
    p('grain.spread', 'Width', 0, 1, 0.7, '%'),
    p('grain.feedback', 'Feedback', 0, 0.9, 0, '%'),
    p('grain.freeze', 'Freeze', 0, 1, 0, '', { options: ['Off', 'On'] }),
    p('grain.mix', 'Mix', 0, 1, 0.5, '%'),
  ]),
  fx('rack', 24, 'Rack', [
    ...[1, 2, 3, 4].map(n => p(`rack.k${n}`, `Knob ${n}`, 0, 1, 0.5, '%')),
    p('rack.mix', 'Mix', 0, 1, 1, '%'),
  ]),
];
export const fxType = (id: string) => fxTypes.find(t => t.id === id);
// A new track's chain, and every song's before chains could change.
export const classicChain = ['eq', 'filter', 'drive', 'comp', 'chorus', 'phaser', 'delay'];
export const maxChain = 12;     // the engine's kSlots
export const slotParams = 32;   // the engine's kSlotParams

// An instance id's type: "eq2" -> "eq".
export const instanceType = (inst: string) => fxType(inst.replace(/\d+$/, ''));
// The chain a track runs, in order.
export const chainOf = (t: { chain?: string[] }) => t.chain ?? classicChain;
// A fresh instance id of a type for a chain: "eq", else "eq2", "eq3"...
export function newInstance(chain: string[], type: string): string {
  if (!chain.includes(type)) return type;
  for (let n = 2; ; n++) if (!chain.includes(`${type}${n}`)) return `${type}${n}`;
}

// Every track setting of the first instance of each effect, and the mixer's.
export const trackParams: ParamSpec[] = [...mixParams, ...fxTypes.flatMap(t => t.params)];

export const masterParams: ParamSpec[] = [
  p('master.gain', 'Master', -24, 12, 0, 'dB'),
  p('reverb.decay', 'Decay', 0, 1, 0.6, '%'),
  p('reverb.size', 'Size', 0.5, 1.5, 1, '%'),
  p('reverb.predelay', 'Pre-delay', 0, 200, 20, 'ms'),
  p('reverb.damping', 'Damping', 1000, 16000, 6000, 'Hz', { curve: 'log' }),
  p('reverb.lowcut', 'Low cut', 20, 1000, 200, 'Hz', { curve: 'log' }),
  p('reverb.level', 'Return', 0, 1.5, 1, '%'),
  p('limiter.on', 'Limiter', 0, 1, 1, '', { options: ['Off', 'On'] }),
  p('limiter.ceiling', 'Ceiling', -12, 0, -1, 'dB'),
  p('limiter.release', 'Release', 10, 1000, 150, 'ms', { curve: 'log' }),
  p('limiter.drive', 'Drive', 0, 18, 0, 'dB'),
];

export const masterParamIndex = new Map(masterParams.map((s, i) => [s.key, i]));
const mixIndex = new Map(mixParams.map((s, i) => [s.key, i]));
const firstSpecs = new Map(trackParams.map(s => [s.key, s]));
const instanceSpecs = new Map<string, ParamSpec>();
// The spec for any track key, an effect instance's ("eq2.low") and its instrument's included.
export function trackSpec(key: string): ParamSpec {
  if (isInstrumentKey(key)) return instrumentSpec(key) as ParamSpec;
  const known = firstSpecs.get(key) ?? instanceSpecs.get(key);
  if (known) return known;
  const dot = key.indexOf('.');
  const inst = key.slice(0, dot), type = instanceType(inst);
  const base = type && firstSpecs.get(`${type.id}${key.slice(dot)}`);
  if (!base) return undefined as unknown as ParamSpec;
  const spec = { ...base, key };
  instanceSpecs.set(key, spec);
  return spec;
}
// The master's settings: its own, and those of the effects in its chain, which
// carry "fx." in front so they are not taken for the shared reverb's and the
// limiter's: "fx.eq.low".
const fxKey = (key: string) => key.startsWith('fx.') ? key.slice(3) : null;
const masterFxSpecs = new Map<string, ParamSpec | undefined>();
export function masterSpec(key: string): ParamSpec {
  const own = fxKey(key);
  if (own === null) return masterParams[masterParamIndex.get(key) ?? -1];
  if (!masterFxSpecs.has(key)) {
    const spec = own.includes('.') && instanceType(own.slice(0, own.indexOf('.'))) ? trackSpec(own) : undefined;
    masterFxSpecs.set(key, spec && { ...spec, key });
  }
  return masterFxSpecs.get(key) as ParamSpec;
}
export const masterChainOf = (song: Pick<Song, 'masterChain'>) => song.masterChain ?? [];
// A setting's name with its effect's, when there is more than one: "EQ 2 Low".
export function instanceName(inst: string): string {
  const type = instanceType(inst);
  const n = inst.match(/\d+$/)?.[0];
  return `${type?.name ?? inst}${n ? ' ' + n : ''}`;
}

// The engine parameter id of a track key, given the track's chain; undefined
// if the key is not in it.
export function engineParamId(t: { chain?: string[] }, key: string): number | undefined {
  const m = mixIndex.get(key);
  if (m !== undefined) return m;
  const dot = key.indexOf('.');
  if (dot < 0) return undefined;
  const slot = chainOf(t).indexOf(key.slice(0, dot));
  const type = instanceType(key.slice(0, dot));
  if (slot < 0 || !type) return undefined;
  const i = type.params.findIndex(x => x.key === `${type.id}${key.slice(dot)}`);
  return i < 0 ? undefined : mixParams.length + slot * slotParams + i;
}

// The old fixed list, for the effect presets and Claude: the classic chain's types.
export const effects: { id: string; name: string; keys: string[] }[] = classicChain.map(id => {
  const t = fxType(id)!;
  return { id, name: t.name, keys: t.knobs };
});

// Settings that set several effects at once. Values not listed go back to their defaults.
export const effectPresets: { name: string; values: Record<string, number> }[] = [
  { name: 'Dry', values: {} },
  {
    // From the Cinderlift e-piano study (res/audio_studies/fm_classic): 8.5 kHz
    // low-pass, stereo chorus 15 ms / 2.8 ms at 0.270 and 0.293 Hz, 0.73 pi
    // apart, dry 0.83, wet 0.23; its small-room reflections become a reverb send.
    name: 'E-piano chorus (study)',
    values: { 'filter.on': 1, 'filter.type': 0, 'filter.cutoff': 8500, 'filter.resonance': 0,
      'chorus.on': 1, 'chorus.rate': 0.27, 'chorus.depth': 2.8, 'chorus.delay': 15, 'chorus.wet': 0.23, 'chorus.dry': 0.83,
      reverb: 0.12 },
  },
  { name: 'Warm bass', values: { 'eq.on': 1, 'eq.lowcut': 35, 'eq.low': 3, 'eq.lowFreq': 90, 'eq.high': -4, 'drive.on': 1, 'drive.type': 1, 'drive.amount': 9, 'drive.tone': 5000, 'drive.output': -4, 'comp.on': 1, 'comp.threshold': -20, 'comp.ratio': 4 } },
  { name: 'Lead with echo', values: { 'eq.on': 1, 'eq.lowcut': 150, 'delay.on': 1, 'delay.time': 0.75, 'delay.feedback': 0.35, 'delay.mix': 0.25, 'delay.pingpong': 1, reverb: 0.2 } },
  { name: 'Wide pad', values: { 'eq.on': 1, 'eq.lowcut': 120, 'chorus.on': 1, 'chorus.rate': 0.4, 'chorus.depth': 4, 'chorus.wet': 0.5, 'chorus.dry': 0.7, 'phaser.on': 1, 'phaser.rate': 0.1, 'phaser.mix': 0.3, reverb: 0.45 } },
  { name: 'Lo-fi', values: { 'filter.on': 1, 'filter.cutoff': 3500, 'drive.on': 1, 'drive.type': 4, 'drive.amount': 14, 'drive.output': -8, 'comp.on': 1 } },
  { name: 'Punchy drums', values: { 'eq.on': 1, 'eq.low': 2, 'eq.lowFreq': 70, 'eq.high': 2, 'eq.highFreq': 8000, 'comp.on': 1, 'comp.threshold': -16, 'comp.ratio': 4, 'comp.attack': 15, 'comp.release': 80, 'comp.makeup': 3, reverb: 0.08 } },
];

// Knob position 0..1 for a value, and back.
// Whole chains for the mix. Gentle on purpose: a mix that needs more needs it on a track.
export const masterPresets: { name: string; chain: string[]; values: Record<string, number> }[] = [
  { name: 'Gentle glue', chain: ['comp'], values: { 'comp.on': 1, 'comp.threshold': -16, 'comp.ratio': 2, 'comp.attack': 30, 'comp.release': 180, 'comp.makeup': 1 } },
  { name: 'Warm tape', chain: ['tape'], values: { 'tape.on': 1, 'tape.drive': 5, 'tape.wow': 0, 'tape.flutter': 0, 'tape.tone': 15000 } },
  { name: 'Open and wide', chain: ['peq', 'utility'], values: { 'peq.on': 1, 'peq.b1On': 1, 'peq.b1Freq': 28, 'peq.b5Gain': 1.5, 'peq.b5Freq': 9000, 'utility.on': 1, 'utility.width': 1.15, 'utility.monoBelow': 120 } },
  { name: 'Finished', chain: ['comp', 'multiband', 'clip'], values: { 'comp.on': 1, 'comp.threshold': -16, 'comp.ratio': 1.6, 'comp.attack': 30, 'comp.release': 200, 'multiband.on': 1, 'multiband.ratio': 1.8, 'multiband.lowThreshold': -18, 'multiband.midThreshold': -18, 'multiband.highThreshold': -24, 'multiband.attack': 15, 'multiband.release': 150, 'clip.on': 1, 'clip.drive': 1.5, 'clip.ceiling': -0.8 } },
];

export function toUnit(s: ParamSpec, v: number): number {
  if (s.curve === 'log') return Math.log(v / s.min) / Math.log(s.max / s.min);
  return (v - s.min) / (s.max - s.min);
}
export function fromUnit(s: ParamSpec, u: number): number {
  u = Math.min(1, Math.max(0, u));
  if (s.options || s.integer) return Math.round(s.min + u * (s.max - s.min));
  if (s.curve === 'log') return s.min * (s.max / s.min) ** u;
  return s.min + u * (s.max - s.min);
}
export function clampParam(s: ParamSpec, v: number): number {
  const x = Math.min(s.max, Math.max(s.min, v));
  return s.options || s.sample ? Math.round(x) : x;
}

export function formatParam(s: ParamSpec, v: number): string {
  if (s.format) return s.format(v);
  if (s.choices) return s.choices.reduce((a, b) => Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a)[1];
  if (s.options) return s.options[Math.round(v)] ?? String(v);
  if (s.integer) return String(Math.round(v));
  if (s.key === 'pan') return Math.abs(v) < 0.005 ? 'C' : `${Math.round(Math.abs(v) * 100)}${v < 0 ? 'L' : 'R'}`;
  switch (s.unit) {
    case 'dB': return v <= -60 ? '-∞ dB' : `${v > 0 ? '+' : ''}${v.toFixed(Math.abs(v) < 10 ? 1 : 0)} dB`;
    case 'Hz': return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${v < 10 ? v.toFixed(2) : Math.round(v)} Hz`;
    case 'ms': return `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
    case '%': return `${Math.round(v * 100)}%`;
    case ':1': return `${v.toFixed(v < 10 ? 1 : 0)}:1`;
    default: return v.toFixed(2);
  }
}

// The value a track has for a key: its own field, its stored override, or the default.
export function trackValue(t: { volumeDb: number; pan: number; fx: Record<string, number> }, key: string): number {
  if (key === 'volume') return t.volumeDb;
  if (key === 'pan') return t.pan;
  if (isInstrumentKey(key)) return instrumentValue(t as Track, key);
  return t.fx[key] ?? trackSpec(key)?.def ?? 0;
}
export function masterValue(song: { master: Record<string, number> }, key: string): number {
  return song.master[key] ?? masterSpec(key)?.def ?? 0;
}
// What automation can move on a track: the fader, pan, sends, every effect
// knob in its chain, and its instrument's settings.
const movable = (s: ParamSpec) => s.key !== 'trim' && s.key !== 'mute' && !s.options && !s.choices && !s.track && !s.sample;
export const masterAutomatable = masterParams.filter(movable);
// With the settings of the effects on the master.
export const masterAutomatableFor = (song: Pick<Song, 'masterChain'>): ParamSpec[] => [...masterAutomatable, ...chainSpecs(masterChainOf(song)).map(s => masterSpec(`fx.${s.key}`))];
const chainSpecs = (chain: string[]) => chain.flatMap(inst => {
  const type = instanceType(inst);
  return type ? type.params.filter(movable).map(s => trackSpec(`${inst}${s.key.slice(type.id.length)}`)) : [];
});
// Whether a track has a setting for automation to move.
export function canAutomate(t: Track, key: string): boolean {
  return isInstrumentKey(key) ? hasInstrumentKey(t, key) && !!instrumentSpec(key) : engineParamId(t, key) !== undefined && !!trackSpec(key);
}
export function automatableFor(t: { kind: Track['kind']; chain?: string[]; sends?: unknown[]; sound?: Track['sound'] }): ParamSpec[] {
  const sends = t.sends?.length ?? 0;
  const mix = mixParams.filter(s => movable(s) && (!s.key.startsWith('send') || Number(s.key.slice(4)) <= sends));
  return [...mix, ...chainSpecs(chainOf(t)), ...instrumentKeys(t).map(trackSpec)];
}
