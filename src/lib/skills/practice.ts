/* practice.ts: charts to get better at a skillset with: a bit harder than what's been played best, at whatever
 * rate that takes, and mostly about that skillset. */
import type { MapRow, MsdSkill } from "../types";
import { aggregate } from "./blend";
import { chartKey, type Counted, isLeftOut, keysOf, type LeftOut, PER_CHART, rateOf, type Skill, slotOf, ssrOf } from ".";

const MANIA = 3;

/** How hard a chart is at 0.7×, 0.8× and so on until 2.0×: each time overall, then in each skillset. */
export type MsdRows = number[][];
const FIRST_RATE = 0.7;
const RATES = 14;

/** At any rate from 0.7 to 2; between two of them it goes straight. */
export function msdAt(rows: MsdRows, rate: number): number[] | null {
  const place = Math.round((rate - FIRST_RATE) * 1e10) / 1e9;
  if (rows.length < RATES || place < 0 || place > RATES - 1) return null;
  const row = Math.min(RATES - 2, Math.floor(place));
  return rows[row].map((value, i) => value + (place - row) * (rows[row + 1][i] - value));
}

/** How much of a chart is a skillset, of 1: against its hardest one. */
export const FOCUS = 0.93;
function focusOf(msd: number[], skill: number): number {
  const most = Math.max(...msd.slice(1));
  return most > 0 ? msd[skill + 1] / most : 0;
}

// ── how hard it should be ──

export interface Aim {
  /** the skill as it is */
  from: number | null;
  /** what the best plays are worth, on average */
  base: number;
  /** how hard a chart should be: from, best, to */
  lo: number;
  ideal: number;
  hi: number;
}
/** of the base: it has to be more to change anything, but it should be passed */
const HARDER = { lo: 1.01, ideal: 1.05, hi: 1.1 };
/** plays that make the base */
const BEST = 5;
/** where there are none it's this much of the lowest base of the others */
const NEW = 0.92;

function baseOf({ top }: Skill): number | null {
  const best = top.slice(0, BEST);
  return best.length ? best.reduce((sum, { worth }) => sum + worth, 0) / best.length : null;
}

export function aimFor(skill: Skill, all: Skill[]): Aim | null {
  const others = all.map(baseOf).filter((base) => base !== null);
  if (!others.length) return null;
  const base = baseOf(skill) ?? Math.min(...others) * NEW;
  return { from: skill.value, base, lo: base * HARDER.lo, ideal: base * HARDER.ideal, hi: base * HARDER.hi };
}

/** For those who are below all charts there are: the easiest ones. Null if that isn't so. */
export function easiestAim(skill: number, aim: Aim, charts: readonly (MsdRows | undefined)[]): Aim | null {
  const about = charts.map((rows) => rows && msdAt(rows, 1)).filter((msd) => msd && focusOf(msd, skill) >= FOCUS).map((msd) => msd![skill + 1]);
  const easiest = about.reduce((least, msd) => Math.min(least, msd), Infinity);
  return easiest > aim.hi && easiest < Infinity ? { ...aim, lo: easiest, ideal: easiest, hi: easiest * 1.5 } : null;
}

type AtRate = { rate: number; msd: number; focus: number };
/** 0.75× to 1.5× */
const TO_PRACTISE = Array.from({ length: 16 }, (_, i) => (15 + i) / 20);

/** The rate a chart is right at: as it is if that's possible, or else the one closest to the best. */
export function rateFor(rows: MsdRows, skill: number, aim: Aim): AtRate | null {
  const at = (rate: number): AtRate | null => {
    const msd = msdAt(rows, rate);
    const it = msd && { rate, msd: msd[skill + 1], focus: focusOf(msd, skill) };
    return it && it.msd >= aim.lo && it.msd <= aim.hi && it.focus >= FOCUS ? it : null;
  };
  const off = ({ msd }: AtRate): number => Math.abs(msd - aim.ideal);
  return at(1) ?? TO_PRACTISE.map(at).reduce((best, one) => (one && (!best || off(one) < off(best)) ? one : best), null);
}

// ── which charts ──

/** shown for a skillset, and with "Show more" */
export const SUGGESTIONS = 5;
export const MORE_SUGGESTIONS = 12;

export interface Suggestion extends AtRate {
  map: MapRow;
  mapIdx: number;
  /** what's been played on it, if anything */
  best?: Counted;
  /** what the skill would be after a pass worth as much as the chart is hard (93% in Etterna) */
  after: number;
}

/** Charts there are for so many keys, worked out once: a list of maps never changes, there's a new one instead. */
const usable = new WeakMap<MapRow[], Map<number, number[]>>();
function chartsWith(keys: number, maps: MapRow[]): number[] {
  const known = usable.get(maps) ?? new Map<number, number[]>();
  usable.set(maps, known);
  const list = known.get(keys) ?? [...maps.keys()].filter((i) => {
    const map = maps[i];
    // from 2 on nobody can play it as it's written, and a pass wouldn't count
    return map.mode === MANIA && !map.hidden && keysOf(map) === keys && (map.vibro ?? 0) < 2;
  });
  known.set(keys, list);
  return list;
}

/** Of each chart (chartKey) the play that's worth the most in a skillset. */
export function bestByChart(charts: Counted[], skill: number): Map<string, Counted> {
  const best = new Map<string, Counted>();
  for (const one of charts) {
    const before = best.get(chartKey(one.map));
    if (!before || ssrOf(one, skill) > ssrOf(before, skill)) best.set(chartKey(one.map), one);
  }
  return best;
}

function skillAfter(charts: Counted[], skill: number, map: MapRow, { rate, msd }: AtRate): number {
  const same = (one: Counted): boolean => chartKey(one.map) === chartKey(map);
  const here = new Map(charts.filter((one) => same(one) && ssrOf(one, skill) > 0).map((one) => [slotOf(one.map, rateOf(one.play)), ssrOf(one, skill)]));
  const slot = slotOf(map, rate);
  here.set(slot, Math.max(msd, here.get(slot) ?? 0));
  const count = [...here.values()].sort((a, b) => b - a).slice(0, PER_CHART);
  return aggregate([...count, ...charts.filter((one) => !same(one)).map((one) => ssrOf(one, skill)).filter((worth) => worth > 0)]);
}

interface Options {
  /** maps that were played, passed or not */
  played?: Set<number>;
  leftOut?: LeftOut;
}

/** The best charts for the `skill`th skillset, one of each set. `msdOf`: how hard a map is, if it's known. */
export function suggest(
  skill: number, aim: Aim, charts: Counted[], maps: MapRow[], keys: number, msdOf: (map: number) => MsdRows | undefined,
  { played, leftOut, exclude, limit = SUGGESTIONS, bestOf }: Options & {
    exclude?: Set<number>;
    limit?: number;
    /** if `maps` aren't those of `charts` */
    bestOf?: (map: number) => Counted | undefined;
  } = {},
): Suggestion[] {
  const known = bestByChart(charts, skill);
  const sets = new Map<number, Omit<Suggestion, "after"> & { score: number }>();
  for (const mapIdx of chartsWith(keys, maps)) {
    const map = maps[mapIdx];
    const rows = exclude?.has(mapIdx) || isLeftOut(map, leftOut) ? undefined : msdOf(mapIdx);
    const best = rows && (known.get(chartKey(map)) ?? bestOf?.(mapIdx));
    if (!rows || (best && ssrOf(best, skill) >= aim.lo)) continue;
    const at = rateFor(rows, skill, aim);
    if (!at) continue;
    // about the skillset, as hard as it should be, better at its own speed, and something new
    const hard = 1 - Math.abs(at.msd - aim.ideal) / (aim.hi - aim.lo);
    const speed = at.rate === 1 ? 0 : 0.1 + Math.abs(at.rate - 1) / 2;
    const seen = best ? 0.15 : played?.has(mapIdx) ? 0.05 : 0;
    const score = at.focus + hard / 2 - speed - seen;
    if (score > (sets.get(map.set)?.score ?? -Infinity)) sets.set(map.set, { map, mapIdx, ...at, best, score });
  }
  return [...sets.values()].sort((a, b) => b.score - a.score).slice(0, limit)
    .map(({ score: _, ...one }) => ({ ...one, after: skillAfter(charts, skill, one.map, one) }));
}

export interface Practice {
  skill: Skill;
  aim: Aim;
  picks: Suggestion[];
}

/** For all skillsets, the weakest first, but those nothing was found for last. No chart is shown for two;
 * `shown` is how many are of a skillset. */
export function practice(
  now: Skill[], charts: Counted[], maps: MapRow[], keys: number, msdOf: (map: number) => MsdRows | undefined,
  { played, leftOut, shown = () => SUGGESTIONS }: Options & { shown?: (skillset: MsdSkill) => number } = {},
): Practice[] {
  const exclude = new Set<number>();
  const list: Practice[] = [];
  for (const skill of [...now].sort((a, b) => (a.value ?? -1) - (b.value ?? -1))) {
    const aim = aimFor(skill, now);
    if (!aim) continue;
    const picks = suggest(now.indexOf(skill), aim, charts, maps, keys, msdOf, { played, leftOut, exclude, limit: MORE_SUGGESTIONS });
    for (const { mapIdx } of picks.slice(0, shown(skill.skillset))) exclude.add(mapIdx);
    list.push({ skill, aim, picks });
  }
  return [...list.filter(({ picks }) => picks.length), ...list.filter(({ picks }) => !picks.length)];
}
