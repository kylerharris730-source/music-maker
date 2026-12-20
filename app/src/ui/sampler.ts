// The sampler panel (a sampler track's Sound tab) and the audio panel (an
// audio track's). The sampler shows its sample as a waveform or spectrogram:
// in chop mode with 16 slices on 16 pads, as a Pocket Operator; in classic
// mode with start, end and loop, pitched across the keyboard, as Simpler.
import { h } from '../dom';
import { control, type Control } from './knob';
import { contextMenu, context2d, editInPlace, fitCanvas } from './inline';
import { noteName } from '../piano';
import { Mic } from '../audio/mic.ts';
import { clipPart } from '../audio/warp.ts';
import { WarpStrip, followTempo, recordingOf, setClipBpm } from './warp';
import { samples, sampleRate, evenSlices, slicesAt, type SampleAudio } from '../audio/samples.ts';
import { guessTempo, keyOf, mainPitch, onsets, spectrogramPixels, strongest } from '../audio/sampletools.ts';
import { findRegion, isStretched, newSampler, padCount, padNote, secondsToBeats, type Region, type SamplerSettings, type Slice, type Track } from '../song/model.ts';
import type { ParamSpec } from '../audio/params.ts';
import type { SamplerValues } from '../song/commands.ts';
import type { Notes } from '../notes';
import type { AppState } from './state';

// The typing keys that play pads 1-16 at the keyboard's home octave (A = C4).
const padKeys = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J', 'K', 'O', 'L', 'P'];
const padColors = ['#e0795a', '#d9a15a', '#c9c05a', '#86b55f', '#5fb3a1', '#57b3c9', '#6c9bd2', '#8a8fe0',
  '#a387d6', '#c77fc9', '#d2799a', '#e07a7a', '#b8946a', '#8fb08a', '#7aa8b0', '#a0a0b8'];

const spec = (key: string, name: string, min: number, max: number, def: number, unit: ParamSpec['unit'], extra: Partial<ParamSpec> = {}): ParamSpec =>
  ({ key, name, min, max, def, unit, ...extra });
const specs = {
  gainDb: spec('gainDb', 'Gain', -30, 12, 0, 'dB'),
  fadeIn: spec('fadeIn', 'Fade in', 0, 8, 0, '', { format: v => v > 0.004 ? `${+v.toFixed(2)} beat${Math.abs(v - 1) < 0.004 ? '' : 's'}` : 'off' }),
  fadeOut: spec('fadeOut', 'Fade out', 0, 8, 0, '', { format: v => v > 0.004 ? `${+v.toFixed(2)} beat${Math.abs(v - 1) < 0.004 ? '' : 's'}` : 'off' }),
  attack: spec('attack', 'Attack', 0.5, 2000, 1, 'ms', { curve: 'log' }),
  decay: spec('decay', 'Decay', 10, 10000, 300, 'ms', { curve: 'log' }),
  sustain: spec('sustain', 'Sustain', 0, 1, 1, '%'),
  release: spec('release', 'Release', 3, 10000, 80, 'ms', { curve: 'log' }),
  root: spec('root', 'Root', 24, 108, 60, '', { integer: true, format: v => noteName(Math.round(v)) }),
  tune: spec('tune', 'Tune', -24, 24, 0, '', { format: v => `${v > 0 ? '+' : ''}${v.toFixed(Math.abs(v) < 1 && v !== 0 ? 2 : 1)} st` }),
  padPitch: spec('pitch', 'Pitch', -24, 24, 0, '', { integer: true, format: v => `${v > 0 ? '+' : ''}${Math.round(v)} st` }),
  padGain: spec('gainDb', 'Pad gain', -30, 12, 0, 'dB'),
  clipPitch: spec('pitch', 'Pitch', -24, 24, 0, '', { integer: true, format: v => `${v > 0 ? '+' : ''}${Math.round(v)} st` }),
  clipFine: spec('fine', 'Fine', -50, 50, 0, '', { integer: true, format: v => `${v > 0 ? '+' : ''}${Math.round(v)} ct` }),
};
// Envelope knobs show milliseconds; the song keeps seconds.
const inMs = new Set(['attack', 'decay', 'release']);

let gestureSeen = 0;

// Silence at either end of a take, below -50 dB, is cut (keeping 10 ms).
function trimSilence(a: SampleAudio): SampleAudio {
  const level = 10 ** (-50 / 20), pad = Math.round(0.01 * sampleRate);
  const loud = (i: number) => a.channels.some(c => Math.abs(c[i]) > level);
  let start = 0, end = a.frames;
  while (start < end && !loud(start)) start++;
  while (end > start && !loud(end - 1)) end--;
  if (end - start < 64) return a;
  start = Math.max(0, start - pad); end = Math.min(a.frames, end + pad);
  return { channels: a.channels.map(c => c.slice(start, end)), frames: end - start };
}

// One microphone for the whole app, opened on first use.
let micShared: Mic | null = null;
function micFor(state: AppState): Mic {
  micShared ??= new Mic(state.engine.context);
  return micShared;
}

function meterBar() {
  const fill = h('div.mic-level-fill');
  const el = h('div.mic-level', { title: 'Input level' }, fill);
  return { el, set: (peak: number) => {
    const db = 20 * Math.log10(Math.max(peak, 1e-5));
    fill.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
    fill.classList.toggle('hot', peak > 0.9);
  } };
}

// The record button, input choice and level meter shared by both panels.
class MicControls {
  readonly element: HTMLElement;
  readonly button: HTMLButtonElement;
  private inputs: HTMLSelectElement;
  private meter = meterBar();
  private time = h('span.mic-time');
  private timer = 0;
  constructor(private state: AppState, label: string, private onToggle: () => void) {
    this.button = h('button.record-sample', { title: label }, h('span.dot'), 'Record') as HTMLButtonElement;
    this.button.addEventListener('click', () => this.onToggle());
    this.inputs = h('select.mic-input', { 'aria-label': 'Input', title: 'Which input to record' }, h('option', { value: '' }, 'Default input')) as HTMLSelectElement;
    this.inputs.addEventListener('focus', () => void this.listInputs());
    this.inputs.addEventListener('change', () => { localStorage.setItem('mic.input', this.inputs.value); if (micFor(state).open) void this.open(); });
    this.element = h('div.mic-controls', {}, this.button, this.inputs, this.meter.el, this.time);
  }
  private async listInputs() {
    const list = await Mic.inputs();
    const keep = this.inputs.value || localStorage.getItem('mic.input') || '';
    this.inputs.replaceChildren(h('option', { value: '' }, 'Default input'),
      ...list.filter(d => d.deviceId && d.deviceId !== 'default').map(d => h('option', { value: d.deviceId }, d.label || 'Input')));
    this.inputs.value = keep;
  }
  async open() {
    const mic = micFor(this.state);
    await mic.openInput(localStorage.getItem('mic.input') || undefined);
    mic.onLevel = p => this.meter.set(p);
    void this.listInputs();
  }
  recording(on: boolean) {
    this.button.classList.toggle('on', on);
    this.button.lastChild!.textContent = on ? 'Stop' : 'Record';
    clearInterval(this.timer);
    this.time.textContent = '';
    if (on) {
      const t0 = performance.now();
      this.timer = window.setInterval(() => { this.time.textContent = `${((performance.now() - t0) / 1000).toFixed(1)} s`; }, 100);
    }
  }
}

export class SamplerPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private notes: Notes;
  private head = h('div.sampler-head');
  private canvas = h('canvas.sample-view', { tabindex: '0', 'aria-label': 'Sample: drag the edges to cut' }) as HTMLCanvasElement;
  private pads = h('div.pads', { role: 'group', 'aria-label': 'Pads' });
  private side = h('div.sampler-controls');
  private empty = h('div.sampler-empty');
  private redraw: () => void;
  private controls: Control[] = [];
  private built = '';
  private selectedPad = 0;
  private view: 'wave' | 'spectrum' = (localStorage.getItem('sampler.view') as 'wave' | 'spectrum') ?? 'wave';
  private range: [number, number] | null = null;      // frames shown, null: the whole sample
  private drag: { kind: string; pad: number; frame0: number; x0: number; moved: boolean } | null = null;
  private spectrum: { key: string; image: ImageData } | null = null;
  private lit = new Set<number>();
  private mic: MicControls;

  constructor(state: AppState, notes: Notes) {
    this.state = state;
    this.notes = notes;
    this.mic = new MicControls(state, 'Record a sample from the microphone into this sampler', () => void this.toggleRecord());
    this.element = h('div.sampler-panel', {}, this.head,
      h('div.sampler-body', {},
        h('div.sampler-main', {}, h('div.sample-view-wrap', {}, this.canvas, this.empty), this.side),
        this.pads));
    this.redraw = fitCanvas(this.canvas, () => this.draw());
    this.bindCanvas();
    state.on(() => this.update());
  }

  private get track(): Track | null {
    const t = this.state.selectedTrack;
    return t?.kind === 'sampler' ? t : null;
  }
  private get settings(): SamplerSettings { return this.track?.sampler ?? newSampler(); }
  private get audio(): SampleAudio | undefined {
    const s = this.settings;
    return s.sample === null ? undefined : samples.of(this.state.song, s.sample);
  }

  private set(values: SamplerValues, label: string, merge?: string) {
    const t = this.track;
    if (t) this.state.do({ type: 'setSampler', id: t.id, values }, label, merge);
  }

  update() {
    const t = this.track;
    if (!t) return;
    const s = this.settings;
    const key = `${t.id}:${s.mode}:${s.sample}:${this.selectedPad}:${this.view}:${this.state.song.samples.length}:${s.slices.length}:${s.oneShot}:${s.choke}:${s.loop}:${s.reverse}:${!!this.audio}`;
    if (key !== this.built) { this.built = key; this.build(); }
    else for (const c of this.controls) c.update();
    this.updatePads();
    this.redraw();
  }

  // ---- layout ---------------------------------------------------------------------
  private build() {
    const t = this.track!;
    const s = this.settings;
    const st = this.state;
    const sampleSelect = h('select', { 'aria-label': 'Sample', title: 'The sample this sampler plays' },
      h('option', { value: '' }, st.song.samples.length ? 'Choose a sample…' : 'No samples yet'),
      ...st.song.samples.map(x => h('option', { value: String(x.id) }, x.name))) as HTMLSelectElement;
    sampleSelect.value = s.sample === null ? '' : String(s.sample);
    sampleSelect.addEventListener('change', () => {
      const id = Number(sampleSelect.value);
      const audio = samples.of(st.song, id);
      if (!sampleSelect.value || !audio) return;
      this.range = null;
      this.set(st.sampling.initialSampler(audio, s.mode, id), 'Change sample');
    });
    const open = h('button.small', { title: 'Load an audio file into this sampler' }, 'Open file…');
    open.addEventListener('click', async () => {
      const [f] = await st.sampling.pick(false);
      if (!f) return;
      try { this.range = null; await st.sampling.toSampler(await st.sampling.readFile(f), t.id); }
      catch (err) { st.toast(`Could not load ${f.name}: ${(err as Error).message}`); }
    });
    const modes = (['chop', 'classic'] as const).map(m => {
      const b = h('button', { 'aria-pressed': String(s.mode === m), title: m === 'chop' ? '16 slices on 16 pads, as a Pocket Operator' : 'One sound pitched across the keyboard, as Simpler' }, m === 'chop' ? 'Chop' : 'Classic');
      b.addEventListener('click', () => {
        if (this.settings.mode === m) return;
        const audio = this.audio;
        const values: SamplerValues = { mode: m };
        // A first visit to a mode sets it up for the sample.
        if (audio && s.sample !== null) {
          if (m === 'chop' && !s.slices.length) Object.assign(values, st.sampling.initialSampler(audio, 'chop', s.sample));
          if (m === 'classic' && s.end - s.start < 2) Object.assign(values, st.sampling.initialSampler(audio, 'classic', s.sample));
          values.mode = m;
        }
        this.set(values, m === 'chop' ? 'Chop mode' : 'Classic mode');
      });
      return b;
    });
    const views = (['wave', 'spectrum'] as const).map(v => {
      const b = h('button', { 'aria-pressed': String(this.view === v), title: v === 'wave' ? 'Waveform' : 'Spectrogram: low notes at the bottom, highs at the top, loud is bright' }, v === 'wave' ? 'Wave' : 'Spectrum');
      b.addEventListener('click', () => { this.view = v; localStorage.setItem('sampler.view', v); this.update(); });
      return b;
    });
    const info = s.sample !== null ? st.song.samples.find(x => x.id === s.sample) : undefined;
    const name = h('button.sample-name', { title: 'Rename this sample' }, info?.name ?? '');
    name.addEventListener('click', () => info && editInPlace(name, info.name, text => {
      if (text?.trim()) st.do({ type: 'updateSample', id: info.id, name: text.trim() });
    }));
    this.head.replaceChildren(
      h('div.row', {}, h('div.segmented', { role: 'group', 'aria-label': 'Sampler mode' }, ...modes),
        sampleSelect, open, this.mic.element),
      h('div.row', {},
        info ? h('span.muted-text', {}, `${(info.frames / sampleRate).toFixed(2)} s · ${info.channels === 2 ? 'stereo' : 'mono'}${info.source ? ` · ${info.source}` : ''}`) : null,
        h('div.segmented', { role: 'group', 'aria-label': 'View' }, ...views),
        h('button.small.quiet', { title: 'Show the whole sample (Ctrl+wheel zooms)', onclick: () => { this.range = null; this.redraw(); } }, 'Fit')));

    const audio = this.audio;
    this.empty.replaceChildren(...(audio ? [] : [h('p', {}, s.sample === null
      ? 'Open a file, drop one here, record, or choose a sample. Right-click a clip on the timeline to chop it.'
      : samples.missing.has(this.state.song.samples.find(x => x.id === s.sample)?.file ?? '') ? 'This sample’s file is missing from the song folder.' : 'Loading the sample…')]));
    this.empty.hidden = !!audio;

    // Knobs.
    this.controls = [];
    const knob = (sp: ParamSpec, get: () => number, put: (v: number) => SamplerValues) => {
      const c = control({
        spec: sp, size: 40, get,
        set: (v, gesture) => { gestureSeen = gesture; this.set(put(v), sp.name, `sampler:${t.id}:${sp.key}:${gesture}`); },
      });
      this.controls.push(c);
      return c.element;
    };
    const envKnob = (k: 'attack' | 'decay' | 'sustain' | 'release') =>
      knob(specs[k], () => inMs.has(k) ? this.settings[k] * 1000 : this.settings[k], v => ({ [k]: inMs.has(k) ? v / 1000 : v }));
    const toggle = (label: string, on: boolean, title: string, put: SamplerValues) => {
      const b = h('button.toggle.small', { 'aria-pressed': String(on), title }, label);
      b.addEventListener('click', () => this.set(put, label));
      return b;
    };
    const groups: HTMLElement[] = [];
    if (s.mode === 'chop') {
      const pad = this.selectedPad;
      const slice = (): Slice | undefined => this.settings.slices[pad];
      const putSlice = (change: Partial<Slice>): SamplerValues => {
        const slices = [...this.settings.slices];
        if (!slices[pad]) return {};
        slices[pad] = { ...slices[pad], ...change };
        return { slices };
      };
      groups.push(h('div.sampler-group', {},
        h('div.caption', {}, 'Chop'),
        h('div.row', {},
          h('button.small', { title: 'Cut at the 16 strongest hits', onclick: () => this.chop('hits') }, 'At hits'),
          h('button.small', { title: '16 equal slices of what is shown', onclick: () => this.chop(16) }, '16 even'),
          h('button.small', { title: '8 equal slices of what is shown', onclick: () => this.chop(8) }, '8 even'),
          h('button.small.quiet', { title: 'Remove every slice', onclick: () => this.set({ slices: [] }, 'Clear slices') }, 'Clear')),
        h('div.row', {},
          toggle('One-shot', s.oneShot, 'A pad plays its whole slice however briefly you press it', { oneShot: !s.oneShot }),
          toggle('Choke', s.choke, 'A new pad cuts the one playing', { choke: !s.choke }))));
      groups.push(h('div.sampler-group', {},
        h('div.caption', {}, `Pad ${pad + 1}${slice() ? '' : ' (empty)'}`),
        h('div.knobs', {},
          knob(specs.padPitch, () => slice()?.pitch ?? 0, v => putSlice({ pitch: Math.round(v) })),
          knob(specs.padGain, () => slice()?.gainDb ?? 0, v => putSlice({ gainDb: v }))),
        h('div.row', {}, toggle('Reverse', !!slice()?.reverse, 'Play this slice backwards', putSlice({ reverse: !slice()?.reverse })))));
    } else {
      groups.push(h('div.sampler-group', {},
        h('div.caption', {}, 'Pitch'),
        h('div.knobs', {},
          knob(specs.root, () => this.settings.root, v => ({ root: Math.round(v) })),
          knob(specs.tune, () => this.settings.tune, v => ({ tune: Math.round(v * 100) / 100 }))),
        h('div.row', {},
          h('button.small', { title: 'Set the root to the pitch the sample sings', onclick: () => this.findPitch() }, 'Find pitch'),
          toggle('Loop', s.loop, 'Hold the note by looping the marked stretch', { loop: !s.loop }),
          toggle('Reverse', s.reverse, 'Play backwards', { reverse: !s.reverse }),
          toggle('Choke', s.choke, 'One note at a time', { choke: !s.choke }))));
    }
    groups.push(h('div.sampler-group', {},
      h('div.caption', {}, 'Envelope'),
      h('div.knobs', {}, knob(specs.gainDb, () => this.settings.gainDb, v => ({ gainDb: v })),
        envKnob('attack'), envKnob('decay'), envKnob('sustain'), envKnob('release'))));
    this.side.replaceChildren(...groups);

    // Pads: 4 × 4, pad 1 at the top left.
    this.pads.hidden = s.mode !== 'chop';
    this.pads.replaceChildren(...Array.from({ length: padCount }, (_, i) => {
      const b = h('button.pad', { dataset: { pad: String(i) }, title: `Pad ${i + 1}: note ${noteName(padNote + i)}, key ${padKeys[i]}` },
        h('span.pad-number', {}, String(i + 1)), h('span.pad-key', {}, padKeys[i]));
      b.style.setProperty('--pad', padColors[i]);
      b.addEventListener('pointerdown', e => {
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        this.selectPad(i);
        this.notes.press(padNote + i, 110);
      });
      const up = () => this.notes.release(padNote + i);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('contextmenu', e => {
        e.preventDefault();
        contextMenu(e.clientX, e.clientY, [
          { label: 'Clear this pad', disabled: !this.settings.slices[i], action: () => {
            const slices = [...this.settings.slices];
            slices.splice(i, 1);
            this.set({ slices }, 'Clear pad');
          } },
        ]);
      });
      return b;
    }));
  }

  private updatePads() {
    const s = this.settings;
    this.pads.querySelectorAll<HTMLElement>('.pad').forEach((b, i) => {
      b.classList.toggle('empty', !s.slices[i]);
      b.classList.toggle('selected', i === this.selectedPad);
      b.classList.toggle('down', this.lit.has(padNote + i));
    });
  }

  // Lights a pad when its note plays from any keyboard.
  light(note: number, down: boolean) {
    if (down) this.lit.add(note); else this.lit.delete(note);
    const i = note - padNote;
    if (this.track && i >= 0 && i < padCount) {
      if (down && this.settings.mode === 'chop' && i !== this.selectedPad && this.settings.slices[i]) this.selectPad(i);
      this.updatePads();
    }
  }

  private selectPad(i: number) {
    if (this.selectedPad === i) return;
    this.selectedPad = i;
    this.update();
  }

  // ---- actions --------------------------------------------------------------------
  private chop(how: 'hits' | number) {
    const audio = this.audio;
    if (!audio) return;
    const [a, b] = this.range ?? [0, audio.frames];
    if (how === 'hits') {
      const hits = onsets(audio, a, b);
      if (hits.length < 2) { this.state.toast('No clear hits in what is shown: try even slices'); return; }
      this.set({ slices: slicesAt(strongest(hits, padCount).map(x => x.frame), b) }, 'Chop at hits');
      this.state.toast(`${Math.min(padCount, hits.length)} slices at hits`);
    } else {
      this.set({ slices: evenSlices(a, b, how) }, `Chop ${how} even`);
    }
  }

  private findPitch() {
    const audio = this.audio;
    if (!audio) return;
    const s = this.settings;
    const p = mainPitch(audio, s.start, s.end);
    if (!p) { this.state.toast('No steady pitch found: set the root by ear'); return; }
    this.set({ root: p.note, tune: -p.cents / 100 }, 'Find pitch');
    this.state.toast(`Sounds like ${p.name}${p.cents ? ` ${p.cents > 0 ? '+' : ''}${p.cents} cents` : ''}`);
  }

  private async toggleRecord() {
    const st = this.state;
    const mic = micFor(st);
    try {
      if (mic.recording) {
        const take = await mic.stop();
        this.mic.recording(false);
        if (!take || take.audio.frames < 256) { st.toast('Nothing was recorded'); return; }
        const n = st.song.samples.filter(s => s.source === 'Microphone').length + 1;
        this.range = null;
        await st.sampling.useInSampler(trimSilence(take.audio), `Recording ${n}`, 'Microphone', this.track?.id ?? null);
        return;
      }
      if (!mic.open) await this.mic.open();
      mic.start();
      this.mic.recording(true);
    } catch (err) {
      this.mic.recording(false);
      st.toast(`Microphone: ${(err as Error).message}`);
    }
  }

  // ---- the sample view --------------------------------------------------------------
  private shown(audio: SampleAudio): [number, number] {
    const [a, b] = this.range ?? [0, audio.frames];
    return [Math.max(0, a), Math.min(audio.frames, Math.max(a + 64, b))];
  }
  private xOf(frame: number, w: number, a: number, b: number) { return (frame - a) / (b - a) * w; }
  private frameOf(x: number, w: number, a: number, b: number) { return a + x / w * (b - a); }

  private draw() {
    const { ctx, w, h: height } = context2d(this.canvas);
    ctx.fillStyle = '#121317';
    ctx.fillRect(0, 0, w, height);
    const audio = this.audio;
    if (!audio || !this.track) return;
    const [a, b] = this.shown(audio);
    const s = this.settings;
    const info = this.state.song.samples.find(x => x.id === s.sample)!;
    if (this.view === 'spectrum') {
      const dpr = devicePixelRatio || 1;
      const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(height * dpr));
      const key = `${info.file}:${a}:${b}:${pw}:${ph}`;
      if (this.spectrum?.key !== key) {
        // Wide views are coarse; the picture is drawn at most 1200 columns wide and scaled.
        const cw = Math.min(pw, 1200), chh = Math.min(ph, 400);
        const px = spectrogramPixels(audio, Math.floor(a), Math.ceil(b), cw, chh);
        this.spectrum = { key, image: new ImageData(px as unknown as Uint8ClampedArray<ArrayBuffer>, cw, chh) };
      }
      const img = this.spectrum.image;
      const tmp = new OffscreenCanvas(img.width, img.height);
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(tmp, 0, 0, w, height);
      // Octave lines at C notes, labelled.
      ctx.font = '10px "Segoe UI", sans-serif';
      const lo = Math.log(30), hi = Math.log(20000);
      for (const [hz, label] of [[65.4, 'C2'], [261.6, 'C4'], [1046.5, 'C6'], [4186, 'C8'], [10000, '10k']] as [number, string][]) {
        const y = (1 - (Math.log(hz) - lo) / (hi - lo)) * height;
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(0, y, w, 1);
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillText(label, 4, y - 3);
      }
    } else {
      const framesPerPx = (b - a) / w;
      const bucket = samples.bucketSize(framesPerPx);
      const peaks = samples.peaks(info.file, framesPerPx)!;
      const mid = height / 2;
      ctx.fillStyle = '#25272e';
      ctx.fillRect(0, mid, w, 1);
      ctx.fillStyle = 'rgba(214,220,230,0.8)';
      for (let px = 0; px < w; px++) {
        const f0 = a + px * framesPerPx;
        let lo = 0, hi = 0;
        if (framesPerPx < bucket) {
          // Zoomed in past the peak cache: read the samples themselves.
          for (let f = Math.floor(f0); f < Math.ceil(f0 + framesPerPx) + 1 && f < audio.frames; f++) for (const c of audio.channels) { lo = Math.min(lo, c[f]); hi = Math.max(hi, c[f]); }
        } else {
          const b0 = Math.floor(f0 / bucket), b1 = Math.max(b0 + 1, Math.floor((f0 + framesPerPx) / bucket));
          for (let k = b0; k < b1 && k * 2 < peaks.length; k++) { lo = Math.min(lo, peaks[k * 2]); hi = Math.max(hi, peaks[k * 2 + 1]); }
        }
        const y0 = mid - hi * mid * 0.95, y1 = mid - lo * mid * 0.95;
        ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
      }
    }
    // Overlays.
    ctx.font = '600 11px "Segoe UI", sans-serif';
    ctx.textBaseline = 'top';
    if (s.mode === 'chop') {
      s.slices.forEach((x, i) => {
        const x0 = this.xOf(x.start, w, a, b), x1 = this.xOf(x.end, w, a, b);
        if (x1 < 0 || x0 > w) return;
        const sel = i === this.selectedPad;
        ctx.fillStyle = withAlpha(padColors[i], sel ? 0.28 : 0.12);
        ctx.fillRect(x0, 0, x1 - x0, height);
        ctx.fillStyle = withAlpha(padColors[i], 0.95);
        ctx.fillRect(Math.round(x0), 0, sel ? 2 : 1, height);
        ctx.fillRect(x0, 0, Math.max(14, Math.min(22, x1 - x0)), 15);
        ctx.fillStyle = '#0d0e10';
        ctx.fillText(String(i + 1), x0 + 3, 2);
        if (sel) { ctx.fillStyle = withAlpha(padColors[i], 0.9); ctx.fillRect(Math.round(x1) - 2, 0, 2, height); }
      });
    } else {
      const shade = (from: number, to: number) => { ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(this.xOf(from, w, a, b), 0, this.xOf(to, w, a, b) - this.xOf(from, w, a, b), height); };
      shade(a, s.start);
      shade(s.end, b);
      ctx.fillStyle = '#ff8a3d';
      for (const f of [s.start, s.end]) ctx.fillRect(Math.round(this.xOf(f, w, a, b)) - 1, 0, 2, height);
      ctx.fillText('S', this.xOf(s.start, w, a, b) + 4, 2);
      ctx.fillText('E', this.xOf(s.end, w, a, b) - 12, 2);
      if (s.loop) {
        const l0 = this.xOf(s.loopStart, w, a, b), l1 = this.xOf(s.loopEnd, w, a, b);
        ctx.fillStyle = 'rgba(111,195,178,0.14)';
        ctx.fillRect(l0, height - 18, l1 - l0, 18);
        ctx.fillStyle = '#6fc3b2';
        ctx.fillRect(Math.round(l0), height - 18, 2, 18);
        ctx.fillRect(Math.round(l1) - 2, height - 18, 2, 18);
        ctx.fillText('loop', l0 + 5, height - 15);
      }
    }
    // Time ruler.
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.textBaseline = 'bottom';
    const secs = (b - a) / sampleRate;
    const step = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find(x => secs / x <= 10) ?? 120;
    for (let t = Math.ceil(a / sampleRate / step) * step; t * sampleRate < b; t += step) {
      const x = this.xOf(t * sampleRate, w, a, b);
      ctx.fillRect(x, height - 4, 1, 4);
      ctx.fillText(`${+t.toFixed(2)}s`, x + 2, height - 4);
    }
  }

  // Which edge or slice is under x.
  private hit(x: number, w: number, a: number, b: number): { kind: string; pad: number } | null {
    const s = this.settings;
    const near = (f: number) => Math.abs(this.xOf(f, w, a, b) - x) < 6;
    if (s.mode === 'chop') {
      const sel = s.slices[this.selectedPad];
      if (sel && near(sel.end)) return { kind: 'end', pad: this.selectedPad };
      if (sel && near(sel.start)) return { kind: 'start', pad: this.selectedPad };
      for (let i = s.slices.length - 1; i >= 0; i--) if (near(s.slices[i].start)) return { kind: 'start', pad: i };
      for (let i = s.slices.length - 1; i >= 0; i--) {
        const f = this.frameOf(x, w, a, b);
        if (f >= s.slices[i].start && f < s.slices[i].end) return { kind: 'slice', pad: i };
      }
      return null;
    }
    if (s.loop && near(s.loopStart)) return { kind: 'loopStart', pad: -1 };
    if (s.loop && near(s.loopEnd)) return { kind: 'loopEnd', pad: -1 };
    if (near(s.start)) return { kind: 'start', pad: -1 };
    if (near(s.end)) return { kind: 'end', pad: -1 };
    return null;
  }

  // Edges land on the nearest point where the wave crosses zero, unless Shift is held.
  private zeroNear(frame: number, free: boolean): number {
    const audio = this.audio!;
    frame = Math.max(0, Math.min(audio.frames, Math.round(frame)));
    if (free) return frame;
    const c = audio.channels[0];
    for (let d = 0; d < 256; d++) {
      for (const f of [frame - d, frame + d]) if (f > 0 && f < audio.frames && (c[f - 1] <= 0) !== (c[f] <= 0)) return f;
    }
    return frame;
  }

  private bindCanvas() {
    const c = this.canvas;
    const geo = () => { const audio = this.audio; if (!audio) return null; const [a, b] = this.shown(audio); return { w: c.clientWidth, a, b }; };
    const xOfEvent = (e: MouseEvent) => e.clientX - c.getBoundingClientRect().left;
    c.addEventListener('pointerdown', e => {
      const g = geo();
      if (!g || e.button !== 0) return;
      c.focus();
      const x = xOfEvent(e);
      const hit = this.hit(x, g.w, g.a, g.b);
      c.setPointerCapture(e.pointerId);
      if (hit?.kind === 'slice') {
        this.selectPad(hit.pad);
        this.notes.press(padNote + hit.pad, 110);
        this.drag = { kind: 'audition', pad: hit.pad, frame0: 0, x0: x, moved: false };
        return;
      }
      if (hit) {
        this.drag = { kind: hit.kind, pad: hit.pad, frame0: this.frameOf(x, g.w, g.a, g.b), x0: x, moved: false };
        if (hit.pad >= 0) this.selectPad(hit.pad);
        this.state.history.begin('Move sample edge');
        return;
      }
      // Empty space: in chop mode a click starts a new slice there, if a pad is free.
      if (this.settings.mode === 'chop') {
        const s = this.settings;
        if (s.slices.length >= padCount) { this.state.toast('All 16 pads are used: clear one first'); return; }
        const f = this.zeroNear(this.frameOf(x, g.w, g.a, g.b), e.shiftKey);
        const next = s.slices.map(x => x.start).filter(x => x > f).sort((p, q) => p - q)[0] ?? this.audio!.frames;
        const slices = [...s.slices, { start: f, end: next }];
        this.selectedPad = slices.length - 1;
        this.set({ slices }, 'Add slice');
      }
    });
    c.addEventListener('pointermove', e => {
      const g = geo();
      if (!g) return;
      const x = xOfEvent(e);
      const d = this.drag;
      if (!d) {
        const hit = this.hit(x, g.w, g.a, g.b);
        c.style.cursor = hit && hit.kind !== 'slice' ? 'ew-resize' : hit ? 'pointer' : this.settings.mode === 'chop' ? 'copy' : 'default';
        return;
      }
      if (d.kind === 'audition') return;
      d.moved = true;
      const f = this.zeroNear(this.frameOf(x, g.w, g.a, g.b), e.shiftKey);
      const s = this.state.history.gestureBase.tracks.find(t => t.id === this.track?.id)?.sampler;
      if (!s) return;
      let values: SamplerValues;
      if (this.settings.mode === 'chop') {
        const slices = [...s.slices];
        const x0 = slices[d.pad];
        if (!x0) return;
        slices[d.pad] = d.kind === 'start' ? { ...x0, start: Math.min(f, x0.end - 32) } : { ...x0, end: Math.max(f, x0.start + 32) };
        values = { slices };
      } else {
        values = { [d.kind]: f } as SamplerValues;
      }
      this.state.history.preview([{ type: 'setSampler', id: this.track!.id, values }]);
    });
    const up = () => {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.kind === 'audition') this.notes.release(padNote + d.pad);
      else this.state.history.commit();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => {
      const g = geo();
      if (!g) return;
      e.preventDefault();
      const audio = this.audio!;
      const span = g.b - g.a;
      if (e.ctrlKey || !this.range) {
        const at = this.frameOf(xOfEvent(e), g.w, g.a, g.b);
        const next = Math.max(256, Math.min(audio.frames, span * Math.exp(e.deltaY * 0.002)));
        const a = Math.max(0, Math.min(audio.frames - next, at - (at - g.a) * next / span));
        this.range = next >= audio.frames ? null : [a, a + next];
      } else {
        const shift = (e.deltaX || e.deltaY) * span / g.w;
        const a = Math.max(0, Math.min(audio.frames - span, g.a + shift));
        this.range = [a, a + span];
      }
      this.redraw();
    }, { passive: false });
    c.addEventListener('keydown', e => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.settings.mode === 'chop' && this.settings.slices[this.selectedPad]) {
        const slices = [...this.settings.slices];
        slices.splice(this.selectedPad, 1);
        this.set({ slices }, 'Clear pad');
        e.preventDefault();
        e.stopPropagation();
      }
    });
    // Files dropped on the view load into this sampler.
    const wrap = c.parentElement ?? c;
    wrap.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    wrap.addEventListener('drop', async e => {
      const f = e.dataTransfer?.files[0];
      if (!f || !this.track) return;
      e.preventDefault();
      try { this.range = null; await this.state.sampling.toSampler(await this.state.sampling.readFile(f), this.track.id); }
      catch (err) { this.state.toast(`Could not load ${f.name}: ${(err as Error).message}`); }
    });
  }
}

// An audio track's panel: the selected clip, and recording onto the track.
export class AudioPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private body = h('div.audio-body');
  private mic: MicControls;
  private take: { trackId: number; playFrom: number } | null = null;
  private controls: Control[] = [];
  private built = '';
  private strip: WarpStrip | null = null;
  private detected = new Map<string, string>();

  constructor(state: AppState) {
    this.state = state;
    this.mic = new MicControls(state, 'Record from the microphone onto this track, from the playhead, as the song plays', () => void this.toggleRecord());
    this.element = h('div.audio-panel', {}, this.body);
    state.on(() => this.update());
  }

  private get track(): Track | null {
    const t = this.state.selectedTrack;
    return t?.kind === 'audio' ? t : null;
  }
  private get clip(): Region | null {
    const t = this.track;
    if (!t) return null;
    const editing = this.state.editingRegion;
    if (editing && editing.track.id === t.id && editing.region.audio) return editing.region;
    const selected = t.regions.find(r => this.state.selectedRegions.has(r.id) && r.audio);
    return selected ?? null;
  }

  update() {
    const t = this.track;
    if (!t) return;
    const r = this.clip;
    const key = `${t.id}:${r?.id}:${r?.audio?.sample}:${this.state.song.samples.length}`;
    if (key === this.built) { for (const c of this.controls) c.update(); this.updateInfo(); this.strip?.draw(); return; }
    this.built = key;
    const st = this.state;
    this.controls = [];
    this.strip = null;
    const importButton = h('button', { title: 'Import audio files onto this track at the playhead' }, 'Import file…');
    importButton.addEventListener('click', async () => {
      const list = await st.sampling.pick();
      if (!list.length) return;
      try { await st.sampling.toTimeline(await Promise.all(list.map(f => st.sampling.readFile(f))), st.playhead, t.id); }
      catch (err) { st.toast(`Could not import: ${(err as Error).message}`); }
    });
    const recordRow = h('div.sampler-group', {},
      h('div.caption', {}, 'Record onto this track'),
      this.mic.element,
      h('p.muted-text', {}, 'Plays the song from the playhead and records the input; press Stop (or Space) to finish. Headphones keep the song out of the take.'));
    let clipGroup: HTMLElement;
    if (r?.audio) {
      const gain = control({
        spec: specs.gainDb, size: 40, get: () => this.clip?.audio?.gainDb ?? 0,
        set: (v, gesture) => { const c = this.clip; if (c) st.do({ type: 'updateRegion', id: c.id, props: { audio: { gainDb: v } } }, 'Clip gain', `clipgain:${c.id}:${gesture}`); },
      });
      // Fades, in beats; also dragged by the handles at the top of the clip.
      const fade = (side: 'fadeIn' | 'fadeOut') => control({
        spec: specs[side], size: 40, get: () => this.clip?.audio?.[side] ?? 0,
        set: (v, gesture) => { const c = this.clip; if (c) st.do({ type: 'updateRegion', id: c.id, props: { audio: { [side]: v } } }, side === 'fadeIn' ? 'Fade in' : 'Fade out', `${side}:${c.id}:${gesture}`); },
      });
      const fadeIn = fade('fadeIn'), fadeOut = fade('fadeOut');
      // Pitch in whole semitones and cents, without changing the timing.
      const pitchOf = () => this.clip?.audio?.pitch ?? 0;
      const setPitch = (v: number, gesture: number) => { const c = this.clip; if (c) st.do({ type: 'updateRegion', id: c.id, props: { audio: { pitch: v } } }, 'Clip pitch', `clippitch:${c.id}:${gesture}`); };
      const semis = control({ spec: specs.clipPitch, size: 40, get: () => Math.round(pitchOf()), set: (v, g) => setPitch(Math.round(v) + (pitchOf() - Math.round(pitchOf())), g) });
      const fine = control({ spec: specs.clipFine, size: 40, get: () => Math.round((pitchOf() - Math.round(pitchOf())) * 100), set: (v, g) => setPitch(Math.round(pitchOf()) + Math.round(v) / 100, g) });
      this.controls.push(gain, fadeIn, fadeOut, semis, fine);
      // Following the song's tempo.
      const follow = h('input.follow-tempo', { type: 'checkbox' }) as HTMLInputElement;
      follow.addEventListener('change', () => { const c = this.clip; if (c) followTempo(st, c, follow.checked); });
      const bpm = h('input.clip-bpm', { type: 'number', min: '20', max: '400', step: '0.01', 'aria-label': 'The clip’s own tempo', title: 'The tempo the recording was played at. Correct it if the guess is off: the clip keeps the same stretch of recording.' }) as HTMLInputElement;
      bpm.addEventListener('change', () => { const c = this.clip; if (c) setClipBpm(st, c, Number(bpm.value)); });
      const mode = h('select.clip-stretch', { 'aria-label': 'How to stretch', title: 'Beats keeps hits sharp (drums, plucks); Tones keeps held notes and voices smooth' },
        h('option', { value: 'beats' }, 'Beats'), h('option', { value: 'tones' }, 'Tones')) as HTMLSelectElement;
      mode.addEventListener('change', () => { const c = this.clip; if (c) st.do({ type: 'updateRegion', id: c.id, props: { audio: { stretch: mode.value as 'beats' | 'tones' } } }, 'Stretch mode'); });
      this.strip = new WarpStrip(st, () => this.clip);
      clipGroup = h('div.sampler-group', {},
        h('div.caption', {}, `Clip “${r.name || 'untitled'}”`),
        h('div.clip-info'),
        h('div.knobs', {}, gain.element, fadeIn.element, fadeOut.element, semis.element, fine.element),
        h('div.row.tempo-row', {},
          h('label.check', { title: 'Stretch the clip to stay in time with the song as its tempo changes' }, follow, 'Follow tempo'),
          bpm, h('span.muted-text', {}, 'BPM'), mode),
        this.strip.element,
        h('div.clip-detect.muted-text'),
        h('div.row', {},
          h('button.small', { title: 'Chop this clip across 16 pads on a new sampler track', onclick: () => void this.chop() }, 'Chop in a sampler'),
          h('button.small', { title: 'Play this clip pitched across the keyboard on a new sampler track', onclick: () => void this.chop('classic') }, 'Pitch it in a sampler')));
    } else {
      clipGroup = h('div.sampler-group', {}, h('div.caption', {}, 'Clip'), h('p.muted-text', {}, 'Click a clip to see it here. Drop audio files on the timeline, or double-click this track’s row to import.'));
    }
    this.body.replaceChildren(h('div.row', {}, importButton), h('div.audio-groups', {}, clipGroup, recordRow));
    this.updateInfo();
  }

  private updateInfo() {
    const r = this.clip;
    const box = this.body.querySelector('.clip-info');
    if (!box || !r?.audio) return;
    const info = this.state.song.samples.find(s => s.id === r.audio!.sample);
    const len = r.length * 60 / this.state.song.tempo;
    box.textContent = `${info?.name ?? 'missing sample'} · from ${r.audio.offset.toFixed(2)} s · ${len.toFixed(2)} s long`;
    const stretched = isStretched(r.audio);
    const follow = this.body.querySelector('.follow-tempo') as HTMLInputElement | null;
    const bpm = this.body.querySelector('.clip-bpm') as HTMLInputElement | null;
    const mode = this.body.querySelector('.clip-stretch') as HTMLSelectElement | null;
    if (follow) follow.checked = stretched;
    if (bpm) { bpm.disabled = !stretched; if (document.activeElement !== bpm) bpm.value = stretched ? String(+r.audio.bpm!.toFixed(2)) : ''; }
    if (mode) { mode.value = r.audio.stretch ?? 'beats'; mode.disabled = !stretched && !r.audio.pitch; }
    const detect = this.body.querySelector('.clip-detect');
    if (detect) detect.textContent = this.detect(r);
  }

  // The tempo and key the clip's stretch of recording sounds like (worked out once).
  private detect(r: Region): string {
    const rec = recordingOf(this.state.song, r);
    if (!rec?.audio || !r.audio) return '';
    const from = Math.round(r.audio.offset * sampleRate);
    const to = Math.min(rec.audio.frames, from + Math.round(r.length * 60 / this.state.song.tempo * sampleRate));
    const key = `${rec.info.file}:${from}:${to}`;
    let text = this.detected.get(key);
    if (text === undefined) {
      const bpm = to - from > sampleRate * 1.5 ? guessTempo(rec.audio, from, to) : null;
      const k = keyOf(rec.audio, from, to);
      const parts = [bpm ? `about ${+bpm.toFixed(1)} BPM` : '', k && k.sure > 0.02 ? `in ${k.name}${k.sure < 0.06 ? ' (a guess)' : ''}` : ''].filter(Boolean);
      text = parts.length ? `Sounds ${parts.join(', ')}.` : '';
      this.detected.set(key, text);
    }
    return text;
  }

  private async chop(mode: 'chop' | 'classic' = 'chop') {
    const st = this.state;
    const r = this.clip;
    const info = r?.audio && st.song.samples.find(s => s.id === r.audio!.sample);
    const part = r?.audio && clipPart(st.song, r.audio, r.length);
    if (!r || !info || !part) return;
    const id = await st.sampling.useInSampler(part, r.name || info.name, info.source, null, mode);
    st.selectTrack(id);
    st.history.setView({ panel: 'sound' });
  }

  // Recording a take: the song plays from the playhead while the input is
  // recorded; the take lands where it was played, less the round trip through
  // the sound card (an estimate; drag the clip to fine-tune).
  private async toggleRecord() {
    const st = this.state;
    const mic = micFor(st);
    const t = this.track;
    try {
      if (mic.recording && this.take) {
        const takeInfo = this.take;
        this.take = null;
        const take = await mic.stop();
        if (st.engine.playing) st.stop();
        this.mic.recording(false);
        if (!take || take.audio.frames < 256) { st.toast('Nothing was recorded'); return; }
        const ctx = st.engine.context;
        const roundTrip = (ctx.baseLatency + (ctx.outputLatency || 0)) * sampleRate + Number(localStorage.getItem('mic.offsetMs') ?? 10) / 1000 * sampleRate;
        let beat = st.engine.beatAtFrame(take.startFrame - roundTrip) ?? takeInfo.playFrom;
        let audio = take.audio;
        if (beat < 0) {
          // Count-in before the song's start: drop it.
          const cut = Math.min(audio.frames - 1, Math.round(-beat * 60 / st.song.tempo * sampleRate));
          audio = { channels: audio.channels.map(c => c.slice(cut)), frames: audio.frames - cut };
          beat = 0;
        }
        const n = st.song.samples.filter(s => s.source === 'Microphone').length + 1;
        const add = await st.sampling.store(audio, `Take ${n}`, 'Microphone');
        const h = st.history;
        h.begin('Record audio');
        const sample = h.do(add)!;
        const id = h.do({ type: 'addRegion', trackId: takeInfo.trackId, region: { name: `Take ${n}`, start: beat, length: secondsToBeats(st.song, audio.frames / sampleRate), audio: { sample, offset: 0 } } });
        h.commit();
        if (id !== undefined) { st.selectedRegions = new Set([id]); st.notify('selection'); }
        return;
      }
      if (!t) return;
      if (!mic.open) await this.mic.open();
      this.take = { trackId: t.id, playFrom: st.playhead };
      mic.start();
      this.mic.recording(true);
      if (!st.engine.playing) st.play();
    } catch (err) {
      this.take = null;
      this.mic.recording(false);
      st.toast(`Microphone: ${(err as Error).message}`);
    }
  }

  // Space while a take records stops it.
  get recording() { return this.take !== null; }
  stopRecording() { if (this.take) void this.toggleRecord(); }
}

export function regionAudio(state: AppState, regionId: number) {
  const r = findRegion(state.song, regionId)?.region;
  return r?.audio ? samples.of(state.song, r.audio.sample) : undefined;
}

function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

void gestureSeen;
