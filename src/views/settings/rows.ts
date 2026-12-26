/* rows.ts: what the settings are made of: rows with a title, a few words about it, and something to press. */
import { asApiError } from "../../lib/api";
import { t } from "../../lib/i18n";
import { setPrefs, store } from "../../lib/store";
import type { UiPrefs } from "../../lib/types";
import { attachSegIndicator, toast, updateRange } from "../../ui/controls";
import { icon, type IconName } from "../../ui/icons";
import { applyAppearance } from "../../ui/theme";

export const failed = (error: unknown): void => void toast(asApiError(error).message, { kind: "danger", timeout: 6000 });

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", html = ""): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  el.innerHTML = html;
  return el;
};

// ── things to press ──

export interface ButtonLook {
  picture?: IconName;
  kind?: "primary" | "ghost";
  off?: boolean;
  /** only the picture, the label is told when the pointer is on it */
  bare?: boolean;
}

export function button(label: string, press: (button: HTMLButtonElement) => unknown, { picture, kind, off = false, bare = false }: ButtonLook = {}): HTMLButtonElement {
  const el = make("button", bare ? "icon-btn sm" : `btn btn-sm${kind ? ` btn-${kind}` : ""}`, `${picture ? icon(picture) : ""}${bare ? "" : `<span>${label}</span>`}`);
  el.type = "button";
  el.disabled = off;
  if (bare) {
    el.setAttribute("aria-label", label);
    el.dataset.tip = label;
  }
  el.addEventListener("click", () => {
    // whatever it does, a problem is told
    Promise.resolve().then(() => press(el)).catch(failed);
  });
  return el;
}

export function toggle(name: string, on: boolean, change: (on: boolean, input: HTMLInputElement) => unknown): HTMLInputElement {
  const input = make("input");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", name);
  input.checked = on;
  input.addEventListener("change", () => void Promise.resolve(change(input.checked, input)).catch(failed));
  return input;
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  /** the language it's written in */
  lang?: string;
}
export function choices<T extends string>(options: Choice<T>[], chosen: T, change: (value: T) => void): HTMLElement {
  const row = make("div", "seg-pill");
  for (const { value, label, lang } of options) {
    const option = make("button", value === chosen ? "active" : "", label);
    option.type = "button";
    if (lang) option.lang = lang;
    option.addEventListener("click", () => {
      row.querySelector(".active")?.classList.remove("active");
      option.classList.add("active");
      change(value);
    });
    row.append(option);
  }
  attachSegIndicator(row);
  return row;
}

/** A slider that says what it's at. */
export function slider(name: string, [low, high, step]: [number, number, number], value: number, say: (value: number) => string, change: (value: number) => void): HTMLElement {
  const box = make("div", "setting-range", `<input type="range"><b class="num"></b>`);
  const [input, said] = [box.querySelector("input")!, box.querySelector("b")!];
  Object.assign(input, { min: low, max: high, step });
  input.value = `${value}`;
  input.setAttribute("aria-label", name);
  said.textContent = say(value);
  updateRange(input);
  input.addEventListener("input", () => {
    said.textContent = say(Number(input.value));
    change(Number(input.value));
  });
  return box;
}

// ── rows ──

export interface RowParts {
  title?: string;
  /** a few words about it, as HTML */
  about?: string;
  controls?: HTMLElement[];
}

export class Row {
  readonly el = make("div", "setting-row", `<div class="setting-text"><div class="setting-title"></div><div class="setting-desc"></div></div>`);
  readonly text = this.el.querySelector<HTMLElement>(".setting-text")!;
  private readonly title = this.el.querySelector(".setting-title")!;
  private readonly about = this.el.querySelector(".setting-desc")!;
  private controls: HTMLElement[] = [];

  constructor(parts: RowParts) {
    this.set(parts);
  }
  /** Changes what's given, and only what's different: a button under the pointer stays where it is. */
  set({ title, about, controls }: RowParts): void {
    if (title !== undefined && this.title.innerHTML !== title) this.title.innerHTML = title;
    if (about !== undefined && this.about.innerHTML !== about) this.about.innerHTML = about;
    if (!controls) return;
    const same = controls.length === this.controls.length && controls.every((one, i) => one.outerHTML === this.controls[i].outerHTML);
    if (same && this.controls.length) {
      controls.forEach((one, i) => {
        if (one instanceof HTMLInputElement) (this.controls[i] as HTMLInputElement).checked = one.checked;
      });
      return;
    }
    this.controls = controls;
    this.el.querySelector(":scope > .setting-actions")?.remove();
    if (!controls.length) return;
    const actions = make("div", "setting-actions");
    actions.append(...controls);
    this.el.append(actions);
  }
  show(on: boolean): void {
    this.el.hidden = !on;
  }
}

type Switches = { [K in keyof UiPrefs]-?: NonNullable<UiPrefs[K]> extends boolean ? K : never }[keyof UiPrefs];

/** One of the settings' pages. */
export class Page {
  readonly el = make("section", "settings-section");
  private readonly offs: (() => void)[] = [];

  constructor(readonly id: string, readonly title: string) {
    this.el.setAttribute("role", "tabpanel");
    this.el.setAttribute("aria-label", title);
    this.el.append(make("h2", "settings-title", title));
  }

  heading(text: string): void {
    this.el.append(make("div", "label-caps settings-sub", text));
  }
  row(title: string, about = "", ...controls: HTMLElement[]): Row {
    const row = new Row({ title, about, controls });
    this.el.append(row.el);
    return row;
  }
  /** A setting that's on or off; `missing`: what it is if nobody ever touched it. */
  switch(key: Switches, title: string, about: string, { missing = false, changed }: { missing?: boolean; changed?: (on: boolean) => void } = {}): Row {
    return this.row(title, about, toggle(title, (store.prefs[key] as boolean | undefined) ?? missing, (on) => {
      setPrefs({ [key]: on });
      applyAppearance();
      changed?.(on);
    }));
  }
  /** Something with a drawing of its own; it returns how to end it. */
  part(className: string, mount: (host: HTMLElement) => (() => void) | void): void {
    const host = make("div", className);
    this.el.append(host);
    this.until(mount(host));
  }
  /** Something that has to end with the settings. */
  until(off: (() => void) | void): void {
    if (off) this.offs.push(off);
  }
  end(): void {
    for (const off of this.offs.splice(0)) off();
  }
}

/** Where a file or folder is, or that it isn't there. */
export const path = (where: string): string => `<span class="setting-path">${where}</span>`;
export const missing = (words: string): string => `<span class="is-missing">${words}</span>`;
export const good = (words: string): string => `<span class="is-good">${words}</span>`;
export const copyButton = (text: string): HTMLButtonElement =>
  button(t("Copy"), () => navigator.clipboard.writeText(text).then(
    () => void toast(t("Copied"), { kind: "success", timeout: 1600 }),
    () => void toast(t("Couldn't access the clipboard"), { kind: "danger" }),
  ), { picture: "copy", bare: true });
