/* goal-dialog.ts: setting a goal: a skill, an accuracy on a chart, or osu!'s pp or rank. It suggests one that's a step
 * further than the player is. */
import { asApiError } from "../lib/api";
import { displayTitle, esc, fixed, pct } from "../lib/format";
import { goalNow, type GoalSkill, type GoalSpec, goalValue, isReached, RULESET_LABEL, RULESETS, type Ruleset, skillName, suggestTarget } from "../lib/goals";
import { addGoal, currentContext } from "../lib/goals-store";
import { historyNow, mapIndexOf } from "../lib/history";
import { t } from "../lib/i18n";
import { FEW_PLAYS, keyModes, SKILLSETS } from "../lib/skills";
import { store } from "../lib/store";
import { RATE_MAX, RATE_MIN, RATE_STEP } from "../player";
import { attachSegIndicator, createSelect, openDialog, toast } from "../ui/controls";
import { icon } from "../ui/icons";

type Kind = GoalSpec["kind"];

/** What it's about when it opens. */
export interface GoalPreset {
  kind?: Kind;
  keys?: number;
  skillset?: GoalSkill;
  /** a difficulty of the library, and how fast */
  mapIdx?: number;
  rate?: number;
  /** the skills of osu!standard; those without confidence aren't known yet */
  stdSkills?: { id: string; label: string; value: number; confidence: number }[];
  /** the one of them it begins with */
  std?: string;
  /** pp and rank only of this one */
  ruleset?: Ruleset;
}

interface Choice {
  kind: Kind;
  keys: number;
  skillset: GoalSkill;
  std: string;
  ruleset: Ruleset;
  metric: "pp" | "rank";
  rate: number;
}

/** How the target of a kind is written, how far one step goes, and what's wrong with it. */
interface Unit {
  before?: string;
  after?: string;
  show(value: number): string;
  read(typed: number): number;
  step(value: number): number;
  wrong(value: number): string | false;
}
const plain = { show: (value: number) => fixed(value, 2), read: (typed: number) => typed, step: () => 0.25 };
const UNITS: Record<"skill" | "osu-skill" | "chart" | "pp" | "rank", Unit> = {
  skill: { ...plain, wrong: (value) => (value <= 0 || value > 50) && t("A skill between 0 and 50.") },
  "osu-skill": { ...plain, wrong: (value) => value <= 0 && t("A positive skill rating.") },
  chart: { after: "%", show: (value) => fixed(value * 100, 1), read: (typed) => typed / 100, step: () => 0.005, wrong: (value) => (value <= 0.5 || value > 1) && t("An accuracy between 50% and 100%.") },
  pp: { after: "pp", show: (value) => String(Math.round(value)), read: Math.round, step: () => 50, wrong: (value) => value < 1 && t("Some pp above 0.") },
  rank: { before: "#", show: (value) => String(Math.round(value)), read: Math.round, step: (value) => 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, value))) - 1), wrong: (value) => value < 1 && t("A rank from #1.") },
};

export function openGoalDialog(preset: GoalPreset = {}): void {
  const { snap, prefs } = store;
  const history = historyNow();
  const map = snap?.maps[preset.mapIdx ?? -1];
  const std = preset.kind === "osu-skill" ? preset.stdSkills ?? [] : null;
  const played = history && snap ? keyModes(history.plays, mapIndexOf, snap.maps).map(({ keys }) => keys) : [];
  const keyCounts = played.length ? played : [4];
  // osu! says pp and rank only of rulesets that were played
  const known = RULESETS.filter((name) => history?.stats[name]?.pp && (!preset.ruleset || name === preset.ruleset));
  const usual: Ruleset = std ? "osu" : "mania";

  const chosen: Choice = {
    kind: preset.kind ?? (map ? "chart" : "skill"),
    keys: keyCounts.includes(preset.keys ?? 0) ? preset.keys! : keyCounts[0],
    skillset: preset.skillset ?? "overall",
    std: preset.std ?? (std?.find(({ confidence }) => confidence > 0) ?? std?.[0])?.id ?? "",
    ruleset: preset.ruleset ?? (known.includes(usual) || !known.length ? usual : known[0]),
    metric: "pp",
    rate: preset.rate ?? 1,
  };
  const kinds: [Kind, string, boolean][] = [
    ...(std ? [["osu-skill", t("Skillset"), true] as [Kind, string, boolean]] : [["skill", t("Skill"), true] as [Kind, string, boolean]]),
    ...(map && !std ? [["chart", t("This chart"), true] as [Kind, string, boolean]] : []),
    ["profile", t("osu! profile"), known.length > 0],
  ];

  const dialog = openDialog({
    title: t("New goal"), name: "goal-new", yes: { label: t("Set goal"), run: () => void save() },
    html: `
      <div class="seg-pill" role="group" aria-label="${t("Kind of goal")}">${kinds.map(([kind, label, can]) => `<button type="button" data-kind="${kind}"${can ? "" : ` disabled data-tip="${t("Log in with osu! in Settings first")}"`}>${label}</button>`).join("")}</div>
      <div class="goal-what"></div>
      <div class="goal-target">
        <button class="icon-btn" type="button" data-step="-1" aria-label="${t("Less")}">${icon("minus")}</button>
        <label><i></i><input type="text" inputmode="decimal" spellcheck="false" autocomplete="off" aria-label="${t("Target")}"><i></i></label>
        <button class="icon-btn" type="button" data-step="1" aria-label="${t("More")}">${icon("plus")}</button>
      </div>
      <p class="goal-now" role="status"></p>`,
  });
  const { body, yes } = dialog;
  const [bar, what] = body.children as unknown as HTMLElement[];
  const field = body.querySelector("input")!;
  const now = body.querySelector<HTMLElement>(".goal-now")!;

  const unit = (): Unit => UNITS[chosen.kind === "profile" ? chosen.metric : chosen.kind];
  const goal = (target: number): GoalSpec => {
    const { kind, keys, skillset, ruleset, metric, rate } = chosen;
    switch (kind) {
      case "skill": return { kind, keys, skillset, target };
      case "osu-skill": return { kind, skillset: chosen.std, label: std!.find(({ id }) => id === chosen.std)?.label ?? chosen.std, target };
      case "profile": return { kind, ruleset, metric, target };
      case "chart": {
        const { id, onlineId, version, set } = map!;
        return { kind, map: id, ...(onlineId && { beatmapId: onlineId }), title: displayTitle(snap!.sets[set], prefs.unicode), version, acc: target, rate };
      }
    }
  };
  const current = (): number | null => {
    if (chosen.kind === "osu-skill") {
      const skill = std!.find(({ id }) => id === chosen.std);
      return skill?.confidence ? skill.value : null;
    }
    const context = currentContext();
    return context && goalNow(goal(0), context);
  };
  const typed = (): number | null => {
    const value = parseFloat(field.value.replace(",", ".").replace(/[^\d.]/g, ""));
    return Number.isFinite(value) ? unit().read(value) : null;
  };

  function standing(is: number | null): string {
    const { kind, keys, rate } = chosen;
    if (kind === "chart") return is === null ? t("Not passed at {rate}× or faster yet", { rate: fixed(rate, 2) }) : t("Your best at {rate}× or faster: {acc}", { rate: fixed(rate, 2), acc: pct(is) });
    if (is === null) return kind === "skill" ? t("No {keys}K passes rated yet", { keys }) : kind === "profile" ? t("Nothing from osu! yet") : t("Nothing yet");
    const value = goalValue(goal(0), is);
    const few = kind === "skill" && (currentContext()?.skillsFor(keys).plays ?? 0) < FEW_PLAYS;
    return few ? t("Now {value}, still filling up", { value }) : t("Now {value}", { value });
  }
  function check(): void {
    const is = current();
    const target = typed();
    const wrong = target === null ? t("Type a target.") : unit().wrong(target) || (isReached(goal(target), is) && t("You're there already: aim higher."));
    now.innerHTML = `<span>${esc(standing(is))}</span>${wrong ? `<span class="wrong">${esc(wrong)}</span>` : ""}`;
    yes!.disabled = !!wrong;
  }
  const set = (value: number): void => {
    field.value = unit().show(value);
    check();
  };

  /** Another kind, or something else about it: a new suggestion too. */
  function choose(change: Partial<Choice> = {}): void {
    Object.assign(chosen, change);
    const { kind, metric, rate } = chosen;
    for (const button of bar.querySelectorAll<HTMLElement>("[data-kind]")) button.classList.toggle("active", button.dataset.kind === kind);
    const select = <T extends string>(options: [T, string][], value: T, name: string, take: (value: T) => Partial<Choice>): HTMLElement =>
      createSelect(options.map(([one, label]) => ({ value: one, label })), value, (one) => choose(take(one)), { prefix: name }).el;
    if (kind === "osu-skill") what.replaceChildren(select(std!.map(({ id, label }) => [id, label]), chosen.std, t("Skillset"), (one) => ({ std: one })));
    else if (kind === "skill") {
      what.replaceChildren(
        select((["overall", ...SKILLSETS] as GoalSkill[]).map((name) => [name, skillName(name)]), chosen.skillset, t("Skillset"), (skillset) => ({ skillset })),
        select(keyCounts.map((keys) => [String(keys), `${keys}K`]), String(chosen.keys), t("Keys"), (keys) => ({ keys: +keys })),
      );
    } else if (kind === "profile") {
      what.innerHTML = `<div class="seg-pill">${(["pp", "rank"] as const).map((one) => `<button type="button" data-metric="${one}"${one === metric ? ` class="active"` : ""}>${one === "pp" ? "pp" : t("Rank")}</button>`).join("")}</div>`;
      if (known.length > 1) what.prepend(select(known.map((name) => [name, RULESET_LABEL[name]]), chosen.ruleset, t("Mode"), (ruleset) => ({ ruleset })));
      attachSegIndicator(what.querySelector<HTMLElement>(".seg-pill")!);
    } else {
      const step = (by: number, label: string, can: boolean): string => `<button class="icon-btn sm" type="button" data-rate="${by}" aria-label="${label}"${can ? "" : " disabled"}>${icon(by < 0 ? "minus" : "plus")}</button>`;
      what.innerHTML = `
        <div class="goal-map"><b>${esc(displayTitle(snap!.sets[map!.set], prefs.unicode))}</b><span>${esc(map!.version)}</span></div>
        <div class="goal-rate" data-tip="${t("Plays at this rate or faster count")}">${step(-1, t("Slower"), rate > RATE_MIN + 1e-6)}<b class="num">${fixed(rate, 2)}×</b>${step(1, t("Faster"), rate < RATE_MAX - 1e-6)}</div>`;
    }
    const [before, after] = body.querySelectorAll<HTMLElement>(".goal-target i");
    before.textContent = unit().before ?? "";
    after.textContent = unit().after ?? "";
    set(suggestTarget(kind === "profile" ? metric : kind, current()));
  }

  async function save(): Promise<void> {
    const target = typed();
    if (target === null) return;
    yes!.disabled = true;
    try {
      await addGoal(goal(target));
      dialog.close();
    } catch (error) {
      toast(t("Couldn't save the goal: {error}", { error: asApiError(error).message }), { kind: "danger" });
      yes!.disabled = false;
    }
  }

  body.addEventListener("click", ({ target }) => {
    const { kind, metric, rate, step } = (target as Element).closest<HTMLElement>("[data-kind], [data-metric], [data-rate], [data-step]")?.dataset ?? {};
    if (kind && kind !== chosen.kind) choose({ kind: kind as Kind });
    else if (metric && metric !== chosen.metric) choose({ metric: metric as Choice["metric"] });
    else if (rate) choose({ rate: Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round((chosen.rate + +rate * RATE_STEP) * 100) / 100)) });
    else if (step) {
      const value = typed() ?? suggestTarget(chosen.kind === "profile" ? chosen.metric : chosen.kind, current());
      set(Math.min(chosen.kind === "chart" ? 1 : Infinity, Math.max(0, value + +step * unit().step(value))));
    }
  });
  field.addEventListener("input", check);
  choose();
  attachSegIndicator(bar);
  setTimeout(() => field.select(), 30);
}
