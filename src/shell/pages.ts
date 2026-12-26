/* pages.ts: which page is on the screen. Most are kept once they were opened, so they come back as they were left;
 * pages about one thing (a set, a score) are made anew each time. */
import { collectionEvents, collectionMaps, isSmart, ownCollection, smartFilter } from "../lib/collections";
import { Emitter } from "../lib/emitter";
import { num } from "../lib/format";
import { t } from "../lib/i18n";
import { current, goSection, lastTravel, router, type Route } from "../lib/router";
import { events, store } from "../lib/store";
import { closeMenus } from "../ui/controls";
import { beginPage, endPage, followScroll, still, UNDER_SHEET, UNDER_WIPE, wipePage } from "../ui/motion";
import { BrowseView } from "../views/browse";
import { CareView } from "../views/care";
import { collectionMenu } from "../views/collection-menu";
import { FriendsView } from "../views/friends";
import { HistoryView } from "../views/history";
import { HomeView } from "../views/home";
import { InsightsView } from "../views/insights";
import { LibraryView } from "../views/library";
import { MatchView } from "../views/pools/match";
import { OnlineSetView } from "../views/set/online";
import { PoolsView } from "../views/pools";
import { PpFarmView } from "../views/pp-farm";
import { ProfileView } from "../views/profile";
import { ScoreView } from "../views/play/score";
import { SetView } from "../views/set";
import { SettingsView } from "../views/settings";
import { SkillsView } from "../views/skills";
import { TrainingView } from "../views/training";
import { TriesView } from "../views/play/tries";
import { WelcomeView } from "../views/welcome";
import { part } from "./frame";

export interface View {
  el: HTMLElement;
  destroy(): void;
  shown?(): void;
  hidden?(): void;
}

export const pageEvents = new Emitter<{
  /** another page is about to come */
  leaving: void;
  opened: Route;
  /** what the library or collection on the screen is searched for */
  query: string;
}>();

const content = part(".content");
const kept = new Map<string, View>();
let active: View | null = null;
export const activePage = (): View | null => active;

function keep<T extends View>(name: string, make: () => T): T {
  const known = kept.get(name) as T | undefined;
  const view = known ?? make();
  kept.set(name, view);
  return view;
}

const said = (query: string): void => pageEvents.emit("query", query);

export const libraryPage = (): LibraryView =>
  keep("library", () => new LibraryView({
    title: t("Library"),
    persistent: true,
    emptyHint: t("You can import what's in osu!lazer in Settings."),
    onQuery: said,
    onSmartSaved: (id) => goSection({ name: "collection", id }),
  }));

const collectionKey = (id: string): string => `collection ${id}`;
const ofLazer = (id: string) => store.snap?.collections.find((collection) => collection.id === id);

/** One of osu!mate's own collections, or one of lazer's, which can only be looked at and copied. */
function collectionPage(id: string): LibraryView {
  const own = !!ownCollection(id);
  if (!own && !ofLazer(id)) return libraryPage();
  const now = () => (own ? ownCollection(id) : ofLazer(id));
  const copied = (copy: string): void => goSection({ name: "collection", id: copy });
  const hint = !own
    ? t("Only osu!lazer can add maps to this collection.")
    : isSmart(ownCollection(id))
      ? t("Your library has nothing for this search at the moment.")
      : t("You can drag sets into it, or right-click a beatmap and choose Add to collection.");
  return keep(collectionKey(id), () => new LibraryView({
    title: () => now()?.name ?? t("Collection"),
    restrict: () => {
      const mine = ownCollection(id);
      return mine ? collectionMaps(mine) : new Set(ofLazer(id)?.maps);
    },
    subtitle: () => {
      const missing = now()?.missing;
      return missing ? t("{n} not in your library", { n: num(missing) }) : "";
    },
    emptyHint: hint,
    onQuery: said,
    menu: (at) => collectionMenu(at, id, own ? { copied, editSearch, deleted: () => goSection({ name: "library" }) } : { copied }),
    ...(own ? { collection: id } : {}),
  }));
}

/** Puts a smart collection's search into the library's filters, to change it there. */
export function editSearch(id: string): void {
  const collection = ownCollection(id);
  if (!collection) return;
  goSection({ name: "library" });
  libraryPage().editSmart(id, collection.name, smartFilter(collection));
}

/** Pages of collections that are gone go too. */
function dropCollections(): void {
  for (const [key, view] of kept) {
    const id = key.startsWith("collection ") && key.slice(collectionKey("").length);
    if (!id || ownCollection(id) || ofLazer(id)) continue;
    if (active === view) goSection({ name: "library" });
    view.destroy();
    kept.delete(key);
  }
}
collectionEvents.on("collections", () => {
  dropCollections();
  for (const [key, view] of kept) if (view instanceof LibraryView && ownCollection(key.slice(collectionKey("").length))) view.refresh();
});
events.on("library", dropCollections);

type Makers = { [Name in Route["name"]]: (route: Extract<Route, { name: Name }>) => View };
const PAGES: Makers = {
  home: () => (store.snap ? keep("home", () => new HomeView()) : new WelcomeView()),
  welcome: () => new WelcomeView(),
  profile: () => keep("profile", () => new ProfileView()),
  library: libraryPage,
  collection: ({ id }) => collectionPage(id),
  history: () => keep("history", () => new HistoryView()),
  insights: () => keep("insights", () => new InsightsView()),
  friends: () => keep("friends", () => new FriendsView()),
  browse: () => keep("browse", () => new BrowseView()),
  "pp-farm": () => keep("pp-farm", () => new PpFarmView()),
  care: () => keep("care", () => new CareView()),
  skills({ mode }) {
    const view = keep("skills", () => new SkillsView());
    if (mode) view.showMode(mode);
    return view;
  },
  training({ tab }) {
    const view = keep("training", () => new TrainingView());
    if (tab) view.open(tab);
    return view;
  },
  pools: ({ match, id, tab }) => (match ? new MatchView(match) : new PoolsView(id, tab)),
  set: ({ id, map, similar }) => new SetView(id, map, similar),
  "online-set": ({ set, map }) => new OnlineSetView(set, map),
  score: ({ id }) => new ScoreView(id),
  tries: ({ md5, at }) => new TriesView(md5, at),
  settings: ({ section }) => new SettingsView(section),
};
const isKept = (view: View): boolean => [...kept.values()].includes(view);

/** ms a page has to come in. What a list draws later, while it's scrolled, doesn't come in again. */
const ENTRANCE = 1800;
let entrance = 0;
let endLeaving: (() => void) | null = null;

/** The page that was left stays a moment, untouchable, while the new one covers it. */
function leave(view: View, scrolled: number, next: HTMLElement): void {
  const { el } = view;
  const stays = isKept(view);
  // one that isn't kept has ended already: this is only its picture
  if (!stays) content.append(el);
  el.hidden = false;
  el.inert = true;
  el.classList.remove("view-enter");
  el.classList.add("view-leave");
  el.scrollTop = scrolled;
  endLeaving = wipePage(content, el, next, lastTravel() === "out", () => {
    endLeaving = null;
    if (!stays) return el.remove();
    el.inert = false;
    el.classList.remove("view-leave");
    el.hidden = active !== view;
  });
}

function open(route: Route): void {
  endLeaving?.();
  endPage();
  // nobody sees the change under the menu
  const covered = document.body.classList.contains("drawer-open");
  const last = active;
  const scrolled = last?.el.scrollTop ?? 0;
  closeMenus(true);
  pageEvents.emit("leaving", undefined);
  last?.hidden?.();
  if (last && !isKept(last)) last.destroy();

  const view = (PAGES[route.name] as (route: Route) => View)(route);
  active = view;
  for (const other of kept.values()) other.el.hidden = other !== view;
  view.el.hidden = false;
  if (view.el.parentElement !== content) content.append(view.el);

  const wiped = !!last && last !== view && !covered && !still();
  if (wiped) leave(last, scrolled, view.el);
  view.el.classList.remove("view-enter");
  void view.el.offsetWidth;
  view.el.classList.add("view-enter");
  clearTimeout(entrance);
  entrance = window.setTimeout(() => view.el.classList.remove("view-enter"), ENTRANCE);
  view.shown?.();
  beginPage(view.el, covered ? UNDER_SHEET : wiped ? UNDER_WIPE : 60);
  document.body.dataset.view = route.name;
  pageEvents.emit("opened", route);
  said(searchedPage()?.query ?? "");
}
export const showCurrent = (): void => open(current());

/** The library or collection on the screen. */
export function searchedPage(): LibraryView | null {
  return ["library", "collection"].includes(current().name) && active instanceof LibraryView ? active : null;
}

export function startPages(): void {
  followScroll(content);
  router.on("change", open);
}
