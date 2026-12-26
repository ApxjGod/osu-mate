import { expect, it } from "vitest";
import { type Roll, type Swell, TaikoChart } from "./chart";

const chart = new TaikoChart({
  beats: [],
  kiai: [],
  taiko: {
    // a strong rim note, a roll with two ticks, a swell of two hits: time, kind, end, flags, tick or hits
    objects: [1000, 1, 1000, 1, 0, 1500, 2, 1600, 0, 0, 2000, 3, 2500, 2, 2],
    ticks: [1500, 1600],
    scroll: [0, 1, 1800, 2],
    bars: [1000, 1],
    presses: [1000, 12, 0, 1500, 1, 1, 1600, 2, 1, 2000, 1, 2, 2100, 4, 2],
  },
} as never);

it("reads the objects", () => {
  expect(chart.objects).toMatchObject([
    { kind: "note", rim: true, strong: true, kiai: false, pace: 1 },
    { kind: "roll", ticks: [{ time: 1500 }, { time: 1600 }] },
    { kind: "swell", needed: 2, kiai: true, pace: 2 },
  ]);
  expect(chart.longest).toBe(500);
});

it("lets autoplay hit everything on time", () => {
  expect(chart.objects[0]).toMatchObject({ hitAt: 1000, bothAt: 1000, missedAt: Infinity });
  expect((chart.objects[1] as Roll).ticks.map(({ hitAt }) => hitAt)).toEqual([1500, 1600]);
  expect(chart.objects[2] as Swell).toMatchObject({ presses: [2000, 2100], overAt: 2100, cleared: true });
  expect([...chart.presses.leftRim]).toEqual([1000, 2100]);
  expect(chart.combo.at(3000)).toBe(1);
  expect([...chart.cheers]).toEqual([2100]);
});
