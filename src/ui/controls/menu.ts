/* menu.ts: a menu under a button, or where the right mouse button was pressed. One is open at a time; it can be
 * used with the keys, too. */
import { icon, type IconName } from "../icons";
import { closeAnimated } from "./closing";

export interface MenuItem {
  label: string;
  icon?: IconName;
  hint?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Something that's on or off returns what it is now. */
  action?: () => void | boolean | Promise<void>;
  /** The menu stays open. */
  keepOpen?: boolean;
  /** Only one of those with the same name is on. */
  radio?: string;
  /** Is there whatever is searched for. */
  always?: boolean;
}
export type MenuEntry = MenuItem | { group: string } | "sep";

interface Options {
  minWidth?: number;
  className?: string;
  onClose?: () => void;
  header?: HTMLElement;
  /** what its search field says; without it there's none */
  search?: string;
}
type Anchor = Element | { x: number; y: number };

/** px: the most it's high, and what it needs under its button before it opens upwards */
const TALL = 420;
const ENOUGH = 220;
const EDGE = 8;

const el = (className: string, text = "", tag = "div"): HTMLElement => {
  const made = document.createElement(tag);
  made.className = className;
  made.textContent = text;
  return made;
};

let open: Menu | null = null;

class Menu {
  readonly box = el("menu");
  private readonly rows: { el: HTMLElement; item: MenuItem }[] = [];
  private lit = -1;
  private readonly search: HTMLInputElement | null = null;
  private readonly button: Element | null;
  private upwards = false;
  /** takes all listeners away with it */
  private readonly over = new AbortController();

  constructor(private readonly anchor: Anchor, entries: MenuEntry[], private readonly options: Options) {
    this.button = anchor instanceof Element ? anchor : null;
    const { box } = this;
    if (options.className) box.className += ` ${options.className}`;
    box.setAttribute("role", "menu");
    if (options.search) box.append((this.search = this.searchField(options.search)).parentElement!);
    if (options.header) box.append(options.header);
    box.append(...entries.map((entry) => this.line(entry)));
    document.body.append(box);
    this.fit();
    this.place();
    this.button?.classList.add("open");
    this.button?.setAttribute("aria-expanded", "true");
    this.light(this.rows.findIndex(({ item }) => item.checked), true);
    this.listen();
    this.search?.focus({ preventScroll: true });
  }

  close = (atOnce = false): void => {
    if (this.over.signal.aborted) return;
    this.over.abort();
    if (open === this) open = null;
    this.button?.classList.remove("open");
    this.button?.setAttribute("aria-expanded", "false");
    this.options.onClose?.();
    if (atOnce) this.box.remove();
    else closeAnimated(this.box, undefined, 150);
  };

  private searchField(placeholder: string): HTMLInputElement {
    const strip = el("menu-search", "", "label");
    strip.innerHTML = `${icon("search")}<input type="search" spellcheck="false">`;
    const input = strip.querySelector("input")!;
    input.placeholder = placeholder;
    input.setAttribute("aria-label", placeholder);
    input.addEventListener("input", () => {
      const wanted = input.value.trim().toLowerCase();
      for (const { el: row, item } of this.rows) row.hidden = !item.always && !item.label.toLowerCase().includes(wanted);
      this.light(this.rows.findIndex(({ el: row, item }) => !row.hidden && !item.disabled && !item.always), true);
    });
    return input;
  }

  private line(entry: MenuEntry): HTMLElement {
    if (entry === "sep") return el("menu-sep");
    if ("group" in entry) return el("menu-group", entry.group);
    const row = el("menu-item mi");
    const at = this.rows.push({ el: row, item: entry }) - 1;
    row.setAttribute("role", entry.checked === undefined ? "menuitem" : "menuitemradio");
    row.style.setProperty("--k", `${at}`);
    for (const state of ["danger", "disabled"] as const) row.classList.toggle(state, !!entry[state]);
    row.classList.toggle("sel", !!entry.checked);
    if (entry.icon) row.innerHTML = icon(entry.icon);
    row.append(el("menu-label", entry.label, "span"));
    if (entry.hint) row.append(el("menu-hint", entry.hint, "span"));
    if (entry.checked !== undefined) row.insertAdjacentHTML("beforeend", icon("check", "menu-check"));
    if (!entry.disabled) {
      row.addEventListener("click", () => this.choose(at));
      row.addEventListener("pointermove", () => this.light(at));
    }
    return row;
  }

  private choose(at: number): void {
    const { el: row, item } = this.rows[at];
    if (!item.keepOpen) this.close();
    const now = item.action?.();
    if (!item.keepOpen) return;
    if (item.radio) for (const other of this.rows) if (other.item.radio === item.radio) other.el.classList.toggle("sel", other.el === row);
    if (!item.radio && typeof now === "boolean") row.classList.toggle("sel", now);
  }

  private light(at: number, show = false): void {
    this.rows[this.lit]?.el.classList.remove("hl");
    this.lit = at;
    const row = this.rows[at]?.el;
    row?.classList.add("hl");
    if (show) row?.scrollIntoView({ block: "nearest" });
  }
  /** Lights the next one up or down that can be chosen. */
  private step(by: 1 | -1): void {
    const { length } = this.rows;
    for (let steps = 1; steps <= length; steps++) {
      // from nowhere, down is the first and up the last
      const from = this.lit < 0 && by < 0 ? length : this.lit;
      const at = (((from + by * steps) % length) + length) % length;
      if (!this.rows[at].item.disabled && !this.rows[at].el.hidden) return this.light(at, true);
    }
  }

  private spot(): DOMRect {
    return this.button?.getBoundingClientRect() ?? new DOMRect((this.anchor as { x: number }).x, (this.anchor as { y: number }).y);
  }
  /** How big it can be, and whether there's more room above. */
  private fit(): void {
    const { box, options } = this;
    const spot = this.spot();
    box.style.minWidth = `${Math.max(options.minWidth ?? 0, this.button ? Math.round(spot.width) : 180)}px`;
    const under = innerHeight - spot.bottom - 10;
    this.upwards = under < Math.min(box.scrollHeight, ENOUGH) && spot.top > under;
    box.classList.toggle("up", this.upwards);
    box.style.maxHeight = `${Math.min(TALL, Math.max(120, this.upwards ? spot.top - 14 : under))}px`;
  }
  private place(): void {
    const { style, offsetWidth } = this.box;
    const spot = this.spot();
    style.left = `${Math.round(Math.max(EDGE, Math.min(spot.left, innerWidth - offsetWidth - EDGE)))}px`;
    if (this.upwards) style.bottom = `${Math.round(innerHeight - spot.top + 6)}px`;
    else style.top = `${Math.round(spot.bottom + (this.button ? 6 : 2))}px`;
  }

  private listen(): void {
    const { signal } = this.over;
    const early = { signal, capture: true };
    document.addEventListener("keydown", (event) => this.key(event), early);
    document.addEventListener("pointerdown", ({ target }) => {
      if (!this.box.contains(target as Node) && !this.button?.contains(target as Node)) this.close();
    }, early);
    // the page can be scrolled under it: it goes along with its button
    window.addEventListener("scroll", ({ target }) => {
      if (this.box.contains(target as Node)) return;
      const { top, bottom } = this.spot();
      if (!this.button?.isConnected || bottom < 0 || top > innerHeight) this.close();
      else this.place();
    }, early);
    window.addEventListener("resize", () => this.close(), { signal });
  }

  private key(event: KeyboardEvent): void {
    const { key, target } = event;
    if (key === "Tab") return this.close();
    if (key === "Escape") {
      event.stopPropagation();
      this.close();
      if (this.button instanceof HTMLElement) this.button.focus({ preventScroll: true });
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      this.step(key === "ArrowDown" ? 1 : -1);
    } else if (key === "Enter" || (key === " " && target !== this.search)) {
      if (!this.rows[this.lit] || this.rows[this.lit].item.disabled) return;
      this.choose(this.lit);
    } else {
      return;
    }
    event.preventDefault();
  }
}

export const closeMenus = (atOnce = false): void => open?.close(atOnce);

/** Opens a menu; what's returned closes it. */
export function openMenu(anchor: Anchor, entries: MenuEntry[], options: Options = {}): () => void {
  closeMenus(true);
  const menu = new Menu(anchor, entries, options);
  open = menu;
  return () => menu.close();
}
