/* scoreboard.ts: a match on stream. One is chosen on its page; here is what src-tauri/overlay/overlay.html shows
 * of it, told anew whenever something about it changes. Its room at osu! is watched meanwhile. */
import { invoke } from "@tauri-apps/api/core";
import { asApiError, osuCoverUrl } from "../../lib/api";
import { bpm, duration, esc, fixed, srColor, srInk } from "../../lib/format";
import { t } from "../../lib/i18n";
import { matchById, matchList, type Match, type MatchState, type Side, slotOfBeatmap, watchMatch } from "../../lib/matches";
import { kindInfo, kindOfSlot, modText, poolById, poolList, type Pool, poolSlot, rateOf, slotChart, slotCodes } from "../../lib/pools";
import { events } from "../../lib/store";
import { openDialog, toast } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { chartStars } from "../pools/fit";
import { sideName, stateIn } from "../pools/words";
import { overlayEvents, overlayPort, startOverlay, stopOverlay } from "./server";

const KEY = "osu-mate.onStream";
let shown: string | null = null;
let unwatch: (() => void) | null = null;
/** what the page was told last */
let told = "";

/** The match that's on stream. */
export const onStream = (): string | null => shown;
export function setOnStream(match: string | null): void {
  shown = match;
  try {
    if (match) localStorage.setItem(KEY, match);
    else localStorage.removeItem(KEY);
  } catch {
    // it's forgotten with the window, then
  }
  overlayEvents.emit("change", undefined);
}

export function initScoreboard(): void {
  try {
    shown = localStorage.getItem(KEY);
  } catch {
    // none, then
  }
  overlayEvents.on("change", () => {
    unwatch?.();
    unwatch = shown && overlayPort() ? watchMatch(shown) : null;
    if (!overlayPort()) told = "";
    void tell();
  });
  matchList.bus.on("changed", () => void tell());
  poolList.bus.on("changed", () => void tell());
  events.on("library", () => void tell());
}

async function tell(): Promise<void> {
  if (!overlayPort()) return;
  const [state, art] = scoreboard();
  const text = JSON.stringify(state);
  if (text === told) return;
  told = text;
  await invoke("overlay_state", { state, art }).catch((error) => console.warn("[scoreboard]", asApiError(error).message));
}

// ── what's on it ──

interface Board {
  pool: string;
  bestOf: string;
  firstTo: number;
  red: Team;
  blue: Team;
  /** whose pick is next */
  turn: Side | null;
  map: Shown | null;
  slots: Slot[];
}
interface Team {
  name: string;
  /** the players, where the team is called something else */
  players: string;
  points: number;
  won: boolean;
  /** what's said under its points: "Match point" */
  note: string;
}
interface Shown {
  slot: string;
  color: string;
  label: string;
  playing: boolean;
  title: string;
  about: string;
  art: string | null;
  stars: { text: string; color: string; ink: string };
  facts: string;
}
interface Slot {
  code: string;
  color: string;
  state: "open" | "banned" | "picked" | "playing" | "won";
  side: Side | null;
}

/** The board, null while there's no match, and which of the library's pictures it needs. */
export function scoreboard(): [board: Board | null, art: string[]] {
  const match = shown ? matchById(shown) : undefined;
  const pool = match && poolById(match.poolId);
  if (!match || !pool) return [null, []];
  const state = stateIn(pool, match);
  const [map, art] = mapOf(match, pool, state);
  return [{
    pool: pool.name, bestOf: t("Best of {n}", { n: match.bestOf }), firstTo: state.firstTo, turn: state.winner ? null : state.nextPick,
    red: teamOf(match, state, "red"), blue: teamOf(match, state, "blue"), map,
    slots: slotCodes(pool.categories).map((code) => slotOf(match, pool, state, code)),
  }, art];
}

function teamOf(match: Match, { players, points, winner, firstTo }: MatchState, side: Side): Team {
  const name = sideName(match, side);
  const names = players[side].map((player) => player.name).join(", ");
  const won = winner === side;
  return {
    name, won, points: points[side],
    players: names.toLowerCase() === name.toLowerCase() ? "" : names,
    note: won ? t("Winner") : !winner && points[side] === firstTo - 1 ? t("Match point") : "",
  };
}

/** What's played now; between two maps the one that was picked, else the one before. */
function onNow(match: Match, pool: Pool, { live, games }: MatchState): { slot: string; label: string; playing?: true } | null {
  const slot = live && slotOfBeatmap(pool, live.beatmapId);
  if (slot) return { slot, label: t("Playing now"), playing: true };
  const over = new Set(games.map((game) => game.slot));
  const pick = match.picks.findLast((choice) => !over.has(choice.slot));
  if (pick) return { slot: pick.slot, label: t("{side}'s pick", { side: sideName(match, pick.side) }) };
  const before = games.findLast((game) => game.slot)?.slot;
  return before ? { slot: before, label: t("Last map") } : null;
}

function mapOf(match: Match, pool: Pool, state: MatchState): [Shown | null, string[]] {
  const now = onNow(match, pool, state);
  const chart = now && slotChart(poolSlot(pool, now.slot));
  const kind = now && kindOfSlot(pool, now.slot);
  if (!now || !chart || !kind) return [null, []];
  const { bg, setId, online, title, artist, version, creator } = chart;
  const stars = chartStars(chart, kind.mods);
  const rate = rateOf(kind.mods);
  return [{
    slot: now.slot, label: now.label, playing: now.playing ?? false, title, about: `${artist} · ${version} · ${creator}`,
    color: kindInfo(kind.code).color,
    art: bg ? `/art/${bg}` : setId && online ? osuCoverUrl(setId) : null,
    stars: { text: `${fixed(stars, 2)}★`, color: srColor(stars), ink: srInk(stars) },
    facts: [duration(chart.length / rate), `${bpm(chart.bpm * rate)} BPM`, modText(kind.mods)].filter(Boolean).join(" · "),
  }, bg ? [bg] : []];
}

function slotOf(match: Match, pool: Pool, { live, games }: MatchState, code: string): Slot {
  const is = (state: Slot["state"], side: Side | null = null): Slot => ({ code, color: kindInfo(kindOfSlot(pool, code)!.code).color, state, side });
  const ban = match.bans.find(({ slot }) => slot === code);
  if (ban) return is("banned", ban.side);
  const game = games.findLast(({ slot }) => slot === code);
  if (game) return game.winner ? is("won", game.winner) : is("picked", game.pickedBy);
  const pick = match.picks.find(({ slot }) => slot === code);
  if (live && slotOfBeatmap(pool, live.beatmapId) === code) return is("playing", pick?.side);
  return pick ? is("picked", pick.side) : is("open");
}

// ── its dialog ──

/** Turns it on and off, and says what to give OBS. */
export function openOverlayDialog(): void {
  const { body, signal } = openDialog({ name: "board-dialog", title: t("Stream overlay") });
  const draw = (): void => {
    const port = overlayPort();
    const match = shown ? matchById(shown) : undefined;
    const pages: [name: string, query: string][] = [[t("Everything"), ""], [t("Score only"), "?only=bar"], [t("Map only"), "?only=map"], [t("Slots only"), "?only=slots"]];
    const names = match && { red: esc(sideName(match, "red")), blue: esc(sideName(match, "blue")) };
    body.innerHTML = `
      <p class="dialog-text">${t("The score, the map and the slots over your stream, always as they are. In OBS: Sources, +, Browser, one of these addresses, 1920 × 1080. They only work on this PC.")}</p>
      <div class="board-switch${port ? " on" : ""}">
        <i></i><span><b>${port ? t("The overlay is on") : t("The overlay is off")}</b><small>${names ? t("On stream: {red} vs {blue}", names) : t("There's no match on it yet. Choose one with Show on stream on its page.")}</small></span>
        <button class="btn${port ? "" : " btn-primary"}" type="button" data-turn>${port ? t("Switch off") : t("Switch on")}</button>
      </div>
      ${port ? pages.map(([name, query]) => {
        const address = `http://127.0.0.1:${port}/${query}`;
        return `<div class="ov-url"><span>${name}</span><code>${esc(address)}</code><button class="icon-btn sm" type="button" data-copy="${esc(address)}" aria-label="${t("Copy")}" data-tip="${t("Copy")}">${icon("copy")}</button></div>`;
      }).join("") : ""}`;
  };
  body.addEventListener("click", async ({ target }) => {
    const button = (target as Element).closest<HTMLButtonElement>("button");
    if (!button) return;
    if (button.dataset.copy) {
      const copied = await navigator.clipboard.writeText(button.dataset.copy).then(() => true, () => false);
      toast(copied ? t("Copied") : t("Couldn't access the clipboard"), { kind: copied ? "success" : "danger", timeout: 2000 });
    } else {
      button.disabled = true;
      await (overlayPort() ? stopOverlay() : startOverlay());
    }
  });
  signal.addEventListener("abort", overlayEvents.on("change", draw));
  draw();
}
