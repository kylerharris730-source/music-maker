import { apply, type Command } from '../src/song/commands.ts';
import { newSong, type Song, type TrackSound } from '../src/song/model.ts';

export const sound: TrackSound = { name: 'PIANO 1', source: 'test', patch: '', engine: 'fm1', trimDb: 0 };

export function run(song: Song, ...cmds: Command[]): Song {
  return cmds.reduce((s, c) => apply(s, c).song, song);
}

// A song with one track and one 4-beat region holding the given notes.
export function oneRegion(notes: { pitch: number; start: number; length: number; velocity?: number }[]) {
  let song = newSong();
  const t = apply(song, { type: 'addTrack', sound });
  song = t.song;
  const r = apply(song, { type: 'addRegion', trackId: t.created!, region: { start: 0, length: 4, notes: notes.map(n => ({ velocity: 100, ...n })) } });
  return { song: r.song, trackId: t.created!, regionId: r.created! };
}
