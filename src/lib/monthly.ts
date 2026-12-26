/* monthly.ts — how often you really played: osu!'s own count for each month, every game mode and
 * every retry together (the Play History graph on the profile). The score records osu!mate has are
 * only a part of that: osu! hands out the top plays and the last day's, the rest is what this
 * computer saved. */
import type { History } from "./types";

/** Plays by month ("2026-07"); null while osu! hasn't been asked (not logged in, not synced yet). */
export function monthlyOf(h: Pick<History, "stats"> | null | undefined): Map<string, number> | null {
  const all = Object.values(h?.stats ?? {}).find((s) => s?.monthlyPlays?.length)?.monthlyPlays;
  return all ? new Map(all.map(([month, n]) => [month.slice(0, 7), n])) : null;
}

/** The game modes with plays: the counts can't be told apart when there are several. */
export const modesPlayed = (h: Pick<History, "stats">): number => Object.values(h.stats).filter((s) => (s?.playCount ?? 0) > 0).length;

const key = (year: number, month: number): string => `${year}-${String(month + 1).padStart(2, "0")}`;

/** January to December. */
export const yearMonths = (all: ReadonlyMap<string, number>, year: number): number[] => Array.from({ length: 12 }, (_, m) => all.get(key(year, m)) ?? 0);

/** Every month from the first with plays to this one, the ones without included. */
export function allMonths(all: ReadonlyMap<string, number>, now: Date): ReturnType<typeof lastMonths> {
  const first = [...all].filter(([, n]) => n > 0).map(([m]) => m).sort()[0];
  if (!first) return [];
  return lastMonths(all, now, Math.max(1, (now.getFullYear() - +first.slice(0, 4)) * 12 + now.getMonth() + 2 - +first.slice(5, 7)));
}

/** Years with plays, newest first. */
export const yearsPlayed = (all: ReadonlyMap<string, number>): number[] =>
  [...new Set([...all].filter(([, n]) => n > 0).map(([m]) => +m.slice(0, 4)))].sort((a, b) => b - a);

/** The last `count` months, oldest first, this one included. */
export function lastMonths(all: ReadonlyMap<string, number>, now: Date, count = 12): { year: number; month: number; n: number }[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - count + 1 + i, 1);
    return { year: d.getFullYear(), month: d.getMonth(), n: all.get(key(d.getFullYear(), d.getMonth())) ?? 0 };
  });
}
