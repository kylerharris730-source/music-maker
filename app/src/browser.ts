// The sound browser: search, kinds, categories, favourites. Arrow keys step
// through the list, so you can keep playing while you audition.
import { h } from './dom';
import { categoryOrder, forgetRack, kindOf, type LibrarySound, type SoundKind } from './library';
import { contextMenu } from './ui/inline';

const kinds: [SoundKind | 'all', string, string][] = [
  ['all', 'All', 'Every sound'], ['fm', 'FM', 'The 160 DX7 and FM-1 sounds'], ['rack', 'Racks', 'Sounds built from modules: analog, wavetable, chip, plucked. Open one to take it apart'], ['recorded', 'Recorded', 'Real instruments, recorded note by note'],
];

export class SoundBrowser {
  readonly element: HTMLElement;
  private search: HTMLInputElement;
  private list: HTMLElement;
  private chips: HTMLElement;
  private kindBox: HTMLElement;
  private category = 'All';
  private kind: SoundKind | 'all' = 'all';
  private visible: LibrarySound[] = [];
  private favourites: Set<string>;
  selected: LibrarySound;

  constructor(private sounds: LibrarySound[], initial: LibrarySound, private onSelect: (s: LibrarySound) => void, private onForget: () => void = () => {}) {
    this.selected = initial;
    this.favourites = new Set(JSON.parse(localStorage.getItem('favourites') ?? '[]'));
    this.search = h('input.search', { type: 'search', 'aria-label': 'Search sounds' });
    this.search.addEventListener('input', () => this.render());
    this.search.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.step(e.key === 'ArrowDown' ? 1 : -1); }
      if (e.key === 'Escape') { this.search.value = ''; this.render(); this.search.blur(); }
      e.stopPropagation();   // typing a search must not play notes
    });
    this.search.addEventListener('keyup', e => e.stopPropagation());
    this.kindBox = h('div.segmented.sound-kinds', { role: 'group', 'aria-label': 'Kind of sound' });
    this.chips = h('div.chips', { role: 'tablist', 'aria-label': 'Categories' });
    this.list = h('div.sound-list', { role: 'listbox', 'aria-label': 'Sounds' });
    this.element = h('aside.browser', {}, this.search, this.kindBox, this.chips, this.list);
    this.refresh(sounds);
  }

  // The list changed: a rack was saved or forgotten.
  refresh(sounds: LibrarySound[]) {
    this.sounds = sounds;
    this.selected = sounds.find(s => s.id === this.selected.id) ?? sounds[0];
    this.search.placeholder = `Search ${sounds.length} sounds`;
    this.renderChips();
    this.render();
  }

  private renderChips() {
    this.kindBox.replaceChildren(...kinds.map(([kind, name, title]) => {
      const b = h('button', { 'aria-pressed': String(this.kind === kind), title }, name);
      b.addEventListener('click', () => { this.kind = kind; this.renderChips(); this.render(); });
      return b;
    }));
    this.chips.replaceChildren();
    const present = new Set(this.sounds.map(s => s.category));
    // A category this kind has none of stays where it is, greyed, so nothing moves.
    const here = new Set(this.sounds.filter(s => this.kind === 'all' || kindOf(s) === this.kind).map(s => s.category));
    if (this.category !== 'All' && this.category !== 'Favourites' && !here.has(this.category)) this.category = 'All';
    for (const c of ['All', 'Favourites', ...categoryOrder.filter(c => present.has(c))]) {
      const chip = h('button.chip', { role: 'tab', 'aria-selected': String(c === this.category), disabled: c !== 'All' && c !== 'Favourites' && !here.has(c) }, c);
      chip.addEventListener('click', () => { this.category = c; this.renderChips(); this.render(); });
      this.chips.append(chip);
    }
  }

  private matches(s: LibrarySound, words: string[]) {
    if (this.kind !== 'all' && kindOf(s) !== this.kind) return false;
    if (this.category === 'Favourites' && !this.favourites.has(s.id)) return false;
    if (this.category !== 'All' && this.category !== 'Favourites' && s.category !== this.category) return false;
    const text = `${s.name} ${s.category} ${s.also}`.toLowerCase();
    return words.every(w => text.includes(w));
  }

  render() {
    const words = this.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    this.visible = this.sounds.filter(s => this.matches(s, words));
    this.visible.sort((a, b) => categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category));
    this.list.replaceChildren();
    let lastCategory = '';
    for (const s of this.visible) {
      if (s.category !== lastCategory && (this.category === 'All' || this.category === 'Favourites')) {
        this.list.append(h('div.group', {}, s.category));
      }
      lastCategory = s.category;
      const star = h('button.star', {
        'aria-label': this.favourites.has(s.id) ? `Remove ${s.name} from favourites` : `Add ${s.name} to favourites`,
        'aria-pressed': String(this.favourites.has(s.id)),
      }, this.favourites.has(s.id) ? '★' : '☆');
      star.addEventListener('click', e => { e.stopPropagation(); this.toggleFavourite(s); });
      const row = h('div.sound', {
        role: 'option', 'aria-selected': String(s.id === this.selected.id), tabindex: '-1', title: s.about, dataset: { id: s.id },
      }, h('span.name', {}, s.name), h('span.meta', {}, s.from), star);
      row.addEventListener('click', () => this.select(s));
      if (s.mine) row.addEventListener('contextmenu', e => {
        e.preventDefault();
        contextMenu(e.clientX, e.clientY, [{ label: `Take “${s.name}” out of the library`, danger: true, action: () => { forgetRack(s.name); this.onForget(); } }]);
      });
      this.list.append(row);
    }
    if (!this.visible.length) this.list.append(h('div.empty', {}, 'No sounds match.'));
  }

  private toggleFavourite(s: LibrarySound) {
    if (this.favourites.has(s.id)) this.favourites.delete(s.id); else this.favourites.add(s.id);
    localStorage.setItem('favourites', JSON.stringify([...this.favourites]));
    this.render();
  }

  private mark(id: string | null) {
    for (const row of this.list.querySelectorAll<HTMLElement>('.sound')) row.setAttribute('aria-selected', String(row.dataset.id === id));
    if (id !== null) this.list.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  // Marks a sound as current without choosing it (when another track is selected).
  show(s: LibrarySound | null) { if (s) this.selected = s; this.mark(s?.id ?? null); }
  select(s: LibrarySound) { this.selected = s; this.mark(s.id); this.onSelect(s); }

  step(by: number) {
    if (!this.visible.length) return;
    const at = this.visible.findIndex(s => s.id === this.selected.id);
    const next = at < 0 ? 0 : Math.max(0, Math.min(this.visible.length - 1, at + by));
    this.select(this.visible[next]);
  }

  focusSearch() { this.search.focus(); this.search.select(); }
}
