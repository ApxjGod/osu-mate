import { afterEach, describe, expect, it } from "vitest";
import { STATE, type TosuNow } from "../lib/tosu";
import { MAP, message } from "../lib/tosu.fake";
import { live, mapBegins } from "./live";

const { play, selectPlay, resultScreen } = STATE;
/** What osu! shows, where the song is, how much was hit, and if it stands still. */
type Moment = [state: number, live: number, hits?: number, paused?: boolean];
const said = ([state, at, hits = 0, paused = false]: Moment, md5 = MAP): TosuNow => message({ state, live: at, paused, md5, firstObject: 900, play: { hits, combo: hits } });

/** Which of the moments the map began at. */
function begun(...moments: Moment[]): number[] {
  const all: number[] = [];
  let now = 0;
  const off = live.bus.on("begin", () => all.push(now));
  for (const moment of moments) {
    live.take(said(moment));
    now++;
  }
  off();
  return all;
}
afterEach(() => live.take(null));

// As it's with osu!lazer 2026.1005 (docs/tosu.md): while the map loads the menu's music goes on, then stops,
// and then the song is back at its start.
describe("a map begins", () => {
  it("when the song goes back to its start, even if that stands still for a while", () => {
    expect(begun([selectPlay, 53_000], [play, 53_200], [play, 55_300], [play, 55_300, 0, true], [play, -10], [play, -10, 0, true], [play, 70], [play, 990, 1])).toEqual([4]);
    expect(begun([selectPlay, 97_000], [play, 97_200], [play, 99_400, 0, true], [play, 80], [play, 260])).toEqual([3]);
  });
  it("not while it's still loading", () => {
    expect(begun([selectPlay, 40_000], ...Array.from({ length: 120 }, (_, i): Moment => [play, 40_150 + i * 150]))).toEqual([]);
  });
  it("not if it's over", () => {
    expect(begun([resultScreen, 126_500, 1500, true], [play, 126_500, 1500, true], [play, 48_600], [selectPlay, 48_800])).toEqual([]);
  });
  it("at the first hit, or when the song moves, if its start wasn't seen", () => {
    expect(begun([selectPlay, 40], [play, 190], [play, 340], [play, 490, 1])).toEqual([3]);
    live.take(null);
    expect(begun([play, 47_500, 600], [play, 47_700, 600])).toEqual([1]);
  });
  it("once, also if it's tried again", () => {
    expect(begun([selectPlay, 30_000], [play, 30_150], [play, -10], [play, 150], [play, 9000, 40], [play, -10], [play, 150])).toEqual([2]);
  });
  it("not when it's another map", () => {
    expect(mapBegins(said([play, -10], "f".repeat(32)), said([play, 50_000]), true)).toBe(false);
  });
});
