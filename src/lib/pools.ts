/* pools.ts: map pools for tournaments. A pool has kinds of slots, each with its mods, and in a slot is a map: one of
 * the library, or one that isn't there, of which the slot itself keeps what's needed. Kept by src-tauri/src/pools.rs. */
import { api } from "./api";
import { displayArtist, displayTitle } from "./format";
import { mapIndexOf } from "./history";
import { t } from "./i18n";
import { KeptList } from "./kept-list";
import { store } from "./store";

const MANIA = 3;

export interface PoolKind {
  /** "RC": one to four letters */
  code: string;
  count: number;
  mods: string[];
}
export interface PoolSlot {
  /** "RC2", or only "TB" if there's one */
  slot: string;
  map?: string;
  md5?: string;
  onlineId?: number;
  note: string;
  /** if it isn't in the library */
  online?: PoolOnline;
}
export interface PoolOnline {
  beatmapId: number;
  setId?: number;
  title: string;
  titleUnicode?: string;
  artist: string;
  artistUnicode?: string;
  version: string;
  creator: string;
  mode: number;
  keys: number;
  /** ms */
  length: number;
  bpm: number;
  sr: number;
  objects: number;
  holds: number;
  category?: string;
}
export interface Pool {
  id: string;
  name: string;
  mode: number;
  /** in osu!mania, if it's for so many only */
  keys?: number;
  note: string;
  categories: PoolKind[];
  /** those with a map */
  slots: PoolSlot[];
  created: number;
  updated: number;
}

// ── kinds ──

const BLUE = "#6ea8fe", YELLOW = "#ffd166", VIOLET = "#b388ff", GREEN = "#5fd4a0";
const KINDS: Record<string, [name: string, color: string]> = {
  RC: [t("Rice"), BLUE],
  LN: [t("Long notes"), "#ff9f6b"],
  HB: [t("Hybrid"), VIOLET],
  SV: [t("Scroll speed changes"), GREEN],
  EX: [t("Extra"), YELLOW],
  NM: ["No Mod", BLUE],
  HD: ["Hidden", YELLOW],
  HR: ["Hard Rock", "#ff6b7a"],
  DT: ["Double Time", VIOLET],
  FM: ["Free Mod", GREEN],
  TB: [t("Tiebreaker"), "#d6d6dc"],
};
/** For all others, by their letters, so that one always has the same. */
const COLORS = ["#7fd1e8", "#f78fb3", "#c3e88d", "#f6b26b", "#a0a0ff", "#e8c07f"];

export function kindInfo(code: string): { name: string; color: string } {
  const hash = [...code].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 0);
  const [name, color] = KINDS[code] ?? [code, COLORS[hash % COLORS.length]];
  return { name, color };
}

/** What a new pool has, as tournaments usually do. */
export function presetKinds(mode: number): PoolKind[] {
  const usual = mode === MANIA ? "RC4 LN3 HB2 SV1 EX1 TB1" : "NM4 HD2 HR2 DT3 FM2 TB1";
  return usual.split(" ").map((kind) => {
    const code = kind.slice(0, 2);
    return { code, count: Number(kind.slice(2)), mods: ["HD", "HR", "DT"].includes(code) ? [code] : [] };
  });
}

export const slotCodes = (kinds: readonly PoolKind[]): string[] =>
  kinds.flatMap(({ code, count }) => (count === 1 ? code : Array.from({ length: count }, (_, i) => `${code}${i + 1}`)));
export const kindOfSlot = ({ categories }: Pool, slot: string): PoolKind | undefined => categories.find(({ code }) => code === slot.replace(/\d+$/, ""));
export const poolSlot = ({ slots }: Pool, code: string): PoolSlot | undefined => slots.find(({ slot }) => slot === code);

const RATES: Record<string, number> = { DT: 1.5, HT: 0.75 };
/** The speed that some mods make, and the others. */
export const rateOf = (mods: readonly string[]): number => RATES[mods.find((mod) => mod in RATES) ?? ""] ?? 1;
export const otherMods = (mods: readonly string[]): string[] => mods.filter((mod) => !(mod in RATES));
export const modText = (mods: readonly string[]): string => mods.join("");

export function poolRuleset({ mode, keys }: Pool): string {
  const name = ["osu!", "osu!taiko", "osu!catch", "osu!mania"][mode] ?? "osu!";
  return mode === MANIA && keys ? `${name} ${keys}K` : name;
}
/** A map of the library can go into it. */
export function fitsPool({ mode, keys }: Pool, mapIdx: number): boolean {
  const map = store.snap?.maps[mapIdx];
  return map?.mode === mode && (mode !== MANIA || !keys || keys === Math.round(map.cs));
}

// ── the map in a slot ──

/** The same for one of the library and one that isn't. */
export interface SlotChart extends Pick<PoolOnline, "setId" | "title" | "artist" | "version" | "creator" | "mode" | "length" | "bpm" | "objects" | "holds" | "category"> {
  beatmapId?: number;
  /** one of the two */
  mapIdx?: number;
  online?: PoolOnline;
  /** how pp.rs knows it */
  ppId: string;
  /** its picture, if it's in the library */
  bg?: string;
}

export const slotMapIdx = (slot: PoolSlot | undefined): number | undefined => (slot?.map ? mapIndexOf(slot.map) : undefined);

export function slotChart(slot: PoolSlot | undefined): SlotChart | undefined {
  const mapIdx = slotMapIdx(slot);
  const { snap, prefs: { unicode } } = store;
  if (snap && mapIdx !== undefined) {
    const map = snap.maps[mapIdx];
    const set = snap.sets[map.set];
    const { version, mode, length, bpm, objects, holds, category } = map;
    return {
      version, mode, length, bpm, objects, holds, category, mapIdx,
      ppId: map.id,
      beatmapId: map.onlineId ?? slot?.onlineId,
      setId: set.onlineId ?? undefined,
      title: displayTitle(set, unicode),
      artist: displayArtist(set, unicode),
      creator: set.creator,
      bg: map.bg ?? set.bg,
    };
  }
  const online = slot?.online;
  if (!online) return undefined;
  const { beatmapId, setId, version, creator, mode, length, bpm, objects, holds, category } = online;
  return {
    beatmapId, setId, version, creator, mode, length, bpm, objects, holds, category, online,
    ppId: `o${beatmapId}`,
    title: (unicode && online.titleUnicode) || online.title,
    artist: (unicode && online.artistUnicode) || online.artist,
  };
}

export interface SlotNumbers {
  stars: number;
  /** pp for everything hit perfectly */
  max: number;
}
const numbers = new Map<string, Promise<SlotNumbers | null>>();
/** With a slot's mods. It takes a moment to work out, so it's only done once. */
export function slotNumbers(ppId: string, mods: readonly string[]): Promise<SlotNumbers | null> {
  const key = `${ppId} ${modText(mods)}`;
  const known = numbers.get(key) ?? api.getPp(ppId, otherMods(mods), rateOf(mods), []).then(({ stars, max }) => ({ stars, max })).catch(() => null);
  numbers.set(key, known);
  return known;
}

/** The RPRO bot, which runs osu!mania tournaments, knows only these kinds. */
export const rproFits = ({ mode, categories }: Pool): boolean => mode === MANIA && categories.every(({ code }) => ["RC", "LN", "HB", "SV", "EX", "TB"].includes(code));
/** A pool as it wants it; `left` are the slots it can't have, as osu! doesn't have their map. */
export function rproText(pool: Pool): { text: string; left: string[] } {
  const filled = slotCodes(pool.categories).map((code) => ({ code, slot: poolSlot(pool, code) })).filter(({ slot }) => slot);
  const idOf = (slot: PoolSlot | undefined): number | undefined => slot?.onlineId ?? store.snap?.maps[slotMapIdx(slot) ?? -1]?.onlineId ?? undefined;
  return {
    text: filled.filter(({ slot }) => idOf(slot)).map(({ code, slot }) => `${code} https://osu.ppy.sh/b/${idOf(slot)}`).join("\n"),
    left: filled.filter(({ slot }) => !idOf(slot)).map(({ code }) => code),
  };
}

// ── the player's pools ──

export const poolList = new KeptList<Pool>("pools", () => api.getPools());
export const pools = (): Pool[] => poolList.all;
export const poolById = (id: string): Pool | undefined => poolList.byId(id);

export const createPool = (name: string, mode: number, keys: number | null, kinds: PoolKind[]) =>
  poolList.change(() => api.createPool(name, mode, keys, kinds), t("Couldn't make the pool."));
export const updatePool = (id: string, changes: { name?: string; categories?: PoolKind[]; note?: string }) =>
  poolList.change(() => api.updatePool(id, changes), t("Couldn't change the pool."));
export const deletePool = (id: string) => poolList.change(() => api.deletePool(id), t("Couldn't delete the pool."));

export const setPoolSlot = (id: string, slot: string, mapIdx: number) =>
  poolList.change(() => api.setPoolSlot(id, slot, store.snap!.maps[mapIdx].id), t("Couldn't put the map into the pool."));
/** By its link or number at osu!. Throws, as it's said where that was typed. */
export const setPoolSlotOnline = (id: string, slot: string, link: string): Promise<unknown> => poolList.after(() => api.setPoolSlotOnline(id, slot, link));
export const clearPoolSlot = (id: string, slot: string) => poolList.change(() => api.clearPoolSlot(id, slot), t("Couldn't take the map out."));
export const swapPoolSlots = (id: string, one: string, two: string) => poolList.change(() => api.swapPoolSlots(id, one, two), t("Couldn't move the map."));
export const setPoolSlotNote = (id: string, slot: string, note: string) => poolList.change(() => api.setPoolSlotNote(id, slot, note), t("Couldn't save the note."));
