/* obs-parts.ts: what the pages for OBS (src/obs) are told by the app, in parts that are each sent anew when they
 * change. Most come from the window (views/stream/feed.ts, by way of src-tauri/src/overlay.rs); the keys and the
 * pulse come from Rust. docs/OBS.md describes them for others. */
import { type Attempt, progress, stopSpot, tally } from "./attempts";
import type { HudPrefs } from "./hud-layout";
import { SESSION_GAP } from "./live";
import type { VisPrefs } from "./types";

/** Null for a part there's nothing of. */
export type Parts = {
  [Name in keyof Told]: Told[Name] | null;
};
interface Told {
  config: ObsConfig;
  map: ObsMap;
  tries: ObsTries;
  player: ObsPlayer;
  session: ObsSession;
  cue: ObsCue;
  keymap: ObsKeymap;
  keys: ObsKeys;
  heart: ObsHeart;
}
export type PartName = keyof Parts;

export interface ObsConfig {
  /** where tosu is */
  tosu: string;
  lang: "en" | "de";
  accent: string;
  reduceMotion: boolean;
  vis: VisPrefs;
  hud: HudPrefs;
}

/** Of a map or a song. The files are by their keys, under /obs/art and /obs/audio; beats and kiai are ms. */
interface Song {
  title: string;
  artist: string;
  version: string;
  bg: string | null;
  audio: string | null;
  beats: number[];
  kiai: number[];
}

/** The map that's on in osu!. */
export interface ObsMap extends Song {
  md5: string;
  /** in the library; null if it isn't */
  id: string | null;
  creator: string;
  mode: number;
  /** in osu!mania */
  keys: number | null;
  dan: string | null;
  /** what there's most of first */
  patterns: string[];
  /** and with Double Time and Half Time */
  sr: number | null;
  srDt: number | null;
  srHt: number | null;
  bpm: number;
  /** ms */
  length: number;
  best: ObsBest | null;
}
export interface ObsBest {
  score: number;
  accuracy: number;
  rank: string | null;
  pp: number | null;
}

/** The song in osu!mate, for when osu! doesn't play. */
export interface ObsPlayer extends Song {
  playing: boolean;
  rate: number;
  /** it was at `pos` s at `at`, unix ms */
  pos: number;
  at: number;
}

/** Everything tried on the map. Places are of 1. */
export interface ObsTries {
  md5: string;
  count: number;
  passes: number;
  fails: number;
  left: number;
  /** where those without a pass ended */
  ends: number[];
  furthest: number | null;
  /** the part most end in, ms */
  spot: { a: number; b: number; stops: number } | null;
  /** tries since the last pass */
  sincePass: number;
  best: ObsBest | null;
}

export interface ObsSession {
  /** unix ms */
  start: number;
  tries: number;
  passes: number;
  fails: number;
  left: number;
  clips: number;
  /** the last ones, the first of them first */
  line: ObsSessionTry[];
  /** the best plays */
  top: ObsSessionPlay[];
  /** the map that was tried most */
  costly: { title: string; version: string; bg: string | null; tries: number; fails: number; minutes: number; passed: boolean } | null;
}
export interface ObsSessionTry {
  md5: string;
  at: number;
  outcome: Attempt["outcome"];
  /** how far, of 1 */
  got: number;
}
export interface ObsSessionPlay {
  title: string;
  version: string;
  bg: string | null;
  rank: string | null;
  accuracy: number;
  pp: number | null;
  fc: boolean;
  /** the best on the map so far */
  best: boolean;
}

/** Something that's to be shown at once; the number is another one each time. */
export interface ObsCue {
  n: number;
  kind: "card" | "session";
}

/** Which keys play osu!. A key is its number on the keyboard. */
export interface ObsKeymap {
  /** by "mania/4", "taiko/0" and so on: for each column or button its keys */
  map: Record<string, number[][]>;
  names: Record<string, string>;
}
export interface ObsKeys {
  down: number[];
  /** how often each was pressed */
  count: Record<string, number>;
}
export interface ObsHeart {
  bpm: number;
  contact: boolean | null;
  at: number;
}

// ── the parts that are worked out ──

/** More pp is better, or the higher score where it isn't known. */
export function better(one: Pick<Attempt, "pp" | "score">, than: Pick<Attempt, "pp" | "score">): boolean {
  const more = (one.pp !== null && than.pp !== null && one.pp - than.pp) || one.score - than.score;
  return more > 0;
}

export function triesPart(md5: string, all: readonly Attempt[]): ObsTries {
  const tries = [...all].sort((a, b) => a.started - b.started);
  const { tries: count, pass, fail, left, furthest } = tally(tries);
  const passed = tries.filter(({ outcome }) => outcome === "pass");
  const top = passed.length ? passed.reduce((best, one) => (better(one, best) ? one : best)) : null;
  const longest = Math.max(0, ...tries.map(({ lastObject, reached }) => lastObject ?? reached));
  const spot = stopSpot(tries, Math.ceil(longest / 1000) + 1);
  return {
    md5, count, left, furthest, passes: pass, fails: fail,
    ends: tries.filter(({ outcome }) => outcome !== "pass").map(progress).filter((got) => got !== null),
    spot: spot && { ...spot.section, stops: spot.stops },
    sincePass: count - 1 - tries.findLastIndex(({ outcome }) => outcome === "pass"),
    best: top && { score: top.score, accuracy: top.accuracy, rank: top.rank, pp: top.pp },
  };
}

/** When the session began: at the first try with no long pause since. `from`: when a new one was wanted. */
export function sessionStartOf(tries: readonly Pick<Attempt, "started" | "ended">[], now: number, from = 0): number {
  let start = now;
  for (const { started, ended } of [...tries].sort((a, b) => b.started - a.started)) {
    if (start - ended >= SESSION_GAP) break;
    start = started;
  }
  return Math.max(from, start);
}
