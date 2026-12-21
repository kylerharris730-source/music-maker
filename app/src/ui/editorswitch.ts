// The Steps / Piano roll switch in both editors' toolbars, for tracks that can
// use either. Each track remembers its choice.
import { h } from '../dom';
import { canStep } from '../audio/drums.ts';
import type { AppState } from './state';

export function editorSwitch(state: AppState, steps: boolean): { element: HTMLElement; update: () => void } {
  const button = (label: string, value: boolean, title: string) => h('button', {
    'aria-pressed': String(steps === value), title,
    onclick: () => {
      const t = state.editingRegion?.track;
      if (!t || steps === value) return;
      state.selectedNotes.clear();
      state.history.setView({ steps: { ...state.song.view.steps, [t.id]: value } });
    },
  }, label);
  const element = h('div.segmented.small-seg', { role: 'group', 'aria-label': 'Editor' },
    button('Steps', true, 'Step grid: a row per drum, click to add hits'), button('Piano roll', false, 'Piano roll: notes of any length, anywhere'));
  return { element, update: () => { element.hidden = !canStep(state.editingRegion?.track); } };
}
