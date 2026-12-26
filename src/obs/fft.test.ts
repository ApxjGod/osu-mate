import { expect, it } from "vitest";
import { spectrumDb } from "./fft";

const SIZE = 2048;
function spectrum(song: Float32Array, middle: number): Float32Array {
  const out = new Float32Array(SIZE / 2);
  spectrumDb(song, middle, SIZE, out, new Float32Array(SIZE), new Float32Array(SIZE));
  return out;
}

it("a tone is where it belongs, as loud as a browser says", () => {
  const all = spectrum(Float32Array.from({ length: 40_000 }, (_, i) => Math.sin((2 * Math.PI * 93 * i) / SIZE)), 20_000);
  expect(all.indexOf(Math.max(...all))).toBe(93);
  expect(all[93]).toBeCloseTo(-13.5, 0);
  expect(all[133]).toBeLessThan(-90);
});
it("nothing is heard before and after the song", () => {
  const song = new Float32Array(10_000).fill(0.5);
  for (const at of [0, 30_000]) expect(Math.max(...spectrum(song, at))).toBe(-200);
});
