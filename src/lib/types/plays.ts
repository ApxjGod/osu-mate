/* plays.ts: what the player played: from osu!lazer, osu!stable and osu!'s site. Accuracies are of 1, times unix ms. */
import type { MapRow } from "./library";

type RulesetName = "osu" | "taiko" | "fruits" | "mania";

/** Who's logged in to osu!. */
export interface OsuAccount {
  id: number;
  username: string;
  avatar: string | null;
  /** two letters */
  country: string | null;
  /** the one they play, and how they stand in it */
  mode: RulesetName | null;
  rank: number | null;
  countryRank: number | null;
  pp: number | null;
}

export interface History {
  player?: { id?: number; name?: string };
  /** when osu!'s site was last asked */
  syncedAt?: number;
  /** the newest first */
  plays: Play[];
  stats: Partial<Record<RulesetName, OsuModeStats>>;
  /** what osu! says was played most */
  mostPlayed: { beatmapId: number; count: number; map?: string; beatmap?: number }[];
  /** maps in all this that aren't in the library */
  beatmaps: OnlineMap[];
}

export interface Play {
  /** what was played: a map of the library, or a place in History.beatmaps */
  map?: string;
  beatmap?: number;
  /** osu!'s number for it */
  beatmapId?: number;
  mode: MapRow["mode"];
  ruleset?: string;
  date: number;
  mods?: string[];
  /** the speed, if it's another */
  rate?: number;

  /** as in BestScore */
  rank: number;
  acc: number;
  score: number;
  combo: number;
  pp?: number;
  failed?: boolean;
  /** by osu!lazer's names, without those there were none of */
  hits?: Record<string, number>;

  /** where it's known from */
  source: "lazer" | "osu" | "both";
  /** played in osu!stable */
  stable?: boolean;
  /** osu!'s number for the score */
  id?: number;
  /** its place in the top plays */
  top?: number;

  // in osu!mania
  /** the star rating at that speed */
  sr?: number;
  /** as Etterna counts: the accuracy, and what it's worth in all and for each skill (MsdSkill's order) */
  wife?: number;
  ssr?: number[];
  /** what no hand can play: some was left out, a lot of it, or too much to rate at all */
  vibro?: "adjusted" | "vibro" | "unrateable";
}

export interface OnlineMap {
  id: number;
  setId?: number;
  mode: number;
  version: string;
  sr: number;
  length: number;
  title: string;
  artist: string;
  titleUnicode?: string;
  artistUnicode?: string;
  creator: string;
}

export interface OsuModeStats {
  pp: number | null;
  rank: number | null;
  countryRank: number | null;
  accuracy: number | null;
  playCount: number | null;
  /** seconds */
  playTime: number | null;
  maxCombo: number | null;
  /** with h: the silver ones */
  grades: Record<"ss" | "ssh" | "s" | "sh" | "a", number> | null;
  /** of the last 90 days, today last; 0 is a day without one */
  rankHistory: number[] | null;
  /** [the month's first day, plays], all rulesets together */
  monthlyPlays?: [string, number][];
}

/** What came with asking osu!'s site. */
export interface SyncSummary {
  added: number;
  total: number;
  at: number;
}

/** What else is on the profile, as osu! sends it. */
export interface ProfileExtras {
  coverUrl?: string | null;
  pinned: Record<string, unknown>[];
  favourites: Record<string, unknown>[];
  favouritesTotal: number;
  achievements: Record<string, unknown>[];
}

// ── as it happens (src-tauri/src/live.rs) ──

/** A play that just ended, read from the replay osu!lazer saved. */
export interface LivePlay {
  /** the replay's file */
  id: string;
  player: string;
  date: number;
  mode: number;
  mods: string[];
  rate: number | null;
  accuracy: number;
  /** "XH", "S", "D" */
  rank: string | null;
  score: number;
  combo: number;
  /** what was hit, and what a perfect play has */
  statistics: Record<string, number>;
  maximumStatistics: Record<string, number>;
  /** the best accuracy until then */
  bestBefore: number | null;

  /** what was played: the chart's MD5, and the rest if the library has it */
  md5: string;
  map: string | null;
  set: string | null;
  title: string | null;
  artist: string | null;
  version: string | null;
  bg: string | null;
  beatmap: number | null;
  setOnline: number | null;
  status: number | null;
  stars: number | null;
  /** ms at normal speed */
  length: number | null;
}

/** A collection to go through while playing, and its maps with how far one is. */
export interface PoolChoice {
  id: string;
  name: string;
  source: "osumate" | "lazer" | "stable";
  count: number;
}
export interface PoolRow {
  md5: string;
  map: string | null;
  title: string | null;
  version: string | null;
  stars: number | null;
  /** passed in this session, and the best of those */
  plays: number;
  bestNow: number | null;
  best: number | null;
}

// ── replays (src-tauri/src/replay.rs) ──

export interface ReplayData {
  mode: number;
  player: string;
  beatmapMd5: string;
  /** [time in the song, x, y, buttons]; in osu!mania x is the keys that are held */
  frames: number[];
}
/** A score in osu!lazer that has one. */
export interface ReplayEntry {
  id: string;
  user?: string;
  date?: number;
  accuracy?: number;
  score?: number;
  rank?: number;
  combo?: number;
  mods: string[];
  rate?: number;
  /** the judgements, as JSON */
  statistics?: string;
}
/** A score on osu!'s site. */
export interface OnlineReplayEntry {
  id: number;
  user?: string;
  date: number;
  accuracy: number;
  score: number;
  combo: number;
  mods: string[];
  rate?: number;
  hasReplay: boolean;
  /** it was downloaded before */
  cached: boolean;
}

// ── others (src-tauri/src/social.rs) ──

export interface Friend {
  id: number;
  name: string;
  avatar: string | null;
  country: string | null;
  online: boolean;
  pp: number | null;
  rank: number | null;
  accuracy: number | null;
  playCount: number | null;
  recent: OtherScore[];
  best: OtherScore[];
}
export interface OtherScore {
  beatmapId: number;
  setId: number;
  title: string;
  artist: string;
  version: string;
  sr: number;
  acc: number;
  score: number;
  pp: number | null;
  misses: number;
  rank: string;
  passed: boolean;
  mods: string[];
  date: string;
}
export interface Mapper {
  id: number;
  name: string;
  sets: { id: number; title: string; artist: string; status: string; updated: string; stars: number[] }[];
}
