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
import { openDialog, openMenu, uiPrompt, type MenuEntry } from "../ui/controls";
import { coverFan, dropBrokenCovers } from "../ui/cover-fan";
import { checkCollector, collectorOf, copyCollectionCode } from "./shared-collection";

type Anchor = Element | { x: number; y: number };

/** Ask for a name, then do something with it; null when it was cancelled or didn't work. */
async function named(title: string, value: string, confirmLabel: string, use: (name: string) => Promise<string | null>, about = ""): Promise<string | null> {
  const name = await uiPrompt(about, { title, value, confirmLabel, placeholder: t("Name") });
  return name ? use(name) : null;
}

export const newCollection = (maps: number[] = []): Promise<string | null> =>
  named(t("New collection"), "", t("Make"), (name) => createCollection(name, maps), maps.length ? tn(maps.length, "{n} difficulty is in it.", "{n} difficulties are in it.") : "");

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
  const all = ownCollections();
  const rows = all.map((collection, i) => {
    const maps = collectionMaps(collection);
    return `
      <label class="combine-row" style="--i:${Math.min(i, 12)}">
        <input type="checkbox"${ticked.includes(collection.id) ? " checked" : ""}>
        ${coverFan(maps)}<span class="combine-name">${esc(collection.name)}</span><span class="combine-count num">${num(maps.size)}</span>
      </label>`;
  });
  const { body, panel, yes, close } = openDialog({
    title: t("Combine collections"),
    name: "combine",
    html: `
      <p>${t("Tick the ones to put together. They stay as they are.")}</p>
      <div class="combine-list">${rows.join("")}</div>
      <input class="combine-title" type="text" maxlength="100" spellcheck="false" autocomplete="off" placeholder="${t("Name")}" aria-label="${t("Name")}">`,
    more: `<output class="combine-sum" aria-live="polite"></output>`,
    yes: { label: t("Combine"), run: () => void combine() },
  });
  const boxes = [...body.querySelectorAll<HTMLInputElement>("[type=checkbox]")];
  const title = body.querySelector<HTMLInputElement>(".combine-title")!;
  const sum = panel.querySelector("output")!;
  /** as long as it isn't typed, the name is made of the others */
  let typed = false;

  const chosen = (): OwnCollection[] => all.filter((_, i) => boxes[i].checked);
  function show(): void {
    const parts = chosen();
    const maps = parts.flatMap((part) => [...collectionMaps(part)]);
    const different = new Set(maps).size;
    const twice = maps.length - different;
    if (!typed) title.value = [...parts.map(({ name }) => name).join(" + ")].slice(0, 100).join("");
    const counted = tn(different, "{n} difficulty", "{n} difficulties");
    sum.textContent = parts.length < 2 ? t("Tick at least two") : twice ? `${counted} · ${t("{n} in more than one", { n: num(twice) })}` : counted;
    yes!.disabled = parts.length < 2 || !title.value.trim();
  }
  async function combine(): Promise<void> {
    const [parts, name] = [chosen(), title.value.trim()];
    close();
    made(await combineCollections(parts, name));
  }
  title.addEventListener("input", () => (typed = title.value !== ""));
  panel.addEventListener("input", show);
  dropBrokenCovers(body);
  show();
  boxes.find((box) => !box.checked)?.focus();
}
