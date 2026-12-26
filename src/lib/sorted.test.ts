import { expect, it } from "vitest";
import { between, firstAfter, firstFrom, valueAt, whenReached } from "./sorted";

const times = [10, 20, 20, 40];

it("finds the first value from or after another", () => {
  expect([5, 10, 20, 21, 40, 41].map((t) => firstFrom(times, t))).toEqual([0, 0, 1, 3, 3, 4]);
  expect([5, 10, 20, 21, 40, 41].map((t) => firstAfter(times, t))).toEqual([0, 1, 3, 3, 4, 4]);
  expect(firstAfter([1, 9, 2, 9, 3, 9], 2, 2)).toBe(2);
});

it("follows a value on its way", () => {
  const values = [0, 5, 8, 10];
  expect([0, 15, 20, 30, 99].map((t) => valueAt(values, between(times, t)))).toEqual([0, 2.5, 8, 9, 10]);
  expect([-1, 5, 9, 11].map((v) => whenReached(times, values, v))).toEqual([10, 20, 30, Infinity]);
});
