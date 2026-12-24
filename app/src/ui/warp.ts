// Time-stretching an audio clip: following the song's tempo, and the warp strip
// in the Audio panel, where warp markers pin points of the recording to beats.
//
// The strip shows the clip as it plays, on the song's beat grid, with the
// recording's hits as ticks along the top. Double-click to pin a point
// (the first pin also pins the clip's start); drag a pin to move that point of
// the recording to another beat (snapping to 16ths; Shift for free);
// double-click or right-click a pin to remove it.
import { h } from '../dom';
import { context2d, contextMenu, fitCanvas } from './inline';
import { samples, sampleRate } from '../audio/samples.ts';
import { guessTempo, onsets } from '../audio/sampletools.ts';
import { heardAudio, warps } from '../audio/warp.ts';
import { barsBetween, secondsBetween, tempoAt } from '../song/tempo.ts';
import { clipBeatsAt, clipSourceTime, clipTimeToBeat, isStretched, type AudioClip, type Region, type Song, type WarpMarker } from '../song/model.ts';
import type { AppState } from './state';

// The clip with new timing, and the length that keeps it ending at the same point of the recording.
function retimed(song: Song, r: Region, audio: Partial<AudioClip>): { length: number; audio: Partial<AudioClip> } {
  const old = r.audio!;
  const end = clipSourceTime(song, old, r.length, r.start);
  const next: AudioClip = { ...old, ...audio };
  const length = Math.max(1 / 16, clipBeatsAt(song, next, end, r.start));
  return { length, audio };
}

export function recordingOf(song: Song, r: Region) {
  const info = song.samples.find(s => s.id === r.audio?.sample);
  return info ? { info, audio: samples.get(info.file) } : null;
}

// Follow tempo on: the clip's own tempo is guessed (from its hits, or its
// length as whole bars) so it keeps its place in the song as the tempo changes.
export function followTempo(st: AppState, r: Region, on: boolean) {
  if (!r.audio) return;
  if (on === isStretched(r.audio)) return;
  if (on) {
    const rec = recordingOf(st.song, r);
    const from = Math.round(r.audio.offset * sampleRate);
    const to = rec?.audio ? Math.min(rec.audio.frames, from + Math.round(secondsBetween(st.song, r.start, r.start + r.length) * sampleRate)) : 0;
    const bpm = (rec?.audio && to - from > sampleRate ? guessTempo(rec.audio, from, to) : null) ?? tempoAt(st.song, r.start);
    const t = retimed(st.song, r, { bpm, warp: undefined });
    st.do({ type: 'updateRegion', id: r.id, props: { length: t.length, audio: t.audio } }, 'Follow tempo');
  } else {
    const t = retimed(st.song, r, { bpm: undefined, warp: undefined });
    st.do({ type: 'updateRegion', id: r.id, props: { length: t.length, audio: t.audio } }, 'Keep its own speed');
  }
}

// The clip's own tempo corrected: it plays the same stretch of recording.
export function setClipBpm(st: AppState, r: Region, bpm: number) {
  if (!r.audio || !(bpm >= 20 && bpm <= 400)) return;
  const t = retimed(st.song, r, { bpm, warp: undefined });
  st.do({ type: 'updateRegion', id: r.id, props: { length: t.length, audio: t.audio } }, 'Clip tempo');
}

const hitCache = new Map<string, number[]>();
// The recording's hits, in seconds.
export function hitsOf(file: string): number[] {
  let list = hitCache.get(file);
  if (!list) {
    const a = samples.get(file);
    if (!a) return [];
    list = onsets(a).map(o => o.seconds);
    hitCache.set(file, list);
  }
  return list;
}

// Each hit in the clip pinned to its nearest 16th, which tightens a loosely
// played part onto the grid.
export function lineUpHits(st: AppState, r: Region) {
  const rec = recordingOf(st.song, r);
  if (!r.audio || !rec?.audio) return;
  let audio = r.audio;
  if (!isStretched(audio)) audio = { ...audio, bpm: tempoAt(st.song, r.start) };
  const end = clipSourceTime(st.song, audio, r.length, r.start);
  const startBeat = clipTimeToBeat(audio, audio.offset);
  const markers: WarpMarker[] = [{ time: audio.offset, beat: startBeat }];
  for (const t of hitsOf(rec.info.file)) {
    if (t <= audio.offset + 0.01 || t >= end) continue;
    const songBeat = r.start + clipBeatsAt(st.song, audio, t, r.start);
    const beat = Math.round(songBeat * 4) / 4 - r.start + startBeat;
    const last = markers[markers.length - 1];
    if (beat > last.beat + 1e-6 && t > last.time) markers.push({ time: t, beat });
  }
  st.do({ type: 'updateRegion', id: r.id, props: { audio: { bpm: audio.bpm, warp: markers } } }, 'Line up hits');
}

export class WarpStrip {
  readonly element: HTMLElement;
  private canvas = h('canvas.warp-canvas') as HTMLCanvasElement;
  private state: AppState;
  private getClip: () => Region | null;
  readonly redraw: () => void;
  private hover = -1;
  private dragging = false;
  private readonly pad = 8;

  constructor(state: AppState, getClip: () => Region | null) {
    this.state = state;
    this.getClip = getClip;
    this.element = h('div.warp-strip', {}, this.canvas);
    this.canvas.title = 'Double-click to pin this point of the recording to its beat; drag a pin to move it (Shift: off the grid); double-click or right-click a pin to remove it';
    this.redraw = fitCanvas(this.canvas, () => this.draw());
    this.canvas.addEventListener('mousedown', e => this.down(e));
    this.canvas.addEventListener('mousemove', e => { if (!this.dragging) { const m = this.markerAt(e.offsetX); if (m !== this.hover) { this.hover = m; this.draw(); } } });
    this.canvas.addEventListener('mouseleave', () => { if (!this.dragging && this.hover >= 0) { this.hover = -1; this.draw(); } });
    this.canvas.addEventListener('dblclick', e => this.doubleClick(e));
    this.canvas.addEventListener('contextmenu', e => this.menu(e));
  }

  private get width() { return this.canvas.clientWidth; }
  private xOf(beats: number, r: Region) { return this.pad + beats / r.length * (this.width - 2 * this.pad); }
  private beatsAt(x: number, r: Region) { return (x - this.pad) / (this.width - 2 * this.pad) * r.length; }

  // Where each warp marker sits, in beats into the region.
  private markerBeats(r: Region): number[] {
    const c = r.audio!;
    if (!isStretched(c)) return [];
    const at = clipTimeToBeat(c, c.offset);
    return (c.warp ?? []).map(m => m.beat - at);
  }
  private markerAt(x: number): number {
    const r = this.getClip();
    if (!r?.audio) return -1;
    let best = -1, bestD = 6;
    this.markerBeats(r).forEach((b, i) => { const d = Math.abs(this.xOf(b, r) - x); if (d < bestD) { bestD = d; best = i; } });
    return best;
  }

  private down(e: MouseEvent) {
    const r = this.getClip();
    if (e.button !== 0 || !r?.audio) return;
    const i = this.markerAt(e.offsetX);
    if (i < 0) return;
    e.preventDefault();
    const st = this.state;
    st.history.begin('Move warp marker');
    this.dragging = true;
    const move = (ev: MouseEvent) => {
      const base = st.history.gestureBase;
      const now = base.tracks.flatMap(t => t.regions).find(x => x.id === r.id);
      if (!now?.audio?.warp) return;
      const c = now.audio;
      const rect = this.canvas.getBoundingClientRect();
      let beats = this.beatsAt(ev.clientX - rect.left, now);
      if (!ev.shiftKey) beats = Math.round((now.start + beats) * 4) / 4 - now.start;
      const list = c.warp!.map(m => ({ ...m }));
      const startBeat = clipTimeToBeat(c, c.offset);
      const lo = i > 0 ? list[i - 1].beat + 1 / 32 : -Infinity, hi = i + 1 < list.length ? list[i + 1].beat - 1 / 32 : Infinity;
      list[i].beat = Math.min(hi, Math.max(lo, beats + startBeat));
      st.history.preview([{ type: 'updateRegion', id: now.id, props: { audio: { warp: list } } }]);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.dragging = false;
      st.history.commit();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  private doubleClick(e: MouseEvent) {
    const r = this.getClip();
    if (!r?.audio) return;
    const st = this.state;
    const i = this.markerAt(e.offsetX);
    if (i >= 0) { this.remove(r, i); return; }
    let c = r.audio;
    if (!isStretched(c)) c = { ...c, bpm: tempoAt(st.song, r.start) };
    const beats = this.beatsAt(e.offsetX, r);
    const time = clipSourceTime(st.song, c, beats, r.start);
    const startBeat = clipTimeToBeat(c, c.offset);
    const list = [...(c.warp ?? [])];
    if (!list.length) list.push({ time: c.offset, beat: startBeat });
    list.push({ time, beat: startBeat + beats });
    list.sort((a, b) => a.time - b.time);
    st.do({ type: 'updateRegion', id: r.id, props: { audio: { bpm: c.bpm, warp: list } } }, 'Add warp marker');
  }

  private remove(r: Region, i: number) {
    const list = (r.audio!.warp ?? []).filter((_, j) => j !== i);
    this.hover = -1;
    this.state.do({ type: 'updateRegion', id: r.id, props: { audio: { warp: list } } }, 'Remove warp marker');
  }

  private menu(e: MouseEvent) {
    e.preventDefault();
    const r = this.getClip();
    if (!r?.audio) return;
    const i = this.markerAt(e.offsetX);
    const st = this.state;
    contextMenu(e.clientX, e.clientY, [
      i >= 0 ? { label: 'Remove this marker', action: () => this.remove(r, i) } : null,
      { label: 'Line up hits on 16ths', action: () => lineUpHits(st, r), hint: 'Pins every hit to its nearest 16th' },
      { label: 'Remove all markers', disabled: !r.audio.warp?.length, action: () => st.do({ type: 'updateRegion', id: r.id, props: { audio: { warp: [] } } }, 'Remove warp markers') },
    ]);
  }

  draw() {
    const { ctx, w, h: hgt } = context2d(this.canvas);
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = '#16181c';
    ctx.fillRect(0, 0, w, hgt);
    const r = this.getClip();
    if (!r?.audio || r.length <= 0) return;
    const song = this.state.song;
    const c = r.audio;
    // Beat grid: bars brighter, 16ths when there is room.
    const pxPerBeat = (w - 2 * this.pad) / r.length;
    for (const bar of barsBetween(song, r.start, r.start + r.length + 1e-9)) {
      const step = pxPerBeat > 60 ? 0.25 : pxPerBeat > 14 ? 1 : bar.length;
      for (let at = 0; at < bar.length - 1e-9; at += step) {
        const b = bar.start + at - r.start;
        if (b < -1e-9 || b > r.length + 1e-9) continue;
        ctx.fillStyle = !at ? 'rgba(255,255,255,0.22)' : Math.abs(at - Math.round(at)) < 1e-6 ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.04)';
        ctx.fillRect(Math.round(this.xOf(b, r)) + 0.5, 0, 1, hgt);
      }
    }
    // The clip as it plays.
    const heard = heardAudio(song, c, r);
    const mid = hgt / 2 + 4, span = hgt - 18;
    if (heard && samples.has(heard.file)) {
      // Through a tempo change the recording takes up more or less room from one pixel to the next.
      const uneven = !!song.tempoMap?.length;
      const frameAt = (px: number) => heard.from + secondsBetween(song, r.start, r.start + Math.max(0, px - this.pad) / pxPerBeat) * sampleRate;
      const framesPerPx = Math.max(1e-6, (frameAt(w - this.pad) - heard.from) / (w - 2 * this.pad));
      const bucket = samples.bucketSize(framesPerPx);
      const peaks = samples.peaks(heard.file, framesPerPx)!;
      const gain = 10 ** (c.gainDb / 20);
      ctx.fillStyle = heard.pending ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.75)';
      for (let px = Math.floor(this.pad); px < w - this.pad; px++) {
        const f0 = uneven ? frameAt(px) : heard.from + (px - this.pad) * framesPerPx;
        const b0 = Math.floor(f0 / bucket), b1 = Math.max(b0 + 1, Math.floor((uneven ? frameAt(px + 1) : f0 + framesPerPx) / bucket));
        if (b0 < 0) continue;
        if (b0 * 2 >= peaks.length) break;
        let lo = 0, hi = 0;
        for (let b = b0; b < b1 && b * 2 < peaks.length; b++) { if (peaks[b * 2] < lo) lo = peaks[b * 2]; if (peaks[b * 2 + 1] > hi) hi = peaks[b * 2 + 1]; }
        const y0 = mid - Math.min(1, hi * gain) * span / 2, y1 = mid - Math.max(-1, lo * gain) * span / 2;
        ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
      }
    }
    // Hits along the top.
    const rec = recordingOf(song, r);
    if (rec?.audio) {
      ctx.fillStyle = 'rgba(120, 200, 255, 0.7)';
      for (const t of hitsOf(rec.info.file)) {
        const b = clipBeatsAt(song, c, t, r.start);
        if (b < 0 || b > r.length) continue;
        ctx.fillRect(Math.round(this.xOf(b, r)), 0, 1, 5);
      }
    }
    // Warp markers.
    this.markerBeats(r).forEach((b, i) => {
      if (b < -1e-6 || b > r.length + 1e-6) return;
      const x = Math.round(this.xOf(b, r)) + 0.5;
      ctx.fillStyle = i === this.hover ? '#ffd2b0' : '#ff8a3d';
      ctx.fillRect(x - 0.5, 6, 1.5, hgt - 6);
      ctx.beginPath();
      ctx.moveTo(x - 5, 6); ctx.lineTo(x + 5, 6); ctx.lineTo(x, 12); ctx.closePath();
      ctx.fill();
    });
    ctx.font = '11px "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    const note = heard?.pending || warps.busy && isStretched(c) ? 'stretching…'
      : !isStretched(c) ? 'plays at its own speed · double-click to pin a beat' : '';
    if (note) ctx.fillText(note, this.pad + 2, hgt - 5);
  }
}
