import { describe, expect, it } from "vitest";
import { DEFAULT_HUD, guides, HUD_PARTS, hudPrefs, type Grip, type HudShape, MARGIN_X, mirrored, pinsFor, placeAt, pulled, type Rect, rectOf, SIZE_MAX, SIZE_MIN, snapEdge, snapRect } from "./hud-layout";

const rect = (x: number, y: number, w = 0.1, h = 0.05): Rect => ({ x, y, w, h });
const near = (one: Rect, other: Rect): void => (["x", "y", "w", "h"] as const).forEach((side) => expect(one[side]).toBeCloseTo(other[side]));

describe("what was saved", () => {
  it("stays as it is", () => {
    const own = { ...DEFAULT_HUD, pp: { on: false, x: 0.2, y: 0.3, ax: 0.5, ay: 1, size: 2, w: 0.5, h: 0.5 } };
    expect(hudPrefs({ layout: own }).layout).toEqual(own);
  });
  it("is made right where it isn't", () => {
    const { layout } = hudPrefs({ layout: { pp: { x: 4, y: -1, size: 99, ax: 0.3, on: "yes" }, acc: { size: 0, w: NaN }, combo: "no" } });
    expect(layout.pp).toEqual({ ...DEFAULT_HUD.pp, x: 1, y: 0, size: SIZE_MAX });
    expect(layout.acc).toEqual({ ...DEFAULT_HUD.acc, size: SIZE_MIN });
    expect(layout.combo).toEqual(DEFAULT_HUD.combo);
  });
  it("can be nothing", () => {
    expect([{ plates: true }, { plates: 1 }, {}].map((saved) => hudPrefs(saved).plates)).toEqual([true, false, false]);
    for (const nothing of [null, 5, {}, { layout: [] }]) expect(hudPrefs(nothing).layout).toEqual(DEFAULT_HUD);
  });
});

describe("a part", () => {
  it("is as large as what it shows, or as it was made", () => {
    const held = { ...DEFAULT_HUD.pp, x: 0.9, y: 0.8, ax: 1, ay: 1, w: 0.5, h: 0.4 } as const;
    near(rectOf(held, "words", { w: 0.1, h: 0.05 }), rect(0.8, 0.75));
    near(rectOf(held, "line", { w: 0.1, h: 0.05 }), rect(0.4, 0.75, 0.5));
    near(rectOf(held, "area", { w: 0.1, h: 0.05 }), rect(0.4, 0.4, 0.5, 0.4));
  });
  it("is held at the closest side", () => {
    expect([rect(0.02, 0.7), rect(0.85, 0.02), rect(0.45, 0.4)].map(pinsFor)).toEqual([{ ax: 0, ay: 1 }, { ax: 1, ay: 0 }, { ax: 0.5, ay: 0 }]);
  });
  it("is where it was put, wherever it's held", () => {
    for (const { id, shape } of HUD_PARTS) for (const place of [rect(0, 0.9), rect(0.4, 0.1), rect(0.8, 0.5)]) near(rectOf(placeAt(DEFAULT_HUD[id], shape, place), shape, place), place);
  });
});

describe("a part that's moved", () => {
  const lines = guides([rect(0.7, 0.3, 0.2, 0.1)]);
  const reach = { x: 0.01, y: 0.01 };
  it("sticks to the margin and to others", () => {
    const { dx, dy, gx, gy } = snapRect(rect(MARGIN_X + 0.006, 0.396), lines, reach);
    [dx, dy, gx!, gy!].forEach((value, i) => expect(value).toBeCloseTo([-0.006, 0.004, MARGIN_X, 0.4][i]));
    expect(snapRect(rect(0.448, 0.2), lines, reach).gx).toBe(0.5);
  });
  it("doesn't if it's too far", () => expect(snapRect(rect(0.2, 0.2), lines, reach)).toEqual({ dx: 0, dy: 0, gx: null, gy: null }));
  it("can stick with one edge", () => expect([0.995, 0.6].map((at) => snapEdge(at, lines.x, 0.01))).toEqual([{ at: 1, guide: 1 }, { at: 0.6, guide: null }]));
});

describe("a part that's pulled at", () => {
  const part = { ...DEFAULT_HUD.pp, size: 1 };
  const place = rect(0.4, 0.4, 0.2, 0.1);
  const pull = (shape: HudShape, grip: Grip, to: [number, number], from: [number, number] = [0.5, 0.45], reach: { x: number; y: number } | null = null) => {
    const done = pulled({ part: placeAt(part, shape, place), shape, rect: place, from: { x: from[0], y: from[1] }, grip, lines: guides([]) }, { x: to[0], y: to[1] }, reach);
    const { size } = done.part;
    return { ...done, size, rect: rectOf(done.part, shape, { w: place.w * size, h: place.h * size }) };
  };
  it("goes along, but not out", () => {
    near(pull("words", "move", [0.6, 0.5]).rect, rect(0.5, 0.45, 0.2, 0.1));
    near(pull("words", "move", [2, -1]).rect, rect(0.8, 0, 0.2, 0.1));
  });
  it("sticks to the middle, unless it's not to", () => {
    const reach = { x: 0.01, y: 0.01 };
    const stuck = pull("words", "move", [0.505, 0.7], undefined, reach);
    near(stuck.rect, rect(0.4, 0.65, 0.2, 0.1));
    expect(stuck.gx).toBe(0.5);
    expect(pull("words", "move", [0.505, 0.7]).gx).toBeNull();
  });
  it("grows from the corner across", () => {
    const twice = pull("words", "nw", [0.2, 0.3]);
    expect(twice.size).toBeCloseTo(2);
    near(twice.rect, rect(0.2, 0.3, 0.4, 0.2));
    expect(pull("words", "se", [5, 5]).size).toBe(SIZE_MAX);
  });
  it("gets as wide, or as high, as it's pulled", () => {
    near(pull("line", "w", [0.1, 0.9]).rect, rect(0.1, 0.4, 0.5, 0.1));
    near(pull("area", "ne", [0.9, 0.1]).rect, rect(0.4, 0.1, 0.5, 0.4));
    expect(pull("line", "e", [0.1, 0.4]).rect.w).toBeGreaterThan(0);
  });
});

it("turned around twice, everything's where it was", () => {
  expect(mirrored(DEFAULT_HUD).title).toMatchObject({ x: 1 - MARGIN_X, ax: 1 });
  expect(mirrored(mirrored(DEFAULT_HUD)).title.x).toBeCloseTo(MARGIN_X);
});
