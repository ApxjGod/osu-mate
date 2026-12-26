/* storyboard.ts: reads a beatmap's storyboard and tells where each of its pictures is at a moment.
 *
 * What's in the .osb is under what's in the difficulty itself. Like in osu!, something has the value it
 * starts with even before that, and keeps the last one; a picture is there from its first command to its
 * last. What only happens on a hitsound or a fail isn't played. */
import { eased } from "./easings";

export const LAYERS = ["background", "fail", "pass", "foreground", "overlay"] as const;
type Layer = (typeof LAYERS)[number];

/** One change of a value, in ms of the song. */
export interface Change {
  start: number;
  end: number;
  from: number;
  to: number;
  easing: number;
}
/** Changes one after another. */
export type Track = Change[];
type Moment = Pick<Change, "start" | "end">;

const VALUES = ["x", "y", "size", "width", "height", "turn", "alpha", "red", "green", "blue"] as const;
type Value = (typeof VALUES)[number];
const SWITCHES = { H: "mirrored", V: "upsideDown", A: "additive" } as const;
type Switch = (typeof SWITCHES)[keyof typeof SWITCHES];

/** Which values a command changes. */
const COMMANDS: Record<string, readonly Value[]> = {
  F: ["alpha"],
  M: ["x", "y"],
  MX: ["x"],
  MY: ["y"],
  S: ["size"],
  V: ["width", "height"],
  R: ["turn"],
  C: ["red", "green", "blue"],
};

/** the places of a picture that can be its middle, in the order osu! numbers them: across and down, 0 to 1 */
const ANCHORS: [name: string, across: number, down: number][] = [
  ["topleft", 0, 0],
  ["centre", 0.5, 0.5],
  ["centreleft", 0, 0.5],
  ["topright", 1, 0],
  ["bottomcentre", 0.5, 1],
  ["topcentre", 0.5, 0],
  ["custom", 0, 0],
  ["centreright", 1, 0.5],
  ["bottomleft", 0, 1],
  ["bottomright", 1, 1],
];

/** How a picture looks at a moment. */
export type Pose = Record<Exclude<Value, "size">, number> & Record<Switch, boolean> & { picture: string };

/** The number of an animation's picture goes before the ending: "run.png" is "run0.png", "run1.png"… */
export const numbered = (name: string, number: number): string => name.replace(/(\.[^./]*)?$/, (ending) => number + ending);

/** The value of a track at a moment; `otherwise` if nothing ever changes it. */
export function valueAt(track: Track | undefined, ms: number, otherwise: number): number {
  if (!track?.length) return otherwise;
  // the last one that has begun
  let [begun, later] = [0, track.length];
  while (later - begun > 1) {
    const middle = (begun + later) >> 1;
    if (track[middle].start <= ms) begun = middle;
    else later = middle;
  }
  const { start, end, from, to, easing } = track[begun];
  if (ms < start) return from;
  return ms < end ? from + (to - from) * eased(easing, (ms - start) / (end - start)) : to;
}

export class Sprite {
  readonly tracks: Partial<Record<Value, Track>> = {};
  readonly switches: Record<Switch, Moment[]> = { mirrored: [], upsideDown: [], additive: [] };
  start = Infinity;
  end = -Infinity;

  constructor(
    readonly layer: Layer,
    /** the picture's name as `plainName` has it */
    readonly name: string,
    readonly anchor: readonly [across: number, down: number],
    private readonly place: { x: number; y: number },
    private readonly film: { pictures: number; each: number; once: boolean } | null,
  ) {}

  /** All its commands are known. False if it's never there. */
  settle(): boolean {
    const all: Moment[][] = [...Object.values(this.tracks), ...Object.values(this.switches)];
    for (const moments of all) {
      moments.sort((a, b) => a.start - b.start);
      for (const { start, end } of moments) {
        this.start = Math.min(this.start, start);
        this.end = Math.max(this.end, end);
      }
    }
    // before it's faded in there's nothing to see
    const appears = this.tracks.alpha?.[0];
    if (appears?.from === 0) this.start = Math.max(this.start, appears.start);
    return !!this.name && this.start < Infinity;
  }

  /** Every picture it can show. */
  get pictures(): string[] {
    return this.film ? Array.from({ length: this.film.pictures }, (_, i) => numbered(this.name, i)) : [this.name];
  }

  private pictureAt(ms: number): string {
    if (!this.film) return this.name;
    const { pictures, each, once } = this.film;
    const shown = Math.floor((ms - this.start) / each);
    return numbered(this.name, once ? Math.min(shown, pictures - 1) : shown % pictures);
  }

  private isOn(which: Switch, ms: number): boolean {
    // one without a length stays on
    return this.switches[which].some(({ start, end }) => start <= ms && (ms < end || start === end));
  }

  /** Null while there's nothing of it to see. */
  at(ms: number): Pose | null {
    if (ms < this.start || ms > this.end) return null;
    const value = (which: Value, otherwise = 1): number => valueAt(this.tracks[which], ms, otherwise);
    const alpha = Math.min(1, value("alpha"));
    const size = value("size");
    const [width, height] = [size * value("width"), size * value("height")];
    if (alpha <= 0.001 || !width || !height) return null;
    return {
      x: value("x", this.place.x),
      y: value("y", this.place.y),
      width,
      height,
      turn: value("turn", 0),
      alpha,
      red: value("red"),
      green: value("green"),
      blue: value("blue"),
      mirrored: this.isOn("mirrored", ms),
      upsideDown: this.isOn("upsideDown", ms),
      additive: this.isOn("additive", ms),
      picture: this.pictureAt(ms),
    };
  }
}

export interface Storyboard {
  /** what's drawn first comes first */
  sprites: Sprite[];
  /** for 16:9; otherwise it's cut off at 4:3 */
  widescreen: boolean;
  /** one of its pictures is the background, so that isn't drawn as well */
  replacesBackground: boolean;
}

/** A file's name the way they're all compared. */
export const plainName = (name: string): string =>
  name
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .toLowerCase();

/** What's between the commas; there can be commas within quotes. */
const fields = (line: string): string[] => (line.includes('"') ? (line.match(/(?:"[^"]*"?|[^,"])+|(?<=,|^)(?=,|$)/g) ?? []) : line.split(",")).map((field) => field.trim());
const number = (field: string | undefined, otherwise = 0): number => {
  const value = parseFloat(field ?? "");
  return Number.isFinite(value) ? value : otherwise;
};
/** By its name or its number. */
const choice = (field: string, names: readonly string[]): number => {
  const named = names.indexOf(field.toLowerCase());
  return named < 0 ? Math.round(number(field)) : named;
};

interface Command {
  type: string;
  easing: number;
  start: number;
  end: number;
  rest: string[];
}
function command([type, easing, start, end, ...rest]: string[]): Command | null {
  if (type !== "P" && !(type in COMMANDS)) return null;
  return { type, easing: Math.round(number(easing)), start: number(start), end: number(end, number(start)), rest };
}

/** The changes one storyboard may have; loops beyond that are cut short. */
const MOST = 2_000_000;

class Reader {
  readonly sprites: Sprite[] = [];
  /** pictures on the lowest layer, also of sprites that do nothing */
  readonly lowest = new Set<string>();
  background = "";
  widescreen = false;
  private readonly variables = new Map<string, string>();
  private left = MOST;
  private sprite: Sprite | null = null;
  /** a loop's commands wait for its end; a trigger's are thrown away */
  private group: { start: number; times: number; commands: Command[] } | "trigger" | null = null;

  read(text: string, section: string): void {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith("//")) continue;
      if (/^\uFEFF?\[/.test(line)) {
        this.endSprite();
        section = line.replace("\uFEFF", "").trim();
      } else if (section === "[Events]") this.event(line);
      else if (section === "[General]") this.widescreen = /^WidescreenStoryboard\s*:\s*1\b/.test(line) || this.widescreen;
      else if (section === "[Variables]") {
        const [, name, value] = /^(\$[^=]+)=(.*)$/.exec(line) ?? [];
        if (name) this.variables.set(name.trim(), value.trim());
      }
    }
    this.endSprite();
  }

  /** `$name` can stand for anything, also for several fields. */
  private spelledOut(line: string): string {
    if (!line.includes("$")) return line;
    const longestFirst = [...this.variables].sort(([a], [b]) => b.length - a.length);
    return longestFirst.reduce((text, [name, value]) => text.replaceAll(name, () => value), line);
  }

  private event(line: string): void {
    const depth = /^[ _]*/.exec(line)![0].length;
    const parts = fields(this.spelledOut(line.slice(depth)));
    if (!depth) {
      this.endSprite();
      this.object(parts);
    } else if (!this.sprite) return;
    else if (depth > 1) {
      // without a group it belongs to nothing
      const inside = command(parts);
      if (inside && this.group && this.group !== "trigger") this.group.commands.push(inside);
    } else {
      this.endGroup();
      if (parts[0] === "T") this.group = "trigger";
      else if (parts[0] === "L") this.group = { start: number(parts[1]), times: Math.max(1, Math.round(number(parts[2], 1))), commands: [] };
      else this.apply(command(parts));
    }
  }

  private object([type, layer = "", anchor = "", name = "", x, y, pictures, each, loop = ""]: string[]): void {
    if (type === "0" || type === "Background") this.background = plainName(anchor) || this.background;
    const film = type === "6" || type === "Animation";
    if (!film && type !== "4" && type !== "Sprite") return;
    const [, across, down] = ANCHORS[choice(anchor, ANCHORS.map(([known]) => known))] ?? ANCHORS[0];
    this.sprite = new Sprite(
      LAYERS[Math.max(0, Math.min(LAYERS.length - 1, choice(layer, LAYERS)))],
      plainName(name),
      [across, down],
      { x: number(x), y: number(y) },
      film ? { pictures: Math.max(1, Math.round(number(pictures, 1))), each: Math.max(1, number(each, 1)), once: /^(loop)?once$|^1$/i.test(loop) } : null,
    );
  }

  private apply(what: Command | null, later = 0): void {
    if (!what || !this.sprite || this.left <= 0) return;
    const { type, easing, rest } = what;
    const [start, end] = [what.start + later, what.end + later];
    if (type === "P") {
      const which = SWITCHES[rest[0] as keyof typeof SWITCHES];
      if (which) this.sprite.switches[which].push({ start, end });
      this.left--;
      return;
    }
    // several goals: one after another, each taking as long
    const changed = COMMANDS[type];
    const goals = Math.floor(rest.length / changed.length);
    const whole = type === "C" ? 255 : 1;
    for (let i = 0; i < Math.min(goals, Math.max(1, goals - 1)); i++) {
      const wait = i * (end - start);
      const next = Math.min(i + 1, goals - 1);
      changed.forEach((value, k) => {
        const [from, to] = [i, next].map((goal) => number(rest[goal * changed.length + k]) / whole);
        (this.sprite!.tracks[value] ??= []).push({ start: start + wait, end: end + wait, from, to, easing });
      });
      this.left -= changed.length;
    }
  }

  /** A loop takes as long as its commands do together, and starts over then. */
  private endGroup(): void {
    const { group } = this;
    this.group = null;
    if (!group || group === "trigger" || !group.commands.length) return;
    const { start, times, commands } = group;
    const length = Math.max(...commands.map(({ end }) => end)) - Math.min(...commands.map((first) => first.start));
    for (let i = 0; i < times && this.left > 0; i++) for (const each of commands) this.apply(each, start + i * length);
  }

  private endSprite(): void {
    this.endGroup();
    const { sprite } = this;
    this.sprite = null;
    if (sprite?.layer === "background") this.lowest.add(sprite.name);
    if (sprite?.settle()) this.sprites.push(sprite);
  }
}

/** The storyboard of a difficulty, with the one its whole set shares. */
export function readStoryboard(osu: string, osb: string | null): Storyboard {
  const reader = new Reader();
  if (osb) reader.read(osb, "[Events]");
  reader.read(osu, "");
  const { sprites, widescreen, background, lowest } = reader;
  return {
    sprites: LAYERS.flatMap((layer) => sprites.filter((sprite) => sprite.layer === layer)),
    widescreen,
    replacesBackground: lowest.has(background) && !!background,
  };
}
