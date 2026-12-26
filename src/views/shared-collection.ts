/* shared-collection.ts — collections to and from others: as a code to paste, and an osu!Collector
 * collection looked at again for maps that have been added since. */
import { api, asApiError } from "../lib/api";
import { addToCollection, collectionEvents, createCollection, ownCollection } from "../lib/collections";
import { needOnline } from "../lib/consent";
import { num } from "../lib/format";
import { keep, kept } from "../lib/kept";
import { readCollection, writeCollection } from "../lib/share-code";
import { store } from "../lib/store";
import type { CollectorCollection } from "../lib/types";
import { toast, uiConfirm } from "../ui/controls";
import { importTarget } from "../lib/importing";
import { runCollections } from "./import";
import { t, tn } from "../lib/i18n";

export async function copyCollectionCode(name: string, maps: Iterable<number>): Promise<void> {
  const snap = store.snap!;
  const rows = [...maps].map((i) => snap.maps[i]).filter((m) => m?.onlineId);
  if (!rows.length) return void toast(t("None of these maps are on osu!, so there's nothing to share."));
  const code = writeCollection({ name, ids: rows.map((m) => m.onlineId!), sets: rows.flatMap((m) => snap.sets[m.set].onlineId ?? []) });
  try {
    await navigator.clipboard.writeText(code);
    toast(tn(rows.length, "Code for {n} map copied. A friend pastes it into osu!mate.", "Code for {n} maps copied. A friend pastes it into osu!mate."), { kind: "success", timeout: 5000 });
  } catch {
    toast(t("Couldn't access the clipboard"), { kind: "danger" });
  }
}

const here = (ids: readonly number[]): number[] => {
  const want = new Set(ids);
  return store.snap!.maps.flatMap((m, i) => (m.onlineId && want.has(m.onlineId) ? [i] : []));
};
const awaySets = (sets: readonly number[]): number[] => {
  const have = new Set(store.snap!.sets.map((s) => s.onlineId));
  return [...new Set(sets)].filter((id) => !have.has(id));
};

/** Takes a pasted collection code in; false when there's none in it. */
export function takeCollection(text: string): boolean {
  const c = readCollection(text);
  if (!c || !store.snap) return false;
  void (async () => {
    const maps = here(c.ids);
    const away = awaySets(c.sets);
    if (!(await uiConfirm(tn(c.ids.length, "{n} map, {have} of them in your library.", "{n} maps, {have} of them in your library.", { have: num(maps.length) }), { title: t("Add “{name}”?", { name: c.name }), confirmLabel: t("Add collection") }))) return;
    const id = await createCollection(c.name, maps);
    if (!id) return;
    toast(t("Collection added"), { kind: "success" });
    if (away.length) await offer({ id: 0, name: c.name, uploader: "", beatmapCount: c.ids.length, favourites: 0, setIds: away, beatmapIds: c.ids }, id);
  })();
  return true;
}

/** Offers to download what isn't there, into collection `into`. */
async function offer(c: CollectorCollection, into: string): Promise<void> {
  if (importTarget() === "stable") return void toast(tn(c.setIds.length, "{n} set isn't in your library.", "{n} sets aren't in your library."), { timeout: 5000 });
  if (await uiConfirm(tn(c.setIds.length, "{n} set isn't in your library yet.", "{n} sets aren't in your library yet."), { title: t("Download the missing sets?"), confirmLabel: t("Download") })) runCollections(c.setIds, [{ ...c, into }]);
}

/** Which osu!Collector collection one came from. */
export const collectorOf = (id: string): number | undefined => kept("collectors")[id];

export async function checkCollector(id: string): Promise<void> {
  const from = collectorOf(id);
  const mine = ownCollection(id);
  if (!from || !mine || !store.snap || !(await needOnline())) return;
  try {
    const c = await api.getCollectorCollection(from);
    const has = new Set(mine.maps);
    const fresh = here(c.beatmapIds).filter((i) => !has.has(store.snap!.maps[i].id));
    if (fresh.length) await addToCollection(id, fresh);
    const away = awaySets(c.setIds);
    if (away.length) await offer({ ...c, setIds: away }, id);
    else if (!fresh.length) toast(t("Nothing new in this collection."));
  } catch (e) {
    toast(t("Couldn't read the osu!Collector collection: {error}", { error: asApiError(e).message }), { kind: "danger", timeout: 6000 });
  }
}

// a deleted collection's source goes with it
collectionEvents.on("collections", (list) => {
  const from = kept("collectors");
  const gone = Object.keys(from).filter((id) => !list.some((c) => c.id === id));
  if (gone.length && list.length) keep("collectors", Object.fromEntries(Object.entries(from).filter(([id]) => !gone.includes(id))));
});
