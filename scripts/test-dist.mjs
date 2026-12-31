// Checks the packaged app (npm run dist, or dist:mac on a Mac, first) as an AI app would use it. Opens
// release/win-unpacked (release/mac-arm64 or release/mac) on a throwaway profile, reads the values that its
// Connect your AI window shows, starts the server with exactly those, and asks
// it for tools/list and the song. Then it presses both Connect buttons, with
// made-up Claude and ChatGPT folders in that profile, and has both AIs work on
// the song at once. No Node.js is on the server's path.
//   node scripts/test-dist.mjs [screenshot folder]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.platform === 'darwin'
  ? join(root, 'release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Music Maker.app', 'Contents', 'MacOS', 'Music Maker')
  : join(root, 'release', 'win-unpacked', 'Music Maker.exe');
const shots = process.argv[2];
if (!existsSync(exe)) { console.error(`No ${exe}: run npm run ${process.platform === 'darwin' ? 'dist:mac' : 'dist'} first.`); process.exit(1); }

const profile = mkdtempSync(join(tmpdir(), 'music-maker-dist-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`); if (!ok) failed = true; };
// A packaged copy looks for updates: never let this one fetch and install one.
mkdirSync(join(profile, 'user'));
writeFileSync(join(profile, 'user', 'updates.json'), JSON.stringify({ auto: false }));
const claudeFile = join(profile, 'local', 'Claude-Data', 'claude_test', 'claude_desktop_config.json'), codexFile = join(profile, 'home', '.codex', 'config.toml');
for (const [file, text] of [[claudeFile, '{ "preferences": { "kept": true } }'], [codexFile, 'model = "kept"\n']]) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
const { ELECTRON_RUN_AS_NODE: _, ...clean } = process.env;
const app = spawn(exe, ['--remote-debugging-port=0'], { env: { ...clean, MUSIC_MAKER_PROFILE: profile } });
const exited = new Promise(r => app.on('exit', r));

// The page, over Chromium's debugging port.
async function openPage() {
  const port = await new Promise((resolve, reject) => {
    let text = '';
    app.stderr.on('data', d => { text += d; const m = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/); if (m) resolve(m[1]); });
    app.on('exit', code => reject(new Error(`the app closed (${code})\n${text}`)));
    setTimeout(() => reject(new Error(`the app did not start\n${text}`)), 30000).unref();
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) { await sleep(100); target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.startsWith('app://')); }
  const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); });
  let id = 0;
  const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  return {
    async run(expression) {
      const { result, error } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (error) throw new Error(error.message);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
    async shot(name) { if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); },
    close: () => send('Browser.close'),
  };
}

// Starts a server the way an AI app does, with little in its environment.
async function askServer(command, args, env, requests) {
  const child = spawn(command, args, { env: { SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE, MUSIC_MAKER_BRIDGE: join(profile, 'user', 'claude-bridge.json'), ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const timer = setTimeout(() => child.kill(), 30000);
  const ended = new Promise(r => child.on('exit', r));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator](), replies = [];
  for (const [id, r] of requests.entries()) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, ...r }) + '\n');
    const { value, done } = await lines.next();
    if (done) throw new Error('the server closed without answering');
    replies.push(JSON.parse(value).result);
  }
  child.stdin.end();
  const code = await ended;
  clearTimeout(timer);
  return { replies, code };
}

try {
  const page = await openPage();
  // Asked again and again, as the page can still be loading.
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) { await sleep(100); ready = await page.run('!!window.musicMaker?.session.id').catch(() => false); }
  if (!ready) throw new Error('the app did not finish starting');
  const shown = await page.run(`(() => {
    document.querySelector('.connect-button').click();
    const dialog = document.querySelector('dialog.connect');
    dialog.querySelector('.connect-hand').open = true;
    const values = key => [...dialog.querySelectorAll('#connect-' + key + ' code')].map(c => c.textContent);
    const sizes = [...dialog.querySelectorAll('[role=tab]')].map(t => { t.click(); const r = dialog.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(' '); });
    return { claude: values('claude'), chatgpt: values('chatgpt'), terminal: values('terminal'), sizes };
  })()`);
  for (const key of ['claude', 'chatgpt', 'terminal']) { await page.run(`document.querySelector('#connect-tab-${key}').click()`); await page.shot(`connect-${key}`); }
  check(new Set(shown.sizes).size === 1, `the window keeps its place and size on every tab (${shown.sizes[0]})`);
  check(shown.claude.length === 1 && existsSync(shown.claude[0]), `the Claude extension is there: ${shown.claude[0]}`);
  const [name, command, server, variable, value] = shown.chatgpt;
  check(name === 'music-maker' && command === exe && existsSync(server) && !server.includes('.asar'), `the command is ${command}\n      ${server}`);
  check(shown.terminal.length === 2 && shown.terminal.every(t => t.endsWith(`${variable}=${value} -- "${command}" "${server}"`) || t.endsWith(`-- "${command}" "${server}"`) && t.includes(`${variable}=${value} `)), 'the terminal commands carry the same values');

  const { replies: [hello, list, song], code } = await askServer(command, [server], { [variable]: value }, [
    { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { method: 'tools/list' },
    { method: 'tools/call', params: { name: 'song', arguments: {} } },
  ]);
  check(hello.serverInfo.name === 'music-maker' && list.tools.length > 10, `tools/list answers with ${list.tools.length} tools`);
  const read = JSON.parse(song.content[0].text);
  check(!song.isError && Array.isArray(read.tracks), `song reads "${read.title}": ${read.tracks.length} tracks at ${read.tempo} BPM`);
  check(code === 0, 'and the server stops when the AI app closes it');

  await page.run(`document.querySelector('.connect-hand').open = false`);
  const cards = () => page.run(`['claude', 'chatgpt'].map(id => { const c = document.querySelector('#connect-card-' + id), b = c.querySelector('button'), r = document.querySelector('dialog.connect').getBoundingClientRect(); return { state: c.querySelector('.connect-state').textContent, button: b.textContent, note: c.querySelector('.connect-note').textContent, at: [r.y, r.height, b.getBoundingClientRect().x, b.getBoundingClientRect().width, c.offsetHeight].join(' ') }; })`);
  const press = async id => { await page.run(`document.querySelector('#connect-card-${id} button').click()`); await sleep(400); };
  const before = await cards();
  await page.shot('cards-before');
  await press('claude'); await press('chatgpt');
  const both = await cards();
  await page.shot('cards-both');
  check(before.every(c => c.button === 'Connect') && both.every(c => c.state === 'Connected' && c.button === 'Disconnect'), 'both buttons connect, and both stay connected');
  const claudeConfig = JSON.parse(readFileSync(claudeFile, 'utf8')), entry = claudeConfig.mcpServers['music-maker'], toml = readFileSync(codexFile, 'utf8');
  check(claudeConfig.preferences.kept && toml.startsWith('model = "kept"') && entry.command === exe && entry.args[0] === server && toml.includes(JSON.stringify(exe)) && toml.includes(JSON.stringify(server)), 'their settings files hold this app and keep the rest');
  const add = name => [{ method: 'tools/call', params: { name: 'edit', arguments: { commands: [{ type: 'addTrack', kind: 'instrument', soundName: 'E.PIANO 1', name }] } } }, { method: 'tools/call', params: { name: 'song', arguments: {} } }];
  const work = await Promise.all(['From Claude', 'From ChatGPT'].map(n => askServer(entry.command, entry.args, entry.env, add(n))));
  const tracks = await page.run('JSON.stringify(window.musicMaker.state.song.tracks.map(t => t.name))');
  check(work.every(w => !w.replies.some(r => r.isError)) && tracks.includes('From Claude') && tracks.includes('From ChatGPT'), `both AIs change the open song at once: ${tracks}`);
  if (work.some(w => w.replies[0].isError)) console.log(work.map(w => w.replies[0].content[0].text));
  await press('claude');
  const one = await cards();
  check(one[0].button === 'Connect' && one[1].button === 'Disconnect' && !readFileSync(claudeFile, 'utf8').includes('music-maker') && readFileSync(codexFile, 'utf8') === toml, 'disconnecting Claude leaves ChatGPT connected');
  check(new Set([before, both, one].map(s => s.map(c => c.at).join('|'))).size === 1, 'and nothing in the window moves');
  void page.close();
  await Promise.race([exited, sleep(8000)]);
} catch (err) {
  failed = true;
  console.log('FAIL:', err.message);
} finally {
  if (app.exitCode === null) { app.kill(); await exited; }
  await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
