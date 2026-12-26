/* select.ts: a button that shows what's chosen and opens a menu to choose something else. */
import { icon } from "../icons";
import { closeMenus, openMenu, type MenuEntry } from "./menu";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** Those that follow each other with the same one get it as a heading. */
  group?: string;
}
export interface SelectHandle<T extends string> {
  el: HTMLButtonElement;
  value: T;
}

export function createSelect<T extends string>(
  options: SelectOption<T>[], chosen: T, onChange: (value: T) => void, { className = "", prefix = "", tip = "" } = {},
): SelectHandle<T> {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `cs ${className}`.trim();
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  if (tip) button.dataset.tip = tip;
  button.innerHTML = `<span class="cs-prefix"></span><span class="cs-label"></span>${icon("chevron-down", "cs-chev")}`;
  const [before, label] = button.querySelectorAll("span");
  if (prefix) before.textContent = prefix;
  else before.remove();

  const handle: SelectHandle<T> = {
    el: button,
    get value() {
      return chosen;
    },
    set value(value) {
      chosen = value;
      label.textContent = options.find((option) => option.value === value)?.label ?? "";
    },
  };
  handle.value = chosen;

  const isOpen = (): boolean => button.classList.contains("open");
  const choose = (value: T) => () => {
    if (value === chosen) return;
    handle.value = value;
    onChange(value);
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (isOpen()) return closeMenus();
    openMenu(button, options.flatMap(({ value, label: name, group }, i): MenuEntry[] => {
      const item = { label: name, checked: value === chosen, action: choose(value) };
      return group && group !== options[i - 1]?.group ? [{ group }, item] : [item];
    }));
  });
  button.addEventListener("keydown", (event) => {
    if (isOpen() || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    button.click();
  });
  return handle;
}
