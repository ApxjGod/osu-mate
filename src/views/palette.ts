/* palette.ts — Ctrl+K: type a few letters and go: pages, settings, collections, things to do, and
 * any map in the library. */
import { thumbUrl } from "../lib/api";
import { fumenCollections } from "../lib/collections";
import { displayArtist, displayTitle, esc, stars } from "../lib/format";
import { goSection, type Route } from "../lib/router";
import { DEFAULT_FILTER, filterLibrary } from "../lib/search";
import { MIX_ID } from "../lib/skin/skins";
import { setPrefs, store } from "../lib/store";
import { player } from "../player";
import { closeAnimated } from "../ui/controls";
import { icon, type IconName } from "../ui/icons";
import { openSet } from "./actions";
import { openImport } from "./import";
import { openReport } from "./report-dialog";
import { openSkinCompare } from "./skin-compare";
import { openSkinMixer } from "./skin-mixer";
import { startTour } from "./tour";
import { settingsPages } from "./settings";
import { t } from "../lib/i18n";

interface Entry {
  label: string;
  sub: string;
  icon?: IconName;
  art?: string;
  run: () => void;
}

const plain = (s: string): string => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** How well `q` fits: from the start of a word best, then anywhere, then its letters in order. */
export function fits(text: string, q: string): number {
  const s = plain(text);
  const at = s.indexOf(q);
  if (at === 0) return 4;
  if (at > 0) return /[\s\-_(["'.]/.test(s[at - 1]) ? 3 : 2;
  let i = 0;
  for (const c of s) if (c === q[i]) i++;
  return q.length >= 3 && i === q.length ? 1 : 0;
}

function places(): Entry[] {
  const page = (label: string, ic: IconName, route: Route): Entry => ({ label, sub: t("Page"), icon: ic, run: () => goSection(route) });
  return [
    page(t("Home"), "home", { name: "home" }),
    page(t("Library"), "library", { name: "library" }),
    page(t("Training"), "metronome", { name: "training" }),
    page(t("Insights"), "trend", { name: "insights" }),
    page(t("Friends"), "user", { name: "friends" }),
    page(t("History"), "clock", { name: "history" }),
    page(t("Skills"), "radar", { name: "skills" }),
    page(t("Browse"), "compass", { name: "browse" }),
    page(t("PP maps"), "radar", { name: "pp-farm" }),
    page(t("Tournament"), "flag", { name: "pools" }),
    page(t("Library care"), "drive", { name: "care" }),
    page(t("Profile"), "user", { name: "profile" }),
    ...settingsPages().map((s): Entry => ({ label: s.label, sub: t("Settings"), icon: s.icon, run: () => goSection({ name: "settings", section: s.id }) })),
    { label: t("Add beatmaps"), sub: t("Action"), icon: "plus", run: () => openImport() },
    { label: t("Mix a skin…"), sub: t("Action"), icon: "sliders", run: () => void openSkinMixer(() => setPrefs({ playfieldSkin: MIX_ID })) },
    { label: t("Compare skins…"), sub: t("Action"), icon: "lanes-duo", run: () => void openSkinCompare() },
    { label: t("Show the tour"), sub: t("Action"), icon: "compass", run: () => startTour() },
    { label: t("Report a problem"), sub: t("Action"), icon: "flag", run: () => void openReport() },
    { label: t("Play or pause"), sub: t("Action"), icon: "play", run: () => player.toggle() },
    ...fumenCollections().map((c): Entry => ({ label: c.name, sub: t("Collection"), icon: "collection", run: () => goSection({ name: "collection", id: c.id }) })),
  ];
}

function maps(q: string): Entry[] {
  const ix = store.index;
  const snap = store.snap;
  if (!ix || !snap || q.length < 2) return [];
  const unicode = store.prefs.unicode;
  return filterLibrary(ix, { ...DEFAULT_FILTER, keys: [], status: [], text: q }).sets
    // the title first, then who it's by; what only the tags have comes last
    .map((r) => {
      const s = snap.sets[r.set];
      const p = plain(q);
      return { r, fit: Math.max(fits(displayTitle(s, unicode), p) * 2, fits(displayArtist(s, unicode), p) * 2 - 1) };
    })
    .sort((a, b) => b.fit - a.fit)
    .slice(0, 8).map(({ r }) => {
    const set = snap.sets[r.set];
    const top = r.maps.reduce((m, i) => Math.max(m, snap.maps[i].sr), 0);
    return { label: displayTitle(set, unicode), sub: `${displayArtist(set, unicode)} · ${stars(top)}★`, art: set.bg, icon: "music", run: () => openSet(r.set, r.maps.length === 1 ? r.maps[0] : undefined) };
  });
}

let open: HTMLElement | null = null;

export function openPalette(): void {
  if (open) return;
  const back = document.activeElement as HTMLElement | null;
  const bd = document.createElement("div");
  open = bd;
  bd.className = "modal-backdrop palette-backdrop";
  bd.innerHTML = `<div class="modal-panel palette" role="dialog" aria-modal="true" aria-label="${t("Go to")}">
    <label class="palette-in">${icon("search")}<input type="text" spellcheck="false" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="palette-list" placeholder="${t("Go to a page, map, collection or setting")}" aria-label="${t("Go to a page, map, collection or setting")}" /></label>
    <div class="palette-list" id="palette-list" role="listbox"></div></div>`;
  document.body.appendChild(bd);
  const input = bd.querySelector("input")!;
  const list = bd.querySelector<HTMLElement>(".palette-list")!;
  const all = places();
  let shown: Entry[] = [];
  let at = 0;

  const mark = () => {
    list.querySelectorAll<HTMLElement>("[data-i]").forEach((el) => {
      const on = +el.dataset.i! === at;
      el.classList.toggle("on", on);
      el.setAttribute("aria-selected", String(on));
      if (on) {
        input.setAttribute("aria-activedescendant", el.id);
        el.scrollIntoView({ block: "nearest" });
      }
    });
  };
  const draw = () => {
    const q = plain(input.value.trim());
    shown = q
      ? [...all.map((e) => ({ e, s: fits(e.label, q) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, 7).map((x) => x.e), ...maps(input.value.trim())]
      : all.slice(0, 12);
    at = 0;
    list.innerHTML = shown.length
      ? shown.map((e, i) => `<button type="button" role="option" id="palette-${i}" data-i="${i}" tabindex="-1"><span class="palette-ic">${e.art ? `<img src="${thumbUrl(e.art, 160)}" alt="" />` : icon(e.icon ?? "arrow-right")}</span><b>${esc(e.label)}</b><small>${esc(e.sub)}</small></button>`).join("")
      : `<div class="bt-hint palette-none">${t("Nothing found")}</div>`;
    mark();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    open = null;
    closeAnimated(bd);
    back?.focus?.();
  };
  const run = (i: number) => {
    const e = shown[i];
    if (!e) return;
    close();
    e.run();
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const again = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
    if (!step && e.key !== "Enter" && e.key !== "Escape" && e.key !== "Tab" && !again) return;
    e.preventDefault();
    e.stopPropagation();
    if (step && shown.length) (at = (at + step + shown.length) % shown.length), mark();
    else if (e.key === "Enter") run(at);
    else if (e.key === "Escape" || again) close();
  };
  document.addEventListener("keydown", onKey, true);
  let wait = 0;
  input.addEventListener("input", () => {
    clearTimeout(wait);
    wait = window.setTimeout(draw, 40);
  });
  list.addEventListener("pointermove", (e) => {
    const i = (e.target as Element).closest<HTMLElement>("[data-i]")?.dataset.i;
    if (i !== undefined && +i !== at) (at = +i), mark();
  });
  bd.addEventListener("click", (e) => {
    if (e.target === bd) return close();
    const i = (e.target as Element).closest<HTMLElement>("[data-i]")?.dataset.i;
    if (i !== undefined) run(+i);
  });
  draw();
  input.focus();
}

