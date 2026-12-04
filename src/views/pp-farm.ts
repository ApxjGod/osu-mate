import { needOnline } from "../lib/consent";
import { esc } from "../lib/format";
import { t } from "../lib/i18n";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openImport } from "./import";
import { icon } from "../ui/icons";
import { toast } from "../ui/controls";
import { ppFilters, recentMaps, rememberMap, savePpFilters } from "../lib/browse-memory";

type PpMap = { mods: number; beatmap: number; farm: number; pp: number; version: string; set: number; length: number; stars: number; bpm: number; title: string; artist: string };
type PpData = { diffs: string; sets: string };
const MODS = [["Any", null], ["NM", 0], ["HD", 8], ["HR", 16], ["DT", 64], ["HDDT", 72], ["HRDT", 80]] as const;
const DATA = new Map<number, Promise<PpData>>();
const ROOT = "https://data.osu-pps.com";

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
function load(mode: number): Promise<PpData> {
  let p = DATA.get(mode);
  if (!p) {
    p = Promise.all(["diffs", "mapsets"].map(async (kind) => {
      const response = await fetch(`${ROOT}/maps/${mode}/${kind}.csv`);
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return response.text();
    })).then(([diffs, sets]) => ({ diffs, sets }));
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
  constructor() {
    Object.assign(this, ppFilters({ mode: 0, mod: null, query: "", sort: "farm" }));
    this.el.className = "view pp-farm-view";
    this.render();
    this.el.addEventListener("click", (event) => {
      const target = event.target as Element;
      const mode = target.closest<HTMLElement>("[data-mode]");
      if (mode) { this.mode = Number(mode.dataset.mode); this.rows = []; this.persist(); this.fetchMaps(); return; }
      const mod = target.closest<HTMLElement>("[data-mod]");
      if (mod) { const n = mod.dataset.mod!; this.mod = n === "any" ? null : Number(n); this.persist(); this.render(); return; }
      const sort = target.closest<HTMLElement>("[data-sort]");
      if (sort) { this.sort = sort.dataset.sort as typeof this.sort; this.persist(); this.render(); return; }
      const add = target.closest<HTMLElement>("[data-add-set]");
      if (add) openImport(`https://osu.ppy.sh/beatmapsets/${add.dataset.addSet}`);
      const view = target.closest<HTMLElement>("[data-view-map]");
      if (view) { const r = this.filteredRows().find((x) => x.set === Number(view.dataset.viewMap)); if (r) rememberMap({ id: r.set, title: r.title, artist: r.artist, difficultyId: r.beatmap }); void openUrl(`https://osu.ppy.sh/beatmapsets/${view.dataset.viewMap}`); }
      if (target.closest(".pp-surprise")) { const r = this.filteredRows()[Math.floor(Math.random() * this.filteredRows().length)]; if (r) { rememberMap({ id: r.set, title: r.title, artist: r.artist, difficultyId: r.beatmap }); void openUrl(`https://osu.ppy.sh/beatmapsets/${r.set}`); } }
      if (target.closest(".pp-share")) this.shareFiltered();
      if (target.closest("[data-recent-view]")) void openUrl(`https://osu.ppy.sh/beatmapsets/${(target.closest<HTMLElement>("[data-recent-view]"))!.dataset.recentView}`);
      if (target.closest(".pp-source")) void needOnline().then((on) => { if (on) void openUrl("https://osu-pps.com/#/osu/maps"); });
      if (target.closest(".pp-refresh")) this.fetchMaps();
      if (target.closest(".pp-online")) void needOnline().then((on) => { if (on) void this.fetchMaps(); });
    });
    this.el.addEventListener("input", (event) => {
      const input = (event.target as Element).closest<HTMLInputElement>(".pp-query");
      if (input) { this.query = input.value; this.persist(); this.renderRows(); }
    });
  }
  shown(): void { if (!this.rows.length && !this.loading) void this.fetchMaps(); }
  private persist(): void { savePpFilters({ mode: this.mode, mod: this.mod, query: this.query, sort: this.sort }); }
  private filteredRows(): PpMap[] {
    const q = this.query.toLowerCase();
    return this.rows.filter((r) => (this.mod === null || (r.mods & this.mod) === this.mod) && `${r.title} ${r.artist} ${r.version}`.toLowerCase().includes(q)).sort((a, b) => this.sort === "pp" ? b.pp - a.pp : this.sort === "stars" ? a.stars - b.stars : b.farm - a.farm);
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
        return [{ mods: Number(d.m), beatmap: Number(d.b), farm: Number(d.x), pp: Number(d.pp99), version: d.v, set: Number(d.s), length: Number(d.l), stars: Number(d.d), bpm: Number(s.bpm), title: s.t, artist: s.art }];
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
      <label class="pp-sort">${t("Sort")} <select data-sort-select><option value="farm">${t("Farmability")}</option><option value="pp">99% pp</option><option value="stars">${t("Stars")}</option></select></label><button class="btn btn-sm pp-surprise" type="button">${t("Surprise me")}</button><button class="btn btn-sm pp-share" type="button">${t("Share filtered maps")}</button></div>
      <div class="pp-recent">${recentMaps().slice(0,5).map((m) => `<button class="btn btn-ghost btn-sm" type="button" data-recent-view="${m.id}">${t("Recently viewed")}: ${esc(m.artist)} — ${esc(m.title)}</button>`).join("")}</div>
      <div class="pp-note">${t("Map data by osu! PP Calculator (osu-pps). Data refreshes from its public map catalog.")}</div><div class="pp-results"></div>`;
    const select = this.el.querySelector<HTMLSelectElement>("[data-sort-select]")!;
    select.value = this.sort; select.addEventListener("change", () => { this.sort = select.value as typeof this.sort; this.persist(); this.renderRows(); });
    this.renderRows();
  }
  private renderRows(): void {
    const host = this.el.querySelector<HTMLElement>(".pp-results"); if (!host) return;
    if (this.loading) { host.innerHTML = `<div class="panel pp-empty">${t("Loading pp map data…")}</div>`; return; }
    if (this.error === "offline") { host.innerHTML = `<div class="panel pp-empty">${t("Online map data is turned off.")} <button class="btn btn-sm pp-online" type="button">${t("Turn them on")}</button></div>`; return; }
    if (this.error) { host.innerHTML = `<div class="panel pp-empty">${t("Could not load pp maps")}: ${esc(this.error)} <button class="btn btn-sm pp-refresh" type="button">${t("Try again")}</button></div>`; return; }
    const rows = this.filteredRows().slice(0, 100);
    host.innerHTML = rows.length ? rows.map((r) => `<article class="panel pp-row"><img src="https://assets.ppy.sh/beatmaps/${r.set}/covers/list.jpg" alt="" loading="lazy"><div class="pp-text"><b>${esc(r.artist)} — ${esc(r.title)}</b><span>${esc(r.version)} · ${r.stars.toFixed(2)}★ · ${Math.round(r.bpm)} BPM · ${Math.floor(r.length / 60)}:${String(r.length % 60).padStart(2, "0")}</span></div><div class="pp-metrics"><b>${Math.round(r.pp)} pp</b><span>${t("Farmability")}: ${r.farm.toFixed(2)}</span></div><button class="btn btn-ghost btn-sm" type="button" data-view-map="${r.set}">${t("View map")}</button><button class="btn btn-sm" type="button" data-add-set="${r.set}">${t("Add set")}</button></article>`).join("") : `<div class="panel pp-empty">${t("No maps match those filters.")}</div>`;
  }
  destroy(): void {}
}
