import { describe, expect, it } from "vitest";
import { type Attempt, AttemptTracker, progress, stopHeat, stopSpot, tally, troubleSpot } from "./attempts";
import { MAP, message, playing, type Said, STARTING } from "./tosu.fake";

/** Every message is 150 ms after the one before; `then` is done after each. */
function watch(all: Said[], tracker = new AttemptTracker(), then: (one: Said) => void = () => {}): Attempt[] {
  return all.flatMap((one, i) => {
    const over = tracker.feed(message(one), 1e9 + i * 150);
    then(one);
    return over;
  });
}
const how = (tries: Attempt[]): string[] => tries.map(({ outcome }) => outcome);
const SELECT: Said = { state: 5, live: 9000 };
const AGAIN: Said[] = [{ live: 100, play: { hits: 0 } }, { live: 250, play: { hits: 0 } }];

describe("finding tries", () => {
  it("knows a fail, one begun again, and one that was left", () => {
    const failed: Said = { live: 20_000, play: { failed: true, hits: 130, misses: 9, accuracy: 80 } };
    const tries = watch([
      ...STARTING, ...playing(0, 19_950), failed, { ...failed, live: 21_000, paused: true },
      ...AGAIN, ...playing(300, 9000), ...AGAIN, ...playing(300, 6000), SELECT,
    ]);
    expect(how(tries)).toEqual(["fail", "retry", "quit"]);
    expect(tries[0]).toMatchObject({ md5: MAP, reached: 20_000, failedAt: 20_000, misses: 9, accuracy: 0.8 });
    expect(tries[1]).toMatchObject({ reached: 9000, failedAt: null });
  });

  const end: Said[] = [...STARTING, ...playing(0, 61_050)];
  const score = { scoreId: 7, rank: "S", accuracy: 97, score: 900_000, maxCombo: 400, pp: 150 };
  it("gives a pass its score, which can come later", () => {
    const [pass, ...more] = watch([...end, { state: 7, live: 61_100 }, { state: 7, results: score }, { state: 7, results: { ...score, scoreId: 3 } }, SELECT]);
    expect(pass).toMatchObject({ outcome: "pass", scoreId: 7, rank: "S", accuracy: 0.97, score: 900_000, pp: 150 });
    expect(more).toEqual([]);
    expect(watch([...end, { state: 7, results: score }])[0].scoreId).toBe(7);
  });
  it("counts one whose score never comes", () => {
    expect(watch([...end, { state: 7 }, SELECT])).toMatchObject([{ outcome: "pass", scoreId: null }]);
  });

  it("isn't fooled by a map that only loaded", () => {
    expect(watch([SELECT, { live: 9200 }, { live: 9400 }, SELECT])).toEqual([]);
  });
  it("leaves out those of others, and of the game itself", () => {
    for (const play of [{ player: "somebody" }, { modList: ["HD", "AT"] }]) expect(watch([...STARTING, ...playing(0, 9000, { play }), SELECT])).toEqual([]);
  });
  it("ends one with another map, or when tosu goes", () => {
    const tracker = new AttemptTracker();
    const tries = watch([...STARTING, ...playing(0, 9000), { md5: "f".repeat(32), live: 0 }, ...playing(150, 5000, { md5: "f".repeat(32) })], tracker);
    expect(tries).toMatchObject([{ md5: MAP, outcome: "quit" }]);
    expect(tracker.end(2e9)).toMatchObject([{ md5: "f".repeat(32), outcome: "quit" }]);
    expect(tracker.end(2e9)).toEqual([]);
  });

  it("remembers when each miss was, until the fail", () => {
    const at = (live: number, misses: number, failed = false): Said => ({ live, play: { hits: 200, misses, failed } });
    const [fail] = watch([...STARTING, at(5000, 0), at(8000, 1), at(8150, 3), at(9000, 3), at(9500, 4, true), at(9800, 6, true), SELECT]);
    expect(fail.missesAt).toEqual([8000, 8150, 8150, 9500]);
  });

  it("keeps the pulse, but only while it's played", () => {
    const tracker = new AttemptTracker();
    const [fail] = watch([...STARTING, ...playing(0, 9000), { live: 9150, play: { failed: true } }, { live: 9500, play: { failed: true } }, SELECT], tracker, ({ live = 0, state, play }) => {
      const quiet = state === 5 || live < 0 || live > 20_000 || play?.failed;
      tracker.pulse(quiet ? 60 : 100 + live / 100, true, [600, 650]);
      tracker.pulse(200, false);
      tracker.pulse(0, true);
    });
    const { min, max, samples, rr } = fail.heart!;
    expect([min >= 60 && min < 101, max, samples.at(-1)![0]]).toEqual([true, 190, 9000]);
    // the last beat was just now, the one before as long ago as it took
    expect(rr!.slice(-2)).toEqual([[8350, 600], [9000, 650]]);
  });
});

/** Times are s here. */
const ended = (outcome: Attempt["outcome"], at: number, misses: number[] = []): Attempt => ({
  client: "lazer", started: 0, ended: 1, outcome, md5: MAP, mode: 3, mods: "", rate: 1, firstObject: 0, lastObject: 100_000,
  reached: at * 1000, failedAt: outcome === "fail" ? at * 1000 : null, score: 0, accuracy: 0.9, maxCombo: 0,
  misses: misses.length, missesAt: misses.map((miss) => miss * 1000), pp: null, rank: null, scoreId: null,
});

describe("one try", () => {
  it("got so far", () => {
    expect(progress(ended("quit", 25))).toBe(0.25);
    expect(progress({ reached: 5, firstObject: null, lastObject: null })).toBeNull();
    expect(progress({ reached: 30_000, firstObject: 20_000, lastObject: 40_000 })).toBe(0.5);
  });

  it.each([
    ["begins before the misses that led to it", ended("fail", 40, [10, 34, 36, 38, 39]), { a: 33_000, b: 41_500 }],
    ["is a few seconds without any", ended("quit", 40, [10]), { a: 35_500, b: 41_500 }],
    ["doesn't get too long", ended("fail", 40, Array.from({ length: 35 }, (_, i) => i + 5)), { a: 21_500, b: 41_500 }],
    ["isn't there in a pass", ended("pass", 100), null],
  ])("has a part where it went wrong, which %s", (_, one, part) => {
    expect(troubleSpot(one)).toEqual(part);
  });
});

describe("many tries", () => {
  const tries = [ended("fail", 40.2, [38, 40]), ended("fail", 40.8, [39]), ended("quit", 42, [41]), ended("fail", 80), ended("pass", 100)];

  it("show where most of them end", () => {
    const heat = stopHeat(tries, 101);
    expect([heat.indexOf(1), heat[80] > 0 && heat[80] < 0.6, heat[60]]).toEqual([40, true, 0]);
    expect(stopSpot(tries, 101)).toEqual({ section: { a: 36_300, b: 42_300 }, stops: 3 });
  });
  it("don't if they all end somewhere else", () => {
    expect(stopSpot([ended("fail", 20), ended("fail", 60)], 101)).toBeNull();
    expect(stopSpot([ended("pass", 100)], 101)).toBeNull();
  });
  it("are counted", () => {
    expect(tally(tries)).toEqual({ tries: 5, pass: 1, fail: 3, left: 1, furthest: 1 });
    expect(tally(tries.slice(0, 4)).furthest).toBe(0.8);
    expect(tally([]).furthest).toBeNull();
  });
});
