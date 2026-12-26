/* similar.ts: which charts feel like another one.
 *
 * What one feels are a few things (THINGS): how hard, how dense, how fast, how long, which patterns.
 * Each is compared in steps, one step being about what one starts to notice. The steps are squared
 * and averaged, some things counting more than others, and the result is turned into 1 for the same
 * and less the further apart: a step off in everything is 0.5. */
import { t } from "./i18n";
import type { MapRow } from "./types";

/** in the order of MapRow.shares */
const PATTERNS = [t("Stream"), t("Jumpstream"), t("Handstream"), t("Chordjack"), t("Jacks"), t("Long notes")].map((name) => name.toLowerCase());
const LONG_NOTES = 5;
const MANIA = 3;

/** below this two charts aren't alike */
export const MIN_SCORE = 0.25;
/** stars apart from which nothing else matters */
const TOO_FAR = 2.5;
/** steps something has to be off to be worth a word */
const WORTH_SAYING = 0.6;

/** What a chart feels like. What isn't known is NaN. */
export interface Print {
  mode: number;
  /** 0 outside osu!mania */
  keys: number;
  sr: number;
  /** notes in a second */
  density: number;
  bpm: number;
  /** seconds */
  length: number;
  /** of 1, how much is held */
  holds: number;
  ar: number;
  cs: number;
  od: number;
  /** percent of each pattern */
  shares?: number[];
}

export function print({ mode, sr, bpm, length, objects, holds, ar, cs, od, shares }: MapRow): Print {
  const seconds = length / 1000;
  const mania = mode === MANIA;
  return {
    mode, sr, ar, cs, od,
    keys: mania ? Math.round(cs) : 0,
    bpm: bpm || NaN,
    length: seconds || NaN,
    density: seconds > 0 && objects > 0 ? objects / seconds : NaN,
    holds: objects > 0 ? holds / objects : NaN,
    shares: mania && shares?.length ? shares : undefined,
  };
}

type Thing = "sr" | "patterns" | "holds" | "density" | "bpm" | "length" | "ar" | "cs" | "od";
/** What it counts in osu!, osu!taiko, osu!catch and osu!mania, and by how many steps `b` has more of it than `a` (NaN: not known). */
interface Compared {
  counts: [number, number, number, number];
  steps: (a: Print, b: Print) => number;
}

/** Some things are heard and felt by how many times as much they are. */
const times = (a: number, b: number, step: number): number => (a > 0 && b > 0 ? Math.log2(b / a) / step : NaN);

const THINGS: Record<Thing, Compared> = {
  sr: { counts: [1.5, 1.5, 1.5, 1.5], steps: (a, b) => (a.sr > 0 && b.sr > 0 ? (b.sr - a.sr) / 0.4 : NaN) },
  // 30 of 100 notes in another pattern are a step
  patterns: { counts: [0, 0, 0, 2], steps: (a, b) => (a.shares && b.shares ? PATTERNS.reduce((sum, _, i) => sum + Math.abs((b.shares![i] ?? 0) - (a.shares![i] ?? 0)), 0) / 60 : NaN) },
  holds: { counts: [0.6, 0.3, 0.4, 1.2], steps: (a, b) => (b.holds - a.holds) / (a.mode === MANIA ? 0.12 : 0.2) },
  density: { counts: [0.6, 0.8, 0.6, 1], steps: (a, b) => times(a.density, b.density, 0.4) },
  // in osu!mania that's what density says already
  bpm: { counts: [1, 1, 1, 0.3], steps: (a, b) => times(a.bpm, b.bpm, 0.2) },
  length: { counts: [0.5, 0.5, 0.5, 0.5], steps: (a, b) => times(a.length, b.length, 1) },
  ar: { counts: [0.8, 0, 0.6, 0], steps: (a, b) => b.ar - a.ar },
  cs: { counts: [0.8, 0, 0.8, 0], steps: (a, b) => (b.cs - a.cs) / 0.8 },
  od: { counts: [0.3, 0.4, 0, 0], steps: (a, b) => (b.od - a.od) / 1.5 },
};

export interface Likeness {
  /** 1 is the same */
  score: number;
  /** the steps `b` has more, of what's known of both */
  diffs: Partial<Record<Thing, number>>;
}

export function likeness(a: Print, b: Print): Likeness {
  const diffs: Likeness["diffs"] = {};
  let [apart, all] = [0, 0];
  for (const [thing, { counts, steps }] of Object.entries(THINGS) as [Thing, Compared][]) {
    const count = counts[a.mode] ?? counts[0];
    // what isn't known of the one that's asked about can't be compared; missing at the other one it counts as a step
    if (!count || !Number.isFinite(steps(a, a))) continue;
    const off = steps(a, b);
    const known = Number.isFinite(off);
    if (known) diffs[thing] = off;
    apart += count * (known ? off * off : 1);
    all += count;
  }
  return { score: 1 / (1 + (all ? apart / all : 0)), diffs };
}

export interface Similar extends Likeness {
  /** its place in the library's maps */
  mapIdx: number;
}
export interface SimilarOptions {
  limit?: number;
  /** the set the chart is from: that its other difficulties are alike is no news */
  excludeSet?: number;
  skip?: (map: MapRow, index: number) => boolean;
  /** what's the same for two uploads of one chart, besides osu!'s id */
  same?: (map: MapRow) => string;
}

/** The ones most like `target`, the closest first, each chart once. */
export function similarTo(target: MapRow, maps: MapRow[], { limit = 10, excludeSet, skip, same }: SimilarOptions = {}): Similar[] {
  const wanted = print(target);
  const comparable = (map: MapRow, index: number): boolean =>
    map.mode === target.mode && !map.hidden && map.id !== target.id && map.set !== excludeSet
    && (!wanted.keys || Math.round(map.cs) === wanted.keys)
    && !(wanted.sr > 0 && Math.abs(map.sr - target.sr) > TOO_FAR)
    && !skip?.(map, index);
  const alike: Similar[] = [];
  maps.forEach((map, mapIdx) => {
    if (!comparable(map, mapIdx)) return;
    const found = likeness(wanted, print(map));
    if (found.score >= MIN_SCORE) alike.push({ mapIdx, ...found });
  });
  alike.sort((a, b) => b.score - a.score || maps[a.mapIdx].sr - maps[b.mapIdx].sr);

  // the same chart can be in lazer and in stable, or there from two uploads
  const names = (map: MapRow): (string | number)[] => [...(map.onlineId ? [map.onlineId] : []), ...(same ? [same(map)] : [])];
  const had = new Set(names(target));
  const once: Similar[] = [];
  for (const one of alike) {
    if (once.length >= limit) break;
    const own = names(maps[one.mapIdx]);
    if (own.some((name) => had.has(name))) continue;
    own.forEach((name) => had.add(name));
    once.push(one);
  }
  return once;
}

// ── in words ──

/** More and less of each thing, by ruleset where that's called something else. */
function wordsFor(mode: number): Partial<Record<Thing, [string, string]>> {
  const mania = mode === MANIA;
  const holds: ([string, string] | undefined)[] = [[t("more sliders"), t("fewer sliders")], undefined, [t("more juice streams"), t("fewer juice streams")], [t("more long notes"), t("fewer long notes")]];
  const sizes: ([string, string] | undefined)[] = [[t("smaller circles"), t("bigger circles")], undefined, [t("smaller fruits"), t("bigger fruits")]];
  return {
    sr: [t("harder"), t("easier")],
    density: [t("denser"), t("lighter")],
    length: [t("longer"), t("shorter")],
    bpm: mania ? undefined : [t("faster"), t("slower")],
    holds: holds[mode],
    ar: [t("higher AR"), t("lower AR")],
    cs: sizes[mode],
  };
}

type Mixed = Pick<MapRow, "mode" | "shares">;

/** What `b` has clearly more or less of than `a`, the most noticeable first. */
export function differences(a: Mixed, b: Mixed, { diffs }: Likeness, max = 2): string[] {
  const said: { steps: number; text: string }[] = [];
  for (const [thing, words] of Object.entries(wordsFor(a.mode)) as [Thing, [string, string] | undefined][]) {
    const steps = diffs[thing] ?? 0;
    if (words && Math.abs(steps) >= WORTH_SAYING) said.push({ steps: Math.abs(steps), text: words[steps > 0 ? 0 : 1] });
  }
  if (a.shares && b.shares && (diffs.patterns ?? 0) >= WORTH_SAYING) {
    // the pattern that became the most; long notes were said already
    const gains = PATTERNS.map((_, i) => (i === LONG_NOTES ? 0 : (b.shares![i] ?? 0) - (a.shares![i] ?? 0)));
    const most = Math.max(...gains);
    if (most >= 15) said.push({ steps: diffs.patterns!, text: t("more {pattern}", { pattern: PATTERNS[gains.indexOf(most)] }) });
  }
  return said.sort((x, y) => y.steps - x.steps).slice(0, max).map(({ text }) => text);
}

/** "54% jumpstream" */
export function mainPattern({ shares = [] }: MapRow): string {
  const most = Math.max(0, ...shares);
  const percent = Math.round(most);
  return percent ? `${percent}% ${PATTERNS[shares.indexOf(most)]}` : "";
}
