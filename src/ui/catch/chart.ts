/* chart.ts: an osu!catch chart for the playfield, and what the catcher does on it, be it autoplay's or a
 * replay's: where it goes, when it hyperdashes, what it catches and how that piles up on its plate. The
 * rules, and what is left to chance, are osu!lazer's (MIT, ppy Pty Ltd). */
import { between, firstAfter, valueAt } from "../../lib/sorted";
import type { ChartData } from "../../lib/types";
import { Rhythm } from "../rhythm";
import { chance, clamp, ease, share } from "../tween";

/** osu!'s field, the catcher's line on it and where things start to fall */
export const FIELD = { width: 512, height: 384 };
export const LINE = 340;
export const FALLS = LINE + 100;
/** half of a fruit's size, before the circle size */
export const RADIUS = 64;
/** the catcher's size, how much of it catches, and where its plate is */
export const CATCHER = 106.75;
export const PLATE = 0.8;
export const PLATE_AT = -5;

/** as the Rust side numbers them, and how many numbers it sends for each object */
export const KINDS = ["fruit", "droplet", "tiny", "banana"] as const;
export type Kind = (typeof KINDS)[number];
const FIELDS = 6;
const HYPER_BIT = 1;
const LAST_BIT = 2;

export interface CatchObject {
  id: number;
  kind: Kind;
  time: number;
  x: number;
  /** the catcher has to hyperdash to the next one */
  hyper: boolean;
  /** the last one of its combo: the plate gets empty */
  last: boolean;
  /** which object of the beatmap it's from: gives it a colour and a shape */
  from: number;
  /** left to chance, but the same each time: 0 to 1 */
  luck: readonly [number, number, number];
  bananaColour: number;
  // what became of it
  caught: boolean;
  /** the combo before it */
  combo: number;
  /** where it's on the plate, from the catcher's middle */
  plate: { x: number; y: number };
  /** when it leaves that, where the catcher is then, and whether it only falls down */
  leaves: { at: number; x: number; falls: boolean };
}

/** Whether catching it counts for the combo. */
export const counts = ({ kind }: CatchObject): boolean => kind === "fruit" || kind === "droplet";
/** Whether it stays on the plate. */
const stays = ({ kind }: CatchObject): boolean => kind === "fruit" || kind === "banana";

/** How wide the part of the catcher is that catches. */
export const plateWidth = (scale: number): number => CATCHER * PLATE * scale;

// ── chance ───────────────────────────────────────────────────────────────────

/** osu!lazer mixes a seed and a number like this for what looks random but never changes. */
function scramble(seed: number, series: number): bigint {
  let bits = ((BigInt(series) << 32n) | BigInt(seed >>> 0)) ^ 0x12345678n;
  for (const factor of [0xff51afd7ed558ccdn, 0xc4ceb9fe1a85ec53n]) bits = BigInt.asUintN(64, (bits ^ (bits >> 33n)) * factor);
  return bits ^ (bits >> 33n);
}
export const luckOf = (seed: number, series: number): number => Number(BigInt.asUintN(24, scramble(seed, series))) / 2 ** 24;
const oneOf = (seed: number, count: number): number => Number(scramble(seed, 0) % BigInt(count));
export const seedOf = (time: number): number => Math.trunc(time);

// ── the catcher ──────────────────────────────────────────────────────────────

/** Where the catcher is and what it does there; `frames`: time, x and whether it dashes, again and again. */
export class Catcher {
  private readonly times: Float64Array;
  private readonly places: Float64Array;
  private readonly dash: Uint8Array;
  private readonly right: Uint8Array;

  constructor(frames: readonly number[]) {
    const count = Math.floor(frames.length / 3);
    this.times = Float64Array.from({ length: count }, (_, i) => frames[i * 3]);
    this.places = Float64Array.from({ length: count }, (_, i) => frames[i * 3 + 1]);
    this.dash = Uint8Array.from({ length: count }, (_, i) => frames[i * 3 + 2]);
    // when it stands still it goes on looking to where it went
    let right = true;
    this.right = Uint8Array.from(this.places, (x, i) => {
      const next = this.places[i + 1] ?? x;
      if (next !== x) right = next > x;
      return +right;
    });
  }

  at(t: number): number {
    return this.times.length ? clamp(valueAt(this.places, between(this.times, t)), 0, FIELD.width) : FIELD.width / 2;
  }

  dashes(t: number): boolean {
    return this.dash[firstAfter(this.times, t) - 1] === 1;
  }

  /** Which way it looks: 1 is right, -1 left. */
  side(t: number): 1 | -1 {
    return this.right[firstAfter(this.times, t) - 1] === 0 ? -1 : 1;
  }
}

export type Mood = "idle" | "fail" | "kiai";

/** it takes the catcher this long to get its hyperdash colour, and to lose it, ms */
const COLOURS = 180;
/** the fastest it can go without a hyperdash, in osu!'s pixels a ms */
const FASTEST = 1;
const FRAME = 1000 / 60;

export class CatchChart {
  readonly objects: readonly CatchObject[];
  readonly times: Float64Array;
  /** of objects and of the catcher */
  readonly scale: number;
  readonly catcherScale: number;
  readonly preempt: number;
  readonly colours: readonly (readonly number[])[];

  catcher!: Catcher;
  /** when it hyperdashes */
  hyperdashes: readonly { from: number; to: number }[] = [];
  private hyperStarts = new Float64Array(0);
  private moods: readonly Mood[] = [];
  private moodTimes = new Float64Array(0);
  private readonly rhythm: Rhythm;
  private readonly autoplay: number[];

  constructor(data: ChartData) {
    const { objects, scale, preempt, colours, frames } = data.catch!;
    this.rhythm = new Rhythm(data);
    this.scale = scale;
    this.catcherScale = scale * 2;
    this.preempt = preempt;
    this.colours = colours;
    this.autoplay = frames;
    this.objects = Array.from({ length: objects.length / FIELDS }, (_, i) => objects.slice(i * FIELDS, (i + 1) * FIELDS))
      // sliders can go on beyond the next object's start
      .sort(([a], [b]) => a - b)
      .map(([time, kind, x, flags, from], id) => {
        const seed = seedOf(time);
        return {
          id,
          kind: KINDS[kind],
          time,
          x,
          hyper: (flags & HYPER_BIT) > 0,
          last: (flags & LAST_BIT) > 0,
          from,
          luck: [luckOf(seed, 1), luckOf(seed, 2), luckOf(seed, 3)],
          bananaColour: oneOf(seed, 3),
          caught: true,
          combo: 0,
          plate: { x: 0, y: 0 },
          leaves: { at: Infinity, x: 0, falls: false },
        };
      });
    this.times = Float64Array.from(this.objects, ({ time }) => time);
    this.playedBy(null);
  }

  /** Whose catcher it is from now on: a replay's, with what it caught of all objects, or autoplay's. */
  playedBy(play: { frames: readonly number[]; caught: ArrayLike<number> } | null): void {
    this.catcher = new Catcher(play?.frames ?? this.autoplay);
    let combo = 0;
    for (const object of this.objects) {
      object.caught = !play || play.caught[object.id] > 0;
      object.combo = combo;
      if (counts(object)) combo = object.caught ? combo + 1 : 0;
    }
    this.findHyperdashes();
    this.fillPlate();
    const counted = this.objects.filter(counts);
    this.moodTimes = Float64Array.from(counted, ({ time }) => time);
    this.moods = counted.map(({ caught, time }) => (!caught ? "fail" : this.rhythm.isKiai(time + 1) ? "kiai" : "idle"));
  }

  /** From a fruit with one to the next that's caught, but only if the catcher is too far away to make it
   * without; those right after each other are one. */
  private findHyperdashes(): void {
    const all: { from: number; to: number }[] = [];
    for (const [i, { hyper, caught, time, kind }] of this.objects.entries()) {
      if (!hyper || !caught || kind === "tiny" || kind === "banana") continue;
      const goal = this.objects.find((next, k) => k > i && counts(next));
      if (!goal) continue;
      const speed = Math.abs(goal.x - this.catcher.at(time)) / Math.max(1, goal.time - time - FRAME);
      if (speed <= FASTEST) continue;
      const to = this.objects.find((next, k) => k > i && next.kind !== "tiny")!.time;
      const before = all[all.length - 1];
      if (before && before.to >= time) before.to = to;
      else all.push({ from: time, to });
    }
    this.hyperdashes = all;
    this.hyperStarts = Float64Array.from(all, ({ from }) => from);
  }

  /** Puts everything that's caught where there's room, and empties the plate after each combo. */
  private fillPlate(): void {
    const random = chance(this.objects.length + (this.times[0] ?? 0));
    let plate: CatchObject[] = [];
    for (const object of this.objects) {
      const { time, caught } = object;
      const x = this.catcher.at(time);
      const apart = (this.sizeOf(object) * 10) / RADIUS;
      const place = { x: object.x - x, y: 0 };
      // it's moved up and to the side a little until it lies on nothing else
      for (let tries = 0; tries < 200 && plate.some((other) => Math.hypot(other.plate.x - place.x, other.plate.y - place.y) < apart); tries++) {
        place.x += (random() * 2 - 1) * apart;
        place.y -= random() * 5;
      }
      object.plate = place;
      object.leaves = { at: Infinity, x, falls: false };
      if (caught && stays(object)) plate.push(object);
      else if (caught) object.leaves.at = time;
      if (!object.last) continue;
      for (const other of plate) other.leaves = { at: time, x, falls: !caught };
      plate = [];
    }
  }

  /** How large it's drawn once it's caught. */
  private sizeOf({ kind }: CatchObject): number {
    return RADIUS * 2 * this.scale * (kind === "tiny" ? 0.5 : kind === "banana" ? BANANA : 1);
  }

  hyperAt(t: number): boolean {
    return t < (this.hyperdashes[firstAfter(this.hyperStarts, t) - 1]?.to ?? -Infinity);
  }

  /** How much of the hyperdash colour the catcher has, 0 to 1. */
  hyperColour(t: number): number {
    const last = this.hyperdashes[firstAfter(this.hyperStarts, t) - 1];
    return last ? ease.outQuint(share(t - last.from, COLOURS)) * (1 - ease.outQuint(share(t - last.to, COLOURS))) : 0;
  }

  mood(t: number): Mood {
    return this.moods[firstAfter(this.moodTimes, t) - 1] ?? "idle";
  }

  /** How much of its way down is over, 0 to 1. */
  private fallen({ time }: CatchObject, t: number): number {
    return Math.min(1, 1 - (time - t) / this.preempt);
  }

  /** Bananas get smaller on their way. */
  pieceScale(object: CatchObject, t: number): number {
    if (object.kind === "tiny") return 0.5;
    return object.kind === "banana" ? BANANA + 1.6 * object.luck[2] * (1 - this.fallen(object, t)) : 1;
  }

  /** How far it's turned, in degrees. */
  turn(object: CatchObject, t: number): number {
    const [a, b] = object.luck;
    if (object.kind === "fruit") return (a - 0.5) * 40;
    if (object.kind === "banana") return (a + (b - a) * this.fallen(object, t)) * 360 - 180;
    // twice around in the time it takes to fall and a while longer
    return a * 20 + (720 * (t - object.time + this.preempt)) / (this.preempt + 2000);
  }
}

/** a banana's size at the end of its way */
const BANANA = 0.6;
