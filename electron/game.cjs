// Cinderlift's music folder, for "Export to game", and plain file export and
// import (WAV, MIDI) through the system's save and open dialogs.
//
// The game plays res/music/<track>.wav (stereo, 22,050 Hz, 16-bit) on Windows
// and web/music/<track>.m4a in the browser. Writing a track first copies the
// files it replaces to Documents\Music Maker\Game music backups.
const { app, dialog, ipcMain, shell, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The game's own tracks; exports may also add new ones (an area's theme, say),
// named in lower case: letters, digits and underscores.
const tracks = ['title', 'game', 'boss'];
const validName = n => typeof n === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(n);
const settingsFile = () => path.join(app.getPath('userData'), 'game.json');
const backups = () => path.join(app.getPath('documents'), 'Music Maker', 'Game music backups');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 1));
}

// A Cinderlift checkout: it has the music resource script and both music folders.
function isGame(folder) {
  return typeof folder === 'string' && fs.existsSync(path.join(folder, 'res', 'music.rc'))
    && fs.existsSync(path.join(folder, 'res', 'music')) && fs.existsSync(path.join(folder, 'web', 'music'));
}

function findGame() {
  const saved = readSettings().folder;
  if (isGame(saved)) return saved;
  if (process.env.MUSIC_MAKER_PROFILE) return null;     // tests never touch a real checkout
  const home = os.homedir();
  for (const c of [path.join(home, 'Desktop', 'cinderlift'), path.join(home, 'Documents', 'cinderlift'),
    path.join(home, 'source', 'repos', 'cinderlift'), path.join(home, 'cinderlift')]) if (isGame(c)) return c;
  return null;
}

function wavInfo(file) {
  try {
    const b = fs.readFileSync(file);
    const stat = fs.statSync(file);
    const rate = b.readUInt32LE(24), channels = b.readUInt16LE(22), bits = b.readUInt16LE(34);
    let at = 12, data = 0;
    while (at + 8 <= b.length) { const id = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4); if (id === 'data') { data = size; break; } at += 8 + size + (size & 1); }
    return { seconds: data / (rate * channels * bits / 8), modified: stat.mtimeMs };
  } catch { return null; }
}

// Tracks in res/music beyond the game's own three.
function extraTracks(folder) {
  try {
    return fs.readdirSync(path.join(folder, 'res', 'music')).filter(f => f.endsWith('.wav')).map(f => f.slice(0, -4))
      .filter(n => validName(n) && !tracks.includes(n)).sort();
  } catch { return []; }
}

function describe(folder) {
  if (!folder) return null;
  return {
    folder,
    tracks: [...tracks, ...extraTracks(folder)].map(name => ({
      name,
      wav: wavInfo(path.join(folder, 'res', 'music', `${name}.wav`)),
      m4a: fs.existsSync(path.join(folder, 'web', 'music', `${name}.m4a`)),
    })),
  };
}

const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-');

function writeAtomic(file, bytes) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
}

const handlers = {
  find: () => describe(findGame()),
  // Whether someone here has a Cinderlift folder: found, or picked once and since moved.
  known: () => !!findGame() || !!readSettings().folder,
  async pick(e) {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, { title: 'Find your Cinderlift folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const folder = r.filePaths[0];
    if (!isGame(folder)) throw new Error('That folder has no res/music.rc, res/music and web/music: pick the Cinderlift folder itself');
    writeSettings({ ...readSettings(), folder });
    return describe(folder);
  },
  // Writes one track. Whatever it replaces is copied to the backups folder first.
  write(_e, { name, wav, m4a }) {
    if (!validName(name)) throw new Error(`A track name is lower-case letters, digits and underscores, starting with a letter: not “${name}”`);
    const folder = findGame();
    if (!folder) throw new Error('No Cinderlift folder found');
    const targets = [[path.join(folder, 'res', 'music', `${name}.wav`), wav], [path.join(folder, 'web', 'music', `${name}.m4a`), m4a]];
    const kept = [];
    for (const [file, bytes] of targets) {
      if (!bytes) continue;
      if (fs.existsSync(file)) {
        fs.mkdirSync(backups(), { recursive: true });
        const copy = path.join(backups(), `${stamp()} ${path.basename(file)}`);
        fs.copyFileSync(file, copy);
        kept.push(copy);
      }
      writeAtomic(file, Buffer.from(bytes));
    }
    return { written: targets.filter(t => t[1]).map(t => t[0]), kept, backups: backups() };
  },
  revealBackups: () => { fs.mkdirSync(backups(), { recursive: true }); return shell.openPath(backups()); },
  reveal: (_e, file) => {
    const folder = findGame();
    if (folder && path.resolve(file).startsWith(folder)) shell.showItemInFolder(file);
  },
};

const fileHandlers = {
  // Save bytes where the user chooses. filters: [{ name, extensions }]
  async save(e, { name, bytes, filters }) {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), 'Music Maker', name), filters });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(bytes));
    return r.filePath;
  },
  async open(e, { filters }) {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    return { name: path.basename(file), bytes: new Uint8Array(fs.readFileSync(file)) };
  },
  reveal: (_e, file) => shell.showItemInFolder(file),
  // A new folder for several files (stems): the user picks where, and the
  // folder is named for what goes in it. Only folders made here can be written into.
  async pickFolder(e, { name }) {
    const win = BrowserWindow.fromWebContents(e.sender);
    const home = path.join(app.getPath('documents'), 'Music Maker');
    fs.mkdirSync(home, { recursive: true });
    const r = await dialog.showOpenDialog(win, { title: 'Where to put the files', defaultPath: home, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const base = safeName(name) || 'Export';
    let dir = path.join(r.filePaths[0], base);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(r.filePaths[0], `${base} ${n}`);
    fs.mkdirSync(dir, { recursive: true });
    madeFolders.add(dir);
    return dir;
  },
  writeInto(_e, { dir, name, bytes }) {
    if (!madeFolders.has(dir)) throw new Error('Not a folder made for this export');
    const file = path.join(dir, safeName(name));
    fs.writeFileSync(file, Buffer.from(bytes));
    return file;
  },
  revealFolder: (_e, dir) => { if (madeFolders.has(dir)) return shell.openPath(dir); },
};
const madeFolders = new Set();
const safeName = (n) => path.basename(String(n)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 120);

function registerGameFiles() {
  for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(`game:${name}`, fn);
  for (const [name, fn] of Object.entries(fileHandlers)) ipcMain.handle(`files:${name}`, fn);
}

module.exports = { registerGameFiles, tracks, validName };
