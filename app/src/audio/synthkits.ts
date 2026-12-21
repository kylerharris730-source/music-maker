// Drum kits made here, from oscillators and noise: no recordings, so nothing to
// license. Each returns 16 hits in the order of kitPads (audio/drums.ts). The
// noise is seeded, so a kit is the same every time.
const rate = 44100;
const tau = Math.PI * 2;

type Hit = Float32Array;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}

const make = (seconds: number, f: (t: number, i: number) => number): Hit => {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = f(i / rate, i);
  return out;
};
const fall = (t: number, seconds: number) => Math.exp(-t / seconds);
const add = (...parts: [Hit, number][]): Hit => {
  const out = new Float32Array(Math.max(...parts.map(([x]) => x.length)));
  for (const [x, g] of parts) for (let i = 0; i < x.length; i++) out[i] += x[i] * g;
  return out;
};
const map = (x: Hit, f: (v: number) => number): Hit => x.map(f);
const drive = (x: Hit, amount: number) => map(x, v => Math.tanh(v * amount) / Math.tanh(amount));

// The cookbook biquads.
function filter(x: Hit, type: 'low' | 'high' | 'band', hz: number, q = 0.707): Hit {
  const w = tau * Math.min(hz, rate * 0.45) / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  const [b0, b1, b2] = type === 'low' ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : type === 'high' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [al, 0, -al];
  const out = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 + 2 * c * y1 - (1 - al) * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

// A sine whose pitch falls from `from` to `to`.
function sweep(seconds: number, from: number, to: number, bend: number, decay: number): Hit {
  let phase = 0;
  return make(seconds, t => { phase += tau * (to + (from - to) * fall(t, bend)) / rate; return Math.sin(phase) * fall(t, decay); });
}
const noise = (seconds: number, decay: number, seed: number): Hit => { const r = rng(seed); return make(seconds, t => r() * fall(t, decay)); };

// Six square waves out of tune with each other: the metal in machine cymbals.
function metal(seconds: number, decay: number, base: number): Hit {
  const ratios = [1, 1.342, 1.2312, 1.6532, 1.9523, 2.1523];
  return make(seconds, t => ratios.reduce((s, r) => s + (Math.sin(tau * base * r * t) > 0 ? 1 : -1), 0) / 6 * fall(t, decay));
}
function clap(seconds: number, decay: number, seed: number, hz: number, q: number): Hit {
  const r = rng(seed);
  const x = make(seconds, t => r() * (t < 0.03 ? fall(t % 0.01, 0.003) : fall(t - 0.03, decay)));
  return filter(x, 'band', hz, q);
}
// Fewer bits and a lower sample rate, as old samplers had.
function crush(x: Hit, bits: number, hold: number): Hit {
  const steps = 2 ** (bits - 1);
  let v = 0;
  return x.map((s, i) => { if (i % hold === 0) v = Math.round(s * steps) / steps; return v; });
}

// Centred (a pulse wave is not), the loudest sample at `peak`, ending in silence.
function finish(raw: Hit, peak: number): Hit {
  const x = filter(raw, 'high', 20);
  let top = 0;
  for (const v of x) top = Math.max(top, Math.abs(v));
  const g = top ? peak / top : 0, n = x.length, tail = Math.min(n, Math.round(0.008 * rate));
  return x.map((v, i) => v * g * Math.min(1, (n - 1 - i) / tail));
}
// How loud each pad peaks, so the drums sit together before any mixing.
const peaks = [0.95, 0.75, 0.6, 0.5, 0.34, 0.34, 0.45, 0.7, 0.68, 0.66, 0.38, 0.95, 0.72, 0.36, 0.3, 0.32];
const kit = (hits: Hit[]) => hits.map((x, i) => finish(x, peaks[i]));

function house(): Hit[] {
  const tom = (hz: number) => add([sweep(0.45, hz * 1.9, hz, 0.03, 0.13), 1], [filter(noise(0.1, 0.02, hz), 'low', 2500), 0.2]);
  const hat = (s: number, d: number) => filter(add([metal(s, d, 540), 0.6], [noise(s, d, 31), 0.8]), 'high', 7500, 0.9);
  const snare = (hz: number, d: number, seed: number) => add([sweep(0.3, hz * 1.8, hz, 0.012, 0.06), 0.8], [filter(noise(0.35, d, seed), 'high', 1400), 0.6]);
  return kit([
    drive(add([sweep(0.5, 260, 50, 0.022, 0.16), 1], [filter(noise(0.02, 0.003, 1), 'high', 2000), 0.35]), 1.8),
    snare(185, 0.085, 2),
    clap(0.4, 0.075, 3, 1300, 1.1),
    add([sweep(0.06, 1900, 1700, 0.01, 0.012), 1], [sweep(0.06, 480, 460, 0.01, 0.016), 0.7]),
    hat(0.12, 0.022), hat(0.55, 0.16),
    filter(add([metal(1.8, 0.45, 430), 0.5], [noise(1.8, 0.5, 4), 0.9]), 'high', 4200),
    tom(88), tom(125), tom(175),
    filter(make(0.35, t => ((Math.sin(tau * 562 * t) > 0 ? 1 : -1) + (Math.sin(tau * 845 * t) > 0 ? 1 : -1)) * fall(t, 0.07)), 'band', 900, 1),
    drive(add([sweep(0.35, 420, 58, 0.012, 0.09), 1], [filter(noise(0.015, 0.002, 5), 'high', 3000), 0.5]), 3),
    drive(add([snare(230, 0.05, 6), 1], [clap(0.3, 0.04, 7, 1900, 1), 0.7]), 1.6),
    filter(add([metal(1.2, 0.35, 620), 0.8], [noise(1.2, 0.2, 8), 0.25]), 'high', 5200),
    filter(make(0.12, (() => { const r = rng(9); return (t: number) => r() * Math.min(1, t / 0.018) * fall(t, 0.03); })()), 'band', 7200, 1.1),
    filter(add([noise(0.25, 0.05, 10), 0.6], [metal(0.25, 0.08, 1150), 0.7]), 'high', 6800),
  ]);
}

function trap(): Hit[] {
  const tom = (hz: number) => drive(sweep(0.7, hz * 1.6, hz, 0.05, 0.22), 1.6);
  const hat = (s: number, d: number, seed: number) => filter(add([noise(s, d, seed), 1], [metal(s, d, 810), 0.5]), 'high', 9000, 1);
  return kit([
    drive(add([sweep(1.5, 190, 43, 0.03, 0.55), 1], [filter(noise(0.012, 0.002, 11), 'high', 2500), 0.3]), 2.6),
    drive(add([sweep(0.25, 420, 210, 0.01, 0.045), 0.8], [filter(noise(0.3, 0.07, 12), 'high', 2200), 0.8]), 1.5),
    add([clap(0.5, 0.06, 13, 1700, 0.9), 1], [filter(noise(0.5, 0.12, 14), 'band', 3800, 0.8), 0.25]),
    filter(add([sweep(0.08, 1250, 1100, 0.01, 0.014), 1], [noise(0.05, 0.005, 15), 0.4]), 'high', 500),
    hat(0.07, 0.013, 16), hat(0.6, 0.2, 17),
    filter(add([noise(2.2, 0.6, 18), 1], [metal(2.2, 0.5, 380), 0.3]), 'high', 5000),
    tom(70), tom(98), tom(138),
    make(0.3, t => (Math.sin(tau * 800 * t) + 0.7 * Math.sin(tau * 1185 * t)) * fall(t, 0.05)),
    drive(sweep(0.4, 320, 52, 0.02, 0.12), 4),
    add([filter(noise(0.2, 0.035, 19), 'band', 2600, 0.8), 1], [sweep(0.12, 700, 330, 0.008, 0.03), 0.5]),
    filter(add([metal(1.4, 0.4, 700), 0.7], [noise(1.4, 0.3, 20), 0.3]), 'high', 6500),
    filter(noise(0.09, 0.022, 21), 'band', 8800, 1.4),
    add([sweep(0.12, 2300, 2100, 0.02, 0.02), 0.6], [filter(noise(0.18, 0.05, 22), 'high', 8000), 0.8]),
  ]);
}

// Two pulse waves, a triangle and clocked noise, as in 8-bit consoles.
function chip(): Hit[] {
  const hiss = (seconds: number, decay: number, hold: number, seed: number) => { const r = rng(seed); let v = 0; return make(seconds, (t, i) => { if (i % hold === 0) v = r() > 0 ? 1 : -1; return v * Math.round(fall(t, decay) * 15) / 15; }); };
  const pulse = (seconds: number, from: number, to: number, bend: number, decay: number, duty = 0.5) => {
    let p = 0;
    return make(seconds, t => { p = (p + (to + (from - to) * fall(t, bend)) / rate) % 1; return (p < duty ? 1 : -1) * Math.round(fall(t, decay) * 15) / 15; });
  };
  const tri = (seconds: number, from: number, to: number, bend: number, decay: number) => {
    let p = 0;
    return make(seconds, t => { p = (p + (to + (from - to) * fall(t, bend)) / rate) % 1; return Math.round((Math.abs(p * 4 - 2) - 1) * 8) / 8 * fall(t, decay); });
  };
  return kit([
    tri(0.25, 320, 48, 0.03, 0.09),
    add([hiss(0.2, 0.05, 7, 41), 0.8], [tri(0.08, 330, 160, 0.02, 0.03), 0.8]),
    hiss(0.16, 0.04, 4, 42),
    pulse(0.04, 1500, 1200, 0.01, 0.012, 0.25),
    hiss(0.045, 0.012, 1, 43), hiss(0.28, 0.09, 1, 44),
    hiss(1.1, 0.35, 2, 45),
    tri(0.3, 220, 85, 0.06, 0.11), tri(0.28, 300, 120, 0.055, 0.1), tri(0.25, 400, 170, 0.05, 0.09),
    pulse(0.18, 830, 830, 1, 0.05, 0.25),
    add([tri(0.18, 600, 55, 0.018, 0.06), 1], [hiss(0.02, 0.006, 10, 46), 0.4]),
    hiss(0.24, 0.06, 13, 47),
    pulse(0.35, 2600, 2600, 1, 0.09, 0.125),
    hiss(0.06, 0.02, 3, 48),
    pulse(0.1, 3400, 3000, 0.03, 0.03, 0.125),
  ]);
}

// Warm and dull, through an old sampler's 12 bits.
function dusty(): Hit[] {
  const old = (x: Hit, hz: number) => filter(crush(drive(finish(x, 0.9), 1.4), 9, 2), 'low', hz);
  const tom = (hz: number) => old(add([sweep(0.4, hz * 1.4, hz, 0.04, 0.12), 1], [filter(noise(0.2, 0.05, hz), 'low', 900), 0.35]), 3200);
  const snare = (hz: number, d: number, seed: number) => add([sweep(0.25, hz * 1.4, hz, 0.015, 0.07), 0.9], [filter(noise(0.35, d, seed), 'band', 2100, 0.5), 1.1]);
  return kit([
    old(add([sweep(0.4, 150, 56, 0.03, 0.11), 1], [filter(noise(0.03, 0.008, 61), 'low', 1800), 0.5]), 2600),
    old(snare(195, 0.08, 62), 5200),
    old(clap(0.35, 0.08, 63, 1100, 0.8), 5000),
    old(add([sweep(0.07, 900, 780, 0.01, 0.016), 1], [filter(noise(0.05, 0.01, 64), 'band', 2500), 0.5]), 5000),
    old(filter(noise(0.09, 0.022, 65), 'high', 5000), 8500),
    old(filter(add([noise(0.45, 0.12, 66), 1], [metal(0.45, 0.12, 470), 0.3]), 'high', 4500), 8000),
    old(filter(add([noise(1.6, 0.42, 67), 1], [metal(1.6, 0.4, 340), 0.4]), 'high', 2800), 7000),
    tom(80), tom(112), tom(150),
    old(make(0.3, t => (Math.sin(tau * 540 * t) + 0.6 * Math.sin(tau * 800 * t) + 0.3 * Math.sin(tau * 1370 * t)) * fall(t, 0.06)), 4500),
    old(add([sweep(0.3, 110, 66, 0.02, 0.07), 1], [filter(noise(0.06, 0.015, 68), 'low', 1200), 0.8]), 2200),
    old(add([snare(240, 0.045, 69), 1], [sweep(0.05, 800, 700, 0.01, 0.01), 0.4]), 6000),
    old(filter(add([metal(1.1, 0.3, 520), 0.8], [noise(1.1, 0.25, 70), 0.4]), 'high', 3500), 7500),
    old(filter(make(0.14, (() => { const r = rng(71); return (t: number) => r() * Math.min(1, t / 0.03) * fall(t, 0.035); })()), 'band', 5200, 1), 8000),
    old(filter(add([noise(0.25, 0.07, 72), 0.7], [metal(0.25, 0.09, 980), 0.6]), 'high', 5000), 8000),
  ]);
}

export interface SynthKit { id: string; name: string; hint: string; gainDb: number; hits: () => Hit[] }
// gainDb: brings a plain beat to the 808 kit's loudness (app/tests/kits.test.ts checks it).
export const synthKits: SynthKit[] = [
  { id: 'house', name: 'House machine', hint: 'punchy, bright hats', gainDb: -12, hits: house },
  { id: 'trap', name: 'Trap', hint: 'long 808-style boom, crisp top', gainDb: -15, hits: trap },
  { id: 'dusty', name: 'Dusty sampler', hint: 'warm, dull, 12-bit', gainDb: -11, hits: dusty },
  { id: 'chip', name: '8-bit', hint: 'console bleeps and noise', gainDb: -9.5, hits: chip },
];
