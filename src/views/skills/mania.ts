/* mania.ts: osu!mania on the Skills page: Etterna's seven skillsets, worked out here (lib/skills) from what MinaCalc
 * says every pass is worth. */
import { api, asApiError } from "../../lib/api";
import { asMaps, compareNow, compareWith, type ComparedChart, endCompare } from "../../lib/compare";
import { displayTitle, esc, fixed, num, pct, relativeTime } from "../../lib/format";
import { type Goal, type GoalSkill, goalNow, isStdGoal, skillName } from "../../lib/goals";
import { currentContext, goalsNow } from "../../lib/goals-store";
import { historyNow, mapIndexOf, modsText } from "../../lib/history";
import { t, tn } from "../../lib/i18n";
import { remembering } from "../../lib/remember";
import { similarTo } from "../../lib/similar";
import {
  type Aim, bestByChart, bestPerChart, chartKey, type Counted, easiestAim, FEW_PLAYS, foundVibro, keyModes, looksOverrated, MORE_SUGGESTIONS, type MsdRows, type Practice, practice, rateOf,
  SKILL_LABEL, skillHistory, SKILLSETS, type SkillPoint, skills, type SkillSheet, suggest, type Suggestion, SUGGESTIONS, TOP,
} from "../../lib/skills";
import { countAgain, leaveOut, leftOutList, leftOutNow } from "../../lib/skills-left-out";
import { store } from "../../lib/store";
import type { History, MapRow, MsdSkill, PatternName } from "../../lib/types";
import { ownedMap, webMaps, webMapsReady } from "../../lib/web-maps";
import { type MenuEntry, openMenu, toast } from "../../ui/controls";
import { icon, type IconName } from "../../ui/icons";
import { openSet } from "../actions";
import { type GoalPreset, openGoalDialog } from "../goal-dialog";
import { openImport } from "../import";
import { type Comparing, type Game, type Nothing, type Sheet, type SkillLine, THEN } from "./game";
import { button, practiceHtml, type PracticeGroup } from "./practice";
import { osuMap, ownMap, type Row } from "./rows";

const MANIA = 3;
/** charts from osu! that are rated for one look */
const RATED = 60;
/** as far from what they play, in stars */
const NEAR = 0.7;
/** of the compared player's for each skillset, and of one's own that are like one of theirs */
const THEIRS = 3;
const ALIKE = 5;
/** what Etterna expects of a pass: a chart is as hard as such a one is worth */
const EXPECTED = 0.93;

const MEANS: Record<GoalSkill, string> = {
  overall: t("All seven skillsets together, as Etterna counts them."),
  stream: t("Single notes, one after the other."),
  jumpstream: t("Streams with chords of two in them."),
  handstream: t("Streams with chords of three in them."),
  stamina: t("Hard parts that go on for a long time."),
  jackspeed: t("The same key again and again."),
  chordjack: t("Chord after chord, with keys that repeat."),
  technical: t("Uneven rhythms and awkward patterns."),
};
/** what's looked for in a chart to practise a skillset */
const PATTERNS: Partial<Record<string, PatternName>> = { stream: "stream", jumpstream: "jumpstream", handstream: "handstream", chordjack: "chordjack", jackspeed: "jacks" };

/** Charts from elsewhere, as they are and as the library would have them. */
interface Charts {
  charts: ComparedChart[];
  maps: MapRow[];
}
type Web = { status: "none" } | { status: "loading"; keys: number } | { status: "error"; keys: number; error: string } | ({ status: "ready"; keys: number } & Charts);
/** Everything a look at the page needs, for the number of keys that's shown. */
interface Now {
  history: History;
  maps: MapRow[];
  keys: number;
  counted: Counted[];
  sheet: SkillSheet;
}

export class ManiaSkills implements Game {
  readonly name = "osu!mania";
  private wanted: number | null = null;
  private all = false;
  /** skillsets with more suggestions */
  private readonly more = new Set<string>();
  private web: Web = { status: "none" };
  /** how hard the library's charts are, by their number of keys; null while that's asked for */
  private rows: { of: MapRow[] | null; by: Map<number, Map<number, MsdRows> | null> } = { of: null, by: new Map() };

  private readonly counted = remembering<Counted[]>();
  private readonly before = remembering<SkillSheet>();
  private readonly past = remembering<SkillPoint[]>();
  private readonly plan = remembering<Practice[]>();

  constructor(private readonly redraw: () => void) {}
  forget(): void {}

  // ── the skills ──

  /** Those one has played with, then those the compared player has. */
  private get modes(): number[] {
    const [history, snap, them] = [historyNow(), store.snap, this.them];
    if (!history || !snap) return [];
    const own = keyModes(history.plays, mapIndexOf, snap.maps);
    const others = them ? keyModes(them.data.plays, (id) => them.index.get(id ?? ""), them.maps) : [];
    return [...new Set([...own, ...others].map(({ keys }) => keys))];
  }
  private get them() {
    const now = compareNow();
    return now?.status === "ready" ? now : null;
  }
  private now(): Now | null {
    const [history, snap, modes] = [historyNow(), store.snap, this.modes];
    if (!history || !snap || !modes.length) return null;
    const keys = modes.includes(this.wanted ?? 0) ? this.wanted! : modes[0];
    const leftOut = leftOutNow();
    const counted = this.counted([history.plays, snap.maps, keys, leftOut], () => bestPerChart(history.plays, mapIndexOf, snap.maps, keys, { leftOut }));
    return { history, maps: snap.maps, keys, counted, sheet: skills(counted) };
  }

  keys(): { all: number[]; now: number } | null {
    const now = this.now();
    return now && { all: this.modes, now: now.keys };
  }
  pickKeys(keys: number): void {
    this.wanted = keys;
    this.more.clear();
    this.all = false;
    this.redraw();
  }

  sheet(): Sheet | Nothing | null {
    if (!historyNow() || !store.snap) return null;
    const now = this.now();
    if (!now) {
      return {
        title: t("Skills come from your osu!mania plays"),
        about: t("osu!mate rates your osu!mania passes the way Etterna does. Once you've passed some 4K to 7K charts that are in your library, you'll see here what you're good at."),
      };
    }
    const { history: { plays }, maps, keys, counted, sheet } = now;
    const leftOut = leftOutNow();
    const them = this.them;
    const theirs = them && bestPerChart(them.data.plays, (id) => them.index.get(id ?? ""), them.maps, keys, { leftOut });
    const theirSheet = theirs && skills(theirs);
    const before = this.before([plays, maps, keys, leftOut], () => skills(bestPerChart(plays, mapIndexOf, maps, keys, { until: Date.now() - THEN, leftOut })));
    const few = sheet.plays < FEW_PLAYS;
    // while it fills up every play moves it, which isn't getting better
    const steady = !few && before.plays >= FEW_PLAYS;
    const goals = (goalsNow() ?? []).filter((goal) => goal.kind === "skill" && !goal.done && goal.keys === keys);

    const line = (id: GoalSkill): SkillLine => {
      const nth = SKILLSETS.indexOf(id as MsdSkill);
      const { value, top, notes } = partOf(sheet, counted, nth);
      const targets = goals.flatMap((goal) => (goal.kind === "skill" && goal.skillset === id ? [goal.target] : []));
      return {
        id, value, notes, name: skillName(id), about: MEANS[id], guess: few,
        playsTitle: nth < 0 ? t("Your best plays") : t("Your best plays for it"),
        before: steady ? (nth < 0 ? before.overall : before.skills[nth].value) : null,
        goal: targets.length ? Math.min(...targets) : null,
        plays: () => top.map((one) => ownPlay(one, id, value, sheet.plays)),
        them: them && theirSheet && {
          value: partOf(theirSheet, theirs, nth).value, note: tn(theirSheet.plays, "{n} pass", "{n} passes"),
          plays: () => partOf(theirSheet, theirs, nth).top.map((one) => theirPlay(one, id, them.data.charts[one.mapIdx])),
        } || undefined,
      };
    };
    return {
      facts: [`osu!mania ${keys}K`, tn(sheet.plays, "{n} pass rated", "{n} passes rated"), few ? t("still filling up") : ""].filter(Boolean),
      lines: (["overall", ...SKILLSETS] as GoalSkill[]).map(line), them: them?.data.player.name,
      trend: () => this.past([plays, maps, keys, leftOut], () => skillHistory(plays, mapIndexOf, maps, keys, leftOut)),
    };
  }

  // ── somebody else ──

  comparing(): Comparing | null {
    const now = compareNow();
    if (now?.status !== "ready") return now;
    const { player, plays, unreadable } = now.data;
    const passed = new Set(plays.filter(({ failed }) => !failed).map(({ map }) => map)).size;
    const facts = [tn(passed, "{n} chart passed", "{n} charts passed"), unreadable ? tn(unreadable, "{n} chart no mirror had", "{n} charts no mirror had") : ""];
    return { status: "ready", name: player.name || now.name, player, facts: facts.filter(Boolean) };
  }
  compare = (name: string): void => void compareWith(name);
  endCompare = endCompare;

  // ── goals ──

  owns = (goal: Goal): boolean => !isStdGoal(goal);
  goalNow(goal: Goal): number | null {
    const context = currentContext();
    return context && goalNow(goal, context);
  }
  goalPreset(line?: string): GoalPreset {
    const now = this.now();
    const weakest = now?.sheet.skills.filter(({ value }) => value !== null).sort((a, b) => a.value! - b.value!)[0]?.skillset;
    return { kind: "skill", ruleset: "mania", keys: now?.keys, skillset: (line as GoalSkill | undefined) ?? weakest };
  }

  // ── practice ──

  /** How hard the library's charts are at each speed; null while it isn't known. */
  private msd({ maps, keys }: Now): Map<number, MsdRows> | null {
    if (this.rows.of !== maps) this.rows = { of: maps, by: new Map() };
    const { by } = this.rows;
    if (!by.has(keys)) {
      by.set(keys, null);
      api.msdRates(keys).catch(() => ({})).then((rated: Record<string, MsdRows>) => {
        by.set(keys, new Map(Object.entries(rated).flatMap(([id, rows]) => (mapIndexOf(id) === undefined ? [] : [[mapIndexOf(id)!, rows]]))));
        if (this.rows.by === by) this.redraw();
      });
    }
    return by.get(keys) ?? null;
  }

  practiceHtml(): string {
    const now = this.now();
    if (!now) return "";
    const { history: { plays }, maps, keys, counted, sheet } = now;
    const { source } = webMaps(MANIA);
    const online = source === "web" || source === "loading";
    const leftOut = leftOutNow();
    const note = (text: string): string => `<p class="panel chart-note">${text}</p>`;
    const msd = this.msd(now);
    if (!online && !msd) return practiceHtml({ source, body: `<div class="skeleton practice-wait"></div>` });
    if (!online && !msd!.size) return practiceHtml({ source, body: note(t("osu!mate is still working out the MSD of your charts. Suggestions show up here once that's done.")) });

    const tried = new Map<number, boolean>();
    for (const { mode, map, failed } of plays) {
      const place = mode === MANIA ? mapIndexOf(map) : undefined;
      if (place !== undefined) tried.set(place, tried.get(place) || !failed);
    }
    const played = new Set(tried.keys());
    // online the library isn't asked, only how hard it should be
    const plan = this.plan([plays, maps, keys, leftOut, online ? null : msd, [...this.more].join()], () =>
      practice(sheet.skills, counted, maps, keys, (map) => (online ? undefined : msd!.get(map)), { played, leftOut, shown: (skillset) => this.shown(skillset) }));
    if (!plan.length) return "";

    const them = this.them;
    const theirs = them && picksOf(plan, counted, { charts: them.data.charts, maps: them.maps }, keys, played, THEIRS, new Set(online ? [] : plan.flatMap(({ skill, picks }) => picks.slice(0, this.shown(skill.skillset)).map(({ mapIdx }) => mapIdx))));
    const others = (skill: MsdSkill): PracticeGroup["others"] => {
      const picks = theirs?.get(skill) ?? [];
      return picks.length ? { title: t("From {name}'s plays", { name: esc(them!.data.player.name) }), rows: picks.map((pick) => pickRow(pick, skill, aimOf(plan, skill), them!.data.charts[pick.mapIdx], true)) } : undefined;
    };
    const common = ({ skill, aim }: Practice): Omit<PracticeGroup, "rows"> => ({ id: skill.skillset, name: SKILL_LABEL[skill.skillset], from: aim.from, lo: aim.lo, hi: aim.hi, others: others(skill.skillset) });

    if (online) {
      const { web } = this;
      if (web.status === "loading" && web.keys === keys) return practiceHtml({ source, body: note(t("Reading maps from osu!. The first time takes a minute.")) });
      if (web.status === "error" && web.keys === keys) return practiceHtml({ source, tools: button("find", t("Try again"), "refresh"), body: note(esc(web.error)) });
      if (web.status !== "ready" || web.keys !== keys) return practiceHtml({ source, body: `<div class="panel practice-ask">${button("find", t("Find practice maps"), "compass", "btn-primary")}</div>` });
      const found = picksOf(plan, counted, web, keys, played, SUGGESTIONS);
      // who's just begun is below every ranked chart: the easiest ones then
      const rated = web.charts.map(({ msdRates }) => msdRates);
      const easy = plan.flatMap((one) => {
        const aim = found.get(one.skill.skillset)?.length ? null : easiestAim(SKILLSETS.indexOf(one.skill.skillset), one.aim, rated);
        return aim ? [{ ...one, aim }] : [];
      });
      const easiest = picksOf(easy, counted, web, keys, played, SUGGESTIONS);
      const groups = plan.map((one): PracticeGroup => {
        const { skillset } = one.skill;
        const picks = found.get(skillset)?.length ? found.get(skillset)! : easiest.get(skillset) ?? [];
        const said = !picks.length ? t("Nothing found for this skillset right now.") : easiest.get(skillset)?.length ? t("All above your level so far. These are the easiest ones found.") : undefined;
        return { ...common(one), note: said, rows: picks.map((pick) => pickRow(pick, skillset, one.aim, web.charts[pick.mapIdx])) };
      });
      // few ranked charts are about some of them
      const order = [...groups.filter(({ rows }) => rows.length), ...groups.filter(({ rows }) => !rows.length)];
      return practiceHtml({ source, all: this.all, groups: order, tools: button("find", t("Other maps"), "refresh") });
    }

    const groups = plan.map((one): PracticeGroup => {
      const { skill: { skillset }, aim, picks } = one;
      const band = t("{lo} to {hi}", { lo: fixed(aim.lo, 2), hi: fixed(aim.hi, 2) });
      return {
        ...common(one), more: picks.length > SUGGESTIONS ? this.more.has(skillset) : undefined,
        note: picks.length ? undefined : t("Nothing in your library that's mostly {skill} reaches {band}, not even at 0.75× to 1.5×.", { skill: SKILL_LABEL[skillset], band }),
        rows: picks.slice(0, this.shown(skillset)).map((pick) => pickRow(pick, skillset, aim, undefined, false, tried.get(pick.mapIdx))),
      };
    });
    return practiceHtml({ source, all: this.all, groups });
  }
  private shown = (skillset: MsdSkill): number => (this.more.has(skillset) ? MORE_SUGGESTIONS : SUGGESTIONS);

  /** Has some of osu!'s charts rated that are about as hard as what's played. */
  private async find(): Promise<void> {
    const now = this.now();
    if (!now) return;
    const { keys, history, counted } = now;
    const loading: Web = (this.web = { status: "loading", keys });
    this.redraw();
    let next: Web;
    try {
      const { rows } = await webMapsReady(MANIA);
      const best = counted.map(({ map }) => map.sr).sort((a, b) => b - a).slice(0, 40);
      const level = best[best.length >> 1] ?? 3;
      const done = new Set(history.plays.map(({ beatmapId }) => beatmapId));
      // beginners get everything that's easier too
      const near = rows.filter(({ cs, sr, web }) => Math.round(cs) === keys && sr <= level + NEAR && (level < 2.5 || sr >= level - NEAR) && !done.has(web.beatmap));
      const some = near.map(({ web }) => ({ web, at: Math.random() })).sort((a, b) => a.at - b.at).slice(0, RATED).map(({ web }) => web);
      const sets = new Map(some.map(({ beatmap, set }) => [beatmap, set]));
      const rated = some.length ? await api.rateCharts([...sets.keys()]) : [];
      const charts = rated.map((chart): ComparedChart => {
        const own = ownedMap(chart.beatmapId);
        return { ...chart, setId: chart.setId ?? sets.get(chart.beatmapId), library: own === undefined ? undefined : store.snap?.maps[own].id };
      });
      next = { status: "ready", keys, charts, maps: asMaps(charts) };
    } catch (error) {
      next = { status: "error", keys, error: asApiError(error).message };
    }
    if (this.web !== loading) return;
    this.web = next;
    this.redraw();
  }

  // ── what else there is ──

  moreHtml(): string {
    const history = historyNow();
    if (!history) return "";
    const { passes, sets } = missing(history);
    const now = this.now();
    return (sets.length ? `
      <div class="play-note">${icon("info")}<span>${tn(passes, "{n} osu!mania pass is on a chart you don't have, so it doesn't count here yet.", "{n} osu!mania passes are on charts you don't have, so they don't count here yet.")}</span>${button("get", tn(sets.length, "Download the set", "Download the {n} sets"), "download", "")}</div>` : "")
      + (now ? leftOutHtml(now) : "");
  }

  act(what: string, el: HTMLElement): void {
    const row = el.closest<HTMLElement>(".skill-row");
    switch (what) {
      case "find": return void this.find();
      case "get": return openImport(missing(historyNow()!).sets.map(setAddress).join("\n"));
      case "leave": return this.leave(Number(row!.dataset.map));
      case "again": return countAgain(el.dataset.key!);
      case "alike": return this.alikeMenu(el, row!.dataset.their!);
      case "all": this.all = !this.all; break;
      case "more": {
        const { skill } = el.closest<HTMLElement>("[data-skill]")!.dataset;
        if (!this.more.delete(skill!)) this.more.add(skill!);
      }
    }
    this.redraw();
  }

  private leave(place: number): void {
    const map = store.snap!.maps[place];
    const name = leaveOut(map);
    toast(t("Left out of the skills: {name}", { name }), { action: { label: t("Undo"), run: () => countAgain(chartKey(map), map.id) } });
  }

  menu(place: number, row: HTMLElement): ReturnType<NonNullable<Game["menu"]>> {
    const rate = Number(row.dataset.rate) || undefined;
    return {
      practice: { rate, pattern: PATTERNS[row.closest<HTMLElement>("[data-skill]")?.dataset.skill ?? ""] },
      extra: [
        { label: t("Set a goal…"), icon: "flag", action: () => openGoalDialog({ kind: "chart", ruleset: "mania", mapIdx: place, rate }) },
        { label: t("Leave out of the skills"), icon: "eye-off", action: () => this.leave(place) },
      ],
    };
  }

  /** What there is in the library instead of a chart of theirs. */
  private alikeMenu(at: Element, id: string): void {
    const [them, snap] = [this.them, store.snap];
    const place = them?.index.get(id);
    if (!them || !snap || place === undefined) return;
    const chart = them.data.charts[place];
    const name = (title: string, version: string): string => `${title}\n${version}`.toLowerCase();
    const found = similarTo(them.maps[place], snap.maps, { limit: ALIKE, same: ({ set, version }) => name(set < 0 ? chart.title : snap.sets[set]?.title ?? "", version) });
    const short = (words: string, most: number): string => (words.length > most ? `${words.slice(0, most - 1)}…` : words);
    const entries: MenuEntry[] = found.map(({ mapIdx, score }) => {
      const { set, version, sr } = snap.maps[mapIdx];
      return {
        label: `${short(displayTitle(snap.sets[set], store.prefs.unicode), 34)} [${short(version, 22)}]`, icon: "similar", hint: `${fixed(sr, 2)}★ · ${pct(score, 0)}`,
        action: () => openSet(set, mapIdx, { similar: true }),
      };
    });
    openMenu(at, [
      ...(chart.setId ? [{ label: t("Add to osu!lazer…"), icon: "download", action: () => openImport(setAddress(chart.setId!)) }, "sep"] as MenuEntry[] : []),
      { group: t("Like it in your library") },
      ...(entries.length ? entries : [{ label: t("Nothing much like it"), icon: "similar", disabled: true } as MenuEntry]),
    ], { minWidth: 300 });
  }
}

const setAddress = (set: number): string => `https://osu.ppy.sh/beatmapsets/${set}`;

/** Overall (-1) or the nth skillset of a sheet, and the plays behind it. */
function partOf(sheet: SkillSheet, counted: Counted[], nth: number): { value: number | null; top: (Counted & { worth: number })[]; notes: SkillLine["notes"] } {
  if (nth < 0) return { value: sheet.overall, top: counted.slice(0, TOP).map((one) => ({ ...one, worth: one.ssr[0] })), notes: [] };
  const { value, top, carrying, overrated } = sheet.skills[nth];
  const notes = [
    ...(carrying ? [{ text: tn(carrying, "{n} play carries it", "{n} plays carry it"), tip: t("Plays worth more than this skill: only they lift it, the rest adds nothing") }] : []),
    ...(overrated ? [{ text: tn(overrated, "{n} looks overrated", "{n} look overrated"), tip: t("Worth far more than this skill, maybe overrated"), warn: true }] : []),
  ];
  return { value, top, notes };
}

const accuracy = ({ play, wife }: Counted): Row["cells"][number] => ({ kind: "dim", text: pct(play.acc), tip: t("{wife} as Etterna counts it", { wife: pct(wife) }) });
const worthCell = (worth: number, skill: GoalSkill): Row["cells"][number] => ({ kind: "strong", text: fixed(worth, 2), tip: t("What this play is worth in {skill}", { skill: skillName(skill) }) });

function ownPlay(one: Counted & { worth: number }, skill: GoalSkill, value: number | null, plays: number): Row {
  const { map, mapIdx, play, worth } = one;
  const odd = skill !== "overall" && looksOverrated(worth, value, plays);
  const sign = (name: IconName, tip: string, warn = false): string => `<i class="sign${warn ? " warn" : ""}" data-tip="${tip}">${icon(name)}</i>`;
  const signs = (odd ? sign("alert", t("Looks overrated: worth far more than your {skill}", { skill: skillName(skill) }), true) : "") + (play.vibro === "adjusted" ? sign("info", t("Vibro parts cut out before rating")) : "");
  return {
    ...ownMap(map, mapIdx), odd, about: signs + esc(map.version), cells: [{ kind: "mods", text: esc(modsText(play)) }, accuracy(one), worthCell(worth, skill)],
    end: `<button class="icon-btn sm" type="button" data-do="leave" data-tip="${t("Leave out of the skills")}" aria-label="${t("Leave out of the skills")}">${icon("eye-off")}</button>`,
  };
}
function theirPlay(one: Counted & { worth: number }, skill: GoalSkill, chart: ComparedChart): Row {
  const where = osuMap(chart);
  return {
    ...where, about: esc(chart.version) + (where.map === undefined ? ` · ${t("not in your library")}` : ""), attrs: `data-their="${esc(chart.id)}"`,
    cells: [{ kind: "mods", text: esc(modsText(one.play)) }, accuracy(one), worthCell(one.worth, skill)],
  };
}

const aimOf = (plan: Practice[], skillset: MsdSkill): Aim => plan.find(({ skill }) => skill.skillset === skillset)!.aim;

/** What's good for each skill among charts from elsewhere; none twice, and none of the library's in `shown`. */
function picksOf(plan: Pick<Practice, "skill" | "aim">[], counted: Counted[], { charts, maps }: Charts, keys: number, played: Set<number>, limit: number, shown = new Set<number>()): Map<MsdSkill, Suggestion[]> {
  const own = charts.map(({ library }) => mapIndexOf(library));
  const those = (places: Set<number>): Set<number> => new Set([...own.keys()].filter((i) => own[i] !== undefined && places.has(own[i])));
  const [exclude, known] = [those(shown), those(played)];
  return new Map(plan.map(({ skill: { skillset }, aim }) => {
    const nth = SKILLSETS.indexOf(skillset);
    const best = bestByChart(counted, nth);
    const picks = suggest(nth, aim, counted, maps, keys, (i) => charts[i].msdRates, { played: known, exclude, limit, bestOf: (i) => (own[i] === undefined ? undefined : best.get(chartKey(store.snap!.maps[own[i]]))) });
    for (const { mapIdx } of picks) exclude.add(mapIdx);
    return [skillset, picks];
  }));
}

/** `chart`: if it's not from the library. `passed`: if it was played at all. */
function pickRow(pick: Suggestion, skillset: MsdSkill, { from }: Aim, chart?: ComparedChart, theirs = false, passed?: boolean): Row {
  const { rate, msd, after, best, map, mapIdx } = pick;
  const skill = SKILL_LABEL[skillset];
  const where = chart ? osuMap(chart) : ownMap(map, mapIdx);
  const usual = rate === 0.75 || rate === 1.5;
  const mod = rate < 1 ? "HT" : "DT";
  const speed = fixed(rate, 2);
  const slower = rate < 1 ? "Half Time" : "Double Time";
  const gain = after - (from ?? 0);
  const words = { wife: pct(EXPECTED, 0), skill, from: fixed(from ?? 0, 2), to: fixed(after, 2) };
  const played = best
    ? rateOf(best.play) === 1 ? t("your best {acc}", { acc: pct(best.play.acc) }) : t("your best {acc} at {rate}×", { acc: pct(best.play.acc), rate: fixed(rateOf(best.play), 2) })
    : passed === undefined ? (chart && where.map !== undefined ? t("in your library") : "") : passed ? t("played") : t("not passed yet");
  return {
    ...where, about: [esc(map.version), played].filter(Boolean).join(" · "), attrs: `data-rate="${rate}"${theirs ? ` data-their="${esc(chart!.id)}"` : ""}`,
    cells: [
      { kind: "mods", text: rate === 1 ? "" : usual ? mod : `${mod} ${speed}×`, tip: rate === 1 ? undefined : usual ? `${slower}, ${num(rate)}×` : t("{mod} with its speed set to {rate}×", { mod: slower, rate: speed }) },
      { kind: "dim", text: fixed(msd, 2), tip: rate === 1 ? t("MSD in {skill}", { skill }) : t("MSD in {skill} at {rate}×", { skill, rate: speed }) },
      {
        kind: "good", text: from === null ? t("new") : gain < 0.005 ? `+&lt;${fixed(0.01, 2)}` : `+${fixed(gain, 2)}`,
        tip: from === null ? t("A pass at {wife} Wife here starts {skill} at {to}", words) : t("A pass at {wife} Wife here takes {skill} from {from} to {to}", words),
      },
    ],
    end: theirs && where.map === undefined ? `<button class="icon-btn sm" type="button" data-do="alike" data-tip="${t("Like it in your library")}" aria-label="${t("Like it in your library")}">${icon("similar")}</button>` : "",
  };
}

/** Passes that can't be rated, as their charts aren't there. */
function missing({ plays, beatmaps }: History): { passes: number; sets: number[] } {
  const sets = plays.flatMap(({ mode, failed, map, beatmap }) => {
    const about = mode === MANIA && !failed && map === undefined && beatmap !== undefined ? beatmaps[beatmap] : undefined;
    return about?.mode === MANIA && about.setId ? [about.setId] : [];
  });
  return { passes: sets.length, sets: [...new Set(sets)] };
}

function leftOutHtml({ history: { plays }, maps, keys }: Now): string {
  const own = leftOutList();
  const found = foundVibro(plays, mapIndexOf, maps, keys);
  if (!own.length && !found.length) return "";
  const WHY = {
    vibro: [t("Vibro"), t("Parts no hand plays as written, like jacks or trills past a finger's speed")],
    unrateable: [t("Can't be rated"), t("Notes MinaCalc can't follow, like jumptrills or chords split into single notes")],
  };
  const ownRows = own.map(({ key, name, at }) => `<div><b>${esc(name)}</b><span>${relativeTime(at)}</span><button class="btn btn-sm btn-ghost" type="button" data-do="again" data-key="${esc(key)}">${t("Count again")}</button></div>`);
  const foundRows = found.map(({ map, mapIdx, kind, rates }) => `
    <div data-map="${mapIdx}" role="button" tabindex="0"><b>${esc(`${displayTitle(store.snap!.sets[map.set], store.prefs.unicode)} [${map.version}]`)}</b><span data-tip="${esc(WHY[kind][1])}">${WHY[kind][0]}</span><span class="num">${rates.map((rate) => `${fixed(rate, 2)}×`).join(", ")}</span></div>`);
  const list = (title: string, rows: string[]): string => (rows.length ? `<h3 class="label-caps">${title}</h3><div class="panel skill-out">${rows.join("")}</div>` : "");
  return `<section class="section"><h2 class="section-title">${t("Left out")} <span class="section-count">${num(own.length + found.length)}</span></h2>${list(t("By you"), ownRows)}${list(t("By osu!mate"), foundRows)}</section>`;
}
