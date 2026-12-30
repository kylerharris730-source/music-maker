// The Sound tab of a track that plays a recorded instrument: what it is, its
// envelope and tuning, and a way to take it apart in the sampler.
import { h } from '../dom';
import { control, type Control } from './knob';
import { settingControl } from './moving';
import { recordedName } from '../audio/instruments.ts';
import { samples } from '../audio/samples.ts';
import { samplerSound } from '../song/model.ts';
import type { ParamSpec } from '../audio/params.ts';
import type { AppState } from './state';

const level: ParamSpec = { key: 'gainDb', name: 'Level', min: -24, max: 12, def: 0, unit: 'dB' };
const tune: ParamSpec = { key: 'tune', name: 'Tune', min: -12, max: 12, def: 0, unit: '', format: v => `${v > 0 ? '+' : ''}${v.toFixed(2)} st` };

export class RecordedPanel {
  readonly element: HTMLElement;
  private controls: Control[] = [];
  private shown = '';
  private loading = h('span.muted-text');

  constructor(private state: AppState) {
    this.element = h('div.sound-panel.recorded-panel');
    state.on(() => this.update());
  }

  update() {
    const t = this.state.selectedTrack, name = recordedName(t);
    if (!t || !name) return;
    const key = `${t.id}:${name}:${t.name}`;
    if (key !== this.shown) { this.shown = key; this.build(t.id, t.name, name); }
    const zones = t.sampler?.zones ?? [], files = zones.map(z => this.state.song.samples.find(s => s.id === z.sample)?.file ?? '');
    const missing = files.filter(f => samples.missing.has(f)).length, waiting = files.filter(f => !samples.has(f)).length;
    const says = missing ? `${missing} of ${files.length} recordings are not in this version of the app: update it to hear them.` : waiting ? 'Loading the recordings…' : `${files.length} recordings`;
    if (this.loading.textContent !== says) this.loading.textContent = says;
    for (const c of this.controls) c.update();
  }
  tick() { if (this.element.isConnected) for (const c of this.controls) c.update(); }

  private build(id: number, trackName: string, name: string) {
    const st = this.state, item = st.library.find(s => s.recorded?.name === name);
    const own = (spec: ParamSpec) => control({
      spec, get: () => (st.selectedTrack?.sampler as unknown as Record<string, number> | undefined)?.[spec.key] ?? spec.def,
      set: (v, gesture) => { const t = st.selectedTrack; if (t) st.do({ type: 'setSampler', id: t.id, values: { [spec.key]: v } }, spec.name, `recorded:${t.id}:${spec.key}:${gesture}`); },
    });
    this.controls = [own(level), own(tune), ...(['attack', 'decay', 'sustain', 'release'] as const).map(k => settingControl(st, id, `sampler.${k}`))];
    const open = h('button', { title: 'Shows every recording with its keys, to change them or add your own. Undo puts it back.' }, 'Take apart in the sampler');
    open.addEventListener('click', () => { const t = st.selectedTrack; if (t) st.do({ type: 'setTrackKind', id: t.id, kind: 'sampler', sound: { ...samplerSound } }, 'Open in the sampler'); });
    this.element.replaceChildren(
      h('div.card-head', {},
        h('div', {}, h('div.kicker', {}, `Track “${trackName}” · recorded instrument`), h('h1', {}, name), h('p.origin', {}, item?.about ?? '')),
        h('div.sound-actions', {}, h('div.row', {}, h('button', { onclick: () => st.showLibrary() }, 'Change sound…'), open), this.loading)),
      h('div.fx-knobs', {}, ...this.controls.map(c => c.element)),
      h('p.hint', {}, 'Recorded by Versilian Studios and friends, and given to everyone (CC0): use it in anything, games included.'));
  }
}
