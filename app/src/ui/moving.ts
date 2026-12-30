// One setting of a track (owner: its id) or of the master (owner: null), however
// it is moved: a knob, a fader, a hardware control. A setting with automation
// writes a point; with Write on, moving one while the song plays records it.
import { control, type Control } from './knob';
import type { MenuItem } from './inline';
import type { AppState } from './state';
import { cutLane, lanePoints, laneValue, thinLane, tidyLane } from '../song/curve.ts';
import {
  automatableFor, canAutomate, clampParam, fromUnit, instanceName, instanceType, masterAutomatableFor, masterSpec, masterValue, toUnit, trackSpec, trackValue, type ParamSpec,
} from '../audio/params.ts';
import { isInstrumentKey } from '../audio/instrument.ts';
import { set as setVoiceField } from '../audio/dx7.ts';
import type { Command } from '../song/commands.ts';
import { findTrack, patchFromBase64, patchToBase64, type AutomationLane, type AutomationPoint, type MidiMapping, type Song } from '../song/model.ts';

export type Owner = number | null;

export const settingSpec = (owner: Owner, key: string): ParamSpec => owner === null ? masterSpec(key) : trackSpec(key);
export const lanesOf = (song: Song, owner: Owner): AutomationLane[] =>
  owner === null ? song.automation ?? [] : findTrack(song, owner)?.automation ?? [];
export const laneOf = (song: Song, owner: Owner, key: string) => lanesOf(song, owner).find(l => l.param === key) ?? null;
export function isMoving(song: Song, owner: Owner, key: string): boolean {
  const l = laneOf(song, owner, key);
  return !!l && l.on && l.points.length > 0;
}
export function canMove(song: Song, owner: Owner, key: string): boolean {
  if (owner === null) return masterAutomatableFor(song).some(s => s.key === key);
  const t = findTrack(song, owner), spec = settingSpec(owner, key);
  return !!t && canAutomate(t, key) && !spec.options && !spec.choices && !spec.track && !spec.sample && key !== 'trim' && key !== 'mute';
}

// The setting without its automation, and what plays at the playhead.
export function storedValue(song: Song, owner: Owner, key: string): number {
  if (owner === null) return masterValue(song, key);
  const t = findTrack(song, owner);
  return t ? trackValue(t, key) : settingSpec(owner, key)?.def ?? 0;
}
export function liveSetting(state: AppState, owner: Owner, key: string): number {
  const l = laneOf(state.song, owner, key);
  return l && l.on && l.points.length ? laneValue(lanePoints(l.points), state.playhead) : storedValue(state.song, owner, key);
}

// The command that stores a setting.
export function settingCommand(song: Song, owner: Owner, key: string, value: number): Command {
  if (owner === null) return { type: 'setMaster', values: { [key]: value } };
  const t = findTrack(song, owner)!;
  if (key === 'glide') return { type: 'updateTrack', id: owner, props: { glide: value } };
  if (key.startsWith('patch.')) { const [, module, setting] = key.split('.'); return { type: 'setRack', id: owner, edit: { set: { [module]: { [setting]: value } } } }; }
  if (key.startsWith('voice.')) return { type: 'setTrackSound', id: owner, sound: { ...t.sound, patch: patchToBase64(setVoiceField(patchFromBase64(t.sound.patch), key.slice(6), value)), edited: true } };
  if (key.startsWith('kit.')) return { type: 'setDrum', id: owner, values: { [key.slice(4)]: value } };
  if (key.startsWith('sampler.')) return { type: 'setSampler', id: owner, values: { [key.slice(8)]: trackSpec(key).unit === 'ms' ? value / 1000 : value } };
  return { type: 'setTrackParams', id: owner, values: { [key]: value } };
}

// "Reverb decay", "EQ 2 low", "Operator 1 level": a setting's name on its own.
export function settingName(owner: Owner, key: string): string {
  const spec = settingSpec(owner, key);
  if (!spec) return key;
  if (owner === null) {
    const [group, inst] = key.split('.');
    if (group === 'fx') return `Master ${instanceName(inst)} ${spec.name.toLowerCase()}`;
    return group === 'master' ? 'Master gain' : `${group === 'reverb' ? 'Reverb' : 'Limiter'} ${spec.name.toLowerCase()}`;
  }
  if (isInstrumentKey(key) || !key.includes('.')) return key.startsWith('sampler.') ? `Envelope ${spec.name.toLowerCase()}` : spec.name;
  return `${instanceName(key.split('.')[0])} ${spec.name.toLowerCase()}`;
}

// Everything automation can move, in groups for a list.
export function movableGroups(song: Song, owner: Owner): { name: string; keys: string[] }[] {
  const t = owner === null ? null : findTrack(song, owner);
  const specs = owner === null ? masterAutomatableFor(song) : t ? automatableFor(t) : [];
  const groups = new Map<string, string[]>();
  for (const s of specs) {
    const first = s.key.split('.')[0];
    const name = owner === null ? (first === 'fx' ? instanceName(s.key.split('.')[1]) : first === 'reverb' ? 'Reverb' : first === 'limiter' ? 'Limiter' : 'Master')
      : isInstrumentKey(s.key) ? (t!.kind === 'drums' ? 'Kit' : t!.kind === 'sampler' ? 'Sampler' : s.key.startsWith('patch.') ? s.name.split(' ').slice(0, 2).join(' ') : 'Sound') : !s.key.includes('.') ? 'Mixer' : instanceType(first) ? instanceName(first) : first;
    groups.set(name, [...(groups.get(name) ?? []), s.key]);
  }
  return [...groups].map(([name, keys]) => ({ name, keys }));
}

// ---- moving one -----------------------------------------------------------------

export function moveSetting(state: AppState, owner: Owner, key: string, value: number, gesture: number, store?: () => void) {
  const spec = settingSpec(owner, key);
  if (!spec || (owner !== null && !findTrack(state.song, owner))) return;
  value = clampParam(spec, value);
  const name = settingName(owner, key);
  if (state.writing && state.engine.playing && canMove(state.song, owner, key)) { state.writer.touch(owner, key, value); return; }
  const l = laneOf(state.song, owner, key);
  if (l && l.on && l.points.length) {
    // Automated: it writes a point at the playhead.
    const at = Math.max(0, state.playhead);
    const near = l.points.findIndex(p => Math.abs(p.beat - at) < 1 / 64);
    const points = near >= 0 ? l.points.map((p, i) => i === near ? { ...p, value } : p) : [...l.points, { beat: at, value }];
    state.do({ type: 'setAutomation', id: owner, param: key, points }, `Automate ${name}`, `auto:${owner}:${key}:${gesture}`);
  } else if (store) store();
  else state.do(settingCommand(state.song, owner, key, value), name, `set:${owner}:${key}:${gesture}`);
}

// Opens the automation tab on a control, making its lane if there is none.
export function automate(state: AppState, owner: Owner, key: string) {
  if (!laneOf(state.song, owner, key)) state.do({ type: 'setAutomation', id: owner, param: key, points: [{ beat: 0, value: storedValue(state.song, owner, key) }] }, 'Automate ' + settingName(owner, key));
  showLane(state, owner, key);
}
export function showLane(state: AppState, owner: Owner, key: string) {
  state.automationOf = owner === null ? 'song' : 'track';
  state.history.setView({ panel: 'automation', ...(owner === null ? {} : { selectedTrack: owner }), lanes: { ...state.song.view.lanes, [owner ?? 0]: key } });
}

// Takes a lane away and leaves the setting where it is now.
export function stopAutomating(state: AppState, owner: Owner, key: string) {
  const v = liveSetting(state, owner, key);
  state.history.begin('Stop automating');
  state.do({ type: 'removeAutomation', id: owner, param: key });
  state.do(settingCommand(state.song, owner, key, v));
  state.history.commit();
}

export function settingMenu(state: AppState, owner: Owner, key: string): (MenuItem | null)[] {
  const items: (MenuItem | null)[] = [];
  if (canMove(state.song, owner, key)) {
    items.push({ label: isMoving(state.song, owner, key) ? 'Show automation' : 'Automate…', action: () => automate(state, owner, key) });
    if (laneOf(state.song, owner, key)) items.push({ label: 'Stop automating', action: () => stopAutomating(state, owner, key) });
  }
  const mapped = (state.song.view.midi ?? []).filter(m => m.track === owner && m.key === key);
  items.push({ label: mapped.length ? 'Learn another hardware knob…' : 'Learn a hardware knob…', action: () => state.learner.learn(owner, key) });
  if (mapped.length) items.push({ label: `Forget the hardware knob (CC ${mapped.map(m => m.cc).join(', ')})`, action: () => state.learner.forget(owner, key) });
  return items;
}

// Several settings of a track at once, as a curve with dots sets them: those
// with automation move on their own, the rest go through one command.
export function moveSettings(state: AppState, owner: Owner, values: Record<string, number>, gesture: number, store: (rest: Record<string, number>) => void) {
  const rest: Record<string, number> = {};
  const recording = state.writing && state.engine.playing;
  for (const [key, v] of Object.entries(values)) {
    if ((recording && canMove(state.song, owner, key)) || isMoving(state.song, owner, key)) moveSetting(state, owner, key, v, gesture);
    else rest[key] = v;
  }
  if (Object.keys(rest).length) store(rest);
}

// A knob for a setting. `of` may be a function, for a panel that follows the
// selected track (-1: none). store: how to put it by, where the plain way is not enough.
export function settingControl(state: AppState, of: Owner | (() => Owner), key: string, o: { label?: string; size?: number; spec?: ParamSpec; store?: (value: number, gesture: number) => void } = {}): Control {
  const whose = typeof of === 'function' ? of : () => of;
  const spec = o.spec ?? settingSpec(whose(), key);
  const plain = !!(spec.options || spec.choices);
  return control({
    spec, label: o.label, size: o.size,
    get: () => liveSetting(state, whose(), key),
    automated: () => isMoving(state.song, whose(), key),
    set: (value, gesture) => moveSetting(state, whose(), key, value, gesture, o.store && (() => o.store!(value, gesture))),
    menu: () => plain ? [] : settingMenu(state, whose(), key),
  });
}

// ---- recording moves while playing -------------------------------------------------

interface Pass {
  owner: Owner; key: string;
  before: AutomationPoint[];       // the lane as it was
  start: number;                   // the beat it was taken hold of
  written: AutomationPoint[];
  last: number;                    // performance.now() of the last move
}

// While a setting is held it follows the hand and holds still when the hand
// does; when let go, what the lane had before takes over again.
export class AutomationWriter {
  private state: AppState;
  private passes = new Map<string, Pass>();
  private pointerDown = false;
  private session = 0;

  constructor(state: AppState) {
    this.state = state;
    window.addEventListener('pointerdown', () => { this.pointerDown = true; }, true);
    const up = () => { this.pointerDown = false; this.finish(); };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  }

  get active() { return this.passes.size > 0; }

  private now() { return Math.max(0, this.state.engine.beatAt(performance.now()) ?? this.state.playhead); }

  touch(owner: Owner, key: string, value: number) {
    const id = `${owner}:${key}`, beat = this.now(), song = this.state.song;
    if (!this.passes.size) this.session++;
    let p = this.passes.get(id);
    if (!p) {
      const points = laneOf(song, owner, key)?.points ?? [];
      p = { owner, key, before: points.length ? points : [{ beat: 0, value: storedValue(song, owner, key) }], start: beat, written: [], last: 0 };
      this.passes.set(id, p);
    } else if (this.wrapped(p, beat)) this.comeRound(p, beat);
    p.last = performance.now();
    const prev = p.written[p.written.length - 1];
    // Several moves within a hair of each other are one.
    if (prev && beat - prev.beat < 1 / 64) p.written[p.written.length - 1] = { beat: prev.beat, value };
    else p.written.push({ beat: Math.max(beat, prev?.beat ?? 0), value });
    this.lay(p, null);
  }

  private wrapped(p: Pass, beat: number) { return beat < (p.written[p.written.length - 1]?.beat ?? p.start) - 0.05; }

  // The loop came round with the setting still held: this pass ends at the
  // loop's end and the next begins at its start.
  private comeRound(p: Pass, beat: number) {
    const loop = this.state.song.loop, value = p.written[p.written.length - 1].value;
    const from = loop.on ? Math.min(loop.start, beat) : beat;
    this.lay(p, loop.on ? Math.max(loop.end, p.written[p.written.length - 1].beat) : p.written[p.written.length - 1].beat);
    p.before = laneOf(this.state.song, p.owner, p.key)?.points ?? [];
    p.start = from;
    p.written = [{ beat: from, value }];
  }

  // Puts the pass in the lane. Until it ends the last value holds, so the old
  // line does not jump in between two moves.
  private lay(p: Pass, end: number | null) {
    const { owner, key } = p;
    const head = p.start > 1e-6 ? cutLane(p.before, 0, p.start).map(x => ({ ...x })) : [];
    if (head.length) delete head[head.length - 1].curve;
    let middle = p.written;
    if (end !== null) {
      const value = middle[middle.length - 1].value;
      const spec = settingSpec(owner, key);
      middle = [...thinLane(middle, v => toUnit(spec, v), spec.integer ? 0.5 / (spec.max - spec.min) : 0.006), { beat: end, value }, ...cutLane(p.before, end, Infinity)];
    }
    // The first value counts from where the setting was taken hold of.
    const points = tidyLane([...head, { beat: p.start, value: p.written[0].value }, ...middle]);
    this.state.do({ type: 'setAutomation', id: owner, param: key, points, on: true }, `Write ${settingName(owner, key)}`, `write:${this.session}`);
  }

  private end(id: string, p: Pass) {
    this.passes.delete(id);
    const last = p.written[p.written.length - 1].beat;
    const beat = this.state.engine.playing ? this.now() : this.state.playhead;
    this.lay(p, Math.max(last, beat < last - 0.05 ? last : beat));
  }

  // Lets go of everything (the pointer came up, the song stopped, Write went off).
  finish() { for (const [id, p] of [...this.passes]) this.end(id, p); }

  // Another song was opened: nothing of the old one goes into it.
  drop() { this.passes.clear(); }

  // Called every frame: hardware knobs and the wheel have no "let go", so a
  // setting they moved is let go when it has been still for a moment.
  tick() {
    if (!this.passes.size) return;
    if (!this.state.engine.playing || !this.state.writing) { this.finish(); return; }
    const beat = this.now(), t = performance.now();
    for (const [id, p] of [...this.passes]) {
      if (this.wrapped(p, beat)) this.comeRound(p, beat);
      if (!this.pointerDown && t - p.last > 500) this.end(id, p);
    }
  }
}

// ---- hardware knobs --------------------------------------------------------------

export class MidiLearner {
  private state: AppState;
  private waiting: { owner: Owner; key: string } | null = null;
  private gestures = new Map<string, { id: number; at: number }>();
  private next = 1e9;             // gesture numbers no on-screen knob uses

  constructor(state: AppState) { this.state = state; }

  private get mappings(): MidiMapping[] { return this.state.song.view.midi ?? []; }

  learn(owner: Owner, key: string) {
    this.waiting = { owner, key };
    this.state.toast(`Turn the hardware knob for ${settingName(owner, key)}`);
  }
  forget(owner: Owner, key: string) {
    this.state.history.setView({ midi: this.mappings.filter(m => m.track !== owner || m.key !== key) });
  }
  cancel() { this.waiting = null; }

  // A controller message. True when it was one of ours.
  message(channel: number, cc: number, value: number): boolean {
    const w = this.waiting;
    if (w) {
      this.waiting = null;
      // One hardware knob, one setting.
      const others = this.mappings.filter(m => m.channel !== channel || m.cc !== cc);
      this.state.history.setView({ midi: [...others, { channel, cc, track: w.owner, key: w.key }] });
      this.state.toast(`Hardware knob ${cc} now turns ${settingName(w.owner, w.key)}`);
      return true;
    }
    const m = this.mappings.find(x => x.channel === channel && x.cc === cc);
    if (!m || (m.track !== null && !findTrack(this.state.song, m.track))) return false;
    const spec = settingSpec(m.track, m.key);
    if (!spec) return false;
    // A turn without a second's pause is one undo step.
    const id = `${channel}:${cc}`, now = performance.now(), had = this.gestures.get(id);
    const g = had && now - had.at < 1000 ? had : { id: this.next++, at: now };
    g.at = now;
    this.gestures.set(id, g);
    moveSetting(this.state, m.track, m.key, +fromUnit(spec, value / 127).toPrecision(6), g.id);
    return true;
  }
}
