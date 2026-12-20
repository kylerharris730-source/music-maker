// Relinking samples whose files went missing from the song folder: find each
// file by hand, or search a folder for files with the same names.
import { h } from '../dom';
import { icon } from './icons';
import { files } from '../storage';
import { samples } from '../audio/samples.ts';
import type { AppState } from './state';

export function relinkDialog(state: AppState) {
  const sampling = state.sampling;
  const list = h('div.version-list', { role: 'list' });
  const status = h('div.export-status', { role: 'status', 'aria-live': 'polite' });
  const say = (...lines: string[]) => status.replaceChildren(...lines.filter(Boolean).map(l => h('p', {}, l)));
  const folderButton = h('button.primary', {
    title: 'Looks through a folder and the folders inside it for files named like the missing samples',
    onclick: async () => {
      const dir = await files.chooseFolder('Search a folder for the missing samples');
      if (!dir) return;
      say('Searching…');
      try {
        const r = await sampling.relinkFromFolder(state.song, dir);
        say(r.found.length ? `Relinked ${r.found.length}: ${r.found.join(', ')}.` : 'No files with matching names in that folder.', ...r.notes);
      } catch (err) { say(`Search failed: ${(err as Error).message}`); }
      fill();
    },
  }, icon('folder'), 'Search a folder…');
  const fill = () => {
    const missing = sampling.missing(state.song);
    list.replaceChildren();
    if (!missing.length) list.append(h('p.muted-text', {}, 'Every sample is in place.'));
    for (const info of missing) {
      const find = h('button.small', { onclick: async () => {
        const file = await files.chooseAudio(`Find “${info.name}”`);
        if (!file) return;
        try { say(`Relinked “${info.name}” to ${file.name}.`, await sampling.relink(info, file)); }
        catch (err) { say(`Could not use ${file.name}: ${(err as Error).message}`); }
        fill();
      } }, 'Find…');
      list.append(h('div.song-row', { role: 'listitem' },
        h('span.song-open', {}, h('span.song-title', {}, info.name), h('span.song-when', {}, info.source ? `was ${info.source}` : info.file)),
        find));
    }
    folderButton.hidden = !missing.length;
  };
  const dialog = h('dialog.songs.relink', { 'aria-label': 'Missing samples' },
    h('div.songs-head', {}, h('h2', {}, 'Missing samples'),
      h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.muted-text', {}, 'These samples’ files are not in the song folder, so the tracks using them are silent and exports stop. Point each one at its file, or search a folder; the file is copied into the song folder under the old name.'),
    h('div.row', {}, folderButton),
    list, status);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  fill();
  dialog.showModal();
}
