import { describe, expect, it } from "vitest";
import { chartWords, musicActivity, osuActivity, playWords } from "./discord-activity";
import { message, type Said } from "./tosu.fake";
import type { MapRow, SetRow } from "./types";

const map = { set: 0, id: "m", onlineId: 11, version: "Hard", mode: 3, sr: 4.5, srDt: 6.25, srHt: 3.5, length: 120_000, objects: 100, holds: 0, cs: 4, category: "Jumpstream" } as MapRow;
const set = { onlineId: 22, title: "Title", artist: "Artist", creator: "x", maps: [0] } as unknown as SetRow;
const OWN = { label: "osu!mate", url: "https://github.com/ApxjGod/osu-mate" };

const said = (more: Said = {}) => message({ beatmapId: 11, setId: 22, live: 30_000, ...more, play: { hits: 9, combo: 99, accuracy: 98.765, pp: 120.6, ...more.play } });

describe("in osu!", () => {
  it("the chart has its stars at that speed, if they're known", () => {
    expect([1, 1.5, 0.75, 1.1].map((rate) => chartWords(map, rate).split(" · ")[0])).toEqual(["4.50★", "6.25★", "3.50★", "Jumpstream"]);
    expect(chartWords(null, 1)).toBe("");
  });
  it("the play has its numbers once something was hit", () => {
    expect(playWords(said(), 140.2)).toBe("121 pp · 98.77% · 99x · ♥ 140");
    expect(playWords(said({ play: { pp: null } }), null)).toBe("98.77% · 99x");
    expect(playWords(said({ play: { hits: 0 } }), null)).toBe("");
  });
  it("a play shows everything", () => {
    expect(osuActivity(said({ rate: 1.5, play: { modList: ["CL", "HD", "DT"] } }), map, set, null, 5000)).toEqual({
      type: 0, status_display_type: 2,
      details: "Artist - Title [Hard] +HDDT",
      state: "121 pp · 98.77% · 99x",
      assets: { large_image: "https://assets.ppy.sh/beatmaps/22/covers/list@2x.jpg", large_text: "6.25★ · Jumpstream" },
      timestamps: { start: 5000, end: 85_000 },
      buttons: [{ label: "Map", url: "https://osu.ppy.sh/b/11" }, OWN],
    });
  });
  it("other screens show what there is", () => {
    const state = (more: Said) => osuActivity(said(more), map, set, null, null)?.state;
    expect(state({ state: 5 })).toBe("Picking a map · 4.50★ · Jumpstream");
    expect(state({ state: 7, results: { scoreId: 1, rank: "A", accuracy: 95.5, score: 1, maxCombo: 1, pp: 80.2 } })).toBe("80 pp · A · 95.50%");
    expect(state({ state: 0 })).toBeUndefined();
  });
  it("a map nobody knows has no picture and no link", () => {
    const activity = osuActivity(said({ beatmapId: 0, setId: 0, title: "x".repeat(200) }), null, null, null, null)!;
    expect([activity.assets, activity.buttons, activity.details.length]).toEqual([undefined, [OWN], 128]);
  });
});

it("in osu!mate it's the song", () => {
  expect(musicActivity(map, set, 30, 120, 1.5, false, 100_000)).toEqual({
    type: 2, status_display_type: 2, details: "Title", state: "by Artist",
    assets: { large_image: "https://assets.ppy.sh/beatmaps/22/covers/list@2x.jpg", large_text: "Hard · 6.25★ · Jumpstream" },
    timestamps: { start: 80_000, end: 160_000 },
    buttons: [{ label: "Map", url: "https://osu.ppy.sh/beatmapsets/22" }, OWN],
  });
});
