/* collection-menu.ts: what can be done with collections: their menu, the picker that puts maps into
 * them, and combining several into one. */
import {
  addToCollection, arrangeCollections, collectionMaps, combineCollections, copyLazerCollection, createCollection, deleteCollection,
  duplicateCollection, isSmart, lazerTarget, ownCollection, ownCollections, putIntoLazer, removeFromCollection, renameCollection, saveCollectionDb,
} from "../lib/collections";
import { esc, num } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { go } from "../lib/router";
import { store } from "../lib/store";
import type { OwnCollection } from "../lib/types";
import { closeAnimated, openMenu, toast, uiPrompt, type MenuEntry } from "../ui/controls";
import { coverFan, dropBrokenCovers } from "../ui/cover-fan";
import { checkCollector, collectorOf, copyCollectionCode } from "./shared-collection";

type Anchor = Element | { x: number; y: number };

/** Ask for a name, then do something with it; null when it was cancelled or didn't work. */
async function named(title: string, value: string, confirmLabel: string, use: (name: string) => Promise<string | null>, about = ""): Promise<string | null> {
  const name = await uiPrompt(about, { title, value, confirmLabel, placeholder: t("Name") });
  return name ? use(name) : null;
}

export const newCollection = (maps: number[] = []): Promise<string | null> =>
  named(t("New collection"), "", t("Make"), (name) => createCollection(name, maps), maps.length ? tn(maps.length, "With {n} difficulty in it.", "With {n} difficulties in it.") : "");

// ── maps into collections ──────────────────────────────────────────────────

/** A list to tick: the collections these maps are in. It stays open, for several at once. */
export function collectionPicker(at: Anchor, maps: number[]): void {
  const holds = (id: string): boolean => {
    const inside = collectionMaps(ownCollection(id)!);
    return maps.every((i) => inside.has(i));
  };
  const lists = ownCollections().filter((c) => !isSmart(c));
  const ticks = lists.map((c): MenuEntry => {
    let ticked = holds(c.id);
    return {
      label: c.name, icon: "collection", checked: ticked, keepOpen: true,
      action: () => {
        void (ticked ? removeFromCollection(c.id, maps) : addToCollection(c.id, maps));
        return (ticked = !ticked);
      },
    };
  });
  const fresh: MenuEntry = { label: t("New collection…"), icon: "plus", always: true, action: () => void newCollection(maps) };
  const entries: MenuEntry[] = ticks.length ? [{ group: t("In these collections") }, ...ticks, "sep", fresh] : [fresh];
  // the menu this was picked from closes first
  setTimeout(() => openMenu(at, entries, { minWidth: 240, ...(lists.length > 8 ? { search: t("Find a collection") } : {}) }));
}

// ── one collection ─────────────────────────────────────────────────────────

export interface MenuHooks {
  deleted?: () => void;
  /** a new collection was made from this one */
  copied?: (id: string) => void;
  editSearch?: (id: string) => void;
}

function openRandom(maps: ReadonlySet<number>): void {
  const snap = store.snap!;
  const pick = snap.maps[[...maps][Math.floor(Math.random() * maps.size)]];
  go({ name: "set", id: snap.sets[pick.set].id, map: pick.id });
}

function ownMenu(c: OwnCollection, hooks: MenuHooks): MenuEntry[] {
  const { id, name } = c;
  const maps = collectionMaps(c);
  const made = (copy: string | null) => void (copy && hooks.copied?.(copy));
  const entries: MenuEntry[] = [{ label: t("Open a random map"), icon: "shuffle", disabled: !maps.size, action: () => openRandom(maps) }, "sep"];
  if (isSmart(c) && hooks.editSearch) entries.push({ label: t("Edit search"), icon: "sliders", hint: t("in the library"), action: () => hooks.editSearch!(id) });
  entries.push(
    { label: t("Rename…"), icon: "tag", action: () => void named(t("Rename collection"), name, t("Rename"), async (to) => (to !== name && (await renameCollection(id, to)), null)) },
    { label: t("Duplicate…"), icon: "copy", action: () => void named(t("Duplicate collection"), t("{name} (copy)", { name }), t("Duplicate"), (to) => duplicateCollection(id, to)).then(made) },
    { label: t("Combine with…"), icon: "plus", disabled: ownCollections().length < 2, action: () => combineWindow([id], made) },
    "sep",
    { label: lazerTarget(c) ? t("Update in osu!lazer") : t("Put into osu!lazer"), icon: "arrow-right", hint: t("lazer closed"), action: () => void putIntoLazer([c]) },
    { label: t("Save as collection.db…"), icon: "download", hint: "stable", action: () => void saveCollectionDb([c]) },
    { label: t("Copy as a code for friends"), icon: "link", action: () => void copyCollectionCode(name, maps) },
  );
  if (collectorOf(id)) entries.push({ label: t("Check for new maps"), icon: "refresh", hint: "osu!Collector", action: () => void checkCollector(id) });
  entries.push("sep", {
    label: t("Delete collection"), icon: "trash", danger: true, hint: t("maps stay"),
    action: () => void deleteCollection(id).then((gone) => gone && hooks.deleted?.()),
  });
  return entries;
}

export function collectionMenu(at: Anchor, id: string, hooks: MenuHooks = {}): void {
  const own = ownCollection(id);
  if (own) return void openMenu(at, ownMenu(own, hooks), { minWidth: 230 });
  const theirs = store.snap?.collections.find((c) => c.id === id);
  if (!theirs) return;
  const maps = new Set(theirs.maps);
  const about = t("The copy is yours to change. The one in {game} stays as it is.", { game: theirs.from === "stable" ? "osu!stable" : "osu!lazer" });
  const copy = () => named(t("Copy into osu!mate"), theirs.name, t("Copy"), (name) => copyLazerCollection(id, name), about);
  openMenu(at, [
    { label: t("Open a random map"), icon: "shuffle", disabled: !maps.size, action: () => openRandom(maps) },
    { label: t("Copy into osu!mate"), icon: "copy", hint: t("to change it"), action: () => void copy().then((made) => made && hooks.copied?.(made)) },
  ], { minWidth: 230 });
}

/** The menu for all of them: their order, and combining. */
export function collectionsMenu(at: Anchor, made: (id: string) => void): void {
  const sort = (by: (a: OwnCollection, b: OwnCollection) => number) => () => void arrangeCollections([...ownCollections()].sort(by).map((c) => c.id));
  const size = (c: OwnCollection): number => collectionMaps(c).size;
  openMenu(at, [
    { group: t("Order") },
    { label: t("By name"), icon: "sort", action: sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) },
    { label: t("Biggest first"), icon: "trend", action: sort((a, b) => size(b) - size(a)) },
    { label: t("Newest first"), icon: "clock", action: sort((a, b) => b.created - a.created) },
    "sep",
    { label: t("Combine collections…"), icon: "plus", action: () => combineWindow([], (id) => id && made(id)) },
  ], { minWidth: 210 });
}

// ── several into one ───────────────────────────────────────────────────────

function combineWindow(ticked: string[], made: (id: string | null) => void): void {
  const picked = new Set(ticked);
  const back = document.createElement("div");
  back.className = "modal-backdrop dialog-backdrop";
  back.innerHTML = `
    <form class="modal-panel combine" role="dialog" aria-modal="true" aria-label="${t("Combine collections")}">
      <h2>${t("Combine collections")}</h2>
      <p>${t("Tick the ones to put together. They stay as they are.")}</p>
      <div class="combine-list">${ownCollections().map((c, i) => {
        const maps = collectionMaps(c);
        return `<label class="combine-row" style="--i:${Math.min(i, 12)}">
          <input type="checkbox" value="${esc(c.id)}"${picked.has(c.id) ? " checked" : ""}>
          ${coverFan(maps)}<span class="combine-name">${esc(c.name)}</span><span class="combine-count num">${num(maps.size)}</span>
        </label>`;
      }).join("")}</div>
      <input class="combine-title" type="text" maxlength="100" spellcheck="false" autocomplete="off" placeholder="${t("Name")}" aria-label="${t("Name")}">
      <footer>
        <output class="combine-sum" aria-live="polite"></output>
        <button class="btn btn-ghost" type="button">${t("Cancel")}</button>
        <button class="btn btn-primary" type="submit">${t("Combine")}</button>
      </footer>
    </form>`;
  const form = back.querySelector("form")!;
  const title = back.querySelector<HTMLInputElement>(".combine-title")!;
  const sum = back.querySelector("output")!;
  const submit = back.querySelector<HTMLButtonElement>("[type=submit]")!;
  let ownTitle = false;

  // in the order they're listed, not ticked
  const chosen = (): OwnCollection[] => ownCollections().filter((c) => picked.has(c.id));
  const update = () => {
    const from = chosen();
    const maps = new Set(from.flatMap((c) => [...collectionMaps(c)]));
    const twice = from.reduce((n, c) => n + collectionMaps(c).size, 0) - maps.size;
    sum.textContent = from.length < 2 ? t("Tick at least two") : [tn(maps.size, "{n} difficulty", "{n} difficulties"), ...(twice ? [t("{n} in more than one", { n: num(twice) })] : [])].join(" · ");
    if (!ownTitle) title.value = [...from.map((c) => c.name).join(" + ")].slice(0, 100).join("");
    submit.disabled = from.length < 2 || !title.value.trim();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    closeAnimated(back);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  dropBrokenCovers(back);
  form.addEventListener("change", (e) => {
    const box = e.target as HTMLInputElement;
    if (box.type !== "checkbox") return;
    if (box.checked) picked.add(box.value);
    else picked.delete(box.value);
    update();
  });
  title.addEventListener("input", () => {
    ownTitle = !!title.value;
    submit.disabled = chosen().length < 2 || !title.value.trim();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    const from = chosen();
    if (from.length < 2) return void toast(t("Tick at least two"));
    close();
    void combineCollections(from, title.value.trim()).then(made);
  });
  back.querySelector("footer .btn-ghost")!.addEventListener("click", close);
  back.addEventListener("pointerdown", (e) => e.target === back && close());
  document.addEventListener("keydown", onKey, true);
  document.body.append(back);
  update();
  back.querySelector<HTMLElement>("input:not(:checked)")?.focus();
}
