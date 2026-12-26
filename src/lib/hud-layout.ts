/* hud-layout.ts: where the parts of the live overlay are (obs/hud.ts shows them, views/hud-editor.ts moves them). All
 * places and sizes are of 1, of the overlay's width and height. A part is held at one of its own points, such as
 * its right edge, so that it stays there when what it shows gets longer. */

/** "words" are as large as they are, times a size; a "line" has a width, an "area" a height too. */
export type HudShape = "words" | "line" | "area";
const SHAPES = {
  bar: "line", title: "words", stars: "words", combo: "words", hp: "line", acc: "words", pp: "words",
  lines: "words", judges: "words", keys: "area", heart: "words", rest: "words", vis: "area",
} as const satisfies Record<string, HudShape>;
export type HudPartId = keyof typeof SHAPES;
export const HUD_PARTS = (Object.keys(SHAPES) as HudPartId[]).map((id) => ({ id, shape: SHAPES[id] as HudShape }));
export const shapeOf = (id: HudPartId): HudShape => SHAPES[id];

/** The point it's held at: its left or top, its middle, its right or bottom. */
export type Pin = 0 | 0.5 | 1;
export interface HudPart {
  on: boolean;
  /** where that point is */
  x: number;
  y: number;
  ax: Pin;
  ay: Pin;
  size: number;
  w: number;
  h: number;
}
export type HudLayout = Record<HudPartId, HudPart>;
export interface HudPrefs {
  layout: HudLayout;
  /** each part of words and numbers on a dark plate, for skins and maps they'd be lost on */
  plates: boolean;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SIZE_MIN = 0.4;
export const SIZE_MAX = 3;
const THINNEST = 0.02;
/** 48 pixels in full HD */
export const MARGIN_X = 48 / 1920;
export const MARGIN_Y = 48 / 1080;

const LEFT = { ax: 0, x: MARGIN_X } as const;
const RIGHT = { ax: 1, x: 1 - MARGIN_X } as const;
/** its top, or its bottom, is there */
const from = (y: number) => ({ ay: 0, y }) as const;
const upTo = (y: number) => ({ ay: 1, y }) as const;
const part = (...given: Partial<HudPart>[]): HudPart => Object.assign({ on: true, x: 0, y: 0, ax: 0, ay: 0, size: 1, w: 0.16, h: 0.12 }, ...given);

/** The middle is free: that's where osu! is played. */
export const DEFAULT_HUD: HudLayout = {
  bar: part({ w: 1 }),
  title: part(LEFT, from(0.03)),
  stars: part(RIGHT, from(0.03)),
  keys: part(LEFT, from(0.3), { w: 0.13, h: 0.27 }),
  judges: part(RIGHT, from(0.38)),
  combo: part(LEFT, upTo(0.69)),
  acc: part(RIGHT, upTo(0.69)),
  hp: part(LEFT, from(0.715), { w: 0.14 }),
  lines: part(LEFT, from(0.745)),
  pp: part(RIGHT, upTo(0.765)),
  heart: part(RIGHT, upTo(0.855)),
  rest: part(LEFT, upTo(0.92)),
  vis: part(upTo(1), { w: 1, h: 0.135 }),
};
export const DEFAULT_HUD_PREFS: HudPrefs = { layout: DEFAULT_HUD, plates: false };

/** What was saved, or any part of it that isn't there or can't be right as it is by default. */
export function hudPrefs(saved: unknown): HudPrefs {
  const child = (of: unknown, name: string): unknown => (of && typeof of === "object" ? (of as Record<string, unknown>)[name] : undefined);
  const number = (value: unknown, least: number, most: number, normal: number): number =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : normal;
  const pin = (value: unknown, normal: Pin): Pin => ([0, 0.5, 1] as const).find((one) => one === value) ?? normal;

  const layout = Object.fromEntries(HUD_PARTS.map(({ id }): [string, HudPart] => {
    const normal = DEFAULT_HUD[id];
    const get = (name: keyof HudPart): unknown => child(child(child(saved, "layout"), id), name);
    const on = get("on");
    return [id, {
      on: typeof on === "boolean" ? on : normal.on,
      x: number(get("x"), 0, 1, normal.x),
      y: number(get("y"), 0, 1, normal.y),
      ax: pin(get("ax"), normal.ax),
      ay: pin(get("ay"), normal.ay),
      size: number(get("size"), SIZE_MIN, SIZE_MAX, normal.size),
      w: number(get("w"), THINNEST, 1, normal.w),
      h: number(get("h"), THINNEST, 1, normal.h),
    }];
  }));
  return { layout: layout as HudLayout, plates: child(saved, "plates") === true };
}

// ── moving them ──

/** Where a part is. `shown`: how large it is on the screen, which counts where nothing's set. */
export function rectOf({ x, y, ax, ay, ...set }: HudPart, shape: HudShape, shown: { w: number; h: number }): Rect {
  const w = shape === "words" ? shown.w : set.w;
  const h = shape === "area" ? set.h : shown.h;
  return { x: x - ax * w, y: y - ay * h, w, h };
}

/** Where to hold something that's there: at the side it's closer to. */
export function pinsFor({ x, y, w, h }: Rect): { ax: Pin; ay: Pin } {
  const third = Math.floor((x + w / 2) * 3);
  return { ax: third < 1 ? 0 : third < 2 ? 0.5 : 1, ay: y + h / 2 < 0.5 ? 0 : 1 };
}

/** The part, moved there. */
export function placeAt(old: HudPart, shape: HudShape, { x, y, w, h }: Rect): HudPart {
  const { ax, ay } = pinsFor({ x, y, w, h });
  return { ...old, ax, ay, x: x + ax * w, y: y + ay * h, ...(shape !== "words" && { w }), ...(shape === "area" && { h }) };
}

/** What was on the left is on the right, and the other way round. */
export const mirrored = (layout: HudLayout): HudLayout =>
  Object.fromEntries(Object.entries(layout).map(([id, part]) => [id, { ...part, x: 1 - part.x, ax: (1 - part.ax) as Pin }])) as HudLayout;

// ── what they stick to ──

export interface Lines {
  x: number[];
  y: number[];
}
/** The beginning, middle and end of something. */
const three = (at: number, size: number): number[] => [at, at + size / 2, at + size];

/** Those of the overlay, with and without its margin, and of the other parts. */
export const guides = (others: readonly Rect[]): Lines => ({
  x: [0, MARGIN_X, 0.5, 1 - MARGIN_X, 1, ...others.flatMap(({ x, w }) => three(x, w))],
  y: [0, MARGIN_Y, 0.5, 1 - MARGIN_Y, 1, ...others.flatMap(({ y, h }) => three(y, h))],
});

/** The line that's closest to one of some points, and how far it is there; null if none is within reach. */
function closest(points: number[], lines: number[], reach: number): { line: number; by: number } | null {
  return points.flatMap((point) => lines.map((line) => ({ line, by: line - point })))
    .filter(({ by }) => Math.abs(by) <= reach)
    .reduce<{ line: number; by: number } | null>((best, one) => (best && Math.abs(best.by) <= Math.abs(one.by) ? best : one), null);
}

export interface Snapped {
  /** how far it's moved */
  dx: number;
  dy: number;
  /** the lines it's at then */
  gx: number | null;
  gy: number | null;
}
export function snapRect({ x, y, w, h }: Rect, lines: Lines, reach: { x: number; y: number }): Snapped {
  const [across, down] = [closest(three(x, w), lines.x, reach.x), closest(three(y, h), lines.y, reach.y)];
  return { dx: across?.by ?? 0, dy: down?.by ?? 0, gx: across?.line ?? null, gy: down?.line ?? null };
}
/** The same for only one edge, while the size is changed. */
export function snapEdge(at: number, lines: number[], reach: number): { at: number; guide: number | null } {
  const line = closest([at], lines, reach)?.line;
  return { at: line ?? at, guide: line ?? null };
}

// ── pulling at them ──

/** What moves with the pointer: all of it, or the sides it's called by: "w" is the left one, "ne" the right and the top. */
export type Grip = "move" | "w" | "e" | "nw" | "ne" | "sw" | "se";
export interface Held {
  part: HudPart;
  shape: HudShape;
  /** where it was, and the pointer, when it was taken hold of */
  rect: Rect;
  from: { x: number; y: number };
  grip: Grip;
  lines: Lines;
}
/** no narrower or lower can one make a part */
const LEAST = { x: 0.04, y: 0.03 };
const within = (value: number, least: number, most: number): number => Math.max(least, Math.min(most, value));

/** The part with the pointer at `to`, and the lines it sticks to (never without a `reach`). `wide`: how much wider
 * than high the overlay is. */
export function pulled({ part, shape, rect, from, grip, lines }: Held, to: { x: number; y: number }, reach: { x: number; y: number } | null, wide = 16 / 9): { part: HudPart; gx: number | null; gy: number | null } {
  const near = reach ?? { x: -1, y: -1 };
  if (grip === "move") {
    const inside = (x: number, y: number): Rect => ({ ...rect, x: within(x, 0, Math.max(0, 1 - rect.w)), y: within(y, 0, Math.max(0, 1 - rect.h)) });
    const free = inside(rect.x + to.x - from.x, rect.y + to.y - from.y);
    const { dx, dy, gx, gy } = snapRect(free, lines, near);
    return { part: placeAt(part, shape, inside(free.x + dx, free.y + dy)), gx, gy };
  }
  const [left, top] = [grip.includes("w"), grip.includes("n")];
  // the corner across from it stays
  const stays = { x: rect.x + (left ? rect.w : 0), y: rect.y + (top ? rect.h : 0) };
  if (shape === "words") {
    const reaches = (x: number, y: number): number => Math.hypot((x - stays.x) * wide, y - stays.y);
    const wanted = part.size * (reaches(to.x, to.y) / reaches(stays.x + rect.w, stays.y + rect.h));
    const size = within(Math.round(wanted * 100) / 100, SIZE_MIN, SIZE_MAX);
    const [w, h] = [rect.w, rect.h].map((side) => (side * size) / part.size);
    return { part: { ...placeAt(part, shape, { x: stays.x - (left ? w : 0), y: stays.y - (top ? h : 0), w, h }), size }, gx: null, gy: null };
  }
  const across = snapEdge(within(to.x, 0, 1), lines.x, near.x);
  const down = shape === "area" ? snapEdge(within(to.y, 0, 1), lines.y, near.y) : null;
  const w = Math.max(LEAST.x, left ? stays.x - across.at : across.at - stays.x);
  const h = down ? Math.max(LEAST.y, top ? stays.y - down.at : down.at - stays.y) : rect.h;
  return { part: placeAt(part, shape, { x: left ? stays.x - w : stays.x, y: down && top ? stays.y - h : stays.y, w, h }), gx: across.guide, gy: down?.guide ?? null };
}
