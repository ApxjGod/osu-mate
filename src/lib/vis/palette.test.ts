import { describe, expect, it } from "vitest";
import { hexRgb, paletteOf, rgbToHsl } from "./palette";

type Color = [number, number, number];
/** A picture with so many dots of each colour. */
const picture = (...parts: [number, Color][]): number[] => parts.flatMap(([dots, color]) => Array.from({ length: dots }, () => [...color, 255]).flat());

describe("a picture's colours", () => {
  it("are the strongest one and another, both light enough", () => {
    const { a, b } = paletteOf(picture([800, [12, 14, 40]], [300, [240, 120, 30]], [196, [30, 190, 180]]));
    const [orange, teal] = [rgbToHsl(a), rgbToHsl(b)];
    expect([orange[0] > 15 && orange[0] < 40, teal[0] > 160 && teal[0] < 190]).toEqual([true, true]);
    expect(Math.min(orange[2], teal[2])).toBeGreaterThanOrEqual(0.6);
  });
  it("are two even if it has only one, and always the same", () => {
    const red = picture([600, [200, 40, 60]], [300, [90, 15, 25]]);
    const { a, b } = paletteOf(red);
    const apart = Math.abs(rgbToHsl(a)[0] - rgbToHsl(b)[0]);
    expect(Math.min(apart, 360 - apart)).toBeGreaterThan(30);
    expect(paletteOf(red)).toEqual({ a, b });
  });
});

it("colours are read long and short", () => expect(["#8b7cff", " #fff"].map(hexRgb)).toEqual([[139, 124, 255], [255, 255, 255]]));
