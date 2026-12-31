// The MCP server as an AI app runs it: a process spoken to over stdio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { terminalCommand } from '../src/claude/connect.ts';
import { keyNames } from '../src/platform.ts';

const root = resolve(import.meta.dirname, '../..');
const index = join(root, 'mcp', 'index.mjs');

// Sends each request in turn and gives back the replies.
async function talk(bridge: string, requests: object[]): Promise<any[]> {
  const child = spawn(process.execPath, [index], { env: { ...process.env, MUSIC_MAKER_BRIDGE: bridge }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const replies = [];
  try {
    for (const [id, r] of requests.entries()) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, ...r }) + '\n');
      replies.push(JSON.parse((await lines.next()).value!));
    }
  } finally { child.kill(); }
  return replies;
}

test('the server lists the running app\'s tools and passes calls to it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'music-maker-connect-'));
  const app = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer secret');
    let body = '';
    for await (const c of req) body += c;
    res.end(JSON.stringify(req.url === '/tools' ? { ok: true, tools: [{ name: 'newer_tool', inputSchema: { type: 'object' } }] } : { ok: true, result: JSON.parse(body) }));
  });
  await new Promise<void>(r => app.listen(0, '127.0.0.1', r));
  try {
    const bridge = join(folder, 'claude-bridge.json');
    writeFileSync(bridge, JSON.stringify({ port: (app.address() as AddressInfo).port, token: 'secret' }));
    const [list, call, unknown] = await talk(bridge, [
      { method: 'tools/list' },
      { method: 'tools/call', params: { name: 'newer_tool', arguments: { a: 1 } } },
      { method: 'tools/call', params: { name: 'no_such_tool' } },
    ]);
    assert.deepEqual(list.result.tools.map((t: { name: string }) => t.name), ['newer_tool']);
    assert.deepEqual(JSON.parse(call.result.content[0].text), { tool: 'newer_tool', args: { a: 1 } });
    assert.match(unknown.error.message, /Unknown tool/);
  } finally {
    app.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('with the app closed it still lists its tools, and a call says to open the app', async () => {
  const [list, call] = await talk(join(tmpdir(), 'no-such-folder', 'claude-bridge.json'), [{ method: 'tools/list' }, { method: 'tools/call', params: { name: 'song' } }]);
  assert.ok(list.result.tools.some((t: { name: string }) => t.name === 'song'));
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /not running: open it/);
});

test('without APPDATA the server looks where the app keeps its settings', { skip: !['win32', 'darwin'].includes(process.platform) }, () => {
  const { APPDATA: _, MUSIC_MAKER_BRIDGE: __, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', "import { bridgeFile } from './mcp/server.mjs'; process.stdout.write(bridgeFile());"], { cwd: root, env, encoding: 'utf8' });
  const settings = process.platform === 'darwin' ? join('Library', 'Application Support') : join('AppData', 'Roaming');
  assert.equal(r.stdout, join(homedir(), settings, 'music-maker', 'claude-bridge.json'), r.stderr);
});

test('shortcuts are named for the keyboard they are on', () => {
  assert.equal(keyNames('Ctrl+Z, Ctrl+Shift+Z', true), 'Cmd+Z, Cmd+Shift+Z');
  assert.equal(keyNames('Alt+wheel, or Ctrl+wheel over the keys', true), 'Option+wheel, or Cmd+wheel over the keys');
  assert.equal(keyNames('Shift+R', true), 'Shift+R');
  assert.equal(keyNames('Ctrl+Z', false), 'Ctrl+Z');
});

test('the terminal commands quote the paths', () => {
  assert.equal(terminalCommand('claude', 'C:\\A b\\Music Maker.exe', 'C:\\A b\\index.mjs'),
    'claude mcp add -e ELECTRON_RUN_AS_NODE=1 --scope user music-maker -- "C:\\A b\\Music Maker.exe" "C:\\A b\\index.mjs"');
  assert.equal(terminalCommand('codex', 'C:\\A b\\Music Maker.exe', 'C:\\A b\\index.mjs'),
    'codex mcp add music-maker --env ELECTRON_RUN_AS_NODE=1 -- "C:\\A b\\Music Maker.exe" "C:\\A b\\index.mjs"');
});
