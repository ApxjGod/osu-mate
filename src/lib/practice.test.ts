import { describe, expect, it } from "vitest";
import { hardest, notesIn } from "./practice";
import type { ChartData, PatternName } from "./types";

/** A chart with this many notes each second, on a beat a second. */
function chart(density: number[], windows?: (PatternName | null)[]): ChartData {
  const notes = density.flatMap((count, second) => Array.from({ length: count }, (_, i) => [second * 1000 + (i * 1000) / count, 0, 0]).flat());
  return { notes, beats: [0, 1000, 4], analysis: { start: 0, end: density.length * 1000, density, windows } } as unknown as ChartData;
}

const quiet = Array<number>(20).fill(1);
const busy = Array<number>(16).fill(9);

describe("the hardest part", () => {
  it("is where the most notes are, from the start of a bar", () => {
    const part = hardest(chart([...quiet, ...busy, ...quiet]));
    expect(part).toEqual({ a: 20000, b: 36000 });
    expect(notesIn(chart([...quiet, ...busy, ...quiet]), part)).toBe(16 * 9);
  });
  it("is where a pattern is, if one is asked for", () => {
    const windows = [...Array<PatternName>(16).fill("jacks"), ...Array<null>(4).fill(null), ...Array<PatternName>(16).fill("stream")];
    const both = chart([...Array<number>(16).fill(5), 1, 1, 1, 1, ...busy], windows);
    expect(hardest(both).a).toBe(20000);
    expect(hardest(both, "jacks").a).toBe(0);
  });
  it("is all of a short chart", () => expect(hardest(chart([3, 4, 5]))).toEqual({ a: 0, b: 3000 }));
});
