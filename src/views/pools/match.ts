/* match.ts: the page of a match: the score, the pool as a board where maps are banned, picked and won, and the games
 * one after the other. While it's open the room at osu! is read again and again (lib/matches.ts). */
import { openUrl } from "@tauri-apps/plugin-opener";
import { asApiError } from "../../lib/api";
import { esc, num, pct, relativeTime, srChip } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { type Choice, deleteMatch, type Match, matchById, matchList, matchProblem, type MatchState, type PlayedGame, refreshMatch, setMatchRoom, type Side, slotOfBeatmap, updateMatch, watchMatch } from "../../lib/matches";
import { kindOfSlot, type Pool, poolById, poolList, poolSlot, slotChart, slotCodes } from "../../lib/pools";
import { go } from "../../lib/router";
import { events } from "../../lib/store";
import { wireCovers } from "../../ui/cards";
import { type MenuEntry, openMenu, toast, uiConfirm, uiPrompt } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { onStream, setOnStream } from "../stream/scoreboard";
import { overlayEvents } from "../stream/server";
import { starsIn } from "./fit";
import { openMatchDialog, roomLink } from "./match-dialog";
import { copyText } from "./share";
import { chosenBy, codeTag, emptyHtml, pictureOf, sideName, standing, stateIn } from "./words";

const SIDES: Side[] = ["red", "blue"];

/** A map by what the pool or else osu! calls it. */
function nameOf(pool: Pool, slot: string | null, { title, beatmapId }: { title: string; beatmapId: number }): string {
  const chart = slot ? slotChart(poolSlot(pool, slot)) : undefined;
  return chart ? `${chart.title} [${chart.version}]` : title || t("osu! beatmap {id}", { id: beatmapId });
}

export class MatchView {
  readonly el = document.createElement("section");
  private readonly offs: (() => void)[];
  private score = "";

  constructor(private readonly id: string) {
    this.el.className = "view match-view";
    wireCovers(this.el);
    const draw = (): void => this.draw();
    this.offs = [matchList.bus.on("changed", draw), poolList.bus.on("changed", draw), overlayEvents.on("change", draw), events.on("library", draw), watchMatch(id)];
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    this.draw();
  }
  destroy(): void {
    for (const off of this.offs) off();
    this.el.remove();
  }

  private draw(): void {
    const match = matchById(this.id);
    const pool = match && poolById(match.poolId);
    if (!pool) {
      this.el.innerHTML = emptyHtml("flag", t("This match is gone"), "", `<button class="btn btn-sm" type="button" data-do="home">${t("Tournament")}</button>`);
      return;
    }
    const state = stateIn(pool, match);
    const problem = matchProblem(match.id);
    this.el.innerHTML = `
      ${headHtml(match, pool, state)}
      ${problem ? `<p class="match-wrong">${icon("alert")}${t("osu! couldn't be asked:")} ${esc(problem)}</p>` : ""}
      ${turnHtml(match, pool, state)}
      <div class="match-board">${slotCodes(pool.categories).map((code) => tileHtml(match, pool, state, code)).join("")}</div>
      ${gamesHtml(match, pool, state)}
      ${match.note ? `<section class="section"><h2 class="section-title">${t("Note")}</h2><p class="panel match-note">${esc(match.note)}</p></section>` : ""}`;
    // a point that has just been made
    const score = SIDES.map((side) => state.points[side]).join(":");
    if (this.score && this.score !== score) this.el.querySelector(".match-score")!.classList.add("changed");
    this.score = score;
  }

  // ── what's done ──

  private click(target: Element): void {
    const at = target.closest<HTMLElement>("[data-do], [data-slot]");
    const what = at?.dataset.do;
    if (what === "home") return go({ name: "pools" });
    const match = matchById(this.id);
    if (!at || !match) return;
    if (at.dataset.slot) return tileMenu(at, match, at.dataset.slot);
    if (what === "back") go({ name: "pools", id: match.poolId, tab: "matches" });
    else if (what === "read") void this.read();
    else if (what === "room") void this.linkRoom(match);
    else if (what === "stream") setOnStream(onStream() === match.id ? null : match.id);
    else if (what === "more") this.menu(at, match);
  }

  private read(): Promise<unknown> {
    this.el.querySelector("[data-do=read]")?.classList.add("spinning");
    return refreshMatch(this.id);
  }

  private menu(at: Element, match: Match): void {
    const { id, mpId, note, poolId } = match;
    openMenu(at, [
      { label: t("Change the match…"), icon: "sliders", action: () => void openMatchDialog(poolId, match) },
      { label: mpId ? t("Another room at osu!…") : t("Connect its room at osu!…"), icon: "link", action: () => void this.linkRoom(match) },
      ...(mpId ? [{ label: t("Open the room at osu!"), icon: "external" as const, action: () => void openUrl(roomLink(mpId)) }] : []),
      { label: note ? t("Change the note…") : t("Add a note…"), icon: "tag", action: async () => {
        const written = await uiPrompt("", { title: t("Note"), value: note, confirmLabel: t("Save"), maxLength: 2000, canBeEmpty: true });
        if (written !== null) void updateMatch(id, { note: written });
      } },
      { label: t("Copy the result"), icon: "copy", action: () => void copyText(resultText(match), t("Result copied")) },
      "sep",
      { label: t("Delete match…"), icon: "trash", danger: true, action: () => void remove(match) },
    ], { minWidth: 230 });
  }

  private async linkRoom({ id, mpId }: Match): Promise<void> {
    const link = await uiPrompt("", { title: t("The match's room at osu!"), value: roomLink(mpId), placeholder: `${roomLink(1).slice(0, -1)}…`, confirmLabel: t("Save"), maxLength: 200, canBeEmpty: true });
    if (link === null) return;
    try {
      await setMatchRoom(id, link);
      if (link) await this.read();
    } catch (error) {
      toast(asApiError(error).message, { kind: "danger" });
    }
  }
}

async function remove(match: Match): Promise<void> {
  const [red, blue] = SIDES.map((side) => sideName(match, side));
  const sure = await uiConfirm(t("Its bans, picks and games are gone then."), { title: t("Delete {red} vs {blue}?", { red, blue }), confirmLabel: t("Delete"), danger: true });
  if (!sure) return;
  if (onStream() === match.id) setOnStream(null);
  await deleteMatch(match.id);
  go({ name: "pools", id: match.poolId, tab: "matches" }, { replace: true });
}

/** For a chat: who won, and map by map. */
function resultText(match: Match): string {
  const pool = poolById(match.poolId)!;
  const { points, games } = stateIn(pool, match);
  const mark = { red: "🔴", blue: "🔵" };
  return [
    `${pool.name}: ${sideName(match, "red")} ${points.red} : ${points.blue} ${sideName(match, "blue")}`,
    ...games.map((game) => `${game.winner ? mark[game.winner] : "⚪"} ${game.slot ?? "?"} ${nameOf(pool, game.slot, game.game)}`),
    ...(match.mpId ? [roomLink(match.mpId)] : []),
  ].join("\n");
}

function tileMenu(at: Element, match: Match, code: string): void {
  const elsewhere = (list: Choice[]): Choice[] => list.filter(({ slot }) => slot !== code);
  const [bans, picks] = [elsewhere(match.bans), elsewhere(match.picks)];
  const sideOf = (list: Choice[]): Side | undefined => list.find(({ slot }) => slot === code)?.side;
  const [banned, picked] = [sideOf(match.bans), sideOf(match.picks)];
  const set = (more: { bans?: Choice[]; picks?: Choice[] }): void => void updateMatch(match.id, { bans, picks, ...more });
  const nobodys = kindOfSlot(poolById(match.poolId)!, code)?.code === "TB";
  const choices: MenuEntry[] = nobodys ? [{ label: t("Nobody bans or picks the tiebreaker"), icon: "info", disabled: true }] : [
    ...SIDES.map((side): MenuEntry => ({ label: t("{side} picks it", { side: sideName(match, side) }), icon: "flag", checked: picked === side, action: () => set({ picks: [...picks, { side, slot: code }] }) })),
    ...SIDES.map((side): MenuEntry => ({ label: t("{side} bans it", { side: sideName(match, side) }), icon: "x", checked: banned === side, action: () => set({ bans: [...bans, { side, slot: code }] }) })),
  ];
  openMenu(at, [{ group: code }, ...choices, ...(banned || picked ? ["sep" as const, { label: t("Take it back"), icon: "skip-back" as const, action: () => set({}) }] : [])], { minWidth: 220 });
}

// ── its parts ──

function headHtml(match: Match, pool: Pool, state: MatchState): string {
  const { winner, points, firstTo, players } = state;
  const stream = onStream() === match.id;
  const side = (one: Side): string => {
    const names = players[one].map(({ name }) => name).join(", ");
    const dots = Array.from({ length: firstTo }, (_, i) => `<i class="${i < points[one] ? "on" : ""}"></i>`).join("");
    return `
      <div class="match-team ${one}${winner === one ? " won" : ""}">
        <b>${esc(sideName(match, one))}</b>${names && names.toLowerCase() !== match[one].toLowerCase() ? `<small>${esc(names)}</small>` : ""}
        <span class="match-dots" aria-hidden="true">${dots}</span>
      </div>`;
  };
  const read = match.fetched ? t("Read again (last {when})", { when: relativeTime(match.fetched) }) : t("Read the room again");
  return `
    <header class="view-head">
      <button class="pool-back" type="button" data-do="back">${icon("chevron-left")}${esc(pool.name)}</button>
      <div class="view-tools">
        ${match.mpId ? `<button class="icon-btn" type="button" data-do="read" aria-label="${read}" data-tip="${read}">${icon("refresh")}</button>` : `<button class="btn btn-sm" type="button" data-do="room">${icon("link")}<span>${t("Connect its room at osu!…")}</span></button>`}
        <button class="btn btn-sm${stream ? " on" : ""}" type="button" data-do="stream" aria-pressed="${stream}" data-tip="${t("The match your OBS overlay shows")}">${icon(stream ? "check" : "eye")}<span>${stream ? t("On stream") : t("Show on stream")}</span></button>
        <button class="icon-btn" type="button" data-do="more" aria-label="${t("More")}" data-tip="${t("More")}">${icon("more-vert")}</button>
      </div>
    </header>
    <div class="match-score ${state.status}">
      ${side("red")}<div class="match-numbers num"><b class="red">${points.red}</b><i>:</i><b class="blue">${points.blue}</b></div>${side("blue")}
      <p>${esc(`${standing(match, state)} · ${t("best of {n}", { n: match.bestOf })}`)}</p>
    </div>`;
}

/** What's being played, or who's next. */
function turnHtml(match: Match, pool: Pool, { live, nextPick, status, games }: MatchState): string {
  if (live) {
    const slot = slotOfBeatmap(pool, live.beatmapId);
    return `<div class="match-turn live"><span class="label-caps">${t("Playing now")}</span>${slot ? codeTag(slot) : ""}<b>${esc(nameOf(pool, slot, live))}</b></div>`;
  }
  if (status === "done" || !nextPick) return "";
  const side = sideName(match, nextPick);
  return `<div class="match-turn ${nextPick}">${esc(games.length ? t("{side} picks next", { side }) : t("{side} picks first", { side }))}</div>`;
}

function tileHtml(match: Match, pool: Pool, state: MatchState, code: string): string {
  const chart = slotChart(poolSlot(pool, code));
  const picture = chart ? pictureOf(chart, 320) : "";
  const stars = starsIn(pool, code);
  const sideOf = (list: Choice[]): Side | undefined => list.find(({ slot }) => slot === code)?.side;
  const [banned, picked] = [sideOf(match.bans), sideOf(match.picks)];
  const game = state.games.findLast(({ slot }) => slot === code);
  const now = !!state.live && slotOfBeatmap(pool, state.live.beatmapId) === code;
  const [look, words] = banned ? [`banned ${banned}`, t("Banned by {side}", { side: sideName(match, banned) })]
    : game ? [`played ${game.winner ?? ""}`, [chosenBy(match, game), game.winner ? t("{side} won", { side: sideName(match, game.winner) }) : t("Draw")].filter(Boolean).join(" · ")]
    : now ? ["live", t("Playing now")]
    : picked ? [`picked ${picked}`, t("{side}'s pick", { side: sideName(match, picked) })]
    : ["", ""];
  return `
    <button class="match-tile ${look}" type="button" data-slot="${esc(code)}">
      ${picture ? `<img src="${esc(picture)}" alt="" loading="lazy" decoding="async">` : ""}
      <span>${codeTag(code)}${stars === null ? "" : srChip(stars)}</span>
      <b>${chart ? esc(chart.title) : t("empty")}</b>${words ? `<small>${esc(words)}</small>` : ""}
    </button>`;
}

function gamesHtml(match: Match, pool: Pool, { games }: MatchState): string {
  const over = (match.result?.games ?? []).filter(({ end, scores }) => end !== undefined && scores.length).length;
  const warm = Math.min(match.warmups, over);
  const note = !match.mpId ? t("Connect the room at osu! and the games come in while they're played.")
    : warm ? tn(warm, "{n} warm-up left out", "{n} warm-ups left out") : games.length ? "" : t("Nothing played yet.");
  return `
    <section class="section match-games">
      <h2 class="section-title">${t("Games")}${games.length ? ` <span class="section-count">${num(games.length)}</span>` : ""}</h2>
      ${note ? `<p class="chart-note">${note}</p>` : ""}
      ${games.map((game) => gameHtml(match, pool, game)).join("")}
    </section>`;
}

function gameHtml(match: Match, pool: Pool, played: PlayedGame): string {
  const { game, n, slot, winner, red, blue } = played;
  const all = (red ?? 0) + (blue ?? 0);
  const byAccuracy = game.scoring === "accuracy";
  const side = (one: Side): string => {
    const [value, acc] = [played[one], played[`${one}Acc`]];
    if (value === null) return `<span class="${one}">–</span>`;
    return `<span class="${one}"><b>${byAccuracy ? pct(value) : num(Math.round(value))}</b>${acc === null || byAccuracy ? "" : `<small>${pct(acc)}</small>`}</span>`;
  };
  return `
    <div class="match-game ${winner ?? ""}">
      <span class="num">${n}</span>${slot ? codeTag(slot) : `<span class="slot-code none" data-tip="${t("Not in the pool")}">?</span>`}
      <span class="match-map"><b>${esc(nameOf(pool, slot, game))}</b><small>${esc([chosenBy(match, played), game.mods.join("")].filter(Boolean).join(" · "))}</small></span>
      <span class="match-duel num">${side("red")}<i style="--red-part:${all ? (((red ?? 0) / all) * 100).toFixed(2) : 50}%"></i>${side("blue")}</span>
    </div>`;
}
