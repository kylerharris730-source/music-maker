// The audio thread: the WebAssembly engine, the song player and the metronome.
// Messages in are small; nothing allocates while a song plays.
import { Player, blockFrames, type EngineCalls, type OutputEvent } from './player.ts';
import type { PlayerSong } from './compile.ts';
import { halfbandKernel } from './wav.ts';
import { loadSamplerSetup, loadSampleInto } from './samples-engine.ts';
import { engineImports } from './samples-engine.ts';
import { loadOrder, loadRack, type MixCalls } from './mixsetup.ts';

// "Hear it as the game": Cinderlift plays music at 22,050 Hz, which holds
// nothing above 11 kHz, at its 18% music level, with the 1.8× boost the game
// files carry (gameBoost in ui/export.ts).
const gameGain = 0.18 * 1.8;
interface Ear { k: Float32Array; hl: Float32Array; hr: Float32Array; pos: number }

declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown) }
declare function registerProcessor(name: string, ctor: unknown): void;

type Exports = EngineCalls & MixCalls & {
  mm_scope(slot: number): void; mm_scope_buffer(): number; mm_scope_at(): number; mm_scope_size(): number;
  mm_track_reductions(): number; mm_track_raw_peaks(): number; mm_scope_rack(slot: number, index: number, module: number): void;
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  mm_left(): number; mm_right(): number; mm_patch_buffer(): number; mm_track_peaks(): number; mm_meters(): number;
  mm_load_patch(slot: number): void; mm_set_model(slot: number, model: number): void; mm_op_mask(slot: number, mask: number): void;
  mm_track_kind(slot: number, kind: number): void;
  mm_master(id: number, value: number): void; mm_drum_set(slot: number, part: number, param: number, value: number): void;
  mm_drum_reset(slot: number): void;
  mm_mono(slot: number, on: number): void; mm_glide(slot: number, amount: number): void;
  mm_bend_range(slot: number, semitones: number): void; mm_all_notes_off(slot: number): void;
  mm_volume(v: number): void; mm_panic(): void; mm_active_voices(): number; mm_meters_reset(): void;
  mm_render(frames: number): number; mm_max_tracks(): number; mm_latency(): number;
  mm_sample_alloc(id: number, frames: number, channels: number): number; mm_sample_free(id: number): void;
  mm_zone_count(slot: number, n: number): void; mm_sampler_envelope(slot: number, a: number, d: number, s: number, r: number): void;
  mm_sampler_choke(slot: number, on: number): void; mm_zone(slot: number, index: number, ...args: number[]): void;
  mm_zone_extra(slot: number, index: number, ...args: number[]): void;
  mm_input_buffer(): number; mm_input(slot: number, frames: number): void;
};
// A track that hears a live input: which input, and its channels for left and right (from 0).
interface Monitor { slot: number; input: number; left: number; right: number; gain: number; on: boolean }

// A short pitched blip; the first beat of a bar is higher.
function makeClick(freq: number): Float32Array {
  const n = Math.round(sampleRate * 0.04);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * freq * i / sampleRate) * Math.exp(-i / (sampleRate * 0.008)) * 0.35;
  return out;
}

class FmProcessor extends AudioWorkletProcessor {
  private api: Exports;
  private player: Player;
  private left: Float32Array;
  private right: Float32Array;
  private patch: Uint8Array;
  private peaks: Float32Array;
  private meters: Float32Array;
  private trackPeaks: Float32Array;
  private raws: Float32Array;           // each track's peak before its fader
  private rawPeaks: Float32Array;
  private buffer: ArrayBuffer | null = null;
  private held = new Float32Array(3);   // peak L, peak R, limiter reduction since the last report
  private reductions: Float32Array;     // each track's compression, as the engine leaves it
  private trackReductions: Float32Array;   // most since the last report
  private scopeView: Float32Array;
  private scoping = false;
  private clicks = [makeClick(1000), makeClick(1600)];
  private click: Float32Array | null = null;
  private clickPos = 0;
  private pending: number[] = [];
  private peak = 0;
  private blocks = 0;
  private tempos: Float64Array | null = null;   // as last reported
  private latency: number;              // the engine's output is this many frames behind its events
  private needReport = false;           // play, stop or tempo changed: report at the next block
  private ear: Ear | null = null;
  // What tracks with a MIDI output send this quantum: [slot, event, a, b, frame], and the frame of the block being played.
  private out: [number, OutputEvent, number, number, number][] = [];
  private at = 0;
  private monitors: Monitor[] = [];
  private live: Float32Array;           // the engine's buffer for them: 128 left, 128 right

  constructor(options: { processorOptions: { module: WebAssembly.Module } }) {
    super();
    const instance = new WebAssembly.Instance(options.processorOptions.module, engineImports);
    this.api = instance.exports as unknown as Exports;
    this.api._initialize?.();
    this.left = this.right = this.peaks = this.meters = this.reductions = this.raws = this.scopeView = this.live = new Float32Array(0);
    this.patch = new Uint8Array(0);
    this.views();
    this.trackPeaks = new Float32Array(this.api.mm_max_tracks());
    this.rawPeaks = new Float32Array(this.api.mm_max_tracks());
    this.trackReductions = new Float32Array(this.api.mm_max_tracks() + 1);     // and the master's effects
    this.latency = this.api.mm_latency();
    this.player = new Player(this.api, sampleRate);
    this.player.live = true;
    this.player.onOutput = (slot, event, a, b) => this.out.push([slot, event, a, b, this.at]);
    this.port.onmessage = e => this.handle(e.data);
  }

  // The engine's memory grows when samples load, which leaves old views empty.
  private views() {
    const buffer = this.api.memory.buffer;
    if (buffer === this.buffer) return;
    this.buffer = buffer;
    this.left = new Float32Array(buffer, this.api.mm_left(), 1024);
    this.right = new Float32Array(buffer, this.api.mm_right(), 1024);
    this.patch = new Uint8Array(buffer, this.api.mm_patch_buffer(), 128);
    this.peaks = new Float32Array(buffer, this.api.mm_track_peaks(), this.api.mm_max_tracks());
    this.meters = new Float32Array(buffer, this.api.mm_meters(), 9);
    this.raws = new Float32Array(buffer, this.api.mm_track_raw_peaks(), this.api.mm_max_tracks());
    this.reductions = new Float32Array(buffer, this.api.mm_track_reductions(), this.api.mm_max_tracks() + 1);
    this.scopeView = new Float32Array(buffer, this.api.mm_scope_buffer(), this.api.mm_scope_size());
    this.live = new Float32Array(buffer, this.api.mm_input_buffer(), 256);
  }

  private handle(m: any) {
    const a = this.api;
    this.views();
    switch (m.type) {
      case 'sample': loadSampleInto(a, m.slot, m.channels); this.views(); break;
      case 'sampleFree': a.mm_sample_free(m.slot); break;
      case 'sampler': loadSamplerSetup(a, m.slot, m.setup); break;
      case 'on': a.mm_note_on(m.slot, m.note, m.velocity); if (m.id) this.pending.push(m.id); break;
      case 'off': a.mm_note_off(m.slot, m.note); break;
      case 'sustain': a.mm_sustain(m.slot, m.value ? 1 : 0); break;
      case 'bend': a.mm_pitch_bend(m.slot, m.value); break;
      case 'mod': a.mm_mod_wheel(m.slot, m.value); break;
      case 'patch': this.patch.set(m.bytes); a.mm_load_patch(m.slot); break;
      case 'model': a.mm_set_model(m.slot, m.value); break;
      case 'ops': a.mm_op_mask(m.slot, m.value); break;
      case 'param': a.mm_param(m.slot, m.id, m.value); break;
      case 'params': for (let i = 0; i < m.ids.length; i++) a.mm_param(m.slot, m.ids[i], m.values[i]); this.views(); break;
      case 'fxType': a.mm_fx_type(m.slot, m.index, m.value); break;
      case 'rack': loadRack(a, m.slot, m.index, m.data); this.views(); break;
      // Tracks wait for one whose effects take longer, and everything is that much later.
      case 'hold': a.mm_hold(m.slot, m.frames); this.views(); this.latency = a.mm_latency(); if (m.slot < 0) this.needReport = true; break;
      case 'scopeRack': a.mm_scope_rack(m.slot, m.index, m.module); this.scoping = true; break;
      case 'routing': a.mm_output(m.slot, m.output); (m.sends as [number, boolean][]).forEach(([bus, pre], k) => a.mm_send(m.slot, k, bus, pre ? 1 : 0)); break;
      case 'order': loadOrder(a, m.slots, m.all); break;
      case 'scope': a.mm_scope(m.slot); this.scoping = m.slot !== -1; break;
      case 'master': a.mm_master(m.id, m.value); break;
      case 'kind': a.mm_track_kind(m.slot, m.value); break;
      case 'drum': a.mm_drum_set(m.slot, m.part, m.param, m.value); break;
      case 'drumReset': a.mm_drum_reset(m.slot); break;
      case 'mono': a.mm_mono(m.slot, m.value ? 1 : 0); break;
      case 'glide': a.mm_glide(m.slot, m.value); break;
      case 'bendRange': a.mm_bend_range(m.slot, m.value); break;
      case 'release': a.mm_all_notes_off(m.slot); break;
      case 'volume': a.mm_volume(m.value); break;
      case 'locate': this.player.locate(m.beat); break;
      case 'resetMeters': a.mm_meters_reset(); break;
      case 'gameEar': {
        const k = halfbandKernel(127, 10500, sampleRate);
        this.ear = m.on ? { k, hl: new Float32Array(k.length * 2), hr: new Float32Array(k.length * 2), pos: 0 } : null;
        break;
      }
      case 'monitors': {
        // One that goes fades out over the next block, so switching does not click.
        const old = this.monitors, list = m.list as Monitor[];
        this.monitors = list.map(x => ({ ...x, on: true, gain: old.find(o => o.slot === x.slot && o.input === x.input && o.left === x.left && o.right === x.right)?.gain ?? 0 }));
        for (const o of old) if (!this.monitors.some(x => x.slot === o.slot && x.input === o.input && x.left === o.left && x.right === o.right)) this.monitors.push({ ...o, on: false });
        break;
      }
      case 'panic': this.player.stop(); a.mm_panic(); this.needReport = true; break;
      case 'song': {
        const song = m.song as PlayerSong;
        this.player.setSong(song);
        if (this.player.playing && this.tempos?.join() !== song.tempos.join()) this.needReport = true;
        break;
      }
      case 'play': this.player.play(m.beat, m.preRoll ?? 0); this.needReport = true; a.mm_meters_reset(); break;
      case 'stop': this.player.stop(); this.needReport = true; break;
    }
  }

  // Tells the main thread which beat plays at which frame, so it can draw the
  // playhead and time recorded notes against what you heard. The frame is
  // when that beat leaves the engine, after its look-ahead.
  private report(frame: number, playing: boolean, beat: number) {
    this.tempos = this.player.tempos;
    const { tempo, held } = this.player.tempoNow;
    this.port.postMessage({ type: 'transport', playing, frame: frame + this.latency, beat, tempo, tempos: held ? null : this.tempos });
  }

  // The game's band limit and level, on the music (not the metronome).
  private asGame(l: Float32Array, r: Float32Array, at: number, n: number) {
    const e = this.ear!, k = e.k, taps = k.length;
    for (let i = at; i < at + n; i++) {
      e.hl[e.pos] = e.hl[e.pos + taps] = l[i];
      e.hr[e.pos] = e.hr[e.pos + taps] = r[i];
      e.pos = e.pos + 1 === taps ? 0 : e.pos + 1;
      let sl = 0, sr = 0;
      for (let j = 0, h = e.pos; j < taps; j++, h++) { sl += e.hl[h] * k[j]; sr += e.hr[h] * k[j]; }
      l[i] = sl * gameGain;
      r[i] = sr * gameGain;
    }
  }

  // Live inputs into the tracks that listen to them, a block at a time.
  private listen(inputs: Float32Array[][], at: number, n: number) {
    let gone = false;
    for (const m of this.monitors) {
      const input = inputs[m.input];
      const l = input?.[m.left] ?? input?.[0], r = input?.[m.right] ?? l;
      const target = m.on ? 1 : 0;
      if (l && (m.gain || target)) {
        let g = m.gain;
        const step = 1 / 441;          // 10 ms
        for (let i = 0; i < n; i++) {
          g = g < target ? Math.min(target, g + step) : Math.max(target, g - step);
          this.live[i] = l[at + i] * g;
          this.live[128 + i] = r![at + i] * g;
        }
        m.gain = g;
        this.api.mm_input(m.slot, n);
      } else m.gain = target;
      if (!m.on && !m.gain) gone = true;
    }
    if (gone) this.monitors = this.monitors.filter(m => m.on || m.gain);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    this.views();
    const out = outputs[0];
    const frames = out[0].length;
    let peak = 0;
    for (let at = 0; at < frames; at += blockFrames) {
      const n = Math.min(blockFrames, frames - at);
      if (this.needReport) {
        this.needReport = false;
        this.report(currentFrame + at, this.player.playing, this.player.pos);
      }
      this.at = currentFrame + at;
      this.player.block();
      if (this.player.wrap) this.report(currentFrame + at + this.player.wrap[0], true, this.player.wrap[1]);
      // The click starts as late as the music, which waits on the look-ahead.
      if (this.player.click) { this.click = this.clicks[this.player.click - 1]; this.clickPos = -this.latency; }
      if (this.monitors.length) this.listen(inputs, at, n);
      peak = Math.max(peak, this.api.mm_render(n));
      for (let t = 0; t < this.trackPeaks.length; t++) {
        this.trackPeaks[t] = Math.max(this.trackPeaks[t], this.peaks[t]);
        this.rawPeaks[t] = Math.max(this.rawPeaks[t], this.raws[t]);
        this.trackReductions[t] = Math.max(this.trackReductions[t], this.reductions[t]);
      }
      const whole = this.trackPeaks.length;
      this.trackReductions[whole] = Math.max(this.trackReductions[whole], this.reductions[whole]);
      for (let k = 0; k < 3; k++) this.held[k] = Math.max(this.held[k], this.meters[k]);
      out[0].set(this.left.subarray(0, n), at);
      if (out[1]) out[1].set(this.right.subarray(0, n), at);
      if (this.ear && out[1]) this.asGame(out[0], out[1], at, n);
      if (this.click) {
        const c = this.click;
        for (let i = 0; i < n && this.clickPos < c.length; i++, this.clickPos++) {
          if (this.clickPos < 0) continue;
          out[0][at + i] += c[this.clickPos];
          if (out[1]) out[1][at + i] += c[this.clickPos];
        }
        if (this.clickPos >= c.length) this.click = null;
      }
    }
    if (this.out.length) {
      this.port.postMessage({ type: 'output', events: this.out, latency: this.latency });
      this.out = [];
    }
    if (this.pending.length) {
      this.port.postMessage({ type: 'heard', ids: this.pending, frame: currentFrame + this.latency });
      this.pending = [];
    }
    if (peak > this.peak) this.peak = peak;
    if (++this.blocks >= 8) {
      this.api.mm_meters();      // brings the integrated loudness up to date
      const m = this.meters;
      // The analyser's last 4096 samples, oldest first.
      let scope: Float32Array | undefined;
      if (this.scoping) {
        const v = this.scopeView, at = this.api.mm_scope_at();
        scope = new Float32Array(v.length);
        scope.set(v.subarray(at), 0);
        scope.set(v.subarray(0, at), v.length - at);
      }
      this.port.postMessage({
        type: 'meter', peak: this.peak, voices: this.api.mm_active_voices(), tracks: this.trackPeaks.slice(), raws: this.rawPeaks.slice(),
        reductions: this.trackReductions.slice(), scope,
        master: [this.held[0], this.held[1], this.held[2], m[3], m[4], m[5], m[6], m[7], m[8]],
      }, scope ? [scope.buffer] : []);
      this.peak = 0;
      this.trackPeaks.fill(0);
      this.rawPeaks.fill(0);
      this.trackReductions.fill(0);
      this.held.fill(0);
      this.blocks = 0;
    }
    return true;
  }
}
registerProcessor('fm-synth', FmProcessor);

// The microphone, recorded: input frames are sent to the page in chunks, each
// with the audio-clock frame it began at, plus the level for a meter.
class MicRecorder extends AudioWorkletProcessor {
  private chunk: Float32Array[] = [];
  private filled = 0;
  private startFrame = 0;
  private peaks: number[] = [];
  private recording = false;
  private static size = 4096;

  constructor() {
    super();
    this.port.onmessage = e => {
      if (e.data.type === 'record') { this.recording = true; this.filled = 0; this.chunk = []; }
      if (e.data.type === 'stop') { this.flush(); this.recording = false; this.port.postMessage({ type: 'stopped' }); }
    };
  }

  private flush() {
    if (!this.filled) return;
    this.port.postMessage({ type: 'chunk', frame: this.startFrame, channels: this.chunk.map(c => c.slice(0, this.filled)) });
    this.filled = 0;
  }

  process(inputs: Float32Array[][]) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const n = input[0].length;
    for (let c = 0; c < input.length; c++) {
      const ch = input[c];
      let peak = this.peaks[c] ?? 0;
      for (let i = 0; i < n; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
      this.peaks[c] = peak;
    }
    if (this.recording) {
      const count = Math.min(8, input.length);
      if (this.chunk.length !== count) { this.flush(); this.chunk = Array.from({ length: count }, () => new Float32Array(MicRecorder.size)); }
      if (this.filled === 0) this.startFrame = currentFrame;
      for (let c = 0; c < count; c++) this.chunk[c].set(input[c], this.filled);
      this.filled += n;
      if (this.filled + n > MicRecorder.size) this.flush();
    }
    if (currentFrame % 4096 < n) { this.port.postMessage({ type: 'level', peaks: this.peaks }); this.peaks = []; }
    return true;
  }
}
registerProcessor('mic-recorder', MicRecorder);
