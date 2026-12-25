/* companion.ts — the companion window's rules: its settings, and what it works out from the plays
 * (src/companion.ts shows it, lib/companion-feed sends what only the main window knows). Pure. */
import type { LivePlay, PpHits, UiPrefs } from "./types";
import { givesPp } from "./pp";

export const PARTS = ["now", "stats", "last", "trend", "gains", "goal", "daily", "next", "pool", "recent"] as const;
export type CompanionPart = (typeof PARTS)[number];
export type CompanionSize = "mini" | "normal" | "full";
export type Corner = "tl" | "tr" | "bl" | "br";
export type NextFrom = "level" | "later" | "practice";
export type GoalKind = "maps" | "minutes" | "xp";
/** the corner of the window that stays put, in the screen's pixels */
export interface CompanionAt { right: boolean; bottom: boolean; x: number; y: number }

export interface CompanionPrefs {
  size: CompanionSize;
  corner: Corner;
  /** where it was dragged to; null: in its corner */
  at: CompanionAt | null;
  parts: Record<CompanionPart, boolean>;
  next: NextFrom;
  goal: { kind: GoalKind; n: number };
  /** 0.3–1 */
  opacity: number;
  /** 0.8–1.6 */
  scale: number;
  /** out of sight while a map is played */
  hide: boolean;
  /** clicks go through to the game unless Ctrl is held */
  through: boolean;
  /** a new play comes in with an animation */
  motion: boolean;
  /** a word after this many minutes without a pause, or when the accuracy drops */
  breaks: boolean;
  breakAfter: number;
}

export const DEFAULT_COMPANION: CompanionPrefs = {
  size: "normal",
  corner: "br",
  at: null,
  parts: { now: true, stats: true, last: true, trend: true, gains: true, goal: true, daily: true, next: true, pool: true, recent: true },
  next: "level",
  goal: { kind: "maps", n: 10 },
  opacity: 1,
  scale: 1,
  hide: true,
  through: true,
  motion: true,
  breaks: false,
  breakAfter: 60,
};

/** The goal offered for each kind, and the steps its amount goes in. */
export const GOAL_KINDS: Record<GoalKind, { n: number; step: number; max: number }> = {
  maps: { n: 10, step: 1, max: 200 },
  minutes: { n: 60, step: 5, max: 600 },
  xp: { n: 500, step: 50, max: 10_000 },
};

/** The settings, with what's new or missing filled in. */
export function companionPrefs(p: Pick<UiPrefs, "companionWindow">): CompanionPrefs {
  const own = p.companionWindow ?? {};
  return { ...DEFAULT_COMPANION, ...own, parts: { ...DEFAULT_COMPANION.parts, ...own.parts }, goal: { ...DEFAULT_COMPANION.goal, ...own.goal } };
}

export const cornerOf = (c: Corner): { right: boolean; bottom: boolean } => ({ right: c[1] === "r", bottom: c[0] === "b" });

/** A map to play next, wherever it comes from. */
export interface NextMap {
  /** the library's id, or osu!'s (web-rows webId) */
  key: string;
  title: string;
  artist: string;
  version: string;
  stars: number;
  /** ms, 0 when unknown */
  length: number;
  mods: string[];
  set: number;
  beatmap: number;
  /** the library's id, when it's there */
  map: string | null;
  /** the background's key in lazer's files, when it's in the library */
  bg: string | null;
  /** what it practises */
  skill?: string;
}

/** What the main window knows and the companion shows. */
export interface CompanionFeed {
  next: Record<NextFrom, NextMap[]>;
  daily: { map: NextMap; acc: number; done: boolean; streak: number } | null;
  xp: { level: number; from: number; to: number; xp: number };
  /** osu!'s top plays by ruleset; none when osu!mate isn't logged in */
  tops: Record<number, Top[]>;
  /** the last goes of a long sitting got worse */
  tired: boolean;
}

export interface Top { beatmap: number; pp: number; date: number }

/** what the companion asks the main window to do */
export type CompanionAsk =
  | { do: "hello" }
  | { do: "set"; prefs: Partial<CompanionPrefs> }
  | { do: "settings" }
  | { do: "skills" }
  | { do: "osu" | "page" | "later"; map: NextMap };

// ── from the plays ────────────────────────────────────────────────────────

/** As lib/training xpOf: 10 a star. */
export const playXp = (p: Pick<LivePlay, "stars">): number => (p.stars && p.stars > 0 ? Math.max(1, Math.round(Math.min(p.stars, 15) * 10)) : 0);

export const missesOfPlay = (p: Pick<LivePlay, "statistics">): number => p.statistics?.miss ?? 0;

/** The play as pp.rs wants it. */
export function ppHits(p: Pick<LivePlay, "statistics" | "combo">): PpHits {
  const s = p.statistics ?? {};
  return { great: s.great ?? 0, good: s.good ?? 0, ok: s.ok ?? 0, meh: s.meh ?? 0, miss: s.miss ?? 0, tinyMiss: s.small_tick_miss ?? 0, combo: p.combo };
}

const PP_MODS = new Set(["EZ", "NF", "HD", "HR", "FL"]);
/** The mods pp.rs knows (the rate goes on its own). */
export const ppMods = (mods: readonly string[]): string[] => mods.filter((m) => PP_MODS.has(m));

/** mods osu! gives no pp with */
const UNRANKED = new Set(["RX", "AP", "AT", "CN", "SO", "TP", "DA", "RD", "WU", "WD", "AS", "MR", "CS", "HO", "IN", "WG", "TR", "DF", "GR", "BR", "BU", "SI", "MG", "RP", "FF", "SG", "AD", "DP", "ST", "SW", "NS", "TD"]);
/** Whether osu! would count the play's pp: a ranked map, usual mods at their usual speed. */
export function countsForPp(p: Pick<LivePlay, "status" | "mods" | "rate" | "beatmap">): boolean {
  if (!p.beatmap || p.status === null || !givesPp(p.status) || p.mods.some((m) => UNRANKED.has(m))) return false;
  return p.rate === null || p.rate === 1 || p.rate === 1.5 || p.rate === 0.75;
}

const weighted = (pp: number[]): number => pp.sort((a, b) => b - a).slice(0, 100).reduce((sum, v, i) => sum + v * 0.95 ** i, 0);

/** About how much the session's plays add to the pp total: the top plays without them against with
 * them, the best on each map. */
export function ppGain(tops: readonly Top[], session: readonly { beatmap: number; pp: number }[], start: number): number {
  const best = new Map<number, number>();
  for (const x of tops) if (x.date < start) best.set(x.beatmap, Math.max(best.get(x.beatmap) ?? 0, x.pp));
  const before = weighted([...best.values()]);
  for (const x of session) best.set(x.beatmap, Math.max(best.get(x.beatmap) ?? 0, x.pp));
  return Math.max(0, weighted([...best.values()]) - before);
}

/** The accuracy of the last plays against the ones before them (0–1 scale); null with too few. */
export function drift(acc: readonly number[], last = 5): number | null {
  if (acc.length < last + 3) return null;
  const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  return mean(acc.slice(-last)) - mean(acc.slice(0, -last));
}

/** A line through accuracies (oldest first) in a box, as SVG path data and its points. */
export function trendLine(acc: readonly number[], width: number, height: number): { path: string; dots: [number, number][] } {
  const lo = Math.min(...acc);
  const span = Math.max(Math.max(...acc) - lo, 0.02);
  const dots = acc.map((a, i): [number, number] => [
    Math.round((acc.length > 1 ? (i / (acc.length - 1)) * width : width / 2) * 10) / 10,
    Math.round((height - ((a - lo) / span) * height) * 10) / 10,
  ]);
  return { path: dots.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(""), dots };
}

/** How far today's goal is, from today's plays. */
export function goalNow(kind: GoalKind, today: readonly LivePlay[]): number {
  if (kind === "maps") return new Set(today.map((p) => p.md5)).size;
  if (kind === "xp") return today.reduce((n, p) => n + playXp(p), 0);
  return Math.floor(today.reduce((n, p) => n + (p.length ?? 0) / (p.rate ?? 1), 0) / 60_000);
}

/** a pause this long is a break */
const PAUSE = 20 * 60_000;
/** Minutes played without a break up to now (plays newest first); 0 when resting. */
export function sittingFor(plays: readonly Pick<LivePlay, "date">[], now: number): number {
  let at = now;
  for (const p of plays) {
    if (at - p.date > PAUSE) break;
    at = p.date;
  }
  return Math.floor((now - at) / 60_000);
}

/** The next map: the first that wasn't skipped or played already. Everything skipped: from the top. */
export function nextOf(list: readonly NextMap[], skipped: ReadonlySet<string>, played: readonly LivePlay[]): NextMap | null {
  const done = (m: NextMap) => played.some((p) => (!!m.map && p.map === m.map) || (!!m.beatmap && p.beatmap === m.beatmap));
  const open = list.filter((m) => !done(m));
  return open.find((m) => !skipped.has(m.key)) ?? open[0] ?? null;
}
