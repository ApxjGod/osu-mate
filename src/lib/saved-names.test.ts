import { expect, it } from "vitest";
import { moveSaved } from "./saved-names";

it("moves settings to their new names without overwriting newer ones", () => {
  const m = new Map([["fumen.lang", "de"], ["fumen-compare-recent", "[1]"], ["fumen.practice", "old"], ["osu-mate.practice", "new"], ["other", "x"]]);
  moveSaved({
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  });
  expect(Object.fromEntries(m)).toEqual({ "osu-mate.lang": "de", "osu-mate-compare-recent": "[1]", "osu-mate.practice": "new", other: "x" });
});
