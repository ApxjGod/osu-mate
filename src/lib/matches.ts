/* matches.ts: matches played with a pool (pools.ts), read from their room at osu!: who won which map and what comes
 * next; and what they say about the players, for the slots of each kind. Kept by src-tauri/src/matches.rs.
 *
 * The two sides are red and blue. In a room with teams they're osu!'s teams, otherwise two players: found by
 * the names the match was given, or in the order they first played. */
import { api, asApiError } from "./api";
import { t } from "./i18n";
import { KeptList } from "./kept-list";
import { kindOfSlot, type Pool, poolById, slotChart } from "./pools";

export type Side = "red" | "blue";
const SIDES: Side[] = ["red", "blue"];
export const other = (side: Side): Side => (side === "red" ? "blue" : "red");
type Both<Value> = Record<Side, Value>;

/** A pick or a ban. */
export interface Choice {
  side: Side;
  slot: string;
}
export interface Match {
  id: string;
  poolId: string;
  red: string;
  blue: string;
  /** unix ms, like all the others */
  at?: number;
  bestOf: number;
  /** maps at the beginning that don't count */
  warmups: number;
  firstPick?: Side;
  /** all bans, and the picks somebody has set: of the others it's known by whose turn it was */
  bans: Choice[];
  picks: Choice[];
  note: string;
  /** the room, and what was in it when it was read last */
  mpId?: number;
  result?: OsuMatch;
  fetched?: number;
  created: number;
  updated: number;
}
/** What can be changed; `at` 0 and `firstPick` "" are none. */
export type MatchPatch = Partial<Pick<Match, "red" | "blue" | "at" | "bestOf" | "warmups" | "bans" | "picks" | "note"> & { firstPick: Side | "" }>;

// as osu! has it
export interface OsuMatch {
  id: number;
  name: string;
  start?: number;
  /** if it's over */
  end?: number;
  users: { id: number; name: string; country?: string }[];
  games: MatchGame[];
}
export interface MatchGame {
  id: number;
  beatmapId: number;
  setId?: number;
  /** "Artist - Title [Difficulty]" */
  title: string;
  start?: number;
  end?: number;
  mode: number;
  mods: string[];
  /** what decides: "accuracy", "combo", or the score */
  scoring: string;
  teamType: string;
  scores: MatchScore[];
}
export interface MatchScore {
  user: number;
  team: Side | "none";
  score: number;
  /** of 1 */
  acc: number;
  combo: number;
  misses: number;
  passed: boolean;
  mods: string[];
}

// ── how it stands ──

export interface Player {
  id: number;
  name: string;
}
/** A map that counts. */
export interface PlayedGame {
  game: MatchGame;
  /** the first one is 1 */
  n: number;
  /** null for a map that isn't in the pool */
  slot: string | null;
  tiebreaker: boolean;
  pickedBy: Side | null;
  winner: Side | null;
  /** what decided it, and the best accuracy; null for a side that didn't play */
  red: number | null;
  blue: number | null;
  redAcc: number | null;
  blueAcc: number | null;
}
export interface MatchState {
  status: "upcoming" | "live" | "done";
  games: PlayedGame[];
  /** the one going on */
  live: MatchGame | null;
  points: Both<number>;
  /** so many points win it */
  firstTo: number;
  winner: Side | null;
  /** null as well if it isn't known */
  nextPick: Side | null;
  players: Both<Player[]>;
}

/** `slotOf` tells the slot of a map at osu!. */
export function matchState(match: Match, slotOf: (beatmapId: number) => string | null, now = Date.now()): MatchState {
  const { result: room, firstPick, warmups } = match;
  const firstTo = Math.floor(match.bestOf / 2) + 1;
  const played = (room?.games ?? []).filter(({ end, scores }) => end !== undefined && scores.length).slice(warmups);
  const live = (room && !room.end && room.games.findLast(({ end }) => end === undefined)) || null;
  const { players, sideOf } = sides(match, played);

  const points = { red: 0, blue: 0 };
  /** with one more point both would have won */
  const last = (): boolean => SIDES.every((side) => points[side] === firstTo - 1);
  const turn = (nth: number): Side | null => firstPick ? (nth % 2 ? other(firstPick) : firstPick) : null;

  const games = played.map((game, i): PlayedGame => {
    const slot = slotOf(game.beatmapId);
    const tiebreaker = last();
    const result = decide(game, sideOf);
    const set = match.picks.findLast((pick) => pick.slot === slot)?.side;
    if (result.winner) points[result.winner]++;
    return { game, n: i + 1, slot, tiebreaker, pickedBy: tiebreaker ? null : set ?? turn(i), ...result };
  });
  const winner = SIDES.find((side) => points[side] >= firstTo) ?? null;
  const begun = room && (played.length > 0 || live || (match.at ?? Infinity) <= now);
  return {
    status: winner || room?.end ? "done" : begun ? "live" : "upcoming",
    games, live, points, firstTo, winner, players,
    nextPick: winner || last() ? null : turn(games.length),
  };
}

function sides({ red, blue, result: room }: Match, played: MatchGame[]): { players: Both<Player[]>; sideOf(score: MatchScore): Side | null } {
  const scores = played.flatMap((game) => game.scores);
  const user = (id: number): Player => ({ id, name: room?.users.find((one) => one.id === id)?.name ?? `${id}` });
  const ids = (list: MatchScore[]): number[] => [...new Set(list.map((score) => score.user))];

  if (played.some(({ teamType }) => teamType.includes("team"))) {
    const team = (side: Side): Player[] => ids(scores.filter((score) => score.team === side)).map(user);
    return { players: { red: team("red"), blue: team("blue") }, sideOf: ({ team: side }) => (side === "none" ? null : side) };
  }
  const plain = (name: string): string => name.trim().toLowerCase();
  const named = (name: string): number | undefined => room?.users.find((one) => plain(one.name) === plain(name))?.id;
  const known = { red: named(red), blue: named(blue) };
  const rest = ids(scores).filter((id) => id !== known.red && id !== known.blue);
  const one = { red: known.red ?? rest.shift(), blue: known.blue ?? rest.shift() };
  const only = (id: number | undefined): Player[] => (id === undefined ? [] : [user(id)]);
  return { players: { red: only(one.red), blue: only(one.blue) }, sideOf: (score) => SIDES.find((side) => one[side] === score.user) ?? null };
}

/** A team's scores are added up; of accuracies and combos it's the best one that counts. */
function decide({ scoring, scores }: MatchGame, sideOf: (score: MatchScore) => Side | null): Pick<PlayedGame, "winner" | "red" | "blue" | "redAcc" | "blueAcc"> {
  const best = scoring === "accuracy" ? "acc" : scoring === "combo" ? "combo" : null;
  const [red, blue] = SIDES.map((side) => {
    const own = scores.filter((score) => sideOf(score) === side);
    if (!own.length) return { value: null, acc: null };
    const acc = Math.max(...own.map((score) => score.acc));
    return { acc, value: best ? Math.max(...own.map((score) => score[best])) : own.reduce((sum, { score }) => sum + score, 0) };
  });
  const lead = (red.value ?? -1) - (blue.value ?? -1);
  return { winner: lead > 0 ? "red" : lead < 0 ? "blue" : null, red: red.value, blue: blue.value, redAcc: red.acc, blueAcc: blue.acc };
}

/** The slot a map of osu! is in. */
export const slotOfBeatmap = ({ slots, categories }: Pool, beatmapId: number): string | null =>
  slots.find((slot) => kindOfSlot({ categories } as Pool, slot.slot) && (slotChart(slot)?.beatmapId ?? slot.onlineId) === beatmapId)?.slot ?? null;

// ── what many of them say ──

export interface Strength {
  played: number;
  won: number;
  /** all accuracies together */
  acc: number;
}
export interface Choices {
  picks: number;
  bans: number;
}
interface Told {
  match: Match;
  pool: Pool;
  state: MatchState;
}
/** By player, then by the kind of slot. */
type ByKind<Value> = Map<string, Map<string, Value>>;

function add<Value extends object>(all: ByKind<Value>, who: string, pool: Pool, slot: string | null, none: Value, more: (value: Value) => void): void {
  const kind = slot && kindOfSlot(pool, slot)?.code;
  if (!kind || !who) return;
  const kinds = all.get(who) ?? new Map<string, Value>();
  const value = kinds.get(kind) ?? { ...none };
  more(value);
  all.set(who, kinds.set(kind, value));
}

/** How everybody did. */
export function strengths(list: Told[]): ByKind<Strength> {
  const all: ByKind<Strength> = new Map();
  for (const { match, pool, state } of list) for (const game of state.games) for (const side of SIDES) {
    if (game[side] === null) continue;
    const names = state.players[side].map(({ name }) => name);
    for (const name of names.length ? names : [match[side]]) add(all, name, pool, game.slot, { played: 0, won: 0, acc: 0 }, (strength) => {
      strength.played++;
      strength.won += game.winner === side ? 1 : 0;
      strength.acc += game[`${side}Acc`] ?? 0;
    });
  }
  return all;
}

/** What everybody picks and bans; a team does that together. */
export function choices(list: Told[]): ByKind<Choices> {
  const all: ByKind<Choices> = new Map();
  for (const { match, pool, state } of list) {
    const count = (what: keyof Choices, { side, slot }: { side: Side; slot: string | null }): void => {
      const players = state.players[side];
      add(all, players.length === 1 ? players[0].name : match[side].trim(), pool, slot, { picks: 0, bans: 0 }, (made) => made[what]++);
    };
    for (const ban of match.bans) count("bans", ban);
    for (const { pickedBy, slot } of state.games) if (pickedBy) count("picks", { side: pickedBy, slot });
    // and those that are set but not played yet
    for (const pick of match.picks) if (!state.games.some(({ slot }) => slot === pick.slot)) count("picks", pick);
  }
  return all;
}

// ── the player's matches ──

export const matchList = new KeptList<Match>("matches", () => api.getMatches());
export const matches = (): Match[] => matchList.all;
export const matchById = (id: string): Match | undefined => matchList.byId(id);
export const matchesOf = (pool: string): Match[] => matchList.all.filter(({ poolId }) => poolId === pool);

export const createMatch = (pool: string, given: MatchPatch) => matchList.change(() => api.createMatch(pool, given), t("Couldn't make the match."));
export const updateMatch = (id: string, changes: MatchPatch) => matchList.change(() => api.updateMatch(id, changes), t("Couldn't change the match."));
export const deleteMatch = (id: string) => matchList.change(() => api.deleteMatch(id), t("Couldn't delete the match."));
/** Throws, as it's said where the link was typed. */
export const setMatchRoom = (id: string, link: string): Promise<unknown> => matchList.after(() => api.setMatchRoom(id, link));

/** What went wrong when a room was read last. */
const problems = new Map<string, string>();
export const matchProblem = (id: string): string => problems.get(id) ?? "";
const reading = new Set<string>();

/** Reads the room again; gives back what went wrong. */
export async function refreshMatch(id: string): Promise<string | null> {
  if (!reading.has(id)) {
    reading.add(id);
    let { all } = matchList;
    try {
      const match = await api.refreshMatch(id);
      all = matchList.all.map((one) => (one.id === id ? match : one));
      problems.delete(id);
    } catch (error) {
      all = matchList.all;
      problems.set(id, asApiError(error).message);
    }
    reading.delete(id);
    matchList.set(all);
  }
  return problems.get(id) ?? null;
}

// ── those that are shown ──

/** ms until a room is read again */
const AGAIN = 15_000;
/** ms after which what's known is old */
const OLD = 60_000;
const watched: string[] = [];
let timer = 0;

/** Keeps a match up to date until what's returned is called. */
export function watchMatch(id: string): () => void {
  watched.push(id);
  timer ||= window.setInterval(readWatched, AGAIN);
  const { mpId, fetched = 0 } = matchById(id) ?? {};
  if (mpId && Date.now() - fetched > OLD) void refreshMatch(id);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    watched.splice(watched.indexOf(id), 1);
    if (watched.length) return;
    clearInterval(timer);
    timer = 0;
  };
}
function readWatched(): void {
  if (document.hidden) return;
  for (const id of new Set(watched)) {
    const match = matchById(id);
    // once the room is closed nothing can change
    if (match?.mpId && poolById(match.poolId) && !match.result?.end) void refreshMatch(id);
  }
}
