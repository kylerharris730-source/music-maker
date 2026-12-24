// The whole song in one strip above the timeline: every track's regions, the
// sections and the loop, and a frame around the part the timeline shows. Drag
// the frame to move along; drag one of its ends to zoom.
import { h } from '../dom';
import { context2d, fitCanvas } from './inline';
import { regionColor, type AppState } from './state';
import type { Song } from '../song/model.ts';

const sectionBand = 5;

export function songEnd(song: Song): number {
  return Math.max(0, ...song.tracks.flatMap(t => t.regions.map(r => r.start + r.length)), ...(song.sections ?? []).map(s => s.start + s.length));
}

export class Overview {
  readonly canvas: HTMLCanvasElement;
  private state: AppState;
  private shown: () => number;              // beats the timeline shows
  private still: HTMLCanvasElement = document.createElement('canvas');
  private stillFor: unknown[] = [];
  private drag: { mode: 'move' | 'left' | 'right'; grab: number; beats: number; from: number; to: number } | null = null;

  constructor(state: AppState, shown: () => number) {
    this.state = state;
    this.shown = shown;
    this.canvas = h('canvas.overview', { 'aria-label': 'The whole song: click or drag to move along it', title: 'The whole song. Drag to move along it; drag an end of the frame to zoom' }) as HTMLCanvasElement;
    fitCanvas(this.canvas, () => this.draw());
    this.bind();
  }

  // The whole song and a little more, and always what the timeline shows.
  private get beats() {
    if (this.drag) return this.drag.beats;
    return Math.max(songEnd(this.state.song) * 1.05, 64, this.state.song.view.scrollBeat + this.shown());
  }

  draw() {
    if (!this.canvas.isConnected || !this.canvas.clientWidth) return;
    const { ctx, w, h: hgt } = context2d(this.canvas);
    const song = this.state.song, beats = this.beats, k = w / beats;
    // The regions only change with the song: drawn once, and copied from then on.
    const key = [song.tracks, song.sections, w, hgt, beats, devicePixelRatio];
    if (key.some((x, i) => x !== this.stillFor[i])) { this.stillFor = key; this.drawStill(song, w, hgt, k); }
    ctx.clearRect(0, 0, w, hgt);
    ctx.drawImage(this.still, 0, 0, w, hgt);
    if (song.loop.on) { ctx.fillStyle = 'rgba(255,186,73,0.16)'; ctx.fillRect(song.loop.start * k, 0, Math.max(1, (song.loop.end - song.loop.start) * k), hgt); }
    const v = song.view, x0 = v.scrollBeat * k, x1 = Math.min(w, (v.scrollBeat + this.shown()) * k);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(x0, 0, x1 - x0, hgt);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.strokeRect(x0 + 0.5, 0.5, Math.max(2, x1 - x0 - 1), hgt - 1);
    ctx.fillStyle = '#ff8a3d';
    ctx.fillRect(Math.round(this.state.playhead * k), 0, 1.5, hgt);
  }

  private drawStill(song: Song, w: number, hgt: number, k: number) {
    const dpr = devicePixelRatio || 1;
    this.still.width = Math.max(1, Math.round(w * dpr));
    this.still.height = Math.max(1, Math.round(hgt * dpr));
    const ctx = this.still.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#101115';
    ctx.fillRect(0, 0, w, hgt);
    for (const s of song.sections ?? []) {
      ctx.fillStyle = s.color ?? '#8a90a0';
      ctx.fillRect(s.start * k, 1, Math.max(1, s.length * k - 1), sectionBand - 2);
    }
    const tracks = song.tracks.filter(t => t.kind !== 'bus');
    const line = Math.min(4, (hgt - sectionBand - 2) / Math.max(1, tracks.length));
    tracks.forEach((t, i) => {
      for (const r of t.regions) {
        ctx.fillStyle = regionColor(t, r);
        ctx.fillRect(r.start * k, sectionBand + i * line, Math.max(1, r.length * k - 0.5), Math.max(0.6, line - 0.8));
      }
    });
  }

  private bind() {
    const c = this.canvas, s = this.state;
    const at = (e: PointerEvent) => (e.clientX - c.getBoundingClientRect().left) / c.clientWidth * this.beats;
    const frame = () => { const from = s.song.view.scrollBeat; return { from, to: from + this.shown() }; };
    const part = (beat: number): 'move' | 'left' | 'right' | null => {
      const f = frame(), near = 5 / c.clientWidth * this.beats;
      return Math.abs(beat - f.from) < near ? 'left' : Math.abs(beat - f.to) < near ? 'right' : beat > f.from && beat < f.to ? 'move' : null;
    };
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const beat = at(e), mode = part(beat), f = frame();
      c.setPointerCapture(e.pointerId);
      // A click outside the frame brings it there.
      if (!mode) s.history.setView({ scrollBeat: Math.max(0, beat - (f.to - f.from) / 2) });
      const g = frame();
      this.drag = { mode: mode ?? 'move', grab: beat - g.from, beats: this.beats, from: g.from, to: g.to };
    });
    c.addEventListener('pointermove', e => {
      const d = this.drag;
      if (!d) { const p = part(at(e)); c.style.cursor = p === 'left' || p === 'right' ? 'ew-resize' : p ? 'grab' : 'pointer'; return; }
      const beat = Math.max(0, at(e));
      if (d.mode === 'move') { s.history.setView({ scrollBeat: Math.max(0, Math.min(d.beats - 1, beat - d.grab)) }); return; }
      const px = this.shown() * s.song.view.zoom;
      const from = d.mode === 'left' ? Math.min(beat, d.to - 1) : d.from, to = d.mode === 'right' ? Math.max(beat, d.from + 1) : d.to;
      const zoom = Math.min(400, Math.max(3, px / (to - from)));
      s.history.setView({ zoom, scrollBeat: Math.max(0, d.mode === 'left' ? to - px / zoom : from) });
    });
    const up = () => { this.drag = null; this.draw(); };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
  }
}
