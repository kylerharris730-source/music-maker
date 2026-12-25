// Measuring the round trip: a row of short bursts goes out of the speakers (or
// a cable) and comes back in through the input; how late they arrive is the
// delay recordings are moved back by.

const rate = 44100;
// Uneven gaps, so the row matches itself at one delay only. Seconds from the first.
const times = [0, 0.23, 0.41, 0.72, 0.94, 1.27, 1.45, 1.81];
export const testSeconds = 2.6;
export const longestDelay = 0.7;

// A burst of noise, 3 ms: the same every time.
function burst(): Float32Array {
  const n = Math.round(rate * 0.003), out = new Float32Array(n);
  let seed = 0x1234567;
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    out[i] = ((seed >>> 0) / 2 ** 31 - 1) * Math.sin(Math.PI * (i + 0.5) / n) * 0.6;
  }
  return out;
}

export function testSignal(): Float32Array {
  const out = new Float32Array(Math.round(rate * (times[times.length - 1] + 0.05))), b = burst();
  for (const t of times) out.set(b, Math.round(t * rate));
  return out;
}

// Where in a recording the test signal is, as frames from its start, or null
// if it cannot be told. from: the earliest frame it could be at.
export function findTestSignal(x: Float32Array, from: number): number | null {
  const b = burst(), at = times.map(t => Math.round(t * rate)), lags = Math.round(longestDelay * rate);
  // How like the burst the recording is, starting at each frame.
  const last = at[at.length - 1], like = new Float32Array(lags + last + 1);
  let energyB = 0;
  for (const v of b) energyB += v * v;
  for (let i = 0; i < like.length; i++) {
    let s = 0, e = 0;
    const p = from + i;
    if (p < 0 || p + b.length > x.length) continue;
    for (let j = 0; j < b.length; j++) { s += x[p + j] * b[j]; e += x[p + j] * x[p + j]; }
    like[i] = e > 1e-9 ? s / Math.sqrt(e * energyB) : 0;     // whatever its level
  }
  // Every burst at the same delay. A cable or a microphone may turn the signal upside down.
  const score = new Float32Array(lags);
  for (let d = 0; d < lags; d++) { let s = 0; for (const a of at) s += like[d + a]; score[d] = Math.abs(s) / at.length; }
  let best = 0, total = 0;
  for (let d = 0; d < lags; d++) { total += score[d]; if (score[d] > score[best]) best = d; }
  const mean = total / lags;
  if (score[best] < 0.2 || score[best] < mean * 6) return null;      // noise alone reaches about 0.13
  // Sound also reaches the microphone by way of the walls, later: the first strong arrival counts.
  for (let d = Math.max(0, best - 400); d < best; d++) if (score[d] > score[best] * 0.8) { best = d; break; }
  return from + best;
}
