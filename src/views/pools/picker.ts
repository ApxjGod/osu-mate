/* picker.ts: a map for a slot, out of the library or from osu!. What suits the slot comes first (fit.ts). A link to
 * a difficulty works in both. One the library doesn't have is read from the mirrors, by src-tauri/src/pools.rs. */
import { api, asApiError, osuCoverUrl, thumbUrl } from "../../lib/api";
import { bpm, displayTitle, duration, esc, fixed, num, srChip } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { fitsPool, kindInfo, kindOfSlot, type Pool, poolById, type PoolKind, poolRuleset, poolSlot, rateOf, setPoolSlot, setPoolSlotOnline, slotChart, slotMapIdx } from "../../lib/pools";
import { DEFAULT_FILTER, filterLibrary } from "../../lib/search";
import { differences, likeness, type Likeness } from "../../lib/similar";
import { store } from "../../lib/store";
import type { FoundMap, FoundSet, MapRow } from "../../lib/types";
import { onlyMine } from "../../lib/web-maps";
import { wireCovers } from "../../ui/cards";
import { attachSegIndicator, type Dialog, openDialog, toast } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { playPreview, previewEvents, previewing, stopPreview } from "../../ui/preview";
import { asksSomething, candidates, foundPrint, goalOf, harderBy, heldShare, isKind, isOsuLink, linkedDifficulty, ownStars, wantedIn } from "./fit";
import { artHtml, codeTag } from "./words";

type Place = "library" | "osu";
const MANIA = 3;
/** as many of the library are listed */
const MOST = 60;
/** stars around the goal that are asked for at osu! */
const AROUND = 0.75;
const STEP = 0.1;
/** ms after the last key until it's looked for */
const WAIT = { library: 120, osu: 400 };

/** where the player looked last */
let lastPlace: Place | null = null;

interface Shown {
  /** the library's, or osu!'s number */
  map?: number;
  beatmap?: number;
  /** for its preview */
  set?: number | null;
  picture: string;
  title: string;
  about: string;
  facts: string[];
  stars?: number;
  busy?: boolean;
}

export function openSlotPicker(id: string, code: string): void {
  const pool = poolById(id);
  const kind = pool && kindOfSlot(pool, code);
  if (kind && store.snap && store.index) new Picker(pool, code, kind);
}

class Picker {
  private readonly dialog: Dialog;
  private readonly list: HTMLElement;
  private readonly field: HTMLInputElement;
  private place: Place = lastPlace ?? (onlyMine() || !store.settings?.online ? "library" : "osu");
  private strict: boolean;
  private goal: number | null;
  private timer = 0;

  /** where the pool's maps are, by the library's and by osu!'s number */
  private readonly inPool = new Map<number, string>();
  private readonly inPoolOnline = new Map<number, string>();
  /** the library's by osu!'s number */
  private readonly owned = new Map<number, number>();
  private readonly there: ReturnType<typeof slotChart>;

  private found: FoundSet[] = [];
  private page = 0;
  private more = false;
  private wrong = "";
  /** the search that's going on; older ones don't count any more */
  private search: symbol | null = null;
  /** the difficulty whose chart is on its way */
  private coming: number | null = null;

  constructor(private readonly pool: Pool, private readonly code: string, private readonly kind: PoolKind) {
    this.goal = goalOf(pool, code);
    this.strict = asksSomething(pool, kind.code);
    this.there = slotChart(poolSlot(pool, code));
    for (const slot of pool.slots) {
      const place = slotMapIdx(slot);
      const beatmap = slotChart(slot)?.beatmapId;
      if (place !== undefined) this.inPool.set(place, slot.slot);
      if (beatmap) this.inPoolOnline.set(beatmap, slot.slot);
    }
    store.snap!.maps.forEach(({ onlineId }, place) => onlineId && fitsPool(pool, place) && this.owned.set(onlineId, place));

    const { name } = kindInfo(kind.code);
    this.dialog = openDialog({
      title: t("A map for {slot}", { slot: code }), name: "pick-dialog", no: t("Cancel"),
      more: `<span class="pick-count num" role="status"></span>`,
      closed: () => {
        clearTimeout(this.timer);
        previewEvents.delete(this.sync);
        stopPreview();
      },
      html: `
        <div class="pick-sub num">${codeTag(code)}<span></span>
          ${this.goal === null ? "" : `<span class="pick-goal"><button class="icon-btn sm" type="button" data-goal="-1" aria-label="${t("Easier")}" data-tip="${t("Easier")}">${icon("minus")}</button><output></output><button class="icon-btn sm" type="button" data-goal="1" aria-label="${t("Harder")}" data-tip="${t("Harder")}">${icon("plus")}</button></span>`}
        </div>
        <div class="pick-tools">
          <label class="br-search">${icon("search")}<input type="text" spellcheck="false" autocomplete="off" aria-label="${t("Search")}"></label>
          <div class="seg-pill" role="group" aria-label="${t("Where to look")}"><button type="button" data-place="library">${t("Library")}</button><button type="button" data-place="osu">osu!</button></div>
          ${this.strict ? `<button class="chip-toggle active" type="button" data-strict aria-pressed="true">${t("Only {kind}", { kind: esc(name.toLowerCase()) })}</button>` : ""}
        </div>
        <div class="pick-list" role="listbox" aria-label="${t("Difficulties")}"></div>`,
    });
    const { body, panel } = this.dialog;
    this.list = body.querySelector(".pick-list")!;
    this.field = body.querySelector("input")!;
    wireCovers(body);
    attachSegIndicator(body.querySelector(".seg-pill")!);
    previewEvents.add(this.sync);
    body.addEventListener("click", ({ target }) => this.click(target as Element));
    body.addEventListener("keydown", (event) => this.key(event));
    // Enter in the search takes the first one
    panel.addEventListener("submit", () => this.take(this.list.querySelector<HTMLElement>(".pick-row")));
    this.field.addEventListener("input", () => {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.look(), linkedDifficulty(this.field.value) ? WAIT.library : WAIT[this.place]);
    });
    this.goTo(this.place);
    setTimeout(() => this.field.focus(), 30);
  }

  // ── what's asked for ──

  private goTo(place: Place): void {
    this.place = place;
    for (const button of this.dialog.body.querySelectorAll<HTMLElement>("[data-place]")) {
      button.classList.toggle("active", button.dataset.place === place);
      button.setAttribute("aria-pressed", `${button.dataset.place === place}`);
    }
    this.field.placeholder = place === "library" ? t("Search as in the library: sr>5 ln>30 …") : t("Search osu!, or paste a difficulty's link");
    this.look();
  }

  /** Lists what there is now; at osu! after asking for it. */
  private look(): void {
    const { name } = kindInfo(this.kind.code);
    const like = wantedIn(this.pool, this.code, this.goal)?.like;
    this.dialog.body.querySelector(".pick-sub > span:nth-child(2)")!.textContent = [poolRuleset(this.pool), name, this.kind.mods.join(""), like].filter(Boolean).join(" · ");
    const goal = this.dialog.body.querySelector("output");
    if (goal) goal.textContent = t("around {sr}★", { sr: fixed(this.goal!, 2) });
    if (this.place === "osu" && !linkedDifficulty(this.field.value)) void this.ask();
    else {
      this.search = null;
      this.draw();
    }
  }

  private async ask(more = false): Promise<void> {
    const { mode, keys } = this.pool;
    const search = (this.search = Symbol("search"));
    this.page = more ? this.page + 1 : 0;
    if (!more) this.found = [];
    this.wrong = "";
    this.draw();
    const text = this.field.value.trim();
    // osu! knows the stars without mods only
    const goal = this.goal === null ? null : this.goal / (mode === MANIA ? harderBy(this.kind.mods) : 1);
    const near = (by: number): number | null => (goal === null ? null : Number(Math.max(0, goal + by).toFixed(2)));
    try {
      const { sets, more: left } = await api.searchMirrors({
        text, mode, keys: mode === MANIA && keys ? [keys] : [], srMin: near(-AROUND), srMax: near(AROUND), status: [], sort: text ? "relevance" : "plays", page: this.page,
      });
      if (this.search !== search) return;
      this.found = [...this.found, ...sets];
      this.more = left;
    } catch (error) {
      if (this.search !== search) return;
      this.wrong = asApiError(error).message;
      this.more = false;
    }
    this.search = null;
    if (!this.dialog.signal.aborted) this.draw();
  }

  // ── the list ──

  private draw(): void {
    const link = linkedDifficulty(this.field.value);
    const only = link !== null && (this.place === "osu" || isOsuLink(this.field.value));
    const linked = link === null ? [] : [this.linked(link)];
    const { rows, all } = only ? { rows: [], all: 0 } : this.place === "library" ? this.library() : this.online();
    const shown = [...linked, ...rows];
    const top = this.page && this.place === "osu" ? this.list.scrollTop : 0;
    this.list.innerHTML = shown.length ? shown.map(rowHtml).join("") + (this.place === "osu" && this.more && !only ? `<button class="btn btn-sm pick-more" type="button" data-more${this.search ? " disabled" : ""}>${t("More")}</button>` : "") : this.nothing();
    this.list.scrollTop = top;
    this.list.setAttribute("aria-busy", `${!!this.search}`);
    this.dialog.panel.querySelector(".pick-count")!.textContent = only || (this.search && !rows.length) ? "" : all > rows.length
      ? t("The best {n} of {total}", { n: rows.length, total: num(all) }) : tn(all, "{n} difficulty", "{n} difficulties");
    this.sync();
  }

  private nothing(): string {
    const { value } = this.field;
    if (this.place === "library") {
      return `<div class="pick-empty">${value ? t("Your library has nothing like that.") : t("Your library has nothing for this slot.")}<button class="btn btn-sm" type="button" data-place="osu">${icon("search")}<span>${t("Look on osu!")}</span></button></div>`;
    }
    if (this.search) return Array.from({ length: 7 }, () => `<div class="pick-row pick-ghost"><span class="t-art skeleton"></span><i class="skeleton"></i></div>`).join("");
    return `<div class="pick-empty">${esc(this.wrong) || t("osu! has nothing like that. Search for something else, or paste a difficulty's link.")}</div>`;
  }

  private alike(found: Likeness | null, map: Pick<MapRow, "mode" | "shares">): string[] {
    const wanted = found && wantedIn(this.pool, this.code, this.goal);
    if (!wanted) return [];
    return [`<b>${t("{pct}% alike", { pct: Math.round(found.score * 100) })}</b>`, ...differences(wanted.print, map, found, 1).map(esc)];
  }

  private library(): { rows: Shown[]; all: number } {
    const { mode, keys } = this.pool;
    const text = isOsuLink(this.field.value) ? "" : this.field.value;
    const { sets } = filterLibrary(store.index!, { ...DEFAULT_FILTER, text, mode, keys: mode === MANIA && keys ? [keys] : [] });
    const found = candidates(this.pool, this.code, sets.flatMap(({ maps }) => maps), this.strict, this.goal);
    return { all: found.length, rows: found.slice(0, MOST).map(({ place, stars, alike }) => this.own(place, stars, this.alike(alike, store.snap!.maps[place]))) };
  }

  private own(place: number, stars: number, alike: string[] = []): Shown {
    const { maps, sets } = store.snap!;
    const map = maps[place];
    const set = sets[map.set];
    const picture = map.bg ?? set.bg;
    const rate = rateOf(this.kind.mods);
    const facts = map.mode === MANIA
      ? [`LN ${Math.round(heldShare(map) * 100)}%`, alike.length ? "" : esc(map.category ?? "")]
      : [`${bpm(map.bpm * rate)} BPM`, duration(map.length / rate)];
    return {
      map: place, set: set.onlineId, stars, picture: picture ? thumbUrl(picture, 160) : "", title: displayTitle(set, store.prefs.unicode),
      about: `${map.version} · ${set.creator}`, facts: [...alike, ...facts, this.where(this.inPool.get(place))],
    };
  }
  private where(code: string | undefined): string {
    return code ? `<b>${t("in {slot}", { slot: esc(code) })}</b>` : "";
  }

  private online(): { rows: Shown[]; all: number } {
    const { mode, keys } = this.pool;
    const { mods, code } = this.kind;
    const factor = mode === MANIA ? harderBy(mods) : 1;
    const wanted = wantedIn(this.pool, this.code, this.goal);
    // nobody knows the patterns of those at osu!
    const plain = wanted && { ...wanted.print, sr: wanted.print.sr / factor, shares: undefined };
    const fits = (map: FoundMap): boolean => {
      const objects = map.circles + map.sliders;
      return map.matches && map.mode === mode && map.id !== this.there?.beatmapId && (mode !== MANIA || !keys || Math.round(map.cs) === keys)
        && (!this.strict || !objects || isKind(code, { mode, objects, holds: map.sliders }));
    };
    const found = this.found.flatMap((set) => set.maps.filter(fits).map((map) => ({ set, map, alike: plain && likeness(plain, foundPrint(map)) })));
    if (plain) found.sort((a, b) => b.alike!.score - a.alike!.score);
    else if (this.goal !== null) found.sort((a, b) => Math.abs(a.map.sr * factor - this.goal!) - Math.abs(b.map.sr * factor - this.goal!));
    return { all: found.length, rows: found.map(({ set, map, alike }) => this.others(set, map, alike)) };
  }

  private others(set: FoundSet, map: FoundMap, alike: Likeness | null): Shown {
    const rate = rateOf(this.kind.mods);
    const objects = map.circles + map.sliders;
    const inPool = this.inPoolOnline.get(map.id);
    const busy = this.coming === map.id;
    return {
      beatmap: map.id, set: set.id, stars: map.sr, busy, picture: osuCoverUrl(set.id), title: (store.prefs.unicode && set.titleUnicode) || set.title,
      about: busy ? t("Getting the chart…") : `${map.version} · ${set.creator}`,
      facts: [
        ...this.alike(alike, { mode: map.mode }), map.mode === MANIA && objects ? `LN ${Math.round((map.sliders / objects) * 100)}%` : "",
        `${bpm(map.bpm * rate)} BPM`, duration((map.length * 1000) / rate), this.where(inPool) || (this.owned.has(map.id) ? `<b>${t("in your library")}</b>` : ""),
      ],
    };
  }

  private linked(beatmap: number): Shown {
    const own = this.owned.get(beatmap);
    if (own !== undefined) return this.own(own, ownStars(store.snap!.maps[own], this.kind.mods));
    const busy = this.coming === beatmap;
    return {
      beatmap, busy, picture: "", title: t("osu! beatmap {id}", { id: beatmap }), about: busy ? t("Getting the chart…") : t("The one from your link"),
      facts: [this.where(this.inPoolOnline.get(beatmap))],
    };
  }

  // ── what's done ──

  private click(target: Element): void {
    const listen = target.closest<HTMLElement>("[data-listen]");
    if (listen) return playPreview({ id: Number(listen.dataset.listen) });
    const { place, goal } = target.closest<HTMLElement>("[data-place], [data-goal]")?.dataset ?? {};
    if (place) return this.goTo((lastPlace = place as Place));
    if (goal) {
      this.goal = Math.max(0, this.goal! + Number(goal) * STEP);
      return this.look();
    }
    const strict = target.closest("[data-strict]");
    if (strict) {
      this.strict = strict.classList.toggle("active");
      strict.setAttribute("aria-pressed", `${this.strict}`);
      return this.draw();
    }
    if (target.closest("[data-more]")) return void this.ask(true);
    this.take(target.closest<HTMLElement>(".pick-row"));
  }

  private key(event: KeyboardEvent): void {
    const row = (event.target as Element).closest<HTMLElement>(".pick-row");
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (by) {
      const rows = [...this.list.querySelectorAll<HTMLElement>(".pick-row[tabindex]")];
      const next = row ? rows.indexOf(row) + by : by > 0 ? 0 : -1;
      (rows[next] ?? (next < 0 ? this.field : null))?.focus();
    } else if (row && event.target === row && (event.key === "Enter" || event.key === " ")) this.take(row);
    else return;
    event.preventDefault();
  }

  private take(row: HTMLElement | null): void {
    const { map, beatmap } = row?.dataset ?? {};
    const place = map ? Number(map) : beatmap ? this.owned.get(Number(beatmap)) : undefined;
    if (place !== undefined) {
      this.dialog.close();
      void setPoolSlot(this.pool.id, this.code, place);
    } else if (beatmap && this.coming === null) void this.fetch(Number(beatmap));
  }
  private async fetch(beatmap: number): Promise<void> {
    this.coming = beatmap;
    this.draw();
    try {
      await setPoolSlotOnline(this.pool.id, this.code, `${beatmap}`);
      this.dialog.close();
    } catch (error) {
      toast(asApiError(error).message, { kind: "danger", timeout: 4000 });
      this.coming = null;
      this.draw();
    }
  }

  /** Marks what plays. */
  private readonly sync = (): void => {
    for (const button of this.list.querySelectorAll<HTMLElement>("[data-listen]")) button.classList.toggle("playing", previewing(Number(button.dataset.listen)));
  };
}

function rowHtml({ map, beatmap, set, picture, title, about, facts, stars, busy }: Shown): string {
  const listen = set ? `<button class="skill-listen" type="button" tabindex="-1" data-listen="${set}" aria-label="${t("Play the preview")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>` : "";
  const art = picture ? artHtml(picture) : `<span class="t-art pick-link">${icon("link")}</span>`;
  return `
    <div class="pick-row${busy ? " busy" : ""}" role="option" tabindex="0" ${map === undefined ? `data-beatmap="${beatmap}"` : `data-map="${map}"`}>
      ${art.replace(/<\/span>$/, `${listen}</span>`)}
      <span class="pick-song"><b class="t-title">${esc(title)}</b><span class="t-sub">${esc(about)}</span></span>
      <span class="pick-facts num">${facts.filter(Boolean).join(" · ")}</span>
      ${stars === undefined ? "<span></span>" : srChip(stars)}
    </div>`;
}
