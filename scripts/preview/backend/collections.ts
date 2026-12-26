/* collections.ts: the preview's own collections, map pools and matches. */
import type { Match, OwnCollection, Pool, PoolKind, PoolSlot } from "./types";
import { livePlays, snapshot, world } from "../world";
import { type Commands, fail, kept, newId, sleep } from "./kept";
import { online } from "./osu";

const collections = kept<OwnCollection[]>("collections", []);
const pools = kept<Pool[]>("pools", []);
const matches = kept<Match[]>("matches", []);

// ── collections ──

const lazers = (id: string): string[] => snapshot().collections.find((one) => one.id === id)?.maps.map((i) => world.maps[i].id) ?? [];
const mapsOf = (id: string): string[] => collections.get().find((one) => one.id === id)?.maps ?? [];
const changeOne = (id: string, change: (one: OwnCollection) => Partial<OwnCollection>): void => collections.set(collections.get().map((one) => (one.id === id ? { ...one, ...change(one) } : one)));
function add(name: string, maps: string[], more: Partial<OwnCollection> = {}): string {
  const id = newId();
  collections.set([...collections.get(), { id, name: name.trim(), created: Date.now(), maps: [...new Set(maps)], missing: 0, ...more }]);
  return id;
}
/** Sets its maps, and says by how many they changed. */
function refill(id: string, maps: string[]): number {
  const before = mapsOf(id).length;
  changeOne(id, () => ({ maps }));
  return Math.abs(maps.length - before);
}

const forCollections: Commands = {
  get_collections: () => collections.get(),
  create_collection: ({ name, maps }) => add(name, maps),
  copy_lazer_collection: ({ id, name }) => add(name, lazers(id)),
  create_smart_collection: ({ name, query }) => add(name, [], { query }),
  set_collection_query: ({ id, query }) => changeOne(id, () => ({ query })),
  rename_collection: ({ id, name }) => changeOne(id, () => ({ name: name.trim() })),
  delete_collection({ id }) {
    const all = collections.get();
    const at = all.findIndex((one) => one.id === id);
    collections.set(all.toSpliced(at, 1));
    return { ...all[at], at };
  },
  bring_back_collection: ({ was: { at, ...one } }) => collections.set(collections.get().toSpliced(at, 0, one)),
  duplicate_collection: ({ id, name }) => add(name, mapsOf(id)),
  combine_collections: ({ picks, name }) => add(name, picks.flatMap((pick: { id: string; maps?: string[] }) => pick.maps ?? mapsOf(pick.id))),
  arrange_collections: ({ order }) => collections.set(collections.get().sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))),
  add_to_collection: ({ id, maps }) => refill(id, [...new Set([...mapsOf(id), ...maps])]),
  remove_from_collection: ({ id, maps }) => refill(id, mapsOf(id).filter((map) => !maps.includes(map))),
  async put_collections_into_lazer({ picks }) {
    await sleep(500);
    const fresh = collections.get().filter((one) => !one.lazerId && picks.some((pick: { id: string }) => pick.id === one.id));
    for (const { id } of fresh) changeOne(id, () => ({ lazerId: newId() }));
    return { created: fresh.length, updated: picks.length - fresh.length };
  },
  save_collection_db: ({ picks }) => picks.length,
  async delete_sets_in_lazer({ ids }) {
    await sleep(500);
    return { deleted: ids.length, skipped: 0 };
  },
  pool_choices: () => [
    ...collections.get().filter((one) => !one.query).map(({ id, name, maps }) => ({ id: `f:${id}`, name, source: "osumate", count: maps.length })),
    ...snapshot().collections.map(({ id, name, maps }) => ({ id: `l:${id}`, name, source: "lazer", count: maps.length })),
  ],
  pool_rows: ({ id }) =>
    (id.startsWith("f:") ? mapsOf(id.slice(2)) : lazers(id.slice(2))).slice(0, 12).map((map: string) => {
      const row = world.mapOf(map)!;
      const now = livePlays().find((play) => play.map === map);
      return { md5: map, map, title: world.setOf(row).title, version: row.version, stars: row.sr, plays: now ? 1 : 0, bestNow: now?.accuracy ?? null, best: row.best?.acc ?? null };
    }),
};

// ── pools ──

const codes = (kinds: PoolKind[]): string[] => kinds.flatMap(({ code, count }) => (count === 1 ? [code] : Array.from({ length: count }, (_, i) => code + (i + 1))));
function changePool(id: string, change: (pool: Pool) => void): void {
  const all = pools.get();
  const pool = all.find((one) => one.id === id) ?? fail("preview", "That pool doesn't exist any more.");
  change(pool);
  const order = codes(pool.categories);
  pool.slots = pool.slots.filter(({ slot }) => order.includes(slot)).sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
  pool.updated = Date.now();
  pools.set(all);
}
/** Into a slot; it's in no other then. */
const fill = (id: string, slot: PoolSlot): void => changePool(id, (pool) => (pool.slots = [...pool.slots.filter((one) => one.slot !== slot.slot && one.onlineId !== slot.onlineId), slot]));

const forPools: Commands = {
  get_pools: () => pools.get(),
  create_pool({ name, mode, keys, categories }) {
    const id = newId();
    pools.set([...pools.get(), { id, name: name.trim(), mode, keys: keys ?? undefined, categories, note: "", created: Date.now(), updated: Date.now(), slots: [] }]);
    return id;
  },
  update_pool: ({ id, patch }) => changePool(id, (pool) => Object.assign(pool, patch)),
  delete_pool: ({ id }) => pools.set(pools.get().filter((pool) => pool.id !== id)),
  set_pool_slot: ({ id, slot, map }) => fill(id, { slot, map, md5: map, onlineId: world.mapOf(map)?.onlineId, note: "" }),
  set_pool_slot_online({ id, slot, link }) {
    const beatmap = Number(/(\d+)\D*$/.exec(link)?.[1]);
    const found = online.maps.find((map) => map.onlineId === beatmap) ?? fail("preview", "None of the mirrors knows this difficulty. Check the link again.");
    const { onlineId: setId, title, artist, creator } = online.sets[found.set];
    const { version, mode, length, bpm, objects, holds, sr, cs } = found;
    fill(id, { slot, md5: found.id, onlineId: beatmap, note: "", online: { beatmapId: beatmap, setId, title, artist, creator, version, mode, keys: cs, length, bpm, objects, holds, sr } as PoolSlot["online"] });
  },
  clear_pool_slot: ({ id, slot }) => changePool(id, (pool) => (pool.slots = pool.slots.filter((one) => one.slot !== slot))),
  swap_pool_slots: ({ id, a, b }) => changePool(id, (pool) => pool.slots.forEach((one) => (one.slot = one.slot === a ? b : one.slot === b ? a : one.slot))),
  set_pool_slot_note: ({ id, slot, note }) => changePool(id, (pool) => pool.slots.forEach((one) => one.slot === slot && (one.note = note))),
};

// ── matches ──

function changeMatch(id: string, change: (match: Match) => void): Match {
  const all = matches.get();
  const match = all.find((one) => one.id === id)!;
  change(match);
  match.updated = Date.now();
  matches.set(all);
  return match;
}
const patched = (match: Match, patch: object): void => {
  Object.assign(match, patch);
  match.at ||= undefined;
  match.firstPick ||= undefined;
};

/** The pool played from the top, with red ahead every other time; the last map is still going. */
function playRoom(match: Match): void {
  const ids = pools.get().find(({ id }) => id === match.poolId)?.slots.flatMap(({ onlineId }) => onlineId ?? []).slice(0, 5) ?? [];
  const start = Date.now() - 3_600_000;
  const score = (user: number, points: number) => ({ user, score: points, acc: points / 1e6, combo: 800, misses: 2, team: "none", passed: true, mods: [] });
  match.fetched = Date.now();
  match.result = {
    id: match.mpId!, name: `Preview: (${match.red}) vs (${match.blue})`, start, users: [{ id: 1, name: match.red || "Red" }, { id: 2, name: match.blue || "Blue" }],
    games: ids.map((beatmapId, i) => {
      const over = i < ids.length - 1;
      return {
        id: i + 1, beatmapId, title: "", start: start + i * 300_000, end: over ? start + i * 300_000 + 200_000 : undefined, mode: 3, mods: [], scoring: "scorev2", teamType: "head-to-head",
        scores: over ? [score(1, i % 2 ? 870_000 : 960_000), score(2, 915_000)] : [],
      };
    }) as unknown as NonNullable<Match["result"]>["games"],
  };
}

const forMatches: Commands = {
  get_matches: () => matches.get().sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity)),
  create_match({ pool, patch }) {
    const match: Match = { id: newId(), poolId: pool, red: "", blue: "", bestOf: 7, warmups: 0, bans: [], picks: [], note: "", created: Date.now(), updated: Date.now() };
    patched(match, patch);
    matches.set([...matches.get(), match]);
    return match.id;
  },
  update_match: ({ id, patch }) => void changeMatch(id, (match) => patched(match, patch)),
  delete_match: ({ id }) => matches.set(matches.get().filter((match) => match.id !== id)),
  set_match_room({ id, link }) {
    const room = Number(/(\d+)\s*$/.exec(link)?.[1] ?? 0);
    if (link.trim() && !room) fail("bad-room", "Paste the link to a multiplayer room on osu!, or type its number.");
    changeMatch(id, (match) => Object.assign(match, { mpId: room || undefined, result: undefined }));
  },
  refresh_match: ({ id }) => changeMatch(id, playRoom),
};

export const lists: Commands = { ...forCollections, ...forPools, ...forMatches };
