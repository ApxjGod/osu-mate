/* online.ts: the page of a set that isn't in the library: the same one, with what osu! says about it. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { osuSetUrl } from "../../lib/api";
import { bpm, date, duration, esc, fixed, modeLabel, num, statusLabel } from "../../lib/format";
import { t } from "../../lib/i18n";
import { isLater, type LaterMap, toggleLater } from "../../lib/kept";
import { back } from "../../lib/router";
import { store } from "../../lib/store";
import type { FoundMap, FoundSet } from "../../lib/types";
import { wireCovers } from "../../ui/cards";
import { toast } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { openImport } from "../import";
import { tilesHtml } from "./numbers";
import { diffsHtml, factsHtml, markOpen, setPageHtml, settingsOf, walkDiffs } from "./parts";

export class OnlineSetView {
  readonly el = document.createElement("section");
  private open: FoundMap | undefined;

  constructor(private readonly set: FoundSet, asked?: number) {
    const { id, maps, plays, ranked, status, favourites } = set;
    const { unicode } = store.prefs;
    const [first] = maps;
    const about = [
      esc((unicode && set.artistUnicode) || set.artist), set.creator && t("mapped by {mapper}", { mapper: `<b>${esc(set.creator)}</b>` }),
      first?.bpm && `<span class="num">${bpm(first.bpm)} BPM</span>`, first?.length && `<span class="num">${duration(first.length * 1000)}</span>`,
    ];
    const facts = [ranked && [statusLabel(status), date(ranked)], plays && [t("Plays"), num(plays)], favourites && [t("Favourites"), num(favourites)], [t("Set ID"), `<span class="num">${id}</span>`]].filter(Boolean) as [string, string][];
    this.el.className = "view set-view";
    this.el.innerHTML = setPageHtml({
      cover: `https://assets.ppy.sh/beatmaps/${id}/covers/cover@2x.jpg`, back: true,
      label: `${esc(statusLabel(status))} · ${[...new Set(maps.map(({ mode }) => modeLabel(mode)))].map(esc).join(", ")}`,
      title: esc((unicode && set.titleUnicode) || set.title), about: about.filter(Boolean).join(" · "),
      buttons: `
        <button class="btn btn-primary" type="button" data-do="add">${icon("download")}<span>${t("Add set")}</span></button>
        ${first ? `<button class="btn" type="button" data-do="later"></button>` : ""}
        <button class="btn" type="button" data-do="web">${icon("external")}<span>${t("osu! website")}</span></button>`,
    }, diffsHtml(maps.map((map) => ({ attributes: `data-map="${map.id}"`, mode: map.mode, stars: map.sr, name: map.version, about: settingsOf(map).join(" · ") }))) + factsHtml(facts));
    wireCovers(this.el);
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    this.el.addEventListener("keydown", walkDiffs);
    this.show(maps.find((map) => map.id === asked) ?? first);
    this.drawLater();
  }

  destroy(): void {
    this.el.remove();
  }

  private show(map: FoundMap | undefined): void {
    if (!map || map === this.open) return;
    this.open = map;
    markOpen(this.el, this.el.querySelector(`.diff[data-map="${map.id}"]`));
    const objects = map.circles + map.sliders;
    const tiles: Parameters<typeof tilesHtml>[0] = [[t("Stars"), fixed(map.sr, 2)], ["BPM", bpm(map.bpm)], [t("Length"), duration(map.length * 1000)]];
    if (objects) tiles.push([t("Objects"), num(objects), map.sliders ? t("{n} with a length", { n: num(map.sliders) }) : ""]);
    this.el.querySelector(".set-open")!.innerHTML = `
      <div class="chart panel">
        <header class="chart-head"><h2>${esc(map.version)}</h2><p>${settingsOf(map).join(" · ")}</p></header>
        <div class="tiles">${tilesHtml(tiles)}</div>
        <p class="chart-note">${t("Add this set to your library to open the full chart analysis, performance details, plays, and similar maps.")}</p>
      </div>`;
  }

  /** It's the hardest one that's played later. */
  private get later(): Omit<LaterMap, "added"> {
    const { id: set, title, artist, maps } = this.set;
    const { id: beatmap, version, sr, mode } = maps.reduce((hardest, map) => (map.sr > hardest.sr ? map : hardest));
    return { set, beatmap, title, artist, version, sr, mode };
  }
  private drawLater(): void {
    const button = this.el.querySelector("[data-do=later]");
    if (!button) return;
    const on = isLater(this.later);
    button.setAttribute("aria-pressed", `${on}`);
    button.innerHTML = `${icon(on ? "check" : "clock")}<span>${t("Play later")}</span>`;
  }

  private click(target: Element): void {
    const { do: action, map } = target.closest<HTMLElement>("[data-do], .diff")?.dataset ?? {};
    const page = osuSetUrl(this.set.id);
    if (map) this.show(this.set.maps.find(({ id }) => id === +map));
    else if (action === "back") back();
    else if (action === "add") openImport(page);
    else if (action === "web") void openUrl(page);
    else if (action === "later") {
      toast(toggleLater(this.later) ? t("On your play-later list") : t("Off your play-later list"));
      this.drawLater();
    }
  }
}
