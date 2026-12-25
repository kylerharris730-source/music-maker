// Packs the MCP server as an extension for the Claude desktop app, which runs
// it with its own Node: build/mcpb/Music-Maker.mcpb. The app ships it too
// (package.json's extraResources), and releases carry it. The version is the
// app's and the tools are listed from mcp/tools.mjs.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tools } from '../mcp/tools.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build', 'mcpb'), folder = join(out, 'extension'), file = join(out, 'Music-Maker.mcpb');
const json = path => JSON.parse(readFileSync(join(root, path), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(folder, 'server'), { recursive: true });
for (const f of ['index.mjs', 'server.mjs', 'tools.mjs']) cpSync(join(root, 'mcp', f), join(folder, 'server', f));
cpSync(join(root, 'electron', 'icon.png'), join(folder, 'icon.png'));
writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
  ...json('mcp/manifest.json'), version: json('package.json').version,
  tools: tools.map(({ name, description }) => ({ name, description })),
}, null, 2));
// The packer checks the manifest first, and says what is wrong with it.
const r = spawnSync(process.execPath, [join(root, 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js'), 'pack', folder, file], { encoding: 'utf8' });
if (r.status !== 0) {
  console.error(`${r.stdout}${r.stderr}The Claude extension was not built.`);
  process.exit(1);
}
console.log(`Claude extension: ${file}`);
