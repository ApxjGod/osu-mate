/* triangles.ts: osu!lazer's triangles skin on the osu!catch playfield; other skins get from it what they
 * don't have. Its sizes, colours and timing are lazer's (MIT, ppy Pty Ltd). */
import { preload, type TexRef } from "../../lib/skin/textures";
import { firstOut } from "../keep";
import { DEFAULT_COLOURS } from "../osu/defaults";
import { blend, box, type Canvas, type Colour, css, darken, disc, layer, RED, ring, sizeOf, sprite, WHITE, withAlpha } from "../paint";
import { still } from "../still";
import { ease, share, tween } from "../tween";
import { CATCHER, luckOf, type Mood, PLATE, RADIUS } from "./chart";
import type { BurstLook, CatcherLook, CatchSkin, PieceLook, Scene } from "./skin";

const SIZE = RADIUS * 2;
const BORDER = 6.6;

/** The catcher's own pictures. */
export type CatcherPictures = Record<Mood, TexRef | null>;

export async function loadCatcher(find: (name: string) => TexRef | null): Promise<CatcherPictures> {
  const pictures = { idle: find("fruit-catcher-idle"), fail: find("fruit-catcher-fail"), kiai: find("fruit-catcher-kiai") };
  await preload(Object.values(pictures));
  return pictures;
}

// ── fruits ───────────────────────────────────────────────────────────────────

/** Fruits are made of round white dots that glow. */
interface Dot {
  x: number;
  y: number;
  width: number;
  height: number;
}
const round = (x: number, y: number, size: number): Dot => ({ x, y, width: size, height: size });

/** a dot's size when there are three around the middle, and how far away they are */
const DOT = 17.6;
const AWAY = 0.15 * SIZE;
/** four are a little smaller and further apart */
const SMALLER = 0.925;

/** Dots around the middle at these angles, and a small one as the stem. */
function fruit(stem: number, angles: readonly number[]): Dot[] {
  const by = angles.length > 3 ? SMALLER : 1;
  const around = angles.map((angle) => {
    const turn = (angle * Math.PI) / 180;
    return round((Math.sin(turn) * AWAY) / by, (Math.cos(turn) * AWAY) / by, DOT * by);
  });
  return [round(0, -stem * SIZE, DOT / 2), ...around];
}
/** pear, grapes, pineapple, raspberry */
const FRUITS = [fruit(0.33, [60, 180, 300]), fruit(0.25, [0, 120, 240]), fruit(0.3, [45, 135, 225, 315]), fruit(0.34, [0, 90, 180, 270])];
const BANANA: Dot[] = [round(0, -0.3 * SIZE, DOT / 2), { x: 0, y: 0.05 * SIZE, width: DOT * SMALLER * 0.8, height: DOT * SMALLER * 2.5 }];
const DROPLET = [round(0, 0, DOT)];

/** each set of dots is drawn once a colour, on a square this large with so many pixels a unit */
const SHEET = 96;
const PIXELS = 3;
const KEPT = 200;
const sheets = new Map<string, HTMLCanvasElement>();

function makeSheet(dots: readonly Dot[], colour: Colour): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SHEET * PIXELS;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(PIXELS, PIXELS);
  ctx.translate(SHEET / 2, SHEET / 2);
  ctx.fillStyle = "#000";
  for (const { x, y, width, height } of dots) {
    // the dot itself is far outside, only its shadow is here
    layer(ctx, { x: x - SHEET * 10, y }, () => {
      Object.assign(ctx, { shadowColor: css(darken(colour, 0.2), 0.75), shadowBlur: (width / 2) * PIXELS, shadowOffsetX: SHEET * 10 * PIXELS });
      box(ctx, width, height, width / 2);
      ctx.fill();
    });
  }
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = "rgba(255,255,255,.9)";
  for (const { x, y, width, height } of dots) {
    layer(ctx, { x, y }, () => {
      box(ctx, width, height, width / 2);
      ctx.fill();
    });
  }
  return canvas;
}

function drawDots(ctx: Canvas, name: string, dots: readonly Dot[], colour: Colour, scale = 1): void {
  const sheet = firstOut(sheets, `${name}|${css(colour)}`, KEPT, () => makeSheet(dots, colour));
  layer(ctx, { scale, add: true }, () => ctx.drawImage(still(sheet), -SHEET / 2, -SHEET / 2, SHEET, SHEET));
}

/** Something that has to be hyperdashed from. */
function drawHyper(ctx: Canvas, size: number, thick: number): void {
  layer(ctx, { add: true }, () => disc(ctx, 0, 0, size - thick * 2, css(RED, 0.3)));
  ring(ctx, 0, 0, size, thick, css(RED));
}

export function drawPiece({ ctx }: Scene, { kind, shape, colour, border, hyper }: PieceLook): void {
  if (kind === "droplet" || kind === "tiny") {
    drawDots(ctx, "droplet", DROPLET, colour, RADIUS / 2 / DOT);
    if (hyper) drawHyper(ctx, RADIUS, 6);
    return;
  }
  if (kind === "banana") drawDots(ctx, "banana", BANANA, colour);
  else drawDots(ctx, `fruit${shape}`, FRUITS[shape], colour);
  layer(ctx, { alpha: border }, () => ring(ctx, 0, 0, SIZE, BORDER, "#fff"));
  if (hyper && kind === "fruit") drawHyper(ctx, SIZE, BORDER * 2);
}

// ── the catcher ──────────────────────────────────────────────────────────────

export function drawCatcher({ ctx }: Scene, pictures: CatcherPictures, { mood, colour }: CatcherLook): void {
  const picture = pictures[mood] ?? pictures.idle;
  const size = sizeOf(picture);
  if (size) {
    const scale = CATCHER / Math.max(...size);
    sprite(ctx, picture, 0, (size[1] * scale) / 2 - 16, { scale, tint: colour });
    return;
  }
  // just a plate
  box(ctx, CATCHER * PLATE, 8, 4);
  ctx.fillStyle = css(colour);
  ctx.fill();
}

/** A soft light around a point. */
function drawLight(ctx: Canvas, width: number, height: number, colour: Colour): void {
  layer(ctx, { scale: height, wide: width / height }, () => {
    const fill = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [at, alpha] of [[0, 1], [0.4, 0.45], [1, 0]]) fill.addColorStop(at, css(colour, alpha));
    disc(ctx, 0, 0, 2, fill);
  });
}

export function drawBurst({ ctx }: Scene, { x, scale, since, colour, seed }: BurstLook): void {
  const alpha = since < 50 ? since / 50 : 1 - ease.out(share(since - 50, 400));
  const shade = (white: number, strength: number): Colour => withAlpha(blend(colour, WHITE, white), strength);
  layer(ctx, { x, scale, alpha }, () => {
    ctx.translate(0, -10);
    drawLight(ctx, tween(since, 8, 40, 400, ease.outQuint) + 120, 128, shade(0.1, 0.3 * (1 - since / 800)));
    drawLight(ctx, 40, 40, shade(0.6, 1));
    // two tall ones that lean to a side
    for (const series of [4, 5]) layer(ctx, { turn: ((luckOf(seed, series) - 0.5) * Math.PI) / 6 }, () => drawLight(ctx, 24.1, 124, shade(0.4, 0.8)));
  });
}

export class TrianglesSkin implements CatchSkin {
  readonly colours = DEFAULT_COLOURS;
  readonly hyper = RED;
  readonly hyperStart = RED;
  readonly piece = drawPiece;
  readonly burst = drawBurst;

  constructor(private readonly pictures: CatcherPictures) {}

  catcher(scene: Scene, look: CatcherLook): void {
    drawCatcher(scene, this.pictures, look);
  }
}
