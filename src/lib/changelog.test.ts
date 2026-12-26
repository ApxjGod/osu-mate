import { describe, expect, it } from "vitest";
import { CHANGELOG, compareVersions, entriesSince } from "./changelog";

describe("versions", () => {
  it("are in the order of their numbers", () => {
    expect([["1.3.10", "1.3.9"], ["1.3.9", "1.3.10"], ["1.4.0", "1.4.0"], ["2.0.0", "1.9.9"]].map(([a, b]) => compareVersions(a, b))).toEqual([1, -1, 0, 1]);
  });
  it("that are new are those after the last one that was seen", () => {
    const list = ["1.3.10", "1.3.9", "1.3.8", "1.3.7"].map((version) => ({ version, date: "", en: [], de: [] }));
    const since = (seen: string, now: string): string[] => entriesSince(seen, now, list).map(({ version }) => version);
    expect([since("1.3.7", "1.3.9"), since("1.3.10", "1.3.10")]).toEqual([["1.3.9", "1.3.8"], []]);
  });
});

describe("what's new", () => {
  it("has the newest first", () => {
    const versions = CHANGELOG.map(({ version }) => version);
    expect(versions).toEqual([...versions].sort((a, b) => compareVersions(b, a)));
  });
  it.each(CHANGELOG)("in $version is told in both languages, without dashes", ({ date, en, de }) => {
    expect(date).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(Math.min(en.length, de.length)).toBeGreaterThan(0);
    expect([...en, ...de].filter((line) => /[—–]|--/.test(line))).toEqual([]);
  });
});
