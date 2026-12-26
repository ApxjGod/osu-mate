/* live.ts: the plays of today, one after another: where a session begins and how it went. */
import { fixed } from "./format";
import type { LivePlay } from "./types";

/** ms without a play after which it's another session */
export const SESSION_GAP = 3_600_000;

/** When the session that's on began. The plays come newest first; if the last one is long ago, it begins now. */
export function sessionStart(plays: readonly Pick<LivePlay, "date">[], now = Date.now()): number {
  let start = now;
  for (const { date } of plays) {
    if (start - date >= SESSION_GAP) break;
    start = date;
  }
  return start;
}

export interface Session {
  plays: number;
  /** ms played */
  time: number;
  /** the average */
  accuracy: number | null;
  /** how many were the best on their map */
  bests: number;
}

/** Better than all there were on the difficulty before. */
export const isBest = ({ accuracy, bestBefore }: LivePlay): boolean => bestBefore === null || accuracy - bestBefore > 1e-9;

export function summary(plays: readonly LivePlay[]): Session {
  const sum = (of: (play: LivePlay) => number): number => plays.reduce((all, play) => all + of(play), 0);
  return {
    plays: plays.length,
    time: sum(({ length, rate }) => (length ?? 0) / (rate ?? 1)),
    accuracy: plays.length ? sum((play) => play.accuracy) / plays.length : null,
    bests: plays.filter(isBest).length,
  };
}

const SPEEDS: Record<string, number> = { DT: 1.5, NC: 1.5, HT: 0.75, DC: 0.75 };
/** "HD DT 1.20×": a speed is only named when it isn't the mod's own. Classic is on every score from osu!stable, so it says nothing. */
export function playMods({ mods, rate }: Pick<LivePlay, "mods" | "rate">): string {
  const words = mods.filter((mod) => mod !== "CL").map((mod) => {
    const usual = SPEEDS[mod];
    return usual && rate !== null && Math.abs(rate - usual) > 1e-6 ? `${mod} ${fixed(rate, 2)}×` : mod;
  });
  return words.join(" ");
}

const RANKS = ["D", "C", "B", "A", "S", "SH", "X", "XH"];
/** The library's number for a rank; -1 is a fail. */
export const rankNumber = (rank: string | null | undefined): number => RANKS.indexOf(rank ?? "");
