/* collecting.ts — a collection whose maps are still on their way: made as soon as the download
 * starts, and filled as its maps turn up in the library. What's missing is kept, so a stopped
 * import, a set tried again, osu!stable reading its Songs folder later or a restart change nothing. */
import { api, asApiError } from "./api";
import { arrived } from "./arrived";
import { collectionEvents, createCollection, fumenCollection, fumenCollections, loadCollections } from "./collections";
import { t, tn } from "./i18n";
import { keep, kept } from "./kept";
import { events, store } from "./store";
import type { CollectorCollection } from "./types";
import { toast } from "../ui/controls";

/** a collection's maps still missing from the library (osu!'s difficulty ids) */
export interface Collecting {
  collection: string;
  beatmaps: number[];
}

/** Starts one: into `into`, the collection this osu!Collector one was put into before, or a new one
 * of the same name. */
export async function startCollecting(c: CollectorCollection & { into?: string }): Promise<void> {
  if (!fumenCollections().length) await loadCollections();
  const before = c.id ? Object.entries(kept("collectors")).find(([id, from]) => from === c.id && fumenCollection(id))?.[0] : undefined;
  const id = c.into ?? before ?? (await createCollection([...c.name.trim()].slice(0, 100).join("") || "osu!Collector"));
  if (!id) return;
  if (c.id) keep("collectors", { ...kept("collectors"), [id]: c.id });
  const old = kept("collecting").find((x) => x.collection === id)?.beatmaps ?? [];
  keep("collecting", [...kept("collecting").filter((x) => x.collection !== id), { collection: id, beatmaps: [...new Set([...old, ...c.beatmapIds])] }]);
  toast(t("The maps go into your collection “{name}” as they arrive", { name: fumenCollection(id)?.name ?? c.name }), { kind: "success", timeout: 5000 });
  await fill();
}

let filling = false;

/** Puts what has arrived into its collection. */
async function fill(): Promise<void> {
  if (filling || !store.snap || !kept("collecting").length) return;
  filling = true;
  try {
    for (const w of kept("collecting")) {
      const c = fumenCollection(w.collection);
      if (!c) {
        // deleted since; an empty list only means they aren't read yet
        if (fumenCollections().length) keep("collecting", kept("collecting").filter((x) => x.collection !== w.collection));
        continue;
      }
      const { here, rest } = arrived(w.beatmaps, store.snap.maps);
      if (!here.length) continue;
      const added = await api.addToCollection(w.collection, here);
      keep("collecting", kept("collecting").flatMap((x) => (x.collection !== w.collection ? [x] : rest.length ? [{ ...x, beatmaps: rest }] : [])));
      if (added) toast(tn(added, "{n} map added to “{name}”", "{n} maps added to “{name}”", { name: c.name }), { kind: "success" });
      await loadCollections();
    }
  } catch (e) {
    console.warn("[collecting]", asApiError(e).message);
  } finally {
    filling = false;
  }
}

export function initCollecting(): void {
  events.on("library", () => void fill());
  collectionEvents.on("collections", () => void fill());
  void fill();
}
