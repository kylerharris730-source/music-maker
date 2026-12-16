// Listening for Claude: one offline render of the song, measured. Loudness
// overall and by section, peaks and limiting, the frequency balance, and each
// track's level.
import { renderSong, type EngineExports, type Rendered } from './render.ts';
import { blockFrames } from './player.ts';
import { beatsPerBar, type Song } from '../song/model.ts';

export interface Measurement {
  seconds: number;
  integratedLufs: number;
  loudestShortTermLufs: number;
  peakDb: number;
  clippedSamples: number;
  limiterMaxReductionDb: number;
  sections: { name: string; bars: string; shortTermLufs: number }[];
  bandsDb: Record<string, number>;          // each band's share of the energy, dB (0 = all of it)
  tracks: { name: string; peakDb: number; typicalDb: number; silent: boolean }[];
  notes: string[];
}

const bands: [string, number, number][] = [
  ['sub 20-60 Hz', 20, 60], ['bass 60-250', 60, 250], ['low mids 250-500', 250, 500], ['mids 500-2k', 500, 2000],
  ['upper mids 2-4k', 2000, 4000], ['presence 4-6k', 4000, 6000], ['highs 6-11k', 6000, 11025], ['air 11k+', 11025, 22050],
];

// In-place radix-2 FFT.
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

export function bandBalance(r: Pick<Rendered, 'left' | 'right' | 'rate'>): Record<string, number> {
  const size = 4096, window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size);
  const power = new Float64Array(size / 2);
  const step = Math.max(size, Math.floor(r.left.length / 400 / size) * size);   // at most ~400 windows
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let at = 0; at + size <= r.left.length; at += step) {
    for (let i = 0; i < size; i++) { re[i] = (r.left[at + i] + r.right[at + i]) * 0.5 * window[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 1; k < size / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
  }
  const total = power.reduce((s, x) => s + x, 0) || 1;
  const out: Record<string, number> = {};
  for (const [name, lo, hi] of bands) {
    let e = 0;
    for (let k = 1; k < size / 2; k++) { const f = k * r.rate / size; if (f >= lo && f < hi) e += power[k]; }
    out[name] = e > 0 ? Math.round(10 * Math.log10(e / total) * 10) / 10 : -120;
  }
  return out;
}

export async function measureSong(module: WebAssembly.Module, song: Song, range: { start: number; end: number }, yieldEvery = 0): Promise<Measurement> {
  const bar = beatsPerBar(song);
  const tracks = song.tracks.length;
  const peak = new Float64Array(tracks), sum = new Float64Array(tracks);
  let blocks = 0, loudest = -120, reduction = 0;
  // Short-term loudness, read once per bar-ish; grouped into sections later.
  const shortTerm: { beat: number; lufs: number }[] = [];
  const framesPerBeat = 44100 * 60 / song.tempo;
  const onBlock = (e: EngineExports, frame: number) => {
    if (frame < 0) return;
    const p = new Float32Array(e.memory.buffer, e.mm_track_peaks(), Math.max(1, tracks));
    for (let t = 0; t < tracks; t++) { peak[t] = Math.max(peak[t], p[t]); sum[t] += p[t] * p[t]; }
    blocks++;
    const m = new Float32Array(e.memory.buffer, e.mm_meters(), 8);
    if (m[2] > reduction) reduction = m[2];
    const beat = range.start + frame / framesPerBeat;
    if (beat < range.end && (blocks % 32 === 0)) {
      if (m[4] > -70) { shortTerm.push({ beat, lufs: m[4] }); if (beat - range.start > 3 * 60 / song.tempo) loudest = Math.max(loudest, m[4]); }
    }
  };
  const r = await renderSong(module, song, { start: range.start, end: range.end, onBlock, yieldEvery });
  // Sections: between markers, or 8-bar stretches without them.
  const marks = song.markers.filter(m => m.beat >= range.start && m.beat < range.end).sort((a, b) => a.beat - b.beat);
  const edges: { name: string; at: number }[] = marks.length
    ? [...(marks[0].beat > range.start ? [{ name: '(start)', at: range.start }] : []), ...marks.map(m => ({ name: m.name, at: m.beat }))]
    : Array.from({ length: Math.ceil((range.end - range.start) / (8 * bar)) }, (_, i) => ({ name: `bars ${Math.floor((range.start + i * 8 * bar) / bar) + 1}-`, at: range.start + i * 8 * bar }));
  const sections = edges.map((s, i) => {
    const to = edges[i + 1]?.at ?? range.end;
    const inside = shortTerm.filter(x => x.beat >= s.at + 1 && x.beat < to);    // skip the first beat: the window still holds the last section
    const lufs = inside.length ? 10 * Math.log10(inside.reduce((a, x) => a + 10 ** (x.lufs / 10), 0) / inside.length) : -70;
    const bars = `${Math.floor(s.at / bar) + 1}-${Math.ceil(to / bar)}`;
    return { name: s.name.endsWith('-') ? `bars ${bars}` : s.name, bars, shortTermLufs: Math.round(lufs * 10) / 10 };
  });
  const db = (x: number) => x > 0 ? Math.round(20 * Math.log10(x) * 10) / 10 : -120;
  const trackLevels = song.tracks.map((t, i) => ({ name: t.name, peakDb: db(peak[i]), typicalDb: db(Math.sqrt(sum[i] / Math.max(1, blocks))), silent: peak[i] < 1e-4 }));
  const bandsDb = bandBalance(r);
  const notes: string[] = [];
  if (r.overs > 0) notes.push(`${r.overs} samples hit full scale: turn something down.`);
  if (reduction > 6) notes.push(`The limiter pulls the mix down by up to ${reduction.toFixed(1)} dB: the mix is pushing hard.`);
  if (r.integrated < -23) notes.push('Quiet overall: game music here sits around -16 to -12 LUFS before the game\'s own 18% level.');
  if (r.integrated > -9) notes.push('Very loud overall.');
  const lows = 10 * Math.log10(10 ** (bandsDb['sub 20-60 Hz'] / 10) + 10 ** (bandsDb['bass 60-250'] / 10));
  if (lows > -0.5) notes.push('Bass and sub carry almost all the energy: the mix may sound muddy or boomy.');
  if (bandsDb['highs 6-11k'] < -35) notes.push('Very little above 6 kHz: it may sound dull (the game cuts above 11 kHz anyway).');
  for (const t of trackLevels) if (t.silent && song.tracks.find(x => x.name === t.name && !x.mute)) notes.push(`${t.name} makes no sound in this range.`);
  return {
    seconds: Math.round(r.seconds * 10) / 10, integratedLufs: Math.round(r.integrated * 10) / 10, loudestShortTermLufs: Math.round(loudest * 10) / 10,
    peakDb: Math.round(r.peakDb * 10) / 10, clippedSamples: r.overs, limiterMaxReductionDb: Math.round(reduction * 10) / 10,
    sections, bandsDb, tracks: trackLevels, notes,
  };
}
export { blockFrames };
