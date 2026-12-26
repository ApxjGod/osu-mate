/* ini.ts: reads a skin's skin.ini the way osu!lazer does (MIT, ppy Pty Ltd), down to what it does with
 * mistakes in it: a skin has to look here as it does there. */

/** osu!stable's screen is 480 high, osu!lazer's 768 */
const STABLE_HEIGHT = 480;
export const STABLE_SCALE = 1.6;
export const LATEST_VERSION = 2.7;

/** 0 to 255 each, the last how opaque it is */
export type Rgba = [red: number, green: number, blue: number, alpha: number];

/** How the skin wants osu!mania's stage for one number of keys. Sizes are osu!lazer's; heights are from the
 * bottom, but `verdict` is from the top. */
export interface ManiaLayout {
  keys: number;
  widths: number[];
  /** between each two columns */
  gaps: number[];
  /** left of each column and right of the last, not scaled */
  lines: number[];
  /** how wide the lights at a hit and at a hold are made for; 0: as wide as the column */
  hitLights: number[];
  holdLights: number[];
  hit: number;
  light: number;
  verdict: number;
  /** how thick bar lines are */
  bar: number;
  /** a line where notes are hit */
  line: boolean;
  keysUnder: boolean;
  /** pictures of a column's light in a second */
  lightRate: number;
  /** how a hold's body is made longer; null: goes by the skin's version */
  body: number | null;
  /** the width that gives notes their height; 0: the narrowest column's */
  noteWidth: number;
  colours: Map<string, Rgba>;
  pictures: Map<string, string>;
}

/** The one way to make a body longer that isn't a repeated picture. */
export const STRETCHED = 0;
const BODIES: Record<string, number> = { Stretch: STRETCHED, RepeatTop: 2, RepeatBottom: 3, RepeatTopAndBottom: 4 };

export interface SkinIni {
  /** 1 if it doesn't say */
  version: number;
  /** everything it sets except colours */
  config: Map<string, string>;
  mania: Map<number, ManiaLayout>;
  /** the combo's colours in the order they're in */
  combo: Rgba[];
  /** and all others */
  colours: Map<string, Rgba>;
}

export function maniaLayout(keys: number): ManiaLayout {
  if (!Number.isInteger(keys) || keys < 1) throw new RangeError(`osu!mania with ${keys} keys`);
  const each = (value: number, count = keys): number[] => Array.from({ length: count }, () => value);
  return {
    keys,
    widths: each(30 * STABLE_SCALE),
    gaps: each(0, keys - 1),
    lines: each(2, keys + 1),
    hitLights: each(0),
    holdLights: each(0),
    hit: fromTop(402),
    light: fromTop(413),
    verdict: 300 * STABLE_SCALE,
    bar: 1.2,
    line: true,
    keysUnder: false,
    lightRate: 60,
    body: null,
    noteWidth: 0,
    colours: new Map(),
    pictures: new Map(),
  };
}

// ── values ───────────────────────────────────────────────────────────────────

const fromTop = (y: number): number => (STABLE_HEIGHT - y) * STABLE_SCALE;

const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
const WHOLE = /^[+-]?\d+$/;

function read(value: string, pattern: RegExp): number {
  if (!pattern.test(value)) throw new SyntaxError(`"${value}" isn't a number`);
  return Number(value);
}
const whole = (value: string): number => read(value.trim(), WHOLE);
/** commas before its point are fine */
const decimal = (value: string): number => read(value.trim().replace(/^[+-]?\d[\d,]*/, (digits) => digits.replaceAll(",", "")), DECIMAL);

function colour(value: string): Rgba {
  const parts = value.split(",");
  if (parts.length !== 3 && parts.length !== 4) throw new SyntaxError(`"${value}" isn't a colour`);
  const [red, green, blue, alpha = 255] = parts.map(whole);
  for (const part of [red, green, blue, alpha]) if (part < 0 || part > 255) throw new RangeError(`"${value}" isn't a colour`);
  return [red, green, blue, alpha];
}

/** Puts numbers into a list that's already as long as it gets. What isn't one counts as 0. */
function fill(list: number[], value: string, scale = STABLE_SCALE): void {
  for (const [i, part] of value.split(",").slice(0, list.length).entries()) {
    list[i] = DECIMAL.test(part.trim()) ? Number(part) * scale : 0;
  }
}

function setting(line: string): [name: string, value: string] {
  const [name, ...rest] = line.split(":");
  return [name.trim(), rest.join(":").trim()];
}

// ── osu!mania ────────────────────────────────────────────────────────────────

const SETTINGS: Record<string, (layout: ManiaLayout, value: string) => void> = {
  ColumnWidth: (layout, value) => fill(layout.widths, value),
  ColumnSpacing: (layout, value) => fill(layout.gaps, value),
  ColumnLineWidth: (layout, value) => fill(layout.lines, value, 1),
  LightingNWidth: (layout, value) => fill(layout.hitLights, value),
  LightingLWidth: (layout, value) => fill(layout.holdLights, value),
  HitPosition: (layout, value) => (layout.hit = fromTop(Math.min(STABLE_HEIGHT, Math.max(STABLE_HEIGHT / 2, decimal(value))))),
  LightPosition: (layout, value) => (layout.light = fromTop(decimal(value))),
  ScorePosition: (layout, value) => (layout.verdict = decimal(value) * STABLE_SCALE),
  BarlineHeight: (layout, value) => (layout.bar = decimal(value)),
  JudgementLine: (layout, value) => (layout.line = value === "1"),
  KeysUnderNotes: (layout, value) => (layout.keysUnder = value === "1"),
  WidthForNoteHeightScale: (layout, value) => (layout.noteWidth = decimal(value) * STABLE_SCALE),
  NoteBodyStyle: (layout, value) => (layout.body = BODIES[value] ?? (WHOLE.test(value) ? Number(value) : layout.body)),
  LightFramePerSecond: (layout, value) => {
    const rate = whole(value);
    layout.lightRate = rate > 0 ? rate : 24;
  },
  // nothing here needs these, but a mistake in one counts like any other
  ColumnStart: (_, value) => decimal(value),
  ColumnRight: (_, value) => decimal(value),
  StageSeparation: (_, value) => decimal(value),
  ComboPosition: (_, value) => decimal(value),
};
const PICTURE = /^(NoteImage|KeyImage|Hit|Stage|Lighting|WarningArrow$)/;

function apply(layout: ManiaLayout, line: string): void {
  const [name, value] = setting(line);
  if (Object.hasOwn(SETTINGS, name)) SETTINGS[name](layout, value);
  else if (name.startsWith("Colour")) layout.colours.set(name, colour(value));
  else if (PICTURE.test(name)) layout.pictures.set(name, value);
}

/** One [Mania] section. Its lines wait until it says how many keys they're for. One that can't be read keeps
 * waiting, and then so does everything after it. */
class ManiaSection {
  private layout: ManiaLayout | null = null;
  private waiting: string[] = [];

  constructor(private readonly layouts: Map<number, ManiaLayout>) {}

  add(line: string): void {
    const [name, value] = setting(line);
    if (name === "Keys") {
      this.layout = maniaLayout(whole(value));
      // the first one for a number of keys counts
      if (!this.layouts.has(this.layout.keys)) this.layouts.set(this.layout.keys, this.layout);
    } else this.waiting.push(line);
    if (!this.layout) return;
    for (const held of this.waiting) apply(this.layout, held);
    this.waiting = [];
  }
}

// ── the file ─────────────────────────────────────────────────────────────────

/** what osu! files have; a number stands for one of these too, and anything else for the first */
const SECTIONS = ["General", "Editor", "Metadata", "Difficulty", "Events", "TimingPoints", "Colours", "HitObjects", "Variables", "Fonts", "CatchTheBeat", "Mania"];
const sectionOf = (name: string): string => SECTIONS.find((section, i) => section === name || (WHOLE.test(name) && i === Number(name))) ?? SECTIONS[0];

/** Does nothing if it can't be read. */
function attempt(read: () => void): void {
  try {
    read();
  } catch {
    // osu!lazer skips the line too
  }
}

export function parseSkinIni(text: string): SkinIni {
  const ini: SkinIni = { version: 1, config: new Map(), mania: new Map(), combo: [], colours: new Map() };
  let section = SECTIONS[0];
  let mania = new ManiaSection(ini.mania);

  for (const written of text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)) {
    if (!written.trim() || written.trimStart().startsWith("//")) continue;
    const line = (section === "Metadata" ? written : written.replace(/(?<=.)\/\/.*$/, "")).trimEnd();
    if (line.startsWith("[") && line.endsWith("]")) {
      section = sectionOf(line.slice(1, -1).trim());
      mania = new ManiaSection(ini.mania);
      continue;
    }
    const [name, value] = setting(line);
    if (section === "Colours" || section === "CatchTheBeat") {
      attempt(() => {
        const own = colour(value);
        if (name.startsWith("Combo")) ini.combo.push(own);
        else ini.colours.set(name, own);
      });
      continue;
    }
    if (section === "General" && name === "Version") {
      if (value === "latest") ini.version = LATEST_VERSION;
      else if (/^(\d+\.?\d*|\.\d+)$/.test(value)) ini.version = Number(value);
    } else if (name && !(section === "General" && (name === "Name" || name === "Author"))) ini.config.set(name, value);
    if (section === "Mania") attempt(() => mania.add(line));
  }
  return ini;
}
