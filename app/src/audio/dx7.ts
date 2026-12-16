// DX7 voices: every field of the 128-byte packed voice, by name, and the
// .syx files the DX7 sends and receives.
//
// Packed voice (VMEM, as in a 32-voice bank): six 17-byte operators, OP6
// first, then the pitch envelope, algorithm, feedback, LFO, transpose and a
// ten-character name. A single-voice dump uses the unpacked 155-byte form
// (VCED) instead. Layouts from the DX7 service manual's MIDI data format.

export interface Field {
  key: string;        // 'op1.rate1', 'algorithm', ...
  name: string;
  byte: number;       // offset in the packed voice
  shift: number;
  bits: number;
  max: number;
  min?: number;
}

export const packedSize = 128;
export const unpackedSize = 155;

// Operator fields: offset within the operator's 17 bytes.
const opFields: [string, string, number, number, number, number][] = [
  ['rate1', 'Rate 1', 0, 0, 7, 99], ['rate2', 'Rate 2', 1, 0, 7, 99], ['rate3', 'Rate 3', 2, 0, 7, 99], ['rate4', 'Rate 4', 3, 0, 7, 99],
  ['level1', 'Level 1', 4, 0, 7, 99], ['level2', 'Level 2', 5, 0, 7, 99], ['level3', 'Level 3', 6, 0, 7, 99], ['level4', 'Level 4', 7, 0, 7, 99],
  ['breakpoint', 'Break point', 8, 0, 7, 99], ['leftDepth', 'Left depth', 9, 0, 7, 99], ['rightDepth', 'Right depth', 10, 0, 7, 99],
  ['leftCurve', 'Left curve', 11, 0, 2, 3], ['rightCurve', 'Right curve', 11, 2, 2, 3],
  ['rateScaling', 'Rate scaling', 12, 0, 3, 7], ['detune', 'Detune', 12, 3, 4, 14],
  ['ampSens', 'Amp mod sens', 13, 0, 2, 3], ['velSens', 'Velocity sens', 13, 2, 3, 7],
  ['level', 'Output level', 14, 0, 7, 99],
  ['fixed', 'Fixed frequency', 15, 0, 1, 1], ['coarse', 'Coarse', 15, 1, 5, 31], ['fine', 'Fine', 16, 0, 7, 99],
];

const globalFields: [string, string, number, number, number, number][] = [
  ['pitchRate1', 'Pitch rate 1', 102, 0, 7, 99], ['pitchRate2', 'Pitch rate 2', 103, 0, 7, 99],
  ['pitchRate3', 'Pitch rate 3', 104, 0, 7, 99], ['pitchRate4', 'Pitch rate 4', 105, 0, 7, 99],
  ['pitchLevel1', 'Pitch level 1', 106, 0, 7, 99], ['pitchLevel2', 'Pitch level 2', 107, 0, 7, 99],
  ['pitchLevel3', 'Pitch level 3', 108, 0, 7, 99], ['pitchLevel4', 'Pitch level 4', 109, 0, 7, 99],
  ['algorithm', 'Algorithm', 110, 0, 5, 31], ['feedback', 'Feedback', 111, 0, 3, 7], ['oscSync', 'Oscillator key sync', 111, 3, 1, 1],
  ['lfoSpeed', 'LFO speed', 112, 0, 7, 99], ['lfoDelay', 'LFO delay', 113, 0, 7, 99],
  ['lfoPitchDepth', 'LFO pitch depth', 114, 0, 7, 99], ['lfoAmpDepth', 'LFO amp depth', 115, 0, 7, 99],
  ['lfoSync', 'LFO key sync', 116, 0, 1, 1], ['lfoWave', 'LFO wave', 116, 1, 3, 5], ['pitchSens', 'Pitch mod sens', 116, 4, 3, 7],
  ['transpose', 'Transpose', 117, 0, 6, 48],
];

export const fields = new Map<string, Field>();
for (let op = 1; op <= 6; op++)
  for (const [key, name, at, shift, bits, max] of opFields)
    fields.set(`op${op}.${key}`, { key: `op${op}.${key}`, name, byte: (6 - op) * 17 + at, shift, bits, max });
for (const [key, name, byte, shift, bits, max] of globalFields) fields.set(key, { key, name, byte, shift, bits, max });

export const lfoWaves = ['Triangle', 'Saw down', 'Saw up', 'Square', 'Sine', 'Sample & hold'];
export const curves = ['−Lin', '−Exp', '+Exp', '+Lin'];

function field(key: string): Field {
  const f = fields.get(key);
  if (!f) throw new Error(`No DX7 field ${key}`);
  return f;
}

// Reads a field. Bytes past the DX7's range are kept as stored (the engine
// plays them that way), so the reading is clamped only to the field's bits.
export function get(voice: Uint8Array, key: string): number {
  const f = field(key);
  return (voice[f.byte] >> f.shift) & ((1 << f.bits) - 1);
}

// Returns a changed copy, with the value kept to the DX7's range.
export function set(voice: Uint8Array, key: string, value: number): Uint8Array {
  return setRaw(voice, key, Math.max(0, Math.min(field(key).max, Math.round(value))));
}

// Keeps whatever fits the field's bits (packing a voice keeps it as stored).
function setRaw(voice: Uint8Array, key: string, value: number): Uint8Array {
  const f = field(key);
  const v = value & ((1 << f.bits) - 1);
  const mask = ((1 << f.bits) - 1) << f.shift;
  const out = voice.slice();
  out[f.byte] = (out[f.byte] & ~mask & 127) | (v << f.shift);
  return out;
}

export function setMany(voice: Uint8Array, values: Record<string, number>): Uint8Array {
  let out = voice;
  for (const [k, v] of Object.entries(values)) out = set(out, k, v);
  return out;
}

export function voiceName(voice: Uint8Array): string {
  return String.fromCharCode(...voice.subarray(118, 128)).replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function setVoiceName(voice: Uint8Array, name: string): Uint8Array {
  const out = voice.slice();
  const text = name.replace(/[^\x20-\x7e]/g, '?').slice(0, 10).padEnd(10, ' ');
  for (let i = 0; i < 10; i++) out[118 + i] = text.charCodeAt(i);
  return out;
}

// The DX7's INIT VOICE: one sine carrier, everything else neutral.
export function initVoice(): Uint8Array {
  const v = new Uint8Array(packedSize);
  for (let op = 0; op < 6; op++) {
    const q = op * 17;
    v[q] = v[q + 1] = v[q + 2] = v[q + 3] = 99;
    v[q + 4] = v[q + 5] = v[q + 6] = 99;
    v[q + 12] = 7 << 3;   // detune centre
    v[q + 15] = 1 << 1;   // ratio 1
  }
  v[5 * 17 + 14] = 99;    // OP1 level
  for (let i = 102; i < 106; i++) v[i] = 99;
  for (let i = 106; i < 110; i++) v[i] = 50;
  v[110] = 0;             // algorithm 1
  v[111] = 1 << 3;        // key sync on
  v[112] = 35;
  v[116] = 1 | (3 << 4);  // LFO sync, triangle, pitch sens 3
  v[117] = 24;            // no transpose
  return setVoiceName(v, 'INIT VOICE');
}

// ---- unpacked (VCED) <-> packed (VMEM) ----------------------------------------
// VCED per operator, OP6 first: R1-4, L1-4, BP, LD, RD, LC, RC, RS, AMS, KVS,
// OL, mode, coarse, fine, detune; then the pitch EG, algorithm, feedback,
// key sync, LFO speed, delay, PMD, AMD, sync, wave, PMS, transpose, name.
const vcedOp = ['rate1', 'rate2', 'rate3', 'rate4', 'level1', 'level2', 'level3', 'level4', 'breakpoint', 'leftDepth', 'rightDepth',
  'leftCurve', 'rightCurve', 'rateScaling', 'ampSens', 'velSens', 'level', 'fixed', 'coarse', 'fine', 'detune'];
const vcedGlobal = ['pitchRate1', 'pitchRate2', 'pitchRate3', 'pitchRate4', 'pitchLevel1', 'pitchLevel2', 'pitchLevel3', 'pitchLevel4',
  'algorithm', 'feedback', 'oscSync', 'lfoSpeed', 'lfoDelay', 'lfoPitchDepth', 'lfoAmpDepth', 'lfoSync', 'lfoWave', 'pitchSens', 'transpose'];

export function unpack(voice: Uint8Array): Uint8Array {
  const out = new Uint8Array(unpackedSize);
  let i = 0;
  for (let op = 6; op >= 1; op--) for (const k of vcedOp) out[i++] = get(voice, `op${op}.${k}`);
  for (const k of vcedGlobal) out[i++] = get(voice, k);
  out.set(voice.subarray(118, 128), i);
  return out;
}

export function pack(vced: Uint8Array): Uint8Array {
  let v: Uint8Array = new Uint8Array(packedSize);
  let i = 0;
  for (let op = 6; op >= 1; op--) for (const k of vcedOp) v = setRaw(v, `op${op}.${k}`, vced[i++]);
  for (const k of vcedGlobal) v = setRaw(v, k, vced[i++]);
  for (let c = 0; c < 10; c++) v[118 + c] = vced[i + c] & 127;
  return v;
}

// ---- .syx ------------------------------------------------------------------------

function checksum(data: Uint8Array): number {
  let sum = 0;
  for (const b of data) sum += b;
  return (128 - (sum & 127)) & 127;
}

export interface SyxContents { kind: 'voice' | 'bank'; voices: Uint8Array[]; checksumOk: boolean }

// Reads a single-voice dump (163 bytes) or a 32-voice bank (4104 bytes). A file
// can hold more than one message; the first voice or bank message is used.
export function readSyx(file: Uint8Array): SyxContents {
  for (let at = 0; at < file.length; at++) {
    if (file[at] !== 0xf0 || file[at + 1] !== 0x43) continue;
    const format = file[at + 3], size = (file[at + 4] << 7) | file[at + 5];
    const body = file.subarray(at + 6, at + 6 + size);
    if (body.length < size) break;
    const ok = file[at + 6 + size] === checksum(body);
    if (format === 0 && size === unpackedSize) return { kind: 'voice', voices: [pack(body)], checksumOk: ok };
    if (format === 9 && size === 4096) {
      const voices: Uint8Array[] = [];
      for (let v = 0; v < 32; v++) voices.push(body.slice(v * 128, (v + 1) * 128));
      return { kind: 'bank', voices, checksumOk: ok };
    }
  }
  throw new Error('This is not a DX7 voice or 32-voice bank (.syx)');
}

export function voiceSyx(voice: Uint8Array, channel = 0): Uint8Array {
  const body = unpack(voice);
  return Uint8Array.from([0xf0, 0x43, channel & 15, 0x00, 0x01, 0x1b, ...body, checksum(body), 0xf7]);
}

// Up to 32 voices; the rest of the bank is INIT VOICE.
export function bankSyx(voices: Uint8Array[], channel = 0): Uint8Array {
  const body = new Uint8Array(4096);
  for (let v = 0; v < 32; v++) body.set((voices[v] ?? initVoice()).subarray(0, 128), v * 128);
  return Uint8Array.from([0xf0, 0x43, channel & 15, 0x09, 0x20, 0x00, ...body, checksum(body), 0xf7]);
}
