import { describe, expect, it } from "vitest";
import { ManiaReplay, maniaWindows, RESULTS } from "./replay";

describe("the windows in osu!mania", () => {
  it.each([
    [5, [], 1, [19.5, 49.5, 82.5, 112.5, 136.5, 173.5]],
    [10, ["CL"], 1, [16.5, 34.5, 67.5, 97.5, 121.5, 158.5]],
  ])("at OD %i with %j", (od, mods, rate, windows) => expect(maniaWindows(od, mods, rate)).toEqual(windows));
  it("are as wide in time that passes, and smaller with Hard Rock", () => {
    expect(maniaWindows(8, ["DT"], 1.5)[1]).toBe(60.5);
    expect(maniaWindows(5, ["HR"], 1)[0]).toBe(13.5);
  });
});

describe("a replay on one key", () => {
  /** Notes as time and length; when the key goes down and up, in turns. */
  const play = (notes: [number, number][], ...changes: number[]) => {
    const replay = new ManiaReplay(notes.flatMap(([time, long]) => [time, 0, long]), 1, changes.flatMap((time, i) => [time, i % 2 ? 0 : 1, 0, 0]), maniaWindows(5, [], 1));
    return { replay, results: replay.judgements.map(({ result }) => RESULTS[result]) };
  };

  it("has notes hit, early, and not at all", () => {
    const { replay, results } = play([[1000, 0], [2000, 0], [3000, 0]], 1010, 1050, 2940, 2990);
    expect(results).toEqual(["perfect", "miss", "good"]);
    expect([replay.gone(0), replay.gone(1)]).toEqual([1010, Infinity]);
    expect(replay.stats(9999).accuracy).toBeCloseTo(505 / 915);
  });

  it.each([
    ["let go a little early", [1000, 1970], "great"],
    ["let go in between", [1000, 1300, 1400, 2000], "meh"],
    ["never let go", [1000], "miss"],
  ])("has a long note %s", (_, changes, end) => {
    const { replay, results } = play([[1000, 1000]], ...changes);
    expect(results).toEqual(["perfect", end]);
    expect(replay.held(0, 1200)).toBe(true);
  });
});
