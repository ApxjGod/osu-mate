/* osu.ts: osu! in the preview: the account, other players, searching and adding beatmaps. Nothing is asked of
 * any real server. */
import type { MapRow, CollectorCollection, FoundSet, Friend, MirrorPage, MirrorQuery, OsuAccount, OsuPractice, OsuStandardComparison, OsuStandardResult, OtherScore, Play } from "./types";
import { chance } from "../chance";
import { msdRates } from "../charts";
import { etterna, makeSets, MODES, world } from "../world";
import { emit } from "./events";
import { type Commands, fail, kept, sleep, ways } from "./kept";
import { synced } from "./library";

/** what's on osu! and not in the library, after which come sets that are in both */
export const online = makeSets(260, 100_000);
const account = kept<OsuAccount | null>("account", null);
const ACCOUNT: OsuAccount = { id: world.user.id, username: world.user.name, avatar: null, country: "DE", mode: "osu", rank: world.stats.osu!.rank, countryRank: world.stats.osu!.countryRank, pp: world.stats.osu!.pp };
let stopped = false;

/** Waits, a bit at a time; false once it was stopped. */
async function goOn(ms: number): Promise<boolean> {
  for (let left = ms; left > 0 && !stopped; left -= 50) await sleep(50);
  return !stopped;
}

async function login(): Promise<OsuAccount> {
  stopped = false;
  if (!(await goOn(1500))) fail("login-cancelled", "The login was cancelled.");
  account.set(ACCOUNT);
  return ACCOUNT;
}

// ── other players ──

function scoreOf(index: number, acc: number): OtherScore {
  const map = world.maps[index];
  const { onlineId, title, artist } = world.setOf(map);
  return { beatmapId: map.onlineId!, setId: onlineId!, title, artist, version: map.version, sr: map.sr, acc, score: Math.round(1e6 * acc ** 6), pp: Math.round(map.sr ** 2.7 * 2.2), misses: 1, rank: acc > 0.95 ? "S" : "A", passed: true, mods: [], date: new Date(Date.now() - index * 3_600_000).toISOString() };
}

function friend(who: string, mode: string): Friend {
  const of = world.maps.flatMap((map, i) => (map.mode === MODES.indexOf(mode as (typeof MODES)[number]) ? [i] : []));
  const random = chance(who.length * 31);
  return {
    id: Number(who) || 100 + who.length, name: /^\d+$/.test(who) ? `Player ${who}` : who, avatar: null, country: "KR", online: random() < 0.5, pp: random.between(1500, 9000), rank: random.between(900, 90_000), accuracy: 0.978, playCount: 23_456,
    recent: of.slice(0, 5).map((i) => scoreOf(i, 0.9 + random() * 0.1)),
    best: of.slice(20, 40).map((i) => scoreOf(i, 0.95 + random() * 0.05)),
  };
}

/** Somebody good, on charts that are half in the library. */
async function compare(name: string): Promise<unknown> {
  stopped = false;
  const tell = (stage: string, done: number, total: number): void => void emit("compare-progress", { stage, done, total });
  tell("player", 0, 0);
  await goOn(300);
  if (/^nobody$/i.test(name)) fail("player-not-found", `osu! has no player called ${name}.`);
  const four = [...world.maps, ...online.maps].filter((map) => map.mode === 3 && map.cs === 4 && map.sr > 3);
  for (const [stage, total] of [["scores", 12], ["charts", four.length]] as const)
    for (let done = 0; done <= 10; done++) {
      tell(stage, Math.round((total * done) / 10), total);
      if (!(await goOn(100))) fail("cancelled", "Cancelled");
    }
  const charts = four.map(chartOf);
  const plays = four.map((map, i): Play => {
    const acc = 0.99 - (i % 7) * 0.008;
    return { map: `o${map.onlineId}`, beatmapId: map.onlineId, mode: 3, date: Date.now() - i * 86_400_000, rank: 4, acc, score: 950_000, combo: 1000, source: "osu", id: 9_000_000 + i, top: i + 1, ...etterna(map, 1, acc) };
  });
  return { player: { id: 7, name, country: "KR", rank: 1234, countryRank: 56, pp: 9876.5, accuracy: 0.9812, playCount: 45_678 }, charts, plays, unreadable: 2 };
}

function chartOf(map: MapRow) {
  const mine = world.mapOf(map.id);
  const { onlineId: setId, title, artist, creator } = (mine ? world : online).sets[map.set];
  const { onlineId, mode, cs, sr, srHt, srDt, shares, version } = map;
  return { id: `o${onlineId}`, beatmapId: onlineId!, setId, mode, cs, sr, srHt, srDt, shares, version, title, artist, creator, msdRates: msdRates(map), library: mine?.id };
}

const SKILLS = ["Wide angle aim", "Precision", "Accuracy", "Snap aim", "Finger control", "Aim stamina", "Speed", "Density reading", "Tapping stamina", "Slider control", "Flow aim"].map((label) => ({ id: label.toLowerCase().replaceAll(" ", "-"), label }));
const skillValue = (i: number): number => 21 + 4 * Math.sin(i * 2.1);
function standard(plays: unknown[]): OsuStandardResult {
  const summary = { plays: plays.length, maps: plays.length, comfortStars: 4.6, peakStars: 6.1 };
  return {
    overall: 21.4, summary,
    skills: SKILLS.map(({ id, label }, i) => ({
      id, label, value: skillValue(i), confidence: 1 - i * 0.05,
      evidence: plays.slice(i % 4, (i % 4) + (i === 9 ? 3 : 5)).map((_, n) => ({ play: (i % 4) + n, worth: skillValue(i) - n * 0.7 })),
    })),
    trend: Array.from({ length: 20 }, (_, i) => ({ date: Date.now() - (20 - i) * 30 * 86_400_000, values: [21.4, ...SKILLS.map((_, n) => skillValue(n))].map((value, n) => value * (0.75 + i / 80 + Math.sin(i + n) / 60)) })),
  };
}
const osuMaps = online.maps.filter(({ mode }) => mode === 0);
const about = ({ onlineId, version, set }: (typeof osuMaps)[number]) => ({ beatmapId: onlineId!, setId: online.sets[set].onlineId!, title: online.sets[set].title, titleUnicode: "", artist: online.sets[set].artist, artistUnicode: "", version });
async function compareStandard(name: string): Promise<OsuStandardComparison> {
  if (name === "nobody") fail("not-found", "osu! has no player with that name.");
  for (let done = 0; done <= 40; done += 8) {
    await emit("compare-progress", { stage: "charts", done, total: 40 });
    await sleep(150);
  }
  const plays = osuMaps.slice(0, 9).map((map, i) => ({ ...about(map), mods: i % 3 ? [] : ["HD", "DT"], acc: 0.99 - i / 150, date: Date.now() - i * 86_400_000 }));
  return {
    player: { id: 7, name, rank: 1234, pp: 9876.5, accuracy: 0.9812 }, overall: 23.1, plays,
    skills: SKILLS.map(({ id, label }, i) => ({ id, label, value: skillValue(i + 3) + 1.5, confidence: 1, evidence: [0, 1, 2, 3, 4].map((n) => ({ play: (i + n) % plays.length, worth: skillValue(i + 3) + 1.5 - n * 0.6 })) })),
  };
}
async function recommend(skills: { id: string; value: number }[]): Promise<OsuPractice> {
  for (let done = 0; done <= 60; done += 15) {
    await emit("recommend-progress", { stage: "charts", done, total: 60 });
    await sleep(150);
  }
  const some = (from: number, value: number, mods: string[]) => osuMaps.slice(from, from + 5).map((map, i) => ({ ...about(map), value: value * (1.02 + i / 100), after: value + 0.4 + i / 10, mods, rate: mods.includes("DT") ? 1.5 : 1 }));
  return [...skills].sort((a, b) => a.value - b.value).map(({ id, value }, i) => ({
    skill: id, label: SKILLS.find((one) => one.id === id)!.label, from: value, lo: value * 1.01, hi: value * 1.1, picks: some(i, value, i % 2 ? ["DT"] : []),
    byMods: Object.fromEntries(["", "DT", "HR", "HD", "HDDT", "HRDT", "HDHR"].map((mods, n) => [mods, some(i + n, value, mods.match(/../g) ?? [])])),
  }));
}

// ── beatmaps on osu! ──

function search({ text, mode, keys, srMin, srMax, status, sort, page }: MirrorQuery): MirrorPage {
  if (ways.offline) fail("search-failed", "The mirrors couldn't search right now (preview HTTP 503)");
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = online.sets.flatMap((set): FoundSet[] => {
    const name = `${set.title} ${set.artist} ${set.creator} ${set.tags}`.toLowerCase();
    if (!words.every((word) => name.includes(word)) || (status.length && !status.includes(set.status))) return [];
    const maps = set.maps.map((i) => online.maps[i]).filter((map) => mode === null || map.mode === mode).map(({ onlineId, version, mode: of, sr, cs, ar, od, bpm, length, objects, holds }) => ({
      id: onlineId!, mode: of, version, sr, cs, ar, od, bpm, length: length / 1000, circles: objects - holds, sliders: holds,
      matches: (!keys.length || (of === 3 && keys.includes(cs))) && sr >= (srMin ?? 0) && sr <= (srMax ?? Infinity),
    }));
    const { onlineId, title, titleUnicode, artist, creator, status: at, ranked } = set;
    return maps.some(({ matches }) => matches) ? [{ id: onlineId!, title, titleUnicode, artist, creator, status: at, ranked, plays: (onlineId! % 977) * 1000, favourites: onlineId! % 613, video: onlineId! % 5 === 0, maps }] : [];
  });
  const by: Partial<Record<MirrorQuery["sort"], (set: FoundSet) => number>> = { ranked: (set) => -(set.ranked ?? 0), plays: (set) => -set.plays, favourites: (set) => -set.favourites, stars: (set) => set.maps[0].sr };
  const order = by[sort];
  if (order) found.sort((a, b) => order(a) - order(b));
  return { sets: found.slice(page * 50, page * 50 + 50), more: found.length > page * 50 + 50, mirror: "preview", plain: false };
}

/** Links with "fail" in them do; every ninth does anyway. */
async function add(links: string[]): Promise<unknown> {
  stopped = false;
  const summary = { imported: 0, skipped: 0, failed: 0, cancelled: 0, stopped: null };
  const waiting = [...links.entries()];
  let ready: number[] = [];
  const setOf = (index: number): number | null => Number(/(\d+)/.exec(links[index])?.[1]) || null;
  const tell = (index: number, stage: string, more: object = {}): void => void emit("import-progress", { index, set: setOf(index), stage, title: null, done: 0, total: 0, message: null, ...more });
  const load = async (): Promise<void> => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [index, link] = next;
      if (index % 5 === 3 && !stopped) {
        tell(index, "held", { total: 3 });
        await goOn(3000);
      }
      const total = 5e6;
      for (let done = 0; done < 10 && !stopped; done++) {
        tell(index, "downloading", { done: (total * done) / 10, total });
        await goOn(90);
      }
      if (stopped) {
        tell(index, "skipped", { message: "Cancelled" });
        summary.cancelled++;
      } else if (link.includes("fail") || index % 9 === 8) {
        tell(index, "error", { message: "No download mirror has this set (preview 404)" });
        summary.failed++;
      } else {
        tell(index, "ready");
        ready.push(index);
      }
    }
  };
  const bring = async (): Promise<void> => {
    const batch = ready;
    ready = [];
    for (const index of batch) tell(index, "importing");
    await sleep(900);
    for (const index of batch) tell(index, "done");
    summary.imported += batch.length;
  };
  let loading = true;
  const loaded = Promise.all([load(), load(), load()]).then(() => (loading = false));
  while (loading) {
    if (ready.length >= 10) await bring();
    await sleep(100);
  }
  await loaded;
  if (ready.length) await bring();
  return summary;
}

/** Every difficulty there is, as the pp maps page gets it. */
function catalog(mode: number): { diffs: string; sets: string } {
  const [diffs, sets] = [["m,b,x,pp99,v,s,l,d,ar,cs,accuracy,drain,p"], ["s,t,art,bpm"]];
  for (const from of [online, world])
    for (const set of from.sets) {
      const of = set.maps.map((i) => from.maps[i]).filter((map) => map.mode === mode && map.status > 0);
      if (!of.length) continue;
      sets.push([set.onlineId, set.title, set.artist, of[0].bpm].join());
      for (const map of of)
        for (const [mods, harder] of [[0, 1], [64, 1.4]])
          diffs.push([mods, map.onlineId, map.onlineId! % 400, (map.sr * harder) ** 2.7 * 2.2, map.version, set.onlineId, map.length / 1000, map.sr * harder, map.ar, map.cs, map.od, map.hp, map.onlineId! % 90_000].join());
    }
  return { diffs: diffs.join("\n"), sets: sets.join("\n") };
}

async function played(): Promise<unknown> {
  for (let read = 100; read <= 1200; read += 100) {
    void emit("played-progress", read);
    await sleep(100);
  }
  const missing = online.sets.slice(0, 160).map(({ onlineId, title, artist, creator, maps, status }, i) => ({ id: onlineId, title, artist, creator, plays: 160 - i, maps: maps.length, status: status === 4 ? "loved" : "ranked", top: i % 7 === 0, inStable: i % 5 === 0 }));
  return { missing, played: 900, read: 1200 };
}

const collector = (id: number): CollectorCollection => {
  const some = online.sets.slice(0, 24);
  return { id, name: `Collection ${id}`, uploader: "Moko", beatmapCount: some.length, favourites: 12, setIds: some.map((set) => set.onlineId!), beatmapIds: some.map((set) => online.maps[set.maps[0]].onlineId!) };
};

const running = (): boolean => ways.osu === "running";
/** It takes a moment to close, as the real one does. */
function close(): number {
  if (!running()) return 0;
  setTimeout(() => (ways.osu = "closed"), 2000);
  return 1;
}

function readiness(): unknown {
  const [reason, message] = {
    closed: [null, null],
    running: ["running", "That can't be done while osu!lazer is open."],
    untested: ["untested", "osu!lazer 2026.1012.0 isn't tested with osu!mate's import yet; importing stays off until it is."],
  }[ways.osu];
  return { ready: !reason, reason, message, version: "2026.1005.0-lazer", tested: ways.osu !== "untested", running: running(), testedVersions: ["2026.1005.0-lazer"], unfinished: 0 };
}

export const osu: Commands = {
  osu_account: () => account.get(),
  osu_refresh_account: () => account.get(),
  osu_login: login,
  osu_login_cancel: () => void (stopped = true),
  osu_logout() {
    account.set(null);
    void emit("history-changed", true);
  },
  async sync_osu_scores() {
    if (!account.get()) fail("osu-logged-out", "You're not logged in to osu!.");
    await sleep(1200);
    synced.set(Date.now());
    void emit("history-changed", false);
    return { added: 0, total: world.plays.length, at: Date.now() };
  },
  osu_friend: ({ who, mode }) => friend(who, mode),
  osu_user_score: () => scoreOf(0, 0.97),
  osu_place: ({ pp, rank }) => (pp ? { pp, rank: Math.round(4e8 / (pp + 200) ** 1.2) } : { pp: Math.round((4e8 / rank) ** (1 / 1.2) - 200), rank }),
  osu_mapper: ({ who }) => ({ id: 7, name: who, sets: online.sets.slice(0, 6).map(({ onlineId, title, artist, maps }) => ({ id: onlineId, title, artist, status: "pending", updated: new Date().toISOString(), stars: maps.map((i) => online.maps[i].sr) })) }),
  osu_beatmap({ id }) {
    const from = online.maps.some((map) => map.onlineId === id) ? online : world;
    const map = from.maps.find((one) => one.onlineId === id) ?? fail("not-found", "osu! has no such beatmap.");
    const { onlineId: setId, title, artist, creator } = from.sets[map.set];
    return { id, setId, title, artist, creator, version: map.version, mode: map.mode, sr: map.sr, length: map.length };
  },
  get_profile_extras: () => ({ pinned: [], favourites: [...online.sets.slice(0, 5), ...world.sets.slice(0, 2)].map(({ onlineId, title, artist, creator }) => ({ id: onlineId, title, artist, creator, covers: {} })), favouritesTotal: 7, coverUrl: null, achievements: [] }),
  compare_player: ({ name }) => compare(name.trim()),
  async rate_charts({ beatmaps }) {
    await sleep(900);
    return online.maps.filter(({ onlineId }) => beatmaps.includes(onlineId)).map(chartOf);
  },
  cancel_compare: () => void (stopped = true),
  osu_standard: ({ plays }) => standard(plays),
  osu_recommendations: ({ wish }) => recommend(wish.skills),
  compare_osu_standard: ({ name }) => compareStandard(name.trim()),

  search_mirrors: ({ query }) => search(query),
  find_set: async ({ set, beatmap }) => {
    await sleep(400);
    const all = search({ text: "", mode: null, keys: [], srMin: null, srMax: null, status: [], sort: "relevance", page: 0 }).sets;
    return all.find(({ id, maps }) => id === set || maps.some((map) => map.id === beatmap)) ?? fail("search-failed", "The mirrors couldn't search right now (preview HTTP 404)");
  },
  get_pp_map_data: ({ mode }) => catalog(mode),
  search_skin_catalog: ({ query }) => ["Rafis", "Azer", "WhitePringles", "Aristia", "Boop"].filter((name) => name.toLowerCase().includes(query.toLowerCase())).map((name, i) => ({ slug: name.toLowerCase(), name, creator: "Moko", uses: 900 - i * 120, modes: ["osu"], playable: false })),
  find_played_sets: played,
  get_collector_collection: ({ id }) => collector(id),
  import_beatmaps: ({ links }) => add(links),
  cancel_import: () => void (stopped = true),
  lazer_import_status: readiness,
  repair_lazer_sets: () => ({ finished: 0, failed: 0 }),
  osu_running: () => ({ lazer: running(), stable: false }),
  launch_osu: () => void (ways.osu = "running"),
  close_osu: close,
  close_lazer: close,
};
