// MIDI files: what goes out comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemo } from '../src/song/demo.ts';
import { addMidi, exportMidi, importMidi } from '../src/song/midi.ts';
import { compileSong, noteStride } from '../src/audio/compile.ts';
import { History } from '../src/song/history.ts';
import { drumSound, newSong } from '../src/song/model.ts';
import { pick } from './library.ts';

test('a song written as MIDI reads back with the same notes, tempo and markers', () => {
  const song = buildDemo(pick);
  const file = importMidi(exportMidi(song));
  assert.equal(file.tempo, song.tempo);
  assert.deepEqual(file.timeSignature, song.timeSignature);
  assert.deepEqual(file.markers.map(m => m.name), song.markers.map(m => m.name));
  assert.equal(file.parts.length, song.tracks.length);
  const heard = compileSong(song, id => song.tracks.findIndex(t => t.id === id));
  song.tracks.forEach((t, slot) => {
    const part = file.parts[slot];
    assert.equal(part.name, t.name);
    assert.equal(part.channel === 9, t.kind === 'drums');
    const expected: number[][] = [];
    for (let i = 0; i < heard.notes.length; i += noteStride) if (heard.notes[i + 2] === slot) expected.push([heard.notes[i], heard.notes[i + 3]]);
    assert.equal(part.notes.length, expected.length, t.name);
    expected.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    part.notes.forEach((n, i) => {
      assert.ok(Math.abs(n.start - expected[i][0]) <= 0.5 / 480 + 1e-9, `${t.name} note ${i}`);
      assert.equal(n.pitch, expected[i][1]);
    });
  });
});

test('importing adds tracks and regions as one undo step', () => {
  const song = buildDemo(pick);
  const file = importMidi(exportMidi(song));
  const h = new History(newSong());
  h.begin('Import MIDI');
  const ids = addMidi(c => h.do(c), () => h.song, file, () => pick('E.PIANO 1'), drumSound);
  h.commit();
  assert.equal(ids.length, 6);
  assert.equal(h.song.tempo, 104);
  assert.equal(h.song.tracks.filter(t => t.kind === 'drums').length, 1);
  assert.ok(h.song.tracks.every(t => t.regions.length === 1 && t.regions[0].notes.length > 0));
  h.undo();
  assert.equal(h.song.tracks.length, 0);
});

test('MIDI export of a range keeps only those beats, starting at 0, notes cut at its edges', () => {
  let song = newSong();
  const h = new History(song);
  const id = h.do({ type: 'addTrack', sound: pick('PIANO 1'), name: 'Keys' })!;
  h.do({ type: 'addRegion', trackId: id, region: { start: 0, length: 16, notes: [
    { pitch: 60, start: 0, length: 1, velocity: 100 },     // before the range
    { pitch: 62, start: 3, length: 2, velocity: 100 },     // crosses its start (beat 4)
    { pitch: 64, start: 6, length: 1, velocity: 100 },     // inside
    { pitch: 65, start: 7, length: 3, velocity: 100 },     // crosses its end (beat 8)
    { pitch: 67, start: 12, length: 1, velocity: 100 },    // after
  ] } });
  h.do({ type: 'addMarker', beat: 0, name: 'Start' });
  h.do({ type: 'addMarker', beat: 4, name: 'Here' });
  song = h.song;
  const whole = importMidi(exportMidi(song));
  assert.equal(whole.parts.at(-1)!.notes.length, 5);
  const part = importMidi(exportMidi(song, { start: 4, end: 8 }));
  const notes = part.parts.at(-1)!.notes.map(n => [n.pitch, n.start, n.length]);
  assert.deepEqual(notes, [[62, 0, 1], [64, 2, 1], [65, 3, 1]]);
  assert.deepEqual(part.markers.map(m => [m.name, m.beat]), [['Here', 0]]);
});
