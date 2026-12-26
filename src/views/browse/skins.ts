/* skins.ts: skins others made, from osuskins.org. One can look at them, try them on one's own maps, put them aside
 * and send them to osu!. */
import { api, asApiError } from "../../lib/api";
import { keepSearch, lastSearch, recentSkins, rememberSkin, skinCollection, toggleSkinCollection } from "../../lib/browse-memory";
import { needOnline } from "../../lib/consent";
import { esc } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { attachSegIndicator, openMenu, toast } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { getSkin, openPage, skinButton, skinPage } from "../../ui/skin-get";
import { openSkinTryout, type CommunitySkin } from "../skin-tryout";
import { ghostsHtml } from "./maps";

const RULESETS = [["", t("All")], ["standard", "osu!"], ["taiko", "taiko"], ["catch", "catch"], ["mania", "mania"]];
const PAGE = 60;
const PAUSE = 350;
/** how many of the collection and of the last ones show */
const SHELF = { aside: 12, recent: 6 };

export class SkinsPage {
  readonly el = document.createElement("section");
  /** tells the page's head how many there are */
  counted: (text: string) => void = () => {};
  private query: string;
  private ruleset: string;
  private found: CommunitySkin[] | null = null;
  /** all that were shown, also those of the shelves */
  private readonly known = new Map<string, CommunitySkin>();
  private most = PAGE;
  private triable = false;
  private error = "";
  private turn = 0;
  private typing = 0;

  constructor() {
    const { query, mode } = lastSearch<{ query: string; mode: string | null }>("skins");
    this.query = query ?? "";
    this.ruleset = mode ?? "";
    this.el.className = "br-skins";
    this.el.innerHTML = `
      <div class="lib-toolbar br-toolbar">
        <div class="seg-pill" role="tablist" aria-label="${t("Ruleset")}">${RULESETS.map(([value, name]) => `<button type="button" data-ruleset="${value}">${name}</button>`).join("")}</div>
        <span class="lib-toolbar-gap"></span>
        <label class="br-search">${icon("search")}<input type="search" spellcheck="false" autocomplete="off" value="${esc(this.query)}" placeholder="${t("Search skins by name or creator")}" aria-label="${t("Search skins")}"><kbd>/</kbd></label>
        <button class="chip-toggle" type="button" data-do="triable" aria-pressed="false">${icon("play")}${t("Can be tried")}</button>
      </div>
      <div class="br-found"></div>
      <div class="br-shelves"></div>
      <div class="page-credit">${t("Skin previews and download links by osuskins.org. Every skin belongs to its creator.")}</div>`;
    attachSegIndicator(this.el.querySelector(".seg-pill")!);
    this.wire();
  }

  shown(): void {
    this.draw();
    if (!this.found) void this.search();
  }
  focusSearch(): void {
    this.el.querySelector<HTMLInputElement>("input")!.focus();
  }
  step(by: 1 | -1): void {
    const cards = [...this.el.querySelectorAll<HTMLElement>("[data-skin]")];
    cards[Math.max(0, Math.min(cards.length - 1, cards.indexOf(document.activeElement as HTMLElement) + by))]?.focus();
  }
  surprise(): void {
    const all = this.found ?? [];
    const some = all.some(({ playable }) => playable) ? all.filter(({ playable }) => playable) : all;
    if (some.length) this.tryOn(some, Math.floor(Math.random() * some.length));
    else toast(t("Load some skins first."));
  }
  async shareCollection(): Promise<void> {
    const skins = skinCollection();
    if (!skins.length) return void toast(t("Save a few skins first."));
    const lines = skins.map(({ name, creator, slug }) => `- [${name} (${creator})](${skinPage(slug)})`);
    try {
      await navigator.clipboard.writeText([t("osu! skin collection"), ...lines].join("\n"));
      toast(t("Skin links copied"), { kind: "success" });
    } catch {
      toast(t("Couldn't access the clipboard"), { kind: "danger" });
    }
  }
  destroy(): void {
    clearTimeout(this.typing);
    this.turn++;
  }

  private async search(): Promise<void> {
    keepSearch("skins", { query: this.query, mode: this.ruleset || null });
    clearTimeout(this.typing);
    const turn = ++this.turn;
    if (!(await needOnline())) {
      this.found ??= [];
      return this.draw();
    }
    this.found = null;
    this.error = "";
    this.most = PAGE;
    this.draw();
    const answer = await api.searchSkinCatalog(this.query, this.ruleset || null).catch((error) => asApiError(error));
    if (turn !== this.turn) return;
    if (Array.isArray(answer)) this.found = answer;
    else Object.assign(this, { found: [], error: answer.message });
    this.draw();
  }

  // ── drawing ──

  private draw(): void {
    for (const button of this.el.querySelectorAll<HTMLElement>("[data-ruleset]")) button.classList.toggle("active", button.dataset.ruleset === this.ruleset);
    const skins = (this.found ?? []).filter(({ playable }) => playable || !this.triable);
    this.counted(this.found?.length ? tn(skins.length, "{n} skin", "{n} skins") : t("Community skins, to try on your own maps."));
    const place = this.el.querySelector<HTMLElement>(".br-found")!;
    if (!this.found) place.innerHTML = `<div class="map-grid">${ghostsHtml(place)}</div>`;
    else if (skins.length) {
      const rest = skins.length > this.most ? `<div class="br-foot"><button class="btn" type="button" data-do="more">${t("Show more")}</button></div>` : "";
      place.innerHTML = `<div class="map-grid arrive">${skins.slice(0, this.most).map((skin) => this.cardHtml(skin)).join("")}</div>${rest}`;
    } else {
      const [picture, title] = this.error ? [icon("alert"), t("Could not load skins")] : [icon("search-duo"), t("No skins match those filters.")];
      place.innerHTML = `<div class="empty-state br-empty">${picture}<div class="empty-title">${title}</div><div class="empty-sub">${esc(this.error)}</div>
        <button class="btn btn-sm" type="button" data-do="again">${t("Try again")}</button></div>`;
    }
    this.drawShelves();
  }

  /** What was put aside, and what was looked at last. */
  private drawShelves(): void {
    const aside = skinCollection();
    const recent = recentSkins();
    const shelf = (title: string, skins: CommunitySkin[], most: number): string => !skins.length ? "" : `<section class="section">
      <h2 class="section-title">${title} <span class="section-count num">${skins.length}</span></h2>
      <div class="map-grid">${skins.slice(0, most).map((skin) => this.cardHtml(skin)).join("")}</div></section>`;
    this.el.querySelector(".br-shelves")!.innerHTML = shelf(t("Your skin collection"), aside, SHELF.aside) + shelf(t("Recently viewed skins"), recent.slice(0, SHELF.recent), SHELF.recent);
  }

  private cardHtml(skin: CommunitySkin): string {
    const { slug, name, creator, preview, playable, uses, modes = [] } = skin;
    if (!this.known.has(slug)) this.known.set(slug, skin);
    return `<div class="card" data-skin="${esc(slug)}" role="button" tabindex="0">
      <div class="card-art${preview ? "" : " img-missing"}">
        ${preview ? `<img src="${esc(preview)}" alt="${esc(t("Preview of {name}", { name }))}" loading="lazy" decoding="async">` : ""}
        <div class="card-act">${skinButton(slug)}${this.heartHtml(slug)}</div>
        ${playable ? `<span class="card-play" aria-hidden="true">${icon("play")}</span>` : ""}
      </div>
      <div class="card-title">${esc(name)}</div>
      <div class="card-sub">${esc(creator)}</div>
      <div class="card-diffs"><span class="card-strip"><span class="card-ver">${esc(modes.length > 2 ? t("{n} modes", { n: modes.length }) : modes.join(" · "))}</span></span>
        <span class="card-range num">${uses ? tn(uses, "used once", "used {n} times") : ""}</span></div>
    </div>`;
  }
  private heartHtml(slug: string): string {
    const kept = skinCollection().some((skin) => skin.slug === slug);
    const text = kept ? t("Remove from your collection") : t("Keep in your collection");
    return `<button class="btn btn-sm br-heart${kept ? " kept" : ""}" type="button" data-do="keep" aria-pressed="${kept}" data-tip="${text}" aria-label="${text}">${icon(kept ? "heart-fill" : "heart")}</button>`;
  }

  // ── what one does ──

  private keep({ slug, name, creator, preview }: CommunitySkin): void {
    const added = toggleSkinCollection({ slug, name, creator, preview });
    this.drawHearts();
    toast(added ? t("Added to your skin collection") : t("Removed from your skin collection"), { kind: added ? "success" : undefined });
  }
  private drawHearts(): void {
    for (const heart of this.el.querySelectorAll(".br-found .br-heart")) heart.outerHTML = this.heartHtml(heart.closest<HTMLElement>("[data-skin]")!.dataset.skin!);
    this.drawShelves();
  }

  /** Opens it with those around it, which are a key away. */
  private open(card: HTMLElement): void {
    const slugs = [...card.closest(".map-grid")!.querySelectorAll<HTMLElement>("[data-skin]")].map(({ dataset }) => dataset.skin!);
    this.tryOn(slugs.map((slug) => this.known.get(slug)!), slugs.indexOf(card.dataset.skin!));
  }
  private async tryOn(skins: CommunitySkin[], at: number): Promise<void> {
    if (!(await needOnline())) return;
    openSkinTryout(skins, at, ({ slug, name, creator, preview }) => {
      rememberSkin({ slug, name, creator, preview });
      this.drawHearts();
    });
  }

  private wire(): void {
    const { el } = this;
    const field = el.querySelector("input")!;
    const typed = (wait: number): void => {
      clearTimeout(this.typing);
      this.typing = window.setTimeout(() => {
        this.query = field.value.trim();
        void this.search();
      }, wait);
    };
    field.addEventListener("input", () => typed(PAUSE));
    field.addEventListener("keydown", ({ key }) => key === "Enter" && typed(0));

    el.addEventListener("click", ({ target }) => {
      const button = (target as Element).closest<HTMLElement>("button");
      const card = (target as Element).closest<HTMLElement>("[data-skin]");
      const skin = card && this.known.get(card.dataset.skin!);
      if (button?.dataset.ruleset !== undefined) {
        this.ruleset = button.dataset.ruleset;
        void this.search();
      } else if (skin && button?.dataset.skinGet) void getSkin(skin, true);
      else if (skin && button) this.keep(skin);
      else if (card) this.open(card);
      else if (button?.dataset.do === "again") void this.search();
      else if (button?.dataset.do === "more") {
        this.most += PAGE;
        this.draw();
      } else if (button?.dataset.do === "triable") {
        this.triable = button.classList.toggle("active");
        button.setAttribute("aria-pressed", String(this.triable));
        this.most = PAGE;
        this.draw();
      }
    });
    el.addEventListener("keydown", (e) => {
      const card = e.target as HTMLElement;
      if (!card.matches("[data-skin]") || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      this.open(card);
    });
    el.addEventListener("contextmenu", (e) => {
      const card = (e.target as Element).closest<HTMLElement>("[data-skin]");
      const skin = card && this.known.get(card.dataset.skin!);
      if (!skin) return;
      e.preventDefault();
      const kept = skinCollection().some(({ slug }) => slug === skin.slug);
      openMenu({ x: e.clientX, y: e.clientY }, [
        { label: t("Look at it"), icon: "eye", action: () => this.open(card) },
        { label: t("Add to osu!"), icon: "download", action: () => getSkin(skin, true) },
        { label: t("Save the file"), icon: "folder", action: () => getSkin(skin, false) },
        { label: t("Keep in your collection"), icon: "heart", checked: kept, action: () => this.keep(skin) },
        "sep",
        { label: t("Its page at osuskins.org"), icon: "external", action: () => openPage(skinPage(skin.slug)) },
      ]);
    });
  }
}
