import { describe, expect, it } from "vitest";
import { byDay, dayShift, GAP, mapsOf, sitEvents, sittings, type SitTry, skillsMoved, spent, weekShift, weekStart, weekSum } from "./sittings";
import type { Play } from "./types";

const MINUTE = 60_000;
/** a Thursday evening */
const NOW = new Date(2026, 5, 11, 19).getTime();
const HOUR = 60 * MINUTE;

/** Times are minutes from then. */
const tried = (from: number, long: number, outcome: SitTry["outcome"] = "pass", map = "one"): SitTry =>
  ({ md5: map, map, mode: 3, rate: 1, started: NOW + from * MINUTE, ended: NOW + (from + long) * MINUTE, outcome });
const played = (until: number, more: Partial<Play> = {}): Play =>
  ({ map: "one", mode: 3, date: NOW + until * MINUTE, rank: 4, acc: 0.95, score: 1, combo: 1, source: "lazer", ...more });
const events = (plays: Play[], tries: SitTry[]) => sitEvents(plays, tries, () => 3 * MINUTE, NOW - HOUR, NOW + 24 * HOUR);

describe("what was played", () => {
  it("is the same if a try and a score end together", () => {
    const [one, ...more] = events([played(2.5)], [tried(0, 2)]);
    expect([one.attempt!.map, one.play!.acc, more.length]).toEqual(["one", 0.95, 0]);
  });
  it("isn't if one was a fail, or it's another map", () => {
    expect(events([played(2)], [tried(0, 2, "fail")])).toHaveLength(2);
    expect(events([played(2, { map: "two" })], [tried(0, 2)])).toHaveLength(2);
  });
  it("took as long as the map, if only the end is known", () => {
    const [{ start, end }] = events([played(10, { rate: 1.5 })], []);
    expect(end - start).toBe(2 * MINUTE);
  });
  it("is in between two times, in its order", () => {
    expect(events([played(-90)], [tried(5, 1, "quit"), tried(0, 1, "retry"), tried(25 * 60, 1)]).map(({ outcome }) => outcome)).toEqual(["retry", "quit"]);
  });
});

describe("sittings", () => {
  it("end with a long pause", () => {
    const pause = GAP / MINUTE;
    const [first, second, ...more] = sittings(events([], [tried(0, 2), tried(10, 2, "fail"), tried(11 + pause, 3, "quit", "two"), tried(14 + 2 * pause, 1)]));
    expect(first).toMatchObject({ passes: 1, fails: 1, quits: 1, maps: 2, playing: 7 * MINUTE });
    expect([second.passes, more.length]).toEqual([1, 0]);
  });
  it("don't count time twice", () => {
    expect(sittings(events([played(4, { map: "two" })], [tried(0, 2)]))[0].playing).toBe(4 * MINUTE);
  });
  it("have their maps, with the best pass", () => {
    const [{ events: all }] = sittings(events([played(5, { acc: 0.9 }), played(8, { acc: 0.97 })], [tried(0, 1, "fail"), tried(3, 2), tried(6, 2), tried(9, 1, "pass", "two")]));
    expect(mapsOf(all).map(({ key, events: { length }, passes, best }) => [key, length, passes, best?.acc])).toEqual([["one", 3, 2, 0.97], ["two", 1, 1, undefined]]);
  });
});

describe("a week", () => {
  const monday = weekStart(NOW);
  it("begins on Monday", () => {
    const date = (time: number): string => new Date(time).toLocaleString("sv");
    expect([monday, weekStart(monday), weekShift(NOW, -2), dayShift(NOW, 3)].map(date)).toEqual(["2026-06-08 00:00:00", "2026-06-08 00:00:00", "2026-05-25 00:00:00", "2026-06-14 00:00:00"]);
  });
  it("has a sum, and its days", () => {
    // from ten minutes before midnight on
    const list = sittings(events([], [tried(0, 5, "retry"), tried(290, 30, "pass", "two")]));
    expect(weekSum(list)).toEqual({ playing: 35 * MINUTE, longest: 30 * MINUTE, sittings: 2, days: 1, tries: 2, maps: 2, passes: 1, fails: 0, quits: 0, retries: 1 });
    expect(byDay(list, monday).map((ms) => ms / MINUTE)).toEqual([0, 0, 0, 15, 20, 0, 0]);
  });
  it.each([[0, "0 min"], [5000, "1 min"], [40 * MINUTE, "40 min"], [HOUR, "1 h"], [95 * MINUTE, "1 h 35 min"]])("says %i ms as %s", (ms, words) => expect(spent(ms)).toBe(words));
});

describe("skills", () => {
  const points = [{ date: 10, values: [5, 4, 0] }, { date: 20, values: [6, 4, 0] }, { date: 30, values: [6, 4.001, 2] }];
  it("that went up are known", () => {
    expect(skillsMoved(points, 15, 25)).toEqual([{ index: 0, before: 5, after: 6 }]);
    expect(skillsMoved(points, 25, 40)).toEqual([{ index: 2, before: 0, after: 2 }]);
    expect(skillsMoved(points, 5, 15)).toEqual([{ index: 0, before: null, after: 5 }, { index: 1, before: null, after: 4 }]);
    expect(skillsMoved(points, 0, 5)).toEqual([]);
  });
});
