/* skin.ts: what an osu!mania skin has to draw, and what they share. The playfield says what's there and
 * when, and moves the canvas: 0, 0 is the middle of the stage at the line where notes are hit, or the middle
 * of a note's lower edge. The canvas always looks as if notes fell; if they rise, all of it is upside down,
 * and `upright` turns back what shouldn't be. */
import type { Result } from "../../lib/replay";
import { type Canvas, type Colour, css, type Fill, layer } from "../paint";
import { ease, tween } from "../tween";
import type { ManiaChart } from "./chart";

/** osu!lazer's stage is this high, and everything else is measured by that */
export const STAGE_HEIGHT = 768;
/** where the line is in skins that don't say */
export const HIT_LINE = 110;

export interface Column {
  /** its middle, from the stage's */
  x: number;
  width: number;
}

export interface Stage {
  columns: readonly Column[];
  width: number;
  /** how far up the line is */
  hit: number;
  /** what's left empty above and below */
  margin: number;
}

/** lazer's own skins leave this much on both sides of a column */
const SPACE = 1;

/** Columns next to each other, with something between each two. */
export function layOut(widths: readonly number[], gaps = widths.slice(1).map(() => SPACE * 2), side = SPACE): Pick<Stage, "columns" | "width"> {
  const width = [...widths, ...gaps].reduce((sum, v) => sum + v, side * 2);
  let left = width / -2 + side;
  const columns = widths.map((own, i) => {
    const column = { x: left + own / 2, width: own };
    left += own + (gaps[i] ?? 0);
    return column;
  });
  return { columns, width };
}

/** The one in the middle of an odd number of keys. */
export const isMiddle = (column: number, keys: number): boolean => column * 2 === keys - 1;

export interface Scene {
  ctx: Canvas;
  /** song time, ms */
  t: number;
  /** how many of the song's ms pass in one */
  rate: number;
  chart: ManiaChart;
  stage: Stage;
  /** notes rise */
  up: boolean;
  /** the canvas's edges, seen from the line; the top is less than 0 */
  top: number;
  bottom: number;
}

export interface NoteLook {
  column: number;
  width: number;
  /** since it came into sight, ms */
  seen: number;
}

export interface HoldLook extends NoteLook {
  /** since its start, ms; less than 0 before that */
  since: number;
  time: number;
  held: boolean;
  /** where its start and its end are above the head; the start is below it while it's held */
  from: number;
  to: number;
}

export interface Verdict {
  result: Result;
  /** ms since it */
  since: number;
  /** for what's left to chance */
  seed: number;
}

export interface Burst {
  column: number;
  width: number;
  since: number;
  seed: number;
}

/** The light of a hold that's held, or was until just now. */
export interface HoldLight {
  column: number;
  since: number;
  /** ms since it was let go, and how long it was held till then */
  over?: number;
  lasted: number;
}

export interface ManiaSkin {
  readonly stage: Stage;
  /** what's behind the bar lines, and what's between them and the notes */
  back(scene: Scene): void;
  target?(scene: Scene): void;
  bar(scene: Scene, major: boolean): void;
  note(scene: Scene, look: NoteLook): void;
  hold(scene: Scene, look: HoldLook): void;
  /** above the notes: the keys, mostly */
  front(scene: Scene): void;
  verdict?(scene: Scene, verdict: Verdict): void;
  burst(scene: Scene, burst: Burst): void;
  holdLight?(scene: Scene, light: HoldLight): void;
}

/** Draws something in each column. */
export function eachColumn({ ctx, stage }: Scene, draw: (column: number, width: number) => void): void {
  for (const [i, { x, width }] of stage.columns.entries()) layer(ctx, { x }, () => draw(i, width));
}

/** Around `y`, the same way up whichever way the notes go. */
export function upright({ ctx, up }: Scene, y: number, draw: () => void): void {
  const flip = up ? -1 : 1;
  layer(ctx, { y, scale: flip, wide: flip }, draw);
}

// ── shapes ───────────────────────────────────────────────────────────────────

/** Fills a column from one height to another. */
export function slab(ctx: Canvas, width: number, from: number, to: number, fill: Fill): void {
  ctx.fillStyle = fill;
  ctx.fillRect(width / -2, from, width, to - from);
}

/** The same, but only the outline, with round corners. */
export function rounded(ctx: Canvas, width: number, from: number, to: number, round: number): void {
  ctx.beginPath();
  ctx.roundRect(width / -2, from, width, to - from, Math.max(0, Math.min(round, width / 2, (to - from) / 2)));
}

/** From one colour at a height to another at another. */
export function between(ctx: Canvas, from: number, to: number, first: Colour, last: Colour): CanvasGradient {
  const fill = ctx.createLinearGradient(0, from, 0, to);
  fill.addColorStop(0, css(first));
  fill.addColorStop(1, css(last));
  return fill;
}

/** Draws only what's between two heights. */
export function within(ctx: Canvas, width: number, from: number, to: number, draw: () => void): void {
  layer(ctx, {}, () => {
    ctx.beginPath();
    ctx.rect(width / -2, from, width, Math.max(0, to - from));
    ctx.clip();
    draw();
  });
}

// ── moves ────────────────────────────────────────────────────────────────────

const LIGHT = { comes: 50, settles: 250, goes: 250, held: 0.5 };

/** How bright a column is: it flashes when its key is pressed, stays half lit and goes out after it. */
export function columnLight({ chart, t, rate }: Scene, column: number): number {
  const { down, pressed, released } = chart.key(column, t);
  const on = (ms: number, before: number): number =>
    ms < LIGHT.comes ? tween(ms, before, 1, LIGHT.comes, ease.outQuint) : tween(ms - LIGHT.comes, 1, LIGHT.held, LIGHT.settles, ease.outQuint);
  const off = (ms: number, before: number): number => tween(ms, before, 0, LIGHT.goes, ease.outQuint);
  if (down) return on((t - pressed) / rate, off((pressed - released) / rate, LIGHT.held));
  return off((t - released) / rate, on((released - pressed) / rate, 0));
}
