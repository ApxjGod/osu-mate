/* numbers.ts: what goes on in the chart right now: how many notes come, in which pattern, and at which tempo. */
import { bpmAt } from "../../lib/beats";
import { PATTERNS } from "../../lib/charts";
import { CORE_PATTERNS } from "../../lib/dan";
import { bpm, fixed, num } from "../../lib/format";
import { t } from "../../lib/i18n";
import { firstFrom } from "../../lib/sorted";
import type { ChartData, CorePattern } from "../../lib/types";
import { Texts } from "../../ui/texts";

const MANIA = 3;

const tile = (name: string, label: string): string => `<div class="fs-tile"><small>${label}</small><b class="num" data-live="${name}"></b><span class="num" data-live="${name}-more"></span></div>`;

/** The pattern a chart has at this time, as ManiaMapAnalyser sees it; null if it's too little to have one. */
function patternAt({ analysis, report }: ChartData, ms: number): string | null {
  const second = (from: number): number => Math.floor((ms - from) / 1000);
  if (report?.seconds && report.labels) {
    const label = report.labels[report.seconds[second(report.start ?? analysis.start)] ?? -1];
    return label ? (CORE_PATTERNS[label as CorePattern]?.label ?? label) : null;
  }
  const name = analysis.windows?.[second(analysis.start)];
  return name ? PATTERNS[name].label : null;
}

export class Numbers {
  static readonly html = `
    <div class="fs-tiles">
      ${tile("nps", t("Notes per second"))}
      ${tile("pattern", t("This second"))}
      ${tile("bpm", "BPM")}
      ${tile("notes", t("Notes"))}
    </div>`;

  private readonly el: HTMLElement;
  private readonly texts: Texts;
  private chart: ChartData | null = null;

  constructor(root: HTMLElement) {
    this.el = root.querySelector(".fs-tiles")!;
    this.texts = new Texts(this.el);
  }

  show(chart: ChartData | null): void {
    this.chart = chart;
    // only osu!mania's charts have patterns
    this.el.classList.toggle("no-pattern", !!chart && chart.mode !== MANIA);
    if (!chart) for (const name of ["nps", "pattern", "bpm", "notes"]) this.texts.set({ [name]: "–", [`${name}-more`]: "" });
  }

  draw(ms: number, rate: number): void {
    const { chart } = this;
    if (!chart) return;
    const { notes, analysis, beats } = chart;
    const half = 500 * rate;
    const before = (at: number): number => firstFrom(notes, at, 3);
    const tempo = bpmAt(beats, ms);
    const playing = ms >= analysis.start && ms <= analysis.end;
    const pattern = playing ? patternAt(chart, ms) : null;
    this.texts.set({
      nps: String(before(ms + half) - before(ms - half)),
      "nps-more": t("peak {nps}", { nps: fixed(analysis.npsPeak * rate, 1) }),
      pattern: pattern ?? (playing ? t("Light") : ms < analysis.start ? "Intro" : "Outro"),
      "pattern-more": pattern ? "ManiaMapAnalyser" : playing ? t("not much going on") : t("no notes"),
      bpm: tempo ? bpm(tempo * rate) : "–",
      "bpm-more": rate === 1 ? "" : `${bpm(tempo)} × ${fixed(rate, 2)}`,
      notes: num(before(ms + 1)),
      "notes-more": t("of {n}", { n: num(notes.length / 3) }),
    });
  }
}
