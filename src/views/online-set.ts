import { openUrl } from "@tauri-apps/plugin-opener";
import { duration, esc, statusLabel } from "../lib/format";
import { back } from "../lib/router";
import type { FoundSet } from "../lib/types";
import { icon } from "../ui/icons";
import { openImport } from "./import";
import { t } from "../lib/i18n";

/** Online set details use the same hero and difficulty layout as Library sets. */
export class OnlineSetView {
  readonly el = document.createElement("section");
  constructor(private set: FoundSet, private focusMap?: number) {
    this.el.className = "view set-view online-set-view";
    this.render();
    this.el.addEventListener("click", (event) => {
      const target = event.target as Element;
      if (target.closest(".set-back")) return back();
      if (target.closest(".online-set-add")) return openImport(`https://osu.ppy.sh/beatmapsets/${this.set.id}`);
      if (target.closest(".online-set-web")) return void openUrl(`https://osu.ppy.sh/beatmapsets/${this.set.id}`);
      const row = target.closest<HTMLElement>("[data-online-map]");
      if (row) {
        const id = Number(row.dataset.onlineMap);
        this.focusMap = this.focusMap === id ? undefined : id;
        this.render();
      }
    });
  }

  private render(): void {
    const s = this.set;
    const cover = `https://assets.ppy.sh/beatmaps/${s.id}/covers/cover.jpg`;
    const map = s.maps.find((m) => m.id === this.focusMap) ?? s.maps[0];
    const ranked = s.ranked ? `${statusLabel(s.status)} ${new Date(s.ranked).toLocaleDateString()}` : statusLabel(s.status);
    this.el.innerHTML = `
      <div class="set-hero">
        <div class="set-hero-art"><img src="${cover}" alt="" decoding="async" /></div><div class="set-hero-scrim"></div>
        <button class="icon-btn set-back on-image" type="button" aria-label="${t("Back")}">${icon("arrow-left")}</button>
        <div class="set-hero-text">
          <div class="label-caps set-kicker">${esc(ranked)} · ${[...new Set(s.maps.map((m) => m.mode))].map((m) => ["osu!", "taiko", "catch", "mania"][m] ?? "osu!").join(", ")}</div>
          <h1 class="set-title">${esc(s.titleUnicode || s.title)}</h1>
          <div class="set-artist">${esc(s.artistUnicode || s.artist)}</div>
          <div class="meta-line set-meta"><span>${t("mapped by {mapper}", { mapper: `<b>${esc(s.creator)}</b>` })}</span><span>${s.plays.toLocaleString()} plays</span></div>
          <div class="set-actions"><button class="btn btn-primary btn-lg online-set-add" type="button">${icon("download")}<span>${t("Add set")}</span></button><button class="btn btn-lg online-set-web" type="button">${icon("external")}<span>${t("osu! website")}</span></button></div>
        </div>
      </div>
      <div class="set-body">
        <section class="section"><h2 class="section-title">${t("Difficulties")} <span class="section-count num">${s.maps.length}</span></h2>
          <div class="diff-list">${s.maps.map((m) => `<button class="diff online-diff${m.id === map?.id ? " open" : ""}" type="button" data-online-map="${m.id}">
            <span class="sr-chip lg"><span class="num">${m.sr.toFixed(2)}</span><span aria-hidden="true">★</span></span>
            <span class="diff-main"><span class="diff-name">${esc(m.version)}</span><span class="diff-facts">${m.mode === 3 ? `${Math.round(m.cs)}K · ` : ""}${m.bpm.toFixed(0)} BPM · ${duration(m.length * 1000)} · ${m.mode === 0 || m.mode === 2 ? `AR ${m.ar.toFixed(1)} · CS ${m.cs.toFixed(1)} · ` : ""}OD ${m.od.toFixed(1)}</span></span>
            <span class="diff-stats num"><span><b>${(m.circles + m.sliders).toLocaleString()}</b><span>${t("objects")}</span></span></span><span class="online-chevron">${icon("chevron-down")}</span></button>`).join("")}</div>
        </section>
        ${map ? `<section class="section panel online-map-detail"><div class="label-caps">${t("Selected difficulty")}</div><h2>${esc(map.version)}</h2><div class="online-detail-stats"><div><span>${t("Stars")}</span><b>${map.sr.toFixed(2)}★</b></div><div><span>${t("BPM")}</span><b>${map.bpm.toFixed(0)}</b></div><div><span>${t("Length")}</span><b>${duration(map.length * 1000)}</b></div><div><span>${t("Objects")}</span><b>${(map.circles + map.sliders).toLocaleString()}</b></div></div><p>${t("Add this set to your library to open the full chart analysis, performance details, plays, and similar maps.")}</p></section>` : ""}
      </div>`;
  }
  destroy(): void { this.el.remove(); }
}
