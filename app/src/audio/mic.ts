// A microphone (or any input Windows offers), recorded at the engine's
// 44.1 kHz on the same audio clock as the song, so a take can be placed on the
// timeline where it was played. Several can be open at once.
import type { SampleAudio } from './samples.ts';

export interface Take {
  audio: SampleAudio;
  startFrame: number;          // audio-clock frame of the take's first sample, as it reached the app
}

export const maxInputChannels = 8;
export type ChunkListener = (frame: number, channels: Float32Array[]) => void;

export class Mic {
  private context: AudioContext;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private chunks: { frame: number; channels: Float32Array[] }[] = [];
  private listener: ChunkListener | null = null;
  private stopped: (() => void) | null = null;
  source: MediaStreamAudioSourceNode | null = null;
  recording = false;
  channels = 0;                // how many the device gives
  levels: number[] = [];       // each channel's peak since the last report
  onLevel: (peak: number, levels: number[]) => void = () => {};
  onLost: () => void = () => {};   // unplugged

  constructor(context: AudioContext) { this.context = context; }

  get open() { return this.stream !== null; }

  // Asks Windows for the input. Echo cancelling, noise suppression and
  // automatic gain are off: they would colour a sample.
  async openInput(deviceId?: string) {
    if (this.stream) this.close();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: maxInputChannels },
      },
    });
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    this.channels = Math.min(maxInputChannels, track.getSettings().channelCount ?? 2);
    track.addEventListener('ended', () => { if (this.stream === stream) this.onLost(); });
    this.source = this.context.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.context, 'mic-recorder', { numberOfInputs: 1, numberOfOutputs: 0 });
    this.node.port.onmessage = e => {
      const m = e.data;
      if (m.type === 'level') { this.levels = m.peaks; this.onLevel(Math.max(0, ...m.peaks), m.peaks); }
      else if (m.type === 'chunk') { if (this.listener) this.listener(m.frame, m.channels); else this.chunks.push({ frame: m.frame, channels: m.channels }); }
      else if (m.type === 'stopped') { this.stopped?.(); this.stopped = null; }
    };
    this.source.connect(this.node);
    if (this.context.state !== 'running') await this.context.resume();
  }

  static async devices(kind: 'audioinput' | 'audiooutput'): Promise<MediaDeviceInfo[]> {
    // Windows' own defaults are listed twice more, under these ids.
    return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  }

  // With a listener, the audio goes to it as it comes and is not kept here.
  start(listener: ChunkListener | null = null) {
    if (!this.node) throw new Error('Open the microphone first');
    if (this.recording) throw new Error('That input is already recording');
    this.chunks = [];
    this.listener = listener;
    this.recording = true;
    this.node.port.postMessage({ type: 'record' });
  }

  async stop(): Promise<Take | null> {
    if (!this.node || !this.recording) return null;
    this.recording = false;
    await new Promise<void>(resolve => {
      this.stopped = resolve;
      this.node!.port.postMessage({ type: 'stop' });
      setTimeout(resolve, 1000);          // the audio device went away
    });
    const chunks = this.chunks;
    this.chunks = [];
    this.listener = null;
    return joinChunks(chunks);
  }

  close() {
    this.recording = false;
    this.source?.disconnect();
    this.node?.disconnect();
    const stream = this.stream;
    this.stream = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    this.source = null;
    this.node = null;
    this.levels = [];
  }
}

// Pieces of a recording as one, each where its frame says: silence for any the input missed.
export function joinChunks(chunks: { frame: number; channels: Float32Array[] }[]): Take | null {
  if (!chunks.length) return null;
  const startFrame = chunks[0].frame, last = chunks[chunks.length - 1];
  const count = Math.max(...chunks.map(c => c.channels.length)), frames = last.frame + last.channels[0].length - startFrame;
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  for (const c of chunks) for (let k = 0; k < count; k++) channels[k].set(c.channels[Math.min(k, c.channels.length - 1)], c.frame - startFrame);
  return { audio: { channels, frames }, startFrame };
}
