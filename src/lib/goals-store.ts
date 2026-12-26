/* goals-store.ts: the player's goals (goals.ts). They're looked at again whenever there are new plays; one that's
 * reached stays that way, even if the number goes down again. */
import { api, asApiError } from "./api";
import { type Goal, goalContext, type GoalContext, goalNow, type GoalSpec, goalTarget, goalTitle, isReached, isRetired, STD_SKILL_CURVE_SCALE } from "./goals";
import { historyEvents, historyNow, loadHistory, mapIndexOf } from "./history";
import { t } from "./i18n";
import { leftOutNow } from "./skills-left-out";
import { Emitter, events, store } from "./store";
import { toast } from "../ui/controls";

/** `reached`: what to say about it */
export const goalEvents = new Emitter<{ goals: Goal[]; reached: string }>();

let goals: Goal[] | null = null;
let loading: Promise<Goal[]> | null = null;
let started = false;

/** Null until they're loaded. */
export const goalsNow = (): Goal[] | null => goals;
function change(next: Goal[]): void {
  goals = next;
  goalEvents.emit("goals", next);
}
const complain = (doing: string) => (error: unknown): void => console.warn(`[goals] ${doing}:`, asApiError(error).message);

export function loadGoals(): Promise<Goal[]> {
  loading ??= api.getGoals().then((all) => {
    change(all.filter((goal) => !isRetired(goal)));
    look();
    return goals!;
  }).catch((error: unknown) => {
    // the next one who asks tries again
    loading = null;
    throw error;
  });
  return loading;
}

/** Null as long as the plays or the library aren't there. */
export function currentContext(): GoalContext | null {
  const history = historyNow();
  return history && store.snap ? goalContext(history, store.snap.maps, mapIndexOf, leftOutNow()) : null;
}

export async function addGoal(spec: GoalSpec): Promise<Goal> {
  const context = currentContext();
  const goal: Goal = {
    ...spec,
    ...(spec.kind === "osu-skill" && { scale: STD_SKILL_CURVE_SCALE }),
    id: crypto.randomUUID(),
    created: Date.now(),
    start: context && goalNow(spec, context),
  };
  await api.putGoal(goal);
  change([...(goals ?? []), goal]);
  return goal;
}
export async function removeGoal(id: string): Promise<void> {
  await api.deleteGoal(id);
  change((goals ?? []).filter((goal) => goal.id !== id));
}

/** Finds those that have been reached. */
function look(): void {
  const context = currentContext();
  if (!goals || !context) return;
  const done = Date.now();
  const reached = goals.filter((goal) => !goal.done && isReached(goal, goalNow(goal, context))).map((goal) => ({ ...goal, done }));
  if (!reached.length) return;
  change(goals.map((goal) => reached.find(({ id }) => id === goal.id) ?? goal));
  for (const goal of reached) {
    const words = t("Goal reached: {goal}, {target}", { goal: goalTitle(goal), target: goalTarget(goal) });
    toast(words, { kind: "success", timeout: 8000 });
    goalEvents.emit("reached", words);
    api.putGoal(goal).catch(complain("saving one"));
  }
}

export function initGoals(): void {
  if (started) return;
  started = true;
  historyEvents.on("history", look);
  events.on("library", look);
  events.on("prefs", (changed) => {
    if (!("skillsLeftOut" in changed)) return;
    // what's left out isn't in the skills
    change(goals ?? []);
    look();
  });
  loadGoals().then((all) => {
    // without the plays nothing could be reached
    if (all.some(({ done }) => !done)) loadHistory().catch(() => {});
  }, complain("loading them"));
}
