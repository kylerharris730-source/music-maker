// The selected track's effects, and the mixer: every track's fader, pan and
// sends side by side, with the shared reverb, the limiter and the meters.
import { h } from '../dom';
import { control, powerButton, type Control } from './knob';
import type { MenuItem } from './inline';
import { trackColors, type AppState } from './state';
import { laneValue } from '../audio/compile.ts';
import {
  effectPresets, effects, formatParam, masterSpec, masterValue, trackSpec, trackValue,
} from '../audio/params.ts';
import { findTrack, type Track } from '../song/model.ts';
import type { MasterMeter } from '../engine';

// ---- one control on one track ------------------------------------------------

function lane(t: Track, key: string) { return t.automation.find(l => l.param === key) ?? null; }
function isAutomated(t: Track, key: string) { const l = lane(t, key); return !!l && l.on && l.points.length > 0; }

// What the track plays for key at the playhead: the lane's value if automated.
export function liveValue(state: AppState, t: Track, key: string): number {
  const l = lane(t, key);
  if (l && l.on && l.points.length) return laneValue(l.points.flatMap(p => [p.beat, p.value]), state.playhead);
  return trackValue(t, key);
}

// Opens the automation tab on a control, making its lane if there is none.
export function automate(state: AppState, trackId: number, key: string) {
  const t = findTrack(state.song, trackId);
  if (!t) return;
  if (!lane(t, key)) state.do({ type: 'setAutomation', id: trackId, param: key, points: [{ beat: 0, value: trackValue(t, key) }] }, 'Automate ' + trackSpec(key).name);
  state.history.setView({ panel: 'automation', selectedTrack: trackId, lanes: { ...state.song.view.lanes, [trackId]: key } });
}

export function trackControl(state: AppState, trackId: number, key: string, label?: string, size?: number): Control {
  const spec = trackSpec(key);
  const track = () => findTrack(state.song, trackId);
  return control({
    spec, label, size,
    get: () => { const t = track(); return t ? liveValue(state, t, key) : spec.def; },
    automated: () => { const t = track(); return !!t && isAutomated(t, key); },
    set: (value, gesture) => {
      const t = track();
      if (!t) return;
      const l = lane(t, key);
      if (l && l.on && l.points.length) {
        // Automated: the knob writes a point at the playhead.
        const at = state.playhead;
        const near = l.points.findIndex(p => Math.abs(p.beat - at) < 1 / 64);
        const points = near >= 0 ? l.points.map((p, i) => i === near ? { ...p, value } : p) : [...l.points, { beat: at, value }];
        state.do({ type: 'setAutomation', id: trackId, param: key, points }, `Automate ${spec.name}`, `auto:${trackId}:${key}:${gesture}`);
      } else {
        state.do({ type: 'setTrackParams', id: trackId, values: { [key]: value } }, spec.name, `fx:${trackId}:${key}:${gesture}`);
      }
    },
    menu: () => {
      const t = track();
      if (!t || spec.options || spec.choices || key === 'mute' || key === 'trim') return [];
      const items: MenuItem[] = [{ label: isAutomated(t, key) ? 'Show automation' : 'Automate…', action: () => automate(state, trackId, key) }];
      if (lane(t, key)) items.push({
        label: 'Stop automating', action: () => {
          const v = liveValue(state, t, key);
          state.history.begin('Stop automating');
          state.do({ type: 'removeAutomation', id: trackId, param: key });
          state.do({ type: 'setTrackParams', id: trackId, values: { [key]: v } });
          state.history.commit();
        },
      });
      return items;
    },
  });
}

function masterControl(state: AppState, key: string, label?: string): Control {
  const spec = masterSpec(key);
  return control({
    spec, label,
    get: () => masterValue(state.song, key),
    set: (value, gesture) => state.do({ type: 'setMaster', values: { [key]: value } }, spec.name, `master:${key}:${gesture}`),
  });
}

function onOff(state: AppState, trackId: number, id: string, name: string): Control {
  const key = `${id}.on`;
  return powerButton(name,
    () => { const t = findTrack(state.song, trackId); return !!t && trackValue(t, key) > 0.5; },
    on => state.do({ type: 'setTrackParams', id: trackId, values: { [key]: on ? 1 : 0 } }, `${name} ${on ? 'on' : 'off'}`));
}

// ---- the effects panel -------------------------------------------------------

export class EffectsPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private shownFor = '';
  private controls: Control[] = [];
  private cards = new Map<string, HTMLElement>();
  // Effects shown folded to their title row, the same for every track (this computer only).
  private folded = new Set<string>(JSON.parse(localStorage.getItem('fx.folded') ?? '[]') as string[]);
  private wasOn = new Map<string, boolean>();

  constructor(state: AppState) {
    this.state = state;
    this.element = h('div.fx-panel');
    state.on(() => this.update());
    this.update();
  }

  private build(t: Track) {
    const s = this.state;
    this.controls = [];
    this.cards.clear();
    const keep = (c: Control) => { this.controls.push(c); return c.element; };

    const presets = h('select', { 'aria-label': 'Effect presets' },
      h('option', { value: '' }, 'Presets…'),
      ...effectPresets.map((p, i) => h('option', { value: String(i) }, p.name))) as HTMLSelectElement;
    presets.addEventListener('change', () => {
      const p = effectPresets[Number(presets.value)];
      presets.value = '';
      if (!p) return;
      const now = s.selectedTrack;
      if (now) s.do({ type: 'setTrackParams', id: now.id, values: p.values, reset: true }, `Preset: ${p.name}`);
    });
    const mix = h('div.fx-card.mix', {},
      h('div.fx-card-head', {}, h('strong', {}, 'Mix')),
      h('div.fx-knobs', {}, keep(trackControl(s, t.id, 'volume')), keep(trackControl(s, t.id, 'pan')), keep(trackControl(s, t.id, 'reverb', 'Reverb send'))));
    const chain = h('div.fx-chain', {}, mix);
    for (const fx of effects) {
      const power = onOff(s, t.id, fx.id, fx.name);
      this.controls.push(power);
      const fold = h('button.fx-fold', { 'aria-label': `Fold ${fx.name}` }) as HTMLButtonElement;
      const title = h('strong.fx-title', { title: 'Click to fold or unfold' }, fx.name);
      const card = h('div.fx-card', {},
        h('div.fx-card-head', {}, power.element, title, fold),
        h('div.fx-knobs', {}, ...fx.keys.map(k => keep(trackControl(s, t.id, k)))));
      const toggle = () => this.setFolded(fx.id, !this.folded.has(fx.id));
      fold.addEventListener('click', toggle);
      title.addEventListener('click', toggle);
      this.cards.set(fx.id, card);
      chain.append(card);
    }
    this.element.replaceChildren(
      h('div.fx-head', {},
        h('div', {}, h('div.kicker', {}, 'Effects, in signal order'), h('h1', {}, t.name)),
        h('div.row', {}, presets,
          h('button.quiet', { title: 'Fold the effects that are off and open the ones that are on', onclick: () => this.foldOff() }, 'Fold the off ones'),
          h('button.quiet', { onclick: () => { const now = s.selectedTrack; if (now) s.do({ type: 'setTrackParams', id: now.id, values: {}, reset: true }, 'Effects off'); } }, 'All off'))),
      chain,
      h('p.hint', {}, 'Right-click a knob to automate it. Double-click a knob to reset it.'));
  }

  private update() {
    const t = this.state.selectedTrack;
    const key = t ? `${t.id}:${t.name}` : '';
    if (key !== this.shownFor) {
      this.shownFor = key;
      this.wasOn.clear();
      if (!t) { this.element.replaceChildren(h('p.muted-text', {}, 'Add a track to give it effects.')); this.controls = []; return; }
      this.build(t);
    }
    if (!t) return;
    for (const c of this.controls) c.update();
    for (const [id, card] of this.cards) {
      const on = trackValue(t, `${id}.on`) > 0.5;
      // Switching an effect on opens it, to get at its knobs.
      if (on && this.wasOn.get(id) === false && this.folded.has(id)) this.setFolded(id, false);
      this.wasOn.set(id, on);
      card.classList.toggle('off', !on);
      this.showFold(id);
    }
  }

  private showFold(id: string) {
    const card = this.cards.get(id);
    if (!card) return;
    const folded = this.folded.has(id);
    card.classList.toggle('folded', folded);
    const b = card.querySelector('.fx-fold') as HTMLButtonElement;
    b.textContent = folded ? '▸' : '▾';
    b.title = folded ? 'Show the knobs' : 'Fold to the title';
    b.setAttribute('aria-expanded', String(!folded));
  }

  private setFolded(id: string, on: boolean) {
    if (on) this.folded.add(id); else this.folded.delete(id);
    localStorage.setItem('fx.folded', JSON.stringify([...this.folded]));
    this.showFold(id);
  }

  private foldOff() {
    const t = this.state.selectedTrack;
    if (!t) return;
    for (const id of this.cards.keys()) this.setFolded(id, trackValue(t, `${id}.on`) < 0.5);
  }

  // Automated knobs move while playing.
  tick() { if (this.element.isConnected) for (const c of this.controls) c.update(); }
}

// ---- the mixer ---------------------------------------------------------------

class Strip {
  readonly element: HTMLElement;
  private state: AppState;
  private id: number;
  private name: HTMLButtonElement;
  private fader: HTMLInputElement;
  private dbText: HTMLElement;
  private meterFill: HTMLElement;
  private mute: HTMLButtonElement;
  private solo: HTMLButtonElement;
  private chips: HTMLElement;
  private controls: Control[];
  private colorBar: HTMLElement;

  constructor(state: AppState, id: number) {
    this.state = state;
    this.id = id;
    const track = () => findTrack(state.song, id);
    this.colorBar = h('div.strip-color');
    this.name = h('button.strip-name', { title: 'Select this track' }) as HTMLButtonElement;
    this.name.addEventListener('click', () => state.selectTrack(id));
    this.chips = h('button.strip-fx', { title: 'Open this track’s effects' });
    this.chips.addEventListener('click', () => state.history.setView({ selectedTrack: id, panel: 'effects' }));
    this.controls = [trackControl(state, id, 'pan', 'Pan', 32), trackControl(state, id, 'reverb', 'Reverb', 32)];
    this.fader = h('input.fader', { type: 'range', min: '-60', max: '6', step: '0.1', 'aria-label': 'Volume' }) as HTMLInputElement;
    let gesture = 0;
    this.fader.addEventListener('pointerdown', () => { gesture = Math.random(); });
    this.fader.addEventListener('input', () => {
      const t = track();
      if (!t) return;
      const v = Number(this.fader.value);
      if (isAutomated(t, 'volume')) {
        const l = lane(t, 'volume')!;
        const at = state.playhead;
        const near = l.points.findIndex(p => Math.abs(p.beat - at) < 1 / 64);
        const points = near >= 0 ? l.points.map((p, i) => i === near ? { ...p, value: v } : p) : [...l.points, { beat: at, value: v }];
        state.do({ type: 'setAutomation', id, param: 'volume', points }, 'Automate volume', `auto:${id}:volume:${gesture}`);
      } else {
        state.do({ type: 'updateTrack', id, props: { volumeDb: v } }, 'Volume', `vol:${id}:${gesture}`);
      }
    });
    this.fader.addEventListener('dblclick', () => state.do({ type: 'updateTrack', id, props: { volumeDb: 0 } }, 'Volume'));
    this.dbText = h('span.strip-db');
    this.meterFill = h('div.strip-meter-fill');
    this.mute = h('button.small.toggle', { title: 'Mute' }, 'M') as HTMLButtonElement;
    this.mute.addEventListener('click', () => { const t = track(); if (t) state.do({ type: 'updateTrack', id, props: { mute: !t.mute } }, t.mute ? 'Unmute' : 'Mute'); });
    this.solo = h('button.small.toggle', { title: 'Solo' }, 'S') as HTMLButtonElement;
    this.solo.addEventListener('click', () => { const t = track(); if (t) state.do({ type: 'updateTrack', id, props: { solo: !t.solo } }, t.solo ? 'Unsolo' : 'Solo'); });
    this.element = h('div.strip', {},
      this.colorBar, this.name, this.chips,
      h('div.strip-knobs', {}, ...this.controls.map(c => c.element)),
      h('div.strip-fader', {}, this.fader, h('div.strip-meter', { 'aria-hidden': 'true' }, this.meterFill)),
      this.dbText,
      h('div.row', {}, this.mute, this.solo));
  }

  update(t: Track, _index: number, selected: boolean) {
    this.element.classList.toggle('selected', selected);
    // The same colour as the track's row in the timeline.
    this.colorBar.style.background = trackColors[t.id % trackColors.length];
    this.name.textContent = t.name;
    const on = effects.filter(fx => trackValue(t, `${fx.id}.on`) > 0.5).map(fx => fx.name);
    this.chips.textContent = on.length ? on.join(' · ') : 'No effects';
    this.chips.classList.toggle('none', !on.length);
    const v = liveValue(this.state, t, 'volume');
    if (document.activeElement !== this.fader || isAutomated(t, 'volume')) this.fader.value = String(v);
    this.fader.classList.toggle('automated', isAutomated(t, 'volume'));
    this.dbText.textContent = formatParam(trackSpec('volume'), v);
    this.mute.setAttribute('aria-pressed', String(t.mute));
    this.solo.setAttribute('aria-pressed', String(t.solo));
    for (const c of this.controls) c.update();
  }

  meter(level: number) {
    const db = level > 1e-5 ? 20 * Math.log10(level) : -100;
    this.meterFill.style.height = `${Math.max(0, Math.min(100, (db + 60) / 66 * 100))}%`;
    this.meterFill.classList.toggle('hot', db > -1);
  }
}

export class MixerPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private strips = new Map<number, Strip>();
  private stripBox: HTMLElement;
  private masterControls: Control[];
  private limiter: Control;
  private meters: Record<string, HTMLElement> = {};
  private masterFader: HTMLInputElement;
  private peakL: HTMLElement;
  private peakR: HTMLElement;
  private reduction: HTMLElement;

  constructor(state: AppState) {
    this.state = state;
    this.stripBox = h('div.strips');
    const reverb = ['reverb.decay', 'reverb.size', 'reverb.predelay', 'reverb.damping', 'reverb.lowcut', 'reverb.level'].map(k => masterControl(state, k));
    this.limiter = powerButton('Limiter', () => masterValue(state.song, 'limiter.on') > 0.5,
      on => state.do({ type: 'setMaster', values: { 'limiter.on': on ? 1 : 0 } }, on ? 'Limiter on' : 'Limiter off'));
    const limit = ['limiter.drive', 'limiter.ceiling', 'limiter.release'].map(k => masterControl(state, k));
    this.masterControls = [...reverb, ...limit, this.limiter];
    this.masterFader = h('input.fader', { type: 'range', min: '-24', max: '12', step: '0.1', 'aria-label': 'Master gain' }) as HTMLInputElement;
    let gesture = 0;
    this.masterFader.addEventListener('pointerdown', () => { gesture = Math.random(); });
    this.masterFader.addEventListener('input', () =>
      state.do({ type: 'setMaster', values: { 'master.gain': Number(this.masterFader.value) } }, 'Master gain', `master:gain:${gesture}`));
    this.masterFader.addEventListener('dblclick', () => state.do({ type: 'setMaster', values: { 'master.gain': 0 } }, 'Master gain'));
    this.peakL = h('div.strip-meter-fill');
    this.peakR = h('div.strip-meter-fill');
    this.reduction = h('div.gr-fill');
    const readout = (key: string, label: string, title: string) => {
      this.meters[key] = h('strong', {}, '–');
      return h('div.readout', { title }, h('span.caption', {}, label), this.meters[key]);
    };
    const master = h('div.master', {},
      h('div.master-section', {},
        h('div.fx-card-head', {}, h('strong', {}, 'Reverb'), h('span.muted-text', {}, 'Shared plate; tracks send to it')),
        h('div.fx-knobs', {}, ...reverb.map(c => c.element))),
      h('div.master-section', {},
        h('div.fx-card-head', {}, this.limiter.element, h('strong', {}, 'Limiter')),
        h('div.fx-knobs', {}, ...limit.map(c => c.element)),
        h('div.gr', { title: 'How much the limiter is turning the mix down' }, h('span.caption', {}, 'Reduction'), h('div.gr-bar', {}, this.reduction))),
      h('div.master-section.readouts', {},
        readout('short', 'Loudness', 'Short-term loudness (last 3 s), LUFS. Streaming services aim for about -14; game music often sits lower'),
        readout('integrated', 'Since play', 'Integrated loudness since you pressed play, gated as EBU R128 does'),
        readout('peak', 'Peak', 'Highest sample since you pressed play, dB below full scale'),
        readout('overs', 'Clipped', 'Samples over full scale since you pressed play. The limiter keeps this at 0'),
        readout('dropouts', 'Dropouts', 'Times the sound card ran dry since the app started, as Chromium counts them')),
      h('div.strip.master-strip', {},
        h('div.strip-color', { style: { background: 'var(--text)' } }),
        h('div.strip-name', {}, 'Master'),
        h('div.strip-fader', {}, this.masterFader, h('div.strip-meter.stereo', { 'aria-hidden': 'true' }, this.peakL, this.peakR)),
        (this.meters.gain = h('span.strip-db'))));
    // Space: narrow strips, and the master sections folded down to the master fader.
    const compact = h('button.mixer-tool', { 'aria-pressed': 'false' }, '⇔') as HTMLButtonElement;
    const fold = h('button.mixer-tool', { 'aria-pressed': 'false' }) as HTMLButtonElement;
    const tools = h('div.mixer-tools', {}, compact, fold);
    this.element = h('div.mixer', {}, this.stripBox, h('div.mixer-side', {}, tools, master));
    const apply = () => {
      const c = localStorage.getItem('mixer.compact') === '1', f = localStorage.getItem('mixer.masterFolded') === '1';
      this.element.classList.toggle('compact', c);
      this.element.classList.toggle('master-folded', f);
      compact.setAttribute('aria-pressed', String(c));
      compact.title = c ? 'Wide channel strips' : 'Narrow channel strips: more tracks fit';
      fold.setAttribute('aria-pressed', String(f));
      fold.textContent = f ? '◂' : '▸';
      fold.title = f ? 'Show the reverb, limiter and loudness' : 'Fold the reverb, limiter and loudness away';
    };
    compact.addEventListener('click', () => { localStorage.setItem('mixer.compact', localStorage.getItem('mixer.compact') === '1' ? '0' : '1'); apply(); });
    fold.addEventListener('click', () => { localStorage.setItem('mixer.masterFolded', localStorage.getItem('mixer.masterFolded') === '1' ? '0' : '1'); apply(); });
    apply();
    state.on(() => this.update());
    this.update();
  }

  private update() {
    const song = this.state.song;
    const seen = new Set<number>();
    song.tracks.forEach((t, i) => {
      seen.add(t.id);
      let strip = this.strips.get(t.id);
      if (!strip) { strip = new Strip(this.state, t.id); this.strips.set(t.id, strip); }
      strip.update(t, i, t.id === this.state.selectedTrack?.id);
      if (this.stripBox.children[i] !== strip.element) this.stripBox.insertBefore(strip.element, this.stripBox.children[i] ?? null);
    });
    for (const [id, strip] of this.strips) if (!seen.has(id)) { strip.element.remove(); this.strips.delete(id); }
    for (const c of this.masterControls) c.update();
    const gain = masterValue(song, 'master.gain');
    if (document.activeElement !== this.masterFader) this.masterFader.value = String(gain);
    this.meters.gain.textContent = formatParam(masterSpec('master.gain'), gain);
  }

  tick() {
    if (!this.element.isConnected) return;
    for (const [id, strip] of this.strips) { const t = findTrack(this.state.song, id); if (t) strip.update(t, this.state.song.tracks.indexOf(t), t.id === this.state.selectedTrack?.id); }
  }

  meter(levels: Map<number, number>, m: MasterMeter, dropouts: number | null) {
    if (!this.element.isConnected) return;
    for (const [id, strip] of this.strips) strip.meter(levels.get(id) ?? 0);
    const bar = (el: HTMLElement, level: number) => {
      const db = level > 1e-5 ? 20 * Math.log10(level) : -100;
      el.style.height = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
      el.classList.toggle('hot', db > -1.5);
    };
    bar(this.peakL, m.peakL);
    bar(this.peakR, m.peakR);
    this.reduction.style.width = `${Math.min(100, m.reduction / 12 * 100)}%`;
    const lufs = (x: number) => x <= -70 ? '–' : `${x.toFixed(1)} LUFS`;
    this.meters.short.textContent = lufs(m.shortTerm);
    this.meters.integrated.textContent = lufs(m.integrated);
    this.meters.peak.textContent = m.maxPeak <= -100 ? '–' : `${m.maxPeak.toFixed(1)} dB`;
    this.meters.overs.textContent = String(m.overs);
    this.meters.overs.classList.toggle('bad', m.overs > 0);
    this.meters.dropouts.textContent = dropouts === null ? 'n/a' : String(dropouts);
    this.meters.dropouts.classList.toggle('bad', !!dropouts);
  }
}
