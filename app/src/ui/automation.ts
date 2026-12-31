// Automation: how settings move over the song, drawn as points joined by lines
// on the same timeline as the arrange view. Every lane of the selected track
// shows at once, or, for the song as a whole, the tempo and the master's.
import { h } from '../dom';
import { context2d, contextMenu, css, fitCanvas, promptDialog } from './inline';
import { trackColor, type AppState } from './state';
import { EdgeScroll } from './edgescroll';
import { isMoving, laneOf, lanesOf, liveSetting, movableGroups, settingName, settingSpec, stopAutomating, storedValue, type Owner } from './moving';
import { bend, lanePoints, laneValue } from '../song/curve.ts';
import { barsBetween, tempoAt, type TempoPoint } from '../song/tempo.ts';
import { formatParam, fromUnit, toUnit, type ParamSpec } from '../audio/params.ts';
import { findTrack, maxTempo, minTempo, type AutomationPoint, type Song } from '../song/model.ts';
import { zooms } from '../platform.ts';

const pad = 10;     // px above and below the line's range
const hit = 7;      // px around a point that grabs it
const rowHeight = 74;

interface Point extends AutomationPoint { glide?: boolean }

// What a row draws and edits: a lane, or the tempo.
interface Source {
  id: string;
  name: string;
  on: boolean;
  has: boolean;                            // there is something here to turn off or delete
  spec: ParamSpec;
  points: Point[];
  rest: number;                            // the value with no points
  at(beat: number): number;
  put(points: Point[]): void;              // through state.do or a preview, whichever `edit` says
}

export class AutomationPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private name: HTMLElement;
  private add: HTMLSelectElement;
  private scope: HTMLButtonElement[];
  private follow: HTMLButtonElement;
  private box: HTMLElement;
  private rows = new Map<string, Row>();

  constructor(state: AppState) {
    this.state = state;
    this.name = h('h2.auto-track');
    this.scope = (['track', 'song'] as const).map(which => {
      const b = h('button', { title: which === 'track' ? 'The selected track’s automation' : 'The tempo, and the master’s automation' }, which === 'track' ? 'Track' : 'Song') as HTMLButtonElement;
      b.addEventListener('click', () => { state.automationOf = which; this.update(); });
      return b;
    });
    this.add = h('select.small', { 'aria-label': 'Add a lane', title: 'Show another setting, to draw how it moves' }) as HTMLSelectElement;
    this.add.addEventListener('change', () => {
      const key = this.add.value;
      if (key) state.history.setView({ lanes: { ...state.song.view.lanes, [this.owner ?? 0]: key } });
    });
    this.follow = h('button.small.toggle', { title: 'When you move or copy a region, the automation under it goes along' }, 'Follow regions') as HTMLButtonElement;
    this.follow.addEventListener('click', () => state.history.setView({ follow: !state.song.view.follow }));
    this.box = h('div.auto-rows');
    this.element = h('div.automation-panel', {},
      h('div.auto-head', {}, h('div.kicker', {}, 'Automation'), this.name,
        h('div.segmented', { role: 'group', 'aria-label': 'Whose automation' }, ...this.scope), this.add, this.follow,
        h('p.hint', {}, 'Click to add a point, drag to move it (Shift: off the grid), double-click to delete. Drag the dot between two points to bend the line. Right-click for more.')),
      this.box);
    this.box.addEventListener('scroll', () => this.draw());
    state.on(() => { if (this.element.isConnected) this.update(); });
  }

  private get owner(): Owner { return this.state.automationOf === 'song' ? null : this.state.selectedTrack?.id ?? null; }
  private get isSong() { return this.state.automationOf === 'song'; }

  update() {
    const s = this.state, song = s.song, t = s.selectedTrack;
    this.scope[0].setAttribute('aria-pressed', String(!this.isSong));
    this.scope[1].setAttribute('aria-pressed', String(this.isSong));
    this.follow.setAttribute('aria-pressed', String(!!song.view.follow));
    this.name.textContent = this.isSong ? 'Song' : t?.name ?? 'No track';
    if (!this.isSong && !t) { this.box.replaceChildren(); this.rows.clear(); this.add.disabled = true; return; }
    this.add.disabled = false;
    const owner = this.owner, lanes = lanesOf(song, owner);
    const groups = movableGroups(song, owner);
    const chosen = song.view.lanes[owner ?? 0] ?? (owner === null || lanes.length ? null : 'volume');
    const keys = lanes.map(l => l.param).filter(k => settingSpec(owner, k));
    if (chosen && !keys.includes(chosen) && groups.some(g => g.keys.includes(chosen))) keys.push(chosen);
    // The list of settings not shown yet.
    const wanted = JSON.stringify([owner, groups.map(g => g.keys), keys]);
    if (this.add.dataset.shown !== wanted) {
      this.add.dataset.shown = wanted;
      this.add.replaceChildren(h('option', { value: '' }, '+ Add a lane…'), ...groups.map(g => {
        const left = g.keys.filter(k => !keys.includes(k));
        return left.length ? h('optgroup', { label: g.name }, ...left.map(k => h('option', { value: k }, settingName(owner, k)))) : null;
      }).filter((x): x is HTMLOptGroupElement => !!x));
    }
    this.add.value = '';
    const ids = [...(this.isSong ? ['tempo'] : []), ...keys.map(k => `${owner ?? 'song'}:${k}`)];
    for (const [id, row] of this.rows) if (!ids.includes(id)) { row.element.remove(); this.rows.delete(id); }
    ids.forEach((id, i) => {
      let row = this.rows.get(id);
      if (!row) { row = new Row(s, owner, id === 'tempo' ? null : id.slice(id.indexOf(':') + 1)); this.rows.set(id, row); }
      if (this.box.children[i] !== row.element) this.box.insertBefore(row.element, this.box.children[i] ?? null);
    });
    this.align();
    for (const row of this.rows.values()) row.update();
  }

  // Lines the lanes' timeline up under the arrange view's, wherever the
  // library and track headers put it.
  private align() {
    const lanes = document.querySelector('canvas.lanes');
    if (!lanes || !this.box.isConnected) return;
    const side = Math.max(200, Math.round(lanes.getBoundingClientRect().left - this.box.getBoundingClientRect().left));
    if (this.box.dataset.side !== String(side)) { this.box.dataset.side = String(side); this.box.style.setProperty('--side', `${side}px`); }
  }

  draw() { this.align(); for (const r of this.rows.values()) r.draw(); }
  tick() { for (const r of this.rows.values()) r.tick(); }
}

// ---- one lane ----------------------------------------------------------------------

class Row {
  readonly element: HTMLElement;
  private state: AppState;
  private owner: Owner;
  private key: string | null;              // null: the tempo
  private canvas: HTMLCanvasElement;
  private name: HTMLElement;
  private readout: HTMLElement;
  private power: HTMLButtonElement;
  private remove: HTMLButtonElement;
  private dragging = false;
  private hover = false;
  private range: { min: number; max: number } | null = null;    // the tempo's, held through a drag

  constructor(state: AppState, owner: Owner, key: string | null) {
    this.state = state;
    this.owner = owner;
    this.key = key;
    this.canvas = h('canvas.automation-canvas', { tabindex: '0' }) as HTMLCanvasElement;
    this.name = h('strong.auto-name');
    this.readout = h('span.muted-text');
    this.power = h('button.power', { title: 'Play this lane, or ignore it and use the setting’s own value' }) as HTMLButtonElement;
    this.power.addEventListener('click', () => {
      const l = key === null ? null : laneOf(state.song, owner, key);
      if (l) state.do({ type: 'setAutomation', id: owner, param: l.param, on: !l.on }, l.on ? 'Automation off' : 'Automation on');
    });
    this.remove = h('button.icon-button.small', { title: 'Delete this lane; the setting stays where it is now' }, '×') as HTMLButtonElement;
    this.remove.addEventListener('click', () => {
      if (key === null) state.do({ type: 'setTempoMap', points: [] }, 'Delete tempo changes');
      else if (laneOf(state.song, owner, key)) stopAutomating(state, owner, key);
      else { const { [owner ?? 0]: _, ...lanes } = state.song.view.lanes; state.history.setView({ lanes }); }
    });
    this.element = h('div.auto-row', { style: { minHeight: `${rowHeight}px` } },
      h('div.auto-side', {}, h('div.row', {}, this.power, this.name, this.remove), this.readout),
      h('div.auto-wrap', {}, this.canvas));
    fitCanvas(this.canvas, () => this.draw());
    this.bind();
  }

  private source(song: Song = this.state.song): Source {
    const s = this.state, key = this.key, owner = this.owner;
    if (key === null) {
      const points: Point[] = [{ beat: 0, value: song.tempo }, ...(song.tempoMap ?? []).map(p => ({ beat: p.beat, value: p.bpm, ...(p.glide ? { glide: true } : {}) }))];
      const lo = Math.min(...points.map(p => p.value)), hi = Math.max(...points.map(p => p.value));
      const range = this.range ?? { min: Math.max(minTempo, Math.floor((lo - 20) / 10) * 10), max: Math.min(maxTempo, Math.ceil((hi + 20) / 10) * 10) };
      return {
        id: 'tempo', name: 'Tempo', on: true, has: !!song.tempoMap?.length, points, rest: song.tempo,
        spec: { key: 'tempo', name: 'Tempo', ...range, def: 110, unit: '', format: v => `${Math.round(v * 10) / 10} BPM` },
        at: beat => tempoAt(song, beat),
        put: list => {
          const cmd = { type: 'setTempoMap' as const, points: list.map((p): TempoPoint => ({ beat: p.beat, bpm: p.value, ...(p.glide ? { glide: true } : {}) })) };
          if (s.history.inGesture) s.history.preview([cmd]); else s.do(cmd);
        },
      };
    }
    const l = laneOf(song, owner, key), flat = lanePoints(l?.points ?? []), rest = storedValue(song, owner, key);
    return {
      id: key, name: settingName(owner, key), on: l?.on ?? true, has: !!l, spec: settingSpec(owner, key), points: l?.points ?? [], rest,
      at: beat => flat.length ? laneValue(flat, beat) : rest,
      put: list => {
        const cmd = { type: 'setAutomation' as const, id: owner, param: key, points: list.map(p => ({ beat: p.beat, value: p.value, ...(p.curve ? { curve: p.curve } : {}) })), on: l?.on ?? true };
        if (s.history.inGesture) s.history.preview([cmd]); else s.do(cmd);
      },
    };
  }

  private refresh(src: Source) {
    const set = (el: HTMLElement, text: string) => { if (el.textContent !== text) el.textContent = text; };
    set(this.name, src.name);
    const now = this.key === null ? src.at(Math.max(0, this.state.playhead)) : liveSetting(this.state, this.owner, this.key);
    set(this.readout, src.points.length || this.key === null ? formatParam(src.spec, now) : `${formatParam(src.spec, src.rest)} · no points yet`);
  }

  update() {
    const src = this.source();
    this.refresh(src);
    this.canvas.setAttribute('aria-label', `${src.name} automation: click to add a point, drag to move, double-click to delete`);
    this.power.style.visibility = this.key === null ? 'hidden' : '';
    this.power.disabled = !src.has;
    this.power.setAttribute('aria-label', `${src.name} automation on`);
    this.power.setAttribute('aria-pressed', String(this.key !== null && isMoving(this.state.song, this.owner, this.key)));
    this.remove.style.visibility = this.key === null && !src.has ? 'hidden' : '';
    this.remove.setAttribute('aria-label', this.key === null ? 'Delete every tempo change' : `Delete the ${src.name} lane`);
    this.draw();
  }

  tick() { if (this.dragging) return; this.refresh(this.source()); this.draw(); }

  // ---- geometry: the arrange view's zoom and scroll ----------------------------
  private get zoom() { return this.state.song.view.zoom; }
  private get scrollBeat() { return this.state.song.view.scrollBeat; }
  private xOf(beat: number) { return (beat - this.scrollBeat) * this.zoom; }
  private beatOf(x: number) { return x / this.zoom + this.scrollBeat; }
  private yOf(spec: ParamSpec, v: number) { return pad + (1 - toUnit(spec, v)) * (this.canvas.clientHeight - pad * 2); }
  private valueOf(spec: ParamSpec, y: number) {
    const v = fromUnit(spec, 1 - (y - pad) / (this.canvas.clientHeight - pad * 2));
    return this.key === null ? Math.round(v) : +v.toPrecision(4);
  }
  private snap(beat: number, free: boolean) { return Math.max(0, free ? beat : this.state.snapBeat(beat)); }

  // The dot in the middle of a line, which bends it. None on a level or very short line.
  private bends(src: Source): { i: number; x: number; y: number }[] {
    if (this.key === null) return [];
    const out: { i: number; x: number; y: number }[] = [];
    src.points.forEach((p, i) => {
      const next = src.points[i + 1];
      if (!next || (next.beat - p.beat) * this.zoom < 26 || Math.abs(this.yOf(src.spec, p.value) - this.yOf(src.spec, next.value)) < 6) return;
      out.push({ i, x: this.xOf((p.beat + next.beat) / 2), y: this.yOf(src.spec, p.value + (next.value - p.value) * bend(0.5, p.curve ?? 0)) });
    });
    return out;
  }

  draw() {
    if (!this.canvas.isConnected) return;
    const { ctx, w, h: hgt } = context2d(this.canvas);
    ctx.clearRect(0, 0, w, hgt);
    const line = css('--line'), muted = css('--muted'), song = this.state.song;
    for (const bar of barsBetween(song, this.scrollBeat, this.beatOf(w))) {
      if (bar.length * this.zoom < 8 && bar.index % 4) continue;
      ctx.fillStyle = line;
      ctx.fillRect(Math.round(this.xOf(bar.start)), 0, 1, hgt);
    }
    // The track's regions, faintly, to draw against.
    const t = findTrack(song, this.owner);
    if (t) {
      ctx.fillStyle = trackColor(t);
      ctx.globalAlpha = 0.1;
      for (const r of t.regions) ctx.fillRect(this.xOf(r.start), 0, r.length * this.zoom, hgt);
      ctx.globalAlpha = 1;
    }
    const src = this.source(), { spec, points } = src;
    // The range's ends.
    ctx.fillStyle = muted;
    ctx.font = '11px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(formatParam(spec, spec.max), 4, pad + 4);
    ctx.fillText(formatParam(spec, spec.min), 4, hgt - pad);
    const color = src.on ? css('--carrier') : muted;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (points.length) {
      ctx.moveTo(0, this.yOf(spec, src.at(this.scrollBeat)));
      points.forEach((p, i) => {
        const x = this.xOf(p.beat), prev = points[i - 1];
        if (prev && x > 0 && this.xOf(prev.beat) < w) {
          const from = Math.max(0, this.xOf(prev.beat));
          if (this.key === null && !p.glide) ctx.lineTo(x, this.yOf(spec, prev.value));     // the tempo jumps
          else if (prev.curve || spec.curve === 'log') for (let px = from; px < x && px < w; px += 3) ctx.lineTo(px, this.yOf(spec, src.at(this.beatOf(px))));
        }
        if (x >= 0) ctx.lineTo(x, this.yOf(spec, p.value));
      });
      ctx.lineTo(Math.max(w, this.xOf(points[points.length - 1].beat)), this.yOf(spec, points[points.length - 1].value));
    } else {
      const y = this.yOf(spec, src.rest);
      ctx.setLineDash([4, 4]);
      ctx.moveTo(0, y); ctx.lineTo(w, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.fillStyle = color;
    for (const p of points) { ctx.beginPath(); ctx.arc(this.xOf(p.beat), this.yOf(spec, p.value), 4.5, 0, Math.PI * 2); ctx.fill(); }
    if (this.hover) for (const b of this.bends(src)) {
      ctx.fillStyle = css('--bg');
      ctx.beginPath(); ctx.arc(b.x, b.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    const px = this.xOf(this.state.playhead);
    if (px >= 0 && px <= w) { ctx.fillStyle = css('--ember'); ctx.fillRect(Math.round(px), 0, 2, hgt); }
  }

  private bind() {
    const s = this.state, canvas = this.canvas;
    const pos = (e: MouseEvent) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const pointAt = (src: Source, x: number, y: number) =>
      src.points.findIndex(p => Math.abs(this.xOf(p.beat) - x) < hit && Math.abs(this.yOf(src.spec, p.value) - y) < hit);
    const bendAt = (src: Source, x: number, y: number) => this.bends(src).find(b => Math.hypot(b.x - x, b.y - y) < hit) ?? null;
    canvas.addEventListener('mouseenter', () => { this.hover = true; this.draw(); });
    canvas.addEventListener('mouseleave', () => { this.hover = false; if (!this.dragging) this.draw(); });
    canvas.addEventListener('mousemove', e => {
      if (this.dragging) return;
      const src = this.source(), p = pos(e);
      canvas.style.cursor = pointAt(src, p.x, p.y) >= 0 ? 'grab' : bendAt(src, p.x, p.y) ? 'ns-resize' : '';
    });
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      canvas.focus();
      s.focus = 'other';
      const src = this.source(), p = pos(e), points = src.points;
      if (this.key === null) this.range = { min: src.spec.min, max: src.spec.max };
      let index = pointAt(src, p.x, p.y);
      const bending = index < 0 ? bendAt(src, p.x, p.y) : null;
      canvas.setPointerCapture(e.pointerId);
      this.dragging = true;
      s.history.begin(bending ? `Bend ${src.name}` : index >= 0 ? `Move ${src.name} point` : this.key === null ? 'Add tempo change' : `Automate ${src.name}`);
      let place: (m: PointerEvent) => void;
      if (bending) {
        const a = points[bending.i], b = points[bending.i + 1];
        place = m => {
          // Where the middle of the line should be, as a part of the way from one point to the other.
          const f = Math.min(0.952, Math.max(0.048, (fromUnit(src.spec, 1 - (pos(m).y - pad) / (canvas.clientHeight - pad * 2)) - a.value) / (b.value - a.value)));
          const curve = Math.abs(f - 0.5) < 0.02 ? 0 : 2 * Math.log(1 / f - 1) / 6;
          src.put(points.map((x, i) => i === bending.i ? { ...x, curve } : x));
        };
      } else {
        let current = points;
        if (index < 0) {
          const point: Point = { beat: this.snap(this.beatOf(p.x), e.shiftKey), value: this.valueOf(src.spec, p.y) };
          index = points.findIndex(x => x.beat > point.beat);
          if (index < 0) index = points.length;
          current = [...points.slice(0, index), point, ...points.slice(index)];
          src.put(current);
        }
        const grabbed = current[index], first = this.key === null && index === 0;
        place = m => {
          const q = pos(m);
          const beat = first ? 0 : Math.max(this.key === null ? 1 / 16 : 0, this.snap(this.beatOf(q.x), m.shiftKey));
          src.put(current.map(x => x === grabbed ? { ...x, beat, value: this.valueOf(src.spec, q.y) } : x));
        };
      }
      // Points are placed in beats, so after an edge scroll placing again at the same pointer is enough.
      const edge = new EdgeScroll({
        area: () => canvas.getBoundingClientRect(),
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
        canvas.removeEventListener('pointermove', move);
        this.dragging = false;
        this.range = null;
        s.history.commit();
        this.update();
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up, { once: true });
      canvas.addEventListener('pointercancel', up, { once: true });
    });
    canvas.addEventListener('dblclick', e => {
      const src = this.source(), p = pos(e);
      const i = pointAt(src, p.x, p.y), b = i < 0 ? bendAt(src, p.x, p.y) : null;
      if (i > 0 || (i === 0 && this.key !== null)) src.put(src.points.filter((_, k) => k !== i));
      else if (b) src.put(src.points.map((x, k) => k === b.i ? { ...x, curve: 0 } : x));
    });
    canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      const src = this.source(), p = pos(e), i = pointAt(src, p.x, p.y);
      if (i >= 0) { this.pointMenu(src, i, e.clientX, e.clientY); return; }
      // On a line: its shape.
      const beat = this.beatOf(p.x), k = src.points.findLastIndex(x => x.beat <= beat);
      if (this.key === null) {
        const next = src.points[k + 1];
        contextMenu(e.clientX, e.clientY, [
          { label: 'Tempo change here…', action: () => void this.type(src, this.snap(beat, false)) },
          next ? { label: next.glide ? 'Jump to the next tempo' : 'Glide to the next tempo', action: () => src.put(src.points.map((x, j) => j === k + 1 ? { ...x, glide: !x.glide } : x)) } : null,
        ].filter(x => x !== null));
        return;
      }
      const line = k >= 0 && k + 1 < src.points.length;
      const shape = (label: string, curve: number) => ({ label, disabled: !line, action: () => src.put(src.points.map((x, j) => j === k ? { ...x, curve } : x)) });
      contextMenu(e.clientX, e.clientY, [
        { label: 'Point here…', action: () => void this.type(src, this.snap(beat, false)) }, null,
        shape('Straight line', 0), shape('Slow, then fast', 0.5), shape('Fast, then slow', -0.5),
      ]);
    });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const v = s.song.view;
      if (zooms(e)) {
        const anchor = this.beatOf(pos(e).x);
        const zoom = Math.max(4, Math.min(400, v.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        s.history.setView({ zoom, scrollBeat: Math.max(0, anchor - pos(e).x / zoom) });
      } else {
        s.history.setView({ scrollBeat: Math.max(0, v.scrollBeat + (e.deltaY + e.deltaX) / v.zoom) });
      }
    }, { passive: false });
  }

  private pointMenu(src: Source, i: number, x: number, y: number) {
    const p = src.points[i], tempo = this.key === null;
    contextMenu(x, y, [
      { label: 'Type a value…', hint: formatParam(src.spec, p.value), action: () => void this.type(src, p.beat, i) },
      ...(tempo && i > 0 ? [{ label: p.glide ? 'Jump to this tempo' : 'Glide to this tempo', hint: p.glide ? 'no glide' : 'speed up or slow down', action: () => src.put(src.points.map((q, k) => k === i ? { ...q, glide: !q.glide } : q)) }] : []),
      ...(tempo ? [] : [{ label: 'Hold until the next point, then jump', disabled: i + 1 >= src.points.length, action: () => {
        const next = src.points[i + 1];
        src.put([...src.points.slice(0, i), { beat: p.beat, value: p.value }, { beat: next.beat, value: p.value }, ...src.points.slice(i + 1)]);
      } }]),
      null,
      { label: 'Delete', danger: true, disabled: tempo && i === 0, action: () => src.put(src.points.filter((_, k) => k !== i)) },
    ]);
  }

  // A point's value typed in, in the units it shows.
  private async type(src: Source, beat: number, i?: number) {
    const old = i === undefined ? src.at(beat) : src.points[i].value;
    const percent = src.spec.unit === '%';
    const text = await promptDialog(`${src.name}${percent ? ' (%)' : src.spec.unit && src.spec.unit !== ':1' ? ` (${src.spec.unit})` : this.key === null ? ' (beats per minute)' : ''}`, String(+(percent ? old * 100 : old).toPrecision(5)), 'Set');
    const v = text === null ? NaN : parseFloat(text);
    if (!Number.isFinite(v)) return;
    const value = percent ? v / 100 : v;
    // The song may have moved on while the box was open.
    const now = this.source(), near = now.points.findIndex(p => Math.abs(p.beat - beat) < 1e-6);
    if (near >= 0) now.put(now.points.map((p, k) => k === near ? { ...p, value } : p));
    else now.put([...now.points, { beat, value }].sort((a, b) => a.beat - b.beat));
  }
}
