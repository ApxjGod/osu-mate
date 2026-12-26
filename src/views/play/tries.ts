/* tries.ts: all tries at a difficulty, as osu!mate has seen them through tosu (lib/attempts.ts): one of them closely,
 * where they end over the song, and practising the part that ended them. */
import { api, asApiError, thumbUrl } from "../../lib/api";
import { type Attempt, progress, stopHeat, stopSpot, tally, troubleSpot } from "../../lib/attempts";
import { displayArtist, displayTitle, duration, esc, fixed, num, pct, rankInfo, relativeTime, srChip } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { rankNumber } from "../../lib/live";
import { chartMods } from "../../lib/mods";
import type { Section } from "../../lib/practice";
import { back } from "../../lib/router";
import { patternAt } from "../../lib/score-review";
import { store } from "../../lib/store";
import type { ChartData, MapRow } from "../../lib/types";
import { claimContentArt } from "../../ui/content-art";
import { toast } from "../../ui/controls";
import { wireCovers } from "../../ui/cards";
import { heroHtml, heroResult } from "../../ui/hero";
import { icon } from "../../ui/icons";
import { graphHtml, songGraph } from "../../ui/song-graph";
import { openSet } from "../actions";
import { practiceChart } from "../fullscreen";
import { countsHtml } from "./counts";
import { pulseSection } from "./pulse";

const MOST = 200;
/** Two parts are the same if they begin and end this close to each other, ms. */
const CLOSE = 2000;
const HOW = (): Record<Attempt["outcome"], string> => ({ pass: t("Passed"), fail: t("Failed"), quit: t("Left"), retry: t("Restarted") });
const endOf = ({ failedAt, reached }: Attempt): number => failedAt ?? reached;
const COLOURS = { pass: "var(--success)", fail: "var(--danger)", left: "var(--warning)" };

export class TriesView {
  readonly el = document.createElement("section");
  private tries: Attempt[] | null = null;
  private index = -1;
  private chart: ChartData | null = null;
  private waiting = true;
  private gone = false;

  constructor(private readonly md5: string, private picked?: number) {
    this.el.className = "view play-view";
    this.el.innerHTML = `<div class="skeleton" style="height:320px"></div>`;
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    wireCovers(this.el);
    void this.load();
  }

  destroy(): void {
    this.gone = true;
    this.el.remove();
  }

  /** One has just ended. */
  add(attempt: Attempt): void {
    if (!this.tries || attempt.md5 !== this.md5 || this.tries.some(({ id }) => id !== undefined && id === attempt.id)) return;
    this.tries.unshift(attempt);
    this.picked = attempt.id;
    this.draw();
  }

  private get map(): MapRow | undefined {
    return store.snap?.maps[this.index];
  }
  private get attempt(): Attempt | undefined {
    return this.tries?.find(({ id }) => id === this.picked) ?? this.tries?.[0];
  }

  private async load(): Promise<void> {
    const [tries, id] = await Promise.all([
      api.attemptsForMap(this.md5, MOST).catch((error: unknown): Attempt[] => {
        toast(asApiError(error).message, { kind: "danger" });
        return [];
      }),
      api.mapByMd5(this.md5).catch(() => null),
    ]);
    if (this.gone) return;
    this.tries = tries;
    this.index = id ? store.snap!.maps.findIndex((map) => map.id === id) : -1;
    const { map } = this;
    this.waiting = !!map;
    this.draw();
    if (!map) return;
    this.chart = await api.getChart(map.id, chartMods([], map.mode)).catch(() => null);
    this.waiting = false;
    if (!this.gone) this.draw();
  }

  private draw(): void {
    const { attempt, map, tries } = this;
    if (!tries) return;
    if (!attempt) {
      this.el.innerHTML = `<div class="empty-state">${icon("info")}<div class="empty-title">${t("No tries yet")}</div><div class="empty-sub">${t("Play it in osu! with Follow osu! on, and every try shows up here: how far it got and where it went wrong.")}</div></div>`;
      return;
    }
    const set = map && store.snap!.sets[map.set];
    const { unicode } = store.prefs;
    const cover = map && (map.bg ?? set!.bg);
    const { mods, rate, accuracy, misses, maxCombo, heart, outcome, ended } = attempt;
    const about = [set && esc(displayArtist(set, unicode)), map && `[${esc(map.version)}]`, map && srChip(map.sr), esc(mods), rate !== 1 && `<span class="num">${fixed(rate, 2)}×</span>`];
    const { pass, fail, left, furthest, tries: count } = tally(tries);
    const counts = [{ label: t("Passed"), count: pass, colour: COLOURS.pass }, { label: t("Failed"), count: fail, colour: COLOURS.fail }, { label: t("Left early"), count: left, colour: COLOURS.left }];
    const fact = (name: string, value: string): string => `<div><i>${name}</i><b>${value}</b></div>`;
    this.el.innerHTML = `
      <article class="bt hero">${heroHtml({
        cover: cover && thumbUrl(cover, 960), back: true, label: `${HOW()[outcome]} · ${relativeTime(ended)}`, title: esc(set ? displayTitle(set, unicode) : t("A difficulty that isn't in the library")),
        about: about.filter(Boolean).join(" · "), buttons: this.buttons(attempt), result: resultOf(attempt),
      })}</article>
      <div class="panel play-sum">
        ${countsHtml(counts)}
        <div class="play-facts num">${fact(t("Tries"), num(count))}${!pass && furthest !== null ? fact(t("Furthest"), pct(furthest, 0)) : ""}${fact(t("Accuracy"), pct(accuracy))}${fact(t("Misses"), num(misses))}${fact(t("Combo"), `${num(maxCombo)}x`)}</div>
      </div>
      ${map ? this.ends(attempt, tries) : `<p class="chart-note">${t("This difficulty isn't in osu!mate's library yet, so there's nothing to practise on. It turns up after the next import.")}</p>`}
      ${pulseSection(heart, this.chart, rate)}
      ${tries.length > 1 ? `<section class="section"><h2 class="section-title">${t("Your tries")} <span class="section-count num">${tries.length}</span></h2>${tries.map((one) => tryRow(one, one === attempt)).join("")}</section>` : ""}`;
    claimContentArt(cover ? thumbUrl(cover, 640) : null);
  }

  /** s; without the chart as far as anyone came */
  private get seconds(): number {
    const end = this.chart?.analysis.end ?? Math.max(...this.tries!.map((one) => Math.max(one.lastObject ?? 0, endOf(one))));
    return Math.ceil(end / 1000 + 1);
  }
  private get worst(): ReturnType<typeof stopSpot> {
    return stopSpot(this.tries!, this.seconds);
  }
  private patternIn({ a, b }: Section): string | null {
    return this.chart && patternAt(this.chart, a, b);
  }

  private buttons(attempt: Attempt): string {
    if (!this.map) return "";
    const own = troubleSpot(attempt);
    const most = this.worst?.section;
    const same = own && most && Math.abs(own.a - most.a) < CLOSE && Math.abs(own.b - most.b) < CLOSE;
    const part = ({ a, b }: Section, label: string, first = false): string =>
      `<button class="btn${first ? " btn-primary" : ""}" type="button" data-part="${a}-${b}" data-tip="${esc([`${duration(a)}–${duration(b)}`, this.patternIn({ a, b }), attempt.rate !== 1 && t("at {rate}×, the speed you played it", { rate: fixed(attempt.rate, 2) })].filter(Boolean).join(" · "))}">${icon("repeat")}<span>${label}</span></button>`;
    return `
      ${own ? part(own, attempt.outcome === "fail" ? t("Practise where you failed") : t("Practise where you left"), true) : ""}
      ${most && !same ? part(most, t("Practise where most tries end")) : ""}
      <button class="btn" type="button" data-do="set">${t("Open the set")}</button>`;
  }

  /** Where they end, how warm it is there, and this one's misses. */
  private ends(attempt: Attempt, tries: Attempt[]): string {
    const title = `<h2 class="section-title">${t("Where your tries end")}</h2>`;
    if (this.waiting) return `<section class="section">${title}<div class="skeleton" style="height:160px"></div></section>`;
    const { seconds, worst } = this;
    const graph = songGraph(seconds * 1000);
    const ended = tries.filter(({ outcome }) => outcome !== "pass");
    const own = troubleSpot(attempt);
    const warm = stopHeat(tries, seconds).map((heat, second) => `<stop offset="${((second + 0.5) / seconds).toFixed(4)}" stop-opacity="${heat.toFixed(3)}"/>`);
    const layers = [
      `<svg class="heat" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="tries-heat">${warm.join("")}</linearGradient></defs><rect width="100" height="100" fill="url(#tries-heat)"/></svg>`,
      ...attempt.missesAt.map((at) => `<b class="miss" style="left:${graph.at(at)}%"></b>`),
      ...ended.map((one) => `<b class="end${one === attempt ? " this" : ""}" style="left:${graph.at(endOf(one))}%;--c:${one.outcome === "fail" ? COLOURS.fail : COLOURS.left}"></b>`),
      own ? `<button class="part" type="button" style="${graph.span(own.a, own.b)}" data-part="${own.a}-${own.b}" data-tip="${t("Practise this part")}"></button>` : "",
    ];
    const pattern = worst && this.patternIn(worst.section);
    const words = worst
      ? t("{n} tries end around {from}–{to}{pattern}.", { n: num(worst.stops), from: duration(worst.section.a), to: duration(worst.section.b), pattern: pattern ? `, ${pattern}` : "" })
      : ended.length ? t("Once a few tries end at the same place, it lights up here.") : t("Every try here was a pass.");
    return `
      <section class="section">${title}
        <div class="panel">${graphHtml(graph, this.chart, layers.join(""), { label: t("Notes per second, with where the tries ended over it"), kind: "of-tries" })}<p class="chart-note">${esc(words)}</p></div>
      </section>`;
  }

  private click(target: Element): void {
    const { do: action, part, attempt } = target.closest<HTMLElement>("[data-do], [data-part], [data-attempt]")?.dataset ?? {};
    if (action === "back") back();
    else if (attempt) {
      this.picked = +attempt;
      this.draw();
    } else if (!this.map) return;
    else if (part) {
      const [a, b] = part.split("-").map(Number);
      const rate = this.attempt?.rate;
      practiceChart(this.index, { section: { a, b }, rate: rate === 1 ? undefined : rate });
    } else if (action === "set") openSet(this.map.set, this.index);
  }
}

/** What a pass came to, or how far it went. */
function resultOf(attempt: Attempt): string {
  const { outcome, rank, accuracy } = attempt;
  if (outcome === "pass") {
    const { color, label } = rankInfo(rankNumber(rank));
    return heroResult({ value: pct(accuracy), note: t("Passed"), letter: label, colour: color });
  }
  const far = progress(attempt);
  const at = duration(endOf(attempt));
  if (far === null) return heroResult({ value: at, note: HOW()[outcome] });
  return heroResult({ value: pct(far, 0), note: outcome === "fail" ? t("Failed at {at}", { at }) : t("Left at {at}", { at }) });
}

function tryRow(attempt: Attempt, shown: boolean): string {
  const { id, outcome, rank, accuracy, misses, mods, heart, ended } = attempt;
  const passed = outcome === "pass";
  const { color, label } = rankInfo(rankNumber(rank));
  const colour = COLOURS[passed ? "pass" : outcome === "fail" ? "fail" : "left"];
  const far = passed ? 1 : progress(attempt) ?? 0;
  return `
    <button class="play-row of-try" type="button" data-attempt="${id ?? ""}"${shown ? ` aria-current="true"` : ""} style="--c:${colour}">
      <span class="how">${passed ? `<span class="grade" style="--c:${color}">${label}</span>` : HOW()[outcome]}</span>
      <span class="far"><i style="width:${(100 * far).toFixed(1)}%"></i></span>
      <span class="num">${pct(accuracy)}</span>
      <span class="name num">${[tn(misses, "{n} miss", "{n} misses"), esc(mods), heart && `<span data-tip="${t("Your pulse on average")}">${icon("heart-fill")}${Math.round(heart.avg)}</span>`].filter(Boolean).join(" · ")}</span>
      <time class="num">${relativeTime(ended)}</time>
    </button>`;
}
