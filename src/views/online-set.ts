import { openUrl } from "@tauri-apps/plugin-opener";
import { bpm, date, duration, esc, fixed, modeLabel, num, srChip, statusLabel } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { back } from "../lib/router";
import { store } from "../lib/store";
import type { FoundMap, FoundSet } from "../lib/types";
import { isLater, toggleLater } from "../lib/kept";
import { toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { openImport } from "./import";

/** A set that isn't in the library: the library's own set page (set.ts), with what osu! says about it. */
export class OnlineSetView {
  readonly el = document.createElement("section");
  constructor(private set: FoundSet, focusMap?: number) {
    this.el.className = "view set-view online-set-view";
    this.render();
    this.toggle(focusMap ?? set.maps[0]?.id);
    this.el.addEventListener("click", (event) => {
      const target = event.target as Element;
      if (target.closest(".set-back")) return back();
      if (target.closest(".online-set-add")) return openImport(`https://osu.ppy.sh/beatmapsets/${this.set.id}`);
      if (target.closest(".set-later")) return this.later(true);
      if (target.closest(".set-web")) return void openUrl(`https://osu.ppy.sh/beatmapsets/${this.set.id}`);
      const row = target.closest<HTMLElement>("[data-online-map]");
      if (row) this.toggle(+row.dataset.onlineMap!);
    });
    this.el.addEventListener("keydown", (e) => {
      const row = e.target as HTMLElement;
      if (!row.dataset.onlineMap || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      this.toggle(+row.dataset.onlineMap);
    });
  }

  /** One difficulty open at a time, under its row. */
  private toggle(id: number | undefined): void {
    this.el.querySelectorAll<HTMLElement>("[data-online-map]").forEach((row) => {
      const open = +row.dataset.onlineMap! === id && !row.classList.contains("open");
      row.classList.toggle("open", open);
      row.setAttribute("aria-expanded", String(open));
      row.nextElementSibling!.classList.toggle("open", open);
    });
  }

  private diffRow(m: FoundMap): string {
    const facts = [
      m.mode === 3 ? t("{n} keys", { n: Math.round(m.cs) }) : modeLabel(m.mode),
      `OD ${fixed(m.od, 1)}`,
      ...(m.mode === 0 || m.mode === 2 ? [`CS ${fixed(m.cs, 1)}`, `AR ${fixed(m.ar, 1)}`] : []),
    ];
    const objects = m.circles + m.sliders;
    const stat = (k: string, v: string) => `<div class="cstat"><span class="cstat-k">${k}</span><b class="num">${v}</b></div>`;
    return `
      <div class="diff" data-online-map="${m.id}" role="button" tabindex="0" aria-expanded="false">
        ${srChip(m.sr, "lg", icon("star-fill"))}
        <div class="diff-main">
          <div class="diff-name">${esc(m.version)}</div>
          <div class="diff-facts">${facts.map((f) => `<span>${esc(f)}</span>`).join("")}</div>
        </div>
        <div class="diff-stats num">
          ${objects ? `<div><b>${num(objects)}</b><span>${t("notes")}</span></div>` : ""}
          <div><b>${bpm(m.bpm)}</b><span>BPM</span></div>
          <div><b>${duration(m.length * 1000)}</b><span>${t("length")}</span></div>
        </div>
        <div class="diff-best"></div>
        ${icon("chevron-down", "diff-chev")}
      </div>
      <div class="diff-panel"><div class="diff-panel-inner"><div class="online-panel">
        <div class="chart-stats">${stat(t("Stars"), fixed(m.sr, 2))}${stat("BPM", bpm(m.bpm))}${stat(t("Length"), duration(m.length * 1000))}${objects ? stat(t("Objects"), num(objects)) : ""}</div>
        <p>${t("Add this set to your library to open the full chart analysis, performance details, plays, and similar maps.")}</p>
      </div></div></div>`;
  }

  private render(): void {
    const s = this.set;
    const unicode = store.prefs.unicode;
    const title = (unicode && s.titleUnicode) || s.title;
    const modes = [...new Set(s.maps.map((m) => modeLabel(m.mode)))].join(", ");
    const meta = [
      s.creator ? t("mapped by {mapper}", { mapper: `<b>${esc(s.creator)}</b>` }) : "",
      s.maps[0]?.bpm ? `${bpm(s.maps[0].bpm)} BPM` : "",
      s.maps[0]?.length ? duration(s.maps[0].length * 1000) : "",
      s.ranked ? `${statusLabel(s.status)} ${date(s.ranked)}` : "",
      s.plays ? tn(s.plays, "{n} play", "{n} plays") : "",
    ].filter(Boolean);
    this.el.innerHTML = `
      <div class="set-hero">
        <div class="set-hero-art"><img src="https://assets.ppy.sh/beatmaps/${s.id}/covers/cover@2x.jpg" alt="" decoding="async" /></div>
        <div class="set-hero-scrim"></div>
        <button class="icon-btn set-back on-image" type="button" aria-label="${t("Back")}">${icon("arrow-left")}</button>
        <div class="set-hero-text">
          <div class="label-caps set-kicker">${esc(statusLabel(s.status))} · ${esc(modes)}</div>
          <h1 class="set-title">${esc(title)}</h1>
          <div class="set-artist">${esc((unicode && s.artistUnicode) || s.artist)}</div>
          <div class="meta-line set-meta">${meta.map((m) => `<span>${m}</span>`).join("")}</div>
          <div class="set-actions">
            <button class="btn btn-primary btn-lg online-set-add" type="button">${icon("download")}<span>${t("Add set")}</span></button>
            <button class="btn btn-lg set-later" type="button">${icon("clock")}<span></span></button>
            <button class="btn btn-lg set-web" type="button">${icon("external")}<span>${t("osu! website")}</span></button>
          </div>
        </div>
      </div>
      <div class="set-body">
        <section class="section"><h2 class="section-title">${t("Difficulties")} <span class="section-count num">${s.maps.length}</span></h2>
          <div class="diff-list">${s.maps.map((m) => this.diffRow(m)).join("")}</div>
        </section>
      </div>`;
    const art = this.el.querySelector("img")!;
    art.addEventListener("error", () => art.remove());
    this.later();
  }

  /** the hardest difficulty, onto the play-later list or off it */
  private later(change = false): void {
    const s = this.set;
    const m = [...s.maps].sort((a, b) => b.sr - a.sr)[0];
    const btn = this.el.querySelector<HTMLElement>(".set-later")!;
    btn.hidden = !m;
    if (!m) return;
    const x = { set: s.id, beatmap: m.id, title: s.title, artist: s.artist, version: m.version, sr: m.sr, mode: m.mode };
    if (change) toast(toggleLater(x) ? t("On your play-later list") : t("Off your play-later list"));
    const on = isLater(x);
    btn.setAttribute("aria-pressed", String(on));
    btn.innerHTML = `${icon(on ? "check" : "clock")}<span>${t("Play later")}</span>`;
  }

  destroy(): void { this.el.remove(); }
}
