// Recording. One Record button takes down every armed track at once, or the
// selected track when none is armed. Notes and controls go into a region on
// the track they were played on, timed by the beat you were hearing when you
// played them; audio is recorded from each audio track's input and placed
// where it was played.
//
// With the loop on, notes from each pass layer into the same region, and each
// pass of audio is another take. A recording over a region the track already
// has goes into that region. With Punch on (and the loop off), only what falls
// in the loop range is kept, and the song plays on after it.
import type { AppState } from './ui/state.ts';
import type { Notes } from './notes.ts';
import type { ChunkListener, Mic } from './audio/mic.ts';
import type { SampleInfo } from './song/model.ts';
import { Capture } from './capture.ts';
import { beatAtFrame, passesOf, wholePasses, type Anchor } from './audio/anchors.ts';
import { roundTrip } from './audio/settings.ts';
import { barAt, barCeil } from './song/tempo.ts';
import { findRegion, findTrack, type ControlKind } from './song/model.ts';

interface Pending { beat: number; velocity: number }
// What one track records of notes.
interface Part { trackId: number; regionId: number | null; pending: Map<number, Pending>; lastControl: Map<ControlKind, number> }
// What one track records of audio. bars: its level as it comes in, to draw: [beat, low, high] × n for the pass going on.
export interface AudioPart { trackId: number; bars: number[] }

// Where a recording's audio goes while it is made (ui/sampling.ts).
export interface TakeWriter { write: ChunkListener; finish(): Promise<(Omit<SampleInfo, 'id'> & { startFrame: number }) | null>; drop(): void; place(trackId: number, beat: number): void }

export class Recorder {
  private state: AppState;
  parts: Part[] = [];
  audio: (AudioPart & { mic: Mic; device: string; writer: TakeWriter; channels: number[] })[] = [];
  startBeat = 0;
  private endBeat = Infinity;
  private begun = false;                   // the count-in is over
  private keepPlaying = false;             // the song was playing before, or goes on after a punch
  private busy: Promise<void> | null = null;    // starting, or putting the last recording in the song

  readonly capture = new Capture();

  constructor(state: AppState, notes: Notes) {
    this.state = state;
    notes.onPlayed = p => {
      if (!this.state.recording) {
        if (p.also) return;           // the same key on another armed track
        if (p.down) this.capture.noteDown(p.trackId, p.note, p.velocity, p.time, this.state.engine.beatAt(p.time));
        else this.capture.noteUp(p.trackId, p.note, p.time);
      }
      const part = this.state.recording ? this.parts.find(x => x.trackId === p.trackId) : undefined;
      if (!part) return;
      if (p.down) this.noteDown(part, p.note, p.velocity, p.time);
      else this.noteUp(part, p.note, p.time);
    };
    notes.onControl = (kind, value, time, trackId, also) => {
      if (!this.state.recording) { if (!also) this.capture.control(trackId, kind, value, time); return; }
      const part = this.parts.find(x => x.trackId === trackId);
      if (part) this.control(part, kind, value, time);
    };
  }

  // Puts what was just played, without Record, in the song.
  recall() {
    const s = this.state, c = this.capture;
    if (s.recording) return;
    const track = findTrack(s.song, c.trackId);
    const got = track && c.region(s.song, s.playhead);
    if (!track || !got) { s.toast('Nothing to get back yet: play some notes first, then press Capture'); return; }
    const id = s.do({ type: 'addRegion', trackId: track.id, region: { start: got.start, length: got.length, notes: got.notes, controls: got.controls } }, 'Capture');
    if (id === undefined) return;
    c.clear();
    s.selectedRegions = new Set([id]);
    s.openEditor(id);
    s.toast(`Captured ${got.notes.length} note${got.notes.length === 1 ? '' : 's'}`);
  }

  get active() { return this.state.recording; }
  // The recorded audio is still being put in the song.
  get finishing() { return this.busy !== null; }
  isInto(regionId: number) { return this.parts.some(p => p.regionId === regionId); }

  // Starts on these tracks. While the song plays, recording joins in where it
  // is; otherwise it starts from the playhead, after the count-in.
  async start(trackIds: number[]) {
    const state = this.state;
    if (this.busy || state.recording) return;
    const tracks = trackIds.map(id => findTrack(state.song, id)).filter(t => t !== null && t.kind !== 'bus') as NonNullable<ReturnType<typeof findTrack>>[];
    if (!tracks.length) return;
    const sound = tracks.filter(t => t.kind === 'audio');
    if (sound.length) {
      let done = () => {};
      this.busy = new Promise<void>(r => { done = r; });
      try { await this.openInputs(sound); }
      catch (err) { this.dropInputs(); state.toast(`Could not record: ${(err as Error).message}`); return; }
      finally { this.busy = null; done(); }
    }
    const song = state.song, loop = song.loop;
    const along = state.engine.playing;
    const punch = !!song.punch && !loop.on;
    let from = along ? state.engine.beatAt(performance.now()) ?? state.playhead : state.playhead;
    if (!along && loop.on && (from < loop.start || from >= loop.end)) from = loop.start;
    if (punch && from >= loop.end - 1e-6) {
      if (along) { this.dropInputs(); state.toast('The song is already past the punch range'); return; }
      from = Math.max(0, loop.start - barAt(song, Math.max(0, loop.start - 1e-6)).length);
    }
    this.startBeat = punch ? Math.max(from, loop.start) : from;
    this.endBeat = punch ? loop.end : Infinity;
    this.begun = along;
    this.keepPlaying = along;
    this.parts = tracks.filter(t => t.kind !== 'audio').map(t => ({ trackId: t.id, regionId: null, pending: new Map(), lastControl: new Map() }));
    state.history.begin('Record');
    state.recording = true;
    if (this.audio.length) {
      // What is there already goes quiet under a new take.
      const over = loop.on ? { from: loop.start, to: loop.end } : { from: this.startBeat, to: this.endBeat };
      state.engine.setHush(song, this.audio.map(a => ({ trackId: a.trackId, ...over })));
      state.engine.keepAnchors();
      for (const mic of new Set(this.audio.map(a => a.mic))) mic.start((frame, channels) => this.heard(mic, frame, channels));
    }
    // The bars before the punch are count-in enough.
    const countIn = !along && song.countIn && from >= this.startBeat - 1e-6 ? barAt(song, from).length : 0;
    for (const a of this.audio) a.writer.place(a.trackId, from - countIn);
    if (!along) state.engine.play(from, countIn);
    state.notify('transport');
  }

  // Call as the song plays: a punch ends by itself.
  tick(beat: number) {
    if (!this.state.recording) return;
    if (beat >= this.startBeat) this.begun = true;
    if (beat >= this.endBeat) { this.keepPlaying = true; void this.stop(); }
  }

  // Ends the recording. The song stops, unless it was already playing when
  // recording began (or stopSong says otherwise).
  async stop(stopSong = !this.keepPlaying): Promise<void> {
    const state = this.state;
    if (!state.recording) return this.busy ?? undefined;
    const time = performance.now(), now = state.engine.beatAt(time);
    const end = now === null ? now : Math.min(now, this.endBeat);
    for (const p of this.parts) for (const [pitch] of p.pending) this.noteUp(p, pitch, time, end);
    if (stopSong) state.engine.stop();
    state.recording = false;
    for (const p of this.parts) {
      // Round a plain recording up to whole bars.
      const r = p.regionId === null ? null : findRegion(state.song, p.regionId)?.region;
      if (!r || state.song.loop.on) continue;
      const last = Math.max(...r.notes.map(n => n.start + n.length), ...r.controls.map(c => c.beat), 0);
      // Never shorter than it was: the take may have gone into an existing region.
      const length = Math.max(r.length, barAt(state.song, r.start).length, barCeil(state.song, r.start + last) - r.start);
      if (length !== r.length) state.history.do({ type: 'updateRegion', id: r.id, props: { length, loopLength: length } });
    }
    const made = this.parts.flatMap(p => p.regionId !== null && findRegion(state.song, p.regionId) ? [p.regionId] : []);
    if (this.audio.length) {
      this.busy = this.finishAudio(made, end, stopSong).finally(() => { this.busy = null; state.notify('transport'); });
      state.notify('transport');
      return this.busy;
    }
    state.history.commit('Record');
    this.finished(made, stopSong);
  }

  // Before the song closes: nothing is left recording, or still on its way into it.
  async settle() { while (this.active || this.busy) await this.stop(true); }

  private finished(regions: number[], stopped: boolean) {
    const state = this.state;
    for (const p of this.parts) p.pending.clear();
    this.parts = [];
    const view = stopped ? { playhead: state.playhead } : {};
    if (regions.length) state.selectedRegions = new Set(regions);
    state.history.setView(regions.length ? { ...view, editingRegion: regions[0] } : view);
    state.notify('transport');
  }

  // ---- audio ---------------------------------------------------------------------

  private async openInputs(tracks: NonNullable<ReturnType<typeof findTrack>>[]) {
    const { inputs, sampling } = this.state;
    for (const t of tracks) {
      const device = inputs.nameFor(t), mic = await inputs.hold(device);
      if (mic.recording) { inputs.release(device); throw new Error('that input is already recording into a sampler'); }
      const channels = inputs.channels(t, mic);
      const writer = await sampling.writer(`${t.name} take`, channels.length);
      this.audio.push({ trackId: t.id, bars: [], mic, device, writer, channels });
    }
  }
  private dropInputs() {
    for (const a of this.audio) { a.writer.drop(); this.state.inputs.release(a.device); }
    this.audio = [];
  }

  // A piece of one input: each track on it takes its own channels.
  private heard(mic: Mic, frame: number, channels: Float32Array[]) {
    const engine = this.state.engine, anchors = engine.takeAnchors();
    const rate = engine.context.sampleRate, late = roundTrip(engine.context) * rate;
    for (const a of this.audio) {
      if (a.mic !== mic) continue;
      const own = a.channels.map(c => channels[c] ?? channels[0]);
      a.writer.write(frame, own);
      const step = 1024;
      for (let at = 0; at < own[0].length; at += step) {
        const beat = beatAtFrame(anchors, frame + at - late, rate);
        if (beat === null || beat < this.startBeat - 1e-6 && !(this.begun && this.state.song.loop.on) || beat > this.endBeat) continue;
        let lo = 0, hi = 0;
        for (const x of own) for (let i = at; i < Math.min(x.length, at + step); i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; }
        if (a.bars.length && beat < a.bars[a.bars.length - 3]) a.bars = [];      // round the loop again
        a.bars.push(beat, lo, hi);
      }
    }
    if (this.audio.length && !engine.playing) this.state.notify('transport');
  }

  private async finishAudio(regions: number[], end: number | null, stopped: boolean) {
    const state = this.state, engine = state.engine, rate = engine.context.sampleRate;
    const gesture = state.history.gesture, late = roundTrip(engine.context);
    try {
      // What was sung up to now is still on its way in.
      await new Promise(r => setTimeout(r, late * 1000 + 60));
      const anchors: Anchor[] = [...engine.takeAnchors()];
      await Promise.all([...new Set(this.audio.map(a => a.mic))].map(m => m.stop()));
      const loop = state.song.loop;
      const from = loop.on ? Math.min(this.startBeat, loop.start) : this.startBeat;
      const to = loop.on ? Infinity : Math.min(this.endBeat, stopped ? Infinity : end ?? Infinity);
      const takes: { trackId: number; sample: Omit<SampleInfo, 'id'>; passes: ReturnType<typeof passesOf> }[] = [];
      for (const a of this.audio) {
        const kept = await a.writer.finish();
        if (!kept) continue;
        const { startFrame, ...sample } = kept;
        const passes = wholePasses(passesOf(anchors, startFrame - late * rate, sample.frames, rate, from, to));
        if (passes.length) takes.push({ trackId: a.trackId, sample, passes });
      }
      // Another edit may have begun meanwhile (a drag): it goes first.
      while (state.history.inGesture && state.history.gesture !== gesture) await new Promise(r => setTimeout(r, 50));
      if (!state.history.inGesture) state.history.begin('Record');
      for (const t of takes) {
        if (!findTrack(state.song, t.trackId)) continue;
        const sample = state.history.do({ type: 'addSample', sample: t.sample })!;
        const id = state.history.do({ type: 'addTakes', trackId: t.trackId, sample, passes: t.passes });
        if (id !== undefined) regions.push(id);
      }
      state.history.commit('Record');
      if (!takes.length && !regions.length) state.toast('Nothing was recorded');
    } catch (err) {
      if (state.history.gesture === gesture) state.history.commit('Record');
      state.toast(`Could not keep the recording: ${(err as Error).message}`);
    } finally {
      const used = this.audio;
      this.audio = [];
      engine.setHush(state.song, []);
      for (const a of used) state.inputs.release(a.device);
      this.finished(regions, stopped);
    }
  }

  // ---- notes ---------------------------------------------------------------------

  private beatOf(time: number): number | null {
    const beat = this.state.engine.beatAt(time);
    if (beat === null) return null;
    // A note played during the count-in counts only if it is a pickup to the downbeat.
    if (beat >= this.startBeat - 0.25) this.begun = true;
    if (!this.begun || beat < this.least - 0.25 || beat >= this.endBeat) return null;
    return beat;
  }
  // Joining in halfway round the loop, the next pass starts before that.
  private get least() { const { loop } = this.state.song; return loop.on ? Math.min(this.startBeat, loop.start) : this.startBeat; }

  private noteDown(p: Part, pitch: number, velocity: number, time: number) {
    const beat = this.beatOf(time);
    if (beat === null) return;
    p.pending.set(pitch, { beat: Math.max(beat, this.least), velocity });
    this.state.notify('song');
  }

  private noteUp(p: Part, pitch: number, time: number, at?: number | null) {
    const n = p.pending.get(pitch);
    if (!n) return;
    p.pending.delete(pitch);
    const song = this.state.song;
    let end = Math.min(at ?? this.state.engine.beatAt(time) ?? n.beat + 0.25, this.endBeat);
    if (song.loop.on && end < n.beat) end = song.loop.end;     // held across the loop's end
    const regionId = this.region(p, n.beat, end);
    if (regionId === null) return;
    const r = findRegion(this.state.song, regionId)!.region;
    this.state.history.do({
      type: 'addNotes', regionId,
      notes: [{ pitch, start: n.beat - r.start, length: Math.max(1 / 64, end - n.beat), velocity: n.velocity }],
    });
    this.state.notify('song');
  }

  private control(p: Part, kind: ControlKind, value: number, time: number) {
    const beat = this.beatOf(time);
    if (beat === null) return;
    // Wheels send a stream; keep at most one point per 1/64 beat.
    const last = p.lastControl.get(kind);
    if (kind !== 'sustain' && last !== undefined && Math.abs(beat - last) < 1 / 64) return;
    p.lastControl.set(kind, beat);
    const at = Math.max(beat, this.least);
    const regionId = this.region(p, at, at);
    if (regionId === null) return;
    const r = findRegion(this.state.song, regionId)!.region;
    const rel = at - r.start;
    this.state.history.do({ type: 'setControls', regionId, kind, from: rel, to: rel, points: [{ beat: rel, value }] });
  }

  // The region this recording goes into, made or stretched to cover [start, end].
  private region(p: Part, start: number, end: number): number | null {
    const state = this.state;
    const song = state.song;
    if (p.regionId !== null) {
      const r = findRegion(song, p.regionId)?.region;
      if (r) {
        if (!song.loop.on && end > r.start + r.length) {
          const length = barCeil(song, end) - r.start;
          state.history.do({ type: 'updateRegion', id: r.id, props: { length, loopLength: length } });
        }
        return r.id;
      }
    }
    // A region already there (one that does not repeat) takes the new notes.
    const at = Math.min(start, this.startBeat);
    const existing = findTrack(song, p.trackId)?.regions.find(r =>
      r.loopLength >= r.length - 1e-9 && at >= r.start - 1e-9 && at < r.start + r.length);
    if (existing) {
      p.regionId = existing.id;
      const need = song.loop.on ? song.loop.end : end;
      if (need > existing.start + existing.length) {
        const length = (song.loop.on ? need : barCeil(song, need)) - existing.start;
        state.history.do({ type: 'updateRegion', id: existing.id, props: { length, loopLength: length } });
      }
      return existing.id;
    }
    const region = song.loop.on
      ? { start: song.loop.start, length: song.loop.end - song.loop.start }
      : (() => {
        const first = barAt(song, Math.min(start, this.startBeat));
        return { start: first.start, length: Math.max(first.length, barCeil(song, end) - first.start) };
      })();
    p.regionId = state.history.do({ type: 'addRegion', trackId: p.trackId, region }) ?? null;
    return p.regionId;
  }
}
