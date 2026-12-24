// The piano roll's tools, capture, and what a track sends to a MIDI output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arpeggiate, arpWays, buildChords, builtInGrooves, chordsOf, grooveFrom, humanize, invert, legato, progressionNotes, progressions, scaleChord, strum,
} from '../src/song/tools.ts';
import { Capture } from '../src/capture.ts';
import { midiBytes } from '../src/midi.ts';
import { grooved, newSong, type Note } from '../src/song/model.ts';
import { cleanGroove } from '../src/song/commands.ts';
import { nameChord } from '../src/song/analysis.ts';
import { thinLane } from '../src/song/curve.ts';
import { oneRegion, run } from './helpers.ts';

const near = (a: number, b: number, what = '', eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${what} ${a} is not ${b}`);
let ids = 1;
const note = (pitch: number, start: number, length = 1, velocity = 100): Note => ({ id: ids++, pitch, start, length, velocity });
const chord = (start: number, length = 1, ...pitches: number[]) => pitches.map(p => note(p, start, length));

test('humanize: strays no further than told, the same for the same seed', () => {
  const notes = Array.from({ length: 200 }, (_, i) => note(60, i));
  const a = humanize(notes, 0.05, 0.2, 7);
  assert.deepEqual(a, humanize(notes, 0.05, 0.2, 7));
  assert.notDeepEqual(a, humanize(notes, 0.05, 0.2, 8));
  a.forEach((c, i) => { assert.ok(Math.abs(c.start! - i) <= 0.05 && c.start! >= 0); assert.ok(c.velocity! >= 80 && c.velocity! <= 120); });
  assert.ok(new Set(a.map(c => c.velocity)).size > 10);
});

test('strum: spreads each chord, and its notes end where they did', () => {
  const notes = [...chord(0, 2, 60, 64, 67), note(72, 4), ...chord(8, 2, 60, 64, 67)];
  const both = strum(notes, 0.2, 'both');
  assert.equal(both.length, 6, 'a single note is left alone');
  assert.deepEqual(both.slice(0, 3).map(c => +c.start!.toFixed(3)), [0, 0.1, 0.2]);
  assert.equal(both[3].id, notes[6].id, 'the second goes the other way');
  for (const c of both.slice(0, 3)) near(c.start! + c.length!, 2);
});

test('legato: up to the next chord, the last to the end', () => {
  const notes = [...chord(0, 0.5, 60, 64), note(62, 2, 0.25), note(65, 3, 0.25)];
  assert.deepEqual(legato(notes, 0, 4).map(c => c.length), [2, 2, 1, 1]);
  assert.deepEqual(legato(notes, 0.25, 4).map(c => c.length), [1.75, 1.75, 0.75, 1]);
});

test('arpeggiate: runs over held chords, starting again at each', () => {
  const notes = [...chord(0, 1, 60, 64, 67), ...chord(1, 1, 62, 65, 69)];
  const run = (way: typeof arpWays[number], octaves = 1) => arpeggiate(notes, { rate: 0.25, way, octaves, gate: 1, seed: 3 }).add.map(n => n.pitch);
  assert.deepEqual(run('up'), [60, 64, 67, 60, 62, 65, 69, 62]);
  assert.deepEqual(run('down'), [67, 64, 60, 67, 69, 65, 62, 69]);
  assert.deepEqual(run('up and down').slice(0, 4), [60, 64, 67, 64]);
  assert.deepEqual(run('up', 2).slice(0, 4), [60, 64, 67, 72]);
  assert.equal(run('random').length, 8);
  const gap = arpeggiate([note(60, 0, 0.5), note(60, 2, 0.5)], { rate: 0.25, way: 'up', octaves: 1, gate: 0.5 });
  assert.deepEqual(gap.add.map(n => n.start), [0, 0.25, 2, 2.25], 'silence stays silent');
  assert.equal(arpeggiate([], { rate: 0.25, way: 'up', octaves: 1, gate: 1 }).add.length, 0);
});

test('chords: from the scale, turned over, and named back', () => {
  const major = [0, 2, 4, 5, 7, 9, 11];
  assert.deepEqual(scaleChord(62, 0, major), [62, 65, 69]);
  assert.deepEqual(scaleChord(71, 0, major, 4), [71, 74, 77, 81]);
  assert.deepEqual(invert([60, 64, 67], 1), [64, 67, 72]);
  assert.deepEqual(invert([60, 64, 67], -1), [55, 60, 64]);
  const { add, remove } = buildChords([note(60, 0), note(67, 1)], p => scaleChord(p, 0, major));
  assert.equal(remove.length, 2);
  assert.deepEqual(add.map(n => n.pitch), [60, 64, 67, 67, 71, 74]);
  for (const p of progressions) {
    const notes = progressionNotes({ root: 9, minor: p.minor, degrees: p.degrees, size: 3, each: 4, start: 0, end: 4 * p.degrees.length, centre: 62, bass: false, velocity: 90 });
    const chords = chordsOf(notes);
    assert.equal(chords.length, p.degrees.length, p.name);
    chords.forEach(c => { const mid = c.reduce((s, n) => s + n.pitch, 0) / 3; assert.ok(Math.abs(mid - 62) < 7, `${p.name}: ${mid}`); });
  }
  const weight = new Array(12).fill(0);
  for (const n of progressionNotes({ root: 9, minor: true, degrees: [1], size: 3, each: 4, start: 0, end: 4, centre: 62, bass: false, velocity: 90 })) weight[n.pitch % 12] = 1;
  assert.match(nameChord(weight, null), /^Am/);
});

test('grooves: taken from hits, filled between them, and put back', () => {
  // Off-beats late by 0.05, and quieter.
  const hits = [0, 1, 2, 3].flatMap(b => [{ beat: b, velocity: 110 }, { beat: b + 0.55, velocity: 70 }]);
  const g = grooveFrom('mine', hits)!;
  assert.equal(g.timing.length, 16);
  near(g.timing[2], 0.05);
  near(g.timing[1], 0.025, 'between its neighbours', 1e-3);
  assert.ok(g.velocity[0] > 1.1 && g.velocity[2] < 0.9);
  near(grooved(0.5, g, 1), 0.55);
  near(grooved(0.5, g, 0.5), 0.525);
  assert.equal(grooveFrom('one', [{ beat: 0, velocity: 100 }]), null);
  for (const b of builtInGrooves) assert.deepEqual(cleanGroove(b), b, `${b.name} is not changed by being used`);
});

test('chance and repeats: kept on notes, dropped at their usual values', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const id = song.tracks[0].regions[0].notes[0].id;
  let s = run(song, { type: 'updateNotes', regionId, changes: [{ id, chance: 0.5, ratchet: 3 }] });
  assert.equal(s.tracks[0].regions[0].notes[0].chance, 0.5);
  s = run(s, { type: 'updateNotes', regionId, changes: [{ id, chance: 1, ratchet: 1 }] });
  assert.deepEqual(s, song);
});

test('capture: the last phrase, on the bar of the playhead', () => {
  const c = new Capture(), song = { ...newSong(), tempo: 120 };
  assert.equal(c.region(song, 0, 0), null);
  c.noteDown(1, 50, 90, 0, null); c.noteUp(1, 50, 400);              // an older idea
  c.noteDown(1, 60, 90, 10000, null); c.noteUp(1, 60, 10500);
  c.control(1, 'sustain', 127, 10250, );
  c.noteDown(1, 64, 80, 11000, null);                                // still held
  const r = c.region(song, 9, 11500)!;
  assert.equal(r.start, 8);
  assert.equal(r.length, 4);
  assert.deepEqual(r.notes.map(n => [n.pitch, +n.start.toFixed(4), +n.length.toFixed(4)]), [[60, 0, 1], [64, 2, 1]]);
  assert.equal(r.controls[0].beat, 0.5);
  c.noteDown(2, 70, 90, 12000, null);
  assert.equal(c.phrase(12100).notes.length, 1, 'another track starts afresh');
});

test('capture: played along with the song, it goes where it was heard', () => {
  const c = new Capture(), song = { ...newSong(), tempo: 60 };
  c.noteDown(1, 60, 90, 5000, 17.5); c.noteUp(1, 60, 6000);
  const r = c.region(song, 40, 7000)!;
  assert.equal(r.start, 16);
  near(r.notes[0].start, 1.5);
  near(r.notes[0].length, 1);
});

test('MIDI output: the bytes of each event', () => {
  assert.deepEqual(midiBytes('on', 1, 60, 0), [0x90, 60, 1]);        // velocity 0 would be a note off
  assert.deepEqual(midiBytes('off', 16, 60, 0), [0x8f, 60, 64]);
  assert.deepEqual(midiBytes('sustain', 2, 127, 0), [0xb1, 64, 127]);
  assert.deepEqual(midiBytes('bend', 1, 0, 0), [0xe0, 0, 64]);
  assert.deepEqual(midiBytes('bend', 1, 8191, 0), [0xe0, 127, 127]);
  assert.deepEqual(midiBytes('bend', 1, -8192, 0), [0xe0, 0, 0]);
});

test('recorded automation: thinned to what can be told apart', () => {
  const line = Array.from({ length: 101 }, (_, i) => ({ beat: i / 10, value: i / 100 }));
  assert.equal(thinLane(line, v => v, 0.006).length, 2);
  const bump = line.map((p, i) => i === 50 ? { ...p, value: 0.9 } : p);
  assert.deepEqual(thinLane(bump, v => v, 0.006).map(p => p.beat), [0, 4.9, 5, 5.1, 10]);
  assert.equal(thinLane([], v => v, 0.006).length, 0);
});
