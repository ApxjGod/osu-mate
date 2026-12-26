/* tiles.ts: what's on top of Home: where the player left off, and tiles about this session, their goals and level. */
import { thumbUrl } from "../../lib/api";
import type { Attempt } from "../../lib/attempts";
import { xpNow } from "../../lib/coach";
import { displayArtist, displayTitle, duration, esc, num, pct, rankInfo, relativeTime } from "../../lib/format";
import { goalNow, goalTarget, goalTitle, goalValue, progress } from "../../lib/goals";
import { currentContext, goalsNow } from "../../lib/goals-store";
import { historyNow, loadHistory } from "../../lib/history";
import { locale, t, tn } from "../../lib/i18n";
import { isBest, playMods, rankNumber, sessionStart, summary } from "../../lib/live";
import { saveCard } from "../../lib/share-card";
import { store } from "../../lib/store";
import type { LivePlay } from "../../lib/types";
import { setRestingArt } from "../../ui/content-art";
import { icon } from "../../ui/icons";
import type { Played } from "./shelves";

const DAY = 86_400_000;
/** For so long after a play it's what they left off with. */
const RECENT = 3 * DAY;

/** Passes and tries of the last days, the newest first. */
export interface Lately {
  plays: LivePlay[];
  tries: Attempt[];
}

const setOf = ({ set }: LivePlay): number => (set ? store.snap!.sets.findIndex(({ id }) => id === set) : -1);
const link = (text: string, data: string): string => `<button class="bt-link" type="button" ${data}>${text}</button>`;
const head = (title: string, links = ""): string => `<div class="bt-head"><span class="label-caps">${title}</span>${links}</div>`;
const hint = (text: string): string => `<div class="bt-hint">${text}</div>`;
type Figure = { label: string; value: string; good?: boolean };
const stats = (all: Figure[], more = ""): string =>
  `<div class="bt-stats${more}">${all.map(({ label, value, good }) => `<div><i>${label}</i><b class="num${good ? " up" : ""}">${value}</b></div>`).join("")}</div>`;

/** The last play; if it's long ago the last set that was played, or else the newest. */
export function hero(plays: LivePlay[], played: Played): string {
  const last = plays.find((play) => Date.now() - play.date < RECENT && setOf(play) >= 0);
  const newest = (["played", "added"] as const).flatMap((name) => played.shelf(name).sets.slice(0, 1))[0];
  const i = last ? setOf(last) : newest;
  if (i === undefined) return hint(t("Nothing played yet"));
  const set = store.snap!.sets[i];
  const { unicode } = store.prefs;
  // the window takes its colours from it while nothing plays
  setRestingArt(set.bg ? thumbUrl(set.bg, 360) : null);
  const [label, when] = last ? [t("Where you left off"), last.date] : played.last(i) ? [t("Last played"), played.last(i)] : [t("New in your library"), played.added(i)];
  const about = [displayArtist(set, unicode), last?.version && `[${last.version}]`, last && playMods(last), when && relativeTime(when)].filter(Boolean) as string[];
  return `
    <div class="bt-cover${set.bg ? "" : " img-missing"}">${set.bg ? `<img src="${thumbUrl(set.bg, 960)}" alt="" decoding="async">` : ""}</div>
    <div class="hero-text" data-set="${i}">
      <span class="label-caps">${label}</span>
      <h2 class="bt-title">${esc(displayTitle(set, unicode))}</h2>
      <p>${about.map(esc).join(" · ")}</p>
      <div class="hero-do">
        ${last ? `<button class="btn btn-primary" type="button" data-score="${esc(last.id)}">${icon("radar")}${t("Show the score")}</button>` : ""}
        <button class="btn" type="button" data-listen="${i}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}<span>${t("Listen")}</span></button>
        <button class="btn" type="button" data-open="${i}">${t("Open the set")}</button>
      </div>
    </div>
    ${last ? result(last) : ""}`;
}

function result(play: LivePlay): string {
  const { rank, accuracy, bestBefore } = play;
  const { color, label } = rankInfo(rankNumber(rank));
  const best = isBest(play);
  const by = accuracy - (bestBefore ?? 0);
  const compared = bestBefore === null ? t("First pass") : best ? t("New best, +{d}", { d: pct(by) }) : t("{d} to your best", { d: pct(-by) });
  return `<div class="hero-result" style="--c:${color}"><strong>${label}</strong><div><b class="num">${pct(accuracy)}</b><span class="num${best ? " up" : ""}">${compared}</span></div></div>`;
}

/** What's of the session that's on; both count for when it began. */
function thisSession({ plays, tries }: Lately): Lately & { start: number } {
  const dates = [...plays.map(({ date }) => date), ...tries.map(({ started }) => started)].sort((a, b) => b - a);
  const start = sessionStart(dates.map((date) => ({ date })));
  return { start, plays: plays.filter(({ date }) => date >= start), tries: tries.filter(({ started }) => started >= start) };
}

function sessionFigures(plays: LivePlay[]): Figure[] {
  const { plays: count, time, accuracy, bests } = summary(plays);
  return [
    { label: t("Plays"), value: num(count) },
    { label: t("Played"), value: time ? duration(time) : "–" },
    { label: t("Accuracy"), value: accuracy === null ? "–" : pct(accuracy) },
    { label: t("New bests"), value: num(bests), good: bests > 0 },
  ];
}

export function session(lately: Lately): string {
  const { plays, tries } = thisSession(lately);
  const links = (plays.length ? link(t("Save as a picture"), `data-do="picture"`) : "") + link(store.prefs.companion ? t("Companion window is open") : t("Open the companion window"), `data-do="companion"`);
  const tried = tries.length ? hint(triesText(tries)) : "";
  if (plays.length) return head(t("This session"), links) + stats(sessionFigures(plays)) + tried;
  const { length } = lately.plays;
  return head(t("This session"), links) + (tried || hint(length ? tn(length, "No session right now. {n} pass this week.", "No session right now. {n} passes this week.") : t("Pass a map in osu!lazer and your session shows up here.")));
}

/** "12 tries: 4 passed, 5 failed, 3 left early" */
function triesText(tries: Attempt[]): string {
  const [passed, failed] = (["pass", "fail"] as const).map((how) => tries.filter(({ outcome }) => outcome === how).length);
  const left = tries.length - passed - failed;
  const parts = [passed && tn(passed, "{n} passed", "{n} passed"), failed && tn(failed, "{n} failed", "{n} failed"), left && tn(left, "{n} left early", "{n} left early")];
  return `${tn(tries.length, "{n} try", "{n} tries")}: ${parts.filter(Boolean).join(", ")}`;
}

/** A picture of the session, to show around. */
export async function sessionPicture(lately: Lately): Promise<void> {
  const { start, plays } = thisSession(lately);
  if (!plays.length) return;
  const { sets, user } = store.snap!;
  const worth = (play: LivePlay): number => (play.stars ?? 0) * play.accuracy + (isBest(play) ? 1000 : 0);
  await saveCard({
    file: "osu-session",
    title: t("{name}'s session", { name: historyNow()?.player?.name ?? user?.name ?? "osu!" }),
    sub: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(start),
    stats: sessionFigures(plays).map(({ label, value }) => ({ label, value })),
    listTitle: t("Best plays"),
    rows: [...plays].sort((a, b) => worth(b) - worth(a)).slice(0, 5).map((play) => ({
      bg: sets[setOf(play)]?.bg, title: play.title ?? "?", end: pct(play.accuracy),
      sub: [play.artist, play.version, playMods(play)].filter(Boolean).join(" · "),
    })),
  });
}

/** The two goals that are closest; who has none sees their week. */
export function goals(): string {
  const open = goalsNow()?.filter(({ done }) => !done) ?? [];
  if (!open.length) return week();
  const context = currentContext();
  const known = open.map((goal) => {
    const now = context && goalNow(goal, context);
    return { goal, now, far: progress(goal, now) };
  });
  const rows = known.sort((a, b) => b.far - a.far).slice(0, 2).map(({ goal, now, far }) => `
    <div class="home-goal"><b>${esc(goalTitle(goal))}</b><span class="num">${now === null ? "–" : esc(goalValue(goal, now))} / ${esc(goalTarget(goal))}</span><div class="bt-bar"><i style="width:${(far * 100).toFixed(1)}%"></i></div></div>`);
  return head(t("Your goals"), link(tn(open.length, "{n} open", "{n} open"), `data-go="skills"`)) + rows.join("");
}

function week(): string {
  const history = historyNow();
  if (!history) {
    loadHistory().catch(() => {});
    return head(t("This week")) + hint(t("Reading your plays…"));
  }
  const plays = history.plays.filter(({ date }) => date > Date.now() - 7 * DAY);
  const maps = new Set(plays.map(({ map, beatmapId, beatmap }) => map ?? beatmapId ?? -(beatmap ?? 0)));
  const accuracy = plays.reduce((sum, { acc }) => sum + acc, 0) / plays.length;
  return head(t("This week"), link(t("History"), `data-go="history"`)) + (plays.length
    ? stats([{ label: t("Plays"), value: num(plays.length) }, { label: t("Maps"), value: num(maps.size) }, { label: t("Accuracy"), value: pct(accuracy) }], " three")
    : hint(t("No plays this week yet.")));
}

export function level(): string {
  const { level: now, xp, from, to, last } = xpNow();
  const far = (xp - from) / (to - from);
  return `${head(t("Level"), link(t("Profile"), `data-go="profile"`))}
    <div class="home-level">
      <div style="--far:${far.toFixed(3)}"><b class="num">${num(now)}</b></div>
      <p class="num"><b>${num(xp - from)} / ${num(to - from)} XP</b><span>${t("{n} XP to level {level}", { n: num(to - xp), level: num(now + 1) })}</span>${last ? `<span>${t("last pass +{n} XP", { n: num(last) })}</span>` : ""}</p>
    </div>`;
}
