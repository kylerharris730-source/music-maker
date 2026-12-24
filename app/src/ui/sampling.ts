// Getting audio into a song: reading its samples from disk, importing files
// onto the timeline or into a sampler, and keeping microphone takes. Each
// import is one undo step; the WAV files themselves stay in the song folder.
import { files } from '../storage';
import { readSampleWav, sampleFileName, samples, tidyChannels, wavBytes, evenSlices, slicesAt, sampleRate, type SampleAudio } from '../audio/samples.ts';
import { mainPitch, noteInName, onsets, strongest } from '../audio/sampletools.ts';
import { beatsFor } from '../song/tempo.ts';
import { audioSound, findTrack, padCount, samplerSound, type SampleInfo, type Song } from '../song/model.ts';
import type { Command, SamplerValues } from '../song/commands.ts';
import type { AppState } from './state';
import type { Session } from './songs';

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
            samples.set(s.file, readSampleWav(await files.readSample(id, s.file)));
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
      this.state.toast(`${failed} sample${failed > 1 ? 's are' : ' is'} missing from the song folder. Songs (Ctrl+O) ▸ Relink finds ${failed > 1 ? 'them' : 'it'}.`);
    }
  }

  // ---- relinking samples whose files went missing --------------------------------
  missing(song: Song): SampleInfo[] { return song.samples.filter(s => samples.missing.has(s.file)); }

  // Puts this audio in place of a missing sample's file, under the same name, so
  // every track using it plays it again. Returns a note when it may not fit.
  async relink(info: SampleInfo, file: AudioFile): Promise<string> {
    const id = this.session.id;
    if (!id) throw new Error('No song is open');
    const audio = await this.decode(file.bytes);
    await files.writeSample(id, info.file, wavBytes(audio));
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
    await files.writeSample(id, file, wavBytes(audio));
    samples.set(file, audio);
    return { type: 'addSample', sample: { name: name.slice(0, 60), file, frames: audio.frames, channels: audio.channels.length, ...(source ? { source } : {}) } };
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
