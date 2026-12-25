/* cover-fan.ts: a collection's picture, up to three of its covers held like a hand of cards. */
import { thumbUrl } from "../lib/api";
import { store } from "../lib/store";
import { icon } from "./icons";

export function coverFan(maps: Iterable<number>, size = 160): string {
  const snap = store.snap;
  const covers = new Set<string>();
  const sets = new Set<number>();
  for (const i of snap ? maps : []) {
    const map = snap!.maps[i];
    if (sets.has(map.set)) continue;
    sets.add(map.set);
    const cover = map.bg ?? snap!.sets[map.set].bg;
    if (cover) covers.add(cover);
    if (covers.size === 3) break;
  }
  if (!covers.size) return `<span class="fan fan-0">${icon("collection")}</span>`;
  const cards = [...covers].map((cover, i) => `<img style="--card:${i}" src="${thumbUrl(cover, size)}" alt="" loading="lazy" decoding="async" draggable="false">`);
  return `<span class="fan fan-${covers.size}">${cards.join("")}</span>`;
}

/** Covers that can't be loaded leave the hand. */
export const dropBrokenCovers = (host: HTMLElement): void =>
  host.addEventListener("error", (e) => {
    if (e.target instanceof HTMLImageElement && e.target.closest(".fan")) e.target.remove();
  }, true);
