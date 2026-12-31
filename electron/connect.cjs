// What an AI app needs to start the MCP server, for the Connect your AI window
// (app/src/ui/connect.ts), which can put it in the app's settings (ai-apps.cjs)
// or show it to be pasted.
//
// The installed app runs the server with its own exe: ELECTRON_RUN_AS_NODE=1
// makes that a plain Node. The server is in resources\mcp, outside the asar.
// Updates replace both in place, so the paths stay right. The portable copy
// unpacks to a temporary folder that goes when it closes, so it has no
// command to give, only the Claude extension. Nor has a Mac copy opened from its
// disk image or straight from Downloads, which macOS runs from a made-up folder.
const { app, clipboard, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { kind } = require('./updater.cjs');
const { status, setConnected } = require('./ai-apps.cjs');

const root = path.join(__dirname, '..');
const serverFolder = app.isPackaged ? path.join(process.resourcesPath, 'mcp') : path.join(root, 'mcp');
const extension = app.isPackaged ? path.join(process.resourcesPath, 'Music-Maker.mcpb') : path.join(root, 'build', 'mcpb', 'Music-Maker.mcpb');

const passing = kind === 'portable' || (process.platform === 'darwin' && /^\/Volumes\/|\/AppTranslocation\//.test(process.execPath));
const command = passing ? null : process.execPath;
const server = path.join(serverFolder, 'index.mjs');
const aiApps = ['claude', 'chatgpt'];

function registerConnect() {
  ipcMain.on('connect:get', e => {
    e.returnValue = {
      command,
      server,
      extension: fs.existsSync(extension) ? extension : null,
    };
  });
  ipcMain.handle('connect:status', () => Object.fromEntries(aiApps.map(id => [id, status(id)])));
  ipcMain.handle('connect:set', (_e, id, on) => {
    if (!aiApps.includes(id) || (on && !command)) throw new Error('Cannot connect that');
    return setConnected(id, on ? { command, args: [server], env: { ELECTRON_RUN_AS_NODE: '1' } } : null);
  });
  ipcMain.handle('connect:copy', (_e, text) => clipboard.writeText(String(text)));
  ipcMain.handle('connect:showExtension', () => shell.showItemInFolder(extension));
}

module.exports = { registerConnect, serverFolder };
