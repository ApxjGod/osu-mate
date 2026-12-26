import { describe, expect, it } from "vitest";
import {
  aggregate, type Aim, aimFor, bestPerChart, type Counted, easiestAim, FEW_PLAYS, foundVibro, keyModes, looksOverrated, MORE_SUGGESTIONS, msdAt, type MsdRows,
  OVERRATED, practice, rateFor, type Skill, skillHistory, skills, SKILLSETS, suggest,
} from "./skills";
import type { MapRow, MsdSkill, Play } from "./types";

type Some = Partial<Record<MsdSkill, number>>;
const at = (skill: MsdSkill): number => SKILLSETS.indexOf(skill);
const JACK = at("jackspeed");

/** A library, and where each map is in it. */
function library(...given: [id: string, more?: Partial<MapRow>][]) {
  const usual = { set: 0, mode: 3, status: 1, sr: 4, bpm: 180, length: 120_000, objects: 1000, holds: 0, hp: 8, cs: 4, od: 8, ar: 0 };
  const maps = given.map(([id, more], i): MapRow => ({ ...usual, set: i, id, version: id, ...more }));
  const places = new Map(maps.map(({ id }, i) => [id, i]));
  return { maps, index: (id: string | undefined) => places.get(id ?? "") };
}
/** A pass worth `overall`, and four fifths of it for each skill that isn't given. */
const pass = (map: string, overall: number, more: Partial<Play> = {}, own: Some = {}): Play => ({
  map, mode: 3, date: 1, rank: 4, acc: 0.96, score: 1, combo: 1, source: "lazer", wife: 0.95, ssr: [overall, ...SKILLSETS.map((skill) => own[skill] ?? overall * 0.8)], ...more,
});
const fast = (rate: number): Partial<Play> => ({ rate, mods: ["DT"] });
const worth = (charts: Counted[]): [string, number][] => charts.map(({ map, ssr }) => [map.id, ssr[0]]);

describe("many values made one", () => {
  it("are what Etterna makes of them", () => {
    // the skills of a player at mania-tracker, who are 32.82 overall
    expect(aggregate([33.7, 33.41, 32.87, 32.2, 32.17, 31.82, 23.72], 0.1, 1.125)).toBeCloseTo(32.82, 1);
    expect(aggregate(Array(50).fill(30))).toBeCloseTo(30.84, 1);
  });
  it("take many good plays, and don't mind bad ones", () => {
    const grown = [0, 1, 10, 50].map((plays) => aggregate(Array(plays).fill(30)));
    expect(grown).toEqual([...grown].sort((a, b) => a - b));
    expect(aggregate([30, 12, 30])).toBeCloseTo(aggregate([30, 30]));
    expect(aggregate([30, 25, 12], 0.1, 1.05, true)).toBeCloseTo(aggregate([12, 30, 25]));
  });
});

describe("the plays that count", () => {
  const { maps, index } = library(["one", { notesKey: "n1" }], ["two"], ["three"], ["seven", { cs: 7 }], ["drum", { mode: 1 }], ["one faster", { notesKey: "n1" }]);
  const best = (plays: Play[], more?: Parameters<typeof bestPerChart>[4]) => bestPerChart(plays, index, maps, 4, more);

  it("are the best pass at each speed", () => {
    const plays = [
      pass("one", 20), pass("one", 23), pass("one", 26, fast(1.4)), pass("two", 17, { mods: ["HD"], date: 9 }),
      pass("two", 40, { failed: true }), pass("two", 40, { mods: ["HO"] }), pass("three", 40, { ssr: undefined }), pass("seven", 40), pass("drum", 40, { mode: 1 }),
    ];
    expect(worth(best(plays))).toEqual([["one", 26], ["one", 23], ["two", 17]]);
    expect(worth(best(plays, { until: 5 }))).toEqual([["one", 26], ["one", 23]]);
    expect(keyModes([...plays, pass("three", 1)], index, maps)).toEqual([{ keys: 4, plays: 7 }, { keys: 7, plays: 1 }]);
  });

  it("are two of a chart at most, with its faster copies", () => {
    const plays = [pass("one", 20), pass("one", 21, fast(1.2)), pass("one faster", 25), pass("one faster", 24), pass("two", 10)];
    expect(worth(best(plays))).toEqual([["one faster", 25], ["one", 21], ["two", 10]]);
  });

  it("aren't of a chart that was left out, or of its copies", () => {
    const plays = [pass("one", 20), pass("one faster", 25), pass("two", 15)];
    const without = (key: string) => worth(best(plays, { leftOut: new Set([key]) })).map(([id]) => id);
    expect([without("n1"), without("one"), without("two")]).toEqual([["two"], ["one faster", "two"], ["one faster", "one"]]);
    expect(skillHistory(plays, index, maps, 4, new Set(["n1"])).at(-1)!.values[0]).toBeCloseTo(skills(best([plays[2]])).overall!);
  });

  it("aren't vibro, and those are listed", () => {
    const plays = [
      pass("one", 20, { vibro: "adjusted" }), pass("two", 40, { vibro: "vibro" }), pass("two", 41, { ...fast(1.3), vibro: "vibro", date: 2 }),
      pass("three", 42, { vibro: "unrateable" }), pass("three", 12),
    ];
    expect(worth(best(plays))).toEqual([["one", 20], ["three", 12]]);
    expect(foundVibro(plays, index, maps, 4).map(({ map, kind, rates }) => [map.id, kind, rates])).toEqual([["two", "vibro", [1, 1.3]], ["three", "unrateable", [1]]]);
    expect(foundVibro(plays, index, maps, 7)).toEqual([]);
  });

  it("make a value for each skill, and one for all", () => {
    const sheet = skills(best([pass("one", 22, {}, { jackspeed: 12 }), pass("two", 20, {}, { jackspeed: 18 }), pass("three", 10)]));
    const jacks = sheet.skills[JACK];
    expect(jacks.top.map(({ map, worth }) => [map.id, worth])).toEqual([["two", 18], ["one", 12], ["three", 8]]);
    expect(jacks.value).toBeCloseTo(aggregate([18, 12, 8]));
    expect(jacks.carrying).toBe(1);
    expect(sheet.plays).toBe(3);
    expect(sheet.overall).toBeCloseTo(aggregate(sheet.skills.map(({ value }) => value!), 0.1, 1.125));
    const none = skills([]);
    expect([none.overall, none.skills[0].value]).toEqual([null, null]);
  });

  it("can be worth too much, once there are enough others", () => {
    const edge = 20 * OVERRATED;
    expect([[edge + 0.1, FEW_PLAYS], [edge - 0.1, FEW_PLAYS], [edge + 0.1, FEW_PLAYS - 1]].map(([value, plays]) => looksOverrated(value, 20, plays))).toEqual([true, false, false]);
    expect(looksOverrated(99, null, 99)).toBe(false);

    const many = library(...Array.from({ length: 40 }, (_, i): [string] => [`map ${i}`]));
    const stream = (top: number) => skills(bestPerChart(many.maps.map(({ id }, i) => pass(id, 20, {}, { stream: i ? 20 : top })), many.index, many.maps, 4)).skills[at("stream")];
    expect([stream(21).overrated, stream(30).overrated, stream(30).top[0].worth]).toEqual([0, 1, 30]);
  });

  it("move the skills from day to day", () => {
    const day = (days: number, hour = 12): number => Date.UTC(2026, 2, 1 + days, hour);
    const plays = [
      pass("one", 20, { date: day(0, 9) }), pass("two", 18, { date: day(0) }),
      // not better than what's there: worse, the third speed, a fail
      pass("one", 19, { date: day(1) }),
      pass("one", 22, { ...fast(1.1), date: day(2) }), pass("one", 18, { ...fast(0.9), date: day(3) }), pass("three", 50, { failed: true, date: day(4) }),
      pass("one faster", 25, { date: day(5) }), pass("three", 12, { date: day(6) }, { technical: 24 }),
    ];
    const points = skillHistory(plays, index, maps, 4);
    expect(points.map(({ date }) => date)).toEqual([day(0), day(2), day(5), day(6)]);
    for (const { date, values } of points) {
      const then = skills(best(plays, { until: date }));
      [then.overall, ...then.skills.map(({ value }) => value)].forEach((value, i) => expect(values[i]).toBeCloseTo(value!));
    }
    expect(skillHistory(plays, index, maps, 7)).toEqual([]);
  });
});

/** The difficulty at each tenth from 0.7 to 2 times the speed; each skill has a share of it. */
const rows = (usual: number, shares: Some = {}): MsdRows =>
  Array.from({ length: 14 }, (_, i) => [1, ...SKILLSETS.map((skill) => shares[skill] ?? 0.8)].map((share) => share * usual * (0.7 + i / 10)));
const JACKS = { jackspeed: 1 };

it("a chart's difficulty is known at every speed in between", () => {
  const all = rows(20);
  expect([0.7, 1, 1.05, 2].map((rate) => Math.round(msdAt(all, rate)![0] * 1000) / 1000)).toEqual([14, 20, 21, 40]);
  expect([msdAt(all, 0.6), msdAt(all, 2.1), msdAt(all.slice(1), 1)]).toEqual([null, null, null]);
});

describe("what to practise", () => {
  const aim: Aim = { from: 20, base: 20, lo: 20.2, ideal: 21, hi: 22 };
  const skill = (skillset: MsdSkill, value: number | null): Skill =>
    ({ skillset, value, plays: 5, carrying: 3, overrated: 0, top: value === null ? [] : [{ worth: value } as Skill["top"][number]] });

  it("is a little above the skill", () => {
    const all = [skill("stream", 20), skill("stamina", 25), skill("technical", null)];
    const [own, , unknown] = all.map((one) => aimFor(one, all)!);
    expect([own.from, own.lo, own.ideal, own.hi].map((value) => +value!.toFixed(3))).toEqual([20, 20.2, 21, 22]);
    // one that isn't known begins below the lowest
    expect([unknown.from, +unknown.base.toFixed(3)]).toEqual([null, 18.4]);
    expect(aimFor(all[2], [all[2]])).toBeNull();
  });

  it("is played as it is if it can be, or faster or slower", () => {
    const speed = (...given: Parameters<typeof rows>) => rateFor(rows(...given), JACK, aim)?.rate;
    expect([speed(21, JACKS), speed(25, JACKS), speed(15, JACKS)]).toEqual([1, 0.85, 1.4]);
    // too hard at any speed, and about something else
    expect([speed(45, JACKS), speed(21, { jackspeed: 0.8, stream: 1 })]).toEqual([undefined, undefined]);
  });

  it("is the easiest there is, for one who's below everything", () => {
    const low: Aim = { from: 0.01, base: 0.4, lo: 0.45, ideal: 0.47, hi: 0.49 };
    const flat = (value: number): MsdRows => Array(14).fill([value, value, 0, 0, 0, 0, 0, 0]);
    const easiest = easiestAim(0, low, [undefined, flat(8), flat(4)])!;
    expect([easiest.lo, easiest.hi]).toEqual([4, 6]);
    expect(rateFor(flat(4), 0, easiest)?.rate).toBe(1);
    expect([easiestAim(0, low, [flat(0.47)]), easiestAim(3, low, [flat(4)])]).toEqual([null, null]);
  });

  const { maps, index } = library(["right", { set: 1 }], ["right too", { set: 1 }], ["harder"], ["much harder"], ["mixed"], ["other"], ["seven", { cs: 7 }], ["hidden", { hidden: true }]);
  const charts = [rows(21, JACKS), rows(21.5, JACKS), rows(25, JACKS), rows(45, JACKS), rows(21, { ...JACKS, stream: 1.05 }), rows(21, { ...JACKS, stream: 1.3 }), rows(21, JACKS), rows(21, JACKS)];
  const best = (...plays: Play[]) => bestPerChart(plays, index, maps, 4);
  const picks = (counted: Counted[], more?: Parameters<typeof suggest>[6]) => suggest(JACK, aim, counted, maps, 4, (i) => charts[i], more);
  const ids = (...given: Parameters<typeof picks>) => picks(...given).map(({ map }) => map.id);

  it("is close to it and about it, and one of each set", () => {
    expect(ids([])).toEqual(["right", "mixed", "harder"]);
    expect(picks([])[0]).toMatchObject({ rate: 1, msd: 21, focus: 1 });
    expect(suggest(JACK, aim, [], maps, 4, () => undefined)).toEqual([]);
  });
  it("isn't what's left out, on the screen, or vibro", () => {
    expect(ids([], { exclude: new Set([0, 1]) })).toEqual(["mixed", "harder"]);
    expect(ids([], { leftOut: new Set(["mixed"]) })).toEqual(["right", "harder"]);
    const vibro = maps.map((map, i) => (i === 4 ? { ...map, vibro: 2 } : i === 2 ? { ...map, vibro: 1 } : map));
    expect(suggest(JACK, aim, [], vibro, 4, (i) => charts[i]).map(({ map }) => map.id)).toEqual(["right", "harder"]);
  });
  it("is something new first, and not what's passed already", () => {
    expect(ids(best(pass("right", 22, {}, { jackspeed: 19 })))).toEqual(["mixed", "right too", "harder"]);
    expect(ids(best(...["right", "right too"].map((id) => pass(id, 22, {}, { jackspeed: 21 }))))).toEqual(["mixed", "harder"]);
  });
  it("says what the skill would be then", () => {
    const after = (...plays: Play[]): number => picks(best(...plays), { exclude: new Set([1]) }).find(({ map }) => map.id === "right")!.after;
    const other = (rate: number, jackspeed: number) => pass("right", 22, fast(rate), { jackspeed });
    expect(after()).toBeCloseTo(aggregate([21]));
    // it would be the best of the two that count, or instead of the one at that speed
    expect(after(other(1.1, 19), other(1.2, 18))).toBeCloseTo(aggregate([21, 19]));
    expect(after(other(1, 19), other(1.2, 18))).toBeCloseTo(aggregate([21, 18]));
  });

  it("begins with the weakest skill, and has every chart once", () => {
    const small = library(["jacks"], ["tech"], ["both"]).maps;
    const difficulty = [rows(18.9, JACKS), rows(22.05, { technical: 1 }), rows(19, { ...JACKS, technical: 1 })];
    const now = SKILLSETS.map((skillset, i) => skill(skillset, { jackspeed: 18, technical: 21 }[skillset as string] ?? 25 + i));
    const plan = practice(now, [], small, 4, (i) => difficulty[i]);
    expect(plan.map((one) => one.skill.skillset).slice(0, 3)).toEqual(["jackspeed", "technical", "stream"]);
    expect(plan.map((one) => one.picks.map(({ map }) => map.id)).slice(0, 3)).toEqual([["jacks", "both"], ["tech"], []]);
    expect(MORE_SUGGESTIONS).toBeGreaterThan(plan[0].picks.length);
    // the next skill can have those that aren't shown
    expect(practice(now, [], small, 4, (i) => difficulty[i], { shown: () => 0 })[1].picks.map(({ map }) => map.id)).toEqual(["tech", "both"]);
  });
});
