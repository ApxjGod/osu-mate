import { describe, expect, it } from "vitest";
import type { Attempt } from "./attempts";
import type { Row } from "./insights";
import { levelFor, xpOf } from "./training";
import { almost, courseDone, courseOf, dailyOf, dayKey, levelOf, pick, planOf, planTime, streakOf, tiring, warmUp } from "./training";
import type { MapRow, Play } from "./types";

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 20, 12).getTime();
const map = (i: number, o: Partial<MapRow> = {}): MapRow => ({ set: i, id: `m${i}`, version: "", mode: 0, status: 1, sr: 3 + (i % 60) / 20, bpm: 120 + (i % 10) * 10, length: 60_000 + (i % 5) * 30_000, objects: 300, holds: 0, hp: 5, cs: 4, od: 8, ar: 7.5 + (i % 11) * 0.25, ...o });
const maps = Array.from({ length: 600 }, (_, i) => map(i));
const row = (m: MapRow, o: Partial<Play> = {}): Row => ({ play: { mode: 0, date: NOW - DAY, rank: 4, acc: 0.95, score: 1, combo: 1, source: "both", ...o }, sr: m.sr, bpm: m.bpm, length: m.length, ar: m.ar, title: "", artist: "", version: "", creator: "", key: m.id, map: m });
const rows = maps.slice(0, 50).map((m) => row(m));
const level = levelOf(rows, NOW)!;

describe("experience", () => {
  const pass = (sr: number, failed = false) => xpOf({ play: { failed }, sr } as unknown as Row);
  it("comes from passes only, 10 a star", () => {
    expect([pass(5), pass(4.67), pass(0.02), pass(5, true), pass(0)]).toEqual([50, 47, 1, 0, 0]);
  });
  it("makes each level 100 longer than the last", () => {
    expect([0, 99, 100, 299, 300].map((xp) => levelFor(xp).level)).toEqual([1, 1, 2, 2, 3]);
    expect(levelFor(350)).toEqual({ level: 3, from: 300, to: 600 });
  });
});

describe("level", () => {
  it("needs five good passes", () => expect(levelOf(rows.slice(0, 4), NOW)).toBeNull());
  it("doesn't count fails or mods that change the stars", () => {
    expect(levelOf(maps.slice(0, 9).map((m, i) => row(m, i % 2 ? { failed: true } : { mods: ["DT"] })), NOW)).toBeNull();
    expect(level.peak).toBeGreaterThan(level.comfort);
  });
});

describe("picking", () => {
  it("gives the same maps for the same seed, one a set, within the stars", () => {
    const a = pick(maps, 4, 5, 10, "x");
    expect(a).toEqual(pick(maps, 4, 5, 10, "x"));
    expect(a).not.toEqual(pick(maps, 4, 5, 10, "y"));
    expect(new Set(a.map((m) => m.set)).size).toBe(10);
    expect(a.every((m) => m.sr >= 4 && m.sr <= 5)).toBe(true);
  });
  it("has one challenge a day that can be reached", () => {
    const d = dailyOf(maps, rows, level, "2026-12-20")!;
    expect(d).toEqual(dailyOf(maps, rows, level, "2026-12-20"));
    expect(Math.abs(d.map.sr - level.comfort)).toBeLessThanOrEqual(0.4);
    expect(d.acc).toBeGreaterThanOrEqual(0.8);
    expect(d.acc).toBeLessThanOrEqual(0.99);
    expect(dailyOf([], rows, level, "x")).toBeNull();
  });
});

describe("session", () => {
  it("warms up from easy to hard", () => {
    const w = warmUp(maps, level, 10 * 60_000, "s");
    expect(w.length).toBeGreaterThan(2);
    expect(w.map((m) => m.sr)).toEqual(w.map((m) => m.sr).sort((a, b) => a - b));
  });
  it("fits the time and names no set twice", () => {
    for (const minutes of [20, 45, 90]) {
      const p = planOf(maps, rows, level, minutes, "s");
      const all = [...p.warm, ...p.work, ...p.fun];
      expect(new Set(all.map((m) => m.set)).size).toBe(all.length);
      expect(planTime(all)).toBeLessThanOrEqual(minutes * 60_000 * 1.15);
      expect(planTime(all)).toBeGreaterThan(minutes * 60_000 * 0.6);
    }
  });
});

it("counts days in a row, with today still open", () => {
  const d = (n: number) => dayKey(NOW - n * DAY);
  expect(streakOf([d(1), d(2)], NOW)).toBe(2);
  expect(streakOf([d(0), d(1), d(2), d(4)], NOW)).toBe(3);
  expect(streakOf([d(2)], NOW)).toBe(0);
  expect(streakOf([], NOW)).toBe(0);
});

it("lists what nearly went until it went", () => {
  const one = row(maps[0], { hits: { miss: 1 } });
  expect(almost([one], [], () => undefined, 0).map((x) => [x.why, x.value])).toEqual([["miss", 1]]);
  expect(almost([one, row(maps[0])], [] as Attempt[], () => undefined, 0)).toEqual([]);
  expect(almost([row(maps[0], { hits: { miss: 5 } })], [], () => undefined, 0)).toEqual([]);
});

it("only calls someone tired after an hour and a real drop", () => {
  const go = (late: number, from: number) => Array.from({ length: 14 }, (_, i) => ({ at: from + i, diff: i >= 9 ? late : 0 }));
  expect(tiring(go(-0.05, 0), 61 * 60_000)).toBe(true);
  expect(tiring(go(-0.05, 0), 30 * 60_000)).toBe(false);
  expect(tiring(go(-0.01, 0), 61 * 60_000)).toBe(false);
});

describe("courses", () => {
  it("raises the approach rate in the reading one", () => {
    const c = courseOf(maps, level, "reading", "s");
    expect(c.length).toBeGreaterThan(4);
    expect(c.map((m) => m.ar)).toEqual(c.map((m) => m.ar).sort((a, b) => a - b));
  });
  it("unlocks one after the other, from when it was started", () => {
    const ids = ["m1", "m2", "m3"];
    expect(courseDone(ids, [row(maps[1]), row(maps[3])], 0)).toBe(1);
    expect(courseDone(ids, [row(maps[1]), row(maps[2], { acc: 0.89 })], 0)).toBe(1);
    expect(courseDone(ids, [row(maps[1])], NOW)).toBe(0);
  });
});
