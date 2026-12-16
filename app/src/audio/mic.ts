// The microphone (or any input Windows offers), recorded at the engine's
// 44.1 kHz on the same audio clock as the song, so a take can be placed on the
// timeline where it was played.
import type { SampleAudio } from './samples.ts';

export interface Take {
  audio: SampleAudio;
  startFrame: number;          // audio-clock frame of the take's first sample, as it reached the app
}

export class Mic {
  private context: AudioContext;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private chunks: { frame: number; channels: Float32Array[] }[] = [];
  private stopped: (() => void) | null = null;
  recording = false;
  onLevel: (peak: number) => void = () => {};

  constructor(context: AudioContext) { this.context = context; }

  get open() { return this.stream !== null; }

  // Asks Windows for the input. Echo cancelling, noise suppression and
  // automatic gain are off: they would colour a sample.
  async openInput(deviceId?: string) {
    if (this.stream) this.close();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 },
      },
    });
    this.source = this.context.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.context, 'mic-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCountMode: 'explicit', channelCount: 2 });
    this.node.port.onmessage = e => {
      const m = e.data;
      if (m.type === 'level') this.onLevel(m.peak);
      else if (m.type === 'chunk') this.chunks.push({ frame: m.frame, channels: m.channels });
      else if (m.type === 'stopped') { this.stopped?.(); this.stopped = null; }
    };
    this.source.connect(this.node);
    if (this.context.state !== 'running') await this.context.resume();
  }

  static async inputs(): Promise<MediaDeviceInfo[]> {
    return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
  }

  start() {
    if (!this.node) throw new Error('Open the microphone first');
    this.chunks = [];
    this.recording = true;
    this.node.port.postMessage({ type: 'record' });
  }

  async stop(): Promise<Take | null> {
    if (!this.node || !this.recording) return null;
    this.recording = false;
    await new Promise<void>(resolve => { this.stopped = resolve; this.node!.port.postMessage({ type: 'stop' }); });
    const chunks = this.chunks;
    this.chunks = [];
    if (!chunks.length) return null;
    const count = Math.max(...chunks.map(c => c.channels.length));
    const frames = chunks.reduce((n, c) => n + c.channels[0].length, 0);
    const channels = Array.from({ length: count }, () => new Float32Array(frames));
    let at = 0;
    for (const c of chunks) {
      for (let k = 0; k < count; k++) channels[k].set(c.channels[Math.min(k, c.channels.length - 1)], at);
      at += c.channels[0].length;
    }
    return { audio: { channels, frames }, startFrame: chunks[0].frame };
  }

  close() {
    this.recording = false;
    this.source?.disconnect();
    this.node?.disconnect();
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.source = null;
    this.node = null;
  }
}
