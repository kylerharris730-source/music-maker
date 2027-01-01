// The piano roll: edit the notes of one region, with a lane below for
// velocity, mod wheel, pitch bend or sustain pedal.
import { h } from '../dom';
import { contextMenu, context2d, editInPlace, fitCanvas, snapSwitch } from './inline';
import { EdgeScroll } from './edgescroll';
import { editorSwitch } from './editorswitch';
import { canStep, stepRows } from '../audio/drums.ts';
import { editable, noteMenu, toolsMenu, type Picked } from './notetools';
import { regionColor, trackColor, type AppState } from './state';
import { regionNotesInSong, type Command, type NoteInput } from '../song/commands.ts';
import { chordsByBar, nameChord } from '../song/analysis.ts';
import { findRegion, quantized, type ControlKind, type Note, type Region, type Song, type Track } from '../song/model.ts';
import { barAt, barsBetween } from '../song/tempo.ts';
import { keyNames, zooms } from '../platform.ts';

const keysWidth = 54;
const barStrip = 22;
const rulerHeight = barStrip + 15;     // bar numbers, and the song's chords under them
const tallestLane = 78, shortestLane = 42;     // the strip under the notes: a fifth of the panel, within these
const rowHeights = [7, 9, 11, 13, 16, 20, 25];   // vertical zoom steps, px per semitone
const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(p % 12);

const scales: Record<string, number[]> = {
  Major: [0, 2, 4, 5, 7, 9, 11],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  'Major pentatonic': [0, 2, 4, 7, 9],
  'Minor pentatonic': [0, 3, 5, 7, 10],
  Blues: [0, 3, 5, 6, 7, 10],
  'Harmonic minor': [0, 2, 3, 5, 7, 8, 11],
};

const grids: [string, number][] = [
  ['Bar', -1], ['1/2', 2], ['1/4', 1], ['1/8', 0.5], ['1/16', 0.25], ['1/32', 0.125], ['1/8 triplet', 1 / 3], ['1/16 triplet', 1 / 6],
];

type NoteLane = 'velocity' | 'chance';
type Lane = NoteLane | ControlKind;
const laneNames: Record<Lane, string> = { velocity: 'Velocity', chance: 'Chance', mod: 'Vibrato', bend: 'Bend', sustain: 'Pedal' };
type Drag =
  | { kind: 'move'; ids: number[]; x0: number; y0: number; anchor: number; copy: boolean; moved: boolean; lastPitch: number }
  | { kind: 'resize'; ids: number[]; x0: number; anchor: number }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: Set<number> }
  | { kind: 'velocity'; lane: NoteLane; changes: Map<number, number> }
  | { kind: 'draw'; lane: ControlKind; points: Map<number, number>; lastX: number; lastY: number }
  | { kind: 'key'; pitch: number }
  | { kind: 'playhead' };

const prefs = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(`roll.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k: string, v: unknown) { localStorage.setItem(`roll.${k}`, JSON.stringify(v)); },
};

export class PianoRoll {
  readonly element: HTMLElement;
  private state: AppState;
  private canvas: HTMLCanvasElement;
  private toolbar: HTMLElement;
  private empty: HTMLElement;
  private drag: Drag | null = null;
  private scrollBeat = 0;
  private topPitch = 84;
  private regionShown: string | null = null;
  private lane: Lane = prefs.get('lane', 'velocity');
  private snapSetting: number = prefs.get('snap', 0.25);
  private rowHeight: number = rowHeights.includes(prefs.get('rowHeight', 13)) ? prefs.get('rowHeight', 13) : 13;
  private scaleRoot: number = prefs.get('scaleRoot', 0);
  private scaleName: string = prefs.get('scale', 'Off');
  private scaleLock: boolean = prefs.get('scaleLock', false);
  private lastLength = 1;
  private lastVelocity = 100;
  private clipboard: NoteInput[] = [];      // starts in song beats
  private ghostNotes = new WeakMap<Region, { start: number; end: number; pitch: number }[]>();
  private chords: { tracks: Song['tracks']; signatures: unknown; names: string[] } | null = null;
  private redraw: () => void;
  private controls = {} as Record<string, HTMLElement>;
  private snapSwitch!: ReturnType<typeof snapSwitch>;
  private switcher: { element: HTMLElement; update: () => void };

  constructor(state: AppState) {
    this.state = state;
    this.canvas = h('canvas.roll', { tabindex: '0', 'aria-label': 'Piano roll' }) as HTMLCanvasElement;
    this.toolbar = h('div.roll-toolbar');
    this.switcher = editorSwitch(state, false);
    this.empty = h('div.roll-empty', {}, 'Double-click a region to edit its notes, or double-click an empty part of a track to make one.');
    this.element = h('div.roll-panel', {}, this.toolbar, h('div.roll-canvas-wrap', {}, this.canvas, this.empty));
    this.buildToolbar();
    this.redraw = fitCanvas(this.canvas, () => this.draw());
    this.bind();
    this.canvas.addEventListener('focus', () => { state.focus = 'roll'; });
    state.on(why => {
      if (why !== 'transport' || state.engine.playing) this.refresh();
      else this.draw();
    });
    this.refresh();
  }

  // ---- data ------------------------------------------------------------------
  private get region(): Region | null { return this.state.editingRegion?.region ?? null; }
  // Every region edited here: the open one first, then those selected along with it.
  private get regions(): Region[] { return editable(this.state); }
  private get zoom() { return this.state.song.view.rollZoom; }
  private get laneHeight() { return Math.max(shortestLane, Math.min(tallestLane, Math.round(this.canvas.clientHeight * 0.2))); }
  private get rows() { return Math.max(1, (this.canvas.clientHeight - rulerHeight - this.laneHeight) / this.rowHeight); }
  private xOf(beat: number) { return keysWidth + (beat - this.scrollBeat) * this.zoom; }
  private beatOf(x: number) { return (x - keysWidth) / this.zoom + this.scrollBeat; }
  private yOf(pitch: number) { return rulerHeight + (this.topPitch - pitch) * this.rowHeight; }
  private pitchAt(y: number) { return Math.round(this.topPitch - (y - rulerHeight) / this.rowHeight + 0.5); }
  private get gridTop() { return rulerHeight; }
  private get gridBottom() { return this.canvas.clientHeight - this.laneHeight; }

  private snapStep(): number {
    if (this.snapSetting === -1) return barAt(this.state.song, this.region?.start ?? 0).length;
    return this.snapSetting;
  }
  // A beat of region r to the lines of the grid, which start again at every bar.
  private snap(r: Region, beat: number, free = false, floor = false) {
    if (free || !this.state.snapping) return beat;
    const at = r.start + beat, bar = barAt(this.state.song, Math.max(0, at));
    const g = this.snapSetting === -1 ? bar.length : this.snapSetting, x = (at - bar.start) / g;
    const to = (floor ? Math.floor(x + 1e-9) : Math.round(x)) * g;
    return bar.start + Math.min(bar.length, to) - r.start;
  }
  // With the scale locked, new and moved notes land on its nearest note,
  // leaning the way they were moving (dir) on a tie.
  private toScale(pitch: number, dir = 1) {
    if (!this.scaleLock || !scales[this.scaleName]) return pitch;
    for (let k = 0; k < 12; k++) {
      const a = pitch + k * Math.sign(dir || 1), b = pitch - k * Math.sign(dir || 1);
      if (a >= 0 && a <= 127 && this.inScale(a)) return a;
      if (b >= 0 && b <= 127 && this.inScale(b)) return b;
    }
    return pitch;
  }

  private inScale(pitch: number) {
    const sc = scales[this.scaleName];
    return !sc || sc.includes(((pitch - this.scaleRoot) % 12 + 12) % 12);
  }

  // Where a note is drawn: after quantize, in song beats.
  private noteStart(r: Region, n: Note) { return r.start + quantized(n.start, r.quantize); }

  refresh() {
    const r = this.region;
    // A new region, or one whose kit changed and with it its pitches. Not
    // before the roll is on screen, when it has no height to centre them in.
    const key = r && `${r.id}:${this.state.editingRegion!.track.kind}`;
    if (r && key !== this.regionShown && this.canvas.clientHeight) {
      this.regionShown = key;
      this.scrollBeat = Math.max(0, r.start - 0.5);
      const pitches = r.notes.map(n => n.pitch);
      const centre = pitches.length ? Math.round((Math.min(...pitches) + Math.max(...pitches)) / 2) : 62;
      this.topPitch = Math.min(127, centre + Math.floor(this.rows / 2));
      this.state.selectedNotes.clear();
    }
    if (!r) this.regionShown = null;
    this.element.classList.toggle('no-region', !r);
    this.updateToolbar();
    this.draw();
  }

  // ---- toolbar ---------------------------------------------------------------
  private buildToolbar() {
    const s = this.state;
    const name = h('button.region-name', { title: 'Rename region' });
    name.addEventListener('click', () => {
      const r = this.region;
      if (!r) return;
      editInPlace(name, r.name || s.editingRegion!.track.name, text => {
        if (text !== null) s.do({ type: 'updateRegion', id: r.id, props: { name: text.trim() } }, 'Rename region');
      });
    });
    const qGrid = h('select.grid-size', { 'aria-label': 'Quantize grid' },
      h('option', { value: '0' }, 'Off'),
      ...grids.filter(g => g[1] > 0 && g[1] <= 1).map(([label, v]) => h('option', { value: String(v) }, label))) as HTMLSelectElement;
    const qStrength = h('input', { type: 'range', min: '0', max: '100', step: '5', 'aria-label': 'Quantize strength' }) as HTMLInputElement;
    const qValue = h('output.value');
    const setQ = () => {
      const all = this.regions;
      for (const r of all) s.do({ type: 'updateRegion', id: r.id, props: { quantize: { grid: Number(qGrid.value), strength: Number(qStrength.value) / 100 } } },
        'Quantize', `quantize:${all[0].id}`);
    };
    qGrid.addEventListener('change', setQ);
    qStrength.addEventListener('input', setQ);
    const qSwing = h('input', { type: 'range', min: '0', max: '100', step: '5', 'aria-label': 'Swing' }) as HTMLInputElement;
    const qSwingValue = h('output.value');
    qSwing.addEventListener('input', () => {
      const all = this.regions;
      for (const r of all) s.do({ type: 'updateRegion', id: r.id, props: { quantize: { swing: Number(qSwing.value) / 100 } } }, 'Swing', `swing:${all[0].id}`);
    });
    this.snapSwitch = snapSwitch(s);
    const snap = h('select.grid-size', { 'aria-label': 'Grid' }, ...grids.map(([label, v]) => h('option', { value: String(v) }, label))) as HTMLSelectElement;
    snap.value = String(this.snapSetting);
    snap.addEventListener('change', () => { this.snapSetting = Number(snap.value); prefs.set('snap', this.snapSetting); s.setSnapping(true); });
    const transpose = (by: number) => h('button.small', { onclick: () => this.transpose(by), title: `Transpose ${by > 0 ? 'up' : 'down'} ${Math.abs(by) === 12 ? 'an octave' : 'a semitone'}` },
      `${by > 0 ? '+' : '−'}${Math.abs(by)}`);
    const root = h('select', { 'aria-label': 'Scale key' }, ...noteNames.map((n, i) => h('option', { value: String(i) }, n))) as HTMLSelectElement;
    root.value = String(this.scaleRoot);
    const scale = h('select.scale-name', { 'aria-label': 'Scale' }, h('option', {}, 'Off'), ...Object.keys(scales).map(n => h('option', {}, n))) as HTMLSelectElement;
    scale.value = this.scaleName;
    root.addEventListener('change', () => { this.scaleRoot = Number(root.value); prefs.set('scaleRoot', this.scaleRoot); this.draw(); });
    scale.addEventListener('change', () => { this.scaleName = scale.value; prefs.set('scale', this.scaleName); lock.disabled = scale.value === 'Off'; this.draw(); });
    const lock = h('button.small.toggle', { 'aria-pressed': String(this.scaleLock), title: 'Lock to scale: new and moved notes land on the scale’s notes' }, 'Lock') as HTMLButtonElement;
    lock.disabled = this.scaleName === 'Off';
    lock.addEventListener('click', () => { this.scaleLock = !this.scaleLock; prefs.set('scaleLock', this.scaleLock); lock.setAttribute('aria-pressed', String(this.scaleLock)); });
    const tools = h('button.small', { title: 'Humanize, strum, legato, arpeggiate, chords and grooves, for the chosen notes or all of them' }, 'Tools ▾');
    tools.addEventListener('click', () => {
      if (!this.region) return;
      toolsMenu({ state: s, anchor: tools, picked: () => this.pickedOrAll(), region: this.region, scale: scales[this.scaleName] ? { root: this.scaleRoot, steps: scales[this.scaleName] } : null });
    });
    const ghosts = h('button.small.toggle', { title: 'Show other tracks’ notes faintly behind these' }, 'Ghosts ▾');
    ghosts.addEventListener('click', () => this.ghostMenu(ghosts));
    const lane = h('select', { 'aria-label': 'Lane', title: 'What the strip under the notes shows' },
      ...(['velocity', 'chance', 'mod', 'bend', 'sustain'] as Lane[]).map(l => h('option', { value: l }, laneNames[l]))) as HTMLSelectElement;
    lane.value = this.lane;
    lane.addEventListener('change', () => { this.lane = lane.value as Lane; prefs.set('lane', this.lane); this.draw(); });
    this.controls = { name, qGrid, qStrength, qValue, qSwing, qSwingValue, ghosts };
    this.toolbar.append(
      this.switcher.element,
      name,
      h('div.tool', {}, tools, ghosts),
      h('label.tool', {}, h('span.caption', {}, 'Quantize'), qGrid, qStrength, qValue),
      h('label.tool', { title: 'Plays every second 1/8 or 1/16 later: 50% is straight, 66% a triplet feel. Works with quantize on.' }, h('span.caption', {}, 'Swing'), qSwing, qSwingValue),
      h('div.tool', {}, this.snapSwitch.element, snap),
      h('div.tool', {}, h('span.caption', {}, 'Transpose'), transpose(-12), transpose(-1), transpose(1), transpose(12)),
      h('div.tool', {}, h('span.caption', {}, 'Scale'), root, scale, lock),
      h('label.tool', {}, h('span.caption', {}, 'Lane'), lane),
      h('div.tool', { title: keyNames('Row height. Also Alt+wheel, or Ctrl+wheel over the keys') }, h('span.caption', {}, 'Height'),
        h('button.small', { onclick: () => this.zoomRows(-1), 'aria-label': 'Shorter rows' }, '−'),
        h('button.small', { onclick: () => this.zoomRows(1), 'aria-label': 'Taller rows' }, '+')),
    );
  }

  // Which other tracks' notes show behind these.
  private ghostMenu(anchor: HTMLElement) {
    const s = this.state, now = s.song.view.ghosts, b = anchor.getBoundingClientRect();
    const others = s.song.tracks.filter(t => t.id !== s.editingRegion?.track.id && t.kind !== 'audio' && t.kind !== 'bus');
    const on = (t: Track) => now === 'all' ? !canStep(t) : !!now?.includes(t.id);
    const set = (ghosts: 'all' | number[] | undefined) => s.history.setView({ ghosts });
    contextMenu(b.left, b.bottom + 2, [
      { label: 'None', hint: now === undefined || (now !== 'all' && !now.length) ? '✓' : undefined, action: () => set(undefined) },
      { label: 'Every other track but the drums', hint: now === 'all' ? '✓' : undefined, action: () => set('all') },
      null,
      ...others.map(t => ({ label: t.name, hint: on(t) ? '✓' : undefined, action: () => {
        const ids = others.filter(on).map(x => x.id);
        set(on(t) ? ids.filter(x => x !== t.id) : [...ids, t.id]);
      } })),
    ]);
  }

  private updateToolbar() {
    const r = this.region;
    const c = this.controls as { name: HTMLElement; qGrid: HTMLSelectElement; qStrength: HTMLInputElement; qValue: HTMLElement; qSwing: HTMLInputElement; qSwingValue: HTMLElement };
    if (!r) return;
    this.switcher.update();
    this.snapSwitch.update();
    const more = this.regions.length - 1, ghosts = this.state.song.view.ghosts;
    c.name.textContent = (r.name || this.state.editingRegion!.track.name) + (more ? ` +${more}` : '');
    c.name.title = more ? `Rename region. ${more} more selected in the timeline ${more === 1 ? 'is' : 'are'} edited along with it` : 'Rename region';
    this.controls.ghosts.setAttribute('aria-pressed', String(ghosts === 'all' || !!ghosts?.length));
    const g = String(r.quantize.grid);
    if (c.qGrid.value !== g) c.qGrid.value = [...c.qGrid.options].some(o => o.value === g) ? g : '0';
    if (document.activeElement !== c.qStrength) c.qStrength.value = String(Math.round(r.quantize.strength * 100));
    c.qStrength.disabled = !r.quantize.grid;
    c.qValue.textContent = r.quantize.grid ? `${Math.round(r.quantize.strength * 100)}%` : '';
    if (document.activeElement !== c.qSwing) c.qSwing.value = String(Math.round(r.quantize.swing * 100));
    c.qSwing.disabled = !r.quantize.grid;
    c.qSwingValue.textContent = r.quantize.grid ? `${Math.round(50 + 25 * r.quantize.swing)}%` : '';
  }

  // ---- drawing ---------------------------------------------------------------
  draw() {
    const { ctx, w, h: height } = context2d(this.canvas);
    ctx.fillStyle = '#121317';
    ctx.fillRect(0, 0, w, height);
    const r = this.region;
    if (!r) return;
    const s = this.state;
    const song = s.song;
    const track = s.editingRegion!.track;
    const color = trackColor(track);
    const top = this.gridTop, bottom = this.gridBottom;

    // Rows.
    for (let p = this.topPitch; this.yOf(p) < bottom; p--) {
      if (p < 0) break;
      const y = this.yOf(p);
      ctx.fillStyle = isBlack(p) ? '#15161a' : '#1a1b20';
      if (!this.inScale(p)) ctx.fillStyle = '#111215';
      ctx.fillRect(keysWidth, y, w - keysWidth, this.rowHeight);
      if (p % 12 === 0) { ctx.fillStyle = '#2a2c33'; ctx.fillRect(keysWidth, y + this.rowHeight - 1, w - keysWidth, 1); }
    }
    // Vertical grid.
    const step = this.snapSetting;
    for (const bar of barsBetween(song, this.scrollBeat, this.beatOf(w))) {
      const lines = (every: number, color: string) => {
        ctx.fillStyle = color;
        for (let b = every; b < bar.length - 1e-6; b += every) ctx.fillRect(Math.round(this.xOf(bar.start + b)), top, 1, bottom - top);
      };
      if (step > 0 && step * this.zoom >= 6) lines(step, '#1e2025');
      lines(bar.count, '#25272d');
      ctx.fillStyle = '#33363e';
      ctx.fillRect(Math.round(this.xOf(bar.start)), top, 1, bottom - top);
    }
    // Outside the region.
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    const rx0 = this.xOf(r.start), rx1 = this.xOf(r.start + r.length);
    if (rx0 > keysWidth) ctx.fillRect(keysWidth, top, rx0 - keysWidth, bottom - top);
    if (rx1 < w) ctx.fillRect(Math.max(keysWidth, rx1), top, w - rx1, bottom - top);
    ctx.save();
    ctx.beginPath();
    ctx.rect(keysWidth, top, w - keysWidth, bottom - top);
    ctx.clip();
    this.drawGhosts(ctx, w, track.id);
    // Repeats of a looped region, dimmed.
    for (let at = r.loopLength; at < r.length; at += r.loopLength) {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(this.xOf(r.start + at), top, Math.min(r.loopLength, r.length - at) * this.zoom, bottom - top);
      for (const n of r.notes) {
        if (n.start < 0 || n.start >= r.loopLength) continue;
        const x = this.xOf(this.noteStart(r, n) + at);
        const len = Math.min(n.length, r.loopLength - n.start, r.length - at - n.start);
        if (len <= 0) continue;
        ctx.fillStyle = withAlpha(color, 0.22);
        ctx.fillRect(x, this.yOf(n.pitch) + 1, Math.max(2, len * this.zoom - 1), this.rowHeight - 2);
      }
    }
    // Notes: the other regions' first, so the open one's lie on top.
    for (const region of [...this.regions].reverse()) this.drawNotes(ctx, w, region, region === r ? color : regionColor(findRegion(song, region.id)!.track, region));
    // Marquee.
    const d = this.drag;
    if (d?.kind === 'marquee') {
      ctx.strokeStyle = 'rgba(255,138,61,0.8)';
      ctx.fillStyle = 'rgba(255,138,61,0.08)';
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
      ctx.fillRect(x, y, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    }
    ctx.restore();

    this.drawKeys(ctx, height);
    this.drawRuler(ctx, w, song);
    this.drawLane(ctx, w, height, r, color);
    // Playhead.
    const px = this.xOf(s.playhead);
    if (px >= keysWidth) {
      ctx.fillStyle = s.recording ? '#ff5f56' : '#ff8a3d';
      ctx.fillRect(Math.round(px), 0, 1.5, height);
    }
  }

  // Other tracks' notes behind this one's, as they are heard.
  private drawGhosts(ctx: CanvasRenderingContext2D, w: number, own: number) {
    const ghosts = this.state.song.view.ghosts;
    if (!ghosts) return;
    const from = this.scrollBeat, to = this.beatOf(w);
    for (const t of this.state.song.tracks) {
      if (t.id === own || (ghosts === 'all' ? canStep(t) : !ghosts.includes(t.id))) continue;
      ctx.fillStyle = withAlpha(trackColor(t), 0.28);
      for (const r of t.regions) {
        if (r.start > to || r.start + r.length < from) continue;
        let notes = this.ghostNotes.get(r);
        if (!notes) this.ghostNotes.set(r, notes = regionNotesInSong(r).map(x => ({ start: x.start, end: x.end, pitch: x.note.pitch })));
        for (const n of notes) if (n.start < to && n.end > from) ctx.fillRect(this.xOf(n.start), this.yOf(n.pitch) + 2, Math.max(2, (n.end - n.start) * this.zoom - 1), this.rowHeight - 4);
      }
    }
  }

  private drawNotes(ctx: CanvasRenderingContext2D, w: number, r: Region, color: string) {
    const top = this.gridTop, bottom = this.gridBottom;
    for (const n of r.notes) {
      const x = this.xOf(this.noteStart(r, n));
      const nw = Math.max(3, n.length * this.zoom - 1);
      if (x > w || x + nw < keysWidth) continue;
      const y = this.yOf(n.pitch);
      if (y > bottom || y + this.rowHeight < top) continue;
      const selected = this.state.selectedNotes.has(n.id);
      const hidden = n.start < 0 || n.start >= r.loopLength;
      ctx.fillStyle = withAlpha(selected ? '#ffd9bf' : color, hidden ? 0.2 : 0.45 + 0.55 * n.velocity / 127);
      ctx.beginPath();
      ctx.roundRect(x, y + 1, nw, this.rowHeight - 2, 3);
      ctx.fill();
      ctx.strokeStyle = selected ? '#ffffff' : 'rgba(0,0,0,0.45)';
      ctx.lineWidth = selected ? 1.5 : 1;
      ctx.stroke();
      // How often it plays, as a line along its foot; its repeats, as cuts.
      if (n.chance !== undefined) { ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(x + 1, y + this.rowHeight - 4, nw - 2, 2); ctx.fillStyle = '#ffffff'; ctx.fillRect(x + 1, y + this.rowHeight - 4, (nw - 2) * n.chance, 2); }
      if (n.ratchet) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; for (let k = 1; k < n.ratchet; k++) ctx.fillRect(x + nw * k / n.ratchet, y + 1, 1.5, this.rowHeight - 2); }
      if (nw > 26 && !n.ratchet && this.rowHeight >= 12) {
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.font = '600 9px "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(noteNames[n.pitch % 12] + (Math.floor(n.pitch / 12) - 1), x + 3, y + this.rowHeight / 2);
      }
    }
  }

  private drawKeys(ctx: CanvasRenderingContext2D, height: number) {
    ctx.fillStyle = '#0f1013';
    ctx.fillRect(0, 0, keysWidth, height);
    ctx.font = '9px "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    for (let p = this.topPitch; this.yOf(p) < this.gridBottom && p >= 0; p--) {
      const y = this.yOf(p);
      const black = isBlack(p);
      const down = this.drag?.kind === 'key' && this.drag.pitch === p;
      ctx.fillStyle = down ? '#ff9a52' : black ? '#24262b' : '#dcdad3';
      ctx.fillRect(black ? 0 : 0, y + 0.5, black ? keysWidth * 0.62 : keysWidth - 1, this.rowHeight - 1);
      if (p % 12 === 0) {
        ctx.fillStyle = '#56544e';
        ctx.fillText(`C${p / 12 - 1}`, keysWidth - 22, y + this.rowHeight / 2);
      }
    }
    // A drum track's keys say which drum they play.
    const e = this.state.editingRegion;
    if (e && canStep(e.track) && this.rowHeight >= 9) {
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, keysWidth - 2, this.gridBottom); ctx.clip();
      for (const row of stepRows(e.track, e.region.notes, this.state.song.samples)) {
        const y = this.yOf(row.note);
        ctx.fillStyle = '#17191e';
        ctx.fillRect(0, y + 0.5, keysWidth - 1, this.rowHeight - 1);
        ctx.fillStyle = '#d6d3cb';
        ctx.fillText(row.name, 3, y + this.rowHeight / 2 + 0.5);
      }
      ctx.restore();
    }
    ctx.fillStyle = '#121317';
    ctx.fillRect(0, 0, keysWidth, rulerHeight);
    ctx.fillRect(0, this.gridBottom, keysWidth, this.laneHeight);
    // The chosen notes, read as a chord.
    const chosen = this.chosen().flatMap(p => p.notes);
    if (new Set(chosen.map(n => n.pitch % 12)).size > 2) {
      const weight = new Array(12).fill(0);
      for (const n of chosen) weight[n.pitch % 12] += n.length;
      ctx.font = '600 11px "Segoe UI", sans-serif';
      ctx.fillStyle = '#ffd9bf';
      ctx.fillText(nameChord(weight, Math.min(...chosen.map(n => n.pitch)) % 12), 5, barStrip / 2, keysWidth - 8);
    }
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.fillStyle = '#6b6e76';
    ctx.fillText('Chords', 5, barStrip + 6);
  }

  private drawRuler(ctx: CanvasRenderingContext2D, w: number, song: Song) {
    ctx.fillStyle = '#17191e';
    ctx.fillRect(keysWidth, 0, w - keysWidth, rulerHeight);
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    // Each bar's chord, from all the song's pitched tracks. A drag waits until it is let go.
    if (!this.chords || (!this.state.history.inGesture && (this.chords.tracks !== song.tracks || this.chords.signatures !== song.signatures)))
      this.chords = { tracks: song.tracks, signatures: song.signatures, names: chordsByBar(song) };
    ctx.save();
    ctx.beginPath(); ctx.rect(keysWidth, 0, w - keysWidth, rulerHeight); ctx.clip();
    for (const bar of barsBetween(song, this.scrollBeat, this.beatOf(w))) {
      const x = Math.round(this.xOf(bar.start)), wide = bar.length * this.zoom;
      ctx.fillStyle = '#4a4e58';
      ctx.fillRect(x, barStrip - 8, 1, rulerHeight - barStrip + 8);
      if (wide >= 18 || bar.index % 4 === 0) { ctx.fillStyle = '#9b9ea6'; ctx.fillText(String(bar.index + 1), x + 3, barStrip / 2 - 1); }
      const names = (this.chords.names[bar.index] ?? '').split(' ').filter(Boolean);
      ctx.fillStyle = '#cfd3dc';
      names.forEach((name, k) => { const room = wide / names.length; if (room >= 24) ctx.fillText(name, x + 4 + room * k, barStrip + 6, room - 6); });
    }
    ctx.restore();
    if (song.loop.on) {
      ctx.fillStyle = 'rgba(255,186,73,0.5)';
      const x0 = Math.max(keysWidth, this.xOf(song.loop.start));
      ctx.fillRect(x0, rulerHeight - 3, Math.max(0, this.xOf(song.loop.end) - x0), 3);
    }
  }

  private drawLane(ctx: CanvasRenderingContext2D, w: number, height: number, r: Region, color: string) {
    const top = this.gridBottom, laneTop = top + 6, laneBottom = height - 6, span = laneBottom - laneTop;
    ctx.fillStyle = '#16171b';
    ctx.fillRect(keysWidth, top, w - keysWidth, this.laneHeight);
    ctx.fillStyle = '#2a2c33';
    ctx.fillRect(keysWidth, top, w - keysWidth, 1);
    ctx.fillStyle = '#6b6e76';
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(laneNames[this.lane], 6, top + 6);
    ctx.save();
    ctx.beginPath();
    ctx.rect(keysWidth, top, w - keysWidth, this.laneHeight);
    ctx.clip();
    if (this.lane === 'velocity' || this.lane === 'chance') {
      for (const region of this.regions) for (const n of region.notes) {
        const x = this.xOf(this.noteStart(region, n));
        if (x < keysWidth - 4 || x > w) continue;
        const y = laneBottom - (this.lane === 'chance' ? n.chance ?? 1 : n.velocity / 127) * span;
        const sel = this.state.selectedNotes.has(n.id);
        ctx.fillStyle = sel ? '#ffd9bf' : region === r ? color : withAlpha(regionColor(findRegion(this.state.song, region.id)!.track, region), 0.6);
        ctx.fillRect(x, y, 2, laneBottom - y);
        ctx.beginPath();
        ctx.arc(x + 1, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      const kind = this.lane;
      const toY = (v: number) => kind === 'bend' ? laneTop + (1 - (v + 8192) / 16383) * span : laneBottom - v / 127 * span;
      if (kind === 'bend') { ctx.fillStyle = '#2a2c33'; ctx.fillRect(keysWidth, toY(0), w - keysWidth, 1); }
      const points = r.controls.filter(c => c.kind === kind);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let value = 0;
      let x = keysWidth;
      ctx.moveTo(x, toY(0));
      for (const c of points) {
        const cx = this.xOf(r.start + c.beat);
        ctx.lineTo(cx, toY(value));
        ctx.lineTo(cx, toY(c.value));
        value = c.value;
        x = cx;
      }
      ctx.lineTo(this.xOf(r.start + r.length), toY(value));
      ctx.stroke();
      ctx.fillStyle = color;
      for (const c of points) ctx.fillRect(this.xOf(r.start + c.beat) - 1.5, toY(c.value) - 1.5, 3, 3);
    }
    ctx.restore();
  }

  // ---- interaction -----------------------------------------------------------
  private noteAt(x: number, y: number): { region: Region; note: Note; part: 'body' | 'end' } | null {
    if (y < this.gridTop || y > this.gridBottom || x < keysWidth) return null;
    for (const r of this.regions) for (const n of [...r.notes].reverse()) {
      const nx = this.xOf(this.noteStart(r, n)), nw = Math.max(3, n.length * this.zoom);
      const ny = this.yOf(n.pitch);
      if (x >= nx && x <= nx + nw && y >= ny && y < ny + this.rowHeight)
        return { region: r, note: n, part: x > nx + nw - Math.min(8, nw / 3) ? 'end' : 'body' };
    }
    return null;
  }

  private preview(pitch: number, on: boolean) {
    const t = this.state.editingRegion?.track;
    if (!t) return;
    if (on) this.state.engine.noteOn(t.id, pitch, this.lastVelocity);
    else this.state.engine.noteOff(t.id, pitch);
  }

  private bind() {
    const c = this.canvas;
    const pos = (e: MouseEvent) => { const b = c.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    c.addEventListener('pointerdown', e => {
      c.focus();
      const r = this.region;
      if (!r || e.button !== 0) return;
      const { x, y } = pos(e);
      const s = this.state;
      c.setPointerCapture(e.pointerId);
      if (y < rulerHeight && x > keysWidth) {
        this.drag = { kind: 'playhead' };
        s.setPlayhead(Math.max(0, this.beatOf(x)));
        return;
      }
      if (x < keysWidth && y < this.gridBottom) {
        const pitch = this.pitchAt(y);
        this.drag = { kind: 'key', pitch };
        this.preview(pitch, true);
        this.draw();
        return;
      }
      if (y > this.gridBottom) {
        if (this.lane === 'velocity' || this.lane === 'chance') {
          this.drag = { kind: 'velocity', lane: this.lane, changes: new Map() };
          s.history.begin(this.lane === 'chance' ? 'Note chance' : 'Velocity');
          this.paintVelocity(x, y);
        } else {
          this.drag = { kind: 'draw', lane: this.lane, points: new Map(), lastX: x, lastY: y };
          s.history.begin(`Draw ${this.lane}`);
          this.paintControl(x, y);
        }
        return;
      }
      const hit = this.noteAt(x, y);
      if (!hit && (e.ctrlKey || e.metaKey)) { this.createNote(x, y, e.pointerId); return; }
      if (!hit) {
        const base = e.shiftKey ? new Set(s.selectedNotes) : new Set<number>();
        if (!e.shiftKey) s.selectedNotes.clear();
        this.drag = { kind: 'marquee', x0: x, y0: y, x1: x, y1: y, base };
        this.draw();
        return;
      }
      if (e.shiftKey) {
        if (s.selectedNotes.has(hit.note.id)) s.selectedNotes.delete(hit.note.id); else s.selectedNotes.add(hit.note.id);
      } else if (!s.selectedNotes.has(hit.note.id)) s.selectedNotes = new Set([hit.note.id]);
      this.lastLength = hit.note.length;
      this.lastVelocity = hit.note.velocity;
      const ids = this.chosen().flatMap(p => p.notes.map(n => n.id));
      if (hit.part === 'end') {
        this.drag = { kind: 'resize', ids, x0: x, anchor: hit.note.id };
        s.history.begin('Note length');
      } else {
        this.drag = { kind: 'move', ids, x0: x, y0: y, anchor: hit.note.id, copy: e.altKey, moved: false, lastPitch: hit.note.pitch };
        s.history.begin(e.altKey ? 'Copy notes' : 'Move notes');
        this.preview(hit.note.pitch, true);
      }
      this.draw();
    });
    const drag = () => this.drag;
    const edge = new EdgeScroll({
      // The note grid: right of the keys, between the ruler and the lane.
      area: () => { const b = c.getBoundingClientRect(); return new DOMRect(b.left + keysWidth, b.top + rulerHeight, b.width - keysWidth, this.gridBottom - rulerHeight); },
      get vertical() { const d = drag(); return d?.kind === 'move' || d?.kind === 'marquee'; },
      scrollBy: (dx, dy) => this.scrollPx(dx, dy),
      scrolled: (dx, dy, last) => {
        const d = this.drag;
        if (d && 'x0' in d) d.x0 -= dx;
        if (d && 'y0' in d) d.y0 -= dy;
        if (d?.kind === 'draw') { d.lastX -= dx; d.lastY -= dy; }
        move(last);
      },
    });
    c.addEventListener('pointermove', e => {
      move(e);
      if (this.drag && this.drag.kind !== 'key') edge.track(e);
    });
    const move = (e: PointerEvent) => {
      const { x, y } = pos(e);
      const d = this.drag;
      if (!d) {
        const hit = this.noteAt(x, y);
        c.style.cursor = y > this.gridBottom ? 'crosshair' : x < keysWidth ? 'pointer' : hit ? (hit.part === 'end' ? 'ew-resize' : 'grab') : 'default';
        return;
      }
      if (d.kind === 'playhead') this.state.setPlayhead(Math.max(0, this.beatOf(x)));
      else if (d.kind === 'key') {
        const p = this.pitchAt(y);
        if (p !== d.pitch && y < this.gridBottom) { this.preview(d.pitch, false); d.pitch = p; this.preview(p, true); this.draw(); }
      } else if (d.kind === 'marquee') { d.x1 = x; d.y1 = y; this.marquee(d); }
      else if (d.kind === 'move') this.moveNotes(d, x, y, e.shiftKey);
      else if (d.kind === 'resize') this.resizeNotes(d, x, e.shiftKey);
      else if (d.kind === 'velocity') this.paintVelocity(x, y);
      else if (d.kind === 'draw') this.paintControl(x, y);
    };
    const up = () => {
      edge.stop();
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.kind === 'key') this.preview(d.pitch, false);
      if (d.kind === 'move') this.preview(d.lastPitch, false);
      if (d.kind === 'move' || d.kind === 'resize' || d.kind === 'velocity' || d.kind === 'draw') this.state.history.commit();
      this.draw();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('contextmenu', e => {
      e.preventDefault();
      const { x, y } = pos(e), s = this.state, hit = this.noteAt(x, y);
      if (!hit) return;
      if (!s.selectedNotes.has(hit.note.id)) { s.selectedNotes = new Set([hit.note.id]); this.draw(); }
      // The one under the pointer first: the ticks in the menu are about it.
      const picked = this.chosen().map(p => p.region === hit.region ? { ...p, notes: [hit.note, ...p.notes.filter(n => n !== hit.note)] } : p)
        .sort((a, b) => Number(b.region === hit.region) - Number(a.region === hit.region));
      noteMenu(s, picked, e.clientX, e.clientY, [{ label: 'Delete', hint: 'Del', danger: true, action: () => this.deleteChosen() }, null]);
    });
    c.addEventListener('dblclick', e => {
      const { x, y } = pos(e);
      if (y < this.gridTop || y > this.gridBottom || x < keysWidth) return;
      const hit = this.noteAt(x, y);
      if (hit) {
        this.state.do({ type: 'removeNotes', regionId: hit.region.id, ids: [hit.note.id] });
        this.state.selectedNotes.delete(hit.note.id);
      } else this.createNote(x, y);
    });
    c.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.altKey || (zooms(e) && pos(e).x < keysWidth)) {
        this.zoomRows(e.deltaY < 0 ? 1 : -1);
        return;
      }
      if (zooms(e)) {
        const at = this.beatOf(pos(e).x);
        const zoom = Math.min(600, Math.max(10, this.zoom * Math.exp(-e.deltaY * 0.0025)));
        this.state.history.setView({ rollZoom: zoom });
        this.scrollBeat = Math.max(0, at - (pos(e).x - keysWidth) / zoom);
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.scrollBeat = Math.max(0, this.scrollBeat + (e.shiftKey ? e.deltaY : e.deltaX) / this.zoom);
      } else {
        this.topPitch = Math.max(Math.ceil(this.rows), Math.min(127, this.topPitch - Math.sign(e.deltaY) * 3));
      }
      this.draw();
    }, { passive: false });
  }

  // Taller or shorter rows, keeping the pitch in the middle where it is.
  private zoomRows(dir: 1 | -1) {
    const i = rowHeights.indexOf(this.rowHeight);
    const next = rowHeights[Math.max(0, Math.min(rowHeights.length - 1, i + dir))];
    if (next === this.rowHeight) return;
    const centre = this.topPitch - this.rows / 2;
    this.rowHeight = next;
    prefs.set('rowHeight', next);
    this.topPitch = Math.max(Math.ceil(this.rows), Math.min(127, Math.round(centre + this.rows / 2)));
    this.draw();
  }

  // Scrolls about (dx, dy) px, up and down by whole rows, and says how far it went, for edge scrolling.
  private pitchCarry = 0;
  private scrollPx(dx: number, dy: number) {
    const beat = Math.max(0, this.scrollBeat + dx / this.zoom);
    const gotX = (beat - this.scrollBeat) * this.zoom;
    this.scrollBeat = beat;
    let gotY = 0;
    this.pitchCarry += dy / this.rowHeight;
    const rows = Math.trunc(this.pitchCarry);
    if (rows) {
      const top = Math.max(Math.ceil(this.rows), Math.min(127, this.topPitch - rows));
      gotY = (this.topPitch - top) * this.rowHeight;
      this.pitchCarry = top === this.topPitch - rows ? this.pitchCarry - rows : 0;
      this.topPitch = top;
    }
    if (gotX || gotY) this.draw();
    return { dx: gotX, dy: gotY };
  }

  private createNote(x: number, y: number, pointerId?: number) {
    const s = this.state;
    // The open region, unless the place is only in another one being edited along with it.
    const at = this.beatOf(x), all = this.regions;
    const r = all.find(q => at >= q.start && at < q.start + q.loopLength) ?? all[0];
    const pitch = this.toScale(Math.max(0, Math.min(127, this.pitchAt(y))));
    const start = Math.max(0, this.snap(r, at - r.start, false, true));
    if (start >= r.loopLength) return;
    const length = Math.min(this.lastLength, r.loopLength - start);
    s.history.begin('Add note');
    const id = s.history.do({ type: 'addNotes', regionId: r.id, notes: [{ pitch, start, length, velocity: this.lastVelocity }] });
    if (id === undefined) { s.history.cancel(); return; }
    s.selectedNotes = new Set([id]);
    this.preview(pitch, true);
    setTimeout(() => this.preview(pitch, false), 180);
    if (pointerId !== undefined) {
      // Ctrl+drag draws the note out to its length.
      this.canvas.setPointerCapture(pointerId);
      this.drag = { kind: 'resize', ids: [id], x0: this.xOf(r.start + start + length), anchor: id };
    } else s.history.commit();
    this.draw();
  }

  private marquee(d: Extract<Drag, { kind: 'marquee' }>) {
    const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
    const picked = new Set(d.base);
    for (const r of this.regions) for (const n of r.notes) {
      const nx = this.xOf(this.noteStart(r, n)), nw = n.length * this.zoom, ny = this.yOf(n.pitch);
      if (nx < x1 && nx + nw > x0 && ny < y1 && ny + this.rowHeight > y0) picked.add(n.id);
    }
    this.state.selectedNotes = picked;
    this.draw();
  }

  private moveNotes(d: Extract<Drag, { kind: 'move' }>, x: number, y: number, free: boolean) {
    if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 3) return;
    d.moved = true;
    const s = this.state;
    const picked = this.inBase(d.ids);
    const home = picked.find(p => p.notes.some(n => n.id === d.anchor))!;
    const anchor = home.notes.find(n => n.id === d.anchor)!;
    const raw = anchor.start + (x - d.x0) / this.zoom;
    const dBeat = Math.max(this.earliest(picked), this.snap(home.region, raw, free) - anchor.start);
    const dPitch = Math.round(-(y - d.y0) / this.rowHeight);
    const notes = picked.flatMap(p => p.notes);
    const lo = Math.min(...notes.map(n => n.pitch)), hi = Math.max(...notes.map(n => n.pitch));
    const dp = Math.max(-lo, Math.min(127 - hi, dPitch));
    // Locked to a scale, each note lands on the scale near where it would go.
    const moved = (n: Note) => dp ? this.toScale(n.pitch + dp, dp) : n.pitch;
    const pitch = moved(anchor);
    if (pitch !== d.lastPitch) { this.preview(d.lastPitch, false); this.preview(pitch, true); d.lastPitch = pitch; }
    s.history.preview(picked.map((p): Command => d.copy
      ? { type: 'addNotes', regionId: p.region.id, notes: p.notes.map(n => ({ ...fresh(n), pitch: moved(n), start: n.start + dBeat })) }
      : { type: 'updateNotes', regionId: p.region.id, changes: p.notes.map(n => ({ id: n.id, pitch: moved(n), start: n.start + dBeat })) }));
    if (d.copy) this.selectNew(picked.map(p => p.region));
  }

  private resizeNotes(d: Extract<Drag, { kind: 'resize' }>, x: number, free: boolean) {
    const s = this.state;
    free ||= !s.snapping;
    const dx = (x - d.x0) / this.zoom;
    s.history.preview(this.inBase(d.ids).map(({ region, notes }): Command => {
      const changes = notes.map(n => {
        const end = n.start + n.length + dx;
        const snapped = free ? end : this.snap(region, end);
        return { id: n.id, length: Math.max(free ? 1 / 64 : this.snapStep() / 2, snapped - n.start) };
      });
      this.lastLength = changes.find(c => c.id === d.anchor)?.length ?? this.lastLength;
      return { type: 'updateNotes', regionId: region.id, changes };
    }));
  }

  private laneValue(y: number, kind: Lane) {
    const top = this.gridBottom + 6, bottom = this.canvas.clientHeight - 6;
    const f = Math.max(0, Math.min(1, (bottom - y) / (bottom - top)));
    if (kind === 'bend') return Math.round(f * 16383 - 8192);
    if (kind === 'sustain') return f >= 0.5 ? 127 : 0;
    return Math.round(f * 127);
  }

  private paintVelocity(x: number, y: number) {
    const d = this.drag as Extract<Drag, { kind: 'velocity' }>;
    const s = this.state;
    const v = this.laneValue(y, 'velocity');
    const all = this.regions.map(r => findIn(s.history.gestureBase, r.id));
    for (const r of all) for (const n of r.notes) {
      const nx = this.xOf(this.noteStart(r, n));
      if (Math.abs(x - nx) < 5 || (x >= nx && x <= nx + n.length * this.zoom && !d.changes.size)) d.changes.set(n.id, v);
    }
    if (!d.changes.size) return;
    if (d.lane === 'velocity') this.lastVelocity = Math.max(1, v);
    s.history.preview(all.map((r): Command => ({ type: 'updateNotes', regionId: r.id, changes: r.notes.filter(n => d.changes.has(n.id)).map(n => {
      const to = d.changes.get(n.id)!;
      return d.lane === 'chance' ? { id: n.id, chance: Math.round(to / 127 * 20) / 20 } : { id: n.id, velocity: Math.max(1, to) };
    }) })));
  }

  private paintControl(x: number, y: number) {
    const d = this.drag as Extract<Drag, { kind: 'draw' }>;
    const s = this.state;
    const r = this.region!;
    const step = 1 / 32;
    const b0 = this.beatOf(Math.min(d.lastX, x)) - r.start, b1 = this.beatOf(Math.max(d.lastX, x)) - r.start;
    const v0 = d.lastX <= x ? this.laneValue(d.lastY, d.lane) : this.laneValue(y, d.lane);
    const v1 = d.lastX <= x ? this.laneValue(y, d.lane) : this.laneValue(d.lastY, d.lane);
    for (let b = Math.ceil(b0 / step) * step; b <= b1 + 1e-9; b += step) {
      if (b < 0 || b >= r.loopLength) continue;
      const f = b1 > b0 ? (b - b0) / (b1 - b0) : 1;
      d.points.set(Math.round(b / step), Math.round(v0 + (v1 - v0) * f));
    }
    if (!d.points.size) {
      const b = Math.round((this.beatOf(x) - r.start) / step);
      if (b >= 0 && b * step < r.loopLength) d.points.set(b, this.laneValue(y, d.lane));
    }
    d.lastX = x;
    d.lastY = y;
    const keys = [...d.points.keys()].sort((a, b) => a - b);
    if (!keys.length) return;
    // Keep only changes, so a held pedal is two points, not hundreds.
    const points: { beat: number; value: number }[] = [];
    let last: number | null = null;
    for (const k of keys) {
      const v = d.points.get(k)!;
      if (v !== last) points.push({ beat: k * step, value: v });
      last = v;
    }
    s.history.preview([{ type: 'setControls', regionId: r.id, kind: d.lane, from: keys[0] * step, to: (keys.at(-1)! + 1) * step, points }]);
  }

  // ---- commands on the selection ---------------------------------------------
  // The selected notes, by region.
  private chosen(): Picked[] {
    const ids = this.state.selectedNotes;
    return ids.size ? this.regions.map(region => ({ region, notes: region.notes.filter(n => ids.has(n.id)) })).filter(p => p.notes.length) : [];
  }
  private pickedOrAll(): Picked[] {
    const chosen = this.chosen();
    return chosen.length ? chosen : this.regions.map(region => ({ region, notes: region.notes })).filter(p => p.notes.length);
  }
  // How far back notes can go (0 or less): past the start of the song they could not be seen or reached.
  private earliest(picked: Picked[]) {
    return Math.min(0, Math.max(...picked.flatMap(p => p.notes.map(n => -(p.region.start + n.start)))));
  }
  // Those notes as they were when the drag began.
  private inBase(ids: number[]): Picked[] {
    const want = new Set(ids);
    return this.regions.map(r => findIn(this.state.history.gestureBase, r.id)).map(region => ({ region, notes: region.notes.filter(n => want.has(n.id)) })).filter(p => p.notes.length);
  }
  // Selects the notes these regions did not have before.
  private selectNew(before: Region[]) {
    this.state.selectedNotes = new Set(before.flatMap(r => {
      const had = new Set(r.notes.map(n => n.id));
      return findIn(this.state.song, r.id).notes.filter(n => !had.has(n.id)).map(n => n.id);
    }));
  }
  // One command for each region, as one step.
  private each(picked: Picked[], label: string, cmd: (p: Picked) => Command, merge?: string) {
    if (merge) { for (const p of picked) this.state.do(cmd(p), label, merge); return; }
    this.state.history.begin(label);
    for (const p of picked) this.state.do(cmd(p));
    this.state.history.commit();
  }
  private deleteChosen(label = 'Delete notes') {
    this.each(this.chosen(), label, p => ({ type: 'removeNotes', regionId: p.region.id, ids: p.notes.map(n => n.id) }));
    this.state.selectedNotes.clear();
    this.draw();
  }

  transpose(by: number) {
    const picked = this.pickedOrAll();
    // All of them or none: at the end of the piano a chord would be squashed otherwise.
    if (!picked.length || picked.some(p => p.notes.some(n => n.pitch + by < 0 || n.pitch + by > 127))) return;
    this.each(picked, 'Transpose', p => ({ type: 'updateNotes', regionId: p.region.id, changes: p.notes.map(n => ({ id: n.id, pitch: n.pitch + by })) }));
  }

  keydown(e: KeyboardEvent): boolean {
    const r = this.region;
    if (!r) return false;
    const s = this.state;
    const ctrl = e.ctrlKey || e.metaKey;
    const chosen = this.chosen();
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (chosen.length) this.deleteChosen();
      return true;
    }
    if (ctrl && e.code === 'KeyA') { s.selectedNotes = new Set(this.regions.flatMap(q => q.notes.map(n => n.id))); this.draw(); return true; }
    if (ctrl && (e.code === 'KeyC' || e.code === 'KeyX')) {
      if (!chosen.length) return true;
      this.clipboard = chosen.flatMap(p => p.notes.map(n => ({ ...fresh(n), start: p.region.start + n.start })));
      if (e.code === 'KeyX') this.deleteChosen('Cut notes');
      return true;
    }
    if (ctrl && e.code === 'KeyV' && this.clipboard.length) {
      const first = Math.min(...this.clipboard.map(n => n.start));
      const at = Math.max(0, this.snap(r, s.playhead - r.start, false, true));
      s.do({ type: 'addNotes', regionId: r.id, notes: this.clipboard.map(n => ({ ...n, start: at + n.start - first })) }, 'Paste notes');
      this.selectNew([r]);
      this.draw();
      return true;
    }
    if (ctrl && e.code === 'KeyD' && chosen.length) {
      const spans = chosen.flatMap(p => p.notes.map(n => ({ start: p.region.start + n.start, length: n.length })));
      const start = Math.min(...spans.map(n => n.start)), end = Math.max(...spans.map(n => n.start + n.length));
      const shift = Math.max(this.snapStep(), Math.ceil((end - start) / this.snapStep() - 1e-9) * this.snapStep());
      this.each(chosen, 'Duplicate notes', p => ({ type: 'addNotes', regionId: p.region.id, notes: p.notes.map(n => ({ ...fresh(n), start: n.start + shift })) }));
      this.selectNew(chosen.map(p => p.region));
      this.draw();
      return true;
    }
    if (!chosen.length) return false;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      this.transpose((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1));
      return true;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const by = Math.max(this.earliest(chosen), (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? barAt(s.song, r.start).length : this.snapStep()));
      if (by) this.each(chosen, 'Move notes', p => ({ type: 'updateNotes', regionId: p.region.id, changes: p.notes.map(n => ({ id: n.id, start: n.start + by })) }), `nudge:${r.id}`);
      return true;
    }
    if (e.key === 'Escape') { s.selectedNotes.clear(); this.draw(); return true; }
    return false;
  }
}

function fresh({ id: _, ...note }: Note): NoteInput { return note; }

function findIn(song: Song, id: number): Region {
  for (const t of song.tracks) for (const r of t.regions) if (r.id === id) return r;
  throw new Error('region gone');
}

function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
