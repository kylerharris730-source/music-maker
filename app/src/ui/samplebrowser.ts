// The sample browser, beside the sound library: audio files in folders you
// add, searched by name, filtered by favourites, tempo and key, heard with a
// click, and put on the timeline with a double-click or a drag (or into a
// sampler from the right-click menu).
//
// Tempo and key are worked out from the audio the first time a file is heard
// (or for every file shown, with Analyze) and remembered on this computer.
import { h } from '../dom';
import { icon } from './icons';
import { contextMenu } from './inline';
import { files } from '../storage';
import { guessTempo, keyNames, keyOf } from '../audio/sampletools.ts';
import { sampleRate } from '../audio/samples.ts';
import type { AppState } from './state';

export interface SampleEntry { path: string; name: string; folder: string; bytes: number; file?: File }
interface Analysis { seconds: number; bpm: number | null; key: string | null }

const audioName = /\.(wav|mp3|ogg|flac|m4a|aiff?)$/i;
const store = {
  get<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return fallback; } },
  set(key: string, v: unknown) { localStorage.setItem(key, JSON.stringify(v)); },
};
export const dragType = 'text/x-music-maker-sample';

export class SampleBrowser {
  readonly element: HTMLElement;
  private state: AppState;
  private folders: string[] = store.get('samples.folders', []);
  private favourites = new Set<string>(store.get('samples.favourites', []));
  private analysis: Record<string, Analysis> = store.get('samples.analysis', {});
  private entries: SampleEntry[] = [];
  private browserFolders = new Map<string, SampleEntry[]>();   // picked in a browser, kept until reload
  private list = h('div.sample-list', { role: 'listbox', 'aria-label': 'Samples' });
  private status = h('div.sample-status');
  private search = h('input.search', { type: 'search', placeholder: 'Search samples', 'aria-label': 'Search samples' }) as HTMLInputElement;
  private favOnly = h('input', { type: 'checkbox' }) as HTMLInputElement;
  private bpmMin = h('input.bpm-filter', { type: 'number', min: '20', max: '400', placeholder: 'min', 'aria-label': 'Lowest tempo' }) as HTMLInputElement;
  private bpmMax = h('input.bpm-filter', { type: 'number', min: '20', max: '400', placeholder: 'max', 'aria-label': 'Highest tempo' }) as HTMLInputElement;
  private keyFilter = h('select.key-filter', { 'aria-label': 'Key' }) as HTMLSelectElement;
  private folderBox = h('div.sample-folders');
  private selected = '';
  private playing: AudioBufferSourceNode | null = null;
  private analyzing = false;

  constructor(state: AppState, head: HTMLElement) {
    this.state = state;
    this.keyFilter.append(h('option', { value: '' }, 'Any key'),
      ...keyNames.flatMap(k => [h('option', { value: `${k} major` }, `${k} major`), h('option', { value: `${k} minor` }, `${k} minor`)]));
    const addFolder = h('button.small', { title: 'Add a folder of samples to browse' }, icon('folder'), 'Add folder…');
    addFolder.addEventListener('click', () => void this.addFolder());
    const analyze = h('button.small.quiet', { title: 'Work out the tempo and key of every sample shown that has not been yet' }, 'Analyze');
    analyze.addEventListener('click', () => void this.analyzeShown(analyze as HTMLButtonElement));
    for (const el of [this.search, this.bpmMin, this.bpmMax]) el.addEventListener('input', () => this.render());
    for (const el of [this.favOnly, this.keyFilter]) el.addEventListener('change', () => this.render());
    this.list.addEventListener('keydown', e => this.key(e));
    this.list.tabIndex = 0;
    this.element = h('aside.browser.sample-browser', {},
      head,
      h('div.sample-tools', {}, this.search,
        h('div.row', {}, addFolder, analyze),
        h('div.row.sample-filters', {},
          h('label.check', { title: 'Only samples marked with a star' }, this.favOnly, '★ only'),
          this.bpmMin, h('span', {}, '–'), this.bpmMax, h('span.muted-text', {}, 'BPM'), this.keyFilter),
        this.folderBox),
      this.list, this.status);
    void this.refresh();
  }

  private save() {
    store.set('samples.folders', this.folders);
    store.set('samples.favourites', [...this.favourites]);
    store.set('samples.analysis', this.analysis);
  }

  private async addFolder() {
    const dir = await files.chooseFolder('Add a folder of samples');
    if (dir) {
      if (!this.folders.includes(dir)) this.folders.push(dir);
      this.save();
      await this.refresh();
      return;
    }
    if (files.where !== 'this browser') return;
    // In a browser: pick a folder with the file input; it is kept until the page reloads.
    const input = h('input', { type: 'file', multiple: true, hidden: true }) as HTMLInputElement;
    input.setAttribute('webkitdirectory', '');
    document.body.append(input);
    input.addEventListener('change', () => {
      const list = [...(input.files ?? [])].filter(f => audioName.test(f.name));
      const root = (list[0]?.webkitRelativePath || 'Folder').split('/')[0];
      this.browserFolders.set(root, list.map(f => {
        const rel = f.webkitRelativePath || f.name;
        return { path: `browser:${rel}`, name: f.name, folder: rel.split('/').slice(0, -1).join('/'), bytes: f.size, file: f };
      }));
      input.remove();
      void this.refresh();
    });
    input.addEventListener('cancel', () => input.remove());
    input.click();
  }

  private async refresh() {
    const out: SampleEntry[] = [];
    const failed: string[] = [];
    for (const dir of this.folders) {
      try {
        const sep = dir.includes('\\') ? '\\' : '/';
        const label = dir.split(sep).filter(Boolean).pop() ?? dir;
        for (const f of await files.listAudio(dir)) {
          const rel = f.path.slice(dir.length).replace(/^[\\/]/, '');
          const parts = rel.split(/[\\/]/);
          out.push({ path: f.path, name: parts.pop()!, folder: [label, ...parts].join('/'), bytes: f.bytes });
        }
      } catch { failed.push(dir); }
    }
    for (const list of this.browserFolders.values()) out.push(...list);
    this.entries = out.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
    this.renderFolders(failed);
    this.render();
  }

  private renderFolders(failed: string[]) {
    const rows = [...this.folders.map(dir => ({ dir, label: dir, browser: false })), ...[...this.browserFolders.keys()].map(dir => ({ dir, label: `${dir} (until the page reloads)`, browser: true }))];
    this.folderBox.replaceChildren(...rows.map(r => {
      const remove = h('button.icon-button.small', { 'aria-label': `Stop browsing ${r.label}`, title: 'Stop browsing this folder (the files stay)' }, icon('close'));
      remove.addEventListener('click', () => {
        if (r.browser) this.browserFolders.delete(r.dir); else this.folders = this.folders.filter(d => d !== r.dir);
        this.save();
        void this.refresh();
      });
      return h('div.sample-folder', { title: r.dir }, h('span', {}, `${failed.includes(r.dir) ? '⚠ ' : ''}${r.label}`), remove);
    }));
  }

  private keyOfEntry = (e: SampleEntry) => `${e.path}|${e.bytes}`;

  // The entries that pass the search and filters.
  private shown(): SampleEntry[] {
    const words = this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const lo = Number(this.bpmMin.value) || 0, hi = Number(this.bpmMax.value) || Infinity;
    const key = this.keyFilter.value;
    const byTempo = lo > 0 || hi < Infinity;
    return this.entries.filter(e => {
      const text = `${e.folder}/${e.name}`.toLowerCase();
      if (!words.every(w => text.includes(w))) return false;
      if (this.favOnly.checked && !this.favourites.has(e.path)) return false;
      const a = this.analysis[this.keyOfEntry(e)];
      if (byTempo && !(a?.bpm && a.bpm >= lo && a.bpm <= hi)) return false;
      if (key && a?.key !== key) return false;
      return true;
    });
  }

  private render() {
    const list = this.shown();
    const max = 400;
    let lastFolder = '';
    const rows: HTMLElement[] = [];
    for (const e of list.slice(0, max)) {
      if (e.folder !== lastFolder) { rows.push(h('div.sample-group', {}, e.folder || 'Folder')); lastFolder = e.folder; }
      rows.push(this.row(e));
    }
    this.list.replaceChildren(...rows);
    if (!this.entries.length) {
      this.list.append(h('p.muted-text.sample-empty', {}, 'Add a folder of samples to browse them here. Click a sample to hear it; double-click or drag it onto the timeline to use it.'));
    }
    const unanalyzed = list.filter(e => !this.analysis[this.keyOfEntry(e)]).length;
    this.status.textContent = `${list.length} of ${this.entries.length} samples${list.length > max ? ` (first ${max} shown)` : ''}${unanalyzed ? ` · ${unanalyzed} not analyzed` : ''}`;
  }

  private row(e: SampleEntry): HTMLElement {
    const a = this.analysis[this.keyOfEntry(e)];
    const fav = this.favourites.has(e.path);
    const star = h('button.star', { 'aria-label': fav ? 'Remove the star' : 'Star this sample', 'aria-pressed': String(fav), title: 'Favourite' }, fav ? '★' : '☆');
    star.addEventListener('click', ev => { ev.stopPropagation(); this.toggleFavourite(e); });
    const facts = a ? [a.seconds < 60 ? `${a.seconds.toFixed(1)} s` : `${Math.floor(a.seconds / 60)}:${String(Math.round(a.seconds % 60)).padStart(2, '0')}`, a.bpm ? `${Math.round(a.bpm)} BPM` : '', a.key ?? ''].filter(Boolean).join(' · ') : '';
    const row = h('div.sample-row', { role: 'option', draggable: 'true', 'aria-selected': String(this.selected === e.path), title: `${e.path}\nClick to hear it; double-click or drag onto the timeline` },
      star, h('span.sample-name', {}, e.name.replace(audioName, '')), h('span.sample-facts', {}, facts));
    row.addEventListener('click', () => { this.select(e); void this.preview(e); });
    row.addEventListener('dblclick', () => void this.toTimeline(e));
    row.addEventListener('dragstart', ev => {
      ev.dataTransfer?.setData(dragType, e.path);
      ev.dataTransfer!.effectAllowed = 'copy';
    });
    row.addEventListener('contextmenu', ev => {
      ev.preventDefault();
      this.select(e);
      contextMenu(ev.clientX, ev.clientY, [
        { label: 'Put on the timeline at the playhead', action: () => void this.toTimeline(e) },
        { label: 'Chop it in a sampler', hint: '16 pads', action: () => void this.toSampler(e, 'chop') },
        { label: 'Pitch it in a sampler', hint: 'across the keys', action: () => void this.toSampler(e, 'classic') },
        { label: this.favourites.has(e.path) ? 'Remove the star' : 'Star it', action: () => this.toggleFavourite(e) },
      ]);
    });
    return row;
  }

  private select(e: SampleEntry) {
    this.selected = e.path;
    for (const r of this.list.querySelectorAll('.sample-row')) r.setAttribute('aria-selected', 'false');
    const i = this.shown().indexOf(e);
    this.list.querySelectorAll('.sample-row')[i]?.setAttribute('aria-selected', 'true');
  }

  private toggleFavourite(e: SampleEntry) {
    if (this.favourites.has(e.path)) this.favourites.delete(e.path); else this.favourites.add(e.path);
    this.save();
    this.render();
  }

  // Up and down move through the list and play each sample; Enter puts it on the timeline.
  private key(ev: KeyboardEvent) {
    const list = this.shown();
    const i = list.findIndex(e => e.path === this.selected);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const next = list[Math.max(0, Math.min(list.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
      if (next) { this.select(next); void this.preview(next); this.list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }
    } else if (ev.key === 'Enter' && list[i]) {
      void this.toTimeline(list[i]);
    } else if (ev.key === ' ') {
      ev.preventDefault();
      ev.stopPropagation();
      this.stopPreview();
    }
  }

  async read(path: string): Promise<{ name: string; bytes: Uint8Array }> {
    const e = this.entries.find(x => x.path === path);
    if (e?.file) return { name: e.name, bytes: new Uint8Array(await e.file.arrayBuffer()) };
    return files.readAudio(path);
  }

  private stopPreview() {
    try { this.playing?.stop(); } catch { /* already stopped */ }
    this.playing = null;
  }

  private async preview(e: SampleEntry) {
    this.stopPreview();
    try {
      const file = await this.read(e.path);
      if (this.selected !== e.path) return;
      const audio = await this.state.sampling.decode(file.bytes);
      if (this.selected !== e.path) return;
      const ctx = this.state.engine.context;
      if (ctx.state !== 'running') await ctx.resume();
      const buf = ctx.createBuffer(audio.channels.length, audio.frames, sampleRate);
      audio.channels.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i));
      const node = ctx.createBufferSource();
      node.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = 0.8;
      node.connect(gain).connect(ctx.destination);
      node.start();
      this.playing = node;
      node.onended = () => { if (this.playing === node) this.playing = null; };
      if (!this.analysis[this.keyOfEntry(e)]) { this.analyse(e, audio); this.render(); }
    } catch (err) {
      this.state.toast(`Could not play ${e.name}: ${(err as Error).message}`);
    }
  }

  private analyse(e: SampleEntry, audio: { channels: Float32Array[]; frames: number }) {
    const seconds = audio.frames / sampleRate;
    // Tempo means something for loops, not one-shots or whole songs' worth of minutes.
    const bpm = seconds >= 1.5 && seconds <= 120 ? guessTempo(audio) : null;
    const k = seconds >= 0.4 ? keyOf(audio, 0, Math.min(audio.frames, 60 * sampleRate)) : null;
    this.analysis[this.keyOfEntry(e)] = { seconds, bpm: bpm ? Math.round(bpm * 10) / 10 : null, key: k && k.sure > 0.03 ? k.name : null };
    this.save();
  }

  private async analyzeShown(button: HTMLButtonElement) {
    if (this.analyzing) { this.analyzing = false; return; }
    const todo = this.shown().filter(e => !this.analysis[this.keyOfEntry(e)]);
    if (!todo.length) { this.state.toast('Every sample shown is analyzed'); return; }
    this.analyzing = true;
    button.textContent = 'Stop';
    let done = 0;
    for (const e of todo) {
      if (!this.analyzing) break;
      try {
        const file = await this.read(e.path);
        this.analyse(e, await this.state.sampling.decode(file.bytes));
      } catch { this.analysis[this.keyOfEntry(e)] = { seconds: 0, bpm: null, key: null }; }
      done++;
      this.status.textContent = `Analyzing… ${done} of ${todo.length}`;
      await new Promise(r => setTimeout(r, 0));
    }
    this.analyzing = false;
    button.textContent = 'Analyze';
    this.save();
    this.render();
  }

  // Onto the selected audio track at the playhead, or a new audio track.
  async toTimeline(e: SampleEntry, beat = this.state.playhead, trackId?: number) {
    const st = this.state;
    try {
      const file = await this.read(e.path);
      const target = trackId ?? (st.selectedTrack?.kind === 'audio' ? st.selectedTrack.id : undefined);
      const ids = await st.sampling.toTimeline([file], beat, target);
      if (ids.length) { st.selectedRegions = new Set(ids); st.notify('selection'); }
    } catch (err) {
      st.toast(`Could not use ${e.name}: ${(err as Error).message}`);
    }
  }

  async dropped(path: string, beat: number, trackId?: number) {
    const e = this.entries.find(x => x.path === path);
    if (e) await this.toTimeline(e, beat, trackId);
  }

  private async toSampler(e: SampleEntry, mode: 'chop' | 'classic') {
    const st = this.state;
    try {
      const file = await this.read(e.path);
      const audio = await st.sampling.decode(file.bytes);
      const id = await st.sampling.useInSampler(audio, e.name.replace(audioName, ''), e.path, null, mode);
      st.selectTrack(id);
      st.history.setView({ panel: 'sound' });
    } catch (err) {
      st.toast(`Could not use ${e.name}: ${(err as Error).message}`);
    }
  }
}
