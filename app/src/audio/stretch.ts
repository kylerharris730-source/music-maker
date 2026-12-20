// Time-stretching and pitch-shifting a recording, worked out ahead of playing.
// The result is ordinary audio the engine plays like any sample.
//
// Two ways, as a clip's Stretch setting picks:
// - beats: the recording is cut at its hits and on a 16th-note grid, and each
//   piece plays at its own speed from where it now falls; a piece with time to
//   spare repeats its tail, one short of time is cut with a quick fade. Hits
//   stay sharp; held notes can buzz when slowed a lot.
// - tones: a phase vocoder with phase locking. Held notes and voices stay
//   smooth; hits soften a little.
// Pitch: stretch to `ratio` times the length, then resample back, which
// raises the pitch by `ratio` and keeps the timing.

export type StretchMode = 'beats' | 'tones';

export interface StretchJob {
  channels: Float32Array[];
  outFrames: number;
  map: (out: number) => number;      // input frame heard at each output frame; rising
  unmap: (input: number) => number;  // its inverse
  ratio: number;                     // pitch ratio, 2 ** (semitones / 12)
  mode: StretchMode;
  boundaries?: number[];             // beats: input frames to cut at
  hits?: number[];                   // beats: those of them that are hits
}

export function stretch(job: StretchJob): Float32Array[] {
  const { channels, outFrames, ratio } = job;
  const zFrames = Math.ceil(outFrames * ratio) + 64;
  const zmap = (u: number) => job.map(u / ratio);
  const z = job.mode === 'tones'
    ? vocoder(channels, zFrames, zmap)
    : pieces(channels, zFrames, input => job.unmap(input) * ratio, job.boundaries ?? [], new Set(job.hits ?? []));
  return Math.abs(ratio - 1) < 1e-9 ? z.map(c => c.slice(0, outFrames)) : z.map(c => resampleBy(c, ratio, outFrames));
}

// ---- beats -------------------------------------------------------------------

function pieces(channels: Float32Array[], zFrames: number, toZ: (input: number) => number, cuts: number[], hits: Set<number>): Float32Array[] {
  const out = channels.map(() => new Float32Array(zFrames));
  const length = channels[0].length;
  const xf = Math.round(0.004 * 44100), click = Math.round(0.0005 * 44100);
  const bounds = [...new Set([0, ...cuts.map(Math.round)])].filter(b => b >= 0 && b < length).sort((a, b) => a - b);
  // Pieces shorter than three fades join the one before.
  const kept: number[] = [];
  for (const b of bounds) {
    if (!kept.length || b - kept[kept.length - 1] >= 3 * xf) kept.push(b);
    else if (hits.has(b) && !hits.has(kept[kept.length - 1]) && kept.length > 1) kept[kept.length - 1] = b;
  }

  const place = (at: number, read: number, len: number, fadeIn: number, fadeOut: number) => {
    const z0 = Math.round(at);
    for (let j = 0; j < len; j++) {
      const zi = z0 + j, ri = read + j;
      if (zi < 0 || zi >= zFrames || ri < 0 || ri >= length) continue;
      let g = 1;
      if (j < fadeIn) g = Math.sin((j + 0.5) / fadeIn * Math.PI / 2) ** 2;
      const left = len - j;
      if (left <= fadeOut) g *= Math.sin((left - 0.5) / fadeOut * Math.PI / 2) ** 2;
      for (let c = 0; c < channels.length; c++) out[c][zi] += channels[c][ri] * g;
    }
  };

  for (let i = 0; i < kept.length; i++) {
    const start = kept[i], end = kept[i + 1] ?? length;
    const zs = toZ(start), ze = i + 1 < kept.length ? toZ(end) : Math.max(toZ(end), zs + (end - start));
    // A piece that starts on a hit starts hard; others crossfade in from just before.
    const hit = hits.has(start) || i === 0;
    const lead = hit ? 0 : xf;
    let zAt = zs - lead, read = start - lead;
    let remaining = Math.round(ze - zAt);
    const own = end - read;
    if (remaining <= 0) continue;
    const loop = Math.max(2 * xf, Math.min(Math.round(own * 0.5), Math.round(0.1 * 44100)));
    let first = true;
    while (remaining > 0) {
      const len = first ? own : loop + xf;
      const from = first ? read : end - loop - xf;
      const fadeIn = first ? (hit ? click : xf) : xf;
      if (len >= remaining) { place(zAt, from, remaining, fadeIn, Math.min(xf, Math.max(1, remaining - fadeIn))); break; }
      place(zAt, from, len, fadeIn, xf);
      zAt += len - xf;
      remaining -= len - xf;
      first = false;
    }
  }
  return out;
}

// ---- tones -------------------------------------------------------------------

const N = 4096, H = 1024, D = 512, half = N / 2;
const window = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));

export class FFT {
  private rev: Uint32Array;
  private cos: Float64Array;
  private sin: Float64Array;
  readonly n: number;
  constructor(n: number) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = Float64Array.from({ length: n / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / n));
    this.sin = Float64Array.from({ length: n / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / n));
  }
  run(re: Float64Array, im: Float64Array) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const h = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < h; k++) {
          const wr = this.cos[k * step], wi = this.sin[k * step];
          const a = i + k, b = a + h;
          const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

function vocoder(channels: Float32Array[], zFrames: number, zmap: (u: number) => number): Float32Array[] {
  const fft = new FFT(N);
  const stereo = channels.length > 1;
  const L = channels[0], R = stereo ? channels[1] : null;
  const length = L.length;
  const outL = new Float32Array(zFrames + N), outR = stereo ? new Float32Array(zFrames + N) : null;
  const re = new Float64Array(N), im = new Float64Array(N), re2 = new Float64Array(N), im2 = new Float64Array(N);
  // Per channel and bin: magnitude, phase now, phase D earlier, synthesis phase.
  const chans = stereo ? 2 : 1;
  const mag = [new Float64Array(half + 1), new Float64Array(half + 1)];
  const ph = [new Float64Array(half + 1), new Float64Array(half + 1)];
  const phD = [new Float64Array(half + 1), new Float64Array(half + 1)];
  const syn = [new Float64Array(half + 1), new Float64Array(half + 1)];
  const outRe = [new Float64Array(half + 1), new Float64Array(half + 1)];
  const outIm = [new Float64Array(half + 1), new Float64Array(half + 1)];
  const peaks = new Int32Array(half + 1);
  let started = false;

  const load = (r: Float64Array, i: Float64Array, start: number) => {
    for (let n = 0; n < N; n++) {
      const p = start + n;
      const inside = p >= 0 && p < length;
      r[n] = inside ? L[p] * window[n] : 0;
      i[n] = inside && R ? R[p] * window[n] : 0;
    }
    fft.run(r, i);
  };
  // Pulls one channel's spectrum out of a two-channel FFT.
  const split = (r: Float64Array, i: Float64Array, c: number, k: number): [number, number] => {
    const m = (N - k) % N;
    return c === 0 ? [(r[k] + r[m]) / 2, (i[k] - i[m]) / 2] : [(i[k] + i[m]) / 2, -(r[k] - r[m]) / 2];
  };

  const frames = Math.ceil(zFrames / H) + 2;
  for (let f = 0; f < frames; f++) {
    const centre = f * H;
    const at = Math.round(zmap(centre));
    load(re, im, at - half);
    load(re2, im2, at - half - D);
    for (let c = 0; c < chans; c++) {
      for (let k = 0; k <= half; k++) {
        const [a, b] = stereo ? split(re, im, c, k) : [re[k], im[k]];
        const [a2, b2] = stereo ? split(re2, im2, c, k) : [re2[k], im2[k]];
        mag[c][k] = Math.hypot(a, b);
        ph[c][k] = Math.atan2(b, a);
        phD[c][k] = Math.atan2(b2, a2);
      }
      // Peaks: louder than two bins either side. Each bin follows its nearest peak.
      let np = 0;
      const m = mag[c];
      for (let k = 2; k < half - 1; k++) if (m[k] > m[k - 1] && m[k] >= m[k + 1] && m[k] > m[k - 2] && m[k] >= m[k + 2]) peaks[np++] = k;
      const s = syn[c];
      for (let p = 0; p < np; p++) {
        const k = peaks[p];
        const omega = 2 * Math.PI * k / N;
        const trueOmega = omega + wrap(ph[c][k] - phD[c][k] - omega * D) / D;
        s[k] = started ? s[k] + trueOmega * H : ph[c][k];
      }
      let p = 0;
      for (let k = 0; k <= half; k++) {
        while (p + 1 < np && Math.abs(peaks[p + 1] - k) <= Math.abs(peaks[p] - k)) p++;
        let phase: number;
        if (np === 0) phase = started ? s[k] + 2 * Math.PI * k / N * H : ph[c][k];
        else if (peaks[p] === k) phase = s[k];
        else phase = s[peaks[p]] + ph[c][k] - ph[c][peaks[p]];
        if (np === 0 || peaks[p] !== k) s[k] = phase;
        outRe[c][k] = m[k] * Math.cos(phase);
        outIm[c][k] = m[k] * Math.sin(phase);
      }
    }
    started = true;
    // Both channels back through one inverse FFT: left real, right imaginary.
    for (let k = 0; k <= half; k++) {
      const lr = outRe[0][k], li = outIm[0][k];
      const rr = stereo ? outRe[1][k] : 0, ri = stereo ? outIm[1][k] : 0;
      // S[k] = Lk + i Rk; S[N-k] = conj(Lk) + i conj(Rk). Inverse via conjugates.
      re[k] = lr - ri; im[k] = -(li + rr);
      if (k > 0 && k < half) { re[N - k] = lr + ri; im[N - k] = -(-li + rr); }
    }
    fft.run(re, im);
    const start = centre - half;
    for (let n = 0; n < N; n++) {
      const o = start + n;
      if (o < 0 || o >= outL.length) continue;
      const w = window[n] / (N * 1.5);
      outL[o] += re[n] * w;
      if (outR) outR[o] += -im[n] * w;
    }
  }
  const result = [outL.slice(0, zFrames)];
  if (outR) result.push(outR.slice(0, zFrames));
  return result;
}

// ---- resampling --------------------------------------------------------------

const zeros = 8, perZero = 256;
const kernel = (() => {
  const n = zeros * perZero;
  const k = new Float64Array(n + 2);
  for (let i = 0; i <= n; i++) {
    const x = i / perZero;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.42 + 0.5 * Math.cos(Math.PI * x / zeros) + 0.08 * Math.cos(2 * Math.PI * x / zeros);
    k[i] = sinc * w;
  }
  return k;
})();

// y[t] = x[t × ratio], low-passed when it speeds up so nothing folds back.
export function resampleBy(x: Float32Array, ratio: number, frames: number): Float32Array {
  const y = new Float32Array(frames);
  const scale = Math.min(1, 1 / ratio);
  const reach = Math.ceil(zeros / scale);
  for (let t = 0; t < frames; t++) {
    const pos = t * ratio;
    const centre = Math.floor(pos);
    let sum = 0;
    for (let j = centre - reach + 1; j <= centre + reach; j++) {
      if (j < 0 || j >= x.length) continue;
      const d = Math.abs(pos - j) * scale * perZero;
      const i = d | 0;
      if (i >= zeros * perZero) continue;
      const f = d - i;
      sum += x[j] * (kernel[i] + (kernel[i + 1] - kernel[i]) * f);
    }
    y[t] = sum * scale;
  }
  return y;
}
