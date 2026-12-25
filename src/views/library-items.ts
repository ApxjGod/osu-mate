/* library-items.ts: how the library draws a set (a cover, a tile of the wall, a row) and a
 * difficulty under its set. */
import { thumbUrl } from "../lib/api";
import { shortDan } from "../lib/dan";
import { bpm, date, displayArtist, displayTitle, duration, esc, fixed, holdRatio, keysOrMode, mapPatternText, num, pct, rankInfo, relativeTime, srChip, srColor, stars } from "../lib/format";
import { t, tn } from "../lib/i18n";
import type { SetResult, SetSort } from "../lib/search";
import { store } from "../lib/store";
import type { BestScore, LibraryLayout, MapRow, SetRow } from "../lib/types";
import { cardDiffs, keysText } from "../ui/cards";
import { icon } from "../ui/icons";

const none = `<span class="t-none">–</span>`;
const playButton = (cls: string): string => `<button class="${cls}" type="button" tabindex="-1" aria-label="${t("Play")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>`;
const tick = (): string => `<button class="lib-tick" type="button" tabindex="-1" aria-label="${t("Select")}">${icon("check")}</button>`;
const cover = (key: string | undefined, width: number): string => (key ? `<img src="${thumbUrl(key, width)}" alt="" loading="lazy" decoding="async" draggable="false">` : "");

function gradeText(best: BestScore | undefined): string {
  if (!best) return none;
  const { color, label } = rankInfo(best.rank);
  return `<span class="grade" style="--c:${color}">${label}</span>`;
}

const between = (values: number[], say: (n: number) => string): string => {
  const [low, high] = [say(Math.min(...values)), say(Math.max(...values))];
  return low === high ? low : `${low}–${high}`;
};

function coverCard(set: SetRow, maps: MapRow[], width: number): string {
  return `<div class="card-art${set.bg ? "" : " img-missing"}">${cover(set.bg, width > 300 ? 720 : 360)}<span class="img-badge card-badge">${esc(keysText(maps))}</span>${tick()}${playButton("card-play")}</div>
    <div class="card-title">${esc(displayTitle(set, store.prefs.unicode))}</div>
    <div class="card-sub">${esc(displayArtist(set, store.prefs.unicode))}</div>
    ${cardDiffs(maps.map((m) => m.sr))}`;
}

function wallTile(set: SetRow, maps: MapRow[]): string {
  return `${cover(set.bg, 360)}${tick()}${playButton("card-play")}
    <div class="tile-text"><b>${esc(displayTitle(set, store.prefs.unicode))}</b><span>${esc(displayArtist(set, store.prefs.unicode))}</span><span class="num">${between(maps.map((m) => m.sr), stars)}★ · ${esc(keysText(maps))}</span></div>`;
}

/** Its difficulties as dots along a line from 0 to 10 stars. */
const starLine = (maps: MapRow[]): string =>
  `<span class="star-line">${maps.map((m) => `<i style="--at:${Math.min(1, m.sr / 10).toFixed(3)};--c:${srColor(m.sr)}"${m.sr >= 7.7 ? ` class="deep"` : ""}></i>`).join("")}</span>`;

/** The date column shows the date that's sorted by. */
export const dateColumn = (sort: SetSort): "added" | "ranked" | "played" => (sort === "ranked" || sort === "played" ? sort : "added");

function dateText(set: SetRow, maps: MapRow[], sort: SetSort): string {
  const by = dateColumn(sort);
  if (by === "ranked") return set.ranked ? date(set.ranked) : none;
  const at = by === "played" ? Math.max(...maps.map((m) => m.played ?? 0)) : set.added;
  return at ? relativeTime(at) : none;
}

function setRow(set: SetRow, maps: MapRow[], shown: number, sort: SetSort): string {
  const best = maps.map((m) => m.best).filter((b) => !!b).sort((a, b) => b.rank - a.rank || b.acc - a.acc)[0];
  const count = maps.length < shown ? t("{n} of {all}", { n: maps.length, all: shown }) : tn(maps.length, "{n} diff", "{n} diffs");
  return `<div class="row-cover${set.bg ? "" : " img-missing"}">${cover(set.bg, 360)}</div>
    <div class="row-art">${playButton("t-play")}${tick()}</div>
    <div class="row-name"><b>${esc(displayTitle(set, store.prefs.unicode))}</b><span>${esc(displayArtist(set, store.prefs.unicode))}</span></div>
    <div class="row-mapper">${esc(set.creator)}</div>
    <div class="row-diffs">${starLine(maps)}<span class="num">${count} · ${esc(keysText(maps))}</span></div>
    <div class="row-stars">${srChip(Math.max(...maps.map((m) => m.sr)))}</div>
    <div class="row-bpm num">${between(maps.map((m) => m.bpm), (n) => bpm(Math.round(n)))}</div>
    <div class="row-length num">${duration(Math.max(...maps.map((m) => m.length)))}</div>
    <div class="row-date">${dateText(set, maps, sort)}</div>
    <div class="row-best">${gradeText(best)}</div>
    <button class="icon-btn sm row-open" type="button" tabindex="-1" data-open data-tip="${t("Open set")}" aria-label="${t("Open set")}">${icon("arrow-right")}</button>`;
}

/** [what it's called, its value], for the row of a difficulty */
function facts(m: MapRow): [string, string][] {
  const held = [t("Sliders"), t("Rolls"), t("Sliders"), t("Holds")][m.mode] ?? t("Holds");
  return [
    ["OD", fixed(m.od, 1)],
    ["HP", fixed(m.hp, 1)],
    [m.mode === 3 ? t("notes") : t("objects"), num(m.objects)],
    [held, `${Math.round(holdRatio(m) * 100)}%`],
    ...(m.peak === undefined ? [] : [[t("peak"), fixed(m.peak, 1)] as [string, string]]),
  ];
}

function mapRow(m: MapRow): string {
  const about = [m.dan ? shortDan(m.dan, holdRatio(m)) : "", mapPatternText(m)].filter(Boolean).join(" · ");
  return `<div class="sub-in">
    <span class="sub-keys">${esc(keysOrMode(m))}</span>${srChip(m.sr)}
    <span class="sub-name"><b>${esc(m.version)}</b>${about ? `<span>${esc(about)}</span>` : ""}</span>
    <span class="sub-facts num">${facts(m).map(([name, value]) => `<span><i>${name}</i>${value}</span>`).join("")}</span>
    <span class="sub-best num">${m.best ? `${gradeText(m.best)}${pct(m.best.acc)}` : `<span class="t-none">${t("not played")}</span>`}</span>
    ${icon("arrow-right", "sub-go")}</div>`;
}

/** One thing in the library's list: a set, or a difficulty while its set is unfolded. */
export interface Item {
  result: SetResult;
  /** a difficulty: which, and its place among the set's */
  map?: number;
  nth: number;
}

export interface ItemLook {
  layout: LibraryLayout;
  sort: SetSort;
  /** px, of a cover */
  width: number;
  showHidden: boolean;
  unfolded: boolean;
}

export function itemElement({ result, map, nth }: Item, look: ItemLook): HTMLElement {
  const snap = store.snap!;
  const set = snap.sets[result.set];
  const maps = result.maps.map((i) => snap.maps[i]);
  const el = document.createElement("div");
  el.dataset.set = String(result.set);
  el.tabIndex = 0;
  el.draggable = true;
  el.setAttribute("role", "button");
  if (map !== undefined) {
    el.className = `lib-item sub-row${nth === maps.length - 1 ? " last" : ""}`;
    el.dataset.map = String(map);
    el.style.setProperty("--nth", String(Math.min(nth, 10)));
    el.innerHTML = mapRow(snap.maps[map]);
  } else if (look.layout === "list") {
    el.className = "lib-item set-row";
    el.setAttribute("aria-expanded", String(look.unfolded));
    el.innerHTML = setRow(set, maps, set.maps.filter((i) => look.showHidden || !snap.maps[i].hidden).length, look.sort);
  } else if (look.layout === "wall") {
    el.className = `lib-item tile${set.bg ? "" : " img-missing"}`;
    el.setAttribute("aria-label", displayTitle(set, store.prefs.unicode));
    el.innerHTML = wallTile(set, maps);
  } else {
    el.className = "lib-item card";
    el.innerHTML = coverCard(set, maps, look.width);
  }
  return el;
}
