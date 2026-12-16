// Downloads the reference synths the engine is tested against, at pinned
// revisions, and checks every file's SHA-256. They go to build/reference and
// are compiled only into tests. Some FM1 Open files are GPL-3.0: never copy
// them into engine/src.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pins = JSON.parse(await readFile(join(root, 'engine/tests/reference_files.json'), 'utf8'));
const sources = {
  msfa: f => `https://raw.githubusercontent.com/google/music-synthesizer-for-android/f67d41d313b7dc85f6fb99e79e515cc9d208cfff/app/src/main/jni/${f}`,
  fm1: f => `https://raw.githubusercontent.com/m-vave/fm1_open/4c7496daac04a95ff10d1afdcc8f9ead2dbabc41/${f}`,
};

let fetched = 0;
for (const [set, files] of Object.entries(pins)) {
  const dir = join(root, 'build/reference', set);
  await mkdir(dir, { recursive: true });
  for (const [path, sha] of Object.entries(files)) {
    const target = join(dir, basename(path));
    const hash = b => createHash('sha256').update(b).digest('hex');
    if (existsSync(target) && hash(await readFile(target)) === sha) continue;
    const response = await fetch(sources[set](path));
    if (!response.ok) throw new Error(`${set}/${path}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== sha) throw new Error(`${set}/${path}: checksum does not match the pinned file`);
    await writeFile(target, bytes);
    fetched++;
  }
}
console.log(`References ready in build/reference (${fetched} downloaded).`);
