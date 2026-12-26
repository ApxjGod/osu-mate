/* trend.ts: how a skill went, as a line of steps: one for every day that changed it. */
import { date, fixed } from "../../lib/format";
import { t } from "../../lib/i18n";
import { attachSegIndicator } from "../../ui/controls";
import type { Trend } from "./game";

const DAY = 86_400_000;
type Span = "90d" | "1y" | "all";
const SPANS: Record<Span, number> = { "90d": 90 * DAY, "1y": 365 * DAY, all: Infinity };
/** the same on every skill */
let span: Span = "all";

export interface Steps {
  from: number;
  to: number;
  /** [when, what it was from then on]; the first one is where it stood at the beginning */
  steps: [number, number][];
  /** something happened in the time that's shown */
  moved: boolean;
}
/** The `line`th value of all points, within the last `length` ms before `to`. Null if there's none. */
export function stepsOf(points: readonly Trend[], line: number, length: number, to: number): Steps | null {
  const rated = points.filter(({ values }) => values[line] > 0).map(({ date: when, values }): [number, number] => [when, values[line]]);
  if (!rated.length) return null;
  const from = length === Infinity ? rated[0][0] : to - length;
  const inside = rated.filter(([when]) => when >= from);
  const before = rated.filter(([when]) => when < from).at(-1);
  return { from, to, steps: before ? [[from, before[1]], ...inside] : inside, moved: inside.length > 0 };
}

/** Lines across at whole numbers, about three. */
export function gridFor(values: readonly number[]): number[] {
  const [least, most] = [Math.min(...values), Math.max(...values)];
  const step = [1, 2, 5, 10, 20, 50].find((one) => (Math.max(2, most - least) / one) <= 3.5) ?? 100;
  const first = Math.floor(least / step);
  const last = Math.max(first + Math.ceil(2 / step), Math.ceil(most / step));
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

const signed = (change: number): string => `${change > 0 ? "+" : "−"}${fixed(Math.abs(change), 2)}`;

export function drawTrend(el: HTMLElement, points: Trend[], line: number, name: string): void {
  const found = stepsOf(points, line, SPANS[span], Date.now());
  if (!found) {
    el.innerHTML = `<p class="chart-note">${t("Nothing to show yet.")}</p>`;
    return;
  }
  const { from, to, steps, moved } = found;
  const [first, last] = [steps[0][1], steps.at(-1)![1]];
  const grid = gridFor(steps.map(([, value]) => value));
  const [low, high] = [grid[0], grid.at(-1)!];
  const x = (when: number): number => +(to > from ? (100 * (when - from)) / (to - from) : 100).toFixed(2);
  const y = (value: number): number => +(100 - (100 * (value - low)) / (high - low)).toFixed(2);
  const path = `M${x(steps[0][0])} ${y(first)}${steps.slice(1).map(([when, value]) => `H${x(when)}V${y(value)}`).join("")}H100`;
  const change = last - first;
  const words = !moved ? t("Nothing moved in this time.") : Math.abs(change) < 0.01 ? t("About the same in this time") : t("{change} in this time", { change: signed(change) });
  const names: Record<Span, string> = { "90d": t("90 days"), "1y": t("Year"), all: t("All") };
  el.innerHTML = `
    <header><span class="num${moved && change >= 0.01 ? " up" : ""}">${words}</span>
      <div class="seg-pill" role="group" aria-label="${t("Time range")}">${(Object.keys(SPANS) as Span[]).map((one) => `<button type="button" data-span="${one}"${one === span ? ` class="active"` : ""}>${names[one]}</button>`).join("")}</div></header>
    <div class="trend-field" tabindex="0" role="img" aria-label="${t("{skill}: {from} to {to}", { skill: name, from: fixed(first, 2), to: fixed(last, 2) })}">
      ${grid.map((value) => `<i class="num" style="top:${y(value)}%">${value}</i>`).join("")}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="${path}V100H${x(steps[0][0])}Z"/><path class="line" d="${path}"/></svg>
      <b hidden></b><output class="num" hidden></output>
    </div>
    <footer class="num"><span>${date(from)}</span><span>${t("Today")}</span></footer>`;
  attachSegIndicator(el.querySelector<HTMLElement>(".seg-pill")!);
  el.querySelector("header")!.addEventListener("click", ({ target }) => {
    const next = (target as HTMLElement).dataset.span as Span | undefined;
    if (!next || next === span) return;
    span = next;
    drawTrend(el, points, line, name);
    el.querySelector<HTMLElement>(`[data-span="${next}"]`)!.focus();
  });

  const field = el.querySelector<HTMLElement>(".trend-field")!;
  const [dot, tip] = [field.querySelector<HTMLElement>("b")!, field.querySelector("output")!];
  let shown = steps.length - 1;
  const show = (nth: number): void => {
    shown = Math.min(steps.length - 1, Math.max(0, nth));
    const [when, value] = steps[shown];
    const by = shown ? value - steps[shown - 1][1] : 0;
    dot.hidden = tip.hidden = false;
    dot.style.left = tip.style.left = `${x(when)}%`;
    dot.style.top = `${y(value)}%`;
    // it stays within the field
    tip.style.translate = `${-x(when)}%`;
    tip.innerHTML = `<b>${fixed(value, 2)}</b>${Math.abs(by) >= 0.005 ? `<em${by < 0 ? ` class="down"` : ""}>${signed(by)}</em>` : ""}${date(when)}`;
  };
  const hide = (): void => void (dot.hidden = tip.hidden = true);
  field.addEventListener("pointermove", ({ clientX }) => {
    const { left, width } = field.getBoundingClientRect();
    const when = from + ((clientX - left) / width) * (to - from);
    const next = steps.findIndex(([at]) => at > when);
    show((next < 0 ? steps.length : next) - 1);
  });
  field.addEventListener("focus", () => show(steps.length - 1));
  for (const gone of ["pointerleave", "blur"]) field.addEventListener(gone, hide);
  field.addEventListener("keydown", (event) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    show(shown + by);
  });
}
