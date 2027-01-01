// The takes of a clip, one under the other, and which of them is heard where.
// Drag along a take to hear that stretch of it; click it to swap it in for the
// stretch under the pointer; drag the line between two stretches to move where
// one hands over to the other (Shift: off the grid). Right-click for the rest.
import { h } from '../dom';
import { context2d, contextMenu, fitCanvas, promptDialog, type MenuItem } from './inline';
import { samples, sampleRate } from '../audio/samples.ts';
import { regionPart } from '../audio/warp.ts';
import { clipWindow, compStretches } from '../song/takes.ts';
import { barsBetween } from '../song/tempo.ts';
import { clipBeatsAt, clipSourceTime, findRegion, type Region, type Take } from '../song/model.ts';
import type { AppState } from './state';

export const laneHeight = 40;
const pad = 8;

// The clip's takes, as heard, become one recording: the rest leave the clip.
export async function joinTakes(st: AppState, r: Region) {
  const audio = regionPart(st.song, r);
  if (!audio) { st.toast('This clip’s audio is not loaded'); return; }
  try {
    const add = await st.sampling.store(audio, `${r.name || findRegion(st.song, r.id)?.track.name || 'Clip'} joined`, 'Joined takes');
    if (findRegion(st.song, r.id)?.region !== r) { st.toast('The clip changed meanwhile, so its takes were left as they are'); return; }
    st.history.begin('Join takes');
    const sample = st.do(add);
    if (sample !== undefined) st.do({ type: 'flattenTakes', id: r.id, sample });
    st.history.commit();
  } catch (err) { st.toast(`Could not join the takes: ${(err as Error).message}`); }
}

export function takeItems(st: AppState, r: Region, take: Take): (MenuItem | null)[] {
  return [
    { label: `Use “${take.name}” throughout`, action: () => { st.do({ type: 'compTake', id: r.id, take: take.id }); } },
    { label: 'Rename take…', action: () => void promptDialog('Name of this take', take.name, 'Rename').then(name => { if (name) st.do({ type: 'updateTake', id: r.id, take: take.id, name }); }) },
    null,
    { label: 'Join takes into one recording', hint: 'as heard', action: () => void joinTakes(st, r) },
    { label: 'Delete take', danger: true, disabled: r.audio!.takes!.length < 2, action: () => { st.do({ type: 'removeTake', id: r.id, take: take.id }); } },
  ];
}

export class TakesEditor {
  readonly element: HTMLElement;
  private canvas = h('canvas.takes-canvas', { 'aria-label': 'Takes: drag along one to hear that stretch of it' }) as HTMLCanvasElement;
  private swipe: { take: number; from: number; to: number } | null = null;
  readonly redraw: () => void;

  constructor(private st: AppState, private getClip: () => Region | null) {
    this.element = h('div.takes-strip', {}, this.canvas);
    this.canvas.title = 'Drag along a take to hear that stretch of it, or click to swap it in under the pointer. Drag the line where one hands over to another to move it (Shift: off the grid). Right-click: rename, delete, join';
    this.redraw = fitCanvas(this.canvas, () => this.draw());
    this.canvas.addEventListener('pointerdown', e => this.down(e));
    this.canvas.addEventListener('pointermove', e => { if (!e.buttons) this.canvas.style.cursor = this.joinAt(e.offsetX) !== null ? 'ew-resize' : 'pointer'; });
    this.canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      const r = this.clip, take = this.takeAt(e.offsetY);
      if (r && take) contextMenu(e.clientX, e.clientY, takeItems(st, r, take));
    });
  }

  private get clip(): Region | null { const r = this.getClip(); return r?.audio?.takes ? r : null; }
  private get width() { return this.canvas.clientWidth; }
  private xOf(beats: number, r: Region) { return pad + beats / r.length * (this.width - 2 * pad); }
  private beatsAt(x: number, r: Region) { return Math.max(0, Math.min(r.length, (x - pad) / (this.width - 2 * pad) * r.length)); }
  private takeAt(y: number): Take | null { return this.clip?.audio!.takes![Math.floor(y / laneHeight)] ?? null; }
  // Song beats, on the grid unless free; the clip's own edges count as grid.
  private snapped(x: number, r: Region, free: boolean) {
    const beats = this.beatsAt(x, r);
    if (free || !this.st.snapping) return r.start + beats;
    const at = Math.max(r.start, Math.min(r.start + r.length, this.st.snapBeat(r.start + beats)));
    const edge = beats > r.length - 6 * r.length / this.width ? r.start + r.length : beats < 6 * r.length / this.width ? r.start : at;
    return edge;
  }
  // The stretches in view, in beats from the clip's start.
  private stretches(r: Region) {
    const c = r.audio!, song = this.st.song, [a, b] = clipWindow(song, r);
    const beat = (t: number) => clipBeatsAt(song, c, t, r.start);
    return compStretches(c, a, b).map(s => ({ from: beat(s.from), to: beat(s.to), take: s.take }));
  }
  // The hand-over near x, as the index of the stretch that ends there.
  private joinAt(x: number): number | null {
    const r = this.clip;
    if (!r) return null;
    const k = this.stretches(r).findIndex((s, i, all) => i < all.length - 1 && Math.abs(this.xOf(s.to, r) - x) < 5);
    return k < 0 ? null : k;
  }

  // Chooses a take over a stretch, as far as it has audio there.
  private choose(r: Region, take: Take, from: number, to: number) {
    const beat = (t: number) => r.start + clipBeatsAt(this.st.song, r.audio!, t, r.start);
    const a = Math.max(from, beat(take.at)), b = Math.min(to, beat(take.at + take.length));
    if (b - a > 1e-6) this.st.do({ type: 'compTake', id: r.id, take: take.id, from: a, to: b });
  }

  private down(e: PointerEvent) {
    const r = this.clip, take = this.takeAt(e.offsetY);
    if (e.button !== 0 || !r || !take) return;
    e.preventDefault();
    const st = this.st, c = this.canvas;
    c.setPointerCapture(e.pointerId);
    const x0 = e.offsetX, x = (ev: PointerEvent) => ev.clientX - c.getBoundingClientRect().left;
    const join = this.joinAt(x0);
    let move: (ev: PointerEvent) => void, done: (ev: PointerEvent) => void;
    if (join !== null) {
      const list = this.stretches(r), left = list[join], right = list[join + 1];
      const least = Math.min(1 / 16, (right.to - left.from) / 4);
      st.history.begin('Move where takes meet');
      move = ev => {
        const to = Math.max(r.start + left.from + least, Math.min(r.start + right.to - least, this.snapped(x(ev), r, ev.shiftKey))), at = r.start + left.to;
        const [who, from, until] = to > at ? [left.take, at, to] : [right.take, to, at];
        st.history.preview(until - from > 1e-6 ? [{ type: 'compTake', id: r.id, take: who?.id ?? 0, from, to: until }] : []);
      };
      done = () => st.history.commit();
    } else {
      const first = this.snapped(x0, r, e.shiftKey);
      move = ev => {
        if (!this.swipe && Math.abs(x(ev) - x0) < 4) return;
        const to = this.snapped(x(ev), r, ev.shiftKey);
        this.swipe = { take: take.id, from: Math.min(first, to), to: Math.max(first, to) };
        this.redraw();
      };
      done = ev => {
        const s = this.swipe;
        this.swipe = null;
        if (ev.type === 'pointercancel') { this.redraw(); return; }
        if (s) this.choose(r, take, s.from, s.to);
        else {
          // A click: this take in place of the stretch there.
          const at = this.beatsAt(x0, r), here = this.stretches(r).find(k => at >= k.from && at <= k.to);
          if (here && here.take?.id !== take.id) this.choose(r, take, r.start + here.from, r.start + here.to);
        }
        this.redraw();
      };
    }
    const up = (ev: PointerEvent) => {
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerup', up);
      c.removeEventListener('pointercancel', up);
      done(ev);
    };
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
  }

  draw() {
    const r = this.clip;
    const height = `${(r?.audio?.takes?.length ?? 1) * laneHeight}px`;
    if (this.canvas.style.height !== height) this.canvas.style.height = height;
    const { ctx, w, h: hgt } = context2d(this.canvas);
    ctx.fillStyle = '#16181c';
    ctx.fillRect(0, 0, w, hgt);
    if (!r || r.length <= 0) return;
    const st = this.st, song = st.song, c = r.audio!, takes = c.takes!;
    const perBeat = (w - 2 * pad) / r.length;
    for (const bar of barsBetween(song, r.start, r.start + r.length + 1e-9)) {
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      if (bar.start >= r.start - 1e-9) ctx.fillRect(Math.round(this.xOf(bar.start - r.start, r)), 0, 1, hgt);
    }
    const list = this.stretches(r);
    // Which time each pixel column shows, once for every lane.
    const times = new Float64Array(Math.max(2, w - 2 * pad + 1));
    for (let i = 0; i < times.length; i++) times[i] = clipSourceTime(song, c, i / perBeat, r.start);
    const gain = 10 ** (c.gainDb / 20);
    takes.forEach((t, k) => {
      const top = k * laneHeight, mid = top + laneHeight / 2 + 5, span = laneHeight - 16;
      ctx.fillStyle = '#25272e';
      ctx.fillRect(0, top + laneHeight - 1, w, 1);
      const used = list.filter(s => s.take?.id === t.id);
      for (const s of used) {
        ctx.fillStyle = 'rgba(255,138,61,0.24)';
        ctx.fillRect(this.xOf(s.from, r), top, (s.to - s.from) * perBeat, laneHeight - 1);
      }
      const sw = this.swipe;
      if (sw?.take === t.id) {
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(this.xOf(sw.from - r.start, r), top, (sw.to - sw.from) * perBeat, laneHeight - 1);
      }
      const info = song.samples.find(s => s.id === t.sample);
      const perPx = Math.max(1, (times[times.length - 1] - times[0]) / times.length * sampleRate);
      const peaks = info && samples.has(info.file) ? samples.peaks(info.file, perPx) : null;
      if (peaks) {
        const bucket = samples.bucketSize(perPx);
        for (let i = 0; i < times.length - 1; i++) {
          if (times[i] < t.at || times[i] > t.at + t.length) continue;
          const f0 = (times[i] - t.at + t.from) * sampleRate, f1 = (times[i + 1] - t.at + t.from) * sampleRate;
          const b0 = Math.floor(f0 / bucket), b1 = Math.max(b0 + 1, Math.floor(f1 / bucket));
          let lo = 0, hi = 0;
          for (let b = b0; b < b1 && b * 2 < peaks.length; b++) { if (peaks[b * 2] < lo) lo = peaks[b * 2]; if (peaks[b * 2 + 1] > hi) hi = peaks[b * 2 + 1]; }
          const beat = i / perBeat, on = used.some(s => beat >= s.from && beat < s.to);
          ctx.fillStyle = on ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.26)';
          const y0 = mid - Math.min(1, hi * gain) * span / 2, y1 = mid - Math.max(-1, lo * gain) * span / 2;
          ctx.fillRect(pad + i, y0, 1, Math.max(1, y1 - y0));
        }
      }
      ctx.font = '600 11px "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      const name = peaks || !info ? t.name : `${t.name} (${samples.missing.has(info.file) ? 'file missing' : 'loading…'})`;
      ctx.fillStyle = 'rgba(22,24,28,0.75)';
      ctx.fillRect(pad - 2, top + 2, ctx.measureText(name).width + 6, 13);
      ctx.fillStyle = used.length ? '#ffb27d' : 'rgba(255,255,255,0.6)';
      ctx.fillText(name, pad + 1, top + 2);
    });
    // Where one hands over to the next.
    ctx.fillStyle = '#ff8a3d';
    for (const s of list.slice(0, -1)) ctx.fillRect(Math.round(this.xOf(s.to, r)) - 1, 0, 2, hgt);
    // The playhead.
    const at = st.playhead - r.start;
    if (at >= 0 && at <= r.length) { ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.fillRect(Math.round(this.xOf(at, r)), 0, 1, hgt); }
  }
}
