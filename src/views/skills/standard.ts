/* standard.ts: osu!standard on the Skills page. The skills are worked out in Rust (lib/osu-standard.ts), and so are the
 * maps to practise them on (lib/osu-practice.ts). */
import { api, asApiError } from "../../lib/api";
import { compareOsuStandard, computeOsuStandard, type ComputedOsuStandard, type OsuSkillWithPlays, type OsuStandardComparison } from "../../lib/osu-standard";
import { type CompareProgress, remember } from "../../lib/compare";
import { esc, fixed, num, pct } from "../../lib/format";
import { type Goal, goalNow, isStdGoal } from "../../lib/goals";
import { currentContext, goalsNow } from "../../lib/goals-store";
import { historyNow, mapIndexOf, modsText } from "../../lib/history";
import { t, tn } from "../../lib/i18n";
import { osuRecommendations, type OsuPractice, type OsuRecommendation, picksAt } from "../../lib/osu-practice";
import { store } from "../../lib/store";
import type { Play } from "../../lib/types";
import { onlyMine, webMaps } from "../../lib/web-maps";
import { toast } from "../../ui/controls";
import type { GoalPreset } from "../goal-dialog";
import { type Comparing, type Game, type Nothing, type Sheet, type SkillLine, THEN } from "./game";
import { button, practiceHtml } from "./practice";
import { osuMap, ownMap, type Row } from "./rows";

type Asked<T> = { status: "none" } | { status: "loading" } | { status: "error"; error: string } | { status: "ready"; it: T };
const NONE = { status: "none" } as const;

/** so many maps have to show a skill */
const ENOUGH = 5;
const MODS = ["all", "", "DT", "HR", "HD", "HDDT", "HRDT", "HDHR"];
const SHARED = 40;

/** What each skill is, by its id in osu_skills.rs. */
const MEANS: Record<string, string> = {
  "wide-angle-aim": t("Big jumps that open up, more than 90° between them."),
  precision: t("Small circles close together."),
  accuracy: t("Hitting on time when the map makes that hard."),
  "snap-aim": t("Jumps that turn back sharply."),
  "finger-control": t("Rhythms that keep changing."),
  "aim-stamina": t("Jumps that go on for a long time."),
  speed: t("Fast streams and bursts."),
  "density-reading": t("Many circles at once, over each other or crossing."),
  "tapping-stamina": t("Streams that go on for a long time."),
  "slider-control": t("Sliders one has to follow closely."),
  "flow-aim": t("Streams that move across the screen."),
};

export class StandardSkills implements Game {
  readonly name = "osu!standard";
  private own: Asked<ComputedOsuStandard> = NONE;
  private versus: { name: string; progress: CompareProgress | null; asked: Asked<OsuStandardComparison> } | null = null;
  private practice: Asked<OsuPractice> = NONE;
  private mods = "all";
  private all = false;

  constructor(private readonly redraw: () => void) {}

  forget(why: "history" | "library" | "source"): void {
    if (why !== "source") {
      this.own = NONE;
      return;
    }
    // those there are come from the other place
    const again = this.practice.status === "ready" || this.practice.status === "loading";
    this.practice = NONE;
    if (again) this.findPractice();
  }

  // ── the skills ──

  private load(): void {
    const loading: Asked<ComputedOsuStandard> = (this.own = { status: "loading" });
    const done = (next: Asked<ComputedOsuStandard>): void => {
      if (this.own !== loading) return;
      this.own = next;
      this.redraw();
    };
    computeOsuStandard().then((it) => done({ status: "ready", it }), (error: unknown) => done({ status: "error", error: asApiError(error).message }));
  }

  sheet(): Sheet | Nothing | null {
    if (!store.snap) return null;
    if (this.own.status === "none") this.load();
    if (this.own.status === "error") return { title: t("Couldn't work out your osu!standard skills"), about: this.own.error };
    if (this.own.status !== "ready") return null;
    const { skills, overall, trend, summary } = this.own.it;
    if (!summary.analyzedBeatmapCount) {
      return { title: t("Skills come from your osu!standard plays"), about: t("Once you've passed some osu!standard maps that are in your library, you'll see here what you're good at.") };
    }
    const then = trend.findLast(({ date }) => date <= Date.now() - THEN);
    const before = (line: number): number | null => then?.values[line] || null;
    const them = this.versus?.asked.status === "ready" ? this.versus.asked.it : undefined;
    const goals = (goalsNow() ?? []).filter((goal) => goal.kind === "osu-skill" && !goal.done);
    const lines = skills.map((skill, i): SkillLine => {
      const { id, label, value, confidence, best } = skill;
      const other = them?.skills[i];
      const goal = goals.find((one) => one.kind === "osu-skill" && one.skillset === id);
      return {
        id, name: label, about: MEANS[id] ?? "", playsTitle: t("Your best plays for it"),
        value: confidence > 0 ? value : null, before: before(i + 1), goal: goal?.kind === "osu-skill" ? goal.target : null,
        guess: best.length < ENOUGH, notes: notesOf(best.length),
        plays: () => best.flatMap(({ play, worth }) => ownPlay(play, { kind: "strong", text: fixed(worth, 2), tip: t("What this play is worth in {skill}", { skill: label }) })),
        them: them && {
          value: other && other.confidence > 0 ? other.value : null,
          note: other && other.evidence.length < ENOUGH ? t("{count} out of 5 Maps", { count: other.evidence.length }) : "",
          plays: () => (other?.evidence ?? []).flatMap(({ play, worth }) => (them.plays[play] ? [theirPlay(them.plays[play], worth)] : [])),
        },
      };
    });
    const whole: SkillLine = {
      id: "overall", name: t("Overall"), about: t("All eleven skills together."), playsTitle: t("Plays that show the most skills"),
      value: overall, before: before(0), goal: null, notes: [], plays: () => allRound(skills),
      them: them && { value: them.overall, note: "", plays: () => [] },
    };
    return { facts: ["osu!standard", tn(summary.scoreCount, "{n} play rated", "{n} plays rated")], lines: [whole, ...lines], them: them?.player.name, trend: () => trend };
  }

  // ── somebody else ──

  comparing(): Comparing | null {
    if (!this.versus) return null;
    const { name, progress, asked } = this.versus;
    if (asked.status === "error") return { status: "error", name, error: asked.error };
    return asked.status === "ready" ? { status: "ready", name: asked.it.player.name || name, player: asked.it.player, facts: [] } : { status: "loading", name, progress };
  }
  compare(name: string): void {
    const versus: NonNullable<typeof this.versus> = (this.versus = { name, progress: null, asked: { status: "loading" } });
    const tell = (): void => void (this.versus === versus && this.redraw());
    compareOsuStandard(name, (progress) => {
      versus.progress = progress;
      tell();
    }).then((it) => {
      versus.asked = { status: "ready", it };
      if (this.versus === versus) remember(it.player.name || name);
    }, (error: unknown) => {
      const { code, message } = asApiError(error);
      versus.asked = { status: "error", error: message };
      if (code === "cancelled" && this.versus === versus) this.versus = null;
    }).then(tell);
    this.redraw();
  }
  endCompare(): void {
    if (this.versus?.asked.status === "loading") api.cancelCompare().catch(() => {});
    this.versus = null;
    this.redraw();
  }

  // ── goals ──

  owns = isStdGoal;
  goalNow(goal: Goal): number | null {
    if (goal.kind === "osu-skill") {
      const skill = this.own.status === "ready" ? this.own.it.skills.find(({ id }) => id === goal.skillset) : undefined;
      return skill && skill.confidence > 0 ? skill.value : null;
    }
    const context = currentContext();
    return context && goalNow(goal, context);
  }
  goalPreset(line?: string): GoalPreset | null {
    if (this.own.status !== "ready" || line === "overall") return null;
    const stdSkills = this.own.it.skills.map(({ id, label, value, confidence }) => ({ id, label, value, confidence }));
    const weakest = stdSkills.filter(({ confidence }) => confidence > 0).sort((a, b) => a.value - b.value)[0];
    return { kind: "osu-skill", ruleset: "osu", stdSkills, std: line ?? weakest?.id };
  }

  // ── practice ──

  private findPractice(): void {
    if (this.own.status !== "ready") return;
    const loading: Asked<OsuPractice> = (this.practice = { status: "loading" });
    const done = (next: Asked<OsuPractice>): void => {
      if (this.practice !== loading) return;
      this.practice = next;
      this.redraw();
    };
    const played = new Set((historyNow()?.plays ?? []).flatMap(({ beatmapId }) => beatmapId || []));
    osuRecommendations(this.own.it, [...played], (read, all) => {
      const far = document.querySelector(".practice-far");
      if (far && this.practice === loading) far.textContent = `${num(read)} / ${num(all)}`;
    }).then((it) => done({ status: "ready", it }), (error: unknown) => {
      const { code, message } = asApiError(error);
      done(code === "cancelled" ? NONE : { status: "error", error: message });
    });
    this.redraw();
  }
  private get groups(): OsuPractice {
    return this.practice.status === "ready" ? this.practice.it : [];
  }

  practiceHtml(): string {
    const { source } = webMaps(0);
    const note = (text: string): string => `<p class="panel chart-note">${text}</p>`;
    switch (this.practice.status) {
      case "none": return practiceHtml({ source, body: `<div class="panel practice-ask">${button("find", t("Find practice maps"), "compass", "btn-primary")}</div>` });
      case "loading": return practiceHtml({ source, body: note(`${onlyMine() ? t("Reading your maps…") : t("Reading maps from osu!. The first time takes a minute.")} <span class="practice-far num"></span>`) });
      case "error": return practiceHtml({ source, tools: button("find", t("Try again"), "refresh"), body: note(esc(this.practice.error)) });
    }
    const groups = this.groups.flatMap((group) => {
      const picks = picksAt(group, this.mods);
      return picks.length ? [{ id: group.skill, name: group.label, from: group.from, lo: group.lo, hi: group.hi, rows: picks.map((pick) => pickRow(pick, group.from, group.label)) }] : [];
    });
    const name = (mods: string): string => (mods === "all" ? t("Any mods") : mods || t("No mod"));
    const filters = `<div class="practice-mods" role="group" aria-label="${t("Mods")}">${MODS.map((mods) => `<button class="chip-toggle${mods === this.mods ? " active" : ""}" type="button" data-do="mods" data-mods="${mods}" aria-pressed="${mods === this.mods}">${name(mods)}</button>`).join("")}</div>`;
    return practiceHtml({
      source, groups, filters, all: this.all, tools: button("share", t("Share practice list"), "link") + button("find", t("Other maps"), "refresh"),
      body: groups.length ? undefined : note(t("No practice maps found for this. Try another mod, or look again.")),
    });
  }
  moreHtml = (): string => "";

  act(what: string, el: HTMLElement): void {
    if (what === "find") return this.findPractice();
    if (what === "share") return this.share();
    if (what === "all") this.all = !this.all;
    if (what === "mods") this.mods = el.dataset.mods!;
    this.redraw();
  }
  private share(): void {
    const maps = this.groups.flatMap((group) => picksAt(group, this.mods)).slice(0, SHARED);
    if (!maps.length) return void toast(t("No practice maps match those filters."));
    const lines = maps.map(({ artist, title, version, setId, mods }) => `- [${artist} - ${title} [${version}]](https://osu.ppy.sh/beatmapsets/${setId})${mods.length ? ` +${mods.join("")}` : ""}`);
    navigator.clipboard.writeText([t("osu! practice list"), ...lines].join("\n")).then(
      () => toast(t("Practice links copied"), { kind: "success" }),
      () => toast(t("Couldn't access the clipboard"), { kind: "danger" }),
    );
  }
}

function notesOf(maps: number): SkillLine["notes"] {
  return maps >= ENOUGH ? [] : [{ text: t("{count} out of 5 Maps", { count: maps }), tip: t("Five different maps confirm this skill. Missing maps count as zero.") }];
}

function ownPlay(play: Play, last: Row["cells"][number]): Row[] {
  const place = mapIndexOf(play.map);
  const map = place === undefined ? undefined : store.snap?.maps[place];
  return map ? [{ ...ownMap(map, place!), about: esc(map.version), cells: [{ kind: "mods", text: esc(modsText(play)) }, { kind: "dim", text: pct(play.acc) }, last] }] : [];
}
/** Those that are among the best for the most skills. */
function allRound(skills: OsuSkillWithPlays[]): Row[] {
  const shows = new Map<Play, string[]>();
  for (const { label, best } of skills) for (const { play } of best) shows.set(play, [...(shows.get(play) ?? []), label]);
  const most = [...shows].sort(([, a], [, b]) => b.length - a.length).slice(0, ENOUGH);
  return most.flatMap(([play, names]) => ownPlay(play, { kind: "strong", text: tn(names.length, "{n} skill", "{n} skills"), tip: names.join(", ") }));
}
function theirPlay(play: OsuStandardComparison["plays"][number], worth: number): Row {
  const where = osuMap(play);
  return {
    ...where, about: esc(play.version) + (where.map === undefined ? ` · ${t("not in your library")}` : ""),
    cells: [{ kind: "mods", text: esc(play.mods.join(" ")) }, { kind: "dim", text: pct(play.acc) }, { kind: "strong", text: fixed(worth, 2) }],
  };
}
function pickRow(pick: OsuRecommendation, from: number | null, skill: string): Row {
  return {
    ...osuMap(pick), about: esc(`${(store.prefs.unicode && pick.artistUnicode) || pick.artist} · ${pick.version}`),
    cells: [
      { kind: "mods", text: esc(pick.mods.join("")) || t("No mod") },
      { kind: "dim", text: fixed(pick.value, 2), tip: t("What it asks for in {skill}", { skill }) },
      { kind: "good", text: `+${fixed(Math.max(0, pick.after - (from ?? 0)), 2)}`, tip: t("What a clean pass would add") },
    ],
  };
}
