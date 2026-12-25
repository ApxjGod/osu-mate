/* skills.ts — how good you are at osu!mania, the way Etterna measures it (see lib/skills.ts): your
 * overall and the seven skillsets on a radar, now and 90 days ago, per skillset the plays behind
 * the number, the player's goals, and charts from the library to practice the weakest ones on, by
 * their MSD. Another player's skills can be put next to yours (lib/compare.ts): their polygon on
 * the radar, their value and best plays per skillset, their charts to practice on.
 */
import { api, asApiError, thumbUrl } from "../lib/api";
import { compareEvents, compareNow, compareWith, endCompare, progressShare, progressText, recentPlayers, type ComparedChart } from "../lib/compare";
import { goalNow, goalTarget, goalTitle, goalValue, isStdGoal, progress, skillName, suggestTarget, type Goal, type GoalContext, type GoalSkill } from "../lib/goals";
import { addGoal, currentContext, goalEvents, goalsNow, loadGoals, removeGoal } from "../lib/goals-store";
import { displayTitle, esc, fixed, num, pct, relativeTime } from "../lib/format";
import { historyEvents, historyNow, loadHistory, mapIndexOf, modsText, playWhen } from "../lib/history";
import {
  easiestAim, bestByChart, bestPerChart, chartKey, FEW_PLAYS, foundVibro, type FoundVibro, keyModes, looksOverrated, MORE_SUGGESTIONS, practice, rateOf, SKILL_LABEL, skillHistory, SKILLSETS, skills, suggest, SUGGESTIONS, TOP,
  type Aim, type Counted, type LeftOut, type MsdRows, type Practice, type SkillPoint, type SkillSheet, type Suggestion,
} from "../lib/skills";
import { countAgain, leaveOut, leftOutList, leftOutNow } from "../lib/skills-left-out";
import {
  compareOsuStandard,
  computeOsuStandard,
  osuRecommendations,
  type ComparedOsuPlay,
  type ComputedOsuStandard,
  type OsuCompareProgress,
  picksAt, type OsuPractice,
  type OsuPracticeGroup,
  type OsuRecommendation,
  type OsuSkill,
  type OsuSkillWithPlays,
  type OsuStandardComparison,
} from "../lib/osu-standard";
import { osuCoverUrl } from "../lib/api";
import { renderTrend, type TrendRange } from "./skill-trends";
import { similarTo } from "../lib/similar";
import { events, store } from "../lib/store";
import type { History, MapRow, MsdSkill, PatternName, Play } from "../lib/types";
import { attachSegIndicator, openMenu, toast, type MenuEntry } from "../ui/controls";
import { icon } from "../ui/icons";
import { openSet, setMenu } from "./actions";
import { openGoalDialog } from "./goal-dialog";
import { openSkillsHelp } from "./skills-help";
import { asMaps } from "../lib/compare";
import { onlyMine, ownedMap, webEvents, webMaps, webMapsReady } from "../lib/web-maps";
import { mineChip, sourceNote } from "../ui/mine-chip";
import { openImport } from "./import";
import { t, tn } from "../lib/i18n";

/** the comparison polygon: skills as they were this long ago */
const THEN_MS = 90 * 86_400_000;
/** osu!mania charts from osu! read and rated for one round of practice suggestions */
const WEB_CHARTS = 60;
/** skillsets with practice suggestions before "All skillsets" */
const PRACTICE_GROUPS = 3;
/** their charts per practice group, comparing */
const THEIR_PICKS = 3;
/** library charts offered as like one of theirs */
const LIKE_THEIRS = 5;
/** Etterna's reference accuracy: a chart's MSD is what a pass at this Wife% is worth */
const REF_WIFE = 0.93;
/** the hardest part to practice, for skillsets the analysis has a pattern for */
const PATTERN_OF: Partial<Record<MsdSkill, PatternName>> = { stream: "stream", jumpstream: "jumpstream", handstream: "handstream", chordjack: "chordjack", jackspeed: "jacks" };

/** One line of the list: overall or a skillset, with its best plays (and what each is worth in it). */
interface Line {
  key: GoalSkill;
  value: number | null;
  /** skillsets: the plays that carry it (above the rating), and of those the ones that look
   * overrated; overall: none */
  carrying?: number;
  overrated?: number;
  top: (Counted & { worth: number })[];
  /** skillsets: how many passes are behind the skills (whether they've filled up) */
  plays?: number;
}

/** a line's place: 0 overall, then the skillsets */
const lineIndex = (key: GoalSkill): number => (key === "overall" ? 0 : SKILLSETS.indexOf(key) + 1);

const linesOf = (sheet: SkillSheet, charts: Counted[]): Line[] => [
  { key: "overall", value: sheet.overall, top: charts.slice(0, TOP).map((c) => ({ ...c, worth: c.ssr[0] })) },
  ...sheet.skills.map((s): Line => ({ key: s.skillset, value: s.value, carrying: s.carrying, overrated: s.overrated, top: s.top, plays: sheet.plays })),
];

/** The compared player's charts that practise your skillsets (their indices, into `maps`). */
interface TheirPractice {
  name: string;
  charts: ComparedChart[];
  maps: MapRow[];
  picks: Map<MsdSkill, Suggestion[]>;
}

export class SkillsView {
  readonly el: HTMLElement;
  private offs: (() => void)[] = [];
  /** key mode shown (null: the most played) */
  private keys: number | null = null;
  /** lines whose plays are open */
  private open = new Set<string>();
  /** practice: every skillset, not just the weakest; skillsets showing more suggestions */
  private allSkills = false;
  private more = new Set<string>();
  /** goals reached, listed */
  private showReached = false;
  /** the field for a player to compare with is open */
  private entering = false;
  /** what the compare bar shows, so progress only updates its line */
  private barKey = "";
  /** the library's MSD at every rate per key mode (for practice), and the snapshot it indexes */
  private msd = new Map<number, Map<number, MsdRows>>();
  private msdAsked = new Set<number>();
  private msdFor: MapRow[] | null = null;
  /** the last practice plan and what it was worked out from (it takes a moment, and opening a
   * skillset's plays doesn't change it) */
  private planMemo: { plays: Play[]; maps: MapRow[]; rows: Map<number, MsdRows>; keys: number; more: string; leftOut: LeftOut; plan: Practice[] } | null = null;
  /** "Over time": the range shown, and the skills day by day (worked out once per plays) */
  private range: TrendRange = "all";
  /** lines whose graph is open */
  private graphs = new Set<string>();
  private trendMemo: { plays: Play[]; maps: MapRow[]; keys: number; leftOut: LeftOut; points: SkillPoint[] } | null = null;
  /** the game shown: osu!standard (lib/osu-standard) first, or osu!mania (the Etterna skills above) */
  private mode: "mania" | "standard" = "standard";
  /** the osu!standard skills, worked out in the webview (once, until the plays change) */
  private std: { state: "idle" | "loading" | "error" | "done"; result?: ComputedOsuStandard; error?: string; token?: object } = { state: "idle" };
  /** comparing osu!standard with another player */
  private cmp: { state: "idle" | "entering" | "loading" | "error" | "done"; name?: string; progress?: OsuCompareProgress; error?: string; result?: OsuStandardComparison; token?: object } = { state: "idle" };
  /** osu!standard practice recommendations (needs the osu! login) */
  private rec: { state: "idle" | "loading" | "error" | "done"; result?: OsuPractice; error?: string; token?: object } = { state: "idle" };
  /** practice: all skillsets, not just the weakest shown */
  private recAll = false;
  /** osu!mania practice on osu!'s maps: some near your level, rated here (api.rateCharts) */
  private web: { state: "idle" | "loading" | "error" | "done"; keys?: number; charts?: ComparedChart[]; maps?: MapRow[]; error?: string; token?: object } = { state: "idle" };
  private recMods = "all";

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "view skills-view";
    this.el.innerHTML = `
      <header class="view-head skills-head">
        <div>
          <h1 class="view-title">${t("Skills")}</h1>
          <div class="view-sub skills-sub meta-line num"></div>
        </div>
        <div class="skills-tools">
          <div class="seg-pill skills-mode" role="tablist" aria-label="${t("Game")}">
            <button type="button" data-mode="standard" class="active">osu!standard <span class="skills-beta">Beta</span></button>
            <button type="button" data-mode="mania">osu!mania</button>
          </div>
          <div class="seg-pill skills-keys" role="tablist" aria-label="${t("Keys")}"></div>
          ${mineChip()}
          <button class="btn btn-sm skills-compare" type="button">${icon("user")}<span>${t("Compare")}</span></button>
          <button class="icon-btn skills-help-btn" type="button" data-tip="${t("How Skills work")}" aria-label="${t("How Skills work")}">${icon("info")}</button>
        </div>
      </header>
      <div class="compare-bar" hidden></div>
      <div class="skills-body"></div>`;
    this.bind();
    attachSegIndicator(this.el.querySelector<HTMLElement>(".skills-mode")!);
    this.offs.push(
      historyEvents.on("history", () => {
        this.std = { state: "idle" };
        this.render();
      }),
      goalEvents.on("goals", () => this.render()),
      compareEvents.on("compare", (s) => {
        // progress moves the bar along; the rest waits for the answer
        if (s?.status === "loading" && this.barKey.startsWith("loading|")) this.renderBar();
        else this.render();
      }),
      events.on("library", () => {
        this.std = { state: "idle" };
        this.render();
      }),
      events.on("prefs", (p) => {
        if ("onlyMine" in p) {
          // the suggestions on screen came from the other place
          const again = this.rec.state === "done" || this.rec.state === "loading";
          this.rec = { state: "idle" };
          if (again && this.std.state === "done") this.startStdPractice();
          else this.render();
        } else if ("unicode" in p || "skillsLeftOut" in p) this.render();
      }),
      webEvents.on("rows", () => this.render()),
    );
    this.render();
    loadGoals().catch(() => {});
    loadHistory().then(
      () => this.render(),
      () => this.render(),
    );
    if (import.meta.env.DEV) (window as unknown as { __fumenSkills?: SkillsView }).__fumenSkills = this;
  }

  /** Shows one game's skills. */
  showMode(mode: "mania" | "standard"): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.open.clear();
    this.graphs.clear();
    this.render();
  }

  /** Dev only (lib/dev-skills): show the osu!standard tab with fake own + compared skills. */
  devSetStd(std: ComputedOsuStandard, cmp: OsuStandardComparison | null): void {
    this.mode = "standard";
    this.std = { state: "done", result: std };
    this.cmp = cmp ? { state: "done", result: cmp } : { state: "idle" };
    this.render();
  }

  /** The library's MSD at every rate in a key mode, by library index; undefined while it loads. */
  private msdRows(keys: number, maps: MapRow[]): Map<number, MsdRows> | undefined {
    if (this.msdFor !== maps) {
      this.msdFor = maps;
      this.msd.clear();
      this.msdAsked.clear();
    }
    const rows = this.msd.get(keys);
    if (rows || this.msdAsked.has(keys)) return rows;
    this.msdAsked.add(keys);
    api.msdRates(keys).then(
      (byId) => {
        if (this.msdFor !== maps) return;
        const out = new Map<number, MsdRows>();
        for (const [id, r] of Object.entries(byId)) {
          const i = mapIndexOf(id);
          if (i !== undefined && r.length >= 14) out.set(i, r);
        }
        this.msd.set(keys, out);
        this.render();
      },
      () => {
        if (this.msdFor !== maps) return;
        this.msd.set(keys, new Map());
        this.render();
      },
    );
    return undefined;
  }

  private trendFor(plays: Play[], maps: MapRow[], keys: number, leftOut: LeftOut): SkillPoint[] {
    const m = this.trendMemo;
    if (m && m.plays === plays && m.maps === maps && m.keys === keys && m.leftOut === leftOut) return m.points;
    const points = skillHistory(plays, mapIndexOf, maps, keys, leftOut);
    this.trendMemo = { plays, maps, keys, leftOut, points };
    return points;
  }

  private planFor(plays: Play[], maps: MapRow[], rows: Map<number, MsdRows>, keys: number, leftOut: LeftOut, work: () => Practice[]): Practice[] {
    const more = [...this.more].sort().join();
    const m = this.planMemo;
    if (m && m.plays === plays && m.maps === maps && m.rows === rows && m.keys === keys && m.more === more && m.leftOut === leftOut) return m.plan;
    const plan = work();
    this.planMemo = { plays, maps, rows, keys, more, leftOut, plan };
    return plan;
  }

  private render(): void {
    const modeEl = this.el.querySelector<HTMLElement>(".skills-mode")!;
    modeEl.querySelectorAll<HTMLElement>("button").forEach((b) => b.classList.toggle("active", b.dataset.mode === this.mode));
    if (this.mode === "standard") return this.renderStandard();
    const h = historyNow();
    const snap = store.snap;
    const body = this.el.querySelector<HTMLElement>(".skills-body")!;
    const sub = this.el.querySelector<HTMLElement>(".skills-sub")!;
    const keysEl = this.el.querySelector<HTMLElement>(".skills-keys")!;
    // the osu!standard tab hides these; bring them back for osu!mania
    this.el.querySelector<HTMLElement>(".skills-compare")!.hidden = false;
    this.renderBar();
    if (!h || !snap) {
      body.innerHTML = `<div class="skills-loading"><div class="skeleton" style="height:360px"></div></div>`;
      return;
    }
    const cmp = compareNow();
    const them = cmp?.status === "ready" ? cmp : null;
    const theirIndex = (id: string | undefined) => (id === undefined ? undefined : them?.index.get(id));
    const modes = keyModes(h.plays, mapIndexOf, snap.maps);
    // their key modes join yours (after yours)
    if (them) for (const m of keyModes(them.data.plays, theirIndex, them.maps)) if (!modes.some((x) => x.keys === m.keys)) modes.push({ keys: m.keys, plays: 0 });
    const ctx = currentContext();
    if (!modes.length) {
      sub.innerHTML = "";
      keysEl.hidden = true;
      body.innerHTML = `
        <div class="empty-state skills-empty">${icon("radar")}
          <div class="empty-title">${t("Skills come from your osu!mania plays")}</div>
          <div class="empty-sub">${t("osu!mate rates your osu!mania passes the way Etterna does. Once you've passed some 4K to 7K charts that are in your library, you'll see here what you're good at.")}</div>
        </div>
        ${missingHtml(h)}
        ${this.goalsHtml(ctx)}`;
      return;
    }
    const keys = this.keys !== null && modes.some((m) => m.keys === this.keys) ? this.keys : modes[0].keys;
    keysEl.hidden = modes.length < 2;
    const pills = modes.map((m) => `<button type="button" data-keys="${m.keys}" class="${m.keys === keys ? "active" : ""}">${m.keys}K</button>`).join("");
    if (keysEl.dataset.list !== modes.map((m) => m.keys).join()) {
      keysEl.dataset.list = modes.map((m) => m.keys).join();
      keysEl.innerHTML = pills;
      attachSegIndicator(keysEl);
    } else keysEl.querySelectorAll<HTMLElement>("button").forEach((b) => b.classList.toggle("active", +b.dataset.keys! === keys));

    const leftOut = leftOutNow();
    const charts = bestPerChart(h.plays, mapIndexOf, snap.maps, keys, { leftOut });
    const now = skills(charts);
    const thenCharts = bestPerChart(h.plays, mapIndexOf, snap.maps, keys, { until: Date.now() - THEN_MS, leftOut });
    const then = skills(thenCharts);
    // charts touched at all, and passed at all (with mods that don't count too)
    const played = new Set<number>();
    const passed = new Set<number>();
    for (const p of h.plays) {
      const i = p.mode === 3 ? mapIndexOf(p.map) : undefined;
      if (i === undefined) continue;
      played.add(i);
      if (!p.failed) passed.add(i);
    }
    const rows = this.msdRows(keys, snap.maps);
    const plan = rows
      ? this.planFor(h.plays, snap.maps, rows, keys, leftOut, () =>
          practice(now.skills, charts, snap.maps, keys, (i) => rows.get(i), { played, leftOut, shown: (s) => (this.more.has(s) ? MORE_SUGGESTIONS : SUGGESTIONS) }),
        )
      : null;
    // theirs, worked out the same way on their charts (without the ones you left out)
    const theirCharts = them ? bestPerChart(them.data.plays, theirIndex, them.maps, keys, { leftOut }) : null;
    const theirs = theirCharts ? skills(theirCharts) : null;
    const versus = them && theirs && theirCharts ? { name: them.data.player.name, sheet: theirs, lines: linesOf(theirs, theirCharts), charts: them.data.charts } : null;
    const theirPractice = them && plan ? this.theirPractice(plan, charts, them, keys, played) : null;
    const few = now.plays < FEW_PLAYS;
    sub.innerHTML = [`osu!mania ${keys}K`, tn(now.plays, "{n} pass rated", "{n} passes rated"), few ? t("still filling up") : ""]
      .filter(Boolean)
      .map((w) => `<span>${w}</span>`)
      .join("");
    const lines = linesOf(now, charts);
    const before = linesOf(then, thenCharts);
    body.innerHTML = `
      <div class="skills-grid">
        <section class="panel skills-radar">${radar(now, then, this.goalMarks(keys), versus && { name: versus.name, sheet: versus.sheet })}</section>
        <section class="panel skills-list">${lines.map((l, i) => this.row(l, before[i], now.plays, then.plays, versus && { name: versus.name, line: versus.lines[i], plays: versus.sheet.plays, charts: versus.charts })).join("")}</section>
      </div>
      ${missingHtml(h)}
      ${this.goalsHtml(ctx)}
      ${this.practiceHtml(plan, rows, played, passed, theirPractice, plan && this.webPractice(plan, charts, keys, played))}
      ${leftOutHtml(foundVibro(h.plays, mapIndexOf, snap.maps, keys))}`;
    // the graphs that are open, worked out only then
    const graphs = body.querySelectorAll<HTMLElement>(".skill-graph[data-line]");
    if (graphs.length) {
      const points = this.trendFor(h.plays, snap.maps, keys, leftOut);
      for (const g of graphs) {
        const line = Number(g.dataset.line);
        const key = lines[line].key;
        renderTrend(g, points, line, skillName(key), this.range, (r) => {
          this.range = r;
          this.rerender(`.skill[data-skill="${key}"] .trend-range [data-range="${r}"]`);
        });
      }
    }
  }

  /* ---------- osu!standard (lib/osu-standard) ---------- */

  /** Works out the osu!standard skills once, then re-renders if still on that tab. */
  private computeStd(): void {
    const token = {};
    this.std = { state: "loading", token };
    computeOsuStandard().then(
      (result) => {
        if (this.std.token === token) {
          this.std = { state: "done", result, token };
          if (this.mode === "standard") this.render();
        }
      },
      (e: unknown) => {
        if (this.std.token === token) {
          this.std = { state: "error", error: e instanceof Error ? e.message : String(e), token };
          if (this.mode === "standard") this.render();
        }
      },
    );
  }

  /** The compare bar (name entry, progress, or who's compared) for the osu!standard tab. */
  private renderStdBar(): void {
    const bar = this.el.querySelector<HTMLElement>(".compare-bar")!;
    const c = this.cmp;
    if (c.state === "idle") {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    if (c.state === "entering") {
      bar.innerHTML = `
        <div class="cmp-row">
          <input class="cmp-field" type="text" spellcheck="false" placeholder="${t("A player's name")}" value="${esc(c.name ?? "")}" />
          <button class="btn btn-sm btn-primary cmp-go" type="button">${t("Compare")}</button>
          <button class="icon-btn sm cmp-cancel" type="button" aria-label="${t("Cancel")}">${icon("x")}</button>
        </div>`;
      bar.querySelector<HTMLInputElement>(".cmp-field")!.focus();
      return;
    }
    if (c.state === "loading") {
      bar.innerHTML = `
        <div class="cmp-row">
          <span class="cmp-text"><span class="cmp-who">${t("Comparing with {name}", { name: `<b>${esc(c.name ?? "")}</b>` })}</span><span class="cmp-step num">${esc(progressText(c.progress ?? null))}</span></span>
          <button class="btn btn-sm cmp-stop" type="button">${t("Stop")}</button>
        </div>
        <div class="cmp-progress" style="--p:${progressShare(c.progress ?? null).toFixed(3)}"><i></i></div>`;
      return;
    }
    if (c.state === "error") {
      bar.innerHTML = `
        <div class="cmp-row">
          <span class="cmp-text">${esc(c.error ?? "")}</span>
          <button class="btn btn-sm cmp-change" type="button">${t("Try again")}</button>
          <button class="icon-btn sm cmp-close" type="button" aria-label="${t("Close")}">${icon("x")}</button>
        </div>`;
      return;
    }
    const p = c.result!.player;
    const meta = [p.rank ? `#${num(p.rank)}` : t("Unranked"), p.pp ? `${num(Math.round(p.pp))}pp` : "", p.accuracy ? pct(p.accuracy) : ""].filter(Boolean);
    bar.innerHTML = `
      <div class="cmp-row">
        <span class="cmp-text"><span class="cmp-who">${t("Comparing with {name}", { name: `<b>${esc(p.name)}</b>` })}</span><span class="cmp-meta num">${meta.map(esc).join(" · ")}</span></span>
        <button class="btn btn-sm cmp-change" type="button">${t("Change")}</button>
        <button class="icon-btn sm cmp-close" type="button" aria-label="${t("Close")}">${icon("x")}</button>
      </div>`;
  }

  private startStdCompare(name: string): void {
    const n = name.trim();
    if (!n) return;
    const token = {};
    this.cmp = { state: "loading", name: n, token };
    this.renderStdBar();
    compareOsuStandard(n, (progress) => {
      if (this.cmp.token === token) {
        this.cmp = { ...this.cmp, progress };
        this.renderStdBar();
      }
    }).then(
      (result) => {
        if (this.cmp.token === token) {
          this.cmp = { state: "done", name: result.player.name || n, result, token };
          if (this.mode === "standard") this.render();
        }
      },
      (e: unknown) => {
        if (this.cmp.token !== token) return;
        const err = e as { code?: string; message?: string };
        this.cmp = err.code === "cancelled" ? { state: "idle" } : { state: "error", name: n, error: err.message ?? String(e), token };
        if (this.mode === "standard") this.render();
      },
    );
  }

  private endStdCompare(): void {
    if (this.cmp.state === "loading") void api.cancelCompare().catch(() => {});
    this.cmp = { state: "idle" };
    this.render();
  }

  /* ---------- osu!standard goals ---------- */

  /** The target of each skillset's open goal (null where there's none), for the radar's marks. */
  private stdGoalMarks(result: ComputedOsuStandard): (number | null)[] {
    const goals = (goalsNow() ?? []).filter((g): g is Goal & { kind: "osu-skill" } => g.kind === "osu-skill" && !g.done);
    return result.skills.map((s) => goals.find((g) => g.skillset === s.id)?.target ?? null);
  }

  /** A goal on a skillset, a step above where it stands now. */
  private addStdGoal(id: string): void {
    const result = this.std.state === "done" ? this.std.result! : null;
    const s = result?.skills.find((x) => x.id === id);
    if (!s) return;
    const now = s.confidence > 0 ? s.value : null;
    void addGoal({ kind: "osu-skill", skillset: id, label: s.label, target: suggestTarget("osu-skill", now) }).catch((e) =>
      toast(t("Couldn't set the goal: {error}", { error: asApiError(e).message }), { kind: "danger" }),
    );
  }

  private stdGoalsHtml(result: ComputedOsuStandard): string {
    const all = goalsNow();
    if (!all) return "";
    const goals = all.filter(isStdGoal);
    const open = goals.filter((g) => !g.done);
    const reached = goals.filter((g) => g.done).sort((a, b) => b.done! - a.done!);
    const valueOf = (gid: string): number | null => {
      const s = result.skills.find((x) => x.id === gid);
      return s && s.confidence > 0 ? s.value : null;
    };
    const card = (g: Goal) => {
      // a skillset's value comes from the computed result; a profile pp/rank from the account
      const ctx = currentContext();
      const now = g.kind === "osu-skill" ? valueOf(g.skillset) : ctx ? goalNow(g, ctx) : null;
      const p = progress(g, now);
      return `
        <div class="panel goal" data-goal="${g.id}">
          <div class="goal-head">
            ${icon("flag", "goal-ic")}
            <span class="goal-title">${esc(goalTitle(g))}</span>
            <button class="icon-btn sm goal-more" type="button" data-tip="${t("More")}" aria-label="${t("More for this goal")}">${icon("more")}</button>
          </div>
          <div class="goal-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p * 100)}"><span style="--p:${p.toFixed(3)}"></span></div>
          <div class="goal-line num">
            <span>${now !== null ? t("{value} now", { value: esc(goalValue(g, now)) }) : t("Nothing yet")}</span>
            <span class="goal-to">${esc(goalTarget(g))}</span>
          </div>
        </div>`;
    };
    return `
      <section class="goals">
        <div class="practice-head">
          <div>
            <h2 class="section-title">${t("Goals")}${open.length ? ` <span class="section-count num">${num(open.length)}</span>` : ""}</h2>
            ${open.length ? "" : `<div class="practice-sub">${t("A skillset to work toward.")}</div>`}
          </div>
          <button class="btn btn-sm std-goal-new" type="button">${icon("plus")}<span>${t("New goal")}</span></button>
        </div>
        ${open.length ? `<div class="goals-grid">${open.map(card).join("")}</div>` : ""}
        ${
          reached.length
            ? `<button class="btn btn-ghost btn-sm goals-reached-toggle" type="button" aria-expanded="${this.showReached}">${this.showReached ? t("Hide reached") : t("Reached {n}", { n: num(reached.length) })}</button>
               ${this.showReached ? `<div class="goals-reached">${reached.map(card).join("")}</div>` : ""}`
            : ""
        }
      </section>`;
  }

  /* ---------- osu!standard practice (recommend.rs) ---------- */

  /** Fetches practice recommendations from osu! (needs the login), then re-renders. */
  private startStdPractice(): void {
    if (this.std.state !== "done") return;
    const token = {};
    this.rec = { state: "loading", token };
    this.render();
    const played = [...new Set((historyNow()?.plays ?? []).map((p) => p.beatmapId).filter((id): id is number => !!id))];
    osuRecommendations(this.std.result!, played, (done, total) => {
      const el = this.rec.token === token ? this.el.querySelector(".rec-progress") : null;
      if (el) el.textContent = `${num(done)} / ${num(total)}`;
    }).then(
      (result) => {
        if (this.rec.token === token) {
          this.rec = { state: "done", result, token };
          if (this.mode === "standard") this.render();
        }
      },
      (e: unknown) => {
        if (this.rec.token !== token) return;
        const err = e as { code?: string; message?: string };
        this.rec = err.code === "cancelled" ? { state: "idle" } : { state: "error", error: err.message ?? String(e), token };
        if (this.mode === "standard") this.render();
      },
    );
  }

  /** Dev only (lib/dev-skills): show fake practice recommendations. */
  devSetRecommendations(result: OsuPractice): void {
    this.rec = { state: "done", result };
  }

  private stdPracticeHtml(): string {
    const head = (extra = "") => `
      <div class="practice-head">
        <div>
          <h2 class="section-title">${t("Practice next")}</h2>
          <div class="practice-sub">${t("A little above your best, in your weakest skillsets.")}</div>
        </div>
        ${extra}
      </div>${sourceNote(webMaps(0).source)}`;
    if (this.rec.state === "loading") {
      return `<section class="practice">${head()}<div class="practice-none">${onlyMine() ? t("Reading your maps…") : t("Reading maps from osu!. The first time takes a minute.")} <span class="rec-progress num"></span></div></section>`;
    }
    if (this.rec.state === "error") {
      return `<section class="practice">${head(`<button class="btn btn-sm rec-load" type="button">${t("Try again")}</button>`)}<div class="practice-none">${esc(this.rec.error ?? "")}</div></section>`;
    }
    if (this.rec.state !== "done") {
      return `<section class="practice">${head(`<button class="btn btn-sm rec-load" type="button">${icon("compass")}<span>${t("Find practice maps")}</span></button>`)}</section>`;
    }
    const groups = (this.rec.result ?? []).map((g) => ({ ...g, picks: picksAt(g, this.recMods) })).filter((g) => g.picks.length);
    const filters = `<div class="rec-filters"><label>${t("Mods")} <select class="rec-mods">${["all", "", "DT", "HR", "HD", "HDDT", "HRDT", "HDHR"].map((m) => `<option value="${m}" ${this.recMods === m ? "selected" : ""}>${m === "all" ? t("Any mods") : m || t("No mod")}</option>`).join("")}</select></label></div>`;
    const others = `<button class="btn btn-sm rec-load" type="button">${icon("refresh")}<span>${t("Other maps")}</span></button>`;
    const share = `<button class="btn btn-ghost btn-sm rec-share" type="button">${t("Share practice list")}</button>`;
    if (!groups.length) {
      return `<section class="practice">${head(`<button class="btn btn-sm rec-load" type="button">${t("Refresh")}</button>${share}`)}${filters}<div class="practice-none">${t("No practice maps found for this. Try another mod, or look again.")}</div></section>`;
    }
    const shown = this.recAll ? groups : groups.slice(0, PRACTICE_GROUPS);
    const toggle = groups.length > PRACTICE_GROUPS ? `<button class="btn btn-ghost btn-sm rec-all" type="button">${this.recAll ? t("Weakest only") : t("All {n} skillsets", { n: num(groups.length) })}</button>` : "";
    return `
      <section class="practice">
        ${head(`<div class="practice-tools">${toggle}${share}${others}</div>`)}
        ${filters}
        <div class="practice-groups">${shown.map((g) => stdPracticeGroup(g)).join("")}</div>
      </section>`;
  }

  private sharePractice(): void {
    const rows = (this.rec.result ?? []).flatMap((g) => picksAt(g, this.recMods)).slice(0, 40);
    if (!rows.length) return void toast(t("No practice maps match those filters."));
    const text = rows.map((r) => `- [${r.artist} — ${r.title} [${r.version}]](https://osu.ppy.sh/beatmapsets/${r.setId})`).join("\n");
    void navigator.clipboard.writeText(`${t("osu! practice list")}\n${text}`).then(() => toast(t("Practice links copied"), { kind: "success" }), () => toast(t("Couldn't access the clipboard"), { kind: "danger" }));
  }

  /** The osu!standard tab: the same radar and skill list as osu!mania, from lib/osu-standard. */
  private renderStandard(): void {
    const snap = store.snap;
    const body = this.el.querySelector<HTMLElement>(".skills-body")!;
    const sub = this.el.querySelector<HTMLElement>(".skills-sub")!;
    // the key-mode tool doesn't apply here; compare does
    this.el.querySelector<HTMLElement>(".skills-keys")!.hidden = true;
    const compareBtn = this.el.querySelector<HTMLElement>(".skills-compare")!;
    compareBtn.hidden = false;
    compareBtn.classList.toggle("active", this.cmp.state !== "idle");
    this.renderStdBar();
    if (!snap) {
      body.innerHTML = `<div class="skills-loading"><div class="skeleton" style="height:360px"></div></div>`;
      return;
    }
    if (this.std.state === "idle") this.computeStd();
    if (this.std.state === "idle" || this.std.state === "loading") {
      sub.innerHTML = `<span>osu!standard</span>`;
      body.innerHTML = `<div class="skills-loading"><div class="skeleton" style="height:360px"></div></div>`;
      return;
    }
    if (this.std.state === "error") {
      sub.innerHTML = "";
      body.innerHTML = `
        <div class="empty-state skills-empty">${icon("radar")}
          <div class="empty-title">${t("Couldn't work out your osu!standard skills")}</div>
          <div class="empty-sub">${esc(this.std.error ?? "")}</div>
        </div>`;
      return;
    }
    const result = this.std.result!;
    if (!result.summary.analyzedBeatmapCount) {
      sub.innerHTML = "";
      body.innerHTML = `
        <div class="empty-state skills-empty">${icon("radar")}
          <div class="empty-title">${t("Skills come from your osu!standard plays")}</div>
          <div class="empty-sub">${t("Once you've passed some osu!standard maps that are in your library, you'll see here what you're good at.")}</div>
        </div>`;
      return;
    }
    // the other player, once compared
    const them = this.cmp.state === "done" ? this.cmp.result! : null;
    const themByK = (k: number): OsuSkill | null => (them ? them.skills[k] ?? null : null);
    sub.innerHTML = ["osu!standard", tn(result.summary.scoreCount, "{n} play rated", "{n} plays rated")].map((w) => `<span>${w}</span>`).join("");
    const labels = result.skills.map((s) => s.label);
    const nowSheet = { skills: result.skills.map((s) => ({ skillset: s.id, value: s.confidence > 0 ? s.value : null })), plays: result.summary.scoreCount };
    // 90 days ago: the last trend point before the cutoff (trend values are [overall, ...skills])
    const thenPt = [...result.trend].reverse().find((p) => p.date <= Date.now() - THEN_MS);
    const thenSheet = { skills: result.skills.map((s, k) => ({ skillset: s.id, value: thenPt ? thenPt.values[k + 1] || null : null })), plays: thenPt ? 1 : 0 };
    const goals = this.stdGoalMarks(result);
    const vs = them ? { name: them.player.name, sheet: { skills: them.skills.map((s) => ({ skillset: s.id, value: s.confidence > 0 ? s.value : null })), plays: 0 } } : null;
    const overallGraph = this.graphs.has("overall") && result.trend.length > 0;
    body.innerHTML = `
      <div class="skills-grid">
        <section class="panel skills-radar">${radar(nowSheet, thenSheet, goals, vs, labels)}</section>
        <section class="panel skills-list">
          <div class="skill skill-overall${overallGraph ? " open" : ""}" data-skill="overall">
            <div class="skill-top">
              <button class="skill-head" type="button" aria-expanded="false" disabled>
                <span class="skill-name">${skillName("overall")}</span>
                <span class="skill-charts"></span>
                ${them ? `<span class="skill-them num" data-tip="${esc(t("{name}: {value}", { name: them.player.name, value: fixed(them.overall, 2) }))}">${fixed(them.overall, 2)}</span>` : ""}
                <b class="skill-value num">${fixed(result.overall, 2)}</b>
                <span></span>
              </button>
              ${this.stdGraphBtn("overall", result.trend.length > 0)}
            </div>
            ${overallGraph ? `<div class="skill-graph" data-line="0"></div>` : ""}
          </div>
          ${result.skills.map((s, k) => this.stdRow(s, k, themByK(k), them)).join("")}
        </section>
      </div>
      ${this.stdGoalsHtml(result)}
      ${this.stdPracticeHtml()}`;
    // the graphs that are open are worked out from the trend the backend sent
    for (const g of body.querySelectorAll<HTMLElement>(".skill-graph[data-line]")) {
      const line = Number(g.dataset.line);
      const key = line === 0 ? "overall" : result.skills[line - 1].id;
      const name = line === 0 ? skillName("overall") : result.skills[line - 1].label;
      renderTrend(g, result.trend, line, name, this.range, (r) => {
        this.range = r;
        this.rerender(`.skill[data-skill="${key}"] .trend-range [data-range="${r}"]`);
      });
    }
  }

  /** The over-time graph toggle, as osu!mania's rows have it. */
  private stdGraphBtn(id: string, has: boolean): string {
    const graph = this.graphs.has(id) && has;
    return `<button class="icon-btn sm skill-graph-btn${graph ? " active" : ""}" type="button" aria-pressed="${graph}" data-tip="${graph ? t("Hide the graph") : t("Graph over time")}" aria-label="${t("Graph over time")}"${has ? "" : " disabled"}>${icon("trend")}</button>`;
  }

  private stdRow(s: OsuSkillWithPlays, k: number, them: OsuSkill | null, comparison: OsuStandardComparison | null): string {
    const mapCount = s.best.length;
    const provisional = mapCount < 5;
    const coverageNote = provisional
      ? `<span class="skill-map-count" data-tip="${esc(t("Five different maps confirm this skill. Missing maps count as zero."))}">${t("{count} out of 5 Maps", { count: mapCount })}</span>`
      : "";
    const any = s.confidence > 0 || (them !== null && them.confidence > 0);
    const open = this.open.has(s.id);
    const graph = this.graphs.has(s.id) && s.confidence > 0;
    const best = s.best[0];
    // comparing: their value sits where the best-play note is otherwise
    const note = them
      ? `<span class="skill-them num${them.evidence.length < 5 ? " provisional" : ""}" data-tip="${esc(them.confidence > 0 ? t("{name}: {value}", { name: comparison!.player.name, value: fixed(them.value, 2) }) : t("{name} has no passes rated here", { name: comparison!.player.name }))}">${them.confidence > 0 ? fixed(them.value, 2) : "–"}${them.evidence.length < 5 ? ` <span class="skill-map-count">${t("{count} out of 5 Maps", { count: them.evidence.length })}</span>` : ""}</span>`
      : `<span class="skill-charts">${best ? t("best play {value}", { value: fixed(best.worth, 2) }) : t("no passes yet")}</span>`;
    const theirPlays = them && comparison ? them.evidence.map((e) => comparison.plays[e.play]).filter((p): p is ComparedOsuPlay => !!p) : [];
    const list = open
      ? `<div class="skill-charts-list">${them && s.best.length ? `<div class="skill-them-head">${t("Yours")}</div>` : ""}${s.best.map((b) => stdChartRow(b.play, b.worth)).join("")}${
          theirPlays.length ? `<div class="skill-them-head">${t("{name}'s best in {skill}", { name: esc(comparison!.player.name), skill: s.label })}</div>${them!.evidence.map((e) => (comparison!.plays[e.play] ? theirStdRow(comparison!.plays[e.play], e.worth) : "")).join("")}` : ""
        }${s.confidence > 0 ? `<button class="btn btn-ghost btn-sm std-skill-goal" type="button">${icon("flag")}<span>${t("Set a goal for {skill}", { skill: s.label })}</span></button>` : ""}</div>`
      : "";
    return `
      <div class="skill${open || graph ? " open" : ""}${any ? "" : " empty"}${provisional ? " provisional" : ""}" data-skill="${esc(s.id)}"${s.confidence > 0 ? ` data-value="${s.value}"` : ""}>
        <div class="skill-top">
          <button class="skill-head" type="button" aria-expanded="${open}"${any ? "" : " disabled"}>
            <span class="skill-name">${esc(s.label)} ${coverageNote}</span>
            ${note}
            <b class="skill-value num">${s.confidence > 0 ? fixed(s.value, 2) : "–"}</b>
            ${any ? icon("chevron-down", "skill-chev") : `<span></span>`}
          </button>
          ${this.stdGraphBtn(s.id, s.confidence > 0)}
        </div>
        ${graph ? `<div class="skill-graph" data-line="${k + 1}"></div>` : ""}
        ${list}
      </div>`;
  }

  private row(l: Line, before: Line, plays: number, playsBefore: number, vs: { name: string; line: Line; plays: number; charts: ComparedChart[] } | null): string {
    const label = skillName(l.key);
    const overall = l.key === "overall";
    // while it's filling up it moves with every play; past that it says how far you've come
    const change = l.value !== null && before.value !== null && plays >= FEW_PLAYS && playsBefore >= FEW_PLAYS ? l.value - before.value : null;
    let delta =
      change !== null && Math.abs(change) >= 0.01
        ? `<span class="skill-delta ${change > 0 ? "up" : "down"}" data-tip="${t("Since {when}", { when: playWhen(Date.now() - THEN_MS) })}">${change > 0 ? "+" : "−"}${fixed(Math.abs(change), 2)}</span>`
        : "";
    // comparing: their value where the change since 90 days ago was
    if (vs) {
      const th = vs.line;
      const tip =
        th.value === null
          ? t("{name} has no passes rated here", { name: vs.name })
          : t("{name}: {value} from {plays}", { name: vs.name, value: fixed(th.value, 2), plays: tn(vs.plays, "{n} pass", "{n} passes") });
      delta = `<span class="skill-them num" data-tip="${esc(tip)}">${th.value !== null ? fixed(th.value, 2) : "–"}</span>`;
    }
    const open = this.open.has(l.key);
    const graph = this.graphs.has(l.key) && l.value !== null;
    const any = l.value !== null || (vs !== null && vs.line.value !== null);
    const best = l.top[0];
    const theirList =
      vs && vs.line.top.length
        ? `<div class="skill-them-head">${t("{name}'s best in {skill}", { name: esc(vs.name), skill: label })}</div>${vs.line.top.map((c) => theirRow(c, l.key, vs.charts)).join("")}`
        : "";
    return `
      <div class="skill${overall ? " skill-overall" : ""}${open || graph ? " open" : ""}${l.value === null ? " empty" : ""}" data-skill="${l.key}"${l.value !== null ? ` data-value="${l.value}"` : ""}>
        <div class="skill-top">
          <button class="skill-head" type="button" aria-expanded="${open}"${any ? "" : " disabled"}>
            <span class="skill-name">${label}</span>
            <span class="skill-charts">${
              best
                ? [
                    t("best play {value}", { value: fixed(best.worth, 2) }),
                    l.carrying ? `<span data-tip="${t("Plays worth more than this skill: only they lift it, the rest adds nothing")}">${tn(l.carrying, "{n} play carries it", "{n} plays carry it")}</span>` : "",
                    l.overrated
                      ? `<span class="skill-odd-count" data-tip="${t("Worth far more than this skill, maybe overrated")}">${tn(l.overrated, "{n} looks overrated", "{n} look overrated")}</span>`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : t("no passes yet")
            }</span>
            ${delta}
            <b class="skill-value num">${l.value !== null ? fixed(l.value, 2) : "–"}</b>
            ${any ? icon("chevron-down", "skill-chev") : `<span></span>`}
          </button>
          <button class="icon-btn sm skill-graph-btn${graph ? " active" : ""}" type="button" aria-pressed="${graph}" data-tip="${graph ? t("Hide the graph") : t("Graph over time")}" aria-label="${t("Graph over time")}"${l.value === null ? " disabled" : ""}>${icon("trend")}</button>
        </div>
        ${graph ? `<div class="skill-graph" data-line="${lineIndex(l.key)}"></div>` : ""}
        ${
          open
            ? `<div class="skill-charts-list">${vs && l.top.length ? `<div class="skill-them-head">${t("Yours")}</div>` : ""}${l.top.map((c) => chartRow(c, l.key, looksOverrated(c.worth, l.value, l.plays ?? 0))).join("")}${theirList}<button class="btn btn-ghost btn-sm skill-goal" type="button">${icon("flag")}<span>${t("Set a goal for {skill}", { skill: label })}</span></button></div>`
            : ""
        }
      </div>`;
  }

  /** The bar under the header: a field for a player's name, the comparison on its way, or who's
   * compared. */
  private renderBar(): void {
    const bar = this.el.querySelector<HTMLElement>(".compare-bar")!;
    const s = compareNow();
    const btn = this.el.querySelector<HTMLElement>(".skills-compare")!;
    btn.classList.toggle("active", !!s || this.entering);
    if (!s && !this.entering) {
      bar.hidden = true;
      this.barKey = "";
      return;
    }
    bar.hidden = false;
    if (s?.status === "loading") {
      if (this.barKey !== `loading|${s.name}`) {
        this.barKey = `loading|${s.name}`;
        bar.innerHTML = `
          <div class="cmp-row">
            <span class="cmp-text"><span class="cmp-who">${t("Comparing with {name}", { name: `<b>${esc(s.name)}</b>` })}</span><span class="cmp-step num"></span></span>
            <button class="btn btn-sm cmp-stop" type="button">${t("Stop")}</button>
          </div>
          <div class="cmp-progress"><i></i></div>`;
      }
      bar.querySelector<HTMLElement>(".cmp-step")!.textContent = progressText(s.progress);
      bar.querySelector<HTMLElement>(".cmp-progress")!.style.setProperty("--p", progressShare(s.progress).toFixed(3));
      return;
    }
    if (s?.status === "ready" && !this.entering) {
      const key = `ready|${s.name}|${s.data.plays.length}`;
      if (this.barKey === key) return;
      this.barKey = key;
      const p = s.data.player;
      const passed = new Set(s.data.plays.filter((x) => !x.failed).map((x) => x.map)).size;
      const meta = [
        p.rank ? `#${num(p.rank)}` : t("Unranked"),
        p.pp ? `${num(Math.round(p.pp))}pp` : "",
        p.accuracy ? pct(p.accuracy) : "",
        tn(passed, "{n} chart passed", "{n} charts passed"),
        s.data.unreadable ? tn(s.data.unreadable, "{n} chart no mirror had", "{n} charts no mirror had") : "",
      ].filter(Boolean);
      bar.innerHTML = `
        <div class="cmp-row">
          <span class="cmp-avatar${p.avatar ? "" : " img-missing"}">${p.avatar ? `<img src="${esc(p.avatar)}" alt="" decoding="async" />` : ""}</span>
          <span class="cmp-text">
            <span class="cmp-who">${t("Compared with {name}", { name: `<b>${esc(p.name || s.name)}</b>` })}</span>
            <span class="meta-line num cmp-meta">${meta.map((m) => `<span>${esc(m)}</span>`).join("")}</span>
          </span>
          <button class="btn btn-ghost btn-sm cmp-change" type="button">${t("Other player")}</button>
          <button class="icon-btn sm cmp-close" type="button" data-tip="${t("End the comparison")}" aria-label="${t("End the comparison")}">${icon("x")}</button>
        </div>`;
      return;
    }
    // the field (also after an error)
    const err = s?.status === "error" ? s : null;
    const recent = recentPlayers();
    const key = `field|${err?.error ?? ""}|${recent.join()}`;
    if (this.barKey === key) return;
    this.barKey = key;
    bar.innerHTML = `
      <form class="cmp-row cmp-form" autocomplete="off">
        <input class="cmp-input" type="text" spellcheck="false" maxlength="32" placeholder="${t("osu! player name")}" aria-label="${t("osu! player name")}" value="${esc(err?.name ?? "")}" />
        <button class="btn btn-primary btn-sm" type="submit">${t("Compare")}</button>
        <button class="btn btn-ghost btn-sm cmp-cancel" type="button">${t("Cancel")}</button>
      </form>
      ${err ? `<div class="cmp-error">${icon("alert")}<span>${esc(err.error)}</span></div>` : ""}
      ${
        recent.length
          ? `<div class="cmp-recent"><span class="cmp-recent-label">${t("Recent")}</span>${recent.map((n) => `<button class="chip-toggle cmp-pick" type="button" data-name="${esc(n)}">${esc(n)}</button>`).join("")}</div>`
          : `<div class="cmp-hint">${t("Their top plays, first places, recent passes and most played osu!mania charts come from osu!; charts you don't have are read from the mirrors.")}</div>`
      }`;
    const input = bar.querySelector<HTMLInputElement>(".cmp-input")!;
    setTimeout(() => input.focus(), 0);
  }

  private startCompare(name: string): void {
    if (!name.trim()) return;
    this.entering = false;
    void compareWith(name);
  }

  /** Open skill goals in a key mode, as targets per skillset for the radar. */
  private goalMarks(keys: number): (number | null)[] {
    const goals = (goalsNow() ?? []).filter((g): g is Extract<Goal, { kind: "skill" }> => g.kind === "skill" && !g.done && g.keys === keys);
    return SKILLSETS.map((s) => {
      const targets = goals.filter((g) => g.skillset === s).map((g) => g.target);
      return targets.length ? Math.min(...targets) : null;
    });
  }

  /** Goals: the open ones with how far along they are, then the ones reached. */
  private goalsHtml(ctx: GoalContext | null): string {
    const all = goalsNow();
    if (!all) return "";
    // osu!standard goals (standard skillsets and osu! profile pp/rank) live on the standard tab
    const goals = all.filter((g) => !isStdGoal(g));
    const open = goals.filter((g) => !g.done);
    const reached = goals.filter((g) => g.done).sort((a, b) => b.done! - a.done!);
    const card = (g: Goal) => {
      const now = ctx ? goalNow(g, ctx) : null;
      const p = progress(g, now);
      const chart = g.kind === "chart" ? mapIndexOf(g.map) : undefined;
      return `
        <div class="panel goal${chart !== undefined ? " is-link" : ""}" data-goal="${g.id}"${chart !== undefined ? ` data-map="${chart}" role="button" tabindex="0"` : ""}>
          <div class="goal-head">
            ${icon("flag", "goal-ic")}
            <span class="goal-title">${esc(goalTitle(g))}</span>
            <button class="icon-btn sm goal-more" type="button" data-tip="${t("More")}" aria-label="${t("More for this goal")}">${icon("more")}</button>
          </div>
          <div class="goal-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p * 100)}"><span style="--p:${p.toFixed(3)}"></span></div>
          <div class="goal-line num">
            <span>${now !== null ? t("{value} now", { value: esc(goalValue(g, now)) }) : g.kind === "chart" ? t("Not passed yet") : t("Nothing yet")}</span>
            <span class="goal-to">${esc(goalTarget(g))}</span>
          </div>
        </div>`;
    };
    const reachedRow = (g: Goal) => `
      <div class="goal-done" data-goal="${g.id}">
        ${icon("check", "goal-done-ic")}
        <span class="goal-done-title">${esc(goalTitle(g))}</span>
        <span class="goal-done-to num">${esc(goalTarget(g))}</span>
        <span class="goal-done-when" data-tip="${t("Set {when}", { when: relativeTime(g.created) })}">${t("reached {when}", { when: relativeTime(g.done!) })}</span>
        <button class="icon-btn sm goal-more" type="button" data-tip="${t("More")}" aria-label="${t("More for this goal")}">${icon("more")}</button>
      </div>`;
    return `
      <section class="goals">
        <div class="practice-head">
          <div>
            <h2 class="section-title">${t("Goals")}${open.length ? ` <span class="section-count num">${open.length}</span>` : ""}</h2>
            ${open.length ? "" : `<div class="practice-sub">${t("A skill, an accuracy or a rank to work toward.")}</div>`}
          </div>
          <button class="btn btn-sm goal-new" type="button">${icon("plus")}<span>${t("New goal")}</span></button>
        </div>
        ${open.length ? `<div class="goals-grid">${open.map(card).join("")}</div>` : ""}
        ${
          reached.length
            ? `<button class="btn btn-ghost btn-sm goals-reached-toggle" type="button" aria-expanded="${this.showReached}">${this.showReached ? t("Hide reached") : t("Reached {n}", { n: num(reached.length) })}</button>
               ${this.showReached ? `<div class="goals-reached">${reached.map(reachedRow).join("")}</div>` : ""}`
            : ""
        }
      </section>`;
  }

  private goalMenu(id: string, at: Element): void {
    const g = goalsNow()?.find((x) => x.id === id);
    if (!g) return;
    const entries: MenuEntry[] = [];
    const chart = g.kind === "chart" ? mapIndexOf(g.map) : undefined;
    if (chart !== undefined) entries.push({ label: t("Open beatmap"), icon: "library", action: () => openSet(store.snap!.maps[chart].set, chart) });
    if (g.kind === "skill") entries.push({ label: t("Show {keys}K skills", { keys: g.keys }), icon: "radar", action: () => ((this.keys = g.keys), this.render()) });
    entries.push({
      label: t("Delete goal"),
      icon: "trash",
      action: () => void removeGoal(id).catch((e) => toast(t("Couldn't delete the goal: {error}", { error: asApiError(e).message }), { kind: "danger" })),
    });
    openMenu(at, entries, { minWidth: 200 });
  }

  /** What the compared player plays that would practise your skillsets: per skillset, their charts
   * in its aim (at a rate, as yours), the ones already suggested from your library left out. */
  private theirPractice(
    plan: Practice[],
    charts: Counted[],
    them: { data: { player: { name: string }; charts: ComparedChart[] }; maps: MapRow[] },
    keys: number,
    played: Set<number>,
    limit = THEIR_PICKS,
  ): TheirPractice {
    // their charts as your library's difficulties, where you have them
    const lib = them.data.charts.map((c) => (c.library !== undefined ? mapIndexOf(c.library) : undefined));
    const snapMaps = store.snap!.maps;
    const shown = new Set<number>();
    for (const g of plan) for (const p of g.picks.slice(0, this.more.has(g.skill.skillset) ? MORE_SUGGESTIONS : SUGGESTIONS)) shown.add(p.mapIdx);
    const exclude = new Set<number>();
    const playedThem = new Set<number>();
    lib.forEach((i, j) => {
      if (i === undefined) return;
      if (shown.has(i)) exclude.add(j);
      if (played.has(i)) playedThem.add(j);
    });
    const msdOf = (j: number) => them.data.charts[j]?.msdRates;
    const picks = new Map<MsdSkill, Suggestion[]>();
    for (const g of plan) {
      const k = SKILLSETS.indexOf(g.skill.skillset);
      const mine = bestByChart(charts, k);
      const bestOf = (j: number) => (lib[j] !== undefined ? mine.get(chartKey(snapMaps[lib[j]!])) : undefined);
      const list = suggest(k, g.aim, charts, them.maps, keys, msdOf, { played: playedThem, exclude, limit, bestOf });
      list.forEach((s) => exclude.add(s.mapIdx));
      picks.set(g.skill.skillset, list);
    }
    return { name: them.data.player.name, charts: them.data.charts, maps: them.maps, picks };
  }

  /** What of osu!'s maps would practise your skillsets, once some were rated; null for the library's. */
  private webPractice(plan: Practice[], charts: Counted[], keys: number, played: Set<number>): TheirPractice | "ask" | null {
    const { source } = webMaps(3);
    if (source !== "web" && source !== "loading") return null;
    if (this.web.state !== "done" || this.web.keys !== keys) return "ask";
    const them = { data: { player: { name: "osu!" }, charts: this.web.charts! }, maps: this.web.maps! };
    const rated = this.web.charts!.map((c) => c.msdRates);
    const groups = plan.map((g) => ({ ...g, picks: [] }));
    const found = this.theirPractice(groups, charts, them, keys, played, SUGGESTIONS);
    // a beginner is below every chart there is: the easiest ones then
    const above = groups.flatMap((g) => {
      const aim = found.picks.get(g.skill.skillset)?.length ? null : easiestAim(SKILLSETS.indexOf(g.skill.skillset), g.aim, rated);
      return aim ? [{ ...g, aim }] : [];
    });
    if (above.length) for (const [skill, picks] of this.theirPractice(above, charts, them, keys, played, SUGGESTIONS).picks) found.picks.set(skill, picks);
    return found;
  }

  /** Reads and rates some of osu!'s charts around the level of your best passes in a key mode. */
  private async loadWebPractice(keys: number): Promise<void> {
    const token = {};
    this.web = { state: "loading", keys, token };
    this.render();
    try {
      const { rows } = await webMapsReady(3);
      const h = historyNow();
      const snap = store.snap;
      if (!h || !snap || this.web.token !== token) return;
      const srs = bestPerChart(h.plays, mapIndexOf, snap.maps, keys, { leftOut: leftOutNow() }).map((c) => c.map.sr).sort((a, b) => b - a);
      const level = srs[Math.floor(Math.min(srs.length, 40) / 2)] ?? 3;
      const done = new Set(h.plays.flatMap((p) => p.beatmapId ?? []));
      const near = rows.filter((r) => Math.round(r.cs) === keys && r.sr <= level + 0.7 && (level < 2.5 || r.sr >= level - 0.7) && !done.has(r.web.beatmap));
      const ids = near.map((r) => ({ id: r.web.beatmap, at: Math.random() })).sort((a, b) => a.at - b.at).slice(0, WEB_CHARTS).map((x) => x.id);
      const charts = ids.length ? await api.rateCharts(ids) : [];
      if (this.web.token !== token) return;
      const catalog = new Map(near.map((r) => [r.web.beatmap, r.web.set]));
      for (const c of charts) {
        c.setId ??= catalog.get(c.beatmapId);
        const mine = ownedMap(c.beatmapId);
        if (mine !== undefined) c.library = store.snap!.maps[mine].id;
      }
      this.web = { state: "done", keys, charts, maps: asMaps(charts), token };
    } catch (e) {
      if (this.web.token !== token) return;
      this.web = { state: "error", keys, error: asApiError(e).message, token };
    }
    if (this.mode === "mania") this.render();
  }

  /** Practice next: the weakest skillsets (or all), each with charts a little above it. */
  private practiceHtml(plan: Practice[] | null, rows: Map<number, MsdRows> | undefined, played: Set<number>, passed: Set<number>, theirs: TheirPractice | null, web: TheirPractice | "ask" | null): string {
    const head = (extra = "") => `
        <div class="practice-head">
          <div>
            <h2 class="section-title">${t("Practice next")}</h2>
            <div class="practice-sub">${t("A little above your best, in your weakest skillsets.")}</div>
          </div>
          ${extra}
        </div>${sourceNote(webMaps(3).source)}`;
    if (plan === null) return `<section class="practice">${head()}<div class="skeleton practice-loading" style="height:160px"></div></section>`;
    if (!plan.length) return "";
    if (web === "ask") {
      const busy = this.web.state === "loading";
      return `<section class="practice">${head(busy ? "" : `<button class="btn btn-sm web-load" type="button">${icon("compass")}<span>${this.web.state === "error" ? t("Try again") : t("Find practice maps")}</span></button>`)}${busy || this.web.error ? `<div class="practice-none">${busy ? t("Reading maps from osu!. The first time takes a minute.") : esc(this.web.error ?? "")}</div>` : ""}</section>`;
    }
    if (!web && !rows?.size)
      return `<section class="practice">${head()}<div class="panel practice-none">${t("osu!mate is still working out the MSD of your charts. Suggestions show up here once that's done.")}</div></section>`;
    // few ranked charts are about some skillsets, least of all easy ones: those with maps first
    const has = (g: Practice) => !web || !!web.picks.get(g.skill.skillset)?.length;
    const order = [...plan.filter(has), ...plan.filter((g) => !has(g))];
    const groups = this.allSkills ? order : order.slice(0, PRACTICE_GROUPS);
    const toggle = plan.length > PRACTICE_GROUPS ? `<button class="btn btn-ghost btn-sm practice-all" type="button">${this.allSkills ? t("Weakest only") : t("All {n} skillsets", { n: plan.length })}</button>` : "";
    return `
      <section class="practice">
        ${head(web ? `<div class="practice-tools">${toggle}<button class="btn btn-sm web-load" type="button">${icon("refresh")}<span>${t("Other maps")}</span></button></div>` : toggle)}
        <div class="practice-groups">${groups.map((g) => this.practiceGroup(g, played, passed, theirs, web)).join("")}</div>
      </section>`;
  }

  /** the key mode on screen */
  private keysShown(): number {
    return +(this.el.querySelector<HTMLElement>(".skills-keys .active")?.dataset.keys ?? this.keys ?? 4) || 4;
  }

  private practiceGroup({ skill, aim, picks }: Practice, played: Set<number>, passed: Set<number>, theirs: TheirPractice | null, web: TheirPractice | null): string {
    const found = web?.picks.get(skill.skillset) ?? [];
    const name = SKILL_LABEL[skill.skillset];
    const more = this.more.has(skill.skillset);
    const shown = picks.slice(0, more ? MORE_SUGGESTIONS : SUGGESTIONS);
    const from = aim.from !== null ? t("{value} now", { value: fixed(aim.from, 2) }) : t("No passes yet");
    const band = t("{lo} to {hi}", { lo: fixed(aim.lo, 2), hi: fixed(aim.hi, 2) });
    const state = (s: Suggestion): string => {
      if (s.best) {
        const rate = rateOf(s.best.play);
        return rate !== 1 ? t("your best {acc} at {rate}×", { acc: pct(s.best.play.acc), rate: fixed(rate, 2) }) : t("your best {acc}", { acc: pct(s.best.play.acc) });
      }
      return played.has(s.mapIdx) ? (passed.has(s.mapIdx) ? t("played") : t("not passed yet")) : "";
    };
    return `
      <section class="panel practice-group${theirs?.picks.get(skill.skillset)?.length ? " has-them" : ""}" data-skill="${skill.skillset}">
        <div class="practice-group-head">
          <span class="skill-name">${name}</span>
          <span class="practice-aim num">${from} · ${t("aiming at {band}", { band })}</span>
        </div>
        ${
          web
            ? found.length
              ? `${found[0].msd > aim.hi ? `<div class="practice-none">${t("All above your level so far. These are the easiest ones found.")}</div>` : ""}<div class="practice-list">${found.map((s) => theirSuggestionRow(s, web.charts[s.mapIdx], skill.skillset, aim, true)).join("")}</div>`
              : `<div class="practice-none">${t("Nothing found for this skillset right now.")}</div>`
            : shown.length
            ? `<div class="practice-list">${shown.map((s) => suggestionRow(s, skill.skillset, aim, state(s))).join("")}</div>`
            : `<div class="practice-none">${t("Nothing in your library that's mostly {skill} reaches {band}, not even at 0.75× to 1.5×.", { skill: name, band })}</div>`
        }
        ${!web && picks.length > SUGGESTIONS ? `<button class="btn btn-ghost btn-sm practice-more" type="button">${more ? t("Show fewer") : t("Show more")}</button>` : ""}
        ${this.theirGroup(skill.skillset, aim, theirs)}
      </section>`;
  }

  /** Their charts for a skillset of yours, under yours. */
  private theirGroup(skill: MsdSkill, aim: Aim, theirs: TheirPractice | null): string {
    const list = theirs?.picks.get(skill);
    if (!theirs || !list?.length) return "";
    return `
      <div class="practice-them-head">${t("From {name}'s plays", { name: esc(theirs.name) })}</div>
      <div class="practice-list">${list.map((s) => theirSuggestionRow(s, theirs.charts[s.mapIdx], skill, aim)).join("")}</div>`;
  }

  /** What in your library is like one of their charts (not in it), and a way to add it. */
  private likeMenu(at: Element | { x: number; y: number }, theirId: string): void {
    const s = compareNow();
    const snap = store.snap;
    if (s?.status !== "ready" || !snap) return;
    const j = s.index.get(theirId);
    if (j === undefined) return;
    const chart = s.data.charts[j];
    const key = (title: string, version: string) => `${title.toLowerCase()} / ${version.toLowerCase()}`;
    const same = (m: MapRow) => (m.set >= 0 ? key(snap.sets[m.set]?.title ?? "", m.version) : key(chart.title, chart.version));
    const like = similarTo(s.maps[j], snap.maps, { limit: LIKE_THEIRS, same });
    const unicode = store.prefs.unicode;
    const entries: MenuEntry[] = [];
    if (chart.setId) entries.push({ label: t("Add to osu!lazer…"), icon: "download", action: () => openImport(`https://osu.ppy.sh/beatmapsets/${chart.setId}`) }, "sep");
    entries.push({ group: t("Like it in your library") });
    if (!like.length) entries.push({ label: t("Nothing much like it"), icon: "similar", disabled: true });
    for (const l of like) {
      const m = snap.maps[l.mapIdx];
      const title = displayTitle(snap.sets[m.set], unicode);
      entries.push({
        label: `${title.length > 34 ? `${title.slice(0, 33)}…` : title} [${m.version.length > 22 ? `${m.version.slice(0, 21)}…` : m.version}]`,
        icon: "similar",
        hint: `${fixed(m.sr, 2)}★ · ${pct(l.score, 0)}`,
        action: () => openSet(m.set, l.mapIdx, { similar: true }),
      });
    }
    openMenu(at, entries, { minWidth: 300 });
  }

  /** The weakest skillset in the key mode shown, for a new goal. */
  private weakest(): MsdSkill | undefined {
    const shown = [...this.el.querySelectorAll<HTMLElement>(".skill[data-skill]:not(.skill-overall)")]
      .map((el) => ({ s: el.dataset.skill as MsdSkill, v: parseFloat(el.dataset.value ?? "") }))
      .filter((x) => Number.isFinite(x.v))
      .sort((a, b) => a.v - b.v);
    return shown[0]?.s;
  }

  /** Re-renders and puts the focus back on the control that asked for it (now a new element). */
  private rerender(focus: string): void {
    this.render();
    this.el.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }

  private bind(): void {
    this.el.addEventListener("change", (e) => {
      const target = e.target as HTMLSelectElement;
      if (target.matches(".rec-mods")) { this.recMods = target.value; this.render(); }
    });
    this.el.addEventListener("keydown", (e) => {
      if (this.mode === "standard" && e.key === "Enter" && (e.target as Element).closest(".cmp-field")) {
        e.preventDefault();
        this.startStdCompare((e.target as HTMLInputElement).value);
      }
    });
    this.el.addEventListener("click", (e) => {
      const target = e.target as Element;
      if (target.closest(".skills-help-btn")) return openSkillsHelp(this.mode);
      // osu!standard tab: its own compare flow (the bar reuses the same .cmp-* markup)
      if (this.mode === "standard") {
        if (target.closest(".skills-compare")) {
          if (this.cmp.state === "loading") return;
          this.cmp = this.cmp.state === "entering" ? { state: "idle" } : { state: "entering", name: this.cmp.result?.player.name };
          return this.render();
        }
        if (target.closest(".cmp-go")) return this.startStdCompare(this.el.querySelector<HTMLInputElement>(".cmp-field")?.value ?? "");
        if (target.closest(".cmp-stop")) return this.endStdCompare();
        if (target.closest(".cmp-cancel") || target.closest(".cmp-close")) {
          this.cmp = { state: "idle" };
          return this.render();
        }
        if (target.closest(".cmp-change")) {
          this.cmp = { state: "entering", name: this.cmp.result?.player.name };
          return this.render();
        }
        const setGoal = target.closest<HTMLElement>(".std-skill-goal");
        if (setGoal) return this.addStdGoal(setGoal.closest<HTMLElement>(".skill")!.dataset.skill!);
        if (target.closest(".std-goal-new") && this.std.state === "done") {
          return openGoalDialog({ kind: "osu-skill", ruleset: "osu", stdSkills: this.std.result!.skills.map((s) => ({ id: s.id, label: s.label, value: s.value, confidence: s.confidence })) });
        }
        if (target.closest(".rec-load")) return this.startStdPractice();
        if (target.closest(".rec-share")) return this.sharePractice();
        if (target.closest(".rec-all")) {
          this.recAll = !this.recAll;
          return this.render();
        }
        // fall through: skill-head expand, graph toggle, chart clicks (incl. practice-chart
        // data-add import), goal-more and goals-reached-toggle are shared with osu!mania
      }
      if (target.closest(".skills-compare")) {
        if (compareNow()?.status === "loading") return;
        this.entering = !this.entering;
        if (!this.entering && compareNow()?.status === "error") endCompare();
        return this.renderBar();
      }
      if (target.closest(".cmp-cancel")) {
        this.entering = false;
        if (compareNow()?.status === "error") endCompare();
        return this.renderBar();
      }
      if (target.closest(".cmp-stop") || target.closest(".cmp-close")) {
        this.entering = false;
        return endCompare();
      }
      if (target.closest(".cmp-change")) {
        this.entering = true;
        return this.renderBar();
      }
      const pick = target.closest<HTMLElement>(".cmp-pick");
      if (pick) return this.startCompare(pick.dataset.name!);
      const like = target.closest<HTMLElement>(".like-btn");
      if (like) return this.likeMenu(like, like.closest<HTMLElement>("[data-their]")!.dataset.their!);
      if (target.closest(".skills-missing-get")) {
        const h = historyNow();
        return h && openImport(missingSets(h).map((id) => `https://osu.ppy.sh/beatmapsets/${id}`).join("\n"));
      }
      const add = target.closest<HTMLElement>(".skill-chart[data-add]");
      if (add) return openImport(`https://osu.ppy.sh/beatmapsets/${add.dataset.add}`);
      const modeBtn = target.closest<HTMLElement>(".skills-mode [data-mode]");
      if (modeBtn) {
        return this.showMode(modeBtn.dataset.mode as "mania" | "standard");
      }
      const k = target.closest<HTMLElement>(".skills-keys [data-keys]");
      if (k) {
        this.keys = +k.dataset.keys!;
        this.open.clear();
        this.graphs.clear();
        this.more.clear();
        this.allSkills = false;
        return this.render();
      }
      const graphBtn = target.closest<HTMLElement>(".skill-graph-btn");
      if (graphBtn) {
        const s = graphBtn.closest<HTMLElement>(".skill")!.dataset.skill!;
        if (this.graphs.has(s)) this.graphs.delete(s);
        else this.graphs.add(s);
        return this.rerender(`.skill[data-skill="${s}"] .skill-graph-btn`);
      }
      const head = target.closest<HTMLElement>(".skill-head");
      if (head) {
        const s = head.closest<HTMLElement>(".skill")!.dataset.skill!;
        if (this.open.has(s)) this.open.delete(s);
        else this.open.add(s);
        return this.rerender(`.skill[data-skill="${s}"] .skill-head`);
      }
      if (target.closest(".goal-new")) return openGoalDialog({ kind: "skill", ruleset: "mania", keys: this.keys ?? undefined, skillset: this.weakest() });
      const goalMore = target.closest<HTMLElement>(".goal-more");
      if (goalMore) return this.goalMenu(goalMore.closest<HTMLElement>("[data-goal]")!.dataset.goal!, goalMore);
      if (target.closest(".goals-reached-toggle")) {
        this.showReached = !this.showReached;
        return this.rerender(".goals-reached-toggle");
      }
      const skillGoal = target.closest<HTMLElement>(".skill-goal");
      if (skillGoal) return openGoalDialog({ kind: "skill", ruleset: "mania", keys: this.keysShown(), skillset: skillGoal.closest<HTMLElement>(".skill")!.dataset.skill as GoalSkill });
      const goalCard = target.closest<HTMLElement>(".goal[data-map]");
      if (goalCard) return openSet(store.snap!.maps[+goalCard.dataset.map!].set, +goalCard.dataset.map!);
      if (target.closest(".web-load")) return void this.loadWebPractice(this.keysShown());
      if (target.closest(".practice-all")) {
        this.allSkills = !this.allSkills;
        return this.rerender(".practice-all");
      }
      const more = target.closest<HTMLElement>(".practice-more");
      if (more) {
        const s = more.closest<HTMLElement>(".practice-group")!.dataset.skill!;
        if (this.more.has(s)) this.more.delete(s);
        else this.more.add(s);
        return this.rerender(`.practice-group[data-skill="${s}"] .practice-more`);
      }
      const leave = target.closest<HTMLElement>(".skill-leave");
      if (leave) return this.leaveOut(+leave.closest<HTMLElement>(".skill-chart")!.dataset.map!);
      const again = target.closest<HTMLElement>(".left-out-again");
      if (again) return countAgain(again.closest<HTMLElement>("[data-key]")!.dataset.key!);
      const row = target.closest<HTMLElement>(".skill-chart[data-map], .skill-chart-link[data-map]");
      if (row) openSet(store.snap!.maps[+row.dataset.map!].set, +row.dataset.map!);
    });
    this.el.addEventListener("submit", (e) => {
      const form = (e.target as Element).closest(".cmp-form");
      if (!form) return;
      e.preventDefault();
      this.startCompare(form.querySelector<HTMLInputElement>(".cmp-input")!.value);
    });
    this.el.addEventListener("contextmenu", (e) => {
      // one of theirs you don't have: what's like it in yours
      const theirs = (e.target as Element).closest<HTMLElement>(".skill-chart[data-their]:not([data-map])");
      if (theirs) {
        e.preventDefault();
        return this.likeMenu({ x: e.clientX, y: e.clientY }, theirs.dataset.their!);
      }
      const row = (e.target as Element).closest<HTMLElement>(".skill-chart[data-map]");
      if (!row) return;
      e.preventDefault();
      const mapIdx = +row.dataset.map!;
      const rate = row.dataset.rate ? +row.dataset.rate : undefined;
      const skill = row.closest<HTMLElement>(".practice-group")?.dataset.skill as MsdSkill | undefined;
      setMenu({ x: e.clientX, y: e.clientY }, store.snap!.maps[mapIdx].set, mapIdx, {
        practice: { rate, pattern: skill ? PATTERN_OF[skill] : undefined },
        extra: [
          { label: t("Set a goal…"), icon: "flag", action: () => openGoalDialog({ kind: "chart", ruleset: "mania", mapIdx, rate }) },
          { label: t("Leave out of the skills"), icon: "eye-off", action: () => this.leaveOut(mapIdx) },
        ],
      });
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && (e.target as Element).closest(".cmp-input")) {
        e.stopPropagation();
        this.entering = false;
        if (compareNow()?.status === "error") endCompare();
        return this.renderBar();
      }
      if ((e.target as Element).closest(".like-btn, .skill-leave, .left-out-again")) return;
      const add = (e.target as Element).closest<HTMLElement>(".skill-chart[data-add]");
      if (add && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        return openImport(`https://osu.ppy.sh/beatmapsets/${add.dataset.add}`);
      }
      const row = (e.target as Element).closest<HTMLElement>(".skill-chart[data-map], .skill-chart-link[data-map], .goal[data-map]");
      if (row && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        openSet(store.snap!.maps[+row.dataset.map!].set, +row.dataset.map!);
      }
    });
    this.el.addEventListener(
      "error",
      (e) => {
        const img = e.target as HTMLElement;
        if (img.tagName !== "IMG") return;
        img.parentElement?.classList.add("img-missing");
        img.remove();
      },
      true,
    );
  }

  /** Takes a chart (and its rate edits) out of the skills, with a way back in the toast. */
  private leaveOut(mapIdx: number): void {
    const map = store.snap?.maps[mapIdx];
    if (!map) return;
    const name = leaveOut(map);
    toast(t("Left out of the skills: {name}", { name }), { action: { label: t("Undo"), run: () => countAgain(chartKey(map), map.id) } });
  }

  destroy(): void {
    this.offs.forEach((f) => f());
    this.el.remove();
  }
}

/** A play's accuracy, with its Wife% in the tip. */
function accCell(c: Counted): string {
  return `<span class="num skill-chart-acc" data-tip="${t("{wife} as Etterna counts it", { wife: pct(c.wife) })}">${pct(c.play.acc)}</span>`;
}

/** The charts left out of the skills: yours, each with a way back in, then the ones osu!mate found
 * vibro on (at the rates played). */
function leftOutHtml(found: FoundVibro[]): string {
  const list = leftOutList();
  if (!list.length && !found.length) return "";
  const unicode = store.prefs.unicode;
  const foundRows = found
    .map((f) => {
      const set = store.snap!.sets[f.map.set];
      const [why, tip] =
        f.kind === "vibro"
          ? [t("Vibro"), t("Parts no hand plays as written, like jacks or trills past a finger's speed")]
          : [t("Can't be rated"), t("Notes MinaCalc can't follow, like jumptrills or chords split into single notes")];
      return `
          <div class="left-out-row skill-chart-link" data-map="${f.mapIdx}" role="button" tabindex="0">
            <span class="left-out-name">${esc(`${displayTitle(set, unicode)} [${f.map.version}]`)}</span>
            <span class="left-out-why" data-tip="${esc(tip)}">${why}</span>
            <span class="left-out-when num">${f.rates.map((r) => `${fixed(r, 2)}×`).join(", ")}</span>
          </div>`;
    })
    .join("");
  return `
    <section class="skills-left-out">
      <h2 class="section-title">${t("Left out")} <span class="section-count num">${list.length + found.length}</span></h2>
      ${list.length ? `<div class="left-out-group">${t("By you")}</div><div class="panel left-out-list">${list
        .map(
          (l) => `
          <div class="left-out-row" data-key="${esc(l.key)}">
            <span class="left-out-name">${esc(l.name)}</span>
            <span class="left-out-when">${relativeTime(l.at)}</span>
            <button class="btn btn-ghost btn-sm left-out-again" type="button">${t("Count again")}</button>
          </div>`,
        )
        .join("")}</div>` : ""}
      ${
        found.length
          ? `<div class="left-out-group">${t("By osu!mate")}</div>
      <div class="panel left-out-list">${foundRows}</div>`
          : ""
      }
    </section>`;
}

/** One play behind a skill: what it is, how it was played, what it's worth there, whether that
 * looks overrated; with a button to leave the chart out. */
function chartRow(c: Line["top"][number], skill: GoalSkill, odd = false): string {
  const snap = store.snap!;
  const set = snap.sets[c.map.set];
  const bg = c.map.bg ?? set.bg;
  return `
    <div class="skill-chart mine${odd ? " odd" : ""}" data-map="${c.mapIdx}" role="button" tabindex="0">
      <span class="t-art${bg ? "" : " img-missing"}">${bg ? `<img src="${thumbUrl(bg, 160)}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(displayTitle(set, store.prefs.unicode))}</div>
        <div class="t-sub">${odd ? `<span class="skill-odd" data-tip="${t("Looks overrated: worth far more than your {skill}", { skill: skillName(skill) })}">${icon("alert")}</span>` : ""}${
          c.play.vibro === "adjusted" ? `<span class="skill-cut" data-tip="${t("Vibro parts cut out before rating")}">${icon("info")}</span>` : ""
        }${esc(c.map.version)}</div>
      </div>
      <span class="skill-chart-mods">${esc(modsText(c.play as Play))}</span>
      ${accCell(c)}
      <b class="num skill-chart-worth" data-tip="${t("What this play is worth in {skill}", { skill: skillName(skill) })}">${fixed(c.worth, 2)}</b>
      <button class="icon-btn sm skill-leave" type="button" data-tip="${t("Leave out of the skills")}" aria-label="${t("Leave out of the skills")}">${icon("eye-off")}</button>
    </div>`;
}

/** A play behind an osu!standard skill (lib/osu-standard): like osu!mania's chartRow, with the
 * plain accuracy (there's no Wife here) and no leave-out. */
function stdChartRow(play: Play, worth: number): string {
  const snap = store.snap!;
  const i = mapIndexOf(play.map);
  if (i === undefined) return "";
  const map = snap.maps[i];
  const set = snap.sets[map.set];
  const bg = map.bg ?? set.bg;
  return `
    <div class="skill-chart mine" data-map="${i}" role="button" tabindex="0">
      <span class="t-art${bg ? "" : " img-missing"}">${bg ? `<img src="${thumbUrl(bg, 160)}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(displayTitle(set, store.prefs.unicode))}</div>
        <div class="t-sub">${esc(map.version)}</div>
      </div>
      <span class="skill-chart-mods">${esc(modsText(play))}</span>
      <span class="num skill-chart-acc">${pct(play.acc)}</span>
      <b class="num skill-chart-worth">${fixed(worth, 2)}</b>
    </div>`;
}

/** A weak skillset and the osu!standard charts to practise it on (recommend.rs). */
function stdPracticeGroup(g: OsuPracticeGroup): string {
  const from = g.from !== null ? t("{value} now", { value: fixed(g.from, 2) }) : t("No passes yet");
  const band = t("{lo} to {hi}", { lo: fixed(g.lo, 2), hi: fixed(g.hi, 2) });
  return `
    <section class="panel practice-group" data-skill="${esc(g.skill)}">
      <div class="practice-group-head">
        <span class="skill-name">${esc(g.label)}</span>
        <span class="practice-aim num">${from} · ${t("aiming at {band}", { band })}</span>
      </div>
      ${g.picks.length ? `<div class="practice-list">${g.picks.map((r) => stdPracticeRow(r, g.from)).join("")}</div>` : `<div class="practice-none">${t("Nothing found for this skillset right now.")}</div>`}
    </section>`;
}

/** One recommended chart: osu!'s cover, the mods it's suggested at, and the gain, like osu!mania. */
function stdPracticeRow(r: OsuRecommendation, from: number | null): string {
  const unicode = store.prefs.unicode;
  const title = `${(unicode && r.artistUnicode) || r.artist} - ${(unicode && r.titleUnicode) || r.title}`;
  const cover = r.setId ? osuCoverUrl(r.setId) : "";
  const mods = r.mods.join(""); // DT's speed is always 1.5
  const gain = Math.max(0, (from !== null ? r.after - from : r.after));
  // a library pick opens in the library; a discovery pick offers to add it
  const lib = ownedMap(r.beatmapId) ?? -1;
  const where = lib >= 0 ? ` data-map="${lib}"` : ` data-add="${r.setId}" data-tip="${t("Not in your library: add it")}"`;
  return `
    <div class="skill-chart practice-chart"${where} role="button" tabindex="0">
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(title)}</div>
        <div class="t-sub">${esc(r.version)}</div>
      </div>
      <b class="num skill-chart-worth">${fixed(r.value, 2)}</b>
      <span class="skill-chart-mods">${mods ? esc(mods) : t("No mod")}</span>
      <b class="num practice-gain">+${fixed(gain, 2)}</b>
    </div>`;
}

/** One of the other player's osu!standard plays behind a skill (lib/osu-standard): like yours, with
 * osu!'s cover; a click opens it in the library, or offers to add it. */
function theirStdRow(play: ComparedOsuPlay, worth: number): string {
  const unicode = store.prefs.unicode;
  const title = `${(unicode && play.artistUnicode) || play.artist} - ${(unicode && play.titleUnicode) || play.title}`;
  const lib = play.library !== undefined ? mapIndexOf(play.library) : undefined;
  const cover = play.setId ? osuCoverUrl(play.setId) : "";
  const where = lib !== undefined ? ` data-map="${lib}"` : play.setId ? ` data-add="${play.setId}" data-tip="${t("Not in your library: add it")}"` : "";
  return `
    <div class="skill-chart them"${where} role="button" tabindex="0">
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(title)}</div>
        <div class="t-sub">${esc(play.version)}${lib === undefined ? ` · ${t("not in your library")}` : ""}</div>
      </div>
      <span class="skill-chart-mods">${esc(play.mods.join(""))}</span>
      <span class="num skill-chart-acc">${pct(play.acc)}</span>
      <b class="num skill-chart-worth">${fixed(worth, 2)}</b>
    </div>`;
}

/** One of the other player's plays behind a skill: like yours, with osu!'s cover; a click opens it
 * in the library, or offers to add it. */
function theirRow(c: Line["top"][number], skill: GoalSkill, charts: ComparedChart[]): string {
  const chart = charts.find((x) => x.id === c.map.id);
  const unicode = store.prefs.unicode;
  const title = chart ? `${(unicode && chart.artistUnicode) || chart.artist} - ${(unicode && chart.titleUnicode) || chart.title}` : c.map.version;
  const lib = chart?.library !== undefined ? mapIndexOf(chart.library) : undefined;
  const cover = chart?.setId ? `https://assets.ppy.sh/beatmaps/${chart.setId}/covers/list.jpg` : "";
  const where = lib !== undefined ? ` data-map="${lib}"` : chart?.setId ? ` data-add="${chart.setId}" data-tip="${t("Not in your library: add it")}"` : "";
  return `
    <div class="skill-chart them"${where} data-their="${esc(c.map.id)}" role="button" tabindex="0">
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(title)}</div>
        <div class="t-sub">${esc(c.map.version)}${lib === undefined ? ` · ${t("not in your library")}` : ""}</div>
      </div>
      <span class="skill-chart-mods">${esc(modsText(c.play as Play))}</span>
      ${accCell(c)}
      <b class="num skill-chart-worth" data-tip="${t("What this play is worth in {skill}", { skill: skillName(skill) })}">${fixed(c.worth, 2)}</b>
    </div>`;
}

/** How lazer plays a chart at a rate: Half Time or Double Time, with the speed adjusted off 0.75×
 * and 1.5× (shown like a play's mods). */
const rateMods = (rate: number): string =>
  rate === 1 ? "" : rate === 0.75 ? "HT" : rate === 1.5 ? "DT" : `${rate < 1 ? "HT" : "DT"} ${fixed(rate, 2)}×`;

function rateTip(rate: number): string {
  const mod = rate < 1 ? "Half Time" : "Double Time";
  return rate === 0.75 || rate === 1.5 ? `${mod}, ${num(rate)}×` : t("{mod} with its speed set to {rate}×", { mod, rate: fixed(rate, 2) });
}

/** A suggestion's MSD in the skillset, at the rate it's suggested at. */
function msdCell(s: Suggestion, skill: MsdSkill): string {
  const tip = s.rate !== 1 ? t("MSD in {skill} at {rate}×", { skill: SKILL_LABEL[skill], rate: fixed(s.rate, 2) }) : t("MSD in {skill}", { skill: SKILL_LABEL[skill] });
  return `<span class="num skill-chart-msd" data-tip="${tip}">${fixed(s.msd, 2)}</span>`;
}

const gainText = (aim: Aim, s: Suggestion): string => {
  const gain = aim.from !== null ? s.after - aim.from : null;
  return gain === null ? t("new") : gain < 0.005 ? `+&lt;${fixed(0.01, 2)}` : `+${fixed(gain, 2)}`;
};

/** One of their charts to practice on, like yours: osu!'s cover; a click opens it in the library or
 * offers to add it, and one you don't have can show what's like it in yours. */
function theirSuggestionRow(s: Suggestion, chart: ComparedChart, skill: MsdSkill, aim: Aim, web = false): string {
  const unicode = store.prefs.unicode;
  const title = `${(unicode && chart.artistUnicode) || chart.artist} - ${(unicode && chart.titleUnicode) || chart.title}`;
  const lib = chart.library !== undefined ? mapIndexOf(chart.library) : undefined;
  const cover = chart.setId ? `https://assets.ppy.sh/beatmaps/${chart.setId}/covers/list.jpg` : "";
  const where = lib !== undefined ? ` data-map="${lib}" data-rate="${s.rate}"` : chart.setId ? ` data-add="${chart.setId}" data-tip="${t("Not in your library: add it")}"` : "";
  const state = s.best ? t("your best {acc}", { acc: pct(s.best.play.acc) }) : lib !== undefined ? t("in your library") : t("not in your library");
  return `
    <div class="skill-chart practice-chart them"${where}${web ? "" : ` data-their="${esc(chart.id)}"`} role="button" tabindex="0">
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(title)}</div>
        <div class="t-sub">${[esc(chart.version), state].join(" · ")}</div>
      </div>
      ${msdCell(s, skill)}
      <span class="skill-chart-mods"${s.rate !== 1 ? ` data-tip="${rateTip(s.rate)}"` : ""}>${rateMods(s.rate)}</span>
      <b class="num practice-gain" data-tip="${gainTip(aim, s, skill)}">${gainText(aim, s)}</b>
      ${lib === undefined && !web ? `<button class="icon-btn like-btn" type="button" data-tip="${t("Like it in your library")}" aria-label="${t("Like it in your library")}">${icon("similar")}</button>` : "<span></span>"}
    </div>`;
}

/** One chart to practice on: what it is, the rate to play it at, its MSD there, and what a pass at
 * Etterna's reference accuracy would make of the skill. */
function suggestionRow(s: Suggestion, skill: MsdSkill, aim: Aim, state: string): string {
  const snap = store.snap!;
  const set = snap.sets[s.map.set];
  const bg = s.map.bg ?? set.bg;
  return `
    <div class="skill-chart practice-chart" data-map="${s.mapIdx}" data-rate="${s.rate}" role="button" tabindex="0">
      <span class="t-art${bg ? "" : " img-missing"}">${bg ? `<img src="${thumbUrl(bg, 160)}" alt="" loading="lazy" decoding="async" />` : ""}</span>
      <div class="prow-text">
        <div class="t-title">${esc(displayTitle(set, store.prefs.unicode))}</div>
        <div class="t-sub">${[esc(s.map.version), state].filter(Boolean).join(" · ")}</div>
      </div>
      ${msdCell(s, skill)}
      <span class="skill-chart-mods"${s.rate !== 1 ? ` data-tip="${rateTip(s.rate)}"` : ""}>${rateMods(s.rate)}</span>
      <b class="num practice-gain" data-tip="${gainTip(aim, s, skill)}">${gainText(aim, s)}</b>
    </div>`;
}

/** What a pass at Etterna's reference accuracy on a suggestion would make of the skill. */
function gainTip(aim: Aim, s: Suggestion, skill: MsdSkill): string {
  const vars = { wife: pct(REF_WIFE, 0), skill: SKILL_LABEL[skill], from: aim.from !== null ? fixed(aim.from, 2) : "", to: fixed(s.after, 2) };
  return aim.from !== null ? t("A pass at {wife} Wife here takes {skill} from {from} to {to}", vars) : t("A pass at {wife} Wife here starts {skill} at {to}", vars);
}

/** The seven skillsets around a heptagon: now (filled) and 90 days ago (dashed), or the compared
 * player. The centre isn't zero, so small differences show. */
/** A sheet the radar can draw: skillsets with their value and plays. osu!mania passes its
 * `SkillSheet`; osu!standard passes its own skillsets with explicit `labels`. */
type RadarSheet = { skills: { skillset: GoalSkill | string; value: number | null }[]; plays: number };

function radar(now: RadarSheet, then: RadarSheet, goals: (number | null)[], vs: { name: string; sheet: RadarSheet } | null = null, axisLabels?: string[]): string {
  const other = vs ? vs.sheet : then;
  const values = [...[...now.skills, ...other.skills].map((s) => s.value), ...goals].filter((v): v is number => v !== null);
  const max = values.length ? Math.max(...values) : 10;
  const min = values.length ? Math.min(...values) : 0;
  const span = max - min;
  // Standard's open scale needs useful spacing for both tiny and very large ratings.
  const rawStep = Math.max(0.01, span / 5);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const openStep = [1, 2, 5, 10].find((v) => v * magnitude >= rawStep)! * magnitude;
  const step = axisLabels ? openStep : span > 16 ? 5 : span > 6 ? 2 : 1;
  const lo = Math.max(0, Math.floor((min - step) / step) * step);
  const hi = Math.max(lo + step, Math.ceil((max + step * 0.25) / step) * step);
  const R = 100;
  const n = now.skills.length;
  const labelOf = (s: { skillset: GoalSkill | string }, i: number): string => axisLabels?.[i] ?? SKILL_LABEL[s.skillset as MsdSkill] ?? String(s.skillset);
  const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const at = (i: number, v: number | null): [number, number] => {
    const r = v === null ? 0 : (Math.max(0, v - lo) / (hi - lo)) * R;
    return [Math.cos(angle(i)) * r, Math.sin(angle(i)) * r];
  };
  const poly = (pts: [number, number][]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const rings: string[] = [];
  for (let v = lo + step; v <= hi + 1e-6; v += step) {
    const r = ((v - lo) / (hi - lo)) * R;
    const pts = now.skills.map((_, i) => [Math.cos(angle(i)) * r, Math.sin(angle(i)) * r] as [number, number]);
    rings.push(`<polygon class="ring" points="${poly(pts)}" />`);
    rings.push(`<text class="ring-label" x="4" y="${(-r + 3).toFixed(1)}">${axisLabels ? fixed(v, Math.max(0, -Math.floor(Math.log10(step)))) : Math.round(v)}</text>`);
  }
  const spokes = now.skills.map((_, i) => {
    const [x, y] = at(i, hi);
    return `<line class="spoke" x1="0" y1="0" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" />`;
  }).join("");
  const nowPts = now.skills.map((s, i) => at(i, s.value));
  // comparing: their polygon instead of 90 days ago
  const hasThen = !vs && then.skills.some((s) => s.value !== null) && then.skills.some((s, i) => s.value !== now.skills[i].value);
  const thenPoly = hasThen ? `<polygon class="then" points="${poly(then.skills.map((s, i) => at(i, s.value)))}" />` : "";
  const themPoly = vs && vs.sheet.skills.some((s) => s.value !== null) ? `<polygon class="them" points="${poly(vs.sheet.skills.map((s, i) => at(i, s.value)))}" />` : "";
  const few = now.plays < FEW_PLAYS;
  const dots = now.skills
    .map((s, i) => {
      if (s.value === null) return "";
      const [x, y] = nowPts[i];
      return `<circle class="dot${few ? " guess" : ""}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" />`;
    })
    .join("");
  const marks = goals
    .map((v, i) => {
      if (v === null) return "";
      const [x, y] = at(i, v);
      return `<path class="goal-mark" d="M${x.toFixed(1)} ${(y - 4.2).toFixed(1)}l4.2 4.2-4.2 4.2-4.2-4.2z"><title>${t("Goal: {value}", { value: fixed(v, 2) })}</title></path>`;
    })
    .join("");
  const labels = now.skills
    .map((s, i) => {
      const [x, y] = at(i, hi);
      const k = 1.17;
      const anchor = Math.abs(x) < 1 ? "middle" : x > 0 ? "start" : "end";
      const dy = y < -1 ? -4 : y > 1 ? 14 : 4;
      const theirs = vs ? vs.sheet.skills[i].value : undefined;
      const value =
        theirs === undefined
          ? `<tspan class="axis-value" x="${(x * k).toFixed(1)}" dy="13">${s.value !== null ? fixed(s.value, 2) : "–"}</tspan>`
          : `<tspan class="axis-value" x="${(x * k).toFixed(1)}" dy="13">${s.value !== null ? fixed(s.value, 2) : "–"}</tspan><tspan class="axis-them"> · ${theirs !== null ? fixed(theirs, 2) : "–"}</tspan>`;
      return `<text class="axis-label" x="${(x * k).toFixed(1)}" y="${(y * k + dy).toFixed(1)}" text-anchor="${anchor}">${labelOf(s, i)}${value}</text>`;
    })
    .join("");
  return `
    <svg class="radar" viewBox="-170 -140 340 290" role="img" aria-label="${t("Skill per skillset")}">
      ${rings.join("")}${spokes}${thenPoly}${themPoly}
      <polygon class="now" points="${poly(nowPts)}" />
      ${dots}${marks}${labels}
    </svg>
    <div class="radar-legend">
      <span class="lg-now">${vs ? t("You") : t("Now")}</span>
      ${hasThen ? `<span class="lg-then">${t("90 days ago")}</span>` : ""}
      ${vs ? `<span class="lg-them">${esc(vs.name)}</span>` : ""}
      ${goals.some((v) => v !== null) ? `<span class="lg-goal">${t("Goal")}</span>` : ""}
    </div>`;
}

/** osu!mania passes osu! knows (top plays, recent ones, the cloud's) on charts that aren't in the
 *  library: MinaCalc needs the chart to rate them, so they don't count yet. */
function missingPasses(h: History): { passes: number; sets: number[] } {
  const sets = new Set<number>();
  let passes = 0;
  for (const p of h.plays) {
    if (p.mode !== 3 || p.failed || p.map !== undefined || p.beatmap === undefined) continue;
    const b = h.beatmaps[p.beatmap];
    if (!b?.setId || b.mode !== 3) continue;
    passes++;
    sets.add(b.setId);
  }
  return { passes, sets: [...sets] };
}

const missingSets = (h: History): number[] => missingPasses(h).sets;

/** The note that some passes are on charts you don't have, with a button that downloads them. */
function missingHtml(h: History): string {
  const { passes, sets } = missingPasses(h);
  if (!sets.length) return "";
  return `
    <div class="skills-missing">${icon("info")}
      <span>${tn(passes, "{n} osu!mania pass is on a chart you don't have, so it doesn't count here yet.", "{n} osu!mania passes are on charts you don't have, so they don't count here yet.")}</span>
      <button class="btn btn-sm skills-missing-get" type="button">${icon("download")}<span>${tn(sets.length, "Download the set", "Download the {n} sets")}</span></button>
    </div>`;
}
