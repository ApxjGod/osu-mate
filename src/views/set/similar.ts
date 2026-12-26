/* similar.ts: the maps most like a difficulty, on osu! or in the library, the closest first (lib/similar.ts has how
 * that's found), and what's different about each. */
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import { differences, type Similar, similarTo } from "../../lib/similar";
import { events, store } from "../../lib/store";
import type { MapRow } from "../../lib/types";
import { webEvents, webMaps } from "../../lib/web-maps";
import { isWeb } from "../../lib/web-rows";
import { ghostCards } from "../../ui/cards";
import { suggestCard, wireMapCards } from "../../ui/map-list";
import { mineChip } from "../../ui/mine-chip";

const MOST = 18;

export class SimilarMaps {
  readonly el = document.createElement("div");
  private readonly offs: (() => void)[];

  constructor(private readonly index: number) {
    this.el.className = "similar";
    this.draw();
    this.offs = [wireMapCards(this.el), events.on("prefs", (changed) => "onlyMine" in changed && this.draw()), webEvents.on("rows", () => this.draw())];
  }

  destroy(): void {
    for (const off of this.offs) off();
    this.el.remove();
  }

  private draw(): void {
    const { maps, sets } = store.snap!;
    const map = maps[this.index];
    const { source, rows } = webMaps(map.mode);
    const mine = source === "mine";
    const head = `<header><p class="chart-note">${t("Alike in {what}.", { what: comparedBy(map.mode, mine) })}</p>${mineChip()}</header>`;
    if (source === "loading") {
      this.el.innerHTML = `${head}<div class="map-cards">${ghostCards(6)}</div>`;
      return;
    }
    const all: readonly MapRow[] = mine ? maps : rows;
    // osu! doesn't say what's in a chart, so that can't be compared with its maps
    const like: MapRow = mine ? map : { ...map, objects: 0, holds: 0, shares: undefined };
    const found = similarTo(like, all as MapRow[], {
      limit: MOST, excludeSet: mine ? map.set : -(sets[map.set].onlineId ?? 0),
      // a song with a difficulty of the same name is the same chart, uploaded again
      same: (one) => `${isWeb(one) ? one.web.title : sets[one.set]?.title}\n${one.version}`.toLowerCase(),
    });
    const card = (one: Similar): string => {
      const apart = differences(like, all[one.mapIdx], one);
      return `<div>${suggestCard(all[one.mapIdx], { end: t("{pct}% alike", { pct: Math.round(one.score * 100) }) })}<p>${esc(apart.length ? apart.join(", ") : t("much the same"))}</p></div>`;
    };
    const none = !mine ? t("Nothing on osu! is much like this one.") : map.mode === 3 ? t("Nothing in your library is much like this one in {keys}K.", { keys: Math.round(map.cs) }) : t("Nothing in your library is much like this one.");
    this.el.innerHTML = head + (found.length ? `<div class="map-cards">${found.map(card).join("")}</div>` : `<p class="chart-note">${none}</p>`);
  }
}

function comparedBy(mode: number, mine: boolean): string {
  if (mode === 0) return t("star rating, BPM, approach rate and circle size");
  if (mode === 2) return t("star rating, BPM, approach rate and fruit size");
  if (!mine) return t("star rating, BPM and length");
  return mode === 1 ? t("star rating, BPM and density") : t("pattern mix, star rating, density and long notes");
}
