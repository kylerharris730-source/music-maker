// Looking at a sample without hearing it: where its hits are, its pitch, its
// tempo, its level, and a spectrogram. Used by the sampler's Chop at hits, and
// by the Claude interface.
import { sampleRate, type SampleAudio } from './samples.ts';
import type { KeyZone } from '../song/model.ts';

// In-place radix-2 FFT; re and im have a power-of-two length.
export function fft(re: Float64Array, im: Float64Array) {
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
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export function mono(a: SampleAudio, start = 0, end = a.frames): Float32Array {
  const out = new Float32Array(Math.max(0, end - start));
  const k = 1 / a.channels.length;
  for (const ch of a.channels) for (let i = 0; i < out.length; i++) out[i] += ch[start + i] * k;
  return out;
}

const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));

// Magnitude spectra every `hop` frames: frames × (size/2) in dB.
export function stft(x: Float32Array, size = 1024, hop = 256): { frames: number; bins: number; db: Float32Array } {
  const w = hann(size);
  const count = Math.max(1, Math.floor((x.length - size) / hop) + 1);
  const bins = size / 2;
  const db = new Float32Array(count * bins);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let f = 0; f < count; f++) {
    const at = f * hop;
    for (let i = 0; i < size; i++) { re[i] = (x[at + i] ?? 0) * w[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < bins; k++) {
      const p = (re[k] * re[k] + im[k] * im[k]) / (size * size / 16);
      db[f * bins + k] = p > 1e-14 ? 10 * Math.log10(p) : -140;
    }
  }
  return { frames: count, bins, db };
}

export interface Onset { frame: number; seconds: number; strength: number }

// Hits: where the spectrum suddenly gains energy (spectral flux), picked
// against a moving median, at least minGap seconds apart. Strength 0..1.
export function onsets(a: SampleAudio, start = 0, end = a.frames, minGap = 0.06): Onset[] {
  const hop = 256, size = 1024;
  const x = mono(a, start, end);
  if (x.length < size) return x.length ? [{ frame: start, seconds: start / sampleRate, strength: 1 }] : [];
  const s = stft(x, size, hop);
  // Rises in log-compressed magnitude: loud and quiet hits both count, but
  // near-silent bins flickering do not.
  const comp = new Float32Array(s.db.length);
  for (let i = 0; i < comp.length; i++) comp[i] = Math.log1p(1000 * 10 ** (s.db[i] / 20));
  const flux = new Float32Array(s.frames);
  for (let f = 1; f < s.frames; f++) {
    let sum = 0;
    for (let k = 1; k < s.bins; k++) {
      const d = comp[f * s.bins + k] - comp[(f - 1) * s.bins + k];
      if (d > 0) sum += d;
    }
    flux[f] = sum;
  }
  // A hit is sudden: within a few frames the power in some band (low, middle
  // or high) jumps by 6 dB or more. A ringing note's beating and flicker only
  // swell slowly, so they do not count. Bands quieter than 50 dB under their
  // loudest moment are ignored.
  const binHz = sampleRate / size;
  const bandOf = (k: number) => k * binHz < 300 ? 0 : k * binHz < 3000 ? 1 : 2;
  const power = [0, 1, 2].map(() => new Float32Array(s.frames));
  for (let f = 0; f < s.frames; f++) for (let k = 1; k < s.bins; k++) power[bandOf(k)][f] += 10 ** (s.db[f * s.bins + k] / 10);
  const loudest = power.map(p => Math.max(1e-20, ...p));
  const mean = (p: Float32Array, a: number, b: number) => { let sum = 0, n = 0; for (let i = Math.max(0, a); i < Math.min(p.length, b); i++) { sum += p[i]; n++; } return n ? sum / n : 0; };
  const jumps = (f: number) => power.some((p, b) => {
    const after = Math.max(p[f], p[f + 1] ?? 0, p[f + 2] ?? 0);
    return after > loudest[b] * 1e-5 && after > 4 * mean(p, f - 4, f);   // 6 dB
  });
  const max = Math.max(1e-9, ...flux);
  const half = 8, gap = Math.max(1, Math.round(minGap * sampleRate / hop));
  const picked: Onset[] = [];
  let last = -Infinity;
  for (let f = 1; f < s.frames - 1; f++) {
    if (flux[f] < flux[f - 1] || flux[f] < flux[f + 1]) continue;
    const win = Array.from(flux.subarray(Math.max(0, f - half), f + half + 1)).sort((p, q) => p - q);
    const median = win[win.length >> 1];
    const strength = flux[f] / max;
    if (flux[f] < median * 1.5 + max * 0.06) continue;
    if (!jumps(f)) continue;
    if (f - last < gap) {
      // Too close to the last: keep the stronger of the two.
      if (picked.length && strength > picked[picked.length - 1].strength) picked.pop();
      else continue;
    }
    const frame = riseIn(x, f * hop - hop, f * hop + size + hop);
    picked.push({ frame: start + frame, seconds: (start + frame) / sampleRate, strength });
    last = f;
  }
  // The very start counts as a hit when there is sound there.
  if (!picked.length || picked[0].frame - start > 0.05 * sampleRate) {
    let peak = 0;
    for (let i = 0; i < Math.min(x.length, 2048); i++) peak = Math.max(peak, Math.abs(x[i]));
    if (peak > 0.01) picked.unshift({ frame: start, seconds: start / sampleRate, strength: 1 });
  }
  return picked;
}

// Where the sound rises within [a, b): the level is followed in 32-frame
// steps, and the hit starts where it first climbs 30% of the way from the
// quietest point before the peak to the peak, less a moment to catch the edge.
function riseIn(x: Float32Array, a: number, b: number): number {
  a = Math.max(0, a); b = Math.min(x.length, b);
  const step = 32, n = Math.max(1, Math.floor((b - a) / step));
  const env = new Float32Array(n);
  for (let c = 0; c < n; c++) { let m = 0; for (let i = a + c * step; i < a + (c + 1) * step; i++) m = Math.max(m, Math.abs(x[i] ?? 0)); env[c] = m; }
  let peakAt = 0;
  for (let c = 1; c < n; c++) if (env[c] > env[peakAt]) peakAt = c;
  let lowAt = 0;
  for (let c = 1; c <= peakAt; c++) if (env[c] < env[lowAt]) lowAt = c;
  const target = env[lowAt] + 0.3 * (env[peakAt] - env[lowAt]);
  let c = lowAt;
  while (c < peakAt && env[c] < target) c++;
  // Back to the quietest sample in the 2 ms before the climb.
  const end = a + c * step;
  let at = end, quiet = Infinity;
  for (let i = Math.max(a, end - 88); i <= end; i++) { const v = Math.abs(x[i] ?? 0); if (v <= quiet) { quiet = v; at = i; } }
  return at;
}

// The strongest n hits, in time order.
export function strongest(list: Onset[], n: number): Onset[] {
  return [...list].sort((p, q) => q.strength - p.strength).slice(0, n).sort((p, q) => p.frame - q.frame);
}

// Pitch by YIN over a window; null when it is not clearly pitched.
export function pitchAt(x: Float32Array, at: number, size = 2048): { hz: number; clarity: number } | null {
  const half = size / 2;
  if (at + size > x.length) return null;
  const d = new Float64Array(half);
  for (let tau = 1; tau < half; tau++) {
    let s = 0;
    for (let i = 0; i < half; i++) { const v = x[at + i] - x[at + i + tau]; s += v * v; }
    d[tau] = s;
  }
  let run = 0;
  const cmnd = new Float64Array(half);
  cmnd[0] = 1;
  for (let tau = 1; tau < half; tau++) { run += d[tau]; cmnd[tau] = run > 0 ? d[tau] * tau / run : 1; }
  const minTau = Math.floor(sampleRate / 2000), maxTau = Math.min(half - 2, Math.ceil(sampleRate / 40));
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmnd[tau] < 0.15 && cmnd[tau] <= cmnd[tau + 1]) {
      const a = cmnd[tau - 1], b = cmnd[tau], c = cmnd[tau + 1];
      const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
      return { hz: sampleRate / (tau + shift), clarity: 1 - b };
    }
  }
  return null;
}

const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function noteOf(hz: number): { note: number; name: string; cents: number } {
  const m = 69 + 12 * Math.log2(hz / 440);
  const note = Math.round(m);
  return { note, name: names[((note % 12) + 12) % 12] + (Math.floor(note / 12) - 1), cents: Math.round((m - note) * 100) };
}

// The pitch most of the loud part sits on.
export function mainPitch(a: SampleAudio, start = 0, end = a.frames) {
  const x = mono(a, start, end);
  const found: number[] = [];
  const step = Math.max(1024, Math.floor(x.length / 40));
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let at = 0; at + 2048 < x.length; at += step) {
    let rms = 0;
    for (let i = 0; i < 2048; i++) rms += x[at + i] ** 2;
    if (Math.sqrt(rms / 2048) < peak * 0.05) continue;
    const p = pitchAt(x, at);
    if (p && p.clarity > 0.8) found.push(p.hz);
  }
  if (found.length < 2) return null;
  found.sort((p, q) => p - q);
  const hz = found[found.length >> 1];
  return { hz: Math.round(hz * 10) / 10, ...noteOf(hz), confidence: Math.round(found.length / Math.max(1, Math.floor(x.length / step)) * 100) / 100 };
}

// A note written in a file name, as sample libraries name their files:
// "Piano_C4_vl2.wav", "Mbira_A#4_k1", "Bass Bb2", "marimba-f#3". The note
// stands alone between separators. Returns a MIDI note (C4 = 60), or null.
// Libraries differ in octave numbering (some call middle C "C3"), so trust
// the note letter more than the octave. "f1", "f2" in lower case are
// loudness marks (forte), not F notes.
export function noteInName(name: string): number | null {
  const steps: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  const tokens = name.replace(/\.[a-z0-9]{2,4}$/i, '').split(/[\s_.,()[\]-]+/);
  for (const tok of tokens) {
    const m = /^([A-Ga-g])(#|b|s|sharp|flat)?(-1|[0-9])$/.exec(tok);
    if (!m || (m[1] === 'f' && !m[2])) continue;
    const accidental = m[2] === '#' || m[2] === 's' || m[2] === 'sharp' ? 1 : m[2] === 'b' || m[2] === 'flat' ? -1 : 0;
    const note = (Number(m[3]) + 1) * 12 + steps[m[1].toLowerCase()] + accidental;
    if (note >= 0 && note <= 127) return note;
  }
  return null;
}

// Tempo from the spacing of hits: the beat period whose grid the hits fit best, 70..180 BPM.
export function tempoOf(list: Onset[], seconds: number): number | null {
  if (list.length < 4 || seconds < 1.5) return null;
  const scores: [number, number][] = [];
  for (let bpm = 70; bpm <= 180; bpm += 0.5) {
    const period = 60 / bpm;
    let score = 0;
    for (const o of list) {
      const phase = (o.seconds / (period / 2)) % 1;
      const off = Math.min(phase, 1 - phase);
      score += o.strength * Math.max(0, 1 - off * 6);
    }
    scores.push([bpm, score]);
  }
  const top = Math.max(...scores.map(s => s[1]));
  if (!(top > 0)) return null;
  // Hits on every beat fit half and double the tempo as well (a little worse,
  // as the hits' times are a few milliseconds out): of the best tempo, its
  // double and its half, any within 80% of the best, the one nearest 120 BPM.
  const best = scores.find(s => s[1] === top)![0];
  const around = (bpm: number) => scores.filter(s => Math.abs(s[0] - bpm) <= 2).sort((p, q) => q[1] - p[1])[0];
  const options = [best, best * 2, best / 2].map(around).filter((s): s is [number, number] => !!s && s[1] >= top * 0.8);
  options.sort((p, q) => Math.abs(Math.log2(p[0] / 120)) - Math.abs(Math.log2(q[0] / 120)));
  return options[0][0];
}

export function levels(a: SampleAudio, start = 0, end = a.frames) {
  let peak = 0, sum = 0;
  for (const ch of a.channels) for (let i = start; i < end; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; sum += v * v; }
  const n = Math.max(1, (end - start) * a.channels.length);
  const db = (v: number) => v > 0 ? Math.round(20 * Math.log10(v) * 10) / 10 : -120;
  return { peakDb: db(peak), rmsDb: db(Math.sqrt(sum / n)) };
}

// Where the spectrum's energy sits, in Hz: its centre and the bands' shares.
export function balance(a: SampleAudio, start = 0, end = a.frames) {
  const x = mono(a, start, end);
  const s = stft(x, 2048, 2048);
  const bands: [string, number, number][] = [['sub <60', 0, 60], ['bass 60-250', 60, 250], ['low mids 250-1k', 250, 1000], ['mids 1-4k', 1000, 4000], ['highs 4k+', 4000, 22050]];
  const energy = bands.map(() => 0);
  let num = 0, den = 0;
  for (let f = 0; f < s.frames; f++) for (let k = 1; k < s.bins; k++) {
    const p = 10 ** (s.db[f * s.bins + k] / 10), hz = k * sampleRate / 2048;
    num += p * hz; den += p;
    bands.forEach(([, lo, hi], i) => { if (hz >= lo && hz < hi) energy[i] += p; });
  }
  const total = energy.reduce((p, q) => p + q, 0) || 1;
  return {
    centroidHz: den ? Math.round(num / den) : 0,
    bands: Object.fromEntries(bands.map(([name], i) => [name, Math.round(energy[i] / total * 100) + '%'])),
  };
}

// A spectrogram picture as RGBA pixels: time left to right, frequency on a
// log scale bottom to top (30 Hz..20 kHz), loudness as colour.
export function spectrogramPixels(a: SampleAudio, start: number, end: number, width: number, height: number): Uint8ClampedArray {
  const x = mono(a, start, end);
  const size = 2048;
  const hop = Math.max(1, Math.floor((x.length - size) / Math.max(1, width - 1)));
  const s = stft(x.length >= size ? x : Float32Array.from({ length: size }, (_, i) => x[i] ?? 0), size, hop);
  const out = new Uint8ClampedArray(width * height * 4);
  const lo = Math.log(30), hi = Math.log(20000);
  // Loudest point sets the top of the scale; 80 dB below it is black.
  let top = -140;
  for (let i = 0; i < s.db.length; i++) if (s.db[i] > top) top = s.db[i];
  for (let px = 0; px < width; px++) {
    const f = Math.min(s.frames - 1, Math.floor(px * s.frames / width));
    for (let py = 0; py < height; py++) {
      const f0 = Math.exp(lo + (hi - lo) * (1 - (py + 1) / height)), f1 = Math.exp(lo + (hi - lo) * (1 - py / height));
      const k0 = Math.max(1, Math.floor(f0 * size / sampleRate)), k1 = Math.max(k0, Math.ceil(f1 * size / sampleRate));
      let v = -140;
      for (let k = k0; k <= k1 && k < s.bins; k++) v = Math.max(v, s.db[f * s.bins + k]);
      const t = Math.max(0, Math.min(1, (v - top + 80) / 80));
      const [r, g, b] = heat(t);
      const o = (py * width + px) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return out;
}

// Black, purple, orange, yellow, white.
function heat(t: number): [number, number, number] {
  const stops: [number, number, number, number][] = [[0, 0, 0, 0], [0.3, 70, 20, 110], [0.6, 220, 80, 40], [0.85, 250, 200, 60], [1, 255, 255, 230]];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, r0, g0, b0] = stops[i - 1], [t1, r1, g1, b1] = stops[i];
      const u = (t - t0) / (t1 - t0);
      return [r0 + (r1 - r0) * u, g0 + (g1 - g0) * u, b0 + (b1 - b0) * u];
    }
  }
  return [255, 255, 230];
}

// ---- key and tempo -------------------------------------------------------------

const majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const minorProfile = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export const keyNames = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function correlation(a: number[], b: number[]) {
  const ma = a.reduce((s, x) => s + x, 0) / a.length, mb = b.reduce((s, x) => s + x, 0) / b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

// The key a recording sounds in: how much of each pitch class it has, matched
// against the usual major and minor key profiles. `sure` is how far the best
// match leads the next (under about 0.05, a guess).
export function keyOf(a: SampleAudio, start = 0, end = a.frames): { tonic: number; minor: boolean; name: string; sure: number } | null {
  const x = mono(a, start, end);
  const size = 8192;
  if (x.length < size) return null;
  const chroma = new Array(12).fill(0);
  const re = new Float64Array(size), im = new Float64Array(size);
  const frames = Math.min(240, Math.floor(x.length / size * 2));
  const step = (x.length - size) / Math.max(1, frames - 1);
  for (let f = 0; f < frames; f++) {
    const at = Math.round(f * step);
    for (let i = 0; i < size; i++) { re[i] = x[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size)); im[i] = 0; }
    fft(re, im);
    for (let k = Math.ceil(60 * size / sampleRate); k < 2000 * size / sampleRate; k++) {
      const hz = k * sampleRate / size;
      const pc = ((Math.round(12 * Math.log2(hz / 440)) + 69) % 12 + 12) % 12;
      chroma[pc] += Math.hypot(re[k], im[k]);
    }
  }
  if (!chroma.some(v => v > 0)) return null;
  const scores: { tonic: number; minor: boolean; r: number }[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = chroma.map((_, i) => chroma[(i + tonic) % 12]);
    scores.push({ tonic, minor: false, r: correlation(rotated, majorProfile) });
    scores.push({ tonic, minor: true, r: correlation(rotated, minorProfile) });
  }
  scores.sort((p, q) => q.r - p.r);
  const best = scores[0];
  return { tonic: best.tonic, minor: best.minor, name: `${keyNames[best.tonic]} ${best.minor ? 'minor' : 'major'}`, sure: best.r - scores[1].r };
}

// A recording's tempo: from its hits, or else the tempo at which it is a whole
// number of bars (1 to 16 of 4/4) between 80 and 160 BPM.
export function guessTempo(a: SampleAudio, start = 0, end = a.frames): number | null {
  const seconds = (end - start) / sampleRate;
  const fromHits = tempoOf(onsets(a, start, end), seconds);
  if (fromHits) return fromHits;
  for (const bars of [1, 2, 4, 8, 16, 3, 6, 12]) {
    const bpm = bars * 4 * 60 / seconds;
    if (bpm >= 80 && bpm <= 160) return Math.round(bpm * 100) / 100;
  }
  return null;
}

// How loudly a recording was played, from marks in its file name: dynamics (pp,
// mf), numbered layers (vl2, vel3, v1, layer 2) or words. Only the order counts.
export function layerInName(name: string): number | null {
  const marks: Record<string, number> = { ppp: 1, pp: 2, p: 3, mp: 4, mf: 5, f: 6, ff: 7, fff: 8, softest: 1, soft: 2, quiet: 2, med: 4, medium: 4, mid: 4, normal: 4, loud: 6, hard: 6, loudest: 8, hardest: 8 };
  const tokens = name.replace(/\.[a-z0-9]{2,4}$/i, '').toLowerCase().split(/[\s_.,()[\]-]+/);
  for (const [i, tok] of tokens.entries()) {
    const m = /^(?:vl|vel|velocity|v|layer|dyn)(\d{1,3})$/.exec(tok) ?? (/^(?:vel|velocity|layer)$/.test(tok) ? /^(\d{1,3})$/.exec(tokens[i + 1] ?? '') : null);
    if (m) return Number(m[1]);
  }
  for (const tok of tokens) { const m = marks[/^(p|f)\d$/.test(tok) ? tok[0] : tok]; if (m) return m; }
  return null;
}
// Shares the velocities out between recordings of the same note, softest first.
export function layerVelocities(list: { root: number; layer: number | null }[]): { velLo: number; velHi: number }[] {
  return list.map(x => {
    const layers = [...new Set(list.filter(y => y.root === x.root && y.layer !== null).map(y => y.layer!))].sort((a, b) => a - b), i = x.layer === null ? -1 : layers.indexOf(x.layer);
    return i < 0 ? { velLo: 1, velHi: 127 } : { velLo: Math.round(127 * i / layers.length) + 1, velHi: Math.round(127 * (i + 1) / layers.length) };
  });
}

// Keys for each zone: from halfway to the next lower root to halfway to the
// next higher one (the main sample's root counts as one), the ends to the edges.
export function spreadKeys(zones: KeyZone[], mainRoot: number | null): KeyZone[] {
  const roots = [...new Set([...zones.map(z => z.root), ...(mainRoot === null ? [] : [mainRoot])])].sort((a, b) => a - b);
  return zones.map(z => {
    const i = roots.indexOf(z.root);
    const lo = i === 0 ? 0 : Math.floor((roots[i - 1] + z.root) / 2) + 1;
    const hi = i === roots.length - 1 ? 127 : Math.floor((z.root + roots[i + 1]) / 2);
    return { ...z, keyLo: lo, keyHi: hi };
  });
}
