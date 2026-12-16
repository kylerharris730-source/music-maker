// Live playing. Several things can hold a note at once: the mouse, the
// computer keyboard and a MIDI keyboard. The engine hears one note-on when the
// first presses it and one note-off when the last lets go, on the track that
// was selected when it went down.
import type { Engine } from './engine';
import type { ControlKind } from './song/model.ts';

export interface Played { note: number; velocity: number; time: number; down: boolean; trackId: number }

export class Notes {
  private held = new Map<number, { count: number; trackId: number }>();
  private engine: Engine;
  private target: () => number | null;
  onChange: (note: number, down: boolean) => void = () => {};
  onPlayed: (p: Played) => void = () => {};
  onControl: (kind: ControlKind, value: number, time: number, trackId: number) => void = () => {};

  constructor(engine: Engine, target: () => number | null) {
    this.engine = engine;
    this.target = target;
  }

  press(note: number, velocity: number, time = performance.now()) {
    if (note < 0 || note > 127) return;
    const h = this.held.get(note);
    if (h) { h.count++; return; }
    const trackId = this.target();
    if (trackId === null) return;
    this.held.set(note, { count: 1, trackId });
    this.engine.noteOn(trackId, note, velocity, time);
    this.onChange(note, true);
    this.onPlayed({ note, velocity, time, down: true, trackId });
  }

  release(note: number, time = performance.now()) {
    const h = this.held.get(note);
    if (!h) return;
    if (--h.count > 0) return;
    this.held.delete(note);
    this.engine.noteOff(h.trackId, note);
    this.onChange(note, false);
    this.onPlayed({ note, velocity: 0, time, down: false, trackId: h.trackId });
  }

  releaseAll(time = performance.now()) {
    for (const [note, h] of [...this.held]) { h.count = 1; this.release(note, time); }
  }

  control(kind: ControlKind, value: number, time = performance.now()) {
    const trackId = this.target();
    if (trackId === null) return;
    if (kind === 'sustain') this.engine.sustain(trackId, value >= 64);
    else if (kind === 'bend') this.engine.pitchBend(trackId, value);
    else this.engine.modWheel(trackId, value);
    this.onControl(kind, value, time, trackId);
  }

  isDown(note: number) { return this.held.has(note); }
}
