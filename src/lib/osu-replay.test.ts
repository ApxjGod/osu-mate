import { describe, expect, it } from "vitest";
import { OsuChart } from "../ui/osu/chart";
import { OsuReplay, osuWindows } from "./osu-replay";
import { playedOd, RESULTS } from "./replay";
import type { OsuSliderData } from "./types";

const [LEFT, RIGHT] = [1, 2];
type Frame = [time: number, x: number, y: number, buttons: number];
/** time, kind, end, x, y, and two numbers that depend on the kind */
type Thing = [number, number, number, number, number, number?, number?];
const circle = (time: number, x: number, y = 100): Thing => [time, 0, time, x, y];

function play(things: Thing[], frames: Frame[], { rate = 1, sliders = [] as OsuSliderData[] } = {}) {
  const objects = things.flatMap(([time, kind, end, x, y, a = 0, b = 0]) => [time, kind, end, x, y, 0, 1, 0, a, b]);
  const chart = new OsuChart({ osu: { scale: 1, preempt: 600, fadeIn: 400, objects, sliders, frames: [], colours: [] } } as never);
  const replay = new OsuReplay(chart, frames.flat(), 5, rate);
  return { replay, results: replay.judgements.map(({ result }) => RESULTS[result]) };
}
/** Pressed for a moment. */
const click = (time: number, x: number, y = 100, button = LEFT): Frame[] => [[time, x, y, button], [time + 5, x, y, 0]];

it("the windows get smaller with OD, which mods change", () => {
  expect([osuWindows(5), osuWindows(10)]).toEqual([[49.5, 99.5, 149.5], [19.5, 59.5, 99.5]]);
  expect([playedOd(5, ["HR"]), playedOd(8, ["HR"]), playedOd(4, ["EZ"])]).toEqual([7, 10, 2]);
});

describe("circles", () => {
  it("are hit on them, on time or not quite", () => {
    const { replay, results } = play([circle(1000, 100), circle(2000, 300), circle(3000, 100, 300)], [...click(1010, 110), ...click(1920, 300, 130, RIGHT), ...click(3000, 300, 300)]);
    expect(results).toEqual(["great", "ok", "miss"]);
    expect(replay.hits.map(({ at }) => at)).toEqual([1010, 1920, 3149.5]);
    expect(replay.hits[1].offset).toBe(-80);
    expect(replay.stats(9999).accuracy).toBeCloseTo(4 / 9);
  });
  it("are missed if it's far too early, but not if it's earlier than that", () => {
    expect(play([circle(1000, 100)], click(700, 100)).results).toEqual(["miss"]);
    expect(play([circle(1000, 100)], [...click(500, 100), ...click(1000, 100)]).results).toEqual(["great"]);
  });
  it("come one after another", () => {
    const { replay, results } = play([circle(1000, 100), circle(1100, 300)], [...click(950, 300), ...click(1090, 300)]);
    expect(results).toEqual(["miss", "great"]);
    expect(replay.hits.map(({ at }) => at)).toEqual([1090, 1090]);
  });
});

describe("a slider", () => {
  /** A second from 100 to 300, with a tick in the middle; the cursor stays on it. */
  const slide = (buttons: (time: number) => number, before: Frame[] = []) => {
    const along = Array.from({ length: 21 }, (_, i): Frame => [1000 + i * 50, 100 + i * 10, 100, buttons(1000 + i * 50)]);
    return play([[1000, 1, 2000, 100, 100, 0]], [...before, ...along, [2100, 300, 100, 0]], { sliders: [{ path: [100, 100, 300, 100], spans: 1, spanDuration: 1000, ticks: [1500, 0.5] }] });
  };
  it("is followed to its end", () => {
    const { replay, results } = slide(() => LEFT);
    expect([results, replay.stops(0).map(({ hit }) => hit), replay.following(0, 1500), replay.stats(9999).accuracy]).toEqual([["great"], [true, true], true, 1]);
  });
  it("needs the button that hit it, if the other was down before", () => {
    const { replay } = slide((time) => (time < 1300 ? LEFT | RIGHT : RIGHT), [[900, 400, 300, RIGHT]]);
    expect([1200, 1400].map((time) => replay.following(0, time))).toEqual([true, false]);
    expect(replay.stops(0).map(({ hit }) => hit)).toEqual([false, false]);
  });
});

describe("a spinner", () => {
  /** Two seconds of 12 degrees each 10 ms, which is a bit more than six and a half turns. */
  const spin = (needed: number, button = LEFT, rate = 1) => play([[1000, 2, 3000, 256, 192, needed, 3]], Array.from({ length: 200 }, (_, i): Frame => {
    const angle = (i * Math.PI) / 15;
    return [1000 + i * 10, 256 + 50 * Math.cos(angle), 192 + 50 * Math.sin(angle), button];
  }), { rate }).results[0];
  it("is spun with a button down", () => expect([spin(2), spin(2, 0), spin(9)]).toEqual(["great", "miss", "miss"]));
  it("counts more in a faster song", () => expect(spin(9, LEFT, 1.5)).toBe("great"));
});
