/* playing.ts: osu!mate goes along while one plays osu!: the visualizer opens with a map, the score comes after it,
 * the tries after a fail, and song select shows its map here. */
import { listen } from "@tauri-apps/api/event";
import { api, isTauri, onLivePlay } from "../lib/api";
import type { Attempt } from "../lib/attempts";
import { pct } from "../lib/format";
import { t } from "../lib/i18n";
import { playMods } from "../lib/live";
import { current, go, type Route } from "../lib/router";
import { events, setPrefs, store } from "../lib/store";
import { STATE, type TosuNow } from "../lib/tosu";
import { follow } from "../lib/tosu-follow";
import type { LivePlay } from "../lib/types";
import { toast } from "../ui/controls";
import { closeFullscreen, finaleLeft, fullscreenOpen, openFullscreen } from "../views/fullscreen";
import { pickPpMods } from "../views/set/pp";
import { ScoreView } from "../views/play/score";
import { TriesView } from "../views/play/tries";
import { activePage } from "./pages";

/** Song select may take these pages somewhere else, and no others. */
const MAY_LEAVE: readonly Route["name"][] = ["home", "library", "set", "collection"];
/** ms song select has to stay on a map */
const RESTS = 350;
/** ms until the last try is kept, after a map was left */
const LAST_TRY = 900;

/** the fullscreen was opened by a map that started */
let openedIt = false;
/** the page that came after a play, and the play's map: song select may leave it once it's on another map */
let after: { md5: string; route: Route } | null = null;
const isOpen = (route: Route): boolean => JSON.stringify(route) === JSON.stringify(current());

function goAfter(md5: string, route: Route): void {
  go(route);
  after = { md5, route };
}

function played(play: LivePlay): void {
  const route: Route = { name: "score", id: play.id };
  // the visualizer makes room for the score, but a full combo has its moment there first
  if (follow.connected && play.md5 === follow.current) {
    setTimeout(() => {
      closeFullscreen();
      openedIt = false;
      goAfter(play.md5 ?? "", route);
    }, finaleLeft());
    return;
  }
  // behind osu! it can go there at once
  if (store.prefs.scoreAuto && !document.hasFocus()) return go(route);
  const what = [play.title ?? t("A play"), play.version && `[${play.version}]`, playMods(play)].filter(Boolean).join(" ");
  toast(t("{what}: {acc}", { what, acc: pct(play.accuracy) }), { timeout: 9000, action: { label: t("Show"), run: () => go(route) } });
}

// ── a map, from its start until it's left ──

/** the tries at the map osu! is on */
let visit: { md5: string; tries: Attempt[] } | null = null;

function started(): void {
  if (visit?.md5 !== follow.current) visit = null;
  if (fullscreenOpen()) return;
  openFullscreen("visual");
  openedIt = fullscreenOpen();
}

function tried(attempt: Attempt): void {
  if (visit?.md5 !== attempt.md5) visit = { md5: attempt.md5, tries: [] };
  visit.tries.push(attempt);
  const page = activePage();
  if (page instanceof TriesView || page instanceof ScoreView) page.add(attempt);
}

function left(md5: string | null): void {
  if (openedIt && fullscreenOpen()) closeFullscreen();
  openedIt = false;
  setTimeout(() => {
    const was = visit;
    visit = null;
    if (!md5 || was?.md5 !== md5 || was.tries.some(({ outcome }) => outcome === "pass")) return;
    // the fail is there to be practised
    const fail = was.tries.findLast(({ outcome }) => outcome === "fail");
    if (fail) goAfter(md5, { name: "tries", md5, at: fail.id });
  }, LAST_TRY);
}

// ── song select ──

class SongSelect {
  private timer = 0;
  /** the map and mods it's about to show, or has shown */
  private last = "";

  hear(now: TosuNow): void {
    const here = now.state === STATE.selectPlay || now.state === STATE.selectEdit;
    if (!store.prefs.followSelect || !here || !now.md5) return;
    const chosen = `${now.md5} ${now.play.modList.join("")}`;
    // it's said over and over, several times a second
    if (chosen === this.last) return;
    this.last = chosen;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.show(now), RESTS);
  }
  forget(): void {
    this.last = "";
  }

  private async show({ md5, play }: TosuNow): Promise<void> {
    const id = await api.mapByMd5(md5).catch(() => null);
    const map = id ? store.snap?.maps.find((one) => one.id === id) : undefined;
    if (!map || follow.current !== md5) return;
    pickPpMods(map.mode, play.modList);
    const done = after && isOpen(after.route) ? after : null;
    if (fullscreenOpen() || !(MAY_LEAVE.includes(current().name) || (done && done.md5 !== md5))) return;
    if (done) after = null;
    // from map to map, there's no page after page to go back through
    go({ name: "set", id: store.snap!.sets[map.set].id, map: map.id }, { replace: current().name === "set" });
  }
}

export function startPlaying(): void {
  const obey = (): void => (store.prefs.followOsu ? follow.start() : follow.stop());
  obey();
  events.on("prefs", (changed) => "followOsu" in changed && obey());
  follow.bus.on("play", started);
  follow.bus.on("attempt", tried);
  follow.bus.on("leave", left);
  const select = new SongSelect();
  follow.bus.on("tosu", (now) => select.hear(now));
  follow.bus.on("leave", () => select.forget());
  if (!isTauri) return;
  void onLivePlay(played);
  // from the companion window
  void listen<string>("show-score", ({ payload: id }) => go({ name: "score", id }));
  void listen("companion-closed", () => setPrefs({ companion: false }));
}
