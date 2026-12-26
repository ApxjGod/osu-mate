import { describe, expect, it } from "vitest";
import { averageIn, dayOf, type HeartTry, hrvCurve, nerveSpots, rmssd, summarize, totals } from "./heart-stats";

type Point = [number, number];
/** Beats whose spacing goes up and down between two values. */
function beats(from: number, to: number, spacing: number, uneven: number, rate = 1): Point[] {
  const all: Point[] = [];
  for (let at = from; at < to;) {
    const ms = all.length % 2 ? spacing : spacing + uneven;
    at += ms * rate;
    all.push([at, ms]);
  }
  return all;
}
/** calm for a minute, then not */
const NERVOUS = [...beats(0, 60_000, 800, 40), ...beats(60_000, 120_000, 500, 6)];

describe("how uneven a heart beats", () => {
  it("is what the spacing changes by", () => {
    const even = beats(0, 30_000, 800, 20);
    expect(rmssd(even)).toBeCloseTo(20);
    // a beat that wasn't heard, and one heard twice
    expect(rmssd([...even, [32_000, 1650], [32_300, 250], ...beats(33_000, 50_000, 800, 20)])).toBeCloseTo(20);
    expect(rmssd(even.slice(0, 12))).toBeNull();
  });
  it("is followed through the song, whatever its speed", () => {
    const curve = new Map(hrvCurve(NERVOUS).map(([at, value]) => [Math.round(at / 2000), value]));
    expect(curve.get(15)).toBeCloseTo(40, 0);
    expect(curve.get(50)).toBeCloseTo(6, 0);
    expect(hrvCurve(beats(0, 90_000, 800, 40, 1.5), 1.5).at(-1)![0]).toBeGreaterThan(87_000);
    expect(hrvCurve([])).toEqual([]);
  });
  it("shows where it got exciting, together with the pulse", () => {
    const curve = hrvCurve(NERVOUS);
    const pulse = Array.from({ length: 120 }, (_, s): Point => [s * 1000, Math.min(120, Math.max(75, 75 + (s - 60) * 4))]);
    const spots = nerveSpots(pulse, curve);
    expect(spots).toHaveLength(1);
    expect(spots[0].a).toBeGreaterThan(59_000);
    expect(spots[0].b).toBeLessThan(90_000);
    expect(spots[0].rise).toBeGreaterThan(10);
    expect(nerveSpots(pulse.map(([at]) => [at, 75]), curve)).toEqual([]);
  });
});

describe("the pulse in a try", () => {
  const pulse: Point[] = [[0, 90], [1000, 100], [2000, 0], [3000, 140], [4000, 150]];
  it("is put together, without readings of nothing", () => {
    expect(summarize(pulse, { a: 2500, b: 5000 })).toEqual({ samples: pulse.filter(([, bpm]) => bpm), avg: 120, max: 150, min: 90, fast: 145, rr: [], hrv: null });
    expect(summarize(pulse, null, beats(0, 30_000, 800, 20))!.hrv).toBe(20);
    expect(summarize(pulse.slice(0, 3))).toBeNull();
  });
  it("is only known between two places with more than one reading there", () => {
    expect(averageIn(pulse, 3000, 4000)).toBe(145);
    expect(averageIn(pulse, 3500, 4500)).toBeNull();
  });
});

describe("the pulse in all tries", () => {
  const evening = (day: number): number => new Date(2026, 4, day, 20).getTime();
  const one = (md5: string, started: number, avg: number, more: Partial<HeartTry> = {}): HeartTry =>
    ({ id: 0, md5, mode: 3, mods: "", started, outcome: "fail", avg, max: avg + 30, min: avg - 30, fast: null, hrv: null, ...more });
  const all = totals([
    one("a", evening(4), 120, { outcome: "pass", fast: 130, hrv: 30 }),
    one("a", evening(3), 130, { hrv: 10 }),
    one("b", evening(3), 110, { fast: 120 }),
  ])!;

  it("is an average, and that of passes and others", () => {
    expect(all).toMatchObject({ tries: 3, avg: 120, fast: 125, hrv: 20, passAvg: 120, restAvg: 120, passHrv: 30, restHrv: 10 });
    expect([all.max, all.min]).toEqual([{ bpm: 160, md5: "a", started: evening(3) }, { bpm: 80, md5: "b", started: evening(3) }]);
  });
  it("is there by days and by maps", () => {
    expect(all.days).toEqual([{ day: "2026-05-03", tries: 2, avg: 120, hrv: 10, max: 160 }, { day: "2026-05-04", tries: 1, avg: 120, hrv: 30, max: 150 }]);
    expect(all.maps.map(({ md5, tries, avg, fast, last }) => [md5, tries, avg, fast, last])).toEqual([["a", 2, 125, 130, evening(4)], ["b", 1, 110, 120, evening(3)]]);
  });
  it("is nothing without any", () => expect(totals([])).toBeNull());
  it("has its day where the player is", () => expect(dayOf(new Date(2026, 0, 5, 23, 59).getTime())).toBe("2026-01-05"));
});
