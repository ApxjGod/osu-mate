/* format.ts: how numbers, times, names and osu!'s colours are written everywhere. */
import { lang, locale, t } from "./i18n";
import type { MapRow, SetRow } from "./types";

// ── numbers ──

const whole = new Intl.NumberFormat(locale);
export const num = (value: number): string => whole.format(value);

const decimals: Intl.NumberFormat[] = [];
/** With exactly so many decimals, and nothing between the thousands. */
export function fixed(value: number, digits: number): string {
  decimals[digits] ??= new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
  return decimals[digits].format(value);
}
/** A share of 1 in percent. */
export const pct = (share: number, digits = 2): string => fixed(share * 100, digits) + (lang === "de" ? " %" : "%");
export const stars = (rating: number): string => fixed(rating, 2);
export const bpm = (value: number): string => {
  const round = Math.round(value);
  return Math.abs(value - round) < 0.05 ? `${round}` : fixed(value, 1);
};

/** How large a file is: "812 KB", "4.6 MB". */
export function bytes(size: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0;
  for (; size >= 1000 && unit < units.length - 1; unit++) size /= 1000;
  return `${unit && size < 100 ? fixed(size, 1) : Math.round(size)} ${units[unit]}`;
}

// ── times ──

/** "3:07", "1:02:45" */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const two = (value: number): string => `${value}`.padStart(2, "0");
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, two(seconds % 60)];
  return hours ? `${hours}:${two(minutes)}:${rest}` : `${minutes}:${rest}`;
}

const ago = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
/** the seconds in each, the longest first */
const SPANS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_557_600], ["month", 2_629_800], ["week", 604_800], ["day", 86_400], ["hour", 3600], ["minute", 60],
];
/** "3 days ago" */
export function relativeTime(time: number, now = Date.now()): string {
  const seconds = (time - now) / 1000;
  const span = SPANS.find(([, length]) => Math.abs(seconds) >= length);
  return span ? ago.format(Math.round(seconds / span[1]), span[0]) : t("just now");
}

const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
export const date = (time: number): string => day.format(time);

// ── words ──

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** For text that goes into HTML. */
export const esc = (text: string | number | null | undefined): string => `${text ?? ""}`.replace(/[&<>"']/g, (sign) => ENTITIES[sign]);

export const MODE_SHORT = ["osu!", "taiko", "catch", "mania"] as const;
export const MODE_LABEL = ["osu!", "osu!taiko", "osu!catch", "osu!mania"] as const;
export const modeLabel = (mode: number, ruleset?: string): string => MODE_LABEL[mode] ?? ruleset ?? t("Custom");
/** What a difficulty is played with: "7K" in osu!mania, else the ruleset. */
export const keysOrMode = ({ mode, cs, ruleset }: MapRow): string => (mode === 3 ? `${Math.round(cs)}K` : MODE_SHORT[mode] ?? ruleset ?? "?");

/** from the status -4 on */
const STATUS = [t("Modified"), t("Local"), t("Graveyard"), t("WIP"), t("Pending"), t("Ranked"), t("Approved"), t("Qualified"), t("Loved")];
export const statusLabel = (status: number): string => STATUS[status + 4] ?? t("Local");

/** A set's name, in the letters it was given in if that's wanted and known. */
export const displayTitle = ({ title, titleUnicode }: SetRow, original: boolean): string => (original && titleUnicode) || title || titleUnicode || t("Untitled");
export const displayArtist = ({ artist, artistUnicode }: SetRow, original: boolean): string => (original && artistUnicode) || artist || artistUnicode || t("Unknown artist");

/** The analysis' tags for a chart, as one reads them. */
export const patternWords = (tags: string): string => tags.split(" ").filter(Boolean).map((tag) => (tag === "ln" ? "LN" : tag)).join(", ");
/** What kind of chart it is, in a word or two. */
export const mapPatternText = ({ category, patterns = "" }: MapRow): string => category ?? patternWords(patterns);

// ── a difficulty's figures ──

/** Of 1, how much is held: long notes, sliders. */
export const holdRatio = ({ holds, objects }: MapRow): number => (objects > 0 ? holds / objects : 0);
export const nps = ({ objects, length }: MapRow): number => (length > 0 ? (objects * 1000) / length : 0);

// ── osu!'s colours ──

/** osu!'s colours for star ratings; between them it goes over evenly to the eye. */
const SPECTRUM: [number, string][] = [
  [0.1, "4290fb"], [1.25, "4fc0ff"], [2, "4fffd5"], [2.5, "7cff4f"], [3.3, "f6f05c"], [4.2, "ff8068"],
  [4.9, "ff4e6f"], [5.8, "c645b8"], [6.7, "6563de"], [7.7, "18158e"], [9, "000000"],
];
const GAMMA = 2.2;
const light = (colour: string): number[] => colour.match(/../g)!.map((part) => (parseInt(part, 16) / 255) ** GAMMA);
const LIGHT = SPECTRUM.map(([rating, colour]) => ({ rating, light: light(colour) }));
const known = new Map<number, string>();

export function srColor(rating: number): string {
  if (rating < LIGHT[0].rating) return "#aaaaaa";
  if (rating >= 9) return "#000000";
  const key = Math.round(rating * 100);
  let colour = known.get(key);
  if (!colour) {
    const above = LIGHT.findIndex((stop) => rating <= stop.rating);
    const [from, to] = [LIGHT[Math.max(above, 1) - 1], LIGHT[Math.max(above, 1)]];
    const share = (rating - from.rating) / (to.rating - from.rating);
    const parts = from.light.map((value, i) => Math.round((value + (to.light[i] - value) * share) ** (1 / GAMMA) * 255));
    colour = `#${parts.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
    known.set(key, colour);
  }
  return colour;
}
/** What's written on such a colour. */
export const srInk = (rating: number): string => (rating < 6.5 ? "rgb(0 0 0 / .78)" : "#ffd966");
/** A star rating on its colour. The ones that are almost black get a ring ("deep"). */
export function srChip(rating: number, className = "", before = ""): string {
  const classes = ["sr-chip", className, rating >= 7.7 && "deep"].filter(Boolean).join(" ");
  return `<span class="${classes}" style="--c:${srColor(rating)};--ink:${srInk(rating)}">${before}${stars(rating)}</span>`;
}

export interface Rank {
  label: string;
  color: string;
  /** with Hidden or Flashlight */
  silver?: boolean;
}
const FAILED: Rank = { label: "F", color: "#ff5a5a" };
/** from D up, as osu!lazer counts them */
const RANKS: Rank[] = [
  { label: "D", color: "#ff5a5a" }, { label: "C", color: "#ff8e5d" }, { label: "B", color: "#e3b130" }, { label: "A", color: "#88da20" },
  { label: "S", color: "#02b5c3" }, { label: "S", color: "#c5d5dc", silver: true }, { label: "SS", color: "#de31ae" }, { label: "SS", color: "#d6d6e0", silver: true },
];
export const rankInfo = (rank: number): Rank => RANKS[rank] ?? FAILED;
