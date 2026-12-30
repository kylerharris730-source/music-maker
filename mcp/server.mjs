#!/usr/bin/env node
// Music Maker's MCP server: lets a Claude session work on the song open in the
// desktop app. It speaks MCP over stdio (one JSON-RPC message a line) and
// passes each tool call to the app's local port, whose address and token the
// app writes to %APPDATA%\music-maker\claude-bridge.json when it starts.
//
// It reaches AI apps three ways, the first two with no Node.js to install:
//   - Music-Maker.mcpb, an extension for the Claude desktop app, which has its
//     own Node (scripts/build-mcpb.mjs);
//   - the installed app's own exe run as Node with ELECTRON_RUN_AS_NODE=1, on the
//     copy in its resources\mcp folder. Connect AI in the app shows the values;
//   - the project's .mcp.json, for Claude Code sessions in this folder.
//
// No dependencies: Node 18 or later. index.mjs starts it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { tools } from './tools.mjs';

export function bridgeFile() {
  if (process.env.MUSIC_MAKER_BRIDGE) return process.env.MUSIC_MAKER_BRIDGE;
  // Some AI apps start their servers without APPDATA in the environment.
  const folder = { win32: 'AppData/Roaming', darwin: 'Library/Application Support' }[process.platform] ?? '.config';
  const appData = process.env.APPDATA || join(homedir(), folder);
  return join(appData, 'music-maker', 'claude-bridge.json');
}

// Calls a tool in the running app. Throws with a readable message if the app is not open.
export async function callApp(tool, args) {
  let bridge;
  try { bridge = JSON.parse(readFileSync(bridgeFile(), 'utf8')); } catch {
    throw new Error('Music Maker is not running: open it, then try again.');
  }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${bridge.port}/call`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ tool, args }),
    });
  } catch {
    throw new Error('Music Maker is not answering: it may have closed. Open it again and retry.');
  }
  const body = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!body.ok) throw new Error(body.error);
  return body.result;
}

// The running app's own list of tools, which may be newer than this copy: the
// Claude extension stays as it was installed while the app updates itself.
async function currentTools() {
  try {
    const bridge = JSON.parse(readFileSync(bridgeFile(), 'utf8'));
    const res = await fetch(`http://127.0.0.1:${bridge.port}/tools`, { headers: { authorization: `Bearer ${bridge.token}` }, signal: AbortSignal.timeout(2000) });
    const list = (await res.json()).tools;
    if (Array.isArray(list) && list.length) return list;
  } catch { /* not open, or an older app */ }
  return tools;
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => { if (id !== undefined) send({ jsonrpc: '2.0', id, result }); };
  const fail = (code, message) => { if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code, message } }); };
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'music-maker', version: '0.1.0' },
        instructions: 'Tools for the song open in Music Maker, a music app with a 6-operator FM synth (160 DX7/FM-1 sounds), recorded instruments, modular racks and an 808 drum kit, used to make music for the game Cinderlift. '
          + 'Read the song first. Every change is one undo step the person sees live. Use listen for WAV previews if your client supports audio, and analyze for loudness, balance, clashes and key. '
          + 'Times are beats (quarter notes) from the song start; bar 1 is beat 0. Pitches: 60 = C4. Drums: kick 36, snare 38, clap 39, closed hat 42, open hat 46, crash 49, toms 41/45/48, rim 37, cowbell 56. '
          + 'Samples: audio tracks play recordings on the timeline; sampler tracks chop a sample across 16 pads (notes C4-D#5) or pitch it across the keyboard. Use the samples tool to import files, look at spectrograms and chop.',
      });
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: await currentTools() });
    case 'tools/call': {
      const name = params?.name;
      const known = list => list.some(t => t.name === name);
      if (!known(tools) && !known(await currentTools())) return fail(-32602, `Unknown tool ${name}`);
      try {
        const result = await callApp(name, params?.arguments ?? {});
        if (name === 'listen') {
          const { audio, ...rest } = result;
          if (!audio?.data) throw new Error('No audio returned by Music Maker');
          return reply({ content: [{ type: 'audio', data: audio.data, mimeType: audio.mimeType }, { type: 'text', text: JSON.stringify(rest, null, 1) }] });
        }
        if (result && typeof result === 'object' && result.image?.data) {
          const { image, ...rest } = result;
          return reply({ content: [{ type: 'image', data: image.data, mimeType: image.mimeType ?? 'image/png' }, { type: 'text', text: JSON.stringify(rest, null, 1) }] });
        }
        return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] });
      } catch (err) {
        return reply({ content: [{ type: 'text', text: err.message }], isError: true });
      }
    }
    default:
      if (id !== undefined) fail(-32601, `Method not found: ${method}`);
  }
}

export function serve() {
  const lines = createInterface({ input: process.stdin });
  lines.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    void handle(msg);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve();
