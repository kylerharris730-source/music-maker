// Export: the song into Cinderlift as a seamless loop, or out as WAV or MIDI.
import { h } from '../dom';
import { icon } from './icons';
import { confirmDialog } from './inline';
import { download } from './voice';
import type { AppState } from './state';
import { boostedForGame, gameBoost, gameBoostDb, renderSong, renderStems, songEnd, stemsOf, type Rendered } from '../audio/render.ts';
import { convertRate, encodeWav, halveRate, type Bits } from '../audio/wav.ts';
import { encodeM4a } from '../audio/m4a.ts';
import { addMidi, exportMidi, importMidi } from '../song/midi.ts';
import { barNumber } from '../song/tempo.ts';
import { drumSound, type Song, type TrackSound } from '../song/model.ts';
import { mac } from '../platform.ts';

export interface GameTrackInfo { name: string; wav: { seconds: number; modified: number } | null; m4a: boolean }
export interface GameFolder { folder: string; tracks: GameTrackInfo[] }
interface GameMusic {
  find(): Promise<GameFolder | null>;
  known(): Promise<boolean>;
  pick(): Promise<GameFolder | null>;
  write(t: { name: string; wav: Uint8Array; m4a: Uint8Array | null }): Promise<{ written: string[]; kept: string[]; backups: string }>;
  revealBackups(): Promise<void>;
  reveal(file: string): Promise<void>;
}
interface ExportFiles {
  save(o: { name: string; bytes: Uint8Array; filters: { name: string; extensions: string[] }[] }): Promise<string | null>;
  open(o: { filters: { name: string; extensions: string[] }[] }): Promise<{ name: string; bytes: Uint8Array } | null>;
  reveal(file: string): Promise<void>;
  // A new folder named `name` where the user picks; files can then be written into it one by one.
  pickFolder(o: { name: string }): Promise<string | null>;
  writeInto(o: { dir: string; name: string; bytes: Uint8Array }): Promise<string>;
  revealFolder(dir: string): Promise<void>;
}
declare global { interface Window { gameMusic?: GameMusic; exportFiles?: ExportFiles } }

export const gameTracks: [string, string][] = [['title', 'Title screen'], ['game', 'In a world'], ['boss', 'Boss fight']];
// A new track's name: lower-case letters, digits and underscores (the game's
// file name, res/music/<name>.wav). trackName suggests one from a song title.
export const validTrackName = (n: string) => /^[a-z][a-z0-9_]{0,39}$/.test(n);
export const trackName = (title: string) => (title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '') || 'song').slice(0, 40);

// The beats to export: the loop range when it is on, else the whole song.
export function exportRange(song: Song): { start: number; end: number; what: string } {
  const bars = (a: number, b: number) => `bars ${Math.floor(barNumber(song, a) + 1e-6) + 1}–${Math.ceil(barNumber(song, b) - 1e-6)}`;
  if (song.loop.on && song.loop.end > song.loop.start) return { start: song.loop.start, end: song.loop.end, what: `the loop range, ${bars(song.loop.start, song.loop.end)}` };
  const end = songEnd(song);
  return { start: 0, end, what: `the whole song, ${bars(0, end)}` };
}

const fileName = (s: string) => (s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim() || 'song').slice(0, 80);
const seconds = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

// The game's two files for a render: 22,050 Hz 16-bit WAV and an .m4a.
export async function gameFiles(r: Rendered): Promise<{ wav: Uint8Array; m4a: Uint8Array | null; m4aError: string | null }> {
  const wav = encodeWav([halveRate(r.left, r.loop), halveRate(r.right, r.loop)], 22050, 16);
  try {
    return { wav, m4a: await encodeM4a(r.left, r.right, r.rate, r.loop), m4aError: null };
  } catch (err) {
    return { wav, m4a: null, m4aError: (err as Error).message };
  }
}

export const measuredText = (r: Rendered) => `${seconds(r.seconds)} long · ${r.integrated.toFixed(1)} LUFS · peak ${r.peakDb.toFixed(1)} dB` +
  (r.gainDb < -0.05 ? ` · turned down ${(-r.gainDb).toFixed(1)} dB so the wrapped tail stays under the ceiling` : '') +
  (r.overs ? ` · ${r.overs} samples at full scale` : '');

// Renders a range as a seamless loop and writes it into Cinderlift as one of
// its music tracks, asking first when that replaces a track. In a plain
// browser the two files download instead.
export async function exportToGame(state: AppState, name: string, range: { start: number; end: number },
  progressText: (text: string) => void = () => {}, progress: (f: number) => void = () => {}):
  Promise<{ written: string[]; kept: boolean; lines: string[]; replaced: boolean; seconds: number; lufs: number; peakDb: number }> {
  if (!validTrackName(name)) throw new Error(`A track name is lower-case letters, digits and underscores, starting with a letter (the game's are ${gameTracks.map(t => t[0]).join(', ')}): not “${name}”`);
  const game = window.gameMusic;
  progressText('Loading samples…');
  await state.sampling?.ensureLoaded(state.song);
  progressText('Rendering the loop…');
  const r = await renderSong(state.engine.module, boostedForGame(state.song), { start: range.start, end: range.end, seamless: true, yieldEvery: 400, onProgress: progress });
  progressText('Encoding…');
  const f = await gameFiles(r);
  const facts = `${measuredText(r)} · with the game's ${gameBoost}× (+${gameBoostDb.toFixed(1)} dB) boost`;
  const base = { seconds: r.seconds, lufs: r.integrated, peakDb: r.peakDb };
  const folder = game ? await game.find() : null;
  if (game && folder) {
    const old = folder.tracks.find(x => x.name === name)?.wav;
    if (old && !await confirmDialog(`Replace Cinderlift's “${name}” music (${seconds(old.seconds)}) with this ${seconds(r.seconds)} loop? The old files are copied to ${['Documents', 'Music Maker', 'Game music backups'].join(mac ? '/' : '\\')} first.`, 'Replace'))
      return { ...base, written: [], kept: false, replaced: false, lines: ['Nothing written.'] };
    const out = await game.write({ name, wav: f.wav, m4a: f.m4a });
    return {
      ...base, written: out.written, kept: out.kept.length > 0, replaced: true,
      lines: [`Written: ${out.written.map(w => w.split(/[\\/]/).slice(-3).join('/')).join(' and ')}.`, facts,
        f.m4aError ? `No .m4a: ${f.m4aError}. The browser build keeps its old one.` : '',
        gameTracks.some(([t]) => t === name)
          ? 'A development build of the game plays it now; rebuild to embed it in the executable (res/music.rc).'
          : `“${name}” is a new track: the game does not play it until its code picks it and res/music.rc embeds it.`],
    };
  }
  if (game) throw new Error('No Cinderlift folder found. It is looked for on the Desktop, in Documents, in source\\repos and in your user folder');
  download(`${name}.wav`, f.wav);
  if (f.m4a) download(`${name}.m4a`, f.m4a);
  return { ...base, written: [`${name}.wav`], kept: false, replaced: false, lines: [`Downloaded ${name}.wav${f.m4a ? ` and ${name}.m4a` : ''}: put them in res/music and web/music.`, facts] };
}

export async function exportDialog(state: AppState) {
  const song = state.song;
  const range = exportRange(song);
  const game = window.gameMusic;
  const files = window.exportFiles;
  let folder: GameFolder | null = game ? await game.find().catch(() => null) : null;
  // Only people making the game have any use for its tab.
  const forGame = !!folder || !!await game?.known().catch(() => false);

  const status = h('div.export-status', { role: 'status', 'aria-live': 'polite' });
  const progress = h('progress.export-progress', { max: '1', value: '0', hidden: true }) as HTMLProgressElement;
  const setBusy = (busy: boolean) => {
    for (const b of dialog.querySelectorAll('button.export-action')) (b as HTMLButtonElement).disabled = busy;
    progress.hidden = !busy;
  };
  const say = (...lines: (string | Node)[]) => status.replaceChildren(...lines.map(l => typeof l === 'string' ? h('p', {}, l) : l));
  const measured = measuredText;

  const render = async (seamless: boolean) => {
    progress.value = 0;
    await state.sampling?.ensureLoaded(state.song);
    return renderSong(state.engine.module, state.song, {
      start: range.start, end: range.end, seamless, yieldEvery: 400,
      onProgress: f => { progress.value = f; },
    });
  };

  // ---- Cinderlift ----
  // The game's tracks, any others already in its folder, and a new one.
  const choice = h('select.export-track', { 'aria-label': 'Game track' }) as HTMLSelectElement;
  const newName = h('input.export-new-track', { type: 'text', 'aria-label': 'New track name', placeholder: 'track_name', spellcheck: 'false', value: trackName(song.title), hidden: true }) as HTMLInputElement;
  const fillChoices = () => {
    const keep = choice.value || localStorage.getItem('export.track') || 'boss';
    const others = (folder?.tracks ?? []).map(t => t.name).filter(n => !gameTracks.some(([g]) => g === n));
    choice.replaceChildren(...gameTracks.map(([v, label]) => h('option', { value: v }, `${v} — ${label}`)),
      ...others.map(n => h('option', { value: n }, n)), h('option', { value: '+new' }, 'New track…'));
    choice.value = [...choice.options].some(o => o.value === keep) ? keep : 'boss';
  };
  const selected = () => choice.value === '+new' ? newName.value.trim() : choice.value;
  choice.addEventListener('change', () => { localStorage.setItem('export.track', choice.value); showTrack(); });
  newName.addEventListener('input', () => showTrack());
  const trackInfo = h('span.muted-text');
  const where = h('p.where');
  const showTrack = () => {
    newName.hidden = choice.value !== '+new';
    const name = selected();
    const t = folder?.tracks.find(x => x.name === name);
    if (choice.value === '+new' && !validTrackName(name)) { trackInfo.textContent = 'Lower-case letters, digits and underscores'; return; }
    trackInfo.textContent = !folder ? '' : t?.wav ? `Now: ${seconds(t.wav.seconds)}, from ${new Date(t.wav.modified).toLocaleDateString()}` : 'Now: none';
    where.replaceChildren(folder ? `Cinderlift folder: ${folder.folder}` : game ? 'No Cinderlift folder found.' : 'In the browser the files download instead.');
  };
  fillChoices();
  showTrack();
  const findButton = game ? h('button.small', {
    onclick: async () => {
      try { const f = await game.pick(); if (f) { folder = f; fillChoices(); showTrack(); } } catch (err) { say((err as Error).message); }
    },
  }, folder ? 'Change…' : 'Find folder…') : null;

  const toGame = h('button.primary.export-action', {
    onclick: async () => {
      setBusy(true);
      try {
        const out = await exportToGame(state, selected(), range, say, f => { progress.value = f; });
        if (game) { folder = await game.find(); fillChoices(); showTrack(); }
        say(...out.lines, out.kept ? h('button.small', { onclick: () => void game?.revealBackups() }, 'Show the old files') : '');
      } catch (err) {
        say(`Export failed: ${(err as Error).message}`);
      } finally {
        setBusy(false);
      }
    },
  }, icon('export'), game && folder ? 'Export to Cinderlift' : 'Make game files');
  if (game && !folder) toGame.setAttribute('disabled', '');

  // ---- files ----
  // The format of WAV files and stems; the choice is kept.
  const pick = (label: string, key: string, def: string, list: [string, string][]) => {
    const el = h('select', { 'aria-label': label }, ...list.map(([v, text]) => h('option', { value: v }, text))) as HTMLSelectElement;
    el.value = localStorage.getItem(key) ?? def;
    if (!el.value) el.value = def;
    el.addEventListener('change', () => localStorage.setItem(key, el.value));
    return el;
  };
  const rateSelect = pick('Sample rate', 'export.rate', '44100', [['44100', '44.1 kHz'], ['48000', '48 kHz (video)']]);
  const bitSelect = pick('Bit depth', 'export.bits', '24', [['16', '16-bit'], ['24', '24-bit'], ['32', '32-bit float']]);
  const wavOf = (r: Rendered, bits = Number(bitSelect.value) as Bits, loop = false) => {
    const rate = Number(rateSelect.value);
    return encodeWav([convertRate(r.left, r.rate, rate, loop), convertRate(r.right, r.rate, rate, loop)], rate, bits);
  };
  const format = () => `${Number(rateSelect.value) / 1000} kHz, ${bitSelect.selectedOptions[0].textContent}`;
  const save = async (name: string, bytes: Uint8Array, filter: { name: string; extensions: string[] }) => {
    if (!files) { download(name, bytes); return name; }
    return files.save({ name, bytes, filters: [filter] });
  };
  const wavButton = h('button.export-action', {
    onclick: async () => {
      setBusy(true);
      try {
        say('Rendering…');
        const r = await render(false);
        const bytes = wavOf(r);
        const path = await save(`${fileName(song.title)}.wav`, bytes, { name: 'WAV audio', extensions: ['wav'] });
        say(path ? `Saved ${path}` : 'Not saved.', measured(r) + ` · ${format()}, with its tail`);
      } catch (err) { say(`Export failed: ${(err as Error).message}`); } finally { setBusy(false); }
    },
  }, 'WAV…');
  const loopButton = h('button.export-action', {
    title: 'Repeats with no click: the reverb and notes ringing at the end carry on over the start',
    onclick: async () => {
      setBusy(true);
      try {
        say('Rendering the loop…');
        const r = await render(true);
        const bytes = wavOf(r, undefined, true);
        const path = await save(`${fileName(song.title)} loop.wav`, bytes, { name: 'WAV audio', extensions: ['wav'] });
        say(path ? `Saved ${path}` : 'Not saved.', measured(r) + ` · ${format()}, loops seamlessly`);
      } catch (err) { say(`Export failed: ${(err as Error).message}`); } finally { setBusy(false); }
    },
  }, 'Seamless loop WAV…');
  const midiButton = h('button.export-action', {
    onclick: async () => {
      const path = await save(`${fileName(song.title)}.mid`, exportMidi(state.song, range), { name: 'MIDI file', extensions: ['mid', 'midi'] });
      say(path ? `Saved ${path}` : 'Not saved.', `Every track as you hear it, drums on channel 10: ${range.what}.`);
    },
  }, 'MIDI…');

  // ---- stems ----
  const hasFolders = song.folders.length > 0;
  const stemFolders = h('input', { type: 'checkbox', checked: hasFolders, disabled: !hasFolders }) as HTMLInputElement;
  const stemLimiter = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const stemLoops = h('input', { type: 'checkbox', onchange: () => { stemLimiter.disabled = stemLoops.checked; } }) as HTMLInputElement;
  const stemsButton = h('button.export-action', {
    title: 'Every track you hear as its own WAV, all the same length, starting together',
    onclick: async () => {
      const stems = stemsOf(state.song, stemFolders.checked);
      if (!stems.length) { say('No stems: every track is muted, left out by a solo, or empty.'); return; }
      setBusy(true);
      try {
        const title = fileName(state.song.title);
        let dir: string | null = null;
        if (files) {
          dir = await files.pickFolder({ name: `${title} stems` });
          if (!dir) { say('Not saved.'); return; }
        }
        progress.value = 0;
        say('Loading samples…');
        await state.sampling?.ensureLoaded(state.song);
        const layers = stemLoops.checked, limiter = stemLimiter.checked && !layers;
        let hot = '';
        const names = stems.map((x, i) => `${title} - ${String(i + 1).padStart(2, '0')} ${fileName(x.name)}.wav`);
        say(`Rendering the mix to measure its length, then ${stems.length} stems…`);
        const out = await renderStems(state.engine.module, state.song, stems,
          { start: range.start, end: range.end, yieldEvery: 400, limiter, seamless: layers, onProgress: f => { progress.value = f; } },
          async (i, r) => {
            const bytes = layers ? wavOf(r, undefined, true) : limiter ? wavOf(r) : wavOf(r, 32);
            if (layers && r.peakDb > 0 && bitSelect.value !== '32') hot += `${hot ? ', ' : ''}${stems[i].name}`;
            if (dir) await files!.writeInto({ dir, name: names[i], bytes });
            else download(names[i], bytes);
            say(`Saved ${i + 1} of ${stems.length}: ${names[i]}`);
          });
        say(`Saved ${stems.length} stems${dir ? ` in ${dir}` : ''}.`,
          `${seconds(out.seconds)} each, from ${range.what}. ` + (layers
            ? `${format()}. Start them together and loop them: they stay in step, and add up to the mix without the master's effects and limiter${out.gainDb < -0.05 ? `, ${(-out.gainDb).toFixed(1)} dB lower so all of them at once stay clean` : ''}.${hot ? ` Too loud on its own and clipped: ${hot}. Turn it down, or choose 32-bit float.` : ''}`
            : limiter
            ? `${format()}, each through the master's effects and limiter, so together they are louder than the mix.`
            : `${Number(rateSelect.value) / 1000} kHz 32-bit float without the master's effects and limiter: together they add up to the mix, and peaks over full scale are kept.`),
          dir ? h('button.small', { onclick: () => void files!.revealFolder(dir!) }, 'Show the folder') : '');
      } catch (err) { say(`Export failed: ${(err as Error).message}`); } finally { setBusy(false); }
    },
  }, 'Stems…');
  const stemOptions = h('div.export-options', {},
    h('label', { title: hasFolders ? '' : 'This song has no folders' }, stemFolders, h('span', {}, 'One stem per folder')),
    h('label', {}, stemLimiter, h('span', {}, 'Through the master’s effects and limiter')),
    h('label', { title: 'Loops of exactly the same length and level, for a game to play together and fade between: put the calm parts in one folder and the danger parts in another' }, stemLoops, h('span', {}, 'Seamless loops (layers for a game)')));

  const ear = h('label.export-ear', {},
    h('input', { type: 'checkbox', checked: state.engine.gameEar, onchange: (e: Event) => state.engine.setGameEar((e.target as HTMLInputElement).checked) }),
    h('span', {}, 'Hear it as the game: 22,050 Hz (nothing above 11 kHz), with the game files\' 1.8× boost, at the game\'s 18% music level'));

  // General export first; the game has its own tab, where there is a game. The last tab used comes back.
  const filesPage = h('section.export-section', {},
    h('h3', {}, 'Audio and MIDI'),
    h('div.row', {}, wavButton, loopButton, midiButton),
    h('div.export-options', {}, h('label', {}, 'Rate', rateSelect), h('label', {}, 'Depth', bitSelect), h('span', {}, 'for WAV files and stems (plain stems without the limiter are always 32-bit float)')),
    h('h3', {}, 'Stems'),
    h('p', {}, 'Each track you hear as its own WAV, all the same length and starting together, to mix or master elsewhere. Muted tracks, tracks left out by a solo, and empty tracks are skipped.'),
    h('div.row', {}, stemsButton, stemOptions));
  const gamePage = h('section.export-section', {},
    h('p', {}, 'A seamless loop: the reverb and notes ringing at the end carry on over the start, so it repeats with no click. Written as the game reads it, a stereo 22,050 Hz 16-bit WAV and an .m4a for the browser build.'),
    h('div.row', {}, choice, newName, trackInfo),
    h('div.row', {}, where, findButton),
    h('div.row', {}, toGame),
    ear);
  const pages = { files: filesPage, game: gamePage };
  const tabButtons = (['files', 'game'] as const).map(key => {
    const b = h('button.tab', { role: 'tab' }, key === 'files' ? 'Files' : 'Cinderlift') as HTMLButtonElement;
    b.addEventListener('click', () => showPage(key));
    return { key, b };
  });
  const showPage = (key: 'files' | 'game') => {
    localStorage.setItem('export.tab', key);
    for (const t of tabButtons) t.b.setAttribute('aria-selected', String(t.key === key));
    for (const [k, page] of Object.entries(pages)) page.hidden = k !== key;
  };
  const dialog = h('dialog.export', { 'aria-label': 'Export' },
    h('div.songs-head', {}, h('h2', {}, 'Export'), h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.muted-text', {}, `Exports ${range.what}. ${song.loop.on ? 'Switch the loop off to export the whole song.' : 'Switch the loop on to export just its range.'}`),
    forGame ? h('div.tabs.export-tabs', { role: 'tablist' }, ...tabButtons.map(t => t.b)) : null,
    filesPage, gamePage,
    progress, status);
  showPage(forGame && localStorage.getItem('export.tab') === 'game' ? 'game' : 'files');
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
}

// Picks a MIDI file and adds it to the open song as new tracks: one undo step.
export async function importMidiFile(state: AppState, sound: () => TrackSound): Promise<boolean> {
  let file: { name: string; bytes: Uint8Array } | null;
  if (window.exportFiles) file = await window.exportFiles.open({ filters: [{ name: 'MIDI file', extensions: ['mid', 'midi'] }] });
  else file = await new Promise(resolve => {
    const input = h('input', { type: 'file', accept: '.mid,.midi' }) as HTMLInputElement;
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      resolve(f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null);
    });
    input.click();
  });
  if (!file) return false;
  try {
    const parsed = importMidi(file.bytes);
    if (!parsed.parts.length) { state.toast(`${file.name} has no notes`); return false; }
    state.history.begin(`Import ${file.name}`);
    const ids = addMidi(c => state.history.do(c), () => state.song, parsed, sound, drumSound);
    state.history.commit();
    if (ids.length) state.history.setView({ selectedTrack: ids[0] });
    state.toast(`Imported ${ids.length} track${ids.length === 1 ? '' : 's'} from ${file.name}`);
    return true;
  } catch (err) {
    state.history.cancel();
    state.toast(`Could not import: ${(err as Error).message}`);
    return false;
  }
}
