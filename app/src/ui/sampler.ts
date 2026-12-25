// The sampler panel (a sampler track's Sound tab) and the audio panel (an
// audio track's). The sampler shows its sample as a waveform or spectrogram:
// in chop mode with 16 slices on 16 pads, as a Pocket Operator; in classic
// mode with start, end and loop, pitched across the keyboard, as Simpler.
import { h } from '../dom';
import { control, type Control } from './knob';
import { contextMenu, context2d, editInPlace, fitCanvas, promptDialog } from './inline';
import { noteName } from '../piano';
import type { Mic } from '../audio/mic.ts';
import { regionPart } from '../audio/warp.ts';
import { audioSetting } from '../audio/settings.ts';
import { deviceSelect, meterBar, type DeviceSelect } from './devices';
import { TakesEditor } from './takes';
import { WarpStrip, followTempo, recordingOf, setClipBpm } from './warp';
import { chopToMidi, loadKit, padToOwnTrack, resampleIntoSampler, saveKit, sliceDragType } from './padtools';
import { files } from '../storage';
import { kitButton } from './kits';
import { drumNames, padName } from '../audio/drums.ts';
import { samples, sampleRate, evenSlices, slicesAt, tidyChannels, type SampleAudio } from '../audio/samples.ts';
import { guessTempo, keyOf, mainPitch, noteInName, noteOf, onsets, spectrogramPixels, strongest } from '../audio/sampletools.ts';
import { secondsBetween } from '../song/tempo.ts';
import { findRegion, findTrack, isStretched, newSampler, type KeyZone, padCount, padNote, type Region, type SamplerSettings, type Slice, type Track, type TrackInput } from '../song/model.ts';
import type { ParamSpec } from '../audio/params.ts';
import type { SamplerValues } from '../song/commands.ts';
import type { Notes } from '../notes';
import { settingControl } from './moving';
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
  padAttack: spec('attack', 'Attack', 0.5, 2000, 1, 'ms', { curve: 'log' }),
  padDecay: spec('decay', 'Decay', 10, 10000, 300, 'ms', { curve: 'log' }),
  padRelease: spec('release', 'Release', 3, 10000, 80, 'ms', { curve: 'log' }),
  cutoff: spec('cutoff', 'Cutoff', 20, 20000, 2000, 'Hz', { curve: 'log' }),
  resonance: spec('resonance', 'Resonance', 0, 1, 0, '%'),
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

// The record button, input choice and level meter for recording into a sampler.
class MicControls {
  readonly element: HTMLElement;
  readonly button: HTMLButtonElement;
  private device: DeviceSelect;
  private meter = meterBar();
  private time = h('span.mic-time');
  private timer = 0;
  private held: { name: string; mic: Mic } | null = null;
  constructor(private state: AppState, label: string, onToggle: () => void) {
    this.button = h('button.record-sample', { title: label }, h('span.dot'), 'Record') as HTMLButtonElement;
    this.button.addEventListener('click', onToggle);
    this.device = deviceSelect('audioinput', () => 'Usual input', () => audioSetting.input, name => { audioSetting.input = name; state.inputs.restart(); state.notify('transport'); });
    this.element = h('div.mic-controls', {}, this.button, this.device.element, this.meter.el, this.time);
    state.inputs.listeners.add(() => { if (this.held) this.meter.set(Math.max(0, ...this.held.mic.levels.slice(0, 2))); });
  }
  get recording() { return this.held !== null; }
  update() { this.device.update(); }
  async start() {
    const name = audioSetting.input, mic = await this.state.inputs.hold(name);
    try { mic.start(); } catch (err) { this.state.inputs.release(name); throw err; }
    this.held = { name, mic };
    this.button.classList.add('on');
    this.button.lastChild!.textContent = 'Stop';
    const t0 = performance.now();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => { this.time.textContent = `${((performance.now() - t0) / 1000).toFixed(1)} s`; }, 100);
  }
  async stop(): Promise<SampleAudio | null> {
    const held = this.held;
    if (!held) return null;
    this.held = null;
    clearInterval(this.timer);
    this.time.textContent = '';
    this.meter.set(0);
    this.button.classList.remove('on');
    this.button.lastChild!.textContent = 'Record';
    try {
      const take = await held.mic.stop();
      return take && take.audio.frames >= 256 ? { frames: take.audio.frames, channels: tidyChannels(take.audio.channels.slice(0, 2)) } : null;
    } finally { this.state.inputs.release(held.name); }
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
    const pad = s.slices[this.selectedPad];
    const padKey = pad ? `${pad.filter}:${pad.choke}:${pad.sample}:${pad.attack !== undefined || pad.decay !== undefined || pad.release !== undefined}:${pad.end - pad.start < 2}:${pad.name}` : '';
    const key = `${t.id}:${s.mode}:${s.sample}:${this.selectedPad}:${this.view}:${this.state.song.samples.length}:${s.slices.length}:${s.oneShot}:${s.choke}:${s.loop}:${s.reverse}:${!!this.audio}:${padKey}:${JSON.stringify(s.zones ?? [])}`;
    if (key !== this.built) { this.built = key; this.build(); }
    else for (const c of this.controls) c.update();
    this.updatePads();
    this.redraw();
  }

  // While the song plays, for an envelope with automation.
  tick() { if (this.track?.automation.some(l => l.param.startsWith('sampler.'))) for (const c of this.controls) c.update(); }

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
    const more = h('button.small', { title: 'Resample a track or the mix into this sampler; save or load a kit' }, 'More ▾');
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      const others = st.song.tracks.filter(x => x.id !== t.id && x.regions.length);
      contextMenu(r.left, r.bottom + 2, [
        { label: 'Resample the mix into this sampler', hint: exportHint(st), action: () => void resampleIntoSampler(st, 'master', t.id, this.settings.mode) },
        ...others.slice(0, 12).map(x => ({ label: `Resample “${x.name}” into this sampler`, action: () => void resampleIntoSampler(st, x.id, t.id, this.settings.mode) })),
        null,
        { label: 'Save as a kit…', disabled: this.settings.sample === null && !this.settings.zones?.length && !this.settings.slices.some(x => x.sample !== undefined), action: () => void this.saveKit() },
        { label: 'Load a kit…', action: () => void this.loadKit(more) },
      ]);
    });
    const kits = kitButton(st, () => this.track);
    kits.update();
    this.head.replaceChildren(
      h('div.row', {}, h('div.segmented', { role: 'group', 'aria-label': 'Sampler mode' }, ...modes),
        s.mode === 'chop' ? kits.element : null, sampleSelect, open, this.mic.element, more),
      h('div.row', {},
        info ? h('span.muted-text', {}, `${(info.frames / sampleRate).toFixed(2)} s · ${info.channels === 2 ? 'stereo' : 'mono'}${info.source ? ` · ${info.source}` : ''}`) : null,
        h('div.segmented', { role: 'group', 'aria-label': 'View' }, ...views),
        h('button.small.quiet', { title: 'Show the whole sample (Ctrl+wheel zooms)', onclick: () => { this.range = null; this.redraw(); } }, 'Fit')));

    const audio = this.audio;
    const ownSamples = s.mode === 'chop' && s.slices.some(x => x.sample !== undefined);
    this.empty.replaceChildren(...(audio ? [] : [h('p', {}, s.sample === null
      ? ownSamples ? 'Each pad plays a sample of its own: press one to hear it, and change it below. Open a file here to chop it across the pads instead.' : 'Open a file, drop one here, record, or choose a sample. Right-click a clip on the timeline to chop it.'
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
    const envKnob = (k: 'attack' | 'decay' | 'sustain' | 'release') => {
      const c = settingControl(st, t.id, `sampler.${k}`, {
        spec: specs[k], size: 40,
        store: (v, gesture) => { gestureSeen = gesture; this.set({ [k]: inMs.has(k) ? v / 1000 : v }, specs[k].name, `sampler:${t.id}:${k}:${gesture}`); },
      });
      this.controls.push(c);
      return c.element;
    };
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
          h('button.small', { title: 'A new region of notes, at the playhead, that plays the sample back as it was: each pad where its slice sat', onclick: () => chopToMidi(st, t.id) }, 'Notes from the chop')),
        h('div.row', {},
          toggle('One-shot', s.oneShot, 'A pad plays its whole slice however briefly you press it', { oneShot: !s.oneShot }),
          toggle('Choke', s.choke, 'A new pad cuts the one playing', { choke: !s.choke }))));
      const sl = slice();
      const empty = !sl || sl.end - sl.start < 2;
      const own = sl?.sample !== undefined ? st.song.samples.find(x => x.id === sl.sample) : undefined;
      const ownEnv = !!sl && (sl.attack !== undefined || sl.decay !== undefined || sl.release !== undefined);
      const filter = h('select.small', { 'aria-label': 'Pad filter' },
        h('option', { value: '' }, 'No filter'), h('option', { value: 'lowpass' }, 'Low-pass'), h('option', { value: 'highpass' }, 'High-pass')) as HTMLSelectElement;
      filter.value = sl?.filter ?? '';
      filter.addEventListener('change', () => this.set(putSlice({ filter: (filter.value || undefined) as Slice['filter'] }), 'Pad filter'));
      const choke = h('select.small', { 'aria-label': 'Choke group', title: 'A pad cuts the others in its choke group: closed hat cuts open hat' },
        h('option', { value: '' }, 'No choke group'), ...Array.from({ length: 8 }, (_, i) => h('option', { value: String(i + 1) }, `Choke group ${i + 1}`))) as HTMLSelectElement;
      choke.value = sl?.choke ? String(sl.choke) : '';
      choke.addEventListener('change', () => this.set(putSlice({ choke: choke.value ? Number(choke.value) : undefined }), 'Choke group'));
      const drag = h('span.drag-chip', { draggable: 'true', title: 'Drag this pad’s slice onto the timeline as an audio clip' }, '⠿ Drag to the timeline');
      drag.addEventListener('dragstart', e => { e.dataTransfer?.setData(sliceDragType, JSON.stringify({ track: t.id, pad })); e.dataTransfer!.effectAllowed = 'copy'; });
      const padEnv = (k: 'attack' | 'decay' | 'release', sp: ParamSpec) => knob(sp, () => (slice()?.[k] ?? this.settings[k]) * 1000, v => putSlice({ [k]: v / 1000 }));
      groups.push(h('div.sampler-group', {},
        h('div.row', {}, h('span.caption', {}, `Pad ${pad + 1}${empty ? ' (empty)' : ''}`), empty ? null : this.nameField(pad)),
        h('div.knobs', {},
          knob(specs.padPitch, () => slice()?.pitch ?? 0, v => putSlice({ pitch: Math.round(v) })),
          knob(specs.padGain, () => slice()?.gainDb ?? 0, v => putSlice({ gainDb: v })),
          padEnv('attack', specs.padAttack), padEnv('decay', specs.padDecay), padEnv('release', specs.padRelease),
          knob(specs.cutoff, () => slice()?.cutoff ?? 2000, v => putSlice({ cutoff: v, filter: slice()?.filter ?? 'lowpass' })),
          knob(specs.resonance, () => slice()?.resonance ?? 0, v => putSlice({ resonance: v, filter: slice()?.filter ?? 'lowpass' }))),
        h('div.row', {}, filter, choke,
          toggle('Reverse', !!sl?.reverse, 'Play this slice backwards', putSlice({ reverse: !sl?.reverse })),
          ownEnv ? h('button.small.quiet', { title: 'Back to the envelope below, for every pad', onclick: () => this.set(putSlice({ attack: undefined, decay: undefined, release: undefined }), 'Pad envelope') }, 'Sampler’s envelope') : null),
        h('div.row', {},
          h('span.muted-text', {}, own ? `Plays “${own.name}”` : 'Plays the main sample'),
          h('button.small', { title: 'Load an audio file into this pad alone', onclick: () => void this.loadIntoPad(pad) }, 'Own file…'),
          own ? h('button.small.quiet', { title: 'Play a slice of the main sample instead', onclick: () => this.set(putSlice({ sample: undefined, start: 0, end: 0 }), 'Pad sample') }, 'Main sample') : null),
        h('div.row', {}, empty ? null : drag,
          empty ? null : h('button.small.quiet', { title: 'Move this pad and its notes to a sampler track of its own, for its own effects and mixer channel', onclick: () => padToOwnTrack(st, t.id, pad) }, 'To its own track'))));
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
      groups.push(this.zonesGroup());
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
        h('span.pad-number', {}, String(i + 1)), h('span.pad-key', {}, padKeys[i]), h('span.pad-name'));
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
          { label: 'Name this pad…', disabled: !this.settings.slices[i], action: () => {
            editInPlace(b, this.settings.slices[i]?.name ?? '', name => { if (name !== null) this.namePad(i, name); });
          } },
          { label: 'Load a file into this pad…', action: () => void this.loadIntoPad(i) },
          { label: 'Move to its own track', disabled: !this.settings.slices[i], action: () => padToOwnTrack(st, t.id, i) },
          { label: 'Clear this pad', disabled: !this.settings.slices[i], action: () => this.clearPad(i) },
        ]);
      });
      return b;
    }));
  }

  // The others stay on their pads, so the notes that play them still do.
  private clearPad(pad: number) {
    const slices = this.settings.slices.map((x, i) => i === pad ? { start: 0, end: 0 } : x);
    while (slices.length && slices[slices.length - 1].end - slices[slices.length - 1].start < 2) slices.pop();
    this.set({ slices }, 'Clear pad');
  }

  private namePad(pad: number, name: string) {
    const old = this.settings.slices[pad];
    if (!old || (old.name ?? '') === name.trim()) return;
    this.set({ slices: this.settings.slices.map((x, i) => i === pad ? { ...x, name: name.trim() || undefined } : x) }, 'Name pad');
  }

  // Type a name, or pick a common one.
  private nameField(pad: number): HTMLElement {
    const input = h('input.pad-name-field', { type: 'text', maxlength: '24', list: 'drum-names', spellcheck: 'false', value: this.settings.slices[pad]?.name ?? '',
      placeholder: padName(this.settings, pad, this.state.song.samples), 'aria-label': `Name of pad ${pad + 1}`, title: 'What this pad is: shown in the step grid and the piano roll' }) as HTMLInputElement;
    input.addEventListener('change', () => this.namePad(pad, input.value));
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); });
    return h('span', {}, input, h('datalist', { id: 'drum-names' }, ...drumNames.map(n => h('option', { value: n }))));
  }

  // ---- several samples ------------------------------------------------------------

  // A file into one pad: the pad plays all of it.
  private async loadIntoPad(pad: number, given?: File) {
    const st = this.state;
    const t = this.track;
    if (!t) return;
    const f = given ?? (await st.sampling.pick(false))[0];
    if (!f) return;
    try {
      const file = await st.sampling.readFile(f);
      const audio = await st.sampling.decode(file.bytes);
      const add = await st.sampling.store(audio, f.name.replace(/\.[a-z0-9]+$/i, ''), f.name);
      const h = st.history;
      h.begin(`Load ${f.name} into pad ${pad + 1}`);
      const id = h.do(add)!;
      const slices = [...(findTrack(st.song, t.id)?.sampler?.slices ?? [])];
      while (slices.length < pad) slices.push({ start: 0, end: 0 });
      slices[pad] = { ...(slices[pad] ?? {}), name: undefined, start: 0, end: audio.frames, sample: id };
      h.do({ type: 'setSampler', id: t.id, values: { mode: 'chop', slices } });
      h.commit();
      this.selectPad(pad);
    } catch (err) {
      st.toast(`Could not load ${f.name}: ${(err as Error).message}`);
    }
  }

  // Classic mode's extra samples: each on its own keys and velocities.
  private zonesGroup(): HTMLElement {
    const st = this.state;
    const s = this.settings;
    const zones = s.zones ?? [];
    const putZones = (list: KeyZone[], label: string) => this.set({ zones: list }, label);
    const noteField = (value: number, label: string, put: (n: number) => void) => {
      const input = h('input.note-field', { value: noteName(value), 'aria-label': label, title: `${label}: a note name such as C3 or F#4` }) as HTMLInputElement;
      input.addEventListener('change', () => {
        const n = noteInName(input.value) ?? (Number.isFinite(Number(input.value)) ? Number(input.value) : null);
        if (n === null || n < 0 || n > 127) { input.value = noteName(value); return; }
        put(n);
      });
      return input;
    };
    const numField = (value: number, label: string, put: (n: number) => void) => {
      const input = h('input.vel-field', { type: 'number', min: '1', max: '127', value: String(value), 'aria-label': label, title: label }) as HTMLInputElement;
      input.addEventListener('change', () => { const n = Math.round(Number(input.value)); if (n >= 1 && n <= 127) put(n); else input.value = String(value); });
      return input;
    };
    const rows = zones.map((z, i) => {
      const change = (c: Partial<KeyZone>) => putZones(zones.map((x, j) => j === i ? { ...x, ...c } : x), 'Edit zone');
      const name = st.song.samples.find(x => x.id === z.sample)?.name ?? 'missing';
      return h('div.zone-row', {},
        h('span.zone-name', { title: name }, name),
        h('span.muted-text', {}, 'keys'), noteField(z.keyLo, 'Lowest key', n => change({ keyLo: n })), h('span', {}, '–'), noteField(z.keyHi, 'Highest key', n => change({ keyHi: n })),
        h('span.muted-text', {}, 'root'), noteField(z.root, 'Root note', n => change({ root: n })),
        h('span.muted-text', {}, 'vel'), numField(z.velLo, 'Lowest velocity', n => change({ velLo: n })), h('span', {}, '–'), numField(z.velHi, 'Highest velocity', n => change({ velHi: n })),
        h('button.icon-button.small', { 'aria-label': `Remove ${name}`, title: 'Remove this zone', onclick: () => putZones(zones.filter((_, j) => j !== i), 'Remove zone') }, '×'));
    });
    const add = h('button.small', { title: 'Add audio files, each on the keys around its own pitch (from its name, or heard)' }, 'Add samples…');
    add.addEventListener('click', () => void this.addZones());
    const spread = h('button.small.quiet', { title: 'Give each sample the keys from halfway to the next lower root to halfway to the next higher one' }, 'Spread keys');
    spread.addEventListener('click', () => putZones(spreadKeys(zones, s.sample !== null ? s.root : null), 'Spread keys'));
    return h('div.sampler-group.zones-group', {},
      h('div.caption', {}, 'More samples (multisampling)'),
      ...(rows.length ? rows : [h('p.muted-text', {}, 'The main sample plays every key. Add more samples on keys and velocities of their own: a note plays the first that takes it, else the main sample.')]),
      h('div.row', {}, add, rows.length > 1 ? spread : null));
  }

  private async addZones() {
    const st = this.state;
    const t = this.track;
    if (!t) return;
    const list = await st.sampling.pick(true);
    if (!list.length) return;
    try {
      const made: { add: import('../song/commands').Command; frames: number; root: number }[] = [];
      for (const f of list) {
        const audio = await st.sampling.decode((await st.sampling.readFile(f)).bytes);
        const heard = mainPitch(audio);
        const root = noteInName(f.name) ?? (heard ? noteOf(heard.hz).note : 60);
        made.push({ add: await st.sampling.store(audio, f.name.replace(/\.[a-z0-9]+$/i, ''), f.name), frames: audio.frames, root });
      }
      const h = st.history;
      h.begin(list.length === 1 ? `Add zone ${list[0].name}` : `Add ${list.length} zones`);
      const zones = [...(this.settings.zones ?? [])];
      for (const m of made) {
        const id = h.do(m.add)!;
        zones.push({ sample: id, start: 0, end: m.frames, root: m.root, keyLo: m.root, keyHi: m.root, velLo: 1, velHi: 127 });
      }
      h.do({ type: 'setSampler', id: t.id, values: { mode: 'classic', zones: spreadKeys(zones, this.settings.sample !== null ? this.settings.root : null) } });
      h.commit();
    } catch (err) {
      st.toast(`Could not add: ${(err as Error).message}`);
    }
  }

  private async saveKit() {
    const t = this.track;
    if (!t) return;
    const name = await promptDialog('Save this sampler and its samples as a kit, to load into a sampler in any song.', t.name, 'Save kit');
    if (!name?.trim()) return;
    try { await saveKit(this.state, t.id, name.trim()); this.state.toast(`Saved the kit “${name.trim()}”`); }
    catch (err) { this.state.toast(`Could not save the kit: ${(err as Error).message}`); }
  }

  private async loadKit(anchor: HTMLElement) {
    const t = this.track;
    if (!t) return;
    const kits = await files.listKits();
    const r = anchor.getBoundingClientRect();
    if (!kits.length) { this.state.toast('No kits saved yet: More ▸ Save as a kit… makes one'); return; }
    contextMenu(r.left, r.bottom + 2, [
      ...kits.slice(0, 30).map(k => ({ label: k.name, action: () => void loadKit(this.state, t.id, k.name).catch(err => this.state.toast(`Could not load the kit: ${(err as Error).message}`)) })),
      ...(files.where !== 'this browser' ? [null, { label: 'Show the kits folder', action: () => void files.revealKits() }] : []),
    ]);
  }

  private updatePads() {
    const s = this.settings;
    this.pads.querySelectorAll<HTMLElement>('.pad').forEach((b, i) => {
      b.classList.toggle('empty', !s.slices[i] || s.slices[i].end - s.slices[i].start < 2);
      b.classList.toggle('selected', i === this.selectedPad);
      const name = s.slices[i]?.name ?? '', label = b.querySelector('.pad-name')!;
      if (label.textContent !== name) label.textContent = name;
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
    try {
      if (!this.mic.recording) { await this.mic.start(); return; }
      const audio = await this.mic.stop();
      if (!audio) { st.toast('Nothing was recorded'); return; }
      const n = st.song.samples.filter(s => s.source === 'Microphone').length + 1;
      this.range = null;
      await st.sampling.useInSampler(trimSilence(audio), `Recording ${n}`, 'Microphone', this.track?.id ?? null);
    } catch (err) {
      st.toast(`Could not record: ${(err as Error).message}`);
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
        if (x.sample !== undefined || x.end - x.start < 2) return;   // not a slice of this sample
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
      const onMain = (i: number) => s.slices[i] && s.slices[i].sample === undefined && s.slices[i].end - s.slices[i].start >= 2;
      const sel = onMain(this.selectedPad) ? s.slices[this.selectedPad] : undefined;
      if (sel && near(sel.end)) return { kind: 'end', pad: this.selectedPad };
      if (sel && near(sel.start)) return { kind: 'start', pad: this.selectedPad };
      for (let i = s.slices.length - 1; i >= 0; i--) if (onMain(i) && near(s.slices[i].start)) return { kind: 'start', pad: i };
      for (let i = s.slices.length - 1; i >= 0; i--) {
        if (!onMain(i)) continue;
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
        const empty = s.slices.findIndex(x => x.end - x.start < 2);
        const pad = empty >= 0 ? empty : s.slices.length;
        if (pad >= padCount) { this.state.toast('All 16 pads are used: clear one first'); return; }
        const f = this.zeroNear(this.frameOf(x, g.w, g.a, g.b), e.shiftKey);
        const next = s.slices.filter(x => x.sample === undefined && x.end - x.start >= 2).map(x => x.start).filter(x => x > f).sort((p, q) => p - q)[0] ?? this.audio!.frames;
        const slices = [...s.slices];
        slices[pad] = { start: f, end: next };
        this.selectedPad = pad;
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
        this.clearPad(this.selectedPad);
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
  private record: HTMLElement;
  private updateRecord: () => void = () => {};
  private takes: TakesEditor | null = null;
  private controls: Control[] = [];
  private built = '';
  private strip: WarpStrip | null = null;
  private detected = new Map<string, string>();

  constructor(state: AppState) {
    this.state = state;
    this.record = this.recordGroup();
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

  // How this track records: its input, arming, and hearing yourself.
  private recordGroup(): HTMLElement {
    const st = this.state;
    const set = (input: Partial<TrackInput>, label: string) => {
      const t = this.track;
      if (!t) return;
      const next = { ...t.input, ...input };
      for (const k of ['device', 'channels', 'monitor'] as const) if (!next[k]) delete next[k];
      st.do({ type: 'updateTrack', id: t.id, props: { input: Object.keys(next).length ? next : null } }, label);
    };
    const record = h('button.record-sample', { title: 'Record from the playhead as the song plays (R)' }, h('span.dot'), 'Record') as HTMLButtonElement;
    record.addEventListener('click', () => st.record());
    const arm = h('button.toggle', { title: 'Armed: Record takes this track down together with every other armed one, and its input is open so you can set its level' }, 'Arm') as HTMLButtonElement;
    arm.addEventListener('click', () => { const t = this.track; if (t) st.toggleArm(t.id); });
    const monitor = h('button.toggle', { title: 'Hear the input through this track’s effects while the track is armed. Use headphones: speakers would feed back into the microphone' }, 'Hear input') as HTMLButtonElement;
    monitor.addEventListener('click', () => set({ monitor: !this.track?.input?.monitor }, 'Hear input'));
    const device = deviceSelect('audioinput', () => audioSetting.input ? `Usual input (${audioSetting.input})` : 'Usual input', () => this.track?.input?.device ?? '', name => set({ device: name || undefined, channels: undefined }, 'Input'));
    const channels = h('select.channel-select', { 'aria-label': 'Input channels', title: 'Which of the device’s channels to record: two make a stereo recording' }) as HTMLSelectElement;
    channels.addEventListener('change', () => set({ channels: channels.value ? channels.value.split(',').map(Number) : undefined }, 'Input channels'));
    const meter = meterBar();
    let shown = '';
    st.inputs.listeners.add(() => { const t = this.track; if (t) meter.set(st.inputs.level(t)); });
    this.updateRecord = () => {
      const t = this.track;
      if (!t) return;
      record.classList.toggle('on', st.recording);
      record.lastChild!.textContent = st.recording ? 'Stop' : 'Record';
      const armed = st.armed.has(t.id);
      arm.setAttribute('aria-pressed', String(armed));
      monitor.setAttribute('aria-pressed', String(!!t.input?.monitor));
      if (!armed) meter.set(0);
      device.update();
      // Every channel by itself, and each pair, once the device says how many it has.
      const count = st.inputs.micOf(t)?.channels ?? 2, now = t.input?.channels?.join(',') ?? '';
      const list = [['', 'First two'], ...Array.from({ length: count }, (_, i) => [String(i + 1), `Channel ${i + 1}`]),
        ...Array.from({ length: Math.floor(count / 2) }, (_, i) => [`${i * 2 + 1},${i * 2 + 2}`, `Channels ${i * 2 + 1}+${i * 2 + 2}`])];
      if (now && !list.some(([v]) => v === now)) list.push([now, `Channel${now.includes(',') ? 's' : ''} ${now.replace(',', '+')}`]);
      const key = JSON.stringify(list);
      if (key !== shown) { shown = key; channels.replaceChildren(...list.map(([v, text]) => h('option', { value: v }, text))); }
      if (channels.value !== now) channels.value = now;
    };
    return h('div.sampler-group.record-group', {},
      h('div.caption', {}, 'Record onto this track'),
      h('div.row', {}, record, arm, monitor, meter.el),
      h('div.row', {}, device.element, channels),
      h('p.muted-text', {}, 'Recording over a clip adds a take to it, and with the loop on every time round is another take. Headphones keep the song out of the recording.'));
  }

  // While the song plays: the playhead over the takes.
  tick() { this.takes?.redraw(); }

  update() {
    const t = this.track;
    if (!t) return;
    this.updateRecord();
    const r = this.clip;
    const key = `${t.id}:${r?.id}:${r?.audio?.sample}:${!!r?.audio?.takes}:${r?.name}:${this.state.song.samples.length}`;
    if (key === this.built) { for (const c of this.controls) c.update(); this.updateInfo(); this.strip?.draw(); this.takes?.draw(); return; }
    this.built = key;
    const st = this.state;
    this.controls = [];
    this.strip = null;
    this.takes = null;
    const importButton = h('button', { title: 'Import audio files onto this track at the playhead' }, 'Import file…');
    importButton.addEventListener('click', async () => {
      const list = await st.sampling.pick();
      if (!list.length) return;
      try { await st.sampling.toTimeline(await Promise.all(list.map(f => st.sampling.readFile(f))), st.playhead, t.id); }
      catch (err) { st.toast(`Could not import: ${(err as Error).message}`); }
    });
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
      this.takes = r.audio.takes ? new TakesEditor(st, () => this.clip) : null;
      clipGroup = h('div.sampler-group', {},
        h('div.caption', {}, `Clip “${r.name || 'untitled'}”`),
        h('div.clip-info'),
        ...(this.takes ? [this.takes.element] : []),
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
    this.body.replaceChildren(h('div.row', {}, importButton), h('div.audio-groups', {}, clipGroup, this.record));
    this.updateInfo();
  }

  private updateInfo() {
    const r = this.clip;
    const box = this.body.querySelector('.clip-info');
    if (!box || !r?.audio) return;
    const info = this.state.song.samples.find(s => s.id === r.audio!.sample), takes = r.audio.takes;
    const len = secondsBetween(this.state.song, r.start, r.start + r.length);
    box.textContent = takes ? `${takes.length} takes · ${len.toFixed(2)} s long · drag along a take to hear that stretch of it` : `${info?.name ?? 'missing sample'} · from ${r.audio.offset.toFixed(2)} s · ${len.toFixed(2)} s long`;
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
    const { from, to } = rec;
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
    const part = r && regionPart(st.song, r);
    if (!r) return;
    if (!info || !part) { st.toast('This clip’s audio is not loaded, so there is nothing to chop'); return; }
    const id = await st.sampling.useInSampler(part, r.name || info.name, info.source, null, mode);
    st.selectTrack(id);
    st.history.setView({ panel: 'sound' });
  }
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

// Keys for each zone: from halfway to the next lower root to halfway to the
// next higher one (the main sample's root counts as one), the ends to the edges.
function spreadKeys(zones: KeyZone[], mainRoot: number | null): KeyZone[] {
  const roots = [...new Set([...zones.map(z => z.root), ...(mainRoot === null ? [] : [mainRoot])])].sort((a, b) => a - b);
  return zones.map(z => {
    const i = roots.indexOf(z.root);
    const lo = i === 0 ? 0 : Math.floor((roots[i - 1] + z.root) / 2) + 1;
    const hi = i === roots.length - 1 ? 127 : Math.floor((z.root + roots[i + 1]) / 2);
    return { ...z, keyLo: lo, keyHi: hi };
  });
}

function exportHint(st: AppState) { return st.song.loop.on ? 'the loop range' : 'the whole song'; }
