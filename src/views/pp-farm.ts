import { needOnline } from "../lib/consent";
import { duration, esc, num, srColor, stars } from "../lib/format";
import { t } from "../lib/i18n";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openFromOsu } from "./actions";
import { openImport } from "./import";
import { ghostCards, gridOf, onlineCard, previewButton, wireCovers } from "../ui/cards";
import { type IconName, icon } from "../ui/icons";
import { playPreview, previewEvents, stopPreview, syncPreviews } from "../ui/preview";
import { attachSegIndicator, createSelect, openMenu, toast, type MenuEntry, type SelectHandle } from "../ui/controls";
import { keepSearch, lastSearch, recentMaps, rememberMap } from "../lib/browse-memory";
import { go } from "../lib/router";
import { historyNow, mapIndexOf } from "../lib/history";
import { isLater, toggleLater } from "../lib/kept";
import { suits, filterCatalog, RANGE_KEYS, type PpMap, type PpSort, type RangeFilters, type RangeKey } from "../lib/pp-catalog";
import { events, setPrefs, store } from "../lib/store";
import { loadCatalog, onlyMine } from "../lib/web-maps";
import { mineChip } from "../ui/mine-chip";

const MODS = [["Any", null], ["NM", 0], ["HD", 8], ["HR", 16], ["DT", 64], ["HDDT", 72], ["HRDT", 80], ["FL", 1024]] as const;
const EMPTY_RANGES: RangeFilters = { pp: ["", ""], length: ["", ""], bpm: ["", ""], stars: ["", ""], ar: ["", ""], cs: ["", ""], od: ["", ""], hp: ["", ""] };
/** cards on a page: whole rows at two, three, four and six across */
const PAGE = 48;

export class PpFarmView {
  readonly el = document.createElement("section");
  private mode = 0;
  private mod: number | null = null;
  private query = "";
  private sort: PpSort = "farm";
  private rows: PpMap[] = [];
  private loading = false;
  private error = "";
  private filtersOpen = false;
  private ranges: RangeFilters = { ...EMPTY_RANGES };
  private page = 0;
  /** only what suits the player's level (lib/pp-catalog suits) */
  private forMe = false;
  /** only what isn't in the library */
  private missing = false;
  private sortSelect!: SelectHandle<PpSort>;
  constructor() {
    Object.assign(this, { mode: 0, mod: null, query: "", sort: "farm", filtersOpen: false, ranges: EMPTY_RANGES, ...lastSearch("pp") });
    this.ranges = { ...EMPTY_RANGES, ...(this.ranges ?? {}) };
    this.el.className = "view pp-farm-view";
    this.build();
    this.render();
    this.el.addEventListener("click", (event) => {
      const target = event.target as Element;
      const mode = target.closest<HTMLElement>("[data-mode]");
      if (mode) { this.mode = Number(mode.dataset.mode); this.rows = []; this.changed(); void this.fetchMaps(); return; }
      const mod = target.closest<HTMLElement>("[data-mod]");
      if (mod) { const n = mod.dataset.mod!; this.mod = n === "any" ? null : Number(n); return this.changed(); }
      const chip = target.closest<HTMLElement>("[data-chip]")?.dataset.chip as "forMe" | "missing" | undefined;
      if (chip) {
        if (chip === "forMe" && !this.me()) return void toast(t("osu!mate needs your top plays for this. Log in with osu! and sync your scores."));
        this[chip] = !this[chip];
        // both at once would leave nothing
        if (this.missing && onlyMine()) setPrefs({ onlyMine: false });
        return this.changed();
      }
      if (target.closest(".pp-filter-toggle")) { this.filtersOpen = !this.filtersOpen; this.persist(); return this.syncControls(); }
      if (target.closest(".pp-reset")) return this.reset();
      if (target.closest("[data-only-me]")) {
        const me = this.forMe;
        this.reset();
        if (me) { this.forMe = true; this.changed(); }
        return;
      }
      const menu = target.closest<HTMLElement>(".pp-menu");
      if (menu) return this.moreMenu(menu);
      if (target.closest(".pp-refresh")) return void this.fetchMaps();
      if (target.closest(".pp-online")) return void needOnline().then((on) => { if (on) void this.fetchMaps(); });
      const pager = target.closest<HTMLElement>("[data-pp-page]");
      if (pager) { this.page = Number(pager.dataset.ppPage); this.renderRows(); this.el.scrollTop = 0; return; }
      const add = target.closest<HTMLElement>("[data-add-set]");
      if (add) return void openImport(`https://osu.ppy.sh/beatmapsets/${add.dataset.addSet}`);
      const card = target.closest<HTMLElement>("[data-view-map]");
      if (card && target.closest(".br-play")) return playPreview({ id: Number(card.dataset.set) });
      if (card) this.openCard(card);
    });
    this.el.addEventListener("keydown", (e) => {
      const card = e.target as HTMLElement;
      if (!card.dataset.viewMap || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      this.openCard(card);
    });
    this.el.addEventListener("input", (event) => {
      const target = event.target as Element;
      const input = target.closest<HTMLInputElement>(".pp-query");
      if (input) { this.query = input.value; return this.changed(); }
      const range = target.closest<HTMLInputElement>("[data-range]");
      if (range) { this.ranges[range.dataset.range as RangeKey][Number(range.dataset.side) as 0 | 1] = range.value; this.changed(); }
    });
    this.el.addEventListener("contextmenu", (e) => {
      const card = (e.target as Element).closest<HTMLElement>("[data-view-map]");
      const r = card && this.rows.find((x) => x.beatmap === Number(card.dataset.viewMap));
      if (!r) return;
      e.preventDefault();
      const later = { set: r.set, beatmap: r.beatmap, title: r.title, artist: r.artist, version: r.version, sr: r.stars, mode: this.mode };
      openMenu({ x: e.clientX, y: e.clientY }, [
        { label: t("Play later"), icon: "clock", checked: isLater(later), action: () => void toast(toggleLater(later) ? t("On your play-later list") : t("Off your play-later list")) },
        { label: t("View on osu! website"), icon: "external", action: () => void openUrl(`https://osu.ppy.sh/beatmaps/${r.beatmap}`) },
      ], { minWidth: 220 });
    });
    wireCovers(this.el);
    previewEvents.add(this.onPreview);
    this.off = events.on("prefs", (p) => {
      if (!("onlyMine" in p)) return;
      if (onlyMine()) this.missing = false;
      this.changed();
    });
  }
  private readonly off: () => void;
  shown(): void {
    if (!this.rows.length && !this.loading) void this.fetchMaps();
  }
  hidden(): void { stopPreview(); }
  destroy(): void { this.hidden(); previewEvents.delete(this.onPreview); this.off(); }
  private readonly onPreview = () => syncPreviews(this.el);
  private persist(): void { keepSearch("pp", { mode: this.mode, mod: this.mod, query: this.query, sort: this.sort, filtersOpen: this.filtersOpen, ranges: this.ranges }); }
  private filteredRows(): PpMap[] {
    return filterCatalog(this.rows, { mod: this.mod, query: this.query, ranges: this.ranges, sort: this.sort, keep: this.keeps() });
  }
  /** What the player is after, from their top plays in this ruleset; null without enough of them. */
  private me(): { usual: number; peak: number; done: Set<number> } | null {
    const h = historyNow();
    const top = (h?.plays ?? []).filter((p) => p.mode === this.mode && p.pp && p.top !== undefined && !p.failed).sort((a, b) => b.pp! - a.pp!);
    if (top.length < 10) return null;
    const snap = store.snap;
    const srs = top.slice(0, 50).flatMap((p) => { const m = snap?.maps[mapIndexOf(p.map) ?? -1]; const sr = m?.sr ?? (p.beatmap !== undefined ? h!.beatmaps[p.beatmap]?.sr : undefined); return sr ? [sr] : []; }).sort((a, b) => b - a);
    return { usual: top.slice(0, 20).reduce((s, p) => s + p.pp!, 0) / Math.min(20, top.length), peak: srs[Math.floor(srs.length * 0.1)] ?? 10, done: new Set(top.flatMap((p) => p.beatmapId ?? [])) };
  }
  private keeps(): ((r: PpMap) => boolean) | null {
    const me = this.forMe ? this.me() : null;
    const fit = me && suits(me);
    const mine = onlyMine();
    const have = this.missing || mine ? new Set((store.snap?.sets ?? []).filter((s) => s.onlineId && s.maps.length).map((s) => s.onlineId)) : null;
    return fit || have ? (r) => (!fit || fit(r)) && (!have || have.has(r.set) === mine) : null;
  }
  private shareFiltered(): void {
    const rows = this.filteredRows().slice(0, 20);
    if (!rows.length) return void toast(t("No maps match those filters."));
    const text = rows.map((r) => `- [${r.artist} — ${r.title} [${r.version}]](https://osu.ppy.sh/beatmapsets/${r.set})`).join("\n");
    void navigator.clipboard.writeText(`${t("PP practice picks")}\n${text}`).then(() => toast(t("Map links copied"), { kind: "success" }), () => toast(t("Couldn't access the clipboard"), { kind: "danger" }));
  }
  private async fetchMaps(): Promise<void> {
    const requestedMode = this.mode;
    if (!(await needOnline())) { this.error = "offline"; this.render(); return; }
    this.loading = true; this.error = ""; this.render();
    try {
      const rows = await loadCatalog(requestedMode);
      if (requestedMode !== this.mode) return;
      this.rows = rows;
      this.error = "";
    } catch (e) { if (requestedMode !== this.mode) return; this.error = e instanceof Error ? e.message : String(e); }
    if (requestedMode !== this.mode) return;
    this.loading = false; this.render();
  }
  /** The page's frame, the same as the library's: title, tools, filters, covers. */
  private build(): void {
    const range = (key: RangeKey) => {
      const label = key === "pp" ? t("Catalog pp99") : key === "length" ? t("Length") : key === "bpm" ? "BPM" : key === "stars" ? t("Stars") : key.toUpperCase();
      const time = key === "length";
      const kind = time ? 'type="text" inputmode="numeric"' : `type="number" step="${key === "pp" || key === "bpm" ? "1" : "0.1"}"`;
      const input = (side: 0 | 1, name: string) => `<input ${kind} data-range="${key}" data-side="${side}" placeholder="${time ? "0:00" : name}" aria-label="${label} ${name}">`;
      return `<label class="pp-range-field"><span>${label}</span><div>${input(0, t("Min"))}${input(1, t("Max"))}</div></label>`;
    };
    this.el.innerHTML = `
      <header class="view-head">
        <div class="view-head-text"><h1 class="view-title">${t("PP maps")}</h1><div class="view-sub num"></div></div>
        <div class="view-tools">
          <button class="icon-btn pp-menu" type="button" aria-label="${t("More")}" data-tip="${t("More")}">${icon("more-vert")}</button>
          <span class="pp-sort-host"></span>
        </div>
      </header>
      <div class="lib-toolbar">
        <div class="seg-pill pp-modes" role="tablist" aria-label="${t("Ruleset")}">${["osu!", "taiko", "catch", "mania"].map((x, i) => `<button type="button" data-mode="${i}">${x}</button>`).join("")}</div>
        <div class="seg-pill pp-mods" role="tablist" aria-label="${t("Mods")}">${MODS.map(([label, value]) => `<button type="button" data-mod="${value ?? "any"}">${label}</button>`).join("")}</div>
        <span class="lib-toolbar-gap"></span>
        <label class="br-search">${icon("search")}<input class="pp-query" type="search" spellcheck="false" value="${esc(this.query)}" placeholder="${t("Search title or artist")}" aria-label="${t("Search title or artist")}" /></label>
        <button class="chip-toggle" type="button" data-chip="forMe" data-tip="${t("Worth about as much as your top plays, or a bit more, and no harder than what you pass")}">${icon("radar")}${t("For me")}</button>
        ${mineChip()}
        <button class="chip-toggle" type="button" data-chip="missing">${t("Not in library")}</button>
        <button class="btn btn-ghost lib-filters-btn pp-filter-toggle" type="button">${icon("sliders")}<span>${t("Filters")}</span></button>
      </div>
      <section class="panel pp-full-filters" aria-label="${t("Full filters")}" hidden>
        <div class="pp-range-grid">${RANGE_KEYS.map(range).join("")}</div>
        <div class="pp-filter-foot"><span>${t("Filters apply to the live PP catalog. Ranking dates are not included in its public data feed.")}</span><button class="btn btn-ghost btn-sm pp-reset" type="button">${t("Reset filters")}</button></div>
      </section>
      <div class="pp-results"></div>
      <div class="page-credit">${t("Map data by osu! PP Calculator (osu-pps). Data refreshes from its public map catalog.")} ${t("Catalog pp99 values are supplied by osu-pps; they are not calculated from your plays.")}</div>`;
    this.sortSelect = createSelect<PpSort>(
      [
        { value: "farm", label: t("Farmable first (recommended)") },
        { value: "pp", label: t("Highest pp first") },
        { value: "stars", label: t("Lower stars first") },
      ],
      this.sort,
      (v) => { this.sort = v; this.changed(); },
      { prefix: t("Sort") },
    );
    this.el.querySelector(".pp-sort-host")!.replaceWith(this.sortSelect.el);
    this.syncControls();
    attachSegIndicator(this.el.querySelector(".pp-modes")!);
    attachSegIndicator(this.el.querySelector(".pp-mods")!);
  }
  private syncControls(): void {
    this.el.querySelectorAll<HTMLElement>("[data-mode]").forEach((b) => b.classList.toggle("active", Number(b.dataset.mode) === this.mode));
    this.el.querySelectorAll<HTMLElement>("[data-mod]").forEach((b) => b.classList.toggle("active", b.dataset.mod === String(this.mod ?? "any")));
    this.el.querySelectorAll<HTMLInputElement>("[data-range]").forEach((i) => {
      const v = this.ranges[i.dataset.range as RangeKey][Number(i.dataset.side) as 0 | 1];
      if (i.value !== v) i.value = v;
    });
    this.el.querySelectorAll<HTMLElement>("[data-chip]").forEach((b) => {
      const on = this[b.dataset.chip as "forMe" | "missing"];
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    const n = RANGE_KEYS.filter((k) => this.ranges[k].some(Boolean)).length;
    const button = this.el.querySelector<HTMLElement>(".pp-filter-toggle")!;
    button.classList.toggle("active", n > 0 || this.filtersOpen);
    button.setAttribute("aria-expanded", String(this.filtersOpen));
    button.querySelector("span")!.textContent = n ? `${t("Filters")} · ${n}` : t("Filters");
    this.el.querySelector<HTMLElement>(".pp-full-filters")!.hidden = !this.filtersOpen;
  }
  private changed(): void {
    this.page = 0;
    this.persist();
    this.render();
  }
  private reset(): void {
    this.query = ""; this.mod = null; this.sort = "farm"; this.forMe = this.missing = false;
    this.ranges = Object.fromEntries(RANGE_KEYS.map((k) => [k, ["", ""]])) as RangeFilters;
    this.el.querySelector<HTMLInputElement>(".pp-query")!.value = "";
    this.sortSelect.value = "farm";
    if (onlyMine()) return setPrefs({ onlyMine: false });
    this.changed();
  }
  private render(): void {
    this.syncControls();
    this.renderRows();
  }
  /** What doesn't narrow the page, as on Browse. */
  private moreMenu(anchor: HTMLElement): void {
    const recent = recentMaps().slice(0, 6);
    const entries: MenuEntry[] = [
      { label: t("Surprise me"), icon: "shuffle", action: () => { const rows = this.filteredRows(); const r = rows[Math.floor(Math.random() * rows.length)]; if (r) this.openDetails(r); } },
      { label: t("Share filtered maps"), icon: "link", action: () => this.shareFiltered() },
      { label: t("Source and full filters"), icon: "external", action: () => void needOnline().then((on) => { if (on) void openUrl("https://osu-pps.com/#/osu/maps"); }) },
    ];
    if (recent.length) entries.push({ group: t("Recently viewed maps") }, ...recent.map((m) => ({
      label: `${m.artist} — ${m.title}`,
      action: () => {
        const r = this.rows.find((x) => x.beatmap === m.difficultyId) ?? this.rows.find((x) => x.set === m.id);
        if (r) this.openDetails(r);
        else void openFromOsu({ set: m.id, map: m.difficultyId });
      },
    })));
    openMenu(anchor, entries, { minWidth: 260 });
  }
  private renderRows(): void {
    const host = this.el.querySelector<HTMLElement>(".pp-results")!;
    const sub = this.el.querySelector<HTMLElement>(".view-sub")!;
    const { cols, cardW } = gridOf(host.clientWidth || window.innerWidth);
    const empty = (ic: IconName, title: string, text = "", button = "") => {
      sub.textContent = t("Find ranked maps with strong pp potential, then add a set to your library.");
      host.innerHTML = `<div class="empty-state br-empty">${icon(ic)}<div class="empty-title">${title}</div>${text ? `<div class="empty-sub">${esc(text)}</div>` : ""}${button}</div>`;
    };
    if (this.loading) {
      sub.textContent = t("Loading pp map data…");
      host.innerHTML = `<div class="map-grid">${ghostCards(cols * (Math.ceil(window.innerHeight / ((cardW * 9) / 16 + 91)) + 1))}</div>`;
      return;
    }
    if (this.error === "offline") return empty("search-duo", t("Online map data is turned off."), "", `<button class="btn btn-sm btn-primary pp-online" type="button">${t("Turn them on")}</button>`);
    if (this.error) return empty("alert", t("Could not load pp maps"), this.error, `<button class="btn btn-sm pp-refresh" type="button">${t("Try again")}</button>`);
    const rows = this.filteredRows();
    if (!rows.length) return empty("search-duo", t("No maps match those filters."), this.forMe ? t("“For me” and your filters both count.") : "", `<button class="btn btn-sm" type="button" data-only-me>${this.forMe ? t("Only “For me”") : t("Reset filters")}</button>`);
    const pageCount = Math.ceil(rows.length / PAGE);
    this.page = Math.min(this.page, pageCount - 1);
    sub.textContent = `${num(rows.length)} ${t("maps")}`;
    const have = new Set((store.snap?.sets ?? []).filter((s) => s.onlineId && s.maps.length).map((s) => s.onlineId));
    host.innerHTML = `<div class="map-grid">${rows.slice(this.page * PAGE, (this.page + 1) * PAGE).map((r) => this.cardHtml(r, have.has(r.set))).join("")}</div>${
      pageCount > 1
        ? `<nav class="pp-pagination" aria-label="${t("Map pages")}"><button class="btn btn-ghost btn-sm" data-pp-page="${this.page - 1}" type="button" ${this.page === 0 ? "disabled" : ""}>${t("Previous page")}</button><span class="num">${t("Page {n} of {total}", { n: this.page + 1, total: pageCount })}</span><button class="btn btn-ghost btn-sm" data-pp-page="${this.page + 1}" type="button" ${this.page >= pageCount - 1 ? "disabled" : ""}>${t("Next page")}</button></nav>`
        : ""
    }`;
    this.onPreview();
  }
  private cardHtml(r: PpMap, owned: boolean): string {
    const facts = [t("Catalog pp99"), `${Math.round(r.bpm)} BPM`, duration(r.length * 1000), `${t("Farmability")} ${r.farm.toFixed(0)}`].join(" · ");
    return onlineCard({
      set: r.set,
      title: r.title,
      artist: r.artist,
      attrs: `data-view-map="${r.beatmap}" data-set="${r.set}"`,
      badge: `<span class="img-badge card-badge num" data-tip="${esc(facts)}">${Math.round(r.pp)}pp</span>`,
      // one difficulty, so its name goes where a set's other ticks would
      diffs: `<div class="card-diffs"><span class="card-strip"><i style="--c:${srColor(r.stars)}"></i><span class="card-ver">${esc(r.version)}</span></span><span class="card-range num">${stars(r.stars)}</span></div>`,
      over: (owned
        ? `<div class="card-act stays"><span class="btn btn-sm" role="img" data-tip="${t("In library")}" aria-label="${t("In library")}">${icon("library")}</span></div>`
        : `<div class="card-act"><button class="btn btn-sm" type="button" data-add-set="${r.set}">${icon("download")}<span>${t("Add")}</span></button></div>`) + previewButton(),
    });
  }
  private openCard(card: HTMLElement): void {
    const r = this.rows.find((x) => x.beatmap === Number(card.dataset.viewMap));
    if (r) this.openDetails(r);
  }
  private openDetails(r: PpMap): void {
    rememberMap({ id: r.set, title: r.title, artist: r.artist, difficultyId: r.beatmap });
    const localSet = store.snap?.sets.find((s) => s.onlineId === r.set && s.maps.length);
    if (localSet) {
      const map = localSet.maps.map((i) => store.snap!.maps[i]).find((m) => m.onlineId === r.beatmap);
      go({ name: "set", id: localSet.id, ...(map ? { map: map.id } : {}) });
      return;
    }
    go({ name: "online-set", map: r.beatmap, set: {
      id: r.set, title: r.title, artist: r.artist, creator: "", status: 1, plays: 0, favourites: 0, video: false,
      maps: [{ id: r.beatmap, mode: this.mode, version: r.version, sr: r.stars, cs: r.cs, ar: r.ar, od: r.od, bpm: r.bpm, length: r.length, circles: 0, sliders: 0, matches: true }],
    } });
  }
}
