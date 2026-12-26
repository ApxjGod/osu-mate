/* chart.ts: the difficulty that's open on a set's page: the song with how dense it is, and pages about the chart, its
 * pp, the player's plays, and maps like it. All of it is at the speed the player plays at. */
import { asApiError } from "../../lib/api";
import { danAt, loadChart, msdAt } from "../../lib/charts";
import { coachEvents } from "../../lib/coach";
import { bpm, duration, esc, fixed, srChip } from "../../lib/format";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import type { ChartData, MapRow } from "../../lib/types";
import { player } from "../../player";
import { attachSegIndicator } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { rateClick, rateControlHtml, starsAtRate, syncRateControl } from "../../ui/rate";
import { graphHtml, type SongGraph, songGraph } from "../../ui/song-graph";
import { whyHardHtml } from "../../ui/why-hard";
import { openFullscreen, practiceChart } from "../fullscreen";
import { MapPlays } from "../plays";
import { danHtml, hasMsd, isMania, msdHtml, numbersHtml, type Rated } from "./numbers";
import { settingsOf } from "./parts";
import { patternsHtml } from "./patterns";
import { PpPanel } from "./pp";
import { SimilarMaps } from "./similar";

type Page = "chart" | "pp" | "plays" | "similar";
/** the page that's open on the next difficulty too */
let lastPage: Page = "chart";

/** The song goes on this long after the last note, ms. */
const AFTER = 1000;

export class ChartPanel {
  readonly el = document.createElement("div");
  private readonly map: MapRow;
  private chart: ChartData | null = null;
  private graph: SongGraph | null = null;
  private rated: Rated | null = null;
  private asked = 0;
  private page: Page;
  /** what fills the page, if it's more than HTML */
  private inside: { el: HTMLElement; destroy(): void } | null = null;
  /** ms; where the song starts if it isn't in the player */
  private cursor = 0;
  private frame = 0;
  /** it can't be read */
  private failed = false;
  private gone = false;
  private readonly offs: (() => void)[];

  constructor(private readonly setIndex: number, private readonly index: number, similar = false) {
    this.map = store.snap!.maps[index];
    this.page = similar ? "similar" : lastPage;
    this.el.className = "chart panel";
    const pages: [Page, string][] = [["chart", t("Chart")], ["pp", "pp"], ["plays", t("Your plays")], ["similar", t("Similar maps")]];
    this.el.innerHTML = `
      <header class="chart-head">
        <h2>${esc(this.map.version)}</h2><p>${settingsOf(this.map).join(" · ")}</p>
        <button class="btn btn-primary" type="button" data-chart="field">${icon("fullscreen")}<span>${t("Open playfield")}</span></button>
      </header>
      <div class="chart-song"><div class="skeleton" style="height:130px"></div></div>
      <div class="chart-rate"><button class="icon-btn" type="button" data-chart="play">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>${rateControlHtml()}<div class="chart-now num"></div></div>
      <div class="seg-tabs" role="tablist">${pages.map(([page, name]) => `<button type="button" role="tab" data-page="${page}">${name}</button>`).join("")}</div>
      <div class="chart-page" role="tabpanel"></div>`;
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    this.offs = [
      player.bus.on("state", () => this.follow()),
      player.bus.on("track", () => this.follow()),
      player.bus.on("rate", () => this.drawRate()),
      coachEvents.on("coach", () => this.page === "chart" && this.drawWhy()),
    ];
    this.drawRate();
    this.follow();
    this.open(this.page);
    attachSegIndicator(this.el.querySelector<HTMLElement>(".rate-presets")!);
    attachSegIndicator(this.el.querySelector<HTMLElement>(".seg-tabs")!);
    loadChart(this.map.id).then((chart) => this.fill(chart), (error: unknown) => {
      if (!this.gone) this.el.querySelector(".chart-song")!.innerHTML = `<p class="play-note warn">${icon("alert")}<span>${t("Couldn't read this chart. {error}", { error: esc(asApiError(error).message) })}</span></p>`;
      this.failed = true;
      if (!this.gone && this.page === "chart") this.drawPage();
    });
  }

  destroy(): void {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.inside?.destroy();
    for (const off of this.offs) off();
    this.el.remove();
  }

  showSimilar(): void {
    this.open("similar");
  }

  // ── the song ──

  private fill(chart: ChartData): void {
    if (this.gone) return;
    this.chart = chart;
    const graph = (this.graph = songGraph(chart.analysis.end + AFTER));
    const spans = (all: number[], name: string): string => Array.from({ length: all.length >> 1 }, (_, i) => `<i class="${name}" style="${graph.span(all[2 * i], all[2 * i + 1])}"></i>`).join("");
    const words = chart.kiai.length ? t("Notes per second · kiai shaded") : t("Notes per second");
    const place = this.el.querySelector<HTMLElement>(".chart-song")!;
    place.innerHTML = graphHtml(graph, chart, `${spans(chart.breaks, "break")}${spans(chart.kiai, "kiai")}<i class="past"></i><b class="head"></b><output class="num"></output>`, { label: t("Note density"), kind: "of-chart", legend: `<span>${words}</span>` });
    this.wireGraph(place.querySelector<HTMLElement>(".song-graph")!);
    this.drawRate();
    if (this.page === "chart") this.drawPage();
    this.follow();
  }

  /** Its song is the one in the player. */
  private get current(): boolean {
    const { now } = player;
    return !!now && now.set === this.setIndex && now.audio === (this.map.audio ?? store.snap!.sets[this.setIndex].audio);
  }
  private get time(): number {
    return this.current ? player.audio.currentTime * 1000 : this.cursor;
  }
  private seek(ms: number): void {
    if (this.current) player.audio.currentTime = ms / 1000;
    else this.cursor = ms;
    this.drawHead();
  }
  private play(): void {
    if (!this.current) return player.playSet(this.setIndex, this.index, undefined, { at: this.cursor / 1000 });
    if (player.now!.map !== this.index) player.selectMap(this.index);
    if (!player.playing) player.toggle();
  }

  /** Goes along with the song as long as it plays. */
  private follow(): void {
    cancelAnimationFrame(this.frame);
    const playing = this.current && player.playing;
    const button = this.el.querySelector<HTMLElement>("[data-chart=play]")!;
    const name = playing ? t("Pause") : t("Play from here");
    button.classList.toggle("playing", playing);
    button.setAttribute("aria-label", name);
    button.dataset.tip = name;
    const step = (): void => {
      this.drawHead();
      if (playing) this.frame = requestAnimationFrame(step);
    };
    step();
  }
  private drawHead(): void {
    if (this.graph) this.el.querySelector<HTMLElement>(".song-graph")?.style.setProperty("--at", `${this.graph.at(this.time)}%`);
  }

  private wireGraph(el: HTMLElement): void {
    const tip = el.querySelector("output")!;
    const { density, start } = this.chart!.analysis;
    const { length } = this.graph!;
    const at = (x: number): number => {
      const { left, width } = el.getBoundingClientRect();
      return Math.min(1, Math.max(0, (x - left) / width)) * length;
    };
    el.addEventListener("pointermove", ({ clientX }) => {
      const ms = at(clientX);
      const dense = (density[Math.floor((ms - start) / 1000)] ?? 0) * player.rate;
      tip.textContent = `${duration(ms / player.rate)} · ${t("{n} notes/s", { n: fixed(dense, 1) })}`;
      tip.style.left = `${(100 * ms) / length}%`;
    });
    el.addEventListener("pointerdown", (event) => {
      if (event.button) return;
      const drag = ({ clientX }: PointerEvent): void => this.seek(at(clientX));
      el.setPointerCapture(event.pointerId);
      drag(event);
      el.addEventListener("pointermove", drag);
      el.addEventListener("lostpointercapture", () => el.removeEventListener("pointermove", drag), { once: true });
    });
  }

  // ── at this speed ──

  private drawRate(): void {
    const { map, chart, graph } = this;
    const { rate } = player;
    syncRateControl(this.el);
    const stars = chart ? starsAtRate(map.sr, chart.stars) : rate === 1 ? map.sr : undefined;
    const tip = rate === 1 ? t("Star rating") : t("The star rating at {rate}×, by osu!mate's own count", { rate: fixed(rate, 2) });
    this.el.querySelector(".chart-now")!.innerHTML = `${stars === undefined ? "" : `<span data-tip="${tip}">${srChip(stars, "lg", icon("star-fill"))}</span>`}<span>${duration(map.length / rate)}</span><span>${bpm(map.bpm * rate)} BPM</span>`;
    if (!chart || !graph) return;
    this.el.querySelector(".song-axis > :last-child")!.textContent = duration(graph.length / rate);
    if (this.page === "chart" && this.el.querySelector(".tiles")) this.drawNumbers();
    if (isMania(chart)) void this.rateIt(chart, rate);
  }
  /** The latest speed counts; until it's there the last one stays, but paler. */
  private async rateIt(chart: ChartData, rate: number): Promise<void> {
    const asked = ++this.asked;
    const [dan, msd] = await Promise.allSettled([danAt(this.map.id, chart, rate), hasMsd(chart) ? msdAt(this.map.id, chart, rate) : null]);
    if (this.gone || asked !== this.asked) return;
    this.rated = { rate, dan: dan.status === "fulfilled" ? dan.value : null, failed: dan.status === "rejected", msd: msd.status === "fulfilled" ? msd.value : null };
    if (this.page === "chart") this.drawNumbers();
  }

  // ── its pages ──

  private open(page: Page): void {
    this.page = page;
    if (page !== "similar") lastPage = page;
    for (const tab of this.el.querySelectorAll<HTMLElement>("[data-page]")) {
      const on = tab.dataset.page === page;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", `${on}`);
    }
    this.drawPage();
  }

  private drawPage(): void {
    const place = this.el.querySelector<HTMLElement>(".chart-page")!;
    const { chart, page, index } = this;
    this.inside?.destroy();
    this.inside = page === "pp" ? new PpPanel(index) : page === "plays" ? new MapPlays(index) : page === "similar" ? new SimilarMaps(index) : null;
    if (this.inside) return place.replaceChildren(this.inside.el);
    if (!chart) {
      place.innerHTML = this.failed ? "" : `<div class="skeleton" style="height:210px"></div>`;
      return;
    }
    place.innerHTML = `
      ${isMania(chart) ? `<div class="chart-rated"><div class="dan" data-tip="${t("About which dan this is (course tier). For 4K rice that's Azusa from Leo_Black's ManiaMapAnalyser, for the rest it's Sunny's star rating looked up in dan tables. Take it as a hint.")}"></div>${hasMsd(chart) ? `<div class="msd" data-tip="${t("MSD as in Etterna, worked out by MinaCalc, its calculator.")}"></div>` : ""}</div>` : ""}
      <div class="tiles"></div>
      <section class="why-hard"></section>
      ${isMania(chart) ? `<div class="chart-made"></div>` : ""}`;
    this.drawNumbers();
    this.drawWhy();
  }

  private drawNumbers(): void {
    const { chart, rated } = this;
    if (!chart) return;
    const { rate } = player;
    const put = (what: string, html: () => string): void => {
      const place = this.el.querySelector(what);
      if (place) place.innerHTML = html();
    };
    put(".tiles", () => numbersHtml(chart, rate));
    put(".dan", () => danHtml(chart, rated));
    put(".msd", () => msdHtml(rated));
    put(".chart-made", () => patternsHtml(chart, rate));
    this.el.querySelector(".chart-rated")?.classList.toggle("waiting", rated?.rate !== rate);
  }
  private drawWhy(): void {
    const place = this.el.querySelector<HTMLElement>(".why-hard");
    if (!place || !this.chart) return;
    place.innerHTML = whyHardHtml(this.index, this.chart);
    place.hidden = !place.innerHTML;
  }

  private click(target: Element): void {
    if (rateClick(target)) return;
    const { chart: action, page, practise } = target.closest<HTMLElement>("[data-chart], [data-page], [data-practise]")?.dataset ?? {};
    if (page) this.open(page as Page);
    else if (practise) {
      const [a, b] = practise.split("-").map(Number);
      practiceChart(this.index, { section: { a, b } });
    } else if (action === "play" && this.current && player.playing) player.toggle();
    else if (action) {
      this.play();
      if (action === "field") openFullscreen("field");
    }
  }
}
