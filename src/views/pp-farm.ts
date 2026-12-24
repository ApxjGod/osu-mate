import { needOnline } from "../lib/consent";
import { api } from "../lib/api";
import { esc } from "../lib/format";
import { t } from "../lib/i18n";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openImport } from "./import";
import { icon } from "../ui/icons";
import { toast } from "../ui/controls";
import { ppFilters, recentMaps, rememberMap, savePpFilters } from "../lib/browse-memory";
import { go } from "../lib/router";
import { store } from "../lib/store";

type PpMap = { mods: number; beatmap: number; farm: number; pp: number; version: string; set: number; length: number; stars: number; bpm: number; ar: number; cs: number; od: number; hp: number; title: string; artist: string };
type PpData = { diffs: string; sets: string };
const MODS = [["Any", null], ["NM", 0], ["HD", 8], ["HR", 16], ["DT", 64], ["HDDT", 72], ["HRDT", 80], ["FL", 1024]] as const;
const RANGE_KEYS = ["pp", "length", "bpm", "stars", "ar", "cs", "od", "hp"] as const;
type RangeKey = typeof RANGE_KEYS[number];
type RangeFilters = Record<RangeKey, [string, string]>;
const EMPTY_RANGES: RangeFilters = { pp: ["", ""], length: ["", ""], bpm: ["", ""], stars: ["", ""], ar: ["", ""], cs: ["", ""], od: ["", ""], hp: ["", ""] };
const DATA = new Map<number, Promise<PpData>>();

function csv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows;
}
function records(text: string): Record<string, string>[] {
  const [head, ...rows] = csv(text);
  return rows.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((k, i) => [k, r[i]])));
}
function rangeNumber(key: RangeKey, raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;
  if (key === "length" && value.includes(":")) {
    const [minutes, seconds] = value.split(":");
    const parsed = Number(minutes) * 60 + Number(seconds);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
function load(mode: number): Promise<PpData> {
  let p = DATA.get(mode);
  if (!p) {
    p = api.getPpMapData(mode);
    DATA.set(mode, p);
    p.catch(() => DATA.delete(mode));
  }
  return p;
}

export class PpFarmView {
  readonly el = document.createElement("section");
  private mode = 0;
  private mod: number | null = null;
  private query = "";
  private sort: "farm" | "pp" | "stars" = "farm";
  private rows: PpMap[] = [];
  private loading = false;
  private error = "";
  private filtersOpen = false;
  private ranges: RangeFilters = { ...EMPTY_RANGES };
  private page = 0;
  private visible = false;
  private rowObserver: IntersectionObserver | null = null;
  constructor() {
    Object.assign(this, ppFilters({ mode: 0, mod: null, query: "", sort: "farm", filtersOpen: false, ranges: EMPTY_RANGES }));
    this.ranges = { ...EMPTY_RANGES, ...(this.ranges ?? {}) };
    this.el.className = "view pp-farm-view";
    this.render();
    this.el.addEventListener("click", (event) => {
      const target = event.target as Element;
      const mode = target.closest<HTMLElement>("[data-mode]");
      if (mode) { this.mode = Number(mode.dataset.mode); this.rows = []; this.page = 0; this.persist(); this.fetchMaps(); return; }
      if (target.closest(".pp-filter-toggle")) { this.filtersOpen = !this.filtersOpen; this.persist(); this.render(); return; }
      if (target.closest(".pp-reset")) { this.query = ""; this.mod = null; this.ranges = { ...EMPTY_RANGES }; this.sort = "farm"; this.page = 0; this.persist(); this.render(); return; }
      const mod = target.closest<HTMLElement>("[data-mod]");
      if (mod) { const n = mod.dataset.mod!; this.mod = n === "any" ? null : Number(n); this.page = 0; this.persist(); this.render(); return; }
      const sort = target.closest<HTMLElement>("[data-sort]");
      if (sort) { this.sort = sort.dataset.sort as typeof this.sort; this.page = 0; this.persist(); this.render(); return; }
      const add = target.closest<HTMLElement>("[data-add-set]");
      if (add) openImport(`https://osu.ppy.sh/beatmapsets/${add.dataset.addSet}`);
      const view = target.closest<HTMLElement>("[data-view-map]");
      if (view) { const r = this.filteredRows().find((x) => x.set === Number(view.dataset.viewMap)); if (r) this.openDetails(r); }
      if (target.closest(".pp-surprise")) { const rows = this.filteredRows(); const r = rows[Math.floor(Math.random() * rows.length)]; if (r) this.openDetails(r); }
      if (target.closest(".pp-share")) this.shareFiltered();
      if (target.closest("[data-recent-view]")) void openUrl(`https://osu.ppy.sh/beatmapsets/${(target.closest<HTMLElement>("[data-recent-view]"))!.dataset.recentView}`);
      if (target.closest(".pp-source")) void needOnline().then((on) => { if (on) void openUrl("https://osu-pps.com/#/osu/maps"); });
      if (target.closest(".pp-refresh")) this.fetchMaps();
      if (target.closest(".pp-online")) void needOnline().then((on) => { if (on) void this.fetchMaps(); });
      const reelScroll = target.closest<HTMLElement>("[data-reel-scroll]");
      if (reelScroll) {
        const reel = this.el.querySelector<HTMLElement>(".pp-reel");
        reel?.scrollBy({ left: Number(reelScroll.dataset.reelScroll) * Math.max(260, reel.clientWidth * .72), behavior: store.prefs.reduceMotion ? "auto" : "smooth" });
      }
      const pager = target.closest<HTMLElement>("[data-pp-page]");
      if (pager && !pager.hasAttribute("disabled")) {
        this.page = Number(pager.dataset.ppPage);
        this.renderRows();
        this.el.querySelector<HTMLElement>(".pp-results")?.focus();
      }
    });
    this.el.addEventListener("input", (event) => {
      const target = event.target as Element;
      const input = target.closest<HTMLInputElement>(".pp-query");
      if (input) { this.query = input.value; this.page = 0; this.persist(); this.renderRows(); return; }
      const range = target.closest<HTMLInputElement>("[data-range]");
      if (range) { const key = range.dataset.range as RangeKey; const side = Number(range.dataset.side) as 0 | 1; this.ranges[key][side] = range.value; this.page = 0; this.persist(); this.renderRows(); }
    });
  }
  shown(): void {
    this.visible = true;
    if (!this.rows.length && !this.loading) void this.fetchMaps();
    else this.observeRows();
  }
  hidden(): void {
    this.visible = false;
    this.rowObserver?.disconnect();
    this.rowObserver = null;
    this.el.querySelectorAll(".pp-row").forEach((row) => row.classList.remove("pp-visible"));
  }
  destroy(): void { this.hidden(); }
  private persist(): void { savePpFilters({ mode: this.mode, mod: this.mod, query: this.query, sort: this.sort, filtersOpen: this.filtersOpen, ranges: this.ranges }); }
  private filteredRows(): PpMap[] {
    const q = this.query.toLowerCase();
    return this.rows.filter((r) => {
      if (this.mod !== null && (r.mods & this.mod) !== this.mod) return false;
      if (!`${r.title} ${r.artist} ${r.version}`.toLowerCase().includes(q)) return false;
      const values: Record<RangeKey, number> = { pp: r.pp, length: r.length, bpm: r.bpm, stars: r.stars, ar: r.ar, cs: r.cs, od: r.od, hp: r.hp };
      return RANGE_KEYS.every((key) => {
        const [min, max] = this.ranges[key].map((x) => rangeNumber(key, x)) as [number | null, number | null];
        return (min === null || values[key] >= min) && (max === null || values[key] <= max);
      });
    }).sort((a, b) => this.sort === "pp" ? b.pp - a.pp : this.sort === "stars" ? a.stars - b.stars : b.farm - a.farm);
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
      const data = await load(requestedMode);
      if (requestedMode !== this.mode) return;
      const sets = records(data.sets);
      const byId = new Map(sets.map((x) => [x.s, x]));
      this.rows = records(data.diffs).flatMap((d) => {
        const s = byId.get(d.s);
        if (!s) return [];
        return [{ mods: Number(d.m), beatmap: Number(d.b), farm: Number(d.x), pp: Number(d.pp99), version: d.v, set: Number(d.s), length: Number(d.l), stars: Number(d.d), bpm: Number(s.bpm), ar: Number(d.ar), cs: Number(d.cs), od: Number(d.accuracy), hp: Number(d.drain), title: s.t, artist: s.art }];
      });
      this.error = "";
    } catch (e) { if (requestedMode !== this.mode) return; this.error = e instanceof Error ? e.message : String(e); }
    if (requestedMode !== this.mode) return;
    this.loading = false; this.render();
  }
  private render(): void {
    this.el.innerHTML = `<header class="view-head"><div><h1 class="view-title">${t("PP maps")}</h1><div class="view-sub">${t("Find ranked maps with strong pp potential, then add a set to your library.")}</div></div><button class="btn btn-ghost pp-source" type="button">${t("Source and full filters")}</button></header>
      <div class="pp-controls"><div class="seg-pill pp-modes">${["osu!", "taiko", "catch", "mania"].map((x, i) => `<button type="button" data-mode="${i}" class="${this.mode === i ? "active" : ""}">${x}</button>`).join("")}</div>
      <div class="seg-pill pp-mods">${MODS.map(([label, value]) => `<button type="button" data-mod="${value ?? "any"}" class="${this.mod === value ? "active" : ""}">${label}</button>`).join("")}</div>
      <label class="pp-search">${icon("search")}<input class="pp-query" type="search" value="${esc(this.query)}" placeholder="${t("Search title or artist")}" /></label>
      <label class="pp-sort">${t("Sort")} <select data-sort-select><option value="farm">${t("Farmable first (recommended)")}</option><option value="pp">${t("Highest pp first")}</option><option value="stars">${t("Lower stars first")}</option></select></label><button class="btn btn-sm pp-surprise" type="button">${t("Surprise me")}</button><button class="btn btn-sm pp-share" type="button">${t("Share filtered maps")}</button>
      <button class="btn btn-ghost btn-sm pp-filter-toggle" type="button" aria-expanded="${this.filtersOpen}">${icon("sliders")} ${this.filtersOpen ? t("Hide filters") : t("Full filters")}</button></div>
      <section class="pp-spotlight" aria-live="polite"></section>
      <section class="pp-catalog-reel" aria-label="${t("Catalog highlights")}"><header><div><h2>${t("Catalog highlights")}</h2><p>${t("Sorted from osu! PP Calculator catalog data")}</p></div><div class="pp-reel-controls"><button type="button" class="btn btn-ghost btn-sm" data-reel-scroll="-1" aria-label="${t("Previous page")}">${icon("chevron-left")}</button><button type="button" class="btn btn-ghost btn-sm" data-reel-scroll="1" aria-label="${t("Next page")}">${icon("chevron-right")}</button></div></header><div class="pp-reel" tabindex="0"></div></section>
      ${this.filtersOpen ? `<section class="panel pp-full-filters" aria-label="${t("Full filters")}"><header><b>${t("Full filters")}</b><button class="btn btn-ghost btn-sm pp-reset" type="button">${t("Reset filters")}</button></header><div class="pp-range-grid">${RANGE_KEYS.map((key) => {
        const label = key === "pp" ? "Catalog pp99" : key === "length" ? t("Length") : key === "bpm" ? "BPM" : key === "stars" ? t("Stars") : key.toUpperCase();
        const time = key === "length";
        const type = time ? "text" : "number";
        const step = key === "pp" || key === "length" || key === "bpm" ? "1" : "0.1";
        const placeholder = time ? ["0:00", "0:00"] : [t("Min"), t("Max")];
        return `<label class="pp-range-field"><span>${label}</span><div><input type="${type}" ${time ? 'inputmode="numeric"' : `step="${step}"`} data-range="${key}" data-side="0" value="${esc(this.ranges[key][0])}" placeholder="${placeholder[0]}" aria-label="${label} ${t("Min")}"><input type="${type}" ${time ? 'inputmode="numeric"' : `step="${step}"`} data-range="${key}" data-side="1" value="${esc(this.ranges[key][1])}" placeholder="${placeholder[1]}" aria-label="${label} ${t("Max")}"></div></label>`;
      }).join("")}</div><div class="pp-filter-note">${t("Filters apply to the live PP catalog. Ranking dates are not included in its public data feed.")}</div></section>` : ""}
      <div class="pp-recent">${recentMaps().slice(0,5).map((m) => `<button class="btn btn-ghost btn-sm" type="button" data-recent-view="${m.id}">${t("Recently viewed")}: ${esc(m.artist)} — ${esc(m.title)}</button>`).join("")}</div>
      <div class="pp-note">${t("Map data by osu! PP Calculator (osu-pps). Data refreshes from its public map catalog.")} ${t("Catalog pp99 values are supplied by osu-pps; they are not calculated from your plays.")}</div><div class="pp-results" tabindex="-1"></div>`;
    const select = this.el.querySelector<HTMLSelectElement>("[data-sort-select]")!;
    select.value = this.sort; select.addEventListener("change", () => { this.sort = select.value as typeof this.sort; this.page = 0; this.persist(); this.renderRows(); });
    this.renderRows();
  }
  private renderRows(): void {
    const host = this.el.querySelector<HTMLElement>(".pp-results"); if (!host) return;
    this.rowObserver?.disconnect();
    this.rowObserver = null;
    const spotlight = this.el.querySelector<HTMLElement>(".pp-spotlight");
    const reel = this.el.querySelector<HTMLElement>(".pp-reel");
    if (this.loading) { if (spotlight) spotlight.replaceChildren(); if (reel) reel.replaceChildren(); host.innerHTML = `<div class="panel pp-empty">${t("Loading pp map data…")}</div>`; return; }
    if (this.error === "offline") { if (spotlight) spotlight.replaceChildren(); if (reel) reel.replaceChildren(); host.innerHTML = `<div class="panel pp-empty">${t("Online map data is turned off.")} <button class="btn btn-sm pp-online" type="button">${t("Turn them on")}</button></div>`; return; }
    if (this.error) { if (spotlight) spotlight.replaceChildren(); if (reel) reel.replaceChildren(); host.innerHTML = `<div class="panel pp-empty">${t("Could not load pp maps")}: ${esc(this.error)} <button class="btn btn-sm pp-refresh" type="button">${t("Try again")}</button></div>`; return; }
    const rows = this.filteredRows();
    const featured = rows[0];
    if (spotlight) spotlight.innerHTML = featured ? this.spotlightHtml(featured) : "";
    if (reel) reel.innerHTML = rows.slice(0, 12).map((r) => `<button class="pp-reel-card" type="button" data-view-map="${r.set}" style="--pp-cover:url('https://assets.ppy.sh/beatmaps/${r.set}/covers/list.jpg')"><span class="pp-reel-diff">${esc(r.version)}</span><b>${esc(r.title)}</b><small>${esc(r.artist)} · ${r.stars.toFixed(2)}★</small><span class="pp-reel-pp">${t("Catalog pp99")} · ${Math.round(r.pp)} pp</span></button>`).join("");
    const pageSize = 40;
    const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
    this.page = Math.min(this.page, pageCount - 1);
    const visibleRows = rows.slice(this.page * pageSize, (this.page + 1) * pageSize);
    host.innerHTML = visibleRows.length ? visibleRows.map((r) => {
      const cover = `https://assets.ppy.sh/beatmaps/${r.set}/covers/list.jpg`;
      const duration = `${Math.floor(r.length / 60)}:${String(r.length % 60).padStart(2, "0")}`;
      return `<article class="panel pp-row">
        <div class="pp-hero" style="--pp-cover:url('${cover}')">
          <div class="pp-hero-copy"><span class="pp-kicker">${t("PP maps")}</span><h2>${esc(r.title)}</h2><div class="pp-artist">${esc(r.artist)}</div>
            <div class="pp-tags"><span>${esc(r.version)}</span><span>${r.stars.toFixed(2)}★</span><span>${Math.round(r.bpm)} BPM</span><span>${duration}</span></div>
          </div>
          <div class="pp-score"><b>${Math.round(r.pp)}<small> pp</small></b><span>${t("Catalog pp99")}</span></div>
          <div class="pp-actions"><button class="btn btn-ghost btn-sm" type="button" data-view-map="${r.set}">${t("View map")}</button><button class="btn btn-sm" type="button" data-add-set="${r.set}">${t("Add set")}</button></div>
        </div>
        <div class="pp-card-foot"><div class="pp-card-stat"><span>${t("Farmability")}</span><b>${r.farm.toFixed(2)}</b></div><div class="pp-card-stat"><span>${t("Stars")}</span><b>${r.stars.toFixed(2)}★</b></div><div class="pp-card-stat"><span>${t("Length")}</span><b>${duration}</b></div><img class="pp-thumb" src="${cover}" alt="" loading="lazy"></div>
      </article>`;
    }).join("") : `<div class="panel pp-empty">${t("No maps match those filters.")}</div>`;
    if (pageCount > 1) host.insertAdjacentHTML("beforeend", `<nav class="pp-pagination" aria-label="${t("Map pages")}"><button class="btn btn-ghost btn-sm" data-pp-page="${this.page - 1}" type="button" ${this.page === 0 ? "disabled" : ""}>${t("Previous page")}</button><span>${t("Page {n} of {total}", { n: this.page + 1, total: pageCount })} · ${rows.length} ${t("maps")}</span><button class="btn btn-ghost btn-sm" data-pp-page="${this.page + 1}" type="button" ${this.page >= pageCount - 1 ? "disabled" : ""}>${t("Next page")}</button></nav>`);
    this.observeRows();
  }
  private spotlightHtml(r: PpMap): string {
    const cover = `https://assets.ppy.sh/beatmaps/${r.set}/covers/cover.jpg`;
    const duration = `${Math.floor(r.length / 60)}:${String(r.length % 60).padStart(2, "0")}`;
    return `<article class="pp-spotlight-card" style="--pp-cover:url('${cover}')"><div class="pp-spot-copy"><span class="pp-spot-kicker">${t("Catalog pick")}</span><h2>${esc(r.title)}</h2><p>${esc(r.artist)} · ${esc(r.version)}</p><div class="pp-spot-tags"><span>${r.stars.toFixed(2)}★</span><span>${Math.round(r.bpm)} BPM</span><span>${duration}</span><span>${t("Farmability")} ${r.farm.toFixed(0)}</span></div><button class="btn btn-sm pp-spot-open" type="button" data-view-map="${r.set}">${t("View map")}</button></div><div class="pp-spot-art"><img src="${cover}" alt="" decoding="async"><span class="pp-spot-ring" aria-hidden="true"></span><div class="pp-spot-score"><b>${Math.round(r.pp)}<small> pp</small></b><span>${t("Catalog pp99")}</span></div></div></article>`;
  }
  private observeRows(): void {
    this.rowObserver?.disconnect();
    this.rowObserver = null;
    if (!this.visible) return;
    const rows = this.el.querySelectorAll<HTMLElement>(".pp-row");
    if (!rows.length) return;
    if (!("IntersectionObserver" in window)) { rows.forEach((row) => row.classList.add("pp-visible")); return; }
    this.rowObserver = new IntersectionObserver((entries, observer) => {
      for (const entry of entries) if (entry.isIntersecting) {
        entry.target.classList.add("pp-visible");
        observer.unobserve(entry.target);
      }
    }, { root: this.el, rootMargin: "0px", threshold: .05 });
    rows.forEach((row) => this.rowObserver!.observe(row));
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
