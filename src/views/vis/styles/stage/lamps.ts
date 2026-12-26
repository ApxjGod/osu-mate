/* lamps.ts: the row of lights along the floor of the stage. They show the sound, and how the play goes. */
import { css, mix, type Rgb } from "../../../../lib/vis/palette";
import { type Box, gradient } from "../../scene";
import { arrive, clamp, ignite } from "./moves";

/** seconds a milestone needs from one end to the other */
const RUN = 0.8;
/** and how long the last sound of a map rings on */
const RING = 9;

export interface Shades {
  top: Rgb;
  bottom: Rgb;
  flare: Rgb;
}

export class Lamps {
  /** how many of them are on, 0 to 1 */
  lit = 1;
  /** all of them stand taller for a while */
  swell = 0;
  /** the height of each on the last frame, in pixels */
  tops = new Float32Array(0);
  private power = new Float32Array(0);
  /** when each one's turn is, 0 to 1: from the left, though not quite in order */
  private turns = new Float32Array(0);
  /** all went dark, and they come on again one by one */
  private cut: { at: number; depth: number; wait: number; spread: number } | null = null;
  private outAt = Infinity;
  private runAt = -Infinity;
  /** what was loudest just now, and what of it rings on */
  private loud = new Float32Array(0);
  private ringing: { from: number; heights: Float32Array } | null = null;

  dark(at: number, depth: number, wait: number, spread: number): void {
    this.cut = { at, depth, wait, spread };
  }
  /** Out, from the right, for good. */
  out(at: number): void {
    this.cut = null;
    this.outAt = at;
  }
  run(at: number): void {
    this.runAt = at;
  }
  ring(at: number): void {
    this.cut = null;
    this.ringing = { from: at, heights: Float32Array.from(this.loud) };
  }
  reset(): void {
    this.outAt = Infinity;
    this.ringing = null;
    this.swell = 0;
  }

  /** `missing`: how much light all of them lack right now. */
  step(count: number, sound: Float32Array, dt: number, now: number, missing: number): void {
    if (this.turns.length !== count) {
      this.turns = Float32Array.from({ length: count }, (_, i) => clamp(i / (count - 1) + (((i * 0.618) % 1) - 0.5) * 0.14));
      this.power = new Float32Array(count);
      this.loud = new Float32Array(count);
      this.tops = new Float32Array(count);
      this.ringing = null;
    }
    this.swell *= Math.exp(-dt / 1.1);
    const { cut } = this;
    if (cut && now > cut.at + cut.wait + cut.spread + 0.3) this.cut = null;
    if (this.ringing && now - this.ringing.from > RING) this.ringing = null;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      this.loud[i] = Math.max(sound[i], this.loud[i] * Math.exp(-dt / 0.6));
      const on = this.cut ? 1 - this.cut.depth * (1 - ignite((now - this.cut.at - this.cut.wait - this.turns[i] * this.cut.spread) / 0.14)) : 1;
      const out = arrive((now - this.outAt - 0.15 - (1 - this.turns[i]) * 0.75) / 0.2);
      this.power[i] = on * (1 - out) * (1 - 0.6 * missing);
      sum += this.power[i];
    }
    this.lit = sum / count;
  }

  /** Is there something going on besides the sound? */
  get busy(): boolean {
    return !!this.ringing || !!this.cut || this.swell > 0.01;
  }

  draw(c: CanvasRenderingContext2D, { x, y, w, h }: Box, sound: Float32Array, now: number, least: number, { top, bottom, flare }: Shades): void {
    const count = sound.length;
    const each = w / count;
    const floor = y + h;
    const width = each * 0.68;
    const rung = this.ringing ? Math.exp(-(now - this.ringing.from) / 2.8) : 0;
    const run = (now - this.runAt) / RUN;
    // by how bright they are, so it's a few paths and not hundreds
    const LEVELS = 6;
    const rows = Array.from({ length: LEVELS }, () => new Path2D());
    const flaring = new Path2D();
    for (let i = 0; i < count; i++) {
      const power = this.power[i];
      const held = this.ringing ? this.ringing.heights[i] * rung * (0.86 + 0.14 * Math.sin(now * 2.1 + i * 0.37)) : 0;
      const tall = Math.max(least, Math.max(sound[i], held) * h) * (0.3 + 0.7 * power);
      this.tops[i] = tall;
      const left = x + (i + 0.16) * each;
      const round = [Math.min(width / 2, tall), Math.min(width / 2, tall), 0, 0];
      rows[Math.round(clamp(power) * (LEVELS - 1))].roundRect(left, floor - tall, width, tall, round);
      const near = Math.exp(-(((i / (count - 1) - (run * 1.2 - 0.1)) / 0.05) ** 2));
      if (run >= 0 && run <= 1 && near > 0.2) flaring.roundRect(left, floor - tall * (1 + 0.5 * near) - least * 3 * near, width, tall * (1 + 0.5 * near) + least * 3 * near, round);
    }
    rows.forEach((row, level) => {
      const bright = 0.12 + (0.88 * level) / (LEVELS - 1);
      c.fillStyle = gradient(c, [0, floor - h, 0, floor], [[0, css(top, bright)], [0.7, css(mix(top, bottom, 0.7), 0.8 * bright)], [1, css(bottom, 0.45 * bright)]]);
      c.fill(row);
    });
    c.fillStyle = css(flare, 0.95);
    c.fill(flaring);
  }
}
