// Every mixer and effect control, in the engine's order (engine/src/api.cpp).
// The song stores only values that differ from these defaults.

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
}

const p = (key: string, name: string, min: number, max: number, def: number, unit: ParamSpec['unit'], extra: Partial<ParamSpec> = {}): ParamSpec =>
  ({ key, name, min, max, def, unit, ...extra });
const onOff = (key: string) => p(key, 'On', 0, 1, 0, '', { options: ['Off', 'On'] });

export const delayTimes: [number, string][] = [
  [0.125, '1/32'], [1 / 6, '1/16T'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.375, '1/16.'], [0.5, '1/8'],
  [2 / 3, '1/4T'], [0.75, '1/8.'], [1, '1/4'], [1.5, '1/4.'], [2, '1/2'],
];

export const trackParams: ParamSpec[] = [
  p('trim', 'Trim', -30, 30, 0, 'dB'),
  p('volume', 'Volume', -60, 6, 0, 'dB'),
  p('pan', 'Pan', -1, 1, 0, ''),
  p('mute', 'Mute', 0, 1, 0, ''),
  p('reverb', 'Reverb', 0, 1, 0, '%'),
  onOff('eq.on'),
  p('eq.lowcut', 'Low cut', 20, 1000, 20, 'Hz', { curve: 'log' }),
  p('eq.low', 'Low', -15, 15, 0, 'dB'),
  p('eq.lowFreq', 'Low freq', 40, 500, 120, 'Hz', { curve: 'log' }),
  p('eq.mid', 'Mid', -15, 15, 0, 'dB'),
  p('eq.midFreq', 'Mid freq', 200, 8000, 1000, 'Hz', { curve: 'log' }),
  p('eq.midQ', 'Mid width', 0.3, 6, 1, '', { curve: 'log' }),
  p('eq.high', 'High', -15, 15, 0, 'dB'),
  p('eq.highFreq', 'High freq', 1500, 16000, 6000, 'Hz', { curve: 'log' }),
  onOff('filter.on'),
  p('filter.type', 'Type', 0, 2, 0, '', { options: ['Low-pass', 'High-pass', 'Band-pass'] }),
  p('filter.cutoff', 'Cutoff', 20, 20000, 2000, 'Hz', { curve: 'log' }),
  p('filter.resonance', 'Resonance', 0, 1, 0.2, '%'),
  onOff('drive.on'),
  p('drive.amount', 'Drive', 0, 36, 12, 'dB'),
  p('drive.type', 'Type', 0, 4, 0, '', { options: ['Soft', 'Tube', 'Hard', 'Fold', 'Crush'] }),
  p('drive.tone', 'Tone', 1000, 20000, 12000, 'Hz', { curve: 'log' }),
  p('drive.output', 'Output', -24, 6, -6, 'dB'),
  p('drive.mix', 'Mix', 0, 1, 1, '%'),
  onOff('comp.on'),
  p('comp.threshold', 'Threshold', -48, 0, -18, 'dB'),
  p('comp.ratio', 'Ratio', 1, 20, 4, ':1', { curve: 'log' }),
  p('comp.attack', 'Attack', 0.1, 100, 10, 'ms', { curve: 'log' }),
  p('comp.release', 'Release', 10, 1000, 120, 'ms', { curve: 'log' }),
  p('comp.makeup', 'Makeup', 0, 24, 0, 'dB'),
  onOff('chorus.on'),
  p('chorus.rate', 'Rate', 0.05, 5, 0.27, 'Hz', { curve: 'log' }),
  p('chorus.depth', 'Depth', 0, 8, 2.8, 'ms'),
  p('chorus.delay', 'Delay', 2, 30, 15, 'ms'),
  p('chorus.wet', 'Wet', 0, 1, 0.23, '%'),
  p('chorus.dry', 'Dry', 0, 1, 0.83, '%'),
  onOff('phaser.on'),
  p('phaser.rate', 'Rate', 0.02, 5, 0.4, 'Hz', { curve: 'log' }),
  p('phaser.depth', 'Depth', 0, 1, 0.7, '%'),
  p('phaser.feedback', 'Feedback', 0, 0.95, 0.4, '%'),
  p('phaser.mix', 'Mix', 0, 1, 0.5, '%'),
  onOff('delay.on'),
  p('delay.time', 'Time', 0.125, 2, 0.75, 'beats', { choices: delayTimes }),
  p('delay.feedback', 'Feedback', 0, 0.95, 0.35, '%'),
  p('delay.mix', 'Mix', 0, 1, 0.25, '%'),
  p('delay.pingpong', 'Ping-pong', 0, 1, 0, '', { options: ['Off', 'On'] }),
  p('delay.tone', 'Tone', 500, 16000, 6000, 'Hz', { curve: 'log' }),
];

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

export const trackParamIndex = new Map(trackParams.map((s, i) => [s.key, i]));
export const masterParamIndex = new Map(masterParams.map((s, i) => [s.key, i]));
export const trackSpec = (key: string) => trackParams[trackParamIndex.get(key) ?? -1];
export const masterSpec = (key: string) => masterParams[masterParamIndex.get(key) ?? -1];

// The effects, in the order the signal passes through them.
export const effects: { id: string; name: string; keys: string[] }[] = [
  { id: 'eq', name: 'EQ', keys: ['eq.lowcut', 'eq.low', 'eq.lowFreq', 'eq.mid', 'eq.midFreq', 'eq.midQ', 'eq.high', 'eq.highFreq'] },
  { id: 'filter', name: 'Filter', keys: ['filter.type', 'filter.cutoff', 'filter.resonance'] },
  { id: 'drive', name: 'Drive', keys: ['drive.type', 'drive.amount', 'drive.tone', 'drive.output', 'drive.mix'] },
  { id: 'comp', name: 'Compressor', keys: ['comp.threshold', 'comp.ratio', 'comp.attack', 'comp.release', 'comp.makeup'] },
  { id: 'chorus', name: 'Chorus', keys: ['chorus.rate', 'chorus.depth', 'chorus.delay', 'chorus.wet', 'chorus.dry'] },
  { id: 'phaser', name: 'Phaser', keys: ['phaser.rate', 'phaser.depth', 'phaser.feedback', 'phaser.mix'] },
  { id: 'delay', name: 'Delay', keys: ['delay.time', 'delay.feedback', 'delay.mix', 'delay.tone', 'delay.pingpong'] },
];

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
  return s.options ? Math.round(x) : x;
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
  return t.fx[key] ?? trackSpec(key)?.def ?? 0;
}
export function masterValue(song: { master: Record<string, number> }, key: string): number {
  return song.master[key] ?? masterSpec(key)?.def ?? 0;
}
// What automation can move: the fader, pan, send and every effect knob.
export const automatable = trackParams.filter(s => s.key !== 'trim' && s.key !== 'mute' && !s.options && !s.choices);
