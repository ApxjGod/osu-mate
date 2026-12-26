/* taiko-replay.ts: an osu!taiko play, judged by osu!lazer's rules (MIT, ppy Pty Ltd). Each press goes
 * to the first object that takes it: a note near enough, a drum roll's tick, a swell that waits for the
 * other colour. */
import { GREAT, hitWindows, Judged, type Judgement, MISS, OK, type Result, type Scale } from "./replay";
import type { TaikoChartData } from "./types";

const [CENTRE, RIM, ROLL, SWELL] = [0, 1, 2, 3];
/** numbers the Rust side sends for each object */
const FIELDS = 5;

/** The drum's keys as bits; ui/taiko/chart.ts has the same. */
const LEFT_CENTRE = 1;
const RIGHT_CENTRE = 2;
const LEFT_RIM = 4;
const RIGHT_RIM = 8;
const RIMS = LEFT_RIM | RIGHT_RIM;
const KEYS = [LEFT_CENTRE, RIGHT_CENTRE, LEFT_RIM, RIGHT_RIM];
/** which button of a replay each one is, in the order a frame's presses count */
const BUTTONS = [
  { button: 2, key: LEFT_RIM },
  { button: 8, key: RIGHT_RIM },
  { button: 1, key: LEFT_CENTRE },
  { button: 4, key: RIGHT_CENTRE },
];

const SCALES: readonly Scale[] = [
  [50, 35, 20],
  [120, 80, 50],
  [135, 95, 70],
];
/** the other key of a strong note has to follow this soon, ms */
const BOTH = 30;
/** what's further away than this can't take a press, ms */
const REACH = 2000;

/** How far off a press can be to be Great, Ok or a miss. */
export const taikoWindows = (od: number): number[] => hitWindows(od, SCALES);

const isRim = (key: number): boolean => (key & RIMS) !== 0;

/** Something on the drum's track that waits for presses. */
interface Target {
  start: number;
  end: number;
  /** It's this late now: what should have been hit by then is missed. */
  pass(t: number): void;
  /** Whether it takes the press, so nothing after it gets it. */
  press(t: number, key: number): boolean;
  release?(key: number): void;
}

class Note implements Target {
  readonly end: number;
  result: Result | null = null;
  hitAt = NaN;
  missedAt = NaN;
  /** when the second key of a strong one came */
  bothAt = NaN;
  offset = NaN;
  private lastPress = NaN;
  /** the key it was hit with, for as long as it's held */
  private key = 0;

  constructor(readonly start: number, readonly rim: boolean, private readonly strong: boolean, private readonly windows: readonly number[], private readonly anyKey: boolean) {
    this.end = start;
  }

  pass(t: number): void {
    const last = this.start + this.windows[1];
    if (this.result === null && t > last) this.judge(last, MISS, NaN);
  }

  press(t: number, key: number): boolean {
    const fits = this.anyKey || isRim(key) === this.rim;
    if (this.strong && this.key && fits && Number.isNaN(this.bothAt) && t - this.hitAt <= BOTH) {
      this.bothAt = t;
      return true;
    }
    // two keys at once are still only one hit
    if (this.lastPress === t) return true;
    if (this.result !== null) return false;
    this.lastPress = t;
    const offset = t - this.start;
    const [great, ok, miss] = this.windows;
    const off = Math.abs(offset);
    if (off > miss) return false;
    this.judge(t, !fits || off > ok ? MISS : off > great ? OK : GREAT, offset);
    if (this.result !== MISS) this.key = key;
    return true;
  }

  release(key: number): void {
    if (this.key === key) this.key = 0;
  }

  private judge(t: number, result: Result, offset: number): void {
    this.result = result;
    this.offset = offset;
    if (result === MISS) this.missedAt = t;
    else this.hitAt = t;
  }
}

interface Tick {
  time: number;
  hitAt: number;
  missedAt: number;
  rim: boolean;
}

class Roll implements Target {
  readonly ticks: Tick[];

  /** `near`: how far off a press can be from a tick */
  constructor(readonly start: number, readonly end: number, times: readonly number[], private readonly near: number) {
    this.ticks = times.map((time) => ({ time, hitAt: NaN, missedAt: NaN, rim: false }));
  }

  private open = (tick: Tick): boolean => Number.isNaN(tick.hitAt) && Number.isNaN(tick.missedAt);

  pass(t: number): void {
    for (const tick of this.ticks) if (this.open(tick) && t - tick.time > this.near) tick.missedAt = tick.time + this.near;
  }

  press(t: number, key: number): boolean {
    // the later of two that are near gets it
    const tick = this.ticks.findLast((one) => this.open(one) && Math.abs(t - one.time) <= this.near);
    if (tick) Object.assign(tick, { hitAt: t, rim: isRim(key) });
    return !!tick;
  }
}

class Swell implements Target {
  readonly presses: number[] = [];
  overAt = NaN;
  cleared = false;
  private last: boolean | null = null;

  constructor(readonly start: number, readonly end: number, private readonly needed: number, private readonly anyKey: boolean) {}

  pass(t: number): void {
    if (Number.isNaN(this.overAt) && t > this.end) this.finish(this.end);
  }

  press(t: number, key: number): boolean {
    if (t < this.start || !Number.isNaN(this.overAt)) return false;
    const rim = isRim(key);
    if (!this.anyKey && this.last === rim) return false;
    if (this.presses[this.presses.length - 1] === t) return true;
    this.last = rim;
    if (this.presses.push(t) >= this.needed) this.finish(t);
    return true;
  }

  private finish(t: number): void {
    this.overAt = t;
    this.cleared = this.presses.length >= this.needed;
  }
}

function targets({ objects, ticks, spacing }: TaikoChartData, windows: readonly number[], anyKey: boolean): Target[] {
  const starts = Array.from({ length: Math.floor(objects.length / FIELDS) }, (_, i) => i * FIELDS);
  const rolls = starts.filter((at) => objects[at + 1] === ROLL);
  return starts.map((at): Target => {
    const [start, kind, end, flags, extra] = objects.slice(at, at + FIELDS);
    if (kind === SWELL) return new Swell(start, end, extra, anyKey);
    if (kind !== ROLL) return new Note(start, kind === RIM, (flags & 1) === 1, windows, anyKey);
    // its ticks go on until the next roll's begin
    const which = rolls.indexOf(at);
    const own = ticks.slice(extra, which + 1 < rolls.length ? objects[rolls[which + 1] + 4] : undefined);
    const apart = spacing?.[which] ?? (own.length > 1 ? own[1] - own[0] : 2 * (end - start));
    return new Roll(start, end, own, apart / 2);
  });
}

/** An osu!taiko play. */
export class TaikoReplay extends Judged {
  readonly results: readonly Result[] = [GREAT, OK, MISS];
  readonly windows: readonly number[];
  /** when each key was pressed, as in KEYS */
  readonly keyPresses: readonly Float64Array[];
  /** of each object, NaN if it wasn't: when it was hit, missed, hit with both keys */
  readonly hitAt: Float64Array;
  readonly missAt: Float64Array;
  readonly strongAt: Float64Array;
  /** of each tick of all rolls: the same, and whether it was hit with a rim key */
  readonly tickAt: Float64Array;
  readonly tickMissAt: Float64Array;
  readonly tickRim: Uint8Array;
  /** of each swell: when it was over, and whether that was because it was cleared */
  readonly swellAt: Float64Array;
  readonly cleared: Uint8Array;
  private readonly all: readonly Target[];

  /** `frames`: time, x, y, buttons, again and again; `od`: the one it was played with */
  constructor(chart: TaikoChartData, frames: ArrayLike<number>, od: number, mods: readonly string[]) {
    const windows = taikoWindows(od);
    const all = targets(chart, windows, mods.includes("RX"));
    const presses = drum(all, frames);
    const judgements: Judgement[] = [];
    for (const [obj, note] of all.entries()) {
      if (note instanceof Note) judgements.push({ time: note.result === MISS ? note.missedAt : note.hitAt, result: note.result!, offset: note.offset, col: note.rim ? RIM : CENTRE, obj, tail: false });
    }
    super(judgements, { [GREAT]: 300, [OK]: 150 });

    const notes = (of: (note: Note) => number): Float64Array => Float64Array.from(all, (target) => (target instanceof Note ? of(target) : NaN));
    const ticks = all.flatMap((target) => (target instanceof Roll ? target.ticks : []));
    this.windows = windows;
    this.all = all;
    this.keyPresses = presses;
    this.hitAt = notes((note) => note.hitAt);
    this.missAt = notes((note) => note.missedAt);
    this.strongAt = notes((note) => note.bothAt);
    this.tickAt = Float64Array.from(ticks, (tick) => tick.hitAt);
    this.tickMissAt = Float64Array.from(ticks, (tick) => tick.missedAt);
    this.tickRim = Uint8Array.from(ticks, (tick) => +tick.rim);
    this.swellAt = Float64Array.from(all, (target) => (target instanceof Swell ? target.overAt : NaN));
    this.cleared = Uint8Array.from(all, (target) => +(target instanceof Swell && target.cleared));
  }

  /** When a swell was hit in a way that counted. */
  swellPressTimes(i: number): number[] {
    const swell = this.all[i];
    return swell instanceof Swell ? swell.presses : [];
  }
}

/** Gives the replay's presses to the objects; returns when each key was pressed. */
function drum(all: readonly Target[], frames: ArrayLike<number>): Float64Array[] {
  const times = new Map(KEYS.map((key) => [key, [] as number[]]));
  let first = 0;
  let held = 0;
  for (let i = 0; i < frames.length; i += 4) {
    const t = frames[i];
    const buttons = Math.max(0, Math.round(frames[i + 3]));
    const down = BUTTONS.filter(({ button }) => buttons & button).map(({ key }) => key);
    const now = down.reduce((keys, key) => keys | key, 0);
    while (first < all.length && all[first].end + REACH < t) first++;
    for (const key of KEYS) {
      if (!(held & ~now & key)) continue;
      for (let k = first; k < all.length && all[k].start <= t + REACH; k++) all[k].release?.(key);
    }
    for (const key of down) {
      if (held & key) continue;
      times.get(key)!.push(t);
      for (let k = first; k < all.length && all[k].start <= t + REACH; k++) {
        all[k].pass(t);
        if (all[k].press(t, key)) break;
      }
    }
    held = now;
  }
  for (const target of all) target.pass(Infinity);
  return KEYS.map((key) => Float64Array.from(times.get(key)!));
}
