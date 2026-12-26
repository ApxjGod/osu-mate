/* collection-list.ts: the collections in the menu. The player's own can be dragged (or moved with
 * Alt and the arrow keys) into any order; rows glide to where they belong after every change. */
import { arrangeCollections, collectionMaps, isSmart, ownCollections } from "../lib/collections";
import { esc } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { store } from "../lib/store";
import { coverFan, dropBrokenCovers } from "../ui/cover-fan";
import { icon } from "../ui/icons";
import { still } from "../ui/motion";
import { collectionMenu, collectionsMenu, newCollection, type MenuHooks } from "./collection-menu";

/** from this many on there's a field to find one */
const FIND_FROM = 9;
/** px the pointer goes before a press is a drag */
const SLOP = 6;
/** whether it's folded away */
const FOLDED = "osu-mate:collections-folded";
const GLIDE = "cubic-bezier(.2, .9, .25, 1.08)";

interface Row {
  id: string;
  name: string;
  maps: ReadonlySet<number>;
  own: boolean;
  smart: boolean;
}

export class CollectionList {
  private readonly list: HTMLElement;
  private readonly find: HTMLInputElement;
  private active = "";
  private counts = new Map<string, number>();
  private drawn = false;
  /** a drag just ended: the click that follows it opens nothing */
  private dragged = false;

  constructor(private readonly el: HTMLElement, private readonly open: (id: string) => void, private readonly hooks: MenuHooks) {
    el.innerHTML = `
      <header class="cols-head">
        <h2 class="cols-title"><button class="cols-fold" type="button"><span>${t("Collections")}</span>${icon("chevron-down")}</button></h2>
        <button class="icon-btn sm cols-more" type="button" data-tip="${t("Order and combine")}" aria-label="${t("Order and combine")}">${icon("sort")}</button>
        <button class="icon-btn sm cols-new" type="button" data-tip="${t("New collection")}" aria-label="${t("New collection")}">${icon("plus")}</button>
      </header>
      <label class="cols-find" hidden>${icon("search")}<input type="search" spellcheck="false" placeholder="${t("Find a collection")}" aria-label="${t("Find a collection")}"></label>
      <div class="cols-list"></div>`;
    this.list = el.querySelector(".cols-list")!;
    this.find = el.querySelector(".cols-find input")!;
    this.fold(localStorage.getItem(FOLDED) === "1", false);
    this.find.addEventListener("input", () => this.render());
    dropBrokenCovers(el);
    el.addEventListener("click", (e) => this.click(e));
    el.addEventListener("contextmenu", (e) => {
      const id = this.rowOf(e.target)?.dataset.id;
      if (!id) return;
      e.preventDefault();
      collectionMenu({ x: e.clientX, y: e.clientY }, id, hooks);
    });
    this.list.addEventListener("pointerdown", (e) => this.press(e));
    this.list.addEventListener("keydown", (e) => this.key(e));
  }

  setActive(id: string): void {
    this.active = id;
    for (const row of this.rows()) this.mark(row);
  }

  /** Down to its heading, or up again. */
  private fold(on: boolean, glide = true): void {
    const from = this.el.offsetHeight;
    this.el.classList.toggle("folded", on);
    this.el.querySelector(".cols-fold")!.setAttribute("aria-expanded", `${!on}`);
    if (!glide) return;
    localStorage.setItem(FOLDED, on ? "1" : "0");
    if (still()) return;
    // both ways the rows are there while it moves
    const to = this.el.offsetHeight;
    this.el.classList.add("folding");
    const run = this.el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 380, easing: "cubic-bezier(.2, .8, .2, 1)" });
    run.onfinish = run.oncancel = () => this.el.classList.remove("folding");
  }

  render(): void {
    const { snap } = store;
    this.el.hidden = !snap;
    if (!snap) return;
    const own = ownCollections().map((c): Row => ({ id: c.id, name: c.name, maps: collectionMaps(c), own: true, smart: isSmart(c) }));
    const theirs = (stable: boolean) => snap.collections.filter((c) => (c.from === "stable") === stable)
      .map((c): Row => ({ id: c.id, name: c.name, maps: new Set(c.maps), own: false, smart: false }));
    const groups: [string, Row[]][] = [["", own], [t("In osu!lazer"), theirs(false)], [t("In osu!stable"), theirs(true)]];
    const total = groups.reduce((n, [, rows]) => n + rows.length, 0);
    const field = this.find.parentElement!;
    field.hidden = total < FIND_FROM;
    const words = field.hidden ? "" : this.find.value.trim().toLowerCase();
    this.el.querySelector<HTMLElement>(".cols-more")!.hidden = own.length < 2;

    const before = new Map(this.rows().map((r) => [r.dataset.id!, r.offsetTop]));
    const scroll = this.list.scrollTop;
    const focused = this.rowOf(document.activeElement)?.dataset.id;
    this.list.innerHTML = groups.map(([title, rows]) => {
      const shown = rows.filter((r) => r.name.toLowerCase().includes(words));
      return shown.length ? (title ? `<h3>${title}</h3>` : "") + shown.map((r) => this.row(r, !words)).join("") : "";
    }).join("");
    if (words && !this.list.childElementCount) this.list.innerHTML = `<p>${t("No collection is called that.")}</p>`;
    else if (!words && !own.length) this.list.insertAdjacentHTML("afterbegin", `<p>${t("Make your first one with +, or drag a map from the library.")}</p>`);
    this.list.scrollTop = scroll;
    this.rows().forEach((r) => this.mark(r));
    if (focused) this.rows().find((r) => r.dataset.id === focused)?.querySelector<HTMLElement>(".cols-open")!.focus({ preventScroll: true });
    if (this.drawn && !still() && this.list.getClientRects().length) this.settle(before);
    this.counts = new Map(groups.flatMap(([, rows]) => rows.map((r) => [r.id, r.maps.size])));
    this.drawn = true;
  }

  private row(r: Row, movable: boolean): string {
    const count = tn(r.maps.size, "{n} difficulty", "{n} difficulties");
    return `<div class="cols-row${r.own && movable ? " movable" : ""}" data-id="${esc(r.id)}">
      <button class="cols-open" type="button"${r.own && movable ? ` aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"` : ""}>
        ${coverFan(r.maps)}
        <span class="cols-text"><span class="cols-name">${esc(r.name)}</span><span class="cols-sub">${r.smart ? `${icon("sliders")}${t("Fills itself")} · ` : ""}<span class="num">${count}</span></span></span>
      </button>
      <button class="icon-btn sm cols-menu" type="button" aria-label="${esc(t("More for “{name}”", { name: r.name }))}">${icon("more")}</button>
    </div>`;
  }

  private rows(only = ".cols-row"): HTMLElement[] {
    return [...this.list.querySelectorAll<HTMLElement>(only)];
  }

  private rowOf(at: EventTarget | null): HTMLElement | null {
    return at instanceof Element ? at.closest<HTMLElement>(".cols-row") : null;
  }

  private mark(row: HTMLElement): void {
    const on = row.dataset.id === this.active;
    row.classList.toggle("active", on);
    if (on) row.querySelector(".cols-open")!.setAttribute("aria-current", "page");
    else row.querySelector(".cols-open")!.removeAttribute("aria-current");
  }

  /** From the places before a change to the ones after it; new rows unfold, changed counts hop. */
  private settle(before: Map<string, number>): void {
    const rows = this.rows().map((el) => ({ el, id: el.dataset.id!, top: el.offsetTop }));
    for (const { el, id, top } of rows) {
      const was = before.get(id);
      if (was === undefined) {
        el.animate([{ opacity: 0, transform: "translateX(-18px) scale(.94)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: GLIDE });
      } else if (was !== top) {
        el.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: 420, easing: GLIDE });
      }
      const count = this.counts.get(id);
      const now = el.querySelector(".num")!;
      if (count !== undefined && was !== undefined && tn(count, "{n} difficulty", "{n} difficulties") !== now.textContent) {
        now.animate([{ transform: "none" }, { transform: "translateY(-5px)", color: "var(--accent-ink)" }, { transform: "none" }], { duration: 460, easing: "ease-out" });
      }
    }
  }

  private click(e: MouseEvent): void {
    const at = e.target as Element;
    if (at.closest(".cols-fold")) return this.fold(!this.el.classList.contains("folded"));
    if (at.closest(".cols-new")) return void newCollection().then((id) => id && this.open(id));
    const more = at.closest(".cols-more");
    if (more) return collectionsMenu(more, this.open);
    const id = this.rowOf(at)?.dataset.id;
    if (!id || this.dragged) return;
    const menu = at.closest(".cols-menu");
    if (menu) collectionMenu(menu, id, this.hooks);
    else this.open(id);
  }

  // ── own order ────────────────────────────────────────────────────────────

  private key(e: KeyboardEvent): void {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const row = this.rowOf(e.target);
    if (!step || !row) return;
    e.preventDefault();
    if (!e.altKey) {
      const rows = this.rows();
      return rows[rows.indexOf(row) + step]?.querySelector<HTMLElement>(".cols-open")!?.focus();
    }
    const ids = this.rows(".movable").map((r) => r.dataset.id!);
    const from = ids.indexOf(row.dataset.id!);
    if (from < 0 || !ids[from + step]) return;
    ids.splice(from + step, 0, ...ids.splice(from, 1));
    void arrangeCollections(ids).then(() => document.activeElement?.scrollIntoView({ block: "nearest" }));
  }

  private press(down: PointerEvent): void {
    const row = this.rowOf(down.target);
    this.dragged = false;
    if (down.button !== 0 || !row?.classList.contains("movable") || (down.target as Element).closest(".cols-menu")) return;
    const rows = this.rows(".movable");
    if (rows.length < 2) return;
    const from = rows.indexOf(row);
    const tops = rows.map((r) => r.offsetTop);
    const step = tops[1] - tops[0];
    const startScroll = this.list.scrollTop;
    let y = down.clientY;
    let to = from;
    let frame = 0;

    const follow = () => {
      // near an end, the list comes along
      const box = this.list.getBoundingClientRect();
      const past = Math.min(0, y - box.top - 28) || Math.max(0, y - box.bottom + 28);
      this.list.scrollTop += Math.max(-9, Math.min(9, past / 3));
      const moved = Math.max(tops[0] - tops[from] - 12, Math.min(tops[tops.length - 1] - tops[from] + 12, y - down.clientY + this.list.scrollTop - startScroll));
      row.style.transform = `translateY(${moved}px) scale(1.03)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(moved / step)));
      rows.forEach((r, i) => {
        if (i !== from) r.style.transform = i > from && i <= to ? `translateY(${-step}px)` : i < from && i >= to ? `translateY(${step}px)` : "";
      });
      frame = requestAnimationFrame(follow);
    };
    const move = (e: PointerEvent) => {
      y = e.clientY;
      if (this.dragged || Math.abs(y - down.clientY) < SLOP) return;
      this.dragged = true;
      this.list.classList.add("sorting");
      row.classList.add("lifted");
      follow();
    };
    const end = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      stop.abort();
      cancelAnimationFrame(frame);
      if (!this.dragged) return;
      if (e instanceof KeyboardEvent) e.stopPropagation();
      setTimeout(() => (this.dragged = false));
      if (!row.isConnected) return this.list.classList.remove("sorting");
      const kept = e.type === "pointerup" ? to : from;
      row.classList.replace("lifted", "landing");
      row.style.transform = `translateY(${tops[kept] - tops[from]}px)`;
      setTimeout(() => {
        // every row stands where the new order puts it: the change itself moves nothing
        this.list.classList.remove("sorting");
        row.classList.remove("landing");
        rows.forEach((r) => (r.style.transform = ""));
        if (kept === from) return;
        const ids = rows.map((r) => r.dataset.id!);
        ids.splice(kept, 0, ...ids.splice(from, 1));
        this.drawn = false;
        void arrangeCollections(ids);
      }, still() ? 0 : 200);
    };
    const stop = new AbortController();
    const o = { signal: stop.signal };
    window.addEventListener("pointermove", move, o);
    window.addEventListener("pointerup", end, o);
    window.addEventListener("pointercancel", end, o);
    window.addEventListener("blur", end, o);
    window.addEventListener("keydown", end, { ...o, capture: true });
  }
}
