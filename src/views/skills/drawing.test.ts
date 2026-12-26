import { describe, expect, it, vi } from "vitest";
vi.mock("../../ui/controls", () => ({ attachSegIndicator: () => {} }));
import { ringsFor } from "./radar";
import { gridFor, stepsOf } from "./trend";

describe("the radar's rings", () => {
  it("are around all values", () => {
    for (const values of [[], [5], [0.02, 0.05], [18.3, 24.9], [3, 80], [1000, 1200]]) {
      const { from, to, step } = ringsFor(values);
      expect(step).toBeGreaterThan(0);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);
      expect((to - from) / step).toBeLessThan(9.5);
      for (const value of values) expect(value >= from && value <= to).toBe(true);
    }
  });
});

describe("a skill over time", () => {
  const points = [{ date: 10, values: [1, 0] }, { date: 20, values: [2, 5] }, { date: 40, values: [3, 6] }];
  it("begins with where it stood", () => {
    expect(stepsOf(points, 0, 15, 45)).toEqual({ from: 30, to: 45, steps: [[30, 2], [40, 3]], moved: true });
    expect(stepsOf(points, 0, 2, 45)).toEqual({ from: 43, to: 45, steps: [[43, 3]], moved: false });
  });
  it("leaves out what wasn't rated yet", () => {
    expect(stepsOf(points, 1, Infinity, 45)!.steps).toEqual([[20, 5], [40, 6]]);
    expect(stepsOf([{ date: 1, values: [0] }], 0, Infinity, 45)).toBeNull();
  });
  it("has a few lines across", () => {
    expect(gridFor([20.2, 20.4])).toEqual([20, 21, 22]);
    expect(gridFor([3, 30])).toEqual([0, 10, 20, 30]);
    expect(gridFor([7])).toEqual([7, 8, 9]);
  });
});
