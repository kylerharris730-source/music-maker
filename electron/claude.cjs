// The Claude interface's door into the app. A local HTTP port (127.0.0.1 only)
// takes tool calls from the MCP server (mcp/server.mjs) and hands them to the
// page, which runs them against the open song (app/src/claude/bridge.ts). It
// also gives this version's list of tools, for a server from an older version.
//
// The port and a random token are written to <userData>/claude-bridge.json
// each time the app starts; a call without the token is refused. The file is
// removed when the app quits.
const { app, ipcMain } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { serverFolder } = require('./connect.cjs');

const bridgeFile = () => path.join(app.getPath('userData'), 'claude-bridge.json');

function startClaudeBridge(getWindow) {
  const token = crypto.randomBytes(24).toString('hex');
  const pending = new Map();
  let next = 1;
  ipcMain.on('claude:result', (_e, m) => {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
  });
  // The page says when it is listening (and again after every reload); a call
  // that comes sooner waits for that, rather than being lost.
  let ready = false;
  let waiting = [];
  const watched = new WeakSet();
  ipcMain.on('claude:ready', () => { ready = true; for (const w of waiting) w(); waiting = []; });
  const whenReady = (win) => {
    if (!watched.has(win.webContents)) {
      watched.add(win.webContents);
      win.webContents.on('did-start-loading', () => { ready = false; });
    }
    if (ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting = waiting.filter(w => w !== go); reject(new Error('The app is still starting; try again in a moment')); }, 30000);
      const go = () => { clearTimeout(timer); resolve(); };
      waiting.push(go);
    });
  };
  const ask = async (tool, args) => {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('The Music Maker window is not open');
    await whenReady(win);
    return send(win, tool, args);
  };
  const send = (win, tool, args) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('The app did not answer within 3 minutes')); }, 180000);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('claude:call', { id, tool, args });
  });
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const wantsTools = req.method === 'GET' && req.url === '/tools';
    if (!wantsTools && (req.method !== 'POST' || req.url !== '/call')) return send(404, { ok: false, error: 'Not found' });
    if (req.headers.authorization !== `Bearer ${token}`) return send(403, { ok: false, error: 'Bad token' });
    if (wantsTools) {
      try { return send(200, { ok: true, tools: (await import(pathToFileURL(path.join(serverFolder, 'tools.mjs')).href)).tools }); }
      catch (err) { return send(500, { ok: false, error: err.message }); }
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 8e6) return send(413, { ok: false, error: 'Too large' });
    }
    let call;
    try { call = JSON.parse(body); } catch { return send(400, { ok: false, error: 'Not JSON' }); }
    try {
      send(200, { ok: true, result: await ask(String(call.tool), call.args ?? {}) });
    } catch (err) {
      send(200, { ok: false, error: err.message });
    }
  });
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    fs.mkdirSync(path.dirname(bridgeFile()), { recursive: true });
    fs.writeFileSync(bridgeFile(), JSON.stringify({ port, token, pid: process.pid, started: new Date().toISOString() }, null, 1));
  });
  app.on('will-quit', () => {
    try {
      const saved = JSON.parse(fs.readFileSync(bridgeFile(), 'utf8'));
      if (saved.token === token) fs.unlinkSync(bridgeFile());
    } catch { /* already gone */ }
    server.close();
  });
}

module.exports = { startClaudeBridge, bridgeFile };
