// Connecting the Claude and ChatGPT apps: only our own entry may change, and a
// file that can't be read for certain is left alone. All in temporary folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { status, setConnected, realPlaces, editJson, editToml, tomlEntry } = createRequire(import.meta.url)('../../electron/ai-apps.cjs');

const server = { command: process.execPath, args: [import.meta.filename], env: { ELECTRON_RUN_AS_NODE: '1' } };

function places(run: (p: { local: string; roaming: string; codex: string }) => void) {
  const root = mkdtempSync(join(tmpdir(), 'music-maker-ai-'));
  try { run(realPlaces({ MUSIC_MAKER_PROFILE: root })); } finally { rmSync(root, { recursive: true, force: true }); }
}
const put = (folder: string, name: string, text: string) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, name), text); return join(folder, name); };

test('both apps connect at once, and each disconnects without touching the other', () => places(p => {
  const claude = put(join(p.local, 'Claude-Data', 'claude_abc'), 'claude_desktop_config.json', JSON.stringify({ preferences: { a: [1, null] }, mcpServers: { other: { command: 'x' } } }, null, 2));
  const before = '# mine\nmodel = "m"\n\n[mcp_servers.other]\ncommand = \'C:\\x\'\n';
  const codex = put(p.codex, 'config.toml', before);
  assert.equal(status('claude', p).state, 'off');
  assert.equal(setConnected('claude', server, p).state, 'on');
  assert.equal(setConnected('chatgpt', server, p).state, 'on');
  assert.deepEqual(JSON.parse(readFileSync(claude, 'utf8')), { preferences: { a: [1, null] }, mcpServers: { other: { command: 'x' }, 'music-maker': server } });
  assert.ok(readFileSync(codex, 'utf8').startsWith(before));
  assert.equal(readFileSync(`${codex}.before-music-maker`, 'utf8'), before);
  assert.equal(setConnected('claude', null, p).state, 'off');
  assert.equal(status('chatgpt', p).state, 'on');
  assert.deepEqual(JSON.parse(readFileSync(claude, 'utf8')).mcpServers, { other: { command: 'x' } });
  assert.equal(setConnected('chatgpt', null, p).state, 'off');
  assert.equal(readFileSync(codex, 'utf8'), before);
  assert.deepEqual(readdirSync(p.codex).sort(), ['config.toml', 'config.toml.before-music-maker']);
}));

test('without the AI app nothing is made, and without a settings file one is', () => places(p => {
  assert.equal(setConnected('claude', server, p).state, 'missing');
  assert.equal(setConnected('chatgpt', server, p).state, 'missing');
  assert.equal(existsSync(p.codex) || existsSync(p.roaming), false);
  mkdirSync(join(p.roaming, 'Claude'), { recursive: true });
  mkdirSync(p.codex, { recursive: true });
  assert.equal(setConnected('claude', server, p).state, 'on');
  assert.equal(setConnected('chatgpt', server, p).state, 'on');
}));

test('on a Mac their settings are in Application Support and the user folder', () => {
  const p = realPlaces({}, 'darwin', join('/Users', 'someone'));
  const support = join('/Users', 'someone', 'Library', 'Application Support');
  assert.deepEqual(p, { local: support, roaming: support, codex: join('/Users', 'someone', '.codex') });
});

test('of several Claude folders the one in use is chosen', () => places(p => {
  const old = put(join(p.roaming, 'Claude'), 'claude_desktop_config.json', '{}');
  const store = put(join(p.local, 'Packages', 'Claude_abc', 'LocalCache', 'Roaming', 'Claude'), 'claude_desktop_config.json', '{}');
  utimesSync(old, 1000, 1000);
  assert.equal(status('claude', p).file, store);
  utimesSync(store, 500, 500);
  assert.equal(status('claude', p).file, old);
}));

test('a settings file that is not understood is left as it is', () => places(p => {
  const claude = join(p.roaming, 'Claude');
  for (const text of ['{ "a": 1, }', '[]', '{"mcpServers": []}', '{ oops']) {
    const file = put(claude, 'claude_desktop_config.json', text);
    assert.equal(setConnected('claude', server, p).state, 'unreadable', text);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  for (const text of ['a = "open', 'a = [1', 'just words', 'mcp_servers = { a = { command = "x" } }', '[mcp_servers]\nmusic-maker = { command = "x" }', 'mcp_servers.music-maker.command = "x"']) {
    const file = put(p.codex, 'config.toml', text);
    assert.equal(setConnected('chatgpt', server, p).state, 'unreadable', text);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
}));

test('an entry for a copy that has gone asks to be reconnected', () => places(p => {
  put(join(p.roaming, 'Claude'), 'claude_desktop_config.json', editJson('{}', { ...server, command: join(p.roaming, 'gone.exe') }));
  put(p.codex, 'config.toml', editToml('', { ...server, args: [join(p.roaming, 'gone.mjs')] }));
  for (const id of ['claude', 'chatgpt']) {
    assert.equal(status(id, p).state, 'broken');
    assert.equal(setConnected(id, server, p).state, 'on');
  }
}));

test('Claude\'s copy of the extension is noticed, unless it is switched off', () => places(p => {
  const claude = join(p.roaming, 'Claude'), id = 'local.mcpb.kyler.music-maker';
  mkdirSync(join(claude, 'Claude Extensions', id), { recursive: true });
  assert.equal(status('claude', p).extension, true);
  put(join(claude, 'Claude Extensions Settings'), `${id}.json`, '{"isEnabled": false}');
  assert.equal(status('claude', p).extension, false);
}));

test('TOML: values that look like tables, comments, order and line endings survive', () => {
  const text = [
    'notify = [', '  "[mcp_servers.music-maker]", # ]', '  \'x\',', ']', 'note = """', '[mcp_servers.music-maker]', 'command = "no"', '"""', '',
    '[mcp_servers.music-maker] # ours', "command = 'C:\\old \\app.exe'", 'args = ["a", \'b\']', 'enabled = true', '',
    '[mcp_servers."music-maker".env]', 'A = "1"', '', '[mcp_servers.music-maker.tools.song]', 'approval_mode = "approve"', '',
    '# about the next one', '[[hooks]]', 'a = { b = "}" }', '[plugins."x@y"]', 'enabled = true', ''].join('\r\n');
  assert.deepEqual(tomlEntry(text), { command: 'C:\\old \\app.exe', args: ['a', 'b'], off: false });
  const off = editToml(text, null);
  assert.equal(tomlEntry(off), null);
  assert.ok(off.startsWith(text.slice(0, text.indexOf('[mcp_servers.music-maker] # ours'))));
  assert.ok(off.endsWith(text.slice(text.indexOf('# about the next one'))));
  assert.ok(!/approval_mode|A = /.test(off));
  const on = editToml(text, server);
  assert.deepEqual(tomlEntry(on), { command: server.command, args: server.args, off: false });
  assert.match(on, /approval_mode = "approve"/);
  assert.ok(!/[^\r]\n/.test(on));
  assert.equal(editToml(on, server), on);
  assert.equal(tomlEntry('[mcp_servers.music-maker]\ncommand = "x"\nenabled = false').off, true);
});
