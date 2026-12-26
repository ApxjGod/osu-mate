/* attempts.ts: every try at a map, also the ones that weren't finished: osu! forgets those. They're found in
 * what tosu tells (tosu.ts); then there's what many tries at one map say about it. Times are ms in the
 * song, accuracies of 1. */
import { type HeartTrack, summarize } from "./heart-stats";
import type { Section } from "./practice";
import { NEAR_START, StartHold, STATE, type TosuNow, type TosuResults } from "./tosu";

/** "quit" went back to song select, "retry" began again. */
export type Outcome = "pass" | "fail" | "quit" | "retry";

export interface Attempt {
  id?: number;
  /** "lazer" or "stable" */
  client: string;
  /** unix ms, without loading */
  started: number;
  ended: number;
  outcome: Outcome;

  md5: string;
  mode: number;
  mods: string;
  rate: number;
  firstObject: number | null;
  lastObject: number | null;

  /** how far it went, and where the health was gone */
  reached: number;
  failedAt: number | null;
  score: number;
  accuracy: number;
  maxCombo: number;
  misses: number;
  missesAt: number[];
  pp: number | null;
  /** only of a pass */
  rank: string | null;
  scoreId: number | null;
  heart?: HeartTrack | null;
}

const share = (value: number): number => Math.max(0, Math.min(1, value));

// ── finding them ──

/** ms the results' screen has to show the score */
const SCORE_COMES = 3000;
/** ms the time goes back when somebody begins again */
const AGAIN = 1000;
/** the mods osu! plays with by itself */
const PLAYS_ITSELF = ["AT", "CN", "AP"];
/** more isn't kept of one try */
const MOST = { misses: 5000, pulse: 20_000, beats: 60_000 };

/** The try that's going on. */
class Try {
  readonly loading = new StartHold();
  started: number;
  private reached = 0;
  private failedAt: number | null = null;
  private judged = 0;
  private misses = 0;
  private readonly missesAt: number[] = [];
  /** [time, bpm] and [time, ms since the last beat] */
  private readonly pulses: [number, number][] = [];
  private readonly beats: [number, number][] = [];
  /** the time in the last message, also while it's loading; and the last one while playing */
  live: number;
  private last: TosuNow;

  constructor(first: TosuNow, before: number | null, now: number) {
    this.started = now;
    this.live = first.live;
    this.last = first;
    this.loading.begin(first.live, before, now);
  }
  get md5(): string {
    return this.last.md5;
  }
  get failed(): boolean {
    return this.failedAt !== null || this.last.play.failed;
  }

  load(message: TosuNow, now: number): void {
    this.loading.update(message.live, now);
    this.live = message.live;
    if (!this.loading.on) this.started = now;
  }
  /** Whether this message is already of another try. */
  over({ live, play }: TosuNow): boolean {
    return (play.hits < this.judged && play.hits <= 1) || (live < NEAR_START && this.live - live > AGAIN);
  }
  play(message: TosuNow): void {
    const { live, play } = message;
    const alive = this.failedAt === null;
    // messages come so often that a miss was about now
    const missed = Math.min(play.misses - this.misses, MOST.misses - this.missesAt.length);
    if (alive) for (let i = 0; i < missed; i++) this.missesAt.push(Math.max(0, Math.round(live)));
    this.misses = Math.max(this.misses, play.misses);
    if (alive && play.failed) this.failedAt = Math.max(0, live);
    // behind the fail screen the song goes on for a bit
    if (this.failedAt === null) this.reached = Math.max(this.reached, live);
    this.judged = Math.max(this.judged, play.hits);
    this.live = live;
    this.last = message;
  }

  /** What the heart rate monitor said. `spacings`: ms between the beats since it said something last. */
  pulse(bpm: number, spacings: readonly number[]): void {
    if (this.loading.on || this.failedAt !== null || this.pulses.length >= MOST.pulse) return;
    this.pulses.push([Math.round(this.live), Math.round(bpm)]);
    if (this.beats.length + spacings.length > MOST.beats) return;
    // the last of the beats was just now, the others are counted back from it
    let at = this.live;
    const beats = [...spacings].reverse().map((spacing): [number, number] => {
      const beat = Math.round(at);
      at -= spacing * (this.last.rate || 1);
      return [beat, Math.round(spacing)];
    });
    this.beats.push(...beats.reverse());
  }

  /** What's kept of it; null if there's nothing to it, or it isn't the player's. */
  end(outcome: Outcome, now: number): Attempt | null {
    const { play, client, mode, rate, firstObject, lastObject } = this.last;
    const played = !this.loading.on && (this.judged > 0 || this.failedAt !== null);
    const mine = !play.player || !play.me || play.player === play.me;
    if (!played || !mine || play.modList.some((mod) => PLAYS_ITSELF.includes(mod)) || !/^[\da-f]{32}$/.test(this.md5)) return null;
    return {
      client, started: this.started, ended: Math.max(this.started, now),
      outcome: this.failedAt === null ? outcome : "fail",
      md5: this.md5, mode: Math.max(0, Math.min(3, Math.round(mode))), mods: play.mods, rate, firstObject, lastObject,
      reached: Math.max(0, Math.round(this.failedAt ?? this.reached)),
      failedAt: this.failedAt && Math.round(this.failedAt),
      score: Math.round(play.score), accuracy: share(play.accuracy / 100), maxCombo: Math.round(play.maxCombo),
      misses: Math.round(play.misses), missesAt: this.missesAt,
      pp: play.pp, rank: null, scoreId: null,
      heart: summarize(this.pulses, null, this.beats),
    };
  }
}

const withScore = (pass: Attempt, { scoreId, rank, accuracy, score, maxCombo, pp }: TosuResults): Attempt =>
  ({ ...pass, scoreId, rank: rank || null, accuracy: share(accuracy / 100), score, maxCombo, pp: pp ?? pass.pp });

export class AttemptTracker {
  private going: Try | null = null;
  /** passed, but the score isn't there yet */
  private passed: { pass: Attempt; since: number } | null = null;
  private before: TosuNow | null = null;

  /** Takes a message (`now` is unix ms) and gives the tries that are over with it. */
  feed(message: TosuNow, now: number): Attempt[] {
    const done: (Attempt | null)[] = [this.scored(message, now)];
    const { before } = this;
    this.before = message;
    const begin = (live: number | null): void => void (this.going = new Try(message, live, now));

    if (message.state === STATE.play) {
      const going = before?.state === STATE.play && this.going?.md5 === message.md5 ? this.going : null;
      if (!going) {
        done.push(this.stop("quit", now));
        begin(before?.md5 === message.md5 ? before.live : null);
      } else if (going.loading.on) going.load(message, now);
      else if (going.over(message)) {
        done.push(this.stop("retry", now));
        begin(going.live);
      } else going.play(message);
    } else if (this.going) {
      const pass = message.state === STATE.resultScreen && !this.going.failed;
      const over = this.stop(pass ? "pass" : "quit", now);
      if (pass && over) {
        this.passed = { pass: over, since: now };
        // it can be there right away
        if (message.results) done.push(this.scored(message, now));
      } else done.push(over);
    }
    return done.filter((one) => one !== null);
  }

  pulse(bpm: number, contact: boolean | null, spacings: readonly number[] = []): void {
    if (bpm > 0 && contact !== false) this.going?.pulse(bpm, spacings);
  }

  /** There won't be any more messages. */
  end(now: number): Attempt[] {
    const done = [this.passed?.pass ?? null, this.stop("quit", now)];
    this.passed = null;
    this.before = null;
    return done.filter((one) => one !== null);
  }

  private stop(outcome: Outcome, now: number): Attempt | null {
    const over = this.going?.end(outcome, now) ?? null;
    this.going = null;
    return over;
  }

  /** The pass, once its score is there or won't come any more. The first score shown is the new one, others can follow. */
  private scored({ state, results, md5 }: TosuNow, now: number): Attempt | null {
    if (!this.passed) return null;
    const { pass, since } = this.passed;
    const there = state === STATE.resultScreen;
    const score = there && md5 === pass.md5 ? results : null;
    if (!score && there && now - since <= SCORE_COMES) return null;
    this.passed = null;
    return score ? withScore(pass, score) : pass;
  }
}

// ── one of them ──

type Ends = Pick<Attempt, "failedAt" | "reached">;
const endOf = ({ failedAt, reached }: Ends): number => failedAt ?? reached;

/** How far it got, of 1, from the first note to the last; null if it isn't known where that is. */
export function progress({ reached, firstObject, lastObject }: Pick<Attempt, "reached" | "firstObject" | "lastObject">): number | null {
  const from = firstObject ?? 0;
  return lastObject && lastObject > Math.max(from, 0) ? share((reached - from) / (lastObject - from)) : null;
}

/** ms between two misses that belong together */
const TOGETHER = 3000;
/** ms of the song to have before the misses and after the end, and how much it is at all */
const PART = { before: 1000, after: 1500, least: 6000, most: 20_000 };

/** The part of the song in which it went wrong: from the first of the misses that led to the end. */
export function troubleSpot(attempt: Ends & Pick<Attempt, "outcome" | "missesAt">): Section | null {
  if (attempt.outcome === "pass") return null;
  const end = endOf(attempt);
  const misses = attempt.missesAt.filter((at) => at <= end + 200).sort((a, b) => b - a);
  let first = end;
  for (const at of misses) {
    if (first - at > TOGETHER) break;
    first = Math.min(first, at);
  }
  const b = end + PART.after;
  const length = Math.max(PART.least, Math.min(PART.most, b - (first - PART.before)));
  return { a: Math.max(0, Math.round(b - length)), b: Math.round(b) };
}

// ── many of them ──

/** What an end says about the place: who leaves may just have had enough. */
const COUNTS: Record<Outcome, number> = { fail: 1, quit: 0.6, retry: 0.6, pass: 0 };
/** An end belongs to the seconds before it as well, and a bit to the next: [seconds from it, how much]. */
const AROUND = [[-3, 0.25], [-2, 0.5], [-1, 0.8], [0, 1], [1, 0.4]] as const;
/** seconds apart that are still the same place */
const SAME = 3;

/** For every second of the song how many tries end around it; the most is 1. */
export function stopHeat(tries: readonly Attempt[], seconds: number): number[] {
  const heat: number[] = Array(Math.max(0, seconds)).fill(0);
  for (const one of tries) {
    const second = Math.floor(endOf(one) / 1000);
    if (!(second in heat)) continue;
    for (const [off, much] of AROUND) if (second + off in heat) heat[second + off] += much * COUNTS[one.outcome];
  }
  const most = Math.max(...heat, 0);
  return most ? heat.map((value) => value / most) : heat;
}

/** The part of the song most tries end in, and how many of them; it takes two. */
export function stopSpot(tries: readonly Attempt[], seconds: number): { section: Section; stops: number } | null {
  const worst = stopHeat(tries, seconds).findIndex((heat) => heat > 1 - 1e-9);
  if (worst < 0) return null;
  const parts = tries.filter((one) => Math.abs(endOf(one) / 1000 - worst - 0.5) <= SAME).map(troubleSpot).filter((part) => part !== null);
  if (parts.length < 2) return null;
  const middle = (values: number[]): number => {
    const sorted = values.sort((a, b) => a - b);
    const half = (sorted.length - 1) / 2;
    return half % 1 ? Math.round((sorted[half - 0.5] + sorted[half + 0.5]) / 2) : sorted[half];
  };
  return { section: { a: middle(parts.map(({ a }) => a)), b: middle(parts.map(({ b }) => b)) }, stops: parts.length };
}

/** How many ended how, and how far the best one got (of 1). */
export function tally(tries: readonly Attempt[]): { tries: number; pass: number; fail: number; left: number; furthest: number | null } {
  const all: Record<Outcome, number> = { pass: 0, fail: 0, quit: 0, retry: 0 };
  let furthest: number | null = null;
  for (const one of tries) {
    all[one.outcome]++;
    const got = one.outcome === "pass" ? 1 : progress(one);
    if (got !== null) furthest = Math.max(got, furthest ?? 0);
  }
  return { tries: tries.length, pass: all.pass, fail: all.fail, left: all.quit + all.retry, furthest };
}
