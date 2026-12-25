/* library.ts: the library, and a collection's page, which is the library with only its maps. Sets
 * come as covers, as a wall of pictures or as a list whose rows unfold into difficulties. */
import { collectionEvents, createSmartCollection, DRAG_TYPE, ownCollection, isSmart, removeFromCollection, updateSmartCollection } from "../lib/collections";
import { displayTitle, esc, num } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { landmarks, type Landmark } from "../lib/landmarks";
import { DEFAULT_FILTER, filterLibrary, sortSets, type FilterResult, type FilterState, type SetSort } from "../lib/search";
import { events, setPrefs, store } from "../lib/store";
import type { CoverSize, LibraryLayout } from "../lib/types";
import { player } from "../player";
import { CARD_GAP, gridOf, wireCovers } from "../ui/cards";
import { attachSegIndicator, createSelect, openMenu, uiPrompt, type MenuEntry, type SelectHandle } from "../ui/controls";
import { icon } from "../ui/icons";
import { searchField, type SearchField } from "../ui/search-field";
import { rows, tiles, Windowed, type Layout } from "../ui/windowed";
import { openSet, setMenu } from "./actions";
import { collectionPicker } from "./collection-menu";
import { openDeleteWindow } from "./delete-window";
import { cleared, filterChips, FilterTray, isNarrowed, trayCount, type FilterChip } from "./library-filters";
import { dateColumn, itemElement, type Item } from "./library-items";

const SORTS: { value: SetSort; label: string }[] = [
  { value: "added", label: t("Date added") }, { value: "title", label: t("Title") }, { value: "artist", label: t("Artist") },
  { value: "creator", label: t("Mapper") }, { value: "sr", label: t("Star rating") }, { value: "bpm", label: "BPM" },
  { value: "length", label: t("Length") }, { value: "ranked", label: t("Ranked date") }, { value: "played", label: t("Last played") },
  { value: "plays", label: t("Most played") }, { value: "peak", label: t("Peak density") }, { value: "msd", label: "MSD" },
];
/** letters start at A, everything else at the most */
const upFirst = new Set<SetSort>(["title", "artist", "creator"]);

const LAYOUTS: [LibraryLayout, string, "grid" | "library" | "rows"][] = [["grid", t("Covers"), "grid"], ["wall", t("Wall"), "library"], ["list", t("List"), "rows"]];
const SIZES: [CoverSize, string, number][] = [["small", t("Small covers"), 158], ["medium", t("Medium covers"), 212], ["large", t("Large covers"), 330]];
const RULESETS: [number, string][] = [[-1, t("All")], [0, "osu!"], [1, "taiko"], [2, "catch"], [3, "mania"]];
const KEYS = [4, 5, 6, 7, 8, 9, 10];

/** px, as in library.css */
const ROW = 66;
const DIFF_ROW = 44;
const AFTER_DIFFS = 10;
const CARD_TEXT = 72;

export interface LibraryOptions {
  title: string | (() => string);
  /** next to the count */
  subtitle?: () => string;
  emptyHint?: string;
  /** the library itself: its ruleset, order and layout are remembered */
  persistent?: boolean;
  /** a collection's page: its maps, its menu, and its id if maps can be taken out */
  restrict?: () => Set<number> | undefined;
  menu?: (at: Element) => void;
  collection?: string;
  /** the search changed here */
  onQuery?: (text: string) => void;
  /** a search can be kept as a smart collection: this is the new one */
  onSmartSaved?: (id: string) => void;
}

export class LibraryView {
  readonly el = document.createElement("section");
  private filter: FilterState = { ...DEFAULT_FILTER, keys: [] };
  private sort: SetSort = "added";
  private desc = true;
  private layout: LibraryLayout = "list";

  private result: FilterResult = { sets: [], mapCount: 0 };
  private items: Item[] = [];
  private marks: Landmark[] = [];
  private unfolded = new Set<number>();
  private picked = new Set<number>();
  /** where a shift-click's span starts */
  private pickedLast = -1;
  private columns = 1;
  private coverWidth = 212;
  /** changed while it was hidden */
  private waiting = false;
  private editing: { id: string; name: string } | null = null;

  private readonly body: HTMLElement;
  private readonly list: Windowed;
  private readonly tray: FilterTray;
  private readonly field: SearchField;
  private readonly sorter: SelectHandle<SetSort>;
  private readonly stop: (() => void)[] = [];
  private readonly size = new ResizeObserver(() => this.fit());

  constructor(private readonly o: LibraryOptions) {
    if (o.persistent) {
      const { prefs } = store;
      this.filter = { ...this.filter, mode: prefs.mode, keys: [...prefs.keys] };
      this.sort = SORTS.some((s) => s.value === prefs.sort) ? (prefs.sort as SetSort) : "added";
      this.desc = prefs.sortDesc;
      this.layout = LAYOUTS.some(([layout]) => layout === prefs.layout) ? prefs.layout : "grid";
    }
    const { el } = this;
    el.className = "view lib-view";
    el.innerHTML = `
      <header class="lib-head">
        <div class="lib-head-text"><div class="lib-title"><h1 class="view-title"></h1>${o.menu ? `<button class="icon-btn lib-menu" type="button" data-tip="${t("Collection")}" aria-label="${t("Collection actions")}">${icon("more")}</button>` : ""}</div>
          <p class="view-sub lib-count num"></p></div>
        <div class="lib-head-tools">
          <button class="icon-btn" type="button" data-do="random" data-tip="${t("Open a random map")}" aria-label="${t("Open a random map")}">${icon("shuffle")}</button>
          <span class="lib-sort"></span>
          <button class="icon-btn lib-way" type="button" data-do="turn" aria-label="${t("Sort direction")}"></button>
          <div class="seg-pill lib-layouts" role="group" aria-label="${t("Layout")}">${LAYOUTS.map(([layout, label, ic]) => `<button type="button" data-layout="${layout}" data-tip="${label}" aria-label="${label}">${icon(ic)}</button>`).join("")}</div>
          <button class="icon-btn" type="button" data-do="more" data-tip="${t("The sets shown here")}" aria-label="${t("The sets shown here")}">${icon("more-vert")}</button>
        </div>
      </header>
      <div class="lib-dock">
        <div class="lib-toolbar">
          <div class="seg-pill lib-modes" role="group" aria-label="${t("Ruleset")}">${RULESETS.map(([mode, label]) => `<button type="button" data-mode="${mode}">${label}</button>`).join("")}</div>
          <div class="lib-keys" role="group" aria-label="${t("Keys")}">${KEYS.map((k) => `<button type="button" data-keys="${k}">${k}K</button>`).join("")}</div>
          <span class="lib-toolbar-gap"></span>
          <label class="lib-find"></label>
          <button class="btn btn-ghost lib-filters-btn" type="button" data-do="filters" aria-expanded="false">${icon("sliders")}<span></span></button>
        </div>
        <div class="lib-chips" hidden></div>
        <div class="lib-columns" hidden></div>
        <nav class="lib-rail" aria-label="${t("Jump to")}"></nav>
      </div>
      <div class="lib-body"></div>
      <div class="empty-state lib-empty" hidden></div>
      <div class="lib-picked" role="toolbar" aria-label="${t("Selected sets")}" inert></div>`;

    this.body = this.part(".lib-body");
    this.tray = new FilterTray(this.filter, (part) => this.change(part), () => this.o.restrict?.());
    this.part(".lib-toolbar").after(this.tray.el);
    this.field = searchField(this.part(".lib-find"), o.persistent ? t("Search the library") : t("Search in here"), (text) => this.setQuery(text));
    this.sorter = createSelect(SORTS, this.sort, (by) => this.sortBy(by, !upFirst.has(by)), { prefix: t("Sort"), tip: t("Sort sets by") });
    this.part(".lib-sort").replaceWith(this.sorter.el);
    this.list = new Windowed({
      scroller: el,
      body: this.body,
      margin: 700,
      key: (i) => (this.items[i].map === undefined ? `s${this.items[i].result.set}` : `m${this.items[i].map}`),
      stamp: (i) => this.stamp(i),
      draw: (i) => this.draw(i),
      placed: (i, item) => this.place(i, item),
    });
    wireCovers(this.body);
    this.listen();
    attachSegIndicator(this.part(".lib-modes"));
    attachSegIndicator(this.part(".lib-layouts"));
    this.controls();
    this.title();
    this.size.observe(el);
    this.size.observe(this.part(".lib-dock"));
    this.stop.push(
      events.on("library", () => this.reread()),
      events.on("prefs", (changed) => ("unicode" in changed || "coverSize" in changed) && this.reread()),
      player.bus.on("track", () => this.playing()),
      player.bus.on("state", () => this.playing()),
      collectionEvents.on("collections", () => this.pickedBar()),
    );
    this.run();
  }

  private part<E extends HTMLElement = HTMLElement>(selector: string): E {
    return this.el.querySelector<E>(selector)!;
  }

  // ── what's shown ─────────────────────────────────────────────────────────

  get query(): string {
    return this.filter.text;
  }

  setQuery(text: string): void {
    if (text !== this.filter.text) this.change({ text });
  }

  focusSearch(): void {
    this.field.input.focus();
    this.field.input.select();
  }

  /** The library was read again, or looks different: everything is drawn anew. */
  private reread(): void {
    this.drawnAs++;
    this.run();
  }
  private drawnAs = 0;

  /** The collection of this page changed. */
  refresh(): void {
    this.title();
    this.run({ glide: true });
  }

  private title(): void {
    const { title } = this.o;
    this.part(".view-title").textContent = typeof title === "string" ? title : title();
  }

  private change(part: Partial<FilterState>): void {
    this.filter = { ...this.filter, ...part };
    if (this.o.persistent && ("mode" in part || "keys" in part)) setPrefs({ mode: this.filter.mode, keys: this.filter.keys });
    this.controls();
    this.run({ top: true, glide: true });
    if ("text" in part) this.o.onQuery?.(this.filter.text);
  }

  private sortBy(by: SetSort, desc: boolean): void {
    this.sort = by;
    this.desc = desc;
    if (this.o.persistent) setPrefs({ sort: by, sortDesc: desc });
    this.controls();
    this.run({ top: true, glide: true });
  }

  /** Looks up what fits the filter, in order, and shows it. */
  private run({ top = false, glide = false } = {}): void {
    const { index, snap } = store;
    if (!index || !snap) return;
    this.result = filterLibrary(index, this.filter, this.o.restrict?.());
    sortSets(index, this.result.sets, this.sort, this.desc);
    this.marks = landmarks(snap, this.result.sets, this.sort, this.desc);
    const shown = new Set(this.result.sets.map((r) => r.set));
    for (const set of this.picked) if (!shown.has(set)) this.picked.delete(set);
    this.gather();
    this.count();
    this.chips();
    this.empty();
    this.rail();
    this.pickedBar();
    this.fit({ top, glide, always: true });
  }

  private gather(): void {
    this.items = this.result.sets.flatMap((result): Item[] => [
      { result, nth: 0 },
      ...(this.layout === "list" && this.unfolded.has(result.set) ? result.maps.map((map, nth) => ({ result, map, nth })) : []),
    ]);
  }

  /** Lays the items out for the width there is. */
  private fit({ top = false, glide = false, always = false } = {}): void {
    const width = this.body.clientWidth;
    if (!store.snap) return;
    if (!width) {
      // not on screen: laid out once it is
      this.waiting ||= always;
      return;
    }
    always ||= this.waiting;
    this.waiting = false;
    this.el.style.setProperty("--view-h", `${this.el.clientHeight}px`);
    this.el.style.setProperty("--dock-h", `${this.part(".lib-dock").offsetHeight}px`);
    const { layout, items } = this;
    const least = SIZES.find(([size]) => size === store.prefs.coverSize)?.[2] ?? 212;
    const before = `${this.columns} ${this.coverWidth}`;
    let place: Layout;
    if (layout === "list") {
      this.columns = 1;
      place = rows(items.length, (i) => (items[i].map === undefined ? ROW : items[i].nth === items[i].result.maps.length - 1 ? DIFF_ROW + AFTER_DIFFS : DIFF_ROW));
    } else if (layout === "wall") {
      const gap = 6;
      this.columns = Math.max(2, Math.floor((width + gap) / (least * 0.72 + gap)));
      this.coverWidth = (width - gap * (this.columns - 1)) / this.columns;
      place = tiles(items.length, this.columns, this.coverWidth, this.coverWidth, [gap, gap]);
    } else {
      const { cols, cardW } = gridOf(width, least);
      this.columns = cols;
      this.coverWidth = cardW;
      place = tiles(items.length, cols, cardW, Math.round((cardW * 9) / 16) + CARD_TEXT, [CARD_GAP, 24]);
    }
    if (!always && before === `${this.columns} ${this.coverWidth}`) return;
    this.list.show(place, { glide, ...(top ? { top: 0 } : {}) });
    this.playing();
    this.where();
  }

  /** What an item was drawn from. */
  private stamp(i: number): string {
    const { result, nth } = this.items[i];
    const { layout, sort, coverWidth, filter } = this;
    return [this.drawnAs, layout, layout === "list" ? dateColumn(sort) : coverWidth > 300, filter.showHidden, nth, result.maps.join()].join(" ");
  }

  private draw(i: number): HTMLElement {
    const { layout, sort, items, filter } = this;
    return itemElement(items[i], { layout, sort, width: this.coverWidth, showHidden: filter.showHidden, unfolded: this.unfolded.has(items[i].result.set) });
  }

  /** What depends on where an item is, and on what's picked. */
  private place(i: number, el: HTMLElement): void {
    const { result, map } = this.items[i];
    el.dataset.i = String(i);
    el.classList.toggle("odd", this.layout !== "list" && (i % this.columns) % 2 === 1);
    el.classList.toggle("picked", this.picked.has(result.set));
    if (map === undefined && this.layout === "list") {
      const open = this.unfolded.has(result.set);
      el.classList.toggle("open", open);
      el.setAttribute("aria-expanded", String(open));
    }
  }

  /** The song that's on. */
  private playing(): void {
    const set = player.now?.set;
    for (const el of this.body.querySelectorAll<HTMLElement>(".lib-item:not(.sub-row)")) {
      const on = el.dataset.set === String(set);
      el.classList.toggle("playing", on);
      el.classList.toggle("paused", on && !player.playing);
    }
  }

  // ── around the list ──────────────────────────────────────────────────────

  private controls(): void {
    const { filter } = this;
    this.el.dataset.layout = this.layout;
    const press = (selector: string, on: (b: HTMLElement) => boolean) => {
      for (const b of this.el.querySelectorAll<HTMLElement>(selector)) {
        b.classList.toggle("active", on(b));
        b.setAttribute("aria-pressed", String(on(b)));
      }
    };
    press("[data-mode]", (b) => Number(b.dataset.mode) === filter.mode);
    press("[data-keys]", (b) => filter.keys.includes(Number(b.dataset.keys)));
    press("[data-layout]", (b) => b.dataset.layout === this.layout);
    this.part(".lib-keys").hidden = filter.mode !== 3;
    this.sorter.value = this.sort;
    const way = this.part(".lib-way");
    way.classList.toggle("up", !this.desc);
    way.innerHTML ||= icon("arrow-down");
    way.dataset.tip = this.desc ? t("Descending") : t("Ascending");
    const filters = this.part(".lib-filters-btn");
    const on = trayCount(filter);
    filters.classList.toggle("active", on > 0);
    filters.querySelector("span")!.textContent = on ? `${t("Filters")} · ${on}` : t("Filters");
    this.field.set(filter.text);
    this.tray.sync(filter);
    const columns = this.part(".lib-columns");
    columns.hidden = this.layout !== "list";
    if (!columns.hidden) columns.innerHTML = this.columnsHtml();
  }

  private columnsHtml(): string {
    const dates = { added: t("Added"), ranked: t("Ranked"), played: t("Played") };
    const date = dateColumn(this.sort);
    const columns: [cls: string, label: string, sort?: SetSort][] = [
      ["row-art", ""], ["row-name", t("Title"), "title"], ["row-mapper", t("Mapper"), "creator"], ["row-diffs", t("Difficulties")], ["row-stars", t("Stars"), "sr"],
      ["row-bpm", "BPM", "bpm"], ["row-length", t("Length"), "length"], ["row-date", dates[date], date], ["row-best", t("Best")], ["row-open", ""],
    ];
    return columns.map(([cls, label, by]) => {
      if (!by) return `<span class="${cls}">${label}</span>`;
      const on = by === this.sort;
      return `<button type="button" class="${cls}${on ? " on" : ""}" data-sort="${by}">${label}${on ? icon(this.desc ? "arrow-down" : "arrow-up") : ""}</button>`;
    }).join("");
  }

  private count(): void {
    const { snap } = store;
    const { sets, mapCount } = this.result;
    const within = this.o.restrict?.();
    const all = within ? new Set([...within].map((m) => snap!.maps[m].set)).size : snap!.sets.filter((s) => s.maps.length).length;
    const setText = sets.length === all ? tn(all, "{n} set", "{n} sets") : tn(all, "{shown} of {n} set", "{shown} of {n} sets", { shown: num(sets.length) });
    this.part(".lib-count").textContent = [setText, tn(mapCount, "{n} difficulty", "{n} difficulties"), this.o.subtitle?.()].filter(Boolean).join(" · ");
  }

  /** The filters in words, each with its own way out; and keeping them as a collection. */
  private chips(): void {
    const chips = filterChips(this.filter);
    const box = this.part(".lib-chips");
    const keep = this.o.onSmartSaved && (chips.length > 0 || this.filter.keys.length > 0);
    box.hidden = !chips.length && !keep && !this.editing;
    this.shownChips = chips;
    const keepButton = `<button class="btn btn-ghost btn-sm" type="button" data-do="keep">${icon("collection")}${t("Save as smart collection")}</button>`;
    const edit = this.editing && `<span class="lib-editing">${t("Editing {name}", { name: `<b>${esc(this.editing.name)}</b>` })}</span>
      <button class="btn btn-primary btn-sm" type="button" data-do="update">${t("Save search")}</button><button class="btn btn-ghost btn-sm" type="button" data-do="stop">${t("Done")}</button>`;
    box.innerHTML = [
      ...chips.map((c, i) => `<button class="lib-chip" type="button" data-chip="${i}" aria-label="${esc(t("Remove {filter}", { filter: c.label }))}">${esc(c.label)}${icon("x")}</button>`),
      chips.length > 1 ? `<button class="btn btn-ghost btn-sm" type="button" data-do="clear">${t("Reset filters")}</button>` : "",
      `<span class="lib-toolbar-gap"></span>`,
      edit ?? (keep ? keepButton : ""),
    ].join("");
  }
  private shownChips: FilterChip[] = [];

  private empty(): void {
    const el = this.part(".lib-empty");
    el.hidden = this.result.sets.length > 0;
    if (el.hidden) return;
    const [ic, title, text] = isNarrowed(this.filter)
      ? (["search-duo", t("Nothing matches"), t("Try fewer words or loosen a filter.")] as const)
      : (["collection-duo", t("Nothing here yet"), this.o.emptyHint ?? ""] as const);
    const button = ic === "search-duo" ? `<button class="btn btn-sm" type="button" data-do="everything">${t("Reset search and filters")}</button>` : "";
    el.innerHTML = `${icon(ic)}<div class="empty-title">${title}</div><div class="empty-sub">${esc(text)}</div>${button}`;
  }

  // ── the rail to jump along ───────────────────────────────────────────────

  private rail(): void {
    const rail = this.part(".lib-rail");
    rail.hidden = this.marks.length < 3;
    rail.innerHTML = this.marks.map((m, i) => `<button type="button" tabindex="-1" data-mark="${i}" data-long="${esc(m.long)}" aria-label="${esc(m.long)}">${esc(m.short)}</button>`).join("");
  }

  /** Marks where on the rail the list is. */
  private where(): void {
    const top = this.items[this.list.topmost(this.covered)];
    const at = top ? this.result.sets.indexOf(top.result) : 0;
    const now = this.marks.findLastIndex((m) => m.at <= at);
    this.el.querySelectorAll(".lib-rail button").forEach((b, i) => b.classList.toggle("on", i === now));
  }

  private jump(mark: number): void {
    const to = this.result.sets[this.marks[mark]?.at];
    if (to) this.list.reveal(this.items.findIndex((item) => item.result === to), undefined, { start: true, covered: this.covered + 8 });
    this.where();
  }

  /** px of the list that lie under the toolbar */
  private get covered(): number {
    return this.part(".lib-dock").offsetHeight;
  }

  // ── picking sets ─────────────────────────────────────────────────────────

  private pick(i: number, span = false): void {
    const { set } = this.items[i].result;
    const order = this.result.sets.map((r) => r.set);
    if (span && this.pickedLast >= 0) {
      const [a, b] = [order.indexOf(this.pickedLast), order.indexOf(set)].sort((x, y) => x - y);
      for (const s of order.slice(Math.max(0, a), b + 1)) this.picked.add(s);
    } else if (!this.picked.delete(set)) this.picked.add(set);
    this.pickedLast = set;
    this.repick();
  }

  private pickAll(all: boolean): void {
    this.picked = new Set(all ? this.result.sets.map((r) => r.set) : []);
    this.repick();
  }

  private repick(): void {
    for (const el of this.body.querySelectorAll<HTMLElement>(".lib-item")) el.classList.toggle("picked", this.picked.has(Number(el.dataset.set)));
    this.pickedBar();
  }

  private pickedBar(): void {
    const bar = this.part(".lib-picked");
    const n = this.picked.size;
    this.el.classList.toggle("picking", n > 0);
    bar.inert = !n;
    // it leaves with what it said
    if (!n) return;
    const button = (what: string, ic: Parameters<typeof icon>[0], label: string, cls = "btn-ghost") => `<button class="btn ${cls}" type="button" data-do="${what}">${icon(ic)}${label}</button>`;
    bar.innerHTML = `<b class="num">${tn(n, "{n} set selected", "{n} sets selected")}</b>
      ${button("play-picked", "play", t("Play"))}${button("collect", "collection", t("Add to collection…"))}
      ${this.takesOut ? button("take-out", "minus", t("Take out")) : ""}
      ${this.deletable(this.pickedSets).length ? button("delete", "trash", t("Delete…"), "btn-ghost danger") : ""}
      <button class="icon-btn" type="button" data-do="unpick" data-tip="Esc" aria-label="${t("Clear selection")}">${icon("x")}</button>`;
  }

  /** The picked sets in the order they're shown. */
  private get pickedSets(): number[] {
    return this.result.sets.map((r) => r.set).filter((set) => this.picked.has(set));
  }

  /** Their maps that are shown. */
  private mapsOf(sets: Iterable<number>): number[] {
    const wanted = new Set(sets);
    return this.result.sets.filter((r) => wanted.has(r.set)).flatMap((r) => r.maps);
  }

  private get takesOut(): boolean {
    const own = this.o.collection && ownCollection(this.o.collection);
    return !!own && !isSmart(own);
  }

  private deletable(sets: number[]): number[] {
    return sets.filter((i) => store.snap!.sets[i].from !== "stable" && !store.snap!.sets[i].protected);
  }

  // ── things to do ─────────────────────────────────────────────────────────

  private readonly doing: Record<string, (at: HTMLElement) => void> = {
    random: () => {
      const { sets } = this.result;
      const one = sets[Math.floor(Math.random() * sets.length)];
      if (one) openSet(one.set, one.maps[Math.floor(Math.random() * one.maps.length)]);
    },
    turn: () => this.sortBy(this.sort, !this.desc),
    more: (at) => this.shownMenu(at),
    filters: (at) => {
      this.tray.toggle();
      at.setAttribute("aria-expanded", String(this.tray.open));
    },
    clear: () => this.change({ ...cleared(this.filter) }),
    everything: () => this.change({ ...DEFAULT_FILTER, keys: [] }),
    keep: () => void this.keepSearch(),
    update: () => {
      if (this.editing) void updateSmartCollection(this.editing.id, this.filter).then((ok) => ok && this.doing.stop(this.el));
    },
    stop: () => {
      this.editing = null;
      this.chips();
    },
    unpick: () => this.pickAll(false),
    "play-picked": () => {
      const sets = this.pickedSets;
      player.playSet(sets[0], undefined, sets);
    },
    collect: (at) => collectionPicker(at, this.mapsOf(this.picked)),
    "take-out": () => void removeFromCollection(this.o.collection!, this.mapsOf(this.picked)),
    delete: () => openDeleteWindow({ what: t("selected sets"), sets: this.deletable(this.pickedSets) }),
  };

  private async keepSearch(): Promise<void> {
    const { filter } = this;
    const guess = [...filter.keys.map((k) => `${k}K`), ...filterChips(filter).map((c) => c.label.replace(/[“”]/g, ""))].join(" ").slice(0, 100);
    const about = t("It fills itself with whatever in your library matches these filters, now and after every import.");
    const name = await uiPrompt(about, { title: t("Save as smart collection"), value: guess, placeholder: t("Name"), confirmLabel: t("Save") });
    const id = name && (await createSmartCollection(name, filter));
    if (id) this.o.onSmartSaved?.(id);
  }

  /** Puts a smart collection's search into the filters, to change it. */
  editSmart(id: string, name: string, filter: FilterState): void {
    this.editing = { id, name };
    this.change({ ...filter, keys: [...filter.keys], status: [...filter.status] });
  }

  private shownMenu(at: HTMLElement): void {
    const sets = this.result.sets.map((r) => r.set);
    const gone = this.deletable(sets);
    const what = this.o.restrict ? t("sets in this collection") : isNarrowed(this.filter) ? t("sets shown here") : t("sets in your library");
    const sizes = SIZES.map(([size, label]): MenuEntry => ({ label, checked: store.prefs.coverSize === size, radio: "size", keepOpen: true, action: () => setPrefs({ coverSize: size }) }));
    openMenu(at, [
      ...(this.layout === "list" ? [] : [{ group: t("Size") }, ...sizes]),
      { group: tn(sets.length, "{n} set shown", "{n} sets shown") },
      { label: t("Select all"), icon: "check", hint: "Ctrl A", disabled: !sets.length, action: () => this.pickAll(true) },
      { label: t("Add all to a collection…"), icon: "collection", disabled: !sets.length, action: () => collectionPicker(at, this.mapsOf(sets)) },
      ...(this.o.onSmartSaved && isNarrowed(this.filter) ? [{ label: t("Save as smart collection"), icon: "sliders", action: this.doing.keep } as MenuEntry] : []),
      "sep",
      {
        label: t("Delete in osu!lazer…"), icon: "trash", danger: true, disabled: !gone.length,
        ...(gone.length < sets.length ? { hint: t("{n} of them", { n: num(gone.length) }) } : {}),
        action: () => openDeleteWindow({ what, sets: gone }),
      },
    ], { minWidth: 240 });
  }

  private unfold(i: number): void {
    const { result } = this.items[i];
    const open = !this.unfolded.delete(result.set);
    if (open) this.unfolded.add(result.set);
    this.gather();
    this.fit({ glide: true, always: true });
    const at = this.items.findIndex((item) => item.result === result);
    if (open) this.list.reveal(at, at + result.maps.length, { covered: this.covered, smooth: true });
  }

  private open({ result, map }: Item): void {
    openSet(result.set, map ?? result.maps[0]);
  }

  // ── listening ────────────────────────────────────────────────────────────

  private itemAt(target: EventTarget | null): { i: number; item: Item; el: HTMLElement } | null {
    const el = target instanceof Element ? target.closest<HTMLElement>(".lib-item") : null;
    const i = Number(el?.dataset.i ?? -1);
    return el && this.items[i] ? { i, item: this.items[i], el } : null;
  }

  private listen(): void {
    const { el } = this;
    el.addEventListener("click", (e) => this.click(e));
    el.addEventListener("dblclick", (e) => {
      const hit = this.itemAt(e.target);
      if (hit && hit.item.map === undefined && this.layout === "list" && !(e.target as Element).closest("button")) this.open(hit.item);
    });
    el.addEventListener("keydown", (e) => this.key(e));
    el.addEventListener("scroll", () => this.where(), { passive: true });
    el.addEventListener("contextmenu", (e) => {
      const hit = this.itemAt(e.target);
      if (!hit) return;
      e.preventDefault();
      const { result, map } = hit.item;
      const select: MenuEntry = { label: this.picked.has(result.set) ? t("Deselect") : t("Select"), icon: "check", action: () => this.pick(hit.i) };
      setMenu({ x: e.clientX, y: e.clientY }, result.set, map, { onSearch: (text) => this.setQuery(text), collection: this.o.collection, extra: [select] });
    });
    el.addEventListener("dragstart", (e) => {
      const hit = this.itemAt(e.target);
      const data = e.dataTransfer;
      if (!hit || !data) return;
      const { result, map } = hit.item;
      // a picked one takes the others along
      const maps = this.picked.has(result.set) ? this.mapsOf(this.picked) : map === undefined ? result.maps : [map];
      data.setData(DRAG_TYPE, JSON.stringify(maps.map((m) => store.snap!.maps[m].id)));
      data.setData("text/plain", displayTitle(store.snap!.sets[result.set], store.prefs.unicode));
      data.effectAllowed = "copy";
    });
    // covers lean towards the pointer and catch its light
    this.body.addEventListener("pointermove", (e) => {
      const art = (e.target as Element).closest<HTMLElement>(".card-art, .tile");
      if (!art) return;
      const box = art.getBoundingClientRect();
      art.style.setProperty("--px", ((e.clientX - box.left) / box.width).toFixed(3));
      art.style.setProperty("--py", ((e.clientY - box.top) / box.height).toFixed(3));
    }, { passive: true });

    const rail = this.part(".lib-rail");
    const slide = (e: PointerEvent) => {
      const mark = document.elementsFromPoint(rail.getBoundingClientRect().left + 8, e.clientY).find((x) => x.matches(".lib-rail button")) as HTMLElement | undefined;
      if (mark) this.jump(Number(mark.dataset.mark));
    };
    rail.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      rail.setPointerCapture(e.pointerId);
      rail.classList.add("sliding");
      slide(e);
    });
    rail.addEventListener("pointermove", (e) => rail.hasPointerCapture(e.pointerId) && slide(e));
    rail.addEventListener("lostpointercapture", () => rail.classList.remove("sliding"));
  }

  private click(e: MouseEvent): void {
    const target = e.target as Element;
    const button = target.closest<HTMLElement>("button");
    const { mode, keys, layout, sort, chip, do: what } = button?.dataset ?? {};
    if (what) return this.doing[what]?.(button!);
    if (button?.matches(".lib-menu")) return this.o.menu?.(button);
    if (mode !== undefined) return this.change({ mode: Number(mode), keys: mode === "3" ? this.filter.keys : [] });
    if (keys !== undefined) return this.change({ keys: this.nextKeys(Number(keys), e.ctrlKey || e.metaKey || e.shiftKey) });
    if (sort) return this.sortBy(sort as SetSort, sort === this.sort ? !this.desc : !upFirst.has(sort as SetSort));
    if (chip !== undefined) return this.change(this.shownChips[Number(chip)].without);
    if (layout) return this.show(layout as LibraryLayout);

    const hit = this.itemAt(target);
    if (!hit) return;
    const { i, item } = hit;
    if (target.closest(".card-play, .t-play")) return player.playSet(item.result.set, item.map, this.result.sets.map((r) => r.set));
    if (target.closest(".lib-tick") || e.ctrlKey || e.metaKey) return this.pick(i);
    if (e.shiftKey) return this.pick(i, true);
    if (this.picked.size && item.map === undefined && !target.closest("[data-open]")) return this.pick(i);
    if (this.layout === "list" && item.map === undefined && !target.closest("[data-open]")) return this.unfold(i);
    this.open(item);
  }

  /** One key count, or with Ctrl several. */
  private nextKeys(k: number, several: boolean): number[] {
    const { keys } = this.filter;
    if (!several) return keys.length === 1 && keys[0] === k ? [] : [k];
    return (keys.includes(k) ? keys.filter((x) => x !== k) : [...keys, k]).sort((a, b) => a - b);
  }

  private show(layout: LibraryLayout): void {
    if (layout === this.layout) return;
    this.layout = layout;
    if (this.o.persistent) setPrefs({ layout });
    this.controls();
    this.run({ top: true, glide: true });
  }

  private key(e: KeyboardEvent): void {
    if ((e.target as Element).closest("input, textarea, .lib-dock, .lib-head")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      return this.pickAll(true);
    }
    if (e.key === "Escape" && this.picked.size) {
      e.stopPropagation();
      return this.pickAll(false);
    }
    const hit = this.itemAt(e.target);
    if (!hit || e.target !== hit.el) return;
    const { i, item } = hit;
    const steps: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: this.columns, ArrowUp: -this.columns, Home: -i, End: this.items.length - 1 - i };
    if (e.key in steps) {
      const to = i + steps[e.key];
      e.preventDefault();
      if (to < 0 || to >= this.items.length) return;
      this.list.reveal(to, to, { covered: this.covered + 8 });
      return this.list.element(to)?.focus({ preventScroll: true });
    }
    if (e.key === " ") {
      e.preventDefault();
      this.pick(i, e.shiftKey);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (this.layout === "list" && item.map === undefined && !e.shiftKey) this.unfold(i);
      else this.open(item);
    }
  }

  destroy(): void {
    this.stop.forEach((off) => off());
    this.size.disconnect();
    this.list.destroy();
    this.el.remove();
  }
}
