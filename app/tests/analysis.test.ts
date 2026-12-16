// What Claude is told about a song's notes: key, chords, clashes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemo } from '../src/song/demo.ts';
import { chordsByBar, detectKey, findClashes, heardNotes, outOfKey, parsePitch, pitchName } from '../src/song/analysis.ts';
import { oneRegion } from './helpers.ts';
import { pick } from './library.ts';

test('note names: C4 is 60, sharps and flats, and back', () => {
  assert.equal(parsePitch('C4'), 60);
  assert.equal(parsePitch('F#3'), 54);
  assert.equal(parsePitch('Bb2'), 46);
  assert.equal(parsePitch('c-1'), 0);
  assert.equal(parsePitch(72), 72);
  assert.equal(parsePitch('61'), 61);
  assert.throws(() => parsePitch('H2'), /not a note/);
  assert.throws(() => parsePitch(200), /0..127/);
  for (let p = 0; p < 128; p++) assert.equal(parsePitch(pitchName(p)), p);
});

test('the demo is in D minor and its chords are Dm Bb F C', () => {
  const song = buildDemo(pick);
  const key = detectKey(heardNotes(song))!;
  assert.equal(key.name, 'D minor');
  const chords = chordsByBar(song);
  assert.deepEqual(chords.slice(4, 8), ['Dm', 'Bb', 'F', 'C']);
  assert.deepEqual(outOfKey(song, key), []);
});

test('a minor second held together is a clash; a passing one is not', () => {
  const { song } = oneRegion([
    { pitch: 60, start: 0, length: 2 }, { pitch: 61, start: 0, length: 2 },     // held: a clash
    { pitch: 64, start: 2, length: 2 }, { pitch: 65, start: 3.75, length: 0.25 }, // brief: not
  ]);
  const c = findClashes(song);
  assert.equal(c.count, 1);
  assert.equal(c.clashes[0].interval, 'minor 2nd');
  assert.equal(c.clashes[0].bar, '1.1');
});
