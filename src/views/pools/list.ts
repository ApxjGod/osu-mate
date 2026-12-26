/* list.ts: the Tournament page itself: the next match, the others, and every pool. */
import { esc, num, relativeTime } from "../../lib/format";
import { t } from "../../lib/i18n";
import { type Match, type MatchState, matches } from "../../lib/matches";
import { kindInfo, kindOfSlot, type Pool, poolById, poolRuleset, pools, poolSlot, slotChart, slotCodes } from "../../lib/pools";
import { icon } from "../../ui/icons";
import { onStream } from "../stream/scoreboard";
import { overlayPort } from "../stream/server";
import { starsIn } from "./fit";
import { barHeights } from "./showcase";
import { emptyHtml, matchTime, pictureOf, sideName, standing, starSpan, stateIn } from "./words";

interface Listed {
  match: Match;
  pool: Pool;
  state: MatchState;
}
/** so many of those to come and those that are over are listed */
const COMING = 8;
const OVER = 4;

const listed = (match: Match): Listed[] => {
  const pool = poolById(match.poolId);
  return pool ? [{ match, pool, state: stateIn(pool, match) }] : [];
};
const endOf = ({ result, at, updated }: Match): number => result?.end ?? at ?? updated;

/** Those going on, then those to come, then the last ones. */
function inOrder(all: Listed[]): Listed[] {
  const are = (status: MatchState["status"]): Listed[] => all.filter(({ state }) => state.status === status);
  return [
    ...are("live"),
    ...are("upcoming").sort((a, b) => (a.match.at ?? Infinity) - (b.match.at ?? Infinity)).slice(0, COMING),
    ...are("done").sort((a, b) => endOf(b.match) - endOf(a.match)).slice(0, OVER),
  ];
}

const points = ({ points: { red, blue }, winner }: MatchState): string => `<b class="${winner === "red" ? "won" : ""}">${red}</b><i>:</i><b class="${winner === "blue" ? "won" : ""}">${blue}</b>`;

function matchRow({ match, pool, state }: Listed, inPool = false): string {
  const { status } = state;
  const { at, bestOf, id } = match;
  const about = [!inPool && pool.name, status === "upcoming" ? at && relativeTime(at) : status === "done" && standing(match, state), t("best of {n}", { n: bestOf })];
  return `
    <button class="match-row ${status}" type="button" data-match="${esc(id)}">
      <span class="match-when num">${status === "live" ? `<b class="live">${t("Live")}</b>` : at ? esc(matchTime(at)) : t("No date yet")}</span>
      <span class="match-names"><b class="red">${esc(sideName(match, "red"))}</b><i>vs</i><b class="blue">${esc(sideName(match, "blue"))}</b>${onStream() === id && overlayPort() ? `<small>${t("On stream")}</small>` : ""}</span>
      <span class="match-about">${esc(about.filter(Boolean).join(" · "))}</span>
      <span class="match-points num">${status === "upcoming" ? "" : points(state)}</span>
      ${icon("chevron-right")}
    </button>`;
}
export const matchRows = (list: Match[]): string => `<div class="match-rows">${list.flatMap(listed).map((one) => matchRow(one, true)).join("")}</div>`;

/** The one that's on or comes next, large. */
function nextHtml({ match, pool, state }: Listed): string {
  const live = state.status === "live";
  const picture = pool.slots.flatMap((slot) => {
    const chart = slotChart(slot);
    return chart ? pictureOf(chart, 1280) || [] : [];
  })[0];
  return `
    <button class="match-next${live ? " live" : ""}" type="button" data-match="${esc(match.id)}">
      ${picture ? `<img src="${esc(picture)}" alt="" decoding="async">` : ""}
      <span class="label-caps">${live ? t("On now") : t("Next match")}</span>
      <span class="match-next-names"><b class="red">${esc(sideName(match, "red"))}</b><span class="num">${live ? points(state) : "vs"}</span><b class="blue">${esc(sideName(match, "blue"))}</b></span>
      <span>${esc([live ? "" : standing(match, state), pool.name, t("best of {n}", { n: match.bestOf })].filter(Boolean).join(" · "))}</span>
    </button>`;
}

function poolCard(pool: Pool, i: number): string {
  const codes = slotCodes(pool.categories);
  const covers = [...new Set(pool.slots.flatMap((slot) => {
    const chart = slotChart(slot);
    return chart ? pictureOf(chart, 320) || [] : [];
  }))].slice(0, 4);
  const stars = codes.map((code) => starsIn(pool, code));
  const heights = barHeights(stars);
  const about = [poolRuleset(pool), t("{n} of {total}", { n: num(pool.slots.length), total: num(codes.length) }), starSpan(stars.filter((one) => one !== null))];
  return `
    <button class="pool-card" type="button" data-pool="${esc(pool.id)}" style="--i:${Math.min(i, 12)}">
      <span class="pool-art${covers.length ? "" : " img-missing"}">${covers.map((address) => `<img src="${esc(address)}" alt="" loading="lazy" decoding="async">`).join("")}</span>
      <span class="pool-bars" aria-hidden="true">${codes.map((code, at) => `<i class="${poolSlot(pool, code) ? "" : "none"}" style="--k:${kindInfo(kindOfSlot(pool, code)!.code).color};--h:${heights[at].toFixed(2)}"></i>`).join("")}</span>
      <b>${esc(pool.name)}</b><span class="num">${esc(about.filter(Boolean).join(" · "))}</span>
    </button>`;
}

export function listHtml(): string {
  const make = `<button class="btn btn-primary btn-sm" type="button" data-do="new-pool">${icon("plus")}<span>${t("New pool")}</span></button>`;
  const all = inOrder(matches().flatMap(listed));
  const next = all.find(({ state }) => state.status !== "done");
  const others = all.filter((one) => one !== next);
  return `
    <header class="view-head">
      <div class="view-head-text"><h1 class="view-title">${t("Tournament")}</h1><p class="view-sub">${t("Your map pools, the matches played with them, and a scoreboard for the stream.")}</p></div>
      <div class="view-tools"><button class="btn btn-sm${overlayPort() ? " on" : ""}" type="button" data-do="overlay">${icon("eye")}<span>${overlayPort() ? t("Overlay is on") : t("Stream overlay")}</span></button>${pools().length ? make : ""}</div>
    </header>
    ${pools().length ? `
      ${next ? nextHtml(next) : ""}
      ${others.length ? `<section class="section"><h2 class="section-title">${t("Matches")}</h2><div class="match-rows">${others.map((one) => matchRow(one)).join("")}</div></section>` : ""}
      <section class="section"><h2 class="section-title">${t("Pools")} <span class="section-count">${num(pools().length)}</span></h2><div class="pool-cards">${pools().map(poolCard).join("")}</div></section>`
    : emptyHtml("flag", t("No pools yet"), t("Make one and put maps into its slots, or have them filled from your library."), make)}`;
}
