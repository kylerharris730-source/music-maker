// Auto-scroll while a drag holds the pointer near or past the edge of a view, as most
// editors do: it starts inside a thin band along the edge and speeds up the further in,
// or past, the pointer goes. It keeps going while the pointer is still, then hands the
// drag the distance scrolled so the dragged thing stays under the pointer.

const band = 28;                  // px inside an edge where scrolling starts
const rate = (d: number) => Math.min(3000, 150 + d * 16);   // px per second, d px into the band

export interface EdgeScrollView {
  // The visible part of the view that scrolls, in client coordinates.
  area(): DOMRect;
  // Scroll by about (dx, dy) px; return how far it actually went (0 at a limit).
  scrollBy(dx: number, dy: number): { dx: number; dy: number };
  // After a scroll: move the drag's anchors by the scrolled distance and redo the drag at the last pointer position.
  scrolled(dx: number, dy: number, last: PointerEvent): void;
  // Scroll up and down too (default only sideways).
  vertical?: boolean;
}

export class EdgeScroll {
  private frame = 0;
  private time = 0;
  private last: PointerEvent | null = null;
  private view: EdgeScrollView;

  constructor(view: EdgeScrollView) { this.view = view; }

  // Call on every pointermove of a drag.
  track(e: PointerEvent) {
    this.last = e;
    if (this.frame || !this.speed()) return;
    this.time = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  // Call when the drag ends.
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.last = null;
  }

  private speed(): { vx: number; vy: number } | null {
    if (!this.last) return null;
    const r = this.view.area();
    const vx = along(this.last.clientX, r.left, r.right);
    const vy = this.view.vertical ? along(this.last.clientY, r.top, r.bottom) : 0;
    return vx || vy ? { vx, vy } : null;
  }

  private tick = (now: number) => {
    const v = this.speed();
    if (!v || !this.last) { this.frame = 0; return; }
    const dt = Math.min(0.05, (now - this.time) / 1000);
    this.time = now;
    const done = this.view.scrollBy(v.vx * dt, v.vy * dt);
    if (done.dx || done.dy) this.view.scrolled(done.dx, done.dy, this.last);
    this.frame = requestAnimationFrame(this.tick);
  };
}

// Signed speed along one axis: negative toward lo, positive toward hi, 0 in the middle.
function along(p: number, lo: number, hi: number): number {
  const b = Math.min(band, (hi - lo) / 4);
  if (p < lo + b) return -rate(lo + b - p);
  if (p > hi - b) return rate(p - (hi - b));
  return 0;
}
