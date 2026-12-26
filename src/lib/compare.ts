/* compare.ts: another player's skills in osu!mania, to see beside one's own. src-tauri/src/player.rs reads their plays
 * at osu! and gets the charts of them; from there on it's done as for one's own (skills/). */
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { Emitter } from "./emitter";
import { num } from "./format";
import { t } from "./i18n";
import type { MapRow, Play } from "./types";

export interface ComparedPlayer {
  id: number;
  name: string;
  avatar?: string;
  country?: string;
  rank?: number;
  countryRank?: number;
  pp?: number;
  /** of 1 */
  accuracy?: number;
  playCount?: number;
}
/** A map they played, with what a map of the library has. */
export interface ComparedChart extends Pick<MapRow, "version" | "mode" | "cs" | "sr" | "srHt" | "srDt" | "shares" | "notesKey" | "vibro"> {
  /** what their plays call it: "o" and osu!'s number */
  id: string;
  beatmapId: number;
  setId?: number;
  title: string;
  titleUnicode?: string;
  artist: string;
  artistUnicode?: string;
  creator: string;
  /** see MsdRows in skills/practice.ts */
  msdRates?: number[][];
  /** the same one in the library */
  library?: string;
}
export interface Comparison {
  player: ComparedPlayer;
  charts: ComparedChart[];
  plays: Play[];
  counts: { top: number; firsts: number; recent: number; mostPlayed: number };
  /** maps that couldn't be found anywhere */
  unreadable: number;
}

export interface CompareProgress {
  stage: "player" | "scores" | "charts";
  done: number;
  total: number;
}
export type CompareState =
  | { status: "loading"; name: string; progress: CompareProgress | null }
  | { status: "ready"; name: string; data: Comparison; maps: MapRow[]; index: Map<string, number> }
  | { status: "error"; name: string; error: string };

export const compareEvents = new Emitter<{ compare: CompareState | null }>();
let state: CompareState | null = null;
/** counts them, as one can still answer after another was begun */
let nth = 0;

export const compareNow = (): CompareState | null => state;
function tell(next: CompareState | null): void {
  state = next;
  compareEvents.emit("compare", next);
}

export async function compareWith(who: string): Promise<void> {
  const name = who.trim();
  if (!name) return;
  const own = ++nth;
  const late = (): boolean => own !== nth;
  tell({ status: "loading", name, progress: null });
  const stop = await listen<CompareProgress>("compare-progress", ({ payload: progress }) => {
    if (!late() && state?.status === "loading") tell({ ...state, progress });
  });
  try {
    const data = await api.comparePlayer(name);
    if (late()) return;
    const maps = asMaps(data.charts);
    const found = data.player.name || name;
    tell({ status: "ready", name: found, data, maps, index: new Map(maps.map(({ id }, i) => [id, i])) });
    remember(found);
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    if (!late() && code !== "cancelled") tell({ status: "error", name, error: message ?? String(error) });
  } finally {
    stop();
  }
}
export function endCompare(): void {
  nth++;
  if (state?.status === "loading") api.cancelCompare().catch(() => {});
  tell(null);
}

/** Their maps as if they were in the library. The sets have numbers below 0, so that they aren't taken for places
 * in it: osu!'s number, or if there's none one that no other has. */
export const asMaps = (charts: ComparedChart[]): MapRow[] => charts.map((chart, i) => {
  const { id, beatmapId: onlineId, setId, version, mode, cs, sr, srHt, srDt, shares, notesKey, vibro } = chart;
  const unknown = { status: 0, bpm: 0, length: 0, objects: 0, holds: 0, hp: 0, od: 0, ar: 0 };
  return { ...unknown, set: -(setId || 1e9 + i), id, onlineId, version, mode, cs, sr, srHt, srDt, shares, notesKey, vibro };
});

// ── who was looked up ──

const KEPT = "osu-mate-compare-recent";
const MOST = 6;
/** The last one first. */
export function recentPlayers(): string[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "[]");
    return Array.isArray(names) ? names.filter((name) => typeof name === "string").slice(0, MOST) : [];
  } catch {
    return [];
  }
}
export function remember(name: string): void {
  const others = recentPlayers().filter((other) => other.toLowerCase() !== name.toLowerCase());
  try {
    localStorage.setItem(KEPT, JSON.stringify([name, ...others].slice(0, MOST)));
  } catch {
    // it's typed again then
  }
}

// ── how far it is ──

export function progressText(progress: CompareProgress | null): string {
  const { stage = "player", done = 0, total = 0 } = progress ?? {};
  if (stage === "player") return t("Finding the player on osu!");
  const far = { done: num(done), total: num(total) };
  return stage === "scores" ? t("Reading their plays from osu! · {done} of {total}", far) : t("Reading the charts · {done} of {total}", far);
}
/** Of 1; the plays and the charts are a half each. */
export function progressShare(progress: CompareProgress | null): number {
  const { stage = "player", done = 0, total = 0 } = progress ?? {};
  if (stage === "player") return 0.02;
  if (stage === "scores") return 0.02 + (total && (0.48 * done) / total);
  return total ? 0.5 + done / total / 2 : 1;
}
