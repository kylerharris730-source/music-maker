// What every view shares: the song and its history, the engine, selection,
// and the transport. Views call changed() after acting and redraw on notify.
import { History } from '../song/history.ts';
import { beatsPerBar, findRegion, findTrack, patchToBase64, type Song, type Track, type TrackSound } from '../song/model.ts';
import type { Command } from '../song/commands.ts';
import type { Engine } from '../engine';
import type { Sound } from '../library';
import type { Sampling } from './sampling';

export type Focus = 'arrange' | 'roll' | 'browser' | 'other';
export type Why = 'song' | 'view' | 'selection' | 'transport' | 'load';

// Track colours: muted, distinct on the dark background.
export const trackColors = ['#5fb3a1', '#6c9bd2', '#a387d6', '#d2799a', '#d9a15a', '#86b55f', '#57b3c9', '#d98a5a'];

export function soundOf(s: Sound): TrackSound {
  return { name: s.name, source: `${s.bankName}, voice ${s.index + 1}`, patch: patchToBase64(s.data), engine: 'fm1', trimDb: s.trimDb };
}

export class AppState {
  readonly history: History;
  readonly engine: Engine;
  readonly sounds: Sound[];
  selectedRegions = new Set<number>();
  selectedNotes = new Set<number>();
  focus: Focus = 'arrange';
  playhead = 0;                // live while playing; view.playhead when stopped
  recording = false;
  private listeners = new Set<(why: Why) => void>();

  constructor(history: History, engine: Engine, sounds: Sound[]) {
    this.history = history;
    this.engine = engine;
    this.sounds = sounds;
    this.playhead = history.song.view.playhead;
  }

  get song(): Song { return this.history.song; }
  get selectedTrack(): Track | null {
    return findTrack(this.song, this.song.view.selectedTrack) ?? this.song.tracks[0] ?? null;
  }
  get editingRegion() {
    const id = this.song.view.editingRegion;
    return id === null ? null : findRegion(this.song, id);
  }
  get barBeats() { return beatsPerBar(this.song); }

  on(f: (why: Why) => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  notify(why: Why) { for (const f of this.listeners) f(why); }

  do(cmd: Command, label?: string, merge?: string): number | undefined {
    try {
      return this.history.do(cmd, label, merge);
    } catch (err) {
      this.toast((err as Error).message);
      return undefined;
    }
  }

  selectTrack(id: number | null) {
    if (this.song.view.selectedTrack === id) return;
    this.history.setView({ selectedTrack: id });
  }

  openEditor(regionId: number) {
    const found = findRegion(this.song, regionId);
    if (!found) return;
    this.history.setView({ editingRegion: regionId, selectedTrack: found.track.id, panel: 'editor' });
  }

  setPlayhead(beat: number) {
    beat = Math.max(0, beat);
    this.playhead = beat;
    if (this.engine.playing) this.engine.play(beat);
    else { this.history.setView({ playhead: beat }); this.engine.locate(beat); }
    this.notify('transport');
  }

  play() {
    const song = this.song;
    let from = this.playhead;
    if (song.loop.on && (from < song.loop.start || from >= song.loop.end)) from = song.loop.start;
    this.engine.play(from);
    this.notify('transport');
  }

  stop() {
    this.engine.stop();
    this.history.setView({ playhead: this.playhead });
    this.notify('transport');
  }

  toast: (message: string) => void = () => {};
  // Set by main: the sound picked in the library, and a way to show the library.
  librarySound: () => Sound = () => this.sounds[0];
  sampling!: Sampling;         // set by main: imports, recordings, a song's samples
  showLibrary: () => void = () => {};
  sampleBrowser: { dropped(path: string, beat: number, trackId?: number): Promise<void> } | null = null;
}
