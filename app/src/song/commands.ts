// Every change to a song is one of these commands: plain data that can be
// logged, undone and, in milestone 5, sent by Claude. apply() never modifies
// the song it is given; it returns a new one that shares unchanged parts.
import {
  maxTempo, maxTracks, minTempo, newSampler, padCount, playedVelocity, samplerSamples, quantized, regionEnd, tidyFolders,
  type AudioClip, type Folder, type WarpMarker, clipSourceTime, type AutomationLane, type AutomationPoint, type Control, type ControlKind, type Groove, type Marker, type MidiOut, type Note, type Quantize, type Region,
  type SampleInfo, type SamplerSettings, type Slice, type Song, type Track, type TrackKind, type TrackSound,
  type Send, type Section, type Take, type TempoPoint, type TrackInput, routingProblem, drumSound, samplerSound, isStretched, effectSamples,
} from './model.ts';
import { barRound, beatAfter, secondsBetween } from './tempo.ts';
import { neededSamples, clipSamples, clipWindow, compWith, overlapOf, plainIfOne, tidyComp, withTakes, withoutTake } from './takes.ts';
import { liftLanes, rebuild, replaceLanes, setOptional, tidySignatures, type LaneClip, type Slice as TimeSlice } from './timeedit.ts';
import { isInstrumentKey } from '../audio/instrument.ts';
import { cleanPatch, editPatch, newPatch, type RackEdit, type RackPatch } from '../audio/rack.ts';
import { canAutomate, chainOf, classicChain, clampParam, instanceType, masterChainOf, masterSpec, maxChain, maxSends, trackSpec, type ParamSpec } from '../audio/params.ts';

export type NoteInput = Omit<Note, 'id'>;
export type RegionInput = Partial<Omit<Region, 'id' | 'notes' | 'quantize' | 'audio'>> & { notes?: NoteInput[]; quantize?: Partial<Quantize>; audio?: Partial<AudioClip> & { sample: number } };
export type TrackProps = Partial<Pick<Track, 'name' | 'volumeDb' | 'pan' | 'mute' | 'solo' | 'mono' | 'glide' | 'bendRange'>> & {
  folder?: number | null;   // into a folder (to the end of its tracks), or out of it with null
  color?: string | null;    // "#rrggbb"; null: the usual one
  midiOut?: MidiOut | null;
  input?: TrackInput | null;   // null: the usual input
};
export type RegionProps = Partial<Pick<Region, 'name' | 'start' | 'length' | 'loopLength'>> & { quantize?: Partial<Quantize>; trackId?: number; audio?: Partial<AudioClip>; color?: string | null };
export type SectionProps = Partial<Omit<Section, 'id' | 'color'>> & { color?: string | null };
// Where a region goes, or a copy of it: its new start, and its track when that changes.
export interface RegionPlace { id: number; start: number; trackId?: number }
export type SamplerValues = Partial<Omit<SamplerSettings, 'slices'>> & { slices?: Slice[] };
// A value of null puts a setting back to its default.
export type Settings = Record<string, number | null>;
// One time through a recording: the song beat it starts at, and which part of the sample it is, in seconds.
export interface Pass { beat: number; from: number; length: number }
export type NoteChange = { id: number } & Partial<Omit<Note, 'id'>>;

export type Command =
  | { type: 'setSong'; title?: string; tempo?: number; timeSignature?: [number, number]; metronome?: boolean; countIn?: boolean; punch?: boolean }
  | { type: 'setLoop'; on?: boolean; start?: number; end?: number }
  | { type: 'addMarker'; beat: number; name: string }
  | { type: 'updateMarker'; id: number; beat?: number; name?: string }
  | { type: 'removeMarker'; id: number }
  // Tempo changes after the song's start, all of them at once.
  | { type: 'setTempoMap'; points: TempoPoint[] }
  // A time signature from the bar line nearest the beat on; null takes the change there out again.
  | { type: 'setSignature'; beat: number; timeSignature: [number, number] | null }
  | { type: 'addSection'; start: number; length: number; name?: string; color?: string }
  | { type: 'updateSection'; id: number; props: SectionProps }
  | { type: 'removeSection'; id: number; contents?: boolean }    // contents: its music goes too, and what follows moves up
  | { type: 'moveSection'; id: number; to: number }              // everything in it, to a beat of the song as it is now
  | { type: 'copySection'; id: number; to?: number; linked?: boolean }   // to: left out, straight after it
  | { type: 'insertTime'; at: number; length: number }
  | { type: 'removeTime'; from: number; to: number }
  | { type: 'addTrack'; sound: TrackSound; name?: string; index?: number; kind?: TrackKind }
  | { type: 'removeTrack'; id: number }
  | { type: 'moveTrack'; id: number; index: number; folder?: number | null }   // folder: as updateTrack; left out, it stays in its folder
  | { type: 'addFolder'; name?: string; trackIds: number[] }   // the tracks gather where the first of them is
  | { type: 'updateFolder'; id: number; name: string }
  | { type: 'removeFolder'; id: number }                      // its tracks stay, out of the folder
  | { type: 'updateTrack'; id: number; props: TrackProps }
  | { type: 'setTrackSound'; id: number; sound: TrackSound }
  | { type: 'addRegion'; trackId: number; region: RegionInput }
  | { type: 'updateRegion'; id: number; props: RegionProps }
  // Several at once. automation: what the lanes under them do goes along.
  // Copies get ids in a row, from the one returned.
  | { type: 'moveRegions'; moves: RegionPlace[]; automation?: boolean }
  | { type: 'copyRegions'; copies: RegionPlace[]; linked?: boolean; automation?: boolean }
  | { type: 'unlinkRegions'; ids: number[] }
  | { type: 'mergeRegions'; ids: number[] }     // into one; one looped region: its repeats written out
  | { type: 'removeRegions'; ids: number[] }
  | { type: 'splitRegion'; id: number; beat: number }
  // A recording, put on an audio track where it was played: as takes of the clips already there, and clips of its own elsewhere.
  | { type: 'addTakes'; trackId: number; sample: number; passes: Pass[]; name?: string }
  | { type: 'compTake'; id: number; take: number; from?: number; to?: number }   // hear this take, over these song beats or everywhere; 0: none
  | { type: 'updateTake'; id: number; take: number; name: string }
  | { type: 'removeTake'; id: number; take: number }
  | { type: 'flattenTakes'; id: number; sample: number }                         // the clip plays this sample from its start instead
  | { type: 'addNotes'; regionId: number; notes: NoteInput[] }
  | { type: 'updateNotes'; regionId: number; changes: NoteChange[] }
  | { type: 'removeNotes'; regionId: number; ids: number[] }
  | { type: 'setControls'; regionId: number; kind: ControlKind; from: number; to: number; points: { beat: number; value: number }[] }
  | { type: 'setTrackParams'; id: number; values: Settings; reset?: boolean }   // reset: everything else back to default first
  | { type: 'setChain'; id: number | null; chain: string[] }      // the effects in order (id null: the master's); settings of ones left out are dropped
  // A modular rack (audio/rack.ts): the track's sound, or a rack effect in its
  // chain (id null: the master's). patch replaces it; edit changes parts of it.
  | { type: 'setRack'; id: number | null; effect?: string; patch?: Partial<RackPatch>; edit?: RackEdit }
  | { type: 'setRouting'; id: number; output?: number | null; sends?: Send[] }   // output null: the master
  | { type: 'setDrum'; id: number; values: Settings }
  | { type: 'setMaster'; values: Settings }
  | { type: 'setAutomation'; id: number | null; param: string; points?: AutomationPoint[]; on?: boolean }   // id null: the master
  | { type: 'removeAutomation'; id: number | null; param: string }
  | { type: 'addSample'; sample: Omit<SampleInfo, 'id'> }
  | { type: 'updateSample'; id: number; name: string }
  | { type: 'removeSample'; id: number }
  | { type: 'setSampler'; id: number; values: SamplerValues }
  // Between the 808 kit and a sampler, for changing a drum track's kit. Notes
  // move to the pitches that play the same drums (old pitch -> new).
  // Also between an instrument and a sampler, for its sound to come from recordings or not (sound: what it is called).
  | { type: 'setTrackKind'; id: number; kind: 'drums' | 'sampler' | 'instrument'; sound?: TrackSound; pitches?: Record<number, number> };

export class CommandError extends Error {}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const finite = (x: number, what: string) => {
  if (!Number.isFinite(x)) throw new CommandError(`${what} must be a number`);
  return x;
};
const minLength = 1 / 64;
// No song is this long (over a day at 60 BPM): a place past it is a slip, and drawing that far would hang.
const maxBeat = 99999;
const placeOf = (beat: number) => clamp(finite(beat, 'start'), 0, maxBeat);
// Notes go on tracks that play notes and recordings on audio tracks: anywhere else they would be silent.
function mustTake(t: Track, audio: boolean) {
  if (t.kind === 'bus') throw new CommandError('A bus plays other tracks, not regions of its own');
  if (audio !== (t.kind === 'audio')) throw new CommandError(audio ? `“${t.name}” plays notes: recordings go on audio tracks` : `“${t.name}” is an audio track: it plays recordings, not notes`);
}

function cleanNote(n: NoteInput, id: number): Note {
  return {
    id,
    pitch: clamp(Math.round(finite(n.pitch, 'pitch')), 0, 127),
    start: finite(n.start, 'start'),
    length: Math.max(minLength, finite(n.length, 'length')),
    velocity: clamp(Math.round(finite(n.velocity, 'velocity')), 1, 127),
    ...(n.chance != null && finite(n.chance, 'chance') < 1 ? { chance: Math.max(0, n.chance) } : {}),
    ...(n.ratchet != null && Math.round(finite(n.ratchet, 'ratchet')) > 1 ? { ratchet: Math.min(8, Math.round(n.ratchet)) } : {}),
  };
}

// Sets or clears a colour.
function withColor<T extends { color?: string }>(x: T, color: string | null | undefined): T {
  if (color === undefined) return x;
  const { color: _, ...rest } = x;
  if (color === null || color === '') return rest as T;
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new CommandError(`A colour is written #rrggbb, not ${color}`);
  return { ...x, color: color.toLowerCase() };
}
const withoutLink = (r: Region): Region => { const { link: _, ...rest } = r; return rest; };

function cleanSignature([count, unit]: [number, number]): [number, number] {
  if (![1, 2, 4, 8, 16].includes(unit) || !(count >= 1) || count > 32) throw new CommandError('Unsupported time signature');
  return [Math.round(count), unit];
}

function sortNotes(notes: Note[]): Note[] {
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

const folderCommands = new Set<Command['type']>(['addTrack', 'removeTrack', 'moveTrack', 'updateTrack', 'addFolder', 'updateFolder', 'removeFolder']);

// Applies one command. Returns the new song and any id it created.
export function apply(song: Song, cmd: Command): { song: Song; created?: number } {
  const out = run(song, cmd);
  return folderCommands.has(cmd.type) ? { ...out, song: tidyFolders(out.song) } : out;
}

// A track with its folder set, or left out of any.
function inFolder(t: Track, folder: number | null | undefined): Track {
  if (folder === undefined || folder === t.folder) return t;
  if (folder !== null) return { ...t, folder };
  const { folder: _, ...rest } = t;
  return rest;
}

function run(song: Song, cmd: Command): { song: Song; created?: number } {
  switch (cmd.type) {
    case 'setSong': {
      const next = { ...song };
      if (cmd.title !== undefined) next.title = cmd.title.trim() || 'Untitled';
      if (cmd.tempo !== undefined) next.tempo = clamp(finite(cmd.tempo, 'tempo'), minTempo, maxTempo);
      if (cmd.timeSignature) {
        next.timeSignature = cleanSignature(cmd.timeSignature);
        if (song.signatures) setOptional(next, 'signatures', tidySignatures(next.timeSignature, song.signatures));
      }
      if (cmd.metronome !== undefined) next.metronome = cmd.metronome;
      if (cmd.countIn !== undefined) next.countIn = cmd.countIn;
      if (cmd.punch) next.punch = true; else if (cmd.punch !== undefined) delete next.punch;
      return { song: next };
    }
    case 'setLoop': {
      const loop = { ...song.loop };
      if (cmd.on !== undefined) loop.on = cmd.on;
      if (cmd.start !== undefined) loop.start = Math.max(0, finite(cmd.start, 'loop start'));
      if (cmd.end !== undefined) loop.end = Math.max(0, finite(cmd.end, 'loop end'));
      if (loop.end < loop.start) [loop.start, loop.end] = [loop.end, loop.start];
      if (loop.end - loop.start < minLength) loop.end = loop.start + 1;
      return { song: { ...song, loop } };
    }
    case 'addMarker': {
      const id = song.nextId;
      const marker: Marker = { id, beat: Math.max(0, finite(cmd.beat, 'beat')), name: cmd.name };
      const markers = [...song.markers, marker].sort((a, b) => a.beat - b.beat);
      return { song: { ...song, markers, nextId: id + 1 }, created: id };
    }
    case 'updateMarker': {
      const markers = song.markers.map(m => m.id !== cmd.id ? m : {
        ...m,
        beat: cmd.beat !== undefined ? Math.max(0, finite(cmd.beat, 'beat')) : m.beat,
        name: cmd.name ?? m.name,
      }).sort((a, b) => a.beat - b.beat);
      return { song: { ...song, markers } };
    }
    case 'removeMarker':
      return { song: { ...song, markers: song.markers.filter(m => m.id !== cmd.id) } };

    case 'setTempoMap': {
      const next = { ...song }, points: TempoPoint[] = [];
      for (const p of [...cmd.points].sort((a, b) => a.beat - b.beat)) {
        const beat = finite(p.beat, 'beat'), bpm = clamp(finite(p.bpm, 'tempo'), minTempo, maxTempo);
        // A change at the very start is the song's own tempo.
        if (beat <= 1e-6) next.tempo = bpm;
        else points.push({ beat, bpm, ...(p.glide ? { glide: true } : {}) });
      }
      // At one beat: where a glide arrives, then where it jumps to; of the rest, the last.
      const same = (a?: TempoPoint, b?: TempoPoint) => !!a && !!b && Math.abs(a.beat - b.beat) < 1e-6;
      setOptional(next, 'tempoMap', points.filter((p, i) => !same(p, points[i + 1]) || (!!p.glide && !same(p, points[i - 1]))));
      return { song: next };
    }
    case 'setSignature': {
      const at = Math.max(0, finite(cmd.beat, 'beat'));
      const others = (song.signatures ?? []).filter(p => Math.abs(p.beat - at) > 1e-6);
      const beat = barRound({ timeSignature: song.timeSignature, signatures: others }, at);
      const next = { ...song }, list = others.filter(p => Math.abs(p.beat - beat) > 1e-6 || !cmd.timeSignature);
      if (cmd.timeSignature) {
        const timeSignature = cleanSignature(cmd.timeSignature);
        if (beat <= 1e-6) next.timeSignature = timeSignature; else list.push({ beat, timeSignature });
      }
      setOptional(next, 'signatures', tidySignatures(next.timeSignature, list.sort((a, b) => a.beat - b.beat)));
      return { song: next };
    }

    case 'addSection': {
      const start = placeOf(cmd.start), list = song.sections ?? [];
      if (list.some(s => start > s.start - 1e-6 && start < s.start + s.length - 1e-6)) throw new CommandError('There is a section there already');
      const room = Math.min(...list.filter(s => s.start > start).map(s => s.start - start), Infinity);
      const id = song.nextId;
      const section = withColor<Section>({ id, name: cmd.name?.trim() || `Section ${list.length + 1}`, start, length: Math.max(minLength, Math.min(room, maxBeat, finite(cmd.length, 'length'))) }, cmd.color);
      return { song: { ...song, sections: [...list, section].sort((a, b) => a.start - b.start), nextId: id + 1 }, created: id };
    }
    case 'updateSection': {
      const s = sectionOf(song, cmd.id), p = cmd.props;
      const others = song.sections!.filter(x => x !== s);
      const before = Math.max(0, ...others.filter(x => x.start < s.start).map(x => x.start + x.length));
      const after = Math.min(...others.filter(x => x.start > s.start).map(x => x.start), Infinity);
      const start = clamp(placeOf(p.start ?? s.start), before, after - minLength);
      const length = clamp(finite(p.length ?? s.length, 'length'), minLength, Math.min(maxBeat, after - start));
      const next = withColor<Section>({ ...s, name: p.name?.trim() || s.name, start, length }, p.color);
      return { song: { ...song, sections: song.sections!.map(x => x === s ? next : x) } };
    }
    case 'removeSection': {
      const s = sectionOf(song, cmd.id);
      if (cmd.contents) return { song: cutTime(song, [{ from: 0, to: s.start }, { from: s.start + s.length, to: Infinity }]) };
      const next = { ...song };
      setOptional(next, 'sections', song.sections!.filter(x => x !== s));
      return { song: next };
    }
    case 'moveSection': {
      const s = sectionOf(song, cmd.id), end = s.start + s.length, to = betweenSections(song, placeOf(cmd.to), s);
      if (to >= s.start && to <= end) return { song };
      return { song: cutTime(song, to < s.start
        ? [{ from: 0, to }, { from: s.start, to: end }, { from: to, to: s.start }, { from: end, to: Infinity }]
        : [{ from: 0, to: s.start }, { from: end, to }, { from: s.start, to: end }, { from: to, to: Infinity }]) };
    }
    case 'copySection': {
      const s = sectionOf(song, cmd.id), end = s.start + s.length;
      const wanted = cmd.to === undefined ? end : betweenSections(song, placeOf(cmd.to), s);
      const to = wanted > s.start && wanted < end ? end : wanted;
      const next = cutTime(song, [{ from: 0, to }, { from: s.start, to: end, copy: true }, { from: to, to: Infinity }], cmd.linked);
      return { song: next, created: next.sections!.find(x => Math.abs(x.start - to) < 1e-6)?.id };
    }
    case 'insertTime': {
      const at = placeOf(cmd.at), silence = Math.min(maxBeat, finite(cmd.length, 'length'));
      if (silence < minLength) return { song };
      return { song: cutTime(song, [{ from: 0, to: at }, { silence }, { from: at, to: Infinity }]) };
    }
    case 'removeTime': {
      const from = Math.max(0, finite(cmd.from, 'beat')), to = finite(cmd.to, 'beat');
      if (to - from < minLength) return { song };
      return { song: cutTime(song, [{ from: 0, to: from }, { from: to, to: Infinity }]) };
    }

    case 'addTrack': {
      if (song.tracks.length >= maxTracks) throw new CommandError(`A song can have ${maxTracks} tracks`);
      const id = song.nextId;
      const track: Track = {
        id, name: cmd.name ?? (cmd.kind === 'bus' ? 'Bus' : cmd.sound.name), kind: cmd.kind ?? 'instrument', sound: cleanSound(cmd.sound),
        volumeDb: 0, pan: 0, mute: false, solo: false, mono: false, glide: 0, bendRange: 2,
        fx: {}, kit: {}, automation: [], regions: [],
        ...(cmd.kind === 'sampler' ? { sampler: newSampler() } : {}),
      };
      const tracks = [...song.tracks];
      const at = clamp(cmd.index ?? tracks.length, 0, tracks.length);
      // A track added just below one in a folder joins that folder.
      const above = cmd.index !== undefined ? tracks[at - 1] : undefined;
      tracks.splice(at, 0, above?.folder !== undefined ? { ...track, folder: above.folder } : track);
      return { song: { ...song, tracks, nextId: id + 1 }, created: id };
    }
    case 'removeTrack':
      // Whatever played into it, sent to it or listened to it lets go.
      return { song: { ...song, tracks: song.tracks.filter(t => t.id !== cmd.id).map(t => forgetTrack(t, cmd.id)),
        master: Object.values(song.master).includes(cmd.id) ? Object.fromEntries(Object.entries(song.master).filter(([k, v]) => !(k.endsWith('.sidechain') && v === cmd.id))) : song.master } };
    case 'moveTrack': {
      const tracks = song.tracks.filter(t => t.id !== cmd.id);
      const track = song.tracks.find(t => t.id === cmd.id);
      if (!track) return { song };
      if (cmd.folder != null && !song.folders.some(f => f.id === cmd.folder)) throw new CommandError('No such folder');
      tracks.splice(clamp(cmd.index, 0, tracks.length), 0, inFolder(track, cmd.folder));
      return { song: { ...song, tracks } };
    }
    case 'addFolder': {
      const members = song.tracks.filter(t => cmd.trackIds.includes(t.id));
      if (!members.length) throw new CommandError('A folder needs at least one track');
      const id = song.nextId;
      const folder: Folder = { id, name: cmd.name?.trim() || 'Folder' };
      // The block goes where the first chosen track is; tidyFolders gathers the rest.
      const tracks = song.tracks.map(t => cmd.trackIds.includes(t.id) ? { ...t, folder: id } : t);
      return { song: { ...song, tracks, folders: [...song.folders, folder], nextId: id + 1 }, created: id };
    }
    case 'updateFolder': {
      if (!song.folders.some(f => f.id === cmd.id)) throw new CommandError('No such folder');
      const folders = song.folders.map(f => f.id !== cmd.id ? f : { ...f, name: cmd.name.trim() || f.name });
      return { song: { ...song, folders } };
    }
    case 'removeFolder':
      return { song: { ...song, folders: song.folders.filter(f => f.id !== cmd.id), tracks: song.tracks.map(t => t.folder === cmd.id ? inFolder(t, null) : t) } };
    case 'updateTrack': {
      const p = cmd.props;
      if (p.folder !== undefined) {
        const t = song.tracks.find(x => x.id === cmd.id);
        if (!t) throw new CommandError('No such track');
        if (p.folder !== null && !song.folders.some(f => f.id === p.folder)) throw new CommandError('No such folder');
        if (p.folder !== (t.folder ?? null)) {
          // Into a folder: after its last track. Out of one: just below it.
          const rest = song.tracks.filter(x => x.id !== t.id);
          const block = (p.folder ?? t.folder)!;
          const last = rest.reduce((at, x, i) => x.folder === block ? i : at, -1);
          rest.splice(last + 1, 0, inFolder(t, p.folder));
          song = { ...song, tracks: rest };
        }
      }
      const midiOut = p.midiOut && { port: String(p.midiOut.port), channel: clamp(Math.round(finite(p.midiOut.channel, 'channel')), 1, 16), ...(p.midiOut.local ? { local: true } : {}) };
      const input = p.input && cleanInput(p.input);
      return mapTrack(song, cmd.id, t => withInput(withMidiOut(withColor<Track>({
        ...t,
        ...(p.name !== undefined ? { name: p.name.trim() || t.name } : {}),
        ...(p.volumeDb !== undefined ? { volumeDb: clamp(finite(p.volumeDb, 'volume'), -60, 6) } : {}),
        ...(p.pan !== undefined ? { pan: clamp(finite(p.pan, 'pan'), -1, 1) } : {}),
        ...(p.mute !== undefined ? { mute: p.mute } : {}),
        ...(p.solo !== undefined ? { solo: p.solo } : {}),
        ...(p.mono !== undefined ? { mono: p.mono } : {}),
        ...(p.glide !== undefined ? { glide: clamp(Math.round(p.glide), 0, 99) } : {}),
        ...(p.bendRange !== undefined ? { bendRange: clamp(Math.round(p.bendRange), 0, 24) } : {}),
      }, p.color), midiOut), input));
    }
    case 'setTrackSound':
      return mapTrack(song, cmd.id, t => withSound(t, {
        ...t, sound: cleanSound(cmd.sound),
        // A track still named after its old sound takes the new sound's name.
        name: t.name === t.sound.name ? cmd.sound.name : t.name,
      }));

    case 'addRegion': {
      const onto = song.tracks.find(t => t.id === cmd.trackId);
      if (!onto) throw new CommandError('No such track');
      mustTake(onto, !!cmd.region.audio);
      const id = song.nextId;
      let nextId = id + 1;
      const r = cmd.region;
      const length = clamp(finite(r.length ?? 4, 'length'), minLength, maxBeat);
      const audio = r.audio ? cleanClip(song, r.audio, length) : undefined;
      const region: Region = {
        id,
        name: r.name ?? '',
        start: placeOf(r.start ?? 0),
        length,
        loopLength: audio ? length : Math.max(minLength, r.loopLength ?? length),
        quantize: cleanQuantize(r.quantize ?? {}),
        notes: audio ? [] : sortNotes((r.notes ?? []).map(n => cleanNote(n, nextId++))),
        controls: audio ? [] : sortControls(r.controls ?? []),
        ...(audio ? { audio } : {}),
        ...(r.color ? withColor<{ color?: string }>({}, r.color) : {}),
      };
      const next = mapTrack({ ...song, nextId }, cmd.trackId, t => ({ ...t, regions: sortRegions([...t.regions, region]) }));
      return { song: next.song, created: id };
    }
    case 'updateRegion': {
      const found = locate(song, cmd.id);
      if (!found) throw new CommandError('No such region');
      const p = cmd.props;
      const old = found.region;
      const region: Region = {
        ...withColor(old, p.color),
        ...(p.name !== undefined ? { name: p.name } : {}),
        ...(p.start !== undefined ? { start: placeOf(p.start) } : {}),
        ...(p.length !== undefined ? { length: clamp(finite(p.length, 'length'), minLength, maxBeat) } : {}),
        ...(p.loopLength !== undefined ? { loopLength: Math.max(minLength, finite(p.loopLength, 'loop length')) } : {}),
        ...(p.quantize !== undefined ? { quantize: cleanQuantize({ ...old.quantize, ...p.quantize }) } : {}),
        ...(p.audio !== undefined && old.audio ? { audio: { ...(p.audio.sample !== undefined && !p.audio.takes ? { ...old.audio, takes: undefined, comp: undefined } : old.audio), ...p.audio } } : {}),
      };
      // Fades never run past the region, however it was resized.
      if (region.audio) { region.audio = cleanClip(song, region.audio, region.length); region.loopLength = region.length; }
      const targetTrack = p.trackId ?? found.track.id;
      const onto = song.tracks.find(t => t.id === targetTrack);
      if (!onto) throw new CommandError('No such track');
      mustTake(onto, !!region.audio);
      const tracks = song.tracks.map(t => {
        let regions = t.regions;
        if (t.id === found.track.id) regions = regions.filter(r => r.id !== cmd.id);
        if (t.id === targetTrack) regions = sortRegions([...regions, region]);
        return regions === t.regions ? t : { ...t, regions };
      });
      return { song: p.quantize !== undefined ? shareLink({ ...song, tracks }, region) : { ...song, tracks } };
    }
    case 'moveRegions': return placeRegions(song, cmd.moves, false, false, !!cmd.automation);
    case 'copyRegions': return placeRegions(song, cmd.copies, true, !!cmd.linked, !!cmd.automation);
    case 'unlinkRegions': {
      let nextId = song.nextId;
      const ids = new Set(cmd.ids);
      // Notes of its own from here on, so with ids of their own.
      const tracks = song.tracks.map(t => t.regions.some(r => ids.has(r.id) && r.link !== undefined)
        ? { ...t, regions: t.regions.map(r => ids.has(r.id) && r.link !== undefined ? { ...withoutLink(r), notes: r.notes.map(n => ({ ...n, id: nextId++ })) } : r) } : t);
      return { song: dropLoneLinks({ ...song, tracks, nextId }) };
    }
    case 'mergeRegions': return mergeRegions(song, cmd.ids);
    case 'removeRegions': {
      const ids = new Set(cmd.ids);
      const tracks = song.tracks.map(t => t.regions.some(r => ids.has(r.id))
        ? { ...t, regions: t.regions.filter(r => !ids.has(r.id)) } : t);
      return { song: dropLoneLinks({ ...song, tracks }) };
    }
    case 'splitRegion': {
      const found = locate(song, cmd.id);
      if (!found) throw new CommandError('No such region');
      const r = found.region;
      const at = cmd.beat - r.start;
      if (at <= minLength || at >= r.length - minLength) return { song };
      // The left part keeps the region; the right part gets a copy of the
      // content, shifted so the same notes land at the same song times.
      // Looped regions become plain regions holding the repeats they showed.
      let nextId = song.nextId;
      const rightId = nextId++;
      const both = (left: Region, right: Region) => ({
        song: { ...song, nextId, tracks: song.tracks.map(t => t.id !== found.track.id ? t
          : { ...t, regions: sortRegions([...t.regions.filter(x => x.id !== r.id), left, right]) }) },
        created: rightId,
      });
      if (!r.audio && r.length > r.loopLength + 1e-6 && Math.abs(at / r.loopLength - Math.round(at / r.loopLength)) < 1e-6) {
        // Between two repeats: both parts go on looping (and stay linked).
        const rest = r.length - at;
        return both({ ...r, length: at }, { ...r, id: rightId, start: r.start + at, length: rest,
          notes: r.link !== undefined ? r.notes : r.notes.map(n => ({ ...n, id: nextId++ })) });
      }
      if (r.audio) {
        // The left part keeps the fade in, the right part the fade out.
        const left: Region = { ...r, length: at, loopLength: at, audio: cleanClip(song, { ...r.audio, fadeOut: 0 }, at) };
        const right: Region = { ...r, id: rightId, start: r.start + at, length: r.length - at, loopLength: r.length - at,
          audio: cleanClip(song, { ...r.audio, offset: clipSourceTime(song, r.audio, at, r.start), fadeIn: 0 }, r.length - at) };
        return both(left, right);
      }
      const expanded = r.length > r.loopLength ? expandLoop(r) : r;
      const leftNotes = expanded.notes.filter(n => n.start < at);
      // The repeats written out are new notes; the first time round keeps its ids.
      const seen = new Set<number>();
      const ownIds = (l: Note[]) => l.map(n => { if (!seen.has(n.id)) { seen.add(n.id); return n; } return { ...n, id: nextId++ }; });
      const rightNotes = expanded.notes.filter(n => n.start >= at)
        .map(n => ({ ...n, id: nextId++, start: n.start - at }));
      // A linked left part goes on sharing its notes, just shown shorter; the right part starts elsewhere in them, so it is on its own.
      const left: Region = r.link !== undefined ? { ...r, length: at } : { ...expanded, length: at, loopLength: expanded === r ? Math.min(r.loopLength, at) : at,
        notes: ownIds(leftNotes).map(n => n.start + n.length > at ? { ...n, length: at - n.start } : n),
        controls: expanded.controls.filter(c => c.beat < at) };
      const right: Region = { ...withoutLink(expanded), id: rightId, start: r.start + at, length: r.length - at,
        ...(expanded.quantize.groove ? { quantize: { ...expanded.quantize, groove: laterGroove(expanded.quantize.groove, at) } } : {}),
        loopLength: r.length - at, notes: rightNotes,
        controls: expanded.controls.filter(c => c.beat >= at).map(c => ({ ...c, beat: c.beat - at })) };
      return both(left, right);
    }

    case 'addTakes': return addTakes(song, cmd.trackId, cmd.sample, cmd.passes, cmd.name);
    case 'compTake': return mapClip(song, cmd.id, r => {
      const c = r.audio!;
      if (!c.takes) throw new CommandError('That clip has only one take');
      if (cmd.take && !c.takes.some(t => t.id === cmd.take)) throw new CommandError(`No take ${cmd.take}`);
      const time = (beat: number) => clipSourceTime(song, c, beat - r.start, r.start);
      const [a, b] = clipWindow(song, r);
      const from = cmd.from === undefined ? a : Math.max(a, time(finite(cmd.from, 'from'))), to = cmd.to === undefined ? b : Math.min(b, time(finite(cmd.to, 'to')));
      // To an edge of the clip means past it too, so drawing the clip out shows more of the same take.
      return to - from < 1e-6 ? c : { ...c, comp: compWith(c.comp!, cmd.take, from <= a + 1e-6 ? Math.min(from, ...c.takes.map(t => t.at)) : from, to >= b - 1e-6 ? Math.max(to, ...c.takes.map(t => t.at + t.length)) : to) };
    });
    case 'updateTake': return mapClip(song, cmd.id, r => ({ ...r.audio!, takes: r.audio!.takes?.map(t => t.id === cmd.take ? { ...t, name: cmd.name.trim().slice(0, 60) || t.name } : t) }));
    case 'removeTake': return mapClip(song, cmd.id, r => {
      const c = r.audio!;
      if (!c.takes?.some(t => t.id === cmd.take)) throw new CommandError(`No take ${cmd.take}`);
      if (c.takes.length < 2) throw new CommandError('A clip needs one take: delete the clip instead');
      const next = withoutTake(c, cmd.take);
      return plainIfOne(song, { ...r, audio: next });
    });
    case 'flattenTakes': return mapClip(song, cmd.id, r => {
      const { gainDb, fadeIn, fadeOut } = r.audio!;
      return { sample: sampleOf(song, cmd.sample).id, offset: 0, gainDb, fadeIn, fadeOut };
    });
    case 'addNotes': {
      let nextId = song.nextId;
      const added = cmd.notes.map(n => cleanNote(n, nextId++));
      if (locate(song, cmd.regionId)?.region.audio) throw new CommandError('That is a recording: notes go in a region on an instrument, drum or sampler track');
      const next = mapRegion({ ...song, nextId }, cmd.regionId, r => ({ ...r, notes: sortNotes([...r.notes, ...added]) }));
      return { song: next, created: added[0]?.id };
    }
    case 'updateNotes': {
      const changes = new Map(cmd.changes.map(c => [c.id, c]));
      return {
        song: mapRegion(song, cmd.regionId, r => ({
          ...r,
          notes: sortNotes(r.notes.map(n => {
            const c = changes.get(n.id);
            return c ? cleanNote({ ...n, ...c }, n.id) : n;
          })),
        })),
      };
    }
    case 'removeNotes': {
      const ids = new Set(cmd.ids);
      return { song: mapRegion(song, cmd.regionId, r => ({ ...r, notes: r.notes.filter(n => !ids.has(n.id)) })) };
    }
    case 'setControls': {
      const points: Control[] = cmd.points.map(p => ({
        kind: cmd.kind,
        beat: finite(p.beat, 'beat'),
        value: cmd.kind === 'bend' ? clamp(Math.round(p.value), -8192, 8191) : clamp(Math.round(p.value), 0, 127),
      }));
      return {
        song: mapRegion(song, cmd.regionId, r => ({
          ...r,
          controls: sortControls([
            ...r.controls.filter(c => c.kind !== cmd.kind || c.beat < cmd.from || c.beat >= cmd.to),
            ...points,
          ]),
        })),
      };
    }

    case 'setTrackParams':
      return mapTrack(song, cmd.id, t => {
        const fx: Record<string, number> = cmd.reset ? {} : { ...t.fx };
        let volumeDb = t.volumeDb, pan = t.pan;
        for (const [key, value] of Object.entries(cmd.values)) {
          const spec = trackSpec(key);
          if (!spec || key === 'trim' || key === 'mute') throw new CommandError(`No setting called ${key}`);
          let v = value === null ? spec.def : clampParam(spec, finite(value, key));
          v = checkRef(song, spec, v, t.id);
          if (key === 'volume') volumeDb = v;
          else if (key === 'pan') pan = v;
          else if (v === spec.def) delete fx[key];
          else fx[key] = v;
        }
        return { ...t, fx, volumeDb, pan };
      });
    case 'setChain': {
      const seen = new Set<string>();
      if (cmd.chain.length > maxChain) throw new CommandError(`A track has room for ${maxChain} effects`);
      for (const inst of cmd.chain) {
        if (!/^[a-z]+([2-9]|1[0-2])?$/.test(inst) || !instanceType(inst)) throw new CommandError(`No effect called ${inst}`);
        if (seen.has(inst)) throw new CommandError(`${inst} is in the chain twice`);
        seen.add(inst);
      }
      const racksOf = (racks: Record<string, RackPatch> | undefined) => Object.fromEntries(Object.entries(racks ?? {}).filter(([k]) => seen.has(k)));
      if (cmd.id === null) {
        const keep = (key: string) => !key.startsWith('fx.') || seen.has(key.split('.')[1]);
        const next: Song = { ...song, master: Object.fromEntries(Object.entries(song.master).filter(([k]) => keep(k))) };
        setOptional(next, 'automation', (song.automation ?? []).filter(l => keep(l.param)));
        setOptional(next, 'masterChain', [...cmd.chain]);
        const racks = racksOf(song.masterRacks);
        if (Object.keys(racks).length) next.masterRacks = racks; else delete next.masterRacks;
        return { song: next };
      }
      return mapTrack(song, cmd.id, t => {
        const keep = (key: string) => !key.includes('.') || isInstrumentKey(key) || seen.has(key.slice(0, key.indexOf('.')));
        const fx = Object.fromEntries(Object.entries(t.fx).filter(([k]) => keep(k)));
        const next: Track = { ...t, fx, automation: t.automation.filter(l => keep(l.param)) };
        if (cmd.chain.join() === classicChain.join()) delete next.chain;
        else next.chain = [...cmd.chain];
        const racks = racksOf(t.racks);
        if (Object.keys(racks).length) next.racks = racks; else delete next.racks;
        return next;
      });
    }
    case 'setRack': {
      const made = (now: RackPatch, as: 'instrument' | 'effect') => {
        try {
          const patch = cmd.patch ? cleanPatch(cmd.patch, as) : now;
          return cmd.edit ? editPatch(patch, cmd.edit, as) : patch;
        } catch (err) { throw new CommandError((err as Error).message); }
      };
      const fx = cmd.effect;
      if (fx !== undefined) {
        const t = cmd.id === null ? null : song.tracks.find(x => x.id === cmd.id);
        if (cmd.id !== null && !t) throw new CommandError(`No track ${cmd.id}`);
        if (instanceType(fx)?.id !== 'rack' || !(t ? chainOf(t) : masterChainOf(song)).includes(fx)) throw new CommandError(`No rack effect called ${fx} here`);
        const racks = t ? t.racks : song.masterRacks;
        const next = { ...racks, [fx]: made(racks?.[fx] ?? newPatch('effect'), 'effect') };
        return t ? mapTrack(song, t.id, x => ({ ...x, racks: next })) : { song: { ...song, masterRacks: next } };
      }
      return mapTrack(song, cmd.id ?? -1, t => {
        if (t.kind !== 'instrument') throw new CommandError('Only an instrument track can play a rack');
        const now = t.sound.rack;
        if (!now && !cmd.patch) throw new CommandError(`“${t.name}” does not play a rack: give it a whole patch`);
        const sound: TrackSound = now ? { ...t.sound, rack: made(now, 'instrument'), edited: true }
          : { name: 'My rack', source: 'Rack', patch: '', engine: 'clean', trimDb: 0, rack: made(newPatch('instrument'), 'instrument') };
        return withSound(t, { ...t, sound, name: t.name === t.sound.name ? sound.name : t.name });
      });
    }
    case 'setRouting': {
      const t = song.tracks.find(x => x.id === cmd.id);
      if (!t) throw new CommandError(`No track ${cmd.id}`);
      const output = cmd.output === undefined ? t.output : cmd.output ?? undefined;
      const sends = cmd.sends ?? t.sends ?? [];
      if (sends.length > maxSends) throw new CommandError(`A track has ${maxSends} sends`);
      const problem = routingProblem(song, t.id, [...(output !== undefined ? [output] : []), ...sends.map(x => x.to)]);
      if (problem) throw new CommandError(problem);
      return mapTrack(song, cmd.id, x => {
        const next: Track = { ...x };
        if (output === undefined) delete next.output; else next.output = output;
        if (!sends.length) delete next.sends;
        else next.sends = sends.map(s => ({ to: s.to, ...(s.pre ? { pre: true } : {}) }));
        // Send levels past the last send go.
        const gone = (key: string) => /^send\d$/.test(key) && Number(key.slice(4)) > sends.length;
        next.fx = Object.fromEntries(Object.entries(x.fx).filter(([k]) => !gone(k)));
        next.automation = x.automation.filter(l => !gone(l.param));
        return next;
      });
    }
    case 'setDrum':
      return mapTrack(song, cmd.id, t => {
        if (t.kind !== 'drums') throw new CommandError('Not a drum track');
        const kit = { ...t.kit };
        for (const [key, value] of Object.entries(cmd.values)) {
          if (!/^\d+\.\d+$/.test(key)) throw new CommandError(`No drum setting called ${key}`);
          if (value === null) delete kit[key];
          else kit[key] = clamp(Math.round(finite(value, key)), 0, 127);
        }
        return { ...t, kit };
      });
    case 'setMaster': {
      const master = { ...song.master };
      for (const [key, value] of Object.entries(cmd.values)) {
        const spec = masterSpec(key);
        if (!spec) throw new CommandError(`No master setting called ${key}`);
        const v = value === null ? spec.def : checkRef(song, spec, clampParam(spec, finite(value, key)), null);
        if (v === spec.def) delete master[key];
        else master[key] = v;
      }
      return { song: { ...song, master } };
    }
    case 'setAutomation': {
      const t = song.tracks.find(x => x.id === cmd.id);
      const spec = cmd.id === null ? masterSpec(cmd.param) : trackSpec(cmd.param);
      if (!spec || (t && isInstrumentKey(cmd.param) && !canAutomate(t, cmd.param))) throw new CommandError(`No setting called ${cmd.param}${t ? ` on “${t.name}”` : ''}`);
      return mapLanes(song, cmd.id, lanes => {
        const old = lanes.find(l => l.param === cmd.param);
        const points = cmd.points
          ? cmd.points.map(p => {
            const curve = clamp(finite(p.curve ?? 0, 'curve'), -1, 1);
            return { beat: Math.max(0, finite(p.beat, 'beat')), value: clampParam(spec, finite(p.value, 'value')), ...(Math.abs(curve) > 1e-3 ? { curve } : {}) };
          }).sort((a, b) => a.beat - b.beat)
          : old?.points ?? [];
        const lane: AutomationLane = { param: cmd.param, on: cmd.on ?? old?.on ?? true, points };
        return old ? lanes.map(l => l === old ? lane : l) : [...lanes, lane];
      });
    }
    case 'removeAutomation':
      return mapLanes(song, cmd.id, lanes => lanes.filter(l => l.param !== cmd.param));

    case 'addSample': {
      const id = song.nextId;
      const s = cmd.sample;
      if (!s.file || !/^[^\\/:*?"<>|]+\.wav$/i.test(s.file)) throw new CommandError('A sample needs a .wav file name');
      const sample: SampleInfo = {
        id, name: (s.name ?? '').trim() || 'Sample', file: s.file,
        frames: Math.max(1, Math.round(finite(s.frames, 'frames'))), channels: s.channels === 2 ? 2 : 1,
        ...(s.source ? { source: s.source } : {}),
      };
      return { song: { ...song, samples: [...song.samples, sample], nextId: id + 1 }, created: id };
    }
    case 'updateSample': {
      if (!song.samples.some(s => s.id === cmd.id)) throw new CommandError('No such sample');
      return { song: { ...song, samples: song.samples.map(s => s.id === cmd.id ? { ...s, name: cmd.name.trim() || s.name } : s) } };
    }
    case 'removeSample': {
      if (neededSamples(song).has(cmd.id)) throw new CommandError('That sample is still used by a track');
      return { song: { ...song, samples: song.samples.filter(s => s.id !== cmd.id) } };
    }
    case 'setSampler':
      return mapTrack(song, cmd.id, t => {
        if (t.kind !== 'sampler') throw new CommandError('Not a sampler track');
        return { ...t, sampler: cleanSampler(song, { ...(t.sampler ?? newSampler()), ...cmd.values }) };
      });
    case 'setTrackKind': {
      // Regions linked with another track's go their own way: the pitches change on this one alone.
      const shared = new Set(song.tracks.filter(x => x.id !== cmd.id).flatMap(x => x.regions.map(r => r.link)));
      const next = mapTrack(song, cmd.id, t => {
        if (t.kind === 'audio' || t.kind === 'bus') throw new CommandError('Only drum, sampler and instrument tracks can change what plays them');
        if (cmd.kind === 'instrument' && !cmd.sound) throw new CommandError('An instrument track needs a sound');
        const { sampler, ...rest } = t;
        const to = (p: number) => clamp(Math.round(finite(cmd.pitches?.[p] ?? p, 'pitch')), 0, 127);
        return {
          ...rest, kind: cmd.kind, sound: cmd.sound ? cleanSound(cmd.sound) : cmd.kind === 'drums' ? drumSound : samplerSound,
          name: cmd.sound && t.name === t.sound.name ? cmd.sound.name : t.name,
          ...(cmd.kind === 'sampler' ? { sampler: sampler ?? newSampler() } : {}),
          automation: t.kind === cmd.kind ? t.automation : t.automation.filter(l => !isInstrumentKey(l.param)),
          regions: t.regions.map(r => ({ ...(shared.has(r.link) ? withoutLink(r) : r), notes: sortNotes(r.notes.map(n => ({ ...n, pitch: to(n.pitch) }))) })),
        };
      });
      return { song: dropLoneLinks(next.song) };
    }
  }
}

// A sound as kept: a rack's patch checked, and no rack where there is none.
function cleanSound(s: TrackSound): TrackSound {
  if (!s.rack) return s;
  try { return { ...s, rack: cleanPatch(s.rack, 'instrument') }; } catch (err) { throw new CommandError((err as Error).message); }
}
// After a sound changes, lanes that moved something it no longer has go.
function withSound(before: Track, t: Track): Track {
  if (!before.sound.rack && !t.sound.rack) return t;
  const automation = t.automation.filter(l => !isInstrumentKey(l.param) || canAutomate(t, l.param));
  return automation.length === t.automation.length ? t : { ...t, automation };
}
// A setting that names another track or a sample: it has to be there.
function checkRef(song: Song, spec: ParamSpec, value: number, self: number | null): number {
  if (!(spec.track || spec.sample) || !value) return value;
  const v = Math.round(value);
  if (spec.track && (v === self || !song.tracks.some(x => x.id === v))) throw new CommandError(`No other track ${v} to listen to`);
  if (spec.sample && !song.samples.some(x => x.id === v)) throw new CommandError(`No sample with id ${v}`);
  return v;
}

function sampleOf(song: Song, id: number): SampleInfo {
  const s = song.samples.find(x => x.id === id);
  if (!s) throw new CommandError(`No sample with id ${id}`);
  return s;
}

function cleanClip(song: Song, a: Partial<AudioClip> & { sample: number }, length: number): AudioClip {
  const s = sampleOf(song, a.sample);
  // Fades fit inside the region: if the two together are longer, both shrink in proportion.
  let fadeIn = Math.max(0, finite(a.fadeIn ?? 0, 'fade in')), fadeOut = Math.max(0, finite(a.fadeOut ?? 0, 'fade out'));
  if (fadeIn + fadeOut > length) { const k = length / (fadeIn + fadeOut); fadeIn *= k; fadeOut *= k; }
  const bpm = a.bpm == null ? undefined : clamp(finite(a.bpm, 'bpm'), 20, 400);
  const pitch = clamp(finite(a.pitch ?? 0, 'pitch'), -24, 24);
  const takes = a.takes?.length ? a.takes.map((t): Take => {
    const seconds = sampleOf(song, t.sample).frames / 44100, from = clamp(finite(t.from, 'take from'), 0, seconds);
    return { id: finite(t.id, 'take id'), name: String(t.name), sample: t.sample, at: finite(t.at, 'take at'), from, length: clamp(finite(t.length, 'take length'), 0, seconds - from) };
  }) : null;
  const ends = takes?.flatMap(t => [t.at, t.at + t.length]) ?? [];
  return {
    sample: s.id,
    // With takes, a time on the stretch they share, which can start before 0.
    offset: takes ? finite(a.offset ?? 0, 'offset') : clamp(finite(a.offset ?? 0, 'offset'), 0, s.frames / 44100),
    gainDb: clamp(finite(a.gainDb ?? 0, 'gain'), -60, 24),
    ...(fadeIn > 1e-6 ? { fadeIn } : {}),
    ...(fadeOut > 1e-6 ? { fadeOut } : {}),
    ...(bpm !== undefined ? { bpm } : {}),
    ...(bpm !== undefined && a.warp?.length ? { warp: cleanWarp(a.warp, takes ? Math.min(...ends) : 0, takes ? Math.max(...ends) : s.frames / 44100) } : {}),
    ...(Math.abs(pitch) > 1e-4 ? { pitch } : {}),
    ...(a.stretch === 'tones' ? { stretch: 'tones' as const } : {}),
    ...(takes ? { takes, comp: tidyComp((a.comp?.length ? a.comp : [{ at: 0, take: takes[takes.length - 1].id }])
      .map(p => ({ at: finite(p.at, 'comp at'), take: takes.some(t => t.id === p.take) ? p.take : 0 }))) } : {}),
  };
}

function mapClip(song: Song, id: number, f: (r: Region) => Partial<AudioClip> & { sample: number }): { song: Song } {
  const found = locate(song, id);
  if (!found?.region.audio) throw new CommandError('No such audio clip');
  return mapTrack(song, found.track.id, t => ({ ...t, regions: t.regions.map(r => r.id === id ? { ...r, audio: cleanClip(song, f(r), r.length) } : r) }));
}

// Lays a recording on a track. Clips already there gain it as a take, heard
// where it was played, and grow over what it covers up to the next clip. Where
// there is no clip it makes one. Each pass after the first, round a loop, is
// another take of the same.
function addTakes(song: Song, trackId: number, sampleId: number, list: Pass[], name = 'Take'): { song: Song; created?: number } {
  const track = song.tracks.find(t => t.id === trackId);
  if (track?.kind !== 'audio') throw new CommandError('Recordings go on audio tracks');
  const seconds = sampleOf(song, sampleId).frames / 44100;
  const passes = list.map(p => {
    const from = clamp(finite(p.from, 'from'), 0, seconds);
    return { beat: placeOf(p.beat), from, length: clamp(finite(p.length, 'length'), 0, seconds - from) };
  }).filter(p => p.length > 1e-3);
  if (!passes.length) throw new CommandError('Nothing was recorded');
  let first: number | undefined, nextId = song.nextId, regions = track.regions;
  passes.forEach((p, i) => {
    const from = p.beat, to = beatAfter(song, p.beat, p.length);
    // The take reaches back to the start of the recording, and on to its end, for when its edges are drawn out.
    const lower = i ? p.from : 0, upper = i < passes.length - 1 ? p.from + p.length : seconds;
    const grown: Region[] = [];
    // A stretched clip whose recording now runs at another speed cannot share its time with a new one: it makes way.
    const fits = (r: Region) => !r.audio || !isStretched(r.audio) || Math.abs(clipSourceTime(song, r.audio, to - r.start, r.start) - clipSourceTime(song, r.audio, from - r.start, r.start) - p.length) < 0.02;
    for (const r of regions.filter(r => r.audio && overlapOf(r, from, to) > 1e-6 && !fits(r))) {
      const end = regionEnd(r), pieces: Region[] = [];
      if (r.start < from - minLength) pieces.push({ ...r, length: from - r.start, loopLength: from - r.start, audio: cleanClip(song, { ...r.audio!, fadeOut: 0 }, from - r.start) });
      if (end > to + minLength) pieces.push({ ...r, id: pieces.length ? nextId++ : r.id, start: to, length: end - to, loopLength: end - to,
        audio: cleanClip(song, { ...r.audio!, offset: clipSourceTime(song, r.audio!, to - r.start, r.start), fadeIn: 0 }, end - to) });
      regions = sortRegions([...regions.filter(x => x !== r), ...pieces]);
    }
    const under = regions.filter(r => r.audio && overlapOf(r, from, to) > 1e-6);
    under.forEach((r, k) => {
      const c0 = r.audio!;
      const had = sampleOf(song, c0.sample);
      const c = withTakes(c0, had.source === 'Microphone' ? 'Take 1' : had.name, had.frames / 44100, c0.takes ? 0 : nextId++);
      const time = (beat: number) => clipSourceTime(song, c, beat - r.start, r.start);
      const id = nextId++, a = time(from), b = a + p.length;
      const take: Take = { id, name: `${name} ${c.takes!.length + 1}`, sample: sampleId, at: a - (p.from - lower), from: lower, length: upper - lower };
      const others = regions.filter(x => x !== r && x.audio);
      const start = k || others.some(x => regionEnd(x) > from && x.start < r.start) ? r.start : Math.min(r.start, from);
      const after = Math.min(...others.filter(x => x.start > r.start + 1e-9).map(x => x.start), Infinity);
      const end = Math.max(regionEnd(r), Math.min(to, after));
      const comp = compWith(c.comp!, id, a, b);
      const next: Region = { ...r, start, length: end - start, loopLength: end - start };
      grown.push({ ...next, audio: cleanClip(song, { ...c, offset: time(start), takes: [...c.takes!, take], comp }, next.length) });
      first ??= r.id;
    });
    if (!under.length) {
      const id = nextId++;
      first ??= id;
      grown.push({ id, name: '', start: from, length: to - from, loopLength: to - from, quantize: cleanQuantize({}), notes: [], controls: [],
        audio: cleanClip(song, { sample: sampleId, offset: p.from }, to - from) });
    }
    regions = sortRegions([...regions.filter(r => !under.includes(r)), ...grown]);
  });
  const next = mapTrack({ ...song, nextId }, trackId, t => ({ ...t, regions }));
  return { song: next.song, created: first };
}

// Warp markers in order, each later in both time and beat than the one
// before (one that is not is dropped), inside the recording.
function cleanWarp(list: WarpMarker[], from: number, to: number): WarpMarker[] {
  const sorted = list.map(m => ({ time: clamp(finite(m.time, 'warp time'), from, to), beat: finite(m.beat, 'warp beat') }))
    .sort((a, b) => a.time - b.time);
  const out: WarpMarker[] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (!last || (m.time > last.time + 1e-4 && m.beat > last.beat + 1e-4)) out.push(m);
  }
  return out;
}

// Keeps every frame position inside the sample, and the pads at 16.
function cleanSampler(song: Song, v: SamplerSettings): SamplerSettings {
  const frames = v.sample === null ? 0 : sampleOf(song, v.sample).frames;
  const pos = (x: number, what: string, max = frames) => clamp(Math.round(finite(x, what)), 0, max);
  const opt = (x: number | undefined, what: string, lo: number, hi: number) => x === undefined || x === null ? undefined : clamp(finite(x, what), lo, hi);
  const zones = (v.zones ?? []).slice(0, 64).map(z => {
    const n = sampleOf(song, z.sample).frames;
    const start = pos(z.start, 'zone start', n), end = pos(z.end, 'zone end', n) || n;
    const keyLo = clamp(Math.round(finite(z.keyLo, 'lowest key')), 0, 127), keyHi = clamp(Math.round(finite(z.keyHi, 'highest key')), 0, 127);
    const velLo = clamp(Math.round(finite(z.velLo, 'lowest velocity')), 1, 127), velHi = clamp(Math.round(finite(z.velHi, 'highest velocity')), 1, 127);
    const loopStart = pos(z.loopStart ?? 0, 'zone loop start', n), loopEnd = pos(z.loopEnd ?? 0, 'zone loop end', n);
    return {
      sample: z.sample, start: Math.min(start, end), end: Math.max(start, end),
      root: clamp(Math.round(finite(z.root, 'root')), 0, 127),
      keyLo: Math.min(keyLo, keyHi), keyHi: Math.max(keyLo, keyHi), velLo: Math.min(velLo, velHi), velHi: Math.max(velLo, velHi),
      ...(z.tune ? { tune: clamp(finite(z.tune, 'tune'), -48, 48) } : {}),
      ...(z.gainDb ? { gainDb: clamp(finite(z.gainDb, 'gain'), -60, 24) } : {}),
      ...(loopEnd - loopStart >= 32 ? { loopStart, loopEnd } : {}),
    };
  });
  const out: SamplerSettings = {
    ...v,
    mode: v.mode === 'classic' ? 'classic' : 'chop',
    slices: v.slices.slice(0, padCount).map(s => {
      const own = s.sample === undefined || s.sample === null ? undefined : sampleOf(song, s.sample).id;
      const max = own === undefined ? frames : sampleOf(song, own).frames;
      const start = pos(s.start, 'slice start', max), end = pos(s.end, 'slice end', max);
      const env = { attack: opt(s.attack, 'attack', 0, 10), decay: opt(s.decay, 'decay', 0.001, 20), sustain: opt(s.sustain, 'sustain', 0, 1), release: opt(s.release, 'release', 0.003, 20) };
      const name = typeof s.name === 'string' ? s.name.trim().slice(0, 24) : '';
      return {
        ...(name ? { name } : {}),
        start: Math.min(start, end), end: Math.max(start, end),
        ...(s.pitch ? { pitch: clamp(finite(s.pitch, 'pitch'), -48, 48) } : {}),
        ...(s.gainDb ? { gainDb: clamp(finite(s.gainDb, 'gain'), -60, 24) } : {}),
        ...(s.reverse ? { reverse: true } : {}),
        ...(own !== undefined ? { sample: own } : {}),
        ...Object.fromEntries(Object.entries(env).filter(([, x]) => x !== undefined)),
        ...(s.filter === 'lowpass' || s.filter === 'highpass' ? { filter: s.filter, cutoff: opt(s.cutoff ?? 2000, 'cutoff', 20, 20000), resonance: opt(s.resonance ?? 0, 'resonance', 0, 1) } : {}),
        ...(s.choke ? { choke: clamp(Math.round(finite(s.choke, 'choke group')), 1, 8) } : {}),
      };
    }),
    start: pos(v.start, 'start'),
    end: pos(v.end, 'end'),
    root: clamp(Math.round(finite(v.root, 'root')), 0, 127),
    tune: clamp(finite(v.tune, 'tune'), -48, 48),
    loopStart: pos(v.loopStart, 'loop start'),
    loopEnd: pos(v.loopEnd, 'loop end'),
    gainDb: clamp(finite(v.gainDb, 'gain'), -60, 24),
    attack: clamp(finite(v.attack, 'attack'), 0, 10),
    decay: clamp(finite(v.decay, 'decay'), 0.001, 20),
    sustain: clamp(finite(v.sustain, 'sustain'), 0, 1),
    release: clamp(finite(v.release, 'release'), 0.003, 20),
    oneShot: !!v.oneShot, choke: !!v.choke, loop: !!v.loop, reverse: !!v.reverse,
  };
  if (zones.length) out.zones = zones; else delete out.zones;
  if (out.end <= out.start) out.end = frames;
  if (out.loopEnd <= out.loopStart) { out.loopStart = out.start; out.loopEnd = out.end; }
  return out;
}

// Duplicating a track: the addTrack that makes the copy, then, given the
// copy's id, everything else it carries: mixer settings, effects, kit, sampler,
// automation and regions.
export function duplicateTrack(t: Track, index: number): { add: Command; rest: (copy: number) => Command[] } {
  return {
    add: { type: 'addTrack', sound: t.sound, kind: t.kind, name: `${t.name} copy`, index },
    rest: copy => [
      { type: 'updateTrack', id: copy, props: { volumeDb: t.volumeDb, pan: t.pan, mono: t.mono, glide: t.glide, bendRange: t.bendRange, ...(t.color ? { color: t.color } : {}) } },
      ...(t.chain ? [{ type: 'setChain', id: copy, chain: t.chain } as Command] : []),
      ...Object.entries(t.racks ?? {}).map(([effect, patch]) => ({ type: 'setRack', id: copy, effect, patch }) as Command),
      ...(t.output !== undefined || t.sends ? [{ type: 'setRouting', id: copy, output: t.output ?? null, sends: t.sends ?? [] } as Command] : []),
      ...(Object.keys(t.fx).length ? [{ type: 'setTrackParams', id: copy, values: t.fx } as Command] : []),
      ...(t.kind === 'drums' && Object.keys(t.kit).length ? [{ type: 'setDrum', id: copy, values: t.kit } as Command] : []),
      ...(t.sampler ? [{ type: 'setSampler', id: copy, values: t.sampler } as Command] : []),
      ...t.automation.map(l => ({ type: 'setAutomation', id: copy, param: l.param, points: l.points, on: l.on }) as Command),
      ...t.regions.map(r => ({ type: 'addRegion', trackId: copy, region: { ...r, notes: r.notes } }) as Command),
    ],
  };
}

export function applyAll(song: Song, cmds: Command[]): Song {
  return cmds.reduce((s, c) => apply(s, c).song, song);
}

function cleanQuantize(q: Partial<Quantize>): Quantize {
  return {
    grid: Math.max(0, finite(q.grid ?? 0, 'grid')),
    strength: clamp(finite(q.strength ?? 1, 'strength'), 0, 1),
    swing: clamp(finite(q.swing ?? 0, 'swing'), 0, 1),
    ...(q.groove?.timing?.length || q.groove?.velocity?.length ? {
      groove: cleanGroove(q.groove),
      ...(q.grooveAmount != null && finite(q.grooveAmount, 'groove amount') < 1 ? { grooveAmount: Math.max(0, q.grooveAmount) } : {}),
    } : {}),
  };
}
export function cleanGroove(g: Groove): Groove {
  const step = clamp(finite(g.step, 'groove step'), 1 / 32, 4), n = clamp(Math.max(g.timing?.length ?? 0, g.velocity?.length ?? 0), 1, 64);
  const list = (of: number[] | undefined, none: number, lo: number, hi: number) => Array.from({ length: n }, (_, i) => clamp(finite(of?.[i] ?? none, 'groove'), lo, hi));
  return { name: String(g.name ?? '').trim().slice(0, 40) || 'Groove', step, timing: list(g.timing, 0, -0.49 * step, 0.49 * step), velocity: list(g.velocity, 1, 0.1, 4) };
}
// A groove as it goes on from some beats in, when that is on one of its steps.
function laterGroove(g: Groove, beats: number): Groove {
  const k = Math.round(beats / g.step), n = g.timing.length, from = ((k % n) + n) % n;
  if (!from || Math.abs(k * g.step - beats) > 1e-6) return g;
  const turn = (a: number[]) => [...a.slice(from), ...a.slice(0, from)];
  return { ...g, timing: turn(g.timing), velocity: turn(g.velocity) };
}

function withMidiOut(t: Track, out: MidiOut | null | undefined): Track {
  if (out === undefined) return t;
  const { midiOut: _, ...rest } = t;
  return out ? { ...rest, midiOut: out } : rest;
}

function withInput(t: Track, input: TrackInput | null | undefined): Track {
  if (input === undefined) return t;
  const { input: _, ...rest } = t;
  return input && Object.keys(input).length ? { ...rest, input } : rest;
}
function cleanInput(i: TrackInput): TrackInput {
  const channels = i.channels?.slice(0, 2).map(c => clamp(Math.round(finite(c, 'channel')), 1, 32));
  return { ...(i.device ? { device: String(i.device) } : {}), ...(channels?.length ? { channels } : {}), ...(i.monitor ? { monitor: true } : {}) };
}

function sectionOf(song: Song, id: number): Section {
  const s = song.sections?.find(x => x.id === id);
  if (!s) throw new CommandError('No such section');
  return s;
}
// A beat to put a section at: inside another one, that one's nearer end.
function betweenSections(song: Song, beat: number, moving: Section): number {
  const on = song.sections!.find(s => s !== moving && beat > s.start && beat < s.start + s.length);
  return Math.max(0, on ? (beat - on.start < on.length / 2 ? on.start : on.start + on.length) : beat);
}
const cutTime = (song: Song, slices: TimeSlice[], linked?: boolean): Song =>
  dropLoneLinks(rebuild(song, slices, { linked, split: (s, id, beat) => run(s, { type: 'splitRegion', id, beat }).song }));

// A link that only one region is left with means nothing.
function dropLoneLinks(song: Song): Song {
  const count = new Map<number, number>();
  for (const t of song.tracks) for (const r of t.regions) if (r.link !== undefined) count.set(r.link, (count.get(r.link) ?? 0) + 1);
  const lone = (r: Region) => r.link !== undefined && count.get(r.link) === 1;
  if (![...count.values()].includes(1)) return song;
  return { ...song, tracks: song.tracks.map(t => t.regions.some(lone) ? { ...t, regions: t.regions.map(r => lone(r) ? withoutLink(r) : r) } : t) };
}

// Regions, or copies of them, to new places, with the automation under them if asked for.
function placeRegions(song: Song, places: RegionPlace[], copy: boolean, linked: boolean, automation: boolean): { song: Song; created?: number } {
  let nextId = song.nextId + (copy ? places.length : 0);
  const linkOf = new Map<number, number>();
  const taken = new Set<number>(), arriving = new Map<number, Region[]>();
  const lifted: { to: number; at: number; length: number; clips: LaneClip[] }[] = [];
  const cleared: { track: number; from: number; to: number }[] = [];
  places.forEach((p, i) => {
    const found = locate(song, p.id);
    if (!found) throw new CommandError('No such region');
    const { region: r, track } = found;
    const target = song.tracks.find(t => t.id === (p.trackId ?? track.id));
    if (!target) throw new CommandError('No such track');
    mustTake(target, !!r.audio);
    const start = placeOf(p.start);
    let region: Region = { ...r, start };
    if (copy) {
      region = { ...withoutLink(region), id: song.nextId + i };
      if (linked && !r.audio) {
        if (!linkOf.has(r.id)) linkOf.set(r.id, r.link ?? nextId++);
        region.link = linkOf.get(r.id)!;
      } else region.notes = r.notes.map(n => ({ ...n, id: nextId++ }));
    } else taken.add(r.id);
    arriving.set(target.id, [...(arriving.get(target.id) ?? []), region]);
    if (automation && (start !== r.start || target !== track)) {
      lifted.push({ to: target.id, at: start, length: r.length, clips: liftLanes(track.automation, r.start, regionEnd(r)).filter(c => target === track || canAutomate(target, c.param)) });
      if (!copy) cleared.push({ track: track.id, from: r.start, to: regionEnd(r) });
    }
  });
  const tracks = song.tracks.map(t => {
    const mine = arriving.get(t.id) ?? [];
    let automation = t.automation;
    for (const c of cleared) if (c.track === t.id) {
      const moved = new Set(liftLanes(t.automation, c.from, c.to).map(l => l.param));
      automation = automation.map(l => moved.has(l.param) ? replaceLanes([l], c.from, c.to, null)[0] : l);
    }
    for (const l of lifted) if (l.to === t.id) automation = replaceLanes(automation, l.at, l.at + l.length, l.clips);
    const same = !mine.length && automation === t.automation && !t.regions.some(r => taken.has(r.id) || linkOf.has(r.id));
    if (same) return t;
    const kept = t.regions.filter(r => !taken.has(r.id)).map(r => linkOf.has(r.id) ? { ...r, link: linkOf.get(r.id)! } : r);
    return { ...t, automation, regions: sortRegions([...kept, ...mine]) };
  });
  return { song: { ...song, tracks, nextId }, ...(copy && places.length ? { created: song.nextId } : {}) };
}

// Several regions of one track as one, or one looped region with its repeats
// written out. It sounds the same: when the regions' timing (quantize, swing,
// groove) cannot go on as one, the notes are written where they were heard.
function mergeRegions(song: Song, ids: number[]): { song: Song; created?: number } {
  const track = song.tracks.find(t => t.regions.some(r => ids.includes(r.id)));
  if (!track) throw new CommandError('No such region');
  const list = track.regions.filter(r => ids.includes(r.id));
  if (list.length !== new Set(ids).size) throw new CommandError('Only regions on one track can be merged');
  if (list.some(r => r.audio)) throw new CommandError('Audio clips are joined by resampling the track');
  const start = list[0].start, end = Math.max(...list.map(regionEnd));
  const q = list[0].quantize;
  const swingGrid = q.grid > 0 && q.grid <= 0.5 ? q.grid : 0.25;
  const periods = [...(q.grid && q.strength ? [q.grid] : []), ...(q.swing ? [swingGrid * 2] : []), ...(q.groove ? [q.groove.step * q.groove.timing.length] : [])];
  const fits = (x: number) => periods.every(p => Math.abs(x / p - Math.round(x / p)) < 1e-6);
  const same = list.every(r => JSON.stringify(r.quantize) === JSON.stringify(q) && fits(r.start - start) && (r.length <= r.loopLength || fits(r.loopLength)));
  let nextId = song.nextId;
  const notes: Note[] = [], controls: Control[] = [];
  for (const r of list) {
    const whole = expandLoop(r), at = r.start - start;
    if (same) for (const n of whole.notes) notes.push({ ...n, id: nextId++, start: n.start + at });
    else for (const x of regionNotesInSong(r)) notes.push({ ...x.note, id: nextId++, start: x.start - start, length: Math.max(minLength, x.end - x.start), velocity: playedVelocity(x.note, r.quantize) });
    for (const c of whole.controls) controls.push({ ...c, beat: c.beat + at });
  }
  const region: Region = { ...withoutLink(list[0]), length: end - start, loopLength: end - start, notes: sortNotes(notes), controls: sortControls(controls),
    quantize: same ? q : { grid: 0, strength: 1, swing: 0 } };
  const next = mapTrack({ ...song, nextId }, track.id, t => ({ ...t, regions: sortRegions([...t.regions.filter(r => !list.includes(r)), region]) }));
  return { song: dropLoneLinks(next.song), created: region.id };
}

// A linked region's notes, controls and quantize given to the regions linked with it.
function shareLink(song: Song, r: Region): Song {
  if (r.link === undefined) return song;
  const linked = (x: Region) => x.link === r.link && x.id !== r.id;
  return { ...song, tracks: song.tracks.map(t => t.regions.some(linked)
    ? { ...t, regions: t.regions.map(x => linked(x) ? { ...x, notes: r.notes, controls: r.controls, quantize: r.quantize } : x) } : t) };
}
function sortRegions(regions: Region[]): Region[] { return regions.sort((a, b) => a.start - b.start); }
function sortControls(controls: Control[]): Control[] {
  return [...controls].sort((a, b) => a.beat - b.beat);
}
function mapTrack(song: Song, id: number, f: (t: Track) => Track): { song: Song } {
  if (!song.tracks.some(t => t.id === id)) throw new CommandError('No such track');
  return { song: { ...song, tracks: song.tracks.map(t => t.id === id ? f(t) : t) } };
}
function mapLanes(song: Song, id: number | null, f: (lanes: AutomationLane[]) => AutomationLane[]): { song: Song } {
  if (id !== null) return mapTrack(song, id, t => ({ ...t, automation: f(t.automation) }));
  const next = { ...song };
  setOptional(next, 'automation', f(song.automation ?? []));
  return { song: next };
}
function locate(song: Song, id: number) {
  for (const track of song.tracks) {
    const region = track.regions.find(r => r.id === id);
    if (region) return { track, region };
  }
  return null;
}
function mapRegion(song: Song, id: number, f: (r: Region) => Region): Song {
  const found = locate(song, id);
  if (!found) throw new CommandError('No such region');
  const next = f(found.region);
  return shareLink({
    ...song,
    tracks: song.tracks.map(t => t !== found.track ? t : { ...t, regions: t.regions.map(r => r.id === id ? next : r) }),
  }, next);
}

// A looped region's content written out once per repeat, as a plain region.
// Note ids repeat; the caller gives the copies new ones if it keeps them.
export function expandLoop(r: Region): Region {
  const notes: Note[] = [];
  const controls: Control[] = [];
  for (let at = 0; at < r.length; at += r.loopLength) {
    for (const n of r.notes) {
      if (n.start < 0 || n.start >= r.loopLength || at + n.start >= r.length) continue;
      notes.push({ ...n, start: at + n.start, length: Math.min(n.length, r.loopLength - n.start, r.length - at - n.start) });
    }
    for (const c of r.controls)
      if (c.beat >= 0 && c.beat < r.loopLength && at + c.beat < r.length) controls.push({ ...c, beat: at + c.beat });
  }
  return { ...r, loopLength: r.length, notes, controls };
}

// The song time a region's note is heard, for display and playback.
export function regionNotesInSong(r: Region): { note: Note; start: number; end: number }[] {
  const out: { note: Note; start: number; end: number }[] = [];
  const end = regionEnd(r);
  for (let at = 0; at < r.length; at += r.loopLength) {
    for (const n of r.notes) {
      const s = n.start;
      if (s < 0 || s >= r.loopLength) continue;
      const qs = Math.max(0, quantized(s, r.quantize));
      const start = r.start + at + qs;
      if (start >= end) continue;
      out.push({ note: n, start, end: Math.min(start + n.length, r.start + at + r.loopLength, end) });
    }
  }
  return out;
}

// A track without anything that pointed at a removed track: its output, a
// send (later sends' levels and automation move up one) or a sidechain.
function forgetTrack(t: Track, gone: number): Track {
  let next = t;
  if (t.output === gone) { next = { ...next }; delete next.output; }
  const k = (t.sends ?? []).findIndex(s => s.to === gone);
  if (k >= 0) {
    const sends = t.sends!.filter((_, i) => i !== k);
    const rename = (key: string) => {
      const m = /^send(\d)$/.exec(key);
      if (!m) return key;
      const n = Number(m[1]);
      return n === k + 1 ? null : n > k + 1 ? `send${n - 1}` : key;
    };
    const fx: Record<string, number> = {};
    for (const [key, v] of Object.entries(next.fx)) { const r = rename(key); if (r) fx[r] = v; }
    const automation = next.automation.flatMap(l => { const r = rename(l.param); return r ? [{ ...l, param: r }] : []; });
    next = { ...next, fx, automation, sends };
    if (!sends.length) delete next.sends;
  }
  const listening = Object.entries(next.fx).filter(([key, v]) => key.endsWith('.sidechain') && v === gone);
  if (listening.length) next = { ...next, fx: Object.fromEntries(Object.entries(next.fx).filter(([key, v]) => !(key.endsWith('.sidechain') && v === gone))) };
  return next;
}
