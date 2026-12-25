/* standing.ts — what changed since osu!mate last looked: a rank that slipped, pp or a top play that
 * went, and new top plays (which can go to a Discord channel). */
import type { Kept } from "./kept";
import type { Play } from "./types";

export type Standing = Kept["standing"][string];
export interface Change {
  /** ranks lost, when it's worth a word */
  rank?: { from: number; to: number };
  pp?: { from: number; to: number };
  /** difficulties that were among the best 50 and aren't in the top 100 any more */
  lost: number[];
  /** plays new in the top 100 since then */
  fresh: Play[];
}

const topOf = (plays: readonly Play[], mode: number): Play[] =>
  plays.filter((p) => p.mode === mode && p.top !== undefined && p.beatmapId !== undefined).sort((a, b) => a.top! - b.top!);

export const standingOf = (plays: readonly Play[], mode: number, stats: { rank?: number | null; pp?: number | null } | undefined, now: number): Standing => ({
  rank: stats?.rank ?? null,
  pp: stats?.pp ?? null,
  top: topOf(plays, mode).map((p) => p.beatmapId!),
  at: now,
});

export function changes(before: Standing, now: Standing, plays: readonly Play[], mode: number): Change {
  const have = new Set(now.top);
  // without a list on either side there's nothing to compare
  const comparable = before.top.length > 0 && now.top.length > 0;
  const out: Change = {
    lost: comparable && now.top.length >= before.top.length ? before.top.slice(0, 50).filter((id) => !have.has(id)) : [],
    fresh: comparable ? topOf(plays, mode).filter((p) => p.date > before.at) : [],
  };
  if (before.rank && now.rank && now.rank - before.rank >= Math.max(1, before.rank * 0.01)) out.rank = { from: before.rank, to: now.rank };
  if (before.pp && now.pp && before.pp - now.pp >= 1) out.pp = { from: before.pp, to: now.pp };
  return out;
}
