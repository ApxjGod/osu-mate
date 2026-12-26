/* osu-standard.ts: skills in osu!standard, the player's own and somebody else's. src-tauri/src/osu_skills.rs works them
 * out of the passes that are sent there; here each is put together with the plays that show it. */
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import type { ComparedPlayer, CompareProgress } from "./compare";
import { loadHistory } from "./history";
import type { Play } from "./types";

/** A pass, with what's needed to say how good it was. */
export interface OsuStandardPlay {
  /** the difficulty's id in the library */
  map: string;
  mods: string[];
  rate?: number;
  stable?: boolean;
  /** by osu!lazer's names */
  hits: Record<string, number>;
  /** of 1 */
  acc: number;
  /** unix ms */
  date: number;
}

export interface OsuSkill {
  id: string;
  label: string;
  group: string;
  description: string;
  /** there's no highest one; 0 if nothing shows it */
  value: number;
  /** of 1 */
  confidence: number;
  /** `play` is its place in the plays that were sent */
  evidence: { play: number; worth: number }[];
}
/** After a day: overall, then each skill. */
export interface OsuTrendPoint {
  date: number;
  values: number[];
}
export interface OsuStandardSummary {
  scoreCount: number;
  analyzedBeatmapCount: number;
  metadataOnlyCount: number;
  failedDifficultyCount: number;
  method: string;
  engine: string;
  /** what they usually play, and the most */
  comfortStars: number;
  peakStars: number;
  preferredAr: [number, number];
  typicalLength: number;
}
export interface OsuStandardResult {
  skills: OsuSkill[];
  overall: number;
  trend: OsuTrendPoint[];
  summary: OsuStandardSummary;
}

/** A skill with the plays that show it. */
export interface OsuSkillWithPlays extends Omit<OsuSkill, "evidence"> {
  best: { play: Play; worth: number }[];
}
export interface ComputedOsuStandard extends Omit<OsuStandardResult, "skills"> {
  skills: OsuSkillWithPlays[];
}

export async function computeOsuStandard(): Promise<ComputedOsuStandard> {
  const { plays } = await loadHistory();
  const passes = plays.filter(({ mode, map, failed }) => mode === 0 && map && !failed);
  const { skills, ...rest } = await api.osuStandard(passes.map(({ map, mods = [], rate, stable = false, hits = {}, acc, date }) => ({ map: map!, mods, rate, stable, hits, acc, date })));
  return {
    ...rest,
    skills: skills.map(({ evidence, ...skill }) => ({ ...skill, best: evidence.flatMap(({ play, worth }) => (passes[play] ? [{ play: passes[play], worth }] : [])) })),
  };
}

// ── somebody else ──

/** One of their plays. `library`: the same map in the player's own. */
export interface ComparedOsuPlay {
  beatmapId: number;
  setId?: number;
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  version: string;
  mods: string[];
  /** of 1 */
  acc: number;
  date: number;
  library?: string;
}
export interface OsuStandardComparison {
  player: ComparedPlayer;
  skills: OsuSkill[];
  overall: number;
  plays: ComparedOsuPlay[];
}

export async function compareOsuStandard(name: string, tell: (progress: CompareProgress) => void): Promise<OsuStandardComparison> {
  const stop = await listen<CompareProgress>("compare-progress", ({ payload }) => tell(payload));
  return api.compareOsuStandard(name.trim()).finally(stop);
}
