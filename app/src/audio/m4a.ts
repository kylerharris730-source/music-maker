// .m4a (AAC in an MP4 file) for Cinderlift's browser build, which loops
// web/music/*.m4a through Web Audio. Chromium's own AAC encoder (WebCodecs)
// does the encoding; this file writes the MP4 boxes around it.
//
// Gapless looping: an AAC encoder adds silence before the first sample
// ("priming") and pads the last frame. The edit list (elst) tells players to
// skip exactly that, so the decoded file is the loop and nothing else. For a
// loop, the encoder is also fed the loop's last moments before it and its first
// moments after, so the frames at both edges are encoded as part of a loop.

export interface AacTrack {
  rate: number;
  channels: number;
  config: Uint8Array;           // AudioSpecificConfig
  frames: Uint8Array[];         // one AAC frame (1024 samples) each
  skip: number;                 // samples to skip at the start: priming plus any lead-in
  length: number;               // samples to play after that
  bitrate: number;
}

const enc = new TextEncoder();
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(enc.encode(type), 4);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function full(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, u8(version, flags >> 16, flags >> 8, flags), ...parts);
}
const u8 = (...v: number[]) => Uint8Array.from(v.map(x => x & 255));
const u16 = (v: number) => u8(v >> 8, v);
const u32 = (v: number) => u8(v >>> 24, v >>> 16, v >>> 8, v);
const zeros = (n: number) => new Uint8Array(n);
const matrix = () => new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0]);
function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
// An MPEG-4 descriptor: tag, length, body.
function descriptor(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = cat(parts);
  return cat([u8(tag, 0x80, 0x80, 0x80, body.length), body]);
}

export function muxM4a(t: AacTrack): Uint8Array {
  const total = t.frames.length * 1024;
  const sizes = t.frames.map(f => f.length);
  const esds = full('esds', 0, 0,
    descriptor(3, u16(1), u8(0),
      descriptor(4, u8(0x40, 0x15), u8(0, 0x18, 0), u32(t.bitrate), u32(t.bitrate),
        descriptor(5, t.config)),
      descriptor(6, u8(2))));
  const mp4a = box('mp4a', zeros(6), u16(1), zeros(8), u16(t.channels), u16(16), zeros(4), u32(t.rate * 65536), esds);
  const stbl = (offset: number) => box('stbl',
    full('stsd', 0, 0, u32(1), mp4a),
    full('stts', 0, 0, u32(1), u32(t.frames.length), u32(1024)),
    full('stsc', 0, 0, u32(1), u32(1), u32(t.frames.length), u32(1)),
    full('stsz', 0, 0, u32(0), u32(t.frames.length), ...sizes.map(u32)),
    full('stco', 0, 0, u32(1), u32(offset)));
  const moov = (offset: number) => box('moov',
    full('mvhd', 0, 0, zeros(8), u32(t.rate), u32(t.length), u32(0x10000), u16(0x100), zeros(10), matrix(), zeros(24), u32(2)),
    box('trak',
      full('tkhd', 0, 7, zeros(8), u32(1), zeros(4), u32(t.length), zeros(8), u16(0), u16(1), u16(0x100), zeros(2), matrix(), zeros(8)),
      box('edts', full('elst', 0, 0, u32(1), u32(t.length), u32(t.skip), u16(1), u16(0))),
      box('mdia',
        full('mdhd', 0, 0, zeros(8), u32(t.rate), u32(total), u16(0x55c4), u16(0)),
        full('hdlr', 0, 0, zeros(4), enc.encode('soun'), zeros(12), enc.encode('SoundHandler\0')),
        box('minf',
          full('smhd', 0, 0, zeros(4)),
          box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
          stbl(offset)))),
    box('udta', full('meta', 0, 0, full('hdlr', 0, 0, zeros(4), enc.encode('mdir'), enc.encode('appl'), zeros(9)),
      box('ilst', box('©too', box('data', u32(1), zeros(4), enc.encode('Music Maker')))))));
  const ftyp = box('ftyp', enc.encode('M4A '), u32(0), enc.encode('M4A mp42isom'));
  const head = ftyp.length + moov(0).length;
  const mdat = box('mdat', ...t.frames);
  return cat([ftyp, moov(head + 8), mdat]);
}

// Encodes stereo audio to AAC with the browser's encoder. With loop, the
// result plays back seamlessly when repeated.
export async function encodeM4a(left: Float32Array, right: Float32Array, rate: number, loop: boolean, bitrate = 160000): Promise<Uint8Array> {
  const Encoder = (globalThis as any).AudioEncoder;
  const Data = (globalThis as any).AudioData;
  if (!Encoder || !Data) throw new Error('This window cannot encode AAC (no WebCodecs)');
  const configuration = { codec: 'mp4a.40.2', sampleRate: rate, numberOfChannels: 2, bitrate };
  const support = await Encoder.isConfigSupported(configuration);
  if (!support.supported) throw new Error(`AAC at ${rate} Hz is not supported here`);
  const n = left.length;
  const lead = loop ? Math.min(n, 4096) : 0;
  const frames: Uint8Array[] = [];
  let config: Uint8Array | null = null;
  let firstTimestamp: number | null = null;
  let failure: unknown = null;
  const encoder = new Encoder({
    output: (chunk: any, meta: any) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      frames.push(bytes);
      if (firstTimestamp === null) firstTimestamp = chunk.timestamp;
      const d = meta?.decoderConfig?.description;
      if (d && !config) config = new Uint8Array(d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    },
    error: (e: unknown) => { failure = e; },
  });
  encoder.configure({ ...configuration, aac: { format: 'aac' } });
  // Lead-in (the loop's end), the audio, and a tail (the loop's start).
  const at = (i: number) => loop ? ((i % n) + n) % n : i;
  const totalIn = lead + n + lead;
  const block = 4096;
  for (let pos = 0; pos < totalIn; pos += block) {
    const count = Math.min(block, totalIn - pos);
    const planar = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const src = pos + i - lead;
      const k = at(src);
      planar[i] = k >= 0 && k < n ? left[k] : 0;
      planar[count + i] = k >= 0 && k < n ? right[k] : 0;
    }
    const data = new Data({ format: 'f32-planar', sampleRate: rate, numberOfFrames: count, numberOfChannels: 2, timestamp: Math.round(pos / rate * 1e6), data: planar });
    encoder.encode(data);
    data.close();
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  if (!frames.length) throw new Error('The AAC encoder produced nothing');
  // AAC-LC, the rate's index, the channel count, when the encoder gives no config.
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];
  const ri = rates.indexOf(rate);
  config ??= u8((2 << 3) | (ri >> 1), ((ri & 1) << 7) | (2 << 3));
  // Priming: WebCodecs stamps each frame with the input time it decodes to, so
  // a first frame stamped before 0 holds that much priming. Chromium's encoder
  // stamps it 0 (app/tests checks the decoded file lines up, in a real window).
  const priming = firstTimestamp !== null && firstTimestamp < 0 ? Math.round(-firstTimestamp / 1e6 * rate) : 0;
  return muxM4a({ rate, channels: 2, config, frames, skip: priming + lead, length: n, bitrate });
}
