// Drum tracks: the step grid that edits a drum region, and the kit's sounds.
import { h } from '../dom';
import { control, type Control } from './knob';
import { context2d, css, fitCanvas } from './inline';
import type { AppState } from './state';
import { drumForNote, drumParts, drumRows, kickPresets, kitPart, matchingPreset, presetSettings, type DrumPart, type DrumPreset } from '../audio/drums.ts';
import type { ParamSpec } from '../audio/params.ts';
import type { Note, Region, Track } from '../song/model.ts';

const labelWidth = 104;
const laneHeight = 64;
const stepChoices: [number, string][] = [[0.5, '1/8'], [0.25, '1/16'], [0.125, '1/32']];

// ---- the step grid -------------------------------------------------------------

export class StepGrid {
  readonly element: HTMLElement;
  private state: AppState;
  private canvas: HTMLCanvasElement;
  private redraw: () => void;
  private step = Number(localStorage.getItem('grid.step') ?? 0.25);
  private row = 0;                   // drumRows index whose loudness the lane shows
  private nameText: HTMLElement;
  private stepSelect: HTMLSelectElement;
  private lengthInput: HTMLInputElement;
  private swing: HTMLInputElement;
  private swingText: HTMLElement;
  private paint: { on: boolean; rows: Set<number> } | null = null;

  constructor(state: AppState) {
    this.state = state;
    this.canvas = h('canvas.step-grid', { tabindex: '0', 'aria-label': 'Drum steps: click a cell to add or remove a hit' }) as HTMLCanvasElement;
    this.nameText = h('strong.region-name');
    this.stepSelect = h('select', { 'aria-label': 'Step size' }, ...stepChoices.map(([v, n]) => h('option', { value: String(v) }, n))) as HTMLSelectElement;
    this.stepSelect.value = String(this.step);
    this.stepSelect.addEventListener('change', () => {
      this.step = Number(this.stepSelect.value);
      localStorage.setItem('grid.step', String(this.step));
      this.update();
    });
    this.lengthInput = h('input.steps-input', { type: 'number', min: '1', max: '64', 'aria-label': 'Pattern length in steps' }) as HTMLInputElement;
    this.lengthInput.addEventListener('change', () => {
      const r = this.region();
      if (!r) return;
      const steps = Math.max(1, Math.min(64, Math.round(Number(this.lengthInput.value) || 16)));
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
    const toolbar = h('div.roll-toolbar', {},
      this.nameText,
      h('label.tool', {}, h('span.caption', {}, 'Step'), this.stepSelect),
      h('label.tool', { title: 'How many steps the pattern has before it repeats (1 to 64)' }, h('span.caption', {}, 'Length'), this.lengthInput, h('span.muted-text', {}, 'steps')),
      h('label.tool', { title: 'Plays every second step later: 50% is straight, 66% a triplet feel, 75% the most' }, h('span.caption', {}, 'Swing'), this.swing, this.swingText),
      h('span.grow'),
      h('span.hint', {}, 'Click to add or remove hits; drag to paint. Click a drum’s name to hear it and edit its loudness below.'));
    this.element = h('div.grid-panel', {}, toolbar, h('div.grid-wrap', {}, this.canvas));
    this.redraw = fitCanvas(this.canvas, () => this.draw());
    this.bind();
    state.on(() => this.update());
  }

  private region(): Region | null { return this.state.editingRegion?.region ?? null; }
  private track(): Track | null { return this.state.editingRegion?.track ?? null; }
  private steps(r: Region) { return Math.max(1, Math.round(r.loopLength / this.step)); }

  update() {
    const r = this.region();
    if (!r) return;
    this.nameText.textContent = r.name || 'Drum pattern';
    if (document.activeElement !== this.lengthInput) this.lengthInput.value = String(this.steps(r));
    if (document.activeElement !== this.swing) this.swing.value = String(Math.round(r.quantize.swing * 100));
    this.swingText.textContent = `${Math.round(50 + 25 * r.quantize.swing)}%`;
    this.draw();
  }

  // The note on drum row at step, if any (timing as played, before swing).
  private hitAt(r: Region, part: DrumPart, step: number): Note | undefined {
    const at = step * this.step;
    return r.notes.find(n => part.notes.includes(n.pitch) && Math.abs(n.start - at) < this.step / 2);
  }

  private geometry() {
    const w = this.canvas.clientWidth, hgt = this.canvas.clientHeight;
    const r = this.region();
    const steps = r ? this.steps(r) : 16;
    const rowH = Math.max(14, Math.min(26, (hgt - laneHeight - 8) / drumRows.length));
    const cellW = Math.max(10, (w - labelWidth - 8) / steps);
    return { w, hgt, steps, rowH, cellW, laneTop: rowH * drumRows.length + 8 };
  }

  draw() {
    const r = this.region();
    if (!r || !this.canvas.isConnected) return;
    const { ctx, w, h: hgt } = context2d(this.canvas);
    const g = this.geometry();
    ctx.clearRect(0, 0, w, hgt);
    ctx.font = '12px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const ember = css('--ember'), line = css('--line'), muted = css('--muted'), panel2 = css('--panel-2'), text = css('--text');
    const perBeat = Math.round(1 / this.step);
    drumRows.forEach((part, i) => {
      const y = i * g.rowH;
      ctx.fillStyle = i === this.row ? 'rgba(255,138,61,0.12)' : 'transparent';
      ctx.fillRect(0, y, labelWidth - 6, g.rowH);
      ctx.fillStyle = i === this.row ? text : muted;
      ctx.fillText(part.name, 8, y + g.rowH / 2);
      for (let s = 0; s < g.steps; s++) {
        const x = labelWidth + s * g.cellW;
        const beat = Math.floor(s / perBeat);
        ctx.fillStyle = beat % 2 ? '#1f2227' : panel2;
        ctx.fillRect(x + 1, y + 1, g.cellW - 2, g.rowH - 2);
        const hit = this.hitAt(r, part, s);
        if (hit) {
          ctx.globalAlpha = 0.35 + 0.65 * hit.velocity / 127;
          ctx.fillStyle = ember;
          ctx.fillRect(x + 2, y + 2, g.cellW - 4, g.rowH - 4);
          ctx.globalAlpha = 1;
        }
      }
    });
    // Beat lines.
    ctx.strokeStyle = line;
    for (let s = 0; s <= g.steps; s += perBeat) {
      const x = Math.round(labelWidth + s * g.cellW) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, g.laneTop - 8); ctx.stroke();
    }
    // Loudness of the chosen row.
    const part = drumRows[this.row];
    ctx.fillStyle = muted;
    ctx.fillText(`${part.name} loudness`, 8, g.laneTop + laneHeight / 2);
    for (let s = 0; s < g.steps; s++) {
      const hit = this.hitAt(r, part, s);
      const x = labelWidth + s * g.cellW;
      ctx.fillStyle = panel2;
      ctx.fillRect(x + 1, g.laneTop, g.cellW - 2, laneHeight);
      if (hit) {
        const bh = (laneHeight - 4) * hit.velocity / 127;
        ctx.fillStyle = ember;
        ctx.fillRect(x + 3, g.laneTop + laneHeight - 2 - bh, g.cellW - 6, bh);
      }
    }
    // Playhead, folded into the pattern.
    const beat = this.state.playhead - r.start;
    if (beat >= 0 && beat < r.length) {
      const x = labelWidth + (beat % r.loopLength) / this.step * g.cellW;
      ctx.fillStyle = ember;
      ctx.fillRect(Math.round(x), 0, 2, g.laneTop + laneHeight);
    }
  }

  private cellAt(x: number, y: number) {
    const g = this.geometry();
    const step = Math.floor((x - labelWidth) / g.cellW);
    if (x < labelWidth) return { kind: 'label' as const, row: Math.floor(y / g.rowH), step: -1, g };
    if (y >= g.laneTop) return { kind: 'lane' as const, row: this.row, step, g };
    return { kind: 'cell' as const, row: Math.floor(y / g.rowH), step, g };
  }

  private bind() {
    const s = this.state;
    const pos = (e: PointerEvent) => { const b = this.canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const setCell = (row: number, step: number, on: boolean) => {
      const r = this.region();
      if (!r || row < 0 || row >= drumRows.length || step < 0 || step >= this.steps(r)) return;
      const part = drumRows[row];
      const hit = this.hitAt(r, part, step);
      if (on && !hit) {
        s.do({ type: 'addNotes', regionId: r.id, notes: [{ pitch: part.note, start: step * this.step, length: this.step, velocity: 100 }] });
        const t = this.track();
        if (t && !s.engine.playing) s.engine.noteOn(t.id, part.note, 100);
      }
      if (!on && hit) s.do({ type: 'removeNotes', regionId: r.id, ids: [hit.id] });
    };
    const setLoudness = (step: number, y: number, laneTop: number) => {
      const r = this.region();
      if (!r) return;
      const hit = this.hitAt(r, drumRows[this.row], step);
      if (!hit) return;
      const v = Math.round(Math.max(1, Math.min(127, (laneTop + laneHeight - y) / laneHeight * 127)));
      if (v !== hit.velocity) s.do({ type: 'updateNotes', regionId: r.id, changes: [{ id: hit.id, velocity: v }] });
    };
    this.canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      this.canvas.focus();
      s.focus = 'roll';
      const p = pos(e);
      const at = this.cellAt(p.x, p.y);
      if (at.kind === 'label') {
        if (at.row >= 0 && at.row < drumRows.length) {
          this.row = at.row;
          const t = this.track();
          if (t) s.engine.noteOn(t.id, drumRows[at.row].note, 110);
          this.draw();
        }
        return;
      }
      const r = this.region();
      if (!r) return;
      this.canvas.setPointerCapture(e.pointerId);
      s.history.begin(at.kind === 'lane' ? 'Drum loudness' : 'Edit steps');
      if (at.kind === 'lane') {
        setLoudness(at.step, p.y, at.g.laneTop);
        const move = (m: PointerEvent) => { const q = pos(m); const c = this.cellAt(q.x, at.g.laneTop + 1); setLoudness(c.step, q.y, at.g.laneTop); };
        const up = () => { this.canvas.removeEventListener('pointermove', move); s.history.commit(); };
        this.canvas.addEventListener('pointermove', move);
        this.canvas.addEventListener('pointerup', up, { once: true });
        return;
      }
      const on = !this.hitAt(r, drumRows[at.row], at.step);
      this.paint = { on, rows: new Set([at.row]) };
      setCell(at.row, at.step, on);
      const move = (m: PointerEvent) => { const q = pos(m); const c = this.cellAt(q.x, q.y); if (c.kind === 'cell') setCell(c.row, c.step, on); };
      const up = () => { this.canvas.removeEventListener('pointermove', move); this.paint = null; s.history.commit(); };
      this.canvas.addEventListener('pointermove', move);
      this.canvas.addEventListener('pointerup', up, { once: true });
    });
  }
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
        const c = control({
          spec, size: 32,
          get: () => { const now = s.song.tracks.find(x => x.id === t.id); return now ? info.drumValue(now.kit, p.part, d.index) : d.def; },
          set: (value, gesture) => {
            if (d === sw) {
              // A different sound starts from its own settings.
              const values: Record<string, number | null> = { [key]: value };
              for (const other of info.drumParams[p.part]) if (other !== sw) values[`${p.part}.${other.index}`] = null;
              s.do({ type: 'setDrum', id: t.id, values }, `${p.name}: ${d.options?.[value] ?? value}`);
            } else {
              s.do({ type: 'setDrum', id: t.id, values: { [key]: value } }, `${p.name} ${spec.name}`, `drum:${t.id}:${key}:${gesture}`);
            }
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
    this.element.replaceChildren(
      h('div.fx-head', {},
        h('div', {}, h('div.kicker', {}, `Track “${t.name}” · FM-1 808 drums (MIT, from DaisySP and Plaits)`), h('h1', {}, '808 Kit')),
        h('button.quiet', { onclick: () => s.do({ type: 'setDrum', id: t.id, values: Object.fromEntries(Object.keys(t.kit).map(k => [k, null])) }, 'Reset kit') }, 'Reset kit')),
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
}

export { drumForNote };
