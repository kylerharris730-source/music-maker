// Updates from the GitHub releases.
//
// The installed app (the Setup .exe) updates itself with electron-updater: it
// checks when it starts and every few hours, downloads a new version in the
// background if "Update automatically" is on, and installs it when the app
// restarts or quits. The update is the release's own signed-by-checksum
// installer, run silently: no separate launcher or updater program.
//
// The portable .exe cannot replace itself (a program rewriting its own .exe is
// what antivirus programs object to), so it only checks and says when a new
// version is out, with a link to the download.
//
// The Mac copy only checks too: macOS lets an app replace itself only when it
// is signed with an Apple developer certificate, and ours is not.
//
// Settings: <userData>/updates.json. A log of every check: <userData>/updates.log.
const { app, ipcMain, shell, net, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const repo = 'kylerharris730-source/music-maker';
const releasesPage = `https://github.com/${repo}/releases/latest`;
const everyMs = 4 * 60 * 60 * 1000;

const settingsFile = () => path.join(app.getPath('userData'), 'updates.json');
const logFile = () => path.join(app.getPath('userData'), 'updates.log');
function readSettings() {
  try { return { auto: true, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { return { auto: true }; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 1));
}
function log(level, ...parts) {
  try {
    const line = `${new Date().toISOString()} ${level} ${parts.map(p => p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}\n`;
    fs.appendFileSync(logFile(), line);
  } catch { /* the log is a convenience */ }
}
const logger = { info: (...a) => log('info', ...a), warn: (...a) => log('warn', ...a), error: (...a) => log('error', ...a), debug: () => {} };

// installed: the Setup build, which updates itself. portable: the single .exe.
// manual: the Mac app, replaced by hand. source: run from the project folder (npm start, the desktop shortcut).
const kind = !app.isPackaged ? 'source' : process.platform === 'darwin' ? 'manual'
  : process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'installed';

// What the page shows. status: idle, checking, none (up to date), available,
// downloading, ready (installs on restart), error.
let state = { kind, version: app.getVersion(), auto: readSettings().auto, status: 'idle', latest: null, percent: 0, error: null, checked: null, page: releasesPage };
function set(changes) {
  state = { ...state, ...changes };
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('updates:state', state);
}

// "1.2.3" > "1.2.0", and "1.2.0" > "1.2.0-beta.1"
function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(Number), pb = String(b).replace(/^v/, '').split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return !String(a).includes('-') && String(b).includes('-');
}

let updater = null;
function installedUpdater() {
  if (updater) return updater;
  updater = require('electron-updater').autoUpdater;
  updater.logger = logger;
  updater.autoDownload = state.auto;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  updater.on('update-not-available', () => set({ status: 'none', checked: Date.now() }));
  updater.on('update-available', info => set({ status: updater.autoDownload ? 'downloading' : 'available', latest: info.version, percent: 0, checked: Date.now() }));
  updater.on('download-progress', p => set({ status: 'downloading', percent: Math.round(p.percent) }));
  updater.on('update-downloaded', info => set({ status: 'ready', latest: info.version, percent: 100 }));
  updater.on('error', err => { logger.error(err); set({ status: 'error', error: friendly(err) }); });
  return updater;
}

function friendly(err) {
  const m = err && err.message ? err.message : String(err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET|net::/i.test(m)) return 'No connection to GitHub';
  if (/404/.test(m)) return 'No release found on GitHub yet';
  return m.split('\n')[0].slice(0, 200);
}

async function check() {
  if (kind === 'source') return state;
  if (state.status === 'downloading' || state.status === 'ready') return state;
  if (kind === 'installed') {
    try { await installedUpdater().checkForUpdates(); } catch (err) { logger.error(err); set({ status: 'error', error: friendly(err) }); }
    return state;
  }
  // portable and manual: ask GitHub for the latest release and compare.
  set({ status: 'checking', error: null });
  try {
    const r = await net.fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'music-maker' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const release = await r.json();
    const latest = String(release.tag_name || '').replace(/^v/, '');
    logger.info(`${kind} check`, { current: state.version, latest });
    set({ status: latest && newer(latest, state.version) ? 'available' : 'none', latest: latest || null, checked: Date.now(), page: release.html_url || releasesPage });
  } catch (err) { logger.error(err); set({ status: 'error', error: friendly(err) }); }
  return state;
}

// beforeInstall: lets the window save the song first.
function registerUpdates({ beforeInstall }) {
  ipcMain.on('updates:get', e => { e.returnValue = state; });
  ipcMain.handle('updates:check', () => check());
  ipcMain.handle('updates:setAuto', (_e, on) => {
    writeSettings({ ...readSettings(), auto: !!on });
    if (updater) updater.autoDownload = !!on;
    set({ auto: !!on });
    if (on && state.status === 'available' && kind === 'installed') void download();
    return state;
  });
  ipcMain.handle('updates:download', () => download());
  ipcMain.handle('updates:restart', async () => {
    if (kind !== 'installed' || state.status !== 'ready') return state;
    logger.info('restarting to install', state.latest);
    await beforeInstall();
    installedUpdater().quitAndInstall(true, true);     // silent, then start the new version
    return state;
  });
  ipcMain.handle('updates:openPage', () => shell.openExternal(state.page));
  if (kind === 'source') return;
  // The first check waits for the window to settle; then every few hours.
  // The portable and Mac copies check only if their box is ticked; the installed one always
  // checks, and downloads only if "Update automatically" is on.
  const scheduled = () => { if (kind === 'installed' || readSettings().auto) void check(); };
  setTimeout(scheduled, 8000);
  setInterval(scheduled, everyMs);
}

async function download() {
  if (kind === 'portable' || kind === 'manual') { await shell.openExternal(state.page); return state; }
  if (kind !== 'installed' || state.status !== 'available') return state;
  set({ status: 'downloading', percent: 0 });
  try { await installedUpdater().downloadUpdate(); } catch (err) { logger.error(err); set({ status: 'error', error: friendly(err) }); }
  return state;
}

module.exports = { registerUpdates, newer, kind };
