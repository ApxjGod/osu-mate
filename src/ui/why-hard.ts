/* why-hard.ts: "What makes it hard", under a map's chart: what it has more of than others with its stars, its
 * hardest part, and where one's own tries at it end. */
import { stopSpot } from "../lib/attempts";
import { coachNow, mapOfTry } from "../lib/coach";
import { bpm, duration, esc, fixed, pct } from "../lib/format";
import { t, tn } from "../lib/i18n";
import type { MissKind } from "../lib/replay-stats";
import { store } from "../lib/store";
import type { ChartData } from "../lib/types";
import { hardPart, reasons, type Reason } from "../lib/why-hard";
import { icon } from "./icons";

const TRAITS: Record<Reason["trait"], [name: string, say: (value: number) => string]> = {
  bpm: [t("Fast song"), (n) => `${bpm(n)} BPM`],
  length: [t("Long"), duration],
  density: [t("Many notes a second"), (n) => fixed(n, 1)],
  ar: [t("High approach rate"), (n) => `AR ${fixed(n, 1)}`],
  cs: [t("Small circles"), (n) => `CS ${fixed(n, 1)}`],
  od: [t("Strict timing"), (n) => `OD ${fixed(n, 1)}`],
  holds: [t("Many long notes"), (n) => pct(n, 0)],
};
const KINDS: Record<MissKind, string> = {
  stream: t("fast streams"), jump: t("jumps"), slider: t("sliders"), start: t("the first note after a break"), other: t("everything else"),
};
export const kindName = (kind: MissKind): string => KINDS[kind];

/** `data-practise` of its buttons: "from-to" in ms of the song. */
export function whyHardHtml(at: number, chart: ChartData): string {
  const { maps } = store.snap!;
  const map = maps[at];
  const more = reasons(map, maps).map(({ trait, value, above }) => {
    const [name, say] = TRAITS[trait];
    return `<span data-tip="${esc(t("More than {n} of your maps with about these stars", { n: pct(above, 0) }))}" style="--above:${above}">${name} <b class="num">${say(value)}</b></span>`;
  });

  const lineHtml = (title: string, text: string, { a, b }: { a: number; b: number }): string => `<div class="why-line">
    <div><b>${title}</b><span class="num">${text}</span></div>
    <button class="btn btn-sm" type="button" data-practise="${Math.round(a)}-${Math.round(b)}">${icon("repeat")}${t("Practise it")}</button></div>`;
  const lines: string[] = [];
  const hard = hardPart(chart);
  if (hard) {
    const { section, dense, usual, kind } = hard;
    const about = [t("{n} notes a second, {avg} on average", { n: fixed(dense, 1), avg: fixed(usual, 1) })];
    if (kind) about.push(t("mostly {what}", { what: KINDS[kind] }));
    lines.push(lineHtml(t("Hardest part: {from} to {to}", { from: duration(section.a), to: duration(section.b) }), about.join(" · "), section));
  }
  const tries = coachNow()?.tries.filter(({ md5 }) => mapOfTry(md5)?.id === map.id) ?? [];
  const stop = stopSpot(tries, Math.ceil(chart.analysis.end / 1000));
  if (stop) lines.push(lineHtml(t("You usually stop at {at}", { at: duration(stop.section.a) }), tn(stop.stops, "One of your tries ended there", "{n} of your tries ended there"), stop.section));

  if (!more.length && !lines.length) return "";
  return `<div class="label-caps">${t("What makes it hard")}</div>${more.length ? `<div class="why-chips">${more.join("")}</div>` : ""}${lines.join("")}`;
}
