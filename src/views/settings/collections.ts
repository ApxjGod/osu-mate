/* collections.ts: collections out of osu!mate, and everything it knows into a file and back. */
import { api } from "../../lib/api";
import { collectionEvents, ownCollections, putIntoLazer, saveCollectionDb } from "../../lib/collections";
import { t, tn } from "../../lib/i18n";
import { flushPrefs } from "../../lib/store";
import { toast, uiConfirm } from "../../ui/controls";
import { button, type Page } from "./rows";

async function save(): Promise<void> {
  await flushPrefs();
  const name = await api.saveBackup(t("Save a backup"), t("osu!mate backup"), `osu-mate-${new Date().toISOString().slice(0, 10)}.json`);
  if (name) toast(t("Saved {name}", { name }), { kind: "success" });
}

async function putBack(): Promise<void> {
  const about = t("Goals, collections, pools and tries that are missing here are added. Settings, notes, lists and training progress become the ones in the backup.");
  if (!(await uiConfirm(about, { title: t("Put a backup back?"), confirmLabel: t("Choose the file…") }))) return;
  await flushPrefs();
  const done = await api.restoreBackup(t("Put a backup back"), t("osu!mate backup"));
  if (!done) return;
  toast(tn(done.added, "Backup restored, {n} entry added. osu!mate starts again…", "Backup restored, {n} entries added. osu!mate starts again…"), { kind: "success" });
  setTimeout(() => location.reload(), 1500);
}

export function collectionsPage(page: Page): void {
  const own = page.row(t("Your collections in osu!"));
  const draw = (): void => {
    const count = ownCollections().length;
    own.set({
      about: count
        ? tn(count, "osu!mate's collection into osu!lazer's (it updates the lazer collection it went into before, or the one with its name), or as a collection.db for osu!stable and Collection Manager. Single ones: right-click them in the sidebar.", "All {n} of osu!mate's collections into osu!lazer's (each one updates the lazer collection it went into before, or the one with its name), or as a collection.db for osu!stable and Collection Manager. Single ones: right-click them in the sidebar.")
        : t("Make a collection in the sidebar first."),
      controls: [
        button(t("Save collection.db…"), () => saveCollectionDb(ownCollections()), { picture: "download", off: !count }),
        button(t("Put into osu!lazer"), () => putIntoLazer(ownCollections()), { picture: "arrow-right", off: !count }),
      ],
    });
  };
  page.until(collectionEvents.on("collections", draw));
  draw();
  page.row(t("Backup"), t("Your goals, collections, pools, tries, notes, training and settings in one file, for a new PC or just in case."),
    button(t("Save a backup…"), save, { picture: "download" }), button(t("Put one back…"), putBack, { picture: "refresh" }));
}
