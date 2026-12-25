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
import { bpm, date, duration, esc, num, pct, srChip, statusLabel } from "../lib/format";
import { go, router } from "../lib/router";
import { events, store } from "../lib/store";
import type { FoundMap, FoundSet, LazerImportStatus, MirrorQuery, MirrorSort } from "../lib/types";
import { player } from "../player";
import { attachSegIndicator, createSelect, openMenu, toast, uiConfirm, type MenuEntry, type SelectOption } from "../ui/controls";
import { icon } from "../ui/icons";
import { closeLazerHtml, wireCloseLazer } from "../ui/osu-launch";
import { starRange } from "../ui/star-range";
import { openSet } from "./actions";
import { chooseImportTarget, importEvents, importSets, importTarget, openImport, setImportState, stableAllowed, type SetImport } from "./import";
import { fromRust, t, tn } from "../lib/i18n";
import { needOnline } from "../lib/consent";
import { browseFilters, recentMaps, recentSkins, rememberMap, rememberSkin, saveBrowseFilters, saveSkinFilters, skinCollection, skinFilters, toggleSkinCollection } from "../lib/browse-memory";

const MODES = [
  { mode: -1, label: t("All") },
  { mode: 0, label: "osu!" },
  { mode: 1, label: "taiko" },
  { mode: 2, label: "catch" },
  { mode: 3, label: "mania" },
];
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

/** difficulty chips in a row before "+n" */
const CHIPS = 6;
/** a whole search added at once from this many sets asks first */
const ASK_FROM = 10;

/** about a row's height plus the list's gap: how far apart the placeholders sit */
const GHOST_PITCH = 72;

/** Placeholder rows shaped like the sets that come: art, the three lines (in their own line heights), chips, the action. */
function ghostRows(n: number): string {
  const line = (cls: string, w: number) => `<span class="${cls} br-ghost-line">&#8203;<i class="skeleton" style="width:${w}%"></i></span>`;
  return Array.from({ length: n }, (_, i) =>
    `<div class="br-row br-ghost" aria-hidden="true"><span class="skeleton br-ghost-art"></span><span class="br-text">${line("t-title", 46 + ((i * 37) % 30))}${line("t-sub", 26 + ((i * 23) % 22))}${line("meta-line br-meta", 34 + ((i * 29) % 18))}</span><span class="skeleton br-ghost-chips"></span><span class="br-act"><span class="skeleton br-ghost-btn"></span></span></div>`,
  ).join("");
}

const cover = (set: number) => `https://assets.ppy.sh/beatmaps/${set}/covers/list.jpg`;
const setUrl = (set: number) => `https://osu.ppy.sh/beatmapsets/${set}`;

// ── previews (from the mirrors; one at a time, and never over the player) ──

let preview: { audio: HTMLAudioElement; set: number } | null = null;
const previewEvents: Set<() => void> = new Set();
const previewChanged = () => previewEvents.forEach((f) => f());

/** The sources a set's preview can come from, in turn. */
const previewSources = (s: FoundSet): string[] => [
  ...(s.maps[0] ? [`https://catboy.best/preview/audio/${s.maps[0].id}`] : []),
  `https://osu.direct/api/media/preview/set/${s.id}`,
];

function stopPreview(): void {
  if (!preview) return;
  preview.audio.pause();
  preview.audio.removeAttribute("src");
  preview.audio.load();
  preview = null;
  previewChanged();
}

function playPreview(s: FoundSet): void {
  if (preview?.set === s.id) return stopPreview();
  stopPreview();
  if (player.playing) player.toggle();
  const audio = new Audio();
  const v = store.prefs.volume;
  audio.volume = Math.max(0, Math.min(1, v * v));
  const sources = previewSources(s);
  let at = 0;
  const next = () => {
    if (preview?.audio !== audio) return;
    if (at >= sources.length) {
      stopPreview();
      toast(t("No mirror has a preview of this set"), { kind: "danger", timeout: 3000 });
      return;
    }
    audio.src = sources[at++];
    audio.play().catch(() => {});
  };
  audio.addEventListener("error", next);
  audio.addEventListener("ended", stopPreview);
  preview = { audio, set: s.id };
  next();
  previewChanged();
}

// the player starting stops a preview
player.bus.on("state", (playing) => {
  if (playing) stopPreview();
});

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
  /** sets whose difficulties are open */
  private open = new Set<number>();
  private status: LazerImportStatus | null = null;
  private textTimer = 0;
  /** pages in a row that added nothing (the next one isn't asked for by itself after a few) */
  private empty = 0;
  private io: IntersectionObserver;
  private offs: (() => void)[] = [];
  private skinQuery = "";
  private skinMode: string | null = null;
  private skinRows: { slug: string; name: string; creator: string; preview?: string; uses?: number; modes: string[] }[] = [];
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
      const rows = [...this.el.querySelectorAll<HTMLElement>(".br-row:not(.br-ghost)")];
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
        <div>
          <h1 class="view-title">${t("Browse")}</h1>
          <div class="view-sub"></div>
        </div>
        <div class="seg-pill br-target" aria-label="${t("Where the beatmaps go")}" hidden>
          <button type="button" data-target="lazer">osu!lazer</button>
          <button type="button" data-target="stable">osu!stable</button>
        </div>
      </header>
      <div class="seg-pill br-pages" role="tablist" aria-label="${t("Browse categories")}">
        <button type="button" class="active" data-page="maps">${t("Beatmaps")}</button>
        <button type="button" data-page="skins">${t("Skins")}</button>
      </div>
      <section class="br-skins" hidden>
        <div class="br-skin-intro"><h2>${t("Browse skins")}</h2><p>${t("Browse community skin catalogs. Downloads and creator credits are handled by each site.")}</p></div>
        <div class="br-skin-tools"><label class="br-search">${icon("search")}<input class="br-skin-search" type="search" placeholder="${t("Search skins by name or creator")}" aria-label="${t("Search skins")}" /></label><select class="br-skin-mode"><option value="">${t("All modes")}</option><option value="standard">osu!</option><option value="mania">mania</option><option value="taiko">taiko</option><option value="catch">catch</option></select><button class="btn btn-sm br-skin-surprise" type="button">${t("Surprise me")}</button><button class="btn btn-sm br-skin-share" type="button">${t("Share skin collection")}</button></div>
        <div class="br-skin-recent"></div><div class="br-skin-results"></div><div class="br-skin-credit">${t("Skin previews and creator links by osuskins.org. Download pages remain with the original source.")} <button class="btn btn-ghost btn-sm" type="button" data-skin-url="https://skins.osuck.net/">${t("More skins at osuck.net")}</button><button class="btn btn-ghost btn-sm" type="button" data-skin-url="https://osuskins.net/">${t("More skins at osuskins.net")}</button></div>
      </section>
      <div class="br-map-content">
      <div class="lib-toolbar br-toolbar">
        <label class="br-search">${icon("search")}<input type="search" spellcheck="false" placeholder="${t("Title, artist, mapper or tags")}" aria-label="${t("Search the mirrors")}" /></label>
        <div class="seg-pill lib-modes" role="tablist" aria-label="${t("Ruleset")}">
          ${MODES.map((m) => `<button type="button" data-mode="${m.mode}">${m.label}</button>`).join("")}
        </div>
        <div class="lib-keys" role="group" aria-label="${t("Keys")}">
          ${KEY_COUNTS.map((k) => `<button type="button" data-keys="${k}">${k}K</button>`).join("")}
        </div>
        <div class="br-refine">
          <button class="btn btn-ghost lib-filters-btn br-filters-btn" type="button">${icon("sliders")}<span>${t("Filters")}</span></button>
        </div>
      </div>
      <div class="br-extras"><button class="btn btn-sm br-surprise" type="button">${t("Surprise me")}</button><span class="br-shortcuts">/ ${t("search")} · J/K ${t("move")} · Space ${t("preview")} · R ${t("surprise")}</span></div>
      <div class="br-recent"></div>
      <div class="br-lazer" hidden></div>
      <div class="br-summary"></div>
      <div class="br-list"></div>
      <div class="br-foot"></div></div>`;
    wireCloseLazer(this.el.querySelector<HTMLElement>(".br-lazer")!, async () => {
      await this.refreshStatus();
      return this.status?.reason === "running";
    });
    const sort = createSelect(SORTS, this.q.sort, (v) => {
      this.q.sort = v;
      this.search();
    }, { prefix: t("Sort"), tip: t("Sort the sets by") });
    // what narrows and orders the search sits right with it
    this.el.querySelector(".br-refine")!.appendChild(sort.el);
    attachSegIndicator(this.el.querySelector(".lib-modes")!);
    attachSegIndicator(this.el.querySelector(".br-target")!);
    this.el.querySelector(".br-target")!.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-target]");
      if (b) void chooseImportTarget(b.dataset.target as "lazer" | "stable");
    });
    this.renderTarget();
    this.syncControls();
    this.el.querySelector<HTMLInputElement>(".br-map-content .br-search input")!.value = this.q.text;
    this.el.querySelector<HTMLInputElement>(".br-skin-search")!.value = this.skinQuery;
    this.el.querySelector<HTMLSelectElement>(".br-skin-mode")!.value = this.skinMode ?? "";
    this.bind();
    this.el.querySelector(".br-pages")!.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-page]");
      if (!b) {
        const site = (e.target as Element).closest<HTMLElement>("[data-skin-url]");
        if (site) void openUrl(site.dataset.skinUrl!);
        return;
      }
      const skins = b.dataset.page === "skins";
      this.el.querySelectorAll<HTMLElement>(".br-pages [data-page]").forEach((x) => x.classList.toggle("active", x === b));
      this.el.querySelector<HTMLElement>(".br-skins")!.hidden = !skins;
      this.el.querySelector<HTMLElement>(".br-map-content")!.hidden = skins;
      if (skins && !this.skinRows.length && !this.skinBusy) void this.loadSkins();
    });
    window.addEventListener("keydown", this.shortcut);
    this.renderRecentMaps();

    // the next page comes as the end of the list comes into view
    this.io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && this.more && !this.loading && !this.error) this.load(true);
    }, { rootMargin: "600px 0px" });
    this.io.observe(this.el.querySelector(".br-foot")!);

    this.offs.push(
      importEvents.on("set", (id) => this.renderAction(id)),
      importEvents.on("target", () => this.targetChanged()),
      events.on("status", () => this.renderTarget()),
      events.on("library", () => this.redraw()),
      events.on("importing", () => void this.refreshStatus()),
      events.on("prefs", (p) => {
        if ("unicode" in p) this.redraw();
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
    this.renderRecentMaps();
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

  private readonly onPreview = () => {
    for (const b of this.el.querySelectorAll<HTMLElement>(".br-play")) {
      const on = preview?.set === +b.closest<HTMLElement>("[data-set]")!.dataset.set!;
      b.classList.toggle("playing", on);
      b.setAttribute("aria-label", on ? t("Stop the preview") : t("Play the preview"));
      b.dataset.tip = on ? t("Stop the preview") : t("Play the preview");
    }
  };

  // ── searching ─────────────────────────────────────────────────────────

  private search(): void {
    this.q.page = 0;
    saveBrowseFilters({ ...this.q, page: 0 });
    this.open.clear();
    this.load(false);
  }

  private load(more: boolean): void {
    const job = ++this.job;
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
    const order = this.plain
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
      if (first) list.innerHTML = ghostRows(Math.ceil(window.innerHeight / GHOST_PITCH) + 1);
      else if (this.offline) list.innerHTML = `<div class="empty-state br-empty">${icon("search-duo")}<div class="empty-title">${t("Searching and downloading are online features")}</div><div class="empty-sub">${t("They're off. With their terms accepted, osu!mate searches the mirrors and downloads from them.")}</div><button class="btn btn-sm btn-primary br-online" type="button">${t("Turn them on")}</button></div>`;
      else if (this.error) list.innerHTML = `<div class="empty-state br-empty">${icon("alert")}<div class="empty-title">${t("The mirrors couldn't search")}</div><div class="empty-sub">${esc(this.error)}</div><button class="btn btn-sm br-retry" type="button">${t("Try again")}</button></div>`;
      else list.innerHTML = `<div class="empty-state br-empty">${icon("search-duo")}<div class="empty-title">${t("Nothing on the mirrors matches")}</div><div class="empty-sub">${t("Fewer filters, or other words, find more.")}</div></div>`;
      return;
    }
    const lib = libraryIndex();
    list.innerHTML = this.sets.map((s) => this.setHtml(s, lib)).join("");
    this.onPreview();
  }

  private appendRows(sets: FoundSet[]): void {
    const lib = libraryIndex();
    this.el.querySelector(".br-list")!.insertAdjacentHTML("beforeend", sets.map((s) => this.setHtml(s, lib)).join(""));
    this.onPreview();
  }

  private renderFoot(): void {
    const foot = this.el.querySelector<HTMLElement>(".br-foot")!;
    if (this.loading === "more") foot.innerHTML = `<div class="br-list br-ghosts">${ghostRows(2)}</div>`;
    else if (this.error && this.sets.length) foot.innerHTML = `<div class="br-foot-note">${icon("alert")}<span>${esc(this.error)}</span><button class="btn btn-ghost btn-sm br-retry" type="button">${t("Try again")}</button></div>`;
    else if (this.more) foot.innerHTML = `<button class="btn btn-ghost btn-sm br-more" type="button">${t("More")}</button>`;
    else foot.innerHTML = this.sets.length ? `<div class="br-foot-note">${t("That's every set the mirror found.")}</div>` : "";
  }

  private setHtml(s: FoundSet, lib: LibraryIndex): string {
    const unicode = store.prefs.unicode;
    const title = (unicode && s.titleUnicode) || s.title;
    const artist = (unicode && s.artistUnicode) || s.artist;
    const matched = s.maps.filter((m) => m.matches);
    const chips = matched
      .slice(0, CHIPS)
      .map((m) => `<span data-tip="${esc(diffTip(m))}">${srChip(m.sr)}</span>`)
      .join("");
    const meta = [
      s.ranked ? `${statusLabel(s.status)} ${date(s.ranked)}` : statusLabel(s.status),
      s.plays ? tn(s.plays, "{n} play", "{n} plays") : "",
      matched[0]?.bpm ? `${bpm(matched[0].bpm)} BPM` : "",
      lib.stable.has(s.id) && !lib.lazer.has(s.id) ? t("in osu!stable") : "",
    ].filter(Boolean);
    const open = this.open.has(s.id);
    return `
      <div class="br-set${open ? " open" : ""}" data-set="${s.id}" style="--br-cover:url('${cover(s.id)}')">
        <div class="br-row" role="button" tabindex="0" aria-expanded="${open}">
          <span class="br-art">
            <img src="${cover(s.id)}" alt="" loading="lazy" decoding="async" />
            <button class="br-play" type="button">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>
          </span>
          <div class="br-text">
            <div class="t-title">${esc(title)}</div>
            <div class="t-sub">${esc(artist)} · ${t("mapped by {mapper}", { mapper: esc(s.creator) })}</div>
            <div class="meta-line num br-meta">${meta.map((m) => `<span>${esc(m)}</span>`).join("")}</div>
          </div>
          <div class="br-chips">${chips}${matched.length > CHIPS ? `<span class="br-chips-more num">+${matched.length - CHIPS}</span>` : ""}</div>
          <div class="br-act">${this.actionHtml(s.id, lib)}</div>
        </div>
        ${open ? this.diffsHtml(s) : ""}
      </div>`;
  }

  /** A set's difficulties, the ones the search asks for first in strength. */
  private diffsHtml(s: FoundSet): string {
    return `<div class="br-diffs">${s.maps
      .map((m) => {
        const facts = [
          m.mode === 3 ? `${Math.round(m.cs)}K` : "",
          duration(m.length * 1000),
          `${bpm(m.bpm)} BPM`,
          m.mode === 0 || m.mode === 2 ? `AR ${trim(m.ar)} · CS ${trim(m.cs)}` : "",
          `OD ${trim(m.od)}`,
        ].filter(Boolean);
        return `<div class="br-diff${m.matches ? "" : " dim"}">${srChip(m.sr)}<span class="br-diff-name">${esc(m.version)}</span><span class="meta-line num">${facts.map((f) => `<span>${esc(f)}</span>`).join("")}</span></div>`;
      })
      .join("")}</div>`;
  }

  /** What can be done with a set: open it, add it, or how its import goes. */
  private actionHtml(id: number, lib: LibraryIndex): string {
    if (have(lib, id)) return `<button class="btn btn-ghost btn-sm br-open" type="button">${icon("library")}<span>${t("In library")}</span></button>`;
    const st = setImportState(id);
    if (st && st.stage !== "error" && !(st.stage === "skipped" && st.message === "Cancelled")) return stateHtml(st);
    const ready = this.canAdd();
    const why = st?.stage === "error" ? t("Failed: {error}. Again?", { error: st.message ? fromRust(st.message) : t("unknown") }) : ready ? (importTarget() === "stable" ? t("Download it into osu!stable's Songs folder") : t("Download it and put it into osu!lazer")) : this.lazerReason();
    return `<button class="btn btn-sm br-add${st?.stage === "error" ? " failed" : ""}" type="button"${ready ? "" : " disabled"} data-tip="${esc(why)}">${icon(st?.stage === "error" ? "refresh" : "download")}<span>${st?.stage === "error" ? t("Again") : t("Add")}</span></button>`;
  }

  private renderAction(id: number): void {
    const el = this.el.querySelector<HTMLElement>(`.br-set[data-set="${id}"] .br-act`);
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

  private toggle(id: number): void {
    const el = this.el.querySelector<HTMLElement>(`.br-set[data-set="${id}"]`);
    const s = this.sets.find((x) => x.id === id);
    if (!el || !s) return;
    const open = !this.open.has(id);
    if (open) this.open.add(id);
    else this.open.delete(id);
    el.classList.toggle("open", open);
    el.querySelector(".br-row")!.setAttribute("aria-expanded", String(open));
    el.querySelector(".br-diffs")?.remove();
    if (open) {
      el.insertAdjacentHTML("beforeend", this.diffsHtml(s));
      rememberMap({ id: s.id, title: s.title, artist: s.artist, creator: s.creator, difficultyId: s.maps[0]?.id });
      this.renderRecentMaps();
    }
  }

  private surpriseMap(): void {
    if (!this.sets.length) return void toast(t("Load some maps first."));
    const s = this.sets[Math.floor(Math.random() * this.sets.length)];
    if (!s) return;
    if (!this.open.has(s.id)) this.toggle(s.id);
    const row = this.el.querySelector<HTMLElement>(`.br-set[data-set="${s.id}"] .br-row`);
    row?.scrollIntoView({ behavior: "smooth", block: "center" }); row?.focus({ preventScroll: true });
  }

  private surpriseSkin(): void {
    const pick = this.skinRows[Math.floor(Math.random() * this.skinRows.length)];
    if (!pick) return void toast(t("Load some skins first."));
    rememberSkin({ slug: pick.slug, name: pick.name, creator: pick.creator, preview: pick.preview });
    this.renderSkins();
    void openUrl(`https://osuskins.org/skin/${encodeURIComponent(pick.slug)}`);
  }

  private renderRecentMaps(): void {
    const host = this.el.querySelector<HTMLElement>(".br-recent"); if (!host) return;
    const rows = recentMaps().slice(0, 5);
    host.innerHTML = rows.length ? `<section class="br-recent-box"><b>${t("Recently viewed maps")}</b><div class="br-recent-items">${rows.map((m) => `<div class="br-recent-item"><button class="br-recent-title" type="button" data-recent-view="${m.id}">${esc(m.artist)} — ${esc(m.title)}</button>${m.difficultyId ? `<button class="icon-btn sm" type="button" data-recent-preview="${m.difficultyId}" data-recent-set="${m.id}" data-recent-title="${esc(m.title)}" data-recent-artist="${esc(m.artist)}" aria-label="${t("Preview")}" data-tip="${t("Preview")}">${icon("play")}</button>` : ""}</div>`).join("")}</div></section>` : "";
  }

  private async loadSkins(): Promise<void> {
    if (!(await needOnline())) return;
    const job = ++this.skinJob;
    this.skinBusy = true; this.skinError = ""; this.renderSkins();
    try { const rows = await api.searchSkinCatalog(this.skinQuery, this.skinMode); if (job !== this.skinJob) return; this.skinRows = rows; }
    catch (e) { if (job !== this.skinJob) return; this.skinError = asApiError(e).message; }
    if (job !== this.skinJob) return;
    this.skinBusy = false; this.renderSkins();
  }

  private renderSkins(): void {
    const host = this.el.querySelector<HTMLElement>(".br-skin-results"), recentHost = this.el.querySelector<HTMLElement>(".br-skin-recent");
    if (!host || !recentHost) return;
    const recent = recentSkins().slice(0, 6);
    const saved = skinCollection();
    const savedCard = (s: { slug: string; name: string; creator: string; preview?: string }) => `<article class="panel br-skin-card">${s.preview ? `<button class="br-skin-preview" type="button" data-skin-slug="${esc(s.slug)}" data-skin-name="${esc(s.name)}" data-skin-creator="${esc(s.creator)}" data-skin-preview="${esc(s.preview)}"><img src="${esc(s.preview)}" alt="${t("Preview of {name}", { name: esc(s.name) })}" loading="lazy"></button>` : ""}<b>${esc(s.name)}</b><span>${esc(s.creator)}</span><button class="btn btn-ghost btn-sm" type="button" data-skin-save="${esc(s.slug)}" data-skin-name="${esc(s.name)}" data-skin-creator="${esc(s.creator)}" data-skin-preview="${esc(s.preview ?? "")}">${t("Remove from collection")}</button></article>`;
    recentHost.innerHTML = `${saved.length ? `<section class="br-recent-box"><b>${t("Your skin collection")} · ${saved.length}</b><div class="br-skin-grid">${saved.slice(0, 12).map(savedCard).join("")}</div></section>` : ""}${recent.length ? `<section class="br-recent-box"><b>${t("Recently viewed skins")}</b><div class="br-skin-grid">${recent.map((s) => `<button class="panel br-skin-card" type="button" data-skin-slug="${esc(s.slug)}" data-skin-name="${esc(s.name)}" data-skin-creator="${esc(s.creator)}" data-skin-preview="${esc(s.preview ?? "")}">${s.preview ? `<img src="${esc(s.preview)}" alt="${t("Preview of {name}", { name: esc(s.name) })}" loading="lazy">` : ""}<b>${esc(s.name)}</b><span>${esc(s.creator)}</span></button>`).join("")}</div></section>` : ""}`;
    if (this.skinBusy) { host.innerHTML = `<div class="panel br-skin-state">${t("Loading skins…")}</div>`; return; }
    if (this.skinError) { host.innerHTML = `<div class="panel br-skin-state">${t("Could not load skins")}: ${esc(this.skinError)} <button class="btn btn-sm br-skin-retry" type="button">${t("Try again")}</button></div>`; return; }
    host.innerHTML = this.skinRows.length ? `<div class="br-skin-grid">${this.skinRows.slice(0, 80).map((s) => `<article class="panel br-skin-card"><button class="br-skin-preview" type="button" data-skin-slug="${esc(s.slug)}" data-skin-name="${esc(s.name)}" data-skin-creator="${esc(s.creator)}" data-skin-preview="${esc(s.preview ?? "")}">${s.preview ? `<img src="${esc(s.preview)}" alt="${t("Preview of {name}", { name: esc(s.name) })}" loading="lazy">` : `<span>${t("Preview unavailable")}</span>`}</button><b>${esc(s.name)}</b><span>${esc(s.creator)}</span><small>${esc(s.modes.join(" · "))}${s.uses ? ` · ${num(s.uses)} ${t("uses")}` : ""}</small><div class="br-skin-actions"><button class="btn btn-sm" type="button" data-skin-slug="${esc(s.slug)}" data-skin-name="${esc(s.name)}" data-skin-creator="${esc(s.creator)}" data-skin-preview="${esc(s.preview ?? "")}">${t("Preview before download")}</button><button class="btn btn-ghost btn-sm" type="button" data-skin-save="${esc(s.slug)}" data-skin-name="${esc(s.name)}" data-skin-creator="${esc(s.creator)}" data-skin-preview="${esc(s.preview ?? "")}">${skinCollection().some((x) => x.slug === s.slug) ? t("Saved") : t("Save skin")}</button></div></article>`).join("")}</div>` : `<div class="panel br-skin-state">${t("No skins match those filters.")}</div>`;
  }

  private openSkin(el: HTMLElement): void {
    const slug = el.dataset.skinSlug!, name = el.dataset.skinName ?? "osu! skin", creator = el.dataset.skinCreator ?? "", preview = el.dataset.skinPreview || undefined;
    rememberSkin({ slug, name, creator, preview }); this.renderSkins();
    const url = `https://osuskins.org/skin/${encodeURIComponent(slug)}`;
    void needOnline().then((on) => {
      if (!on) return;
      document.querySelector<HTMLElement>(".br-skin-detail-backdrop")?.remove();
      const backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop dialog-backdrop br-skin-detail-backdrop";
      backdrop.innerHTML = `<section class="modal-panel br-skin-detail" role="dialog" aria-modal="true" aria-label="${esc(name)}">
        <header class="br-skin-detail-head"><div><b>${esc(name)}</b><span>${t("by {creator}", { creator: esc(creator) })}</span></div><div class="br-skin-detail-actions"><button class="btn btn-ghost btn-sm br-skin-test" type="button">${t("Test this skin")}</button><button class="icon-btn modal-close br-skin-detail-close" type="button" aria-label="${t("Close")}">${icon("x")}</button></div></header>
        <p class="br-skin-detail-note">${t("Browse the skin images and use its playable preview below. The preview runs with the skin's own elements.")}</p>
        <iframe class="br-skin-detail-frame" src="${url}" title="${t("Images and playable preview for {name}", { name: esc(name) })}" allow="autoplay; fullscreen" referrerpolicy="no-referrer"></iframe>
      </section>`;
      document.body.appendChild(backdrop);
      const frame = backdrop.querySelector<HTMLIFrameElement>("iframe")!;
      const close = () => { frame.src = "about:blank"; backdrop.remove(); document.removeEventListener("keydown", onKey); };
      const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
      backdrop.addEventListener("click", (event) => { if (event.target === backdrop || (event.target as Element).closest(".br-skin-detail-close")) close(); });
      backdrop.querySelector(".br-skin-test")!.addEventListener("click", () => void openUrl(url));
      document.addEventListener("keydown", onKey);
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
      { label: preview?.set === s.id ? t("Stop the preview") : t("Play the preview"), icon: preview?.set === s.id ? "pause" : "play", action: () => playPreview(s) },
      "sep",
      { label: t("View on osu! website"), icon: "external", action: () => void openUrl(setUrl(s.id)) },
      { label: t("Copy link"), icon: "link", action: () => void navigator.clipboard.writeText(setUrl(s.id)).then(() => toast(t("Link copied"), { kind: "success", timeout: 2000 })) },
    );
    openMenu(at, entries, { minWidth: 220 });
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
    const header = starRange({ min: q.srMin ?? 0, max: q.srMax ?? Infinity }, (min, max) => {
      q.srMin = min > 0 ? min : null;
      q.srMax = max === Infinity ? null : max;
      this.syncControls();
      this.search();
    });
    openMenu(anchor, entries, { minWidth: 260, className: "filters-menu", header });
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
      const externalSkinSite = target.closest<HTMLElement>("[data-skin-url]");
      if (externalSkinSite) return void needOnline().then((on) => { if (on) void openUrl(externalSkinSite.dataset.skinUrl!); });
      const savedSkin = target.closest<HTMLElement>("[data-skin-save]");
      if (savedSkin) {
        const added = toggleSkinCollection({ slug: savedSkin.dataset.skinSave!, name: savedSkin.dataset.skinName ?? "osu! skin", creator: savedSkin.dataset.skinCreator ?? "", preview: savedSkin.dataset.skinPreview || undefined });
        this.renderSkins(); toast(added ? t("Added to your skin collection") : t("Removed from your skin collection")); return;
      }
      const skin = target.closest<HTMLElement>("[data-skin-slug]");
      if (skin) return this.openSkin(skin);
      if (target.closest(".br-skin-surprise")) {
        return this.surpriseSkin();
      }
      if (target.closest(".br-skin-share")) return this.shareSkinCollection();
      if (target.closest(".br-skin-retry")) return void this.loadSkins();
      if (target.closest(".br-surprise")) return this.surpriseMap();
      const recentPreview = target.closest<HTMLElement>("[data-recent-preview]");
      if (recentPreview) {
        const fake = { id: Number(recentPreview.dataset.recentSet), title: recentPreview.dataset.recentTitle!, artist: recentPreview.dataset.recentArtist!, creator: "", status: 1, plays: 0, favourites: 0, video: false, maps: [{ id: Number(recentPreview.dataset.recentPreview), matches: true }] } as unknown as FoundSet;
        return playPreview(fake);
      }
      const recentView = target.closest<HTMLElement>("[data-recent-view]");
      if (recentView) {
        const row = recentMaps().find((m) => m.id === Number(recentView.dataset.recentView));
        if (row) { rememberMap(row); this.renderRecentMaps(); }
        return void openUrl(setUrl(Number(recentView.dataset.recentView)));
      }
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
      if (target.closest(".br-play")) return playPreview(s);
      if (target.closest(".br-add")) return this.add([s]);
      if (target.closest(".br-open")) return openLibrarySet(s.id);
      if (target.closest(".br-state")) return openImport();
      if (target.closest(".br-row")) {
        if (have(libraryIndex(), s.id)) openLibrarySet(s.id);
        else go({ name: "online-set", set: s });
      }
    });
    this.el.addEventListener("keydown", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".br-row");
      if (!row || e.target !== row || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      const id = +row.closest<HTMLElement>(".br-set")!.dataset.set!;
      if (e.key === " ") { const s = this.sets.find((x) => x.id === id); if (s) playPreview(s); }
      else { const s = this.sets.find((x) => x.id === id); if (s) { if (have(libraryIndex(), s.id)) openLibrarySet(s.id); else go({ name: "online-set", set: s }); } }
    });
    this.el.addEventListener("contextmenu", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".br-set");
      const s = row && this.sets.find((x) => x.id === +row.dataset.set!);
      if (!s) return;
      e.preventDefault();
      this.menu({ x: e.clientX, y: e.clientY }, s);
    });
    // a cover that won't load leaves the placeholder
    this.el.addEventListener(
      "error",
      (e) => {
        const img = e.target as HTMLElement;
        if (img.tagName !== "IMG") return;
        img.parentElement?.classList.add("img-missing");
        img.remove();
      },
      true,
    );
    this.el.querySelector<HTMLInputElement>(".br-skin-search")!.addEventListener("input", (e) => {
      this.skinQuery = (e.currentTarget as HTMLInputElement).value; saveSkinFilters({ query: this.skinQuery, mode: this.skinMode });
      clearTimeout(this.skinTimer); this.skinTimer = window.setTimeout(() => void this.loadSkins(), 350);
    });
    this.el.querySelector<HTMLInputElement>(".br-skin-search")!.addEventListener("keydown", (e) => { if (e.key === "Enter") void this.loadSkins(); });
    this.el.querySelector<HTMLSelectElement>(".br-skin-mode")!.addEventListener("change", (e) => { this.skinMode = (e.currentTarget as HTMLSelectElement).value || null; saveSkinFilters({ query: this.skinQuery, mode: this.skinMode }); void this.loadSkins(); });
    window.addEventListener("keydown", this.shortcut);
    this.renderRecentMaps();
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
const trim = (v: number) => String(Math.round(v * 10) / 10);

function diffTip(m: FoundMap): string {
  return `${m.mode === 3 ? `${Math.round(m.cs)}K · ` : ""}${m.version}`;
}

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
