/* pp-graph.ts: how the pp go down with more and more of a judgement: a line for each kind, while there are as many of
 * the others as in the play. They all go through that play, and it changes by dragging along one of them. */
import { num } from "../../lib/format";
import { niceCeil, type PpCounts, type PpKind, type PpKindInfo, ppText } from "../../lib/pp";

export interface PpLines {
  /** counts go up to here */
  reach: number;
  /** pp for a perfect play and for this one */
  max: number;
  play: number;
  counts: PpCounts;
  /** [count, pp], from no count on */
  lines: { kind: PpKind; points: [number, number][] }[];
}

/** The pp between two points of a line. */
export function ppAlong(points: readonly [number, number][], count: number): number {
  const after = points.findIndex(([at]) => at >= count);
  if (after < 0) return points.at(-1)![1];
  const [to, pp] = points[after];
  if (to === count || !after) return pp;
  const [from, before] = points[after - 1];
  return before + ((pp - before) * (count - from)) / (to - from);
}

/** From a round number under all lines to a bit above the best, so that the lines fill the height. */
export function ppAxis(max: number, least: number): { from: number; to: number; marks: number[] } {
  const most = Math.max(1, max);
  const step = niceCeil(Math.max(most - least, 0.08 * most) / 3);
  const from = least < 0.3 * most ? 0 : Math.floor(least / step) * step;
  const to = Math.max(from + step, most + 0.05 * (most - from));
  return { from, to, marks: Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step) };
}

export class PpGraph {
  readonly el = document.createElement("div");
  private shown: PpLines | null = null;
  private axis = ppAxis(1, 0);
  private dragged: PpKind | null = null;
  private readonly colours: Partial<Record<PpKind, string>>;

  constructor(private readonly kinds: PpKindInfo[], change: (kind: PpKind, count: number) => void) {
    this.colours = Object.fromEntries(kinds.map(({ kind, color }) => [kind, color]));
    this.el.className = "pp-graph num";
    this.el.innerHTML = `<div class="marks"></div><div class="plane"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"></svg><div class="dots"></div><div class="here" hidden></div></div><div class="ends"><span>0</span><span></span><span></span></div>`;
    const field = this.el.querySelector<HTMLElement>(".plane")!;
    const at = ({ clientX, clientY }: PointerEvent): { count: number; y: number } => {
      const { left, top, width, height } = field.getBoundingClientRect();
      return { count: Math.round(Math.min(1, Math.max(0, (clientX - left) / width)) * (this.shown?.reach ?? 0)), y: (100 * (clientY - top)) / height };
    };
    field.addEventListener("pointerdown", (event) => {
      if (event.button || !this.shown?.lines.length) return;
      const { count, y } = at(event);
      const far = ({ points }: PpLines["lines"][number]): number => Math.abs(this.y(ppAlong(points, count)) - y);
      this.dragged = this.shown.lines.reduce((near, line) => (far(line) < far(near) ? line : near)).kind;
      field.setPointerCapture(event.pointerId);
      change(this.dragged, count);
    });
    field.addEventListener("pointermove", (event) => {
      const { count } = at(event);
      if (this.dragged) change(this.dragged, count);
      this.point(count);
    });
    field.addEventListener("lostpointercapture", () => (this.dragged = null));
    field.addEventListener("pointerleave", () => this.point(null));
  }

  private y = (pp: number): number => (100 * (this.axis.to - pp)) / (this.axis.to - this.axis.from);

  draw(shown: PpLines): void {
    this.shown = shown;
    const { reach, max, play, counts, lines } = shown;
    this.axis = ppAxis(max, Math.min(max, play, ...lines.flatMap(({ points }) => points.map(([, pp]) => pp))));
    const place = (count: number, pp: number): string => `${((100 * count) / reach).toFixed(2)} ${this.y(pp).toFixed(2)}`;
    this.el.querySelector(".marks")!.innerHTML = this.axis.marks.map((pp) => `<i style="top:${this.y(pp).toFixed(2)}%">${num(pp)}</i>`).join("");
    this.el.querySelector("svg")!.innerHTML = `<path class="play" d="M0 ${this.y(play).toFixed(2)}H100"/>${lines.map(({ kind, points }) => `<path style="stroke:${this.colours[kind]}" d="M${points.map(([count, pp]) => place(count, pp)).join("L")}"/>`).join("")}`;
    this.el.querySelector(".dots")!.innerHTML = lines.filter(({ kind }) => counts[kind] <= reach).map(({ kind }) => this.dot(kind, counts[kind], play)).join("");
    const [, middle, end] = this.el.querySelectorAll(".ends span");
    middle.textContent = num(Math.round(reach / 2));
    end.textContent = num(reach);
  }
  private dot = (kind: PpKind, count: number, pp: number): string => `<b style="--c:${this.colours[kind]};left:${(100 * count) / (this.shown?.reach || 1)}%;top:${this.y(pp)}%"></b>`;

  /** What it's worth with that many. */
  private point(count: number | null): void {
    const tip = this.el.querySelector<HTMLElement>(".here")!;
    const { shown } = this;
    tip.hidden = count === null || !shown?.lines.length;
    if (count === null || !shown) return;
    const part = count / shown.reach;
    tip.style.left = `${100 * part}%`;
    tip.classList.toggle("left", part > 0.6);
    const name = (kind: PpKind): string => this.kinds.find((one) => one.kind === kind)!.label;
    tip.innerHTML = shown.lines.map(({ kind, points }) => `<span style="--c:${this.colours[kind]}">${num(count)} ${name(kind)}</span><b>${ppText(ppAlong(points, count))} pp</b>`).join("");
  }
}
