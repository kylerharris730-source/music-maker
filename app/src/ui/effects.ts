// The selected track's effects, and the mixer: every track's fader, pan and
// sends side by side, with the shared reverb, the limiter and the meters.
import { h } from '../dom';
import { powerButton, type Control } from './knob';
import { contextMenu, type MenuItem } from './inline';
import { EqGraph } from './eqgraph';
import { isMoving, liveSetting, moveSetting, settingControl, settingMenu, storedValue, type Owner } from './moving';
import { RackEditor } from './rack';
import { newPatch, type RackPatch } from '../audio/rack.ts';
import { rackEffects } from '../audio/racks.ts';
import { isBuiltIn } from '../audio/instruments.ts';
import type { Command } from '../song/commands.ts';
import { trackColor, type AppState } from './state';
import {
  chainOf, classicChain, effectPresets, formatParam, fxType, instanceName, instanceType, masterChainOf, masterPresets, masterSpec, masterValue, maxChain,
  maxSends, newInstance, trackSpec, trackValue,
} from '../audio/params.ts';
import { findTrack, isBus, routingProblem, type Send, type Track } from '../song/model.ts';
import type { Meter } from '../engine';
import { Reference } from './reference';

// ---- one control -------------------------------------------------------------

export const trackControl = (state: AppState, trackId: number, key: string, label?: string, size?: number) => settingControl(state, trackId, key, { label, size });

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

// Whose effects: a track's, or the ones the whole mix goes through (owner null).
class ChainHost {
  constructor(private state: AppState, readonly owner: Owner) {}
  get track(): Track | null { return this.owner === null ? null : findTrack(this.state.song, this.owner); }
  get chain(): string[] { const t = this.track; return t ? chainOf(t) : masterChainOf(this.state.song); }
  // A setting's key, as the owner has it: the master's effects carry "fx." in front.
  key(k: string) { return this.owner === null ? `fx.${k}` : k; }
  value(k: string) { return storedValue(this.state.song, this.owner, this.key(k)); }
  values(v: Record<string, number>): Command {
    return this.owner === null ? { type: 'setMaster', values: Object.fromEntries(Object.entries(v).map(([k, x]) => [this.key(k), x])) } : { type: 'setTrackParams', id: this.owner, values: v };
  }
  rack(inst: string): RackPatch | undefined { return (this.track ? this.track.racks : this.state.song.masterRacks)?.[inst]; }
}

const sameRack = (a: RackPatch, b: RackPatch) => { const text = (p: RackPatch) => JSON.stringify([p.modules.map(m => [m.id, Object.entries(m.p).sort()]), p.cables]); return text(a) === text(b); };

// The effects by what they are for, and what each does, for the menu that adds one.
const fxGroups: [string, [string, string][]][] = [
  ['Tone', [['eq', 'Three bands and a low cut: quick and musical'], ['peq', 'Six bands drawn as a curve, over the live spectrum'], ['filter', 'Takes away the top or the bottom'], ['dyneq', 'Two EQ bands that act only when their part gets loud']]],
  ['Loudness', [['comp', 'Evens out loud and quiet; ducks under another track'], ['multiband', 'Compresses lows, mids and highs apart'], ['gate', 'Shuts between notes, or opens with another track'], ['deess', 'Softens sharp S sounds'], ['transient', 'More or less snap on every hit'], ['clip', 'Shaves off peaks, for loudness']]],
  ['Colour', [['drive', 'Warmth to fuzz'], ['tape', 'Saturation, wobble and hiss'], ['crush', 'Old samplers and consoles'], ['tune', 'Pulls a voice onto the notes of a scale']]],
  ['Movement', [['chorus', 'Doubles a sound, slightly out'], ['flanger', 'A sweeping comb, like a jet'], ['phaser', 'Slow turning notches'], ['tremolo', 'Volume or side to side, in waves']]],
  ['Space', [['delay', 'Echoes in time with the song'], ['reverb', 'A smooth plate'], ['space', 'Rooms, halls, a spring, or any recorded space'], ['grain', 'Clouds of tiny pieces of the sound']]],
  ['Tools', [['utility', 'Gain, width, mono bass'], ['rack', 'An effect of your own, built from modules']]],
];

export class EffectsPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private shownFor = '';
  private controls: Control[] = [];
  private cards = new Map<string, HTMLElement>();
  private graphs: EqGraph[] = [];
  private reductionBars: HTMLElement[] = [];
  private scoped: Owner | 'none' = 'none';
  private rack: RackEditor;
  private lastTrack: number | undefined;
  private rackOpen: string | null = null;      // the rack effect whose modules are shown in place of the chain
  // Effects shown folded to their title row, the same for every track (this computer only).
  private folded = new Set<string>(JSON.parse(localStorage.getItem('fx.folded') ?? '[]') as string[]);
  private wasOn = new Map<string, boolean>();
  private eqBand = new Map<string, number>();   // the band picked in each EQ

  constructor(state: AppState) {
    this.state = state;
    this.rack = new RackEditor(state);
    this.element = h('div.fx-panel');
    state.on(() => this.update());
    this.update();
  }

  private get owner(): Owner | undefined { return this.state.effectsOf === 'song' ? null : this.state.selectedTrack?.id; }

  private setChain(o: ChainHost, chain: string[], label: string) { this.state.do({ type: 'setChain', id: o.owner, chain }, label); }

  // Track or master, at the left of every head.
  private whose(): HTMLElement {
    return h('div.segmented', { role: 'group', 'aria-label': 'Whose effects' }, ...(['track', 'song'] as const).map(which => {
      const b = h('button', { 'aria-pressed': String(this.state.effectsOf === which), title: which === 'track' ? 'The selected track’s effects' : 'Effects on the whole mix, before the limiter' }, which === 'track' ? 'Track' : 'Master');
      b.addEventListener('click', () => { this.state.effectsOf = which; this.rackOpen = null; this.update(); });
      return b;
    }));
  }

  private addMenu(o: ChainHost, x: number, y: number, at?: number) {
    const chain = o.chain, full = chain.length >= maxChain;
    contextMenu(x, y, fxGroups.flatMap(([group, list]): (MenuItem | string)[] => [group, ...list.map(([id, hint]): MenuItem => {
      const type = fxType(id)!;
      return {
        label: type.name, disabled: full, title: hint, hint: chain.some(i => instanceType(i) === type) ? 'another' : undefined,
        action: () => {
          const inst = newInstance(chain, id), next = [...chain];
          next.splice(at ?? next.length, 0, inst);
          const h = this.state.history;
          h.begin(`Add ${type.name}`);
          try {
            h.do({ type: 'setChain', id: o.owner, chain: next });
            h.do(o.values({ [`${inst}.on`]: 1 }));
            if (id === 'rack') h.do({ type: 'setRack', id: o.owner, effect: inst, patch: rackEffects[0].patch });
            h.commit();
            this.setFolded(inst, false);
          } catch (err) { h.cancel(); this.state.toast((err as Error).message); }
        },
      };
    })]), 'effects-menu');
  }

  private cardMenu(o: ChainHost, inst: string, x: number, y: number) {
    const chain = o.chain, i = chain.indexOf(inst);
    const move = (to: number) => { const next = chain.filter(c => c !== inst); next.splice(to, 0, inst); this.setChain(o, next, `Move ${instanceName(inst)}`); };
    contextMenu(x, y, [
      { label: 'Move earlier', disabled: i <= 0, action: () => move(i - 1) },
      { label: 'Move later', disabled: i >= chain.length - 1, action: () => move(i + 1) },
      { label: 'Add an effect before…', disabled: chain.length >= maxChain, action: () => this.addMenu(o, x, y, i) },
      { label: 'Duplicate', disabled: chain.length >= maxChain, action: () => {
        const type = instanceType(inst)!, copy = newInstance(chain, type.id), next = [...chain];
        next.splice(i + 1, 0, copy);
        const values: Record<string, number> = {};
        for (const p of type.params) values[copy + p.key.slice(type.id.length)] = o.value(inst + p.key.slice(type.id.length));
        const h = this.state.history, rack = o.rack(inst);
        h.begin(`Duplicate ${instanceName(inst)}`);
        try {
          h.do({ type: 'setChain', id: o.owner, chain: next });
          h.do(o.values(values));
          if (rack) h.do({ type: 'setRack', id: o.owner, effect: copy, patch: rack });
          h.commit();
        } catch (err) { h.cancel(); this.state.toast((err as Error).message); }
      } },
      null,
      { label: 'Remove', danger: true, action: () => this.setChain(o, chain.filter(c => c !== inst), `Remove ${instanceName(inst)}`) },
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

  private effectCard(o: ChainHost, inst: string, keep: (c: Control) => HTMLElement): HTMLElement | null {
    const s = this.state, type = instanceType(inst);
    if (!type) return null;
    const name = instanceName(inst);
    const power = powerButton(name, () => o.value(`${inst}.on`) > 0.5, on => s.do(o.values({ [`${inst}.on`]: on ? 1 : 0 }), `${name} ${on ? 'on' : 'off'}`));
    this.controls.push(power);
    const fold = h('button.fx-fold', { 'aria-label': `Fold ${name}` }) as HTMLButtonElement;
    const title = h('strong.fx-title', { title: 'Click to fold or unfold; drag to move it in the chain' }, name);
    const more = h('button.fx-more', { 'aria-label': `${name} menu`, title: 'Move, duplicate or remove' }, '⋯');
    const head = h('div.fx-card-head', { draggable: 'true' }, h('span.fx-grip', { 'aria-hidden': 'true' }, '⠿'), power.element, title, more, fold);
    const key = (k: string) => o.key(inst + k.slice(type.id.length));
    const knob = (k: string, label?: string) => settingControl(s, o.owner, k, { label });
    const body: HTMLElement[] = [];
    if (type.graph) {
      const graph = new EqGraph(s, o.owner, o.key(inst));
      this.graphs.push(graph);
      const bandKnobs = h('div.fx-knobs.eq-band');
      const showBand = (b: number) => {
        this.eqBand.set(inst, b);
        const labels: [string, string][] = [['On', `Band ${b + 1}`], ['Type', 'Shape'], ['Freq', 'Freq'], ['Gain', 'Gain'], ['Q', 'Width']];
        const made = labels.map(([k, label]) => knob(o.key(`${inst}.b${b + 1}${k}`), label));
        this.controls.push(...made);
        bandKnobs.replaceChildren(...made.map(c => c.element));
      };
      graph.onSelect = showBand;
      graph.selected = this.eqBand.get(inst) ?? 2;
      showBand(graph.selected);
      body.push(graph.element, bandKnobs);
    } else {
      if (type.id === 'rack') body.push(this.rackRow(o, inst));
      body.push(h('div.fx-knobs', {}, ...type.knobs.map(k => keep(knob(key(k))))));
    }
    const row: HTMLElement[] = [];
    // A setting that names another track: whose sound drives this effect.
    const side = type.params.find(p => p.track);
    if (side) {
      const says = type.id === 'gate' ? 'Opens with' : 'Ducks under', scKey = inst + side.key.slice(type.id.length);
      const pick = h('select.small', { 'aria-label': 'Sidechain', title: 'The sound that drives it: its own, or another track’s (after its effects, before its fader)' },
        h('option', { value: '0' }, 'Listens to itself'),
        ...s.song.tracks.filter(x => x.id !== o.owner).map(x => h('option', { value: String(x.id) }, `${says} ${x.name}`))) as HTMLSelectElement;
      pick.addEventListener('change', () => s.do(o.values({ [scKey]: Number(pick.value) }), Number(pick.value) ? 'Sidechain' : 'No sidechain'));
      this.controls.push({ element: pick, update: () => { const v = String(o.value(scKey) || 0); if (pick.value !== v) pick.value = v; } });
      row.push(pick);
    }
    if (type.reduces) {
      const bar = h('div.gr-fill');
      this.reductionBars.push(bar);
      row.push(h('div.gr', { title: 'How much the effects here are turning it down, all together' }, h('span.caption', {}, 'Reduction'), h('div.gr-bar', {}, bar)));
    }
    if (row.length) body.push(h('div.row.comp-row', {}, ...row));
    if (type.id === 'space') body.push(this.recordingRow(o, inst));
    const card = h('div.fx-card', { 'data-inst': inst }, head, ...body);
    if (type.graph) card.classList.add('wide');
    else if (type.knobs.length > 8) card.classList.add('roomy');
    const toggle = () => this.setFolded(inst, !this.folded.has(inst));
    fold.addEventListener('click', toggle);
    title.addEventListener('click', toggle);
    more.addEventListener('click', () => { const r = more.getBoundingClientRect(); this.cardMenu(o, inst, r.left, r.bottom + 2); });
    head.addEventListener('contextmenu', e => { e.preventDefault(); this.cardMenu(o, inst, e.clientX, e.clientY); });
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
      const chain = o.chain.filter(c => c !== moving);
      chain.splice(chain.indexOf(inst) + (after ? 1 : 0), 0, moving);
      this.setChain(o, chain, `Move ${instanceName(moving)}`);
    });
    this.cards.set(inst, card);
    return card;
  }

  // Which rack a rack effect is, and the way into its modules.
  private rackRow(o: ChainHost, inst: string): HTMLElement {
    const s = this.state;
    const pick = h('select.small', { 'aria-label': 'Which rack' },
      ...rackEffects.map(r => h('option', { value: r.id }, r.name)), h('option', { value: '', hidden: true }, 'Your own')) as HTMLSelectElement;
    const says = h('p.rack-says');
    const update = () => {
      const now = o.rack(inst) ?? newPatch('effect'), known = rackEffects.find(r => sameRack(r.patch, now));
      if (pick.value !== (known?.id ?? '')) pick.value = known?.id ?? '';
      const text = known?.about ?? 'A rack of your own. A Knobs module gives you these four knobs to plug in.';
      if (says.textContent !== text) says.textContent = text;
    };
    pick.addEventListener('change', () => { const r = rackEffects.find(x => x.id === pick.value); if (r) s.do({ type: 'setRack', id: o.owner, effect: inst, patch: r.patch }, `Rack: ${r.name}`); });
    const open = h('button.small', { title: 'Shows its modules and cables, to change them' }, 'Open the rack');
    open.addEventListener('click', () => { this.rackOpen = inst; this.update(); });
    this.controls.push({ element: pick, update });
    update();
    return h('div.rack-row', {}, h('div.row', {}, pick, open), says);
  }

  // Which recording a Space takes its echo from, shown while it is set to one.
  private recordingRow(o: ChainHost, inst: string): HTMLElement {
    const s = this.state, key = `${inst}.sample`;
    const pick = h('select.small', { 'aria-label': 'Recorded space' }) as HTMLSelectElement;
    const row = h('div.row.comp-row.recording-row', { title: 'A recording of a short bang in a room (an impulse response), or any sound at all' }, pick);
    let filled = '';
    const update = () => {
      row.classList.toggle('unused', o.value(`${inst}.space`) < 5.5);
      const list = s.song.samples.filter(x => !isBuiltIn(x)), now = JSON.stringify(list.map(x => [x.id, x.name]));
      if (now !== filled) {
        filled = now;
        pick.replaceChildren(h('option', { value: '0' }, 'Choose a recording…'), ...list.map(x => h('option', { value: String(x.id) }, x.name)), h('option', { value: 'open' }, 'Open a file…'));
      }
      const v = String(o.value(key) || 0);
      if (pick.value !== v && document.activeElement !== pick) pick.value = v;
    };
    pick.addEventListener('change', async () => {
      if (pick.value !== 'open') { s.do(o.values({ [key]: Number(pick.value) }), 'Recorded space'); return; }
      pick.value = String(o.value(key) || 0);
      pick.blur();
      const [f] = await s.sampling.pick(false);
      if (!f) return;
      try {
        const audio = await s.sampling.decode((await s.sampling.readFile(f)).bytes);
        const add = await s.sampling.store(audio, f.name.replace(/\.[a-z0-9]+$/i, ''), f.name);
        s.history.begin('Recorded space');
        const id = s.history.do(add)!;
        s.history.do(o.values({ [key]: id, [`${inst}.space`]: 6 }));
        s.history.commit();
      } catch (err) { s.history.cancel(); s.toast(`Could not load ${f.name}: ${(err as Error).message}`); }
    });
    this.controls.push({ element: pick, update });
    update();
    return row;
  }

  private build(o: ChainHost) {
    const s = this.state, t = o.track;
    const keep = (c: Control) => { this.controls.push(c); return c.element; };
    const presets = h('select', { 'aria-label': 'Effect presets' },
      h('option', { value: '' }, 'Presets…'),
      ...(t ? effectPresets : masterPresets).map((p, i) => h('option', { value: String(i) }, p.name))) as HTMLSelectElement;
    presets.addEventListener('change', () => {
      const n = Number(presets.value), chosen = presets.value !== '';
      presets.value = '';
      if (!chosen) return;
      const h2 = s.history, now = o.track;
      const p = now ? effectPresets[n] : masterPresets[n];
      h2.begin(`Preset: ${p.name}`);
      try {
        if (now) {
          // A preset sets the classic chain.
          if (now.chain) h2.do({ type: 'setChain', id: now.id, chain: classicChain });
          h2.do({ type: 'setTrackParams', id: now.id, values: { ...p.values, ...keepRouting(now) }, reset: true });
        } else {
          h2.do({ type: 'setChain', id: null, chain: [] });       // clears the settings of what was there
          h2.do({ type: 'setChain', id: null, chain: masterPresets[n].chain });
          h2.do(o.values(p.values));
        }
        h2.commit();
      } catch (err) { h2.cancel(); s.toast((err as Error).message); }
    });
    const add = h('button.small', { title: 'Add an effect to the end of the chain' }, '+ Effect');
    add.addEventListener('click', () => { const r = add.getBoundingClientRect(); this.addMenu(o, r.left, r.bottom + 2); });
    const chain = h('div.fx-chain', {}, t ? this.mixCard(t, keep) : null);
    for (const inst of o.chain) { const card = this.effectCard(o, inst, keep); if (card) chain.append(card); }
    const tail = h('button.fx-add-card', { title: 'Add an effect to the end of the chain' }, '+');
    tail.addEventListener('click', () => { const r = tail.getBoundingClientRect(); this.addMenu(o, r.left, r.bottom + 2); });
    chain.append(tail);
    this.element.replaceChildren(
      h('div.fx-head', {},
        h('div.row', {}, this.whose(), h('div', {}, h('div.kicker', {}, 'Effects, in signal order'), h('h1', {}, t ? t.name : 'The whole mix'))),
        h('div.row', {}, add, presets,
          h('button.quiet', { title: 'Fold the effects that are off and open the ones that are on', onclick: () => this.foldOff() }, 'Fold the off ones'),
          t ? h('button.quiet', { onclick: () => { const now = o.track; if (now) s.do({ type: 'setTrackParams', id: now.id, values: keepRouting(now), reset: true }, 'Effects off'); } }, 'All off')
            : h('button.quiet', { onclick: () => { if (o.chain.length) this.setChain(o, [], 'Remove the master effects'); } }, 'Remove all'))),
      chain,
      h('p.hint', {}, t ? 'Drag an effect’s title to move it. Right-click a knob to automate it. Double-click a knob to reset it.'
        : 'The mix goes through these, then the master fader and the limiter. A little goes a long way: if one track is the problem, fix it on that track.'));
  }

  private update() {
    // Picking another track shows that track's effects.
    const picked = this.state.selectedTrack?.id;
    if (picked !== this.lastTrack) { if (this.lastTrack !== undefined) this.state.effectsOf = 'track'; this.lastTrack = picked; }
    const s = this.state.song, owner = this.owner;
    const o = owner === undefined ? null : new ChainHost(this.state, owner), t = o?.track ?? null;
    if (this.rackOpen && !o?.chain.includes(this.rackOpen)) this.rackOpen = null;
    const key = o ? [owner, t?.name, this.rackOpen, o.chain.join(), t?.output, JSON.stringify(t?.sends ?? []), s.tracks.map(x => `${x.id}:${x.name}:${x.kind}`).join()].join('|') : '';
    if (key !== this.shownFor) {
      this.shownFor = key;
      this.wasOn.clear();
      this.controls = [];
      this.cards.clear();
      this.graphs = [];
      this.reductionBars = [];
      this.element.classList.toggle('racked', !!this.rackOpen);
      if (!o) this.element.replaceChildren(h('div.fx-head', {}, this.whose()), h('p.muted-text', {}, 'Add a track to give it effects.'));
      else if (this.rackOpen) {
        const back = h('button', {}, '← Effects');
        back.addEventListener('click', () => { this.rackOpen = null; this.update(); });
        this.element.replaceChildren(h('div.fx-head', {}, h('div.row', {}, back, h('div', {}, h('div.kicker', {}, t ? `Track “${t.name}”` : 'The whole mix'), h('h1', {}, instanceName(this.rackOpen))))), this.rack.element);
      } else this.build(o);
    }
    if (o && this.rackOpen) this.rack.show({ owner: o.owner, effect: this.rackOpen });
    else this.rack.leave();
    this.listen();
    if (!o) return;
    for (const c of this.controls) c.update();
    for (const g of this.graphs) g.draw();
    for (const [id, card] of this.cards) {
      const on = o.value(`${id}.on`) > 0.5;
      // Switching an effect on opens it, to get at its knobs.
      if (on && this.wasOn.get(id) === false && this.folded.has(id)) this.setFolded(id, false);
      this.wasOn.set(id, on);
      card.classList.toggle('off', !on);
      this.showFold(id);
    }
  }
  shownNow() { this.update(); }

  // The analyser runs while an open EQ graph is on screen.
  private listen() {
    const owner = this.owner;
    const want = owner !== undefined && this.graphs.length && this.element.isConnected ? owner : 'none';
    if (want === this.scoped) return;
    this.scoped = want;
    this.state.engine?.scope?.(want === 'none' ? null : want ?? 'master');
    if (want === 'none') for (const g of this.graphs) g.clearScope();
  }

  meter(m: Meter) {
    if (!this.element.isConnected) { this.listen(); this.rack.leave(); return; }
    if (this.rackOpen) { this.rack.meter(m); return; }
    const owner = this.owner;
    if (m.scope && this.scoped !== 'none' && owner === this.scoped) for (const g of this.graphs) g.scope(m.scope);
    const red = owner === null ? m.masterReduction : owner === undefined ? 0 : m.reductions.get(owner) ?? 0;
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
    const owner = this.owner;
    if (owner === undefined) return;
    const o = new ChainHost(this.state, owner);
    for (const id of this.cards.keys()) this.setFolded(id, o.value(`${id}.on`) < 0.5);
  }

  // Automated knobs move while playing.
  tick() {
    if (this.element.isConnected) { if (this.rackOpen) this.rack.tick(); for (const c of this.controls) c.update(); }
    this.listen();
  }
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
      h('span.bus-swatch', { style: { background: trackColor(t) } }),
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
        h('div.row', {}, out, h('button.small', { onclick: () => { s.effectsOf = 'track'; s.history.setView({ panel: 'effects' }); } }, 'Effects'))),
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
    this.chips.addEventListener('click', () => { state.effectsOf = 'track'; state.history.setView({ selectedTrack: id, panel: 'effects' }); });
    this.controls = [trackControl(state, id, 'pan', 'Pan', 32), trackControl(state, id, 'reverb', 'Reverb', 32)];
    this.route = h('button.strip-route', { title: 'Where this track plays: the master, or a bus' }) as HTMLButtonElement;
    this.route.addEventListener('click', () => { const t = track(); if (t) { const r = this.route.getBoundingClientRect(); outputMenu(state, t, r.left, r.bottom + 2); } });
    this.grFill = h('div.strip-gr-fill');
    this.fader = h('input.fader', { type: 'range', min: '-60', max: '6', step: '0.1', 'aria-label': 'Volume' }) as HTMLInputElement;
    let gesture = 0;
    this.fader.addEventListener('pointerdown', () => { gesture = Math.random(); });
    this.fader.addEventListener('input', () => moveSetting(state, id, 'volume', Number(this.fader.value), gesture));
    this.fader.addEventListener('dblclick', () => moveSetting(state, id, 'volume', 0, Math.random()));
    this.fader.addEventListener('contextmenu', e => { e.preventDefault(); contextMenu(e.clientX, e.clientY, settingMenu(state, id, 'volume')); });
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
    this.colorBar.style.background = trackColor(t);
    this.name.textContent = t.name;
    this.element.classList.toggle('bus', isBus(t));
    const out = t.output !== undefined ? findTrack(this.state.song, t.output)?.name ?? '?' : 'Master';
    this.route.textContent = `→ ${out}`;
    this.route.classList.toggle('to-bus', t.output !== undefined);
    const on = chainOf(t).filter(inst => trackValue(t, `${inst}.on`) > 0.5).map(instanceName);
    this.chips.textContent = on.length ? on.join(' · ') : 'No effects';
    this.chips.classList.toggle('none', !on.length);
    const v = liveSetting(this.state, t.id, 'volume');
    this.fader.value = String(v);
    this.fader.classList.toggle('automated', isMoving(this.state.song, t.id, 'volume'));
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
  private phase: HTMLElement;
  private masterChips: HTMLButtonElement;
  readonly reference: Reference;
  private preFader = localStorage.getItem('mixer.pre') === '1';

  constructor(state: AppState) {
    this.state = state;
    this.reference = new Reference(state);
    this.stripBox = h('div.strips');
    const reverb = ['reverb.decay', 'reverb.size', 'reverb.predelay', 'reverb.damping', 'reverb.lowcut', 'reverb.level'].map(k => settingControl(state, null, k));
    this.limiter = powerButton('Limiter', () => masterValue(state.song, 'limiter.on') > 0.5,
      on => state.do({ type: 'setMaster', values: { 'limiter.on': on ? 1 : 0 } }, on ? 'Limiter on' : 'Limiter off'));
    const limit = ['limiter.drive', 'limiter.ceiling', 'limiter.release'].map(k => settingControl(state, null, k));
    this.masterControls = [...reverb, ...limit, this.limiter];
    this.masterFader = h('input.fader', { type: 'range', min: '-24', max: '12', step: '0.1', 'aria-label': 'Master gain' }) as HTMLInputElement;
    let gesture = 0;
    this.masterFader.addEventListener('pointerdown', () => { gesture = Math.random(); });
    this.masterFader.addEventListener('input', () => moveSetting(state, null, 'master.gain', Number(this.masterFader.value), gesture));
    this.masterFader.addEventListener('dblclick', () => moveSetting(state, null, 'master.gain', 0, Math.random()));
    this.masterFader.addEventListener('contextmenu', e => { e.preventDefault(); contextMenu(e.clientX, e.clientY, settingMenu(state, null, 'master.gain')); });
    this.peakL = h('div.strip-meter-fill');
    this.peakR = h('div.strip-meter-fill');
    this.reduction = h('div.gr-fill');
    this.phase = h('div.phase-dot');
    this.masterChips = h('button.strip-fx', { title: 'Effects on the whole mix, before the limiter' }) as HTMLButtonElement;
    this.masterChips.addEventListener('click', () => { state.effectsOf = 'song'; state.history.setView({ panel: 'effects' }); });
    const compare = h('button.small.toggle.compare', { title: 'Hold your mix up against a finished track, at the same loudness' }, 'Reference…') as HTMLButtonElement;
    const showReference = (on: boolean) => {
      if (!on) this.reference.set(false);
      this.reference.element.classList.toggle('hidden', !on);
      compare.setAttribute('aria-pressed', String(on));
    };
    showReference(false);
    compare.addEventListener('click', () => showReference(this.reference.element.classList.contains('hidden')));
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
        readout('dropouts', 'Dropouts', 'Times the sound card ran dry since the app started, as Chromium counts them'),
        h('div.phase', { title: 'How the left and right sides fit together. Right: they agree, and nothing is lost on a phone or in mono. Middle: very wide. Left: they cancel, and parts vanish in mono.' },
          h('span.caption', {}, 'Stereo'), h('div.phase-bar', {}, this.phase), h('div.phase-ends', {}, h('span', {}, 'cancels'), h('span', {}, 'wide'), h('span', {}, 'mono'))),
        compare),
      this.reference.element,
      h('div.strip.master-strip', {},
        h('div.strip-color', { style: { background: 'var(--text)' } }),
        h('div.strip-name', {}, 'Master'),
        this.masterChips,
        h('div.strip-fader', {}, this.masterFader, h('div.strip-meter.stereo', { 'aria-hidden': 'true' }, this.peakL, this.peakR)),
        (this.meters.gain = h('span.strip-db'))));
    // Space: narrow strips, and the master sections folded down to the master fader.
    const compact = h('button.mixer-tool', { 'aria-pressed': 'false' }, '⇔') as HTMLButtonElement;
    const fold = h('button.mixer-tool', { 'aria-pressed': 'false' }) as HTMLButtonElement;
    const pre = h('button.mixer-tool.pre', { 'aria-pressed': 'false' }, 'Pre') as HTMLButtonElement;
    const tools = h('div.mixer-tools', {}, compact, fold, pre);
    this.element = h('div.mixer', {}, this.stripBox, h('div.mixer-side', {}, tools, master));
    const apply = () => {
      const c = localStorage.getItem('mixer.compact') === '1', f = localStorage.getItem('mixer.masterFolded') === '1';
      this.element.classList.toggle('compact', c);
      this.element.classList.toggle('master-folded', f);
      compact.setAttribute('aria-pressed', String(c));
      compact.title = c ? 'Wide channel strips' : 'Narrow channel strips: more tracks fit';
      pre.setAttribute('aria-pressed', String(this.preFader));
      pre.title = this.preFader ? 'The meters show each track before its fader. Click for after it' : 'The meters show each track after its fader. Click for before it: what the effects put out';
      fold.setAttribute('aria-pressed', String(f));
      fold.textContent = f ? '◂' : '▸';
      fold.title = f ? 'Show the reverb, limiter and loudness' : 'Fold the reverb, limiter and loudness away';
    };
    compact.addEventListener('click', () => { localStorage.setItem('mixer.compact', localStorage.getItem('mixer.compact') === '1' ? '0' : '1'); apply(); });
    pre.addEventListener('click', () => { this.preFader = !this.preFader; localStorage.setItem('mixer.pre', this.preFader ? '1' : '0'); apply(); });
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
    this.updateMaster();
  }
  private updateMaster() {
    for (const c of this.masterControls) c.update();
    const gain = liveSetting(this.state, null, 'master.gain');
    this.masterFader.value = String(gain);
    this.masterFader.classList.toggle('automated', isMoving(this.state.song, null, 'master.gain'));
    this.meters.gain.textContent = formatParam(masterSpec('master.gain'), gain);
    const song = this.state.song, on = masterChainOf(song).filter(inst => masterValue(song, `fx.${inst}.on`) > 0.5).map(instanceName), chips = on.join(' · ') || 'No effects';
    if (this.masterChips.textContent !== chips) this.masterChips.textContent = chips;
    this.masterChips.classList.toggle('none', !on.length);
  }

  tick() {
    if (!this.element.isConnected) return;
    for (const [id, strip] of this.strips) { const t = findTrack(this.state.song, id); if (t) strip.update(t, this.state.song.tracks.indexOf(t), t.id === this.state.selectedTrack?.id); }
    this.updateMaster();
  }

  meter(all: Meter, dropouts: number | null) {
    const m = all.master, levels = this.preFader ? all.raws : all.tracks;
    this.reference.measured(m.integrated, m.shortTerm);
    if (!this.element.isConnected) return;
    for (const [id, strip] of this.strips) strip.meter(levels.get(id) ?? 0, all.reductions.get(id) ?? 0);
    const sounding = Math.max(m.peakL, m.peakR) > 1e-3;
    this.phase.style.left = `${(sounding ? Math.max(-1, Math.min(1, m.correlation)) + 1 : 2) * 50}%`;
    this.phase.classList.toggle('silent', !sounding);
    this.phase.classList.toggle('bad', sounding && m.correlation < -0.05);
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
