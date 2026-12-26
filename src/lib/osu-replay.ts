/* osu-replay.ts: an osu! play, judged by osu!lazer's rules (MIT, ppy Pty Ltd).
 *
 * Going through the replay's frames, each press goes to the first circle or slider's start under the
 * cursor. A slider is followed while its ball is near the cursor and a button is down, and a spinner
 * counts how far the cursor goes around it. The game looks far more often than a replay has frames, so
 * this also looks at every moment something is due, with the cursor on its way between two frames. */
import { type OsuChart, FOLLOW_AREA, MISS_WINDOW, type Point, RADIUS, SLIDER, type Slider, SPINNER, type Stop, turned, Turns } from "../ui/osu/chart";
import { type Extra, GREAT, hitWindows, Judged, type Judgement, MEH, MISS, OK, type Result, type Scale } from "./replay";

const SCALES: readonly Scale[] = [
  [80, 50, 20],
  [140, 100, 60],
  [200, 150, 100],
];
/** a slider's end can be let go this early, ms */
const LET_GO = 36;
/** what counts for the accuracy besides circles */
const TICK_WORTH = 30;
const END_WORTH = 150;
/** the buttons, and which of a replay's mean them */
const LEFT = 1;
const RIGHT = 2;
const BOTH = LEFT | RIGHT;
const LEFT_BUTTONS = 1 | 4;
const RIGHT_BUTTONS = 2 | 8;

/** How far off a press can be to be Great, Ok or Meh. */
export const osuWindows = (od: number): number[] => hitWindows(od, SCALES);

/** How a circle or a slider's start went. */
export interface Hit {
  result: Result | null;
  /** when that was */
  at: number;
  offset: number;
}

/** A slider being played. */
class Ride {
  readonly stops: Stop[];
  /** the button its start was hit with: until the other one was up, only that one follows it */
  button = 0;
  followed = false;
  over = false;
  /** when it began and ceased to be followed, in turns */
  readonly changes: number[] = [];
  private freeSince: number | null = null;
  private held = 0;

  constructor(readonly slider: Slider) {
    this.stops = slider.stops();
  }

  get open(): Stop[] {
    return this.stops.filter((stop) => Number.isNaN(stop.judgedAt));
  }

  follow(t: number, near: boolean, held: number): void {
    if (!this.button) this.freeSince = null;
    else if (this.freeSince === null && !(this.held & BOTH & ~this.button)) this.freeSince = t;
    this.held = held;
    const only = this.button && (this.freeSince === null || t <= this.freeSince) ? this.button : BOTH;
    this.set(t, near && (held & only) !== 0);
  }

  set(t: number, followed: boolean): void {
    if (followed !== this.followed) this.changes.push(t);
    this.followed = followed;
  }
}

/** A spinner being turned. */
class Whirl {
  readonly turns = new Turns();
  over = false;
  private last = NaN;

  constructor(readonly id: number, readonly start: number, readonly end: number) {}

  /** `direction`: where the cursor is from its middle, in degrees */
  to(direction: number, counts: boolean, rate: number): void {
    if (counts && !Number.isNaN(this.last)) this.turns.add(turned(this.last, direction) * rate);
    this.last = direction;
  }
}

class Play {
  readonly judgements: Judgement[] = [];
  readonly extras: Extra[] = [];
  readonly combo: [time: number, change: number][] = [];
  readonly rides = new Map<number, Ride>();
  readonly hits: Hit[];
  /** the circles and sliders' starts, and the first that isn't judged yet */
  private readonly starts: number[] = [];
  private next = 0;
  private readonly spinners: Whirl[] = [];
  private readonly radius: number;
  private cursor: Point | null = null;
  private held = 0;

  constructor(private readonly chart: OsuChart, private readonly windows: readonly number[], private readonly rate: number) {
    this.radius = RADIUS * chart.scale;
    this.hits = Array.from({ length: chart.count }, () => ({ result: null, at: NaN, offset: NaN }));
    for (const [i, kind] of chart.kind.entries()) {
      if (kind === SPINNER) this.spinners.push(new Whirl(i, chart.time[i], chart.end[i]));
      else this.starts.push(i);
      if (kind === SLIDER) this.rides.set(i, new Ride(chart.slider(i)));
    }
  }

  run(frames: ArrayLike<number>): void {
    const due = this.moments();
    let before = -Infinity;
    let next = 0;
    for (let i = 0; i < frames.length; i += 4) {
      const t = frames[i];
      const [from, to]: [Point | null, Point] = [this.cursor, [frames[i + 1], frames[i + 2]]];
      for (; next < due.length && due[next] < t; next++) {
        if (!from || due[next] <= before) continue;
        const share = (due[next] - before) / (t - before);
        this.cursor = [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
        this.look(due[next]);
      }
      this.cursor = to;
      this.buttons(t, pressed(frames[i + 3]));
      this.look(t);
      before = t;
    }
    // nobody plays what's left
    this.held = 0;
    const last = frames.length ? before : 0;
    this.look(this.chart.end.reduce((most, end) => Math.max(most, end + MISS_WINDOW), last));
    for (const ride of this.rides.values()) for (const stop of ride.open) this.decide(stop, Math.max(stop.time, last), false);
  }

  /** Whenever something is due. */
  private moments(): Float64Array {
    const sliders = [...this.rides.values()].flatMap(({ stops, slider }) => [slider.end, ...stops.map(({ kind, time }) => (kind === "end" ? time - LET_GO : time))]);
    // a spinner is still turned just before its end, and is over at it
    const spinners = this.spinners.flatMap(({ end }) => [end - 1e-3, end]);
    return Float64Array.from([...sliders, ...spinners]).sort();
  }

  // ── circles and sliders' starts ──────────────────────────────────────────

  private judge(i: number, time: number, result: Result, offset: number): void {
    this.hits[i] = { result, at: time, offset };
    this.judgements.push({ time, result, offset, col: this.chart.kind[i], obj: i, tail: false });
  }

  private buttons(t: number, held: number): void {
    this.missLate(t);
    const down = held & ~this.held;
    this.held = held;
    for (const button of [LEFT, RIGHT]) if (down & button) this.press(t, button);
  }

  /** Misses the circles nobody pressed. */
  private missLate(t: number): void {
    const { time } = this.chart;
    const [, , meh] = this.windows;
    while (this.next < this.starts.length && this.hits[this.starts[this.next]].result !== null) this.next++;
    for (let k = this.next; k < this.starts.length && t - time[this.starts[k]] > meh; k++) {
      const i = this.starts[k];
      if (this.hits[i].result === null) this.judge(i, time[i] + meh, MISS, NaN);
    }
  }

  private press(t: number, button: number): void {
    const { time, preempt, x, y } = this.chart;
    for (let k = this.next; k < this.starts.length; k++) {
      const i = this.starts[k];
      if (time[i] - preempt > t) return;
      if (this.hits[i].result !== null || !this.near([x[i], y[i]], 1)) continue;
      const offset = t - time[i];
      const result = this.result(Math.abs(offset));
      const before = this.starts[k - 1];
      // the one before has to be over, or at least due
      const locked = before !== undefined && this.hits[before].result === null && t < time[before];
      const ride = this.rides.get(i);
      if (result !== null && !locked) {
        this.judge(i, t, result, offset);
        for (const earlier of this.starts.slice(this.next, k)) if (time[earlier] < time[i] && this.hits[earlier].result === null) this.judge(earlier, t, MISS, NaN);
        if (ride && result !== MISS) this.board(ride, t);
      }
      if (ride && !ride.button) ride.button = button;
      return;
    }
  }

  private result(off: number): Result | null {
    const [great, ok, meh] = this.windows;
    if (off <= great) return GREAT;
    if (off <= ok) return OK;
    if (off <= meh) return MEH;
    return off <= MISS_WINDOW ? MISS : null;
  }

  // ── sliders and spinners ─────────────────────────────────────────────────

  private near([x, y]: Point, radii: number): boolean {
    return !!this.cursor && Math.hypot(this.cursor[0] - x, this.cursor[1] - y) <= this.radius * radii;
  }

  private nearBall({ slider }: Ride, t: number, radii: number): boolean {
    return this.near(slider.ball(slider.over(t)), radii);
  }

  private decide(stop: Stop, t: number, hit: boolean): void {
    stop.judgedAt = t;
    stop.hit = hit;
    const isEnd = stop.kind === "end";
    const worth = isEnd ? END_WORTH : TICK_WORTH;
    this.extras.push({ time: t, got: hit ? worth : 0, of: worth });
    // a slider's end doesn't break the combo
    this.combo.push([t, hit ? 1 : isEnd ? 0 : -1]);
  }

  /** Its start was hit: if that was late, the ticks before count if the cursor is still near them. */
  private board(ride: Ride, t: number): void {
    if (!this.nearBall(ride, t, FOLLOW_AREA)) return;
    const passed = ride.open.filter(({ time }) => time <= t);
    const reached = passed.every(({ part }) => this.near(ride.slider.path.at(part), FOLLOW_AREA));
    for (const stop of passed) this.decide(stop, t, reached);
    ride.follow(t, reached || this.nearBall(ride, t, 1), this.held);
  }

  /** What's going on at this time. */
  private look(t: number): void {
    this.missLate(t);
    const { chart, held } = this;
    for (const [i, ride] of this.rides) {
      if (chart.time[i] - chart.preempt > t) break;
      if (!ride.over) this.ride(ride, t, this.hits[i].result !== null);
    }
    for (const spinner of this.spinners) {
      if (spinner.start - chart.preempt > t) break;
      if (spinner.over) continue;
      if (this.cursor) {
        const [x, y] = [this.cursor[0] - chart.x[spinner.id], this.cursor[1] - chart.y[spinner.id]];
        spinner.to((Math.atan2(y, x) * 180) / Math.PI, held !== 0 && spinner.start <= t && t < spinner.end, this.rate);
      }
      if (t < spinner.end) continue;
      spinner.over = true;
      const goal = chart.turns[spinner.id] * 360;
      const done = goal > 0 ? spinner.turns.total / goal : 1;
      this.judge(spinner.id, t, done >= 1 ? GREAT : done > 0.9 ? OK : done > 0.75 ? MEH : MISS, NaN);
    }
  }

  private ride(ride: Ride, t: number, started: boolean): void {
    ride.follow(t, this.nearBall(ride, t, ride.followed ? FOLLOW_AREA : 1), this.held);
    if (started) {
      for (const stop of ride.open) {
        if (stop.kind === "end" && ride.open.length > 1) break;
        const late = t - stop.time;
        if (late < (stop.kind === "end" ? -LET_GO : 0)) break;
        if (ride.followed || late >= 0) this.decide(stop, t, ride.followed);
      }
    }
    if (t < ride.slider.end || ride.open.length) return;
    ride.over = true;
    ride.set(t, false);
  }
}

/** Which of the two a replay's buttons are: a mouse button or its key. */
function pressed(buttons: number): number {
  const all = Math.max(0, Math.round(buttons));
  return (all & LEFT_BUTTONS ? LEFT : 0) | (all & RIGHT_BUTTONS ? RIGHT : 0);
}

/** An osu! play. */
export class OsuReplay extends Judged {
  readonly results: readonly Result[] = [GREAT, OK, MEH, MISS];
  readonly windows: readonly number[];
  /** what the combo did besides the judgements: 1 up, 0 nothing, -1 back to nothing */
  readonly nestedCombo: readonly (readonly [time: number, change: number])[];
  /** the cursor: time, x, y, buttons (1 left, 2 right) */
  readonly frames: number[];
  /** how each object went */
  readonly hits: readonly Hit[];
  private readonly rides: Map<number, Ride>;

  /** `frames`: time, x, y, buttons, again and again; `od`: the one it was played with */
  constructor(chart: OsuChart, frames: ArrayLike<number>, od: number, readonly rate: number) {
    const windows = osuWindows(od);
    const play = new Play(chart, windows, rate);
    play.run(frames);
    super(play.judgements, { [GREAT]: 300, [OK]: 100, [MEH]: 50 }, play.extras);
    this.windows = windows;
    this.nestedCombo = play.combo;
    this.hits = play.hits;
    this.rides = play.rides;
    this.frames = Array.from(frames, (v, i) => (i % 4 === 3 ? pressed(v) : v));
  }

  /** What had to be followed on a slider. */
  stops(i: number): readonly Stop[] {
    return this.rides.get(i)?.stops ?? [];
  }

  /** When a slider began and ceased to be followed, in turns. */
  followed(i: number): readonly number[] {
    return this.rides.get(i)?.changes ?? [];
  }

  following(i: number, t: number): boolean {
    return this.followed(i).filter((at) => at <= t).length % 2 === 1;
  }
}
