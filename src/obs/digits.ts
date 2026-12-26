/* digits.ts: a number whose digits turn like a counter's. Each is a strip with 0 to 9 on it twice, so that it can
 * always turn on past the 9. One that changes many times a second hardly turns at all, as that would be a blur. */
import { reduceMotion } from "../ui/controls";

const SLOWEST = 420;
const FASTEST = 40;
const STRIP = [..."01234567890123456789"].join("\n");

class Digit {
  readonly el = document.createElement("span");
  private readonly strip = document.createElement("span");
  private shown = 0;
  private changed = -Infinity;

  constructor() {
    this.strip.textContent = STRIP;
    this.el.append(this.strip);
  }

  show(digit: number, up: boolean, turn: boolean): void {
    if (digit === this.shown) return;
    const ms = performance.now();
    const length = Math.min(SLOWEST, (ms - this.changed) * 0.6);
    const [from, to] = [this.shown + (!up && digit > this.shown ? 10 : 0), digit + (up && digit < this.shown ? 10 : 0)];
    this.shown = digit;
    this.changed = ms;
    this.strip.style.translate = `0 ${-digit}em`;
    if (turn && length > FASTEST) this.strip.animate({ translate: [`0 ${-from}em`, `0 ${-to}em`] }, { duration: length, easing: "cubic-bezier(.2, .9, .3, 1)" });
  }
}

export class Digits {
  readonly el = Object.assign(document.createElement("span"), { className: "digits" });
  /** the last one first */
  private readonly all: Digit[] = [];
  value = 0;

  constructor() {
    this.show(0, false);
  }

  show(value: number, turn = true): void {
    const whole = Math.max(0, Math.round(value));
    if (whole === this.value && this.all.length) return;
    const up = whole > this.value;
    this.value = whole;
    const digits = [...`${whole}`].reverse().map(Number);
    for (const { el } of this.all.splice(digits.length)) el.remove();
    digits.forEach((digit, i) => {
      if (i === this.all.length) this.el.prepend(this.all[this.all.push(new Digit()) - 1].el);
      this.all[i].show(digit, up, turn && !reduceMotion());
    });
  }
}
