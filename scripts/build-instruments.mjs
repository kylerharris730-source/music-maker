// Builds the recorded instruments in app/public/instruments from the Versilian
// Community Sample Library (CC0): chosen notes, measured for pitch, trimmed,
// looped where a note has to hold, levelled and compressed. The results are
// committed, so only run this to add one, or to change one under a new version
// number: songs play the recordings from the app, by instrument and version, so
// a version that has been released must stay as it is.
//   node scripts/build-instruments.mjs <VCSL folder> [id...]     (needs ffmpeg)
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteInName } from '../app/src/audio/sampletools.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'app/public/instruments');
const rate = 44100;

// from: the folder. is: which files. layers: [part of the name, lowest and
// highest velocity]. every: semitones between the notes kept. seconds: at
// middle C; lower notes get longer, higher ones shorter. as: the true pitch is
// this far above the note in the file's name (12 unless it says otherwise: most
// of the library calls middle C "C3"). loop: held notes go round.
// trust: bells, whose pitch a measurement gets wrong.
const list = [
  { id: 'grand', name: 'Grand Piano', category: 'Keys', about: 'A Steinway B: warm when played softly, bright above velocity 84', from: 'Keys/Pianos/Grand Piano, Steinway B/Sus', layers: [['_vl2_', 1, 84], ['_vl4_', 85, 127]], as: 0, every: 6, seconds: 6.5, release: 0.25 },
  { id: 'upright', name: 'Soft Upright', category: 'Keys', about: 'A Knight upright played gently, close and homely', from: 'Keys/Pianos/Upright Piano, Knight/Sustains', is: /_vl1_rr1_/, every: 5, seconds: 5.5, release: 0.2 },
  { id: 'harpsichord', name: 'Harpsichord', category: 'Keys', about: 'A French harpsichord. Velocity does nothing on a real one', from: 'Keys/Harpsichords/Harpsichord, French/Sustains', is: /_rr1_/, every: 4, seconds: 4, release: 0.12 },
  { id: 'organ-quiet', name: 'Church Organ, quiet', category: 'Organ', about: 'Soft flue pipes in a real church', from: 'Keys/Organs/Pipe Organ/Quiet', every: 6, seconds: 4.5, loop: true, release: 0.35 },
  { id: 'organ-full', name: 'Church Organ, full', category: 'Organ', about: 'The same organ with the loud stops out', from: 'Keys/Organs/Pipe Organ/Loud', every: 6, seconds: 4.5, loop: true, release: 0.4 },
  { id: 'organ-small', name: 'Small Organ', category: 'Organ', about: 'One rank of a small renaissance organ: breathy and plain', from: "Keys/Organs/Renaissance Organ/8'", every: 6, seconds: 4, loop: true, release: 0.2 },
  { id: 'harp', name: 'Concert Harp', category: 'Strings', about: 'Plucked, left to ring', from: 'Strings/Concert Harp', is: /_(mf|mp|p)\d|_E1_f/, as: 0, every: 4, seconds: 5, release: 0.6 },
  { id: 'zither', name: 'Đàn Tranh', category: 'Strings', about: 'A Vietnamese zither: bright, quick and singing', from: 'Strings/Dan Tranh/Normal', is: /_mf_/, every: 4, seconds: 4, release: 0.4 },
  { id: 'psaltery', name: 'Bowed Psaltery', category: 'Strings', about: 'Thin bowed strings with a cold edge', from: 'Strings/Psaltery, Bowed and Plucked/LongBow', every: 3, seconds: 4, loop: true, attack: 0.03, release: 0.5 },
  { id: 'vibraphone', name: 'Vibraphone', category: 'Bells & Mallets', about: 'Soft mallets, ringing', from: 'Mallets/Vibraphone/Soft Mallets', is: /_v2_/, every: 5, seconds: 5, release: 0.7 },
  { id: 'marimba', name: 'Marimba', category: 'Bells & Mallets', about: 'Wooden bars, medium mallets', from: 'Mallets/Marimba', is: /_med_/, every: 4, seconds: 2.2, release: 0.3 },
  { id: 'xylophone', name: 'Xylophone', category: 'Bells & Mallets', about: 'Dry and wooden, for high runs', from: 'Mallets/Xylophone/Medium Mallets', is: /_ff_/, every: 5, seconds: 2, release: 0.25 },
  { id: 'glockenspiel', name: 'Glockenspiel', category: 'Bells & Mallets', about: 'Small steel bars, high and clear', from: 'Mallets/Glockenspiel', is: /_medium_/, every: 5, seconds: 9, release: 1 },
  { id: 'handchimes', name: 'Hand Chimes', category: 'Bells & Mallets', about: 'Mellow metal tubes, rounder than bells', from: 'Mallets/Hand Chimes', every: 4, seconds: 7, release: 0.8 },
  { id: 'tubular', name: 'Tubular Bells', category: 'Bells & Mallets', about: 'Church bells for a stage', from: 'Mallets/Tubular Bells 1', is: /_(ff|f|fff)_/, every: 2, seconds: 6, release: 1.2, trust: true },
  { id: 'glasses', name: 'Wine Glasses', category: 'Bells & Mallets', about: 'Rubbed rims: a slow, icy swell', from: 'Mallets/Wine Glasses/Sustains/Slow', every: 2, seconds: 7, loop: true, attack: 0.05, release: 0.9 },
  { id: 'recorder', name: 'Alto Recorder', category: 'Woodwind', about: 'A baroque alto recorder, without vibrato', from: 'Wind/Recorders/Baroque Alto Recorder/Sustain', every: 3, seconds: 3.2, loop: true, release: 0.12 },
  { id: 'ocarina', name: 'Ocarina', category: 'Woodwind', about: 'A small clay ocarina, round and hollow', from: 'Wind/Ocarinas/Ocarina, Small/Sustain', every: 3, seconds: 3.2, loop: true, release: 0.12 },
  { id: 'tenor-sax', name: 'Tenor Saxophone', category: 'Woodwind', about: 'Held notes without vibrato', from: 'Wind/Saxophones/Tenor Saxophone/Non-Vibrato', is: /_vl2_/, every: 4, seconds: 3.2, loop: true, release: 0.14 },
];

const library = resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(join(library, 'LICENSE'))) { console.error('Give the folder the Versilian Community Sample Library is in'); process.exit(1); }
const only = process.argv.slice(3);

let running = 0;
const waiting = [];
const ffmpeg = async (args, input) => {
  if (running >= Math.max(2, cpus().length >> 1)) await new Promise(go => waiting.push(go));
  running++;
  try {
    return await new Promise((done, fail) => {
      const p = spawn('ffmpeg', ['-v', 'error', ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
      const parts = [];
      p.stdout.on('data', d => parts.push(d));
      p.on('error', fail);
      p.on('close', code => code ? fail(new Error(`ffmpeg failed: ${args.join(' ')}`)) : done(Buffer.concat(parts)));
      p.stdin.on('error', () => {});
      p.stdin.end(input);
    });
  } finally { running--; waiting.shift()?.(); }
};
async function read(path) {
  const b = await ffmpeg(['-i', path, '-f', 'f32le', '-ac', '2', '-ar', String(rate), '-']);
  const all = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), n = all.length >> 1;
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) { l[i] = all[i * 2]; r[i] = all[i * 2 + 1]; }
  return [l, r];
}

const semis = hz => 69 + 12 * Math.log2(hz / 440);
// The pitch of a steady part near an expected one: how far along it best
// matches itself, over a few periods and then, near that, over many.
function pitchNear(x, note, from, length) {
  let period = rate / (440 * 2 ** ((note - 69) / 12)), sure = 0;
  for (const [turns, range] of [[Math.max(1, Math.min(9, Math.floor(1200 / period))), 0.05], [Math.max(1, Math.min(80, Math.floor(3000 / period))), 0.004]]) {
    const lo = Math.floor(period * turns * (1 - range)) - 1, hi = Math.ceil(period * turns * (1 + range)) + 1, n = Math.min(length, x.length - from - hi - 1);
    if (n < 4000) return null;
    const scores = [];
    let best = 0;
    for (let lag = lo; lag <= hi; lag++) {
      let c = 0, a = 0, b = 0;
      for (let i = from; i < from + n; i++) { c += x[i] * x[i + lag]; a += x[i] * x[i]; b += x[i + lag] * x[i + lag]; }
      scores.push(c / Math.sqrt(a * b + 1e-20));
      if (scores[scores.length - 1] > scores[best]) best = scores.length - 1;
    }
    const y0 = scores[best - 1] ?? scores[best], y1 = scores[best], y2 = scores[best + 1] ?? scores[best];
    period = (lo + best + (y0 - y2) / (2 * (y0 - 2 * y1 + y2) || 1)) / turns;
    sure = Math.max(sure, y1);
  }
  return { note: semis(rate / period), sure };
}

// A stretch that can repeat: two places alike in shape, joined by fading one into the other.
function loopIn([l, r]) {
  const n = l.length, w = 1024, end = Math.floor(n * 0.9), least = Math.round(0.7 * rate);
  let best = { score: -2, a: 0, b: 0 };
  for (const b of [end, Math.floor(end * 0.93), Math.floor(end * 0.86)]) {
    let eb = 0;
    for (let i = -w; i < w; i += 2) eb += l[b + i] ** 2 + r[b + i] ** 2;
    for (let a = Math.floor(n * 0.28); a < b - least; a++) {
      let c = 0, ea = 0;
      for (let i = -w; i < w; i += 8) { c += l[a + i] * l[b + i] + r[a + i] * r[b + i]; ea += l[a + i] ** 2 + r[a + i] ** 2; }
      const score = c * 4 / Math.sqrt(eb * ea * 4 + 1e-20) - Math.abs(Math.log(ea * 4 / (eb + 1e-20))) * 0.05;
      if (score > best.score) best = { score, a, b };
    }
  }
  const { a, b } = best, fade = Math.min(Math.round((best.score > 0.95 ? 0.09 : 0.3) * rate), a - 64);
  for (const x of [l, r]) {
    const before = x.slice(a - fade, a + 512);
    for (let i = 0; i < fade; i++) {
      // Unlike sounds add up quieter than like ones: made up for, by how alike these are.
      const t = i / fade, u = t * t * (3 - 2 * t), alike = Math.max(0, Math.min(1, best.score));
      x[b - fade + i] = (x[b - fade + i] * (1 - u) + before[i] * u) / Math.sqrt(u * u + (1 - u) * (1 - u) + 2 * alike * u * (1 - u));
    }
    for (let i = 0; i < 512 && b + i < n; i++) x[b + i] = before[fade + i];
  }
  return { a, b, score: best.score };
}

async function build(o) {
  const dir = join(library, o.from), files = readdirSync(dir).filter(f => /\.wav$/i.test(f) && (!o.is || o.is.test(f)));
  const layers = o.layers ?? [['', 1, 127]], zones = [];
  // The notes there are, thinned to one every so many semitones (always the lowest and highest).
  const has = part => files.filter(f => f.includes(part)).map(f => ({ f, named: noteInName(f) })).filter(x => x.named !== null);
  const all = [...new Set(has(layers[0][0]).map(x => x.named))].sort((a, b) => a - b), keep = [];
  for (const n of all) if (!keep.length || n - keep[keep.length - 1] >= o.every || n === all[all.length - 1]) keep.push(n);
  if (keep.length > 2 && keep[keep.length - 1] - keep[keep.length - 2] < o.every / 2) keep.splice(keep.length - 2, 1);
  const version = o.version ?? 1, folder = join(out, `${o.id}-${version}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  let bytes = 0;
  const said = [];
  for (const [k, [part, velLo, velHi]] of layers.entries()) {
    const chosen = keep.map(n => has(part).find(x => x.named === n)).filter(Boolean);
    const made = await Promise.all(chosen.map(async ({ f, named }) => {
      let [l, r] = await read(join(dir, f));
      let top = 0;
      for (let i = 0; i < l.length; i++) top = Math.max(top, Math.abs(l[i]), Math.abs(r[i]));
      let start = 0;
      while (start < l.length && Math.max(Math.abs(l[start]), Math.abs(r[start])) < top * (o.loop ? 0.03 : 0.012)) start++;
      start = Math.max(0, start - Math.round(0.002 * rate));
      const root = named + (o.as ?? 12);
      const seconds = Math.min((l.length - start) / rate, o.loop ? o.seconds : Math.min(11, Math.max(1.2, o.seconds * 2 ** ((60 - root) / 30))));
      const n = Math.round(seconds * rate);
      l = l.slice(start, start + n); r = r.slice(start, start + n);
      const mono = l.map((x, i) => (x + r[i]) / 2);
      const found = o.trust ? null : pitchNear(mono, root, Math.round(Math.min(0.25, seconds / 6) * rate), 12000);
      let loop = null, length = n;
      if (o.loop) { loop = loopIn([l, r]); length = Math.min(n, loop.b + 512); }
      const fade = o.loop ? 0 : Math.round(n * 0.45);
      const pcm = new Float32Array(length * 2);
      for (let i = 0; i < length; i++) {
        const t = fade ? Math.min(1, (length - 1 - i) / fade) : 1, g = t * t * Math.min(1, i / 44);
        pcm[i * 2] = l[i] * g; pcm[i * 2 + 1] = r[i] * g;
      }
      let sum = 0;
      const m = Math.min(length, rate);
      for (let i = 0; i < m * 2; i++) sum += pcm[i] ** 2;
      return { f, root, found, loop, pcm, length, loud: Math.sqrt(sum / m / 2), peak: pcm.reduce((a, x) => Math.max(a, Math.abs(x)), 0) };
    }));
    // The whole layer goes up or down as one, so its notes stay as they were against each other.
    const typical = made.map(x => x.loud).sort((a, b) => a - b)[made.length >> 1], g = Math.min(0.12 / typical, 0.95 / Math.max(...made.map(x => x.peak)));
    const roots = made.map(x => x.root);
    await Promise.all(made.map(async (x, i) => {
      const file = `${String(x.root).padStart(3, '0')}${layers.length > 1 ? 'ab'[k] : ''}.ogg`, path = join(folder, file);
      for (let j = 0; j < x.pcm.length; j++) x.pcm[j] *= g;
      await ffmpeg(['-y', '-f', 'f32le', '-ac', '2', '-ar', String(rate), '-i', '-', '-c:a', 'libvorbis', '-q:a', '4', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags', '+bitexact', path], Buffer.from(x.pcm.buffer));
      bytes += statSync(path).size;
      const off = x.found && x.found.sure > 0.6 ? x.root - x.found.note : 0;
      zones.push({ file, frames: x.length, channels: 2, root: x.root, keyLo: i ? Math.floor((roots[i - 1] + x.root) / 2) + 1 : 0, keyHi: i < roots.length - 1 ? Math.floor((x.root + roots[i + 1]) / 2) : 127, velLo, velHi,
        ...(Math.abs(off) > 0.015 ? { tune: Math.round(off * 1000) / 1000 } : {}), ...(x.loop ? { loopStart: x.loop.a, loopEnd: x.loop.b } : {}) });
      said.push(`    ${x.f.slice(0, 44).padEnd(45)} note ${x.root} ${x.found ? `heard ${x.found.note.toFixed(2)} (${x.found.sure.toFixed(2)})` : 'no pitch'}${x.loop ? ` loop ${((x.loop.b - x.loop.a) / rate).toFixed(2)} s, ${x.loop.score.toFixed(3)}` : ''}`);
    }));
  }
  zones.sort((a, b) => a.velLo - b.velLo || a.root - b.root);
  console.log(`${o.name}: ${zones.length} files, ${(bytes / 1048576).toFixed(2)} MB, ${(zones.reduce((a, z) => a + z.frames, 0) * 4 / 1048576).toFixed(0)} MB as WAV\n${said.sort().join('\n')}`);
  return { id: o.id, name: o.name, category: o.category, about: o.about, version, gainDb: 0, attack: o.attack ?? 0.001, release: o.release, zones };
}

mkdirSync(out, { recursive: true });
const indexFile = join(out, 'index.json');
const old = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')).instruments : [];
const made = new Map(old.map(x => [x.id, x]));
for (const o of list) if (!only.length || only.includes(o.id)) made.set(o.id, await build(o));
writeFileSync(indexFile, JSON.stringify({ instruments: list.map(o => made.get(o.id)).filter(Boolean) }, null, 1));
writeFileSync(join(out, 'CREDITS.md'), `# Recorded instruments

Made by scripts/build-instruments.mjs from the Versilian Community Sample
Library (VCSL), by Versilian Studios and its contributors:
https://github.com/sgossner/VCSL. Chosen notes, trimmed, looped and levelled.
The library is dedicated to the public domain under CC0 1.0
(https://creativecommons.org/publicdomain/zero/1.0/), so these may be used and
shipped anywhere, songs and games included. No credit is required; thank you to
the people who recorded them.
`);
