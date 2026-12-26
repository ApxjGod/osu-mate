/* scroll.ts: how fast and which way osu!mania's notes come. That's as you set it in osu!lazer, or a speed of
 * its own for the app. */
import { setPrefs, store } from "./store";

const SLOWEST = 1;
const FASTEST = 40;
/** osu!lazer's, if you never changed it */
const USUAL = 8;
/** how long a note takes to get to the line at speed 1, ms (osu!lazer's number) */
const AT_ONE = 11485;

export interface ScrollSpeed {
  speed: number;
  /** what it is in osu!lazer */
  lazer: number;
  /** how long a note takes to get to the line, ms */
  ms: number;
  slowest: boolean;
  fastest: boolean;
}

export function scrollSpeed(): ScrollSpeed {
  const lazer = store.snap?.mania?.scrollSpeed ?? USUAL;
  const speed = store.prefs.scrollSpeed ?? lazer;
  return { speed, lazer, ms: AT_ONE / speed, slowest: speed <= SLOWEST, fastest: speed >= FASTEST };
}

/** Changes it by a step, or back to what it is in osu!lazer. */
export function changeScrollSpeed(step: number | null): void {
  const { speed, lazer } = scrollSpeed();
  const next = step === null ? lazer : Math.round(Math.min(FASTEST, Math.max(SLOWEST, speed + step)) * 10) / 10;
  // the same as in osu!lazer: then it goes by that again
  setPrefs({ scrollSpeed: next === lazer ? null : next });
}

/** Notes come from below. */
export const scrollsUp = (): boolean => store.snap?.mania?.scrollDirection === "Up";
