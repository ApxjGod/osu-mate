import { expect, it } from "vitest";
import { beatAt, inKiai } from "./beat";

/** Four beats of half a second in a bar, from 1 s; from 9 s on three, of 300 ms. */
const SONG = [1000, 500, 4, 9000, 300, 3];

it.each([
  ["in the first part", 2250, { phase: 0.5, inBar: 2, meter: 4, bpm: 120 }],
  ["in the second", 10_230, { phase: 0.1, inBar: 1, meter: 3, bpm: 200 }],
  ["before all of it", 900, { phase: 0.8, inBar: 3, meter: 4, bpm: 120 }],
])("the beat %s", (_, time, expected) => {
  const beat = beatAt(SONG, time)!;
  for (const [name, value] of Object.entries(expected)) expect(beat[name as keyof typeof expected]).toBeCloseTo(value);
});
it("each beat is another", () => {
  const keys = [1000, 1499, 1500, 2500, 9999, 10_000, 10_199, 10_200].map((time) => beatAt(SONG, time)!.key);
  expect(new Set(keys).size).toBe(5);
});
it("there's none without a tempo", () => expect([beatAt([], 5), beatAt([0, 0, 4], 5)]).toEqual([null, null]));

it("kiai has a beginning and an end", () => {
  expect([999, 1000, 1999, 2000, 5500, 6000].filter((time) => inKiai([1000, 2000, 5000, 6000], time))).toEqual([1000, 1999, 5500]);
});
