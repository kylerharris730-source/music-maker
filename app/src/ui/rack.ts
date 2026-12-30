// The rack editor: modules as cards you drag about, cables between their
// ports, knobs that automate like any other, and a scope on whichever module
// you pick. It edits a track's own rack, or a rack effect in a chain.
import { h, s as svg } from '../dom';
import { control, type Control } from './knob';
import { contextMenu, context2d, css, fitCanvas, type MenuItem } from './inline';
import { settingControl, type Owner } from './moving';
import {
  cableEnds, cableText, headHeight, moduleColumns, moduleSize, moduleValue, newModuleId, newPatch, portHeight, rackLimits, rackTypes, square, tidyPatch, typeOf,
  type CableEnds, type RackEdit, type RackModule, type RackPatch, type RackType,
} from '../audio/rack.ts';
import { chainOf, masterChainOf } from '../audio/params.ts';
import { findTrack } from '../song/model.ts';
import type { Meter } from '../engine';
import type { AppState } from './state';

export interface RackPlace { owner: Owner; effect?: string }   // effect: which rack effect in its chain; none: the track's sound
export function rackOf(state: AppState, at: RackPlace): RackPatch | null {
  const song = state.song, t = at.owner === null ? null : findTrack(song, at.owner);
  if (at.owner !== null && !t) return null;
  if (at.effect === undefined) return t?.sound.rack ?? null;
  if (!(t ? chainOf(t) : masterChainOf(song)).includes(at.effect)) return null;
  return (t ? t.racks : song.masterRacks)?.[at.effect] ?? newPatch('effect');
}

const groupColor: Record<RackType['group'], string> = { Play: '#e7b84a', Sound: '#6fc3b2', Shape: '#6c9bd2', Move: '#a387d6', Combine: '#d2799a' };
const groupSays: Record<RackType['group'], string> = { Play: 'in and out', Sound: 'things that sound', Shape: 'things that change a sound', Move: 'things that move other things', Combine: 'things that mix' };
let gestures = 5e8;

type Port = { module: string; port: string; side: 'in' | 'out' };

export class RackEditor {
  readonly element: HTMLElement;
  private space: HTMLElement;
  private field: HTMLElement;
  private wires: SVGElement;                    // what you see, over the cards
  private hits: SVGElement;                     // what you click, under them
  private scope: HTMLCanvasElement;
  private scopeName: HTMLElement;
  private room: HTMLElement;
  private cards = new Map<string, HTMLElement>();
  private controls: Control[] = [];
  private built = '';
  private picked: string | null = null;         // the module the scope shows
  private listening = '';
  private wave: Float32Array | null = null;
  private pulling: { from: Port; lifted: string | null; x: number; y: number; moved: boolean } | null = null;
  private place: RackPlace = { owner: null };

  constructor(private state: AppState, private extra: () => HTMLElement[] = () => []) {
    this.wires = svg('svg', { class: 'rack-wires', 'aria-hidden': 'true' }) as SVGElement;
    this.hits = svg('svg', { class: 'rack-hits' }) as SVGElement;
    this.field = h('div.rack-field', {}, this.hits, this.wires);
    this.space = h('div.rack-space', { tabindex: '-1' }, this.field);
    this.scope = h('canvas.rack-scope', { 'aria-hidden': 'true' });
    this.scopeName = h('span.rack-scope-name');
    this.room = h('span.muted-text.rack-room');
    this.element = h('div.rack-editor');
    fitCanvas(this.scope, () => this.drawScope());
    this.space.addEventListener('contextmenu', e => {
      if (e.target !== this.space && e.target !== this.field && e.target !== this.hits) return;
      e.preventDefault();
      const [x, y] = this.at(e);
      this.addMenu(e.clientX, e.clientY, Math.round(x / square), Math.round(y / square));
    });
    this.field.addEventListener('pointerdown', e => this.press(e));
    window.addEventListener('pointermove', e => this.pull(e));
    window.addEventListener('pointerup', e => this.drop(e));
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && this.pulling) { this.pulling = null; this.drawWires(); e.stopPropagation(); e.preventDefault(); } }, true);
    const add = h('button.small', { title: 'Add a module. Or right-click an empty spot to put it there.' }, '+ Module');
    add.addEventListener('click', () => { const r = add.getBoundingClientRect(); this.addMenu(r.left, r.bottom + 2); });
    const tidy = h('button.small', { title: 'Lay the modules out from left to right, as the sound flows' }, 'Tidy up');
    tidy.addEventListener('click', () => {
      const p = this.patch;
      if (p) this.edit({ move: Object.fromEntries(tidyPatch(p).modules.map(m => [m.id, [m.x, m.y] as [number, number]])) }, 'Tidy the rack');
    });
    this.element.append(
      h('div.rack-bar', {}, h('div.row', {}, add, tidy, ...this.extra()), this.room,
        h('div.rack-look', { title: 'What comes out of the module you clicked' }, this.scopeName, this.scope)),
      this.space,
      h('p.hint', {}, 'Drag from an output (right side of a module) to an input to connect them; one output can feed many inputs. Pull a cable off an input to move or remove it. Click a module to see its wave.'));
  }

  private get patch() { return rackOf(this.state, this.place); }
  private get as(): 'instrument' | 'effect' { return this.place.effect === undefined ? 'instrument' : 'effect'; }

  // Which rack to show. Call when it may have changed.
  show(place: RackPlace) {
    if (place.owner !== this.place.owner || place.effect !== this.place.effect) { this.picked = null; this.pulling = null; }
    this.place = place;
    this.update();
  }

  update() {
    const p = this.patch;
    if (!p) { this.listen(); return; }
    const key = JSON.stringify([this.place, p.modules.map(m => [m.id, m.x, m.y]), p.cables]);
    if (key !== this.built) { this.built = key; this.build(p); }
    else for (const c of this.controls) c.update();
    this.listen();
  }
  tick() { if (this.element.isConnected) for (const c of this.controls) c.update(); }

  private edit(e: RackEdit, label: string, merge?: string) {
    this.state.do({ type: 'setRack', id: this.place.owner, ...(this.place.effect === undefined ? {} : { effect: this.place.effect }), edit: e }, label, merge);
  }

  // ---- the cards ------------------------------------------------------------------
  private build(p: RackPatch) {
    this.cards.clear();
    this.controls = [];
    if (this.picked && !p.modules.some(m => m.id === this.picked)) this.picked = null;
    this.picked ??= p.modules.find(m => typeOf(m.id)!.id === 'out')?.id ?? null;
    let w = 0, bottom = 0;
    for (const m of p.modules) {
      const size = moduleSize(typeOf(m.id)!);
      w = Math.max(w, m.x * square + size.w); bottom = Math.max(bottom, m.y * square + size.h);
    }
    Object.assign(this.field.style, { width: `${w + 160}px`, height: `${bottom + 80}px` });
    this.field.replaceChildren(this.hits, ...p.modules.map(m => this.card(m)), this.wires);
    this.room.textContent = `${p.modules.length} of ${rackLimits.modules} modules`;
    this.drawWires();
  }

  private card(m: RackModule): HTMLElement {
    const type = typeOf(m.id)!, size = moduleSize(type), name = this.nameOf(m.id);
    const remove = h('button.rack-remove', { 'aria-label': `Remove ${name}`, title: 'Remove this module and its cables' }, '×');
    remove.addEventListener('click', () => this.edit({ remove: [m.id] }, `Remove ${name}`));
    const head = h('div.rack-head', { title: type.hint }, h('span', {}, name), remove);
    const port = (side: 'in' | 'out') => ([key, label]: [string, string]) => h(`button.rack-port.${side}`, {
      dataset: { module: m.id, port: key, side }, 'aria-label': `${name}, ${side === 'in' ? 'input' : 'output'} ${label}`, title: side === 'in' ? key === 'pitch' || key === 'gate' ? `${label}: follows the notes you play while nothing is plugged in` : `${label}: plug something in here` : `${label}: drag to an input`,
    }, h('i'), h('span', {}, label));
    const columns = moduleColumns(type);
    const knobs = type.params.map(spec => {
      const label = spec.name;
      const c = this.place.effect === undefined && this.place.owner !== null
        ? settingControl(this.state, () => this.place.owner, `patch.${m.id}.${spec.key}`, { label, size: 30 })
        : control({ spec, label, size: 30, get: () => { const now = this.patch?.modules.find(x => x.id === m.id); return now ? moduleValue(now, spec.key) : spec.def; },
          set: (v, gesture) => this.edit({ set: { [m.id]: { [spec.key]: v } } }, `${name} ${spec.name.toLowerCase()}`, `rack:${m.id}:${spec.key}:${gesture}`) });
      this.controls.push(c);
      return c.element;
    });
    const card = h('div.rack-module', { dataset: { id: m.id }, style: { left: `${m.x * square}px`, top: `${m.y * square}px`, width: `${size.w}px`, height: `${size.h}px` } },
      head,
      h('div.rack-body', {},
        h('div.rack-ports', {}, ...type.ins.map(port('in'))),
        columns ? h('div.rack-knobs', { style: { gridTemplateColumns: `repeat(${columns}, 58px)` } }, ...knobs) : null,
        h('div.rack-ports.outs', {}, ...type.outs.map(port('out')))));
    card.style.setProperty('--group', groupColor[type.group]);
    card.classList.toggle('picked', m.id === this.picked);
    card.addEventListener('pointerdown', () => this.pick(m.id));
    head.addEventListener('pointerdown', e => { if (e.button === 0 && e.target !== remove) this.dragCard(e, m, card); });
    head.addEventListener('contextmenu', e => {
      e.preventDefault();
      contextMenu(e.clientX, e.clientY, [
        { label: 'Duplicate', disabled: (this.patch?.modules.length ?? 0) >= rackLimits.modules, action: () => this.duplicate(m.id) },
        { label: 'Reset its knobs', action: () => this.edit({ set: { [m.id]: Object.fromEntries(type.params.map(x => [x.key, null])) } }, `Reset ${name}`) },
        { label: 'Unplug everything', action: () => this.edit({ disconnect: this.patch!.cables.filter(c => { const x = cableEnds(c)!; return x.from === m.id || x.to === m.id; }) }, `Unplug ${name}`) },
        null,
        { label: 'Remove', danger: true, action: () => this.edit({ remove: [m.id] }, `Remove ${name}`) },
      ]);
    });
    this.cards.set(m.id, card);
    return card;
  }

  private nameOf(id: string) {
    const type = typeOf(id)!, others = this.patch?.modules.filter(m => typeOf(m.id) === type).length ?? 1;
    return others > 1 || !id.endsWith(`${type.id}1`) ? `${type.name} ${id.slice(type.id.length)}` : type.name;
  }

  private duplicate(id: string) {
    const p = this.patch!, m = p.modules.find(x => x.id === id)!, copy = newModuleId(p, typeOf(id)!.id);
    this.edit({ add: [{ ...m, id: copy, x: m.x + 3, y: m.y + 3 }] }, `Duplicate ${this.nameOf(id)}`);
    this.pick(copy);
  }

  private dragCard(e: PointerEvent, m: RackModule, card: HTMLElement) {
    const x0 = e.clientX, y0 = e.clientY;
    let x = m.x, y = m.y;
    const move = (v: PointerEvent) => {
      x = Math.max(0, m.x + Math.round((v.clientX - x0) / square)); y = Math.max(0, m.y + Math.round((v.clientY - y0) / square));
      card.style.left = `${x * square}px`; card.style.top = `${y * square}px`;
      this.drawWires({ id: m.id, x, y });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (x !== m.x || y !== m.y) this.edit({ move: { [m.id]: [x, y] } }, `Move ${this.nameOf(m.id)}`);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    card.parentElement!.insertBefore(card, this.wires);    // on top of the others
  }

  private addMenu(x: number, y: number, col?: number, row?: number) {
    const p = this.patch;
    if (!p) return;
    const items: (MenuItem | null)[] = [], full = p.modules.length >= rackLimits.modules;
    const seen = new Set<string>();
    for (const t of rackTypes) {
      if (t.only && t.only !== this.as) continue;
      if (items.length && !seen.has(t.group)) items.push(null);
      items.push({ label: t.name, hint: seen.has(t.group) ? undefined : groupSays[t.group], disabled: full, action: () => {
        const id = newModuleId(p, t.id);
        // Without a spot to put it on: below everything, at the left of what shows.
        const at = col !== undefined && row !== undefined ? [col, row]
          : [Math.round(this.space.scrollLeft / square) + 1, Math.max(0, ...p.modules.map(m => m.y + moduleSize(typeOf(m.id)!).h / square)) + 2];
        this.edit({ add: [{ id, x: Math.max(0, at[0]), y: Math.max(0, at[1]) }] }, `Add ${t.name}`);
        this.pick(id);
        this.cards.get(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } });
      seen.add(t.group);
    }
    contextMenu(x, y, items);
  }

  // ---- cables -----------------------------------------------------------------------
  // The middle of a port's socket, in the field.
  private socket(p: RackPatch, id: string, port: string, side: 'in' | 'out', moved?: { id: string; x: number; y: number }): [number, number] | null {
    const m = p.modules.find(x => x.id === id), type = typeOf(id);
    if (!m || !type) return null;
    const at = moved?.id === id ? moved : m, k = (side === 'in' ? type.ins : type.outs).findIndex(x => x[0] === port);
    return [at.x * square + (side === 'in' ? 8 : moduleSize(type).w - 8), at.y * square + headHeight + 4 + (k + 0.5) * portHeight];
  }

  private drawWires(moved?: { id: string; x: number; y: number }) {
    const p = this.patch;
    if (!p) return;
    const wires: SVGElement[] = [], hits: SVGElement[] = [];
    const path = (a: [number, number], b: [number, number]) => {
      const reach = Math.max(30, Math.min(140, Math.abs(b[0] - a[0]) * 0.5 + (b[0] < a[0] ? 60 : 0))), sag = Math.min(40, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.12);
      return `M ${a[0]} ${a[1]} C ${a[0] + reach} ${a[1] + sag}, ${b[0] - reach} ${b[1] + sag}, ${b[0]} ${b[1]}`;
    };
    for (const text of p.cables) {
      if (this.pulling?.lifted === text) continue;
      const c = cableEnds(text)!, a = this.socket(p, c.from, c.out, 'out', moved), b = this.socket(p, c.to, c.in, 'in', moved);
      if (!a || !b) continue;
      const near = this.picked === c.from || this.picked === c.to;
      wires.push(svg('path', { d: path(a, b), stroke: groupColor[typeOf(c.from)!.group], class: near ? 'near' : '' }) as SVGElement);
      const hit = svg('path', { d: path(a, b) }) as SVGElement;
      const says = `${this.nameOf(c.from)} into ${this.nameOf(c.to)}`;
      hit.append(svg('title', {}, document.createTextNode(`${says}. Click to remove it.`)));
      hit.addEventListener('click', e => contextMenu((e as MouseEvent).clientX, (e as MouseEvent).clientY, [{ label: `Remove the cable from ${says}`, danger: true, action: () => this.edit({ disconnect: [text] }, 'Unplug') }]));
      hits.push(hit);
    }
    const pull = this.pulling;
    if (pull) {
      const from = this.socket(p, pull.from.module, pull.from.port, pull.from.side);
      const color = pull.from.side === 'out' ? groupColor[typeOf(pull.from.module)!.group] : '#ecebe7';
      if (from) wires.push(svg('path', { d: pull.from.side === 'out' ? path(from, [pull.x, pull.y]) : path([pull.x, pull.y], from), stroke: color, class: 'near pulling' }) as SVGElement);
    }
    this.wires.replaceChildren(...wires);
    this.hits.replaceChildren(...hits);
    this.field.classList.toggle('want-in', pull?.from.side === 'out');
    this.field.classList.toggle('want-out', pull?.from.side === 'in');
    // Which sockets have something in them.
    const plugged = new Set(p.cables.flatMap(t => { const c = cableEnds(t)!; return [`${c.from}.${c.out}.out`, `${c.to}.${c.in}.in`]; }));
    this.field.querySelectorAll<HTMLElement>('.rack-port').forEach(b => b.classList.toggle('plugged', plugged.has(`${b.dataset.module}.${b.dataset.port}.${b.dataset.side}`)));
  }

  private at(e: { clientX: number; clientY: number }): [number, number] { const r = this.field.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  private portUnder(e: { clientX: number; clientY: number }): Port | null {
    const b = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.rack-port');
    return b && this.field.contains(b) ? { module: b.dataset.module!, port: b.dataset.port!, side: b.dataset.side as 'in' | 'out' } : null;
  }

  // A cable is pulled from a port by dragging, or by a click on it and a click on the other end.
  private press(e: PointerEvent) {
    if (e.button !== 0) return;
    const port = this.portUnder(e);
    if (!port) { if (this.pulling) { this.pulling = null; this.drawWires(); } return; }
    e.preventDefault();
    if (this.pulling && this.pulling.from.side !== port.side) { this.finish(port); return; }
    const [x, y] = this.at(e);
    let from = port, lifted: string | null = null;
    if (port.side === 'in') {
      // The last cable into it comes off in your hand.
      const on = this.patch!.cables.filter(t => { const c = cableEnds(t)!; return c.to === port.module && c.in === port.port; }).at(-1);
      if (on) { const c = cableEnds(on)!; from = { module: c.from, port: c.out, side: 'out' }; lifted = on; }
    }
    this.pulling = { from, lifted, x, y, moved: false };
    this.start = [e.clientX, e.clientY];
    this.drawWires();
  }
  private start: [number, number] = [0, 0];
  private pull(e: PointerEvent) {
    if (!this.pulling || !this.element.isConnected) return;
    [this.pulling.x, this.pulling.y] = this.at(e);
    if (e.buttons && Math.hypot(e.clientX - this.start[0], e.clientY - this.start[1]) > 5) this.pulling.moved = true;
    this.drawWires();
  }
  private drop(e: PointerEvent) {
    const pull = this.pulling;
    if (!pull || !this.element.isConnected) return;
    // Not dragged: a click, which holds the cable's end until the next click. A cable already plugged in stays.
    if (!pull.moved) { if (pull.lifted) { this.pulling = null; this.drawWires(); } return; }
    const port = this.portUnder(e);
    if (port && port.side !== pull.from.side) this.finish(port);
    else {
      this.pulling = null;
      if (pull.lifted) this.edit({ disconnect: [pull.lifted] }, 'Unplug');
      this.drawWires();
    }
  }
  private finish(port: Port) {
    const pull = this.pulling!;
    this.pulling = null;
    const [a, b] = pull.from.side === 'out' ? [pull.from, port] : [port, pull.from];
    const text = cableText({ from: a.module, out: a.port, to: b.module, in: b.port } satisfies CableEnds);
    if (text !== pull.lifted) this.edit({ ...(pull.lifted ? { disconnect: [pull.lifted] } : {}), connect: [text] }, pull.lifted ? 'Move a cable' : 'Connect', `cable:${++gestures}`);
    this.drawWires();
  }

  // ---- the scope --------------------------------------------------------------------
  private pick(id: string) {
    if (this.picked === id) return;
    this.picked = id;
    for (const [k, card] of this.cards) card.classList.toggle('picked', k === id);
    this.wave = null;
    this.drawScope();
    this.drawWires();
    this.listen();
  }

  // The engine sends the picked module's output while the editor is on screen.
  private listen() {
    const p = this.element.isConnected ? this.patch : null;
    const module = p && this.picked ? p.modules.findIndex(m => m.id === this.picked) : -1;
    const t = this.place.owner === null ? null : findTrack(this.state.song, this.place.owner);
    const index = this.place.effect === undefined ? -1 : (t ? chainOf(t) : masterChainOf(this.state.song)).indexOf(this.place.effect);
    // "Out" has nothing coming out of it in the rack: what goes in is the same thing.
    const want = module < 0 ? '' : JSON.stringify([this.place, index, module, p!.modules.map(m => m.id)]);
    this.scopeName.textContent = this.picked && p ? this.nameOf(this.picked) : '';
    if (want === this.listening) return;
    const had = this.listening;
    this.listening = want;
    if (want) this.state.engine?.scopeRack?.(this.place.owner, index, module);
    else if (had) this.state.engine?.scope?.(null);
  }
  // Another view took the analyser, or this one left the screen.
  leave() { if (this.listening) { this.listening = ''; this.state.engine?.scope?.(null); } }

  meter(m: Meter) {
    if (!this.element.isConnected) { this.leave(); return; }
    if (this.listening && m.scope) { this.wave = m.scope; this.drawScope(); }
  }

  private drawScope() {
    if (!this.scope.isConnected) return;
    const { ctx, w, h: height } = context2d(this.scope);
    ctx.clearRect(0, 0, w, height);
    ctx.strokeStyle = css('--line');
    ctx.beginPath(); ctx.moveTo(0, height / 2); ctx.lineTo(w, height / 2); ctx.stroke();
    const x = this.wave, type = this.picked ? typeOf(this.picked) : undefined;
    if (!x || !type) return;
    // A sound: a few cycles, from where it crosses zero going up. A movement: all of it.
    const slow = type.group === 'Move' || type.id === 'math' || type.id === 'keys' || type.id === 'knobs';
    let n = slow ? x.length : 1024, from = 0, top = 0;
    if (!slow) for (let i = 1; i < x.length - n; i++) if (x[i - 1] <= 0 && x[i] > 0) { from = i; break; }
    for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i]));
    n = Math.min(n, x.length - from);
    const scale = (height / 2 - 2) / Math.max(slow ? 1 : 0.05, top);
    ctx.strokeStyle = groupColor[type.group];
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let px = 0; px <= w; px++) {
      const v = x[from + Math.min(n - 1, Math.floor(px / w * n))] * scale;
      if (px) ctx.lineTo(px, height / 2 - v); else ctx.moveTo(px, height / 2 - v);
    }
    ctx.stroke();
  }
}
