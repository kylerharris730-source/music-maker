import { renderRate, renderSong, songEnd } from '../audio/render.ts';
import { encodeWav, halveRate } from '../audio/wav.ts';
import type { Song } from '../song/model.ts';
import { barNumber, barStart, beatAfter, secondsBetween } from '../song/tempo.ts';

interface ListenOptions {
  start_bar?: number;
  end_bar?: number;
  stereo?: boolean;
}

// A short offline audition. Render the lead-in too, so a sustained note or
// delay crossing the cut doesn't start from scratch at the requested bar.
export async function listen(module: WebAssembly.Module, song: Song, options: ListenOptions, trackId?: number) {
  const last = Math.round(barNumber(song, songEnd(song)));
  const first = options.start_bar ?? 1;
  const from = barStart(song, Math.max(0, first - 1));
  // Whole bars that fit in 30 seconds from there.
  const maxBars = Math.floor(barNumber(song, beatAfter(song, from, 30)) + 1e-6) - Math.max(0, first - 1);
  const end = options.end_bar ?? Math.min(last, first + Math.min(4, maxBars) - 1);
  if (!Number.isInteger(first) || !Number.isInteger(end) || first < 1 || end < first || end > last)
    throw new Error(`Choose whole bars within 1–${last}, end_bar inclusive`);
  if (end - first + 1 > maxBars)
    throw new Error(`Preview limited to 30 seconds. Request at most ${maxBars} bars at this tempo.`);

  const track = trackId === undefined ? undefined : song.tracks.find(t => t.id === trackId);
  if (trackId !== undefined && !track) throw new Error('Unknown track');
  const mix = track ? { ...song, tracks: [{ ...track, mute: false, solo: false }] } : song;
  const start = from;
  const leadIn = Math.min(start, start - beatAfter(song, start, -3));
  const rendered = await renderSong(module, mix, { start: start - leadIn, end: barStart(song, end), maxTail: 0, yieldEvery: 400 });
  const offset = Math.round(secondsBetween(song, start - leadIn, start) * renderRate);
  const left = rendered.left.subarray(offset), right = rendered.right.subarray(offset);
  const channels = options.stereo ? [left, right] : [halveRate(left.map((x, i) => (x + right[i]) / 2), false)];
  const rate = options.stereo ? renderRate : renderRate / 2;
  const bytes = encodeWav(channels, rate);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    title: song.title, track: track?.name ?? 'Full mix', start_bar: first, end_bar: end,
    seconds: +(channels[0].length / rate).toFixed(3), rate, channels: channels.length,
    audio: { data: btoa(binary), mimeType: 'audio/wav' },
  };
}
