/* frame.ts: what's always there: the bar at the top with the window's buttons, the menu that covers everything
 * when it's open, the place for the page, and the player. */
import { isMac } from "../lib/api";
import { t } from "../lib/i18n";
import type { Route } from "../lib/router";
import { icon, type IconName } from "../ui/icons";
import { launchHtml } from "../ui/osu-launch";
import { softArtByHand } from "../ui/soft-art";

/** Two hit circles that share a part, as in the app's icon. */
const MARK = `<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><circle class="mark-mate" cx="15.5" cy="12" r="7"/><circle cx="8.5" cy="12" r="7"/><path d="M12 5.94a7 7 0 0 1 0 12.12a7 7 0 0 1 0-12.12z"/></svg>`;

/** The menu's entries: pages, and the one that opens a window. */
export type Place = Extract<Route["name"], "library" | "training" | "insights" | "friends" | "history" | "skills" | "browse" | "pp-farm" | "pools" | "care" | "settings">;
const PLACES: [Place | "import", IconName, string][] = [
  ["library", "library", t("Library")],
  ["training", "metronome", t("Training")],
  ["insights", "trend", t("Insights")],
  ["friends", "user", t("Friends")],
  ["history", "clock", t("History")],
  ["skills", "radar", t("Skills")],
  ["browse", "compass", t("Browse")],
  ["pp-farm", "star", t("PP maps")],
  ["pools", "flag", t("Tournament")],
  ["care", "drive", t("Library care")],
  ["import", "download", t("Add beatmaps")],
  ["settings", "settings", t("Settings")],
];

/** `data-text` rolls in from below when the pointer comes (navigation.css) */
const place = ([id, picture, name]: (typeof PLACES)[number]): string =>
  `<button class="nav-item" type="button" data-nav="${id}">${icon(picture)}<span class="nav-label"><span class="nav-roll" data-text="${name}">${name}</span></span></button>`;

const windowButton = (what: string, name: string, picture: string): string => `<button class="win-btn win-${what}" type="button" data-win="${what}" aria-label="${name}">${picture}</button>`;

const HTML = `
  <button class="drawer-backdrop" type="button" tabindex="-1" aria-label="${t("Close menu")}" hidden></button>
  <aside class="sidebar" id="app-drawer" role="dialog" aria-modal="true" aria-label="${t("Navigation")}" aria-hidden="true" inert>
    <div class="drawer-art" aria-hidden="true"></div>
    <header class="side-head">
      <div class="drawer-heading">${t("Explore osu!mate")}</div>
      <button class="icon-btn side-refresh" type="button" aria-label="${t("Update library")}">${icon("refresh")}</button>
    </header>
    <div class="side-search"><label class="search"></label></div>
    <nav class="nav">${PLACES.map(place).join("")}</nav>
    <section class="cols" hidden></section>
    <footer class="side-foot">
      ${launchHtml()}
      <button class="side-update" type="button" hidden>
        <i class="side-update-bar"></i>${icon("download", "side-update-ic")}
        <span class="side-update-text"><b></b><small></small></span>
      </button>
      <button class="profile profile-open" type="button" aria-label="${t("Open profile")}" data-tip="${t("Open profile")}">
        <span class="avatar"><span></span><img alt="" hidden></span>
        <span class="profile-text"><b class="profile-name"></b><small class="profile-sub num"></small></span>
        <span class="profile-open-arrow" aria-hidden="true">${icon("chevron-right")}</span>
      </button>
    </footer>
  </aside>
  <div class="main">
    <div class="topbar" data-tauri-drag-region>
      <button class="app-brand" type="button" aria-label="${t("Home")}">${MARK}<span>osu!mate</span></button>
      <div class="topbar-end">
        <button class="menu-trigger" type="button" aria-expanded="false" aria-controls="app-drawer" aria-label="${t("Open menu")}"><b></b><b></b><b></b></button>
        ${isMac ? "" : `<div class="win-controls">
          ${windowButton("min", t("Minimise"), icon("win-min"))}
          ${windowButton("max", t("Maximise"), icon("win-max", "ic-max") + icon("win-restore", "ic-restore"))}
          ${windowButton("close", t("Close"), icon("win-close"))}
        </div>`}
      </div>
    </div>
    <main class="content"></main>
    <footer class="player-bar"></footer>
  </div>`;

export const app = document.getElementById("app")!;
export const part = <T extends HTMLElement = HTMLElement>(selector: string): T => app.querySelector<T>(selector)!;

/** It's shown before anything is asked of osu! or the library: if that takes long or fails, there's a window
 * to say so in, not a black one. */
function buildFrame(): void {
  const { classList } = document.documentElement;
  classList.toggle("mac", isMac);
  // no live blurs there (soft-art.ts)
  classList.toggle("linux", softArtByHand);
  app.className = "app";
  app.innerHTML = HTML;
  document.body.classList.add("ready");
}
buildFrame();
