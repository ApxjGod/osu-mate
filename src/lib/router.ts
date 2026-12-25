/* router.ts — in-memory navigation with back/forward (mouse buttons 4/5, Alt+←/→). */
import { Emitter } from "./store";

/** Settings' categories (views/settings) */
export type SettingsSection = "osu" | "library" | "collections" | "appearance" | "listening" | "play" | "companion" | "connect" | "stream" | "about";

export type Route =
  | { name: "home" }
  | { name: "profile" }
  | { name: "library" }
  | { name: "history" }
  | { name: "skills"; mode?: "mania" | "standard" }
  | { name: "training"; tab?: "today" | "later" | "courses" | "fun" }
  | { name: "insights" }
  | { name: "friends" }
  | { name: "browse" }
  | { name: "pp-farm" }
  | { name: "care" }
  /** id: one pool (else the list), on a tab; match: one of its matches */
  | { name: "pools"; id?: string; tab?: "slots" | "matches" | "players" | "scout"; match?: string }
  /** similar: open the difficulty's similar maps */
  | { name: "set"; id: string; map?: string; similar?: boolean }
  /** a beatmap set found online, opened in the Library-style detail view */
  | { name: "online-set"; set: import("./types").FoundSet; map?: number }
  | { name: "collection"; id: string }
  /** a play that just happened (its replay file in lazer's files) */
  | { name: "score"; id: string }
  /** your tries at a difficulty (views/tries), `at`: the one in focus */
  | { name: "tries"; md5: string; at?: number }
  /** section: the category to open (else the one open last) */
  | { name: "settings"; section?: SettingsSection }
  | { name: "welcome" };

const stack: Route[] = [{ name: "home" }];
let pos = 0;

/** How the page on screen was reached: another section, deeper into one, or back out (its transition). */
export type Travel = "section" | "in" | "out";
let travel: Travel = "section";
export const lastTravel = (): Travel => travel;

export const router = new Emitter<{ change: Route }>();

export const current = (): Route => stack[pos];

/** The section the current page was reached from (sidebar highlighting). */
export const sectionRoot = (): Route => stack[0];

export const canGoBack = (): boolean => pos > 0;

function same(a: Route, b: Route): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function go(route: Route, opts: { replace?: boolean } = {}): void {
  if (same(route, stack[pos])) return;
  travel = opts.replace ? "section" : "in";
  if (opts.replace) {
    stack[pos] = route;
  } else {
    stack.splice(pos + 1);
    stack.push(route);
    if (stack.length > 100) stack.shift();
    pos = stack.length - 1;
  }
  router.emit("change", route);
}

/** Top-level sections reset the history so "back" never leads somewhere unexpected. */
export function goSection(route: Route): void {
  stack.splice(0, stack.length, route);
  pos = 0;
  travel = "section";
  router.emit("change", route);
}

export function back(): void {
  if (pos === 0) return;
  pos--;
  travel = "out";
  router.emit("change", stack[pos]);
}

export function forward(): void {
  if (pos >= stack.length - 1) return;
  pos++;
  travel = "in";
  router.emit("change", stack[pos]);
}

export function initRouterInput(): void {
  window.addEventListener("mouseup", (e) => {
    if (e.button === 3) {
      e.preventDefault();
      back();
    } else if (e.button === 4) {
      e.preventDefault();
      forward();
    }
  });
  window.addEventListener("keydown", (e) => {
    if (!e.altKey) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      back();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      forward();
    }
  });
}
