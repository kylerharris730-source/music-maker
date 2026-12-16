// Runs em++ from an emsdk install: $EMSDK, or ~/emsdk. Calls em++.py with
// emsdk's own Python, which works on Windows where the em++ wrapper may not.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function emxx(args, cwd) {
  const sdk = process.env.EMSDK || join(homedir(), 'emsdk');
  const script = join(sdk, 'upstream/emscripten/em++.py');
  if (!existsSync(script)) {
    // No emsdk folder: use an em++ on the path (the release workflow's).
    console.log(`No emsdk at ${sdk}; trying em++ on the path`);
    execFileSync('em++', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    return;
  }
  const pyDir = join(sdk, 'python');
  const versions = existsSync(pyDir) ? readdirSync(pyDir) : [];
  const python = versions.length ? join(pyDir, versions.sort().at(-1), process.platform === 'win32' ? 'python.exe' : 'bin/python3') : 'python3';
  const env = { ...process.env, EM_CONFIG: join(sdk, '.emscripten') };
  execFileSync(python, [script, ...args], { cwd, stdio: 'inherit', env });
}
