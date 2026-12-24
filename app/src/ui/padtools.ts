// Things done with a sampler as a whole: a slice onto the timeline, a chop
// turned into the MIDI that plays the original back, a pad moved to a track
// of its own (for its own effects and mixer channel), resampling a track or
// the mix, and sampler kits saved for other songs.
import { files, type KitFile } from '../storage';
import { renderSong, stemSong } from '../audio/render.ts';
import { readSampleWav, sampleRate, samples, wavBytes, type SampleAudio } from '../audio/samples.ts';
import { exportRange } from './export';
import { audioSound, findTrack, padCount, padNote, samplerSamples, samplerSound, type SamplerSettings, type Song } from '../song/model.ts';
import { barAt, beatsFor } from '../song/tempo.ts';
import { pitchesToKit } from '../audio/drums.ts';
import type { Command } from '../song/commands.ts';
import type { AppState } from './state';

export const sliceDragType = 'text/x-music-maker-slice';

// A pad's slice as an audio clip at `beat`: on the audio track given, or a new one.
export function sliceToTimeline(st: AppState, samplerId: number, pad: number, beat: number, audioTrackId?: number) {
  const t = findTrack(st.song, samplerId);
  const s = t?.sampler;
  const slice = s?.slices[pad];
  const sample = slice?.sample ?? s?.sample;
  if (!s || !slice || sample === undefined || sample === null || slice.end - slice.start < 2) { st.toast('That pad is empty'); return; }
  const info = st.song.samples.find(x => x.id === sample);
  const h = st.history;
  h.begin(`Pad ${pad + 1} onto the timeline`);
  try {
    const target = audioTrackId ?? h.do({ type: 'addTrack', sound: audioSound, kind: 'audio', name: `${t!.name} pad ${pad + 1}`.slice(0, 40) })!;
    const id = h.do({ type: 'addRegion', trackId: target, region: {
      name: `${info?.name ?? 'Slice'} ${pad + 1}`.slice(0, 40), start: beat,
      length: beatsFor(st.song, (slice.end - slice.start) / sampleRate, beat),
      audio: { sample, offset: slice.start / sampleRate, gainDb: (slice.gainDb ?? 0) + s.gainDb, ...(slice.pitch ? { pitch: slice.pitch } : {}) },
    } });
    h.commit();
    if (id !== undefined) { st.selectedRegions = new Set([id]); st.notify('selection'); }
  } catch (err) {
    h.cancel();
    st.toast(`Could not place the slice: ${(err as Error).message}`);
  }
}

// Notes that play the chopped sample back as it was: each pad where its slice
// sat in the recording, at the song's tempo. A new region at the playhead.
export function chopToMidi(st: AppState, samplerId: number) {
  const t = findTrack(st.song, samplerId);
  const s = t?.sampler;
  if (!t || !s) return;
  const used = s.slices.map((x, i) => ({ x, i })).filter(({ x }) => x.sample === undefined && x.end - x.start >= 2).slice(0, padCount);
  if (!used.length) { st.toast('Chop the sample first'); return; }
  const first = Math.min(...used.map(u => u.x.start));
  const bar = barAt(st.song, st.playhead), start = bar.start;
  const beats = (frames: number) => beatsFor(st.song, frames / sampleRate, start);
  const notes = used.map(({ x, i }) => ({ pitch: padNote + i, start: beats(x.start - first), length: Math.max(1 / 32, beats(x.end - first) - beats(x.start - first)), velocity: 110 }));
  const end = Math.max(...notes.map(n => n.start + n.length));
  const length = Math.max(1, Math.ceil(end / bar.length - 1e-6)) * bar.length;
  const id = st.do({ type: 'addRegion', trackId: t.id, region: { name: 'Chop', start, length, notes } }, 'Notes from the chop');
  if (id !== undefined) { st.selectedRegions = new Set([id]); st.notify('selection'); }
}

// A pad onto a sampler track of its own, with its notes, so it gets its own
// effects and mixer channel. The pad stays at the same note there.
export function padToOwnTrack(st: AppState, samplerId: number, pad: number) {
  const t = findTrack(st.song, samplerId);
  const s = t?.sampler;
  if (!t || !s?.slices[pad]) return;
  const note = padNote + pad;
  const h = st.history;
  h.begin(`Pad ${pad + 1} to its own track`);
  try {
    const copy = h.do({ type: 'addTrack', sound: samplerSound, kind: 'sampler', name: `${t.name} ${pad + 1}`.slice(0, 40) })!;
    const slices = s.slices.map((x, i) => i === pad ? x : { start: 0, end: 0 });
    h.do({ type: 'setSampler', id: copy, values: { ...s, slices } });
    for (const r of t.regions) {
      const mine = r.notes.filter(n => n.pitch === note);
      if (!mine.length) continue;
      h.do({ type: 'addRegion', trackId: copy, region: { name: r.name, start: r.start, length: r.length, loopLength: r.loopLength,
        notes: mine.map(n => ({ pitch: n.pitch, start: n.start, length: n.length, velocity: n.velocity })) } });
      h.do({ type: 'removeNotes', regionId: r.id, ids: mine.map(n => n.id) });
    }
    // The pad goes quiet here.
    const left = [...s.slices];
    left[pad] = { start: 0, end: 0 };
    h.do({ type: 'setSampler', id: t.id, values: { slices: left } });
    h.commit();
    st.selectTrack(copy);
  } catch (err) {
    h.cancel();
    st.toast(`Could not move the pad: ${(err as Error).message}`);
  }
}

// ---- resampling ----------------------------------------------------------------

// What a track (or the whole mix) sounds like over the export range: the loop
// range if the loop is on, else the whole song. Through its effects; a track
// alone skips the master limiter.
export async function bounce(st: AppState, source: 'master' | number): Promise<{ audio: SampleAudio; name: string; start: number }> {
  const range = exportRange(st.song);
  let song: Song = st.song;
  let name = 'Mix';
  if (source !== 'master') {
    const t = findTrack(st.song, source);
    if (!t) throw new Error('No such track');
    name = t.name;
    song = stemSong(st.song, { name, trackIds: [t.id] });
  }
  const r = await renderSong(st.engine.module, song, { start: range.start, end: range.end, keepLevel: true, yieldEvery: 400 });
  return { audio: { channels: [r.left, r.right], frames: r.left.length }, name: `${name} resampled`, start: range.start };
}

export async function resampleToTrack(st: AppState, source: 'master' | number) {
  try {
    st.toast('Resampling…');
    const b = await bounce(st, source);
    const add = await st.sampling.store(b.audio, b.name, 'Resampled');
    const h = st.history;
    h.begin(`Resample ${b.name.replace(/ resampled$/, '')}`);
    const sample = h.do(add)!;
    const track = h.do({ type: 'addTrack', sound: audioSound, kind: 'audio', name: b.name.slice(0, 40) })!;
    h.do({ type: 'addRegion', trackId: track, region: { name: b.name, start: b.start, length: beatsFor(st.song, b.audio.frames / sampleRate, b.start), audio: { sample, offset: 0 } } });
    h.commit();
    st.toast(`Resampled onto the track “${b.name}”`);
  } catch (err) {
    st.toast(`Could not resample: ${(err as Error).message}`);
  }
}

export async function resampleIntoSampler(st: AppState, source: 'master' | number, samplerId: number, mode: 'chop' | 'classic') {
  try {
    st.toast('Resampling…');
    const b = await bounce(st, source);
    await st.sampling.useInSampler(b.audio, b.name, 'Resampled', samplerId, mode);
  } catch (err) {
    st.toast(`Could not resample: ${(err as Error).message}`);
  }
}

// ---- kits ----------------------------------------------------------------------

interface KitJson { format: 'music-maker-kit'; version: 1; name: string; samples: { name: string; file: string }[]; sampler: SamplerSettings }

// The sampler and every sample it plays, under a name, for any song.
export async function saveKit(st: AppState, samplerId: number, name: string) {
  const t = findTrack(st.song, samplerId);
  const s = t?.sampler;
  if (!s) return;
  const ids = samplerSamples(s);
  const list: KitFile[] = [];
  const index = new Map<number, number>();
  for (const id of ids) {
    const info = st.song.samples.find(x => x.id === id);
    const audio = info && samples.get(info.file);
    if (!info || !audio) throw new Error(`The sample “${info?.name ?? id}” is not loaded`);
    index.set(id, list.length);
    list.push({ name: `${String(list.length + 1).padStart(2, '0')}.wav`, bytes: wavBytes(audio) });
  }
  const map = (id: number) => index.get(id)!;
  const sampler: SamplerSettings = {
    ...s,
    sample: s.sample === null ? null : map(s.sample),
    slices: s.slices.map(x => x.sample === undefined ? x : { ...x, sample: map(x.sample) }),
    ...(s.zones ? { zones: s.zones.map(z => ({ ...z, sample: map(z.sample) })) } : {}),
  };
  const json: KitJson = { format: 'music-maker-kit', version: 1, name, sampler,
    samples: ids.map((id, i) => ({ name: st.song.samples.find(x => x.id === id)!.name, file: list[i].name })) };
  await files.saveKit(name, JSON.stringify(json, null, 1), list);
}

// A saved kit into this sampler: its samples join the song.
export async function loadKit(st: AppState, samplerId: number, name: string) {
  const kit = await files.readKit(name);
  const json = JSON.parse(kit.json) as KitJson;
  if (json.format !== 'music-maker-kit') throw new Error('That is not a sampler kit');
  const adds: Command[] = [];
  for (const s of json.samples) {
    const f = kit.files.find(x => x.name === s.file);
    if (!f) throw new Error(`The kit is missing ${s.file}`);
    adds.push(await st.sampling.store(readSampleWav(f.bytes), s.name, `Kit “${name}”`));
  }
  const h = st.history;
  h.begin(`Load kit ${name}`);
  try {
    const track = findTrack(h.song, samplerId);
    if (track?.kind === 'drums') {
      h.do({ type: 'setTrackKind', id: samplerId, kind: 'sampler', pitches: pitchesToKit(track) });
      h.setView({ steps: { ...h.song.view.steps, [samplerId]: true } });
    }
    const ids = adds.map(a => h.do(a)!);
    const k = json.sampler;
    const map = (i: number) => ids[i];
    h.do({ type: 'setSampler', id: samplerId, values: {
      ...k,
      sample: k.sample === null ? null : map(k.sample),
      slices: k.slices.map(x => x.sample === undefined ? x : { ...x, sample: map(x.sample) }),
      zones: k.zones?.map(z => ({ ...z, sample: map(z.sample) })),
    } });
    h.commit();
  } catch (err) {
    h.cancel();
    throw err;
  }
}
