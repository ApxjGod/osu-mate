/* landmarks.ts: signposts along a sorted library, for jumping through it: letters, star ratings,
 * months ... whatever it's sorted by. */
import { duration } from "./format";
import { lang, t } from "./i18n";
import { sortValue, type SetResult, type SetSort } from "./search";
import type { Snapshot } from "./types";

export interface Landmark {
  /** fits next to the scroll bar */
  short: string;
  long: string;
  /** the first result it stands for */
  at: number;
}
type Name = Pick<Landmark, "short" | "long">;

const same = (text: string): Name => ({ short: text, long: text });
const step = (value: number, by: number): number => Math.floor(value / by) * by;
const unknown = (long: string): Name => ({ short: "–", long });

function month(at: number): Name {
  const day = new Date(at);
  const say = (month: "short" | "long") => day.toLocaleDateString(lang, { month, ...(month === "long" ? { year: "numeric" } : {}) });
  return { short: say("short").replace(".", "").slice(0, 3), long: say("long") };
}
const yearAt = (at: number | string): number => new Date(at).getFullYear();
const year = (at: number): Name => same(String(yearAt(at)));
const DATES = new Set<SetSort>(["added", "ranked", "played"]);

function letter(text: string): Name {
  const first = text.trim().normalize("NFD").charAt(0).toUpperCase();
  return same(/[A-Z]/.test(first) ? first : /\d/.test(first) ? "0" : "#");
}

const PLAYS = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 0];

/** How a value is called; `coarse` when there would be too many names. */
function nameOf(by: SetSort, value: number | string, coarse: boolean): Name {
  if (typeof value === "string") return letter(value);
  switch (by) {
    case "added": case "ranked": case "played":
      if (!value) return unknown(by === "played" ? t("never played") : t("no date"));
      return coarse ? year(value) : month(value);
    case "sr": {
      const stars = Math.floor(value);
      return { short: String(stars), long: t("{n} stars", { n: stars }) };
    }
    case "bpm": {
      const tempo = step(value, coarse ? 50 : 20);
      return { short: String(tempo), long: `${tempo} BPM` };
    }
    case "length": {
      const from = step(value, coarse ? 300_000 : 60_000);
      return { short: `${from / 60_000}m`, long: duration(from) };
    }
    case "plays": {
      const from = PLAYS.find((n) => value >= n)!;
      return from ? { short: `${from}+`, long: t("{n} plays or more", { n: from }) } : unknown(t("never played"));
    }
    default:
      return value < 0 ? unknown(t("not measured")) : same(String(step(value, coarse ? 10 : 5)));
  }
}

export function landmarks(snap: Snapshot, sorted: SetResult[], by: SetSort, desc: boolean, most = 26): Landmark[] {
  const values = sorted.map((r) => sortValue(snap, r, by, desc));
  const mark = (coarse: boolean): Landmark[] => {
    const marks: Landmark[] = [];
    values.forEach((value, at) => {
      const name = nameOf(by, value, coarse);
      const last = marks.at(-1);
      if (last?.long === name.long) return;
      // twelve months later they'd have the same names: the first of another year says which
      if (DATES.has(by) && !coarse && value && last && yearAt(value) !== yearAt(values[last.at])) name.short = `’${String(yearAt(value)).slice(2)}`;
      marks.push({ ...name, at });
    });
    return marks;
  };
  const fine = mark(false);
  const marks = fine.length > most ? mark(true) : fine;
  if (marks.length <= most) return marks;
  // still too many: every few of them
  const every = Math.ceil(marks.length / most);
  return marks.filter((_, i) => i % every === 0);
}
