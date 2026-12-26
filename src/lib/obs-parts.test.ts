import { describe, expect, it } from "vitest";
import type { Attempt } from "./attempts";
import { better, sessionStartOf, triesPart } from "./obs-parts";

const MINUTE = 60_000;

describe("the tries on a map", () => {
  /** One after another, on a map of 100 s. */
  const tries = ([
    ["fail", 30_000, { missesAt: [28_500, 29_400] }], ["quit", 10_000, {}], ["fail", 31_000, { missesAt: [29_800, 30_600] }],
    ["pass", 100_000, { accuracy: 0.97, score: 8, pp: 210, rank: "S" }], ["pass", 100_000, { accuracy: 0.99, score: 9, pp: 205, rank: "S" }], ["fail", 50_000, {}],
  ] as const).map(([outcome, reached, more], i) => ({
    md5: "m", started: i * MINUTE, outcome, reached, failedAt: outcome === "fail" ? reached : null, firstObject: 0, lastObject: 100_000, missesAt: [], ...more,
  }) as unknown as Attempt);

  it("are counted, whatever their order", () => {
    expect(triesPart("m", [...tries].reverse())).toEqual({
      md5: "m", count: 6, passes: 2, fails: 3, left: 1, furthest: 1, sincePass: 1, ends: [0.3, 0.1, 0.31, 0.5],
      spot: { a: 26_000, b: 32_000, stops: 2 }, best: { accuracy: 0.97, rank: "S", pp: 210, score: 8 },
    });
  });
  it("can be without a pass, or none at all", () => {
    expect(triesPart("m", tries.slice(0, 3))).toMatchObject({ best: null, sincePass: 3, furthest: 0.31 });
    expect(triesPart("m", [])).toMatchObject({ count: 0, furthest: null, spot: null, sincePass: 0 });
  });
  it("are better with more pp, or a higher score", () => {
    const is = (pp: number | null, score: number, thanPp: number | null, thanScore: number) => better({ pp, score }, { pp: thanPp, score: thanScore });
    expect([is(200, 1, 190, 9), is(null, 2, 300, 1), is(200, 1, 200, 2), is(200, 1, 200, 1)]).toEqual([true, true, false, false]);
  });
});

describe("the session", () => {
  const now = 1e9;
  /** Tries of two minutes that began so many minutes ago. */
  const start = (ago: number[], from?: number): number =>
    (now - sessionStartOf(ago.map((minutes) => ({ started: now - minutes * MINUTE, ended: now - (minutes - 2) * MINUTE })), now, from === undefined ? 0 : now - from * MINUTE)) / MINUTE;
  it("begins after an hour without a try", () => {
    expect([start([]), start([63]), start([5, 50, 100, 200])]).toEqual([0, 0, 100]);
    expect(start([200, 100, 50, 5])).toBe(100);
  });
  it("or when it was begun by hand", () => expect([start([100, 50, 5], 60), start([100, 50, 5], 500)]).toEqual([60, 100]));
});
