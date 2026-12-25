/* mine-chip.ts — "Only my maps": the same button on every page that suggests or finds maps. They're
 * all one switch (the `onlyMine` preference), so turning it on in one place turns it on in all. */
import { needOnline } from "../lib/consent";
import { t } from "../lib/i18n";
import { events, setPrefs } from "../lib/store";
import { onlyMine, retryWeb, webEvents, type Source } from "../lib/web-maps";
import { icon } from "./icons";

export const mineChip = (): string =>
  `<button class="chip-toggle mine-chip${onlyMine() ? " active" : ""}" type="button" data-only-mine aria-pressed="${onlyMine()}" data-tip="${t("On: only maps in your library. Off: every map on osu!. Counts on every page.")}">${icon("library")}${t("Only my maps")}</button>`;

/** A line where osu!'s maps couldn't be used and the library's are shown instead. */
export function sourceNote(source: Source): string {
  if (source !== "offline" && source !== "failed") return "";
  const text = source === "offline" ? t("Online features are off, so these come from your library.") : t("osu!'s maps couldn't be loaded, so these come from your library.");
  return `<div class="source-note"><span>${text}</span><button class="btn btn-ghost btn-sm" type="button" data-web-retry="${source}">${source === "offline" ? t("Turn them on") : t("Try again")}</button></div>`;
}

export function initMineChips(): void {
  document.addEventListener("click", (e) => {
    const at = e.target as Element;
    if (at.closest("[data-only-mine]")) return setPrefs({ onlyMine: !onlyMine() });
    const retry = at.closest<HTMLElement>("[data-web-retry]")?.dataset.webRetry;
    if (!retry) return;
    void (async () => {
      if (retry === "offline" && !(await needOnline())) return;
      retryWeb();
      webEvents.emit("rows", -1);
    })();
  });
  events.on("prefs", (p) => {
    if (!("onlyMine" in p)) return;
    document.querySelectorAll<HTMLElement>("[data-only-mine]").forEach((b) => {
      b.classList.toggle("active", onlyMine());
      b.setAttribute("aria-pressed", String(onlyMine()));
    });
  });
}
