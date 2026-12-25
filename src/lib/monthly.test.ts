import { expect, it } from "vitest";
import { allMonths, lastMonths, modesPlayed, monthlyOf, yearMonths, yearsPlayed } from "./monthly";
import type { History } from "./types";

const h = {
  stats: { osu: { playCount: 5000, monthlyPlays: [["2022-11-01", 80], ["2024-05-01", 1850], ["2025-12-01", 230], ["2026-07-01", 939], ["2026-12-01", 270]] }, mania: { playCount: 0 } },
} as unknown as History;

it("reads osu!'s monthly counts", () => {
  const all = monthlyOf(h)!;
  expect(yearsPlayed(all)).toEqual([2026, 2025, 2024, 2022]);
  expect(yearMonths(all, 2026)).toEqual([0, 0, 0, 0, 0, 0, 939, 0, 0, 0, 0, 270]);
  expect(yearMonths(all, 2023).every((n) => n === 0)).toBe(true);
  expect(modesPlayed(h)).toBe(1);
  const last = lastMonths(all, new Date(2026, 11, 25));
  expect([last.length, last[0], last[11].n]).toEqual([12, { year: 2026, month: 0, n: 0 }, 270]);
  const every = allMonths(all, new Date(2026, 11, 25));
  expect([every.length, every[0], every.at(-1)!.n]).toEqual([50, { year: 2022, month: 10, n: 80 }, 270]);
  expect(every.reduce((a, m) => a + m.n, 0)).toBe(3369);
  // across the new year
  expect(lastMonths(all, new Date(2026, 0, 31))[10]).toEqual({ year: 2025, month: 11, n: 230 });
});

it("knows when there are none", () => {
  expect(monthlyOf(null)).toBeNull();
  expect(monthlyOf({ stats: { osu: { playCount: 3 } } } as unknown as History)).toBeNull();
});
