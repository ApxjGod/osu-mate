/* rows.ts: a list of maps with some numbers beside each: plays that show a skill, or maps to practise it on. */
import { osuCoverUrl, thumbUrl } from "../../lib/api";
import { displayTitle, esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import type { MapRow } from "../../lib/types";
import { ownedMap } from "../../lib/web-maps";
import { icon } from "../../ui/icons";

export interface Row {
  /** its cover's address */
  cover: string;
  title: string;
  /** under the title; HTML */
  about: string;
  /** beside it; HTML */
  cells: { kind: "mods" | "dim" | "strong" | "good"; text: string; tip?: string }[];
  /** where a click goes: a difficulty of the library, or a set at osu! that can be added */
  map?: number;
  set?: number;
  /** more to find it by, and buttons at the end; HTML */
  attrs?: string;
  end?: string;
  odd?: boolean;
}

export function rowHtml({ cover, title, about, cells, map, set, attrs = "", end = "", odd }: Row): string {
  const where = map !== undefined ? `data-map="${map}"` : set ? `data-add="${set}" data-tip="${t("Not in your library: add it")}"` : "";
  const preview = set ? `<button class="skill-listen" type="button" data-do="listen" data-listen="${set}" aria-label="${t("Play the preview")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>` : "";
  return `
    <div class="skill-row${odd ? " odd" : ""}" ${where ? `${where} role="button" tabindex="0"` : ""} ${attrs}>
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">` : ""}${preview}</span>
      <span class="skill-song"><b>${esc(title)}</b><span>${about}</span></span>
      <span class="skill-cells num">${cells.map(({ kind, text, tip }) => `<span class="${kind}"${tip ? ` data-tip="${esc(tip)}"` : ""}>${text}</span>`).join("")}${end}</span>
    </div>`;
}
export const rowsHtml = (rows: Row[]): string => `<div class="skill-rows" style="--cells:${Math.max(1, ...rows.map(({ cells, end }) => cells.length + (end ? 1 : 0)))}">${rows.map(rowHtml).join("")}</div>`;

type Where = Pick<Row, "cover" | "title" | "map" | "set">;
/** One of the library's difficulties. */
export function ownMap(map: MapRow, place: number): Where {
  const set = store.snap!.sets[map.set];
  const picture = map.bg ?? set.bg;
  return { cover: picture ? thumbUrl(picture, 160) : "", title: displayTitle(set, store.prefs.unicode), map: place, set: set.onlineId || undefined };
}
/** One that osu! has. It may be in the library too. */
export function osuMap(map: { beatmapId: number; setId?: number; title: string; titleUnicode?: string }): Where {
  const { setId, title, titleUnicode } = map;
  return { cover: setId ? osuCoverUrl(setId) : "", title: (store.prefs.unicode && titleUnicode) || title, map: ownedMap(map.beatmapId), set: setId };
}
