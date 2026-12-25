/* training.ts — what to play next, worked out from what was played: the level someone is at, what
 * they're weakest in, a challenge a day, a session that fits the time there is, map ladders, a
 * bingo card. Pure and without chance: the same day and plays give the same answer. */
import type { Attempt } from "./attempts";
import { progress } from "./attempts";
import { mean, missesOf, modKey, versusUsual, type Row } from "./insights";
import type { MapRow } from "./types";
import { isOn } from "./web-rows";

const DAY = 86_400_000;
/** mods that change the star rating: such a pass says little about the map's own */
const SHIFTS = /DT|HT|HR|EZ/;

export interface Level {
  /** stars most passes are at, with a decent accuracy */
  comfort: number;
  /** stars the hardest tenth of them is at */
  peak: number;
  /** passes behind it */
  from: number;
}

const quantile = (sorted: readonly number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];

/** Where a player is: from the last three months, or everything when that's too little. */
export function levelOf(rows: readonly Row[], now: number): Level | null {
  const good = rows.filter((r) => !r.play.failed && r.play.acc >= 0.9 && r.sr > 0 && !SHIFTS.test(modKey(r.play)));
  const recent = good.filter((r) => now - r.play.date < 90 * DAY);
  const srs = (recent.length >= 15 ? recent : good).map((r) => r.sr).sort((a, b) => a - b);
  if (srs.length < 5) return null;
  return { comfort: quantile(srs, 0.5), peak: quantile(srs, 0.9), from: srs.length };
}

// ── strengths and weaknesses ──────────────────────────────────────────────

export type Trait = "fast" | "slow" | "long" | "short" | "highAr" | "lowAr" | "small" | "hard" | "dense";
export const TRAITS: Trait[] = ["fast", "slow", "long", "short", "highAr", "lowAr", "small", "dense", "hard"];

const density = (m: MapRow): number => (m.length ? m.objects / (m.length / 1000) : 0);

/** Whether a map asks for it. Approach rate and circle size only mean something in osu! and catch. */
export function hasTrait(m: MapRow, trait: Trait, level: Level): boolean {
  const sees = m.mode === 0 || m.mode === 2;
  switch (trait) {
    case "fast": return m.bpm >= 190;
    case "slow": return m.bpm > 0 && m.bpm <= 130;
    case "long": return m.length >= 210_000;
    case "short": return m.length > 0 && m.length <= 75_000;
    case "highAr": return sees && m.ar >= 9.4;
    case "lowAr": return sees && m.ar <= 8;
    case "small": return sees && m.cs >= 4.5;
    case "dense": return density(m) >= (m.mode === 3 ? 12 : m.mode === 1 ? 6 : 4.2);
    case "hard": return m.sr >= level.comfort + 0.5;
  }
}

export interface TraitLine {
  trait: Trait;
  plays: number;
  /** accuracy against the usual at that star rating, 0–1 */
  diff: number;
}

/** plays a trait needs before anything is said about it */
const TRAIT_PLAYS = 8;

/** How each kind of map goes, the weakest first. */
export function traitsOf(rows: readonly Row[], level: Level): TraitLine[] {
  const known = rows.filter((r) => r.map);
  const diffs = versusUsual(known);
  return TRAITS.map((trait) => {
    const v = diffs.filter((_, i) => hasTrait(known[i].map!, trait, level));
    return { trait, plays: v.length, diff: mean(v) };
  })
    .filter((x) => x.plays >= TRAIT_PLAYS)
    .sort((a, b) => a.diff - b.diff);
}

// ── picking ───────────────────────────────────────────────────────────────

/** A number from 0 to 1 that only depends on the text (picks stay the same all day). */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export const dayKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** What can be picked: one ruleset's maps that aren't hidden and have a length. */
export const pool = (maps: readonly MapRow[], mode: number): MapRow[] => maps.filter((m) => m.mode === mode && !m.hidden && m.sr > 0 && m.length >= 20_000);

/** `n` maps between two star ratings, one per set, in an order `seed` decides. */
export function pick(from: readonly MapRow[], lo: number, hi: number, n: number, seed: string, also: (m: MapRow) => boolean = () => true): MapRow[] {
  const sets = new Set<number>();
  return from
    .filter((m) => m.sr >= lo && m.sr <= hi && also(m))
    .map((m) => ({ m, at: hash01(seed + m.id) }))
    .sort((a, b) => a.at - b.at)
    .filter(({ m }) => !sets.has(m.set) && sets.add(m.set))
    .slice(0, n)
    .map((x) => x.m);
}

export interface Daily {
  map: MapRow;
  trait: Trait | null;
  /** 0–1 */
  acc: number;
}

/** Today's challenge: a map of the weakest kind around the player's level, and an accuracy a bit
 * above what they usually get at it. */
export function dailyOf(maps: readonly MapRow[], rows: readonly Row[], level: Level, day: string): Daily | null {
  // osu!'s maps don't say how many notes they have, so not every kind can be found among them
  const weak = traitsOf(rows, level).filter((x) => x.trait !== "hard" && maps.some((m) => hasTrait(m, x.trait, level))).slice(0, 2);
  const trait = weak.length ? weak[Math.floor(hash01(day) * weak.length)].trait : null;
  for (const tr of trait ? [trait, null] : [null]) {
    const map = pick(maps, level.comfort - 0.4, level.comfort + 0.25, 1, day, (m) => !tr || hasTrait(m, tr, level))[0];
    if (!map) continue;
    const near = rows.filter((r) => !r.play.failed && Math.abs(r.sr - map.sr) < 0.4).map((r) => r.play.acc);
    const usual = near.length >= 5 ? mean(near) : 0.92;
    return { map, trait: tr, acc: Math.round(Math.min(0.99, Math.max(0.8, usual + 0.005)) * 200) / 200 };
  }
  return null;
}

/** Days in a row up to today; today still being open doesn't end it. */
export function streakOf(days: readonly string[], now: number): number {
  const done = new Set(days);
  const at = new Date(now);
  at.setHours(12, 0, 0, 0);
  if (!done.has(dayKey(at.getTime()))) at.setDate(at.getDate() - 1);
  let n = 0;
  for (; done.has(dayKey(at.getTime())); at.setDate(at.getDate() - 1)) n++;
  return n;
}

export interface Plan {
  warm: MapRow[];
  work: MapRow[];
  fun: MapRow[];
}

/** time between two maps: the results, picking the next */
const BETWEEN = 25_000;
export const planTime = (maps: readonly MapRow[]): number => maps.reduce((a, m) => a + m.length + BETWEEN, 0);

/** From easy up to the player's level, for `ms`. */
export function warmUp(maps: readonly MapRow[], level: Level, ms: number, seed: string): MapRow[] {
  const steps = Math.max(3, Math.min(8, Math.round(ms / 130_000)));
  const lo = Math.max(0.5, level.comfort - 1.6);
  const width = (level.comfort - 0.1 - lo) / steps;
  const out: MapRow[] = [];
  for (let i = 0; i < steps; i++) {
    const m = pick(maps, lo + width * i, lo + width * (i + 1), 1, `${seed}w${i}`, (x) => x.length <= 180_000 && !out.some((o) => o.set === x.set))[0];
    if (m && planTime([...out, m]) <= ms * 1.15) out.push(m);
  }
  return out;
}

/** A session of `minutes`: a fifth warming up, half on what's weakest, the rest maps they do well. */
export function planOf(maps: readonly MapRow[], rows: readonly Row[], level: Level, minutes: number, seed: string): Plan {
  const all = minutes * 60_000;
  const warm = warmUp(maps, level, all * 0.2, seed);
  const used = new Set(warm.map((m) => m.set));
  const fill = (from: MapRow[], ms: number): MapRow[] => {
    const out: MapRow[] = [];
    for (const m of from) {
      if (used.has(m.set) || planTime([...out, m]) > ms * 1.1) continue;
      out.push(m);
      used.add(m.set);
    }
    return out;
  };
  const trait = traitsOf(rows, level).find((x) => x.trait !== "hard" && maps.some((m) => hasTrait(m, x.trait, level)))?.trait;
  let work = fill(pick(maps, level.comfort - 0.2, level.comfort + 0.4, 40, `${seed}p`, (m) => !trait || hasTrait(m, trait, level)), all * 0.45);
  if (!work.length) work = fill(pick(maps, level.comfort - 0.3, level.comfort + 0.4, 40, `${seed}p`), all * 0.45);
  const liked = new Map<string, number>();
  for (const r of rows) if (r.map && !r.play.failed) liked.set(r.map.id, (liked.get(r.map.id) ?? 0) + r.play.acc);
  const left = Math.max(0, all - planTime([...warm, ...work]));
  const fun = fill(pick(maps.filter((m) => liked.has(m.id)), 0, level.peak, 60, `${seed}f`).concat(pick(maps, level.comfort - 1, level.comfort, 20, `${seed}g`)), left);
  return { warm, work: work.sort((a, b) => a.sr - b.sr), fun };
}

// ── almost ────────────────────────────────────────────────────────────────

export interface Almost {
  key: string;
  map: MapRow;
  why: "fail" | "miss";
  /** how far it got (fail, 0–1) or how many misses */
  value: number;
  at: number;
}

/** Maps that nearly went: died in the last fifth, or one or two misses off. Gone from the list once
 * they were passed (or played clean). Newest first, one entry per difficulty. */
export function almost(rows: readonly Row[], tries: readonly Attempt[], mapOf: (md5: string) => MapRow | undefined, mode: number): Almost[] {
  const passed = new Map<string, number>();
  const clean = new Set<string>();
  for (const r of rows) {
    if (!r.map || r.play.failed) continue;
    passed.set(r.map.id, Math.max(passed.get(r.map.id) ?? 0, r.play.date));
    if (missesOf(r.play) === 0) clean.add(r.map.id);
  }
  const out: Almost[] = [];
  for (const a of tries) {
    if (a.mode !== mode || a.outcome === "pass") continue;
    const map = mapOf(a.md5);
    const far = progress(a);
    if (map && far !== null && far >= 0.8 && !((passed.get(map.id) ?? 0) > a.started)) out.push({ key: map.id, map, why: "fail", value: far, at: a.ended });
  }
  for (const r of rows) {
    const n = missesOf(r.play);
    if (r.map && !r.play.failed && (n === 1 || n === 2) && !clean.has(r.map.id)) out.push({ key: r.map.id, map: r.map, why: "miss", value: n, at: r.play.date });
  }
  const seen = new Set<string>();
  return out.sort((a, b) => b.at - a.at).filter((x) => !seen.has(x.key) && seen.add(x.key));
}

/** Whether the last goes of a long sitting got worse: at least `after` ms in, the last five plays'
 * accuracy well under the first ones'. */
export function tiring(acc: readonly { at: number; diff: number }[], now: number, after = 60 * 60_000): boolean {
  if (acc.length < 12 || now - acc[0].at < after) return false;
  return mean(acc.slice(-5).map((x) => x.diff)) < mean(acc.slice(0, -5).map((x) => x.diff)) - 0.025;
}

// ── courses ───────────────────────────────────────────────────────────────

export const STEPS = 8;
/** accuracy that unlocks the next map */
export const COURSE_ACC = 0.9;

/** A ladder of eight maps from a little under the player's level to above it. "reading" climbs in
 * approach rate at easy stars instead. */
export function courseOf(maps: readonly MapRow[], level: Level, trait: Trait | "reading", seed: string): MapRow[] {
  const out: MapRow[] = [];
  const add = (m: MapRow | undefined) => m && out.push(m);
  const fresh = (m: MapRow) => !out.some((o) => o.set === m.set);
  if (trait === "reading") {
    for (let i = 0; i < STEPS; i++) add(pick(maps, Math.max(1, level.comfort - 1.8), level.comfort - 0.3, 1, seed + i, (m) => fresh(m) && Math.abs(m.ar - (8 + i * 0.25)) <= 0.13)[0]);
    return out.sort((a, b) => a.ar - b.ar);
  }
  const lo = level.comfort - 0.8;
  for (let i = 0; i < STEPS; i++) add(pick(maps, lo + i * 0.2, lo + (i + 1) * 0.2, 1, seed + i, (m) => fresh(m) && hasTrait(m, trait, level))[0]);
  return out;
}

/** How many of a course's maps are done: each only counts once the one before it is. */
export function courseDone(maps: readonly string[], rows: readonly Row[], since: number): number {
  const ok = rows.filter((r) => !r.play.failed && r.play.acc >= COURSE_ACC && r.play.date >= since);
  let n = 0;
  while (n < maps.length && ok.some((r) => isOn(r, maps[n]))) n++;
  return n;
}

// ── roulette and bingo ────────────────────────────────────────────────────

export type Condition = "pass" | "hd" | "hr" | "dt" | "acc95" | "acc98" | "miss5" | "nomiss" | "combo";
export const CONDITIONS: Condition[] = ["pass", "hd", "hr", "dt", "acc95", "acc98", "miss5", "nomiss"];

export function meets(r: Row, c: Condition): boolean {
  if (r.play.failed) return false;
  const mods = modKey(r.play);
  switch (c) {
    case "pass": return true;
    case "hd": return mods.includes("HD");
    case "hr": return mods.includes("HR");
    case "dt": return mods.includes("DT");
    case "acc95": return r.play.acc >= 0.95;
    case "acc98": return r.play.acc >= 0.98;
    case "miss5": return missesOf(r.play) <= 5;
    case "nomiss": return missesOf(r.play) === 0;
    case "combo": return r.play.combo >= 300;
  }
}

export interface Task {
  id: string;
  n: number;
  /** how many of `n` this week's plays have */
  done: (week: readonly Row[], level: Level) => number;
}

const maps = (rows: readonly Row[]): number => new Set(rows.map((r) => r.key)).size;
const passes = (rows: readonly Row[]): Row[] => rows.filter((r) => !r.play.failed);
const has = (c: Condition) => (w: readonly Row[]): number => maps(w.filter((r) => meets(r, c)));

/** What a card is dealt from; `n` in the id is the count asked for. */
export const TASKS: Task[] = [
  { id: "plays", n: 20, done: (w) => w.length },
  { id: "plays", n: 50, done: (w) => w.length },
  { id: "maps", n: 10, done: maps },
  { id: "maps", n: 25, done: maps },
  { id: "hd", n: 3, done: has("hd") },
  { id: "hr", n: 1, done: has("hr") },
  { id: "hr", n: 3, done: has("hr") },
  { id: "dt", n: 1, done: has("dt") },
  { id: "dt", n: 3, done: has("dt") },
  { id: "acc95", n: 5, done: has("acc95") },
  { id: "acc98", n: 1, done: has("acc98") },
  { id: "acc98", n: 3, done: has("acc98") },
  { id: "nomiss", n: 1, done: has("nomiss") },
  { id: "nomiss", n: 3, done: has("nomiss") },
  { id: "miss5", n: 10, done: has("miss5") },
  { id: "combo", n: 1, done: has("combo") },
  { id: "combo", n: 5, done: has("combo") },
  { id: "long", n: 1, done: (w) => maps(passes(w).filter((r) => r.length >= 240_000)) },
  { id: "long", n: 3, done: (w) => maps(passes(w).filter((r) => r.length >= 240_000)) },
  { id: "short", n: 5, done: (w) => maps(passes(w).filter((r) => r.length <= 90_000)) },
  { id: "fast", n: 2, done: (w) => maps(passes(w).filter((r) => r.bpm >= 200)) },
  { id: "slow", n: 2, done: (w) => maps(passes(w).filter((r) => r.bpm > 0 && r.bpm <= 120)) },
  { id: "hard", n: 1, done: (w, l) => maps(passes(w).filter((r) => r.sr >= l.peak)) },
  { id: "hard", n: 3, done: (w, l) => maps(passes(w).filter((r) => r.sr >= l.peak)) },
  { id: "easy", n: 3, done: (w, l) => maps(passes(w).filter((r) => r.sr <= l.comfort - 1.5)) },
  { id: "days", n: 3, done: (w) => new Set(w.map((r) => dayKey(r.play.date))).size },
  { id: "days", n: 5, done: (w) => new Set(w.map((r) => dayKey(r.play.date))).size },
  { id: "gradeS", n: 1, done: (w) => maps(w.filter((r) => !r.play.failed && r.play.rank >= 4)) },
  { id: "gradeA", n: 5, done: (w) => maps(w.filter((r) => !r.play.failed && r.play.rank >= 3)) },
  { id: "mappers", n: 8, done: (w) => new Set(w.map((r) => r.creator)).size },
  { id: "night", n: 1, done: (w) => passes(w).filter((r) => new Date(r.play.date).getHours() < 5).length },
  { id: "morning", n: 1, done: (w) => { const h = (r: Row) => new Date(r.play.date).getHours(); return passes(w).filter((r) => h(r) >= 5 && h(r) < 11).length; } },
];

/** The week's 25 (the same all week). */
export const cardOf = (week: string): Task[] => TASKS.map((x) => ({ x, at: hash01(`${week}${x.id}${x.n}`) })).sort((a, b) => a.at - b.at).slice(0, 25).map((y) => y.x);

/** The finished rows, columns and diagonals of a 5 × 5 card. */
export function linesOf(done: readonly boolean[]): number[][] {
  const five = [0, 1, 2, 3, 4];
  const lines = [...five.map((r) => five.map((c) => r * 5 + c)), ...five.map((c) => five.map((r) => r * 5 + c)), five.map((i) => i * 6), five.map((i) => (i + 1) * 4)];
  return lines.filter((l) => l.every((i) => done[i]));
}

// ── experience ────────────────────────────────────────────────────────────

/** Only passed maps give any, every pass the same way: 10 a star. */
export const xpOf = (r: Row): number => (r.play.failed || !(r.sr > 0) ? 0 : Math.max(1, Math.round(Math.min(r.sr, 15) * 10)));
/** Level n takes 100 more than the one before it: 0, 100, 300, 600 … */
export function levelFor(xp: number): { level: number; from: number; to: number } {
  let level = 1;
  let from = 0;
  while (xp >= from + level * 100) from += level++ * 100;
  return { level, from, to: from + level * 100 };
}
