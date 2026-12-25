// Recording takes: where the notes go, with and without the loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Recorder } from '../src/recorder.ts';
import { History } from '../src/song/history.ts';
import { apply, type Command } from '../src/song/commands.ts';
import { newSong, type Song } from '../src/song/model.ts';

const sound = { name: 'S', source: 'test', patch: '', engine: 'fm1' as const, trimDb: 0 };

// Just enough of the app for the recorder. Audio time is beats here.
function setup(song: Song) {
  const history = new History(song);
  const notes: { onPlayed?: (p: object) => void; onControl?: () => void } = {};
  const state = {
    history, barBeats: 4, playhead: 0, recording: false,
    get song() { return history.song; },
    engine: { playing: false, play() { this.playing = true; }, stop() { this.playing = false; }, beatAt: (t: number) => t },
    notify() {}, stop() { state.engine.stop(); },
  };
  const rec = new Recorder(state as never, notes as never);
  const play = (trackId: number, note: number, from: number, to: number) => {
    notes.onPlayed!({ trackId, down: true, note, velocity: 100, time: from });
    notes.onPlayed!({ trackId, down: false, note, velocity: 0, time: to });
  };
  return { state, rec, play };
}

function songWith(...cmds: Command[]): { song: Song; track: number } {
  let song = newSong();
  const r = apply(song, { type: 'addTrack', sound });
  song = r.song;
  for (const c of cmds) song = apply(song, c).song;
  return { song, track: r.created! };
}

test('a second take over the loop goes into the region already there', () => {
  const { song: s0, track } = songWith();
  const song = { ...s0, loop: { on: true, start: 0, end: 16 } };
  const { state, rec, play } = setup(song);
  rec.start([track]);
  play(track, 60, 1, 2);
  rec.stop();
  rec.start([track]);
  play(track, 64, 15, 15.5);
  rec.stop();
  const t = state.song.tracks[0];
  assert.equal(t.regions.length, 1);
  assert.deepEqual(t.regions[0].notes.map(n => [n.pitch, n.start]), [[60, 1], [64, 15]]);
  assert.equal(t.regions[0].length, 16);
});

test('recording over part of a region keeps all of it, and stretches it if the take runs past', () => {
  const { song, track } = songWith();
  const withRegion = apply(song, { type: 'addRegion', trackId: track, region: { start: 0, length: 16, notes: [{ pitch: 50, start: 0, length: 1, velocity: 90 }] } }).song;
  const { state, rec, play } = setup(withRegion);
  state.playhead = 4;
  rec.start([track]);
  play(track, 62, 5, 6);
  play(track, 63, 17, 18);
  rec.stop();
  const regions = state.song.tracks[0].regions;
  assert.equal(regions.length, 1);
  assert.equal(regions[0].length, 20);
  assert.deepEqual(regions[0].notes.map(n => n.pitch), [50, 62, 63]);
});

test('a take on empty space, or over a repeating pattern, gets its own region', () => {
  const { song, track } = songWith();
  const withPattern = apply(song, { type: 'addRegion', trackId: track, region: { start: 0, length: 16, loopLength: 4 } }).song;
  const { state, rec, play } = setup(withPattern);
  state.playhead = 20;
  rec.start([track]);
  play(track, 60, 21, 22);
  rec.stop();
  state.playhead = 4;
  rec.start([track]);
  play(track, 61, 5, 6);
  rec.stop();
  const regions = state.song.tracks[0].regions;
  assert.equal(regions.length, 3);
  assert.equal(regions.find(r => r.loopLength === 4)!.notes.length, 0);
});

test('every armed track records at once, and only inside a punch range', () => {
  let { song, track } = songWith();
  const second = apply(song, { type: 'addTrack', sound });
  song = { ...second.song, punch: true, loop: { on: false, start: 8, end: 12 } };
  const { state, rec, play } = setup(song);
  state.playhead = 0;
  rec.start([track, second.created!]);
  play(track, 60, 5, 6);              // before the range
  play(track, 61, 9, 10);
  play(second.created!, 48, 10, 14);  // held past its end
  rec.tick(12.01);                    // punches out by itself, and the song goes on
  assert.equal(state.recording, false);
  assert.equal(state.engine.playing, true);
  const [a, b] = state.song.tracks;
  assert.deepEqual(a.regions.flatMap(r => r.notes.map(n => [n.pitch, r.start + n.start])), [[61, 9]]);
  assert.deepEqual(b.regions.flatMap(r => r.notes.map(n => [n.pitch, r.start + n.start, n.length])), [[48, 10, 2]]);
  state.history.undo();
  assert.ok(state.song.tracks.every(t => !t.regions.length), 'one step undoes the lot');
});
