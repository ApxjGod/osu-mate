/* collection-dock.ts: while maps are dragged, the player's collections come in from the side to
 * drop them on. */
import { addToCollection, collectionMaps, DRAG_TYPE, isSmart, ownCollections } from "../lib/collections";
import { esc, num } from "../lib/format";
import { mapIndexOf } from "../lib/history";
import { t, tn } from "../lib/i18n";
import { coverFan, dropBrokenCovers } from "../ui/cover-fan";
import { closeAnimated } from "../ui/controls";
import { icon } from "../ui/icons";
import { newCollection } from "./collection-menu";

let dock: HTMLElement | null = null;

function show(maps: number[], left: boolean): void {
  hide();
  const el = (dock = document.createElement("aside"));
  el.className = left ? "dock left" : "dock";
  const tiles = ownCollections().filter((c) => !isSmart(c)).map((c) => {
    const inside = collectionMaps(c);
    const missing = maps.filter((i) => !inside.has(i)).length;
    return `<div class="dock-tile${missing ? "" : " full"}" data-id="${esc(c.id)}">${coverFan(inside)}
      <b>${esc(c.name)}</b><small class="num">${missing ? num(inside.size) : t("already in it")}</small></div>`;
  });
  el.innerHTML = `<h2>${tn(maps.length, "Drop {n} difficulty into", "Drop {n} difficulties into")}</h2>
    <div class="dock-tiles"><div class="dock-tile dock-new" data-id=""><span class="fan fan-0">${icon("plus")}</span><b>${t("New collection")}</b></div>${tiles.join("")}</div>`;
  el.querySelectorAll<HTMLElement>(".dock-tile").forEach((tile, i) => tile.style.setProperty("--i", String(Math.min(i, 14))));
  dropBrokenCovers(el);

  let over: HTMLElement | null = null;
  const aim = (tile: HTMLElement | null) => {
    if (tile === over) return;
    over?.classList.remove("over");
    tile?.classList.add("over");
    over = tile;
  };
  const tileAt = (e: DragEvent) => (e.target as Element).closest<HTMLElement>(".dock-tile:not(.full)");
  el.addEventListener("dragover", (e) => {
    aim(tileAt(e));
    if (!over) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
  });
  el.addEventListener("dragleave", (e) => !el.contains(e.relatedTarget as Node | null) && aim(null));
  el.addEventListener("drop", (e) => {
    const tile = tileAt(e);
    if (!tile) return;
    e.preventDefault();
    tile.classList.add("caught");
    void (tile.dataset.id ? addToCollection(tile.dataset.id, maps) : newCollection(maps));
    hide(tile.dataset.id ? 260 : 0);
  });
  document.body.append(el);
}

function hide(after = 0): void {
  const el = dock;
  dock = null;
  if (el) setTimeout(() => closeAnimated(el), after);
}

/** The maps a drag carries; only readable while it starts. */
function carried(e: DragEvent): number[] {
  const text = e.dataTransfer?.getData(DRAG_TYPE);
  return text ? (JSON.parse(text) as string[]).map(mapIndexOf).filter((i) => i !== undefined) : [];
}

export function initCollectionDock(): void {
  document.addEventListener("dragstart", (e) => {
    const maps = carried(e);
    // the page may not change until the browser has its picture of what's dragged
    // on the side the drag didn't start on: it must not come up right under the pointer
    const left = e.clientX > window.innerWidth / 2;
    if (maps.length) setTimeout(() => show(maps, left));
  });
  document.addEventListener("dragend", () => hide());
  // a dragged card that was scrolled away and removed never says it's over
  document.addEventListener("pointermove", () => dock && hide(), { passive: true });
}
