/* paint.ts: what the skins of all four rulesets draw with. Colours go by osu!lazer's
 * and osu!framework's formulas (MIT, ppy Pty Ltd), so things look here as they do there. */
import { tex, type TexRef } from "../lib/skin/textures";
import { firstOut } from "./keep";
import { clamp } from "./tween";
import { still } from "./still";

export type Canvas = CanvasRenderingContext2D;
export type Fill = string | CanvasGradient;

// ── colours ──────────────────────────────────────────────────────────────────

/** Red, green, blue and how opaque it is, each from 0 to 1. */
export type Colour = [red: number, green: number, blue: number, alpha: number];

export const WHITE: Colour = [1, 1, 1, 1];
export const BLACK: Colour = [0, 0, 0, 1];
export const RED: Colour = [1, 0, 0, 1];

/** From how one writes it in CSS: "#8b7cff". */
export function hex(code: string, alpha = 1): Colour {
  const at = (from: number): number => Number.parseInt(code.slice(from, from + 2), 16) / 255;
  return [at(1), at(3), at(5), alpha];
}
/** From a skin.ini's 0 to 255. */
export const fromBytes = ([r, g, b, a = 255]: readonly number[]): Colour => [r / 255, g / 255, b / 255, a / 255];
/** `by` times as bright, up to white in each channel. */
export const times = ([r, g, b, a]: Colour, by: number): Colour => [Math.min(1, r * by), Math.min(1, g * by), Math.min(1, b * by), a];
export const lighten = (colour: Colour, by: number): Colour => times(colour, 1 + by);
export const darken = (colour: Colour, by: number): Colour => times(colour, 1 / (1 + by));
export const withAlpha = ([r, g, b]: Colour, alpha: number): Colour => [r, g, b, alpha];
/** On the way from one colour to another. */
export const blend = (from: Colour, to: Colour, share: number): Colour => from.map((v, i) => v + (to[i] - v) * share) as Colour;

export function css([r, g, b, a]: Colour, alpha = 1): string {
  const channels = [r, g, b].map((v) => Math.round(v * 255));
  return `rgba(${channels.join(",")},${clamp(a * alpha)})`;
}

// ── layers ───────────────────────────────────────────────────────────────────

export interface Place {
  x?: number;
  y?: number;
  /** radians */
  turn?: number;
  scale?: number;
  /** wider or narrower than it's high */
  wide?: number;
  alpha?: number;
  /** adds its light to what's below */
  add?: boolean;
}

/** Moves the canvas there, for everything until it's restored. */
export function go(ctx: Canvas, { x = 0, y = 0, turn = 0, scale = 1, wide = 1, alpha = 1, add = false }: Place): void {
  if (x || y) ctx.translate(x, y);
  if (turn) ctx.rotate(turn);
  if (scale !== 1 || wide !== 1) ctx.scale(scale * wide, scale);
  if (alpha !== 1) ctx.globalAlpha *= alpha;
  if (add) ctx.globalCompositeOperation = "lighter";
}

/** Draws something there and leaves the canvas as it was. Nothing if one couldn't see it. */
export function layer(ctx: Canvas, place: Place, draw: () => void): void {
  if ((place.alpha ?? 1) <= 0) return;
  ctx.save();
  go(ctx, place);
  draw();
  ctx.restore();
}

// ── shapes ───────────────────────────────────────────────────────────────────

export function disc(ctx: Canvas, x: number, y: number, across: number, fill: Fill): void {
  if (across <= 0) return;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, across / 2, 0, Math.PI * 2);
  ctx.fill();
}

/** A circle's border, which lies inside of it. */
export function ring(ctx: Canvas, x: number, y: number, across: number, thick: number, stroke: Fill): void {
  const width = Math.min(thick, across / 2);
  if (width <= 0) return;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, (across - width) / 2, 0, Math.PI * 2);
  ctx.stroke();
}

/** A part of a circle's border with round ends, clockwise from the top; `turn` in degrees. */
export function arc(ctx: Canvas, radius: number, part: number, turn: number, thick: number, stroke: string): void {
  if (part <= 0) return;
  const from = (turn / 180 - 0.5) * Math.PI;
  ctx.strokeStyle = stroke;
  ctx.lineCap = "round";
  ctx.lineWidth = radius * thick;
  ctx.beginPath();
  ctx.arc(0, 0, radius * (1 - thick / 2), from, from + part * 2 * Math.PI);
  ctx.stroke();
}

/** The outline of a rounded box around the middle. */
export function box(ctx: Canvas, width: number, height: number, round: number): void {
  ctx.beginPath();
  ctx.roundRect(width / -2, height / -2, width, height, Math.min(round, width / 2, height / 2));
}

/** From one colour at the top to another at the bottom, over a height around `y`. */
export function downwards(ctx: Canvas, y: number, height: number, top: Colour, bottom: Colour): CanvasGradient {
  const fill = ctx.createLinearGradient(0, y - height / 2, 0, y + height / 2);
  fill.addColorStop(0, css(top));
  fill.addColorStop(1, css(bottom));
  return fill;
}

export const FONT = `"Instrument Sans", system-ui, sans-serif`;

/** Text around a point, in the app's font: osu!lazer's own aren't free. `spread`: px between letters. */
export function text(ctx: Canvas, words: string, x: number, y: number, size: number, weight: number, fill: string, spread = 0): void {
  ctx.font = `${weight} ${size}px ${FONT}`;
  if (spread) ctx.letterSpacing = `${spread}px`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = fill;
  ctx.fillText(words, x, y);
}

/** FontAwesome 5's solid arrows (CC BY 4.0), which osu!lazer uses too. */
export interface Glyph {
  path: Path2D;
  width: number;
  height: number;
}
const glyph = (width: number, outline: string): Glyph => ({ path: new Path2D(outline), width, height: 512 });
export const ARROW = {
  one: glyph(256, "M224.3 273l-136 136c-9.4 9.4-24.6 9.4-33.9 0l-22.6-22.6c-9.4-9.4-9.4-24.6 0-33.9l96.4-96.4-96.4-96.4c-9.4-9.4-9.4-24.6 0-33.9L54.3 103c9.4-9.4 24.6-9.4 33.9 0l136 136c9.5 9.4 9.5 24.6.1 34z"),
  two: glyph(448, "M224.3 273l-136 136c-9.4 9.4-24.6 9.4-33.9 0l-22.6-22.6c-9.4-9.4-9.4-24.6 0-33.9l96.4-96.4-96.4-96.4c-9.4-9.4-9.4-24.6 0-33.9L54.3 103c9.4-9.4 24.6-9.4 33.9 0l136 136c9.5 9.4 9.5 24.6.1 34zm192-34l-136-136c-9.4-9.4-24.6-9.4-33.9 0l-22.6 22.6c-9.4 9.4-9.4 24.6 0 33.9l96.4 96.4-96.4 96.4c-9.4 9.4-9.4 24.6 0 33.9l22.6 22.6c9.4 9.4 24.6 9.4 33.9 0l136-136c9.4-9.2 9.4-24.4 0-33.8z"),
  wide: glyph(320, "M285.476 272.971L91.132 467.314c-9.373 9.373-24.569 9.373-33.941 0l-22.667-22.667c-9.357-9.357-9.375-24.522-.04-33.901L188.505 256 34.484 101.255c-9.335-9.379-9.317-24.544.04-33.901l22.667-22.667c9.373-9.373 24.569-9.373 33.941 0L285.475 239.03c9.373 9.372 9.373 24.568.001 33.941z"),
};

/** A glyph around a point; `size`: of its longer side. */
export function drawGlyph(ctx: Canvas, { path, width, height }: Glyph, size: number, fill: Fill, x = 0, stretch: [number, number] = [1, 1]): void {
  const scale = size / Math.max(width, height);
  ctx.save();
  ctx.translate(x, 0);
  ctx.scale(scale * stretch[0], scale * stretch[1]);
  ctx.translate(width / -2, height / -2);
  ctx.fillStyle = fill;
  ctx.fill(path);
  ctx.restore();
}

// ── pictures ─────────────────────────────────────────────────────────────────

const coloured = new Map<string, HTMLCanvasElement>();
const COLOURED = 400;

/** A picture times a colour, which is how skins get their combo colours; made once a colour. */
export function tinted(picture: HTMLImageElement, name: string, colour: Colour): CanvasImageSource {
  const rgb = colour.slice(0, 3);
  if (rgb.every((v) => v >= 1)) return picture;
  return still(firstOut(coloured, `${name}|${rgb.map((v) => v.toFixed(3)).join()}`, COLOURED, () => tint(picture, withAlpha(colour, 1))));
}

function tint(picture: HTMLImageElement, colour: Colour): HTMLCanvasElement {
  const { naturalWidth: width, naturalHeight: height } = picture;
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(picture, 0, 0);
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = css(colour);
  ctx.fillRect(0, 0, width, height);
  // the colour is on the empty parts now too
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(picture, 0, 0);
  return canvas;
}

export interface SpriteLook {
  scale?: number;
  tint?: Colour;
  /** it's made smaller to fit into this, before `scale` */
  max?: [width: number, height: number];
  /** what of it is at the point, from its top left to its bottom right */
  origin?: number;
}

/** A skin's picture at a point. False if the skin has none. */
export function sprite(ctx: Canvas, ref: TexRef | null | undefined, x = 0, y = 0, { scale = 1, tint, max, origin = 0.5 }: SpriteLook = {}): boolean {
  const picture = tex(ref);
  if (!picture) return false;
  const fit = max ? Math.min(1, max[0] / picture.w, max[1] / picture.h) : 1;
  const [width, height] = [picture.w * fit * scale, picture.h * fit * scale];
  ctx.drawImage(tint ? tinted(picture.img, ref!.url, tint) : picture.img, x - width * origin, y - height * origin, width, height);
  return true;
}

/** How large a skin's picture is drawn; none without one. */
export function sizeOf(ref: TexRef | null | undefined): [width: number, height: number] | null {
  const picture = tex(ref);
  return picture && [picture.w, picture.h];
}

/** A picture made to fill a place, whatever its shape. */
export function stretch(ctx: Canvas, picture: TexRef | null | undefined, x: number, y: number, width: number, height: number, tint?: Colour): void {
  const size = sizeOf(picture);
  if (!size) return;
  const scale = height / size[1];
  layer(ctx, { x, y, wide: width / (size[0] * scale) }, () => sprite(ctx, picture, 0, 0, { origin: 0, scale, tint }));
}
