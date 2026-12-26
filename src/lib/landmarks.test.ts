import { expect, test } from "vitest";
import { landmarks } from "./landmarks";
import type { SetSort } from "./search";
import type { MapRow, SetRow, Snapshot } from "./types";

const snapOf = (rows: Partial<SetRow & MapRow>[]): Snapshot => ({
  source: "lazer", collections: [], mania: {},
  sets: rows.map((r, i) => ({ title: "", artist: "", creator: "", status: 1, ...r, id: String(i), maps: [i] }) as SetRow),
  maps: rows.map((r, i) => ({ sr: 0, bpm: 0, length: 0, ...r, set: i }) as MapRow),
});
const marks = (rows: Partial<SetRow & MapRow>[], by: SetSort, most?: number) =>
  landmarks(snapOf(rows), rows.map((_, set) => ({ set, maps: [set] })), by, false, most).map((m) => `${m.short}@${m.at}`).join(" ");

test("letters, with accents and everything else together", () => {
  expect(marks(["!?", "夜", "10", "Air", "Élan", "echo", "Zoo"].map((title) => ({ title })), "title")).toBe("#@0 0@2 A@3 E@4 Z@6");
});

test("numbers in steps", () => {
  expect(marks([1.2, 1.9, 4, 4.99, 5].map((sr) => ({ sr })), "sr")).toBe("1@0 4@2 5@4");
  expect(marks([119, 120, 139, 200].map((bpm) => ({ bpm })), "bpm")).toBe("100@0 120@1 200@3");
  expect(marks([59_000, 61_000, 300_000].map((length) => ({ length })), "length")).toBe("0m@0 1m@1 5m@2");
  expect(marks([{}, { peak: 3 }, { peak: 12 }], "peak")).toBe("–@0 0@1 10@2");
});

test("months, or years when there are too many", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ added: new Date(2020, i, 15).getTime() }));
  expect(marks(rows.slice(0, 3), "added")).toBe("Jan@0 Feb@1 Mar@2");
  expect(marks(rows.slice(10, 14), "added")).toBe("Nov@0 Dec@1 ’21@2 Feb@3");
  expect(marks([{}, ...rows], "added")).toBe("–@0 2020@1 2021@13 2022@25");
  expect(marks([{}, ...rows], "added", 2).split(" ")).toHaveLength(2);
});
