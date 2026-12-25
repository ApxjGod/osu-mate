/* map-list.ts — single difficulties of the library as the library's cards, for pages that suggest
 * or list them; one listener does what a card does everywhere (open, play, its menu). */
import { thumbUrl } from "../lib/api";
import { displayArtist, displayTitle, esc, stars } from "../lib/format";
import { mapIndexOf } from "../lib/history";
import { t } from "../lib/i18n";
import { events, store } from "../lib/store";
import type { MapRow } from "../lib/types";
import { player } from "../player";
import { openSet, setMenu } from "../views/actions";
import { cardDiffs, onlineCard, previewButton, wireCovers } from "./cards";
import { icon } from "./icons";
import { openMenu, toast } from "./controls";
import { playPreview, previewEvents, syncPreviews } from "./preview";
import { isLater, toggleLater } from "../lib/kept";
import { go } from "../lib/router";
import { ownedMap } from "../lib/web-maps";
import { isWeb, type WebMap } from "../lib/web-rows";
import { openImport } from "../views/import";
import { openUrl } from "@tauri-apps/plugin-opener";

/** A difficulty's card: its version under the artist, `end` where the stars would be. */
export function mapCard(m: MapRow, opts: { end?: string; badge?: string; cls?: string; over?: string } = {}): string {
  const snap = store.snap!;
  const set = snap.sets[m.set];
  const unicode = store.prefs.unicode;
  const bg = m.bg ?? set.bg;
  return `
    <div class="card map-card${opts.cls ? ` ${opts.cls}` : ""}" data-lib-map="${esc(m.id)}" role="button" tabindex="0">
      <div class="card-art${bg ? "" : " img-missing"}">
        ${bg ? `<img src="${thumbUrl(bg, 360)}" alt="" loading="lazy" decoding="async" />` : ""}
        <span class="img-badge card-badge num">${opts.badge ?? `${stars(m.sr)}★`}</span>
        <button class="card-play" type="button" aria-label="${t("Play")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>${opts.over ?? ""}
      </div>
      <div class="card-title">${esc(displayTitle(set, unicode))}</div>
      <div class="card-sub">${esc(displayArtist(set, unicode))} · ${esc(m.version)}</div>
      ${cardDiffs([m.sr], opts.end)}
    </div>`;
}

/** osu!'s maps on a card somewhere, by difficulty id */
const shownWeb = new Map<number, WebMap>();

/** A suggested map's card: the library's own when it's there, else osu!'s with a way to add it. */
export function suggestCard(m: MapRow, opts: { end?: string; cls?: string } = {}): string {
  if (!isWeb(m)) return mapCard(m, opts);
  const w = m.web;
  const mine = ownedMap(w.beatmap);
  if (mine !== undefined) return mapCard(store.snap!.maps[mine], opts);
  shownWeb.set(w.beatmap, w);
  return onlineCard({
    set: w.set,
    title: w.title,
    artist: `${w.artist} · ${w.version}`,
    badge: `<span class="img-badge card-badge num">${stars(w.sr)}★</span>`,
    diffs: cardDiffs([w.sr], opts.end),
    attrs: `data-web-row="${w.beatmap}" data-set="${w.set}"`,
    cls: `map-card${opts.cls ? ` ${opts.cls}` : ""}`,
    over: `<div class="card-act"><button class="btn btn-sm" type="button" data-add-web="${w.set}">${icon("download")}<span>${t("Add")}</span></button></div>${previewButton()}`,
  });
}

/** The page of a set that isn't in the library. */
export function openWeb(w: WebMap): void {
  go({ name: "online-set", map: w.beatmap, set: {
    id: w.set, title: w.title, artist: w.artist, creator: "", status: 1, plays: 0, favourites: 0, video: false,
    maps: [{ id: w.beatmap, mode: w.mode, version: w.version, sr: w.sr, cs: w.cs, ar: w.ar, od: w.od, bpm: w.bpm, length: w.length / 1000, circles: 0, sliders: 0, matches: true }],
  } });
}

export function syncMapCards(el: ParentNode): void {
  const now = player.now?.set;
  el.querySelectorAll<HTMLElement>("[data-lib-map]").forEach((c) => {
    const i = mapIndexOf(c.dataset.libMap);
    const on = i !== undefined && store.snap!.maps[i].set === now;
    c.classList.toggle("playing", on);
    c.classList.toggle("paused", on && !player.playing);
  });
}

/** Makes the cards in `el` work; returns what undoes it. */
export function wireMapCards(el: HTMLElement): () => void {
  wireCovers(el);
  const at = (e: Event) => {
    const card = (e.target as Element).closest<HTMLElement>("[data-lib-map]");
    const map = mapIndexOf(card?.dataset.libMap);
    return card && map !== undefined ? { card, map, set: store.snap!.maps[map].set } : null;
  };
  const webAt = (e: Event) => shownWeb.get(+((e.target as Element).closest<HTMLElement>("[data-web-row]")?.dataset.webRow ?? 0));
  el.addEventListener("click", (e) => {
    const w = webAt(e);
    if (w) {
      const on = e.target as Element;
      if (on.closest("[data-add-web]")) return void openImport(`https://osu.ppy.sh/beatmapsets/${w.set}`);
      if (on.closest(".br-play")) return playPreview({ id: w.set, map: w.beatmap });
      return openWeb(w);
    }
    const c = at(e);
    if (!c || (e.target as Element).closest(".card-act")) return;
    if ((e.target as Element).closest(".card-play")) {
      if (player.now?.set === c.set) return player.toggle();
      const queue = [...(c.card.parentElement?.querySelectorAll<HTMLElement>("[data-lib-map]") ?? [])].flatMap((x) => mapIndexOf(x.dataset.libMap) ?? []);
      return player.playSet(c.set, c.map, queue.map((i) => store.snap!.maps[i].set));
    }
    openSet(c.set, c.map);
  });
  el.addEventListener("contextmenu", (e) => {
    const w = webAt(e);
    if (w) {
      e.preventDefault();
      const later = { set: w.set, beatmap: w.beatmap, title: w.title, artist: w.artist, version: w.version, sr: w.sr, mode: w.mode };
      return void openMenu({ x: e.clientX, y: e.clientY }, [
        { label: t("Play later"), icon: "clock", checked: isLater(later), action: () => void toast(toggleLater(later) ? t("On your play-later list") : t("Off your play-later list")) },
        { label: t("View on osu! website"), icon: "external", action: () => void openUrl(`https://osu.ppy.sh/beatmaps/${w.beatmap}`) },
      ], { minWidth: 220 });
    }
    const c = at(e);
    if (!c) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY }, c.set, c.map, { onSearch: (q) => events.emit("search", q) });
  });
  el.addEventListener("keydown", (e) => {
    if (!(e.target as HTMLElement).matches?.("[data-lib-map], [data-web-row]") || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    (e.target as HTMLElement).click();
  });
  const sync = () => syncMapCards(el);
  const previews = () => syncPreviews(el);
  previewEvents.add(previews);
  const offs = [player.bus.on("track", sync), player.bus.on("state", sync), () => previewEvents.delete(previews)];
  return () => offs.forEach((off) => off());
}
