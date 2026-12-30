// Edits to the song's time itself: moving a section, copying one, cutting one
// out, making room. The song afterwards is a list of slices of the song before,
// one after another; a slice carries everything in it on every track, with the
// automation, tempo, time signatures, markers and sections.
import { cutLane, tidyLane } from './curve.ts';
import { tempoAt, signatureAt, type SignaturePoint, type TempoPoint } from './tempo.ts';
import type { AutomationLane, AutomationPoint, Marker, Region, Section, Song } from './model.ts';

// [from, to) of the old song (to may be Infinity), or silence of a length. A
// copy gets ids of its own; everything else keeps them.
export type Slice = { from: number; to: number; copy?: boolean } | { silence: number };

const eps = 1e-9;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

export interface SliceOptions {
  linked?: boolean;    // copies of regions share their notes with the first
  // Cuts a region in two at a beat, in place, as the splitRegion command does.
  split: (song: Song, regionId: number, beat: number) => Song;
}

const lengthOf = (s: Slice) => 'silence' in s ? s.silence : s.to - s.from;

// Neighbouring slices that follow on in the old song are one slice.
function joined(slices: Slice[]): Slice[] {
  const out: Slice[] = [];
  for (const s of slices) {
    if (lengthOf(s) <= eps) continue;
    const last = out[out.length - 1];
    if (last && !('silence' in s) && !('silence' in last) && !s.copy && !last.copy && near(last.to, s.from)) last.to = s.to;
    else out.push({ ...s });
  }
  return out;
}

export function rebuild(song: Song, list: Slice[], o: SliceOptions): Song {
  const slices = joined(list);
  // Regions are cut where a slice begins or ends, so each piece is whole.
  const edges = [...new Set(slices.flatMap(s => 'silence' in s ? [] : [s.from, s.to]))].filter(x => x > eps && x !== Infinity);
  for (const at of edges) {
    for (const t of song.tracks) for (const r of t.regions) {
      if (r.start < at - 1e-6 && r.start + r.length > at + 1e-6) song = o.split(song, r.id, at);
    }
  }
  const old = song;
  let nextId = song.nextId;

  const placed: Placed = [];
  let end = 0;
  for (const slice of slices) { placed.push({ slice, at: end }); end += lengthOf(slice); }
  const inside = (beat: number, s: { from: number; to: number }) => beat >= s.from - 1e-6 && beat < s.to - 1e-6;

  const linkOf = new Map<number, number>();     // region -> the link it and its copies share
  if (o.linked) for (const { slice } of placed) if (!('silence' in slice) && slice.copy) {
    for (const t of old.tracks) for (const r of t.regions) if (inside(r.start, slice) && !r.audio && !linkOf.has(r.id)) linkOf.set(r.id, r.link ?? nextId++);
  }
  const tracks = old.tracks.map(t => {
    const regions: Region[] = [];
    for (const { slice, at } of placed) {
      if ('silence' in slice) continue;
      for (const r of t.regions) {
        if (!inside(r.start, slice)) continue;
        const start = Math.max(0, near(slice.from, at) ? r.start : r.start - slice.from + at);
        const link = linkOf.get(r.id) ?? r.link;
        if (!slice.copy) { regions.push(start === r.start && link === r.link ? r : { ...r, start, ...(link !== undefined ? { link } : {}) }); continue; }
        const { link: _, ...rest } = r;
        const id = nextId++;
        regions.push(o.linked && link !== undefined ? { ...rest, id, start, link } : { ...rest, id, start, notes: r.notes.map(n => ({ ...n, id: nextId++ })) });
      }
    }
    return { ...t, regions: regions.sort((a, b) => a.start - b.start), automation: t.automation.map(l => rebuildLane(l, placed)) };
  });

  const markers: Marker[] = [];
  const sections: (Section & { of: number; to: number; copy: boolean })[] = [];
  for (const { slice, at } of placed) {
    if ('silence' in slice) continue;
    for (const m of old.markers) if (inside(m.beat, slice)) markers.push({ ...m, beat: m.beat - slice.from + at, id: slice.copy ? nextId++ : m.id });
    for (const x of old.sections ?? []) {
      const from = Math.max(x.start, slice.from), to = Math.min(x.start + x.length, slice.to);
      if (to - from > 1e-6) sections.push({ ...x, start: from - slice.from + at, length: to - from, of: x.id, to, copy: !!slice.copy });
    }
  }
  sections.sort((a, b) => a.start - b.start);
  // A section with something taken out of its middle, or room made in it, is still one.
  const whole: typeof sections = [];
  for (const s of sections) {
    const last = whole[whole.length - 1];
    if (last && !last.copy && !s.copy && last.of === s.of && last.to <= s.to) { last.length = s.start + s.length - last.start; last.to = s.to; }
    else whole.push(s);
  }
  const used = new Set<number>();
  const named = whole.map(({ of, to: _, copy, ...x }): Section => {
    const id = copy || used.has(of) ? nextId++ : of;
    used.add(id);
    return { ...x, id };
  });

  const next: Song = { ...old, tracks, markers: markers.sort((a, b) => a.beat - b.beat), loop: rebuildLoop(old, placed), nextId };
  setOptional(next, 'sections', named);
  setOptional(next, 'automation', old.automation?.map(l => rebuildLane(l, placed)) ?? []);
  rebuildTempo(old, next, placed);
  rebuildSignatures(old, next, placed);
  return next;
}

export function setOptional<K extends 'sections' | 'automation' | 'tempoMap' | 'signatures' | 'masterChain'>(song: Song, key: K, value: NonNullable<Song[K]>) {
  if (value.length) song[key] = value as Song[K]; else delete song[key];
}

// The loop range goes along with the music in it, when that stays in one piece.
function rebuildLoop(old: Song, placed: Placed): Song['loop'] {
  const { start, end } = old.loop;
  const to = (beat: number, last: boolean) => {
    for (const { slice: s, at } of placed) if (!('silence' in s) && !s.copy && (last ? beat > s.from + eps && beat <= s.to + eps : beat >= s.from - eps && beat < s.to - eps)) return beat - s.from + at;
    return null;
  };
  const a = to(start, false), b = to(end, true);
  return a !== null && b !== null && b > a ? { ...old.loop, start: a, end: b } : old.loop;
}

type Placed = { slice: Slice; at: number }[];

function rebuildLane(l: AutomationLane, placed: Placed): AutomationLane {
  if (!l.points.length) return l;
  const points: AutomationPoint[] = [];
  for (const { slice, at } of placed) {
    if ('silence' in slice) {
      // Silence holds whatever came before it (or, at the start, what comes after).
      const last = points[points.length - 1];
      if (last) { delete last.curve; points.push({ beat: at + slice.silence, value: last.value }); }
      continue;
    }
    for (const p of cutLane(l.points, slice.from, slice.to)) points.push({ ...p, beat: p.beat - slice.from + at });
  }
  return { ...l, points: tidyLane(points) };
}

function rebuildTempo(old: Song, next: Song, placed: Placed) {
  const map = old.tempoMap;
  if (!map?.length) return;
  const out: TempoPoint[] = [];
  for (const { slice, at } of placed) {
    if ('silence' in slice) continue;             // silence goes on at the tempo before it
    const { from, to } = slice, first = tempoAt(old, from);
    if (at <= eps) next.tempo = first; else out.push({ beat: at, bpm: first });
    for (const p of map) if (p.beat > from + eps && p.beat < to - eps) out.push({ ...p, beat: p.beat - from + at });
    // A glide cut short still arrives where it had got to.
    const going = to === Infinity ? undefined : map.find(p => p.beat >= to - eps);
    if (going?.glide) out.push({ beat: at + to - from, bpm: near(going.beat, to) ? going.bpm : tempoAt(old, to), glide: true });
  }
  setOptional(next, 'tempoMap', tidyTempo(next.tempo, out));
}

// Drops changes that change nothing, and all but the last arrival and departure at one beat.
export function tidyTempo(tempo: number, map: TempoPoint[]): TempoPoint[] {
  const out: TempoPoint[] = [];
  map.forEach((p, i) => {
    const prev = out[out.length - 1], before = prev?.bpm ?? tempo, next = map[i + 1];
    if (prev && near(prev.beat, p.beat) && !p.glide) {
      // A glide that arrives here and jumps away keeps both; a plain change is replaced.
      if (near(prev.bpm, p.bpm)) return;
      if (!prev.glide) { out.pop(); const b = out[out.length - 1]?.bpm ?? tempo; if (near(b, p.bpm) && !next?.glide) return; }
      out.push(p);
      return;
    }
    if (near(before, p.bpm) && !next?.glide) return;
    out.push(p);
  });
  return out;
}

function rebuildSignatures(old: Song, next: Song, placed: Placed) {
  if (!old.signatures?.length) return;
  const list: SignaturePoint[] = [];
  let first = old.timeSignature;
  for (const { slice, at } of placed) {
    if ('silence' in slice) continue;
    const here = signatureAt(old, slice.from);
    if (at <= eps) first = here; else list.push({ beat: at, timeSignature: here });
    for (const p of old.signatures) if (p.beat > slice.from + eps && p.beat < slice.to - eps) list.push({ ...p, beat: p.beat - slice.from + at });
  }
  next.timeSignature = first;
  setOptional(next, 'signatures', tidySignatures(first, list));
}

export function tidySignatures(first: [number, number], list: SignaturePoint[]): SignaturePoint[] {
  const out: SignaturePoint[] = [];
  for (const p of list) {
    const prev = out[out.length - 1];
    if (prev && near(prev.beat, p.beat)) out.pop();
    const before = out[out.length - 1]?.timeSignature ?? first;
    if (before.join() !== p.timeSignature.join()) out.push(p);
  }
  return out;
}

// ---- automation that follows regions --------------------------------------------

// What a track's automation does over [from, to], to lay down elsewhere.
export interface LaneClip { param: string; on: boolean; points: AutomationPoint[] }
export function liftLanes(lanes: AutomationLane[], from: number, to: number): LaneClip[] {
  return lanes.filter(l => l.points.length)
    .map(l => ({ param: l.param, on: l.on, points: cutLane(l.points, from, to).map(p => ({ ...p, beat: p.beat - from })) }))
    // A line that only passes through, level, has nothing to take along.
    .filter(c => c.points.some(p => p.value !== c.points[0].value));
}

// Lanes with [from, to] replaced by a line from what was there before to what
// comes after, or by the clip given; outside, everything plays as it did.
export function replaceLanes(lanes: AutomationLane[], from: number, to: number, clips: LaneClip[] | null): AutomationLane[] {
  const patch = (l: AutomationLane, clip: AutomationPoint[] | null): AutomationLane => {
    if (!l.points.length && !clip) return l;
    const before = from > eps ? cutLane(l.points, 0, from) : [];
    const after = cutLane(l.points, to, Infinity);
    if (before.length) delete before[before.length - 1].curve;
    const points = [...before, ...(clip ?? []).map(p => ({ ...p, beat: p.beat + from })), ...after].filter(p => p.beat >= 0);
    return { ...l, points: tidyLane(points) };
  };
  const out = lanes.map(l => {
    const clip = clips?.find(c => c.param === l.param);
    return clips && !clip ? l : patch(l, clip?.points ?? null);
  });
  for (const c of clips ?? []) if (!lanes.some(l => l.param === c.param)) out.push({ param: c.param, on: c.on, points: tidyLane(c.points.map(p => ({ ...p, beat: p.beat + from }))) });
  return out;
}
