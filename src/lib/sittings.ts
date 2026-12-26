/* sittings.ts: when the player sat down and played, for History's week. What's known is the tries osu!mate saw
 * (attempts.ts), with everything that wasn't finished, and the scores osu! keeps, which only say when a
 * play was over. Both are laid on top of each other. Times are unix ms. */
import type { Outcome } from "./attempts";
import type { SkillPoint } from "./skills";
import type { Play } from "./types";

const MINUTE = 60_000;
/** without playing for so long it's another sitting */
export const GAP = 30 * MINUTE;
/** a score so soon after a try, or before its end, is of it */
const SAME = 1.5 * MINUTE;
/** how long a map is if nobody knows */
const USUAL = 2 * MINUTE;

/** A try, as short as it's needed here; `map` if it's in the library. */
export interface SitTry {
  md5: string;
  map: string | null;
  mode: number;
  rate: number;
  started: number;
  ended: number;
  outcome: Outcome;
}

/** One time through a map, or into it. */
export interface SitEvent {
  start: number;
  end: number;
  outcome: Outcome;
  mode: number;
  /** what was played, as in Play */
  map?: string;
  beatmap?: number;
  /** where it's known from; at least one of them */
  attempt?: SitTry;
  play?: Play;
}
/** The same for all at one difficulty. */
export const eventKey = ({ map, beatmap, attempt }: SitEvent): string => map ?? (beatmap === undefined ? attempt?.md5 ?? "" : `b${beatmap}`);

/** Everything played from one time until another, the first one first. */
export function sitEvents(plays: readonly Play[], tries: readonly SitTry[], lengthOf: (play: Play) => number | null, from: number, to: number): SitEvent[] {
  const within = (time: number): boolean => time >= from && time < to;
  const events = tries.filter(({ started }) => within(started)).map((attempt): SitEvent => ({
    start: attempt.started, end: Math.max(attempt.started, attempt.ended), outcome: attempt.outcome, mode: attempt.mode, map: attempt.map ?? undefined, attempt,
  }));
  for (const play of plays) {
    if (!within(play.date)) continue;
    const { map, beatmap, mode, date: end } = play;
    const outcome = play.failed ? "fail" : "pass";
    const seen = events.find((event) =>
      event.attempt && !event.play && event.mode === mode && event.outcome === outcome && Math.abs(event.end - end) <= SAME && (!map || !event.map || map === event.map));
    if (seen) Object.assign(seen, { play, map: seen.map ?? map, beatmap: seen.beatmap ?? beatmap });
    else events.push({ start: end - (lengthOf(play) ?? USUAL) / (play.rate ?? 1), end, outcome, mode, map, beatmap, play });
  }
  return events.sort((a, b) => a.start - b.start);
}

// ── sittings ──

export interface Sitting {
  start: number;
  end: number;
  /** ms spent in maps */
  playing: number;
  events: SitEvent[];
  passes: number;
  fails: number;
  quits: number;
  retries: number;
  /** different ones */
  maps: number;
}

/** ms in maps. Where two overlap (a guessed length can be wrong) it's only counted once. */
function inMaps(events: readonly Pick<SitEvent, "start" | "end">[]): number {
  let [sum, counted] = [0, -Infinity];
  for (const { start, end } of events) {
    sum += Math.max(0, end - Math.max(start, counted));
    counted = Math.max(counted, end);
  }
  return sum;
}

function sitting(events: SitEvent[]): Sitting {
  const ended = (how: Outcome): number => events.filter(({ outcome }) => outcome === how).length;
  return {
    start: events[0].start,
    end: Math.max(...events.map(({ end }) => end)),
    playing: inMaps(events),
    events,
    passes: ended("pass"), fails: ended("fail"), quits: ended("quit"), retries: ended("retry"),
    maps: new Set(events.map(eventKey)).size,
  };
}

/** Puts events (the first one first) into sittings. */
export function sittings(events: readonly SitEvent[], gap = GAP): Sitting[] {
  const groups: SitEvent[][] = [];
  let end = -Infinity;
  for (const event of events) {
    if (event.start - end >= gap) groups.push([]);
    groups[groups.length - 1].push(event);
    end = Math.max(end, event.end);
  }
  return groups.map(sitting);
}

/** What was played, the most often first, with the best pass of each. */
export function mapsOf(events: readonly SitEvent[]): { key: string; events: SitEvent[]; passes: number; best?: Play }[] {
  const maps = new Map<string, SitEvent[]>();
  for (const event of events) maps.set(eventKey(event), [...(maps.get(eventKey(event)) ?? []), event]);
  return [...maps].map(([key, own]) => {
    const passed = own.map(({ play }) => play).filter((play) => play && !play.failed) as Play[];
    const best = passed.length ? passed.reduce((top, play) => (play.acc > top.acc ? play : top)) : undefined;
    return { key, events: own, passes: own.filter(({ outcome }) => outcome === "pass").length, best };
  }).sort((a, b) => b.events.length - a.events.length || a.events[0].start - b.events[0].start);
}

// ── days and weeks, by the player's clock ──

/** Midnight before `time`, so many days later. Not a number of hours: there are days with 23 and 25. */
export function dayShift(time: number, days: number): number {
  const day = new Date(time);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days).getTime();
}
/** The Monday, so many weeks later. */
export const weekShift = (time: number, weeks: number): number => dayShift(time, 7 * weeks - ((new Date(time).getDay() + 6) % 7));
export const weekStart = (time: number): number => weekShift(time, 0);

export interface WeekSum extends Pick<Sitting, "playing" | "passes" | "fails" | "quits" | "retries" | "maps"> {
  sittings: number;
  /** on which there was one */
  days: number;
  tries: number;
  /** ms in maps in the longest of them */
  longest: number;
}

export function weekSum(list: readonly Sitting[]): WeekSum {
  const events = list.flatMap((one) => one.events);
  const all = (what: "playing" | "passes" | "fails" | "quits" | "retries"): number => list.reduce((sum, one) => sum + one[what], 0);
  return {
    playing: all("playing"), passes: all("passes"), fails: all("fails"), quits: all("quits"), retries: all("retries"),
    sittings: list.length,
    days: new Set(list.map(({ start }) => dayShift(start, 0))).size,
    tries: events.length,
    maps: new Set(events.map(eventKey)).size,
    longest: Math.max(0, ...list.map(({ playing }) => playing)),
  };
}

/** ms in maps on each day from a Monday on. What goes past midnight is of both days. */
export function byDay(list: readonly Sitting[], monday: number): number[] {
  const events = list.flatMap((one) => one.events);
  return Array.from({ length: 7 }, (_, day) => {
    const [from, to] = [dayShift(monday, day), dayShift(monday, day + 1)];
    const cut = events.map(({ start, end }) => ({ start: Math.max(start, from), end: Math.min(end, to) })).filter(({ start, end }) => end > start);
    return inMaps(cut.sort((a, b) => a.start - b.start));
  });
}

/** "1 h 35 min" */
export function spent(ms: number): string {
  const minutes = ms > 0 ? Math.max(1, Math.round(ms / MINUTE)) : 0;
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours && `${hours} h`, (rest || !hours) && `${rest} min`].filter(Boolean).join(" ");
}

/** What the skills were before a time; null if there was nothing yet. */
export const valuesAt = (points: readonly SkillPoint[], time: number): number[] | null => points.findLast(({ date }) => date < time)?.values ?? null;

/** Which skills went up between two times (their places in SkillPoint.values), from what to what. */
export function skillsMoved(points: readonly SkillPoint[], from: number, to: number): { index: number; before: number | null; after: number }[] {
  const old = valuesAt(points, from);
  return (valuesAt(points, to) ?? []).map((after, index) => ({ index, before: old ? old[index] : null, after })).filter(({ before, after }) => after > 0 && (before === null || after - before >= 0.005));
}
