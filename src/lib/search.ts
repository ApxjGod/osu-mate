/* search.ts: finds, filters and orders what's in the library.
 *
 * A search is words, "phrases", -words to leave out, and conditions like sr>5. Every condition is
 * a field from FIELDS below; it takes one value, several (keys=4,7) or, for numbers, a range
 * (bpm=170-190). Something that looks like a condition but isn't one is searched for as text. */
import { danNumber } from "./dan";
import type { MapRow, SetRow, Snapshot } from "./types";

// ── what a condition looks at ──────────────────────────────────────────────

/** A set's texts in lower case, by field, and all of them in one. A name in two writings has a line
 * for each. */
interface SetText {
  title: string;
  artist: string;
  creator: string;
  source: string;
  tags: string;
  any: string;
}

export interface LibIndex {
  snap: Snapshot;
  sets: SetText[];
  /** the difficulties' names in lower case */
  names: string[];
}

export function buildIndex(snap: Snapshot): LibIndex {
  const lower = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n").toLowerCase();
  return {
    snap,
    names: snap.maps.map((map) => lower(map.version)),
    sets: snap.sets.map((set) => {
      const title = lower(set.title, set.titleUnicode);
      const artist = lower(set.artist, set.artistUnicode);
      const [creator, source, tags] = [lower(set.creator), lower(set.source), lower(set.tags)];
      return { title, artist, creator, source, tags, any: [title, artist, creator, source, tags].join("\n") };
    }),
  };
}

interface Subject {
  map: MapRow;
  set: SetRow;
  text: SetText;
  name: string;
  now: number;
}
type Test = (at: Subject) => boolean;

const SIGNS = ["==", "!=", ">=", "<=", "=", ":", "<", ">"] as const;
type Sign = Exclude<(typeof SIGNS)[number], ":">;

/** Makes a test of a value as typed (lower case), or null when the field can't read it. */
type Field = (value: string, sign: Sign) => Test | null;

const not = (test: Test): Test => (at) => !test(at);

// ── kinds of fields ────────────────────────────────────────────────────────

/** `x` against a wanted span: "=5" is 5 up to 6, "=5.2" is 5.2 up to 5.3 */
function inOrder(x: number, sign: Sign, from: number, width: number): boolean {
  switch (sign) {
    case "<": return x < from;
    case "<=": return x <= from;
    case ">": return x > from;
    case ">=": return x >= from;
    default: {
      // a little slack: 5.2 + 0.1 isn't quite 5.3
      const same = width && Number.isFinite(from) ? x > from - 1e-9 && x < from + width - 1e-9 : x === from;
      return same === (sign !== "!=");
    }
  }
}

const plainNumber = (text: string): number | null => (/^-?\d+(\.\d+)?%?$/.test(text) ? parseFloat(text) : null);

/** 90, 90s, 1:30, 2m, 1m30s, 1h: in seconds */
function seconds(text: string): number | null {
  if (text.includes(":")) return /^\d+(:\d{1,2}){1,2}$/.test(text) ? text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) : null;
  const parts = /^(?:([\d.]+)h)?(?:([\d.]+)m)?(?:([\d.]+)s?)?$/.exec(text);
  const [h, m, s] = (parts?.slice(1) ?? []).map((part) => Number(part ?? 0));
  return text && parts && Number.isFinite(h + m + s) ? h * 3600 + m * 60 + s : null;
}

interface NumberOptions {
  read?: (text: string) => number | null;
  /** only the very number is equal, not what follows it up to the next */
  exact?: boolean;
}

/** A number of a difficulty. One that isn't known fits no condition, "!=" included. */
function amount(get: (at: Subject) => number | undefined, { read = plainNumber, exact }: NumberOptions = {}): Field {
  return (value, sign) => {
    const range = /^(\d[^-]*?)(?:-|\.\.)(\d.*)$/.exec(value);
    if (range && (sign === "=" || sign === "==" || sign === "!=")) {
      const [low, high] = [read(range[1]), read(range[2])];
      if (low === null || high === null) return null;
      return (at) => {
        const x = get(at);
        return x !== undefined && (x >= low && x <= high) === (sign !== "!=");
      };
    }
    const wanted = read(value);
    if (wanted === null) return null;
    const decimals = /^\d+\.(\d+)/.exec(value)?.[1].length ?? 0;
    return (at) => {
      const x = get(at);
      return x !== undefined && inOrder(x, sign, wanted, exact ? 0 : 10 ** -decimals);
    };
  };
}

/** Text that contains the value; "==" wants all of it. */
const words = (get: (at: Subject) => string | undefined): Field => (value, sign) => {
  const test: Test = (at) => {
    const text = get(at) ?? "";
    return sign === "==" ? text.split("\n").includes(value) : text.includes(value);
  };
  return sign === "!=" ? not(test) : test;
};

/** One of a few names; each stands for what `is` can compare. */
const choice = <T>(names: Record<string, T>, is: (at: Subject, wanted: T) => boolean): Field => (value, sign) => {
  if (!Object.hasOwn(names, value)) return null;
  const test: Test = (at) => is(at, names[value]);
  return sign === "!=" ? not(test) : test;
};

/** { a: "x y" } → { x: "a", y: "a" }: how names and their short forms are written down below */
function spelled<K extends string>(lists: Record<K, string>): Record<string, K> {
  return Object.fromEntries((Object.entries(lists) as [K, string][]).flatMap(([meaning, names]) => names.split(" ").map((name) => [name, meaning])));
}

// ── the fields ─────────────────────────────────────────────────────────────

const STATUS: Record<string, number[]> = {
  ranked: [1], r: [1], approved: [2], a: [2], qualified: [3], q: [3], loved: [4], l: [4], pending: [0], p: [0], wip: [-1], w: [-1],
  graveyard: [-2], g: [-2], none: [-3], modified: [-4], local: [-3, -4], unranked: [0, -1, -2, -3], u: [0, -1, -2, -3],
};
const RULESETS = spelled({ 0: "osu o std standard 0", 1: "taiko t 1", 2: "catch c ctb fruits 2", 3: "mania m 3" });
const CHART_PATTERNS = spelled({
  stream: "stream streams", jumpstream: "jumpstream js", handstream: "handstream hs", chordjack: "chordjack chordjacks cj",
  jacks: "jacks jack jackhammer", ln: "ln lns longnote longnotes", stamina: "stamina stam",
});
const SKILLSETS = spelled({
  stream: "stream streams", jumpstream: "jumpstream js", handstream: "handstream hs", stamina: "stamina stam",
  jackspeed: "jackspeed jack jacks speedjack", chordjack: "chordjack chordjacks cj", technical: "technical tech",
});

/** lazer's ranks from F to SS; a silver one counts like its gold one */
const GRADE_OF_RANK: Record<number, number> = { [-1]: 0, 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 5, 6: 6, 7: 6 };
const GRADES: Record<string, number> = { f: 0, d: 1, c: 2, b: 3, a: 4, s: 5, sh: 5, ss: 6, x: 6, xh: 6 };
const gradeOf = (map: MapRow): number | undefined => map.best && (GRADE_OF_RANK[map.best.rank] ?? 0);

/** No play at all is below every grade. */
const grade: Field = (value, sign) => {
  const wanted = GRADES[value];
  return wanted === undefined ? null : ({ map }) => inOrder(gradeOf(map) ?? -1, sign, wanted, 0);
};

/** A dan is as wide as the space to the next; "gamma high" is only the upper part of one. */
const dan: Field = (value, sign) => {
  // long note dans are on a scale of their own: their names are compared
  const wanted = /\bln\b/.test(value) ? null : danNumber(value);
  if (wanted === null) return words(({ map }) => map.dan?.toLowerCase())(value, sign);
  const reach = /\b(low|mid|high)\b/.test(value) ? 0.1 : 0.5;
  return ({ map }) => {
    const x = map.dan === undefined ? null : (map.danValue ?? danNumber(map.dan));
    if (x === null) return sign === "!=";
    const [below, above] = [x < wanted - reach, x >= wanted + reach];
    switch (sign) {
      case "<": return below;
      case "<=": return !above;
      case ">": return above;
      case ">=": return !below;
      default: return Math.abs(x - wanted) < reach === (sign !== "!=");
    }
  };
};

const DAY = 24 * 60 * 60 * 1000;
const daysSince = (then: number | undefined, now: number): number => (then ? (now - then) / DAY : Infinity);

/** played=no, or how many days ago: played<7 */
const played: Field = (value, sign) => {
  const asked = /^(yes|y|true)$/.test(value) ? true : /^(no|n|false|never)$/.test(value) ? false : null;
  if (asked === null) return amount(({ map, now }) => daysSince(map.played, now))(value, sign);
  return ({ map }) => !!map.played === (asked === (sign !== "!="));
};

const perSecond = (map: MapRow): number => (map.length ? map.objects / (map.length / 1000) : 0);
const holdShare = (map: MapRow): number => (map.objects ? map.holds / map.objects : 0);

const FIELDS: [names: string, field: Field][] = [
  ["sr star stars", amount(({ map }) => map.sr)],
  ["bpm", amount(({ map }) => map.bpm)],
  ["length len time drain", amount(({ map }) => map.length / 1000, { read: seconds })],
  ["od", amount(({ map }) => map.od)],
  ["hp", amount(({ map }) => map.hp)],
  ["ar", amount(({ map }) => map.ar)],
  ["cs", amount(({ map }) => map.cs)],
  ["keys key k", amount(({ map }) => (map.mode === 3 ? Math.round(map.cs) : undefined), { exact: true })],
  ["objects notes objs", amount(({ map }) => map.objects)],
  ["ln lns holds", amount(({ map }) => holdShare(map) * 100)],
  ["nps", amount(({ map }) => perSecond(map))],
  ["peak peaknps", amount(({ map }) => map.peak)],
  ["dt dtsr dtstars", amount(({ map }) => map.srDt)],
  ["ht htsr htstars", amount(({ map }) => map.srHt)],
  ["msd etterna", amount(({ map }) => map.msd)],
  ["plays playcount", amount(({ map }) => map.best?.plays ?? 0)],
  ["acc accuracy", amount(({ map }) => (map.best?.acc ?? 0) * 100)],
  ["added", amount(({ set, now }) => daysSince(set.added, now))],
  ["year ranked", amount(({ set }) => (set.ranked ? new Date(set.ranked).getFullYear() : undefined))],
  ["setid set beatmapsetid", amount(({ set }) => set.onlineId ?? -1, { exact: true })],
  ["mapid id beatmapid", amount(({ map }) => map.onlineId ?? -1, { exact: true })],
  ["played lastplayed", played],
  ["grade rank", grade],
  ["dan tier", dan],
  ["title", words(({ text }) => text.title)],
  ["artist", words(({ text }) => text.artist)],
  ["creator mapper author", words(({ text }) => text.creator)],
  ["source", words(({ text }) => text.source)],
  ["tags tag", words(({ text }) => text.tags)],
  ["diff difficulty version", words(({ name }) => name)],
  ["category cat", words(({ map }) => map.category?.toLowerCase())],
  ["status s", choice(STATUS, ({ map }, any) => any.includes(map.status))],
  ["mode m ruleset", choice(RULESETS, ({ map }, mode) => map.mode === Number(mode))],
  ["pattern patterns skill style", choice(CHART_PATTERNS, ({ map }, name) => !!map.patterns?.split(" ").includes(name))],
  ["skillset msdskill", choice(SKILLSETS, ({ map }, name) => map.msdSkill === name)],
  ["game client from", choice({ lazer: "lazer", stable: "stable" }, ({ set }, game) => (set.from ?? "lazer") === game)],
];
const FIELD_BY_NAME = new Map(FIELDS.flatMap(([names, field]) => names.split(" ").map((name, _, all) => [name, { key: all[0], field }] as const)));

// ── reading a search ───────────────────────────────────────────────────────

export interface Condition {
  /** the field's first name, whichever was typed */
  key: string;
  test: Test;
}
export interface ParsedQuery {
  terms: string[];
  excluded: string[];
  conds: Condition[];
}

/** Splits at spaces outside of quotes. */
function pieces(input: string): string[] {
  const out: string[] = [];
  let piece = "";
  let quoted = false;
  for (const c of input) {
    if (c === '"') quoted = !quoted;
    if (quoted || !/\s/.test(c)) piece += c;
    else if (piece) {
      out.push(piece);
      piece = "";
    }
  }
  return piece ? [...out, piece] : out;
}

function readCondition(piece: string): Condition | null {
  const name = /^[a-z]+/i.exec(piece)?.[0] ?? "";
  const known = FIELD_BY_NAME.get(name.toLowerCase());
  const rest = piece.slice(name.length);
  const typed = SIGNS.find((s) => rest.startsWith(s));
  if (!known || !typed) return null;
  const sign: Sign = typed === ":" ? "=" : typed;
  const value = rest.slice(typed.length).toLowerCase();
  // a comma in quotes is part of the text
  const values = value.includes('"') ? [value.replaceAll('"', "")] : value.split(",").filter(Boolean);
  const tests = values.map((v) => known.field(v, sign));
  if (!tests.length || !values[0] || tests.includes(null)) return null;
  const all = tests as Test[];
  const test: Test = all.length === 1 ? all[0] : sign === "!=" ? (at) => all.every((one) => one(at)) : (at) => all.some((one) => one(at));
  return { key: known.key, test };
}

export function parseQuery(input: string): ParsedQuery {
  const query: ParsedQuery = { terms: [], excluded: [], conds: [] };
  for (const piece of pieces(input)) {
    const cond = readCondition(piece);
    if (cond) {
      query.conds.push(cond);
      continue;
    }
    const out = /^-./.test(piece);
    const text = piece.slice(out ? 1 : 0).replaceAll('"', "").trim().toLowerCase();
    if (text) query[out ? "excluded" : "terms"].push(text);
  }
  return query;
}

// ── filtering ──────────────────────────────────────────────────────────────

/** Everything a view narrows the library by. Smart collections keep it as JSON (lib/collections). */
export interface FilterState {
  text: string;
  /** a ruleset, or -1 */
  mode: number;
  /** osu!mania's key counts */
  keys: number[];
  srMin: number;
  srMax: number;
  bpmMin: number;
  bpmMax: number;
  /** seconds */
  lengthMin: number;
  lengthMax: number;
  status: number[];
  played: "any" | "played" | "unplayed";
  /** difficulties hidden in osu! as well */
  showHidden: boolean;
}

export const DEFAULT_FILTER: FilterState = {
  text: "", mode: -1, keys: [], status: [], played: "any", showHidden: false,
  srMin: 0, srMax: Infinity, bpmMin: 0, bpmMax: Infinity, lengthMin: 0, lengthMax: Infinity,
};

export interface SetResult {
  set: number;
  /** its difficulties that fit, in the set's own order */
  maps: number[];
}
export interface FilterResult {
  sets: SetResult[];
  mapCount: number;
}

/** The parts of a filter that are set, as one test each. */
function filterTests(f: FilterState): Test[] {
  const tests: Test[] = [];
  const within = (min: number, max: number, get: (map: MapRow) => number) => {
    if (min > 0 || max < Infinity) tests.push(({ map }) => get(map) >= min && get(map) <= max);
  };
  if (!f.showHidden) tests.push(({ map }) => !map.hidden);
  if (f.mode >= 0) tests.push(({ map }) => map.mode === f.mode);
  if (f.keys.length) tests.push(({ map }) => map.mode === 3 && f.keys.includes(Math.round(map.cs)));
  if (f.status.length) tests.push(({ map }) => f.status.includes(map.status));
  if (f.played !== "any") tests.push(({ map }) => (!!map.played || !!map.best) === (f.played === "played"));
  within(f.srMin, f.srMax, (map) => map.sr);
  within(f.bpmMin, f.bpmMax, (map) => map.bpm);
  within(f.lengthMin, f.lengthMax, (map) => map.length / 1000);
  return tests;
}

/** What fits the filter; with `restrict`, only out of these difficulties. */
export function filterLibrary(index: LibIndex, filter: FilterState, restrict?: ReadonlySet<number>): FilterResult {
  const { snap } = index;
  const now = Date.now();
  const query = parseQuery(filter.text);
  const tests = [...filterTests(filter), ...query.conds.map((c) => c.test)];
  const result: FilterResult = { sets: [], mapCount: 0 };
  snap.sets.forEach((set, i) => {
    const text = index.sets[i];
    if (query.excluded.some((word) => text.any.includes(word))) return;
    // what the set itself doesn't have can still be in a difficulty's name
    const missing = query.terms.filter((word) => !text.any.includes(word));
    const maps = set.maps.filter((m) => {
      const name = index.names[m];
      if (restrict && !restrict.has(m)) return false;
      if (!missing.every((word) => name.includes(word)) || query.excluded.some((word) => name.includes(word))) return false;
      const at: Subject = { map: snap.maps[m], set, text, name, now };
      return tests.every((test) => test(at));
    });
    if (!maps.length) return;
    result.sets.push({ set: i, maps });
    result.mapCount += maps.length;
  });
  return result;
}

// ── ordering ───────────────────────────────────────────────────────────────

const OF_SET = {
  added: (set: SetRow) => set.added ?? 0,
  ranked: (set: SetRow) => set.ranked ?? 0,
  title: (set: SetRow) => set.title,
  artist: (set: SetRow) => set.artist,
  creator: (set: SetRow) => set.creator,
};
/** of its difficulties a set has the one furthest in the direction it's sorted */
const OF_MAP = {
  sr: (map: MapRow) => map.sr,
  bpm: (map: MapRow) => map.bpm,
  length: (map: MapRow) => map.length,
  played: (map: MapRow) => map.played ?? 0,
  plays: (map: MapRow) => map.best?.plays ?? 0,
  peak: (map: MapRow) => map.peak ?? -1,
  msd: (map: MapRow) => map.msd ?? -1,
};
export type SetSort = keyof typeof OF_SET | keyof typeof OF_MAP;

/** What a set is sorted by. */
export function sortValue(snap: Snapshot, { set, maps }: SetResult, by: SetSort, desc: boolean): number | string {
  if (by in OF_SET) return OF_SET[by as keyof typeof OF_SET](snap.sets[set]);
  const get = OF_MAP[by as keyof typeof OF_MAP];
  return maps.map((m) => get(snap.maps[m])).reduce((a, b) => (desc ? Math.max(a, b) : Math.min(a, b)));
}

const alphabet = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Orders sets in place; equal ones stay in the library's order. */
export function sortSets(index: LibIndex, results: SetResult[], by: SetSort, desc: boolean): SetResult[] {
  const values = new Map(results.map((r) => [r, sortValue(index.snap, r, by, desc)]));
  const way = desc ? -1 : 1;
  return results.sort((a, b) => {
    const [x, y] = [values.get(a)!, values.get(b)!];
    const order = typeof x === "string" ? alphabet.compare(x, y as string) : x - (y as number);
    return order * way || a.set - b.set;
  });
}
