// What every view shares: the song and its history, the engine, selection,
// and the transport. Views call changed() after acting and redraw on notify.
import { History } from '../song/history.ts';
import { findRegion, findTrack, patchToBase64, type Region, type Song, type Track, type TrackSound } from '../song/model.ts';
import { barAt, barRound } from '../song/tempo.ts';
import type { Command } from '../song/commands.ts';
import type { Engine } from '../engine';
import type { LibrarySound, Sound } from '../library';
import type { Sampling } from './sampling';
import type { Midi } from '../midi';
import type { Inputs } from '../inputs';
import type { AutomationWriter, MidiLearner } from './moving';

export type Focus = 'arrange' | 'roll' | 'browser' | 'other';
export type Why = 'song' | 'view' | 'selection' | 'transport' | 'load';

// Track colours: muted, distinct on the dark background.
export const trackColors = ['#5fb3a1', '#6c9bd2', '#a387d6', '#d2799a', '#d9a15a', '#86b55f', '#57b3c9', '#d98a5a'];
export const trackColor = (t: Pick<Track, 'id' | 'color'>) => t.color ?? trackColors[t.id % trackColors.length];
export const regionColor = (t: Track, r: Region) => r.color ?? trackColor(t);

export function soundOf(s: Sound): TrackSound {
  return { name: s.name, source: `${s.bankName}, voice ${s.index + 1}`, patch: patchToBase64(s.data), engine: 'fm1', trimDb: s.trimDb };
}

// Whether drags land on the grid, kept on this computer for every song.
const snapKey = 'snap.on';
const store = typeof localStorage === 'undefined' ? null : localStorage;

export class AppState {
  readonly history: History;
  readonly engine: Engine;
  readonly sounds: Sound[];           // the FM sounds
  library: LibrarySound[] = [];       // every sound: those, racks and recorded instruments (set by main)
  selectedRegions = new Set<number>();
  selectedNotes = new Set<number>();
  focus: Focus = 'arrange';
  playhead = 0;                // live while playing; view.playhead when stopped
  recording = false;
  readonly armed = new Set<number>();   // tracks the Record button records on; none: the selected one
  writing = false;             // moving a knob while playing records it as automation
  automationOf: 'track' | 'song' = 'track';    // what the automation panel shows
  effectsOf: 'track' | 'song' = 'track';       // and the effects panel
  writer!: AutomationWriter;   // set by main
  learner!: MidiLearner;       // set by main
  midi!: Midi;                 // set by main
  inputs!: Inputs;             // set by main
  record: () => void = () => {};   // set by main: starts or ends a recording
  private listeners = new Set<(why: Why) => void>();
  private snapOn = store?.getItem(snapKey) !== 'false';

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
  toggleArm(id: number, only = false) {
    const on = !this.armed.has(id);
    if (only) this.armed.clear();
    if (on) this.armed.add(id); else this.armed.delete(id);
    this.notify('transport');
  }
  // The tracks Record would record on.
  get recordTracks(): Track[] {
    const armed = this.song.tracks.filter(t => this.armed.has(t.id) && t.kind !== 'bus');
    const t = this.selectedTrack;
    return armed.length ? armed : t && t.kind !== 'bus' ? [t] : [];
  }
  // The tracks your keys play: the selected one, layered with every other armed one when it is armed itself.
  get playedTracks(): number[] {
    const t = this.selectedTrack;
    if (!t) return [];
    const armed = this.song.tracks.filter(x => this.armed.has(x.id) && x.kind !== 'audio' && x.kind !== 'bus').map(x => x.id);
    const silent = t.kind === 'audio' || t.kind === 'bus';
    return this.armed.has(t.id) || silent && armed.length ? [...(silent ? [] : [t.id]), ...armed.filter(id => id !== t.id)] : [t.id];
  }
  // The bar a beat is in; by default, the one at the playhead.
  barAt(beat = this.playhead) { return barAt(this.song, Math.max(0, beat)); }

  // The timeline's grid: what you set, or one that suits the zoom. 'bar', beats, or 0 for none.
  get grid(): 'bar' | number {
    const { snap, zoom } = this.song.view;
    if (snap === undefined) return zoom >= 70 ? 0.25 : zoom >= 22 ? 1 : 'bar';
    return snap === -1 ? 'bar' : snap;
  }
  // Whether drags land on the grid, in the timeline, the piano roll and every strip.
  // (Songs from before the switch can have a timeline grid of 0, which was its "Off".)
  get snapping(): boolean { return this.snapOn && this.song.view.snap !== 0; }
  setSnapping(on: boolean) {
    this.snapOn = on;
    store?.setItem(snapKey, String(on));
    if (on && this.song.view.snap === 0) this.history.setView({ snap: undefined });
    this.notify('view');
  }
  // The grid's step at a beat, in beats (not snapping: the smallest a drag can make).
  stepAt(beat: number): number { const g = this.snapping ? this.grid : 0; return g === 'bar' ? this.barAt(beat).length : g || 1 / 64; }
  // The grid line nearest a beat; the beat itself when not snapping. fine: no coarser than a sixteenth. Lines are counted from each bar's start.
  snapBeat(beat: number, fine = false): number {
    let g = this.snapping ? this.grid : 0;
    if (fine && (g === 'bar' || g > 0.25)) g = 0.25;
    beat = Math.max(0, beat);
    if (g === 'bar') return barRound(this.song, beat);
    if (!g) return beat;
    const bar = this.barAt(beat);
    return bar.start + Math.min(bar.length, Math.round((beat - bar.start) / g) * g);
  }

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
    this.writer.finish();
    this.engine.stop();
    this.history.setView({ playhead: this.playhead });
    this.notify('transport');
  }

  toast: (message: string) => void = () => {};
  // Set by main: the sound picked in the library, and a way to show the library.
  librarySound: () => LibrarySound = () => this.library[0];
  libraryChanged: () => void = () => {};   // a rack was saved or forgotten
  sampling!: Sampling;         // set by main: imports, recordings, a song's samples
  showLibrary: () => void = () => {};
  sampleBrowser: { dropped(path: string, beat: number, trackId?: number): Promise<void> } | null = null;
}
