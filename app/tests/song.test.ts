import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, expandLoop } from '../src/song/commands.ts';
import { History } from '../src/song/history.ts';
import { DamagedSong, findRegion, newSong, parseSong, serializeSong } from '../src/song/model.ts';
import { compileSong } from '../src/audio/compile.ts';
import { oneRegion, run, sound } from './helpers.ts';

test('commands never change the song they are given', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const before = serializeSong(song);
  apply(song, { type: 'addNotes', regionId, notes: [{ pitch: 64, start: 1, length: 1, velocity: 90 }] });
  apply(song, { type: 'updateNotes', regionId, changes: [{ id: findRegion(song, regionId)!.region.notes[0].id, pitch: 62 }] });
  assert.equal(serializeSong(song), before);
});

test('ids are unique and come from the song', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }, { pitch: 62, start: 1, length: 1 }]);
  const next = run(song, { type: 'addNotes', regionId, notes: [{ pitch: 64, start: 2, length: 1, velocity: 90 }] });
  const ids = [...next.tracks.map(t => t.id), ...next.tracks[0].regions.map(r => r.id), ...findRegion(next, regionId)!.region.notes.map(n => n.id)];
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => id < next.nextId));
});

test('values are kept in range', () => {
  const { song, regionId, trackId } = oneRegion([]);
  const next = run(song,
    { type: 'addNotes', regionId, notes: [{ pitch: 200, start: 0, length: -3, velocity: 0 }] },
    { type: 'updateTrack', id: trackId, props: { volumeDb: 40, pan: -9 } },
    { type: 'setSong', tempo: 1000 });
  const n = findRegion(next, regionId)!.region.notes[0];
  assert.equal(n.pitch, 127);
  assert.ok(n.length > 0);
  assert.equal(n.velocity, 1);
  assert.equal(next.tracks[0].volumeDb, 6);
  assert.equal(next.tracks[0].pan, -1);
  assert.equal(next.tempo, 300);
  assert.throws(() => apply(song, { type: 'addNotes', regionId, notes: [{ pitch: NaN, start: 0, length: 1, velocity: 1 }] }));
});

test('splitting keeps every note at the same song time', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }, { pitch: 62, start: 1.5, length: 2 }, { pitch: 64, start: 3, length: 0.5 }]);
  const looped = run(song, { type: 'updateRegion', id: regionId, props: { length: 8 } });  // repeats twice
  const r = apply(looped, { type: 'splitRegion', id: regionId, beat: 6 });
  const [left, right] = r.song.tracks[0].regions;
  const times = (s: typeof r.song) => compileSong(s, () => 0).notes.filter((_, i) => i % 5 === 0);
  // The split cuts the note at beat 5.5 (62, two beats long) at beat 6, nothing else changes.
  assert.deepEqual(times(r.song), times(looped));
  assert.equal(left.length, 6);
  assert.equal(right.start, 6);
  assert.equal(right.length, 2);
  assert.deepEqual(right.notes.map(n => [n.pitch, n.start]), [[64, 1]]);
});

test('a looped region repeats its notes, cut at each pass', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 3, length: 4 }]);
  const looped = run(song, { type: 'updateRegion', id: regionId, props: { length: 10 } });
  const c = compileSong(looped, () => 7);
  // passes at 0, 4, 8 (the last cut at 10): [start, end, slot, pitch, velocity, chance, key]
  assert.deepEqual([...c.notes], [3, 4, 7, 60, 100, 1, 0, 7, 8, 7, 60, 100, 1, 0]);
  assert.equal(expandLoop(findRegion(looped, regionId)!.region).notes.length, 2);
});

test('quantize moves notes by its strength and keeps the played timing', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 1.1, length: 0.5 }]);
  const q = run(song, { type: 'updateRegion', id: regionId, props: { quantize: { grid: 0.5, strength: 0.5 } } });
  assert.ok(Math.abs(compileSong(q, () => 0).notes[0] - 1.05) < 1e-9);
  assert.equal(findRegion(q, regionId)!.region.notes[0].start, 1.1);
});

test('pedal and bend are let go at the end of a region', () => {
  const { song, regionId } = oneRegion([]);
  const s = run(song, { type: 'setControls', regionId, kind: 'sustain', from: 0, to: 4, points: [{ beat: 1, value: 127 }] });
  assert.deepEqual([...compileSong(s, () => 3).controls], [1, 3, 0, 127, 4, 3, 0, 0]);
});

test('drawing controls replaces only the drawn range', () => {
  const { song, regionId } = oneRegion([]);
  const s = run(song,
    { type: 'setControls', regionId, kind: 'mod', from: 0, to: 4, points: [0, 1, 2, 3].map(b => ({ beat: b, value: 10 })) },
    { type: 'setControls', regionId, kind: 'mod', from: 1, to: 3, points: [{ beat: 1.5, value: 99 }] });
  assert.deepEqual(findRegion(s, regionId)!.region.controls.map(c => [c.beat, c.value]), [[0, 10], [1.5, 99], [3, 10]]);
});

test('undo and redo restore exact songs and keep the view', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const h = new History(song);
  h.do({ type: 'addNotes', regionId, notes: [{ pitch: 67, start: 2, length: 1, velocity: 80 }] });
  const after = h.song;
  h.setView({ zoom: 99 });
  h.undo();
  assert.equal(findRegion(h.song, regionId)!.region.notes.length, 1);
  assert.equal(h.song.view.zoom, 99);
  h.redo();
  assert.equal(findRegion(h.song, regionId)!.region.notes.length, 2);
  assert.deepEqual(h.song.tracks, after.tracks);
});

test('merged commands are one undo step', () => {
  const { song, trackId } = oneRegion([]);
  const h = new History(song);
  for (let i = 0; i < 20; i++) h.do({ type: 'setTrackSound', id: trackId, sound: { ...sound, name: `S${i}` } }, 'Change sound', `sound:${trackId}`);
  h.undo();
  assert.equal(h.song.tracks[0].sound.name, 'PIANO 1');
  assert.equal(h.canUndo, false);  // all twenty were one step
});

test('a gesture is one undo step and previews from its start', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const id = findRegion(song, regionId)!.region.notes[0].id;
  const h = new History(song);
  h.begin('Move notes');
  for (let d = 1; d <= 5; d++) h.preview([{ type: 'updateNotes', regionId, changes: [{ id, start: d * 0.25 }] }]);
  h.commit();
  assert.equal(findRegion(h.song, regionId)!.region.notes[0].start, 1.25);
  h.undo();
  assert.equal(findRegion(h.song, regionId)!.region.notes[0].start, 0);
  h.redo();
  assert.equal(h.undoLabel, 'Move notes');
});

test('song.json round-trips exactly', () => {
  const { song } = oneRegion([{ pitch: 60, start: 0.333, length: 1 }]);
  const text = serializeSong(song);
  assert.equal(serializeSong(parseSong(text)), text);
  assert.throws(() => parseSong('{"format":"other"}'));
  // Files missing newer fields still open.
  const old = JSON.parse(text);
  delete old.view;
  delete old.tracks[0].regions[0].quantize;
  const opened = parseSong(JSON.stringify(old));
  assert.equal(opened.view.zoom, newSong().view.zoom);
  assert.deepEqual(opened.tracks[0].regions[0].quantize, { grid: 0, strength: 1, swing: 0 });
});

test('effect settings keep only what differs from the default', () => {
  const { song, trackId } = oneRegion([]);
  let s = run(song, { type: 'setTrackParams', id: trackId, values: { 'chorus.on': 1, 'chorus.rate': 99, 'eq.low': 0, volume: -6 } });
  const t = s.tracks[0];
  assert.deepEqual(t.fx, { 'chorus.on': 1, 'chorus.rate': 5 });   // clamped to the knob's range; eq.low is the default
  assert.equal(t.volumeDb, -6);
  s = run(s, { type: 'setTrackParams', id: trackId, values: { 'chorus.rate': null } });
  assert.deepEqual(s.tracks[0].fx, { 'chorus.on': 1 });
  s = run(s, { type: 'setTrackParams', id: trackId, values: { 'delay.on': 1 }, reset: true });
  assert.deepEqual(s.tracks[0].fx, { 'delay.on': 1 });
  assert.throws(() => run(s, { type: 'setTrackParams', id: trackId, values: { 'nope.on': 1 } }));
});

test('master settings and drum settings', () => {
  const { song } = oneRegion([]);
  let s = run(song, { type: 'setMaster', values: { 'limiter.ceiling': -3, 'reverb.decay': 0.6 } });
  assert.deepEqual(s.master, { 'limiter.ceiling': -3 });
  const d = apply(s, { type: 'addTrack', sound, kind: 'drums', name: 'Drums' });
  s = run(d.song, { type: 'setDrum', id: d.created!, values: { '0.2': 100, '1.0': 300 } });
  assert.deepEqual(s.tracks[1].kit, { '0.2': 100, '1.0': 127 });
  assert.throws(() => run(s, { type: 'setDrum', id: s.tracks[0].id, values: { '0.2': 1 } }), /Not a drum track/);
});

test('a song saved before effects and drums opens with them filled in', () => {
  const { song } = oneRegion([]);
  const old = JSON.parse(serializeSong(song));
  delete old.master;
  for (const t of old.tracks) { delete t.kind; delete t.fx; delete t.kit; delete t.automation; }
  const opened = parseSong(JSON.stringify(old));
  assert.deepEqual(opened.master, {});
  assert.equal(opened.tracks[0].kind, 'instrument');
  assert.deepEqual([opened.tracks[0].fx, opened.tracks[0].kit, opened.tracks[0].automation], [{}, {}, []]);
});
test('duplicating a track copies its automation with everything else', async () => {
  const { duplicateTrack } = await import('../src/song/commands.ts');
  let song = newSong();
  let r = apply(song, { type: 'addTrack', sound, name: 'Lead' }); song = r.song; const id = r.created!;
  song = apply(song, { type: 'updateTrack', id, props: { volumeDb: -7, pan: 0.3 } }).song;
  song = apply(song, { type: 'setTrackParams', id, values: { 'filter.on': 1, 'filter.cutoff': 1200 } }).song;
  song = apply(song, { type: 'setAutomation', id, param: 'filter.cutoff', points: [{ beat: 0, value: 400 }, { beat: 8, value: 6000 }] }).song;
  song = apply(song, { type: 'setAutomation', id, param: 'volume', points: [{ beat: 4, value: -12 }], on: false }).song;
  song = apply(song, { type: 'addRegion', trackId: id, region: { start: 0, length: 4, notes: [{ pitch: 60, start: 0, length: 1, velocity: 90 }] } }).song;
  const t = song.tracks.find(x => x.id === id)!;
  const dup = duplicateTrack(t, song.tracks.indexOf(t) + 1);
  r = apply(song, dup.add); song = r.song;
  for (const cmd of dup.rest(r.created!)) song = apply(song, cmd).song;
  const copy = song.tracks.find(x => x.id === r.created)!;
  assert.equal(copy.name, 'Lead copy');
  assert.deepEqual(copy.automation, t.automation);
  assert.deepEqual(copy.fx, t.fx);
  assert.equal(copy.volumeDb, -7);
  assert.deepEqual(copy.regions.map(x => x.notes.map(n => n.pitch)), [[60]]);
});

test('folders keep their tracks together, and moving tracks in and out works', () => {
  let song = newSong();
  const ids: number[] = [];
  for (const name of ['A', 'B', 'C', 'D', 'E']) { const r = apply(song, { type: 'addTrack', sound, name }); song = r.song; ids.push(r.created!); }
  const names = () => song.tracks.map(t => t.name + (t.folder !== undefined ? '*' : '')).join(' ');
  // B and D into a folder: D gathers up to B.
  let r = apply(song, { type: 'addFolder', name: 'Keys', trackIds: [ids[1], ids[3]] });
  song = r.song;
  const keys = r.created!;
  assert.equal(names(), 'A B* D* C E');
  // A track added below one in the folder joins it.
  song = apply(song, { type: 'addTrack', sound, name: 'F', index: 2 }).song;
  assert.equal(names(), 'A B* F* D* C E');
  // Into the folder from outside: to its end.
  song = apply(song, { type: 'updateTrack', id: ids[4], props: { folder: keys } }).song;
  assert.equal(names(), 'A B* F* D* E* C');
  // Out of it: just below it.
  song = apply(song, { type: 'updateTrack', id: ids[1], props: { folder: null } }).song;
  assert.equal(names(), 'A F* D* E* B C');
  // Moving a member away without leaving the folder snaps it back with the others.
  song = apply(song, { type: 'moveTrack', id: ids[3], index: 5 }).song;
  assert.equal(names(), 'A F* E* D* B C');
  // Ungrouping keeps the tracks where they are; an emptied folder goes.
  const ungrouped = apply(song, { type: 'removeFolder', id: keys }).song;
  assert.equal(ungrouped.tracks.map(t => t.name).join(' '), 'A F E D B C');
  assert.equal(ungrouped.folders.length, 0);
  let emptied = song;
  for (const t of song.tracks.filter(x => x.folder === keys)) emptied = apply(emptied, { type: 'removeTrack', id: t.id }).song;
  assert.equal(emptied.folders.length, 0, 'deleting every track deletes the folder');
  // Saved and loaded, folders come back, and a hand-edited file is tidied.
  const back = parseSong(serializeSong(song));
  assert.deepEqual(back.folders, song.folders);
  const messy = JSON.parse(serializeSong(song));
  messy.tracks.push(messy.tracks.splice(1, 1)[0]);   // a member moved to the end
  messy.tracks[0].folder = 999;                      // a folder that does not exist
  const tidy = parseSong(JSON.stringify(messy));
  assert.equal(tidy.tracks.map(t => t.name + (t.folder !== undefined ? '*' : '')).join(' '), 'A E* D* F* B C', 'F rejoins its folder; A forgets the missing one');
});

test('a damaged song file is refused with a reason, small damage is put right', () => {
  const text = serializeSong(oneRegion([{ pitch: 60, start: 0, length: 1 }]).song);
  const changed = (f: (s: any) => void) => { const s = JSON.parse(text); f(s); return JSON.stringify(s); };
  const damaged = (t: string, why: RegExp) => assert.throws(() => parseSong(t), (e: unknown) => e instanceof DamagedSong && why.test(e.message));
  damaged('', /empty/);
  damaged('\0\0\0\0', /garbled/);
  damaged(text.slice(0, text.length / 2), /cut short/);
  damaged(changed(s => { s.tracks = 3; }), /tracks/);
  damaged(changed(s => { s.tempo = null; }), /tempo/);
  damaged(changed(s => { s.tracks[0].regions[0].length = 'long'; }), /a region on/);
  assert.throws(() => parseSong('{"format":"something"}'), /Not a Music Maker song/);
  assert.throws(() => parseSong(changed(s => { s.version = 2; })), /newer Music Maker/);
  const back = parseSong(changed(s => { s.loop = { on: true, start: 4, end: 'x' }; s.markers = [{ id: 90, beat: 2, name: 'a' }, null]; s.nextId = null; s.view.zoom = 0; s.masterChain = ['eq']; }));
  assert.ok(back.loop.end > back.loop.start && back.view.zoom > 0 && back.nextId === 91);
  assert.deepEqual(back.markers.map(m => m.name), ['a']);
  assert.deepEqual(back.masterChain, ['eq'], 'effects on the master are fine');
});

test('notes go on tracks that play notes, recordings on audio tracks', () => {
  let song = newSong();
  const add = (kind: 'instrument' | 'audio' | 'bus') => { const r = apply(song, { type: 'addTrack', sound, kind }); song = r.song; return r.created!; };
  const keys = add('instrument'), tape = add('audio'), bus = add('bus');
  const r = apply(song, { type: 'addRegion', trackId: keys, region: { start: 0, length: 4 } }); song = r.song;
  assert.throws(() => apply(song, { type: 'addRegion', trackId: tape, region: { start: 0, length: 4 } }), /recordings, not notes/);
  for (const trackId of [tape, bus]) {
    assert.throws(() => apply(song, { type: 'updateRegion', id: r.created!, props: { trackId } }));
    assert.throws(() => apply(song, { type: 'moveRegions', moves: [{ id: r.created!, start: 0, trackId }] }));
    assert.throws(() => apply(song, { type: 'copyRegions', copies: [{ id: r.created!, start: 0, trackId }] }));
  }
});

test('cutting a looped region gives its written-out notes ids of their own', () => {
  const { song, regionId } = oneRegion([{ pitch: 60, start: 0, length: 1 }]);
  const looped = run(song, { type: 'updateRegion', id: regionId, props: { length: 16, loopLength: 4 } });
  const cut = run(looped, { type: 'splitRegion', id: regionId, beat: 9 });
  const ids = cut.tracks[0].regions.flatMap(x => x.notes.map(n => n.id));
  assert.equal(new Set(ids).size, ids.length);
});
