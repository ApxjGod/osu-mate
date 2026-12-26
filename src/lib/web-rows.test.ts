import { describe, expect, it } from "vitest";
import type { Row } from "./insights";
import type { PpMap } from "./pp-catalog";
import { courseDone, courseOf, dailyOf, planOf } from "./training";
import type { MapRow } from "./types";
import { isOn, isWeb, webId, webRows } from "./web-rows";

const pp = (i: number, o: Partial<PpMap> = {}): PpMap => ({
  mods: 0, beatmap: 1000 + i, farm: 1, pp: 100, version: "Insane", set: 500 + i, length: 60 + (i % 5) * 30, stars: 3 + (i % 60) / 20, bpm: 120 + (i % 10) * 10,
  ar: 8 + (i % 8) * 0.25, cs: 4, od: 8, hp: 5, title: `t${i}`, artist: "a", plays: i, words: "", ...o,
});
const rows = webRows(Array.from({ length: 600 }, (_, i) => pp(i)), 0);
const play = (o: Partial<Row["play"]>, map?: Partial<MapRow>): Row => ({ play: { acc: 0.95, date: 10, failed: false, ...o }, map, sr: 4 }) as unknown as Row;
const level = { comfort: 4.5, peak: 5.5, from: 50 };

describe("osu!'s maps", () => {
  it("come once, without mods, and only sane ones", () => {
    const list = webRows([pp(1), pp(1), pp(2, { mods: 64 }), pp(3, { stars: 1.6e6 }), pp(4, { stars: NaN }), pp(5, { length: 5 }), pp(6)], 0);
    expect(list.map((m) => m.web.beatmap)).toEqual([1001, 1006]);
    expect(list[0].length).toBe(90_000);
    expect(isWeb(list[0])).toBe(true);
  });
  it("know a play before and after the map was added", () => {
    expect(isOn(play({ beatmapId: 1001 }), webId(1001))).toBe(true);
    expect(isOn(play({}, { id: "guid", onlineId: 1001 }), webId(1001))).toBe(true);
    expect(isOn(play({}, { id: "guid", onlineId: 1001 }), "guid")).toBe(true);
    expect(isOn(play({ beatmapId: 1002 }), webId(1001))).toBe(false);
    expect(isOn(play({}), webId(1001))).toBe(false);
  });
  it("make a challenge, a session and a course", () => {
    expect(isWeb(dailyOf(rows, [], level, "2026-12-25")!.map)).toBe(true);
    const plan = planOf(rows, [], level, 45, "s");
    expect(plan.warm.length && plan.work.length && plan.fun.length).toBeTruthy();
    const course = courseOf(rows, level, "reading", "s").map((m) => m.id);
    expect(course.length).toBeGreaterThan(4);
    expect(courseDone(course, [play({ beatmapId: Number(course[0].slice(4)) })], 0)).toBe(1);
  });
});
