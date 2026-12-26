/* Browse: everything that isn't on this PC yet. Beatmaps on one page (maps.ts), skins on the other (skins.ts). */
import { needOnline } from "../../lib/consent";
import { t } from "../../lib/i18n";
import { chooseImportTarget, importEvents, importTarget, stableAllowed, type Place } from "../../lib/importing";
import { current, router } from "../../lib/router";
import { events } from "../../lib/store";
import type { View } from "../../shell/pages";
import { wireCovers } from "../../ui/cards";
import { attachSegIndicator, openMenu, type MenuEntry } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { stopPreview } from "../../ui/preview";
import { addSkinFile, openPage } from "../../ui/skin-get";
import { trySkinFile } from "../skin-tryout";
import { MapsPage } from "./maps";
import { SkinsPage } from "./skins";

const OTHER_SITES = [{ host: "osuck.net", url: "https://skins.osuck.net/" }];

export class BrowseView implements View {
  readonly el = document.createElement("section");
  private readonly maps = new MapsPage();
  private readonly skins = new SkinsPage();
  private page: MapsPage | SkinsPage = this.maps;
  private target = importTarget();
  private readonly unhook: (() => void)[];

  constructor() {
    const { el, maps, skins } = this;
    el.className = "view browse-view";
    el.innerHTML = `
      <header class="view-head">
        <div class="view-head-text"><h1 class="view-title">${t("Browse")}</h1><div class="view-sub"></div></div>
        <div class="view-tools">
          <div class="seg-pill br-target" aria-label="${t("Where the beatmaps go")}" hidden><button type="button" data-target="lazer">osu!lazer</button><button type="button" data-target="stable">osu!stable</button></div>
          <button class="icon-btn" type="button" data-more aria-label="${t("More")}" data-tip="${t("More")}">${icon("more-vert")}</button>
          <div class="seg-pill br-pages" role="tablist" aria-label="${t("Browse categories")}"><button type="button" data-page="maps">${t("Beatmaps")}</button><button type="button" data-page="skins">${t("Skins")}</button></div>
        </div>
      </header>`;
    el.querySelector("[data-more]")!.after(maps.order);
    el.append(maps.el, skins.el);
    for (const row of el.querySelectorAll<HTMLElement>(".view-tools .seg-pill")) attachSegIndicator(row);
    wireCovers(el);
    skins.counted = (text) => this.page === skins && this.say(text);

    el.querySelector(".view-tools")!.addEventListener("click", ({ target }) => {
      const button = (target as Element).closest<HTMLElement>("button");
      if (button?.dataset.page) this.turnTo(button.dataset.page === "skins" ? skins : maps);
      else if (button?.dataset.target) void chooseImportTarget(button.dataset.target as Place);
      else if (button?.dataset.more !== undefined) this.menu(button);
    });
    const keys = (e: KeyboardEvent): void => this.key(e);
    addEventListener("keydown", keys);
    this.unhook = [
      () => removeEventListener("keydown", keys),
      importEvents.on("target", () => this.aim()),
      events.on("status", () => this.aim()),
      router.on("change", ({ name }) => name !== "browse" && stopPreview()),
    ];
    this.turnTo(maps);
  }

  shown(): void {
    // whether stable may be written to is changed in Settings
    this.aim();
    this.page.shown();
  }
  destroy(): void {
    for (const undo of this.unhook) undo();
    this.maps.destroy();
    this.skins.destroy();
    this.el.remove();
  }

  private say(text: string): void {
    this.el.querySelector(".view-sub")!.textContent = text;
  }

  private turnTo(page: MapsPage | SkinsPage): void {
    const { el, maps, skins } = this;
    this.page = page;
    for (const one of [maps, skins]) one.el.hidden = one !== page;
    maps.order.hidden = page !== maps;
    for (const button of el.querySelectorAll<HTMLElement>("[data-page]")) button.classList.toggle("active", (button.dataset.page === "maps") === (page === maps));
    el.scrollTop = 0;
    stopPreview();
    this.aim();
    if (page === skins) skins.shown();
  }

  /** Shows where the maps go. */
  private aim(): void {
    const to = importTarget();
    const row = this.el.querySelector<HTMLElement>(".br-target")!;
    row.hidden = !stableAllowed() || this.page !== this.maps;
    for (const button of row.querySelectorAll<HTMLElement>("button")) button.classList.toggle("active", button.dataset.target === to);
    if (this.page === this.maps) this.say(to === "stable" ? t("Every beatmap of osu!. What you add goes into osu!stable.") : t("Every beatmap of osu!. What you add goes into osu!lazer."));
    if (to === this.target) return;
    this.target = to;
    this.maps.retarget();
  }

  private menu(button: HTMLElement): void {
    const surprise: MenuEntry = { label: t("Surprise me"), icon: "shuffle", hint: "R", action: () => this.page.surprise() };
    openMenu(button, this.page === this.maps ? [surprise, ...this.maps.recentEntries()] : [
      surprise,
      { label: t("Try a skin file"), icon: "play", action: () => trySkinFile() },
      { label: t("Add a skin file to osu!"), icon: "folder", action: () => addSkinFile() },
      { label: t("Share skin collection"), icon: "link", action: () => this.skins.shareCollection() },
      "sep",
      ...OTHER_SITES.map(({ host, url }): MenuEntry => ({
        label: t("More skins at {site}", { site: host }), icon: "external", action: async () => void ((await needOnline()) && openPage(url)),
      })),
    ], { minWidth: 250 });
  }

  /** / searches, R surprises, J and K go through the cards. */
  private key(e: KeyboardEvent): void {
    if (current().name !== "browse" || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if ((e.target as Element).closest?.("input, textarea, select, [contenteditable=true], .menu, .dialog")) return;
    const does: Record<string, () => void> = {
      "/": () => this.page.focusSearch(), r: () => this.page.surprise(), j: () => this.page.step(1), k: () => this.page.step(-1),
    };
    const act = does[e.key.toLowerCase()];
    if (!act) return;
    e.preventDefault();
    act();
  }
}
