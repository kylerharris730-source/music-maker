// Picking a colour for a track, a region or a section: a few that suit the
// dark background, any other, or the usual one again.
import { h } from '../dom';

export const palette = [
  '#5fb3a1', '#6c9bd2', '#a387d6', '#d2799a', '#d9a15a', '#86b55f', '#57b3c9', '#d98a5a',
  '#e06c6c', '#d9c25a', '#6fcf97', '#7f8fe0', '#c77dcf', '#e39ac0', '#a9b2bd', '#9c7b5e',
];

export function colorMenu(x: number, y: number, now: string | undefined, usual: string, pick: (color: string | null) => void) {
  document.querySelector('.menu')?.remove();
  const close = () => { menu.remove(); window.removeEventListener('pointerdown', outside, true); };
  const outside = (e: Event) => { if (!menu.contains(e.target as Node)) close(); };
  const swatch = (c: string) => h('button.swatch', {
    style: { background: c }, 'aria-label': `Colour ${c}`, 'aria-pressed': String(c === now), onclick: () => { close(); pick(c); },
  });
  const other = h('input', { type: 'color', value: now ?? usual, 'aria-label': 'Another colour' }) as HTMLInputElement;
  other.addEventListener('change', () => { close(); pick(other.value); });
  const menu = h('div.menu.color-menu', {},
    h('div.swatches', {}, ...palette.map(swatch)),
    h('div.row', {}, h('label.row', {}, other, 'Another…'),
      h('button.small.quiet', { disabled: now === undefined, onclick: () => { close(); pick(null); } }, 'Usual colour')));
  menu.addEventListener('keydown', e => { if (e.key === 'Escape') close(); e.stopPropagation(); });
  window.addEventListener('pointerdown', outside, true);
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  (menu.querySelector('button') as HTMLElement).focus();
}
