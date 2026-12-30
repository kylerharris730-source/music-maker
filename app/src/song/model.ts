// A song, as saved in song.json. Plain data: every change goes through a
// command (commands.ts), so it can be undone, saved and, later, made by Claude.
//
// Time is in beats, where a beat is a quarter note whatever the time signature.

import { secondsBetween, beatAfter, type SignaturePoint, type TempoPoint, type Timed } from './tempo.ts';

import type { RackPatch } from '../audio/rack.ts';

export type { SignaturePoint, TempoPoint } from './tempo.ts';
export type { RackPatch } from '../audio/rack.ts';

export type EngineModel = 'fm1' | 'clean';
export type ControlKind = 'sustain' | 'bend' | 'mod';

export interface Note {
  id: number;
  pitch: number;       // MIDI note, 0..127
  start: number;       // beats from the region's start, as played
  length: number;      // beats
  velocity: number;    // 1..127
  chance?: number;     // 0..1: how likely it is to play each time round (absent: always)
  ratchet?: number;    // 2..8: it plays as that many quick repeats
}

export interface Control {
  kind: ControlKind;
  beat: number;        // from the region's start
  value: number;       // sustain 0/127, mod 0..127, bend -8192..8191
}

export interface Quantize {
  grid: number;        // beats; 0 = off
  strength: number;    // 0..1; the notes keep the timing they were played with
  swing: number;       // 0..1: every second note of the grid (or sixteenth) plays later, 50% to 75% of the pair
  groove?: Groove;     // a feel taken from a recording or another part, played on top
  grooveAmount?: number;   // 0..1 (absent: all of it)
}

// A feel: how far from the grid each step falls, and how hard it is hit. It repeats.
export interface Groove {
  name: string;
  step: number;        // beats from one step to the next
  timing: number[];    // per step: beats early (-) or late (+), under half a step
  velocity: number[];  // per step: times the note's own velocity
}

export interface Region {
  id: number;
  name: string;
  start: number;       // beats from the song's start
  length: number;      // beats
  loopLength: number;  // the content repeats every loopLength beats
  quantize: Quantize;
  notes: Note[];
  controls: Control[];
  audio?: AudioClip;   // audio tracks: the recording this region plays
  color?: string;      // "#rrggbb"; absent: its track's
  link?: number;       // regions with the same link share their notes, controls and quantize: edit one, edit all
}

// A region of an audio track plays a sample from offset onward, at its own
// speed whatever the tempo. Audio regions do not loop.
export interface AudioClip {
  sample: number;      // a song sample id
  offset: number;      // seconds into the sample at the region's start
  gainDb: number;
  fadeIn?: number;     // beats of fade at the start (absent: none)
  fadeOut?: number;    // beats of fade at the end
  // Time-stretching. With bpm set the clip follows the song's tempo: the
  // recording is laid on a beat grid of its own tempo, and warp markers pin
  // points of it to beats of that grid. Without, it plays at its own speed.
  bpm?: number;
  warp?: WarpMarker[];        // sorted; both time and beat rise
  pitch?: number;             // semitones, without changing timing
  stretch?: 'beats' | 'tones';  // how: keep hits sharp (default), or keep held notes smooth
  // Several recordings of the same part (song/takes.ts). They lie side by side
  // on one stretch of time, in seconds, which is then what `offset` and the
  // warp markers count in; `comp` says which of them is heard from when on.
  takes?: Take[];
  comp?: CompPoint[];         // sorted; the first also covers everything before it
}

export interface Take {
  id: number;
  name: string;
  sample: number;
  at: number;                 // where on the shared stretch of time its audio begins, seconds
  from: number;               // which part of the sample is this take, seconds
  length: number;
}
export interface CompPoint { at: number; take: number }   // take 0: nothing

// A point of the recording (seconds) pinned to a beat of the clip's own grid.
export interface WarpMarker { time: number; beat: number }

// ---- clip timing ---------------------------------------------------------------
// A warped clip maps its grid's beats to seconds of its recording: straight
// lines through the markers, at the clip's tempo before the first and after
// the last.

export const isStretched = (c: AudioClip) => c.bpm !== undefined;
export const isWarped = (c: AudioClip) => c.bpm !== undefined || !!c.pitch;

export function clipBeatToTime(c: AudioClip, beat: number): number {
  const spb = 60 / (c.bpm ?? 120);
  const m = c.warp ?? [];
  if (!m.length) return beat * spb;
  if (beat <= m[0].beat) return m[0].time + (beat - m[0].beat) * spb;
  for (let i = 1; i < m.length; i++) {
    if (beat <= m[i].beat) {
      const a = m[i - 1], b = m[i];
      return a.time + (beat - a.beat) / (b.beat - a.beat) * (b.time - a.time);
    }
  }
  const last = m[m.length - 1];
  return last.time + (beat - last.beat) * spb;
}

export function clipTimeToBeat(c: AudioClip, time: number): number {
  const bps = (c.bpm ?? 120) / 60;
  const m = c.warp ?? [];
  if (!m.length) return time * bps;
  if (time <= m[0].time) return m[0].beat + (time - m[0].time) * bps;
  for (let i = 1; i < m.length; i++) {
    if (time <= m[i].time) {
      const a = m[i - 1], b = m[i];
      return a.beat + (time - a.time) / (b.time - a.time) * (b.beat - a.beat);
    }
  }
  const last = m[m.length - 1];
  return last.beat + (time - last.time) * bps;
}

// Seconds into the recording heard `beats` into an audio region that starts at beat `at`.
export function clipSourceTime(song: Timed, c: AudioClip, beats: number, at: number): number {
  if (!isStretched(c)) return c.offset + secondsBetween(song, at, at + beats);
  return clipBeatToTime(c, clipTimeToBeat(c, c.offset) + beats);
}

// Beats into an audio region that starts at beat `at` when the recording reaches `time` seconds.
export function clipBeatsAt(song: Timed, c: AudioClip, time: number, at: number): number {
  if (!isStretched(c)) return beatAfter(song, at, time - c.offset) - at;
  return clipTimeToBeat(c, time) - clipTimeToBeat(c, c.offset);
}

// A recording the song uses, kept as a WAV file in the song folder's samples/.
// Stored at the engine's 44.1 kHz.
export interface SampleInfo {
  id: number;
  name: string;
  file: string;        // file name in samples/
  frames: number;
  channels: number;    // 1 or 2
  source?: string;     // where it came from, for display
}

// One of a chop sampler's 16 pads: a stretch of the sample, in frames.
export interface Slice {
  name?: string;       // what it is: "Kick"; absent: its own sample's name, or the pad's number
  start: number;
  end: number;
  pitch?: number;      // semitones
  gainDb?: number;
  reverse?: boolean;
  sample?: number;     // a sample of its own (frames are in it); absent: the sampler's
  // Its own envelope (seconds, 0..1); any left out are the sampler's.
  attack?: number; decay?: number; sustain?: number; release?: number;
  filter?: 'lowpass' | 'highpass';
  cutoff?: number;     // Hz
  resonance?: number;  // 0..1
  choke?: number;      // 1..8: a pad in a choke group cuts the others in it (open and closed hats)
}

// Classic mode: more samples across the keys and velocities (multisampling).
// Each plays its keys and velocities; the main sample plays whatever none of them does.
export interface KeyZone {
  sample: number;
  start: number; end: number;  // frames
  root: number;                // the note that plays it at its own pitch
  keyLo: number; keyHi: number;
  velLo: number; velHi: number;
  tune?: number;
  gainDb?: number;
  loopStart?: number; loopEnd?: number;   // frames it repeats while the note is held (absent: it plays once)
}

// Every sample a sampler plays.
export function samplerSamples(s: SamplerSettings): number[] {
  const ids = new Set<number>();
  if (s.sample !== null) ids.add(s.sample);
  for (const x of s.slices) if (x.sample !== undefined) ids.add(x.sample);
  for (const z of s.zones ?? []) ids.add(z.sample);
  return [...ids];
}

// The samples effects use: a Space can take its echo from a recording.
export function effectSamples(song: Pick<Song, 'tracks' | 'master'>): Set<number> {
  const ids = new Set<number>();
  for (const values of [song.master, ...song.tracks.map(t => t.fx)]) for (const [key, v] of Object.entries(values)) if (v && /(^|\.)space\d*\.sample$/.test(key)) ids.add(v);
  return ids;
}

// A sampler track. Chop mode cuts one sample across 16 pads, played by notes
// padNote..padNote+15, as on a Pocket Operator. Classic mode plays one stretch
// of the sample pitched across the keyboard, as Ableton's Simpler.
export interface SamplerSettings {
  mode: 'chop' | 'classic';
  sample: number | null;
  slices: Slice[];
  oneShot: boolean;    // chop: a pad plays its whole slice, however briefly pressed
  choke: boolean;      // a new note cuts the others
  start: number;       // classic: frames
  end: number;
  root: number;        // classic: the note that plays the sample at its own pitch
  tune: number;        // classic: semitones
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  reverse: boolean;
  gainDb: number;
  attack: number;      // seconds
  decay: number;       // seconds
  sustain: number;     // 0..1
  release: number;     // seconds
  zones?: KeyZone[];   // classic: more samples across keys and velocities
}

export const padNote = 60;
export const padCount = 16;

export function newSampler(): SamplerSettings {
  return {
    mode: 'chop', sample: null, slices: [], oneShot: true, choke: false,
    start: 0, end: 0, root: 60, tune: 0, loop: false, loopStart: 0, loopEnd: 0, reverse: false,
    gainDb: 0, attack: 0.001, decay: 0.3, sustain: 1, release: 0.08,
  };
}

export interface TrackSound {
  name: string;
  source: string;      // where it came from, for display: "FM-1 Bank A, voice 1"
  patch: string;       // the 128-byte packed DX7 voice, base64
  engine: EngineModel;
  trimDb: number;      // levels this sound against the others
  ops?: number;        // operators on: bit 5 = OP1 .. bit 0 = OP6; absent = all six
  edited?: boolean;    // changed in the sound editor since it was picked
  rack?: RackPatch;    // a modular rack instead of the FM voice (audio/rack.ts)
}

// A bus plays no notes or clips: other tracks play into it (their output) or
// send to it, and it has its own effects and fader.
export type TrackKind = 'instrument' | 'drums' | 'sampler' | 'audio' | 'bus';

// A send: a copy of the track's sound into a bus, after its effects, at the
// level its "send<n>" setting gives; before the fader if pre.
export interface Send { to: number; pre?: boolean }

// curve: how the line to the next point bends, -1..1 (song/curve.ts); absent: straight.
export interface AutomationPoint { beat: number; value: number; curve?: number }
// A control's movement over the song: values in the control's own units,
// joined by lines. Song time; moving regions takes it along when that is asked for.
export interface AutomationLane { param: string; on: boolean; points: AutomationPoint[] }

export interface Track {
  id: number;
  name: string;
  kind: TrackKind;
  sound: TrackSound;   // instrument tracks; a drum track keeps one for display
  volumeDb: number;    // -60 (silent) .. +6
  pan: number;         // -1 .. 1
  mute: boolean;
  solo: boolean;
  mono: boolean;
  glide: number;       // 0..99
  bendRange: number;   // semitones
  fx: Record<string, number>;   // effect settings and reverb send that differ from the defaults (audio/params.ts)
  kit: Record<string, number>;  // drum tracks: "part.param" settings that differ from the kit's defaults
  automation: AutomationLane[];
  regions: Region[];
  sampler?: SamplerSettings;   // sampler tracks
  folder?: number;             // the folder it is in; a folder's tracks sit together
  chain?: string[];            // its effects in order: "eq", "comp", "eq2"…; absent: the classic chain (audio/params.ts)
  racks?: Record<string, RackPatch>;   // what is in each rack effect of its chain: "rack", "rack2"…
  output?: number;             // the bus it plays into; absent: the master
  sends?: Send[];              // up to four
  color?: string;              // "#rrggbb"; absent: one picked for it by its id
  midiOut?: MidiOut;           // plays an external synth too
  input?: TrackInput;          // audio tracks: what it records; absent: the usual input
}

// Devices are kept by the names they give themselves: they come and go, and their ids change.
export interface TrackInput {
  device?: string;             // the input's name, as Windows gives it; absent: the one in Audio settings
  channels?: number[];         // one (mono) or two (stereo) of its channels, from 1; absent: its first two
  monitor?: boolean;           // hear it through the track's effects while the track is armed
}
// A MIDI output.
export interface MidiOut { port: string; channel: number; local?: boolean }   // channel 1..16; local: its own sound plays as well

// A folder groups tracks that sit next to each other, and can fold them away
// (view.folded, which is not part of undo).
export interface Folder { id: number; name: string }

export interface Marker { id: number; beat: number; name: string }

// A named stretch of the song, such as a chorus, that moves, copies and goes
// as one: everything on every track in it, automation and tempo included.
// Sections never overlap.
export interface Section { id: number; name: string; start: number; length: number; color?: string }

// A hardware knob set to turn a control. track null: a master setting.
export interface MidiMapping { channel: number; cc: number; track: number | null; key: string }

export interface SongView {
  playhead: number;
  zoom: number;              // pixels per beat in the timeline
  scrollBeat: number;
  selectedTrack: number | null;
  editingRegion: number | null;
  panel: 'editor' | 'keyboard' | 'sound' | 'effects' | 'mixer' | 'automation';
  lanes: Record<number, string>;   // track id -> the automation lane shown under it
  folded: number[];          // folders shown closed
  rollZoom: number;          // pixels per beat in the piano roll
  rollPitch: number;         // the pitch at the piano roll's vertical centre
  heights?: Record<number, number>;  // track id -> its row's height, px, when it is not the usual one
  snap?: number;                     // the timeline's grid: beats, -1 a bar, 0 off; absent: by the zoom
  follow?: boolean;                  // automation moves and copies with regions; absent: no
  ghosts?: 'all' | number[];         // tracks whose notes show faintly in the piano roll
  overview?: boolean;                // the whole-song strip shows; absent: yes
  midi?: MidiMapping[];              // hardware knobs set for this song
  steps?: Record<number, boolean>;   // track id -> its regions open in the step grid (true) or the piano roll; absent: whichever suits it
}

export interface Song {
  format: 'music-maker-song';
  version: 1;
  title: string;
  tempo: number;             // quarter notes per minute, 30..300, at the song's start
  timeSignature: [number, number];   // at the song's start
  tempoMap?: TempoPoint[];   // tempo changes after that, in order (song/tempo.ts); absent: none
  signatures?: SignaturePoint[];     // time-signature changes, in order; absent: none
  sections?: Section[];      // in order; absent: none
  automation?: AutomationLane[];     // the master's settings over time; absent: none
  loop: { on: boolean; start: number; end: number };
  metronome: boolean;
  countIn: boolean;
  punch?: boolean;           // recording keeps to the loop range while the loop is off
  markers: Marker[];
  folders: Folder[];
  tracks: Track[];
  samples: SampleInfo[];
  master: Record<string, number>;   // reverb, limiter, master gain and the master's effects ("fx.eq.low") that differ from the defaults
  masterChain?: string[];           // effects on the whole mix, before the master gain and limiter; absent: none
  masterRacks?: Record<string, RackPatch>;
  nextId: number;
  view: SongView;            // where you left off; not part of undo
}

export const maxTracks = 64;   // the engine's kTracks (engine/src/api.cpp); a test checks they agree
export const minTempo = 30;
export const maxTempo = 300;

// The song's first bar's length. Bars can differ after a time-signature change: see barAt in song/tempo.ts.
export function beatsPerBar(song: Pick<Song, 'timeSignature'>): number {
  const [count, unit] = song.timeSignature;
  return count * 4 / unit;
}

export function dbToGain(db: number): number {
  return db <= -60 ? 0 : 10 ** (db / 20);
}

export function newSong(title = 'Untitled'): Song {
  return {
    format: 'music-maker-song',
    version: 1,
    title,
    tempo: 110,
    timeSignature: [4, 4],
    loop: { on: false, start: 0, end: 16 },
    metronome: true,
    countIn: true,
    markers: [],
    folders: [],
    tracks: [],
    samples: [],
    master: {},
    nextId: 1,
    view: {
      playhead: 0, zoom: 28, scrollBeat: 0, selectedTrack: null, editingRegion: null,
      panel: 'keyboard', rollZoom: 80, rollPitch: 60, lanes: {}, folded: [],
    },
  };
}

export function regionEnd(r: Region): number { return r.start + r.length; }

// The beat a note is heard at, after the region's quantize, swing and groove, from the region's start.
export function quantized(start: number, q: Quantize): number {
  let t = start;
  if (q.grid && q.strength) {
    const target = Math.round(start / q.grid) * q.grid;
    t = start + (target - start) * q.strength;
  }
  if (q.swing) t = swung(t, q.grid > 0 && q.grid <= 0.5 ? q.grid : 0.25, q.swing);
  return q.groove ? grooved(t, q.groove, q.grooveAmount ?? 1) : t;
}

// A groove moves each of its steps early or late; what lies between two steps follows them, so notes keep their order.
export function grooved(t: number, g: Groove, amount: number): number {
  const n = g.timing.length;
  if (!n || !amount) return t;
  const at = Math.floor(t / g.step + 1e-9), x = t / g.step - at;
  const shift = (k: number) => g.timing[((k % n) + n) % n] * amount;
  return t + shift(at) * (1 - x) + shift(at + 1) * x;
}

// How hard a note is played, after the region's groove.
export function playedVelocity(n: Pick<Note, 'start' | 'velocity'>, q: Quantize): number {
  const g = q.groove;
  if (!g?.velocity.length) return n.velocity;
  const k = Math.round(n.start / g.step), size = g.velocity.length;
  const times = 1 + (g.velocity[((k % size) + size) % size] - 1) * (q.grooveAmount ?? 1);
  return Math.min(127, Math.max(1, Math.round(n.velocity * times)));
}

// Swing bends time within each pair of grid steps: the second step moves from
// halfway to as late as three quarters through the pair; what lies between follows.
export function swung(t: number, grid: number, amount: number): number {
  const pair = grid * 2;
  const base = Math.floor(t / pair + 1e-9) * pair;
  const x = t - base;
  const mid = grid * (1 + 0.5 * Math.min(1, Math.max(0, amount)));
  return base + (x < grid ? x * mid / grid : mid + (x - grid) * (pair - mid) / grid);
}

export const drumSound: TrackSound = { name: '808 Kit', source: 'FM-1 808 drums', patch: '', engine: 'fm1', trimDb: 0 };
// Sampler and audio tracks keep one for display, as drum tracks do.
export const samplerSound: TrackSound = { name: 'Sampler', source: 'Samples', patch: '', engine: 'fm1', trimDb: 0 };
export const audioSound: TrackSound = { name: 'Audio', source: 'Recordings', patch: '', engine: 'fm1', trimDb: 0 };

// The regions that share a region's notes, itself included.
export function linkedWith(song: Song, r: Region): Region[] {
  return r.link === undefined ? [r] : song.tracks.flatMap(t => t.regions.filter(x => x.link === r.link));
}

export function findRegion(song: Song, id: number): { track: Track; region: Region } | null {
  for (const track of song.tracks)
    for (const region of track.regions)
      if (region.id === id) return { track, region };
  return null;
}

export function findTrack(song: Song, id: number | null): Track | null {
  return song.tracks.find(t => t.id === id) ?? null;
}

// Bytes to and from the base64 kept in song.json.
export function patchToBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function patchFromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// A song's file with something broken in it: half written, or edited wrongly by hand.
export class DamagedSong extends Error {
  constructor(what: string) { super(`The song’s file is damaged (${what})`); }
}
const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

// Everything the app counts on in what a song holds; without it a song would open and then fail somewhere else.
function checkSong(song: Song) {
  const need = (ok: boolean, what: string) => { if (!ok) throw new DamagedSong(what); };
  const list = (x: unknown, what: string) => need(Array.isArray(x) && x.every(isObject), what);
  list(song.tracks, 'its tracks');
  list(song.samples, 'its samples');
  list(song.folders, 'its folders');
  need(song.folders.every(f => isNumber(f.id)), 'its folders');
  for (const key of ['automation', 'tempoMap', 'signatures'] as const) if (song[key] !== undefined) list(song[key], key);
  const names = (x: unknown) => x === undefined || (Array.isArray(x) && x.every(n => typeof n === 'string'));
  need(names(song.masterChain), 'the master’s effects');
  need(isNumber(song.tempo) && song.tempo > 0, 'its tempo');
  const signature = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every(n => isNumber(n) && n > 0);
  need(signature(song.timeSignature) && (song.signatures ?? []).every(p => isNumber(p.beat) && signature(p.timeSignature)), 'its time signature');
  need((song.tempoMap ?? []).every(p => isNumber(p.beat) && isNumber(p.bpm) && p.bpm > 0), 'its tempo changes');
  need(song.samples.every(s => isNumber(s.id) && typeof s.file === 'string' && isNumber(s.frames)), 'its samples');
  const lanes = (l: AutomationLane[]) => l.every(a => isObject(a) && typeof a.param === 'string' && Array.isArray(a.points) && a.points.every(p => isObject(p) && isNumber(p.beat) && isNumber(p.value)));
  need(lanes(song.automation ?? []), 'its automation');
  for (const t of song.tracks) {
    const what = `the track “${t.name}”`;
    need(isNumber(t.id) && typeof t.name === 'string' && isObject(t.sound) && isNumber(t.volumeDb) && isNumber(t.pan) && Array.isArray(t.regions), what);
    need(t.kind === undefined || ['instrument', 'drums', 'sampler', 'audio', 'bus'].includes(t.kind), what);
    need(names(t.chain), what);
    need((t.fx === undefined || isObject(t.fx)) && (t.kit === undefined || isObject(t.kit)) && (t.automation === undefined || (Array.isArray(t.automation) && lanes(t.automation))), what);
    for (const r of t.regions) {
      const at = `a region on “${t.name}”`;
      need(isObject(r) && isNumber(r.id) && isNumber(r.start) && isNumber(r.length) && r.length > 0 && isNumber(r.loopLength) && r.loopLength > 0 && Array.isArray(r.notes), at);
      need(r.audio === undefined || isObject(r.audio), at);
      need(r.notes.every(n => isObject(n) && isNumber(n.id) && isNumber(n.pitch) && isNumber(n.start) && isNumber(n.length) && isNumber(n.velocity)), at);
      need(r.controls === undefined || (Array.isArray(r.controls) && r.controls.every(c => isObject(c) && isNumber(c.beat) && isNumber(c.value))), at);
    }
  }
}

// Reads a song.json, filling anything an older or hand-edited file lacks.
// Throws DamagedSong when what is there cannot be a song.
export function parseSong(json: string): Song {
  let raw: Partial<Song>;
  try { raw = JSON.parse(json) as Partial<Song>; } catch { throw new DamagedSong(json.trim() ? 'it is cut short or garbled' : 'it is empty'); }
  if (!isObject(raw) || raw.format !== 'music-maker-song') throw new Error('Not a Music Maker song');
  if (!isNumber(raw.version) || raw.version < 1) throw new DamagedSong('its version');
  if (raw.version !== 1) throw new Error(`This song was made with a newer Music Maker (song format ${raw.version}): update the app to open it`);
  const base = newSong(raw.title ?? 'Untitled');
  const song: Song = { ...base, ...raw, view: { ...base.view, ...(raw.view ?? {}) } } as Song;
  song.samples ??= [];
  song.folders ??= [];
  checkSong(song);
  // Small things a song plays without are put right or left out.
  if (typeof song.title !== 'string') song.title = 'Untitled';
  if (!isObject(song.loop) || !isNumber(song.loop.start) || !isNumber(song.loop.end) || song.loop.start < 0 || song.loop.end <= song.loop.start) song.loop = { ...base.loop };
  song.markers = Array.isArray(song.markers) ? song.markers.filter(m => isObject(m) && isNumber(m.id) && isNumber(m.beat) && m.beat >= 0) : [];
  if (song.sections !== undefined) song.sections = Array.isArray(song.sections) ? song.sections.filter(s => isObject(s) && isNumber(s.id) && isNumber(s.start) && isNumber(s.length) && s.length > 0) : [];
  if (!song.sections?.length) delete song.sections;
  if (!isNumber(song.view.zoom) || song.view.zoom <= 0) song.view.zoom = base.view.zoom;
  if (!isNumber(song.view.scrollBeat)) song.view.scrollBeat = base.view.scrollBeat;
  let maxId = 0;
  const seen = (id: number) => { if (id > maxId) maxId = id; return id; };
  if (!isObject(song.master)) song.master = {};
  song.view.lanes ??= {};
  song.view.folded ??= [];
  for (const s of song.samples) seen(s.id);
  for (const t of song.tracks) {
    seen(t.id);
    t.kind ??= 'instrument';
    t.fx ??= {};
    t.kit ??= {};
    t.automation ??= [];
    if (t.kind === 'sampler') t.sampler = { ...newSampler(), ...(t.sampler ?? {}) };
    for (const r of t.regions) {
      seen(r.id);
      r.quantize ??= { grid: 0, strength: 1, swing: 0 };
      r.quantize.swing ??= 0;
      r.controls ??= [];
      for (const n of r.notes) seen(n.id);
      for (const k of r.audio?.takes ?? []) seen(k.id);
    }
  }
  for (const m of song.markers) seen(m.id);
  for (const s of song.sections ?? []) seen(s.id);
  // A link is a number of its own, from the same counter.
  for (const t of song.tracks) for (const r of t.regions) if (r.link !== undefined) seen(r.link);
  for (const f of song.folders) seen(f.id);
  song.nextId = Math.max(isNumber(song.nextId) ? song.nextId : 1, maxId + 1);
  return tidyFolders(song);
}

// Keeps folders consistent: each folder's tracks sit together where its first
// track is, tracks forget folders that are gone, and empty folders go.
// Returns the same song when nothing needed changing.
export function tidyFolders(song: Song): Song {
  const ids = new Set(song.folders.map(f => f.id));
  let tracks = song.tracks;
  if (tracks.some(t => t.folder !== undefined && !ids.has(t.folder))) {
    tracks = tracks.map(t => {
      if (t.folder === undefined || ids.has(t.folder)) return t;
      const { folder: _, ...rest } = t;
      return rest;
    });
  }
  const order: Track[] = [];
  const placed = new Set<number>();
  for (const t of tracks) {
    if (t.folder === undefined) { order.push(t); continue; }
    if (placed.has(t.folder)) continue;
    placed.add(t.folder);
    for (const m of tracks) if (m.folder === t.folder) order.push(m);
  }
  if (order.some((t, i) => t !== tracks[i])) tracks = order;
  const folders = song.folders.filter(f => placed.has(f.id));
  if (tracks === song.tracks && folders.length === song.folders.length) return song;
  return { ...song, tracks, folders };
}

// The tracks of one folder, in order.
export function folderTracks(song: Song, id: number): Track[] {
  return song.tracks.filter(t => t.folder === id);
}

export function serializeSong(song: Song): string {
  return JSON.stringify(song, null, 1) + '\n';
}

// ---- routing ---------------------------------------------------------------------

export const isBus = (t: Pick<Track, 'kind'>) => t.kind === 'bus';

// The tracks a track's sound goes to: its output bus and its sends' buses.
export function feeds(t: Track): number[] {
  return [...(t.output !== undefined ? [t.output] : []), ...(t.sends ?? []).map(s => s.to)];
}

// Why a track cannot play into these buses, or null if it can: each must be
// another track that is a bus, and none may feed back into this one.
export function routingProblem(song: Song, trackId: number, targets: number[]): string | null {
  const byId = new Map(song.tracks.map(t => [t.id, t]));
  for (const to of targets) {
    const bus = byId.get(to);
    if (!bus) return `No track ${to}`;
    if (!isBus(bus)) return `“${bus.name}” is not a bus`;
    if (to === trackId) return 'A bus cannot play into itself';
    // Does the bus lead back to this track?
    const seen = new Set<number>();
    const walk = (id: number): boolean => {
      if (id === trackId) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      const t = byId.get(id);
      return !!t && feeds(t).some(walk);
    };
    if (walk(to)) return `“${bus.name}” already plays into this track`;
  }
  return null;
}

// The order the engine renders tracks in: each before the buses it feeds and
// before any track whose compressor listens to it. Anything left in a loop
// goes last, in song order.
export function renderOrder(song: Song): number[] {
  const after = new Map<number, number[]>();   // track -> tracks that must come after it
  const need = new Map<number, number>();
  const ids = new Set(song.tracks.map(t => t.id));
  for (const t of song.tracks) need.set(t.id, 0);
  const edge = (from: number, to: number) => {
    if (from === to || !ids.has(from) || !ids.has(to)) return;
    after.set(from, [...(after.get(from) ?? []), to]);
    need.set(to, need.get(to)! + 1);
  };
  for (const t of song.tracks) {
    for (const to of feeds(t)) edge(t.id, to);
    for (const [key, v] of Object.entries(t.fx)) if (key.endsWith('.sidechain') && v) edge(v, t.id);
  }
  const out: number[] = [];
  const ready = song.tracks.filter(t => need.get(t.id) === 0).map(t => t.id);
  while (ready.length) {
    const id = ready.shift()!;
    out.push(id);
    for (const to of after.get(id) ?? []) {
      need.set(to, need.get(to)! - 1);
      if (need.get(to) === 0) ready.push(to);
    }
  }
  for (const t of song.tracks) if (!out.includes(t.id)) out.push(t.id);
  return out;
}

// Which tracks you hear, given mute and solo: soloing a track keeps the buses
// it plays into, and soloing a bus keeps what plays into it.
export function audibleTracks(song: Song): Set<number> {
  const byId = new Map(song.tracks.map(t => [t.id, t]));
  const soloed = song.tracks.filter(t => t.solo);
  const heard = new Set<number>();
  if (!soloed.length) {
    for (const t of song.tracks) if (!t.mute) heard.add(t.id);
    return heard;
  }
  const down = (id: number) => {           // a soloed track and the buses after it
    if (heard.has(id)) return;
    heard.add(id);
    const t = byId.get(id);
    if (t) for (const to of feeds(t)) down(to);
  };
  const up = (id: number) => {             // a soloed bus and what plays into it
    for (const t of song.tracks) if (feeds(t).includes(id) && !heard.has(t.id)) { heard.add(t.id); up(t.id); }
  };
  for (const t of soloed) { down(t.id); if (isBus(t)) up(t.id); }
  for (const id of [...heard]) if (byId.get(id)?.mute) heard.delete(id);
  return heard;
}
