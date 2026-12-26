/* library.ts: osu!'s beatmaps as they're kept here (src-tauri/src/library, scan), and where osu! is. A set
 * and its maps point at each other by their place in the snapshot's lists. Times are unix ms. */
import type { MsdSkill } from "./chart";

export interface Snapshot {
  source: "lazer";
  scannedAt?: number;
  sets: SetRow[];
  maps: MapRow[];
  collections: CollectionRow[];
  /** who the scores are by, if there are any */
  user?: { id?: number; name: string };
  /** how osu!mania is set up in osu!lazer */
  mania: { scrollSpeed?: number; scrollDirection?: "Up" | "Down" };
}

/** Which of the two osu! it's from; osu!lazer isn't mentioned. */
type From = { from?: "stable" };

export interface SetRow extends From {
  id: string;
  /** its number on osu!'s site */
  onlineId?: number;
  status: number;
  added?: number;
  ranked?: number;
  /** can't be deleted in osu! */
  protected?: boolean;
  /** its difficulties, as places in Snapshot.maps */
  maps: number[];

  title: string;
  artist: string;
  /** in the letters of the language they are in */
  titleUnicode?: string;
  artistUnicode?: string;
  creator: string;
  source?: string;
  tags?: string;

  /** the picture and the song, by the names of their files */
  bg?: string;
  audio?: string;
  /** ms in the song */
  preview?: number;
}

export interface MapRow {
  id: string;
  onlineId?: number;
  /** its set, as a place in Snapshot.sets */
  set: number;
  version: string;
  status: number;
  hidden?: boolean;
  played?: number;
  best?: BestScore;

  /** 0 to 3 as in osu!, taiko, catch and mania; -1 is a ruleset somebody made, then `ruleset` is its name */
  mode: number;
  ruleset?: string;
  sr: number;
  /** ms */
  length: number;
  bpm: number;
  /** in osu!mania the number of keys */
  cs: number;
  ar: number;
  od: number;
  hp: number;
  objects: number;
  /** of those, sliders and spinners or long notes */
  holds: number;

  /** only where they aren't the set's */
  bg?: string;
  audio?: string;
  preview?: number;

  // ── found out by looking at the chart ──
  /** the most notes in a second, over two seconds */
  peak?: number;
  /** the patterns it has much of, with spaces between */
  patterns?: string;
  // from here on only in osu!mania
  /** in a word or two */
  category?: string;
  /** percent of stream, jumpstream, handstream, chordjack, jacks and long notes */
  shares?: number[];
  /** the star rating slower (0.75×) and faster (1.5×) */
  srHt?: number;
  srDt?: number;
  /** "Gamma mid", or with long notes both: "Gamma mid || LN 9 low" */
  dan?: string;
  /** the first as a number, see lib/dan */
  danValue?: number;
  /** Etterna's rating, and what it's mostly for */
  msd?: number;
  msdSkill?: MsdSkill;
  /** the same for all copies of a chart, also at another speed */
  notesKey?: string;
  /** what no hand can play: 1 in parts that aren't counted, 2 a lot of it, 3 so much that it has no rating */
  vibro?: number;
}

/** The best one passed a difficulty with, here or on osu!. */
export interface BestScore {
  /** -1 failed, then from D (0) up to S, silver S, SS and silver SS (7) */
  rank: number;
  acc: number;
  score: number;
  /** how often it was played */
  plays: number;
  last?: number;
}

// ── collections ──

/** One of osu!'s. */
export interface CollectionRow extends From {
  id: string;
  name: string;
  /** places in Snapshot.maps */
  maps: number[];
  /** how many of it aren't in the library */
  missing: number;
}

/** One of osu!mate's. */
export interface OwnCollection {
  id: string;
  name: string;
  created: number;
  /** by the maps' ids */
  maps: string[];
  missing: number;
  /** it's a search (FilterState as JSON), and has whatever that finds: `maps` is empty */
  query?: string;
  /** the one in osu!lazer it belongs to */
  lazerId?: string;
}

/** One of osu!mate's to do something with; `maps` is what a search finds now. */
export type CollectionPick = Pick<OwnCollection, "id"> & { maps?: string[] };
/** A deleted one, to have it back. What's in it is between Rust and Rust. */
export type DeletedCollection = Pick<OwnCollection, "id" | "name"> & Record<string, unknown>;

/** A collection on osu!Collector. */
export interface CollectorCollection {
  id: number;
  name: string;
  description?: string;
  uploader: string;
  favourites: number;
  beatmapCount: number;
  beatmapIds: number[];
  setIds: number[];
}

// ── osu! on this computer ──

export interface LazerInstall {
  path: string;
  /** where the files are, which can be moved */
  storage: string;
  realmSize: number;
  realmModified: number;
}
export interface StableInstall {
  path: string;
  /** its Songs folder */
  songs: string;
  dbSize: number;
  dbModified: number;
}

interface Counts {
  sets: number;
  maps: number;
  collections: number;
}
export interface LibraryStatus {
  install: LazerInstall | null;
  /** where it usually is */
  defaultPath: string | null;
  scannedAt: number | null;
  /** of both together */
  counts: (Counts & { scores: number }) | null;
  /** osu! has something new since then */
  changed: boolean;
  scanning: boolean;
  stable: {
    enabled: boolean;
    /** null too if it's not to be used */
    install: StableInstall | null;
    defaultPath: string | null;
    scannedAt: number | null;
    counts: (Counts & { scores?: number }) | null;
  };
}

/** How far something long is. */
export interface ScanProgress {
  stage: string;
  done: number;
  total: number;
}

// ── what the library's files are like (src-tauri/src/care.rs) ──

export interface CareReport {
  sets: CareSet[];
  /** bytes; a file that's in many sets is there once */
  lazerSize: number;
  stableSize: number;
  duplicates: DupeGroup[];
  broken: Broken[];
  /** the sets in those two, as not all of them are in the library */
  named: DupeSet[];
}
export interface CareSet {
  id: string;
  /** bytes */
  size: number;
  /** of those: the song, videos, pictures, hitsounds, anything else */
  kinds: [number, number, number, number, number];
  /** files that should be there */
  missing?: number;
}
/** Sets that have something in common. */
export interface DupeGroup {
  /** all of it is in osu!lazer too; one set of osu!'s more than once; some difficulties; the same song by the same mapper again */
  kind: "stable-copy" | "same-set" | "shared" | "reupload";
  /** the newest first */
  sets: string[];
  /** difficulties that are in more than one */
  shared: number;
}
export interface DupeSet {
  id: string;
  source: "lazer" | "stable";
  onlineId?: number | null;
  title: string;
  artist: string;
  creator: string;
  bg?: string | null;
  added?: number | null;
  /** how many */
  maps: number;
  folder?: string | null;
}
/** Something of a set that's gone or can't be read. */
export interface Broken {
  set: string;
  what: "song" | "background" | "files";
  how: "missing" | "broken";
  /** the file, if it's one */
  name?: string | null;
  /** difficulties that need it, or how many files */
  count: number;
}
