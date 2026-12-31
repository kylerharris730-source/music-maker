// Adds this app to the settings of the Claude and ChatGPT desktop apps, and
// takes it out again (the Connect buttons in app/src/ui/connect.ts).
//
//   Claude    claude_desktop_config.json, "mcpServers". Claude reads the file
//             again before it saves, and keeps entries that others added.
//   ChatGPT   ~/.codex/config.toml, [mcp_servers.<name>]. Shared with Codex.
//
// Only our own entry is ever changed. A file that can't be read for certain is
// left alone, and the last version is kept beside it before each change.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAME = 'music-maker';
const EXTENSION = 'local.mcpb.kyler.music-maker';      // the id Claude gives our .mcpb
const BACKUP = '.before-music-maker';

// Tests, and the app when it runs with a throwaway profile, use folders of their own.
function realPlaces(env = process.env, platform = process.platform, user = os.homedir()) {
  const p = env.MUSIC_MAKER_PROFILE;
  const home = p ? path.join(p, 'home') : user;
  const support = !p && platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : null;
  return {
    local: p ? path.join(p, 'local') : support || env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
    roaming: p ? path.join(p, 'roaming') : support || env.APPDATA || path.join(home, 'AppData', 'Roaming'),
    codex: (!p && env.CODEX_HOME) || path.join(home, '.codex'),
  };
}

const list = folder => { try { return fs.readdirSync(folder); } catch { return []; } };
const modified = file => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);

// Claude has kept its settings in three places, by version and by how it was
// installed (on a Mac only one), and an old folder can stay behind: the one in use changed last.
function claudeFolder({ local, roaming }) {
  const found = [
    ...list(path.join(local, 'Claude-Data')).filter(n => /^claude_/i.test(n)).map(n => path.join(local, 'Claude-Data', n)),
    ...list(path.join(local, 'Packages')).filter(n => /^claude_/i.test(n)).map(n => path.join(local, 'Packages', n, 'LocalCache', 'Roaming', 'Claude')),
    path.join(roaming, 'Claude'),
  ].filter(f => fs.existsSync(f));
  const used = f => Math.max(...['claude_desktop_config.json', 'Local State', 'Preferences'].map(n => modified(path.join(f, n))));
  return found.map(f => [f, used(f)]).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

class Unreadable extends Error {}

const readText = file => {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};

// Written beside the file and moved over it, so a crash can't leave half of it.
function replaceFile(file, text) {
  try { file = fs.realpathSync(file); } catch { /* a new file */ }
  if (fs.existsSync(file)) fs.copyFileSync(file, file + BACKUP);
  const next = `${file}.music-maker-new`;
  try {
    fs.writeFileSync(next, text);
    fs.renameSync(next, file);
  } finally { fs.rmSync(next, { force: true }); }
}

// ---------- Claude: JSON ----------

function readJson(text) {
  if (text === null || !text.trim()) return {};
  let config;
  try { config = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Unreadable(); }
  if (!isObject(config) || (config.mcpServers != null && !isObject(config.mcpServers))) throw new Unreadable();
  return config;
}

function editJson(text, server) {
  const { mcpServers, ...rest } = readJson(text);
  const servers = { ...mcpServers };
  if (server) servers[NAME] = server; else delete servers[NAME];
  return JSON.stringify({ ...rest, ...(Object.keys(servers).length ? { mcpServers: servers } : {}) }, null, 2) + '\n';
}

// ---------- ChatGPT and Codex: TOML ----------

const KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')`;
const PATH = `${KEY}(?:[ \\t]*\\.[ \\t]*${KEY})*`;
const HEADER = new RegExp(`\\[\\[?[ \\t]*(${PATH})[ \\t]*\\]\\]?[ \\t]*(?:#[^\\n]*)?\\r?(?=\\n|$)`, 'y');
const ASSIGN = new RegExp(`(${PATH})[ \\t]*=`, 'y');
const STRING = /"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/g;
const unquote = s => s[0] === '"' ? JSON.parse(s) : s[0] === "'" ? s.slice(1, -1) : s;
const keys = p => p.match(new RegExp(KEY, 'g')).map(unquote);

// The tables of a TOML file: where each starts and ends, and the text of its
// values. Not a full reader. It follows strings, comments and brackets, so a
// "[" inside a value is never taken for a table, and gives up on anything else.
function readToml(text) {
  const tables = [{ path: [], start: 0, body: 0, end: text.length, values: [] }];
  let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  const skip = re => { re.lastIndex = i; const m = re.exec(text); if (m) i = re.lastIndex; return m; };
  while (i < text.length) {
    if (skip(/[ \t\r\n]+/y) || skip(/#[^\n]*/y)) continue;
    const start = i;
    const header = skip(HEADER);
    if (header) {
      tables.at(-1).end = start;
      tables.push({ path: keys(header[1]), start, body: i, end: text.length, values: [] });
      continue;
    }
    const key = skip(ASSIGN);
    if (!key) throw new Unreadable();
    const from = i;
    for (let depth = 0; i < text.length && (depth > 0 || text[i] !== '\n');) {
      if (skip(/"""(?:[^\\]|\\[^])*?"{3,5}/y) || skip(/'''[^]*?'{3,5}/y) || skip(/"(?!"")(?:[^"\\\n]|\\.)*"/y) || skip(/'(?!'')[^'\n]*'/y) || skip(/#[^\n]*/y)) continue;
      const c = text[i++];
      if (c === '"' || c === "'") throw new Unreadable();
      if (c === '[' || c === '{') depth++;
      if ((c === ']' || c === '}') && --depth < 0) throw new Unreadable();
      if (i === text.length && depth) throw new Unreadable();
    }
    const table = tables.at(-1);
    table.values.push({ path: keys(key[1]), text: text.slice(from, i), end: i });
  }
  return tables;
}

const ours = t => t.path[0] === 'mcp_servers' && t.path[1] === NAME;

// Our tables. An entry someone wrote inline has no table to replace, so that is refused.
function ourTables(text) {
  const tables = readToml(text);
  for (const t of tables) for (const v of t.values) {
    const full = [...t.path, ...v.path];
    if (!ours(t) && full[0] === 'mcp_servers' && (full.length === 1 || full[1] === NAME)) throw new Unreadable();
  }
  return tables.filter(ours);
}

function tomlEntry(text) {
  const tables = ourTables(text);
  if (!tables.length) return null;
  const value = name => tables.find(t => t.path.length === 2)?.values.find(v => v.path.length === 1 && v.path[0] === name)?.text ?? '';
  const strings = name => (value(name).match(STRING) ?? []).map(unquote);
  return { command: strings('command')[0] ?? '', args: strings('args'), off: /^\s*false\b/.test(value('enabled')) };
}

function editToml(before, server) {
  let text = before ?? '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  // What the user allowed for our tools stays when the entry is only renewed.
  const go = ourTables(text).filter(t => !server || t.path.length === 2 || t.path[2] === 'env');
  for (const t of go.reverse()) {
    // Up to its last value: comments after that are the next table's.
    let end = t.values.at(-1)?.end ?? t.body;
    const after = /[ \t\r]*(?:\n[ \t\r]*(?=\n|$))*\n?/y;
    after.lastIndex = end;
    after.exec(text);
    end = after.lastIndex || end;
    const rest = text.slice(end);
    text = text.slice(0, t.start);
    text = rest || !text.trim() ? text + rest : text.trimEnd() + eol;      // without the blank line that set it apart
  }
  if (server) {
    const lines = [`[mcp_servers.${NAME}]`, `command = ${JSON.stringify(server.command)}`, `args = [${server.args.map(a => JSON.stringify(a)).join(', ')}]`,
      '', `[mcp_servers.${NAME}.env]`, ...Object.entries(server.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`)];
    text = (text.trim() ? text.trimEnd() + eol + eol : '') + lines.join(eol) + eol;
  }
  readToml(text);
  return text;
}

// ---------- both ----------

const apps = {
  claude: {
    folder: claudeFolder,
    file: 'claude_desktop_config.json',
    entry: text => {
      const e = readJson(text).mcpServers?.[NAME];
      return isObject(e) ? { command: String(e.command ?? ''), args: Array.isArray(e.args) ? e.args.map(String) : [], off: false } : null;
    },
    edit: editJson,
  },
  chatgpt: {
    folder: ({ codex }) => fs.existsSync(codex) ? codex : null,
    file: 'config.toml',
    entry: text => tomlEntry(text ?? ''),
    edit: editToml,
  },
};

// Claude's own copy of our extension, if it is installed and switched on.
function hasExtension(folder) {
  if (!fs.existsSync(path.join(folder, 'Claude Extensions', EXTENSION))) return false;
  try { return JSON.parse(fs.readFileSync(path.join(folder, 'Claude Extensions Settings', `${EXTENSION}.json`), 'utf8')).isEnabled !== false; } catch { return true; }
}

// The programs an entry names can go, when a copy of this app is moved or removed.
const works = ({ command, args }) => [command, args[0] ?? ''].every(p => !path.isAbsolute(p) || fs.existsSync(p)) && !!command;

// state: 'missing' (the AI app isn't here), 'off', 'on', 'broken' (points at
// something gone) or 'unreadable' (its settings can't be changed safely).
function status(id, places = realPlaces()) {
  const app = apps[id];
  const folder = app.folder(places);
  if (!folder) return { state: 'missing', file: null, extension: false };
  const file = path.join(folder, app.file);
  const extension = id === 'claude' && hasExtension(folder);
  try {
    const entry = app.entry(readText(file));
    return { state: !entry || entry.off ? 'off' : works(entry) ? 'on' : 'broken', file, extension };
  } catch { return { state: 'unreadable', file, extension }; }
}

// server: { command, args, env } to connect, null to disconnect. Gives the new status.
function setConnected(id, server, places = realPlaces()) {
  const before = status(id, places);
  if (before.state === 'missing' || before.state === 'unreadable') return before;
  const text = readText(before.file);
  if (!server && (text === null || !apps[id].entry(text))) return before;
  const next = apps[id].edit(text, server);
  if (next !== text) replaceFile(before.file, next);
  return status(id, places);
}

module.exports = { status, setConnected, realPlaces, editJson, editToml, tomlEntry };
