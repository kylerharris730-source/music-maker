// Calls one of the Claude interface's tools in the running app, from a terminal:
//   node scripts/claude-call.mjs song
//   node scripts/claude-call.mjs write_part '{"track":"Bass","bar":1,"notes":[...]}'
//   node scripts/claude-call.mjs edit @commands.json      (arguments from a file)
// The same calls the MCP server makes; handy for trying the tools by hand.
import { readFileSync } from 'node:fs';
import { callApp } from '../mcp/server.mjs';
import { tools } from '../mcp/tools.mjs';

const [tool, raw] = process.argv.slice(2);
if (!tool || !tools.some(t => t.name === tool)) {
  console.log(`Tools: ${tools.map(t => t.name).join(', ')}`);
  process.exit(tool ? 1 : 0);
}
const args = !raw ? {} : raw.startsWith('@') ? JSON.parse(readFileSync(raw.slice(1), 'utf8')) : JSON.parse(raw);
try {
  console.log(JSON.stringify(await callApp(tool, args), null, 1));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
