// Plays a compiled song on the engine, one 64-frame block at a time. Runs on
// the audio thread, and in Node for tests. Each event lands on the block
// boundary nearest its time: within 0.73 ms at 44.1 kHz.
import { clipStride, laneKind, noteStride, plays, type PlayerSong } from './compile.ts';
import { laneValue } from '../song/curve.ts';
import { barInStretches, stretchAdvance, stretchBetween, stretchTempo } from '../song/tempo.ts';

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
  // Called only for automation of the master and of instruments.
  mm_master?(id: number, value: number): void;
  mm_drum_set?(slot: number, part: number, param: number, value: number): void;
  mm_glide?(slot: number, amount: number): void;
  mm_rack_param?(slot: number, index: number, module: number, param: number, value: number): void;
  mm_sampler_envelope?(slot: number, attack: number, decay: number, sustain: number, release: number): void;
  mm_patch_buffer?(): number;
  mm_load_patch?(slot: number): void;
  memory?: WebAssembly.Memory;
}

// What a track with a MIDI output sends to it.
export type OutputEvent = 'on' | 'off' | 'sustain' | 'bend' | 'mod';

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
  private tempo = 0;        // as the engine was last told
  private outputs = new Map<number, boolean>();   // slot -> it sounds here too
  // Notes with a chance of playing are drawn from this. 0 for renders, which
  // must come out the same every time; `live` draws again on each play and loop.
  seed = 0;
  live = false;
  // Events for MIDI outputs, as they happen.
  onOutput: ((slot: number, event: OutputEvent, a: number, b: number) => void) | null = null;
  // Set by block(): a click starts this block (1, or 2 for a bar's first beat),
  // and where the loop wrapped, as [frame offset within the block, new beat].
  click = 0;
  wrap: [number, number] | null = null;
  cursor = 0;               // where the playhead rests while stopped: automation follows it
  private lastValue: number[] = [];   // automation values sent, per lane
  private fresh = false;              // a new song's patches have not been sent

  constructor(api: EngineCalls, sampleRate: number) {
    this.api = api;
    this.sampleRate = sampleRate;
  }

  // The beat some frames after another. In a count-in the tempo of the beat it
  // leads up to holds.
  private advance(beat: number, frames: number): number {
    const t = this.song!.tempos;
    if (t.length === 5) return beat + frames * t[2] / 60 / this.sampleRate;
    const seconds = frames / this.sampleRate;
    if (beat >= this.countInEnd) return stretchAdvance(t, beat, seconds);
    const tempo = stretchTempo(t, this.countInEnd), left = (this.countInEnd - beat) * 60 / tempo;
    return seconds <= left ? beat + seconds * tempo / 60 : stretchAdvance(t, this.countInEnd, seconds - left);
  }
  private framesBetween(from: number, to: number): number { return stretchBetween(this.song!.tempos, from, to) * this.sampleRate; }

  // The tempo now, and whether it is held until a count-in is over.
  get tempoNow(): { tempo: number; held: boolean } {
    const held = this.playing && this.pos < this.countInEnd;
    return { tempo: this.song ? stretchTempo(this.song.tempos, held ? this.countInEnd : this.playing ? this.pos : this.cursor) : 0, held };
  }
  get tempos(): Float64Array | null { return this.song?.tempos ?? null; }

  // The delay effects keep time with the song.
  private sendTempo() {
    const { tempo } = this.tempoNow;
    if (Math.abs(tempo - this.tempo) > 1e-6) { this.tempo = tempo; this.api.mm_tempo(tempo); }
  }

  setSong(song: PlayerSong) {
    const old = this.song;
    this.song = song;
    this.outputs = new Map(song.outputs.map(o => [o.slot, o.local]));
    this.sendTempo();
    this.lastValue = song.automation.map(() => NaN);
    this.fresh = true;
    if (this.playing) {
      this.seek(this.applied);
      // Clips moved, trimmed or removed while playing restart from where they now are.
      if (!old || !sameValues(old.clips, song.clips) || !sameValues(old.tempos, song.tempos)) {
        this.stopClips();
        this.chaseClips(this.pos);
      }
      // Those before the next block have started.
      this.clipAt = lowerBound(song.clips, clipStride, this.pos);
    }
  }

  // Moves the resting playhead (stopped), for automation.
  locate(beat: number) { this.cursor = beat; }

  // Sends each automation lane's value at beat, when it has changed.
  private automate(beat: number) {
    const song = this.song!, lanes = song.automation, api = this.api;
    let whole = false;       // a patch or an envelope, sent as one, has changed
    for (let i = 0; i < lanes.length; i++) {
      const l = lanes[i];
      let v = laneValue(l.points, beat);
      if (l.kind === laneKind.voice || l.kind === laneKind.kit || l.kind === laneKind.glide) v = Math.round(v);
      if (!(Math.abs(v - this.lastValue[i]) <= 1e-6)) {
        this.lastValue[i] = v;
        if (l.kind === laneKind.param) api.mm_param(l.slot, l.id, v);
        else if (l.kind === laneKind.master) api.mm_master?.(l.id, v);
        else if (l.kind === laneKind.kit) api.mm_drum_set?.(l.slot, l.id, l.sub, v);
        else if (l.kind === laneKind.patch) api.mm_rack_param?.(l.slot, -1, l.id, l.sub, v);
        else if (l.kind === laneKind.glide) api.mm_glide?.(l.slot, v);
        else whole = true;
      }
    }
    if (!whole) return;
    // FM notes take the patch as it is when they start.
    for (const p of song.patches) {
      let changed = false;
      for (let i = 0; i < lanes.length; i++) {
        const l = lanes[i];
        if (l.kind !== laneKind.voice || l.slot !== p.slot) continue;
        const byte = (p.bytes[l.id] & ~(l.mask << l.sub) & 127) | (Math.min(l.max, this.lastValue[i]) << l.sub);
        if (byte !== p.bytes[l.id]) { p.bytes[l.id] = byte; changed = true; }
      }
      if ((changed || this.fresh) && api.memory && api.mm_patch_buffer) {
        new Uint8Array(api.memory.buffer, api.mm_patch_buffer(), 128).set(p.bytes);
        api.mm_load_patch!(p.slot);
      }
    }
    for (const e of song.envelopes) {
      const now = [...e.values];
      lanes.forEach((l, i) => { if (l.kind === laneKind.envelope && l.slot === e.slot) now[l.id] = l.id === 2 ? this.lastValue[i] : this.lastValue[i] / 1000; });
      api.mm_sampler_envelope?.(e.slot, now[0], now[1], now[2], now[3]);
    }
    this.fresh = false;
  }

  // Notes and controllers go to the engine, to the track's MIDI output, or both.
  private noteOn(slot: number, pitch: number, velocity: number) {
    const local = this.outputs.get(slot);
    if (local !== undefined) this.onOutput?.(slot, 'on', pitch, velocity);
    if (local !== false) this.api.mm_note_on(slot, pitch, velocity);
  }
  private noteOff(slot: number, pitch: number) {
    const local = this.outputs.get(slot);
    if (local !== undefined) this.onOutput?.(slot, 'off', pitch, 0);
    if (local !== false) this.api.mm_note_off(slot, pitch);
  }

  // Starts at beat, after preRoll beats of count-in.
  play(beat: number, preRoll = 0) {
    if (!this.song) return;
    this.stopNotes();
    if (this.live) this.draw();
    this.pos = beat - preRoll;
    this.applied = this.pos;
    // Only a real count-in clicks with the metronome off, and only once.
    this.countInEnd = preRoll > 0 ? beat : -Infinity;
    this.seek(this.pos);
    this.chase(this.pos);
    // A recording that began before the count-in's bar plays through it, as the bar's own notes do.
    this.chaseClips(this.pos);
    if (preRoll === 0) this.chaseNotes(this.pos);
    this.playing = true;
  }

  // New luck for notes with a chance.
  private draw() { this.seed = Math.floor(Math.random() * 2 ** 31); }

  stop() {
    if (!this.playing) return;
    this.playing = false;
    this.cursor = this.pos;
    this.stopNotes();
    if (this.song) for (const slot of this.song.slots) for (const kind of [0, 1, 2]) this.sendControl(slot, kind, 0);
  }

  // Call before rendering each 64-frame block.
  block() {
    this.click = 0;
    this.wrap = null;
    const song = this.song;
    if (!song) return;
    if (song.tempos.length > 5) this.sendTempo();
    if (song.automation.length) this.automate(this.playing ? Math.max(this.pos, 0) : this.cursor);
    if (!this.playing) return;
    const half = blockFrames / 2;
    const limit = this.advance(this.pos, half);
    const loop = song.loop;
    // Events before `applied` have been sent; this block sends up to `limit`.
    // The loop's end is crossed when it falls in [applied, limit). If playback
    // is already past the end (the loop was just switched on), jump back now.
    if (loop.on && loop.end > loop.start && limit >= loop.end) {
      const crossing = this.applied < loop.end;
      const lead = crossing ? this.framesBetween(this.pos, loop.end) : 0;
      if (crossing) this.applyUntil(loop.end, loop.end, this.pos);
      this.stopNotes();
      this.countInEnd = -Infinity;   // the count-in is over once the loop comes round
      // Frames of this block's events that fall after the wrap.
      const over = half - lead;
      if (this.live) this.draw();
      this.seek(loop.start);
      this.chase(loop.start);
      this.chaseNotes(loop.start);
      this.chaseClips(loop.start, lead);
      this.applyUntil(Math.min(this.advance(loop.start, over), loop.end), Math.min(this.advance(loop.start, over + half), loop.end), loop.start, lead);
      const offset = crossing ? Math.max(0, Math.min(blockFrames - 1, Math.round(half - over))) : 0;
      this.wrap = [offset, loop.start];
      // The beat the next block starts at. A loop shorter than a block stays inside itself.
      this.pos = Math.min(this.advance(loop.start, over + half), loop.end + this.advance(0, half));
      return;
    }
    const next = this.advance(this.pos, blockFrames);
    this.applyUntil(limit, loop.on && limit < loop.end ? Math.min(next, loop.end) : next, this.pos);
    // The tempo was held through the count-in, and starts to change here.
    if (song.tempos.length > 5 && this.pos < this.countInEnd && next >= this.countInEnd) {
      const tempo = stretchTempo(song.tempos, this.countInEnd);
      this.wrap = [Math.min(blockFrames - 1, Math.round((this.countInEnd - this.pos) * 60 / tempo * this.sampleRate)), this.countInEnd];
    }
    this.pos = next;
  }

  // Notes that began before beat and are still sounding there start now, so a
  // loop or a start point in the middle of a held note does not leave it silent.
  private chaseNotes(beat: number) {
    const n = this.song!.notes;
    for (let i = 0; i < n.length && n[i] < beat; i += noteStride) {
      if (n[i + 1] <= beat + 1e-9 || !plays(n, i, this.seed)) continue;
      const slot = n[i + 2], pitch = n[i + 3];
      if (this.active.some(a => a.slot === slot && a.pitch === pitch)) continue;
      this.noteOn(slot, pitch, n[i + 4]);
      this.active.push({ slot, pitch, end: n[i + 1] });
    }
  }

  // Audio regions that began before beat start partway through.
  private chaseClips(beat: number, lead = 0) {
    const c = this.song!.clips;
    for (let i = 0; i < c.length && c[i] < beat; i += clipStride) {
      if (c[i + 1] <= beat + 1e-9) continue;
      const from = c[i + 4] + stretchBetween(this.song!.tempos, c[i], beat);
      this.api.mm_clip_play(c[i + 2], c[i + 6], c[i + 3], Math.round(from * sampleRate - lead), c[i + 5]);
      this.fades(c, i);
      this.clips.push({ slot: c[i + 2], key: c[i + 6], end: c[i + 1] });
    }
  }

  // A clip's fades, as positions in its sample (so they hold however it was entered).
  private fades(c: Float64Array, i: number) {
    const fadeIn = c[i + 7], fadeOut = c[i + 8];
    if (!(fadeIn > 0) && !(fadeOut > 0)) return;
    const at = (beat: number) => (c[i + 4] + stretchBetween(this.song!.tempos, c[i], beat)) * sampleRate;
    this.api.mm_clip_fade(c[i + 2], c[i + 6],
      at(c[i + 10]), at(c[i + 10] + Math.max(0, fadeIn)),
      fadeOut > 0 ? at(c[i + 9] - fadeOut) : 0, fadeOut > 0 ? at(c[i + 9]) : 0);
  }

  // Notes start on the nearest block; clips on their very frame, so those up
  // to clipLimit, the block's end, start now. The block's first frame comes
  // `lead` frames before the beat `origin`.
  private applyUntil(limit: number, clipLimit: number, origin: number, lead = 0) {
    const song = this.song!;
    const from = this.applied;
    // Metronome: clicks whose beat falls in [from, limit).
    if (song.metronome || from < this.countInEnd) {
      // A count-in counts the bars of the beat it leads up to.
      const counting = from < this.countInEnd;
      const bar = barInStretches(song.bars, counting ? this.countInEnd : from);
      const k = Math.ceil((from - bar.start) / bar.count - 1e-9);
      let beat = bar.start + k * bar.count, first = Math.abs(k * bar.count / bar.length - Math.round(k * bar.count / bar.length)) < 1e-6;
      if (!counting && beat > bar.start + bar.length - 1e-9) { beat = bar.start + bar.length; first = true; }
      if (beat < limit && (song.metronome || beat < this.countInEnd)) this.click = first ? 2 : 1;
    }
    // Ends first, so a note repeated back to back restarts cleanly.
    if (this.active.length) {
      const still: Active[] = [];
      for (const a of this.active) {
        if (a.end < limit) this.noteOff(a.slot, a.pitch);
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
    while (this.clipAt * clipStride < cl.length && cl[this.clipAt * clipStride] < clipLimit) {
      const i = this.clipAt++ * clipStride;
      // The block begins a moment before the clip: it starts that much further back, so it lands on its very frame.
      const wait = Math.max(-blockFrames, Math.min(blockFrames, lead + this.framesBetween(origin, cl[i])));
      this.api.mm_clip_play(cl[i + 2], cl[i + 6], cl[i + 3], Math.round(cl[i + 4] * sampleRate - wait), cl[i + 5]);
      this.fades(cl, i);
      this.clips.push({ slot: cl[i + 2], key: cl[i + 6], end: cl[i + 1] });
    }
    const c = song.controls;
    while (this.controlAt * 4 < c.length && c[this.controlAt * 4] < limit) {
      const i = this.controlAt++ * 4;
      this.sendControl(c[i + 1], c[i + 2], c[i + 3]);
    }
    const n = song.notes;
    while (this.noteAt * noteStride < n.length && n[this.noteAt * noteStride] < limit) {
      const i = this.noteAt++ * noteStride;
      if (!plays(n, i, this.seed)) continue;
      const slot = n[i + 2], pitch = n[i + 3];
      const same = this.active.findIndex(a => a.slot === slot && a.pitch === pitch);
      if (same >= 0) {
        this.noteOff(slot, pitch);
        this.active.splice(same, 1);
      }
      this.noteOn(slot, pitch, n[i + 4]);
      const end = n[i + 1];
      if (end < limit) this.noteOff(slot, pitch);   // shorter than a block
      else this.active.push({ slot, pitch, end });
    }
    this.applied = limit;
  }

  private sendControl(slot: number, kind: number, value: number) {
    const local = this.outputs.get(slot);
    if (local !== undefined) this.onOutput?.(slot, kind === 0 ? 'sustain' : kind === 1 ? 'bend' : 'mod', value, 0);
    if (local === false) return;
    if (kind === 0) this.api.mm_sustain(slot, value >= 64 ? 1 : 0);
    else if (kind === 1) this.api.mm_pitch_bend(slot, value);
    else this.api.mm_mod_wheel(slot, value);
  }

  // Index the first events at or after beat.
  private seek(beat: number) {
    const song = this.song!;
    this.noteAt = lowerBound(song.notes, noteStride, beat);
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
    for (const a of this.active) this.noteOff(a.slot, a.pitch);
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
