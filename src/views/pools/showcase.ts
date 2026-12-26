/* showcase.ts: a pool as a picture to post. It's always dark, whatever the app looks like. Only the library's pictures
 * can be in it: a canvas with one of osu!'s can't be saved. */
import { thumbUrl } from "../../lib/api";
import { bpm, date, duration, fixed, num, srColor, srInk } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { ExportRow } from "../../lib/pool-export";
import { kindInfo, modText, type Pool, type PoolKind, poolRuleset, poolSlot, slotChart } from "../../lib/pools";
import { FONT } from "../../ui/paint";
import { codesOf } from "./fit";
import { starSpan } from "./words";

const WIDTH = 1200;
/** pixels for each of them */
const SHARP = 2;
const EDGE = 48;
const GAP = 12;
const CARD = { width: (WIDTH - 2 * EDGE - GAP) / 2, height: 92, round: 16 };
const HEAD = 196;
const KIND = 48;
const FOOT = 40;
/** ms a picture may take */
const PATIENCE = 8000;
const PAPER = "#101014";
const white = (alpha: number): string => `rgba(255, 255, 255, ${alpha})`;

type Canvas = CanvasRenderingContext2D;
interface Words {
  size: number;
  weight?: number;
  fill?: string;
  align?: CanvasTextAlign;
  /** it's cut to this */
  room?: number;
}
/** Writes something and says how wide it is. `y` is the middle of the line. */
function write(ctx: Canvas, words: string, x: number, y: number, { size, weight = 500, fill = white(0.55), align = "left", room = Infinity }: Words): number {
  Object.assign(ctx, { font: `${weight} ${size}px ${FONT}`, fillStyle: fill, textAlign: align, textBaseline: "middle" });
  let text = words;
  for (const signs = [...words]; signs.length && ctx.measureText(text).width > room;) {
    signs.pop();
    text = `${signs.join("").trimEnd()}…`;
  }
  ctx.fillText(text, x, y);
  return ctx.measureText(text).width;
}
function slab(ctx: Canvas, x: number, y: number, width: number, height: number, round: number, fill: string | CanvasGradient): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, round);
  ctx.fill();
}
/** Something short on a pill; says how wide that is. `x` is its right end if `right`. */
function pill(ctx: Canvas, words: string, x: number, y: number, fill: string, ink: string, right = false): number {
  ctx.font = `700 13px ${FONT}`;
  const width = Math.max(40, ctx.measureText(words).width + 20);
  const left = right ? x - width : x;
  slab(ctx, left, y - 12, width, 24, 12, fill);
  write(ctx, words, left + width / 2, y + 1, { size: 13, weight: 700, fill: ink, align: "center" });
  return width;
}

function picture(address: string): Promise<HTMLImageElement | null> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = address;
  const late = new Promise<null>((resolve) => setTimeout(resolve, PATIENCE, null));
  return Promise.race([image.decode().then(() => image, () => null), late]);
}

export async function drawShowcase(pool: Pool, rows: ExportRow[]): Promise<HTMLCanvasElement> {
  const kinds = pool.categories;
  const tall = (kind: PoolKind): number => KIND + Math.ceil(kind.count / 2) * (CARD.height + GAP) + 16;
  const height = HEAD + kinds.reduce((sum, kind) => sum + tall(kind), 0) + FOOT;
  const canvas = Object.assign(document.createElement("canvas"), { width: WIDTH * SHARP, height: height * SHARP });
  const ctx = canvas.getContext("2d")!;
  const [pictures] = await Promise.all([
    Promise.all(rows.map(({ slot }) => {
      const own = slotChart(poolSlot(pool, slot))?.bg;
      return own ? picture(thumbUrl(own, 640)) : null;
    })),
    document.fonts.ready,
  ]);
  ctx.scale(SHARP, SHARP);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, WIDTH, height);
  drawHead(ctx, pool, rows);

  let y = HEAD;
  for (const kind of kinds) {
    drawKind(ctx, kind, rows, y);
    codesOf(kind).forEach((code, i) => {
      const at = rows.findIndex(({ slot }) => slot === code);
      const x = EDGE + (i % 2) * (CARD.width + GAP);
      drawCard(ctx, rows[at], pictures[at], kindInfo(kind.code).color, x, y + KIND + Math.floor(i / 2) * (CARD.height + GAP));
    });
    y += tall(kind);
  }
  write(ctx, date(Date.now()), EDGE, height - FOOT, { size: 12, fill: white(0.35) });
  write(ctx, "osu!mate", WIDTH - EDGE, height - FOOT, { size: 13, weight: 700, fill: white(0.45), align: "right" });
  return canvas;
}

const starsOf = (rows: ExportRow[]): number[] => rows.flatMap(({ stars }) => stars ?? []);

/** The name on the left, and how hard the slots are on the right. */
function drawHead(ctx: Canvas, pool: Pool, rows: ExportRow[]): void {
  const glow = ctx.createLinearGradient(0, 0, WIDTH, HEAD);
  pool.categories.forEach(({ code }, i, { length }) => glow.addColorStop(length > 1 ? i / (length - 1) : 0, `${kindInfo(code).color}30`));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, HEAD - 24);
  const fade = ctx.createLinearGradient(0, 0, 0, HEAD - 24);
  fade.addColorStop(0, `${PAPER}00`);
  fade.addColorStop(1, PAPER);
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, WIDTH, HEAD - 24);

  const chart = { x: WIDTH / 2 + 40, y: 44, width: WIDTH / 2 - 40 - EDGE, height: 84 };
  const seconds = rows.reduce((sum, { length = 0 }) => sum + length, 0);
  const filled = rows.filter(({ title }) => title).length;
  const room = chart.x - EDGE - 30;
  write(ctx, pool.name, EDGE, 74, { size: 36, weight: 750, fill: "#fff", room });
  write(ctx, [poolRuleset(pool), t("{n} of {total} slots", { n: num(filled), total: num(rows.length) })].join("  ·  "), EDGE, 112, { size: 15, room });
  write(ctx, [starSpan(starsOf(rows)), seconds ? t("{time} altogether", { time: duration(seconds * 1000) }) : ""].filter(Boolean).join("  ·  "), EDGE, 136, { size: 15, room });

  const heights = barHeights(rows.map(({ stars }) => stars));
  const step = chart.width / rows.length;
  rows.forEach(({ slot, kind }, i) => {
    const { color } = kindInfo(kind);
    const high = Math.max(3, heights[i] * chart.height);
    slab(ctx, chart.x + i * step + 2, chart.y + chart.height - high, step - 4, high, Math.min(5, high / 2), heights[i] ? color : `${color}55`);
    write(ctx, slot, chart.x + (i + 0.5) * step, chart.y + chart.height + 14, { size: 10, weight: 600, align: "center", room: step });
  });
}

/** How high the bars of some stars are, 0 to 1. They don't begin at zero: it's the differences that matter. */
export function barHeights(stars: readonly (number | null | undefined)[]): number[] {
  const known = stars.filter((value) => value != null);
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const ground = Math.max(0, low - Math.max(0.6, (high - low) / 3));
  return stars.map((value) => (value == null ? 0 : (value - ground) / (high - ground || 1)));
}

function drawKind(ctx: Canvas, { code, mods }: PoolKind, rows: ExportRow[], y: number): void {
  const { name, color } = kindInfo(code);
  const middle = y + KIND / 2;
  let x = EDGE + pill(ctx, code, EDGE, middle, `${color}2b`, color) + 12;
  x += write(ctx, name, x, middle, { size: 17, weight: 700, fill: "#fff" }) + 12;
  if (mods.length) write(ctx, modText(mods), x, middle, { size: 14, weight: 600 });
  write(ctx, starSpan(starsOf(rows.filter(({ kind }) => kind === code))), WIDTH - EDGE, middle, { size: 14, align: "right" });
}

function drawCard(ctx: Canvas, row: ExportRow, image: HTMLImageElement | null, color: string, x: number, y: number): void {
  const { width, height, round } = CARD;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, round);
  ctx.clip();
  ctx.fillStyle = "#1a1a20";
  ctx.fillRect(x, y, width, height);
  if (image) {
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const [wide, high] = [image.naturalWidth * scale, image.naturalHeight * scale];
    ctx.drawImage(image, x + (width - wide) / 2, y + (height - high) / 2, wide, high);
    const shade = ctx.createLinearGradient(x, 0, x + width, 0);
    shade.addColorStop(0, "rgba(12, 12, 16, .9)");
    shade.addColorStop(0.65, "rgba(12, 12, 16, .74)");
    shade.addColorStop(1, "rgba(12, 12, 16, .45)");
    ctx.fillStyle = shade;
    ctx.fillRect(x, y, width, height);
  }
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 5, height);
  ctx.restore();

  write(ctx, row.slot, x + 24, y + height / 2, { size: 18, weight: 750, fill: color });
  const left = x + 78;
  if (!row.title) return void write(ctx, t("empty"), left, y + height / 2, { size: 14, fill: white(0.35) });
  const right = x + width - 18;
  const room = right - left - 84;
  const { stars, maxPp, length, mods } = row;
  write(ctx, row.title, left, y + 25, { size: 17, weight: 700, fill: "#fff", room });
  write(ctx, `${row.artist} · ${row.version} · ${row.creator}`, left, y + 48, { size: 13, fill: white(0.75), room });
  write(ctx, [length && duration(length * 1000), row.bpm && `${bpm(row.bpm)} BPM`, mods].filter(Boolean).join(" · "), left, y + 69, { size: 12, fill: white(0.6), room });
  if (stars !== undefined) pill(ctx, fixed(stars, 2), right, y + 30, srColor(stars), srInk(stars), true);
  if (maxPp !== undefined) write(ctx, `${num(maxPp)}pp`, right - 4, y + 64, { size: 14, weight: 700, fill: white(0.9), align: "right" });
}

export function pngOf(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture is empty."))), "image/png"));
}
