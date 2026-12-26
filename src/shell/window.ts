/* window.ts: the window itself: its buttons, and the keys and links that work anywhere in it. */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isMac, isTauri } from "../lib/api";
import { t } from "../lib/i18n";
import { readCollectorIds, readLinks } from "../lib/links";
import { store } from "../lib/store";
import { toast } from "../ui/controls";
import { takeClub } from "../views/club";
import { addChallenge } from "../views/friends";
import { openImport } from "../views/import";
import { openPalette } from "../views/palette";
import { takeCollection } from "../views/shared-collection";
import { part } from "./frame";
import { catchUp } from "./library";
import { focusSearch } from "./navigation";

const inText = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest("input, textarea, [contenteditable='true'], [contenteditable='']");
/** ms between looks at the library when the window comes to the front */
const LOOK_AGAIN = 30_000;

function buttons(): void {
  const win = getCurrentWindow();
  const max = part("[data-win=max]");
  const sized = async (): Promise<void> => {
    const full = await win.isMaximized().catch(() => false);
    document.body.classList.toggle("win-maximized", full);
    max.dataset.tip = full ? t("Restore") : t("Maximise");
  };
  part("[data-win=min]").addEventListener("click", () => void win.minimize());
  max.addEventListener("click", () => void win.toggleMaximize());
  part("[data-win=close]").addEventListener("click", () => void win.close());
  void win.onResized(sized);
  void sized();
}

function keys(event: KeyboardEvent): void {
  const { key, altKey, shiftKey } = event;
  const command = isMac ? event.metaKey : event.ctrlKey;
  const all = command && !altKey && !shiftKey && key.toLowerCase() === "k";
  const find = (command && key.toLowerCase() === "f") || (key === "/" && !inText(event.target));
  if (!store.snap || !(all || find)) return;
  event.preventDefault();
  if (find) focusSearch();
  else if (!document.querySelector(".modal-backdrop:not(.closing)")) openPalette();
}

/** An osu! link pasted anywhere, or one osu!mate made for a friend. */
function pasted(event: ClipboardEvent): void {
  if (inText(event.target)) return;
  const text = event.clipboardData?.getData("text") ?? "";
  const taken = addChallenge(text) || takeClub(text) || takeCollection(text);
  if (!taken && !readLinks(text).links.length && !readCollectorIds(text).length) return;
  event.preventDefault();
  if (!taken) openImport(text);
}

export function startWindow(): void {
  window.addEventListener("keydown", keys);
  window.addEventListener("paste", pasted);
  // no "Back" and "Print" where osu!mate has no menu of its own; text keeps copy and paste
  if (!import.meta.env.DEV) window.addEventListener("contextmenu", (event) => inText(event.target) || event.preventDefault());
  window.addEventListener("online", () => toast(t("Back online."), { timeout: 5000 }));
  window.addEventListener("offline", () => toast(t("No internet. Your library, music, training and stats still work."), { timeout: 5000 }));
  if (!isTauri) return;
  // macOS has its own buttons
  if (!isMac) buttons();
  let looked = 0;
  void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    if (!focused || Date.now() - looked < LOOK_AGAIN) return;
    looked = Date.now();
    void catchUp();
  });
}
