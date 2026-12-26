/* numbers.ts: combo, accuracy and pp in the corner of the stage while someone plays. */
import { pct } from "../../../../lib/format";
import { css, mix, type Rgb, WHITE } from "../../../../lib/vis/palette";
import type { FeelFrame } from "../../../../lib/vis/feel";
import { follow, font, write } from "../../scene";
import { arrive, clamp, leave } from "./moves";

const LOST: Rgb = [255, 124, 112];
const FALL = 0.75;

/** One place of a number: its digit rolls up when it's another one. */
interface Digit {
  shown: string;
  before: string;
  at: number;
  /** seconds it takes; those that change all the time only jump */
  roll: number;
}

export class Numbers {
  /** how much of them is there */
  private there = 0;
  /** from the ones up */
  private digits: Digit[] = [];
  private falling: { text: string; at: number; side: number }[] = [];
  private jumpAt = -Infinity;
  private backAt = -Infinity;
  private accuracy: number | null = null;
  private pp: number | null = null;

  /** It jumps up a little. */
  jump(now: number): void {
    this.jumpAt = now;
  }
  /** The combo is lost: it falls down, and the new one takes its place. */
  drop(combo: number, now: number): void {
    this.falling.push({ text: String(combo), at: now, side: Math.random() < 0.5 ? -1 : 1 });
    this.backAt = now + 0.22;
  }
  reset(): void {
    this.falling = [];
  }
  get visible(): boolean {
    return this.there > 0.005;
  }

  /** Draws them with their right side at `right`. Tells how much room they take. */
  draw(c: CanvasRenderingContext2D, play: FeelFrame | null, { right, y, size, dt, now, calm, wanted, fade, warm }: { right: number; y: number; size: number; dt: number; now: number; calm: boolean; wanted: number; fade: number; warm: Rgb }): number {
    this.there = follow(this.there, wanted, dt, 0.25);
    if (!this.visible || !play) return 0;
    this.accuracy = follow(this.accuracy ?? play.accuracy, play.accuracy, dt, 0.12);
    this.pp = play.pp === null ? null : follow(this.pp ?? play.pp, play.pp, dt, 0.2);

    c.save();
    c.globalAlpha = this.there * fade * arrive((now - this.backAt) / 0.2);
    this.combo(c, play.combo, right, y, size, now, calm, warm);
    c.restore();
    this.falling = this.falling.filter(({ at }) => now - at < FALL);
    for (const { text, at, side } of this.falling) {
      const gone = (now - at) / FALL;
      c.save();
      c.globalAlpha = this.there * (1 - gone) ** 1.3;
      if (!calm) {
        c.translate(right, y + size * 2.4 * leave(gone));
        c.rotate(side * 0.2 * leave(gone));
      } else c.translate(right, y);
      const colour = css(LOST);
      const sign = write(c, "×", 0, 0, { size: size * 0.5, colour, align: "right" });
      write(c, text, -sign - size * 0.08, 0, { size, weight: 750, colour, align: "right" });
      c.restore();
    }

    const small = size * 0.42;
    const line = y + size * 0.73;
    c.save();
    c.globalAlpha = this.there * fade;
    let left = right;
    if (this.pp !== null) {
      left -= write(c, "pp", left, line, { size: small * 0.8, colour: "rgb(255 255 255 / .5)", align: "right" }) + small * 0.15;
      left -= write(c, String(Math.round(this.pp)), left, line, { size: small, colour: "rgb(255 255 255 / .75)", align: "right" }) + small * 0.9;
    }
    write(c, pct(this.accuracy), left, line, { size: small, colour: "rgb(255 255 255 / .9)", align: "right" });
    c.restore();
    c.font = font(size, 750);
    return (c.measureText("0").width * Math.max(3, String(play.combo).length) + size * 1.4) * this.there;
  }

  private combo(c: CanvasRenderingContext2D, combo: number, right: number, y: number, size: number, now: number, calm: boolean, warm: Rgb): void {
    const text = String(Math.max(0, combo));
    const places = Math.max(text.length, this.digits.length);
    for (let place = 0; place < places; place++) {
      const next = text[text.length - 1 - place] ?? "";
      const digit = (this.digits[place] ??= { shown: "", before: "", at: -Infinity, roll: 0 });
      if (digit.shown !== next) Object.assign(digit, { before: digit.shown, shown: next, at: now, roll: Math.max(0, Math.min(0.16, (now - digit.at) * 0.6 - 0.04)) });
    }
    while (this.digits.length > text.length && now - this.digits.at(-1)!.at > 0.2) this.digits.pop();

    const jump = now < this.jumpAt ? 0 : Math.exp(-(now - this.jumpAt) / 0.13);
    c.translate(right, y);
    c.scale(1 + 0.1 * jump, 1 + 0.1 * jump);
    const sign = write(c, "×", 0, 0, { size: size * 0.5, colour: "rgb(255 255 255 / .55)", align: "right" });
    c.font = font(size, 750);
    const each = c.measureText("0").width * 1.04;
    const edge = -sign - size * 0.08;
    // they roll behind a window
    c.beginPath();
    c.rect(edge - (this.digits.length + 1) * each, -size, (this.digits.length + 1) * each, size * 1.28);
    c.clip();
    const alpha = c.globalAlpha;
    this.digits.forEach(({ shown, before, at, roll }, place) => {
      const there = calm || roll < 0.03 ? 1 : arrive(clamp((now - at) / roll));
      const x = edge - (place + 0.5) * each;
      const colour = css(mix(WHITE, warm, jump / 2));
      for (const [digit, share, far] of [[shown, there, 1 - there], [before, 1 - there, -there]] as const) {
        if (!digit || share <= 0) continue;
        c.globalAlpha = alpha * share;
        write(c, digit, x, far * size * 0.62, { size, weight: 750, colour, align: "center" });
      }
    });
  }
}
