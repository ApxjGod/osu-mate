import { describe, expect, it } from "vitest";
import { companionPrefs, countsForPp, DEFAULT_COMPANION, drift, goalNow, nextOf, playXp, ppGain, sittingFor, trendLine, type NextMap } from "./companion";
import type { LivePlay } from "./types";

const play = (p: Partial<LivePlay>): LivePlay => ({ md5: "a", date: 0, stars: 4, length: 120_000, rate: null, mods: [], status: 1, beatmap: 1, map: null, statistics: {}, combo: 0, ...p }) as LivePlay;
const next = (key: string, beatmap: number): NextMap => ({ key, beatmap, title: "", artist: "", version: "", stars: 4, length: 0, mods: [], set: 1, map: null, bg: null });
const MIN = 60_000;

describe("companion", () => {
  it("fills in settings that are missing, inside too", () => {
    const p = companionPrefs({ companionWindow: { size: "mini", parts: { pool: false } as never } });
    expect(p.size).toBe("mini");
    expect(p.parts).toEqual({ ...DEFAULT_COMPANION.parts, pool: false });
    expect(companionPrefs({})).toEqual(DEFAULT_COMPANION);
  });

  it("counts what a session adds to the pp total", () => {
    const tops = [{ beatmap: 1, pp: 100, date: 5 }, { beatmap: 2, pp: 50, date: 5 }];
    expect(ppGain(tops, [], 10)).toBe(0);
    // worse than the best on the map: nothing
    expect(ppGain(tops, [{ beatmap: 1, pp: 80 }], 10)).toBe(0);
    // better: only the difference
    expect(ppGain(tops, [{ beatmap: 1, pp: 110 }], 10)).toBeCloseTo(10);
    // osu! has the play already: still counted as gained this session
    expect(ppGain([...tops, { beatmap: 3, pp: 200, date: 11 }], [{ beatmap: 3, pp: 200 }], 10)).toBeCloseTo(200 + 95 + 50 * 0.9025 - 100 - 47.5);
  });

  it("knows what osu! gives pp for", () => {
    expect(countsForPp(play({ mods: ["HD", "DT"], rate: 1.5 }))).toBe(true);
    expect(countsForPp(play({ mods: ["DT"], rate: 1.3 }))).toBe(false);
    expect(countsForPp(play({ mods: ["RX"] }))).toBe(false);
    expect(countsForPp(play({ status: 4 }))).toBe(false);
  });

  it("measures the day's goal", () => {
    const day = [play({ md5: "a" }), play({ md5: "a" }), play({ md5: "b", rate: 1.5, length: 180_000 })];
    expect(goalNow("maps", day)).toBe(2);
    expect(goalNow("minutes", day)).toBe(6);
    expect(goalNow("xp", day)).toBe(120);
    expect(playXp({ stars: null })).toBe(0);
  });

  it("counts sitting time up to the last break", () => {
    const at = (m: number) => ({ date: m * MIN });
    expect(sittingFor([at(98), at(85), at(70), at(20)], 100 * MIN)).toBe(30);
    expect(sittingFor([at(50)], 100 * MIN)).toBe(0);
  });

  it("suggests what wasn't skipped or played, and starts over at the end", () => {
    const list = [next("a", 1), next("b", 2), next("c", 3)];
    expect(nextOf(list, new Set(["a"]), [])?.key).toBe("b");
    expect(nextOf(list, new Set(["a"]), [play({ beatmap: 2 })])?.key).toBe("c");
    expect(nextOf(list, new Set(["a", "b", "c"]), [])?.key).toBe("a");
    expect(nextOf([], new Set(), [])).toBeNull();
  });

  it("draws the accuracy and says where it goes", () => {
    expect(trendLine([0.9, 1], 100, 20)).toEqual({ path: "M0 20L100 0", dots: [[0, 20], [100, 0]] });
    expect(drift([0.9, 0.9, 0.9, 0.95, 0.95, 0.95, 0.95, 0.95])).toBeCloseTo(0.05);
    expect(drift([0.9, 0.9])).toBeNull();
  });
});
