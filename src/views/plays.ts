/* plays.ts: the player's own plays on a difficulty, under its chart: what they come to, how the accuracy went, and
 * each of them. osu! is asked for those from elsewhere once it's shown. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { osuScoreUrl } from "../lib/api";
import { date, esc, MODE_SHORT, num, pct, relativeTime } from "../lib/format";
import { historyEvents, historyNow, loadHistory, modsText, playsOf, playWhen, playWhenTip, syncMap } from "../lib/history";
import { t, tn } from "../lib/i18n";
import { store } from "../lib/store";
import type { MapRow, Play } from "../lib/types";
import { icon } from "../ui/icons";
import { gradeCell } from "../ui/played-row";
import { openGoalDialog } from "./goal-dialog";

/** That many are listed at first. */
const FIRST = 5;
/** The graph is never of less than this much accuracy, or a steady player's would look wild. */
const LEAST = 0.005;

export class MapPlays {
  readonly el = document.createElement("div");
  private readonly off: () => void;
  private all = false;

  constructor(private readonly mapIdx: number) {
    this.el.className = "own-plays";
    this.el.addEventListener("click", ({ target }) => {
      const { own, score } = (target as Element).closest<HTMLElement>("[data-own], [data-score]")?.dataset ?? {};
      if (score) void openUrl(osuScoreUrl(+score));
      else if (own === "goal") openGoalDialog({ kind: "chart", mapIdx });
      else if (own === "all") {
        this.all = !this.all;
        this.draw();
      }
    });
    this.off = historyEvents.on("history", () => this.draw());
    this.draw();
    const map = store.snap!.maps[mapIdx];
    void loadHistory().then(() => syncMap(map), () => {}).then(() => this.draw());
  }

  destroy(): void {
    this.off();
    this.el.remove();
  }

  private draw(): void {
    const map = store.snap?.maps[this.mapIdx];
    if (!map) return;
    const plays = historyNow() ? playsOf(map.id) : null;
    const passes = plays?.filter(({ failed }) => !failed) ?? [];
    const best = passes.length ? passes.reduce((one, other) => (other.score > one.score ? other : one)) : undefined;
    const words = plays?.length ? [
      tn(plays.length, "{n} play", "{n} plays"),
      best ? t("best {acc}", { acc: pct(best.acc) }) + (best.pp ? `, ${num(Math.round(best.pp))}pp` : "") : t("no pass yet"),
      t("first {date}", { date: date(plays.at(-1)!.date) }),
    ] : [];
    this.el.innerHTML = `
      <header>
        <h3 class="label-caps">${t("Your plays")}</h3><div class="meta-line num">${words.map((word) => `<span>${word}</span>`).join("")}</div>
        <button class="btn btn-ghost btn-sm" type="button" data-own="goal" data-tip="${t("Which accuracy do you want to get here?")}">${icon("flag")}<span>${t("Set a goal")}</span></button>
      </header>
      ${!plays ? `<div class="skeleton" style="height:40px"></div>` : plays.length ? this.list(plays, passes, best, map) : `<p class="chart-note">${map.played ? t("You played it {when}, but osu!lazer has no score of it.", { when: relativeTime(map.played) }) : t("Not played yet.")}</p>`}`;
  }

  private list(plays: Play[], passes: Play[], best: Play | undefined, { mode }: MapRow): string {
    const rows = (this.all ? plays : plays.slice(0, FIRST)).map((play) => playRow(play, play.mode === mode, play === best));
    const button = plays.length > FIRST ? `<button class="btn btn-ghost btn-sm" type="button" data-own="all">${this.all ? t("Show fewer") : t("Show all {n}", { n: num(plays.length) })}</button>` : "";
    return (passes.length > 2 ? graph([...passes].reverse(), best) : "") + rows.join("") + button;
  }
}

/** `own`: it was played in the ruleset it was made for. */
function playRow(play: Play, own: boolean, best: boolean): string {
  const words = [own ? "" : MODE_SHORT[play.mode as 0] ?? play.ruleset, modsText(play)].filter(Boolean).join(" · ");
  const web = t("View score on osu! website");
  return `
    <div class="own-play${play.failed ? " failed" : ""}${best ? " best" : ""}">
      ${gradeCell(play)}
      <span class="played-acc num">${pct(play.acc)}</span>
      <span class="played-pp num">${play.pp ? `${num(Math.round(play.pp))}pp` : ""}</span>
      <span class="played-mods">${esc(words)}</span>
      <span class="own-score num">${num(play.score)}</span>
      <span class="played-when" data-tip="${playWhenTip(play)}">${playWhen(play.date)}</span>
      <span class="own-web">${play.id ? `<button class="icon-btn sm" type="button" data-score="${play.id}" data-tip="${web}" aria-label="${web}">${icon("external")}</button>` : ""}</span>
    </div>`;
}

/** Each pass's accuracy, the oldest on the left. */
function graph(passes: Play[], best: Play | undefined): string {
  const all = passes.map(({ acc }) => acc);
  const [least, most] = [Math.min(...all), Math.max(...all)];
  const room = Math.max(0, LEAST - (most - least)) / 2;
  const [low, high] = [least - room, most + room];
  const spots = passes.map((play, i) => ({ play, x: ((100 * i) / (passes.length - 1)).toFixed(2), y: ((100 * (high - play.acc)) / (high - low)).toFixed(2) }));
  const line = spots.map(({ x, y }) => `${x} ${y}`).join("L");
  const dots = spots.map(({ play, x, y }) => `<i${play === best ? ` class="best"` : ""} style="left:${x}%;top:${y}%" data-tip="${esc(`${pct(play.acc)} · ${date(play.date)}`)}"></i>`);
  return `
    <div class="own-graph">
      <p class="num"><span>${pct(high)}</span><span>${pct(low)}</span></p>
      <div><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="M${line}V112H0Z"/><path class="line" d="M${line}"/></svg>${dots.join("")}</div>
    </div>`;
}
