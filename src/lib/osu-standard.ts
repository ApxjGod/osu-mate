/* osu-standard.ts — your osu!standard skills.
 *
 * Like osu!mania's skills (lib/skills.ts), all the compute lives in the backend and is cached there
 * (src-tauri/src/osu_skills.rs, command osu_standard); this only gathers your standard passes, asks
 * the backend, and attaches each evidence play back for the view (views/skills.ts) to show.
 */
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { loadHistory, mapIndexOf } from "./history";
import { likeness, MIN_SCORE, print, type Print } from "./similar";
import { Emitter, store } from "./store";
import { ownedMap, webMapsReady } from "./web-maps";
import type { WebRow } from "./web-rows";
import type { MapRow, Play } from "./types";

/** One osu!standard pass, as the backend's model reads it. */
export interface OsuStandardPlay {
  /** the library difficulty id */
  map: string;
  mods: string[];
  rate?: number;
  stable?: boolean;
  /** judgement counts (great/ok/meh/miss) */
  hits: Record<string, number>;
  /** 0–1 */
  acc: number;
  /** unix ms, for the skills-over-time graph */
  date: number;
}

/** A point on the skills-over-time graph: [overall, ...the eleven skillsets]. */
export interface OsuTrendPoint {
  date: number;
  values: number[];
}

/** A skillset as the backend returns it: its value, how much evidence stands behind it, and the
 * plays that carry it (by index into the passes sent). */
export interface OsuSkill {
  id: string;
  label: string;
  group: string;
  description: string;
  /** Open-ended on the provisional demand scale; 0 when nothing demonstrates it */
  value: number;
  /** 0–1 */
  confidence: number;
  evidence: { play: number; worth: number }[];
}

export interface OsuStandardSummary {
  scoreCount: number;
  analyzedBeatmapCount: number;
  metadataOnlyCount: number;
  failedDifficultyCount: number;
  method: string;
  engine: string;
  comfortStars: number;
  peakStars: number;
  preferredAr: [number, number];
  typicalLength: number;
}

/** What the backend command returns. */
export interface OsuStandardResult {
  skills: OsuSkill[];
  overall: number;
  trend: OsuTrendPoint[];
  summary: OsuStandardSummary;
}

/** A skillset with its evidence resolved to the actual plays, for the view. */
export interface OsuSkillWithPlays {
  id: string;
  label: string;
  group: string;
  description: string;
  value: number;
  confidence: number;
  best: { play: Play; worth: number }[];
}

export interface ComputedOsuStandard {
  skills: OsuSkillWithPlays[];
  overall: number;
  trend: OsuTrendPoint[];
  summary: OsuStandardSummary;
}

/* ---------- practice: what to play next (recommendations) ---------- */

/** One recommended chart to practise a skillset on, with the mods it's suggested at. */
export interface OsuRecommendation {
  setId: number;
  beatmapId: number;
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  version: string;
  /** the chart's demand in the skillset at the suggested mods (open-ended demand units) */
  value: number;
  mods: string[];
  rate: number;
  /** what passing it clean would make of the skillset */
  after: number;
  /** true when it's already in your library (the view opens it instead of offering to add it) */
  inLibrary?: boolean;
}

/** A library difficulty chosen in the frontend (most like the ones you play), for the backend to
 * score locally. The backend resolves its hash from `mapId` and reuses the cached pattern. */
export interface LibCandidate {
  mapId: string;
  beatmapId: number;
  setId: number;
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  version: string;
  stars: number;
  /** 0–1, how like your maps it is */
  similarity: number;
}

/** A weak skillset and the charts to practise it on, best first. */
export interface OsuPracticeGroup {
  skill: string;
  label: string;
  /** your value now (null without passes) and the aim band it suggests into */
  from: number | null;
  lo: number;
  hi: number;
  /** the best of every mod */
  picks: OsuRecommendation[];
  /** a full list for each mod choice: "" (none), "DT", "HDDT" … */
  byMods: Record<string, OsuRecommendation[]>;
}

/** A group's suggestions at a mod choice ("all": any). */
export const picksAt = (g: OsuPracticeGroup, mods: string): OsuRecommendation[] => (mods === "all" ? g.picks : (g.byMods[mods] ?? []));

export type OsuPractice = OsuPracticeGroup[];

/** Where candidates come from: maps that are at your level once a mod is on, so every mod has some.
 * `sr` and `rate`: roughly what the mod does to the stars and the speed. */
const POOLS = [
  { sr: 1, rate: 1, web: 80, library: 200 },
  { sr: 1.08, rate: 1, web: 30, library: 60 }, // HR
  { sr: 1.42, rate: 1.5, web: 110, library: 160 }, // DT
  { sr: 1.55, rate: 1.5, web: 40, library: 80 }, // HR and DT
] as const;
/** osu!'s maps are read from the mirrors one by one, so few of them: some out of this many times
 * more, others each time */
const WEB_CHOICE = 4;
/** too short to practise on, or too long to do often (ms) */
const [SHORTEST, LONGEST] = [45_000, 330_000];

/** The library std difficulties most like the ones you play well, as candidates for the backend to
 * score. Metadata only (lib/similar.ts) — the heavy per-chart work stays in the backend. */
function libraryCandidates(result: ComputedOsuStandard): LibCandidate[] {
  const snap = store.snap;
  if (!snap) return [];
  const maps = snap.maps.filter((m) => !m.hidden);
  const taken = new Set<number>();
  return POOLS.flatMap((pool) => alike(result, maps, pool).filter(({ m }) => !taken.has(m.onlineId!)).slice(0, pool.library).map(({ m, sim }) => {
    taken.add(m.onlineId!);
    const set = snap.sets[m.set];
    return { mapId: m.id, beatmapId: m.onlineId!, setId: set.onlineId ?? 0, title: set.title, titleUnicode: set.titleUnicode ?? "", artist: set.artist, artistUnicode: set.artistUnicode ?? "", version: m.version, stars: m.sr, similarity: Math.round(sim * 1000) / 1000 };
  }));
}

/** A song whoever uploaded it, cut short or not. */
const songKey = (w: { artist: string; title: string }): string => `${w.artist} ${w.title.replace(/\s*[([].*$/, "") || w.title}`.toLowerCase();

/** The same from everything on osu!, without what was played already; one difficulty of a song. */
function webCandidates(result: ComputedOsuStandard, rows: readonly WebRow[], played: readonly number[]): LibCandidate[] {
  const done = new Set(played);
  const maps = rows.filter((r) => !done.has(r.web.beatmap) && r.length >= SHORTEST && r.length <= LONGEST);
  const taken = new Set<string>();
  return POOLS.flatMap((pool) => {
    // much played ones a little ahead: people go back to good maps
    const near = alike(result, maps, pool, true)
      .map((x) => ({ ...x, order: x.sim * (1 + 0.03 * Math.log10(1 + Math.max(0, x.m.web.plays))) }))
      .sort((a, b) => b.order - a.order)
      .slice(0, pool.web * WEB_CHOICE);
    for (let i = near.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [near[i], near[j]] = [near[j], near[i]];
    }
    const out: LibCandidate[] = [];
    for (const { m: { web: w }, sim } of near) {
      if (out.length >= pool.web) break;
      const song = songKey(w);
      if (taken.has(song)) continue;
      taken.add(song);
      const mine = ownedMap(w.beatmap);
      out.push({ mapId: mine === undefined ? "" : store.snap!.maps[mine].id, beatmapId: w.beatmap, setId: w.set, title: w.title, titleUnicode: "", artist: w.artist, artistUnicode: "", version: w.version, stars: w.sr, similarity: Math.round(sim * 1000) / 1000 });
    }
    return out;
  });
}

/** The approach rate as it feels when the song is faster. */
const fasterAr = (ar: number, rate: number): number => {
  const ms = (ar > 5 ? 1200 - 150 * (ar - 5) : 1800 - 120 * ar) / rate;
  return ms < 1200 ? 5 + (1200 - ms) / 150 : (1800 - ms) / 120;
};

/** The difficulties among `maps` most like your best plays with a pool's mod on, in reach, most
 * alike first. `bare`: they don't say how many notes they have, so that isn't compared. */
function alike<M extends MapRow>(result: ComputedOsuStandard, maps: readonly M[], pool: (typeof POOLS)[number], bare = false): { m: M; sim: number }[] {
  const snap = store.snap!;
  // anchors: the maps behind your best plays — what you already play well
  const anchorIds = new Set<string>();
  for (const s of result.skills) for (const b of s.best) if (b.play.map) anchorIds.add(b.play.map);
  const anchors: Print[] = [];
  for (const id of anchorIds) {
    const i = mapIndexOf(id);
    if (i !== undefined && snap.maps[i].mode === 0) anchors.push(print(bare ? { ...snap.maps[i], objects: 0, holds: 0 } : snap.maps[i]));
  }
  if (!anchors.length) return [];
  const comfort = result.summary.comfortStars;
  const [lo, hi] = [pool.sr === 1 ? comfort * 0.45 : comfort - 1.2, pool.sr === 1 ? comfort + 0.5 : Math.max(comfort + 0.5, result.summary.peakStars)];
  const out: { m: M; sim: number }[] = [];
  for (const m of maps) {
    if (m.mode !== 0 || !m.onlineId) continue;
    const sr = m.sr * pool.sr;
    if (!(sr >= lo && sr <= hi)) continue;
    const p = print(pool.sr === 1 ? m : { ...m, sr, bpm: m.bpm * pool.rate, length: m.length / pool.rate, ar: fasterAr(m.ar, pool.rate) });
    let sim = 0;
    for (const a of anchors) sim = Math.max(sim, likeness(a, p).score);
    if (sim < MIN_SCORE) continue;
    out.push({ m, sim });
  }
  return out.sort((a, b) => b.sim - a.sim);
}

/** Charts to practise your weak osu!standard skillsets on (recommend.rs), out of the difficulties
 * most like the ones you play: osu!'s, or only the library's (lib/web-maps). Your
 * skill values (worked out by the backend) and the maps you've played guide it. */
export async function osuRecommendations(result: ComputedOsuStandard, played: number[], onProgress?: (done: number, total: number) => void): Promise<OsuPractice> {
  const { source, rows } = await webMapsReady(0);
  const web = source === "web" ? webCandidates(result, rows, played) : [];
  const stop = await listen<OsuCompareProgress>("recommend-progress", (e) => e.payload.stage === "charts" && onProgress?.(e.payload.done, e.payload.total));
  const candidates = web.length ? web : libraryCandidates(result);
  const found = await api.osuRecommendations(
    result.skills.map((s) => ({ id: s.id, value: s.confidence > 0 ? s.value : 0 })),
    result.summary.comfortStars,
    result.summary.peakStars,
    candidates,
    played,
    // without the list, a few are looked for on osu! itself
    source === "failed",
  ).finally(stop);
  keepPractice(found, candidates);
  return found;
}

/** A practice map found last, for the companion window. */
export interface PracticeMap { set: number; beatmap: number; title: string; artist: string; version: string; stars: number; mods: string[]; skill: string }
const PRACTICE_KEY = "osumate-practice";
export const practiceEvents = new Emitter<{ found: null }>();

/** Keeps the maps found last: one of each skillset in turn. */
function keepPractice(found: OsuPractice, candidates: readonly LibCandidate[]): void {
  const stars = new Map(candidates.map((c) => [c.beatmapId, c.stars]));
  const out: PracticeMap[] = [];
  for (let i = 0; i < Math.max(0, ...found.map((g) => g.picks.length)); i++) {
    for (const g of found) {
      const r = g.picks[i];
      if (r) out.push({ set: r.setId, beatmap: r.beatmapId, title: r.title, artist: r.artist, version: r.version, stars: stars.get(r.beatmapId) ?? 0, mods: r.mods, skill: g.label });
    }
  }
  if (!out.length) return;
  try {
    localStorage.setItem(PRACTICE_KEY, JSON.stringify(out));
  } catch {
    return;
  }
  practiceEvents.emit("found", null);
}

export function practiceMaps(): PracticeMap[] {
  try {
    return JSON.parse(localStorage.getItem(PRACTICE_KEY) ?? "[]") as PracticeMap[];
  } catch {
    return [];
  }
}

/* ---------- comparing with another player ---------- */

export interface ComparedOsuPlayer {
  id: number;
  name: string;
  avatar?: string;
  country?: string;
  rank?: number;
  countryRank?: number;
  pp?: number;
  accuracy?: number;
  playCount?: number;
}

/** One of their plays, for display (osu!'s cover; the library id when you have the chart). */
export interface ComparedOsuPlay {
  beatmapId: number;
  setId?: number;
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  version: string;
  mods: string[];
  /** 0–1 */
  acc: number;
  date: number;
  library?: string;
}

/** Another player's osu!standard skills, worked out the same way as yours. */
export interface OsuStandardComparison {
  player: ComparedOsuPlayer;
  skills: OsuSkill[];
  overall: number;
  plays: ComparedOsuPlay[];
}

export interface OsuCompareProgress {
  stage: "player" | "scores" | "charts";
  done: number;
  total: number;
}

/** Compares your osu!standard skills with another player's (backend: player::build_std). */
export async function compareOsuStandard(name: string, onProgress?: (p: OsuCompareProgress) => void): Promise<OsuStandardComparison> {
  const stop = await listen<OsuCompareProgress>("compare-progress", (e) => onProgress?.(e.payload));
  try {
    return await api.compareOsuStandard(name.trim());
  } finally {
    stop();
  }
}

/** Your osu!standard skills: the standard passes on library difficulties, rated by the backend. */
export async function computeOsuStandard(): Promise<ComputedOsuStandard> {
  // loadHistory (not api.getHistory) so the goals store's history is populated too — the standard
  // goals read osu! pp/rank from it, and they render as soon as the skills are done
  const history = await loadHistory();
  const plays = history.plays.filter((p) => p.mode === 0 && p.map && p.failed !== true);
  const result = await api.osuStandard(plays.map((p) => ({ map: p.map as string, mods: p.mods ?? [], rate: p.rate, stable: p.stable ?? false, hits: p.hits ?? {}, acc: p.acc, date: p.date })));
  const skills: OsuSkillWithPlays[] = result.skills.map((s) => ({
    id: s.id,
    label: s.label,
    group: s.group,
    description: s.description,
    value: s.value,
    confidence: s.confidence,
    // evidence.play indexes the passes we sent (same order as `plays`)
    best: s.evidence.map((e) => ({ play: plays[e.play], worth: e.worth })).filter((b) => !!b.play),
  }));
  return { skills, overall: result.overall, trend: result.trend, summary: result.summary };
}
