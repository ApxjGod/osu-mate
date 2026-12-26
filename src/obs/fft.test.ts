import { expect, it } from "vitest";
import { Fourier } from "./fft";

const SIZE = 2048;
function spectrum(song: Float32Array, end: number, size = SIZE): Float32Array {
  const out = new Float32Array(size / 2);
  new Fourier(size).decibels(song, end, out);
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
it("is what the sum in the books says", () => {
  const size = 32;
  const song = Float32Array.from({ length: size }, (_, i) => Math.sin(i * i) + 0.3 * Math.cos(i));
  const all = spectrum(song, size, size);
  for (let k = 0; k < size / 2; k++) {
    let [re, im] = [0, 0];
    for (let i = 0; i < size; i++) {
      const turn = (2 * Math.PI * i) / size;
      const sample = song[i] * (0.42 - 0.5 * Math.cos(turn) + 0.08 * Math.cos(2 * turn));
      re += sample * Math.cos(turn * k);
      im -= sample * Math.sin(turn * k);
    }
    expect(all[k]).toBeCloseTo(20 * Math.log10(Math.hypot(re, im) / size), 2);
  }
});
