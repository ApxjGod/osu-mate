/* timeline.ts: the whole song along the bottom: how many notes come when, the breaks and the kiai, a replay's
 * misses, and the part that's practised. A click goes there, dragging across picks a part. */
import { nearestBeat } from "../../lib/beats";
import { t } from "../../lib/i18n";
import type { Section } from "../../lib/practice";
import type { ChartData } from "../../lib/types";
import { player } from "../../player";
import { AccentColors, drawDensity } from "../../ui/playfield";
import { along } from "../../ui/slider";

/** a pointer that moved less than this only clicked, CSS pixels */
const STILL = 5;
/** and a part shorter than this isn't one, ms */
const SHORTEST = 1000;

const orderly = (from: number, to: number): Section => ({ a: Math.min(from, to), b: Math.max(from, to) });

export class Timeline {
  static readonly html = `
    <div class="fs-line">
      <canvas aria-label="${t("Note density")}"></canvas>
      <i class="fs-line-gone"></i>
      <i class="fs-line-part" hidden></i>
      <div class="fs-line-misses" aria-hidden="true"></div>
      <i class="fs-line-head"></i>
    </div>`;

  private readonly line: HTMLElement;
  private readonly colours = new AccentColors();
  private chart: ChartData | null = null;
  private section: Section | null = null;
  private misses: readonly number[] = [];
  private drawn = "";

  constructor(
    root: HTMLElement,
    private readonly use: { seek(ms: number): void; pick(section: Section): void },
  ) {
    this.line = root.querySelector(".fs-line")!;
    this.line.addEventListener("pointerdown", (event) => this.press(event));
  }

  private get<T extends HTMLElement>(part: string): T {
    return this.line.querySelector<T>(part)!;
  }

  /** The song's length, ms: that's what the seek bar below goes by too. */
  private get length(): number {
    const { duration } = player.audio;
    return Number.isFinite(duration) ? duration * 1000 : (this.chart?.analysis.end ?? 0) + 1000;
  }

  private percent(ms: number): string {
    return `${Math.max(0, Math.min(100, (ms / this.length) * 100)).toFixed(3)}%`;
  }

  show(chart: ChartData | null): void {
    this.chart = chart;
    this.drawn = "";
    this.line.classList.toggle("on", !!chart);
  }

  /** The part that's practised. */
  setPart(section: Section | null): void {
    this.section = section;
    this.band(section);
  }

  setMisses(times: readonly number[]): void {
    this.misses = times;
    this.get(".fs-line-misses").innerHTML = times.map((time) => `<i style="left:${this.percent(time)}"></i>`).join("");
  }

  private band(section: Section | null): void {
    const band = this.get(".fs-line-part");
    band.hidden = !section;
    if (section) Object.assign(band.style, { left: this.percent(section.a), right: `calc(100% - ${this.percent(section.b)})` });
  }

  draw(ms: number): void {
    if (!this.chart) return;
    const { clientWidth, clientHeight } = this.line;
    const wanted = `${clientWidth}x${clientHeight}:${this.length}`;
    if (wanted !== this.drawn) {
      this.drawn = wanted;
      drawDensity(this.get<HTMLCanvasElement>("canvas"), this.chart, this.length, this.colours);
      // the length is only known once the song is there
      this.band(this.section);
      this.setMisses(this.misses);
    }
    this.line.style.setProperty("--at", this.percent(ms));
  }

  private press(down: PointerEvent): void {
    const { chart } = this;
    if (!chart || down.button) return;
    const at = (event: PointerEvent): number => along(this.line, event) * this.length;
    const from = at(down);
    let drags = false;
    const press = new AbortController();
    this.line.setPointerCapture(down.pointerId);
    this.line.addEventListener(
      "pointermove",
      (move) => {
        drags ||= Math.abs(move.clientX - down.clientX) >= STILL;
        if (drags) this.band(orderly(from, at(move)));
      },
      press,
    );
    this.line.addEventListener(
      "pointerup",
      (up) => {
        press.abort();
        if (!drags) return this.use.seek(from);
        const { a, b } = orderly(from, at(up));
        const part = { a: Math.max(0, nearestBeat(chart.beats, a)), b: nearestBeat(chart.beats, b) };
        if (part.b - part.a >= SHORTEST) this.use.pick(part);
        else this.band(this.section);
      },
      press,
    );
    this.line.addEventListener(
      "pointercancel",
      () => {
        press.abort();
        this.band(this.section);
      },
      press,
    );
  }
}
