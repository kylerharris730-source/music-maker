// Integrated loudness (LUFS) of any recording, as ITU-R BS.1770-4 and EBU R128
// measure it: weighted for the ear, in 400 ms blocks, with the quiet ones left out.
export function integratedLoudness(channels: Float32Array[], rate: number): number {
  const n = channels[0]?.length ?? 0, block = Math.round(rate * 0.4), hop = Math.round(rate * 0.1);
  if (n < block) return -Infinity;
  // The energy of every 100 ms, both channels together, after the two filters.
  const power = new Float64Array(Math.floor(n / hop));
  const shelf = highShelf(rate), low = highPass(rate);
  for (const x of channels) {
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0;
    for (let k = 0; k < power.length; k++) {
      let sum = 0;
      for (let i = k * hop; i < (k + 1) * hop; i++) {
        const s = x[i], y = shelf[0] * s + a1;
        a1 = shelf[1] * s - shelf[3] * y + a2; a2 = shelf[2] * s - shelf[4] * y;
        const z = low[0] * y + b1;
        b1 = low[1] * y - low[3] * z + b2; b2 = low[2] * y - low[4] * z;
        sum += z * z;
      }
      power[k] += sum;
    }
    // One channel plays on both sides.
    if (channels.length === 1) for (let k = 0; k < power.length; k++) power[k] *= 2;
  }
  const blocks: number[] = [];
  for (let k = 0; k + 4 <= power.length; k++) blocks.push((power[k] + power[k + 1] + power[k + 2] + power[k + 3]) / (4 * hop));
  const loud = (z: number) => -0.691 + 10 * Math.log10(z + 1e-20), mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;
  const heard = blocks.filter(z => loud(z) > -70);
  if (!heard.length) return -Infinity;
  const gate = loud(mean(heard)) - 10, kept = heard.filter(z => loud(z) > gate);
  return loud(mean(kept.length ? kept : heard));
}

// b0 b1 b2 a1 a2, for the sampling rate (the standard gives them at 48 kHz).
function highShelf(rate: number): number[] {
  const k = Math.tan(Math.PI * 1681.974450955533 / rate), q = 0.7071752369554196, vh = 10 ** (3.999843853973347 / 20), vb = vh ** 0.4996667741545416, a0 = 1 + k / q + k * k;
  return [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
}
function highPass(rate: number): number[] {
  const k = Math.tan(Math.PI * 38.13547087602444 / rate), q = 0.5003270373238773, a0 = 1 + k / q + k * k;
  return [1, -2, 1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
}
