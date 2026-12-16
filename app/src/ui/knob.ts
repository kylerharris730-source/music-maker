// A knob for one control: drag up or down (Shift: finer), wheel, arrow keys;
// double-click puts it back to its default. Switches become a dropdown.
import { h, s } from '../dom';
import { contextMenu, type MenuItem } from './inline';
import { formatParam, fromUnit, toUnit, type ParamSpec } from '../audio/params.ts';

export interface ControlOptions {
  spec: ParamSpec;
  label?: string;
  get: () => number;
  // gesture: a number shared by every call of one drag, so it is one undo step.
  set: (value: number, gesture: number) => void;
  automated?: () => boolean;       // drawn in the automation colour; the value follows the lane
  menu?: () => (MenuItem | null)[];
  size?: number;
}

let gestures = 0;
const sweep = 270;                  // degrees from fully left to fully right

function arc(r: number, from: number, to: number): string {
  const p = (deg: number) => {
    const a = (deg - 90) * Math.PI / 180;
    return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
  };
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  return `M ${p(from)} A ${r} ${r} 0 ${large} ${to > from ? 1 : 0} ${p(to)}`;
}

export interface Control { element: HTMLElement; update(): void }

export function control(o: ControlOptions): Control {
  return o.spec.options || o.spec.choices ? new Choice(o) : new Knob(o);
}

export class Knob implements Control {
  readonly element: HTMLElement;
  private o: ControlOptions;
  private track: SVGPathElement;
  private fill: SVGPathElement;
  private pointer: SVGLineElement;
  private valueText: HTMLElement;
  private dial: HTMLElement;
  private shown = NaN;

  constructor(o: ControlOptions) {
    this.o = o;
    const size = o.size ?? 38, r = size / 2 - 4;
    this.track = s('path', { d: arc(r, -sweep / 2, sweep / 2), class: 'knob-track' }) as SVGPathElement;
    this.fill = s('path', { class: 'knob-fill' }) as SVGPathElement;
    this.pointer = s('line', { x1: 0, y1: 0, x2: 0, y2: -r + 2, class: 'knob-pointer' }) as SVGLineElement;
    const svg = s('svg', { viewBox: `${-size / 2} ${-size / 2} ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
      this.track, this.fill, this.pointer);
    this.valueText = h('span.knob-value');
    this.dial = h('div.knob-dial', { role: 'slider', tabindex: '0', 'aria-label': o.label ?? o.spec.name }, svg);
    this.element = h('div.knob', { title: `${o.label ?? o.spec.name}: drag, scroll or use the arrow keys. Double-click to reset.` },
      this.dial, h('span.knob-label', {}, o.label ?? o.spec.name), this.valueText);
    this.bind();
    this.update();
  }

  private value() { return this.o.get(); }

  update() {
    const v = this.value();
    const automated = this.o.automated?.() ?? false;
    this.element.classList.toggle('automated', automated);
    if (v === this.shown) return;
    this.shown = v;
    const spec = this.o.spec;
    const u = Math.min(1, Math.max(0, toUnit(spec, v)));
    // Controls centred on zero (pan, EQ gains) fill out from the middle.
    const centred = spec.min < 0 && spec.max > 0 && spec.unit !== 'dB' || (spec.unit === 'dB' && spec.min === -spec.max);
    const zero = centred ? toUnit(spec, 0) : 0;
    const a0 = -sweep / 2 + zero * sweep, a1 = -sweep / 2 + u * sweep;
    const r = (this.o.size ?? 38) / 2 - 4;
    this.fill.setAttribute('d', Math.abs(a1 - a0) < 0.5 ? '' : arc(r, Math.min(a0, a1), Math.max(a0, a1)));
    this.pointer.setAttribute('transform', `rotate(${a1})`);
    const text = formatParam(spec, v);
    this.valueText.textContent = text;
    this.dial.setAttribute('aria-valuetext', text);
    this.dial.setAttribute('aria-valuenow', String(+v.toFixed(3)));
  }

  private commit(u: number, gesture: number) {
    const v = fromUnit(this.o.spec, u);
    this.o.set(+v.toPrecision(6), gesture);
  }

  private bind() {
    const spec = this.o.spec;
    this.dial.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.dial.focus();
      this.dial.setPointerCapture(e.pointerId);
      const gesture = ++gestures;
      const y0 = e.clientY, u0 = toUnit(spec, this.value());
      const move = (m: PointerEvent) => {
        const range = m.shiftKey ? 900 : 180;    // pixels for the whole sweep
        this.commit(u0 + (y0 - m.clientY) / range, gesture);
      };
      const up = () => { this.dial.removeEventListener('pointermove', move); this.dial.removeEventListener('pointerup', up); };
      this.dial.addEventListener('pointermove', move);
      this.dial.addEventListener('pointerup', up);
    });
    this.dial.addEventListener('dblclick', () => this.o.set(spec.def, ++gestures));
    this.dial.addEventListener('wheel', e => {
      e.preventDefault();
      e.stopPropagation();
      this.commit(toUnit(spec, this.value()) - Math.sign(e.deltaY) * (e.shiftKey ? 0.005 : 0.02), ++gestures);
    }, { passive: false });
    // Arrow presses in a row on one knob are one undo step.
    let keyGesture = 0;
    this.dial.addEventListener('focus', () => { keyGesture = ++gestures; });
    this.dial.addEventListener('keydown', e => {
      const unit = spec.integer ? 1 / (spec.max - spec.min) : 0;
      const step = Math.max(unit, e.shiftKey ? 0.1 : 0.01);
      const u = toUnit(spec, this.value());
      let next: number | null = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = u + step;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = u - step;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 1;
      else if (e.key === 'Delete' || e.key === 'Backspace') { this.o.set(spec.def, ++gestures); }
      else return;
      e.preventDefault();
      e.stopPropagation();
      if (next !== null) this.commit(next, keyGesture);
    });
    this.dial.addEventListener('contextmenu', e => {
      e.preventDefault();
      contextMenu(e.clientX, e.clientY, [
        { label: `Reset to ${formatParam(spec, spec.def)}`, action: () => this.o.set(spec.def, ++gestures) },
        ...(this.o.menu?.() ?? []),
      ]);
    });
  }
}

// A switch or list of values, as a dropdown.
class Choice implements Control {
  readonly element: HTMLElement;
  private select: HTMLSelectElement;
  private o: ControlOptions;
  constructor(o: ControlOptions) {
    this.o = o;
    const spec = o.spec;
    const items: [number, string][] = spec.choices ?? spec.options!.map((name, i) => [spec.min + i, name]);
    this.select = h('select', { 'aria-label': o.label ?? spec.name },
      ...items.map(([v, name]) => h('option', { value: String(v) }, name))) as HTMLSelectElement;
    this.select.addEventListener('change', () => o.set(Number(this.select.value), ++gestures));
    this.element = h('label.knob.choice', {}, this.select, h('span.knob-label', {}, o.label ?? spec.name));
    this.update();
  }
  update() {
    const v = this.o.get();
    const options = Array.from(this.select.options);
    const best = options.reduce((a, b) => Math.abs(Number(b.value) - v) < Math.abs(Number(a.value) - v) ? b : a, options[0]);
    if (document.activeElement !== this.select) this.select.value = best.value;
  }
}

// A small on/off switch for an effect.
export function powerButton(label: string, get: () => boolean, set: (on: boolean) => void): Control {
  const b = h('button.power', { 'aria-label': `${label} on`, title: `Turn ${label} on or off` }) as HTMLButtonElement;
  b.addEventListener('click', () => set(!get()));
  const update = () => b.setAttribute('aria-pressed', String(get()));
  update();
  return { element: b, update };
}
