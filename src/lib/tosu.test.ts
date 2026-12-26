import { describe, expect, it } from "vitest";
import { HOLD_MAX, readTosu, StartHold, STALL, TosuClock } from "./tosu";

describe("a message from tosu", () => {
  /** as small as one can be */
  const raw = (play: object = {}, beatmap: object = {}): object => ({ state: { number: 2 }, beatmap: { checksum: "ABCDEF", time: { live: 1000 }, ...beatmap }, play });
  const mods = (rate: number, ...array: object[]): object => raw({ mods: { rate, array } });

  it("is taken apart", () => {
    const now = readTosu(raw(
      { combo: { current: 40, max: 75 }, hits: { "0": 3, "300": 100, "100": 7, sliderBreaks: 2 }, healthBar: { normal: 55 }, rank: { current: "B" }, pp: { current: 12.5 } },
      { title: "Song", isBreak: true, stats: { maxCombo: 900 } },
    ));
    expect(now).toMatchObject({ md5: "abcdef", state: 2, live: 1000, title: "Song", inBreak: true, mapCombo: 900, results: null });
    expect(now?.play).toMatchObject({ combo: 40, maxCombo: 75, hits: 110, misses: 3, breaks: 2, health: 55, rank: "B", pp: 12.5 });
  });

  it("can have most of it missing", () => {
    expect(readTosu(raw())).toMatchObject({ rate: 1, pitch: false, mapCombo: null, artist: "", play: { health: null, pp: null, modList: [], hits: 0 } });
  });

  it("isn't one without a time", () => {
    for (const other of [null, 3, "text", {}, { beatmap: { time: {} } }]) expect(readTosu(other)).toBeNull();
  });

  it("tells the speed, and if it changes how high it sounds", () => {
    expect(readTosu(mods(1.5, { acronym: "DT" }))).toMatchObject({ rate: 1.5, pitch: false });
    expect(readTosu(mods(1.5, { acronym: "NC" }))).toMatchObject({ pitch: true });
    expect(readTosu(mods(0.9, { acronym: "HT", settings: { adjust_pitch: true } }))).toMatchObject({ rate: 0.9, pitch: true });
    expect(readTosu(mods(0))).toMatchObject({ rate: 1 });
  });
});

describe("the clock", () => {
  const clock = new TosuClock();

  it("doesn't run until something moves", () => {
    expect(clock.at(0)).toBeNaN();
    clock.update(2000, 1.5, 0);
    expect([clock.running(1), clock.at(50)]).toEqual([false, 2000]);
  });
  it("goes on between two messages, as fast as the song", () => {
    clock.update(2150, 1.5, 100);
    expect([clock.running(140), clock.at(140)]).toEqual([true, 2210]);
  });
  it("stops with the song", () => {
    clock.update(2150, 1.5, 300);
    expect([clock.running(100 + STALL), clock.at(100 + STALL)]).toEqual([false, 2150]);
  });
});

describe("the beginning of a map", () => {
  /** Whether it's still waited for, after each of some times, which come every 100 ms. */
  const waits = (before: number | null, ...times: number[]): boolean[] => {
    const hold = new StartHold();
    return times.map((live, i) => {
      if (i) hold.update(live, i * 100);
      else hold.begin(live, before, 0);
      return hold.on;
    });
  };

  it("comes after the menu's music, and once the time goes on from there", () => {
    expect(waits(50_000, 50_100, 50_200, 0, 0, 20)).toEqual([true, true, true, true, false]);
  });
  it("can be before 0", () => {
    expect(waits(null, 50_000, -1500, -1400)).toEqual([true, true, false]);
  });
  it("isn't where the menu's music begins again", () => {
    expect(waits(null, 90_000, 40_000, 40_100)).toEqual([true, true, true]);
  });
  it("can be there with the first message", () => {
    expect(waits(50_000, 0, 0, 30)).toEqual([true, true, false]);
    expect(waits(null, 200, 200, 350)).toEqual([true, true, false]);
  });
  it("isn't waited for forever", () => {
    const hold = new StartHold();
    hold.begin(50_000, null, 0);
    hold.update(60_000, HOLD_MAX + 1);
    expect(hold.on).toBe(false);
  });
});
