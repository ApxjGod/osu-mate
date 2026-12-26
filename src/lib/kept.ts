/* kept.ts — what osu!mate remembers for the player besides goals and collections: one value per
 * key, read once at start and written through osu!mate's database (src-tauri/src/kept.rs), so a
 * backup has it too. */
import { api, asApiError } from "./api";
import type { Collecting } from "./collecting";
import { Emitter } from "./emitter";
import type { Club } from "./share-code";
import type { WebMap } from "./web-rows";

/** A difficulty to play later: from the library, or found online. */
export interface LaterMap {
  /** osu!'s set and difficulty ids; the library's id when it has no online one */
  set?: number;
  beatmap?: number;
  map?: string;
  title: string;
  artist: string;
  version: string;
  sr: number;
  mode: number;
  added: number;
}

/** A map to beat somebody on. */
export interface KeptChallenge {
  from: string;
  /** the friend it belongs to (osu! id); without one, the friend called `from` */
  friend?: number;
  /** it's from you: the friend is the one to beat it */
  sent?: boolean;
  map: string;
  beatmap?: number;
  title: string;
  mods: string[];
  /** 0–1; 0: passing it is enough */
  acc: number;
  at: number;
  done?: number;
}

export interface Note {
  text: string;
  tags: string[];
  at: number;
}

/** A map ladder that was started (lib/training courseOf). */
export interface Course {
  id: string;
  mode: number;
  trait: string;
  created: number;
  /** the maps' ids, easiest first: the library's, or osu!'s (lib/web-rows webId) */
  maps: string[];
  /** what the ones from osu! are, by id */
  web?: Record<string, WebMap>;
}

/** A difficulty somebody asked for in chat (lib/twitch). */
export interface RequestedMap extends LaterMap {
  from: string;
  /** ms */
  length: number;
}

/** The club's challenge, with the maps' names once known. */
export interface ClubNow extends Club {
  titles: string[];
}

export interface Kept {
  later: LaterMap[];
  /** by library id */
  notes: Record<string, Note>;
  /** days (2026-12-25) the daily challenge was done */
  daily: string[];
  /** the trait of the week: `week` is its Monday (unix ms), `before` how it stood then */
  focus: { week: number; mode: number; trait: string; before: number } | null;
  courses: Course[];
  /** achievements by id, with when they came */
  achieved: Record<string, number>;
  /** minutes practised, quizzes won, challenges done … */
  tally: Record<string, number>;
  roulette: { map: string; web?: WebMap; mode: number; condition: string; at: number; done?: number } | null;
  /** medal ids set as goals */
  medals: number[];
  mappers: { id: number; name: string; seen: number }[];
  friends: { id: number; name: string }[];
  /** top plays and rank when last looked, by ruleset, to say what changed */
  standing: Record<string, { rank: number | null; pp: number | null; top: number[]; at: number }>;
  /** challenges sent by others */
  challenges: KeptChallenge[];
  home: string[];
  tour: number;
  requests: RequestedMap[];
  club: ClubNow | null;
  /** osu!mate collections that came from osu!Collector: their id there */
  collectors: Record<string, number>;
  /** collections with maps still on their way (lib/collecting) */
  collecting: Collecting[];
}

const EMPTY: Kept = {
  later: [], notes: {}, daily: [], focus: null, courses: [], achieved: {}, tally: {}, roulette: null,
  medals: [], mappers: [], friends: [], standing: {}, challenges: [], home: [], tour: 0,
  requests: [], club: null, collectors: {}, collecting: [],
};

let values: Partial<Kept> = {};
let loading: Promise<void> | null = null;

export const keptEvents = new Emitter<{ kept: keyof Kept }>();

/** Read once; a failure leaves everything empty and nothing is written over it. */
let readable = false;
export function loadKept(): Promise<void> {
  loading ??= api.getKept().then(
    (v) => {
      values = v as Partial<Kept>;
      readable = true;
    },
    (e) => console.warn("[kept]", asApiError(e).message),
  );
  return loading;
}

export const kept = <K extends keyof Kept>(key: K): Kept[K] => (values[key] ?? EMPTY[key]) as Kept[K];

export function keep<K extends keyof Kept>(key: K, value: Kept[K]): void {
  values[key] = value;
  keptEvents.emit("kept", key);
  if (readable) api.setKept(key, value).catch((e) => console.warn("[kept]", key, asApiError(e).message));
}

/** Counts something up (minutes practised, quizzes won). */
export const count = (what: string, by = 1): void => keep("tally", { ...kept("tally"), [what]: (kept("tally")[what] ?? 0) + by });

// ── play later ────────────────────────────────────────────────────────────

const sameMap = (a: LaterMap, b: Pick<LaterMap, "beatmap" | "map">): boolean => (!!b.beatmap && a.beatmap === b.beatmap) || (!!b.map && a.map === b.map);
export const isLater = (m: Pick<LaterMap, "beatmap" | "map">): boolean => kept("later").some((x) => sameMap(x, m));

/** Puts it on the list, or takes it off; whether it's on it now. */
export function toggleLater(m: Omit<LaterMap, "added">): boolean {
  const list = kept("later");
  const on = !isLater(m);
  keep("later", on ? [{ ...m, added: Date.now() }, ...list] : list.filter((x) => !sameMap(x, m)));
  return on;
}
