/* window.ts: a dialog with whatever in it. Escape and a click beside it close it, and what had the focus gets it back. */
import { t } from "../../lib/i18n";
import { closeAnimated } from "./closing";

export interface Dialog {
  /** what's in it, between its title and its buttons */
  body: HTMLElement;
  panel: HTMLElement;
  /** the button that says yes, if there's one */
  yes: HTMLButtonElement | null;
  /** over once it's closed: for everything that listens elsewhere */
  signal: AbortSignal;
  close(): void;
}

/** `yes`: what the button says and does; without it there's only one to close it. */
export function openDialog({ title, name, html = "", yes, no, more = "", closed }: {
  title: string; name: string; html?: string; yes?: { label: string; run(): void }; no?: string;
  /** beside the buttons, on the left */
  more?: string; closed?(): void;
}): Dialog {
  const before = document.activeElement;
  const over = new AbortController();
  const { signal } = over;
  const shade = document.createElement("div");
  shade.className = "modal-backdrop dialog-backdrop";
  shade.innerHTML = `
    <form class="modal-panel dialog ${name}" role="dialog" aria-modal="true" novalidate>
      <div class="dialog-title"></div><div class="${name}-body"></div>
      <div class="dialog-actions">${more}<button class="btn ${yes || no ? "btn-ghost" : "btn-primary"}" type="button" data-dialog="no"></button>${yes ? `<button class="btn btn-primary" type="submit"></button>` : ""}</div>
    </form>`;
  const panel = shade.querySelector("form")!;
  const accept = panel.querySelector<HTMLButtonElement>("[type=submit]");
  const refuse = panel.querySelector("[data-dialog]")!;
  panel.setAttribute("aria-label", title);
  panel.querySelector(".dialog-title")!.textContent = title;
  refuse.textContent = no ?? (yes ? t("Cancel") : t("Done"));
  if (accept) accept.textContent = yes!.label;

  const close = (): void => {
    if (signal.aborted) return;
    over.abort();
    closeAnimated(shade);
    if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    closed?.();
  };
  refuse.addEventListener("click", close);
  shade.addEventListener("pointerdown", ({ target }) => target === shade && close());
  panel.addEventListener("submit", (event) => {
    event.preventDefault();
    if (accept && !accept.disabled) yes!.run();
  });
  document.addEventListener("keydown", (event) => {
    // a menu or another dialog on top has its own
    if (event.key !== "Escape" || document.querySelector(".menu") || shade !== [...document.querySelectorAll(".dialog-backdrop:not(.closing)")].at(-1)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, { signal, capture: true });

  const body = panel.querySelector<HTMLElement>(`.${name}-body`)!;
  body.innerHTML = html;
  document.body.append(shade);
  return { body, panel, yes: accept, signal, close };
}
