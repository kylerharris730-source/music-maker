// Capture: what you play is always remembered for a while, so a good idea
// played before Record was pressed can still be put in the song.
import type { Control as ControlPoint, ControlKind, Song } from './song/model.ts';
import { barAt, barCeil, beatAfter, secondsBetween } from './song/tempo.ts';

// Times are performance.now(), in ms. beat: where the song was, when it was playing.
export interface CapturedNote { pitch: number; velocity: number; from: number; to: number | null; beat: number | null }
export interface CapturedControl { kind: ControlKind; value: number; at: number }

export interface CapturedRegion {
  start: number;           // beats
  length: number;
  notes: { pitch: number; start: number; length: number; velocity: number }[];
  controls: ControlPoint[];
}

const kept = 5 * 60 * 1000;    // how far back it goes, ms
const pause = 4000;            // silence that ends one idea and starts another, ms

export class Capture {
  private notes: CapturedNote[] = [];
  private controls: CapturedControl[] = [];
  trackId: number | null = null;

  // Another track is another idea.
  private on(trackId: number) { if (trackId !== this.trackId) { this.clear(); this.trackId = trackId; } }

  noteDown(trackId: number, pitch: number, velocity: number, time: number, beat: number | null) {
    this.on(trackId);
    this.notes.push({ pitch, velocity, from: time, to: null, beat });
    if (this.notes[0].from < time - kept) this.notes = this.notes.filter(n => n.from >= time - kept);
  }
  noteUp(trackId: number, pitch: number, time: number) {
    if (trackId !== this.trackId) return;
    const n = this.notes.findLast(x => x.pitch === pitch && x.to === null);
    if (n) n.to = Math.max(n.from + 1, time);
  }
  control(trackId: number, kind: ControlKind, value: number, time: number) {
    this.on(trackId);
    this.controls.push({ kind, value, at: time });
    if (this.controls.length > 20000) this.controls.splice(0, 5000);
  }
  clear() { this.notes = []; this.controls = []; }
  get any() { return this.notes.length > 0; }

  // The last thing played, back to the pause before it: its notes in order, and what the wheels and pedal did in it.
  phrase(now: number): { notes: CapturedNote[]; controls: CapturedControl[] } {
    const notes = this.notes.map(n => ({ ...n, to: n.to ?? Math.max(n.from + 1, now) }));
    let first = notes.length - 1;
    let from = notes[first]?.from ?? 0;
    // Playing with the song and playing on its own are not one idea.
    while (first > 0 && from - Math.max(...notes.slice(0, first).map(n => n.to)) < pause
      && (notes[first - 1].beat === null) === (notes[first].beat === null)) from = Math.min(from, notes[--first].from);
    const part = notes.slice(Math.max(0, first));
    const to = Math.max(0, ...part.map(n => n.to));
    return { notes: part, controls: this.controls.filter(c => c.at >= from - 50 && c.at <= to) };
  }

  region(song: Song, playhead: number, now = performance.now()): CapturedRegion | null {
    const { notes, controls } = this.phrase(now);
    return notes.length ? capturedRegion(song, notes, controls, playhead) : null;
  }
}

// A phrase as a region. Played along with the song, it goes where it was
// heard. Played on its own, it goes at the bar of the playhead, at the song's
// tempo, with its first note on the bar line.
export function capturedRegion(song: Song, notes: CapturedNote[], controls: CapturedControl[], playhead: number): CapturedRegion {
  const t0 = notes[0].from;
  const along = notes[0].beat !== null;
  const first = Math.max(0, along ? notes[0].beat! : barAt(song, Math.max(0, playhead)).start);
  // Everything keeps its distance in time from the first note. With the loop on,
  // a phrase longer than the loop goes on past its end rather than on top of itself.
  const beatOf = (time: number) => Math.max(0, time >= t0 ? beatAfter(song, first, (time - t0) / 1000) : first - ((t0 - time) / 1000) / Math.max(1e-6, secondsBetween(song, first, first + 1)));
  const start = barAt(song, first).start;
  const placed = notes.map(n => { const at = beatOf(n.from); return { pitch: n.pitch, velocity: n.velocity, start: at - start, length: Math.max(1 / 64, beatOf(n.to!) - at) }; });
  const end = Math.max(...placed.map(n => start + n.start + n.length));
  const points = new Map<string, ControlPoint>();
  for (const c of controls) {
    const beat = Math.max(0, beatOf(c.at) - start);
    // Wheels send a stream: at most one point per 1/64 beat.
    points.set(`${c.kind}:${c.kind === 'sustain' ? beat : Math.round(beat * 64)}`, { kind: c.kind, beat, value: c.value });
  }
  return { start, length: Math.max(barAt(song, start).length, barCeil(song, end - 1e-6) - start), notes: placed, controls: [...points.values()].sort((a, b) => a.beat - b.beat) };
}
