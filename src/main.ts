import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/shell.css";
import "./styles/drawer.css";
import "./styles/library.css";
import "./styles/home.css";
import "./styles/fullscreen.css";
import "./styles/set.css";
import "./styles/chart.css";
import "./styles/player.css";
import "./styles/settings.css";
import "./styles/welcome.css";
import "./styles/import.css";
import "./styles/history.css";
import "./styles/care.css";
import "./styles/pools.css";
import "./styles/matches.css";
import "./styles/delete.css";
import "./styles/skills.css";
import "./styles/browse.css";
import "./styles/skin-tryout.css";
import "./styles/pp-farm.css";
import "./styles/hud-editor.css";
import "./styles/score.css";
import "./styles/consent.css";
import "./styles/profile.css";
import "./styles/training.css";
import "./styles/motion.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, asApiError, isMac, isTauri, onAnalysis, onLivePlay, thumbUrl } from "./lib/api";
import { playMods } from "./lib/live";
import { adoptLang, t, tn } from "./lib/i18n";
import { esc, num, pct } from "./lib/format";
import { current, go, goSection, initRouterInput, lastTravel, router, sectionRoot, type Route } from "./lib/router";
import { describeScan, isScanning, runScan } from "./lib/scan";
import { clearSkins, loadSkinList } from "./lib/skin/skins";
import { events, loadPrefs, refreshStatus, reloadLibrary, setPrefs, setSnapshot, store } from "./lib/store";
import type { ScanProgress } from "./lib/types";
import { startConsent } from "./lib/consent";
import { newSinceLastRun } from "./lib/changelog";
import { openChangelog } from "./views/changelog";
import { getVersion } from "@tauri-apps/api/app";
import { mountPlayerBar } from "./player";
import { closeFullscreen, finaleLeft, fullscreenOpen, openFullscreen } from "./views/fullscreen";
import { follow } from "./lib/tosu-follow";
import { STATE, type TosuNow } from "./lib/tosu";
import { pickPpMods } from "./views/pp";
import { heart } from "./lib/heart";
import { presence } from "./lib/discord";
import { launchHtml, renderLaunch } from "./ui/osu-launch";
import { BrowseView } from "./views/browse";
import { PpFarmView } from "./views/pp-farm";
import { ScoreView } from "./views/score";
import { TriesView } from "./views/tries";
import type { Attempt } from "./lib/attempts";
import { CareView } from "./views/care";
import { TrainingView } from "./views/training";
import { InsightsView } from "./views/insights";
import { addChallenge, FriendsView, settleChallenges } from "./views/friends";
import { openPalette } from "./views/palette";
import { initCoach } from "./lib/coach";
import { initMineChips } from "./ui/mine-chip";
import { initReach, tell } from "./lib/reach";
import { initCollecting } from "./lib/collecting";
import { kept, loadKept } from "./lib/kept";
import { initPad } from "./lib/pad";
import { initReport } from "./lib/problem";
import { syncTwitch } from "./lib/twitch";
import { takeClub } from "./views/club";
import { takeCollection } from "./views/shared-collection";
import { startTour } from "./views/tour";
import { PoolsView } from "./views/pools";
import { MatchView } from "./views/match";
import { initOverlay, startOverlay } from "./views/overlay";
import { initObsFeed } from "./views/obs-feed";
import { initObsControl } from "./views/obs-control";
import { initMatches } from "./lib/matches";
import { initPools } from "./lib/pools";
import { importProgressText, isImporting, openImport } from "./views/import";
import { readLinks } from "./lib/links";
import { beginPage, endPage, followScroll, Sheet, still, UNDER_SHEET, UNDER_WIPE, wipePage } from "./ui/motion";
import { closeMenus, initControls, toast } from "./ui/controls";
import { icon, injectIconSprite } from "./ui/icons";
import { applyAppearance } from "./ui/theme";
import {
  addToCollection, collectionEvents, collectionMaps, DRAG_TYPE, fumenCollection, fumenCollections, initCollections, isSmart, smartFilter,
} from "./lib/collections";
import { goalEvents, initGoals } from "./lib/goals-store";
import { collectionMenu, newCollection } from "./views/actions";
import { historyEvents, initHistory, mapIndexOf, syncIfStale } from "./lib/history";
import { downloadText, initUpdater, installUpdate, updateEvents, type UpdateState } from "./lib/updater";
import { HistoryView } from "./views/history";
import { HomeView } from "./views/home";
import { SkillsView } from "./views/skills";
import { LibraryView } from "./views/library";
import { SetView } from "./views/set";
import { OnlineSetView } from "./views/online-set";
import { initCompanion } from "./lib/companion-feed";
import { SettingsView } from "./views/settings";
import { softArtByHand } from "./ui/soft-art";
import { WelcomeView } from "./views/welcome";
import { ProfileView } from "./views/profile";

// the last errors, for "Report a problem"
initReport();

interface View {
  el: HTMLElement;
  destroy(): void;
  shown?(): void;
  hidden?(): void;
}

const MARK = `<svg class="side-mark" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="15" width="4" height="2.6" rx="1.3"/><rect x="8" y="11" width="4" height="2.6" rx="1.3"/><rect x="13" y="7" width="4" height="2.6" rx="1.3"/><rect x="18" y="3" width="4" height="6.6" rx="1.6" opacity=".45"/><rect x="18" y="7" width="4" height="2.6" rx="1.3"/><rect x="2" y="20" width="21" height="1.2" rx=".6" opacity=".35"/></svg>`;

const app = document.getElementById("app")!;
app.className = "app";
document.documentElement.classList.toggle("mac", isMac);
// WebKitGTK: no live blurs (soft-art.ts, the :root.linux rules)
document.documentElement.classList.toggle("linux", softArtByHand);
app.innerHTML = `
  <button class="drawer-backdrop" type="button" tabindex="-1" aria-label="${t("Close menu")}" hidden></button>
  <aside class="sidebar" id="app-drawer" role="dialog" aria-modal="true" aria-label="${t("Navigation")}" aria-hidden="true" inert>
    <div class="drawer-art" aria-hidden="true"></div>
    <div class="side-head">
      <div class="drawer-heading">${t("Explore osu!mate")}</div>
      <button class="icon-btn side-refresh" type="button" aria-label="${t("Update library")}">${icon("refresh")}</button>
    </div>
    <div class="side-search">
      <label class="search">
        ${icon("search", "search-ic")}
        <input type="text" spellcheck="false" autocomplete="off" placeholder="${t("Search…")}" aria-label="${t("Search the library")}" />
        <button class="icon-btn sm search-clear" type="button" data-tip="${t("Clear")}" aria-label="${t("Clear search")}" hidden>${icon("x")}</button>
      </label>
      <button class="nav-item side-search-btn reveal" type="button" data-tip="${t("Search")}" aria-label="${t("Search")}">${icon("search")}</button>
    </div>
    <div class="nav">
      <button class="nav-item reveal" type="button" data-nav="library">${icon("library")}<span class="nav-label"><span class="nav-roll" data-text="${t("Library")}">${t("Library")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="training">${icon("metronome")}<span class="nav-label"><span class="nav-roll" data-text="${t("Training")}">${t("Training")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="insights">${icon("trend")}<span class="nav-label"><span class="nav-roll" data-text="${t("Insights")}">${t("Insights")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="friends">${icon("user")}<span class="nav-label"><span class="nav-roll" data-text="${t("Friends")}">${t("Friends")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="history">${icon("clock")}<span class="nav-label"><span class="nav-roll" data-text="${t("History")}">${t("History")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="skills">${icon("radar")}<span class="nav-label"><span class="nav-roll" data-text="${t("Skills")}">${t("Skills")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="browse">${icon("compass")}<span class="nav-label"><span class="nav-roll" data-text="${t("Browse")}">${t("Browse")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="pp-farm">${icon("radar")}<span class="nav-label"><span class="nav-roll" data-text="${t("PP maps")}">${t("PP maps")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="pools">${icon("flag")}<span class="nav-label"><span class="nav-roll" data-text="${t("Tournament")}">${t("Tournament")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="care">${icon("drive")}<span class="nav-label"><span class="nav-roll" data-text="${t("Library care")}">${t("Library care")}</span></span></button>
      <button class="nav-item reveal" type="button" data-act="import">${icon("download")}<span class="nav-label"><span class="nav-roll" data-text="${t("Add beatmaps")}">${t("Add beatmaps")}</span></span></button>
      <button class="nav-item reveal" type="button" data-nav="settings">${icon("settings")}<span class="nav-label"><span class="nav-roll" data-text="${t("Settings")}">${t("Settings")}</span></span></button>
    </div>
    <div class="side-sep"></div>
    <section class="side-box" data-group="collections" hidden>
      <div class="side-box-bar">
        <button class="side-box-head" type="button" aria-expanded="true">
          ${icon("collection", "side-box-ic")}<span class="side-box-label">${t("Collections")}</span>${icon("chevron-down", "side-box-chev")}
        </button>
        <button class="icon-btn sm side-box-add" type="button" data-tip="${t("New collection")}" aria-label="${t("New collection")}">${icon("plus")}</button>
      </div>
      <div class="side-list"></div>
    </section>
    <div class="side-foot">
      ${launchHtml()}
      <button class="side-update" type="button" hidden>
        <span class="side-update-bar"></span>
        ${icon("download", "side-update-ic")}
        <span class="side-update-text"><span class="side-update-title"></span><span class="side-update-sub"></span></span>
      </button>
      <div class="side-sep"></div>
      <button class="profile profile-open" type="button" aria-label="${t("Open profile")}" data-tip="${t("Open profile")}">
        <div class="avatar"><span class="avatar-initial"></span><img alt="" hidden /></div>
        <div class="profile-text">
          <div class="profile-name"></div>
          <div class="profile-sub num"></div>
        </div>
        <span class="profile-open-arrow" aria-hidden="true">${icon("chevron-right")}</span>
      </button>
    </div>
  </aside>
  <div class="main">
    <div class="topbar" data-tauri-drag-region>
      <div class="topbar-start">
        <button class="app-brand" type="button" aria-label="${t("Home")}">${MARK}<span>osu!mate</span></button>
      </div>
      <div class="topbar-end">
        <button class="menu-trigger" type="button" aria-expanded="false" aria-controls="app-drawer" aria-label="${t("Open menu")}"><b></b><b></b><b></b></button>
      ${isMac ? "" : `<div class="win-controls">
        <button class="win-btn" id="win-min" type="button" aria-label="${t("Minimise")}">${icon("win-min")}</button>
        <button class="win-btn" id="win-max" type="button" aria-label="${t("Maximise")}">${icon("win-max", "ic-max")}${icon("win-restore", "ic-restore")}</button>
        <button class="win-btn win-close" id="win-close" type="button" aria-label="${t("Close")}">${icon("win-close")}</button>
      </div>`}
      </div>
    </div>
    <main class="content"></main>
    <footer class="player-bar"></footer>
  </div>`;

// Render the shell before awaiting osu! or local-library startup. Keeping the entire app hidden
// until every service initializes leaves Tauri's black background as the only visible content if
// one of those calls hangs or rejects.
document.body.classList.add("ready");

const $ = <T extends Element>(sel: string) => app.querySelector<T>(sel)!;

// ── Update button (sidebar) ──────────────────────────────────────────────
const sideUpdate = $<HTMLButtonElement>(".side-update");
function renderSideUpdate(s: UpdateState): void {
  const show = s.phase === "available" || s.phase === "downloading" || s.phase === "installing" || (s.phase === "error" && !!s.version);
  sideUpdate.hidden = !show;
  if (!show) return;
  const version = ("version" in s ? s.version : "") ?? "";
  const [title, sub] =
    s.phase === "downloading"
      ? [t("Downloading {version}", { version }), downloadText(s)]
      : s.phase === "installing"
        ? [t("Installing {version}", { version }), t("osu!mate restarts")]
        : s.phase === "error"
          ? [t("Update to {version}", { version }), t("Didn't work, try again")]
          : [t("Update to {version}", { version }), t("Restarts osu!mate")];
  sideUpdate.querySelector(".side-update-title")!.textContent = title;
  sideUpdate.querySelector(".side-update-sub")!.textContent = sub;
  sideUpdate.disabled = s.phase === "downloading" || s.phase === "installing";
  sideUpdate.classList.toggle("is-error", s.phase === "error");
  sideUpdate.dataset.tip = s.phase === "error" ? s.message : `${title} · ${sub}`;
  const p = s.phase === "downloading" && s.total ? s.done / s.total : s.phase === "installing" ? 1 : 0;
  sideUpdate.style.setProperty("--p", String(p));
}
updateEvents.on("change", renderSideUpdate);
sideUpdate.addEventListener("click", () => void installUpdate());
const content = $<HTMLElement>(".content");
const sideList = $<HTMLElement>(".side-list");
const sideBox = $<HTMLElement>(".side-box");
const searchInput = $<HTMLInputElement>(".side-search input");
const searchClear = $<HTMLButtonElement>(".side-search .search-clear");
const refreshBtn = $<HTMLButtonElement>(".side-refresh");

let home: HomeView | null = null;
let profileView: ProfileView | null = null;
let library: LibraryView | null = null;
let history: HistoryView | null = null;
let skillsView: SkillsView | null = null;
let browseView: BrowseView | null = null;
let ppFarmView: PpFarmView | null = null;
let careView: CareView | null = null;
const collectionViews = new Map<string, LibraryView>();
let active: View | null = null;

// ── routing ────────────────────────────────────────────────────────────────

function ensureHome(): HomeView {
  if (!home) {
    home = new HomeView();
    home.el.hidden = true;
    content.appendChild(home.el);
  }
  return home;
}

function ensureProfile(): ProfileView {
  if (!profileView) {
    profileView = new ProfileView();
    profileView.el.hidden = true;
    content.appendChild(profileView.el);
  }
  return profileView;
}

function ensureLibrary(): LibraryView {
  if (!library) {
    library = new LibraryView({
      title: t("Library"),
      persistent: true,
      emptyHint: t("Import your osu!lazer library from Settings."),
      onQuery: (q) => syncSearchFrom(library, q),
      onSmartSaved: (id) => goSection({ name: "collection", id }),
    });
    library.el.hidden = true;
    content.appendChild(library.el);
  }
  return library;
}

function ensureHistory(): HistoryView {
  if (!history) {
    history = new HistoryView();
    history.el.hidden = true;
    content.appendChild(history.el);
  }
  return history;
}

function ensureCare(): CareView {
  if (!careView) {
    careView = new CareView();
    careView.el.hidden = true;
    content.appendChild(careView.el);
  }
  return careView;
}

/** pages kept once they were opened */
const pages = new Map<string, View>();
function page(name: string, make: () => View): View {
  let v = pages.get(name);
  if (!v) {
    v = make();
    v.el.hidden = true;
    content.appendChild(v.el);
    pages.set(name, v);
  }
  return v;
}

function ensureBrowse(): BrowseView {
  if (!browseView) {
    browseView = new BrowseView();
    browseView.el.hidden = true;
    content.appendChild(browseView.el);
  }
  return browseView;
}

function ensurePpFarm(): PpFarmView {
  if (!ppFarmView) {
    ppFarmView = new PpFarmView();
    ppFarmView.el.hidden = true;
    content.appendChild(ppFarmView.el);
  }
  return ppFarmView;
}

function ensureSkills(): SkillsView {
  if (!skillsView) {
    skillsView = new SkillsView();
    skillsView.el.hidden = true;
    content.appendChild(skillsView.el);
  }
  return skillsView;
}

function collectionView(id: string): LibraryView | null {
  const mine = fumenCollection(id);
  if (mine) return fumenCollectionView(id);
  const col = store.snap?.collections.find((c) => c.id === id);
  if (!col) return null;
  let v = collectionViews.get(id);
  if (!v) {
    const view: LibraryView = new LibraryView({
      title: col.name,
      restrict: () => {
        const c = store.snap?.collections.find((x) => x.id === id);
        return new Set(c?.maps ?? []);
      },
      subtitle: () => {
        const c = store.snap?.collections.find((x) => x.id === id);
        return c?.missing ? t("{n} not in your library", { n: num(c.missing) }) : "";
      },
      emptyHint: t("Add maps to this collection in osu!lazer."),
      onQuery: (q) => syncSearchFrom(view, q),
      menu: (at) => collectionMenu(at, id, { copied: (copy) => goSection({ name: "collection", id: copy }) }),
    });
    v = view;
    v.el.hidden = true;
    content.appendChild(v.el);
    collectionViews.set(id, v);
  }
  return v;
}

/** One of osu!mate's collections: like lazer's, plus taking maps out, renaming and deleting. */
function fumenCollectionView(id: string): LibraryView {
  let v = collectionViews.get(id);
  if (!v) {
    const view: LibraryView = new LibraryView({
      title: () => fumenCollection(id)?.name ?? t("Collection"),
      restrict: () => {
        const c = fumenCollection(id);
        return c ? collectionMaps(c) : new Set();
      },
      subtitle: () => {
        const c = fumenCollection(id);
        return c?.missing ? t("{n} not in your library", { n: num(c.missing) }) : "";
      },
      emptyHint: isSmart(fumenCollection(id))
        ? t("Nothing in your library matches this search right now.")
        : t("Drag sets here from the library, or right-click a beatmap › Add to collection."),
      onQuery: (q) => syncSearchFrom(view, q),
      menu: (at) => collectionMenu(at, id, { deleted: () => goSection({ name: "library" }), editSearch }),
      collection: id,
    });
    v = view;
    v.el.hidden = true;
    content.appendChild(v.el);
    collectionViews.set(id, v);
  }
  return v;
}

/** A smart collection's search, into the library's filters to change it. */
function editSearch(id: string): void {
  const c = fumenCollection(id);
  if (!c) return;
  goSection({ name: "library" });
  ensureLibrary().editSmart(id, c.name, smartFilter(c));
}

collectionEvents.on("collections", () => {
  // pages of collections that are gone go; the others show what changed
  for (const [id, v] of collectionViews) {
    const lazer = store.snap?.collections.some((c) => c.id === id);
    if (fumenCollection(id)) v.refresh();
    else if (!lazer) {
      if (active === v) goSection({ name: "library" });
      v.destroy();
      collectionViews.delete(id);
    }
  }
  renderCollections();
});

const ENTER_MS = 1800;
let finishLeaving: (() => void) | null = null;
let enterTimer = 0;

/** The page just left stays a moment, inert, while the new one is wiped in over it. */
function leave(view: View, keep: boolean, scroll: number, next: HTMLElement): void {
  const el = view.el;
  if (keep) el.hidden = false;
  else content.appendChild(el); // destroyed already: only its picture is left
  el.classList.remove("view-enter");
  el.classList.add("view-leave");
  el.inert = true;
  el.scrollTop = scroll;
  finishLeaving = wipePage(content, el, next, lastTravel() === "out", () => {
    finishLeaving = null;
    if (!keep) return el.remove();
    el.classList.remove("view-leave");
    el.inert = false;
    if (active !== view) el.hidden = true;
  });
}

function show(route: Route): void {
  finishLeaving?.();
  endPage();
  // under the open menu nobody sees the page change
  const covered = drawerOpen;
  const left = active;
  const scroll = left?.el.scrollTop ?? 0;
  closeMenus(true);
  closeDrawer();
  // persistent views just hide; ephemeral ones are destroyed
  const persistent = new Set<View>([...(home ? [home] : []), ...(profileView ? [profileView] : []), ...(library ? [library] : []), ...(history ? [history] : []), ...(skillsView ? [skillsView] : []), ...(browseView ? [browseView] : []), ...(ppFarmView ? [ppFarmView] : []), ...(careView ? [careView] : []), ...pages.values(), ...collectionViews.values()]);
  if (active) {
    active.hidden?.();
    if (!persistent.has(active)) active.destroy();
  }
  for (const v of persistent) v.el.hidden = true;

  let view: View;
  switch (route.name) {
    case "home":
      if (store.snap) view = ensureHome();
      else {
        view = new WelcomeView();
        content.appendChild(view.el);
      }
      break;
    case "profile":
      view = ensureProfile();
      break;
    case "library":
      view = ensureLibrary();
      break;
    case "history":
      view = ensureHistory();
      break;
    case "skills":
      view = ensureSkills();
      if (route.mode) (view as SkillsView).showMode(route.mode);
      break;
    case "browse":
      view = ensureBrowse();
      break;
    case "pp-farm":
      view = ensurePpFarm();
      break;
    case "care":
      view = ensureCare();
      break;
    case "training":
      view = page("training", () => new TrainingView());
      if (route.tab) (view as TrainingView).open(route.tab);
      break;
    case "insights":
      view = page("insights", () => new InsightsView());
      break;
    case "friends":
      view = page("friends", () => new FriendsView());
      break;
    case "pools":
      view = route.match ? new MatchView(route.match) : new PoolsView(route.id, route.tab);
      content.appendChild(view.el);
      break;
    case "collection":
      view = collectionView(route.id) ?? ensureLibrary();
      break;
    case "set":
      view = new SetView(route.id, route.map, route.similar);
      content.appendChild(view.el);
      break;
    case "online-set":
      view = new OnlineSetView(route.set, route.map);
      content.appendChild(view.el);
      break;
    case "score":
      view = new ScoreView(route.id);
      content.appendChild(view.el);
      break;
    case "tries":
      view = new TriesView(route.md5, route.at);
      content.appendChild(view.el);
      break;
    case "settings":
      view = new SettingsView(route.section);
      content.appendChild(view.el);
      break;
    case "welcome":
      view = new WelcomeView();
      content.appendChild(view.el);
      break;
  }
  active = view;
  view.el.hidden = false;
  const wiped = !!left && left !== view && !covered && !still();
  if (wiped) leave(left, persistent.has(left), scroll, view.el);
  view.el.classList.remove("view-enter");
  void view.el.offsetWidth;
  view.el.classList.add("view-enter");
  // off again once settled, so what a list draws while scrolling doesn't enter too
  clearTimeout(enterTimer);
  enterTimer = window.setTimeout(() => view.el.classList.remove("view-enter"), ENTER_MS);
  view.shown?.();
  beginPage(view.el, covered ? UNDER_SHEET : wiped ? UNDER_WIPE : 60);
  document.body.dataset.view = route.name;
  syncNav(route);
  syncSearchToRoute(route);
}

followScroll(content);
router.on("change", show);

function syncNav(route: Route): void {
  // a set page belongs to the section it was opened from
  const r = route.name === "set" ? sectionRoot() : route;
  const section = r.name === "welcome" ? "home" : r.name;
  app.querySelectorAll<HTMLElement>("[data-nav]").forEach((b) => b.classList.toggle("active", b.dataset.nav === section));
  sideList.querySelectorAll<HTMLElement>(".side-item").forEach((b) => {
    b.classList.toggle("active", r.name === "collection" && b.dataset.id === r.id);
  });
}

function renderCollections(): void {
  const snap = store.snap;
  const lazer = (snap?.collections ?? []).filter((c) => !c.from);
  const stable = (snap?.collections ?? []).filter((c) => c.from === "stable");
  const mine = snap ? fumenCollections() : [];
  sideBox.hidden = !snap;
  const item = (id: string, name: string, maps: number[], fumen: boolean, smart = false) => {
    // cover: the first difficulty in the collection that has a background
    const mi = maps.find((i) => snap!.maps[i].bg ?? snap!.sets[snap!.maps[i].set].bg);
    const bg = mi !== undefined ? (snap!.maps[mi].bg ?? snap!.sets[snap!.maps[mi].set].bg) : undefined;
    return `<button class="side-item reveal" type="button" data-id="${esc(id)}"${fumen && !smart ? " data-fumen" : ""}${smart ? " data-smart" : ""}>
      <span class="side-cover${bg ? "" : " img-missing"}">${bg ? `<img src="${thumbUrl(bg, 160)}" alt="" loading="lazy" decoding="async" />` : icon("collection")}</span>
      <span class="side-label">${esc(name)}</span>${smart ? icon("sliders", "side-smart") : ""}<span class="side-count num">${num(maps.length)}</span>
    </button>`;
  };
  sideList.innerHTML = [
    ...mine.map((c) => item(c.id, c.name, [...collectionMaps(c)], true, isSmart(c))),
    !mine.length ? `<div class="side-empty">${t("Make one with + or drag a set here.")}</div>` : "",
    lazer.length ? `<div class="side-sub">${t("In osu!lazer")}</div>` : "",
    ...lazer.map((c) => item(c.id, c.name, c.maps, false)),
    stable.length ? `<div class="side-sub">${t("In osu!stable")}</div>` : "",
    ...stable.map((c) => item(c.id, c.name, c.maps, false)),
  ].join("");
  syncNav(current());
  renderLaunch(app);
}

/** Use real library covers as the drawer's decorative tiles. */
function renderDrawerArt(): void {
  const host = app.querySelector<HTMLElement>(".drawer-art");
  if (!host) return;
  const sets = (store.snap?.sets ?? []).filter((s) => s.bg).slice(0, 4);
  host.innerHTML = sets.map((s, i) => `<div class="drawer-tile" style="--tile:${i}"><img src="${thumbUrl(s.bg!, 480)}" alt="" loading="lazy" decoding="async"></div>`).join("");
}

// right-clicks osu!mate has no menu for get none either (not the webview's Back / Refresh / Print);
// text fields keep theirs for copy and paste, and the dev build keeps it for Inspect
if (!import.meta.env.DEV) {
  window.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t.closest?.("input, textarea, [contenteditable='true']")) return;
    e.preventDefault();
  });
}

$(".side-box-add").addEventListener("click", () => void newCollection().then((id) => id && goSection({ name: "collection", id })));
sideList.addEventListener("contextmenu", (e) => {
  const b = (e.target as Element).closest<HTMLElement>(".side-item");
  if (!b) return;
  e.preventDefault();
  collectionMenu({ x: e.clientX, y: e.clientY }, b.dataset.id!, {
    deleted: () => {},
    copied: (copy) => goSection({ name: "collection", id: copy }),
    editSearch,
  });
});

// drops from the library: onto one of osu!mate's collections, or the box's + for a new one
const dragIds = (e: DragEvent): string[] | null => {
  try {
    return JSON.parse(e.dataTransfer?.getData(DRAG_TYPE) || "null");
  } catch {
    return null;
  }
};
const dropTarget = (e: DragEvent) => (e.target as Element).closest<HTMLElement>(".side-item[data-fumen], .side-box-add");
sideBox.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
  const t = dropTarget(e);
  sideBox.querySelectorAll(".drop-over").forEach((x) => x !== t && x.classList.remove("drop-over"));
  if (!t) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  t.classList.add("drop-over");
});
sideBox.addEventListener("dragleave", (e) => {
  const t = dropTarget(e);
  if (t && !t.contains(e.relatedTarget as Node)) t.classList.remove("drop-over");
});
sideBox.addEventListener("drop", (e) => {
  const t = dropTarget(e);
  sideBox.querySelectorAll(".drop-over").forEach((x) => x.classList.remove("drop-over"));
  const ids = dragIds(e);
  if (!t || !ids?.length) return;
  e.preventDefault();
  const idx = ids.map((id) => mapIndexOf(id)).filter((i): i is number => i !== undefined);
  if (t.classList.contains("side-box-add")) void newCollection(idx);
  else void addToCollection(t.dataset.id!, idx);
});

app.querySelector(".nav")!.addEventListener("click", (e) => {
  if ((e.target as Element).closest("[data-act=\"import\"]")) { closeDrawer(false); openImport(); return; }
  const b = (e.target as Element).closest<HTMLElement>("[data-nav]");
  if (!b) return;
  if (!store.snap) return goSection({ name: "welcome" });
  goSection({ name: b.dataset.nav as "library" | "training" | "insights" | "friends" | "history" | "skills" | "browse" | "pp-farm" | "care" | "pools" | "settings" });
});
$(".profile-open").addEventListener("click", () => goSection({ name: "profile" }));
sideList.addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>(".side-item");
  if (b) goSection({ name: "collection", id: b.dataset.id! });
});
sideList.addEventListener("error", (e) => {
  const img = e.target as HTMLElement;
  if (img.tagName === "IMG") {
    img.parentElement?.classList.add("img-missing");
    img.remove();
  }
}, true);

// collapsible groups
function applyGroups(): void {
  app.querySelectorAll<HTMLElement>(".side-box[data-group]").forEach((box) => {
    const closed = store.prefs.collapsedGroups.includes(box.dataset.group!);
    box.classList.toggle("closed", closed);
    box.querySelector(".side-box-head")!.setAttribute("aria-expanded", String(!closed));
  });
}
app.querySelectorAll<HTMLElement>(".side-box-head").forEach((head) =>
  head.addEventListener("click", () => {
    const group = head.closest<HTMLElement>(".side-box")!.dataset.group!;
    const set = new Set(store.prefs.collapsedGroups);
    if (set.has(group)) set.delete(group);
    else set.add(group);
    setPrefs({ collapsedGroups: [...set] });
    applyGroups();
  }),
);

// ── animated navigation drawer ──────────────────────────────────────────────
const drawer = $<HTMLElement>("#app-drawer");
const menuTrigger = $<HTMLButtonElement>(".menu-trigger");
const backdrop = $<HTMLButtonElement>(".drawer-backdrop");
const sheet = new Sheet(drawer);
let drawerOpen = false;
let drawerFocusFrame = 0;
function closeDrawer(restoreFocus = true): void {
  if (!drawerOpen) return;
  drawerOpen = false;
  cancelAnimationFrame(drawerFocusFrame);
  document.body.classList.remove("drawer-open");
  sheet.close();
  drawer.setAttribute("aria-hidden", "true");
  drawer.inert = true;
  menuTrigger.setAttribute("aria-expanded", "false");
  menuTrigger.setAttribute("aria-label", t("Open menu"));
  backdrop.hidden = true;
  content.inert = false;
  $<HTMLElement>(".player-bar").inert = false;
  $<HTMLElement>(".app-brand").inert = false;
  const winControls = app.querySelector<HTMLElement>(".win-controls");
  if (winControls) winControls.inert = false;
  document.body.style.overflow = "";
  if (restoreFocus) menuTrigger.focus();
}
function openDrawer(autoFocus = true): void {
  if (drawerOpen) return;
  drawerOpen = true;
  document.body.classList.add("drawer-open");
  sheet.open();
  drawer.setAttribute("aria-hidden", "false");
  drawer.inert = false;
  menuTrigger.setAttribute("aria-expanded", "true");
  menuTrigger.setAttribute("aria-label", t("Close menu"));
  backdrop.hidden = false;
  content.inert = true;
  $<HTMLElement>(".player-bar").inert = true;
  $<HTMLElement>(".app-brand").inert = true;
  const winControls = app.querySelector<HTMLElement>(".win-controls");
  if (winControls) winControls.inert = true;
  document.body.style.overflow = "hidden";
  if (autoFocus) drawerFocusFrame = requestAnimationFrame(() => drawer.querySelector<HTMLElement>(".nav-item:not([hidden])")?.focus());
}
menuTrigger.addEventListener("click", () => drawerOpen ? closeDrawer(false) : openDrawer());
backdrop.addEventListener("click", () => closeDrawer());
drawer.addEventListener("keydown", (event) => {
  if (event.key === "Escape") { event.preventDefault(); closeDrawer(); return; }
  if (event.key !== "Tab") return;
  const focusable = [...drawer.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hidden && el.getClientRects().length);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
$(".app-brand").addEventListener("click", () => goSection({ name: store.snap ? "home" : "welcome" }));

// ── search (lives in the sidebar, drives the library / collection on screen) ──

function searchTarget(): LibraryView | null {
  const r = current();
  if (r.name === "collection") return collectionViews.get(r.id) ?? null;
  if (r.name === "library") return library;
  return null;
}

function setSearchValue(q: string): void {
  if (searchInput.value !== q) searchInput.value = q;
  searchClear.hidden = !q;
  document.body.classList.toggle("searching", !!q);
}

/** A view changed its own query (reset button, "more by this mapper"). */
function syncSearchFrom(view: LibraryView | null, q: string): void {
  if (view && view === searchTarget()) setSearchValue(q);
}

function syncSearchToRoute(route: Route): void {
  const view = route.name === "collection" ? collectionViews.get(route.id) : library;
  setSearchValue(view?.query ?? "");
}

let searchTimer = 0;
function applySearch(): void {
  const view = searchTarget();
  const q = searchInput.value;
  if (view) return view.setQuery(q);
  if (!q.trim() || !store.snap) return;
  // query first, then navigate: the route sync then finds the same text and leaves the caret alone
  ensureLibrary().setQuery(q);
  goSection({ name: "library" });
}
searchInput.addEventListener("input", () => {
  searchClear.hidden = !searchInput.value;
  document.body.classList.toggle("searching", !!searchInput.value);
  if (searchInput.value) hideHints();
  else showHints();
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(applySearch, 70);
});
searchClear.addEventListener("click", () => {
  searchInput.value = "";
  applySearch();
  setSearchValue("");
  searchInput.focus();
});

function focusSearch(): void {
  if (!drawerOpen) openDrawer(false);
  searchInput.focus();
  searchInput.select();
}
$(".side-search-btn").addEventListener("click", focusSearch);

// filter syntax hints under the search field while it's empty
const HINTS: { token: string; label: string }[] = [
  { token: "keys=7", label: t("Mania key count") },
  { token: "sr>5", label: t("Star rating") },
  { token: "status=ranked", label: t("ranked, loved, local…") },
  { token: "bpm>=180", label: t("Tempo") },
  { token: "length<2:00", label: t("Length") },
  { token: "pattern=jumpstream", label: t("stream, chordjack, ln, stamina…") },
  { token: "peak>15", label: t("Densest notes per second") },
  { token: "played=no", label: t("Never played") },
  { token: "grade>=a", label: t("Your best grade") },
  { token: "creator=", label: t("Mapper") },
  { token: "-word", label: t("Leave out a word") },
];
let hintsEl: HTMLElement | null = null;
let hintIdx = -1;

function showHints(): void {
  if (hintsEl || searchInput.value || document.activeElement !== searchInput || !store.snap) return;
  const el = document.createElement("div");
  el.className = "menu search-hints";
  el.setAttribute("role", "listbox");
  el.innerHTML = `<div class="menu-group">${t("Filter like this")}</div>${HINTS.map(
    (h, i) => `<div class="menu-item mi" role="option" data-i="${i}" style="--k:${i}"><span class="menu-label hint-token">${esc(h.token)}</span><span class="menu-hint">${esc(h.label)}</span></div>`,
  ).join("")}`;
  const r = searchInput.closest(".search")!.getBoundingClientRect();
  el.style.left = `${Math.round(r.left)}px`;
  el.style.top = `${Math.round(r.bottom + 6)}px`;
  el.style.width = `${Math.max(280, Math.round(r.width))}px`;
  el.addEventListener("pointerdown", (e) => e.preventDefault()); // keep focus in the input
  el.addEventListener("click", (e) => {
    const it = (e.target as Element).closest<HTMLElement>("[data-i]");
    if (it) insertHint(+it.dataset.i!);
  });
  el.addEventListener("pointermove", (e) => {
    const it = (e.target as Element).closest<HTMLElement>("[data-i]");
    if (it) highlightHint(+it.dataset.i!);
  });
  document.body.appendChild(el);
  hintsEl = el;
  hintIdx = -1;
}

function hideHints(): void {
  const el = hintsEl;
  if (!el) return;
  hintsEl = null;
  el.classList.add("closing");
  setTimeout(() => el.remove(), 150);
}

function highlightHint(i: number): void {
  hintIdx = i;
  hintsEl?.querySelectorAll<HTMLElement>("[data-i]").forEach((n) => n.classList.toggle("hl", +n.dataset.i! === i));
}

function insertHint(i: number): void {
  const { token } = HINTS[i];
  searchInput.value = token;
  // select the example value so typing replaces it
  const m = /^(-|[a-z]+(?:>=|<=|==|!=|=|<|>))(.*)$/.exec(token);
  const from = m ? m[1].length : token.length;
  searchInput.focus();
  searchInput.setSelectionRange(from, token.length);
  hideHints();
  searchClear.hidden = false;
  document.body.classList.add("searching");
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(applySearch, 70);
}

searchInput.addEventListener("focus", showHints);
searchInput.addEventListener("blur", hideHints);
searchInput.addEventListener("keydown", (e) => {
  if (hintsEl && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    const n = HINTS.length;
    highlightHint(hintIdx < 0 ? (e.key === "ArrowDown" ? 0 : n - 1) : (hintIdx + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
  } else if (hintsEl && e.key === "Enter" && hintIdx >= 0) {
    e.preventDefault();
    insertHint(hintIdx);
  } else if (e.key === "Escape") {
    e.stopPropagation();
    if (hintsEl) hideHints();
    else if (searchInput.value) {
      searchInput.value = "";
      applySearch();
      setSearchValue("");
    } else searchInput.blur();
  } else if (e.key === "Enter") {
    clearTimeout(searchTimer);
    applySearch();
  }
});

// ── profile + library state ────────────────────────────────────────────────

function renderProfile(): void {
  const snap = store.snap;
  const user = snap?.user;
  const name = user?.name ?? (snap ? t("osu! player") : "osu!mate");
  $(".profile-name").textContent = name;
  $(".avatar-initial").textContent = name.slice(0, 1).toUpperCase();
  const img = $<HTMLImageElement>(".avatar img");
  if (user?.id && img.dataset.id !== String(user.id)) {
    img.dataset.id = String(user.id);
    img.hidden = true;
    img.onload = () => (img.hidden = false);
    img.onerror = () => (img.hidden = true);
    img.src = `https://a.ppy.sh/${user.id}`;
  } else if (!user?.id) {
    img.hidden = true;
    img.removeAttribute("src");
    delete img.dataset.id;
  }
  renderLibraryState();
}

/** background chart analysis (runs after imports; feeds pattern search) */
let analysis: ScanProgress | null = null;

function renderLibraryState(): void {
  const sub = $<HTMLElement>(".profile-sub");
  const p = store.scan;
  const importing = importProgressText();
  sub.classList.toggle("is-link", !!importing);
  if (importing) {
    sub.textContent = t("Adding beatmaps · {progress}", { progress: importing });
    sub.dataset.tip = t("Downloading and importing into osu!lazer · click to show");
  } else if (p) {
    const { label, fraction } = describeScan(p);
    sub.textContent = t("Updating · {pct}%", { pct: Math.round(fraction * 100) });
    sub.dataset.tip = label;
  } else if (analysis && analysis.done < analysis.total) {
    sub.textContent = t("Analysing charts · {pct}%", { pct: Math.round((analysis.done / Math.max(1, analysis.total)) * 100) });
    sub.dataset.tip = t("Reading every difficulty once, for pattern search");
  } else {
    const sets = store.snap?.sets.filter((s) => s.maps.length).length ?? 0;
    sub.textContent = store.snap ? tn(sets, "{n} beatmap set", "{n} beatmap sets") : t("No library yet");
    delete sub.dataset.tip;
  }
  const busy = isScanning() || isImporting();
  refreshBtn.disabled = busy || !(store.status?.install || store.status?.stable?.install);
  refreshBtn.classList.toggle("busy", busy);
  refreshBtn.dataset.tip = busy ? t("Updating library…") : t("Update library");
}

refreshBtn.addEventListener("click", async () => {
  const res = await runScan();
  if (!res.ok) toast(t("Couldn't update the library: {error}", { error: res.error.message }), { kind: "danger", timeout: 6000 });
  else toast(t("Library updated"), { kind: "success", timeout: 2200 });
});
events.on("scan", renderLibraryState);
events.on("status", renderLibraryState);
events.on("status", () => renderLaunch(app));
events.on("importing", renderLibraryState);
// the import's window, minimized to the sidebar, comes back from there
$(".profile-sub").addEventListener("click", () => {
  if (isImporting()) openImport();
});

// ── window ─────────────────────────────────────────────────────────────────

async function initWindow(): Promise<void> {
  if (!isTauri) return;
  const win = getCurrentWindow();
  // macOS keeps its own buttons (the title bar is see-through, see tauri.macos.conf.json)
  if (!isMac) {
    $("#win-min").addEventListener("click", () => void win.minimize());
    $("#win-max").addEventListener("click", () => void win.toggleMaximize());
    $("#win-close").addEventListener("click", () => void win.close());
    const sync = async () => {
      const max = await win.isMaximized().catch(() => false);
      document.body.classList.toggle("win-maximized", max);
      $<HTMLElement>("#win-max").dataset.tip = max ? t("Restore") : t("Maximise");
    };
    await win.onResized(() => void sync());
    void sync();
  }
  // lazer may change while osu!mate is open: check when the window regains focus
  let lastCheck = 0;
  await win.onFocusChanged(({ payload: focused }) => {
    if (!focused || Date.now() - lastCheck < 30_000) return;
    lastCheck = Date.now();
    void maybeAutoRescan();
  });
}

// ── keyboard ───────────────────────────────────────────────────────────────

window.addEventListener("keydown", (e) => {
  const typing = (e.target as HTMLElement).closest("input, textarea, [contenteditable]");
  if ((isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (store.snap && !document.querySelector(".modal-backdrop:not(.closing)")) openPalette();
    return;
  }
  if (((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "f") || (e.key === "/" && !typing)) {
    if (!store.snap) return;
    e.preventDefault();
    focusSearch();
  }
});

// osu! links pasted anywhere outside a text field: add them
window.addEventListener("paste", (e) => {
  if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
  const text = e.clipboardData?.getData("text") ?? "";
  if (addChallenge(text) || takeClub(text) || takeCollection(text)) return e.preventDefault();
  if (!readLinks(text).links.length) return;
  e.preventDefault();
  openImport(text);
});

// search requests from anywhere (tags, "more by this mapper", the player menu)
events.on("search", (q) => {
  goSection({ name: "library" });
  ensureLibrary().setQuery(q);
});

// ── data ───────────────────────────────────────────────────────────────────

events.on("library", () => {
  // a new import may have brought new skins; reading the list also extracts lazer's built-in ones
  clearSkins();
  void loadSkinList().catch(() => {});
  renderCollections();
  renderDrawerArt();
  renderProfile();
  // collections that vanished
  for (const [id, v] of collectionViews) {
    if (!store.snap?.collections.some((c) => c.id === id)) {
      v.destroy();
      collectionViews.delete(id);
    }
  }
});

/** First import only: pick a sensible default ruleset from what the player actually plays. */
function applyFirstRunDefaults(): void {
  if (store.prefs.defaultsApplied || !store.snap) return;
  const plays = [0, 0, 0, 0];
  for (const m of store.snap.maps) if (m.best && m.mode >= 0 && m.mode <= 3) plays[m.mode] += m.best.plays;
  const total = plays.reduce((a, b) => a + b, 0);
  const top = plays.indexOf(Math.max(...plays));
  const patch: Parameters<typeof setPrefs>[0] = { defaultsApplied: true };
  if (total >= 20 && plays[top] / total >= 0.6) patch.mode = top;
  setPrefs(patch);
}

/** ms without new beatmaps in lazer before the library catches up with them */
const MAPS_QUIET = 4000;

async function maybeAutoRescan(): Promise<void> {
  const st = await refreshStatus().catch(() => null);
  // an import into lazer rescans by itself when it's done
  if (!st?.changed || st.scanning || store.settings?.autoRescan === false || isImporting()) return;
  const res = await runScan();
  if (!res.ok) toast(t("Couldn't update the library: {error}", { error: res.error.message }), { kind: "danger", timeout: 6000 });
}

async function boot(): Promise<void> {
  injectIconSprite();
  initControls();
  initRouterInput();
  mountPlayerBar($(".player-bar"), { onFullscreen: () => openFullscreen() });
  void initWindow();
  if (isTauri) {
    void onAnalysis(
      (p) => {
        analysis = p;
        renderLibraryState();
      },
      () => {
        analysis = null;
        renderLibraryState();
        if (store.snap) void reloadLibrary().catch((e) => console.warn("[analysis] reload failed", e));
      },
    );
  }

  try {
    loadPrefs(await api.getSettings());
  } catch (e) {
    console.warn("[settings]", asApiError(e).message);
  }
  await loadKept();
  // the language in osu!mate's settings wins over the copy the window started with
  if (adoptLang(store.prefs.lang)) return;
  applyAppearance();
  renderLaunch(app);
  applyGroups();
  renderProfile();

  let st: Awaited<ReturnType<typeof refreshStatus>> | undefined;
  try {
    st = await refreshStatus();
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger" });
  }
  if (st?.scannedAt) {
    setSnapshot(await api.getLibrary());
    applyFirstRunDefaults(); // before the library view exists: it reads the default mode from prefs
    show(current());
    if (st.changed && store.settings?.autoRescan !== false) void maybeAutoRescan();
  } else {
    renderCollections();
    goSection({ name: "welcome" });
    const off = events.on("library", () => {
      off();
      applyFirstRunDefaults();
      // once the first import is on the screen
      if (!kept("tour")) setTimeout(() => !document.querySelector(".modal-backdrop") && startTour(), 1200);
    });
  }
  // the plays: kept current, and read from osu! when the last sync is old
  initHistory();
  initMineChips();
  initCoach();
  initReach();
  initPad();
  syncTwitch();
  events.on("prefs", syncTwitch);
  for (const on of [false, true]) window.addEventListener(on ? "online" : "offline", () => toast(on ? t("Back online.") : t("No internet. Your library, music, training and stats still work."), { timeout: 5000 }));
  goalEvents.on("reached", tell);
  historyEvents.on("history", settleChallenges);
  void syncIfStale();
  initUpdater();
  initGoals();
  initCollections();
  initCollecting();
  initPools();
  initMatches();
  initOverlay();
  initObsFeed();
  if (store.prefs.obs?.serve) void startOverlay();
  initObsControl();
  initLivePlays();
  initFollow();
  initSongSelect();
  heart.init();
  presence.init();
  void startConsent()
    .catch((e) => console.warn("[consent]", asApiError(e).message))
    .finally(() => void showWhatsNew(!!st?.scannedAt));
}

/** After an update: what changed since the version osu!mate last ran (after the start ping's notice). */
async function showWhatsNew(known: boolean): Promise<void> {
  if (!isTauri) return;
  const version = await getVersion().catch(() => null);
  if (version) openChangelog(newSinceLastRun(version, known), true);
}

/** Plays as they happen: with osu!mate behind the game, its score page is waiting when you come back;
 * in front, a toast offers it. The companion window comes up when it was on last time. */
function initLivePlays(): void {
  if (!isTauri) return;
  void onLivePlay((p) => {
    const show = () => go({ name: "score", id: p.id });
    // playing along with osu!: a pass goes from the visualizer to its score (once a full combo has
    // had its moment there)
    if (follow.connected && p.md5 === follow.current) {
      window.setTimeout(() => {
        closeFullscreen();
        followOpened = false;
        show();
        afterPlay = { md5: p.md5 ?? "", route: { name: "score", id: p.id } };
      }, finaleLeft());
      return;
    }
    if (store.prefs.scoreAuto && !document.hasFocus()) return show();
    const what = [p.title ?? t("A play"), p.version ? `[${p.version}]` : "", playMods(p)].filter(Boolean).join(" ");
    toast(t("{what}: {acc}", { what, acc: pct(p.accuracy) }), { timeout: 9000, action: { label: t("Show"), run: show } });
  });
  // lazer imported or saved a beatmap (through osu!mate or not): the library catches up once it's
  // quiet; while an import or a scan runs, later (an import updates the library when it's done)
  let mapsTimer = 0;
  const lazerMaps = (): void => {
    clearTimeout(mapsTimer);
    mapsTimer = window.setTimeout(async () => {
      const st = await refreshStatus().catch(() => null);
      if (isImporting() || isScanning() || st?.scanning) return lazerMaps();
      void maybeAutoRescan();
    }, MAPS_QUIET);
  };
  void listen("lazer-maps", lazerMaps);
  // from the companion window: a play to show, or it was closed
  void listen<string>("show-score", (e) => go({ name: "score", id: e.payload }));
  void listen("companion-closed", () => setPrefs({ companion: false }));
  initCompanion();
}

/** Follow osu! (prefs followOsu): runs in the background; a map started in osu! opens the visualizer,
 * and leaving the map (or osu!) closes it again when it was the one that opened it. Leaving a map
 * you failed on (and didn't pass after) opens your tries at it, with the fail to practise. */
function initFollow(): void {
  const apply = () => (store.prefs.followOsu ? follow.start() : follow.stop());
  apply();
  events.on("prefs", (p) => "followOsu" in p && apply());
  follow.bus.on("play", () => {
    if (visit && visit.md5 !== follow.current) visit = null;
    if (fullscreenOpen()) return;
    openFullscreen("visual");
    followOpened = fullscreenOpen();
  });
  follow.bus.on("attempt", (a) => {
    if (!visit || visit.md5 !== a.md5) visit = { md5: a.md5, tries: [] };
    visit.tries.push(a);
    if (active instanceof TriesView) active.add(a);
    if (active instanceof ScoreView) active.add(a);
  });
  follow.bus.on("leave", (md5) => {
    if (followOpened && fullscreenOpen()) closeFullscreen();
    followOpened = false;
    // the last try is kept a moment after osu! has left the map
    window.setTimeout(() => {
      const v = visit;
      visit = null;
      if (!v || !md5 || v.md5 !== md5 || v.tries.some((a) => a.outcome === "pass")) return;
      const fail = [...v.tries].reverse().find((a) => a.outcome === "fail");
      if (!fail) return;
      go({ name: "tries", md5, at: fail.id });
      afterPlay = { md5, route: { name: "tries", md5, at: fail.id } };
    }, LAST_TRY_WAIT);
  });
}

/** Song select on the second screen (prefs followSelect): the map picked in osu!'s song select
 * opens on its page in osu!mate, its chart open, at osu!'s mods (the rate follows on its own, lib/tosu-follow).
 * Only from the library, home or a map's page, so it never pulls you out of anything else; going
 * from one map to the next replaces the page instead of piling up history. */
function initSongSelect(): void {
  let timer = 0;
  /** the map and mods shown last (or passed over: on another page), and the ones waited on */
  let shown = "";
  let waiting = "";
  const show = async (now: TosuNow): Promise<void> => {
    shown = `${now.md5}|${now.play.modList.join("")}`;
    const id = await api.mapByMd5(now.md5).catch(() => null);
    const snap = store.snap;
    const map = id && snap ? snap.maps.find((m) => m.id === id) : undefined;
    if (!map || !snap || follow.current !== now.md5) return;
    pickPpMods(map.mode, now.play.modList);
    const here = current();
    // the score or tries page a play opened gives way once another song is picked
    const played = afterPlay && sameRoute(here, afterPlay.route) ? afterPlay : null;
    if (fullscreenOpen() || !(SELECT_FROM.has(here.name) || (played && played.md5 !== now.md5))) return;
    if (played) afterPlay = null;
    go({ name: "set", id: snap.sets[map.set].id, map: map.id }, { replace: here.name === "set" });
  };
  follow.bus.on("tosu", (now) => {
    if (!store.prefs.followSelect || (now.state !== STATE.selectPlay && now.state !== STATE.selectEdit) || !now.md5) return;
    const key = `${now.md5}|${now.play.modList.join("")}`;
    if (key === shown || key === waiting) return;
    // scrolling through song select: only the map it stops on (tosu says it again every 150 ms)
    waiting = key;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      waiting = "";
      void show(now);
    }, SELECT_SETTLE);
  });
  follow.bus.on("leave", () => (shown = waiting = ""));
}
/** the pages song select may replace (initSongSelect) */
const SELECT_FROM = new Set<Route["name"]>(["home", "library", "set", "collection"]);
/** ms osu!'s song select has to rest on a map before osu!mate shows it */
const SELECT_SETTLE = 350;

/** the score or tries page a play in osu! opened, and that play's map: song select may leave it
 * for another song (initSongSelect) */
let afterPlay: { md5: string; route: Route } | null = null;
const sameRoute = (a: Route, b: Route): boolean => JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort());

/** the visualizer is open because a map started in osu! (initFollow) */
let followOpened = false;
/** the tries at the map osu! is on, since it was started (initFollow) */
let visit: { md5: string; tries: Attempt[] } | null = null;
/** ms the tries page waits after leaving a map for its last try to be kept */
const LAST_TRY_WAIT = 900;

void boot().catch((e) => {
  console.error("[startup] osu!mate failed to finish starting", e);
  try {
    toast(asApiError(e).message, { kind: "danger", timeout: 12_000 });
  } catch (toastError) {
    console.error("[startup] couldn't show startup error", toastError);
  }
});
