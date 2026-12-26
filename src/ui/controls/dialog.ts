/* dialog.ts: a short question over everything else: yes or no, or a line of text. */
import { t } from "../../lib/i18n";
import { closeAnimated } from "./closing";

interface Ask<T> {
  title: string;
  message: string;
  yes: string;
  no: string;
  danger?: boolean;
  /** what's between the message and the buttons */
  field?: HTMLInputElement;
  /** The answer if it's a yes; undefined as long as there can't be one. */
  answer(): T | undefined;
  refused: T;
}

function ask<T>({ title, message, yes, no, danger, field, answer, refused }: Ask<T>): Promise<T> {
  const shade = document.createElement("div");
  shade.className = "modal-backdrop dialog-backdrop";
  shade.innerHTML = `
    <form class="modal-panel dialog" role="dialog" aria-modal="true" novalidate>
      <div class="dialog-title"></div>
      <div class="dialog-msg"></div>
      <div class="dialog-actions"><button class="btn btn-ghost" type="button"></button><button class="btn" type="submit"></button></div>
    </form>`;
  const form = shade.querySelector("form")!;
  const [head, text, actions] = form.children as unknown as HTMLElement[];
  const [refuse, accept] = actions.children as unknown as HTMLButtonElement[];
  const say = (el: HTMLElement, words: string): void => {
    el.textContent = words;
    el.hidden = !words;
  };
  say(head, title);
  say(text, message);
  say(refuse, no);
  say(accept, yes);
  form.setAttribute("aria-label", title || message);
  accept.classList.add(danger ? "btn-danger" : "btn-primary");
  if (field) actions.before(field);

  const before = document.activeElement;
  return new Promise((resolve) => {
    const over = new AbortController();
    const { signal } = over;
    const finish = (result: T): void => {
      over.abort();
      closeAnimated(shade);
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
      resolve(result);
    };
    const agree = (): void => {
      const result = answer();
      if (result !== undefined) finish(result);
    };
    const check = (): void => void (accept.disabled = answer() === undefined);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      agree();
    });
    form.addEventListener("input", check);
    refuse.addEventListener("click", () => finish(refused));
    shade.addEventListener("pointerdown", ({ target }) => target === shade && finish(refused));
    // before anything under it hears of the key
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" || document.activeElement === refuse) finish(refused);
      else agree();
    }, { signal, capture: true });
    check();
    document.body.append(shade);
    setTimeout(() => {
      (field ?? accept).focus();
      field?.select();
    }, 30);
  });
}

export const uiConfirm = (message: string, options: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean } = {}): Promise<boolean> =>
  ask({
    title: options.title ?? t("Confirm"),
    message,
    yes: options.confirmLabel ?? t("OK"),
    no: options.cancelLabel ?? t("Cancel"),
    danger: options.danger,
    answer: () => true,
    refused: false,
  });

/** A line of text, a name for example. Null if there's no answer; nothing at all is only one if it `canBeEmpty`. */
export function uiPrompt(
  message: string, options: { title?: string; value?: string; placeholder?: string; confirmLabel?: string; maxLength?: number; canBeEmpty?: boolean } = {},
): Promise<string | null> {
  const field = document.createElement("input");
  Object.assign(field, {
    type: "text", className: "dialog-input", spellcheck: false, autocomplete: "off",
    value: options.value ?? "", placeholder: options.placeholder ?? "", maxLength: options.maxLength ?? 100,
  });
  field.setAttribute("aria-label", options.title ?? message);
  return ask<string | null>({
    title: options.title ?? "",
    message,
    yes: options.confirmLabel ?? t("OK"),
    no: t("Cancel"),
    field,
    answer: () => field.value.trim() || (options.canBeEmpty ? "" : undefined),
    refused: null,
  });
}
