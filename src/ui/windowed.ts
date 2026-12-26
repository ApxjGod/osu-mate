/* windowed.ts: long lists of which only the part on screen exists. What it draws are boxes: rows
 * or tiles. When their order changes, the ones in view glide to where they now belong. */
import { still } from "./motion";

export interface Box {
  x: number;
  y: number;
  /** 0: as wide as the list */
  w: number;
  h: number;
}
export interface Layout {
  count: number;
  height: number;
  box(i: number): Box;
  /** the first box that reaches below `y` */
  from(y: number): number;
}

export function rows(count: number, height: number | ((i: number) => number)): Layout {
  if (typeof height === "number") {
    return { count, height: count * height, box: (i) => ({ x: 0, y: i * height, w: 0, h: height }), from: (y) => Math.max(0, Math.floor(y / height)) };
  }
  const ends = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) ends[i + 1] = ends[i] + height(i);
  return {
    count,
    height: ends[count],
    box: (i) => ({ x: 0, y: ends[i], w: 0, h: ends[i + 1] - ends[i] }),
    from: (y) => {
      let [low, high] = [0, count];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (ends[middle + 1] > y) high = middle;
        else low = middle + 1;
      }
      return low;
    },
  };
}

/** Tiles in columns; the gaps are between them only. */
export function tiles(count: number, columns: number, w: number, h: number, gap: [x: number, y: number]): Layout {
  const line = h + gap[1];
  return {
    count,
    height: Math.max(0, Math.ceil(count / columns) * line - gap[1]),
    box: (i) => ({ x: (i % columns) * (w + gap[0]), y: Math.floor(i / columns) * line, w, h }),
    from: (y) => Math.max(0, Math.floor((y + gap[1]) / line)) * columns,
  };
}

interface Options {
  scroller: HTMLElement;
  /** inside the scroller, positioned */
  body: HTMLElement;
  /** who a box is: it keeps its element wherever it moves */
  key: (i: number) => string;
  draw: (i: number) => HTMLElement;
  /** what it was drawn from: another stamp draws it again */
  stamp?: (i: number) => string;
  /** it has (or still has) a place: what depends on that */
  placed?: (i: number, el: HTMLElement) => void;
  /** px drawn above and below what's seen */
  margin?: number;
}
interface Drawn {
  el: HTMLElement;
  box: Box;
  stamp: string;
}

const GLIDE: KeyframeAnimationOptions = { duration: 520, easing: "cubic-bezier(.2, .9, .2, 1.02)" };
const at = ({ x, y }: Box): string => `translate(${x}px, ${y}px)`;

export class Windowed {
  private layout: Layout = rows(0, 1);
  private drawn = new Map<string, Drawn>();
  private frame = 0;
  private readonly watch = new ResizeObserver(() => this.soon());
  private readonly soon = (): void => {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.fill();
    });
  };

  constructor(private readonly o: Options) {
    o.scroller.addEventListener("scroll", this.soon, { passive: true });
    this.watch.observe(o.scroller);
  }

  /** Shows this layout. `top` scrolls there first; with `glide` one can watch things move. */
  show(layout: Layout, { top, glide = false }: { top?: number; glide?: boolean } = {}): void {
    const { scroller, body } = this.o;
    const scrolled = scroller.scrollTop;
    this.layout = layout;
    body.style.height = `${layout.height}px`;
    if (top !== undefined) scroller.scrollTop = top;
    this.fill(glide && !still() && scroller.clientHeight > 0 ? scroller.scrollTop - scrolled : null);
  }

  /** Draws what came into view and drops what left it. `moved`: glide, after scrolling this far. */
  private fill(moved: number | null = null): void {
    const { scroller, body, key, draw, stamp, placed, margin = 600 } = this.o;
    const { layout } = this;
    const from = scroller.scrollTop - body.offsetTop - margin;
    const to = from + scroller.clientHeight + margin * 2;
    const reach = scroller.clientHeight + margin;
    const before = this.drawn;
    const next = (this.drawn = new Map<string, Drawn>());
    let fresh = 0;

    for (let i = layout.from(Math.max(0, from)); i < layout.count; i++) {
      const box = layout.box(i);
      if (box.y > to) break;
      const k = key(i);
      const s = stamp?.(i) ?? "";
      const was = before.get(k);
      before.delete(k);
      const el = was?.stamp === s ? was.el : draw(i);
      if (was && was.el !== el) was.el.replaceWith(el);
      else if (!was) body.append(el);
      if (!was || was.el !== el || was.box.x !== box.x || was.box.y !== box.y || was.box.w !== box.w || was.box.h !== box.h) {
        el.style.transform = at(box);
        el.style.width = box.w ? `${box.w}px` : "";
        el.style.height = `${box.h}px`;
      }
      next.set(k, { el, box, stamp: s });
      placed?.(i, el);
      if (moved === null) continue;
      // where it was on the screen, not in the list
      const old = was && { ...was.box, y: was.box.y + moved };
      if (old && Math.abs(old.y - box.y) < reach) {
        if (old.y !== box.y || old.x !== box.x) el.animate([{ transform: at(old) }, { transform: at(box) }], GLIDE);
      } else {
        el.animate([{ opacity: 0, transform: `${at(box)} translateY(26px) scale(.94)` }, { opacity: 1, transform: at(box) }], { ...GLIDE, delay: Math.min(fresh++, 16) * 14, fill: "backwards" });
      }
    }
    for (const { el, box } of before.values()) {
      if (moved === null) {
        el.remove();
        continue;
      }
      el.inert = true;
      const here = at({ ...box, y: box.y + moved });
      el.animate([{ opacity: 1, transform: here }, { opacity: 0, transform: `${here} scale(.9)` }], { duration: 170, easing: "ease-in", fill: "forwards" }).onfinish = () => el.remove();
    }
  }

  element(i: number): HTMLElement | undefined {
    return i >= 0 && i < this.layout.count ? this.drawn.get(this.o.key(i))?.el : undefined;
  }

  /** The first box below the top of what's seen (`covered`: px something lies over there). */
  topmost(covered = 0): number {
    return this.layout.from(Math.max(0, this.o.scroller.scrollTop + covered - this.o.body.offsetTop));
  }

  /** Scrolls so that `first` to `last` can be seen, or `first` where it's too much. */
  reveal(first: number, last = first, { covered = 0, smooth = false, start = false } = {}): void {
    if (!this.layout.count) return;
    const { scroller, body } = this.o;
    const end = this.layout.box(last);
    const above = body.offsetTop + this.layout.box(first).y - covered;
    const below = body.offsetTop + end.y + end.h - scroller.clientHeight;
    const now = scroller.scrollTop;
    const top = start || now > above ? above : Math.max(now, Math.min(above, below));
    if (top !== now) scroller.scrollTo({ top, behavior: smooth && !still() ? "smooth" : "instant" });
    if (!smooth || still()) this.fill();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.watch.disconnect();
    this.o.scroller.removeEventListener("scroll", this.soon);
    this.o.body.replaceChildren();
    this.drawn.clear();
  }
}
