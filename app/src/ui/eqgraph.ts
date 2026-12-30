// The parametric EQ drawn as a curve: drag a band's dot to move its frequency
// and gain, the wheel over it to change its width, double-click it to switch
// it on or off. Behind the curve, the track's sound after its effects.
import { h } from '../dom';
import { context2d, contextMenu, css, fitCanvas } from './inline';
import { bandTypes } from '../audio/params.ts';
import { liveSetting, moveSettings, settingSpec, type Owner } from './moving';
import { FFT } from '../audio/stretch.ts';
import { findTrack } from '../song/model.ts';
import type { AppState } from './state';

const rate = 44100;
const lo = 20, hi = 20000, range = 18;
const bands = 6;
const bandColors = ['#e5735b', '#e0b14a', '#8cc152', '#4fc1c6', '#6f8de8', '#c27be0'];
const cut = (type: number) => type === 0 || type === 1 || type === 6 || type === 7;
const hasGain = (type: number) => type === 2 || type === 3 || type === 5;

// The magnitude (dB) of one band at a frequency, from the same cookbook
// biquads the engine runs (engine/src/fx.h).
function bandDb(type: number, f0: number, gain: number, q: number, f: number): number {
  const w0 = 2 * Math.PI * Math.min(f0, rate * 0.49) / rate, c = Math.cos(w0), s = Math.sin(w0);
  const alpha = s / (2 * Math.max(0.1, q)), A = 10 ** (gain / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (type) {
    case 0: case 1: b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha; break;
    case 6: case 7: b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha; break;
    case 4: b0 = 1; b1 = -2 * c; b2 = 1; a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha; break;
    case 2: {
      const r = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * c + r); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - r);
      a0 = (A + 1) + (A - 1) * c + r; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - r;
      break;
    }
    case 5: {
      const r = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * c + r); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - r);
      a0 = (A + 1) - (A - 1) * c + r; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - r;
      break;
    }
    default: b0 = 1 + alpha * A; b1 = -2 * c; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * c; a2 = 1 - alpha / A;
  }
  const w = 2 * Math.PI * f / rate;
  const cr = Math.cos(w), ci = -Math.sin(w), c2r = Math.cos(2 * w), c2i = -Math.sin(2 * w);
  const nr = b0 + b1 * cr + b2 * c2r, ni = b1 * ci + b2 * c2i;
  const dr = a0 + a1 * cr + a2 * c2r, di = a1 * ci + a2 * c2i;
  const db = 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
  return type === 1 || type === 7 ? db * 2 : db;
}

export class EqGraph {
  readonly element: HTMLElement;
  private canvas: HTMLCanvasElement;
  private state: AppState;
  private owner: Owner;
  private inst: string;
  private spectrum: Float32Array | null = null;   // smoothed dB per pixel column
  private fft = new FFT(4096);
  private window = Float64Array.from({ length: 4096 }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / 4095));
  private drag: { band: number; gesture: number } | null = null;
  private hover = -1;
  selected = 0;
  onSelect: (band: number) => void = () => {};

  constructor(state: AppState, owner: Owner, inst: string) {
    this.state = state;
    this.owner = owner;
    this.inst = inst;
    this.canvas = h('canvas.eq-canvas', { 'aria-label': 'Parametric EQ curve' }) as HTMLCanvasElement;
    this.element = h('div.eq-graph', {}, this.canvas);
    fitCanvas(this.canvas, () => this.draw());
    this.bind();
  }

  private key(band: number, name: string) { return `${this.inst}.b${band + 1}${name}`; }
  private value(band: number, name: string) {
    return this.owner === null || findTrack(this.state.song, this.owner) ? liveSetting(this.state, this.owner, this.key(band, name)) : settingSpec(this.owner, this.key(band, name)).def;
  }
  private band(b: number) {
    return { on: this.value(b, 'On') > 0.5, type: this.value(b, 'Type'), freq: this.value(b, 'Freq'), gain: this.value(b, 'Gain'), q: this.value(b, 'Q') };
  }
  private set(values: Record<string, number>, label: string, gesture?: number) {
    moveSettings(this.state, this.owner, values, gesture ?? performance.now(), rest =>
      this.state.do(this.owner === null ? { type: 'setMaster', values: rest } : { type: 'setTrackParams', id: this.owner, values: rest }, label, gesture === undefined ? undefined : `eq:${this.owner}:${this.inst}:${gesture}`));
  }

  private xOf(f: number, w: number) { return Math.log(f / lo) / Math.log(hi / lo) * w; }
  private fOf(x: number, w: number) { return lo * (hi / lo) ** Math.min(1, Math.max(0, x / w)); }
  private yOf(db: number, hgt: number) { return hgt / 2 - db / range * (hgt / 2 - 8); }
  private dbOf(y: number, hgt: number) { return Math.max(-range, Math.min(range, (hgt / 2 - y) / (hgt / 2 - 8) * range)); }
  private dot(b: number, w: number, hgt: number) {
    const x = this.band(b);
    return { x: this.xOf(x.freq, w), y: hasGain(x.type) ? this.yOf(x.gain, hgt) : cut(x.type) ? this.yOf(0, hgt) : this.yOf(-range * 0.6, hgt) };
  }
  private bandAt(px: number, py: number): number {
    const w = this.canvas.clientWidth, hgt = this.canvas.clientHeight;
    let best = -1, bestD = 12;
    for (let b = 0; b < bands; b++) {
      const d = this.dot(b, w, hgt);
      const dist = Math.hypot(d.x - px, d.y - py);
      if (dist < bestD) { best = b; bestD = dist; }
    }
    return best;
  }

  private bind() {
    const c = this.canvas;
    const pos = (e: MouseEvent) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const { x, y } = pos(e);
      const b = this.bandAt(x, y);
      if (b < 0) return;
      this.select(b);
      this.drag = { band: b, gesture: Math.random() };
      c.setPointerCapture(e.pointerId);
      if (!this.band(b).on) this.set({ [this.key(b, 'On')]: 1 }, `Band ${b + 1} on`, this.drag.gesture);
    });
    c.addEventListener('pointermove', e => {
      const { x, y } = pos(e);
      if (!this.drag) {
        const b = this.bandAt(x, y);
        if (b !== this.hover) { this.hover = b; c.style.cursor = b >= 0 ? 'grab' : ''; this.draw(); }
        return;
      }
      const w = c.clientWidth, hgt = c.clientHeight, b = this.drag.band;
      const type = this.band(b).type;
      const values: Record<string, number> = { [this.key(b, 'Freq')]: +this.fOf(x, w).toPrecision(4) };
      if (hasGain(type)) values[this.key(b, 'Gain')] = e.shiftKey ? this.band(b).gain : Math.round(this.dbOf(y, hgt) * 10) / 10;
      this.set(values, `EQ band ${b + 1}`, this.drag.gesture);
    });
    const end = () => { this.drag = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', e => {
      const { x, y } = pos(e);
      const b = this.bandAt(x, y);
      if (b < 0) return;
      e.preventDefault();
      const q = this.band(b).q * (e.deltaY < 0 ? 1.12 : 1 / 1.12);
      this.select(b);
      this.set({ [this.key(b, 'Q')]: +Math.min(18, Math.max(0.1, q)).toPrecision(3) }, `EQ band ${b + 1} width`, Math.floor(performance.now() / 600));
    }, { passive: false });
    c.addEventListener('dblclick', e => {
      const { x, y } = pos(e);
      const b = this.bandAt(x, y);
      if (b >= 0) { this.set({ [this.key(b, 'On')]: this.band(b).on ? 0 : 1 }, `Band ${b + 1} ${this.band(b).on ? 'off' : 'on'}`); return; }
      // An empty spot: the first band that is off becomes a bell there.
      const free = Array.from({ length: bands }, (_, i) => i).find(i => !this.band(i).on);
      if (free === undefined) { this.state.toast('All six bands are on: switch one off first'); return; }
      const w = c.clientWidth, hgt = c.clientHeight;
      this.select(free);
      this.set({ [this.key(free, 'On')]: 1, [this.key(free, 'Type')]: 3, [this.key(free, 'Freq')]: +this.fOf(x, w).toPrecision(4),
        [this.key(free, 'Gain')]: Math.round(this.dbOf(y, hgt) * 10) / 10, [this.key(free, 'Q')]: 1 }, `Add EQ band ${free + 1}`);
    });
    c.addEventListener('contextmenu', e => {
      const { x, y } = pos(e);
      const b = this.bandAt(x, y);
      if (b < 0) return;
      e.preventDefault();
      this.select(b);
      const now = this.band(b);
      contextMenu(e.clientX, e.clientY, [
        { label: now.on ? 'Switch off' : 'Switch on', action: () => this.set({ [this.key(b, 'On')]: now.on ? 0 : 1 }, `Band ${b + 1}`) },
        { label: 'Back to flat', disabled: !now.gain, action: () => this.set({ [this.key(b, 'Gain')]: 0 }, `Band ${b + 1}`) },
        null,
        ...bandTypes.map((name, i) => ({ label: name, hint: i === now.type ? '✓' : undefined, action: () => this.set({ [this.key(b, 'Type')]: i, [this.key(b, 'On')]: 1 }, `Band ${b + 1} shape`) })),
      ]);
    });
  }

  select(b: number) {
    if (b === this.selected) return;
    this.selected = b;
    this.onSelect(b);
    this.draw();
  }

  // The analysed sound's last 4096 samples.
  scope(samples: Float32Array) {
    const n = 4096, re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = (samples[i] ?? 0) * this.window[i];
    this.fft.run(re, im);
    const w = Math.max(1, Math.round(this.canvas.clientWidth));
    const cols = new Float32Array(w).fill(-120);
    for (let k = 1; k < n / 2; k++) {
      const f = k * rate / n;
      if (f < lo || f > hi) continue;
      const x = Math.min(w - 1, Math.floor(this.xOf(f, w)));
      // A sine at full scale reads 0 dB: the Hann window halves its amplitude.
      const db = 10 * Math.log10((re[k] * re[k] + im[k] * im[k]) / (n * n / 16) + 1e-20);
      if (db > cols[x]) cols[x] = db;
    }
    // Columns between bins take the nearer bin's value.
    let last = -120;
    for (let x = 0; x < w; x++) { if (cols[x] > -120) last = cols[x]; else cols[x] = last; }
    const prev = this.spectrum?.length === w ? this.spectrum : null;
    this.spectrum = prev ? cols.map((v, i) => v > prev[i] ? v : prev[i] * 0.8 + v * 0.2) : cols;
    this.draw();
  }
  clearScope() { this.spectrum = null; this.draw(); }

  draw() {
    const { ctx, w, h: hgt } = context2d(this.canvas);
    if (!w || !hgt) return;
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = css('--panel-2') || '#16181c';
    ctx.fillRect(0, 0, w, hgt);
    // Grid: octaves of 10, 0 dB and every 6 dB.
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.textBaseline = 'top';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(this.xOf(f, w)) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, hgt); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x + 3, hgt - 13);
    }
    for (let db = -18; db <= 18; db += 6) {
      const y = Math.round(this.yOf(db, hgt)) + 0.5;
      ctx.strokeStyle = db === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.06)';
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      if (db) { ctx.fillStyle = 'rgba(255,255,255,0.3)'; ctx.fillText(`${db > 0 ? '+' : ''}${db}`, 3, y - 12); }
    }
    // The sound: -90..0 dB over the whole height.
    if (this.spectrum) {
      ctx.beginPath();
      ctx.moveTo(0, hgt);
      this.spectrum.forEach((db, x) => ctx.lineTo(x, hgt - Math.max(0, Math.min(1, (db + 90) / 90)) * hgt));
      ctx.lineTo(w, hgt);
      ctx.closePath();
      ctx.fillStyle = 'rgba(140,170,220,0.16)';
      ctx.fill();
    }
    // The curve: every band that is on, added.
    const list = Array.from({ length: bands }, (_, b) => this.band(b));
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const f = this.fOf(x, w);
      let db = 0;
      for (const b of list) if (b.on && !(hasGain(b.type) && Math.abs(b.gain) < 0.01)) db += bandDb(b.type, b.freq, b.gain, b.q, f);
      const y = this.yOf(Math.max(-range * 1.5, Math.min(range * 1.5, db)), hgt);
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = css('--accent') || '#f0a040';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineWidth = 1;
    // The selected band's own shape, faint.
    const sel = list[this.selected];
    if (sel.on) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 3) {
        const y = this.yOf(Math.max(-range * 1.5, Math.min(range * 1.5, bandDb(sel.type, sel.freq, sel.gain, sel.q, this.fOf(x, w)))), hgt);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = bandColors[this.selected] + '88';
      ctx.stroke();
    }
    // Dots.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 10px "Segoe UI", sans-serif';
    list.forEach((b, i) => {
      const d = this.dot(i, w, hgt);
      const r = i === this.selected || i === this.hover ? 8 : 7;
      ctx.beginPath();
      ctx.arc(d.x, d.y, r, 0, Math.PI * 2);
      ctx.fillStyle = b.on ? bandColors[i] : 'rgba(255,255,255,0.12)';
      ctx.fill();
      if (i === this.selected) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.lineWidth = 1; }
      ctx.fillStyle = b.on ? '#0d0e10' : 'rgba(255,255,255,0.6)';
      ctx.fillText(String(i + 1), d.x, d.y + 0.5);
    });
    ctx.textAlign = 'left';
  }
}
