// The piano roll's tools: small windows whose settings are heard and seen as
// they move, kept or dropped as one step. And the grooves saved on this computer.
import { h } from '../dom';
import { contextMenu, promptDialog, type MenuItem } from './inline';
import type { AppState } from './state';
import { samples, sampleRate } from '../audio/samples.ts';
import { onsets } from '../audio/sampletools.ts';
import { regionNotesInSong, type Command, type NoteChange } from '../song/commands.ts';
import { clipBeatsAt, clipSourceTime, findRegion, linkedWith, type Groove, type Note, type Region } from '../song/model.ts';
import { barAt } from '../song/tempo.ts';
import { clipParts } from '../song/takes.ts';
import {
  arpeggiate, arpWays, buildChords, builtInGrooves, chordShapes, grooveFrom, humanize, invert, legato, progressionNotes, progressions, scaleChord, strum, type ArpWay, type Edit,
} from '../song/tools.ts';

// ---- a tool's window ----------------------------------------------------------------

type Values = Record<string, number | string>;
type Field = { key: string; name: string; hint?: string } & (
  | { min: number; max: number; step: number; value: number; text: (v: number) => string }
  | { options: [string | number, string][]; value: string | number });

let open: (() => void) | null = null;

// Opens beside `anchor`. commands: what the settings do, from the song as it was.
export function toolWindow(state: AppState, anchor: HTMLElement, title: string, fields: Field[], commands: (v: Values) => Command[], again?: () => void) {
  open?.();
  const saved = JSON.parse(localStorage.getItem(`tool.${title}`) ?? '{}') as Values;
  const values: Values = Object.fromEntries(fields.map(f => {
    const s = saved[f.key];
    const fits = 'options' in f ? f.options.some(o => o[0] === s) : typeof s === 'number' && s >= f.min && s <= f.max;
    return [f.key, fits ? s : f.value];
  }));
  const apply = () => {
    try { state.history.preview(commands(values)); } catch (err) { state.toast((err as Error).message); }
  };
  const rows = fields.map(f => {
    if ('options' in f) {
      const pick = h('select', { 'aria-label': f.name }, ...f.options.map(([v, name]) => h('option', { value: String(v) }, name))) as HTMLSelectElement;
      pick.value = String(values[f.key]);
      pick.addEventListener('change', () => { values[f.key] = f.options[pick.selectedIndex][0]; apply(); });
      return h('label.tool-row', { title: f.hint ?? '' }, h('span', {}, f.name), pick);
    }
    const slider = h('input', { type: 'range', min: String(f.min), max: String(f.max), step: String(f.step), 'aria-label': f.name }) as HTMLInputElement;
    slider.value = String(values[f.key]);
    const text = h('output.value', {}, f.text(values[f.key] as number));
    slider.addEventListener('input', () => { values[f.key] = Number(slider.value); text.textContent = f.text(Number(slider.value)); apply(); });
    return h('label.tool-row', { title: f.hint ?? '' }, h('span', {}, f.name), slider, text);
  });
  const close = (keep: boolean) => {
    if (open !== drop) return;
    open = null;
    window.removeEventListener('pointerdown', outside, true);
    box.remove();
    if (keep) { localStorage.setItem(`tool.${title}`, JSON.stringify(values)); state.history.commit(); } else state.history.cancel();
  };
  const drop = () => close(true);
  const outside = (e: Event) => { if (!box.contains(e.target as Node)) close(true); };
  const box = h('div.tool-window', { role: 'dialog', 'aria-label': title },
    h('strong', {}, title), ...rows,
    h('div.row.end', {},
      again ? h('button.small.quiet', { onclick: () => { again(); apply(); } }, 'Again') : null,
      h('button.small', { onclick: () => close(false) }, 'Cancel'),
      h('button.small.primary', { onclick: () => close(true) }, 'Done')));
  box.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') close(false);
    if (e.key === 'Enter') close(true);
  });
  box.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(box);
  const r = anchor.getBoundingClientRect(), b = box.getBoundingClientRect();
  box.style.left = `${Math.max(4, Math.min(r.left, innerWidth - b.width - 4))}px`;
  box.style.top = `${r.bottom + 4 + b.height < innerHeight ? r.bottom + 4 : Math.max(4, r.top - b.height - 4)}px`;
  window.addEventListener('pointerdown', outside, true);
  open = drop;
  state.history.begin(title);
  apply();
  (box.querySelector('input, select') as HTMLElement | null)?.focus();
}

// ---- what they work on ----------------------------------------------------------------

export interface Picked { region: Region; notes: Note[] }    // some notes of one region

const updates = (picked: Picked[], change: (p: Picked) => NoteChange[]): Command[] =>
  picked.map(p => ({ type: 'updateNotes', regionId: p.region.id, changes: change(p) }));
const edits = (picked: Picked[], edit: (p: Picked) => Edit): Command[] => picked.flatMap(p => {
  const e = edit(p);
  return [{ type: 'removeNotes', regionId: p.region.id, ids: e.remove }, { type: 'addNotes', regionId: p.region.id, notes: e.add }] as Command[];
});

const beats: [number, string][] = [[1, '1/4'], [0.5, '1/8'], [1 / 3, '1/8 triplet'], [0.25, '1/16'], [1 / 6, '1/16 triplet'], [0.125, '1/32']];
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const percent = (v: number) => `${Math.round(v * 100)}%`;

export interface ToolContext {
  state: AppState;
  anchor: HTMLElement;
  picked: () => Picked[];                       // the chosen notes, or all of them where none are
  region: Region;                               // the one new notes go into
  scale: { root: number; steps: number[] } | null;   // set in the piano roll
}

export function toolsMenu(c: ToolContext) {
  const r = c.anchor.getBoundingClientRect(), s = c.state;
  const picked = c.picked(), any = picked.some(p => p.notes.length);
  // Milliseconds make sense of how far notes stray; the song keeps beats.
  const perMs = s.song.tempo / 60000;
  let seed = Math.floor(Math.random() * 1e9);
  contextMenu(r.left, r.bottom + 2, [
    { label: 'Humanize…', hint: 'small random timing and loudness', disabled: !any, action: () => toolWindow(s, c.anchor, 'Humanize', [
      { key: 'time', name: 'Timing', min: 0, max: 60, step: 1, value: 12, text: v => `${v} ms` },
      { key: 'loud', name: 'Loudness', min: 0, max: 0.5, step: 0.01, value: 0.12, text: percent },
    ], v => updates(picked, p => humanize(p.notes, Number(v.time) * perMs, Number(v.loud), seed)), () => { seed = Math.floor(Math.random() * 1e9); }) },
    { label: 'Strum…', hint: 'chords, one string after another', disabled: !any, action: () => toolWindow(s, c.anchor, 'Strum', [
      { key: 'time', name: 'Spread', min: 5, max: 250, step: 5, value: 45, text: v => `${v} ms` },
      { key: 'way', name: 'Way', options: [['down', 'Low to high'], ['up', 'High to low'], ['both', 'Back and forth']], value: 'down' },
      { key: 'soft', name: 'Softer', hint: 'Each string a little quieter than the one before', min: 0, max: 0.6, step: 0.02, value: 0.1, text: percent },
    ], v => updates(picked, p => strum(p.notes, Number(v.time) * perMs, v.way as 'down', Number(v.soft)))) },
    { label: 'Legato…', hint: 'each note up to the next', disabled: !any, action: () => toolWindow(s, c.anchor, 'Legato', [
      { key: 'gap', name: 'Gap', hint: 'Left of the middle, notes overlap', min: -0.25, max: 0.25, step: 1 / 64, value: 0, text: v => v === 0 ? 'none' : v < 0 ? `${Math.round(-v * 100)}% over` : `${Math.round(v * 100)}% short` },
    ], v => updates(picked, p => legato(p.notes, Number(v.gap), p.notes.length === p.region.notes.length ? p.region.loopLength : 0))) },
    { label: 'Arpeggiate…', hint: 'chords into runs', disabled: !any, action: () => toolWindow(s, c.anchor, 'Arpeggiate', [
      { key: 'way', name: 'Order', options: arpWays.map(w => [w, w[0].toUpperCase() + w.slice(1)]), value: 'up' },
      { key: 'rate', name: 'Speed', options: beats, value: 0.25 },
      { key: 'octaves', name: 'Octaves', min: 1, max: 4, step: 1, value: 1, text: String },
      { key: 'gate', name: 'Length', min: 0.1, max: 1.5, step: 0.05, value: 0.9, text: percent },
    ], v => edits(picked, p => arpeggiate(p.notes, { rate: Number(v.rate), way: v.way as ArpWay, octaves: Number(v.octaves), gate: Number(v.gate), seed })), () => { seed++; }) },
    null,
    { label: 'Chords on these notes…', disabled: !any, action: () => toolWindow(s, c.anchor, 'Chords on notes', [
      { key: 'shape', name: 'Chord', options: [...(c.scale ? [['scale3', 'From the scale'], ['scale4', 'From the scale, with 7ths']] as [string, string][] : []), ...Object.keys(chordShapes).map(n => [n, n] as [string, string])], value: c.scale ? 'scale3' : 'Major' },
      { key: 'turn', name: 'Inversion', min: -3, max: 3, step: 1, value: 0, text: String },
    ], v => edits(picked, p => buildChords(p.notes, pitch => {
      const shape = String(v.shape);
      const chord = shape.startsWith('scale') && c.scale ? scaleChord(pitch, c.scale.root, c.scale.steps, Number(shape.slice(5))) : (chordShapes[shape] ?? chordShapes.Major).map(x => pitch + x);
      return invert(chord, Number(v.turn));
    }))) },
    { label: 'Write a chord progression…', hint: 'into the whole region', action: () => {
      const bar = barAt(s.song, c.region.start).length;
      toolWindow(s, c.anchor, 'Chord progression', [
        { key: 'root', name: 'Key', options: names.map((n, i) => [i, n]), value: c.scale?.root ?? 0 },
        { key: 'which', name: 'Chords', options: progressions.map((p, i) => [i, `${p.minor ? 'Minor' : 'Major'}: ${p.name}`]), value: 0 },
        { key: 'size', name: 'Notes', options: [[3, 'Three'], [4, 'Four, with 7ths'], [5, 'Five, with 9ths']], value: 3 },
        { key: 'each', name: 'Each lasts', options: [[bar / 2, 'Half a bar'], [bar, 'A bar'], [bar * 2, 'Two bars']], value: bar },
        { key: 'centre', name: 'Height', min: 48, max: 78, step: 1, value: 62, text: v => `${names[v % 12]}${Math.floor(v / 12) - 1}` },
        { key: 'bass', name: 'Bass note', options: [['no', 'No'], ['yes', 'Yes']], value: 'no' },
      ], v => {
        const p = progressions[Number(v.which)];
        return [
          { type: 'removeNotes', regionId: c.region.id, ids: c.region.notes.map(n => n.id) },
          { type: 'addNotes', regionId: c.region.id, notes: progressionNotes({ root: Number(v.root), minor: p.minor, degrees: p.degrees, size: Number(v.size), each: Number(v.each), start: 0, end: c.region.loopLength, centre: Number(v.centre), bass: v.bass === 'yes', velocity: 88 }) },
        ];
      });
    } },
    null,
    { label: `Groove: ${c.region.quantize.groove?.name ?? 'none'}…`, action: () => grooveMenu(s, c.anchor, () => picked.map(p => p.region)) },
  ]);
}

// ---- chance and repeats ------------------------------------------------------------------

export function noteMenu(state: AppState, picked: Picked[], x: number, y: number, more: (MenuItem | null)[] = []) {
  const notes = picked.flatMap(p => p.notes), first = notes[0];
  if (!first) return;
  const set = (change: Partial<Note>, label: string) => {
    state.history.begin(label);
    for (const c of updates(picked, p => p.notes.map(n => ({ id: n.id, ...change })))) state.do(c);
    state.history.commit();
  };
  const chance = first.chance ?? 1, ratchet = first.ratchet ?? 1;
  contextMenu(x, y, [
    ...more,
    ...[1, 0.75, 0.5, 0.33, 0.25, 0.1].map((c): MenuItem => ({ label: c === 1 ? 'Always plays' : `Plays ${Math.round(c * 100)}% of the time`, hint: Math.abs(chance - c) < 0.005 ? '✓' : undefined, action: () => set({ chance: c }, 'Note chance') })),
    { label: 'Another chance…', hint: [1, 0.75, 0.5, 0.33, 0.25, 0.1].some(c => Math.abs(chance - c) < 0.005) ? undefined : `✓ ${Math.round(chance * 100)}%`, action: () => void promptDialog('How often it plays, in percent', String(Math.round(chance * 100)), 'Set').then(t => {
      const v = t === null ? NaN : parseFloat(t);
      if (Number.isFinite(v)) set({ chance: Math.max(0, Math.min(1, v / 100)) }, 'Note chance');
    }) },
    null,
    ...[1, 2, 3, 4, 6, 8].map((k): MenuItem => ({ label: k === 1 ? 'Plays once' : `${k} quick repeats`, hint: ratchet === k ? '✓' : undefined, action: () => set({ ratchet: k }, 'Note repeats') })),
  ]);
}

// ---- grooves ---------------------------------------------------------------------------------

const grooveStore = 'grooves';
export function savedGrooves(): Groove[] { try { return JSON.parse(localStorage.getItem(grooveStore) ?? '[]') as Groove[]; } catch { return []; } }
function saveGroove(g: Groove) { localStorage.setItem(grooveStore, JSON.stringify([...savedGrooves().filter(x => x.name !== g.name), g].sort((a, b) => a.name.localeCompare(b.name)))); }
const same = (a: Groove | undefined, b: Groove) => !!a && a.name === b.name && a.step === b.step && a.timing.join() === b.timing.join();

export function grooveMenu(state: AppState, anchor: HTMLElement, regions: () => Region[]) {
  const r = anchor.getBoundingClientRect(), list = regions(), now = list[0]?.quantize.groove;
  // The song's own come first: a groove goes along with the song that uses it.
  const saved = savedGrooves(), inSong: Groove[] = [];
  for (const t of state.song.tracks) for (const x of t.regions) {
    const g = x.quantize.groove;
    if (g && ![...inSong, ...saved, ...builtInGrooves].some(y => same(g, y))) inSong.push(g);
  }
  const set = (g: Groove | null) => {
    const ids = regions().map(x => x.id);
    const put = (amount: number): Command[] => ids.map(id => ({ type: 'updateRegion', id, props: { quantize: g ? { groove: g, grooveAmount: amount } : { groove: undefined } } }));
    if (!g) { state.history.begin('No groove'); for (const c of put(1)) state.do(c); state.history.commit(); return; }
    toolWindow(state, anchor, 'Groove', [{ key: 'amount', name: g.name, min: 0, max: 1, step: 0.05, value: 1, text: percent }], v => put(Number(v.amount)));
  };
  const item = (g: Groove): MenuItem => ({ label: g.name, hint: same(now, g) ? '✓' : undefined, action: () => set(g) });
  contextMenu(r.left, r.bottom + 2, [
    { label: 'None', hint: now ? undefined : '✓', action: () => set(null) },
    null, ...builtInGrooves.map(item),
    ...(inSong.length ? [null, ...inSong.map(item)] : []),
    ...(saved.length ? [null, ...saved.map(item)] : []),
    null,
    { label: 'Take the groove of this region…', disabled: !list.length, action: () => void takeGroove(state, list[0].id) },
    ...(saved.length ? [{ label: 'Forget a saved groove…', action: () => contextMenu(r.left, r.bottom + 2, saved.map(g => ({ label: g.name, danger: true, action: () => localStorage.setItem(grooveStore, JSON.stringify(savedGrooves().filter(x => x.name !== g.name))) }))) }] : []),
  ]);
}

// When and how hard a region's sounds start, beats from the first bar line in or before it.
function hitsOf(state: AppState, r: Region): { beat: number; velocity: number }[] {
  const song = state.song, zero = barAt(song, r.start).start;
  if (!r.audio) return regionNotesInSong({ ...r, quantize: { ...r.quantize } }).map(x => ({ beat: x.start - zero, velocity: x.note.velocity }));
  return clipParts(song, r).flatMap(p => {
    const audio = samples.of(song, p.audio.sample);
    if (!audio) throw new Error('This clip’s audio is not loaded');
    const from = Math.floor(p.audio.offset * sampleRate), to = Math.min(audio.frames, Math.ceil(clipSourceTime(song, p.audio, p.length, p.start) * sampleRate));
    return onsets(audio, Math.max(0, from), to).map(o => ({ beat: p.start + clipBeatsAt(song, p.audio, o.frame / sampleRate, p.start) - zero, velocity: 40 + 80 * o.strength }));
  });
}

// Saves how a region is played, notes or a recording, as a groove for others.
export async function takeGroove(state: AppState, regionId: number) {
  const found = findRegion(state.song, regionId);
  if (!found) return;
  try {
    const hits = hitsOf(state, found.region), length = barAt(state.song, found.region.start).length;
    if (!grooveFrom('', hits, 0.25, length)) throw new Error('Too few notes or hits to hear a groove in');
    const name = await promptDialog('Name for this groove. It is saved on this computer, for any song.', found.region.name || `${found.track.name} groove`, 'Save');
    if (!name) return;
    saveGroove(grooveFrom(name, hits, 0.25, length)!);
    state.toast(`Saved the groove “${name}”: find it under Tools, Groove`);
  } catch (err) {
    state.toast(`No groove taken: ${(err as Error).message}`);
  }
}

// The chosen regions a piano roll can edit at once: notes, and one of each linked group.
export function editable(state: AppState): Region[] {
  const main = state.editingRegion?.region;
  if (!main) return [];
  const out = [main], seen = new Set(linkedWith(state.song, main).map(r => r.id));
  if (!state.selectedRegions.has(main.id)) return out;
  for (const t of state.song.tracks) for (const r of t.regions) {
    if (!state.selectedRegions.has(r.id) || r.audio || seen.has(r.id)) continue;
    out.push(r);
    for (const x of linkedWith(state.song, r)) seen.add(x.id);
  }
  return out;
}
