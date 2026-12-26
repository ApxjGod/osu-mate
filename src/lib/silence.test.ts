import { expect, it } from "vitest";
import { soundStart } from "./silence";

/** Three seconds of a thousand samples each, silent until some ms. */
const song = (from: number, loud = 0.5): Float32Array => Float32Array.from({ length: 3000 }, (_, i) => (i < from ? 0 : i % 2 ? loud : -loud));

it.each([
  ["begins late", [song(1500)], 1.44],
  ["begins late, on one side first", [song(3000), song(800)], 0.74],
  ["begins at once", [song(0)], 0],
  ["begins almost at once", [song(100)], 0],
  ["is only noise", [song(0, 0.001)], 0],
  ["is silent", [song(3000)], 0],
])("a song that %s", (_, sides, start) => expect(soundStart(sides, 1000)).toBeCloseTo(start));
