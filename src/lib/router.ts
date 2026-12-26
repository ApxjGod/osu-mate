/* router.ts: which page is open, and the way back from it. */
import { Emitter } from "./emitter";
import type { FoundSet } from "./types";

export type SettingsSection = "osu" | "library" | "collections" | "appearance" | "listening" | "play" | "companion" | "connect" | "stream" | "about";

/** The pages that are only themselves. */
type Plain = "home" | "profile" | "library" | "history" | "insights" | "friends" | "browse" | "pp-farm" | "care" | "welcome";

export type Route =
  | { name: Plain }
  | { name: "skills"; mode?: "mania" | "standard" }
  | { name: "training"; tab?: "today" | "later" | "courses" | "fun" }
  /** all pools; or one of them, on one of its tabs, there with one match open */
  | { name: "pools"; id?: string; tab?: "slots" | "matches" | "players" | "scout"; match?: string }
  | { name: "collection"; id: string }
  /** a set of the library, at one difficulty, with the maps like it */
  | { name: "set"; id: string; map?: string; similar?: boolean }
  /** a set that's only on the web */
  | { name: "online-set"; set: FoundSet; map?: number }
  /** a play, by its replay file */
  | { name: "score"; id: string }
  /** all tries at a difficulty, from the one that began `at` */
  | { name: "tries"; md5: string; at?: number }
  /** without a section it's the one that was open last */
  | { name: "settings"; section?: SettingsSection };

/** How one got to the page: somewhere else entirely, further in, or back out. The page comes in accordingly. */
export type Travel = "section" | "in" | "out";

/** nobody goes back further than this */
const REMEMBERED = 100;

let path: Route[] = [{ name: "home" }];
let at = 0;
let way: Travel = "section";

export const router = new Emitter<{ change: Route }>();
export const current = (): Route => path[at];
/** The page the way here began on. */
export const sectionRoot = (): Route => path[0];
export const lastTravel = (): Travel => way;
export const canGoBack = (): boolean => at > 0;

function arrive(how: Travel): void {
  way = how;
  router.emit("change", current());
}

/** Opens a page; with `replace` in the place of this one, so back leads past it. */
export function go(route: Route, { replace = false } = {}): void {
  if (JSON.stringify(route) === JSON.stringify(current())) return;
  path = [...path.slice(0, replace ? at : at + 1), route, ...(replace ? path.slice(at + 1) : [])].slice(-REMEMBERED);
  if (!replace) at = path.length - 1;
  arrive(replace ? "section" : "in");
}

/** Opens a page from the menu. The way back begins there. */
export function goSection(route: Route): void {
  path = [route];
  at = 0;
  arrive("section");
}

function step(by: 1 | -1): void {
  if (!path[at + by]) return;
  at += by;
  arrive(by > 0 ? "in" : "out");
}
export const back = (): void => step(-1);
export const forward = (): void => step(1);

/** The mouse's side buttons, and Alt with the arrows. */
export function initRouterInput(): void {
  const steps: Record<string, () => void> = { 3: back, 4: forward, ArrowLeft: back, ArrowRight: forward };
  const take = (event: Event, key: string | number): void => {
    if (!steps[key]) return;
    event.preventDefault();
    steps[key]();
  };
  window.addEventListener("mouseup", (event) => take(event, event.button));
  window.addEventListener("keydown", (event) => event.altKey && take(event, event.key));
}
