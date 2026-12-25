// Choosing a drum track's kit: the 808, a premade kit or one you saved. A beat
// keeps its drums: its notes move to the pads that play the same ones.
import { h } from '../dom';
import { files } from '../storage';
import { drumKits, type DrumKit } from '../audio/drumkits.ts';
import { pitchesTo808, pitchesToKit } from '../audio/drums.ts';
import { drumSound, findTrack, newSampler, samplerSound, type Slice, type Song, type Track } from '../song/model.ts';
import { barAt } from '../song/tempo.ts';
import { clipSamples } from '../song/takes.ts';
import type { Command } from '../song/commands.ts';
import { contextMenu, type MenuItem } from './inline';
import { loadKit } from './padtools';
import type { AppState } from './state';

const tag = 'Drum kit: ';

// The premade kit a track plays, by name, if it does.
export function kitName(song: Song, t: Track | null): string | null {
  if (t?.kind === 'drums') return '808 kit';
  const first = t?.sampler?.slices.find(x => x.sample !== undefined)?.sample;
  const source = song.samples.find(s => s.id === first)?.source;
  return source?.startsWith(tag) ? source.slice(tag.length) : null;
}

// Premade kits' samples that no track plays any more leave the song's list
// (undo brings them back).
function dropUnused(st: AppState) {
  const h = st.history;
  const used = new Set(h.song.tracks.flatMap(t => [...(t.sampler?.slices.map(x => x.sample) ?? []), t.sampler?.sample, ...(t.sampler?.zones?.map(z => z.sample) ?? []), ...t.regions.flatMap(r => r.audio ? clipSamples(r.audio) : [])]));
  for (const s of h.song.samples) if (s.source?.startsWith(tag) && !used.has(s.id)) h.do({ type: 'removeSample', id: s.id });
}

function step(st: AppState, label: string, body: () => void) {
  const h = st.history;
  h.begin(label);
  try { body(); dropUnused(st); h.commit(); } catch (err) { h.cancel(); throw err; }
}

export function use808(st: AppState, trackId: number, label = 'Kit: 808') {
  const t = findTrack(st.song, trackId);
  if (t?.kind !== 'sampler') return;
  step(st, label, () => st.history.do({ type: 'setTrackKind', id: trackId, kind: 'drums', pitches: pitchesTo808(t) }));
}

// A premade kit onto a drum or sampler track.
export async function useKit(st: AppState, trackId: number, kit: DrumKit, label = `Kit: ${kit.name}`) {
  const hits = await kit.load(bytes => st.sampling.decode(bytes));
  const adds: { command: Command; frames: number; pad: number; name: string }[] = [];
  for (const x of hits) {
    adds.push({ pad: x.pad, name: x.name, frames: x.audio.frames,
      command: await st.sampling.store(x.audio, `${x.name} (${kit.name})`, tag + kit.name, `kit-${kit.id}-v${kit.version}-${String(x.pad + 1).padStart(2, '0')}.wav`) });
  }
  // The track as it is now: loading took a moment.
  const t = findTrack(st.song, trackId);
  if (!t || (t.kind !== 'drums' && t.kind !== 'sampler')) throw new Error('That track is no longer there');
  step(st, label, () => {
    const h = st.history;
    const slices: Slice[] = Array.from({ length: Math.max(...adds.map(a => a.pad)) + 1 }, () => ({ start: 0, end: 0 }));
    for (const a of adds) {
      slices[a.pad] = { name: a.name, start: 0, end: a.frames, sample: h.do(a.command)!, ...(/hat/i.test(a.name) ? { choke: 1 } : {}) };
    }
    h.do({ type: 'setTrackKind', id: t.id, kind: 'sampler', pitches: pitchesToKit(t) });
    h.do({ type: 'setSampler', id: t.id, values: { ...newSampler(), zones: undefined, slices, gainDb: kit.gainDb, release: 0.03 } });
  });
}

// The kits as menu items. choose() gets a job to run on the track that should have the kit.
export async function kitItems(st: AppState, now: string | null, choose: (name: string, job: (trackId: number) => void | Promise<void>) => void): Promise<(MenuItem | null)[]> {
  const mark = (name: string) => name === now ? `✓ ${name}` : name;
  const saved = await files.listKits().catch(() => []);
  return [
    { label: mark('808 kit'), hint: 'synth, every drum adjustable', action: () => choose('808 kit', id => use808(st, id)) },
    ...(await drumKits()).map(k => ({ label: mark(k.name), hint: k.hint, action: () => choose(k.name, id => useKit(st, id, k)) })),
    ...(saved.length ? [null, ...saved.slice(0, 20).map(k => ({ label: k.name, hint: 'saved by you', action: () => choose(k.name, id => loadKit(st, id, k.name)) }))] : []),
  ];
}

export async function kitMenu(st: AppState, trackId: number, x: number, y: number) {
  const items = await kitItems(st, kitName(st.song, findTrack(st.song, trackId)), async (name, job) => {
    try { await job(trackId); } catch (err) { st.toast(`Could not load ${name}: ${(err as Error).message}`); }
  });
  contextMenu(x, y, items);
}

// A button that shows the track's kit and opens the menu.
export function kitButton(st: AppState, track: () => Track | null): { element: HTMLElement; update: () => void } {
  const element = h('button.small.kit-button', { title: 'Change the drum kit. The beat keeps its drums.' });
  element.addEventListener('click', () => {
    const t = track(), r = element.getBoundingClientRect();
    if (t) void kitMenu(st, t.id, r.left, r.bottom + 2);
  });
  return { element, update: () => { const text = `${kitName(st.song, track()) ?? 'Kits'} ▾`; if (element.textContent !== text) element.textContent = text; } };
}

// A new track with a one-bar pattern, open in the step grid, then its kit.
export async function newKitTrack(st: AppState, at: number | undefined, job?: (trackId: number) => void | Promise<void>, kind: 'drums' | 'sampler' = 'drums') {
  const h = st.history;
  h.begin('New drum track');
  const id = st.do({ type: 'addTrack', sound: kind === 'drums' ? drumSound : samplerSound, kind, name: 'Drums', index: at });
  if (id === undefined) { h.cancel(); return; }
  const { start, length } = barAt(st.song, st.playhead);
  const region = st.do({ type: 'addRegion', trackId: id, region: { start, length, name: 'Beat' } });
  h.commit();
  st.selectTrack(id);
  if (region !== undefined) st.openEditor(region);
  if (job) await job(id);
}
