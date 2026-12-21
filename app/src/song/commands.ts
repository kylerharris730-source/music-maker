// Every change to a song is one of these commands: plain data that can be
// logged, undone and, in milestone 5, sent by Claude. apply() never modifies
// the song it is given; it returns a new one that shares unchanged parts.
import {
  maxTempo, maxTracks, minTempo, newSampler, padCount, samplerSamples, quantized, regionEnd, tidyFolders,
  type AudioClip, type Folder, type WarpMarker, clipSourceTime, type AutomationPoint, type Control, type ControlKind, type Marker, type Note, type Quantize, type Region,
  type SampleInfo, type SamplerSettings, type Slice, type Song, type Track, type TrackKind, type TrackSound,
  type Send, routingProblem, drumSound, samplerSound,
} from './model.ts';
import { chainOf, classicChain, clampParam, instanceType, masterSpec, maxChain, maxSends, trackSpec } from '../audio/params.ts';

export type NoteInput = Omit<Note, 'id'>;
export type RegionInput = Partial<Omit<Region, 'id' | 'notes' | 'quantize' | 'audio'>> & { notes?: NoteInput[]; quantize?: Partial<Quantize>; audio?: Partial<AudioClip> & { sample: number } };
export type TrackProps = Partial<Pick<Track, 'name' | 'volumeDb' | 'pan' | 'mute' | 'solo' | 'mono' | 'glide' | 'bendRange'>> & {
  folder?: number | null;   // into a folder (to the end of its tracks), or out of it with null
};
export type RegionProps = Partial<Pick<Region, 'name' | 'start' | 'length' | 'loopLength'>> & { quantize?: Partial<Quantize>; trackId?: number; audio?: Partial<AudioClip> };
export type SamplerValues = Partial<Omit<SamplerSettings, 'slices'>> & { slices?: Slice[] };
// A value of null puts a setting back to its default.
export type Settings = Record<string, number | null>;
export type NoteChange = { id: number } & Partial<Omit<Note, 'id'>>;

export type Command =
  | { type: 'setSong'; title?: string; tempo?: number; timeSignature?: [number, number]; metronome?: boolean; countIn?: boolean }
  | { type: 'setLoop'; on?: boolean; start?: number; end?: number }
  | { type: 'addMarker'; beat: number; name: string }
  | { type: 'updateMarker'; id: number; beat?: number; name?: string }
  | { type: 'removeMarker'; id: number }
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
  | { type: 'removeRegions'; ids: number[] }
  | { type: 'splitRegion'; id: number; beat: number }
  | { type: 'addNotes'; regionId: number; notes: NoteInput[] }
  | { type: 'updateNotes'; regionId: number; changes: NoteChange[] }
  | { type: 'removeNotes'; regionId: number; ids: number[] }
  | { type: 'setControls'; regionId: number; kind: ControlKind; from: number; to: number; points: { beat: number; value: number }[] }
  | { type: 'setTrackParams'; id: number; values: Settings; reset?: boolean }   // reset: everything else back to default first
  | { type: 'setChain'; id: number; chain: string[] }      // the effects in order; settings of ones left out are dropped
  | { type: 'setRouting'; id: number; output?: number | null; sends?: Send[] }   // output null: the master
  | { type: 'setDrum'; id: number; values: Settings }
  | { type: 'setMaster'; values: Settings }
  | { type: 'setAutomation'; id: number; param: string; points?: AutomationPoint[]; on?: boolean }
  | { type: 'removeAutomation'; id: number; param: string }
  | { type: 'addSample'; sample: Omit<SampleInfo, 'id'> }
  | { type: 'updateSample'; id: number; name: string }
  | { type: 'removeSample'; id: number }
  | { type: 'setSampler'; id: number; values: SamplerValues }
  // Between the 808 kit and a sampler, for changing a drum track's kit. Notes
  // move to the pitches that play the same drums (old pitch -> new).
  | { type: 'setTrackKind'; id: number; kind: 'drums' | 'sampler'; pitches?: Record<number, number> };

export class CommandError extends Error {}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const finite = (x: number, what: string) => {
  if (!Number.isFinite(x)) throw new CommandError(`${what} must be a number`);
  return x;
};
const minLength = 1 / 64;

function cleanNote(n: NoteInput, id: number): Note {
  return {
    id,
    pitch: clamp(Math.round(finite(n.pitch, 'pitch')), 0, 127),
    start: finite(n.start, 'start'),
    length: Math.max(minLength, finite(n.length, 'length')),
    velocity: clamp(Math.round(finite(n.velocity, 'velocity')), 1, 127),
  };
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
        const [count, unit] = cmd.timeSignature;
        if (![1, 2, 4, 8, 16].includes(unit) || count < 1 || count > 32) throw new CommandError('Unsupported time signature');
        next.timeSignature = [Math.round(count), unit];
      }
      if (cmd.metronome !== undefined) next.metronome = cmd.metronome;
      if (cmd.countIn !== undefined) next.countIn = cmd.countIn;
      return { song: next };
    }
    case 'setLoop': {
      const loop = { ...song.loop };
      if (cmd.on !== undefined) loop.on = cmd.on;
      if (cmd.start !== undefined) loop.start = Math.max(0, finite(cmd.start, 'loop start'));
      if (cmd.end !== undefined) loop.end = finite(cmd.end, 'loop end');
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

    case 'addTrack': {
      if (song.tracks.length >= maxTracks) throw new CommandError(`A song can have ${maxTracks} tracks`);
      const id = song.nextId;
      const track: Track = {
        id, name: cmd.name ?? (cmd.kind === 'bus' ? 'Bus' : cmd.sound.name), kind: cmd.kind ?? 'instrument', sound: cmd.sound,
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
      return { song: { ...song, tracks: song.tracks.filter(t => t.id !== cmd.id).map(t => forgetTrack(t, cmd.id)) } };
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
      return mapTrack(song, cmd.id, t => ({
        ...t,
        ...(p.name !== undefined ? { name: p.name.trim() || t.name } : {}),
        ...(p.volumeDb !== undefined ? { volumeDb: clamp(finite(p.volumeDb, 'volume'), -60, 6) } : {}),
        ...(p.pan !== undefined ? { pan: clamp(finite(p.pan, 'pan'), -1, 1) } : {}),
        ...(p.mute !== undefined ? { mute: p.mute } : {}),
        ...(p.solo !== undefined ? { solo: p.solo } : {}),
        ...(p.mono !== undefined ? { mono: p.mono } : {}),
        ...(p.glide !== undefined ? { glide: clamp(Math.round(p.glide), 0, 99) } : {}),
        ...(p.bendRange !== undefined ? { bendRange: clamp(Math.round(p.bendRange), 0, 24) } : {}),
      }));
    }
    case 'setTrackSound':
      return mapTrack(song, cmd.id, t => ({
        ...t, sound: cmd.sound,
        // A track still named after its old sound takes the new sound's name.
        name: t.name === t.sound.name ? cmd.sound.name : t.name,
      }));

    case 'addRegion': {
      if (song.tracks.find(t => t.id === cmd.trackId)?.kind === 'bus') throw new CommandError('A bus plays other tracks, not regions of its own');
      const id = song.nextId;
      let nextId = id + 1;
      const r = cmd.region;
      const length = Math.max(minLength, finite(r.length ?? 4, 'length'));
      const audio = r.audio ? cleanClip(song, r.audio, length) : undefined;
      const region: Region = {
        id,
        name: r.name ?? '',
        start: Math.max(0, finite(r.start ?? 0, 'start')),
        length,
        loopLength: audio ? length : Math.max(minLength, r.loopLength ?? length),
        quantize: cleanQuantize(r.quantize ?? {}),
        notes: audio ? [] : sortNotes((r.notes ?? []).map(n => cleanNote(n, nextId++))),
        controls: audio ? [] : sortControls(r.controls ?? []),
        ...(audio ? { audio } : {}),
      };
      if (!song.tracks.some(t => t.id === cmd.trackId)) throw new CommandError('No such track');
      const next = mapTrack({ ...song, nextId }, cmd.trackId, t => ({ ...t, regions: sortRegions([...t.regions, region]) }));
      return { song: next.song, created: id };
    }
    case 'updateRegion': {
      const found = locate(song, cmd.id);
      if (!found) throw new CommandError('No such region');
      const p = cmd.props;
      const old = found.region;
      const region: Region = {
        ...old,
        ...(p.name !== undefined ? { name: p.name } : {}),
        ...(p.start !== undefined ? { start: Math.max(0, finite(p.start, 'start')) } : {}),
        ...(p.length !== undefined ? { length: Math.max(minLength, finite(p.length, 'length')) } : {}),
        ...(p.loopLength !== undefined ? { loopLength: Math.max(minLength, finite(p.loopLength, 'loop length')) } : {}),
        ...(p.quantize !== undefined ? { quantize: cleanQuantize({ ...old.quantize, ...p.quantize }) } : {}),
        ...(p.audio !== undefined && old.audio ? { audio: { ...old.audio, ...p.audio } } : {}),
      };
      // Fades never run past the region, however it was resized.
      if (region.audio) { region.audio = cleanClip(song, region.audio, region.length); region.loopLength = region.length; }
      const targetTrack = p.trackId ?? found.track.id;
      if (p.trackId !== undefined && song.tracks.find(t => t.id === p.trackId)?.kind === 'bus') throw new CommandError('A bus plays other tracks, not regions of its own');
      if (!song.tracks.some(t => t.id === targetTrack)) throw new CommandError('No such track');
      const tracks = song.tracks.map(t => {
        let regions = t.regions;
        if (t.id === found.track.id) regions = regions.filter(r => r.id !== cmd.id);
        if (t.id === targetTrack) regions = sortRegions([...regions, region]);
        return regions === t.regions ? t : { ...t, regions };
      });
      return { song: { ...song, tracks } };
    }
    case 'removeRegions': {
      const ids = new Set(cmd.ids);
      const tracks = song.tracks.map(t => t.regions.some(r => ids.has(r.id))
        ? { ...t, regions: t.regions.filter(r => !ids.has(r.id)) } : t);
      return { song: { ...song, tracks } };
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
      if (r.audio) {
        // The left part keeps the fade in, the right part the fade out.
        const left: Region = { ...r, length: at, loopLength: at, audio: cleanClip(song, { ...r.audio, fadeOut: 0 }, at) };
        const right: Region = { ...r, id: rightId, start: r.start + at, length: r.length - at, loopLength: r.length - at,
          audio: cleanClip(song, { ...r.audio, offset: clipSourceTime(song, r.audio, at), fadeIn: 0 }, r.length - at) };
        const tracks = song.tracks.map(t => t.id !== found.track.id ? t
          : { ...t, regions: sortRegions([...t.regions.filter(x => x.id !== r.id), left, right]) });
        return { song: { ...song, tracks, nextId }, created: rightId };
      }
      const expanded = r.length > r.loopLength ? expandLoop(r) : r;
      const leftNotes = expanded.notes.filter(n => n.start < at);
      const rightNotes = expanded.notes.filter(n => n.start >= at)
        .map(n => ({ ...n, id: nextId++, start: n.start - at }));
      const left: Region = { ...expanded, length: at, loopLength: expanded === r ? Math.min(r.loopLength, at) : at,
        notes: leftNotes.map(n => n.start + n.length > at ? { ...n, length: at - n.start } : n),
        controls: expanded.controls.filter(c => c.beat < at) };
      const right: Region = { ...expanded, id: rightId, start: r.start + at, length: r.length - at,
        loopLength: r.length - at, notes: rightNotes,
        controls: expanded.controls.filter(c => c.beat >= at).map(c => ({ ...c, beat: c.beat - at })) };
      const tracks = song.tracks.map(t => t.id !== found.track.id ? t
        : { ...t, regions: sortRegions([...t.regions.filter(x => x.id !== r.id), left, right]) });
      return { song: { ...song, tracks, nextId }, created: rightId };
    }

    case 'addNotes': {
      let nextId = song.nextId;
      const added = cmd.notes.map(n => cleanNote(n, nextId++));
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
          if (spec.track && v) {
            v = Math.round(v);
            if (v === t.id || !song.tracks.some(x => x.id === v)) throw new CommandError(`No other track ${v} to listen to`);
          }
          if (key === 'volume') volumeDb = v;
          else if (key === 'pan') pan = v;
          else if (v === spec.def) delete fx[key];
          else fx[key] = v;
        }
        return { ...t, fx, volumeDb, pan };
      });
    case 'setChain':
      return mapTrack(song, cmd.id, t => {
        if (cmd.chain.length > maxChain) throw new CommandError(`A track has room for ${maxChain} effects`);
        const seen = new Set<string>();
        for (const inst of cmd.chain) {
          if (!/^[a-z]+([2-9]|1[0-2])?$/.test(inst) || !instanceType(inst)) throw new CommandError(`No effect called ${inst}`);
          if (seen.has(inst)) throw new CommandError(`${inst} is in the chain twice`);
          seen.add(inst);
        }
        const keep = (key: string) => !key.includes('.') || seen.has(key.slice(0, key.indexOf('.')));
        const fx = Object.fromEntries(Object.entries(t.fx).filter(([k]) => keep(k)));
        const next: Track = { ...t, fx, automation: t.automation.filter(l => keep(l.param)) };
        if (cmd.chain.join() === classicChain.join()) delete next.chain;
        else next.chain = [...cmd.chain];
        return next;
      });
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
        const v = value === null ? spec.def : clampParam(spec, finite(value, key));
        if (v === spec.def) delete master[key];
        else master[key] = v;
      }
      return { song: { ...song, master } };
    }
    case 'setAutomation':
      return mapTrack(song, cmd.id, t => {
        const spec = trackSpec(cmd.param);
        if (!spec) throw new CommandError(`No setting called ${cmd.param}`);
        const old = t.automation.find(l => l.param === cmd.param);
        const points = cmd.points
          ? cmd.points.map(p => ({ beat: Math.max(0, finite(p.beat, 'beat')), value: clampParam(spec, finite(p.value, 'value')) }))
            .sort((a, b) => a.beat - b.beat)
          : old?.points ?? [];
        const lane = { param: cmd.param, on: cmd.on ?? old?.on ?? true, points };
        return { ...t, automation: old ? t.automation.map(l => l === old ? lane : l) : [...t.automation, lane] };
      });
    case 'removeAutomation':
      return mapTrack(song, cmd.id, t => ({ ...t, automation: t.automation.filter(l => l.param !== cmd.param) }));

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
      const used = song.tracks.some(t => (t.sampler && samplerSamples(t.sampler).includes(cmd.id)) || t.regions.some(r => r.audio?.sample === cmd.id));
      if (used) throw new CommandError('That sample is still used by a track');
      return { song: { ...song, samples: song.samples.filter(s => s.id !== cmd.id) } };
    }
    case 'setSampler':
      return mapTrack(song, cmd.id, t => {
        if (t.kind !== 'sampler') throw new CommandError('Not a sampler track');
        return { ...t, sampler: cleanSampler(song, { ...(t.sampler ?? newSampler()), ...cmd.values }) };
      });
    case 'setTrackKind':
      return mapTrack(song, cmd.id, t => {
        if (![t.kind, cmd.kind].every(k => k === 'drums' || k === 'sampler')) throw new CommandError('Only drum and sampler tracks can swap kits');
        const { sampler, ...rest } = t;
        const to = (p: number) => clamp(Math.round(finite(cmd.pitches?.[p] ?? p, 'pitch')), 0, 127);
        return {
          ...rest, kind: cmd.kind, sound: cmd.kind === 'drums' ? drumSound : samplerSound,
          ...(cmd.kind === 'sampler' ? { sampler: sampler ?? newSampler() } : {}),
          regions: t.regions.map(r => ({ ...r, notes: sortNotes(r.notes.map(n => ({ ...n, pitch: to(n.pitch) }))) })),
        };
      });
  }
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
  return {
    sample: s.id,
    offset: clamp(finite(a.offset ?? 0, 'offset'), 0, s.frames / 44100),
    gainDb: clamp(finite(a.gainDb ?? 0, 'gain'), -60, 24),
    ...(fadeIn > 1e-6 ? { fadeIn } : {}),
    ...(fadeOut > 1e-6 ? { fadeOut } : {}),
    ...(bpm !== undefined ? { bpm } : {}),
    ...(bpm !== undefined && a.warp?.length ? { warp: cleanWarp(a.warp, s.frames / 44100) } : {}),
    ...(Math.abs(pitch) > 1e-4 ? { pitch } : {}),
    ...(a.stretch === 'tones' ? { stretch: 'tones' as const } : {}),
  };
}

// Warp markers in order, each later in both time and beat than the one
// before (one that is not is dropped), inside the recording.
function cleanWarp(list: WarpMarker[], seconds: number): WarpMarker[] {
  const sorted = list.map(m => ({ time: clamp(finite(m.time, 'warp time'), 0, seconds), beat: finite(m.beat, 'warp beat') }))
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
    return {
      sample: z.sample, start: Math.min(start, end), end: Math.max(start, end),
      root: clamp(Math.round(finite(z.root, 'root')), 0, 127),
      keyLo: Math.min(keyLo, keyHi), keyHi: Math.max(keyLo, keyHi), velLo: Math.min(velLo, velHi), velHi: Math.max(velLo, velHi),
      ...(z.tune ? { tune: clamp(finite(z.tune, 'tune'), -48, 48) } : {}),
      ...(z.gainDb ? { gainDb: clamp(finite(z.gainDb, 'gain'), -60, 24) } : {}),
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
    ...(zones.length ? { zones } : { zones: undefined }),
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
      { type: 'updateTrack', id: copy, props: { volumeDb: t.volumeDb, pan: t.pan, mono: t.mono, glide: t.glide, bendRange: t.bendRange } },
      ...(t.chain ? [{ type: 'setChain', id: copy, chain: t.chain } as Command] : []),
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
  };
}
function sortRegions(regions: Region[]): Region[] { return regions.sort((a, b) => a.start - b.start); }
function sortControls(controls: Control[]): Control[] {
  return [...controls].sort((a, b) => a.beat - b.beat);
}
function mapTrack(song: Song, id: number, f: (t: Track) => Track): { song: Song } {
  if (!song.tracks.some(t => t.id === id)) throw new CommandError('No such track');
  return { song: { ...song, tracks: song.tracks.map(t => t.id === id ? f(t) : t) } };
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
  return {
    ...song,
    tracks: song.tracks.map(t => t !== found.track ? t : { ...t, regions: t.regions.map(r => r.id === id ? f(r) : r) }),
  };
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
