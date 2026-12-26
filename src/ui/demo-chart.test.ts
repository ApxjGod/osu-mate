import { expect, it } from "vitest";
import { ManiaChart } from "./mania/chart";
import { CATCH, demoChart, MANIA, TAIKO } from "./demo-chart";

it("makes notes for the rulesets on the beat", () => {
  const [taiko, fruits] = [TAIKO, CATCH].map((mode) => demoChart(mode, [100, 400, 4], 9000));
  expect(taiko.taiko!.objects.length % 5).toBe(0);
  expect(fruits.catch!.objects.length / 6).toBe(fruits.catch!.frames.length / 3);
  expect([taiko.keys, fruits.keys]).toEqual([0, 0]);
  const { notes } = demoChart(MANIA, [100, 400, 4], 9000, 7);
  expect(notes[0]).toBe(100);
  expect(notes.filter((_, i) => i % 3 === 0).every((time) => (time - 100) % 200 === 0)).toBe(true);
  expect(Math.max(...notes.filter((_, i) => i % 3 === 1))).toBeLessThan(7);
});

it("never has two notes in a column at once", () => {
  const { notes } = new ManiaChart(demoChart(MANIA, [0, 380, 4, 5000, 300, 4], 20_000, 4));
  for (let column = 0; column < 4; column++) {
    const own = notes.filter((note) => note.column === column);
    own.forEach((note, i) => i && expect(note.time).toBeGreaterThan(own[i - 1].end));
  }
});

it("copes with broken beats", () => {
  expect(demoChart(MANIA, [], 5000).notes.length).toBeGreaterThan(0);
  expect(demoChart(MANIA, [0, 0, 4, 10, NaN, 4], 5000).notes.length).toBeGreaterThan(0);
});
