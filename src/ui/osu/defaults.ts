/* defaults.ts: what osu!lazer's own osu! skins have in common, and legacy skins fall back to (MIT, ppy Pty
 * Ltd). The pictures are lazer's too (osu.Game.Resources) and come with the triangles skin. */
import { MISS, type Result } from "../../lib/replay";
import { preload, type TexRef } from "../../lib/skin/textures";
import { ease, share, tween } from "../tween";
import { type Colour, css, disc, FONT, hex, layer, RED, ring, sprite } from "../paint";
import { RESULT_LOOK } from "../results";
import { FOLLOW_AREA, RADIUS } from "./chart";
import type { ArrowLook, BallLook, CursorLook, Scene, SpinnerLook, TickLook, TrailPart } from "./skin";

export const SIZE = RADIUS * 2;
/** the spinner's side, as high as the field */
export const SPINNER_SIZE = 384;
/** lazer shows its own pictures at half their size */
export const HALF = 0.5;
/** the cursor's size in osu!'s pixels, and the picture its trail is made of */
export const CURSOR = 28;
export const TRAIL = 10 * HALF;

export const DEFAULT_COLOURS: readonly Colour[] = ["#ffc000", "#00ca00", "#127cff", "#f21839"].map((code) => hex(code));

const NAMES = { approach: "approachcircle", disc: "disc", glow: "ring-glow", trail: "cursortrail", edge: "repeat-edge-piece" } as const;
export type Pictures = Record<keyof typeof NAMES, TexRef | null>;

export async function loadPictures(find: (name: string) => TexRef | null): Promise<Pictures> {
  const pictures = Object.fromEntries(Object.entries(NAMES).map(([key, name]) => [key, find(name)])) as Pictures;
  await preload(Object.values(pictures));
  return pictures;
}

// ── circles and sliders ──────────────────────────────────────────────────────

export function defaultApproach({ ctx }: Scene, { approach }: Pictures, colour: Colour): void {
  // the picture has some space around the ring
  const scale = 128 / 118;
  if (!sprite(ctx, approach, 0, 0, { scale: scale * HALF, tint: colour })) ring(ctx, 0, 0, SIZE * scale, 4 * scale, css(colour));
}

export const tickColour = ({ colour, missed }: TickLook): Colour => (missed ? RED : colour);

/** how long an arrow takes from beat to beat, and how much of that it grows and shrinks, ms */
const BEAT = 300;
const GROWS = 35;
const SHRINKS = 250;
export const inBeat = (ms: number): number => ((ms % BEAT) + BEAT) % BEAT;

/** Something that goes from `rest` to `most` and back with every beat. */
export function beat(ms: number, rest: number, most: number): number {
  const at = inBeat(ms);
  return at < GROWS ? tween(at, rest, most, GROWS, ease.out) : tween(at - GROWS, most, rest, SHRINKS, ease.out);
}

export const arrowScale = ({ beating, hit, leaves }: ArrowLook): number => (hit === undefined ? beat(beating, 1, 1.3) : tween(hit, 1, 1.5, leaves, ease.out));

/** The circle around a followed ball: how large and how visible it is. */
export function followCircle({ followed, left, tick, broken, ended }: BallLook): { scale: number; alpha: number } {
  if (followed === undefined) return { scale: 1, alpha: 0 };
  // it grows for as long as it's followed
  const time = followed - (left ?? 0);
  let scale = tween(time, 1, FOLLOW_AREA, 300, ease.outQuint);
  let alpha = tween(time, 0, 1, 300, ease.outQuint);
  if (left !== undefined) {
    scale = tween(left, scale, 1, 150, ease.outQuint);
    alpha *= tween(left, 1, 0, 150, ease.outQuint);
  } else if (tick !== undefined && tick <= followed && ended < 0 && scale >= FOLLOW_AREA * 0.98) {
    const most = FOLLOW_AREA * 1.08;
    scale = tick < 40 ? tween(tick, FOLLOW_AREA, most, 40, ease.outQuint) : tween(tick - 40, most, FOLLOW_AREA, 200, ease.outQuint);
  }
  if (broken !== undefined) {
    scale = tween(broken, scale, 4, 100);
    alpha *= 1 - share(broken, 100);
  }
  if (ended >= 0) {
    scale = tween(ended, scale, 1, 300, ease.outQuint);
    alpha *= tween(ended, 1, 0, 150, ease.outQuint);
  }
  return { scale, alpha };
}

// ── spinners ─────────────────────────────────────────────────────────────────

/** How large a spinner's disc and its middle are, and how far the disc drifts on its own, in degrees. */
export function spinnerMotion({ start, end, preempt }: SpinnerLook, t: number, middle: number): { disc: number; middle: number; drift: number } {
  const half = preempt / 2;
  const grow = (seen: number, whole: number): number => (t < start ? tween(t - start + half, 0, seen, preempt / 4, ease.outQuint) : tween(t - start, seen, whole, half, ease.outQuint));
  const drift = tween(t - start + half, 0, (25 * (end - start)) / 2000, preempt + end - start);
  return { disc: grow(0.2, 1), middle: grow(0.3, middle), drift: drift + tween(t - end, 0, 180, 320) };
}

// ── results ──────────────────────────────────────────────────────────────────

const COLOURS = Object.values(RESULT_LOOK).map(({ colour }) => hex(colour));
export const resultColour = (result: Result): Colour => COLOURS[result];

/** Its name, with some space between the letters. */
export function resultName({ ctx }: Scene, result: Result, weight: number, spread: number): void {
  ctx.font = `${weight} 20px ${FONT}`;
  ctx.letterSpacing = `${spread}px`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = css(COLOURS[result]);
  // the last letter has space after it too
  ctx.fillText(RESULT_LOOK[result].name.toUpperCase(), spread / 2, 0);
}

/** A miss comes down on its place, then falls and tips over. */
export function falling({ ctx }: Scene, since: number, draw: () => void): void {
  layer(ctx, { y: tween(since, 0, 100, 800, ease.inQuint), turn: (tween(since, 0, 40, 800, ease.inQuint) * Math.PI) / 180, scale: tween(since, 1.6, 1, 100, ease.in) }, draw);
}

export const isMiss = (result: Result): boolean => result === MISS;

// ── the cursor ───────────────────────────────────────────────────────────────

/** It's larger while a button is down. */
export function cursorScale({ pressed, released }: CursorLook): number {
  if (pressed !== undefined) return tween(pressed, 1, 1.2, 400, ease.outElasticHalf);
  return released === undefined ? 1 : tween(released, 1.2, 1, 400, ease.out);
}

/** What the cursor leaves behind; `sharp`: how much sooner than evenly it's gone. */
export function drawTrail({ ctx }: Scene, parts: readonly TrailPart[], picture: TexRef | null, size: number, sharp: number, add = true): void {
  layer(ctx, { add }, () => {
    const all = ctx.globalAlpha;
    for (const { x, y, life } of parts) {
      const alpha = life ** sharp;
      if (alpha <= 0.003) continue;
      ctx.globalAlpha = all * alpha;
      if (!sprite(ctx, picture, x, y, { max: [size, size] })) disc(ctx, x, y, size, "#fff");
    }
  });
}
