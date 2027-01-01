import './style.css';
import { h } from './dom';
import { ctrlClickIsRightClick } from './platform.ts';
import { Engine } from './engine';
import { librarySounds, loadLibrary } from './library';
import { loadInstruments, recordedName } from './audio/instruments.ts';
import { addSoundTrack, chooseSound, librarySoundFor } from './ui/instruments';
import { RecordedPanel } from './ui/recorded';
import { SampleBrowser } from './ui/samplebrowser';
import { Notes } from './notes';
import { SoundBrowser } from './browser';
import { Midi } from './midi';
import { AutomationWriter, MidiLearner } from './ui/moving';
import { Recorder } from './recorder';
import { Inputs } from './inputs';
import { audioSettingsDialog } from './ui/audiosettings';
import { History } from './song/history.ts';
import { findTrack, newSong, serializeSong, type Song } from './song/model.ts';
import { AppState, soundOf } from './ui/state';
import { Arrange } from './ui/arrange';
import { PianoRoll } from './ui/pianoroll';
import { KeyboardPanel, SoundPanel } from './ui/panels';
import { buildDemo } from './song/demo.ts';
import { EffectsPanel, BusPanel, MixerPanel } from './ui/effects';
import { KitPanel, StepGrid } from './ui/drums';
import { usesSteps } from './audio/drums.ts';
import { AutomationPanel } from './ui/automation';
import { TopBar } from './ui/topbar';
import { keysDialog, updatesButton, showWhatsNew } from './ui/updates';
import { connectButton } from './ui/connect';
import { Session, saveAsDialog, songsDialog } from './ui/songs';
import { relinkDialog } from './ui/relink';
import { icon } from './ui/icons';
import { exportDialog, importMidiFile } from './ui/export';
import { ClaudeBridge } from './claude/bridge';
import { Sampling } from './ui/sampling';
import { SamplerPanel, AudioPanel } from './ui/sampler';
import { samples } from './audio/samples.ts';
import { clipParts } from './song/takes.ts';

declare global {
  interface Window {
    appEvents?: { onFlush(cb: () => Promise<{ ok: boolean; error: string | null }>): void };
    claudeBridge?: { onCall(cb: (tool: string, args: Record<string, unknown>) => Promise<unknown>): void };
  }
}

async function boot() {
  const root = document.getElementById('app')!;
  root.replaceChildren(h('div.loading', {}, 'Starting the synth…'));
  const [engine, sounds, recorded] = await Promise.all([Engine.start(), loadLibrary(), loadInstruments()]);
  engine.setVolume(Number(localStorage.getItem('volume') ?? 0.8));

  const history = new History(newSong());
  const state = new AppState(history, engine, sounds);
  state.library = librarySounds(sounds, recorded);
  const session = new Session(history);
  const sampling = new Sampling(state, session);
  state.sampling = sampling;
  state.inputs = new Inputs(state);
  state.writer = new AutomationWriter(state);
  state.learner = new MidiLearner(state);
  const midi = new Midi();
  state.midi = midi;
  engine.onOutput = (trackId, event, a, b, time) => {
    const out = findTrack(state.song, trackId)?.midiOut;
    if (out) midi.send(out, event, a, b, time);
  };
  const notes = new Notes(engine, () => state.playedTracks);
  const recorder = new Recorder(state, notes);
  const firstSound = () => soundOf(sounds[0]);
  const demo = () => buildDemo(name => {
    const found = sounds.find(x => x.name === name);
    if (!found) throw new Error(`The demo needs the sound ${name}`);
    return soundOf(found);
  });

  const openSongs = () => songsDialog(session, firstSound, state.toast, demo, () => importMidiFile(state, firstSound), {
    title: () => state.song.title,
    relink: () => relinkDialog(state),
    missing: () => sampling.missing(state.song).length,
  });

  // --- Toasts -----------------------------------------------------------------
  const toastBox = h('div.toasts', { role: 'status', 'aria-live': 'polite' });
  state.toast = (text: string) => {
    const t = h('div.toast', {}, text);
    toastBox.append(t);
    // Up for as long as it takes to read.
    setTimeout(() => t.remove(), Math.max(3500, 1500 + text.length * 65));
  };
  session.onError = state.toast;
  session.beforeLeaving = () => recorder.settle();
  if (engine.outputProblem) setTimeout(() => state.toast(engine.outputProblem!), 500);

  // --- Views ------------------------------------------------------------------
  const browser = new SoundBrowser(state.library, state.library[0], sound => chooseSound(state, sound), () => state.libraryChanged());
  state.libraryChanged = () => { state.library = librarySounds(sounds, recorded); browser.refresh(state.library); };
  browser.element.addEventListener('pointerdown', () => { state.focus = 'browser'; });
  browser.element.addEventListener('focusin', () => { state.focus = 'browser'; });
  state.librarySound = () => browser.selected;

  const arrange = new Arrange(state, recorder);
  const roll = new PianoRoll(state);
  const keyboard = new KeyboardPanel(state, notes);
  const soundPanel = new SoundPanel(state);
  const kitPanel = new KitPanel(state);
  const grid = new StepGrid(state);
  const effectsPanel = new EffectsPanel(state);
  const busPanel = new BusPanel(state);
  const mixer = new MixerPanel(state);
  const automation = new AutomationPanel(state);
  const samplerPanel = new SamplerPanel(state, notes);
  const recordedPanel = new RecordedPanel(state);
  const audioPanel = new AudioPanel(state);
  // Pads light up whichever keyboard plays them.
  const pianoLights = notes.onChange;
  notes.onChange = (n, down) => { pianoLights(n, down); samplerPanel.light(n, down); };
  // A sample read from disk reaches the engine, and the views redraw.
  samples.onLoad = () => { engine.sync(state.song); state.notify('song'); };

  const playStop = () => {
    if (state.recording) void recorder.stop(true);
    else if (engine.playing) state.stop();
    else state.play();
  };
  const record = () => {
    if (state.recording) { void recorder.stop(); return; }
    if (!state.song.tracks.length) {
      if (addSoundTrack(state, browser.selected) === null) return;
    }
    const onto = state.recordTracks;
    if (!onto.length) { state.toast('A bus has nothing to record: select or arm another track'); return; }
    void recorder.start(onto.map(t => t.id));
  };
  state.record = record;
  const toStart = () => {
    const s = state.song;
    state.setPlayhead(s.loop.on && state.playhead > s.loop.start ? s.loop.start : 0);
    if (!engine.playing) state.history.setView({ scrollBeat: 0 });
  };
  const panic = () => {
    if (state.recording) void recorder.stop(true);
    notes.releaseAll();
    keyboard.piano.releaseTyped();
    keyboard.setSustain(false);
    state.writer.finish();
    engine.panic();
    midi.silence();
    state.history.setView({ playhead: state.playhead });
    state.notify('transport');
  };
  keyboard.onPanic = panic;

  // The library stays closed until you want a sound.
  let libraryShown = localStorage.getItem('library.open') === 'true';
  const workspace = h('main.workspace');
  const libraryFor = h('span.library-for');
  const closeLibrary = h('button.icon-button', { 'aria-label': 'Close the sound library', title: 'Close' }, icon('close'));
  closeLibrary.addEventListener('click', () => setLibrary(false));
  // Sounds (FM and drum sounds for the selected track) or Samples (audio files in folders).
  const libraryTab = (which: 'sounds' | 'samples') => {
    const b = h('button.library-tab', { role: 'tab' }, which === 'sounds' ? 'Sounds' : 'Samples') as HTMLButtonElement;
    b.addEventListener('click', () => showLibraryTab(which));
    return b;
  };
  const soundsTabs = [libraryTab('sounds'), libraryTab('samples')], samplesTabs = [libraryTab('sounds'), libraryTab('samples')];
  const closeSamples = h('button.icon-button', { 'aria-label': 'Close the library', title: 'Close' }, icon('close'));
  closeSamples.addEventListener('click', () => setLibrary(false));
  browser.element.prepend(h('div.library-head', {}, h('div.library-tabs', { role: 'tablist' }, ...soundsTabs, libraryFor), closeLibrary));
  const sampleBrowser = new SampleBrowser(state, h('div.library-head', {}, h('div.library-tabs', { role: 'tablist' }, ...samplesTabs), closeSamples));
  state.sampleBrowser = sampleBrowser;
  const showLibraryTab = (which: 'sounds' | 'samples') => {
    localStorage.setItem('library.tab', which);
    browser.element.hidden = which !== 'sounds';
    sampleBrowser.element.hidden = which !== 'samples';
    for (const [list, on] of [[soundsTabs, which], [samplesTabs, which]] as const) {
      list[0].setAttribute('aria-selected', String(on === 'sounds'));
      list[1].setAttribute('aria-selected', String(on === 'samples'));
    }
  };
  showLibraryTab(localStorage.getItem('library.tab') === 'samples' ? 'samples' : 'sounds');
  const setLibrary = (shown: boolean) => {
    libraryShown = shown;
    localStorage.setItem('library.open', String(shown));
    workspace.classList.toggle('library-hidden', !shown);
    topbar.setLibraryShown(shown);
  };
  state.showLibrary = () => {
    setLibrary(true);
    showLibraryTab('sounds');
    browser.show(librarySoundFor(state.library, state.selectedTrack));
  };

  const topbar = new TopBar(state, {
    playStop, record, toStart, capture: () => recorder.recall(),
    songs: () => void openSongs(),
    exportSong: () => void exportDialog(state),
    audioSettings: () => audioSettingsDialog(state, async () => { await recorder.settle(); return session.flush(); }),
    toggleLibrary: () => setLibrary(!libraryShown),
  });
  session.onStatus = text => topbar.setSaveState(text);
  topbar.element.append(updatesButton());
  showWhatsNew();

  // Bottom panel with tabs. The editor and sound tabs show what suits the track:
  // piano roll or step grid, FM sound or drum kit.
  type Panel = Song['view']['panel'];
  const stepsShown = () => usesSteps(state.editingRegion?.track, state.song.view.steps);
  const soundPanelFor = () => {
    const kind = state.selectedTrack?.kind;
    if (kind === 'bus') { busPanel.update(); return busPanel.element; }
    if (recordedName(state.selectedTrack)) { recordedPanel.update(); return recordedPanel.element; }
    return kind === 'drums' ? kitPanel.element : kind === 'sampler' ? samplerPanel.element : kind === 'audio' ? audioPanel.element : soundPanel.element;
  };
  const panelFor = (key: Panel): HTMLElement => {
    switch (key) {
      case 'editor': {
        const kind = state.editingRegion?.track.kind;
        return stepsShown() ? grid.element : kind === 'audio' ? audioPanel.element : roll.element;
      }
      case 'keyboard': return keyboard.element;
      case 'sound': return soundPanelFor();
      case 'effects': return effectsPanel.element;
      case 'mixer': return mixer.element;
      case 'automation': return automation.element;
    }
  };
  const tabNames: Record<Panel, () => string> = {
    editor: () => stepsShown() ? 'Step grid' : state.editingRegion?.track.kind === 'audio' ? 'Clip' : 'Piano roll',
    keyboard: () => 'Keyboard',
    sound: () => recordedName(state.selectedTrack) ? 'Sound' : ({ drums: 'Kit', sampler: 'Sampler', audio: 'Audio', instrument: 'Sound', bus: 'Bus' })[state.selectedTrack?.kind ?? 'instrument'],
    effects: () => 'Effects', mixer: () => 'Mixer', automation: () => 'Automation',
  };
  const tabs = (['editor', 'keyboard', 'sound', 'effects', 'mixer', 'automation'] as Panel[]).map(key => {
    const b = h('button.tab', { role: 'tab' }, tabNames[key]());
    b.addEventListener('click', () => state.history.setView({ panel: key }));
    return { key, b };
  });
  const panelBody = h('div.panel-body');
  const splitter = h('div.splitter', { role: 'separator', 'aria-orientation': 'horizontal', title: 'Drag to resize' });
  // The panel can take the whole window below the top bar, and give it back.
  const maximize = h('button.tab-max', { 'aria-pressed': 'false' }) as HTMLButtonElement;
  const setMax = (on: boolean) => {
    root.classList.toggle('panel-max', on);
    maximize.setAttribute('aria-pressed', String(on));
    maximize.textContent = on ? '⤡' : '⤢';
    maximize.title = on ? 'Restore the panel (shows the timeline again)' : 'Maximize the panel: room for more piano roll, mixer or effects';
  };
  maximize.addEventListener('click', () => setMax(!root.classList.contains('panel-max')));
  setMax(false);
  const bottom = h('section.bottom', {}, splitter, h('div.tabs', { role: 'tablist' }, ...tabs.map(t => t.b), connectButton(), maximize), panelBody);
  let bottomHeight = Number(localStorage.getItem('bottomHeight') ?? 330);
  const setBottom = (px: number) => {
    bottomHeight = Math.max(180, Math.min(innerHeight - 260, px));
    root.style.setProperty('--bottom', `${bottomHeight}px`);
    localStorage.setItem('bottomHeight', String(bottomHeight));
  };
  setBottom(bottomHeight);
  splitter.addEventListener('pointerdown', e => {
    splitter.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = bottomHeight;
    const move = (m: PointerEvent) => setBottom(h0 - (m.clientY - y0));
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', () => splitter.removeEventListener('pointermove', move), { once: true });
  });
  let shownPanel: HTMLElement | null = null;
  const showPanel = () => {
    const key = state.song.view.panel;
    for (const t of tabs) {
      t.b.setAttribute('aria-selected', String(t.key === key));
      const name = tabNames[t.key]();
      if (t.b.textContent !== name) t.b.textContent = name;
    }
    const el = panelFor(key);
    if (shownPanel !== el) {
      shownPanel = el;
      panelBody.replaceChildren(el);
      if (el === roll.element) roll.refresh();
      if (el === grid.element) grid.update();
      if (el === kitPanel.element) kitPanel.update();
      if (el === automation.element) automation.update();
      if (el === samplerPanel.element) samplerPanel.update();
      if (el === audioPanel.element) audioPanel.update();
      if (el === soundPanel.element) soundPanel.shownNow();
      if (el === effectsPanel.element) effectsPanel.shownNow();
    }
  };

  workspace.append(browser.element, sampleBrowser.element, arrange.element);
  // A file dropped anywhere else would open in place of the app.
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
  root.replaceChildren(topbar.element, workspace, bottom, toastBox);
  setLibrary(libraryShown);

  // --- Keeping everything in step with the song ----------------------------------
  let lastTrackShown: number | null = -1;
  let lastSoundShown: unknown = null;
  let samplesSeen: unknown = null;
  history.onChange = (song, why) => {
    engine.sync(song);
    if (why === 'load' || song.samples !== samplesSeen) { samplesSeen = song.samples; const loaded = sampling.ensureLoaded(song); if (why === 'load') void loaded.then(() => sampling.recover()); }
    if (why === 'load') {
      state.selectedRegions.clear();
      state.selectedNotes.clear();
      state.playhead = song.view.playhead;
      if (engine.playing) engine.stop();
      state.writer.drop();
      recorder.capture.clear();
      state.armed.clear();
      engine.locate(song.view.playhead);
    }
    session.changed();
    // Show the selected track's sound in the library.
    const t = findTrack(song, song.view.selectedTrack) ?? song.tracks[0] ?? null;
    if (t && (t.id !== lastTrackShown || t.sound !== lastSoundShown)) {
      lastTrackShown = t.id;
      lastSoundShown = t.sound;
      browser.show(librarySoundFor(state.library, t));
    }
    libraryFor.textContent = t ? `for “${t.name}”` : '';
    showPanel();
    state.notify(why === 'load' ? 'load' : why === 'view' ? 'view' : 'song');
  };

  // --- Meters, delay, playhead ---------------------------------------------------
  engine.onMeter = m => {
    const dropouts = engine.dropouts?.events ?? null;
    topbar.meter(m, dropouts);
    arrange.meter(m.tracks);
    mixer.meter(m, dropouts);
    soundPanel.meter(m);
    effectsPanel.meter(m);
  };
  engine.onDelay = () => {
    const ms = engine.delay;
    if (ms !== null) topbar.delayText.textContent = `Key to sound: ${Math.round(ms)} ms`;
  };
  const frame = () => {
    state.writer.tick();
    if (engine.playing) {
      const beat = engine.beatAt(performance.now());
      if (beat !== null) {
        state.playhead = beat;
        recorder.tick(beat);
        arrange.follow(beat);
        arrange.draw();
        arrange.tick();
        const panel = state.song.view.panel;
        if (panel === 'editor') { if (stepsShown()) grid.tick(); else if (shownPanel === audioPanel.element) audioPanel.tick(); else roll.draw(); }
        if (panel === 'effects') effectsPanel.tick();
        if (panel === 'mixer') mixer.tick();
        if (panel === 'automation') automation.tick();
        if (panel === 'keyboard') keyboard.tick();
        if (panel === 'sound') { soundPanel.tick(); kitPanel.tick(); samplerPanel.tick(); recordedPanel.tick(); audioPanel.tick(); }
        topbar.tick();
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  ctrlClickIsRightClick();

  // --- Computer keyboard -----------------------------------------------------------
  const typingInto = (t: EventTarget | null) =>
    t instanceof HTMLElement && ((t.tagName === 'INPUT' && !['range', 'checkbox'].includes((t as HTMLInputElement).type))
      || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  window.addEventListener('keydown', e => {
    if (typingInto(e.target) || document.querySelector('dialog[open]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl) {
      const k = e.code;
      if (k === 'KeyZ' && !e.shiftKey) { history.undo(); e.preventDefault(); return; }
      if ((k === 'KeyZ' && e.shiftKey) || k === 'KeyY') { history.redo(); e.preventDefault(); return; }
      if (k === 'KeyS' && e.shiftKey) { e.preventDefault(); void saveAsDialog(session, state.song.title, state.toast); return; }
      if (k === 'KeyS') { e.preventDefault(); void session.flush().then(ok => { if (ok) state.toast('Saved. Songs save themselves as you work.'); }); return; }   // a failure already says why
      if (k === 'KeyO') { e.preventDefault(); void openSongs(); return; }
      if (k === 'KeyE') { e.preventDefault(); void exportDialog(state); return; }
      if (k === 'KeyF') { e.preventDefault(); setLibrary(true); browser.focusSearch(); return; }
      const handled = state.focus === 'roll' ? roll.keydown(e) : state.focus === 'arrange' ? arrange.keydown(e) : false;
      if (handled) e.preventDefault();
      return;
    }
    if (e.altKey) return;
    if (keyboard.piano.keyDown(e)) { e.preventDefault(); return; }
    // Panels with focus take Delete, arrows and Escape.
    if (state.focus === 'roll' && roll.keydown(e)) { e.preventDefault(); return; }
    if (state.focus === 'arrange' && arrange.keydown(e)) { e.preventDefault(); return; }
    switch (e.code) {
      case 'Space': if (!e.repeat) playStop(); break;
      case 'KeyR': if (e.repeat) break; if (e.shiftKey) recorder.recall(); else record(); break;
      case 'Enter': case 'NumpadEnter': case 'Home': toStart(); break;
      case 'KeyZ': keyboard.shiftOctave(-1); break;
      case 'KeyX': keyboard.shiftOctave(1); break;
      case 'KeyC': keyboard.setVelocity(keyboard.velocity - 10); break;
      case 'KeyV': keyboard.setVelocity(keyboard.velocity + 10); break;
      case 'KeyN':
        if (e.repeat) break;
        state.setSnapping(!state.snapping);
        state.toast(state.snapping ? 'Snap on: drags land on the grid' : 'Snap off: things go exactly where you drag them');
        break;
      case 'Tab': if (!e.repeat) keyboard.setSustain(true, e.timeStamp); break;
      case 'ArrowDown': if (state.focus === 'browser') browser.step(1); else return; break;
      case 'ArrowUp': if (state.focus === 'browser') browser.step(-1); else return; break;
      case 'Escape': panic(); break;
      case 'F1': keysDialog(); break;
      default: return;
    }
    e.preventDefault();
  });
  window.addEventListener('keyup', e => {
    if (keyboard.piano.keyUp(e)) return;
    if (e.code === 'Tab') { e.preventDefault(); keyboard.setSustain(false, e.timeStamp); }
  });
  // Keys let go while the window was in the background would stick otherwise.
  window.addEventListener('blur', () => { keyboard.piano.releaseTyped(); keyboard.setSustain(false); });

  // --- MIDI -------------------------------------------------------------------------
  await midi.connect({
    noteOn: (n, v, t) => notes.press(n, v, t),
    noteOff: (n, t) => notes.release(n, t),
    control: (channel, cc, value) => state.learner.message(channel, cc, value),
    sustain: (down, t) => keyboard.setSustain(down, t),
    modWheel: (v, t) => { keyboard.mod.value = String(v); notes.control('mod', v, t); },
    pitchBend: (v, t) => { keyboard.bend.value = String(v); notes.control('bend', v, t); },
    program: i => { if (sounds[i]) browser.select(state.library.find(s => s.fm === sounds[i])!); },
    devicesChanged: names => {
      topbar.midiText.textContent = names.length ? `MIDI: ${names.join(', ')}` : 'MIDI: no keyboard connected';
    },
  });
  if (midi.problem) {
    topbar.midiText.textContent = 'MIDI: not available';
    topbar.midiText.title = midi.problem;
  }

  // --- The song ---------------------------------------------------------------------
  await session.start(firstSound());
  // The window asks before it closes; it stays open if the song could not be saved.
  window.appEvents?.onFlush(async () => { await recorder.settle(); return { ok: await session.flush(), error: session.saveError }; });
  window.addEventListener('beforeunload', () => { void session.flush(); });

  // Browsers start audio only after a click or key press.
  if (engine.context.state !== 'running') {
    const resume = () => void engine.context.resume();
    window.addEventListener('pointerdown', resume, { once: true });
    window.addEventListener('keydown', resume, { once: true });
  }
  // Claude's tools (mcp/server.mjs reaches them through the desktop window).
  const claude = new ClaudeBridge({ state, session, firstSound, openEditor: id => state.openEditor(id) });
  window.claudeBridge?.onCall((tool, args) => claude.call(tool, args));

  (window as unknown as { musicMaker: object }).musicMaker = { midi, claude, demo, engine, notes, browser, sounds, state, session, recorder, arrange, roll, grid, keyboard, mixer, effectsPanel, automation, kitPanel, samples, clipParts, serialize: serializeSong };
}

boot().catch(err => {
  console.error(err);
  document.getElementById('app')!.replaceChildren(h('div.loading.error', {}, `Could not start: ${err?.message ?? err}`));
});
