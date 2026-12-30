// Gives the page a narrow file API for songs: nothing else of Node or the disk.
const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(`songs:${name}`, ...args);
contextBridge.exposeInMainWorld('songFiles', {
  where: ipcRenderer.sendSync('songs:where'),
  list: call('list'), read: call('read'), write: call('write'), create: call('create'),
  rename: call('rename'), backup: call('backup'), remove: call('remove'), reveal: call('reveal'),
  openFolder: call('openFolder'),
  writeSample: call('writeSample'), readSample: call('readSample'), readAudio: call('readAudio'), listAudio: call('listAudio'),
  partStart: call('partStart'), partPlace: call('partPlace'), partAppend: call('partAppend'), partFinish: call('partFinish'), partDrop: call('partDrop'), recoverParts: call('recoverParts'),
  saveVersion: call('saveVersion'), versions: call('versions'), readVersion: call('readVersion'), copy: call('copy'),
  chooseAudio: call('chooseAudio'), chooseFolder: call('chooseFolder'),
  saveKit: call('saveKit'), listKits: call('listKits'), readKit: call('readKit'), revealKits: call('revealKits'),
});

// Cinderlift's music folder, and save/open dialogs for exports (game.cjs).
const game = (name) => (...args) => ipcRenderer.invoke(`game:${name}`, ...args);
contextBridge.exposeInMainWorld('gameMusic', {
  find: game('find'), known: game('known'), pick: game('pick'), write: game('write'), revealBackups: game('revealBackups'), reveal: game('reveal'),
});
const file = (name) => (...args) => ipcRenderer.invoke(`files:${name}`, ...args);
contextBridge.exposeInMainWorld('exportFiles', {
  save: file('save'), open: file('open'), reveal: file('reveal'),
  pickFolder: file('pickFolder'), writeInto: file('writeInto'), revealFolder: file('revealFolder'),
});

// Tool calls from Claude (claude.cjs), answered by the page.
contextBridge.exposeInMainWorld('claudeBridge', {
  onCall: (cb) => { ipcRenderer.on('claude:call', async (_e, m) => {
    try {
      const result = await cb(m.tool, m.args);
      ipcRenderer.send('claude:result', { id: m.id, ok: true, result: JSON.parse(JSON.stringify(result ?? null)) });
    } catch (err) {
      ipcRenderer.send('claude:result', { id: m.id, ok: false, error: err && err.message ? err.message : String(err) });
    }
  }); ipcRenderer.send('claude:ready'); },
});

// What an AI app needs to reach this one (connect.cjs).
contextBridge.exposeInMainWorld('aiConnection', {
  get: () => ipcRenderer.sendSync('connect:get'),
  status: () => ipcRenderer.invoke('connect:status'),
  set: (id, on) => ipcRenderer.invoke('connect:set', id, on),
  copy: (text) => ipcRenderer.invoke('connect:copy', text),
  showExtension: () => ipcRenderer.invoke('connect:showExtension'),
});

// Updates from GitHub (updater.cjs).
contextBridge.exposeInMainWorld('appUpdates', {
  get: () => ipcRenderer.sendSync('updates:get'),
  onChange: (cb) => ipcRenderer.on('updates:state', (_e, s) => cb(s)),
  check: () => ipcRenderer.invoke('updates:check'),
  setAuto: (on) => ipcRenderer.invoke('updates:setAuto', on),
  download: () => ipcRenderer.invoke('updates:download'),
  restart: () => ipcRenderer.invoke('updates:restart'),
  openPage: () => ipcRenderer.invoke('updates:openPage'),
});

// The window asks the page to finish saving before it closes.
contextBridge.exposeInMainWorld('appEvents', {
  // Answers { ok, error }: whether the song on disk now matches the song open.
  onFlush: (cb) => ipcRenderer.on('app:flush', async () => {
    let result = { ok: false, error: 'The page did not finish saving' };
    try {
      const r = await cb();
      result = { ok: !!(r && r.ok), error: r && r.error ? String(r.error) : null };
    } catch (err) {
      result = { ok: false, error: (err && err.message) || String(err) };
    } finally { ipcRenderer.send('app:flushed', result); }
  }),
});
