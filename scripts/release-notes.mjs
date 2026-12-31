// Prints one version's notes from CHANGELOG.md, for its GitHub release:
//   node scripts/release-notes.mjs 0.1.1
// A test version (0.2.0-beta.1) has the notes of the version it leads to.
// Fails if the changelog has no section for that version.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.argv[2]?.replace(/-.*/, '');
const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'CHANGELOG.md'), 'utf8');
const section = text.split(/^## /m).find(s => s.split(/\s/)[0] === version);
if (!version || !section) {
  console.error(`CHANGELOG.md has no "## ${version}" section: add one before releasing.`);
  process.exit(1);
}
console.log(section.slice(section.indexOf('\n') + 1).trim());
