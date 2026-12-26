/* tosu.ts: what's going on in osu!, from tosu (tosu.app), a program beside osu! that reads it and tells it
 * around several times a second. Here its messages are taken apart, and what time it is in the song
 * between two of them is worked out. What osu!mate does with it is in tosu-follow.ts. */

/** The screens of osu!, by tosu's numbers. */
export const STATE = { menu: 0, edit: 1, play: 2, selectEdit: 4, selectPlay: 5, resultScreen: 7 } as const;

/** One message. Accuracies and health are in percent, times are ms in the song. */
export interface TosuNow {
  /** "lazer" or "stable" */
  client: string;
  state: number;

  /** the difficulty: its chart's MD5 ("" for none), and osu!'s numbers (0 for one that isn't there) */
  md5: string;
  beatmapId: number;
  setId: number;
  title: string;
  artist: string;
  version: string;
  mode: number;
  /** in osu!mania */
  keys: number | null;
  firstObject: number | null;
  lastObject: number | null;
  mapCombo: number | null;

  /** where the song is, and whether it stands still: that's the pause menu, but loading as well */
  live: number;
  paused: boolean;
  inBreak: boolean;
  /** how fast it is, and whether it sounds higher for that */
  rate: number;
  pitch: boolean;

  play: TosuPlay;
  /** on the results' screen */
  results: TosuResults | null;
}

/** How a play is going. Outside of one there are zeros. */
export interface TosuPlay {
  /** whose it is: somebody else's in a replay. And who's at the computer */
  player: string;
  me: string;
  /** "HDDT", and one by one */
  mods: string;
  modList: string[];
  score: number;
  accuracy: number;
  pp: number | null;
  rank: string;
  combo: number;
  maxCombo: number;
  /** in osu!taiko it fills up instead */
  health: number | null;
  failed: boolean;
  judges: Judges;
  /** everything judged by now */
  hits: number;
  misses: number;
  /** the combo went, but on a slider */
  breaks: number;
}
/** How often there was each; in osu!mania geki is the best and katu a 200. */
export type Judges = Record<"geki" | "n300" | "katu" | "n100" | "n50" | "miss", number>;

export interface TosuResults {
  scoreId: number;
  rank: string;
  accuracy: number;
  score: number;
  maxCombo: number;
  pp: number | null;
}

/** Reads things out of something unknown by their path: "play.combo.max". */
class Reader {
  constructor(private readonly from: unknown) {}
  get(path: string): unknown {
    return path.split(".").reduce<unknown>((at, name) => (at && typeof at === "object" ? (at as Record<string, unknown>)[name] : undefined), this.from);
  }
  maybe(path: string): number | null {
    const value = this.get(path);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  number(path: string): number {
    return this.maybe(path) ?? 0;
  }
  text(path: string): string {
    const value = this.get(path);
    return typeof value === "string" ? value : "";
  }
  is(path: string): boolean {
    return this.get(path) === true;
  }
  list(path: string): Reader[] {
    const value = this.get(path);
    return Array.isArray(value) ? value.map((one) => new Reader(one)) : [];
  }
}

const MANIA = 3;
const MOST_KEYS = 20;

function readKeys(message: Reader): number | null {
  const keys = message.maybe("beatmap.stats.cs.converted") ?? message.number("beatmap.stats.cs.original");
  return keys >= 1 && keys <= MOST_KEYS ? Math.round(keys) : null;
}

function readPlay(message: Reader, mods: Reader[]): TosuPlay {
  const hit = (name: string): number => message.number(`play.hits.${name}`);
  const judges = { geki: hit("geki"), n300: hit("300"), katu: hit("katu"), n100: hit("100"), n50: hit("50"), miss: hit("0") };
  return {
    player: message.text("play.playerName"),
    me: message.text("profile.name"),
    mods: message.text("play.mods.name"),
    modList: mods.map((mod) => mod.text("acronym")).filter(Boolean),
    score: message.number("play.score"),
    accuracy: message.number("play.accuracy"),
    pp: message.maybe("play.pp.current"),
    rank: message.text("play.rank.current"),
    combo: message.number("play.combo.current"),
    maxCombo: message.number("play.combo.max"),
    health: message.maybe("play.healthBar.normal"),
    failed: message.is("play.failed"),
    judges,
    hits: Object.values(judges).reduce((sum, count) => sum + count, 0),
    misses: judges.miss,
    breaks: hit("sliderBreaks"),
  };
}

function readResults(message: Reader): TosuResults | null {
  const at = (name: string): number => message.number(`resultsScreen.${name}`);
  if (at("scoreId") <= 0) return null;
  return {
    scoreId: at("scoreId"),
    rank: message.text("resultsScreen.rank"),
    accuracy: at("accuracy"),
    score: at("score"),
    maxCombo: at("maxCombo"),
    pp: message.maybe("resultsScreen.pp.current"),
  };
}

/** Takes a message apart; null if it's something else. */
export function readTosu(from: unknown): TosuNow | null {
  const message = new Reader(from);
  const live = message.maybe("beatmap.time.live");
  if (live === null) return null;
  const mods = message.list("play.mods.array");
  const rate = message.number("play.mods.rate");
  const mode = message.maybe("play.mode.number") ?? message.number("beatmap.mode.number");
  return {
    client: message.text("client"),
    state: message.maybe("state.number") ?? -1,
    md5: message.text("beatmap.checksum").toLowerCase(),
    beatmapId: Math.max(message.number("beatmap.id"), 0),
    setId: Math.max(message.number("beatmap.set"), 0),
    title: message.text("beatmap.title"),
    artist: message.text("beatmap.artist"),
    version: message.text("beatmap.version"),
    mode,
    keys: mode === MANIA ? readKeys(message) : null,
    firstObject: message.maybe("beatmap.time.firstObject"),
    lastObject: message.maybe("beatmap.time.lastObject"),
    mapCombo: message.maybe("beatmap.stats.maxCombo"),
    live,
    paused: message.is("game.paused"),
    inBreak: message.is("beatmap.isBreak"),
    rate: rate > 0 ? rate : 1,
    pitch: mods.some((mod) => ["NC", "DC"].includes(mod.text("acronym")) || mod.is("settings.adjust_pitch")),
    play: readPlay(message, mods),
    results: readResults(message),
  };
}

// ── what time it is ──

/** ms the time may stay the same; after that the song isn't going */
export const STALL = 400;

/** The song's time between messages, which come far too seldom to move something by. */
export class TosuClock {
  private last: { live: number; rate: number } | null = null;
  /** when it was seen to move, in the caller's time */
  private moved = -Infinity;

  update(live: number, rate: number, now: number): void {
    if (this.last && this.last.live !== live) this.moved = now;
    this.last = { live, rate };
  }
  reset(): void {
    this.last = null;
    this.moved = -Infinity;
  }
  running(now: number): boolean {
    return now - this.moved < STALL;
  }
  /** NaN as long as nothing's known. */
  at(now: number): number {
    if (!this.last) return NaN;
    return this.last.live + (this.running(now) ? (now - this.moved) * this.last.rate : 0);
  }
}

/** ms from the song's beginning in which a map starts */
export const NEAR_START = 3000;
/** ms back that are more than an inaccuracy */
const BACK = 300;

/** The song is back at its beginning. Before the first note osu!lazer's time can be below 0. */
export const backToStart = (live: number, before: number): boolean => live < 0 || (live < NEAR_START && before - live > BACK);

/** ms after which a start is taken for over in any case */
export const HOLD_MAX = 10_000;

/**
 * Knows when a map that was started really begins. While it loads the menu's music plays on, so the time
 * is somewhere in the song; then it goes back to the beginning, stays there a moment, and moves.
 */
export class StartHold {
  private waiting: "for the beginning" | "to move" | null = null;
  private until = 0;
  private before = 0;

  get on(): boolean {
    return !!this.waiting;
  }
  /** `before` is the time in this song just before, if it was on already. */
  begin(live: number, before: number | null, now: number): void {
    this.until = now + HOLD_MAX;
    this.before = live;
    const there = before === null ? live < NEAR_START : backToStart(live, before);
    this.waiting = there ? "to move" : "for the beginning";
  }
  update(live: number, now: number): void {
    if (now > this.until || (this.waiting === "to move" && live > this.before)) this.clear();
    else if (this.waiting === "for the beginning" && backToStart(live, this.before)) this.waiting = "to move";
    this.before = live;
  }
  clear(): void {
    this.waiting = null;
  }
}
