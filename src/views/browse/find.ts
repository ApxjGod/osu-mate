/* find.ts: what Browse asks for, and the same question put to the library. */
import { lastSearch } from "../../lib/browse-memory";
import { importTarget } from "../../lib/importing";
import { DEFAULT_FILTER, filterLibrary } from "../../lib/search";
import { store } from "../../lib/store";
import type { FoundSet, MirrorQuery, MirrorSort } from "../../lib/types";

/** `fresh`: leaves out what one has */
export type Wish = MirrorQuery & { fresh: boolean };

/** ranked, approved and loved: what's looked for unless one says otherwise */
export const USUAL: readonly number[] = [1, 2, 4];
export const isUsual = (status: readonly number[]): boolean => status.length === USUAL.length && USUAL.every((one) => status.includes(one));

/** The last search, or one for the ruleset the app is set to. */
export function firstWish(): Wish {
  const { mode, keys } = store.prefs;
  const old = lastSearch<Wish>("maps");
  const listOf = (value: unknown, otherwise: number[]): number[] => (Array.isArray(value) ? value : otherwise);
  return {
    text: "", mode: mode < 0 ? null : mode, srMin: null, srMax: null, sort: "relevance", fresh: false, ...old,
    keys: listOf(old.keys, mode === 3 ? [...keys] : []), status: listOf(old.status, [...USUAL]), page: 0,
  };
}

/** The stars around which one plays in a ruleset: in the middle of what was passed there. */
export function usualStars(mode: number | null): number | null {
  if (mode === null) return null;
  const passed = (store.snap?.maps ?? []).filter((map) => map.mode === mode && map.best && map.sr > 0).map(({ sr }) => sr).sort((a, b) => a - b);
  return passed.length < 5 ? null : Math.round(passed[Math.floor(passed.length * 0.6)] * 10) / 10;
}

// ── what's there already ──

/** The numbers of the sets one has: in osu!lazer (or both), and in osu!stable alone. */
export interface Owned {
  lazer: Set<number>;
  stable: Set<number>;
}
export function owned(): Owned {
  const has: Owned = { lazer: new Set(), stable: new Set() };
  for (const { onlineId, maps, from } of store.snap?.sets ?? []) if (onlineId && maps.length) has[from === "stable" ? "stable" : "lazer"].add(onlineId);
  return has;
}
/** Nothing to add: it's where it would go to. */
export const isOwned = ({ lazer, stable }: Owned, set: number): boolean => lazer.has(set) || (importTarget() === "stable" && stable.has(set));

/** Where it is in the library, lazer's before stable's; -1 if it isn't. */
export function placeOf(set: number): number {
  const sets = store.snap?.sets ?? [];
  const is = (stable: boolean): number => sets.findIndex((row) => row.onlineId === set && row.maps.length > 0 && (row.from === "stable") === stable);
  const lazer = is(false);
  return lazer < 0 ? is(true) : lazer;
}

/** The library's sets that fit, as if a mirror had found them. Those osu! doesn't know aren't among them. */
export function searchLibrary(wish: MirrorQuery): FoundSet[] {
  const { snap, index } = store;
  if (!snap || !index) return [];
  const { sets } = filterLibrary(index, {
    ...DEFAULT_FILTER, text: wish.text, mode: wish.mode ?? -1, keys: wish.keys, srMin: wish.srMin ?? 0, srMax: wish.srMax ?? Infinity,
    // in one's own library the usual is everything
    status: isUsual(wish.status) ? [] : wish.status,
  });
  const found = new Map<number, { set: FoundSet; added: number; plays: number }>();
  for (const { set: at, maps: fitting } of sets) {
    const { onlineId: id, title, titleUnicode, artist, artistUnicode, creator, status, ranked, added } = snap.sets[at];
    if (!id || found.has(id)) continue;
    const maps = fitting.map((i) => snap.maps[i]).sort((a, b) => a.sr - b.sr);
    found.set(id, {
      added: added ?? 0,
      plays: maps.reduce((sum, { best }) => sum + (best?.plays ?? 0), 0),
      set: {
        id, title, titleUnicode, artist, artistUnicode, creator, status, ranked, plays: 0, favourites: 0, video: false,
        maps: maps.map(({ onlineId, mode, version, sr, cs, ar, od, bpm, length, objects, holds }) => ({
          id: onlineId ?? 0, mode, version, sr, cs, ar, od, bpm, length: length / 1000, circles: objects - holds, sliders: holds, matches: true,
        })),
      },
    });
  }
  type Row = { set: FoundSet; added: number; plays: number };
  const value: Partial<Record<MirrorSort, (row: Row) => number>> = {
    ranked: ({ set }) => set.ranked ?? 0,
    plays: ({ plays }) => plays,
    stars: ({ set }) => -(set.maps[0]?.sr ?? 0),
  };
  const by = value[wish.sort] ?? (({ added }: Row) => added);
  return [...found.values()].sort((a, b) => by(b) - by(a)).map(({ set }) => set);
}
