/* web.ts: beatmaps that are elsewhere, and how they get into osu! (src-tauri/src/mirror_search.rs, importing). */

// ── looking for them ──

export type MirrorSort = "relevance" | "ranked" | "plays" | "favourites" | "stars" | "newest";
/** What to look for; null and empty lists are for anything. */
export interface MirrorQuery {
  text: string;
  mode: number | null;
  keys: number[];
  srMin: number | null;
  srMax: number | null;
  /** osu!'s numbers, from graveyard (-2) to loved (4) */
  status: number[];
  sort: MirrorSort;
  page: number;
}
export interface MirrorPage {
  sets: FoundSet[];
  /** there's another page */
  more: boolean;
  /** who answered */
  mirror: string;
  /** they can't sort, so it's in an order of theirs */
  plain: boolean;
}
export interface FoundSet {
  id: number;
  title: string;
  artist: string;
  titleUnicode?: string;
  artistUnicode?: string;
  creator: string;
  status: number;
  /** unix ms */
  ranked?: number;
  plays: number;
  favourites: number;
  video: boolean;
  /** the easiest first */
  maps: FoundMap[];
}
export interface FoundMap {
  id: number;
  mode: number;
  version: string;
  sr: number;
  bpm: number;
  /** seconds */
  length: number;
  cs: number;
  ar: number;
  od: number;
  /** both 0 if it isn't known */
  circles: number;
  sliders: number;
  /** what was looked for fits it, not only another one of the set */
  matches: boolean;
}
/** A difficulty by its number. */
export interface MapInfo {
  id: number;
  setId: number;
  title: string;
  artist: string;
  version: string;
  creator: string;
  mode: number;
  sr: number;
  /** ms */
  length: number;
}

/** What was played once but isn't in osu!lazer. */
export interface PlayedFound {
  /** what was played most first */
  missing: PlayedSet[];
  /** how many sets were played, and how much of osu!'s site was read for it */
  played: number;
  read: number;
}
export interface PlayedSet {
  id: number;
  title: string;
  artist: string;
  creator: string;
  /** "ranked", or nothing if it isn't known */
  status: string;
  /** of all its difficulties; 0 if only a score says so */
  plays: number;
  /** difficulties that were played */
  maps: number;
  /** there's a top play on it */
  top: boolean;
  inStable: boolean;
}

// ── putting them into osu! ──

/** Whether osu!lazer takes any now. */
export interface LazerImportStatus {
  ready: boolean;
  /** if not, why, and that in words */
  reason: "not-installed" | "untested" | "running" | "no-library" | null;
  message: string | null;
  /** the program */
  app?: string | null;
  version: string | null;
  running: boolean;
  /** it's open and gets them handed over, which works at any time */
  handoff?: boolean;
  tested: boolean;
  testedVersions: string[];
  /** sets from an osu!mate of long ago that lack something */
  unfinished: number;
}
export interface RepairSummary {
  finished: number;
  failed: number;
}

/** "held" waits for a mirror that wants a pause, "ready" for osu!lazer to take it. */
export type ImportStage = "resolving" | "downloading" | "held" | "ready" | "importing" | "done" | "skipped" | "error";
export interface ImportProgress {
  /** which of the links */
  index: number;
  stage: ImportStage;
  set: number | null;
  title: string | null;
  /** bytes; while it's held `total` is the seconds to go */
  done: number;
  total: number;
  message: string | null;
}
export interface ImportSummary {
  imported: number;
  skipped: number;
  failed: number;
  cancelled: number;
  /** why it ended early */
  stopped: string | null;
}
