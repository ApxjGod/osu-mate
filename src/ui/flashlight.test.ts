import { describe, expect, it } from "vitest";
import type { ChartData } from "../lib/types";
import { breakPeriods, Combo, comboScale, FlashlightSize, inPeriod } from "./flashlight";

/** A hit each 10 ms, from 3 to 6 s. */
const combo = Combo.perfect(Array.from({ length: 300 }, (_, i) => 3000 + i * 10));
const pauses = (...breaks: number[]) => breakPeriods({ breaks } as unknown as ChartData, combo);

it("the combo goes up with each hit", () => expect([0, 3000, 3990, 1e6].map((time) => combo.at(time))).toEqual([0, 1, 100, 300]));

it("breaks are before, after, and long ones in between", () => {
  const all = pauses(4000, 6000, 7000, 7500);
  expect(all).toEqual([[-Infinity, 1000], [4000, 5675], [5990, Infinity]]);
  expect([999, 1000, 5000, 5800].map((time) => inPeriod(all, time))).toEqual([true, false, true, false]);
});

describe("the light", () => {
  it("is smaller with a higher combo, and large in a break", () => {
    const size = new FlashlightSize({ size: 100, breakScale: 2, comboScale, speed: 1 / 1000 }, combo, pauses());
    const expected: [time: number, size: number][] = [
      [0, 200], [1325, 200], [1825, 150], [2400, 100],
      // from 100 hits on, and from 200
      [4083.75, 90.625], [4500, 81.25], [5500, 62.5],
      [6677.5, 131.25], [9000, 200],
    ];
    for (const [time, large] of expected) expect(size.at(time)).toBeCloseTo(large);
  });
  it("only minds breaks in osu!mania", () => {
    const size = new FlashlightSize({ size: 50, breakScale: 2.5 }, combo, pauses());
    expect([1725, 4500].map((time) => size.at(time))).toEqual([87.5, 50]);
  });
});
