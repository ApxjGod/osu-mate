/* coach.ts — keeps an eye on the plays as they come in: whether today's challenge, the roulette,
 * a course or a bingo line got done, which achievements that makes, and what everything is worth.
 * The rules are in lib/training; what's done is kept in lib/kept. */
import { api } from "./api";
import type { Attempt } from "./attempts";
import { missesOf, modKey, rowsOf, versusUsual, type Row } from "./insights";
import { historyEvents, historyNow, loadHistory, mapIndexOf } from "./history";
import { count, keep, kept, keptEvents } from "./kept";
import { weekStart } from "./sittings";
import { Emitter, events, store } from "./store";
import { cardOf, courseDone, dailyOf, dayKey, levelFor, levelOf, linesOf, meets, pool, streakOf, tiring, xpOf, type Condition, type Daily, type Level } from "./training";
import { follow } from "./tosu-follow";
import type { MapRow } from "./types";
import { webEvents, webMaps, type Source } from "./web-maps";
import { isOn } from "./web-rows";
import { toast } from "../ui/controls";
import { num } from "./format";
import { t } from "./i18n";

export interface Coach {
  mode: number;
  rows: Row[];
  level: Level | null;
  /** the maps things are picked from: osu!'s, or the library's */
  maps: MapRow[];
  source: Source;
  daily: Daily | null;
  tries: Attempt[];
}

export const coachEvents = new Emitter<{ coach: Coach }>();

let current: Coach | null = null;
let tries: Attempt[] = [];
/** the library's id behind a try's MD5 (null: not in the library) */
const byMd5 = new Map<string, string | null>();

export const coachNow = (): Coach | null => current;
export const mapOfTry = (md5: string): MapRow | undefined => {
  const i = mapIndexOf(byMd5.get(md5) ?? undefined);
  return i === undefined ? undefined : store.snap?.maps[i];
};

/** The ruleset suggestions are for: the library's, else the one played most. */
export function coachMode(): number {
  if (store.prefs.mode >= 0 && store.prefs.mode <= 3) return store.prefs.mode;
  const n = [0, 0, 0, 0];
  for (const p of historyNow()?.plays ?? []) if (p.mode >= 0 && p.mode <= 3) n[p.mode]++;
  return n.indexOf(Math.max(...n));
}

export interface Achievement {
  id: string;
  name: () => string;
  what: () => string;
  goal: number;
  now: (c: Coach) => number;
}

const passes = (c: Coach) => c.rows.filter((r) => !r.play.failed);
const best = (v: number[]) => v.reduce((a, b) => Math.max(a, b), 0);
const tallyOf = (k: string) => Object.entries(kept("tally")).reduce((n, [key, v]) => (key.split(":")[0] === k ? n + v : n), 0);

export const ACHIEVEMENTS: Achievement[] = [
  { id: "plays100", name: () => t("Warmed up"), what: () => t("{n} plays", { n: 100 }), goal: 100, now: (c) => c.rows.length },
  { id: "plays1000", name: () => t("Regular"), what: () => t("{n} plays", { n: num(1000) }), goal: 1000, now: (c) => c.rows.length },
  { id: "plays5000", name: () => t("Part of the furniture"), what: () => t("{n} plays", { n: num(5000) }), goal: 5000, now: (c) => c.rows.length },
  { id: "maps100", name: () => t("Explorer"), what: () => t("{n} different maps passed", { n: 100 }), goal: 100, now: (c) => new Set(passes(c).map((r) => r.key)).size },
  { id: "maps500", name: () => t("Cartographer"), what: () => t("{n} different maps passed", { n: 500 }), goal: 500, now: (c) => new Set(passes(c).map((r) => r.key)).size },
  { id: "library1000", name: () => t("Collector"), what: () => t("{n} sets in your library", { n: num(1000) }), goal: 1000, now: () => store.snap?.sets.length ?? 0 },
  { id: "clean10", name: () => t("Spotless"), what: () => t("{n} maps without a miss", { n: 10 }), goal: 10, now: (c) => new Set(passes(c).filter((r) => missesOf(r.play) === 0).map((r) => r.key)).size },
  { id: "ss1", name: () => t("Perfectionist"), what: () => t("A 100% score"), goal: 1, now: (c) => passes(c).filter((r) => r.play.acc >= 1).length },
  { id: "long", name: () => t("Marathon runner"), what: () => t("Pass a map of ten minutes or more"), goal: 10, now: (c) => Math.floor(best(passes(c).map((r) => r.length)) / 60_000) },
  { id: "night", name: () => t("Night owl"), what: () => t("{n} passes after midnight", { n: 25 }), goal: 25, now: (c) => passes(c).filter((r) => new Date(r.play.date).getHours() < 5).length },
  { id: "early", name: () => t("Early bird"), what: () => t("{n} passes before nine in the morning", { n: 10 }), goal: 10, now: (c) => passes(c).filter((r) => { const h = new Date(r.play.date).getHours(); return h >= 5 && h < 9; }).length },
  { id: "mods", name: () => t("Mix and match"), what: () => t("Pass maps with {n} different mod combinations", { n: 6 }), goal: 6, now: (c) => new Set(passes(c).map((r) => modKey(r.play))).size },
  { id: "daily1", name: () => t("First challenge"), what: () => t("Do a daily challenge"), goal: 1, now: () => kept("daily").length },
  { id: "daily7", name: () => t("A whole week"), what: () => t("Daily challenges {n} days in a row", { n: 7 }), goal: 7, now: () => longest(kept("daily")) },
  { id: "daily30", name: () => t("Unstoppable"), what: () => t("Daily challenges {n} days in a row", { n: 30 }), goal: 30, now: () => longest(kept("daily")) },
  { id: "bingo1", name: () => t("Bingo!"), what: () => t("Finish a line on the weekly card"), goal: 1, now: () => tallyOf("bingo") },
  { id: "course1", name: () => t("Graduate"), what: () => t("Finish a course"), goal: 1, now: () => kept("tally").courses ?? 0 },
  { id: "practice60", name: () => t("Hard worker"), what: () => t("An hour in practice mode"), goal: 60, now: () => kept("tally").practice ?? 0 },
  { id: "quiz10", name: () => t("Name that tune"), what: () => t("{n} right answers in a row in the quiz", { n: 10 }), goal: 10, now: () => kept("tally").quizBest ?? 0 },
  { id: "roulette5", name: () => t("Lucky"), what: () => t("{n} roulette maps done", { n: 5 }), goal: 5, now: () => kept("tally").roulette ?? 0 },
];

/** the longest run of days ever */
function longest(days: readonly string[]): number {
  let top = 0;
  for (const d of days) top = Math.max(top, streakOf(days, new Date(`${d}T12:00:00`).getTime()));
  return top;
}

/** The week's card and what's done on it. */
export function bingoNow(c: Coach): { card: ReturnType<typeof cardOf>; have: number[]; lines: number[][]; week: number } {
  const week = weekStart(Date.now());
  const rows = c.rows.filter((r) => r.play.date >= week);
  const card = cardOf(dayKey(week));
  const level = c.level ?? { comfort: 3, peak: 4, from: 0 };
  const have = card.map((x) => Math.min(x.n, x.done(rows, level)));
  return { card, have, lines: linesOf(card.map((x, i) => have[i] >= x.n)), week };
}

export interface Experience extends ReturnType<typeof levelFor> {
  xp: number;
  passes: number;
  /** what the newest pass gave */
  last: number;
}
let experience: { of: unknown; maps: unknown; now: Experience } | null = null;
/** The level: from every pass there's a score of, in all game modes. */
export function xpNow(): Experience {
  const h = historyNow();
  const snap = store.snap;
  if (experience && experience.of === h && experience.maps === snap) return experience.now;
  const rows = h && snap ? [0, 1, 2, 3].flatMap((mode) => rowsOf(h, mode, snap.maps, snap.sets, mapIndexOf)).filter((r) => xpOf(r) > 0) : [];
  const xp = rows.reduce((s, r) => s + xpOf(r), 0);
  const newest = rows.reduce<(typeof rows)[number] | null>((a, r) => (!a || r.play.date > a.play.date ? r : a), null);
  const now = { xp, ...levelFor(xp), passes: rows.length, last: newest ? xpOf(newest) : 0 };
  experience = { of: h, maps: snap, now };
  return now;
}

let levelBefore = 0;
function watchLevel(quiet: boolean): void {
  const { level } = xpNow();
  if (!quiet && levelBefore && level > levelBefore) toast(t("Level up! You're level {n} now.", { n: num(level) }), { kind: "success", timeout: 6000 });
  levelBefore = level;
}

/** What the plays so far have got done; `quiet`: catching up at the start, one message at most. */
function settle(c: Coach, quiet: boolean): void {
  const today = dayKey(Date.now());
  if (c.daily && !kept("daily").includes(today)) {
    const { map, acc } = c.daily;
    if (c.rows.some((r) => isOn(r, map.id) && !r.play.failed && r.play.acc >= acc && dayKey(r.play.date) === today)) {
      keep("daily", [...kept("daily"), today]);
      count("daily");
      toast(t("Daily challenge done. Streak: {n}", { n: num(streakOf(kept("daily"), Date.now())) }), { kind: "success" });
    }
  }
  const spin = kept("roulette");
  if (spin && !spin.done && c.rows.some((r) => isOn(r, spin.map) && r.play.date >= spin.at && meets(r, spin.condition as Condition))) {
    keep("roulette", { ...spin, done: Date.now() });
    count("roulette");
    toast(t("Roulette map done"), { kind: "success" });
  }
  for (const course of kept("courses")) {
    if (course.mode !== c.mode) continue;
    const n = courseDone(course.maps, c.rows, course.created);
    const key = `course:${course.id}`;
    const had = kept("tally")[key] ?? 0;
    if (n > had) {
      count(key, n - had);
      if (n === course.maps.length) count("courses");
      toast(n === course.maps.length ? t("Course finished") : t("Next map of the course unlocked"), { kind: "success" });
    }
  }
  const { lines, week } = bingoNow(c);
  const key = `bingo:${dayKey(week)}`;
  const had = kept("tally")[key] ?? 0;
  if (lines.length > had) {
    count(key, lines.length - had);
    toast(t("Bingo! A line on this week's card"), { kind: "success" });
  }
  const got = kept("achieved");
  const fresh = ACHIEVEMENTS.filter((a) => !(a.id in got) && a.now(c) >= a.goal);
  if (fresh.length) {
    keep("achieved", { ...got, ...Object.fromEntries(fresh.map((a) => [a.id, Date.now()])) });
    if (!quiet || fresh.length === 1) for (const a of fresh.slice(0, 3)) toast(t("Achievement: {name}", { name: a.name() }), { kind: "success" });
    else toast(t("{n} achievements for what you've already done. See Training.", { n: num(fresh.length) }), { kind: "success", timeout: 6000 });
  }
}

let first = true;
let busy = false;
/** Works it all out again from the plays and the library. */
export function refreshCoach(): void {
  const h = historyNow();
  const snap = store.snap;
  if (!h || !snap || busy) return;
  const mode = coachMode();
  const rows = rowsOf(h, mode, snap.maps, snap.sets, mapIndexOf);
  const level = levelOf(rows, Date.now());
  const web = webMaps(mode);
  const maps = web.source === "web" ? web.rows : web.source === "loading" ? [] : pool(snap.maps, mode);
  // the day's own plays don't change its challenge
  const before = rows.filter((r) => dayKey(r.play.date) !== dayKey(Date.now()));
  const then = levelOf(before, Date.now());
  current = { mode, rows, level, maps, source: web.source, daily: then ? dailyOf(maps, before, then, `${dayKey(Date.now())}/${mode}`) : null, tries };
  busy = true;
  settle(current, first);
  watchLevel(first);
  busy = false;
  first = false;
  coachEvents.emit("coach", current);
}

async function loadTries(): Promise<void> {
  tries = await api.attemptsSince(0).catch(() => []);
  const unknown = [...new Set(tries.map((a) => a.md5))].filter((m) => !byMd5.has(m));
  // a handful at a time: there can be hundreds
  for (let i = 0; i < unknown.length; i += 8) await Promise.all(unknown.slice(i, i + 8).map(async (m) => byMd5.set(m, await api.mapByMd5(m).catch(() => null))));
}

/** Whether this sitting has gone on long and the accuracy is dropping. */
export function tiredNow(): boolean {
  const c = current;
  if (!c) return false;
  const diffs = versusUsual(c.rows);
  const sitting: { at: number; diff: number }[] = [];
  let last = Date.now();
  for (let i = 0; i < c.rows.length; i++) {
    if (last - c.rows[i].play.date > 30 * 60_000) break;
    last = c.rows[i].play.date;
    sitting.unshift({ at: last, diff: diffs[i] });
  }
  return tiring(sitting, Date.now());
}

/** once a sitting: a word when it's gone on long and the accuracy is dropping */
let rested = 0;
function watchBreaks(): void {
  if (store.prefs.breakReminder === false || Date.now() - rested < 90 * 60_000 || !tiredNow()) return;
  rested = Date.now();
  toast(t("You've played for over an hour and your accuracy is dropping. A short break may help."), { timeout: 12_000 });
}

export function initCoach(): void {
  const again = () => void loadTries().then(refreshCoach);
  historyEvents.on("history", () => {
    refreshCoach();
    watchBreaks();
  });
  events.on("library", () => {
    byMd5.clear();
    again();
  });
  events.on("prefs", (p) => ("mode" in p || "onlyMine" in p) && refreshCoach());
  webEvents.on("rows", () => refreshCoach());
  follow.bus.on("attempt", again);
  keptEvents.on("kept", (k) => {
    if (current && !busy && (k === "courses" || k === "roulette" || k === "later")) coachEvents.emit("coach", current);
  });
  void loadHistory().then(again, () => {});
}
