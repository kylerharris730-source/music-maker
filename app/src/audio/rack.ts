// The modular rack's modules, as the engine has them (engine/src/rack.cpp; a
// test checks they agree), and patches: which modules, how they are set and
// what is plugged into what. A patch is an instrument track's sound, or an
// effect in a chain.
import type { ParamSpec } from './params.ts';

export interface RackModule {
  id: string;                    // its type and a number: "osc1", "filter2"
  x: number; y: number;          // where it stands, in grid squares
  p: Record<string, number>;     // settings that differ from the defaults
}
export interface RackPatch {
  modules: RackModule[];
  cables: string[];              // "osc1.out>filter1.in"
}

export interface RackType {
  id: string;
  code: number;                  // the engine's number for it
  name: string;
  group: 'Play' | 'Sound' | 'Shape' | 'Move' | 'Combine';
  hint: string;
  ins: [string, string][];       // each port's key and what it says
  outs: [string, string][];
  params: ParamSpec[];           // keys as in the engine: "cutoff"
  only?: 'instrument' | 'effect';
}

const p = (key: string, name: string, min: number, max: number, def: number, unit: ParamSpec['unit'] = '', extra: Partial<ParamSpec> = {}): ParamSpec => ({ key, name, min, max, def, unit, ...extra });
const pick = (key: string, name: string, options: string[], def = 0): ParamSpec => p(key, name, 0, options.length - 1, def, '', { options });
const semi = () => p('semi', 'Semitones', -36, 36, 0, '', { integer: true, format: v => `${v > 0 ? '+' : ''}${Math.round(v)} st` });
const cents = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v)} ct`;
const fine = () => p('fine', 'Fine', -50, 50, 0, '', { format: cents });
const semis = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`;
const octaves = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} oct`;
const unison = () => [
  p('unison', 'Unison', 1, 7, 1, '', { integer: true, format: v => `×${Math.round(v)}` }),
  p('detune', 'Detune', 0, 100, 15, '', { format: v => `${Math.round(v)} ct` }),
  p('spread', 'Width', 0, 1, 0.7, '%'),
];
export const syncTimes: [number, string][] = [[0, 'Free'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.5, '1/8'], [0.75, '1/8.'], [1, '1/4'], [2, '1/2'], [4, '1 bar'], [8, '2 bars'], [16, '4 bars']];
const stepTimes: [number, string][] = [[0.125, '1/32'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, '1 bar']];

export const rackTypes: RackType[] = [
  { id: 'keys', code: 1, name: 'Keys', group: 'Play', hint: 'The note being played: its pitch, whether it is held, and how hard', only: 'instrument',
    ins: [], outs: [['pitch', 'Pitch'], ['gate', 'Gate'], ['velocity', 'Velocity'], ['mod', 'Mod wheel'], ['random', 'Random']],
    params: [pick('mode', 'Notes', ['Many', 'One']), p('glide', 'Glide', 0, 1000, 0, 'ms')] },
  { id: 'input', code: 2, name: 'Track in', group: 'Play', hint: 'The track’s sound, for a rack used as an effect', only: 'effect', ins: [], outs: [['out', 'Sound']], params: [] },
  { id: 'knobs', code: 3, name: 'Knobs', group: 'Play', hint: 'The effect’s four knobs, 0 to 1, for automation to move', only: 'effect',
    ins: [], outs: [['k1', 'Knob 1'], ['k2', 'Knob 2'], ['k3', 'Knob 3'], ['k4', 'Knob 4']], params: [] },
  { id: 'osc', code: 4, name: 'Oscillator', group: 'Sound', hint: 'The classic analog waves, up to seven at once',
    ins: [['pitch', 'Pitch'], ['fm', 'FM'], ['width', 'Pulse width']], outs: [['out', 'Sound']],
    params: [pick('wave', 'Wave', ['Sine', 'Triangle', 'Saw', 'Pulse'], 2), semi(), fine(), p('width', 'Pulse width', 0.05, 0.95, 0.5, '%'),
      p('fmAmt', 'FM amount', 0, 48, 12, '', { format: semis }), p('widthAmt', 'Width amount', 0, 0.5, 0.3, '%'), ...unison()] },
  { id: 'wave', code: 5, name: 'Wavetable', group: 'Sound', hint: 'A wave that changes shape as its position moves',
    ins: [['pitch', 'Pitch'], ['position', 'Position'], ['fm', 'FM']], outs: [['out', 'Sound']],
    params: [pick('table', 'Table', ['Basic', 'Opening', 'Voice', 'Organ', 'Bell', 'Glass', 'Digital', 'Pulse']), semi(), fine(), p('position', 'Position', 0, 1, 0, '%'),
      p('posAmt', 'Position amount', -1, 1, 0.5, '%'), p('fmAmt', 'FM amount', 0, 48, 12, '', { format: semis }), ...unison()] },
  { id: 'chip', code: 6, name: 'Chip', group: 'Sound', hint: 'An 8-bit console: pulses, a stepped triangle, noise and quick arpeggios',
    ins: [['pitch', 'Pitch']], outs: [['out', 'Sound']],
    params: [pick('wave', 'Wave', ['Pulse 12%', 'Pulse 25%', 'Pulse 50%', 'Triangle', 'Noise', 'Buzz'], 2), semi(), fine(),
      pick('arp', 'Arpeggio', ['Off', 'Octave', 'Major', 'Minor', 'Sus 4', '7th']), p('arpRate', 'Arp speed', 4, 60, 30, 'Hz')] },
  { id: 'pluck', code: 7, name: 'String', group: 'Sound', hint: 'A plucked string',
    ins: [['pitch', 'Pitch'], ['gate', 'Pluck'], ['push', 'Push']], outs: [['out', 'Sound']],
    params: [semi(), fine(), p('decay', 'Ring', 0.05, 20, 3, '', { curve: 'log', format: v => `${v.toFixed(v < 1 ? 2 : 1)} s` }), p('bright', 'Bright', 0, 1, 0.6, '%'),
      p('pick', 'Pick place', 0.02, 0.5, 0.2, '%'), p('soft', 'Soft', 0, 1, 0.2, '%'), p('damp', 'Let go', 10, 5000, 200, 'ms', { curve: 'log' })] },
  { id: 'op', code: 8, name: 'Operator', group: 'Sound', hint: 'One FM operator: a sine whose phase another can push',
    ins: [['pitch', 'Pitch'], ['pm', 'Modulator']], outs: [['out', 'Sound']],
    params: [p('ratio', 'Ratio', 0.25, 16, 1, '', { curve: 'log', format: v => `×${v.toFixed(2)}` }), fine(), p('index', 'Depth', 0, 12, 2), p('feedback', 'Feedback', 0, 1, 0, '%')] },
  { id: 'noise', code: 9, name: 'Noise', group: 'Sound', hint: 'Hiss, wind or rumble', ins: [], outs: [['out', 'Sound']], params: [pick('colour', 'Colour', ['White', 'Pink', 'Brown'])] },
  { id: 'filter', code: 10, name: 'Filter', group: 'Shape', hint: 'Takes away the top, the bottom or both, with a peak where it cuts',
    ins: [['in', 'Sound'], ['mod1', 'Cutoff 1'], ['mod2', 'Cutoff 2']], outs: [['out', 'Sound']],
    params: [pick('type', 'Type', ['Low 12', 'Low 24', 'Ladder', 'Acid', 'High', 'Band', 'Notch'], 1), p('cutoff', 'Cutoff', 20, 20000, 1200, 'Hz', { curve: 'log' }), p('resonance', 'Resonance', 0, 1, 0.2, '%'),
      p('amt1', 'Amount 1', -8, 8, 3, '', { format: octaves }), p('amt2', 'Amount 2', -8, 8, 1, '', { format: octaves }), p('key', 'Follow keys', 0, 1, 0, '%'), p('drive', 'Drive', 0, 24, 0, 'dB')] },
  { id: 'env', code: 11, name: 'Envelope', group: 'Move', hint: 'Rises when a note starts, settles while it is held, falls when it is let go',
    ins: [['gate', 'Gate']], outs: [['out', 'Level']],
    params: [p('attack', 'Attack', 0.1, 10000, 3, 'ms', { curve: 'log' }), p('decay', 'Decay', 1, 20000, 400, 'ms', { curve: 'log' }), p('sustain', 'Sustain', 0, 1, 0.6, '%'),
      p('release', 'Release', 1, 20000, 250, 'ms', { curve: 'log' }), p('velocity', 'Velocity', 0, 1, 0.3, '%')] },
  { id: 'lfo', code: 12, name: 'LFO', group: 'Move', hint: 'A slow wave to move other things with',
    ins: [], outs: [['out', '−1 to 1'], ['plus', '0 to 1']],
    params: [pick('wave', 'Wave', ['Sine', 'Triangle', 'Saw', 'Square', 'Random', 'Drift']), p('rate', 'Rate', 0.01, 40, 4, 'Hz', { curve: 'log' }), p('sync', 'In time', 0, 16, 0, 'beats', { choices: syncTimes }),
      p('delay', 'Fade in', 0, 5000, 0, 'ms'), pick('start', 'Starts', ['Each note', 'Free'])] },
  { id: 'seq', code: 13, name: 'Sequence', group: 'Move', hint: 'Up to eight steps above or below the note, in time with the song',
    ins: [['gate', 'Gate']], outs: [['pitch', 'Pitch'], ['gate', 'Gate']],
    params: [p('steps', 'Steps', 1, 8, 4, '', { integer: true }), p('rate', 'Step', 0.125, 4, 0.25, 'beats', { choices: stepTimes }), p('length', 'Length', 0.05, 1, 0.6, '%'),
      ...Array.from({ length: 8 }, (_, i) => p(`s${i + 1}`, `Step ${i + 1}`, -24, 24, 0, '', { integer: true, format: v => `${v > 0 ? '+' : ''}${Math.round(v)}` }))] },
  { id: 'amp', code: 14, name: 'Amplifier', group: 'Shape', hint: 'Turns a sound up and down with whatever is plugged into Level',
    ins: [['in', 'Sound'], ['level', 'Level']], outs: [['out', 'Sound']], params: [p('gain', 'Gain', -60, 12, 0, 'dB'), p('pan', 'Pan', -1, 1, 0)] },
  { id: 'mix', code: 15, name: 'Mixer', group: 'Combine', hint: 'Four sounds, or four movements, into one',
    ins: [['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']], outs: [['out', 'Sound']], params: ['a', 'b', 'c', 'd'].map(k => p(k, k.toUpperCase(), 0, 1.5, 0.7, '%')) },
  { id: 'shaper', code: 16, name: 'Shaper', group: 'Shape', hint: 'Bends the wave: warm, harsh or folded',
    ins: [['in', 'Sound'], ['drive', 'Drive']], outs: [['out', 'Sound']],
    params: [pick('type', 'Type', ['Soft', 'Tube', 'Hard', 'Fold', 'Steps']), p('drive', 'Drive', 0, 36, 12, 'dB'), p('amt', 'Drive amount', -24, 24, 12, 'dB'), p('output', 'Output', -24, 6, -6, 'dB')] },
  { id: 'delay', code: 17, name: 'Short delay', group: 'Shape', hint: 'Up to a tenth of a second: chorus, flanging, combs and tubes',
    ins: [['in', 'Sound'], ['time', 'Time']], outs: [['out', 'Sound']],
    params: [p('time', 'Time', 0.1, 100, 12, 'ms', { curve: 'log' }), p('amt', 'Time amount', 0, 20, 2, 'ms'), p('feedback', 'Feedback', -0.98, 0.98, 0.3, '%'), p('tone', 'Tone', 200, 20000, 8000, 'Hz', { curve: 'log' }), p('mix', 'Mix', 0, 1, 0.5, '%')] },
  { id: 'math', code: 18, name: 'Combine', group: 'Combine', hint: 'Adds, multiplies or holds two movements, then smooths the result',
    ins: [['a', 'A'], ['b', 'B']], outs: [['out', 'Out']],
    params: [pick('mode', 'Does', ['Add', 'Multiply', 'Hold']), p('a', '× A', -2, 2, 1), p('b', '× B', -2, 2, 1), p('offset', 'Plus', -2, 2, 0), p('smooth', 'Smooth', 0, 1000, 0, 'ms')] },
  { id: 'out', code: 19, name: 'Out', group: 'Play', hint: 'What you hear', ins: [['in', 'Sound']], outs: [],
    params: [p('level', 'Level', -48, 12, -12, 'dB'), p('spread', 'Scatter', 0, 1, 0, '%')] },
];
const byId = new Map(rackTypes.map(t => [t.id, t]));
export const rackType = (type: string) => byId.get(type);
// A module's type is its name less the number.
export const typeOf = (moduleId: string): RackType | undefined => byId.get(moduleId.replace(/\d+$/, ''));
export const rackLimits = { modules: 24, cables: 64, params: 12 };

export function newModuleId(patch: RackPatch, type: string): string {
  for (let n = 1; ; n++) if (!patch.modules.some(m => m.id === `${type}${n}`)) return `${type}${n}`;
}
export const moduleValue = (m: RackModule, key: string) => m.p[key] ?? typeOf(m.id)?.params.find(x => x.key === key)?.def ?? 0;

export interface CableEnds { from: string; out: string; to: string; in: string }
// "osc1.out>filter1.in" and back. A module with one output may leave it off: "osc1>filter1.in".
export function cableEnds(text: string): CableEnds | null {
  const m = /^\s*([a-z]+\d+)(?:\.(\w+))?\s*(?:>|->|→)\s*([a-z]+\d+)(?:\.(\w+))?\s*$/i.exec(text);
  if (!m) return null;
  const from = typeOf(m[1]), to = typeOf(m[3]);
  const out = m[2] ?? from?.outs[0]?.[0], into = m[4] ?? to?.ins[0]?.[0];
  return out && into ? { from: m[1], out, to: m[3], in: into } : null;
}
export const cableText = (c: CableEnds) => `${c.from}.${c.out}>${c.to}.${c.in}`;

// A patch with everything in it valid: throws with a reason a person or an AI can act on.
export function cleanPatch(raw: { modules?: Partial<RackModule & { type: string }>[]; cables?: (string | CableEnds)[] }, as: 'instrument' | 'effect'): RackPatch {
  const list = raw.modules ?? [];
  if (list.length > rackLimits.modules) throw new Error(`A rack has room for ${rackLimits.modules} modules`);
  const modules: RackModule[] = [];
  list.forEach((m, i) => {
    let id = String(m.id ?? '');
    if (!id && m.type) id = newModuleId({ modules, cables: [] }, m.type);
    const type = typeOf(id);
    if (!type || !/^[a-z]+[1-9]\d{0,2}$/.test(id)) throw new Error(`No module called “${id || m.type}”: a module is a type and a number, like osc1. Types: ${rackTypes.map(t => t.id).join(', ')}`);
    if (modules.some(x => x.id === id)) throw new Error(`Two modules are called ${id}`);
    if (type.only && type.only !== as) throw new Error(`${type.name} is only for a rack used as an ${type.only}`);
    const values: Record<string, number> = {};
    for (const [key, v] of Object.entries(m.p ?? {})) {
      const spec = type.params.find(x => x.key === key);
      if (!spec) throw new Error(`${id} has no setting “${key}”. It has: ${type.params.map(x => x.key).join(', ') || 'none'}`);
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${id}.${key} must be a number`);
      const x = Math.min(spec.max, Math.max(spec.min, spec.options || spec.integer ? Math.round(v) : v));
      if (Math.abs(x - spec.def) > 1e-9) values[key] = x;
    }
    const at = (x: unknown, or: number) => typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(400, Math.round(x))) : or;
    modules.push({ id, x: at(m.x, (i % 5) * 9), y: at(m.y, Math.floor(i / 5) * 9), p: values });
  });
  const cables: string[] = [];
  for (const c of raw.cables ?? []) {
    const e = typeof c === 'string' ? cableEnds(c) : c;
    if (!e) throw new Error(`“${c}” is not a cable: write it as osc1.out>filter1.in`);
    const from = modules.find(m => m.id === e.from), to = modules.find(m => m.id === e.to);
    if (!from || !to) throw new Error(`A cable needs ${from ? e.to : e.from}, which is not in the rack`);
    const outs = typeOf(e.from)!.outs, ins = typeOf(e.to)!.ins;
    if (!outs.some(o => o[0] === e.out)) throw new Error(`${e.from} has no output “${e.out}”. It has: ${outs.map(o => o[0]).join(', ') || 'none'}`);
    if (!ins.some(o => o[0] === e.in)) throw new Error(`${e.to} has no input “${e.in}”. It has: ${ins.map(o => o[0]).join(', ') || 'none'}`);
    const text = cableText(e);
    if (!cables.includes(text)) cables.push(text);
  }
  if (cables.length > rackLimits.cables) throw new Error(`A rack has room for ${rackLimits.cables} cables`);
  return { modules, cables };
}

export interface RackEdit {
  set?: Record<string, Record<string, number | null>>;     // settings by module; null: back to the default
  add?: Partial<RackModule & { type: string }>[];
  remove?: string[];
  connect?: (string | CableEnds)[];
  disconnect?: (string | CableEnds)[];
  move?: Record<string, [number, number]>;
}
export function editPatch(patch: RackPatch, e: RackEdit, as: 'instrument' | 'effect'): RackPatch {
  const gone = new Set(e.remove ?? []);
  for (const id of [...gone, ...Object.keys(e.set ?? {}), ...Object.keys(e.move ?? {})]) if (![...patch.modules, ...(e.add ?? [])].some(m => m.id === id)) throw new Error(`No module ${id} in the rack. It has: ${patch.modules.map(m => m.id).join(', ')}`);
  const modules: Partial<RackModule & { type: string }>[] = [...patch.modules.filter(m => !gone.has(m.id)), ...(e.add ?? [])].map(m => {
    const p = { ...m.p } as Record<string, number>;
    for (const [k, v] of Object.entries(e.set?.[m.id ?? ''] ?? {})) if (v === null) delete p[k]; else p[k] = v;
    const at = e.move?.[m.id ?? ''];
    return { ...m, p, ...(at ? { x: at[0], y: at[1] } : {}) };
  });
  const text = (c: string | CableEnds) => { const x = typeof c === 'string' ? cableEnds(c) : c; if (!x) throw new Error(`“${c}” is not a cable: write it as osc1.out>filter1.in`); return cableText(x); };
  const off = new Set((e.disconnect ?? []).map(text));
  const cables = [...patch.cables.filter(c => { const x = cableEnds(c)!; return !off.has(c) && !gone.has(x.from) && !gone.has(x.to); }), ...(e.connect ?? [])];
  return cleanPatch({ modules, cables }, as);
}

// The patch as the engine takes it (rack.h: kPatchFloats).
export function rackData(patch: RackPatch): Float32Array {
  const out: number[] = [patch.modules.length, patch.cables.length];
  const index = new Map(patch.modules.map((m, i) => [m.id, i]));
  for (const m of patch.modules) {
    const type = typeOf(m.id)!;
    out.push(type.code);
    for (let k = 0; k < rackLimits.params; k++) out.push(type.params[k] ? moduleValue(m, type.params[k].key) : 0);
  }
  for (const text of patch.cables) {
    const c = cableEnds(text)!;
    out.push(index.get(c.from)!, typeOf(c.from)!.outs.findIndex(o => o[0] === c.out), index.get(c.to)!, typeOf(c.to)!.ins.findIndex(o => o[0] === c.in));
  }
  return Float32Array.from(out);
}

// ---- a module's settings as an instrument's: "patch.osc1.semi" -----------------
export function patchSpec(key: string): ParamSpec | undefined {
  const [, id, param] = key.split('.');
  const type = id ? typeOf(id) : undefined, spec = type?.params.find(x => x.key === param);
  return spec && { ...spec, key, name: `${type!.name} ${id.replace(/^\D+/, '')} ${spec.name.toLowerCase()}` };
}
export function patchValue(patch: RackPatch, key: string): number {
  const [, id, param] = key.split('.');
  const m = patch.modules.find(x => x.id === id);
  return m ? moduleValue(m, param) : patchSpec(key)?.def ?? 0;
}
// Which module and which setting, as the engine counts them.
export function patchIndex(patch: RackPatch, key: string): [number, number] | null {
  const [, id, param] = key.split('.');
  const m = patch.modules.findIndex(x => x.id === id), k = typeOf(id ?? '')?.params.findIndex(x => x.key === param) ?? -1;
  return m < 0 || k < 0 ? null : [m, k];
}
export const patchKeys = (patch: RackPatch) => patch.modules.flatMap(m => typeOf(m.id)!.params.map(x => `patch.${m.id}.${x.key}`));

export function newPatch(as: 'instrument' | 'effect'): RackPatch {
  return as === 'effect'
    ? { modules: [{ id: 'input1', x: 0, y: 0, p: {} }, { id: 'filter1', x: 11, y: 0, p: { cutoff: 2000 } }, { id: 'out1', x: 24, y: 0, p: { level: 0 } }], cables: ['input1.out>filter1.in', 'filter1.out>out1.in'] }
    : { modules: [{ id: 'osc1', x: 0, y: 0, p: {} }, { id: 'filter1', x: 13, y: 0, p: {} }, { id: 'amp1', x: 26, y: 0, p: {} }, { id: 'out1', x: 36, y: 0, p: {} }, { id: 'env1', x: 13, y: 12, p: {} }],
      cables: ['osc1.out>filter1.in', 'filter1.out>amp1.in', 'env1.out>amp1.level', 'env1.out>filter1.mod1', 'amp1.out>out1.in'] };
}

// ---- where modules stand -------------------------------------------------------
// In squares of 8 px. The rack's cards are drawn at exactly these sizes
// (ui/rack.ts), so tidying can leave no two over each other.
export const square = 8;
export const portWidth = 58, knobWidth = 58, knobHeight = 64, headHeight = 26, portHeight = 20;
export function moduleColumns(type: RackType): number {
  const n = type.params.length;
  return n <= 1 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 4;
}
export function moduleSize(type: RackType): { w: number; h: number } {
  const c = moduleColumns(type), rows = c ? Math.ceil(type.params.length / c) : 0;
  const w = (type.ins.length ? portWidth : 8) + (type.outs.length ? portWidth : 8) + c * knobWidth;
  return { w: Math.ceil(Math.max(w, 112) / square) * square, h: Math.ceil((headHeight + 8 + Math.max(rows * knobHeight, Math.max(type.ins.length, type.outs.length) * portHeight)) / square) * square };
}
// Lays the modules out from left to right as the sound flows, ending at Out.
export function tidyPatch(patch: RackPatch): RackPatch {
  const cables = patch.cables.map(c => cableEnds(c)!), rank = new Map<string, number>();
  const rankOf = (id: string, seen: Set<string>): number => {
    const known = rank.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    seen.add(id);
    const to = cables.filter(c => c.from === id && c.to !== id).map(c => rankOf(c.to, seen) + 1);
    const r = Math.max(0, ...to);
    seen.delete(id);
    rank.set(id, r);
    return r;
  };
  for (const m of patch.modules.filter(m => !cables.some(c => c.to === m.id))) rankOf(m.id, new Set());
  for (const m of patch.modules) rankOf(m.id, new Set());
  const columns: RackModule[][] = [];
  for (const m of patch.modules) (columns[rank.get(m.id)!] ??= []).push(m);
  const place = new Map<string, { x: number; y: number }>();
  const widths = columns.map(c => Math.max(...(c ?? []).map(m => moduleSize(typeOf(m.id)!).w), 0) / square + 5);
  let x = widths.reduce((a, b) => a + b, 0);
  columns.forEach((column, r) => {
    x -= widths[r];
    // Each beside what it plays into, as far as there is room.
    const want = (m: RackModule) => {
      const ys = cables.filter(c => c.from === m.id && place.has(c.to)).map(c => place.get(c.to)!.y + typeOf(c.to)!.ins.findIndex(i => i[0] === c.in) * 2);
      return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
    };
    let y = 0;
    for (const m of (column ?? []).map(m => ({ m, want: want(m) })).sort((a, b) => a.want - b.want)) {
      place.set(m.m.id, { x, y });
      y += moduleSize(typeOf(m.m.id)!).h / square + 2;
    }
  });
  return { ...patch, modules: patch.modules.map(m => ({ ...m, ...place.get(m.id)! })) };
}
