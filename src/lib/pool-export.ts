/* pool-export.ts: a pool for other programs: as a table to open (CSV) or to paste (with tabs), and with everything
 * there is (JSON). The table is in English, as those who get it can be from anywhere. */
import { kindInfo, kindOfSlot, modText, type Pool, poolRuleset, poolSlot, rateOf, slotChart, slotCodes, slotNumbers } from "./pools";

export interface ExportRow {
  slot: string;
  kind: string;
  mods: string;
  note: string;
  /** all of it "" without a map */
  artist: string;
  title: string;
  version: string;
  creator: string;
  beatmapId?: number;
  setId?: number;
  md5?: string;
  inLibrary: boolean;
  /** with the slot's mods; the length in seconds */
  stars?: number;
  maxPp?: number;
  bpm?: number;
  length?: number;
}

/** Of every slot, also the empty ones. `quick`: its stars, if they can't be worked out exactly. */
export function exportRows(pool: Pool, quick: (slot: string) => number | undefined): Promise<ExportRow[]> {
  const round = (value: number | undefined, parts = 1): number | undefined => (value !== undefined && Number.isFinite(value) ? Math.round(value * parts) / parts : undefined);
  return Promise.all(slotCodes(pool.categories).map(async (slot): Promise<ExportRow> => {
    const { code: kind, mods } = kindOfSlot(pool, slot)!;
    const filled = poolSlot(pool, slot);
    const chart = slotChart(filled);
    const row = { slot, kind, mods: modText(mods), note: filled?.note ?? "", md5: filled?.md5 };
    if (!chart) return { ...row, beatmapId: filled?.onlineId, artist: "", title: "", version: "", creator: "", inLibrary: false };
    const { artist, title, version, creator, beatmapId, setId } = chart;
    const exact = await slotNumbers(chart.ppId, mods);
    const rate = rateOf(mods);
    return {
      ...row, artist, title, version, creator, beatmapId, setId,
      inLibrary: chart.mapIdx !== undefined,
      stars: round(exact?.stars ?? quick(slot), 100),
      maxPp: round(exact?.max),
      bpm: round(chart.bpm * rate || undefined, 10),
      length: round(chart.length / rate / 1000 || undefined),
    };
  }));
}

const link = ({ beatmapId }: ExportRow): string | undefined => (beatmapId ? `https://osu.ppy.sh/b/${beatmapId}` : undefined);

type Cell = string | number | undefined;
const COLUMNS: Record<string, (row: ExportRow) => Cell> = {
  Slot: ({ slot }) => slot,
  Mods: ({ mods }) => mods,
  Artist: ({ artist }) => artist,
  Title: ({ title }) => title,
  Difficulty: ({ version }) => version,
  Mapper: ({ creator }) => creator,
  Stars: ({ stars }) => stars,
  BPM: ({ bpm }) => bpm,
  Length: ({ length }) => (length === undefined ? undefined : `${Math.floor(length / 60)}:${`${length % 60}`.padStart(2, "0")}`),
  "Max pp": ({ maxPp }) => maxPp,
  "Beatmap ID": ({ beatmapId }) => beatmapId,
  Link: link,
  Note: ({ note }) => note,
};
const table = (rows: ExportRow[], cell: (text: string) => string, between: string): string[] =>
  [Object.keys(COLUMNS), ...rows.map((row) => Object.values(COLUMNS).map((value) => value(row)))].map((line) =>
    // a text that begins like a formula would be worked out as one
    line.map((value: Cell) => cell(typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : `${value ?? ""}`)).join(between));

/** Excel only sees by the mark at the beginning that it's UTF-8. */
export const toCsv = (rows: ExportRow[]): string =>
  `\uFEFF${table(rows, (text) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text), ",").join("\r\n")}\r\n`;
export const toTsv = (rows: ExportRow[]): string => table(rows, (text) => text.replace(/[\t\r\n]+/g, " "), "\t").join("\n");

export function toJson(pool: Pool, rows: ExportRow[], app: string): string {
  const slots = rows.map((row) => {
    const { slot, kind, artist, title, version, creator, beatmapId, setId, md5, inLibrary, stars, bpm, length, maxPp, note } = row;
    return {
      slot, kind, mods: kindOfSlot(pool, slot)?.mods ?? [],
      beatmapId: beatmapId || undefined, link: link(row), beatmapsetId: setId || undefined, md5: md5 || undefined,
      ...(title && { artist, title, difficulty: version, mapper: creator }),
      stars, bpm, length, maxPp,
      ...(title && { inLibrary }),
      note: note || undefined,
    };
  });
  const { name, mode, keys, categories } = pool;
  return JSON.stringify({
    name, ruleset: poolRuleset(pool), mode, keys: mode === 3 && keys ? keys : undefined,
    kinds: categories.map(({ code, count, mods }) => ({ code, name: kindInfo(code).name, slots: count, mods })),
    slots, exported: new Date().toISOString(), app,
  }, null, 2);
}

/** A pool's name as a file can have it. */
export function fileName(name: string, ending: string): string {
  const possible = name.replace(/[·•]/g, "-").replace(/[\\/:*?"<>|\p{Cc}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 100);
  return `${possible || "pool"}.${ending}`;
}
