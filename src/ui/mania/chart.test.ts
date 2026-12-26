import { describe, expect, it } from "vitest";
import { GREAT, MISS, ManiaReplay, maniaWindows, PERFECT, playedNotes } from "../../lib/replay";
import { ManiaChart } from "./chart";

/** a note, a hold with a note right after it, and a late one, all in two columns */
const notes = [1000, 0, 0, 1010, 1, 490, 1500, 1, 0, 1510, 1, 0, 4000, 0, 0];
const chart = () => new ManiaChart({ keys: 2, notes, beats: [500, 500, 4, 3000, 400, 3] });

describe("an osu!mania chart", () => {
  it("is played by autoplay, which lets go before the next note", () => {
    const { strokes, combo } = chart();
    expect([...strokes[0]]).toEqual([1000, 1020, 4000, 4020]);
    // the note right after the hold is one press with it
    expect([...strokes[1]]).toEqual([1010, 1509, 1510, 1530]);
    expect([combo.at(999), combo.at(1010), combo.at(1500), combo.at(5000)]).toEqual([0, 2, 4, 6]);
  });

  it("knows what a key was last up to", () => {
    const it = chart();
    expect(it.key(0, 900)).toEqual({ down: false, pressed: -Infinity, released: -Infinity });
    expect(it.key(0, 1010)).toEqual({ down: true, pressed: 1000, released: -Infinity });
    expect(it.key(0, 2000)).toEqual({ down: false, pressed: 1000, released: 1020 });
    expect(it.key(0, 4000)).toEqual({ down: true, pressed: 4000, released: 1020 });
  });

  it("has a line for each bar until after its last note", () => {
    expect(chart().bars).toEqual([
      { time: 500, major: true },
      { time: 2500, major: false },
      { time: 3000, major: true },
      { time: 4200, major: false },
    ]);
  });

  it("is played by a replay, then by autoplay again", () => {
    const it = chart();
    // the first note 30 ms late, and nothing else
    const frames = [0, 0, 0, 0, 1030, 1, 0, 0, 1080, 0, 0, 0, 9000, 0, 0, 0];
    const flat = playedNotes(notes, ["HO"]);
    it.playedBy(new ManiaReplay(flat, 2, frames, maniaWindows(5, [], 1)));
    expect(it.notes[0].goneAt).toBe(1030);
    expect(it.notes[1]).toMatchObject({ time: 1010, end: 1010, goneAt: Infinity });
    expect(it.verdict(1000)).toBeNull();
    expect(it.verdict(1030)).toEqual({ time: 1030, result: GREAT });
    expect(it.verdict(9000)?.result).toBe(MISS);
    expect([...it.hits[0]]).toEqual([1030]);
    it.playedBy(null);
    expect(it.notes[1]).toMatchObject({ end: 1500, goneAt: 1500 });
    expect(it.verdict(9000)).toEqual({ time: 4000, result: PERFECT });
  });
});
