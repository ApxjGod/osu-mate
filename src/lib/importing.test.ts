import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportProgress, ImportSummary } from "./types";

const none: ImportSummary = { imported: 0, skipped: 0, failed: 0, cancelled: 0, stopped: null };
const runs: { links: string[]; tell: (p: Partial<ImportProgress>) => void; end: (s?: Partial<ImportSummary>) => void; fail: () => void }[] = [];
let tell: (p: ImportProgress) => void = () => {};
vi.mock("./api", () => ({
  api: {
    importBeatmaps: (links: string[]) => new Promise((end, fail) => runs.push({
      links,
      tell: (p) => tell({ index: 0, stage: "ready", set: null, title: null, done: 0, total: 0, message: null, ...p }),
      end: (s) => end({ ...none, ...s }),
      fail: () => fail(new Error("no")),
    })),
    cancelImport: async () => {},
  },
  asApiError: (e: Error) => ({ code: "x", message: e.message }),
  onImportProgress: async (cb: typeof tell) => ((tell = cb), () => {}),
}));
vi.mock("./store", async () => {
  const { Emitter } = await import("./emitter");
  return { Emitter, events: new Emitter(), store: { settings: null, status: null }, reloadLibrary: async () => {}, refreshStatus: async () => {} };
});
vi.mock("./collecting", () => ({ startCollecting: async () => {} }));
vi.mock("./consent", () => ({ needOnline: async () => true }));
vi.mock("./reach", () => ({ tell: () => {} }));
vi.mock("../ui/controls", () => ({ toast: () => {}, uiConfirm: async () => true }));

const { currentBatch, forgetBatch, importProgressText, importSets, isImporting, setImportState, Speed, stopImport, timeLeft, waitingSets } = await import("./importing");
const soon = () => new Promise((r) => setTimeout(r));
const sets = (...ids: number[]) => ids.map((id) => ({ id, title: String(id) }));

describe("importing", () => {
  beforeEach(async () => {
    for (; isImporting(); await soon()) runs.at(-1)!.end();
    forgetBatch();
    runs.length = 0;
  });

  it("follows each set", async () => {
    expect(importSets(sets(1, 2))).toBe("started");
    await soon();
    expect(runs[0].links).toEqual(["https://osu.ppy.sh/beatmapsets/1", "https://osu.ppy.sh/beatmapsets/2"]);
    runs[0].tell({ index: 1, stage: "downloading", done: 5, total: 10 });
    expect(setImportState(2)).toMatchObject({ stage: "downloading", done: 5, title: "2" });
    runs[0].tell({ index: 1, stage: "done", title: "A - B" });
    expect(importProgressText()).toBe("1 of 2");
    runs[0].end({ imported: 1 });
    await soon();
    expect([isImporting(), currentBatch()?.summary?.imported, setImportState(2)?.stage]).toEqual([false, 1, "done"]);
  });

  it("lets others wait their turn", async () => {
    importSets(sets(1));
    await soon();
    expect([importSets(sets(1)), importSets(sets(1, 2)), importSets(sets(2, 3))]).toEqual(["none", "queued", "queued"]);
    expect([waitingSets(), setImportState(3)?.stage]).toEqual([2, "queued"]);
    runs[0].tell({ stage: "error", message: "why" });
    runs[0].end({ failed: 1 });
    await soon();
    expect(runs[1].links).toHaveLength(2);
    expect([waitingSets(), setImportState(1)?.message, importSets(sets(1))]).toEqual([0, "why", "queued"]);
  });

  it("forgets those that wait when it's stopped", async () => {
    importSets(sets(1));
    await soon();
    importSets(sets(2));
    await stopImport();
    runs[0].end({ cancelled: 1 });
    await soon();
    expect([isImporting(), runs.length, setImportState(2)]).toEqual([false, 1, null]);
  });

  it("doesn't go on when it can't begin", async () => {
    importSets(sets(1));
    await soon();
    importSets(sets(2));
    runs[0].fail();
    await soon();
    expect([currentBatch()?.error, currentBatch()?.sets.length, runs.length, waitingSets()]).toEqual(["no", 0, 1, 0]);
  });

  it("knows how fast it is", () => {
    const speed = new Speed();
    speed.add(0, 1000, 0);
    speed.add(1, 500, 1000);
    speed.add(0, 3000, 2000);
    speed.add(0, 100, 2000);
    expect(speed.now(2000)).toBe(1750);
    expect(speed.now(60_000)).toBe(0);
    expect([timeLeft(2, 100, 60), timeLeft(10, 100, 60), timeLeft(10, 10, 60)]).toEqual([null, 540, null]);
  });
});
