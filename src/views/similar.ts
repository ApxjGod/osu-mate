/* similar.ts — "Similar maps" in the set page's chart panel: the difficulties on osu! (or only in
 * the library) most like this one (lib/similar.ts), closest first, each with what sets it apart. */
import { thumbUrl } from "../lib/api";
import { bpm, displayTitle, esc, srChip } from "../lib/format";
import { differences, mainPattern, similarTo, type Similar } from "../lib/similar";
import { events, store } from "../lib/store";
import type { MapRow } from "../lib/types";
import { openSet, setMenu } from "./actions";
import { t } from "../lib/i18n";
import { ownedMap, webEvents, webMaps, type Source } from "../lib/web-maps";
import { isWeb, type WebRow } from "../lib/web-rows";
import { osuCoverUrl } from "../lib/api";
import { openWeb } from "../ui/map-list";
import { mineChip } from "../ui/mine-chip";

/** listed before "Show more", and with it */
const FEW = 5;
const MORE = 15;

export class SimilarMaps {
  readonly el: HTMLElement;
  private all = false;
  private list: Similar[] = [];
  /** what the list's indices are into */
  private maps: readonly MapRow[] = [];
  private source: Source = "mine";
  private offs: (() => void)[] = [];

  constructor(private mapIdx: number) {
    this.el = document.createElement("div");
    this.el.className = "similar";
    this.find();
    this.render();
    const again = () => {
      this.find();
      this.render();
    };
    this.offs.push(events.on("prefs", (p) => "onlyMine" in p && again()), webEvents.on("rows", again));
    this.el.addEventListener("click", (e) => {
      const t = e.target as Element;
      if (t.closest(".similar-more")) {
        this.all = !this.all;
        this.render();
        this.el.querySelector<HTMLElement>(".similar-more")?.focus();
        return;
      }
      const row = t.closest<HTMLElement>(".sim-row");
      if (row) this.open(+row.dataset.map!);
    });
    this.el.addEventListener("keydown", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".sim-row");
      if (!row || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      this.open(+row.dataset.map!);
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
    this.el.addEventListener("contextmenu", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".sim-row");
      if (!row) return;
      e.preventDefault();
      const m = this.maps[+row.dataset.map!];
      const mi = isWeb(m) ? ownedMap(m.web.beatmap) : +row.dataset.map!;
      if (mi !== undefined) setMenu({ x: e.clientX, y: e.clientY }, store.snap!.maps[mi].set, mi);
    });
  }

  private find(): void {
    const snap = store.snap;
    const map = snap?.maps[this.mapIdx];
    if (!snap || !map) return;
    const web = webMaps(map.mode);
    this.source = web.source;
    this.maps = web.source === "web" ? web.rows : web.source === "loading" ? [] : snap.maps;
    // the same song and difficulty name in another set is the same chart uploaded again
    const same = (m: MapRow) => `${(isWeb(m) ? m.web : snap.sets[m.set])?.title.toLowerCase()} / ${m.version.toLowerCase()}`;
    // osu!'s list has no note counts or patterns: those don't count then
    const target = web.source === "web" ? { ...map, objects: 0, holds: 0, shares: undefined } : map;
    const own = web.source === "web" ? -(snap.sets[map.set].onlineId ?? 0) : map.set;
    this.list = similarTo(target, this.maps as MapRow[], { limit: MORE, excludeSet: own, same });
  }

  private open(i: number): void {
    const m = this.maps[i];
    if (!m) return;
    const mine = isWeb(m) ? ownedMap(m.web.beatmap) : i;
    if (mine !== undefined) open(mine);
    else openWeb((m as WebRow).web);
  }

  private render(): void {
    const snap = store.snap!;
    const map = snap.maps[this.mapIdx];
    if (!map) return;
    const all = this.source === "web" || this.source === "loading";
    const head = `<div class="similar-head"><div class="label-caps">${t("Similar maps")}</div><span class="similar-sub">${esc(basis(map, all))}</span>${mineChip()}</div>`;
    if (this.source === "loading") {
      this.el.innerHTML = `${head}<p class="chart-note">${t("Loading osu!'s maps…")}</p>`;
      return;
    }
    if (!this.list.length) {
      this.el.innerHTML = `${head}<p class="chart-note">${all ? t("Nothing on osu! is much like this one.") : map.mode === 3 ? t("Nothing in your library is much like this one in {keys}K.", { keys: Math.round(map.cs) }) : t("Nothing in your library is much like this one.")}</p>`;
      return;
    }
    const shown = this.all ? this.list : this.list.slice(0, FEW);
    this.el.innerHTML = `
      ${head}
      <div class="sim-list">${shown.map((s) => row(map, this.maps[s.mapIdx], s)).join("")}</div>
      ${this.list.length > FEW ? `<button class="btn btn-ghost btn-sm similar-more" type="button">${this.all ? t("Show fewer") : t("Show more")}</button>` : ""}`;
  }

  /** Scrolls the section into view (asked for from a menu). */
  reveal(): void {
    requestAnimationFrame(() => this.el.scrollIntoView({ block: "center", behavior: "smooth" }));
  }

  destroy(): void {
    this.offs.forEach((off) => off());
    this.el.remove();
  }
}

function open(mi: number): void {
  const m = store.snap?.maps[mi];
  if (m) openSet(m.set, mi);
}

/** What "alike" means in the chart's ruleset. */
function basis(m: MapRow, web: boolean): string {
  if (web && (m.mode === 3 || m.mode === 1)) return t("star rating, BPM and length");
  switch (m.mode) {
    case 3:
      return t("pattern mix, star rating, density and long notes");
    case 1:
      return t("star rating, BPM and density");
    case 2:
      return t("star rating, BPM, approach rate and fruit size");
    default:
      return t("star rating, BPM, approach rate and circle size");
  }
}

/** One alike difficulty: what it is, what sets it apart, its star rating and how alike it is. */
function row(target: MapRow, m: MapRow, s: Similar): string {
  const web = isWeb(m) ? m.web : null;
  const bg = web ? undefined : (m.bg ?? store.snap!.sets[m.set].bg);
  const cover = web ? osuCoverUrl(web.set) : bg ? thumbUrl(bg, 160) : "";
  const trait = m.mode === 3 ? mainPattern(m) : m.bpm ? `${bpm(m.bpm)} BPM` : "";
  const apart = differences(target, m, s);
  const sub = [esc(m.version), web && ownedMap(web.beatmap) === undefined ? t("not in your library") : "", trait, apart.length ? apart.join(", ") : t("much the same")].filter(Boolean).join(" · ");
  const pct = Math.round(s.score * 100);
  return `
    <div class="sim-row" data-map="${s.mapIdx}" role="button" tabindex="0">
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(web ? web.title : displayTitle(store.snap!.sets[m.set], store.prefs.unicode))}</div>
        <div class="t-sub">${sub}</div>
      </div>
      <span class="sim-sr">${srChip(m.sr)}</span>
      <b class="num sim-score" data-tip="${t("{pct}% alike", { pct })}">${pct}%</b>
    </div>`;
}
