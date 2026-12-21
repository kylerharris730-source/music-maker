// The arrange view: track headers on the left, the timeline on the right,
// with the ruler (loop range, markers, playhead) above.
import { h } from '../dom';
import { icon } from './icons';
import { kitItems, kitName, newKitTrack } from './kits';
import { contextMenu, context2d, editInPlace, fitCanvas } from './inline';
import { trackColors, soundOf, type AppState } from './state';
import type { Recorder } from '../recorder';
import { duplicateTrack, regionNotesInSong } from '../song/commands.ts';
import type { Command } from '../song/commands.ts';
import { audioSound, clipBeatsAt, clipSourceTime, drumSound, findRegion, findTrack, folderTracks, isBus, samplerSound, type Folder, type Region, type Song, type Track } from '../song/model.ts';
import { clipPart, heardAudio } from '../audio/warp.ts';
import { dragType as sampleDragType } from './samplebrowser';
import { resampleToTrack, sliceDragType, sliceToTimeline } from './padtools';
import { newBusFor, outputMenu } from './effects';
import { samples, sampleRate } from '../audio/samples.ts';
import { audioExtensions } from './sampling';
import { toUnit, trackSpec } from '../audio/params.ts';
import { liveValue } from './effects';
import { EdgeScroll } from './edgescroll';

const trackHeight = 62;
const rulerHeight = 38;
const loopStrip = 13;
const edge = 7;            // px of a region's edge that resizes

type Drag =
  | { kind: 'move'; ids: number[]; anchor: number; x0: number; y0: number; copy: boolean; moved: boolean; dt?: number }
  | { kind: 'resize'; id: number; side: 'right' | 'loop' | 'left'; x0: number }
  | { kind: 'fade'; id: number; side: 'fadeIn' | 'fadeOut' }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: Set<number> }
  | { kind: 'playhead' }
  | { kind: 'loop'; mode: 'new' | 'start' | 'end' | 'move'; x0: number; start: number; end: number; moved: boolean }
  | { kind: 'marker'; id: number; x0: number; beat: number };

// The timeline's rows, top to bottom: a folder's header row, then its tracks unless it is folded.
type Row = { kind: 'track'; track: Track; index: number; folder?: Folder } | { kind: 'folder'; folder: Folder; tracks: Track[]; folded: boolean };

function rowsOf(song: Song): Row[] {
  const rows: Row[] = [];
  const folded = new Set(song.view.folded);
  song.tracks.forEach((t, index) => {
    const folder = t.folder !== undefined ? song.folders.find(f => f.id === t.folder) : undefined;
    if (folder && song.tracks[index - 1]?.folder !== folder.id) rows.push({ kind: 'folder', folder, tracks: folderTracks(song, folder.id), folded: folded.has(folder.id) });
    if (!folder || !folded.has(folder.id)) rows.push({ kind: 'track', track: t, index, folder });
  });
  return rows;
}

export class Arrange {
  readonly element: HTMLElement;
  private state: AppState;
  private recorder: Recorder;
  private ruler: HTMLCanvasElement;
  private lanes: HTMLCanvasElement;
  private headers: HTMLElement;
  private headerRows = new Map<number, TrackHeader>();
  private folderRows = new Map<number, FolderHeader>();
  private rowCache: { song: Song; rows: Row[] } | null = null;
  private headerDrop: HTMLElement;
  private headerDrag: { id: number; y0: number; moving: boolean; target: { index: number; folder: number | null } | { into: number } | null } | null = null;
  private scrollY = 0;
  private drag: Drag | null = null;
  private clipboard: { trackOffset: number; region: Region }[] = [];
  private redrawRuler: () => void;
  private redrawLanes: () => void;

  constructor(state: AppState, recorder: Recorder) {
    this.state = state;
    this.recorder = recorder;
    this.ruler = h('canvas.ruler', { 'aria-label': 'Ruler: click to move the playhead, drag the top strip to set the loop' }) as HTMLCanvasElement;
    this.lanes = h('canvas.lanes', { tabindex: '0', 'aria-label': 'Timeline' }) as HTMLCanvasElement;
    this.headers = h('div.track-headers');
    this.headerDrop = h('div.header-drop', { hidden: true });
    const addTrack = h('button.small', { title: 'New instrument, drum, sampler or audio track' }, icon('plus'), 'Track');
    addTrack.addEventListener('click', () => {
      const r = addTrack.getBoundingClientRect();
      contextMenu(r.left, r.bottom + 4, [
        { label: 'Instrument track', hint: 'FM sound', action: () => this.addTrack() },
        { label: 'Drum track', hint: '808 kit', action: () => this.addDrumTrack() },
        { label: 'Drum track with a kit…', hint: 'recorded, machine, 8-bit', action: () => void this.addKitTrack(r.left, r.bottom + 4) },
        { label: 'Sampler track', hint: 'chop or pitch a sample', action: () => this.addSamplerTrack() },
        { label: 'Audio track', hint: 'recordings, files', action: () => this.addAudioTrack() },
        { label: 'Bus track', hint: 'tracks play or send into it', action: () => this.addBusTrack() },
      ]);
    });
    const addMarker = h('button.small.quiet', { title: 'Add a marker at the playhead' }, icon('marker'), 'Marker');
    addMarker.addEventListener('click', () => {
      const n = this.state.song.markers.length + 1;
      this.state.do({ type: 'addMarker', beat: this.snap(this.state.playhead), name: `Marker ${n}` });
    });
    const empty = h('div.empty-arrange', {}, h('p', {}, 'No tracks yet.'), h('p', {}, 'Pick a sound in the library, or press ', h('strong', {}, '+ Track'), '.'));
    this.element = h('section.arrange', {},
      h('div.arrange-corner', {}, addTrack, addMarker),
      this.ruler,
      h('div.track-headers-clip', {}, this.headers, this.headerDrop),
      h('div.lanes-wrap', {}, this.lanes, empty));

    this.redrawRuler = fitCanvas(this.ruler, () => this.drawRuler());
    this.redrawLanes = fitCanvas(this.lanes, () => this.drawLanes());
    this.bindRuler();
    this.bindLanes();
    this.bindHeaderDrag();
    this.element.addEventListener('wheel', e => this.wheel(e), { passive: false });
    this.lanes.addEventListener('focus', () => { state.focus = 'arrange'; });
    state.on(why => {
      if (why === 'song' || why === 'load' || why === 'view' || why === 'selection') this.syncHeaders();
      this.draw();
    });
    this.syncHeaders();
  }

  // ---- geometry --------------------------------------------------------------
  private get zoom() { return this.state.song.view.zoom; }
  private get scrollBeat() { return this.state.song.view.scrollBeat; }
  private xOf(beat: number) { return (beat - this.scrollBeat) * this.zoom; }
  private beatOf(x: number) { return x / this.zoom + this.scrollBeat; }
  private grid() {
    const z = this.zoom, bar = this.state.barBeats;
    return z >= 70 ? 0.25 : z >= 22 ? 1 : bar;
  }
  private snap(beat: number, fine = false) {
    const g = fine ? Math.min(0.25, this.grid()) : this.grid();
    return Math.max(0, Math.round(beat / g) * g);
  }
  private get rows(): Row[] {
    const song = this.state.song;
    if (this.rowCache?.song !== song) this.rowCache = { song, rows: rowsOf(song) };
    return this.rowCache.rows;
  }
  private rowAt(y: number): number { return Math.floor((y + this.scrollY) / trackHeight); }
  // The track at height y, as its index in the song, or -1 on a folder row or below the last row.
  private trackAt(y: number): number { const row = this.rows[this.rowAt(y)]; return row?.kind === 'track' ? row.index : -1; }
  // The row a track is shown on, or -1 while its folder is folded.
  private rowOfTrack(id: number): number { return this.rows.findIndex(r => r.kind === 'track' && r.track.id === id); }
  private get contentHeight() { return this.rows.length * trackHeight; }

  // Scrolls the timeline about (dx, dy) px and says how far it went, for edge scrolling.
  private scrollPx(dx: number, dy: number) {
    const beat = Math.max(0, this.scrollBeat + dx / this.zoom);
    const gotX = (beat - this.scrollBeat) * this.zoom;
    const max = Math.max(0, this.contentHeight - this.lanes.clientHeight + 20);
    const y = Math.max(0, Math.min(max, this.scrollY + dy));
    const gotY = y - this.scrollY;
    if (gotY) { this.scrollY = y; this.headers.style.transform = `translateY(${-y}px)`; }
    if (gotX) this.state.history.setView({ scrollBeat: beat });
    else if (gotY) this.draw();
    return { dx: gotX, dy: gotY };
  }

  // A drag's starting point is in view pixels: when the view scrolls under it, move it with the content.
  private shiftDrag(dx: number, dy: number) {
    const d = this.drag;
    if (!d) return;
    if ('x0' in d) d.x0 -= dx;
    if ('y0' in d) d.y0 -= dy;
  }

  draw() {
    this.drawRuler();
    this.drawLanes();
  }

  // Keeps the playhead in view while playing, a page at a time.
  follow(beat: number) {
    const w = this.lanes.clientWidth;
    const x = this.xOf(beat);
    if (x > w - 20 || x < 0) this.state.history.setView({ scrollBeat: Math.max(0, beat - 2) });
  }

  // ---- track headers -----------------------------------------------------------
  private syncHeaders() {
    const song = this.state.song;
    const rows = this.rows;
    const want: HTMLElement[] = [];
    for (const row of rows) {
      if (row.kind === 'track') {
        const t = row.track;
        let header = this.headerRows.get(t.id);
        if (!header) {
          header = new TrackHeader(this.state, t.id, () => this.trackMenu(t.id));
          this.headerRows.set(t.id, header);
        }
        header.update(t, row.index, t.id === this.state.selectedTrack?.id, row.folder !== undefined);
        want.push(header.element);
      } else {
        const id = row.folder.id;
        let header = this.folderRows.get(id);
        if (!header) {
          header = new FolderHeader(this.state, id, () => this.folderMenu(id));
          this.folderRows.set(id, header);
        }
        header.update(row.folder, row.tracks, row.folded);
        want.push(header.element);
      }
    }
    want.forEach((el, i) => { if (this.headers.children[i] !== el) this.headers.insertBefore(el, this.headers.children[i] ?? null); });
    while (this.headers.children.length > want.length) this.headers.lastElementChild!.remove();
    for (const id of this.headerRows.keys()) if (!song.tracks.some(t => t.id === id)) this.headerRows.delete(id);
    for (const id of this.folderRows.keys()) if (!song.folders.some(f => f.id === id)) this.folderRows.delete(id);
    // Folding can leave the view scrolled past the end.
    this.scrollY = Math.max(0, Math.min(this.scrollY, Math.max(0, this.contentHeight - this.lanes.clientHeight + 20)));
    this.headers.style.transform = `translateY(${-this.scrollY}px)`;
    this.element.classList.toggle('no-tracks', song.tracks.length === 0);
  }

  meter(levels: Map<number, number>) {
    for (const [id, row] of this.headerRows) row.meter(levels.get(id) ?? 0);
  }

  addTrack() {
    const chosen = this.state.librarySound();
    const id = this.state.do({ type: 'addTrack', sound: soundOf(chosen), index: this.selectedIndex() + 1 || undefined });
    if (id !== undefined) this.state.selectTrack(id);
  }

  // A drum track starts with a one-bar, 16-step pattern open in the step grid.
  addDrumTrack() { void newKitTrack(this.state, this.selectedIndex() + 1 || undefined); }

  // The same with a kit picked first.
  private async addKitTrack(x: number, y: number) {
    const s = this.state;
    contextMenu(x, y, await kitItems(s, null, async (name, job) => {
      try { await newKitTrack(s, this.selectedIndex() + 1 || undefined, job); }
      catch (err) { s.toast(`Could not load ${name}: ${(err as Error).message}`); }
    }));
  }

  addSamplerTrack() {
    const id = this.state.do({ type: 'addTrack', sound: samplerSound, kind: 'sampler', name: 'Sampler', index: this.selectedIndex() + 1 || undefined });
    if (id === undefined) return;
    this.state.selectTrack(id);
    this.state.history.setView({ panel: 'sound' });
  }

  addBusTrack() {
    const id = this.state.do({ type: 'addTrack', sound: audioSound, kind: 'bus', name: 'Bus', index: this.selectedIndex() + 1 || undefined });
    if (id === undefined) return;
    this.state.selectTrack(id);
    this.state.history.setView({ panel: 'sound' });
  }

  addAudioTrack() {
    const id = this.state.do({ type: 'addTrack', sound: audioSound, kind: 'audio', name: 'Audio', index: this.selectedIndex() + 1 || undefined });
    if (id !== undefined) this.state.selectTrack(id);
  }

  // Audio files onto the timeline: onto the audio track under the pointer, or new tracks.
  private async importAt(list: File[], beat: number, trackId?: number) {
    const s = this.state;
    const audio = list.filter(f => audioExtensions.test(f.name));
    if (!audio.length) { s.toast('Drop audio files: WAV, MP3, OGG, FLAC, M4A or AIFF'); return; }
    try {
      s.toast(audio.length === 1 ? `Importing ${audio[0].name}…` : `Importing ${audio.length} files…`);
      const read = await Promise.all(audio.map(f => s.sampling.readFile(f)));
      const ids = await s.sampling.toTimeline(read, beat, trackId);
      if (ids.length) { s.selectedRegions = new Set(ids); s.notify('selection'); }
    } catch (err) {
      s.toast(`Could not import: ${(err as Error).message}`);
    }
  }

  private selectedIndex() {
    const t = this.state.selectedTrack;
    return t ? this.state.song.tracks.indexOf(t) : -1;
  }

  private trackMenu(id: number) {
    const s = this.state;
    const t = s.song.tracks.find(x => x.id === id);
    if (!t) return;
    const row = this.headerRows.get(id)!.element.getBoundingClientRect();
    const i = s.song.tracks.indexOf(t);
    const up = this.stepTrack(t, -1), down = this.stepTrack(t, 1);
    const others = s.song.folders.filter(f => f.id !== t.folder);
    contextMenu(row.left + 40, row.top + 30, [
      { label: 'Rename', action: () => this.headerRows.get(id)!.rename() },
      { label: 'Duplicate track', action: () => {
        const dup = duplicateTrack(t, i + 1);
        s.history.begin('Duplicate track');
        const copy = s.do(dup.add);
        if (copy === undefined) { s.history.cancel(); return; }
        for (const cmd of dup.rest(copy)) s.do(cmd);
        s.history.commit();
      } },
      { label: `Output: ${t.output !== undefined ? s.song.tracks.find(b => b.id === t.output)?.name ?? '?' : 'Master'}…`, action: () => outputMenu(s, t, row.left + 60, row.top + 30) },
      { label: 'Send to a new reverb return', disabled: (t.sends?.length ?? 0) >= 4, action: () => newBusFor(s, [t.id], 'send', 'Reverb return') },
      null,
      { label: 'Resample to an audio track', hint: s.song.loop.on ? 'loop range' : 'whole song', disabled: !t.regions.length, action: () => void resampleToTrack(s, t.id) },
      { label: 'Resample the mix to an audio track', action: () => void resampleToTrack(s, 'master') },
      { label: 'Move up', disabled: !up, action: () => up && s.do(up) },
      { label: 'Move down', disabled: !down, action: () => down && s.do(down) },
      null,
      t.folder === undefined
        ? { label: 'Put in a new folder', action: () => this.newFolder([id]) }
        : { label: 'Take out of folder', action: () => s.do({ type: 'updateTrack', id, props: { folder: null } }) },
      ...others.slice(0, 8).map(f => ({ label: `Move to folder “${f.name}”`, action: () => { s.do({ type: 'updateTrack', id, props: { folder: f.id } }); } })),
      null,
      { label: 'Delete track', danger: true, action: () => s.do({ type: 'removeTrack', id }) },
    ]);
  }

  // Moving a track one step: inside its folder it moves among the folder's
  // tracks and steps out at either end; outside folders it jumps a whole folder.
  private stepTrack(t: Track, dir: -1 | 1): Command | null {
    const tracks = this.state.song.tracks;
    const i = tracks.indexOf(t);
    const next = tracks[i + dir];
    if (t.folder !== undefined) {
      if (next?.folder === t.folder) return { type: 'moveTrack', id: t.id, index: i + dir };
      // At the folder's edge: out of it, just above or below.
      return { type: 'moveTrack', id: t.id, index: i, folder: null };
    }
    if (!next) return null;
    if (next.folder !== undefined) {
      const block = tracks.flatMap((x, k) => x.folder === next.folder ? [k] : []);
      return { type: 'moveTrack', id: t.id, index: dir < 0 ? block[0] : block[block.length - 1] };
    }
    return { type: 'moveTrack', id: t.id, index: i + dir };
  }

  private newFolder(trackIds: number[]) {
    const s = this.state;
    const id = s.do({ type: 'addFolder', name: 'Folder', trackIds });
    if (id !== undefined) requestAnimationFrame(() => this.folderRows.get(id)?.rename());
  }

  private folderMenu(id: number) {
    const s = this.state;
    const f = s.song.folders.find(x => x.id === id);
    const header = this.folderRows.get(id);
    if (!f || !header) return;
    const r = header.element.getBoundingClientRect();
    const tracks = folderTracks(s.song, id);
    contextMenu(r.left + 40, r.top + 30, [
      { label: 'Rename folder', action: () => header.rename() },
      { label: s.song.view.folded.includes(id) ? 'Unfold' : 'Fold', action: () => this.toggleFold(id) },
      null,
      { label: 'Play into a new bus', hint: 'one fader and effects for all', disabled: !tracks.length, action: () => newBusFor(s, tracks.filter(t => !isBus(t)).map(t => t.id), 'output', `${f.name} bus`) },
      null,
      { label: 'Ungroup', hint: 'keeps the tracks', action: () => s.do({ type: 'removeFolder', id }) },
      { label: `Delete folder and its ${tracks.length} track${tracks.length === 1 ? '' : 's'}`, danger: true, action: () => {
        s.history.begin('Delete folder');
        for (const t of tracks) s.do({ type: 'removeTrack', id: t.id });
        s.history.commit();
      } },
    ]);
  }

  toggleFold(id: number) {
    const folded = this.state.song.view.folded;
    this.state.history.setView({ folded: folded.includes(id) ? folded.filter(x => x !== id) : [...folded, id] });
  }

  // Dragging a track header: drop between rows to move it there (into a
  // folder when dropped among its tracks), or onto a folder's header to put it
  // at the end of that folder.
  private bindHeaderDrag() {
    const box = () => this.headers.parentElement!.getBoundingClientRect();
    this.headers.addEventListener('pointerdown', e => {
      // Anywhere but the controls; the sound line is a button, but a drag from it is a drag.
      const control = (e.target as HTMLElement).closest('button, input');
      if (e.button !== 0 || (control && !control.matches('.track-sound'))) return;
      const el = (e.target as HTMLElement).closest('.track-header:not(.folder-header)');
      const id = el && [...this.headerRows].find(([, hd]) => hd.element === el)?.[0];
      if (id === undefined || id === null) return;
      this.headerDrag = { id, y0: e.clientY, moving: false, target: null };
      this.headers.setPointerCapture(e.pointerId);
    });
    this.headers.addEventListener('pointermove', e => {
      const d = this.headerDrag;
      if (!d) return;
      if (!d.moving && Math.abs(e.clientY - d.y0) < 5) return;
      d.moving = true;
      const y = e.clientY - box().top;
      d.target = this.dropTarget(d.id, y);
      const drop = this.headerDrop;
      drop.hidden = !d.target;
      if (!d.target) return;
      if ('into' in d.target) {
        const row = this.rows.findIndex(r => r.kind === 'folder' && r.folder.id === (d.target as { into: number }).into);
        drop.className = 'header-drop into';
        drop.style.top = `${row * trackHeight - this.scrollY}px`;
      } else {
        drop.className = 'header-drop';
        drop.style.top = `${Math.round((y + this.scrollY) / trackHeight) * trackHeight - this.scrollY - 1}px`;
      }
    });
    const end = () => {
      const d = this.headerDrag;
      this.headerDrag = null;
      this.headerDrop.hidden = true;
      if (!d?.moving) return;
      // The click that ends a drag is not a click on what it started on.
      const swallow = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      if (!d.target) return;
      const s = this.state;
      if ('into' in d.target) s.do({ type: 'updateTrack', id: d.id, props: { folder: d.target.into } });
      else s.do({ type: 'moveTrack', id: d.id, index: d.target.index, folder: d.target.folder });
    };
    this.headers.addEventListener('pointerup', end);
    this.headers.addEventListener('pointercancel', end);
  }

  private dropTarget(id: number, y: number): { index: number; folder: number | null } | { into: number } | null {
    const song = this.state.song;
    const rows = this.rows;
    const p = Math.max(0, (y + this.scrollY) / trackHeight);
    const at = Math.floor(p), frac = p - at;
    const hover = rows[at];
    if (hover?.kind === 'folder' && frac > 0.25 && frac < 0.75) return { into: hover.folder.id };
    const gap = Math.min(rows.length, Math.round(p));
    const above = rows[gap - 1], below = rows[gap];
    const folder = above?.kind === 'folder' && !above.folded ? above.folder.id
      : above?.kind === 'track' && above.folder && below?.kind === 'track' && below.folder?.id === above.folder.id ? above.folder.id : null;
    let index = !below ? song.tracks.length
      : below.kind === 'track' ? below.index
      : song.tracks.findIndex(t => t.folder === below.folder.id);
    const from = song.tracks.findIndex(t => t.id === id);
    if (from < index) index--;
    const t = song.tracks[from];
    if (index === from && (t.folder ?? null) === folder) return null;
    return { index, folder };
  }

  // ---- ruler -----------------------------------------------------------------
  private drawRuler() {
    const { ctx, w, h: height } = context2d(this.ruler);
    const song = this.state.song;
    const bar = this.state.barBeats;
    ctx.fillStyle = '#17191e';
    ctx.fillRect(0, 0, w, height);
    // Loop strip.
    ctx.fillStyle = '#1e2026';
    ctx.fillRect(0, 0, w, loopStrip);
    const lx0 = this.xOf(song.loop.start), lx1 = this.xOf(song.loop.end);
    ctx.fillStyle = song.loop.on ? 'rgba(255,186,73,0.85)' : 'rgba(255,255,255,0.16)';
    roundRect(ctx, lx0, 2, lx1 - lx0, loopStrip - 4, 3);
    ctx.fill();
    // Bars and beats.
    const first = Math.floor(this.scrollBeat / bar) * bar;
    const every = this.zoom * bar < 34 ? Math.ceil(34 / (this.zoom * bar)) : 1;
    ctx.font = '11px "Segoe UI", sans-serif';
    ctx.textBaseline = 'top';
    for (let b = first; this.xOf(b) < w; b += bar) {
      const x = Math.round(this.xOf(b)) + 0.5;
      const n = Math.round(b / bar);
      if (n % every === 0) {
        ctx.fillStyle = '#9b9ea6';
        ctx.fillText(String(n + 1), x + 3, loopStrip + 3);
        ctx.fillStyle = '#4a4e58';
        ctx.fillRect(x - 0.5, loopStrip, 1, height - loopStrip);
      }
      if (this.zoom >= 12) for (let k = 1; k < bar; k++) {
        ctx.fillStyle = '#33363e';
        ctx.fillRect(Math.round(this.xOf(b + k)), height - 6, 1, 6);
      }
    }
    // Markers.
    for (const m of song.markers) {
      const x = Math.round(this.xOf(m.beat));
      if (x < -200 || x > w) continue;
      ctx.fillStyle = '#8fb8ff';
      ctx.fillRect(x, loopStrip + 15, 1.5, height - loopStrip - 15);
      ctx.font = '600 11px "Segoe UI", sans-serif';
      const tw = ctx.measureText(m.name).width;
      ctx.fillStyle = 'rgba(143,184,255,0.18)';
      ctx.fillRect(x, loopStrip + 15, tw + 8, 13);
      ctx.fillStyle = '#cfe0ff';
      ctx.fillText(m.name, x + 4, loopStrip + 15);
    }
    // Playhead.
    const px = this.xOf(this.state.playhead);
    ctx.fillStyle = '#ff8a3d';
    ctx.beginPath();
    ctx.moveTo(px - 6, height - 9);
    ctx.lineTo(px + 6, height - 9);
    ctx.lineTo(px, height);
    ctx.fill();
  }

  private markerAt(x: number, y: number) {
    if (y < loopStrip + 13) return null;
    const ctx = this.ruler.getContext('2d')!;
    ctx.font = '600 11px "Segoe UI", sans-serif';
    for (const m of [...this.state.song.markers].reverse()) {
      const mx = this.xOf(m.beat);
      if (x >= mx - 3 && x <= mx + ctx.measureText(m.name).width + 8) return m;
    }
    return null;
  }

  private bindRuler() {
    const c = this.ruler;
    const pos = (e: PointerEvent | MouseEvent) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const { x, y } = pos(e);
      c.setPointerCapture(e.pointerId);
      const song = this.state.song;
      if (y < loopStrip) {
        const lx0 = this.xOf(song.loop.start), lx1 = this.xOf(song.loop.end);
        // With the loop off its old range is only a hint: a drag draws a new one.
        const mode = !song.loop.on ? 'new' : Math.abs(x - lx0) < 6 ? 'start' : Math.abs(x - lx1) < 6 ? 'end' : x > lx0 && x < lx1 ? 'move' : 'new';
        this.drag = { kind: 'loop', mode, x0: x, start: song.loop.start, end: song.loop.end, moved: false };
        this.state.history.begin('Loop range');
        return;
      }
      const m = this.markerAt(x, y);
      if (m) {
        this.drag = { kind: 'marker', id: m.id, x0: x, beat: m.beat };
        this.state.history.begin('Move marker');
        return;
      }
      this.drag = { kind: 'playhead' };
      this.state.setPlayhead(this.snap(this.beatOf(x), true));
    });
    const edge = new EdgeScroll({
      area: () => c.getBoundingClientRect(),
      scrollBy: dx => this.scrollPx(dx, 0),
      scrolled: (dx, dy, last) => { this.shiftDrag(dx, dy); move(last); },
    });
    const move = (e: PointerEvent) => {
      const d = this.drag;
      const { x, y } = pos(e);
      if (!d) {
        const song = this.state.song;
        const lx0 = this.xOf(song.loop.start), lx1 = this.xOf(song.loop.end);
        c.style.cursor = y < loopStrip ? (song.loop.on && (Math.abs(x - lx0) < 6 || Math.abs(x - lx1) < 6) ? 'ew-resize' : 'pointer')
          : this.markerAt(x, y) ? 'grab' : 'text';
        return;
      }
      if (d.kind === 'playhead') this.state.setPlayhead(this.snap(this.beatOf(x), true));
      else if (d.kind === 'marker') {
        this.state.history.preview([{ type: 'updateMarker', id: d.id, beat: this.snap(d.beat + (x - d.x0) / this.zoom, true) }]);
      } else if (d.kind === 'loop') {
        if (Math.abs(x - d.x0) > 3) d.moved = true;
        if (!d.moved) return;
        const delta = (x - d.x0) / this.zoom;
        let start = d.start, end = d.end;
        if (d.mode === 'new') { start = this.snap(this.beatOf(d.x0)); end = this.snap(this.beatOf(x)); }
        else if (d.mode === 'start') start = this.snap(d.start + delta);
        else if (d.mode === 'end') end = this.snap(d.end + delta);
        else { const s = this.snap(d.start + delta); end = s + (d.end - d.start); start = s; }
        if (Math.abs(end - start) < 1e-9) return;
        this.state.history.preview([{ type: 'setLoop', on: true, start: Math.min(start, end), end: Math.max(start, end) }]);
      }
    };
    c.addEventListener('pointermove', e => { move(e); if (this.drag) edge.track(e); });
    const up = () => {
      edge.stop();
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.kind === 'loop') {
        if (!d.moved) {
          this.state.history.cancel();
          this.state.do({ type: 'setLoop', on: !this.state.song.loop.on }, this.state.song.loop.on ? 'Loop off' : 'Loop on');
        } else this.state.history.commit();
      } else if (d.kind === 'marker') this.state.history.commit();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('dblclick', e => {
      const { x, y } = pos(e);
      const m = this.markerAt(x, y);
      if (!m) return;
      const r = c.getBoundingClientRect();
      editInPlace(new DOMRect(r.left + this.xOf(m.beat), r.top + loopStrip + 12, 140, 22), m.name, text => {
        if (text === null) return;
        if (!text.trim()) this.state.do({ type: 'removeMarker', id: m.id });
        else this.state.do({ type: 'updateMarker', id: m.id, name: text.trim() });
      });
    });
  }

  // ---- lanes -----------------------------------------------------------------
  // A region's box, on the given row of the timeline.
  private regionRect(row: number, r: Region) {
    const x0 = this.xOf(r.start), x1 = this.xOf(r.start + r.length);
    const y = row * trackHeight - this.scrollY;
    return { x: x0, y: y + 3, w: Math.max(2, x1 - x0), h: trackHeight - 6 };
  }

  private drawLanes() {
    const { ctx, w, h: height } = context2d(this.lanes);
    const s = this.state;
    const song = s.song;
    const bar = s.barBeats;
    ctx.fillStyle = '#131418';
    ctx.fillRect(0, 0, w, height);
    // Lanes.
    const rows = this.rows;
    rows.forEach((row, i) => {
      const y = i * trackHeight - this.scrollY;
      if (y > height || y + trackHeight < 0) return;
      ctx.fillStyle = row.kind === 'folder' ? '#18191f' : row.track.id === s.selectedTrack?.id ? '#1b1d23' : i % 2 ? '#15161a' : '#141519';
      ctx.fillRect(0, y, w, trackHeight);
      ctx.fillStyle = '#202228';
      ctx.fillRect(0, y + trackHeight - 1, w, 1);
    });
    // Loop range tint.
    if (song.loop.on) {
      ctx.fillStyle = 'rgba(255,186,73,0.045)';
      ctx.fillRect(this.xOf(song.loop.start), 0, (song.loop.end - song.loop.start) * this.zoom, height);
    }
    // Grid.
    const first = Math.floor(this.scrollBeat / bar) * bar;
    for (let b = first; this.xOf(b) < w; b += bar) {
      ctx.fillStyle = '#25272e';
      ctx.fillRect(Math.round(this.xOf(b)), 0, 1, height);
      if (this.zoom >= 16) for (let k = 1; k < bar; k++) {
        ctx.fillStyle = '#1b1d22';
        ctx.fillRect(Math.round(this.xOf(b + k)), 0, 1, height);
      }
    }
    // Regions; a folder's row shows its tracks' regions as thin bars, one line per track.
    rows.forEach((row, i) => {
      if (row.kind === 'track') {
        const color = trackColors[row.track.id % trackColors.length];
        for (const r of row.track.regions) this.drawRegion(ctx, i, row.track, r, color, w);
        return;
      }
      const y = i * trackHeight - this.scrollY;
      if (y > height || y + trackHeight < 0) return;
      const n = row.tracks.length, span = trackHeight - 12;
      const lane = Math.min(6, span / n);
      row.tracks.forEach((t, k) => {
        ctx.fillStyle = withAlpha(trackColors[t.id % trackColors.length], 0.75);
        const ly = y + 6 + (span - lane * n) / 2 + k * lane;
        for (const r of t.regions) {
          const x0 = this.xOf(r.start), x1 = this.xOf(r.start + r.length);
          if (x1 < 0 || x0 > w) continue;
          ctx.fillRect(x0, ly, Math.max(1, x1 - x0 - 1), Math.max(1, lane - 1));
        }
      });
    });
    // Each track's shown automation, as a thin line over its row.
    rows.forEach((row, i) => {
      if (row.kind !== 'track') return;
      const t = row.track;
      const key = song.view.lanes[t.id] ?? t.automation.find(l => l.points.length)?.param;
      const lane = t.automation.find(l => l.param === key);
      if (!lane || !lane.points.length) return;
      const spec = trackSpec(lane.param);
      const top = i * trackHeight - this.scrollY + 6, span = trackHeight - 12;
      const yOf = (v: number) => top + (1 - toUnit(spec, v)) * span;
      ctx.strokeStyle = lane.on ? 'rgba(111,195,178,0.85)' : 'rgba(155,158,166,0.5)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, yOf(lane.points[0].value));
      for (const p of lane.points) ctx.lineTo(this.xOf(p.beat), yOf(p.value));
      ctx.lineTo(w, yOf(lane.points[lane.points.length - 1].value));
      ctx.stroke();
      ctx.lineWidth = 1;
    });
    // Notes being recorded.
    const rec = this.recorder;
    if (s.recording && rec.trackId !== null && this.rowOfTrack(rec.trackId) >= 0) {
      const i = this.rowOfTrack(rec.trackId);
      const y = i * trackHeight - this.scrollY;
      ctx.fillStyle = '#ff6b5e';
      for (const [pitch, p] of rec.pending) {
        const x0 = this.xOf(p.beat), x1 = Math.max(x0 + 2, this.xOf(s.playhead < p.beat ? song.loop.end : s.playhead));
        const ny = y + 18 + (1 - (pitch - 24) / 84) * (trackHeight - 26);
        ctx.fillRect(x0, ny, x1 - x0, 2.5);
      }
    }
    // Marquee.
    const d = this.drag;
    if (d?.kind === 'marquee') {
      ctx.strokeStyle = 'rgba(255,138,61,0.8)';
      ctx.fillStyle = 'rgba(255,138,61,0.08)';
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
      ctx.fillRect(x, y, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    }
    // Markers and playhead lines.
    for (const m of song.markers) {
      ctx.fillStyle = 'rgba(143,184,255,0.25)';
      ctx.fillRect(Math.round(this.xOf(m.beat)), 0, 1, height);
    }
    ctx.fillStyle = s.recording ? '#ff5f56' : '#ff8a3d';
    ctx.fillRect(Math.round(this.xOf(s.playhead)), 0, 1.5, height);
  }

  private drawRegion(ctx: CanvasRenderingContext2D, i: number, t: Track, r: Region, color: string, w: number) {
    const rect = this.regionRect(i, r);
    if (rect.x > w || rect.x + rect.w < 0 || rect.y > this.lanes.clientHeight || rect.y + rect.h < 0) return;
    const selected = this.state.selectedRegions.has(r.id);
    const recording = this.state.recording && r.id === this.recorder.regionId;
    const base = recording ? '#ff5f56' : color;
    // Body: the first pass solid, repeats lighter.
    const passW = Math.min(r.loopLength, r.length) * this.zoom;
    ctx.save();
    roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 5);
    ctx.clip();
    ctx.fillStyle = withAlpha(base, selected ? 0.42 : 0.26);
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    for (let at = r.loopLength; at < r.length; at += r.loopLength) {
      const x = this.xOf(r.start + at);
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(x, rect.y, Math.min(passW, rect.x + rect.w - x), rect.h);
      ctx.fillStyle = withAlpha(base, 0.8);
      ctx.beginPath();
      ctx.arc(x, rect.y + 7, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = withAlpha(base, selected ? 0.85 : 0.6);
    ctx.fillRect(rect.x, rect.y, rect.w, 15);
    if (r.audio) { this.drawWave(ctx, r, rect, w, selected); this.drawFades(ctx, r, rect); }
    // Notes, scaled to the region's pitch range.
    const notes = regionNotesInSong(r);
    if (notes.length) {
      let lo = 127, hi = 0;
      for (const n of notes) { lo = Math.min(lo, n.note.pitch); hi = Math.max(hi, n.note.pitch); }
      lo -= 2; hi += 2;
      const top = rect.y + 18, span = rect.h - 22;
      ctx.fillStyle = selected ? '#ffffff' : withAlpha('#ffffff', 0.78);
      for (const n of notes) {
        const x0 = this.xOf(n.start), x1 = this.xOf(n.end);
        if (x1 < 0 || x0 > w) continue;
        const y = top + (1 - (n.note.pitch - lo) / Math.max(1, hi - lo)) * span;
        ctx.fillRect(x0, y - 1, Math.max(1.5, x1 - x0 - 0.5), 2.5);
      }
    }
    ctx.restore();
    // Name.
    ctx.font = '600 11px "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#0d0e10';
    const name = r.name || t.name;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w - 4, 15);
    ctx.clip();
    ctx.fillText(name, Math.max(rect.x, 0) + 5, rect.y + 8);
    ctx.restore();
    ctx.strokeStyle = selected ? '#ffffff' : withAlpha(base, 0.9);
    ctx.lineWidth = selected ? 1.5 : 1;
    roundRect(ctx, rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1, 5);
    ctx.stroke();
  }

  // An audio region's recording: min and max per pixel column.
  private drawWave(ctx: CanvasRenderingContext2D, r: Region, rect: { x: number; y: number; w: number; h: number }, w: number, selected: boolean) {
    const info = this.state.song.samples.find(s => s.id === r.audio!.sample);
    const top = rect.y + 17, span = rect.h - 19, mid = top + span / 2;
    const heard = heardAudio(this.state.song, r.audio!);
    if (!info || !heard || !samples.has(heard.file)) {
      ctx.fillStyle = 'rgba(255,255,255,0.4)';
      ctx.font = '11px "Segoe UI", sans-serif';
      ctx.fillText(!info || samples.missing.has(info.file) ? 'sample file missing' : 'loading…', Math.max(rect.x, 0) + 5, mid);
      return;
    }
    const framesPerBeat = sampleRate * 60 / this.state.song.tempo;
    const framesPerPx = framesPerBeat / this.zoom;
    const bucket = samples.bucketSize(framesPerPx);
    const peaks = samples.peaks(heard.file, framesPerPx)!;
    const gain = 10 ** (r.audio!.gainDb / 20);
    const from = Math.max(0, Math.floor(rect.x)), to = Math.min(w, Math.ceil(rect.x + rect.w));
    ctx.fillStyle = selected ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.7)';
    for (let px = from; px < to; px++) {
      const f0 = heard.from + (px - rect.x) * framesPerPx;
      const b0 = Math.floor(f0 / bucket), b1 = Math.max(b0 + 1, Math.floor((f0 + framesPerPx) / bucket));
      let lo = 0, hi = 0;
      for (let b = b0; b < b1 && b * 2 < peaks.length; b++) { if (peaks[b * 2] < lo) lo = peaks[b * 2]; if (peaks[b * 2 + 1] > hi) hi = peaks[b * 2 + 1]; }
      if (b0 * 2 >= peaks.length) break;
      const y0 = mid - Math.min(1, hi * gain) * span / 2, y1 = mid - Math.max(-1, lo * gain) * span / 2;
      ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
    }
  }

  // An audio region's fade handles: small squares at the top of the waveform, where each fade ends.
  private fadeHandles(r: Region, rect: { x: number; y: number; w: number; h: number }) {
    if (!r.audio || rect.w < 24 || rect.h < 30) return null;
    let fadeIn = rect.x + Math.max(4, (r.audio.fadeIn ?? 0) * this.zoom);
    let fadeOut = rect.x + rect.w - Math.max(4, (r.audio.fadeOut ?? 0) * this.zoom);
    // Fades that meet would hide one handle under the other: spread them apart.
    if (fadeOut - fadeIn < 8) { const c = (fadeIn + fadeOut) / 2; fadeIn = c - 4; fadeOut = c + 4; }
    return { y: rect.y + 17, fadeIn, fadeOut };
  }

  // Shading above each fade's equal-power curve, and the handles to drag.
  private drawFades(ctx: CanvasRenderingContext2D, r: Region, rect: { x: number; y: number; w: number; h: number }) {
    const handles = this.fadeHandles(r, rect);
    if (!handles) return;
    const top = rect.y + 15, bottom = rect.y + rect.h, span = bottom - top;
    const curve = (from: number, to: number, rising: boolean) => {
      if (to - from < 1) return;
      ctx.beginPath();
      ctx.moveTo(from, top);
      const steps = Math.max(4, Math.round(Math.abs(to - from) / 4));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const g = Math.sin((rising ? t : 1 - t) * Math.PI / 2);
        ctx.lineTo(from + (to - from) * t, bottom - g * span);
      }
      ctx.lineTo(to, top);
      ctx.closePath();
      ctx.fillStyle = 'rgba(0,0,0,0.38)';
      ctx.fill();
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const g = Math.sin((rising ? t : 1 - t) * Math.PI / 2);
        ctx[k ? 'lineTo' : 'moveTo'](from + (to - from) * t, bottom - g * span);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    const a = r.audio!;
    if (a.fadeIn) curve(rect.x, rect.x + a.fadeIn * this.zoom, true);
    if (a.fadeOut) curve(rect.x + rect.w - a.fadeOut * this.zoom, rect.x + rect.w, false);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(handles.fadeIn - 3, handles.y, 6, 6);
    ctx.fillRect(handles.fadeOut - 3, handles.y, 6, 6);
  }

  private hit(x: number, y: number): { track: Track; region: Region; part: 'body' | 'right' | 'loop' | 'left' | 'fadeIn' | 'fadeOut' } | null {
    const i = this.rowAt(y);
    const row = this.rows[i];
    if (row?.kind !== 'track') return null;
    const track = row.track;
    for (const r of [...track.regions].reverse()) {
      const rect = this.regionRect(i, r);
      if (x < rect.x - 2 || x > rect.x + rect.w + 2 || y < rect.y || y > rect.y + rect.h) continue;
      const handles = this.fadeHandles(r, rect);
      if (handles && y >= handles.y - 3 && y <= handles.y + 9) {
        const dIn = Math.abs(x - handles.fadeIn), dOut = Math.abs(x - handles.fadeOut);
        if (Math.min(dIn, dOut) <= 5) return { track, region: r, part: dIn <= dOut ? 'fadeIn' : 'fadeOut' };
      }
      const looped = r.length > r.loopLength + 1e-9;
      if (x > rect.x + rect.w - edge) return { track, region: r, part: y < rect.y + rect.h / 2 && !r.audio ? 'loop' : 'right' };
      if (x < rect.x + edge && !looped && rect.w > edge * 3) return { track, region: r, part: 'left' };
      return { track, region: r, part: 'body' };
    }
    return null;
  }

  private bindLanes() {
    const c = this.lanes;
    const pos = (e: PointerEvent | MouseEvent) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', e => {
      c.focus();
      if (e.button === 2) return;
      const { x, y } = pos(e);
      const s = this.state;
      const hit = this.hit(x, y);
      c.setPointerCapture(e.pointerId);
      if (!hit) {
        const track = s.song.tracks[this.trackAt(y)];
        if (track) s.selectTrack(track.id);
        const base = e.shiftKey ? new Set(s.selectedRegions) : new Set<number>();
        if (!e.shiftKey) { s.selectedRegions.clear(); s.notify('selection'); }
        this.drag = { kind: 'marquee', x0: x, y0: y, x1: x, y1: y, base };
        return;
      }
      s.selectTrack(hit.track.id);
      if (e.shiftKey) {
        if (s.selectedRegions.has(hit.region.id)) s.selectedRegions.delete(hit.region.id);
        else s.selectedRegions.add(hit.region.id);
      } else if (!s.selectedRegions.has(hit.region.id)) {
        s.selectedRegions = new Set([hit.region.id]);
      }
      if (s.song.view.editingRegion !== hit.region.id) s.history.setView({ editingRegion: hit.region.id });
      s.notify('selection');
      if (hit.part === 'body') {
        this.drag = { kind: 'move', ids: [...s.selectedRegions], anchor: hit.region.id, x0: x, y0: y, copy: e.altKey, moved: false };
        s.history.begin(e.altKey ? 'Copy region' : 'Move region');
      } else if (hit.part === 'fadeIn' || hit.part === 'fadeOut') {
        this.drag = { kind: 'fade', id: hit.region.id, side: hit.part };
        s.history.begin(hit.part === 'fadeIn' ? 'Fade in' : 'Fade out');
      } else {
        this.drag = { kind: 'resize', id: hit.region.id, side: hit.part, x0: x };
        s.history.begin(hit.part === 'loop' ? 'Loop region' : 'Resize region');
      }
    });
    const move = (e: PointerEvent) => {
      const { x, y } = pos(e);
      const d = this.drag;
      if (!d) {
        const hit = this.hit(x, y);
        c.style.cursor = !hit ? 'default' : hit.part === 'body' ? 'grab' : hit.part === 'loop' ? 'alias' : hit.part === 'left' || hit.part === 'right' ? 'ew-resize' : 'col-resize';
        return;
      }
      if (d.kind === 'marquee') { d.x1 = x; d.y1 = y; this.marquee(d); }
      else if (d.kind === 'move') this.moveRegions(d, x, y, e.shiftKey);
      else if (d.kind === 'resize') this.resizeRegion(d, x, e.shiftKey);
      else if (d.kind === 'fade') this.dragFade(d, x, e.shiftKey);
    };
    const drag = () => this.drag;
    const edge = new EdgeScroll({
      area: () => c.getBoundingClientRect(),
      // Up and down only when the drag can go to another track.
      get vertical() { const d = drag(); return d?.kind === 'move' || d?.kind === 'marquee'; },
      scrollBy: (dx, dy) => this.scrollPx(dx, dy),
      scrolled: (dx, dy, last) => { this.shiftDrag(dx, dy); move(last); },
    });
    c.addEventListener('pointermove', e => { move(e); if (this.drag) edge.track(e); });
    const up = () => {
      edge.stop();
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.kind === 'move' || d.kind === 'resize' || d.kind === 'fade') this.state.history.commit();
      this.draw();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('dblclick', e => {
      const { x, y } = pos(e);
      const s = this.state;
      const hit = this.hit(x, y);
      if (hit) { s.openEditor(hit.region.id); return; }
      const track = s.song.tracks[this.trackAt(y)];
      if (!track) return;
      const bar = s.barBeats;
      const start = Math.floor(this.beatOf(x) / bar) * bar;
      if (track.kind === 'audio') {
        void s.sampling.pick().then((list: File[]) => { if (list.length) void this.importAt(list, this.snap(this.beatOf(x)), track.id); });
        return;
      }
      const id = s.do({ type: 'addRegion', trackId: track.id, region: { start, length: bar } });
      if (id !== undefined) { s.selectedRegions = new Set([id]); s.openEditor(id); }
    });
    // Audio files dragged in from Explorer.
    c.parentElement!.addEventListener('dragover', e => {
      const types = e.dataTransfer?.types ?? [];
      if (!types.includes('Files') && !types.includes(sampleDragType) && !types.includes(sliceDragType)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    });
    c.parentElement!.addEventListener('drop', e => {
      // A sampler pad's slice.
      const slice = e.dataTransfer?.getData(sliceDragType);
      if (slice) {
        e.preventDefault();
        const { x, y } = pos(e);
        const { track, pad } = JSON.parse(slice) as { track: number; pad: number };
        const target = this.state.song.tracks[this.trackAt(y)];
        sliceToTimeline(this.state, track, pad, this.snap(this.beatOf(x)), target?.kind === 'audio' ? target.id : undefined);
        return;
      }
      // A sample dragged from the sample browser.
      const path = e.dataTransfer?.getData(sampleDragType);
      if (path) {
        e.preventDefault();
        const { x, y } = pos(e);
        const track = this.state.song.tracks[this.trackAt(y)];
        void this.state.sampleBrowser?.dropped(path, this.snap(this.beatOf(x)), track?.kind === 'audio' ? track.id : undefined);
        return;
      }
      const list = [...(e.dataTransfer?.files ?? [])];
      if (!list.length) return;
      e.preventDefault();
      const { x, y } = pos(e);
      const track = this.state.song.tracks[this.trackAt(y)];
      void this.importAt(list, this.snap(this.beatOf(x)), track?.kind === 'audio' ? track.id : undefined);
    });
    c.addEventListener('contextmenu', e => {
      e.preventDefault();
      const { x, y } = pos(e);
      const hit = this.hit(x, y);
      const s = this.state;
      if (hit && !s.selectedRegions.has(hit.region.id)) { s.selectedRegions = new Set([hit.region.id]); s.notify('selection'); }
      const any = s.selectedRegions.size > 0;
      contextMenu(e.clientX, e.clientY, [
        hit?.region.audio
          ? { label: 'Chop in a sampler', hint: '16 pads', action: () => void this.chopClip(hit.region) }
          : { label: 'Open in piano roll', disabled: !hit, action: () => hit && s.openEditor(hit.region.id) },
        { label: 'Rename region', disabled: !hit, action: () => hit && this.renameRegion(hit.region.id) },
        ...(hit?.region.audio ? [{ label: 'Remove fades', disabled: !hit.region.audio.fadeIn && !hit.region.audio.fadeOut,
          action: () => s.do({ type: 'updateRegion', id: hit.region.id, props: { audio: { fadeIn: 0, fadeOut: 0 } } }, 'Remove fades') }] : []),
        null,
        { label: 'Split at playhead', hint: 'Ctrl+T', disabled: !any, action: () => this.split() },
        { label: 'Duplicate', hint: 'Ctrl+D', disabled: !any, action: () => this.duplicate() },
        { label: 'Copy', hint: 'Ctrl+C', disabled: !any, action: () => this.copy() },
        { label: 'Paste at playhead', hint: 'Ctrl+V', disabled: !this.clipboard.length, action: () => this.paste() },
        null,
        { label: 'Delete', hint: 'Del', danger: true, disabled: !any, action: () => this.deleteSelected() },
      ]);
    });
  }

  // An audio region's stretch of recording, as a new sampler track chopped across 16 pads.
  private async chopClip(r: Region) {
    const s = this.state;
    const info = s.song.samples.find(x => x.id === r.audio?.sample);
    const part = r.audio && clipPart(s.song, r.audio, r.length);
    if (!info || !part) { s.toast('This clip’s audio is not loaded, so there is nothing to chop'); return; }
    try {
      const id = await s.sampling.useInSampler(part, r.name || info.name, info.source, null, 'chop');
      s.selectTrack(id);
      s.history.setView({ panel: 'sound' });
    } catch (err) {
      s.toast(`Could not chop: ${(err as Error).message}`);
    }
  }

  private marquee(d: Extract<Drag, { kind: 'marquee' }>) {
    const s = this.state;
    const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
    const picked = new Set(d.base);
    this.rows.forEach((row, i) => {
      if (row.kind !== 'track') return;
      for (const r of row.track.regions) {
        const rect = this.regionRect(i, r);
        if (rect.x < x1 && rect.x + rect.w > x0 && rect.y < y1 && rect.y + rect.h > y0) picked.add(r.id);
      }
    });
    s.selectedRegions = picked;
    s.notify('selection');
  }

  private moveRegions(d: Extract<Drag, { kind: 'move' }>, x: number, y: number, free: boolean) {
    const s = this.state;
    if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return;
    d.moved = true;
    const base = s.history.gestureBase;
    const anchor = findRegion(base, d.anchor)!.region;
    const raw = anchor.start + (x - d.x0) / this.zoom;
    const delta = (free ? Math.max(0, raw) : this.snap(raw)) - anchor.start;
    // Up and down in steps of shown tracks, so folder rows and folded tracks are skipped.
    const shown = rowsOf(base).flatMap(row => row.kind === 'track' ? [row.track.id] : []);
    const indexes = d.ids.map((id: number) => base.tracks.findIndex((t: Track) => t.regions.some(r => r.id === id)));
    const places = indexes.map(k => shown.indexOf(base.tracks[k].id));
    const anchorPlace = shown.indexOf(findRegion(base, d.anchor)!.track.id);
    const pointerRow = this.rows[this.rowAt(y)];
    if (pointerRow?.kind === 'track' && anchorPlace >= 0) d.dt = shown.indexOf(pointerRow.track.id) - anchorPlace;
    else if (this.rowAt(y) >= this.rows.length && anchorPlace >= 0) d.dt = shown.length - 1 - anchorPlace;
    const visible = places.filter(p => p >= 0);
    const dt = visible.length ? Math.max(-Math.min(...visible), Math.min(shown.length - 1 - Math.max(...visible), d.dt ?? 0)) : 0;
    const minStart = Math.min(...d.ids.map((id: number) => findRegion(base, id)!.region.start));
    const shift = Math.max(delta, -minStart);
    const cmds: Command[] = [];
    d.ids.forEach((id: number, k: number) => {
      const r = findRegion(base, id)!.region;
      // Recordings stay on audio tracks, and notes off them.
      const target = places[k] >= 0 ? findTrack(base, shown[places[k] + dt])! : base.tracks[indexes[k]];
      const trackId = !!r.audio === (target.kind === 'audio') ? target.id : base.tracks[indexes[k]].id;
      if (d.copy) cmds.push({ type: 'addRegion', trackId, region: { ...r, start: r.start + shift } });
      else cmds.push({ type: 'updateRegion', id, props: { start: r.start + shift, trackId } });
    });
    s.history.preview(cmds);
  }

  // Dragging a fade handle: the fade's length snaps to the grid (Shift for free), up to what the other fade leaves.
  private dragFade(d: Extract<Drag, { kind: 'fade' }>, x: number, free: boolean) {
    const s = this.state;
    const r = findRegion(s.history.gestureBase, d.id)?.region;
    if (!r?.audio) return;
    const raw = d.side === 'fadeIn' ? this.beatOf(x) - r.start : r.start + r.length - this.beatOf(x);
    const other = d.side === 'fadeIn' ? r.audio.fadeOut ?? 0 : r.audio.fadeIn ?? 0;
    const snapped = free ? raw : Math.round(raw / this.grid()) * this.grid();
    const length = Math.max(0, Math.min(r.length - other, snapped));
    s.history.preview([{ type: 'updateRegion', id: r.id, props: { audio: { [d.side]: length } } }]);
  }

  private resizeRegion(d: Extract<Drag, { kind: 'resize' }>, x: number, free: boolean) {
    const s = this.state;
    const base = s.history.gestureBase;
    const r = findRegion(base, d.id)!.region;
    const looped = r.length > r.loopLength + 1e-9;
    const min = Math.min(0.25, this.grid());
    if (d.side === 'left') {
      const raw = r.start + (x - d.x0) / this.zoom;
      let start = Math.min(r.start + r.length - min, free ? Math.max(0, raw) : this.snap(raw));
      if (r.audio) {
        // Trimming a recording's start: what it plays moves with the edge, back to the recording's own start at most.
        start = Math.max(start, r.start + clipBeatsAt(base, r.audio, 0));
        const shift = start - r.start;
        s.history.preview([{ type: 'updateRegion', id: r.id, props: { start, length: r.length - shift, audio: { offset: Math.max(0, clipSourceTime(base, r.audio, shift)) } } }]);
        return;
      }
      const shift = start - r.start;
      s.history.preview([
        { type: 'updateRegion', id: r.id, props: { start, length: r.length - shift, loopLength: r.loopLength - shift } },
        { type: 'updateNotes', regionId: r.id, changes: r.notes.map(n => ({ id: n.id, start: n.start - shift })) },
        ...(['sustain', 'bend', 'mod'] as const).map(kind => ({
          type: 'setControls' as const, regionId: r.id, kind, from: -Infinity, to: Infinity,
          points: r.controls.filter(c => c.kind === kind).map(c => ({ beat: c.beat - shift, value: c.value })),
        })),
      ]);
      return;
    }
    const rawEnd = r.start + r.length + (x - d.x0) / this.zoom;
    const end = Math.max(r.start + min, free ? rawEnd : this.snap(rawEnd));
    const length = end - r.start;
    // Pulling the top half loops the content; the bottom half resizes it.
    const loopLength = d.side === 'loop' || looped ? r.loopLength : length;
    s.history.preview([{ type: 'updateRegion', id: r.id, props: { length, loopLength } }]);
  }

  private wheel(e: WheelEvent) {
    const s = this.state;
    const inLanes = this.lanes.contains(e.target as Node) || this.ruler.contains(e.target as Node);
    if (e.ctrlKey && inLanes) {
      e.preventDefault();
      const r = this.lanes.getBoundingClientRect();
      const x = e.clientX - r.left;
      const at = this.beatOf(x);
      const zoom = Math.min(400, Math.max(3, this.zoom * Math.exp(-e.deltaY * 0.0025)));
      s.history.setView({ zoom, scrollBeat: Math.max(0, at - x / zoom) });
      return;
    }
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    const dy = e.shiftKey ? 0 : e.deltaY;
    if (dx) {
      e.preventDefault();
      s.history.setView({ scrollBeat: Math.max(0, this.scrollBeat + dx / this.zoom) });
    }
    if (dy) {
      const max = Math.max(0, this.contentHeight - this.lanes.clientHeight + 20);
      const next = Math.max(0, Math.min(max, this.scrollY + dy));
      if (next !== this.scrollY) {
        e.preventDefault();
        this.scrollY = next;
        this.headers.style.transform = `translateY(${-next}px)`;
        this.draw();
      }
    }
  }

  // ---- commands on the selection ---------------------------------------------
  deleteSelected() {
    const s = this.state;
    if (!s.selectedRegions.size) return;
    s.do({ type: 'removeRegions', ids: [...s.selectedRegions] });
    s.selectedRegions.clear();
    s.notify('selection');
  }

  split() {
    const s = this.state;
    const at = s.playhead;
    let ids = [...s.selectedRegions];
    if (!ids.length) {
      const t = s.selectedTrack;
      ids = t ? t.regions.filter(r => r.start < at && r.start + r.length > at).map(r => r.id) : [];
    }
    s.history.begin('Split region');
    for (const id of ids) s.history.do({ type: 'splitRegion', id, beat: at });
    s.history.commit();
  }

  duplicate() {
    const s = this.state;
    const regions = [...s.selectedRegions].map(id => findRegion(s.song, id)).filter(Boolean) as { track: Track; region: Region }[];
    if (!regions.length) return;
    const end = Math.max(...regions.map(x => x.region.start + x.region.length));
    const start = Math.min(...regions.map(x => x.region.start));
    const bar = s.barBeats;
    const shift = Math.ceil((end - start) / bar - 1e-9) * bar;
    s.history.begin('Duplicate');
    const made: number[] = [];
    for (const { track, region } of regions) {
      const id = s.history.do({ type: 'addRegion', trackId: track.id, region: { ...region, start: region.start + shift } });
      if (id !== undefined) made.push(id);
    }
    s.history.commit();
    s.selectedRegions = new Set(made);
    s.notify('selection');
  }

  copy() {
    const s = this.state;
    const found = [...s.selectedRegions].map(id => findRegion(s.song, id)).filter(Boolean) as { track: Track; region: Region }[];
    if (!found.length) return;
    const first = Math.min(...found.map(f => s.song.tracks.indexOf(f.track)));
    const start = Math.min(...found.map(f => f.region.start));
    this.clipboard = found.map(f => ({ trackOffset: s.song.tracks.indexOf(f.track) - first, region: { ...f.region, start: f.region.start - start } }));
  }

  paste() {
    const s = this.state;
    if (!this.clipboard.length || !s.song.tracks.length) return;
    const base = Math.max(0, s.song.tracks.indexOf(s.selectedTrack!));
    s.history.begin('Paste');
    const made: number[] = [];
    for (const c of this.clipboard) {
      const track = s.song.tracks[Math.min(s.song.tracks.length - 1, base + c.trackOffset)];
      const id = s.history.do({ type: 'addRegion', trackId: track.id, region: { ...c.region, start: s.playhead + c.region.start } });
      if (id !== undefined) made.push(id);
    }
    s.history.commit();
    s.selectedRegions = new Set(made);
    s.notify('selection');
  }

  selectAll() {
    const s = this.state;
    s.selectedRegions = new Set(s.song.tracks.flatMap(t => t.regions.map(r => r.id)));
    s.notify('selection');
  }

  renameRegion(id: number) {
    const s = this.state;
    const found = findRegion(s.song, id);
    if (!found) return;
    const i = this.rowOfTrack(found.track.id);
    if (i < 0) return;
    const rect = this.regionRect(i, found.region);
    const box = this.lanes.getBoundingClientRect();
    editInPlace(new DOMRect(box.left + Math.max(0, rect.x), box.top + rect.y, Math.max(140, Math.min(rect.w, 260)), 20),
      found.region.name || found.track.name, text => {
        if (text !== null) s.do({ type: 'updateRegion', id, props: { name: text.trim() } });
      });
  }

  keydown(e: KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Delete' || e.key === 'Backspace') { this.deleteSelected(); return true; }
    if (ctrl && e.code === 'KeyT') { this.split(); return true; }
    if (ctrl && e.code === 'KeyD') { this.duplicate(); return true; }
    if (ctrl && e.code === 'KeyC') { this.copy(); return true; }
    if (ctrl && e.code === 'KeyX') { this.copy(); this.deleteSelected(); return true; }
    if (ctrl && e.code === 'KeyV') { this.paste(); return true; }
    if (ctrl && e.code === 'KeyA') { this.selectAll(); return true; }
    return false;
  }
}

// One row of the track list.
class TrackHeader {
  readonly element: HTMLElement;
  private state: AppState;
  private id: number;
  private name: HTMLElement;
  private sound: HTMLElement;
  private mute: HTMLButtonElement;
  private solo: HTMLButtonElement;
  private volume: HTMLInputElement;
  private pan: HTMLInputElement;
  private level: HTMLElement;
  private stripe: HTMLElement;

  constructor(state: AppState, id: number, menu: () => void) {
    this.state = state;
    this.id = id;
    this.stripe = h('div.stripe');
    this.name = h('div.track-name', { title: 'Double-click to rename' });
    this.sound = h('button.track-sound', { title: 'Choose this track’s sound in the library' });
    this.mute = h('button.ms', { title: 'Mute', 'aria-label': 'Mute' }, 'M') as HTMLButtonElement;
    this.solo = h('button.ms', { title: 'Solo', 'aria-label': 'Solo' }, 'S') as HTMLButtonElement;
    this.volume = h('input.track-volume', { type: 'range', min: '-40', max: '6', step: '0.5', 'aria-label': 'Volume' }) as HTMLInputElement;
    this.pan = h('input.track-pan', { type: 'range', min: '-1', max: '1', step: '0.02', 'aria-label': 'Pan' }) as HTMLInputElement;
    this.level = h('div.track-level-fill');
    const more = h('button.track-more', { 'aria-label': 'Track menu', title: 'Track menu' }, '⋯');
    this.element = h('div.track-header', {},
      this.stripe,
      h('div.track-main', {},
        h('div.track-top', {}, this.name, this.mute, this.solo, more),
        h('div.track-mid', {}, this.sound),
        h('div.track-bottom', {}, this.volume, this.pan)),
      h('div.track-level', {}, this.level));

    this.element.addEventListener('pointerdown', () => state.selectTrack(id));
    this.element.addEventListener('contextmenu', e => { e.preventDefault(); menu(); });
    more.addEventListener('click', e => { e.stopPropagation(); menu(); });
    this.name.addEventListener('dblclick', () => this.rename());
    this.sound.addEventListener('click', () => {
      state.selectTrack(id);
      if (this.track()?.kind !== 'instrument') state.history.setView({ panel: 'sound' });
      else state.showLibrary();
    });
    this.mute.addEventListener('click', () => {
      const t = this.track();
      if (t) state.do({ type: 'updateTrack', id, props: { mute: !t.mute } }, t.mute ? 'Unmute' : 'Mute');
    });
    this.solo.addEventListener('click', () => {
      const t = this.track();
      if (t) state.do({ type: 'updateTrack', id, props: { solo: !t.solo } }, t.solo ? 'Unsolo' : 'Solo');
    });
    this.volume.addEventListener('input', () => state.do({ type: 'updateTrack', id, props: { volumeDb: Number(this.volume.value) } }, 'Volume', `volume:${id}`));
    this.volume.addEventListener('dblclick', () => state.do({ type: 'updateTrack', id, props: { volumeDb: 0 } }, 'Volume'));
    this.pan.addEventListener('input', () => state.do({ type: 'updateTrack', id, props: { pan: Number(this.pan.value) } }, 'Pan', `pan:${id}`));
    this.pan.addEventListener('dblclick', () => state.do({ type: 'updateTrack', id, props: { pan: 0 } }, 'Pan'));
  }

  private track() { return this.state.song.tracks.find(t => t.id === this.id); }

  update(t: Track, _index: number, selected: boolean, inFolder = false) {
    this.element.classList.toggle('selected', selected);
    this.element.classList.toggle('in-folder', inFolder);
    this.element.classList.toggle('muted', t.mute);
    this.stripe.style.background = trackColors[t.id % trackColors.length];
    if (this.name.textContent !== t.name) this.name.textContent = t.name;
    const sample = t.sampler && this.state.song.samples.find(x => x.id === t.sampler!.sample);
    const kit = t.kind === 'sampler' ? kitName(this.state.song, t) : null;
    const soundText = kit ? `Kit · ${kit}` : t.kind === 'sampler' ? `${t.sampler?.mode === 'classic' ? 'Sampler' : 'Chop'} · ${sample?.name ?? (t.sampler?.slices.some(x => x.sample !== undefined) ? 'a sample per pad' : 'no sample')}`
      : t.kind === 'audio' ? `Audio · ${t.regions.length} clip${t.regions.length === 1 ? '' : 's'}`
      : t.kind === 'bus' ? busText(this.state.song, t)
      : t.sound.engine === 'clean' ? `${t.sound.name} · Clean` : t.sound.name;
    if (this.sound.textContent !== soundText) this.sound.textContent = soundText;
    this.mute.setAttribute('aria-pressed', String(t.mute));
    this.solo.setAttribute('aria-pressed', String(t.solo));
    this.element.classList.toggle('bus', t.kind === 'bus');
    this.sound.title = t.kind === 'bus' ? 'Show what plays into this bus' : t.kind === 'drums' ? 'Edit the drum kit' : t.kind === 'sampler' ? 'Open the sampler' : t.kind === 'audio' ? 'Show the clip and recording controls' : 'Choose this track’s sound in the library';
    // Automated: the slider shows the lane's value at the playhead, and the lane is where to change it.
    const volAuto = t.automation.some(l => l.param === 'volume' && l.on && l.points.length);
    const panAuto = t.automation.some(l => l.param === 'pan' && l.on && l.points.length);
    const vol = liveValue(this.state, t, 'volume'), pan = liveValue(this.state, t, 'pan');
    if (document.activeElement !== this.volume) this.volume.value = String(Math.max(-40, vol));
    this.volume.disabled = volAuto;
    this.volume.title = volAuto ? 'Volume is automated: edit it in the Automation tab'
      : `Volume ${vol > 0 ? '+' : ''}${vol.toFixed(1)} dB (double-click: 0 dB)`;
    if (document.activeElement !== this.pan) this.pan.value = String(pan);
    this.pan.disabled = panAuto;
    this.pan.title = panAuto ? 'Pan is automated: edit it in the Automation tab'
      : pan === 0 ? 'Pan centre' : `Pan ${Math.round(Math.abs(pan) * 100)}% ${pan < 0 ? 'left' : 'right'}`;
  }

  meter(peak: number) {
    const db = 20 * Math.log10(Math.max(peak, 1e-5));
    this.level.style.height = `${Math.max(0, Math.min(100, (db + 48) / 48 * 100))}%`;
    this.level.classList.toggle('hot', peak > 0.9);
  }

  rename() {
    const t = this.track();
    if (!t) return;
    editInPlace(this.name, t.name, text => {
      if (text !== null && text.trim()) this.state.do({ type: 'updateTrack', id: this.id, props: { name: text.trim() } }, 'Rename track');
    });
  }
}

// A folder's header row: fold it, rename it, and mute or solo all its tracks at once.
class FolderHeader {
  readonly element: HTMLElement;
  private state: AppState;
  private id: number;
  private name: HTMLElement;
  private info: HTMLElement;
  private fold: HTMLButtonElement;
  private mute: HTMLButtonElement;
  private solo: HTMLButtonElement;

  constructor(state: AppState, id: number, menu: () => void) {
    this.state = state;
    this.id = id;
    this.fold = h('button.folder-fold', { 'aria-label': 'Fold' }) as HTMLButtonElement;
    this.name = h('div.track-name', { title: 'Double-click to rename' });
    this.info = h('div.folder-info');
    this.mute = h('button.ms', { title: 'Mute', 'aria-label': 'Mute every track in the folder' }, 'M') as HTMLButtonElement;
    this.solo = h('button.ms', { title: 'Solo', 'aria-label': 'Solo every track in the folder' }, 'S') as HTMLButtonElement;
    const more = h('button.track-more', { 'aria-label': 'Folder menu', title: 'Folder menu' }, '⋯');
    this.element = h('div.track-header.folder-header', {},
      h('div.stripe'),
      h('div.track-main', {},
        h('div.track-top', {}, this.fold, this.name, this.mute, this.solo, more),
        this.info),
      h('div'));
    this.element.addEventListener('contextmenu', e => { e.preventDefault(); menu(); });
    this.element.addEventListener('dblclick', e => { if (e.target === this.name) this.rename(); });
    more.addEventListener('click', e => { e.stopPropagation(); menu(); });
    this.fold.addEventListener('click', () => {
      const folded = state.song.view.folded;
      state.history.setView({ folded: folded.includes(id) ? folded.filter(x => x !== id) : [...folded, id] });
    });
    this.mute.addEventListener('click', () => this.setAll('mute'));
    this.solo.addEventListener('click', () => this.setAll('solo'));
  }

  private tracks() { return folderTracks(this.state.song, this.id); }

  // On for all of them unless all are on already.
  private setAll(what: 'mute' | 'solo') {
    const tracks = this.tracks();
    const on = !tracks.every(t => t[what]);
    const s = this.state;
    s.history.begin(on ? (what === 'mute' ? 'Mute folder' : 'Solo folder') : (what === 'mute' ? 'Unmute folder' : 'Unsolo folder'));
    for (const t of tracks) if (t[what] !== on) s.do({ type: 'updateTrack', id: t.id, props: { [what]: on } });
    s.history.commit();
  }

  update(f: Folder, tracks: Track[], folded: boolean) {
    if (this.name.textContent !== f.name) this.name.textContent = f.name;
    this.fold.textContent = folded ? '▸' : '▾';
    this.fold.title = folded ? 'Show the folder’s tracks' : 'Fold the folder’s tracks away';
    this.fold.setAttribute('aria-expanded', String(!folded));
    const names = tracks.map(t => t.name).join(', ');
    const text = `${tracks.length} track${tracks.length === 1 ? '' : 's'} · ${names}`;
    if (this.info.textContent !== text) { this.info.textContent = text; this.info.title = names; }
    const allMuted = tracks.every(t => t.mute), allSolo = tracks.every(t => t.solo);
    this.mute.setAttribute('aria-pressed', String(allMuted));
    this.solo.setAttribute('aria-pressed', String(allSolo));
    this.element.classList.toggle('muted', allMuted);
  }

  rename() {
    const f = this.state.song.folders.find(x => x.id === this.id);
    if (!f) return;
    editInPlace(this.name, f.name, text => {
      if (text !== null && text.trim()) this.state.do({ type: 'updateFolder', id: this.id, name: text.trim() });
    });
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), Math.max(0, hgt), Math.min(r, w / 2, hgt / 2));
}

function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

// A bus's line in its header: what plays into it.
function busText(song: Song, bus: Track): string {
  const into = song.tracks.filter(t => t.output === bus.id).length;
  const sends = song.tracks.filter(t => t.sends?.some(x => x.to === bus.id)).length;
  const parts = [into ? `${into} in` : '', sends ? `${sends} send${sends === 1 ? '' : 's'}` : ''].filter(Boolean);
  return `Bus · ${parts.length ? parts.join(', ') : 'nothing in yet'}`;
}
