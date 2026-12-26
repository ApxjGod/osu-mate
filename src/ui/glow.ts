/* glow.ts: light around things. A canvas can blur a shadow, but it does so anew for every one it draws,
 * and on Linux that's slow. So each glow is blurred once on a small canvas of its own and only stretched
 * into place after that; sizes a few percent apart share one. */
import { firstOut } from "./keep";
import { clamp } from "./tween";
import type { Canvas, Colour } from "./paint";
import { still } from "./still";

/** a canvas's shadow reaches this many times its blur */
const REACH = 1.5;
/** how many glows are kept, and how large one gets in pixels */
const KEPT = 300;
const LARGEST = 256;
/** sizes within 4% of each other look alike, and so do 32 shades of a colour */
const ALIKE = Math.log(1.04);
const SHADES = 32;
/** where the thing itself is drawn, so only its shadow is seen */
const AWAY = 100_000;

const step = (size: number): number => (size > 0 ? Math.round(Math.log(size) / ALIKE) : -Infinity);
const sizeOf = (at: number): number => Math.exp(at * ALIKE);

export interface GlowKind {
  /** around a line this wide instead of the whole thing */
  stroke?: number;
  /** only outside of it */
  hollow?: boolean;
}

interface Glow {
  picture: HTMLCanvasElement;
  /** what it's around, in pixels, and how far it goes beyond that */
  width: number;
  height: number;
  margin: number;
}

const glows = new Map<string, Glow>();

/** Canvas pixels for each unit the canvas is drawn in right now. */
export function pixelsPer(ctx: Canvas): number {
  const { a, b } = ctx.getTransform();
  return Math.hypot(a, b) || 1;
}

function make([width, height, round, blur, stroke]: number[], hollow: boolean, colour: string): Glow {
  const margin = blur * REACH + stroke;
  const [across, down] = [width + margin * 2, height + margin * 2];
  // nobody sees that a large blur has fewer pixels
  const scale = Math.min(1, LARGEST / Math.max(across, down));
  const picture = document.createElement("canvas");
  picture.width = Math.max(1, Math.ceil(across * scale));
  picture.height = Math.max(1, Math.ceil(down * scale));
  const ctx = picture.getContext("2d")!;
  ctx.scale(scale, scale);
  const outline = (x: number): void => {
    ctx.beginPath();
    ctx.roundRect(x, margin, width, height, Math.min(round, width / 2, height / 2));
  };
  ctx.save();
  Object.assign(ctx, { shadowColor: colour, shadowBlur: blur * scale, shadowOffsetX: AWAY * scale, lineWidth: stroke });
  outline(margin - AWAY);
  if (stroke) ctx.stroke();
  else ctx.fill();
  ctx.restore();
  if (hollow) {
    ctx.globalCompositeOperation = "destination-out";
    outline(margin);
    ctx.fill();
  }
  return { picture, width, height, margin };
}

/** Light around a rounded box, `blur` wide; draw the box itself after it. */
export function glowBox(ctx: Canvas, x: number, y: number, width: number, height: number, round: number, blur: number, colour: Colour, alpha = 1, { stroke = 0, hollow = false }: GlowKind = {}): void {
  const strength = colour[3] * alpha;
  if (!(strength > 0 && blur > 0 && width > 0 && height > 0)) return;
  const pixels = pixelsPer(ctx);
  const steps = [width, height, round, blur, stroke].map((size) => step(size * pixels));
  const shade = colour.slice(0, 3).map((v) => Math.round((Math.round(clamp(v) * SHADES) / SHADES) * 255));
  const glow = firstOut(glows, `${steps.join()}|${shade.join()}|${hollow}`, KEPT, () => make(steps.map(sizeOf), hollow, `rgb(${shade.join()})`));
  const [across, down] = [width / glow.width, height / glow.height];
  ctx.save();
  ctx.globalAlpha *= strength;
  ctx.drawImage(still(glow.picture), x - glow.margin * across, y - glow.margin * down, width + glow.margin * 2 * across, height + glow.margin * 2 * down);
  ctx.restore();
}

/** Light around a circle. */
export function glowCircle(ctx: Canvas, x: number, y: number, across: number, blur: number, colour: Colour, alpha = 1, kind?: GlowKind): void {
  glowBox(ctx, x - across / 2, y - across / 2, across, across, across / 2, blur, colour, alpha, kind);
}

let board: HTMLCanvasElement | undefined;

/** Light around whatever `draw` fills within a box, for things that never look the same twice: blurred at a
 * quarter of the size, which one can't tell but is a sixteenth of the work. */
export function glowOf(ctx: Canvas, x: number, y: number, width: number, height: number, blur: number, colour: string, draw: (ctx: Canvas) => void): void {
  if (!(blur > 0 && width > 0 && height > 0)) return;
  const pixels = pixelsPer(ctx);
  // the blur itself has to stay some pixels wide
  const scale = pixels * clamp(6 / (blur * pixels), 0.25, 1);
  const margin = blur * REACH;
  const [across, down] = [Math.max(1, Math.ceil((width + margin * 2) * scale)), Math.max(1, Math.ceil((height + margin * 2) * scale))];
  board ??= document.createElement("canvas");
  // one more pixel, as stretching looks a little beyond the edge
  if (board.width <= across) board.width = across + 1;
  if (board.height <= down) board.height = down + 1;
  const small = board.getContext("2d")!;
  small.save();
  small.clearRect(0, 0, across + 1, down + 1);
  small.scale(scale, scale);
  small.translate(margin - x - AWAY, margin - y);
  Object.assign(small, { shadowColor: colour, shadowBlur: blur * scale, shadowOffsetX: AWAY * scale, fillStyle: "#000" });
  draw(small);
  small.restore();
  ctx.drawImage(board, 0, 0, across, down, x - margin, y - margin, across / scale, down / scale);
}
