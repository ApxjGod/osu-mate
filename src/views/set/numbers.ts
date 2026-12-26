/* numbers.ts: a difficulty in numbers, at the speed it's played at. In osu!mania also its dan, by ManiaMapAnalyser
 * from Leo_Black, and its MSD, Etterna's rating of each skill. */
import { MSD_SKILLS } from "../../lib/charts";
import { danReadings } from "../../lib/dan";
import { duration, esc, fixed, num } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { ChartData, DanRating, Msd, MsdSkill } from "../../lib/types";

/** What depends on the speed and takes a moment. */
export interface Rated {
  rate: number;
  dan: DanRating | null;
  msd: Msd | null;
  /** the dan couldn't be worked out */
  failed: boolean;
}

/** there are dans for these */
const DAN_KEYS = [4, 6, 7, 10];
export const isMania = ({ mode, keys }: ChartData): boolean => mode === 3 && keys > 0;
/** Etterna rates 4K to 7K. */
export const hasMsd = (chart: ChartData): boolean => isMania(chart) && chart.keys >= 4 && chart.keys <= 7;

export const tilesHtml = (tiles: [name: string, value: string, note?: string][]): string => tiles.map(([name, value, note]) => `<div><i>${name}</i><b class="num">${value}</b>${note ? `<span>${note}</span>` : ""}</div>`).join("");

export function numbersHtml(chart: ChartData, rate: number): string {
  const { npsPeak, npsAvg, longestBurst, lnTime, jackRatio, notes, holds } = chart.analysis;
  const share = (of: number): string => `${Math.round(of * 100)}%`;
  return tilesHtml([
    [t("Peak"), fixed(npsPeak * rate, 1), t("notes/s")],
    [t("Average"), fixed(npsAvg * rate, 1), t("notes/s")],
    [t("Longest burst"), longestBurst ? duration(longestBurst / rate) : "–", t("without a breather")],
    [t("Objects"), num(notes), isMania(chart) || !holds ? "" : t("{n} with a length", { n: num(holds) })],
    ...(isMania(chart) ? [[t("Long notes"), share(lnTime), t("of the time held")], ["Jacks", share(jackRatio), t("of rows")]] as [string, string, string][] : []),
  ]);
}

/** `rated`: null until it's there for the first time. */
export function danHtml(chart: ChartData, rated: Rated | null): string {
  const name = !rated || rated.rate === 1 ? t("Dan") : t("Dan at {rate}×", { rate: fixed(rated.rate, 2) });
  const card = (dan: string, note: string): string => `<i>${name}</i><b>${dan}</b><span>${note}</span>`;
  if (!rated) return card("–", "&nbsp;");
  const { dan, failed } = rated;
  if (!dan) return card("–", failed ? t("couldn't be rated") : DAN_KEYS.includes(chart.keys) ? t("too short to rate") : t("no dan tables for {keys}K", { keys: chart.keys }));
  const { main, other, otherKind } = danReadings(dan, chart.report);
  const by = dan.by === "azusa" && dan.value !== undefined ? `Azusa ${fixed(dan.value, 2)}` : `Sunny ${fixed(dan.sunny, 2)}★`;
  return card(esc(main), other ? `${otherKind}: ${esc(other)}` : by);
}

export function msdHtml(rated: Rated | null): string {
  const name = !rated || rated.rate === 1 ? "MSD" : t("MSD at {rate}×", { rate: fixed(rated.rate, 2) });
  const msd = rated?.msd;
  const skills = Object.entries(MSD_SKILLS) as [MsdSkill, string][];
  const most = msd ? Math.max(1, ...skills.map(([skill]) => msd[skill])) : 1;
  const bars = skills.map(([skill, label]) => {
    const value = msd?.[skill] ?? 0;
    return `<div${msd && value === most ? ` class="top"` : ""}><span>${label}</span><i><s style="width:${((100 * value) / most).toFixed(1)}%"></s></i><em class="num">${msd ? fixed(value, 2) : "–"}</em></div>`;
  });
  return `<header><i>${name}</i><b class="num">${msd ? fixed(msd.overall, 2) : "–"}</b>${rated && !msd ? `<span>${t("too short to rate")}</span>` : ""}</header><div class="bars">${bars.join("")}</div>`;
}
