// A finished track to hold the mix up against: switch between the two at the
// same loudness, so the louder one does not just seem better. It plays beside
// the engine, is never part of the song and never exported.
import { h } from '../dom';
import { integratedLoudness } from '../audio/loudness.ts';
import type { AppState } from './state';

export class Reference {
  readonly element: HTMLElement;
  private buffer: AudioBuffer | null = null;
  private name = '';
  private lufs = -Infinity;
  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode;
  private position = 0;            // seconds into it
  private startedAt = 0;           // the context's time then
  private mix = -Infinity;         // the song's loudness, last measured
  private listen: HTMLButtonElement;
  private title: HTMLElement;
  private facts: HTMLElement;
  private where: HTMLInputElement;
  private match = true;

  constructor(private state: AppState) {
    this.gain = state.engine.context.createGain();
    this.gain.connect(state.engine.context.destination);
    const open = h('button.small', { title: 'A finished song you want yours to stand beside' }, 'Open…');
    open.addEventListener('click', () => void this.open());
    this.listen = h('button.small.toggle', { 'aria-pressed': 'false', disabled: true, title: 'Hear the reference in place of your mix. The song keeps playing underneath, so you can switch back and forth.' }, 'Listen') as HTMLButtonElement;
    this.listen.addEventListener('click', () => this.set(!this.on));
    const match = h('button.small.toggle', { 'aria-pressed': 'true', title: 'Plays the reference as loud as your mix, so neither wins by being louder' }, 'Same loudness');
    match.addEventListener('click', () => { this.match = !this.match; match.setAttribute('aria-pressed', String(this.match)); this.level(); });
    this.title = h('div.reference-name.muted-text', {}, 'No reference chosen');
    this.facts = h('div.reference-facts', {}, ' ');
    this.where = h('input', { type: 'range', min: '0', max: '1', step: '0.001', value: '0', disabled: true, 'aria-label': 'Place in the reference', title: 'Which part of it to hear: compare a chorus with a chorus' }) as HTMLInputElement;
    this.where.addEventListener('input', () => { if (!this.buffer) return; this.position = Number(this.where.value) * this.buffer.duration; if (this.on) { this.stop(); this.start(); } });
    this.element = h('div.master-section.reference', {},
      h('div.fx-card-head', {}, h('strong', {}, 'Reference'), h('span.muted-text', {}, 'A finished track to compare with')),
      this.title, this.where, h('div.row', {}, open, this.listen, match), this.facts);
  }

  get on() { return this.source !== null; }

  private async open() {
    const st = this.state;
    const [f] = await st.sampling.pick(false);
    if (!f) return;
    try {
      const bytes = (await st.sampling.readFile(f)).bytes;
      const buffer = await st.engine.context.decodeAudioData(bytes.slice().buffer);
      this.set(false);
      this.buffer = buffer;
      this.name = f.name.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '');
      this.position = Math.min(buffer.duration / 3, 60);       // past the intro
      this.title.textContent = 'Measuring its loudness…';
      await new Promise(r => setTimeout(r, 30));
      this.lufs = integratedLoudness(Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i)), buffer.sampleRate);
      this.title.textContent = this.title.title = this.name;
      this.listen.disabled = this.where.disabled = false;
      this.update();
    } catch (err) { st.toast(`Could not open ${f.name}: ${(err as Error).message}`); }
  }

  // The song's loudness since play, or over the last seconds before there is one.
  measured(integrated: number, short: number) {
    const v = integrated > -69 ? integrated : short;
    if (v > -69) this.mix = v;
    if (this.element.isConnected || this.on) this.update();
  }

  // What the reference is turned by to match the mix. Little upwards: it would clip.
  private get turn() {
    if (!this.match || !Number.isFinite(this.lufs) || !Number.isFinite(this.mix)) return 0;
    return Math.max(-30, Math.min(6, this.mix - this.lufs));
  }
  private level() { this.gain.gain.setTargetAtTime(10 ** (this.turn / 20) * this.state.engine.volume, this.state.engine.context.currentTime, 0.05); this.update(); }

  private update() {
    if (!this.buffer) return;
    if (this.on) {
      this.gain.gain.setTargetAtTime(10 ** (this.turn / 20) * this.state.engine.volume, this.state.engine.context.currentTime, 0.2);
      if (document.activeElement !== this.where) this.where.value = String(this.now() / this.buffer.duration);
    }
    const t = this.turn, says = Number.isFinite(this.lufs)
      ? `${this.lufs.toFixed(1)} LUFS${Number.isFinite(this.mix) ? ` · yours ${this.mix.toFixed(1)}${this.match ? ` · turned ${t > 0 ? 'up' : 'down'} ${Math.abs(t).toFixed(1)} dB` : ''}` : ' · play your song to match it'}` : 'Too short or too quiet to measure';
    if (this.facts.textContent !== says) this.facts.textContent = says;
    this.listen.setAttribute('aria-pressed', String(this.on));
  }

  private now() { return this.buffer ? (this.position + (this.on ? this.state.engine.context.currentTime - this.startedAt : 0)) % this.buffer.duration : 0; }

  set(on: boolean) {
    if (on === this.on || (on && !this.buffer)) return;
    if (on) this.start(); else { this.position = this.now(); this.stop(); }
    this.state.engine.silence(this.on);
    this.level();
  }
  private start() {
    const c = this.state.engine.context;
    this.source = c.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.loop = true;
    this.source.connect(this.gain);
    this.source.start(0, this.position);
    this.startedAt = c.currentTime;
  }
  private stop() { this.source?.stop(); this.source?.disconnect(); this.source = null; }
}
