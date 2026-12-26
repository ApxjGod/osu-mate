/* rhythm.ts: a song's beats and its kiai parts, which skins move along with. */
import { firstAfter } from "../lib/sorted";
import type { ChartData } from "../lib/types";
import { share } from "./tween";

/** Each timing point: when it is, how long a beat takes and how many are in a bar. */
const FIELDS = 3;

export interface Beat {
  /** when it was */
  time: number;
  /** which one it is since its timing point; less than 0 before that */
  index: number;
  length: number;
  /** beats in a bar */
  meter: number;
}

/** Where something is in a list that starts over at its end. */
export const wrap = (i: number, length: number): number => ((i % length) + length) % length;

export class Rhythm {
  private readonly points: readonly number[];
  private readonly spans: readonly number[];

  constructor({ beats, kiai }: Pick<ChartData, "beats" | "kiai">) {
    this.points = beats;
    this.spans = kiai;
  }

  /** The last beat by then; null if the song has none. */
  beat(t: number): Beat | null {
    const at = Math.max(0, firstAfter(this.points, t, FIELDS) - 1) * FIELDS;
    const [start, length, meter] = this.points.slice(at, at + FIELDS);
    if (!(length > 0)) return null;
    const index = Math.floor((t - start) / length);
    return { time: start + index * length, index, length, meter: meter || 4 };
  }

  isKiai(t: number): boolean {
    const i = firstAfter(this.spans, t);
    // after a start there's an odd number of times
    return i % 2 === 1;
  }

  /** How much of the kiai's light is on, 0 to 1: it takes `comes` and `goes` ms. */
  kiaiLight(t: number, comes: number, goes: number): number {
    const last = (firstAfter(this.spans, t) - 1) & ~1;
    if (last < 0) return 0;
    const [from, to] = [this.spans[last], this.spans[last + 1]];
    return t < to ? share(t - from, comes) : Math.max(0, share(to - from, comes) - (t - to) / goes);
  }
}
