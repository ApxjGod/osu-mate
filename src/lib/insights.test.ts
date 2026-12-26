import { describe, expect, it } from "vitest";
import { agedTops, bestPp, gems, milestones, modKey, modReport, moodScore, playsFor, totalAfter, versusUsual, weighted, when, yearOf, type Row } from "./insights";
import type { Play } from "./types";

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 20, 12).getTime();
const row = (o: Partial<Play> & { sr?: number; key?: string } = {}): Row => {
  const { sr = 5, key = "a", ...play } = o;
  return { play: { mode: 0, date: NOW, rank: 4, acc: 0.95, score: 1, combo: 1, source: "both", ...play }, sr, bpm: 180, length: 60_000, ar: 9, title: key, artist: "", version: "", creator: "someone", key };
};

describe("accuracy against the usual", () => {
  it("doesn't hold hard maps against a play", () => {
    const d = versusUsual([row({ sr: 4, acc: 0.98 }), row({ sr: 5, acc: 0.96 }), row({ sr: 6, acc: 0.94 })]);
    d.forEach((x) => expect(x).toBeCloseTo(0, 6));
  });
  it("needs enough plays before it names a best hour", () => {
    const at = (h: number, acc: number) => row({ date: new Date(2026, 11, 14, h).getTime(), acc });
    expect(when(Array.from({ length: 7 }, () => at(20, 0.99))).bestHour).toBeNull();
    const w = when([...Array.from({ length: 8 }, () => at(20, 0.99)), ...Array.from({ length: 8 }, () => at(9, 0.9))]);
    expect(w.bestHour).toBe(10);
    // 14 December 2026 is a Monday
    expect(w.days[0].plays).toBe(16);
  });
});

it("reads mods as they play", () => {
  expect(modKey({ mods: ["CL", "NC", "HD"] })).toBe("DTHD");
  expect(modKey({ mods: ["CL", "NF"] })).toBe("NM");
  expect(modKey({})).toBe("NM");
});

it("reports mods with enough passes, the most pp first", () => {
  const r = modReport([...[100, 90, 80].map((pp) => row({ pp, mods: ["DT"] })), ...[200, 190, 180].map((pp) => row({ pp })), row({ pp: 999, mods: ["HR"] }), row({ failed: true, mods: ["DT"] })]);
  expect(r.map((x) => [x.mods, x.plays, x.pp])).toEqual([["NM", 3, 190], ["DT", 3, 90]]);
});

it("lists old top plays with something left to gain", () => {
  const old = NOW - 300 * DAY;
  const list = agedTops([row({ key: "miss", top: 1, pp: 200, date: old, hits: { miss: 4 } }), row({ key: "new", top: 2, pp: 190, hits: { miss: 4 } }), row({ key: "clean", top: 3, pp: 180, date: old, acc: 1 })], NOW);
  expect(list.map((r) => r.key)).toEqual(["miss"]);
});

it("finds the firsts in the order they came", () => {
  const m = milestones([row({ date: 3, pp: 160, sr: 6.1 }), row({ date: 1, pp: 60, sr: 5.2 }), row({ date: 2, pp: 70, sr: 7, mods: ["DT"], hits: { miss: 1 } }), row({ date: 4, acc: 1, sr: 1 })]);
  expect(m.map((x) => [x.kind, x.value])).toEqual([["pp", 50], ["stars", 5], ["pp", 150], ["stars", 6], ["ss", 1]]);
});

it("sums up a year", () => {
  const y = yearOf([row({ pp: 100 }), row({ pp: 120 }), row({ key: "b", pp: 90, rate: 1.5 }), row({ date: new Date(2025, 5, 1).getTime() })], 2026);
  expect([y.plays, y.maps, y.days, y.most?.plays, y.time]).toEqual([3, 2, 1, 2, 160_000]);
  expect(y.best.map((r) => r.play.pp)).toEqual([120, 90]);
  expect(yearOf([], 2026).most).toBeNull();
});

it("only calls a map forgotten when nothing on it is recent", () => {
  const old = NOW - 500 * DAY;
  expect(gems([row({ key: "a", date: old }), row({ key: "b", date: old }), row({ key: "b" }), row({ key: "c", date: old, rank: 1 })], NOW).map((r) => r.key)).toEqual(["a"]);
});

describe("pp", () => {
  const best = [{ key: "a", pp: 100 }, { key: "b", pp: 80 }];
  it("weighs and counts a map once", () => {
    expect(weighted([80, 100])).toBeCloseTo(176);
    expect(bestPp([row({ pp: 100, top: 1 }), row({ pp: 90, top: 2 }), row({ key: "b", pp: 80, top: 3 }), row({ key: "c", pp: 500 })])).toEqual(best);
  });
  it("adds a play, or replaces the one on the same map", () => {
    expect(totalAfter(best, 200, 120)).toBeCloseTo(200 - 176 + 120 + 95 + 80 * 0.9025);
    expect(totalAfter(best, 200, 120, "a")).toBeCloseTo(200 - 176 + 120 + 76);
    expect(totalAfter(best, 200, 90, "a")).toBe(200);
  });
  it("counts the plays to a target", () => {
    expect(playsFor(best, 200, 100, 200)).toBe(0);
    expect(playsFor(best, 200, 100, 210)).toBe(1);
    expect(playsFor(best, 200, 10, 5000)).toBeNull();
  });
});

it("hears a mood in the tags and the speed", () => {
  const s = (tags: string) => ({ tags, title: "x", source: "" });
  expect(moodScore(s("lofi piano"), 90, "chill")).toBe(3);
  expect(moodScore(s("speedcore"), 220, "hype")).toBe(3);
  expect(moodScore(s(""), 90, "sad")).toBe(0);
});
