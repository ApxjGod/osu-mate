/* week.ts: a week of playing: when, for how long, on what, and what came of it. The scores say what was passed; the
 * tries osu!mate saw itself say the rest. */
import { api } from "../../lib/api";
import type { Attempt } from "../../lib/attempts";
import { date, esc, fixed, num, pct } from "../../lib/format";
import { bestAcc, type Goal, goalTarget, goalTitle, goalValue, progress, skillName } from "../../lib/goals";
import { goalsNow, loadGoals } from "../../lib/goals-store";
import { mapIndexOf, timeOfDay } from "../../lib/history";
import { locale, t, tn } from "../../lib/i18n";
import { dayNumber } from "../../lib/play-days";
import { byDay, dayShift, mapsOf, sitEvents, type Sitting, sittings, type SitTry, skillsMoved, spent, valuesAt, weekShift, weekStart, weekSum } from "../../lib/sittings";
import { keysOf, SKILL_LABEL, skillHistory, type SkillPoint, SKILLSETS } from "../../lib/skills";
import { leftOutNow } from "../../lib/skills-left-out";
import { store } from "../../lib/store";
import type { History, Play } from "../../lib/types";
import { icon } from "../../ui/icons";
import { gradeCell, lookOf, type Played, playedRow } from "../../ui/played-row";
import { type Drawn, empty } from "./lists";
import { figure, figures, ofMode, RULESETS } from "./summary";

const MANIA = 3;
const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options);
const shortDay = format({ weekday: "short", day: "numeric" });
const longDay = format({ weekday: "long", day: "numeric", month: "short" });
const sameYear = format({ day: "numeric", month: "short" });
const otherYear = format({ day: "numeric", month: "short", year: "numeric" });
const inThisYear = (time: number): boolean => new Date(time).getFullYear() === new Date().getFullYear();

/** "Today", "Yesterday", "Saturday 4 Oct", "4 Oct 2025" */
export function dayTitle(time: number): string {
  const ago = dayNumber(Date.now()) - dayNumber(time);
  return ago === 0 ? t("Today") : ago === 1 ? t("Yesterday") : inThisYear(time) ? longDay.format(time) : date(time);
}

/** "3 passes, 2 fails, 4 left early" */
const outcomes = ({ passes, fails, quits, retries }: Pick<Sitting, "passes" | "fails" | "quits" | "retries">): string => [
  passes && tn(passes, "{n} pass", "{n} passes"), fails && tn(fails, "{n} fail", "{n} fails"), quits + retries && t("{n} left early", { n: num(quits + retries) }),
].filter(Boolean).join(", ");
const heading = (text: string): string => `<h3 class="label-caps hist-title">${text}</h3>`;

export class Week {
  private monday = weekStart(Date.now());
  /** by the Monday of their week */
  private readonly tries = new Map<number, SitTry[]>();
  /** when the one that's open began */
  private open: number | null = null;
  /** how the skills grew, by keys; worked out anew when what they're from is another */
  private grown: { from: unknown[]; byKeys: Map<number, SkillPoint[]> } = { from: [], byKeys: new Map() };

  constructor(private readonly again: () => void) {}

  /** A try just ended, or it's looked at again. */
  tried({ started }: Pick<Attempt, "started"> = { started: Date.now() }): void {
    this.tries.delete(weekStart(started));
  }

  click(target: Element): boolean {
    const step = target.closest<HTMLElement>("[data-week]")?.dataset.week;
    const sitting = target.closest<HTMLElement>("[data-sitting]");
    if (step) {
      this.monday = +step ? weekShift(this.monday, +step) : weekStart(Date.now());
      this.open = null;
    } else if (sitting) {
      const start = +sitting.dataset.sitting!;
      const fromChart = sitting.matches(".day-line *");
      this.open = this.open === start && !fromChart ? null : start;
      if (fromChart) requestAnimationFrame(() => document.querySelector(".sitting.open")?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    } else return false;
    this.again();
    return true;
  }

  private async load(monday: number): Promise<void> {
    const before = weekShift(monday, -1);
    const all = await api.triesBetween(before, weekShift(monday, 1)).catch((): SitTry[] => []);
    this.tries.set(before, all.filter(({ started }) => started < monday));
    this.tries.set(monday, all.filter(({ started }) => started >= monday));
  }

  draw(history: History, plays: Play[], mode: number): Drawn {
    const from = this.monday;
    const [before, to] = [weekShift(from, -1), weekShift(from, 1)];
    const bar = weekBar(from, from > weekStart(plays.at(-1)?.date ?? Date.now()));
    const [tries, earlier] = [this.tries.get(from), this.tries.get(before)];
    if (!tries || !earlier) {
      void this.load(from).then(() => this.monday === from && this.again());
      return { rows: [], html: `${bar}<div class="skeleton" style="height:280px"></div>` };
    }
    const length = ({ map, beatmap }: Play): number | null => {
      const i = mapIndexOf(map);
      return (i !== undefined ? store.snap!.maps[i].length : beatmap !== undefined ? history.beatmaps[beatmap]?.length : 0) || null;
    };
    const played = (some: SitTry[], start: number, end: number): Sitting[] => sittings(sitEvents(plays, some.filter(ofMode(mode)), length, start, end));
    const list = played(tries, from, to);
    if (!list.length) {
      const title = from === weekStart(Date.now()) ? t("Nothing played this week yet") : t("Nothing played that week");
      return { rows: [], html: bar + empty("clock", title, t("Every map you play shows up here in sittings, with the time it took and what it did for your skills.")) };
    }
    const rows: Played[] = [];
    const html = `
      ${bar}
      ${weekFigures(list, weekSum(played(earlier, before, from)).playing)}
      ${heading(t("When you played"))}
      ${week(list, from)}
      ${this.skills(history, list, mode, from, to)}
      ${this.goals(history, mode, from, to)}
      ${heading(t("Sittings"))}
      ${[...list].reverse().map((one) => this.sitting(one, rows)).join("")}
      ${tries.some(ofMode(mode)) ? "" : `<p class="hist-note">${t("Fails and restarts count too while osu!mate follows osu! through tosu (Settings, While you play).")}</p>`}`;
    return { rows, html };
  }

  /** One of them, and its maps if it's open, which are added to the rows. */
  private sitting(one: Sitting, rows: Played[]): string {
    const { start, end, playing, events, maps } = one;
    const open = this.open === start;
    const map = ({ events: all, passes, best }: ReturnType<typeof mapsOf>[number]): string => {
      const [{ map: id, beatmap, mode }] = all;
      const played = { map: id, beatmap, mode, beatmapId: (best ?? all.find(({ play }) => play)?.play)?.beatmapId, play: best };
      return playedRow(played, rows.push(played) - 1, { before: gradeCell(best), after: `
        <span class="played-count num">${tn(all.length, "<b>{n}</b> try", "<b>{n}</b> tries")}</span>
        <span class="played-count num">${tn(passes, "<b>{n}</b> pass", "<b>{n}</b> passes")}</span>
        <span class="played-acc num">${best ? pct(best.acc) : ""}</span>` });
    };
    return `
      <div class="sitting${open ? " open" : ""}">
        <button type="button" data-sitting="${start}" aria-expanded="${open}">
          <span><b>${esc(dayTitle(start))}</b> <span class="num">${timeOfDay(start)}–${timeOfDay(end)}</span></span>
          <b class="num">${spent(playing)}</b>
          <span><span class="num">${tn(events.length, "<b>{n}</b> try", "<b>{n}</b> tries")}</span> · ${outcomes(one)}</span>
          <span class="num">${tn(maps, "{n} difficulty", "{n} difficulties")}</span>
          ${icon("chevron-down")}
        </button>
        ${open ? `<div class="sitting-maps">${mapsOf(events).map(map).join("")}</div>` : ""}
      </div>`;
  }

  private grew({ plays }: History, keys: number): SkillPoint[] {
    const { maps } = store.snap!;
    const from = [plays, maps, leftOutNow()];
    if (from.some((one, i) => one !== this.grown.from[i])) this.grown = { from, byKeys: new Map() };
    const known = this.grown.byKeys.get(keys) ?? skillHistory(plays, mapIndexOf, maps, keys, leftOutNow());
    this.grown.byKeys.set(keys, known);
    return known;
  }

  /** In osu!mania: which went up. */
  private skills(history: History, list: Sitting[], mode: number, from: number, to: number): string {
    if (mode >= 0 && mode !== MANIA) return "";
    const maps = list.flatMap(({ events }) => events).filter((event) => event.mode === MANIA && event.outcome === "pass")
      .map(({ map }) => store.snap!.maps[mapIndexOf(map) ?? -1]).filter((map) => map?.mode === MANIA);
    const cards = [...new Set(maps.map(keysOf))].sort((a, b) => a - b).flatMap((keys) => skillsMoved(this.grew(history, keys), from, to).map(({ index, before, after }) => `
      <div class="panel moved">
        <span>${esc(index ? SKILL_LABEL[SKILLSETS[index - 1]] : skillName("overall"))} ${keys}K</span>
        <span class="num">${before === null ? "" : `${fixed(before, 2)} → `}<b>${fixed(after, 2)}</b></span>
        <strong class="num">${before === null ? t("new") : `+${fixed(after - before, 2)}`}</strong>
      </div>`));
    return cards.length ? `${heading(t("Skills that went up"))}<div class="moved-all">${cards.join("")}</div>` : "";
  }

  /** Where a goal was before the week, and after it; null if it isn't about this ruleset. */
  private moved(goal: Goal, history: History, mode: number, from: number, to: number): [before: number | null, after: number | null] | null {
    if (goal.kind === "skill") {
      const points = mode < 0 || mode === MANIA ? this.grew(history, goal.keys) : null;
      const at = (time: number): number | null => valuesAt(points!, time)?.[goal.skillset === "overall" ? 0 : SKILLSETS.indexOf(goal.skillset) + 1] ?? null;
      return points && [at(from), at(to)];
    }
    if (goal.kind === "chart") {
      const map = store.snap!.maps[mapIndexOf(goal.map) ?? -1];
      const until = (time: number): number | null => bestAcc(history.plays.filter((play) => play.date < time), goal);
      return map && !ofMode(mode)(map) ? null : [until(from), until(to)];
    }
    // nobody knows what these were at another time, only when they were reached
    return goal.kind === "profile" && (mode < 0 || goal.ruleset === RULESETS[mode]) ? [null, null] : null;
  }

  private goals(history: History, mode: number, from: number, to: number): string {
    const all = goalsNow();
    if (!all) loadGoals().catch(() => {});
    const cards = (all ?? []).flatMap((goal) => {
      const values = goal.created < to && !(goal.done && goal.done < from) ? this.moved(goal, history, mode, from, to) : null;
      if (!values) return [];
      const [before, after] = values;
      const reached = !!goal.done && goal.done < to;
      if (!reached && (after === null || (before !== null && after <= before + 1e-9))) return [];
      const far = (value: number | null): number => (value === null ? 0 : progress({ ...goal, done: undefined }, value));
      const was = before === null ? "" : `${esc(goalValue(goal, before))} → `;
      return `
        <div class="panel moved-goal${reached ? " done" : ""}" style="--before:${far(before)};--after:${reached ? 1 : far(after)}">
          <span>${icon(reached ? "check" : "flag")}<b>${esc(goalTitle(goal))}</b></span><i></i>
          <span class="num">${reached ? t("Reached") : was + esc(goalValue(goal, after!))}<span>${esc(goalTarget(goal))}</span></span>
        </div>`;
    });
    return cards.length ? `${heading(t("Goals that came closer"))}<div class="moved-all">${cards.join("")}</div>` : "";
  }
}

/** Which week it is, and the way to the others. */
function weekBar(monday: number, earlier: boolean): string {
  const now = weekStart(Date.now());
  const days = (inThisYear(monday) ? sameYear : otherYear).formatRange(monday, dayShift(monday, 6));
  const name = monday === now ? t("This week") : monday === weekShift(now, -1) ? t("Last week") : "";
  const step = (by: number, label: string, on: boolean): string =>
    `<button class="icon-btn" type="button" data-week="${by}" data-tip="${label}" aria-label="${label}"${on ? "" : " disabled"}>${icon(by < 0 ? "chevron-left" : "chevron-right")}</button>`;
  return `
    <div class="week-bar">
      ${step(-1, t("The week before"), earlier)}<b>${esc(name || days)}</b>${name && `<span class="num">${esc(days)}</span>`}${step(1, t("The week after"), monday < now)}
      ${name ? "" : `<button class="btn btn-ghost btn-sm" type="button" data-week="0">${t("This week")}</button>`}
    </div>`;
}

/** `before`: how long was played the week before, ms */
function weekFigures(list: Sitting[], before: number): string {
  const sum = weekSum(list);
  const more = sum.playing - before;
  const compared = !before ? t("nothing the week before") : Math.abs(more) < 300_000 ? t("about as much as the week before")
    : more > 0 ? t("{time} more than the week before", { time: spent(more) }) : t("{time} less than the week before", { time: spent(-more) });
  const [favourite] = mapsOf(list.flatMap(({ events }) => events));
  return figures([
    figure(t("Time played"), spent(sum.playing), compared),
    figure(t("Sittings"), num(sum.sittings), tn(sum.days, "on {n} day, longest {time}", "on {n} days, longest {time}", { time: spent(sum.longest) })),
    figure(t("Tries"), num(sum.tries), outcomes(sum)),
    figure(t("Difficulties"), num(sum.maps), favourite.events.length > 1 ? t("most: {title}", { title: esc(lookOf(favourite.events[0]).title) }) : ""),
  ]);
}

/** Each day from midnight to midnight, with the sittings on it. */
function week(list: Sitting[], monday: number): string {
  const today = dayNumber(Date.now());
  const line = (played: number, i: number): string => {
    const [from, to] = [dayShift(monday, i), dayShift(monday, i + 1)];
    const place = (time: number): number => (100 * (Math.min(to, Math.max(from, time)) - from)) / (to - from);
    const blocks = list.filter(({ start, end }) => end > from && start < to).map((one) => {
      const { start, end, playing, events, passes } = one;
      const tip = [`${timeOfDay(start)}–${timeOfDay(end)}`, spent(playing), tn(events.length, "{n} try", "{n} tries"), tn(passes, "{n} pass", "{n} passes")].join(" · ");
      return `<b data-sitting="${start}" style="left:${place(start).toFixed(2)}%;width:${(place(end) - place(start)).toFixed(2)}%" data-tip="${esc(tip)}"></b>`;
    });
    const day = dayNumber(from);
    return `<div class="day-line${day === today ? " today" : day > today ? " to-come" : ""}"><span>${esc(shortDay.format(from))}</span><div>${blocks.join("")}</div><span class="num">${played ? spent(played) : ""}</span></div>`;
  };
  return `<div class="panel week">${byDay(list, monday).map(line).join("")}<div class="day-hours num">${[0, 6, 12, 18, 24].map((hour) => `<span>${hour}</span>`).join("")}</div></div>`;
}
