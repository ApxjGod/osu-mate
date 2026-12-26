/* play-days.ts: plays by the days they were on. A day is a number, counted where the player is, so that a day that's
 * an hour shorter is still one. */

const DAY = 86_400_000;
export const WEEKS = 53;

export function dayNumber(time: number): number {
  const date = new Date(time);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}
/** Its date, to be read as UTC. */
export const dayDate = (day: number): Date => new Date(day * DAY);
/** When it begins. */
export function dayBegins(day: number): number {
  const date = dayDate(day);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).getTime();
}

export function countByDay(plays: readonly { date: number }[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const { date } of plays) {
    const day = dayNumber(date);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts;
}

/** The most days in a row. */
export function longestStreak(counts: ReadonlyMap<number, number>): number {
  let longest = 0;
  for (const day of counts.keys()) {
    if (counts.has(day - 1)) continue;
    let until = day;
    while (counts.has(until)) until++;
    longest = Math.max(longest, until - day);
  }
  return longest;
}

export interface YearGrid {
  /** from a Monday to today; `level` is 0 without plays, up to 4 */
  days: { day: number; count: number; level: number }[];
  /** above which week a month's name is */
  months: { week: number; day: number }[];
  total: number;
  played: number;
}
export function yearGrid(counts: ReadonlyMap<number, number>, today: number): YearGrid {
  // the first of 1970 was a Thursday
  const first = today - ((today + 3) % 7) - (WEEKS - 1) * 7;
  const all = Array.from({ length: today - first + 1 }, (_, i) => counts.get(first + i) ?? 0);
  const most = Math.max(1, ...all);
  const month = (week: number): number => dayDate(first + week * 7).getUTCMonth();
  const months: YearGrid["months"] = [];
  for (let week = 0; week < WEEKS - 2; week++) {
    // a name is as wide as three weeks
    const begins = week ? month(week) !== month(week - 1) : month(0) === month(2);
    if (begins && week - (months.at(-1)?.week ?? -3) >= 3) months.push({ week, day: first + week * 7 });
  }
  return {
    days: all.map((count, i) => ({ day: first + i, count, level: Math.ceil(4 * Math.sqrt(count / most)) })),
    months, total: all.reduce((sum, count) => sum + count, 0), played: all.filter(Boolean).length,
  };
}
