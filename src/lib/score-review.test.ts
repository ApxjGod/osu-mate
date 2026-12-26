import { describe, expect, it } from "vitest";
import { rankNumber } from "./live";
import { judge, rateHint, review, stretches, timing } from "./score-review";
import type { ChartData } from "./types";

/** One key in osu!mania, four notes a second from 1 to 21 s; jacks from 11 to 15 s, else streams. */
const times = Array.from({ length: 80 }, (_, i) => 1000 + i * 250);
const chart = {
  mode: 3, keys: 1, notes: times.flatMap((time) => [time, 0, 0]), analysis: { start: 1000, end: 20_750 },
  report: { start: 1000, labels: ["Jacks", "Stream"], seconds: Array.from({ length: 20 }, (_, i) => (i >= 10 && i < 14 ? 0 : 1)) },
} as unknown as ChartData;
/** Every note right on time, but for those that are left out. */
const played = (left: (time: number) => boolean) =>
  review(chart, judge(chart, 8, [], 1, times.filter((time) => !left(time)).flatMap((time) => [time, 1, 0, 0, time + 40, 0, 0, 0]))!, 1);

describe("a play", () => {
  it("shows where accuracy was lost, and in what", () => {
    const { misses, accuracy, stretches: [worst, ...more], loss } = played((time) => time >= 11_000 && time < 13_000);
    expect([misses.length, more.length]).toEqual([8, 0]);
    expect(accuracy).toBeCloseTo(0.9);
    expect(worst).toMatchObject({ start: 11_000, end: 13_000, misses: 8, slips: 0, pattern: "Jacks" });
    expect(worst.loss).toBeCloseTo(0.1);
    expect(loss.reduce((sum, one) => sum + one)).toBeCloseTo(0.1);
  });
  it("can be perfect", () => expect(played(() => false)).toMatchObject({ accuracy: 1, stretches: [], misses: [] }));
  it("isn't judged without its chart", () => expect(judge({ ...chart, mode: 1 } as ChartData, 5, [], 1, [])).toBeNull());

  it("can have more than one bad part", () => {
    const loss = Array<number>(60).fill(0);
    Object.assign(loss, { 3: 0.05, 4: 0.05, 15: 0.03 });
    expect(stretches(chart, loss, loss, loss).map(({ start, end }) => [start, end])).toEqual([[3000, 5000], [15_000, 16_000]]);
    expect(stretches(chart, loss, loss, loss, 1)).toHaveLength(1);
  });
  it("shows how early or late it was, at any speed", () => {
    const hits = Array.from({ length: 20 }, (_, i) => ({ time: i, result: 0 as const, offset: i % 2 ? 12 : 8, col: 0, obj: i, tail: false }));
    const { mean, ur, early, late } = timing(hits, 2)!;
    expect([mean, ur, early, late]).toEqual([5, 10, 0, 20]);
    expect(timing(hits.slice(0, 9), 1)).toBeNull();
  });
});

it("the next speed is one that isn't too easy or too hard", () => {
  expect([[0.99, 1], [0.9, 1.2], [0.95, 1], [0.99, 2]].map(([acc, rate]) => rateHint(3, acc, rate))).toEqual([1.1, 1.1, null, null]);
  expect(rateHint(0, 0.99, 1)).toBeNull();
});
it("ranks have an order", () => expect(["XH", "A", null].map(rankNumber)).toEqual([7, 3, -1]));
