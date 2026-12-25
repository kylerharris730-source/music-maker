// The inputs in use: opened when a track that records from one is armed (or
// something else asks), shared by every track on the same device, and closed
// when nothing needs them, so Windows does not show the microphone as on.
import { maxInputs, type Monitor } from './engine';
import { Mic } from './audio/mic.ts';
import { audioSetting } from './audio/settings.ts';
import type { Track } from './song/model.ts';
import type { AppState } from './ui/state';

interface Open { mic: Mic; input: number; ready: Promise<Mic>; holds: number }

export class Inputs {
  private state: AppState;
  private inputs = new Map<string, Open>();     // by the device's name; '' for the usual one
  readonly listeners = new Set<() => void>();      // told when a level comes in

  constructor(state: AppState) {
    this.state = state;
    state.on(why => { if (why !== 'view') this.refresh(); });
  }

  nameFor(t: Track | null) { return t?.input?.device ?? audioSetting.input; }

  // Opens an input and keeps it open until release().
  async hold(name: string): Promise<Mic> {
    const o = this.get(name);
    o.holds++;
    try { return await o.ready; } catch (err) { o.holds--; throw err; }
  }
  release(name: string) {
    const o = this.inputs.get(name);
    if (o) o.holds = Math.max(0, o.holds - 1);
    this.refresh();
  }

  private get(name: string): Open {
    const had = this.inputs.get(name);
    if (had) return had;
    const used = new Set([...this.inputs.values()].map(o => o.input));
    let input = 0;
    while (used.has(input)) input++;
    if (input >= maxInputs) throw new Error(`Only ${maxInputs} devices can record at once`);
    const mic = new Mic(this.state.engine.context);
    const ready = (async () => {
      let id: string | undefined;
      if (name) {
        id = (await Mic.devices('audioinput')).find(d => d.label === name)?.deviceId;
        if (!id) throw new Error(`“${name}” is not connected. Choose another input in the Audio panel or in Audio settings`);
      }
      await mic.openInput(id);
      if (this.inputs.get(name)?.mic !== mic) { mic.close(); throw new Error('The input was closed again'); }
      this.state.engine.plug(mic.source!, input);
      return mic;
    })();
    const o: Open = { mic, input, ready, holds: 0 };
    this.inputs.set(name, o);
    mic.onLevel = () => { for (const f of this.listeners) f(); };
    mic.onLost = () => { this.state.toast(`The input ${name ? `“${name}”` : ''} went away`); this.close(name); };
    ready.then(() => this.refresh(), () => { if (this.inputs.get(name) === o) this.inputs.delete(name); });
    return o;
  }

  private close(name: string) {
    const o = this.inputs.get(name);
    if (!o) return;
    this.inputs.delete(name);
    if (o.mic.source) this.state.engine.unplug(o.mic.source, o.input);
    o.mic.close();
  }

  // Which of the device's channels a track records, from 0: one, or left and right.
  channels(t: Track, mic: Mic): number[] {
    const own = t.input?.channels?.map(c => c - 1).filter(c => c < mic.channels);
    return own?.length ? own : mic.channels > 1 ? [0, 1] : [0];
  }
  micOf(t: Track): Mic | null { const o = this.inputs.get(this.nameFor(t)); return o?.mic.open ? o.mic : null; }

  // The input level of an armed track.
  level(t: Track): number {
    const mic = this.micOf(t);
    return mic && this.state.armed.has(t.id) ? Math.max(0, ...this.channels(t, mic).map(c => mic.levels[c] ?? 0)) : 0;
  }

  // Opens what the armed tracks need, closes the rest, and tells the engine who is listening.
  refresh() {
    const armed = this.state.song.tracks.filter(t => t.kind === 'audio' && this.state.armed.has(t.id));
    const wanted = new Set(armed.map(t => this.nameFor(t)));
    for (const [name, o] of [...this.inputs]) if (!wanted.has(name) && !o.holds && !o.mic.recording) this.close(name);
    for (const name of wanted) if (!this.inputs.has(name)) {
      const failed = (err: Error) => {
        const lost = armed.filter(t => this.nameFor(t) === name && this.state.armed.delete(t.id));
        if (lost.length) { this.state.toast(`Could not open the input: ${err.message}`); this.state.notify('transport'); }
      };
      try { this.get(name).ready.catch(failed); } catch (err) { failed(err as Error); }
    }
    const monitors: Monitor[] = [];
    for (const t of armed) {
      const o = this.inputs.get(this.nameFor(t));
      if (!t.input?.monitor || !o?.mic.source) continue;
      const [left, right = left] = this.channels(t, o.mic);
      monitors.push({ trackId: t.id, input: o.input, left, right });
    }
    this.state.engine.setMonitors(monitors);
  }

  // Everything opened again, after the usual input changed.
  restart() { for (const [name, o] of [...this.inputs]) if (!o.mic.recording) this.close(name); this.refresh(); }
}
