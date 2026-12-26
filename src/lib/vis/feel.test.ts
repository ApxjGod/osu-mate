import { describe, expect, it } from "vitest";
import { breakSize, comboEnergy, Feel, type FeelEvent, type FeelFrame, nextMilestone } from "./feel";
import { message, playing, type Said, STARTING } from "../tosu.fake";

/** Plays messages, 150 ms apart, with sixty pictures a second. */
class Watched {
  readonly feel = new Feel();
  readonly events: FeelEvent[] = [];
  last: FeelFrame | null = null;
  now = 50;

  constructor(...said: Said[]) {
    this.say(...STARTING, ...said);
  }
  say(...all: Said[]): this {
    for (const said of all) {
      this.feel.feed(message(said), this.now);
      this.wait(0.15);
    }
    return this;
  }
  wait(seconds: number): this {
    const pictures = Math.round(seconds * 60);
    for (let i = 0; i < pictures; i++) {
      this.now += 1 / 60;
      const frame = this.feel.frame(1 / 60, this.now);
      if (frame) this.events.push(...frame.events);
      this.last = frame;
    }
    return this;
  }
  of(...kinds: FeelEvent["kind"][]): FeelEvent[] {
    return this.events.filter(({ kind }) => kinds.includes(kind));
  }
}
const at = (live: number, combo: number, misses: number, more: Said["play"] = {}): Said => ({ live, play: { combo, misses, hits: Math.round(live / 150) + 1, ...more } });

describe("a play", () => {
  it("begins when the map does, and again if it's begun again", () => {
    expect(new Feel().frame(0.1, 0)).toBeNull();
    const play = new Watched(...playing(0, 9000));
    expect([play.of("start"), play.last?.phase]).toEqual([[{ kind: "start", retry: false }], "play"]);
    play.say(at(-900, 0, 0, { hits: 0 }), at(-750, 0, 0, { hits: 0 }));
    expect([play.of("start").at(-1), play.last?.combo]).toEqual([{ kind: "start", retry: true }, 0]);
  });

  it("celebrates a high combo, once", () => {
    expect(new Watched(...playing(0, 39_000)).of("milestone")).toEqual([100, 250].map((combo) => ({ kind: "milestone", combo, big: false })));
  });

  it("is sad about a miss, and more about a long combo", () => {
    const play = new Watched(...playing(0, 4500), at(4650, 0, 1), at(4800, 0, 3));
    expect(play.of("miss", "break")).toEqual([{ kind: "miss", n: 1, combo: 30 }, { kind: "break", lost: 30, size: breakSize(30) }, { kind: "miss", n: 2, combo: 0 }]);
    expect(play.last!.grief).toBeGreaterThan(0);
    // a short one doesn't matter
    play.say(at(4950, 10, 3), at(5100, 2, 4));
    expect(play.of("break")).toHaveLength(1);
  });

  it("gets better with the combo, and is quiet without", () => {
    const play = new Watched(...playing(0, 60_000)).wait(2);
    expect(play.last!.energy).toBeGreaterThan(0.6);
    expect(play.say(at(60_150, 0, 1)).wait(1.5).last!.energy).toBeLessThan(0.1);
  });

  it("is in danger with little health, but in osu!taiko that's how it begins", () => {
    const low = (mode: number) => new Watched(...playing(0, 3000, { mode, play: { health: 15 } })).wait(2);
    expect([low(3).last!.danger > 0.6, low(1).last!.danger]).toEqual([true, 0]);
    expect(low(3).say(...playing(3150, 6000, { play: { health: 90 } })).wait(3).last!.danger).toBeLessThan(0.05);
  });
});

describe("its end", () => {
  const RESULTS = { scoreId: 1, rank: "S", accuracy: 98, score: 1, maxCombo: 400, pp: null };
  it("can be a fail, after which nothing counts", () => {
    const play = new Watched(...playing(0, 30_000), at(31_000, 0, 5, { failed: true }), at(31_200, 0, 9, { failed: true }));
    expect(play.of("fail", "miss")).toEqual([{ kind: "fail", progress: 0.5 }]);
    expect(play.last!.end).toMatchObject({ kind: "fail", k: 1, progress: 0.5 });
    expect(play.say({ state: 5 }).wait(1).last!.end).toBeNull();
    expect(play.wait(8).last).toBeNull();
  });
  it("can be without a miss", () => {
    const play = new Watched(...playing(0, 61_500));
    expect(play.last!.breath).toBeGreaterThan(0.3);
    play.say({ state: 7, results: RESULTS });
    expect(play.events.at(-1)).toEqual({ kind: "fc", rank: "S", accuracy: 0.98, combo: 400 });
    expect(play.last).toMatchObject({ phase: "end", end: { kind: "fc" } });
  });
  it("or just a pass", () => {
    const play = new Watched(...playing(0, 30_000), ...playing(30_150, 61_500, { play: { misses: 1, rank: "A", accuracy: 95 } }));
    expect(play.last!.breath).toBe(0);
    play.say({ state: 7 });
    expect(play.events.at(-1)).toMatchObject({ kind: "pass", rank: "A", accuracy: 0.95 });
  });
});

it("what's long over isn't told when nobody looked", () => {
  const feel = new Feel();
  const all = [...STARTING, ...playing(0, 18_000)];
  all.forEach((said, i) => feel.feed(message(said), i * 0.15));
  expect(feel.frame(0.1, all.length * 0.15)?.events).toEqual([]);
});

it("combos and what they're worth", () => {
  expect([0, 100, 300, 600, 999, 1000, 2600].map(nextMilestone)).toEqual([100, 250, 500, 750, 1000, 1500, 3000]);
  expect([breakSize(0), breakSize(5000), comboEnergy(0, 900)]).toEqual([0, 1, 0]);
  // as much for less than a third of a map as for 600 in any
  expect(comboEnergy(240, 800)).toBeCloseTo(comboEnergy(600, 9000));
});
