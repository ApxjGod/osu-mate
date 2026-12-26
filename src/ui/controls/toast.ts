/* toast.ts: a short message in the corner that goes by itself, but not while the pointer is on it. */
import { icon } from "../icons";
import { closeAnimated } from "./closing";

const ICONS = { info: "info", success: "check", danger: "alert" } as const;
/** more would cover the page */
const MOST = 5;

const corner = document.createElement("div");
corner.className = "toast-host";
corner.setAttribute("role", "status");

interface Options {
  kind?: keyof typeof ICONS;
  timeout?: number;
  action?: { label: string; run: () => void };
}

/** Says something; what's returned takes it away again. */
export function toast(message: string, { kind = "info", timeout = 3600, action }: Options = {}): () => void {
  const card = document.createElement("div");
  card.className = `toast toast-${kind}`;
  card.style.setProperty("--time", `${timeout}ms`);
  card.innerHTML = `${icon(ICONS[kind], "toast-ic")}<span class="toast-msg"></span><i class="toast-time" aria-hidden="true"></i>`;
  card.querySelector(".toast-msg")!.textContent = message;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-sm toast-action";
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    card.append(button);
  }

  let timer = 0;
  const close = (): void => {
    clearTimeout(timer);
    if (!card.classList.contains("closing")) closeAnimated(card);
  };
  const wait = (ms: number): void => void (timer = window.setTimeout(close, ms));
  card.addEventListener("pointerenter", () => clearTimeout(timer));
  card.addEventListener("pointerleave", () => wait(Math.min(timeout, 1600)));
  card.addEventListener("click", close);
  wait(timeout);

  if (!corner.isConnected) document.body.append(corner);
  corner.append(card);
  const shown = [...corner.querySelectorAll<HTMLElement>(".toast:not(.closing)")];
  if (shown.length > MOST) closeAnimated(shown[0]);
  return close;
}
