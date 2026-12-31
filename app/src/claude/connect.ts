// What an AI app is given to start the MCP server (electron/connect.cjs).
export interface Connection {
  command: string | null;      // the exe that runs it; null in a copy with no lasting path (portable, or a Mac one not in Applications)
  server: string;
  extension: string | null;    // Music-Maker.mcpb, for the Claude desktop app
}

// How things stand with one AI app (electron/ai-apps.cjs).
export interface AiStatus {
  state: 'missing' | 'off' | 'on' | 'broken' | 'unreadable';
  file: string | null;         // its settings file
  extension: boolean;          // Claude has our extension, which does the same job
}
export type AiId = 'claude' | 'chatgpt';

export const serverName = 'music-maker';
// Makes the app's exe run as plain Node.
export const variable = { name: 'ELECTRON_RUN_AS_NODE', value: '1' };

// The command that adds the server to a terminal AI app, for PowerShell, cmd or a Mac's Terminal.
// PowerShell can drop the "--" on its way to an npm-installed program, so the
// words before it are in an order that still reads right without it: Claude
// Code's -e would otherwise take the exe as another variable.
export function terminalCommand(client: 'claude' | 'codex', command: string, server: string): string {
  const set = `${variable.name}=${variable.value}`;
  const start = client === 'claude' ? `claude mcp add -e ${set} --scope user ${serverName}` : `codex mcp add ${serverName} --env ${set}`;
  return `${start} -- "${command}" "${server}"`;
}
