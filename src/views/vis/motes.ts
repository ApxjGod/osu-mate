/* motes.ts: sparks and specks of light that fly off something and go out. */
import { css, type Rgb } from "../../lib/vis/palette";
import { TAU } from "./scene";

export interface Mote {
  x: number;
  y: number;
  /** pixels a second */
  dx: number;
  dy: number;
  size: number;
  /** seconds until it's gone */
  lives: number;
  /** which of the two colours it has */
  second?: boolean;
  /** how far it swings to the sides, in pixels a second */
  sway?: number;
}

const MOST = 280;

export class Motes {
  private all: (Mote & { age: number; turn: number })[] = [];

  /** `drag`: how quickly the air stops them; `tail`: seconds of their way that stay visible. */
  constructor(private readonly look: { drag?: number; tail?: number } = {}) {}

  /** Lets some go: `count` can be less than one, then it's now and then. */
  release(count: number, make: () => Mote): void {
    let left = Math.floor(count) + Number(Math.random() < count % 1);
    for (left = Math.min(left, MOST - this.all.length); left > 0; left--) this.all.push({ ...make(), age: 0, turn: Math.random() * TAU });
  }

  get flying(): boolean {
    return this.all.length > 0;
  }

  draw(c: CanvasRenderingContext2D, dt: number, colours: readonly [Rgb, Rgb], strength = 1): void {
    if (!this.all.length) return;
    const { drag = 0.5, tail = 0 } = this.look;
    const slower = Math.exp(-dt * drag);
    this.all = this.all.filter((mote) => (mote.age += dt) < mote.lives);
    c.save();
    c.globalCompositeOperation = "lighter";
    c.lineCap = "round";
    for (const mote of this.all) {
      mote.dx *= slower;
      mote.dy *= slower;
      const across = mote.dx + Math.cos(mote.age * 3 + mote.turn) * (mote.sway ?? 0);
      mote.x += across * dt;
      mote.y += mote.dy * dt;
      const left = 1 - mote.age / mote.lives;
      const alpha = strength * Math.min(1, mote.age / 0.15) * left ** 0.8;
      const colour = colours[Number(mote.second ?? false)];
      if (tail) {
        c.strokeStyle = css(colour, alpha);
        c.lineWidth = mote.size * 2;
        c.beginPath();
        c.moveTo(mote.x - across * tail, mote.y - mote.dy * tail);
        c.lineTo(mote.x, mote.y);
        c.stroke();
        continue;
      }
      for (const [size, share] of [[3.2, 0.16], [1, 0.95]]) {
        c.fillStyle = css(colour, alpha * share);
        c.beginPath();
        c.arc(mote.x, mote.y, mote.size * size, 0, TAU);
        c.fill();
      }
    }
    c.restore();
  }
}
