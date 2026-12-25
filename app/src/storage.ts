// Songs on disk. In the desktop app each song is a folder in
// Documents\Music Maker holding song.json and backups/. In a plain browser
// (npm run dev) they live in localStorage instead.
export interface SongEntry { id: string; title: string; modified: number }

export interface SongFiles {
  where: string;
  list(): Promise<SongEntry[]>;
  read(id: string): Promise<string>;
  write(id: string, text: string): Promise<void>;
  create(title: string): Promise<string>;          // returns the new id
  rename(id: string, title: string): Promise<string>;
  backup(id: string): Promise<void>;
  remove(id: string): Promise<void>;               // to the Recycle Bin
  reveal(id: string): Promise<void>;
  openFolder(): Promise<string | null>;            // pick a song folder elsewhere
  writeSample(id: string, file: string, bytes: Uint8Array): Promise<void>;
  readSample(id: string, file: string): Promise<Uint8Array>;
  // A recording, written to disk as it is made. header: the WAV's first 44 bytes, for what there is of it.
  partStart(id: string, file: string, header: Uint8Array): Promise<void>;
  partPlace(id: string, file: string, place: string): Promise<void>;      // where in the song it is being made
  partAppend(id: string, file: string, bytes: Uint8Array): Promise<void>;
  partFinish(id: string, file: string, header: Uint8Array): Promise<void>;
  partDrop(id: string, file: string): Promise<void>;
  recoverParts(id: string): Promise<{ file: string; place: string | null }[]>;     // recordings a crash cut short, now whole files
  readAudio(path: string): Promise<{ name: string; bytes: Uint8Array }>;   // any audio file on disk
  listAudio(dir: string): Promise<{ path: string; bytes: number }[]>;
  saveVersion(id: string, name: string): Promise<void>;          // a named copy, kept until deleted by hand
  versions(id: string): Promise<SongVersion[]>;                  // named versions and automatic backups, newest first
  readVersion(id: string, file: string): Promise<string>;
  copy(id: string, title: string, text: string): Promise<string>; // Save As: a new song with this text and the samples
  chooseAudio(title?: string): Promise<{ name: string; bytes: Uint8Array } | null>;
  chooseFolder(title?: string): Promise<string | null>;           // null where folders cannot be browsed
  // Sampler kits: kit.json and its WAVs, for use in any song.
  saveKit(name: string, json: string, files: KitFile[]): Promise<void>;
  listKits(): Promise<{ name: string; modified: number }[]>;
  readKit(name: string): Promise<{ json: string; files: KitFile[] }>;
  revealKits(): Promise<unknown>;
}
export interface KitFile { name: string; bytes: Uint8Array }

const toBase64 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromBase64 = (t: string) => Uint8Array.from(atob(t), c => c.charCodeAt(0));

export interface SongVersion { file: string; kind: 'version' | 'backup'; name: string; time: number }

declare global { interface Window { songFiles?: SongFiles } }

class BrowserFiles implements SongFiles {
  where = 'this browser';
  // Kits in a browser: in local storage, which holds a few megabytes.
  async saveKit(name: string, json: string, files: KitFile[]) {
    try { localStorage.setItem(`kit:${name}`, JSON.stringify({ json, files: files.map(f => ({ name: f.name, b64: toBase64(f.bytes) })), modified: Date.now() })); }
    catch { throw new Error('This browser has no room for that kit; the desktop app keeps kits as files'); }
  }
  async listKits() {
    const out: { name: string; modified: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith('kit:')) out.push({ name: k.slice(4), modified: JSON.parse(localStorage.getItem(k)!).modified ?? 0 });
    }
    return out.sort((a, b) => b.modified - a.modified);
  }
  async readKit(name: string) {
    const t = localStorage.getItem(`kit:${name}`);
    if (!t) throw new Error('No such kit');
    const k = JSON.parse(t) as { json: string; files: { name: string; b64: string }[] };
    return { json: k.json, files: k.files.map(f => ({ name: f.name, bytes: fromBase64(f.b64) })) };
  }
  async revealKits() { return null; }
  private key = (id: string) => `song:${id}`;
  async list() {
    const out: SongEntry[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (!k.startsWith('song:')) continue;
      try {
        const s = JSON.parse(localStorage.getItem(k)!);
        out.push({ id: k.slice(5), title: s.title, modified: Number(localStorage.getItem(`modified:${k.slice(5)}`) ?? 0) });
      } catch { /* skip damaged entries */ }
    }
    return out.sort((a, b) => b.modified - a.modified);
  }
  async read(id: string) {
    const t = localStorage.getItem(this.key(id));
    if (t === null) throw new Error('Song not found');
    return t;
  }
  async write(id: string, text: string) {
    localStorage.setItem(this.key(id), text);
    localStorage.setItem(`modified:${id}`, String(Date.now()));
  }
  async create(title: string) {
    const taken = new Set((await this.list()).map(s => s.id));
    let id = title, n = 2;
    while (taken.has(id)) id = `${title} ${n++}`;
    return id;
  }
  async rename(id: string) { return id; }
  async backup(id: string) { if (localStorage.getItem(this.key(id)) !== null) this.keep(id, 'backup', 'Automatic backup'); }
  async remove(id: string) { localStorage.removeItem(this.key(id)); localStorage.removeItem(`modified:${id}`); }
  async reveal() {}
  async openFolder() { return null; }
  // In a plain browser samples last only until the page reloads.
  private sampleBytes = new Map<string, Uint8Array>();
  async writeSample(id: string, file: string, bytes: Uint8Array) { this.sampleBytes.set(`${id}/${file}`, bytes); }
  async readSample(id: string, file: string) {
    const b = this.sampleBytes.get(`${id}/${file}`);
    if (!b) throw new Error('Samples are kept only in the desktop app');
    return b;
  }
  private parts = new Map<string, Uint8Array[]>();
  async partStart(id: string, file: string, header: Uint8Array) { this.parts.set(`${id}/${file}`, [header]); }
  async partPlace() { /* a closed page keeps no recording */ }
  async partAppend(id: string, file: string, bytes: Uint8Array) { this.parts.get(`${id}/${file}`)?.push(bytes); }
  async partFinish(id: string, file: string, header: Uint8Array) {
    const list = this.parts.get(`${id}/${file}`);
    if (!list) throw new Error('That recording is not being written');
    list[0] = header;
    const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const b of list) { out.set(b, at); at += b.length; }
    this.parts.delete(`${id}/${file}`);
    await this.writeSample(id, file, out);
  }
  async partDrop(id: string, file: string) { this.parts.delete(`${id}/${file}`); }
  async recoverParts() { return []; }
  // Versions in a plain browser: a list per song in localStorage.
  private versionKey = (id: string) => `versions:${id}`;
  private versionList(id: string): (SongVersion & { text: string })[] {
    try { return JSON.parse(localStorage.getItem(this.versionKey(id)) ?? '[]'); } catch { return []; }
  }
  private keep(id: string, kind: SongVersion['kind'], name: string) {
    const text = localStorage.getItem(this.key(id));
    if (text === null) throw new Error('The song has not been saved yet');
    const time = Date.now();
    let list = [{ file: `${kind}:${time}`, kind, name, time, text }, ...this.versionList(id)];
    const backups = list.filter(v => v.kind === 'backup');
    if (backups.length > 20) list = list.filter(v => v.kind !== 'backup' || backups.indexOf(v) < 20);
    localStorage.setItem(this.versionKey(id), JSON.stringify(list));
  }
  async saveVersion(id: string, name: string) { this.keep(id, 'version', name); }
  async versions(id: string) { return this.versionList(id).map(({ text: _t, ...v }) => v); }
  async readVersion(id: string, file: string) {
    const v = this.versionList(id).find(x => x.file === file);
    if (!v) throw new Error('Version not found');
    return v.text;
  }
  async copy(_id: string, title: string, text: string) {
    const id = await this.create(title);
    await this.write(id, text);
    return id;
  }
  chooseAudio(): Promise<{ name: string; bytes: Uint8Array } | null> {
    return new Promise(resolve => {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*', hidden: true });
      document.body.append(input);
      input.addEventListener('change', async () => {
        const f = input.files?.[0];
        input.remove();
        resolve(f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : null);
      });
      input.addEventListener('cancel', () => { input.remove(); resolve(null); });
      input.click();
    });
  }
  async chooseFolder() { return null; }
  async readAudio(): Promise<{ name: string; bytes: Uint8Array }> { throw new Error('Reading files by path needs the desktop app'); }
  async listAudio(): Promise<{ path: string; bytes: number }[]> { throw new Error('Browsing folders needs the desktop app'); }
}

export const files: SongFiles = window.songFiles ?? new BrowserFiles();
