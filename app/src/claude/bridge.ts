// The Claude interface, inside the app: each tool Claude calls (through the
// MCP server, mcp/server.mjs, and the desktop window's local port) runs here
// against the song that is open, as one undo step named "Claude: …", so you see
// every change as it happens and one Ctrl+Z takes it back.
//
// Times are in beats (quarter notes) from the song's start; bar 1 starts at
// beat 0. Pitches are numbers (60 = C4) or names ("C4", "F#3", "Bb2").
import type { AppState } from '../ui/state';
import { kindOf, type LibrarySound } from '../library';
import { newTrack, putSound, takesSounds, trackSoundOf } from '../ui/instruments';
import { isBuiltIn, recordedName } from '../audio/instruments.ts';
import { rackLimits, rackTypes, type RackPatch } from '../audio/rack.ts';
import { rackEffects, rackSounds } from '../audio/racks.ts';
import type { Command, NoteInput } from '../song/commands.ts';
import { barAt, barCeil, barNumber, barStart, signatureAt, tempoAt } from '../song/tempo.ts';
import { builtInGrooves } from '../song/tools.ts';
import { clipParts, clipSamples } from '../song/takes.ts';
import { audioSound, drumSound, findRegion, findTrack, linkedWith, maxTempo, minTempo, newSong, padCount, padNote, regionEnd, samplerSamples, samplerSound, type SampleInfo, type Song, type Track, type TrackSound, clipSourceTime } from '../song/model.ts';
import { samples, sampleRate, evenSlices, slicesAt, type SampleAudio } from '../audio/samples.ts';
import { balance, keyOf, levels, mainPitch, onsets, spectrogramPixels, strongest, tempoOf } from '../audio/sampletools.ts';
import { chordsByBar, detectKey, findClashes, heardNotes, outOfKey, parsePitch, pitchName } from '../song/analysis.ts';
import { measureSong } from '../audio/measure.ts';
import { listen } from './listen.ts';
import { songEnd } from '../audio/render.ts';
import { classicChain, effectPresets, fxTypes, masterParams, masterPresets, maxChain, maxSends, mixParams, trackParams } from '../audio/params.ts';
import { kitPads, padName, drumParts, kickPresets, kitPart } from '../audio/drums.ts';
import { drumKits } from '../audio/drumkits.ts';
import { kitName, use808, useKit } from '../ui/kits';
import { exportToGame } from '../ui/export';
import type { Session } from '../ui/songs';
import { files } from '../storage';

type Args = Record<string, any>;

export interface BridgeContext {
  state: AppState;
  session: Session;
  firstSound: () => TrackSound;
  openEditor: (regionId: number) => void;
}

export class ClaudeBridge {
  private c: BridgeContext;
  constructor(c: BridgeContext) { this.c = c; }

  private get state() { return this.c.state; }
  private get song() { return this.c.state.song; }

  async call(tool: string, args: Args = {}): Promise<unknown> {
    const fn = (this.tools as Record<string, (a: Args) => unknown>)[tool];
    if (!fn) throw new Error(`No tool called ${tool}. Tools: ${Object.keys(this.tools).join(', ')}`);
    return await fn.call(this, args ?? {});
  }

  // ---- helpers ------------------------------------------------------------------------

  // The beat a bar starts on: 1-based, parts of a bar allowed, any time signatures on the way.
  private beatOfBar(bar: unknown): number {
    const n = Number(bar) - 1;
    if (!Number.isFinite(n)) throw new Error(`${JSON.stringify(bar)} is not a bar number`);
    return barStart(this.song, Math.max(0, n));
  }
  private where(beat: number) {
    const b = barAt(this.song, beat);
    const within = Math.round((beat - b.start) * 1000) / 1000;
    return within ? `bar ${b.index + 1} + ${within} beats` : `bar ${b.index + 1}`;
  }
  // From a beat to a beat, as "1-8": its first and last bar.
  private bars(from: number, to: number) { return `${+(barNumber(this.song, from) + 1).toFixed(3)}-${+barNumber(this.song, to).toFixed(3)}`; }

  private track(ref: unknown): Track {
    const song = this.song;
    if (typeof ref === 'number') { const t = findTrack(song, ref); if (t) return t; }
    if (typeof ref === 'string') {
      const t = song.tracks.find(x => x.name.toLowerCase() === ref.toLowerCase()) ?? (Number.isInteger(Number(ref)) ? findTrack(song, Number(ref)) : null);
      if (t) return t;
    }
    throw new Error(`No track ${JSON.stringify(ref)}. Tracks: ${song.tracks.map(t => `${t.id} “${t.name}”`).join(', ') || 'none'}`);
  }

  // A sound of the library by name. "rack:Marimba", "recorded:Marimba" or
  // "fm:Marimba" says which, where two kinds share a name.
  private sound(name: string): LibrarySound {
    const [, kind, given] = /^(?:(fm|rack|recorded):)?([^]*)$/i.exec(String(name).replace(/\s+/g, ' ').trim())!;
    const list = this.state.library.filter(x => !kind || kindOf(x) === kind.toLowerCase()), n = given.trim().toLowerCase();
    const s = list.find(x => x.name === given.trim()) ?? list.find(x => x.name.toLowerCase() === n)
      ?? list.find(x => (x.fm?.yamaha ?? '').toLowerCase() === n || (x.fm?.original ?? '').toLowerCase() === n);
    if (!s) {
      const near = list.filter(x => x.name.toLowerCase().includes(n.split(' ')[0])).slice(0, 8).map(x => x.name);
      throw new Error(`No sound called “${name}”.${near.length ? ` Close: ${near.join(', ')}.` : ''} List them with the sounds tool.`);
    }
    return s;
  }

  // A rack in as few words as say it: what each module is set to, and the cables.
  private rackSummary(p: RackPatch) {
    return { modules: Object.fromEntries(p.modules.map(m => [m.id, m.p])), cables: p.cables };
  }

  // Start of a part: start (beats) or bar (1-based), plus beat within the bar.
  private startOf(a: Args): number {
    if (a.start !== undefined) return Number(a.start);
    if (a.bar !== undefined) return this.beatOfBar(a.bar) + Number(a.beat ?? 0);
    return 0;
  }

  // Runs commands as one undo step, "Claude: label". Returns what they created.
  private step(label: string, body: (run: (cmd: Command) => number | undefined) => void): (number | undefined)[] {
    const h = this.state.history;
    const created: (number | undefined)[] = [];
    h.begin(`Claude: ${label}`);
    try {
      body(cmd => { const id = h.do(cmd); created.push(id); return id; });
      h.commit();
    } catch (err) {
      h.cancel();
      throw err;
    }
    this.state.toast(`Claude: ${label}`);
    return created;
  }

  private notesIn(list: Args[]): NoteInput[] {
    if (!Array.isArray(list)) throw new Error('notes must be a list of { pitch, start, length, velocity? }');
    return list.map((n, i) => {
      const start = Number(n.start), length = Number(n.length ?? n.len ?? n.duration);
      if (!Number.isFinite(start) || start < 0) throw new Error(`Note ${i}: start must be a number of beats from the region's start`);
      if (!Number.isFinite(length) || length <= 0) throw new Error(`Note ${i}: length must be a positive number of beats`);
      const velocity = n.velocity === undefined ? 96 : Math.round(Number(n.velocity));
      return {
        pitch: parsePitch(n.pitch ?? n.note), start, length, velocity: Math.max(1, Math.min(127, velocity)),
        ...(n.chance !== undefined ? { chance: Number(n.chance) } : {}), ...(n.ratchet !== undefined ? { ratchet: Number(n.ratchet) } : {}),
      };
    });
  }

  private sample(ref: unknown): SampleInfo {
    const list = this.song.samples;
    const s = typeof ref === 'number' || /^\d+$/.test(String(ref)) ? list.find(x => x.id === Number(ref))
      : list.find(x => x.name.toLowerCase() === String(ref ?? '').toLowerCase());
    if (!s) throw new Error(`No sample ${JSON.stringify(ref)}. Samples: ${list.map(x => `${x.id} “${x.name}”`).join(', ') || 'none (import one with samples action "import")'}`);
    return s;
  }
  private audioOf(s: SampleInfo): SampleAudio {
    const a = samples.get(s.file);
    if (!a) throw new Error(`The sample “${s.name}” is not loaded (its file may be missing)`);
    return a;
  }
  // A stretch of a sample in frames, from seconds.
  private span(a: Args, audio: SampleAudio): [number, number] {
    const from = Math.max(0, Math.round(Number(a.start_s ?? 0) * sampleRate));
    const to = Math.min(audio.frames, a.end_s !== undefined ? Math.round(Number(a.end_s) * sampleRate) : audio.frames);
    if (to - from < 64) throw new Error('That stretch is too short');
    return [from, to];
  }
  private secs(frames: number) { return Math.round(frames / sampleRate * 1000) / 1000; }

  private samplerSummary(t: Track) {
    const s = t.sampler!;
    const info = s.sample !== null ? this.song.samples.find(x => x.id === s.sample) : undefined;
    return {
      mode: s.mode, sample: info ? `${info.id} “${info.name}”` : null,
      ...(s.mode === 'chop'
        ? { pads: s.slices.map((x, i) => `${i + 1} (${pitchName(padNote + i)})${x.name || x.sample !== undefined ? ` ${padName(s, i, this.song.samples)}` : ''}: ${this.secs(x.start)}-${this.secs(x.end)}s${x.pitch ? ` ${x.pitch > 0 ? '+' : ''}${x.pitch}st` : ''}${x.gainDb ? ` ${x.gainDb}dB` : ''}${x.reverse ? ' rev' : ''}`), oneShot: s.oneShot, choke: s.choke }
        : { start_s: this.secs(s.start), end_s: this.secs(s.end), root: pitchName(s.root), tune: s.tune, loop: s.loop ? `${this.secs(s.loopStart)}-${this.secs(s.loopEnd)}s` : false, reverse: s.reverse, choke: s.choke,
          ...(s.zones?.length ? { zones: s.zones.map(z => `sample ${z.sample}: keys ${pitchName(z.keyLo)}-${pitchName(z.keyHi)}, root ${pitchName(z.root)}, velocity ${z.velLo}-${z.velHi}`) } : {}) }),
      gainDb: s.gainDb, envelope: { attack: s.attack, decay: s.decay, sustain: s.sustain, release: s.release },
    };
  }

  private summary(song: Song) {
    const notes = heardNotes(song);
    const key = detectKey(notes);
    const chords = chordsByBar(song, notes);
    return {
      title: song.title, tempo: song.tempo, timeSignature: song.timeSignature.join('/'), beatsPerBar: barAt(song, 0).length,
      ...(song.tempoMap?.length ? { tempoChanges: song.tempoMap.map(p => ({ ...p, at: this.where(p.beat) })) } : {}),
      ...(song.signatures?.length ? { timeSignatureChanges: song.signatures.map(p => ({ beat: p.beat, timeSignature: p.timeSignature.join('/'), at: this.where(p.beat) })) } : {}),
      ...(song.sections?.length ? { sections: song.sections.map(s => ({ ...s, bars: this.bars(s.start, s.start + s.length) })) } : {}),
      lengthBars: +barNumber(song, songEnd(song)).toFixed(3), key: key?.name ?? null,
      loop: song.loop.on ? { bars: this.bars(song.loop.start, song.loop.end), start: song.loop.start, end: song.loop.end } : 'off',
      markers: song.markers.map(m => ({ id: m.id, name: m.name, beat: m.beat, at: this.where(m.beat) })),
      master: song.master,
      ...(song.masterChain?.length ? { masterChain: song.masterChain } : {}),
      ...(song.masterRacks ? { masterRacks: Object.fromEntries(Object.entries(song.masterRacks).map(([k, p]) => [k, this.rackSummary(p)])) } : {}),
      ...(song.automation?.length ? { masterAutomation: song.automation.map(l => `${l.param} (${l.points.length} points${l.on ? '' : ', off'})`) } : {}),
      tracks: song.tracks.map(t => ({
        id: t.id, name: t.name, kind: t.kind, ...(t.folder !== undefined ? { folder: t.folder } : {}), ...(t.color ? { color: t.color } : {}), ...(t.midiOut ? { midiOut: t.midiOut } : {}), ...(t.input ? { input: t.input } : {}),
        sound: t.kind === 'drums' ? '808 kit' : recordedName(t) ? `recorded:${recordedName(t)}` : t.kind === 'sampler' ? 'sampler' : t.kind === 'audio' ? 'audio clips' : t.kind === 'bus' ? 'bus' : t.sound.name + (t.sound.edited ? ' (edited)' : ''),
        ...(t.sound.rack ? { rack: this.rackSummary(t.sound.rack) } : {}), ...(t.racks ? { racks: Object.fromEntries(Object.entries(t.racks).map(([k, p]) => [k, this.rackSummary(p)])) } : {}),
        ...(t.chain ? { chain: t.chain } : {}), ...(t.output !== undefined ? { output: t.output } : {}), ...(t.sends ? { sends: t.sends } : {}),
        ...(t.kind === 'sampler' && kitName(song, t) ? { kitName: kitName(song, t) } : {}),
        ...(t.sampler && !recordedName(t) ? { sampler: this.samplerSummary(t) } : {}),
        volumeDb: t.volumeDb, pan: t.pan, ...(t.mute ? { mute: true } : {}), ...(t.solo ? { solo: true } : {}),
        ...(Object.keys(t.fx).length ? { fx: t.fx } : {}), ...(t.kind === 'drums' && Object.keys(t.kit).length ? { kit: t.kit } : {}),
        ...(t.automation.length ? { automation: t.automation.map(l => `${l.param} (${l.points.length} points${l.on ? '' : ', off'})`) } : {}),
        regions: t.regions.map(r => {
          const pitches = r.notes.map(n => n.pitch);
          return {
            id: r.id, name: r.name || undefined, start: r.start, length: r.length, ...(r.loopLength < r.length ? { loopLength: r.loopLength } : {}),
            bars: this.bars(r.start, regionEnd(r)), ...(r.link !== undefined ? { link: r.link } : {}), ...(r.color ? { color: r.color } : {}),
            ...(r.audio ? { audio: { sample: r.audio.sample, offset_s: r.audio.offset, gainDb: r.audio.gainDb, ...(r.audio.fadeIn ? { fadeIn: r.audio.fadeIn } : {}), ...(r.audio.fadeOut ? { fadeOut: r.audio.fadeOut } : {}), ...(r.audio.bpm !== undefined ? { bpm: r.audio.bpm, stretch: r.audio.stretch ?? 'beats', ...(r.audio.warp?.length ? { warp: r.audio.warp } : {}) } : {}), ...(r.audio.pitch ? { pitch: r.audio.pitch } : {}), ...(r.audio.takes ? { takes: r.audio.takes.map(k => ({ id: k.id, name: k.name, sample: k.sample })), heard: clipParts(song, r).map(p => ({ take: p.take, from: +p.start.toFixed(3), to: +(p.start + p.length).toFixed(3) })) } : {}), seconds: Math.round(clipSourceTime(song, r.audio, r.length, r.start) * 1000 - r.audio.offset * 1000) / 1000 } } : { notes: r.notes.length }),
            ...(pitches.length ? { range: `${pitchName(Math.min(...pitches))}-${pitchName(Math.max(...pitches))}` } : {}),
          };
        }),
      })),
      ...(song.folders.length ? { folders: song.folders.map(f => ({ id: f.id, name: f.name })) } : {}),
      ...(song.samples.some(s => !isBuiltIn(s)) ? { samples: song.samples.filter(s => !isBuiltIn(s)).map(s => ({ id: s.id, name: s.name, seconds: this.secs(s.frames), channels: s.channels, ...(s.source ? { source: s.source } : {}) })) } : {}),
      chordsByBar: chords.map((c, i) => `${i + 1}:${c || '-'}`).join(' '),
      undo: this.state.history.undoLabel || null,
      units: 'start/length in beats (quarter notes) from the song start; bar 1 starts at beat 0. Pitches: 60 = C4.',
    };
  }

  // ---- the tools ------------------------------------------------------------------------

  readonly tools = {
    song(this: ClaudeBridge) {
      return this.summary(this.song);
    },

    notes(this: ClaudeBridge, a: Args) {
      const found = findRegion(this.song, Number(a.region));
      if (!found) throw new Error(`No region ${a.region}`);
      const r = found.region;
      return {
        region: r.id, track: found.track.name, start: r.start, length: r.length, loopLength: r.loopLength, quantize: r.quantize,
        notes: r.notes.map(n => ({ id: n.id, pitch: pitchName(n.pitch), start: n.start, length: n.length, velocity: n.velocity, ...(n.chance !== undefined ? { chance: n.chance } : {}), ...(n.ratchet ? { ratchet: n.ratchet } : {}) })),
        ...(r.link !== undefined ? { linkedWith: linkedWith(this.song, r).filter(x => x !== r).map(x => x.id), link: 'These regions share these notes: a change here changes them all. unlinkRegions gives this one its own.' } : {}),
        ...(r.controls.length ? { controls: r.controls } : {}),
        units: 'note start is in beats from the region start',
      };
    },

    write_part(this: ClaudeBridge, a: Args) {
      const notes = this.notesIn(a.notes ?? []);
      const start = this.startOf(a);
      const bar = barAt(this.song, start).length;
      const last = Math.max(0, ...notes.map(n => n.start + n.length));
      const length = a.length !== undefined ? Number(a.length) : a.bars !== undefined ? this.beatOfBar(barNumber(this.song, start) + 1 + Number(a.bars)) - start : Math.max(bar, barCeil(this.song, start + last - 1e-9) - start);
      if (!(length > 0)) throw new Error('length must be positive');
      let trackId: number | undefined;
      const label = a.label ?? '';
      const created = this.step(label || 'write a part', run => {
        if (a.new_track) {
          const nt = a.new_track as Args;
          const drums = nt.kind === 'drums' || nt.sound === '808' || nt.sound === 'drums';
          trackId = drums ? run({ type: 'addTrack', kind: 'drums', sound: drumSound, name: nt.name }) : newTrack(run, () => this.state.history.song, this.sound(nt.sound ?? 'E.PIANO 1'), undefined, nt.name);
          if (trackId === undefined) throw new Error('Could not add the track');
          if (nt.volumeDb !== undefined || nt.pan !== undefined) run({ type: 'updateTrack', id: trackId, props: { ...(nt.volumeDb !== undefined ? { volumeDb: Number(nt.volumeDb) } : {}), ...(nt.pan !== undefined ? { pan: Number(nt.pan) } : {}) } });
        } else {
          trackId = this.track(a.track).id;
        }
        if (a.replace) {
          const t = findTrack(this.state.history.song, trackId)!;
          const hit = t.regions.filter(r => r.start < start + length - 1e-9 && regionEnd(r) > start + 1e-9).map(r => r.id);
          if (hit.length) run({ type: 'removeRegions', ids: hit });
        }
        run({
          type: 'addRegion', trackId,
          region: { name: a.name ?? '', start, length, loopLength: a.loop_length !== undefined ? Number(a.loop_length) : length, notes, ...(a.quantize ? { quantize: a.quantize } : {}) },
        });
      });
      const regionId = created.at(-1)!;
      const t = findTrack(this.song, trackId!)!;
      this.c.openEditor(regionId);
      return { track: { id: t.id, name: t.name }, region: regionId, start, length, at: this.where(start), notes: notes.length, undo: this.state.history.undoLabel };
    },

    edit(this: ClaudeBridge, a: Args) {
      const commands = a.commands as Args[];
      if (!Array.isArray(commands) || !commands.length) throw new Error('commands must be a non-empty list');
      const label = String(a.label ?? `${commands.length} edit${commands.length === 1 ? '' : 's'}`);
      const ids: (number | undefined)[] = [];      // what each command created
      this.step(label, run => {
        const now = () => this.state.history.song;
        commands.forEach((raw, i) => {
          // "$2" stands for the id created by command 2 of this list.
          const cmd = JSON.parse(JSON.stringify(raw), (_k, v) => {
            if (typeof v === 'string' && /^\$\d+$/.test(v)) {
              const id = ids[Number(v.slice(1))];
              if (id === undefined) throw new Error(`Command ${i}: ${v} created nothing`);
              return id;
            }
            return v;
          }) as Args;
          if (cmd.soundName !== undefined) {
            if (cmd.type === 'addTrack' && (cmd.kind === 'drums' || cmd.soundName === '808')) cmd.sound = drumSound;
            else {
              const s = this.sound(cmd.soundName);
              try {
                if (cmd.type === 'addTrack' && s.recorded) { ids.push(newTrack(run, now, s, cmd.index, cmd.name)); return; }
                if (cmd.type === 'setTrackSound') {
                  const t = findTrack(now(), cmd.id);
                  if (!t) throw new Error(`No track ${cmd.id}`);
                  if (!takesSounds(t)) throw new Error(`Track “${t.name}” plays ${t.kind === 'sampler' ? 'samples of its own' : t.kind === 'drums' ? 'drums' : 'no instrument'}: add a new track for this sound`);
                  putSound(run, now, t.id, s);
                  ids.push(undefined);
                  return;
                }
              } catch (err) { throw new Error(`Command ${i} (${cmd.type}): ${(err as Error).message}`); }
              cmd.sound = trackSoundOf(s);
            }
            delete cmd.soundName;
          }
          if (cmd.type === 'addTrack' && cmd.kind === 'drums' && !cmd.sound) cmd.sound = drumSound;
          if (cmd.type === 'addTrack' && cmd.kind === 'sampler' && !cmd.sound) cmd.sound = samplerSound;
          if (cmd.type === 'addTrack' && (cmd.kind === 'audio' || cmd.kind === 'bus') && !cmd.sound) cmd.sound = audioSound;
          // A ready-made rack by name.
          if (cmd.type === 'setRack' && typeof cmd.patch === 'string') {
            const list = cmd.effect ? rackEffects : rackSounds, found = list.find(r => r.name.toLowerCase() === cmd.patch.toLowerCase() || r.id === cmd.patch);
            if (!found) throw new Error(`Command ${i}: no rack called “${cmd.patch}”. There are: ${list.map(r => r.name).join(', ')}`);
            cmd.patch = found.patch;
          }
          // Sampler positions may be given in seconds: values.seconds = true.
          if (cmd.type === 'setSampler' && cmd.values?.seconds) {
            const v = cmd.values;
            delete v.seconds;
            const f = (x: unknown) => Math.round(Number(x) * sampleRate);
            for (const k of ['start', 'end', 'loopStart', 'loopEnd']) if (v[k] !== undefined) v[k] = f(v[k]);
            if (Array.isArray(v.slices)) v.slices = v.slices.map((x: Args) => ({ ...x, start: f(x.start), end: f(x.end) }));
            if (Array.isArray(v.zones)) v.zones = v.zones.map((x: Args) => ({ ...x, start: f(x.start), end: f(x.end), ...(x.loopEnd !== undefined ? { loopStart: f(x.loopStart ?? 0), loopEnd: f(x.loopEnd) } : {}) }));
          }
          // Zone keys and roots may be note names.
          if (cmd.type === 'setSampler' && Array.isArray(cmd.values?.zones)) {
            cmd.values.zones = cmd.values.zones.map((z: Args) => ({ ...z, root: parsePitch(z.root), keyLo: parsePitch(z.keyLo), keyHi: parsePitch(z.keyHi) }));
          }
          if (cmd.type === 'setSampler' && cmd.values?.root !== undefined) cmd.values.root = parsePitch(cmd.values.root);
          if (cmd.type === 'addNotes' || (cmd.type === 'addRegion' && cmd.region?.notes)) {
            const target = cmd.type === 'addNotes' ? cmd : cmd.region;
            target.notes = this.notesIn(target.notes);
          }
          if (cmd.type === 'updateNotes') for (const ch of cmd.changes ?? []) if (ch.pitch !== undefined) ch.pitch = parsePitch(ch.pitch);
          try { ids.push(run(cmd as Command)); } catch (err) { throw new Error(`Command ${i} (${cmd.type}): ${(err as Error).message}`); }
        });
      });
      return { created: ids.map((id, i) => id === undefined ? null : { command: i, id }).filter(Boolean), undo: this.state.history.undoLabel };
    },

    sounds(this: ClaudeBridge, a: Args) {
      const q = String(a.query ?? '').toLowerCase();
      const list = this.state.library.filter(s => (!a.category || s.category.toLowerCase() === String(a.category).toLowerCase())
        && (!a.kind || kindOf(s) === String(a.kind).toLowerCase())
        && (!q || [s.name, s.fm?.yamaha, s.category, s.about, s.also].some(x => (x ?? '').toLowerCase().includes(q))));
      const by: Record<string, string[]> = {};
      for (const s of list) (by[s.category] ??= []).push(s.fm ? s.name + (s.fm.yamaha && s.fm.yamaha !== s.name ? ` (=${s.fm.yamaha})` : '') : `${kindOf(s)}:${s.name} (${s.about})`);
      return { count: list.length, byCategory: by, kinds: 'Plain names are FM sounds. recorded: are recordings of real instruments, rack: are built from modules (setRack changes them). Use a name with its prefix as soundName.', drums: 'Drum tracks use the 808 kit: addTrack with kind "drums".' };
    },

    controls(this: ClaudeBridge) {
      const info = this.state.engine.info;
      const spec = (p: typeof trackParams[number]) => ({ key: p.key, name: p.name, min: p.min, max: p.max, default: p.def, ...(p.unit ? { unit: p.unit } : {}), ...(p.options ? { options: p.options } : {}), ...(p.choices ? { choices: p.choices } : {}) });
      return {
        track: mixParams.filter(p => p.key !== 'trim' && p.key !== 'mute').map(spec),
        effectTypes: fxTypes.map(e => ({ id: e.id, name: e.name, settings: e.params.map(spec) })),
        chains: `A track's effects run in its chain, in order: by default ${classicChain.join(', ')} (each off until its .on is 1). `
          + `setChain{id,chain:[...]} sets the order and which effects it has, up to ${maxChain}; a second of a type is "eq2", "comp2"…, whose settings are "eq2.low" and so on. `
          + 'Settings of an effect left out of the chain are dropped. comp.sidechain and gate.sidechain are track ids: that track (after its effects, before its fader) drives the compressor or the gate, to duck under a kick or open with it; 0 = itself. '
          + 'space.space 6 takes the echo from a recording: space.sample is its sample id. '
          + 'The whole mix has a chain too, before the master fader and the limiter: setChain{id:null,chain}, its settings in setMaster with "fx." in front ("fx.comp.threshold"), automated with id null. It starts empty. '
          + 'peq is a six-band parametric EQ: b<n>On, b<n>Type (0 low cut 12 dB/oct, 1 low cut 24, 2 low shelf, 3 bell, 4 notch, 5 high shelf, 6 high cut 12, 7 high cut 24), b<n>Freq, b<n>Gain (dB), b<n>Q.',
        routing: `addTrack{kind:"bus",name} makes a bus: it has no regions, and plays what other tracks route or send to it through its own chain and fader. `
          + `setRouting{id,output?:busId|null,sends?:[{to:busId,pre?:true}]} sets where a track plays (null: the master) and up to ${maxSends} sends; a send's level is the setting send<n> (0..1, n from 1). `
          + 'Buses can play into other buses, never in a loop. Solo a track and you hear the buses after it; solo a bus and you hear what plays into it. The old reverb send (setting "reverb") still feeds the shared plate on the master.',
        effectPresets: effectPresets.map(p => ({ name: p.name, values: p.values })),
        masterPresets,
        racks: {
          about: `A rack is an instrument or an effect wired from modules. setRack{id,patch?,edit?} changes a track's own rack (first give it a rack: sound, or an addTrack with one); setRack{id,effect:"rack",patch?,edit?} the rack effect of that name in its chain (id null: the master's). `
            + 'patch is a whole rack {modules:[{type,id?,p:{setting:value}}],cables:["osc1.out>filter1.in"]} or the name of a ready one below. edit changes parts: {add:[{type,id?,p?}],remove:[id],set:{filter1:{cutoff:800}},connect:[cable],disconnect:[cable]}. '
            + `Module ids are the type and a number (osc1). Up to ${rackLimits.modules} modules and ${rackLimits.cables} cables. A cable carries every note at once; several into one input add up; loops are allowed (feedback). Sound sources follow the notes played while their pitch input is empty, and envelopes the key. An instrument needs an "out" module with something plugged in; an effect takes the track's sound from "input", and its knobs rack.k1-rack.k4 (0..1, can be automated) come from "knobs". `
            + 'Every setting of a track\'s own rack can be automated as patch.<module>.<setting>, e.g. patch.filter1.cutoff.',
          modules: rackTypes.map(t => ({ type: t.id, about: t.hint, in: t.ins.map(([k]) => k), out: t.outs.map(([k]) => k), ...(t.only ? { only: t.only } : {}), settings: t.params.map(x => `${x.key} ${x.options ? `[${x.options.map((o, i) => `${i} ${o}`).join(', ')}]` : `${x.min}..${x.max} (${x.def})`}`) })),
          effects: rackEffects.map(r => `${r.name}: ${r.about}`),
        },
        master: masterParams.map(spec),
        drums: {
          notes: drumParts.map(d => `${d.name} ${d.note}${d.notes.length > 1 ? ` (also ${d.notes.filter(n => n !== d.note).join(', ')})` : ''}`),
          parts: [...drumParts.map(d => d.part), kitPart].map(part => ({
            part, name: part === kitPart ? 'Whole kit' : drumParts[part].name,
            params: info.drumParams[part].filter(p => p.name !== 'Dly').map(p => `${part}.${p.index} ${p.name} 0-${p.max}${p.options ? ` [${p.options.join(', ')}]` : ''}`),
          })),
          kickPresets: kickPresets.map(p => ({ name: p.name, hint: p.hint, kit: Object.fromEntries(p.values.map((v, i) => [`0.${i}`, v])) })),
        },
        automation: 'setAutomation{id,param,points:[{beat,value,curve?}],on?} moves a setting over the song: any track setting above by its key, volume, pan, send<n>, and settings of the instrument: '
          + 'voice.<field> on FM tracks (voice.op1.level … voice.op6.level, voice.feedback, voice.lfoSpeed and so on; heard from the next note on), "kit.<part>.<n>" on 808 tracks, sampler.attack|decay|sustain|release (ms, sustain 0..1) on samplers, and glide. '
          + 'id null with master.gain, reverb.* or limiter.* moves the master\'s. curve bends the line from that point to the next: 0 straight, above 0 most of the move comes late, below 0 early (-1..1). Points on one beat make a jump.',
        songStructure: 'setTempoMap{points:[{beat,bpm,glide?}]} gives every tempo change after the start (setSong tempo is the one at the start); glide:true moves evenly to that tempo from the change before, for an accelerando or a ritardando. An empty list clears them. '
          + 'setSignature{beat,timeSignature:[n,d]|null} changes the time signature from a bar line on (null: takes that change out). '
          + 'addSection{start,length,name,color?} names a stretch of the song; updateSection{id,props:{name,color,start,length}}; moveSection{id,to} moves everything in it and closes the gap; copySection{id,to?,linked?}; removeSection{id,contents?} (contents:true cuts its music out as well). '
          + 'insertTime{at,length} opens empty time in every track, removeTime{from,to} cuts it out: notes, automation, tempo, markers and the loop all move along.',
        grooves: { about: 'quantize.groove on a region: {name, step (beats), timing:[beats early (-) or late (+) for each step], velocity:[times louder, each step]}, with quantize.grooveAmount 0..1; groove:null takes it off. The built-in ones:', list: builtInGrooves },
        commands: 'edit takes a list of these: setSong{tempo,timeSignature,title}, setLoop{on,start,end}, addMarker{beat,name}, updateMarker, removeMarker{id}, '
          + 'addTrack{soundName,name,kind}, removeTrack{id}, moveTrack{id,index,folder?}, updateTrack{id,props:{name,volumeDb,pan,mute,solo,mono,glide,bendRange,folder (id, or null to take it out),color ("#rrggbb" or null),midiOut ({port,channel 1-16,local?} to play an external synth, or null)}}, '
          + 'addFolder{name,trackIds} (groups tracks; they gather where the first is), updateFolder{id,name}, removeFolder{id} (ungroups, keeps the tracks), '
          + 'setTrackSound{id,soundName}, setRack (see racks), addRegion{trackId,region:{name,start,length,loopLength,notes,quantize:{grid,strength,swing,groove?,grooveAmount?}}}, '
          + 'updateRegion{id,props:{name,start,length,loopLength,quantize,trackId,color}}, removeRegions{ids}, splitRegion{id,beat}, '
          + 'moveRegions{moves:[{id,start,trackId?}],automation?} and copyRegions{copies:[{id,start,trackId?}],linked?,automation?} (automation:true takes the lanes under them along; linked:true copies share their notes, so a later change to one changes them all; copies get ids in a row from the one created), unlinkRegions{ids}, mergeRegions{ids} (regions of one track into one; a looped region alone: its repeats written out), '
          + 'addNotes{regionId,notes}, updateNotes{regionId,changes:[{id,pitch?,start?,length?,velocity?,chance?,ratchet?}]} (chance 0..1: how often the note plays each time round; ratchet 2-8: it plays as that many quick repeats), removeNotes{regionId,ids}, '
          + 'setControls{regionId,kind:sustain|bend|mod,from,to,points:[{beat,value}]}, setTrackParams{id,values:{key:value|null},reset?}, '
          + 'setDrum{id,values:{"part.param":value|null}}, setMaster{values}, setAutomation (see automation), removeAutomation{id,param}, and those under songStructure. '
          + 'addSample{sample:{name,file,frames,channels}} (use the samples tool to import instead), updateSample{id,name}, removeSample{id}, '
          + `setSampler{id,values:{mode:"chop"|"classic",sample,slices:[{name? (what the pad is, e.g. "Kick": shown in the step grid),start,end,pitch?,gainDb?,reverse?,sample? (a pad's own sample id; start/end are then in it),attack?,decay?,sustain?,release? (the pad's own envelope, seconds),filter?:"lowpass"|"highpass",cutoff? (Hz),resonance? (0..1),choke? (1-8: pads in a group cut each other, e.g. closed and open hat)}],oneShot,choke,start,end,root,tune,loop,loopStart,loopEnd,reverse,gainDb,attack,decay,sustain,release,zones?:[{sample,start,end,root,keyLo,keyHi,velLo,velHi,tune?,gainDb?,loopStart?,loopEnd?}] (classic: more samples on their own keys and velocities, multisampling and velocity layers; a note plays the first zone that takes it, else the main sample), seconds?:true}}: positions are frames at 44.1 kHz, or seconds with seconds:true; chop pad n (1-${padCount}) is note ${padNote}+n-1 (${pitchName(padNote)}-${pitchName(padNote + padCount - 1)}). An empty pad is {start:0,end:0}. `
          + 'Audio regions: addRegion{trackId,region:{start,length,audio:{sample,offset (seconds into the sample),gainDb,fadeIn?,fadeOut? (beats; equal-power)}}} on an audio track; updateRegion props.audio trims and fades. Overlapping clips on one track crossfade across the overlap by themselves. '
          + 'Time-stretching: audio.bpm (the tempo the recording was played at) makes the clip follow the song tempo; length is then in beats of the song, and the recording is stretched to fit. audio.stretch "beats" (default: hits stay sharp) or "tones" (held notes and voices stay smooth). audio.warp [{time (seconds into the recording), beat (beat of the clip\'s own grid, 0 = recording start at its bpm)}] pins points of the recording to beats, rising in both. audio.pitch: semitones (-24..24, fractions are cents) without changing timing; works with or without bpm. '
          + 'Takes: a clip may hold several recordings of the same part (addTakes{trackId,sample,passes:[{beat,from,length}],name?} lays one over whatever clips the track has there; from and length are seconds of the sample). The song tool lists a clip\'s takes and which is heard where. compTake{id,take,from?,to?} chooses a take over song beats from..to, or throughout (take 0: silence); updateTake{id,take,name}, removeTake{id,take}. setSong{punch:true} keeps recording to the loop range while the loop is off; updateTrack props.input {device?,channels?:[1] or [1,2],monitor?} sets what an audio track records. Recording itself is started by the person, not from here. The samples tool reports a recording\'s tempo and key. '
          + '"$n" in a later command stands for the id command n created.',
      };
    },

    async listen(this: ClaudeBridge, a: Args) {
      await this.state.sampling?.ensureLoaded(this.song);
      return listen(this.state.engine.module, this.song, a, a.track === undefined ? undefined : this.track(a.track).id);
    },

    async analyze(this: ClaudeBridge, a: Args) {
      const song = this.song;
      const start = a.start_bar !== undefined ? this.beatOfBar(a.start_bar) : 0;
      const end = a.end_bar !== undefined ? this.beatOfBar(Number(a.end_bar) + 1) : songEnd(song);
      const notes = heardNotes(song).filter(n => n.end > start && n.start < end);
      const key = detectKey(notes);
      const out: Record<string, unknown> = {
        range: `bars ${this.bars(start, end)}`,
        key: key ? { name: key.name, confidence: key.confidence } : null,
        outOfKey: key ? outOfKey(song, key, notes) : [],
        clashes: findClashes(song, notes, Number(a.clashes ?? 20)),
      };
      if (a.audio !== false) {
        await this.state.sampling?.ensureLoaded(song);
        out.audio = await measureSong(this.state.engine.module, song, { start, end }, 400);
      }
      return out;
    },

    // Samples: import, look, chop.
    async samples(this: ClaudeBridge, a: Args) {
      const st = this.state;
      const action = String(a.action ?? 'list');
      if (action === 'list') {
        return {
          samples: this.song.samples.filter(s => !isBuiltIn(s)).map(s => ({
            id: s.id, name: s.name, seconds: this.secs(s.frames), channels: s.channels, source: s.source ?? null,
            loaded: samples.has(s.file),
            usedBy: this.song.tracks.filter(t => (t.sampler && samplerSamples(t.sampler).includes(s.id)) || t.regions.some(r => r.audio && clipSamples(r.audio).includes(s.id))).map(t => t.name),
          })),
        };
      }
      if (action === 'browse') {
        const list = await files.listAudio(String(a.folder ?? ''));
        return { count: list.length, files: list.slice(0, Number(a.limit ?? 300)).map(f => ({ path: f.path, kb: Math.round(f.bytes / 1024) })) };
      }
      if (action === 'import') {
        const paths = (Array.isArray(a.paths) ? a.paths : [a.path]).filter(Boolean).map(String);
        if (!paths.length) throw new Error('Give path (or paths): the full path of an audio file');
        const read = await Promise.all(paths.map(p => files.readAudio(p)));
        const to = String(a.to ?? 'audio');
        if (to === 'sampler') {
          const track = a.track !== undefined ? this.track(a.track).id : null;
          const id = await st.sampling.toSampler(read[0], track, a.mode === 'classic' ? 'classic' : 'chop');
          const t = findTrack(this.song, id)!;
          st.selectTrack(id);
          st.history.setView({ panel: 'sound' });
          return { track: { id, name: t.name }, sampler: this.samplerSummary(t), undo: st.history.undoLabel };
        }
        if (to === 'pool') {
          const out = [];
          for (const f of read) {
            const audio = await st.sampling.decode(f.bytes);
            const name = String(a.name ?? f.name.replace(/\.[^.]+$/, ''));
            const add = await st.sampling.store(audio, name, f.name);
            const id = st.do(add, `Claude: add sample ${f.name}`);
            out.push({ id, name, seconds: this.secs(audio.frames) });   // the name it is stored (and found) by
          }
          return { samples: out };
        }
        const beat = this.startOf(a);
        const track = a.track !== undefined ? this.track(a.track).id : undefined;
        const regions = await st.sampling.toTimeline(read, beat, track);
        return { regions: regions.map(id => { const f = findRegion(this.song, id)!; return { id, track: f.track.name, trackId: f.track.id, start: f.region.start, length: f.region.length, at: this.where(f.region.start) }; }), undo: st.history.undoLabel };
      }
      if (action === 'analyze') {
        const s = this.sample(a.sample);
        const audio = this.audioOf(s);
        const [from, to] = this.span(a, audio);
        const hits = onsets(audio, from, to);
        const top = strongest(hits, padCount);
        return {
          sample: { id: s.id, name: s.name }, from_s: this.secs(from), to_s: this.secs(to), channels: audio.channels.length,
          ...levels(audio, from, to), pitch: mainPitch(audio, from, to), key: keyOf(audio, from, to), tempoBpm: tempoOf(hits, (to - from) / sampleRate),
          ...balance(audio, from, to),
          hits: hits.slice(0, Number(a.max_hits ?? 64)).map(h => ({ s: Math.round(h.seconds * 1000) / 1000, strength: Math.round(h.strength * 100) / 100 })),
          hitCount: hits.length,
          strongest16_s: top.map(h => Math.round(h.seconds * 1000) / 1000),
          note: 'Seconds are from the sample start. strength is relative to the strongest hit here (1).',
        };
      }
      if (action === 'kits') {
        return { kits: [{ id: '808', name: '808 kit', about: 'the synth kit of a drum track' }, ...(await drumKits()).map(k => ({ id: k.id, name: k.name, about: k.hint }))],
          pads: kitPads.map((n, i) => `${pitchName(padNote + i)} ${n}`) };
      }
      if (action === 'kit') {
        const want = String(a.kit ?? '').toLowerCase();
        const kit = (await drumKits()).find(k => k.id === want || k.name.toLowerCase() === want);
        const is808 = want === '808' || want === '808 kit';
        if (!kit && !is808) throw new Error(`No kit ${JSON.stringify(a.kit)}. List them with action "kits"`);
        let id: number;
        if (a.track !== undefined) id = this.track(a.track).id;
        else id = this.step(`new drum track`, run => run({ type: 'addTrack', kind: 'drums', sound: drumSound, name: a.name ?? 'Drums' }))[0]!;
        const kind = findTrack(this.song, id)!.kind;
        if (kind !== 'drums' && kind !== 'sampler') throw new Error('A kit goes on a drum or sampler track');
        if (kit) await useKit(st, id, kit, `Claude: kit ${kit.name}`); else use808(st, id, 'Claude: 808 kit');
        const t = findTrack(this.song, id)!;
        st.selectTrack(id);
        return { track: { id, name: t.name, kind: t.kind }, ...(t.sampler ? { sampler: this.samplerSummary(t) } : {}),
          note: 'Notes already on the track moved to the same drums of the new kit. Read them again before editing them.', undo: st.history.undoLabel };
      }
      if (action === 'chop') {
        const t = this.track(a.track);
        if (t.kind !== 'sampler' || !t.sampler || t.sampler.sample === null) throw new Error('chop needs a sampler track with a sample');
        const audio = this.audioOf(this.sample(t.sampler.sample));
        const [from, to] = this.span(a, audio);
        let slices;
        if (Array.isArray(a.at_s)) slices = slicesAt(a.at_s.map((x: number) => Math.round(Number(x) * sampleRate)), to);
        else if (a.how === 'even') slices = evenSlices(from, to, Math.min(padCount, Number(a.count ?? padCount)));
        else slices = slicesAt(strongest(onsets(audio, from, to), Math.min(padCount, Number(a.count ?? padCount))).map(h => h.frame), to);
        this.step(String(a.label ?? 'chop'), run => run({ type: 'setSampler', id: t.id, values: { mode: 'chop', slices } }));
        return { sampler: this.samplerSummary(findTrack(this.song, t.id)!), undo: st.history.undoLabel };
      }
      if (action === 'picture') {
        const s = this.sample(a.sample);
        const audio = this.audioOf(s);
        const [from, to] = this.span(a, audio);
        const width = Math.max(200, Math.min(1600, Number(a.width ?? 1000))), height = Math.max(100, Math.min(800, Number(a.height ?? 360)));
        const kind = a.kind === 'waveform' ? 'waveform' : 'spectrogram';
        const overlay = a.track !== undefined ? this.track(a.track).sampler : undefined;
        const data = await picture(audio, from, to, width, height, kind, overlay?.mode === 'chop' ? overlay.slices : []);
        return {
          image: { data, mimeType: 'image/png' },
          about: `${kind} of “${s.name}” from ${this.secs(from)} s to ${this.secs(to)} s, ${width}×${height}. `
            + (kind === 'spectrogram' ? 'Time left to right; frequency up, on a log scale from 30 Hz to 20 kHz with lines at C2, C4, C6, C8 and 10 kHz; brighter is louder (80 dB range). ' : 'Time left to right; amplitude up and down. ')
            + 'Tick marks along the bottom are labelled in seconds.' + (overlay?.mode === 'chop' ? ' Coloured lines numbered 1-16 are the pads\' slice starts.' : ''),
        };
      }
      throw new Error('action is one of list, import, analyze, picture, chop, browse');
    },

    transport(this: ClaudeBridge, a: Args) {
      const s = this.state;
      if (a.loop === false) s.do({ type: 'setLoop', on: false }, 'Loop off');
      else if (a.loop) s.do({ type: 'setLoop', on: true, start: this.beatOfBar(a.loop.start_bar), end: this.beatOfBar(Number(a.loop.end_bar) + 1) }, 'Loop range');
      if (a.bar !== undefined || a.beat !== undefined) s.setPlayhead(a.bar !== undefined ? this.beatOfBar(a.bar) + Number(a.beat ?? 0) : Number(a.beat));
      if (a.action === 'play' && !s.engine.playing) s.play();
      if (a.action === 'stop' && s.engine.playing) s.stop();
      return { playing: s.engine.playing, at: this.where(s.playhead), tempo: +tempoAt(s.song, s.playhead).toFixed(2), timeSignature: signatureAt(s.song, s.playhead).join('/'), loop: s.song.loop };
    },

    undo(this: ClaudeBridge, a: Args) {
      const h = this.state.history;
      const label = a.redo ? h.redoLabel : h.undoLabel;
      if (a.redo) h.redo(); else h.undo();
      return { [a.redo ? 'redid' : 'undid']: label || null, undoNext: h.undoLabel || null };
    },

    async songs(this: ClaudeBridge, a: Args) {
      const session = this.c.session;
      if (a.action === 'new') {
        const song = newSong(String(a.title ?? 'Claude song'));
        if (a.tempo) song.tempo = Math.min(maxTempo, Math.max(minTempo, Number(a.tempo)));
        if (a.timeSignature) song.timeSignature = String(a.timeSignature).split('/').map(Number) as [number, number];
        song.metronome = false;
        await session.createFrom(song);
        return this.summary(this.song);
      }
      if (a.action === 'open') {
        const list = await files.list();
        const hit = list.find(s => s.id === a.id || s.title.toLowerCase() === String(a.title ?? '').toLowerCase());
        if (!hit) throw new Error(`No song ${a.title ?? a.id}`);
        await session.open(hit.id);
        return this.summary(this.song);
      }
      const list = await files.list();
      return { open: this.song.title, songs: list.map(s => ({ id: s.id, title: s.title, modified: new Date(s.modified).toISOString() })) };
    },

    async export_game(this: ClaudeBridge, a: Args) {
      const song = this.song;
      const range = a.start_bar !== undefined
        ? { start: this.beatOfBar(a.start_bar), end: this.beatOfBar(Number(a.end_bar) + 1) }
        : song.loop.on && song.loop.end > song.loop.start ? { start: song.loop.start, end: song.loop.end } : { start: 0, end: songEnd(song) };
      const out = await exportToGame(this.state, String(a.track ?? 'boss'), range);
      return { ...out, range: `bars ${this.bars(range.start, range.end)}`, note: out.replaced ? 'Written.' : out.written.length ? '' : 'The person declined to replace the track.' };
    },
  };
}

// A PNG of a stretch of a sample: spectrogram or waveform, with a seconds
// ruler and, given chop slices, numbered slice lines. Base64, no data: prefix.
async function picture(audio: SampleAudio, from: number, to: number, width: number, height: number, kind: 'spectrogram' | 'waveform', slices: { start: number; end: number }[]): Promise<string> {
  const ruler = 18;
  const canvas = new OffscreenCanvas(width, height + ruler);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#121317';
  ctx.fillRect(0, 0, width, height + ruler);
  if (kind === 'spectrogram') {
    const px = spectrogramPixels(audio, from, to, width, height);
    ctx.putImageData(new ImageData(px as unknown as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    const lo = Math.log(30), hi = Math.log(20000);
    ctx.font = '11px sans-serif';
    for (const [hz, label] of [[65.4, 'C2 65Hz'], [261.6, 'C4 262Hz'], [1046.5, 'C6 1kHz'], [4186, 'C8 4.2kHz'], [10000, '10kHz']] as [number, string][]) {
      const y = (1 - (Math.log(hz) - lo) / (hi - lo)) * height;
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.fillRect(0, y, width, 1);
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillText(label, 4, y - 3);
    }
  } else {
    const mid = height / 2, per = (to - from) / width;
    ctx.fillStyle = '#2a2d35';
    ctx.fillRect(0, mid, width, 1);
    ctx.fillStyle = '#d6dce6';
    for (let x = 0; x < width; x++) {
      let lo = 0, hi = 0;
      for (let f = Math.floor(from + x * per); f < Math.floor(from + (x + 1) * per) && f < audio.frames; f++) for (const c of audio.channels) { if (c[f] < lo) lo = c[f]; if (c[f] > hi) hi = c[f]; }
      ctx.fillRect(x, mid - hi * mid * 0.95, 1, Math.max(1, (hi - lo) * mid * 0.95));
    }
  }
  ctx.font = '600 12px sans-serif';
  slices.forEach((s, i) => {
    if (s.start < from || s.start > to) return;
    const x = (s.start - from) / (to - from) * width;
    ctx.fillStyle = 'rgba(80,220,255,0.9)';
    ctx.fillRect(x, 0, 2, height);
    ctx.fillText(String(i + 1), x + 3, 13);
  });
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '11px sans-serif';
  const secs = (to - from) / sampleRate;
  const step = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find(x => secs / x <= 12) ?? 120;
  for (let t = Math.ceil(from / sampleRate / step) * step; t * sampleRate < to; t += step) {
    const x = (t * sampleRate - from) / (to - from) * width;
    ctx.fillRect(x, height, 1, 5);
    ctx.fillText(`${+t.toFixed(2)}s`, x + 2, height + 14);
  }
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
