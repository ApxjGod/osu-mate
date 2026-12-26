/* pp.ts: what the pp panel of a difficulty asks for (the sums are done in src-tauri/src/pp.rs): a play
 * as it's typed in, some accuracies, and a line for every kind of judgement with more and more of them. */
import { fixed, num } from "./format";
import type { PpHits } from "./types";

/** Everything below the best judgement; what's left of the notes was hit perfectly. */
const JUDGEMENTS = {
  great: ["Great", "#66ccff"],
  good: ["Good", "#b3d944"],
  ok: ["Ok", "#88b300"],
  meh: ["Meh", "#ffcc22"],
  miss: ["Miss", "#ed1121"],
  tinyMiss: ["Tiny droplet miss", "#ffcc22"],
} as const;
export type PpKind = keyof typeof JUDGEMENTS;
export type PpCounts = Record<PpKind, number>;
export const noCounts = (): PpCounts => ({ great: 0, good: 0, ok: 0, meh: 0, miss: 0, tinyMiss: 0 });

export interface PpKindInfo {
  kind: PpKind;
  label: string;
  color: string;
}

/** By ruleset: the judgements there are, the lines that are drawn at first, and whether the combo counts. */
const RULESETS: { kinds: PpKind[]; first: PpKind[]; combo: boolean }[] = [
  { kinds: ["ok", "meh", "miss"], first: ["ok", "miss"], combo: true },
  { kinds: ["ok", "miss"], first: ["ok", "miss"], combo: false },
  { kinds: ["miss", "tinyMiss"], first: ["miss", "tinyMiss"], combo: true },
  { kinds: ["great", "good", "ok", "meh", "miss"], first: ["good", "miss"], combo: false },
];
const ruleset = (mode: number) => RULESETS[mode] ?? RULESETS[0];
export const ppKinds = (mode: number): PpKindInfo[] => ruleset(mode).kinds.map((kind) => ({ kind, label: JUDGEMENTS[kind][0], color: JUDGEMENTS[kind][1] }));
export const ppShownFirst = (mode: number): PpKind[] => [...ruleset(mode).first];
export const ppTakesCombo = (mode: number): boolean => !!RULESETS[mode]?.combo;

export const PP_MOD_NAMES = { EZ: "Easy", NF: "No Fail", HT: "Half Time", HR: "Hard Rock", DT: "Double Time", HD: "Hidden", FL: "Flashlight" };
export type PpMod = keyof typeof PP_MOD_NAMES;
/** The mods that make a play worth more or less. In osu!mania that's only these. */
export const ppModsFor = (mode: number): PpMod[] => (Object.keys(PP_MOD_NAMES) as PpMod[]).filter((mod) => mode !== 3 || !["HR", "HD", "FL"].includes(mod));

/** Whole ones from 100 on, as on osu!'s website. */
export const ppText = (pp: number): string => (pp >= 100 ? num(Math.round(pp)) : fixed(pp, 1));

/** Only ranked and approved maps give any. */
export const givesPp = (status: number): boolean => [1, 2].includes(status);
/** How many of a kind there can be. */
export const ppLimit = (kind: PpKind, total: number, tiny: number): number => (kind === "tinyMiss" ? tiny : total);

// ── the graph ──

/** points on a line, besides the first */
const POINTS = 48;

/** The next number that looks good at the end of an axis: 1, 2, 2.5, 5, 10, 20 … */
export function niceCeil(value: number): number {
  const size = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  const step = [1, 2, 2.5, 5, 10].find((nice) => nice * size >= value) ?? 10;
  return Math.round(step * size);
}
/** How many judgements the graph goes up to: a small part of all, but more than were typed in. */
export const graphReach = (limit: number, typed: number): number => Math.max(1, Math.min(limit, niceCeil(Math.max(10, 0.06 * limit, 1.3 * typed))));
export function graphSteps(reach: number): number[] {
  const steps = Math.min(reach, POINTS);
  return [...new Set(Array.from({ length: steps + 1 }, (_, i) => Math.round((reach * i) / steps)))];
}

export const PP_STEPS = [99, 98, 97, 95];

/** Everything asked at once; the numbers are places in `plays`. */
export interface PpAsk {
  plays: PpHits[];
  /** the play as typed in */
  play: number;
  /** one for each of PP_STEPS */
  steps: number[];
  /** `next`: the play with one more of the kind */
  lines: { kind: PpKind; xs: number[]; at: number[]; next: number }[];
}

export function ppAsk(mode: number, typed: PpCounts, combo: number | null, shown: readonly PpKind[], reach: number): PpAsk {
  const plays: PpHits[] = [];
  const ask = (hits: PpHits): number => plays.push(hits) - 1;
  const askWith = (changed: Partial<PpCounts> = {}): number => {
    const counts = { ...typed, ...changed };
    const hits: PpHits = Object.fromEntries(ruleset(mode).kinds.filter((kind) => counts[kind]).map((kind) => [kind, counts[kind]]));
    return ask(combo !== null && ppTakesCombo(mode) ? { ...hits, combo } : hits);
  };
  const xs = graphSteps(reach);
  return {
    plays,
    play: askWith(),
    steps: PP_STEPS.map((acc) => ask({ acc })),
    lines: shown.map((kind) => ({ kind, xs, at: xs.map((count) => askWith({ [kind]: count })), next: askWith({ [kind]: typed[kind] + 1 }) })),
  };
}
