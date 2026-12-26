/* care.ts: what Library care makes of its report: which sets to look at, and where the space goes. */
import type { Broken, CareReport, DupeGroup, DupeSet, SetRow, Snapshot } from "./types";

/** A set in Library care. */
export interface CareItem {
  id: string;
  /** its place in the snapshot; none for stable's copy of what lazer has */
  set: number | null;
  row: SetRow | DupeSet;
  stable: boolean;
  size: number;
  /** songs, videos, images, sounds, others */
  kinds: number[];
  /** 0 to 3, 4 with several */
  ruleset: number;
  status: number;
  maps: number;
  /** when it was last played, 1 if that isn't known, 0 if never */
  played: number;
  added: number;
}

export type Look = "all" | "unplayed" | "old" | "twice" | "broken";
export type SplitBy = "kind" | "ruleset" | "status";
export const YEAR = 365 * 24 * 60 * 60 * 1000;

export function careItems(report: CareReport, snap: Snapshot): Map<string, CareItem> {
  const places = new Map(snap.sets.map((set, i) => [set.id, i]));
  const named = new Map(report.named.map((set) => [set.id, set]));
  const items = new Map<string, CareItem>();
  for (const { id, size, kinds } of report.sets) {
    const place = places.get(id);
    const set = place === undefined ? undefined : snap.sets[place];
    if (place !== undefined && set?.maps.length) {
      const maps = set.maps.map((i) => snap.maps[i]);
      const modes = new Set(maps.map((map) => map.mode));
      const played = Math.max(...maps.map((map) => Math.max(map.played ?? 0, map.best?.last ?? 0, map.best?.plays ? 1 : 0)));
      items.set(id, { id, set: place, row: set, stable: set.from === "stable", size, kinds, ruleset: modes.size === 1 ? maps[0].mode : 4, status: set.status, maps: maps.length, played, added: set.added ?? 0 });
    } else {
      const row = named.get(id);
      if (row) items.set(id, { id, set: null, row, stable: row.source === "stable", size, kinds, ruleset: 4, status: 0, maps: row.maps, played: 0, added: row.added ?? 0 });
    }
  }
  return items;
}

/** Whether a set belongs to one of the looks that go by playing. */
export function inLook(item: CareItem, look: Look, now = Date.now()): boolean {
  if (item.set === null) return false;
  return look === "unplayed" ? !item.played : look === "old" ? item.played > 1 && now - item.played > YEAR : true;
}

export interface Double extends DupeGroup {
  items: CareItem[];
  /** what could go: stable's copies, or all but the newest. None where each has something of its own */
  spare: CareItem[];
}

const total = (items: CareItem[]): number => items.reduce((sum, item) => sum + item.size, 0);
export { total as totalSize };

/** What's there more than once, what frees the most first. */
export function doubles(report: CareReport, items: Map<string, CareItem>): Double[] {
  const all = report.duplicates.map((group) => {
    const members = group.sets.flatMap((id) => items.get(id) ?? []);
    const spare = group.kind === "stable-copy" ? members.filter((item) => item.stable) : group.kind === "shared" ? [] : members.slice(1);
    return { ...group, items: members, spare };
  });
  return all.filter((group) => group.items.length > 1).sort((a, b) => total(b.spare) - total(a.spare));
}

const WHAT = ["song", "background", "files"];

/** Sets with something wrong, and what that is. Those one can't hear come first. */
export function damaged(report: CareReport, items: Map<string, CareItem>): [CareItem, Broken[]][] {
  const by = new Map<string, Broken[]>();
  for (const broken of report.broken) by.set(broken.set, [...(by.get(broken.set) ?? []), broken]);
  const rank = (broken: Broken): number => WHAT.indexOf(broken.what);
  const all = [...by].flatMap(([id, broken]): [CareItem, Broken[]][] => {
    const item = items.get(id);
    return item ? [[item, broken.sort((a, b) => rank(a) - rank(b))]] : [];
  });
  return all.sort((a, b) => rank(a[1][0]) - rank(b[1][0]) || b[0].size - a[0].size);
}

export interface Part {
  /** the kind, the ruleset or the status; OTHERS for the statuses with the least */
  key: number;
  size: number;
  count: number;
}
export const OTHERS = -100;
const MOST_STATUSES = 6;

/** Where the space of `items` goes. */
export function split(items: CareItem[], by: SplitBy): Part[] {
  const parts = new Map<number, Part>();
  const add = (key: number, size: number, count = 1): void => {
    const part = parts.get(key) ?? { key, size: 0, count: 0 };
    parts.set(key, { key, size: part.size + size, count: part.count + count });
  };
  for (const item of items) {
    if (by === "kind") item.kinds.forEach((size, kind) => size && add(kind, size));
    else add(item[by], item.size);
  }
  const all = [...parts.values()];
  if (by !== "status") return all.sort((a, b) => a.key - b.key);
  all.sort((a, b) => b.size - a.size);
  if (all.length <= MOST_STATUSES) return all;
  parts.clear();
  for (const { size, count } of all.splice(MOST_STATUSES - 1)) add(OTHERS, size, count);
  return [...all, ...parts.values()];
}

/** How much of a set belongs to a part. */
export function shareOf(item: CareItem, by: SplitBy, key: number | null, parts: Part[]): number {
  if (key === null) return item.size;
  if (by === "kind") return item.kinds[key];
  const its = by === "status" && !parts.some((part) => part.key === item.status) ? OTHERS : item[by];
  return its === key ? item.size : 0;
}

export interface Tile {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Fills `w` by `h` with a tile for each size, as square as can be. The sizes have to fall. */
export function treemap(sizes: number[], w: number, h: number): Tile[] {
  const sum = sizes.reduce((a, b) => a + b, 0);
  const out: Tile[] = [];
  let free = { x: 0, y: 0, w, h };
  const scale = (w * h) / (sum || 1);
  for (let from = 0; from < sizes.length; ) {
    // a line along the shorter side; longer as long as that makes its tiles more square
    const side = Math.min(free.w, free.h);
    let line = 0;
    let worst = Infinity;
    let to = from;
    for (; to < sizes.length; to++) {
      const next = line + sizes[to] * scale;
      const depth = next / side;
      const ratio = (size: number): number => {
        const length = (size * scale) / depth;
        return Math.max(length / depth, depth / length);
      };
      const now = Math.max(ratio(sizes[from]), ratio(sizes[to]));
      if (now > worst) break;
      worst = now;
      line = next;
    }
    if (to === from) to = from + 1;
    const depth = side ? line / side : 0;
    const across = free.w < free.h;
    let along = 0;
    for (; from < to; from++) {
      const length = depth ? (sizes[from] * scale) / depth : 0;
      out.push(across ? { x: free.x + along, y: free.y, w: length, h: depth } : { x: free.x, y: free.y + along, w: depth, h: length });
      along += length;
    }
    free = across ? { ...free, y: free.y + depth, h: free.h - depth } : { ...free, x: free.x + depth, w: free.w - depth };
  }
  return out;
}
