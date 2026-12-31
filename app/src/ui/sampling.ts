// Getting audio into a song: reading its samples from disk, importing files
// onto the timeline or into a sampler, and keeping microphone takes. Each
// import is one undo step; the WAV files themselves stay in the song folder.
import { files } from '../storage';
import { readSampleWav, sampleFileName, samples, tidyChannels, wavBytes, evenSlices, slicesAt, sampleRate, type SampleAudio } from '../audio/samples.ts';
import { builtInUrl, fitFrames, isBuiltIn } from '../audio/instruments.ts';
import { mainPitch, noteInName, onsets, strongest } from '../audio/sampletools.ts';
import { beatsFor } from '../song/tempo.ts';
import { audioSound, findTrack, padCount, samplerSound, type SampleInfo, type Song } from '../song/model.ts';
import type { Command, SamplerValues } from '../song/commands.ts';
import type { AppState } from './state';
import type { Session } from './songs';
import type { TakeWriter } from '../recorder.ts';
import { WavStream } from '../audio/wav.ts';
import { joinChunks } from '../audio/mic.ts';
import { audioSetting } from '../audio/settings.ts';
import { secondsBetween } from '../song/tempo.ts';
import { keyNames } from '../platform.ts';

export interface AudioFile { name: string; bytes: Uint8Array }

export const audioExtensions = /\.(wav|mp3|ogg|oga|flac|m4a|aac|opus|webm|aif|aiff)$/i;
const baseName = (name: string) => name.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{2,4}$/i, '');

export class Sampling {
  private loading = new Map<string, Promise<void>>();
  constructor(private state: AppState, private session: Session) {}

  // Reads any of the song's samples not yet in memory. Resolves once every one
  // has loaded or failed, including reads another call had already started.
  async ensureLoaded(song: Song) {
    const id = this.session.id;
    if (!id) return;
    const waits: Promise<void>[] = [];
    let failed = 0;
    for (const s of song.samples) {
      if (samples.has(s.file)) continue;
      let p = this.loading.get(s.file);
      if (!p) {
        p = (async () => {
          try {
            samples.set(s.file, isBuiltIn(s) ? await this.builtIn(s) : readSampleWav(await files.readSample(id, s.file)));
          } catch (err) {
            samples.missing.add(s.file);
            failed++;
            console.warn(`Could not read the sample “${s.name}”`, err);
          } finally {
            this.loading.delete(s.file);
          }
        })();
        this.loading.set(s.file, p);
      }
      waits.push(p);
    }
    await Promise.all(waits);
    if (failed) {
      this.state.notify('song');
      this.state.toast(`${failed} sample${failed > 1 ? 's are' : ' is'} missing from the song folder. Songs (${keyNames('Ctrl+O')}) ▸ Relink finds ${failed > 1 ? 'them' : 'it'}.`);
    }
  }

  // One of the app's own recordings (audio/instruments.ts).
  private async builtIn(s: SampleInfo): Promise<SampleAudio> {
    const url = builtInUrl(s.file), r = url ? await fetch(url) : null;
    if (!r?.ok) throw new Error('This version of the app does not have it');
    return fitFrames(await this.decode(new Uint8Array(await r.arrayBuffer())), s.frames);
  }

  // ---- relinking samples whose files went missing --------------------------------
  missing(song: Song): SampleInfo[] { return song.samples.filter(s => samples.missing.has(s.file) && !isBuiltIn(s)); }

  // Puts this audio in place of a missing sample's file, under the same name, so
  // every track using it plays it again. Returns a note when it may not fit.
  async relink(info: SampleInfo, file: AudioFile): Promise<string> {
    const id = this.session.id;
    if (!id) throw new Error('No song is open');
    const audio = await this.decode(file.bytes);
    await files.writeSample(id, info.file, wavBytes(audio, audioSetting.bits));
    samples.set(info.file, audio);
    this.state.notify('song');
    const off = info.frames ? Math.abs(audio.frames - info.frames) / info.frames : 0;
    return off > 0.01 ? `“${file.name}” is ${(audio.frames / sampleRate).toFixed(2)} s, the original was ${(info.frames / sampleRate).toFixed(2)} s, so chop points may not line up.` : '';
  }

  // Looks through a folder (and four levels below) for files named like the
  // missing samples, and relinks each one found.
  async relinkFromFolder(song: Song, dir: string): Promise<{ found: string[]; notes: string[] }> {
    const key = (n: string) => baseName(n).toLowerCase().replace(/[^a-z0-9]+/g, '');
    const byKey = new Map<string, string>();
    for (const f of await files.listAudio(dir)) { const k = key(f.path); if (!byKey.has(k)) byKey.set(k, f.path); }
    const found: string[] = [], notes: string[] = [];
    for (const info of this.missing(song)) {
      const names = [info.source ?? '', info.name, info.file.replace(/-[a-z0-9]{6}\.wav$/i, '')].filter(Boolean).map(key);
      const hit = names.map(k => byKey.get(k)).find(Boolean);
      if (!hit) continue;
      const note = await this.relink(info, await files.readAudio(hit));
      found.push(info.name);
      if (note) notes.push(note);
    }
    return { found, notes };
  }

  // Any format Chromium reads (WAV, MP3, OGG, FLAC, M4A...), at the engine's rate.
  async decode(bytes: Uint8Array): Promise<SampleAudio> {
    const buf = await this.state.engine.context.decodeAudioData(bytes.slice().buffer);
    const channels = tidyChannels(Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i).slice()));
    return { channels, frames: buf.length };
  }

  // Writes the audio into the song folder; returns the command that adds it to
  // the song. A premade kit's file has a name of its own, the same in every song.
  async store(audio: SampleAudio, name: string, source?: string, as?: string): Promise<Command> {
    const id = this.session.id;
    if (!id) throw new Error('No song is open');
    const file = as ?? sampleFileName(name);
    await files.writeSample(id, file, wavBytes(audio, as ? 16 : audioSetting.bits));
    samples.set(file, audio);
    return { type: 'addSample', sample: { name: name.slice(0, 60), file, frames: audio.frames, channels: audio.channels.length, ...(source ? { source } : {}) } };
  }

  // A file for a recording, written to the song folder as it is made, so a
  // crash or a power cut loses a moment of it and not the take.
  async writer(name: string, count: number): Promise<TakeWriter> {
    const id = () => { if (!this.session.id) throw new Error('No song is open'); return this.session.id; };
    const file = sampleFileName(name), stream = new WavStream(count, sampleRate, audioSetting.bits);
    await files.partStart(id(), file, stream.header());
    const chunks: { frame: number; channels: Float32Array[] }[] = [];
    let next = -1, failed: Error | null = null;
    let writing: Promise<unknown> = Promise.resolve();
    const append = (channels: Float32Array[]) => {
      const bytes = stream.write(channels);
      writing = writing.then(() => files.partAppend(id(), file, bytes)).catch(err => { failed ??= err as Error; });
    };
    return {
      place: (trackId, beat) => { writing = writing.then(() => files.partPlace(id(), file, JSON.stringify({ trackId, beat }))).catch(() => {}); },
      write: (frame, channels) => {
        // Silence for anything the input missed, so the file keeps time.
        if (next >= 0 && frame > next) append(channels.map(() => new Float32Array(frame - next)));
        next = frame + channels[0].length;
        chunks.push({ frame, channels });
        append(channels);
      },
      finish: async () => {
        await writing;
        const take = joinChunks(chunks);
        if (!take || take.audio.frames < 256) { await files.partDrop(id(), file); return null; }
        const channels = tidyChannels(take.audio.channels), audio = { channels, frames: take.audio.frames };
        if (failed || channels.length !== count) {
          // The disk could not keep up, or both sides are the same: written again in one go.
          await files.writeSample(id(), file, wavBytes(audio, audioSetting.bits));
          await files.partDrop(id(), file).catch(() => {});
        } else await files.partFinish(id(), file, stream.header());
        samples.set(file, audio);
        return { name: name.slice(0, 60), file, frames: audio.frames, channels: channels.length, source: 'Microphone', startFrame: take.startFrame };
      },
      drop: () => { void writing.then(() => files.partDrop(id(), file)).catch(() => {}); },
    };
  }

  // Recordings that a crash cut short go back where they were being made.
  async recover() {
    const id = this.session.id;
    if (!id) return;
    const found = await files.recoverParts(id).catch(() => []);
    if (!found.length || this.session.id !== id) return;
    const h = this.state.history;
    const read: { file: string; place: string | null; audio: SampleAudio }[] = [];
    for (const { file, place } of found) {
      try { read.push({ file, place, audio: readSampleWav(await files.readSample(id, file)) }); } catch (err) { console.warn('Could not read a recovered recording', file, err); }
    }
    if (!read.length || this.session.id !== id) return;
    h.begin('Recover recording');
    try {
      for (const { file, audio, place: text } of read) {
        let place: { trackId: number; beat: number } | null = null;
        try { place = JSON.parse(text ?? 'null'); } catch { /* it goes at the start */ }
        samples.set(file, audio);
        const sample = h.do({ type: 'addSample', sample: { name: 'Recovered take', file, frames: audio.frames, channels: audio.channels.length, source: 'Microphone' } })!;
        const track = findTrack(h.song, place?.trackId ?? null);
        const trackId = track?.kind === 'audio' ? track.id : h.do({ type: 'addTrack', sound: audioSound, kind: 'audio', name: 'Recovered recording' })!;
        const beat = place?.beat ?? 0, from = beat < 0 ? secondsBetween(h.song, 0, -beat) : 0;
        h.do({ type: 'addTakes', trackId, sample, passes: [{ beat: Math.max(0, beat), from, length: audio.frames / sampleRate - from }] });
      }
      h.commit();
      this.state.toast(`Recovered ${read.length === 1 ? 'a recording' : `${read.length} recordings`} that was being made when Music Maker closed`);
    } catch (err) {
      h.cancel();
      console.warn('Could not put back a recovered recording', err);
    }
  }

  async readFile(f: File): Promise<AudioFile> { return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }; }

  // Files onto the timeline at a beat: onto the audio track given, one after
  // another, or each onto a new audio track. Returns the new region ids.
  async toTimeline(list: AudioFile[], beat: number, trackId?: number): Promise<number[]> {
    const decoded: { name: string; audio: SampleAudio; source: string }[] = [];
    for (const f of list) {
      try { decoded.push({ name: baseName(f.name), audio: await this.decode(f.bytes), source: f.name }); }
      catch { this.state.toast(`Could not read ${f.name} as audio`); }
    }
    if (!decoded.length) return [];
    const adds: Command[] = [];
    for (const d of decoded) adds.push(await this.store(d.audio, d.name, d.source));
    const h = this.state.history;
    const target = findTrack(this.state.song, trackId ?? null);
    h.begin(decoded.length === 1 ? `Import ${decoded[0].name}` : `Import ${decoded.length} files`);
    const regions: number[] = [];
    try {
      let at = beat;
      decoded.forEach((d, i) => {
        const sample = h.do(adds[i])!;
        const track = target?.kind === 'audio' ? target.id : h.do({ type: 'addTrack', sound: audioSound, kind: 'audio', name: d.name.slice(0, 40) })!;
        const start = target?.kind === 'audio' ? at : beat;
        const length = beatsFor(this.state.song, d.audio.frames / sampleRate, start);
        regions.push(h.do({ type: 'addRegion', trackId: track, region: { name: d.name, start, length, audio: { sample, offset: 0 } } })!);
        at += length;
      });
      h.commit();
    } catch (err) {
      h.cancel();
      throw err;
    }
    return regions;
  }

  // Settings that suit a fresh sample: chop mode cuts it at its 16 strongest
  // hits (or evenly, when it has few); both modes get its root note, so
  // switching to classic later plays it in tune. A note in the file name
  // ("Piano_C4.wav") is trusted for its letter: when the pitch finder agrees on
  // the letter, the finder's octave and cents are used (libraries number
  // octaves differently: VCSL's Kawai piano calls middle C "C3"); when it does
  // not, or finds nothing, the name wins (the finder can lock onto an overtone).
  initialSampler(audio: SampleAudio, mode: 'chop' | 'classic', sample: number, name?: string): SamplerValues {
    const info = this.state.history.song.samples.find(x => x.id === sample);
    const named = noteInName(name ?? info?.source ?? info?.name ?? '');
    const pitch = mainPitch(audio);
    const agrees = named !== null && pitch !== null && ((pitch.note - named) % 12 + 12) % 12 === 0;
    const root = agrees || named === null ? pitch?.note ?? 60 : named;
    const tune = pitch && (agrees || named === null) ? -pitch.cents / 100 : 0;
    const base: SamplerValues = { sample, mode, start: 0, end: audio.frames, root, tune, loopStart: 0, loopEnd: audio.frames };
    if (mode === 'chop') {
      const hits = onsets(audio);
      base.slices = hits.length >= 4 ? slicesAt(strongest(hits, padCount).map(h => h.frame), audio.frames) : evenSlices(0, audio.frames);
    }
    return base;
  }

  // A file into a sampler track (a new one if none given). One undo step.
  async toSampler(file: AudioFile, trackId: number | null, mode?: 'chop' | 'classic'): Promise<number> {
    const audio = await this.decode(file.bytes);
    return this.useInSampler(audio, baseName(file.name), file.name, trackId, mode);
  }

  async useInSampler(audio: SampleAudio, name: string, source: string | undefined, trackId: number | null, mode?: 'chop' | 'classic'): Promise<number> {
    const add = await this.store(audio, name, source);
    const h = this.state.history;
    h.begin(`Sample ${name}`);
    try {
      const sample = h.do(add)!;
      const existing = findTrack(this.state.song, trackId);
      const track = existing?.kind === 'sampler' ? existing.id : h.do({ type: 'addTrack', sound: samplerSound, kind: 'sampler', name: name.slice(0, 40) })!;
      const m = mode ?? findTrack(this.state.song, track)?.sampler?.mode ?? 'chop';
      h.do({ type: 'setSampler', id: track, values: this.initialSampler(audio, m, sample, source ?? name) });
      h.commit();
      return track;
    } catch (err) {
      h.cancel();
      throw err;
    }
  }

  // Picks audio files with the system's open dialog.
  pick(multiple = true): Promise<File[]> {
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aif,.aiff';
      input.multiple = multiple;
      input.addEventListener('change', () => resolve([...(input.files ?? [])]));
      input.addEventListener('cancel', () => resolve([]));
      input.click();
    });
  }
}
