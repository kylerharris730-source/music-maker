// WAV files, and halving 44.1 kHz to the game's 22,050 Hz.

// A low-pass filter for halving the rate: a Kaiser-windowed sinc that passes
// up to about 10 kHz and stops by 11,025 Hz, the new rate's limit.
export function halfbandKernel(taps = 255, cutoff = 10500, rate = 44100, beta = 8): Float32Array {
  const k = new Float32Array(taps);
  const mid = (taps - 1) / 2;
  const fc = cutoff / rate;
  const i0 = (x: number) => { let s = 1, t = 1; for (let n = 1; n < 30; n++) { t *= (x / (2 * n)) ** 2; s += t; } return s; };
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = i0(beta * Math.sqrt(1 - (x / mid) ** 2)) / i0(beta);
    k[i] = sinc * w;
    sum += k[i];
  }
  for (let i = 0; i < taps; i++) k[i] /= sum;
  return k;
}

// Every second sample after the filter. With wrap, the signal is treated as a
// loop, so its end flows into its start with no seam.
export function halveRate(x: Float32Array, wrap: boolean, kernel = halfbandKernel()): Float32Array {
  const n = x.length, half = (kernel.length - 1) / 2;
  const out = new Float32Array(Math.floor(n / 2));
  for (let o = 0; o < out.length; o++) {
    const c = o * 2;
    let s = 0;
    if (c - half >= 0 && c + half < n) {
      for (let j = 0, i = c - half; j < kernel.length; j++, i++) s += x[i] * kernel[j];
      out[o] = s;
      continue;
    }
    for (let j = 0; j < kernel.length; j++) {
      let i = c + j - half;
      if (i < 0 || i >= n) {
        if (!wrap) continue;
        i = ((i % n) + n) % n;
      }
      s += x[i] * kernel[j];
    }
    out[o] = s;
  }
  return out;
}

// 16-bit PCM with triangular dither, or 24-bit. A fixed seed: the same song
// always writes the same file.
// 32 bits: IEEE float, which keeps peaks over full scale (stems that skip the limiter).
export function encodeWav(channels: Float32Array[], rate: number, bits: 16 | 24 | 32 = 16): Uint8Array {
  const frames = channels[0].length, count = channels.length, bytes = bits / 8;
  const data = frames * count * bytes;
  const out = new Uint8Array(44 + data);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + data, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, count, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * count * bytes, true); v.setUint16(32, count * bytes, true); v.setUint16(34, bits, true);
  tag(36, 'data'); v.setUint32(40, data, true);
  if (bits === 32) {
    for (let i = 0, at = 44; i < frames; i++) for (let c = 0; c < count; c++, at += 4) v.setFloat32(at, channels[c][i], true);
    return out;
  }
  let seed = 0x2545f491;
  const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  const full = bits === 16 ? 32767 : 8388607;
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const dither = bits === 16 ? rand() - rand() : 0;
      const s = Math.max(-full - 1, Math.min(full, Math.round(channels[c][i] * full + dither)));
      if (bits === 16) { v.setInt16(at, s, true); at += 2; }
      else { out[at] = s & 255; out[at + 1] = (s >> 8) & 255; out[at + 2] = (s >> 16) & 255; at += 3; }
    }
  }
  return out;
}

// Reads a WAV: 8, 16, 24 or 32-bit PCM, or 32-bit float.
export function decodeWav(bytes: Uint8Array): { rate: number; bits: number; channels: Float32Array[] } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let at = 12, rate = 0, bits = 0, count = 0, format = 1;
  while (at + 8 <= bytes.length) {
    const id = tag(at), size = v.getUint32(at + 4, true);
    if (id === 'fmt ') {
      format = v.getUint16(at + 8, true);
      count = v.getUint16(at + 10, true); rate = v.getUint32(at + 12, true); bits = v.getUint16(at + 22, true);
      if (format === 0xfffe && size >= 40) format = v.getUint16(at + 32, true);   // WAVE_FORMAT_EXTENSIBLE: the sub-format
    }
    if (id === 'data') {
      if (!count || ![8, 16, 24, 32].includes(bits) || (format !== 1 && format !== 3)) throw new Error(`Unsupported WAV (${bits}-bit, format ${format})`);
      const bytesPer = bits / 8, frames = Math.floor(Math.min(size, bytes.length - at - 8) / (bytesPer * count));
      const channels = Array.from({ length: count }, () => new Float32Array(frames));
      let p = at + 8;
      for (let i = 0; i < frames; i++) for (let c = 0; c < count; c++) {
        let x: number;
        if (bits === 8) x = (bytes[p] - 128) / 128;
        else if (bits === 16) x = v.getInt16(p, true) / 32768;
        else if (bits === 24) x = ((bytes[p] | bytes[p + 1] << 8 | bytes[p + 2] << 16) << 8 >> 8) / 8388608;
        else x = format === 3 ? v.getFloat32(p, true) : v.getInt32(p, true) / 2147483648;
        channels[c][i] = x;
        p += bytesPer;
      }
      return { rate, bits, channels };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error('WAV has no data');
}
