// Takes: several recordings of the same part in one audio clip, and which of
// them is heard where (the comp).
//
// A clip's takes share one stretch of time, in seconds. Each lies somewhere on
// it, and the clip's region is a window onto it, starting at audio.offset. So
// trimming, splitting, moving and copying a clip need to know nothing of its
// takes. A clip with one recording and no takes is the same thing with that
// recording lying at 0.
import { effectSamples, samplerSamples, clipBeatsAt, clipSourceTime, regionEnd, type AudioClip, type CompPoint, type Region, type Song, type Take } from './model.ts';

const eps = 1e-6;
// Where one take hands over to another they fade across this much, in seconds.
export const joinFade = 0.012;

// What a region plays from one recording: the whole of a plain clip, or one stretch of a comp.
export interface ClipPart {
  start: number;           // song beats
  length: number;
  audio: AudioClip;        // a plain clip: no takes, offset into its own sample
  take: number | null;
  joins: boolean;          // it carries on from another take at its start
}

export interface CompStretch { from: number; to: number; take: Take | null }

// Which take plays from one time to another; nothing where the chosen one has no audio.
export function compStretches(c: AudioClip, from: number, to: number): CompStretch[] {
  const takes = c.takes ?? [], comp = c.comp ?? [];
  const out: CompStretch[] = [];
  const add = (a: number, b: number, take: Take | null) => {
    if (b - a <= eps) return;
    const last = out[out.length - 1];
    if (last && last.take === take) last.to = b; else out.push({ from: a, to: b, take });
  };
  comp.forEach((p, i) => {
    const a = i ? Math.max(from, p.at) : from, b = Math.min(to, comp[i + 1]?.at ?? Infinity);
    if (b - a <= eps) return;
    const take = takes.find(t => t.id === p.take);
    if (!take) { add(a, b, null); return; }
    const s = Math.min(b, Math.max(a, take.at)), e = Math.max(s, Math.min(b, take.at + take.length));
    add(a, s, null);
    add(s, e, take);
    add(e, b, null);
  });
  return out;
}

// The time a region shows, first to last.
export const clipWindow = (song: Song, r: Region): [number, number] => [r.audio!.offset, clipSourceTime(song, r.audio!, r.length, r.start)];

// A clip as one of its takes would play it, from a time on.
export function takeClip(c: AudioClip, take: Take, time: number): AudioClip {
  const { takes: _t, comp: _c, ...rest } = c;
  const shift = take.from - take.at;
  return { ...rest, sample: take.sample, offset: time + shift, ...(c.warp ? { warp: c.warp.map(m => ({ time: m.time + shift, beat: m.beat })) } : {}) };
}

// The recordings a region plays, one after another. Each but the last runs on
// a moment under the next, so the two can cross over.
export function clipParts(song: Song, r: Region): ClipPart[] {
  const c = r.audio;
  if (!c) return [];
  if (!c.takes) return [{ start: r.start, length: r.length, audio: c, take: null, joins: false }];
  const [from, to] = clipWindow(song, r);
  const beat = (time: number) => clipBeatsAt(song, c, time, r.start);
  const list = compStretches(c, from, to);
  const parts: ClipPart[] = [];
  list.forEach((s, i) => {
    if (!s.take) return;
    const next = list[i + 1], prev = list[i - 1];
    const spare = next?.take ? Math.max(0, Math.min(joinFade, s.take.at + s.take.length - s.to, (next.to - next.from) / 2)) : 0;
    const start = beat(s.from), end = i === list.length - 1 ? r.length : beat(s.to + spare);
    parts.push({ start: r.start + start, length: end - start, audio: takeClip(c, s.take, s.from), take: s.take.id, joins: !!prev?.take });
  });
  return parts;
}

// Every sample a clip may play, its unheard takes included.
export const clipSamples = (c: AudioClip): number[] => [...new Set([c.sample, ...(c.takes ?? []).map(t => t.sample)])];
// Every sample something in the song needs: samplers, clips with their takes, and effects.
export function neededSamples(song: Song): Set<number> {
  const ids = effectSamples(song);
  for (const t of song.tracks) {
    if (t.sampler) for (const id of samplerSamples(t.sampler)) ids.add(id);
    for (const r of t.regions) if (r.audio) for (const id of clipSamples(r.audio)) ids.add(id);
  }
  return ids;
}

// The earliest time a clip has audio for: how far its start can be drawn back.
export const clipReach = (c: AudioClip): number => c.takes ? Math.min(...c.takes.map(t => t.at)) : 0;

// ---- changing them ----------------------------------------------------------------

// The comp with one take chosen over a stretch of time.
export function compWith(comp: CompPoint[], take: number, from: number, to: number): CompPoint[] {
  const at = (time: number) => (comp.findLast(p => p.at <= time + eps) ?? comp[0])?.take ?? 0;
  const after = at(to);
  const first = comp[0];
  const out = comp.filter(p => p !== first && (p.at < from - eps || p.at > to + eps));
  if (first) out.push(first.at < from - eps ? first : { at: from - 1, take: first.take });
  out.push({ at: from, take }, { at: to, take: after });
  return tidyComp(out);
}

export function tidyComp(comp: CompPoint[]): CompPoint[] {
  const out: CompPoint[] = [];
  for (const p of [...comp].sort((a, b) => a.at - b.at)) if (out[out.length - 1]?.take !== p.take) out.push(p);
  return out;
}

// A clip as takes, if it is not already: what it has now is the first.
export function withTakes(c: AudioClip, name: string, seconds: number, id: number): AudioClip {
  if (c.takes) return c;
  return { ...c, takes: [{ id, name, sample: c.sample, at: 0, from: 0, length: seconds }], comp: [{ at: 0, take: id }] };
}

// Leaves a take out. Where it was heard, the newest other take that has audio there is.
export function withoutTake(c: AudioClip, id: number): AudioClip {
  const takes = c.takes!.filter(t => t.id !== id);
  if (!takes.length) return c;
  const lost = c.takes!.find(t => t.id === id)!;
  const out: CompPoint[] = [];
  c.comp!.forEach((p, i) => {
    if (p.take !== id) { out.push(p); return; }
    const from = i ? p.at : Math.min(p.at, lost.at), to = Math.min(c.comp![i + 1]?.at ?? Infinity, lost.at + lost.length);
    if (to <= from) { out.push({ at: p.at, take: 0 }); return; }
    // Every place where which takes there are changes.
    const cuts = [from, ...takes.flatMap(t => [t.at, t.at + t.length])].filter(x => x >= from && x < to).sort((a, b) => a - b);
    for (const at of cuts) out.push({ at, take: takes.findLast(t => t.at <= at + eps && t.at + t.length > at + eps)?.id ?? 0 });
    if (to < (c.comp![i + 1]?.at ?? Infinity)) out.push({ at: to, take: 0 });
  });
  return { ...c, takes, comp: tidyComp(out), sample: takes[0].sample };
}

// A clip whose takes come down to one, all of it chosen, is a plain clip again,
// as long as its window lies on that recording.
export function plainIfOne(song: Song, r: Region): AudioClip {
  const c = r.audio!;
  if (c.takes?.length !== 1 || c.comp?.some(p => p.take !== c.takes![0].id)) return c;
  const t = c.takes[0], [from, to] = clipWindow(song, r);
  return from >= t.at - eps && to <= t.at + t.length + 1e-3 && t.at + t.length >= to - 1e-3 ? { ...takeClip(c, t, from), offset: Math.max(0, from + t.from - t.at) } : c;
}

export const overlapOf = (a: Region, from: number, to: number) => Math.min(regionEnd(a), to) - Math.max(a.start, from);
