/* state.ts: what the companion window knows: the last day's plays with their pp, the pool, and what the app's
 * window sends it (lib/companion-feed.ts). */
import { api } from "../lib/api";
import { type CompanionFeed, companionPrefs, type NextMap, nextOf, ppHits, ppMods } from "../lib/companion";
import { sessionStart } from "../lib/live";
import { store } from "../lib/store";
import type { LivePlay, PoolChoice, PoolRow } from "../lib/types";

const DAY = 24 * 60 * 60_000;
/** of how many plays the pp is worked out */
const PRICED = 60;

export interface Worth {
  pp: number;
  maxCombo: number;
}

export const state = {
  prefs: companionPrefs({}),
  /** the newest first: of the last 24 hours, since midnight, and since the last long pause */
  day: [] as LivePlay[],
  today: [] as LivePlay[],
  session: [] as LivePlay[],
  since: Date.now(),
  /** null where it can't be worked out */
  worth: new Map<string, Worth | null>(),
  pools: [] as PoolChoice[],
  pool: [] as PoolRow[],
  feed: null as CompanionFeed | null,
  /** the map that's being played */
  playing: null as string | null,
  /** suggestions one didn't want, and those that were put on the Play later list */
  skipped: new Set<string>(),
  later: new Set<string>(),
  /** when the break reminder was last answered */
  rested: 0,
};

export const chosenPool = (): PoolChoice | undefined => state.pools.find(({ id }) => id === store.prefs.companionPool);
export const suggestion = (): NextMap | null => state.feed && nextOf(state.feed.next[state.prefs.next], state.skipped, state.session);

/** On to another suggestion, and from the first again after the last. */
export function skip({ key }: NextMap): void {
  state.skipped.add(key);
  if (state.feed?.next[state.prefs.next].every((map) => state.skipped.has(map.key))) state.skipped.clear();
}

export async function loadPlays(): Promise<void> {
  const now = Date.now();
  state.day = await api.livePlays(now - DAY).catch(() => []);
  state.since = sessionStart(state.day, now);
  const from = (start: number): LivePlay[] => state.day.filter(({ date }) => date >= start);
  state.session = from(state.since - 1);
  state.today = from(new Date(now).setHours(0, 0, 0, 0));
}
export async function loadPool(): Promise<void> {
  if (!state.prefs.parts.pool) return;
  state.pools = await api.poolChoices().catch(() => []);
  const pool = chosenPool();
  state.pool = pool ? await api.poolRows(pool.id, state.since).catch(() => []) : [];
}

/** Works out what a play is worth, if that hasn't been done. */
export async function price(play: LivePlay | undefined): Promise<boolean> {
  if (!play || state.worth.has(play.id)) return false;
  const { map, mods, rate, id } = play;
  const sheet = map && (await api.getPp(map, ppMods(mods), rate ?? 1, [ppHits(play)]).catch(() => null));
  const result = sheet ? sheet.plays[0] : null;
  state.worth.set(id, sheet && result ? { pp: result.pp, maxCombo: sheet.maxCombo } : null);
  return true;
}
let atIt = false;
/** The same for the whole session, one after another. True if there's something new. */
export async function priceAll(): Promise<boolean> {
  if (atIt) return false;
  atIt = true;
  let some = false;
  for (const play of state.session.slice(0, PRICED)) some = (await price(play)) || some;
  atIt = false;
  return some;
}
