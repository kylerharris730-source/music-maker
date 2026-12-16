// The sound browser: search, categories, favourites. Arrow keys step through
// the list, so you can keep playing while you audition.
import { h } from './dom';
import { categoryOrder, type Sound } from './library';

export class SoundBrowser {
  readonly element: HTMLElement;
  private search: HTMLInputElement;
  private list: HTMLElement;
  private chips: HTMLElement;
  private category = 'All';
  private visible: Sound[] = [];
  private favourites: Set<string>;
  selected: Sound;

  constructor(private sounds: Sound[], initial: Sound, private onSelect: (s: Sound) => void) {
    this.selected = initial;
    this.favourites = new Set(JSON.parse(localStorage.getItem('favourites') ?? '[]'));
    this.search = h('input.search', { type: 'search', placeholder: 'Search 160 sounds', 'aria-label': 'Search sounds' });
    this.search.addEventListener('input', () => this.render());
    this.search.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.step(e.key === 'ArrowDown' ? 1 : -1); }
      if (e.key === 'Escape') { this.search.value = ''; this.render(); this.search.blur(); }
      e.stopPropagation();   // typing a search must not play notes
    });
    this.search.addEventListener('keyup', e => e.stopPropagation());
    this.chips = h('div.chips', { role: 'tablist', 'aria-label': 'Categories' });
    this.list = h('div.sound-list', { role: 'listbox', 'aria-label': 'Sounds' });
    this.element = h('aside.browser', {}, this.search, this.chips, this.list);
    this.renderChips();
    this.render();
  }

  private renderChips() {
    this.chips.replaceChildren();
    const present = new Set(this.sounds.map(s => s.category));
    for (const c of ['All', 'Favourites', ...categoryOrder.filter(c => present.has(c))]) {
      const chip = h('button.chip', { role: 'tab', 'aria-selected': String(c === this.category) }, c);
      chip.addEventListener('click', () => { this.category = c; this.renderChips(); this.render(); });
      this.chips.append(chip);
    }
  }

  private matches(s: Sound, query: string) {
    if (this.category === 'Favourites' && !this.favourites.has(s.id)) return false;
    if (this.category !== 'All' && this.category !== 'Favourites' && s.category !== this.category) return false;
    if (!query) return true;
    return [s.name, s.original ?? '', s.category, s.bankName].some(t => t.toLowerCase().includes(query));
  }

  render() {
    const query = this.search.value.trim().toLowerCase();
    this.visible = this.sounds.filter(s => this.matches(s, query));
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
      const origin = s.original && s.original.replace(/\s+/g, ' ').trim().toUpperCase() !== s.name.toUpperCase()
        ? `was ${s.original.replace(/\s+/g, ' ').trim()}` : '';
      const row = h('div.sound', {
        role: 'option', 'aria-selected': String(s === this.selected), tabindex: '-1', dataset: { id: s.id },
      }, h('span.name', {}, s.name), h('span.meta', {}, [s.bankName.replace('FM-1 ', ''), origin].filter(Boolean).join(' · ')), star);
      row.addEventListener('click', () => this.select(s));
      this.list.append(row);
    }
    if (!this.visible.length) this.list.append(h('div.empty', {}, 'No sounds match.'));
  }

  private toggleFavourite(s: Sound) {
    if (this.favourites.has(s.id)) this.favourites.delete(s.id); else this.favourites.add(s.id);
    localStorage.setItem('favourites', JSON.stringify([...this.favourites]));
    this.render();
  }

  // Marks a sound as current without choosing it (when another track is selected).
  show(s: Sound | null) {
    if (s) this.selected = s;
    for (const row of this.list.querySelectorAll<HTMLElement>('.sound'))
      row.setAttribute('aria-selected', String(!!s && row.dataset.id === s.id));
    if (s) this.list.querySelector<HTMLElement>(`[data-id="${CSS.escape(s.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  select(s: Sound) {
    this.selected = s;
    for (const row of this.list.querySelectorAll<HTMLElement>('.sound'))
      row.setAttribute('aria-selected', String(row.dataset.id === s.id));
    this.list.querySelector<HTMLElement>(`[data-id="${CSS.escape(s.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    this.onSelect(s);
  }

  step(by: number) {
    if (!this.visible.length) return;
    const at = this.visible.indexOf(this.selected);
    const next = at < 0 ? 0 : Math.max(0, Math.min(this.visible.length - 1, at + by));
    this.select(this.visible[next]);
  }

  focusSearch() { this.search.focus(); this.search.select(); }
}
