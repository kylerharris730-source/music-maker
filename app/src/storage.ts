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
  readAudio(path: string): Promise<{ name: string; bytes: Uint8Array }>;   // any audio file on disk
  listAudio(dir: string): Promise<{ path: string; bytes: number }[]>;
}

declare global { interface Window { songFiles?: SongFiles } }

class BrowserFiles implements SongFiles {
  where = 'this browser';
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
  async backup() {}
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
  async readAudio(): Promise<{ name: string; bytes: Uint8Array }> { throw new Error('Reading files by path needs the desktop app'); }
  async listAudio(): Promise<{ path: string; bytes: number }[]> { throw new Error('Browsing folders needs the desktop app'); }
}

export const files: SongFiles = window.songFiles ?? new BrowserFiles();
