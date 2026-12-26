/* decor.ts: decoration of osu!lazer's triangles skin, in osu! and osu!taiko (MIT, ppy Pty Ltd). */
import { chance } from "./tween";
import type { Canvas } from "./paint";

/** Faint white triangles that go up over an area around the middle, forever. */
export function drawTriangles(ctx: Canvas, width: number, height: number, t: number, seed: number): void {
  const random = chance(seed * 7919 + 17);
  const count = Math.max(4, Math.round((width * height) / 900));
  const all = ctx.globalAlpha;
  ctx.globalAlpha = all * 0.12;
  for (let i = 0; i < count; i++) {
    const size = height * (0.25 + random() * 0.45);
    const x = (random() - 0.5) * width;
    const speed = 0.006 + random() * 0.01;
    // from below the area to above it
    const way = height + size;
    const y = height / 2 - ((random() * way + t * speed) % way);
    const grey = Math.round(255 * (1 - random() * 0.1));
    ctx.fillStyle = `rgb(${grey},${grey},${grey})`;
    ctx.beginPath();
    ctx.moveTo(x, y - (size * Math.sqrt(3)) / 2);
    ctx.lineTo(x - size / 2, y);
    ctx.lineTo(x + size / 2, y);
    ctx.fill();
  }
  ctx.globalAlpha = all;
}

/** A white asterisk of three round bars around the middle. */
export function drawAsterisk(ctx: Canvas, size: number): void {
  ctx.strokeStyle = "#fff";
  ctx.lineCap = "round";
  ctx.lineWidth = size / 5;
  ctx.beginPath();
  for (const third of [0, 1, 2]) {
    const turn = Math.PI * (0.5 + third / 3);
    const [x, y] = [Math.cos(turn) * size * 0.4, Math.sin(turn) * size * 0.4];
    ctx.moveTo(x, y);
    ctx.lineTo(-x, -y);
  }
  ctx.stroke();
}
