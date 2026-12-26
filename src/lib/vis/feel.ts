/* feel.ts: what a play in osu! feels like. tosu tells how it goes a few times a second; out of that come the
 * moments something can answer to (a miss, a lost combo, a full combo…) and moods that come and go. */
import { NEAR_START, STATE, StartHold, type TosuNow } from "../tosu";

export type FeelEvent =
  /** the song really begins; `retry` if it does so again */
  | { kind: "start"; retry: boolean }
  | { kind: "miss"; n: number; combo: number }
  /** `size`: how much it hurts, 0 to 1 */
  | { kind: "break"; lost: number; size: number }
  | { kind: "milestone"; combo: number; big: boolean }
  | { kind: "fc" | "pass"; rank: string; accuracy: number; combo: number }
  | { kind: "fail"; progress: number | null };

interface Outcome {
  kind: "fc" | "pass" | "fail";
  rank: string;
  /** 0 to 1 */
  accuracy: number;
  combo: number;
  /** how far into the map, 0 to 1, if that's known */
  progress: number | null;
}

export interface FeelEnd extends Outcome {
  /** seconds ago */
  t: number;
  /** 1, then down to 0 after osu! went on */
  k: number;
}

/** Moods, all 0 to 1. */
interface Moods {
  /** the combo grows */
  energy: number;
  /** a combo was just lost */
  grief: number;
  /** little health is left */
  danger: number;
  /** the last note is over and nothing was missed */
  breath: number;
  /** a break in the map */
  rest: number;
}

export interface FeelFrame extends Moods {
  phase: "hold" | "play" | "end" | "idle";
  mode: number;
  combo: number;
  maxCombo: number;
  misses: number;
  /** 0 to 1 */
  accuracy: number;
  pp: number | null;
  rank: string;
  /** 0 to 1, if it's known */
  health: number | null;
  /** seconds since then */
  sinceMiss: number;
  sinceBreak: number;
  breakSize: number;
  end: FeelEnd | null;
  /** what happened since the last frame */
  events: FeelEvent[];
}

const TAIKO = 1;
/** seconds until nobody wants to hear of it any more */
const STALE: Record<FeelEvent["kind"], number> = { miss: 0.5, milestone: 0.5, start: 2.5, break: 2.5, fc: 2.5, pass: 2.5, fail: 2.5 };
/** losing less than this is only a miss */
const COMBO_WORTH = 20;
/** ms: osu!'s clock going back this far is a restart, and a note this long gone can't be hit any more */
const WENT_BACK = 1000;
const NOTE_GONE = 200;
/** seconds a lost combo hurts in full */
const HURTS = 0.35;

/** The next combo to celebrate. */
export const nextMilestone = (combo: number): number => [100, 250, 500, 750].find((goal) => goal > combo) ?? (Math.floor(combo / 500) + 1) * 500;

/** How much a lost combo hurts: 20 some, 100 a good deal, over 1000 couldn't be worse. */
export const breakSize = (lost: number): number => Math.max(0, Math.min(1, Math.log10(Math.max(lost, 1)) / 3.1));

/** What a combo does for the mood. A third of the map's gets one most of the way, and 600 always do. */
export function comboEnergy(combo: number, whole: number | null): number {
  const plenty = Math.max(80, Math.min(600, 0.3 * (whole ?? 1000)));
  return -Math.expm1((-1.6 * Math.max(combo, 0)) / plenty);
}

/** 0 at `none` and 1 at `full`, softly. */
function soften(value: number, none: number, full: number): number {
  const x = Math.max(0, Math.min(1, (value - none) / (full - none)));
  return x ** 2 * (3 - 2 * x);
}

function progress({ firstObject, lastObject, live }: TosuNow): number | null {
  const from = firstObject ?? 0;
  return lastObject && lastObject > Math.max(0, from) ? Math.max(0, Math.min(1, (live - from) / (lastObject - from))) : null;
}

/** One try at a map. */
class Try {
  combo = 0;
  misses = 0;
  hits = 0;
  clean = true;
  failed = false;
  missedAt = -Infinity;
  brokeAt = -Infinity;
  broke = 0;
  goal: number;

  constructor(
    public now: TosuNow,
    readonly retry: boolean,
  ) {
    this.goal = nextMilestone(now.play.combo);
  }

  /** The song starts to move: what's there already isn't news. */
  join({ play }: TosuNow): void {
    this.combo = play.combo;
    this.misses = play.misses;
    this.goal = nextMilestone(play.combo);
  }

  /** Did it start over? */
  over({ live, play }: TosuNow): boolean {
    return (play.hits <= 1 && play.hits < this.hits) || (live < NEAR_START && live < this.now.live - WENT_BACK);
  }

  /** Takes in what tosu says, and what's news about it. */
  *follow(now: TosuNow, at: number): Generator<FeelEvent> {
    const { play } = now;
    this.now = now;
    this.hits = Math.max(this.hits, play.hits);
    if (this.failed) return;
    if (play.failed) {
      this.failed = true;
      yield { kind: "fail", progress: progress(now) };
      return;
    }
    const missed = play.misses - this.misses;
    if (missed > 0) {
      this.missedAt = at;
      yield { kind: "miss", n: missed, combo: this.combo };
    }
    const lost = play.combo < this.combo ? this.combo : 0;
    if (lost) this.goal = nextMilestone(play.combo);
    if (lost >= COMBO_WORTH) {
      this.brokeAt = at;
      this.broke = breakSize(lost);
      yield { kind: "break", lost, size: this.broke };
    }
    for (; play.combo >= this.goal; this.goal = nextMilestone(this.goal)) yield { kind: "milestone", combo: this.goal, big: this.goal >= 500 };
    this.clean &&= missed <= 0 && !lost && play.breaks <= 0;
    this.misses = play.misses;
    this.combo = play.combo;
  }

  /** Every note is over and none was missed. */
  get through(): boolean {
    const { lastObject, live } = this.now;
    return this.clean && !this.failed && !!lastObject && lastObject > 0 && live >= lastObject + NOTE_GONE;
  }

  outcome(kind: Outcome["kind"], results: TosuNow["results"] = null): Outcome {
    const { play } = this.now;
    return {
      kind,
      rank: results?.rank || play.rank,
      accuracy: (results ?? play).accuracy / 100,
      combo: results?.maxCombo || play.maxCombo,
      progress: kind === "fail" ? progress(this.now) : 1,
    };
  }
}

/** seconds each mood takes to come and to go */
const PACE: Record<keyof Moods, [comes: number, goes: number]> = { energy: [1.1, 0.3], grief: [0.01, 1.4], danger: [0.35, 0.8], breath: [0.45, 0.2], rest: [0.8, 0.8] };

export class Feel {
  private phase: FeelFrame["phase"] = "idle";
  private readonly loading = new StartHold();
  private before: TosuNow | null = null;
  private current: Try | null = null;
  private ended: (Outcome & { at: number; left: number }) | null = null;
  private readonly moods: Moods = { energy: 0, grief: 0, danger: 0, breath: 0, rest: 0 };
  private news: { event: FeelEvent; at: number }[] = [];

  /** Tells it what tosu says. `at` is in seconds, on the same clock as for `frame`. */
  feed(now: TosuNow, at: number): void {
    const before = this.before;
    this.before = now;
    if (now.state !== STATE.play) return this.away(now, before, at);
    const { current } = this;
    const on = this.phase === "hold" || this.phase === "play";
    if (!current || !on || before?.state !== STATE.play || current.now.md5 !== now.md5) return this.begin(now, before?.md5 === now.md5 ? before.live : null, at);
    if (this.phase === "hold") return this.wait(current, now, at);
    if (current.over(now)) return this.begin(now, current.now.live, at, true);
    for (const event of current.follow(now, at)) {
      this.tell(event, at);
      if (event.kind === "break") this.moods.grief = Math.max(this.moods.grief, event.size);
      if (event.kind === "fail") this.end(current.outcome("fail"), at);
    }
  }

  /** tosu is gone. */
  stop(): void {
    this.before = null;
    this.phase = "idle";
  }

  private begin(now: TosuNow, before: number | null, at: number, retry = false): void {
    this.current = new Try(now, retry);
    this.ended = null;
    this.phase = "hold";
    this.loading.begin(now.live, before, at * 1000);
  }

  private wait(current: Try, now: TosuNow, at: number): void {
    this.loading.update(now.live, at * 1000);
    current.now = now;
    if (this.loading.on) return;
    this.phase = "play";
    current.join(now);
    this.tell({ kind: "start", retry: current.retry }, at);
  }

  private away(now: TosuNow, before: TosuNow | null, at: number): void {
    const { current } = this;
    const results = now.state === STATE.resultScreen;
    if (results && current && !current.failed && this.phase === "play" && before?.state === STATE.play) {
      const whole = current.clean && now.play.misses === 0 && now.play.breaks === 0;
      const { kind, rank, accuracy, combo } = this.end(current.outcome(whole ? "fc" : "pass", now.results), at);
      this.tell({ kind: kind as "fc" | "pass", rank, accuracy, combo }, at);
      this.phase = "end";
    } else if (!results || this.phase !== "end") this.phase = "idle";
  }

  private end(outcome: Outcome, at: number): Outcome {
    this.ended = { ...outcome, at, left: 1 };
    return outcome;
  }

  private tell(event: FeelEvent, at: number): void {
    this.news = [...this.news.slice(-63), { event, at }];
  }

  /** The play now, `dt` seconds after the last frame; null when there's nothing to feel. */
  frame(dt: number, at: number): FeelFrame | null {
    const { current, moods } = this;
    const playing = this.phase === "play" && !!current && !current.failed;
    const { play, mode = 0, inBreak = false, mapCombo = null } = current?.now ?? {};
    const health = play?.health == null ? null : play.health / 100;

    const goals: Moods = {
      energy: playing ? comboEnergy(current.combo, mapCombo) : this.phase === "end" ? moods.energy : 0,
      grief: current && at - current.brokeAt <= HURTS ? moods.grief : 0,
      // osu!taiko's bar starts empty and fills up, so it says nothing
      danger: playing && health !== null && mode !== TAIKO ? soften(health, 0.5, 0.15) : 0,
      breath: playing && current.through ? 1 : 0,
      rest: playing && inBreak ? 1 : 0,
    };
    for (const mood of Object.keys(goals) as (keyof Moods)[]) {
      const [comes, goes] = PACE[mood];
      // the lights don't go out at once when it's a fail
      const time = goals[mood] > moods[mood] ? comes : mood === "energy" && current?.failed ? 1 : goes;
      moods[mood] = goals[mood] + (moods[mood] - goals[mood]) * Math.exp(-dt / time);
    }
    if (this.ended && this.phase === "idle" && (this.ended.left -= dt / 0.8) <= 0) this.ended = null;

    const events = this.news.filter((news) => at - news.at <= STALE[news.event.kind]).map(({ event }) => event);
    this.news = [];
    if (this.phase === "idle" && !this.ended && !events.length && Object.values(moods).every((mood) => mood < 0.003)) return null;

    let end: FeelEnd | null = null;
    if (this.ended) {
      const { at: from, left, ...outcome } = this.ended;
      end = { ...outcome, t: at - from, k: left };
    }
    return {
      ...moods,
      phase: this.phase,
      mode,
      combo: current?.combo ?? 0,
      maxCombo: play?.maxCombo ?? 0,
      misses: current?.misses ?? 0,
      accuracy: (play?.accuracy ?? 100) / 100,
      pp: play?.pp ?? null,
      rank: play?.rank ?? "",
      health,
      sinceMiss: at - (current?.missedAt ?? -Infinity),
      sinceBreak: at - (current?.brokeAt ?? -Infinity),
      breakSize: current?.broke ?? 0,
      end,
      events,
    };
  }
}
