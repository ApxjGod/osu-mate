/* skins.ts: skins others made, from three sites. One can look at them, try them on one's own maps, put them aside
 * and send them to osu!. */
import { api, asApiError, type SkinWish } from "../../lib/api";
import { keepSearch, lastSearch, recentSkins, rememberSkin, skinCollection, toggleSkinCollection } from "../../lib/browse-memory";
import { needOnline } from "../../lib/consent";
import { esc } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { attachSegIndicator, createSelect, openMenu, toast } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { getSkin, isElsewhere, openPage, skinButton, skinPage, skinSite } from "../../ui/skin-get";
import { askShot, forgetShots, shotOf } from "../../ui/skin-shot";
import { openSkinTryout, type CommunitySkin } from "../skin-tryout";
import { ghostsHtml } from "./maps";
import { GOOD, NO_WISH, screens, SITES, STYLES, wishes } from "./skin-wishes";

const RULESETS = [["", t("All")], ["standard", "osu!"], ["taiko", "taiko"], ["catch", "catch"], ["mania", "mania"]];
/** as skins say it, by osu!'s number */
const MODES = ["standard", "taiko", "catch", "mania"];
const PAGE = 60;
const PAUSE = 350;
/** how many of the collection and of the last ones show */
const SHELF = { aside: 12, recent: 6 };

export class SkinsPage {
  readonly el = document.createElement("section");
  /** tells the page's head how many there are */
  counted: (text: string) => void = () => {};
  private readonly wish: SkinWish;
  private missing: string[] = [];
  /** cards that get a picture of their ruleset once they're in sight */
  private readonly inSight = new IntersectionObserver((seen) => seen.forEach(({ isIntersecting, target }) => isIntersecting && this.shoot(target as HTMLElement)), { rootMargin: "200px 0px" });
  private found: CommunitySkin[] | null = null;
  /** all that were shown, also those of the shelves */
  private readonly known = new Map<string, CommunitySkin>();
  private most = PAGE;
  private triable = false;
  private error = "";
  private turn = 0;
  private typing = 0;

  constructor() {
    const last = lastSearch<SkinWish>("skins");
    this.wish = { ...NO_WISH, ...last, mode: last.mode ?? "" };
    this.el.className = "br-skins";
    this.el.innerHTML = `
      <div class="lib-toolbar br-toolbar">
        <div class="seg-pill" role="tablist" aria-label="${t("Ruleset")}">${RULESETS.map(([value, name]) => `<button type="button" data-ruleset="${value}">${name}</button>`).join("")}</div>
        <span class="lib-toolbar-gap"></span>
        <label class="br-search">${icon("search")}<input type="search" spellcheck="false" autocomplete="off" value="${esc(this.wish.query)}" placeholder="${t("Search skins by name, creator or character")}" aria-label="${t("Search skins")}"><kbd>/</kbd></label>
        <button class="chip-toggle" type="button" data-do="triable" aria-pressed="false">${icon("play")}${t("Can be tried")}</button>
      </div>
      <div class="br-quick br-wishes"></div>
      <div class="br-found"></div>
      <div class="br-shelves"></div>
      <div class="page-credit">${t("Skins, pictures and links by osuskins.org, the Skinship Compendium and osuskins.net. Every skin belongs to its creator.")}</div>`;
    attachSegIndicator(this.el.querySelector(".seg-pill")!);
    this.drawWishes();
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
    const sure = all.filter((skin) => this.canTry(skin));
    const some = sure.length ? sure : all;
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
    this.inSight.disconnect();
    forgetShots();
  }

  /** the ruleset whose looks count, as osu! numbers it */
  private get mode(): number {
    return Math.max(0, MODES.indexOf(this.wish.mode));
  }

  private async search(): Promise<void> {
    keepSearch("skins", this.wish);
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
    const answer = await api.searchSkinCatalog(this.wish).catch((error) => asApiError(error));
    if (turn !== this.turn) return;
    if ("skins" in answer) Object.assign(this, { found: answer.skins, missing: answer.missing });
    else Object.assign(this, { found: [], missing: [], error: answer.message });
    this.draw();
  }

  // ── drawing ──

  /** The pickers under the search. */
  private drawWishes(): void {
    const { wish } = this;
    const place = this.el.querySelector<HTMLElement>(".br-wishes")!;
    const pick = (what: "site" | "style" | "ratio" | "good", options: Parameters<typeof createSelect<string>>[0], prefix = ""): HTMLElement =>
      createSelect(options, wish[what], (value) => {
        wish[what] = value;
        this.drawWishes();
        void this.search();
      }, { className: wish[what] ? "picked" : "", prefix }).el;
    const order = createSelect([{ value: "used", label: t("Most used") }, { value: "new", label: t("Newest") }], wish.newest ? "new" : "used", (value) => {
      wish.newest = value === "new";
      this.drawWishes();
      void this.search();
    }, { prefix: t("Sort") }).el;
    place.replaceChildren(pick("style", STYLES), pick("ratio", screens(), t("Screen")), pick("good", GOOD, t("Good for")), pick("site", SITES), order);
    if (wishes(wish)) place.insertAdjacentHTML("beforeend", `<button class="btn btn-ghost btn-sm" type="button" data-do="clear">${icon("x")}${t("Clear")}</button>`);
    const why = GOOD.find(({ value }) => value === wish.good)?.why || (wish.ratio && t("Only skins whose maker names this screen. Others may fit, too."));
    if (why) place.insertAdjacentHTML("beforeend", `<span class="br-why">${why}</span>`);
  }

  private draw(): void {
    forgetShots();
    this.inSight.disconnect();
    for (const button of this.el.querySelectorAll<HTMLElement>("[data-ruleset]")) button.classList.toggle("active", button.dataset.ruleset === this.wish.mode);
    const skins = (this.found ?? []).filter((skin) => !this.triable || this.canTry(skin));
    this.counted(this.found?.length ? tn(skins.length, "{n} skin", "{n} skins") : t("Community skins, to try on your own maps."));
    const place = this.el.querySelector<HTMLElement>(".br-found")!;
    if (!this.found) place.innerHTML = `<div class="map-grid">${ghostsHtml(place)}</div>`;
    else if (skins.length) {
      const rest = skins.length > this.most ? `<div class="br-foot"><button class="btn" type="button" data-do="more">${t("Show more")}</button></div>` : "";
      const gone = this.missing.length ? `<div class="br-foot-note br-missing">${icon("alert")}${esc(t("No answer from {sites}, so skins from there are missing.", { sites: this.missing.join(", ") }))}</div>` : "";
      place.innerHTML = `${gone}<div class="map-grid arrive">${skins.slice(0, this.most).map((skin) => this.cardHtml(skin)).join("")}</div>${rest}`;
    } else {
      const [picture, title] = this.error ? [icon("alert"), t("Could not load skins")] : [icon("search-duo"), t("No skins match those filters.")];
      place.innerHTML = `<div class="empty-state br-empty">${picture}<div class="empty-title">${title}</div><div class="empty-sub">${esc(this.error)}</div>
        <button class="btn btn-sm" type="button" data-do="again">${t("Try again")}</button></div>`;
    }
    this.drawShelves();
    if (this.mode) for (const card of place.querySelectorAll("[data-shot]")) this.inSight.observe(card);
  }

  /** Whether one can be sure that it plays in the ruleset that's picked. */
  private canTry({ slug, playable, uses }: CommunitySkin): boolean {
    return this.mode ? !isElsewhere(slug) && !!uses : !!playable;
  }

  /** Puts a picture of the ruleset on a card instead of the site's, which is one of osu!. */
  private shoot(card: HTMLElement): void {
    this.inSight.unobserve(card);
    const slug = card.dataset.skin!;
    askShot(slug, this.mode, (url) => {
      if (!card.isConnected) return;
      const art = card.querySelector<HTMLElement>(".card-art")!;
      card.removeAttribute("data-shot");
      if (!url) return void art.insertAdjacentHTML("beforeend", this.otherHtml(this.known.get(slug)!));
      art.querySelector("img")?.remove();
      art.classList.remove("img-missing");
      art.insertAdjacentHTML("afterbegin", `<img src="${url}" alt="">`);
    });
  }
  /** Says so if a card's picture is of osu! though another ruleset is picked. */
  private otherHtml({ preview, modes = [] }: CommunitySkin): string {
    const made = modes.length === 1 && modes[0] === this.wish.mode;
    const drawn = preview?.includes("/renders/") || preview?.includes("osuskins.net/");
    return this.mode && preview && drawn && !made ? `<span class="br-other" data-tip="${t("There's no picture of this ruleset yet.")}">${t("Picture of osu!")}</span>` : "";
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
    const { slug, name, creator, uses, downloads, modes = [] } = skin;
    const { mode } = this;
    const shot = mode ? shotOf(slug, mode) : undefined;
    const preview = shot || skin.preview;
    const later = mode && shot === undefined && !isElsewhere(slug);
    if (!this.known.has(slug)) this.known.set(slug, skin);
    return `<div class="card" data-skin="${esc(slug)}"${later ? " data-shot" : ""} role="button" tabindex="0">
      <div class="card-art${preview ? "" : " img-missing"}">
        ${preview ? `<img src="${esc(preview)}" alt="${esc(t("Preview of {name}", { name }))}" loading="lazy" decoding="async">` : ""}
        <div class="card-act">${skinButton(slug)}${this.heartHtml(slug)}</div>
        ${shot || later ? "" : this.otherHtml(skin)}
        ${this.canTry(skin) ? `<span class="card-play" aria-hidden="true">${icon("play")}</span>` : ""}
      </div>
      <div class="card-title">${esc(name)}</div>
      <div class="card-sub">${esc(creator || skinSite(slug))}</div>
      <div class="card-diffs"><span class="card-strip"><span class="card-ver">${esc(modes.length > 2 ? t("{n} modes", { n: modes.length }) : modes.join(" · "))}</span></span>
        <span class="card-range num">${downloads && downloads >= (uses ?? 0) ? tn(downloads, "{n} download", "{n} downloads") : uses ? tn(uses, "used once", "used {n} times") : ""}</span></div>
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
    openSkinTryout(skins, at, this.wish.mode ? this.mode : null, ({ slug, name, creator, preview }) => {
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
        this.wish.query = field.value.trim();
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
        this.wish.mode = button.dataset.ruleset;
        void this.search();
      } else if (skin && button?.dataset.skinGet) void getSkin(skin, true);
      else if (skin && button) this.keep(skin);
      else if (card) this.open(card);
      else if (button?.dataset.do === "again") void this.search();
      else if (button?.dataset.do === "clear") {
        Object.assign(this.wish, { ...NO_WISH, query: this.wish.query, mode: this.wish.mode });
        this.drawWishes();
        void this.search();
      }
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
        ...(isElsewhere(skin.slug) ? [] : [
          { label: t("Add to osu!"), icon: "download" as const, action: () => getSkin(skin, true) },
          { label: t("Save the file"), icon: "folder" as const, action: () => getSkin(skin, false) },
        ]),
        { label: t("Keep in your collection"), icon: "heart", checked: kept, action: () => this.keep(skin) },
        "sep",
        { label: t("Its page at {site}", { site: skinSite(skin.slug) }), icon: "external", action: () => openPage(skinPage(skin.slug)) },
      ]);
    });
  }
}
