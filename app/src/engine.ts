// Main-thread handle on the audio thread: tracks to engine slots, mixer and
// effect settings, live notes, transport, meters, and the clock that maps key
// presses to song beats.
import workletUrl from './audio/worklet.ts?worker&url';
import { compileSong } from './audio/compile.ts';
import { kitPart, type DrumParam } from './audio/drums.ts';
import { masterParams, masterValue } from './audio/params.ts';
import { isInstrumentKey, setKitInfo } from './audio/instrument.ts';
import { beatFrom, type Anchor } from './audio/anchors.ts';
import { audioSetting, latencyHints } from './audio/settings.ts';
import type { Hush } from './audio/compile.ts';
import type { OutputEvent } from './audio/player.ts';
import { masterTrack, mixSetup, paramCount, type ChainSetup, type ChannelSetup } from './audio/mixsetup.ts';
import { engineParamId, masterChainOf, mixParams, slotParams } from './audio/params.ts';
import { maxTracks, patchFromBase64, type Song, type Track } from './song/model.ts';
import { samplerSetup, samples } from './audio/samples.ts';
import { engineImports } from './audio/samples-engine.ts';
import { warps } from './audio/warp.ts';
import { songWarps } from './audio/warpmap.ts';

// The engine's kind of track: FM synth, 808 kit, sampler (sampler and audio tracks), bus or modular rack.
export const engineKind = (t: Track) => t.kind === 'drums' ? 1 : t.kind === 'sampler' || t.kind === 'audio' ? 2 : t.kind === 'bus' ? 3 : t.sound.rack ? 4 : 0;
export const maxSampleSlots = 1024;

export interface MasterMeter {
  peakL: number; peakR: number; reduction: number;          // linear peaks, limiter dB
  momentary: number; shortTerm: number; integrated: number;  // LUFS
  maxPeak: number; overs: number;                            // dBFS since play; samples over full scale
  correlation: number;                                       // how alike the sides are: 1 mono, below 0 they cancel
}
export interface Meter {
  peak: number; voices: number; tracks: Map<number, number>; master: MasterMeter;
  raws: Map<number, number>;         // each track's peak before its fader
  reductions: Map<number, number>;   // each track's compression, dB
  masterReduction: number;           // and that of the effects on the mix
  scope?: Float32Array;              // the analysed track's last 4096 samples, when one is
}
// A live input one track listens to: which open input, and which of its channels go left and right.
export interface Monitor { trackId: number; input: number; left: number; right: number }
export const maxInputs = 4;      // devices open at once

// What a chain of effects was last sent: a track's, or the master's.
interface SentChain {
  params: Float64Array;          // by engine id; NaN: not sent, or left to automation
  types: number[];               // effect type per slot
  racks: (Float32Array | null)[];
}
const newChain = (): SentChain => ({ params: new Float64Array(paramCount).fill(NaN), types: [], racks: [] });
interface Sent extends SentChain {
  kind: number; patch: string; engine: string; ops: number; mono: boolean; glide: number; bendRange: number;
  rack: Float32Array | null;     // the patch it plays
  hold: number;
  routing: string;               // output and sends, as sent
  kit: Map<string, number>;      // "part.param" -> value sent
  sampler: string;               // the sampler setup sent, as JSON
  lanes: string;                 // the instrument settings left to automation
}

// What the engine can tell without playing: the drum kit's controls and defaults.
export class EngineInfo {
  readonly drumParams: DrumParam[][] = [];
  private defaults = new Map<string, number>();     // "part.variant.param"
  constructor(module: WebAssembly.Module) {
    const e = new WebAssembly.Instance(module, engineImports).exports as Record<string, any>;
    e._initialize?.();
    const text = (ptr: number) => {
      const b = new Uint8Array(e.memory.buffer, ptr);
      let s = '';
      for (let i = 0; b[i]; i++) s += String.fromCharCode(b[i]);
      return s;
    };
    for (let part = 0; part <= kitPart; part++) {
      const list: DrumParam[] = [];
      for (let i = 0; i < e.mm_drum_param_count(part); i++) {
        const max = e.mm_drum_param_max(part, i);
        const first = text(e.mm_drum_option_name(part, i, 0));
        list.push({
          part, index: i, name: text(e.mm_drum_param_name(part, i)), max, def: e.mm_drum_param_default(part, i),
          options: first ? Array.from({ length: max + 1 }, (_, k) => text(e.mm_drum_option_name(part, i, k))) : null,
        });
      }
      this.drumParams.push(list);
    }
    // Each sound variant (tom or conga, ...) starts from its own settings.
    e.mm_track_kind(0, 1);
    for (let part = 0; part <= kitPart; part++) {
      const sw = this.switchOf(part);
      for (let variant = 0; variant < (sw ? 2 : 1); variant++) {
        e.mm_drum_reset(0);
        if (sw) e.mm_drum_set(0, part, sw.index, variant);
        for (const p of this.drumParams[part]) this.defaults.set(`${part}.${variant}.${p.index}`, e.mm_drum_get(0, part, p.index));
      }
    }
  }
  // The control that picks a drum's sound (TOM/CONGA, ...), if it has one.
  switchOf(part: number): DrumParam | undefined { return this.drumParams[part]?.find(p => p.name === 'Sound'); }
  drumDefault(part: number, variant: number, index: number): number {
    return this.defaults.get(`${part}.${variant}.${index}`) ?? this.drumParams[part][index].def;
  }
  // A drum control's value on a track: the stored setting or its sound's default.
  drumValue(kit: Record<string, number>, part: number, index: number): number {
    const own = kit[`${part}.${index}`];
    if (own !== undefined) return own;
    const sw = this.switchOf(part);
    const variant = sw ? kit[`${part}.${sw.index}`] ?? 0 : 0;
    return this.drumDefault(part, variant, index);
  }
}

export class Engine {
  readonly context: AudioContext;
  readonly info: EngineInfo;
  private node: AudioWorkletNode;
  private slots = new Map<number, number>();     // track id -> engine slot
  private sent = new Map<number, Sent>();          // by slot
  private masterSent = new Float64Array(masterParams.length).fill(NaN);
  private masterChain = newChain();
  private late = 0;                                 // how long everything waits for the slowest track
  private freed: number[] = [];                     // sample slots let go this time round, not to be filled before the next
  private orderSent = '';
  private maxSlots = maxTracks;
  private compiledFrom: unknown[] = [];
  private sampleSlots = new Map<string, number>();  // sample file -> engine sample slot
  private samplesSent = 0;                          // grows each time a sample reaches the engine
  private anchors: Anchor[] = [];
  private log: Anchor[] | null = null;              // every anchor since logging began, for a recording
  private hush: Hush[] = [];
  private monitored = '';
  outputProblem: string | null = null;              // the chosen output could not be used
  private noteTimes = new Map<number, number>();
  private outs = new Map<number, boolean>();       // track id with a MIDI output -> it sounds here too
  private nextId = 1;
  private delays: number[] = [];
  playing = false;
  onMeter: (m: Meter) => void = () => {};
  onDelay: (ms: number) => void = () => {};
  onTransport: (a: Anchor) => void = () => {};
  // Notes and controllers for a track's MIDI output, with the performance.now() time they are due.
  onOutput: (trackId: number, event: OutputEvent, a: number, b: number, time: number) => void = () => {};

  readonly module: WebAssembly.Module;    // for renders away from the speakers (audio/render.ts)

  private constructor(context: AudioContext, node: AudioWorkletNode, info: EngineInfo, module: WebAssembly.Module) {
    this.module = module;
    this.context = context;
    this.node = node;
    this.info = info;
    setKitInfo(info);
    node.port.onmessage = e => this.receive(e.data);
  }

  static async start(): Promise<Engine> {
    // The engine, its envelopes and the reference tests all run at 44.1 kHz.
    // latencyHint 0 asks for the smallest buffer the device allows: about
    // 19 ms key to speaker on Windows here, against 50 ms with 'interactive'.
    // Audio settings can ask for a larger one.
    const context = new AudioContext({ sampleRate: 44100, latencyHint: latencyHints[audioSetting.buffer] });
    const [module] = await Promise.all([
      WebAssembly.compileStreaming(fetch('engine.wasm')),
      context.audioWorklet.addModule(workletUrl),
    ]);
    const node = new AudioWorkletNode(context, 'fm-synth', {
      numberOfInputs: maxInputs, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { module },
    });
    const out = context.createGain();
    node.connect(out).connect(context.destination);
    const engine = new Engine(context, node, new EngineInfo(module), module);
    engine.out = out;
    if (audioSetting.output) await engine.setOutput(audioSetting.output);
    return engine;
  }

  // Plays through the output with this name; '' for the one Windows uses.
  async setOutput(name: string) {
    this.outputProblem = null;
    try {
      const list = name ? (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput') : [];
      const id = name ? list.find(d => d.label === name && d.deviceId !== 'default' && d.deviceId !== 'communications')?.deviceId : '';
      if (id === undefined) throw new Error('it is not connected');
      await (this.context as unknown as { setSinkId(id: string): Promise<void> }).setSinkId(id);
    } catch (err) { this.outputProblem = `Playing through the usual output, not “${name}”: ${(err as Error).message}`; }
  }

  // An open input into one of the engine's, for monitoring.
  plug(source: AudioNode, input: number) { source.connect(this.node, 0, input); }
  unplug(source: AudioNode, input: number) { try { source.disconnect(this.node, 0, input); } catch { /* it was not connected */ } }
  // The tracks that let you hear their input, through their effects.
  setMonitors(list: Monitor[]) {
    const out = list.map(m => ({ slot: this.slotOf(m.trackId), input: m.input, left: m.left, right: m.right })).filter(m => m.slot >= 0);
    const key = JSON.stringify(out);
    if (key !== this.monitored) { this.monitored = key; this.send({ type: 'monitors', list: out }); }
  }

  // What audio tracks leave out while they are recorded over.
  setHush(song: Song, list: Hush[]) { this.hush = list; this.sync(song); }

  // Keeps every anchor from now on (and the one that holds now), to place a recording by.
  keepAnchors() { this.log = this.anchors.slice(-1); }
  takeAnchors(): Anchor[] { return this.log ?? []; }

  private send(m: object) { this.node.port.postMessage(m); }
  // The analyser listens to one track after its effects ('master': the mix), or nothing.
  scope(trackId: number | 'master' | null) {
    this.send({ type: 'scope', slot: trackId === 'master' ? -2 : trackId === null ? -1 : this.slotOf(trackId) });
  }
  // Or to one module of a rack: a track's instrument (index -1), or a rack effect in a track's or the master's (null) chain.
  scopeRack(trackId: number | null, index: number, module: number) {
    this.send({ type: 'scopeRack', slot: trackId === null ? masterTrack : this.slotOf(trackId), index, module });
  }
  slotOf(trackId: number | null): number { return trackId === null ? -1 : this.slots.get(trackId) ?? -1; }

  // Brings the audio thread in line with the song: sounds, mixer, effects, notes.
  sync(song: Song) {
    const ids = new Set(song.tracks.map(t => t.id));
    for (const [id, slot] of this.slots) if (!ids.has(id)) {
      this.send({ type: 'release', slot });
      this.send({ type: 'param', slot, id: 3, value: 1 });    // mute
      this.send({ type: 'routing', slot, output: -1, sends: [[-1, 0], [-1, 0], [-1, 0], [-1, 0]] });
      if (this.sent.get(slot)?.hold) this.send({ type: 'hold', slot, frames: 0 });
      this.slots.delete(id);
      this.sent.delete(slot);
    }
    const used = new Set(this.slots.values());
    for (const t of song.tracks) if (!this.slots.has(t.id)) {
      let slot = 0;
      while (used.has(slot) && slot < this.maxSlots) slot++;
      if (slot >= this.maxSlots) continue;
      used.add(slot);
      this.slots.set(t.id, slot);
    }
    this.syncSamples(song);
    this.outs = new Map(song.tracks.filter(t => t.midiOut).map(t => [t.id, !!t.midiOut!.local]));
    const mix = mixSetup(song, id => this.slotOf(id), id => this.sampleSlotOf(song, id));
    for (const t of song.tracks) this.syncTrack(t, mix.channels.get(t.id)!, song);
    const order = mix.order.join();
    if (order !== this.orderSent) { this.orderSent = order; this.send({ type: 'order', slots: mix.order, all: this.maxSlots }); }
    const moved = new Set((song.automation ?? []).filter(l => l.on && l.points.length).map(l => l.param));
    this.syncChain(masterTrack, mix.master, this.masterChain, new Set([...moved].filter(k => k.startsWith('fx.')).map(k => engineParamId({ chain: masterChainOf(song) }, k.slice(3)))));
    if (mix.late !== this.late) { this.late = mix.late; this.send({ type: 'hold', slot: -1, frames: mix.late }); }
    masterParams.forEach((p, id) => {
      if (moved.has(p.key)) { this.masterSent[id] = NaN; return; }
      const v = masterValue(song, p.key);
      if (v !== this.masterSent[id]) { this.masterSent[id] = v; this.send({ type: 'master', id, value: v }); }
    });

    const inputs = [song.tracks, song.tempo, song.timeSignature, song.loop, song.metronome, song.samples, this.samplesSent, song.tempoMap, song.signatures, song.automation, song.masterChain, this.hush];
    if (inputs.some((x, i) => x !== this.compiledFrom[i])) {
      this.compiledFrom = inputs;
      this.send({ type: 'song', song: compileSong(song, id => this.slotOf(id), id => this.sampleSlotOf(song, id), file => this.sampleSlots.get(file) ?? -1, this.hush) });
    }
  }

  // Samples the song uses and the page has read go to the engine; ones it no longer uses leave.
  // Stretched and pitch-shifted clips' versions count as samples too, once made.
  private syncSamples(song: Song) {
    warps.ensure(song);
    const made = [...songWarps(song).keys()].filter(name => samples.has(name));
    const wanted = new Set([...song.samples.map(s => s.file), ...made]);
    for (const [file, slot] of this.sampleSlots) if (!wanted.has(file)) {
      this.send({ type: 'sampleFree', slot });
      this.sampleSlots.delete(file);
      this.freed.push(slot);
    }
    // A slot is not filled again at once: an effect made from the old sample is told by the number changing.
    const used = new Set([...this.sampleSlots.values(), ...this.freed]);
    this.freed = [];
    for (const file of wanted) {
      if (this.sampleSlots.has(file)) continue;
      const audio = samples.get(file);
      if (!audio) continue;
      let slot = 0;
      while (used.has(slot) && slot < maxSampleSlots) slot++;
      if (slot >= maxSampleSlots) break;
      used.add(slot);
      this.sampleSlots.set(file, slot);
      this.send({ type: 'sample', slot, channels: audio.channels });
      this.samplesSent++;
    }
  }

  sampleSlotOf(song: Song, id: number): number {
    const info = song.samples.find(s => s.id === id);
    return info ? this.sampleSlots.get(info.file) ?? -1 : -1;
  }

  private syncTrack(t: Track, mix: ChannelSetup, song: Song) {
    const slot = this.slotOf(t.id);
    if (slot < 0) return;
    let had = this.sent.get(slot);
    if (!had) {
      had = { ...newChain(), kind: -1, patch: '', engine: '', ops: -1, mono: false, glide: -1, bendRange: -1, rack: null, hold: 0,
        routing: '', kit: new Map(), sampler: '', lanes: '' };
      this.sent.set(slot, had);
    }
    const drums = t.kind === 'drums';
    const kind = engineKind(t), sampled = kind === 2;
    // Settings automation has let go of go back to the track's own.
    const lanes = t.automation.filter(l => l.on && l.points.length).map(l => l.param);
    const own = lanes.filter(isInstrumentKey).join();
    if (had.lanes !== own) { had.lanes = own; had.patch = ''; had.sampler = ''; had.glide = -1; had.rack = null; }
    if (had.kind !== kind) {
      this.send({ type: 'kind', slot, value: kind });
      if (drums) { this.send({ type: 'drumReset', slot }); had.kit.clear(); }
      had.kind = kind;
      had.rack = null;
      had.patch = '';
      had.ops = -1;
      had.sampler = '';
      had.bendRange = -1;
    }
    if (sampled) {
      const setup = t.sampler ? samplerSetup(t.sampler, id => this.sampleSlotOf(song, id))
        : { zones: [], extras: [], envelope: [0.001, 0.3, 1, 0.08] as [number, number, number, number], choke: false };
      const key = JSON.stringify(setup);
      if (had.sampler !== key) { this.send({ type: 'sampler', slot, setup }); had.sampler = key; }
      if (had.bendRange !== t.bendRange) this.send({ type: 'bendRange', slot, value: t.bendRange });
      had.bendRange = t.bendRange;
    } else if (kind === 4) {
      if (had.rack !== mix.rack) { had.rack = mix.rack; this.send({ type: 'rack', slot, index: -1, data: mix.rack }); }
      if (had.bendRange !== t.bendRange) this.send({ type: 'bendRange', slot, value: t.bendRange });
      had.bendRange = t.bendRange;
    } else if (!drums && t.kind !== 'bus') {
      const s = t.sound;
      if (had.engine !== s.engine) this.send({ type: 'model', slot, value: s.engine === 'clean' ? 1 : 0 });
      // The engine reads the LFO's arithmetic when a patch loads, so a model change reloads it.
      if (had.patch !== s.patch || had.engine !== s.engine) this.send({ type: 'patch', slot, bytes: patchFromBase64(s.patch) });
      had.patch = s.patch;
      had.engine = s.engine;
      const ops = s.ops ?? 63;
      if (had.ops !== ops) this.send({ type: 'ops', slot, value: ops });
      had.ops = ops;
      if (had.mono !== t.mono) this.send({ type: 'mono', slot, value: t.mono });
      if (had.glide !== t.glide && !lanes.includes('glide')) this.send({ type: 'glide', slot, value: t.glide });
      if (had.bendRange !== t.bendRange) this.send({ type: 'bendRange', slot, value: t.bendRange });
      had.mono = t.mono; had.glide = t.glide; had.bendRange = t.bendRange;
    } else if (drums) {
      this.syncKit(slot, t, had, new Set(lanes));
    }

    this.syncChain(slot, mix, had, new Set(t.automation.filter(l => l.on && l.points.length).map(l => engineParamId(t, l.param))));
    if (had.hold !== mix.hold) { had.hold = mix.hold; this.send({ type: 'hold', slot, frames: mix.hold }); }
    const routing = JSON.stringify([mix.output, mix.sends]);
    if (routing !== had.routing) { had.routing = routing; this.send({ type: 'routing', slot, output: mix.output, sends: mix.sends }); }
  }

  // Mixer and effects. Automated controls are the player's to set. A slot
  // whose effect changes starts from that effect's defaults in the engine.
  private syncChain(slot: number, mix: ChainSetup, had: SentChain, automated: Set<number | undefined>) {
    for (let k = 0; k < mix.types.length; k++) {
      if (had.types[k] === mix.types[k]) continue;
      had.types[k] = mix.types[k];
      this.send({ type: 'fxType', slot, index: k, value: mix.types[k] });
      had.params.fill(NaN, mixParams.length + k * slotParams, mixParams.length + (k + 1) * slotParams);
      had.racks[k] = null;
    }
    mix.racks.forEach((data, index) => { if (data && had.racks[index] !== data) { had.racks[index] = data; this.send({ type: 'rack', slot, index, data }); } });
    const ids: number[] = [], values: number[] = [];
    mix.params.forEach((v, id) => {
      if (Number.isNaN(v)) return;
      if (automated.has(id)) { had.params[id] = NaN; return; }
      if (v !== had.params[id]) { had.params[id] = v; ids.push(id); values.push(v); }
    });
    if (ids.length) this.send({ type: 'params', slot, ids, values });
  }

  private syncKit(slot: number, t: Track, had: Sent, moved: Set<string>) {
    const info = this.info;
    for (let part = 0; part <= kitPart; part++) {
      const sw = info.switchOf(part);
      if (sw) {
        const key = `${part}.${sw.index}`;
        const v = t.kit[key] ?? 0;
        if (had.kit.get(key) !== v) {
          this.send({ type: 'drum', slot, part, param: sw.index, value: v });
          had.kit.set(key, v);
          // The new sound has its own settings: send them all again.
          for (const p of info.drumParams[part]) if (p !== sw) had.kit.delete(`${part}.${p.index}`);
        }
      }
      for (const p of info.drumParams[part]) {
        if (p === sw) continue;
        const key = `${part}.${p.index}`;
        const v = info.drumValue(t.kit, part, p.index);
        if (moved.has(`kit.${key}`)) { had.kit.delete(key); continue; }
        if (had.kit.get(key) !== v) { had.kit.set(key, v); this.send({ type: 'drum', slot, part, param: p.index, value: v }); }
      }
    }
  }

  // eventTime: the input event's timeStamp, for the key-to-speaker readout.
  // Notes and controllers played by hand on a track with a MIDI output go
  // there too. Returns whether the track sounds here as well.
  private outside(trackId: number, event: OutputEvent, a: number, b = 0): boolean {
    const local = this.outs.get(trackId);
    if (local !== undefined) this.onOutput(trackId, event, a, b, performance.now());
    return local !== false;
  }
  noteOn(trackId: number, note: number, velocity: number, eventTime?: number) {
    const slot = this.slotOf(trackId);
    if (slot < 0 || !this.outside(trackId, 'on', note, velocity)) return;
    if (this.context.state !== 'running') void this.context.resume();
    let id = 0;
    if (eventTime !== undefined) {
      id = this.nextId++;
      this.noteTimes.set(id, eventTime);
      if (this.noteTimes.size > 64) this.noteTimes.delete(this.noteTimes.keys().next().value!);
    }
    this.send({ type: 'on', slot, note, velocity, id });
  }
  noteOff(trackId: number, note: number) { if (this.outside(trackId, 'off', note)) this.send({ type: 'off', slot: this.slotOf(trackId), note }); }
  sustain(trackId: number, down: boolean) { if (this.outside(trackId, 'sustain', down ? 127 : 0)) this.send({ type: 'sustain', slot: this.slotOf(trackId), value: down }); }
  pitchBend(trackId: number, value: number) { if (this.outside(trackId, 'bend', value)) this.send({ type: 'bend', slot: this.slotOf(trackId), value }); }
  modWheel(trackId: number, value: number) { if (this.outside(trackId, 'mod', value)) this.send({ type: 'mod', slot: this.slotOf(trackId), value }); }
  volume = 0.8;                   // what the speaker slider was last set to
  private out: GainNode | null = null;
  setVolume(gain: number) { this.volume = gain; this.send({ type: 'volume', value: gain }); }
  // Keeps everything running and measured, unheard, while a reference plays in its place.
  silence(on: boolean) { this.out?.gain.setTargetAtTime(on ? 0 : 1, this.context.currentTime, 0.01); }
  // Plays everything as Cinderlift would: 22,050 Hz, with the game files' 1.8× boost, at the game's 18% music level.
  gameEar = false;
  onGameEar: (on: boolean) => void = () => {};
  setGameEar(on: boolean) { this.gameEar = on; this.send({ type: 'gameEar', on }); this.onGameEar(on); }
  panic() { this.playing = false; this.send({ type: 'panic' }); }
  // Where the playhead rests while stopped: automation follows it.
  locate(beat: number) { this.send({ type: 'locate', beat }); }
  resetMeters() { this.send({ type: 'resetMeters' }); this.dropoutBase = this.rawDropouts(); }

  play(beat: number, preRoll = 0) {
    if (this.context.state !== 'running') void this.context.resume();
    this.playing = true;
    this.dropoutBase = this.rawDropouts();
    this.send({ type: 'play', beat, preRoll });
  }
  stop() { this.playing = false; this.send({ type: 'stop' }); }

  // Times the sound card could not be fed in time, as Chromium counts them.
  // Times the sound card ran dry since play (or the last meter reset), as
  // Chromium counts them; null where the browser does not say.
  private dropoutBase: { events: number; seconds: number } | null = null;   // null: not played yet
  private rawDropouts() {
    const stats = (this.context as unknown as { playbackStats?: { underrunEvents: number; underrunDuration: number } }).playbackStats;
    return stats ? { events: stats.underrunEvents, seconds: stats.underrunDuration } : null;
  }
  get dropouts(): { events: number; seconds: number } | null {
    const now = this.rawDropouts();
    if (!now) return null;
    if (!this.dropoutBase) return { events: 0, seconds: 0 };
    return { events: now.events - this.dropoutBase.events, seconds: now.seconds - this.dropoutBase.seconds };
  }

  // The audio-clock time of the sound reaching the speakers at a performance.now() time.
  heardTime(performanceTime: number): number | null {
    const stamp = this.context.getOutputTimestamp();
    if (stamp.contextTime === undefined || stamp.performanceTime === undefined) return null;
    return stamp.contextTime + (performanceTime - stamp.performanceTime) / 1000;
  }

  // The song beat you were hearing at a performance.now() time, or null if stopped.
  beatAt(performanceTime: number): number | null {
    const t = this.heardTime(performanceTime);
    if (t === null || !this.anchors.length) return null;
    const frame = t * this.context.sampleRate;
    let a = this.anchors[0];
    for (const x of this.anchors) if (x.frame <= frame) a = x;
    if (!a.playing) return null;
    return this.beatFrom(a, frame);
  }

  // The song beat the engine sent out at an audio-clock frame (before the sound
  // card's own delay), or null if it has not played. Before playback started,
  // it counts back from the start.
  beatAtFrame(frame: number): number | null {
    const playing = this.anchors.filter(a => a.playing);
    if (!playing.length) return null;
    let a = playing[0];
    for (const x of playing) if (x.frame <= frame) a = x;
    return this.beatFrom(a, frame);
  }
  private beatFrom(a: Anchor, frame: number): number { return beatFrom(a, frame, this.context.sampleRate); }

  get delay(): number | null {
    if (!this.delays.length) return null;
    const sorted = [...this.delays].sort((a, b) => a - b);
    return sorted[sorted.length >> 1];
  }

  private receive(m: any) {
    if (m.type === 'meter') {
      const tracks = new Map<number, number>(), raws = new Map<number, number>(), reductions = new Map<number, number>();
      for (const [id, slot] of this.slots) { tracks.set(id, m.tracks[slot]); raws.set(id, m.raws[slot]); reductions.set(id, m.reductions?.[slot] ?? 0); }
      const [peakL, peakR, reduction, momentary, shortTerm, integrated, maxPeak, overs, correlation] = m.master as number[];
      this.onMeter({ peak: m.peak, voices: m.voices, tracks, raws, reductions, masterReduction: m.reductions?.[masterTrack] ?? 0, scope: m.scope,
        master: { peakL, peakR, reduction, momentary, shortTerm, integrated, maxPeak, overs, correlation } });
    } else if (m.type === 'transport') {
      const a: Anchor = { frame: m.frame, beat: m.beat, tempo: m.tempo, tempos: m.tempos, playing: m.playing };
      this.anchors.push(a);
      this.log?.push(a);
      if (this.anchors.length > 8) this.anchors.shift();
      this.onTransport(a);
    } else if (m.type === 'output') {
      const stamp = this.context.getOutputTimestamp();
      if (stamp.contextTime === undefined || stamp.performanceTime === undefined) return;
      const tracks = new Map([...this.slots].map(([id, slot]) => [slot, id]));
      for (const [slot, event, a, b, frame] of m.events as [number, OutputEvent, number, number, number][]) {
        const id = tracks.get(slot);
        if (id !== undefined) this.onOutput(id, event, a, b, stamp.performanceTime + ((frame + m.latency) / this.context.sampleRate - stamp.contextTime) * 1000);
      }
    } else if (m.type === 'heard') {
      const heardFrame = m.frame / this.context.sampleRate;
      const stamp = this.context.getOutputTimestamp();
      if (stamp.contextTime === undefined || stamp.performanceTime === undefined) return;
      const heardAt = stamp.performanceTime + (heardFrame - stamp.contextTime) * 1000;
      for (const id of m.ids as number[]) {
        const pressed = this.noteTimes.get(id);
        this.noteTimes.delete(id);
        if (pressed === undefined) continue;
        const ms = heardAt - pressed;
        if (ms > 0 && ms < 1000) {
          this.delays.push(ms);
          if (this.delays.length > 15) this.delays.shift();
          this.onDelay(ms);
        }
      }
    }
  }
}
