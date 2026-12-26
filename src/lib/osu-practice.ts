/* osu-practice.ts: maps to get better at osu!standard with. From everything at osu!, or only the library, this takes
 * the ones that feel most like what the player is good at already, but with a mod if need be;
 * src-tauri/src/recommend.rs then looks at their charts for the ones that ask a bit more of a weak skill. */
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import type { CompareProgress } from "./compare";
import { mapIndexOf } from "./history";
import type { ComputedOsuStandard } from "./osu-standard";
import { likeness, MIN_SCORE, print, type Print } from "./similar";
import { Emitter, store } from "./store";
import type { MapRow } from "./types";
import { ownedMap, webMapsReady } from "./web-maps";
import type { WebRow } from "./web-rows";

interface Titles {
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  version: string;
}
/** One that's to be looked at. `mapId` is "" if it isn't in the library. */
export interface LibCandidate extends Titles {
  mapId: string;
  beatmapId: number;
  setId: number;
  stars: number;
  /** of 1: how much it's like what they play */
  similarity: number;
}
export interface OsuRecommendation extends Titles {
  setId: number;
  beatmapId: number;
  /** what it asks for with these mods, and what the skill would be after a clean pass */
  value: number;
  after: number;
  mods: string[];
  rate: number;
  inLibrary?: boolean;
}
/** For a weak skill, the best first. */
export interface OsuPracticeGroup {
  skill: string;
  label: string;
  /** what it is now, and how much the maps should ask for */
  from: number | null;
  lo: number;
  hi: number;
  /** with whatever mods */
  picks: OsuRecommendation[];
  /** only with these: "", "DT", "HDDT" and so on */
  byMods: Record<string, OsuRecommendation[]>;
}
export type OsuPractice = OsuPracticeGroup[];
/** What maps are wanted for. */
export interface PracticeWish {
  skills: { id: string; value: number }[];
  comfortStars: number;
  peakStars: number;
  /** the ones that might fit */
  maps: LibCandidate[];
  played: number[];
  /** also look for some at osu! */
  search: boolean;
}

export const picksAt = ({ picks, byMods }: OsuPracticeGroup, mods: string): OsuRecommendation[] => (mods === "all" ? picks : byMods[mods] ?? []);

// ── which ones to look at ──

/** What a mod does to a map, about, and how many are taken that are right with it: from osu!, where each has to be
 * downloaded, or from the library. */
interface Way {
  stars: number;
  rate: number;
  web: number;
  library: number;
}
const WAYS: Way[] = [
  { stars: 1, rate: 1, web: 80, library: 200 },
  // Hard Rock, Double Time, both
  { stars: 1.08, rate: 1, web: 30, library: 60 },
  { stars: 1.42, rate: 1.5, web: 110, library: 160 },
  { stars: 1.55, rate: 1.5, web: 40, library: 80 },
];
/** They're drawn from so many times more, so that there are others the next time. */
const CHOICE = 4;
/** ms; nothing to practise on is shorter or longer */
const LENGTHS = [45_000, 330_000];

/** What an approach rate feels like at a higher speed. */
export function fasterAr(ar: number, rate: number): number {
  const shown = (ar > 5 ? 1950 - 150 * ar : 1800 - 120 * ar) / rate;
  return shown < 1200 ? (1950 - shown) / 150 : (1800 - shown) / 120;
}

/** Those within reach this way that are like one the player is good at, the most alike first. */
function within<M extends MapRow>(maps: readonly M[], good: Print[], { stars, rate }: Way, { comfortStars: usual, peakStars: most }: ComputedOsuStandard["summary"]): { map: M; like: number }[] {
  const modded = stars !== 1;
  const least = modded ? usual - 1.2 : 0.45 * usual;
  const highest = modded ? Math.max(usual + 0.5, most) : usual + 0.5;
  const found = maps.flatMap((map) => {
    const sr = map.sr * stars;
    if (map.mode !== 0 || !map.onlineId || sr < least || sr > highest) return [];
    const feel = print(modded ? { ...map, sr, bpm: map.bpm * rate, length: map.length / rate, ar: fasterAr(map.ar, rate) } : map);
    const like = Math.max(...good.map((one) => likeness(one, feel).score));
    return like >= MIN_SCORE ? [{ map, like }] : [];
  });
  return found.sort((a, b) => b.like - a.like);
}

function shuffled<T>(all: T[]): T[] {
  return all.map((one) => ({ one, at: Math.random() })).sort((a, b) => a.at - b.at).map(({ one }) => one);
}
/** The same for a song that's been cut or uploaded by somebody else. */
const songOf = ({ artist, title }: { artist: string; title: string }): string => `${artist} ${title.replace(/\s*[([].*$/, "") || title}`.toLowerCase();

/** `plain`: osu!'s list doesn't say how many notes there are. */
function goodAt({ skills }: ComputedOsuStandard, plain: boolean): Print[] {
  const { maps } = store.snap!;
  const places = new Set(skills.flatMap(({ best }) => best.map(({ play }) => mapIndexOf(play.map))));
  return [...places].flatMap((place) => {
    const map = place === undefined ? undefined : maps[place];
    return map?.mode === 0 ? [print(plain ? { ...map, objects: 0, holds: 0 } : map)] : [];
  });
}

function fromLibrary(result: ComputedOsuStandard): LibCandidate[] {
  const { maps, sets } = store.snap!;
  const good = goodAt(result, false);
  const taken = new Map<number, LibCandidate>();
  for (const way of WAYS) {
    const others = within(maps.filter(({ hidden }) => !hidden), good, way, result.summary).filter(({ map }) => !taken.has(map.onlineId!));
    for (const { map, like } of others.slice(0, way.library)) {
      const { title, titleUnicode = "", artist, artistUnicode = "", onlineId = 0 } = sets[map.set];
      taken.set(map.onlineId!, { mapId: map.id, beatmapId: map.onlineId!, setId: onlineId, title, titleUnicode, artist, artistUnicode, version: map.version, stars: map.sr, similarity: like });
    }
  }
  return [...taken.values()];
}

/** Nothing that was played before, and every song only once. */
function fromOsu(result: ComputedOsuStandard, rows: readonly WebRow[], played: number[]): LibCandidate[] {
  const done = new Set(played);
  const good = goodAt(result, true);
  const maps = rows.filter(({ web, length }) => !done.has(web.beatmap) && length >= LENGTHS[0] && length <= LENGTHS[1]);
  const taken = new Map<string, LibCandidate>();
  for (const way of WAYS) {
    // what's played a lot is usually good
    const worth = ({ map, like }: { map: WebRow; like: number }): number => like * (1 + 0.03 * Math.log10(1 + Math.max(0, map.web.plays)));
    const near = within(maps, good, way, result.summary).sort((a, b) => worth(b) - worth(a)).slice(0, way.web * CHOICE);
    const most = taken.size + way.web;
    for (const { map: { web }, like } of shuffled(near)) {
      if (taken.size >= most) break;
      if (taken.has(songOf(web))) continue;
      const own = ownedMap(web.beatmap);
      const { beatmap: beatmapId, set: setId, title, artist, version, sr: stars } = web;
      taken.set(songOf(web), { mapId: own === undefined ? "" : store.snap!.maps[own].id, beatmapId, setId, title, titleUnicode: "", artist, artistUnicode: "", version, stars, similarity: like });
    }
  }
  return [...taken.values()];
}

/** `tell`: how many charts have been read. */
export async function osuRecommendations(result: ComputedOsuStandard, played: number[], tell: (done: number, total: number) => void): Promise<OsuPractice> {
  const { source, rows } = await webMapsReady(0);
  const online = source === "web" ? fromOsu(result, rows, played) : [];
  const candidates = online.length ? online : fromLibrary(result);
  const { skills, summary: { comfortStars, peakStars } } = result;
  const stop = await listen<CompareProgress>("recommend-progress", ({ payload: { stage, done, total } }) => stage === "charts" && tell(done, total));
  const found = await api.osuRecommendations({
    skills: skills.map(({ id, value, confidence }) => ({ id, value: confidence > 0 ? value : 0 })), comfortStars, peakStars, maps: candidates, played,
    // it has to look at osu! by itself if the list couldn't be had
    search: source === "failed",
  }).finally(stop);
  keep(found, new Map(candidates.map(({ beatmapId, stars }) => [beatmapId, stars])));
  return found;
}

// ── the last ones, for the companion window ──

export interface PracticeMap {
  set: number;
  beatmap: number;
  title: string;
  artist: string;
  version: string;
  stars: number;
  mods: string[];
  skill: string;
}
const KEPT = "osumate-practice";
export const practiceEvents = new Emitter<{ found: null }>();

/** The best of every skill, then the second ones and so on. */
function keep(found: OsuPractice, stars: Map<number, number>): void {
  const maps = found.flatMap(({ picks, label }) => picks.map(({ setId, beatmapId, title, artist, version, mods }, nth) =>
    ({ nth, map: { set: setId, beatmap: beatmapId, title, artist, version, stars: stars.get(beatmapId) ?? 0, mods, skill: label } satisfies PracticeMap })));
  if (!maps.length) return;
  try {
    localStorage.setItem(KEPT, JSON.stringify(maps.sort((a, b) => a.nth - b.nth).map(({ map }) => map)));
    practiceEvents.emit("found", null);
  } catch {
    // no room: the companion shows the ones before
  }
}
export function practiceMaps(): PracticeMap[] {
  try {
    const maps: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "[]");
    return Array.isArray(maps) ? maps : [];
  } catch {
    return [];
  }
}
