// The FM sound editor: the algorithm (click an operator to edit it,
// double-click to switch it off), each operator's envelope and tuning, the
// LFO and pitch envelope, and DX7 .syx files in and out.
import { h } from '../dom';
import { drawAlgorithm } from '../algorithm';
import { control, powerButton, type Control } from './knob';
import { context2d, css, fitCanvas } from './inline';
import { liveSetting, moveSettings, settingControl } from './moving';
import type { AppState } from './state';
import * as dx7 from '../audio/dx7.ts';
import type { ParamSpec } from '../audio/params.ts';
import { patchFromBase64, patchToBase64, type Track, type TrackSound } from '../song/model.ts';

const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (n: number) => `${noteNames[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
const init = dx7.initVoice();
let gestures = 0;

export function frequencyText(voice: Uint8Array, op: number): string {
  const fixed = dx7.get(voice, `op${op}.fixed`), coarse = dx7.get(voice, `op${op}.coarse`), fine = dx7.get(voice, `op${op}.fine`);
  if (fixed) { const hz = 10 ** ((coarse & 3) + fine / 100); return `${hz < 10 ? hz.toFixed(2) : hz < 100 ? hz.toFixed(1) : Math.round(hz)} Hz`; }
  return `×${((coarse || 0.5) * (1 + fine / 100)).toFixed(2).replace(/\.?0+$/, '')}`;
}

// One editor per open Sound tab; it edits whichever instrument track is selected.
export class VoiceEditor {
  readonly element: HTMLElement;
  private state: AppState;
  private op = 1;
  private algBox: HTMLElement;
  private algText: HTMLElement;
  private opRows: { row: HTMLElement; power: Control; freq: HTMLElement; bar: HTMLElement }[] = [];
  private opTitle: HTMLElement;
  private opControls: Control[] = [];
  private opKnobs: HTMLElement;
  private globalControls: Control[] = [];
  private envelope: EnvelopeEditor;
  private pitchEnvelope: EnvelopeEditor;
  private shownAlg = '';

  constructor(state: AppState) {
    this.state = state;
    const s = state;

    // Algorithm.
    this.algBox = h('div.alg-pick');
    this.algBox.addEventListener('click', e => {
      const g = (e.target as Element).closest('[data-op]');
      if (g) this.select(Number(g.getAttribute('data-op')));
    });
    this.algBox.addEventListener('dblclick', e => {
      const g = (e.target as Element).closest('[data-op]');
      if (g) this.toggleOp(Number(g.getAttribute('data-op')));
    });
    this.algText = h('strong.alg-number');
    const step = (by: number) => h('button.small', {
      title: by < 0 ? 'Previous algorithm' : 'Next algorithm', 'aria-label': by < 0 ? 'Previous algorithm' : 'Next algorithm',
      onclick: () => { const v = this.voice(); if (v) this.edit({ algorithm: (dx7.get(v, 'algorithm') + by + 32) % 32 }, 'Algorithm', 'alg'); },
    }, by < 0 ? '‹' : '›');
    const feedback = this.knob('feedback', 'Feedback');
    const algCard = h('div.fx-card.alg-card', {},
      h('div.fx-card-head', {}, h('strong', {}, 'Algorithm'), step(-1), this.algText, step(1)),
      this.algBox,
      h('div.fx-knobs', {}, feedback.element, this.choice('oscSync', 'Key sync', ['Free', 'Synced']).element),
      h('p.hint.tight', {}, 'Click an operator to edit it. Double-click to switch it off.'));

    // Operators.
    const opList = h('div.op-list');
    for (let op = 1; op <= 6; op++) {
      const power = powerButton(`Operator ${op}`, () => this.opOn(op), () => this.toggleOp(op));
      const freq = h('span.op-f'), bar = h('span');
      const row = h('div.op-row', { role: 'button', tabindex: '0', title: `Edit operator ${op}` },
        power.element, h('span.op-n', {}, String(op)), freq, h('span.op-bar', {}, bar));
      row.addEventListener('click', e => { if (!(e.target as Element).closest('.power')) this.select(op); });
      row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.select(op); } });
      opList.append(row);
      this.opRows.push({ row, power, freq, bar });
    }
    const opsCard = h('div.fx-card.ops-card', {}, h('div.fx-card-head', {}, h('strong', {}, 'Operators')), opList);

    // The selected operator.
    this.opTitle = h('strong');
    this.envelope = new EnvelopeEditor(state, 'Envelope', 0, () => this.voice(), () => `op${this.op}.`, (values, g) => this.edit(values, `Operator ${this.op} envelope`, `env:${g}`));
    this.opKnobs = h('div.fx-knobs');
    const opCard = h('div.fx-card.op-card', {},
      h('div.fx-card-head', {}, this.opTitle, h('span.muted-text', {}, 'drag the dots; the flat part is the held note')),
      this.envelope.element, this.opKnobs);

    // The whole voice.
    this.pitchEnvelope = new EnvelopeEditor(state, 'Pitch envelope', 50, () => this.voice(), () => 'pitch', (values, g) => this.edit(values, 'Pitch envelope', `penv:${g}`));
    const lfo = [
      this.choice('lfoWave', 'Wave', dx7.lfoWaves), this.knob('lfoSpeed', 'Speed'), this.knob('lfoDelay', 'Delay'),
      this.knob('lfoPitchDepth', 'Pitch depth'), this.knob('lfoAmpDepth', 'Amp depth'), this.knob('pitchSens', 'Pitch sens'),
      this.choice('lfoSync', 'Key sync', ['Free', 'Synced']),
      this.knob('transpose', 'Transpose', v => v === 24 ? '0' : `${v > 24 ? '+' : ''}${v - 24} st`),
    ];
    this.globalControls.push(feedback, ...lfo);
    const voiceCard = h('div.fx-card.voice-card', {},
      h('div.fx-card-head', {}, h('strong', {}, 'LFO and pitch')),
      h('div.fx-knobs', {}, ...lfo.map(c => c.element)),
      this.pitchEnvelope.element);

    this.element = h('div.voice-editor', {}, algCard, opsCard, opCard, voiceCard);
    this.buildOp();
  }

  // ---- reading and writing the selected track's voice ---------------------------
  private track(): Track | null { const t = this.state.selectedTrack; return t && t.kind !== 'drums' ? t : null; }
  // The sound as it is stored, and as it plays now, with its automation.
  private stored(): Uint8Array | null { const t = this.track(); return t ? patchFromBase64(t.sound.patch) : null; }
  voice(): Uint8Array | null {
    const t = this.track(), v = this.stored();
    if (!t || !v) return v;
    const moving: Record<string, number> = {};
    for (const l of t.automation) if (l.param.startsWith('voice.') && l.on && l.points.length) moving[l.param.slice(6)] = Math.round(liveSetting(this.state, t.id, l.param));
    return Object.keys(moving).length ? dx7.setMany(v, moving) : v;
  }
  private opOn(op: number) { const t = this.track(); return !!t && (((t.sound.ops ?? 63) >> (6 - op)) & 1) === 1; }

  private edit(values: Record<string, number>, label: string, merge: string) {
    const track = this.track();
    if (!track) return;
    const keyed = Object.fromEntries(Object.entries(values).map(([k, v]) => [`voice.${k}`, v]));
    moveSettings(this.state, track.id, keyed, gestures, rest => {
      const t = this.track(), v = this.stored();
      if (!t || !v) return;
      const patch = patchToBase64(dx7.setMany(v, Object.fromEntries(Object.entries(rest).map(([k, x]) => [k.slice(6), x]))));
      if (patch === t.sound.patch) return;
      this.state.do({ type: 'setTrackSound', id: t.id, sound: { ...t.sound, patch, edited: true } }, label, `voice:${t.id}:${merge}`);
    });
  }

  private toggleOp(op: number) {
    const t = this.track();
    if (!t) return;
    const ops = (t.sound.ops ?? 63) ^ (1 << (6 - op));
    const sound: TrackSound = { ...t.sound, ops };
    if (ops === 63) delete sound.ops;
    this.state.do({ type: 'setTrackSound', id: t.id, sound }, `Operator ${op} ${(ops >> (6 - op)) & 1 ? 'on' : 'off'}`);
  }

  private select(op: number) {
    if (op === this.op) return;
    this.op = op;
    this.buildOp();
    this.update();
  }

  private spec(key: string, name: string, format?: (v: number) => string, options?: string[]): ParamSpec {
    const f = dx7.fields.get(key)!;
    return { key, name, min: 0, max: f.max, def: dx7.get(init, key), unit: '', integer: true, ...(format ? { format } : {}), ...(options ? { options } : {}) };
  }

  private knob(key: string, name: string, format?: (v: number) => string): Control {
    return settingControl(this.state, () => this.track()?.id ?? -1, `voice.${key}`, { spec: this.spec(key, name, format), size: 34 });
  }

  private choice(key: string, name: string, options: string[]): Control {
    return control({
      spec: this.spec(key, name, undefined, options),
      get: () => { const v = this.voice(); return v ? dx7.get(v, key) : 0; },
      set: value => this.edit({ [key]: value }, name, `${key}:${++gestures}`),
    });
  }

  // The selected operator's controls are made again when the selection changes.
  private buildOp() {
    const op = this.op, k = (name: string) => `op${op}.${name}`;
    const voice = () => this.voice() ?? init;
    const fixed = () => dx7.get(voice(), k('fixed')) === 1;
    this.opControls = [
      this.knob(k('level'), 'Level'),
      control({
        spec: this.spec(k('fixed'), 'Tuning', undefined, ['Ratio', 'Fixed Hz']),
        get: () => dx7.get(voice(), k('fixed')),
        set: value => this.edit({ [k('fixed')]: value }, 'Tuning', `fixed:${++gestures}`),
      }),
      this.knob(k('coarse'), 'Coarse', () => frequencyText(voice(), op)),
      this.knob(k('fine'), 'Fine', v => fixed() ? String(v) : `+${v}%`),
      this.knob(k('detune'), 'Detune', v => v === 7 ? '0' : `${v > 7 ? '+' : ''}${v - 7}`),
      this.knob(k('velSens'), 'Velocity'),
      this.knob(k('ampSens'), 'LFO amp'),
      this.knob(k('rateScaling'), 'Key speed'),
      this.knob(k('breakpoint'), 'Split at', v => noteName(v + 21)),
      this.knob(k('leftDepth'), 'Below'),
      this.choice(k('leftCurve'), 'Below curve', dx7.curves),
      this.knob(k('rightDepth'), 'Above'),
      this.choice(k('rightCurve'), 'Above curve', dx7.curves),
    ];
    this.opKnobs.replaceChildren(...this.opControls.map(c => c.element));
    this.opRows.forEach((r, i) => r.row.classList.toggle('selected', i + 1 === op));
  }

  // While the song plays, for a sound with automation.
  tick() { if (this.track()?.automation.some(l => l.param.startsWith('voice.'))) this.update(); }

  update() {
    const t = this.track(), v = this.voice();
    if (!t || !v) return;
    const alg = dx7.get(v, 'algorithm'), fb = dx7.get(v, 'feedback'), mask = t.sound.ops ?? 63;
    const key = `${alg}:${fb}:${mask}:${this.op}`;
    if (key !== this.shownAlg) {
      this.shownAlg = key;
      const svg = drawAlgorithm(alg, fb, mask, this.op);
      svg.classList.add('pickable');
      this.algBox.replaceChildren(svg);
      this.algText.textContent = String(alg + 1);
    }
    this.opRows.forEach((r, i) => {
      const op = i + 1;
      r.power.update();
      r.row.classList.toggle('off', !this.opOn(op));
      r.freq.textContent = frequencyText(v, op);
      r.bar.style.width = `${Math.min(99, dx7.get(v, `op${op}.level`)) / 99 * 100}%`;
    });
    this.opTitle.textContent = `Operator ${this.op}${this.opOn(this.op) ? '' : ' (off)'}`;
    for (const c of [...this.opControls, ...this.globalControls]) c.update();
    this.envelope.draw();
    this.pitchEnvelope.draw();
  }
}

// ---- envelope: four rates and four levels, the DX7's shape -------------------------
// The note starts at level 4, moves to levels 1, 2, 3 at rates 1, 2, 3, holds at
// level 3 while the key is down, then falls to level 4 at rate 4. Rates are
// drawn as widths, slow being wide.
class EnvelopeEditor {
  readonly element: HTMLElement;
  private canvas: HTMLCanvasElement;
  private centre: number;          // 50 for the pitch envelope, drawn around a middle line
  private voice: () => Uint8Array | null;
  private prefix: () => string;
  private change: (values: Record<string, number>, gesture: number) => void;

  constructor(_state: AppState, label: string, centre: number, voice: () => Uint8Array | null, prefix: () => string,
    change: (values: Record<string, number>, gesture: number) => void) {
    this.centre = centre;
    this.voice = voice;
    this.prefix = prefix;
    this.change = change;
    this.canvas = h('canvas.envelope', { tabindex: '0', 'aria-label': `${label}: drag a dot sideways for its speed and up or down for its level` }) as HTMLCanvasElement;
    this.element = h('div.envelope-box', {}, h('span.caption', {}, label), this.canvas);
    fitCanvas(this.canvas, () => this.draw());
    this.bind();
  }

  private key(kind: 'rate' | 'level', i: number) {
    const p = this.prefix();
    return p === 'pitch' ? `pitch${kind === 'rate' ? 'Rate' : 'Level'}${i}` : `${p}${kind}${i}`;
  }
  private values() {
    const v = this.voice() ?? dx7.initVoice();
    return { rates: [1, 2, 3, 4].map(i => dx7.get(v, this.key('rate', i))), levels: [1, 2, 3, 4].map(i => dx7.get(v, this.key('level', i))) };
  }

  private geometry() {
    const w = this.canvas.clientWidth, hgt = this.canvas.clientHeight;
    const seg = (w - 40) / 4.2;                       // widest a segment can be
    const hold = seg * 0.6;
    const width = (rate: number) => 4 + seg * ((99 - Math.min(99, rate)) / 99) ** 2;
    const rateOf = (px: number) => Math.round(99 - 99 * Math.sqrt(Math.max(0, Math.min(1, (px - 4) / seg))));
    const y = (level: number) => 6 + (1 - Math.min(99, level) / 99) * (hgt - 12);
    const levelOf = (py: number) => Math.round(Math.max(0, Math.min(99, (1 - (py - 6) / (hgt - 12)) * 99)));
    return { w, hgt, hold, width, rateOf, y, levelOf };
  }

  // Points: start (level 4), 1, 2, 3, end of hold, release end (level 4).
  private points() {
    const g = this.geometry(), { rates, levels } = this.values();
    const xs: number[] = [6];
    xs.push(xs[0] + g.width(rates[0]));
    xs.push(xs[1] + g.width(rates[1]));
    xs.push(xs[2] + g.width(rates[2]));
    xs.push(xs[3] + g.hold);
    xs.push(xs[4] + g.width(rates[3]));
    const ls = [levels[3], levels[0], levels[1], levels[2], levels[2], levels[3]];
    return { g, xs, ls };
  }

  draw() {
    if (!this.canvas.isConnected) return;
    const { ctx, w, h: hgt } = context2d(this.canvas);
    ctx.clearRect(0, 0, w, hgt);
    const { g, xs, ls } = this.points();
    ctx.fillStyle = '#16171b';
    ctx.fillRect(0, 0, w, hgt);
    if (this.centre) {
      ctx.fillStyle = '#2a2d34';
      ctx.fillRect(0, Math.round(g.y(this.centre)), w, 1);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    ctx.fillRect(xs[3], 0, xs[4] - xs[3], hgt);
    ctx.beginPath();
    ctx.moveTo(xs[0], g.y(ls[0]));
    for (let i = 1; i < xs.length; i++) ctx.lineTo(xs[i], g.y(ls[i]));
    ctx.strokeStyle = css('--carrier');
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineWidth = 1;
    // Draggable: start (L4), 1, 2, 3 and the release end (R4, L4).
    for (const i of [0, 1, 2, 3, 5]) {
      ctx.fillStyle = i === 0 || i === 5 ? css('--muted') : css('--ember');
      ctx.beginPath(); ctx.arc(xs[i], g.y(ls[i]), 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  private bind() {
    this.canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const b = this.canvas.getBoundingClientRect();
      const x = e.clientX - b.left, y = e.clientY - b.top;
      const { g, xs, ls } = this.points();
      let best = -1, dist = 14;
      for (const i of [0, 1, 2, 3, 5]) {
        const d = Math.hypot(xs[i] - x, g.y(ls[i]) - y);
        if (d < dist) { dist = d; best = i; }
      }
      if (best < 0) return;
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      const gesture = ++gestures;
      const move = (m: PointerEvent) => {
        const mx = m.clientX - b.left, my = m.clientY - b.top;
        const level = g.levelOf(my);
        const values: Record<string, number> = {};
        if (best === 0) values[this.key('level', 4)] = level;
        else if (best === 5) { values[this.key('level', 4)] = level; values[this.key('rate', 4)] = g.rateOf(mx - xs[4]); }
        else { values[this.key('level', best)] = level; values[this.key('rate', best)] = g.rateOf(mx - xs[best - 1]); }
        this.change(values, gesture);
      };
      const up = () => { this.canvas.removeEventListener('pointermove', move); };
      this.canvas.addEventListener('pointermove', move);
      this.canvas.addEventListener('pointerup', up, { once: true });
    });
  }
}

// ---- .syx files ----------------------------------------------------------------------

export function download(name: string, bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const fileName = (name: string) => (name.replace(/[^\w\- ]+/g, '').trim() || 'sound').slice(0, 60);

// What the track sounds like, as a DX7 voice: switched-off operators are
// saved at level 0, since a voice has no switches of its own.
export function voiceForExport(sound: TrackSound): Uint8Array {
  let v = patchFromBase64(sound.patch);
  const mask = sound.ops ?? 63;
  for (let op = 1; op <= 6; op++) if (!((mask >> (6 - op)) & 1)) v = dx7.set(v, `op${op}.level`, 0);
  return dx7.setVoiceName(v, sound.name.toUpperCase().slice(0, 10));
}

export function saveVoice(t: Track) { download(`${fileName(t.sound.name)}.syx`, dx7.voiceSyx(voiceForExport(t.sound))); }

export function saveBank(state: AppState) {
  const sounds = state.song.tracks.filter(t => t.kind !== 'drums').map(t => t.sound).slice(0, 32);
  download(`${fileName(state.song.title)} sounds.syx`, dx7.bankSyx(sounds.map(voiceForExport)));
}

// Opens a .syx: a single voice goes straight onto the track; a bank shows its
// 32 voices to try, one click each (all one undo step).
export function openSyx(state: AppState) {
  const input = h('input', { type: 'file', accept: '.syx,application/octet-stream', style: { display: 'none' } }) as HTMLInputElement;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    const t = state.selectedTrack;
    if (!file || !t || t.kind === 'drums') return;
    let contents: dx7.SyxContents;
    try {
      contents = dx7.readSyx(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      alertDialog(`Couldn’t open ${file.name}: ${(err as Error).message}.`);
      return;
    }
    const apply = (voice: Uint8Array, index: number | null, merge?: string) => {
      const now = state.song.tracks.find(x => x.id === t.id);
      if (!now) return;
      const sound: TrackSound = {
        name: dx7.voiceName(voice) || 'Untitled', source: index === null ? file.name : `${file.name}, voice ${index + 1}`,
        patch: patchToBase64(voice), engine: now.sound.engine, trimDb: 0,
      };
      state.do({ type: 'setTrackSound', id: t.id, sound }, `Sound: ${sound.name}`, merge);
      state.engine.noteOn(t.id, 60, 100);
      setTimeout(() => state.engine.noteOff(t.id, 60), 450);
    };
    if (contents.kind === 'voice') { apply(contents.voices[0], null); return; }
    const merge = `syx:${++gestures}`;
    const list = h('div.syx-bank');
    contents.voices.forEach((v, i) => {
      const b = h('button.syx-voice', { title: `Try voice ${i + 1} on “${t.name}”` }, h('span.op-n', {}, String(i + 1)), dx7.voiceName(v) || '—');
      b.addEventListener('click', () => {
        list.querySelectorAll('[aria-pressed]').forEach(x => x.removeAttribute('aria-pressed'));
        b.setAttribute('aria-pressed', 'true');
        apply(v, i, merge);
      });
      list.append(b);
    });
    const dialog = h('dialog.syx-dialog', {},
      h('h2', {}, file.name),
      h('p.muted-text', {}, `32 voices${contents.checksumOk ? '' : ' (the file’s checksum is wrong, so a voice may be damaged)'}. Click one to try it on “${t.name}”.`),
      list,
      h('div.row.end', {}, h('button', { onclick: () => dialog.close() }, 'Done'))) as HTMLDialogElement;
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(dialog);
    dialog.showModal();
  });
  document.body.append(input);
  input.click();
}

function alertDialog(message: string) {
  const dialog = h('dialog.confirm', {}, h('p', {}, message), h('div.row.end', {}, h('button', { onclick: () => dialog.close() }, 'OK'))) as HTMLDialogElement;
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
