import { describe, expect, it } from "vitest";
import { csvRows, filterCatalog, readCatalog, type RangeFilters } from "./pp-catalog";

/** the reader this one replaced: letter by letter */
function plain(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows;
}

const NONE: RangeFilters = { pp: ["", ""], length: ["", ""], bpm: ["", ""], stars: ["", ""], ar: ["", ""], cs: ["", ""], od: ["", ""], hp: ["", ""] };

describe("pp catalog", () => {
  it("reads CSV as before, whatever is in it", () => {
    for (const text of ["", "a", "a,b\r\n1,2", 'a,"b, ""c""\nd",e\n', "a,", "a\n\nb\n", '"open', 'x"y"z,1\r\n'])
      expect([...csvRows(text)], JSON.stringify(text)).toEqual(plain(text));
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: next(24) }, () => 'ab",\n\r'[next(6)]).join("");
      expect([...csvRows(text)], JSON.stringify(text)).toEqual(plain(text));
    }
  });

  it("joins difficulties to their sets and filters them", async () => {
    const maps = await readCatalog({
      sets: 's,t,art,bpm\n1,"Song, One",Ann,180\n2,Two,Bob,200\n',
      diffs: "m,b,x,pp99,v,s,l,d,ar,cs,accuracy,drain\n0,11,5,300,Hard,1,95,5.5,9,4,8,5\n64,22,9,200,Insane,2,200,6.5,9,4,8,5\n0,33,1,1,Gone,3,1,1,1,1,1,1\nshort,row\n",
    });
    expect(maps.map((m) => m.beatmap)).toEqual([11, 22]);
    expect(maps[0]).toMatchObject({ title: "Song, One", artist: "Ann", bpm: 180, od: 8, hp: 5 });
    const ids = (o: Partial<Parameters<typeof filterCatalog>[1]>) => filterCatalog(maps, { mod: null, query: "", ranges: NONE, sort: "farm", ...o }).map((m) => m.beatmap);
    expect(ids({})).toEqual([22, 11]);
    expect(ids({ sort: "pp" })).toEqual([11, 22]);
    expect(ids({ query: "ANN hard" })).toEqual([11]);
    expect(ids({ mod: 64 })).toEqual([22]);
    expect(ids({ ranges: { ...NONE, length: ["1:40", ""] } })).toEqual([22]);
    expect(ids({ ranges: { ...NONE, stars: ["", "6"] } })).toEqual([11]);
  });
});
