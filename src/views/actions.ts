/* actions.ts: opening a set, and the menu a set or one of its difficulties has on every page. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, osuGameUrl, osuMapUrl, osuSetUrl } from "../lib/api";
import { isSmart, ownCollection, removeFromCollection } from "../lib/collections";
import { needOnline } from "../lib/consent";
import { t } from "../lib/i18n";
import { isLater, toggleLater } from "../lib/kept";
import { current, go } from "../lib/router";
import { store } from "../lib/store";
import type { MapRow, PatternName, SetRow } from "../lib/types";
import { player } from "../player";
import { openMenu, toast, type MenuEntry } from "../ui/controls";
import { challengeFriend } from "./challenge-friend";
import { collectionPicker } from "./collection-menu";
import { openDeleteWindow } from "./delete-window";
import { practiceChart } from "./fullscreen";
import { editNote } from "./note";
import { poolPicker } from "./pools/add";

type Spot = Element | { x: number; y: number };
interface MenuFor {
  /** searches the page for something: "more by this artist" */
  onSearch?: (query: string) => void;
  /** it's the menu of the page that would be opened */
  inSetPage?: boolean;
  /** entries of the page's own */
  extra?: MenuEntry[];
  /** the collection it's looked at in */
  collection?: string;
  onSimilar?: () => void;
  /** the rate and the pattern to practice at */
  practice?: { rate?: number; pattern?: PatternName };
}

/** Opens a set's page, at one of its difficulties if one is given. */
export function openSet(at: number, map?: number, { similar }: { similar?: boolean } = {}): void {
  const { sets, maps } = store.snap ?? {};
  const set = sets?.[at];
  if (!set || !maps) return;
  if (map === undefined) return go({ name: "set", id: set.id });
  go({ name: "set", id: set.id, map: maps[map].id, ...(similar && { similar }) });
}

/** Opens a map by osu!'s numbers: the library's page if it's there, else the one with what the mirrors know of it.
 * The website is only offered if they don't answer. */
export async function openFromOsu({ set, map }: { set?: number; map?: number }): Promise<void> {
  const { sets, maps } = store.snap ?? { sets: [], maps: [] };
  const mine = map ? maps.findIndex(({ onlineId }) => onlineId === map) : -1;
  if (mine >= 0) return openSet(maps[mine].set, mine);
  const at = set ? sets.findIndex(({ onlineId, maps }) => onlineId === set && maps.length) : -1;
  if (at >= 0) return openSet(at);
  if ((!set && !map) || !(await needOnline())) return;
  const from = current();
  const done = toast(t("Opening the map…"), { timeout: 30_000 });
  try {
    const found = await api.findSet(set || null, map || null);
    // whoever went on meanwhile stays there
    if (current() === from) go({ name: "online-set", set: found, ...(map && { map }) });
  } catch (error) {
    const page = map ? `https://osu.ppy.sh/beatmaps/${map}` : osuSetUrl(set!);
    toast(asApiError(error).message, { kind: "danger", timeout: 7000, action: { label: t("osu! website"), run: () => void openUrl(page) } });
  } finally {
    done();
  }
}

/** The menu of a set, or of a difficulty (`map`). Both are places in the library's lists. */
export function setMenu(spot: Spot, at: number, map?: number, options: MenuFor = {}): void {
  const { snap } = store;
  if (!snap) return;
  const set = snap.sets[at];
  // of a set it's about all of them
  const maps = map === undefined ? [...set.maps] : [map];
  const groups: MenuEntry[][] = [
    [...opening(at, map, options), ...(map === undefined ? [] : keeping(spot, set, snap.maps[map])), ...(options.extra ?? [])],
    collecting(spot, maps, map !== undefined && snap.maps[map].mode <= 3, options.collection),
    atOsu(set, map === undefined ? undefined : snap.maps[map]),
    set.from === "stable" || set.protected ? [] : [{ label: t("Delete in osu!lazer…"), icon: "trash", danger: true, action: () => openDeleteWindow({ what: "sets", sets: [at] }) }],
    options.onSearch ? alike(set, options.onSearch) : [],
  ];
  const entries = groups.filter((group) => group.length).flatMap((group, i): MenuEntry[] => (i ? ["sep", ...group] : group));
  openMenu(spot, entries, { minWidth: 220 });
}

function opening(at: number, map: number | undefined, { inSetPage, onSimilar, practice }: MenuFor): MenuEntry[] {
  const plays = player.isCurrent(at) && player.playing;
  const entries: MenuEntry[] = [{ label: plays ? t("Pause") : t("Play"), icon: plays ? "pause" : "play", action: () => player.playSet(at, map) }];
  if (!inSetPage) entries.push({ label: t("Open beatmap set"), icon: "library", action: () => openSet(at, map) });
  if (map === undefined) return entries;
  return [
    ...entries,
    { label: t("Similar maps"), icon: "similar", action: onSimilar ?? (() => openSet(at, map, { similar: true })) },
    { label: t("Practice the hardest part"), icon: "repeat", action: () => practiceChart(map, practice) },
  ];
}

function keeping(spot: Spot, { onlineId, title, artist }: SetRow, { id, onlineId: beatmap, version, sr, mode }: MapRow): MenuEntry[] {
  const later = { set: onlineId, beatmap, map: id, title, artist, version, sr, mode };
  return [
    {
      label: t("Play later"), icon: "clock", checked: isLater(later),
      action: () => void toast(toggleLater(later) ? t("On your play-later list") : t("Off your play-later list")),
    },
    { label: t("Note and tags…"), icon: "tag", action: () => editNote(id, `${title} [${version}]`) },
    { label: t("Challenge a friend"), icon: "flag", action: () => challengeFriend(id, spot) },
  ];
}

function collecting(spot: Spot, maps: number[], poolable: boolean, collection?: string): MenuEntry[] {
  const entries: MenuEntry[] = [{ label: t("Add to collection…"), icon: "collection", action: () => collectionPicker(spot, maps) }];
  if (poolable) entries.push({ label: t("Add to pool…"), icon: "flag", action: () => poolPicker(spot, maps[0]) });
  const own = collection ? ownCollection(collection) : undefined;
  // a smart one picks its maps itself
  if (own && !isSmart(own)) entries.push({ label: t("Take out of this collection"), icon: "x", action: () => void removeFromCollection(collection!, maps) });
  return entries;
}

function atOsu({ onlineId }: SetRow, map?: MapRow): MenuEntry[] {
  if (!onlineId) return [{ label: t("Not submitted to osu!"), icon: "external", disabled: true }];
  const page = map?.onlineId ? osuMapUrl(onlineId, map.onlineId, map.mode) : osuSetUrl(onlineId);
  return [
    { label: t("Open in osu!"), icon: "play", action: () => void openUrl(osuGameUrl(onlineId, map?.onlineId)) },
    { label: t("View on osu! website"), icon: "external", action: () => void openUrl(page) },
    {
      label: t("Copy link"), icon: "link",
      action: () => navigator.clipboard.writeText(page).then(
        () => void toast(t("Link copied"), { kind: "success", timeout: 2000 }),
        () => void toast(t("Couldn't access the clipboard"), { kind: "danger" }),
      ),
    },
  ];
}

function alike({ artist, creator }: SetRow, search: (query: string) => void): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (artist) entries.push({ label: t("More by {artist}", { artist }), icon: "music", action: () => search(`artist=="${artist.toLowerCase()}"`) });
  if (creator) entries.push({ label: t("More from {mapper}", { mapper: creator }), icon: "user", action: () => search(`creator=="${creator.toLowerCase()}"`) });
  return entries;
}
