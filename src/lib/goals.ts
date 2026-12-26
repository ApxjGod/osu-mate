/* goals.ts: what the player wants to reach, and how far it is. A goal is one of: a skill in osu!mania (skills/) or in
 * osu!standard (osu-standard.ts), an accuracy on a map, or pp or a rank. goals-store.ts has the player's own. */
import { fixed, num, pct } from "./format";
import { t } from "./i18n";
import { bestPerChart, changesChart, type LeftOut, type MapIndex, rateOf, SKILL_LABEL, skills, type SkillSheet } from "./skills";
import type { History, MapRow, MsdSkill, Play } from "./types";

export const RULESET_LABEL = { osu: "osu!", taiko: "osu!taiko", fruits: "osu!catch", mania: "osu!mania" };
export type Ruleset = keyof typeof RULESET_LABEL;
export const RULESETS = Object.keys(RULESET_LABEL) as Ruleset[];
export type GoalSkill = MsdSkill | "overall";

/** How the skills in osu!standard are measured now. A goal from before that is a number of something else. */
export const STD_SKILL_CURVE_SCALE = "map-reference-halfstar-v1";
type OldScale = "pattern-demand-v1" | "pattern-demand-x5-v2" | "pattern-curve-136083-v3" | "pattern-reading-ratios-v4";

export type GoalSpec =
  | { kind: "skill"; keys: number; skillset: GoalSkill; target: number }
  | { kind: "osu-skill"; skillset: string; label: string; target: number; scale?: OldScale | typeof STD_SKILL_CURVE_SCALE }
  | { kind: "profile"; ruleset: Ruleset; metric: "pp" | "rank"; target: number }
  /** so much accuracy (of 1) at this rate or a faster one; with the names, as the map can be deleted */
  | { kind: "chart"; map: string; beatmapId?: number; title: string; version: string; acc: number; rate: number };

export type Goal = GoalSpec & {
  id: string;
  /** unix ms */
  created: number;
  done?: number;
  /** what it was then */
  start: number | null;
};

const isRank = (goal: GoalSpec): boolean => goal.kind === "profile" && goal.metric === "rank";
const targetOf = (goal: GoalSpec): number => (goal.kind === "chart" ? goal.acc : goal.target);

/** Kept, but not shown: it can't be measured any more. The oldest were for a pattern instead of a skillset. */
export const isRetired = (goal: GoalSpec): boolean =>
  goal.kind === "osu-skill" ? goal.scale !== STD_SKILL_CURVE_SCALE : goal.kind === "skill" && !goal.skillset;
/** It belongs to osu!standard's skills, all others to osu!mania's. */
export const isStdGoal = (goal: GoalSpec): boolean => goal.kind === "osu-skill" || (goal.kind === "profile" && goal.ruleset === "osu");

// ── where it is now ──

/** What it's measured with. */
export interface GoalContext {
  plays: Play[];
  maps: MapRow[];
  mapIndex: MapIndex;
  stats: History["stats"];
  skillsFor(keys: number): SkillSheet;
}
export function goalContext({ plays, stats }: Pick<History, "plays" | "stats">, maps: MapRow[], mapIndex: MapIndex, leftOut?: LeftOut): GoalContext {
  const sheets = new Map<number, SkillSheet>();
  return {
    plays, maps, mapIndex, stats,
    skillsFor(keys) {
      const sheet = sheets.get(keys) ?? skills(bestPerChart(plays, mapIndex, maps, keys, { leftOut }));
      sheets.set(keys, sheet);
      return sheet;
    },
  };
}

export const skillIn = ({ overall, skills: list }: SkillSheet, wanted: GoalSkill): number | null =>
  wanted === "overall" ? overall : list.find(({ skillset }) => skillset === wanted)?.value ?? null;

/** The best accuracy on a map; null without a pass that counts. Another map with the same id at osu! is the same. */
export function bestAcc(plays: Play[], { map, beatmapId, rate }: Pick<Extract<GoalSpec, { kind: "chart" }>, "map" | "beatmapId" | "rate">): number | null {
  const passes = plays.filter((play) =>
    (play.map === map || (beatmapId !== undefined && play.beatmapId === beatmapId)) && !play.failed && !changesChart(play) && rateOf(play) > rate - 1e-6);
  return passes.length ? Math.max(...passes.map(({ acc }) => acc)) : null;
}

/** Null if there's nothing to say yet. What osu!standard's skills are is only known where they're shown. */
export function goalNow(goal: GoalSpec, context: GoalContext): number | null {
  if (goal.kind === "skill") return skillIn(context.skillsFor(goal.keys), goal.skillset);
  if (goal.kind === "chart") return bestAcc(context.plays, goal);
  // 0 is osu!'s way to say there's none
  return goal.kind === "profile" ? context.stats[goal.ruleset]?.[goal.metric] || null : null;
}

export function isReached(goal: GoalSpec, now: number | null): boolean {
  if (now === null) return false;
  return isRank(goal) ? now <= targetOf(goal) : now > targetOf(goal) - 1e-9;
}

/** Of 1. From where it was when the goal was set; for pp and ranks from a bit below the target, or one that was
 * set close to it would look as if there was nothing yet. */
export function progress(goal: Goal, now: number | null): number {
  if (now === null || goal.done) return goal.done ? 1 : 0;
  if (isReached(goal, now)) return 1;
  const target = targetOf(goal);
  if (isRank(goal)) {
    // from 20,000 to 10,000 it's as far as from 2,000 to 1,000, and it begins at twice the rank
    return share(Math.log2((target * 2) / now));
  }
  const below = goal.kind === "chart" ? target - 0.1 : target * 0.8;
  const start = (goal.kind === "profile" ? null : goal.start) ?? Math.max(0, below);
  return start < target ? share((now - start) / (target - start)) : 0;
}
const share = (value: number): number => Math.min(1, Math.max(0, value));

/** A target for a new goal: one step more than it is. */
export function suggestTarget(what: "skill" | "osu-skill" | "chart" | "pp" | "rank", now: number | null): number {
  /** the next one that can be divided by `step` */
  const up = (value: number, parts: number): number => Math.ceil(value * parts) / parts;
  switch (what) {
    case "skill": return now === null ? 15 : up(now + 0.5, 2);
    case "osu-skill": return now === null ? 5 : up(now + Math.max(0.5, now / 20), 100);
    case "chart": return now === null || now < 0.955 ? 0.96 : Math.min(1, up(now + 0.005, 200));
    case "pp": return now === null ? 1000 : up(now + 50, 0.01);
    case "rank": return now === null ? 100_000 : roundRank(now * 0.8);
  }
}
/** 12,345 is 12,000 */
function roundRank(rank: number): number {
  const digits = Math.floor(Math.log10(Math.max(1, rank)));
  const step = 10 ** Math.max(0, digits - 1);
  return Math.max(1, Math.floor(rank / step) * step);
}

// ── in words ──

export const skillName = (skillset: GoalSkill): string => (skillset === "overall" ? "Overall" : SKILL_LABEL[skillset]);

export function goalTitle(goal: GoalSpec): string {
  switch (goal.kind) {
    case "skill": return `${skillName(goal.skillset)} ${goal.keys}K`;
    case "osu-skill": return `${goal.label} · osu!standard`;
    case "chart": return `${goal.title} [${goal.version}]`;
    case "profile": {
      const ruleset = RULESET_LABEL[goal.ruleset];
      return isRank(goal) ? t("{ruleset} rank", { ruleset }) : `${ruleset} pp`;
    }
  }
}
/** A number as it's written for this goal: "25.00", "96.00%", "1,500pp" or "#10,000". */
export function goalValue(goal: GoalSpec, value: number): string {
  if (goal.kind === "chart") return pct(value);
  if (goal.kind !== "profile") return fixed(value, 2);
  return isRank(goal) ? `#${num(Math.round(value))}` : `${num(Math.round(value))}pp`;
}
export function goalTarget(goal: GoalSpec): string {
  const target = goalValue(goal, targetOf(goal));
  return goal.kind === "chart" && goal.rate !== 1 ? t("{acc} at {rate}× or faster", { acc: target, rate: fixed(goal.rate, 2) }) : target;
}
