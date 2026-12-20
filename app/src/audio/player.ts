// Plays a compiled song on the engine, one 64-frame block at a time. Runs on
// the audio thread, and in Node for tests. Each event lands on the block
// boundary nearest its time: within 0.73 ms at 44.1 kHz.
import { clipStride, laneValue, type PlayerSong } from './compile.ts';

export interface EngineCalls {
  mm_note_on(slot: number, note: number, velocity: number): void;
  mm_note_off(slot: number, note: number): void;
  mm_sustain(slot: number, down: number): void;
  mm_pitch_bend(slot: number, value: number): void;
  mm_mod_wheel(slot: number, value: number): void;
  mm_param(slot: number, id: number, value: number): void;
  mm_tempo(bpm: number): void;
  mm_clip_play(slot: number, key: number, sample: number, fromFrame: number, gainDb: number): void;
  mm_clip_stop(slot: number, key: number): void;
  // Gain ramps by read position in the sample: in over [inFrom, inTo), out over [outFrom, outTo).
  mm_clip_fade(slot: number, key: number, inFrom: number, inTo: number, outFrom: number, outTo: number): void;
}

const sampleRate = 44100;     // samples are held at the engine's rate

export const blockFrames = 64;

interface Active { slot: number; pitch: number; end: number }
interface ActiveClip { slot: number; key: number; end: number }

export class Player {
  private song: PlayerSong | null = null;
  private api: EngineCalls;
  private sampleRate: number;
  playing = false;
  pos = 0;                  // beat at the start of the next block
  private applied = 0;      // events before this beat have been sent
  private noteAt = 0;       // index into song.notes, in notes
  private controlAt = 0;
  private clipAt = 0;
  private active: Active[] = [];
  private clips: ActiveClip[] = [];
  private countInEnd = -Infinity;
  // Set by block(): a click starts this block (1, or 2 for a bar's first beat),
  // and where the loop wrapped, as [frame offset within the block, new beat].
  click = 0;
  wrap: [number, number] | null = null;
  cursor = 0;               // where the playhead rests while stopped: automation follows it
  private lastValue: number[] = [];   // automation values sent, per lane

  constructor(api: EngineCalls, sampleRate: number) {
    this.api = api;
    this.sampleRate = sampleRate;
  }

  get blockBeats(): number {
    return this.song ? blockFrames * this.song.tempo / 60 / this.sampleRate : 0;
  }

  setSong(song: PlayerSong) {
    const old = this.song;
    this.song = song;
    this.api.mm_tempo(song.tempo);
    this.lastValue = song.automation.map(() => NaN);
    if (this.playing) {
      this.seek(this.applied);
      // Clips moved, trimmed or removed while playing restart from where they now are.
      if (!old || !sameValues(old.clips, song.clips) || old.tempo !== song.tempo) {
        this.stopClips();
        this.chaseClips(this.applied);
      }
    }
  }

  // Moves the resting playhead (stopped), for automation.
  locate(beat: number) { this.cursor = beat; }

  // Sends each automation lane's value at beat, when it has changed.
  private automate(beat: number) {
    const lanes = this.song!.automation;
    for (let i = 0; i < lanes.length; i++) {
      const v = laneValue(lanes[i].points, beat);
      if (Math.abs(v - this.lastValue[i]) > 1e-6 || this.lastValue[i] !== this.lastValue[i]) {
        this.lastValue[i] = v;
        this.api.mm_param(lanes[i].slot, lanes[i].id, v);
      }
    }
  }

  // Starts at beat, after preRoll beats of count-in.
  play(beat: number, preRoll = 0) {
    if (!this.song) return;
    this.stopNotes();
    this.pos = beat - preRoll;
    this.applied = this.pos;
    // Only a real count-in clicks with the metronome off, and only once.
    this.countInEnd = preRoll > 0 ? beat : -Infinity;
    this.seek(this.pos);
    this.chase(this.pos);
    if (preRoll === 0) { this.chaseNotes(this.pos); this.chaseClips(this.pos); }
    this.playing = true;
  }

  stop() {
    if (!this.playing) return;
    this.playing = false;
    this.cursor = this.pos;
    this.stopNotes();
    if (this.song) for (const slot of this.song.slots) {
      this.api.mm_sustain(slot, 0);
      this.api.mm_pitch_bend(slot, 0);
      this.api.mm_mod_wheel(slot, 0);
    }
  }

  // Call before rendering each 64-frame block.
  block() {
    this.click = 0;
    this.wrap = null;
    const song = this.song;
    if (!song) return;
    if (song.automation.length) this.automate(this.playing ? Math.max(this.pos, 0) : this.cursor);
    if (!this.playing) return;
    const bb = this.blockBeats;
    const limit = this.pos + bb / 2;
    const loop = song.loop;
    // Events before `applied` have been sent; this block sends up to `limit`.
    // The loop's end is crossed when it falls in [applied, limit). If playback
    // is already past the end (the loop was just switched on), jump back now.
    if (loop.on && loop.end > loop.start && limit >= loop.end) {
      const crossing = this.applied < loop.end;
      if (crossing) this.applyUntil(loop.end);
      this.stopNotes();
      this.countInEnd = -Infinity;   // the count-in is over once the loop comes round
      const over = crossing ? Math.min(limit - loop.end, loop.end - loop.start) : bb / 2;
      this.seek(loop.start);
      this.chase(loop.start);
      this.chaseNotes(loop.start);
      this.chaseClips(loop.start);
      this.applyUntil(loop.start + over);
      const offset = crossing ? Math.max(0, Math.min(blockFrames - 1, Math.round((loop.end - this.pos) / bb * blockFrames))) : 0;
      this.wrap = [offset, loop.start];
      this.pos = loop.start + over - bb / 2;      // the beat this block starts at, after the wrap
    } else {
      this.applyUntil(limit);
    }
    this.pos += bb;
  }

  // Notes that began before beat and are still sounding there start now, so a
  // loop or a start point in the middle of a held note does not leave it silent.
  private chaseNotes(beat: number) {
    const n = this.song!.notes;
    for (let i = 0; i < n.length && n[i] < beat; i += 5) {
      if (n[i + 1] <= beat + 1e-9) continue;
      const slot = n[i + 2], pitch = n[i + 3];
      if (this.active.some(a => a.slot === slot && a.pitch === pitch)) continue;
      this.api.mm_note_on(slot, pitch, n[i + 4]);
      this.active.push({ slot, pitch, end: n[i + 1] });
    }
  }

  // Audio regions that began before beat start partway through.
  private chaseClips(beat: number) {
    const c = this.song!.clips, tempo = this.song!.tempo;
    for (let i = 0; i < c.length && c[i] < beat; i += clipStride) {
      if (c[i + 1] <= beat + 1e-9) continue;
      const from = c[i + 4] + (beat - c[i]) * 60 / tempo;
      this.api.mm_clip_play(c[i + 2], c[i + 6], c[i + 3], Math.round(from * sampleRate), c[i + 5]);
      this.fades(c, i);
      this.clips.push({ slot: c[i + 2], key: c[i + 6], end: c[i + 1] });
    }
  }

  // A clip's fades, as positions in its sample (so they hold however it was entered).
  private fades(c: Float64Array, i: number) {
    const fadeIn = c[i + 7], fadeOut = c[i + 8];
    if (!(fadeIn > 0) && !(fadeOut > 0)) return;
    const tempo = this.song!.tempo;
    const at = (beat: number) => (c[i + 4] + (beat - c[i]) * 60 / tempo) * sampleRate;
    this.api.mm_clip_fade(c[i + 2], c[i + 6],
      at(c[i]), fadeIn > 0 ? at(c[i] + fadeIn) : at(c[i]),
      fadeOut > 0 ? at(c[i + 9] - fadeOut) : 0, fadeOut > 0 ? at(c[i + 9]) : 0);
  }

  private applyUntil(limit: number) {
    const song = this.song!;
    const from = this.applied;
    // Metronome: clicks whose beat falls in [from, limit).
    if (song.metronome || from < this.countInEnd) {
      const every = song.clickEvery;
      const k = Math.ceil(from / every - 1e-9);
      const beat = k * every;
      if (beat < limit && (song.metronome || beat < this.countInEnd)) {
        const bar = song.beatsPerBar;
        this.click = Math.abs(beat / bar - Math.round(beat / bar)) < 1e-6 ? 2 : 1;
      }
    }
    // Ends first, so a note repeated back to back restarts cleanly.
    if (this.active.length) {
      const still: Active[] = [];
      for (const a of this.active) {
        if (a.end < limit) this.api.mm_note_off(a.slot, a.pitch);
        else still.push(a);
      }
      this.active = still;
    }
    if (this.clips.length) {
      const still: ActiveClip[] = [];
      for (const a of this.clips) {
        if (a.end < limit) this.api.mm_clip_stop(a.slot, a.key);
        else still.push(a);
      }
      this.clips = still;
    }
    const cl = song.clips;
    while (this.clipAt * clipStride < cl.length && cl[this.clipAt * clipStride] < limit) {
      const i = this.clipAt++ * clipStride;
      this.api.mm_clip_play(cl[i + 2], cl[i + 6], cl[i + 3], Math.round(cl[i + 4] * sampleRate), cl[i + 5]);
      this.fades(cl, i);
      this.clips.push({ slot: cl[i + 2], key: cl[i + 6], end: cl[i + 1] });
    }
    const c = song.controls;
    while (this.controlAt * 4 < c.length && c[this.controlAt * 4] < limit) {
      const i = this.controlAt++ * 4;
      this.sendControl(c[i + 1], c[i + 2], c[i + 3]);
    }
    const n = song.notes;
    while (this.noteAt * 5 < n.length && n[this.noteAt * 5] < limit) {
      const i = this.noteAt++ * 5;
      const slot = n[i + 2], pitch = n[i + 3];
      const same = this.active.findIndex(a => a.slot === slot && a.pitch === pitch);
      if (same >= 0) {
        this.api.mm_note_off(slot, pitch);
        this.active.splice(same, 1);
      }
      this.api.mm_note_on(slot, pitch, n[i + 4]);
      const end = n[i + 1];
      if (end < limit) this.api.mm_note_off(slot, pitch);   // shorter than a block
      else this.active.push({ slot, pitch, end });
    }
    this.applied = limit;
  }

  private sendControl(slot: number, kind: number, value: number) {
    if (kind === 0) this.api.mm_sustain(slot, value >= 64 ? 1 : 0);
    else if (kind === 1) this.api.mm_pitch_bend(slot, value);
    else this.api.mm_mod_wheel(slot, value);
  }

  // Index the first events at or after beat.
  private seek(beat: number) {
    const song = this.song!;
    this.noteAt = lowerBound(song.notes, 5, beat);
    this.controlAt = lowerBound(song.controls, 4, beat);
    this.clipAt = lowerBound(song.clips, clipStride, beat);
    this.applied = beat;
  }

  // Pedal, bend and wheel as they would be at beat, had the song played to it.
  private chase(beat: number) {
    const song = this.song!;
    const state = new Map<string, number>();
    for (const slot of song.slots) for (const kind of [0, 1, 2]) state.set(`${slot}:${kind}`, 0);
    const c = song.controls;
    for (let i = 0; i < c.length && c[i] < beat; i += 4) state.set(`${c[i + 1]}:${c[i + 2]}`, c[i + 3]);
    for (const [key, value] of state) {
      const [slot, kind] = key.split(':').map(Number);
      this.sendControl(slot, kind, value);
    }
  }

  private stopNotes() {
    for (const a of this.active) this.api.mm_note_off(a.slot, a.pitch);
    this.active = [];
    this.stopClips();
  }

  private stopClips() {
    for (const a of this.clips) this.api.mm_clip_stop(a.slot, a.key);
    this.clips = [];
  }
}

function sameValues(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function lowerBound(a: Float64Array, stride: number, value: number): number {
  let lo = 0, hi = a.length / stride;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid * stride] < value) lo = mid + 1; else hi = mid;
  }
  return lo;
}
