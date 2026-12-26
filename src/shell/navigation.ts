/* navigation.ts: the menu over the whole window: where one can go, the search, the collections, osu!, an update,
 * and who's playing. */
import { thumbUrl } from "../lib/api";
import { collectionEvents } from "../lib/collections";
import { importProgressText, isImporting } from "../lib/importing";
import { t, tn } from "../lib/i18n";
import { current, goSection, sectionRoot, type Route } from "../lib/router";
import { describeScan, isScanning, runScan } from "../lib/scan";
import { events, store } from "../lib/store";
import type { ScanProgress } from "../lib/types";
import { downloadText, installUpdate, updateEvents, type UpdateState } from "../lib/updater";
import { toast } from "../ui/controls";
import { Sheet } from "../ui/motion";
import { renderLaunch } from "../ui/osu-launch";
import { searchField } from "../ui/search-field";
import { CollectionList } from "../views/collection-list";
import { openImport } from "../views/import";
import { app, part, type Place } from "./frame";
import { editSearch, libraryPage, pageEvents, searchedPage } from "./pages";

const drawer = part("#app-drawer");
const trigger = part<HTMLButtonElement>(".menu-trigger");
const backdrop = part<HTMLButtonElement>(".drawer-backdrop");
const sheet = new Sheet(drawer);
let isOpen = false;

/** What can't be reached while the menu covers it. */
const under = (): HTMLElement[] => [".content", ".player-bar", ".app-brand", ".win-controls"].map((what) => part(what)).filter(Boolean);

function turn(on: boolean): void {
  isOpen = on;
  document.body.classList.toggle("drawer-open", on);
  if (on) sheet.open();
  else sheet.close();
  drawer.inert = !on;
  drawer.setAttribute("aria-hidden", `${!on}`);
  trigger.setAttribute("aria-expanded", `${on}`);
  trigger.setAttribute("aria-label", on ? t("Close menu") : t("Open menu"));
  backdrop.hidden = !on;
  for (const el of under()) el.inert = on;
}

export function closeMenu(focus = true): void {
  if (!isOpen) return;
  turn(false);
  if (focus) trigger.focus();
}
function openMenu(): void {
  if (isOpen) return;
  turn(true);
  requestAnimationFrame(() => isOpen && !drawer.contains(document.activeElement) && drawer.querySelector<HTMLElement>(".nav-item")?.focus());
}

/** Tab goes round inside the menu. */
function goRound(event: KeyboardEvent): void {
  const stops = [...drawer.querySelectorAll<HTMLElement>("button:enabled, input:enabled, [tabindex='0']")].filter((el) => el.getClientRects().length);
  const [end, start] = event.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
  if (document.activeElement !== end) return;
  event.preventDefault();
  start?.focus();
}

// ── the search: here and on the page it's the same ──

const search = searchField(part(".side-search .search"), t("Search the library"), (text) => {
  const page = searchedPage();
  if (page) return page.setQuery(text);
  if (text.trim() && store.snap) searchFor(text);
});

function searchFor(text: string): void {
  goSection({ name: "library" });
  libraryPage().setQuery(text);
}

/** Puts the cursor in the page's search, or in the menu's if there's none. */
export function focusSearch(): void {
  const page = isOpen ? null : searchedPage();
  if (page) return page.focusSearch();
  if (!isOpen) turn(true);
  search.input.focus();
  search.input.select();
}

// ── collections, and a few covers as a picture ──

const collections = new CollectionList(part(".cols"), (id) => goSection({ name: "collection", id }), {
  copied: (id) => goSection({ name: "collection", id }),
  editSearch,
});

function mark(route: Route): void {
  // a set belongs to where it was opened from
  const { name, ...rest } = route.name === "set" ? sectionRoot() : route;
  for (const item of drawer.querySelectorAll<HTMLElement>("[data-nav]")) item.classList.toggle("active", item.dataset.nav === name);
  collections.setActive(name === "collection" && "id" in rest ? (rest.id ?? "") : "");
}

export function drawCollections(): void {
  collections.render();
  mark(current());
  renderLaunch(app);
}

function drawArt(): void {
  const covers = (store.snap?.sets ?? []).filter(({ bg }) => bg).slice(0, 4);
  part(".drawer-art").innerHTML = covers
    .map(({ bg }) => `<div class="drawer-tile"><img src="${thumbUrl(bg!, 480)}" alt="" loading="lazy" decoding="async"></div>`)
    .join("");
}

// ── who's playing, and what's being done ──

const refresh = part<HTMLButtonElement>(".side-refresh");
const state = part(".profile-sub");
/** osu!mate reads all charts once, after a scan */
let reading: ScanProgress | null = null;

export function showReading(progress: ScanProgress | null): void {
  reading = progress;
  drawState();
}

/** What's going on, and what it's about. */
function doing(): [text: string, about?: string] {
  const importing = importProgressText();
  if (importing) return [t("Adding beatmaps · {progress}", { progress: importing }), t("New maps are on their way to osu!lazer · click for more")];
  if (store.scan) {
    const { label, fraction } = describeScan(store.scan);
    return [t("Updating · {pct}%", { pct: Math.round(fraction * 100) }), label];
  }
  if (reading && reading.done < reading.total) {
    return [t("Analysing charts · {pct}%", { pct: Math.round((reading.done / reading.total) * 100) }), t("Looking at every chart once, so you can search for patterns")];
  }
  if (!store.snap) return [t("No library yet")];
  return [tn(store.snap.sets.filter(({ maps }) => maps.length).length, "{n} beatmap set", "{n} beatmap sets")];
}

function drawState(): void {
  const [text, about] = doing();
  state.textContent = text;
  if (about) state.dataset.tip = about;
  else delete state.dataset.tip;
  state.classList.toggle("is-link", isImporting());
  const busy = isScanning() || isImporting();
  refresh.disabled = busy || !(store.status?.install || store.status?.stable?.install);
  refresh.classList.toggle("busy", busy);
  refresh.dataset.tip = busy ? t("Updating library…") : t("Update library");
}

export function drawProfile(): void {
  const user = store.snap?.user;
  const name = user?.name ?? (store.snap ? t("osu! player") : "osu!mate");
  part(".profile-name").textContent = name;
  part(".avatar span").textContent = name[0].toUpperCase();
  const picture = part<HTMLImageElement>(".avatar img");
  const url = user?.id ? `https://a.ppy.sh/${user.id}` : "";
  if (picture.getAttribute("src") !== url) {
    picture.hidden = true;
    if (url) picture.src = url;
    else picture.removeAttribute("src");
  }
  drawState();
}

async function scan(): Promise<void> {
  const result = await runScan();
  if (result.ok) toast(t("Library updated"), { kind: "success", timeout: 2200 });
  else toast(t("Couldn't update the library: {error}", { error: result.error.message }), { kind: "danger", timeout: 6000 });
}

// ── a new version ──

const update = part<HTMLButtonElement>(".side-update");

function drawUpdate(now: UpdateState): void {
  const version = ("version" in now && now.version) || "";
  const failed = now.phase === "error";
  const running = now.phase === "downloading" || now.phase === "installing";
  update.hidden = !(running || now.phase === "available" || (failed && version));
  if (update.hidden) return;
  const texts = {
    available: [t("Update to {version}", { version }), t("Restarts osu!mate")],
    downloading: [t("Downloading {version}", { version }), now.phase === "downloading" ? downloadText(now) : ""],
    installing: [t("Installing {version}", { version }), t("osu!mate restarts")],
    error: [t("Update to {version}", { version }), t("Didn't work, try again")],
  };
  const words = texts[now.phase as keyof typeof texts];
  update.querySelectorAll("b, small").forEach((el, i) => (el.textContent = words[i]));
  update.disabled = running;
  update.classList.toggle("is-error", failed);
  update.dataset.tip = failed ? now.message : words.join(" · ");
  const share = now.phase === "installing" ? 1 : now.phase === "downloading" && now.total ? now.done / now.total : 0;
  update.style.setProperty("--p", `${share}`);
}

export function startNavigation(): void {
  trigger.addEventListener("click", () => (isOpen ? closeMenu(false) : openMenu()));
  backdrop.addEventListener("click", () => closeMenu());
  drawer.addEventListener("keydown", (event) => {
    if (event.key === "Tab") goRound(event);
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeMenu();
  });
  part(".nav").addEventListener("click", ({ target }) => {
    const where = (target as Element).closest<HTMLElement>("[data-nav]")?.dataset.nav as Place | "import" | undefined;
    if (where === "import") {
      closeMenu(false);
      openImport();
    } else if (where) {
      goSection({ name: store.snap ? where : "welcome" });
    }
  });
  part(".app-brand").addEventListener("click", () => goSection({ name: store.snap ? "home" : "welcome" }));
  // an import that was put away comes back from the line about it
  part(".profile-open").addEventListener("click", ({ target }) => (target === state && isImporting() ? openImport() : goSection({ name: "profile" })));
  part<HTMLImageElement>(".avatar img").addEventListener("load", ({ target }) => ((target as HTMLElement).hidden = false));
  refresh.addEventListener("click", () => void scan());
  update.addEventListener("click", () => void installUpdate());

  pageEvents.on("leaving", () => closeMenu());
  pageEvents.on("opened", mark);
  pageEvents.on("query", search.set);
  collectionEvents.on("collections", drawCollections);
  updateEvents.on("change", drawUpdate);
  events.on("search", searchFor);
  events.on("scan", drawState);
  events.on("importing", drawState);
  events.on("status", () => {
    drawState();
    renderLaunch(app);
  });
  events.on("library", () => {
    drawCollections();
    drawArt();
    drawProfile();
  });
}
