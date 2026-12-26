import { describe, expect, it } from "vitest";
import { playedOd, RESULTS } from "./replay";
import { TaikoReplay, taikoWindows } from "./taiko-replay";

/** Two for the middle, one for the rim. */
const [DON, KA, DON2] = [1, 2, 4];
const [CENTRE, RIM, ROLL, SWELL] = [0, 1, 2, 3];
const BIG = 1;

/** Things as time, kind, end, if they're big, and the hits a swell needs; and which keys are down from when on. */
function play(things: number[][], keys: [number, number][], { ticks = [] as number[], spacing = [] as number[], mods = [] as string[] } = {}) {
  const objects = things.flatMap(([time, kind = CENTRE, end = time, big = 0, needed = 0]) => [time, kind, end, big, needed]);
  const replay = new TaikoReplay({ objects, ticks, spacing, scroll: [0, 1], bars: [], presses: [] }, keys.flatMap(([time, down]) => [time, 0, 0, down]), 5, mods);
  return { replay, results: replay.judgements.map(({ result }) => RESULTS[result]) };
}
/** Pressed for a moment. */
const tap = (key: number, ...times: number[]): [number, number][] => times.flatMap((time): [number, number][] => [[time, key], [time + 5, 0]]);

it("the windows get smaller with OD, which mods change", () => {
  expect([taikoWindows(5), taikoWindows(10)]).toEqual([[34.5, 79.5, 94.5], [19.5, 49.5, 69.5]]);
  expect([playedOd(5, ["HR"]), playedOd(9, ["HR"]), playedOd(6, ["EZ"])]).toEqual([7, 10, 3]);
});

describe("notes", () => {
  it("are hit on time, with their colour", () => {
    const { replay, results } = play([[1000], [2000], [3000], [4000, RIM], [5000, RIM]], [...tap(DON, 1010), ...tap(DON2, 1940), ...tap(DON, 4005), ...tap(KA, 5000)]);
    expect(results).toEqual(["great", "ok", "miss", "miss", "great"]);
    expect([replay.hitAt[0], replay.missAt[2]]).toEqual([1010, 3079.5]);
    expect(replay.stats(9999).accuracy).toBeCloseTo(0.5);
  });
  it("can be missed by hitting early, but not too early", () => {
    expect(play([[1000]], tap(DON, 910)).results).toEqual(["miss"]);
    expect(play([[1000]], tap(DON, 890, 1000)).results).toEqual(["great"]);
  });
  it("are hit once by two keys together", () => {
    const { replay, results } = play([[1000], [1060]], [...tap(DON | DON2, 1000), ...tap(DON, 1060)]);
    expect([results, replay.hitAt[1]]).toEqual([["great", "great"], 1060]);
  });
  it.each([
    ["soon after", [[1000, DON], [1025, DON | DON2]], 1025],
    ["too late", [[1000, DON], [1040, DON | DON2]], NaN],
    ["after letting go", [[1000, DON], [1010, 0], [1020, DON2]], NaN],
  ] as [string, [number, number][], number][])("that are big take a second key: %s", (_, keys, at) => {
    const { replay, results } = play([[1000, CENTRE, 1000, BIG]], [...keys, [1100, 0]]);
    expect([results, replay.strongAt[0]]).toEqual([["great"], at]);
  });
});

it("a roll takes a hit for each tick, and doesn't count", () => {
  const { replay, results } = play([[1000, ROLL, 1200]], [...tap(DON, 1000), ...tap(KA, 1130)], { ticks: [1000, 1100, 1200], spacing: [100] });
  expect([...replay.tickAt]).toEqual([1000, 1130, NaN]);
  expect([replay.tickRim[1], replay.tickMissAt[2], results]).toEqual([1, 1250, []]);
});

describe("a swell", () => {
  const swell = (keys: [number, number][], mods: string[] = []) => play([[1000, SWELL, 2000, 0, 3]], keys, { mods }).replay;
  it("is hit in turns, middle and rim", () => {
    const replay = swell([...tap(DON, 900, 1100, 1200), ...tap(KA, 1300), ...tap(DON, 1400)]);
    expect([replay.swellPressTimes(0), replay.cleared[0], replay.swellAt[0]]).toEqual([[1100, 1300, 1400], 1, 1400]);
  });
  it("isn't done otherwise, until its end", () => {
    const replay = swell(tap(DON, 1100, 1200, 1300));
    expect([replay.cleared[0], replay.swellAt[0]]).toEqual([0, 2000]);
  });
  it("doesn't need turns with Relax", () => expect(swell(tap(DON, 1100, 1200, 1300), ["RX"]).cleared[0]).toBe(1));
});
