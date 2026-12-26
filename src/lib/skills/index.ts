/* skills: how good somebody is at osu!mania, measured as Etterna does it. Each pass is worth something in seven
 * skillsets (its SSR, from MinaCalc for the chart, the rate and how well it was played: src-tauri/src/msd.rs
 * and wife.rs). A skill is all of those blended (blend.ts). practice.ts finds what to play for one.
 *
 * What counts are passes with 4 to 7 keys on maps in the library, each number of keys by itself, of a chart
 * the two best rates. Not: with mods that make it another chart; what the player leaves out (`LeftOut`); and
 * what MinaCalc can't rate, as nobody can play it as it's written (src-tauri/src/vibro.rs). */
import type { MapRow, MsdSkill, Play } from "../types";
import { aggregate, overallOf, SKILLSET_FACTOR } from "./blend";

export { aggregate } from "./blend";
export * from "./practice";

/** With their names in Etterna, in the order they have in an SSR (where overall is before them). */
export const SKILL_LABEL: Record<MsdSkill, string> = {
  stream: "Stream", jumpstream: "Jumpstream", handstream: "Handstream", stamina: "Stamina",
  jackspeed: "Jackspeed", chordjack: "Chordjack", technical: "Technical",
};
export const SKILLSETS = Object.keys(SKILL_LABEL) as MsdSkill[];

/** Where a difficulty is among some maps. */
export type MapIndex = (id: string | undefined) => number | undefined;

const MANIA = 3;
/** plays it takes until the skills say something */
export const FEW_PLAYS = 25;
/** the best ones shown of a skillset */
export const TOP = 10;
/** rates of one chart that count */
export const PER_CHART = 2;
/** worth so much more than the skill, a play was probably rated too high; the best are up to about 1.09 */
export const OVERRATED = 1.12;
const OTHER_CHART = new Set("HO IN NR RD EZ DS CO AT CN RX AP AS WU WD DA SG TP".split(" "));

// ── plays and charts ──

export const rateOf = ({ rate = 1 }: Play): number => rate;
export const keysOf = ({ cs }: MapRow): number => Math.round(cs);
export const changesChart = ({ mods = [] }: Play): boolean => mods.some((mod) => OTHER_CHART.has(mod));
/** It isn't counted because of its chart. */
export const vibroOut = ({ vibro }: Play): boolean => vibro === "vibro" || vibro === "unrateable";

/** The same for a chart at all speeds, and when it's there twice. */
export const chartKey = ({ notesKey, id }: MapRow): string => notesKey ?? id;
/** Charts by that, or by the difficulty if they were left out before there was one. */
export type LeftOut = ReadonlySet<string>;
export const isLeftOut = (map: MapRow, leftOut: LeftOut | undefined): boolean => !!leftOut && (leftOut.has(map.id) || leftOut.has(chartKey(map)));

/** A play that counts. */
export interface Counted {
  play: Play;
  map: MapRow;
  mapIdx: number;
  /** what it's worth: overall, then in each of SKILLSETS */
  ssr: number[];
  /** how well it was played, of 1 */
  wife: number;
}
/** In the `skill`th of SKILLSETS. */
export const ssrOf = ({ ssr }: Counted, skill: number): number => ssr[skill + 1] ?? 0;
/** The best play is kept for each of these. */
export const slotOf = ({ id }: MapRow, rate: number): string => `${id}@${rate.toFixed(2)}`;

function counted(play: Play, mapIndex: MapIndex, maps: MapRow[], keys: number, leftOut?: LeftOut): Counted | null {
  const { ssr, wife, mode, failed } = play;
  if (failed || mode !== MANIA || !ssr || wife === undefined || changesChart(play) || vibroOut(play)) return null;
  const mapIdx = mapIndex(play.map);
  const map = mapIdx === undefined ? null : maps[mapIdx];
  if (!map || map.mode !== MANIA || keysOf(map) !== keys || isLeftOut(map, leftOut)) return null;
  return { play, map, mapIdx: mapIdx!, ssr, wife };
}

/** All that count with so many keys, the best first. `until`: as it was then. */
export function bestPerChart(plays: Play[], mapIndex: MapIndex, maps: MapRow[], keys: number, { until = Infinity, leftOut }: { until?: number; leftOut?: LeftOut } = {}): Counted[] {
  const best = new Map<string, Counted>();
  for (const play of plays) {
    const one = play.date <= until && counted(play, mapIndex, maps, keys, leftOut);
    if (!one) continue;
    const slot = slotOf(one.map, rateOf(play));
    if (!(best.get(slot)?.ssr[0]! >= one.ssr[0])) best.set(slot, one);
  }
  const rates = new Map<string, number>();
  return [...best.values()].sort((a, b) => b.ssr[0] - a.ssr[0]).filter(({ map }) => {
    const nth = (rates.get(chartKey(map)) ?? 0) + 1;
    rates.set(chartKey(map), nth);
    return nth <= PER_CHART;
  });
}

/** The numbers of keys there are rated plays with, the most played first. */
export function keyModes(plays: Play[], mapIndex: MapIndex, maps: MapRow[]): { keys: number; plays: number }[] {
  const modes = new Map<number, number>();
  for (const { mode, ssr, map: id } of plays) {
    const map = mode === MANIA && ssr ? maps[mapIndex(id) ?? -1] : undefined;
    if (map?.mode === MANIA) modes.set(keysOf(map), (modes.get(keysOf(map)) ?? 0) + 1);
  }
  return [...modes].map(([keys, count]) => ({ keys, plays: count })).sort((a, b) => b.plays - a.plays || a.keys - b.keys);
}

/** A chart that has passes which don't count because of it. */
export interface FoundVibro {
  map: MapRow;
  mapIdx: number;
  kind: "vibro" | "unrateable";
  /** the slowest first */
  rates: number[];
  /** when the last one was */
  last: number;
}
/** The one played last first. */
export function foundVibro(plays: Play[], mapIndex: MapIndex, maps: MapRow[], keys: number): FoundVibro[] {
  const found = new Map<number, FoundVibro>();
  for (const play of plays) {
    const mapIdx = !play.failed && play.mode === MANIA && vibroOut(play) ? mapIndex(play.map) : undefined;
    if (mapIdx === undefined || keysOf(maps[mapIdx]) !== keys) continue;
    const chart = found.get(mapIdx) ?? { map: maps[mapIdx], mapIdx, kind: "unrateable", rates: [], last: 0 };
    const rate = Math.round(rateOf(play) * 100) / 100;
    found.set(mapIdx, {
      ...chart,
      kind: play.vibro === "vibro" ? "vibro" : chart.kind,
      rates: [...new Set([...chart.rates, rate])].sort((a, b) => a - b),
      last: Math.max(chart.last, play.date),
    });
  }
  return [...found.values()].sort((a, b) => b.last - a.last);
}

// ── the skills ──

export interface Skill {
  skillset: MsdSkill;
  /** null if there's no play for it */
  value: number | null;
  plays: number;
  /** plays it would be lower without */
  carrying: number;
  overrated: number;
  /** the best ones first */
  top: (Counted & { worth: number })[];
}
export interface SkillSheet {
  skills: Skill[];
  overall: number | null;
  plays: number;
}

/** With only a few plays the skill is far below them in any case. */
export const looksOverrated = (worth: number, skill: number | null, plays: number): boolean => !!skill && plays >= FEW_PLAYS && worth > OVERRATED * skill;

/** From what counts (bestPerChart). */
export function skills(charts: Counted[]): SkillSheet {
  const list = SKILLSETS.map((skillset, index): Skill => {
    const rated = charts.map((one) => ({ ...one, worth: ssrOf(one, index) })).filter(({ worth }) => worth > 0).sort((a, b) => b.worth - a.worth);
    const value = rated.length ? aggregate(rated.map(({ worth }) => worth), 0.1, SKILLSET_FACTOR, true) : null;
    const many = (does: (worth: number) => boolean): number => rated.filter(({ worth }) => does(worth)).length;
    return {
      skillset, value, plays: rated.length,
      carrying: value === null ? 0 : many((worth) => worth > value / SKILLSET_FACTOR),
      overrated: many((worth) => looksOverrated(worth, value, charts.length)),
      top: rated.slice(0, TOP),
    };
  });
  const values = list.map(({ value }) => value).filter((value) => value !== null);
  return { skills: list, overall: values.length ? overallOf(values) : null, plays: charts.length };
}

// ── how they got there ──

export interface SkillPoint {
  /** the last play of a day on which something changed, unix ms */
  date: number;
  /** overall, then each of SKILLSETS */
  values: number[];
}

/** Values with the highest first, to be put in and taken out again. */
class Falling {
  readonly values: number[] = [];
  private place(value: number): number {
    let [from, to] = [0, this.values.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if (this.values[middle] > value) from = middle + 1;
      else to = middle;
    }
    return from;
  }
  add(value: number): void {
    if (value > 0) this.values.splice(this.place(value), 0, value);
  }
  remove(value: number): void {
    if (value > 0) this.values.splice(this.place(value), 1);
  }
}

/** The skills after each day that changed them, the first day first: what `skills` would have said then. */
export function skillHistory(plays: Play[], mapIndex: MapIndex, maps: MapRow[], keys: number, leftOut?: LeftOut): SkillPoint[] {
  const all = plays.map((play) => counted(play, mapIndex, maps, keys, leftOut)).filter((one) => one !== null).sort((a, b) => a.play.date - b.play.date);
  /** of each chart the best SSR at each rate, and those of them that count */
  const charts = new Map<string, { rates: Map<string, number[]>; count: number[][] }>();
  const blends = SKILLSETS.map(() => new Falling());
  const points: SkillPoint[] = [];
  let changed = false;

  all.forEach(({ play, map, ssr }, i) => {
    const chart = charts.get(chartKey(map)) ?? { rates: new Map<string, number[]>(), count: [] };
    charts.set(chartKey(map), chart);
    const slot = slotOf(map, rateOf(play));
    if (!(chart.rates.get(slot)?.[0]! >= ssr[0])) {
      chart.rates.set(slot, ssr);
      const count = [...chart.rates.values()].sort((a, b) => b[0] - a[0]).slice(0, PER_CHART);
      const [out, into] = [chart.count.filter((one) => !count.includes(one)), count.filter((one) => !chart.count.includes(one))];
      blends.forEach((blend, skill) => {
        for (const one of out) blend.remove(one[skill + 1] ?? 0);
        for (const one of into) blend.add(one[skill + 1] ?? 0);
      });
      chart.count = count;
      changed ||= into.length > 0;
    }
    const next = all[i + 1];
    if (!changed || (next && new Date(next.play.date).toDateString() === new Date(play.date).toDateString())) return;
    const values = blends.map((blend) => aggregate(blend.values, 0.1, SKILLSET_FACTOR, true));
    points.push({ date: play.date, values: [overallOf(values.filter((value) => value > 0)), ...values] });
    changed = false;
  });
  return points;
}
