import { expect, it } from "vitest";
import { countByDay, dayBegins, dayDate, dayNumber, longestStreak, WEEKS, yearGrid } from "./play-days";

const at = (month: number, day: number, hour = 12): { date: number } => ({ date: new Date(2026, month - 1, day, hour).getTime() });
const number = (month: number, day: number): number => dayNumber(at(month, day).date);

it("a day is the same from its beginning to its end", () => {
  expect([number(3, 30) - number(3, 28), dayNumber(at(5, 5, 0).date), dayNumber(at(5, 5, 23).date)]).toEqual([2, number(5, 5), number(5, 5)]);
  expect(dayBegins(number(5, 5))).toBe(at(5, 5, 0).date);
});

it("days in a row are a streak", () => {
  const streak = (...days: number[]) => longestStreak(countByDay(days.map((day) => at(6, day))));
  expect([streak(), streak(4), streak(1, 9, 8, 7, 7, 3)]).toEqual([0, 1, 3]);
});

it("a year is shown in weeks from Monday on, up to today", () => {
  const counts = countByDay([at(6, 10), ...Array(16).fill(at(6, 9)), ...Array(4).fill(at(6, 1)), at(1, 1), { date: 0 }]);
  const { days, months, total, played } = yearGrid(counts, number(6, 11));
  expect([dayDate(days[0].day).getUTCDay(), days.at(-1)!.day, Math.ceil(days.length / 7)]).toEqual([1, number(6, 11), WEEKS]);
  expect([total, played]).toEqual([22, 4]);
  const level = (month: number, day: number) => days.find((one) => one.day === number(month, day))!.level;
  expect([level(6, 9), level(6, 1), level(6, 10), level(6, 8)]).toEqual([4, 2, 1, 0]);
  expect(months.length).toBeGreaterThan(10);
  months.slice(1).forEach(({ week }, i) => expect(week - months[i].week).toBeGreaterThanOrEqual(3));
});
