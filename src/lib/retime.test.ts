import { describe, expect, it } from "vitest";
import { heardAt } from "./retime";

describe("a sound in a replay", () => {
  const heard = heardAt([
    { note: 3000, at: null },
    { note: 3000, at: 2990 },
    { note: 1000, at: 1030 },
    { note: 2000, at: null },
  ]);

  it("comes when its note was hit", () => {
    expect(heard(1000)).toBe(1030);
    expect(heard(1001.5)).toBe(1030);
  });
  it("doesn't come if that never was", () => expect(heard(2000)).toBeNull());
  it("comes with the first of a chord", () => expect(heard(3000)).toBe(2990));
  it("stays where it is if it has no note", () => {
    expect(heard(1500)).toBe(1500);
    expect(heardAt([])(1500)).toBe(1500);
  });
});
