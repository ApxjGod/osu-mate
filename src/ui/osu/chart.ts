/* chart.ts: an osu! difficulty the way its playfield and lib/osu-replay.ts read it. Where everything
 * is comes from src-tauri/src/osu.rs; here are sliders to walk along, and a cursor to ask where it is
 * and how far it has turned a spinner. The rules are osu!lazer's (MIT, ppy Pty Ltd). */
import { between, firstAfter, firstFrom, valueAt, whenReached } from "../../lib/sorted";
import type { ChartData, OsuSliderData } from "../../lib/types";
import { clamp } from "../tween";

export const CIRCLE = 0;
export const SLIDER = 1;
export const SPINNER = 2;

/** osu!'s field, which spinners are in the middle of */
export const FIELD = { width: 512, height: 384 };
const MIDDLE: Point = [FIELD.width / 2, FIELD.height / 2];
/** a circle's radius before circle size */
export const RADIUS = 64;
/** a circle can be missed this early, before that it doesn't take a press at all */
export const MISS_WINDOW = 400;
/** once a slider is followed, one can be this many radii away from its ball */
export const FOLLOW_AREA = 2.4;

export type Point = [x: number, y: number];
export type Rgb = [number, number, number];

/** A slider's line. */
export class Path {
  /** how far along each of its points is */
  private readonly far: Float64Array;
  readonly length: number;

  /** `line`: x, y, x, y… */
  constructor(private readonly line: Float32Array) {
    this.far = new Float64Array(Math.max(1, line.length / 2));
    for (let i = 1; i < line.length / 2; i++) this.far[i] = this.far[i - 1] + Math.hypot(line[i * 2] - line[i * 2 - 2], line[i * 2 + 1] - line[i * 2 - 1]);
    this.length = this.far[this.far.length - 1];
  }

  /** The point this far along; its ends if that's outside. */
  after(far: number): Point {
    const [i, share] = between(this.far, far);
    const [x, y] = [this.line[i * 2], this.line[i * 2 + 1]];
    return share ? [x + (this.line[i * 2 + 2] - x) * share, y + (this.line[i * 2 + 3] - y) * share] : [x, y];
  }

  /** The point at a part of its length. */
  at(part: number): Point {
    return this.after(clamp(part) * this.length);
  }

  /** The line from one part of its length to another. */
  cut(from: number, to: number): Point[] {
    const [a, b] = [clamp(from) * this.length, clamp(to) * this.length];
    const inside: Point[] = [];
    for (let i = firstAfter(this.far, a); i < firstFrom(this.far, b); i++) inside.push([this.line[i * 2], this.line[i * 2 + 1]]);
    return [this.after(a), ...inside, this.after(b)];
  }
}

/** A point of a slider that has to be followed there. */
export interface Stop {
  kind: "tick" | "turn" | "end";
  time: number;
  /** where on its line */
  part: number;
  /** when it was decided, NaN if it isn't yet, and how */
  judgedAt: number;
  hit: boolean;
}

export class Slider {
  readonly path: Path;
  /** how often its ball goes along the line, and how long that takes once */
  readonly laps: number;
  readonly lapTime: number;
  /** when each tick is due, and at which part of the line it lies */
  readonly ticks: { time: number; part: number }[];

  constructor(readonly id: number, readonly start: number, readonly end: number, { path, spans, spanDuration, ticks }: OsuSliderData) {
    this.path = new Path(Float32Array.from(path));
    this.laps = Math.max(1, spans);
    this.lapTime = spanDuration;
    this.ticks = Array.from({ length: ticks.length >> 1 }, (_, i) => ({ time: ticks[i * 2], part: ticks[i * 2 + 1] }));
  }

  /** Everything it wants to be followed at, the end last. */
  stops(): Stop[] {
    const stop = (kind: Stop["kind"], time: number, part: number): Stop => ({ kind, time, part, judgedAt: NaN, hit: false });
    const ticks = this.ticks.map(({ time, part }) => stop("tick", time, part));
    const turns = Array.from({ length: this.laps - 1 }, (_, i) => stop("turn", this.start + (i + 1) * this.lapTime, (i + 1) % 2));
    return [...[...ticks, ...turns].sort((a, b) => a.time - b.time), stop("end", this.end, this.laps % 2)];
  }

  /** How much of it is over. */
  over(t: number): number {
    return this.end > this.start ? clamp((t - this.start) / (this.end - this.start)) : t < this.start ? 0 : 1;
  }

  /** Which time along the line the ball is on, from 0. */
  lap(over: number): number {
    return Math.min(this.laps - 1, Math.floor(over * this.laps));
  }

  /** Where on the line the ball is: every second time it goes backwards. */
  part(over: number): number {
    const lap = this.lap(over);
    const done = clamp(over * this.laps - lap);
    return lap % 2 ? 1 - done : done;
  }

  /** The ball. */
  ball(over: number): Point {
    return this.path.at(this.part(over));
  }

  /** Where it ends. */
  get tail(): Point {
    return this.path.at(this.laps % 2);
  }
}

/** Counts how far a spinner was turned. Only one direction counts at a time: turning back first undoes
 * what was begun, and a full turn is never lost again. */
export class Turns {
  private full = 0;
  /** degrees since the last full turn, and the most that was */
  private angle = 0;
  private most = 0;

  add(degrees: number): void {
    this.angle += degrees;
    this.most = Math.max(this.most, Math.abs(this.angle));
    while (this.most >= 360) {
      this.full++;
      this.angle -= Math.sign(this.angle) * 360;
      this.most = Math.abs(this.angle);
    }
  }

  /** in degrees */
  get total(): number {
    return this.full * 360 + this.most;
  }
}

/** The shorter way from one direction to another, in degrees. */
export function turned(from: number, to: number): number {
  const by = to - from;
  return by > 180 ? by - 360 : by < -180 ? by + 360 : by;
}

/** Whoever plays: autoplay, or the player of a replay. */
export class Cursor {
  readonly time: Float64Array;
  private readonly x: Float32Array;
  private readonly y: Float32Array;
  /** which buttons are down: 1 the left, 2 the right */
  private readonly held: Uint8Array;
  /** how far it had come */
  private readonly far: Float64Array;

  /** `frames`: time, x, y, buttons, again and again */
  constructor(frames: ArrayLike<number>, readonly rate = 1) {
    const count = Math.floor(frames.length / 4);
    const column = (at: number): { length: number } & Iterable<number> => Array.from({ length: count }, (_, i) => frames[i * 4 + at]);
    this.time = Float64Array.from(column(0));
    this.x = Float32Array.from(column(1));
    this.y = Float32Array.from(column(2));
    this.held = Uint8Array.from(column(3));
    this.far = new Float64Array(count);
    for (let i = 1; i < count; i++) this.far[i] = this.far[i - 1] + Math.hypot(this.x[i] - this.x[i - 1], this.y[i] - this.y[i - 1]);
  }

  at(t: number): Point {
    if (!this.time.length) return MIDDLE;
    const place = between(this.time, t);
    return [valueAt(this.x, place), valueAt(this.y, place)];
  }

  /** How far it has come by then, and when it had come this far. */
  way(t: number): number {
    return this.time.length ? valueAt(this.far, between(this.time, t)) : 0;
  }
  whenCome(far: number): number {
    return Math.min(whenReached(this.time, this.far, far), this.time[this.time.length - 1]);
  }

  buttons(t: number): number {
    return this.held[firstAfter(this.time, t) - 1] ?? 0;
  }

  /** Since when these buttons are held, or none are; NaN if that was always so. */
  since(t: number): { pressed: number; released: number } {
    let i = firstAfter(this.time, t) - 1;
    const now = this.held[i] ?? 0;
    while (i > 0 && this.held[i - 1] === now) i--;
    const when = this.time[i] ?? NaN;
    return now ? { pressed: when, released: NaN } : { pressed: NaN, released: i > 0 ? when : NaN };
  }
}

/** A spinner as it's turned: when, how far its disc is turned, how far that counts. In degrees. */
interface Spin {
  time: number[];
  disc: number[];
  counted: number[];
}

/** numbers the Rust side sends for each object */
const FIELDS = 10;

export class OsuChart {
  readonly count: number;
  readonly time: Float64Array;
  readonly end: Float64Array;
  readonly kind: Uint8Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** place in the combo colours */
  readonly colour: Int32Array;
  readonly number: Int32Array;
  readonly newCombo: Uint8Array;
  /** spinners: turns to clear it, and turns for bonus after that */
  readonly turns: Float64Array;
  readonly bonus: Float64Array;
  private readonly sliders: (Slider | undefined)[];
  /** how much smaller or larger everything is, by circle size */
  readonly scale: number;
  /** how long before its time an object is there, and how long it takes to be fully there */
  readonly preempt: number;
  readonly fadeIn: number;
  /** the beatmap's own colours, which win over a skin's */
  readonly colours: Rgb[];
  readonly sliderBorder: Rgb | null;
  readonly sliderTrack: Rgb | null;
  /** the longest object */
  readonly longest: number;
  cursor: Cursor;
  private readonly autoplay: Cursor;
  private spins = new Map<number, Spin>();

  constructor({ osu }: Pick<ChartData, "osu">) {
    const { objects, sliders, frames, scale, preempt, fadeIn, colours, sliderBorder, sliderTrack } = osu!;
    this.count = Math.floor(objects.length / FIELDS);
    const column = (at: number): number[] => Array.from({ length: this.count }, (_, i) => objects[i * FIELDS + at]);
    const which = column(8);
    this.time = Float64Array.from(column(0));
    this.kind = Uint8Array.from(column(1));
    this.end = Float64Array.from(column(2), (end, i) => Math.max(end, this.time[i]));
    this.x = Float32Array.from(column(3));
    this.y = Float32Array.from(column(4));
    this.colour = Int32Array.from(column(5));
    this.number = Int32Array.from(column(6));
    this.newCombo = Uint8Array.from(column(7), (flags) => flags & 1);
    this.turns = Float64Array.from(which);
    this.bonus = Float64Array.from(column(9));
    this.sliders = which.map((at, i) => (this.kind[i] === SLIDER ? new Slider(at, this.time[i], this.end[i], sliders[at]) : undefined));
    this.longest = this.end.reduce((most, end, i) => Math.max(most, end - this.time[i]), 0);
    [this.scale, this.preempt, this.fadeIn] = [scale, preempt, fadeIn];
    this.colours = colours ?? [];
    this.sliderBorder = sliderBorder ?? null;
    this.sliderTrack = sliderTrack ?? null;
    this.cursor = this.autoplay = new Cursor(frames);
  }

  slider(i: number): Slider {
    return this.sliders[i]!;
  }

  /** Where one is once it's done. */
  leaves(i: number): Point {
    return this.sliders[i]?.tail ?? [this.x[i], this.y[i]];
  }

  /** Who plays it from now on; null: autoplay. */
  playedBy(cursor: Cursor | null): void {
    this.cursor = cursor ?? this.autoplay;
    this.spins = new Map();
  }

  // ── spinners ─────────────────────────────────────────────────────────────

  /** How far one is turned: its disc (either way), and what counts of that. */
  spun(i: number, t: number): { disc: number; counted: number } {
    const { time, disc, counted } = this.spin(i);
    const place = between(time, t);
    return { disc: valueAt(disc, place), counted: valueAt(counted, place) };
  }

  /** How much of what clears it is done. */
  cleared(i: number, t: number): number {
    const goal = this.turns[i] * 360;
    return goal > 0 ? clamp(this.spun(i, t).counted / goal) : t >= this.time[i] ? 1 : 0;
  }

  /** When it's cleared; Infinity if it isn't. */
  whenCleared(i: number): number {
    const goal = this.turns[i] * 360;
    const { time, counted } = this.spin(i);
    return goal > 0 ? whenReached(time, counted, goal) : this.time[i];
  }

  private spin(i: number): Spin {
    const known = this.spins.get(i);
    if (known) return known;
    const { cursor } = this;
    const [start, end] = [this.time[i], this.end[i]];
    const time = [start, ...cursor.time.subarray(firstAfter(cursor.time, start), firstFrom(cursor.time, end)), end];
    const turns = new Turns();
    const spin: Spin = { time, disc: [0], counted: [0] };
    const direction = (t: number): number => {
      const [x, y] = cursor.at(t);
      return (Math.atan2(y - MIDDLE[1], x - MIDDLE[0]) * 180) / Math.PI;
    };
    let last = direction(start);
    for (let k = 1; k < time.length; k++) {
      const now = direction(time[k]);
      const by = cursor.buttons(time[k - 1]) ? turned(last, now) : 0;
      last = now;
      turns.add(by * cursor.rate);
      spin.disc.push(spin.disc[k - 1] + by);
      spin.counted.push(turns.total);
    }
    this.spins.set(i, spin);
    return spin;
  }
}
