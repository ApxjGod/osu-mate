/* practice.ts: playing one part of a chart over and over: the hardest one or any you pick on the timeline, a
 * little faster each time if you like, with a metronome. */
import { duration, fixed, num } from "../../lib/format";
import { t } from "../../lib/i18n";
import { count } from "../../lib/kept";
import { metronome } from "../../lib/metronome";
import { hardest, notesIn, savedSection, saveSection, type Section } from "../../lib/practice";
import type { ChartData, PatternName } from "../../lib/types";
import { player, RATE_MIN, RATE_STEP } from "../../player";
import { icon } from "../../ui/icons";
import { press } from "../../ui/press";

/** it begins this long before the part, to see it coming, ms */
const RUN_UP = 1500;
/** how much slower Speed up begins */
const SLOWER = 0.2;
const MINUTE = 60_000;

/** What to practise once a chart is there. */
export interface PracticeWish {
  mapId: string;
  /** its hardest part of this kind */
  pattern?: PatternName | null;
  /** or exactly this one */
  section?: Section;
}

export class Practice {
  static readonly html = `
    <div class="fs-set fs-practice">
      <h4>${t("Practice")}</h4>
      <div class="fs-chips">
        <button class="chip-toggle" type="button" data-practice="hard" data-tip="${t("Loop the densest 16 seconds")}">${icon("repeat")}${t("Hardest part")}</button>
        <button class="chip-toggle" type="button" data-practice="climb" data-tip="${t("Begins {down}× slower, and gets {up}× faster every round", { down: fixed(SLOWER, 2), up: fixed(RATE_STEP, 2) })}">${icon("trend")}${t("Speed up")}</button>
        <button class="chip-toggle" type="button" data-practice="ticks" data-tip="${t("Ticks on the beat, with a higher one where a bar begins")}">${icon("metronome")}${t("Metronome")}</button>
      </div>
      <p class="fs-hint num"></p>
    </div>`;

  private readonly el: HTMLElement;
  private mapId = "";
  private chart: ChartData | null = null;
  private wish: PracticeWish | null = null;
  private section: Section | null = null;
  private rounds = 0;
  /** the speed that Speed up gets to */
  private goal: number | null = null;
  private ticks = false;
  private active = false;
  /** time spent that isn't a whole minute yet, ms */
  private spent = 0;

  constructor(
    root: HTMLElement,
    private readonly use: { part(section: Section | null): void; kick(): void },
  ) {
    this.el = root.querySelector(".fs-practice")!;
  }

  ask(wish: PracticeWish): void {
    this.wish = wish;
    this.grant();
  }

  /** The chart on the playfield; null while it's on its way. */
  show(mapId: string, chart: ChartData | null): void {
    if (mapId !== this.mapId) Object.assign(this, { mapId, rounds: 0, goal: null, section: mapId ? savedSection(mapId) : null });
    this.chart = chart;
    metronome.setBeats(chart?.beats ?? []);
    this.render();
    this.grant();
  }

  private grant(): void {
    const { wish, chart } = this;
    if (!chart || wish?.mapId !== this.mapId) return;
    this.wish = null;
    this.practise(wish.section ?? hardest(chart, wish.pattern));
  }

  /** Whether the playfield is what's shown. */
  setActive(on: boolean): void {
    this.active = on;
    metronome.setActive(on && this.ticks);
  }

  practise(section: Section): void {
    this.section = section;
    this.rounds = 0;
    saveSection(this.mapId, section);
    this.render();
    const { audio } = player;
    const go = (): void => {
      this.back();
      if (!player.playing) player.toggle();
      this.use.kick();
    };
    if (audio.readyState) go();
    else audio.addEventListener("loadedmetadata", go, { once: true });
  }

  /** Forgets a difficulty's part. */
  stop(mapId = this.mapId): void {
    if (mapId) saveSection(mapId, null);
    if (this.wish?.mapId === mapId) this.wish = null;
    if (mapId !== this.mapId) return;
    this.section = null;
    this.rounds = 0;
    this.render();
  }

  private get start(): number {
    return Math.max(0, (this.section?.a ?? 0) - RUN_UP);
  }

  private back(): void {
    player.audio.currentTime = this.start / 1000;
  }

  /** The song got to here: at the end of the part, it's time for the next round. */
  frame(ms: number): void {
    const { section, goal } = this;
    if (!section || !this.chart || !player.playing || ms < section.b) return;
    this.rounds++;
    this.countTime((section.b - this.start) / player.rate);
    if (goal !== null && player.rate < goal) player.setRate(Math.min(goal, player.rate + RATE_STEP));
    this.back();
    this.render();
  }

  /** It counts for the level in Training. */
  private countTime(ms: number): void {
    this.spent += ms;
    const minutes = Math.floor(this.spent / MINUTE);
    this.spent %= MINUTE;
    if (minutes) count("practice", minutes);
  }

  click(target: Element): boolean {
    const what = target.closest<HTMLElement>("[data-practice]")?.dataset.practice;
    if (what === "hard" && this.chart) this.practise(hardest(this.chart));
    else if (what === "climb") this.climb();
    else if (what === "ticks") {
      this.ticks = !this.ticks;
      this.setActive(this.active);
      this.render();
    } else if (what === "stop") this.stop();
    return !!what;
  }

  private climb(): void {
    const { rate } = player;
    if (this.goal === null) {
      this.goal = rate;
      this.rounds = 0;
      player.setRate(Math.max(RATE_MIN, rate - SLOWER));
      if (this.section) this.back();
    } else {
      player.setRate(this.goal);
      this.goal = null;
    }
    this.render();
    this.use.kick();
  }

  render(): void {
    const { section, chart, goal, rounds } = this;
    const { rate } = player;
    press(this.el, "[data-practice='climb']", goal !== null);
    press(this.el, "[data-practice='ticks']", this.ticks);
    press(this.el, "[data-practice='hard']", !!section);
    const facts = [
      ...(section && chart ? [`${duration(section.a / rate)} – ${duration(section.b / rate)}`, t("{n} notes", { n: num(notesIn(chart, section)) })] : []),
      ...(section && rounds ? [t("round {n}", { n: num(rounds + 1) })] : []),
      ...(goal === null ? [] : [t("{rate}× of {to}×", { rate: fixed(rate, 2), to: fixed(goal, 2) })]),
      section ? `<button class="fs-link" type="button" data-practice="stop">${t("stop looping")}</button>` : "",
    ];
    if (!section) facts.unshift(t("Drag across the timeline to loop a part"));
    this.el.querySelector(".fs-hint")!.innerHTML = facts.filter(Boolean).join(" · ");
    this.use.part(chart && section);
  }
}
