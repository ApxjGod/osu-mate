/* pp-catalog.ts — the pp map catalog (two CSV files) into rows, and the filters over them.
 *
 * A catalog has tens of thousands of difficulties. It's read in short stretches with the window
 * free to draw in between, so the page can open and move while its maps are still coming in. */

export type PpMap = { mods: number; beatmap: number; farm: number; pp: number; version: string; set: number; length: number; stars: number; bpm: number; ar: number; cs: number; od: number; hp: number; title: string; artist: string; /** how often it's been played */ plays: number; /** what a search looks through, lower case */ words: string };
export type PpData = { diffs: string; sets: string };

const QUOTE = 34, COMMA = 44, NEWLINE = 10;
const trimmed = (cell: string): string => (cell.endsWith("\r") ? cell.slice(0, -1) : cell);

/** CSV, a row at a time; cells are cut out of the text whole, not put together letter by letter. */
export function* csvRows(text: string): Generator<string[]> {
  const n = text.length;
  let row: string[] = [];
  let i = 0;
  while (i < n) {
    let cell = "";
    let from = i;
    let c = -1;
    for (; i < n; i++) {
      c = text.charCodeAt(i);
      if (c === COMMA || c === NEWLINE) break;
      if (c !== QUOTE) continue;
      cell += text.slice(from, i++);
      for (;;) {
        const end = text.indexOf('"', i);
        cell += text.slice(i, end < 0 ? n : end);
        i = end < 0 ? n : end + 1;
        if (end < 0 || text.charCodeAt(i) !== QUOTE) break;
        cell += '"';
        i++;
      }
      from = i--;
    }
    if (from < i) cell += text.slice(from, i);
    if (i >= n) {
      if (cell || row.length) yield [...row, trimmed(cell)];
      return;
    }
    i++;
    if (c === COMMA) row.push(cell);
    else {
      row.push(trimmed(cell));
      yield row;
      row = [];
    }
  }
  if (row.length) yield [...row, ""];
}

/** longest stretch of work before the window gets to draw, ms */
const STRETCH = 6;

/** Runs `each` over a file's rows, given a reader for its columns by name. */
async function eachRecord(text: string, each: (get: (row: string[], column: string) => string) => (row: string[]) => void): Promise<void> {
  const rows = csvRows(text);
  const head: string[] = rows.next().value ?? [];
  const at = new Map(head.map((name, i) => [name, i]));
  const read = each((row, column) => row[at.get(column) ?? -1]);
  let since = performance.now();
  let count = 0;
  for (const row of rows) {
    if (row.length === head.length) read(row);
    if (++count % 256 === 0 && performance.now() - since > STRETCH) {
      await new Promise((r) => setTimeout(r));
      since = performance.now();
    }
  }
}

export async function readCatalog(data: PpData): Promise<PpMap[]> {
  const sets = new Map<string, { title: string; artist: string; bpm: number }>();
  await eachRecord(data.sets, (get) => (r) => void sets.set(get(r, "s"), { title: get(r, "t"), artist: get(r, "art"), bpm: Number(get(r, "bpm")) }));
  const maps: PpMap[] = [];
  await eachRecord(data.diffs, (get) => (r) => {
    const s = sets.get(get(r, "s"));
    if (!s) return;
    const num = (column: string) => Number(get(r, column));
    const version = get(r, "v");
    maps.push({
      mods: num("m"), beatmap: num("b"), farm: num("x"), pp: num("pp99"), version, set: num("s"), length: num("l"), stars: num("d"), bpm: s.bpm,
      ar: num("ar"), cs: num("cs"), od: num("accuracy"), hp: num("drain"), title: s.title, artist: s.artist, plays: num("p") || 0,
      words: `${s.title} ${s.artist} ${version}`.toLowerCase(),
    });
  });
  return maps;
}

export const RANGE_KEYS = ["pp", "length", "bpm", "stars", "ar", "cs", "od", "hp"] as const;
export type RangeKey = typeof RANGE_KEYS[number];
export type RangeFilters = Record<RangeKey, [string, string]>;
export type PpSort = "farm" | "pp" | "stars";

function rangeNumber(key: RangeKey, raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;
  if (key === "length" && value.includes(":")) {
    const [minutes, seconds] = value.split(":");
    const parsed = Number(minutes) * 60 + Number(seconds);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Which of the catalog's maps suit a player: worth between a little under their usual top play and
 * somewhat over it, no harder than the hardest things they pass (the catalog's stars are with the
 * mods), and not one of their top plays already. */
export function suits(me: { usual: number; peak: number; done: ReadonlySet<number> }): (r: PpMap) => boolean {
  return (r) => r.pp >= me.usual * 0.9 && r.pp <= me.usual * 1.35 && r.stars <= me.peak + 0.35 && !me.done.has(r.beatmap);
}

/** The maps that pass, sorted. What was typed is read once, not once per map. */
export function filterCatalog(rows: readonly PpMap[], o: { mod: number | null; query: string; ranges: RangeFilters; sort: PpSort; keep?: ((r: PpMap) => boolean) | null }): PpMap[] {
  const q = o.query.toLowerCase();
  const limits = RANGE_KEYS.map((key) => ({ key, min: rangeNumber(key, o.ranges[key][0]), max: rangeNumber(key, o.ranges[key][1]) })).filter((l) => l.min !== null || l.max !== null);
  return rows
    .filter((r) =>
      (o.mod === null || (r.mods & o.mod) === o.mod) &&
      (!q || r.words.includes(q)) &&
      (!o.keep || o.keep(r)) &&
      limits.every(({ key, min, max }) => (min === null || r[key] >= min) && (max === null || r[key] <= max)))
    .sort((a, b) => o.sort === "pp" ? b.pp - a.pp : o.sort === "stars" ? a.stars - b.stars : b.farm - a.farm);
}
