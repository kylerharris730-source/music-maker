// Putting a sound from the library on a track, whichever way it is made: FM, a
// rack of modules, or recordings through a sampler.
import type { LibrarySound } from '../library';
import { dropBuiltIns, putInstrument, recordedName, recordedSound } from '../audio/instruments.ts';
import { findTrack, type Song, type Track, type TrackSound } from '../song/model.ts';
import type { Command } from '../song/commands.ts';
import { soundOf, type AppState } from './state';

export function trackSoundOf(s: LibrarySound): TrackSound {
  if (s.rack) return { name: s.name, source: 'Rack', patch: '', engine: 'clean', trimDb: s.trimDb, rack: s.rack };
  return s.fm ? soundOf(s.fm) : recordedSound(s.recorded!);
}

// The library's entry for what a track plays, if it is one.
export function librarySoundFor(list: LibrarySound[], t: Track | null): LibrarySound | null {
  if (!t) return null;
  const recorded = recordedName(t);
  if (recorded) return list.find(s => s.recorded?.name === recorded) ?? null;
  if (t.kind !== 'instrument') return null;
  return list.find(s => t.sound.rack ? !!s.rack && s.name === t.sound.name : !!s.fm && !!t.sound.patch && s.key === t.sound.patch) ?? null;
}

// Can this track change to any sound? Not where that would lose a kit, a chopped sample or a recording.
export const takesSounds = (t: Track) => t.kind === 'instrument' || recordedName(t) !== null
  || (t.kind === 'sampler' && t.sampler!.sample === null && !t.sampler!.zones?.length && !t.sampler!.slices.some(x => x.sample !== undefined));

// Inside an undo step: gives a track the sound.
export function putSound(run: (cmd: Command) => number | undefined, song: () => Song, trackId: number, s: LibrarySound) {
  const t = findTrack(song(), trackId)!, sound = trackSoundOf(s);
  if (s.recorded) {
    run({ type: 'setTrackKind', id: trackId, kind: 'sampler', sound });
    putInstrument(run, song, trackId, s.recorded);
  } else if (t.kind === 'sampler') run({ type: 'setTrackKind', id: trackId, kind: 'instrument', sound });
  // Trying other FM sounds keeps the track's engine choice.
  else run({ type: 'setTrackSound', id: trackId, sound: s.fm && !t.sound.rack ? { ...sound, engine: t.sound.engine } : sound });
  dropBuiltIns(run, song);
}

// A sound onto the selected track, or onto a new one below it when that track plays something else.
export function chooseSound(state: AppState, s: LibrarySound) {
  const h = state.history, t = state.selectedTrack, song = () => h.song;
  try {
    if (t?.kind === 'instrument' && !s.recorded) {
      state.do({ type: 'setTrackSound', id: t.id, sound: { ...trackSoundOf(s), ...(s.fm && !t.sound.rack ? { engine: t.sound.engine } : {}) } }, 'Change sound', `sound:${t.id}`);
      return;
    }
    h.begin(t && takesSounds(t) ? 'Change sound' : 'Add track');
    if (t && takesSounds(t)) { putSound(cmd => h.do(cmd), song, t.id, s); h.commit(); }
    else { const id = newTrack(cmd => h.do(cmd), song, s, t ? h.song.tracks.indexOf(t) + 1 : undefined); h.commit(); state.selectTrack(id); }
  } catch (err) { h.cancel(); state.toast((err as Error).message); }
}
export function newTrack(run: (cmd: Command) => number | undefined, song: () => Song, s: LibrarySound, index?: number, name?: string): number {
  const id = run({ type: 'addTrack', sound: trackSoundOf(s), kind: s.recorded ? 'sampler' : 'instrument', index, ...(name ? { name } : {}) })!;
  if (s.recorded) putInstrument(run, song, id, s.recorded);
  return id;
}
export function addSoundTrack(state: AppState, s: LibrarySound, index?: number): number | null {
  const h = state.history;
  h.begin('Add track');
  try {
    const id = newTrack(cmd => h.do(cmd), () => h.song, s, index);
    h.commit();
    state.selectTrack(id);
    return id;
  } catch (err) { h.cancel(); state.toast((err as Error).message); return null; }
}
