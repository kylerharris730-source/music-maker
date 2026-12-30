// What is true of every song, checked in full. Throws with what is wrong.
import { neededSamples } from '../src/song/takes.ts';
import { feeds, regionEnd, type Song } from '../src/song/model.ts';

export function allTracksValid(song: Song) {
  const must = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
  const numbers = (x: unknown, path: string) => {
    if (typeof x === 'number') must(Number.isFinite(x), `${path} is ${x}`);
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { numbers(v, `${path}.${k}`); }
  };
  numbers(song, 'song');
  const ids = new Set<number>(), once = (id: number, what: string) => { must(!ids.has(id), `${what} ${id} is there twice`); ids.add(id); };
  for (const s of song.samples) once(s.id, 'sample');
  for (const f of song.folders) once(f.id, 'folder');
  for (const m of song.markers) { once(m.id, 'marker'); must(m.beat >= 0, `marker at ${m.beat}`); }
  for (const s of song.sections ?? []) { once(s.id, 'section'); must(s.start >= 0 && s.length > 0, `section ${s.start}+${s.length}`); }
  must(song.loop.end >= song.loop.start && song.loop.start >= 0, `loop ${song.loop.start}-${song.loop.end}`);
  const tracks = new Map(song.tracks.map(t => [t.id, t])), folders = new Set(song.folders.map(f => f.id)), samples = new Set(song.samples.map(s => s.id));
  for (const id of neededSamples(song)) must(samples.has(id), `sample ${id} is used but not there`);
  const points = (l: { points: { beat: number }[]; param: string }, who: string) => l.points.forEach((p, i) => must(p.beat >= 0 && (!i || p.beat >= l.points[i - 1].beat - 1e-9), `${who} ${l.param}: points out of order`));
  for (const l of song.automation ?? []) points(l, 'master');
  for (const t of song.tracks) {
    once(t.id, 'track');
    must(t.folder === undefined || folders.has(t.folder), `track ${t.id} is in a missing folder`);
    must(t.output === undefined || tracks.get(t.output)?.kind === 'bus', `track ${t.id} plays into ${t.output}`);
    for (const s of t.sends ?? []) must(tracks.get(s.to)?.kind === 'bus', `track ${t.id} sends to ${s.to}`);
    for (const [k, v] of Object.entries(t.fx)) if (k.endsWith('.sidechain') && v) must(tracks.has(v), `track ${t.id} ${k} listens to ${v}`);
    for (const k of Object.keys(t.racks ?? {})) must((t.chain ?? []).includes(k), `track ${t.id} keeps a rack for ${k}, not in its chain`);
    must(new Set(t.automation.map(l => l.param)).size === t.automation.length, `track ${t.id} has a lane twice`);
    for (const l of t.automation) points(l, `track ${t.id}`);
    t.regions.forEach((r, i) => {
      once(r.id, 'region');
      must(r.start >= 0 && r.length > 0 && r.loopLength > 0, `region ${r.id}: ${r.start}+${r.length}, loop ${r.loopLength}`);
      must(!i || r.start >= t.regions[i - 1].start, `track ${t.id}: regions out of order`);
      must(regionEnd(r) < 1e6, `region ${r.id} ends at ${regionEnd(r)}`);
      must(!r.audio === (t.kind !== 'audio'), `region ${r.id} on a ${t.kind} track`);
      must(t.kind !== 'bus', 'a region on a bus');
      must(!r.audio || !r.notes.length, `notes in the audio clip ${r.id}`);
      const notes = new Set(r.notes.map(n => n.id));
      must(notes.size === r.notes.length, `region ${r.id} has a note twice`);
      r.notes.forEach((n, k) => must(n.length > 0 && n.pitch >= 0 && n.pitch <= 127 && n.velocity >= 1 && n.velocity <= 127 && (!k || n.start >= r.notes[k - 1].start), `region ${r.id} note ${JSON.stringify(n)}`));
    });
  }
  // Nothing plays into itself, however far round.
  const seen = new Map<number, 1 | 2>();
  const walk = (id: number) => { if (seen.get(id) === 2) return; must(seen.get(id) !== 1, 'the routing goes round in a loop'); seen.set(id, 1); for (const to of feeds(tracks.get(id)!)) walk(to); seen.set(id, 2); };
  for (const id of tracks.keys()) walk(id);
}
