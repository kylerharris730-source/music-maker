// Song folders on disk, for the page's songFiles API (see preload.cjs).
// A song is a folder holding song.json, and backups/ with earlier versions.
// The page can reach only Documents\Music Maker and folders the user picked.
const { app, dialog, ipcMain, shell, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const base = () => path.join(app.getPath('documents'), 'Music Maker');
const knownFile = () => path.join(app.getPath('userData'), 'song-folders.json');
const keepBackups = 20;
const audioTypes = /\.(wav|mp3|ogg|oga|flac|m4a|aac|opus|webm|aif|aiff)$/i;
const maxAudioBytes = 1024 * 1024 * 1024;

function known() {
  try { return new Set(JSON.parse(fs.readFileSync(knownFile(), 'utf8'))); } catch { return new Set(); }
}
function remember(folder) {
  const k = known();
  k.add(folder);
  fs.writeFileSync(knownFile(), JSON.stringify([...k], null, 1));
}

// An id is a folder name inside base(), or the full path of a folder the user picked.
function folderOf(id) {
  if (typeof id !== 'string' || !id) throw new Error('Bad song id');
  if (path.isAbsolute(id)) {
    if (!known().has(id)) throw new Error('That folder was not opened here');
    return id;
  }
  const folder = path.join(base(), id);
  if (path.dirname(folder) !== base()) throw new Error('Bad song id');
  return folder;
}

function safeName(title) {
  const name = String(title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 80);
  return name || 'Untitled';
}
function unique(name) {
  let id = name, n = 2;
  while (fs.existsSync(path.join(base(), id))) id = `${name} ${n++}`;
  return id;
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  // On the disk itself before it takes the old file's place, or a power cut could leave neither.
  const f = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(f, text); fs.fsyncSync(f); } finally { fs.closeSync(f); }
  fs.renameSync(tmp, file);
}

// A song's title; null when its file is damaged, so the song is still listed and its backups can be opened.
function titleIn(file) {
  const text = fs.readFileSync(file, 'utf8');
  try { const title = JSON.parse(text).title; return typeof title === 'string' ? title : null; } catch { return null; }
}

function partOf(id, file) {
  if (!/^[^\\/:*?"<>|]+\.wav$/i.test(String(file))) throw new Error('Bad sample file name');
  return path.join(folderOf(id), 'samples', `${file}.part`);
}

const handlers = {
  list() {
    fs.mkdirSync(base(), { recursive: true });
    const out = [];
    for (const d of fs.readdirSync(base(), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const file = path.join(base(), d.name, 'song.json');
      try { out.push({ id: d.name, title: titleIn(file) ?? d.name, modified: fs.statSync(file).mtimeMs }); }
      catch { /* not a song folder */ }
    }
    for (const folder of known()) {
      try {
        const file = path.join(folder, 'song.json');
        out.push({ id: folder, title: titleIn(file) ?? path.basename(folder), modified: fs.statSync(file).mtimeMs });
      } catch { /* moved or deleted */ }
    }
    return out.sort((a, b) => b.modified - a.modified);
  },
  read(id) { return fs.readFileSync(path.join(folderOf(id), 'song.json'), 'utf8'); },
  write(id, text) {
    if (typeof text !== 'string') throw new Error('Bad song text');
    const folder = folderOf(id);
    fs.mkdirSync(folder, { recursive: true });
    writeAtomic(path.join(folder, 'song.json'), text);
  },
  create(title) {
    fs.mkdirSync(base(), { recursive: true });
    const id = unique(safeName(title));
    fs.mkdirSync(path.join(base(), id));
    return id;
  },
  // The folder follows the song's title. "Untitled 2" already fits a song called "Untitled".
  async rename(id, title) {
    if (path.isAbsolute(id)) return id;
    const name = safeName(title);
    if (id === name || (id.startsWith(`${name} `) && /^\d+$/.test(id.slice(name.length + 1)))) return id;
    const next = unique(name);
    // Windows briefly locks a folder while antivirus or the search indexer reads a file
    // just written in it, so wait and try again for a few seconds before giving up.
    for (let wait = 50; ; wait *= 2) {
      try {
        fs.renameSync(folderOf(id), path.join(base(), next));
        return next;
      } catch (err) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || wait > 1600) throw err;
        await new Promise(r => setTimeout(r, wait));
      }
    }
  },
  backup(id) {
    const folder = folderOf(id);
    const file = path.join(folder, 'song.json');
    if (!fs.existsSync(file)) return;
    const dir = path.join(folder, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    fs.copyFileSync(file, path.join(dir, `song ${stamp}.json`));
    const all = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
    for (const old of all.slice(0, Math.max(0, all.length - keepBackups))) fs.unlinkSync(path.join(dir, old));
  },
  // Named versions: backups/versions/<name> <time>.json, kept until deleted by hand.
  saveVersion(id, name) {
    const folder = folderOf(id);
    const file = path.join(folder, 'song.json');
    if (!fs.existsSync(file)) throw new Error('The song has not been saved yet');
    const dir = path.join(folder, 'backups', 'versions');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const label = safeName(name).replace(/ \d{4}-\d\d-\d\d-.*$/, '');
    fs.copyFileSync(file, path.join(dir, `${label} ${stamp}.json`));
  },
  // Every earlier copy of a song: named versions and automatic backups, newest first.
  versions(id) {
    const folder = folderOf(id);
    const out = [];
    const scan = (sub, kind) => {
      const dir = path.join(folder, ...sub);
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir)) {
        const m = /^(.*) (\d{4}-\d\d-\d\d)-(\d\d)-(\d\d)-(\d\d)\.json$/.exec(f);
        if (!m) continue;
        out.push({ file: [...sub, f].join('/'), kind, name: kind === 'version' ? m[1] : 'Automatic backup', time: Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}Z`) });
      }
    };
    scan(['backups'], 'backup');
    scan(['backups', 'versions'], 'version');
    return out.sort((a, b) => b.time - a.time);
  },
  readVersion(id, file) {
    if (typeof file !== 'string' || !/^backups\/(versions\/)?[^\\/:*?"<>|]+\.json$/.test(file)) throw new Error('Bad version file');
    return fs.readFileSync(path.join(folderOf(id), ...file.split('/')), 'utf8');
  },
  // Save As: a new song folder with this song's text and its samples (not its backups).
  copy(id, title, text) {
    if (typeof text !== 'string') throw new Error('Bad song text');
    const from = folderOf(id);
    fs.mkdirSync(base(), { recursive: true });
    const next = unique(safeName(title));
    const to = path.join(base(), next);
    fs.mkdirSync(to);
    if (fs.existsSync(path.join(from, 'samples'))) fs.cpSync(path.join(from, 'samples'), path.join(to, 'samples'), { recursive: true });
    writeAtomic(path.join(to, 'song.json'), text);
    return next;
  },
  // Picking files for relinking missing samples.
  async chooseAudio(title) {
    const win = BrowserWindow.getFocusedWindow();
    const r = await dialog.showOpenDialog(win, { title: String(title || 'Find the audio file'), properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'webm', 'aif', 'aiff'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return handlers.readAudio(r.filePaths[0]);
  },
  async chooseFolder(title) {
    const win = BrowserWindow.getFocusedWindow();
    const r = await dialog.showOpenDialog(win, { title: String(title || 'Choose a folder'), properties: ['openDirectory'] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  },
  async remove(id) { await shell.trashItem(folderOf(id)); },
  // A song's samples live in its samples/ folder as WAV files.
  writeSample(id, file, bytes) {
    if (!/^[^\\/:*?"<>|]+\.wav$/i.test(String(file))) throw new Error('Bad sample file name');
    if (!(bytes instanceof Uint8Array)) throw new Error('Bad sample data');
    const dir = path.join(folderOf(id), 'samples');
    fs.mkdirSync(dir, { recursive: true });
    writeAtomic(path.join(dir, file), bytes);
  },
  readSample(id, file) {
    if (!/^[^\\/:*?"<>|]+\.wav$/i.test(String(file))) throw new Error('Bad sample file name');
    return new Uint8Array(fs.readFileSync(path.join(folderOf(id), 'samples', file)));
  },
  // A recording, written as it is made: <name>.wav.part grows in samples/ and
  // becomes <name>.wav when it is over. One left behind by a crash is still
  // there next time (recoverParts).
  partStart(id, file, header) {
    const p = partOf(id, file);
    if (!(header instanceof Uint8Array) || header.length !== 44) throw new Error('Bad recording');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, header);
  },
  // Where in the song it is being made, for finding its place after a crash.
  partPlace(id, file, place) { fs.writeFileSync(`${partOf(id, file)}.json`, String(place)); },
  partAppend(id, file, bytes) {
    const p = partOf(id, file);
    if (!(bytes instanceof Uint8Array)) throw new Error('Bad recording');
    if (!fs.existsSync(p)) throw new Error('That recording is not being written');
    fs.appendFileSync(p, bytes);
  },
  partFinish(id, file, header) {
    const p = partOf(id, file);
    if (!(header instanceof Uint8Array) || header.length !== 44) throw new Error('Bad recording');
    const f = fs.openSync(p, 'r+');
    try { fs.writeSync(f, header, 0, 44, 0); fs.fsyncSync(f); } finally { fs.closeSync(f); }
    fs.renameSync(p, p.slice(0, -'.part'.length));
    fs.rmSync(`${p}.json`, { force: true });
  },
  partDrop(id, file) { for (const end of ['', '.json']) fs.rmSync(partOf(id, file) + end, { force: true }); },
  // Finishes recordings a crash cut short, and returns their file names and places. Empty ones go.
  recoverParts(id) {
    const dir = path.join(folderOf(id), 'samples');
    let list;
    try { list = fs.readdirSync(dir).filter(f => /\.wav\.part$/i.test(f)); } catch { return []; }
    const out = [];
    for (const name of list) {
      const p = path.join(dir, name), stat = fs.statSync(p);
      if (Date.now() - stat.mtimeMs < 1500) continue;      // still being written
      const f = fs.openSync(p, 'r+');
      let whole = 0;
      try {
        const head = Buffer.alloc(44);
        if (fs.readSync(f, head, 0, 44, 0) === 44 && head.toString('latin1', 0, 4) === 'RIFF') {
          const frame = Math.max(1, head.readUInt16LE(32));
          whole = Math.floor((stat.size - 44) / frame) * frame;
          head.writeUInt32LE(36 + whole, 4);
          head.writeUInt32LE(whole, 40);
          fs.writeSync(f, head, 0, 44, 0);
          if (whole > 0) fs.ftruncateSync(f, 44 + whole);
        }
      } finally { fs.closeSync(f); }
      let place = null;
      try { place = fs.readFileSync(`${p}.json`, 'utf8'); } catch { /* it crashed before that was written */ }
      fs.rmSync(`${p}.json`, { force: true });
      if (whole <= 0) { fs.rmSync(p, { force: true }); continue; }
      fs.renameSync(p, p.slice(0, -'.part'.length));
      out.push({ file: name.slice(0, -'.part'.length), place });
    }
    return out;
  },
  // An audio file anywhere on disk, for importing (by Claude, given a path).
  readAudio(file) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !audioTypes.test(file)) throw new Error('Give the full path of an audio file (.wav, .mp3, .ogg, .flac, .m4a, .aif)');
    const stat = fs.statSync(file);
    if (stat.size > maxAudioBytes) throw new Error('That file is over 1 GB');
    return { name: path.basename(file), bytes: new Uint8Array(fs.readFileSync(file)) };
  },
  // Files in a folder that are audio, for browsing a sample library.
  listAudio(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Give the full path of a folder');
    const out = [];
    const walk = (d, depth) => {
      let list;
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }   // a folder we may not read
      for (const e of list) {
        if (out.length >= 5000) return;
        const p = path.join(d, e.name);
        if (e.isDirectory() && depth < 6 && !e.name.startsWith('.')) walk(p, depth + 1);
        else if (e.isFile() && audioTypes.test(e.name)) out.push({ path: p, bytes: fs.statSync(p).size });
      }
    };
    walk(dir, 0);
    return out;
  },
  reveal(id) { shell.showItemInFolder(path.join(folderOf(id), 'song.json')); },
  async openFolder() {
    const win = BrowserWindow.getFocusedWindow();
    const r = await dialog.showOpenDialog(win, { title: 'Open a song folder', properties: ['openDirectory'], defaultPath: base() });
    if (r.canceled || !r.filePaths[0]) return null;
    const folder = r.filePaths[0];
    if (!fs.existsSync(path.join(folder, 'song.json'))) throw new Error('That folder has no song.json');
    if (path.dirname(folder) === base()) return path.basename(folder);
    remember(folder);
    return folder;
  },
};

// Sampler kits, kept apart from songs for use in any of them: a folder each
// in Documents\Music Maker\Sampler kits, holding kit.json and its WAVs.
const kitsDir = () => path.join(base(), 'Sampler kits');
const kitName = (name) => {
  const n = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 60);
  if (!n || n === '.' || n === '..') throw new Error('Give the kit a name');
  return n;
};
Object.assign(handlers, {
  saveKit(name, json, files) {
    const dir = path.join(kitsDir(), kitName(name));
    if (typeof json !== 'string' || !Array.isArray(files)) throw new Error('Bad kit');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) {
      if (!/^[^\\/:*?"<>|]+\.wav$/i.test(String(f.name)) || !(f.bytes instanceof Uint8Array)) throw new Error('Bad kit sample');
      writeAtomic(path.join(dir, f.name), f.bytes);
    }
    writeAtomic(path.join(dir, 'kit.json'), json);
  },
  listKits() {
    const out = [];
    try {
      for (const d of fs.readdirSync(kitsDir(), { withFileTypes: true })) {
        const file = path.join(kitsDir(), d.name, 'kit.json');
        if (d.isDirectory() && fs.existsSync(file)) out.push({ name: d.name, modified: fs.statSync(file).mtimeMs });
      }
    } catch { /* no kits yet */ }
    return out.sort((a, b) => b.modified - a.modified);
  },
  readKit(name) {
    const dir = path.join(kitsDir(), kitName(name));
    const json = fs.readFileSync(path.join(dir, 'kit.json'), 'utf8');
    const files = fs.readdirSync(dir).filter(f => /\.wav$/i.test(f)).map(f => ({ name: f, bytes: new Uint8Array(fs.readFileSync(path.join(dir, f))) }));
    return { json, files };
  },
  revealKits() { fs.mkdirSync(kitsDir(), { recursive: true }); return shell.openPath(kitsDir()); },
});

function registerSongFiles() {
  ipcMain.on('songs:where', e => { e.returnValue = base(); });
  for (const [name, fn] of Object.entries(handlers))
    ipcMain.handle(`songs:${name}`, (_e, ...args) => fn(...args));
}

module.exports = { registerSongFiles, songsFolder: base };
