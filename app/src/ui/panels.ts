// The bottom panels other than the piano roll: the keyboard with its playing
// controls, and the selected track's sound.
import { h } from '../dom';
import { Piano, noteName } from '../piano';
import { type Track } from '../song/model.ts';
import { contextMenu, editInPlace, promptDialog } from './inline';
import { liveSetting, moveSetting, settingMenu } from './moving';
import { VoiceEditor, openSyx, saveBank, saveVoice } from './voice';
import { RackEditor } from './rack';
import { saveRack } from '../library';
import type { Meter } from '../engine';
import type { Notes } from '../notes';
import type { AppState } from './state';

const saved = {
  get: <T>(key: string, fallback: T): T => {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v) as T; } catch { return fallback; }
  },
  set: (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value)),
};

export class KeyboardPanel {
  readonly element: HTMLElement;
  readonly piano: Piano;
  velocity = saved.get('velocity', 100);
  sustainDown = false;
  private state: AppState;
  private notes: Notes;
  private octaveText: HTMLElement;
  private velocityInput: HTMLInputElement;
  private velocityText: HTMLElement;
  private sustainButton: HTMLElement;
  private monoButton: HTMLElement;
  private glideInput: HTMLInputElement;
  private bendRange: HTMLSelectElement;
  bend: HTMLInputElement;
  mod: HTMLInputElement;
  onPanic: () => void = () => {};

  constructor(state: AppState, notes: Notes) {
    this.state = state;
    this.notes = notes;
    this.piano = new Piano({ low: 36, high: 96, notes, getVelocity: () => this.velocity });
    notes.onChange = (n, down) => this.piano.setDown(n, down);
    this.piano.shiftTyping(saved.get('octave', 4) - 4);

    this.octaveText = h('output.value');
    this.velocityInput = h('input', { type: 'range', min: '1', max: '127', value: String(this.velocity), 'aria-label': 'Velocity' }) as HTMLInputElement;
    this.velocityText = h('output.value', {}, String(this.velocity));
    this.velocityInput.addEventListener('input', () => this.setVelocity(Number(this.velocityInput.value)));
    this.sustainButton = h('button.toggle', { 'aria-pressed': 'false' }, 'Sustain');
    this.sustainButton.addEventListener('click', () => this.setSustain(!this.sustainDown));

    // Track settings: saved with the song, undoable.
    const track = () => state.selectedTrack;
    this.monoButton = h('button.toggle', { 'aria-pressed': 'false', title: 'One note at a time, sliding between held notes' }, 'Mono');
    this.monoButton.addEventListener('click', () => {
      const t = track();
      if (!t) return;
      notes.releaseAll();
      state.do({ type: 'updateTrack', id: t.id, props: { mono: !t.mono } }, t.mono ? 'Poly' : 'Mono');
    });
    this.glideInput = h('input', { type: 'range', min: '0', max: '99', value: '0', 'aria-label': 'Glide' }) as HTMLInputElement;
    let glideGesture = 0;
    this.glideInput.addEventListener('pointerdown', () => { glideGesture = Math.random(); });
    this.glideInput.addEventListener('input', () => { const t = track(); if (t) moveSetting(state, t.id, 'glide', Number(this.glideInput.value), glideGesture); });
    this.glideInput.addEventListener('contextmenu', e => { const t = track(); if (t) { e.preventDefault(); contextMenu(e.clientX, e.clientY, settingMenu(state, t.id, 'glide')); } });
    this.bendRange = h('select', { 'aria-label': 'Pitch bend range' },
      ...[1, 2, 3, 5, 7, 12, 24].map(n => h('option', { value: String(n) }, `±${n}`))) as HTMLSelectElement;
    this.bendRange.addEventListener('change', () => {
      const t = track();
      if (t) state.do({ type: 'updateTrack', id: t.id, props: { bendRange: Number(this.bendRange.value) } }, 'Bend range');
    });
    const panic = h('button.quiet', { title: 'Silence every note now (Esc)' }, 'Stop all sound');
    panic.addEventListener('click', () => this.onPanic());

    this.bend = h('input.wheel', { type: 'range', min: '-8192', max: '8191', value: '0', 'aria-label': 'Pitch bend' }) as HTMLInputElement;
    this.bend.addEventListener('input', () => notes.control('bend', Number(this.bend.value)));
    const springBack = () => { this.bend.value = '0'; notes.control('bend', 0); };
    this.bend.addEventListener('pointerup', springBack);
    this.bend.addEventListener('change', springBack);
    this.mod = h('input.wheel', { type: 'range', min: '0', max: '127', value: '0', 'aria-label': 'Vibrato (mod wheel)' }) as HTMLInputElement;
    this.mod.addEventListener('input', () => notes.control('mod', Number(this.mod.value)));

    const controls = h('div.key-controls', {},
      h('div.control', {}, h('span.caption', {}, 'Keyboard octave'), h('div.row', {},
        h('button.small', { onclick: () => this.shiftOctave(-1), 'aria-label': 'Octave down' }, '−'), this.octaveText,
        h('button.small', { onclick: () => this.shiftOctave(1), 'aria-label': 'Octave up' }, '+')), h('kbd', {}, 'Z  X')),
      h('label.control', {}, h('span.caption', {}, 'Velocity'), h('div.row', {}, this.velocityInput, this.velocityText), h('kbd', {}, 'C  V')),
      h('div.control', {}, h('span.caption', {}, 'Pedal'), this.sustainButton, h('kbd', {}, 'hold Tab')),
      h('div.control', {}, h('span.caption', {}, 'Track voice'), this.monoButton),
      h('label.control', {}, h('span.caption', {}, 'Glide'), this.glideInput),
      h('label.control', {}, h('span.caption', {}, 'Bend range'), this.bendRange),
      h('div.control', {}, h('span.caption', {}, 'Panic'), panic, h('kbd', {}, 'Esc')),
    );
    const wheels = h('div.wheels', {}, h('label', {}, this.bend, h('span', {}, 'Bend')), h('label', {}, this.mod, h('span', {}, 'Vibrato')));
    this.element = h('div.keyboard-panel', {}, controls, h('div.instrument', {}, wheels, this.piano.element));
    this.shiftOctave(0);
    state.on(() => this.update());
    this.update();
  }

  private update() {
    const t: Track | null = this.state.selectedTrack;
    this.monoButton.setAttribute('aria-pressed', String(!!t?.mono));
    this.glideInput.value = String(t ? liveSetting(this.state, t.id, 'glide') : 0);
    this.bendRange.value = String(t?.bendRange ?? 2);
    for (const el of [this.monoButton, this.glideInput, this.bendRange]) (el as HTMLButtonElement).disabled = !t;
  }

  tick() { const t = this.state.selectedTrack; if (t?.automation.some(l => l.param === 'glide')) this.glideInput.value = String(liveSetting(this.state, t.id, 'glide')); }

  shiftOctave(by: number) {
    this.piano.shiftTyping(by);
    saved.set('octave', this.piano.typingOctave);
    this.octaveText.textContent = `A = ${noteName(12 * (this.piano.typingOctave + 1))}`;
  }

  setVelocity(v: number) {
    this.velocity = Math.max(1, Math.min(127, Math.round(v)));
    this.velocityInput.value = String(this.velocity);
    this.velocityText.textContent = String(this.velocity);
    saved.set('velocity', this.velocity);
  }

  setSustain(down: boolean, time?: number) {
    if (down === this.sustainDown) return;
    this.sustainDown = down;
    this.notes.control('sustain', down ? 127 : 0, time);
    this.sustainButton.setAttribute('aria-pressed', String(down));
  }
}

export class SoundPanel {
  readonly element: HTMLElement;
  private state: AppState;
  private shown = '';
  private head: HTMLElement;
  private editor: VoiceEditor;
  private rack: RackEditor;

  constructor(state: AppState) {
    this.state = state;
    this.head = h('div.card-head');
    this.editor = new VoiceEditor(state);
    this.rack = new RackEditor(state);
    this.element = h('div.sound-panel', {}, this.head, this.editor.element, this.rack.element);
    state.on(() => this.update());
    this.update();
  }

  private update() {
    const t = this.state.selectedTrack;
    this.element.classList.toggle('empty', !t);
    const key = t ? `${t.id}:${t.sound.name}:${t.sound.source}:${t.sound.engine}:${t.sound.edited}:${!!t.sound.rack}:${t.name}` : '';
    if (key !== this.shown) {
      this.shown = key;
      if (!t) this.head.replaceChildren(h('p.muted-text', {}, 'Add a track to choose its sound.'));
      else if (t.sound.rack) this.buildRackHead(t);
      else this.buildHead(t);
    }
    const rack = t?.kind === 'instrument' && !!t.sound.rack;
    this.element.classList.toggle('racked', rack);
    this.rack.element.hidden = !rack;
    this.editor.element.hidden = rack;
    if (rack) this.rack.show({ owner: t!.id });
    else { this.rack.leave(); this.editor.update(); }
  }
  // Shown again after another tab.
  shownNow() { this.update(); }
  meter(m: Meter) { if (!this.rack.element.hidden) this.rack.meter(m); }

  tick() { if (this.rack.element.hidden) this.editor.tick(); else this.rack.tick(); }

  private nameButton(t: Track) {
    const s = this.state, name = h('button.sound-name', { title: 'Rename this sound' }, h('h1', {}, t.sound.name));
    name.addEventListener('click', () => editInPlace(name, t.sound.name, text => {
      const now = s.selectedTrack;
      if (!now || text === null || !text.trim()) return;
      s.do({ type: 'setTrackSound', id: now.id, sound: { ...now.sound, name: text.trim().slice(0, 40), edited: true } }, 'Rename sound');
    }));
    return name;
  }

  private buildRackHead(t: Track) {
    const s = this.state, item = s.library.find(x => x.rack && x.name === t.sound.name);
    const save = h('button', { title: 'Keep this rack in the library, to use in any song' }, 'Save to library…');
    save.addEventListener('click', async () => {
      const now = s.selectedTrack;
      if (!now?.sound.rack) return;
      const name = await promptDialog('Save this rack to the library, under “Yours”.', now.sound.name, 'Save');
      if (!name) return;
      saveRack(name.slice(0, 40), now.sound.trimDb, now.sound.rack);
      s.libraryChanged();
      s.toast(`Saved “${name.slice(0, 40)}” to the library`);
    });
    this.head.replaceChildren(
      h('div.rack-title', {}, h('div.kicker', {}, `Track “${t.name}” · rack${t.sound.edited ? ' · edited' : ''}`), this.nameButton(t), h('p.origin', {}, item?.about ?? '')),
      h('div.sound-actions', {}, h('div.row', {}, h('button', { onclick: () => s.showLibrary() }, 'Change sound…'), save)));
  }

  private buildHead(t: Track) {
    const s = this.state;
    const sound = s.sounds.find(x => x.name === t.sound.name && `${x.bankName}, voice ${x.index + 1}` === t.sound.source);
    const origin = sound?.yamaha ? `From Yamaha ${sound.yamaha}` : sound?.original
      ? `Originally “${sound.original.replace(/\s+/g, ' ').trim()}”, community DX7 collection` : t.sound.source;
    const engineButtons = (['fm1', 'clean'] as const).map(m => {
      const b = h('button', {
        'aria-pressed': String(t.sound.engine === m),
        title: m === 'fm1' ? 'The FM-1’s own 14-bit arithmetic: a little grit' : 'Google MSFA’s 24-bit arithmetic: smoother',
      }, m === 'fm1' ? 'FM-1' : 'Clean');
      b.addEventListener('click', () => {
        const now = s.selectedTrack;
        if (now && now.sound.engine !== m) s.do({ type: 'setTrackSound', id: now.id, sound: { ...now.sound, engine: m } }, 'Engine');
      });
      return b;
    });
    const name = this.nameButton(t);
    const files = h('div.row', {},
      h('button.small', { onclick: () => openSyx(s), title: 'Open a DX7 voice or 32-voice bank (.syx) onto this track' }, 'Open .syx…'),
      h('button.small', { onclick: () => { const now = s.selectedTrack; if (now) saveVoice(now); }, title: 'Save this sound as a DX7 single-voice .syx' }, 'Save sound'),
      h('button.small', { onclick: () => saveBank(s), title: 'Save every instrument track’s sound in this song as one 32-voice DX7 bank' }, 'Save bank'));
    this.head.replaceChildren(
      h('div', {},
        h('div.kicker', {}, `Track “${t.name}” · ${t.sound.source}${t.sound.edited ? ' · edited' : ''}`),
        name,
        h('p.origin', {}, origin)),
      h('div.sound-actions', {},
        h('div.row', {}, h('button', { onclick: () => s.showLibrary() }, 'Change sound…'),
          h('div.field', {}, h('span.caption', {}, 'Engine'), h('div.segmented', { role: 'group', 'aria-label': 'Engine arithmetic' }, ...engineButtons))),
        files));
  }
}
