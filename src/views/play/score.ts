/* score.ts: the page about one play: what it came to, where accuracy was lost and with which patterns, how its timing
 * was, and what to do about it. It's judged anew from the replay that osu!lazer kept (lib/score-review.ts). */
import { api, asApiError, thumbUrl } from "../../lib/api";
import type { Attempt } from "../../lib/attempts";
import { duration, esc, fixed, num, pct, rankInfo, relativeTime, srChip } from "../../lib/format";
import { historyEvents } from "../../lib/history";
import { t, tn } from "../../lib/i18n";
import { isBest, playMods, rankNumber, sessionStart } from "../../lib/live";
import { chartMods, type Mod } from "../../lib/mods";
import { back, go } from "../../lib/router";
import { judge, type LossStretch, rateHint, review, type Review, type Timing } from "../../lib/score-review";
import { chartKey } from "../../lib/skills";
import { countAgain, leaveOut } from "../../lib/skills-left-out";
import { events, store } from "../../lib/store";
import type { ChartData, LivePlay, MapRow } from "../../lib/types";
import { claimContentArt } from "../../ui/content-art";
import { openMenu, toast } from "../../ui/controls";
import { wireCovers } from "../../ui/cards";
import { heroHtml, passResult } from "../../ui/hero";
import { icon } from "../../ui/icons";
import { RESULT_LOOK } from "../../ui/results";
import { graphHtml, secondsShape, songGraph } from "../../ui/song-graph";
import { openSet } from "../actions";
import { collectionPicker } from "../collection-menu";
import { practiceChart, watchPlay } from "../fullscreen";
import { countsHtml, type Counted } from "./counts";
import { pulseSection } from "./pulse";
import { raisedHtml } from "./raised";

const DAY = 86_400_000;
/** More tries aren't counted. */
const TRIES = 100;
/** ms between a score and the end of its try */
const SAME = 180_000;
/** ms early or late that are worth a word */
const OFF = 5;

/** osu!lazer's names for what was hit, by ruleset */
const HIT: Record<string, Counted> = Object.fromEntries((["perfect", "great", "good", "ok", "meh", "miss"] as const).map((name, i) => {
  const { name: label, colour } = RESULT_LOOK[i as 0];
  return [name, { label, colour, count: 0 }];
}));
HIT.large_tick_hit = { label: "Drops", colour: RESULT_LOOK[1].colour, count: 0 };
HIT.small_tick_hit = { label: "Droplets", colour: RESULT_LOOK[3].colour, count: 0 };
const RULESET_HITS = [["great", "ok", "meh", "miss"], ["great", "ok", "miss"], ["great", "large_tick_hit", "small_tick_hit", "miss"], ["perfect", "great", "good", "ok", "meh", "miss"]];

export class ScoreView {
  readonly el = document.createElement("section");
  private play: LivePlay | null = null;
  private session: LivePlay[] = [];
  private chart: ChartData | null = null;
  private review: Review | null = null;
  /** it can't be judged, so there's nothing to wait for */
  private noReview = false;
  private tries = 0;
  /** the try that this pass was, which knows the pulse */
  private attempt?: Attempt;
  private gone = false;
  private readonly offs: (() => void)[];

  constructor(private readonly id: string) {
    this.el.className = "view play-view";
    this.el.innerHTML = `<div class="skeleton" style="height:320px"></div>`;
    this.el.addEventListener("click", ({ target }) => this.click(target as HTMLElement));
    wireCovers(this.el);
    // a new score is in the history a moment later
    this.offs = [historyEvents.on("history", () => this.drawRaised()), events.on("prefs", (changed) => "skillsLeftOut" in changed && this.drawRaised())];
    void this.load();
  }

  destroy(): void {
    this.gone = true;
    for (const off of this.offs) off();
    this.el.remove();
  }

  /** A try has just ended, maybe this one. */
  add(attempt: Attempt): void {
    if (this.attempt || !this.isThis(attempt)) return;
    this.attempt = attempt;
    this.tries++;
    this.draw();
  }
  private isThis = ({ outcome, md5, ended }: Attempt): boolean => !!this.play && outcome === "pass" && md5 === this.play.md5 && Math.abs(ended - this.play.date) < SAME;

  private get index(): number {
    const id = this.play?.map;
    return id ? store.snap!.maps.findIndex((map) => map.id === id) : -1;
  }
  private get map(): MapRow | undefined {
    return store.snap!.maps[this.index];
  }

  private async load(): Promise<void> {
    const play = (this.play = await api.livePlay(this.id).catch((error: unknown) => {
      toast(asApiError(error).message, { kind: "danger" });
      return null;
    }));
    if (this.gone) return;
    if (!play) {
      this.el.innerHTML = `<div class="empty-state">${icon("info")}<div class="empty-title">${t("This play isn't here any more")}</div></div>`;
      return;
    }
    const [lately, tries] = await Promise.all([api.livePlays(play.date - DAY).catch((): LivePlay[] => []), api.attemptsForMap(play.md5, TRIES).catch((): Attempt[] => [])]);
    const begun = sessionStart(lately.filter(({ date }) => date <= play.date), play.date);
    this.session = lately.filter(({ date }) => date >= begun);
    this.tries = tries.length;
    this.attempt = tries.find(this.isThis);
    if (this.gone) return;
    this.draw();
    if (this.map) await this.judge(play, this.map);
  }

  private async judge(play: LivePlay, map: MapRow): Promise<void> {
    const rate = play.rate ?? 1;
    try {
      const changing = play.mods.filter((mod): mod is Mod => mod === "EZ" || mod === "HR" || mod === "MR");
      const [chart, { frames }] = await Promise.all([api.getChart(map.id, chartMods(changing, map.mode)), api.liveReplay(play.id)]);
      this.chart = chart;
      const judged = judge(chart, map.od, play.mods, rate, frames);
      this.review = judged && review(chart, judged, rate);
    } catch (error) {
      console.warn("[score]", asApiError(error).message);
    }
    this.noReview = !this.review;
    if (!this.gone) this.draw();
  }

  // ── what's shown ──

  private draw(): void {
    const { play, map, chart, attempt } = this;
    if (!play) return;
    const cover = map && (map.bg ?? store.snap!.sets[map.set].bg);
    const about = [esc(play.artist), play.version && `[${esc(play.version)}]`, play.stars !== null && srChip(play.stars), esc(playMods(play)), play.length && `<span class="num">${duration(play.length / (play.rate ?? 1))}</span>`];
    this.el.innerHTML = `
      <article class="bt hero">${heroHtml({
        cover: cover && thumbUrl(cover, 960), back: true, label: `${t("Just played")} · ${relativeTime(play.date)}`, title: esc(play.title ?? t("A difficulty that isn't in the library")), about: about.filter(Boolean).join(" · "),
        buttons: this.buttons(play), result: passResult(play.rank, play.accuracy, play.bestBefore),
      })}</article>
      <div class="panel play-sum">
        ${countsHtml(this.hits(play))}
        <div class="play-facts num"><div><i>${t("Combo")}</i><b>${num(play.combo)}x</b></div><div><i>${t("Score")}</i><b>${num(play.score)}</b></div></div>
      </div>
      ${map ? "" : `<p class="chart-note">${t("osu!mate doesn't have this difficulty yet, so its chart can't be shown. After the next import it can.")}</p>`}
      <section class="section play-skills"></section>
      ${map && !this.noReview ? this.losses() : ""}
      ${this.review?.timing ? timingHtml(this.review.timing) : ""}
      ${pulseSection(attempt?.heart, chart, attempt?.rate)}
      ${this.session.length > 1 ? this.others() : ""}`;
    claimContentArt(cover ? thumbUrl(cover, 640) : null);
    this.drawRaised();
  }

  private drawRaised(): void {
    const place = this.el.querySelector<HTMLElement>(".play-skills");
    if (!place || !this.play) return;
    place.innerHTML = this.map ? raisedHtml(this.play, this.map) : "";
    place.hidden = !place.innerHTML;
  }

  /** As osu!lazer has counted them, or as they were judged here. */
  private hits({ mode, statistics, maximumStatistics }: LivePlay): Counted[] {
    if (this.review && !Object.values(statistics).some(Boolean)) {
      const { replay, counts } = this.review;
      return replay.results.map((result) => ({ label: replay.names[result] ?? RESULT_LOOK[result].name, colour: RESULT_LOOK[result].colour, count: counts[result] }));
    }
    return (RULESET_HITS[mode] ?? RULESET_HITS[3]).filter((name) => name === "miss" || maximumStatistics[name] || statistics[name]).map((name) => ({ ...HIT[name], count: statistics[name] ?? 0 }));
  }

  private buttons({ mode, accuracy, rate }: LivePlay): string {
    if (!this.map) return "";
    const [worst] = this.review?.stretches ?? [];
    const slower = rateHint(mode, accuracy, rate ?? 1);
    const more = t("More");
    return `
      <button class="btn btn-primary" type="button" data-do="watch"${this.review ? "" : " disabled"}>${icon("play")}<span>${t("Watch the replay")}</span></button>
      ${worst ? `<button class="btn" type="button" data-part="${worst.start}-${worst.end}">${icon("repeat")}<span>${t("Practise the worst part")}</span></button>` : ""}
      ${slower ? `<button class="btn" type="button" data-rate="${slower}" data-tip="${t("Play it once more in fullscreen, at the same rate")}">${icon("metronome")}<span>${t("Try it at {rate}×", { rate: fixed(slower, 2) })}</span></button>` : ""}
      ${this.tries > 1 ? `<button class="btn" type="button" data-do="tries">${icon("flag")}<span>${t("Your tries")} <span class="num">${this.tries < TRIES ? this.tries : `${TRIES - 1}+`}</span></span></button>` : ""}
      <button class="btn" type="button" data-do="more" data-tip="${more}" aria-label="${more}">${icon("more")}</button>`;
  }

  private losses(): string {
    const title = `<h2 class="section-title">${t("Where the accuracy went")}</h2>`;
    const { review: found, chart } = this;
    if (!found || !chart) return `<section class="section">${title}<div class="skeleton" style="height:160px"></div></section>`;
    const graph = songGraph(chart.analysis.end + 1000);
    const layers = [
      secondsShape(graph, found.loss, 0, "lost"),
      ...found.misses.map((at) => `<b class="miss" style="left:${graph.at(at)}%"></b>`),
      ...found.stretches.map(({ start, end }) => `<button class="part" type="button" style="${graph.span(start, end)}" data-part="${start}-${end}" data-tip="${t("Practise this part")}"></button>`),
    ];
    const none = found.accuracy > 0.9999 ? t("Nothing lost anywhere.") : t("You lost a bit everywhere, no part was worse than the others.");
    return `
      <section class="section">${title}
        <div class="panel">
          ${graphHtml(graph, chart, layers.join(""), { label: t("How many notes there are each second, and how much accuracy you lost there") })}
          ${found.stretches.length ? `<div class="play-parts">${found.stretches.map(partRow).join("")}</div>` : `<p class="chart-note">${none}</p>`}
        </div>
      </section>`;
  }

  private others(): string {
    const row = (play: LivePlay): string => {
      const { color, label } = rankInfo(rankNumber(play.rank));
      return `
        <button class="play-row" type="button" data-score="${esc(play.id)}"${play.id === this.id ? ` aria-current="true"` : ""}>
          <span class="grade" style="--c:${color}">${label}</span><span class="name"><b>${esc(play.title ?? play.md5)}</b> ${esc(play.version)}</span>
          <em>${isBest(play) ? t("best") : ""}</em><span class="num">${pct(play.accuracy)}</span><time class="num">${relativeTime(play.date)}</time>
        </button>`;
    };
    return `<section class="section"><h2 class="section-title">${t("This session")} <span class="section-count num">${this.session.length}</span></h2>${this.session.map(row).join("")}</section>`;
  }

  // ── what's done ──

  private click(target: HTMLElement): void {
    const { play, map, index } = this;
    const { do: action, score, part, rate } = target.closest<HTMLElement>("[data-do], [data-score], [data-part], [data-rate]")?.dataset ?? {};
    if (!play) return;
    if (action === "back") back();
    else if (action === "tries") go({ name: "tries", md5: play.md5 });
    else if (action === "skills") go({ name: "skills", mode: "mania" });
    else if (score && score !== this.id) go({ name: "score", id: score }, { replace: true });
    else if (!map) return;
    else if (part) {
      const [a, b] = part.split("-").map(Number);
      practiceChart(index, { section: { a, b }, rate: play.rate ?? undefined });
    } else if (rate) practiceChart(index, { rate: +rate });
    else if (action === "watch") {
      const { id, player, date, accuracy, score: points, rank, combo, mods, statistics } = play;
      watchPlay(index, { id, live: true, user: player, date, accuracy, score: points, rank: rankNumber(rank), combo, mods, rate: play.rate ?? undefined, statistics: JSON.stringify(statistics) });
    } else if (action === "count") countAgain(chartKey(map), map.id);
    else if (action === "leave-out") void leaveOut(map);
    else if (action === "more") this.more(target.closest<HTMLElement>("button")!, map, index);
  }

  private more(button: HTMLElement, { set }: MapRow, index: number): void {
    const { left, bottom } = button.getBoundingClientRect();
    openMenu({ x: left, y: bottom + 6 }, [
      { label: t("Open the set"), icon: "library", action: () => openSet(set, index) },
      { label: t("Similar maps"), icon: "similar", action: () => openSet(set, index, { similar: true }) },
      { label: t("Add to collection"), icon: "collection", action: () => collectionPicker(button, [index]) },
    ]);
  }
}

function partRow({ start, end, misses, slips, loss, pattern }: LossStretch, i: number): string {
  const how = [misses && tn(misses, "{n} miss", "{n} misses"), slips && tn(slips, "{n} less than your best result", "{n} less than your best result")].filter(Boolean);
  return `
    <button type="button" data-part="${start}-${end}" data-tip="${t("Practise this part")}">
      <b class="num">${i + 1}</b><span class="num">${duration(start)}–${duration(end)}</span><strong>${esc(pattern)}</strong><span>${how.join(" · ")}</span><em class="num">−${pct(loss)}</em>${icon("repeat")}
    </button>`;
}

function timingHtml({ mean, ur, early, late }: Timing): string {
  const ms = fixed(Math.abs(mean), 1);
  const offset = `${mean > 0 ? "−" : "+"}${Math.round(Math.abs(mean))}`;
  return `
    <section class="section">
      <h2 class="section-title">${t("Timing")}</h2>
      <div class="panel">
        <div class="play-facts num">
          <div><i>${t("Average")}</i><b>${mean < 0 ? t("{ms} ms early on average", { ms }) : t("{ms} ms late on average", { ms })}</b></div>
          <div data-tip="${t("How far your hits are apart: ten times their standard deviation in ms. The lower, the steadier.")}"><i>${t("Unstable rate")}</i><b>${fixed(ur, 1)}</b></div>
          <div class="lean" style="--early:${((100 * early) / Math.max(1, early + late)).toFixed(1)}%"><i>${t("Early / late")}</i><b>${num(early)} / ${num(late)}</b></div>
        </div>
        ${Math.abs(mean) < OFF ? "" : `<p class="chart-note">${t("See if the next plays look like this, too. Then an offset of {ms} ms in osu!lazer may help.", { ms: offset })}</p>`}
      </div>
    </section>`;
}
