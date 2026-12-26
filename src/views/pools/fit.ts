/* fit.ts: which maps belong into a slot: how hard it should be there, what its kind asks for, and what the maps
 * around it are like. */
import { t } from "../../lib/i18n";
import { fitsPool, kindOfSlot, type Pool, type PoolKind, poolSlot, rateOf, type SlotChart, slotChart, slotCodes, slotMapIdx } from "../../lib/pools";
import { remembering } from "../../lib/remember";
import { likeness, type Likeness, print, type Print } from "../../lib/similar";
import { store } from "../../lib/store";
import type { FoundMap, MapRow } from "../../lib/types";

const MANIA = 3;
const sum = (values: number[]): number => values.reduce((all, value) => all + value, 0);
const average = (values: number[]): number => sum(values) / values.length;

// ── how hard ──

/** as osu!mania maps usually change, for a library without any */
const USUAL = { fast: 1.35, slow: 0.8 };
const MANY = 4000;
const ratios = remembering<typeof USUAL>();

/** How many times as hard an osu!mania map is at a slot's speed. Of those at osu! only the plain stars are known,
 * so it's what most of the library's do. */
export function harderBy(mods: readonly string[]): number {
  const rate = rateOf(mods);
  if (rate === 1) return 1;
  const { fast, slow } = ratios([store.snap], () => {
    const usual = (stars: "srDt" | "srHt", none: number): number => {
      const known = (store.snap?.maps ?? []).filter((map) => map.mode === MANIA && map.sr > 0.5 && map[stars]).slice(0, MANY);
      return known.map((map) => map[stars]! / map.sr).sort((a, b) => a - b)[known.length >> 1] ?? none;
    };
    return { fast: usual("srDt", USUAL.fast), slow: usual("srHt", USUAL.slow) };
  });
  return rate > 1 ? fast : slow;
}

/** The stars of one of the library with a slot's mods, as far as the library has them. */
export function ownStars(map: MapRow, mods: readonly string[]): number {
  const rate = rateOf(mods);
  const changed = map.mode !== MANIA || rate === 1 ? undefined : rate > 1 ? map.srDt : map.srHt;
  return changed ?? map.sr;
}
/** The same for whatever is in a slot. */
export function chartStars({ mapIdx, online, mode }: SlotChart, mods: readonly string[]): number {
  if (mapIdx !== undefined) return ownStars(store.snap!.maps[mapIdx], mods);
  return (online?.sr ?? 0) * (mode === MANIA ? harderBy(mods) : 1);
}

export const codesOf = (kind: PoolKind): string[] => slotCodes([kind]);

/** The stars of a filled slot; null for an empty one. */
export function starsIn(pool: Pool, code: string): number | null {
  const [chart, kind] = [slotChart(poolSlot(pool, code)), kindOfSlot(pool, code)];
  return chart && kind ? chartStars(chart, kind.mods) : null;
}

/** what a slot is harder than the one before it, if only one of its kind says anything */
const STEP = 0.15;

/** How hard a slot should be: like the map in it, else on the line through the others of its kind, else what the pool
 * is on average. */
export function goalOf(pool: Pool, code: string): number | null {
  const kind = kindOfSlot(pool, code);
  const there = starsIn(pool, code);
  if (!kind || there !== null) return there;
  const codes = codesOf(kind);
  const here = codes.indexOf(code);
  const others = codes.flatMap((one, place) => {
    const stars = starsIn(pool, one);
    return stars === null ? [] : [{ place, stars }];
  });
  if (!others.length) {
    const all = slotCodes(pool.categories).map((one) => starsIn(pool, one)).filter((stars) => stars !== null);
    return all.length ? average(all) : null;
  }
  const middle = average(others.map(({ place }) => place));
  const level = average(others.map(({ stars }) => stars));
  const spread = sum(others.map(({ place }) => (place - middle) ** 2));
  const slope = spread ? sum(others.map(({ place, stars }) => (place - middle) * (stars - level))) / spread : STEP;
  return level + slope * (here - middle);
}

// ── what a kind asks for ──

type Character = Pick<MapRow, "mode" | "objects" | "holds" | "category">;
export const heldShare = ({ objects, holds }: Pick<Character, "objects" | "holds">): number => (objects ? holds / objects : 0);

const ASKS: Record<string, (held: number, category: string) => boolean> = {
  RC: (held) => held < 0.12,
  HB: (held) => held >= 0.12 && held < 0.6,
  LN: (held) => held >= 0.4,
  SV: (_, category) => /\bSV\b/.test(category),
};
export const asksSomething = ({ mode }: Pool, code: string): boolean => mode === MANIA && code in ASKS;
/** Whether a map is what a kind is for; also true if the kind doesn't ask for anything. */
export const isKind = (code: string, map: Character): boolean => map.mode !== MANIA || (ASKS[code]?.(heldShare(map), map.category ?? "") ?? true);

// ── what it should be like ──

function printOf(chart: SlotChart, mods: readonly string[]): Print {
  const sr = chartStars(chart, mods);
  if (chart.mapIdx !== undefined) return { ...print(store.snap!.maps[chart.mapIdx]), sr };
  const { mode, bpm, length, objects, online } = chart;
  const seconds = length / 1000 || NaN;
  return {
    mode, sr, length: seconds, bpm: bpm || NaN, ar: NaN, cs: NaN, od: NaN,
    keys: mode === MANIA ? online!.keys : 0,
    density: objects ? objects / seconds : NaN,
    holds: objects ? heldShare(chart) : NaN,
  };
}
/** Of a map at osu!, without mods. */
export function foundPrint({ mode, cs, sr, length, bpm, circles, sliders, ar, od }: FoundMap): Print {
  const objects = circles + sliders;
  return {
    mode, sr, ar, cs, od, bpm: bpm || NaN, length: length || NaN,
    keys: mode === MANIA ? Math.round(cs) : 0,
    density: objects && length ? objects / length : NaN,
    holds: objects ? sliders / objects : NaN,
  };
}

/** What several maps have in common: of everything the average, where it's known. */
function blend(prints: Print[]): Print {
  const known = (values: number[]): number => average(values.filter(Number.isFinite));
  const middle = { ...prints[0] };
  for (const thing of ["sr", "density", "bpm", "length", "holds", "ar", "cs", "od"] as const) middle[thing] = known(prints.map((one) => one[thing]));
  const patterns = prints.flatMap(({ shares }) => (shares?.length ? [shares] : []));
  middle.shares = patterns[0]?.map((_, i) => average(patterns.map((shares) => shares[i] ?? 0)));
  return middle;
}

export interface Wanted {
  print: Print;
  /** what it's from, in words */
  like: string;
}
/** Like the map that's there, to find another one; in an empty slot like the others of its kind. With the stars of
 * `goal`, if there's one. */
export function wantedIn(pool: Pool, code: string, goal: number | null): Wanted | null {
  const kind = kindOfSlot(pool, code)!;
  const there = slotChart(poolSlot(pool, code));
  const aimed = (one: Print): Print => ({ ...one, sr: goal ?? one.sr });
  if (there) return { print: aimed(printOf(there, kind.mods)), like: t("like {title}", { title: there.title }) };
  const others = codesOf(kind).flatMap((one) => slotChart(poolSlot(pool, one)) ?? []);
  if (!others.length) return null;
  return { print: aimed(blend(others.map((one) => printOf(one, kind.mods)))), like: t("like your other {kind} maps", { kind: kind.code }) };
}

// ── what the library has ──

export interface Candidate {
  place: number;
  stars: number;
  alike: Likeness | null;
}

/** The library's maps for a slot out of `places`, the best ones first. `goal`: the stars it should have. */
export function candidates(pool: Pool, code: string, places: Iterable<number>, strict: boolean, goal = goalOf(pool, code)): Candidate[] {
  const { maps } = store.snap!;
  const { code: name, mods } = kindOfSlot(pool, code)!;
  const [wanted, there] = [wantedIn(pool, code, goal), slotMapIdx(poolSlot(pool, code))];
  const found: Candidate[] = [];
  for (const place of places) {
    if (place === there || !fitsPool(pool, place) || (strict && !isKind(name, maps[place]))) continue;
    const stars = ownStars(maps[place], mods);
    found.push({ place, stars, alike: wanted && likeness(wanted.print, { ...print(maps[place]), sr: stars }) });
  }
  const off = ({ stars }: Candidate): number => Math.abs(stars - goal!);
  if (wanted) return found.sort((a, b) => b.alike!.score - a.alike!.score);
  if (goal !== null) return found.sort((a, b) => off(a) - off(b));
  return found.sort((a, b) => (maps[b.place].played ?? 0) - (maps[a.place].played ?? 0) || b.stars - a.stars);
}

/** One of so many good ones is taken, so that filling a pool again gives another one. */
const GOOD = 6;

/** A map of the library for an empty slot. None of a set that's in the pool already. */
export function pickFor(pool: Pool, code: string, chance = Math.random): number | undefined {
  const { maps } = store.snap!;
  const used = new Set(pool.slots.flatMap((slot) => maps[slotMapIdx(slot) ?? -1]?.set ?? []));
  const free = maps.flatMap(({ set, hidden }, place) => (hidden || used.has(set) ? [] : [place]));
  const good = candidates(pool, code, free, true).slice(0, GOOD);
  return good[Math.floor(chance() * good.length)]?.place;
}

// ── links ──

/** The number of a difficulty: typed, or in a link to it at osu!. */
export function linkedDifficulty(text: string): number | null {
  const typed = text.trim();
  if (/^\d{1,10}$/.test(typed)) return Number(typed) || null;
  if (!isOsuLink(typed)) return null;
  const address = typed.replace(/^osu:\/\/|^(?!https?:)/i, (scheme) => (scheme ? "https://osu.ppy.sh/" : "https://"));
  if (!URL.canParse(address)) return null;
  const { pathname, searchParams, hash } = new URL(address);
  const [, folder, id] = pathname.split("/");
  const written = folder === "beatmapsets" ? /^#\w+\/(\d+)/.exec(hash)?.[1] : folder === "b" || folder === "beatmaps" ? id : searchParams.get("b");
  return Number.parseInt(written ?? "", 10) || null;
}
/** Not a number, which could be meant as a search too. */
export const isOsuLink = (text: string): boolean => /^(osu:\/\/|(https?:\/\/)?(www\.)?osu\.ppy\.sh\/)/i.test(text.trim());
