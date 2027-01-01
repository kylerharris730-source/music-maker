// Small shared pieces: an in-place text editor (Electron has no prompt()),
// a confirm dialog, a context menu, and canvas sizing.
import { h } from '../dom';
import { keyNames } from '../platform.ts';
import type { AppState } from './state';

export function editInPlace(anchor: HTMLElement | DOMRect, value: string, done: (text: string | null) => void) {
  const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
  const input = h('input.inline-edit', { type: 'text', value, 'aria-label': 'Name' }) as HTMLInputElement;
  Object.assign(input.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${Math.max(120, r.width)}px`, height: `${Math.max(24, r.height)}px` });
  let finished = false;
  const finish = (text: string | null) => {
    if (finished) return;
    finished = true;
    input.remove();
    done(text);
  };
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(input.value);
    if (e.key === 'Escape') finish(null);
  });
  input.addEventListener('keyup', e => e.stopPropagation());
  input.addEventListener('blur', () => finish(input.value));
  document.body.append(input);
  input.focus();
  input.select();
}

export function confirmDialog(message: string, action: string): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = h('dialog.confirm', {},
      h('p', {}, message),
      h('div.row.end', {},
        h('button', { value: 'cancel', onclick: () => dialog.close('cancel') }, 'Cancel'),
        h('button.danger', { value: 'ok', onclick: () => dialog.close('ok') }, action)));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'ok'); });
    dialog.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Asks for a line of text; null if cancelled.
export function promptDialog(message: string, value: string, action: string): Promise<string | null> {
  return new Promise(resolve => {
    const input = h('input', { type: 'text', value, spellcheck: 'false' }) as HTMLInputElement;
    const dialog = h('dialog.confirm', {},
      h('form', { method: 'dialog' },
        h('p', {}, message), input,
        h('div.row.end', {},
          h('button', { type: 'button', onclick: () => dialog.close('cancel') }, 'Cancel'),
          h('button.primary', { value: 'ok' }, action))));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'ok' && input.value.trim() ? input.value.trim() : null); });
    dialog.addEventListener('keydown', e => e.stopPropagation());
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}

// The switch for the grid, beside each of its menus.
export function snapSwitch(state: AppState): { element: HTMLButtonElement; update: () => void } {
  const element = h('button.small.toggle', { title: 'Snap to the grid while dragging (N). Off: clips, their edges, notes and points go exactly where you put them. Holding Shift does that for one drag.' }, 'Snap') as HTMLButtonElement;
  element.addEventListener('click', () => { state.setSnapping(!state.snapping); element.blur(); });
  const update = () => element.setAttribute('aria-pressed', String(state.snapping));
  update();
  return { element, update };
}

export interface MenuItem { label: string; action: () => void; danger?: boolean; disabled?: boolean; hint?: string; title?: string }
// A string is a heading over what follows it; null, a line.
export function contextMenu(x: number, y: number, items: (MenuItem | string | null)[], className = '') {
  document.querySelector('.menu')?.remove();
  const menu = h('div.menu', { role: 'menu' });
  if (className) menu.classList.add(className);
  for (const item of items) {
    if (!item) { menu.append(h('div.menu-sep')); continue; }
    if (typeof item === 'string') { menu.append(h('div.menu-title', {}, item)); continue; }
    const b = h(`button.menu-item${item.danger ? '.danger' : ''}`, { role: 'menuitem', disabled: item.disabled ?? false, title: item.title },
      h('span', {}, item.label), item.hint ? h('kbd', {}, keyNames(item.hint)) : null);
    b.addEventListener('click', () => { close(); item.action(); });
    menu.append(b);
  }
  const close = () => { menu.remove(); window.removeEventListener('pointerdown', outside, true); };
  const outside = (e: Event) => { if (!menu.contains(e.target as Node)) close(); };
  window.addEventListener('pointerdown', outside, true);
  menu.addEventListener('keydown', e => { if (e.key === 'Escape') close(); e.stopPropagation(); });
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  (menu.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
}

// Keeps a canvas's pixels matched to its CSS size; calls draw on resize.
export function fitCanvas(canvas: HTMLCanvasElement, draw: () => void) {
  const fit = () => {
    const dpr = devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), hgt = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
    draw();
  };
  new ResizeObserver(fit).observe(canvas);
  return fit;
}

export function context2d(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const dpr = devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: canvas.width / dpr, h: canvas.height / dpr };
}

export const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
