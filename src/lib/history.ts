/* history.ts: everything the player has played, from osu! on this computer and from their account. It's loaded when
 * it's first needed and then kept, and read again when something changes; and it's here that osu! is asked for
 * new scores. */
import { api, asApiError, onHistoryChanged, onLivePlay } from "./api";
import { esc, fixed, num } from "./format";
import { locale, t } from "./i18n";
import { monthlyOf } from "./monthly";
import { Emitter, events, reloadLibrary, store } from "./store";
import type { ApiError, History, MapRow, OnlineMap, Play, Snapshot, SyncSummary } from "./types";

export const historyEvents = new Emitter<{
  history: History;
  /** osu! is being asked, or not any more */
  sync: boolean;
}>();

let history: History | null = null;
let loading: Promise<History> | null = null;
let syncing = false;
let started = false;

export const historyNow = (): History | null => history;
export const historyLoading = (): boolean => !!loading;
export const isSyncing = (): boolean => syncing;

/** `again`: even if it's there already. */
export function loadHistory(again = false): Promise<History> {
  if (!again && loading) return loading;
  if (!again && history) return Promise.resolve(history);
  const own = api.getHistory().then((all) => {
    // if it was asked for again in the meantime, that one counts
    if (loading === own) {
      loading = null;
      history = all;
      byMap = null;
      historyEvents.emit("history", all);
    }
    return all;
  }, (error: unknown) => {
    if (loading === own) loading = null;
    throw error;
  });
  return (loading = own);
}

export function initHistory(): void {
  if (started) return;
  started = true;
  const again = (): void => {
    if (history || loading) loadHistory(true).catch((error: unknown) => console.warn("[history]", asApiError(error).message));
  };
  // a new library also means new plays
  void onHistoryChanged((library) => (library && store.snap ? void reloadLibrary() : again()));
  void onLivePlay(again);
  events.on("library", again);
}

// ── which play is of which map ──

let places: { of: Snapshot; ids: Map<string, number> } | null = null;
let byMap: Map<string, Play[]> | null = null;

/** Where a difficulty is in the library. */
export function mapIndexOf(id: string | undefined): number | undefined {
  const { snap } = store;
  if (!snap || id === undefined) return undefined;
  if (places?.of !== snap) places = { of: snap, ids: new Map(snap.maps.map((map, i) => [map.id, i])) };
  return places.ids.get(id);
}

/** The latest first. */
export function playsOf(map: string): Play[] {
  if (!byMap) {
    byMap = new Map();
    for (const play of history?.plays ?? []) {
      const own = play.map && byMap.get(play.map);
      if (own) own.push(play);
      else if (play.map) byMap.set(play.map, [play]);
    }
  }
  return byMap.get(map) ?? [];
}

/** The map that was played: from the library, or if it isn't there what osu! says about it. */
export function playTarget({ map: id, beatmap }: Pick<Play, "map" | "beatmap">): { map?: MapRow; mapIdx?: number; online?: OnlineMap } {
  const mapIdx = mapIndexOf(id);
  if (mapIdx !== undefined) return { mapIdx, map: store.snap!.maps[mapIdx] };
  return { online: beatmap === undefined ? undefined : history?.beatmaps[beatmap] };
}

// ── new scores from osu! ──

/** ms for which it isn't asked again by itself */
const FRESH = 600_000;
export type SyncResult = { ok: true; summary: SyncSummary } | { ok: false; error: ApiError };

export async function syncHistory(): Promise<SyncResult> {
  if (syncing) return { ok: false, error: { code: "busy", message: t("Already reading your scores from osu!.") } };
  const now = (on: boolean): void => {
    syncing = on;
    historyEvents.emit("sync", on);
  };
  now(true);
  const result = await api.syncOsuScores().then(
    (summary): SyncResult => ({ ok: true, summary }),
    (error: unknown): SyncResult => ({ ok: false, error: asApiError(error) }),
  );
  now(false);
  return result;
}

/** When osu!mate starts. */
export async function syncIfStale(): Promise<void> {
  if (!(await api.osuAccount().catch(() => null))) return;
  const known = await loadHistory().catch(() => null);
  // the plays of each month weren't there from the beginning
  if (known?.syncedAt && Date.now() - known.syncedAt < FRESH && monthlyOf(known)) return;
  const result = await syncHistory();
  if (!result.ok) console.warn("[history] asking osu!:", result.error.message);
}

const RANKED = 1, LOVED = 4;
/** All scores on one map: osu! doesn't have all of them in the others it tells. Only so often, which Rust sees to. */
export function syncMap({ id, onlineId, mode, status }: MapRow): void {
  if (!onlineId || mode < 0 || status < RANKED || status > LOVED) return;
  const modes = [mode, ...playsOf(id).map((play) => play.mode)].filter((one) => one >= 0);
  api.syncMapScores(onlineId, [...new Set(modes)]).catch((error: unknown) => console.warn("[history] asking osu! about a map:", asApiError(error).message));
}

// ── a play in words ──

const USUAL: Record<string, number> = { DT: 1.5, NC: 1.5, HT: 0.75, DC: 0.75 };
/** "HD DT", or "HD DT 1.20×" if it's not as fast as usual. */
export const modsText = ({ mods = [], rate }: Play): string =>
  mods.map((mod) => (rate !== undefined && mod in USUAL && Math.abs(USUAL[mod] - rate) > 1e-6 ? `${mod} ${fixed(rate, 2)}×` : mod)).join(" ");

const HITS = { perfect: "Perfect", great: "Great", good: "Good", ok: "Ok", meh: "Meh", miss: "Miss" };
const CAUGHT = { great: "Fruits", large_tick_hit: "Drops", small_tick_hit: "Droplets", miss: "Miss" };
/** "900 Perfect, 80 Great, 2 Miss" */
export const hitsText = ({ hits = {}, mode }: Play): string =>
  Object.entries(mode === 2 ? CAUGHT : HITS).filter(([hit]) => hits[hit]).map(([hit, name]) => `${num(hits[hit])} ${name}`).join(", ");

const time = { hour: "2-digit", minute: "2-digit" } as const;
const day = { day: "numeric", month: "short" } as const;
const written = (format: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat(locale, format);
  return (at: number): string => formatter.format(at);
};
export const timeOfDay = written(time);
const dayOfYear = written(day);
const date = written({ ...day, year: "numeric" });
const exactly = written({ ...day, ...time, year: "numeric" });

/** "Today, 14:32", "Yesterday, 21:10", "4 Oct", "4 Oct 2025" */
export function playWhen(at: number): string {
  const [then, now] = [new Date(at), new Date()];
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (then.toDateString() === now.toDateString()) return t("Today, {time}", { time: timeOfDay(at) });
  if (then.toDateString() === yesterday.toDateString()) return t("Yesterday, {time}", { time: timeOfDay(at) });
  return then.getFullYear() === now.getFullYear() ? dayOfYear(at) : date(at);
}
/** More about when and where, for a tooltip. */
export function playWhenTip({ date: at, stable, source }: Play): string {
  const from = source === "osu" ? t("from osu!") : source === "lazer" ? t("this computer only") : "";
  return esc([exactly(at), stable && "osu!stable", from].filter(Boolean).join(" · "));
}
export const playScoreTip = (play: Play): string =>
  esc([t("{n} score", { n: num(play.score) }), t("{n}x combo", { n: num(play.combo) }), hitsText(play)].filter(Boolean).join(" · "));
