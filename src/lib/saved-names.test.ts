import { expect, it } from "vitest";
import { moveSaved } from "./saved-names";

it("moves settings to their new names without overwriting newer ones", () => {
  const m = new Map([["before.lang", "de"], ["before-compare-recent", "[1]"], ["before.practice", "old"], ["osu-mate:home:v1", "{}"], ["osumate-play-history", "30"], ["osu-mate.practice", "new"], ["other", "x"]]);
  moveSaved({
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  });
  expect(Object.fromEntries(m)).toEqual({ "osu-mate.lang": "de", "osu-mate-compare-recent": "[1]", "osu-mate.practice": "new", "osu-mate:home:v1": "{}", "osumate-play-history": "30", other: "x" });
});
