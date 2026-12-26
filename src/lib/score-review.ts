/* score-review.ts: a play looked at once it's over. Its replay is judged as osu! does it (replay.ts and those of the
 * other rulesets), and here it's worked out where the accuracy was lost, and whether the hits were early or late.
 * Every judgement below the best loses the part of it that's missing; all of them together make 1. */
import { CatchReplay } from "./catch-replay";
import { OsuReplay } from "./osu-replay";
import { type Judged, type Judgement, ManiaReplay, maniaWindows, MISS, playedNotes, playedOd } from "./replay";
import { TaikoReplay } from "./taiko-replay";
import type { ChartData } from "./types";
import { CatchChart } from "../ui/catch/chart";
import { OsuChart } from "../ui/osu/chart";

const OSU = 0, TAIKO = 1, CATCH = 2, MANIA = 3;

/** What each judgement is worth, from the best to a miss. */
const WORTH: Record<number, number[]> = {
  [OSU]: [1, 1, 1, 1 / 3, 1 / 6, 0],
  [TAIKO]: [1, 1, 1, 1 / 2, 1, 0],
  [CATCH]: [1, 1, 1, 1, 1, 0],
  [MANIA]: [305, 300, 200, 100, 50, 0].map((points) => points / 305),
};

/** A part of the song in which much was lost. Times are ms in the song. */
export interface LossStretch {
  start: number;
  end: number;
  loss: number;
  misses: number;
  /** below the best, but no miss */
  slips: number;
  /** in osu!mania */
  pattern: string | null;
}
/** In ms as they really passed. */
export interface Timing {
  /** below 0 is early */
  mean: number;
  /** ten times how much they differ, as osu! gives it */
  ur: number;
  early: number;
  late: number;
}
export interface Review {
  replay: Judged;
  accuracy: number;
  /** of each judgement */
  counts: number[];
  misses: number[];
  /** in each second of the song */
  loss: number[];
  /** the worst first */
  stretches: LossStretch[];
  timing: Timing | null;
}

/** `chart` has the mods that change it already. Null if a replay of it can't be judged. */
export function judge(chart: ChartData, od: number, mods: string[], rate: number, frames: number[]): Judged | null {
  const { mode, keys, notes, taiko } = chart;
  if (mode === MANIA && keys) return new ManiaReplay(playedNotes(notes, mods), keys, frames, maniaWindows(od, mods, rate));
  if (mode === OSU && chart.osu) return new OsuReplay(new OsuChart(chart), frames, playedOd(od, mods), rate);
  if (mode === TAIKO && taiko) return new TaikoReplay(taiko, frames, playedOd(od, mods), mods);
  return mode === CATCH && chart.catch ? new CatchReplay(new CatchChart(chart), frames) : null;
}

export function review(chart: ChartData, replay: Judged, rate: number): Review {
  const judgements = replay.judgements as readonly Judgement[];
  const { counts, accuracy } = replay.stats(Infinity);
  const worth = WORTH[chart.mode] ?? WORTH[MANIA];
  const seconds = Math.max(1, Math.ceil(chart.analysis.end / 1000 + 1));
  const [loss, missed, slipped] = [0, 1, 2].map(() => Array<number>(seconds).fill(0));
  for (const { time, result } of judgements) {
    const second = Math.max(0, Math.min(seconds - 1, Math.floor(time / 1000)));
    const lost = 1 - (worth[result] ?? 1);
    loss[second] += lost / judgements.length;
    if (result === MISS) missed[second]++;
    else if (lost) slipped[second]++;
  }
  return {
    replay, counts, accuracy, loss,
    misses: judgements.filter(({ result }) => result === MISS).map(({ time }) => time),
    stretches: stretches(chart, loss, missed, slipped),
    timing: timing(judgements, rate),
  };
}

// ── where it was lost ──

/** seconds a part can be long */
const LONG = 4;
/** what it has to lose: so many times what it would if it was the same everywhere, and at least this */
const TIMES = 2.5;
const LEAST = 0.001;

const total = (values: readonly number[], from = 0, to = values.length): number => values.slice(from, to).reduce((sum, value) => sum + value, 0);

/** The worst parts, which don't overlap. All lists are by the second. */
export function stretches(chart: ChartData, loss: number[], missed: number[], slipped: number[], most = 3): LossStretch[] {
  const intro = Math.max(0, Math.ceil(chart.analysis.start / 1000 - 1));
  const usual = (total(loss) / Math.max(1, loss.length - intro)) * LONG;
  const left = [...loss];
  const found: LossStretch[] = [];
  while (found.length < most) {
    let worst = { at: 0, sum: 0 };
    for (let at = 0; at < left.length; at++) {
      // the seconds of another part are NaN, and so is a sum with them
      const sum = total(left, at, at + LONG);
      if (sum > worst.sum + 1e-12) worst = { at, sum };
    }
    if (worst.sum < Math.max(LEAST, usual * TIMES)) break;
    // without what's fine at its ends
    let [from, to] = [worst.at, Math.min(left.length, worst.at + LONG)];
    while (!loss[from]) from++;
    while (!loss[to - 1]) to--;
    // the next one shouldn't end right where this begins
    left.fill(NaN, Math.max(0, from - LONG + 1), to);
    const [start, end] = [from * 1000, to * 1000];
    found.push({ start, end, loss: worst.sum, misses: total(missed, from, to), slips: total(slipped, from, to), pattern: patternAt(chart, start, end) });
  }
  return found;
}

/** What's most in a part of an osu!mania chart. */
export function patternAt({ report, analysis }: ChartData, start: number, end: number): string | null {
  const { seconds, labels } = report ?? {};
  const first = (labels && seconds && report?.start) ?? analysis.start;
  const at = (second: number): string | null | undefined => (labels && seconds ? labels[seconds[second] ?? -1] : analysis.windows?.[second]);
  const count = new Map<string, number>();
  for (let time = start; time < end; time += 1000) {
    const pattern = at(Math.floor((time - first) / 1000));
    if (pattern) count.set(pattern, (count.get(pattern) ?? 0) + 1);
  }
  return [...count].reduce<[string | null, number]>((best, one) => (one[1] > best[1] ? one : best), [null, 0])[0];
}

// ── how it was hit ──

/** Null with fewer than ten hits. Where a long note is let go doesn't count. */
export function timing(judgements: readonly Judgement[], rate: number): Timing | null {
  const offs = judgements.filter(({ tail, result, offset }) => !tail && result !== MISS && Number.isFinite(offset)).map(({ offset }) => offset / rate);
  if (offs.length < 10) return null;
  const mean = total(offs) / offs.length;
  const variance = total(offs.map((off) => (off - mean) ** 2)) / offs.length;
  return { mean, ur: 10 * Math.sqrt(variance), early: offs.filter((off) => off < 0).length, late: offs.filter((off) => off > 0).length };
}

/** The speed to try next in osu!mania: faster if it was almost perfect, slower if it was too hard. */
export function rateHint(mode: number, accuracy: number, rate: number): number | null {
  const step = mode !== MANIA ? 0 : accuracy >= 0.985 && rate < 2 ? 2 : accuracy < 0.93 && rate > 0.5 ? -2 : 0;
  return step ? Math.round(rate * 20 + step) / 20 : null;
}
