// Songs: which one is open, saving it as you work, and the songs list.
// There is no Save button: every change is written within half a second,
// and each time a song is opened its previous file goes to backups/.
import { h } from '../dom';
import { icon } from './icons';
import { confirmDialog, promptDialog } from './inline';
import { files, type SongEntry, type SongVersion } from '../storage';
import { DamagedSong, newSong, parseSong, serializeSong, type Song, type TrackSound } from '../song/model.ts';
import type { History } from '../song/history.ts';
import { binName, keyNames, mac } from '../platform.ts';

export class Session {
  id: string | null = null;
  private history: History;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private savedText = '';
  private savedTitle = '';
  // Why the last write failed; null once the song on disk matches the song open.
  private lastError: string | null = null;
  // Recovery: while you work, a copy goes to backups/ every ten minutes (on top
  // of the one made each time the song opens).
  private lastSnapshot = Date.now();
  static snapshotEvery = 10 * 60 * 1000;
  onStatus: (text: string) => void = () => {};
  onError: (text: string) => void = () => {};
  beforeLeaving: () => Promise<unknown> = async () => {};     // ends a recording, so it is saved too

  constructor(history: History) {
    this.history = history;
  }

  // Opens the song you had open last, or makes a first one.
  async start(firstSound: TrackSound): Promise<void> {
    const last = localStorage.getItem('lastSong');
    if (last) {
      try { await this.open(last); return; } catch (err) {
        console.warn('Could not reopen', last, err);
        // Deleted or moved away since: nothing to say. Otherwise say why another song is open.
        const it = (await files.list().catch(() => [])).find(s => s.id === last);
        if (it) this.onError(`Could not reopen “${it.title}”: ${(err as Error).message}`);
      }
    }
    const songs = await files.list();
    if (songs.length) {
      try { await this.open(songs[0].id); return; } catch { /* fall through to a new song */ }
    }
    await this.create(firstSound);
  }

  get saveError() { return this.lastError; }

  // Before another song replaces this one: its changes must be on disk first.
  private async mustSave() {
    await this.beforeLeaving();
    if (!await this.flush()) throw new Error(`The open song could not be saved (${this.lastError}), so it stays open. Try again, or copy your work somewhere safe.`);
  }

  async open(id: string) {
    await this.mustSave();
    const text = await files.read(id);
    let song: Song, from: SongVersion | null = null;
    try { song = parseSong(text); } catch (err) {
      const good = err instanceof DamagedSong ? await this.lastGood(id) : null;
      if (!good) throw err;
      ({ song, from } = good);
    }
    await files.backup(id);        // a damaged file too, in case something in it can be saved
    if (from) {
      await files.write(id, serializeSong(song));
      this.onError(`The file of “${song.title}” was damaged, so its ${from.kind === 'version' ? `version “${from.name}”` : 'backup'} from ${new Date(from.time).toLocaleString()} is open instead. Songs ▸ Versions has the others.`);
    }
    this.id = id;
    this.savedText = serializeSong(song);
    this.savedTitle = song.title;
    this.lastSnapshot = Date.now();
    localStorage.setItem('lastSong', id);
    // A folder left with an old name, when a rename failed, catches up with the title.
    try { this.moveTo(await files.rename(id, song.title)); } catch (err) { console.warn('Could not rename', id, err); }
    this.history.load(song);
    this.onStatus('Saved');
  }

  // The newest version or backup of a song that still opens.
  private async lastGood(id: string): Promise<{ song: Song; from: SongVersion } | null> {
    for (const from of await files.versions(id).catch(() => [])) {
      try { return { song: parseSong(await files.readVersion(id, from.file)), from }; } catch { /* the one before, then */ }
    }
    return null;
  }

  // Saves a ready-made song (the demo) as a new song and opens it.
  async createFrom(made: Song) {
    await this.mustSave();
    const existing = new Set((await files.list()).map(s => s.title));
    let name = made.title;
    for (let n = 2; existing.has(name); n++) name = `${made.title} ${n}`;
    const id = await files.create(name);
    const song = { ...made, title: name };
    const text = serializeSong(song);
    await files.write(id, text);
    this.id = id;
    this.savedText = text;
    this.savedTitle = name;
    localStorage.setItem('lastSong', id);
    this.history.load(song);
    this.onStatus('Saved');
  }

  async create(firstSound: TrackSound, title?: string) {
    await this.mustSave();
    const existing = new Set((await files.list()).map(s => s.title));
    let name = title ?? 'Untitled';
    for (let n = 2; !title && existing.has(name); n++) name = `Untitled ${n}`;
    const id = await files.create(name);
    let song = newSong(name);
    // A first track, so a new song plays straight away.
    song = {
      ...song,
      tracks: [{ id: 1, name: firstSound.name, kind: 'instrument', sound: firstSound, volumeDb: 0, pan: 0, mute: false, solo: false,
        mono: false, glide: 0, bendRange: 2, fx: {}, kit: {}, automation: [], regions: [] }],
      nextId: 2,
      view: { ...song.view, selectedTrack: 1 },
    };
    const text = serializeSong(song);
    await files.write(id, text);
    this.id = id;
    this.savedText = text;
    this.savedTitle = song.title;
    localStorage.setItem('lastSong', id);
    this.history.load(song);
    this.onStatus('Saved');
  }

  // Call on every change; writes once things are quiet for a moment.
  changed() {
    if (!this.id) return;
    if (this.timer) clearTimeout(this.timer);
    this.onStatus('Editing…');
    this.timer = setTimeout(() => { this.timer = null; void this.save(); }, 400);
  }

  private save(): Promise<void> {
    const id = this.id;
    if (!id) return this.writing;
    const song = this.history.song;
    const text = serializeSong(song);
    if (text === this.savedText && song.title === this.savedTitle) {
      // Nothing new to write, but a write still in flight decides the status.
      return this.writing.then(() => { if (this.savedText === text) { this.lastError = null; this.onStatus('Saved'); } });
    }
    this.writing = this.writing.then(async () => {
      try {
        await files.write(this.id!, text);
        this.savedText = text;
        this.lastError = null;
        if (Date.now() - this.lastSnapshot >= Session.snapshotEvery) {
          this.lastSnapshot = Date.now();
          try { await files.backup(this.id!); } catch (err) { console.warn('Could not keep a recovery copy', err); }
        }
        if (song.title !== this.savedTitle) {
          // The song is saved by now; only its folder name lags. The next change tries again.
          try {
            this.moveTo(await files.rename(this.id!, song.title));
            this.savedTitle = song.title;
          } catch (err) {
            this.onStatus('Saved');
            this.onError(`Saved, but the song's folder could not be renamed yet: ${(err as Error).message}`);
            return;
          }
        }
        this.onStatus('Saved');
      } catch (err) {
        this.lastError = (err as Error).message || String(err);
        this.onStatus('Not saved');
        this.onError(`Could not save: ${this.lastError}`);
      }
    });
    return this.writing;
  }

  // ---- versions --------------------------------------------------------------
  async saveVersion(name: string) {
    if (!this.id) throw new Error('No song is open');
    await this.mustSave();
    await files.saveVersion(this.id, name.trim() || 'Version');
  }

  async versions(): Promise<SongVersion[]> { return this.id ? files.versions(this.id) : []; }

  // Puts an earlier copy back as the open song. What was open goes to backups/
  // first, so a restore can itself be undone from the same list.
  async restore(file: string) {
    if (!this.id) throw new Error('No song is open');
    const restored = parseSong(await files.readVersion(this.id, file));
    await this.mustSave();
    await files.backup(this.id);
    const song = { ...restored, title: this.history.song.title };
    const text = serializeSong(song);
    await files.write(this.id, text);
    this.savedText = text;
    this.history.load(song);
    this.onStatus('Saved');
  }

  // Save As: a copy of the song (and its samples) under a new title, which then opens.
  async saveAs(title: string) {
    if (!this.id) throw new Error('No song is open');
    await this.mustSave();
    const song = { ...this.history.song, title: title.trim() || this.history.song.title };
    const id = await files.copy(this.id, song.title, serializeSong(song));
    await this.open(id);
  }

  // Drops the open song without saving it (after it was deleted).
  forget() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.id = null;
    this.lastError = null;
  }

  private moveTo(next: string) {
    if (next !== this.id) { this.id = next; localStorage.setItem('lastSong', next); }
  }

  // Writes any pending change now. True once the song on disk matches the
  // song open; false if the write failed (saveError says why).
  async flush(): Promise<boolean> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.save();
    await this.writing;
    return this.lastError === null;
  }
}

function ago(ms: number) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

export async function saveAsDialog(session: Session, title: string, toast: (t: string) => void) {
  const name = await promptDialog('Save a copy of this song, with its samples, under a new name. The copy opens; the original stays as it was.', `${title} copy`, 'Save copy');
  if (!name) return false;
  try { await session.saveAs(name); toast(`Saved as “${name}”. You are working on the copy now.`); return true; }
  catch (err) { toast((err as Error).message); return false; }
}

// Named versions you keep, and the automatic copies made when the song opens
// and every ten minutes while you work. Restoring keeps what was open as a backup.
export async function versionsDialog(session: Session, toast: (t: string) => void) {
  const list = h('div.version-list', { role: 'list' });
  const dialog = h('dialog.songs.versions', { 'aria-label': 'Versions' },
    h('div.songs-head', {}, h('h2', {}, 'Versions'),
      h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.muted-text', {}, 'Named versions stay until you delete them. Automatic backups are made when the song opens and every ten minutes while you work; the last 20 are kept. Restoring one keeps the current song as a backup first.'),
    h('div.row', {},
      h('button.primary', { onclick: async () => {
        const name = await promptDialog('Name this version (for example “before mastering”).', '', 'Save version');
        if (!name) return;
        try { await session.saveVersion(name); toast(`Saved the version “${name}”.`); await fill(); } catch (err) { toast((err as Error).message); }
      } }, icon('plus'), 'Save a version…')),
    list);
  const fill = async () => {
    const all = await session.versions().catch(() => []);
    list.replaceChildren();
    if (!all.length) list.append(h('p.muted-text', {}, 'No versions or backups yet.'));
    for (const v of all) {
      const restore = h('button.small', { onclick: async () => {
        if (!await confirmDialog(`Put “${v.name}” from ${new Date(v.time).toLocaleString()} back as the song? What is open now is kept as a backup, and the undo history starts over.`, 'Restore')) return;
        try { await session.restore(v.file); toast(`Restored “${v.name}”.`); dialog.close(); } catch (err) { toast(`Could not restore: ${(err as Error).message}`); }
      } }, 'Restore');
      list.append(h('div.song-row', { role: 'listitem' },
        h('span.song-open', {}, h('span.song-title', {}, v.kind === 'version' ? v.name : 'Automatic backup'), h('span.song-when', {}, `${ago(v.time)} · ${new Date(v.time).toLocaleString()}`)),
        restore));
    }
  };
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  await session.flush();
  await fill();
  dialog.showModal();
}

export interface SongsExtras { title: () => string; relink?: () => void; missing?: () => number }

export async function songsDialog(session: Session, firstSound: () => TrackSound, toast: (t: string) => void, demo?: () => Song, midi?: () => Promise<boolean>, extras?: SongsExtras) {
  const list = h('div.song-list', { role: 'list' });
  const dialog = h('dialog.songs', { 'aria-label': 'Songs' },
    h('div.songs-head', {}, h('h2', {}, 'Songs'),
      h('button.icon-button', { onclick: () => dialog.close(), 'aria-label': 'Close' }, icon('close'))),
    h('p.where', {}, `Saved in ${files.where}`),
    extras ? h('div.row.song-actions', {},
      h('button', { title: keyNames('A copy of this song with its samples, under a new name (Ctrl+Shift+S)'), onclick: async () => { if (await saveAsDialog(session, extras.title(), toast)) dialog.close(); } }, 'Save as…'),
      h('button', { title: 'Named versions and automatic backups of this song', onclick: () => { dialog.close(); void versionsDialog(session, toast); } }, 'Versions…'),
      extras.relink && (extras.missing?.() ?? 0) > 0
        ? h('button.warn', { onclick: () => { dialog.close(); extras.relink!(); } }, `Relink ${extras.missing!()} missing sample${extras.missing!() > 1 ? 's' : ''}…`)
        : null) : null,
    list,
    h('div.row.end', {},
      h('button', {
        onclick: async () => {
          try {
            const id = await files.openFolder();
            if (id) { await session.open(id); dialog.close(); }
          } catch (err) { toast((err as Error).message); }
        },
      }, icon('folder'), 'Open folder…'),
      midi ? h('button', { title: 'Adds a MIDI file to this song as new tracks', onclick: async () => { if (await midi()) dialog.close(); } }, 'Import MIDI…') : null,
      demo ? h('button', { title: 'A finished example with drums, effects and automation, saved as a new song', onclick: async () => { try { await session.createFrom(demo()); dialog.close(); } catch (err) { toast((err as Error).message); } } }, 'Open the demo') : null,
      h('button.primary', { onclick: async () => { try { await session.create(firstSound()); dialog.close(); } catch (err) { toast((err as Error).message); } } }, icon('plus'), 'New song')));
  const render = (songs: SongEntry[]) => {
    list.replaceChildren();
    if (!songs.length) list.append(h('p.muted-text', {}, 'No songs yet.'));
    for (const s of songs) {
      const current = s.id === session.id;
      const open = h('button.song-open', { 'aria-current': current ? 'true' : 'false' },
        h('span.song-title', {}, s.title), h('span.song-when', {}, current ? 'open now' : ago(s.modified)));
      open.addEventListener('click', async () => {
        try { if (!current) await session.open(s.id); dialog.close(); } catch (err) { toast(`Could not open: ${(err as Error).message}`); }
      });
      const reveal = h('button.small.quiet', { title: mac ? 'Show in Finder' : 'Show in File Explorer' }, 'Show');
      reveal.addEventListener('click', () => void files.reveal(s.id));
      const del = h('button.small.quiet', { title: `Move to the ${binName}` }, 'Delete');
      del.addEventListener('click', async () => {
        if (!await confirmDialog(`Move “${s.title}” to the ${binName}?`, 'Delete')) return;
        try {
          await files.remove(s.id);
          if (current) {
            session.forget();     // its folder is in the Recycle Bin: nothing left to save
            const rest = (await files.list()).filter(x => x.id !== s.id);
            if (rest.length) await session.open(rest[0].id); else await session.create(firstSound());
          }
        } catch (err) { toast(`Could not delete: ${(err as Error).message}`); }
        render(await files.list());
      });
      list.append(h('div.song-row', { role: 'listitem' }, open, reveal, del));
    }
  };
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('keyup', e => e.stopPropagation());
  document.body.append(dialog);
  await session.flush();
  render(await files.list());
  dialog.showModal();
}
