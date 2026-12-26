import { describe, expect, it, vi } from "vitest";
import type { Pool } from "../../lib/pools";

vi.mock("../../lib/api", () => ({ api: {}, asApiError: (error: unknown) => error }));
vi.mock("../../lib/kept-list", () => ({ KeptList: class { all = []; } }));
const { store } = await import("../../lib/store");
const { goalOf, harderBy, isKind, isOsuLink, linkedDifficulty, pickFor, candidates } = await import("./fit");

const map = (id: number, sr: number, more = {}) => ({ id: `m${id}`, set: id, mode: 3, cs: 4, sr, srDt: sr * 1.5, bpm: 180, length: 90_000, objects: 1000, holds: 0, ...more });
const maps = [map(0, 2), map(1, 3), map(2, 4), map(3, 5), map(4, 4.1, { set: 2 }), map(5, 4, { holds: 700 }), map(6, 4, { cs: 7 })];
Object.assign(store, { snap: { maps, sets: maps.map((_, i) => ({ id: `s${i}`, title: `Set ${i}`, artist: "", creator: "" })) } });

const pool = (filled: Record<string, number>, mods: string[] = []): Pool => ({
  id: "p", name: "Cup", mode: 3, keys: 4, note: "", created: 0, updated: 0,
  categories: [{ code: "RC", count: 4, mods }, { code: "LN", count: 2, mods: [] }, { code: "TB", count: 1, mods: [] }],
  slots: Object.entries(filled).map(([slot, at]) => ({ slot, map: `m${at}`, note: "" })),
});

describe("a slot", () => {
  it("should be as hard as the others of its kind say", () => {
    expect(goalOf(pool({ RC1: 0, RC2: 1 }), "RC4")).toBeCloseTo(5);
    expect(goalOf(pool({ RC1: 0, RC4: 3 }), "RC2")).toBeCloseTo(3);
    // with only one there's a small step to the next
    expect(goalOf(pool({ RC2: 1 }), "RC3")).toBeCloseTo(3.15);
    // none of its kind: like the pool
    expect(goalOf(pool({ RC1: 0, RC2: 2 }), "TB")).toBeCloseTo(3);
    expect(goalOf(pool({}), "TB")).toBeNull();
    // the one that's there, with the slot's mods
    expect(goalOf(pool({ RC1: 0 }, ["DT"]), "RC1")).toBeCloseTo(3);
    expect(harderBy(["DT"])).toBeCloseTo(1.5);
  });
  it("gets maps of its kind only, the closest first", () => {
    const some = pool({ RC1: 0, RC2: 1 });
    const found = candidates(some, "RC3", maps.keys(), true).map(({ place }) => place);
    expect(found).not.toContain(5);
    expect(found).not.toContain(6);
    expect(found.slice(0, 2).sort()).toEqual([2, 4]);
    expect(candidates(some, "RC3", maps.keys(), false).map(({ place }) => place)).toContain(5);
  });
  it("is filled with something that isn't in the pool yet", () => {
    // 4 is of the same set as 2
    expect(pickFor(pool({ RC1: 0, RC2: 1, RC3: 2 }), "RC4", () => 0)).toBe(3);
    expect(pickFor(pool({}), "LN1", () => 0)).toBe(5);
    expect(pickFor(pool({ LN1: 5 }), "LN2", () => 0)).toBeUndefined();
  });
  it.each([["RC", 0.05, true], ["RC", 0.3, false], ["HB", 0.3, true], ["LN", 0.3, false], ["LN", 0.5, true], ["EX", 0.9, true]])("%s with %f held notes: %s", (code, holds, fits) => {
    expect(isKind(code, { mode: 3, objects: 100, holds: holds * 100 })).toBe(fits);
    expect(isKind(code, { mode: 0, objects: 100, holds: holds * 100 })).toBe(true);
  });
});

it.each([
  ["75", 75], [" https://osu.ppy.sh/beatmapsets/1#osu/75 ", 75], ["osu.ppy.sh/b/75", 75], ["https://osu.ppy.sh/beatmaps/75?mode=osu", 75], ["osu://b/75", 75], ["https://osu.ppy.sh/p/beatmap?b=75", 75],
  ["https://osu.ppy.sh/beatmapsets/1", null], ["https://example.com/b/75", null], ["freedom dive", null], ["0", null],
])("%s is difficulty %s", (text, id) => {
  expect(linkedDifficulty(text)).toBe(id);
  expect(isOsuLink("75")).toBe(false);
});
