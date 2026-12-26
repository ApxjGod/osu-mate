/* charts.ts: difficulties' charts, and what they're worth at other speeds. What was asked for once is kept
 * for a while. */
import { api } from "./api";
import { t } from "./i18n";
import { chartModsKey, type ChartMods } from "./mods";
import type { ChartData, DanRating, Msd, MsdSkill, PatternName } from "./types";
import { firstOut } from "../ui/keep";

/** Answers by what was asked, but no errors: those are worth another try. */
class Asked<T> {
  private readonly answers = new Map<string, Promise<T>>();

  constructor(private readonly most: number) {}

  get(key: string, ask: () => Promise<T>): Promise<T> {
    return firstOut(this.answers, key, this.most, () => {
      const answer = ask();
      answer.catch(() => this.answers.get(key) === answer && this.answers.delete(key));
      return answer;
    });
  }
}

const charts = new Asked<ChartData>(24);
const dans = new Asked<DanRating | null>(200);
const msds = new Asked<Msd | null>(200);

/** `mods`: those that make another chart of it, such as Mirror. */
export function loadChart(mapId: string, mods?: ChartMods): Promise<ChartData> {
  const changed = mods && chartModsKey(mods);
  return charts.get(`${mapId}+${changed ?? ""}`, () => api.getChart(mapId, changed ? mods : undefined));
}

const normalSpeed = (rate: number): boolean => Math.abs(rate - 1) < 0.001;

/** Its dan at a speed. */
export async function danAt(mapId: string, chart: ChartData, rate: number): Promise<DanRating | null> {
  return normalSpeed(rate) ? (chart.dan ?? null) : dans.get(`${mapId}@${rate.toFixed(2)}`, () => api.getDan(mapId, rate));
}

/** Its MSD, Etterna's difficulty, at a speed. */
export async function msdAt(mapId: string, chart: ChartData, rate: number): Promise<Msd | null> {
  return normalSpeed(rate) ? (chart.msd ?? null) : msds.get(`${mapId}@${rate.toFixed(2)}`, () => api.getMsd(mapId, rate));
}

// ── names ────────────────────────────────────────────────────────────────────

export const MSD_SKILLS = {
  stream: "Stream",
  jumpstream: "Jumpstream",
  handstream: "Handstream",
  stamina: "Stamina",
  jackspeed: "Jackspeed",
  chordjack: "Chordjack",
  technical: "Technical",
} as const satisfies Record<MsdSkill, string>;

/** What makes it hard most of all. */
export function topSkill(msd: Msd): MsdSkill {
  const skills = Object.keys(MSD_SKILLS) as MsdSkill[];
  return skills.reduce((top, skill) => (msd[skill] > msd[top] ? skill : top));
}

export const PATTERNS: Record<PatternName, { label: string; hint: string }> = {
  stream: { label: "Stream", hint: t("Single notes in quick succession") },
  jumpstream: { label: "Jumpstream", hint: t("Streams with two-note chords mixed in") },
  handstream: { label: "Handstream", hint: t("Streams where three or more notes come at once") },
  chordjack: { label: "Chordjack", hint: t("Chords one after the other in the same columns") },
  jacks: { label: "Jacks", hint: t("The same column hit repeatedly") },
  ln: { label: t("Long notes"), hint: t("Long notes held for most of the time") },
};
