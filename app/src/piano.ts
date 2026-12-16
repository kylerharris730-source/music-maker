// The on-screen keyboard, and the computer keyboard as a piano (as GarageBand's
// Musical Typing: A W S E D F T G Y H U J K O L P ; ').
import { h } from './dom';
import type { Notes } from './notes';

const typing: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9,
  KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17,
};
const typingLabel: Record<number, string> = {};
for (const [code, offset] of Object.entries(typing))
  typingLabel[offset] = code === 'Semicolon' ? ';' : code === 'Quote' ? "'" : code.slice(3);

const isBlack = (n: number) => [1, 3, 6, 8, 10].includes(n % 12);
export const noteName = (n: number) =>
  ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][n % 12] + (Math.floor(n / 12) - 1);

export interface PianoOptions {
  low: number;
  high: number;
  notes: Notes;
  getVelocity: () => number;
}

export class Piano {
  readonly element: HTMLElement;
  private keys = new Map<number, HTMLElement>();
  private typingBase = 60;
  private pointerNotes = new Map<number, number>();

  constructor(private o: PianoOptions) {
    this.element = h('div.piano', { role: 'group', 'aria-label': 'Piano keyboard' });
    const whites = [];
    for (let n = o.low; n <= o.high; n++) if (!isBlack(n)) whites.push(n);
    const width = 100 / whites.length;
    let w = 0;
    for (let n = o.low; n <= o.high; n++) {
      const black = isBlack(n);
      const key = h(`div.key.${black ? 'black' : 'white'}`, { dataset: { note: String(n) } },
        h('span.label'), n % 12 === 0 ? h('span.octave', {}, noteName(n)) : null);
      key.style.left = `${(black ? w - 0.32 : w) * width}%`;
      key.style.width = `${(black ? 0.64 : 1) * width}%`;
      if (!black) w++;
      this.keys.set(n, key);
      this.element.append(key);
    }
    this.element.addEventListener('pointerdown', e => this.pointerDown(e));
    this.element.addEventListener('pointermove', e => this.pointerMove(e));
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'])
      this.element.addEventListener(end, e => this.pointerUp(e as PointerEvent));
    this.showTyping();
  }

  setDown(note: number, down: boolean) { this.keys.get(note)?.classList.toggle('down', down); }

  get typingOctave() { return this.typingBase / 12 - 1; }
  shiftTyping(octaves: number) {
    const next = this.typingBase + octaves * 12;
    if (next < 12 || next > 108) return;
    this.typingBase = next;
    this.showTyping();
  }

  private typed = new Map<string, number>();   // physical key -> the note it pressed

  // Each returns true if the key belongs to the piano.
  keyDown(e: KeyboardEvent): boolean {
    const offset = typing[e.code];
    if (offset === undefined) return false;
    if (!e.repeat && !this.typed.has(e.code)) {
      const note = this.typingBase + offset;
      this.typed.set(e.code, note);
      this.o.notes.press(note, this.o.getVelocity(), e.timeStamp);
    }
    return true;
  }
  keyUp(e: KeyboardEvent): boolean {
    if (typing[e.code] === undefined) return false;
    const note = this.typed.get(e.code);
    if (note !== undefined) {
      this.typed.delete(e.code);
      this.o.notes.release(note, e.timeStamp);
    }
    return true;
  }
  releaseTyped() {
    for (const note of this.typed.values()) this.o.notes.release(note);
    this.typed.clear();
  }

  private showTyping() {
    for (const [n, key] of this.keys) {
      const label = key.querySelector('.label')!;
      const offset = n - this.typingBase;
      label.textContent = typingLabel[offset] ?? '';
      key.classList.toggle('typing', offset in typingLabel);
    }
  }

  private noteAt(x: number, y: number): { note: number; velocity: number } | null {
    const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('.key');
    if (!el || !this.element.contains(el)) return null;
    const r = el.getBoundingClientRect();
    // Nearer the player, louder: 40 at the back of the key, 127 at the front.
    const depth = Math.min(1, Math.max(0, (y - r.top) / r.height));
    return { note: Number(el.dataset.note), velocity: Math.round(40 + depth * 87) };
  }

  private pointerDown(e: PointerEvent) {
    const hit = this.noteAt(e.clientX, e.clientY);
    if (!hit) return;
    this.element.setPointerCapture(e.pointerId);
    this.pointerNotes.set(e.pointerId, hit.note);
    this.o.notes.press(hit.note, hit.velocity, e.timeStamp);
  }
  private pointerMove(e: PointerEvent) {
    const current = this.pointerNotes.get(e.pointerId);
    if (current === undefined) return;
    const hit = this.noteAt(e.clientX, e.clientY);
    if (!hit || hit.note === current) return;
    this.o.notes.release(current, e.timeStamp);
    this.pointerNotes.set(e.pointerId, hit.note);
    this.o.notes.press(hit.note, hit.velocity, e.timeStamp);
  }
  private pointerUp(e: PointerEvent) {
    const current = this.pointerNotes.get(e.pointerId);
    if (current === undefined) return;
    this.pointerNotes.delete(e.pointerId);
    this.o.notes.release(current, e.timeStamp);
  }
}
