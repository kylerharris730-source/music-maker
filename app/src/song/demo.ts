// A demo song that uses everything milestone 3 added: an 808 drum track,
// effects presets, the shared reverb, automation and swing. 33 bars at 104
// BPM in D minor, about 76 seconds. Built through the same commands as the
// UI, so it is checked like any edit.
import { apply, type Command, type NoteInput } from './commands.ts';
import { drumSound, newSong, type Song, type TrackSound } from './model.ts';
import { effectPresets } from '../audio/params.ts';

// Finds a library sound by name (and category, where names repeat).
export type PickSound = (name: string, category?: string) => TrackSound;

const preset = (name: string) => effectPresets.find(p => p.name === name)!.values;
const bar = 4;

// i - VI - III - VII: Dm, Bb, F, C.
const roots = [38, 34, 41, 36];
const epChords = [[50, 53, 57, 62], [50, 53, 58, 62], [48, 53, 57, 60], [48, 52, 55, 60]];
const padChords = [[62, 65, 69], [62, 65, 70], [60, 65, 69], [60, 64, 67]];
const arps = [[74, 77, 81, 86], [74, 77, 82, 86], [72, 77, 81, 84], [72, 76, 79, 84]];
// The lead's eight bars: [pitch, beat, length].
const melody: [number, number, number][][] = [
  [[69, 0, 1], [72, 1, 0.5], [74, 1.5, 1.5], [72, 3, 1]],
  [[70, 0, 1.5], [69, 1.5, 0.5], [65, 2, 2]],
  [[65, 0, 0.5], [67, 0.5, 0.5], [69, 1, 1], [72, 2, 1], [69, 3, 1]],
  [[67, 0, 2], [64, 2, 1], [67, 3, 1]],
  [[74, 0, 1], [77, 1, 1], [76, 2, 0.5], [74, 2.5, 1.5]],
  [[74, 0, 1], [72, 1, 0.5], [70, 1.5, 1], [69, 2.5, 1.5]],
  [[69, 0, 1], [72, 1, 1], [77, 2, 2]],
  [[76, 0, 1.5], [74, 1.5, 0.5], [72, 2, 2]],
];

const KICK = 36, SNARE = 38, RIM = 37, CLAP = 39, CH = 42, OH = 46, CRASH = 49, LT = 41, MT = 45, HT = 48;
const hit = (pitch: number, start: number, velocity = 100): NoteInput => ({ pitch, start, length: 0.25, velocity });
const beat: NoteInput[] = [
  hit(KICK, 0, 118), hit(KICK, 1.75, 90), hit(KICK, 2, 110), hit(KICK, 2.5, 96),
  hit(SNARE, 1, 108), hit(SNARE, 3, 112), hit(CLAP, 3, 70),
  ...[0, 0.5, 1, 1.5, 2, 2.5, 3].map((t, i) => hit(CH, t, i % 2 ? 62 : 92)),
  hit(OH, 3.5, 84),
];
const breakBeat: NoteInput[] = [
  ...[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((t, i) => hit(CH, t, i % 2 ? 50 : 76)),
  hit(RIM, 3, 80), hit(KICK, 0, 96),
];
const fill: NoteInput[] = [
  hit(KICK, 0, 118), hit(SNARE, 1, 104), hit(CH, 0, 88), hit(CH, 0.5, 60), hit(CH, 1, 88),
  ...[2, 2.25, 2.5, 2.75].map((t, i) => hit(i < 2 ? HT : MT, t, 84 + i * 6)),
  ...[3, 3.25, 3.5, 3.75].map((t, i) => hit(i < 2 ? MT : LT, t, 96 + i * 6)),
];

export function buildDemo(pick: PickSound): Song {
  let song = newSong('Cinderlift demo');
  const run = (cmd: Command) => { const r = apply(song, cmd); song = r.song; return r.created!; };
  run({ type: 'setSong', tempo: 104, metronome: false, countIn: false });
  for (const [name, b] of [['Intro', 0], ['Verse', 4], ['Lift', 12], ['Break', 20], ['Finale', 24]] as const)
    run({ type: 'addMarker', beat: b * bar, name });

  const track = (sound: TrackSound, name: string, fx: Record<string, number>, props: { volumeDb?: number; pan?: number } = {}, kind?: 'drums') => {
    const id = run({ type: 'addTrack', sound, name, ...(kind ? { kind } : {}) });
    run({ type: 'setTrackParams', id, values: fx, reset: true });
    if (props.volumeDb !== undefined || props.pan !== undefined) run({ type: 'updateTrack', id, props });
    return id;
  };
  // A region from bar a to bar b, its notes built bar by bar from the chord index.
  const region = (id: number, name: string, a: number, b: number, notes: (chord: number, at: number) => NoteInput[], extra: { swing?: number } = {}) => {
    const all: NoteInput[] = [];
    for (let k = a; k < b; k++) all.push(...notes(k % 4, (k - a) * bar));
    return run({ type: 'addRegion', trackId: id, region: { name, start: a * bar, length: (b - a) * bar, notes: all, ...(extra.swing ? { quantize: { grid: 0.25, strength: 0, swing: extra.swing } } : {}) } });
  };
  // A looping one-bar drum pattern.
  const pattern = (id: number, name: string, a: number, b: number, notes: NoteInput[]) =>
    run({ type: 'addRegion', trackId: id, region: { name, start: a * bar, length: (b - a) * bar, loopLength: bar, notes, quantize: { grid: 0.25, strength: 0, swing: 0.2 } } });

  // ---- tracks -----------------------------------------------------------------
  const keys = track(pick('E.PIANO 1'), 'E-piano', preset('E-piano chorus (study)'), { volumeDb: -5 });
  const pad = track(pick('SYN PAD 3'), 'Pad', { ...preset('Wide pad'), 'filter.on': 1, 'filter.type': 0, 'filter.cutoff': 900, 'filter.resonance': 0.25 }, { volumeDb: -9 });
  const bass = track(pick('SYN BASS1'), 'Bass', preset('Warm bass'), { volumeDb: -6 });
  const lead = track(pick('SYN LEAD 1'), 'Lead', preset('Lead with echo'), { volumeDb: -11, pan: 0.12 });
  const bells = track(pick('VIBE 1'), 'Bells', { reverb: 0.4, 'eq.on': 1, 'eq.lowcut': 300 }, { volumeDb: -14, pan: -0.35 });
  const drums = track(drumSound, 'Drums', preset('Punchy drums'), { volumeDb: -4 }, 'drums');
  run({ type: 'setDrum', id: drums, values: { '0.2': 96, '10.2': 30 } });   // longer kick, tighter hats
  run({ type: 'setMaster', values: { 'reverb.decay': 0.7, 'reverb.size': 0.9, 'master.gain': 5 } });

  // ---- parts ------------------------------------------------------------------
  const comp = (c: number, at: number): NoteInput[] => [
    ...epChords[c].map(p => ({ pitch: p, start: at, length: 1.4, velocity: 78 })),
    ...epChords[c].slice(1).map(p => ({ pitch: p, start: at + 1.5, length: 0.45, velocity: 60 })),
    ...epChords[c].map(p => ({ pitch: p, start: at + 2.5, length: 1.4, velocity: 70 })),
  ];
  region(keys, 'Comping', 0, 20, comp);
  region(keys, 'Comping', 24, 32, comp);
  region(keys, 'End', 32, 33, (_, at) => epChords[0].map(p => ({ pitch: p, start: at, length: 4, velocity: 80 })));

  const held = (c: number, at: number): NoteInput[] => padChords[c].map(p => ({ pitch: p, start: at, length: 4, velocity: 72 }));
  region(pad, 'Chords', 0, 32, held);
  region(pad, 'End', 32, 33, (_, at) => padChords[0].map(p => ({ pitch: p, start: at, length: 4, velocity: 72 })));

  const line = (c: number, at: number): NoteInput[] => [[0, 0], [0.75, 0], [1.5, 12], [2, 0], [2.75, 0], [3.5, 12]]
    .map(([t, up], i) => ({ pitch: roots[c] + up, start: at + t, length: 0.4, velocity: i % 3 === 0 ? 100 : 82 }));
  region(bass, 'Bass', 4, 20, line, { swing: 0.2 });
  region(bass, 'Bass', 24, 32, line, { swing: 0.2 });
  region(bass, 'End', 32, 33, (_, at) => [{ pitch: roots[0], start: at, length: 3, velocity: 100 }]);

  const tune = (_: number, at: number): NoteInput[] =>
    melody[Math.round(at / bar) % 8].map(([pitch, t, length]) => ({ pitch, start: at + t, length: length * 0.95, velocity: 88 + (t === 0 ? 8 : 0) }));
  region(lead, 'Melody', 12, 20, tune);
  region(lead, 'Melody', 24, 32, tune);

  const arp = (c: number, at: number): NoteInput[] =>
    Array.from({ length: 8 }, (_, i) => ({ pitch: arps[c][[0, 1, 2, 3, 2, 1, 2, 3][i]], start: at + i * 0.5, length: 0.45, velocity: i % 2 ? 54 : 68 }));
  region(bells, 'Arpeggio', 20, 32, arp, { swing: 0.2 });

  // Drums: each section opens with a crash and closes with a fill.
  const section = (a: number, b: number) => {
    region(drums, 'Crash', a, a + 1, () => [hit(CRASH, 0, 110), ...beat]);
    pattern(drums, 'Beat', a + 1, b - 1, beat);
    region(drums, 'Fill', b - 1, b, () => fill);
  };
  section(4, 12);
  section(12, 20);
  pattern(drums, 'Break', 20, 23, breakBeat);
  region(drums, 'Fill', 23, 24, () => fill);
  section(24, 32);
  region(drums, 'End', 32, 33, () => [hit(CRASH, 0, 120), hit(KICK, 0, 120)]);

  // ---- automation -----------------------------------------------------------------
  // The pad opens up through the Lift, closes for the Break, opens fully at the end.
  run({ type: 'setAutomation', id: pad, param: 'filter.cutoff', points: [
    { beat: 0, value: 700 }, { beat: 12 * bar, value: 900 }, { beat: 20 * bar - 1, value: 7000 },
    { beat: 20 * bar, value: 1100 }, { beat: 24 * bar, value: 1600 }, { beat: 32 * bar, value: 9000 },
  ] });
  // The lead's echo swells into the Break, then settles.
  run({ type: 'setAutomation', id: lead, param: 'delay.feedback', points: [
    { beat: 18 * bar, value: 0.35 }, { beat: 20 * bar, value: 0.65 }, { beat: 22 * bar, value: 0.35 },
  ] });
  // The e-piano drops back for the Break.
  run({ type: 'setAutomation', id: keys, param: 'volume', points: [
    { beat: 19 * bar, value: -5 }, { beat: 20 * bar, value: -11 }, { beat: 23.5 * bar, value: -11 }, { beat: 24 * bar, value: -5 },
  ] });

  return { ...song, view: { ...song.view, zoom: 22, panel: 'mixer', selectedTrack: keys } };
}

export const demoLength = 33 * bar;   // beats, with the last chord ringing
