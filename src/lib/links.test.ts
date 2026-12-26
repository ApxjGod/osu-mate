import { expect, test } from "vitest";
import { parseLink, readCollectorIds, readLinks } from "./links";

const set = (id: number) => ({ kind: "set", id });
const beatmap = (id: number) => ({ kind: "beatmap", id });

test("every way to write a map's link", () => {
  expect(parseLink("https://osu.ppy.sh/beatmapsets/320118#osu/712376")).toEqual(set(320118));
  expect(parseLink("osu.ppy.sh/s/5")).toBeNull();
  expect(parseLink("HTTP://WWW.OSU.PPY.SH/S/5/")).toEqual(set(5));
  expect(parseLink("osu://dl/5")).toEqual(set(5));
  expect(parseLink("osu://b/712376")).toEqual(beatmap(712376));
  expect(parseLink("https://osu.ppy.sh/beatmaps/712376?mode=osu")).toEqual(beatmap(712376));
  expect(parseLink("https://osu.ppy.sh/p/beatmap?m=3&b=712376")).toEqual(beatmap(712376));
  expect(parseLink(' <https://osu.ppy.sh/b/9>" ')).toEqual(beatmap(9));
  expect(parseLink(" 320118 ")).toEqual(set(320118));
});

test("other pages, other sites and impossible numbers aren't maps", () => {
  for (const text of [
    "", "camellia", "0", "-4", "4294967296", "https://osu.ppy.sh", "https://osu.ppy.sh/users/320118", "https://osu.ppy.sh/s/abc",
    "https://osu.ppy.sh/p/beatmap", "https://osu.ppy.sh.fake.example/s/5", "https://notosu.ppy.sh/s/5", "https://a.example/?u=osu.ppy.sh/s/5",
  ]) expect(parseLink(text), text).toBeNull();
});

test("a chat with links in it", () => {
  const chat = "have you tried https://osu.ppy.sh/s/5 or osu://b/5 ?\r\n\r\nno, this: https://osu.ppy.sh/beatmapsets/5\nok\nhttps://osucollector.com/collections/77/x";
  expect(readLinks(chat)).toEqual({ links: ["https://osu.ppy.sh/s/5", "osu://b/5"], unknown: ["ok"] });
  expect(readLinks("  \n ")).toEqual({ links: [], unknown: [] });
});

test("osu!Collector collections", () => {
  const text = "https://osucollector.com/collections/77/stream-maps?tab=1 <https://www.osucollector.com/collections/8> https://osucollector.com/collections/77 https://osucollector.com/users/3 77";
  expect(readCollectorIds(text)).toEqual([77, 8]);
});
