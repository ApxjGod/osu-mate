/* goals.ts: the player's goals on the Skills page: those that are still open, how far each is, and those reached. */
import { asApiError } from "../../lib/api";
import { esc, num, relativeTime } from "../../lib/format";
import { type Goal, goalTarget, goalTitle, goalValue, progress } from "../../lib/goals";
import { goalsNow, removeGoal } from "../../lib/goals-store";
import { mapIndexOf } from "../../lib/history";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import { type MenuEntry, openMenu, toast } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { openSet } from "../actions";
import type { Game } from "./game";
import { button } from "./practice";

const mapOf = (goal: Goal): number | undefined => (goal.kind === "chart" ? mapIndexOf(goal.map) : undefined);
const menuButton = `<button class="icon-btn sm" type="button" data-do="goal-menu" aria-label="${t("More for this goal")}">${icon("more")}</button>`;

/** `done`: those that were reached are shown too. */
export function goalsHtml(game: Game, done: boolean): string {
  const goals = goalsNow()?.filter((goal) => game.owns(goal));
  if (!goals) return "";
  const open = goals.filter((goal) => !goal.done);
  const reached = goals.filter((goal) => goal.done).sort((a, b) => b.done! - a.done!);
  return `
    <section class="section skill-goals">
      <header class="skill-section"><div><h2 class="section-title">${t("Goals")}${open.length ? ` <span class="section-count">${num(open.length)}</span>` : ""}</h2>${open.length ? "" : `<p>${t("What do you want to get better at? It can be a skill, an accuracy or a rank.")}</p>`}</div>
        <div>${reached.length ? button("goals-done", done ? t("Hide reached") : t("Reached {n}", { n: num(reached.length) }), "check") : ""}${button("goal-new", t("New goal"), "plus", "")}</div></header>
      ${open.length ? `<div class="goal-cards">${open.map((goal) => cardHtml(goal, game.goalNow(goal))).join("")}</div>` : ""}
      ${done && reached.length ? `<div class="panel skill-out">${reached.map(doneHtml).join("")}</div>` : ""}
    </section>`;
}

function cardHtml(goal: Goal, now: number | null): string {
  const map = mapOf(goal);
  const share = progress(goal, now);
  const standing = now !== null ? t("{value} now", { value: esc(goalValue(goal, now)) }) : goal.kind === "chart" ? t("Not passed yet") : t("Nothing yet");
  return `
    <div class="panel goal-card" data-goal="${goal.id}"${map === undefined ? "" : ` data-map="${map}" role="button" tabindex="0"`}>
      <span class="goal-ring num" style="--p:${share.toFixed(3)}">${Math.floor(share * 100)}%</span>
      <span class="skill-song"><b>${esc(goalTitle(goal))}</b><span class="num">${standing} · ${t("Goal: {value}", { value: esc(goalTarget(goal)) })}</span></span>${menuButton}
    </div>`;
}
const doneHtml = (goal: Goal): string => `
  <div data-goal="${goal.id}">${icon("check")}<b>${esc(goalTitle(goal))}</b><span class="num">${esc(goalTarget(goal))}</span><span data-tip="${t("Set {when}", { when: relativeTime(goal.created) })}">${t("reached {when}", { when: relativeTime(goal.done!) })}</span>${menuButton}</div>`;

/** `show`: shows a number of keys. */
export function goalMenu(id: string, at: Element, show: (keys: number) => void): void {
  const goal = goalsNow()?.find((one) => one.id === id);
  if (!goal) return;
  const map = mapOf(goal);
  const entries: (MenuEntry | false)[] = [
    map !== undefined && { label: t("Open beatmap"), icon: "library", action: () => openSet(store.snap!.maps[map].set, map) },
    goal.kind === "skill" && { label: t("Show {keys}K skills", { keys: goal.keys }), icon: "radar", action: () => show(goal.keys) },
    { label: t("Delete goal"), icon: "trash", action: () => void removeGoal(id).catch((error: unknown) => toast(t("Couldn't delete the goal: {error}", { error: asApiError(error).message }), { kind: "danger" })) },
  ];
  openMenu(at, entries.filter((entry) => entry !== false), { minWidth: 200 });
}
