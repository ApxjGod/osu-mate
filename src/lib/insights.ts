/* insights.ts — what the play history says once enough of it is there: when you play best, what
 * mods do to you, old top plays that would fall now, firsts, a year in numbers. Pure: plays joined
 * with their maps go in (rowsOf), numbers come out. */
import type { History, MapRow, Play, SetRow } from "./types";

export interface Row {
  play: Play;
  /** without the mods */
  sr: number;
  bpm: number;
  length: number;
  ar: number;
  title: string;
  artist: string;
  version: string;
  creator: string;
  /** one difficulty, whatever it's known by */
  key: string;
  map?: MapRow;
}

/** One ruleset's plays with what they're on, newest first; ones on maps nobody knows are left out. */
export function rowsOf(h: Pick<History, "plays" | "beatmaps">, mode: number, maps: readonly MapRow[], sets: readonly SetRow[], mapIndex: (id: string | undefined) => number | undefined): Row[] {
  const out: Row[] = [];
  for (const play of h.plays) {
    if (play.mode !== mode) continue;
    const i = mapIndex(play.map);
    const map = i === undefined ? undefined : maps[i];
    if (map) {
      const set = sets[map.set];
      out.push({ play, sr: map.sr, bpm: map.bpm, length: map.length, ar: map.ar, title: set.title, artist: set.artist, version: map.version, creator: set.creator, key: map.id, map });
      continue;
    }
    const o = play.beatmap === undefined ? undefined : h.beatmaps[play.beatmap];
    if (o) out.push({ play, sr: o.sr, bpm: 0, length: o.length, ar: 0, title: o.title, artist: o.artist, version: o.version, creator: o.creator, key: `b${o.id}` });
  }
  return out;
}

export const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / (v.length || 1);

/** How far each play is above or below what this player usually gets at that star rating (accuracy,
 * 0–1): hard maps don't count against the hour they were played in. A straight line through all
 * plays is enough for that. */
export function versusUsual(rows: readonly Row[]): number[] {
  if (rows.length < 2) return rows.map(() => 0);
  const mx = mean(rows.map((r) => r.sr));
  const my = mean(rows.map((r) => r.play.acc));
  let xy = 0;
  let xx = 0;
  for (const r of rows) {
    xy += (r.sr - mx) * (r.play.acc - my);
    xx += (r.sr - mx) ** 2;
  }
  const slope = xx ? xy / xx : 0;
  return rows.map((r) => r.play.acc - (my + slope * (r.sr - mx)));
}

export interface Bucket {
  plays: number;
  /** accuracy against the usual, 0–1 */
  diff: number;
}

/** plays an hour or a day needs before it can be called the best */
export const ENOUGH = 8;

/** By hour of the day (in blocks of two) and by weekday (Monday first). */
export function when(rows: readonly Row[]): { hours: Bucket[]; days: Bucket[]; bestHour: number | null; bestDay: number | null } {
  const diffs = versusUsual(rows);
  const group = (n: number, at: (d: Date) => number): Bucket[] => {
    const g: number[][] = Array.from({ length: n }, () => []);
    rows.forEach((r, i) => g[at(new Date(r.play.date))].push(diffs[i]));
    return g.map((v) => ({ plays: v.length, diff: v.length ? mean(v) : 0 }));
  };
  const best = (b: Bucket[]): number | null => {
    let at: number | null = null;
    b.forEach((x, i) => { if (x.plays >= ENOUGH && (at === null || x.diff > b[at].diff)) at = i; });
    return at;
  };
  const hours = group(12, (d) => Math.floor(d.getHours() / 2));
  const days = group(7, (d) => (d.getDay() + 6) % 7);
  return { hours, days, bestHour: best(hours), bestDay: best(days) };
}

/** mods that don't change how a map plays */
const PLAIN = new Set(["CL", "NF", "SD", "PF", "SO", "TD", "MR"]);
/** "HDDT", "NM": what a play's mods come to */
export function modKey(p: Pick<Play, "mods">): string {
  const m = (p.mods ?? []).filter((x) => !PLAIN.has(x)).map((x) => (x === "NC" ? "DT" : x === "DC" ? "HT" : x)).sort();
  return m.length ? m.join("") : "NM";
}

export interface ModLine {
  mods: string;
  plays: number;
  acc: number;
  sr: number;
  /** the mean of its three best */
  pp: number;
  top: number;
}

/** What you do with each mod, the ones worth the most pp first. */
export function modReport(rows: readonly Row[], least = 3): ModLine[] {
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.play.failed) continue;
    const k = modKey(r.play);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by]
    .filter(([, v]) => v.length >= least)
    .map(([mods, v]) => {
      const pp = v.map((r) => r.play.pp ?? 0).sort((a, b) => b - a).slice(0, 3);
      return { mods, plays: v.length, acc: mean(v.map((r) => r.play.acc)), sr: mean(v.map((r) => r.sr)), pp: mean(pp), top: v.filter((r) => r.play.top !== undefined && r.play.top <= 100).length };
    })
    .sort((a, b) => b.pp - a.pp);
}

export const missesOf = (p: Pick<Play, "hits">): number => p.hits?.miss ?? 0;

/** Top plays that have aged: at least `days` old, with something left to gain. The heaviest ones
 * come first: what they weigh now times how much of the accuracy or combo was left on the table. */
export function agedTops(rows: readonly Row[], now: number, days = 180): Row[] {
  const usual = mean(rows.filter((r) => !r.play.failed && now - r.play.date < 90 * 86_400_000).map((r) => r.play.acc)) || 1;
  const seen = new Set<string>();
  return rows
    .filter((r) => r.play.top !== undefined && r.play.pp && now - r.play.date >= days * 86_400_000 && (missesOf(r.play) > 0 || r.play.acc < Math.min(0.99, usual + 0.01)))
    .map((r) => ({ r, gain: r.play.pp! * 0.95 ** (r.play.top! - 1) * (0.2 + Math.min(1, missesOf(r.play) / 5) + (1 - r.play.acc) * 5) }))
    .sort((a, b) => b.gain - a.gain)
    .map((x) => x.r)
    .filter((r) => !seen.has(r.key) && seen.add(r.key));
}

export interface Milestone {
  kind: "pp" | "stars" | "mod" | "ss";
  value: number;
  mods?: string;
  row: Row;
}

/** Firsts, oldest first, as far back as the plays go. */
export function milestones(rows: readonly Row[]): Milestone[] {
  const old = rows.filter((r) => !r.play.failed).sort((a, b) => a.play.date - b.play.date);
  const out: Milestone[] = [];
  let pp = 0;
  let sr = 0;
  let ss = false;
  const mods = new Set<string>();
  for (const row of old) {
    const p = Math.floor((row.play.pp ?? 0) / 50) * 50;
    if (p > pp) out.push({ kind: "pp", value: (pp = p), row });
    // the star rating without mods says nothing about a pass with them
    const s = modKey(row.play) === "NM" || modKey(row.play) === "HD" ? Math.floor(row.sr) : 0;
    if (s > sr) out.push({ kind: "stars", value: (sr = s), row });
    if (!ss && row.play.acc >= 1) (ss = true), out.push({ kind: "ss", value: 1, row });
    for (const m of ["HD", "HR", "DT", "FL"])
      if (!mods.has(m) && modKey(row.play).includes(m) && missesOf(row.play) === 0) mods.add(m), out.push({ kind: "mod", value: 0, mods: m, row });
  }
  return out;
}

export interface Year {
  year: number;
  plays: number;
  maps: number;
  /** ms in maps */
  time: number;
  acc: number;
  best: Row[];
  /** the most played difficulty and how often */
  most: { row: Row; plays: number } | null;
  mapper: { name: string; plays: number } | null;
  months: number[];
  days: number;
}

export function yearOf(rows: readonly Row[], year: number): Year {
  const mine = rows.filter((r) => new Date(r.play.date).getFullYear() === year);
  const top = <T>(of: (r: Row) => T | "") => {
    const c = new Map<T, number>();
    for (const r of mine) {
      const k = of(r);
      if (k !== "") c.set(k as T, (c.get(k as T) ?? 0) + 1);
    }
    return [...c].sort((a, b) => b[1] - a[1])[0];
  };
  const most = top((r) => r.key);
  const mapper = top((r) => r.creator);
  const months = Array<number>(12).fill(0);
  for (const r of mine) months[new Date(r.play.date).getMonth()]++;
  const seen = new Set<string>();
  return {
    year,
    plays: mine.length,
    maps: new Set(mine.map((r) => r.key)).size,
    time: mine.reduce((a, r) => a + r.length / (r.play.rate ?? 1), 0),
    acc: mean(mine.map((r) => r.play.acc)),
    best: mine.filter((r) => r.play.pp && !r.play.failed).sort((a, b) => b.play.pp! - a.play.pp!).filter((r) => !seen.has(r.key) && seen.add(r.key)).slice(0, 5),
    most: most ? { row: mine.find((r) => r.key === most[0])!, plays: most[1] } : null,
    mapper: mapper ? { name: mapper[0] as string, plays: mapper[1] } : null,
    months,
    days: new Set(mine.map((r) => new Date(r.play.date).toDateString())).size,
  };
}

/** Good scores nobody has touched in a year (each difficulty once), best first. */
export function gems(rows: readonly Row[], now: number, days = 365): Row[] {
  const by = new Map<string, Row[]>();
  for (const r of rows) by.set(r.key, [...(by.get(r.key) ?? []), r]);
  return [...by.values()]
    .filter((v) => v.every((r) => now - r.play.date >= days * 86_400_000))
    .map((v) => v.filter((r) => !r.play.failed).sort((a, b) => b.play.acc - a.play.acc)[0])
    .filter((r) => r && r.play.rank >= 3)
    .sort((a, b) => (b.play.pp ?? 0) - (a.play.pp ?? 0) || b.play.acc - a.play.acc);
}

// ── pp ────────────────────────────────────────────────────────────────────

/** osu!'s weighting: each play counts 95 % of the one above it. */
export const weighted = (pps: readonly number[]): number => [...pps].sort((a, b) => b - a).reduce((s, p, i) => s + p * 0.95 ** i, 0);

/** The best pp on each difficulty, highest first (osu! counts a map once). */
export function bestPp(rows: readonly Row[]): { key: string; pp: number }[] {
  const by = new Map<string, number>();
  for (const r of rows) if (r.play.pp && !r.play.failed && r.play.top !== undefined) by.set(r.key, Math.max(by.get(r.key) ?? 0, r.play.pp));
  return [...by].map(([key, pp]) => ({ key, pp })).sort((a, b) => b.pp - a.pp);
}

/** The total after scoring `pp` (on a map of the list with `key`: it replaces that play). What the
 * list doesn't explain of the total now (the bonus for many ranked plays, and plays past the end
 * of the list) stays as it is. */
export function totalAfter(best: readonly { key: string; pp: number }[], total: number, pp: number, key?: string): number {
  const now = weighted(best.map((b) => b.pp));
  const old = best.find((b) => b.key === key);
  if (old && old.pp >= pp) return total;
  return total - now + weighted([...best.filter((b) => b !== old).map((b) => b.pp), pp]);
}

/** How many new plays of `pp` each it takes to reach `target`; null when even 100 don't do it. */
export function playsFor(best: readonly { key: string; pp: number }[], total: number, pp: number, target: number): number | null {
  const now = weighted(best.map((b) => b.pp));
  const list = best.map((b) => b.pp);
  for (let n = 0; n <= 100; n++) {
    if (total - now + weighted(list) >= target) return n;
    list.push(pp);
  }
  return null;
}

/** The songs of a mood, from what a chart and its tags say: how fast, how dense, how it's tagged. */
export type Mood = "chill" | "hype" | "sad";
const WORDS: Record<Mood, RegExp> = {
  chill: /\b(chill|lofi|lo-fi|ambient|acoustic|piano|jazz|bossa|calm|relax\w*|instrumental|downtempo|city ?pop)\b/i,
  hype: /\b(hardcore|speedcore|hardstyle|drum ?(and|&|n'?) ?bass|dnb|metal|rock|dubstep|edm|gabber|happy ?hardcore|eurobeat|trance|hyper\w*|rave)\b/i,
  sad: /\b(sad|ballad|melancholy|melancholic|emotional|tears?|goodbye|farewell|lonely|loneliness|slow|requiem|namida|sayonara)\b/i,
};
export function moodScore(set: Pick<SetRow, "tags" | "title" | "source">, bpm: number, mood: Mood): number {
  const said = WORDS[mood].test(`${set.title} ${set.tags ?? ""}`) ? 2 : 0;
  if (!bpm) return said;
  const speed = mood === "hype" ? (bpm >= 170 ? 1 : bpm < 130 ? -1 : 0) : bpm <= 125 ? 1 : bpm >= 160 ? -1 : 0;
  // a slow song alone isn't a sad one
  return mood === "sad" ? (said ? said + speed : 0) : said + speed;
}
