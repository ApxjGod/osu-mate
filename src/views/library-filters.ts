/* library-filters.ts: the filter tray under the library's toolbar, and the chips that say what's
 * filtered now. */
import { duration, fixed } from "../lib/format";
import { t } from "../lib/i18n";
import { DEFAULT_FILTER, filterLibrary, parseQuery, type FilterState } from "../lib/search";
import { store } from "../lib/store";
import type { MapRow } from "../lib/types";
import { rangeField, starField, type RangeField, type Span } from "../ui/range";

export const STATUSES: [label: string, values: number[]][] = [
  [t("Ranked"), [1]], [t("Approved"), [2]], [t("Qualified"), [3]], [t("Loved"), [4]],
  [t("Pending / WIP"), [0, -1]], [t("Graveyard"), [-2]], [t("Local"), [-3, -4]],
];
const PLAYED: [FilterState["played"], string][] = [["any", t("Any")], ["played", t("Played")], ["unplayed", t("Not played")]];

type SpanKey = "sr" | "bpm" | "length";
const BARS = 40;
const SPANS: Record<SpanKey, { end: number; of: (map: MapRow) => number }> = {
  sr: { end: 10, of: (map) => map.sr },
  bpm: { end: 300, of: (map) => map.bpm },
  length: { end: 480, of: (map) => map.length / 1000 },
};
const spanOf = (f: FilterState, key: SpanKey): Span => ({ min: f[`${key}Min`], max: f[`${key}Max`] });
const noSpan = (key: SpanKey) => ({ [`${key}Min`]: 0, [`${key}Max`]: Infinity }) as Partial<FilterState>;
const isSpan = ({ min, max }: Span): boolean => min > 0 || max < Infinity;
const clock = (seconds: number): string => duration(seconds * 1000);

const hasStatus = (f: FilterState, values: number[]): boolean => values.every((v) => f.status.includes(v));

/** How many of the tray's filters are on. */
export const trayCount = (f: FilterState): number =>
  [f.status.length > 0, f.played !== "any", f.showHidden, ...(["sr", "bpm", "length"] as const).map((key) => isSpan(spanOf(f, key)))].filter(Boolean).length;

export class FilterTray {
  readonly el = document.createElement("div");
  private readonly spans: Record<SpanKey, RangeField>;
  private later = 0;

  /** `change` hears what's different now; `pool`: the maps the page can show at all. */
  constructor(private filter: FilterState, private readonly change: (part: Partial<FilterState>) => void, private readonly pool: () => ReadonlySet<number> | undefined) {
    const moved = (key: SpanKey) => ({ min, max }: Span) => change({ [`${key}Min`]: min, [`${key}Max`]: max });
    this.spans = {
      sr: starField(spanOf(filter, "sr"), moved("sr")),
      bpm: rangeField({ title: "BPM", end: SPANS.bpm.end, step: 5, say: String, change: moved("bpm") }, spanOf(filter, "bpm")),
      length: rangeField({ title: t("Length"), end: SPANS.length.end, step: 10, say: clock, change: moved("length") }, spanOf(filter, "length")),
    };
    this.el.className = "tray";
    this.el.inert = true;
    this.el.innerHTML = `<div class="tray-in"><div class="tray-spans"></div>
      <div class="tray-chips" role="group" aria-label="${t("Status")}">${STATUSES.map(([label], i) => `<button class="pick" type="button" data-status="${i}">${label}</button>`).join("")}</div>
      <div class="tray-chips"><span class="tray-plays" role="group" aria-label="${t("Plays")}">${PLAYED.map(([value, label]) => `<button class="pick" type="button" data-played="${value}">${label}</button>`).join("")}</span>
        <button class="pick" type="button" data-hidden>${t("Show hidden difficulties")}</button></div></div>`;
    this.el.querySelector(".tray-spans")!.append(this.spans.sr.el, this.spans.bpm.el, this.spans.length.el);
    this.el.addEventListener("click", (e) => this.click((e.target as Element).closest<HTMLElement>(".pick")));
    this.sync(filter);
  }

  get open(): boolean {
    return this.el.classList.contains("open");
  }

  toggle(open = !this.open): void {
    this.el.classList.toggle("open", open);
    this.el.inert = !open;
    if (open) this.count();
  }

  private click(pick: HTMLElement | null): void {
    if (!pick) return;
    const { status, played } = pick.dataset;
    if (status !== undefined) {
      const [, values] = STATUSES[Number(status)];
      const rest = this.filter.status.filter((v) => !values.includes(v));
      this.change({ status: hasStatus(this.filter, values) ? rest : [...rest, ...values] });
    } else if (played) this.change({ played: played as FilterState["played"] });
    else this.change({ showHidden: !this.filter.showHidden });
  }

  /** Shows this filter's state. */
  sync(filter: FilterState): void {
    this.filter = filter;
    for (const key of Object.keys(this.spans) as SpanKey[]) this.spans[key].set(spanOf(filter, key));
    for (const pick of this.el.querySelectorAll<HTMLElement>(".pick")) {
      const { status, played } = pick.dataset;
      const on = status !== undefined ? hasStatus(filter, STATUSES[Number(status)][1]) : played ? filter.played === played : filter.showHidden;
      pick.classList.toggle("on", on);
      pick.setAttribute("aria-pressed", String(on));
    }
    if (this.open) this.count();
  }

  /** The graphs: what there is with every other filter as it is. */
  private count(): void {
    clearTimeout(this.later);
    this.later = window.setTimeout(() => {
      const { index, snap } = store;
      if (!index || !snap) return;
      const pool = this.pool();
      for (const key of Object.keys(this.spans) as SpanKey[]) {
        const { end, of } = SPANS[key];
        const bars = new Array<number>(BARS).fill(0);
        for (const { maps } of filterLibrary(index, { ...this.filter, ...noSpan(key) }, pool).sets) {
          for (const m of maps) bars[Math.max(0, Math.min(BARS - 1, Math.floor((of(snap.maps[m]) / end) * BARS)))]++;
        }
        this.spans[key].graph(bars);
      }
    }, 120);
  }
}

export interface FilterChip {
  label: string;
  /** what to change to be rid of it */
  without: Partial<FilterState>;
}

/** Everything that narrows the page now. */
export function filterChips(f: FilterState): FilterChip[] {
  const chips: FilterChip[] = [];
  const query = parseQuery(f.text);
  if (f.text.trim()) chips.push({ label: query.terms.length || query.excluded.length ? `“${f.text.trim()}”` : f.text.trim(), without: { text: "" } });
  const span = (key: SpanKey, say: (value: number) => string, unit: string) => {
    const { min, max } = spanOf(f, key);
    if (!isSpan({ min, max })) return;
    chips.push({ label: max === Infinity ? `≥ ${say(min)}${unit}` : min ? `${say(min)} – ${say(max)}${unit}` : `≤ ${say(max)}${unit}`, without: noSpan(key) });
  };
  span("sr", (n) => fixed(n, 1), "★");
  span("bpm", String, " BPM");
  span("length", clock, "");
  for (const [label, values] of STATUSES) if (hasStatus(f, values)) chips.push({ label, without: { status: f.status.filter((v) => !values.includes(v)) } });
  if (f.played !== "any") chips.push({ label: PLAYED.find(([value]) => value === f.played)![1], without: { played: "any" } });
  if (f.showHidden) chips.push({ label: t("With hidden ones"), without: { showHidden: false } });
  return chips;
}

/** No filter but the ruleset and its keys, which have buttons of their own. */
export const cleared = (f: FilterState): FilterState => ({ ...DEFAULT_FILTER, mode: f.mode, keys: [...f.keys] });
export const isNarrowed = (f: FilterState): boolean => f.mode >= 0 || f.keys.length > 0 || filterChips(f).length > 0;
