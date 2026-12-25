// The song's place against the audio clock: which beat left the engine at which
// frame. From these a recording finds where in the song it was played.
import { stretchAdvance, stretchBetween, type TempoStretches } from '../song/tempo.ts';
import type { Pass } from '../song/commands.ts';

// A beat the engine played at a frame. The song goes on from there at `tempos`,
// or, through a count-in (null), at the one tempo.
export interface Anchor { frame: number; beat: number; tempo: number; tempos: TempoStretches | null; playing: boolean }

export function beatFrom(a: Anchor, frame: number, rate: number): number {
  const seconds = (frame - a.frame) / rate;
  return a.tempos && seconds > 0 ? stretchAdvance(a.tempos, a.beat, seconds) : a.beat + seconds * a.tempo / 60;
}
const secondsTo = (a: Anchor, beat: number) => a.tempos && beat > a.beat ? stretchBetween(a.tempos, a.beat, beat) : (beat - a.beat) * 60 / a.tempo;

// The song beat at a frame, or null where the song was not playing.
export function beatAtFrame(anchors: Anchor[], frame: number, rate: number): number | null {
  const a = anchors.findLast(x => x.frame <= frame);
  return a?.playing ? beatFrom(a, frame, rate) : null;
}

// Each time a recording went through part of the song: once straight through,
// or once for every time round the loop.
// start: the audio-clock frame the recording's first sample belongs to, with
// the round trip through the sound card already taken off. Only beats from
// `from` up to `to` count.
export function passesOf(anchors: Anchor[], start: number, frames: number, rate: number, from = 0, to = Infinity): Pass[] {
  const out: Pass[] = [];
  let next: { beat: number; at: number } | null = null;   // where the last pass would go on from
  anchors.forEach((a, i) => {
    if (!a.playing) return;
    let f0 = Math.max(start, a.frame), f1 = Math.min(start + frames, anchors[i + 1]?.frame ?? Infinity);
    if (f1 <= f0) return;
    if (beatFrom(a, f0, rate) < from) f0 = a.frame + secondsTo(a, from) * rate;
    if (to < Infinity && beatFrom(a, f1, rate) > to) f1 = a.frame + secondsTo(a, to) * rate;
    if (f1 - f0 < 1) return;
    const beat = Math.max(from, beatFrom(a, f0, rate)), at = (f0 - start) / rate, length = (f1 - f0) / rate;
    const last = out[out.length - 1];
    // The song just going on: a count-in into its first bar, or a change of tempo on the way.
    if (last && next && Math.abs(next.beat - beat) < 0.01 && Math.abs(next.at - at) < 0.01) last.length = at + length - last.from;
    else out.push({ beat, from: at, length });
    next = { beat: beatFrom(a, f1, rate), at: at + length };
  });
  return out;
}

// The passes worth keeping: stopping just after the loop came round is not another take.
export function wholePasses(list: Pass[], least = 0.6): Pass[] {
  const kept = list.filter(p => p.length >= least);
  return kept.length ? kept : list.slice(0, 1);
}
