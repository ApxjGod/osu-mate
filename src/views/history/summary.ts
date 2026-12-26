/* summary.ts: the numbers on top of the history. For one ruleset they're what osu! says; without that, or for all
 * of them together, what the plays that are known come to. */
import { esc, num, pct, rankInfo } from "../../lib/format";
import { locale, t, tn } from "../../lib/i18n";
import { countByDay } from "../../lib/play-days";
import type { History, OsuAccount, OsuModeStats, Play } from "../../lib/types";

export const RULESETS = ["osu", "taiko", "fruits", "mania"] as const;
/** below 0: all rulesets */
export const ofMode = (mode: number) => ({ mode: own }: { mode: number }): boolean => mode < 0 || own === mode;

const monthYear = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });
export const monthOf = (time: number): string => monthYear.format(time);

export function figure(name: string, value: string, note = "", more = ""): string {
  return `<div class="figure${more && " wide"}"><span class="figure-name">${name}</span><b class="num">${value}</b><span class="figure-note">${note}</span>${more}</div>`;
}
export const figures = (all: string[]): string => `<div class="panel figures">${all.join("")}</div>`;

/** Everything that was ever played, as osu! has counted it; null if it hasn't. */
export function playCount({ stats }: History, mode: number): number | null {
  const counts = (mode < 0 ? RULESETS : [RULESETS[mode]]).map((name) => stats[name]?.playCount ?? null).filter((count) => count !== null);
  return counts.length ? counts.reduce((sum, count) => sum + count, 0) : null;
}

export function summary(history: History, plays: Play[], mode: number, account: OsuAccount | null): string {
  const stats = mode < 0 ? undefined : history.stats[RULESETS[mode]];
  return figures(stats?.playCount ? fromOsu(stats, account) : fromPlays(plays, mode < 0 && account ? playCount(history, mode) : null));
}

function fromOsu({ pp, rank, countryRank, rankHistory, accuracy, playTime, playCount, grades }: OsuModeStats, account: OsuAccount | null): string[] {
  const place = countryRank && `#${num(countryRank)}`;
  const ranks = [rank && `#${num(rank)}`, place && (account?.country ? t("#{rank} in {country}", { rank: num(countryRank), country: esc(account.country) }) : place)].filter(Boolean);
  const minutes = Math.round((playTime ?? 0) / 60);
  return [
    figure(t("Performance"), `${num(Math.round(pp ?? 0))}<small>pp</small>`, ranks.join(" · ") || t("No rank yet")),
    rankFigure(rankHistory ?? []),
    figure(t("Accuracy"), accuracy ? pct(accuracy) : "–", t("on your top plays")),
    figure(t("Time played"), minutes < 60 ? `${minutes}<small>min</small>` : `${num(Math.round(minutes / 60))}<small>h</small>`, tn(playCount ?? 0, "{n} play on osu!", "{n} plays on osu!")),
    ...(grades ? [gradesFigure(grades)] : []),
  ];
}

function gradesFigure({ ss, ssh, s, sh, a }: NonNullable<OsuModeStats["grades"]>): string {
  const [SS, S, A] = [6, 4, 3];
  const all: [number, number][] = [[SS, ss + ssh], [S, s + sh], [A, a]];
  const count = ([rank, times]: [number, number]): string => `<span style="--c:${rankInfo(rank).color}"><i>${rankInfo(rank).label}</i>${num(times)}</span>`;
  return `<div class="figure"><span class="figure-name">${t("Grades")}</span><b class="figure-grades num">${all.map(count).join("")}</b><span class="figure-note">${t("A or better")}</span></div>`;
}

/** The rank of the last 90 days as a line; a lower one is better and further up. */
function rankFigure(history: number[]): string {
  const known = history.flatMap((rank, day): [number, number][] => (rank ? [[day, rank]] : []));
  if (known.length < 2) return figure(t("Rank"), "–", t("no history yet"));
  const ranks = known.map(([, rank]) => rank);
  const [best, worst] = [Math.min(...ranks), Math.max(...ranks)];
  const x = (day: number): string => ((100 * day) / (history.length - 1)).toFixed(2);
  const line = known.map(([day, rank]) => `${x(day)} ${((100 * (rank - best)) / Math.max(1, worst - best)).toFixed(2)}`).join("L");
  const gained = ranks[0] - ranks.at(-1)!;
  const note = !gained ? t("unchanged in 90 days") : gained > 0 ? t("up {n} in 90 days", { n: num(gained) }) : t("down {n} in 90 days", { n: num(-gained) });
  return figure(t("Rank, 90 days"), `#${num(ranks.at(-1)!)}`, `<span class="${gained > 0 ? "better" : ""}">${note}</span>`, `
    <svg class="figure-line" viewBox="0 -6 100 112" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="M${line}V106H${x(known[0][0])}Z"/><path class="line" pathLength="1" d="M${line}"/></svg>`);
}

/** `ever`: how many there were in all, if osu! says so. */
function fromPlays(plays: Play[], ever: number | null): string[] {
  const maps = new Map(plays.map(({ map, beatmapId }) => [map ?? beatmapId, !!map]));
  maps.delete(undefined);
  const passes = plays.filter(({ failed }) => !failed).slice(0, 50);
  const accuracy = passes.reduce((sum, { acc }) => sum + acc, 0) / passes.length;
  const known = num(plays.length);
  const since = plays.length ? t("since {date}", { date: monthOf(plays.at(-1)!.date) }) : t("none yet");
  return [
    figure(t("Plays"), num(ever ?? plays.length), ever === null ? since : t("osu! profile total · {n} score records available", { n: known })),
    figure(t("Difficulties"), num(maps.size), t("{n} in your library", { n: num([...maps.values()].filter(Boolean).length) })),
    figure(t("Days with recorded scores"), num(countByDay(plays).size), t("Based on {n} available score records", { n: known })),
    figure(t("Accuracy"), passes.length ? pct(accuracy) : "–", passes.length ? tn(passes.length, "average of the last {n} pass", "average of the last {n} passes") : t("no passes yet")),
  ];
}
