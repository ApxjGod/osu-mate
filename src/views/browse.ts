/* browse.ts — Browse: osu!'s beatmaps, found through the mirrors' search (src-tauri/src/
 * mirror_search.rs; never osu!'s servers), to add to osu!lazer one set at a time or a whole
 * search at once. Adding goes through Add beatmaps' import (views/import.ts): sets added while an
 * import runs wait in its queue, and each row follows its set along. Sets the library has open
 * it instead. A set's preview plays from the mirrors too.
 *
 * The search: text, ruleset, osu!mania key counts, status and a star range; the mirror filters
 * and sorts, and the difficulties are checked again on the way back, so a set shows when one of
 * its difficulties fits everything asked. Pages load as the list scrolls. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError } from "../lib/api";
import { bpm, date, esc, num, pct, statusLabel } from "../lib/format";
import { go, router } from "../lib/router";
import { events, store } from "../lib/store";
import type { FoundSet, LazerImportStatus, MirrorQuery, MirrorSort } from "../lib/types";
import { attachSegIndicator, createSelect, openMenu, toast, uiConfirm, type MenuEntry, type SelectOption } from "../ui/controls";
import { addSkinFile, getSkin, openPage, skinButton } from "../ui/skin-get";
import { openSkinTryout, type CommunitySkin } from "./skin-tryout";
import { cardDiffs, ghostCards, gridOf, keysText, onlineCard, previewButton, wireCovers } from "../ui/cards";
import { playPreview, previewEvents, previewing, stopPreview, syncPreviews } from "../ui/preview";
import { icon } from "../ui/icons";
import { closeLazerHtml, wireCloseLazer } from "../ui/osu-launch";
import { starField } from "../ui/range";
import { openSet } from "./actions";
import { chooseImportTarget, importEvents, importSets, importTarget, setImportState, stableAllowed, type SetImport } from "../lib/importing";
import { openImport } from "./import";
import { fromRust, t, tn } from "../lib/i18n";
import { isLater, toggleLater } from "../lib/kept";
import { needOnline } from "../lib/consent";
import { DEFAULT_FILTER, filterLibrary } from "../lib/search";
import { onlyMine } from "../lib/web-maps";
import { mineChip } from "../ui/mine-chip";
import { browseFilters, recentMaps, recentSkins, rememberMap, rememberSkin, saveBrowseFilters, saveSkinFilters, skinCollection, skinFilters, toggleSkinCollection } from "../lib/browse-memory";

const MODES = [
  { mode: -1, label: t("All") },
  { mode: 0, label: "osu!" },
  { mode: 1, label: "taiko" },
  { mode: 2, label: "catch" },
  { mode: 3, label: "mania" },
];
/** skin cards added at a time */
const SKIN_PAGE = 60;
const SKIN_MODES = [["", t("All")], ["standard", "osu!"], ["taiko", "taiko"], ["catch", "catch"], ["mania", "mania"]] as const;
const KEY_COUNTS = [4, 5, 6, 7, 8, 9, 10];

const SORTS: SelectOption<MirrorSort>[] = [
  { value: "relevance", label: t("Best match") },
  { value: "ranked", label: t("Newest ranked") },
  { value: "newest", label: t("Recently updated") },
  { value: "plays", label: t("Most played") },
  { value: "favourites", label: t("Most favourited") },
  { value: "stars", label: t("Easiest first") },
];

const STATUS_FILTERS = [
  { label: t("Ranked"), values: [1, 2] },
  { label: t("Loved"), values: [4] },
  { label: t("Qualified"), values: [3] },
  { label: t("Pending / WIP"), values: [0, -1] },
  { label: t("Graveyard"), values: [-2] },
];

/** a whole search added at once from this many sets asks first */
const ASK_FROM = 10;

const setUrl = (set: number) => `https://osu.ppy.sh/beatmapsets/${set}`;

export class BrowseView {
  readonly el: HTMLElement;
  private q: MirrorQuery;
  private sets: FoundSet[] = [];
  private more = false;
  private mirror = "";
  private plain = false;
  private loading: "first" | "more" | null = null;
  private error: string | null = null;
  /** the online features are off: searching waits for their terms */
  private offline = false;
  /** bumped per search, so a late answer to an older one is dropped */
  private job = 0;
  private status: LazerImportStatus | null = null;
  private textTimer = 0;
  /** pages in a row that added nothing (the next one isn't asked for by itself after a few) */
  private empty = 0;
  private io: IntersectionObserver;
  private offs: (() => void)[] = [];
  private skinQuery = "";
  private skinMode: string | null = null;
  private skinRows: CommunitySkin[] = [];
  /** every skin seen, by slug */
  private readonly skins = new Map<string, CommunitySkin>();
  private skinShown = SKIN_PAGE;
  /** only the ones that can be tried on */
  private skinPlayable = false;
  private skinBusy = false;
  private skinError = "";
  private skinTimer = 0;
  private skinJob = 0;
  private readonly shortcut = (e: KeyboardEvent) => {
    if (document.body.dataset.view !== "browse" || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const target = e.target as HTMLElement;
    if (target.closest("input,textarea,select,[contenteditable=true]")) return;
    const skins = !this.el.querySelector<HTMLElement>(".br-skins")?.hidden;
    if (e.key === "/") { e.preventDefault(); this.el.querySelector<HTMLInputElement>(skins ? ".br-skin-search" : ".br-map-content .br-search input")?.focus(); }
    else if (e.key.toLowerCase() === "r") { e.preventDefault(); skins ? this.surpriseSkin() : this.surpriseMap(); }
    else if (e.key.toLowerCase() === "j" || e.key.toLowerCase() === "k") {
      if (skins) return;
      const rows = [...this.el.querySelectorAll<HTMLElement>(".br-set")];
      if (!rows.length) return;
      e.preventDefault();
      const at = rows.indexOf(document.activeElement as HTMLElement);
      rows[Math.max(0, Math.min(rows.length - 1, at + (e.key.toLowerCase() === "j" ? 1 : -1)))].focus();
    }
  };

  constructor() {
    const savedSkin = skinFilters<{ query?: string; mode?: string | null }>({});
    this.skinQuery = typeof savedSkin.query === "string" ? savedSkin.query : "";
    this.skinMode = typeof savedSkin.mode === "string" ? savedSkin.mode : null;
    const mode = store.prefs.mode >= 0 ? store.prefs.mode : null;
    const defaults: MirrorQuery = {
      text: "",
      mode,
      keys: mode === 3 ? [...store.prefs.keys] : [],
      srMin: null,
      srMax: null,
      status: [1, 2, 4],
      sort: "relevance",
      page: 0,
    };
    const saved = browseFilters<Partial<MirrorQuery>>(defaults);
    this.q = { ...defaults, ...saved, page: 0, keys: Array.isArray(saved.keys) ? saved.keys : defaults.keys, status: Array.isArray(saved.status) ? saved.status : defaults.status };
    this.el = document.createElement("section");
    this.el.className = "view browse-view";
    this.el.innerHTML = `
      <header class="view-head br-head">
        <div class="view-head-text">
          <h1 class="view-title">${t("Browse")}</h1>
          <div class="view-sub"></div>
        </div>
        <div class="view-tools">
          <div class="seg-pill br-target" aria-label="${t("Where the beatmaps go")}" hidden>
            <button type="button" data-target="lazer">osu!lazer</button>
            <button type="button" data-target="stable">osu!stable</button>
          </div>
          <button class="icon-btn br-menu" type="button" aria-label="${t("More")}" data-tip="${t("More")}">${icon("more-vert")}</button>
          <span class="br-sort-host"></span>
          <div class="seg-pill br-pages" role="tablist" aria-label="${t("Browse categories")}">
            <button type="button" class="active" data-page="maps">${t("Beatmaps")}</button>
            <button type="button" data-page="skins">${t("Skins")}</button>
          </div>
        </div>
      </header>
      <section class="br-skins" hidden>
        <div class="lib-toolbar">
          <div class="seg-pill br-skin-modes" role="tablist" aria-label="${t("Ruleset")}">
            ${SKIN_MODES.map(([value, label]) => `<button type="button" data-skin-mode="${value}">${label}</button>`).join("")}
          </div>
          <span class="lib-toolbar-gap"></span>
          <label class="br-search">${icon("search")}<input class="br-skin-search" type="search" placeholder="${t("Search skins by name or creator")}" aria-label="${t("Search skins")}" /></label>
          <button class="btn btn-ghost lib-filters-btn br-skin-playable" type="button" aria-pressed="false">${icon("play")}<span>${t("Can be tried")}</span></button>
        </div>
        <div class="br-skin-results"></div><div class="br-skin-recent"></div>
        <div class="page-credit">${t("Skin previews and download links by osuskins.org. Every skin belongs to its creator.")}</div>
      </section>
      <div class="br-map-content">
      <div class="lib-toolbar br-toolbar">
        <div class="seg-pill lib-modes" role="tablist" aria-label="${t("Ruleset")}">
          ${MODES.map((m) => `<button type="button" data-mode="${m.mode}">${m.label}</button>`).join("")}
        </div>
        <div class="lib-keys" role="group" aria-label="${t("Keys")}">
          ${KEY_COUNTS.map((k) => `<button type="button" data-keys="${k}">${k}K</button>`).join("")}
        </div>
        <span class="lib-toolbar-gap"></span>
        <label class="br-search" data-tip="/ ${t("search")} · J/K ${t("move")} · Space ${t("preview")} · R ${t("surprise")}">${icon("search")}<input type="search" spellcheck="false" placeholder="${t("Title, artist, mapper or tags")}" aria-label="${t("Search the mirrors")}" /></label>
        ${mineChip()}
        <button class="btn btn-ghost lib-filters-btn br-filters-btn" type="button">${icon("sliders")}<span>${t("Filters")}</span></button>
      </div>
      <div class="br-lazer" hidden></div>
      <div class="br-summary"></div>
      <div class="br-list map-grid"></div>
      <div class="br-foot"></div></div>`;
    wireCloseLazer(this.el.querySelector<HTMLElement>(".br-lazer")!, async () => {
      await this.refreshStatus();
      return this.status?.reason === "running";
    });
    const sort = createSelect(SORTS, this.q.sort, (v) => {
      this.q.sort = v;
      this.search();
    }, { prefix: t("Sort"), tip: t("Sort the sets by") });
    this.el.querySelector(".br-sort-host")!.appendChild(sort.el);
    attachSegIndicator(this.el.querySelector(".lib-modes")!);
    attachSegIndicator(this.el.querySelector(".br-target")!);
    attachSegIndicator(this.el.querySelector(".br-pages")!);
    attachSegIndicator(this.el.querySelector(".br-skin-modes")!);
    this.el.querySelector(".br-target")!.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-target]");
      if (b) void chooseImportTarget(b.dataset.target as "lazer" | "stable");
    });
    this.renderTarget();
    this.syncControls();
    this.el.querySelector<HTMLInputElement>(".br-map-content .br-search input")!.value = this.q.text;
    this.el.querySelector<HTMLInputElement>(".br-skin-search")!.value = this.skinQuery;
    this.syncSkinMode();
    this.bind();
    this.el.querySelector(".br-pages")!.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-page]");
      if (!b) return;
      const skins = b.dataset.page === "skins";
      this.el.querySelectorAll<HTMLElement>(".br-pages [data-page]").forEach((x) => x.classList.toggle("active", x === b));
      this.el.querySelector<HTMLElement>(".br-skins")!.hidden = !skins;
      this.el.querySelector<HTMLElement>(".br-map-content")!.hidden = skins;
      this.el.querySelector<HTMLElement>(".br-sort-host")!.hidden = skins;
      this.el.scrollTop = 0;
      if (skins) this.renderSkins();
      else this.renderTarget();
      if (skins && !this.skinRows.length && !this.skinBusy) void this.loadSkins();
    });
    window.addEventListener("keydown", this.shortcut);

    // the next page comes as the end of the list comes into view
    this.io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && this.more && !this.loading && !this.error) this.load(true);
    }, { rootMargin: "600px 0px" });
    this.io.observe(this.el.querySelector(".br-foot")!);

    this.offs.push(
      importEvents.on("set", (id) => this.renderAction(id)),
      importEvents.on("target", () => this.targetChanged()),
      events.on("status", () => this.renderTarget()),
      events.on("library", () => (onlyMine() ? this.search() : this.redraw())),
      events.on("importing", () => void this.refreshStatus()),
      events.on("prefs", (p) => {
        if ("unicode" in p) this.redraw();
        if ("onlyMine" in p) this.search();
      }),
      router.on("change", (r) => {
        if (r.name !== "browse") stopPreview();
      }),
    );
    previewEvents.add(this.onPreview);
    void this.refreshStatus();
    this.search();
  }

  /** the library changed while another page was open: drawn when this one is next shown */
  private stale = false;
  private redraw(): void {
    if (this.el.hidden) this.stale = true;
    else this.renderList();
  }

  /** The page came on screen: osu!lazer may have opened or closed meanwhile. */
  shown(): void {
    if (this.stale) this.renderList();
    // imports into stable may have been turned on or off in Settings
    if (this.shownTarget !== importTarget()) this.targetChanged();
    else this.renderTarget();
    void this.refreshStatus();
    // the online features turned on elsewhere meanwhile
    if (this.offline && store.settings?.online) this.search();
  }

  /** where the sets went when the page last drew them */
  private shownTarget = importTarget();

  /** The osu!lazer / osu!stable switch (only while imports into stable are turned on) and the line
   *  under the title. */
  private renderTarget(): void {
    const pill = this.el.querySelector<HTMLElement>(".br-target")!;
    pill.hidden = !stableAllowed();
    const to = importTarget();
    pill.querySelectorAll<HTMLElement>("[data-target]").forEach((b) => b.classList.toggle("active", b.dataset.target === to));
    if (!this.el.querySelector<HTMLElement>(".br-skins")!.hidden) return;
    this.el.querySelector(".view-sub")!.textContent =
      to === "stable" ? t("osu!'s beatmaps, found through the mirrors. What you add goes into osu!stable.") : t("osu!'s beatmaps, found through the mirrors. What you add goes into osu!lazer.");
  }

  /** The sets go somewhere else now: what's there already and the buttons change with it. */
  private targetChanged(): void {
    this.shownTarget = importTarget();
    this.renderTarget();
    this.renderLazer();
    this.renderSummary();
    this.renderList();
  }

  private readonly onPreview = () => syncPreviews(this.el);

  // ── searching ─────────────────────────────────────────────────────────

  private search(): void {
    this.q.page = 0;
    saveBrowseFilters({ ...this.q, page: 0 });
    this.load(false);
  }

  private load(more: boolean): void {
    const job = ++this.job;
    if (onlyMine()) return this.loadMine(more);
    this.offline = !store.settings?.online;
    if (this.offline) {
      this.loading = null;
      this.sets = [];
      this.more = false;
      this.renderList();
      this.renderFoot();
      return;
    }
    const q = { ...this.q, page: more ? this.q.page + 1 : 0 };
    this.loading = more ? "more" : "first";
    this.error = null;
    if (!more) {
      this.sets = [];
      this.more = false;
      this.renderList();
    }
    this.renderFoot();
    api.searchMirrors(q).then(
      (page) => {
        if (job !== this.job) return;
        this.q.page = q.page;
        // a set can come twice when the mirror's order moves between pages
        const have = new Set(this.sets.map((s) => s.id));
        const fresh = page.sets.filter((s) => !have.has(s.id));
        this.sets.push(...fresh);
        this.more = page.more;
        this.mirror = page.mirror;
        this.plain = page.plain;
        this.loading = null;
        if (more) this.appendRows(fresh);
        else this.renderList();
        this.renderSummary();
        this.renderFoot();
        // a page the filters thinned out can leave the end in view: the next one, then
        this.empty = fresh.length ? 0 : this.empty + 1;
        requestAnimationFrame(() => {
          const foot = this.el.querySelector<HTMLElement>(".br-foot")!;
          const near = !this.el.hidden && foot.getBoundingClientRect().top < window.innerHeight + 600;
          if (near && this.more && !this.loading && this.empty < 3) this.load(true);
        });
      },
      (e) => {
        if (job !== this.job) return;
        this.loading = null;
        this.error = asApiError(e).message;
        if (!more) this.renderList();
        this.renderFoot();
      },
    );
  }

  /** "Only my maps": the same search over the library, a page at a time. */
  private loadMine(more: boolean): void {
    this.offline = false;
    this.loading = null;
    this.error = null;
    this.mirror = "";
    const from = more ? this.sets.length : 0;
    const all = mineFound(this.q);
    const page = all.slice(from, from + MINE_PAGE);
    this.sets = more ? [...this.sets, ...page] : page;
    this.more = this.sets.length < all.length;
    if (more) this.appendRows(page);
    else this.renderList();
    this.renderSummary();
    this.renderFoot();
  }

  private async refreshStatus(): Promise<void> {
    try {
      this.status = await api.lazerImportStatus();
    } catch {
      this.status = null;
    }
    this.renderLazer();
    for (const s of this.sets) this.renderAction(s.id);
    this.renderSummary();
  }

  // ── rendering ─────────────────────────────────────────────────────────

  private syncControls(): void {
    const mode = this.q.mode ?? -1;
    this.el.querySelectorAll<HTMLElement>(".lib-modes [data-mode]").forEach((b) => b.classList.toggle("active", +b.dataset.mode! === mode));
    const keys = this.el.querySelector<HTMLElement>(".lib-keys")!;
    keys.hidden = mode !== 3;
    keys.querySelectorAll<HTMLElement>("[data-keys]").forEach((b) => b.classList.toggle("active", this.q.keys.includes(+b.dataset.keys!)));
    const filters = (this.q.srMin !== null || this.q.srMax !== null ? 1 : 0) + (sameStatus(this.q.status, [1, 2, 4]) ? 0 : 1);
    const fb = this.el.querySelector<HTMLElement>(".br-filters-btn")!;
    fb.classList.toggle("active", filters > 0);
    fb.querySelector("span")!.textContent = filters ? `${t("Filters")} · ${filters}` : t("Filters");
  }

  /** Where the sets come from, how many, and adding all of them. */
  private renderSummary(): void {
    const el = this.el.querySelector<HTMLElement>(".br-summary")!;
    if (!this.sets.length) {
      el.innerHTML = "";
      return;
    }
    const fresh = this.addable();
    const order = !this.mirror ? `<span>${t("from your library")}</span>` : this.plain
      ? `<span data-tip="${t("osu.direct couldn't answer, so catboy.best did: its order, filtered here")}">${t("from {mirror}, in its own order", { mirror: esc(this.mirror) })}</span>`
      : `<span>${t("from {mirror}", { mirror: esc(this.mirror) })}</span>`;
    const ready = this.canAdd();
    el.innerHTML = `
      <span class="meta-line num"><span>${this.more ? tn(this.sets.length, "{n} set so far", "{n} sets so far") : tn(this.sets.length, "{n} set", "{n} sets")}</span>${order}</span>
      ${
        fresh.length
          ? `<button class="btn btn-sm br-add-all" type="button"${ready ? "" : ` disabled data-tip="${esc(this.lazerReason())}"`}>${icon("download")}<span>${fresh.length === 1 ? t("Add the new set") : t("Add all {n} new", { n: num(fresh.length) })}</span></button>`
          : ""
      }`;
  }

  /** Sets can be added: osu!lazer takes them, or they go into osu!stable (Add beatmaps' target). */
  private canAdd(): boolean {
    return importTarget() === "stable" || !!this.status?.ready || !!this.status?.handoff;
  }

  /** Why sets can't go into osu!lazer right now (the bar under the toolbar says it too). */
  private lazerReason(): string {
    const s = this.status;
    if (!s) return t("osu!mate couldn't check osu!lazer");
    if (s.reason === "running") return t("Close osu!lazer to add sets");
    return s.message ?? t("osu!lazer can't take sets right now");
  }

  private renderLazer(): void {
    const el = this.el.querySelector<HTMLElement>(".br-lazer")!;
    const s = this.status;
    if (!s || s.ready || s.handoff || importTarget() === "stable") {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const text =
      s.reason === "running"
        ? t("osu!lazer is open. osu!mate adds sets with lazer's own code while it's closed, so close it to add these.")
        : s.message ?? t("osu!lazer can't take sets right now.");
    el.innerHTML = `${icon("info")}<span>${esc(text)}</span>${s.reason === "running" ? `${closeLazerHtml()}<button class="btn btn-ghost btn-sm br-recheck" type="button">${t("Check again")}</button>` : ""}`;
  }

  private renderList(): void {
    this.stale = false;
    const list = this.el.querySelector<HTMLElement>(".br-list")!;
    this.renderSummary();
    // the first page's placeholders run to the bottom edge; the page doesn't scroll over them
    const first = !this.sets.length && this.loading === "first";
    // results after placeholders come in one by one; drawing the same ones again doesn't move them
    list.classList.toggle("arrive", !first && this.el.classList.contains("br-first"));
    this.el.classList.toggle("br-first", first);
    if (first) this.el.scrollTop = 0;
    if (!this.sets.length) {
      if (first) list.innerHTML = this.ghosts();
      else if (this.offline) list.innerHTML = `<div class="empty-state br-empty">${icon("search-duo")}<div class="empty-title">${t("Searching and downloading are online features")}</div><div class="empty-sub">${t("They're off. With their terms accepted, osu!mate searches the mirrors and downloads from them.")}</div><button class="btn btn-sm btn-primary br-online" type="button">${t("Turn them on")}</button></div>`;
      else if (this.error) list.innerHTML = `<div class="empty-state br-empty">${icon("alert")}<div class="empty-title">${t("The mirrors couldn't search")}</div><div class="empty-sub">${esc(this.error)}</div><button class="btn btn-sm br-retry" type="button">${t("Try again")}</button></div>`;
      else list.innerHTML = `<div class="empty-state br-empty">${icon("search-duo")}<div class="empty-title">${onlyMine() ? t("Nothing in your library matches.") : t("Nothing on the mirrors matches")}</div><div class="empty-sub">${t("Fewer filters, or other words, find more.")}</div></div>`;
      return;
    }
    const lib = libraryIndex();
    list.innerHTML = this.sets.map((s) => this.setHtml(s, lib)).join("");
    this.onPreview();
  }

  /** the first page: placeholders to the bottom edge */
  private ghosts(): string {
    const { cols, cardW } = gridOf(this.el.querySelector(".br-list")!.clientWidth || window.innerWidth);
    return ghostCards(cols * (Math.ceil(window.innerHeight / ((cardW * 9) / 16 + 91)) + 1));
  }

  private appendRows(sets: FoundSet[]): void {
    const lib = libraryIndex();
    this.el.querySelector(".br-list")!.insertAdjacentHTML("beforeend", sets.map((s) => this.setHtml(s, lib)).join(""));
    this.onPreview();
  }

  private renderFoot(): void {
    const foot = this.el.querySelector<HTMLElement>(".br-foot")!;
    if (this.loading === "more") foot.innerHTML = `<div class="map-grid br-ghosts">${ghostCards(gridOf(this.el.querySelector(".br-list")!.clientWidth).cols)}</div>`;
    else if (this.error && this.sets.length) foot.innerHTML = `<div class="br-foot-note">${icon("alert")}<span>${esc(this.error)}</span><button class="btn btn-ghost btn-sm br-retry" type="button">${t("Try again")}</button></div>`;
    else if (this.more) foot.innerHTML = `<button class="btn btn-ghost btn-sm br-more" type="button">${t("More")}</button>`;
    else foot.innerHTML = this.sets.length && this.mirror ? `<div class="br-foot-note">${t("That's every set the mirror found.")}</div>` : "";
  }

  private setHtml(s: FoundSet, lib: LibraryIndex): string {
    const unicode = store.prefs.unicode;
    const title = (unicode && s.titleUnicode) || s.title;
    const artist = (unicode && s.artistUnicode) || s.artist;
    const matched = s.maps.filter((m) => m.matches);
    const shown = matched.length ? matched : s.maps;
    const facts = [
      t("mapped by {mapper}", { mapper: s.creator }),
      s.ranked ? `${statusLabel(s.status)} ${date(s.ranked)}` : statusLabel(s.status),
      s.plays ? tn(s.plays, "{n} play", "{n} plays") : "",
      shown[0]?.bpm ? `${bpm(shown[0].bpm)} BPM` : "",
      lib.stable.has(s.id) && !lib.lazer.has(s.id) ? t("in osu!stable") : "",
    ].filter(Boolean);
    return onlineCard({
      set: s.id,
      title,
      artist,
      cls: "br-set",
      attrs: `data-set="${s.id}"`,
      badge: `<span class="img-badge card-badge" data-tip="${esc(facts.join(" · "))}">${esc(shown.length ? keysText(shown) : statusLabel(s.status))}</span>`,
      diffs: cardDiffs(shown.map((m) => m.sr)),
      over: `<div class="card-act">${this.actionHtml(s.id, lib)}</div>${previewButton()}`,
    });
  }

  /** What can be done with a set: open it, add it, or how its import goes. */
  private actionHtml(id: number, lib: LibraryIndex): string {
    if (have(lib, id)) return `<button class="btn btn-sm br-open" type="button" data-tip="${t("In library")}" aria-label="${t("In library")}">${icon("library")}</button>`;
    const st = setImportState(id);
    if (st && st.stage !== "error" && !(st.stage === "skipped" && st.message === "Cancelled")) return stateHtml(st);
    const ready = this.canAdd();
    const why = st?.stage === "error" ? t("Failed: {error}. Again?", { error: st.message ? fromRust(st.message) : t("unknown") }) : ready ? (importTarget() === "stable" ? t("Download it into osu!stable's Songs folder") : t("Download it and put it into osu!lazer")) : this.lazerReason();
    return `<button class="btn btn-sm br-add${st?.stage === "error" ? " failed" : ""}" type="button"${ready ? "" : " disabled"} data-tip="${esc(why)}">${icon(st?.stage === "error" ? "refresh" : "download")}<span>${st?.stage === "error" ? t("Again") : t("Add")}</span></button>`;
  }

  private renderAction(id: number): void {
    const el = this.el.querySelector<HTMLElement>(`.br-set[data-set="${id}"] .card-act`);
    if (el) el.innerHTML = this.actionHtml(id, libraryIndex());
    if (this.sets.length) this.renderSummary();
  }

  /** The sets on screen that can still be added. */
  private addable(): FoundSet[] {
    const lib = libraryIndex();
    return this.sets.filter((s) => {
      if (have(lib, s.id)) return false;
      const st = setImportState(s.id);
      return !st || st.stage === "error" || (st.stage === "skipped" && st.message === "Cancelled");
    });
  }

  /** `window`: open Add beatmaps on the import (a whole search); one set just follows along here */
  private add(sets: FoundSet[], window = false): void {
    if (!this.canAdd()) return void toast(this.lazerReason(), { kind: "danger", timeout: 3500 });
    const unicode = store.prefs.unicode;
    const how = importSets(sets.map((s) => ({ id: s.id, title: `${(unicode && s.artistUnicode) || s.artist} - ${(unicode && s.titleUnicode) || s.title}` })));
    for (const s of sets) this.renderAction(s.id);
    if (how === "none") return;
    if (window) openImport();
    else if (how === "queued") toast(t("Added after the import that's running"), { timeout: 2600 });
  }

  private async addAll(): Promise<void> {
    const sets = this.addable();
    if (!sets.length) return;
    if (sets.length >= ASK_FROM) {
      const ok = await uiConfirm(t("They download from the mirrors a few at a time and go into osu!lazer, which stays closed until they're in."), {
        title: tn(sets.length, "Add {n} set?", "Add {n} sets?"),
        confirmLabel: t("Add them"),
      });
      if (!ok) return;
    }
    this.add(sets, true);
  }

  /** The set's page: the library's own when it has it. */
  private view(s: FoundSet): void {
    rememberMap({ id: s.id, title: s.title, artist: s.artist, creator: s.creator, difficultyId: s.maps[0]?.id });
    if (have(libraryIndex(), s.id)) openLibrarySet(s.id);
    else go({ name: "online-set", set: s });
  }

  private surpriseMap(): void {
    const s = this.sets[Math.floor(Math.random() * this.sets.length)];
    if (!s) return void toast(t("Load some maps first."));
    this.view(s);
  }

  private surpriseSkin(): void {
    const playable = this.skinRows.filter((s) => s.playable);
    const rows = playable.length ? playable : this.skinRows;
    const pick = rows[Math.floor(Math.random() * rows.length)];
    if (!pick) return void toast(t("Load some skins first."));
    this.tryOut(rows, rows.indexOf(pick));
  }

  /** What doesn't narrow the page: surprises, what you looked at last, other catalogs. */
  private moreMenu(anchor: HTMLElement): void {
    const online = (url: string) => void needOnline().then((on) => { if (on) openPage(url); });
    if (!this.el.querySelector<HTMLElement>(".br-skins")!.hidden) {
      return void openMenu(anchor, [
        { label: t("Surprise me"), icon: "shuffle", hint: "R", action: () => this.surpriseSkin() },
        { label: t("Add a skin file to osu!"), icon: "folder", action: () => void addSkinFile() },
        { label: t("Share skin collection"), icon: "link", action: () => this.shareSkinCollection() },
        "sep",
        { label: t("More skins at osuck.net"), icon: "external", action: () => online("https://skins.osuck.net/") },
        { label: t("More skins at osuskins.net"), icon: "external", action: () => online("https://osuskins.net/") },
      ], { minWidth: 240 });
    }
    const recent = recentMaps().slice(0, 6);
    const entries: MenuEntry[] = [{ label: t("Surprise me"), icon: "shuffle", hint: "R", action: () => this.surpriseMap() }];
    if (recent.length) entries.push({ group: t("Recently viewed maps") }, ...recent.map((m) => ({
      label: `${m.artist} — ${m.title}`,
      action: () => {
        rememberMap(m);
        const s = this.sets.find((x) => x.id === m.id);
        if (s) this.view(s);
        else if (have(libraryIndex(), m.id)) openLibrarySet(m.id);
        else void openUrl(setUrl(m.id));
      },
    })));
    openMenu(anchor, entries, { minWidth: 260 });
  }

  private syncSkinMode(): void {
    this.el.querySelectorAll<HTMLElement>("[data-skin-mode]").forEach((b) => b.classList.toggle("active", b.dataset.skinMode === (this.skinMode ?? "")));
  }

  private async loadSkins(): Promise<void> {
    if (!(await needOnline())) return;
    const job = ++this.skinJob;
    this.skinBusy = true; this.skinError = ""; this.renderSkins();
    try { const rows = await api.searchSkinCatalog(this.skinQuery, this.skinMode); if (job !== this.skinJob) return; this.skinRows = rows; this.skinShown = SKIN_PAGE; for (const s of rows) this.skins.set(s.slug, s); }
    catch (e) { if (job !== this.skinJob) return; this.skinError = asApiError(e).message; }
    if (job !== this.skinJob) return;
    this.skinBusy = false; this.renderSkins();
  }

  /** `grid` false: only what you saved and looked at changed. */
  private renderSkins(grid = true): void {
    const host = this.el.querySelector<HTMLElement>(".br-skin-results"), recentHost = this.el.querySelector<HTMLElement>(".br-skin-recent");
    if (!host || !recentHost) return;
    const recent = recentSkins().slice(0, 6);
    const saved = skinCollection();
    const card = (s: CommunitySkin) => {
      if (!this.skins.has(s.slug)) this.skins.set(s.slug, s);
      const kept = saved.some((x) => x.slug === s.slug);
      return `
        <div class="card" data-skin-slug="${esc(s.slug)}" role="button" tabindex="0">
          <div class="card-art${s.preview ? "" : " img-missing"}">${s.preview ? `<img src="${esc(s.preview)}" alt="${esc(t("Preview of {name}", { name: s.name }))}" loading="lazy" decoding="async" />` : ""}
            <div class="card-act${kept ? " stays" : ""}">${skinButton(s.slug)}<button class="btn btn-sm" type="button" data-skin-save="${esc(s.slug)}" data-tip="${kept ? t("Remove from your collection") : t("Keep in your collection")}" aria-label="${kept ? t("Remove from your collection") : t("Keep in your collection")}">${icon(kept ? "heart-fill" : "heart")}</button></div>${s.playable ? `<span class="card-play" aria-hidden="true">${icon("play")}</span>` : ""}</div>
          <div class="card-title">${esc(s.name)}</div>
          <div class="card-sub">${esc(s.creator)}</div>
          <div class="card-diffs"><span class="card-strip"><span class="card-ver">${esc((s.modes?.length ?? 0) > 2 ? t("{n} modes", { n: s.modes!.length }) : (s.modes ?? []).join(" · "))}</span></span><span class="card-range num">${s.uses ? `${num(s.uses)} ${t("uses")}` : ""}</span></div>
        </div>`;
    };
    const rows = this.skinRows.filter((s) => s.playable || !this.skinPlayable);
    this.el.querySelector(".view-sub")!.textContent = this.skinRows.length ? tn(rows.length, "{n} skin", "{n} skins") : t("Community skins, to try on your own maps.");
    const section = (title: string, n: number, list: CommunitySkin[]) => (list.length ? `<section class="section"><h2 class="section-title">${title} <span class="section-count num">${n}</span></h2><div class="map-grid">${list.map(card).join("")}</div></section>` : "");
    recentHost.innerHTML = section(t("Your skin collection"), saved.length, saved.slice(0, 12)) + section(t("Recently viewed skins"), recent.length, recent);
    if (!grid) {
      host.querySelectorAll<HTMLElement>("[data-skin-save]").forEach((b) => {
        const kept = saved.some((x) => x.slug === b.dataset.skinSave);
        b.innerHTML = icon(kept ? "heart-fill" : "heart");
        b.dataset.tip = kept ? t("Remove from your collection") : t("Keep in your collection");
        b.setAttribute("aria-label", b.dataset.tip);
        b.parentElement!.classList.toggle("stays", kept);
      });
    } else if (this.skinBusy) host.innerHTML = `<div class="map-grid">${this.ghosts()}</div>`;
    else if (this.skinError) host.innerHTML = `<div class="empty-state br-empty">${icon("alert")}<div class="empty-title">${t("Could not load skins")}</div><div class="empty-sub">${esc(this.skinError)}</div><button class="btn btn-sm br-skin-retry" type="button">${t("Try again")}</button></div>`;
    else if (rows.length) host.innerHTML = `<div class="map-grid">${rows.slice(0, this.skinShown).map(card).join("")}</div>${rows.length > this.skinShown ? `<div class="br-foot"><button class="btn br-skin-more" type="button">${t("Show more")}</button></div>` : ""}`;
    else host.innerHTML = `<div class="empty-state br-empty">${icon("search-duo")}<div class="empty-title">${t("No skins match those filters.")}</div></div>`;
  }

  private openSkin(el: HTMLElement): void {
    // the arrows go through the list it was picked from, as it's shown
    const shown = [...el.closest(".map-grid")!.querySelectorAll<HTMLElement>("[data-skin-slug]")].map((c) => this.skins.get(c.dataset.skinSlug!)!);
    this.tryOut(shown, shown.findIndex((s) => s.slug === el.dataset.skinSlug));
  }

  private tryOut(skins: CommunitySkin[], at: number): void {
    void needOnline().then((on) => {
      if (!on) return;
      openSkinTryout(skins, at, (s) => {
        rememberSkin({ slug: s.slug, name: s.name, creator: s.creator, preview: s.preview });
        this.renderSkins(false);
      });
    });
  }

  private shareSkinCollection(): void {
    const rows = skinCollection().slice(0, 100);
    if (!rows.length) return void toast(t("Save a few skins first."));
    const links = rows.map((s) => `- [${s.name} — ${s.creator}](https://osuskins.org/skin/${s.slug})`).join("\n");
    void navigator.clipboard.writeText(`${t("osu! skin collection")}\n${links}`).then(() => toast(t("Skin links copied"), { kind: "success" }), () => toast(t("Couldn't access the clipboard"), { kind: "danger" }));
  }

  private menu(at: { x: number; y: number }, s: FoundSet): void {
    const lib = libraryIndex();
    const entries: MenuEntry[] = [];
    if (have(lib, s.id)) entries.push({ label: t("Open in library"), icon: "library", action: () => openLibrarySet(s.id) });
    else entries.push({ label: importTarget() === "stable" ? t("Add to osu!stable") : t("Add to osu!lazer"), icon: "download", disabled: !this.canAdd(), action: () => this.add([s]) });
    entries.push(
      { label: previewing(s.id) ? t("Stop the preview") : t("Play the preview"), icon: previewing(s.id) ? "pause" : "play", action: () => playPreview({ id: s.id }) },
      ...this.laterEntry(s),
      "sep",
      { label: t("View on osu! website"), icon: "external", action: () => void openUrl(setUrl(s.id)) },
      { label: t("Copy link"), icon: "link", action: () => void navigator.clipboard.writeText(setUrl(s.id)).then(() => toast(t("Link copied"), { kind: "success", timeout: 2000 })) },
    );
    openMenu(at, entries, { minWidth: 220 });
  }

  /** the hardest of the difficulties the search was for, onto the play-later list */
  private laterEntry(s: FoundSet): MenuEntry[] {
    const m = [...s.maps].filter((x) => x.matches).at(-1) ?? s.maps.at(-1);
    if (!m) return [];
    const later = { set: s.id, beatmap: m.id, title: s.title, artist: s.artist, version: m.version, sr: m.sr, mode: m.mode };
    return [{ label: t("Play later"), icon: "clock", hint: m.version.slice(0, 18), checked: isLater(later), action: () => void toast(toggleLater(later) ? t("On your play-later list") : t("Off your play-later list")) }];
  }

  private openFilters(anchor: HTMLElement): void {
    const q = this.q;
    const entries: MenuEntry[] = [{ group: t("Status") }];
    for (const s of STATUS_FILTERS) {
      entries.push({
        label: s.label,
        checked: s.values.every((v) => q.status.includes(v)),
        keepOpen: true,
        action: () => {
          const on = s.values.every((v) => q.status.includes(v));
          const set = new Set(q.status);
          for (const v of s.values) on ? set.delete(v) : set.add(v);
          q.status = [...set].sort((a, b) => a - b);
          this.syncControls();
          this.search();
          return !on;
        },
      });
    }
    const header = starField({ min: q.srMin ?? 0, max: q.srMax ?? Infinity }, ({ min, max }) => {
      q.srMin = min > 0 ? min : null;
      q.srMax = max === Infinity ? null : max;
      this.syncControls();
      this.search();
    });
    openMenu(anchor, entries, { minWidth: 260, header: header.el });
  }

  // ── input ─────────────────────────────────────────────────────────────

  private bind(): void {
    const input = this.el.querySelector<HTMLInputElement>(".br-map-content .br-search input")!;
    input.addEventListener("input", () => {
      clearTimeout(this.textTimer);
      this.textTimer = window.setTimeout(() => {
        if (input.value.trim() === this.q.text) return;
        this.q.text = input.value.trim();
        this.search();
      }, 450);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      clearTimeout(this.textTimer);
      this.q.text = input.value.trim();
      this.search();
    });

    this.el.addEventListener("click", (e) => {
      const target = e.target as Element;
      const more = target.closest<HTMLElement>(".br-menu");
      if (more) return this.moreMenu(more);
      const skinMode = target.closest<HTMLElement>("[data-skin-mode]");
      if (skinMode) {
        this.skinMode = skinMode.dataset.skinMode || null;
        saveSkinFilters({ query: this.skinQuery, mode: this.skinMode });
        this.syncSkinMode();
        return void this.loadSkins();
      }
      const save = target.closest<HTMLElement>("[data-skin-save]");
      const kept = save && this.skins.get(save.dataset.skinSave!);
      if (kept) {
        const added = toggleSkinCollection({ slug: kept.slug, name: kept.name, creator: kept.creator, preview: kept.preview });
        this.renderSkins(false);
        return void toast(added ? t("Added to your skin collection") : t("Removed from your skin collection"));
      }
      const wanted = target.closest<HTMLElement>("[data-skin-get]");
      const get = wanted && this.skins.get(wanted.dataset.skinGet!);
      if (get) return void getSkin(get, true);
      const skin = target.closest<HTMLElement>("[data-skin-slug]");
      if (skin) return this.openSkin(skin);
      const playableBtn = target.closest(".br-skin-playable");
      if (playableBtn) {
        this.skinPlayable = !this.skinPlayable;
        this.skinShown = SKIN_PAGE;
        playableBtn.classList.toggle("active", this.skinPlayable);
        playableBtn.setAttribute("aria-pressed", String(this.skinPlayable));
        return this.renderSkins();
      }
      if (target.closest(".br-skin-more")) {
        this.skinShown += SKIN_PAGE;
        return this.renderSkins();
      }
      if (target.closest(".br-skin-retry")) return void this.loadSkins();
      const mode = target.closest<HTMLElement>(".lib-modes [data-mode]");
      if (mode) {
        const m = +mode.dataset.mode!;
        this.q.mode = m < 0 ? null : m;
        if (m !== 3) this.q.keys = [];
        this.syncControls();
        return this.search();
      }
      const k = target.closest<HTMLElement>(".lib-keys [data-keys]");
      if (k) {
        const n = +k.dataset.keys!;
        this.q.keys = this.q.keys.includes(n) ? this.q.keys.filter((x) => x !== n) : [...this.q.keys, n].sort((a, b) => a - b);
        this.syncControls();
        return this.search();
      }
      if (target.closest(".br-filters-btn")) return this.openFilters(target.closest<HTMLElement>(".br-filters-btn")!);
      if (target.closest(".br-recheck")) return void this.refreshStatus();
      if (target.closest(".br-retry")) return this.load(this.sets.length > 0);
      if (target.closest(".br-online")) return void needOnline().then((on) => on && this.search());
      if (target.closest(".br-more")) return this.load(true);
      if (target.closest(".br-add-all")) return void this.addAll();
      const row = target.closest<HTMLElement>(".br-set");
      if (!row) return;
      const s = this.sets.find((x) => x.id === +row.dataset.set!);
      if (!s) return;
      if (target.closest(".br-play")) return playPreview({ id: s.id });
      if (target.closest(".br-add")) return this.add([s]);
      if (target.closest(".br-open")) return openLibrarySet(s.id);
      if (target.closest(".br-state")) return openImport();
      this.view(s);
    });
    this.el.addEventListener("keydown", (e) => {
      const row = e.target as HTMLElement;
      if (!row.matches(".card") || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      if (row.dataset.skinSlug) return this.openSkin(row);
      const s = this.sets.find((x) => x.id === +row.dataset.set!);
      if (!s) return;
      if (e.key === " ") playPreview({ id: s.id });
      else this.view(s);
    });
    this.el.addEventListener("contextmenu", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".br-set");
      const s = row && this.sets.find((x) => x.id === +row.dataset.set!);
      if (!s) return;
      e.preventDefault();
      this.menu({ x: e.clientX, y: e.clientY }, s);
    });
    wireCovers(this.el);
    this.el.querySelector<HTMLInputElement>(".br-skin-search")!.addEventListener("input", (e) => {
      this.skinQuery = (e.currentTarget as HTMLInputElement).value; saveSkinFilters({ query: this.skinQuery, mode: this.skinMode });
      clearTimeout(this.skinTimer); this.skinTimer = window.setTimeout(() => void this.loadSkins(), 350);
    });
    this.el.querySelector<HTMLInputElement>(".br-skin-search")!.addEventListener("keydown", (e) => { if (e.key === "Enter") void this.loadSkins(); });
  }

  destroy(): void {
    clearTimeout(this.textTimer);
    clearTimeout(this.skinTimer);
    window.removeEventListener("keydown", this.shortcut);
    this.io.disconnect();
    this.offs.forEach((f) => f());
    previewEvents.delete(this.onPreview);
    stopPreview();
    this.el.remove();
  }
}

/** cards added at a time with "Only my maps" */
const MINE_PAGE = 60;

/** The library's sets that fit a search, in the shape the mirrors' come in. Ones osu! doesn't know
 * have no page or cover there; the library page has them. */
function mineFound(q: MirrorQuery): FoundSet[] {
  const snap = store.snap;
  if (!snap || !store.index) return [];
  const found = filterLibrary(store.index, {
    ...DEFAULT_FILTER, text: q.text, mode: q.mode ?? -1, keys: q.keys, srMin: q.srMin ?? 0, srMax: q.srMax ?? Infinity,
    // the search's own default leaves nothing of the library out
    status: sameStatus(q.status, [1, 2, 4]) ? [] : q.status,
  });
  const seen = new Set<number>();
  const rows = found.sets.flatMap((r) => {
    const s = snap.sets[r.set];
    if (!s.onlineId || seen.has(s.onlineId)) return [];
    seen.add(s.onlineId);
    const maps = r.maps.map((i) => snap.maps[i]).sort((a, b) => a.sr - b.sr);
    const set: FoundSet = {
      id: s.onlineId, title: s.title, titleUnicode: s.titleUnicode, artist: s.artist, artistUnicode: s.artistUnicode, creator: s.creator,
      status: s.status, ranked: s.ranked, plays: 0, favourites: 0, video: false,
      maps: maps.map((m) => ({ id: m.onlineId ?? 0, mode: m.mode, version: m.version, sr: m.sr, cs: m.cs, ar: m.ar, od: m.od, bpm: m.bpm, length: m.length / 1000, circles: m.objects - m.holds, sliders: m.holds, matches: true })),
    };
    return [{ set, added: s.added ?? 0, plays: maps.reduce((n, m) => n + (m.best?.plays ?? 0), 0) }];
  });
  const by: Partial<Record<MirrorSort, (a: (typeof rows)[number], b: (typeof rows)[number]) => number>> = {
    ranked: (a, b) => (b.set.ranked ?? 0) - (a.set.ranked ?? 0),
    plays: (a, b) => b.plays - a.plays,
    stars: (a, b) => (a.set.maps[0]?.sr ?? 0) - (b.set.maps[0]?.sr ?? 0),
  };
  return rows.sort(by[q.sort] ?? ((a, b) => b.added - a.added)).map((r) => r.set);
}

interface LibraryIndex {
  lazer: Set<number>;
  stable: Set<number>;
}

/** The library's sets by osu!'s id: in lazer, and in osu!stable only. */
function libraryIndex(): LibraryIndex {
  const lazer = new Set<number>();
  const stable = new Set<number>();
  for (const s of store.snap?.sets ?? []) {
    if (!s.onlineId || !s.maps.length) continue;
    (s.from === "stable" ? stable : lazer).add(s.onlineId);
  }
  return { lazer, stable };
}

/** The target already has the set: lazer, or (going into stable) lazer or stable. */
function have(lib: LibraryIndex, id: number): boolean {
  return lib.lazer.has(id) || (importTarget() === "stable" && lib.stable.has(id));
}

/** lazer's copy of the set, else stable's */
function openLibrarySet(id: number): void {
  const sets = store.snap?.sets ?? [];
  let i = sets.findIndex((s) => s.onlineId === id && s.from !== "stable" && s.maps.length);
  if (i < 0) i = sets.findIndex((s) => s.onlineId === id && s.maps.length);
  if (i >= 0) openSet(i);
}

const sameStatus = (a: number[], b: number[]) => a.length === b.length && b.every((v) => a.includes(v));
/** A set on its way into osu!lazer: where it is (a click opens Add beatmaps). */
function stateHtml(st: SetImport): string {
  const share = st.total ? st.done / st.total : 0;
  const text: Record<SetImport["stage"], string> = {
    queued: t("Queued"),
    waiting: t("Waiting"),
    resolving: t("Waiting"),
    downloading: st.total ? pct(share, 0) : t("Downloading"),
    held: t("Mirrors busy"),
    ready: t("Downloaded"),
    importing: t("Importing"),
    done: t("Imported"),
    skipped: st.message ? fromRust(st.message) : t("Skipped"),
    error: t("Failed"),
  };
  const done = st.stage === "done" || st.stage === "skipped";
  const bar = st.stage === "downloading" && st.total ? `<i class="br-state-bar" style="--p:${Math.round(share * 100)}%"></i>` : "";
  return `<button class="br-state${done ? " done" : ""}" type="button" data-tip="${t("Open Add beatmaps")}">${done ? icon("check") : ""}<span>${esc(text[st.stage])}</span>${bar}</button>`;
}
