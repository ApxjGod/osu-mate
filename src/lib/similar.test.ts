import { describe, expect, it } from "vitest";
import { differences, likeness, mainPattern, print, similarTo } from "./similar";
import type { MapRow } from "./types";

/** stream, jumpstream, handstream, chordjack, jacks, long notes */
const STREAMS = [10, 60, 10, 5, 5, 0];
const map = (id: string, more: Partial<MapRow> = {}): MapRow =>
  ({ set: 0, id, version: id, mode: 3, status: 1, sr: 4, bpm: 180, length: 120_000, objects: 1200, holds: 0, hp: 8, cs: 4, od: 8, ar: 0, shares: STREAMS, ...more });
const circles = (id: string, more: Partial<MapRow> = {}): MapRow => map(id, { mode: 0, sr: 5, ar: 9.3, shares: undefined, ...more });

const one = map("one");
const like = (other: Partial<MapRow>, than: MapRow = one) => likeness(print(than), print({ ...than, id: "other", ...other }));

describe("how alike two maps are", () => {
  it("is less with everything that's different", () => {
    const scores = [{}, { sr: 4.4 }, { sr: 4.8 }].map((more) => like(more).score);
    expect(scores[0]).toBe(1);
    expect(scores).toEqual([...new Set(scores)].sort((a, b) => b - a));
    expect(like({ sr: 4.4 }).diffs.sr).toBeCloseTo(1);
    expect(like({ shares: [10, 30, 10, 5, 35, 0] }).diffs.patterns).toBeCloseTo(1);
  });
  it("doesn't mind what isn't known of the first, but of the second", () => {
    const unknown = map("unknown", { shares: undefined });
    expect(like({ shares: STREAMS }, unknown).score).toBe(1);
    const other = like({ shares: undefined });
    expect([other.score < 1, other.diffs.patterns]).toEqual([true, undefined]);
  });
  it("is said in words, the most important first", () => {
    const words = (than: MapRow, more: Partial<MapRow>): string[] => differences(than, { ...than, ...more }, like(more, than));
    expect(words(one, { sr: 4.6, shares: [5, 15, 5, 5, 70, 0] })).toEqual(["more jacks", "harder"]);
    expect(words(one, { sr: 4.05 })).toEqual([]);
    expect(words(circles("c"), { ar: 8, cs: 5 })).toEqual(["lower AR", "smaller circles"]);
  });
});

describe("maps like another", () => {
  /** What's found, in a library that has the first one too. */
  const find = (than: MapRow, others: MapRow[], more?: Parameters<typeof similarTo>[2]): string[] => {
    const all = [than, ...others.map((other, i) => ({ ...other, set: other.set || i + 1 }))];
    return similarTo(than, all, more).map(({ mapIdx }) => all[mapIdx].id);
  };
  it("are the closest, of the same kind", () => {
    const others = [map("jacks", { shares: [5, 10, 5, 20, 60, 0] }), map("close", { sr: 4.1 }), map("seven", { cs: 7 }), map("hard", { sr: 7 }), map("hidden", { hidden: true }), circles("circles")];
    expect(find(one, others)).toEqual(["close", "jacks"]);
    expect(similarTo(one, [one, map("same set")], { excludeSet: 0 })).toEqual([]);
  });
  it("are there once, and only so many", () => {
    const copies = [map("lazer", { onlineId: 7 }), map("stable", { onlineId: 7 }), map("itself", { onlineId: 1 })];
    expect(find({ ...one, onlineId: 1 }, copies)).toEqual(["lazer"]);
    const named = [map("first", { version: "Hard" }), map("second", { version: "Hard", sr: 4.1 }), map("third", { version: "one" })];
    expect(find(one, named, { same: ({ version }) => version })).toEqual(["first"]);
    expect(find(one, Array.from({ length: 30 }, (_, i) => map(`${i}`)), { limit: 5 })).toHaveLength(5);
  });
  it("in osu! have a similar AR, and above all speed", () => {
    expect(find(circles("c", { bpm: 200 }), [circles("slow", { bpm: 150 }), circles("low", { ar: 8, bpm: 200 }), circles("same", { sr: 5.1, bpm: 200 })])).toEqual(["same", "low", "slow"]);
  });
});

it("a map has a pattern that's most of it, if it's known", () => {
  expect([mainPattern(one), mainPattern(circles("c"))]).toEqual(["60% jumpstream", ""]);
});
