/* why-hard.ts — "What makes it hard" on a map's chart: where it stands out among maps with its
 * stars, its hardest part, and where your own tries at it ended. */
import { stopSpot } from "../lib/attempts";
import { coachNow, mapOfTry } from "../lib/coach";
import { bpm, duration, esc, fixed, pct } from "../lib/format";
import { store } from "../lib/store";
import type { ChartData } from "../lib/types";
import { hardPart, reasons, type Reason } from "../lib/why-hard";
import type { MissKind } from "../lib/replay-stats";
import { icon } from "./icons";
import { t, tn } from "../lib/i18n";

const NAMES: Record<Reason["trait"], () => string> = {
  bpm: () => t("Fast song"),
  length: () => t("Long"),
  density: () => t("Many notes a second"),
  ar: () => t("High approach rate"),
  cs: () => t("Small circles"),
  od: () => t("Strict timing"),
  holds: () => t("Many long notes"),
};
const value = (r: Reason): string =>
  r.trait === "bpm" ? `${bpm(r.value)} BPM` : r.trait === "length" ? duration(r.value) : r.trait === "density" ? fixed(r.value, 1) : r.trait === "holds" ? pct(r.value, 0) : `${r.trait.toUpperCase()} ${fixed(r.value, 1)}`;

export const kindName = (k: MissKind): string =>
  ({ stream: t("fast streams"), jump: t("jumps"), slider: t("sliders"), start: t("the first note after a break"), other: t("everything else") })[k];

/** The block's HTML; its button carries `data-practise="<from>-<to>"` (song ms). */
export function whyHardHtml(mapIdx: number, d: ChartData): string {
  const snap = store.snap!;
  const m = snap.maps[mapIdx];
  const why = reasons(m, snap.maps);
  const hard = hardPart(d);
  const tries = (coachNow()?.tries ?? []).filter((a) => mapOfTry(a.md5)?.id === m.id);
  const spot = stopSpot(tries, Math.ceil(d.analysis.end / 1000));
  const button = (a: number, b: number) => `<button class="btn btn-sm" type="button" data-practise="${Math.round(a)}-${Math.round(b)}">${icon("repeat")}${t("Practise it")}</button>`;
  const lines: string[] = [];
  if (hard) {
    const what = hard.kind ? t("mostly {what}", { what: kindName(hard.kind) }) : "";
    lines.push(`<div class="why-line"><div><b>${t("Hardest part: {from} to {to}", { from: duration(hard.section.a), to: duration(hard.section.b) })}</b><span class="num">${[t("{n} notes a second, {avg} on average", { n: fixed(hard.dense, 1), avg: fixed(hard.usual, 1) }), what].filter(Boolean).join(" · ")}</span></div>${button(hard.section.a, hard.section.b)}</div>`);
  }
  if (spot) lines.push(`<div class="why-line"><div><b>${t("You usually stop at {at}", { at: duration(spot.section.a) })}</b><span class="num">${tn(spot.stops, "{n} of your tries ended there", "{n} of your tries ended there")}</span></div>${button(spot.section.a, spot.section.b)}</div>`);
  if (!why.length && !lines.length) return "";
  return `<div class="label-caps">${t("What makes it hard")}</div>
    ${why.length ? `<div class="why-chips">${why.map((r) => `<span data-tip="${esc(t("Higher than {n} of the maps around these stars in your library", { n: pct(r.above, 0) }))}">${NAMES[r.trait]()} <b class="num">${value(r)}</b></span>`).join("")}</div>` : ""}${lines.join("")}`;
}
