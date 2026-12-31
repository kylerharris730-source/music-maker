// The desktop window. It serves the built app from dist/ over an app:// scheme,
// because audio worklets and WebAssembly need a secure origin and fetch().
const { app, BrowserWindow, protocol, net, session, ipcMain, dialog, Menu, systemPreferences } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerSongFiles } = require('./songs.cjs');
const { registerGameFiles } = require('./game.cjs');
const { startClaudeBridge } = require('./claude.cjs');
const { registerUpdates } = require('./updater.cjs');
const { registerConnect } = require('./connect.cjs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
// A music app should make sound without first being clicked.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const dist = path.join(__dirname, '..', 'dist');

let mainWindow = null;
let installing = false;      // set once the song is saved for an update's restart

// Asks the page to write the song. Resolves { ok, error }; a page that does
// not answer within 5 s counts as not saved.
function flush(win) {
  return new Promise(resolve => {
    if (!win || win.isDestroyed()) return resolve({ ok: true, error: null });
    const done = (_e, result) => {
      clearTimeout(timer);
      ipcMain.removeListener('app:flushed', done);
      resolve(result && typeof result === 'object' ? { ok: !!result.ok, error: result.error || null } : { ok: true, error: null });
    };
    const timer = setTimeout(() => done(null, { ok: false, error: 'The song did not finish saving within 5 seconds.' }), 5000);
    ipcMain.on('app:flushed', done);
    win.webContents.send('app:flush');
  });
}

// When the song could not be saved: true to go ahead anyway (losing the
// changes since the last save), false to stay.
async function goAheadUnsaved(win, error, action, keep) {
  if (!win || win.isDestroyed()) return true;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', title: 'Music Maker', noLink: true, defaultId: 0, cancelId: 0,
    buttons: [keep, action],
    message: 'Your latest changes could not be saved.',
    detail: `${error || 'The save failed.'}\n\nIf you go on, the changes since the last save are lost.`,
  });
  return response === 1;
}

function createWindow() {
  const win = mainWindow = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640,
    backgroundColor: '#121317', title: 'Music Maker', autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    // backgroundThrottling off: playback, renders and Claude's calls keep full
    // speed while the window is behind others or minimized.
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  const dev = process.env.MUSIC_MAKER_DEV_URL;
  win.loadURL(dev || 'app://music/index.html');
  // Let the page write the song before the window goes.
  let saved = false;
  let closing = false;
  win.on('close', e => {
    if (saved || installing) return;
    e.preventDefault();
    if (closing) return;     // already saving after an earlier click
    closing = true;
    void flush(win).then(async ({ ok, error }) => {
      if (!ok && !await goAheadUnsaved(win, error, 'Close without saving', 'Keep Music Maker open')) { closing = false; return; }
      saved = true;
      if (!win.isDestroyed()) win.close();
    });
  });
  if (process.env.MUSIC_MAKER_SMOKE) smokeTest(win, process.env.MUSIC_MAKER_SMOKE);
}

// npm run smoke runs the real window twice against a temporary profile:
//   write: plays every sound, edits a song, then closes the window at once;
//   read:  reopens and reports the song, which must match what was written.
// The same settings folder however the app is run (from this folder, or the
// installed or portable app, whose name is "Music Maker"): %APPDATA%\music-maker,
// or ~/Library/Application Support/music-maker on a Mac.
if (!process.env.MUSIC_MAKER_PROFILE) app.setPath('userData', path.join(app.getPath('appData'), 'music-maker'));
if (process.env.MUSIC_MAKER_PROFILE) {
  app.setPath('userData', path.join(process.env.MUSIC_MAKER_PROFILE, 'user'));
  app.setPath('documents', path.join(process.env.MUSIC_MAKER_PROFILE, 'docs'));
}

const smokeScripts = {
  write: `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 200 && !(window.musicMaker && window.musicMaker.session.id); i++) await sleep(50);
    const mm = window.musicMaker;
    if (!mm) return { error: document.body.innerText };
    let last = null; mm.engine.onMeter = m => { last = m; };
    const silent = [];
    for (const s of mm.sounds) {
      mm.browser.select(s);
      mm.notes.press(48, 100); mm.notes.press(55, 100); mm.notes.press(64, 100);
      last = null; await sleep(150);
      if (!last || last.peak < 0.0005) silent.push(s.name);
      mm.notes.releaseAll(); mm.engine.panic();
    }
    const st = mm.state;
    const track = st.selectedTrack.id;
    st.do({ type: 'setSong', title: 'Smoke Song', tempo: 97 });
    const region = st.do({ type: 'addRegion', trackId: track, region: { start: 4, length: 4 } });
    st.do({ type: 'addNotes', regionId: region, notes: [{ pitch: 60, start: 0, length: 1, velocity: 90 }, { pitch: 67, start: 1.5, length: 0.5, velocity: 70 }] });
    st.do({ type: 'setLoop', on: true, start: 4, end: 8 });
    st.history.setView({ zoom: 41, playhead: 5 });
    const ctx = mm.engine.context;
    // No waiting: closing must still save the last edits.
    return { sounds: mm.sounds.length, silent, state: ctx.state, sampleRate: ctx.sampleRate,
      latencyMs: Math.round((ctx.baseLatency + ctx.outputLatency) * 1000),
      midi: document.querySelector('.midi')?.textContent, song: mm.serialize(st.song) };
  })()`,
  // Plays the demo in real time while the test (scripts/smoke.mjs) calls
  // Claude's tools over the local port; reports the sound card's dropouts.
  claude: `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 200 && !(window.musicMaker && window.musicMaker.session.id); i++) await sleep(50);
    const mm = window.musicMaker;
    if (!mm) return { error: document.body.innerText };
    await mm.session.createFrom(mm.demo());
    await sleep(Number(${JSON.stringify(process.env.MUSIC_MAKER_SMOKE_SETTLE || '0')}) * 1000);
    mm.state.setPlayhead(0);
    mm.state.play();
    const seconds = Number(${JSON.stringify(process.env.MUSIC_MAKER_SMOKE_SECONDS || '30')});
    const started = performance.now(), changes = [];
    let last = 0;
    while (performance.now() - started < seconds * 1000) {
      await sleep(50);
      const d = mm.engine.dropouts;
      if (d && d.events !== last) { last = d.events; changes.push(Math.round(performance.now() - started)); }
    }
    const dropouts = { ...mm.engine.dropouts, atMs: changes };
    mm.state.stop();
    return { seconds, dropouts, title: mm.state.song.title, tracks: mm.state.song.tracks.map(t => t.name), undo: mm.state.history.undoLabel };
  })()`,
  // Records with the app's own output coming back in as its microphone, so
  // where each recording lands can be checked against what it recorded.
  record: `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 200 && !(window.musicMaker && window.musicMaker.session.id); i++) await sleep(50);
    const mm = window.musicMaker;
    if (!mm) return { error: document.body.innerText };
    const st = mm.state, rec = mm.recorder, ctx = mm.engine.context;
    const until = async (what, f, ms = 20000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) throw new Error('waited too long for ' + what); await sleep(10); } };
    const out = {};
    // First what Chromium offers as a microphone: its made-up one, which beeps.
    const vox = st.do({ type: 'addTrack', kind: 'audio', sound: { name: 'Audio', source: 'audio', patch: '', engine: 'clean', trimDb: 0 }, name: 'Vox' });
    st.selectTrack(vox);
    st.toggleArm(vox);
    let level = 0;
    for (let i = 0; i < 40 && !level; i++) { await sleep(100); level = st.inputs.level(st.selectedTrack); }
    out.beep = level;
    // Heard through the track, with the song stopped, and not once that is off.
    let heard = 0;
    const listen = async ms => { heard = 0; const t0 = performance.now(), meter = mm.engine.onMeter; mm.engine.onMeter = m => { heard = Math.max(heard, m.tracks.get(vox) || 0); meter(m); }; while (performance.now() - t0 < ms) await sleep(20); mm.engine.onMeter = meter; return heard; };
    st.do({ type: 'updateTrack', id: vox, props: { input: { monitor: true } } });
    out.monitored = await listen(1500);
    st.do({ type: 'updateTrack', id: vox, props: { input: null } });
    await sleep(1000);
    out.unmonitored = await listen(1200);
    st.toggleArm(vox);
    // Then the loop back.
    const dest = ctx.createMediaStreamDestination(), connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (to, ...rest) { if (to === ctx.destination) connect.call(this, dest); return connect.call(this, to, ...rest); };
    connect.call(mm.engine.node, dest);
    navigator.mediaDevices.getUserMedia = async () => dest.stream.clone();
    document.querySelector('[aria-label="Audio settings"]').click();
    const dialog = document.querySelector('dialog.audio-settings');
    [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Measure').click();
    await until('the measurement', () => /^(Measured|Could not)/.test(dialog.querySelector('.audio-status').textContent));
    out.measured = dialog.querySelector('.audio-status').textContent;
    dialog.close();
    // Rim shots on every beat, recorded on two tracks at once.
    const drums = st.do({ type: 'addTrack', kind: 'drums', sound: { name: '808', source: 'drums', patch: '', engine: 'clean', trimDb: 0 }, name: 'Drums' });
    const region = st.do({ type: 'addRegion', trackId: drums, region: { start: 0, length: 32 } });
    st.do({ type: 'addNotes', regionId: region, notes: Array.from({ length: 32 }, (_, i) => ({ pitch: 37, start: i, length: 0.25, velocity: 110 })) });
    const two = st.do({ type: 'addTrack', kind: 'audio', sound: { name: 'Audio', source: 'audio', patch: '', engine: 'clean', trimDb: 0 }, name: 'Second' });
    st.do({ type: 'setSong', tempo: 137, countIn: true });
    st.do({ type: 'setLoop', on: false });
    // How far each hit in a clip is from its beat, milliseconds.
    const offs = trackId => {
      const track = st.song.tracks.find(t => t.id === trackId), list = [];
      for (const r of track.regions) for (const p of mm.clipParts(st.song, r)) {
        const file = st.song.samples.find(s => s.id === p.audio.sample).file, x = mm.samples.get(file).channels[0];
        const perBeat = 60 / st.song.tempo * 44100;
        for (let b = Math.ceil(p.start - 1e-6); b < p.start + p.length - 0.2; b++) {
          const at = Math.round(p.audio.offset * 44100 + (b - p.start) * perBeat);
          let top = 0;
          for (let i = Math.max(0, at - 2000); i < at + 4000; i++) top = Math.max(top, Math.abs(x[i] || 0));
          let i = Math.max(0, at - 2000);
          while (i < at + 4000 && Math.abs(x[i] || 0) < top * 0.1) i++;
          list.push(top < 0.001 ? null : +((i - at) / 44.1).toFixed(2));
        }
      }
      return list;
    };
    const shape = id => st.song.tracks.find(t => t.id === id).regions.map(r => ({ start: +r.start.toFixed(3), length: +r.length.toFixed(3), takes: r.audio.takes ? r.audio.takes.length : 1 }));
    const undos = () => st.history.undoLabel;
    st.toggleArm(vox); st.toggleArm(two);
    st.setPlayhead(4);
    st.record();
    await until('beat 9', () => st.recording && st.playhead > 9);
    st.record();
    await until('the end', () => !st.recording && !rec.finishing);
    out.first = { clips: [shape(vox), shape(two)], offs: offs(vox), undo: undos(), playing: mm.engine.playing };
    // Round the loop.
    st.toggleArm(two);
    st.do({ type: 'setLoop', on: true, start: 12, end: 16 });
    st.do({ type: 'setSong', countIn: false });
    st.setPlayhead(12);
    st.record();
    await until('three times round', () => rec.audio.length && st.playhead > 14);
    for (let k = 0; k < 2; k++) { await until('the turn', () => st.playhead < 13); await until('halfway', () => st.playhead > 14); }
    st.record();
    await until('the end', () => !st.recording && !rec.finishing);
    out.loop = { clips: shape(vox), offs: offs(vox) };
    // Punched into the first clip while the song plays on.
    st.do({ type: 'setLoop', on: false, start: 6, end: 8 });
    st.do({ type: 'setSong', punch: true });
    st.setPlayhead(4);
    st.record();
    await until('the punch out', () => rec.finishing);
    await until('the end', () => !st.recording && !rec.finishing);
    out.punch = { clips: shape(vox), offs: offs(vox), playing: mm.engine.playing, heard: mm.clipParts(st.song, st.song.tracks.find(t => t.id === vox).regions[0]).map(p => [+p.start.toFixed(3), +(p.start + p.length).toFixed(3)]) };
    st.stop();
    st.toggleArm(vox);
    out.inputsOpen = st.inputs.micOf(st.selectedTrack) !== null;
    out.id = mm.session.id;
    await mm.session.flush();
    // And one the app never gets to finish.
    if (${JSON.stringify(process.env.MUSIC_MAKER_SMOKE_CRASH || '')}) {
      st.do({ type: 'setSong', punch: false });
      await mm.session.flush();
      st.setPlayhead(20);
      st.toggleArm(vox);
      st.record();
      await until('two beats', () => st.recording && st.playhead > 22);
      out.crash = true;
    }
    return out;
  })()`,
  // After a crash: the recording that was being made is back in the song.
  recovered: `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 200 && !(window.musicMaker && window.musicMaker.session.id); i++) await sleep(50);
    const mm = window.musicMaker;
    if (!mm) return { error: document.body.innerText };
    const find = () => mm.state.song.samples.find(s => s.name === 'Recovered take');
    for (let i = 0; i < 100 && !find(); i++) await sleep(50);
    const s = find(), audio = s && mm.samples.get(s.file);
    const at = mm.state.song.tracks.flatMap(t => t.regions.filter(r => s && r.audio && (r.audio.sample === s.id || (r.audio.takes || []).some(k => k.sample === s.id))).map(r => ({ track: t.name, start: r.start, length: r.length })));
    return { seconds: s ? s.frames / 44100 : 0, peak: audio ? audio.channels[0].reduce((a, v) => Math.max(a, Math.abs(v)), 0) : 0, at };
  })()`,
  read: `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 200 && !(window.musicMaker && window.musicMaker.session.id); i++) await sleep(50);
    const mm = window.musicMaker;
    if (!mm) return { error: document.body.innerText };
    return { song: mm.serialize(mm.state.song), id: mm.session.id };
  })()`,
};

function smokeTest(win, mode) {
  win.webContents.on('console-message', e => { if (e.level === 'error') console.log('page error:', e.message); });
  win.webContents.once('did-finish-load', async () => {
    try {
      const result = await win.webContents.executeJavaScript(smokeScripts[mode]);
      console.log('SMOKE ' + JSON.stringify(result));
      if (result.crash) process.kill(process.pid);     // as a crash would: nothing gets to clean up
      win.close();     // through the save-before-close handshake
    } catch (err) {
      console.log('smoke test failed:', err);
      app.exit(1);
    }
  });
}

// Groups the window under its own taskbar button and icon, not Electron's.
if (process.platform === 'win32') app.setAppUserModelId('MusicMaker.App');

// A Mac shows its menu bar all the time, and copy and paste in text boxes work
// through it. This is Electron's own menu without Reload (Cmd+R) and the
// developer tools. Keys the page uses itself never reach it.
if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([
  { role: 'appMenu' }, { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
  { role: 'windowMenu' },
]));

app.whenReady().then(() => {
  protocol.handle('app', request => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(dist, decodeURIComponent(pathname)));
    if (!file.startsWith(dist)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // MIDI keyboards and the microphone (sound only, never the camera); nothing
  // else is granted. Chromium asks for midiSysex even for plain notes, and
  // system-exclusive messages carry FM-1 patch dumps.
  const midi = permission => permission === 'midi' || permission === 'midiSysex';
  const micOnly = details => {
    const types = details?.mediaTypes ?? (details?.mediaType ? [details.mediaType] : []);
    return types.length > 0 && types.every(t => t === 'audio');
  };
  // Choosing which speakers to play through.
  const speakers = permission => permission === 'speaker-selection';
  // macOS asks the person once as well, and gives silence, not an error, without a yes.
  const micAllowed = async () => process.platform !== 'darwin' || !!process.env.MUSIC_MAKER_SMOKE || systemPreferences.askForMediaAccess('microphone');
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done, details) => {
    if (permission === 'media' && micOnly(details)) return void micAllowed().then(done, () => done(false));
    done(midi(permission) || speakers(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    midi(permission) || speakers(permission) || (permission === 'media' && micOnly(details)));
  registerSongFiles();
  registerGameFiles();
  registerUpdates({ beforeInstall: async () => {
    const { ok, error } = await flush(mainWindow);
    if (!ok && !await goAheadUnsaved(mainWindow, error, 'Install anyway', 'Cancel the update')) throw new Error('Update cancelled: the song could not be saved');
    installing = true;
  } });
  registerConnect();
  createWindow();
  startClaudeBridge(() => mainWindow);
});
app.on('window-all-closed', () => app.quit());
