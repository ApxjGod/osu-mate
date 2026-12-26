/* shelves.ts: the rows of sets on Home: which sets are in one, and how it looks. */
import { thumbUrl } from "../../lib/api";
import { collectionMaps, ownCollections } from "../../lib/collections";
import { displayArtist, displayTitle, esc, relativeTime } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { store } from "../../lib/store";
import { onlyMine, webMaps } from "../../lib/web-maps";
import { type WebMap, webRow } from "../../lib/web-rows";
import { coachMode } from "../../lib/coach";
import { cardDiffs, ghostCards } from "../../ui/cards";
import { icon } from "../../ui/icons";
import { suggestCard } from "../../ui/map-list";
import { mineChip } from "../../ui/mine-chip";

const LONG = 24;
const MONTH = 30 * 86_400_000;

export interface Shelf {
  sets: number[];
  /** the last line of its cards */
  about?: (set: number) => string;
}
export type ShelfName = "played" | "added" | "most" | "again";

/** The sets there are for the ruleset that's picked, each with when and how often it was played. */
export class Played {
  readonly sets: number[];
  private readonly known = new Map<number, { last: number; times: number }>();

  constructor() {
    const { sets, maps } = store.snap!;
    const { mode } = store.prefs;
    this.sets = [...sets.keys()].filter((i) => sets[i].maps.some((map) => mode < 0 || maps[map].mode === mode));
    for (const i of this.sets) {
      const own = sets[i].maps.map((map) => maps[map]);
      this.known.set(i, { last: Math.max(...own.map(({ played }) => played ?? 0)), times: own.reduce((sum, { best }) => sum + (best?.plays ?? 0), 0) });
    }
  }
  last = (set: number): number => this.known.get(set)?.last ?? 0;
  times = (set: number): number => this.known.get(set)?.times ?? 0;
  added = (set: number): number => store.snap!.sets[set].added ?? 0;

  private most(of: (set: number) => number, which: (set: number) => boolean): number[] {
    return this.sets.filter(which).sort((a, b) => of(b) - of(a)).slice(0, LONG);
  }
  shelf(name: ShelfName): Shelf {
    const when = (of: (set: number) => number) => (set: number): string => (of(set) ? relativeTime(of(set)) : "");
    const often = (set: number): boolean => this.times(set) > 1;
    switch (name) {
      case "played": return { sets: this.most(this.last, (set) => this.last(set) > 0), about: when(this.last) };
      case "added": return { sets: this.most(this.added, () => true), about: when(this.added) };
      case "most": return { sets: this.most(this.times, often), about: (set) => tn(this.times(set), "{n} play", "{n} plays") };
      case "again": return { sets: this.most(this.times, (set) => often(set) && this.last(set) > 0 && this.last(set) < Date.now() - MONTH), about: when(this.last) };
    }
  }
}

/** Some of them, each once, by chance. */
function some<T>(from: readonly T[], count: number, has: (one: T) => unknown): T[] {
  const taken = new Map<unknown, T>();
  for (let tries = count * 20; tries && from.length && taken.size < count; tries--) {
    const one = from[Math.floor(Math.random() * from.length)];
    if (!taken.has(has(one))) taken.set(has(one), one);
  }
  return [...taken.values()];
}

/** What to play by chance: from all of osu!, or the library. It stays until new ones are asked for. */
export class Picks {
  private static readonly KEPT = "osumate-web-picks";
  private web: WebMap[] = Picks.kept();
  /** ids, as a set's number is another one after a scan */
  private own: string[] = [];

  private static kept(): WebMap[] {
    try {
      const list = JSON.parse(localStorage.getItem(Picks.KEPT) ?? "[]") as WebMap[];
      return list.filter((map) => map?.set && map.beatmap && map.title);
    } catch {
      return [];
    }
  }

  forget(): void {
    this.web = [];
    this.own = [];
  }

  /** Sets of the library that can be seen and heard. */
  sets(from: number[]): number[] {
    const { sets, maps } = store.snap!;
    const at = new Map(from.map((i) => [sets[i].id, i]));
    const known = this.own.flatMap((id) => at.get(id) ?? []);
    if (known.length < LONG) {
      const good = from.filter((i) => !known.includes(i) && sets[i].bg && (sets[i].audio || sets[i].maps.some((map) => maps[map].audio)));
      known.push(...some(good, LONG - known.length, (i) => i));
    }
    this.own = known.map((i) => sets[i].id);
    return known;
  }

  html(from: number[]): string {
    const mode = store.prefs.mode < 0 ? coachMode() : store.prefs.mode;
    const { source, rows } = webMaps(mode);
    if (source !== "web" && source !== "loading") return this.sets(from).map((set) => setCard(set)).join("");
    let maps = this.web.filter((map) => map.mode === mode);
    if (rows.length && maps.length < LONG) {
      // only of the half that's played more: the rest is seldom a good first pick
      const known = rows.map(({ web }) => web).sort((a, b) => b.plays - a.plays).slice(0, Math.ceil(rows.length / 2));
      maps = this.web = some(known, LONG, ({ set }) => set);
      try {
        localStorage.setItem(Picks.KEPT, JSON.stringify(maps));
      } catch { /* then there are others next time */ }
    }
    return maps.length ? maps.map((map) => suggestCard(webRow(map), { cls: "on-shelf" })).join("") : ghostCards(6);
  }
}

export function setCard(i: number, about = ""): string {
  const { sets, maps } = store.snap!;
  const { unicode } = store.prefs;
  const set = sets[i];
  const stars = set.maps.map((map) => maps[map].sr).sort((a, b) => a - b);
  return `
    <div class="card on-shelf" data-set="${i}" role="button" tabindex="0">
      <div class="card-art${set.bg ? "" : " img-missing"}">${set.bg ? `<img src="${thumbUrl(set.bg, 360)}" alt="" loading="lazy" decoding="async">` : ""}
        <button class="card-play" type="button" aria-label="${t("Play")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button></div>
      <div class="card-title">${esc(displayTitle(set, unicode))}</div>
      <div class="card-sub">${esc(displayArtist(set, unicode))}</div>
      ${cardDiffs(stars, about ? esc(about) : undefined)}
    </div>`;
}

export function shelfHtml(name: ShelfName | "picks", title: string, cards: string): string {
  if (!cards && (name !== "picks" || onlyMine())) return "";
  const arrow = (by: number, label: string, art: "chevron-left" | "chevron-right"): string => `<button type="button" data-by="${by}" aria-label="${label}">${icon(art)}</button>`;
  const more = name === "picks" ? `${mineChip()}<button type="button" data-do="shuffle" data-tip="${t("New picks")}" aria-label="${t("New picks")}">${icon("shuffle")}</button>` : "";
  return `
    <section class="section shelf" data-shelf="${name}">
      <header><h2 class="section-title">${esc(title)}</h2><div class="arrows">${more}${arrow(-1, t("Scroll left"), "chevron-left")}${arrow(1, t("Scroll right"), "chevron-right")}</div></header>
      <div class="shelf-track">${cards}</div>
    </section>`;
}

/** The first few collections, each with the covers of what's in it. */
export function collectionsHtml(): string {
  const { maps, sets, collections } = store.snap!;
  const all = [...ownCollections().map((one) => ({ ...one, has: [...collectionMaps(one)] })), ...collections.map((one) => ({ ...one, has: one.maps }))].filter(({ has }) => has.length).slice(0, 4);
  const card = ({ id, name, has }: (typeof all)[number]): string => {
    const covers = [...new Set(has.map((map) => maps[map]?.set))].flatMap((set) => sets[set]?.bg ?? []).slice(0, 4);
    return `
      <div class="card" data-collection="${esc(id)}" role="button" tabindex="0">
        <div class="card-art covers" data-covers="${covers.length}">${covers.map((cover) => `<img src="${thumbUrl(cover, 160)}" alt="" loading="lazy" decoding="async">`).join("") || icon("collection")}</div>
        <div class="card-title">${esc(name)}</div>
        <div class="card-sub num">${tn(has.length, "{n} difficulty", "{n} difficulties")}</div>
      </div>`;
  };
  return `<h2 class="section-title">${t("Collections")}</h2>${all.length ? `<div class="map-grid">${all.map(card).join("")}</div>` : `<div class="bt-hint">${t("The + in the sidebar makes one, and so does dragging sets there.")}</div>`}`;
}
