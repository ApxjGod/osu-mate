/* companion-feed.ts — the main window's side of the companion window (src/companion/): opens it
 * where it belongs, sends it its settings and what only the main window works out (maps to play
 * next, the day's challenge, the level, top plays), and does what's clicked there. */
import { emitTo, listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, isTauri, osuGameUrl } from "./api";
import { coachEvents, coachNow, tiredNow, xpNow } from "./coach";
import { companionPrefs, cornerOf, type CompanionAsk, type CompanionFeed, type CompanionPrefs, type NextMap } from "./companion";
import { historyNow, mapIndexOf } from "./history";
import { isLater, kept, keptEvents, toggleLater } from "./kept";
import { practiceEvents, practiceMaps } from "./osu-practice";
import { go } from "./router";
import { events, setPrefs, store } from "./store";
import { dayKey, pick, streakOf } from "./training";
import type { MapRow, UiPrefs } from "./types";
import { ownedMap, webMaps } from "./web-maps";
import { isWeb } from "./web-rows";
import { openWeb } from "../ui/map-list";
import { toast } from "../ui/controls";
import { openFromOsu } from "../views/actions";

/** what the companion looks like and does comes from these */
const SHARED = ["companionWindow", "theme", "accent", "accentMode", "reduceMotion", "unicode", "colorBlind"] as const satisfies readonly (keyof UiPrefs)[];

export function openCompanionWindow(): Promise<void> {
  const p = companionPrefs(store.prefs);
  const { right, bottom } = cornerOf(p.corner);
  return api.openCompanion(right, bottom, p.at);
}

/** Changes the companion's settings; the window follows at once. */
export function setCompanion(patch: Partial<CompanionPrefs>): void {
  setPrefs({ companionWindow: { ...companionPrefs(store.prefs), ...patch } });
}

const sendPrefs = (): void => {
  void emitTo("companion", "companion-prefs", Object.fromEntries(SHARED.map((k) => [k, store.prefs[k]])));
};

function nextMap(m: MapRow): NextMap {
  const snap = store.snap!;
  const i = isWeb(m) ? ownedMap(m.web.beatmap) : mapIndexOf(m.id);
  const own = i === undefined ? undefined : snap.maps[i];
  const set = own && snap.sets[own.set];
  const w = isWeb(m) ? m.web : null;
  return {
    key: m.id, title: set?.title ?? w?.title ?? "", artist: set?.artist ?? w?.artist ?? "", version: m.version, stars: m.sr, length: m.length, mods: [],
    set: w?.set ?? set?.onlineId ?? 0, beatmap: w?.beatmap ?? m.onlineId ?? 0, map: own?.id ?? null, bg: set?.bg ?? null,
  };
}

/** The library's side of a map known by osu!'s id. */
function mine(beatmap: number, map?: string): Pick<NextMap, "map" | "bg" | "length"> {
  const i = ownedMap(beatmap) ?? mapIndexOf(map);
  const m = i === undefined ? undefined : store.snap?.maps[i];
  return { map: m?.id ?? null, bg: (m && store.snap!.sets[m.set].bg) ?? null, length: m?.length ?? 0 };
}

function feed(): CompanionFeed {
  const c = coachNow();
  const today = dayKey(Date.now());
  const played = new Set(c?.rows.flatMap((r) => [r.map?.onlineId, r.play.beatmapId]) ?? []);
  const level = c?.level
    ? pick(c.maps, c.level.comfort - 0.15, c.level.comfort + 0.35, 40, `${today}companion`, (m) => m.length >= 45_000 && m.length <= 330_000 && !!m.onlineId && !played.has(m.onlineId))
    : [];
  const tops: CompanionFeed["tops"] = {};
  for (const p of historyNow()?.plays ?? []) if (p.top && p.pp && p.beatmapId) (tops[p.mode] ??= []).push({ beatmap: p.beatmapId, pp: p.pp, date: p.date });
  const { level: at, from, to, xp } = xpNow();
  return {
    next: {
      level: level.map(nextMap),
      later: kept("later").map((x) => ({
        key: `later:${x.beatmap ?? x.map}`, title: x.title, artist: x.artist, version: x.version, stars: x.sr, mods: [], set: x.set ?? 0, beatmap: x.beatmap ?? 0, ...mine(x.beatmap ?? 0, x.map),
      })),
      practice: practiceMaps().map((x) => ({
        key: `practice:${x.beatmap}:${x.mods.join("")}`, title: x.title, artist: x.artist, version: x.version, stars: x.stars, mods: x.mods, set: x.set, beatmap: x.beatmap, skill: x.skill, ...mine(x.beatmap),
      })),
    },
    daily: c?.daily ? { map: nextMap(c.daily.map), acc: c.daily.acc, done: kept("daily").includes(today), streak: streakOf(kept("daily"), Date.now()) } : null,
    xp: { level: at, from, to, xp },
    tops,
    tired: tiredNow(),
  };
}

let timer = 0;
/** Sends what's new, once things have settled. */
function send(): void {
  if (!store.prefs.companion) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => store.snap && void emitTo("companion", "companion-feed", feed()), 150);
}

/** The map's page in osu!mate: the library's, or the online one. */
function openPage(m: NextMap): void {
  const i = mapIndexOf(m.map ?? undefined);
  const snap = store.snap;
  if (i !== undefined && snap) go({ name: "set", id: snap.sets[snap.maps[i].set].id, map: snap.maps[i].id });
  else {
    const row = [0, 1, 2, 3].flatMap((mode) => webMaps(mode).rows).find((r) => r.web.beatmap === m.beatmap);
    if (row) openWeb(row.web);
    else void openFromOsu({ set: m.set, map: m.beatmap });
  }
  void api.showMain();
}

const failed = (e: unknown): void => void toast(asApiError(e).message, { kind: "danger" });

function ask(a: CompanionAsk): void {
  switch (a.do) {
    case "hello":
      sendPrefs();
      return send();
    case "set":
      return setCompanion(a.prefs);
    case "settings":
      go({ name: "settings", section: "companion" });
      return void api.showMain();
    case "skills":
      go({ name: "skills" });
      return void api.showMain();
    case "osu":
      return a.map.set ? void openUrl(osuGameUrl(a.map.set, a.map.beatmap || null)).catch(failed) : openPage(a.map);
    case "page":
      return openPage(a.map);
    case "later": {
      const { map: m } = a;
      const at = { beatmap: m.beatmap || undefined, map: m.map ?? undefined };
      if (!isLater(at)) toggleLater({ ...at, set: m.set || undefined, title: m.title, artist: m.artist, version: m.version, sr: m.stars, mode: coachNow()?.mode ?? 0 });
    }
  }
}

export function initCompanion(): void {
  if (!isTauri) return;
  void listen<CompanionAsk>("companion-do", (e) => ask(e.payload));
  events.on("prefs", (p) => {
    if (store.prefs.companion && SHARED.some((k) => k in p)) sendPrefs();
  });
  coachEvents.on("coach", send);
  keptEvents.on("kept", (k) => (k === "later" || k === "daily") && send());
  practiceEvents.on("found", send);
  if (store.prefs.companion) void openCompanionWindow().catch((e) => console.warn("[companion]", asApiError(e).message));
}
