/* lists.ts: the plays themselves: the last ones, the best, and the maps that were played most. */
import { esc, MODE_LABEL, num, pct } from "../../lib/format";
import { modsText, playTarget, playWhen, playWhenTip, timeOfDay } from "../../lib/history";
import { t, tn } from "../../lib/i18n";
import type { History, Play } from "../../lib/types";
import { icon, type IconName } from "../../ui/icons";
import { gradeCell, lookOf, type Played, playedRow } from "../../ui/played-row";
import type { Period } from "./calendar";
import { dayTitle } from "./week";

const PAGE = 50;
const MOST = 100;

/** A list, and what its rows are about. */
export interface Drawn {
  html: string;
  rows: Played[];
}

export function empty(name: IconName, title: string, text = "", button = ""): string {
  return `<div class="empty-state">${icon(name)}<div class="empty-title">${title}</div>${text && `<div class="empty-sub">${text}</div>`}${button}</div>`;
}

const asPlayed = (play: Play): Played => ({ map: play.map, beatmap: play.beatmap, beatmapId: play.beatmapId, mode: play.mode, play });

/** `clock`: which day it was is said already. */
function playRow(play: Play, i: number, clock: boolean, before = ""): string {
  const mods = modsText(play);
  return playedRow(asPlayed(play), i, { before: before + gradeCell(play), after: `
    <span class="played-mods" data-tip="${esc(mods)}">${esc(mods)}</span>
    <span class="played-acc num">${pct(play.acc)}</span>
    <span class="played-pp num">${play.pp ? `${num(Math.round(play.pp))}pp` : ""}</span>
    <span class="played-when" data-tip="${playWhenTip(play)}">${(clock ? timeOfDay : playWhen)(play.date)}</span>` });
}

/** The button for the rest of a list of which so many pages are shown. */
function more(all: number, pages: number): string {
  const left = all - pages * PAGE;
  return left > 0 ? `<button class="btn btn-ghost btn-sm hist-more" type="button" data-do="more">${t("Show {n} more", { n: num(Math.min(PAGE, left)) })}</button>` : "";
}

export interface Wanted {
  words: string;
  passes: boolean;
  period: Period | null;
}
export function wantedOf(plays: Play[], { words, passes, period }: Wanted): Play[] {
  const all = words.toLowerCase().split(/\s+/).filter(Boolean);
  return plays.filter((play) => {
    if ((passes && play.failed) || (period && (play.date < period.from || play.date >= period.to))) return false;
    if (!all.length) return true;
    const { title, artist, version } = lookOf(play);
    const text = `${title} ${artist} ${version} ${modsText(play)}`.toLowerCase();
    return all.every((word) => text.includes(word));
  });
}

export function recent(plays: Play[], pages: number): Drawn {
  const shown = plays.slice(0, pages * PAGE);
  let last = "";
  const rows = shown.map((play, i) => {
    const day = dayTitle(play.date);
    const title = day === last ? "" : `<h3 class="label-caps hist-title">${esc(day)}</h3>`;
    last = day;
    return title + playRow(play, i, true);
  });
  return { rows: shown.map(asPlayed), html: rows.join("") + more(plays.length, pages) || empty("search", t("No plays match")) };
}

export function top(plays: Play[], mode: number, loggedIn: boolean, pages: number): Drawn {
  const best = plays.filter((play) => play.top !== undefined).sort((a, b) => (mode < 0 ? (b.pp ?? 0) - (a.pp ?? 0) : a.top! - b.top!));
  if (best.length) {
    const shown = best.slice(0, pages * PAGE);
    return { rows: shown.map(asPlayed), html: shown.map((play, i) => playRow(play, i, false, `<span class="played-place num">${play.top}</span>`)).join("") + more(best.length, pages) };
  }
  const html = loggedIn
    ? empty("star", mode < 0 ? t("No top plays yet") : t("No top plays in {mode} yet", { mode: MODE_LABEL[mode as 0] }), t("Your best plays on ranked and approved maps are here, the most pp first."))
    : empty("star", t("Your top plays come from osu!"), t("With an osu! login they're here with their pp, whichever computer you played on."), `<button class="btn btn-primary btn-sm" type="button" data-do="login">${t("Log in with osu!")}</button>`);
  return { rows: [], html };
}

interface Counted extends Played {
  count: number;
  last: number;
}
/** What was played how often, most first. osu! counts every try, so its number is right if it's higher. */
export function mostPlayed(plays: Play[], counted: History["mostPlayed"], mode: number): Counted[] {
  const all = new Map<string | number, Counted>();
  for (const play of plays) {
    const key = play.map ?? play.beatmapId;
    if (!key) continue;
    const one = all.get(key) ?? { ...asPlayed(play), play: undefined, count: 0, last: play.date };
    all.set(key, one);
    one.count++;
    one.beatmapId ??= play.beatmapId;
    one.last = Math.max(one.last, play.date);
    if (!play.failed && play.score > (one.play?.score ?? -1)) one.play = play;
  }
  for (const { map, beatmap, beatmapId, count } of counted) {
    const known = all.get(map ?? beatmapId);
    if (known) known.count = Math.max(known.count, count);
    else {
      const target = playTarget({ map, beatmap });
      const own = target.map?.mode ?? target.online?.mode ?? -1;
      if (mode < 0 || own === mode) all.set(map ?? beatmapId, { map, beatmap, beatmapId, mode: own, count, last: 0 });
    }
  }
  return [...all.values()].sort((a, b) => b.count - a.count || b.last - a.last).slice(0, MOST);
}

export function most(history: History, plays: Play[], mode: number, loggedIn: boolean): Drawn {
  const list = mostPlayed(plays, history.mostPlayed, mode);
  if (!list.length) return { rows: [], html: empty("music", t("Nothing played here yet")) };
  const row = (one: Counted, i: number): string => playedRow(one, i, { before: gradeCell(one.play), after: `
    <span class="played-count num" style="--share:${one.count / list[0].count}">${tn(one.count, "<b>{n}</b> play", "<b>{n}</b> plays")}</span>
    <span class="played-acc num">${one.play ? pct(one.play.acc) : ""}</span>
    <span class="played-when">${one.last ? playWhen(one.last) : ""}</span>` });
  const note = history.mostPlayed.length ? "" : `<p class="hist-note">${t("This counts the scores that osu!lazer still has on this computer.")} ${loggedIn ? "" : t("With an osu! login, what osu! knows counts as well: every try, on any computer.")}</p>`;
  return { rows: list, html: note + list.map(row).join("") };
}
