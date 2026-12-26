import { describe, expect, it } from "vitest";
import { damaged, doubles, inLook, OTHERS, shareOf, split, treemap, YEAR, type CareItem } from "./care";
import type { CareReport } from "./types";

const item = (id: string, more: Partial<CareItem> = {}): CareItem => ({
  id, set: 1, row: {} as CareItem["row"], stable: false, size: 10, kinds: [10, 0, 0, 0, 0], ruleset: 0, status: 1, maps: 1, played: 0, added: 0, ...more,
});
const all = (...items: CareItem[]) => new Map(items.map((one) => [one.id, one]));
const report = (more: Partial<CareReport>): CareReport => ({ sets: [], lazerSize: 0, stableSize: 0, duplicates: [], broken: [], named: [], ...more });

describe("library care", () => {
  it("knows what hasn't been played", () => {
    const now = 3 * YEAR;
    const looks = (one: CareItem) => (["all", "unplayed", "old"] as const).filter((look) => inLook(one, look, now));
    expect(looks(item("a"))).toEqual(["all", "unplayed"]);
    expect(looks(item("a", { played: YEAR }))).toEqual(["all", "old"]);
    expect(looks(item("a", { played: now }))).toEqual(["all"]);
    // played, but nobody knows when
    expect(looks(item("a", { played: 1 }))).toEqual(["all"]);
    expect(looks(item("a", { set: null }))).toEqual([]);
  });

  it("only calls a copy spare", () => {
    const items = all(item("new"), item("old", { size: 5 }), item("s", { stable: true, size: 50 }), item("pack"));
    const groups = doubles(report({ duplicates: [
      { kind: "same-set", sets: ["new", "old"], shared: 0 },
      { kind: "shared", sets: ["new", "pack"], shared: 1 },
      { kind: "stable-copy", sets: ["new", "s"], shared: 1 },
      { kind: "reupload", sets: ["new", "gone"], shared: 0 },
    ] }), items);
    expect(groups.map((group) => [group.kind, group.spare.map((one) => one.id)])).toEqual([["stable-copy", ["s"]], ["same-set", ["old"]], ["shared", []]]);
  });

  it("puts broken songs first", () => {
    const broken = (set: string, what: "song" | "background" | "files") => ({ set, what, how: "missing" as const, count: 1 });
    const found = damaged(report({ broken: [broken("a", "files"), broken("b", "background"), broken("b", "song"), broken("x", "song")] }), all(item("a"), item("b")));
    expect(found.map(([one, what]) => [one.id, what.map((b) => b.what)])).toEqual([["b", ["song", "background"]], ["a", ["files"]]]);
  });

  it("splits the space", () => {
    const items = [item("a", { kinds: [4, 6, 0, 0, 0], ruleset: 3 }), item("b", { kinds: [10, 0, 0, 0, 0] })];
    expect(split(items, "kind")).toEqual([{ key: 0, size: 14, count: 2 }, { key: 1, size: 6, count: 1 }]);
    expect(split(items, "ruleset").map((part) => part.key)).toEqual([0, 3]);
    expect(shareOf(items[0], "kind", 1, [])).toBe(6);
    expect(shareOf(items[0], "kind", null, [])).toBe(10);
  });

  it("puts the rarest statuses together", () => {
    const items = [1, 2, 3, 4, 5, 6, 7].map((status) => item(String(status), { status, size: 100 - status }));
    const parts = split(items, "status");
    expect(parts.map((part) => [part.key, part.count])).toEqual([[1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [OTHERS, 2]]);
    expect(items.map((one) => shareOf(one, "status", OTHERS, parts))).toEqual([0, 0, 0, 0, 0, 94, 93]);
  });

  it("fills the map", () => {
    const sizes = [60, 30, 20, 20, 10, 5, 5, 0];
    const tiles = treemap(sizes, 300, 100);
    expect(tiles).toHaveLength(sizes.length);
    tiles.forEach((tile, i) => {
      expect(tile.w * tile.h).toBeCloseTo(sizes[i] * 200, 5);
      expect(tile.x + tile.w).toBeLessThan(300.001);
      expect(tile.y + tile.h).toBeLessThan(100.001);
      if (sizes[i]) expect(Math.max(tile.w / tile.h, tile.h / tile.w)).toBeLessThan(4);
    });
    expect(treemap([], 10, 10)).toEqual([]);
  });
});
