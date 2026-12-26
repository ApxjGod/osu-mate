import { describe, expect, it } from "vitest";
import { ppAlong, ppAxis } from "./pp-graph";

describe("the pp graph", () => {
  it("knows the pp between two points", () => {
    const line: [number, number][] = [[0, 100], [10, 80], [20, 70]];
    expect([0, 5, 10, 15, 20, 99].map((count) => ppAlong(line, count))).toEqual([100, 90, 80, 75, 70, 70]);
  });
  it("starts at 0 only if a line goes far down", () => {
    expect(ppAxis(400, 60).from).toBe(0);
    const { from, to, marks } = ppAxis(400, 340);
    expect(from).toBeGreaterThan(200);
    expect(from).toBeLessThanOrEqual(340);
    expect(to).toBeGreaterThan(400);
    expect(marks[0]).toBe(from);
    expect(marks.at(-1)).toBeLessThanOrEqual(to);
  });
  it("copes with a map that's worth nothing", () => {
    const { from, to } = ppAxis(0, 0);
    expect(to).toBeGreaterThan(from);
  });
});
