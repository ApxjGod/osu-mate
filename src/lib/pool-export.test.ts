import { describe, expect, it, vi } from "vitest";
import type { ExportRow } from "./pool-export";

// only what makes the rows needs the pools
vi.mock("./pools", () => ({}));
const { fileName, toCsv, toTsv } = await import("./pool-export");

const empty: ExportRow = { slot: "LN1", kind: "LN", mods: "", artist: "", title: "", version: "", creator: "", inLibrary: false, note: "" };
const row: ExportRow = { ...empty, slot: "RC1", kind: "RC", beatmapId: 12, artist: "Artist", title: 'The "Song", again', version: "Hard", creator: "me", stars: 4.57, bpm: 180, length: 125, maxPp: 312 };

describe("a pool as a file", () => {
  it("opens in Excel", () => {
    const text = toCsv([row, empty, { ...row, artist: "=1+1", note: "two\nlines" }]);
    const [head, first, second, third] = text.split("\r\n");
    expect(head).toMatch(/^\ufeffSlot,Mods,Artist,Title/);
    expect(first).toBe('RC1,,Artist,"The ""Song"", again",Hard,me,4.57,180,2:05,312,12,https://osu.ppy.sh/b/12,');
    expect(second).toBe(`LN1${",".repeat(12)}`);
    // what looks like a formula isn't one
    expect(third).toContain(",'=1+1,");
    expect(third).toMatch(/"two\nlines"$/);
  });
  it("can be pasted into a sheet", () => {
    const [head, first, ...more] = toTsv([{ ...row, mods: "DT", note: "a\tb\nc" }]).split("\n").map((line) => line.split("\t"));
    expect([head.length, first.length, more.length]).toEqual([13, 13, 0]);
    expect([first[0], first[1], first[12]]).toEqual(["RC1", "DT", "a b c"]);
  });
  it.each([["Cup · Finals", "csv", "Cup - Finals.csv"], ['a/b:c*?"<>|d', "json", "abcd.json"], [" ", "png", "pool.png"]])("called %s has a name that can be saved", (name, ending, file) => {
    expect(fileName(name, ending)).toBe(file);
  });
});
