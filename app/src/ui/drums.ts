// Drum tracks: the step grid that edits a drum region (the 808 kit's, or a
// sampler's pads), and the 808 kit's sounds.
import { h } from '../dom';
import { control, type Control } from './knob';
import { context2d, css, editInPlace, fitCanvas } from './inline';
import { EdgeScroll } from './edgescroll';
import { editorSwitch } from './editorswitch';
import { kitButton } from './kits';
import { settingControl } from './moving';
import { noteMenu } from './notetools';
import { trackColor, type AppState } from './state';
import { drumForNote, drumParts, kickPresets, kitPart, matchingPreset, presetSettings, stepRows, type DrumPreset, type StepRow } from '../audio/drums.ts';
import type { ParamSpec } from '../audio/params.ts';
import type { Note, Region, Track } from '../song/model.ts';
import { barsBetween } from '../song/tempo.ts';
import { keyNames, zooms } from '../platform.ts';

const nameWidth = 112;
const rulerHeight = 18;
const laneHeight = 48;
const laneGap = 6;
const stepChoices: [number, string][] = [[0.5, '1/8'], [0.25, '1/16'], [0.125, '1/32']];
const maxSteps = 1024;
const minCell = 12, maxCell = 48;
const autoMin = 17;             // Fit never goes smaller: a longer pattern scrolls

// ---- the step grid -------------------------------------------------------------

// Square cells, a row per drum. The wrap scrolls (its scrollbars are the real
// ones) over a spacer the size of the pattern, and the canvas stays in view
// inside it, so names, bar numbers and loudness are always on screen.
export class StepGrid {
  readonly element: HTMLElement;
  private state: AppState;
  private canvas: HTMLCanvasElement;
  private wrap: HTMLElement;
  private space: HTMLElement;
  private step = Number(localStorage.getItem('grid.step') ?? 0.25);
  private cellSize = Number(localStorage.getItem('grid.cell') ?? 0);   // px; 0: fit the panel
  private selected = 0;              // the note whose loudness the lane shows
  private shown: number | null = null;
  private heldUntil = 0;             // following the playhead waits after a scroll by hand
  private painting = false;
  private nameText: HTMLElement;
  private stepSelect: HTMLSelectElement;
  private lengthInput: HTMLInputElement;
  private swing: HTMLInputElement;
  private swingText: HTMLElement;
  private fitButton: HTMLElement;
  private hint: HTMLElement;
  private switcher: { element: HTMLElement; update: () => void };
  private kits: { element: HTMLElement; update: () => void };

  constructor(state: AppState) {
    this.state = state;
    this.canvas = h('canvas.step-grid', { tabindex: '0', 'aria-label': 'Drum steps: click a cell to add or remove a hit' }) as HTMLCanvasElement;
    this.space = h('div.grid-space', {}, this.canvas);
    this.wrap = h('div.grid-wrap', {}, this.space);
    this.nameText = h('strong.region-name');
    this.switcher = editorSwitch(state, true);
    this.kits = kitButton(state, () => this.track());
    this.stepSelect = h('select', { 'aria-label': 'Step size' }, ...stepChoices.map(([v, n]) => h('option', { value: String(v) }, n))) as HTMLSelectElement;
    this.stepSelect.value = String(this.step);
    this.stepSelect.addEventListener('change', () => {
      this.step = Number(this.stepSelect.value);
      localStorage.setItem('grid.step', String(this.step));
      this.update();
    });
    this.lengthInput = h('input.steps-input', { type: 'number', min: '1', max: String(maxSteps), 'aria-label': 'Pattern length in steps' }) as HTMLInputElement;
    this.lengthInput.addEventListener('change', () => {
      const r = this.region();
      if (!r) return;
      const steps = Math.max(1, Math.min(maxSteps, Math.round(Number(this.lengthInput.value) || 16)));
      const loopLength = steps * this.step;
      state.do({ type: 'updateRegion', id: r.id, props: { loopLength, length: Math.max(r.length, loopLength) } }, 'Pattern length');
    });
    this.swing = h('input', { type: 'range', min: '0', max: '100', 'aria-label': 'Swing' }) as HTMLInputElement;
    this.swingText = h('output.value');
    let swingGesture = 0;
    this.swing.addEventListener('pointerdown', () => { swingGesture = Math.random(); });
    this.swing.addEventListener('input', () => {
      const r = this.region();
      if (r) state.do({ type: 'updateRegion', id: r.id, props: { quantize: { swing: Number(this.swing.value) / 100, grid: this.step } } }, 'Swing', `swing:${r.id}:${swingGesture}`);
    });
    this.fitButton = h('button.small.toggle', { title: 'Size the steps to the panel. A long pattern scrolls rather than shrinking its steps too far.', onclick: () => this.setCell(this.cellSize ? 0 : this.geometry().cell) }, 'Fit');
    this.hint = h('span.hint.grid-hint');
    const toolbar = h('div.roll-toolbar', {},
      this.switcher.element,
      this.nameText,
      this.kits.element,
      h('label.tool', {}, h('span.caption', {}, 'Step'), this.stepSelect),
      h('label.tool', { title: `How many steps the pattern has before it repeats (1 to ${maxSteps})` }, h('span.caption', {}, 'Length'), this.lengthInput, h('span.muted-text', {}, 'steps')),
      h('label.tool', { title: 'Plays every second step later: 50% is straight, 66% a triplet feel, 75% the most' }, h('span.caption', {}, 'Swing'), this.swing, this.swingText),
      h('div.tool', { title: keyNames('Step size on screen. Also Ctrl+wheel; Shift+wheel scrolls sideways') }, h('span.caption', {}, 'Zoom'),
        h('button.small', { 'aria-label': 'Smaller steps', onclick: () => this.setCell(this.geometry().cell / 1.2) }, '−'),
        h('button.small', { 'aria-label': 'Bigger steps', onclick: () => this.setCell(this.geometry().cell * 1.2) }, '+'),
        this.fitButton),
      this.hint);
    this.element = h('div.grid-panel', {}, toolbar, this.wrap);
    fitCanvas(this.canvas, () => this.draw());
    new ResizeObserver(() => { this.layout(); this.draw(); }).observe(this.wrap);
    this.bind();
    state.on(() => this.update());
  }

  private region(): Region | null { return this.state.editingRegion?.region ?? null; }
  private track(): Track | null { return this.state.editingRegion?.track ?? null; }
  private steps(r: Region) { return Math.max(1, Math.ceil(r.loopLength / this.step - 1e-6)); }
  private rows(): StepRow[] {
    const e = this.state.editingRegion;
    return e ? stepRows(e.track, e.region.notes, this.state.song.samples) : [];
  }

  update() {
    const r = this.region(), t = this.track();
    if (!r || !t) return;
    if (this.shown !== r.id) { this.shown = r.id; this.wrap.scrollTo(0, 0); }
    this.switcher.update();
    this.kits.update();
    this.nameText.textContent = r.name || 'Drum pattern';
    this.hint.title = this.hint.textContent = t.kind === 'sampler' ? 'Click to add or remove hits; drag to paint. Double-click a name to change it.' : 'Click to add or remove hits; drag to paint. Click a name to hear it.';
    if (document.activeElement !== this.lengthInput) this.lengthInput.value = String(this.steps(r));
    if (document.activeElement !== this.swing) this.swing.value = String(Math.round(r.quantize.swing * 100));
    this.swingText.textContent = `${Math.round(50 + 25 * r.quantize.swing)}%`;
    this.fitButton.setAttribute('aria-pressed', String(!this.cellSize));
    this.layout();
    this.draw();
  }

  // The note on a row at a step, if any (timing as played, before swing).
  private hitAt(r: Region, row: StepRow, step: number): Note | undefined {
    return r.notes.find(n => row.notes.includes(n.pitch) && Math.round(n.start / this.step) === step);
  }

  // ---- size and scroll --------------------------------------------------------------
  private geometry() {
    const r = this.region();
    const rows = Math.max(1, this.rows().length), steps = r ? this.steps(r) : 16;
    const vw = this.wrap.clientWidth, vh = this.wrap.clientHeight;
    const around = rulerHeight + laneGap + laneHeight;
    // The whole pattern in view if its steps stay big enough to click, else as
    // tall as the panel lets them be: it scrolls sideways either way.
    const wide = (vw - nameWidth - 8) / steps, tall = (vh - around) / rows;
    const fit = Math.max(autoMin, wide >= autoMin ? Math.min(maxCell, wide, tall) : Math.min(28, tall));
    const cell = Math.floor(this.cellSize || fit);
    const width = nameWidth + steps * cell + 8, height = around + rows * cell;
    return { vw, vh, rows, steps, cell, width, height, laneTop: Math.min(rulerHeight + rows * cell + laneGap, vh - laneHeight) };
  }

  private layout() {
    if (!this.wrap.isConnected) return;
    const g = this.geometry();
    const set = (el: HTMLElement, key: 'width' | 'height', v: number) => { const px = `${v}px`; if (el.style[key] !== px) el.style[key] = px; };
    set(this.space, 'width', Math.max(g.width, g.vw));
    set(this.space, 'height', Math.max(g.height, g.vh));
    set(this.canvas, 'width', g.vw);
    set(this.canvas, 'height', g.vh);
  }

  // Sets the step size (0: fit), keeping what is at viewport x, y in place.
  private setCell(size: number, x = this.wrap.clientWidth / 2, y = rulerHeight) {
    const before = this.geometry();
    const at = (this.wrap.scrollLeft + x - nameWidth) / before.cell, row = (this.wrap.scrollTop + y - rulerHeight) / before.cell;
    this.cellSize = size ? Math.max(minCell, Math.min(maxCell, Math.round(size))) : 0;
    localStorage.setItem('grid.cell', String(this.cellSize));
    this.fitButton.setAttribute('aria-pressed', String(!this.cellSize));
    this.layout();
    const cell = this.geometry().cell;
    this.wrap.scrollLeft = at * cell + nameWidth - x;
    this.wrap.scrollTop = row * cell + rulerHeight - y;
    this.draw();
  }

  // While playing: turns the page when the playhead leaves the view.
  tick() {
    const r = this.region();
    if (r && !this.painting && performance.now() > this.heldUntil) {
      const beat = this.state.playhead - r.start;
      if (beat >= 0 && beat < r.length) {
        const g = this.geometry();
        const x = (beat % r.loopLength) / this.step * g.cell, room = g.vw - nameWidth;
        if (g.width > g.vw && (x < this.wrap.scrollLeft || x > this.wrap.scrollLeft + room - g.cell)) this.wrap.scrollLeft = Math.max(0, x - g.cell);
      }
    }
    this.draw();
  }

  // ---- drawing ----------------------------------------------------------------------
  draw() {
    const r = this.region(), t = this.track();
    if (!r || !t || !this.canvas.isConnected) return;
    const { ctx, w, h: height } = context2d(this.canvas);
    const g = this.geometry(), rows = this.rows();
    const sx = this.wrap.scrollLeft, sy = this.wrap.scrollTop;
    const ember = css('--ember'), line = css('--line'), muted = css('--muted'), panel2 = css('--panel-2'), text = css('--text'), back = css('--bg') || '#121317';
    const perBeat = Math.max(1, Math.round(1 / this.step));
    const xOf = (s: number) => nameWidth + s * g.cell - sx;
    const yOf = (i: number) => rulerHeight + i * g.cell - sy;
    const from = Math.max(0, Math.floor(sx / g.cell)), to = Math.min(g.steps, Math.ceil((sx + w - nameWidth) / g.cell));
    const current = Math.max(0, rows.findIndex(x => x.note === this.selected));
    const loud = new Map<number, number>();                    // step -> velocity, on the chosen row
    ctx.clearRect(0, 0, w, height);
    ctx.font = '12px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    // Cells.
    ctx.save();
    ctx.beginPath(); ctx.rect(nameWidth, rulerHeight, w - nameWidth, Math.max(0, g.laneTop - laneGap - rulerHeight)); ctx.clip();
    const shades = [panel2, '#1f2227'];
    for (let i = 0; i < rows.length; i++) {
      const y = yOf(i);
      if (y > g.laneTop || y + g.cell < rulerHeight) continue;
      for (let s = from; s < to; s++) {
        ctx.fillStyle = shades[Math.floor(s / perBeat) % 2];
        ctx.fillRect(xOf(s) + 1, y + 1, g.cell - 2, g.cell - 2);
      }
    }
    const rowOf = new Map<number, number>();
    rows.forEach((x, i) => { for (const n of x.notes) rowOf.set(n, i); });
    for (const n of r.notes) {
      const i = rowOf.get(n.pitch), s = Math.round(n.start / this.step);
      if (i === undefined || s < 0 || s >= g.steps) continue;
      if (i === current) loud.set(s, n.velocity);
      if (s < from || s >= to) continue;
      ctx.globalAlpha = 0.35 + 0.65 * n.velocity / 127;
      ctx.fillStyle = ember;
      ctx.beginPath(); ctx.roundRect(xOf(s) + 2, yOf(i) + 2, g.cell - 4, g.cell - 4, 2); ctx.fill();
      // How often it plays, as a line along its foot; its repeats, as cuts.
      ctx.globalAlpha = 1;
      if (n.chance !== undefined) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(xOf(s) + 3, yOf(i) + g.cell - 6, g.cell - 6, 3); ctx.fillStyle = '#ffffff'; ctx.fillRect(xOf(s) + 3, yOf(i) + g.cell - 6, (g.cell - 6) * n.chance, 3); }
      if (n.ratchet) { ctx.fillStyle = back; for (let k = 1; k < n.ratchet; k++) ctx.fillRect(xOf(s) + 2 + (g.cell - 4) * k / n.ratchet - 0.5, yOf(i) + 2, 1, g.cell - 4); }
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    // Loudness of the chosen row.
    ctx.save();
    ctx.beginPath(); ctx.rect(nameWidth, g.laneTop, w - nameWidth, laneHeight); ctx.clip();
    for (let s = from; s < to; s++) {
      ctx.fillStyle = panel2;
      ctx.fillRect(xOf(s) + 1, g.laneTop, g.cell - 2, laneHeight);
      const v = loud.get(s);
      if (v === undefined) continue;
      const bar = (laneHeight - 4) * v / 127;
      ctx.fillStyle = ember;
      ctx.fillRect(xOf(s) + 3, g.laneTop + laneHeight - 2 - bar, g.cell - 6, bar);
    }
    ctx.restore();

    // Beats, bars and their numbers in the song.
    ctx.save();
    ctx.beginPath(); ctx.rect(nameWidth, 0, w - nameWidth, height); ctx.clip();
    ctx.font = '10px "Segoe UI", system-ui, sans-serif';
    for (const bar of barsBetween(this.state.song, r.start + from * this.step, r.start + to * this.step + 1e-6)) {
      for (let b = 0; b < bar.length - 1e-6; b += bar.count) {
        const s = (bar.start + b - r.start) / this.step, first = b === 0, x = Math.round(xOf(s));
        if (s < -1e-6 || s > to + 1e-6) continue;
        ctx.fillStyle = first ? '#565b66' : line;
        ctx.fillRect(x, first ? 4 : rulerHeight - 5, 1, g.laneTop - laneGap - (first ? 4 : rulerHeight - 5));
        if (s >= g.steps - 1e-6) continue;
        if (first) { ctx.fillStyle = text; ctx.fillText(String(bar.index + 1), x + 4, 9); }
        else if (bar.count / this.step * g.cell >= 34) { ctx.fillStyle = muted; ctx.fillText(`${bar.index + 1}.${Math.round(b / bar.count) + 1}`, x + 4, 9); }
      }
    }
    ctx.restore();

    // Names, over whatever scrolled under them.
    ctx.fillStyle = back;
    ctx.fillRect(0, 0, nameWidth, height);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, rulerHeight, nameWidth - 8, Math.max(0, g.laneTop - laneGap - rulerHeight)); ctx.clip();
    ctx.font = `${g.cell < 16 ? 10 : 12}px "Segoe UI", system-ui, sans-serif`;
    const stripe = trackColor(t);
    rows.forEach((row, i) => {
      const y = yOf(i), on = i === current;
      if (on) { ctx.fillStyle = 'rgba(255,138,61,0.14)'; ctx.fillRect(0, y, nameWidth - 8, g.cell); ctx.fillStyle = stripe; ctx.fillRect(0, y + 1, 3, g.cell - 2); }
      ctx.fillStyle = on ? text : muted;
      ctx.fillText(clip(ctx, row.name, nameWidth - 20), 9, y + g.cell / 2 + 0.5);
    });
    ctx.restore();
    ctx.fillStyle = muted;
    ctx.font = '11px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(clip(ctx, rows[current]?.name ?? '', nameWidth - 16), 9, g.laneTop + laneHeight / 2 - 7);
    ctx.fillText('loudness', 9, g.laneTop + laneHeight / 2 + 7);

    // Playhead, folded into the pattern.
    const beat = this.state.playhead - r.start;
    if (beat >= 0 && beat < r.length) {
      const x = Math.round(nameWidth + (beat % r.loopLength) / this.step * g.cell - sx);
      if (x >= nameWidth) { ctx.fillStyle = ember; ctx.fillRect(x, 0, 2, g.laneTop + laneHeight); }
    }
  }

  // ---- mouse ------------------------------------------------------------------------
  private at(e: MouseEvent) {
    const b = this.canvas.getBoundingClientRect(), g = this.geometry();
    const x = e.clientX - b.left, y = e.clientY - b.top;
    const step = Math.floor((x - nameWidth + this.wrap.scrollLeft) / g.cell), row = Math.floor((y - rulerHeight + this.wrap.scrollTop) / g.cell);
    const kind = y >= g.laneTop ? 'lane' : y >= g.laneTop - laneGap ? 'gap' : y < rulerHeight ? 'ruler' : x < nameWidth ? 'name' : 'cell';
    return { x, y, step, row, kind, g };
  }

  private bind() {
    const s = this.state, c = this.canvas;
    const setCell = (row: StepRow | undefined, step: number, on: boolean) => {
      const r = this.region(), t = this.track();
      if (!r || !t || !row || step < 0 || step >= this.steps(r)) return;
      const hit = this.hitAt(r, row, step);
      if (on && !hit) {
        s.do({ type: 'addNotes', regionId: r.id, notes: [{ pitch: row.note, start: step * this.step, length: this.step, velocity: 100 }] });
        if (!s.engine.playing) s.engine.noteOn(t.id, row.note, 100);
      }
      if (!on && hit) s.do({ type: 'removeNotes', regionId: r.id, ids: [hit.id] });
    };
    const setLoudness = (row: StepRow | undefined, step: number, y: number, laneTop: number) => {
      const r = this.region();
      const hit = r && row && this.hitAt(r, row, step);
      if (!r || !hit) return;
      const v = Math.round(Math.max(1, Math.min(127, (laneTop + laneHeight - y) / laneHeight * 127)));
      if (v !== hit.velocity) s.do({ type: 'updateNotes', regionId: r.id, changes: [{ id: hit.id, velocity: v }] });
    };

    let move: ((e: PointerEvent) => void) | null = null;
    const edge = new EdgeScroll({
      area: () => { const b = c.getBoundingClientRect(); return new DOMRect(b.left + nameWidth, b.top + rulerHeight, b.width - nameWidth, Math.max(1, this.geometry().laneTop - laneGap - rulerHeight)); },
      scrollBy: (dx, dy) => { const w = this.wrap, x = w.scrollLeft, y = w.scrollTop; w.scrollLeft += dx; w.scrollTop += dy; return { dx: w.scrollLeft - x, dy: w.scrollTop - y }; },
      scrolled: (_dx, _dy, last) => { move?.(last); this.draw(); },
      vertical: true,
    });
    const finish = () => {
      if (!move) return;
      move = null;
      this.painting = false;
      edge.stop();
      s.history.commit();
    };

    c.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      c.focus();
      s.focus = 'other';
      const p = this.at(e), rows = this.rows(), r = this.region(), t = this.track();
      if (!r || !t) return;
      if (p.kind === 'ruler') {
        if (p.x >= nameWidth) s.setPlayhead(r.start + Math.max(0, Math.min(this.steps(r), p.step)) * this.step);
        return;
      }
      if (p.kind === 'name') {
        const row = rows[p.row];
        if (!row) return;
        this.selected = row.note;
        s.engine.noteOn(t.id, row.note, 110);
        this.draw();
        return;
      }
      if (p.kind === 'gap' || p.x < nameWidth) return;
      c.setPointerCapture(e.pointerId);
      if (p.kind === 'lane') {
        const row = rows.find(x => x.note === this.selected) ?? rows[0];
        s.history.begin('Drum loudness');
        setLoudness(row, p.step, p.y, p.g.laneTop);
        move = m => { const q = this.at(m); setLoudness(row, q.step, q.y, q.g.laneTop); };
      } else {
        const first = rows[p.row];
        if (!first) return;
        s.history.begin('Edit steps');
        const on = !this.hitAt(r, first, p.step);
        this.selected = first.note;
        setCell(first, p.step, on);
        let last = { step: p.step, row: p.row };
        // Every cell between the last and this one, so a quick drag leaves no gaps.
        move = m => {
          const q = this.at(m);
          const now = { step: q.step, row: Math.max(0, Math.min(rows.length - 1, q.row)) };
          const n = Math.max(Math.abs(now.step - last.step), Math.abs(now.row - last.row));
          for (let k = 1; k <= n; k++) setCell(rows[Math.round(last.row + (now.row - last.row) * k / n)], Math.round(last.step + (now.step - last.step) * k / n), on);
          last = now;
        };
      }
      this.painting = true;
    });
    c.addEventListener('pointermove', e => {
      if (move) { move(e); edge.track(e); return; }
      const p = this.at(e);
      c.title = p.kind === 'name' && this.rows()[p.row] ? `${this.rows()[p.row].name}${this.track()?.kind === 'sampler' ? ': double-click to rename' : ''}` : '';
    });
    c.addEventListener('pointerup', finish);
    c.addEventListener('pointercancel', finish);
    c.addEventListener('contextmenu', e => {
      e.preventDefault();
      const p = this.at(e), r = this.region(), row = this.rows()[p.row];
      const hit = p.kind === 'cell' && r && row ? this.hitAt(r, row, p.step) : null;
      if (!r || !hit) return;
      noteMenu(s, [{ region: r, notes: [hit] }], e.clientX, e.clientY);
    });
    c.addEventListener('dblclick', e => {
      const p = this.at(e), t = this.track(), row = this.rows()[p.row];
      if (p.kind !== 'name' || t?.kind !== 'sampler' || row?.pad === undefined) return;
      const b = c.getBoundingClientRect(), pad = row.pad;
      const slice = t.sampler?.slices[pad];
      if (!slice) return;
      editInPlace(new DOMRect(b.left, b.top + rulerHeight + p.row * p.g.cell - this.wrap.scrollTop, nameWidth, p.g.cell), row.name, name => {
        if (name === null || name.trim() === row.name) return;
        const slices = [...(s.song.tracks.find(x => x.id === t.id)?.sampler?.slices ?? [])];
        slices[pad] = { ...slices[pad], name: name.trim() || undefined };
        s.do({ type: 'setSampler', id: t.id, values: { slices } }, 'Name pad');
      });
    });
    this.wrap.addEventListener('scroll', () => this.draw());
    this.wrap.addEventListener('pointerdown', () => { this.heldUntil = performance.now() + 3000; });
    this.wrap.addEventListener('wheel', e => {
      this.heldUntil = performance.now() + 3000;
      if (zooms(e)) {
        e.preventDefault();
        const b = c.getBoundingClientRect();
        const cell = this.geometry().cell, next = cell * Math.exp(-e.deltaY * 0.0025);
        this.setCell(Math.abs(next - cell) < 1 ? cell + (e.deltaY < 0 ? 1 : -1) : next, Math.max(nameWidth, e.clientX - b.left), e.clientY - b.top);
      } else if (!e.shiftKey && !e.deltaX && this.wrap.scrollHeight <= this.wrap.clientHeight) {
        // Nothing to scroll up or down: the wheel goes along the pattern.
        e.preventDefault();
        this.wrap.scrollLeft += e.deltaY;
      }
    }, { passive: false });
  }
}

// Text cut to a width, with an ellipsis.
function clip(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let n = text.length;
  while (n > 1 && ctx.measureText(`${text.slice(0, n)}…`).width > width) n--;
  return `${text.slice(0, n)}…`;
}

// ---- the kit ---------------------------------------------------------------------

export class KitPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private shownFor = '';
  private controls: Control[] = [];
  private presetPickers: (() => void)[] = [];

  constructor(state: AppState) {
    this.state = state;
    this.element = h('div.kit-panel');
    state.on(() => this.update());
  }

  private build(t: Track) {
    const s = this.state, info = s.engine.info;
    this.controls = [];
    this.presetPickers = [];
    const columns: HTMLElement[] = [];
    const parts = [...drumParts.map(d => ({ part: d.part, name: d.name, note: d.note as number | null })), { part: kitPart, name: 'Whole kit', note: null }];
    for (const p of parts) {
      const sw = info.switchOf(p.part);
      const knobs: HTMLElement[] = [];
      for (const d of info.drumParams[p.part]) {
        if (d.name === 'Dly') continue;     // the kit's own delay bus is not wired here; use the track's delay
        const key = `${p.part}.${d.index}`;
        const spec: ParamSpec = {
          key, name: d.name === 'Rev' ? 'Reverb' : d.name, min: 0, max: d.max, def: d.def, unit: '',
          integer: true, ...(d.options ? { options: d.options } : {}),
        };
        const c = settingControl(s, t.id, `kit.${key}`, {
          spec, size: 32,
          store: d !== sw ? undefined : value => {
            // A different sound starts from its own settings.
            const values: Record<string, number | null> = { [key]: value };
            for (const other of info.drumParams[p.part]) if (other !== sw) values[`${p.part}.${other.index}`] = null;
            s.do({ type: 'setDrum', id: t.id, values }, `${p.name}: ${d.options?.[value] ?? value}`);
          },
        });
        this.controls.push(c);
        knobs.push(c.element);
      }
      const play = p.note === null ? null : h('button.small.quiet', { title: `Play the ${p.name.toLowerCase()}`, 'aria-label': `Play ${p.name}` }, '▶');
      play?.addEventListener('click', () => s.engine.noteOn(t.id, p.note!, 110));
      const presets = p.part === 0 ? this.presetPicker(t, p.part, p.name, p.note!, kickPresets) : null;
      columns.push(h('div.kit-part', {}, h('div.kit-part-head', {}, play, h('strong', {}, p.name)), presets, h('div.kit-knobs', {}, ...knobs)));
    }
    const kits = kitButton(s, () => s.song.tracks.find(x => x.id === t.id) ?? null);
    kits.update();
    this.element.replaceChildren(
      h('div.fx-head', {},
        h('div', {}, h('div.kicker', {}, `Track “${t.name}” · FM-1 808 drums (MIT, from DaisySP and Plaits)`), h('h1', {}, '808 Kit')),
        h('div.row', {}, kits.element, h('button.quiet', { onclick: () => s.do({ type: 'setDrum', id: t.id, values: Object.fromEntries(Object.keys(t.kit).map(k => [k, null])) }, 'Reset kit') }, 'Reset kit'))),
      h('div.kit-parts', {}, ...columns),
      h('p.hint', {}, 'Keys play drums from C2 (kick) up, as on General MIDI drum maps.'));
  }

  // A dropdown of presets for one drum. It shows the preset the knobs match, or Custom.
  private presetPicker(t: Track, part: number, name: string, note: number, presets: DrumPreset[]): HTMLElement {
    const s = this.state, info = s.engine.info;
    const select = h('select.kit-preset', { title: `${name} presets`, 'aria-label': `${name} preset` },
      h('option', { value: '' }, 'Custom'),
      ...presets.map((p, i) => h('option', { value: String(i), title: p.hint }, p.name))) as HTMLSelectElement;
    const kit = () => s.song.tracks.find(x => x.id === t.id)?.kit ?? {};
    select.addEventListener('change', () => {
      const preset = presets[Number(select.value)];
      if (!preset) return;
      s.do({ type: 'setDrum', id: t.id, values: presetSettings(part, preset, i => info.drumDefault(part, 0, i)) }, `${name}: ${preset.name}`);
      if (!s.engine.playing) s.engine.noteOn(t.id, note, 110);
    });
    this.presetPickers.push(() => {
      const k = kit();
      const match = matchingPreset(presets, i => info.drumValue(k, part, i));
      select.value = match ? String(presets.indexOf(match)) : '';
      select.title = match ? match.hint : `${name} presets`;
    });
    return h('label.kit-preset-row', {}, h('span', {}, 'Preset'), select);
  }

  update() {
    const t = this.state.selectedTrack;
    if (!t || t.kind !== 'drums') return;
    const key = `${t.id}`;
    if (key !== this.shownFor || !this.element.isConnected && !this.element.childElementCount) { this.shownFor = key; this.build(t); }
    for (const c of this.controls) c.update();
    for (const p of this.presetPickers) p();
  }
  tick() { if (this.state.selectedTrack?.automation.some(l => l.param.startsWith('kit.'))) for (const c of this.controls) c.update(); }
}

export { drumForNote };
