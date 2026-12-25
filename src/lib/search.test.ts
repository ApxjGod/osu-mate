import { describe, expect, test } from "vitest";
import { buildIndex, DEFAULT_FILTER, filterLibrary, parseQuery, sortSets, type FilterState, type SetSort } from "./search";
import type { MapRow, SetRow, Snapshot } from "./types";

const DAY = 86_400_000;

/** Three sets; a difficulty's name says what it's there for. */
const library = ((): Snapshot => {
  const sets: SetRow[] = [
    { id: "1", onlineId: 11, title: "Night Drive", titleUnicode: "夜の道", artist: "Aya", creator: "Someone Else", tags: "synth electronic", status: 1, added: 10, ranked: Date.UTC(2021, 5, 1), maps: [0, 1] },
    { id: "2", onlineId: 22, title: "Air", artist: "Bo & Co", creator: "Else", source: "A Game", status: 4, added: 30, maps: [2, 3] },
    { id: "3", title: "10 Steps", artist: "aya", creator: "me", status: -3, added: 20, from: "stable", maps: [4] },
  ];
  const base = { id: "", hp: 5, od: 7, ar: 9, cs: 4, bpm: 120, objects: 200, holds: 20, length: 100_000, status: 1 };
  const maps: MapRow[] = [
    { ...base, set: 0, version: "Calm", mode: 0, sr: 2.5, played: Date.now() - 3 * DAY },
    { ...base, set: 0, version: "Dense 4K", mode: 3, sr: 5.99, bpm: 190, length: 200_000, holds: 0, peak: 22, srDt: 8, msd: 24, msdSkill: "technical", patterns: "jumpstream stamina", category: "Jumpstream Tech", dan: "Alpha high", danValue: 11.4 },
    { ...base, set: 1, version: "Holds 7K", mode: 3, cs: 7, sr: 6, status: 4, holds: 160, dan: "Reform 6 mid || LN 8 low", best: { rank: 5, acc: 0.97, score: 1, plays: 12 } },
    { ...base, set: 1, version: "Secret", mode: 2, sr: 3, status: 4, hidden: true },
    { ...base, set: 2, version: "Muzukashii", mode: 1, sr: 4.2, status: -3, best: { rank: 1, acc: 0.8, score: 1, plays: 1 } },
  ];
  return { source: "lazer", sets, maps, collections: [], mania: {} };
})();
const index = buildIndex(library);

const found = (filter: Partial<FilterState> | string, only?: Set<number>) =>
  filterLibrary(index, { ...DEFAULT_FILTER, ...(typeof filter === "string" ? { text: filter } : filter) }, only)
    .sets.flatMap((s) => s.maps).map((m) => library.maps[m].version.split(" ")[0]).join(" ");

describe("words", () => {
  test.each([
    ["", "Calm Dense Holds Muzukashii"],
    ["AYA", "Calm Dense Muzukashii"],
    ["夜の道 synth", "Calm Dense"],
    ["night dense", "Dense"],
    ['"bo & co"', "Holds"],
    ['"co bo"', ""],
    ["aya -night", "Muzukashii"],
    ["-dense -holds", "Calm Muzukashii"],
    ["- night", ""],
  ])("%s", (text, maps) => expect(found(text)).toBe(maps));

  test("what isn't a condition is text", () => {
    for (const text of ["speed>9", "sr>fast", "sr=", "status=great", "length<soon", "keys=,", "dan"]) {
      expect(parseQuery(text)).toMatchObject({ terms: [text], conds: [] });
    }
  });

  test("a search is taken apart", () => {
    const query = parseQuery('one  "two three" -four stars>=5 MAPPER="five six" -"seven eight"');
    expect([query.terms, query.excluded, query.conds.map((c) => c.key)]).toEqual([["one", "two three"], ["four", "seven eight"], ["sr", "creator"]]);
  });
});

describe("conditions", () => {
  test.each([
    // a number stands for everything that starts with it
    ["sr=5", "Dense"], ["sr=5.9", "Dense"], ["sr=5.8", ""], ["sr!=5", "Calm Holds Muzukashii"], ["sr>5.99", "Holds"], ["stars<=4.2", "Calm Muzukashii"],
    ["sr=4-6", "Dense Holds Muzukashii"], ["sr=2..3", "Calm"], ["bpm!=100-150", "Dense"],
    ["keys=4", "Dense"], ["keys=4,7", "Dense Holds"], ["keys!=4,7", ""], ["k=4-6", "Dense"],
    ["length>1:40", "Dense"], ["len=100s", "Calm Holds Muzukashii"], ["length>=3m20s", "Dense"], ["length=1m-2m", "Calm Holds Muzukashii"],
    ["ln>=50%", "Holds"], ["nps=2", "Calm Holds Muzukashii"], ["plays>5", "Holds"], ["acc>=80", "Holds Muzukashii"],
    ["setid=11", "Calm Dense"], ["year=2021", "Calm Dense"], ["added>1", "Calm Dense Holds Muzukashii"],
    // only what's known
    ["peak>1", "Dense"], ["peak!=1", "Dense"], ["dtsr=8", "Dense"], ["msd<30", "Dense"],
    ["played=no", "Dense Holds Muzukashii"], ["played=yes", "Calm"], ["played!=yes", "Dense Holds Muzukashii"], ["played<7", "Calm"], ["played>7", "Dense Holds Muzukashii"],
    ["grade>=a", "Holds"], ["grade=s", "Holds"], ["rank<b", "Calm Dense Muzukashii"], ["grade!=s", "Calm Dense Muzukashii"], ["grade=c,s", "Holds Muzukashii"],
    ["artist==aya", "Calm Dense Muzukashii"], ["artist==ay", ""], ['title=="night drive"', "Calm Dense"], ["title==夜の道", "Calm Dense"], ["creator=else", "Calm Dense Holds"], ["creator==else", "Holds"], ["creator!=else", "Muzukashii"],
    ["title=air,steps", "Holds Muzukashii"], ['title="air,steps"', ""], ["source=game", "Holds"], ["tag=synth", "Calm Dense"], ["diff=calm", "Calm"],
    ["status=ranked", "Calm Dense"], ["status=ranked,loved", "Calm Dense Holds"], ["s!=r", "Holds Muzukashii"], ["status=local", "Muzukashii"],
    ["mode=taiko", "Muzukashii"], ["m!=mania", "Calm Muzukashii"], ["game=stable", "Muzukashii"], ["from=lazer", "Calm Dense Holds"],
    ["pattern=js", "Dense"], ["pattern=stream", ""], ["pattern!=stam", "Calm Holds Muzukashii"], ["skillset=tech", "Dense"], ["cat=jumpstream", "Dense"],
    ["dan=alpha", "Dense"], ['dan="alpha low"', ""], ['dan="alpha high"', "Dense"], ["dan>=7", "Dense"], ["dan<alpha", "Holds"], ["dan<=6", "Holds"], ['dan="ln 8"', "Holds"], ["dan!=6", "Calm Dense Muzukashii"],
  ])("%s", (text, maps) => expect(found(text)).toBe(maps));

  test("all of them have to fit", () => expect(found("mode=mania sr>5 -holds bpm:190 dense")).toBe("Dense"));
});

test("a view's own filters", () => {
  expect(found({ mode: 3 })).toBe("Dense Holds");
  expect(found({ mode: 3, keys: [7] })).toBe("Holds");
  expect(found({ status: [4, -3] })).toBe("Holds Muzukashii");
  expect(found({ played: "played" })).toBe("Calm Holds Muzukashii");
  expect(found({ played: "unplayed" })).toBe("Dense");
  expect(found({ showHidden: true, mode: 2 })).toBe("Secret");
  expect(found({ srMin: 4.2, srMax: 5.99 })).toBe("Dense Muzukashii");
  expect(found({ bpmMin: 150 })).toBe("Dense");
  expect(found({ lengthMax: 120 })).toBe("Calm Holds Muzukashii");
  expect(found({}, new Set([1, 3]))).toBe("Dense");
});

test("order", () => {
  const order = (by: SetSort, desc = false) => sortSets(index, filterLibrary(index, DEFAULT_FILTER).sets, by, desc).map((s) => s.set + 1).join("");
  expect([order("added"), order("added", true)]).toEqual(["132", "231"]);
  expect([order("title"), order("artist"), order("creator")]).toEqual(["321", "132", "231"]);
  // the easiest of a set going up, the hardest going down
  expect([order("sr"), order("sr", true)]).toEqual(["132", "213"]);
  expect([order("plays", true), order("ranked", true), order("peak", true), order("played", true)]).toEqual(["231", "123", "123", "123"]);
});
