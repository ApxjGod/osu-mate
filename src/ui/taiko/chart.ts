/* chart.ts: an osu!taiko chart for the playfield, and what became of everything on it: autoplay plays it,
 * or a replay does. */
import { GREAT, type Result } from "../../lib/replay";
import { firstAfter } from "../../lib/sorted";
import type { TaikoReplay } from "../../lib/taiko-replay";
import type { ChartData } from "../../lib/types";
import { Combo } from "../flashlight";
import { Rhythm } from "../rhythm";

/** what the Rust side calls the kinds of objects, and how many numbers it sends for each */
const [, RIM, ROLL, SWELL] = [0, 1, 2, 3];
const FIELDS = 5;
const STRONG_BIT = 1;
const KIAI_BIT = 2;

/** The drum's four keys, as they come from a replay and from autoplay (there as bits). */
export type Key = "leftCentre" | "rightCentre" | "leftRim" | "rightRim";
const KEYS: readonly Key[] = ["leftCentre", "rightCentre", "leftRim", "rightRim"];

/** The strip is this high, and everything else is measured by it. */
export const STRIP = 200;
export const MIDDLE = STRIP / 2;
/** the drum's part of it at its left */
export const DRUM = 180;
/** where notes have to be hit */
export const TARGET = DRUM - 24 + MIDDLE;
/** how large a note is; a strong one is `STRONG` times that */
export const NOTE = 0.475;
export const STRONG = 1 / 0.65;

interface Timed {
  id: number;
  time: number;
  end: number;
  /** how fast it comes along, times the usual */
  pace: number;
  kiai: boolean;
}
/** All times of what happened are Infinity if it didn't. */
export interface Note extends Timed {
  kind: "note";
  rim: boolean;
  strong: boolean;
  hitAt: number;
  missedAt: number;
  /** when a strong one's second key came */
  bothAt: number;
  result: Result;
}
export interface Tick {
  time: number;
  pace: number;
  hitAt: number;
  missedAt: number;
  /** hit with a rim key */
  rim: boolean;
}
export interface Roll extends Timed {
  kind: "roll";
  strong: boolean;
  ticks: Tick[];
}
export interface Swell extends Timed {
  kind: "swell";
  needed: number;
  presses: readonly number[];
  overAt: number;
  cleared: boolean;
}
export type TaikoObject = Note | Roll | Swell;

const orNever = (t: number): number => (Number.isNaN(t) ? Infinity : t);
const isNote = (object: TaikoObject): object is Note => object.kind === "note";
const isRoll = (object: TaikoObject): object is Roll => object.kind === "roll";

/** every so many notes in a row there's something to cheer about */
const CHEER = 50;

export class TaikoChart {
  readonly rhythm: Rhythm;
  readonly objects: readonly TaikoObject[];
  readonly times: Float64Array;
  /** how long the longest object lasts, ms */
  readonly longest: number;
  /** the slowest object's pace, at most 1 */
  readonly slowest: number;
  readonly bars: readonly { pace: number; major: boolean }[];
  readonly barTimes: Float64Array;

  presses!: Readonly<Record<Key, Float64Array>>;
  combo!: Combo;
  /** when notes were hit */
  hits!: Float64Array;
  /** when a skin's mascot is happy: at every 50th note in a row and after swells */
  cheers!: Float64Array;
  private readonly autoplay: readonly number[];

  constructor(data: ChartData) {
    const { objects, ticks, scroll, bars, presses } = data.taiko!;
    const pace = (t: number): number => scroll[Math.max(0, firstAfter(scroll, t, 2) - 1) * 2 + 1] ?? 1;
    const starts = Array.from({ length: objects.length / FIELDS }, (_, i) => i * FIELDS);
    const rolls = starts.filter((at) => objects[at + 1] === ROLL);
    this.rhythm = new Rhythm(data);
    this.objects = starts.map((at, id): TaikoObject => {
      const [time, kind, end, flags, extra] = objects.slice(at, at + FIELDS);
      const timed: Timed = { id, time, end, pace: pace(time), kiai: (flags & KIAI_BIT) > 0 };
      const strong = (flags & STRONG_BIT) > 0;
      if (kind === SWELL) return { ...timed, kind: "swell", needed: extra, presses: [], overAt: end, cleared: false };
      if (kind !== ROLL) return { ...timed, kind: "note", rim: kind === RIM, strong, hitAt: time, missedAt: Infinity, bothAt: Infinity, result: GREAT };
      const next = rolls[rolls.indexOf(at) + 1];
      const own = ticks.slice(extra, next === undefined ? undefined : objects[next + 4]);
      return { ...timed, kind: "roll", strong, ticks: own.map((tick) => ({ time: tick, pace: pace(tick), hitAt: tick, missedAt: Infinity, rim: false })) };
    });
    this.times = Float64Array.from(this.objects, ({ time }) => time);
    this.longest = this.objects.reduce((most, { time, end }) => Math.max(most, end - time), 0);
    this.slowest = Math.max(1e-3, this.objects.reduce((least, object) => Math.min(least, object.pace), 1));
    this.barTimes = Float64Array.from({ length: bars.length / 2 }, (_, i) => bars[i * 2]);
    this.bars = Array.from(this.barTimes, (time, i) => ({ pace: pace(time), major: bars[i * 2 + 1] > 0 }));
    this.autoplay = presses;
    this.playedBy(null);
  }

  get notes(): Note[] {
    return this.objects.filter(isNote);
  }

  /** What happens to everything from now on: a replay's play, or autoplay's. */
  playedBy(replay: TaikoReplay | null): void {
    if (replay) this.follow(replay);
    else this.playAll();
    const judged = this.notes.map(({ hitAt, missedAt }): [number, number] => (hitAt < Infinity ? [hitAt, 1] : [missedAt, -1])).filter(([time]) => time < Infinity);
    this.combo = new Combo(judged);
    this.hits = Float64Array.from(judged.filter(([, change]) => change > 0), ([time]) => time).sort();

    const cheers: number[] = [];
    let row = 0;
    const swells = this.objects.flatMap((object): [number, number][] => (object.kind === "swell" && object.cleared ? [[object.overAt, CHEER]] : []));
    for (const [time, change] of [...judged, ...swells].sort(([a], [b]) => a - b)) {
      row = change < 0 ? 0 : row + 1;
      if (change === CHEER || (row && row % CHEER === 0)) cheers.push(time);
    }
    this.cheers = Float64Array.from(cheers);
  }

  private follow(replay: TaikoReplay): void {
    this.presses = Object.fromEntries(KEYS.map((key, i) => [key, replay.keyPresses[i]])) as Record<Key, Float64Array>;
    const results = new Map(replay.judgements.map(({ obj, result }) => [obj, result]));
    for (const object of this.objects) {
      const { id } = object;
      if (isNote(object)) {
        Object.assign(object, { hitAt: orNever(replay.hitAt[id]), missedAt: orNever(replay.missAt[id]), bothAt: orNever(replay.strongAt[id]), result: results.get(id) ?? GREAT });
      } else if (object.kind === "swell") {
        Object.assign(object, { presses: replay.swellPressTimes(id).slice(0, object.needed), overAt: replay.swellAt[id], cleared: replay.cleared[id] > 0 });
      }
    }
    this.objects.filter(isRoll).flatMap(({ ticks }) => ticks).forEach((tick, i) => {
      Object.assign(tick, { hitAt: orNever(replay.tickAt[i]), missedAt: orNever(replay.tickMissAt[i]), rim: replay.tickRim[i] > 0 });
    });
  }

  /** Autoplay hits everything on time, and strong notes with both keys. */
  private playAll(): void {
    const keys = KEYS.map((): number[] => []);
    const onSwell = new Map<number, number[]>();
    for (let i = 0; i < this.autoplay.length; i += 3) {
      const [time, bits, id] = this.autoplay.slice(i, i + 3);
      keys.forEach((times, key) => bits & (1 << key) && times.push(time));
      if (this.objects[id]?.kind === "swell") onSwell.set(id, [...(onSwell.get(id) ?? []), time]);
    }
    this.presses = Object.fromEntries(KEYS.map((key, i) => [key, Float64Array.from(keys[i])])) as Record<Key, Float64Array>;
    for (const object of this.objects) {
      if (isNote(object)) Object.assign(object, { hitAt: object.time, missedAt: Infinity, bothAt: object.strong ? object.time : Infinity, result: GREAT });
      else if (isRoll(object)) for (const tick of object.ticks) Object.assign(tick, { hitAt: tick.time, missedAt: Infinity, rim: false });
      else {
        const presses = (onSwell.get(object.id) ?? []).slice(0, object.needed);
        const cleared = presses.length >= object.needed;
        Object.assign(object, { presses, cleared, overAt: (cleared && presses[presses.length - 1]) || object.end });
      }
    }
  }
}
