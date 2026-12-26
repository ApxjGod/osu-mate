import { describe, expect, it } from "vitest";
import { activeMods, adjustDifficulty, chartMods, chartModsKey, type Mod, modsFor, starsKnown, toggleMod } from "./mods";

const [OSU, TAIKO, CATCH, MANIA] = [0, 1, 2, 3];

describe("mods", () => {
  it("are others in each ruleset", () => {
    expect(modsFor(OSU)).toEqual(["EZ", "HR", "HD", "FL", "MR"]);
    expect([modsFor(TAIKO).includes("MR"), modsFor(MANIA).includes("FI"), modsFor(-1).length]).toEqual([false, true, 0]);
  });
  it.each([
    [["HR", "MR"], CATCH, ["HR", "MR"]], [["HR", "MR"], OSU, ["HR"]], [["MR", "FI"], TAIKO, []], [["FL", "HD"], MANIA, ["HD"]], [["FL", "HD"], OSU, ["HD", "FL"]],
  ] as [Mod[], number, Mod[]][])("%j in ruleset %i are %j", (on, mode, active) => expect(activeMods(on, mode)).toEqual(active));
  it.each([
    [["HR", "HD"], "EZ", OSU, ["EZ", "HD"]], [["HR"], "MR", OSU, ["MR"]], [["HR"], "MR", CATCH, ["HR", "MR"]],
    [["HD"], "FI", MANIA, ["FI"]], [["FI", "MR"], "FL", MANIA, ["FL", "MR"]], [["HD", "FL"], "HD", OSU, ["FL"]],
  ] as [Mod[], Mod, number, Mod[]][])("%j and then %s in ruleset %i are %j", (on, mod, mode, then) => expect(toggleMod(on, mod, mode)).toEqual(then));

  it("that change the chart are known", () => {
    expect(chartMods(["HR", "HD", "MR"], MANIA)).toEqual({ easy: false, hardRock: false, mirror: true });
    expect(chartMods(["EZ", "MR"], TAIKO)).toEqual({ easy: true, hardRock: false, mirror: false });
    expect(([["HD", "FL"], ["EZ", "MR"]] as Mod[][]).map((mods) => chartModsKey(chartMods(mods, CATCH)))).toEqual(["", "EZMR"]);
  });
  it("can change the stars so that they aren't known", () => {
    expect([starsKnown([], TAIKO), starsKnown(["HR", "HD"], MANIA), starsKnown(["MR"], OSU), starsKnown(["HD"], OSU)]).toEqual([true, true, true, false]);
  });
});

describe("the difficulty", () => {
  const map = { cs: 4, ar: 9, od: 8, hp: 6 };
  const round = (one: typeof map) => Object.fromEntries(Object.entries(one).map(([name, value]) => [name, +value.toFixed(2)]));
  it("changes with mods", () => {
    expect(round(adjustDifficulty(map, ["HR"], OSU))).toEqual({ cs: 5.2, ar: 10, od: 10, hp: 8.4 });
    expect(round(adjustDifficulty(map, ["HR"], MANIA))).toEqual({ ...map, hp: 8.4 });
    expect(adjustDifficulty(map, ["EZ"], CATCH)).toEqual({ cs: 2, ar: 4.5, od: 4, hp: 3 });
  });
  it("and with the speed", () => {
    expect(round(adjustDifficulty(map, [], OSU, 1.5))).toEqual({ ...map, ar: 10.33, od: 9.78 });
    expect(round(adjustDifficulty(map, [], CATCH, 0.75)).ar).toBe(7.67);
    expect(round(adjustDifficulty(map, [], TAIKO, 1.5)).od).toBe(10.89);
    expect(adjustDifficulty(map, [], OSU, 1)).toEqual(map);
  });
});
