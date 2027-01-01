// 0.5's song model: the tempo map and time signatures, bent automation,
// sections and time edits, linked regions, and automation that follows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, regionNotesInSong, type Command } from '../src/song/commands.ts';
import { describe as label, History } from '../src/song/history.ts';
import { barAt, barCeil, barNumber, barsBetween, barStart, beatAtSeconds, secondsAt, secondsBetween, tempoAt } from '../src/song/tempo.ts';
import { cutLane, lanePoints, laneValue, tidyLane } from '../src/song/curve.ts';
import { audioSound, findRegion, findTrack, newSong, parseSong, playedVelocity, quantized, serializeSong, type Song } from '../src/song/model.ts';
import { AppState } from '../src/ui/state.ts';
import { oneRegion, run, sound } from './helpers.ts';

const near = (a: number, b: number, what = '', eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${what} ${a} is not ${b}`);
const timed = (tempo: number, points: { beat: number; bpm: number; glide?: boolean }[]) => run({ ...newSong(), tempo }, { type: 'setTempoMap', points });
const lane = (song: Song, id: number | null, param: string) => (id === null ? song.automation! : findTrack(song, id)!.automation).find(l => l.param === param)!.points;
const at = (song: Song, id: number, param: string, beat: number) => laneValue(lanePoints(lane(song, id, param)), beat);

test('tempo map: jumps and glides turn beats into seconds and back', () => {
  const song = timed(120, [{ beat: 8, bpm: 60 }, { beat: 16, bpm: 120, glide: true }]);
  near(secondsAt(song, 8), 4);
  near(secondsAt(song, 9), 4 + 8 * Math.log(67.5 / 60), 'a beat into the glide');
  near(tempoAt(song, 12), 90);
  near(secondsAt(song, 16), 4 + 8 * Math.log(2), 'a glide from 60 to 120 over 8 beats');
  near(secondsAt(song, 20) - secondsAt(song, 16), 2);
  for (const b of [0, 3.7, 8, 11.2, 16, 40]) near(beatAtSeconds(song, secondsAt(song, b)), b, 'there and back');
  near(secondsBetween(song, 4, 20), secondsAt(song, 20) - secondsAt(song, 4));
});

test('tempo map: cleaned as it is set', () => {
  const song = timed(120, [{ beat: 0, bpm: 100 }, { beat: 8, bpm: 999 }, { beat: 4, bpm: 90 }, { beat: 4, bpm: 80 }, { beat: 12, bpm: 140, glide: true }, { beat: 12, bpm: 70 }]);
  assert.equal(song.tempo, 100);
  assert.deepEqual(song.tempoMap, [{ beat: 4, bpm: 80 }, { beat: 8, bpm: 300 }, { beat: 12, bpm: 140, glide: true }, { beat: 12, bpm: 70 }]);
  assert.equal(run(song, { type: 'setTempoMap', points: [] }).tempoMap, undefined);
  assert.deepEqual(parseSong(serializeSong(song)).tempoMap, song.tempoMap);
});

test('time signatures: bars of different lengths, numbered in a row', () => {
  let song = run(newSong(), { type: 'setSignature', beat: 8, timeSignature: [3, 4] }, { type: 'setSignature', beat: 14, timeSignature: [6, 8] });
  assert.deepEqual([...barsBetween(song, 0, 20)].map(b => [b.index, b.start, b.length]), [[0, 0, 4], [1, 4, 4], [2, 8, 3], [3, 11, 3], [4, 14, 3], [5, 17, 3]]);
  assert.equal(barAt(song, 14).count, 0.5);
  assert.equal(barCeil(song, 9), 11);
  near(barNumber(song, 9.5), 2.5);
  near(barStart(song, 2.5), 9.5);
  // A change lands on a bar line; taking it out, or making it the same as before, removes it.
  song = run(newSong(), { type: 'setSignature', beat: 9, timeSignature: [3, 4] });
  assert.equal(song.signatures![0].beat, 8);
  assert.equal(run(song, { type: 'setSignature', beat: 8, timeSignature: null }).signatures, undefined);
  assert.equal(run(song, { type: 'setSignature', beat: 8, timeSignature: [4, 4] }).signatures, undefined);
  assert.deepEqual(run(song, { type: 'setSignature', beat: 0, timeSignature: [5, 4] }).timeSignature, [5, 4]);
});

test('bent automation: cut anywhere it plays the same', () => {
  const points = [{ beat: 0, value: 0, curve: 0.8 }, { beat: 8, value: 10, curve: -0.5 }, { beat: 16, value: 2 }, { beat: 16, value: 7 }, { beat: 20, value: 7 }];
  const flat = lanePoints(points);
  assert.ok(laneValue(flat, 4) < 2, 'slow at first');
  for (const [from, to] of [[3, 12], [0, 16], [8, 18], [15, 19], [1, 2]]) {
    const cut = lanePoints(cutLane(points, from, to));
    for (let b = from; b < to; b += 0.37) near(laneValue(cut, b), laneValue(flat, b), `${from}-${to} at ${b}`);
  }
  assert.equal(laneValue(flat, 16), 7, 'the later of two at a beat');
  assert.deepEqual(tidyLane([{ beat: 0, value: 1 }, { beat: 4, value: 2 }, { beat: 8, value: 3 }]).length, 2);
});

// Four bars: A (0-8) with a note a beat, B (8-16) with one long note, on two tracks.
function twoSections() {
  let song = newSong();
  const step = (c: Command) => { const r = apply(song, c); song = r.song; return r.created!; };
  const t1 = step({ type: 'addTrack', sound }), t2 = step({ type: 'addTrack', sound });
  const a = step({ type: 'addRegion', trackId: t1, region: { start: 0, length: 8, loopLength: 4, notes: [{ pitch: 60, start: 0, length: 1, velocity: 100 }] } });
  const b = step({ type: 'addRegion', trackId: t1, region: { start: 8, length: 8, notes: [{ pitch: 62, start: 0, length: 8, velocity: 100 }] } });
  const whole = step({ type: 'addRegion', trackId: t2, region: { start: 0, length: 16, loopLength: 4, notes: [{ pitch: 40, start: 0, length: 1, velocity: 90 }] } });
  const A = step({ type: 'addSection', start: 0, length: 8, name: 'A' }), B = step({ type: 'addSection', start: 8, length: 8, name: 'B', color: '#ff8800' });
  step({ type: 'setAutomation', id: t1, param: 'pan', points: [{ beat: 0, value: -1 }, { beat: 8, value: 1 }, { beat: 8, value: 0 }, { beat: 16, value: 0.5 }] });
  step({ type: 'addMarker', beat: 9, name: 'drop' });
  return { song, t1, t2, a, b, whole, A, B };
}
const heard = (song: Song) => song.tracks.map(t => t.regions.flatMap(regionNotesInSong).map(n => [n.note.pitch, n.start, n.end - n.start].join(':')).sort());

test('sections: moving one takes its notes, automation, markers and tempo along', () => {
  const { song: base, t1, a, B } = twoSections();
  const song = run(base, { type: 'setTempoMap', points: [{ beat: 8, bpm: 90 }, { beat: 16, bpm: 150, glide: true }] }, { type: 'setSignature', beat: 8, timeSignature: [2, 4] });
  const next = run(song, { type: 'moveSection', id: B, to: 0 });
  assert.deepEqual(next.sections!.map(s => [s.name, s.start, s.length]), [['B', 0, 8], ['A', 8, 8]]);
  assert.equal(findRegion(next, a)!.region.start, 8);
  assert.deepEqual(heard(next)[0], ['60:12:1', '60:8:1', '62:0:8'].sort());
  assert.equal(heard(next)[1].length, 4);
  assert.equal(next.markers[0].beat, 1);
  for (const x of [0.5, 3, 7.9]) { near(at(next, t1, 'pan', x), at(song, t1, 'pan', x + 8)); near(at(next, t1, 'pan', x + 8), at(song, t1, 'pan', x)); near(tempoAt(next, x), tempoAt(song, x + 8)); near(tempoAt(next, x + 8), tempoAt(song, x)); }
  assert.deepEqual(next.timeSignature, [2, 4]);
  assert.deepEqual(next.signatures, [{ beat: 8, timeSignature: [4, 4] }, { beat: 16, timeSignature: [2, 4] }]);
  near(tempoAt(next, 30), 150);
  // And back again is the song as it was.
  const back = run(next, { type: 'moveSection', id: B, to: 16 });
  assert.deepEqual(heard(back), heard(song));
  for (const x of [0.5, 7, 9, 15, 20]) { near(at(back, t1, 'pan', x), at(song, t1, 'pan', x)); near(tempoAt(back, x), tempoAt(song, x)); }
});

test('sections: a copy after it, linked or not', () => {
  const { song, t1, A } = twoSections();
  const plain = apply(song, { type: 'copySection', id: A });
  assert.deepEqual(plain.song.sections!.map(s => [s.name, s.start]), [['A', 0], ['A', 8], ['B', 16]]);
  assert.equal(plain.song.sections![1].id, plain.created);
  assert.deepEqual(heard(plain.song)[0], ['60:0:1', '60:4:1', '60:8:1', '60:12:1', '62:16:8'].sort());
  assert.ok(plain.song.tracks.every(t => t.regions.every(r => r.link === undefined)));
  near(at(plain.song, t1, 'pan', 12), 0);
  const ids = plain.song.tracks.flatMap(t => t.regions.flatMap(r => [r.id, ...r.notes.map(n => n.id)]));
  assert.equal(new Set(ids).size, ids.length, 'every id once');

  const linked = run(song, { type: 'copySection', id: A, linked: true });
  const [first, second] = findTrack(linked, t1)!.regions;
  assert.ok(first.link !== undefined && first.link === second.link);
  const edited = run(linked, { type: 'addNotes', regionId: second.id, notes: [{ pitch: 67, start: 2, length: 1, velocity: 80 }] });
  assert.equal(findRegion(edited, first.id)!.region.notes.length, 2);
  assert.equal(parseSong(serializeSong(edited)).nextId, edited.nextId);
});

test('sections: they never overlap, and go alone or with their music', () => {
  const { song, A, B } = twoSections();
  assert.throws(() => run(song, { type: 'addSection', start: 4, length: 4 }));
  assert.equal(run(song, { type: 'updateSection', id: A, props: { length: 20 } }).sections![0].length, 8);
  assert.equal(heard(run(song, { type: 'removeSection', id: B }))[0].length, 3);
  const cut = run(song, { type: 'removeSection', id: A, contents: true });
  assert.deepEqual(heard(cut)[0], ['62:0:8']);
  assert.deepEqual(cut.sections!.map(s => [s.name, s.start, s.color]), [['B', 0, '#ff8800']]);
});

test('time put in and cut out: everything after moves, a section around it stays one', () => {
  const { song, t1, A } = twoSections();
  const wide = run(song, { type: 'insertTime', at: 4, length: 4 });
  assert.deepEqual(heard(wide)[0], ['60:0:1', '60:8:1', '62:12:8'].sort());
  assert.deepEqual(wide.sections!.map(s => [s.id === A, s.start, s.length]), [[true, 0, 12], [false, 12, 8]]);
  near(at(wide, t1, 'pan', 6), at(song, t1, 'pan', 4 - 1e-9));
  const back = run(wide, { type: 'removeTime', from: 4, to: 8 });
  assert.deepEqual(heard(back), heard(song));
  assert.deepEqual(back.sections, song.sections);
});

test('regions: linked copies change together until unlinked', () => {
  const { song, trackId, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const made = apply(song, { type: 'copyRegions', copies: [{ id: regionId, start: 4 }, { id: regionId, start: 8 }], linked: true });
  const [one, two] = [made.created!, made.created! + 1];
  let next = run(made.song, { type: 'updateRegion', id: two, props: { quantize: { grid: 0.5 } } }, { type: 'setControls', regionId: one, kind: 'mod', from: 0, to: 4, points: [{ beat: 1, value: 50 }] });
  assert.deepEqual(findTrack(next, trackId)!.regions.map(r => [r.quantize.grid, r.controls.length]), [[0.5, 1], [0.5, 1], [0.5, 1]]);
  next = run(next, { type: 'unlinkRegions', ids: [two] }, { type: 'addNotes', regionId: two, notes: [{ pitch: 64, start: 1, length: 1, velocity: 90 }] });
  assert.deepEqual(findTrack(next, trackId)!.regions.map(r => r.notes.length), [1, 1, 2]);
  // The last of a pair has nothing to be linked with.
  next = run(next, { type: 'removeRegions', ids: [one] });
  assert.equal(findRegion(next, regionId)!.region.link, undefined);
});

test('regions: automation follows when asked, and outside nothing changes', () => {
  const { song: base, trackId, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const other = apply(base, { type: 'addTrack', sound });
  const song = run(other.song, { type: 'updateRegion', id: regionId, props: { start: 4 } },
    { type: 'setAutomation', id: trackId, param: 'volume', points: [{ beat: 0, value: -10 }, { beat: 4, value: -10 }, { beat: 6, value: 0, curve: 0.5 }, { beat: 8, value: -20 }] },
    { type: 'setAutomation', id: trackId, param: 'pan', points: [{ beat: 0, value: 0.3 }] });
  const still = run(song, { type: 'moveRegions', moves: [{ id: regionId, start: 12 }] });
  assert.deepEqual(lane(still, trackId, 'volume'), lane(song, trackId, 'volume'));
  const moved = run(song, { type: 'moveRegions', moves: [{ id: regionId, start: 12 }], automation: true });
  for (const b of [12.5, 14, 15]) near(at(moved, trackId, 'volume', b), at(song, trackId, 'volume', b - 8));
  for (const b of [0, 3.9, 8.1, 11.9]) near(at(moved, trackId, 'volume', b), at(song, trackId, 'volume', b));
  near(at(moved, trackId, 'volume', 20), -20);
  const across = run(song, { type: 'copyRegions', copies: [{ id: regionId, start: 0, trackId: other.created! }], automation: true });
  near(at(across, other.created!, 'volume', 2), 0);
  assert.deepEqual(lane(across, trackId, 'volume'), lane(song, trackId, 'volume'));
  assert.equal(findTrack(across, other.created!)!.automation.length, 1, 'the level pan has nothing to take along');
});

test('regions: merged ones sound the same', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0.1, length: 1 }, { pitch: 64, start: 1.3, length: 0.5 }]);
  const swung = run(song, { type: 'updateRegion', id: regionId, props: { length: 8, quantize: { grid: 0.25, swing: 0.5 } } });
  const before = heard(swung)[0];
  const written = run(swung, { type: 'mergeRegions', ids: [regionId] });
  assert.equal(findRegion(written, regionId)!.region.loopLength, 8);
  assert.equal(findRegion(written, regionId)!.region.quantize.swing, 0.5);
  assert.deepEqual(heard(written)[0], before);
  const mixed = apply(swung, { type: 'addRegion', trackId: swung.tracks[0].id, region: { start: 9, length: 2, notes: [{ pitch: 70, start: 0.3, length: 1, velocity: 80 }] } });
  const merged = run(mixed.song, { type: 'mergeRegions', ids: [regionId, mixed.created!] });
  assert.equal(merged.tracks[0].regions.length, 1);
  assert.deepEqual(heard(merged)[0].map(x => x.split(':').map(n => (+n).toFixed(6))), heard(mixed.song)[0].map(x => x.split(':').map(n => (+n).toFixed(6))));
});

test('notes keep a chance and repeats; a groove moves and shapes them', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0.5, length: 1 }]);
  const note = findRegion(song, regionId)!.region.notes[0];
  let next = run(song, { type: 'updateNotes', regionId, changes: [{ id: note.id, chance: 0.5, ratchet: 3 }] });
  assert.deepEqual([findRegion(next, regionId)!.region.notes[0].chance, findRegion(next, regionId)!.region.notes[0].ratchet], [0.5, 3]);
  next = run(next, { type: 'updateNotes', regionId, changes: [{ id: note.id, chance: 1, ratchet: 1 }] });
  assert.deepEqual(findRegion(next, regionId)!.region.notes[0], note, 'the usual leaves nothing behind');
  const groove = { name: 'Late', step: 0.5, timing: [0, 0.1], velocity: [1, 0.5] };
  next = run(next, { type: 'updateRegion', id: regionId, props: { quantize: { groove } } });
  const q = findRegion(next, regionId)!.region.quantize;
  near(quantized(0.5, q), 0.6); near(quantized(1, q), 1); near(quantized(0.25, q), 0.3);
  assert.equal(playedVelocity({ start: 0.5, velocity: 100 }, q), 50);
  assert.equal(playedVelocity({ start: 0.5, velocity: 100 }, { ...q, grooveAmount: 0.5 }), 75);
  assert.equal(findRegion(run(next, { type: 'updateRegion', id: regionId, props: { quantize: { groove: undefined } } }), regionId)!.region.quantize.groove, undefined);
});

test('automation: the master and instruments have lanes, only where they fit', () => {
  const { song, trackId } = oneRegion([]);
  const next = run(song, { type: 'setAutomation', id: null, param: 'master.gain', points: [{ beat: 0, value: 0 }] }, { type: 'setAutomation', id: trackId, param: 'voice.op1.level', points: [{ beat: 0, value: 200, curve: 5 }] });
  assert.deepEqual(lane(next, null, 'master.gain'), [{ beat: 0, value: 0 }]);
  assert.deepEqual(lane(next, trackId, 'voice.op1.level'), [{ beat: 0, value: 99, curve: 1 }]);
  assert.throws(() => run(song, { type: 'setAutomation', id: trackId, param: 'kit.0.2', points: [] }));
  assert.throws(() => run(song, { type: 'setAutomation', id: trackId, param: 'voice.op9.level', points: [] }));
  assert.ok(run(next, { type: 'setChain', id: trackId, chain: ['eq'] }).tracks[0].automation.length, 'survives a change of effects');
  assert.equal(run(next, { type: 'removeAutomation', id: null, param: 'master.gain' }).automation, undefined);
});

test('colours are checked; every new command has a name for undo', () => {
  const { song, trackId, regionId } = oneRegion([]);
  assert.equal(findTrack(run(song, { type: 'updateTrack', id: trackId, props: { color: '#AABBCC' } }), trackId)!.color, '#aabbcc');
  assert.ok(!('color' in findRegion(run(song, { type: 'updateRegion', id: regionId, props: { color: '#112233' } }, { type: 'updateRegion', id: regionId, props: { color: null } }), regionId)!.region));
  assert.throws(() => run(song, { type: 'updateTrack', id: trackId, props: { color: 'red' } }));
  assert.equal(label({ type: 'copyRegions', copies: [], linked: true }), 'Linked copy');
  const h = new History(song);
  h.do({ type: 'insertTime', at: 0, length: 4 });
  assert.equal(h.undoLabel, 'Insert time');
  h.undo();
  assert.equal(h.song.tracks[0].regions[0].start, 0);
});

test('an audio clip cut in a song that changes tempo carries on where it was', () => {
  let song = run({ ...newSong(), tempo: 120 }, { type: 'setTempoMap', points: [{ beat: 4, bpm: 60 }] });
  const s = apply(song, { type: 'addSample', sample: { name: 'x', file: 'x.wav', frames: 44100 * 20, channels: 1 } });
  const t = apply(s.song, { type: 'addTrack', sound: audioSound, kind: 'audio' });
  const r = apply(t.song, { type: 'addRegion', trackId: t.created!, region: { start: 2, length: 8, audio: { sample: s.created!, offset: 1 } } });
  song = apply(r.song, { type: 'splitRegion', id: r.created!, beat: 6 }).song;
  near(findTrack(song, t.created!)!.regions[1].audio!.offset, 1 + 1 + 2);
});

test('with snap off, a place in the song is exactly where you put it', () => {
  const st = new AppState(new History(newSong()), {} as never, []);
  st.history.setView({ snap: 1 });
  assert.equal(st.snapBeat(5.37), 5);
  assert.equal(st.stepAt(5), 1);
  st.setSnapping(false);
  assert.equal(st.snapBeat(5.37), 5.37);
  assert.equal(st.snapBeat(5.37, true), 5.37);
  assert.equal(st.snapBeat(-1), 0, 'but never before the song');
  assert.ok(st.stepAt(5) < 0.05);
  assert.equal(st.grid, 1, 'the grid you chose is still drawn, and is back when you switch it on');
  st.setSnapping(true);
  assert.equal(st.snapBeat(5.37), 5);
});

test('a song saved with the old grid "Off" opens with snap off, and can be switched on', () => {
  const st = new AppState(new History(newSong()), {} as never, []);
  st.history.setView({ snap: 0 });
  assert.equal(st.snapping, false);
  assert.equal(st.snapBeat(5.37), 5.37);
  st.setSnapping(true);
  assert.equal(st.snapping, true);
  assert.notEqual(st.snapBeat(5.37), 5.37);
});
