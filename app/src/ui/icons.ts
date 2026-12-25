// Small line icons, drawn on a 20x20 grid.
import { s } from '../dom';

const paths: Record<string, string> = {
  play: 'M6 4 L16 10 L6 16 Z',
  stop: 'M5 5 H15 V15 H5 Z',
  record: 'M10 4.5 A5.5 5.5 0 1 1 9.99 4.5 Z',
  start: 'M5 4 V16 M15 4 L7 10 L15 16 Z',
  loop: 'M4 9 V8 A3 3 0 0 1 7 5 H15 M12.5 2.5 L15 5 L12.5 7.5 M16 11 V12 A3 3 0 0 1 13 15 H5 M7.5 12.5 L5 15 L7.5 17.5',
  punch: 'M4 4 V16 M16 4 V16 M7 10 H13 M4 4 H6 M4 16 H6 M16 4 H14 M16 16 H14',
  gear: 'M4 6 H9 M13 6 H16 M11 6 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0 M4 14 H6 M10 14 H16 M8 14 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0',
  metronome: 'M7 3 H13 L16 17 H4 Z M10 14 L14.5 5',
  undo: 'M5 8 H12 A4 4 0 0 1 12 16 H8 M8 4.5 L4.5 8 L8 11.5',
  redo: 'M15 8 H8 A4 4 0 0 0 8 16 H12 M12 4.5 L15.5 8 L12 11.5',
  plus: 'M10 4 V16 M4 10 H16',
  close: 'M5 5 L15 15 M15 5 L5 15',
  library: 'M4 4 V16 M8 4 V16 M12 4 L16 16',
  marker: 'M6 3 V17 M6 4 H14 L12 7 L14 10 H6',
  write: 'M3 15 C6 15 6 6 10 6 S14 12 17 9 M10 6 m-1.6 0 a1.6 1.6 0 1 0 3.2 0 a1.6 1.6 0 1 0 -3.2 0',
  capture: 'M10 3 V11 M6.5 7.5 L10 11 L13.5 7.5 M4 11 V16 H16 V11',
  folder: 'M3 6 V15 H17 V7 H9 L7.5 5 H3 Z',
  connect: 'M8 3 V7 M12 3 V7 M5.5 7 H14.5 V9.5 A4.5 4.5 0 0 1 5.5 9.5 Z M10 14 V17',
  export: 'M10 12 V3 M6.5 6.5 L10 3 L13.5 6.5 M4 11 V16 H16 V11',
};

export function icon(name: keyof typeof paths | string, label?: string): SVGSVGElement {
  const filled = name === 'play' || name === 'stop' || name === 'record';
  const el = s('svg', { viewBox: '0 0 20 20', width: 18, height: 18, class: `icon icon-${name}`, 'aria-hidden': label ? 'false' : 'true' },
    s('path', { d: paths[name] ?? '', fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 1.6,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) as SVGSVGElement;
  return el;
}
