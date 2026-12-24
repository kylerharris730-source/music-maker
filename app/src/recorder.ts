// Recording: notes and controls you play go into a region on the selected
// track, timed by the beat you were hearing when you played them.
// With the loop on, each pass layers into the same region; a new take over a
// region the track already has records into that region, not one on top of it.
import type { AppState } from './ui/state.ts';
import type { Notes } from './notes.ts';
import { Capture } from './capture.ts';
import { barAt, barCeil } from './song/tempo.ts';
import { findRegion, findTrack, type ControlKind } from './song/model.ts';

interface Pending { beat: number; velocity: number }

export class Recorder {
  private state: AppState;
  trackId: number | null = null;
  regionId: number | null = null;
  startBeat = 0;
  pending = new Map<number, Pending>();    // notes held now, by pitch
  private lastControl = new Map<ControlKind, number>();

  readonly capture = new Capture();

  constructor(state: AppState, notes: Notes) {
    this.state = state;
    notes.onPlayed = p => {
      if (!this.state.recording) {
        if (p.down) this.capture.noteDown(p.trackId, p.note, p.velocity, p.time, this.state.engine.beatAt(p.time));
        else this.capture.noteUp(p.trackId, p.note, p.time);
      }
      if (!this.state.recording || p.trackId !== this.trackId) return;
      if (p.down) this.noteDown(p.note, p.velocity, p.time);
      else this.noteUp(p.note, p.time);
    };
    notes.onControl = (kind, value, time, trackId) => {
      if (!this.state.recording) this.capture.control(trackId, kind, value, time);
      if (this.state.recording && trackId === this.trackId) this.control(kind, value, time);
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

  start(trackId: number) {
    const state = this.state;
    if (state.engine.playing) state.stop();
    const song = state.song;
    let from = state.playhead;
    if (song.loop.on && (from < song.loop.start || from >= song.loop.end)) from = song.loop.start;
    this.trackId = trackId;
    this.regionId = null;
    this.startBeat = from;
    this.pending.clear();
    this.lastControl.clear();
    state.history.begin('Record');
    state.recording = true;
    state.engine.play(from, song.countIn ? barAt(this.state.song, from).length : 0);
    state.notify('transport');
  }

  stop() {
    const state = this.state;
    if (!state.recording) return;
    const now = state.engine.beatAt(performance.now());
    for (const [pitch] of this.pending) this.noteUp(pitch, performance.now(), now);
    state.engine.stop();
    state.recording = false;
    // Round a plain recording up to whole bars.
    const r = this.regionId === null ? null : findRegion(state.song, this.regionId)?.region;
    if (r && !state.song.loop.on) {
      const last = Math.max(...r.notes.map(n => n.start + n.length), ...r.controls.map(c => c.beat), 0);
      // Never shorter than it was: the take may have gone into an existing region.
      const length = Math.max(r.length, barAt(this.state.song, r.start).length, barCeil(state.song, r.start + last) - r.start);
      if (length !== r.length) state.history.do({ type: 'updateRegion', id: r.id, props: { length, loopLength: length } });
    }
    state.history.commit('Record');
    if (this.regionId !== null && findRegion(state.song, this.regionId)) {
      state.selectedRegions = new Set([this.regionId]);
      state.history.setView({ editingRegion: this.regionId, playhead: state.playhead });
    } else {
      state.history.setView({ playhead: state.playhead });
    }
    this.pending.clear();
    state.notify('transport');
  }

  private beatOf(time: number): number | null {
    const beat = this.state.engine.beatAt(time);
    if (beat === null) return null;
    // A note played during the count-in counts only if it is a pickup to the downbeat.
    if (beat < this.startBeat - 0.25) return null;
    return beat;
  }

  private noteDown(pitch: number, velocity: number, time: number) {
    const beat = this.beatOf(time);
    if (beat === null) return;
    this.pending.set(pitch, { beat: Math.max(beat, this.startBeat), velocity });
    this.state.notify('song');
  }

  private noteUp(pitch: number, time: number, at?: number | null) {
    const p = this.pending.get(pitch);
    if (!p) return;
    this.pending.delete(pitch);
    const song = this.state.song;
    let end = at ?? this.state.engine.beatAt(time) ?? p.beat + 0.25;
    if (song.loop.on && end < p.beat) end = song.loop.end;     // held across the loop's end
    const regionId = this.region(p.beat, end);
    if (regionId === null) return;
    const r = findRegion(this.state.song, regionId)!.region;
    this.state.history.do({
      type: 'addNotes', regionId,
      notes: [{ pitch, start: p.beat - r.start, length: Math.max(1 / 64, end - p.beat), velocity: p.velocity }],
    });
    this.state.notify('song');
  }

  private control(kind: ControlKind, value: number, time: number) {
    const beat = this.beatOf(time);
    if (beat === null) return;
    // Wheels send a stream; keep at most one point per 1/64 beat.
    const last = this.lastControl.get(kind);
    if (kind !== 'sustain' && last !== undefined && Math.abs(beat - last) < 1 / 64) return;
    this.lastControl.set(kind, beat);
    const at = Math.max(beat, this.startBeat);
    const regionId = this.region(at, at);
    if (regionId === null) return;
    const r = findRegion(this.state.song, regionId)!.region;
    const rel = at - r.start;
    this.state.history.do({ type: 'setControls', regionId, kind, from: rel, to: rel, points: [{ beat: rel, value }] });
  }

  // The region this take records into, made or stretched to cover [start, end].
  private region(start: number, end: number): number | null {
    const state = this.state;
    const song = state.song;
    if (this.regionId !== null) {
      const r = findRegion(song, this.regionId)?.region;
      if (r) {
        if (!song.loop.on && end > r.start + r.length) {
          const length = barCeil(song, end) - r.start;
          state.history.do({ type: 'updateRegion', id: r.id, props: { length, loopLength: length } });
        }
        return r.id;
      }
    }
    if (this.trackId === null) return null;
    // A region already there (one that does not repeat) takes the new notes.
    const at = Math.min(start, this.startBeat);
    const existing = findTrack(song, this.trackId)?.regions.find(r =>
      r.loopLength >= r.length - 1e-9 && at >= r.start - 1e-9 && at < r.start + r.length);
    if (existing) {
      this.regionId = existing.id;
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
    this.regionId = state.history.do({ type: 'addRegion', trackId: this.trackId, region }) ?? null;
    return this.regionId;
  }
}
