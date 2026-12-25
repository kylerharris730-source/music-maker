// What an AI app needs to start the MCP server, for the Connect your AI window
// (app/src/ui/connect.ts).
//
// The installed app runs the server with its own exe: ELECTRON_RUN_AS_NODE=1
// makes that a plain Node. The server is in resources\mcp, outside the asar.
// Updates replace both in place, so the paths stay right. The portable copy
// unpacks to a temporary folder that goes when it closes, so it has no
// command to give, only the Claude extension.
const { app, clipboard, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { kind } = require('./updater.cjs');

const root = path.join(__dirname, '..');
const serverFolder = app.isPackaged ? path.join(process.resourcesPath, 'mcp') : path.join(root, 'mcp');
const extension = app.isPackaged ? path.join(process.resourcesPath, 'Music-Maker.mcpb') : path.join(root, 'build', 'mcpb', 'Music-Maker.mcpb');

function registerConnect() {
  ipcMain.on('connect:get', e => {
    e.returnValue = {
      command: kind === 'portable' ? null : process.execPath,
      server: path.join(serverFolder, 'index.mjs'),
      extension: fs.existsSync(extension) ? extension : null,
    };
  });
  ipcMain.handle('connect:copy', (_e, text) => clipboard.writeText(String(text)));
  ipcMain.handle('connect:showExtension', () => shell.showItemInFolder(extension));
}

module.exports = { registerConnect, serverFolder };
