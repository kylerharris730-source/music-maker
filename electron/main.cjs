// The desktop window. It serves the built app from dist/ over an app:// scheme,
// because audio worklets and WebAssembly need a secure origin and fetch().
const { app, BrowserWindow, protocol, net, session, ipcMain, dialog } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerSongFiles } = require('./songs.cjs');
const { registerGameFiles } = require('./game.cjs');
const { startClaudeBridge } = require('./claude.cjs');
const { registerUpdates } = require('./updater.cjs');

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
// installed or portable app, whose name is "Music Maker"): %APPDATA%\music-maker.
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
      win.close();     // through the save-before-close handshake
    } catch (err) {
      console.log('smoke test failed:', err);
      app.exit(1);
    }
  });
}

// Groups the window under its own taskbar button and icon, not Electron's.
if (process.platform === 'win32') app.setAppUserModelId('MusicMaker.App');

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
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done, details) =>
    done(midi(permission) || (permission === 'media' && micOnly(details))));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    midi(permission) || (permission === 'media' && micOnly(details)));
  registerSongFiles();
  registerGameFiles();
  registerUpdates({ beforeInstall: async () => {
    const { ok, error } = await flush(mainWindow);
    if (!ok && !await goAheadUnsaved(mainWindow, error, 'Install anyway', 'Cancel the update')) throw new Error('Update cancelled: the song could not be saved');
    installing = true;
  } });
  createWindow();
  startClaudeBridge(() => mainWindow);
});
app.on('window-all-closed', () => app.quit());
