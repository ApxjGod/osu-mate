/* The settings: pages beside a list of them, one at a time. A search goes through all of them at once. */
import { isMac } from "../../lib/api";
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { SettingsSection } from "../../lib/router";
import { icon, type IconName } from "../../ui/icons";
import { mountCompanion } from "../companion-settings";
import { mountConnect } from "../connect-settings";
import { aboutPage } from "./about";
import { accountPage } from "./account";
import { collectionsPage } from "./collections";
import { libraryPage } from "./library";
import { listeningPage, looksPage } from "./looks";
import { playPage } from "./play";
import { Page } from "./rows";
import { streamPage } from "./stream";

export { loginWithOsu } from "./account";

const PAGES: { id: SettingsSection; icon: IconName; label: string; fill: (page: Page) => void }[] = [
  { id: "osu", icon: "user", label: "osu!", fill: accountPage },
  { id: "library", icon: "library", label: t("Library"), fill: libraryPage },
  { id: "collections", icon: "collection", label: t("Collections"), fill: collectionsPage },
  { id: "appearance", icon: "sun", label: t("Appearance"), fill: looksPage },
  { id: "listening", icon: "music", label: t("Listening"), fill: listeningPage },
  { id: "play", icon: "play", label: t("While you play"), fill: playPage },
  { id: "companion", icon: "rows", label: t("Companion"), fill: (page) => page.part("settings-part", mountCompanion) },
  { id: "connect", icon: "link", label: t("Phone and Discord"), fill: (page) => page.part("settings-part", mountConnect) },
  { id: "stream", icon: "radar", label: t("Stream & OBS"), fill: streamPage },
  { id: "about", icon: "info", label: t("About"), fill: aboutPage },
];
/** What the search for everything (Ctrl+K) finds. */
export const settingsPages = (): { id: SettingsSection; icon: IconName; label: string }[] => PAGES;

/** the one that was open last, as long as osu!mate runs */
let last: SettingsSection = "osu";

/** Small letters without accents: "uber" finds "Über". */
const plain = (text: string): string => text.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const ROW = ".setting-row";

export class SettingsView {
  readonly el = document.createElement("section");
  private readonly pages: Page[];
  private readonly list: HTMLElement;
  private readonly field: HTMLInputElement;
  private readonly nothing: HTMLElement;
  /** pages change by themselves while they're searched */
  private readonly watch = new MutationObserver(() => this.search());

  constructor(open: SettingsSection = last) {
    this.el.className = "view settings-view";
    this.el.innerHTML = `<div class="settings">
      <header class="view-head"><h1 class="view-title">${t("Settings")}</h1></header>
      <nav class="settings-nav" aria-label="${t("Settings")}">
        <label class="settings-search">${icon("search")}<input type="search" spellcheck="false" placeholder="${t("Search settings")}" aria-label="${t("Search settings")}"></label>
        <div class="settings-list" role="tablist" aria-orientation="vertical">
          ${PAGES.map(({ id, icon: picture, label }) => `<button type="button" role="tab" data-page="${id}">${icon(picture)}<span>${label}</span><small class="num"></small></button>`).join("")}
        </div>
      </nav>
      <div class="settings-pages"><p class="settings-empty" hidden></p></div>
    </div>`;
    const part = <T extends HTMLElement>(what: string): T => this.el.querySelector<T>(what)!;
    this.list = part(".settings-list");
    this.field = part(".settings-search input");
    this.nothing = part(".settings-empty");
    this.pages = PAGES.map(({ id, label, fill }) => {
      const page = new Page(id, label);
      fill(page);
      return page;
    });
    this.nothing.before(...this.pages.map(({ el }) => el));

    this.list.addEventListener("click", ({ target }) => {
      const id = (target as Element).closest<HTMLElement>("[data-page]")?.dataset.page;
      if (!id) return;
      this.open(id as SettingsSection);
      this.el.scrollTo({ top: 0 });
    });
    this.field.addEventListener("input", () => this.search());
    this.field.addEventListener("keydown", ({ key }) => {
      // to where the first one is
      const first = key === "Enter" && this.field.value.trim() && this.pages.find(({ el }) => !el.classList.contains("s-miss"));
      if (first) this.open(first.id as SettingsSection);
    });
    window.addEventListener("keydown", this.toField, true);
    this.open(open);
  }

  /** Ctrl+F and / search here, not in the library. */
  private readonly toField = (event: KeyboardEvent): void => {
    const typing = event.target instanceof Element && !!event.target.closest("input, textarea");
    const find = (isMac ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === "f";
    if (!(find || (event.key === "/" && !typing)) || !this.el.isConnected || document.querySelector(".modal-backdrop")) return;
    event.preventDefault();
    event.stopPropagation();
    this.field.focus();
    this.field.select();
  };

  private open(id: SettingsSection): void {
    last = id;
    this.field.value = "";
    this.search();
    for (const page of this.pages) page.el.classList.toggle("on", page.id === id);
    for (const entry of this.list.children as HTMLCollectionOf<HTMLElement>) {
      const on = entry.dataset.page === id;
      entry.classList.toggle("active", on);
      entry.setAttribute("aria-selected", `${on}`);
    }
  }

  /** Leaves only the rows that have all the words. A page whose name has them stays whole. */
  private search(): void {
    const words = plain(this.field.value).split(/\s+/).filter(Boolean);
    const has = (text: string | null): boolean => words.every((word) => plain(text ?? "").includes(word));
    this.watch.disconnect();
    this.el.querySelector(".settings")!.classList.toggle("searching", !!words.length);
    let all = 0;
    this.pages.forEach(({ el, title }, i) => {
      const whole = has(title);
      let found = 0;
      let above = false;
      for (const row of el.querySelectorAll<HTMLElement>(ROW)) {
        // one with only something to press belongs to the one above it
        above = whole || (row.querySelector(".setting-title") ? has(row.textContent) : above);
        row.classList.toggle("s-miss", !above);
        if (above && !row.hidden) found++;
      }
      el.classList.toggle("s-miss", !found);
      const entry = this.list.children[i];
      entry.classList.toggle("none", !found);
      entry.querySelector("small")!.textContent = words.length && found ? `${found}` : "";
      all += found;
    });
    this.nothing.hidden = all > 0;
    this.nothing.innerHTML = t("No setting matches “{q}”.", { q: esc(this.field.value.trim()) });
    if (words.length) for (const { el } of this.pages) this.watch.observe(el, { childList: true, subtree: true, characterData: true });
  }

  destroy(): void {
    window.removeEventListener("keydown", this.toField, true);
    this.watch.disconnect();
    for (const page of this.pages) page.end();
    this.el.remove();
  }
}
