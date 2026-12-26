/* parts.ts: the parts of the companion window, as HTML. Each can be switched off in the settings. */
import { osuCoverUrl, thumbUrl } from "../lib/api";
import { type CompanionPart, countsForPp, drift, goalNow, missesOfPlay, type NextFrom, playXp, ppGain, sittingFor, trendLine } from "../lib/companion";
import { duration, esc, num, pct, rankInfo, srChip } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { isBest, playMods, rankNumber, summary } from "../lib/live";
import { store } from "../lib/store";
import type { LivePlay } from "../lib/types";
import { icon, type IconName } from "../ui/icons";
import { chosenPool, state, suggestion } from "./state";

const MINUTE = 60_000;
/** the accuracy line: how many plays, how high, and what isn't worth a word */
const TREND = 25;
const TREND_HEIGHT = 30;
const STEADY = 0.003;
const BEFORE = 6;
const JUDGEMENTS = ["perfect", "great", "good", "ok", "meh", "miss"];

export const FROM: Record<NextFrom, string> = { level: t("Your level"), later: t("Play later"), practice: t("Practice maps") };
const EMPTY: Record<NextFrom, string> = {
  level: t("Pass a few maps and suggestions show up here."),
  later: t("Your Play later list is empty."),
  practice: t("Find practice maps in Skills and they show up here."),
};

// ── pieces ──

const act = (what: string, picture: IconName, label: string): string => `<button class="icon-btn sm" type="button" data-do="${what}" aria-label="${label}" data-tip="${label}">${icon(picture)}</button>`;
const grade = (play: LivePlay): string => {
  const { label, color } = rankInfo(rankNumber(play.rank));
  return `<b class="grade" style="--c:${color}">${label}</b>`;
};
const names = (title: string, about: string): string => `<span class="names"><b>${esc(title)}</b><small>${esc(about)}</small></span>`;
const meter = (share: number): string => `<div class="meter${share >= 1 ? " full" : ""}"><i style="width:${(100 * Math.max(0, Math.min(1, share))).toFixed(1)}%"></i></div>`;
const tick = (done: boolean): string => `<i class="tick${done ? " done" : ""}">${done ? icon("check") : ""}</i>`;
const chips = (...all: (string | false | null | undefined)[]): string => `<span class="chips">${all.filter(Boolean).map((one) => (one as string).startsWith("<") ? one : `<span>${one}</span>`).join("")}</span>`;

function cover(bg: string | null, set: number | null): string {
  const url = bg ? thumbUrl(bg, 360) : set && store.settings?.online ? osuCoverUrl(set) : null;
  return url ? `<img class="cover" alt="" src="${esc(url)}">` : "";
}

/** How much better or worse than the best before. */
function change(play: LivePlay): string {
  if (play.bestBefore === null) return `<small class="up">${t("First pass")}</small>`;
  const by = play.accuracy - play.bestBefore;
  return `<small class="${isBest(play) ? "up" : ""}">${by < 0 ? "−" : "+"}${pct(Math.abs(by))}</small>`;
}

// ── the parts ──

function numbers(): string {
  const { plays, time, accuracy, bests } = summary(state.session);
  const all = [[t("Plays"), num(plays)], [t("Time"), time ? duration(time) : ""], [t("Accuracy"), accuracy === null ? "" : pct(accuracy)], [t("New bests"), num(bests)]];
  return `<section class="numbers">${all.map(([name, value]) => `<div><b>${value || "–"}</b><small>${name}</small></div>`).join("")}</section>`;
}

function lastPlay(): string {
  const [play] = state.session;
  if (!play) return `<p class="none">${t("Pass a map in osu!lazer and it shows up here.")}</p>`;
  const worth = state.worth.get(play.id);
  const misses = missesOfPlay(play);
  const counts = state.prefs.size === "full" ? JUDGEMENTS.filter((name) => play.statistics?.[name]).map((name) => `<span>${name} <b>${num(play.statistics![name])}</b></span>`) : [];
  return `<button class="last" type="button" data-score="${esc(play.id)}" data-tip="${t("Open the score in osu!mate")}">
    ${cover(play.bg, play.setOnline)}
    <span class="line">${grade(play)}${names(play.title ?? t("A play"), [play.version, playMods(play)].filter(Boolean).join(" "))}<span class="result"><b>${pct(play.accuracy)}</b>${change(play)}</span></span>
    ${chips(
      play.stars !== null && srChip(play.stars),
      worth && `${num(Math.round(worth.pp))} pp`,
      misses ? tn(misses, "{n} miss", "{n} misses") : `<span class="up">${t("No misses")}</span>`,
      `${num(play.combo)}${worth?.maxCombo ? ` / ${num(worth.maxCombo)}` : ""}×`,
      isBest(play) && play.bestBefore !== null && `<span class="new">${t("New best")}</span>`,
    )}
    ${counts.length ? `<span class="counts">${counts.join("")}</span>` : ""}
  </button>`;
}

function trend(width: number): string {
  const accuracies = state.session.slice(0, TREND).map(({ accuracy }) => accuracy).reverse();
  if (accuracies.length < 2) return "";
  const { path, dots } = trendLine(accuracies, width, TREND_HEIGHT);
  const by = drift(accuracies) ?? 0;
  const [x, y] = dots.at(-1)!;
  const words = Math.abs(by) < STEADY ? "" : by > 0 ? t("Last 5: +{d}", { d: pct(by) }) : t("Last 5: −{d}", { d: pct(-by) });
  return `<section class="box"><div class="line"><h2>${t("Accuracy")}</h2><small class="${by >= STEADY ? "up" : ""}">${words}</small></div>
    <svg viewBox="-4 -4 ${width + 8} ${TREND_HEIGHT + 8}"><path class="under" d="${path}V${TREND_HEIGHT + 4}H0Z"/><path d="${path}"/><circle cx="${x}" cy="${y}" r="3.5"/></svg></section>`;
}

/** What the session adds to one's pp; or if osu!mate doesn't know the top plays, its best one. */
function ppOf(): string {
  const { session, worth, feed, since } = state;
  const tops = Object.entries(feed?.tops ?? {}).filter(([, plays]) => plays.length);
  const say = (pp: string, about: string): string => `<span data-tip="${about}"><b>${pp}</b> pp</span>`;
  if (tops.length) {
    const gained = tops.map(([mode, plays]) => {
      const own = session.filter((play) => play.mode === Number(mode) && countsForPp(play)).map(({ beatmap, id }) => ({ beatmap: beatmap!, pp: worth.get(id)?.pp ?? 0 }));
      return ppGain(plays, own, since);
    });
    const sum = gained.reduce((all, pp) => all + pp, 0);
    return say(`+${num(Math.round(sum * 10) / 10)}`, t("About how much this session adds to your pp"));
  }
  const best = Math.max(0, ...session.map(({ id }) => worth.get(id)?.pp ?? 0));
  return best ? say(num(Math.round(best)), t("The best play of this session")) : "";
}
function gains(): string {
  const xp = state.session.reduce((sum, play) => sum + playXp(play), 0);
  const level = state.feed?.xp;
  return `<section class="box"><div class="line">${ppOf()}<span><b>+${num(xp)}</b> XP</span>${level ? `<small>${t("Level {n}", { n: num(level.level) })}</small>` : ""}</div>
    ${level ? meter((level.xp - level.from) / Math.max(1, level.to - level.from)) : ""}</section>`;
}

let reached: number | null = null;
function goal(): string {
  const { kind, n } = state.prefs.goal;
  const have = goalNow(kind, state.today);
  const share = have / n;
  const justNow = reached !== null && reached < 1 && share >= 1 && state.prefs.motion;
  reached = share;
  const gap = { have: num(have), n: num(n) };
  const words = { maps: t("{have} of {n} maps", gap), xp: t("{have} of {n} XP", gap), minutes: t("{have} of {n} min", gap) }[kind];
  return `<section class="box${justNow ? " reached" : ""}"><div class="line"><h2>${t("Today's goal")}</h2><small class="${share >= 1 ? "up" : ""}">${share >= 1 ? t("Done") : words}</small></div>${meter(share)}</section>`;
}

function challenge(): string {
  const { daily } = state.feed ?? {};
  if (!daily) return "";
  const { map, acc, done, streak } = daily;
  const about = done ? t("Streak: {n}", { n: num(streak) }) : t("{acc} or better", { acc: pct(acc, 1) });
  return `<button class="box line" type="button" data-do="daily" data-tip="${t("Open its page")}">${tick(done)}${names(map.title, `${t("Today's challenge")} · ${about}`)}${srChip(map.stars)}</button>`;
}

const picker = (what: string, name: string, tip = ""): string => `<button class="picker" type="button" data-do="${what}"${tip && ` data-tip="${tip}"`}><span>${esc(name)}</span>${icon("chevron-down")}</button>`;

function playNext(): string {
  if (!state.feed) return "";
  const from = state.prefs.next;
  const map = suggestion();
  const head = `<div class="line"><h2>${t("Play next")}</h2>${picker("from", FROM[from])}</div>`;
  if (!map) return `<section class="next">${head}<p class="none">${EMPTY[from]}</p>${from === "practice" ? `<button class="btn btn-sm" type="button" data-do="skills">${t("Open Skills")}</button>` : ""}</section>`;
  const kept = state.later.has(map.key);
  return `<section class="next">${head}
    <button class="map" type="button" data-do="page" data-tip="${t("Open its page")}">${cover(map.bg, map.set)}${names(map.title, `${map.artist} · ${map.version}`)}
      ${chips(map.stars > 0 && srChip(map.stars), map.length > 0 && duration(map.length), map.mods.length > 0 && esc(map.mods.join("")), map.skill && esc(map.skill))}</button>
    <div class="line"><button class="btn btn-primary btn-sm" type="button" data-do="osu">${icon("play")}${t("Open in osu!")}</button>
      ${from === "later" ? "" : act("later", kept ? "check" : "clock", kept ? t("On your Play later list") : t("Play later"))}${act("skip", "skip-forward", t("Another map"))}</div></section>`;
}

function poolPart(): string {
  const chosen = chosenPool();
  const hint = t("Pick a collection to work through it: each difficulty is ticked off once you pass it this session.");
  const head = `<div class="line"><h2>${t("Pool")}</h2>${chosen ? picker("pool", chosen.name) : picker("pool", t("Pick a collection"), hint)}</div>`;
  if (!chosen) return `<section>${head}</section>`;
  const done = state.pool.filter(({ plays }) => plays).length;
  const rows = state.pool.map(({ plays, map, title, version, stars, best, bestNow }) => {
    const accuracy = bestNow ?? best;
    const tip = best === null ? t("No pass yet") : t("Best ever {acc}", { acc: pct(best) });
    return `<div class="row${map ? "" : " missing"}">${tick(plays > 0)}${names(title ?? t("Not in the library"), version ?? "")}${stars === null ? "" : srChip(stars)}<span class="${bestNow === null ? "old" : ""}" data-tip="${tip}">${accuracy === null ? "" : pct(accuracy)}</span></div>`;
  });
  return `<section>${head}${meter(done / Math.max(1, state.pool.length))}<small>${t("{done} of {n} passed this session", { done: num(done), n: num(state.pool.length) })}</small><div class="rows">${rows.join("")}</div></section>`;
}

function before(): string {
  const plays = state.day.slice(1, 1 + BEFORE);
  if (state.prefs.size !== "full" || !plays.length) return "";
  return `<section><h2>${t("Before that")}</h2>${plays.map((play) =>
    `<button class="row" type="button" data-score="${esc(play.id)}">${grade(play)}${names(play.title ?? t("A play"), [play.version, playMods(play)].filter(Boolean).join(" "))}<span>${pct(play.accuracy)}</span></button>`).join("")}</section>`;
}

function takeABreak(): string {
  const { prefs, rested, session, feed } = state;
  const now = Date.now();
  if (!prefs.breaks || now - rested < prefs.breakAfter * MINUTE) return "";
  const minutes = sittingFor(session, now);
  if (!feed?.tired && minutes < prefs.breakAfter) return "";
  const words = feed?.tired ? t("Your accuracy is dropping. A short break may help.") : t("{n} minutes without a break. Time to stretch?", { n: num(minutes) });
  return `<section class="box line rest">${icon("moon")}<p>${words}</p><button class="btn btn-sm" type="button" data-do="rested">OK</button></section>`;
}

// ── all of it ──

const PARTS: [CompanionPart, (width: number) => string][] = [
  ["last", lastPlay], ["stats", numbers], ["trend", trend], ["gains", gains], ["goal", goal], ["daily", challenge], ["next", playNext], ["pool", poolPart], ["recent", before],
];

const buttons = (): string => {
  const { size } = state.prefs;
  return `<nav>${size === "mini" ? "" : act("smaller", "minus", t("Smaller"))}${size === "full" ? "" : act("bigger", "plus", t("Bigger"))}${act("settings", "settings", t("Companion settings"))}${act("close", "x", t("Close"))}</nav>`;
};

/** Everything that's on, in a window that wide inside. */
export function panelHtml(width: number): string {
  const { prefs, playing, session } = state;
  if (prefs.size === "mini") {
    const [play] = session;
    const words = play ? `${grade(play)}<b>${pct(play.accuracy)}</b>${change(play)}<small>${tn(session.length, "{n} play", "{n} plays")}</small>` : `<span>${t("No plays yet")}</span>`;
    return `<header class="only" data-tauri-drag-region>${words}${buttons()}</header>`;
  }
  const now = prefs.parts.now && playing;
  return `<header data-tauri-drag-region><h1 class="${now ? "on" : ""}">${now ? esc(playing) : t("This session")}</h1>${buttons()}</header>
    ${takeABreak()}${PARTS.map(([name, html]) => (prefs.parts[name] ? html(width) : "")).join("")}`;
}
