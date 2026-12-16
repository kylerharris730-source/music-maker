// Draws a DX7 algorithm: which operators modulate which, and which you hear.
// Uses the same routing table as engine/src/fm_core.cpp.
import { s } from './dom';

const table = [
  [0xc1, 0x11, 0x11, 0x14, 0x01, 0x14], [0x01, 0x11, 0x11, 0x14, 0xc1, 0x14], [0xc1, 0x11, 0x14, 0x01, 0x11, 0x14],
  [0x41, 0x11, 0x94, 0x01, 0x11, 0x14], [0xc1, 0x14, 0x01, 0x14, 0x01, 0x14], [0x41, 0x94, 0x01, 0x14, 0x01, 0x14],
  [0xc1, 0x11, 0x05, 0x14, 0x01, 0x14], [0x01, 0x11, 0xc5, 0x14, 0x01, 0x14], [0x01, 0x11, 0x05, 0x14, 0xc1, 0x14],
  [0x01, 0x05, 0x14, 0xc1, 0x11, 0x14], [0xc1, 0x05, 0x14, 0x01, 0x11, 0x14], [0x01, 0x05, 0x05, 0x14, 0xc1, 0x14],
  [0xc1, 0x05, 0x05, 0x14, 0x01, 0x14], [0xc1, 0x05, 0x11, 0x14, 0x01, 0x14], [0x01, 0x05, 0x11, 0x14, 0xc1, 0x14],
  [0xc1, 0x11, 0x02, 0x25, 0x05, 0x14], [0x01, 0x11, 0x02, 0x25, 0xc5, 0x14], [0x01, 0x11, 0x11, 0xc5, 0x05, 0x14],
  [0xc1, 0x14, 0x14, 0x01, 0x11, 0x14], [0x01, 0x05, 0x14, 0xc1, 0x14, 0x14], [0x01, 0x14, 0x14, 0xc1, 0x14, 0x14],
  [0xc1, 0x14, 0x14, 0x14, 0x01, 0x14], [0xc1, 0x14, 0x14, 0x01, 0x14, 0x04], [0xc1, 0x14, 0x14, 0x14, 0x04, 0x04],
  [0xc1, 0x14, 0x14, 0x04, 0x04, 0x04], [0xc1, 0x05, 0x14, 0x01, 0x14, 0x04], [0x01, 0x05, 0x14, 0xc1, 0x14, 0x04],
  [0x04, 0xc1, 0x11, 0x14, 0x01, 0x14], [0xc1, 0x14, 0x01, 0x14, 0x04, 0x04], [0x04, 0xc1, 0x11, 0x14, 0x04, 0x04],
  [0xc1, 0x14, 0x04, 0x04, 0x04, 0x04], [0xc4, 0x04, 0x04, 0x04, 0x04, 0x04],
];

interface Graph { targets: number[][]; carriers: number[]; feedback: [number, number] }

// Ops are listed OP6 first. A bus collects one or more operators' outputs until
// the next operator reads it.
function routing(algorithm: number): Graph {
  const flags = table[algorithm];
  const targets: number[][] = [[], [], [], [], [], []];
  const buses: number[][] = [[], [], []];
  const carriers: number[] = [];
  let loopStart = -1, loopEnd = -1;
  flags.forEach((f, op) => {
    const inBus = (f >> 4) & 3, outBus = f & 3, add = (f & 4) !== 0;
    if (inBus) for (const m of buses[inBus]) targets[m].push(op);
    if (outBus === 0) { if (add) carriers.push(op); }
    else buses[outBus] = add ? [...buses[outBus], op] : [op];
    if (f & 0x40) loopStart = op;
    if (f & 0x80) loopEnd = op;
  });
  return { targets, carriers, feedback: [loopEnd, loopStart] };
}

// mask: which operators sound (bit 5 = OP1 .. bit 0 = OP6, the DX7's switches).
// selected: the operator (1..6) being edited, outlined. Each operator's box
// carries data-op with its number, for clicks.
export function drawAlgorithm(algorithm: number, feedback: number, mask = 63, selected = 0): SVGSVGElement {
  const g = routing(algorithm & 31);
  // Height: how far each operator sits above the output.
  const depth = new Array(6).fill(0);
  for (let pass = 0; pass < 6; pass++)
    for (let op = 0; op < 6; op++)
      for (const t of g.targets[op]) depth[op] = Math.max(depth[op], depth[t] + 1);
  // Columns: carriers left to right as OP1..OP6, each modulator above its first target.
  const column = new Array(6).fill(-1);
  let next = 0;
  const place = (op: number, at: number) => {
    if (column[op] >= 0) return;
    column[op] = Math.max(at, next - (depth[op] > 0 ? 1 : 0));
    next = Math.max(next, column[op] + 1);
    const sources = [5, 4, 3, 2, 1, 0].filter(m => g.targets[m].includes(op));
    sources.forEach((m, i) => place(m, column[op] + i));
  };
  for (const c of [...g.carriers].reverse()) place(c, next);
  for (let op = 5; op >= 0; op--) if (column[op] < 0) place(op, next);

  const cols = Math.max(...column) + 1, rows = Math.max(...depth) + 1;
  const cell = 34, pad = 10, box = 24;
  const width = cols * cell + pad * 2, height = rows * cell + pad * 2 + 10;
  const cx = (op: number) => pad + column[op] * cell + cell / 2;
  const cy = (op: number) => pad + (rows - 1 - depth[op]) * cell + cell / 2;

  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, class: 'algorithm', role: 'img',
    'aria-label': `Algorithm ${algorithm + 1}` }) as SVGSVGElement;
  for (let op = 0; op < 6; op++)
    for (const t of g.targets[op])
      svg.append(s('line', { x1: cx(op), y1: cy(op) + box / 2, x2: cx(t), y2: cy(t) - box / 2, class: 'wire' }));
  const outY = height - 6;
  for (const c of g.carriers) svg.append(s('line', { x1: cx(c), y1: cy(c) + box / 2, x2: cx(c), y2: outY, class: 'wire out' }));
  svg.append(s('line', { x1: Math.min(...g.carriers.map(cx)), y1: outY, x2: Math.max(...g.carriers.map(cx)) + 0.01, y2: outY, class: 'wire out' }));

  const [from, to] = g.feedback;
  if (from >= 0 && to >= 0) {
    const x = Math.max(cx(from), cx(to)) + box / 2 + 5;
    svg.append(s('path', {
      d: `M ${cx(from) + box / 2} ${cy(from)} H ${x} V ${cy(to) - box / 2 - 5} H ${cx(to)} V ${cy(to) - box / 2}`,
      class: `wire feedback${feedback ? '' : ' off'}`,
    }));
  }
  for (let op = 0; op < 6; op++) {
    const carrier = g.carriers.includes(op);
    const n = 6 - op;
    const on = (mask >> op) & 1;
    const rect = s('rect', { x: cx(op) - box / 2, y: cy(op) - box / 2, width: box, height: box, rx: 5,
      class: `op${carrier ? ' carrier' : ''}${on ? '' : ' off'}${n === selected ? ' selected' : ''}` });
    const label = s('text', { x: cx(op), y: cy(op) + 4, 'text-anchor': 'middle' });
    label.textContent = String(n);
    const title = s('title');
    title.textContent = `Operator ${n}${carrier ? ' (heard)' : ' (modulates)'}${on ? '' : ', off'}`;
    svg.append(s('g', { 'data-op': n, class: 'op-hit' }, rect, label, title));
  }
  return svg;
}
