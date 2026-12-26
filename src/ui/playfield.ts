/* playfield.ts: what the four playfields and the graphs beside them share. */
import type { ChartData } from "../lib/types";
import { pixelRatio } from "./render-scale";

export interface Sheet {
  ctx: CanvasRenderingContext2D;
  /** in CSS pixels, which is also what's drawn in */
  w: number;
  h: number;
  /** canvas pixels for each of them */
  ratio: number;
}

/** An empty canvas with as many pixels as it's shown with. Null while it isn't shown. */
export function fitCanvas(canvas: HTMLCanvasElement): Sheet | null {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return null;
  const ratio = pixelRatio();
  const size = { width: Math.round(w * ratio), height: Math.round(h * ratio) };
  if (canvas.width !== size.width || canvas.height !== size.height) Object.assign(canvas, size);
  const ctx = canvas.getContext("2d")!;
  ctx.resetTransform();
  ctx.clearRect(0, 0, size.width, size.height);
  ctx.scale(ratio, ratio);
  return { ctx, w, h, ratio };
}

// ── colours ──────────────────────────────────────────────────────────────────

/** A lane's colour: neutral, accent, or the one in the middle. */
export type Tone = "n" | "a" | "c";

/** They take turns from both sides to the middle, as in most osu!mania skins. */
export function laneTone(lane: number, keys: number): Tone {
  const fromSide = Math.min(lane, keys - 1 - lane);
  if (lane * 2 === keys - 1) return "c";
  return fromSide % 2 ? "a" : "n";
}

/** how often the page is asked for its colours, ms */
const ASK = 400;

/** The page's accent colours, which follow the cover. */
export class AccentColors {
  accent = "#8b7cff";
  ink = "#c9c1ff";
  private asked = -Infinity;

  update(): this {
    if (performance.now() - this.asked < ASK) return this;
    this.asked = performance.now();
    const page = getComputedStyle(document.documentElement);
    this.accent = page.getPropertyValue("--accent").trim() || this.accent;
    this.ink = page.getPropertyValue("--accent-ink").trim() || this.ink;
    return this;
  }

  tone(tone: Tone): string {
    return { n: "#e9e9ee", a: this.accent, c: this.ink }[tone];
  }
}

// ── the graph below a playfield ──────────────────────────────────────────────

/** How many notes come in each second, over `total` ms of the song; breaks and kiai are marked. */
export function drawDensity(canvas: HTMLCanvasElement, { analysis, breaks, kiai }: ChartData, total: number, colors: AccentColors): void {
  const sheet = fitCanvas(canvas);
  if (!sheet) return;
  const { ctx, w, h } = sheet;
  const { accent } = colors.update();
  const mark = (spans: readonly number[], fill: string, alpha: number): void => {
    ctx.fillStyle = fill;
    ctx.globalAlpha = alpha;
    for (let i = 0; i + 1 < spans.length; i += 2) ctx.fillRect((spans[i] / total) * w, 0, ((spans[i + 1] - spans[i]) / total) * w, h);
  };
  mark(breaks, "#fff", 0.035);
  mark(kiai, accent, 0.12);

  const most = analysis.density.reduce((max, notes) => Math.max(max, notes), 1);
  const second = (1000 / total) * w;
  const width = Math.max(1, second > 4 ? second - 1 : second);
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  for (const [i, notes] of analysis.density.entries()) {
    if (!notes) continue;
    const height = Math.max(2, (notes / most) * (h - 6));
    ctx.roundRect(((analysis.start + i * 1000) / total) * w, h - height, width, height, [Math.min(2, width / 2), Math.min(2, width / 2), 0, 0]);
  }
  ctx.fill();
  ctx.globalAlpha = 1;
}
