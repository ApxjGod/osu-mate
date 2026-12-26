/* body.ts: sliders' lines. The skin gives colours from the edge to the middle, and each is a line on top
 * of the wider one before. It takes a canvas of its own, so that it's see-through as a whole. */
import { firstOut } from "../keep";
import { css } from "../paint";
import { stillsOn } from "../still";
import type { Point } from "./chart";
import type { BodyLook, Scene } from "./skin";

const KEPT = 48;

interface Body {
  /** what it was drawn for */
  look: string;
  canvas: HTMLCanvasElement;
  bitmap?: ImageBitmap;
  x: number;
  y: number;
  width: number;
  height: number;
}

export class Bodies {
  private readonly kept = new Map<string, Body>();
  private readonly spare: HTMLCanvasElement[] = [];

  /** The skin is another one now. */
  clear(): void {
    this.spare.push(...[...this.kept.values()].map(({ canvas }) => canvas));
    this.kept.clear();
  }

  /** Draws a slider's line. `stage`: which part of it is there, `pixels`: for each unit. */
  draw({ ctx }: Scene, id: number, stage: string, line: () => Point[], radius: number, bands: BodyLook["bands"], pixels: number): void {
    const look = [stage, radius.toFixed(3), pixels.toFixed(3), ...bands.map(([from, colour]) => `${from.toFixed(3)}:${css(colour)}`)].join("|");
    const name = String(id);
    const before = this.kept.get(name);
    if (before && before.look !== look) {
      this.kept.delete(name);
      this.spare.push(before.canvas);
    }
    const body = firstOut(this.kept, name, KEPT, () => this.make(look, line(), radius, bands, pixels), ({ canvas }) => this.spare.push(canvas));
    ctx.drawImage((stillsOn() && body.bitmap) || body.canvas, body.x, body.y, body.width, body.height);
  }

  private make(look: string, line: Point[], radius: number, bands: BodyLook["bands"], pixels: number): Body {
    const edge = radius + 1;
    const [xs, ys] = [line.map(([x]) => x), line.map(([, y]) => y)];
    const [x, y] = [Math.min(...xs) - edge, Math.min(...ys) - edge];
    const size = { width: Math.max(1, Math.ceil((Math.max(...xs) + edge - x) * pixels)), height: Math.max(1, Math.ceil((Math.max(...ys) + edge - y) * pixels)) };
    // setting a canvas's size also empties it
    const canvas = Object.assign(this.spare.pop() ?? document.createElement("canvas"), size);
    const ctx = canvas.getContext("2d")!;
    ctx.scale(pixels, pixels);
    ctx.translate(-x, -y);
    ctx.lineCap = ctx.lineJoin = "round";
    const path = new Path2D();
    for (const point of line) path.lineTo(...point);
    // without any length nothing would be drawn
    if (line.every(([a, b]) => a === line[0][0] && b === line[0][1])) path.lineTo(line[0][0] + 0.01, line[0][1]);
    for (const [from, colour] of bands) {
      ctx.lineWidth = Math.max(0.01, 2 * radius * (1 - from));
      // what's below goes first, so see-through colours don't add up
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "#000";
      ctx.stroke(path);
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = css(colour);
      ctx.stroke(path);
    }
    const body: Body = { look, canvas, x, y, width: size.width / pixels, height: size.height / pixels };
    // the canvas may be drawn on again for another slider, so its bitmap belongs to this one
    if (stillsOn()) void createImageBitmap(canvas).then((bitmap) => (body.bitmap = bitmap), () => {});
    return body;
  }
}
