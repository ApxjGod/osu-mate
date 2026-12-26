/* dan.ts: osu!mania dans and the patterns of a chart, as src-tauri/src/mma works them out, put into words and numbers. */
import { t } from "./i18n";
import type { CorePattern, DanRating, PatternReport } from "./types";

// ── dans ──

/** "Gamma mid" stays; "< Intro 1 low", less than there is a dan for, is "below Intro 1". */
export function danText(label: string): string {
  const text = label.trim();
  const side = { "<": "below", ">": "above" }[text[0]];
  return side ? `${side} ${text.slice(1).trim().replace(/\s+(mid\/)?(low|mid|high)$/, "")}` : label;
}

/** A chart with long notes has a dan for them and one for the others. The one it's more about comes first. */
export function danReadings({ rc, ln }: DanRating, report?: PatternReport): { main: string; other?: string; otherKind?: "rice" | "LN" } {
  if (!ln) return { main: danText(rc) };
  const held = report && (report.mode === "LN" || report.lnRatio >= 0.5);
  return held ? { main: danText(ln), other: danText(rc), otherKind: "rice" } : { main: danText(rc), other: danText(ln), otherKind: "LN" };
}
/** The same from the library's "Gamma mid || LN 9 low", as one. */
export function shortDan(label: string, lnShare: number): string {
  const [rc, ln = ""] = label.split("||").map((part) => part.trim());
  return danText(lnShare >= 0.5 && ln ? ln : rc);
}

/** after Reform 10 */
const GREEK = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa"];
const TIERS: [RegExp, number][] = [[/\bmid\s*[/-]\s*high\b/, 0.2], [/\bmid\s*[/-]\s*low\b/, -0.2], [/\blow\b/, -0.4], [/\bhigh\b/, 0.4]];

/**
 * A dan as a number, to compare and to search: Intro 1 to 3 are -2 to 0, then Reform by its number,
 * then Alpha at 11 and so on. Low and high are up to 0.4 to the side. A bare "7" or "gamma" is read too.
 */
export function danNumber(label: string): number | null {
  const text = label.split("||")[0].trim().toLowerCase().replace(/\s+/g, " ");
  if (/[<>]/.test(text)) return null;
  const read = (pattern: RegExp): number | undefined => {
    const found = pattern.exec(text)?.[1];
    return found === undefined ? undefined : Number(found);
  };
  const intro = read(/\bintro ?([123])\b/);
  const letter = GREEK.findIndex((name) => new RegExp(`\\b${name}\\b`).test(text));
  const dan = (intro && intro - 3)
    ?? read(/\b(?:reform|rework|regular) ?(-?\d+(?:\.\d+)?)\b/)
    ?? (letter >= 0 ? letter + 11 : read(/(?:^| )(-?\d+(?:\.\d+)?)(?: |$)/));
  return dan === undefined ? null : dan + (TIERS.find(([words]) => words.test(text))?.[1] ?? 0);
}

// ── patterns ──

export const CORE_PATTERNS: Record<CorePattern, { label: string; hint: string }> = {
  Stream: { label: "Stream", hint: t("Fast single notes that never stay in one column") },
  Chordstream: { label: "Chordstream", hint: t("Streams with chords in them: jumpstream, handstream, chord trills") },
  Jacks: { label: "Jacks", hint: t("The same column twice or more in a row: minijacks, chordjacks, longjacks") },
  Coordination: { label: t("Coordination"), hint: t("Holding long notes while the others go on: column lock, shields, releases") },
  Density: { label: t("LN density"), hint: t("Many long notes one after the other, or inverse") },
  Wildcard: { label: "LN wildcard", hint: t("Long notes mixed with speed or jacks") },
};
export const MODE_LABEL: Record<PatternReport["mode"], string> = { RC: "Rice", LN: t("Long notes"), HB: t("Hybrid"), Mix: t("Mixed") };
/** ms with another scroll speed from which a chart is about that */
export const SV_AMOUNT = 2000;

/** more of them than this aren't shown */
const GROUPS = 5;

/** All there is of one core pattern, at all its speeds. */
export interface PatternGroup {
  pattern: CorePattern;
  /** ms */
  amount: number;
  /** of the speed there's most of */
  bpm: number;
  mixed: boolean;
  /** what it's made of, by share, the most first */
  specific: [string, number][];
}

export function patternGroups({ clusters }: PatternReport): PatternGroup[] {
  const patterns = [...new Set(clusters.map(({ pattern }) => pattern))].slice(0, GROUPS);
  return patterns.map((pattern) => {
    const own = clusters.filter((cluster) => cluster.pattern === pattern);
    const amount = own.reduce((sum, cluster) => sum + cluster.amount, 0);
    const { bpm, mixed } = own.reduce((most, cluster) => (cluster.amount > most.amount ? cluster : most));
    const parts = new Map<string, number>();
    for (const cluster of own) for (const [name, share] of cluster.specific) parts.set(name, (parts.get(name) ?? 0) + (amount > 0 ? (share * cluster.amount) / amount : 0));
    return { pattern, amount, bpm, mixed, specific: [...parts].sort(([, a], [, b]) => b - a) };
  });
}
