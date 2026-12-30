// Standard MIDI files, in and out.
//
// Out: type 1, 480 ticks a beat. The first track holds the tempo, time
// signature and markers; then one track per song track, as heard (quantize,
// swing and region loops applied), drums on channel 10.
// In: notes, sustain, mod wheel and pitch bend from each track and channel;
// channel 10 becomes a drum track.
import { compileSong, noteStride, plays } from '../audio/compile.ts';
import { barAt, barCeil, signatureAt, tempoAt, type SignaturePoint, type TempoPoint } from './tempo.ts';
import { maxTempo, maxTracks, minTempo, type Control, type ControlKind, type Song, type TrackSound } from './model.ts';
import type { Command, NoteInput } from './commands.ts';

const ppq = 480;

function vlq(n: number): number[] {
  const out = [n & 0x7f];
  while ((n >>= 7) > 0) out.unshift((n & 0x7f) | 0x80);
  return out;
}
const text = (s: string) => Array.from(new TextEncoder().encode(s));

interface Ev { tick: number; order: number; bytes: number[] }

function chunk(type: string, body: number[]): number[] {
  const n = body.length;
  return [...text(type), n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...body];
}

function trackChunk(events: Ev[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let last = 0;
  for (const e of events) { body.push(...vlq(e.tick - last), ...e.bytes); last = e.tick; }
  body.push(...vlq(0), 0xff, 0x2f, 0x00);
  return chunk('MTrk', body);
}

// range: just these beats, moved to start at 0 (the export dialog passes the
// loop range when the loop is on). Notes crossing its edges are cut to fit.
export function exportMidi(song: Song, range?: { start: number; end: number }): Uint8Array {
  const from = range?.start ?? 0, to = range?.end ?? Infinity;
  const tick = (beat: number) => Math.max(0, Math.round((beat - from) * ppq));
  const inside = (beat: number) => beat >= from && beat < to;
  const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];
  const tempoEvent = (at: number, bpm: number): Ev => ({ tick: at, order: 1, bytes: meta(0x51, (n => [(n >> 16) & 255, (n >> 8) & 255, n & 255])(Math.round(60e6 / bpm))) });
  const signatureEvent = (at: number, [count, unit]: [number, number]): Ev => ({ tick: at, order: 2, bytes: meta(0x58, [count, Math.round(Math.log2(unit)), 24, 8]) });
  const conductor: Ev[] = [
    { tick: 0, order: 0, bytes: meta(0x03, text(song.title)) },
    tempoEvent(0, tempoAt(song, from)),
    signatureEvent(0, signatureAt(song, from)),
    ...(song.signatures ?? []).filter(p => p.beat > from && inside(p.beat)).map(p => signatureEvent(tick(p.beat), p.timeSignature)),
    ...song.markers.filter(m => inside(m.beat)).map(m => ({ tick: tick(m.beat), order: 3, bytes: meta(0x06, text(m.name)) })),
  ];
  // MIDI files have no glides: one goes out as a step every sixteenth.
  let before = 0;
  for (const p of song.tempoMap ?? []) {
    if (p.glide) for (let b = Math.max(before, from) + 0.25; b < p.beat - 1e-6; b += 0.25) if (inside(b)) conductor.push(tempoEvent(tick(b), tempoAt(song, b)));
    if (p.beat > from && inside(p.beat)) conductor.push(tempoEvent(tick(p.beat), p.bpm));
    before = p.beat;
  }
  const compiled = compileSong(song, id => song.tracks.findIndex(t => t.id === id));
  const chunks = [trackChunk(conductor)];
  let channel = 0;
  song.tracks.forEach((t, slot) => {
    const ch = t.kind === 'drums' ? 9 : channel;
    if (t.kind !== 'drums') channel = channel === 8 ? 10 : (channel + 1) % 16;
    const ev: Ev[] = [{ tick: 0, order: 0, bytes: meta(0x03, text(t.name)) }];
    const n = compiled.notes;
    for (let i = 0; i < n.length; i += noteStride) {
      if (n[i + 2] !== slot || !plays(n, i, 0) || n[i + 1] <= from || n[i] >= to) continue;
      const start = tick(Math.max(n[i], from)), end = Math.max(start + 1, tick(Math.min(n[i + 1], to)));
      ev.push({ tick: start, order: 2, bytes: [0x90 | ch, n[i + 3], Math.max(1, Math.min(127, n[i + 4]))] });
      ev.push({ tick: end, order: 1, bytes: [0x80 | ch, n[i + 3], 0] });
    }
    const c = compiled.controls;
    const message = (kind: number, v: number) => kind === 1 ? (b => [0xe0 | ch, b & 0x7f, b >> 7])(Math.max(0, Math.min(16383, v + 8192)))
      : [0xb0 | ch, kind === 0 ? 64 : 1, Math.max(0, Math.min(127, v))];
    // Pedal, bend and mod wheel as they stand where the range starts.
    const before = new Map<number, number>();
    for (let i = 0; i < c.length; i += 4) {
      if (c[i + 1] !== slot) continue;
      if (c[i] < from) { before.set(c[i + 2], c[i + 3]); continue; }
      if (c[i] >= to) continue;
      ev.push({ tick: tick(c[i]), order: 1, bytes: message(c[i + 2], c[i + 3]) });
    }
    for (const [kind, v] of before) ev.push({ tick: 0, order: 1, bytes: message(kind, v) });
    chunks.push(trackChunk(ev));
  });
  const header = chunk('MThd', [0, 1, 0, chunks.length, ppq >> 8, ppq & 255]);
  return Uint8Array.from([...header, ...chunks.flat()]);
}

export interface MidiPart {
  name: string;
  channel: number;            // 0..15; 9 is drums
  notes: NoteInput[];         // beats from the song's start
  controls: Control[];
}
export interface MidiFile {
  tempo: number | null; timeSignature: [number, number] | null;    // at the start
  tempoMap: TempoPoint[]; signatures: SignaturePoint[];            // changes after it
  parts: MidiPart[]; markers: { beat: number; name: string }[];
}

export function importMidi(bytes: Uint8Array): MidiFile {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== 'MThd' || bytes.length < 14) throw new Error('Not a MIDI file');
  const division = v.getUint16(12);
  if (division & 0x8000) throw new Error('MIDI files timed in SMPTE frames are not supported');
  const count = v.getUint16(10);
  let tempo: number | null = null, timeSignature: [number, number] | null = null;
  const tempoMap: TempoPoint[] = [], signatures: SignaturePoint[] = [];
  const parts: MidiPart[] = [];
  const markers: MidiFile['markers'] = [];
  let at = 8 + v.getUint32(4);
  for (let t = 0; t < count && at + 8 <= bytes.length; t++) {
    const size = v.getUint32(at + 4);
    if (tag(at) !== 'MTrk') { at += 8 + size; t--; continue; }
    let p = at + 8;
    const end = Math.min(bytes.length, p + size);
    at = end;
    let ticks = 0, status = 0, name = '';
    const byChannel = new Map<number, MidiPart>();
    const open = new Map<number, { start: number; velocity: number }[]>();   // channel*128+pitch
    const part = (ch: number) => {
      let x = byChannel.get(ch);
      if (!x) { x = { name: '', channel: ch, notes: [], controls: [] }; byChannel.set(ch, x); }
      return x;
    };
    const read = () => {
      let n = 0, b;
      do { b = bytes[p++]; n = (n << 7) | (b & 0x7f); } while (b & 0x80 && p < end);
      return n;
    };
    const close = (ch: number, pitch: number, beat: number) => {
      const list = open.get(ch * 128 + pitch);
      const on = list?.shift();
      if (on) part(ch).notes.push({ pitch, start: on.start, length: Math.max(1 / 64, beat - on.start), velocity: on.velocity });
    };
    while (p < end) {
      ticks += read();
      const beat = ticks / division;
      let s = bytes[p];
      if (s & 0x80) { p++; if (s < 0xf0) status = s; } else s = status;
      if (s === 0xff) {
        const type = bytes[p++], len = read();
        const data = bytes.subarray(p, p + len);
        p += len;
        if (type === 0x51 && len >= 3) {
          const bpm = Math.round(60e9 / ((data[0] << 16) | (data[1] << 8) | data[2])) / 1000;
          if (tempo === null) tempo = bpm;
          else if (beat > 0) tempoMap.push({ beat, bpm });
        }
        if (type === 0x58 && len >= 2) {
          const s: [number, number] = [data[0], 2 ** data[1]];
          if (timeSignature === null) timeSignature = s;
          else if (beat > 0) signatures.push({ beat, timeSignature: s });
        }
        if (type === 0x03) name = new TextDecoder().decode(data);
        if (type === 0x06) markers.push({ beat, name: new TextDecoder().decode(data) });
        continue;
      }
      if (s === 0xf0 || s === 0xf7) { p += read(); continue; }
      const kind = s & 0xf0, ch = s & 0x0f;
      const a = bytes[p++], b = kind === 0xc0 || kind === 0xd0 ? 0 : bytes[p++];
      if (kind === 0x90 && b > 0) {
        const key = ch * 128 + a;
        if (!open.has(key)) open.set(key, []);
        if (open.get(key)!.length) close(ch, a, beat);     // a repeated note ends the last
        open.get(key)!.push({ start: beat, velocity: b });
        part(ch);
      } else if (kind === 0x80 || kind === 0x90) {
        close(ch, a, beat);
      } else if (kind === 0xb0 && (a === 64 || a === 1)) {
        part(ch).controls.push({ kind: (a === 64 ? 'sustain' : 'mod') as ControlKind, beat, value: a === 64 ? (b >= 64 ? 127 : 0) : b });
      } else if (kind === 0xe0) {
        part(ch).controls.push({ kind: 'bend', beat, value: ((b << 7) | a) - 8192 });
      }
    }
    for (const [key, list] of open) for (const on of list) {
      const ch = key >> 7;
      part(ch).notes.push({ pitch: key & 127, start: on.start, length: Math.max(1 / 64, ticks / division - on.start), velocity: on.velocity });
    }
    for (const x of byChannel.values()) {
      if (!x.notes.length) continue;
      x.name = name || (x.channel === 9 ? 'Drums' : `MIDI ${parts.length + 1}`);
      x.notes.sort((m, n) => m.start - n.start || m.pitch - n.pitch);
      parts.push(x);
    }
  }
  return { tempo, timeSignature, tempoMap, signatures, parts, markers };
}

// Adds an imported file to a song as new tracks, one region each from the
// first bar, and takes its tempo and time signature. run() applies a command
// and returns what it created (History.do inside a gesture, for one undo step).
export function addMidi(run: (cmd: Command) => number | undefined, song: () => Song, file: MidiFile,
  soundFor: (part: MidiPart) => TrackSound, drums: TrackSound): number[] {
  if (file.tempo) run({ type: 'setSong', tempo: Math.round(Math.min(maxTempo, Math.max(minTempo, file.tempo)) * 100) / 100 });
  // A signature the app has no bars for is left out; the notes come in all the same.
  const usable = ([count, unit]: [number, number]) => count >= 1 && count <= 32 && [1, 2, 4, 8, 16].includes(unit);
  if (file.timeSignature && usable(file.timeSignature)) run({ type: 'setSong', timeSignature: file.timeSignature });
  if (file.tempo) run({ type: 'setTempoMap', points: file.tempoMap });
  if (file.timeSignature) {
    for (const p of song().signatures ?? []) run({ type: 'setSignature', beat: p.beat, timeSignature: null });
    for (const p of file.signatures) if (usable(p.timeSignature)) run({ type: 'setSignature', beat: p.beat, timeSignature: p.timeSignature });
  }
  const ids: number[] = [];
  for (const part of file.parts) {
    if (song().tracks.length >= maxTracks) break;
    const isDrums = part.channel === 9;
    const id = run({ type: 'addTrack', sound: isDrums ? drums : soundFor(part), name: part.name, kind: isDrums ? 'drums' : 'instrument' });
    if (id === undefined) continue;
    ids.push(id);
    run({ type: 'addRegion', trackId: id, region: { name: part.name, start: 0, length: partLength(part, song()), notes: part.notes, controls: part.controls } });
  }
  for (const m of file.markers) run({ type: 'addMarker', beat: m.beat, name: m.name });
  return ids;
}

// Region bounds for a part: from bar 1 to the bar after its last note ends.
export function partLength(part: MidiPart, song: Pick<Song, 'timeSignature' | 'signatures'>): number {
  const last = Math.max(barAt(song, 0).length, ...part.notes.map(n => n.start + n.length), ...part.controls.map(c => c.beat));
  return barCeil(song, last);
}
