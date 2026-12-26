/* maps.ts: osu!'s beatmaps, as the mirrors find them (src-tauri/src/mirror_search.rs; osu!'s own servers aren't
 * asked), or the library's with "Only my maps". More come as one scrolls. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError } from "../../lib/api";
import { keepSearch, recentMaps, rememberMap } from "../../lib/browse-memory";
import { needOnline } from "../../lib/consent";
import { bpm, date, esc, fixed, statusLabel } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { importEvents, importTarget, setLink } from "../../lib/importing";
import { isLater, toggleLater } from "../../lib/kept";
import { go } from "../../lib/router";
import { events, store } from "../../lib/store";
import type { FoundSet, MirrorSort } from "../../lib/types";
import { onlyMine } from "../../lib/web-maps";
import { cardDiffs, ghostCards, gridOf, keysText, onlineCard, previewButton } from "../../ui/cards";
import { attachSegIndicator, createSelect, openMenu, toast, type MenuEntry, type SelectOption } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { mineChip } from "../../ui/mine-chip";
import { wireCloseLazer } from "../../ui/osu-launch";
import { playPreview, previewEvents, previewing, stopPreview, syncPreviews } from "../../ui/preview";
import { starField } from "../../ui/range";
import { openSet } from "../actions";
import { openImport } from "../import";
import { add, addAllHtml, askLazer, canCome, lazerIsOpen, lazerNote, offerHtml, takes } from "./add";
import { firstWish, isOwned, isUsual, owned, placeOf, searchLibrary, USUAL, usualStars, type Owned } from "./find";

const RULESETS: [mode: number, name: string][] = [[-1, t("All")], [0, "osu!"], [1, "taiko"], [2, "catch"], [3, "mania"]];
const KEYS = [4, 5, 6, 7, 8, 9, 10];
const ORDERS: SelectOption<MirrorSort>[] = [
  { value: "relevance", label: t("Best match") },
  { value: "ranked", label: t("Newest ranked") },
  { value: "newest", label: t("Recently updated") },
  { value: "plays", label: t("Most played") },
  { value: "favourites", label: t("Most favourited") },
  { value: "stars", label: t("Easiest first") },
];
const STATUSES: [name: string, values: number[]][] = [
  [t("Ranked"), [1, 2]], [t("Loved"), [4]], [t("Qualified"), [3]], [t("Pending / WIP"), [0, -1]], [t("Graveyard"), [-2]],
];
/** how far from one's own stars "around your level" goes, down and up */
const AROUND = [0.4, 0.5];
/** ms from the last key to the search */
const PAUSE = 450;
/** how many of the library's come at a time */
const PAGE = 60;
/** px before the end at which more are fetched */
const EARLY = 600;
/** so many pages in a row with nothing to show, and the next one only comes when it's asked for */
const VAIN = 3;

type Look = "idle" | "first" | "more" | "offline";

const emptyHtml = (picture: "search-duo" | "alert", title: string, text: string, button = ""): string =>
  `<div class="empty-state br-empty">${icon(picture)}<div class="empty-title">${title}</div><div class="empty-sub">${text}</div>${button}</div>`;
const doButton = (what: string, text: string, className = ""): string => `<button class="btn btn-sm ${className}" type="button" data-do="${what}">${text}</button>`;

export class MapsPage {
  readonly el = document.createElement("div");
  /** goes into the page's head */
  readonly order: HTMLElement;
  private readonly wish = firstWish();
  private sets: FoundSet[] = [];
  private look: Look = "idle";
  private error = "";
  private more = false;
  private mirror = "";
  /** the mirror that answered can't sort */
  private plain = false;
  private vain = 0;
  /** counts the searches: what an older one brings isn't wanted any more */
  private turn = 0;
  private typing = 0;
  /** something changed while another page was open */
  private stale = false;
  private readonly unhook: (() => void)[];
  private readonly atEnd = new IntersectionObserver(([{ isIntersecting }]) => isIntersecting && this.goOn(), { rootMargin: `${EARLY}px 0px` });

  constructor() {
    const { el, wish } = this;
    el.className = "br-maps";
    el.innerHTML = `
      <div class="lib-toolbar br-toolbar">
        <div class="seg-pill lib-modes" role="tablist" aria-label="${t("Ruleset")}">${RULESETS.map(([mode, name]) => `<button type="button" data-mode="${mode}">${name}</button>`).join("")}</div>
        <div class="lib-keys" role="group" aria-label="${t("Keys")}">${KEYS.map((n) => `<button type="button" data-keys="${n}">${n}K</button>`).join("")}</div>
        <span class="lib-toolbar-gap"></span>
        <label class="br-search">${icon("search")}<input type="search" spellcheck="false" autocomplete="off" placeholder="${t("Title, artist, mapper or tags")}" aria-label="${t("Search the mirrors")}"><kbd>/</kbd></label>
        <button class="btn btn-ghost lib-filters-btn" type="button" data-do="filters">${icon("sliders")}<span>${t("Filters")}</span></button>
      </div>
      <div class="br-quick"></div>
      <div class="br-lazer" hidden></div>
      <div class="br-list map-grid"></div>
      <div class="br-foot"></div>`;
    this.field.value = wish.text;
    this.order = createSelect(ORDERS, wish.sort, (sort) => {
      wish.sort = sort;
      this.search();
    }, { prefix: t("Sort"), tip: t("Sort the sets by") }).el;
    attachSegIndicator(this.part(".lib-modes"));
    wireCloseLazer(this.part(".br-lazer"), async () => {
      await this.lookAtLazer();
      return lazerIsOpen();
    });
    this.wire();
    this.atEnd.observe(this.part(".br-foot"));

    const preview = (): void => syncPreviews(el);
    previewEvents.add(preview);
    this.unhook = [
      () => previewEvents.delete(preview),
      importEvents.on("set", (set) => this.drawOffer(set)),
      events.on("importing", () => void this.lookAtLazer()),
      events.on("library", () => (onlyMine() ? this.search() : this.redraw())),
      events.on("prefs", (changed) => {
        if ("onlyMine" in changed) this.search();
        else if ("unicode" in changed) this.redraw();
      }),
    ];
    void this.lookAtLazer();
    this.search();
  }

  private part<T extends HTMLElement>(selector: string): T {
    return this.el.querySelector<T>(selector)!;
  }
  private get field(): HTMLInputElement {
    return this.part<HTMLInputElement>(".br-search input");
  }
  /** What's shown of what was found. */
  private seen(has: Owned = owned()): FoundSet[] {
    return this.wish.fresh && !onlyMine() ? this.sets.filter(({ id }) => !isOwned(has, id)) : this.sets;
  }

  /** It's on the screen (again). */
  shown(): void {
    if (this.stale) this.drawList();
    if (this.look === "offline" && store.settings?.online) this.search();
    void this.lookAtLazer();
  }
  focusSearch(): void {
    this.field.focus();
    this.field.select();
  }
  /** One card on or back, for the keys. */
  step(by: 1 | -1): void {
    const cards = [...this.el.querySelectorAll<HTMLElement>(".br-set")];
    const at = cards.indexOf(document.activeElement as HTMLElement);
    cards[Math.max(0, Math.min(cards.length - 1, at + by))]?.focus();
  }
  surprise(): void {
    const sets = this.seen();
    if (sets.length) this.open(sets[Math.floor(Math.random() * sets.length)]);
    else toast(t("Load some maps first."));
  }
  /** Sets go into the other osu! from now on. */
  retarget(): void {
    this.drawLazer();
    this.redraw();
  }
  destroy(): void {
    clearTimeout(this.typing);
    this.turn++;
    this.atEnd.disconnect();
    for (const undo of this.unhook) undo();
    stopPreview();
  }

  // ── searching ──

  private search(): void {
    keepSearch("maps", { ...this.wish, page: 0 });
    clearTimeout(this.typing);
    this.vain = 0;
    this.sets = [];
    this.more = false;
    void this.fetch("first");
  }

  private async fetch(what: "first" | "more"): Promise<void> {
    const turn = ++this.turn;
    this.error = "";
    if (onlyMine()) {
      const all = searchLibrary(this.wish);
      const next = all.slice(this.sets.length, this.sets.length + PAGE);
      this.mirror = "";
      return this.arrived(what, next, this.sets.length + next.length < all.length);
    }
    this.look = store.settings?.online ? what : "offline";
    if (what === "first") this.drawList();
    this.drawFoot();
    if (this.look === "offline") return;
    try {
      const at = what === "more" ? this.wish.page + 1 : 0;
      const { fresh: _, ...wish } = this.wish;
      const page = await api.searchMirrors({ ...wish, page: at });
      if (turn !== this.turn) return;
      Object.assign(this, { mirror: page.mirror, plain: page.plain });
      this.wish.page = at;
      // the order can move between two pages, and a set comes again
      const known = new Set(this.sets.map(({ id }) => id));
      this.arrived(what, page.sets.filter(({ id }) => !known.has(id)), page.more);
    } catch (error) {
      if (turn !== this.turn) return;
      this.look = "idle";
      this.error = asApiError(error).message;
      if (what === "first") this.drawList();
      this.drawFoot();
    }
  }

  private arrived(what: "first" | "more", sets: FoundSet[], more: boolean): void {
    const before = this.seen().length;
    this.look = "idle";
    this.sets.push(...sets);
    this.more = more;
    this.vain = this.seen().length > before ? 0 : this.vain + 1;
    if (what === "first" || !before) this.drawList(what === "first");
    else {
      this.part(".br-list").insertAdjacentHTML("beforeend", this.cardsHtml(this.seen().slice(before)));
      this.drawQuick();
    }
    this.drawFoot();
    // little was left of it, and the end is still in sight
    requestAnimationFrame(() => {
      const { top } = this.part(".br-foot").getBoundingClientRect();
      if (this.el.offsetParent && top < innerHeight + EARLY && this.vain < VAIN) this.goOn();
    });
  }
  private goOn(): void {
    if (this.more && this.look === "idle" && !this.error) void this.fetch("more");
  }

  private async lookAtLazer(): Promise<void> {
    await askLazer();
    this.drawLazer();
    const has = owned();
    for (const { id } of this.sets) this.drawOffer(id, has, false);
    this.drawQuick();
  }

  // ── drawing ──

  private redraw(): void {
    if (this.el.offsetParent) this.drawList();
    else this.stale = true;
  }

  private drawLazer(): void {
    const note = lazerNote();
    this.part(".br-lazer").hidden = !note;
    this.part(".br-lazer").innerHTML = note;
  }

  /** Marks what's chosen, and says what was found. */
  private drawQuick(): void {
    const { wish, more, mirror, plain } = this;
    const mode = wish.mode ?? -1;
    for (const button of this.el.querySelectorAll<HTMLElement>("[data-mode]")) button.classList.toggle("active", Number(button.dataset.mode) === mode);
    for (const button of this.el.querySelectorAll<HTMLElement>("[data-keys]")) button.classList.toggle("active", wish.keys.includes(Number(button.dataset.keys)));
    this.part(".lib-keys").hidden = mode !== 3;
    this.part("[data-do=filters]").classList.toggle("active", wish.srMin !== null || wish.srMax !== null || !isUsual(wish.status));

    const has = owned();
    const sets = this.seen(has);
    const level = usualStars(wish.mode);
    const around = level !== null && this.isAround(level);
    const chip = (what: string, on: boolean, text: string, tip = ""): string =>
      `<button class="chip-toggle${on ? " active" : ""}" type="button" data-do="${what}" aria-pressed="${on}"${tip ? ` data-tip="${tip}"` : ""}>${text}</button>`;
    const gone = (what: string, text: string): string =>
      `<button class="chip-toggle active br-gone" type="button" data-do="${what}" aria-label="${t("Take this filter away")}">${text}${icon("x")}</button>`;
    const chips = [
      level === null ? "" : chip("level", around, `${icon("star")}${t("Around your level")}`, t("{stars} is what you usually pass there", { stars: `${fixed(level, 1)}★` })),
      onlyMine() ? "" : chip("fresh", wish.fresh, `${icon("eye-off")}${t("Hide what I have")}`),
      mineChip(),
      (wish.srMin !== null || wish.srMax !== null) && !around ? gone("any-stars", this.starsText()) : "",
      isUsual(wish.status) ? "" : gone("usual-status", wish.status.length ? STATUSES.filter(([, values]) => values.every((one) => wish.status.includes(one))).map(([name]) => name).join(", ") : t("Any status")),
    ];
    const number = more ? tn(sets.length, "{n} set so far", "{n} sets so far") : tn(sets.length, "{n} set", "{n} sets");
    const source = !mirror ? t("from your library") : plain ? t("from {mirror}, in its own order", { mirror }) : t("from {mirror}", { mirror });
    this.part(".br-quick").innerHTML = `${chips.join("")}<span class="lib-toolbar-gap"></span>
      ${sets.length ? `<span class="meta-line num"><span>${number}</span><span>${esc(source)}</span></span>${addAllHtml(sets.filter(({ id }) => canCome(has, id)).length)}` : ""}`;
  }
  private starsText(): string {
    const { srMin, srMax } = this.wish;
    if (srMax === null) return t("from {stars}", { stars: `${fixed(srMin ?? 0, 1)}★` });
    return srMin === null ? t("up to {stars}", { stars: `${fixed(srMax, 1)}★` }) : `${fixed(srMin, 1)}–${fixed(srMax, 1)}★`;
  }
  private around = (level: number): [number, number] => [Math.max(0, Math.round((level - AROUND[0]) * 10) / 10), Math.round((level + AROUND[1]) * 10) / 10];
  private isAround(level: number): boolean {
    const [low, high] = this.around(level);
    return this.wish.srMin === low && this.wish.srMax === high;
  }

  private drawList(arrive = false): void {
    this.stale = false;
    const list = this.part(".br-list");
    const waiting = this.look === "first";
    this.el.classList.toggle("waiting", waiting);
    list.classList.toggle("arrive", arrive);
    const has = owned();
    const sets = this.seen(has);
    if (sets.length) list.innerHTML = this.cardsHtml(sets, has);
    else if (waiting) list.innerHTML = ghostsHtml(list);
    else list.innerHTML = this.nothingHtml();
    this.drawQuick();
    syncPreviews(list);
  }

  private nothingHtml(): string {
    if (this.look === "offline") {
      return emptyHtml("search-duo", t("Searching and downloading are online features"), t("They're off. With their terms accepted, osu!mate searches the mirrors and downloads from them."), doButton("online", t("Turn them on"), "btn-primary"));
    }
    if (this.error) return emptyHtml("alert", t("The mirrors couldn't search"), esc(this.error), doButton("retry", t("Try again")));
    if (this.sets.length) return emptyHtml("search-duo", t("You have all of these"), t("More may come further down, or show the ones you have."), doButton("fresh", t("Show them")));
    return emptyHtml("search-duo", onlyMine() ? t("Nothing in your library matches.") : t("Nothing on the mirrors matches"), t("Fewer filters, or other words, find more."));
  }

  private drawFoot(): void {
    const foot = this.part(".br-foot");
    const note = (html: string): string => `<div class="br-foot-note">${html}</div>`;
    if (this.look === "more") foot.innerHTML = `<div class="map-grid">${ghostCards(gridOf(this.part(".br-list").clientWidth).cols)}</div>`;
    else if (this.error && this.sets.length) foot.innerHTML = note(`${icon("alert")}<span>${esc(this.error)}</span>${doButton("retry", t("Try again"), "btn-ghost")}`);
    else if (this.more) foot.innerHTML = doButton("more", t("More"), "btn-ghost");
    else foot.innerHTML = this.sets.length && this.mirror ? note(t("That's every set the mirror found.")) : "";
  }

  private cardsHtml(sets: FoundSet[], has = owned()): string {
    const { unicode } = store.prefs;
    return sets.map((set) => {
      const fitting = set.maps.filter(({ matches }) => matches);
      const maps = fitting.length ? fitting : set.maps;
      const status = statusLabel(set.status);
      const facts = [
        t("mapped by {mapper}", { mapper: set.creator }),
        set.ranked ? `${status} ${date(set.ranked)}` : status,
        set.plays ? tn(set.plays, "{n} play", "{n} plays") : "",
        maps[0]?.bpm ? `${bpm(maps[0].bpm)} BPM` : "",
        has.stable.has(set.id) && !has.lazer.has(set.id) ? t("in osu!stable") : "",
      ];
      return onlineCard({
        set: set.id, cls: "br-set", attrs: `data-set="${set.id}"`,
        title: (unicode && set.titleUnicode) || set.title,
        artist: (unicode && set.artistUnicode) || set.artist,
        badge: `<span class="img-badge card-badge" data-tip="${esc(facts.filter(Boolean).join(" · "))}">${esc(maps.length ? keysText(maps) : status)}</span>`,
        diffs: cardDiffs(maps.map(({ sr }) => sr)),
        over: `<div class="card-act">${offerHtml(has, set.id)}</div>${previewButton()}`,
      });
    }).join("");
  }
  private drawOffer(set: number, has = owned(), counted = true): void {
    const place = this.el.querySelector(`.br-set[data-set="${set}"] .card-act`);
    if (!place) return;
    place.innerHTML = offerHtml(has, set);
    if (counted) this.drawQuick();
  }

  // ── what one does ──

  /** Its page: the library's if it's there. */
  private open(set: FoundSet): void {
    rememberMap({ id: set.id, title: set.title, artist: set.artist, creator: set.creator, difficultyId: set.maps[0]?.id });
    if (isOwned(owned(), set.id)) openSet(placeOf(set.id));
    else go({ name: "online-set", set });
  }

  /** What was looked at last, for the page's menu. */
  recentEntries(): MenuEntry[] {
    const recent = recentMaps().slice(0, 6);
    if (!recent.length) return [];
    return [{ group: t("Recently viewed maps") }, ...recent.map((map) => ({
      label: `${map.artist} · ${map.title}`,
      action: () => {
        const found = this.sets.find(({ id }) => id === map.id);
        const place = placeOf(map.id);
        rememberMap(map);
        if (found) this.open(found);
        else if (place >= 0) openSet(place);
        else void openUrl(setLink(map.id));
      },
    }))];
  }

  private menu(at: { x: number; y: number }, set: FoundSet): void {
    const has = isOwned(owned(), set.id);
    const plays = previewing(set.id);
    // of those that fit it's the hardest that's kept for later
    const map = set.maps.filter(({ matches }) => matches).at(-1) ?? set.maps.at(-1);
    const later = map && { set: set.id, beatmap: map.id, title: set.title, artist: set.artist, version: map.version, sr: map.sr, mode: map.mode };
    const link = setLink(set.id);
    openMenu(at, [
      has ? { label: t("Open in library"), icon: "library", action: () => openSet(placeOf(set.id)) }
        : { label: importTarget() === "stable" ? t("Add to osu!stable") : t("Add to osu!lazer"), icon: "download", disabled: !takes(), action: () => add([set]) },
      { label: plays ? t("Stop the preview") : t("Play the preview"), icon: plays ? "pause" : "play", action: () => playPreview({ id: set.id }) },
      ...(later ? [{
        label: t("Play later"), icon: "clock", hint: later.version.slice(0, 18), checked: isLater(later),
        action: () => void toast(toggleLater(later) ? t("On your play-later list") : t("Off your play-later list")),
      } satisfies MenuEntry] : []),
      { label: t("More from {mapper}", { mapper: set.creator }), icon: "user", action: () => this.lookFor(set.creator) },
      "sep",
      { label: t("View on osu! website"), icon: "external", action: () => void openUrl(link) },
      { label: t("Copy link"), icon: "link", action: () => void navigator.clipboard.writeText(link).then(() => toast(t("Link copied"), { kind: "success", timeout: 2000 })) },
    ], { minWidth: 220 });
  }
  private lookFor(text: string): void {
    this.field.value = this.wish.text = text;
    this.search();
  }

  private filters(button: HTMLElement): void {
    const { wish } = this;
    const stars = starField({ min: wish.srMin ?? 0, max: wish.srMax ?? Infinity }, ({ min, max }) => {
      Object.assign(wish, { srMin: min || null, srMax: Number.isFinite(max) ? max : null });
      this.search();
    });
    openMenu(button, [{ group: t("Status") }, ...STATUSES.map(([label, values]): MenuEntry => {
      const on = (): boolean => values.every((one) => wish.status.includes(one));
      return {
        label, checked: on(), keepOpen: true,
        action: () => {
          const others = wish.status.filter((one) => !values.includes(one));
          wish.status = (on() ? others : [...others, ...values]).sort((a, b) => a - b);
          this.search();
          return on();
        },
      };
    })], { minWidth: 260, header: stars.el });
  }

  private does(what: string, button: HTMLElement, set?: FoundSet): void {
    const { wish } = this;
    const change = (to: Partial<typeof wish>): void => {
      Object.assign(wish, to);
      this.search();
    };
    switch (what) {
      case "filters": return this.filters(button);
      case "any-stars": return change({ srMin: null, srMax: null });
      case "usual-status": return change({ status: [...USUAL] });
      case "level": {
        const level = usualStars(wish.mode)!;
        const [srMin, srMax] = this.isAround(level) ? [null, null] : this.around(level);
        return change({ srMin, srMax });
      }
      case "fresh":
        wish.fresh = !wish.fresh;
        keepSearch("maps", { ...wish, page: 0 });
        this.vain = 0;
        this.drawList(true);
        return this.goOn();
      case "recheck": return void this.lookAtLazer();
      case "online": return void needOnline().then((on) => on && this.search());
      case "retry": return void this.fetch(this.sets.length ? "more" : "first");
      case "more": return void this.fetch("more");
      case "add-all": {
        const has = owned();
        return void add(this.seen(has).filter(({ id }) => canCome(has, id)));
      }
      case "add": return void (set && add([set]));
      case "own": return void (set && openSet(placeOf(set.id)));
      case "way": return openImport();
    }
  }

  private wire(): void {
    const { el, field, wish } = this;
    const typed = (wait: number): void => {
      clearTimeout(this.typing);
      this.typing = window.setTimeout(() => {
        const text = field.value.trim();
        if (text === wish.text && !this.error) return;
        wish.text = text;
        this.search();
      }, wait);
    };
    field.addEventListener("input", () => typed(PAUSE));
    field.addEventListener("keydown", ({ key }) => key === "Enter" && typed(0));

    const setOf = (target: EventTarget | null): FoundSet | undefined => {
      const card = (target as Element).closest<HTMLElement>(".br-set");
      return card ? this.sets.find(({ id }) => id === Number(card.dataset.set)) : undefined;
    };
    el.addEventListener("click", ({ target }) => {
      const on = target as Element;
      const button = on.closest<HTMLElement>("button");
      const set = setOf(target);
      if (button?.dataset.mode) {
        const mode = Number(button.dataset.mode);
        Object.assign(wish, { mode: mode < 0 ? null : mode, keys: mode === 3 ? wish.keys : [] });
        this.search();
      } else if (button?.dataset.keys) {
        const keys = Number(button.dataset.keys);
        wish.keys = wish.keys.includes(keys) ? wish.keys.filter((one) => one !== keys) : [...wish.keys, keys].sort((a, b) => a - b);
        this.search();
      } else if (button?.dataset.do) this.does(button.dataset.do, button, set);
      else if (set && button?.matches(".br-play")) playPreview({ id: set.id });
      else if (set) this.open(set);
    });
    el.addEventListener("keydown", (e) => {
      const set = (e.target as Element).matches(".br-set") ? setOf(e.target) : undefined;
      if (!set || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      if (e.key === " ") playPreview({ id: set.id });
      else this.open(set);
    });
    el.addEventListener("contextmenu", (e) => {
      const set = setOf(e.target);
      if (!set) return;
      e.preventDefault();
      this.menu({ x: e.clientX, y: e.clientY }, set);
    });
  }
}

/** Placeholders down to the lower edge of the window. */
export function ghostsHtml(grid: HTMLElement): string {
  const { cols, cardW } = gridOf(grid.clientWidth || innerWidth);
  const cardH = (cardW * 9) / 16 + 91;
  return ghostCards(cols * (Math.ceil(innerHeight / cardH) + 1));
}
