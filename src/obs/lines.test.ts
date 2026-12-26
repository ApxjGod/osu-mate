import { describe, expect, it } from "vitest";
import type { ObsTries } from "../lib/obs-parts";
import { type EndInput, endWords, newBest } from "./lines";

const tries: ObsTries = { md5: "m", count: 6, passes: 0, fails: 5, left: 1, ends: [0.3], furthest: 0.6, spot: { a: 40_000, b: 48_000, stops: 4 }, sincePass: 6, best: null };
const best = { accuracy: 0.95, rank: "A", pp: 196.4, score: 800 };
const words = (more: Partial<EndInput>) => endWords({ tries, best: null, at: 20_000, kind: "pass", score: 900, pp: 210, ...more });

describe("after a try", () => {
  it("it says if they always end there", () => {
    expect(words({ kind: "fail", at: 41_000 })).toEqual({ left: { text: "Ended here 5 times now", icon: "flag", tone: "danger" }, right: null });
    expect(words({ kind: "fail" })).toEqual({ left: null, right: null });
  });
  it("it says if it's the first pass", () => {
    expect([words({}), words({ tries: null })].map(({ left }) => left?.text)).toEqual(["First pass after 7 tries", "First pass"]);
  });
  it("it says what's the best now", () => {
    const again = { ...tries, passes: 2 };
    expect(words({ tries: again, best })).toEqual({ left: null, right: { text: "New best, +14 pp", icon: "star", tone: "accent" } });
    expect(words({ tries: again, best: { ...best, pp: null } }).right?.text).toBe("New best");
    expect(words({ tries: again, best: { ...best, accuracy: 0.991, pp: 230 } }).right).toMatchObject({ text: "Your best stays 99.10%", tone: "plain" });
  });
});

it("the best has the most pp, or the highest score", () => {
  const than = (pp: number | null, score: number) => newBest({ score: 9, pp }, { ...best, pp: 200, score });
  expect([than(210, 99), than(200.2, 5), than(200.2, 99), than(null, 10), than(null, 5)]).toEqual([true, true, false, false, true]);
});
