/* replay.ts: what looking at a play afterwards has in common in all four rulesets (what each press was
 * worth, and how it stood at any time), and osu!mania's own judging. It goes by osu!lazer's rules
 * (MIT, ppy Pty Ltd), so a replay comes out here as it did in the game. */
import { firstAfter } from "./sorted";

/** From best to worst; a result is its place here. */
export const RESULTS = ["perfect", "great", "good", "ok", "meh", "miss"] as const;
export type Result = 0 | 1 | 2 | 3 | 4 | 5;
export const PERFECT: Result = 0;
export const GREAT: Result = 1;
export const GOOD: Result = 2;
export const OK: Result = 3;
export const MEH: Result = 4;
export const MISS: Result = 5;

export interface Judgement {
  /** song time, ms */
  time: number;
  result: Result;
  /** ms too early (less than 0) or too late; NaN if nothing was pressed */
  offset: number;
  /** osu!mania's column; what kind of object it is in the others */
  col: number;
  /** which of the chart's objects */
  obj: number;
  /** the end of a hold */
  tail: boolean;
}

/** What counts for the accuracy besides the judgements, such as a slider's ticks. */
export interface Extra {
  time: number;
  got: number;
  of: number;
}

export interface Standing {
  /** how often each result came up */
  counts: number[];
  /** 0 to 1 */
  accuracy: number;
  judged: number;
}

// ── difficulty ───────────────────────────────────────────────────────────────

/** osu!'s way to turn a difficulty setting into something: its value at 0, 5 and 10. */
export type Scale = readonly [at0: number, at5: number, at10: number];
export const scaled = (setting: number, [at0, at5, at10]: Scale): number => at5 + ((setting - 5) / 5) * (setting > 5 ? at10 - at5 : at5 - at0);

/** How far off a press can be for each result, best first. */
export const hitWindows = (od: number, scales: readonly Scale[]): number[] => scales.map((scale) => Math.floor(scaled(od, scale)) - 0.5);

/** The overall difficulty a play had with its mods. */
export function playedOd(od: number, mods: readonly string[]): number {
  if (mods.includes("HR")) return Math.min(10, od * 1.4);
  return mods.includes("EZ") ? od / 2 : od;
}

/** Mods that change more than the app knows how to follow, by ruleset. */
const TOO_DIFFERENT: readonly string[] = [
  "RD RX AP SO CL DA TP MG RP DP TR WG BR SG AL ST AS WU WD",
  "RD SW SR SG",
  "RX AP FF FR MF NS MG WU WD AS DA SG",
  "RD IN NR CS DS 1K 2K 3K 4K 5K 6K 7K 8K 9K 10K",
];
/** Whether a replay with these mods can be shown as it was. */
export function canReplay(mode: number | undefined, mods: readonly string[]): boolean {
  const known = TOO_DIFFERENT[mode ?? -1]?.split(" ") ?? [];
  return !mods.some((mod) => known.includes(mod));
}

// ── how it stood ─────────────────────────────────────────────────────────────

const byTime = (a: Judgement, b: Judgement): number => a.time - b.time || a.obj - b.obj;

/** A play, judged. */
export abstract class Judged {
  /** in the order they happened */
  readonly judgements: readonly Judgement[];
  /** the results this ruleset has, best first */
  abstract readonly results: readonly Result[];
  /** how far off each of them can be; none if it isn't about timing */
  abstract readonly windows: readonly number[];
  /** what a ruleset calls some of them instead */
  readonly names: Partial<Record<Result, string>> = {};
  /** when each result came up */
  private readonly when: readonly Float64Array[];
  private readonly extraTimes: Float64Array;
  /** what the extras came to after each */
  private readonly extraSums: { got: number; of: number }[] = [{ got: 0, of: 0 }];
  private readonly best: number;

  /** `worth`: of each result, for the accuracy */
  protected constructor(judgements: Judgement[], private readonly worth: Partial<Record<Result, number>>, extras: Extra[] = []) {
    this.judgements = judgements.sort(byTime);
    this.when = RESULTS.map((_, result) => Float64Array.from(judgements.filter((j) => j.result === result), (j) => j.time));
    this.best = Math.max(...Object.values(worth));
    extras.sort((a, b) => a.time - b.time);
    this.extraTimes = Float64Array.from(extras, (extra) => extra.time);
    for (const [i, { got, of }] of extras.entries()) {
      const before = this.extraSums[i];
      this.extraSums.push({ got: before.got + got, of: before.of + of });
    }
  }

  /** How it stood at this time. */
  stats(t: number): Standing {
    const counts = this.when.map((times) => firstAfter(times, t));
    const judged = counts.reduce((sum, count) => sum + count, 0);
    const extra = this.extraSums[firstAfter(this.extraTimes, t)];
    const got = counts.reduce((sum, count, result) => sum + count * (this.worth[result as Result] ?? 0), extra.got);
    const of = judged * this.best + extra.of;
    return { counts, accuracy: of ? got / of : 1, judged };
  }

  /** The timing results with how far off they can be, the loosest first. */
  barWindows(): [Result, number][] {
    const timed = this.results.filter((result) => result !== MISS);
    return this.windows.slice(0, timed.length).map((window, i): [Result, number] => [timed[i], window]).reverse();
  }
}

// ── osu!mania ────────────────────────────────────────────────────────────────

const MANIA: readonly Scale[] = [
  [22.4, 19.4, 13.9],
  [64, 49, 34],
  [97, 82, 67],
  [127, 112, 97],
  [151, 136, 121],
  [188, 173, 158],
];
/** osu!stable's, at an overall difficulty of 10; all but the first get 3 ms for each point less */
const CLASSIC = [16, 34, 67, 97, 121, 158];
/** a hold's end is judged this much more kindly */
const LENIENT = 1.5;

/** From Perfect to Miss, in ms of the song. */
export function maniaWindows(od: number, mods: readonly string[], rate: number): number[] {
  const wider = rate / (mods.includes("HR") ? 1.4 : mods.includes("EZ") ? 1 / 1.4 : 1);
  const easier = 3 * Math.min(10, Math.max(0, 10 - od));
  const windows = mods.includes("CL") ? CLASSIC.map((ms, i) => (i ? ms + easier : ms)) : MANIA.map((scale) => scaled(od, scale));
  return windows.map((ms) => Math.floor(ms * wider) + 0.5);
}

/** The notes (time, column, length) as they were played: with Hold Off, holds are notes. */
export function playedNotes(notes: ArrayLike<number>, mods: readonly string[]): ArrayLike<number> {
  return mods.includes("HO") ? Float64Array.from(notes, (v, i) => (i % 3 === 2 ? 0 : v)) : notes;
}

interface Note {
  id: number;
  start: number;
  end: number;
}

/** Plays one column: a press or a release is always about the next note that isn't over. */
class Lane {
  private next = 0;
  /** how the start of the hold it's at went */
  private head: Result | null = null;
  private letGo = false;
  private heldSince: number | null = null;

  constructor(
    private readonly notes: readonly Note[],
    private readonly windows: readonly number[],
    private readonly judge: (note: Note, time: number, result: Result, offset: number, tail: boolean) => void,
    private readonly hold: (note: Note, from: number, to: number) => void,
  ) {}

  private get note(): Note | undefined {
    return this.notes[this.next];
  }

  private result(offset: number): Result | null {
    const at = this.windows.findIndex((window) => Math.abs(offset) <= window);
    return at < 0 ? null : (at as Result);
  }

  private over(): void {
    this.next++;
    this.head = this.heldSince = null;
    this.letGo = false;
  }

  private stopHolding(note: Note, t: number): void {
    if (this.heldSince !== null) this.hold(note, this.heldSince, t);
    this.heldSince = null;
  }

  private start(note: Note, t: number, result: Result, offset: number): void {
    this.judge(note, t, result, offset, false);
    this.head = result;
    if (note.end === note.start) this.over();
  }

  /** Misses whatever should have been played before this time. */
  pass(t: number): void {
    for (let note = this.note; note; note = this.note) {
      const headMissed = this.head === null;
      const due = headMissed ? note.start + this.windows[MEH] : note.end + this.windows[MEH] * LENIENT;
      if (due >= t) return;
      if (headMissed) this.start(note, due, MISS, NaN);
      else {
        this.stopHolding(note, due);
        this.judge(note, due, MISS, NaN, true);
        this.over();
      }
    }
  }

  press(t: number): void {
    this.pass(t);
    const { note } = this;
    if (!note) return;
    if (this.head !== null) {
      // it was let go, or missed at first: it can be held again until it can't be let go in time
      if (t <= note.end || this.result((t - note.end) / LENIENT) !== null) this.heldSince = t;
      return;
    }
    const offset = t - note.start;
    const result = this.result(offset);
    if (result === null) return;
    this.start(note, t, result, offset);
    if (this.note === note) this.heldSince = t;
  }

  release(t: number): void {
    this.pass(t);
    const { note } = this;
    if (!note || this.heldSince === null) return;
    this.stopHolding(note, t);
    const result = this.result((t - note.end) / LENIENT);
    if (result === null) {
      this.letGo = true;
      return;
    }
    const spoiled = this.head === MISS || this.letGo;
    this.judge(note, t, spoiled && result !== MISS ? MEH : result, t - note.end, true);
    this.over();
  }
}

export interface Key {
  down: boolean;
  /** when it last went down and up; -Infinity if it never did */
  pressed: number;
  released: number;
}

/** An osu!mania play. */
export class ManiaReplay extends Judged {
  readonly results: readonly Result[] = [PERFECT, GREAT, GOOD, OK, MEH, MISS];
  /** when each column's key went down and up again, in turns */
  readonly presses: readonly Float64Array[];
  /** when something was hit, in each column and in all of them */
  readonly hits: readonly Float64Array[];
  readonly allHits: Float64Array;
  private readonly times: Float64Array;
  private readonly hitAt: Map<number, number>;
  private readonly holds: Map<number, [from: number, to: number][]>;

  /** `notes`: time, column, length of each; `frames`: time, keys (a bit each), y, buttons */
  constructor(notes: ArrayLike<number>, keys: number, frames: ArrayLike<number>, readonly windows: readonly number[]) {
    const lanes: Note[][] = Array.from({ length: keys }, () => []);
    for (let id = 0; id * 3 < notes.length; id++) lanes[notes[id * 3 + 1]]?.push({ id, start: notes[id * 3], end: notes[id * 3] + notes[id * 3 + 2] });

    const judgements: Judgement[] = [];
    const hitAt = new Map<number, number>();
    const holds = new Map<number, [number, number][]>();
    const presses = strokes(frames, keys);
    for (const [col, own] of lanes.entries()) {
      const lane = new Lane(
        own.sort((a, b) => a.start - b.start),
        windows,
        (note, time, result, offset, tail) => {
          judgements.push({ time, result, offset, col, obj: note.id, tail });
          if (result !== MISS && (tail || note.start === note.end)) hitAt.set(note.id, time);
        },
        ({ id }, from, to) => holds.set(id, [...(holds.get(id) ?? []), [from, to]]),
      );
      for (const [i, t] of presses[col].entries()) {
        if (i % 2 === 0) lane.press(t);
        else if (t < Infinity) lane.release(t);
      }
      lane.pass(Infinity);
    }
    super(judgements, { [PERFECT]: 305, [GREAT]: 300, [GOOD]: 200, [OK]: 100, [MEH]: 50 });

    const hits = this.judgements.filter((j) => j.result !== MISS);
    this.presses = presses;
    this.hits = lanes.map((_, col) => Float64Array.from(hits.filter((j) => j.col === col), (j) => j.time));
    this.allHits = Float64Array.from(hits, (j) => j.time);
    this.times = Float64Array.from(this.judgements, (j) => j.time);
    this.hitAt = hitAt;
    this.holds = holds;
  }

  key(col: number, t: number): Key {
    const presses = this.presses[col];
    const past = firstAfter(presses, t);
    const down = past % 2 === 1;
    return { down, pressed: presses[down ? past - 1 : past - 2] ?? -Infinity, released: presses[down ? past - 2 : past - 1] ?? -Infinity };
  }

  /** The last one by this time. */
  judgement(t: number): Judgement | null {
    return this.judgements[firstAfter(this.times, t) - 1] ?? null;
  }

  lastHit(t: number): number {
    return this.judgement(t)?.time ?? -Infinity;
  }

  /** When a note is done and can go; Infinity if it was missed and stays. */
  gone(note: number): number {
    return this.hitAt.get(note) ?? Infinity;
  }

  held(note: number, t: number): boolean {
    return this.holds.get(note)?.some(([from, to]) => from <= t && t < to) ?? false;
  }
}

/** When each key went down and up again; the last one never does if it's still down at the end. */
function strokes(frames: ArrayLike<number>, keys: number): Float64Array[] {
  const changes: number[][] = Array.from({ length: keys }, () => []);
  for (let i = 0; i < frames.length; i += 4) {
    const down = Math.max(0, Math.round(frames[i + 1]));
    for (const [key, times] of changes.entries()) if (((down >> key) & 1) !== times.length % 2) times.push(frames[i]);
  }
  return changes.map((times) => Float64Array.from(times.length % 2 ? [...times, Infinity] : times));
}
