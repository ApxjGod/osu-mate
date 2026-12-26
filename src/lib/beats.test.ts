import { describe, expect, it } from "vitest";
import { barStart, bpmAt, nearestBeat, nextBeat } from "./beats";

describe("a song's beats", () => {
  // 120 BPM in bars of four from 1000, then 200 BPM in bars of three from 9200
  const points = [1000, 500, 4, 9200, 300, 3];

  it("know which one is next, and where bars begin", () => {
    expect(nextBeat(points, 1000)).toEqual({ time: 1000, first: true });
    expect(nextBeat(points, 1001)).toEqual({ time: 1500, first: false });
    expect(nextBeat(points, 2600)).toEqual({ time: 3000, first: true });
  });
  it("go on before the first timing point", () => expect(nextBeat(points, 400)).toEqual({ time: 500, first: false }));
  it("begin a new bar with a new tempo", () => expect(nextBeat(points, 9100)).toEqual({ time: 9200, first: true }));
  it("find the nearest one and the bar it's in", () => {
    expect(nearestBeat(points, 2230)).toBe(2000);
    expect(nearestBeat(points, 9360)).toBe(9500);
    expect(barStart(points, 4900)).toBe(3000);
  });
  it("say how fast it is", () => {
    expect(bpmAt(points, 0)).toBe(120);
    expect(bpmAt(points, 20000)).toBe(200);
  });
  it("do without a tempo", () => {
    expect(nextBeat([], 100)).toBeNull();
    expect(nearestBeat([], 123)).toBe(123);
    expect(barStart([], 123)).toBe(123);
    expect(bpmAt([], 0)).toBe(0);
  });
});
