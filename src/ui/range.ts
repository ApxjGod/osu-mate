/* range.ts: picks a span with two handles, over a graph of how much there is where. */
import { fixed } from "../lib/format";
import { t } from "../lib/i18n";

export interface Span {
  min: number;
  /** Infinity: no upper end */
  max: number;
}
interface RangeOptions {
  title: string;
  /** the right end, which stands for "and more" */
  end: number;
  step: number;
  say: (value: number) => string;
  change: (span: Span) => void;
}
export interface RangeField {
  el: HTMLElement;
  set: (span: Span) => void;
  /** bars from the left end to the right one */
  graph: (counts: number[]) => void;
}

export function rangeField({ title, end, step, say, change }: RangeOptions, start: Span): RangeField {
  const el = document.createElement("div");
  el.className = "range";
  const handle = (label: string) => `<input type="range" min="0" max="${end}" step="${step}" aria-label="${label}">`;
  el.innerHTML = `<div class="range-head"><span>${title}</span><output class="num"></output></div>
    <div class="range-graph" aria-hidden="true"></div>
    <div class="range-line">${handle(t("{what}: from", { what: title }))}${handle(t("{what}: up to", { what: title }))}</div>`;
  const [low, high] = el.querySelectorAll("input");
  const output = el.querySelector("output")!;
  const bars = el.querySelector<HTMLElement>(".range-graph")!;

  const span = (): Span => ({ min: Number(low.value), max: Number(high.value) >= end ? Infinity : Number(high.value) });
  const paint = () => {
    const { min, max } = span();
    el.style.setProperty("--from", String(min / end));
    el.style.setProperty("--to", String(Math.min(max, end) / end));
    const any = !min && max === Infinity;
    output.textContent = any ? t("Any") : max === Infinity ? t("{from} and up", { from: say(min) }) : min ? `${say(min)} – ${say(max)}` : t("up to {to}", { to: say(max) });
    el.classList.toggle("on", !any);
    [...bars.children].forEach((bar, i, all) => bar.classList.toggle("in", (i + 1) / all.length > min / end && i / all.length < Math.min(max, end) / end));
    // both at the right end: the lower one has to be reachable
    low.style.zIndex = min > end / 2 ? "2" : "";
  };
  let later = 0;
  el.addEventListener("input", (e) => {
    if (e.target === low && Number(low.value) > Number(high.value)) low.value = high.value;
    if (e.target === high && Number(high.value) < Number(low.value)) high.value = low.value;
    paint();
    clearTimeout(later);
    later = window.setTimeout(() => change(span()), 70);
  });
  const set = ({ min, max }: Span) => {
    low.value = String(min);
    high.value = String(Math.min(max, end));
    paint();
  };
  set(start);
  return {
    el,
    set,
    graph: (counts) => {
      const most = Math.max(1, ...counts);
      while (bars.childElementCount > counts.length) bars.lastElementChild!.remove();
      while (bars.childElementCount < counts.length) bars.append(document.createElement("i"));
      // a root, so that small counts can still be seen
      counts.forEach((n, i) => (bars.children[i] as HTMLElement).style.setProperty("--n", n ? Math.max(0.06, Math.sqrt(n / most)).toFixed(3) : "0"));
      paint();
    },
  };
}

export const starField = (start: Span, change: (span: Span) => void): RangeField =>
  rangeField({ title: t("Star rating"), end: 10, step: 0.1, say: (n) => `${fixed(n, 1)}★`, change }, start);
