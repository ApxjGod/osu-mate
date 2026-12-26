/* calendar.ts: how much was played, month by month as osu! counted it, or day by day by the scores that are known.
 * Picking a month or a day shows its plays. */
import { esc, num } from "../../lib/format";
import { locale, t, tn } from "../../lib/i18n";
import { allMonths, lastMonths, modesPlayed, monthlyOf } from "../../lib/monthly";
import { countByDay, dayBegins, dayDate, dayNumber, longestStreak, yearGrid } from "../../lib/play-days";
import type { History, Play } from "../../lib/types";

export const SPANS = ["all", "year", "days"] as const;
export type Span = (typeof SPANS)[number];
/** Some time, in ms, and what it's called. */
export interface Period {
  from: number;
  to: number;
  name: string;
}

const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
const monthName = format({ month: "short" });
const monthFull = format({ month: "long", year: "numeric" });
const dayName = format({ weekday: "short", day: "numeric", month: "short", year: "numeric" });

export const monthPeriod = (year: number, month: number): Period =>
  ({ from: new Date(year, month).getTime(), to: new Date(year, month + 1).getTime(), name: monthFull.format(Date.UTC(year, month)) });
export const dayPeriod = (day: number): Period => ({ from: dayBegins(day), to: dayBegins(day + 1), name: dayName.format(dayDate(day)) });

export function calendar(history: History, plays: Play[], span: Span, picked: Period | null): string {
  const counted = monthlyOf(history);
  const body = counted && span !== "days" ? months(history, counted, span === "all", picked) : days(plays, !!counted, picked);
  const names: Record<Span, string> = { all: t("All time"), year: t("12 months"), days: t("Grid") };
  const choice = SPANS.map((one) => `<button type="button" data-span="${one}" class="${one === span ? "active" : ""}" aria-pressed="${one === span}">${names[one]}</button>`).join("");
  return `
    <section class="panel calendar">
      <header><h2 class="label-caps">${counted ? t("Play history") : t("Activity")}</h2><div class="meta-line num">${body.words.filter(Boolean).map((words) => `<span>${words}</span>`).join("")}</div>
        ${counted ? `<div class="seg-pill" role="group" aria-label="${t("Play history")}">${choice}</div>` : ""}</header>
      ${body.html}
    </section>`;
}

function months(history: History, counted: Map<string, number>, all: boolean, picked: Period | null): { words: string[]; html: string } {
  const list = (all ? allMonths : lastMonths)(counted, new Date());
  const most = Math.max(1, ...list.map(({ n }) => n));
  const bar = ({ year, month, n }: (typeof list)[number], i: number): string => {
    const { from, name } = monthPeriod(year, month);
    const below = all ? (!i || !month ? String(year) : "") : monthName.format(Date.UTC(year, month));
    return `<button type="button" data-month="${year}-${month}" class="${picked?.from === from && picked.name === name ? "picked" : ""}" style="--h:${n / most};--i:${i / list.length}" data-tip="${esc(`${name}: ${tn(n, "{n} play", "{n} plays")}`)}" aria-label="${esc(name)}">
      ${all ? "" : `<b class="num">${num(n)}</b>`}<i></i><small>${esc(below)}</small></button>`;
  };
  const sum = list.reduce((all, { n }) => all + n, 0);
  return {
    words: [tn(sum, "{n} play", "{n} plays"), modesPlayed(history) > 1 ? t("all game modes") : ""],
    html: `<div class="months${all ? " many" : ""}">${list.map(bar).join("")}</div>`,
  };
}

/** `saved`: there's more that was played, but nobody knows on which day. */
function days(plays: Play[], saved: boolean, picked: Period | null): { words: string[]; html: string } {
  const counts = countByDay(plays);
  const grid = yearGrid(counts, dayNumber(Date.now()));
  const streak = longestStreak(counts);
  const cell = ({ day, count, level }: (typeof grid.days)[number], i: number): string => {
    const { from, name } = dayPeriod(day);
    const tip = `${count ? tn(count, "{n} play", "{n} plays") : t("No plays")} · ${name}`;
    return `<i data-level="${level}"${count ? ` data-day="${day}"` : ""} class="${picked?.from === from && picked.name === name ? "picked" : ""}" style="--w:${Math.floor(i / 7)}" data-tip="${esc(tip)}"></i>`;
  };
  return {
    words: [
      `${saved ? tn(grid.total, "{n} saved score", "{n} saved scores") : tn(grid.total, "{n} play", "{n} plays")} ${t("in the last year")}`,
      tn(grid.played, "{n} day", "{n} days"),
      streak > 1 ? tn(streak, "{n} day in a row at most", "{n} days in a row at most") : "",
    ],
    html: `
      <div class="year">
        <div class="year-names"><span>${t("Mon")}</span><span>${t("Wed")}</span><span>${t("Fri")}</span></div>
        <div class="year-weeks">${grid.months.map(({ week, day }) => `<span style="grid-column:${week + 1}">${monthName.format(dayDate(day))}</span>`).join("")}${grid.days.map(cell).join("")}</div>
      </div>`,
  };
}
