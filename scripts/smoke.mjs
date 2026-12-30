// Opens the built app in Electron against throwaway profiles:
//   write:  plays every sound and edits a song, then closes at once;
//   read:   reopens it; the song must come back exactly as it was left;
//   record: at the same time as those two, in a profile of its own, with the app's own output as its
//           microphone (never a real one): measures the round trip, records two tracks at once, round a
//           loop and inside a punch range, and checks each hit landed on its beat; then it is
//           killed halfway through a recording, and the next start must bring that back;
//   claude: plays the whole demo in real time, after 3 s for the sound card
//           to settle (no dropouts allowed), while this
//           script calls Claude's tools over the app's local port, then
//           exports to a stand-in Cinderlift folder and checks the files.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'music-maker-smoke-'));
const recordProfile = mkdtempSync(join(tmpdir(), 'music-maker-smoke-'));
const env = (mode, where = profile) => ({ ...process.env, MUSIC_MAKER_SMOKE: mode, MUSIC_MAKER_PROFILE: where });
function result(stdout, mode, status, stderr) {
  const line = (stdout ?? '').split(/\r?\n/).find(l => l.startsWith('SMOKE '));
  if (stdout) process.stdout.write(stdout.split(/\r?\n/).filter(l => l && !l.startsWith('SMOKE ')).map(l => l + '\n').join(''));
  if (!line) throw new Error(`${mode} run gave no result (exit ${status})\n${stderr ?? ''}`);
  return JSON.parse(line.slice(6));
}
function run(mode, where = profile, extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(electron, ['.', '--use-fake-device-for-media-stream'], { env: { ...env(mode, where), ...extra } });
    const timer = setTimeout(() => child.kill(), 120000);
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('exit', status => { clearTimeout(timer); try { resolve(result(stdout, mode, status, stderr)); } catch (err) { reject(err); } });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`); if (!ok) failed = true; };

async function claudeRun() {
  // A stand-in for the Cinderlift folder, with no boss track yet (so nothing to confirm).
  const game = join(profile, 'cinderlift');
  for (const d of ['res/music', 'web/music']) mkdirSync(join(game, d), { recursive: true });
  writeFileSync(join(game, 'res', 'music.rc'), '');
  mkdirSync(join(profile, 'user'), { recursive: true });
  writeFileSync(join(profile, 'user', 'game.json'), JSON.stringify({ folder: game }));
  const bridge = join(profile, 'user', 'claude-bridge.json');
  process.env.MUSIC_MAKER_BRIDGE = bridge;
  const { callApp } = await import('../mcp/server.mjs');

  const child = spawn(electron, ['.'], { env: { ...env('claude'), MUSIC_MAKER_SMOKE_SECONDS: '80', MUSIC_MAKER_SMOKE_SETTLE: '3' } });
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  const exited = new Promise(r => child.on('exit', r));
  for (let i = 0; i < 300 && !existsSync(bridge); i++) await sleep(100);
  check(existsSync(bridge), 'the app wrote its Claude bridge file');
  let before = null;
  for (let i = 0; i < 100 && !before?.title?.startsWith('Cinderlift demo'); i++) { await sleep(200); before = await callApp('song', {}).catch(() => null); }
  check(before.tracks.length === 6 && before.key === 'D minor', `Claude reads the demo: ${before.tracks.length} tracks, ${before.key}`);
  await callApp('write_part', { new_track: { name: 'Claude part', sound: 'VIBE 1' }, bar: 5, label: 'smoke part',
    notes: [{ pitch: 'D5', start: 0, length: 1 }, { pitch: 'F5', start: 1, length: 1 }, { pitch: 'A5', start: 2, length: 2 }] });
  const during = await callApp('song', {});
  check(during.tracks.length === 7 && during.undo === 'Claude: smoke part', `Claude writes a part while it plays (undo: ${during.undo})`);
  await callApp('undo', {});
  const after = await callApp('song', {});
  check(after.tracks.length === 6 && !after.tracks.some(t => t.name === 'Claude part'), 'one undo removes all of it');
  const bad = await callApp('write_part', { track: 'Nobody', notes: [] }).then(() => null, e => e.message);
  check(/No track/.test(bad ?? ''), `a bad call gets a readable error: ${bad}`);
  // A recorded kit is read from the app's own files and written into the song.
  const kit = await callApp('samples', { action: 'kit', kit: 'rock', track: 'Drums' });
  const kitted = await callApp('analyze', { start_bar: 5, end_bar: 8 });
  check(kit.track.kind === 'sampler' && kit.sampler.pads.length === 16 && kitted.audio.integratedLufs > -30, `the drums take a recorded kit (${kit.undo}, ${kitted.audio.integratedLufs} LUFS)`);
  await callApp('undo', {});
  const back = await callApp('song', {});
  check(back.tracks.find(t => t.name === 'Drums').kind === 'drums' && !back.samples, 'and undo brings the 808 back');
  // A recorded instrument, read from the app's own files, a rack, and effects on the whole mix.
  await callApp('edit', { label: 'new sounds', commands: [
    { type: 'addTrack', soundName: 'recorded:Grand Piano', name: 'Grand' }, { type: 'addTrack', soundName: 'rack:Acid Bass', name: 'Acid' },
    ...['$0', '$1'].map(trackId => ({ type: 'addRegion', trackId, region: { start: 16, length: 4, notes: [{ pitch: 'D3', start: 0, length: 4 }] } })),
    { type: 'setChain', id: null, chain: ['comp'] }, { type: 'setMaster', values: { 'fx.comp.on': 1 } }] });
  const newer = await callApp('song', {}), heard = await callApp('analyze', { start_bar: 5, end_bar: 5 });
  const sounds = name => { const t = heard.audio.tracks.find(x => x.name === name); return !!t && !t.silent && t.peakDb > -40; };
  check(newer.masterChain?.[0] === 'comp' && sounds('Grand') && sounds('Acid'), 'a recorded piano and a rack play, through an effect on the mix');
  await callApp('undo', {});
  const measured = await callApp('analyze', { start_bar: 5, end_bar: 12 });
  check(measured.audio.integratedLufs > -30 && measured.audio.clippedSamples === 0, `analyze measures it: ${measured.audio.integratedLufs} LUFS, ${measured.clashes.count} clashes`);
  const exported = await callApp('export_game', { track: 'boss', start_bar: 1, end_bar: 4 });
  const wav = join(game, 'res', 'music', 'boss.wav'), m4a = join(game, 'web', 'music', 'boss.m4a');
  const b = existsSync(wav) ? readFileSync(wav) : null;
  const seconds = b ? b.readUInt32LE(40) / 4 / 22050 : 0;
  check(!!b && b.readUInt16LE(22) === 2 && b.readUInt32LE(24) === 22050 && b.readUInt16LE(34) === 16, 'export writes a stereo 22,050 Hz 16-bit WAV into the game');
  check(Math.abs(seconds - 4 * 4 * 60 / 104) < 1e-3, `the loop is exactly 4 bars: ${seconds.toFixed(4)} s`);
  check(existsSync(m4a) && readFileSync(m4a).length > 10000, `and an .m4a (${existsSync(m4a) ? readFileSync(m4a).length : 0} bytes); ${exported.lines?.[0]}`);
  // The page finishes its real-time play, reports and closes.
  const status = await exited;
  const res = result(stdout, 'claude', status, stderr);
  if (res.error) throw new Error(res.error);
  return res;
}

async function recordRun() {
  const r = await run('record', recordProfile, { MUSIC_MAKER_SMOKE_CRASH: '1' });
  if (r.error) throw new Error(r.error);
  console.log('Recording:', JSON.stringify(r));
  const near = list => list.length > 0 && list.every(ms => ms !== null && Math.abs(ms) < 5);
  check(r.beep > 0.01 && !r.inputsOpen, 'arming a track opens its input, and disarming closes it');
  check(r.monitored > 0.01 && r.unmonitored < 0.001, `the input is heard through its track only while asked for (${r.monitored.toFixed(3)}, ${r.unmonitored.toFixed(4)})`);
  check(/^Measured/.test(r.measured), r.measured);
  check(r.first.clips.every(c => c.length === 1 && c[0].start === 4) && r.first.undo === 'Record' && !r.first.playing, 'two armed tracks record at once, as one undo step');
  check(near(r.first.offs), `every hit lands on its beat, to ${Math.max(...r.first.offs.map(Math.abs))} ms`);
  const loop = r.loop.clips.at(-1);
  check(loop.start === 12 && loop.length === 4 && loop.takes === 3 && near(r.loop.offs), `three times round the loop are ${loop.takes} takes`);
  check(r.punch.playing && r.punch.clips[0].takes === 2 && r.punch.heard.length === 3 && r.punch.heard[1][0] === 6 && Math.abs(r.punch.heard[1][1] - 8) < 0.1 && near(r.punch.offs), `a punch lands inside its range and the song plays on (${JSON.stringify(r.punch.heard)})`);
  await sleep(2000);
  const back = await run('recovered', recordProfile);
  check(back.seconds > 0.5 && back.peak > 0.01 && back.at.length === 1 && back.at[0].track === 'Vox' && Math.abs(back.at[0].start - 20) < 0.01, `a recording cut short by a crash comes back: ${back.seconds.toFixed(1)} s at ${JSON.stringify(back.at)}`);
}

async function writeAndRead() {
  const written = await run('write');
  if (written.error) throw new Error(written.error);
  const { song, ...rest } = written;
  console.log('Played every sound:', JSON.stringify(rest));
  check(!written.silent.length && written.state === 'running', 'every sound plays');
  const songs = readdirSync(join(profile, 'docs', 'Music Maker'));
  console.log('Song folders written:', songs.join(', '));
  const reopened = await run('read');
  check(reopened.song === song, `"${reopened.id}" reopened exactly as it was closed (${song.length} bytes)`);
  if (reopened.song !== song) {
    const a = song.split('\n'), b = (reopened.song ?? '').split('\n');
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { console.log(` line ${i + 1}:\n  closed:   ${a[i]}\n  reopened: ${b[i]}`); break; }
  }
  // What a power cut can leave: a file of the right length with nothing in it.
  const file = join(profile, 'docs', 'Music Maker', reopened.id, 'song.json');
  writeFileSync(file, Buffer.alloc(readFileSync(file).length));
  const mended = await run('read');
  check(mended.id === reopened.id && mended.song === song && readFileSync(file, 'utf8').length > 1000, 'a song whose file is damaged opens from its backup');
}

try {
  await Promise.all([recordRun(), writeAndRead()]);
  const c = await claudeRun();
  console.log('Real-time demo:', JSON.stringify(c));
  check(c.dropouts !== null && c.dropouts.events === 0, `the demo played ${c.seconds} s in real time with ${c.dropouts?.events ?? '?'} dropouts`);
} catch (err) {
  failed = true;
  console.log('FAIL:', err.message);
} finally {
  for (const p of [profile, recordProfile]) rmSync(p, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
