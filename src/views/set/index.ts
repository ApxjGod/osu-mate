/* index.ts: the page of a set in the library. One of its difficulties is always open beside the others (chart.ts). */
import { openUrl } from "@tauri-apps/plugin-opener";
import { osuGameUrl, osuSetUrl, thumbUrl } from "../../lib/api";
import { shortDan } from "../../lib/dan";
import { bpm, date, displayArtist, displayTitle, duration, esc, holdRatio, mapPatternText, modeLabel, pct, rankInfo, relativeTime, statusLabel } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { kept, keptEvents } from "../../lib/kept";
import { back, goSection } from "../../lib/router";
import { events, store } from "../../lib/store";
import type { MapRow, SetRow } from "../../lib/types";
import { player } from "../../player";
import { wireCovers } from "../../ui/cards";
import { claimContentArt } from "../../ui/content-art";
import { heroResult } from "../../ui/hero";
import { icon } from "../../ui/icons";
import { setMenu } from "../actions";
import { noteHtml } from "../note";
import { ChartPanel } from "./chart";
import { diffsHtml, factsHtml, markOpen, setPageHtml, settingsOf, walkDiffs } from "./parts";

const RANKED = [1, 2];
const LOVED = 4;
const search = (query: string): void => events.emit("search", query);

export class SetView {
  readonly el = document.createElement("section");
  private index = -1;
  /** the open difficulty by its id: places change when the library is read again */
  private open: string | null = null;
  private panel: ChartPanel | null = null;
  private readonly offs: (() => void)[];

  /** `asked`: the difficulty to open, `similar`: at the maps like it. */
  constructor(private readonly id: string, private asked?: string, private similar = false) {
    this.el.className = "view set-view";
    wireCovers(this.el);
    this.draw();
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    this.el.addEventListener("contextmenu", (event) => {
      const place = (event.target as Element).closest<HTMLElement>(".diff")?.dataset.map;
      if (!place) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY }, this.index, +place, { inSetPage: true, onSearch: search, onSimilar: () => this.show(+place, true) });
    });
    this.el.addEventListener("keydown", (event) => {
      walkDiffs(event);
      if (event.key === "Escape" && !event.defaultPrevented) back();
    });
    this.offs = [
      events.on("library", () => this.draw()),
      events.on("prefs", (changed) => "unicode" in changed && this.draw()),
      keptEvents.on("kept", (what) => what === "notes" && this.drawNotes()),
      player.bus.on("track", () => this.sync()),
      player.bus.on("state", () => this.sync()),
    ];
  }

  destroy(): void {
    this.panel?.destroy();
    for (const off of this.offs) off();
    claimContentArt(undefined);
    this.el.remove();
  }

  private get set(): SetRow | undefined {
    return store.snap?.sets[this.index];
  }

  private draw(): void {
    const { snap, prefs } = store;
    this.panel?.destroy();
    this.panel = null;
    this.index = snap?.sets.findIndex(({ id }) => id === this.id) ?? -1;
    const { set } = this;
    claimContentArt(set?.bg ? thumbUrl(set.bg, 640) : null);
    if (!snap || !set) {
      this.el.innerHTML = `<div class="empty-state">${icon("collection-duo")}<div class="empty-title">${t("This set is no longer in your library")}</div><button class="btn btn-sm" type="button" data-do="library">${t("Back to library")}</button></div>`;
      return;
    }
    const maps = set.maps.map((place) => snap.maps[place]);
    const speeds = maps.map((map) => map.bpm);
    const [slow, fast] = [Math.min(...speeds), Math.max(...speeds)].map(bpm);
    const plays = maps.reduce((sum, { best }) => sum + (best?.plays ?? 0), 0);
    const last = Math.max(0, ...maps.flatMap(({ played, best }) => [played ?? 0, best?.last ?? 0]));
    const about = [
      esc(displayArtist(set, prefs.unicode)), t("mapped by {mapper}", { mapper: `<b>${esc(set.creator || t("unknown"))}</b>` }),
      `<span class="num">${slow === fast ? slow : `${slow}–${fast}`} BPM</span>`, `<span class="num">${duration(Math.max(...maps.map(({ length }) => length)))}</span>`,
    ];
    const button = (action: string, art: Parameters<typeof icon>[0], label: string, tip = ""): string => `<button class="btn" type="button" data-do="${action}"${tip ? ` data-tip="${tip}"` : ""}>${icon(art)}<span>${label}</span></button>`;
    this.el.innerHTML = setPageHtml({
      cover: set.bg && thumbUrl(set.bg, 1280), back: true,
      label: `${esc(statusLabel(set.status))} · ${[...new Set(maps.map(({ mode }) => mode))].sort().map((mode) => esc(modeLabel(mode))).join(", ")}`,
      title: esc(displayTitle(set, prefs.unicode)), about: about.join(" · "),
      buttons: `
        <button class="btn btn-primary" type="button" data-do="play">${icon("play", "ic-play")}${icon("pause", "ic-pause")}<span></span></button>
        ${set.onlineId ? button("osu", "play", t("Open in osu!"), t("Opens the map in osu!lazer, where Go to beatmap picks it in song select.")) + button("web", "external", t("osu! website")) : ""}
        <button class="btn" type="button" data-do="more" data-tip="${t("More")}" aria-label="${t("More actions")}">${icon("more")}</button>`,
      result: plays ? heroResult({ value: tn(plays, "{n} play", "{n} plays"), note: last ? t("last {when}", { when: relativeTime(last) }) : "" }) : "",
    }, diffsHtml(set.maps.map((place, i) => this.look(place, maps[i]))) + this.about(set));

    this.sync();
    this.show(this.first(set), this.similar && !!this.asked);
    if (this.asked) this.el.querySelector(".diff[aria-current]")?.scrollIntoView({ block: "nearest" });
    this.asked = undefined;
    this.similar = false;
  }

  private look(place: number, map: MapRow): Parameters<typeof diffsHtml>[0][number] {
    const { best, dan, hidden, id, mode, sr, version } = map;
    const rank = best && rankInfo(best.rank);
    const words = [...settingsOf(map), dan && esc(shortDan(dan, holdRatio(map))), esc(mapPatternText(map)), hidden && t("hidden in osu!")];
    return {
      attributes: `data-map="${place}" data-id="${esc(id)}"`, mode, stars: sr, name: version, dim: hidden,
      about: words.filter(Boolean).join(" · ") + noteHtml(kept("notes")[id]),
      end: rank ? `<span class="diff-best"><b class="grade" style="--c:${rank.color}">${rank.label}</b><i class="num">${pct(best!.acc)}</i></span>` : "",
    };
  }

  private about(set: SetRow): string {
    const facts: [string, string][] = [];
    const add = (name: string, is: unknown, shown = esc(is as string)): unknown => is && facts.push([name, shown]);
    // the title in the other writing
    add(t("Also called"), set.titleUnicode !== set.title && (store.prefs.unicode ? set.title : set.titleUnicode));
    add(t("Source"), set.source);
    add(RANKED.includes(set.status) ? t("Ranked") : statusLabel(set.status), [...RANKED, LOVED].includes(set.status) && set.ranked, date(set.ranked ?? 0));
    add(t("Added"), set.added, date(set.added ?? 0));
    add(t("Set ID"), set.onlineId, `<span class="num">${set.onlineId}</span>`);
    add(t("From"), set.from === "stable", "osu!stable");
    const tags = [...new Set((set.tags ?? "").split(/\s+/).filter(Boolean))];
    return `
      ${facts.length ? factsHtml(facts) : ""}
      ${tags.length ? `<section class="panel set-tags"><h3 class="label-caps">${t("Tags")}</h3>${tags.map((tag) => `<button type="button" data-tag="${esc(tag)}">${esc(tag)}</button>`).join("")}</section>` : ""}`;
  }

  private drawNotes(): void {
    const notes = kept("notes");
    for (const one of this.el.querySelectorAll<HTMLElement>(".diff")) {
      one.querySelector(".diff-note")?.remove();
      one.querySelector(".diff-text > span")!.insertAdjacentHTML("beforeend", noteHtml(notes[one.dataset.id!]));
    }
  }

  /** The one that was asked for or was open, else what's playing, else the hardest of the player's ruleset. */
  private first({ maps }: SetRow): number {
    const all = store.snap!.maps;
    const wanted = [this.asked, this.open].map((id) => maps.find((place) => id && all[place].id === id)).find((place) => place !== undefined);
    if (wanted !== undefined) return wanted;
    if (player.isCurrent(this.index) && player.now) return player.now.map;
    const own = maps.filter((place) => all[place].mode === store.prefs.mode);
    return (own.length ? own : maps).reduce((hardest, place) => (all[place].sr > all[hardest].sr ? place : hardest));
  }

  private show(place: number, similar = false): void {
    const { id } = store.snap!.maps[place];
    if (this.panel && id === this.open) {
      if (similar) this.panel.showSimilar();
      return;
    }
    this.open = id;
    this.panel?.destroy();
    this.panel = new ChartPanel(this.index, place, similar);
    this.el.querySelector(".set-open")!.append(this.panel.el);
    markOpen(this.el, this.el.querySelector(`.diff[data-map="${place}"]`));
  }

  private sync(): void {
    const button = this.el.querySelector<HTMLElement>("[data-do=play]");
    if (!button) return;
    const current = player.isCurrent(this.index);
    button.classList.toggle("playing", current);
    button.classList.toggle("paused", current && !player.playing);
    button.querySelector("span")!.textContent = !current ? t("Play") : player.playing ? t("Pause") : t("Resume");
    for (const one of this.el.querySelectorAll<HTMLElement>(".diff")) one.classList.toggle("playing", current && player.now?.map === +one.dataset.map!);
  }

  private click(target: Element): void {
    const { do: action, tag, map } = target.closest<HTMLElement>("[data-do], [data-tag], .diff")?.dataset ?? {};
    const { set } = this;
    if (action === "library") goSection({ name: "library" });
    else if (!set) return;
    else if (action === "back") back();
    else if (tag) search(`tag=${tag}`);
    else if (map) this.show(+map);
    else if (action === "play") player.playSet(this.index, set.maps.find((place) => store.snap!.maps[place].id === this.open));
    else if (action === "osu") void openUrl(osuGameUrl(set.onlineId!, store.snap!.maps.find(({ id }) => id === this.open)?.onlineId));
    else if (action === "web") void openUrl(osuSetUrl(set.onlineId!));
    else if (action === "more") setMenu(target.closest("button")!, this.index, undefined, { inSetPage: true, onSearch: search });
  }
}
