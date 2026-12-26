// What friends and viewers send: links and codes come from outside, so they're read strictly.
import { describe, expect, it } from "vitest";
import { beats, challengeLink, readChallenge, ownerOf, sameName, readMapLink, readWho } from "./challenge";
import { clean } from "./problem";
import { advise, kindOf, type ScoutPlay } from "./scout";
import { rankClub, readClub, readCollection, writeClub, writeCollection } from "./share-code";
import { mix, partOf, setIni } from "./skin/mix";
import { changes, standingOf } from "./standing";
import { askedFor, channelOf, readLine, within } from "./twitch-chat";
import { layoutOf, ROWS } from "../views/home/rows";
import { readTags } from "./tags";
import type { Play } from "./types";

describe("codes", () => {
  it("brings a collection back whole", () => {
    const c = { name: "Ströme 🎵 & more", sets: [5, 300, 2_100_000], ids: [1, 128, 129, 99_999, 5_123_456] };
    expect(readCollection(`look: ${writeCollection(c)} !`)).toEqual(c);
  });
  it("refuses what isn't one", () => {
    for (const s of ["", "osumate-collection:1:QQ:!!:AQ", "osumate-collection:2:QQ:AQ:AQ", "osumate-collection:1:QQ:AQ:A"]) expect(readCollection(s)).toBeNull();
  });
  it("brings a club's week back", () => {
    const c = { name: "Club", week: 1_797_202_800_000, mode: 0, maps: [{ set: 1, beatmap: 2 }, { set: 3, beatmap: 4 }, { set: 5, beatmap: 6 }] };
    expect(readClub(writeClub(c))).toEqual(c);
    expect(readClub(writeClub({ ...c, maps: c.maps.slice(0, 2) }))).toBeNull();
    expect(readClub(writeClub({ ...c, maps: [{ set: 0, beatmap: 2 }, ...c.maps.slice(1)] }))).toBeNull();
  });
  it("brings a challenge back, never asking for more than was scored", () => {
    const l = challengeLink({ beatmap: 42, acc: 0.98769, mods: ["HD", "DT"], from: "[ a_b ]" });
    expect(readChallenge(l)).toEqual({ beatmap: 42, acc: 0.9876, mods: ["HD", "DT"], from: "[ a_b ]" });
    expect(readChallenge("https://osu.ppy.sh/beatmaps/42#osumate=101~~x")).toBeNull();
    expect(readChallenge("https://osu.ppy.sh/beatmaps/42")).toBeNull();
    expect(beats({ acc: 0.98, mods: ["HD"] }, { acc: 0.98, mods: ["HD", "CL"] })).toBe(true);
    expect(beats({ acc: 0.98, mods: ["HD"] }, { acc: 1 })).toBe(false);
    expect(beats({ acc: 0.98, mods: [] }, { acc: 1, failed: true })).toBe(false);
  });
});

it("ranks a club, equal scores sharing their points", () => {
  const s = (score: number) => ({ score, acc: 1, mods: [] });
  const r = rankClub([{ name: "a", scores: [s(10), null] }, { name: "b", scores: [s(20), s(5)] }, { name: "c", scores: [s(20), s(5)] }]);
  expect(r.map((x) => [x.name, x.points])).toEqual([["b", 6], ["c", 6], ["a", 1]]);
});

describe("Twitch", () => {
  it("reads a channel's name however it's given", () => {
    expect(["#Some_One", "https://www.twitch.tv/some_one/", "some_one"].map(channelOf)).toEqual(["some_one", "some_one", "some_one"]);
    expect(["", "a b", "x\r\nJOIN #y", "https://evil.example/x"].map(channelOf)).toEqual([null, null, null, null]);
  });
  it("reads chat lines and links", () => {
    expect(readLine(":viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #me :hi : there")).toEqual({ from: "viewer", text: "hi : there" });
    expect(readLine("PING :tmi.twitch.tv")).toBeNull();
    expect(askedFor("https://osu.ppy.sh/beatmapsets/39804#osu/129891 pls")).toBe(129891);
    expect(askedFor("osu.ppy.sh/b/129891")).toBe(129891);
    expect(askedFor("https://osu.ppy.sh/beatmapsets/39804")).toBeNull();
  });
  it("keeps to the limits, 0 being none", () => {
    expect(within({ min: 4, max: 6, minutes: 3 }, { sr: 5, length: 180_000 })).toBe(true);
    expect(within({ min: 4, max: 6, minutes: 3 }, { sr: 6.2, length: 1 })).toBe(false);
    expect(within({ min: 4, max: 6, minutes: 3 }, { sr: 5, length: 181_000 })).toBe(false);
    expect(within({ min: 0, max: 0, minutes: 0 }, { sr: 12, length: 9e9 })).toBe(true);
  });
});

it("takes private things out of a report", () => {
  const s = clean("C:\\Users\\someone\\osu\\x.db and /home/someone/x, mail a.b@c.de, from 192.168.1.20, token: abc123, https://discord.com/api/webhooks/1/xyz, Edg/140.0.3485.54, me: Player1", ["Player1"]);
  for (const gone of ["someone", "a.b@c.de", "192.168.1.20", "abc123", "xyz", "Player1"]) expect(s).not.toContain(gone);
  expect(s).toContain("Edg/140.0.3485.54");
});

describe("skin mix", () => {
  it("knows which part a file is", () => {
    expect(["cursor@2x.png", "cursortrail.png", "hitcircle.png", "default-3@2x.png", "normal-hitnormal.wav", "menu-back.png"].map(partOf)).toEqual(["cursor", "cursor", "circles", "circles", "sounds", null]);
  });
  it("sets a line, or makes it", () => {
    expect(setIni("[General]\nName: a\n", "General", "Name", "$& b")).toBe("[General]\nName: $& b\n");
    expect(setIni("[General]\nName: a", "Fonts", "HitCircleOverlap", "3")).toContain("[Fonts]\nHitCircleOverlap: 3");
  });
  it("swaps parts, renames the numbers and leaves a part nobody has", () => {
    const base = { files: [["skin.ini", "0"], ["cursor.png", "1"], ["hitcircle.png", "2"], ["menu-back.png", "3"]] as [string, string][], ini: "[General]\nName: base" };
    const other = { files: [["hitcircle.png", "9"], ["num-1@2x.png", "8"], ["default-1.png", "7"]] as [string, string][], ini: "[Fonts]\nHitCirclePrefix: num" };
    const m = mix(base, { circles: other, cursor: other }, "Mine");
    expect(Object.fromEntries(m.files)).toEqual({ "cursor.png": "1", "menu-back.png": "3", "hitcircle.png": "9", "default-1@2x.png": "8" });
    expect(m.ini).toContain("Name: Mine");
    expect(m.ini).toContain("HitCirclePrefix: default");
  });
});

describe("scouting", () => {
  const plays = (mod: string[], sr: number, n = 20): ScoutPlay[] => Array.from({ length: n }, () => ({ sr, acc: 0.97, pp: 200, mods: mod }));
  it("sorts mods as pools do", () => expect([["CL"], ["NC", "HD"], ["HR", "HD"], ["HD"], ["EZ"]].map(kindOf)).toEqual(["NM", "DT", "HR", "HD", "FM"]));
  it("picks where I'm better and bans where they are", () => {
    const a = advise([...plays([], 5), ...plays(["HR"], 6)], [...plays([], 5), ...plays(["DT"], 6)], [{ slot: "HR1", kind: "HR", sr: 5 }, { slot: "DT1", kind: "DT", sr: 5 }, { slot: "NM1", kind: "NM", sr: 5 }]);
    expect(a.map((x) => [x.slot, x.say])).toEqual([["HR1", "pick"], ["NM1", "even"], ["DT1", "ban"]]);
  });
});

it("notices a rank that slipped and top plays that came or went", () => {
  const play = (id: number, top: number, date: number): Play => ({ mode: 0, beatmapId: id, top, date, rank: 4, acc: 1, score: 1, combo: 1, source: "osu" });
  const before = standingOf([play(1, 1, 1), play(2, 2, 1)], 0, { rank: 1000, pp: 500 }, 10);
  const after = [play(3, 1, 20), play(1, 2, 1)];
  const c = changes(before, standingOf(after, 0, { rank: 1020, pp: 490 }, 30), after, 0);
  expect([c.lost, c.fresh.map((p) => p.beatmapId), c.rank, c.pp]).toEqual([[2], [3], { from: 1000, to: 1020 }, { from: 500, to: 490 }]);
  // a list that couldn't be loaded isn't a list that got lost
  expect(changes(before, standingOf([], 0, undefined, 30), [], 0)).toEqual({ lost: [], fresh: [] });
});

it("makes a kept Home whole again", () => {
  const l = layoutOf(["-most", "nonsense", "played", "played"]);
  expect(l.slice(0, 2)).toEqual([{ row: "most", on: false }, { row: "played", on: true }]);
  expect(l.map((x) => x.row).sort()).toEqual([...ROWS].sort());
});

it("reads tags once each", () => expect(readTags("#Stream, tech;stream\n , aim")).toEqual(["stream", "tech", "aim"]));

describe("challenges per friend", () => {
  const people = [{ id: 1, name: "Some_One" }, { id: 2, name: "Other" }];
  it("belong to the friend they were added for, else to the one they're from", () => {
    expect(ownerOf({ from: "Other", friend: 1 }, people)).toBe(1);
    expect(ownerOf({ from: "some one" }, people)).toBe(1);
    expect(ownerOf({ from: "Other", friend: 9 }, people)).toBe(2);
    expect(ownerOf({ from: "" }, people)).toBeNull();
    expect(ownerOf({ from: "Stranger" }, people)).toBeNull();
    expect(sameName("Some_One ", "some one")).toBe(true);
    expect(sameName("", "")).toBe(false);
  });
  it("take links to a difficulty and to a profile", () => {
    expect(readMapLink("https://osu.ppy.sh/beatmaps/75")).toBe(75);
    expect(readMapLink(" https://osu.ppy.sh/beatmapsets/1#osu/75 ")).toBe(75);
    expect(readMapLink("https://osu.ppy.sh/b/75?m=0")).toBe(75);
    expect(readMapLink("https://osu.ppy.sh/beatmapsets/1")).toBeNull();
    expect(readMapLink("https://evil.example/beatmaps/75")).toBeNull();
    expect(readWho("https://osu.ppy.sh/users/2/osu")).toBe("#2");
    expect(readWho("https://osu.ppy.sh/users/Some%20One")).toBe("Some One");
    expect(readWho(" peppy ")).toBe("peppy");
  });
});
