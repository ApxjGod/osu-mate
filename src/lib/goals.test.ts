import { describe, expect, it } from "vitest";
import { bestAcc, type Goal, goalContext, goalNow, type GoalSpec, goalTarget, goalTitle, isReached, isRetired, progress, STD_SKILL_CURVE_SCALE, suggestTarget } from "./goals";
import { lang } from "./i18n";
import curves from "./osu-skill-curves.json";
import { aggregate, SKILLSETS } from "./skills";
import type { MapRow, Play } from "./types";

const jacks: GoalSpec = { kind: "skill", keys: 4, skillset: "jackspeed", target: 24 };
const chart = (acc = 0.96, rate = 1): GoalSpec => ({ kind: "chart", map: "one", title: "Title", version: "Hard", acc, rate });
const profile = (metric: "pp" | "rank", target: number, ruleset: "osu" | "taiko" | "mania" = "mania"): GoalSpec => ({ kind: "profile", ruleset, metric, target });
const kept = (goal: GoalSpec, start: number | null = null, done?: number): Goal => ({ id: "g", created: 0, start, done, ...goal });

const maps = ["one", "two"].map((id): MapRow => ({ set: 0, id, version: id, mode: 3, status: 1, sr: 4, bpm: 180, length: 1, objects: 1, holds: 0, hp: 8, cs: 4, od: 8, ar: 0 }));
const pass = (map: string | undefined, acc: number, more: Partial<Play> = {}): Play => ({ map, mode: 3, date: 1, rank: 4, acc, score: 1, combo: 1, source: "lazer", ...more });

describe("a goal that's no use any more", () => {
  const speed = (scale?: string) => ({ kind: "osu-skill", skillset: "speed", label: "Speed", target: 150, scale }) as GoalSpec;
  it("was set on another scale", () => {
    expect(curves.scale).toBe(STD_SKILL_CURVE_SCALE);
    expect([undefined, "pattern-demand-v1", "pattern-reading-ratios-v4", STD_SKILL_CURVE_SCALE].map((scale) => isRetired(speed(scale)))).toEqual([true, true, true, false]);
  });
  it("or is for a skill there isn't", () => {
    expect(isRetired({ kind: "skill", keys: 4, pattern: "jacks", target: 4 } as never)).toBe(true);
    expect([jacks, chart(), profile("pp", 1)].map(isRetired)).toEqual([false, false, false]);
  });
});

describe("where one is now", () => {
  it("is the best pass of the chart, at least that fast", () => {
    const plays = [
      pass("one", 0.95), pass("one", 0.92, { mods: ["DT"], rate: 1.5 }), pass("one", 0.97, { mods: ["HT"], rate: 0.75 }),
      pass("one", 1, { failed: true }), pass("one", 1, { mods: ["HO"] }), pass(undefined, 0.9, { beatmapId: 5 }),
    ];
    expect([0.75, 1, 1.2, 1.6].map((rate) => bestAcc(plays, { map: "one", rate }))).toEqual([0.97, 0.95, 0.92, null]);
    expect(bestAcc(plays, { map: "gone", beatmapId: 5, rate: 1 })).toBe(0.9);
  });

  it("is the skill, or what osu! says", () => {
    const [first, second] = [[15, 18, 12, 14, 19, 10, 13], [21, 20, 14, 16, 12, 11, 15]];
    const context = goalContext({
      plays: [pass("one", 0.95, { wife: 0.95, ssr: [20, ...first] }), pass("two", 0.96, { wife: 0.95, ssr: [22, ...second] })],
      stats: { mania: { pp: 2400, rank: 30_000 }, osu: { pp: 0, rank: null } } as never,
    }, maps, (id) => maps.findIndex((map) => map.id === id));
    const each = SKILLSETS.map((_, i) => aggregate([first[i], second[i]]));
    expect(goalNow(jacks, context)).toBeCloseTo(each[SKILLSETS.indexOf("jackspeed")]);
    expect(goalNow({ ...jacks, skillset: "overall" } as GoalSpec, context)).toBeCloseTo(aggregate(each, 0.1, 1.125));
    expect([
      { ...jacks, keys: 7 } as GoalSpec, chart(), profile("pp", 1), profile("rank", 1), profile("rank", 1, "osu"), profile("pp", 1, "taiko"),
    ].map((goal) => goalNow(goal, context))).toEqual([null, 0.95, 2400, 30_000, null, null]);
  });
});

describe("how far one is", () => {
  it("is all of it when it's reached, which for a rank is lower", () => {
    const reached: [GoalSpec, number | null, boolean][] = [
      [jacks, 24, true], [jacks, 23.99, false], [chart(), 0.96, true], [profile("rank", 500), 499, true], [profile("rank", 500), 501, false], [profile("pp", 500), null, false],
    ];
    for (const [goal, now, is] of reached) expect(isReached(goal, now)).toBe(is);
    expect(progress(kept(jacks, 20), 24.5)).toBe(1);
    expect(progress(kept(jacks, 20, 7), 20)).toBe(1);
  });
  it("is counted from where it began", () => {
    expect([19, 20, 22].map((now) => progress(kept(jacks, 20), now))).toEqual([0, 0, 0.5]);
    // from ten percent below, if the chart wasn't passed
    expect(progress(kept(chart()), 0.91)).toBeCloseTo(0.5);
    expect(progress(kept(chart()), null)).toBe(0);
  });
  it.each(["osu", "mania"] as const)("is only near the end for what osu! says, in %s", (ruleset) => {
    for (const start of [null, 0, 1900]) {
      const pp = kept(profile("pp", 2000, ruleset), start);
      expect([900, 1600, 1800, 1900, 2000].map((now) => +progress(pp, now).toFixed(6))).toEqual([0, 0, 0.5, 0.75, 1]);
      const rank = kept(profile("rank", 10_000, ruleset), start);
      expect([50_000, 20_000, 10_000 * Math.SQRT2, 10_000].map((now) => +progress(rank, now).toFixed(6))).toEqual([0, 0, 0.5, 1]);
    }
  });
});

describe("in the dialog", () => {
  it.each([
    ["skill", null, 15], ["skill", 25.37, 26], ["skill", 25.6, 26.5], ["chart", 0.912, 0.96], ["chart", 0.962, 0.97], ["chart", 0.998, 1],
    ["pp", 6205, 6300], ["rank", 5026, 4000], ["rank", 123_456, 98_000],
  ] as const)("the next %s after %s is %s", (what, now, next) => expect(suggestTarget(what, now)).toBeCloseTo(next));

  it("it's in words", () => {
    const words = (en: string, de: string): string => (lang === "de" ? de : en);
    expect([jacks, { ...jacks, keys: 7, skillset: "overall" } as GoalSpec, profile("rank", 4000, "taiko")].map(goalTitle)).toEqual(["Jackspeed 4K", "Overall 7K", words("osu!taiko rank", "osu!taiko-Rang")]);
    expect([jacks, profile("rank", 4000), chart(0.96, 1.1)].map(goalTarget)).toEqual([words("24.00", "24,00"), words("#4,000", "#4.000"), words("96.00% at 1.10× or faster", "96,00 % bei 1,10× oder schneller")]);
  });
});
