/* library.ts: the preview's library, charts, plays, skins and settings. */
import type { CareReport, ChartMods, LibraryStatus, PpHits, PpSheet, ReplayEntry, SkinList } from "./types";
import { chance } from "../chance";
import { danAt, msdAt, replayOf, soundsOf } from "../charts";
import { allRates, chartFor, history, livePlays, snapshot, world } from "../world";
import { emit } from "./events";
import { type Commands, fail, kept, newId, sleep, ways } from "./kept";

const settings = kept<Record<string, any>>("settings", { lazerPath: null, stablePath: null, useStable: true, stableImport: false, autoRescan: true, termsAsked: true, online: true, tosuPath: null, ui: {} });
const remembered = kept<Record<string, unknown>>("remembered", {});
const goals = kept<{ id: string }[]>("goals", []);
const tries = kept<Record<string, any>[]>("tries", []);
export const synced = kept("synced", 0);

const LAZER = { path: "C:\\Preview\\osu", storage: "C:\\Preview\\osu", realmSize: 31_457_280, realmModified: Date.now() - 86_400_000 };
const STABLE = { path: "C:\\Preview\\osu!", songs: "C:\\Preview\\osu!\\Songs", dbSize: 130_784, dbModified: Date.now() - 86_400_000 };
const counts = { sets: world.sets.length, maps: world.maps.length, scores: world.plays.length, collections: 3 };

function change(patch: Record<string, unknown>): unknown {
  const now = settings.get();
  settings.set({ ...now, ...patch, ui: { ...now.ui, ...(patch.ui as object) } });
  return settings.get();
}

function status(): LibraryStatus {
  const read = !ways.fresh;
  const scannedAt = read ? Date.now() - 120_000 : null;
  return {
    install: LAZER, defaultPath: LAZER.path, scannedAt, counts: read ? counts : null, changed: false, scanning: false,
    stable: { install: STABLE, defaultPath: STABLE.path, enabled: true, scannedAt, counts: read ? { sets: 0, maps: 0, collections: 0 } : null },
  };
}

async function scan(): Promise<typeof counts> {
  for (const [stage, total] of Object.entries({ copy: 1, sets: counts.sets, scores: counts.scores, collections: counts.collections, import: 1 }))
    for (const part of [0, 0.5, 1]) {
      void emit("scan-progress", { stage, done: Math.round(total * part), total });
      await sleep(120);
    }
  ways.fresh = false;
  return counts;
}

async function care(): Promise<CareReport> {
  for (let done = 0; done <= 10; done++) {
    void emit("care-progress", { done, total: 10 });
    await sleep(70);
  }
  const random = chance(3);
  const sets = world.sets.map(({ id }) => {
    const kinds: [number, number, number, number, number] = [random.between(2, 9) * 1e6, random() < 0.2 ? random.between(10, 90) * 1e6 : 0, random.between(1, 30) * 1e5, random.between(0, 40) * 1e5, random.between(1, 9) * 1e4];
    return { id, kinds, size: kinds.reduce((a, b) => a + b) };
  });
  const named = world.sets.slice(4, 8).map(({ id, onlineId, title, artist, creator, bg, added, maps }) => ({ id, source: "lazer" as const, onlineId, title, artist, creator, bg, added, maps: maps.length }));
  return {
    sets, lazerSize: sets.reduce((sum, { size }) => sum + size, 0), stableSize: 0, named,
    duplicates: [{ kind: "reupload", sets: [named[0].id, named[1].id], shared: 2 }],
    broken: [{ set: named[2].id, what: "song", how: "missing", name: "audio.mp3", count: 3 }, { set: named[3].id, what: "background", how: "broken", name: "bg.jpg", count: 1 }],
  };
}

/** About right, and enough to see it move. */
function worth({ id, mods, rate, plays }: { id: string; mods: string[]; rate: number; plays: PpHits[] }): PpSheet {
  const map = world.mapOf(id) ?? fail("chart-missing", "This difficulty isn't in the preview.");
  const stars = map.sr * rate ** 0.85 * (mods.includes("HR") ? 1.07 : 1);
  const total = map.objects;
  const less = (mods.includes("NF") ? 0.9 : 1) * (mods.includes("EZ") ? 0.6 : 1);
  const price = ({ great = 0, good = 0, ok = 0, meh = 0, miss = 0, acc }: PpHits): { pp: number; acc: number } => {
    const got = acc === undefined ? Math.max(0, 1 - (great * 0.06 + good * 0.35 + ok * 0.67 + meh * 0.84 + miss) / total) : acc / 100;
    return { acc: got, pp: stars ** 2.7 * 2.2 * less * got ** 8 * 0.97 ** miss };
  };
  return { mode: map.mode, stars, max: price({}).pp, maxCombo: total, total, tiny: map.mode === 2 ? 200 : 0, plays: plays.map(price) };
}

const replays = (id: string): ReplayEntry[] =>
  world.plays.filter((play) => play.map === id && !play.failed).slice(0, 5).map((play, i) => ({
    id: `${id}/${i}`, user: world.user.name, date: play.date, accuracy: play.acc, score: play.score, rank: play.rank, combo: play.combo, mods: play.mods ?? [], rate: play.rate, statistics: JSON.stringify(play.hits),
  }));

function replay(id: string): unknown {
  const map = id.startsWith("live-") ? livePlays().find((play) => play.id === id)?.map : id.split("/")[0];
  const chart = chartFor(map ?? "");
  return { mode: chart.mode, player: world.user.name, beatmapMd5: map, frames: replayOf(chart, id.length + id.charCodeAt(id.length - 1)) };
}

/** The fake tosu knows a map only by its place. */
const byMd5 = (md5: string): string | null => world.mapOf(md5)?.id ?? (/^0{26}/.test(md5) ? world.maps[parseInt(md5, 16)]?.id : undefined) ?? null;

const CLICKS = ["normal", "soft", "drum"].flatMap((bank) => ["hitnormal", "hitclap", "hitwhistle", "hitfinish"].map((sound) => `${bank}-${sound}.wav`));
const skins: SkinList = {
  skins: (["argon", "argon-pro", "triangles", "classic", "retro"] as const).map((kind) => ({ id: kind, kind, name: `osu! "${kind}"`, creator: "team osu!", protected: true })),
  selected: "argon", classic: CLICKS, retro: CLICKS, triangles: CLICKS, argon: CLICKS, argonPro: CLICKS,
};

export const library: Commands = {
  get_settings: () => settings.get(),
  update_settings: ({ patch }) => change(patch),
  set_online: ({ on }) => change({ online: on, termsAsked: true }),
  inspect_lazer_path: () => LAZER,
  inspect_stable_path: ({ path }) => ({ ...STABLE, path }),
  library_status: status,
  library_care: care,
  scan_library: scan,
  get_library: snapshot,

  get_chart: ({ id, mods }) => ((mods as ChartMods | null)?.mirror ? mirrored(chartFor(id)) : chartFor(id)),
  get_dan: ({ id, rate }) => danAt(world.mapOf(id)!, rate),
  get_msd: ({ id, rate }) => msdAt(world.mapOf(id)!, rate),
  msd_rates: ({ keys }) => allRates(keys),
  get_pp: (args) => worth(args as Parameters<typeof worth>[0]),
  get_hitsounds: ({ id }) => soundsOf(chartFor(id)),
  map_video: () => null,
  map_storyboard: () => null,
  map_by_md5: ({ md5 }) => byMd5(md5),

  get_history: () => ({ ...history(), syncedAt: synced.get() || undefined }),
  sync_map_scores: () => 0,
  live_plays: livePlays,
  live_play: ({ id }) => livePlays().find((play) => play.id === id) ?? null,
  replays_for_map: ({ id }) => replays(id),
  online_replays_for_map: () => [],
  get_replay: ({ id }) => replay(id),
  live_replay: ({ id }) => replay(id),

  get_skins: () => skins,
  get_skin_files: () => [],

  get_kept: () => remembered.get(),
  set_kept: ({ key, value }) => remembered.set({ ...remembered.get(), [key]: value }),
  get_goals: () => goals.get(),
  put_goal: ({ goal }) => goals.set([...goals.get().filter(({ id }) => id !== goal.id), goal]),
  delete_goal: ({ id }) => goals.set(goals.get().filter((goal) => goal.id !== id)),

  save_attempt({ attempt }) {
    const id = (tries.get()[0]?.id ?? 0) + 1;
    tries.set([{ ...attempt, id }, ...tries.get()].slice(0, 500));
    return id;
  },
  attempts_for_map: ({ md5, limit = 200 }) => tries.get().filter((attempt) => attempt.md5 === md5).slice(0, limit),
  attempts_since: ({ since }) => tries.get().filter(({ started }) => started >= since),
  tries_between: ({ from, to }) => tries.get().filter(({ started }) => started >= from && started < to).reverse().map((attempt) => ({ ...attempt, map: byMd5(attempt.md5) })),
  heart_tries: () => tries.get().filter(({ heart }) => heart).map(({ heart, ...attempt }) => ({ ...attempt, ...heart, hrv: heart.hrv ?? null })),

  /** the browser downloads it */
  save_file(bytes) {
    const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([bytes as unknown as BlobPart])), download: `osu-mate-${newId()}` });
    link.click();
    return link.download;
  },
};

function mirrored(chart: ReturnType<typeof chartFor>): ReturnType<typeof chartFor> {
  return chart.mode === 3 ? { ...chart, notes: chart.notes.map((value, i) => (i % 3 === 1 ? chart.keys - 1 - value : value)) } : chart;
}
