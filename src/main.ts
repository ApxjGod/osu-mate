/* main.ts: osu!mate starts. */
import "./styles";
// the last errors, for "Report a problem": before anything can go wrong
import { initReport } from "./lib/problem";

import { getVersion } from "@tauri-apps/api/app";
import { api, asApiError, isTauri } from "./lib/api";
import { newSinceLastRun } from "./lib/changelog";
import { initCoach } from "./lib/coach";
import { initCollecting } from "./lib/collecting";
import { initCollections } from "./lib/collections";
import { initCompanion } from "./lib/companion-feed";
import { startConsent } from "./lib/consent";
import { presence } from "./lib/discord";
import { goalEvents, initGoals } from "./lib/goals-store";
import { heart } from "./lib/heart";
import { historyEvents, initHistory, syncIfStale } from "./lib/history";
import { adoptLang } from "./lib/i18n";
import { kept, loadKept } from "./lib/kept";
import { matchList } from "./lib/matches";
import { initPad } from "./lib/pad";
import { poolList } from "./lib/pools";
import { initReach, tell } from "./lib/reach";
import { goSection, initRouterInput } from "./lib/router";
import { events, loadPrefs, refreshStatus, reloadLibrary, store } from "./lib/store";
import { syncTwitch } from "./lib/twitch";
import { initUpdater } from "./lib/updater";
import { app, part } from "./shell/frame";
import { catchUp, chooseMode, startLibrary } from "./shell/library";
import { drawCollections, drawProfile, startNavigation } from "./shell/navigation";
import { showCurrent, startPages } from "./shell/pages";
import { startPlaying } from "./shell/playing";
import { startWindow } from "./shell/window";
import { initControls, toast } from "./ui/controls";
import { injectIconSprite } from "./ui/icons";
import { initMineChips } from "./ui/mine-chip";
import { renderLaunch } from "./ui/osu-launch";
import { applyAppearance } from "./ui/theme";
import { openChangelog } from "./views/changelog";
import { initCollectionDock } from "./views/collection-dock";
import { settleChallenges } from "./views/friends";
import { openFullscreen } from "./views/fullscreen";
import { initObsFeed } from "./views/stream/feed";
import { initObsControl } from "./views/stream/obs";
import { initScoreboard } from "./views/stream/scoreboard";
import { initOverlay, startOverlay } from "./views/stream/server";
import { mountPlayerBar } from "./views/player-bar";
import { startTour } from "./views/tour";

/** Everything that runs beside the pages. */
function startServices(): void {
  initHistory();
  initMineChips();
  initCoach();
  initReach();
  initPad();
  syncTwitch();
  events.on("prefs", syncTwitch);
  goalEvents.on("reached", tell);
  historyEvents.on("history", settleChallenges);
  void syncIfStale();
  initUpdater();
  initGoals();
  initCollections();
  initCollecting();
  poolList.init();
  matchList.init();
  initScoreboard();
  initOverlay();
  initObsFeed();
  if (store.prefs.obs?.serve) void startOverlay();
  initObsControl();
  if (isTauri) initCompanion();
  startPlaying();
  heart.init();
  presence.init();
}

/** Nothing is known yet: osu!mate says hello, and shows around once the library is there. */
function welcome(): void {
  drawCollections();
  goSection({ name: "welcome" });
  const off = events.on("library", () => {
    off();
    chooseMode();
    if (!kept("tour")) setTimeout(() => !document.querySelector(".modal-backdrop") && startTour(), 1200);
  });
}

/** After an update, what's new; but first the question about going online, if it's still open. */
async function greet(known: boolean): Promise<void> {
  await startConsent().catch((error) => console.warn("[consent]", asApiError(error).message));
  const version = isTauri && (await getVersion().catch(() => null));
  if (version) openChangelog(newSinceLastRun(version, known), true);
}

async function start(): Promise<void> {
  initReport();
  injectIconSprite();
  initControls();
  initRouterInput();
  mountPlayerBar(part(".player-bar"), { onFullscreen: () => openFullscreen() });
  startPages();
  startNavigation();
  startWindow();
  startLibrary();
  initCollectionDock();

  await api.getSettings().then(loadPrefs).catch((error) => console.warn("[settings]", asApiError(error).message));
  await loadKept();
  // the window began in the language it had last time; if the settings say another one, it begins again
  if (adoptLang(store.prefs.lang)) return;
  applyAppearance();
  renderLaunch(app);
  drawProfile();

  const status = await refreshStatus().catch((error) => void toast(asApiError(error).message, { kind: "danger" }));
  if (status?.scannedAt) {
    await reloadLibrary();
    // before the first page: it begins with that mode
    chooseMode();
    showCurrent();
    if (status.changed) void catchUp();
  } else {
    welcome();
  }
  startServices();
  void greet(!!status?.scannedAt);
}

start().catch((error) => {
  console.error("[start]", error);
  toast(asApiError(error).message, { kind: "danger", timeout: 12_000 });
});
