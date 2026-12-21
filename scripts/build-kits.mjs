// Builds the recorded drum kits in app/public/kits from CC0 sample libraries on
// GitHub, each pinned to a commit. The results are committed, so only run this
// to change a kit (and raise its version then: songs keep the audio they have).
//   node scripts/build-kits.mjs --list            what it would download, and how much
//   node scripts/build-kits.mjs --cache <folder>  download there, mix and write (needs ffmpeg)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'app/public/kits');
const rate = 44100;

const sources = {
  virt: { repo: 'sfzinstruments/virtuosity_drums', commit: '9f04cf9a734527edfbb0a4eee1f674e45bbf71bc', title: 'Virtuosity Drums', by: 'Versilian Studios and Karoryfer Samples, played by Austin McMahon' },
  rusty: { repo: 'sfzinstruments/karoryfer.big-rusty-drums', commit: 'f07ce00df34a46b6b08375be56fe116cf15782bc', title: 'Big Rusty Drums', by: 'Karoryfer Samples' },
  swirly: { repo: 'sfzinstruments/karoryfer.swirly-drums', commit: 'c40dafe0011cb2e54c0c220ff0fa308a11fc60f5', title: 'Swirly Drums', by: 'Karoryfer Samples' },
};

// Pads are kitPads' order (app/src/audio/drums.ts): kick, snare, clap, rim, closed hat, open hat, crash,
// low, mid and high tom, cowbell, kick 2, snare 2, ride, shaker, tambourine. A
// name says what is there instead. Each hit: [pad, name or null, seconds, [source, path, gain]...].
const S = 'Samples';
const rusty = (path, near = 'cl', a = 0.8, b = 0.7) => [['rusty', `${S}/${path.replace('*', near)}`, a], ['rusty', `${S}/${path.replace('*', 'oh')}`, b]];
const v = (mic, path) => [['virt', `${S}/${mic}/${path.replaceAll('*', mic)}`, 1]];
const w = (path, g = 1) => [['swirly', `${S}/${path}`, g]];
const perc = path => [['virt', `${S}/perc/close/${path}`, 1]];
const jazz = mic => [
  [0, null, 1, ...v(mic, 'kick/*_kick_snoff_vl4_rr1.flac')],
  [1, null, 1, ...v(mic, 'snare/*_snare_center_vl28.flac')],
  [2, 'Rimshot', 1, ...v(mic, 'snare/*_snare_rimshot_vl9.flac')],
  [3, 'Cross-stick', 0.7, ...v(mic, 'snare/*_snare_crossstick_vl12.flac')],
  [4, null, 0.4, ...v(mic, 'hh/*_hh_closed_vl3_rr1.flac')],
  [5, null, 1.6, ...v(mic, 'hh/*_hh_open_vl3_rr1.flac')],
  [6, null, 3, ...v(mic, 'crash/*_crash_crash_vl3_rr1.flac')],
  [7, null, 1.4, ...v(mic, 'ltom/*_ltom_center_vl12.flac')],
  [8, 'Low tom rim', 1.4, ...v(mic, 'ltom/*_ltom_rimshot_vl8.flac')],
  [9, null, 1.2, ...v(mic, 'htom/*_htom_center_vl12.flac')],
  [10, 'Ride bell', 2, ...v(mic, 'ride/*_ride_bell_vl3_rr1.flac')],
  [11, null, 1, ...v(mic, 'kick/*_kick_snon_vl3_rr2.flac')],
  [12, 'Snare flam', 1, ...v(mic, 'snare/*_snare_flam_vl9.flac')],
  [13, null, 2.4, ...v(mic, 'ride/*_ride_ride_vl3_rr1.flac')],
  [14, 'Pedal hat', 0.5, ...v(mic, 'hh/*_hh_pedal_vl3_rr1.flac')],
  [15, 'Hat splash', 1.4, ...v(mic, 'hh/*_hh_splash_rr1.flac')],
];

const kits = [
  { id: 'rock', name: 'Rock room', hint: 'big recorded kit', version: 1, gainDb: -4.7, hits: [
    [0, null, 0.9, ...rusty('kick_24/kick/*/k_vl12_rr1.flac', 'kick')],
    [1, null, 0.9, ...rusty('snare_14/center/*/sn_center_vl9_rr1.flac', 'top')],
    [2, 'Rimshot', 0.9, ...rusty('snare_14/rimshot/*/sn_rims_vl5_rr1.flac', 'top')],
    [3, 'Side stick', 0.6, ...rusty('snare_14/sidestick/*/sn_ss_vl4_rr1.flac', 'top')],
    [4, null, 0.4, ...rusty('hihat_14/tc/*/ht_tc_vl6_rr1.flac')],
    [5, null, 1.6, ...rusty('hihat_14/open/*/ht_open_vl5_rr1.flac')],
    [6, null, 3, ...rusty('crash_17/cr/*/cr_vl5_rr1.flac')],
    [7, null, 1.3, ...rusty('tom_18/center/*/t18_vl7_rr1.flac')],
    [8, null, 1.2, ...rusty('tom_15/center/*/t15_vl6_rr1.flac')],
    [9, null, 1.1, ...rusty('tom_14/center/*/t14_vl5_rr1.flac')],
    [10, 'Ride bell', 2, ...rusty('ride_22/bl/*/rd_bl_vl4_rr1.flac')],
    [11, null, 1.4, ...rusty('kick_24_nodamp/kick/*/k_nodamp_vl5_rr1.flac', 'kick')],
    [12, null, 0.9, ...rusty('snare_14/tcenter/*/sn_tall_vl5_rr1.flac', 'top')],
    [13, null, 2.4, ...rusty('ride_22/rd/*/rd_vl9_rr1.flac')],
    [14, 'Half-open hat', 1, ...rusty('hihat_14/ho/*/ht_ho_vl4_rr1.flac')],
    [15, 'Hat splash', 1.4, ...rusty('hihat_14/footspl/*/ht_footspl_vl4_rr1.flac')],
  ] },
  { id: 'jazz', name: 'Jazz club', hint: 'recorded with sticks, natural', version: 1, gainDb: -9.5, hits: jazz('mid') },
  { id: 'vintage', name: 'Old tape jazz', hint: 'the same drums through a lo-fi mic', version: 1, gainDb: -7.9, hits: jazz('lofi') },
  { id: 'garage', name: 'Small garage', hint: 'dry and close, a bit trashy', version: 1, gainDb: -4.9, hits: [
    [0, null, 0.6, ...w('marching_kick/marching_kick_vl18_rr1_beater.wav', 0.8), ...w('marching_kick/marching_kick_vl18_rr1_reso.wav', 0.8)],
    [1, null, 0.7, ...w('snare_main/snare_hit_vl10_rr1_top.wav', 0.9), ...w('snare_main/snare_hit_vl10_rr1_btm.wav', 0.5)],
    [2, 'Snare edge', 0.7, ...w('snare_edge/snare_edge_vl9_rr1_top.wav', 0.9), ...w('snare_edge/snare_edge_vl9_rr1_btm.wav', 0.5)],
    [3, 'Foot hat', 0.4, ...w('hat_foot/hh_foot_vl8_rr1.wav')],
    [4, null, 0.4, ...w('hat_tight/hh_tight_vl12_rr1.wav')],
    [5, null, 1.4, ...w('hat_open/hh_open_vl11_rr1.wav')],
    [6, null, 2.4, ...w('crash/crash_vl11_rr1.wav')],
    [7, null, 1.2, ...w('tom_floor/tom_floor_vl10_rr1.wav')],
    [8, null, 1.1, ...w('tom_mlow/tom_mlow_vl10_rr1.wav')],
    [9, null, 1, ...w('tom_vhi/tom_vhi_vl8_rr1.wav')],
    [10, null, 0.6, ...w('cowbell/cowbell_vl8_rr1.wav')],
    [11, 'Buzzy kick', 0.6, ...w('kick_buzz/buzz_kick_with_snare_buzz_vl10_rr1.wav')],
    [12, 'Cajon', 0.6, ...w('cajon_kick/cajon_kick_vl11_rr1_front.wav')],
    [13, null, 2.4, ...w('ride/ride_vl12_rr1.wav')],
    [14, 'Broken crash', 1.8, ...w('crash_broken/crash_vl11_rr1.wav')],
    [15, 'Splash', 1.4, ...w('splash/splash_vl11_rr1.wav')],
  ] },
  { id: 'hands', name: 'Hand drums', hint: 'djembe, congas, bongos, shakers', version: 1, gainDb: -6.5, hits: [
    [0, 'Cajon low', 0.6, ...w('cajon_kick/cajon_kick_vl12_rr1_rear.wav')],
    [1, 'Djembe', 0.9, ...w('djembe/djembe_vl11_rr1.wav')],
    [2, 'Darbouka', 0.9, ...w('darbouka/darbouka_vl11_rr1.wav')],
    [3, 'Claves', 0.6, ...perc('claves/Claves1_Hit_v3_rr1_Close.wav')],
    [4, 'Shaker', 0.6, ...perc('shaker/LShaker_Shake1D_rr1_Close.wav')],
    [5, 'Shaker back', 0.6, ...perc('shaker/LShaker_Shake1U_rr1_Close.wav')],
    [6, 'Triangle', 2, ...perc('triangle/Triangle1_Hit_v2_rr1_Close.wav')],
    [7, 'Tumba', 0.8, ...perc('tumba/Tumba_24_HitN_101_127_rr1_Close.wav')],
    [8, 'Low conga', 0.8, ...perc('conga/Conga_22_HitN_101_127_rr1_Close.wav')],
    [9, 'High conga', 0.7, ...perc('conga/Conga_17_HitHM1_71_127_rr1_Close.wav')],
    [10, null, 0.6, ...perc('cowbell/Cowbell1_Normal_v3_rr1_Close.wav')],
    [11, 'Low bongo', 0.7, ...perc('bongol/BongoL_Hit1_v3_rr1_Close.wav')],
    [12, 'High bongo', 0.6, ...perc('bongoh/BongoH_Hit1_v3_rr1_Close.wav')],
    [13, 'Agogo', 0.9, ...perc('agogo/Agogo_High_v3_rr1_Close.wav')],
    [14, 'Cabasa', 0.5, ...perc('cabasa/Cabasa1_Rub_v2_rr1_Close.wav')],
    [15, null, 0.7, ...perc('tambourine/Tamb1_Shake_rr1_Close.wav')],
  ] },
];

// How loud each pad peaks, as in synthkits.ts.
const peaks = [0.95, 0.75, 0.7, 0.5, 0.34, 0.34, 0.45, 0.7, 0.68, 0.66, 0.38, 0.95, 0.72, 0.36, 0.3, 0.32];

const files = new Map();       // "source:path" -> { source, path }
for (const k of kits) for (const [, , , ...parts] of k.hits) for (const [source, path] of parts) files.set(`${source}:${path}`, { source, path });

if (process.argv.includes('--list')) {
  let total = 0, missing = 0;
  for (const [key, s] of Object.entries(sources)) {
    const tree = await (await fetch(`https://api.github.com/repos/${s.repo}/git/trees/${s.commit}?recursive=1`)).json();
    const sizes = new Map(tree.tree.map(x => [x.path, x.size]));
    const mine = [...files.values()].filter(f => f.source === key);
    let bytes = 0;
    for (const f of mine) { if (!sizes.has(f.path)) { missing++; console.log(`  MISSING ${s.repo} ${f.path}`); } else bytes += sizes.get(f.path); }
    total += bytes;
    console.log(`${s.repo}: ${mine.length} files, ${(bytes / 1048576).toFixed(1)} MB`);
  }
  console.log(`${files.size} files, ${(total / 1048576).toFixed(1)} MB in all${missing ? `, ${missing} MISSING` : ''}`);
  process.exit(missing ? 1 : 0);
}

const at = process.argv.indexOf('--cache');
if (at < 0 || !process.argv[at + 1]) { console.error('Use --list, or --cache <folder>'); process.exit(1); }
const cache = resolve(process.argv[at + 1]);
const local = f => join(cache, f.source, f.path);
const wanted = [...files.values()].filter(f => !existsSync(local(f)));
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let f; (f = wanted.pop());) {
    const s = sources[f.source];
    const r = await fetch(`https://raw.githubusercontent.com/${s.repo}/${s.commit}/${f.path.split('/').map(encodeURIComponent).join('/')}`);
    if (!r.ok) throw new Error(`${r.status} for ${f.path}`);
    mkdirSync(dirname(local(f)), { recursive: true });
    writeFileSync(local(f), Buffer.from(await r.arrayBuffer()));
  }
}));

const ffmpeg = (args, input) => new Promise((done, fail) => {
  const p = spawn('ffmpeg', ['-v', 'error', ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
  const parts = [];
  p.stdout.on('data', d => parts.push(d));
  p.on('error', fail);
  p.on('close', code => code ? fail(new Error(`ffmpeg failed: ${args.join(' ')}`)) : done(Buffer.concat(parts)));
  p.stdin.on('error', () => {});     // it stopped reading; the exit code says why
  p.stdin.end(input);
});
const read = async f => { const b = await ffmpeg(['-i', local(f), '-f', 'f32le', '-ac', '2', '-ar', String(rate), '-']); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };

const index = { kits: [] };
let written = 0;
for (const k of kits) {
  rmSync(join(out, k.id), { recursive: true, force: true });
  mkdirSync(join(out, k.id), { recursive: true });
  const make = async ([pad, name, seconds, ...parts]) => {
    const mics = await Promise.all(parts.map(async ([source, path, gain]) => ({ x: await read({ source, path }), gain })));
    const mix = new Float32Array(Math.max(...mics.map(m => m.x.length)));
    for (const { x, gain } of mics) for (let i = 0; i < x.length; i++) mix[i] += x[i] * gain;
    // From just before the hit (all mics keep their timing), faded out by `seconds`.
    let top = 0;
    for (const x of mix) top = Math.max(top, Math.abs(x));
    let first = 0;
    while (first < mix.length && Math.abs(mix[first]) < top * 0.02) first++;
    let start = Math.max(0, (first >> 1) - Math.round(0.001 * rate));
    // No pedal or stick noise ahead of the hit, which would sound late; but a
    // flam's soft first stroke and a shake's swell are the sound.
    if (!/flam|shaker|cabasa|tamb/i.test(name ?? (pad >= 14 ? 'shaker' : ''))) {
      let strike = first;
      while (Math.abs(mix[strike]) < top * 0.25) strike++;
      start = Math.max(start, (strike >> 1) - Math.round(0.003 * rate));
    }
    const n = Math.min((mix.length >> 1) - start, Math.round(seconds * rate)), fade = Math.round(Math.min(0.35, seconds * 0.4) * rate);
    const pcm = new Float32Array(n * 2), g = peaks[pad] / top;
    for (let i = 0; i < n; i++) {
      const f = Math.min(1, (n - 1 - i) / fade), e = g * f * f * Math.min(1, i / 32);
      pcm[i * 2] = mix[(start + i) * 2] * e;
      pcm[i * 2 + 1] = mix[(start + i) * 2 + 1] * e;
    }
    const mono = pcm.every((_, i) => i % 2 === 1 || Math.abs(pcm[i] - pcm[i + 1]) < 1e-4);
    const file = `${String(pad + 1).padStart(2, '0')}.flac`;
    await ffmpeg(['-y', '-f', 'f32le', '-ac', '2', '-ar', String(rate), '-i', '-', '-ac', mono ? '1' : '2', '-sample_fmt', 's16', '-compression_level', '12', '-map_metadata', '-1', join(out, k.id, file)], Buffer.from(pcm.buffer));
    written += readFileSync(join(out, k.id, file)).length;
    return { pad, ...(name ? { name } : {}), file };
  };
  const hits = [];
  for (let i = 0; i < k.hits.length; i += 4) hits.push(...await Promise.all(k.hits.slice(i, i + 4).map(make)));
  index.kits.push({ id: k.id, name: k.name, hint: k.hint, version: k.version, gainDb: k.gainDb, hits });
}
writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 1));
writeFileSync(join(out, 'CREDITS.md'), `# Recorded drum kits

Made by scripts/build-kits.mjs from these libraries: single hits, mixed, trimmed
and levelled. All are dedicated to the public domain under CC0 1.0
(https://creativecommons.org/publicdomain/zero/1.0/), so they may be used and
shipped anywhere, songs and games included. No credit is required; thank you to
the people who recorded them.

${Object.values(sources).map(s => `- ${s.title}, by ${s.by}: https://github.com/${s.repo} (commit ${s.commit.slice(0, 7)})`).join('\n')}
`);
console.log(`${kits.length} kits, ${(written / 1048576).toFixed(1)} MB in ${out}`);
