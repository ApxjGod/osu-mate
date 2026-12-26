/* lines.ts: what the end of a try means next to the ones before, in a few words. */
import { pct } from "../lib/format";
import { t } from "../lib/i18n";
import type { ObsBest, ObsTries } from "../lib/obs-parts";

export interface Said {
  text: string;
  icon: "flag" | "star" | "check";
  tone: "plain" | "accent" | "danger";
}
export interface EndInput {
  /** those before */
  tries: ObsTries | null;
  best: ObsBest | null;
  kind: "fc" | "pass" | "fail";
  /** ms into the song */
  at: number;
  score: number;
  pp: number | null;
}

/** ms around the place where tries end that still count as that place */
const AROUND = 1500;
/** less than this isn't more pp */
const SAME_PP = 0.5;

export const endedThere = (spot: ObsTries["spot"], at: number): boolean => !!spot && at > spot.a - AROUND && at < spot.b + AROUND;

/** Is it better than the best so far? By pp if it's known of both, else by score. */
export function newBest({ score, pp }: { score: number; pp: number | null }, best: ObsBest): boolean {
  const more = (pp ?? 0) - (best.pp ?? 0);
  return pp !== null && best.pp !== null && Math.abs(more) > SAME_PP ? more > 0 : score > best.score;
}

function aboutTries({ tries, best, kind, at }: EndInput): Said | null {
  if (kind === "fail") return endedThere(tries?.spot ?? null, at) ? { text: t("Ended here {n} times now", { n: tries!.spot!.stops + 1 }), icon: "flag", tone: "danger" } : null;
  if (tries?.count && !tries.passes) return { text: t("First pass after {n} tries", { n: tries.count + 1 }), icon: "check", tone: "accent" };
  return best ? null : { text: t("First pass"), icon: "check", tone: "accent" };
}
function aboutBest({ best, kind, score, pp }: EndInput): Said | null {
  if (!best || kind === "fail") return null;
  if (!newBest({ score, pp }, best)) return { text: t("Your best stays {acc}", { acc: pct(best.accuracy) }), icon: "star", tone: "plain" };
  const more = pp !== null && best.pp !== null ? Math.round(pp - best.pp) : 0;
  return { text: more > 0 ? t("New best, +{pp} pp", { pp: more }) : t("New best"), icon: "star", tone: "accent" };
}

/** `left` is about the tries before, `right` about the best of them. */
export const endWords = (end: EndInput): { left: Said | null; right: Said | null } => ({ left: aboutTries(end), right: aboutBest(end) });
