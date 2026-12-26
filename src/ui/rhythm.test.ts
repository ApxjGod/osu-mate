import { expect, it } from "vitest";
import { Rhythm } from "./rhythm";

const rhythm = new Rhythm({ beats: [1000, 500, 4, 5000, 250, 3], kiai: [2000, 4000, 6000, 7000] });

it("knows the last beat of the timing point that counts", () => {
  expect(rhythm.beat(2100)).toEqual({ time: 2000, index: 2, length: 500, meter: 4 });
  expect(rhythm.beat(5300)).toEqual({ time: 5250, index: 1, length: 250, meter: 3 });
  expect(rhythm.beat(900)).toMatchObject({ time: 500, index: -1 });
  expect(new Rhythm({ beats: [], kiai: [] }).beat(0)).toBeNull();
});

it("knows when it's kiai and lights up for it", () => {
  expect([1999, 2000, 3999, 4000, 6500].map((t) => rhythm.isKiai(t))).toEqual([false, true, true, false, true]);
  expect([1000, 2050, 3000, 4100, 4500].map((t) => rhythm.kiaiLight(t, 100, 200))).toEqual([0, 0.5, 1, 0.5, 0]);
});
