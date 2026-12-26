import { expect, it } from "vitest";
import { CatchChart, plateWidth } from "../ui/catch/chart";
import { CatchReplay } from "./catch-replay";
import { RESULTS } from "./replay";

const [FRUIT, DROP, DROPLET, BANANA] = [0, 1, 2, 3];
/** Things that fall for a catcher of the usual size, as time, kind and place; and where it is, as time, place and dash. */
function play(things: [number, number, number][], frames: [number, number, number][]) {
  const objects = things.flatMap(([time, kind, x], i) => [time, kind, x, 0, i, 0]);
  const chart = new CatchChart({ catch: { scale: 0.5, preempt: 1000, objects, frames: [], colours: [] }, kiai: [] } as never);
  return { chart, replay: new CatchReplay(chart, frames.flatMap(([time, x, dash]) => [time, x, 0, dash])) };
}

it("catches what its plate is under, also between two frames", () => {
  const edge = 200 + plateWidth(1) / 2;
  const { replay } = play(
    [[1000, FRUIT, 100], [2000, FRUIT, 300], [2500, DROP, edge - 1], [2500, DROPLET, edge + 1], [3000, BANANA, 300]],
    [[0, 100, 0], [1000, 100, 1], [2500, 200, 1], [3000, 400, 0]],
  );
  expect([...replay.caught]).toEqual([1, 0, 1, 0, 0]);
  expect(replay.judgements.map(({ result }) => RESULTS[result])).toEqual(["great", "miss", "ok"]);
  expect(replay.stats(9999).accuracy).toBe(0.5);
  expect(replay.frames).toEqual([0, 100, 0, 1000, 100, 1, 2500, 200, 1, 3000, 400, 0]);
});

it("moves the catcher that's shown, which is sad about what it misses", () => {
  const { chart, replay } = play([[1000, FRUIT, 100], [2000, FRUIT, 400]], [[0, 100, 0], [3000, 100, 0]]);
  chart.playedBy(replay);
  expect(chart.catcher.at(2000)).toBe(100);
  expect([1500, 2500].map((time) => chart.mood(time))).toEqual(["idle", "fail"]);
  expect(chart.objects.map(({ combo }) => combo)).toEqual([0, 1]);
});
