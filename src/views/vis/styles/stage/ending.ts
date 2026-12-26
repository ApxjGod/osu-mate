/* ending.ts: how a map ended, written above its title one letter after the other. */
import { pct } from "../../../../lib/format";
import { t } from "../../../../lib/i18n";
import type { FeelEvent } from "../../../../lib/vis/feel";
import { css, type Rgb, WHITE } from "../../../../lib/vis/palette";
import { font, gradient, write } from "../../scene";
import { arrive, clamp, pass } from "./moves";

/** between two letters, in letters, and how much later each one comes, in seconds */
const GAP = 0.34;
const LATER = 0.035;

export type EndEvent = Extract<FeelEvent, { kind: "fc" | "pass" | "fail" }>;

export class Ending {
  private readonly text: string;
  private readonly detail: string;

  constructor(
    readonly event: EndEvent,
    readonly at: number,
  ) {
    const failed = (at: number | null): string => (at === null ? t("Failed") : t("Failed at {at}", { at: pct(at, 0) }));
    const said = event.kind === "fail" ? failed(event.progress) : event.kind === "fc" ? t("Full combo") : t("Passed");
    this.text = said.toLocaleUpperCase();
    this.detail = event.kind === "fail" ? "" : [event.rank, pct(event.accuracy)].filter(Boolean).join("  ·  ");
  }

  draw(c: CanvasRenderingContext2D, x: number, y: number, size: number, now: number, calm: boolean, ink: Rgb, shine: Rgb): void {
    const { kind } = this.event;
    const age = now - this.at - (kind === "fail" ? 0.45 : 0.22);
    const colour = kind === "fc" ? shine : kind === "pass" ? ink : WHITE;
    const alpha = c.globalAlpha;
    c.font = font(size, 750);
    const letters = [...this.text];
    const widths = letters.map((letter) => c.measureText(letter).width + size * GAP);
    const width = widths.reduce((sum, each) => sum + each, 0) - size * GAP;

    // light goes over a full combo once it's all there
    const over = (age - 1.1) / 0.9;
    const plain = css(colour, kind === "fail" ? 0.65 : 1);
    let fill: string | CanvasGradient = plain;
    if (kind === "fc" && over > 0 && over < 1) {
      const at = pass(over) * 1.4 - 0.2;
      fill = gradient(c, [x, 0, x + width, 0], [[at - 0.15, plain], [at, "#fff"], [at + 0.15, plain]]);
    }
    let left = x;
    letters.forEach((letter, i) => {
      const there = arrive((age - i * LATER) / 0.32);
      c.globalAlpha = alpha * there;
      if (there > 0) write(c, letter, left, y + (calm ? 0 : (1 - there) * size * 0.55), { size, weight: 750, colour: fill });
      left += widths[i];
    });
    const there = arrive(clamp((age - letters.length * LATER - 0.15) / 0.45));
    c.globalAlpha = alpha * there * 0.8;
    if (this.detail) write(c, this.detail, x + width + size * 1.2, y + (calm ? 0 : (1 - there) * size * 0.35), { size, weight: 600 });
    c.globalAlpha = alpha;
  }
}
