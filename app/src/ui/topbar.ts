// The top bar: song, undo, transport, position, tempo, and status.
import { h } from '../dom';
import { icon } from './icons';
import { editInPlace } from './inline';
import type { AppState } from './state';
import type { Meter } from '../engine';

export interface TopBarActions {
  playStop(): void;
  record(): void;
  toStart(): void;
  songs(): void;
  exportSong(): void;
  toggleLibrary(): void;
}

const signatures: [number, number][] = [[2, 4], [3, 4], [4, 4], [5, 4], [6, 8], [7, 8], [9, 8], [12, 8]];

export class TopBar {
  readonly element: HTMLElement;
  private state: AppState;
  private title: HTMLElement;
  private saveText: HTMLElement;
  private undo: HTMLButtonElement;
  private redo: HTMLButtonElement;
  private play: HTMLButtonElement;
  private rec: HTMLButtonElement;
  private loop: HTMLButtonElement;
  private metronome: HTMLButtonElement;
  private countIn: HTMLButtonElement;
  private bars: HTMLElement;
  private time: HTMLElement;
  private tempo: HTMLInputElement;
  private signature: HTMLSelectElement;
  private meterFill: HTMLElement;
  private voices: HTMLElement;
  private loudness: HTMLButtonElement;
  private lufsText: HTMLElement;
  private reductionText: HTMLElement;
  readonly delayText: HTMLElement;
  readonly midiText: HTMLElement;
  private library: HTMLButtonElement;

  constructor(state: AppState, actions: TopBarActions) {
    this.state = state;
    this.title = h('button.song-title-button', { title: 'Rename song' });
    this.title.addEventListener('click', () => {
      editInPlace(this.title, state.song.title, text => {
        if (text !== null && text.trim()) state.do({ type: 'setSong', title: text.trim() }, 'Rename song');
      });
    });
    this.saveText = h('span.save-state', {}, '');
    const songs = h('button.icon-button', { title: 'Songs (Ctrl+O)', 'aria-label': 'Songs' }, icon('folder'));
    songs.addEventListener('click', () => actions.songs());
    const exportButton = h('button.icon-button', { title: 'Export to Cinderlift, WAV or MIDI (Ctrl+E)', 'aria-label': 'Export' }, icon('export'));
    exportButton.addEventListener('click', () => actions.exportSong());

    this.undo = h('button.icon-button', { 'aria-label': 'Undo' }, icon('undo')) as HTMLButtonElement;
    this.redo = h('button.icon-button', { 'aria-label': 'Redo' }, icon('redo')) as HTMLButtonElement;
    this.undo.addEventListener('click', () => state.history.undo());
    this.redo.addEventListener('click', () => state.history.redo());

    const toStart = h('button.icon-button', { title: 'Go to the start (Enter)', 'aria-label': 'Go to the start' }, icon('start'));
    toStart.addEventListener('click', () => actions.toStart());
    this.play = h('button.icon-button.play', { title: 'Play or stop (Space)', 'aria-label': 'Play' }, icon('play')) as HTMLButtonElement;
    this.play.addEventListener('click', () => actions.playStop());
    this.rec = h('button.icon-button.rec', { title: 'Record on the selected track (R)', 'aria-label': 'Record' }, icon('record')) as HTMLButtonElement;
    this.rec.addEventListener('click', () => actions.record());
    this.loop = h('button.icon-button.toggle-icon', { title: 'Loop (L on the ruler strip, or click it)', 'aria-label': 'Loop' }, icon('loop')) as HTMLButtonElement;
    this.loop.title = 'Loop the yellow range: drag in the strip above the timeline to set it';
    this.loop.addEventListener('click', () => state.do({ type: 'setLoop', on: !state.song.loop.on }, state.song.loop.on ? 'Loop off' : 'Loop on'));
    this.metronome = h('button.icon-button.toggle-icon', { title: 'Metronome', 'aria-label': 'Metronome' }, icon('metronome')) as HTMLButtonElement;
    this.metronome.addEventListener('click', () => state.do({ type: 'setSong', metronome: !state.song.metronome }, 'Metronome'));
    this.countIn = h('button.toggle.count-in', { title: 'Count in one bar before recording' }, '1 bar') as HTMLButtonElement;
    this.countIn.addEventListener('click', () => state.do({ type: 'setSong', countIn: !state.song.countIn }, 'Count-in'));

    this.bars = h('span.lcd-bars');
    this.time = h('span.lcd-time');
    this.tempo = h('input.tempo', { type: 'number', min: '30', max: '300', step: '1', 'aria-label': 'Tempo in beats per minute' }) as HTMLInputElement;
    const setTempo = () => {
      const v = Number(this.tempo.value);
      if (Number.isFinite(v) && v > 0) state.do({ type: 'setSong', tempo: v }, 'Tempo', 'tempo');
    };
    this.tempo.addEventListener('change', setTempo);
    this.tempo.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { setTempo(); this.tempo.blur(); } });
    this.tempo.addEventListener('keyup', e => e.stopPropagation());
    this.signature = h('select.signature', { 'aria-label': 'Time signature' },
      ...signatures.map(([a, b]) => h('option', { value: `${a}/${b}` }, `${a}/${b}`))) as HTMLSelectElement;
    this.signature.addEventListener('change', () => {
      const [a, b] = this.signature.value.split('/').map(Number);
      state.do({ type: 'setSong', timeSignature: [a, b] }, 'Time signature');
    });

    this.library = h('button.library-button', { title: 'Show or hide the sound library (Ctrl+F searches it)' }, icon('library'), h('span.label', {}, 'Sounds')) as HTMLButtonElement;
    this.library.addEventListener('click', () => actions.toggleLibrary());
    const volume = h('input.master-volume', { type: 'range', min: '0', max: '1.5', step: '0.01', 'aria-label': 'Master volume',
      title: 'Master volume (this computer only; not saved in the song)' }) as HTMLInputElement;
    volume.value = localStorage.getItem('volume') ?? '0.8';
    volume.addEventListener('input', () => {
      localStorage.setItem('volume', volume.value);
      state.engine.setVolume(Number(volume.value));
    });
    this.meterFill = h('div.meter-fill');
    this.voices = h('span.voices', {}, '0');
    // Every readout here keeps a fixed width, so numbers changing during
    // playback never push the rest of the bar sideways.
    this.lufsText = h('span.lufs', {}, '– LUFS');
    this.reductionText = h('span.reduction', { title: 'How much the limiter is turning the mix down' });
    this.loudness = h('button.loudness', { title: 'Short-term loudness (LUFS) and how much the limiter is turning the mix down. Click for the mixer.' },
      this.lufsText, this.reductionText) as HTMLButtonElement;
    this.loudness.addEventListener('click', () => state.history.setView({ panel: 'mixer' }));
    const gameEar = h('button.game-ear', { hidden: true, title: 'Playing as Cinderlift would: 22,050 Hz at 18%. Click to hear the full mix again.' }, 'Hearing as the game ✕');
    gameEar.addEventListener('click', () => state.engine.setGameEar(false));
    state.engine.onGameEar = on => { gameEar.hidden = !on; };
    this.delayText = h('span.delay', { title: 'Time from a key press to its sound leaving the speakers, as the browser estimates it. Median of recent notes.' }, 'Key to sound: play a note');
    this.midiText = h('span.midi', {}, 'MIDI: checking…');

    const meterBox = h('div.meter-box', {}, volume, h('div.meter', { 'aria-hidden': 'true', title: 'Output level' }, this.meterFill),
      h('span.voices-box', { title: 'Notes sounding' }, this.voices), this.loudness, gameEar);
    const status = h('div.status', {}, this.delayText, this.midiText);
    this.element = h('header.topbar', {},
      h('div.song-box', {}, songs, exportButton, h('div.song-name', {}, this.title, this.saveText)),
      this.library,
      h('div.group.undo-group', {}, this.undo, this.redo),
      h('div.group.transport', {}, toStart, this.play, this.rec, this.loop, this.metronome, this.countIn),
      h('div.lcd', {}, h('div.lcd-pos', {}, this.bars, this.time),
        h('label.lcd-tempo', {}, this.tempo, h('span', {}, 'BPM')), this.signature),
      h('div.grow'),
      meterBox,
      status,
    );
    // In a narrow window the status lines are hidden; the meter's tooltip carries them.
    new MutationObserver(() => { meterBox.title = `${this.delayText.textContent}\n${this.midiText.textContent}`; })
      .observe(status, { subtree: true, childList: true, characterData: true });
    state.on(() => this.update());
    this.update();
  }

  update() {
    const s = this.state;
    const song = s.song;
    if (this.title.textContent !== song.title) this.title.textContent = song.title;
    this.undo.disabled = !s.history.canUndo;
    this.redo.disabled = !s.history.canRedo;
    this.undo.title = s.history.canUndo ? `Undo ${s.history.undoLabel} (Ctrl+Z)` : 'Nothing to undo';
    this.redo.title = s.history.canRedo ? `Redo ${s.history.redoLabel} (Ctrl+Shift+Z)` : 'Nothing to redo';
    const playing = s.engine.playing;
    this.play.replaceChildren(icon(playing ? 'stop' : 'play'));
    this.play.setAttribute('aria-label', playing ? 'Stop' : 'Play');
    this.play.classList.toggle('on', playing && !s.recording);
    this.rec.classList.toggle('on', s.recording);
    this.loop.setAttribute('aria-pressed', String(song.loop.on));
    this.metronome.setAttribute('aria-pressed', String(song.metronome));
    this.countIn.setAttribute('aria-pressed', String(song.countIn));
    if (document.activeElement !== this.tempo) this.tempo.value = String(Math.round(song.tempo * 100) / 100);
    this.signature.value = song.timeSignature.join('/');
    this.tick();
  }

  // The position readout: bar.beat and minutes:seconds.
  tick() {
    const s = this.state;
    const beat = s.playhead;
    const bar = s.barBeats;
    const unit = 4 / s.song.timeSignature[1];
    const b = beat < 0 ? beat : beat + 1e-6;
    const barNo = Math.floor(b / bar) + 1;
    const beatNo = Math.floor((b - (barNo - 1) * bar) / unit) + 1;
    const text = `${barNo}.${beatNo}`;
    if (this.bars.textContent !== text) this.bars.textContent = text;
    const secs = Math.max(0, beat) * 60 / s.song.tempo;
    const t = `${Math.floor(secs / 60)}:${(secs % 60).toFixed(1).padStart(4, '0')}`;
    if (this.time.textContent !== t) this.time.textContent = t;
  }

  meter(m: Meter, dropouts: number | null = null) {
    const db = 20 * Math.log10(Math.max(m.peak, 1e-6));
    this.meterFill.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
    this.meterFill.classList.toggle('hot', m.peak > 0.9);
    this.voices.textContent = String(m.voices);
    const set = (el: HTMLElement, text: string) => { if (el.textContent !== text) el.textContent = text; };
    set(this.lufsText, m.master.shortTerm > -70 ? `${m.master.shortTerm.toFixed(0)} LUFS` : '– LUFS');
    set(this.reductionText, m.master.reduction >= 0.5 ? `−${m.master.reduction.toFixed(1)} dB` : '');
    // Dropouts turn the readout red and are counted in its tooltip (and in the mixer).
    const title = 'Short-term loudness (LUFS) and how much the limiter is turning the mix down. Click for the mixer.'
      + (dropouts ? `\n${dropouts} dropout${dropouts > 1 ? 's' : ''}: the sound card ran out of audio.` : '');
    if (this.loudness.title !== title) this.loudness.title = title;
    this.loudness.classList.toggle('bad', !!dropouts || m.master.overs > 0);
  }

  setSaveState(text: string) { this.saveText.textContent = text; }
  setLibraryShown(shown: boolean) { this.library.setAttribute('aria-pressed', String(shown)); }
}
