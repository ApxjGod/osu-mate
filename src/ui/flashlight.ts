/* flashlight.ts: the combo at any time, and the Flashlight mod, whose light gets smaller as that goes up.
 * Sizes, speeds and the light's soft edge are osu!lazer's (MIT, ppy Pty Ltd). */
import { firstAfter } from "../lib/sorted";
import type { ChartData } from "../lib/types";
import { clamp } from "./tween";

/** The combo over a play. */
export class Combo {
  readonly times: Float64Array;
  /** what it was after each of them */
  private readonly counts: Uint32Array;

  /** `events`: when it goes up (1), stays (0) or breaks (-1) */
  constructor(events: readonly (readonly [time: number, change: number])[]) {
    const sorted = [...events].sort(([a], [b]) => a - b);
    let count = 0;
    this.times = Float64Array.from(sorted, ([time]) => time);
    this.counts = Uint32Array.from(sorted, ([, change]) => (count = change < 0 ? 0 : count + change));
  }

  /** One that only goes up, as autoplay's does. */
  static perfect(times: readonly number[]): Combo {
    return new Combo(times.map((time) => [time, 1]));
  }

  at(t: number): number {
    return this.counts[firstAfter(this.times, t) - 1] ?? 0;
  }
}

type Span = [from: number, to: number];

/** breaks shorter than this don't count, ms; the light starts to get smaller half of it before one ends */
const SHORTEST_BREAK = 650;
const EARLY = SHORTEST_BREAK / 2;
/** this long before the first object the play begins */
const LEAD_IN = 2000;

/** When nothing is played: before the first object, in breaks and after the last one. */
export function breakPeriods({ breaks }: Pick<ChartData, "breaks">, { times }: Combo): Span[] {
  const inside: Span[] = [];
  for (let i = 0; i + 1 < breaks.length; i += 2) if (breaks[i + 1] - breaks[i] >= SHORTEST_BREAK) inside.push([breaks[i], breaks[i + 1] - EARLY]);
  return [[-Infinity, (times[0] ?? 0) - LEAD_IN], ...inside, [times[times.length - 1] ?? 0, Infinity]];
}

export const inPeriod = (spans: readonly Span[], t: number): boolean => spans.some(([from, to]) => from <= t && t < to);

export interface FlashlightSpec {
  /** how far the light reaches at first */
  size: number;
  /** and how many times that in breaks */
  breakScale: number;
  /** how much of it is left at a combo; always all of it if there's none */
  comboScale?: (combo: number) => number;
  /** how many of its sizes it changes by in a ms; without one, every change takes as long */
  speed?: number;
}

/** what a change takes without a speed, ms */
const CHANGE = 800;
/** the combos it gets smaller at */
const SMALLER = [100, 200];
export const comboScale = (combo: number): number => 1 - 0.1875 * SMALLER.filter((at) => combo >= at).length;

/** How large the light is over a play: always on its way to the size it should have. */
export class FlashlightSize {
  private readonly moves: { at: number; from: number; to: number; takes: number }[];

  constructor({ size, breakScale, comboScale: scale, speed }: FlashlightSpec, combo: Combo, breaks: readonly Span[]) {
    const large = breaks.map(([from, to]): Span => [from, to + EARLY]);
    const wanted = (t: number): number => size * (inPeriod(large, t) ? breakScale : (scale?.(combo.at(t)) ?? 1));
    const smaller = scale ? SMALLER.map((count) => combo.times[count - 1] ?? Infinity) : [];
    this.moves = [{ at: -Infinity, from: size * breakScale, to: size * breakScale, takes: 0 }];
    for (const at of [...large.flat(), ...smaller].filter(Number.isFinite).sort((a, b) => a - b)) {
      const to = wanted(at);
      if (to === this.moves[this.moves.length - 1].to) continue;
      const from = this.at(at);
      this.moves.push({ at, from, to, takes: speed ? Math.abs(to - from) / size / speed : CHANGE });
    }
  }

  at(t: number): number {
    const { at, from, to, takes } = this.moves.findLast((move) => move.at <= t) ?? this.moves[0];
    return t < at + takes ? from + ((to - from) * (t - at)) / takes : to;
  }
}

// ── drawing it ───────────────────────────────────────────────────────────────

/** how finely the soft edge is drawn */
const EDGE = 12;
const soft = (x: number): number => x * x * (3 - 2 * x);
const shade = (dark: number): string => `rgba(0,0,0,${clamp(dark).toFixed(4)})`;

function cover(ctx: CanvasRenderingContext2D, width: number, height: number, fill: CanvasGradient): void {
  ctx.save();
  ctx.resetTransform();
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

/** Black all over a canvas but for a circle of light; `soften`: how many radii out it's all black. `dim`: how
 * dark the light itself is. In the canvas's own pixels. */
export function drawCircleLight(ctx: CanvasRenderingContext2D, width: number, height: number, x: number, y: number, radius: number, soften: number, dim = 0): void {
  const end = Math.max(1, radius * soften);
  const lit = clamp(radius / end);
  const fill = ctx.createRadialGradient(x, y, 0, x, y, end);
  fill.addColorStop(0, shade(dim));
  for (let i = 0; i <= EDGE; i++) fill.addColorStop(lit + ((1 - lit) * i) / EDGE, shade(dim + (1 - dim) * soft(i / EDGE)));
  cover(ctx, width, height, fill);
}

/** The same with a band of light across, `half` as high as it is each way from `y`. */
export function drawBandLight(ctx: CanvasRenderingContext2D, width: number, height: number, y: number, half: number, soften: number): void {
  const end = Math.max(1, half * soften);
  const lit = half / end;
  const fill = ctx.createLinearGradient(0, y - end, 0, y + end);
  for (let i = 0; i <= EDGE; i++) {
    const away = (lit + ((1 - lit) * i) / EDGE) / 2;
    for (const at of [0.5 - away, 0.5 + away]) fill.addColorStop(at, shade(soft(i / EDGE)));
  }
  cover(ctx, width, height, fill);
}
