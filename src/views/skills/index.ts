/* index.ts: the Skills page: what the player is good at, over time and against somebody else, what they aim for, and
 * maps to get there. game.ts has what differs between osu!standard and osu!mania. */
import { compareEvents } from "../../lib/compare";
import { esc, fixed } from "../../lib/format";
import { goalEvents, loadGoals } from "../../lib/goals-store";
import { historyEvents, loadHistory } from "../../lib/history";
import { t } from "../../lib/i18n";
import { events, store } from "../../lib/store";
import { webEvents } from "../../lib/web-maps";
import { wireCovers } from "../../ui/cards";
import { attachSegIndicator } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { mineChip } from "../../ui/mine-chip";
import { playPreview, previewEvents, previewing } from "../../ui/preview";
import { openSet, setMenu } from "../actions";
import { openGoalDialog } from "../goal-dialog";
import { openImport } from "../import";
import type { Game, Sheet, SkillLine } from "./game";
import { goalMenu, goalsHtml } from "./goals";
import { openHelp } from "./help";
import { ManiaSkills } from "./mania";
import { button } from "./practice";
import { radarHtml, ringsFor } from "./radar";
import { rowsHtml } from "./rows";
import { StandardSkills } from "./standard";
import { drawTrend } from "./trend";
import { versusHtml } from "./versus";

type Mode = "standard" | "mania";
type Part = "versus" | "chart" | "open" | "goals" | "practice" | "more";

export class SkillsView {
  readonly el = document.createElement("section");
  private readonly games: Record<Mode, Game> = { standard: new StandardSkills(() => this.draw()), mania: new ManiaSkills(() => this.draw()) };
  private mode: Mode = "standard";
  /** the skill that's open */
  private line = "overall";
  private asking = false;
  private goalsDone = false;
  /** what each part shows, so that only those that change are written again */
  private readonly written = new Map<Part, string>();
  private readonly offs: (() => void)[];

  constructor() {
    this.el.className = "view skills-view";
    this.el.innerHTML = `
      <header class="view-head">
        <div><h1 class="view-title">${t("Skills")}</h1><div class="view-sub meta-line num"></div></div>
        <div class="view-tools">
          <div class="seg-pill skill-games" role="group" aria-label="${t("Game")}"><button type="button" data-mode="standard">osu!standard <small>Beta</small></button><button type="button" data-mode="mania">osu!mania</button></div>
          <div class="seg-pill skill-keys" role="group" aria-label="${t("Keys")}" hidden></div>
          ${mineChip()}
          <button class="btn btn-sm" type="button" data-do="versus-ask">${icon("user")}<span>${t("Compare")}</span></button>
          <button class="icon-btn" type="button" data-do="help" data-tip="${t("How Skills work")}" aria-label="${t("How Skills work")}">${icon("info")}</button>
        </div>
      </header>
      <div class="panel versus" data-part="versus"></div>
      <div class="skills-main"><aside data-part="chart"></aside><div data-part="open"></div></div>
      <div data-part="goals"></div><div data-part="practice"></div><div data-part="more"></div>`;
    wireCovers(this.el);
    this.listen();
    const changed = (why: "history" | "library" | "source") => (): void => {
      for (const game of Object.values(this.games)) game.forget(why);
      this.draw();
    };
    const redraw = (): void => this.draw();
    const preview = (): void => this.markPreview();
    previewEvents.add(preview);
    this.offs = [
      () => previewEvents.delete(preview),
      historyEvents.on("history", changed("history")), events.on("library", changed("library")),
      goalEvents.on("goals", redraw), compareEvents.on("compare", redraw), webEvents.on("rows", redraw),
      events.on("prefs", (prefs) => {
        if ("onlyMine" in prefs) changed("source")();
        else if ("unicode" in prefs || "skillsLeftOut" in prefs) this.draw();
      }),
    ];
    this.draw();
    attachSegIndicator(this.el.querySelector<HTMLElement>(".skill-games")!);
    loadGoals().catch(() => {});
    loadHistory().catch(() => {}).then(redraw);
  }
  destroy(): void {
    for (const off of this.offs) off();
    this.el.remove();
  }

  showMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.line = "overall";
    this.asking = false;
    this.draw();
  }

  private get game(): Game {
    return this.games[this.mode];
  }

  // ── drawing ──

  /** Writes a part again if it's another one now. What had the focus in it has it afterwards too. */
  private put(part: Part, html: string): HTMLElement | null {
    if (this.written.get(part) === html) return null;
    this.written.set(part, html);
    const el = this.el.querySelector<HTMLElement>(`[data-part=${part}]`)!;
    const focus = el.contains(document.activeElement) ? markOf(document.activeElement as HTMLElement, el) : null;
    el.innerHTML = html;
    if (focus) el.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    return el;
  }

  private draw(): void {
    const { game } = this;
    for (const tab of this.el.querySelectorAll<HTMLElement>("[data-mode]")) tab.classList.toggle("active", tab.dataset.mode === this.mode);
    this.drawKeys();
    const comparing = game.comparing();
    const versus = this.put("versus", versusHtml(comparing, this.asking));
    this.el.querySelector<HTMLElement>(".versus")!.hidden = !this.written.get("versus");
    this.el.querySelector(".view-tools [data-do=versus-ask]")!.classList.toggle("active", !!comparing || this.asking);
    if (versus && this.asking) versus.querySelector("input")?.focus({ preventScroll: true });

    const sheet = game.sheet();
    const ready = !!sheet && "lines" in sheet;
    this.el.querySelector(".view-sub")!.innerHTML = ready ? sheet.facts.map((fact) => `<span>${esc(fact)}</span>`).join("") : `<span>${game.name}</span>`;
    this.el.querySelector(".skills-main")!.classList.toggle("alone", !ready);
    if (ready) this.drawSheet(sheet);
    else {
      this.put("open", "");
      this.put("chart", sheet ? `<div class="empty-state">${icon("radar")}<div class="empty-title">${sheet.title}</div><div class="empty-sub">${esc(sheet.about)}</div></div>` : `<div class="skeleton skills-wait"></div>`);
    }
    this.put("goals", sheet ? goalsHtml(game, this.goalsDone) : "");
    this.put("practice", ready ? game.practiceHtml() : "");
    this.put("more", sheet ? game.moreHtml() : "");
    this.markPreview();
  }

  private drawKeys(): void {
    const el = this.el.querySelector<HTMLElement>(".skill-keys")!;
    const keys = this.game.keys?.();
    el.hidden = !keys || keys.all.length < 2;
    if (el.hidden || !keys) return;
    if (el.dataset.all !== `${keys.all}`) {
      el.dataset.all = `${keys.all}`;
      el.innerHTML = keys.all.map((one) => `<button type="button" data-keys="${one}">${one}K</button>`).join("");
      attachSegIndicator(el);
    }
    for (const one of el.querySelectorAll<HTMLElement>("[data-keys]")) one.classList.toggle("active", Number(one.dataset.keys) === keys.now);
  }

  private drawSheet({ lines, them, trend }: Sheet): void {
    const open = lines.find(({ id }) => id === this.line) ?? lines[0];
    const [, ...skills] = lines;
    const { from, to } = ringsFor(skills.flatMap(({ value, them: other }) => [value, other?.value ?? null]).filter((value) => value !== null));
    const share = (value: number | null): string => (value === null ? 0 : (value - from) / (to - from)).toFixed(3);
    const row = (line: SkillLine): string => {
      const { id, name, value, before, guess, them: other, notes } = line;
      const change = value !== null && before !== null ? value - before : 0;
      const side = other
        ? `<span class="theirs num" data-tip="${esc(`${them}${other.note ? ` · ${other.note}` : ""}`)}">${show(other.value)}</span>`
        : Math.abs(change) >= 0.01 ? `<span class="${change > 0 ? "up" : "down"} num" data-tip="${t("In the last 90 days")}">${change > 0 ? "+" : "−"}${fixed(Math.abs(change), 2)}</span>` : "";
      return `
        <button class="skill-line${guess ? " guess" : ""}" type="button" data-line="${esc(id)}"${line === open ? ` aria-current="true"` : ""}>
          <span>${esc(name)}${guess && notes[0] ? `<small>${notes[0].text}</small>` : ""}</span>${side}<b class="num">${show(value)}</b>
          ${id === "overall" ? "" : `<i style="--p:${share(value)}${other ? `;--q:${share(other.value)}` : ""}"></i>`}
        </button>`;
    };
    this.put("chart", `<div class="panel skill-radar">${radarHtml(skills, open.id, them)}</div><nav aria-label="${t("Skills")}">${lines.map(row).join("")}</nav>`);

    const plays = open.plays();
    const others = open.them?.plays() ?? [];
    const points = trend();
    const rows = (title: string, list: typeof plays): string => (list.length ? `<h3 class="label-caps">${title}</h3>${rowsHtml(list)}` : "");
    const el = this.put("open", `
      <article class="panel skill-open" data-skill="${esc(open.id)}" data-points="${points.length}:${points.at(-1)?.date}">
        <header>
          <div><h2>${esc(open.name)}</h2><p>${open.about}</p></div>
          <div class="skill-worth num"><b>${show(open.value)}</b>${open.them ? `<span class="theirs">${show(open.them.value)}<small>${esc(them!)}</small></span>` : ""}</div>
        </header>
        ${open.notes.length ? `<div class="skill-notes">${open.notes.map(({ text, tip, warn }) => `<span${warn ? ` class="warn"` : ""}${tip ? ` data-tip="${esc(tip)}"` : ""}>${text}</span>`).join("")}</div>` : ""}
        <div class="trend"></div>
        ${plays.length || others.length ? rows(open.playsTitle, plays) + rows(t("{name}'s best plays", { name: esc(them ?? "") }), others) : `<p class="chart-note">${t("No passes yet")}</p>`}
        ${this.game.goalPreset(open.id) && open.value !== null ? button("goal-line", t("Set a goal for {skill}", { skill: open.name }), "flag", "") : ""}
      </article>`);
    if (el) drawTrend(el.querySelector<HTMLElement>(".trend")!, points, lines.indexOf(open), open.name);
  }

  private markPreview(): void {
    for (const el of this.el.querySelectorAll<HTMLElement>("[data-listen]")) {
      const on = previewing(Number(el.dataset.listen));
      el.classList.toggle("playing", on);
      el.setAttribute("aria-label", on ? t("Stop the preview") : t("Play the preview"));
    }
  }

  // ── what one does with it ──

  private act(what: string, el: HTMLElement): void {
    const { game } = this;
    switch (what) {
      case "help": return openHelp(this.mode);
      case "listen": return playPreview({ id: Number(el.dataset.listen) });
      case "versus-ask": this.asking = game.comparing()?.status !== "loading" && !this.asking; return this.draw();
      case "versus-pick": return this.compare(el.dataset.name!);
      case "versus-end": {
        // while asking for another one, the one there is stays
        const keep = this.asking && game.comparing()?.status === "ready";
        this.asking = false;
        return keep ? this.draw() : game.endCompare();
      }
      case "goal-new": return openGoalDialog(game.goalPreset() ?? undefined);
      case "goal-line": return openGoalDialog(game.goalPreset(this.line) ?? undefined);
      case "goals-done": this.goalsDone = !this.goalsDone; return this.draw();
      case "goal-menu": return goalMenu(el.closest<HTMLElement>("[data-goal]")!.dataset.goal!, el, (keys) => game.pickKeys?.(keys));
      default: game.act(what, el);
    }
  }
  private compare(name: string): void {
    if (!name.trim()) return;
    this.asking = false;
    this.game.compare(name.trim());
  }
  private open(line: string): void {
    this.line = line;
    this.draw();
    const { matches } = matchMedia("(max-width: 900px)");
    if (matches) this.el.querySelector(".skill-open")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  private listen(): void {
    const { el } = this;
    /** what a row or a goal leads to */
    const follow = (at: Element): boolean => {
      const { map, add } = at.closest<HTMLElement>("[data-map], [data-add]")?.dataset ?? {};
      if (map) openSet(store.snap!.maps[Number(map)].set, Number(map));
      else if (add) openImport(`https://osu.ppy.sh/beatmapsets/${add}`);
      return !!(map || add);
    };
    el.addEventListener("click", ({ target }) => {
      const at = target as Element;
      const button = at.closest<HTMLElement>("[data-do]");
      if (button) return this.act(button.dataset.do!, button);
      const { mode, keys, line } = at.closest<HTMLElement>("[data-mode], [data-keys], [data-line]")?.dataset ?? {};
      if (mode) return this.showMode(mode as Mode);
      if (keys) return this.game.pickKeys?.(Number(keys));
      if (line) return this.open(line);
      follow(at);
    });
    el.addEventListener("submit", (event) => {
      event.preventDefault();
      this.compare(new FormData(event.target as HTMLFormElement).get("who") as string);
    });
    el.addEventListener("keydown", (event) => {
      const at = event.target as HTMLElement;
      if (event.key === "Escape" && at.matches(".versus input")) {
        event.stopPropagation();
        return this.act("versus-end", at);
      }
      const step = { ArrowUp: "previousElementSibling", ArrowDown: "nextElementSibling" }[event.key] as "nextElementSibling" | undefined;
      if (step && at.matches(".skill-line")) {
        event.preventDefault();
        const next = at[step] as HTMLElement | null;
        next?.focus();
        if (next) this.open(next.dataset.line!);
      } else if ((event.key === "Enter" || event.key === " ") && at.matches("[role=button]") && follow(at)) event.preventDefault();
    });
    el.addEventListener("contextmenu", (event) => {
      const at = event.target as Element;
      const row = at.closest<HTMLElement>(".skill-row");
      if (!row) return;
      event.preventDefault();
      const like = row.querySelector<HTMLElement>("[data-do=alike]");
      if (row.dataset.map === undefined) return void (like && this.act("alike", like));
      const place = Number(row.dataset.map);
      setMenu({ x: event.clientX, y: event.clientY }, store.snap!.maps[place].set, place, this.game.menu?.(place, row));
    });
  }
}

const show = (value: number | null): string => (value === null ? "–" : fixed(value, 2));

/** How to find it again once everything around it is new. */
function markOf(el: HTMLElement, within: HTMLElement): string {
  const own = Object.entries(el.dataset).map(([name, value]) => `[data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}="${CSS.escape(value ?? "")}"]`).filter((mark) => !mark.startsWith("[data-tip")).join("");
  const around = el.parentElement?.closest<HTMLElement>("[data-skill], [data-goal], [data-map]");
  const { skill, goal, map } = (around && within.contains(around) && around.dataset) || {};
  const outer = skill ? `[data-skill="${CSS.escape(skill)}"] ` : goal ? `[data-goal="${CSS.escape(goal)}"] ` : map ? `[data-map="${map}"] ` : "";
  return `${outer}${own || el.tagName.toLowerCase()}`;
}
