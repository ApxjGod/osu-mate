/* world.ts: a made-up player, with a library and two years of plays. `?sets=5000` in the address makes it big. */
import type { BestScore, History, LivePlay, MapRow, OsuModeStats, Play, SetRow, Snapshot } from "../../src/lib/types";
import { chance } from "./chance";
import { chartOf, msdRates, msdRow } from "./charts";

const DAY = 86_400_000;
const NOW = Date.now();
const WORDS = {
  first: ["Neon", "Silent", "Paper", "Crystal", "Midnight", "Electric", "Hollow", "Golden", "Falling", "Lunar", "Broken", "Velvet", "Distant", "Burning", "Frozen"],
  second: ["Horizon", "Garden", "Signal", "Lanterns", "Parade", "Machine", "Waltz", "Comet", "Tides", "Orchard", "Skyline", "Mirage", "Engine", "Harbour", "Reverie"],
  artist: ["Kitsune Arcade", "mirrorfield", "Studio Nadir", "Hoshi & the Tapes", "voltaline", "Ama no Kawa", "Plastic Weather", "DJ Pancake", "Lowlight Choir", "tetrapod"],
  mapper: ["Pillowcase", "Raven Tea", "sixteenth", "Moko", "ultraviolet_", "Clover"],
  tags: ["electronic instrumental", "rock japanese", "drum and bass", "game soundtrack", "pop english", "artcore piano"],
};
const JAPANESE = ["夜のパレード", "水晶の庭", "星屑エンジン", "紙の灯り", "遠い地平線"];
const NAMES = ["Easy", "Normal", "Hard", "Insane", "Expert", "Another", "Extra"];
const STATUSES = [1, 1, 1, 1, 4, 2, -2, 0];
export const MODES = ["osu", "taiko", "fruits", "mania"] as const;
const uuid = (kind: number, n: number): string => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const round = (value: number, places = 2): number => Math.round(value * 10 ** places) / 10 ** places;

/** Beatmap sets from a number on. Those past the library are on osu! only. */
export function makeSets(count: number, from = 0): { sets: SetRow[]; maps: MapRow[] } {
  const sets: SetRow[] = [];
  const maps: MapRow[] = [];
  for (let n = from; n < from + count; n++) {
    const random = chance(n + 11);
    const mode = [0, 3, 0, 3, 1, 0, 3, 2][n % 8];
    const bpm = random.between(12, 22) * 10;
    const length = random.between(60, 170) * 1000;
    const status = random.pick(STATUSES);
    const japanese = random() < 0.2;
    const added = NOW - n * DAY * 1.7 - random() * DAY;
    const set: SetRow = {
      id: uuid(1, n),
      onlineId: 900_000 + n * 7,
      status, added,
      ranked: status > 0 ? added - random.between(30, 2000) * DAY : undefined,
      title: `${random.pick(WORDS.first)} ${random.pick(WORDS.second)}`,
      titleUnicode: japanese ? random.pick(JAPANESE) : undefined,
      artist: random.pick(WORDS.artist),
      creator: random.pick(WORDS.mapper),
      tags: random.pick(WORDS.tags),
      bg: `cover-${n}`,
      audio: `song-${n}-${bpm}-${length / 1000}`,
      preview: 20_000,
      maps: [],
    };
    const keys = mode === 3 ? random.pick([4, 4, 4, 7]) : 0;
    let sr = 1.2 + random() * 1.4;
    for (let i = 0; i < random.between(2, 5); i++) {
      const shares = Array.from({ length: 6 }, () => random.between(0, 40));
      const total = shares.reduce((a, b) => a + b) || 1;
      const nps = 1 + sr * 1.5;
      const map: MapRow = {
        set: sets.length,
        id: uuid(0, n * 10 + i),
        onlineId: 2_000_000 + n * 10 + i,
        version: `${keys ? `[${keys}K] ` : ""}${NAMES[Math.min(NAMES.length - 1, Math.floor(sr - 0.6))]}`,
        mode, status, bpm, length,
        sr: round(sr),
        objects: Math.round((length / 1000) * nps),
        holds: Math.round((length / 1000) * nps * 0.15),
        hp: round(3 + sr * 0.6, 1),
        cs: keys || round(3 + sr * 0.2, 1),
        od: round(4 + sr * 0.7, 1),
        ar: round(Math.min(10, 5 + sr * 0.8), 1),
        bg: set.bg, audio: set.audio, preview: set.preview,
        peak: round(nps * 1.8, 1),
      };
      if (keys) {
        map.shares = shares.map((share) => Math.round((share / total) * 100));
        const [overall, ...skills] = msdRow(map, 1);
        Object.assign(map, {
          srHt: round(sr * 0.79), srDt: round(sr * 1.4), msd: overall, notesKey: `notes-${n}-${i}`,
          msdSkill: (["stream", "jumpstream", "handstream", "stamina", "jackspeed", "chordjack", "technical"] as const)[skills.indexOf(Math.max(...skills))],
          category: random.pick(["Stream", "Jumpstream", "Handstream", "Chordjacks", "Stream Tech"]),
          patterns: random.pick(["stream", "jumpstream", "handstream stream", "chordjack"]),
          danValue: round(sr * 1.35 - 1, 1), dan: `Reform ${Math.max(1, Math.min(10, Math.round(sr * 1.35 - 1)))} mid`,
        });
      }
      set.maps.push(maps.length);
      maps.push(map);
      sr += 0.6 + random() * 0.9;
    }
    sets.push(set);
  }
  return { sets, maps };
}

const RANKS = ["D", "C", "B", "A", "S", "SH", "X", "XH"];
const rankOf = (acc: number): number => (acc >= 1 ? 6 : acc >= 0.95 ? 4 : acc >= 0.9 ? 3 : acc >= 0.8 ? 2 : acc >= 0.7 ? 1 : 0);

/** What a play is worth to Etterna. */
export const etterna = (map: MapRow, rate: number, acc: number): Pick<Play, "wife" | "ssr"> => {
  const wife = Math.max(0, acc - 0.012);
  return { wife, ssr: msdRow(map, rate).map((value) => round(value * (1 + (Math.min(wife, 0.965) - 0.93) * 1.6))) };
};

/** Plays over two years: most days a few, getting better with time. */
function makePlays(maps: MapRow[]): Play[] {
  const random = chance(5);
  const plays: Play[] = [];
  for (let day = 730; day >= 0; day--) {
    if (random() < 0.45) continue;
    const skill = 5.4 - day / 520;
    let date = NOW - day * DAY - 3_600_000 * (1 + random() * 3);
    for (let i = random.between(2, 9); i > 0; i--) {
      const mode = random.pick([0, 0, 3, 3, 3, 1, 2]);
      const near = maps.filter((map) => map.mode === mode && Math.abs(map.sr - skill) < 1.3);
      if (!near.length) continue;
      const map = random.pick(near);
      const rate = random() < 0.12 ? 1.5 : 1;
      const hard = (map.sr * (rate > 1 ? 1.4 : 1)) / skill;
      const acc = Math.max(0.72, Math.min(1, 1 - (0.012 + random() * 0.05) * hard ** 3));
      const failed = random() < 0.1 * hard;
      const misses = Math.round((1 - acc) * map.objects * 0.15);
      const online = map.status > 0 && !failed && random() < 0.8;
      const mods = [...(rate > 1 ? ["DT"] : []), ...(random() < 0.15 ? ["HD"] : [])];
      plays.push({
        map: map.id, beatmapId: online ? map.onlineId : undefined, mode, date: Math.round(date),
        rank: failed ? -1 : rankOf(acc), acc, score: Math.round(1_000_000 * acc ** 6),
        pp: online ? round(map.sr ** 2.7 * 2.2 * acc ** 8 * (rate > 1 ? 2 : 1), 1) : undefined,
        combo: Math.round(map.objects * (misses ? 0.3 + random() * 0.4 : 1)),
        mods, rate: rate === 1 ? undefined : rate,
        hits: { great: Math.round(map.objects * acc) - misses, ok: Math.round(map.objects * (1 - acc)), miss: misses },
        failed: failed || undefined,
        source: online ? random.pick(["both", "osu"] as const) : "lazer",
        id: online ? 5_000_000 + plays.length : undefined,
        ...(mode === 3 && !failed && map.cs <= 7 ? etterna(map, rate, acc) : {}),
      });
      date += map.length * 1.3 + random() * 240_000;
    }
  }
  plays.reverse();
  for (const mode of [0, 1, 2, 3]) {
    const best = new Map<string, Play>();
    for (const play of plays) if (play.mode === mode && play.pp && play.pp > (best.get(play.map!)?.pp ?? 0)) best.set(play.map!, play);
    [...best.values()].sort((a, b) => b.pp! - a.pp!).slice(0, 100).forEach((play, i) => (play.top = i + 1));
  }
  return plays;
}

function giveBests(maps: MapRow[], plays: Play[]): void {
  const byId = new Map(maps.map((map) => [map.id, map]));
  for (const play of plays) {
    const map = byId.get(play.map!)!;
    const { best } = map;
    map.played = Math.max(map.played ?? 0, play.date);
    if (play.failed) continue;
    const now: BestScore = { rank: play.rank, acc: play.acc, score: play.score, plays: (best?.plays ?? 0) + 1, last: map.played };
    map.best = best && best.score > play.score ? { ...best, plays: now.plays, last: now.last } : now;
  }
}

function makeStats(plays: Play[]): History["stats"] {
  return Object.fromEntries(
    MODES.map((name, mode): [string, OsuModeStats] => {
      const own = plays.filter((play) => play.mode === mode && !play.failed);
      const pp = own.filter((play) => play.top).reduce((sum, play) => sum + play.pp! * 0.95 ** (play.top! - 1), 0);
      const rank = Math.round(4e8 / (pp + 200) ** 1.2);
      const months = new Map<string, number>();
      for (const play of [...plays].reverse()) {
        const month = `${new Date(play.date).toISOString().slice(0, 7)}-01`;
        months.set(month, (months.get(month) ?? 0) + 1);
      }
      const grade = (at: number): number => own.filter((play) => play.rank === at).length;
      return [name, {
        pp: round(pp, 1), rank, countryRank: Math.round(rank / 22), accuracy: 0.9712, playCount: own.length, playTime: own.length * 118, maxCombo: Math.max(0, ...own.map((play) => play.combo)),
        grades: { ss: grade(6), ssh: 0, s: grade(4), sh: 0, a: grade(3) },
        rankHistory: Array.from({ length: 90 }, (_, i) => Math.round(rank * (1.25 - i / 360 + Math.sin(i / 7) * 0.015))),
        monthlyPlays: [...months],
      }];
    }),
  );
}

const asked = Number(new URLSearchParams(location.search).get("sets"));
const library = makeSets(asked || 320);
const plays = makePlays(library.maps);
giveBests(library.maps, plays);
const at = new Map(library.maps.map((map, i) => [map.id, i]));

export const world = {
  ...library,
  plays,
  stats: makeStats(plays),
  user: { name: "Preview", id: 2 },
  indexOf: (id: string): number => at.get(id) ?? -1,
  mapOf: (id: string): MapRow | undefined => library.maps[at.get(id) ?? -1],
  setOf: (map: MapRow): SetRow => library.sets[map.set],
};

const charts = new Map<number, ReturnType<typeof chartOf>>();
export function chartFor(id: string): ReturnType<typeof chartOf> {
  const index = world.indexOf(id);
  if (index < 0) throw { code: "chart-missing", message: "This difficulty isn't in the preview." };
  if (!charts.has(index)) charts.set(index, chartOf(world.maps[index], index));
  return charts.get(index)!;
}

export function snapshot(): Snapshot {
  const ids = (every: number): number[] => world.maps.flatMap((_, i) => (i % every ? [] : [i]));
  return {
    source: "lazer", scannedAt: NOW - 120_000, sets: world.sets, maps: world.maps, user: world.user, mania: { scrollSpeed: 21, scrollDirection: "Down" },
    collections: [
      { id: "favourites", name: "Favourites", maps: ids(9), missing: 0 },
      { id: "warm-up", name: "Warm up", maps: ids(41), missing: 2 },
      { id: "streams", name: "Stream practice", maps: ids(23), missing: 0 },
    ],
  };
}

export const history = (): Omit<History, "syncedAt"> => ({
  player: world.user, plays, stats: world.stats, beatmaps: [],
  mostPlayed: [...world.maps].filter((map) => map.best && map.onlineId).sort((a, b) => b.best!.plays - a.best!.plays).slice(0, 100).map((map) => ({ map: map.id, beatmapId: map.onlineId!, count: map.best!.plays })),
});

/** The latest plays, as if they had just happened. */
export const livePlays = (): LivePlay[] =>
  plays.filter((play) => !play.failed).slice(0, 6).map((play, i) => {
    const map = world.mapOf(play.map!)!;
    const set = world.setOf(map);
    return {
      id: `live-${i}`, md5: map.id, mode: play.mode, player: world.user.name, date: NOW - 60_000 - i * 300_000, accuracy: play.acc, rank: RANKS[play.rank], score: play.score, combo: play.combo,
      mods: play.mods ?? [], rate: play.rate ?? null, statistics: play.hits ?? {}, maximumStatistics: { great: map.objects },
      map: map.id, title: set.title, artist: set.artist, version: map.version, set: set.id, setOnline: set.onlineId!, beatmap: map.onlineId!, status: map.status, bg: map.bg!, stars: map.sr, length: map.length,
      bestBefore: i ? play.acc + 0.01 : play.acc - 0.004,
    };
  });

/** The library's osu!mania charts in a key mode, each at every speed. */
export const allRates = (keys: number): Record<string, number[][]> => Object.fromEntries(world.maps.filter((map) => map.mode === 3 && map.cs === keys).map((map) => [map.id, msdRates(map)]));
