// The selected track's effects, and the mixer: every track's fader, pan and
// sends side by side, with the shared reverb, the limiter and the meters.
import { h } from '../dom';
import { control, powerButton, type Control } from './knob';
import { contextMenu, type MenuItem } from './inline';
import { EqGraph } from './eqgraph';
import { trackColors, type AppState } from './state';
import { laneValue } from '../audio/compile.ts';
import {
  chainOf, classicChain, effectPresets, formatParam, fxTypes, instanceName, instanceType, masterSpec, masterValue, maxChain,
  maxSends, newInstance, trackSpec, trackValue,
} from '../audio/params.ts';
import { findTrack, isBus, routingProblem, type Send, type Track } from '../song/model.ts';
import type { MasterMeter, Meter } from '../engine';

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
  name = name || instanceName(id);
  return powerButton(name,
    () => { const t = findTrack(state.song, trackId); return !!t && trackValue(t, key) > 0.5; },
    on => state.do({ type: 'setTrackParams', id: trackId, values: { [key]: on ? 1 : 0 } }, `${name} ${on ? 'on' : 'off'}`));
}

// ---- routing --------------------------------------------------------------------

const fxDragType = 'text/x-music-maker-effect';

// Where a track's output goes: the master or a bus, as a menu.
export function outputMenu(state: AppState, t: Track, x: number, y: number) {
  const buses = state.song.tracks.filter(b => isBus(b) && b.id !== t.id);
  contextMenu(x, y, [
    { label: 'Master', hint: t.output === undefined ? '✓' : undefined, action: () => state.do({ type: 'setRouting', id: t.id, output: null }, 'Output to the master') },
    ...buses.map(b => ({
      label: b.name, hint: t.output === b.id ? '✓' : undefined,
      disabled: !!routingProblem(state.song, t.id, [b.id]),
      action: () => state.do({ type: 'setRouting', id: t.id, output: b.id }, `Output to ${b.name}`),
    })),
    null,
    { label: 'A new bus…', action: () => newBusFor(state, [t.id], 'output') },
  ]);
}

// A new bus that these tracks play into (output) or send to (send), as one step.
export function newBusFor(state: AppState, ids: number[], how: 'output' | 'send', name = how === 'send' ? 'Return' : 'Bus') {
  const h = state.history;
  const tracks = ids.map(id => findTrack(state.song, id)).filter((t): t is Track => !!t);
  const last = Math.max(...tracks.map(t => state.song.tracks.indexOf(t)));
  h.begin(how === 'send' ? 'Send to a new bus' : 'Play into a new bus');
  try {
    // A group's bus goes under its tracks; a return goes at the end, with the others.
    const index = how === 'send' ? state.song.tracks.length : last + 1;
    const bus = h.do({ type: 'addTrack', sound: tracks[0]?.sound ?? state.song.tracks[0].sound, kind: 'bus', name, index })!;
    // A send's return starts as a reverb with nothing dry.
    if (how === 'send') {
      h.do({ type: 'setChain', id: bus, chain: ['reverb'] });
      h.do({ type: 'setTrackParams', id: bus, values: { 'reverb.on': 1, 'reverb.mix': 1, 'reverb.dry': 0 } });
    }
    for (const t of tracks) {
      if (how === 'output') h.do({ type: 'setRouting', id: t.id, output: bus });
      else {
        const sends = [...(t.sends ?? []), { to: bus }];
        if (sends.length > maxSends) continue;
        h.do({ type: 'setRouting', id: t.id, sends });
        h.do({ type: 'setTrackParams', id: t.id, values: { [`send${sends.length}`]: 0.5 } });
      }
    }
    h.commit();
    state.selectTrack(bus);
  } catch (err) {
    h.cancel();
    state.toast((err as Error).message);
  }
}

// ---- the effects panel -------------------------------------------------------

export class EffectsPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private shownFor = '';
  private controls: Control[] = [];
  private cards = new Map<string, HTMLElement>();
  private graphs: EqGraph[] = [];
  private reductionBars: HTMLElement[] = [];
  private scoped: number | null = null;
  // Effects shown folded to their title row, the same for every track (this computer only).
  private folded = new Set<string>(JSON.parse(localStorage.getItem('fx.folded') ?? '[]') as string[]);
  private wasOn = new Map<string, boolean>();
  private eqBand = new Map<string, number>();   // the band picked in each EQ

  constructor(state: AppState) {
    this.state = state;
    this.element = h('div.fx-panel');
    state.on(() => this.update());
    this.update();
  }

  private setChain(t: Track, chain: string[], label: string) {
    this.state.do({ type: 'setChain', id: t.id, chain }, label);
  }

  private addMenu(t: Track, x: number, y: number, at?: number) {
    const chain = chainOf(t);
    const full = chain.length >= maxChain;
    contextMenu(x, y, fxTypes.map(type => ({
      label: type.name, disabled: full,
      hint: chain.some(i => instanceType(i) === type) ? 'another' : undefined,
      action: () => {
        const inst = newInstance(chain, type.id);
        const next = [...chain];
        next.splice(at ?? next.length, 0, inst);
        const h = this.state.history;
        h.begin(`Add ${type.name}`);
        try {
          h.do({ type: 'setChain', id: t.id, chain: next });
          h.do({ type: 'setTrackParams', id: t.id, values: { [`${inst}.on`]: 1 } });
          h.commit();
          this.setFolded(inst, false);
        } catch (err) { h.cancel(); this.state.toast((err as Error).message); }
      },
    })));
  }

  private cardMenu(t: Track, inst: string, x: number, y: number) {
    const chain = chainOf(t);
    const i = chain.indexOf(inst);
    const move = (to: number) => { const next = chain.filter(c => c !== inst); next.splice(to, 0, inst); this.setChain(t, next, `Move ${instanceName(inst)}`); };
    contextMenu(x, y, [
      { label: 'Move earlier', disabled: i <= 0, action: () => move(i - 1) },
      { label: 'Move later', disabled: i >= chain.length - 1, action: () => move(i + 1) },
      { label: 'Add an effect before…', disabled: chain.length >= maxChain, action: () => this.addMenu(t, x, y, i) },
      { label: 'Duplicate', disabled: chain.length >= maxChain, action: () => {
        const type = instanceType(inst)!;
        const copy = newInstance(chain, type.id);
        const next = [...chain];
        next.splice(i + 1, 0, copy);
        const values: Record<string, number> = {};
        for (const p of type.params) {
          const from = inst + p.key.slice(type.id.length), to = copy + p.key.slice(type.id.length);
          values[to] = trackValue(t, from);
        }
        const h = this.state.history;
        h.begin(`Duplicate ${instanceName(inst)}`);
        h.do({ type: 'setChain', id: t.id, chain: next });
        h.do({ type: 'setTrackParams', id: t.id, values });
        h.commit();
      } },
      null,
      { label: 'Remove', danger: true, action: () => this.setChain(t, chain.filter(c => c !== inst), `Remove ${instanceName(inst)}`) },
    ]);
  }

  private mixCard(t: Track, keep: (c: Control) => HTMLElement): HTMLElement {
    const s = this.state;
    const output = h('button.small.route', { title: 'Where this track plays: the master, or a bus' },
      `→ ${t.output !== undefined ? findTrack(s.song, t.output)?.name ?? '?' : 'Master'}`);
    output.addEventListener('click', () => { const r = output.getBoundingClientRect(); outputMenu(s, t, r.left, r.bottom + 2); });
    const sends = (t.sends ?? []).map((send, k) => {
      const bus = findTrack(s.song, send.to);
      const pre = h('button.small.toggle', { 'aria-pressed': String(!!send.pre), title: 'Before the fader: the send stays when you pull the fader down' }, 'Pre');
      pre.addEventListener('click', () => s.do({ type: 'setRouting', id: t.id, sends: t.sends!.map((x, i) => i === k ? { ...x, pre: !x.pre } : x) }, send.pre ? 'Send after the fader' : 'Send before the fader'));
      const remove = h('button.icon-button.small', { 'aria-label': `Remove the send to ${bus?.name}`, title: 'Remove this send' }, '×');
      remove.addEventListener('click', () => {
        // Later sends move up, with their levels.
        const rest = t.sends!.filter((_, i) => i !== k);
        const values: Record<string, number | null> = {};
        for (let i = k; i < maxSends; i++) values[`send${i + 1}`] = i < rest.length ? trackValue(t, `send${i + 2}`) : null;
        const hist = s.history;
        hist.begin('Remove send');
        hist.do({ type: 'setTrackParams', id: t.id, values });
        hist.do({ type: 'setRouting', id: t.id, sends: rest });
        hist.commit();
      });
      return h('div.send-row', {}, keep(trackControl(s, t.id, `send${k + 1}`, `→ ${bus?.name ?? '?'}`, 34)), pre, remove);
    });
    const addSend = h('button.small.quiet', { title: 'Send a copy of this track to a bus, such as a shared reverb' }, '+ Send');
    addSend.disabled = (t.sends?.length ?? 0) >= maxSends;
    addSend.addEventListener('click', () => {
      const r = addSend.getBoundingClientRect();
      const now = t.sends ?? [];
      const buses = s.song.tracks.filter(b => isBus(b) && b.id !== t.id && !now.some(x => x.to === b.id));
      const add = (to: number) => {
        const hist = s.history;
        hist.begin('Add send');
        try {
          hist.do({ type: 'setRouting', id: t.id, sends: [...now, { to } as Send] });
          hist.do({ type: 'setTrackParams', id: t.id, values: { [`send${now.length + 1}`]: 0.5 } });
          hist.commit();
        } catch (err) { hist.cancel(); s.toast((err as Error).message); }
      };
      contextMenu(r.left, r.bottom + 2, [
        ...buses.map(b => ({ label: b.name, disabled: !!routingProblem(s.song, t.id, [b.id]), action: () => add(b.id) })),
        ...(buses.length ? [null] : []),
        { label: 'A new return with a reverb', action: () => newBusFor(s, [t.id], 'send', 'Reverb return') },
      ]);
    });
    return h('div.fx-card.mix', {},
      h('div.fx-card-head', {}, h('strong', {}, isBus(t) ? 'Bus' : 'Mix'), output),
      h('div.fx-knobs', {}, keep(trackControl(s, t.id, 'volume')), keep(trackControl(s, t.id, 'pan')), keep(trackControl(s, t.id, 'reverb', 'Reverb send'))),
      ...sends,
      h('div.row', {}, addSend));
  }

  private effectCard(t: Track, inst: string, keep: (c: Control) => HTMLElement): HTMLElement | null {
    const s = this.state;
    const type = instanceType(inst);
    if (!type) return null;
    const power = onOff(s, t.id, inst, instanceName(inst));
    this.controls.push(power);
    const fold = h('button.fx-fold', { 'aria-label': `Fold ${instanceName(inst)}` }) as HTMLButtonElement;
    const title = h('strong.fx-title', { title: 'Click to fold or unfold; drag to move it in the chain' }, instanceName(inst));
    const more = h('button.fx-more', { 'aria-label': `${instanceName(inst)} menu`, title: 'Move, duplicate or remove' }, '⋯');
    const head = h('div.fx-card-head', { draggable: 'true' }, h('span.fx-grip', { 'aria-hidden': 'true' }, '⠿'), power.element, title, more, fold);
    const key = (k: string) => inst + k.slice(type.id.length);
    const body: HTMLElement[] = [];
    if (type.graph) {
      const graph = new EqGraph(s, t.id, inst);
      this.graphs.push(graph);
      const bandKnobs = h('div.fx-knobs.eq-band');
      const showBand = (b: number) => {
        this.eqBand.set(inst, b);
        const n = b + 1;
        const ks = [`${inst}.b${n}On`, `${inst}.b${n}Type`, `${inst}.b${n}Freq`, `${inst}.b${n}Gain`, `${inst}.b${n}Q`];
        const labels = [`Band ${n}`, 'Shape', 'Freq', 'Gain', 'Width'];
        const made = ks.map((k, i) => trackControl(s, t.id, k, labels[i]));
        this.controls.push(...made);
        bandKnobs.replaceChildren(...made.map(c => c.element));
      };
      graph.onSelect = showBand;
      graph.selected = this.eqBand.get(inst) ?? 2;
      showBand(graph.selected);
      body.push(graph.element, bandKnobs);
    } else {
      body.push(h('div.fx-knobs', {}, ...type.knobs.map(k => keep(trackControl(s, t.id, key(k))))));
    }
    if (type.id === 'comp') {
      const scKey = key('comp.sidechain');
      const others = s.song.tracks.filter(x => x.id !== t.id);
      const pick = h('select.small', { 'aria-label': 'Sidechain', title: 'The sound that drives the compressor: its own, or another track’s (after its effects, before its fader)' },
        h('option', { value: '0' }, 'Listens to itself'),
        ...others.map(x => h('option', { value: String(x.id) }, `Ducks under ${x.name}`))) as HTMLSelectElement;
      pick.value = String(trackValue(t, scKey) || 0);
      pick.addEventListener('change', () => s.do({ type: 'setTrackParams', id: t.id, values: { [scKey]: Number(pick.value) } }, Number(pick.value) ? 'Sidechain' : 'No sidechain'));
      const bar = h('div.gr-fill');
      this.reductionBars.push(bar);
      body.push(h('div.row.comp-row', {}, pick, h('div.gr', { title: 'How much the compressors on this track are turning it down' }, h('span.caption', {}, 'Reduction'), h('div.gr-bar', {}, bar))));
    }
    const card = h('div.fx-card', { 'data-inst': inst }, head, ...body);
    if (type.graph) card.classList.add('wide');
    const toggle = () => this.setFolded(inst, !this.folded.has(inst));
    fold.addEventListener('click', toggle);
    title.addEventListener('click', toggle);
    more.addEventListener('click', () => { const r = more.getBoundingClientRect(); this.cardMenu(t, inst, r.left, r.bottom + 2); });
    head.addEventListener('contextmenu', e => { e.preventDefault(); this.cardMenu(t, inst, e.clientX, e.clientY); });
    // Drag a card by its head to move it in the chain.
    head.addEventListener('dragstart', e => { e.dataTransfer?.setData(fxDragType, inst); e.dataTransfer!.effectAllowed = 'move'; card.classList.add('dragging'); });
    head.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', e => {
      if (!e.dataTransfer?.types.includes(fxDragType)) return;
      e.preventDefault();
      const r = card.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      card.classList.toggle('drop-before', !after);
      card.classList.toggle('drop-after', after);
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-before', 'drop-after'));
    card.addEventListener('drop', e => {
      card.classList.remove('drop-before', 'drop-after');
      const moving = e.dataTransfer?.getData(fxDragType);
      if (!moving || moving === inst) return;
      e.preventDefault();
      const r = card.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      const chain = chainOf(t).filter(c => c !== moving);
      chain.splice(chain.indexOf(inst) + (after ? 1 : 0), 0, moving);
      this.setChain(t, chain, `Move ${instanceName(moving)}`);
    });
    this.cards.set(inst, card);
    return card;
  }

  private build(t: Track) {
    const s = this.state;
    this.controls = [];
    this.cards.clear();
    this.graphs = [];
    this.reductionBars = [];
    const keep = (c: Control) => { this.controls.push(c); return c.element; };

    const presets = h('select', { 'aria-label': 'Effect presets' },
      h('option', { value: '' }, 'Presets…'),
      ...effectPresets.map((p, i) => h('option', { value: String(i) }, p.name))) as HTMLSelectElement;
    presets.addEventListener('change', () => {
      const p = effectPresets[Number(presets.value)];
      presets.value = '';
      const now = s.selectedTrack;
      if (!p || !now) return;
      // A preset sets the classic chain.
      const h2 = s.history;
      h2.begin(`Preset: ${p.name}`);
      if (now.chain) h2.do({ type: 'setChain', id: now.id, chain: classicChain });
      h2.do({ type: 'setTrackParams', id: now.id, values: { ...p.values, ...keepRouting(now) }, reset: true });
      h2.commit();
    });
    const add = h('button.small', { title: 'Add an effect to the end of the chain' }, '+ Effect');
    add.addEventListener('click', () => { const r = add.getBoundingClientRect(); this.addMenu(t, r.left, r.bottom + 2); });
    const chain = h('div.fx-chain', {}, this.mixCard(t, keep));
    for (const inst of chainOf(t)) { const card = this.effectCard(t, inst, keep); if (card) chain.append(card); }
    const tail = h('button.fx-add-card', { title: 'Add an effect to the end of the chain' }, '+');
    tail.addEventListener('click', () => { const r = tail.getBoundingClientRect(); this.addMenu(t, r.left, r.bottom + 2); });
    chain.append(tail);
    this.element.replaceChildren(
      h('div.fx-head', {},
        h('div', {}, h('div.kicker', {}, 'Effects, in signal order'), h('h1', {}, t.name)),
        h('div.row', {}, add, presets,
          h('button.quiet', { title: 'Fold the effects that are off and open the ones that are on', onclick: () => this.foldOff() }, 'Fold the off ones'),
          h('button.quiet', { onclick: () => { const now = s.selectedTrack; if (now) s.do({ type: 'setTrackParams', id: now.id, values: keepRouting(now), reset: true }, 'Effects off'); } }, 'All off'))),
      chain,
      h('p.hint', {}, 'Drag an effect’s title to move it. Right-click a knob to automate it. Double-click a knob to reset it.'));
  }

  private update() {
    const t = this.state.selectedTrack;
    const s = this.state.song;
    const key = t ? [t.id, t.name, chainOf(t).join(), t.output, JSON.stringify(t.sends ?? []), s.tracks.map(x => `${x.id}:${x.name}:${x.kind}`).join()].join('|') : '';
    if (key !== this.shownFor) {
      this.shownFor = key;
      this.wasOn.clear();
      if (!t) { this.element.replaceChildren(h('p.muted-text', {}, 'Add a track to give it effects.')); this.controls = []; this.graphs = []; this.listen(); return; }
      this.build(t);
    }
    this.listen();
    if (!t) return;
    for (const c of this.controls) c.update();
    for (const g of this.graphs) g.draw();
    for (const [id, card] of this.cards) {
      const on = trackValue(t, `${id}.on`) > 0.5;
      // Switching an effect on opens it, to get at its knobs.
      if (on && this.wasOn.get(id) === false && this.folded.has(id)) this.setFolded(id, false);
      this.wasOn.set(id, on);
      card.classList.toggle('off', !on);
      this.showFold(id);
    }
  }

  // The analyser runs while an open EQ graph is on screen.
  private listen() {
    const t = this.state.selectedTrack;
    const want = t && this.graphs.length && this.element.isConnected ? t.id : null;
    if (want === this.scoped) return;
    this.scoped = want;
    this.state.engine?.scope?.(want);
    if (want === null) for (const g of this.graphs) g.clearScope();
  }

  meter(m: Meter) {
    if (!this.element.isConnected) { this.listen(); return; }
    const t = this.state.selectedTrack;
    if (m.scope && t && t.id === this.scoped) for (const g of this.graphs) g.scope(m.scope);
    const red = t ? m.reductions.get(t.id) ?? 0 : 0;
    for (const bar of this.reductionBars) bar.style.width = `${Math.min(100, red / 18 * 100)}%`;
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
  tick() { if (this.element.isConnected) for (const c of this.controls) c.update(); this.listen(); }
}

// A reset keeps the sends' levels and sidechains: they belong to the routing.
function keepRouting(t: Track): Record<string, number> {
  return Object.fromEntries(Object.entries(t.fx).filter(([k]) => /^send\d$/.test(k)));
}

// ---- a bus's own panel ---------------------------------------------------------

// What plays into the selected bus, and a quick way to add more.
export class BusPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private shown = '';

  constructor(state: AppState) {
    this.state = state;
    this.element = h('div.bus-panel');
    state.on(() => this.update());
  }

  update() {
    const s = this.state;
    const bus = s.selectedTrack;
    if (!bus || !isBus(bus)) return;
    const key = JSON.stringify([bus.id, bus.name, s.song.tracks.map(t => [t.id, t.name, t.output, t.sends])]);
    if (key === this.shown) return;
    this.shown = key;
    const into = s.song.tracks.filter(t => t.output === bus.id);
    const sending = s.song.tracks.filter(t => t.sends?.some(x => x.to === bus.id));
    const row = (t: Track, how: string, remove: () => void) => h('div.bus-row', {},
      h('span.bus-swatch', { style: { background: trackColors[t.id % trackColors.length] } }),
      h('button.link', { onclick: () => s.selectTrack(t.id), title: 'Select this track' }, t.name),
      h('span.muted-text', {}, how),
      h('button.small.quiet', { onclick: remove, title: 'Stop it playing into this bus' }, 'Remove'));
    const candidates = s.song.tracks.filter(t => t.id !== bus.id && t.output !== bus.id && !routingProblem(s.song, t.id, [bus.id]));
    const add = h('button.small', { title: 'Play another track into this bus instead of the master' }, '+ Route a track here');
    add.disabled = !candidates.length;
    add.addEventListener('click', () => {
      const r = add.getBoundingClientRect();
      contextMenu(r.left, r.bottom + 2, candidates.map(t => ({ label: t.name, action: () => s.do({ type: 'setRouting', id: t.id, output: bus.id }, `Output to ${bus.name}`) })));
    });
    const out = h('button.small.route', { title: 'Where this bus plays: the master, or another bus' },
      `→ ${bus.output !== undefined ? findTrack(s.song, bus.output)?.name ?? '?' : 'Master'}`);
    out.addEventListener('click', () => { const r = out.getBoundingClientRect(); outputMenu(s, bus, r.left, r.bottom + 2); });
    this.element.replaceChildren(
      h('div.fx-head', {},
        h('div', {}, h('div.kicker', {}, 'Bus'), h('h1', {}, bus.name)),
        h('div.row', {}, out, h('button.small', { onclick: () => s.history.setView({ panel: 'effects' }) }, 'Effects'))),
      h('p.muted-text', {}, 'A bus plays what other tracks play into it (their output) or send to it, through its own effects and fader. Use one to compress all the drums together, or as a shared reverb that tracks send to.'),
      h('div.bus-list', {},
        h('div.caption', {}, 'Playing into it'),
        ...(into.length ? into.map(t => row(t, '', () => s.do({ type: 'setRouting', id: t.id, output: null }, 'Output to the master'))) : [h('p.muted-text', {}, 'Nothing yet.')]),
        h('div.row', {}, add),
        h('div.caption', {}, 'Sending to it'),
        ...(sending.length ? sending.map(t => {
          const k = t.sends!.findIndex(x => x.to === bus.id);
          return row(t, `send ${Math.round(trackValue(t, `send${k + 1}`) * 100)}%${t.sends![k].pre ? ', before the fader' : ''}`, () => {
            const rest = t.sends!.filter((_, i) => i !== k);
            const values: Record<string, number | null> = {};
            for (let i = k; i < maxSends; i++) values[`send${i + 1}`] = i < rest.length ? trackValue(t, `send${i + 2}`) : null;
            s.history.begin('Remove send');
            s.do({ type: 'setTrackParams', id: t.id, values });
            s.do({ type: 'setRouting', id: t.id, sends: rest });
            s.history.commit();
          });
        }) : [h('p.muted-text', {}, 'Nothing yet. Add a send from a track’s Effects tab.')])));
  }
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
  private route: HTMLButtonElement;
  private grFill: HTMLElement;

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
    this.route = h('button.strip-route', { title: 'Where this track plays: the master, or a bus' }) as HTMLButtonElement;
    this.route.addEventListener('click', () => { const t = track(); if (t) { const r = this.route.getBoundingClientRect(); outputMenu(state, t, r.left, r.bottom + 2); } });
    this.grFill = h('div.strip-gr-fill');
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
      h('div.strip-fader', {}, this.fader, h('div.strip-meter', { 'aria-hidden': 'true' }, this.meterFill),
        h('div.strip-gr', { title: 'Compression on this track' }, this.grFill)),
      this.dbText,
      h('div.row', {}, this.mute, this.solo),
      this.route);
  }

  update(t: Track, _index: number, selected: boolean) {
    this.element.classList.toggle('selected', selected);
    // The same colour as the track's row in the timeline.
    this.colorBar.style.background = trackColors[t.id % trackColors.length];
    this.name.textContent = t.name;
    this.element.classList.toggle('bus', isBus(t));
    const out = t.output !== undefined ? findTrack(this.state.song, t.output)?.name ?? '?' : 'Master';
    this.route.textContent = `→ ${out}`;
    this.route.classList.toggle('to-bus', t.output !== undefined);
    const on = chainOf(t).filter(inst => trackValue(t, `${inst}.on`) > 0.5).map(instanceName);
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

  meter(level: number, reduction = 0) {
    this.grFill.style.height = `${Math.min(100, reduction / 18 * 100)}%`;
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

  meter(levels: Map<number, number>, m: MasterMeter, dropouts: number | null, reductions?: Map<number, number>) {
    if (!this.element.isConnected) return;
    for (const [id, strip] of this.strips) strip.meter(levels.get(id) ?? 0, reductions?.get(id) ?? 0);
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
