/* collections.ts: the player's own collections, as the window sees them. The backend
 * (src-tauri/src/collections.rs) stores them and speaks in library ids; views work with positions
 * in the snapshot. A smart collection has a search instead of maps and holds what matches it. The
 * games' own collections come with the snapshot and are never changed from here. */
import { toast, uiConfirm } from "../ui/controls";
import { api, asApiError } from "./api";
import { num } from "./format";
import { mapIndexOf } from "./history";
import { t, tn } from "./i18n";
import { keep, kept } from "./kept";
import { DEFAULT_FILTER, filterLibrary, type FilterState, type LibIndex } from "./search";
import { Emitter, events, reloadLibrary, store } from "./store";
import type { CollectionPick, CollectionRow, OwnCollection } from "./types";

/** the type of a drag that carries maps: their library ids as a JSON list */
export const DRAG_TYPE = "application/x-osu-mate-maps";

export const collectionEvents = new Emitter<{ collections: OwnCollection[] }>();

let all: OwnCollection[] = [];

export const ownCollections = (): OwnCollection[] => all;
export const ownCollection = (id: string): OwnCollection | undefined => all.find((c) => c.id === id);
export const isSmart = (c: OwnCollection | undefined): boolean => typeof c?.query === "string";

function show(next: OwnCollection[]): void {
  all = next;
  collectionEvents.emit("collections", all);
}

export async function loadCollections(): Promise<void> {
  const next = await api.getCollections().catch((e) => void console.warn("[collections] can't be read:", asApiError(e).message));
  if (next) show(next);
}

let listening = false;

export function initCollections(): void {
  if (!listening) {
    listening = true;
    // maps that came or went change what's in a collection
    events.on("library", () => void loadCollections());
    void loadCollections();
  }
}

// ── what's in one ──────────────────────────────────────────────────────────

/** JSON has no Infinity: it's written as null, and read as "no upper end" */
const toQuery = ({ text, mode, keys, srMin, srMax, status, played, showHidden }: FilterState): string =>
  JSON.stringify({ text, mode, keys, srMin, srMax, status, played, showHidden });

export function smartFilter(c: OwnCollection): FilterState {
  const filter: FilterState = { ...DEFAULT_FILTER, keys: [], status: [] };
  try {
    Object.assign(filter, JSON.parse(c.query || "{}"));
  } catch {
    // damaged: finds everything, and can be edited
  }
  filter.srMax ??= Infinity;
  return filter;
}

let found = { index: null as LibIndex | null, maps: new Map<string, Set<number>>() };

function matching(c: OwnCollection): Set<number> {
  const { index } = store;
  if (!index) return new Set();
  if (found.index !== index) found = { index, maps: new Map() };
  const known = found.maps.get(c.query!);
  if (known) return known;
  const maps = new Set(filterLibrary(index, smartFilter(c)).sets.flatMap((set) => set.maps));
  found.maps.set(c.query!, maps);
  return maps;
}

/** A collection's maps, as positions in the snapshot. */
export const collectionMaps = (c: OwnCollection): Set<number> =>
  isSmart(c) ? matching(c) : new Set(c.maps.map(mapIndexOf).filter((i) => i !== undefined));

const libraryIds = (maps: Iterable<number>): string[] => Array.from(maps, (i) => store.snap!.maps[i].id);
const difficulties = (n: number): string => tn(n, "{n} difficulty", "{n} difficulties");
const nameOf = (id: string): string => ownCollection(id)?.name ?? t("the collection");

// ── changing them ──────────────────────────────────────────────────────────

/** Does something and shows the result; when it fails, says so and gives null. */
async function attempt<T>(problem: string, work: Promise<T>): Promise<T | null> {
  try {
    const result = await work;
    await loadCollections();
    return result;
  } catch (e) {
    toast(`${problem}: ${asApiError(e).message}`, { kind: "danger", timeout: 6000 });
    return null;
  }
}

const UNDO_MS = 8000;
const undoable = (message: string, undo: () => unknown): void =>
  void toast(message, { timeout: UNDO_MS, action: { label: t("Undo"), run: () => void undo() } });

export async function createCollection(name: string, maps: number[] = []): Promise<string | null> {
  const id = await attempt(t("Couldn't make the collection"), api.createCollection(name, libraryIds(maps)));
  if (id && maps.length) toast(t("Made “{name}” with {diffs}", { name, diffs: difficulties(maps.length) }), { kind: "success" });
  return id;
}

export const createSmartCollection = (name: string, filter: FilterState): Promise<string | null> =>
  attempt(t("Couldn't save the search"), api.createSmartCollection(name, toQuery(filter)));

export async function updateSmartCollection(id: string, filter: FilterState): Promise<boolean> {
  const saved = await attempt(t("Couldn't save the search"), api.setCollectionQuery(id, toQuery(filter)).then(() => true));
  if (saved) toast(t("Saved “{name}”", { name: nameOf(id) }), { kind: "success" });
  return saved === true;
}

export const copyLazerCollection = (from: string, name: string): Promise<string | null> =>
  attempt(t("Couldn't copy the collection"), api.copyLazerCollection(from, name));

export const duplicateCollection = (id: string, name: string): Promise<string | null> =>
  attempt(t("Couldn't copy the collection"), api.duplicateCollection(id, name));

/** One new collection with everything that's in these. */
export async function combineCollections(from: OwnCollection[], name: string): Promise<string | null> {
  const id = await attempt(t("Couldn't combine the collections"), api.combineCollections(from.map(toPick), name));
  const made = id ? ownCollection(id) : undefined;
  if (made) toast(t("Made “{name}” with {diffs}", { name: made.name, diffs: difficulties(made.maps.length) }), { kind: "success" });
  return id;
}

export async function addToCollection(id: string, maps: number[]): Promise<void> {
  const added = await attempt(t("Couldn't add to the collection"), api.addToCollection(id, libraryIds(maps)));
  if (added === null) return;
  const name = nameOf(id);
  if (added) toast(t("Added {diffs} to “{name}”", { diffs: difficulties(added), name }), { kind: "success" });
  else toast(t("Already in “{name}”", { name }));
}

export async function removeFromCollection(id: string, maps: number[]): Promise<void> {
  const inside = new Set(ownCollection(id)?.maps);
  const out = libraryIds(maps).filter((map) => inside.has(map));
  const removed = await attempt(t("Couldn't take it out of the collection"), api.removeFromCollection(id, out));
  if (!removed) return;
  undoable(t("Took {diffs} out of “{name}”", { diffs: difficulties(removed), name: nameOf(id) }), () =>
    attempt(t("Couldn't add to the collection"), api.addToCollection(id, out)));
}

export const renameCollection = (id: string, name: string): Promise<unknown> =>
  attempt(t("Couldn't rename the collection"), api.renameCollection(id, name));

export async function deleteCollection(id: string): Promise<boolean> {
  // where it came from and what it still waits for are forgotten with it (views/shared-collection.ts,
  // lib/collecting.ts), so an undo has to bring those back as well
  const source = kept("collectors")[id];
  const waiting = kept("collecting").filter((w) => w.collection === id);
  const was = await attempt(t("Couldn't delete the collection"), api.deleteCollection(id));
  if (!was) return false;
  undoable(t("Deleted “{name}”", { name: was.name }), async () => {
    await attempt(t("Couldn't bring the collection back"), api.bringBackCollection(was));
    if (!ownCollection(id)) return;
    if (source) keep("collectors", { ...kept("collectors"), [id]: source });
    if (waiting.length) keep("collecting", [...kept("collecting").filter((w) => w.collection !== id), ...waiting]);
  });
  return true;
}

/** Puts them in this order; ones left out keep theirs, at the end. */
export async function arrangeCollections(order: string[]): Promise<void> {
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (c: OwnCollection): number => place.get(c.id) ?? order.length;
  // shown at once: waiting for the disk would make a dragged one jump back first
  show([...all].sort((a, b) => at(a) - at(b)));
  const saved = await attempt(t("Couldn't save the order"), api.arrangeCollections(all.map((c) => c.id)).then(() => true));
  if (!saved) await loadCollections();
}

// ── into the games ─────────────────────────────────────────────────────────

/** The games know no searches: a smart collection goes out with what it holds now. */
const toPick = (c: OwnCollection): CollectionPick => (isSmart(c) ? { id: c.id, maps: libraryIds(collectionMaps(c)) } : { id: c.id });

const leaving = (c: OwnCollection): number => (isSmart(c) ? collectionMaps(c).size : c.maps.length + c.missing);

/** The lazer collection this one replaces: the one it became before, else one of its name. */
export function lazerTarget(c: OwnCollection): CollectionRow | undefined {
  const theirs = store.snap?.collections.filter((x) => x.from !== "stable") ?? [];
  return theirs.find((x) => x.id === c.lazerId) ?? theirs.find((x) => x.name === c.name);
}

/** What putting these into lazer will do there. */
function lazerQuestion(from: OwnCollection[]): { title: string; text: string } {
  const smart = from.some(isSmart) ? [t("Smart collections go in with what they hold right now.")] : [];
  const backup = t("osu!mate backs up lazer's database first.");
  if (from.length > 1) {
    const replaced = from.filter(lazerTarget).length;
    const counts = t("{fresh} will be new there, {replaced} will be replaced.", { fresh: num(from.length - replaced), replaced: num(replaced) });
    return { title: t("Put {n} collections into osu!lazer?", { n: num(from.length) }), text: [counts, ...smart, backup].join("\n") };
  }
  const [one] = from;
  const target = lazerTarget(one);
  const values = { name: one.name, diffs: difficulties(leaving(one)) };
  if (!target) return { title: t("Put “{name}” into osu!lazer?", values), text: [t("A new collection with {diffs}.", values), ...smart, backup].join("\n") };
  const renamed = target.name === one.name ? [] : [t("“{old}” gets the name “{name}”.", { old: target.name, name: one.name })];
  const title = t("Update “{name}” in osu!lazer?", { name: target.name });
  return { title, text: [t("What's in it now is replaced by {diffs}.", values), ...renamed, ...smart, backup].join("\n") };
}

let writing = false;

export async function putIntoLazer(from: OwnCollection[]): Promise<void> {
  if (writing || !from.length) return;
  const sorry = (message: string) => void toast(message, { kind: "danger", timeout: 7000 });
  writing = true;
  try {
    const lazer = await api.lazerImportStatus();
    if (lazer.reason === "running" && !lazer.ready) return sorry(t("osu!lazer is open. Close it first, then try again."));
    if (!lazer.ready) return sorry(lazer.message ?? t("osu!lazer can't be written to right now."));
    const { title, text } = lazerQuestion(from);
    if (!(await uiConfirm(text, { title, confirmLabel: t("Put into lazer") }))) return;
    events.emit("importing", true);
    try {
      const { created, updated } = await api.putCollectionsIntoLazer(from.map(toPick));
      toast(from.length === 1
        ? t("“{name}” is in osu!lazer", { name: from[0].name })
        : t("In osu!lazer: {created} new, {updated} updated", { created: num(created), updated: num(updated) }), { kind: "success" });
      await reloadLibrary().catch((e) => console.warn("[collections] library not reloaded:", e));
      await loadCollections();
    } finally {
      events.emit("importing", false);
    }
  } catch (e) {
    sorry(t("Couldn't write lazer's collections: {error}", { error: asApiError(e).message }));
  } finally {
    writing = false;
  }
}

/** A collection.db file, which osu!stable and Collection Manager read. */
export async function saveCollectionDb(from: OwnCollection[]): Promise<void> {
  if (!from.length) return;
  try {
    const saved = await api.saveCollectionDb(t("Save as collection.db"), t("osu! collections"), from.map(toPick));
    if (saved !== null) toast(tn(saved, "Saved {n} collection as collection.db", "Saved {n} collections as collection.db"), { kind: "success" });
  } catch (e) {
    toast(t("Couldn't save collection.db: {error}", { error: asApiError(e).message }), { kind: "danger", timeout: 6000 });
  }
}
