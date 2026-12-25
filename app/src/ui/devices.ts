// Choosing an audio device by the name it gives itself, in the Audio panel,
// the sampler and Audio settings.
import { h } from '../dom';
import { Mic } from '../audio/mic.ts';

export interface DeviceSelect { element: HTMLSelectElement; update(): void }

// usual: what the empty choice is called.
export function deviceSelect(kind: 'audioinput' | 'audiooutput', usual: () => string, get: () => string, set: (name: string) => void): DeviceSelect {
  const what = kind === 'audioinput' ? 'Input' : 'Output';
  const element = h('select.device-select', { 'aria-label': what, title: kind === 'audioinput' ? 'Which input to record' : 'Where the song plays' }) as HTMLSelectElement;
  let names: string[] = [], shown = '';
  const draw = () => {
    const now = get();
    const list = [['', usual()], ...names.map(n => [n, n]), ...(now && !names.includes(now) ? [[now, `${now} (not connected)`]] : [])];
    const key = JSON.stringify(list);
    if (key !== shown) { shown = key; element.replaceChildren(...list.map(([v, text]) => h('option', { value: v }, text))); }
    if (element.value !== now) element.value = now;
  };
  const refresh = async () => {
    try { names = [...new Set((await Mic.devices(kind)).map(d => d.label).filter(Boolean))]; } catch { names = []; }
    draw();
  };
  element.addEventListener('pointerenter', () => void refresh());
  element.addEventListener('focus', () => void refresh());
  element.addEventListener('change', () => set(element.value));
  draw();
  void refresh();
  return { element, update: draw };
}

// A level meter that keeps its size. set() takes a peak, 0 to 1.
export function meterBar(title = 'Input level') {
  const fill = h('div.mic-level-fill');
  const el = h('div.mic-level', { title }, fill);
  return { el, set: (peak: number) => {
    const db = 20 * Math.log10(Math.max(peak, 1e-5));
    fill.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
    fill.classList.toggle('hot', peak > 0.9);
  } };
}
