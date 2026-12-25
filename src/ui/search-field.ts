/* search-field.ts: a field that searches the library while one types, and shows what can be typed. */
import { esc } from "../lib/format";
import { t } from "../lib/i18n";
import { store } from "../lib/store";
import { icon } from "./icons";

/** [what to type, what it finds]; the example's value is selected once it's in the field */
const EXAMPLES: [string, string][] = [
  ["sr=5-6", t("Star rating")],
  ["keys=4,7", t("Mania key count")],
  ["status=ranked", t("ranked, loved, local…")],
  ["bpm>=180", t("Tempo")],
  ["length<2:00", t("Length")],
  ["pattern=jumpstream", t("stream, chordjack, ln, stamina…")],
  ["peak>15", t("Densest notes per second")],
  ["played=no", t("Never played")],
  ["grade>=a", t("Your best grade")],
  ["creator=", t("Mapper")],
  ["-word", t("Leave out a word")],
];

export interface SearchField {
  readonly input: HTMLInputElement;
  /** shows this search without running it */
  set(text: string): void;
}

/** `el` gets the field; `search` hears the text a moment after it changed. */
export function searchField(el: HTMLElement, placeholder: string, search: (text: string) => void): SearchField {
  el.classList.add("find");
  el.innerHTML = `${icon("search")}<input type="search" spellcheck="false" autocomplete="off" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}">
    <button class="icon-btn sm find-clear" type="button" aria-label="${t("Clear search")}" hidden>${icon("x")}</button>`;
  const input = el.querySelector("input")!;
  const clear = el.querySelector<HTMLButtonElement>(".find-clear")!;
  let examples: HTMLElement | null = null;
  let marked = -1;
  let later = 0;

  const run = (wait: number) => {
    clear.hidden = !input.value;
    clearTimeout(later);
    later = window.setTimeout(() => {
      later = 0;
      search(input.value);
    }, wait);
  };
  const close = () => {
    const old = examples;
    examples = null;
    if (!old) return;
    old.classList.add("closing");
    setTimeout(() => old.remove(), 150);
  };
  const mark = (i: number) => {
    marked = i;
    [...examples!.querySelectorAll(".menu-item")].forEach((item, k) => item.classList.toggle("hl", k === i));
  };
  const take = (i: number) => {
    const [text] = EXAMPLES[i];
    input.value = text;
    input.setSelectionRange(/^(-|[a-z]+[<>=]+)/.exec(text)![0].length, text.length);
    close();
    run(90);
  };
  const open = () => {
    if (examples || input.value || !store.snap || document.activeElement !== input) return;
    examples = document.createElement("div");
    examples.className = "menu find-examples";
    examples.innerHTML = `<div class="menu-group">${t("Filter like this")}</div>${EXAMPLES.map(([text, about], i) =>
      `<div class="menu-item mi" style="--k:${i}"><b>${esc(text)}</b><span class="menu-hint">${esc(about)}</span></div>`).join("")}`;
    const box = el.getBoundingClientRect();
    Object.assign(examples.style, { left: `${box.left}px`, top: `${box.bottom + 6}px`, width: `${Math.max(300, box.width)}px` });
    const which = (e: Event) => [...examples!.querySelectorAll(".menu-item")].indexOf((e.target as Element).closest(".menu-item")!);
    // the field keeps the focus
    examples.addEventListener("pointerdown", (e) => e.preventDefault());
    examples.addEventListener("pointermove", (e) => which(e) >= 0 && mark(which(e)));
    examples.addEventListener("click", (e) => which(e) >= 0 && take(which(e)));
    marked = -1;
    document.body.append(examples);
  };

  input.addEventListener("focus", open);
  input.addEventListener("blur", close);
  input.addEventListener("input", () => {
    if (input.value) close();
    else open();
    run(90);
  });
  input.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && examples) {
      e.preventDefault();
      mark((marked + step + EXAMPLES.length + (marked < 0 && step < 0 ? 1 : 0)) % EXAMPLES.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (examples && marked >= 0) take(marked);
      else run(0);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      if (examples) return close();
      if (!input.value) return input.blur();
      input.value = "";
      run(0);
    }
  });
  clear.addEventListener("click", () => {
    input.value = "";
    run(0);
    input.focus();
  });
  return {
    input,
    set(text) {
      // what's just being typed comes first
      if (later) return;
      if (input.value !== text) input.value = text;
      clear.hidden = !text;
    },
  };
}
