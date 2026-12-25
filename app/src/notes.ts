// Live playing. Several things can hold a note at once: the mouse, the
// computer keyboard and a MIDI keyboard. The engine hears one note-on when the
// first presses it and one note-off when the last lets go, on the tracks that
// were playing when it went down: the selected one, and with it armed, every
// other armed one too.
import type { Engine } from './engine';
import type { ControlKind } from './song/model.ts';

export interface Played { note: number; velocity: number; time: number; down: boolean; trackId: number; also: boolean }   // also: a further track the same key plays

export class Notes {
  private held = new Map<number, { count: number; tracks: number[] }>();
  private engine: Engine;
  private targets: () => number[];
  onChange: (note: number, down: boolean) => void = () => {};
  onPlayed: (p: Played) => void = () => {};
  onControl: (kind: ControlKind, value: number, time: number, trackId: number, also: boolean) => void = () => {};

  constructor(engine: Engine, targets: () => number[]) {
    this.engine = engine;
    this.targets = targets;
  }

  press(note: number, velocity: number, time = performance.now()) {
    if (note < 0 || note > 127) return;
    const h = this.held.get(note);
    if (h) { h.count++; return; }
    const tracks = this.targets();
    if (!tracks.length) return;
    this.held.set(note, { count: 1, tracks });
    tracks.forEach((id, i) => this.engine.noteOn(id, note, velocity, i ? undefined : time));
    this.onChange(note, true);
    tracks.forEach((trackId, i) => this.onPlayed({ note, velocity, time, down: true, trackId, also: i > 0 }));
  }

  release(note: number, time = performance.now()) {
    const h = this.held.get(note);
    if (!h) return;
    if (--h.count > 0) return;
    this.held.delete(note);
    for (const id of h.tracks) this.engine.noteOff(id, note);
    this.onChange(note, false);
    h.tracks.forEach((trackId, i) => this.onPlayed({ note, velocity: 0, time, down: false, trackId, also: i > 0 }));
  }

  releaseAll(time = performance.now()) {
    for (const [note, h] of [...this.held]) { h.count = 1; this.release(note, time); }
  }

  control(kind: ControlKind, value: number, time = performance.now()) {
    this.targets().forEach((trackId, i) => {
      if (kind === 'sustain') this.engine.sustain(trackId, value >= 64);
      else if (kind === 'bend') this.engine.pitchBend(trackId, value);
      else this.engine.modWheel(trackId, value);
      this.onControl(kind, value, time, trackId, i > 0);
    });
  }

  isDown(note: number) { return this.held.has(note); }
}
