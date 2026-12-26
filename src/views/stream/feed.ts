/* feed.ts: tells the pages for OBS (src/obs) what they can't know themselves: the map osu! is on, the tries at it,
 * osu!mate's own player, the session and the settings. Each part (lib/obs-parts) goes out when it changed. */
import { invoke } from "@tauri-apps/api/core";
import { api } from "../../lib/api";
import { type Attempt, progress, tally } from "../../lib/attempts";
import { loadChart } from "../../lib/charts";
import { shortDan } from "../../lib/dan";
import { holdRatio, patternWords, rankInfo } from "../../lib/format";
import { mapIndexOf } from "../../lib/history";
import { hudPrefs } from "../../lib/hud-layout";
import { lang } from "../../lib/i18n";
import { better, type ObsBest, type ObsConfig, type ObsCue, type ObsMap, type ObsSession, type ObsSessionPlay, type PartName, type Parts, sessionStartOf, triesPart } from "../../lib/obs-parts";
import { DEFAULT_ACCENT, events, setPrefs, store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import { TOSU_URL } from "../../lib/tosu-line";
import type { MapRow, SetRow } from "../../lib/types";
import { player } from "../../player";
import { visPrefs } from "../vis/host";
import { overlayEvents, overlayPort } from "./server";

/** a session isn't longer than this */
const DAY = 24 * 60 * 60_000;
/** ms between two looks when nothing happened: the player's place drifts, and a session ends by itself */
const PLAYER_AGAIN = 5000;
const SESSION_AGAIN = 60_000;
/** of a map's tries, and of a session's on its line */
const MOST_TRIES = 500;
const MOST_LINE = 400;
const BEST_PLAYS = 3;

// ── sending ──

type Files = { art?: (string | null)[]; audio?: (string | null)[] };
const told = new Map<PartName, string>();

/** The files a part names can be had from the pages' server from then on, and no others. */
function tell<Name extends PartName>(part: Name, value: Parts[Name], { art = [], audio = [] }: Files = {}): void {
  if (!overlayPort()) return;
  const files = { art: art.filter(Boolean), audio: audio.filter(Boolean) };
  const text = JSON.stringify([value, files]);
  if (told.get(part) === text) return;
  told.set(part, text);
  invoke("obs_part", { part, value, ...files }).catch((error) => {
    told.delete(part);
    console.warn("[obs]", part, error);
  });
}

/** Makes work that can be overtaken: `current()` is false once it was started again. */
function latest(work: (current: () => boolean) => Promise<void>): () => Promise<void> {
  let turn = 0;
  return () => {
    const mine = ++turn;
    return work(() => mine === turn);
  };
}

// ── maps ──

interface Row {
  map: MapRow;
  set: SetRow;
}
const ids = new Map<string, string>();
/** what osu! called maps that the library doesn't have */
const names = new Map<string, { title: string; version: string }>();

const rowAt = (at: number | undefined): Row | null => {
  const { maps, sets } = store.snap ?? {};
  const map = at === undefined ? undefined : maps?.[at];
  return map ? { map, set: sets![map.set] } : null;
};
export async function rowOf(md5: string): Promise<Row | null> {
  const id = ids.get(md5) ?? (await api.mapByMd5(md5).catch(() => null));
  if (!id) return null;
  ids.set(md5, id);
  return rowAt(mapIndexOf(id));
}
const coverOf = (row: Row | null): string | null => row?.map.bg ?? row?.set.bg ?? null;
const triesAt = (md5: string): Promise<Attempt[]> => api.attemptsForMap(md5, MOST_TRIES).catch(() => []);
const beatsOf = async (id: string): Promise<Pick<ObsMap, "beats" | "kiai">> => {
  const chart = await loadChart(id).catch(() => null);
  return { beats: chart?.beats ?? [], kiai: chart?.kiai ?? [] };
};

function patternsOf({ category, patterns }: MapRow): string[] {
  if (category) return [category];
  return patterns ? patternWords(patterns).split(", ").filter(Boolean).slice(0, 3) : [];
}

/** The library's best, or the one among the tries if that's higher. */
function bestOn({ best }: MapRow, tried: ObsBest | null): ObsBest | null {
  if (!best || best.rank < 0 || (tried && tried.score >= best.score)) return tried;
  return { score: best.score, accuracy: best.acc, rank: rankInfo(best.rank).label, pp: null };
}

/** A map of the library as the pages get it. */
export function describe(md5: string, { map, set }: Row, tried: ObsBest | null): ObsMap {
  return {
    md5, id: map.id, title: set.title, artist: set.artist, version: map.version, creator: set.creator, mode: map.mode,
    keys: map.mode === 3 ? Math.round(map.cs) : null, dan: map.dan ? shortDan(map.dan, holdRatio(map)) : null, patterns: patternsOf(map),
    sr: map.sr, srDt: map.srDt ?? null, srHt: map.srHt ?? null, bpm: map.bpm, length: map.length,
    bg: map.bg ?? set.bg ?? null, audio: map.audio ?? set.audio ?? null, beats: [], kiai: [], best: bestOn(map, tried),
  };
}
/** One that's only in osu!: there's no more than osu! says. */
const fromOsu = (md5: string, best: ObsBest | null): ObsMap => {
  const { title = "", artist = "", version = "", mode = 0 } = follow.latest ?? {};
  return { md5, id: null, title, artist, version, mode, creator: "", keys: null, dan: null, patterns: [], sr: null, srDt: null, srHt: null, bpm: 0, length: 0, bg: null, audio: null, beats: [], kiai: [], best };
};

const sendMap = latest(async (current) => {
  const md5 = follow.latest?.md5;
  if (!md5) {
    tell("map", null);
    return tell("tries", null);
  }
  const [row, all] = await Promise.all([rowOf(md5), triesAt(md5)]);
  if (!current()) return;
  const tries = triesPart(md5, all);
  tell("tries", tries);
  const map = row ? describe(md5, row, tries.best) : fromOsu(md5, tries.best);
  const files = { art: [map.bg], audio: [map.audio] };
  // at once, as the song card waits for it; the chart takes a moment longer
  tell("map", map, files);
  if (!row) return;
  const beats = await beatsOf(row.map.id);
  if (current()) tell("map", { ...map, ...beats }, files);
});

// ── the player ──

const sendPlayer = latest(async (current) => {
  const { now } = player;
  const row = now && rowAt(now.map);
  if (!now || !row) return tell("player", null);
  const beats = await beatsOf(row.map.id);
  if (!current()) return;
  tell("player", {
    ...beats, title: row.set.title, artist: row.set.artist, version: `${row.map.version} · mapped by ${row.set.creator}`,
    bg: now.bg ?? null, audio: now.audio,
    // beside osu! it's osu!'s song that's heard
    playing: player.playing && !follow.alongside, rate: player.rate, pos: player.audio.currentTime, at: Date.now(),
  }, { art: [now.bg ?? null], audio: [now.audio] });
});

// ── the session ──

let clips = 0;

const sendSession = latest(async (current) => {
  const now = Date.now();
  const all = await api.attemptsSince(now - DAY).catch((): Attempt[] => []);
  if (!current()) return;
  const start = sessionStartOf(all, now, store.prefs.obs?.sessionFrom);
  const tries = all.filter(({ started }) => started >= start).sort((a, b) => a.started - b.started);
  const top = await bestPlays(tries);
  const costly = await costliest(tries);
  if (!current()) return;
  const { tries: count, pass, fail, left } = tally(tries);
  tell("session", {
    start, clips, top, costly, tries: count, passes: pass, fails: fail, left,
    line: tries.slice(-MOST_LINE).map((one) => ({ md5: one.md5, at: one.started, outcome: one.outcome, got: one.outcome === "pass" ? 1 : progress(one) ?? 0 })),
  }, { art: [...top.map(({ bg }) => bg), costly?.bg ?? null] });
});

/** A map's title, difficulty and cover; null for one nobody has a name for. */
async function wordsOf(md5: string): Promise<{ title: string; version: string; bg: string | null } | null> {
  const row = await rowOf(md5);
  if (row) return { title: row.set.title, version: row.map.version, bg: coverOf(row) };
  const name = names.get(md5);
  return name ? { ...name, bg: null } : null;
}

async function bestPlays(tries: Attempt[]): Promise<ObsSessionPlay[]> {
  const passes = tries.filter(({ outcome }) => outcome === "pass").sort((a, b) => Number(better(b, a)) - Number(better(a, b)));
  const plays = new Map<string, ObsSessionPlay>();
  for (const pass of passes) {
    if (plays.size === BEST_PLAYS) break;
    const words = plays.has(pass.md5) ? null : await wordsOf(pass.md5);
    if (!words) continue;
    const before = (await triesAt(pass.md5)).filter(({ outcome, started }) => outcome === "pass" && started < pass.started);
    plays.set(pass.md5, { ...words, rank: pass.rank, accuracy: pass.accuracy, pp: pass.pp, fc: !pass.misses, best: before.every((one) => better(pass, one)) });
  }
  return [...plays.values()];
}

/** The map that was tried most, and of those that failed most. */
async function costliest(tries: Attempt[]): Promise<ObsSession["costly"]> {
  const maps = [...new Set(tries.map(({ md5 }) => md5))].map((md5) => {
    const own = tries.filter((one) => one.md5 === md5);
    return { md5, own, ...tally(own) };
  });
  maps.sort((a, b) => b.tries - a.tries || b.fail - a.fail);
  for (const { md5, own, tries: count, pass, fail } of maps) {
    if (count < 2) return null;
    const words = await wordsOf(md5);
    if (!words) continue;
    const time = own.reduce((sum, { started, ended }) => sum + Math.max(0, ended - started), 0);
    return { ...words, tries: count, fails: fail, minutes: Math.round(time / 60_000), passed: pass > 0 };
  }
  return null;
}

/** Another clip was saved. */
export function clipSaved(): void {
  clips++;
  void sendSession();
}
/** It begins now, whatever was before. */
export function newSession(): void {
  clips = 0;
  setPrefs({ obs: { ...store.prefs.obs, sessionFrom: Date.now() } });
  void sendSession();
}

// ── the rest ──

export function obsConfig(): ObsConfig {
  const { accent, reduceMotion, obs } = store.prefs;
  return { tosu: TOSU_URL, lang, accent: accent || DEFAULT_ACCENT, reduceMotion: !!reduceMotion, vis: visPrefs(), hud: hudPrefs(obs?.hud) };
}

let cues = 0;
/** Shows a card right away. */
export async function cue(kind: ObsCue["kind"]): Promise<void> {
  if (kind === "session") await sendSession();
  tell("cue", { n: ++cues, kind });
}

const SEND = { map: sendMap, player: sendPlayer, session: sendSession };
const send = (...parts: (keyof typeof SEND)[]): void => parts.forEach((part) => void SEND[part]());

export function initObsFeed(): void {
  const all = (): void => {
    told.clear();
    if (!overlayPort()) return;
    tell("config", obsConfig());
    send("map", "player", "session");
  };
  let port = overlayPort();
  overlayEvents.on("change", () => {
    if (port !== overlayPort()) all();
    port = overlayPort();
  });
  events.on("prefs", () => tell("config", obsConfig()));
  events.on("library", () => send("map", "player"));
  follow.bus.on("map", (md5) => {
    const { title, version, md5: latest } = follow.latest ?? {};
    if (title && latest === md5) names.set(md5, { title, version: version! });
    send("map");
  });
  follow.bus.on("attempt", () => send("map", "session"));
  for (const what of ["track", "state", "rate"] as const) player.bus.on(what, () => send("player"));
  player.audio.addEventListener("seeked", () => send("player"));
  setInterval(() => overlayPort() && player.playing && send("player"), PLAYER_AGAIN);
  setInterval(() => overlayPort() && send("session"), SESSION_AGAIN);
}
