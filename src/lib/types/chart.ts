/* chart.ts: one difficulty's notes and what's known about them (src-tauri/src/charts.rs). Lists of numbers
 * have a few of them for each thing, one thing after another: "[time, lane]" is time, lane, time, lane …
 * Times are ms in the song. */

export interface ChartData {
  mode: number;
  keys: number;
  /** [time, lane, how long]; where there are no lanes it's how far right */
  notes: number[];
  /** [time, ms between beats, beats in a bar] */
  beats: number[];
  /** [from, to] */
  breaks: number[];
  kiai: number[];
  analysis: ChartAnalysis;
  /** the ruleset's own, as osu!lazer plays it */
  osu?: OsuChartData;
  taiko?: TaikoChartData;
  catch?: CatchChartData;
  // only in osu!mania
  /** star ratings from 0.5× to 2× speed, a 0.05 apart */
  stars: number[];
  report?: PatternReport;
  dan?: DanRating;
  msd?: Msd;
}

export type PatternName = "stream" | "jumpstream" | "handstream" | "chordjack" | "jacks" | "ln";

export interface ChartAnalysis {
  start: number;
  end: number;
  /** ms without the breaks */
  drain: number;
  notes: number;
  holds: number;
  /** notes in a second: on average, at most, and in every second */
  npsAvg: number;
  npsPeak: number;
  density: number[];
  /** notes without a pause */
  longestBurst: number;
  // in osu!mania
  /** notes in each lane */
  lanes: number[];
  /** how often there's one note, two, three, and more at once */
  chords: [number, number, number, number];
  /** of 1: notes in the lane of the one before */
  jackRatio: number;
  /** of 1: time something is held */
  lnTime: number;
  patterns: { pattern: PatternName; share: number }[];
  tags: string[];
  /** in every second; null if there's hardly anything */
  windows?: (PatternName | null)[];
}

// ── the rulesets' own (positions are osu!'s, 512 × 384) ──

type Colour = [red: number, green: number, blue: number];

export interface OsuChartData {
  /** 128 × this is how wide a circle is */
  scale: number;
  /** ms before its time that an object is there, and until it can be seen fully */
  preempt: number;
  fadeIn: number;
  /** [time, kind, end, x, y, combo colour, number, 1 for a new combo, a, b]. Kinds: 0 circle, 1 slider (a: which
   * of `sliders`), 2 spinner (a: turns it needs, b: turns with a bonus) */
  objects: number[];
  sliders: OsuSliderData[];
  /** Auto plays it: [time, x, y, buttons held (1 left, 2 right)] */
  frames: number[];
  /** the map's own */
  colours: Colour[];
  sliderBorder?: Colour;
  sliderTrack?: Colour;
}
export interface OsuSliderData {
  /** [x, y] */
  path: number[];
  /** times along it, and ms for each */
  spans: number;
  spanDuration: number;
  /** [time, where on it (0 to 1)] */
  ticks: number[];
}

export interface TaikoChartData {
  /** [time, kind, end, flags, a]. Kinds: 0 centre, 1 rim, 2 drum roll (a: its first of `ticks`), 3 swell (a: hits
   * it needs). Flags: 1 strong, 2 in kiai time */
  objects: number[];
  ticks: number[];
  /** ms between each roll's ticks; charts from long ago don't have it */
  spacing?: number[];
  /** [time, how fast from there] */
  scroll: number[];
  /** [time, 1 for a strong one] */
  bars: number[];
  /** Auto plays it: [time, drums hit, which object]. Drums: 1 and 2 the centre, 4 and 8 the rim, left first */
  presses: number[];
}

export interface CatchChartData {
  /** of a fruit; the catcher is twice that */
  scale: number;
  /** ms something falls */
  preempt: number;
  /** [time, kind, x, flags, object it's of, number in a shower]. Kinds: 0 fruit, 1 droplet, 2 tiny droplet, 3 banana.
   * Flags: 1 one has to hyperdash from it, 2 the last of a combo */
  objects: number[];
  /** Auto plays it: [time, x, dashing] */
  frames: number[];
  colours: Colour[];
}

// ── what it's like to play (src-tauri/src/mma, msd.rs) ──

export type CorePattern = "Stream" | "Chordstream" | "Jacks" | "Coordination" | "Density" | "Wildcard";

export interface PatternReport {
  /** in a word or two */
  category: string;
  /** notes, long notes, both at once, both by turns */
  mode: "RC" | "LN" | "HB" | "Mix";
  /** of 1 */
  lnRatio: number;
  /** ms with another scroll speed */
  svAmount: number;
  /** the most important first */
  clusters: PatternCluster[];
  /** for every second from `start` one of `labels`, or -1 */
  seconds?: number[];
  labels?: string[];
  start?: number;
}
/** All of a pattern at one speed. */
export interface PatternCluster {
  pattern: CorePattern;
  /** what it's made of, with each one's share */
  specific: [string, number][];
  /** the speed as if it were 1/4 notes; 0 if it has none */
  bpm: number;
  /** its speed changes */
  mixed: boolean;
  /** ms */
  amount: number;
}

export interface DanRating {
  /** "Gamma mid", "< Intro 1 low" */
  rc: string;
  /** the one for long notes, if there are enough */
  ln?: string;
  /** the first as a number */
  value?: number;
  /** who says so */
  by: "azusa" | "sunny";
  /** a star rating of its own */
  sunny: number;
}

/** What Etterna rates charts in. */
export type MsdSkill = "stream" | "jumpstream" | "handstream" | "stamina" | "jackspeed" | "chordjack" | "technical";
export type Msd = Record<"overall" | MsdSkill, number>;

// ── what it sounds and looks like ──

/** A file of the set, or a sound of the skin by its name. */
export type HitSample = { file: string } | { skin: string };
export interface ChartSounds {
  samples: HitSample[];
  /** [time, which of `samples`, volume in percent] */
  events: number[];
  /** what goes on for a while: [from, to, which, volume, speed at first, speed at last, when it's reached] */
  loops?: number[];
}
export interface MapVideo {
  file: string;
  /** when in the song it begins */
  offset: number;
}
export interface MapStoryboard {
  /** the texts of the difficulty and of the set's storyboard */
  osu: string;
  osb: string | null;
  /** [name, where it is under osumate://localhost/] */
  files: [string, string][];
}

// ── pp (src-tauri/src/pp.rs) ──

/** A play that could be: what wasn't hit perfectly, or only an accuracy. */
export interface PpHits {
  great?: number;
  good?: number;
  ok?: number;
  meh?: number;
  miss?: number;
  tinyMiss?: number;
  /** if not given it's as long as the misses let it be */
  combo?: number;
  /** percent */
  acc?: number;
}
export interface PpSheet {
  mode: number;
  stars: number;
  /** for a perfect play */
  max: number;
  maxCombo: number;
  /** judgements in it, without catch's tiny droplets */
  total: number;
  tiny: number;
  /** in the order they were asked for; the accuracy is of 1 */
  plays: { pp: number; acc: number }[];
}
