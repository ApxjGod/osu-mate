/* heart-stats.ts: what the heart did while playing: in one try, and over all of them. Pulses are beats in a minute. */
import type { Outcome } from "./attempts";

/** [ms in the song, a value] */
type Point = [number, number];
type Points = readonly (readonly [number, number])[];

/** Of one try, as it's kept with it. */
export interface HeartTrack {
  /** about one a second */
  samples: Point[];
  avg: number;
  max: number;
  min: number;
  /** on average in the map's hardest part, if its chart is known */
  fast: number | null;
  /** ms from beat to beat, if the monitor says that */
  rr?: Point[];
  /** how uneven those are, see rmssd */
  hrv?: number | null;
}

const mean = (values: readonly number[]): number | null => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const tenth = (value: number | null): number | null => value && Math.round(value * 10) / 10;
const round = ([at, value]: readonly [number, number]): Point => [Math.round(at), Math.round(value)];

/** readings that are enough to say something */
export const MIN_SAMPLES = 3;

/** On average between two places in the song. */
export function averageIn(samples: Points, a: number, b: number): number | null {
  const within = samples.filter(([at]) => a <= at && at <= b);
  return within.length > 1 ? mean(within.map(([, bpm]) => bpm)) : null;
}

export function summarize(readings: Points, hardest: { a: number; b: number } | null = null, beats: Points = []): HeartTrack | null {
  const samples = readings.filter(([, bpm]) => bpm > 0);
  if (samples.length < MIN_SAMPLES) return null;
  const pulses = samples.map(([, bpm]) => bpm);
  const rr = beats.filter(([, spacing]) => spacing > 0 && spacing <= 5000).map(round);
  return {
    samples: samples.map(round),
    avg: tenth(mean(pulses))!,
    max: Math.max(...pulses),
    min: Math.min(...pulses),
    fast: hardest && tenth(averageIn(samples, hardest.a, hardest.b)),
    rr,
    hrv: tenth(rmssd(rr)),
  };
}

// ── how uneven the beats are: under stress a heart beats very evenly ──

/** ms from one beat to the next that a heart can do; and how much of it they can differ from one to the next */
const POSSIBLE = { least: 300, most: 2000, change: 0.2 };
/** pairs of beats it takes */
const ENOUGH = 15;

/** The usual measure for it: the root of the mean square of the differences, in ms. */
export function rmssd(beats: Points): number | null {
  const possible = (spacing: number): boolean => spacing >= POSSIBLE.least && spacing <= POSSIBLE.most;
  const squares: number[] = [];
  beats.slice(1).forEach(([, next], i) => {
    const [, one] = beats[i];
    if (possible(one) && possible(next) && Math.abs(next - one) <= one * POSSIBLE.change) squares.push((next - one) ** 2);
  });
  return squares.length < ENOUGH ? null : Math.sqrt(mean(squares)!);
}

/** ms of real time that go into each point of the curve, half of them after it, so that a change is where it was */
export const HRV_WINDOW = 30_000;
const CURVE_STEP = 2000;

/** That through the song. With `rate` the song is faster than the time. */
export function hrvCurve(beats: Points, rate = 1): Point[] {
  if (beats.length <= ENOUGH) return [];
  const [first, last] = [beats[0][0], beats[beats.length - 1][0]];
  const [half, step] = [(HRV_WINDOW * rate) / 2, CURVE_STEP * rate];
  const curve: Point[] = [];
  let [from, to] = [0, 0];
  for (let at = first + step; at <= last + step / 2; at += step) {
    while (from < beats.length && beats[from][0] < at - half) from++;
    while (to < beats.length && beats[to][0] <= at + half) to++;
    const value = tenth(rmssd(beats.slice(from, to)));
    if (value !== null) curve.push([Math.round(at), value]);
  }
  return curve;
}

/** A part of the song that got to the player: the pulse goes up and the beats get even. */
export interface NerveSpot {
  a: number;
  b: number;
  /** how much the pulse went up */
  rise: number;
  /** of 1, how much more even than usual */
  drop: number;
}
/** what it takes: so much more pulse within so many ms, so much more even */
const NERVES = { rise: 10, within: 15_000, drop: 0.35 };

export function nerveSpots(samples: Points, curve: Points, rate = 1): NerveSpot[] {
  if (samples.length < 2 || curve.length < 5) return [];
  const usual = curve.map(([, value]) => value).sort((a, b) => a - b)[Math.floor(curve.length / 2)];
  if (usual <= 0) return [];
  const spots: NerveSpot[] = [];
  for (const [at, value] of curve) {
    const drop = 1 - value / usual;
    const before = samples.filter(([time]) => time >= at - NERVES.within * rate && time <= at).map(([, bpm]) => bpm);
    const rise = before.length ? before[before.length - 1] - Math.min(...before) : 0;
    if (drop < NERVES.drop || rise < NERVES.rise) continue;
    const open = spots[spots.length - 1];
    // two points of the curve in between don't end it
    if (open && at - open.b <= 2.5 * CURVE_STEP * rate) Object.assign(open, { b: at, rise: Math.max(open.rise, rise), drop: Math.max(open.drop, drop) });
    else spots.push({ a: at, b: at, rise, drop });
  }
  return spots.map((spot) => ({ ...spot, drop: Math.round(spot.drop * 100) / 100 }));
}

// ── over all tries ──

/** A try as short as this needs it (src-tauri/src/attempts.rs). */
export interface HeartTry extends Pick<HeartTrack, "avg" | "max" | "min" | "fast"> {
  id: number;
  md5: string;
  mode: number;
  mods: string;
  started: number;
  outcome: Outcome;
  hrv: number | null;
}

interface Together {
  tries: number;
  /** of the tries' averages; the short ones count as much as the long */
  avg: number;
  hrv: number | null;
}
export interface HeartMap extends Together {
  md5: string;
  mode: number;
  max: number;
  min: number;
  fast: number | null;
  /** when it was tried last */
  last: number;
}
type Extreme = { bpm: number; md5: string; started: number };
export interface HeartTotals extends Together {
  max: Extreme;
  min: Extreme;
  fast: number | null;
  /** in passes, and in all others */
  passAvg: number | null;
  restAvg: number | null;
  passHrv: number | null;
  restHrv: number | null;
  /** the first one first */
  days: (Together & { day: string; max: number })[];
  /** the one tried most first */
  maps: HeartMap[];
}

/** "2026-12-25", as it's there where the player is. */
export const dayOf = (time: number): string => {
  const day = new Date(time);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => `${part}`.padStart(2, "0")).join("-");
};

export function totals(tries: readonly HeartTry[]): HeartTotals | null {
  if (!tries.length) return null;
  type Kind = "avg" | "hrv" | "fast";
  const average = (list: readonly HeartTry[], what: Kind): number | null => mean(list.map((one) => one[what]).filter((value) => value != null));
  const together = (list: readonly HeartTry[]): Together => ({ tries: list.length, avg: average(list, "avg")!, hrv: average(list, "hrv") });
  const highest = (list: readonly HeartTry[]): HeartTry => list.reduce((most, one) => (one.max > most.max ? one : most));
  const lowest = (list: readonly HeartTry[]): HeartTry => list.reduce((least, one) => (one.min < least.min ? one : least));
  const extreme = ({ md5, started }: HeartTry, bpm: number): Extreme => ({ bpm, md5, started });
  const by = (key: (one: HeartTry) => string): [string, HeartTry[]][] => {
    const groups = new Map<string, HeartTry[]>();
    for (const one of tries) groups.set(key(one), [...(groups.get(key(one)) ?? []), one]);
    return [...groups];
  };

  const passes = tries.filter(({ outcome }) => outcome === "pass");
  const rest = tries.filter(({ outcome }) => outcome !== "pass");
  const [top, low] = [highest(tries), lowest(tries)];
  return {
    ...together(tries),
    max: extreme(top, top.max),
    min: extreme(low, low.min),
    fast: average(tries, "fast"),
    passAvg: average(passes, "avg"),
    restAvg: average(rest, "avg"),
    passHrv: average(passes, "hrv"),
    restHrv: average(rest, "hrv"),
    days: by(({ started }) => dayOf(started)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, list]) => ({ day, ...together(list), max: highest(list).max })),
    maps: by(({ md5 }) => md5).map(([md5, list]) => ({
      md5, mode: list[0].mode, ...together(list), max: highest(list).max, min: lowest(list).min, fast: average(list, "fast"), last: Math.max(...list.map(({ started }) => started)),
    })).sort((a, b) => b.tries - a.tries || b.last - a.last),
  };
}
