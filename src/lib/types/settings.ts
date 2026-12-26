/* settings.ts: everything that can be set. Rust keeps it (src-tauri/src/settings.rs); `ui` it only stores. What
 * may be missing came later than the settings of some players. */
import type { CompanionPrefs } from "../companion";
import type { HudPrefs } from "../hud-layout";

export interface Settings {
  /** where osu! is, if it isn't where it usually is */
  lazerPath: string | null;
  lazerAppPath?: string | null;
  stablePath: string | null;
  tosuPath: string | null;
  useStable: boolean;
  /** beatmaps may be put into osu!stable's folder */
  stableImport: boolean;
  /** the library is read again when osu! has something new */
  autoRescan: boolean;
  /** the terms were shown, and accepted: api.setOnline changes that */
  termsAsked: boolean;
  online: boolean;
  ui: Partial<UiPrefs>;
}

export interface UiPrefs {
  // ── looks ──
  /** without one it's the computer's language */
  lang?: "en" | "de";
  theme: "dark" | "oled" | "light";
  /** from the picture of what one looks at or hears, or `accent` */
  accentMode: "dynamic" | "fixed";
  accent: string;
  /** that picture, very soft, behind everything */
  ambient: boolean;
  reduceMotion: boolean;
  /** titles in the letters of their language */
  unicode: boolean;
  compact?: boolean;
  /** 1 is as it's meant */
  textSize?: number;
  /** stronger text and lines */
  contrast?: boolean;
  /** blue and orange for better and worse */
  colorBlind?: boolean;

  // ── the library ──
  /** the ruleset shown, -1 is all; and of osu!mania's keys only these */
  mode: number;
  keys: number[];
  layout: LibraryLayout;
  coverSize: CoverSize;
  sort: string;
  sortDesc: boolean;
  /** suggestions are only from the library, not from all there is on osu! */
  onlyMine?: boolean;

  // ── the music ──
  /** 0 to 1 */
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  skipSilence: boolean;
  /** seconds */
  fadeIn: number;
  fadeOut: number;
  /** on unless it's false */
  controller?: boolean;
  /** what fullscreen showed last */
  fullscreenMode: "visual" | "field";
  visualizer: VisPrefs;

  // ── the playfield ──
  /** null is what osu!lazer has */
  scrollSpeed: number | null;
  playfieldSkin: string | null;
  /** by ruleset ("0" to "3") */
  modeSkins: Record<string, string>;
  /** a skin put together from several */
  skinMix?: Record<"base" | "circles" | "cursor" | "sounds", string>;
  hitsoundVolume: number;
  /** how much of the picture is seen behind it, 0 to 1 */
  fieldCover: number;
  /** the things next to it */
  fieldSide: boolean;

  // ── next to osu! ──
  /** what Play starts */
  launchClient: "lazer" | "stable";
  /** a play's score opens after it */
  scoreAuto: boolean;
  /** with tosu: do what osu! does, also in song select; and start tosu for it */
  followOsu: boolean;
  followSelect: boolean;
  tosuAutostart: boolean;
  /** on unless it's false */
  breakReminder?: boolean;
  notifications?: boolean;
  /** closing the window doesn't end osu!mate */
  tray?: boolean;
  companion: boolean;
  companionWindow?: Partial<CompanionPrefs>;
  /** the collection it goes through: "f:…" is one of osu!mate's, "l:…" one of osu!lazer's */
  companionPool: string | null;
  heart: { id: string | null; name: string | null };
  discord: boolean;
  discordPulse: boolean;
  /** top plays, down to a place, are posted to a Discord channel */
  webhook?: { on: boolean; url: string; top: number };
  obs: ObsPrefs;
  /** maps from the chat within these limits; 0 is none */
  twitch?: { on: boolean; channel: string; min: number; max: number; minutes: number };

  /** by the chart's key: they don't count for skills */
  skillsLeftOut: Record<string, LeftOutChart>;

  // ── what was done once ──
  defaultsApplied: boolean;
  pingNoticed: boolean;
}

export type AccentMode = UiPrefs["accentMode"];
export type LibraryLayout = "grid" | "wall" | "list";
export type CoverSize = "small" | "medium" | "large";
export type RepeatMode = "off" | "all" | "one";
/** With its name, as the map can be deleted. */
export interface LeftOutChart {
  name: string;
  at: number;
}

export type VisStyle = "spectrum" | "ring" | "wave" | "stars" | "stage" | "hifi" | "aurora" | "tunnel";

/** What's from 0 to 1 is so from little to much. */
export interface VisPrefs {
  style: VisStyle;
  /** a new style for each song */
  shuffle?: boolean;
  colors: "cover" | "accent" | "own";
  /** one of the pairs there are; -1 is `ownPair` */
  own: number;
  ownPair?: { a: string; b: string };

  background: "blur" | "art" | "black";
  blur: number;
  dim: number;
  video: boolean;
  storyboard: boolean;
  title: boolean;

  bars: number;
  /** the low notes in the middle */
  mirror: boolean;
  /** how fast it follows the music, how much of it it shows, how much the beat does */
  reaction: number;
  sensitivity: number;
  pulse: number;
  kiai: boolean;
  flashes: "off" | "soft" | "full";
  /** ms the picture is later than the sound */
  offset: number;

  /** it answers to what one does in osu!, and shows the combo, accuracy and pp */
  react: boolean;
  stats: boolean;
}

export interface ObsPrefs {
  /** the pages for OBS are there */
  serve: boolean;
  /** osu!mate talks to OBS itself */
  connect: boolean;
  host: string;
  port: number;
  /** what scene to show when; without a name none */
  scenes: { on: boolean } & Record<"select" | "play" | "results" | "closed", string>;
  /** what to keep a clip of, and whether to name it and set a marker */
  clips: Record<"on" | "fc" | "best" | "close" | "marker" | "rename", boolean>;
  /** nothing before this is of the session */
  sessionFrom: number;
  hud: HudPrefs;
  /** the keys osu! is played with are read, to show them */
  keys?: boolean;
}
