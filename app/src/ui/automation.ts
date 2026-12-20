// Automation: one control's movement over the song, drawn as points joined by
// lines on the same timeline as the arrange view.
import { h } from '../dom';
import { context2d, css, fitCanvas } from './inline';
import { trackColors, type AppState } from './state';
import { liveValue } from './effects';
import { EdgeScroll } from './edgescroll';
import { automatableFor, instanceName, formatParam, fromUnit, toUnit, trackSpec, trackValue } from '../audio/params.ts';
import type { AutomationPoint, Track } from '../song/model.ts';

const pad = 10;     // px above and below the line's range
const hit = 7;      // px around a point that grabs it

export class AutomationPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private canvas: HTMLCanvasElement;
  private redraw: () => void;
  private trackName: HTMLElement;
  private paramSelect: HTMLSelectElement;
  private onButton: HTMLButtonElement;
  private removeButton: HTMLButtonElement;
  private readout: HTMLElement;
  private dragging = false;

  constructor(state: AppState) {
    this.state = state;
    this.canvas = h('canvas.automation-canvas', { tabindex: '0', 'aria-label': 'Automation: click to add a point, drag to move, double-click to delete' }) as HTMLCanvasElement;
    this.trackName = h('h2.auto-track');
    this.paramSelect = h('select', { 'aria-label': 'Control to automate' }) as HTMLSelectElement;
    this.paramSelect.addEventListener('change', () => {
      const t = state.selectedTrack;
      if (t) state.history.setView({ lanes: { ...state.song.view.lanes, [t.id]: this.paramSelect.value } });
    });
    this.onButton = h('button.toggle', { title: 'Play this lane, or ignore it and use the knob’s own setting' }, 'Lane on') as HTMLButtonElement;
    this.onButton.addEventListener('click', () => {
      const t = state.selectedTrack, l = t && this.lane(t);
      if (t && l) state.do({ type: 'setAutomation', id: t.id, param: l.param, on: !l.on }, l.on ? 'Automation off' : 'Automation on');
    });
    this.removeButton = h('button.quiet', {}, 'Delete lane') as HTMLButtonElement;
    this.removeButton.addEventListener('click', () => {
      const t = state.selectedTrack;
      if (!t) return;
      const key = this.key(t);
      const keep = liveValue(state, t, key);
      state.history.begin('Delete automation');
      state.do({ type: 'removeAutomation', id: t.id, param: key });
      state.do({ type: 'setTrackParams', id: t.id, values: { [key]: keep } });
      state.history.commit();
    });
    this.readout = h('span.muted-text');
    const side = h('div.auto-side', {},
      h('div.kicker', {}, 'Automation'), this.trackName,
      h('label.tool', {}, h('span.caption', {}, 'Control'), this.paramSelect),
      h('div.row', {}, this.onButton, this.removeButton),
      this.readout,
      h('p.hint', {}, 'Click to add a point. Drag to move one (Shift: off the grid). Double-click to delete. Or right-click any knob and choose Automate.'));
    this.element = h('div.automation-panel', {}, side, h('div.auto-wrap', {}, this.canvas));
    this.redraw = fitCanvas(this.canvas, () => this.draw());
    this.bind();
    state.on(() => this.update());
  }

  private key(t: Track): string {
    return this.state.song.view.lanes[t.id] ?? t.automation.find(l => l.points.length)?.param ?? 'volume';
  }
  private lane(t: Track) { const k = this.key(t); return t.automation.find(l => l.param === k) ?? null; }

  update() {
    const t = this.state.selectedTrack;
    if (!t) { this.trackName.textContent = 'No track'; this.draw(); return; }
    this.trackName.textContent = t.name;
    const key = this.key(t);
    // Lanes with points first, then everything else that can move.
    const used = new Set(t.automation.map(l => l.param));
    const movable = automatableFor(t);
    // A lane whose effect left the chain still shows, so it can be removed.
    const kept = t.automation.filter(l => !movable.some(s => s.key === l.param) && trackSpec(l.param)).map(l => trackSpec(l.param));
    const all = [...movable, ...kept];
    const order = [...all.filter(s => used.has(s.key)), ...all.filter(s => !used.has(s.key))];
    const label = (k: string) => {
      const group = k.includes('.') ? k.split('.')[0] : '';
      return `${group ? instanceName(group) + ' ' : ''}${trackSpec(k).name}${used.has(k) ? ' •' : ''}`;
    };
    const wanted = order.map(s => s.key).join();
    if (this.paramSelect.dataset.keys !== wanted) {
      this.paramSelect.dataset.keys = wanted;
      this.paramSelect.replaceChildren(...order.map(s => h('option', { value: s.key }, label(s.key))));
    }
    this.paramSelect.value = key;
    const l = this.lane(t);
    this.onButton.disabled = !l;
    this.removeButton.disabled = !l;
    this.onButton.setAttribute('aria-pressed', String(!!l?.on));
    const spec = trackSpec(key);
    this.readout.textContent = l?.points.length ? `${l.points.length} point${l.points.length > 1 ? 's' : ''} · now ${formatParam(spec, liveValue(this.state, t, key))}`
      : `No points: it stays at ${formatParam(spec, trackValue(t, key))}. Click the timeline to start.`;
    this.draw();
  }

  // ---- geometry: the arrange view's zoom and scroll ----------------------------
  private get zoom() { return this.state.song.view.zoom; }
  private get scrollBeat() { return this.state.song.view.scrollBeat; }
  private xOf(beat: number) { return (beat - this.scrollBeat) * this.zoom; }
  private beatOf(x: number) { return x / this.zoom + this.scrollBeat; }
  private yOf(key: string, v: number) { const hgt = this.canvas.clientHeight; return pad + (1 - toUnit(trackSpec(key), v)) * (hgt - pad * 2); }
  private valueOf(key: string, y: number) { const hgt = this.canvas.clientHeight; return +fromUnit(trackSpec(key), 1 - (y - pad) / (hgt - pad * 2)).toPrecision(4); }
  private grid() { const z = this.zoom; return z >= 70 ? 0.25 : z >= 22 ? 1 : this.state.barBeats; }

  // Lines the lane's timeline up under the arrange view's, wherever the
  // library and track headers put it.
  private align() {
    const lanes = document.querySelector('canvas.lanes');
    if (!lanes) return;
    const side = Math.max(200, Math.round(lanes.getBoundingClientRect().left - this.element.getBoundingClientRect().left));
    const cols = `${side}px minmax(0, 1fr)`;
    if (this.element.style.gridTemplateColumns !== cols) this.element.style.gridTemplateColumns = cols;
  }

  draw() {
    if (!this.canvas.isConnected) return;
    this.align();
    const { ctx, w, h: hgt } = context2d(this.canvas);
    ctx.clearRect(0, 0, w, hgt);
    const t = this.state.selectedTrack;
    const line = css('--line'), ember = css('--ember'), muted = css('--muted');
    const bar = this.state.barBeats;
    for (let b = Math.floor(this.scrollBeat / bar) * bar; this.xOf(b) < w; b += bar) {
      const x = Math.round(this.xOf(b)) + 0.5;
      ctx.strokeStyle = line;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, hgt); ctx.stroke();
    }
    if (!t) return;
    const color = trackColors[this.state.song.tracks.indexOf(t) % trackColors.length];
    // The track's regions, faintly, to draw against.
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.1;
    for (const r of t.regions) ctx.fillRect(this.xOf(r.start), 0, r.length * this.zoom, hgt);
    ctx.globalAlpha = 1;
    const key = this.key(t), spec = trackSpec(key), l = this.lane(t);
    // The range's ends and the default.
    ctx.fillStyle = muted;
    ctx.font = '11px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(formatParam(spec, spec.max), 4, pad + 4);
    ctx.fillText(formatParam(spec, spec.min), 4, hgt - pad);
    const points = l?.points ?? [];
    const on = !!l?.on;
    ctx.strokeStyle = on ? css('--carrier') : muted;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (points.length) {
      ctx.moveTo(0, this.yOf(key, points[0].value));
      for (const p of points) ctx.lineTo(this.xOf(p.beat), this.yOf(key, p.value));
      ctx.lineTo(w, this.yOf(key, points[points.length - 1].value));
    } else {
      const y = this.yOf(key, trackValue(t, key));
      ctx.setLineDash([4, 4]);
      ctx.moveTo(0, y); ctx.lineTo(w, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    for (const p of points) {
      ctx.fillStyle = on ? css('--carrier') : muted;
      ctx.beginPath(); ctx.arc(this.xOf(p.beat), this.yOf(key, p.value), 4.5, 0, Math.PI * 2); ctx.fill();
    }
    const px = this.xOf(this.state.playhead);
    if (px >= 0 && px <= w) { ctx.fillStyle = ember; ctx.fillRect(Math.round(px), 0, 2, hgt); }
  }

  private bind() {
    const s = this.state;
    const pos = (e: MouseEvent) => { const b = this.canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const pointAt = (points: AutomationPoint[], key: string, x: number, y: number) =>
      points.findIndex(p => Math.abs(this.xOf(p.beat) - x) < hit && Math.abs(this.yOf(key, p.value) - y) < hit);
    this.canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const t = s.selectedTrack;
      if (!t) return;
      this.canvas.focus();
      const key = this.key(t);
      const l = this.lane(t);
      const points = l?.points ?? [];
      const p = pos(e);
      let index = pointAt(points, key, p.x, p.y);
      const snap = (beat: number, free: boolean) => Math.max(0, free ? beat : Math.round(beat / this.grid()) * this.grid());
      s.history.begin(index >= 0 ? 'Move automation point' : 'Add automation point');
      let current = points;
      if (index < 0) {
        const point = { beat: snap(this.beatOf(p.x), e.shiftKey), value: this.valueOf(key, p.y) };
        current = [...points, point].sort((a, b) => a.beat - b.beat);
        index = current.indexOf(point);
        s.do({ type: 'setAutomation', id: t.id, param: key, points: current, on: l?.on ?? true });
      }
      const grabbed = current[index];
      this.canvas.setPointerCapture(e.pointerId);
      this.dragging = true;
      const place = (m: PointerEvent) => {
        const q = pos(m);
        const moved = { beat: snap(this.beatOf(q.x), m.shiftKey), value: this.valueOf(key, q.y) };
        const next = current.map(x => x === grabbed ? moved : x);
        s.history.preview([{ type: 'setAutomation', id: t.id, param: key, points: next, on: l?.on ?? true }]);
      };
      // Points are placed in beats, so after an edge scroll placing again at the same pointer is enough.
      const edge = new EdgeScroll({
        area: () => this.canvas.getBoundingClientRect(),
        scrollBy: dx => {
          const v = s.song.view, beat = Math.max(0, v.scrollBeat + dx / v.zoom);
          const got = (beat - v.scrollBeat) * v.zoom;
          if (got) s.history.setView({ scrollBeat: beat });
          return { dx: got, dy: 0 };
        },
        scrolled: (_dx, _dy, last) => place(last),
      });
      const move = (m: PointerEvent) => { place(m); edge.track(m); };
      const up = () => {
        edge.stop();
        this.canvas.removeEventListener('pointermove', move);
        this.dragging = false;
        s.history.commit();
      };
      this.canvas.addEventListener('pointermove', move);
      this.canvas.addEventListener('pointerup', up, { once: true });
      this.canvas.addEventListener('pointercancel', up, { once: true });
    });
    this.canvas.addEventListener('dblclick', e => {
      const t = s.selectedTrack, l = t && this.lane(t);
      if (!t || !l) return;
      const p = pos(e);
      const i = pointAt(l.points, l.param, p.x, p.y);
      if (i >= 0) s.do({ type: 'setAutomation', id: t.id, param: l.param, points: l.points.filter((_, k) => k !== i) }, 'Delete automation point');
    });
    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const v = s.song.view;
      if (e.ctrlKey) {
        const anchor = this.beatOf(pos(e).x);
        const zoom = Math.max(4, Math.min(400, v.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        s.history.setView({ zoom, scrollBeat: Math.max(0, anchor - pos(e).x / zoom) });
      } else {
        s.history.setView({ scrollBeat: Math.max(0, v.scrollBeat + (e.deltaY + e.deltaX) / v.zoom) });
      }
    }, { passive: false });
  }

  tick() { if (!this.dragging) this.draw(); }
}
